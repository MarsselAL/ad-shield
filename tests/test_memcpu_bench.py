#!/usr/bin/env python3
"""Tests for the pure parts of tools/memcpu_bench.py: the arm rotation, the CPU delta between
process snapshots (new, vanished and reused process ids), the ps process-tree sum, the footprint
JSON sum, the seeded bootstrap interval of a median, the page list, and report.md / runs.csv built
from synthetic runs (failed runs and missing values included).

Run with:  python3 -I tests/test_memcpu_bench.py      (offline, no Chrome; prints "RESULT OK <n> passed")
"""
import csv
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "tools"))
import memcpu_bench as mb  # noqa: E402


class Rotation(unittest.TestCase):
    def test_each_arm_once_per_slot(self):
        for i in range(10):
            for p in range(8):
                order = mb.arm_order(mb.ARMS, i, p)
                self.assertEqual(sorted(order), sorted(mb.ARMS))
                self.assertEqual(len(order), 3)

    def test_order_varies(self):
        orders = {tuple(mb.arm_order(mb.ARMS, i, p)) for i in range(3) for p in range(3)}
        self.assertEqual(len(orders), 3, "all three rotations are used")
        self.assertNotEqual(mb.arm_order(mb.ARMS, 0, 0), mb.arm_order(mb.ARMS, 1, 0))
        self.assertNotEqual(mb.arm_order(mb.ARMS, 0, 0), mb.arm_order(mb.ARMS, 0, 1))
        self.assertEqual(mb.arm_order(mb.ARMS, 0, 0), list(mb.ARMS))
        self.assertEqual(mb.arm_order(mb.ARMS, 1, 0), ["ubol", "none", "adbrake"])

    def test_first_position_balanced(self):
        firsts = [mb.arm_order(mb.ARMS, i, p)[0] for i in range(10) for p in range(3)]
        self.assertEqual({a: firsts.count(a) for a in mb.ARMS}, {"adbrake": 10, "ubol": 10, "none": 10})

    def test_subset_and_empty(self):
        self.assertEqual(sorted(mb.arm_order(["adbrake", "none"], 3, 0)), ["adbrake", "none"])
        self.assertEqual(mb.arm_order([], 1, 1), [])


class Cpu(unittest.TestCase):
    def test_simple_delta(self):
        self.assertAlmostEqual(mb.cpu_delta([{1: 1.0, 2: 0.5}, {1: 1.5, 2: 0.75}]), 0.75)

    def test_new_process_counts_from_zero(self):
        self.assertAlmostEqual(mb.cpu_delta([{1: 1.0}, {1: 1.2, 3: 0.4}]), 0.6)

    def test_vanished_process_counts_up_to_last_sample(self):
        snaps = [{1: 1.0, 2: 2.0}, {1: 1.1, 2: 2.5}, {1: 1.3}]
        self.assertAlmostEqual(mb.cpu_delta(snaps), 0.3 + 0.5)

    def test_reused_pid_restarts(self):
        snaps = [{1: 1.0, 2: 5.0}, {1: 1.0, 2: 0.2}]
        self.assertAlmostEqual(mb.cpu_delta(snaps), 0.2)

    def test_degenerate(self):
        self.assertIsNone(mb.cpu_delta([]))
        self.assertEqual(mb.cpu_delta([{1: 3.0}]), 0.0)

    def test_processinfo_snapshot(self):
        r = {"processInfo": [{"type": "browser", "id": 10, "cpuTime": 1.25}, {"type": "renderer", "id": 11, "cpuTime": 0}]}
        self.assertEqual(mb.processinfo_snapshot(r), {10: 1.25, 11: 0.0})
        self.assertEqual(mb.processinfo_snapshot({}), {})


PS = """\
    1     0   9000   10:00.00
  100     1  102400    0:01.31
  101   100   51200    0:00.41
  102   100   20480    1:02.50
  103   101   10240 1:00:00.00
  200     1  99999    0:09.00
  bad line here
  104   102    1024 2-00:00:01
"""


