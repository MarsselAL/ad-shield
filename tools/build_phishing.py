#!/usr/bin/env python3
"""Build rules/phishing.bin, the local phishing-domain set of the Scam shield.

    python3 -I tools/build_phishing.py                 download both sources, build, check, write
    python3 -I tools/build_phishing.py --sources DIR   use DIR/phishing-domains-ACTIVE.txt and DIR/config.json
    python3 -I tools/build_phishing.py --fixture       rewrite tests/fixtures/phishset/ (offline; rerun after
                                                       any format change, the JS test checks it)

Sources (data only: parsed as text / JSON, never executed):
  * Phishing.Database (MIT), phishing-domains-ACTIVE.txt: one host per line.
    https://github.com/Phishing-Database/Phishing.Database
  * MetaMask eth-phishing-detect (Don't Be A Dick Public License 1.2), src/config.json: the
    `blacklist` hosts, minus every entry equal to, under or above a `whitelist` host.
    https://github.com/MetaMask/eth-phishing-detect
Downloads use curl --proto =https into a fresh tempfile.mkdtemp() folder.

Host normalisation (normalize_host): trimmed, lowercased, a trailing dot and a leading "*." removed,
internationalised names converted to punycode (Python's IDNA 2003 codec, label by label). Dropped:
anything with a path, port, query, user or space (eth-phishing-detect lists some
"sites.google.com/view/..." URLs: the host part is NOT kept, it would flag all of Google Sites),
IP addresses, one-label names, names the run-time check never looks up (is_suffix_like: "co.uk",
"com.au" ...), and invalid labels. A leading "www." is kept as listed: removing it would also
flag the bare name, which the source did not list (the check already covers www.x when x is
listed).

Never-flag list (rules/phishing_never.txt, parse_never): a plain line protects that host and all
its subdomains (first-party sites without user subdomains, e.g. google.com); a line "=host"
protects that host only (shared hosting where the subdomains belong to users, e.g. =github.io:
x.github.io entries stay). An entry is dropped when it is equal to or above any protected host,
or inside a protected tree. The never list is stored in the data file too, and the run-time
check stops at protected hosts, so a hash collision cannot flag them either. The build refuses
to write anything if a protected host would still match the hash set (verify()).

Entries under another listed entry are dropped (the check walks parents, so they add nothing).

Data structure (write_set / PhishSet): a Golomb-Rice coded set of 64-bit hashes, the same as
src/shared/phishset.js reads.
  hash(name) = fmix64(fnv1a64(ascii bytes of name))      (murmur3's 64-bit finaliser)
  value      = (hash * n * 2^P) >> 64                    (n = number of hosts, P = PARAM)
Values are sorted and de-duplicated; a non-member's value equals a member's with probability
2^-P per looked-up name (P = 22: 2.4e-7; a page check looks up the host and its parents above
the public suffix, usually 2-3 names). The values are cut into blocks of BLOCK values; the index
holds each block's first value and the bit offset of its remaining deltas, which are Rice coded
with parameter P (quotient in unary as 1-bits ended by a 0-bit, then P remainder bits, MSB first).

File layout (all integers little-endian):
  0   4  magic "ABPS"
  4   2  format version (1)
  6   1  P
  7   1  0
  8   4  n (hosts; the hash range is n * 2^P)
  12  4  m (values after de-duplication)
  16  4  BLOCK
  20  4  number of blocks
  24  4  length of the never-list text (ASCII, "\n"-separated, "=" prefix = this host only)
  28  4  length of the bit stream in bytes
  32  ...  never-list text, zero-padded to a multiple of 4
  then blocks x (first value high 32 bits, low 32 bits, bit offset) as u32
  then the bit stream
Also writes rules/phishing-info.json: source URLs, licences, sizes, sha256, counts, date.
"""
import datetime
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = "rules/phishing.bin"
INFO = "rules/phishing-info.json"
NEVER = "rules/phishing_never.txt"
MAGIC = b"ABPS"
VERSION = 1
PARAM = 22
BLOCK = 128
MAX_BYTES = 64 * 1024 * 1024   # refuse a download larger than this

