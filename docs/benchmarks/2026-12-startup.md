# Video start time with and without AdBrake

**With AdBrake videos started 15.4 s faster (median). 95% range: 15.3 to 21.2 s faster.**

Measured: time from opening a YouTube video page to the moment the video itself (not an ad) starts playing, 20 run(s) per arm per video, in a headless, signed-out Chrome, cold cache (fresh profile, empty cache). Runs with and without AdBrake were alternated (on, off, on, off ...).

Time until anything plays (an ad or the video), which leaves out the length of the ads: with AdBrake the first picture started 0.1 s faster (median). 95% range: 0.0 to 0.2 s faster.

Ads: YouTube showed a pre-roll in 40 of 40 runs without AdBrake and 0 of 40 runs with it. Runs without AdBrake that had an ad include the ad's full length in their start time: the harness never presses Skip, so a viewer who skips a skippable ad after 5 s waits less. "Time until anything plays" below compares the start of the first picture instead.

Timeouts (video not started within 30 s): 0 with AdBrake, 13 without. They count as 30 s in the numbers below (a lower bound). Failed runs (harness error, left out): 0.

## Difference (with AdBrake minus without), time until the video plays

Median difference with a bootstrap 95% interval (10000 resamples, seed 1, resampled within each video).

| Scope | Median difference s | 95% interval s |
|---|---|---|
| all videos | -15.41 | -21.21 to -15.30 |
| dQw4w9WgXcQ | -15.30 | -21.17 to -15.12 |
| MBRqu0YOH14 | -15.46 | -28.78 to -15.34 |

## Time until the video itself plays (`playing`, no ad showing)

| Scope | Arm | n | Timeouts | Median s | p25 s | p75 s | p90 s | Mean s | Ads shown |
|---|---|---|---|---|---|---|---|---|---|
| all videos | AdBrake on | 40 | 0 | 1.30 | 1.20 | 1.40 | 1.55 | 1.33 | 0 |
| all videos | AdBrake off | 40 | 13 | 16.71 | 16.54 | 30.00 | 30.00 | 21.07 | 40 |
| dQw4w9WgXcQ | AdBrake on | 20 | 0 | 1.40 | 1.28 | 1.51 | 1.82 | 1.43 | 0 |
| dQw4w9WgXcQ | AdBrake off | 20 | 5 | 16.70 | 16.53 | 24.58 | 30.00 | 20.20 | 20 |
| MBRqu0YOH14 | AdBrake on | 20 | 0 | 1.26 | 1.16 | 1.32 | 1.33 | 1.24 | 0 |
| MBRqu0YOH14 | AdBrake off | 20 | 8 | 16.72 | 16.57 | 30.00 | 30.00 | 21.94 | 20 |

## Time until anything plays (ad or video)

| Scope | Arm | n | Timeouts | Median s | p25 s | p75 s | p90 s | Mean s | Ads shown |
|---|---|---|---|---|---|---|---|---|---|
| all videos | AdBrake on | 40 | 0 | 1.30 | 1.20 | 1.40 | 1.55 | 1.33 | 0 |
| all videos | AdBrake off | 40 | 0 | 1.37 | 1.27 | 1.48 | 1.59 | 1.39 | 40 |
| dQw4w9WgXcQ | AdBrake on | 20 | 0 | 1.40 | 1.28 | 1.51 | 1.82 | 1.43 | 0 |
| dQw4w9WgXcQ | AdBrake off | 20 | 0 | 1.39 | 1.33 | 1.52 | 1.59 | 1.44 | 20 |
| MBRqu0YOH14 | AdBrake on | 20 | 0 | 1.26 | 1.16 | 1.32 | 1.33 | 1.24 | 0 |
| MBRqu0YOH14 | AdBrake off | 20 | 0 | 1.33 | 1.18 | 1.45 | 1.56 | 1.34 | 20 |

## Time until the first frames of the video (currentTime > 0.2 s, no ad)

| Scope | Arm | n | Timeouts | Median s | p25 s | p75 s | p90 s | Mean s | Ads shown |
|---|---|---|---|---|---|---|---|---|---|
| all videos | AdBrake on | 40 | 0 | 1.80 | 1.69 | 1.89 | 2.08 | 1.83 | 0 |
| all videos | AdBrake off | 40 | 13 | 17.22 | 17.05 | 30.00 | 30.00 | 21.42 | 40 |
| dQw4w9WgXcQ | AdBrake on | 20 | 0 | 1.87 | 1.75 | 1.98 | 2.25 | 1.91 | 0 |
| dQw4w9WgXcQ | AdBrake off | 20 | 5 | 17.21 | 17.04 | 24.94 | 30.00 | 20.59 | 20 |
| MBRqu0YOH14 | AdBrake on | 20 | 0 | 1.79 | 1.68 | 1.82 | 1.83 | 1.74 | 0 |
| MBRqu0YOH14 | AdBrake off | 20 | 8 | 17.24 | 17.09 | 30.00 | 30.00 | 22.25 | 20 |

