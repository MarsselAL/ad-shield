#!/usr/bin/env python3
"""Tests for the statistics in tools/startup_bench.py (median, percentiles, the summary per arm,
the seeded bootstrap confidence interval of the difference in medians, the plain-words headline).

Also the --profile-template helpers (copy of a signed-in Chrome profile, its check) and the
signed-in lines of report.md, on synthetic folders and runs.

Run with:  python3 -I tests/test_startup_bench.py      (offline; prints "RESULT OK <n> passed")
"""
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "tools"))
import startup_bench as sb  # noqa: E402


class Stats(unittest.TestCase):
    def test_median(self):
        self.assertEqual(sb.median([3, 1, 2]), 2)
        self.assertEqual(sb.median([4, 1, 3, 2]), 2.5)
        self.assertEqual(sb.median([7]), 7)
        self.assertIsNone(sb.median([]))

    def test_percentile_linear_interpolation(self):
        # Same definition as numpy's default ("linear"): rank = p/100 * (n - 1).
        xs = [10, 20, 30, 40, 50]
        self.assertEqual(sb.percentile(xs, 0), 10)
        self.assertEqual(sb.percentile(xs, 25), 20)
        self.assertEqual(sb.percentile(xs, 50), 30)
        self.assertEqual(sb.percentile(xs, 90), 46)
        self.assertEqual(sb.percentile(xs, 100), 50)
        self.assertAlmostEqual(sb.percentile([1, 2, 3, 4], 75), 3.25)
        self.assertEqual(sb.percentile([5, 1, 3], 50), 3, "input order must not matter")
        self.assertIsNone(sb.percentile([], 50))

    def test_summary_counts_timeouts_at_the_cap(self):
        s = sb.summarize([1000, 2000, 3000, None], cap_ms=30000)
        self.assertEqual(s["n"], 4)
        self.assertEqual(s["timeouts"], 1)
        self.assertEqual(s["completed"], 3)
        self.assertEqual(s["median"], 2500)       # 1000, 2000, 3000, 30000
        self.assertEqual(s["mean"], 9000)
        self.assertEqual(s["p25"], 1750)
        self.assertEqual(s["p75"], 9750)
        self.assertEqual(s["medianCompleted"], 2000)
        empty = sb.summarize([], cap_ms=30000)
        self.assertEqual((empty["n"], empty["timeouts"], empty["median"]), (0, 0, None))

    def test_bootstrap_is_deterministic_with_a_seed(self):
        a = {"v1": [1200, 1500, 900, 2100, 1300], "v2": [800, 950, 1100, 700]}
        b = {"v1": [1000, 1400, 1250, 1600, 1100], "v2": [900, 850, 1000, 1200]}
        r1 = sb.bootstrap_median_diff(a, b, iterations=2000, seed=7)
        r2 = sb.bootstrap_median_diff(a, b, iterations=2000, seed=7)
        self.assertEqual(r1, r2)
        r3 = sb.bootstrap_median_diff(a, b, iterations=2000, seed=8)
        self.assertNotEqual(r1["ci"], r3["ci"])
        lo, hi = r1["ci"]
        self.assertLessEqual(lo, r1["diff"])
        self.assertLessEqual(r1["diff"], hi)

    def test_bootstrap_known_cases(self):
        same = sb.bootstrap_median_diff({"v": [5, 5, 5]}, {"v": [5, 5, 5]}, iterations=500, seed=1)
        self.assertEqual((same["diff"], same["ci"]), (0, (0, 0)))
        shifted = sb.bootstrap_median_diff({"v": [7000] * 6}, {"v": [2000] * 6}, iterations=500, seed=1)
        self.assertEqual((shifted["diff"], shifted["ci"]), (5000, (5000, 5000)))
        # A clear shift on noisy data: the whole interval is on one side of zero.
        slow = {"v": [5000 + 37 * i % 900 for i in range(25)]}
        fast = {"v": [1000 + 53 * i % 900 for i in range(25)]}
        r = sb.bootstrap_median_diff(slow, fast, iterations=2000, seed=3)
        self.assertGreater(r["ci"][0], 0)

    def test_bootstrap_resamples_within_each_video(self):
        # Pooled medians would mix videos; the stratified resample keeps every video's count.
        a = {"slow": [9000] * 4, "fast": [1000] * 4}
        b = {"slow": [9000] * 4, "fast": [1000] * 4}
        r = sb.bootstrap_median_diff(a, b, iterations=300, seed=2)
        self.assertEqual(r["ci"], (0, 0))

    def test_bootstrap_with_empty_arm(self):
        r = sb.bootstrap_median_diff({"v": []}, {"v": [1, 2]}, iterations=100, seed=1)
        self.assertIsNone(r["diff"])
        self.assertIsNone(r["ci"])

    def test_analyse_without_ad(self):
        probe = {"playing": [{"at": 11500, "ad": False}], "frame": {"at": 11800}, "adOn": [], "adOff": []}
        r = sb.analyse(probe, 10000)
        self.assertEqual((r["contentPlayingMs"], r["firstPlayingMs"], r["firstFrameMs"]), (1500, 1500, 1800))
        self.assertEqual((r["adShown"], r["adMs"]), (False, 0))

    def test_analyse_with_preroll(self):
        # The ad's `playing` fires a moment before .ad-showing is set: not the content start.
        probe = {"playing": [{"at": 11000, "ad": False}, {"at": 17000, "ad": False}],
                 "frame": {"at": 17300}, "adOn": [11200], "adOff": [16900]}
        r = sb.analyse(probe, 10000)
        self.assertEqual(r["firstPlayingMs"], 1000)
        self.assertEqual(r["contentPlayingMs"], 7000)
        self.assertEqual((r["adShown"], r["adMs"]), (True, 5700))

    def test_analyse_not_started(self):
        r = sb.analyse({"playing": [{"at": 12000, "ad": True}], "adOn": [11900], "adOff": []}, 10000)
        self.assertIsNone(r["contentPlayingMs"])
        self.assertEqual(r["firstPlayingMs"], 2000)
        self.assertTrue(r["adShown"])
        self.assertIsNone(sb.analyse(None, 0)["contentPlayingMs"])

    def test_headline_words(self):
        slower = sb.headline(2400, (1500, 3300))
        self.assertIn("2.4 s slower", slower)
        self.assertIn("1.5 to 3.3 s slower", slower)
        faster = sb.headline(-800, (-1200, -300))
        self.assertIn("0.8 s faster", faster)
        self.assertIn("0.3 to 1.2 s faster", faster)
        unsure = sb.headline(300, (-200, 900))
        self.assertIn("0.3 s slower", unsure)
        self.assertIn("includes no difference", unsure)
        self.assertIn("not enough", sb.headline(None, None))


