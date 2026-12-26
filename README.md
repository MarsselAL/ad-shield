<p align="center"><img src="icons/icon128.png" width="96" height="96" alt="AdBrake logo"></p>

<h1 align="center">AdBrake</h1>

<p align="center"><strong>A free, open-source ad, tracker and cookie-banner blocker for Chrome, Edge, Opera and Brave.</strong><br>
No telemetry. No tracking. No accounts. No remote code.</p>

<p align="center">
  <img alt="Manifest V3" src="https://img.shields.io/badge/Manifest-V3-2f7d5b">
  <img alt="Chrome 120+" src="https://img.shields.io/badge/Chrome-120%2B-2f7d5b">
  <img alt="Licence: MIT" src="https://img.shields.io/badge/licence-MIT-2f7d5b">
  <img alt="Version 2.0.7" src="https://img.shields.io/badge/version-2.0.7-2f7d5b">
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#what-it-does">Features</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#permissions-and-why">Permissions</a> ·
  <a href="#how-we-test">How we test</a> ·
  <a href="#support">Support</a> ·
  <a href="https://marsselal.github.io/ad-shield/store/privacy-policy.html">Privacy policy</a>
</p>

![A demo article page without and with AdBrake: 9 ads and 5 trackers blocked](docs/store/images/shot-1-ads.png)

### Highlights

- **Blocks ads and trackers on every site** with Chrome's built-in rule engine (filter rules from
  EasyList and EasyPrivacy), before they load.
- **Hides cookie banners**; optional auto-reject (off by default).
- **Strips tracking cookies and tracking parameters** (`utm_*`, `fbclid`, `gclid` and others).
- **Works on video sites too**, including YouTube and Twitch. These sites change often, so this
  part can stop working until an update, and some ads cannot be removed.
