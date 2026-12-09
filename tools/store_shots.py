#!/usr/bin/env python3
"""Make the store images from the REAL extension (standard library, openssl + Google Chrome only).

    python3 -I tools/store_shots.py [--out docs/store/images] [--compose-only]

Nothing goes to the internet. The demo pages in docs/store/images/src/demo/ (fictional sites with
brand-free fake ads, a generic cookie dialog and a fake "verify your account" page) are served by
a local HTTPS server on 127.0.0.1 (self-signed certificate, Chrome runs with
--ignore-certificate-errors), and Chrome maps EVERY host name to that server
(--host-resolver-rules "MAP * 127.0.0.1:<port>, EXCLUDE localhost"). So the pages load from
news.example.com, video.example.net, recipes.example.org and account-security-verify.com, and their
ad and analytics tags really ask for real ad-network and tracker addresses (which the shipped rules
block), but every request ends at the local server, which answers by path only (the fake ad
creatives in demo/ads/, the demo pages, else an empty 204).

1. AFTER: headless Chrome with a throwaway profile and a copy of this folder loaded unpacked
   (CDP Extensions.loadUnpacked; the copy leaves out _metadata/, .git, docs/ and tests/, so a
   _metadata/ folder in the checkout is never touched and Chrome writes none into it). For each
   demo page: the page as the extension left it, then the popup opened as a background tab of the
   same window (so it reads that page as "the current tab" and shows its real counts). The counts
   and the popup's box positions are written to raw/counts.json. For the cookie page the settings
   switch "Cookie banners: auto-reject" (off by default) is switched on first with a real click on
   the settings page, and off again afterwards. Then the phishing host: Chrome
   is sent to https://account-security-verify.com/login (a host on the shipped phishing list,
   rules/phishing.bin) and the warning page AdBrake opens instead is captured. Then the popup
   on the article page and the settings page.
2. BEFORE: a second headless Chrome, same flags and same demo server, WITHOUT the extension:
   the same pages captured the same way.
3. Writes the composition pages (docs/store/images/src/make_pages.py) and renders them into
   1280x800 screenshots, a 440x280 small promo tile and a 1400x560 marquee (same Chrome).
   --compose-only skips steps 1-2 and reuses the captures in <out>/raw/.

Edits made in the captures (no third-party names in the images, docs/store/review-risks.md):
the popup's tip button reads "Support AdBrake" (its real label names payment wallets); the store
variant of the settings page hides rows naming other companies; on the warning page the two
credited list names (one names a wallet company) are cut from the lead sentence. Counts, hidden
ads and the cookie dialog's fate are exactly what the extension did.
"""
import argparse
import base64
import http.server
import json
import os
import shutil
import socketserver
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import live_test as lt  # noqa: E402

POPUP_W = 630  # src/popup/popup.css: body width
DEMO_W, DEMO_H = 1000, 760  # CSS viewport of the demo page captures (taken at 2x)
SCAM_W, SCAM_H = 720, 547    # the phishing page and the warning page: same shape, narrower, so the text reads
# name -> (URL, seconds to wait after load). Every host maps to the local demo server.
DEMO_PAGES = {
    "article": ("https://news.example.com/article.html", 8),
    "video": ("https://video.example.net/video.html", 8),
    "cookies": ("https://recipes.example.org/recipes.html", 8),
}
# On the shipped phishing list (rules/phishing.bin; checked with src/shared/phishset.js) and free of
# any brand name. Served by the local demo server as demo/signin.html (no form, no inputs).
SCAM_URL = "https://account-security-verify.com/login"
ROUTES = {"/login": "signin.html"}


def ext_copy():
    """A copy of the extension without _metadata/ (Chrome refuses to load a folder with one, and
    writes its own there), docs, tests or git data. Returns (temp dir, extension dir)."""
    tmp = tempfile.mkdtemp(prefix="adbrake-shots-")
    dst = os.path.join(tmp, "ext")
    shutil.copytree(ROOT, dst, ignore=shutil.ignore_patterns(
        "_metadata", ".git", "docs", "tests", "results", ".claude", ".serena", "node_modules", "__pycache__"))
    return tmp, dst


