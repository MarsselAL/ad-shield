#!/usr/bin/env python3
"""How much memory and CPU does AdBrake cost, next to uBlock Origin Lite and next to no extension?
Real pages, many runs per arm, interleaved, with medians and bootstrap 95% intervals.

Usage:
    python3 -I tools/memcpu_bench.py --ubol ~/AdBrake-bench/ubol-2026.1204.2038/ext   # 10 runs, 8 pages
    python3 -I tools/memcpu_bench.py --ubol DIR --smoke              # 1 run per arm per page, short tabs test
    python3 -I tools/memcpu_bench.py --arms adbrake,none             # no uBOL needed
    python3 -I tools/memcpu_bench.py --ubol DIR --page https://example.com/ --page news=https://...
    python3 -I tools/memcpu_bench.py --ubol DIR --mode headed --no-tabs
    python3 -I tools/memcpu_bench.py --report-only results/<timestamp>-memcpu   # redo report.md

Arms:
  adbrake  this checkout's run-time files (the files of the store zip, tools/package.py: manifest.json,
           build/, src/, rules/, vendor/, icons/, LICENSE, NOTICE.md; no _metadata/), copied once into a
           temporary folder that is removed at the end. --adbrake DIR uses an unpacked folder instead.
           build/ is used as it is (not rebuilt).
  ubol     uBlock Origin Lite, unpacked folder given with --ubol, in its default mode (no extra host
           permission granted, settings untouched). Its first-run tab is closed.
  none     no extension.
  --arms picks a subset (comma separated).

Each run is one fresh Chrome (tools/live_test.PipeCDP: fresh temporary profile, quiet flags, muted
autoplay, headless=new unless --mode headed) with the arm's extension loaded by
Extensions.loadUnpacked. After the extension's service worker is up, every other tab (a first-run
page, the start tab) is closed and the browser is left alone for --settle seconds (default 5) so
the install of the rulesets is not counted. Then the memory before navigation is recorded, the page
is opened, the run waits for the load event (cap --load-cap, default 45 s; a run that does not load
is a timeout and is still measured), then --idle seconds (default 10). No forced garbage collection.
Order: for run index i and page p, the three arms run in an order rotated by i + p, so drift in the
network or the machine hits every arm alike.

Measured per page run:
  loadMs      loadEventEnd of the page's navigation timing entry; null on timeout
  cpuMs       CPU time (user + system) of Chrome's whole process tree from just before the navigation
              to the end of the idle time. From CDP SystemInfo.getProcessInfo (cpuTime per process),
              sampled about every 2 s: the delta per process id, a process that appears in the window
              counts from 0, one that ends counts up to its last sample (cpuMethod "systeminfo").
              If SystemInfo is unavailable, the same from `ps -o time=` over the tree (cpuMethod "ps").
              cpuMsPs is the ps figure, kept as a cross-check.
  memMB       total memory of Chrome at the end: RSS summed over the process tree (ps), as
              live_test.chrome_usage. RSS counts shared pages once per process, so it overstates
              the absolute total; differences between arms are what matter.
  footprintMB macOS physical footprint summed over the tree (`footprint --noCategories -j`, about
              0.3 s; the figure Activity Monitor shows as Memory). Null if the tool fails.
  swHeapMB    used JS heap of the extension's service worker (Runtime.getHeapUsage on the worker
              target, attached only for this read). Null for `none`, and null with swState
              "not running" if the worker had stopped (MV3 workers stop after ~30 s idle).
  pageHeapMB  used JS heap of the page's main frame (Runtime.getHeapUsage).
  memBeforeMB, footprintBeforeMB, processes (count of the tree at the end).

Five-tab idle test (--tabs-runs, default 10 per arm, same rotation by run index; --no-tabs skips):
fresh Chrome + extension, settle as above, then wikipedia, guardian, allrecipes, youtube and target
are opened one after another in their own tabs, each waited for (cap --load-cap); then 15 s
(--tabs-wait), then the CPU time of the tree over --tabs-idle seconds (default 60) -> tabsCpuMs,
and the memory at the end -> tabsMemMB, tabsFootprintMB, tabsSwHeapMB.

Consent banners are not clicked (the same for every arm). A run whose harness failed (Chrome or CDP
error, extension worker not found) is listed as failed and left out of the numbers.

--smoke: 1 run per arm per page and 1 tabs run per arm with 20 s tabs idle; results folder ends in
-smoke.

Output: results/<timestamp>-memcpu[-tag]/ with runs.json (environment + every run), runs.csv and
report.md: per metric one table (a row per page and a pooled row; per arm the median, its
percentile bootstrap 95% interval and n), the median differences AdBrake - none, uBOL - none and
AdBrake - uBOL (pooled: resampled within each page, tools/startup_bench.bootstrap_median_diff),
and the failed runs and timeouts. results/ is not committed. This sends real traffic to the pages.
"""
import argparse
import csv
import datetime
import json
import os
import platform
import random
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import live_test as lt  # noqa: E402
import package  # noqa: E402
import startup_bench as sb  # noqa: E402

ARMS = ("adbrake", "ubol", "none")
ARM_LABEL = {"adbrake": "AdBrake", "ubol": "uBOL", "none": "No extension"}
COMPARISONS = (("adbrake", "none"), ("ubol", "none"), ("adbrake", "ubol"))

