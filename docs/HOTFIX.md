# Signed hotfix channel

A way to ship a small, signed **data** file that adjusts YouTube / Twitch parameters of features
that are already in the extension, between store releases. Roadmap Phase 5, steps 1 and 4
(`docs/research-2026-11-25-roadmap.md`).

Code: `src/shared/hotfix.js` (pure checks, also used by the signing tool),
`src/background/hotfix.js` (fetch, verify, apply, roll back), `tools/hotfix_sign.mjs` (keys and
signing). Tests: `tests/hotfix.test.js` (jsc, fake verifier), `tests/test_hotfix_crypto.py` (real
Ed25519 round trip with node).

**Status: on from 2.0.7.** `config.hotfix.url` and `revokeUrl` in `src/config.js` point at this
repo's GitHub Pages: `https://marsselal.github.io/ad-shield/hotfix/hotfix.json` and
`.../hotfix/revoke.json`, served from `docs/hotfix/` on `main`. Signed starter files (an empty
hotfix, seq 1, and a revoke file that revokes nothing, both expiring 2027-03-08) are in
`docs/hotfix/`. HTTP 404 on either file means "nothing published" (packaged data, no error shown).
How to publish, refresh and revoke: `docs/hotfix-publishing.md`. (A host ending in `.invalid` still
switches the channel off: no alarm, no request.)

## What it can and cannot change (store policy)

Chrome Web Store and Edge allow downloaded data that adjusts features already in the package;
they do not allow downloaded code. So:

- **No code.** No `eval`, no `Function`, no interpreter of downloaded commands, no new scriptlet
  names, no new hosts for scripts, no new permissions. Every value is checked against a fixed
  allowlist in `src/shared/hotfix.js`; one unknown key anywhere rejects the whole file.
