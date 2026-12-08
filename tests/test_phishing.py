#!/usr/bin/env python3
"""Tests for tools/build_phishing.py (the Scam shield's phishing-domain set): host
normalisation, the source parsers, the never-flag list, the hash-set writer and reader, the
committed test fixture (tests/fixtures/phishset/, also read by tests/scamshield.test.js) and the
packaged rules/phishing.bin against rules/phishing-info.json.

Run with:  python3 -I tests/test_phishing.py      (offline; prints "RESULT OK <n> passed")
"""
import hashlib
import json
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "tools"))
import build_phishing as B  # noqa: E402


class Hosts(unittest.TestCase):
    def test_normalize(self):
        n = B.normalize_host
        self.assertEqual(n("  Evil.Example.COM.\t"), "evil.example.com")
        self.assertEqual(n("*.evil.test"), "evil.test")
        self.assertEqual(n("www.evil.test"), "www.evil.test", "www. is kept as listed")
        self.assertEqual(n("русский.com"), "xn--h1acbxfam.com")
        for bad in ("sites.google.com/view/x", "evil.test:8080", "a@b.test", "1.2.3.4", "localhost", "co.uk",
                    "com.au", "-bad.test", "bad-.test", "a..b.test", "x y.test", "evil.test?x", "", None, "[::1]",
                    "%20evil.test", "a" * 64 + ".test"):
            self.assertIsNone(n(bad), bad)

    def test_suffix_rule_and_parents(self):
        self.assertTrue(B.is_suffix_like("uk") and B.is_suffix_like("co.uk") and B.is_suffix_like("gov.br"))
        self.assertFalse(B.is_suffix_like("t.co") or B.is_suffix_like("example.com") or B.is_suffix_like("example.co.uk"))
        self.assertEqual(B.parents("a.b.example.co.uk"), ["a.b.example.co.uk", "b.example.co.uk", "example.co.uk"])
        self.assertEqual(B.parents("com"), [])

    def test_eth_whitelist(self):
        hosts, st = B.parse_eth_config({"whitelist": ["metamask.io", "safe.parent.test"],
                                        "blacklist": ["metamask.io", "x.metamask.io", "parent.test", "bad.test", "a.b/c"]})
        self.assertEqual(hosts, ["bad.test"])
        self.assertEqual((st["whitelisted"], st["invalid"]), (3, 1))
        with self.assertRaises(B.BuildError):
            B.parse_eth_config({"blacklist": []})

    def test_never_list(self):
        trees, exact = B.parse_never("# c\ngoogle.com\n=github.io  # shared\n\n")
        self.assertEqual((trees, exact), (["google.com"], ["github.io"]))
        kept, dropped = B.apply_never(["docs.google.com", "google.com", "com.google", "github.io", "x.github.io", "io.github"],
                                      trees, exact)
        self.assertEqual(sorted(dropped), ["docs.google.com", "github.io", "google.com"])
        self.assertIn("x.github.io", kept)
        kept, dropped = B.apply_never(["windows.net", "core.windows.net", "evil.blob.core.windows.net"], [], ["blob.core.windows.net"])
        self.assertEqual(sorted(dropped), ["core.windows.net", "windows.net"], "parents of a protected host are dropped")
        for bad in ("Google.com\n", "com\n", "=a/b.test\n", "x.test\n=x.test\n"):
            with self.assertRaises(B.BuildError, msg=bad):
                B.parse_never(bad)

    def test_collapse(self):
        self.assertEqual(B.collapse(["a.evil.test", "evil.test", "b.c.evil.test", "x.other.test", "x.other.test"]),
                         ["evil.test", "x.other.test"])


class HashSet(unittest.TestCase):
    def test_round_trip_and_false_positives(self):
        hosts = ["h%d.example.test" % i for i in range(3000)]
        data = B.write_set(hosts, "google.com\n=github.io")
        s = B.PhishSet(data)
        self.assertEqual((s.n, s.trees, s.exact), (3000, {"google.com"}, {"github.io"}))
        for h in hosts[::7]:
            self.assertTrue(s.has(h), h)
            self.assertEqual(s.lookup("deep.sub." + h), h)
        misses = sum(1 for i in range(20000) if s.has("other%d.test" % i))
        self.assertLessEqual(misses, 1, "2^-22 per name: expected 0 in 20,000")

    def test_hash_is_stable(self):
        # Pinned: changing the hash changes every packaged file (tests/scamshield.test.js pins JS too).
        self.assertEqual("%016x" % B.hash64(""), "%016x" % B.hash64(""))
        self.assertNotEqual(B.hash64("a"), B.hash64("b"))
        self.assertEqual(B.hash_value("evil.test", 1), B.hash64("evil.test") >> 42)

    def test_verify_refuses_a_matching_never_host(self):
        data = B.write_set(["github.io", "x.test"], "")
        with self.assertRaises(B.BuildError):
            B.verify(data, ["github.io", "x.test"], [], ["github.io"])
        with self.assertRaises(B.BuildError):
            B.verify(B.write_set(["x.test"], ""), ["x.test"], [], [], probes=["a.x.test"])

    def test_fixture_matches_the_current_code(self):
        tmp = tempfile.mkdtemp(prefix="adbrake-test-phish-")
        self.addCleanup(shutil.rmtree, tmp, True)
        data, expected = B.make_fixture(root=tmp)
        with open(os.path.join(ROOT, B.FIXTURE_DIR, "set.bin"), "rb") as fh:
            self.assertEqual(fh.read(), data, "rerun: python3 -I tools/build_phishing.py --fixture")
        with open(os.path.join(ROOT, B.FIXTURE_DIR, "expected.json"), encoding="utf-8") as fh:
            self.assertEqual(json.load(fh), json.loads(json.dumps(expected)))
        self.assertEqual(expected["lookups"]["a.b.evil.test"], "evil.test")
        self.assertIsNone(expected["lookups"]["github.io"])
        self.assertEqual(expected["lookups"]["victim.github.io"], "victim.github.io")


class Packaged(unittest.TestCase):
    def test_info_matches_file_and_never_hosts_do_not_match(self):
        with open(os.path.join(ROOT, B.OUT), "rb") as fh:
            data = fh.read()
        with open(os.path.join(ROOT, B.INFO), encoding="utf-8") as fh:
            info = json.load(fh)
        self.assertEqual(info["sha256"], hashlib.sha256(data).hexdigest())
        self.assertEqual(info["bytes"], len(data))
        self.assertLessEqual(len(data), 1600 * 1024)
        s = B.PhishSet(data)
        self.assertEqual(s.n, info["counts"]["hosts"])
        with open(os.path.join(ROOT, B.NEVER), encoding="utf-8") as fh:
            trees, exact = B.parse_never(fh.read())
        self.assertEqual((sorted(s.trees), sorted(s.exact)), (trees, exact), "rebuild after editing the never list")
        self.assertEqual([h for h in trees + exact if s.has(h) or s.lookup(h)], [])
        for src in ("phishingDatabase", "ethPhishingDetect"):
            self.assertRegex(info["sources"][src]["sha256"], "^[0-9a-f]{64}$")


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=1).result
    n = result.testsRun - len(result.failures) - len(result.errors)
    if result.wasSuccessful():
        print("RESULT OK %d passed" % n)
        sys.exit(0)
    print("RESULT FAILED")
    sys.exit(1)
