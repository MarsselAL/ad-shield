#!/usr/bin/env python3
"""Twitch Ad Shield - browser test harness (Python 3.9, standard library only).

Launches Google Chrome with a fresh temporary profile and talks to it over the Chrome DevTools
Protocol on a pipe (--remote-debugging-pipe: Chrome reads commands on fd 3 and writes replies
on fd 4, NUL-delimited JSON). The unpacked extension is loaded with CDP
Extensions.loadUnpacked, because branded Chrome 137+ ignores --load-extension
(needs --enable-unsafe-extension-debugging).

Modes
  --smoke
      No Twitch traffic. Loads the extension, checks the service worker (only the general
      as-* and the default Scam shield ss-* content scripts registered, manifest Twitch content scripts present, enabled DNR
      rulesets, testMatchOutcome for an ad / tracker / tracking-cookie request, on/off switch), opens the popup and options pages via chrome-extension:// URLs, runs the
      MAIN-world code on about:blank, collects console errors and exceptions, prints PASS/FAIL.
  --live CHANNEL [--minutes N] [--vod URL] [--switch-to CHANNEL2] [--compare-without-extension]
      Opens https://www.twitch.tv/CHANNEL in a 1920x1080 window, rejects the cookie banner
      (never accepts), clicks through the mature-content gate, makes sure the video plays
      (muted: --mute-audio), and records:
        - usher / m3u8 / gql / edge.ads requests from the page AND from Twitch's video Web
          Worker (CDP auto-attach), query strings redacted;
        - for every media playlist: the number of ad marker lines (markers read from
          src/config.js) - "Twitch served an ad to the worker"; bodies are not stored;
        - the playerType values in GQL PlaybackAccessToken requests;
        - the main player's video state every 2 s (did it advance?), Twitch's visible ad UI,
          the extension's "Ad blocked" toast, chat lines, channel points, navigation;
        - [TAS] console lines, console errors split into extension vs Twitch;
        - playback health of the main <video> every 2 s (in-page listeners, re-attached when
          Twitch replaces the element): waiting/stalled events and stall ms, decoded/dropped
          frames, resolution over time (time at each height, below 720p), paused ms and pause
          events not caused by the harness. "Playback health" in report.md, side by side
          with --compare-without-extension;
        - a screenshot every 30 s, Performance.getMetrics every 10 s, Chrome CPU/RSS via ps.
      Phases: watch N minutes, quality switch (localStorage + reload), refresh, channel switch
      (if --switch-to, in-app navigation), VOD (if --vod).
      --compare-without-extension runs the same scenario a second time without the
      extension as a baseline; --baseline-only runs it only without the extension.
      --refreshes N adds N phases refresh-1..N right after the watch phase (Page.reload, then
      watch --refresh-seconds, default 45) to catch prerolls; --skip-phases quality,refresh,
      switch,vod leaves out those later phases (e.g. watch + N refreshes only).
      --dump-ads saves ad evidence under <results>/ads/: redacted bodies of media playlists with
      ad markers (twitch-maf-ad, stitched, X-TV-TWITCH-AD, non-"live" #EXTINF titles; first 30
      per run + the first clean one), requests.jsonl (below), and screenshots while Twitch's ad UI or more than one <video> is visible (one per 10 s at most).
        ads/requests.jsonl: one line per request to edge.ads.twitch.tv, *.amazon-adsystem.com,
        *.media-amazon.com, imasdk.googleapis.com, pubads.g.doubleclick.net and GQL operations
        whose name contains "Ad": method, redacted URL, query parameter names, post body (GQL:
        operation names + variable keys only), status, mime type, first 4000 chars of the body.
      Every run also counts maf-ad / stitched media playlists, GQL "Ad" operations and visible
      <video> elements per phase (report.md phase table).
      THIS MAKES REQUESTS TO TWITCH. Run it only with the owner's approval.

Results: results/<timestamp>/report.json and report.md (+ screenshots for --live).
"""
import argparse
import base64
import datetime
import json
import fcntl
import os
import queue
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse

# =========================================================================== TWITCH-SPECIFIC
# Everything this harness assumes about Twitch's page markup lives in this block. It is a test
# tool, so these are NOT used by the extension. Update here when Twitch changes. Checked 2026-11-12.
TWITCH = {
    # Main player container (the <video> inside it is the one we measure).
    "player": ['[data-a-target="video-player"]', '.video-player', '[data-a-target="player-overlay-click-handler"]'],
    # Twitch's own ad UI shown while an ad plays.
    "ad_ui": ['[data-a-target="video-ad-label"]', '[data-a-target="video-ad-countdown"]',
              '[data-test-selector="ad-banner-default-text"]', '[data-a-target="video-ad-overlay"]'],
    # Short leaf texts inside the player that mean "an ad is on screen" (case-insensitive, whole text).
    "ad_text_re": r"^(ad|ads|ad \d+ of \d+|ad \d+\s*/\s*\d+|ad \(\d+:\d+\)|commercial break.*|werbung.*|anzeige.*)$",
    # The extension's toast (src/content/bridge.js: role=status, text from src/shared/stats.js).
    "toast": '[role="status"]',
    "toast_re": r"ad blocked|adbrake",
    # Chat lines (Twitch native + 7TV) and "chat exists" markers.
    "chat_line": '[data-a-target="chat-line-message"], .chat-line__message, .seventv-message',
    "chat_present": '[data-a-target="chat-input"], .chat-scrollable-area__message-container, '
                    '[data-test-selector="chat-scrollable-area__message-container"], .chat-room',
    # Channel points (only rendered for logged-in viewers).
    "points": '[data-test-selector="community-points-summary"]',
    # Present only when logged out.
    "logged_out": '[data-a-target="login-button"], [data-a-target="signup-button"]',
    # Cookie banner: a button whose whole text matches consent_reject_re, inside an ancestor whose
    # text / attributes match consent_context_re. We only ever click REJECT-type buttons.
    "consent_reject_re": r"^(reject|reject all|reject all cookies|reject non-essential( cookies)?|decline|decline all|"
                         r"refuse|refuse all|only necessary|necessary only|use necessary cookies only|"
                         r"ablehnen|alle ablehnen|nur notwendige.*|refuser.*|tout refuser|rechazar.*|rifiuta.*)$",
    "consent_context_re": r"cookie|consent|advertising choices|datenschutz",
    # Mature-content / content-classification gate.
    "mature_buttons": ['[data-a-target="content-classification-gate-overlay-start-watching-button"]',
                       '[data-a-target="player-overlay-mature-accept"]'],
    "mature_text_re": r"^(start watching|weiter zum stream|weiterschauen)$",
}
# =========================================================================== end Twitch-specific

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
EXPECTED_VERSION = "2.0.7"  # --smoke checks the manifest version against this
SW_PATH = "src/background/service-worker.js"
CONFIG_JS = os.path.join(ROOT, "src", "config.js")
INTERESTING = re.compile(r"usher\.ttvnw\.net|\.m3u8|gql\.twitch\.tv|edge\.ads\.twitch\.tv|amazon-adsystem|media-amazon\.com")
REDACT_QUERY = re.compile(r"\?.*$")
# --dump-ads: requests recorded in ads/requests.jsonl (plus GQL operations whose name contains "Ad").
AD_REQ_HOST = re.compile(r"^https?://(edge\.ads\.twitch\.tv|([^/]+\.)?amazon-adsystem\.com|([^/]+\.)?media-amazon\.com|"
                         r"imasdk\.googleapis\.com|pubads\.g\.doubleclick\.net)(:\d+)?(/|$)", re.I)
AD_DUMP_MAX = 30          # ad playlist bodies saved per run (plus the first clean one)
AD_SHOT_EVERY = 10        # seconds between ad-UI screenshots
VIEWPORT = (1920, 1080)

# Chrome flags that keep a throwaway profile quiet (no sync, no component updates, no pings).
QUIET_FLAGS = [
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-domain-reliability",
    "--no-pings",
    "--metrics-recording-only",
    "--password-store=basic",
    "--use-mock-keychain",
]

# Extra flags for --live: desktop-size window, English UI (consent texts), muted autoplay,
# no throttling when the window is behind other windows.
LIVE_FLAGS = [
    "--window-size=%d,%d" % VIEWPORT,
    "--window-position=0,0",
    "--accept-lang=en-US,en",
    "--lang=en-US",
    "--autoplay-policy=no-user-gesture-required",
    "--mute-audio",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
]

# CDP settings for auto-attached workers / iframes.
AUTO_ATTACH = {"autoAttach": True, "waitForDebuggerOnStart": True, "flatten": True}
NET_ENABLE = {"maxTotalBufferSize": 50000000, "maxResourceBufferSize": 5000000}


def now_iso():
    return datetime.datetime.now().isoformat(timespec="seconds")


def redact(url):
    """Drop query strings (usher/gql URLs carry tokens and signatures) and shorten long
    token-like path segments (weaver playlist paths embed encoded tokens)."""
    url = REDACT_QUERY.sub("?…", url or "")
    m = re.match(r"^([a-z-]+://[^/]+)(/.*)?$", url)
    if not m or not m.group(2):
        return url
    segs = [(s[:12] + "…" + s[-8:]) if len(s) > 40 else s for s in m.group(2).split("/")]
    return m.group(1) + "/".join(segs)


# Playlist bodies saved by --dump-ads: attribute values named *-URL / *-URLS become host+path
# (no scheme, no query), other URLs keep scheme, host and path but lose the query string, and
# USER-IP outside DATERANGE lines is replaced. Everything else (all DATERANGE attributes) is kept.
_URL_ATTR = re.compile(r'(?<![A-Za-z0-9-])([A-Za-z0-9-]*-URLS?)=("[^"]*"|[^,\s]*)', re.I)
_URL_ANY = re.compile(r"https?://[^\s\"',]+", re.I)
_URL_QUERY = re.compile(r"(https?://[^\s\"'?]+)\?[^\s\"',]*", re.I)
_ENC_URL_QUERY = re.compile(r"(https?%3A%2F%2F(?:(?!%3F)[^\s\"',&])+)%3F[^\s\"',]*", re.I)


def _host_path(u):
    m = re.match(r"^https?://([^/?#\s]+)([^?#\s]*)", u, re.I)
    return (m.group(1) + m.group(2)) if m else ""


def _url_attr_value(m):
    inner = m.group(2)
    if inner.startswith('"') and inner.endswith('"') and len(inner) >= 2:
        inner = inner[1:-1]
    urls = [_host_path(u) for u in _URL_ANY.findall(inner)]
    if not urls:
        urls = [_host_path(u) for u in _URL_ANY.findall(urllib.parse.unquote(inner))]
    value = " ".join(u for u in urls if u) or "<no url, %d chars>" % len(inner)
    return '%s="%s"' % (m.group(1), value)


def redact_playlist(body):
    out = []
    for line in body.splitlines():
        if line.startswith("#"):
            line = _URL_ATTR.sub(_url_attr_value, line)
            if not line.startswith("#EXT-X-DATERANGE"):
                line = re.sub(r'(USER-IP=)("[^"]*"|[^,\s]*)', r'\1"<redacted>"', line)
        line = _URL_QUERY.sub(lambda m: m.group(1) + "?…", line)
        line = _ENC_URL_QUERY.sub(lambda m: m.group(1) + "%3F…", line)
        out.append(line)
    return "\n".join(out) + "\n"


def gql_ops_detail(body):
    """GQL post body -> [{operationName, variables: [keys]}] (no values)."""
    try:
        data = json.loads(body)
    except ValueError:
        return None
    out = []
    for op in (data if isinstance(data, list) else [data]):
        if isinstance(op, dict):
            v = op.get("variables")
            out.append({"operationName": op.get("operationName"),
                         "variables": sorted(v.keys()) if isinstance(v, dict) else None})
    return out


# --------------------------------------------------------------------------- CDP over a pipe
class CDPError(Exception):
    pass


