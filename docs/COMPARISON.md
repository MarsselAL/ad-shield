# AdBrake compared with uBlock Origin Lite, AdGuard and Ghostery

Updated 1 December 2026 for AdBrake 2.0.5.

**Labels.** CHECKED = we read it in that project's published source or manifest on the date
given (reading code is not the same as watching it run). TESTED = we ran it and measured it.
REPORTED = someone else says so; we did not verify it. UNTESTED = nobody here has measured it.

**Not here, on purpose:** any claim that AdBrake blocks more, loads pages faster, starts videos
sooner or uses less memory than these blockers. None of that has been measured. A benchmark
against uBlock Origin Lite and no blocker is being built; method and results will be in
[benchmarks/](benchmarks/). Until then every speed and blocking-rate row below says UNTESTED.

## Short answer

If you want a proven MV3 blocker on Chrome today, **uBlock Origin Lite is the safe choice**: a
long track record, an experienced team, and filter lists maintained by the uBlock Origin filter
authors. AdBrake started in November 2026, is not yet in the browser stores, has one maintainer
and no user base. Reasons you might still try it are under "Where AdBrake is different"; they are
differences, not proof that it works better.

## Facts from source and manifests (CHECKED 2026-12-01)

| | AdBrake 2.0.5 | uBlock Origin Lite | AdGuard (MV3 browser extension) | Ghostery |
|---|---|---|---|---|
| Source read | this repo | `uBlockOrigin/uBOL-home` `chromium/manifest.json` (version 2026.1127.1828), file list of `gorhill/uBlock` `platform/mv3/extension/` | `AdguardTeam/AdguardBrowserExtension` `master`, `tools/bundle/manifest.common.mv3.ts` | `ghostery/ghostery-extension` `main`, `src/manifest.chromium.json` |
| Licence (GitHub) | MIT | GPL-3.0 | GPL-3.0 | GPL-3.0 (file headers say MPL-2.0) |
| API permissions | `storage`, `scripting`, `declarativeNetRequest`, `declarativeNetRequestFeedback`, `alarms`, `unlimitedStorage` | `activeTab`, `alarms`, `declarativeNetRequest`, `offscreen`, `scripting`, `storage`, `unlimitedStorage`, `userScripts` | `tabs`, `webRequest`, `webNavigation`, `storage`, `unlimitedStorage`, `contextMenus`, `cookies`, `declarativeNetRequest`, `declarativeNetRequestFeedback`, `scripting`, `userScripts` (+ optional `privacy`) | `alarms`, `contextMenus`, `cookies`, `declarativeNetRequest`, `declarativeNetRequestFeedback`, `webNavigation`, `storage`, `scripting`, `userScripts`, `tabs`, `activeTab`, `webRequest`, `offscreen` (+ optional `browsingData`) |
| Host access | `<all_urls>` | `<all_urls>` | `<all_urls>` | `http://*/*`, `https://*/*`, `ws://*/*`, `wss://*/*` |
| Usage telemetry in source | none | none found in the FAQ or file list (not audited line by line) | yes (`TelemetryApi.ts`); setting `AllowAnonymizedUsageData` defaults to `false` | yes (`src/background/telemetry/`, sent to `d.ghostery.com` when the `terms` and `feedback` options are on; both default to on for Chromium in `src/store/options.js`) |
| Remote configuration in source | signed data file only (2.0.7, `HOTFIX.md`) | none found | not checked | yes: `src/background/config.js` fetches `configs/v1.json` from Ghostery's CDN |
| Built-in filter list updates | weekly download of EasyList, EasyPrivacy, EasyList Cookie List (can be switched off); otherwise with releases | with extension releases (uBOL FAQ, last edited 2026-08-24); the source also has user-imported lists | not checked | not checked |
| Element picker / custom filters | yes / yes (element hiding only, `site##selector`) | yes / yes (`picker-ui`, `zapper-ui`, `filter-editor` in the source) | yes / yes (assistant, user rules editor) | yes / yes (`element-picker.js`, `custom-filters/`) |
| Log of what was blocked | counts only (popup) | yes (`matched-rules.html`) | yes (filtering log) | yes (`logger.js`) |
| Blocks whole pages (`$document`) | no: the 572 EasyList `$document` filters are skipped | yes (`strictblock.html`) | not checked | not checked |
| Firefox build | no | yes (`uBOL-home/firefox`) | yes (`manifest.firefox.ts`) | yes (`manifest.firefox.json`) |
| Reproducible build with a verify script | yes ([REPRODUCIBLE.md](REPRODUCIBLE.md)) | not checked | not checked | not checked |
| Ads blocked on real sites | UNTESTED against the others | UNTESTED | UNTESTED | UNTESTED |
| Page load, video start, memory | UNTESTED (benchmark pending) | UNTESTED | UNTESTED | UNTESTED |

