#!/usr/bin/env python3
"""Does AdBrake make YouTube videos start faster or slower? Time from navigation to playback,
many runs with the extension on and off, interleaved, with medians and a bootstrap 95% interval.

Usage:
    python3 -I tools/startup_bench.py                          # 20 runs per arm, default videos
    python3 -I tools/startup_bench.py --runs 30 --video dQw4w9WgXcQ --video MBRqu0YOH14
    python3 -I tools/startup_bench.py --warm                   # measure a second load in the same profile
    python3 -I tools/startup_bench.py --mode headed            # visible Chrome window
    python3 -I tools/startup_bench.py --report-only results/<timestamp>-startup   # redo report.md
    python3 -I tools/startup_bench.py --profile-template ~/sb-yt-profile   # signed in to YouTube

Each run is one fresh Chrome profile (tools/live_test.PipeCDP: quiet flags, muted autoplay without a
user gesture, the extension loaded with Extensions.loadUnpacked) and one video. Order:
for each run index, for each video: extension on, then off (on, off, on, off ...), so network
drift hits both arms alike.

Consent: a fresh profile in the EU gets YouTube's consent page. A first Chrome session on the
profile (no extension) opens youtube.com and answers "Reject all" (never accept;
tools/youtube_test.CONSENT_JS), then quits. The measured session restarts Chrome on the same
profile (cookies kept, new connections), loads the extension (on arm), clears the HTTP cache and
youtube.com's site storage except cookies (cold by default), and navigates to the watch URL.
--warm instead loads the video once in the measured session (cache kept), goes to about:blank and
measures a second load.

Measured per run, by a script added to every new document (main world), in ms from the moment
the navigation was sent:
  contentPlayingMs  first `playing` event of the main <video> (#movie_player) while no ad shows
                    (#movie_player not .ad-showing) and no ad starts within 750 ms after it;
                    the headline number
  firstPlayingMs    first `playing` of anything in the player (ad or content)
  firstFrameMs      first timeupdate of the content with currentTime > 0.2 s, no ad, not paused
                    (time to first frame, as in tools/youtube_test.py)
  adShown, adMs     whether .ad-showing appeared before the content started, and for how long
A run that does not reach content playback within --cap seconds (default 30) is a timeout: it is
counted, kept in the data at the cap value (a lower bound) and listed. A run whose harness failed
(Chrome or CDP error) is listed as failed and left out of the numbers.

Output: results/<timestamp>-startup[-tag]/ with runs.json, runs.csv, report.md (and a screenshot of
every timeout). results/ is not committed. This sends real traffic to youtube.com. Signed out and
headless, YouTube often shows no ads at all; --mode headed is closer to a real browser.

Signed in (--profile-template DIR): use a secondary Google account, never your main one. Once, by
hand: start Chrome with its own folder, `"/Applications/Google Chrome.app/Contents/MacOS/Google
Chrome" --user-data-dir=DIR --password-store=basic --use-mock-keychain --no-first-run` (the same
keychain flags as the benchmark's Chrome, so it can read the cookies), sign in on youtube.com,
answer the consent page, then quit Chrome. Each run then copies DIR into a fresh temporary folder
(lock files and big caches left out; DIR itself is never written to) and skips the consent step;
the cold-cache clearing keeps cookies, so the sign-in survives. After the measured load the page is
checked for sign-in (ytcfg LOGGED_IN, else the avatar button) and report.md warns if any run was
not signed in. Results go to results/<timestamp>-startup-signedin unless --tag is given.
"""
import argparse
import csv
import datetime
import json
import os
import platform
import random
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import live_test as lt  # noqa: E402
import youtube_test as yt  # noqa: E402

DEFAULT_VIDEOS = [v for v, _ in yt.VIDEOS]
ARMS = (("on", True), ("off", False))
AD_GRACE_MS = 750  # a `playing` followed this soon by .ad-showing was the ad starting, not the content

# --------------------------------------------------------------------------- statistics


def median(xs):
    return percentile(xs, 50)


def percentile(xs, p):
    """Linear interpolation between closest ranks (numpy's default): rank = p/100 * (n - 1)."""
    s = sorted(xs)
    if not s:
        return None
    k = (len(s) - 1) * p / 100.0
    lo = int(k)
    hi = min(lo + 1, len(s) - 1)
    if lo == hi or k == lo:
        return s[lo]
    return s[lo] + (s[hi] - s[lo]) * (k - lo)


