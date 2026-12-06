# Security audit: element picker, Zap, My filters (December 2026)

Scope: the element picker and Zap tool (`src/content/picker.js`, `src/shared/selector.js`,
`src/shared/pickerguard.js`), the popup that starts them (`src/popup/popup.js`), the background
handler that saves picker selectors (`src/background/general.js`), the "My filters" validator
(`src/shared/userfilters.js`), UI that AdBrake injects into pages, `web_accessible_resources`,
`postMessage` use, extension pages that read URL parameters, and filter-list sources.

Trigger: research items A2, B1, B2 (`docs/research-2026-12-01/github.md` on main). uBlock Origin
1.77.0 fixed a universal XSS through a website-driven picker and a clickjacking path; Ghostery
fixed picker selectors taken from page `postMessage`. GPL code was used for ideas only.

Line numbers refer to the code before this audit (commit `3794139`) unless marked "now".

## Summary

No critical or high-severity issue. The picker was already built against the uBO/Ghostery
attacks: it is injected on demand only, lives in a closed shadow root, acts on trusted events
only, refuses Hide while the panel is covered or altered (Intersection Observer v2), and the
background re-validates every selector, unescaped forms included. Four defence-in-depth gaps were
fixed.

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | Medium | Background saves a picker selector from any AdBrake content script, with no proof the user opened the picker | Fixed: one-time secret |
| 2 | Low | Picker save files the selector under `sender.tab.url`, which can change if the tab navigates while the message is in flight | Fixed: frame's own URL |
| 3 | Low | Selector generator copies tag names unescaped; the HTML parser allows `<a,div>` | Fixed: odd tags become `*` |
| 4 | Low | Twitch "Ad blocked" toast is a plain element in the page DOM | Fixed: closed shadow root |
| 5 | Info | Surrogate scripts are web-accessible to `<all_urls>`, so a page can detect AdBrake | Accepted |
| 6 | Info | A page can see that the picker is open (`<as-picker>` element, preview inline styles) | Accepted |

## Findings

### 1. Medium: picker save accepted without a picker session