SOURCES = {
    "phishingDatabase": {
        "name": "Phishing.Database (phishing-domains-ACTIVE.txt)",
        "url": "https://raw.githubusercontent.com/Phishing-Database/Phishing.Database/master/phishing-domains-ACTIVE.txt",
        "file": "phishing-domains-ACTIVE.txt",
        "home": "https://github.com/Phishing-Database/Phishing.Database",
        "licence": "MIT",
    },
    "ethPhishingDetect": {
        "name": "MetaMask eth-phishing-detect (src/config.json blacklist)",
        "url": "https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/main/src/config.json",
        "file": "config.json",
        "home": "https://github.com/MetaMask/eth-phishing-detect",
        "licence": "Don't Be A Dick Public License 1.2",
    },
}

MASK64 = (1 << 64) - 1
FNV_OFFSET = 0xCBF29CE484222325
FNV_PRIME = 0x100000001B3
# Second-level labels under which a two-letter country code is a public suffix ("co.uk",
# "com.au"); the same list as src/shared/phishset.js (and src/content/general.js).
SLD = frozenset("ac co com edu gob gov gv ltd mil ne net nhs nic or org plc sch".split())

_LABEL_RE = re.compile(r"^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$")
_BAD_CHARS = re.compile(r"[/\\:?#@%\s*\[\]]")


class BuildError(Exception):
    """The build cannot produce a safe file; nothing is written."""


# ------------------------------------------------------------------ hosts
def normalize_host(raw):
    """A listed name -> lowercase ASCII host, or None when it is not a usable host name."""
    if not isinstance(raw, str):
        return None
    s = raw.strip().lower()
    if s.startswith("*."):
        s = s[2:]
    if s.endswith("."):
        s = s[:-1]
    if not s or _BAD_CHARS.search(s):
        return None
    if not s.isascii():
        try:
            s = ".".join(lab.encode("idna").decode("ascii") if not lab.isascii() else lab for lab in s.split("."))
        except UnicodeError:
            return None
    if len(s) > 253:
        return None
    labels = s.split(".")
    if len(labels) < 2 or not all(_LABEL_RE.match(lab) for lab in labels):
        return None
    if labels[-1].isdigit():      # IPv4 address (or a numeric top-level label: not a host name)
        return None
    for lab in labels:
        if lab.startswith("xn--"):
            try:
                lab.encode("ascii").decode("idna")
            except UnicodeError:
                return None
    if is_suffix_like(s):
        return None
    return s


def is_suffix_like(name):
    """True for names the run-time check never looks up: one label, or a two-letter country code
    under a common second-level label ("co.uk"). Same rule as phishset.js isSuffixLike."""
    labels = name.split(".")
    if len(labels) < 2:
        return True
    return len(labels) == 2 and len(labels[1]) == 2 and labels[0] in SLD


def parents(host):
    """host, then each parent the run-time check looks up: a.b.example.co.uk -> a.b.example.co.uk,
    b.example.co.uk, example.co.uk."""
    labels = host.split(".")
    out = []
    for i in range(len(labels)):
        name = ".".join(labels[i:])
        if is_suffix_like(name):
            break
        out.append(name)
    return out


_LOOKUP_HOST_RE = re.compile(r"[a-z0-9_-]+(\.[a-z0-9_-]+)+")


def clean_host(host):
    """A page host as the run-time check reads it (phishset.js cleanHost): lowercase, one
    trailing dot removed; None for IP addresses and anything else that is not a host name."""
    if not isinstance(host, str):
        return None
    h = host.lower()
    if h.endswith("."):
        h = h[:-1]
    if not h or len(h) > 253 or not _LOOKUP_HOST_RE.fullmatch(h):
        return None
    if h.rsplit(".", 1)[-1].isdigit():
        return None
    return h


def covers(entry, host):
    return host == entry or host.endswith("." + entry)


