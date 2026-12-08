# AdBrake — Privacy Policy

_Last updated: 8 December 2026. Applies to AdBrake version 2.0.7; the parts about phishing warnings and the signed rules
file do not apply to earlier versions._

**Short version: AdBrake does not collect, store on any server, sell or share any personal
data. There is no developer server that receives anything from it.**

## What AdBrake does not do
- No analytics, telemetry, crash reporting, advertising IDs or accounts.
- No data about the pages you visit, your searches, your browsing history, cookies or content is
  sent to the developer or any third party. The only way anything reaches the developer is a
  problem report that you write and submit yourself (see "Report a problem" below).
- No remote code: all program code is in the installed package. Filter lists and a signed rules
  file are downloaded as data and can only adjust features already in the extension.

## What is stored on your device
Using `chrome.storage` (local to your browser profile), AdBrake keeps: your settings, the list
of sites where blocking is off, your own element-hiding filters ("My filters"), simple counters
(how many ads/trackers were blocked), the downloaded filter lists with their version
information, the current signed rules file, and the phishing-listed sites you chose to
"Continue anyway" to (you can clear these in Settings). This data never leaves your browser through AdBrake. Removing the extension
deletes it.

## Phishing warnings (checked on your device)
While the Scam shield is on (the default), AdBrake reads the address of each web page you open
and compares its host name with a list built into the extension, made from Phishing.Database and
MetaMask's eth-phishing-detect. The list is updated with new AdBrake releases. **Nothing is sent
anywhere** for this check, and the addresses are not logged. If a site is listed, AdBrake shows its
own warning page instead. That page's address contains the address you were opening, so it can
appear in your browser's own history. A listed page may begin to load for a moment before the
warning replaces it. You can turn the warnings off in Settings.

AdBrake can also warn about some other common scam tricks that web pages use. These checks also run
on your device and send nothing.

## Network requests the extension makes itself
1. **Weekly filter-list update** (on by default; switch it off in Settings, or press "Update now"
   to run it manually). It downloads three public text files with a plain HTTPS GET, with
   cookies omitted and no identifiers added: `https://easylist.to/easylist/easylist.txt`,
   `https://easylist.to/easylist/easyprivacy.txt` and
   `https://secure.fanboy.co.nz/fanboy-cookiemonster.txt`. Like any web request, the servers
   that host these files can see your IP address and the time of the request. Their operators
   have their own policies. The files are treated purely as data and converted in your browser
   into blocking rules.
2. **Signed rules file** (same setting as the filter lists: off when automatic updates are off).
   About every six hours AdBrake downloads two small files from the project's GitHub Pages site
   (`https://marsselal.github.io/ad-shield/`): the rules file and a withdrawal list that can cancel
   it. Plain HTTPS GET, cookies omitted, nothing about you or your browser added by AdBrake; like
   any web request, GitHub can see your IP address and the time, under GitHub's privacy policy.
   The files are data, not code. AdBrake uses them only if their digital signature matches a key
   built into the extension and they have not expired. They can only adjust features already in
   the extension (today: add blocking rules for requests to YouTube and Twitch servers).
3. **On Twitch pages only, when a stream contains an ad:** the extension, from the Twitch page,
   asks Twitch's own servers (`gql.twitch.tv`, `usher.ttvnw.net`) for the same stream as another
   player type. These are the same kind of requests Twitch's own player makes, they go only to
   Twitch, and are subject to Twitch's privacy policy.

AdBrake makes no other network requests. The element picker, My filters, tracking-parameter
removal, cookie stripping and the per-site switch run entirely locally.

## Report a problem (only when you use it)
The popup has a **Report** button for "Ad got through", "Site broken" or another problem. Nothing
is collected, stored or sent unless you press it, and even then AdBrake sends nothing itself:
- Pressing **Report** opens a panel that shows the exact report text. You choose the kind of
  problem, can write a note, and can untick any line; the text updates as you go and is exactly
  what is copied or filled in.
