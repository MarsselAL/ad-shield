# Check that a build is this source code

Fake and malicious ad-blocker extensions have been reported in the Chrome Web Store. You should
not have to trust that the AdBrake you install is the code in this repository. You can check it.

## How the zips are built

`python3 -I tools/package.py` makes two zips in `dist/`: one to share, one for store upload
(`adbrake-<version>-store.zip`). Both are **reproducible**: the same source gives the same bytes.
Every entry gets the same date (1980-01-01), the same permissions (plain file, 0644), entries
are sorted by name, there are no extra fields and no comment, and compression is deflate level 9.
File times and permissions on your disk do not matter. The script prints the sha256 of both
zips and writes them to `dist/SHA256SUMS`.

`tests/test_package.py` checks this on every test run: it builds the zips twice after changing
file times and permissions and compares the bytes, and it builds the real store zip twice and
compares the sha256.

## Check a build yourself

You need git and Python 3 (standard library only; no network).

```
git clone https://github.com/MarsselAL/ad-shield.git && cd ad-shield
git checkout v<version>                     # the version you want to check
python3 -I tools/verify_build.py PATH
```

`PATH` can be:

| What you have | How to get it |
|---|---|
| The store zip | Attached to the GitHub release, or built by the maintainer with `tools/package.py`. |
| An installed copy (folder) | `chrome://extensions` > AdBrake > Details shows the ID. The folder is `<profile>/Extensions/<ID>/<version>_0`, e.g. on macOS `~/Library/Application Support/Google/Chrome/Default/Extensions/<ID>/`. |
| A `.crx` from the Chrome Web Store | Not tried by us yet (the listing is not live). Tools that download a store `.crx` by extension ID exist; `verify_build.py` reads CRX2 and CRX3 files. |

What it does:

1. Runs `tools/build.py --check`: the committed bundles in `build/` must match `src/`.
2. Builds the store zip from your checkout into a temporary folder.
3. Compares:
   - **IDENTICAL**: same sha256, byte for byte.
   - **SAME CONTENT**: the zip bytes differ but every file inside matches. Expected for an
     installed folder or a `.crx`: the store and Chrome add signature files under `_metadata/`
     at the top of the package, which are ignored. Also expected if your Python uses another
     zlib version (same files, different compressed bytes).
   - **DIFFERENT**: lists every changed, extra and missing file. Exit code 1.

## What this does not prove

- The filter rules in `rules/` are generated from EasyList, EasyPrivacy and the EasyList Cookie
  List on the day of the build (`tools/build_rules.py`) and then committed. The check proves the
  package matches the committed rules, not that you would get the same rules from today's lists.
- `vendor/autoconsent/` is a pinned, hash-checked copy of DuckDuckGo's autoconsent
  (`tools/vendor_autoconsent.py`); compare it with the upstream release if you want to go further.
- After install, AdBrake can replace its filter rules with the weekly list download (if
  "Update filter lists automatically" is on). Those are data (blocking rules and CSS selectors),
  not code; see [Privacy in the README](../README.md#privacy).
- Chrome Web Store and Edge Add-ons review and re-sign packages; we have not yet compared a
  store-installed copy with a source build (the listings are not live yet). When we do, the
  result goes in [TESTING.md](TESTING.md).