# ------------------------------------------------------------------ sources
def parse_phishing_database(text):
    """phishing-domains-ACTIVE.txt -> (hosts, dropped count). '#' and '!' lines are comments."""
    out, dropped = [], 0
    for line in text.splitlines():
        line = line.strip()
        if not line or line[0] in "#!":
            continue
        h = normalize_host(line)
        if h:
            out.append(h)
        else:
            dropped += 1
    return out, dropped


def parse_eth_config(obj):
    """eth-phishing-detect config.json -> (hosts, stats): blacklist minus anything equal to,
    under or above a whitelist host (MetaMask never blocks a whitelisted host)."""
    if not isinstance(obj, dict) or not isinstance(obj.get("blacklist"), list) or not isinstance(obj.get("whitelist"), list):
        raise BuildError("eth-phishing-detect config.json: no blacklist / whitelist arrays")
    white = set()
    for w in obj["whitelist"]:
        if isinstance(w, str) and w.strip():
            white.add(w.strip().lower().rstrip("."))
    white_up = set()
    for w in white:
        labels = w.split(".")
        for i in range(len(labels)):
            white_up.add(".".join(labels[i:]))
    out, dropped, whitelisted = [], 0, 0
    for raw in obj["blacklist"]:
        h = normalize_host(raw)
        if not h:
            dropped += 1
            continue
        labels = h.split(".")
        if h in white_up or any(".".join(labels[i:]) in white for i in range(len(labels))):
            whitelisted += 1
            continue
        out.append(h)
    return out, {"blacklist": len(obj["blacklist"]), "whitelist": len(obj["whitelist"]),
                 "invalid": dropped, "whitelisted": whitelisted}


def parse_never(text):
    """rules/phishing_never.txt -> (trees, exact): sorted lists of hosts. Raises BuildError on a
    bad line (the list is hand-written: a typo must not silently protect nothing)."""
    trees, exact = set(), set()
    for no, line in enumerate(text.splitlines(), 1):
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        only = line.startswith("=")
        name = line[1:].strip() if only else line
        h = normalize_host(name)
        if h != name:
            raise BuildError("%s line %d: %r is not a lowercase host name with two or more labels" % (NEVER, no, line))
        (exact if only else trees).add(h)
    both = trees & exact
    if both:
        raise BuildError("%s: listed both with and without '=': %s" % (NEVER, ", ".join(sorted(both))))
    return sorted(trees), sorted(exact)


def never_text(trees, exact):
    """The never list as stored in the data file (sorted, '=' marks a single host)."""
    return "\n".join(sorted(list(trees) + ["=" + h for h in exact], key=lambda x: x.lstrip("=")))


def apply_never(hosts, trees, exact):
    """Drop hosts equal to or above a protected host, or inside a protected tree.
    Returns (kept, dropped list)."""
    above = set()
    for h in list(trees) + list(exact):
        labels = h.split(".")
        for i in range(len(labels)):
            above.add(".".join(labels[i:]))
    tset = set(trees)
    kept, dropped = [], []
    for h in hosts:
        labels = h.split(".")
        if h in above or any(".".join(labels[i:]) in tset for i in range(len(labels))):
            dropped.append(h)
        else:
            kept.append(h)
    return kept, dropped


def collapse(hosts):
    """Unique hosts without those under another listed host (sorted)."""
    s = set(hosts)
    out = []
    for h in s:
        labels = h.split(".")
        if not any(".".join(labels[i:]) in s for i in range(1, len(labels))):
            out.append(h)
    return sorted(out)


# ------------------------------------------------------------------ hash set
def hash64(name):
    h = FNV_OFFSET
    for b in name.encode("ascii"):
        h ^= b
        h = (h * FNV_PRIME) & MASK64
    h ^= h >> 33
    h = (h * 0xFF51AFD7ED558CCD) & MASK64
    h ^= h >> 33
    h = (h * 0xC4CEB9FE1A85EC53) & MASK64
    h ^= h >> 33
    return h


def hash_value(name, n, param=PARAM):
    return (hash64(name) * (n << param)) >> 64