def summarize(values, cap_ms):
    """values: ms per run, None = timeout. Timeouts count at cap_ms (so the median stays honest
    while fewer than half time out; the mean is then a lower bound)."""
    done = [v for v in values if v is not None]
    filled = [v if v is not None else cap_ms for v in values]
    return {
        "n": len(values), "completed": len(done), "timeouts": len(values) - len(done),
        "median": median(filled), "p25": percentile(filled, 25), "p75": percentile(filled, 75),
        "p90": percentile(filled, 90), "mean": (sum(filled) / len(filled)) if filled else None,
        "medianCompleted": median(done),
    }


def bootstrap_median_diff(a, b, iterations=10000, seed=1):
    """Difference of medians a - b with a percentile bootstrap 95% interval.

    a, b: {stratum (video): [ms, ...]}. Each resample draws with replacement inside every
    stratum, keeping its size, so a pooled median does not change because one video happened to
    be drawn more often. Returns {"diff", "ci": (lo, hi)}; None for both if an arm is empty."""
    a = {k: list(v) for k, v in a.items() if v}
    b = {k: list(v) for k, v in b.items() if v}
    if not a or not b:
        return {"diff": None, "ci": None, "iterations": iterations, "seed": seed}
    pooled = lambda d: [x for k in sorted(d) for x in d[k]]  # noqa: E731
    diff = median(pooled(a)) - median(pooled(b))
    rng = random.Random(seed)

    def resample(d):
        out = []
        for k in sorted(d):
            xs = d[k]
            out.extend(xs[rng.randrange(len(xs))] for _ in xs)
        return median(out)

    diffs = [resample(a) - resample(b) for _ in range(iterations)]
    return {"diff": diff, "ci": (percentile(diffs, 2.5), percentile(diffs, 97.5)), "iterations": iterations, "seed": seed}


def _s(ms):
    return "%.1f s" % (abs(ms) / 1000.0)


def _side(ms):
    return "slower" if ms > 0 else "faster"


def headline(diff_ms, ci):
    """Plain words for a non-programmer. diff_ms = median with AdBrake minus median without."""
    if diff_ms is None or ci is None:
        return "There is not enough data to say whether videos start faster or slower with AdBrake."
    lo, hi = ci
    if diff_ms == 0:
        first = "With AdBrake videos started at the same time as without it (median)."
    else:
        first = "With AdBrake videos started %s %s (median)." % (_s(diff_ms), _side(diff_ms))
    if lo > 0 or hi < 0:
        a, b = sorted((abs(lo), abs(hi)))
        rng = "95%% range: %.1f to %.1f s %s." % (a / 1000.0, b / 1000.0, _side(lo))
    else:
        ends = []
        for x in (lo, hi):
            ends.append("no difference" if x == 0 else "%s %s" % (_s(x), _side(x)))
        rng = "95%% range: %s to %s, which includes no difference, so this run cannot tell them apart." % (ends[0], ends[1])
    return first + " " + rng


# --------------------------------------------------------------------------- browser side

# Added to every new document (main world).
PROBE_JS = r"""(() => {
  if (window.__sbProbe) return;
  const P = window.__sbProbe = { origin: performance.timeOrigin, playing: [], frame: null, adOn: [], adOff: [], href: location.href };
  const main = v => v && v.tagName === 'VIDEO' && v.closest && v.closest('#movie_player');
  const player = () => document.getElementById('movie_player');
  const ad = () => { const p = player(); return !!(p && p.classList.contains('ad-showing')); };
  document.addEventListener('playing', e => {
    if (!main(e.target) || P.playing.length >= 50) return;
    P.playing.push({ at: Date.now(), ad: ad(), ct: Math.round(e.target.currentTime * 1000) / 1000 });
  }, true);
  document.addEventListener('timeupdate', e => {
    const v = e.target;
    if (P.frame || !main(v) || ad() || v.paused || !(v.currentTime > 0.2)) return;
    P.frame = { at: Date.now(), ct: v.currentTime, w: v.videoWidth, h: v.videoHeight };
  }, true);
  let was = false, watched = null;
  const look = () => {
    const p = player();
    if (p && p !== watched) {
      watched = p;
      new MutationObserver(() => {
        const now = p.classList.contains('ad-showing');
        if (now !== was) { (now ? P.adOn : P.adOff).push(Date.now()); was = now; }
      }).observe(p, { attributes: true, attributeFilter: ['class'] });
      if (p.classList.contains('ad-showing')) { P.adOn.push(Date.now()); was = true; }
    }
  };
  const iv = setInterval(look, 50);
  setTimeout(() => clearInterval(iv), 120000);
})()"""

