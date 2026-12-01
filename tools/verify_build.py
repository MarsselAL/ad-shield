#!/usr/bin/env python3
"""Check that a published AdBrake build is exactly this source code.

    python3 -I tools/verify_build.py PATH

PATH is one of:
  - the store zip (dist/adbrake-<version>-store.zip, or one attached to a GitHub release),
  - a .crx file downloaded from the Chrome Web Store (docs/REPRODUCIBLE.md shows how),
  - the folder of an installed copy (chrome://extensions > Details shows the ID; the folder is
    <browser profile>/Extensions/<ID>/<version>_0).

What it does (offline, writes only to a temporary folder):
  1. `tools/build.py --check`: the committed bundles in build/ match src/ (fails otherwise).
  2. Builds the store zip from this checkout with tools/package.py into a temporary folder.
  3. Compares: same sha256 -> IDENTICAL. Otherwise every file inside is compared by sha256;
     `_metadata/` at the top (signatures the store and Chrome add) is ignored.
     All files equal -> SAME CONTENT (the zip bytes differ: a .crx, a folder, or another zlib).
     Anything else -> DIFFERENT, with the changed, extra and missing file names.

Exit code 0 for IDENTICAL or SAME CONTENT, 1 for DIFFERENT, 2 for a usage or build error.
Check out the release tag (git checkout v<version>) before running it.
"""
import hashlib
import io
import os
import struct
import subprocess
import sys
import tempfile
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import package  # noqa: E402

IGNORED_TOP = "_metadata/"


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def crx_to_zip(data):
    """The zip inside a CRX2 or CRX3 file (bytes); raises ValueError if it is not a CRX."""
    if data[:4] != b"Cr24" or len(data) < 12:
        raise ValueError("not a .crx file")
    version = struct.unpack("<I", data[4:8])[0]
    if version == 3:
        start = 12 + struct.unpack("<I", data[8:12])[0]
    elif version == 2:
        key_len, sig_len = struct.unpack("<II", data[8:16])
        start = 16 + key_len + sig_len
    else:
        raise ValueError("unknown .crx version %d" % version)
    return data[start:]


def file_hashes(path):
    """{name: sha256} of every file in a zip, .crx or folder, without the top-level _metadata/."""
    out = {}
    if os.path.isdir(path):
        for d, dirs, files in os.walk(path):
            dirs.sort()
            for f in sorted(files):
                full = os.path.join(d, f)
                name = os.path.relpath(full, path).replace(os.sep, "/")
                with open(full, "rb") as fh:
                    out[name] = _sha(fh.read())
    else:
        with open(path, "rb") as fh:
            data = fh.read()
        if data[:4] == b"Cr24":
            data = crx_to_zip(data)
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            for info in z.infolist():
                if not info.is_dir():
                    out[info.filename] = _sha(z.read(info))
    return {n: h for n, h in out.items() if not n.startswith(IGNORED_TOP)}


def compare(candidate, reference):
    """Compare `candidate` (zip, .crx or folder) with the `reference` zip. Returns a dict with
    verdict (IDENTICAL / SAME CONTENT / DIFFERENT), both sha256 (None for a folder) and the
    sorted lists changed, extra (only in the candidate) and missing (only in the reference)."""
    cand_sha = None if os.path.isdir(candidate) else package.sha256_file(candidate)
    ref_sha = package.sha256_file(reference)
    res = {"candidate_sha256": cand_sha, "reference_sha256": ref_sha, "changed": [], "extra": [], "missing": []}
    if cand_sha == ref_sha:
        res["verdict"] = "IDENTICAL"
        return res
    a, b = file_hashes(candidate), file_hashes(reference)
    res["changed"] = sorted(n for n in a if n in b and a[n] != b[n])
    res["extra"] = sorted(n for n in a if n not in b)
    res["missing"] = sorted(n for n in b if n not in a)
    res["files"] = len(b)
    res["verdict"] = "DIFFERENT" if (res["changed"] or res["extra"] or res["missing"]) else "SAME CONTENT"
    return res


def main(argv):
    if len(argv) != 2 or argv[1] in ("-h", "--help"):
        print(__doc__.strip())
        return 2
    candidate = os.path.abspath(argv[1])
    if not os.path.exists(candidate):
        print("not found: %s" % candidate)
        return 2
    try:
        subprocess.check_call([sys.executable, "-I", os.path.join(ROOT, "tools", "build.py"), "--check"])
    except subprocess.CalledProcessError:
        print("build/ is not up to date with src/: this checkout cannot be verified as is")
        return 2
    with tempfile.TemporaryDirectory(prefix="adbrake-verify-") as tmp:
        reference = os.path.join(tmp, "source-build-store.zip")
        count = package.build_store_zip(reference)
        res = compare(candidate, reference)
    print("source build: %d files, sha256 %s" % (count, res["reference_sha256"]))
    print("checked file: sha256 %s" % (res["candidate_sha256"] or "(folder)"))
    for key in ("changed", "extra", "missing"):
        for name in res[key]:
            print("  %-7s %s" % (key, name))
    notes = {
        "IDENTICAL": "the file is byte for byte the store zip built from this source",
        "SAME CONTENT": "every file matches this source (zip bytes differ; %s/ ignored)" % IGNORED_TOP.rstrip("/"),
        "DIFFERENT": "the build does NOT match this source",
    }
    print("%s: %s" % (res["verdict"], notes[res["verdict"]]))
    return 1 if res["verdict"] == "DIFFERENT" else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
