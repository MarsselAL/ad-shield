# Images and listing assets

Sizes per [Chrome: supplying images](https://developer.chrome.com/docs/webstore/images). Check the dashboard on the day: it
shows what it marks as required.

## Files ready (docs/store/images/, made 8 Dec 2026 for 2.0.7)

**Icon (AdBrake 2.0.3):** done. The new AdBrake icon (light app tile, red shield, black/red "A")
is in `icons/source/adbrake-icon-master.png` (full size, transparent corners; not shipped in the
zip). `python3 -I tools/make_icons.py` rebuilds every icon from it: `icons/icon16.png` and
`icon32.png` are the shield alone, cropped tight for the toolbar; `icon48.png`, `icon128.png` and
`src/icon128.png` are the whole tile; `store-icon-64/128/300.png` are the tile with Chrome's 1/8
padding per side.

Screenshots 1-4 and the marquee are **before/after pairs of real captures**; screenshot 5 is the popup
(with **Report**) and the settings page. Everything is made by `python3 -I tools/store_shots.py`
(about 3 minutes, headless Chrome, nothing from the internet). Compositions only add headlines,
labels and browser-like frames around the captures; each before/after image carries the small print
"Demo page. Real capture of AdBrake 2.0.7; left: the same page in Chrome without it."

**How the captures are made**
- Demo pages: `docs/store/images/src/demo/` (fictional sites: "The Daily Example" article, "Example
  Video", "Example Recipes", a fake "Account security check" page with no form). The fake ads are
  brand-free SVGs in `demo/ads/` ("WIN A LUXURY CRUISE!", "LOSE 10 KG", "FLIGHTS -90%", ...).
- Served by a local HTTPS server on 127.0.0.1 (self-signed, Chrome runs with
  `--ignore-certificate-errors`). Chrome maps **every** host to it:
  `--host-resolver-rules="MAP * 127.0.0.1:<port>, EXCLUDE localhost"`. So the pages load as
  news.example.com, video.example.net, recipes.example.org and account-security-verify.com, and their
  tags request real ad and tracker addresses (picked with `testMatchOutcome` so the shipped static
  rules block them), but every request ends at the local server, which answers by path.
- **After**: Chrome with a copy of the extension loaded unpacked (the copy leaves out `_metadata/`,
  so a `_metadata/` in the checkout is never touched). Ads are removed by the extension's own
  network rules and generic cosmetic CSS; nothing is hidden by the tool. The popup is opened as a
  background tab of the same window, so its counts are what it really counted on that page
  (`raw/counts.json`).
- **Before**: a second headless Chrome with the same flags and the same server, **without the
  extension**.
- Cookie page: the shipped autoconsent rule that matches `dialog.cookie-consent` clicks its
  `button[value=no]` ("Reject all"); the page's own script then shows "Cookie choice: rejected".
  **Auto-reject is a settings switch, off by default.** The tool switches it on with a real click on
  the settings page before that page (and off again after), and the shot says so and shows that row.
  With the default settings the banner is not rejected (it is not on the cookie list's generic
  selectors either), so this shot shows an opt-in feature.
- Scam page: account-security-verify.com is on the shipped phishing list (`rules/phishing.bin`,
  checked with `src/shared/phishset.js`); AdBrake sends the tab to its warning page.

**Edits in the captures** (no third-party names, `review-risks.md` risk 6): the popup's tip button
reads "Support AdBrake"; the store variant of the settings page hides rows naming YouTube/Twitch and
the USDC/BTC addresses, and "My filters" holds three example rules; on the warning page the two
credited list names ("Phishing.Database and MetaMask eth-phishing-detect") are cut from the lead
sentence (the shot's small print says so); in the settings row for auto-reject the credit
"(DuckDuckGo autoconsent)" is cut. Counts are never edited. The popup tagline reads "Blocks ads and
trackers. Warns about scams." as it renders. `docs/store/images/src/make_pages.py` holds the
headlines and layout, `raw/` the captures.

Counts captured (9 Dec 2026 run): article 9 ads, 5 trackers; video page 5 ads, 3 trackers (overlay
and banners; no pre-roll is claimed); cookie page 1 cookie banner, 1 tracker.

| Store slot | File | Size |
|---|---|---|
| Chrome: Store icon | `store-icon-128.png` (the `icons/icon128.png` tile with 16 px padding) | 128x128 |
| Chrome: Screenshot 1 | `shot-1-ads.png` "Ads gone. Page intact." (article before/after, popup: 9 ads, 5 trackers) | 1280x800 |
| Chrome: Screenshot 2 | `shot-2-video.png` "Watch without the clutter" (video page before/after, popup: 5 ads, 3 trackers) | 1280x800 |
| Chrome: Screenshot 3 | `shot-3-cookies.png` "Cookie pop-ups: rejected for you" (auto-reject switched on; popup: 1 cookie banner) | 1280x800 |
| Chrome: Screenshot 4 | `shot-4-scam.png` "Warns before known scam sites" (fake sign-in page / AdBrake warning page) | 1280x800 |
| Chrome: Screenshot 5 | `shot-5-popup.png` "Simple popup. Every feature a switch." (popup with Report, settings) | 1280x800 |
| Chrome: Small promo tile | `promo-small.png` | 440x280 |
| Chrome: Marquee promo tile | `promo-marquee.png` (article without / with AdBrake) | 1400x560 |
| Edge: Extension logo | `store-icon-300.png` (same artwork, `tools/make_icons.py` at 300 px) | 300x300 |
| Edge: Screenshots (up to 10) | `shot-1` … `shot-5` | 1280x800 |
| Edge: Small promotional tile | `promo-small.png` | 440x280 |
| Edge: Large promotional tile (optional) | `promo-marquee.png` | 1400x560 |
| Opera: Icon 64x64 | `store-icon-64.png` | 64x64 |
| Opera: Icon 128x128 | `store-icon-128.png` | 128x128 |
| Opera: Screenshots | `shot-1` … `shot-5` | 1280x800 |
| GitHub README / Pages | `shot-1-ads.png` (+ the others in a grid; README and docs/index.html still name the old files) | 1280x800 |

All PNG, no transparency in screenshots and tiles (checked: `hasAlpha: no`), square corners.
No YouTube or Twitch logos or names, no real news or ad-network brand, appear in any image. Icons checked at 16, 32, 48 and 128 px on
white and dark: clean edges, the "A" readable down to 16 px.

## Other
- Zip: `python3 -I tools/package.py` (excludes `_metadata`, tests, docs). Chrome rejects a zip
  with an `_metadata` folder, and `tools/package.py` already skips it; verify with `unzip -l`.
- Manifest `description`: at most 132 characters; use the Summary line of `listing.md`.