def _tree(root):
    """{relative path: (bytes or link target, mtime)} of every file and link under root."""
    out = {}
    for d, dirs, files in os.walk(root):
        for name in files + [x for x in dirs if os.path.islink(os.path.join(d, x))]:
            p = os.path.join(d, name)
            rel = os.path.relpath(p, root)
            if os.path.islink(p):
                out[rel] = ("link:" + os.readlink(p), None)
            else:
                with open(p, "rb") as f:
                    out[rel] = (f.read(), os.stat(p).st_mtime_ns)
    return out


class ProfileTemplate(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="sb-test-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.tpl = os.path.join(self.tmp, "template")
        files = {
            "Local State": b"{}",
            "Default/Cookies": b"cookie-db",
            "Default/Preferences": b"{\"x\": 1}",
            "Default/Network/Cookies": b"cookie-db-2",
            "Default/Local Storage/leveldb/000003.log": b"ls",
            "Default/Cache/Cache_Data/data_0": b"big",
            "Default/Code Cache/js/index": b"big",
            "Default/Service Worker/CacheStorage/abc/index": b"big",
            "Default/Service Worker/Database/MANIFEST": b"keep",
            "GrShaderCache/data_0": b"big",
            "ShaderCache/data_0": b"big",
            "Default/GPUCache/data_0": b"keep",
        }
        for rel, data in files.items():
            p = os.path.join(self.tpl, rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "wb") as f:
                f.write(data)
        os.symlink("host-12345", os.path.join(self.tpl, "SingletonLock"))  # dangling, as Chrome leaves it
        os.symlink("/nonexistent/socket", os.path.join(self.tpl, "SingletonSocket"))
        os.symlink("123456789", os.path.join(self.tpl, "SingletonCookie"))

    def test_copy_keeps_profile_and_skips_locks_and_caches(self):
        before = _tree(self.tpl)
        dest = tempfile.mkdtemp(prefix="sb-chrome-", dir=self.tmp)
        sb.copy_profile_template(self.tpl, dest)
        got = _tree(dest)
        for rel in ("Local State", "Default/Cookies", "Default/Preferences", "Default/Network/Cookies",
                    "Default/Local Storage/leveldb/000003.log", "Default/Service Worker/Database/MANIFEST",
                    "Default/GPUCache/data_0"):
            self.assertIn(rel, got, rel)
            self.assertEqual(got[rel][0], before[rel][0], rel)
        for rel in ("SingletonLock", "SingletonSocket", "SingletonCookie"):
            self.assertFalse(os.path.lexists(os.path.join(dest, rel)), rel)
        for rel in ("Default/Cache", "Default/Code Cache", "Default/Service Worker/CacheStorage",
                    "GrShaderCache", "ShaderCache"):
            self.assertFalse(os.path.exists(os.path.join(dest, rel)), rel)
        # The template itself is untouched: same files, same bytes, same mtimes, locks still there.
        self.assertEqual(_tree(self.tpl), before)

    def test_copy_then_remove_leaves_template(self):
        before = _tree(self.tpl)
        dest = tempfile.mkdtemp(prefix="sb-chrome-", dir=self.tmp)
        sb.copy_profile_template(self.tpl, dest)
        with open(os.path.join(dest, "Default", "Cookies"), "wb") as f:
            f.write(b"changed by Chrome")
        shutil.rmtree(dest)
        self.assertEqual(_tree(self.tpl), before)

    def test_template_check(self):
        self.assertIsNone(sb.profile_template_problem(self.tpl))
        missing = sb.profile_template_problem(os.path.join(self.tmp, "nope"))
        self.assertIn("does not exist", missing)
        empty = os.path.join(self.tmp, "empty")
        os.makedirs(os.path.join(empty, "Default"))
        self.assertIn("Cookies", sb.profile_template_problem(empty))
        # Newer Chrome keeps the cookie database in Default/Network/Cookies.
        newer = os.path.join(self.tmp, "newer")
        os.makedirs(os.path.join(newer, "Default", "Network"))
        open(os.path.join(newer, "Default", "Network", "Cookies"), "wb").close()
        self.assertIsNone(sb.profile_template_problem(newer))
        afile = os.path.join(self.tmp, "afile")
        open(afile, "wb").close()
        self.assertIn("not a folder", sb.profile_template_problem(afile))


def _run(idx, arm, signed_in, ms=2000):
    return {"idx": idx, "pair": 0, "video": "v1", "arm": arm, "contentPlayingMs": ms, "firstPlayingMs": ms,
            "firstFrameMs": ms + 100, "adShown": False, "adMs": 0, "timeout": False, "signedIn": signed_in,
            "started": "2026-12-05T10:00:%02d" % idx, "chrome": "Chrome/150"}


class SignedInReport(unittest.TestCase):
    def setUp(self):
        self.out = tempfile.mkdtemp(prefix="sb-report-")
        self.addCleanup(shutil.rmtree, self.out, True)

    def env(self, signed_in):
        return {"capS": 30, "runsPerArm": 2, "mode": "headless", "warm": False, "signedIn": signed_in,
                "extensionVersion": "2.0.6", "commit": "abc", "dirty": False}

    def report(self, env, runs):
        sb.write_report(self.out, env, runs, iterations=50, seed=1)
        with open(os.path.join(self.out, "report.md"), encoding="utf-8") as f:
            return f.read()

    def test_all_signed_in(self):
        runs = [_run(1, "on", True), _run(2, "off", True), _run(3, "on", True), _run(4, "off", True)]
        text = self.report(self.env(True), runs)
        self.assertIn("signed in (profile template)", text)
        self.assertIn("Signed in: 4 of 4 runs", text)
        self.assertNotIn("WARNING", text)
        self.assertNotIn("signed out, fresh profile", text)

    def test_warns_when_a_run_was_not_signed_in(self):
        runs = [_run(1, "on", True), _run(2, "off", False), _run(3, "on", None), _run(4, "off", True)]
        text = self.report(self.env(True), runs)
        self.assertIn("Signed in: 2 of 4 runs", text)
        self.assertIn("WARNING", text)
        self.assertIn("2 run(s) were NOT signed in", text)

    def test_signed_out_report_unchanged(self):
        runs = [_run(1, "on", None), _run(2, "off", None)]
        text = self.report(self.env(False), runs)
        self.assertIn("signed out, fresh profile", text)
        self.assertNotIn("Signed in:", text)
        self.assertNotIn("WARNING", text)

    def test_default_tag(self):
        self.assertEqual(sb.results_tag(None, None), "startup")
        self.assertEqual(sb.results_tag(None, "/x/tpl"), "startup-signedin")
        self.assertEqual(sb.results_tag("my run", "/x/tpl"), "startup-my_run")
        self.assertEqual(sb.results_tag("a", None), "startup-a")


if __name__ == "__main__":
    res = unittest.main(exit=False, verbosity=1).result
    ok = res.wasSuccessful()
    print("RESULT OK %d passed" % res.testsRun if ok else "RESULT FAIL")
    sys.exit(0 if ok else 1)