DEFAULT_PAGES = [
    ("wikipedia", "https://en.wikipedia.org/wiki/Web_browser"),
    ("guardian", "https://www.theguardian.com/international"),
    ("cnn", "https://edition.cnn.com/"),
    ("dailymail", "https://www.dailymail.co.uk/home/index.html"),
    ("allrecipes", "https://www.allrecipes.com/recipe/10813/best-chocolate-chip-cookies/"),
    ("weather", "https://weather.com/"),
    ("target", "https://www.target.com/"),
    ("youtube", "https://www.youtube.com/watch?v=" + sb.DEFAULT_VIDEOS[0]),
]
TAB_LABELS = ("wikipedia", "guardian", "allrecipes", "youtube", "target")
TABS_SCOPE = "5 tabs"

SAMPLE_EVERY = 2.0  # seconds between CPU samples
MB = 1024.0 * 1024.0

# (key, title, unit, kind) -- kind "page": a row per page; "tabs": the five-tab test.
METRICS = [
    ("memMB", "Total Chrome memory at the end (RSS, MB)", "MB", "page"),
    ("footprintMB", "Total Chrome memory at the end (physical footprint, MB)", "MB", "page"),
    ("cpuMs", "CPU time, navigation to end of idle (ms)", "ms", "page"),
    ("loadMs", "Load time (loadEventEnd, ms)", "ms", "page"),
    ("pageHeapMB", "Page JS heap used (MB)", "MB", "page"),
    ("swHeapMB", "Extension service worker JS heap used (MB)", "MB", "page"),
    ("tabsCpuMs", "Five tabs idle: CPU time over the idle window (ms)", "ms", "tabs"),
    ("tabsMemMB", "Five tabs idle: total memory at the end (RSS, MB)", "MB", "tabs"),
    ("tabsFootprintMB", "Five tabs idle: total memory at the end (physical footprint, MB)", "MB", "tabs"),
]

CSV_FIELDS = ["kind", "idx", "run", "page", "arm", "started", "loadMs", "timeout", "cpuMs", "cpuMethod", "cpuMsPs",
              "memMB", "footprintMB", "memBeforeMB", "footprintBeforeMB", "processes", "swHeapMB", "swState",
              "pageHeapMB", "tabsCpuMs", "tabsMemMB", "tabsFootprintMB", "tabsSwHeapMB", "tabsTimeouts",
              "closedTabs", "failed", "chrome"]

# --------------------------------------------------------------------------- pure helpers


def arm_order(arms, run_idx, page_idx=0):
    """The arms for one (run, page) slot, rotated by run_idx + page_idx."""
    arms = list(arms)
    if not arms:
        return []
    k = (run_idx + page_idx) % len(arms)
    return arms[k:] + arms[:k]


def parse_ps_time(s):
    """`ps -o time=` text ("0:01.31", "12:03.50", "1:02:03.5", "2-01:02:03") -> seconds."""
    s = s.strip()
    days = 0
    if "-" in s:
        d, s = s.split("-", 1)
        days = int(d)
    secs = 0.0
    for part in s.split(":"):
        secs = secs * 60 + float(part)
    return days * 86400 + secs


def ps_tree(ps_text, root_pid):
    """Text of `ps -A -o pid=,ppid=,rss=,time=` -> the tree under root_pid (root included):
    {"pids": [...], "rssMB": total RSS, "processes": n, "cpuS": {pid: seconds}}."""
    rows, children = {}, {}
    for line in ps_text.splitlines():
        parts = line.split()
        if len(parts) != 4:
            continue
        try:
            pid, ppid, rss = int(parts[0]), int(parts[1]), int(parts[2])
            cpu = parse_ps_time(parts[3])
        except ValueError:
            continue
        rows[pid] = (rss, cpu)
        children.setdefault(ppid, []).append(pid)
    stack, seen = [root_pid], []
    while stack:
        p = stack.pop()
        if p in seen or p not in rows:
            continue
        seen.append(p)
        stack.extend(children.get(p, []))
    return {"pids": sorted(seen), "rssMB": round(sum(rows[p][0] for p in seen) / 1024.0, 1),
            "processes": len(seen), "cpuS": {p: rows[p][1] for p in seen}}


def processinfo_snapshot(result):
    """SystemInfo.getProcessInfo result -> {pid: cpu seconds}."""
    return {int(p["id"]): float(p.get("cpuTime") or 0.0) for p in (result or {}).get("processInfo", [])}


def cpu_delta(snapshots):
    """CPU seconds used between the first and the last of `snapshots` ([{pid: cumulative cpu s}, ...]).

    Per process: the sum of its increases from one sample to the next. A process that is not in the
    first snapshot counts from 0; one that disappears counts up to its last sample; a value that
    goes down (a reused pid) is a new process counted from 0."""
    if not snapshots:
        return None
    last = dict(snapshots[0])
    total = 0.0
    for snap in snapshots[1:]:
        for pid, v in snap.items():
            prev = last.get(pid)
            if prev is None:
                total += v
            elif v >= prev:
                total += v - prev
            else:
                total += v
            last[pid] = v
    return total