class PsTree(unittest.TestCase):
    def test_parse_time(self):
        self.assertAlmostEqual(mb.parse_ps_time("0:01.31"), 1.31)
        self.assertAlmostEqual(mb.parse_ps_time("12:03.50"), 723.5)
        self.assertAlmostEqual(mb.parse_ps_time("1:02:03.5"), 3723.5)
        self.assertAlmostEqual(mb.parse_ps_time("2-01:00:00"), 2 * 86400 + 3600)

    def test_tree_sum(self):
        t = mb.ps_tree(PS, 100)
        self.assertEqual(t["pids"], [100, 101, 102, 103, 104])
        self.assertEqual(t["processes"], 5)
        self.assertEqual(t["rssMB"], round((102400 + 51200 + 20480 + 10240 + 1024) / 1024.0, 1))
        self.assertAlmostEqual(t["cpuS"][102], 62.5)
        self.assertAlmostEqual(t["cpuS"][103], 3600.0)
        self.assertAlmostEqual(t["cpuS"][104], 2 * 86400 + 1)
        self.assertNotIn(200, t["cpuS"])

    def test_missing_root(self):
        t = mb.ps_tree(PS, 4242)
        self.assertEqual((t["processes"], t["rssMB"], t["pids"]), (0, 0.0, []))


class Footprint(unittest.TestCase):
    def test_sum(self):
        data = {"bytes per unit": 1, "processes": [
            {"pid": 1, "footprint": 100 * 1024 * 1024, "auxiliary": {"phys_footprint": 100 * 1024 * 1024}},
            {"pid": 2, "footprint": 50 * 1024 * 1024}]}
        self.assertEqual(mb.footprint_total_mb(data), 150.0)
        self.assertIsNone(mb.footprint_total_mb({"processes": []}))
        self.assertIsNone(mb.footprint_total_mb(None))


class MedianCi(unittest.TestCase):
    def test_known_data(self):
        r = mb.bootstrap_median_ci({"a": [1, 2, 3, 4, 5, 6, 7, 8, 9]}, iterations=2000, seed=3)
        self.assertEqual(r["median"], 5)
        self.assertEqual(r["n"], 9)
        lo, hi = r["ci"]
        self.assertLessEqual(lo, 5)
        self.assertGreaterEqual(hi, 5)
        self.assertGreaterEqual(lo, 1)
        self.assertLessEqual(hi, 9)
        self.assertLess(lo, hi)

    def test_deterministic_with_seed(self):
        s = {"a": [10, 12, 9, 15, 11], "b": [30, 28, 33, None]}
        r1 = mb.bootstrap_median_ci(s, iterations=1000, seed=5)
        self.assertEqual(r1, mb.bootstrap_median_ci(s, iterations=1000, seed=5))
        self.assertEqual(r1["n"], 8, "None values are dropped")

    def test_constant_and_empty(self):
        r = mb.bootstrap_median_ci({"a": [4, 4, 4]}, iterations=200, seed=1)
        self.assertEqual((r["median"], r["ci"]), (4, (4, 4)))
        e = mb.bootstrap_median_ci({"a": [None], "b": []}, iterations=200, seed=1)
        self.assertEqual(e, {"median": None, "ci": None, "n": 0})

    def test_stratified_keeps_stratum_sizes(self):
        # Two well separated pages: a stratified resample always holds 3 values of each, so the
        # pooled median stays between the two groups.
        r = mb.bootstrap_median_ci({"p1": [1, 1, 1], "p2": [100, 100, 100]}, iterations=500, seed=2)
        self.assertEqual(r["ci"], (50.5, 50.5))


class Pages(unittest.TestCase):
    def test_defaults(self):
        pages = mb.parse_pages(None)
        self.assertEqual(len(pages), 8)
        self.assertEqual([p[0] for p in pages][:2], ["wikipedia", "guardian"])
        self.assertIn(("youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"), pages)

    def test_custom(self):
        pages = mb.parse_pages(["https://www.example.com/a?x=1", "news=https://news.example.org/",
                                "https://example.com/b", "https://en.wikipedia.org/wiki/Web_browser"])
        self.assertEqual(pages, [("example", "https://www.example.com/a?x=1"), ("news", "https://news.example.org/"),
                                 ("example2", "https://example.com/b"),
                                 ("wikipedia", "https://en.wikipedia.org/wiki/Web_browser")])

    def test_arms(self):
        self.assertEqual(mb.parse_arms("adbrake,none"), ["adbrake", "none"])
        self.assertEqual(mb.parse_arms(None), list(mb.ARMS))
        with self.assertRaises(ValueError):
            mb.parse_arms("adbrake,ublock")

    def test_tag(self):
        self.assertEqual(mb.results_tag(None, False), "memcpu")
        self.assertEqual(mb.results_tag("a b", True), "memcpu-a_b-smoke")


