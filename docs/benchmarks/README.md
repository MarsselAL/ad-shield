# Benchmarks

**Status (1 December 2026): no results yet.** AdBrake makes no claim about speed, memory or
video start time until the numbers below exist and anyone can rerun them.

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

_Pending. This section stays empty until the benchmark has run; when it has, it will link the raw
data and the script that produced it._

How the rest of AdBrake is tested: [../TESTING.md](../TESTING.md).
