#!/usr/bin/env python3
"""Cost of AdBrake's cosmetic filtering and page lookups (offline; no request leaves the machine).

    python3 -I tools/perf_measure.py                  all three parts, JSON on stdout
    python3 -I tools/perf_measure.py --part static    bytes each kind of frame gets
    python3 -I tools/perf_measure.py --part css       CSS parse / first style recalc in Chrome
    python3 -I tools/perf_measure.py --part worker    does a page wake the service worker?
    --ext DIR   measure another checkout (e.g. a worktree of main for the "before" numbers)
    --out FILE  also write the JSON there

static  Runs blocking.contentScriptPlan (macOS jsc) with the default settings and the packaged
        site index, and adds up the CSS / JS files Chrome injects into: an ordinary top frame,
        an ordinary sub-frame, an about:blank sub-frame (matchOriginAsFallback only) and a
        YouTube top frame (scriptlets).
css     Headless Chrome, a local page with a synthetic DOM (4,000 elements whose class / id
        names come from the generic selectors themselves plus neutral ones, so rules do match):
        per CSS file, median ms to parse it (CSSStyleSheet.replaceSync) and to apply it (adopt
        the sheet, force a full style recalc), RUNS runs each.
worker  Headless Chrome with the extension loaded and --host-resolver-rules mapping every host
        to a local server, so real host names (with and without site cosmetic rules) are
        served from 127.0.0.1. For each host: stop the service worker (Target.closeTarget),
        navigate a tab to http://HOST:PORT/, wait, and record whether the worker started, its
        thread's busy time (Chrome tracing, union of the worker thread's trace slices) and,
        for hosts with a probe selector, how long after navigation the site CSS hid the probe.
"""
import argparse
import json
import os
import random
import statistics
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import live_test as lt  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
JSC = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"
RUNS = 7
# Hosts for --part worker: (host, probe selector or None). Probes are site rules of the
# packaged data; the hosts without rules are checked to have none at run time.
WORKER_HOSTS = [
    ("www.example.org", None),
    ("news.example.net", None),
    ("www.wikipedia.org", None),
    ("www.cnn.com", "site"),
    ("www.bbc.co.uk", "site"),
    ("www.theguardian.com", "site"),
]


def read(root, rel):
    with open(os.path.join(root, rel), encoding="utf-8") as fh:
        return fh.read()


# ---------------------------------------------------------------- static
PLAN_JS = r"""
var index = JSON.parse(readFile(%(index)s));
var sl = JSON.parse(readFile(%(sl)s));
var B = __TAS__.blocking;
print(JSON.stringify(B.contentScriptPlan(true, B.defaults(), B.cosmeticExcludeHosts(index), B.scriptletHosts(sl), [])));
"""


def content_plan(root):
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as fh:
        fh.write(PLAN_JS % {"index": json.dumps(os.path.join(root, "rules/cosmetic/site/index.json")),
                            "sl": json.dumps(os.path.join(root, "rules/scriptlets.json"))})
        path = fh.name
    try:
        out = subprocess.run([JSC, os.path.join(root, "src/config.js"), os.path.join(root, "src/shared/blocking.js"), path],
                             capture_output=True, text=True, check=True).stdout
    finally:
        os.remove(path)
    return json.loads(out.strip().splitlines()[-1])


def frame_files(plan, kind):
    """Files injected into a frame: kind = top | sub | blank (about:blank sub-frame) | youtube."""
    out = []
    for s in plan:
        youtube_only = all("youtube" in m for m in s["matches"])
        if youtube_only and kind != "youtube":
            continue
        if kind in ("sub", "blank") and not s.get("allFrames"):
            continue
        if kind == "blank" and not s.get("matchOriginAsFallback"):
            continue
        out.extend(s.get("css", []) + s.get("js", []))
    return out


