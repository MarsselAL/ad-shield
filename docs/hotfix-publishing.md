# Publishing hotfix files (GitHub Pages)

How the signed hotfix channel (`docs/HOTFIX.md`) is hosted and kept alive. Hosting is this
repo's GitHub Pages; nothing else is involved.

| File in the repo | Live URL (`src/config.js` `hotfix`) |
|---|---|
| `docs/hotfix/hotfix.json` | `https://marsselal.github.io/ad-shield/hotfix/hotfix.json` (`url`) |
| `docs/hotfix/revoke.json` | `https://marsselal.github.io/ad-shield/hotfix/revoke.json` (`revokeUrl`) |

Private key: `~/.adbrake-keys/hotfix-ed25519.pem` (kid `ed1-b976e291aaf7`, public key in
`src/config.js`). Never copy it into the repo, never run `keygen` over it. Keep an offline copy.

## Pages

Settings → Pages → Build and deployment → Source "Deploy from a branch", branch `main`, folder
`/docs` → Save. (At the time of writing this is already set: the site
`https://marsselal.github.io/ad-shield/` is served from `main` `/docs`.) Files go live only from
`main`: a branch does not publish anything. Pages caches for up to 10 minutes.

Until the files are on `main` both URLs return HTTP 404. The extension treats a 404 as "nothing
published": no hotfix, packaged data, no error shown anywhere, checked again on the next alarm
(every 6 hours). Tests: `tests/hotfix.test.js`, "channel ON, both Pages files 404 ...".

## Starter files

- `hotfix.json`: seq 1, `patches: {}` (changes nothing), `minVersion` 2.0.7, expires
  2027-03-08T21:28:58Z.
- `revoke.json`: revoke seq 1, `revokeAllBelow: 1` (revokes nothing), expires
  2027-03-08T21:28:58Z.

## Sequence numbers

- **Hotfix seq**: every new `hotfix.json` gets a higher seq than any published before, including a
  plain re-sign to push the expiry out. The same seq with different content is rejected as a
  replay. The log is the git history: `git log -p docs/hotfix/hotfix.json`.
- **Revoke seq**: its own counter. Raise it on every new `revoke.json`. An equal seq is ignored
  even if the content changed.

## Publish a hotfix

Payload drafts stay outside `docs/` (everything in `docs/` is public). Format: `docs/HOTFIX.md`.

```sh
# 1. write the payload, e.g. ~/adbrake-hotfix/payload.json, with the next seq, minVersion,
#    a short life (days to a few weeks) and maxVersion when it is for one release
# 2. sign (runs the extension's own checks first) and verify
node tools/hotfix_sign.mjs sign ~/adbrake-hotfix/payload.json docs/hotfix/hotfix.json --key ~/.adbrake-keys/hotfix-ed25519.pem
node tools/hotfix_sign.mjs verify docs/hotfix/hotfix.json
# 3. commit docs/hotfix/hotfix.json and get it onto main (that is the publish step)
```

Browsers pick it up within 6 hours.

## Refresh before expiry (every 60 days)

Both files are signed for 90 days. Re-sign both **every 60 days**; next by **2027-02-06**, hard
limit 2027-03-08. Put it in a calendar.

```sh
# hotfix.json: same patches (or {} if none), NEXT seq, new issued / expires
node tools/hotfix_sign.mjs sign ~/adbrake-hotfix/payload.json docs/hotfix/hotfix.json --key ~/.adbrake-keys/hotfix-ed25519.pem
# revoke.json: NEXT revoke seq, carry forward everything in force (--below, --revoke-kid, --kill),
# because browsers installed later only ever see the current file
node tools/hotfix_sign.mjs revoke docs/hotfix/revoke.json --seq 2 --below 1 --days 90 --key ~/.adbrake-keys/hotfix-ed25519.pem
node tools/hotfix_sign.mjs verify docs/hotfix/hotfix.json && node tools/hotfix_sign.mjs verify docs/hotfix/revoke.json
```

If a refresh is missed nothing breaks for users: an expired `hotfix.json` is rejected and a
hotfix in use is dropped at its own expiry (packaged data); an expired `revoke.json` stops any new
hotfix from being taken until a fresh one is up (fail closed). Tests: "channel ON, nothing in
use: ..." and "channel ON, hotfix in use: ..." in `tests/hotfix.test.js`.

## Revoke / kill switch

- One bad hotfix (seq N): `node tools/hotfix_sign.mjs revoke docs/hotfix/revoke.json --seq <next> --below <N+1> --key ~/.adbrake-keys/hotfix-ed25519.pem`,
  and replace `hotfix.json` with a fixed one at seq N+1 or more. Taking `hotfix.json` down (404)
  does **not** withdraw a hotfix browsers already took; the revoke file does.
- Everything: `... revoke docs/hotfix/revoke.json --seq <next> --kill --key ...`. Back on later:
  `--seq <higher> --unkill`.
- Revoke files must be signed by a key that stays valid (see "Rotate keys" in `docs/HOTFIX.md`).

## Check the live files

```sh
mkdir -p ~/adbrake-hotfix/live
curl -sS https://marsselal.github.io/ad-shield/hotfix/hotfix.json -o ~/adbrake-hotfix/live/hotfix.json
curl -sS https://marsselal.github.io/ad-shield/hotfix/revoke.json -o ~/adbrake-hotfix/live/revoke.json
node tools/hotfix_sign.mjs verify ~/adbrake-hotfix/live/hotfix.json
node tools/hotfix_sign.mjs verify ~/adbrake-hotfix/live/revoke.json
```

`verify` checks the signature and the payload (expiry included) exactly as the extension does. In
a browser: `chrome://extensions` → AdBrake → "service worker" → console:
`chrome.storage.local.get('hotfixState').then(console.log)` shows the last check and its result.
