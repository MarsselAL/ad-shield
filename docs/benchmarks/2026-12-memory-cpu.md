# Memory and CPU: AdBrake 2.0.7 vs. uBlock Origin Lite vs. no blocker (December 2026)

**In one line:** on 8 real pages, AdBrake used about 46 MB less memory than uBlock Origin Lite
(and 44 MB more than no blocker). Its own service worker is slightly larger (8.0 vs 6.5 MB), and
CPU time and page load time showed no difference between the arms that this run could
separate from noise.

Measured 8 December 2026, 20:54 to 23:13, with `tools/memcpu_bench.py`. All 270 runs completed:
no failures and no timeouts.

## Method

- **Arms:** AdBrake 2.0.7 (this branch's store-zip files, without `_metadata/`), uBlock Origin
  Lite 2026.1204.2038 (Chromium build, default settings: "Optimal" filtering on all sites, since its
  `<all_urls>` host permission is granted at install), and no extension.
- **Runs:** every run starts Chrome with a new, empty profile. The extension is loaded unpacked,
  then the benchmark waits 5 s after the service worker starts so installing the rulesets is not
  counted. Each page runs 10 times per arm. The order of the three arms rotates every run and
  every page, so network or machine drift affects all arms equally.
- **Pages (8):** Wikipedia "Web browser" (light page), The Guardian international, CNN, Daily
  Mail home, an Allrecipes recipe, weather.com, target.com (shopping) and a YouTube watch page.
  The tool's first draft used eBay, but eBay serves an error page to headless Chrome, so it was
  replaced with Target. Consent banners were not answered in any arm.
- **Per page run:** navigate, wait for the load event (45 s cap), then 10 s idle. Measured:
  - CPU time of all Chrome processes from navigation to the end of the idle period (CDP
    `SystemInfo.getProcessInfo`; matches `ps` within about 1%).
  - Total Chrome memory at the end, two ways: macOS **physical footprint** (`footprint`, the
    "Memory" figure in Activity Monitor) and RSS summed over the process tree.
  - Page JS heap and extension service-worker JS heap (`Runtime.getHeapUsage`).
  - `loadEventEnd`.
- **Five-tab idle test:** 10 runs per arm. Open Wikipedia, Guardian, Allrecipes, YouTube and
  Target in five tabs, wait 15 s, then measure CPU over 60 s and memory at the end.
- **Statistics:** median with a 95% percentile-bootstrap interval (10,000 resamples). The pooled
  differences resample within each page, as in `tools/startup_bench.py`.
- **Machine:** Apple M2, 8 GB RAM, macOS 27.2.1, Chrome 158.0.8127.108 headless, on the
  machine's normal home network connection.

uBOL source:
`https://github.com/uBlockOrigin/uBOL-home/releases/download/2026.1204.2038/uBOLite_2026.1204.2038.chromium.zip`,
SHA-256 `d50802f5ebbcd4b3a7d346f1e062e000db2bcf0557d9a314594383419d6038d4` (matches GitHub's
asset digest). It is not in this repository (GPL-3.0); the script takes its folder with `--ubol`.

Reproduce:

    python3 -I tools/memcpu_bench.py --ubol <unpacked uBOL folder>

Raw data goes to `results/<timestamp>-memcpu/` (runs.json, runs.csv, report.md); `results/` is
not committed.

## Results

Pooled over the 8 pages, 80 runs per arm. Each value is a median with its 95% interval.

| Metric | AdBrake | uBOL | No blocker | AdBrake − none | AdBrake − uBOL |
|---|---|---|---|---|---|
| Chrome memory, physical footprint (MB) | 563 [558, 582] | 609 [599, 610] | 520 [519, 524] | **+44** [+37, +62] | **−46** [−52, −19] |
| Chrome memory, RSS sum (MB) | 1268 | 1274 | 1242 | +26 [−39, +159] | −6 [−91, +67] |
| CPU time, load + 10 s idle (ms) | 4440 | 4246 | 4612 | −172 [−1440, +616] | +194 [−69, +486] |
| Load time, loadEventEnd (ms) | 947 | 764 | 893 | +53 [−212, +137] | +183 [−66, +236] |
| Page JS heap (MB) | 30.9 | 29.3 | 32.2 | −1.3 [−3.0, −0.9] | +1.7 [−0.2, +3.7] |
| Extension service-worker heap (MB) | 8.0 | 6.5 | — | — | **+1.5** [+1.4, +1.5] |
| 5 tabs, CPU over 60 s idle (ms) | 5562 | 4678 | 5694 | −132 [−1085, +507] | +884 [−384, +1698] |
| 5 tabs, physical footprint (MB) | 1178 | 1176 | 1271 | **−93** [−170, −9] | +2 [−90, +84] |

A bold difference is one whose interval excludes 0. The other differences are within this run's
noise.

Per page (physical footprint, AdBrake − uBOL, MB): wikipedia −15, guardian −10, cnn −36,
dailymail −59, allrecipes −54, weather −4 (interval includes 0), youtube +14 (includes 0),
target +270 (interval −133 to +321).

## Where AdBrake is worse

- **Service worker:** its JS heap is 1.5 MB larger than uBOL's on every page (8.0 vs 6.5 MB).
- **Target.com:** the median footprint was 969 MB with AdBrake vs 699 MB with uBOL and 712 MB
  with no blocker. The runs split into two groups, so the interval is wide (−133 to +321 MB vs
  uBOL). This needs a closer look before any "less memory everywhere" claim.
- **Small, uncertain differences:** load time on Wikipedia was 51 ms slower than no blocker
  (interval 5 to 102 ms). CPU on weather.com was 528 ms more than uBOL (179 to 1201). CPU on
  dailymail was 280 ms more than no blocker (24 to 592). Pooled CPU is 194 ms more than uBOL, but
  the interval includes 0. In the five-tab idle test, uBOL used about 1 s less CPU than no blocker
  (interval excludes 0); AdBrake's difference was not distinguishable from 0.
- **More memory than no blocker:** on single pages AdBrake costs about 44 MB of footprint. The
  exception is ad-heavy pages: on dailymail it used 31 MB less than no blocker, and with five tabs
  open it used 93 MB less.

## Caveats

- **Both at their defaults.** uBOL ran in its default "Optimal" mode (network rules plus cosmetic
  filtering and scriptlets on all sites); its "Complete" mode and AdBrake's optional features that
  are off by default were not measured. The two block different things, so a page can be lighter
  with one simply because it blocked more.
- **Headless, signed out, new profile, cold cache.** A real browser with a long history, sign-ins
  and many extensions will show different absolute numbers. Compare the arms with each other.
- **The network was not controlled.** Sites change their ads and pages from run to run. The
  rotation spreads this across arms, but it widens the intervals. Load time and CPU are the
  noisiest measures here.
- **RSS overcounts shared memory,** once per process. Use the physical-footprint rows; the RSS
  rows are kept only as a cross-check.
- **One machine** (8 GB M2), one Chrome version, one evening. 10 runs per arm per page detects
  differences of tens of MB in footprint but not small CPU or load-time differences.
- The AdBrake files were this branch's commit a476aaf. The "uncommitted changes" in the raw
  environment line are the benchmark tool itself, not extension code.
