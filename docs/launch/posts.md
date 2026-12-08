# AdBrake launch posts (drafts, 26 Nov 2026)

Nothing here is posted yet. Each one is posted only after Marsel says yes to that exact text.
Fill in `<CHROME_URL>`, `<EDGE_URL>` (and `<FIREFOX_URL>` if listed) before posting.

Rules for every post: say you made it, one post per community, no vote requests,
no same-day cross-posting, answer every comment. Do **not** claim user counts or
"tested daily" until it's true. YouTube/Twitch may be named here (not on the store pages).

**No speed claims** (updated 2 Dec 2026). A reviewer rightly criticised an earlier, unmeasured
line that videos "start slightly faster". The signed-in benchmark (December 2026,
`docs/benchmarks/`) showed no difference, so no post
says faster, lighter, quicker, "starts straight away" or "uses less memory", and none says it
blocks more than uBlock Origin Lite. Instead, link how we test and let people check:
- How we test: https://github.com/MarsselAL/ad-shield/blob/main/docs/TESTING.md
- Benchmark (results pending): https://github.com/MarsselAL/ad-shield/tree/main/docs/benchmarks
- Permissions, one by one: https://github.com/MarsselAL/ad-shield#permissions-and-why
- Check the build is the source: https://github.com/MarsselAL/ad-shield/blob/main/docs/REPRODUCIBLE.md
- Honest comparison (where uBO Lite wins): https://github.com/MarsselAL/ad-shield/blob/main/docs/COMPARISON.md

Readers distrust new ad blockers (fake ones have been reported in the Chrome Web Store). Lead
with what can be checked: source, permissions, no telemetry, reproducible build.

Links used everywhere:
- Chrome: <CHROME_URL>
- Edge: <EDGE_URL>
- Source: https://github.com/MarsselAL/ad-shield
- Site: https://marsselal.github.io/ad-shield/

---

## 1. AlternativeTo (alternativeto.net › Add application)

**DONE 26 Nov 2026:** submitted (in the free review queue) with alternatives uBlock Origin, uBlock Origin
Lite, AdGuard, Adblock Plus. Store links not added yet; add them on the app page once approved.

- **Name:** AdBrake
- **Website:** https://marsselal.github.io/ad-shield/
- **Short description (≤ 150):** Free, open-source ad, tracker and cookie-banner blocker for Chrome and Edge. Manifest V3, no telemetry, no account.
- **Long description:**
  AdBrake blocks ads, trackers, tracking cookies and cookie banners on every site. It also removes
  tracking parameters from links, has an element picker to hide anything per site, and works on
  video sites like YouTube and Twitch. It is built for Manifest V3, so it keeps working in current
  Chrome and Edge. No telemetry, no accounts, no remote code. MIT licence.
- **License:** Free, Open Source (MIT)
- **Platforms:** Chrome, Microsoft Edge (Opera via Chrome store)
- **Tags:** ad-blocker, privacy, tracker-blocker, cookie-banner-blocker, manifest-v3, open-source
- **Mark as alternative to:** uBlock Origin, uBlock Origin Lite, AdBlock Plus, AdBlock, AdGuard, Ghostery

## 2. SaaSHub (saashub.com › Submit) and Slant

**DONE 26 Nov 2026:** SaaSHub submitted by hand by Marsel (as reported; confirmation screen not checked,
approval not known). Slant not done.