- **Hide any element** with a point-and-click picker; your own rules are editable in Settings.
- **One switch per site** for pages that break.
- **Scam warnings**: a warning page instead of a known phishing site, checked on your device.
- **Private by design**: settings stay in your browser; the only downloads are public filter
  lists and a signed rules file ([privacy policy](https://marsselal.github.io/ad-shield/store/privacy-policy.html)).

AdBrake is not a perfect blocker: Chrome's rule system cannot express everything that
uBlock Origin can, so some ads get through. Do not run two ad blockers at once.

<table>
  <tr>
    <td><img src="docs/store/images/shot-2-video.png" alt="A demo video page without and with AdBrake: ad overlay and banners removed"></td>
    <td><img src="docs/store/images/shot-3-cookies.png" alt="A cookie pop-up rejected automatically (opt-in switch)"></td>
  </tr>
  <tr>
    <td><img src="docs/store/images/shot-4-scam.png" alt="AdBrake's warning page instead of a known phishing site"></td>
    <td><img src="docs/store/images/shot-5-popup.png" alt="The popup with the Report button, over the settings page"></td>
  </tr>
</table>

---

A Manifest V3 browser extension (Chrome 120+, also Edge, Opera and Brave) that blocks ads,
trackers, tracking cookies and cookie banners on all sites, and video ads on Twitch live
streams. Plain JavaScript, no runtime dependencies, no proxies, no telemetry, no remote
code.

## What it does

**On all sites** (built from EasyList, EasyPrivacy and the EasyList Cookie List):

- **Ads**: blocks ad requests (static declarativeNetRequest rules) and hides ad elements
  (element-hiding CSS).
- **Trackers**: blocks tracking and analytics requests.
- **Tracking cookies**: removes the `Cookie` request header and the `Set-Cookie` response header
  on third-party requests to about 3,800 known tracker domains (taken from EasyPrivacy).
- **Cookie banners: hide**: blocks consent-banner scripts and hides cookie notices.
- **Cookie banners: auto-reject** (off by default): DuckDuckGo's autoconsent clicks "reject" /
  "only necessary" on known consent pop-ups.
- **YouTube ads and anti-adblock walls** (on with Ads; option "Fix YouTube ads and anti-adblock
  walls (page scripts)"): our own small page scripts ("scriptlets", `rules/scriptlets.json`)
  remove the ad entries (`adPlacements`, `playerAds`, `adSlots`, feed and Shorts ad items) from
  YouTube's player and feed data before the page uses it, keep that pruning in place when the
  page takes a fresh `fetch` from a new frame, drop the player's anti-adblock report
  (`onAbnormalityDetected`) before it reaches the page, and, if an ad still plays, mute it and
  jump to its end (Skip is not clicked: YouTube treats a script's click as tampering). Plus YouTube-only
  hiding CSS and two network rules (`/pagead/`, `/youtubei/v1/player/ad_break`). They run on
  youtube.com, youtube-nocookie.com and youtubekids.com only.
- **Per-site switch**: the popup turns everything off for the current site (allowlist).
- **Tracking parameters** (option "Remove tracking parameters from links (utm_*, fbclid,
  gclid…)", on by default): when a page or frame opens with one of 102 known tracking parameters
  in its address (UTM tags, ad click ids such as `fbclid`, `gclid`, `msclkid`, e-mail tracking
  such as `mc_eid`, `_hsenc`), Chrome loads it without them; other parameters are kept. Our own
  list (`rules/removeparams.txt`, MIT), one static redirect ruleset (`removeparam`). Generic
  names (`ref`, `si`, `source`, ...) and Marketo's `mkt_tok` (unsubscribe links) are left alone.
  The same option unwraps links: a page opened through Google AMP (`google.<tld>/amp/s/<page>`),
  an AMP cache (`<name>.cdn.ampproject.org/c/s/<page>`), Yandex Turbo pages or the `y2u.be`
  shortener goes straight to the real `https://` address (ruleset `unwrap`, our own
  `rules/unwrap.txt`; patterns from DuckDuckGo's AMP list and Brave's debounce list). Redirectors
  that hide the address percent-encoded or base64-encoded are not handled (DNR cannot decode).
- **Global Privacy Control** (on by default): sends `Sec-GPC: 1` when a page loads and sets
  `navigator.globalPrivacyControl` to `true` in every frame where the browser has no such
  property (Chrome has none). Off on allowlisted sites.
- **Surrogate scripts**: when Ads / Trackers block Google Publisher Tag, AdSense, the IMA video-ad
  SDK, Google Analytics or Google Tag Manager, the page gets a small built-in stand-in
  (`src/surrogates/`) instead of a failed request, so sites that call `googletag.cmd.push`,
  `adsbygoogle.push`, `google.ima.*`, `ga()`, `gtag()` or wait for a `dataLayer` callback keep
  working. Nothing is sent; the stand-ins only release the page's callbacks.
- **Hide an element** (popup): an element picker. Point at an element, click it, adjust with
  "Wider" / "Narrower" (live preview with the number of matches) and press "Hide". The rule is
  kept under **My filters** on the options page (`example.com##.selector`, editable there) and
  applied on every visit to that site. Per site only; top frame only.
- **Weekly filter-list updates** (on by default, can be switched off): downloads the three lists
  from their public addresses once a week, converts them in the browser and installs them as
  dynamic rules; "Update now" and "Use built-in lists" on the options page. The generic
  element-hiding CSS stays as built into the extension.

**On Twitch** (unchanged): when a stream playlist contains an ad, the extension asks Twitch for
the same stream with a different player type (a "backup stream") and plays that copy if it has
no ad. If every backup also has the ad, it removes the ad segments from the playlist. It also
blocks Twitch's client-side ad requests and hides standalone ad videos.

## How we test

We only claim what we have measured, and we say when and how. Details and dated results:
[docs/TESTING.md](docs/TESTING.md).

- **Every change:** `bash tests/run.sh`, offline: unit tests of the blocking logic, the filter
  converter, every generated network rule checked against Chrome's rule schema, the package
  contents and the manifest.
- **In a real browser:** `python3 tools/live_test.py --smoke` loads the extension in Chrome with a
  throwaway profile and checks the rules with Chrome's own matcher, the hiding CSS and the element
  picker on a local page.
- **On YouTube and Twitch:** separate scripts that watch real videos and report what was served
  and what was blocked. These sites change often; a pass on one day does not prove the next.
- **No speed claim.** Signed in (December 2026), videos did not start faster with AdBrake. Signed
  out, the difference came from pre-roll ads not playing. Page load and memory are not measured.
  Details: [docs/benchmarks/](docs/benchmarks/README.md).
- **Builds:** reproducible. Anyone can rebuild the store zip from this source and compare it
  ([docs/REPRODUCIBLE.md](docs/REPRODUCIBLE.md)).
- **Compared with other blockers:** [docs/COMPARISON.md](docs/COMPARISON.md), including where
  uBlock Origin Lite is the better choice.

## Install

**From a browser store** (store listings are being submitted; links will be added here when they are live):

- Chrome Web Store: _link to be added_
- Microsoft Edge Add-ons: _link to be added_
- Opera add-ons: _link to be added_

**From source (unpacked)**, for development or before the store listings are live:

1. Get the code: `git clone https://github.com/MarsselAL/ad-shield.git` (or download the zip from GitHub).
2. Open `chrome://extensions` (Edge: `edge://extensions`, Brave: `brave://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the folder that contains `manifest.json`.
5. Reload tabs that were already open.

The built files in `build/` are committed. To rebuild them: `python3 tools/build.py`.

## Share a build / install on another computer (no store)

1. Run `python3 -I tools/package.py`. It makes `dist/adbrake-<version>.zip` with one folder
   `adbrake/` inside: the extension plus **`INSTALL.txt`** (source: [docs/INSTALL.txt](docs/INSTALL.txt)).
   Tests, tools, docs and test results are left out. It also makes
   `dist/adbrake-<version>-store.zip` (`manifest.json` at the zip root, no `INSTALL.txt`) for
   uploading to the browser stores.
2. Send the zip (USB stick, cloud drive, e-mail).
3. The other person follows `INSTALL.txt`: unzip to a permanent folder, open
   `chrome://extensions`, turn on **Developer mode**, **Load unpacked**, pick the `adbrake`
   folder. It also covers macOS, the "developer mode extensions" message at browser start
   (expected; close it, do not disable), pinning the icon, the settings, weekly list updates,
   updating to a new zip and uninstalling.

## Verify a build

The zips are reproducible: the same source gives byte-identical zips (fixed timestamps and
permissions, sorted entries), and `tools/package.py` prints their sha256. To check that a store
zip, a `.crx` or an installed copy is exactly this source:

```
git checkout v<version>
python3 -I tools/verify_build.py PATH   # IDENTICAL / SAME CONTENT / DIFFERENT
```

Details and limits: [docs/REPRODUCIBLE.md](docs/REPRODUCIBLE.md).

## Contributing and security

AdBrake is built with the help of AI (Claude, by Anthropic). Marsel decides what goes in and is
responsible for every release; the code and tests are public, so you can check them yourself.

Bug reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report
security problems privately as described in [SECURITY.md](SECURITY.md). Store submission notes
for maintainers are in [docs/store/](docs/store/) (release steps: [docs/store/release.md](docs/store/release.md)).

## How it works

General blocking (details in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)):

- `tools/build_rules.py` downloads the three lists with `curl` into a fresh temporary folder and
  converts them with our own converter (`tools/filterlist.py`) into static DNR rulesets in
  `rules/` (`ads_1`, `privacy_1`, `cookies_1`, `cookie_strip`) and cosmetic data in
  `rules/cosmetic/`. It also turns our own hand-written host list `rules/curated_hosts.txt` into
  `ads_curated` and `privacy_curated` (`--curated-only` rebuilds just those, offline). The output is committed, so the extension works offline.
- Weekly updates: the background downloads the same three lists, converts them with a
  JavaScript port of the converter (`src/shared/filterlist.js`, checked against the Python output
  by a golden-file test) and installs them as dynamic rules in place of `ads_N` / `privacy_N` /
  `cookies_N` (all three or none; sanity checks on versions and rule counts). The site-specific
  hiding data is replaced too; the generic hiding CSS is not.
- Generic element hiding is a CSS file registered as a content script: no JavaScript runs for it.
  Site-specific hiding: a tiny page script (top frame only) says hello, and the background
  injects that site's CSS with `chrome.scripting.insertCSS`. No MutationObserver, no polling.
- Auto-reject: the unmodified autoconsent content script (`vendor/autoconsent/`) runs in all
  frames while the option is on; the background answers its messages (rules, page-world
  snippets) as its documentation describes.
- Allowlisted sites get one dynamic `allowAllRequests` rule and are excluded from all content
  scripts.
- Scriptlets: `src/scriptlets/lib.js` (our own code, no GPL code) + the rules in
  `rules/scriptlets.json` are built into `build/scriptlets-main.js`, registered in the page's
  MAIN world at `document_start` (all frames) for the hosts named in the rules only. Shipped in
  the package; nothing is downloaded.

Twitch:

- A script in the page (MAIN world) wraps `fetch` and Twitch's video Web Worker.
- Inside the worker, each media playlist is checked for ad markers. If one is found, the
  worker fetches the same stream as other player types, and serves the first one without ads.
  If none is clean, it strips the ad segments.
- If anything goes wrong, the original response is passed through unchanged.
- A small bridge script (ISOLATED world) passes settings and events; the background service
  worker keeps settings, statistics and the network block lists.
- The Twitch content scripts are declared in `manifest.json` (`build/main-world.js`,
  `build/isolated-world.js`). They are not loaded on `clips.twitch.tv`.

## Converted filters (lists of 2026-11-13)

| Ruleset | Rules | Of which allow | Source |
|---|---|---|---|
| `ads_1` | 3,781 | 516 | EasyList |
| `ads_curated` | 1 (44 hosts) | 0 | `rules/curated_hosts.txt` (ours) |
| `privacy_1` | 9,239 | 842 | EasyPrivacy |
| `privacy_curated` | 1 (45 hosts) | 0 | `rules/curated_hosts.txt` (ours) |
| `cookies_1` | 1,794 | 427 | EasyList Cookie List |
| `cookie_strip` | 4 (3,791 domains) | 0 | EasyPrivacy `\|\|domain^$third-party` |
| `youtube` | 4 | 0 | `rules/youtube.json` (ours, hand-written) |
| `removeparam` | 204 (102 names) | 0 | `rules/removeparams.txt` (ours) |
| `unwrap` | 4 | 4 | `rules/unwrap.txt` (ours): AMP / redirect-hop unwrapping (regex redirects on page loads) |
| `gpc` | 1 | 0 | `rules/gpc.json` (ours, hand-written): `Sec-GPC: 1` header on page loads |
| `ads_surrogates`, `privacy_surrogates` | 6 + 5 | 0 | hand-written: redirects of blocked Google scripts to `src/surrogates/` (Ads / Trackers) |
| `client_ads`, `trackers` | 2 + 2 | 0 | Twitch rules (ours; `client_ads` = 2 allow rules) |

Total 14,920 static rules, below Chrome's guaranteed 30,000, so no shared global pool is needed.
Plain `||domain^` filters with the same options are merged into one rule with `requestDomains`
(1,000 domains per rule), which is why the counts are small. Cosmetic: 13,635 generic and 16,492
site-specific EasyList selectors, 15,272 generic and 18,736 site-specific cookie-list selectors.

Skipped (counted in `rules/build-info.json`): EasyList 4,156 of 77,788 filters (mostly 2,969
`$popup` and 572 `$document` page blocks DNR cannot express, 295 procedural/scriptlet, 240
wildcard-TLD domains); EasyPrivacy 75 of 56,631 (mostly `$redirect`); cookie list 79 of
25,382. Not converted at all: procedural cosmetic filters (`#?#`, `:has-text()`), scriptlets
(`##+js`, `#$#`), `$redirect`, `$csp`, `$removeparam` (our own parameter list is used instead),
`$rewrite`, `$popup`, complex regex.

To rebuild with fresh lists: `python3 -I tools/build_rules.py`, then `bash tests/run.sh`.

## Permissions and why

Every permission in `manifest.json`, why AdBrake needs it, and what it does **not** do with it.

| Permission | Why it is needed | What it does not do |
|---|---|---|
| `declarativeNetRequest` | Chrome's built-in rule engine: the packaged rulesets in `rules/` block ad and tracker requests, strip third-party tracker cookies, remove tracking parameters and send the `Sec-GPC` header; one dynamic rule holds your per-site allowlist; updated filter lists are installed as dynamic rules. | Chrome applies the rules itself. AdBrake does not see, log or keep the requests your pages make. |
| `declarativeNetRequestFeedback` | When you open the popup, one `getMatchedRules` call for the current tab gives the "ads / trackers / cookie banners blocked" counts; also the toolbar badge count. | No log of matched requests is kept or sent. It is not called in the background. |
| `scripting` | Registers and injects AdBrake's own packaged files: element-hiding CSS, a site's hiding CSS and your "My filters", the element picker (only when you click "Hide element"), the YouTube page scripts, the video-player check of "Report a problem" (only when you open it on a YouTube or Twitch tab), autoconsent (only if auto-reject is on) and autoconsent's packaged helper functions. | Never injects code from the network: every script it runs is in the package (see Privacy). The few results it reads back (the element you picked, autoconsent's yes/no checks for a consent pop-up) stay in the extension. |
| `storage` | Settings, allowlist, "My filters", counters and the downloaded filter lists, in `chrome.storage.local` / `session` on your computer. | Not synced (no `storage.sync`), never sent anywhere. Removing AdBrake deletes it. |
| `unlimitedStorage` | The weekly-updated filter rules and site hiding data are several megabytes, more than the default storage quota. | Nothing else is stored; no files outside the browser profile. |
| `alarms` | The weekly filter-list update and a one-off check after start, the signed rules file check (every 6 hours) and its expiry, and the end of a one-hour site pause. | No update downloads while "Update filter lists automatically" is off. |
| Host access `<all_urls>` | Blocking and cookie stripping must work on every site; header rules (`modifyHeaders`), the hiding CSS, cookie-banner handling and the YouTube / Twitch page scripts all need host access. | The phishing warning checks each page's address on your device. Nothing about the pages you visit is sent, and no browsing history is kept. |
| `web_accessible_resources` (not a permission) | Seven small stand-in scripts in `src/surrogates/` that replace blocked ad / analytics scripts so pages do not break. | They send nothing. A site could load them to detect that AdBrake is installed. |

Not requested: `tabs`, `webRequest`, `webNavigation`, `cookies`, `history`, `proxy`,
`activeTab`, `userScripts`, `management`, `downloads`, `nativeMessaging`, `identity`.
(`chrome.tabs` calls and events work without the `tabs` permission; tab addresses are visible to
AdBrake through its host access, and are used on your device only.)

### Why `getMatchedRules` for the counts

The extension is installed unpacked, so both feedback APIs would work. `onRuleMatchedDebug`
fires for every matched request and keeps the service worker awake (and is unpacked-only),
which adds background work on every page. Instead the popup calls
`chrome.declarativeNetRequest.getMatchedRules({tabId, minTimeStamp})` once when it opens
(rate limit: 20 calls per 10 minutes) and sorts the matches by ruleset into ads, trackers,
cookies stripped and cookie-banner scripts blocked; allow rules are left out by their id range.
"Cookie banners handled" also adds banners the page script saw hidden and pop-ups autoconsent
rejected. The toolbar badge uses
`setExtensionActionOptions({displayActionCountAsBadgeText: true})` (Chrome counts blocked
requests itself); on Twitch tabs the Twitch count replaces it once a video ad was handled.

## Privacy

- **No telemetry**: no analytics, crash reports, usage pings, IDs or accounts.
- **No remote switches**: no setting or switch is changed from a server. What AdBrake does is
  decided by the installed package and your settings. The one exception is data: a small signed
  hotfix file (Ed25519, checked against a key in the package) can adjust YouTube / Twitch
  parameters of features already in the package, never add code (docs/HOTFIX.md).
- **Phishing warnings are local**: the page's host name is compared with a list inside the package.
- **No remote code**: all JavaScript is in the package. Nothing is loaded with `<script src>`
  from the network; no `eval` or `new Function` in `src/`. The weekly update downloads plain-text
  filter lists and converts them into blocking rules and CSS selectors: data, not code. (On
  Twitch, the page script wraps Twitch's own video worker script, which the page loads anyway,
  with AdBrake's packaged worker code.)
- **No proxies, no developer server.** There is no AdBrake server that receives anything.
- The only network requests the extension itself makes:
  - the weekly downloads of the three public filter lists
    (`https://easylist.to/easylist/easylist.txt`, `https://easylist.to/easylist/easyprivacy.txt`,
    `https://secure.fanboy.co.nz/fanboy-cookiemonster.txt`) while "Update filter lists
    automatically" is on, or when you press "Update now". Cookies are omitted and nothing is
    added to them; like any request, the list hosts see your IP address and the time. Switch the
    option off to stop them (the packaged lists keep working);
  - about every 6 hours, while automatic updates are on, the signed rules file and its withdrawal
    list from the project's GitHub Pages site (`marsselal.github.io`), cookies omitted, nothing added;
  - on Twitch pages only, when a stream has an ad: requests to Twitch's own servers
    (`gql.twitch.tv` for a playback token, `usher.ttvnw.net` for the playlist) for the same stream
    as another player type ("backup stream"), sent from the Twitch page like the player's own.
- The element picker, "My filters" and the tracking-parameter removal are fully local (no
  requests; tracking parameters are removed by a browser rule before the page loads).
- **Report a problem** (popup, "Report"): only when you press it. The panel shows the exact
  text: kind of problem, your note, the site's name (full address only if you tick it), AdBrake
  and browser versions, this site's settings, the tab's blocked counts and, on YouTube and Twitch,
  the video player's state (read once when the panel opens). Untick any line. "Copy report" puts
  it on the clipboard; "Open GitHub issue" opens a github.com page with it filled in, which you
  submit yourself. AdBrake makes no request for it and stores nothing.
- Stored on your computer only (`chrome.storage`): settings, the allowlist, "My filters",
  counters, downloaded lists, and, for the occasional support note, the install date, a running
  "ads blocked" total and the tab, address and load time of the last page where you opened the
  popup (so a page is not counted twice).
- autoconsent is downloaded only when a maintainer runs `tools/vendor_autoconsent.py`, never by
  the extension.

### Check it yourself

- **Network:** open `chrome://extensions`, turn on Developer mode, click AdBrake's
  "service worker" link (Inspect views) and open the **Network** tab (the popup and the settings
  page have their own DevTools: right-click > Inspect). Browse for a while. You should see only
  requests for the extension's own files
  (`chrome-extension://…`), plus the three list addresses and the two rules files above when they are fetched (Settings >
  "Update now" triggers one). On Twitch, the page's own DevTools show the Twitch requests.
- **Source:** to list every place that can make a request:
  `grep -rniE "fetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource" src`. The only requests
  to outside addresses that AdBrake chooses go through `download()` in `src/background/updater.js`:
  the three URLs in `src/shared/lists.js` and the two `hotfix` URLs in `src/config.js`. The other `fetch` calls read files inside
  the extension (`chrome.runtime.getURL`); `realFetch` in `src/page/` and `src/worker/` is the
  Twitch page's own `fetch`, used only for Twitch playlists and the backup-stream requests to
  Twitch, and the synchronous `XMLHttpRequest` in `src/page/page.js` reads Twitch's own video
  worker script (same Twitch address) to wrap it; the scriptlets in `src/scriptlets/lib.js` wrap the page's `fetch` / `XMLHttpRequest`
  to remove ad data from YouTube responses and send nothing themselves.
- **Package:** check that the installed copy is this source with `tools/verify_build.py`
  ([docs/REPRODUCIBLE.md](docs/REPRODUCIBLE.md)).

## Settings and on/off switch

The popup has the master switch, the per-site switch, counts for the current page and, on
Twitch tabs, the Twitch status and counts. The options page has these settings:

| Setting | Default | Effect |
|---|---|---|
| Enabled | on | Master switch for everything (all-sites features and Twitch). |
| Debug logging | off | `[TAS]` debug lines in the page and extension consoles (warnings/errors always). |
| Ads | on | Rulesets `ads_*` and `youtube` + EasyList element hiding + YouTube hiding CSS. |
| Fix YouTube ads and anti-adblock walls (page scripts) | on | MAIN-world scriptlets on YouTube hosts (`build/scriptlets-main.js`); only while Ads is on. |
| Trackers | on | Rulesets `privacy_*`. |
| Strip tracking cookies | on | Ruleset `cookie_strip`. Requests that another rule blocks are blocked anyway; an exception (allow) rule also stops the stripping. |
| Remove tracking parameters from links | on | Ruleset `removeparam`: pages and frames whose address has one of the 102 names in `rules/removeparams.txt` are loaded without them (one redirect). Priority 50: above the list rules, below the per-site allowlist. Also ruleset `unwrap` (built from `rules/unwrap.txt` by `tools/unwrap.py`): 4 `regexSubstitution` redirects on page loads (`main_frame`) from Google AMP, AMP-cache, Yandex Turbo and `y2u.be` links to the real `https://` page, priority 55. Not counted in the popup. |
| Global Privacy Control | on | Ruleset `gpc` (one `modifyHeaders` rule, priority 60: sets `Sec-GPC: 1` on `main_frame` requests; the allowlist's `allowAllRequests` rule, priority 100, outranks it) + `src/content/gpc.js` (MAIN world, all frames, document_start), which defines `navigator.globalPrivacyControl = true` on `Navigator.prototype` only if `'globalPrivacyControl' in navigator` is false. Page loads only, not sub-resources: Chrome adds every `modifyHeaders` match to the toolbar badge count. Not counted in the popup. |
| Cookie banners: hide | on | Rulesets `cookies_*` + cookie-list element hiding. |
| Cookie banners: auto-reject | off | Registers autoconsent (a ~160 KB script in every page and frame). |
| Update filter lists automatically | on | Weekly download and conversion of the three lists (dynamic rules; the generic hiding CSS stays from the package). The options page shows each list's version, date, rule count and status, with "Update now" and "Use built-in lists". |
| Sites where blocking is off | empty | One site per line, covers subdomains. Also turns the Twitch features off on twitch.tv. |
| My filters | empty | `site##selector` per line (from the element picker or typed). Applied on that site (and its subdomains) whenever AdBrake is on there, even with Ads off. Caps: 200 per site, 5,000 in all. |
| Block client-side ad requests on videos (VODs) | on | On `twitch.tv/videos/…` (and the embedded player with `?video=`) only, the page and its video worker answer Twitch's client-side ad requests (`edge.ads.twitch.tv`, `vaes.amazon-adsystem.com` ad paths, GET) locally with "no ad". Live streams are never touched: a failed ad request there is the likely trigger of Twitch's "you're running ad block" notice, so the always-on ruleset `client_ads` holds two allow rules (priority 5) that let these requests from twitch.tv pages through although EasyList blocks `edge.ads.twitch.tv`. Up to 2.0 `client_ads` blocked them on every page. |
| Block ad tracking paths | off | DNR ruleset `trackers`: `twitch.tv/r/s/` (scripts) and `/r/c/` (images). Untested on live Twitch. |
| Hide standalone video ads | on | Hides, mutes and pauses ad `<video>` elements whose source is an Amazon ad host, and hides the display ads beside / below the player (`[data-test-selector="display-ad"]`, `[data-test-selector="ad-banner"]`, `[data-a-target="ads-banner"]`, `iframe[title="Stream Display Ad"]`, `.stream-display-ad`), muting and pausing any `<video>` in them; never a container that holds the stream's player. |
| Prefer AVC (H.264) streams | on | Removes HEVC/AV1 variants when H.264 exists (avoids player errors when switching during ads; turns off 1440p/4K "enhanced" quality). |
| Backup stream order | popout, embed, site, mobile_web | Validated: known types only, no duplicates, `autoplay` (360p) last if listed. A backup is used only at the resolution and codec family the player chose. |
| Show a notice when an ad is blocked | on | Small "Ad blocked – using backup stream" note in the player. |
| Reset statistics | | Clears Twitch tab and lifetime counts. |

**Off (master or per site):** network rules stop at once; CSS already in a page stays until it
is reloaded. On Twitch the page script stops rewriting tokens and no longer wraps new workers.
Reload the tab after switching.

## Limitations

- **Generic hiding CSS is as fresh as the last build.** The network rules and site-specific
  hiding update weekly (option on by default); the generic element-hiding CSS only with a new
  zip.
- DNR cannot express everything uBlock Origin can: pop-up blocking, list scriptlets, procedural
  cosmetic filters, `$redirect`/`$csp`, the lists' `$removeparam` (we strip our own fixed list of
  102 tracking parameters instead), and most regex filters are skipped, so
  some sites (especially anti-adblock walls) work less well than with uBlock Origin. Our own
  scriptlets cover YouTube only; YouTube changes its data shapes often, so they can stop
  working until a new release. Ads that YouTube stitches into the video stream (server-side,
  "SSAP") cannot be removed: they are only muted (we do not seek, as that would skip the video).
- Site-specific hiding is applied a moment after the page starts (it waits for the background),
  so an ad can flash briefly. It is applied in the top frame only; generic hiding runs in all
  frames.
- "Banners handled" does not count banners hidden by the generic cookie CSS.
- Allowlisting twitch.tv also switches off the Twitch video-ad features there.
- **Twitch changes can break the Twitch part** until a new release. The usual fixes are the
  persisted query hash and the Client-ID in `src/config.js` (`gql.persistedQueryHash`,
  `gql.clientId`), or the ad marker lists.
- The Twitch backup stream may have lower quality, or the video may be briefly black or frozen
  at the start or end of an ad break. Ads may still appear when no ad-free backup is available.
- Client-side Twitch ads (`twitch-maf-ad`) have nothing to strip; only the network block rule
  applies. VODs are only stripped; there is no backup stream for VODs.
- `clips.twitch.tv` is excluded. No Firefox build. Sites such as YouTube and Twitch change often,
  so those features can stop working until an update; some ads cannot be removed.
- Do not run another ad blocker at the same time.

## When something changes

Twitch: everything Twitch can change lives in `src/config.js`, each value with a note on its
source. After editing anything in `src/`:

```
python3 tools/build.py                 # rebuild build/*.js
python3 tools/build.py --check         # only check the bundles are up to date
python3 -I tools/build_rules.py        # re-download and convert the filter lists
python3 -I tools/vendor_autoconsent.py # re-vendor autoconsent (pinned version, hash checked)
bash tests/run.sh                      # all tests (rebuilds the bundles first)
```

Then bump `version` in `manifest.json` and `src/config.js`, and reload the extension.

## Troubleshooting

- **A site breaks**: turn blocking off for it with the popup's site switch and reload.
- **A cookie banner stays**: turn on *Cookie banners: auto-reject*.
- **Twitch ads still play**: enable *Debug logging*, reload the tab, look for `[TAS]` lines in
  the page console.
- **Black screen after a Twitch ad**: the extension reloads the player once. If the popup says
  "Degraded", reload the tab, or put `popout` first in the backup order.
- **Video errors on 1440p/4K**: keep *Prefer AVC* on.
- **Nothing happens**: check `chrome://extensions` for errors and disable other ad blockers.

## Tests

- `bash tests/run.sh` – offline: JavaScriptCore unit tests, `tests/test_rules.py` (converter,
  and every generated DNR rule checked against `tests/dnr_schema.py`), `tests/test_package.py`
  (the zip: `INSTALL.txt` and every manifest file inside, no tests / tools / docs / results) and
  the manifest check.
- `python3 tools/live_test.py --smoke` – starts Chrome with a temporary profile and checks the
  extension loads, the rulesets match test requests (`testMatchOutcome`, nothing is sent),
  the cosmetic CSS and the element picker (click, Enter, saved, hidden again after a reload) work
  on a page served from 127.0.0.1, and one real navigation to
  `https://example.com/?utm_source=x&fbclid=y&keep=1` ends at `https://example.com/?keep=1`.
  No Twitch traffic.
- `python3 -I tools/youtube_test.py [--only ext|noext]` – **makes real requests to YouTube**:
  watches three videos for 30 s each in a fresh headless profile (consent: "Reject all") and
  reports playback, `ad-showing`, the anti-adblock element and which ad keys were served and
  which the page saw.
- `python3 tools/live_test.py --live CHANNEL [--minutes N] [--vod URL] [--switch-to CH2]
  [--compare-without-extension]` – **makes real requests to Twitch.**

See [docs/TESTING.md](docs/TESTING.md) for results.

## Support

AdBrake is free. If it saves you time, an optional tip is welcome:

- Revolut: https://revolut.me/marsel951u
- Crypto: USDC, `0xD26B379f952D9a3008eB5a8C908d335F5715b18A` – **USDC on Ethereum (ERC-20)
  only**; other coins or networks will be lost.
- Crypto: Bitcoin, `bc1q37wpzj5zdfnpj7xa0vzwjyy6nep7fnf3s02cns` – **BTC on the Bitcoin network only**; other
  coins or networks will be lost.

The popup (a card under the header) and the settings page (first card) show the same links (values in `docs/donate.txt` and
`src/shared/donate.js`, kept in step by `tests/test_package.py`).

## Licence and credits

Code: MIT, see [LICENSE](LICENSE). Filter data: The EasyList authors (https://easylist.to/),
used under CC BY-SA 3.0 (cookie list header: CC BY 3.0); autoconsent: DuckDuckGo, MPL-2.0,
unmodified. Details in [NOTICE.md](NOTICE.md) and [rules/NOTICE.md](rules/NOTICE.md).
Not affiliated with or endorsed by Google, YouTube, Twitch, Amazon, Microsoft, Opera, EasyList or DuckDuckGo;
those names belong to their owners. Store images: `docs/store/images/` (made from real
captures of the extension by `tools/store_shots.py`).
