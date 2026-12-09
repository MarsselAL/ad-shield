# Submit AdBrake 2.0.7: click by click

Pushing, merging, publishing, logins, accepting terms and clicking Submit are **yours**.
Texts to paste come from `listing.md` and `permissions.md`; images are in `images/`
(slots: `assets-checklist.md`).

## 0. TODO-confirm (do this first, against the final merged build)

The store text was written before the last code branch was finished. For each line: if it is true in the build, tick
it; if not, do what it says.

- [ ] **Clipboard fake-CAPTCHA guard** ships.
- [ ] **Wallet-signing warnings** ship.
- [ ] **Lookalike-domain warnings** ship.
  - If **none** of these three ship: delete the "More scam warnings" bullet in `listing.md`, the paragraph starting
    "AdBrake can also warn about some other common scam tricks" in `privacy-policy.md`, then run
    `python3 -I tools/privacy_html.py`.
  - If any ship: check they really send nothing, store nothing the policy does not list and add no permission
    (otherwise update `privacy-policy.md` and `permissions.md`).
- [ ] **Hotfix channel is on:** `src/config.js` `hotfix.url` / `revokeUrl` are real
  `https://marsselal.github.io/ad-shield/...` addresses, not `.invalid`, and both files open in a private window.
  If it stays off: remove the rules-file wording (`listing.md`, `privacy-policy.md`, `permissions.md`, `README.md`,
  `CHANGELOG.md`, image 4 in `images/src/make_pages.py`).
- [ ] **Hotfix scope:** it still only adds block rules for YouTube / Twitch requests. If the build also applies
  selectors or script settings, update the "today:" sentence in `privacy-policy.md` and `permissions.md`.
- [ ] **Manifest `description`** (becomes the store summary) is the "Summary" line of `listing.md`. The old one says
  "no remote config", which is no longer true.
- [ ] **Popup tagline** (`src/popup/popup.html`) no longer says "faster". It reads "Blocks ads and trackers. Warns about scams.",
  which is what the screenshots already show.
- [ ] **Screenshots** match the final popup and settings page; if either changed: `python3 -I tools/store_shots.py`
  (use a copy of the repo, so that Chrome's `_metadata/` folder does not land in your checkout).

## A. Put the branches together
1. Ask Claude to merge the final code branch (`claude/final-code-2-0-7-a2162b`) and the store-docs branch
   (`claude/store-docs-2-0-7-a1a110`), then go through part 0.
2. `bash tests/run.sh` must end with `ALL TESTS PASSED`.
3. `python3 -I tools/live_test.py --smoke` must pass.
4. `python3 -I tools/package.py` makes `dist/adbrake-2.0.7-store.zip` (**upload this one**) and
   `dist/adbrake-2.0.7.zip` (GitHub release, sharing by hand).
5. Unzip the store zip into a new folder, **Load unpacked**, and try: counts on a news site, popup **Report**
   (preview only), Settings > Scam shield, Settings > "Update now".

## G. GitHub (github.com/MarsselAL/ad-shield)
Do this **before** the stores: the privacy policy and the rules file are served from here.
1. Merge into `main` and push (your yes). The hotfix private key (`keys/`) must **not** be in the repo.
2. Check once: repo public, Issues on, Settings › Pages = branch `main`, folder `/docs`.
3. Wait a few minutes, then open in a private window:
   - https://marsselal.github.io/ad-shield/store/privacy-policy.html (dated 8 December 2026)
   - the two hotfix addresses from `src/config.js`
4. Releases › Draft a new release › tag `v2.0.7` on `main`, title `AdBrake 2.0.7`, notes = the 2.0.7 entry of
   `CHANGELOG.md`, attach both zips, **Publish**.

## C. Chrome Web Store (chrome.google.com/webstore/devconsole)
1. Open the AdBrake item › **Package** › **Upload new package** (no item yet: **Add new item**) ›
   `dist/adbrake-2.0.7-store.zip`.
2. **Store listing** tab:
   | Field | What to put |
   |---|---|
   | Description | "Detailed description" block from `listing.md` |
   | Category | Productivity (or "Tools") |
   | Language | English |
   | Store icon | `images/store-icon-128.png` |
   | Screenshots | **remove the old ones**, then `shot-1-ads.png`, `shot-2-video.png`, `shot-3-cookies.png`, `shot-4-scam.png`, `shot-5-popup.png` in order |
   | Small / marquee promo tile | `images/promo-small.png`, `images/promo-marquee.png` |
   | Homepage URL | `https://marsselal.github.io/ad-shield/` |
   | Support URL | `https://github.com/MarsselAL/ad-shield/issues` |
   | Mature content | No |
3. **Privacy** tab (text in `permissions.md`):
   - Single purpose, then each permission box from the table. **All were reworded: paste them again.**
   - Remote code: **No, I am not using remote code** (if there is a comment box, add the quoted reviewer sentence).
   - Data usage: tick **none**; tick the **three** certifications.
   - Privacy policy URL: `https://marsselal.github.io/ad-shield/store/privacy-policy.html`
4. **Test instructions**: the value from the last table of `listing.md`.
5. **Submit for review**. If the dashboard offers staged rollout, start low. Do not resubmit while in review.

## E. Microsoft Edge Add-ons (partner.microsoft.com › Edge)
1. Existing extension › **Update** › upload the store zip (or **Create new extension**).
2. Properties: category Productivity; privacy policy URL, website and support URL as above.
3. Store listings › English: description from `listing.md`; short description = its Summary line; logo
   `images/store-icon-300.png`; the five screenshots; both promo tiles; the 7 search terms.
4. **Publish**; in "Notes for certification" paste the test instructions and the permission table.

## O. Opera add-ons (addons.opera.com/developer)
1. Upload the store zip (new version of the item, or **Upload extension**).
2. Same texts and images; name `AdBrake – Ad Blocker`; icons 64 and 128; licence MIT; source
   `https://github.com/MarsselAL/ad-shield`.
3. Notes for the moderator (paste):
   ```
   Ad blocker built on declarativeNetRequest. No account needed: install, open any news site, click the icon to see counts.
   No remote code and no tracking. Filter lists and a signed rules file are downloaded as data and can only adjust features already in the extension.
   The "Remove tracking parameters" option removes known tracking parameters only and opens AMP links at the publisher's own address. It adds, replaces or redirects no referral or affiliate parameters.
   Turn off Opera's built-in ad blocker when comparing.
   ```
4. **Submit for moderation**.

## After approval
1. Store links into `README.md` ("Install").
2. Watch reviews and GitHub issues for a few days (`release.md` step 8).