class PipeCDP:
    """Minimal CDP client over --remote-debugging-pipe (fd 3 = commands in, fd 4 = replies out).

    With auto_attach=True every Target.attachedToTarget (workers, iframes of a session on which
    Target.setAutoAttach was called) is handled on a helper thread: Runtime/Log/Network are
    enabled on the new session, auto-attach is set recursively, then
    Runtime.runIfWaitingForDebugger releases the paused target. Those commands are
    fire-and-forget so the worker is not held up by the main thread."""

    def __init__(self, extra_args, headless, auto_attach=False):
        self.profile = tempfile.mkdtemp(prefix="tas-chrome-")
        cmd_r, self._cmd_w = os.pipe()     # we write, Chrome reads on fd 3
        self._resp_r, resp_w = os.pipe()   # Chrome writes on fd 4, we read
        args = [CHROME, "--user-data-dir=" + self.profile, "--remote-debugging-pipe",
                "--enable-unsafe-extension-debugging"] + QUIET_FLAGS + list(extra_args)
        if headless:
            args.append("--headless=new")
        args.append("about:blank")

        def child_fds():
            # Move both ends out of the way first (one of them may already be fd 3 or 4), then place
            # them on 3 and 4; dup2 leaves the copies inheritable. close_fds=False because pass_fds
            # would require fds 3 and 4 to be open in this process already (EBADF otherwise) and
            # would close the copies made here; Python's own fds are close-on-exec anyway.
            a = fcntl.fcntl(cmd_r, fcntl.F_DUPFD, 10)
            b = fcntl.fcntl(resp_w, fcntl.F_DUPFD, 10)
            os.dup2(a, 3)
            os.dup2(b, 4)

        self.proc = subprocess.Popen(args, close_fds=False, preexec_fn=child_fds,
                                     stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                     start_new_session=True)
        os.close(cmd_r)
        os.close(resp_w)
        self._next = 0
        self._lock = threading.Lock()
        self._wlock = threading.Lock()
        self._waiters = {}
        self.events = queue.Queue()
        self.stderr_tail = []
        self.auto_attach = auto_attach
        self.child_sessions = {}   # sessionId -> {type, url, parent, attached, detached}
        self._attach_q = queue.Queue()
        self._reader = threading.Thread(target=self._read_loop, daemon=True)
        self._reader.start()
        threading.Thread(target=self._stderr_loop, daemon=True).start()
        if auto_attach:
            threading.Thread(target=self._attach_loop, daemon=True).start()

    def _stderr_loop(self):
        for line in iter(self.proc.stderr.readline, b""):
            self.stderr_tail.append(line.decode("utf-8", "replace").rstrip())
            del self.stderr_tail[:-50]

    def _read_loop(self):
        buf = b""
        while True:
            try:
                chunk = os.read(self._resp_r, 65536)
            except OSError:
                break
            if not chunk:
                break
            buf += chunk
            while b"\0" in buf:
                raw, buf = buf.split(b"\0", 1)
                try:
                    msg = json.loads(raw.decode("utf-8"))
                except ValueError:
                    continue
                if "id" in msg:
                    with self._lock:
                        w = self._waiters.pop(msg["id"], None)
                    if w is not None:
                        w.put(msg)
                else:
                    msg["_t"] = time.time()
                    method = msg.get("method")
                    if self.auto_attach and method == "Target.attachedToTarget":
                        self._attach_q.put(msg)
                    elif method == "Target.detachedFromTarget":
                        info = self.child_sessions.get(msg.get("params", {}).get("sessionId"))
                        if info is not None:
                            info["detached"] = msg["_t"]
                    self.events.put(msg)
        self.events.put({"method": "_closed"})
        self._attach_q.put(None)

    def _attach_loop(self):
        while True:
            msg = self._attach_q.get()
            if msg is None:
                return
            p = msg.get("params", {})
            child = p.get("sessionId")
            info = p.get("targetInfo", {})
            self.child_sessions[child] = {"type": info.get("type"), "url": redact(info.get("url")),
                                          "parent": msg.get("sessionId"), "attached": msg["_t"]}
            try:
                self.post("Runtime.enable", {}, child)
                self.post("Log.enable", {}, child)
                self.post("Network.enable", NET_ENABLE, child)
                self.post("Target.setAutoAttach", AUTO_ATTACH, child)
                self.post("Runtime.runIfWaitingForDebugger", {}, child)
            except OSError:
                return

    def _write(self, msg):
        data = json.dumps(msg).encode("utf-8") + b"\0"
        with self._wlock:
            os.write(self._cmd_w, data)

    def post(self, method, params=None, session=None):
        """Send without waiting for the reply (the reply is dropped)."""
        with self._lock:
            self._next += 1
            mid = self._next
        msg = {"id": mid, "method": method, "params": params or {}}
        if session:
            msg["sessionId"] = session
        self._write(msg)

    def send(self, method, params=None, session=None, timeout=30):
        with self._lock:
            self._next += 1
            mid = self._next
            box = queue.Queue(maxsize=1)
            self._waiters[mid] = box
        msg = {"id": mid, "method": method, "params": params or {}}
        if session:
            msg["sessionId"] = session
        self._write(msg)
        try:
            reply = box.get(timeout=timeout)
        except queue.Empty:
            with self._lock:
                self._waiters.pop(mid, None)
            raise CDPError("%s timed out after %ss" % (method, timeout))
        if "error" in reply:
            raise CDPError("%s failed: %s" % (method, json.dumps(reply["error"])))
        return reply.get("result", {})

    def drain(self, seconds=0.0):
        """Return events received so far (waiting up to `seconds` for more)."""
        out = []
        end = time.time() + seconds
        while True:
            left = end - time.time()
            try:
                out.append(self.events.get(timeout=max(0.0, left)) if left > 0 else self.events.get_nowait())
            except queue.Empty:
                break
        return out

    def evaluate(self, session, expression, await_promise=True, timeout=30):
        r = self.send("Runtime.evaluate", {"expression": expression, "awaitPromise": await_promise,
                                           "returnByValue": True}, session=session, timeout=timeout)
        if r.get("exceptionDetails"):
            raise CDPError("evaluate threw: " + json.dumps(r["exceptionDetails"].get("exception", {}).get("description")
                                                           or r["exceptionDetails"].get("text")))
        return r.get("result", {}).get("value")

    def close(self):
        try:
            self.send("Browser.close", timeout=5)
        except Exception:  # noqa: BLE001
            pass
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
                self.proc.wait(timeout=5)
            except Exception:  # noqa: BLE001
                try:
                    os.killpg(self.proc.pid, signal.SIGKILL)
                except Exception:  # noqa: BLE001
                    pass
        for fd in (self._cmd_w, self._resp_r):
            try:
                os.close(fd)
            except OSError:
                pass
        shutil.rmtree(self.profile, ignore_errors=True)


# --------------------------------------------------------------------------- helpers
def attach(cdp, target_id):
    return cdp.send("Target.attachToTarget", {"targetId": target_id, "flatten": True})["sessionId"]


def open_page(cdp, url):
    tid = cdp.send("Target.createTarget", {"url": "about:blank"})["targetId"]
    sid = attach(cdp, tid)
    for m in ("Runtime.enable", "Log.enable", "Page.enable"):
        cdp.send(m, session=sid)
    cdp.send("Page.navigate", {"url": url}, session=sid)
    return tid, sid


def _stack_urls(st):
    return [f.get("url") for f in (st or {}).get("callFrames", []) if f.get("url")][:8]


def attribute_problem(p):
    """'extension', 'extension?' (worker blob frame: the extension's worker wrapper is a blob
    URL; Twitch's own worker code comes from static.twitchcdn.net) or 'twitch'."""
    blob = " ".join([p.get("text") or "", p.get("url") or ""] + p.get("stack", []))
    if "[TAS]" in blob or "chrome-extension://" in blob or "main-world.js" in blob or "isolated-world.js" in blob:
        return "extension"
    top = (p.get("stack") or [p.get("url") or ""])[0] or ""
    if p.get("session_type") == "worker" and top.startswith("blob:"):
        return "extension?"
    return "twitch"


def collect_problems(events, sessions, session_types=None):
    """Console errors / warnings / exceptions from the given sessions (None = all)."""
    out = []
    for e in events:
        sid = e.get("sessionId")
        if sessions is not None and sid not in sessions:
            continue
        m, p = e.get("method"), e.get("params", {})
        item = None
        if m == "Runtime.exceptionThrown":
            d = p.get("exceptionDetails", {})
            item = {"kind": "exception", "text": (d.get("exception") or {}).get("description") or d.get("text"),
                    "url": d.get("url"), "stack": _stack_urls(d.get("stackTrace"))}
        elif m == "Runtime.consoleAPICalled" and p.get("type") in ("error", "warning", "assert"):
            item = {"kind": "console." + p["type"],
                    "text": " ".join(str(a.get("value", a.get("description", ""))) for a in p.get("args", [])),
                    "stack": _stack_urls(p.get("stackTrace"))}
        elif m == "Log.entryAdded" and p.get("entry", {}).get("level") == "error":
            item = {"kind": "log.error", "text": p["entry"].get("text"), "url": p["entry"].get("url"),
                    "stack": _stack_urls(p["entry"].get("stackTrace"))}
        if item is None:
            continue
        item["text"] = (item.get("text") or "")[:600]
        if item.get("url"):
            item["url"] = redact(item["url"])
        item["stack"] = [redact(u) for u in item.get("stack", [])]
        item["session_type"] = (session_types or {}).get(sid, "page")
        item["source"] = attribute_problem(item)
        if "ERR_BLOCKED_BY_CLIENT" in item["text"]:
            item["source"] = "blocked-by-extension"
        out.append(item)
    return out


def find_sw_target(cdp, ext_id, timeout=15):
    end = time.time() + timeout
    while time.time() < end:
        for t in cdp.send("Target.getTargets").get("targetInfos", []):
            if t.get("type") == "service_worker" and t.get("url", "").startswith("chrome-extension://%s/" % ext_id):
                return t
        time.sleep(0.3)
    return None


def load_extension(cdp, path=None):
    return cdp.send("Extensions.loadUnpacked", {"path": path or ROOT}, timeout=60)["id"]


def results_dir(tag):
    d = os.path.join(ROOT, "results", datetime.datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + tag)
    os.makedirs(d, exist_ok=True)
    return d


def write_reports(outdir, report, md_lines):
    with open(os.path.join(outdir, "report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    with open(os.path.join(outdir, "report.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(md_lines) + "\n")


# --------------------------------------------------------------------------- smoke
SW_STATE_JS = """
(async () => {
  const scripts = await chrome.scripting.getRegisteredContentScripts();
  const rulesets = await chrome.declarativeNetRequest.getEnabledRulesets();
  const s = (await chrome.storage.local.get('settings')).settings || null;
  const m = chrome.runtime.getManifest();
  return { version: m.version,
           scripts: scripts.map(x => ({ id: x.id, world: x.world, runAt: x.runAt, allFrames: x.allFrames,
                                        persist: x.persistAcrossSessions, files: (x.js || []).length + (x.css || []).length })),
           manifestScripts: (m.content_scripts || []).map(c => ({ world: c.world || 'ISOLATED', js: c.js || [],
                                                                  runAt: c.run_at, allFrames: !!c.all_frames })),
           rulesets, enabled: s && s.enabled };
})()
"""

# Scam shield in-page features on by default (src/shared/scamshield.js scriptPlan).
SCAM_SCRIPTS = ["ss-clickfix", "ss-guard", "ss-wallet"]
GENERAL_SCRIPTS = ["as-clickguard", "as-css-ads", "as-css-ads-exc", "as-css-ads-top", "as-css-cookies", "as-css-cookies-exc", "as-css-popunder",
                   "as-css-youtube", "as-gpc", "as-scriptlets", "as-site"]
DEFAULT_RULESETS = ["ads_1", "ads_curated", "ads_surrogates", "client_ads", "cookie_strip", "cookies_1", "gpc", "privacy_1", "privacy_curated",
                    "privacy_surrogates", "removeparam", "unwrap", "youtube"]

# chrome.declarativeNetRequest.testMatchOutcome (unpacked + declarativeNetRequestFeedback only):
# which static rulesets a request would match. No request is sent.
DNR_TEST_JS = """
(async () => {
  const cases = %s;
  const out = {};
  for (const [name, req] of Object.entries(cases)) {
    try {
      const r = await chrome.declarativeNetRequest.testMatchOutcome(req);
      out[name] = r.matchedRules.map(m => m.rulesetId);
    } catch (e) { out[name] = 'error: ' + e.message; }
  }
  return out;
})()
"""

SET_BLOCKING_JS = """
(async () => {
  const cur = (await chrome.storage.local.get('blocking')).blocking || {};
  await chrome.storage.local.set({ blocking: Object.assign({}, cur, %s) });
  return true;
})()
"""

SET_ENABLED_JS = """
(async () => {
  const cur = (await chrome.storage.local.get('settings')).settings || {};
  await chrome.storage.local.set({ settings: Object.assign({}, cur, { enabled: %s }) });
  return true;
})()
"""

# Source files of the MAIN-world bundle, in order (must match tools/build.py "build/main-world.js").
MAIN_FILES = [
    "src/config.js", "src/shared/settings.js", "src/shared/logger.js", "src/shared/frame.js",
    "src/core/m3u8.js", "src/core/gql.js", "src/core/processor.js", "src/worker/worker-main.js",
    "src/core/worker-source.js", "src/page/health.js", "src/page/autorefresh.js", "src/page/page.js",
]
MAIN_BUNDLE = "build/main-world.js"

WORKER_SELFTEST_JS = """
(async () => {
  const ns = window.__TAS__;
  const parts = { m3u8Factory: ns.m3u8Factory, processorFactory: ns.processorFactory,
                  loggerFactory: ns.loggerFactory, workerMain: ns.workerMain };
  const original = `
    self.addEventListener('message', async (e) => {
      if (e.data !== 'go') return;
      // A non-Twitch URL goes through the hook to the real fetch (data: URL, no network).
      const r = await fetch('data:text/plain,hello');
      postMessage({ fetchHooked: !String(self.fetch).includes('[native code]'), originalRan: true,
                    dataFetch: await r.text() });
    });`;
  const src = ns.buildWorkerSource(parts, ns.config, { settings: ns.settings.defaults(), degraded: [] }, original);
  const blank = Uint8Array.from(atob(ns.config.blankTsBase64), c => c.charCodeAt(0)).length;
  const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  const res = await new Promise((resolve) => {
    const t = setTimeout(() => resolve({ timeout: true }), 5000);
    w.onmessage = (e) => { if (e.data && e.data.originalRan) { clearTimeout(t); resolve(e.data); } };
    w.onerror = (e) => { clearTimeout(t); resolve({ error: String(e.message) }); };
    w.postMessage('go');
  });
  w.terminate();
  return Object.assign({ blankBytes: blank, sourceLength: src.length }, res);
})()
"""

PAGE_HOOKS_JS = """
(async () => {
  const fetchReplaced = !String(window.fetch).includes('[native code]');
  const workerSubclass = Object.getPrototypeOf(window.Worker) !== Function.prototype &&
                         String(Object.getPrototypeOf(window.Worker)).includes('[native code]');
  const w = new Worker(URL.createObjectURL(new Blob(['postMessage(42)'], { type: 'text/javascript' })));
  const reply = await new Promise((resolve) => {
    const t = setTimeout(() => resolve('timeout'), 5000);
    w.onmessage = (e) => { clearTimeout(t); resolve(e.data); };
    w.onerror = (e) => { clearTimeout(t); resolve('error: ' + e.message); };
  });
  w.terminate();
  return { fetchReplaced, workerSubclass, plainWorkerReply: reply, namespaceGone: !('__TAS__' in window) };
})()
"""


def manifest_content_scripts():
    """Content scripts declared in manifest.json (Python side), with file existence."""
    with open(os.path.join(ROOT, "manifest.json"), encoding="utf-8") as f:
        man = json.load(f)
    out = []
    for c in man.get("content_scripts", []):
        js = c.get("js", [])
        out.append({"world": c.get("world", "ISOLATED"), "js": js, "run_at": c.get("run_at"),
                    "all_frames": c.get("all_frames", False),
                    "missing": [p for p in js if not os.path.isfile(os.path.join(ROOT, p))]})
    return out


def serve_local_page(html):
    """Serve one HTML page on 127.0.0.1 (random port) from a temporary folder; returns (url, stop)."""
    import http.server
    import socketserver
    d = tempfile.mkdtemp(prefix="adshield-smoke-page-")
    with open(os.path.join(d, "index.html"), "w", encoding="utf-8") as fh:
        fh.write(html)

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=d, **kw)

        def log_message(self, *a):
            pass

    class Server(socketserver.ThreadingTCPServer):
        daemon_threads = True  # an idle preconnect socket must not block shutdown()

    httpd = Server(("127.0.0.1", 0), Quiet)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return "http://127.0.0.1:%d/index.html" % httpd.server_address[1], httpd.shutdown


def first_simple_selector(selectors):
    for x in selectors:
        if re.match(r"^[#.]-?[A-Za-z_][A-Za-z0-9_-]*$", x):
            return x
    return None


def element_html(sel, label):
    attr = 'id="%s"' % sel[1:] if sel.startswith("#") else 'class="%s"' % sel[1:]
    return '<div %s data-t="%s">x</div>' % (attr, label)