- Where: `src/background/general.js:443-470` (`onPickerSave`), listener `:554-559`.
- What: the background stored `{type: 'as-picker-save', selector}` from any AdBrake content script
  in a tab's top frame. Today no content script relays page data under that type (the Twitch
  bridge forwards only `tab-hello` / `tab-event`, and `sender.id` is checked), so a page cannot
  reach it. But one future relay bug, or a new content script that forwards page messages
  (Ghostery's picker bug was exactly that), would let any web page write persistent "My filters"
  without a click.
- Fix: the popup creates a 128-bit random secret when the user clicks "Hide an element"
  (not for Zap, which saves nothing), stores it in `chrome.storage.session` under
  `pickerToken:<tabId>` bound to the injected document's `documentId`, with a 30-minute expiry, and
  passes it into the picker's isolated world. The picker sends it with the selector. The
  background refuses a save unless the secret, tab, top frame and document all match and it has
  not expired, and deletes it after a successful save. `chrome.storage.session` is not readable
  by content scripts (default access level; no `setAccessLevel` call, checked by a test). Pure
  logic in `src/shared/pickertoken.js`.
- Tests: `tests/pickertoken.test.js`; live: `tests/test_picker_live.py` (a save without or with a
  wrong secret stores nothing).

### 2. Low: picker host taken from the tab, not the frame

- Where: `src/background/general.js:386-390` (`topHost` prefers `sender.tab.url`), used by
  `onPickerSave` at `:446`.
- What: `sender.tab.url` is the tab's URL when the background handles the message; if the tab
  committed a navigation in between, the selector would be filed under the new site.
- Fix: the picker save uses `sender.url` (the top frame's own document URL). The `documentId`
  check of finding 1 also rejects a message from a document other than the one the picker was
  opened in.

### 3. Low: unescaped tag names in generated selectors

- Where: `src/shared/selector.js:66, 109, 148, 154` (`tagName.toLowerCase()`).
- What: the HTML parser accepts tag names such as `<a,div>` or `<x{y>`. The picker would propose
  `a,div` (every `div` on the site). Braces and the like were already refused by the validator,
  and the user sees the preview count, so the impact is a page tricking the user into an
  over-broad filter on that same site only.
- Fix: a tag is used only if it matches `^[a-z][a-z0-9-]*$`; otherwise the step uses `*`.
- Tests: selector cases for odd tag names.

### 4. Low: Twitch toast in the open page DOM

- Where: `src/content/bridge.js:96-126` (`showToast`).
- What: a plain `<div>` the page could restyle, read or remove; text is fixed (`textContent`), so
  no injection, but it was the only AdBrake-created UI outside a closed shadow root.
- Fix: the toast now lives in a closed shadow root on a host element, as the auto-refresh notice
  (`src/page/autorefresh.js`) and the picker already do.

### 5. Info: surrogates reveal the extension

- Where: `manifest.json` `web_accessible_resources` (8 files in `src/surrogates/`, `<all_urls>`).
- What: any page can fetch `chrome-extension://<id>/src/surrogates/noop.js` and learn that
  AdBrake is installed. The files are static no-op scripts; nothing else is exposed (popup,
  options and picker files are not web-accessible).
- Not changed: surrogates must be reachable for DNR redirects. `use_dynamic_url` would hide the
  ID but needs a live check that DNR redirects still work with it; left as a follow-up.

### 6. Info: the page can tell the picker is open

- `<as-picker>` is appended to `<html>`, and the live preview sets inline `display:none` on the
  matched elements. The page learns only what it already owns (its own DOM). It cannot read the
  shadow root (closed), drive the picker (untrusted events are ignored), or click Hide through
  an overlay (IO v2 guard plus `SETTLE_MS`).

## Checked and found sound

- **Starting or steering the picker from a page.** Injected only by the popup
  (`chrome.scripting.executeScript`, ISOLATED world, frame 0); the mode flag is set in the
  isolated world and deleted after reading. No `postMessage`, DOM event or URL parameter starts
  it. Every action checks `isTrusted` (`src/content/picker.js:233, 245, 274, 317, 329`); Hide and
  Enter also need `pickerGuard.blockReason` to pass (`src/shared/pickerguard.js:44-51`).
- **Reading the picker.** Closed shadow root (`picker.js:48`); host styled inline with
  `!important`; nothing from the page is parsed as HTML (no `innerHTML`, `insertAdjacentHTML`,
  `outerHTML`, `document.write`, `eval` or `new Function` anywhere in `src/`).
- **Clickjacking.** IntersectionObserver with `trackVisibility` on the panel (`picker.js:332-345`);
  no backdrop-filter so IO v2 can report true; page CSS cannot override the host's inline
  `!important` opacity/visibility; effects on ancestors are seen by IO v2.
- **Selector validation before CSS.** `src/shared/userfilters.js:34-82` refuses `{ } ; <`,
  comments, `@import`, `@` at-rules, `url(` / `image-set(` / `image(` / `cross-fade(` /
  `element(` / `src(` / `expression(`, control characters, unbalanced brackets and quotes,
  trailing backslash. Each test runs on the raw text and on the CSS-unescaped text (`\7b`,
  `\00007b`, `\{`, `\75 rl(`), so escaped forms are caught. Checked again on load (`normalize`),
  on apply (`selectorsFor`) and in the options page. Each selector becomes its own rule, so an
  invalid one drops only itself. Existing tests: `tests/userfilters.test.js:35-60`.
- **Site of a saved selector.** Taken from the sender, never from the message.
- **`postMessage('*')`.** None. The only `postMessage` calls are to AdBrake's own Twitch
  worker (`src/page/page.js:82`, `src/worker/worker-main.js:37`), not cross-window.
- **Extension pages reading URL parameters.** Only `options.html#log=<digits>`
  (`src/options/requestlog.js:21`), digits only, used to preselect a tab; the options page is not
  web-accessible, so pages cannot frame or open it.
- **Messages leaking the extension origin.** Content scripts answer only AdBrake senders
  (`sender.id` checks in `bridge.js:160`, `content/general.js:92`, background listeners);
  page-facing events (Twitch bridge `CustomEvent`) carry settings and stats names only.
- **Page content adding or enabling a trusted list.** List URLs are a fixed table
  (`src/shared/lists.js:24-26`); there is no subscribe link handler, no user-added list URL, and
  list update / reset messages are accepted only from extension pages
  (`src/background/updater.js:229-234`). Downloaded lists never add scriptlets: `+js(`,
  procedural and `#$#` rules are skipped (`src/shared/filterlist.js:475-481`). Scriptlets come
  only from the packaged `rules/scriptlets.json`.
- **Scriptlet-created content.** `src/scriptlets/lib.js` creates no DOM elements.