def serve_demo(demo_dir):
    """HTTPS server for the demo pages on 127.0.0.1 (self-signed). Answers by path, whatever the host:
    ROUTES, then demo/ads/<basename> (fake creatives), then demo/<path>, else 204 No Content.
    Returns (port, stop)."""
    tmp = tempfile.mkdtemp(prefix="adbrake-demo-")
    key, crt = os.path.join(tmp, "k.pem"), os.path.join(tmp, "c.pem")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt,
                    "-days", "2", "-subj", "/CN=demo.localhost"], check=True, capture_output=True)
    types = {".html": "text/html; charset=utf-8", ".css": "text/css", ".svg": "image/svg+xml", ".js": "text/javascript"}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            path = urllib.parse.urlsplit(self.path).path
            cands = [ROUTES.get(path, ""), os.path.join("ads", os.path.basename(path)), path.lstrip("/")]
            for rel in cands:
                f = os.path.normpath(os.path.join(demo_dir, rel)) if rel else ""
                if f.startswith(demo_dir + os.sep) and os.path.isfile(f):
                    with open(f, "rb") as fh:
                        body = fh.read()
                    self.send_response(200)
                    self.send_header("Content-Type", types.get(os.path.splitext(f)[1], "application/octet-stream"))
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    self.wfile.write(body)
                    return
            self.send_response(204)
            self.end_headers()

        def log_message(self, *a):
            pass

    class Server(socketserver.ThreadingTCPServer):
        daemon_threads = True
        allow_reuse_address = True

    httpd = Server(("127.0.0.1", 0), Handler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(crt, key)
    httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    def stop():
        httpd.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)
    return httpd.server_address[1], stop


def chrome_flags(port):
    return ["--window-size=1280,900", "--lang=en-US", "--accept-lang=en-US,en", "--hide-scrollbars", "--mute-audio",
            "--host-resolver-rules=MAP * 127.0.0.1:%d, EXCLUDE localhost" % port, "--ignore-certificate-errors"]


def shot(cdp, sid, path, clip=None, scale=2, beyond=True):
    params = {"format": "png", "captureBeyondViewport": beyond}
    if clip:
        params["clip"] = dict(clip, scale=1)
    data = cdp.send("Page.captureScreenshot", params, session=sid, timeout=60)["data"]
    with open(path, "wb") as fh:
        fh.write(base64.b64decode(data))
    print("wrote", os.path.relpath(path, ROOT))


def metrics(cdp, sid, w, h, scale=2, dark=False):
    cdp.send("Emulation.setDeviceMetricsOverride", {"width": w, "height": h, "deviceScaleFactor": scale,
                                                    "mobile": False}, session=sid)
    cdp.send("Emulation.setEmulatedMedia", {"features": [{"name": "prefers-color-scheme",
                                                          "value": "dark" if dark else "light"},
                                                         # still images: no transitions caught half way
                                                         {"name": "prefers-reduced-motion", "value": "reduce"}]},
             session=sid)


def wait_load(cdp, sid, timeout=40):
    end = time.time() + timeout
    while time.time() < end:
        try:
            if cdp.evaluate(sid, "document.readyState") == "complete":
                return True
        except lt.CDPError:
            pass
        time.sleep(0.5)
    return False


POPUP_SCRUB = """(() => {
    // Keep the tip button (same card icon) but give it a brand-free label in the captures only.
    document.querySelector('#support-link span').textContent = 'Support AdBrake \u2197';
})()"""
POPUP_INFO = """(() => {
    const t = id => document.getElementById(id).textContent;
    const box = sel => { const r = document.querySelector(sel).getBoundingClientRect();
      return {x: r.x, y: r.y, width: r.width, height: r.height}; };
    const b = document.body.getBoundingClientRect();
    return {ads: t('g-ads'), trackers: t('g-trackers'), banners: t('g-banners'), cookies: t('g-cookies'),
            host: t('site-host'), note: t('counts-note'), tagline: document.querySelector('.tagline').textContent,
            stats: box('.stats'), site: box('.card.site'), hero: box('.hero'),
            body: {w: Math.ceil(b.width), h: Math.ceil(b.height)}};
})()"""


def open_popup(cdp, base, dark=False):
    """The popup as a background tab of the current window: tabs.query({active, currentWindow})
    is the page tab activated just before. Returns (targetId, sessionId) once it has its counts."""
    tid = cdp.send("Target.createTarget", {"url": "about:blank", "background": True})["targetId"]
    sid = lt.attach(cdp, tid)
    cdp.send("Page.enable", session=sid)
    metrics(cdp, sid, POPUP_W, 600, dark=dark)
    cdp.send("Page.navigate", {"url": base + "src/popup/popup.html"}, session=sid)
    wait_load(cdp, sid)
    time.sleep(2.5)
    return tid, sid