def footprint_total_mb(data):
    """footprint -j JSON -> summed phys_footprint of its processes, MB (None if none)."""
    procs = (data or {}).get("processes") or []
    vals = []
    for p in procs:
        v = (p.get("auxiliary") or {}).get("phys_footprint", p.get("footprint"))
        if isinstance(v, (int, float)):
            vals.append(v)
    if not vals:
        return None
    unit = (data or {}).get("bytes per unit") or 1
    return round(sum(vals) * unit / MB, 1)


def bootstrap_median_ci(strata, iterations=10000, seed=1):
    """Median of the pooled values with a percentile bootstrap 95% interval.

    strata: {stratum (page): [values]}; None values are dropped. Each resample draws with
    replacement inside every stratum, keeping its size. Returns {"median", "ci": (lo, hi) or None,
    "n"}; median None when there is no value."""
    s = {k: [x for x in v if x is not None] for k, v in strata.items()}
    s = {k: v for k, v in s.items() if v}
    pooled = [x for k in sorted(s) for x in s[k]]
    if not pooled:
        return {"median": None, "ci": None, "n": 0}
    rng = random.Random(seed)
    meds = []
    for _ in range(iterations):
        out = []
        for k in sorted(s):
            xs = s[k]
            out.extend(xs[rng.randrange(len(xs))] for _ in xs)
        meds.append(sb.median(out))
    return {"median": sb.median(pooled), "ci": (sb.percentile(meds, 2.5), sb.percentile(meds, 97.5)), "n": len(pooled)}


def page_label(url, taken=()):
    """Short label for a URL: the default page's label, else the host's first part."""
    for label, u in DEFAULT_PAGES:
        if u == url:
            return label
    host = urlparse(url).hostname or url
    if host.startswith("www."):
        host = host[4:]
    label = host.split(".")[0] or host
    base, n = label, 2
    while label in taken:
        label = "%s%d" % (base, n)
        n += 1
    return label


def parse_pages(values):
    """--page values ("URL" or "label=URL") -> [(label, url)]; default list when empty."""
    if not values:
        return list(DEFAULT_PAGES)
    out = []
    for v in values:
        if "=" in v.split("://", 1)[0]:
            label, url = v.split("=", 1)
        else:
            url = v
            label = page_label(url, {lbl for lbl, _ in out})
        out.append((label, url))
    return out


def parse_arms(value):
    arms = [a.strip() for a in (value or ",".join(ARMS)).split(",") if a.strip()]
    bad = [a for a in arms if a not in ARMS]
    if bad or not arms:
        raise ValueError("--arms: unknown arm(s) %s; choose from %s" % (", ".join(bad) or "(none)", ", ".join(ARMS)))
    return list(dict.fromkeys(arms))


def results_tag(tag, smoke):
    t = "memcpu"
    if tag:
        t += "-" + "".join(c if c.isalnum() or c in "_.-" else "_" for c in tag)
    return t + ("-smoke" if smoke else "")


# --------------------------------------------------------------------------- report


def _ok(runs):
    return [r for r in runs if not r.get("failed")]


def _values_by_page(runs, arm, key, kind):
    out = {}
    for r in _ok(runs):
        if r.get("arm") == arm and r.get("kind") == kind:
            out.setdefault(r["page"], []).append(r.get(key))
    return out


def _fmt(x, unit):
    if x is None:
        return "-"
    return ("%.0f" if unit == "ms" else "%.1f") % x


def _fmt_ci(med, ci, unit):
    if med is None:
        return "-"
    if ci is None:
        return _fmt(med, unit)
    return "%s [%s, %s]" % (_fmt(med, unit), _fmt(ci[0], unit), _fmt(ci[1], unit))


def _scopes(runs, kind, pages):
    if kind == "tabs":
        return [TABS_SCOPE] if any(r.get("kind") == "tabs" for r in runs) else []
    seen = list(dict.fromkeys(r["page"] for r in runs if r.get("kind") == "page"))
    order = [p for p in pages if p in seen] + [p for p in seen if p not in pages]
    return order


def metric_table(runs, key, unit, kind, arms, pages, iterations, seed):
    """Markdown lines: one row per page (and a pooled row), per arm "median [95% CI]" and n."""
    head = "| Page | " + " | ".join("%s median [95%% CI] | n" % ARM_LABEL[a] for a in arms) + " |"
    lines = [head, "|---|" + "---|---|" * len(arms)]
    scopes = _scopes(runs, kind, pages)
    rows = scopes + (["pooled"] if kind == "page" and len(scopes) > 1 else [])
    for scope in rows:
        cells = []
        for a in arms:
            byp = _values_by_page(runs, a, key, kind)
            sel = byp if scope == "pooled" else {scope: byp.get(scope, [])}
            r = bootstrap_median_ci(sel, iterations, seed)
            cells.append("%s | %d" % (_fmt_ci(r["median"], r["ci"], unit), r["n"]))
        lines.append("| %s | %s |" % ("**pooled**" if scope == "pooled" else scope, " | ".join(cells)))
    return lines


def _clean(d):
    return {k: [x for x in v if x is not None] for k, v in d.items()}


def comparisons_for(arms):
    return [(a, b) for a, b in COMPARISONS if a in arms and b in arms]


