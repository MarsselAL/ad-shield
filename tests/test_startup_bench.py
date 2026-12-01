#!/usr/bin/env python3
"""Tests for the statistics in tools/startup_bench.py (median, percentiles, the summary per arm,
the seeded bootstrap confidence interval of the difference in medians, the plain-words headline).

Run with:  python3 -I tests/test_startup_bench.py      (offline; prints "RESULT OK <n> passed")
"""
import os
import sys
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


if __name__ == "__main__":
    res = unittest.main(exit=False, verbosity=1).result
    ok = res.wasSuccessful()
    print("RESULT OK %d passed" % res.testsRun if ok else "RESULT FAIL")
    sys.exit(0 if ok else 1)