def set_switch(cdp, base, key, on, row_png=None):
    """Turn a settings switch (input[data-bkey=key]) on or off with a real click on the settings
    page, as a user would. With row_png, also captures that settings row (light, 2x) once switched,
    with the credited list name cut from its help text like the store variant of the page."""
    tid, sid = lt.open_page(cdp, base + "src/options/options.html")
    metrics(cdp, sid, 760, 900)
    cdp.send("Page.reload", session=sid)
    wait_load(cdp, sid)
    time.sleep(2)
    sel = "input[data-bkey=%s]" % key
    if cdp.evaluate(sid, "document.querySelector('%s').checked" % sel) != on:
        r = cdp.evaluate(sid, "(() => { const e = document.querySelector('%s').closest('label');"
                              " e.scrollIntoView({block: 'center'}); const r = e.getBoundingClientRect();"
                              " return {x: r.x + r.width / 2, y: r.y + r.height / 2}; })()" % sel)
        for typ in ("mousePressed", "mouseReleased"):
            cdp.send("Input.dispatchMouseEvent", {"type": typ, "x": r["x"], "y": r["y"], "button": "left",
                                                  "clickCount": 1}, session=sid)
        time.sleep(2.5)  # saved, content scripts registered
    state = cdp.evaluate(sid, "document.querySelector('%s').checked" % sel)
    print("switch", key, state)
    if row_png:
        cdp.evaluate(sid, "(() => { const row = document.querySelector('%s').closest('.opt');"
                          " row.querySelectorAll('.muted').forEach(e => e.textContent = e.textContent"
                          ".replace(/ \\(DuckDuckGo autoconsent\\)/, '')); })()" % sel)
        time.sleep(0.5)
        b = cdp.evaluate(sid, "(() => { const r = document.querySelector('%s').closest('.opt').getBoundingClientRect();"
                              " return {x: r.x, y: r.y + scrollY, width: r.width, height: r.height}; })()" % sel)
        shot(cdp, sid, row_png, clip={"x": b["x"] - 8, "y": b["y"] - 6, "width": b["width"] + 16, "height": b["height"] + 12})
    cdp.send("Target.closeTarget", {"targetId": tid})
    return state


def capture_page(cdp, url, path, settle, w=DEMO_W, h=DEMO_H):
    """Open url in a new tab at w x h, wait, capture the viewport at 2x. Returns (tid, sid)."""
    tid, sid = lt.open_page(cdp, "about:blank")
    metrics(cdp, sid, w, h)
    cdp.send("Page.navigate", {"url": url}, session=sid)
    wait_load(cdp, sid, 30)
    time.sleep(settle)
    cdp.send("Target.activateTarget", {"targetId": tid})
    shot(cdp, sid, path, clip={"x": 0, "y": 0, "width": w, "height": h}, beyond=False)
    return tid, sid


def capture_before(out_raw, port):
    """BEFORE: the same demo pages in a Chrome without the extension (same flags, same server)."""
    cdp = lt.PipeCDP(chrome_flags(port), headless=True)
    try:
        for name, (url, settle) in DEMO_PAGES.items():
            tid, _ = capture_page(cdp, url, os.path.join(out_raw, "%s-before.png" % name), settle)
            cdp.send("Target.closeTarget", {"targetId": tid})
        tid, _ = capture_page(cdp, SCAM_URL, os.path.join(out_raw, "scam-before.png"), 3, SCAM_W, SCAM_H)
        cdp.send("Target.closeTarget", {"targetId": tid})
    finally:
        cdp.close()


