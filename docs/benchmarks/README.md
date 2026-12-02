# Benchmarks

**Status (2 December 2026): one result, YouTube video start, signed out** (below). AdBrake
makes no claim about page load, memory or anything else that has not been measured here.

Earlier text said videos "start slightly faster". That was never measured, so it was removed
from the README, the store listing and the launch posts.

## What will be measured

A benchmark is being built on the branch `claude/startup-bench`. The plan:

- **Arms:** no blocker, AdBrake, uBlock Origin Lite (each in a fresh browser profile, same
  Chrome version, same machine, arms interleaved to cancel time-of-day effects).
- **Video start:** time from navigation to the first `playing` event of the main video, plus
  "ad seen" and reload count, on a fixed list of videos, signed in and signed out, 20 to 30 runs
  per arm.
- **Page load:** a fixed list of pages, including inner pages and not only home pages.
- **Report:** median, p90 and spread for each arm, a rank test between arms, the raw CSV, the
  exact versions, the date and the machine. Results that are not better are published too.

## Results

- **YouTube video start, signed out (1 December 2026):**
  [2026-12-startup.md](2026-12-startup.md). Headless, signed-out Chrome, cold cache, 2 videos ×
  20 runs per arm, AdBrake on vs. no blocker. The video itself started playing after **1.3 s**
  (median) with AdBrake and **16.7 s** without, because YouTube's pre-roll ad (shown in 40 of 40
  runs without AdBrake, 0 of 40 with it) was skipped. The player itself is not measurably faster:
  the first picture (ad or video) appeared after 1.30 s with AdBrake and 1.37 s without.
  Script: `tools/startup_bench.py`.
- **Not measured yet:** signed-in viewing, uBlock Origin Lite as a third arm, page load, memory.

How the rest of AdBrake is tested: [../TESTING.md](../TESTING.md).