- The report can hold only: the site's name (the full page address only if you tick "Full page
  address", off by default), the AdBrake version, the browser's name and version (for example
  "Chrome 142"), this site's AdBrake settings, the blocked counts the popup shows for the tab, and
  your note. On YouTube and Twitch tabs it can also hold the video player's state (playing,
  paused, buffering), its error code, whether an ad is showing and the kind of stream (live,
  video, clip, short); this is read from the page once, when you open the panel, and on Twitch
  AdBrake's own status for the tab is added. It never holds cookies, account or user names,
  channel or video ids, titles, page text, filter lists or browsing history.
- **Copy report** puts the text on your clipboard. **Open GitHub issue** opens a github.com page
  in a new tab with the text filled in; you decide there whether to submit it (that page is
  GitHub's, under GitHub's privacy policy). Closing the panel discards the text; nothing is kept.

## What the permissions are used for
AdBrake asks for access to all websites so its blocking and hiding rules can apply on every
site. It uses that access to block or modify requests, to hide page elements and to check each
page's address against the phishing list on your device; it does not copy or transmit page content
or the addresses you visit. See the extension's description for a permission-by-permission
explanation.

## How to check this yourself
- **Watch the network:** open `chrome://extensions`, turn on Developer mode, click AdBrake's
  "service worker" link under "Inspect views" and open the Network tab. Every request the
  extension's background makes is listed there: only its own files, the three filter-list
  addresses above when an update runs (Settings > "Update now" starts one), and the two signed
  rules files on `marsselal.github.io`.
- **Read the source:** the README section "Check it yourself" lists the one command that finds
  every place in the code that can make a request, and what each one does:
  https://github.com/MarsselAL/ad-shield#check-it-yourself
- **Check the package:** the build is reproducible; `tools/verify_build.py` compares an installed
  copy with a build from the source, file by file:
  https://github.com/MarsselAL/ad-shield/blob/main/docs/REPRODUCIBLE.md

## Support links
The popup and settings page contain an optional "Support" link (and payment addresses) that open
or display text only. Nothing is sent when they are shown. If you open the link, you visit a
third-party website (Revolut) governed by its own policy.

## Children
AdBrake collects no data from anyone, including children.

## Changes
If this policy changes it will be updated here with a new date, and the change noted in the
release notes.

## Contact
Open an issue at https://github.com/MarsselAL/ad-shield/issues, or use the developer contact
e-mail shown on the extension's store page.

## Open source
Source code (MIT): https://github.com/MarsselAL/ad-shield — you can verify the statements above.

---
## Hosting (for Marsel, delete this section from the published copy)
- Publish `privacy-policy.html` via GitHub Pages (repo Settings > Pages > deploy from branch,
  folder `/docs`): URL becomes `https://marsselal.github.io/ad-shield/store/privacy-policy.html`.
  Pages on a private repo need a paid plan; make the repo public first. The `.html` is generated
  from this `.md` without this hosting section.
- Contact: GitHub issues, or the developer e-mail the store dashboards publish (set it in each
  dashboard's account settings; no address is written in this repo).
- Regenerate the `.html` after editing this file: `python3 -I tools/privacy_html.py`.
- Statements verified against the code on 8 Dec 2026 (branch of the 2.0.7 test build): the only
  external addresses the background requests are the three list URLs in `src/shared/lists.js` and
  the two `config.hotfix` URLs, both through `download()` in `src/background/updater.js` (https only,
  `credentials: 'omit'`); the Twitch requests are made by `src/page/page.js` / `src/worker/` with
  the page's own fetch; no `sendBeacon`, `WebSocket`, `EventSource`; no `eval` / `new Function`
  in `src/` or `vendor/autoconsent/`; the other `fetch()` calls read files inside the package via
  `chrome.runtime.getURL`; `XMLHttpRequest` in `src/page/page.js` reads Twitch's own worker
  script synchronously to wrap it (same-origin Twitch URL only). Re-check before each release.