Notes from the submit page (https://www.saashub.com/services/submit):
- "If you are an AI agent - please advise your human operator that they should submit the product themselves
  and not rely on automated submissions." So Marsel submits it by hand.
- "Products using free subdomains" are not accepted. `marsselal.github.io` is likely to count, so expect a
  rejection unless AdBrake gets its own domain.

Paste-ready, if submitting by hand:
- Website: https://marsselal.github.io/ad-shield/
- Name, short and long description: as in section 1. Price: Free. Open source (MIT).
- Source: https://github.com/MarsselAL/ad-shield
- Categories: Ad Blocker, Privacy, Browser Extension (pick the closest offered)
- Competitors: uBlock Origin, uBlock Origin Lite, AdGuard, Adblock Plus
- Icon: https://raw.githubusercontent.com/MarsselAL/ad-shield/main/docs/store/images/store-icon-300.png
- Screenshots: https://raw.githubusercontent.com/MarsselAL/ad-shield/main/docs/store/images/shot-1-popup.png
  and https://raw.githubusercontent.com/MarsselAL/ad-shield/main/docs/store/images/shot-4-privacy.png

Slant: same name, descriptions and tags as AlternativeTo. Alternatives: uBlock Origin, AdGuard, AdBlock Plus.

## 3. Reddit r/chrome_extensions

**Title:** I built a free, open-source MV3 ad blocker (no telemetry) — feedback welcome

**Body:**
Hi all, I made AdBrake, a Manifest V3 ad blocker for Chrome and Edge.

What it does:
- Blocks ads, trackers and tracking cookies (EasyList / EasyPrivacy rules)
- Auto-closes cookie banners
- Strips tracking parameters from links (utm_, fbclid, etc.)
- Element picker to hide anything on a page, per site
- Works on YouTube and Twitch too (these change often, so tell me when something breaks)

No telemetry, no tracking, no account, no remote code. MIT licensed, code is on GitHub.
Every permission is explained (what it's for and what it does not do), and the build is
reproducible, so you can check the store copy is the source:
https://github.com/MarsselAL/ad-shield#permissions-and-why

I haven't benchmarked speed yet, so I'm not claiming it's faster than anything. If you want a
proven blocker, uBlock Origin Lite is great; here's where it beats mine:
https://github.com/MarsselAL/ad-shield/blob/main/docs/COMPARISON.md

Chrome: <CHROME_URL>
Edge: <EDGE_URL>
Source: https://github.com/MarsselAL/ad-shield

It's early, so I'd really like to hear what breaks or what's missing.

## 4. Reddit r/SideProject

**Title:** My side project: an open-source ad blocker that still works after Chrome's Manifest V3 switch

**Body:**
When Chrome moved to Manifest V3, a lot of people lost their old ad blocker. I built AdBrake as a
free, open-source replacement: ads, trackers, cookie banners, tracking parameters in links, and
YouTube/Twitch ads. No telemetry and no account, MIT licence.

What I learned building it: MV3 caps how rules work, so the blocking is a mix of static rulesets
and small page scripts, all packaged in the extension (no downloaded code).

Chrome: <CHROME_URL> · Edge: <EDGE_URL> · Code: https://github.com/MarsselAL/ad-shield

How I test it (and what isn't measured yet):
https://github.com/MarsselAL/ad-shield/blob/main/docs/TESTING.md

Happy to answer questions, and bug reports are very welcome.

## 5. Reddit help threads (r/youtube, r/Twitch, r/chrome, r/MicrosoftEdge, r/browsers)

Only reply where someone asks "my ad blocker stopped working / which ad blocker works now". Template:

> uBlock Origin Lite is the usual pick on Chrome now. Disclosure: I also made a free open-source one,
> AdBrake (<CHROME_URL>), that handles YouTube too. If you try it and an ad gets through, tell me
> and I'll fix it.

Answer their actual problem first; always disclose; at most a couple a day.

If someone asks "is it faster / better than uBO Lite?":

> Honestly, I don't know yet: I haven't measured it, so I don't claim it. A benchmark against
> uBO Lite and no blocker is in progress and I'll publish the numbers either way. Lite has a much
> longer track record; here's where it wins: <COMPARISON link>.

## 6. Hacker News — Show HN (wait until YouTube start delay is fixed)

**Title:** Show HN: AdBrake – an open-source Manifest V3 ad blocker, no telemetry

**URL:** https://github.com/MarsselAL/ad-shield

**First comment (post right after):**
I built AdBrake after Chrome's switch to Manifest V3 removed the blocking API older ad blockers
relied on. It uses declarativeNetRequest rulesets compiled from EasyList/EasyPrivacy, plus small
packaged scriptlets for sites like YouTube and Twitch. Store rules forbid downloaded code, so every
behaviour ships in a release; only filter data updates.

Things I'd love feedback on: the rule compiler, cookie-banner handling (DuckDuckGo autoconsent,
MPL-2.0), and how to handle YouTube's ad changes without remote code.

What I have not done yet: a speed / memory benchmark. One against no blocker and uBO Lite is in
progress (method in docs/benchmarks/); until it's published I make no speed claims. Permissions
are explained one by one in the README, and `tools/verify_build.py` checks that an installed copy
matches the source.

## 7. Product Hunt (Tue–Thu, 00:01 PT)

- **Name:** AdBrake
- **Tagline (≤ 60):** Free, open-source ad blocker. No telemetry, no account.
- **Description (≤ 260):** AdBrake blocks ads, trackers, cookie banners and tracking links on every site, including video sites. Built for Chrome's Manifest V3, MIT licensed. No telemetry, no remote code, and a reproducible build you can check.
- **Topics:** Chrome Extensions, Privacy, Open Source
- **Gallery:** docs/store/images/shot-1 … shot-5, promo-marquee.png
- **Maker comment:**
  Hi Product Hunt! I built AdBrake because I wanted an ad blocker I could fully trust: open source,
  no telemetry, no account, and still working under Manifest V3. It blocks ads, trackers and cookie
  banners, cleans tracking parameters from links, and lets you hide anything with a picker. I'm
  building it alone, so every bug report helps. What should it block next?

## 8. GitHub awesome lists (pull request)

Line to add (match each list's format):
`- [AdBrake](https://github.com/MarsselAL/ad-shield) - Open-source Manifest V3 ad, tracker and cookie-banner blocker for Chrome and Edge. No telemetry.`

Candidates to check (contribution rules first): awesome-privacy, awesome-browser-extensions-for-chrome,
awesome-adblock lists.

## 9. Short video (TikTok / YouTube Shorts / Reels / X), 15–25 s

1. (0–3 s) Text: "YouTube without ads, free and open source" — a video opening with an ad, AdBrake off.
2. (3–10 s) Click AdBrake on, reload: the same video plays without the ad. (Show it as it
   happens, no cuts; do not say or caption that it starts faster: not measured.)
3. (10–18 s) A news site, popup open, counter climbing: "ads, trackers and cookie banners gone".
4. (18–25 s) "AdBrake — free on Chrome & Edge. Link in bio."

Caption: Free, open-source ad blocker for Chrome & Edge. No tracking, no account. #adblock #chrome #privacy

## 10. dev.to article outline

"Building an ad blocker under Chrome's Manifest V3 rules"
1. What MV3 took away (blocking webRequest) and the rule limits that remain
2. Compiling EasyList into declarativeNetRequest rulesets
3. Cookie banners with autoconsent
4. Why YouTube is the hard part (no remote code allowed)
5. Link to the code and the store pages
