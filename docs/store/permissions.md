# Privacy practices tab: answers

## Single purpose (one sentence)
> AdBrake blocks unwanted content — ads, trackers, tracking cookies and cookie banners — on
> the web pages the user visits, including video ads on YouTube and Twitch, and warns before known
> scam pages.

(Everything in the extension serves that: rules, hiding CSS, the per-site switch, the element
picker, tracking-parameter removal, the scam warnings and the filter-list updater. The donation link is incidental.
See `review-risks.md` risk 1 about "single purpose".)

## Permission justifications (paste one per box)

| Permission | Justification |
|---|---|
| `declarativeNetRequest` | Core function: static rulesets built from EasyList/EasyPrivacy block ad and tracker requests, strip third-party cookies, and remove tracking parameters; one dynamic rule implements the user's per-site allowlist, updated filter lists are installed as dynamic rules, and the signed rules data file can add further block rules for YouTube and Twitch requests only. |
| `declarativeNetRequestFeedback` | Used only to call `getMatchedRules` once when the popup opens, to show the user how many ads, trackers and cookie banners were blocked on the current tab, and for the toolbar badge count. No matches are logged or sent anywhere. |
| `scripting` | Registers and injects the extension's own bundled content: element-hiding CSS, the site-specific hiding injected per site, the user's own hiding filters, the element picker (only when the user clicks "Hide an element"), the bundled page scripts that remove ad data on YouTube, and, only when the user opens the popup's "Report a problem" panel on a YouTube or Twitch tab, one bundled function that reads the video player's state (playing / paused, error code, whether an ad is showing, live or not) for the report the user previews. No remote code is injected. |
| `storage` | Saves the user's settings, per-site allowlist, own filters, counters, the downloaded filter lists and rules data, and the phishing-listed sites the user chose to continue to, locally (`chrome.storage.local` / `session`). Nothing is synced or sent. |
| `unlimitedStorage` | The updated EasyList/EasyPrivacy/cookie-list rules and site-specific hiding data stored locally are several megabytes, above the default `storage.local` quota. |
| `alarms` | The weekly filter-list update (and a one-off check shortly after install/start), a check about every six hours for the signed rules data file and a timer for its expiry, and the end of a one-hour per-site pause. No update downloads happen while "Update filter lists automatically" is off. |
| Host permission `<all_urls>` | Blocking, hiding and cookie rules must apply on every site the user visits; `modifyHeaders` rules (stripping third-party tracker cookies), content-script CSS registration, cookie-banner handling and `scripting` injection all need host access. The phishing warning reads the address of each page being opened (`tabs.onUpdated`, visible through this host access) and checks it on the device against a list packaged in the extension. Page content and addresses are not transmitted. |

Not requested: `tabs`, `webRequest`, `webNavigation`, `cookies`, `history`, `proxy`, `activeTab`.
(Note: `chrome.tabs` calls and events are used without the `tabs` permission. Tab addresses are visible
to the extension through its host access; the phishing check and the popup's report use them on the device.)

## Remote code
**Select: "No, I am not using remote code."**

Basis (checked in the source): all JavaScript is in the package; no `<script src>` to external
hosts, no `eval`, `new Function`, `importScripts` of URLs, or code built from downloaded strings
(autoconsent is vendored, unmodified, and its "eval snippets" are functions bundled in the
package, run via `scripting.executeScript({func})`). The weekly update downloads **text filter
lists** which are parsed into declarative `declarativeNetRequest` rules and CSS selectors: data,
not code. A **signed JSON data file** from the project's GitHub Pages site is checked (Ed25519 signature,
sequence number, expiry, fixed allowlist of keys) and can only adjust features already in the package
(`docs/HOTFIX.md`). If the reviewer asks, paste: "No remote code and no tracking. Filter lists (EasyList,
EasyPrivacy, Fanboy Cookie List) and a signed rules file are downloaded as data and can only adjust
features already in the extension; no JavaScript is fetched or executed."

On Twitch the page script wraps Twitch's own worker script (read from twitch.tv) with the
extension's bundled worker code in a Blob worker. Twitch's code is the site's own; nothing is
loaded from the extension author's servers. Worth knowing in case of a question.

## Data usage checkboxes ("What user data do you collect?")
**Tick none of them**: AdBrake does not collect any of: personally identifiable information,
health, financial and payment info, authentication information, personal communications,
location, web history, user activity, website content.

"Report a problem" in the popup does not change this: nothing is collected or sent unless the user
presses Report, previews the text (each line can be removed) and then presses "Copy report"
(clipboard) or "Open GitHub issue" (a github.com page opens in a new tab with the text filled in;
the user decides there whether to submit it). The extension makes no network request for it and
stores nothing. "No telemetry" stays true.

The phishing check does not change it either: addresses are compared on the device with a packaged list and
are not sent. The signed rules file is a plain download with nothing added.

Reasoning on the two borderline ones: *Web history / Website content*: the extension processes
URLs and page elements locally to decide what to block, but does not collect (transmit or store
off-device) them. Google's definition of "collect" is transmitting data off the device, so none
is ticked. The per-site allowlist and counters stay on-device.

Then tick all three certifications:
- [x] I do not sell or transfer user data to third parties, outside of the approved use cases
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes

Privacy policy URL: https://marsselal.github.io/ad-shield/store/privacy-policy.html
(GitHub Pages from `/docs` on `main`; source `privacy-policy.md`, HTML made by `tools/privacy_html.py`).