class _BitWriter:
    def __init__(self):
        self.buf = bytearray()
        self.acc = 0
        self.nbits = 0
        self.pos = 0

    def write(self, value, bits):
        self.acc = (self.acc << bits) | value
        self.nbits += bits
        self.pos += bits
        while self.nbits >= 8:
            self.nbits -= 8
            self.buf.append((self.acc >> self.nbits) & 0xFF)
        self.acc &= (1 << self.nbits) - 1

    def unary(self, q):
        while q >= 32:
            self.write(0xFFFFFFFF, 32)
            q -= 32
        self.write(((1 << q) - 1) << 1, q + 1)

    def finish(self):
        if self.nbits:
            self.buf.append((self.acc << (8 - self.nbits)) & 0xFF)
            self.acc = self.nbits = 0
        return bytes(self.buf)


def write_set(hosts, never="", param=PARAM, block=BLOCK):
    """Encode hosts (unique) as the binary file described in the module docstring."""
    n = len(hosts)
    if n == 0:
        raise BuildError("no hosts")
    values = sorted({hash_value(h, n, param) for h in hosts})
    m = len(values)
    w = _BitWriter()
    index = []
    mask = (1 << param) - 1
    for b in range(0, m, block):
        chunk = values[b:b + block]
        index.append((chunk[0] >> 32, chunk[0] & 0xFFFFFFFF, w.pos))
        prev = chunk[0]
        for v in chunk[1:]:
            d = v - prev
            w.unary(d >> param)
            w.write(d & mask, param)
            prev = v
    stream = w.finish()
    ntext = never.encode("ascii")
    pad = (-len(ntext)) % 4
    head = MAGIC + struct.pack("<HBBIIIIII", VERSION, param, 0, n, m, block, len(index), len(ntext), len(stream))
    body = b"".join(struct.pack("<III", *e) for e in index)
    return head + ntext + b"\0" * pad + body + stream


class PhishSet:
    """Reader for write_set's format; the Python twin of src/shared/phishset.js."""

    def __init__(self, data):
        if data[:4] != MAGIC:
            raise BuildError("not a phishing set file")
        (self.version, self.param, _, self.n, self.m, self.block, nblocks, nlen,
         slen) = struct.unpack_from("<HBBIIIIII", data, 4)
        if self.version != VERSION:
            raise BuildError("unknown version %d" % self.version)
        off = 32
        text = data[off:off + nlen].decode("ascii")
        off += nlen + ((-nlen) % 4)
        self.trees, self.exact = set(), set()
        for line in filter(None, text.split("\n")):
            (self.exact.add(line[1:]) if line.startswith("=") else self.trees.add(line))
        self.index = [struct.unpack_from("<III", data, off + 12 * i) for i in range(nblocks)]
        self.firsts = [(hi << 32) | lo for hi, lo, _ in self.index]
        off += 12 * nblocks
        self.stream = data[off:off + slen]

    def _bit(self, pos):
        return (self.stream[pos >> 3] >> (7 - (pos & 7))) & 1

    def has_value(self, v):
        import bisect
        b = bisect.bisect_right(self.firsts, v) - 1
        if b < 0:
            return False
        cur = self.firsts[b]
        if cur == v:
            return True
        pos = self.index[b][2]
        count = min(self.block, self.m - b * self.block) - 1
        for _ in range(count):
            q = 0
            while self._bit(pos):
                q += 1
                pos += 1
            pos += 1
            r = 0
            for _ in range(self.param):
                r = (r << 1) | self._bit(pos)
                pos += 1
            cur += (q << self.param) | r
            if cur == v:
                return True
            if cur > v:
                return False
        return False

    def has(self, name):
        """Raw hash-set membership (no never list, no parents)."""
        return self.has_value(hash_value(name, self.n, self.param))

    def lookup(self, host):
        """The listed name that flags `host` (host or a parent), or None. Same as phishset.js."""
        h = clean_host(host)
        if not h:
            return None
        for name in parents(h):
            if name in self.trees:
                return None
            if name in self.exact:
                continue
            if self.has(name):
                return name
        return None