- **Allowed patches** (all optional; `patches: {}` is a valid, empty hotfix that supersedes an
  older one):
  - `twitchConfig`: `{ "<key>": value }` for an explicit list of `src/config.js` keys that are pure
    data Twitch changes (`hotfix.TWITCH_KEYS`: ad markers, daterange classes, segment title
    prefixes / patterns, segment URL substrings, prefetch tag, usher patterns, persisted query
    hashes, playerType lists, Twitch cosmetic selector lists; nested keys as `gql.persistedQueryHashes`,
    `cosmetic.displayAdSelectors`). Same JSON type as the packaged value (a list of strings stays a
    list of strings), strings up to 512 characters, lists up to 64 items. Patterns that consumers
    compile with `new RegExp` must compile (and keep their capture groups); hashes must be 64 hex
    digits, playerTypes lowercase words. Not allowed: URLs, hosts, client id, captured headers,
    frame hosts, timeouts.
  - `scriptletArgs`: `[{ "rule": "youtube", "index": 5, "name": "json-prune", "args": [...] }]`.
    Only rules already in `rules/scriptlets.json`, addressed by rule id + index; the scriptlet name
    at that index must be the packaged one and the number of arguments must stay the same. Args are
    strings up to 2,048 characters (the packaged YouTube prune lists are up to 606). No new
    scriptlets, hosts or rules.
  - `selectors`: `{ "youtube": [...], "twitch": [...] }`, up to 100 each, 512 characters each; no
    `{ } @ < ; \`, no `url(`, `expression(`, comments, unbalanced brackets or quotes.
  - `networkRules`: `[{ "urlFilter": "...", "resourceTypes": [...], "requestDomains"?: [...],
    "initiatorDomains"?: [...] }]`, at most 200. The extension builds the DNR rule itself: action
    always `block`, priority 1, `requestDomains` limited to `youtube.com`, `youtubekids.com`,
    `youtube-nocookie.com`, `twitch.tv`, `ttvnw.net` and their subdomains (all of them when
    omitted). `urlFilter` only (no regex), printable ASCII; `main_frame` is not an allowed type.
    Never allow, redirect or header rules.
- **Applied today: `networkRules` only.** They become dynamic DNR rules 4,000,001..4,000,999,
  installed through `general.js`'s DNR queue, only while the extension and "Ads" are on (the
  allowlist's `allowAllRequests`, priority 100, still wins). `twitchConfig`, `scriptletArgs` and
  `selectors` are validated and stored in `chrome.storage.local` `hotfixData`, with merge helpers
  (`hotfix.applyTwitchConfig`, `hotfix.applyScriptletArgs`), but **nothing on the page reads them
  yet**. Why: the YouTube scriptlets run synchronously at `document_start` from the packaged
  `build/scriptlets-main.js`, and the Twitch page script and worker read `src/config.js` at
  start; data that arrives asynchronously from storage would come too late for the first requests
  of a page. Wiring them needs a synchronous path (for example a registered content script whose
  arguments are regenerated when the hotfix changes) and is left to a later change in
  `src/content` / `src/page` / `src/scriptlets`.

Store wording once the channel is switched on (roadmap): "No remote code and no tracking. Filter
lists and a signed rules file are downloaded as data and can only adjust features already in the
extension." The manifest description ("No telemetry, no remote config") must be changed in the
same release that sets a real URL.

## File format

Both files (hotfix and revoke) use one envelope, served as JSON:

```json
{ "payload": "<the payload JSON, as one string>", "sig": "<base64 Ed25519 signature>", "kid": "<key id>" }
```

The signature covers the UTF-8 bytes of the `payload` string exactly as served. The extension
checks the key id (packaged in `config.hotfix.publicKeys`, not revoked), verifies the signature
with WebCrypto, and only then parses the payload. Limits: payload 256 KB (revoke payload 8 KB),
whole file 640 KB (revoke file 32 KB).

Hotfix payload:

```json
{ "format": 1, "channel": "adbrake-hotfix", "seq": 12,
  "issued": "2026-12-06T10:00:00Z", "expires": "2026-12-20T10:00:00Z",
  "minVersion": "2.0.6", "maxVersion": "2.0.9", "note": "short text",
  "patches": { "networkRules": [ { "urlFilter": "||youtube.com/api/stats/ads", "resourceTypes": ["xmlhttprequest", "ping"] } ] } }
```

`maxVersion` and `note` (up to 200 characters) are optional; times are ISO 8601 with a zone.

Revoke payload (at least one of the last three keys):

```json
{ "format": 1, "channel": "adbrake-revoke", "seq": 3,
  "issued": "2026-12-06T10:00:00Z", "expires": "2027-01-05T10:00:00Z",
  "revokeAllBelow": 13, "killSwitch": true, "revokeKids": ["ed1-0123456789ab"] }
```

## Rules the extension applies

- **Signature** valid with a packaged, non-revoked key, else rejected.
- **seq**: a hotfix is taken only when its `seq` is greater than the highest hotfix seq ever
  accepted on this browser (`hotfixState.hotfixSeq`) and not below `revokeAllBelow`. The highest
  seq is stored and never lowered, not even when the hotfix is later rolled back (replay
  protection). Fetching the same file again (same seq, same payload) changes nothing. Revoke files
  have their own seq: equal = already applied, lower = rejected.
- **Time**: `expires` must be in the future and after `issued`; `issued` may be at most one day
  ahead of the browser's clock. When the active hotfix expires (alarm at `expires`, also checked at
  worker start, start-up and every check) it is dropped and packaged data is used.
- **Version**: the extension version must be within `minVersion` .. `maxVersion`. After an
  extension update the stored hotfix is checked again against the new version and the new packaged
  `rules/scriptlets.json`; if anything no longer matches (a scriptlet name or argument count
  changed), the **whole** hotfix is dropped.
- **All or nothing**: any error rejects the whole file; the last good hotfix stays while it is
  still valid.
- **Failures**: a download error, bad file or bad signature keeps the last good hotfix. If the
  revoke file cannot be downloaded (anything other than HTTP 404), no hotfix is taken that round.
  HTTP 404 on the revoke file means "no revoke file"; on the hotfix file, "no hotfix". Chrome
  refusing the rules, or a corrupt stored hotfix, drops it: its rules are removed, packaged data
  only. A corrupt `hotfixState` keeps whatever counters are readable; a corrupt kill-switch value
  counts as on.
- **Revoke / kill switch**: `revokeAllBelow` drops an active hotfix with a lower seq and raises the
  minimum seq for good. `killSwitch: true` drops the active hotfix and stops fetching the hotfix
  file (the revoke file is still checked) until a later revoke file with a higher seq says
  `killSwitch: false`. `revokeKids` revokes key ids for good: their hotfixes go and every file they
  sign is rejected, revoke files included.
- **Old Chrome**: Ed25519 in WebCrypto arrived in Chrome about 137; the manifest minimum is 120.
  Where `crypto.subtle.importKey('raw', key, {name: 'Ed25519'}, ...)` or `verify` throws, the
  channel is simply off (packaged data), with no retry loop beyond the normal schedule.
- **Schedule and privacy**: a `chrome.alarms` alarm every `config.hotfix.checkHours` (6) while the
  extension is on and "Update filter lists automatically" is on (no separate setting). Order:
  revoke file, then hotfix file. Plain GET, `credentials: 'omit'`, `cache: 'no-cache'`, 30 s
  timeout. Nothing is sent: no ids, no versions, no telemetry. Turning the option off stops the
  downloads; a hotfix already in use stays until it expires (like updated filter lists).

## Publishing a hotfix

Needs node 20 or later; no npm packages.

1. **Once: make a key.** `node tools/hotfix_sign.mjs keygen` writes the private key to
   `keys/hotfix-ed25519.pem` (git-ignored, with `*.pem`; mode 0600) and prints the key id and public
   key. Put the public key in `src/config.js` `hotfix.publicKeys` and ship it in a release. Keep a
   copy of the private key offline (password manager or encrypted drive); never commit it, never
   paste it anywhere. Only releases that carry the public key accept its files.
2. **Write the payload** (`payload.json`, format above). Use the next seq: higher than every hotfix
   seq published before (keep a log). Give it a short life (days to a few weeks) and a
   `maxVersion` when the fix is for one release.
3. **Sign**: `node tools/hotfix_sign.mjs sign payload.json hotfix.json`. The tool runs the
   extension's own checks first (`src/shared/hotfix.js` with this checkout's `src/config.js`,
   `rules/scriptlets.json` and `manifest.json` version) and refuses an invalid payload.
4. **Check**: `node tools/hotfix_sign.mjs verify hotfix.json` (same WebCrypto calls as the
   extension).
5. **Upload** `hotfix.json` to `config.hotfix.url` (commit it as `docs/hotfix/hotfix.json` on
   `main`; `docs/hotfix-publishing.md`), and keep a valid revoke file at `revokeUrl`
   (step "Kill it" below; publish one with `revokeAllBelow: 1` if there is nothing to revoke, so
   that the revoke check has a file).
6. Browsers pick it up within `checkHours`. A newer fix: bump seq, sign, upload.

## Kill it

- One bad hotfix: `node tools/hotfix_sign.mjs revoke revoke.json --seq <next revoke seq> --below <bad seq + 1>`,
  upload to `revokeUrl`, and replace `hotfix.json` with a fixed one at a seq of at least
  `<bad seq + 1>` (or delete it: HTTP 404 means no hotfix).
- Everything: `... revoke revoke.json --seq <next> --kill`. To switch back on later:
  `... revoke revoke.json --seq <higher> --unkill`.
- Revoke files expire too (default 30 days, `--days`), but what they did stays in force; re-sign
  the current one before it expires so it can still be read.

## Rotate keys

1. `node tools/hotfix_sign.mjs keygen --out keys/hotfix-ed25519-2027.pem`; add the new public key
   to `hotfix.publicKeys` next to the old one and ship a release.
2. Once most users have it, sign new files with the new key (`--key`).
3. Publish a revoke file signed with the **new** key with `--revoke-kid <old kid>`, then drop the
   old key from `src/config.js` in a later release. A revoked key can no longer sign anything,
   including revoke files, so always sign the revoke file with a key that stays valid.
4. A leaked key: revoke its kid at once (signed with another key) and, if it was the only key,
   kill the channel by shipping a release without it.

## Open items

- Store / README wording that goes with the channel being on ("No remote configuration" in
  `README.md` and `docs/index.html`; the manifest says "No remote code", which stays true).
- Page-side consumption of `twitchConfig`, `scriptletArgs` and `selectors` (see above).
- Hotfix block rules are not counted in the popup's blocked counter (`blocking.countMatches`
  ignores dynamic ids outside the list ranges).