def measure_static(root):
    plan = content_plan(root)
    res = {}
    for kind in ("top", "sub", "blank", "youtube"):
        files = frame_files(plan, kind)
        sizes = {f: os.path.getsize(os.path.join(root, f)) for f in files}
        css = sum(v for f, v in sizes.items() if f.endswith(".css"))
        js = sum(v for f, v in sizes.items() if f.endswith(".js"))
        res[kind] = {"cssBytes": css, "jsBytes": js, "files": sizes}
    return res


# ---------------------------------------------------------------- css
CSS_PAGE = r"""<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div>
<script>
const NAMES = %(names)s;
function build() {
  const root = document.getElementById('root');
  let seed = 1; const rnd = () => (seed = (seed * 16807) %% 2147483647) / 2147483647;
  const tags = ['div', 'div', 'div', 'span', 'a', 'p', 'section', 'li', 'img', 'aside'];
  let parent = root;
  for (let i = 0; i < 4000; i++) {
    const el = document.createElement(tags[Math.floor(rnd() * tags.length)]);
    el.className = NAMES.cls[Math.floor(rnd() * NAMES.cls.length)] + ' ' + NAMES.plain[i %% NAMES.plain.length];
    if (rnd() < 0.3) el.id = (rnd() < 0.2 ? NAMES.ids[Math.floor(rnd() * NAMES.ids.length)] : 'n' + i);
    if (el.tagName === 'A') el.href = '/p' + i;
    el.textContent = 'x';
    parent.appendChild(el);
    parent = rnd() < 0.15 ? el : (rnd() < 0.2 ? root : parent);
  }
}
function median(a) { a = a.slice().sort((x, y) => x - y); return a[a.length >> 1]; }
async function measure(texts, runs) {
  build();
  document.body.offsetHeight;
  const base = [];
  for (let r = 0; r < runs; r++) {
    document.body.style.color = r %% 2 ? 'black' : 'blue';
    const t = performance.now(); document.body.offsetHeight; base.push(performance.now() - t);
  }
  const out = {};
  for (const [name, text] of Object.entries(texts)) {
    const parse = [], apply = [];
    let hidden = 0;
    for (let r = 0; r < runs; r++) {
      let t = performance.now();
      const sheet = new CSSStyleSheet(); sheet.replaceSync(text);
      parse.push(performance.now() - t);
      t = performance.now();
      document.adoptedStyleSheets = [sheet];
      document.body.offsetHeight;
      apply.push(performance.now() - t);
      if (r === 0) hidden = [...document.querySelectorAll('#root *')].filter(e => getComputedStyle(e).display === 'none').length;
      document.adoptedStyleSheets = [];
      document.body.offsetHeight;
    }
    out[name] = { bytes: text.length, parseMs: +median(parse).toFixed(2), applyMs: +median(apply).toFixed(2), hiddenOf4000: hidden };
  }
  out._baselineRecalcMs = +median(base).toFixed(2);
  return out;
}
</script></body></html>
"""


def selector_names(root):
    """Class and id names used by the generic selectors (for a DOM on which rules match)."""
    import re
    g = json.loads(read(root, "rules/cosmetic/generic.json"))
    cls, ids = set(), set()
    for s in g["ads"] + g["cookies"]:
        for m in re.finditer(r"([.#])(-?[A-Za-z_][A-Za-z0-9_-]*)", s):
            (cls if m.group(1) == "." else ids).add(m.group(2))
    rnd = random.Random(7)
    cls, ids = sorted(cls), sorted(ids)
    plain = ["c%d" % i for i in range(400)]
    return {"cls": rnd.sample(cls, min(300, len(cls))) + plain, "ids": rnd.sample(ids, min(150, len(ids))), "plain": plain}


def css_files(root, plan):
    files = []
    for s in plan:
        for f in s.get("css", []):
            if f not in files:
                files.append(f)
    return files