def verify(data, hosts, trees, exact, probes=()):
    """Refuses (BuildError) unless every listed host is found and no protected host matches,
    neither through the run-time lookup nor through the raw hash set."""
    s = PhishSet(data)
    bad = [h for h in list(trees) + list(exact) if s.has(h) or s.lookup(h)]
    if bad:
        raise BuildError("never-flag hosts would match the set: %s" % ", ".join(sorted(bad)))
    bad = [h for h in probes if s.lookup(h)]
    if bad:
        raise BuildError("check hosts would match the set: %s" % ", ".join(sorted(bad)))
    step = max(1, len(hosts) // 5000)
    missing = [h for h in hosts[::step] if s.lookup(h) != h]
    if missing:
        raise BuildError("listed hosts not found: %s" % ", ".join(missing[:10]))
    return s


# ------------------------------------------------------------------ build
def build(pd_text, eth_obj, never_src):
    """Pure part of the build: (file bytes, counts)."""
    trees, exact = parse_never(never_src)
    pd_hosts, pd_bad = parse_phishing_database(pd_text)
    eth_hosts, eth_stats = parse_eth_config(eth_obj)
    pd_set, eth_set = set(pd_hosts), set(eth_hosts)
    merged = pd_set | eth_set
    kept, dropped = apply_never(merged, trees, exact)
    hosts = collapse(kept)
    data = write_set(hosts, never_text(trees, exact))
    counts = {
        "phishingDatabase": {"lines": len(pd_hosts) + pd_bad, "hosts": len(pd_set), "invalid": pd_bad},
        "ethPhishingDetect": dict(eth_stats, hosts=len(eth_set)),
        "both": len(pd_set & eth_set),
        "merged": len(merged),
        "neverDropped": sorted(dropped),
        "underListedParent": len(kept) - len(hosts),
        "hosts": len(hosts),
        "never": {"trees": len(trees), "exact": len(exact)},
    }
    return data, hosts, trees, exact, counts


# ------------------------------------------------------------------ test fixture
FIXTURE_DIR = "tests/fixtures/phishset"
FIXTURE_NEVER = "# fixture never list\ngoogle.com\n=github.io\n=pages.dev\n"
FIXTURE_QUERIES = [
    "evil.test", "a.b.evil.test", "under.evil.test", "EVIL.TEST.", "deep.sub.bad.test", "x.deep.sub.bad.test",
    "sub.bad.test", "bad.test", "victim.github.io", "a.victim.github.io", "github.io", "other.github.io",
    "www.only-www.test", "only-www.test", "scam.co.uk", "www.scam.co.uk", "co.uk", "uk", "test",
    "docs.google.com", "google.com", "evil.google.com", "1.2.3.4", "[::1]", "fine.test", "pages.dev",
    "claim.pages.dev", "xn--h1acbxfam.com", "drainer-parent.test", "h0.example-phish.test", "h399.example-phish.test",
    "h400.example-phish.test", "eth-drainer.test", "www.eth-drainer.test", "metamask.io", "",
]
FIXTURE_HASHES = ["", "a", "evil.test", "google.com", "h399.example-phish.test"]


def fixture_sources():
    """Synthetic sources for tests/fixtures/phishset/ (no network)."""
    pd = ["# comment", "evil.test", "under.evil.test", "deep.sub.bad.test", "victim.github.io", "github.io",
          "www.only-www.test", "scam.co.uk", "co.uk", "1.2.3.4", "docs.google.com", "pages.dev",
          "claim.pages.dev", "\u0440\u0443\u0441\u0441\u043a\u0438\u0439.com", "http://x.test/path"]
    pd += ["h%d.example-phish.test" % i for i in range(400)]
    eth = {"version": 2, "tolerance": 1, "fuzzylist": [], "whitelist": ["metamask.io", "safe.drainer-parent.test"],
           "blacklist": ["eth-drainer.test", "metamask.io", "x.metamask.io", "drainer-parent.test",
                         "sites.google.com/view/x", "evil.test"]}
    return "\n".join(pd) + "\n", eth, FIXTURE_NEVER


def make_fixture(root=ROOT):
    """Write tests/fixtures/phishset/set.bin and expected.json (what this Python code says)."""
    pd_text, eth, never_src = fixture_sources()
    data, hosts, trees, exact, counts = build(pd_text, eth, never_src)
    s = verify(data, hosts, trees, exact)
    expected = {
        "hosts": hosts,
        "n": s.n,
        "param": s.param,
        "lookups": {q: s.lookup(q) for q in FIXTURE_QUERIES},
        "hash64": {q: "%016x" % hash64(q) for q in FIXTURE_HASHES},
        "values": {q: hash_value(q, s.n) for q in FIXTURE_HASHES},
        "counts": counts,
    }
    d = os.path.join(root, FIXTURE_DIR)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "set.bin"), "wb") as fh:
        fh.write(data)
    with open(os.path.join(d, "expected.json"), "w", encoding="utf-8") as fh:
        json.dump(expected, fh, indent=1, sort_keys=True)
        fh.write("\n")
    return data, expected