def _page_run(idx, page, arm, mem, cpu, load=1000.0, sw=None, heap=5.0, **kw):
    r = {"kind": "page", "idx": idx, "run": 0, "page": page, "arm": arm, "memMB": mem, "footprintMB": mem / 2,
         "cpuMs": cpu, "cpuMethod": "systeminfo", "loadMs": load, "timeout": load is None, "pageHeapMB": heap,
         "swHeapMB": sw, "swState": None if arm == "none" else ("running" if sw is not None else "not running"),
         "processes": 9, "closedTabs": []}
    r.update(kw)
    return r


def synthetic_runs():
    runs, idx = [], 0
    for page, base in (("wikipedia", 300.0), ("cnn", 600.0)):
        for i in range(4):
            for arm, extra in (("adbrake", 40.0), ("ubol", 30.0), ("none", 0.0)):
                idx += 1
                runs.append(_page_run(idx, page, arm, base + extra + i, 1000 + extra * 10 + i,
                                      sw=(4.0 + i if arm != "none" else None)))
    for i in range(3):
        for arm in mb.ARMS:
            idx += 1
            runs.append({"kind": "tabs", "idx": idx, "run": i, "page": mb.TABS_SCOPE, "arm": arm,
                         "tabsCpuMs": 5000 + i, "tabsMemMB": 1500.0 + i, "tabsFootprintMB": 900.0,
                         "tabsTimeouts": ["ebay"] if (i == 0 and arm == "none") else [], "cpuMethod": "systeminfo"})
    idx += 1
    runs.append({"kind": "page", "idx": idx, "run": 0, "page": "cnn", "arm": "ubol",
                 "failed": "CDPError: Target.createTarget timed out | x", "memMB": 99999.0})
    idx += 1
    runs.append(_page_run(idx, "cnn", "adbrake", 700.0, 3000, load=None, sw=None))
    return runs


ENV = {"date": "2026-12-08T10:00:00", "chrome": "Chrome/158.0", "mode": "headless", "arms": list(mb.ARMS),
       "runs": 4, "idleS": 10, "settleS": 5, "loadCapS": 45, "tabs": True, "tabsRuns": 3, "tabsWaitS": 15,
       "tabsIdleS": 60, "pages": [["wikipedia", "https://en.wikipedia.org/wiki/Web_browser"], ["cnn", "https://edition.cnn.com/"]],
       "tabPages": list(mb.TAB_LABELS), "adbrakeVersion": "2.0.7", "ubolVersion": "2026.1204.2038",
       "cpu": "Apple M2", "machine": "arm64", "ramGB": 8.0, "macos": "27.2.1"}