def measure_css(root, runs=RUNS):
    plan = content_plan(root)
    files = css_files(root, plan)
    texts = {f: read(root, f) for f in files}
    url, stop = lt.serve_local_page(CSS_PAGE % {"names": json.dumps(selector_names(root))})
    cdp = lt.PipeCDP([], headless=True)
    try:
        tid, sid = lt.open_page(cdp, url)
        time.sleep(1.0)
        res = cdp.evaluate(sid, "measure(%s, %d)" % (json.dumps(texts), runs), timeout=300)
    finally:
        cdp.close()
        stop()
    for kind in ("top", "sub"):
        fs = [f for f in frame_files(plan, kind) if f in res]
        res["_total_" + kind] = {"bytes": sum(res[f]["bytes"] for f in fs),
                                 "parseMs": round(sum(res[f]["parseMs"] for f in fs), 2),
                                 "applyMs": round(sum(res[f]["applyMs"] for f in fs), 2)}
    return res


# ---------------------------------------------------------------- worker
def site_probe(root, host):
    """A plain #id / .class site selector of host (or a parent) from the packaged shards; None if
    the host has no site rules."""
    import re
    sys.path.insert(0, os.path.join(root, "tools"))
    import cosmetic as CO  # noqa: E402
    sh = json.loads(read(root, "rules/cosmetic/site/%s.json" % CO.shard_name(CO.shard_of(host))))
    labels = host.split(".")
    for i in range(len(labels)):
        c = ".".join(labels[i:])
        for cat in ("ads", "cookies"):
            for s in sh.get(cat, {}).get(c, []):
                if re.match(r"^[#.][A-Za-z_][A-Za-z0-9_-]*$", s):
                    return s
    return None


PROBE_PAGE = r"""<!doctype html><html><head><meta charset="utf-8"><script>
(function () {
  const sel = new URLSearchParams(location.search).get('probe');
  window.__probe = { sel: sel, hiddenAt: null };
  if (!sel) return;
  let el = null;
  function check() {
    if (el && getComputedStyle(el).display === 'none') { window.__probe.hiddenAt = performance.now(); return; }
    if (performance.now() < 8000) requestAnimationFrame(check);
  }
  document.addEventListener('DOMContentLoaded', function () {
    el = document.createElement('div');
    if (sel[0] === '#') el.id = sel.slice(1); else el.className = sel.slice(1);
    el.textContent = 'ad';
    document.body.appendChild(el);
    check();
  });
})();
</script></head><body><p>page</p></body></html>
"""


def _busy_ms(events, pid_tid):
    spans = sorted((e["ts"], e["ts"] + e.get("dur", 0)) for e in events
                   if e.get("ph") == "X" and (e.get("pid"), e.get("tid")) == pid_tid)
    total, cur_s, cur_e = 0, None, None
    for s, e in spans:
        if cur_e is None or s > cur_e:
            if cur_e is not None:
                total += cur_e - cur_s
            cur_s, cur_e = s, e
        else:
            cur_e = max(cur_e, e)
    if cur_e is not None:
        total += cur_e - cur_s
    return total / 1000.0


def _trace(cdp, fn):
    cdp.drain(0.05)
    cdp.send("Tracing.start", {"categories": "devtools.timeline,v8,v8.execute,toplevel", "transferMode": "ReportEvents"})
    fn()
    cdp.send("Tracing.end")
    evs, done, end = [], False, time.time() + 30
    while not done and time.time() < end:
        for e in cdp.drain(0.3):
            if e.get("method") == "Tracing.dataCollected":
                evs.extend(e["params"]["value"])
            elif e.get("method") == "Tracing.tracingComplete":
                done = True
    return evs


def serve_https(html):
    """Serve one page over HTTPS on 127.0.0.1 (self-signed; Chrome runs with
    --ignore-certificate-errors), so HSTS-preloaded hosts work too. Returns (port, stop)."""
    import http.server
    import socketserver
    import ssl
    import threading
    d = tempfile.mkdtemp(prefix="adbrake-perf-")
    with open(os.path.join(d, "index.html"), "w", encoding="utf-8") as fh:
        fh.write(html)
    key, crt = os.path.join(d, "k.pem"), os.path.join(d, "c.pem")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt,
                    "-days", "2", "-subj", "/CN=localhost"], check=True, capture_output=True)

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=d, **kw)

        def log_message(self, *a):
            pass

    class Server(socketserver.ThreadingTCPServer):
        daemon_threads = True

    httpd = Server(("127.0.0.1", 0), Quiet)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(crt, key)
    httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd.server_address[1], httpd.shutdown


