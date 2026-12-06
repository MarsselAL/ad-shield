# Chrome Web Store listing text

Copy each block into the dashboard's **Store listing** tab. Same text works for Edge and Opera
(see `edge-opera.md`).

## Name
`AdBrake – Ad Blocker`  (max 75 chars; no keywords, no "YouTube"/"Twitch" in the name; see `review-risks.md`)

## Summary / short description (max 132 characters)
```
Free, open-source ad, tracker, cookie-banner and video-ad blocker. No telemetry, no remote config.
```
(98 characters; identical to the manifest `description`, which is the Web Store summary.)

## Detailed description (plain text; paste as is)
```
AdBrake is a free, open-source ad blocker for Chrome (and other Chromium browsers).

WHAT IT DOES
• Blocks ad and tracker requests using public, community-maintained filter lists (Chrome's declarativeNetRequest, so AdBrake never reads the pages you visit to block them).
• Hides ad boxes and cookie-notice banners with element-hiding CSS.
• Removes cookies from third-party requests to about 3,800 known tracker domains.
• Optionally clicks "reject" on cookie pop-ups (off by default; uses an open-source consent library).
• Strips known tracking parameters (utm_*, fbclid, gclid and about 40 others) from links you open.
• Video sites: removes ad data from the player and feed on supported video sites, and on supported live-streaming sites plays an ad-free copy of the stream when one is available. These sites change often, so it can stop working until an update. Some ads cannot be removed.
• Pick an element on any page and hide it for good ("Hide an element"); your own filters are editable in Settings.
• Per-site switch in the popup: turn AdBrake off for a site that breaks.
• Filter lists update about once a week (can be turned off).

PRIVACY
• No telemetry, no analytics, no accounts, no remote configuration, no remote code. Nothing you browse is sent to the developer; there is no developer server.
• Settings, your site list and your own filters stay in your browser.
• "Report a problem" in the popup is opt-in: nothing is collected or sent unless you press it. You see the exact text, can remove any line, then copy it or open a pre-filled GitHub issue that you submit yourself. AdBrake sends nothing.
• The only network requests AdBrake makes itself: the weekly download of three public filter lists from their official hosts (can be turned off), and, on a supported live-streaming site, requests to that site's own servers for an ad-free copy of the stream you are watching.
• The weekly update downloads plain-text filter lists and turns them into blocking rules: data, not code. All program code is in the package.
• Check it yourself: the service worker's Network tab (chrome://extensions, Developer mode, "Inspect views") shows every request AdBrake makes. The source code and a step-by-step check are linked below.
• Free and open source under the MIT licence. Third-party components and their licences are listed in the source repository (NOTICE.md).

PERMISSIONS, ONE BY ONE
• Read and change data on all websites (host access): blocking, cookie stripping and banner hiding must work on every site. AdBrake does not read, copy or send the pages you visit and keeps no browsing history.
• declarativeNetRequest: the browser's own rule engine blocks ad and tracker requests. The browser applies the rules; AdBrake does not see or log your requests.
• declarativeNetRequestFeedback: used only when you open the popup, to count what was blocked on that tab, and for the badge number. Nothing is logged or sent.
• scripting: injects AdBrake's own packaged hiding styles and page scripts, and the element picker when you click it. Never code from the internet.
• storage and unlimitedStorage: settings and the updated filter lists, kept on your computer only (several megabytes). Not synced, not sent.
• alarms: one weekly alarm for the filter-list update. None while automatic updates are off; nothing else is scheduled.
Not requested: tabs, browsing history, cookies, web request interception, proxy, downloads.

HOW WE TEST
Every change runs an automated test suite (rule conversion, every network rule checked against the browser's rule format, package contents) and a test in a real browser. Speed and memory have not been measured yet, so AdBrake makes no speed claims; a public benchmark is in progress and its method and results will be published in the source repository, whichever way they go. Builds are reproducible: anyone can rebuild the package from the source and compare it.

LIMITS
Not every ad can be blocked (Chrome's rule system cannot express every filter type). Do not run several ad blockers at once. AdBrake is independent and not affiliated with any website or filter-list project.

SUPPORT
AdBrake is free. If it saves you time, an optional tip is welcome: https://revolut.me/marsel951u
Now and then, after a milestone, the popup may show a short optional message asking for support. It never appears on web pages, can be dismissed for 60 days or for good, and can be turned off in Settings.

SOURCE CODE AND ISSUES
https://github.com/MarsselAL/ad-shield
```
Notes: v1 was rejected for keyword spam (Yellow Argon, 22 Nov 2026) over the line listing
"YouTube, Google, Twitch, Amazon, EasyList or DuckDuckGo". The text above names no third-party
brands at all; keep it that way (attribution lives in NOTICE.md, not the listing).
"No telemetry / no remote config / no remote code" are true (see `privacy-policy.md`).
No speed or performance claims ("faster", "lighter", "videos start sooner") anywhere in the
listing until `docs/benchmarks/` has published results; the permission lines above match the
README table and `permissions.md`. The repo is private
today; the GitHub link must go live (repo public) before submission or be removed.
The Revolut link is the only donation link in the listing, as requested. The settings page also
shows USDC and BTC addresses (see `review-risks.md`, risk 6); the popup shows only the Revolut link
and its QR code, plus the occasional support note described in the listing text.

## Edge search terms (max 7, ≤30 chars each, ≤21 words total)
Edge Partner Center › Store listings › Search terms; one term per box:
1. `ad blocker`
2. `adblock`
3. `popup blocker`
4. `video ad blocker`
5. `tracker blocker`
6. `cookie banner blocker`
7. `free open source privacy`
(7 terms, 17 words. Generic terms only: no third-party brand names, as in the listing text.)

## Category
**Productivity** (Chrome has no "Ad blocker" category; ad blockers sit under Productivity or, in
the newer list, "Tools"). Pick whichever of the two the dashboard offers; "Productivity" is the
safest.

## Language
English (single language). Set the manifest `default_locale` only if you add `_locales/`; not needed.

## Other dashboard fields
| Field | Value |
|---|---|
| Official URL | none (or the GitHub repo once public) |
| Homepage URL | https://github.com/MarsselAL/ad-shield (once public); or the Pages site https://marsselal.github.io/ad-shield/ |
| Support URL | https://github.com/MarsselAL/ad-shield/issues (enable Issues first) |
| Privacy policy URL | https://marsselal.github.io/ad-shield/store/privacy-policy.html (live once the repo is public and Pages is on: `SUBMIT-NOW.md` step G) |
| Mature content | No |
| Pricing | Free; no in-app purchases |
| Visibility | Public (suggest starting with **Unlisted** for a first review, then switching to Public) |
| Regions | All |
| Test instructions (optional but advisable) | "No account needed. Install, open any news site and the popup shows blocked counts. YouTube/Twitch features need no login. Settings page: right-click icon > Options." |