class Report(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = mb.build_report(ENV, synthetic_runs(), iterations=200, seed=1)

    def test_sections(self):
        t = self.text
        for key, title, unit, kind in mb.METRICS:
            self.assertIn("## " + title, t)
        self.assertIn("## Summary: pooled median differences", t)
        self.assertIn("## Failed runs and timeouts", t)
        self.assertIn("## Environment", t)
        self.assertIn("AdBrake - No extension", t)
        self.assertIn("uBOL - No extension", t)
        self.assertIn("AdBrake - uBOL", t)
        self.assertIn("uBOL 2026.1204.2038", t)

    def test_rows(self):
        t = self.text
        self.assertIn("| wikipedia | ", t)
        self.assertIn("| cnn | ", t)
        self.assertIn("| **pooled** | ", t)
        self.assertIn("| 5 tabs | ", t)
        # Per arm: median [lo, hi] | n. wikipedia memMB for AdBrake: 340..343 -> median 341.5, n 4.
        self.assertIn("| wikipedia | 341.5 [", t)
        # cnn AdBrake memMB: 4 normal runs plus the timed-out one (kept for memory) -> n 5.
        cnn_mem = [ln for ln in t.splitlines() if ln.startswith("| cnn | ")][0]
        self.assertIn("| 5 | ", cnn_mem)
        self.assertNotIn("99999", t, "failed runs are left out of the numbers")

    def test_differences(self):
        # AdBrake - none on wikipedia memMB: 341.5 - 301.5 = 40.0; uBOL - none 30.0; AdBrake - uBOL 10.0.
        mem = self.text.split("## Total Chrome memory at the end (RSS, MB)")[1].split("## ")[0]
        row = [ln for ln in mem.splitlines() if ln.startswith("| wikipedia | 40.0 [")]
        self.assertEqual(len(row), 1, mem)
        self.assertRegex(row[0], r"^\| wikipedia \| 40\.0 \[[\d.]+, [\d.]+\] \| 30\.0 \[[\d.]+, [\d.]+\] \| 10\.0 \[")
        # Constant offsets give a zero-width interval.
        load = self.text.split("## Load time (loadEventEnd, ms)")[1].split("## ")[0]
        self.assertIn("| wikipedia | 0 [0, 0] | 0 [0, 0] | 0 [0, 0] |", load)
        # No extension has no worker heap, so the differences against it are empty.
        sw = self.text.split("## Extension service worker JS heap used (MB)")[1].split("## ")[0]
        self.assertIn("| **pooled** | - | - | ", sw)

    def test_none_values_and_sw(self):
        t = self.text
        sw = t.split("## Extension service worker JS heap used (MB)")[1].split("## ")[0]
        # No extension has no worker: median "-" and n 0.
        self.assertIn("| - | 0 |", sw)
        # Load time: the timed-out run (loadMs None) is not counted.
        load = t.split("## Load time (loadEventEnd, ms)")[1].split("## ")[0]
        cnn = [ln for ln in load.splitlines() if ln.startswith("| cnn | ")][0]
        self.assertTrue(cnn.startswith("| cnn | 1000 [1000, 1000] | 4 |"), cnn)
        self.assertIn("Service worker not running at the end of the run (no heap read): 1 of", t)

    def test_failed_and_timeouts_listed(self):
        t = self.text.split("## Failed runs and timeouts")[1]
        self.assertIn("failed: CDPError: Target.createTarget timed out / x", t)
        self.assertIn("load timeout (45 s)", t)
        self.assertIn("tabs not loaded: ebay", t)

    def test_empty_runs(self):
        text = mb.build_report(ENV, [], iterations=10, seed=1)
        self.assertIn("## Failed runs and timeouts", text)
        self.assertIn("None.", text)

    def test_subset_of_arms(self):
        env = dict(ENV, arms=["adbrake", "none"])
        runs = [r for r in synthetic_runs() if r["arm"] in env["arms"]]
        text = mb.build_report(env, runs, iterations=50, seed=1)
        self.assertIn("AdBrake - No extension", text)
        self.assertNotIn("uBOL - No extension", text)
        self.assertNotIn("uBOL median", text)


class Files(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="memcpu-test-")

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_csv_columns(self):
        runs = synthetic_runs()
        mb.save(self.dir, ENV, runs)
        with open(os.path.join(self.dir, "runs.csv"), encoding="utf-8") as f:
            rows = list(csv.DictReader(f))
        self.assertEqual(list(rows[0].keys()), mb.CSV_FIELDS)
        for col in ("kind", "page", "arm", "loadMs", "cpuMs", "cpuMethod", "memMB", "footprintMB", "swHeapMB",
                    "pageHeapMB", "tabsCpuMs", "tabsMemMB", "processes", "memBeforeMB", "failed"):
            self.assertIn(col, mb.CSV_FIELDS)
        self.assertEqual(len(rows), len(runs))
        tabs = [r for r in rows if r["kind"] == "tabs" and r["tabsTimeouts"]]
        self.assertEqual(tabs[0]["tabsTimeouts"], "ebay")

    def test_report_only_round_trip(self):
        mb.save(self.dir, ENV, synthetic_runs())
        self.assertEqual(mb.main(["--report-only", self.dir, "--bootstrap", "50"]), 0)
        with open(os.path.join(self.dir, "report.md"), encoding="utf-8") as f:
            text = f.read()
        self.assertIn("## Total Chrome memory at the end (RSS, MB)", text)
        self.assertIn("| **pooled** | ", text)


if __name__ == "__main__":
    res = unittest.main(exit=False, verbosity=1).result
    ok = res.wasSuccessful()
    print("RESULT OK %d passed" % res.testsRun if ok else "RESULT FAIL")
    sys.exit(0 if ok else 1)