Permission lists are what the manifest asks for at install. More permissions do not by
themselves mean worse behaviour: AdGuard and Ghostery use `webRequest`, `tabs` and the others for
features AdBrake does not have, such as a full request log. Fewer permissions mean less that can
go wrong.

## Where uBlock Origin Lite wins

- **Track record and trust.** Years of releases by the uBlock Origin team, a very large user
  base, and it is the usual recommendation (REPORTED: Hacker News threads, 2026). AdBrake has
  one maintainer and no public issue history yet.
- **Filter quality.** uBOL ships rules from the people who maintain uBlock Origin's own lists
  and scriptlets. AdBrake converts EasyList, EasyPrivacy and the EasyList Cookie List and skips
  what Chrome's rule engine cannot express (4,156 of 77,788 EasyList filters on the 2026-11-13
  lists: `$popup`, `$document`, procedural cosmetics, list scriptlets); its own scriptlets cover
  YouTube only.
- **Whole-page blocking** of known bad sites (`$document`, with a warning page). AdBrake has none.
- **Tools:** a matched-rules view and an element zapper. AdBrake shows counts only.
- **Fewer outgoing requests.** uBOL's built-in lists change only with extension updates (FAQ);
  AdBrake downloads three lists once a week unless you turn that off. That keeps AdBrake's lists
  fresher between releases, but it is network traffic uBOL does not make.
- **Firefox.** uBOL has a Firefox build; AdBrake is Chromium-only.

## Where AdGuard and Ghostery win

- Larger teams and long histories (GitHub API, 2026-12-01: AdGuard browser extension 4,596
  stars, Ghostery extension 1,774 stars; both pushed to that day).
- A full log of blocked requests and Firefox builds. AdGuard offers many more filter lists to
  choose from.

## Where AdBrake is different

Design choices you can check in the source, not measured advantages.

- **No telemetry, no tracking, no remote code** (only filter lists and a signed data file are downloaded), and a short permission list (no
  `tabs`, `webRequest`, `webNavigation`, `cookies` or `userScripts`). Ghostery's source has both
  telemetry (on by default for Chromium) and a remote config file; AdGuard's has telemetry (off by
  default).
- **Reproducible build:** rebuild the store zip from source and compare it byte for byte, or
  compare an installed copy file by file ([REPRODUCIBLE.md](REPRODUCIBLE.md)).
- **List updates without store review:** EasyList-family data is refreshed weekly in the
  browser (data only; code changes still need a release).
- **Tracking parameters and GPC:** strips 102 known tracking parameters from page addresses and
  sends Global Privacy Control, both on by default.
- **Twitch:** tries an ad-free "backup stream" when a live stream has an ad. In our automated
  runs Twitch served no ad, so this is not proven (see [TESTING.md](TESTING.md)).
- **MIT licence** (the others are GPL-3.0).

## Limits of this comparison

- We did not install or run uBOL, AdGuard or Ghostery for this page. Rows marked CHECKED come
  from reading their public repositories on 2026-12-01; a store build can differ from the
  repository's default branch.
- "None found" for uBOL telemetry and remote config means we did not find it in the FAQ and the
  file list, not a line-by-line audit.
- When the benchmark has run, its results replace the UNTESTED rows, whichever way they go.

## Appendix: Twitch-specific tools (2026-11-12)

An earlier version of this file (written 2026-11-12 for version 1.0.0, then a Twitch-only
extension) compared Twitch tools: Purple-adblock, TTV-AB, ryanbr's vaft scripts, ttv-lol-pro and
uBlock Origin with a scriptlet. It is in git history: `git show 6294543:docs/COMPARISON.md`. Its
statements about our own extension (version, Twitch-only host permission) are out of date. Its
main points still stand: AdBrake uses the same worker-hook and backup-stream technique as Purple,
TTV-AB and vaft, with the same known risks (freezes, black screen when every backup has ads);
ttv-lol-pro sends Twitch requests through third-party proxies, which AdBrake does not; and none of
these tools, AdBrake included, had a test result proving it worked on the day of writing.