## Split by whether an ad was shown

| Arm | Ad shown | n | Median s (video plays) | Median ad time s |
|---|---|---|---|---|
| AdBrake on | yes | 0 | - | - |
| AdBrake on | no | 40 | 1.30 | - |
| AdBrake off | yes | 40 | 16.71 | 15.48 |
| AdBrake off | no | 0 | - | - |

## Timeouts and failed runs

| Run | Video | Arm | What | State at the end |
|---|---|---|---|---|
| 2 | dQw4w9WgXcQ | off | timeout | {"host": "www.youtube.com", "path": "/watch", "paused": false, "readyState": 4, "t": 20.324763, "w": 1280, "state": -1, "ad": true, "error": null} |
| 4 | MBRqu0YOH14 | off | timeout | {"host": "www.youtube.com", "path": "/watch", "paused": false, "readyState": 4, "t": 28.818757, "w": 1280, "state": -1, "ad": true, "error": null} |
| 8 | MBRqu0YOH14 | off | timeout | {"host": "www.youtube.com", "path": "/watch", "paused": false, "readyState": 4, "t": 28.920537, "w": 1280, "state": -1, "ad": true, "error": null} |
| 10 | dQw4w9WgXcQ | off | timeout | {"host": "www.youtube.com", "path": "/watch", "paused": false, "readyState": 4, "t": 22.795042, "w": 1280, "state": -1, "ad": true, "error": null} |
| 12 | MBRqu0YOH14 | off | timeout | {"host": "www.youtube.com", "path": "/watch", "paused": false, "readyState": 4, "t": 28.51661, "w": 1280, "state": -1, "ad": true, "error": null} |
| 28 | MBRqu0YOH14 | off | timeout | {"host": "www.youtube.com", "path": "/watch", "paused": false, "readyState": 4, "t": 22.372762, "w": 1280, "state": -1, "ad": true, "error": null} |
| 38 | dQw4w9WgXcQ | off | timeout | {"host": "www.youtube.com", "path": "/watch", "paused": false, "readyState": 4, "t": 21.710993, "w": 1280, "state": -1, "ad": true, "error": null} |
| 48 | MBRqu0YOH14 | off | timeout | {"host": "www.youtube.com", "path": "/watch", "paused": false, "readyState": 4, "t": 28.731864, "w": 640, "state": -1, "ad": true, "error": null} |
| 52 | MBRqu0YOH14 | off | timeout | {"host": "www.youtube.com", "path": "/watch", "paused": false, "readyState": 4, "t": 29.003893, "w": 1280, "state": -1, "ad": true, "error": null} |
| 60 | MBRqu0YOH14 | off | timeout | {"host": "www.youtube.com", "path": "/watch", "paused": false, "readyState": 4, "t": 28.891128, "w": 1280, "state": -1, "ad": true, "error": null} |
| 62 | dQw4w9WgXcQ | off | timeout | {"host": "www.youtube.com", "path": "/watch", "paused": false, "readyState": 4, "t": 22.314532, "w": 1280, "state": -1, "ad": true, "error": null} |
| 66 | dQw4w9WgXcQ | off | timeout | {"host": "www.youtube.com", "path": "/watch", "paused": false, "readyState": 4, "t": 22.275978, "w": 1280, "state": -1, "ad": true, "error": null} |
| 68 | MBRqu0YOH14 | off | timeout | {"host": "www.youtube.com", "path": "/watch", "paused": false, "readyState": 4, "t": 28.794672, "w": 1280, "state": -1, "ad": true, "error": null} |

## Environment

- Date: 2026-12-01T21:41:21 to 2026-12-01T22:07:40
- Chrome: Chrome/158.0.8127.38, headless, signed out, fresh profile per run, consent answered "Reject all", muted, autoplay without a user gesture allowed (same for both arms)
- Cache: cold: HTTP cache and youtube.com site data (except cookies) cleared, Chrome restarted after the consent step
- AdBrake 2.0.5, commit c71ed45
- macOS 27.2.1 (arm64), Python 3.9.6
- Network: the machine's normal connection, not controlled. TCP connect to www.youtube.com:443, median of 5: 12.1 ms before, 8.9 ms after. Alternating the arms spreads any drift over both.
- Timer: from the moment the navigation is sent (CDP Page.navigate) to the page's event (both on the machine's clock); cap 30 s.

Caveats: a signed-out, fresh profile is not a typical viewer (YouTube may serve it a different number of ads, and the start delay seen before on videos with a removed pre-roll is said to depend on the account); cold-cache numbers include downloading YouTube's player code every time; one network and one machine.

Raw data: `results/20261201-214121-startup/` (runs.json, runs.csv; not committed). Command: `python3 -I tools/startup_bench.py --runs 20 --video dQw4w9WgXcQ --video MBRqu0YOH14` (two of the three default videos, to keep the run under 40 min).