def _download(url, dest):
    subprocess.run(["curl", "--proto", "=https", "--tlsv1.2", "-sSfL", "--max-time", "300",
                    "--max-filesize", str(MAX_BYTES), "-o", dest, url], check=True)


def _sha256(path):
    with open(path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


def main(argv):
    src_dir = None
    if argv == ["--fixture"]:
        make_fixture()
        print("wrote %s/set.bin and expected.json" % FIXTURE_DIR)
        return 0
    if len(argv) == 2 and argv[0] == "--sources":
        src_dir = argv[1]
    elif argv:
        print(__doc__.split("\n\n")[0])
        return 2
    tmp = None
    try:
        with open(os.path.join(ROOT, NEVER), encoding="utf-8") as fh:
            never_src = fh.read()
        parse_never(never_src)   # fail before downloading
        if src_dir is None:
            tmp = src_dir = tempfile.mkdtemp(prefix="adbrake-phishing-")
            for s in SOURCES.values():
                print("downloading", s["url"])
                _download(s["url"], os.path.join(src_dir, s["file"]))
        paths = {k: os.path.join(src_dir, s["file"]) for k, s in SOURCES.items()}
        with open(paths["phishingDatabase"], encoding="utf-8", errors="replace") as fh:
            pd_text = fh.read()
        with open(paths["ethPhishingDetect"], encoding="utf-8") as fh:
            eth_obj = json.load(fh)
        data, hosts, trees, exact, counts = build(pd_text, eth_obj, never_src)
        verify(data, hosts, trees, exact)
        out = os.path.join(ROOT, OUT)
        with open(out + ".tmp", "wb") as fh:
            fh.write(data)
        os.replace(out + ".tmp", out)
        info = {
            "built": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "file": OUT,
            "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
            "format": {"version": VERSION, "riceParameter": PARAM, "block": BLOCK,
                       "falsePositivePerName": 2.0 ** -PARAM},
            "never": NEVER,
            "sources": {k: dict(name=s["name"], url=s["url"], home=s["home"], licence=s["licence"],
                                bytes=os.path.getsize(paths[k]), sha256=_sha256(paths[k]))
                        for k, s in SOURCES.items()},
            "counts": counts,
        }
        if isinstance(eth_obj.get("version"), (int, str)):
            info["sources"]["ethPhishingDetect"]["configVersion"] = eth_obj["version"]
        with open(os.path.join(ROOT, INFO), "w", encoding="utf-8") as fh:
            json.dump(info, fh, indent=2, sort_keys=True)
            fh.write("\n")
        print("wrote %s: %d hosts, %d bytes" % (OUT, len(hosts), len(data)))
        print("sources: Phishing.Database %d, eth-phishing-detect %d (both %d), never-dropped %d, under a listed parent %d"
              % (counts["phishingDatabase"]["hosts"], counts["ethPhishingDetect"]["hosts"], counts["both"],
                 len(counts["neverDropped"]), counts["underListedParent"]))
        return 0
    except (BuildError, subprocess.CalledProcessError, OSError, ValueError) as e:
        print("build_phishing: %s (nothing written)" % e, file=sys.stderr)
        return 1
    finally:
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