def diff_cell(runs, key, kind, a, b, scope, iterations, seed):
    da, db = _clean(_values_by_page(runs, a, key, kind)), _clean(_values_by_page(runs, b, key, kind))
    if scope != "pooled":
        da, db = {scope: da.get(scope, [])}, {scope: db.get(scope, [])}
    else:  # pool only pages both arms have, so the strata match
        common = set(k for k, v in da.items() if v) & set(k for k, v in db.items() if v)
        da, db = {k: da[k] for k in common}, {k: db[k] for k in common}
    return sb.bootstrap_median_diff(da, db, iterations, seed)


def diff_table(runs, key, unit, kind, arms, pages, iterations, seed):
    comps = comparisons_for(arms)
    if not comps:
        return []
    lines = ["| Page | " + " | ".join("%s - %s [95%% CI]" % (ARM_LABEL[a], ARM_LABEL[b]) for a, b in comps) + " |",
             "|---|" + "---|" * len(comps)]
    scopes = _scopes(runs, kind, pages)
    rows = (["pooled"] if kind == "page" and len(scopes) > 1 else []) + scopes
    for scope in rows:
        cells = []
        for a, b in comps:
            d = diff_cell(runs, key, kind, a, b, scope, iterations, seed)
            cells.append(_fmt_ci(d["diff"], d["ci"], unit) if d["diff"] is not None else "-")
        lines.append("| %s | %s |" % ("**pooled**" if scope == "pooled" else scope, " | ".join(cells)))
    return lines


def build_report(env, runs, iterations=10000, seed=1):
    """report.md text from the environment and the runs."""
    arms = [a for a in env.get("arms") or ARMS if a in ARMS]
    pages = [p[0] if isinstance(p, (list, tuple)) else p for p in env.get("pages") or []]
    failed = [r for r in runs if r.get("failed")]
    timeouts = [r for r in _ok(runs) if r.get("timeout") or r.get("tabsTimeouts")]
    lines = ["# Memory and CPU: AdBrake, uBlock Origin Lite and no extension", "",
             "%s Chrome %s, %s; %s run(s) per arm per page, %s s idle after load; five-tab test: %s run(s) per arm, "
             "%s s idle window. Every run is a fresh Chrome profile; arms rotated per run and page. "
             "Values: median [percentile bootstrap 95%% interval, %d resamples, seed %d; the pooled row is "
             "resampled within each page], n = runs with a value. Failed runs are left out; timed-out page "
             "loads are kept for memory and CPU (loadMs is empty for them)." % (
                 "Headless" if env.get("mode") != "headed" else "Visible", env.get("chrome", "?"), env.get("date", "?"),
                 env.get("runs"), env.get("idleS"), env.get("tabsRuns") if env.get("tabs") else "skipped",
                 env.get("tabsIdleS"), iterations, seed), ""]
    comps = comparisons_for(arms)
    if comps:
        lines += ["## Summary: pooled median differences", "",
                  "| Metric | " + " | ".join("%s - %s" % (ARM_LABEL[a], ARM_LABEL[b]) for a, b in comps) + " |",
                  "|---|" + "---|" * len(comps)]
        for key, title, unit, kind in METRICS:
            scopes = _scopes(runs, kind, pages)
            if not scopes:
                continue
            scope = "pooled" if kind == "page" and len(scopes) > 1 else scopes[0]
            cells = []
            for a, b in comps:
                d = diff_cell(runs, key, kind, a, b, scope, iterations, seed)
                cells.append(_fmt_ci(d["diff"], d["ci"], unit) if d["diff"] is not None else "-")
            lines.append("| %s | %s |" % (title, " | ".join(cells)))
        lines += ["", "A positive difference means the first arm used more (or took longer). An interval that "
                  "does not include 0 is a difference this run can tell apart from noise.", ""]
    for key, title, unit, kind in METRICS:
        if not _scopes(runs, kind, pages):
            continue
        lines += ["## %s" % title, ""]
        lines += metric_table(runs, key, unit, kind, arms, pages, iterations, seed)
        d = diff_table(runs, key, unit, kind, arms, pages, iterations, seed)
        if d:
            lines += ["", "Differences (median, 95% CI):", ""] + d
        lines.append("")
    sw = [r for r in _ok(runs) if r.get("kind") == "page" and r.get("arm") != "none"]
    asleep = [r for r in sw if r.get("swState") not in (None, "running")]
    if sw:
        lines += ["Service worker not running at the end of the run (no heap read): %d of %d extension page runs%s." % (
            len(asleep), len(sw), (" (" + ", ".join("%s %s #%s" % (ARM_LABEL.get(r["arm"], r["arm"]), r["page"], r["idx"])
                                         for r in asleep[:20]) + ")") if asleep else ""), ""]
    methods = sorted(set(r.get("cpuMethod") for r in _ok(runs) if r.get("cpuMethod")))
    lines += ["CPU method: %s." % (", ".join(methods) or "-"), ""]
    lines += ["## Failed runs and timeouts", ""]
    if not failed and not timeouts:
        lines += ["None.", ""]
    else:
        lines += ["| Run | Kind | Page | Arm | What |", "|---|---|---|---|---|"]
        for r in timeouts:
            what = ("load timeout (%s s)" % env.get("loadCapS")) if r.get("timeout") else \
                "tabs not loaded: " + ", ".join(r.get("tabsTimeouts") or [])
            lines.append("| %s | %s | %s | %s | %s |" % (r.get("idx"), r.get("kind"), r.get("page"),
                                                        ARM_LABEL.get(r.get("arm"), r.get("arm")), what))
        for r in failed:
            lines.append("| %s | %s | %s | %s | failed: %s |" % (r.get("idx"), r.get("kind"), r.get("page"),
                                                                ARM_LABEL.get(r.get("arm"), r.get("arm")),
                                                                str(r.get("failed")).replace("|", "/")[:200]))
        lines.append("")
    lines += ["## Environment", "",
              "- Date: %s%s" % (env.get("date"), (" to " + env["finished"]) if env.get("finished") else ""),
              "- Machine: %s, %s, %s GB RAM, macOS %s" % (env.get("cpu"), env.get("machine"), env.get("ramGB"), env.get("macos")),
              "- Chrome: %s, %s" % (env.get("chrome"), env.get("mode")),
              "- AdBrake %s (%s), commit %s%s" % (env.get("adbrakeVersion"), env.get("adbrakeSource"), env.get("commit"),
                                                 " (uncommitted changes)" if env.get("dirty") else ""),
              "- uBOL %s (%s), default mode" % (env.get("ubolVersion"), env.get("ubolPath")),
              "- Arms: %s; settle %s s after the extension's worker started; load cap %s s; idle %s s" % (
                  ", ".join(ARM_LABEL[a] for a in arms), env.get("settleS"), env.get("loadCapS"), env.get("idleS")),
              "- Pages: %s" % ", ".join("%s (%s)" % (p[0], p[1]) for p in env.get("pages") or [] if isinstance(p, (list, tuple))),
              "- Five-tab test: %s; wait %s s after the last load, then %s s measured" % (
                  ", ".join(env.get("tabPages") or []) if env.get("tabs") else "skipped", env.get("tabsWaitS"), env.get("tabsIdleS")),
              "- Memory: RSS summed over Chrome's process tree (shared pages counted per process, so the "
              "absolute total is too high; compare arms). Physical footprint from macOS `footprint`. No forced GC.",
              "- Network: the machine's normal connection, not controlled; consent banners not answered.", ""]
    return "\n".join(lines)