PROBE_READ_JS = "window.__sbProbe ? JSON.parse(JSON.stringify(window.__sbProbe)) : null"

STATE_JS = r"""(() => {
  const p = document.getElementById('movie_player');
  const v = document.querySelector('#movie_player video');
  const err = document.querySelector('.ytp-error');
  let st = null; try { st = p && p.getPlayerState ? p.getPlayerState() : null; } catch (e) {}
  return { host: location.hostname, path: location.pathname, paused: v ? v.paused : null,
    readyState: v ? v.readyState : null, t: v ? v.currentTime : null, w: v ? v.videoWidth : null,
    state: st, ad: !!(p && p.classList.contains('ad-showing')),
    error: err && err.offsetParent ? err.innerText.slice(0, 160) : null };
})()"""

# Is the page signed in? ytcfg's LOGGED_IN, else the account avatar button in the top bar.
SIGNED_IN_JS = r"""(() => {
  try { if (window.ytcfg && ytcfg.get && ytcfg.get('LOGGED_IN') === true) return true; } catch (e) {}
  return !!document.querySelector('#avatar-btn');
})()"""

# Site data cleared before a cold run (cookies, which hold the consent answer, are kept).
CLEAR_TYPES = "file_systems,indexeddb,local_storage,shader_cache,service_workers,cache_storage"


def analyse(probe, t0_ms):
    """Times (ms since t0_ms) from one probe read; None where it did not happen (yet)."""
    probe = probe or {}
    playing, ad_on, ad_off = probe.get("playing") or [], probe.get("adOn") or [], probe.get("adOff") or []
    first_any = playing[0]["at"] - t0_ms if playing else None
    content = None
    for e in playing:
        if e["ad"]:
            continue
        if any(e["at"] <= a <= e["at"] + AD_GRACE_MS for a in ad_on):
            continue  # the ad began right after this `playing`
        content = e["at"]
        break
    frame = (probe.get("frame") or {}).get("at")
    end = content if content is not None else float("inf")
    ad_before = [a for a in ad_on if a < end]
    ad_ms = 0
    for a in ad_before:
        off = next((x for x in ad_off if x >= a), None)
        ad_ms += (min(off, end) if off is not None else (end if content is not None else a)) - a
    return {"contentPlayingMs": content - t0_ms if content is not None else None,
            "firstPlayingMs": first_any, "firstFrameMs": frame - t0_ms if frame else None,
            "adShown": bool(ad_before), "adMs": round(ad_ms) if ad_before else 0,
            "playingEvents": len(playing)}


# --profile-template: left out of each run's copy (Chrome's locks of the template, and big caches).
TEMPLATE_SKIP_NAMES = {"SingletonLock", "SingletonSocket", "SingletonCookie"}
TEMPLATE_SKIP_PATHS = {os.path.join(*p.split("/")) for p in (
    "Default/Cache", "Default/Code Cache", "GrShaderCache", "ShaderCache", "Default/Service Worker/CacheStorage")}
TEMPLATE_COOKIES = (os.path.join("Default", "Cookies"), os.path.join("Default", "Network", "Cookies"))


def profile_template_problem(template):
    """None if `template` looks like a usable signed-in profile folder, else a message why not."""
    if not os.path.exists(template):
        return "--profile-template: %s does not exist" % template
    if not os.path.isdir(template):
        return "--profile-template: %s is not a folder" % template
    if not any(os.path.isfile(os.path.join(template, c)) for c in TEMPLATE_COOKIES):
        return ("--profile-template: no Default/Cookies (or Default/Network/Cookies) in %s. Start Chrome with "
                "--user-data-dir=%s --password-store=basic --use-mock-keychain --no-first-run, sign in on "
                "youtube.com, quit Chrome, then try again." % (template, template))
    return None


def copy_profile_template(template, dest):
    """Copy the template profile into the existing empty folder `dest`, without Chrome's lock files
    and the big caches. Only reads `template`."""
    template = os.path.abspath(template)

    def ignore(d, names):
        rel = os.path.relpath(d, template)
        skip = set()
        for n in names:
            p = n if rel == os.curdir else os.path.join(rel, n)
            if n in TEMPLATE_SKIP_NAMES or p in TEMPLATE_SKIP_PATHS:
                skip.add(n)
        return skip

    shutil.copytree(template, dest, symlinks=True, ignore=ignore, dirs_exist_ok=True)
    return dest


def results_tag(tag, template):
    if tag:
        return "startup-" + re.sub(r"[^A-Za-z0-9_.-]", "_", tag)
    return "startup-signedin" if template else "startup"