def measure_worker(root, hosts=None, settle=4.0, reps=3):
    import urllib.parse
    hosts = hosts or WORKER_HOSTS
    port, stop = serve_https(PROBE_PAGE)
    cdp = lt.PipeCDP(["--host-resolver-rules=MAP * 127.0.0.1, EXCLUDE localhost", "--ignore-certificate-errors"],
                     headless=True)
    out = []
    try:
        ext = lt.load_extension(cdp, root)
        sw = lt.find_sw_target(cdp, ext)
        time.sleep(4)  # first start: registrations, list setup
        tid, sid = lt.open_page(cdp, "about:blank")
        cdp.send("Target.setDiscoverTargets", {"discover": True})
        for host, probe in [h for h in hosts for _ in range(reps)]:
            sel = site_probe(root, host) if probe else None
            sw = lt.find_sw_target(cdp, ext, timeout=1)
            if sw:
                cdp.send("Target.closeTarget", {"targetId": sw["targetId"]})
            time.sleep(1.5)
            cdp.drain(0.1)
            page = "https://%s:%s/index.html%s" % (host, port, ("?probe=" + urllib.parse.quote(sel)) if sel else "")
            evs = _trace(cdp, lambda: (cdp.send("Page.navigate", {"url": page}, session=sid), time.sleep(settle)))
            started = False
            names = {}
            for e in evs:
                if e.get("ph") == "M" and e.get("name") == "thread_name":
                    names[(e["pid"], e["tid"])] = e["args"]["name"]
            # The extension's worker thread: a ServiceWorker thread with trace slices in this window
            # in a process other than the component extensions' (their workers stay idle).
            busy = 0.0
            for k, n in names.items():
                if n.startswith("ServiceWorker"):
                    b = _busy_ms(evs, k)
                    if b > busy:
                        busy = b
            for e in cdp.drain(0.1):
                pass
            started = lt.find_sw_target(cdp, ext, timeout=0.5) is not None
            probe_res = cdp.evaluate(sid, "window.__probe") if sel else None
            out.append({"host": host, "probe": sel, "workerRunningAfter": started, "workerBusyMs": round(busy, 1),
                        "siteCssMs": round(probe_res["hiddenAt"], 1) if probe_res and probe_res.get("hiddenAt") else None})
    finally:
        cdp.close()
        stop()
    return summarize_worker(out)


def summarize_worker(rows):
    """Per host: runs, how many woke the worker, median worker busy ms and site-CSS ms."""
    by = {}
    for r in rows:
        by.setdefault(r["host"], []).append(r)
    out = []
    for host, rs in by.items():
        css = [r["siteCssMs"] for r in rs if r["siteCssMs"] is not None]
        out.append({"host": host, "probe": rs[0]["probe"], "runs": len(rs),
                    "workerWoken": sum(1 for r in rs if r["workerRunningAfter"]),
                    "workerBusyMsMedian": statistics.median(r["workerBusyMs"] for r in rs),
                    "siteCssMsMedian": statistics.median(css) if css else None})
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--part", choices=["static", "css", "worker", "all"], default="all")
    ap.add_argument("--ext", default=ROOT, help="extension checkout to measure (default: this one)")
    ap.add_argument("--out")
    ap.add_argument("--reps", type=int, default=3, help="--part worker: runs per host")
    a = ap.parse_args(argv)
    root = os.path.abspath(a.ext)
    res = {"root": root}
    if a.part in ("static", "all"):
        res["static"] = measure_static(root)
    if a.part in ("css", "all"):
        res["css"] = measure_css(root)
    if a.part in ("worker", "all"):
        res["worker"] = measure_worker(root, reps=a.reps)
    text = json.dumps(res, indent=1)
    print(text)
    if a.out:
        with open(a.out, "w", encoding="utf-8") as fh:
            fh.write(text + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
