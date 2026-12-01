#!/usr/bin/env python3
"""Build the two zips of AdBrake: one to share by hand, one to upload to an extension store.

    python3 -I tools/package.py        ->  dist/adbrake-<version>.zip
                                           dist/adbrake-<version>-store.zip

Rebuilds the bundles first (tools/build.py), then zips only what the browser needs at run time:
manifest.json, build/, src/, rules/, vendor/, icons/, LICENSE, NOTICE.md.

adbrake-<version>.zip (to share): everything under one top folder "adbrake/", plus INSTALL.txt
(copied from docs/INSTALL.txt: install, update and uninstall steps for Chrome, Edge and Brave on
Windows and macOS), with the optional support lines from docs/donate.txt appended.

adbrake-<version>-store.zip (for store upload): the same run-time files with manifest.json at the
zip root (no top folder) and no INSTALL.txt.

Never included in either: tests/, tools/, results/, dist/, the rest of docs/, _metadata/,
icons/source/ (the icon artwork), dotfiles, Python caches.

Reproducible: both zips are byte-identical for the same source. Entries are sorted by name, every
entry gets the same date (ZIP_DATE), the same mode (ZIP_MODE, a plain 0644 file), Unix as the
creating system, deflate at level 9, no extra fields and no comment; file times and permissions
on disk do not matter. main() prints the sha256 of each zip and writes dist/SHA256SUMS.
tools/verify_build.py rebuilds the store zip from source and compares it with a zip, a .crx from
the store or an installed extension folder (docs/REPRODUCIBLE.md).
"""
import hashlib
import json
import os
import subprocess
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOP = "adbrake"
INCLUDE = ["manifest.json", "LICENSE", "NOTICE.md", "build", "src", "rules", "vendor", "icons"]
# (source in the repo, name in the zip root)
EXTRA = [("docs/INSTALL.txt", "INSTALL.txt")]
SKIP_DIRS = {"tests", "tools", "results", "dist", "docs", "__pycache__", "_metadata", ".git", ".claude"}
# Paths under INCLUDE that the browser never needs: the full-size artwork tools/make_icons.py reads.
SKIP_PATHS = {"icons/source"}
# Fixed metadata for every zip entry (reproducible builds): 1980-01-01 00:00 is the earliest date
# the zip format can store; 0o100644 is a plain file, readable by all, writable by the owner.
ZIP_DATE = (1980, 1, 1, 0, 0, 0)
ZIP_MODE = 0o100644
ZIP_LEVEL = 9


def files_to_zip(root=ROOT):
    """[(path on disk, name inside the zip)], sorted, without the skipped folders and dotfiles."""
    out = []
    for item in INCLUDE:
        path = os.path.join(root, item)
        if os.path.isfile(path):
            out.append((path, TOP + "/" + item))
            continue
        for d, dirs, files in os.walk(path):
            rel = os.path.relpath(d, root).replace(os.sep, "/")
            dirs[:] = sorted(x for x in dirs if x not in SKIP_DIRS and not x.startswith(".")
                             and rel + "/" + x not in SKIP_PATHS)
            for f in sorted(files):
                if f.startswith(".") or f.endswith(".pyc"):
                    continue
                full = os.path.join(d, f)
                out.append((full, TOP + "/" + os.path.relpath(full, root).replace(os.sep, "/")))
    for src, name in EXTRA:
        out.append((os.path.join(root, src), TOP + "/" + name))
    return out


def _build_module():
    """tools/build.py as a module (for donate_info)."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("as_build", os.path.join(ROOT, "tools", "build.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def store_files_to_zip(root=ROOT):
    """[(path on disk, name inside the store zip)]: files_to_zip without INSTALL.txt (and the other
    EXTRA files) and without the top folder, so manifest.json sits at the zip root."""
    extra = {TOP + "/" + name for _, name in EXTRA}
    prefix = TOP + "/"
    return [(path, name[len(prefix):]) for path, name in files_to_zip(root) if name not in extra]


def support_text(info):
    """The lines appended to INSTALL.txt from donate_info(): '' when nothing is set."""
    lines = []
    if info.get("url"):
        lines.append("  Tip via Revolut: " + info["url"])
    if info.get("usdc_erc20"):
        lines.append("  USDC on Ethereum (ERC-20) only: " + info["usdc_erc20"])
    if info.get("btc"):
        lines.append("  BTC on the Bitcoin network only: " + info["btc"])
    if not lines:
        return ""
    text = "Like AdBrake? Optional support:\n" + "\n".join(lines) + "\n"
    if info.get("usdc_erc20") or info.get("btc"):
        text += "Sending other coins or using other networks will lose the funds.\n"
    return text


def _zip_info(name):
    """A ZipInfo with fixed date, mode, system and compression (nothing from the file on disk)."""
    info = zipfile.ZipInfo(name, date_time=ZIP_DATE)
    info.create_system = 3
    info.external_attr = ZIP_MODE << 16
    info.compress_type = zipfile.ZIP_DEFLATED
    return info


def sha256_file(path):
    """Hex sha256 of a file."""
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _write_zip(out, entries, root, install_name=None):
    missing = [p for p, _ in entries if not os.path.isfile(p)]
    if missing:
        raise FileNotFoundError("missing: %s" % ", ".join(missing))
    names = [n for _, n in entries]
    if len(names) != len(set(names)):
        raise ValueError("duplicate names in the zip")
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    support = support_text(_build_module().donate_info(root)) if install_name else ""
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=ZIP_LEVEL) as z:
        for path, name in sorted(entries, key=lambda e: e[1]):
            if support and name == install_name:
                with open(path, encoding="utf-8") as fh:
                    text = fh.read().rstrip("\n")
                data = (text + "\n\n" + support).encode("utf-8")
            else:
                with open(path, "rb") as fh:
                    data = fh.read()
            z.writestr(_zip_info(name), data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=ZIP_LEVEL)
    return len(entries)


def build_zip(out, root=ROOT):
    """Write the zip to share (top folder "adbrake/", with INSTALL.txt) to `out`; returns the
    number of files."""
    return _write_zip(out, files_to_zip(root), root, install_name=TOP + "/INSTALL.txt")


def build_store_zip(out, root=ROOT):
    """Write the store upload zip (manifest.json at the root, no INSTALL.txt) to `out`; returns the
    number of files."""
    return _write_zip(out, store_files_to_zip(root), root)


def main():
    subprocess.check_call([sys.executable, "-I", os.path.join(ROOT, "tools", "build.py")])
    with open(os.path.join(ROOT, "manifest.json"), encoding="utf-8") as fh:
        version = json.load(fh)["version"]
    out = os.path.join(ROOT, "dist", "adbrake-%s.zip" % version)
    count = build_zip(out)
    print("wrote %s (%d files); share it with %s/INSTALL.txt inside" % (os.path.relpath(out, ROOT), count, TOP))
    store = os.path.join(ROOT, "dist", "adbrake-%s-store.zip" % version)
    count = build_store_zip(store)
    print("wrote %s (%d files); upload it to the extension store" % (os.path.relpath(store, ROOT), count))
    sums = ["%s  %s" % (sha256_file(p), os.path.basename(p)) for p in (out, store)]
    with open(os.path.join(ROOT, "dist", "SHA256SUMS"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(sums) + "\n")
    print("sha256 (also in dist/SHA256SUMS):")
    for line in sums:
        print("  " + line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