def chrome_args(profile):
    # live_test.PipeCDP makes its own throwaway profile; a later --user-data-dir wins, so both
    # sessions of one run share `profile` (the consent cookie survives the restart).
    return lt.LIVE_FLAGS + ["--user-data-dir=" + profile]


def reject_consent(profile, headed):
    """First session: youtube.com without the extension, consent answered "Reject all"."""
    cdp = lt.PipeCDP(chrome_args(profile), headless=not headed)
    try:
        ua = cdp.send("Browser.getVersion").get("userAgent", "").replace("HeadlessChrome", "Chrome")
        tid, sid = lt.open_page(cdp, "about:blank")
        cdp.send("Emulation.setUserAgentOverride", {"userAgent": ua, "acceptLanguage": "en-US,en"}, session=sid)
        cdp.send("Page.navigate", {"url": "https://www.youtube.com/"}, session=sid)
        clicked, start = None, time.time()
        while time.time() - start < 15:
            time.sleep(0.5)
            cdp.drain(0)
            try:
                clicked = cdp.evaluate(sid, yt.CONSENT_JS, timeout=10)
                host = cdp.evaluate(sid, "location.hostname", timeout=10)
                ready = cdp.evaluate(sid, "document.readyState", timeout=10)
            except lt.CDPError:
                continue
            if clicked:
                time.sleep(3)  # let the consent cookie be written
                break
            if host == "www.youtube.com" and ready == "complete" and time.time() - start > 4:
                break  # no consent page or dialog
        return clicked or "none shown"
    finally:
        cdp.close()


def wait_extension(cdp, ext_id):
    sw = lt.find_sw_target(cdp, ext_id)
    registered = None
    if sw:
        sw_sid = lt.attach(cdp, sw["targetId"])
        for _ in range(40):
            try:
                registered = cdp.evaluate(sw_sid, yt.SW_SCRIPTS_JS)
            except lt.CDPError:  # the worker can be attached before its `chrome` API exists
                registered = None
            if registered and "as-scriptlets" in registered:
                break
            time.sleep(0.25)
    time.sleep(1)
    return registered


def load_and_wait(cdp, sid, url, cap_s, poll=0.25):
    """Navigate, then poll the probe until the content plays (plus AD_GRACE_MS) or cap_s passes.
    Returns (t0_ms, probe, analysis, interrupted_by_consent)."""
    t0 = time.time()
    cdp.send("Page.navigate", {"url": url}, session=sid)
    t0_ms = t0 * 1000.0
    probe, res, consent_seen = None, analyse(None, t0_ms), False
    while time.time() - t0 < cap_s:
        time.sleep(poll)
        cdp.drain(0)
        try:
            probe = cdp.evaluate(sid, PROBE_READ_JS, timeout=10)
            if not consent_seen and "consent." in (cdp.evaluate(sid, "location.hostname", timeout=10) or ""):
                consent_seen = True
        except lt.CDPError:
            continue
        res = analyse(probe, t0_ms)
        c = res["contentPlayingMs"]
        if c is not None and time.time() * 1000.0 - t0_ms > c + AD_GRACE_MS:
            break
    if res["contentPlayingMs"] is not None and res["contentPlayingMs"] > cap_s * 1000:
        res["contentPlayingMs"] = None
    return t0_ms, probe, res, consent_seen