def capture(out_raw, port):
    tmp, ext_dir = ext_copy()
    cdp = lt.PipeCDP(chrome_flags(port), headless=True)
    counts = {}
    try:
        ext = lt.load_extension(cdp, ext_dir)
        print("extension", ext)
        time.sleep(4)  # first start: rulesets, content script registration
        base = "chrome-extension://%s/" % ext

        # 1. AFTER: each demo page as AdBrake left it, and the popup's real counts for it.
        for name, (url, settle) in DEMO_PAGES.items():
            if name == "cookies":
                # Auto-reject is a settings switch, off by default; switched on for this page only
                # (and off again below, so the settings captures show the defaults).
                counts["autoreject_switch"] = set_switch(cdp, base, "autoRejectCookies", True,
                                                         os.path.join(out_raw, "options-autoreject.png"))
            tid, sid = capture_page(cdp, url, os.path.join(out_raw, "%s-after.png" % name), settle)
            if name == "cookies":
                counts["cookies_page_choice"] = cdp.evaluate(sid, "document.getElementById('choice').textContent")
            ptid, psid = open_popup(cdp, base)
            info = cdp.evaluate(psid, POPUP_INFO)
            print("popup on", name, {k: info[k] for k in ("ads", "trackers", "banners", "cookies", "host", "note")})
            counts[name] = info
            cdp.evaluate(psid, POPUP_SCRUB)
            time.sleep(0.5)
            shot(cdp, psid, os.path.join(out_raw, "popup-%s.png" % name),
                 clip={"x": 0, "y": 0, "width": info["body"]["w"], "height": info["body"]["h"]})
            cdp.send("Target.closeTarget", {"targetId": ptid})
            if name == "cookies":
                set_switch(cdp, base, "autoRejectCookies", False)
            if name != "article":
                cdp.send("Target.closeTarget", {"targetId": tid})
            else:
                article_tid = tid

        # 2. The phishing host: AdBrake sends the tab to its warning page.
        tid, sid = lt.open_page(cdp, "about:blank")
        metrics(cdp, sid, SCAM_W, SCAM_H)
        cdp.send("Page.navigate", {"url": SCAM_URL}, session=sid)
        href = ""
        for _ in range(40):
            time.sleep(0.5)
            try:
                href = cdp.evaluate(sid, "location.href")
            except lt.CDPError:
                continue
            if href.startswith(base + "src/warning/"):
                break
        wait_load(cdp, sid)
        time.sleep(2)
        counts["scam"] = {"url": href, "lead": cdp.evaluate(sid, "document.getElementById('ss-lead').textContent")}
        print("warning page", counts["scam"])
        # The lead credits the two public lists by name; one is a wallet company's. Cut the names
        # (the same names are cut from the settings page captures) and keep the rest as it is.
        cdp.evaluate(sid, """(() => { const s = document.getElementById('ss-sources');
            if (s && s.previousSibling) s.previousSibling.textContent = s.previousSibling.textContent.replace(/: $/, '');
            if (s) s.remove(); })()""")
        time.sleep(0.5)
        shot(cdp, sid, os.path.join(out_raw, "scam-after.png"), clip={"x": 0, "y": 0, "width": SCAM_W, "height": SCAM_H},
             beyond=False)
        cdp.send("Target.closeTarget", {"targetId": tid})

        # 3. The popup on the article page (light) for shot 5.
        cdp.send("Target.activateTarget", {"targetId": article_tid})
        ptid, psid = open_popup(cdp, base)
        info = cdp.evaluate(psid, POPUP_INFO)
        print("popup light", {k: info[k] for k in ("ads", "trackers", "banners", "host")})
        cdp.evaluate(psid, POPUP_SCRUB)
        time.sleep(0.8)
        shot(cdp, psid, os.path.join(out_raw, "popup-light.png"),
             clip={"x": 0, "y": 0, "width": info["body"]["w"], "height": info["body"]["h"]})
        cdp.send("Target.closeTarget", {"targetId": ptid})
        cdp.send("Target.closeTarget", {"targetId": article_tid})
        with open(os.path.join(out_raw, "counts.json"), "w") as fh:
            json.dump(counts, fh, indent=1)

        # 4. Settings page (light and dark), full height, plus section offsets for cropping.
        # Store variant: example rules saved with the page's own Save buttons (throwaway profile);
        # rows and sections that name other companies (video sites, payment wallets) and the crypto
        # addresses are hidden, and brand names in the grey help text are cut out
        # (docs/store/review-risks.md, risk 6). Everything shown is real UI.
        scrub = """(() => {
            const set = (id, v) => { const t = document.getElementById(id); t.value = v;
              t.dispatchEvent(new Event('input', {bubbles: true}));
              t.closest('section').querySelector('button').click(); };
            set('allowlist', 'bank.example.com\\nintranet.example.org');
            set('userfilters', 'example.com##.newsletter-popup\\nexample.org##.sidebar-promo\\nnews.example.net##.autoplay-video');
            const s = document.createElement('style');
            s.textContent = '#support-usdc, #support-btc, #sec-order, #sec-stats, #sec-lists { display: none !important; }';
            document.head.appendChild(s);
            document.querySelectorAll('.muted').forEach(e => {
              e.textContent = e.textContent.replace(/ and on Twitch/, '').replace(/, including the Twitch features on twitch\\.tv/, '');
            });
            document.querySelectorAll('.muted').forEach(e => {
              e.textContent = e.textContent.replace(/ \\(taken from EasyPrivacy\\)/, '');
            });
            document.querySelectorAll('.muted').forEach(e => {
              e.textContent = e.textContent.replace(/ \\((EasyList|EasyPrivacy|EasyList Cookie List|DuckDuckGo autoconsent|Phishing\\.Database and MetaMask eth-phishing-detect)\\)/g, '');
            });
            const brand = /YouTube|Twitch|Apple|Google|DuckDuckGo|Revolut/;
            document.querySelectorAll('.opt, .nav-row, .caption, main > section').forEach(e => {
              const own = e.matches('main > section') ? (e.querySelector('h2') || {}).textContent || '' : e.textContent;
              if (brand.test(own)) e.style.display = 'none'; });
            document.querySelectorAll('.opt strong').forEach(e => {
              e.textContent = e.textContent.split(', fbclid, gclid').join(''); });
        })()"""
        boxjs = """(() => { const o = {};
            document.querySelectorAll('main > header, main > section, main > nav').forEach((s, i) => {
              if (getComputedStyle(s).display === 'none') return;
              const r = s.getBoundingClientRect(); const h = s.querySelector('h2');
              const k = h ? h.textContent : (s.tagName === 'NAV' ? 'More settings' : 'header');
              o[k] = {x: r.x, y: r.y + scrollY, width: r.width, height: r.height}; });
            o._page = {width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight};
            return o; })()"""
        for dark in (False, True):
            tid, sid = lt.open_page(cdp, base + "src/options/options.html")
            metrics(cdp, sid, 760, 900, dark=dark)
            cdp.send("Page.reload", session=sid)
            wait_load(cdp, sid)
            time.sleep(2.5)
            names = ["options-dark"] if dark else ["options-light", "options-store-light"]
            for name in names:
                if name != "options-light":  # options-light is the page as it is, for reference
                    cdp.evaluate(sid, scrub)
                    time.sleep(1.5)
                # Viewport as tall as the page, so the fixed background covers all of it.
                full_h = cdp.evaluate(sid, "document.documentElement.scrollHeight")
                metrics(cdp, sid, 760, full_h, dark=dark)
                time.sleep(1)
                boxes = cdp.evaluate(sid, boxjs)
                with open(os.path.join(out_raw, name + ".json"), "w") as fh:
                    json.dump(boxes, fh, indent=1)
                shot(cdp, sid, os.path.join(out_raw, name + ".png"),
                     clip={"x": 0, "y": 0, "width": boxes["_page"]["width"], "height": boxes["_page"]["height"]})
            cdp.send("Target.closeTarget", {"targetId": tid})
    finally:
        cdp.close()
        shutil.rmtree(tmp, ignore_errors=True)