# Mirrors src/popup/popup.js startPicker: the one-time save token (src/shared/pickertoken.js) goes
# into the picker's isolated world and into chrome.storage.session, bound to the documentId.
PICKER_INJECT_JS = """
(async () => {
  const PT = self.__TAS__.pickerToken;
  const tabs = await chrome.tabs.query({ url: %s });
  if (!tabs.length) return 'no tab';
  const tabId = tabs[0].id;
  const target = { tabId, frameIds: [0] };
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const now = Date.now();
  const first = PT.create(bytes, null, now);
  const res = await chrome.scripting.executeScript({ target, func: (m, t) => {
    globalThis.__as_picker_mode__ = m;
    globalThis.__as_picker_token__ = t;
  }, args: ['pick', first.token] });
  await chrome.storage.session.set({ [PT.key(tabId)]: PT.create(bytes, res[0].documentId, now) });
  await chrome.scripting.executeScript({ target, files: ['src/shared/selector.js', 'src/shared/pickerguard.js', 'src/content/picker.js'] });
  return tabId;
})()
"""


def picker_check(cdp, sw_sid, sessions, check, report):
    """Element picker end to end on a 127.0.0.1 page: inject it the way the popup does, click an
    element with trusted CDP mouse events, press Enter (= Hide), then check "My filters" storage,
    that the element is hidden, and that it is hidden again after a reload (as-page path)."""
    page = ('<!doctype html><title>p</title><link rel="icon" href="data:,">'
            '<div class="wrap"><div id="pick-me" class="promo-box" style="width:200px;height:80px">ad</div></div>'
            '<p data-t="keep">keep</p>')
    url, stop = serve_local_page(page)
    try:
        _, sid = open_page(cdp, url)
        sessions.add(sid)
        time.sleep(1.5)
        tab = cdp.evaluate(sw_sid, PICKER_INJECT_JS % json.dumps(url))
        time.sleep(0.5)
        r = cdp.evaluate(sid, "(() => { const r = document.getElementById('pick-me').getBoundingClientRect();"
                              " return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()")
        for typ in ("mouseMoved", "mousePressed", "mouseReleased"):
            cdp.send("Input.dispatchMouseEvent", {"type": typ, "x": r["x"], "y": r["y"], "button": "left",
                                                  "clickCount": 0 if typ == "mouseMoved" else 1}, session=sid)
        time.sleep(0.5)
        for typ in ("keyDown", "keyUp"):
            cdp.send("Input.dispatchKeyEvent", {"type": typ, "key": "Enter", "code": "Enter",
                                                "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 13}, session=sid)
        time.sleep(2.0)
        stored = cdp.evaluate(sw_sid, "chrome.storage.local.get('userFilters').then(r => r.userFilters || null)")
        vis = cdp.evaluate(sid, "({ picked: getComputedStyle(document.getElementById('pick-me')).display,"
                                " keep: getComputedStyle(document.querySelector('[data-t=keep]')).display,"
                                " inline: document.getElementById('pick-me').style.display,"
                                " pickerGone: !document.querySelector('as-picker') })")
        cdp.send("Page.reload", {}, session=sid)
        time.sleep(2.5)
        again = cdp.evaluate(sid, "getComputedStyle(document.getElementById('pick-me')).display")
    finally:
        stop()
    cdp.evaluate(sw_sid, "chrome.storage.local.set({ userFilters: {} }).then(() => true)")
    report["picker"] = {"tab": tab, "stored": stored, "display": vis, "afterReload": again}
    check("element picker: click + Enter saves '127.0.0.1###pick-me', hides it now and after a reload",
          stored == {"127.0.0.1": ["#pick-me"]} and vis and vis.get("picked") == "none" and vis.get("keep") == "block"
          and vis.get("inline") == "" and vis.get("pickerGone") and again == "none", report["picker"])


def removeparam_live(cdp, sessions, check, report):
    """A real navigation (example.com, IANA's reserved example domain): the tracking parameters are
    gone from the address the page ends up at, the other parameter is kept."""
    start = "https://example.com/?utm_source=x&fbclid=y&keep=1"
    _, sid = open_page(cdp, start)
    sessions.add(sid)
    final = None
    for _ in range(40):
        time.sleep(0.25)
        try:
            final = cdp.evaluate(sid, "document.readyState === 'complete' ? location.href : null")
        except CDPError:
            final = None
        if final and final != "about:blank":
            break
    report["removeparam_live"] = {"start": start, "final": final}
    check("removeparam live: %s ends at https://example.com/?keep=1" % start, final == "https://example.com/?keep=1", final)


def run_smoke(args):
    checks = []

    def check(name, ok, detail=""):
        checks.append({"name": name, "ok": bool(ok), "detail": detail})
        print("  %s %s%s" % ("PASS" if ok else "FAIL", name, (" - " + str(detail)) if detail else ""))

    cdp = PipeCDP([], headless=not args.headed)
    report = {"mode": "smoke", "started": now_iso(), "chrome": None, "checks": checks, "problems": []}
    try:
        report["chrome"] = cdp.send("Browser.getVersion").get("product")
        print("Chrome:", report["chrome"])
        cdp.send("Target.setDiscoverTargets", {"discover": True})

        mcs = manifest_content_scripts()
        report["manifest_content_scripts"] = mcs
        worlds = sorted(c["world"] for c in mcs)
        check("manifest declares MAIN + ISOLATED content scripts at document_start, all frames",
              worlds == ["ISOLATED", "MAIN"] and all(c["run_at"] == "document_start" and c["all_frames"] for c in mcs),
              [(c["world"], c["js"]) for c in mcs])
        check("manifest content-script files exist", mcs and not any(c["missing"] for c in mcs),
              [m for c in mcs for m in c["missing"]] or "ok")

        try:
            ext_id = load_extension(cdp)
        except CDPError as e:
            check("Extensions.loadUnpacked", False, str(e))
            raise
        check("Extensions.loadUnpacked", True, ext_id)

        sw = find_sw_target(cdp, ext_id)
        check("service worker running", sw is not None, sw and sw.get("url"))
        sessions = set()
        if sw:
            sw_sid = attach(cdp, sw["targetId"])
            sessions.add(sw_sid)
            cdp.send("Runtime.enable", session=sw_sid)
            cdp.send("Log.enable", session=sw_sid)
            st = None
            for _ in range(20):  # install handling (settings defaults, ruleset sync) is asynchronous
                st = cdp.evaluate(sw_sid, SW_STATE_JS)
                if st and len(st.get("scripts") or []) == len(GENERAL_SCRIPTS) + len(SCAM_SCRIPTS) and st.get("rulesets") and st.get("enabled") is not None:
                    break
                time.sleep(0.25)
            report["sw_state_initial"] = st
            check("manifest version %s" % EXPECTED_VERSION, st and st.get("version") == EXPECTED_VERSION, st and st.get("version"))
            ids = sorted(s["id"] for s in st.get("scripts", []) if not s["id"].startswith("ss-")) if st else None
            check("only the general content scripts are registered (Twitch ones are static in manifest.json)",
                  ids == GENERAL_SCRIPTS, ids)
            ss_ids = sorted(s["id"] for s in st.get("scripts", []) if s["id"].startswith("ss-")) if st else None
            check("Scam shield in-page scripts registered (default features)", ss_ids == SCAM_SCRIPTS, ss_ids)
            loaded = sorted(c["world"] for c in (st or {}).get("manifestScripts", []))
            check("loaded extension reports MAIN + ISOLATED manifest content scripts", loaded == ["ISOLATED", "MAIN"], loaded)
            check("default rulesets: client_ads + general", st and sorted(st.get("rulesets") or []) == DEFAULT_RULESETS,
                  st and st.get("rulesets"))
            with open(os.path.join(ROOT, "rules", "cookie_strip.json"), encoding="utf-8") as fh:
                strip_host = json.load(fh)[0]["condition"]["requestDomains"][0]
            cases = {
                "ad": {"url": "https://securepubads.g.doubleclick.net/tag/js/gpt.js", "type": "script", "initiator": "https://example.com"},
                "tracker": {"url": "https://www.google-analytics.com/analytics.js", "type": "script", "initiator": "https://example.com"},
                "cookie": {"url": "https://%s/p" % strip_host, "type": "image", "initiator": "https://example.com"},
                "plain": {"url": "https://example.com/style.css", "type": "stylesheet", "initiator": "https://example.com"},
                "curated_ad": {"url": "https://ads.tiktok.com/i18n/pixel/events.js", "type": "script", "initiator": "https://example.com"},
                "curated_tracker": {"url": "https://kochava.com/v1/cpi/click", "type": "xmlhttprequest", "initiator": "https://example.com"},
                "curated_first_party": {"url": "https://ads.tiktok.com/i18n/pixel/events.js", "type": "script", "initiator": "https://www.tiktok.com"},
                "curated_never": {"url": "https://cmp.quantcast.com/choice.js", "type": "script", "initiator": "https://example.com"},
            }
            dnr = cdp.evaluate(sw_sid, DNR_TEST_JS % json.dumps(cases))
            report["dnr_test"] = dnr
            check("testMatchOutcome: ad, tracker and tracking-cookie requests match; a plain request does not",
                  dnr and any(x in ("ads_1", "privacy_1", "ads_surrogates") for x in dnr.get("ad", []))
                  and any(x in ("privacy_1", "privacy_surrogates") for x in dnr.get("tracker", []))
                  and len(dnr.get("cookie", [])) > 0 and dnr.get("plain") == [], dnr)
            rp = cdp.evaluate(sw_sid, DNR_TEST_JS % json.dumps({
                "page_utm": {"url": "https://example.com/?utm_source=x&keep=1", "type": "main_frame"},
                "frame_fbclid": {"url": "https://example.org/embed?a=1&fbclid=z", "type": "sub_frame", "initiator": "https://example.com"},
                "lookalike": {"url": "https://example.com/?keep=1&xutm_source=1&UTM_SOURCE=2", "type": "main_frame"},
                "script_utm": {"url": "https://example.com/a.js?utm_source=x", "type": "script", "initiator": "https://example.com"},
                "ad_click": {"url": "https://www.googleadservices.com/pagead/aclk?gclid=1", "type": "main_frame"}}))
            report["dnr_test_removeparam"] = rp
            check("testMatchOutcome: removeparam fires on pages/frames with a listed parameter only (not look-alikes, scripts, ad-click redirectors)",
                  rp and rp.get("page_utm") == ["removeparam"] and rp.get("frame_fbclid") == ["removeparam"]
                  and "removeparam" not in rp.get("lookalike", ["removeparam"]) and "removeparam" not in rp.get("script_utm", ["removeparam"])
                  and "removeparam" not in rp.get("ad_click", ["removeparam"]), rp)
            check("testMatchOutcome: curated hosts blocked third-party only; [never] host (excluded) not blocked by them",
                  dnr and "ads_curated" in dnr.get("curated_ad", []) and "privacy_curated" in dnr.get("curated_tracker", [])
                  and "ads_curated" not in dnr.get("curated_first_party", [])
                  and not any(x in ("ads_curated", "privacy_curated") for x in dnr.get("curated_never", [])), dnr)

            cdp.evaluate(sw_sid, SET_ENABLED_JS % "false")
            off = None
            for _ in range(20):
                time.sleep(0.25)
                off = cdp.evaluate(sw_sid, SW_STATE_JS)
                if off and not off["rulesets"]:
                    break
            report["sw_state_disabled"] = off
            check("switching OFF disables rulesets (and registers no scripts)", off and not off["scripts"] and not off["rulesets"],
                  off and {"scripts": len(off["scripts"]), "rulesets": off["rulesets"]})
            cdp.evaluate(sw_sid, SET_ENABLED_JS % "true")
            on = None
            for _ in range(20):
                time.sleep(0.25)
                on = cdp.evaluate(sw_sid, SW_STATE_JS)
                if on and len(on["rulesets"]) == len(DEFAULT_RULESETS) and len(on["scripts"]) == len(GENERAL_SCRIPTS) + len(SCAM_SCRIPTS):
                    break
            check("switching ON enables the rulesets, general and Scam shield scripts again",
                  on and sorted(x["id"] for x in on["scripts"]) == sorted(GENERAL_SCRIPTS + SCAM_SCRIPTS) and sorted(on["rulesets"]) == DEFAULT_RULESETS,
                  on and {"scripts": len(on["scripts"]), "rulesets": on["rulesets"]})

        base = "chrome-extension://%s/" % ext_id
        _, popup_sid = open_page(cdp, base + "src/popup/popup.html")
        sessions.add(popup_sid)
        time.sleep(2.0)
        popup = cdp.evaluate(popup_sid, "({ site: document.getElementById('site-detail').textContent,"
                                        " enabled: document.getElementById('enabled').checked,"
                                        " rows: document.querySelectorAll('tbody tr').length,"
                                        " version: document.getElementById('version').textContent })")
        report["popup"] = popup
        check("popup renders", popup and popup["rows"] == 5 and popup["site"] != "", popup)

        _, opt_sid = open_page(cdp, base + "src/options/options.html")
        sessions.add(opt_sid)
        time.sleep(2.0)
        opts = cdp.evaluate(opt_sid, "({ toggles: document.querySelectorAll('input[data-key]').length,"
                                     " btoggles: document.querySelectorAll('input[data-bkey]').length,"
                                     " lists: document.querySelectorAll('#lists tr').length,"
                                     " order: document.getElementById('playerTypes').value })")
        report["options"] = opts
        check("options page renders", opts and opts["toggles"] == 7 and opts["btoggles"] == 9 and opts["lists"] == 3
              and opts["order"].split("\n")[0] == "embed", opts)
        bad = cdp.evaluate(opt_sid, "(() => { document.getElementById('playerTypes').value = 'autoplay\\nbogus';"
                                    " document.getElementById('pt-save').click();"
                                    " return document.querySelectorAll('#pt-errors li').length; })()")
        check("options rejects an invalid playerType list", bad and bad >= 2, "%s error(s) shown" % bad)
        uf = cdp.evaluate(opt_sid, "(() => { document.getElementById('userfilters').value = '##.global\\nexample.com##.ok\\nexample.com##div:bogus-pseudo';"
                                   " document.getElementById('uf-save').click();"
                                   " return [...document.querySelectorAll('#uf-errors li')].map(li => li.textContent); })()")
        check("options 'My filters' rejects a line without a site and invalid CSS", uf and len(uf) == 2
              and uf[0].startswith("Line 1") and uf[1].startswith("Line 3"), uf)

        # General blocking on a real http page served from 127.0.0.1 (no outside traffic): the
        # registered generic CSS hides an EasyList ad element and a cookie-list element, a plain
        # element stays visible, and the page script did not wake the background: 127.0.0.1 has no
        # site data, so since 1513b5f it skips the hello (no 'page:' entry in storage.session).
        with open(os.path.join(ROOT, "rules", "cosmetic", "generic.json"), encoding="utf-8") as fh:
            gen = json.load(fh)
        ad_sel, ck_sel = first_simple_selector(gen["ads"]), first_simple_selector(gen["cookies"])
        page_url, stop_page = serve_local_page("<!doctype html><title>t</title><link rel=\"icon\" href=\"data:,\">" + element_html(ad_sel, "ad")
                                               + element_html(ck_sel, "cookie") + '<div data-t="plain">x</div>')
        try:
            _, gp_sid = open_page(cdp, page_url)
            sessions.add(gp_sid)
            time.sleep(2.5)
            vis = cdp.evaluate(gp_sid, "Object.fromEntries([...document.querySelectorAll('[data-t]')]"
                                       ".map(e => [e.dataset.t, getComputedStyle(e).display]))")
        finally:
            stop_page()
        report["cosmetic_page"] = {"selectors": [ad_sel, ck_sel], "display": vis}
        check("generic cosmetic CSS hides an ad and a cookie-banner element, plain element visible",
              vis and vis.get("ad") == "none" and vis.get("cookie") == "none" and vis.get("plain") == "block", vis)
        if sw:
            pages = cdp.evaluate(sw_sid, "chrome.storage.session.get(null).then(o => Object.keys(o).filter(k => k.startsWith('page:')).length)")
            check("page script skips the background hello on a site without site data", pages == 0, pages)
            cdp.evaluate(sw_sid, SET_BLOCKING_JS % json.dumps({"trackers": False, "allowlist": ["allowed.example"]}))
            dnr2 = None
            for _ in range(20):
                time.sleep(0.25)
                dnr2 = cdp.evaluate(sw_sid, DNR_TEST_JS % json.dumps({
                    "cookie": cases["cookie"],
                    "allowlisted": {"url": "https://allowed.example/", "type": "main_frame"},
                    "allowlisted_utm": {"url": "https://allowed.example/?utm_source=x", "type": "main_frame"}}))
                if dnr2 and dnr2.get("cookie") == ["cookie_strip"] and dnr2.get("allowlisted"):
                    break
            report["dnr_test_trackers_off"] = dnr2
            check("trackers off: tracker request only gets its cookies stripped; allowlist rule matches (and outranks removeparam)",
                  dnr2 and dnr2.get("cookie") == ["cookie_strip"] and dnr2.get("allowlisted") == ["_dynamic"]
                  and dnr2.get("allowlisted_utm") == ["_dynamic"], dnr2)
            cdp.evaluate(sw_sid, SET_BLOCKING_JS % json.dumps({"trackers": True, "allowlist": [], "autoRejectCookies": True}))
            ac = None
            for _ in range(20):
                time.sleep(0.25)
                ac = cdp.evaluate(sw_sid, SW_STATE_JS)
                if ac and "as-autoconsent" in [x["id"] for x in ac["scripts"]]:
                    break
            check("auto-reject on registers the autoconsent content script",
                  ac and "as-autoconsent" in [x["id"] for x in ac["scripts"]], ac and [x["id"] for x in ac["scripts"]])
            # A page load with autoconsent running (init/rules round trip); errors show up in the
            # final console check. No consent pop-up here, so nothing is clicked.
            page_url2, stop_page2 = serve_local_page('<!doctype html><title>t</title><link rel="icon" href="data:,"><p>x</p>')
            try:
                _, ac_sid = open_page(cdp, page_url2)
                sessions.add(ac_sid)
                time.sleep(3.0)
            finally:
                stop_page2()
            cdp.evaluate(sw_sid, SET_BLOCKING_JS % json.dumps({"autoRejectCookies": False}))
            picker_check(cdp, sw_sid, sessions, check, report)
            removeparam_live(cdp, sessions, check, report)

        # Page-script self-test on about:blank (no network): the MAIN-world files load, the
        # generated worker source runs in a real Chrome worker with fetch hooked, and after
        # page.js window.fetch / window.Worker are replaced while non-Twitch workers still work.
        _, blank_sid = open_page(cdp, "about:blank")
        sessions.add(blank_sid)
        time.sleep(0.5)
        for f in MAIN_FILES[:-1]:
            with open(os.path.join(ROOT, f), encoding="utf-8") as fh:
                cdp.evaluate(blank_sid, fh.read(), await_promise=False)
        built = cdp.evaluate(blank_sid, WORKER_SELFTEST_JS, timeout=20)
        report["worker_selftest"] = built
        check("generated worker source runs in a real worker with fetch hooked",
              built and built.get("fetchHooked") and built.get("originalRan") and built.get("blankBytes") == 188, built)
        with open(os.path.join(ROOT, MAIN_FILES[-1]), encoding="utf-8") as fh:
            cdp.evaluate(blank_sid, fh.read(), await_promise=False)
        hooks = cdp.evaluate(blank_sid, PAGE_HOOKS_JS, timeout=20)
        report["page_hooks"] = hooks
        check("page.js replaces fetch and Worker; other workers unaffected; namespace removed",
              hooks and hooks.get("fetchReplaced") and hooks.get("workerSubclass") and hooks.get("plainWorkerReply") == 42
              and hooks.get("namespaceGone"), hooks)

        # The same with the built bundle that manifest.json actually injects.
        bundle_path = os.path.join(ROOT, MAIN_BUNDLE)
        if os.path.isfile(bundle_path):
            _, bundle_sid = open_page(cdp, "about:blank")
            sessions.add(bundle_sid)
            time.sleep(0.5)
            with open(bundle_path, encoding="utf-8") as fh:
                cdp.evaluate(bundle_sid, fh.read(), await_promise=False)
            bh = cdp.evaluate(bundle_sid, PAGE_HOOKS_JS, timeout=20)
            report["bundle_hooks"] = bh
            check("%s replaces fetch and Worker; other workers unaffected" % MAIN_BUNDLE,
                  bh and bh.get("fetchReplaced") and bh.get("workerSubclass") and bh.get("plainWorkerReply") == 42
                  and bh.get("namespaceGone"), bh)
        else:
            check("%s exists (run tools/build.py)" % MAIN_BUNDLE, False)

        time.sleep(0.5)
        problems = collect_problems(cdp.drain(0.5), sessions)
        report["problems"] = problems
        check("no console errors / exceptions in extension pages and service worker", not problems,
              [p["text"][:200] for p in problems[:5]])
    except Exception as e:  # noqa: BLE001
        report["error"] = "%s: %s" % (type(e).__name__, e)
        report["chrome_stderr_tail"] = cdp.stderr_tail[-15:]
        print("ERROR:", report["error"])
    finally:
        cdp.close()
    ok = bool(checks) and all(c["ok"] for c in checks) and "error" not in report
    report["result"] = "PASS" if ok else "FAIL"
    report["finished"] = now_iso()
    outdir = results_dir("smoke")
    md = ["# Smoke test %s" % report["started"], "", "Chrome: %s" % report["chrome"], "", "| Check | Result | Detail |", "|---|---|---|"]
    for c in checks:
        md.append("| %s | %s | %s |" % (c["name"], "PASS" if c["ok"] else "FAIL", str(c["detail"]).replace("|", "/")[:200]))
    if "error" in report:
        md += ["", "Error: `%s`" % report["error"]]
    md += ["", "**Result: %s**" % report["result"]]
    write_reports(outdir, report, md)
    print("SMOKE %s  (%s)" % (report["result"], os.path.relpath(outdir, ROOT)))
    return 0 if ok else 1


# --------------------------------------------------------------------------- live: ad markers
def load_ad_markers():
    """Ad-marker strings the extension uses, read from src/config.js (adMarkers,
    adDaterangeClasses, adSegmentTitlePrefixes). The fallback is a copy of config.js as of
    2026-11-11. 'twitch-trigger' DATERANGE is in every live playlist and is NOT an ad."""
    fallback = {"adMarkers": ["stitched-ad", "EXT-X-CUE-OUT", "twitch-stitched", 'EXT-X-DATERANGE:CLASS="twitch-maf-ad"'],
                "adDaterangeClasses": ["twitch-stitched-ad", "twitch-maf-ad"],
                "adSegmentTitlePrefixes": ["Amazon"]}
    out = {"source": "src/config.js"}
    try:
        with open(CONFIG_JS, encoding="utf-8") as f:
            src = f.read()
    except OSError:
        src = ""
    for key, fb in fallback.items():
        m = re.search(key + r"\s*:\s*\[(.*?)\]", src, re.S)
        vals = re.findall(r"'([^']*)'", m.group(1)) if m else []
        if not vals:
            vals = fb
            out["source"] = "fallback (config.js not parsed)"
        out[key] = vals
    return out


AD_MARKERS = load_ad_markers()
INFO_MARKERS = ["X-TV-TWITCH-AD", "twitch-ad-quartile", "twitch-trigger"]


def scan_playlist(body):
    """Count ad marker lines in an m3u8 body. Returns a dict of counts only."""
    master = "#EXT-X-STREAM-INF" in body
    res = {"master": master, "bytes": len(body), "ad_lines": 0, "ad_segments": 0, "segments": 0,
           "non_live_segments": 0, "non_live_titled": 0, "hits": {}, "info": {}, "maf_ad": False, "stitched": False}
    if master:
        return res
    classes = AD_MARKERS["adDaterangeClasses"]
    prefixes = AD_MARKERS["adSegmentTitlePrefixes"]
    for line in body.splitlines():
        hit = [mk for mk in AD_MARKERS["adMarkers"] if mk in line]
        if line.startswith("#EXT-X-DATERANGE"):
            cm = re.search(r'CLASS="([^"]*)"', line)
            if cm and cm.group(1) in classes:
                hit.append("CLASS=" + cm.group(1))
        if hit:
            res["ad_lines"] += 1
            for h in set(hit):
                res["hits"][h] = res["hits"].get(h, 0) + 1
        for mk in INFO_MARKERS:
            if mk in line:
                res["info"][mk] = res["info"].get(mk, 0) + 1
        if line.startswith("#EXTINF"):
            res["segments"] += 1
            title = line.split(",", 1)[1] if "," in line else ""
            if any(title.startswith(p) for p in prefixes):
                res["ad_segments"] += 1
            if title.strip() != "live":
                res["non_live_segments"] += 1
                if title.strip():  # VOD segments have no title; only a non-empty, non-"live" one is an ad sign
                    res["non_live_titled"] += 1
    res["has_ad"] = res["ad_lines"] > 0 or res["ad_segments"] > 0
    # Client-side (CSAI) ad: DATERANGE CLASS="twitch-maf-ad" over live segments. Server-side
    # (stitched) ad: "stitched" markers or segment titles other than "live" (Amazon|.., FT|n-n-n, ...).
    res["maf_ad"] = "twitch-maf-ad" in body
    res["stitched"] = "stitched" in body or res["non_live_titled"] > 0
    return res


def ad_dump_kinds(body, scan):
    """Why a media playlist counts as ad evidence for --dump-ads ([] = clean)."""
    kinds = []
    if "twitch-maf-ad" in body:
        kinds.append("maf")
    if "stitched" in body:
        kinds.append("stitched")
    if "X-TV-TWITCH-AD" in body:
        kinds.append("xtvad")
    if scan.get("non_live_titled"):
        kinds.append("nonlive")
    return kinds


# --------------------------------------------------------------------------- live: page JS
_TW_JSON = json.dumps(TWITCH)

PAGE_PRELUDE = """
const TW = %s;
const norm = s => (s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
const vis = el => { if (!el || !el.getBoundingClientRect) return false; const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false; const cs = getComputedStyle(el);
  return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0.05; };
const q1 = sels => { for (const s of sels) { const e = document.querySelector(s); if (e) return e; } return null; };
const player = () => q1(TW.player);
const mainVideo = () => {
  const p = player(); let v = p && p.querySelector('video');
  if (!v) { let best = null, area = 0;
    for (const x of document.querySelectorAll('video')) { const r = x.getBoundingClientRect();
      if (r.width * r.height > area) { area = r.width * r.height; best = x; } }
    v = best; }
  return v;
};
""" % _TW_JSON

# Locate (and optionally click) the cookie banner's REJECT button. Never matches "Accept".
CONSENT_JS = "(() => {" + PAGE_PRELUDE + """
const mode = %s;
const rej = new RegExp(TW.consent_reject_re, 'i'), ctx = new RegExp(TW.consent_context_re, 'i');
for (const b of document.querySelectorAll('button, [role="button"], a[role="button"]')) {
  const t = norm(b.innerText || b.textContent);
  if (!rej.test(t) || /accept|akzept|agree|zustimm|allow/i.test(t)) continue;
  let c = b.parentElement, ok = false;
  for (let i = 0; i < 8 && c && c !== document.body; i++, c = c.parentElement) {
    const attrs = (c.getAttribute('data-a-target') || '') + ' ' + String(c.className || '') + ' ' + (c.id || '') + ' ' + (c.getAttribute('aria-label') || '');
    if (ctx.test(attrs) || ctx.test(norm(c.innerText).slice(0, 3000))) { ok = true; break; }
  }
  if (!ok || !vis(b)) continue;
  if (mode === 'click') { b.click(); return { text: t, clicked: 'js' }; }
  b.scrollIntoView({ block: 'center' });
  const r = b.getBoundingClientRect();
  return { text: t, x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
return null;
})()"""

MATURE_JS = "(() => {" + PAGE_PRELUDE + """
const re = new RegExp(TW.mature_text_re, 'i');
let b = q1(TW.mature_buttons);
if (!b) b = [...document.querySelectorAll('button')].find(x => re.test(norm(x.innerText || x.textContent)) && vis(x));
if (!b || !vis(b)) return null;
b.click();
return { text: norm(b.innerText || b.textContent) };
})()"""

PLAY_JS = "(async () => {" + PAGE_PRELUDE + """
const v = mainVideo(); if (!v) return { video: false };
const before = { paused: v.paused, muted: v.muted, readyState: v.readyState };
if (v.paused) { v.muted = true; try { await v.play(); before.play = 'ok'; } catch (e) { before.play = String(e && e.name); } }
before.pausedAfter = v.paused;
return before;
})()"""

# Called every ~2 s: video state, ad UI, toast, chat, points. Installs (once per document) a
# MutationObserver that counts added chat lines, because Twitch caps the chat DOM.
STATE_JS = "(() => {" + PAGE_PRELUDE + """
const H = window.__tasHarness || (window.__tasHarness = { chatAdded: 0, obs: null });
if (!H.obs && document.body) {
  H.obs = new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) {
    if (n.nodeType !== 1) continue;
    H.chatAdded += n.matches(TW.chat_line) ? 1 : n.querySelectorAll(TW.chat_line).length; } });
  H.obs.observe(document.body, { childList: true, subtree: true });
}
const v = mainVideo(), p = player();
const video = v ? { t: v.currentTime, paused: v.paused, ended: v.ended, readyState: v.readyState,
  w: v.videoWidth, h: v.videoHeight, muted: v.muted, inPlayer: !!(p && p.contains(v)),
  buffered: v.buffered.length ? +(v.buffered.end(v.buffered.length - 1) - v.currentTime).toFixed(2) : 0 } : null;
const adEls = TW.ad_ui.flatMap(s => [...document.querySelectorAll(s)]).filter(vis);
let adText = null;
if (p) { const re = new RegExp(TW.ad_text_re, 'i');
  for (const el of p.querySelectorAll('span, p, div, strong')) {
    if (el.children.length || el.closest(TW.toast)) continue;
    const t = norm(el.textContent);
    if (t && t.length < 40 && re.test(t) && vis(el)) { adText = t; break; } } }
const srcHP = x => { const s = x.currentSrc || x.src || ''; if (!s) return '';
  try { if (s.startsWith('blob:')) return 'blob:' + new URL(s.slice(5)).host;
        const u = new URL(s); return (u.host + u.pathname).slice(0, 80); } catch (e) { return s.slice(0, 20); } };
const vlist = [...document.querySelectorAll('video')].map(x => { const r = x.getBoundingClientRect();
  return { src: srcHP(x), size: Math.round(r.width) + 'x' + Math.round(r.height), visible: vis(x), paused: x.paused,
           muted: x.muted, inPlayer: !!(p && p.contains(x)) }; });
const videos = { count: vlist.length, visible: vlist.filter(x => x.visible).length, list: vlist.slice(0, 6) };
const adAttrs = p ? [...new Set([...p.querySelectorAll('[data-a-target*="ad" i], [data-test-selector*="ad" i]')].filter(vis)
  .flatMap(e => [e.getAttribute('data-a-target'), e.getAttribute('data-test-selector')])
  .filter(a => a && a.toLowerCase().includes('ad')))].slice(0, 10) : [];
const tre = new RegExp(TW.toast_re, 'i');
const toasts = [...document.querySelectorAll(TW.toast)].filter(e => tre.test(e.textContent || ''))
  .map(e => ({ text: (e.textContent || '').slice(0, 120), visible: vis(e) }));
return {
  url: location.pathname, video, adUi: adEls.length > 0 || !!adText,
  adUiWhat: adEls.map(e => e.getAttribute('data-a-target') || e.getAttribute('data-test-selector')).concat(adText ? ['text:' + adText] : []).slice(0, 4),
  toasts, chat: !!document.querySelector(TW.chat_present), chatLines: document.querySelectorAll(TW.chat_line).length,
  chatAdded: H.chatAdded, points: !!document.querySelector(TW.points), loggedOut: !!document.querySelector(TW.logged_out),
  standaloneAdVideosVisible: [...document.querySelectorAll('video')].filter(x =>
     /media-amazon\\.com|amazon-adsystem\\.com/.test(x.currentSrc || x.src || '') && vis(x)).length,
  videos, adAttrs,
  viewport: [innerWidth, innerHeight], title: document.title.slice(0, 120)
};
})()"""


# --------------------------------------------------------------------------- playback health
# Shared by live_test (Twitch) and youtube_test. Installed once per document on first use: the
# state lives in a closure held by a non-enumerable window property with a random name (per
# harness process), with one record per <video> in a WeakMap. Listeners on the current main
# video count waiting / stalled / pause events; a 250 ms timer adds up the time the playhead did
# not advance while not paused (stallMs), the time paused (pausedMs) and decoded / dropped frames
# from getVideoPlaybackQuality() (counter resets on a new source are handled). Each sample call
# looks the main video up again and re-attaches when the site replaced the element (SPA).
# Pauses inside a window opened by health_mark() (harness clicks, play(), SPA navigation), on an
# ended video or on an element already removed from the page are not counted as real pauses.
HEALTH_KEY = "_h" + os.urandom(6).hex()
HEALTH_COUNTERS = ("waiting", "stalled", "pauses", "harnessPauses", "stallMs", "pausedMs", "frames", "dropped", "reattached")

_HEALTH_BODY = r"""
const K = '__HEALTH_KEY__';
const find = () => (__HEALTH_FIND__) || null;
let H = window[K];
if (!H) {
  H = { doc: Math.random().toString(36).slice(2, 10), m: new WeakMap(), cur: null, gen: 0, harnessUntil: 0,
        last: performance.now(), tot: { waiting: 0, stalled: 0, pauses: 0, harnessPauses: 0, stallMs: 0, pausedMs: 0,
                                        frames: 0, dropped: 0, reattached: 0 } };
  Object.defineProperty(window, K, { value: H, enumerable: false, configurable: false, writable: false });
  const quality = v => { try { const q = v.getVideoPlaybackQuality(); return [q.totalVideoFrames, q.droppedVideoFrames]; }
                         catch (e) { return [0, 0]; } };
  H.attach = (v) => {
    if (!H.m.has(v)) {
      const q = quality(v);
      H.m.set(v, { id: ++H.gen, lastCT: v.currentTime, lastTot: q[0], lastDrop: q[1] });
      v.addEventListener('waiting', () => { if (H.cur === v) H.tot.waiting++; });
      v.addEventListener('stalled', () => { if (H.cur === v) H.tot.stalled++; });
      v.addEventListener('pause', () => {
        if (H.cur !== v || v.ended || !v.isConnected) return;
        if (performance.now() < H.harnessUntil) H.tot.harnessPauses++; else H.tot.pauses++;
      });
    }
    if (H.cur !== v) { if (H.cur) H.tot.reattached++; H.cur = v; H.m.get(v).lastCT = v.currentTime; }
  };
  H.tick = () => {
    const now = performance.now(), dt = Math.min(now - H.last, 5000);
    H.last = now;
    if (!H.cur || !H.cur.isConnected) { const n = find(); if (n) H.attach(n); }
    const v = H.cur;
    if (!v) return;
    const r = H.m.get(v);
    if (v.paused) { if (!v.ended) H.tot.pausedMs += dt; }
    else if (!v.ended && v.currentTime === r.lastCT) H.tot.stallMs += dt;
    r.lastCT = v.currentTime;
    const q = quality(v);
    let dT = q[0] - r.lastTot, dD = q[1] - r.lastDrop;
    if (dT < 0 || dD < 0) { dT = q[0]; dD = q[1]; }  // new source on the same element: counters restarted
    H.tot.frames += dT; H.tot.dropped += dD; r.lastTot = q[0]; r.lastDrop = q[1];
  };
  setInterval(H.tick, 250);
}
const n = find();
if (n) H.attach(n);
H.tick();
const v = H.cur;
return Object.assign({ doc: H.doc, el: v ? H.m.get(v).id : null, elements: H.gen, video: !!v,
  ct: v ? +v.currentTime.toFixed(2) : null, paused: v ? v.paused : null, ended: v ? v.ended : null,
  readyState: v ? v.readyState : null, w: v ? v.videoWidth : null, h: v ? v.videoHeight : null },
  JSON.parse(JSON.stringify(H.tot)));
"""

HEALTH_MARK_JS = ("(() => { const H = window['__HEALTH_KEY__']; if (H) H.harnessUntil = performance.now() + %d; "
                  "return !!H; })()").replace("__HEALTH_KEY__", HEALTH_KEY)


def health_js(find_expr, prelude=""):
    """Page expression: install (once per document) + sample. find_expr returns the main <video>."""
    body = _HEALTH_BODY.replace("__HEALTH_KEY__", HEALTH_KEY).replace("__HEALTH_FIND__", find_expr)
    return "(() => {" + prelude + body + "})()"


HEALTH_TWITCH_JS = health_js("mainVideo()", PAGE_PRELUDE)


def health_sample(cdp, sid, js, group):
    """One health sample (dict); `group` keeps deltas inside one phase / one video."""
    try:
        s = cdp.evaluate(sid, js, timeout=10) or {}
    except CDPError as e:
        s = {"error": str(e)[:200]}
    s["t"] = time.time()
    s["group"] = group
    return s


def health_mark(cdp, sid, ms=3000):
    """Pauses in the next `ms` are caused by the harness (click, play(), navigation)."""
    try:
        cdp.evaluate(sid, HEALTH_MARK_JS % int(ms), timeout=5)
    except CDPError:
        pass


def health_summary(samples):
    """Totals over consecutive samples of the same group (the first sample of a group is the
    baseline). A new document (page load) restarts the page counters, so its first values count
    in full. Resolution time is attributed to the earlier sample's size, playing time only."""
    tot = dict.fromkeys(HEALTH_COUNTERS, 0)
    heights, below720, playing_ms, observed_ms = {}, 0.0, 0.0, 0.0
    series, changes, prev, t0, elements = [], [], None, None, set()
    for s in samples:
        if not s or s.get("error") or s.get("doc") is None:
            continue
        if t0 is None:
            t0 = s["t"]
        if s.get("el") is not None:
            elements.add((s["doc"], s["el"]))
        d = dict.fromkeys(HEALTH_COUNTERS, 0)
        if prev is not None and prev.get("group") == s.get("group"):
            dt = (s["t"] - prev["t"]) * 1000.0
            observed_ms += dt
            for k in HEALTH_COUNTERS:
                v = s.get(k) or 0
                dv = v - (prev.get(k) or 0) if prev["doc"] == s["doc"] else v
                d[k] = v if dv < 0 else dv
                tot[k] += d[k]
            if prev.get("video") and not prev.get("paused"):
                h = prev.get("h") or 0
                heights[str(h)] = heights.get(str(h), 0.0) + dt
                playing_ms += dt
                if h < 720:
                    below720 += dt
        res = "%sx%s" % (s.get("w"), s.get("h")) if s.get("video") else "none"
        if not changes or changes[-1][1] != res:
            changes.append([round(s["t"] - t0, 1), res])
        series.append({"t": round(s["t"] - t0, 1), "group": s.get("group"), "res": res, "paused": s.get("paused"),
                       "dFrames": d["frames"], "dDropped": d["dropped"], "dStallMs": round(d["stallMs"]),
                       "dWaiting": d["waiting"], "dStalled": d["stalled"], "dPauses": d["pauses"]})
        prev = s
    return {
        "samples": len(series), "observed_s": round(observed_ms / 1000.0, 1),
        "stall_events": tot["waiting"] + tot["stalled"], "waiting_events": tot["waiting"], "stalled_events": tot["stalled"],
        "stall_ms": round(tot["stallMs"]),
        "frames_total": tot["frames"], "frames_dropped": tot["dropped"],
        "dropped_pct": round(100.0 * tot["dropped"] / tot["frames"], 2) if tot["frames"] else None,
        "resolution_changes": changes[:40],
        "ms_at_height": {k: round(v) for k, v in sorted(heights.items(), key=lambda kv: -int(kv[0]))},
        "playing_ms": round(playing_ms), "below_720p_ms": round(below720),
        "below_720p_pct": round(100.0 * below720 / playing_ms, 1) if playing_ms else None,
        "paused_ms": round(tot["pausedMs"]), "pause_events": tot["pauses"], "harness_pause_events": tot["harnessPauses"],
        "video_elements": len(elements), "reattached": tot["reattached"],
        "series": series,
    }


def _health_res(h):
    ch = h.get("resolution_changes") or []
    s = " -> ".join("%s@%ss" % (r, t) for t, r in ch[:6])
    return s + (" ..." if len(ch) > 6 else "")


def _health_heights(h):
    return ", ".join("%sp %.0fs" % (k, v / 1000.0) for k, v in (h.get("ms_at_height") or {}).items()) or "-"


HEALTH_MD_HEAD = ["| Scope | Observed s | Stall events (waiting/stalled) | Stall ms | Frames (dropped, %) | Paused ms | Pauses (harness) | Below 720p s (%) | Time at height | Resolution | Video elements |",
                  "|---|---|---|---|---|---|---|---|---|---|---|"]


def health_md_row(scope, h):
    if not h or not h.get("samples"):
        return "| %s | no samples | | | | | | | | | |" % _cell(scope)
    return "| %s | %s | %s (%s/%s) | %s | %s (%s, %s%%) | %s | %s (%s) | %.1f (%s%%) | %s | %s | %s |" % (
        _cell(scope), h["observed_s"], h["stall_events"], h["waiting_events"], h["stalled_events"], h["stall_ms"],
        h["frames_total"], h["frames_dropped"], h["dropped_pct"], h["paused_ms"], h["pause_events"], h["harness_pause_events"],
        h["below_720p_ms"] / 1000.0, h["below_720p_pct"], _cell(_health_heights(h)), _cell(_health_res(h)), h["video_elements"])


HEALTH_COMPARE_ROWS = [
    ("Observed (s)", "observed_s"), ("Stall events (waiting + stalled)", "stall_events"), ("Stall time (ms)", "stall_ms"),
    ("Frames decoded", "frames_total"), ("Frames dropped", "frames_dropped"), ("Dropped %", "dropped_pct"),
    ("Time below 720p (ms)", "below_720p_ms"), ("Below 720p (% of playing)", "below_720p_pct"),
    ("Paused (ms)", "paused_ms"), ("Pause events (not harness)", "pause_events"),
    ("Pause events (harness)", "harness_pause_events"), ("Video elements seen", "video_elements"),
]


def health_compare_md(named):
    """Side-by-side table: named = [(column label, health summary), ...]."""
    md = ["| Metric | " + " | ".join(_cell(n) for n, _ in named) + " |", "|---" * (len(named) + 1) + "|"]
    for title, key in HEALTH_COMPARE_ROWS:
        md.append("| %s | %s |" % (title, " | ".join(_cell((h or {}).get(key)) for _, h in named)))
    md.append("| Time at height | %s |" % " | ".join(_cell(_health_heights(h or {})) for _, h in named))
    return md


def chrome_usage(root_pid):
    """CPU% and RSS (MB) summed over Chrome's process tree, via ps."""
    try:
        out = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,%cpu=,rss="], capture_output=True, text=True, timeout=5).stdout
    except Exception:  # noqa: BLE001
        return None
    rows = {}
    children = {}
    for line in out.splitlines():
        parts = line.split()
        if len(parts) != 4:
            continue
        pid, ppid = int(parts[0]), int(parts[1])
        rows[pid] = (float(parts[2]), int(parts[3]))
        children.setdefault(ppid, []).append(pid)
    total_cpu, total_rss, stack, seen = 0.0, 0, [root_pid], set()
    while stack:
        p = stack.pop()
        if p in seen:
            continue
        seen.add(p)
        if p in rows:
            total_cpu += rows[p][0]
            total_rss += rows[p][1]
        stack.extend(children.get(p, []))
    return {"cpu_percent": round(total_cpu, 1), "rss_mb": round(total_rss / 1024.0, 1), "processes": len(seen)}


# --------------------------------------------------------------------------- live: recorder
class LiveRecorder:
    def __init__(self, cdp, sid, outdir, label, dump_ads=False):
        self.cdp, self.sid, self.outdir, self.label = cdp, sid, outdir, label
        self.phase = "start"
        self.t0 = time.time()
        self.dump_ads = dump_ads
        self.ads_dir = os.path.join(outdir, "ads")
        if dump_ads:
            os.makedirs(self.ads_dir, exist_ok=True)
        self.ad_reqs = {}        # (sessionId, requestId) -> ads/requests.jsonl entry (--dump-ads)
        self.ad_gql_ops = {}     # GQL operationName containing "Ad" -> count (always)
        self.ad_req_lines = 0    # lines written to ads/requests.jsonl
        self.ad_dumped = 0       # ad playlist bodies saved
        self.clean_dumped = False
        self.ad_shots = []
        self.last_ad_shot = 0.0
        self.requests = {}       # (sessionId, requestId) -> entry
        self.network = []
        self.playlists = []      # one entry per m3u8 response (counts only)
        self.tas_console = []
        self.problems = []
        self.samples = []        # full samples (metrics, CPU) every 10 s
        self.states = []         # fast samples (video, ad UI, toast, chat) every 2 s
        self.screens = []
        self.gates = []          # consent / mature / play actions
        self.health = []         # playback health of the main <video> every 2 s (see HEALTH_*)

    def session_type(self, sid):
        if sid == self.sid:
            return "page"
        info = self.cdp.child_sessions.get(sid)
        return info.get("type") if info else None

    def pump(self, seconds):
        events = self.cdp.drain(seconds)
        types = {s: (i.get("type") or "?") for s, i in list(self.cdp.child_sessions.items())}
        types[self.sid] = "page"
        self.problems.extend(dict(p, phase=self.phase) for p in collect_problems(events, set(types), types))
        finished = []
        for e in events:
            sid = e.get("sessionId")
            if sid not in types:
                continue
            m, p = e.get("method"), e.get("params", {})
            key = (sid, p.get("requestId"))
            if m == "Network.requestWillBeSent":
                self._ad_request(e, types[sid], key, p)
            elif key in self.ad_reqs and m in ("Network.responseReceived", "Network.loadingFinished", "Network.loadingFailed"):
                self._ad_response(key, m, p)
            if m == "Network.requestWillBeSent":
                url = p.get("request", {}).get("url", "")
                if INTERESTING.search(url):
                    entry = {"t": e["_t"], "phase": self.phase, "session": types[sid], "url": redact(url),
                             "method": p["request"].get("method"), "type": p.get("type")}
                    body = p["request"].get("postData") or ""
                    if "gql.twitch.tv" in url:
                        ops = re.findall(r'"operationName"\s*:\s*"([^"]+)"', body)
                        pts = re.findall(r'"playerType"\s*:\s*"([^"]+)"', body)
                        entry["gql_ops"] = sorted(set(ops))[:10]
                        if pts:
                            entry["playerTypes"] = pts
                    self.requests[key] = entry
                    self.network.append(entry)
            elif m == "Network.responseReceived" and key in self.requests:
                self.requests[key]["status"] = p.get("response", {}).get("status")
            elif m == "Network.loadingFinished" and key in self.requests:
                if ".m3u8" in self.requests[key]["url"]:
                    finished.append(key)
            elif m == "Network.loadingFailed" and key in self.requests:
                r = self.requests[key]
                r["failed"] = p.get("errorText")
                if p.get("blockedReason"):
                    r["blocked"] = p["blockedReason"]
            elif m == "Runtime.consoleAPICalled":
                text = " ".join(str(a.get("value", a.get("description", ""))) for a in p.get("args", []))
                if "[TAS]" in text:
                    self.tas_console.append({"t": e["_t"], "phase": self.phase, "session": types[sid],
                                             "type": p.get("type"), "text": text[:500]})
        for key in finished:
            self._scan_body(key)

    # ------------------------------------------------------------------ ad requests (--dump-ads)
    def _ad_request(self, e, stype, key, p):
        req = p.get("request", {})
        url = req.get("url", "")
        body = req.get("postData") or ""
        gql_ad_ops = []
        if "gql.twitch.tv" in url:
            gql_ad_ops = [op for op in re.findall(r'"operationName"\s*:\s*"([^"]+)"', body) if "Ad" in op]
            for op in gql_ad_ops:
                self.ad_gql_ops[op] = self.ad_gql_ops.get(op, 0) + 1
        if not self.dump_ads or not (gql_ad_ops or AD_REQ_HOST.search(url)):
            return
        if key in self.ad_reqs:  # redirect: the earlier hop is finished
            rr = p.get("redirectResponse") or {}
            self.ad_reqs[key].update(status=rr.get("status"), mime=rr.get("mimeType"), redirected=True)
            self._ad_write(key)
        query = urllib.parse.urlsplit(url).query
        entry = {"run": self.label, "t": round(e["_t"] - self.t0, 2), "phase": self.phase, "session": stype,
                 "method": req.get("method"), "url": redact(url), "type": p.get("type"),
                 "query_keys": sorted({k for k, _ in urllib.parse.parse_qsl(query, keep_blank_values=True)})[:40]}
        if body:
            if "gql.twitch.tv" in url:
                detail = gql_ops_detail(body)
                entry["post"] = json.dumps(detail)[:2000] if detail is not None else "<not JSON, %d chars>" % len(body)
            else:
                entry["post"] = body[:2000]
        self.ad_reqs[key] = entry

    def _ad_response(self, key, m, p):
        entry = self.ad_reqs[key]
        if m == "Network.responseReceived":
            r = p.get("response", {})
            entry["status"], entry["mime"] = r.get("status"), r.get("mimeType")
            return
        if m == "Network.loadingFailed":
            entry["failed"] = p.get("errorText")
            if p.get("blockedReason"):
                entry["blocked"] = p["blockedReason"]
        else:
            mime = (entry.get("mime") or "").lower()
            if not re.match(r"^(video|audio|image|font)/|^application/(octet-stream|mp4|vnd\.apple\.mpegurl-segment)", mime):
                try:
                    r = self.cdp.send("Network.getResponseBody", {"requestId": key[1]}, session=key[0], timeout=10)
                    raw = r.get("body", "")
                    if r.get("base64Encoded"):
                        raw = base64.b64decode(raw)[:6000].decode("utf-8", "replace")
                    entry["body"] = raw[:4000]
                    entry["body_truncated"] = len(raw) > 4000
                except Exception as ex:  # noqa: BLE001 - body may be gone; ignore
                    entry["body_error"] = str(ex)[:120]
        self._ad_write(key)

    def _ad_write(self, key):
        entry = self.ad_reqs.pop(key, None)
        if entry is None:
            return
        with open(os.path.join(self.ads_dir, "requests.jsonl"), "a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")
        self.ad_req_lines += 1

    def flush_ads(self):
        """Write requests still waiting for their response (end of run)."""
        for key in list(self.ad_reqs):
            self.ad_reqs[key]["unfinished"] = True
            self._ad_write(key)

    def _dump_playlist(self, entry, pl, body):
        kinds = ad_dump_kinds(body, pl)
        if kinds:
            if self.ad_dumped >= AD_DUMP_MAX:
                return
            self.ad_dumped += 1
            n, tag = self.ad_dumped, "-".join(kinds)
        elif not self.clean_dumped:
            self.clean_dumped = True
            n, tag = 0, "clean"
        else:
            return
        name = "%s-playlist-%03d-%s-%s-%s.m3u8" % (self.label, n, re.sub(r"[^A-Za-z0-9-]", "", entry["phase"]),
                                                  entry["session"] or "x", tag)
        with open(os.path.join(self.ads_dir, name), "w", encoding="utf-8") as f:
            f.write("# saved by tools/live_test.py --dump-ads, %s, url %s, phase %s, session %s; URLs redacted\n"
                    % (now_iso(), entry["url"], entry["phase"], entry["session"]))
            f.write(redact_playlist(body))
        pl["dump"] = name

    def _scan_body(self, key):
        entry = self.requests[key]
        pl = {"t": entry["t"], "phase": entry["phase"], "session": entry["session"],
              "host": re.sub(r"^https?://([^/]+).*$", r"\1", entry["url"])}
        try:
            r = self.cdp.send("Network.getResponseBody", {"requestId": key[1]}, session=key[0], timeout=10)
            body = base64.b64decode(r["body"]).decode("utf-8", "replace") if r.get("base64Encoded") else r.get("body", "")
            pl.update(scan_playlist(body))
            if self.dump_ads and pl.get("master") is False:
                try:
                    self._dump_playlist(entry, pl, body)
                except OSError as e:
                    pl["dump_error"] = str(e)[:120]
        except CDPError as e:
            pl["body_error"] = str(e)[:120]
        entry["playlist"] = {k: pl.get(k) for k in ("master", "has_ad", "ad_lines", "ad_segments")}
        self.playlists.append(pl)

    def state(self):
        try:
            s = self.cdp.evaluate(self.sid, STATE_JS, timeout=10)
        except CDPError as e:
            s = {"error": str(e)[:200]}
        s = s or {}
        s["t"] = time.time()
        s["phase"] = self.phase
        self.states.append(s)
        if self.dump_ads and (s.get("adUi") or ((s.get("videos") or {}).get("visible") or 0) > 1) \
                and s["t"] - self.last_ad_shot >= AD_SHOT_EVERY:
            self.last_ad_shot = s["t"]
            name = "%s-adui-%s-%d.png" % (self.label, re.sub(r"[^A-Za-z0-9-]", "", self.phase), int(s["t"] - self.t0))
            try:
                data = self.cdp.send("Page.captureScreenshot", {"format": "png"}, session=self.sid, timeout=20)["data"]
                with open(os.path.join(self.ads_dir, name), "wb") as f:
                    f.write(base64.b64decode(data))
                self.ad_shots.append(name)
                s["adShot"] = name
            except (CDPError, OSError):
                pass
        return s

    def health_sample(self):
        s = health_sample(self.cdp, self.sid, HEALTH_TWITCH_JS, self.phase)
        self.health.append(s)
        return s

    def sample(self):
        s = {"t": time.time(), "phase": self.phase}
        try:
            metrics = self.cdp.send("Performance.getMetrics", session=self.sid).get("metrics", [])
            m = {x["name"]: x["value"] for x in metrics}
            s["JSHeapUsedSize_mb"] = round(m.get("JSHeapUsedSize", 0) / 1048576.0, 1)
            s["Nodes"] = m.get("Nodes")
            s["TaskDuration"] = m.get("TaskDuration")
        except CDPError as e:
            s["metrics_error"] = str(e)
        s["chrome"] = chrome_usage(self.cdp.proc.pid)
        self.samples.append(s)
        return s

    def screenshot(self, name):
        try:
            data = self.cdp.send("Page.captureScreenshot", {"format": "png"}, session=self.sid, timeout=20)["data"]
            path = os.path.join(self.outdir, "%s-%s.png" % (self.label, name))
            with open(path, "wb") as f:
                f.write(base64.b64decode(data))
            self.screens.append(os.path.basename(path))
        except CDPError:
            pass

    def trusted_click(self, x, y):
        health_mark(self.cdp, self.sid)
        for typ in ("mouseMoved", "mousePressed", "mouseReleased"):
            self.cdp.send("Input.dispatchMouseEvent", {"type": typ, "x": x, "y": y, "button": "left",
                                                       "clickCount": 0 if typ == "mouseMoved" else 1}, session=self.sid)

    def handle_gates(self):
        """Reject the cookie banner (never accept) and pass the mature-content gate."""
        acted = False
        try:
            c = self.cdp.evaluate(self.sid, CONSENT_JS % json.dumps("locate"), timeout=10)
        except CDPError as e:
            c = None
            self.gates.append({"phase": self.phase, "what": "consent", "error": str(e)[:200]})
        if c:
            entry = {"t": time.time(), "phase": self.phase, "what": "consent", "button": c.get("text")}
            try:
                self.trusted_click(c["x"], c["y"])
                entry["clicked"] = "trusted"
            except CDPError as e:
                entry["click_error"] = str(e)[:120]
            self.pump(1.5)
            still = self.cdp.evaluate(self.sid, CONSENT_JS % json.dumps("locate"), timeout=10)
            if still:
                fb = self.cdp.evaluate(self.sid, CONSENT_JS % json.dumps("click"), timeout=10)
                entry["clicked"] = "trusted+js" if fb else entry.get("clicked")
                self.pump(1.5)
                still = self.cdp.evaluate(self.sid, CONSENT_JS % json.dumps("locate"), timeout=10)
            entry["banner_gone"] = not still
            self.gates.append(entry)
            print("  [%s] cookie banner: clicked %r, gone=%s" % (self.label, c.get("text"), entry["banner_gone"]))
            acted = True
        try:
            mt = self.cdp.evaluate(self.sid, MATURE_JS, timeout=10)
        except CDPError:
            mt = None
        if mt:
            self.gates.append({"t": time.time(), "phase": self.phase, "what": "mature-gate", "button": mt.get("text")})
            print("  [%s] mature gate: clicked %r" % (self.label, mt.get("text")))
            acted = True
        return acted

    def ensure_playing(self):
        health_mark(self.cdp, self.sid)
        try:
            r = self.cdp.evaluate(self.sid, PLAY_JS, timeout=15)
        except CDPError as e:
            r = {"error": str(e)[:200]}
        if r and (r.get("play") or r.get("error")):
            self.gates.append(dict(r, t=time.time(), phase=self.phase, what="play()"))
        return r

    def prepare(self, min_wait=8, max_wait=25):
        """After a navigation: wait for the page, handle consent / mature gate, start the video."""
        start = time.time()
        while time.time() - start < max_wait:
            self.pump(1.0)
            acted = self.handle_gates()
            s = self.state()
            v = s.get("video")
            if not acted and time.time() - start >= min_wait and v and v.get("readyState", 0) >= 2:
                break
        self.ensure_playing()
        self.pump(1.0)


# --------------------------------------------------------------------------- live: phases
def watch(rec, seconds, phase, screenshot_every=30, sample_every=10, state_every=2):
    """Watch for `seconds`: fast state every 2 s, metrics every 10 s, screenshot every 30 s."""
    rec.phase = phase
    start = time.time()
    first_state = len(rec.states)
    first_pl = len(rec.playlists)
    first_health = len(rec.health)
    next_state = next_sample = next_shot = start
    next_gate = start + 10
    while time.time() - start < seconds:
        now = time.time()
        if now >= next_state:
            s = rec.state()
            rec.health_sample()
            next_state += state_every
            v = s.get("video")
            if v and v.get("paused") and now - start > 6 and len(rec.states) - first_state >= 3:
                prev = rec.states[-2].get("video") or {}
                if prev.get("paused"):
                    rec.ensure_playing()
        if now >= next_gate:
            rec.handle_gates()
            next_gate += 10
        if now >= next_sample:
            rec.sample()
            next_sample += sample_every
        if now >= next_shot:
            rec.screenshot("%s-%03d" % (phase, int(now - start)))
            next_shot += screenshot_every
        rec.pump(0.4)
    res = summarize_phase(rec, phase, seconds, rec.states[first_state:], rec.playlists[first_pl:])
    res["health"] = health_summary(rec.health[first_health:])
    res["health"].pop("series", None)  # the run keeps the full series
    return res


def summarize_phase(rec, phase, seconds, states, playlists):
    advanced, stalls, ad_ui_s, prev = 0.0, 0, 0.0, None
    for s in states:
        v = s.get("video")
        if prev is not None:
            dt = s["t"] - prev["t"]
            pv = prev.get("video")
            if s.get("adUi"):
                ad_ui_s += dt
            if v and pv:
                d = v["t"] - pv["t"]
                if 0 < d <= dt + 3:
                    advanced += d
                elif d == 0 and not v.get("paused"):
                    stalls += 1
        prev = s
    vids = [s["video"] for s in states if s.get("video")]
    toasts = sorted({t["text"] for s in states for t in (s.get("toasts") or [])})
    chat_added = [s.get("chatAdded") for s in states if s.get("chatAdded") is not None]
    media = [p for p in playlists if p.get("master") is False]
    last = states[-1] if states else {}
    res = {
        "phase": phase, "seconds": seconds, "video_advanced_s": round(advanced, 1) if vids else None,
        "ok": bool(vids) and advanced > seconds * 0.5,
        "video_samples": len(vids), "paused_samples": sum(1 for v in vids if v.get("paused")), "stall_samples": stalls,
        "video_height": vids[-1].get("h") if vids else None,
        "ad_ui_visible_s": round(ad_ui_s, 1),
        "ad_ui_what": sorted({w for s in states for w in (s.get("adUiWhat") or [])})[:6],
        "toasts": toasts, "toast_visible_samples": sum(1 for s in states if any(t.get("visible") for t in (s.get("toasts") or []))),
        "media_playlists": len(media), "media_playlists_with_ads": sum(1 for p in media if p.get("has_ad")),
        "chat_present": last.get("chat"), "chat_lines_now": last.get("chatLines"),
        "chat_lines_added": (chat_added[-1] - chat_added[0]) if len(chat_added) >= 2 and chat_added[-1] >= chat_added[0] else (chat_added[-1] if chat_added else None),
        "url": last.get("url"),
    }
    return res


def goto(rec, url, phase):
    rec.phase = phase
    rec.cdp.send("Page.navigate", {"url": url}, session=rec.sid)
    rec.prepare()


def spa_navigate(rec, path, phase):
    """In-app navigation (React Router listens to popstate); falls back to Page.navigate."""
    rec.phase = phase
    before = rec.cdp.evaluate(rec.sid, "location.pathname")
    health_mark(rec.cdp, rec.sid, 15000)
    rec.cdp.evaluate(rec.sid, "history.pushState({}, '', %s); dispatchEvent(new PopStateEvent('popstate', { state: {} })); true"
                     % json.dumps(path))
    method = "spa"
    for _ in range(10):
        rec.pump(1.0)
        s = rec.state()
        v = s.get("video")
        if v and v.get("readyState", 0) >= 2 and not v.get("paused") and (s.get("url") or "").lower() == path.lower():
            break
    else:
        method = "spa-then-full-load"
        rec.cdp.send("Page.navigate", {"url": rec.base + path}, session=rec.sid)
    rec.prepare(min_wait=4)
    after = rec.cdp.evaluate(rec.sid, "location.pathname")
    return {"from": before, "to": after, "method": method}


def setup_window(cdp, tid, sid):
    """Make the page a 1920x1080 desktop layout: resize the window, then emulate if the screen
    is smaller than that."""
    info = {}
    try:
        wid = cdp.send("Browser.getWindowForTarget", {"targetId": tid})["windowId"]
        cdp.send("Browser.setWindowBounds", {"windowId": wid, "bounds": {"windowState": "normal"}})
        cdp.send("Browser.setWindowBounds", {"windowId": wid, "bounds": {"left": 0, "top": 0, "width": VIEWPORT[0],
                                                                          "height": VIEWPORT[1]}})
        info["window"] = cdp.send("Browser.getWindowBounds", {"windowId": wid}).get("bounds")
    except CDPError as e:
        info["window_error"] = str(e)[:200]
    try:
        inner = cdp.evaluate(sid, "[innerWidth, innerHeight]")
    except CDPError:
        inner = None
    info["inner_before"] = inner
    # A laptop screen caps the real window (e.g. 1920x746 inner); emulate the full size then.
    if not inner or inner[0] < VIEWPORT[0] - 40 or inner[1] < VIEWPORT[1] - 180:
        cdp.send("Emulation.setDeviceMetricsOverride", {"width": VIEWPORT[0], "height": VIEWPORT[1], "deviceScaleFactor": 1,
                                                         "mobile": False, "screenWidth": VIEWPORT[0], "screenHeight": VIEWPORT[1]},
                 session=sid)
        info["emulated"] = list(VIEWPORT)
    return info


def run_scenario(args, with_extension, outdir):
    label = "ext" if with_extension else "baseline"
    cdp = PipeCDP(LIVE_FLAGS, headless=args.headless, auto_attach=True)
    result = {"label": label, "with_extension": with_extension, "phases": [], "started": now_iso()}
    rec = None
    try:
        result["chrome"] = cdp.send("Browser.getVersion").get("product")
        if with_extension:
            result["extension_id"] = load_extension(cdp)
            if args.debug_logging:
                sw = find_sw_target(cdp, result["extension_id"])
                if sw:
                    sw_sid = attach(cdp, sw["targetId"])
                    cdp.evaluate(sw_sid, "(async () => { const c = (await chrome.storage.local.get('settings')).settings || {};"
                                         " await chrome.storage.local.set({ settings: Object.assign({}, c, { debug: true }) }); })()")
        tid = cdp.send("Target.createTarget", {"url": "about:blank"})["targetId"]
        sid = attach(cdp, tid)
        for m in ("Runtime.enable", "Log.enable", "Page.enable", "Performance.enable"):
            cdp.send(m, session=sid)
        cdp.send("Network.enable", NET_ENABLE, session=sid)
        cdp.send("Target.setAutoAttach", AUTO_ATTACH, session=sid)
        result["viewport"] = setup_window(cdp, tid, sid)
        rec = LiveRecorder(cdp, sid, outdir, label, dump_ads=args.dump_ads)
        base = args.base_url.rstrip("/")
        rec.base = base

        def phase(name, fn):
            """Run one phase; an error is recorded for that phase and the run continues."""
            try:
                res = fn()
            except Exception as e:  # noqa: BLE001
                res = {"phase": name, "ok": False, "error": "%s: %s" % (type(e).__name__, e)}
            result["phases"].append(res)
            print("  [%s] %s: advanced %s s, ad UI %s s, playlists %s (with ads %s), chat +%s%s" % (
                label, name, res.get("video_advanced_s"), res.get("ad_ui_visible_s"), res.get("media_playlists"),
                res.get("media_playlists_with_ads"), res.get("chat_lines_added"),
                (" ERROR " + res["error"]) if res.get("error") else (" " + res["note"] if res.get("note") else "")))
            return res

        def p_watch():
            goto(rec, "%s/%s" % (base, args.live), "watch")
            return watch(rec, args.minutes * 60, "watch")

        def p_quality():
            # Quality switch through localStorage + reload (the player reads video-quality at start).
            cdp.evaluate(sid, "localStorage.setItem('video-quality', JSON.stringify({default: '480p30'})); true")
            try:
                rec.phase = "quality-480p"
                cdp.send("Page.reload", session=sid)
                rec.prepare()
                q = watch(rec, 40, "quality-480p")
                q["quality_ok"] = bool(q.get("video_height") and q["video_height"] <= 480)
                q["note"] = "height %s" % q.get("video_height")
                return q
            finally:
                cdp.evaluate(sid, "localStorage.removeItem('video-quality'); true")

        def p_refresh():
            rec.phase = "refresh"
            cdp.send("Page.reload", session=sid)
            rec.prepare()
            return watch(rec, 40, "refresh")

        def p_refresh_n(name):
            # Extra reloads right after the watch phase (--refreshes): a fresh player start can get a preroll.
            def fn():
                rec.phase = name
                cdp.send("Page.reload", session=sid)
                rec.prepare()
                return watch(rec, args.refresh_seconds, name)
            return fn

        def p_switch():
            if not args.switch_to:
                return {"phase": "channel-switch", "ok": None, "note": "NOT RUN (no --switch-to)"}
            nav = spa_navigate(rec, "/" + args.switch_to, "channel-switch")
            r = watch(rec, 60, "channel-switch")
            r["navigation"] = nav
            r["navigation_ok"] = (nav["to"] or "").lower() == ("/" + args.switch_to).lower() and r["ok"]
            r["note"] = "%s -> %s via %s" % (nav["from"], nav["to"], nav["method"])
            return r

        def p_vod():
            if not args.vod:
                return {"phase": "vod", "ok": None, "note": "NOT RUN (no --vod)"}
            goto(rec, args.vod, "vod")
            return watch(rec, 60, "vod")

        skip = set(args.skip_phases)
        phase("watch", p_watch)
        for k in range(1, args.refreshes + 1):
            phase("refresh-%d" % k, p_refresh_n("refresh-%d" % k))
        if "quality" not in skip:
            phase("quality-480p", p_quality)
        if "refresh" not in skip:
            phase("refresh", p_refresh)
        if "switch" not in skip:
            phase("channel-switch", p_switch)
        if "vod" not in skip:
            phase("vod", p_vod)

        rec.phase = "end"
        result["page_health_end"] = rec.state()
        rec.pump(1.0)
    except Exception as e:  # noqa: BLE001
        result["error"] = "%s: %s" % (type(e).__name__, e)
        result["chrome_stderr_tail"] = cdp.stderr_tail[-15:]
    finally:
        if rec is not None:
            if rec.dump_ads:
                rec.flush_ads()
            collect_run(result, rec, cdp)
        cdp.close()
    result["finished"] = now_iso()
    return result


def collect_run(result, rec, cdp):
    net = rec.network
    media = [p for p in rec.playlists if p.get("master") is False]
    kinds = {}
    for info in cdp.child_sessions.values():
        kinds[info.get("type")] = kinds.get(info.get("type"), 0) + 1
    hits, info_hits = {}, {}
    for p in media:
        for k, n in (p.get("hits") or {}).items():
            hits[k] = hits.get(k, 0) + n
        for k, n in (p.get("info") or {}).items():
            info_hits[k] = info_hits.get(k, 0) + n
    src = {}
    for pr in rec.problems:
        src[pr["source"]] = src.get(pr["source"], 0) + 1
    result["attached_sessions"] = {"by_type": kinds,
                                   "workers": [i for i in cdp.child_sessions.values() if i.get("type") == "worker"][:20]}
    result["network_summary"] = {
        "usher": sum(1 for r in net if "usher.ttvnw.net" in r["url"]),
        "usher_from_worker": sum(1 for r in net if "usher.ttvnw.net" in r["url"] and r["session"] == "worker"),
        "m3u8": sum(1 for r in net if ".m3u8" in r["url"]),
        "m3u8_from_worker": sum(1 for r in net if ".m3u8" in r["url"] and r["session"] == "worker"),
        "gql_token": sum(1 for r in net if "PlaybackAccessToken" in " ".join(r.get("gql_ops") or [])),
        "edge_ads": sum(1 for r in net if "edge.ads.twitch.tv" in r["url"]),
        "edge_ads_blocked": sum(1 for r in net if "edge.ads.twitch.tv" in r["url"] and r.get("blocked")),
        "gql_playerTypes": sorted({pt for r in net for pt in (r.get("playerTypes") or [])}),
        "gql_playerTypes_by_session": sorted({"%s:%s" % (r["session"], pt) for r in net for pt in (r.get("playerTypes") or [])}),
    }
    result["playlist_summary"] = {
        "master": sum(1 for p in rec.playlists if p.get("master")),
        "media": len(media),
        "media_from_worker": sum(1 for p in media if p["session"] == "worker"),
        "media_with_ad_markers": sum(1 for p in media if p.get("has_ad")),
        "body_errors": sum(1 for p in rec.playlists if p.get("body_error")),
        "ad_marker_hits": hits, "info_marker_hits": info_hits,
        "markers_from": AD_MARKERS["source"],
        "first_ad_playlist_phase": next((p["phase"] for p in media if p.get("has_ad")), None),
    }
    # Ad evidence per phase, counted by phase label (includes the page load before the watch window).
    def _vis_videos(st):
        return (st.get("videos") or {}).get("visible") or 0
    for ph in result["phases"]:
        name = ph.get("phase")
        pst = [x for x in rec.states if x.get("phase") == name]
        ad_s, prev = 0.0, None
        for x in pst:
            if prev is not None and x.get("adUi"):
                ad_s += x["t"] - prev["t"]
            prev = x
        pmedia = [x for x in media if x.get("phase") == name]
        ph["ad_evidence"] = {
            "ad_ui_s_incl_load": round(ad_s, 1),
            "maf_ad_playlists": sum(1 for x in pmedia if x.get("maf_ad")),
            "stitched_playlists": sum(1 for x in pmedia if x.get("stitched")),
            "edge_ads": sum(1 for r in net if r.get("phase") == name and "edge.ads.twitch.tv" in r["url"]),
            "max_visible_videos": max([_vis_videos(x) for x in pst] or [0]),
            "ad_attrs": sorted({a for x in pst for a in (x.get("adAttrs") or [])})[:10],
        }
    states = rec.states
    end = result.get("page_health_end") or (states[-1] if states else {})
    switch = next((p for p in result["phases"] if p.get("phase") == "channel-switch"), {})
    result["summary"] = {
        "consent": [g for g in rec.gates if g.get("what") == "consent"] or "banner not seen",
        "mature_gate_clicks": sum(1 for g in rec.gates if g.get("what") == "mature-gate"),
        "ad_served_playlists": result["playlist_summary"]["media_with_ad_markers"],
        "ad_ui_visible_s": round(sum(p.get("ad_ui_visible_s") or 0 for p in result["phases"]), 1),
        "toasts_seen": sorted({t for p in result["phases"] for t in (p.get("toasts") or [])}),
        "video_advanced": {p["phase"]: p.get("video_advanced_s") for p in result["phases"]},
        "chat": {"present": end.get("chat"), "lines_added_total": sum(p.get("chat_lines_added") or 0 for p in result["phases"])},
        "channel_points": ("n/a (logged out)" if end.get("loggedOut") else bool(end.get("points"))),
        "navigation": switch.get("navigation_ok") if switch.get("navigation") else "not run",
        "problems_by_source": src,
        "maf_ad_playlists": sum(1 for p in media if p.get("maf_ad")),
        "stitched_playlists": sum(1 for p in media if p.get("stitched")),
        "edge_ads": result["network_summary"]["edge_ads"],
        "ad_gql_ops": dict(sorted(rec.ad_gql_ops.items())),
        "max_visible_videos": max([_vis_videos(x) for x in states] or [0]),
        "ad_ui_visible_s_by_phase": {p.get("phase"): p.get("ad_ui_visible_s") for p in result["phases"]},
    }
    if rec.dump_ads:
        result["ads_dump"] = {"dir": "ads", "playlists_saved": rec.ad_dumped + (1 if rec.clean_dumped else 0),
                              "ad_playlists_saved": rec.ad_dumped, "requests_jsonl_lines": rec.ad_req_lines,
                              "screenshots": rec.ad_shots}
    result["network"] = net
    result["playlists"] = rec.playlists
    result["tas_console"] = rec.tas_console
    result["gates"] = rec.gates
    result["problems"] = rec.problems[:300]
    result["samples"] = rec.samples
    result["states"] = rec.states
    result["screenshots"] = rec.screens
    # Only samples taken inside watch() (grouped by phase), so the run total = sum of the phases.
    result["health"] = health_summary(rec.health)
    result["health_samples"] = rec.health


def _cell(x):
    return str(x).replace("|", "/").replace("\n", " ")


def summarize_md(report):
    md = ["# Live test %s" % report["started"], "", "Channel: `%s`, minutes: %s, switch-to: %s, vod: %s" % (
        report["channel"], report["minutes"], report.get("switch_to"), report["vod"]),
          "Refreshes: %s x %s s, skipped phases: %s, baseline only: %s, dump ads: %s" % (
        report.get("refreshes"), report.get("refresh_seconds"), ", ".join(report.get("skip_phases") or []) or "none",
        report.get("baseline_only"), report.get("dump_ads")), ""]
    for r in report["runs"]:
        md += ["## Run: %s" % r["label"], "", "Chrome: %s, viewport: %s" % (r.get("chrome"), json.dumps(r.get("viewport"))), ""]
        if r.get("error"):
            md += ["**Error:** `%s`" % r["error"], ""]
        s = r.get("summary", {})
        ns = r.get("network_summary", {})
        ps = r.get("playlist_summary", {})
        consent = s.get("consent")
        if isinstance(consent, list):
            consent = "; ".join("%s: %r clicked=%s gone=%s" % (c.get("phase"), c.get("button"), c.get("clicked"), c.get("banner_gone"))
                                for c in consent)
        src = s.get("problems_by_source", {})
        md += ["| Signal | Value |", "|---|---|",
               "| Cookie banner | %s |" % _cell(consent),
               "| Mature-gate clicks | %s |" % s.get("mature_gate_clicks"),
               "| Attached sessions | %s |" % _cell(json.dumps((r.get("attached_sessions") or {}).get("by_type"))),
               "| usher requests (from worker) | %s (%s) |" % (ns.get("usher"), ns.get("usher_from_worker")),
               "| m3u8 requests (from worker) | %s (%s) |" % (ns.get("m3u8"), ns.get("m3u8_from_worker")),
               "| Media playlists scanned (from worker) | %s (%s), body errors %s |" % (ps.get("media"), ps.get("media_from_worker"), ps.get("body_errors")),
               "| **Ad served: media playlists with ad markers** | **%s** (first in phase: %s) |" % (ps.get("media_with_ad_markers"), ps.get("first_ad_playlist_phase")),
               "| Ad marker hits | %s |" % _cell(json.dumps(ps.get("ad_marker_hits"))),
               "| Info markers (not ads) | %s |" % _cell(json.dumps(ps.get("info_marker_hits"))),
               "| playerType tokens requested | %s |" % _cell(", ".join(ns.get("gql_playerTypes_by_session") or []) or "none seen"),
               "| GQL PlaybackAccessToken requests | %s |" % ns.get("gql_token"),
               "| edge.ads requests (blocked) | %s (%s) |" % (ns.get("edge_ads"), ns.get("edge_ads_blocked")),
               "| **Twitch ad UI visible (s)** | **%s** |" % s.get("ad_ui_visible_s"),
               "| Extension toast seen | %s |" % _cell("; ".join(s.get("toasts_seen") or []) or "no"),
               "| Chat | present=%s, lines added %s |" % ((s.get("chat") or {}).get("present"), (s.get("chat") or {}).get("lines_added_total")),
               "| Channel points | %s |" % s.get("channel_points"),
               "| Navigation (channel switch) | %s |" % s.get("navigation"),
               "| **Errors attributed to the extension** | **%s** (worker-blob suspects: %s) |" % (src.get("extension", 0), src.get("extension?", 0)),
               "| Twitch's own errors / blocked-by-extension | %s / %s |" % (src.get("twitch", 0), src.get("blocked-by-extension", 0)),
               "| [TAS] console lines | %s |" % len(r.get("tas_console", [])),
               "| **CSAI: media playlists with twitch-maf-ad** | **%s** |" % s.get("maf_ad_playlists"),
               "| **SSAI: stitched playlists (stitched marker / non-live title)** | **%s** |" % s.get("stitched_playlists"),
               "| GQL \"Ad\" operations seen | %s |" % _cell(", ".join("%s x%s" % kv for kv in (s.get("ad_gql_ops") or {}).items()) or "none"),
               "| Max visible <video> elements | %s |" % s.get("max_visible_videos"),
               ""]
        if r.get("ads_dump"):
            ad = r["ads_dump"]
            md += ["Ad evidence (--dump-ads) in `ads/`: %s playlist bodies (%s with ad markers), %s line(s) in requests.jsonl, "
                   "%s screenshot(s)." % (ad["playlists_saved"], ad["ad_playlists_saved"], ad.get("requests_jsonl_lines"),
                                          len(ad["screenshots"])), ""]
        md += ["| Phase | Video advanced (s) | OK | Paused / stalled samples | Ad UI (s) | Playlists (with ads) | Toasts | Chat + "
               "| Ad UI incl. load (s) | maf-ad playlists | Stitched playlists | edge.ads | Max videos | Note |",
               "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
        for p in r.get("phases", []):
            note = p.get("note") or p.get("error") or ""
            ev = p.get("ad_evidence") or {}
            md.append("| %s | %s | %s | %s / %s | %s | %s (%s) | %s | %s | %s | %s | %s | %s | %s | %s |" % (
                p["phase"], p.get("video_advanced_s"), p.get("ok"), p.get("paused_samples"), p.get("stall_samples"),
                p.get("ad_ui_visible_s"), p.get("media_playlists"), p.get("media_playlists_with_ads"),
                len(p.get("toasts") or []), p.get("chat_lines_added"), ev.get("ad_ui_s_incl_load"), ev.get("maf_ad_playlists"),
                ev.get("stitched_playlists"), ev.get("edge_ads"), ev.get("max_visible_videos"), _cell(note)))
        md += ["", "Ad UI (s) and Playlists: watch window only. Ad UI incl. load, maf-ad / stitched playlists, edge.ads and "
               "max visible videos: whole phase including the page load before the watch window."]
        cpu = [x["chrome"]["cpu_percent"] for x in r.get("samples", []) if x.get("chrome")]
        heap = [x.get("JSHeapUsedSize_mb") for x in r.get("samples", []) if x.get("JSHeapUsedSize_mb") is not None]
        md.append("")
        if cpu:
            md.append("Chrome CPU%% avg %.1f / max %.1f" % (sum(cpu) / len(cpu), max(cpu)))
        if heap:
            md.append("JS heap MB first %.1f / last %.1f / max %.1f" % (heap[0], heap[-1], max(heap)))
        ext_errs = [p for p in r.get("problems", []) if p.get("source") in ("extension", "extension?")]
        if ext_errs:
            md += ["", "Extension errors (first 10):", ""]
            md += ["- [%s/%s/%s] %s" % (p.get("phase"), p.get("session_type"), p.get("source"), _cell(p.get("text"))[:200]) for p in ext_errs[:10]]
        md += ["", "### Playback health (%s)" % r["label"], ""] + HEALTH_MD_HEAD
        for p in r.get("phases", []):
            if p.get("health") is not None:
                md.append(health_md_row(p["phase"], p["health"]))
        md.append(health_md_row("**run total**", r.get("health")))
        end = r.get("page_health_end") or {}
        md += ["", "Page at end: url `%s`, chat=%s, chatLines=%s, points=%s, loggedOut=%s, viewport=%s" % (
            end.get("url"), end.get("chat"), end.get("chatLines"), end.get("points"), end.get("loggedOut"), end.get("viewport")), ""]
    runs = [r for r in report["runs"] if r.get("health")]
    if len(runs) >= 2:
        md += ["## Playback health: with vs without the extension", "",
               "Totals over the watch phases of each run (same channel, run one after the other, so the stream "
               "itself may differ).", ""]
        md += health_compare_md([("with extension" if r.get("with_extension") else "without extension", r["health"])
                                 for r in runs])
        phases = [p["phase"] for p in runs[0].get("phases", []) if p.get("health")]
        for name in phases:
            per = [(r["label"], next((p.get("health") for p in r.get("phases", []) if p.get("phase") == name), None))
                   for r in runs]
            md += ["", "Phase `%s`: stall events %s; stall ms %s; dropped %% %s; below 720p %% %s; pauses %s" % (
                name, *[" vs ".join("%s %s" % (lbl, _cell((h or {}).get(k))) for lbl, h in per)
                        for k in ("stall_events", "stall_ms", "dropped_pct", "below_720p_pct", "pause_events")])]
        md.append("")
    md += ["Playback health: stall ms = time the playhead did not advance while the video was not paused "
           "(250 ms in-page timer); frames from getVideoPlaybackQuality(); time at height counts playing time "
           "between 2 s samples; pauses exclude ones within the harness's own click / play() / navigation window.", ""]
    md += ["Notes: fresh logged-out profile (channel points n/a; Twitch may serve fewer or different ads than to a "
           "logged-in viewer). 'Ad served' counts raw network responses (before the extension's worker rewrites them); "
           "'ad UI visible' is what the viewer saw.", ""]
    return md


def run_live(args):
    if args.base_url.startswith("https://www.twitch.tv"):
        print("LIVE MODE: this opens twitch.tv/%s and makes requests to Twitch." % args.live)
    else:
        print("Harness check against %s (not Twitch)." % args.base_url)
    outdir = results_dir("live-" + re.sub(r"[^a-zA-Z0-9_]", "", args.live))
    report = {"mode": "live", "channel": args.live, "minutes": args.minutes, "vod": bool(args.vod),
              "switch_to": args.switch_to, "refreshes": args.refreshes, "refresh_seconds": args.refresh_seconds,
              "skip_phases": args.skip_phases, "baseline_only": args.baseline_only, "dump_ads": args.dump_ads,
              "ad_markers": AD_MARKERS, "started": now_iso(), "runs": []}
    if args.baseline_only:
        report["runs"].append(run_scenario(args, False, outdir))
    else:
        report["runs"].append(run_scenario(args, True, outdir))
        if args.compare_without_extension:
            report["runs"].append(run_scenario(args, False, outdir))
    report["finished"] = now_iso()
    write_reports(outdir, report, summarize_md(report))
    print("Results:", os.path.relpath(outdir, ROOT))
    return 0 if all(not r.get("error") for r in report["runs"]) else 1


# --------------------------------------------------------------------------- main
SKIPPABLE_PHASES = ("quality", "refresh", "switch", "vod")

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--smoke", action="store_true", help="extension pages + service worker only, no Twitch traffic")
    mode.add_argument("--live", metavar="CHANNEL", help="watch a Twitch channel (needs approval: real Twitch traffic)")
    ap.add_argument("--minutes", type=float, default=5, help="live: minutes to watch the channel (default 5)")
    ap.add_argument("--vod", metavar="URL", help="live: also play this VOD URL")
    ap.add_argument("--switch-to", metavar="CHANNEL2", help="live: switch to this channel afterwards (in-app navigation)")
    ext = ap.add_mutually_exclusive_group()
    ext.add_argument("--compare-without-extension", action="store_true", help="live: repeat the scenario without the extension")
    ext.add_argument("--baseline-only", action="store_true", help="live: run the scenario only without the extension")
    ap.add_argument("--refreshes", type=int, default=0, metavar="N",
                    help="live: N extra phases refresh-1..N right after the watch phase (reload + watch; default 0)")
    ap.add_argument("--refresh-seconds", type=float, default=45, metavar="S",
                    help="live: seconds to watch in each refresh-k phase (default 45)")
    ap.add_argument("--skip-phases", default="", metavar="LIST",
                    help="live: comma list of later phases to leave out: %s (e.g. 'quality,refresh,switch,vod' "
                         "for watch + --refreshes only)" % ",".join(SKIPPABLE_PHASES))
    ap.add_argument("--dump-ads", action="store_true",
                    help="live: save ad evidence under <results>/ads/ (redacted ad playlist bodies, requests.jsonl, "
                         "screenshots while ad UI or several videos are visible)")
    ap.add_argument("--debug-logging", action="store_true", help="live: turn on [TAS] debug logging in the extension")
    ap.add_argument("--headless", action="store_true", help="live: run headless (default: visible window)")
    ap.add_argument("--base-url", default="https://www.twitch.tv",
                    help="live: site base URL (default https://www.twitch.tv). Only change it to check the "
                         "harness itself offline, e.g. --base-url 'about:blank#'")
    ap.add_argument("--headed", action="store_true", help="smoke: show a window (default: headless=new)")
    args = ap.parse_args(argv)
    args.skip_phases = [x.strip() for x in args.skip_phases.split(",") if x.strip()]
    bad = [x for x in args.skip_phases if x not in SKIPPABLE_PHASES]
    if bad:
        ap.error("--skip-phases: unknown phase(s) %s; choose from %s" % (", ".join(bad), ",".join(SKIPPABLE_PHASES)))
    if args.refreshes < 0 or args.refresh_seconds <= 0:
        ap.error("--refreshes must be >= 0 and --refresh-seconds > 0")
    if not os.path.exists(CHROME):
        print("Google Chrome not found at", CHROME)
        return 2
    if args.live and not re.match(r"^[A-Za-z0-9_]{1,40}$", args.live):
        print("Channel name looks invalid:", args.live)
        return 2
    if args.switch_to and not re.match(r"^[A-Za-z0-9_]{1,40}$", args.switch_to):
        print("Channel name looks invalid:", args.switch_to)
        return 2
    return run_smoke(args) if args.smoke else run_live(args)


if __name__ == "__main__":
    sys.exit(main())