def one_run(idx, pair, video, arm, with_ext, args, outdir):
    rec = {"idx": idx, "pair": pair, "video": video, "arm": arm, "warm": bool(args.warm), "mode": args.mode,
           "started": datetime.datetime.now().isoformat(timespec="seconds")}
    template = getattr(args, "profile_template", None)
    profile = tempfile.mkdtemp(prefix="sb-chrome-")
    headed = args.mode == "headed"
    cdp = None
    try:
        if template:
            copy_profile_template(template, profile)
            rec["consent"] = "template"  # the signed-in profile already answered consent
        else:
            rec["consent"] = reject_consent(profile, headed)
        cdp = lt.PipeCDP(chrome_args(profile), headless=not headed)
        ver = cdp.send("Browser.getVersion")
        rec["chrome"] = ver.get("product")
        ua = ver.get("userAgent", "").replace("HeadlessChrome", "Chrome")
        if with_ext:
            ext_id = lt.load_extension(cdp, args.extension)
            rec["registeredScripts"] = len(wait_extension(cdp, ext_id) or [])
        tid, sid = lt.open_page(cdp, "about:blank")
        cdp.send("Emulation.setUserAgentOverride", {"userAgent": ua, "acceptLanguage": "en-US,en"}, session=sid)
        cdp.send("Emulation.setFocusEmulationEnabled", {"enabled": True}, session=sid)
        cdp.send("Page.bringToFront", session=sid)
        cdp.send("Page.addScriptToEvaluateOnNewDocument", {"source": PROBE_JS}, session=sid)
        url = "https://www.youtube.com/watch?v=" + video
        if args.warm:
            _, _, first, _ = load_and_wait(cdp, sid, url, args.cap)
            rec["warmupContentPlayingMs"] = first["contentPlayingMs"]
        else:
            cdp.send("Network.enable", session=sid)
            cdp.send("Network.clearBrowserCache", session=sid)
            cdp.send("Network.disable", session=sid)
            for origin in ("https://www.youtube.com", "https://m.youtube.com", "https://youtube.com"):
                cdp.send("Storage.clearDataForOrigin", {"origin": origin, "storageTypes": CLEAR_TYPES}, session=sid)
        cdp.send("Page.navigate", {"url": "about:blank"}, session=sid)
        time.sleep(1)
        t0_ms, probe, res, consent_seen = load_and_wait(cdp, sid, url, args.cap)
        rec.update(res)
        rec["timeout"] = res["contentPlayingMs"] is None
        rec["consentInterrupted"] = consent_seen
        rec["probeHref"] = (probe or {}).get("href", "")[:120]
        try:
            rec["signedIn"] = bool(cdp.evaluate(sid, SIGNED_IN_JS, timeout=10))
        except lt.CDPError:
            rec["signedIn"] = None
        if rec["timeout"]:
            try:
                rec["stateAtTimeout"] = cdp.evaluate(sid, STATE_JS, timeout=10)
            except lt.CDPError as e:
                rec["stateAtTimeout"] = {"error": str(e)[:200]}
            rec["screenshot"] = yt.screenshot(cdp, sid, os.path.join(outdir, "timeout-%03d-%s-%s.png" % (idx, arm, video)))
        rec["playing"] = (probe or {}).get("playing", [])[:10]
        rec["adOn"], rec["adOff"] = (probe or {}).get("adOn", [])[:10], (probe or {}).get("adOff", [])[:10]
        rec["t0Ms"] = round(t0_ms)
    except Exception as e:  # noqa: BLE001 -- one broken run must not end the benchmark
        rec["failed"] = "%s: %s" % (type(e).__name__, str(e)[:300])
        if cdp is not None:
            rec["chromeStderr"] = cdp.stderr_tail[-5:]
    finally:
        if cdp is not None:
            cdp.close()
        shutil.rmtree(profile, ignore_errors=True)
    return rec


def tcp_connect_ms(host="www.youtube.com", port=443, tries=5):
    out = []
    for _ in range(tries):
        t = time.time()
        try:
            socket.create_connection((host, port), timeout=5).close()
            out.append(round((time.time() - t) * 1000, 1))
        except OSError:
            out.append(None)
    ok = [x for x in out if x is not None]
    return {"samples": out, "median": median(ok)}


def environment(args):
    def git(*a):
        try:
            return subprocess.check_output(["git", "-C", lt.ROOT] + list(a), text=True, stderr=subprocess.DEVNULL).strip()
        except Exception:  # noqa: BLE001
            return None
    with open(os.path.join(args.extension or lt.ROOT, "manifest.json"), encoding="utf-8") as f:
        version = json.load(f).get("version")
    return {"date": datetime.datetime.now().isoformat(timespec="seconds"), "os": "macOS " + platform.mac_ver()[0],
            "machine": platform.machine(), "python": platform.python_version(),
            "extensionVersion": version, "commit": git("rev-parse", "--short", "HEAD"),
            "dirty": bool(git("status", "--porcelain", "--untracked-files=no")),
            "mode": args.mode, "warm": bool(args.warm), "signedIn": bool(getattr(args, "profile_template", None)), "capS": args.cap,
            "runsPerArm": args.runs, "videos": args.video, "tcpConnectMsBefore": tcp_connect_ms()}


# --------------------------------------------------------------------------- report

CSV_FIELDS = ["idx", "pair", "video", "arm", "warm", "mode", "contentPlayingMs", "firstPlayingMs", "firstFrameMs",
              "adShown", "adMs", "timeout", "failed", "consent", "signedIn", "consentInterrupted", "started", "chrome"]