def render_compositions(src_dir, out_dir):
    """Render every <name>-<w>x<h>.html in src_dir to <out_dir>/<name>.png at that size."""
    cdp = lt.PipeCDP(["--hide-scrollbars", "--allow-file-access-from-files"], headless=True)
    try:
        for f in sorted(os.listdir(src_dir)):
            if not f.endswith(".html") or "-" not in f or "x" not in f.rsplit("-", 1)[1]:
                continue
            name, size = f[:-5].rsplit("-", 1)
            w, h = (int(x) for x in size.split("x"))
            tid, sid = lt.open_page(cdp, "about:blank")
            metrics(cdp, sid, w, h, scale=1)
            cdp.send("Page.navigate", {"url": "file://" + os.path.join(src_dir, f)}, session=sid)
            wait_load(cdp, sid)
            time.sleep(1.5)
            shot(cdp, sid, os.path.join(out_dir, name + ".png"), clip={"x": 0, "y": 0, "width": w, "height": h})
            cdp.send("Target.closeTarget", {"targetId": tid})
    finally:
        cdp.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(ROOT, "docs", "store", "images"))
    ap.add_argument("--compose-only", action="store_true")
    a = ap.parse_args()
    raw = os.path.join(a.out, "raw")
    os.makedirs(raw, exist_ok=True)
    if not a.compose_only:
        port, stop = serve_demo(os.path.join(a.out, "src", "demo"))
        try:
            capture(raw, port)
            capture_before(raw, port)
        finally:
            stop()
    # The composition pages read the section positions and counts written at capture.
    subprocess.run([sys.executable, "-I", os.path.join(a.out, "src", "make_pages.py")], check=True)
    render_compositions(os.path.join(a.out, "src"), a.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