def write_report(outdir, env, runs, iterations=10000, seed=1):
    text = build_report(env, runs, iterations, seed)
    with open(os.path.join(outdir, "report.md"), "w", encoding="utf-8") as f:
        f.write(text)
    return text


def write_csv(outdir, runs):
    with open(os.path.join(outdir, "runs.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=CSV_FIELDS, extrasaction="ignore")
        w.writeheader()
        for r in runs:
            row = dict(r)
            for k in ("tabsTimeouts", "closedTabs"):
                if isinstance(row.get(k), list):
                    row[k] = ";".join(row[k])
            w.writerow(row)


def save(outdir, env, runs):
    with open(os.path.join(outdir, "runs.json"), "w", encoding="utf-8") as f:
        json.dump({"environment": env, "runs": runs}, f, indent=1)
    write_csv(outdir, runs)


# --------------------------------------------------------------------------- browser side

LOAD_JS = """(() => {
  if (location.href === 'about:blank') return null;
  const n = performance.getEntriesByType('navigation')[0];
  return n && n.loadEventEnd > 0 ? n.loadEventEnd : null;
})()"""


class HarnessError(Exception):
    pass


def ps_text():
    return subprocess.run(["ps", "-A", "-o", "pid=,ppid=,rss=,time="], capture_output=True, text=True, timeout=10).stdout


def footprint_mb(pids, scratch):
    """Summed physical footprint (MB) of `pids` via macOS footprint; None if it fails."""
    if not pids or not shutil.which("footprint"):
        return None
    path = os.path.join(scratch, "footprint.json")
    cmd = ["footprint", "--noCategories", "-f", "bytes", "-j", path]
    for p in pids:
        cmd += ["-p", str(p)]
    try:
        subprocess.run(cmd, capture_output=True, text=True, timeout=10)
        with open(path, encoding="utf-8") as f:
            return footprint_total_mb(json.load(f))
    except Exception:  # noqa: BLE001
        return None
    finally:
        try:
            os.remove(path)
        except OSError:
            pass


class CpuSampler:
    """CPU snapshots of the Chrome tree: SystemInfo.getProcessInfo when it works, ps always."""

    def __init__(self, cdp):
        self.cdp, self.root = cdp, cdp.proc.pid
        self.si, self.ps = [], []
        self.si_ok = True
        self.last = 0.0

    def sample(self):
        self.last = time.time()
        if self.si_ok:
            try:
                self.si.append(processinfo_snapshot(self.cdp.send("SystemInfo.getProcessInfo", timeout=10)))
            except lt.CDPError:
                if not self.si:
                    self.si_ok = False
        try:
            self.ps.append(ps_tree(ps_text(), self.root)["cpuS"])
        except Exception:  # noqa: BLE001
            pass

    def maybe(self):
        self.cdp.drain(0)  # drop page events so they do not pile up
        if time.time() - self.last >= SAMPLE_EVERY:
            self.sample()

    def wait(self, seconds):
        end = time.time() + seconds
        while time.time() < end:
            time.sleep(min(0.5, max(0.0, end - time.time())))
            self.maybe()

    def result(self):
        ps_ms = cpu_delta(self.ps) * 1000.0 if len(self.ps) >= 2 else None
        if self.si_ok and len(self.si) >= 2:
            return round(cpu_delta(self.si) * 1000.0), "systeminfo", (round(ps_ms) if ps_ms is not None else None)
        return (round(ps_ms) if ps_ms is not None else None), "ps", (round(ps_ms) if ps_ms is not None else None)


def close_extra_pages(cdp, keep):
    """Close every page target not in `keep`; returns the closed pages' origins."""
    closed = []
    for t in cdp.send("Target.getTargets").get("targetInfos", []):
        if t.get("type") == "page" and t.get("targetId") not in keep:
            try:
                cdp.send("Target.closeTarget", {"targetId": t["targetId"]}, timeout=10)
                u = urlparse(t.get("url", ""))
                closed.append("%s://%s%s" % (u.scheme, u.netloc, u.path) if u.netloc else t.get("url", "")[:80])
            except lt.CDPError:
                pass
    return closed


def wait_load(cdp, sid, cap_s, sampler):
    """Poll the page until its load event ended or cap_s passed. Returns loadEventEnd ms or None."""
    t0 = time.time()
    while time.time() - t0 < cap_s:
        time.sleep(0.5)
        if sampler:
            sampler.maybe()
        else:
            cdp.drain(0)
        try:
            v = cdp.evaluate(sid, LOAD_JS, timeout=5)
        except lt.CDPError:
            continue
        if v:
            return round(v, 1)
    return None


def heap_mb(cdp, sid):
    try:
        return round(cdp.send("Runtime.getHeapUsage", session=sid, timeout=10)["usedSize"] / MB, 2)
    except (lt.CDPError, KeyError):
        return None


def sw_heap(cdp, ext_id):
    """(MB or None, state) of the extension's service worker; attached only for this read."""
    sw = lt.find_sw_target(cdp, ext_id, timeout=1)
    if not sw:
        return None, "not running"
    try:
        s = lt.attach(cdp, sw["targetId"])
    except lt.CDPError:
        return None, "not running"
    try:
        v = heap_mb(cdp, s)
        return v, "running" if v is not None else "no heap"
    finally:
        try:
            cdp.send("Target.detachFromTarget", {"sessionId": s}, timeout=5)
        except lt.CDPError:
            pass


def new_tab(cdp, ua):
    tid, sid = lt.open_page(cdp, "about:blank")
    cdp.send("Emulation.setUserAgentOverride", {"userAgent": ua, "acceptLanguage": "en-US,en"}, session=sid)
    return tid, sid


def start_browser(args, arm, rec):
    """Fresh Chrome with the arm's extension, extra tabs closed, settled. Returns (cdp, ua, ext_id, tid, sid)."""
    cdp = lt.PipeCDP(lt.LIVE_FLAGS, headless=args.mode != "headed")
    rec["_cdp"] = cdp
    ver = cdp.send("Browser.getVersion")
    rec["chrome"] = ver.get("product")
    ua = ver.get("userAgent", "").replace("HeadlessChrome", "Chrome")
    tid, sid = new_tab(cdp, ua)
    ext_id = None
    path = args.ext_paths.get(arm)
    if path:
        ext_id = lt.load_extension(cdp, path)
        if not lt.find_sw_target(cdp, ext_id, timeout=20):
            raise HarnessError("the extension's service worker did not start within 20 s")
    time.sleep(1)
    closed = close_extra_pages(cdp, {tid})
    time.sleep(args.settle)
    closed += close_extra_pages(cdp, {tid})
    rec["closedTabs"] = closed
    return cdp, ua, ext_id, tid, sid


def memory(cdp, scratch):
    tree = ps_tree(ps_text(), cdp.proc.pid)
    return tree["rssMB"], footprint_mb(tree["pids"], scratch), tree["processes"]


def page_run(rec, arm, url, args, scratch):
    cdp = None
    try:
        cdp, ua, ext_id, tid, sid = start_browser(args, arm, rec)
        rec["memBeforeMB"], rec["footprintBeforeMB"], _ = memory(cdp, scratch)
        sampler = CpuSampler(cdp)
        sampler.sample()
        cdp.send("Page.navigate", {"url": url}, session=sid)
        rec["loadMs"] = wait_load(cdp, sid, args.load_cap, sampler)
        rec["timeout"] = rec["loadMs"] is None
        sampler.wait(args.idle)
        sampler.sample()
        rec["cpuMs"], rec["cpuMethod"], rec["cpuMsPs"] = sampler.result()
        rec["memMB"], rec["footprintMB"], rec["processes"] = memory(cdp, scratch)
        rec["pageHeapMB"] = heap_mb(cdp, sid)
        if ext_id:
            rec["swHeapMB"], rec["swState"] = sw_heap(cdp, ext_id)
        else:
            rec["swHeapMB"], rec["swState"] = None, None
    except Exception as e:  # noqa: BLE001 -- one broken run must not end the benchmark
        rec["failed"] = "%s: %s" % (type(e).__name__, str(e)[:300])
        if cdp is not None:
            rec["chromeStderr"] = cdp.stderr_tail[-5:]
    finally:
        rec.pop("_cdp", None)
        if cdp is not None:
            cdp.close()
    return rec


def tabs_run(rec, arm, tab_pages, args, scratch):
    cdp = None
    try:
        cdp, ua, ext_id, tid, sid = start_browser(args, arm, rec)
        rec["memBeforeMB"], rec["footprintBeforeMB"], _ = memory(cdp, scratch)
        not_loaded, loads = [], {}
        for i, (label, url) in enumerate(tab_pages):
            if i > 0:
                tid, sid = new_tab(cdp, ua)
            cdp.send("Page.navigate", {"url": url}, session=sid)
            loads[label] = wait_load(cdp, sid, args.load_cap, None)
            if loads[label] is None:
                not_loaded.append(label)
        rec["tabsLoadMs"], rec["tabsTimeouts"] = loads, not_loaded
        end = time.time() + args.tabs_wait
        while time.time() < end:
            time.sleep(0.5)
            cdp.drain(0)
        sampler = CpuSampler(cdp)
        sampler.sample()
        sampler.wait(args.tabs_idle)
        sampler.sample()
        rec["tabsCpuMs"], rec["cpuMethod"], rec["cpuMsPs"] = sampler.result()
        rec["tabsMemMB"], rec["tabsFootprintMB"], rec["processes"] = memory(cdp, scratch)
        if ext_id:
            rec["tabsSwHeapMB"], rec["swState"] = sw_heap(cdp, ext_id)
    except Exception as e:  # noqa: BLE001
        rec["failed"] = "%s: %s" % (type(e).__name__, str(e)[:300])
        if cdp is not None:
            rec["chromeStderr"] = cdp.stderr_tail[-5:]
    finally:
        rec.pop("_cdp", None)
        if cdp is not None:
            cdp.close()
    return rec


def export_adbrake(dest):
    """Copy this checkout's run-time files (the store zip's file list) into dest."""
    for path, name in package.store_files_to_zip(lt.ROOT):
        out = os.path.join(dest, *name.split("/"))
        os.makedirs(os.path.dirname(out), exist_ok=True)
        shutil.copyfile(path, out)
    return dest


def manifest_version(path):
    try:
        with open(os.path.join(path, "manifest.json"), encoding="utf-8") as f:
            return json.load(f).get("version")
    except (OSError, ValueError):
        return None


def chrome_version(args):
    cdp = lt.PipeCDP(lt.LIVE_FLAGS, headless=args.mode != "headed")
    try:
        return cdp.send("Browser.getVersion").get("product")
    finally:
        cdp.close()


def _cmd(*a):
    try:
        return subprocess.check_output(list(a), text=True, stderr=subprocess.DEVNULL, timeout=10).strip()
    except Exception:  # noqa: BLE001
        return None


def environment(args, pages, tab_pages):
    mem = _cmd("sysctl", "-n", "hw.memsize")
    return {
        "date": datetime.datetime.now().isoformat(timespec="seconds"),
        "platform": platform.platform(), "machine": platform.machine(),
        "cpu": _cmd("sysctl", "-n", "machdep.cpu.brand_string"),
        "ramGB": round(int(mem) / 1024.0 ** 3, 1) if mem and mem.isdigit() else None,
        "macos": _cmd("sw_vers", "-productVersion") or platform.mac_ver()[0],
        "python": platform.python_version(),
        "chrome": chrome_version(args),
        "adbrakeVersion": manifest_version(args.ext_paths["adbrake"]) if "adbrake" in args.ext_paths else None,
        "adbrakeSource": args.adbrake_source,
        "ubolVersion": manifest_version(args.ext_paths["ubol"]) if "ubol" in args.ext_paths else None,
        "ubolPath": args.ext_paths.get("ubol"),
        "commit": _cmd("git", "-C", lt.ROOT, "rev-parse", "--short", "HEAD"),
        "dirty": bool(_cmd("git", "-C", lt.ROOT, "status", "--porcelain", "--untracked-files=no")),
        "mode": args.mode, "arms": args.arms, "runs": args.runs, "idleS": args.idle, "settleS": args.settle,
        "loadCapS": args.load_cap, "pages": [list(p) for p in pages], "tabs": not args.no_tabs,
        "tabsRuns": args.tabs_runs, "tabsWaitS": args.tabs_wait, "tabsIdleS": args.tabs_idle,
        "tabPages": [lbl for lbl, _ in tab_pages], "smoke": bool(args.smoke),
    }


def _p(x, unit="MB"):
    return "-" if x is None else (("%.0f" if unit == "ms" else "%.1f") % x)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ubol", metavar="DIR", help="unpacked uBlock Origin Lite folder (needed for the ubol arm)")
    ap.add_argument("--adbrake", metavar="DIR", help="unpacked AdBrake folder (default: export of this checkout)")
    ap.add_argument("--arms", default=",".join(ARMS), help="comma separated subset of %s" % ",".join(ARMS))
    ap.add_argument("--runs", type=int, default=10, help="runs per arm per page (default 10)")
    ap.add_argument("--page", action="append", help="URL or label=URL (repeatable); default: the 8 pages above")
    ap.add_argument("--mode", choices=["headless", "headed"], default="headless")
    ap.add_argument("--idle", type=float, default=10, help="seconds after load before measuring (default 10)")
    ap.add_argument("--settle", type=float, default=5, help="seconds after the extension started (default 5)")
    ap.add_argument("--load-cap", type=float, default=45, help="seconds to wait for a load (default 45)")
    ap.add_argument("--tabs-runs", type=int, default=10, help="five-tab runs per arm (default 10)")
    ap.add_argument("--tabs-wait", type=float, default=15, help="seconds after the last tab loaded (default 15)")
    ap.add_argument("--tabs-idle", type=float, default=60, help="seconds of CPU measured in the five-tab test (default 60)")
    ap.add_argument("--no-tabs", action="store_true", help="skip the five-tab test")
    ap.add_argument("--smoke", action="store_true", help="1 run per arm per page, 1 tabs run per arm with 20 s idle")
    ap.add_argument("--tag", help="suffix for the results folder name")
    ap.add_argument("--bootstrap", type=int, default=10000, help="bootstrap resamples (default 10000)")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--report-only", metavar="DIR", help="rewrite report.md from DIR/runs.json, no browser")
    args = ap.parse_args(argv)
    if args.report_only:
        with open(os.path.join(args.report_only, "runs.json"), encoding="utf-8") as f:
            data = json.load(f)
        write_report(args.report_only, data["environment"], data["runs"], args.bootstrap, args.seed)
        print(os.path.join(args.report_only, "report.md"))
        return 0
    try:
        args.arms = parse_arms(args.arms)
    except ValueError as e:
        ap.error(str(e))
    if args.smoke:
        args.runs, args.tabs_runs, args.tabs_idle = 1, 1, 20
    pages = parse_pages(args.page)
    tab_pages = [(lbl, u) for lbl, u in DEFAULT_PAGES if lbl in TAB_LABELS]
    tab_pages.sort(key=lambda p: TAB_LABELS.index(p[0]))
    args.ext_paths = {}
    scratch = tempfile.mkdtemp(prefix="memcpu-")
    try:
        if "ubol" in args.arms:
            if not args.ubol:
                ap.error("--ubol DIR is needed for the ubol arm (or leave it out with --arms)")
            p = os.path.abspath(os.path.expanduser(args.ubol))
            if not os.path.isfile(os.path.join(p, "manifest.json")):
                ap.error("--ubol: no manifest.json in %s" % p)
            args.ext_paths["ubol"] = p
        args.adbrake_source = None
        if "adbrake" in args.arms:
            if args.adbrake:
                p = os.path.abspath(os.path.expanduser(args.adbrake))
                if not os.path.isfile(os.path.join(p, "manifest.json")):
                    ap.error("--adbrake: no manifest.json in %s" % p)
                args.adbrake_source = p
            else:
                p = export_adbrake(os.path.join(scratch, "adbrake"))
                args.adbrake_source = "export of this checkout (store zip files)"
            args.ext_paths["adbrake"] = p
        outdir = lt.results_dir(results_tag(args.tag, args.smoke))
        env = environment(args, pages, tab_pages)
        tabs_runs = 0 if args.no_tabs else args.tabs_runs
        total = args.runs * len(pages) * len(args.arms) + tabs_runs * len(args.arms)
        print("%d runs (%s) -> %s" % (total, ", ".join(args.arms), outdir), flush=True)
        runs, idx, t_start = [], 0, time.time()

        def done(r):
            runs.append(r)
            save(outdir, env, runs)
            left = (time.time() - t_start) / len(runs) * (total - len(runs))
            if r["kind"] == "page":
                msg = "load=%s cpu=%s mem=%s fp=%s sw=%s page=%s%s" % (
                    _p(r.get("loadMs"), "ms"), _p(r.get("cpuMs"), "ms"), _p(r.get("memMB")), _p(r.get("footprintMB")),
                    _p(r.get("swHeapMB")), _p(r.get("pageHeapMB")), " TIMEOUT" if r.get("timeout") else "")
            else:
                msg = "cpu=%s mem=%s fp=%s sw=%s%s" % (
                    _p(r.get("tabsCpuMs"), "ms"), _p(r.get("tabsMemMB")), _p(r.get("tabsFootprintMB")),
                    _p(r.get("tabsSwHeapMB")), (" not loaded: " + ",".join(r["tabsTimeouts"])) if r.get("tabsTimeouts") else "")
            print("%3d/%d %-10s %-7s %s%s  (~%d min left)" % (
                len(runs), total, r["page"], r["arm"], msg, (" FAILED " + r["failed"]) if r.get("failed") else "",
                left / 60), flush=True)

        for i in range(max(args.runs, tabs_runs)):
            if i < args.runs:
                for p, (label, url) in enumerate(pages):
                    for arm in arm_order(args.arms, i, p):
                        idx += 1
                        rec = {"kind": "page", "idx": idx, "run": i, "page": label, "url": url, "arm": arm,
                               "started": datetime.datetime.now().isoformat(timespec="seconds")}
                        done(page_run(rec, arm, url, args, scratch))
            if i < tabs_runs:
                for arm in arm_order(args.arms, i):
                    idx += 1
                    rec = {"kind": "tabs", "idx": idx, "run": i, "page": TABS_SCOPE, "arm": arm,
                           "started": datetime.datetime.now().isoformat(timespec="seconds")}
                    done(tabs_run(rec, arm, tab_pages, args, scratch))
        env["finished"] = datetime.datetime.now().isoformat(timespec="seconds")
        save(outdir, env, runs)
        write_report(outdir, env, runs, args.bootstrap, args.seed)
        print(outdir)
        return 0
    finally:
        shutil.rmtree(scratch, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