def write_csv(outdir, runs):
    with open(os.path.join(outdir, "runs.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=CSV_FIELDS, extrasaction="ignore")
        w.writeheader()
        for r in runs:
            row = dict(r)
            for k in ("contentPlayingMs", "firstPlayingMs", "firstFrameMs"):
                if isinstance(row.get(k), float):
                    row[k] = round(row[k])
            w.writerow(row)


def _ms(x):
    return "-" if x is None else "%.2f" % (x / 1000.0)


def _arm_values(runs, arm, key, video=None):
    return [r.get(key) for r in runs if r["arm"] == arm and not r.get("failed") and (video is None or r["video"] == video)]


def _by_video(runs, arm, key, cap_ms):
    out = {}
    for r in runs:
        if r["arm"] == arm and not r.get("failed"):
            v = r.get(key)
            out.setdefault(r["video"], []).append(v if v is not None else cap_ms)
    return out


def stats_table(runs, key, cap_ms, videos):
    lines = ["| Scope | Arm | n | Timeouts | Median s | p25 s | p75 s | p90 s | Mean s | Ads shown |",
             "|---|---|---|---|---|---|---|---|---|---|"]
    for scope in [None] + videos:
        for arm, _ in ARMS:
            s = summarize(_arm_values(runs, arm, key, scope), cap_ms)
            ads = sum(1 for r in runs if r["arm"] == arm and not r.get("failed") and r.get("adShown")
                      and (scope is None or r["video"] == scope))
            lines.append("| %s | %s | %d | %d | %s | %s | %s | %s | %s | %d |" % (
                "all videos" if scope is None else scope, "AdBrake " + arm, s["n"], s["timeouts"], _ms(s["median"]),
                _ms(s["p25"]), _ms(s["p75"]), _ms(s["p90"]), _ms(s["mean"]), ads))
    return lines


def diff_rows(runs, key, cap_ms, videos, iterations, seed):
    rows = []
    for scope in [None] + videos:
        sel = runs if scope is None else [r for r in runs if r["video"] == scope]
        d = bootstrap_median_diff(_by_video(sel, "on", key, cap_ms), _by_video(sel, "off", key, cap_ms), iterations, seed)
        rows.append((scope, d))
    return rows


def write_report(outdir, env, runs, iterations=10000, seed=1):
    cap_ms = env["capS"] * 1000
    videos = list(dict.fromkeys(r["video"] for r in runs))
    rows = diff_rows(runs, "contentPlayingMs", cap_ms, videos, iterations, seed)
    overall = rows[0][1]
    failed = [r for r in runs if r.get("failed")]
    timeouts = [r for r in runs if r.get("timeout") and not r.get("failed")]
    signed = bool(env.get("signedIn"))
    lines = ["# Video start time with and without AdBrake", ""]
    if signed:
        done = [r for r in runs if not r.get("failed")]
        n_signed = sum(1 for r in done if r.get("signedIn") is True)
        if n_signed < len(done):
            lines += ["**WARNING: %d run(s) were NOT signed in to YouTube** (runs %s). The profile template's sign-in "
                      "may have expired or not been read; those runs measure a signed-out viewer." % (
                          len(done) - n_signed, ", ".join(str(r["idx"]) for r in done if r.get("signedIn") is not True)), ""]
    lines += ["**" + headline(overall["diff"], overall["ci"]) + "**", "",
              "Measured: time from opening a YouTube video page to the moment the video itself (not an ad) "
              "starts playing, %d run(s) per arm per video, in a %s, %s Chrome, %s. "
              "Runs with and without AdBrake were alternated (on, off, on, off ...)." % (
                  env["runsPerArm"], "visible" if env["mode"] == "headed" else "headless",
                  "signed-in" if signed else "signed-out",
                  "warm cache (second load)" if env["warm"] else
                  "cold cache (%s, empty cache)" % ("copy of the signed-in profile" if signed else "fresh profile")), ""]
    if signed:
        lines += ["Signed in: %d of %d runs (checked on the page after the measured load; failed runs left out)." % (
            n_signed, len(done)), ""]
    first = diff_rows(runs, "firstPlayingMs", cap_ms, [], iterations, seed)[0][1]
    if first["diff"] is not None:
        lines += ["Time until anything plays (an ad or the video), which leaves out the length of the ads: " +
                  headline(first["diff"], first["ci"]).replace("With AdBrake videos started", "with AdBrake the first picture started"), ""]
    ads_on = sum(1 for r in runs if r["arm"] == "on" and r.get("adShown") and not r.get("failed"))
    ads_off = sum(1 for r in runs if r["arm"] == "off" and r.get("adShown") and not r.get("failed"))
    n_on = sum(1 for r in runs if r["arm"] == "on" and not r.get("failed"))
    n_off = sum(1 for r in runs if r["arm"] == "off" and not r.get("failed"))
    lines += ["Ads: YouTube showed a pre-roll in %d of %d runs without AdBrake and %d of %d runs with it. "
              "%s" % (ads_off, n_off, ads_on, n_on,
                      "Without ads to skip, this measures only the cost (or gain) of the extension itself, not the "
                      "time saved by not watching an ad." if ads_off == 0 else
                      "Runs without AdBrake that had an ad include the ad's full length in their start time: the "
                      "harness never presses Skip, so a viewer who skips a skippable ad after 5 s waits less. "
                      "\"Time until anything plays\" below compares the start of the first picture instead."), ""]
    lines += ["Timeouts (video not started within %d s): %d with AdBrake, %d without. They count as %d s in the "
              "numbers below (a lower bound). Failed runs (harness error, left out): %d." % (
                  env["capS"], sum(1 for r in timeouts if r["arm"] == "on"), sum(1 for r in timeouts if r["arm"] == "off"),
                  env["capS"], len(failed)), ""]
    lines += ["## Difference (with AdBrake minus without), time until the video plays", "",
              "Median difference with a bootstrap 95%% interval (%d resamples, seed %d, resampled within each video)." % (
                  iterations, seed), "",
              "| Scope | Median difference s | 95% interval s |", "|---|---|---|"]
    for scope, d in rows:
        lines.append("| %s | %s | %s |" % ("all videos" if scope is None else scope, _ms(d["diff"]),
                                           "-" if d["ci"] is None else "%s to %s" % (_ms(d["ci"][0]), _ms(d["ci"][1]))))
    lines += ["", "## Time until the video itself plays (`playing`, no ad showing)", ""]
    lines += stats_table(runs, "contentPlayingMs", cap_ms, videos)
    lines += ["", "## Time until anything plays (ad or video)", ""]
    lines += stats_table(runs, "firstPlayingMs", cap_ms, videos)
    lines += ["", "## Time until the first frames of the video (currentTime > 0.2 s, no ad)", ""]
    lines += stats_table(runs, "firstFrameMs", cap_ms, videos)
    lines += ["", "## Split by whether an ad was shown", "", "| Arm | Ad shown | n | Median s (video plays) | Median ad time s |",
              "|---|---|---|---|---|"]
    for arm, _ in ARMS:
        for shown in (True, False):
            sel = [r for r in runs if r["arm"] == arm and not r.get("failed") and bool(r.get("adShown")) == shown]
            s = summarize([r.get("contentPlayingMs") for r in sel], cap_ms)
            lines.append("| AdBrake %s | %s | %d | %s | %s |" % (arm, "yes" if shown else "no", s["n"], _ms(s["median"]),
                                                               _ms(median([r.get("adMs", 0) for r in sel])) if shown else "-"))
    if timeouts or failed:
        lines += ["", "## Timeouts and failed runs", "", "| Run | Video | Arm | What | State at the end |", "|---|---|---|---|---|"]
        for r in timeouts + failed:
            lines.append("| %d | %s | %s | %s | %s |" % (r["idx"], r["video"], r["arm"], "failed: " + r["failed"] if r.get("failed")
                                                          else "timeout", json.dumps(r.get("stateAtTimeout"))[:200] if r.get("stateAtTimeout") else "-"))
    chrome = next((r.get("chrome") for r in runs if r.get("chrome")), "?")
    starts = sorted(r["started"] for r in runs if r.get("started"))
    lines += ["", "## Environment", "",
              "- Date: %s to %s" % (starts[0] if starts else "?", starts[-1] if starts else "?"),
              "- Chrome: %s, %s, %s, muted, autoplay without a user gesture allowed (same for both arms)" % (
                  chrome, env["mode"],
                  "signed in (profile template), fresh copy of the template per run, consent already answered in it"
                  if signed else "signed out, fresh profile per run, consent answered \"Reject all\""),
              "- Cache: %s" % ("warm: the same video loaded once before the measured load, same session" if env["warm"] else
                               "cold: HTTP cache and youtube.com site data (except cookies) cleared" +
                               ("" if signed else ", Chrome restarted after the consent step")),
              "- AdBrake %s, commit %s%s" % (env.get("extensionVersion"), env.get("commit"), " (uncommitted changes)" if env.get("dirty") else ""),
              "- %s (%s), Python %s" % (env.get("os"), env.get("machine"), env.get("python")),
              "- Network: the machine's normal connection, not controlled. TCP connect to www.youtube.com:443, "
              "median of 5: %s ms before, %s ms after. Alternating the arms spreads any drift over both." % (
                  (env.get("tcpConnectMsBefore") or {}).get("median"), (env.get("tcpConnectMsAfter") or {}).get("median")),
              "- Timer: from the moment the navigation is sent (CDP Page.navigate) to the page's event (both on the "
              "machine's clock); cap %d s." % env["capS"], "",
              ("Caveats: one signed-in test account is not every viewer (YouTube serves ads by account); "
               if signed else
               "Caveats: a signed-out, fresh profile is not a typical viewer (YouTube may serve it a different number "
               "of ads, and the start delay seen before on videos with a removed pre-roll is said to depend on the "
               "account); ") + "cold-cache numbers include downloading YouTube's player code every time; one network and "
              "one machine.", ""]
    with open(os.path.join(outdir, "report.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    return overall


def save(outdir, env, runs):
    with open(os.path.join(outdir, "runs.json"), "w", encoding="utf-8") as f:
        json.dump({"environment": env, "runs": runs}, f, indent=1)
    write_csv(outdir, runs)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--runs", type=int, default=20, help="runs per arm per video (default 20)")
    ap.add_argument("--video", action="append", help="video id (repeatable); default: %s" % ", ".join(DEFAULT_VIDEOS))
    ap.add_argument("--warm", action="store_true", help="load the video once, then measure a second load in the same profile")
    ap.add_argument("--mode", choices=["headless", "headed"], default="headless")
    ap.add_argument("--cap", type=int, default=30, help="seconds before a run counts as a timeout (default 30)")
    ap.add_argument("--extension", metavar="DIR", help="unpacked extension folder (default: this checkout)")
    ap.add_argument("--tag", help="suffix for the results folder name")
    ap.add_argument("--bootstrap", type=int, default=10000, help="bootstrap resamples (default 10000)")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--profile-template", metavar="DIR",
                    help="Chrome profile folder signed in to youtube.com by hand (see above); copied per run, never changed")
    ap.add_argument("--report-only", metavar="DIR", help="rewrite report.md from DIR/runs.json, no browser")
    args = ap.parse_args(argv)
    if args.report_only:
        with open(os.path.join(args.report_only, "runs.json"), encoding="utf-8") as f:
            data = json.load(f)
        overall = write_report(args.report_only, data["environment"], data["runs"], args.bootstrap, args.seed)
        print(headline(overall["diff"], overall["ci"]))
        return
    if args.extension:
        args.extension = os.path.abspath(args.extension)
        if not os.path.isfile(os.path.join(args.extension, "manifest.json")):
            ap.error("--extension: no manifest.json in %s" % args.extension)
    if args.profile_template:
        args.profile_template = os.path.abspath(os.path.expanduser(args.profile_template))
        problem = profile_template_problem(args.profile_template)
        if problem:
            ap.error(problem)
    args.video = args.video or DEFAULT_VIDEOS
    outdir = lt.results_dir(results_tag(args.tag, args.profile_template))
    env = environment(args)
    runs, idx, t_start = [], 0, time.time()
    total = args.runs * len(args.video) * len(ARMS)
    print("%d runs -> %s" % (total, outdir), flush=True)
    for pair in range(args.runs):
        for video in args.video:
            for arm, with_ext in ARMS:
                idx += 1
                r = one_run(idx, pair, video, arm, with_ext, args, outdir)
                runs.append(r)
                save(outdir, env, runs)
                left = (time.time() - t_start) / idx * (total - idx)
                print("%3d/%d %s %-3s content=%s first=%s frame=%s ad=%s%s%s  (~%d min left)" % (
                    idx, total, video, arm, _ms(r.get("contentPlayingMs")), _ms(r.get("firstPlayingMs")),
                    _ms(r.get("firstFrameMs")), r.get("adShown"), " TIMEOUT" if r.get("timeout") else "",
                    " FAILED " + r["failed"] if r.get("failed") else "", left / 60), flush=True)
    env["tcpConnectMsAfter"] = tcp_connect_ms()
    env["finished"] = datetime.datetime.now().isoformat(timespec="seconds")
    save(outdir, env, runs)
    overall = write_report(outdir, env, runs, args.bootstrap, args.seed)
    print(headline(overall["diff"], overall["ci"]))
    print(outdir)


if __name__ == "__main__":
    main()
