#!/usr/bin/env python3
"""Layout test for the popup (src/popup/): renders popup.html in headless Google Chrome with
stand-ins for chrome.* (no extension, no network), at the size Chrome gives a popup (the page's
preferred size, at most 800x600), on a normal web tab and on a Twitch tab (the extra Twitch row),
in light and dark, and with the occasional support note shown. For each it checks:

  - nothing scrolls: scrollHeight <= clientHeight (and widths) on html, body and both panels;
  - no visible element's box leaves its panel (screen-reader-only text aside), and no panel
    leaves the popup;
  - the support panel's Phone, USDC and BTC tabs are on screen and clickable (elementFromPoint),
    and each one shows its view (QR code; address and Copy for the coins) fully inside the popup;
  - "Report a problem" (normal, YouTube and Twitch tabs, light and dark): the panel replaces both
    panels, nothing scrolls or is cut off, every control is reachable, the preview shows the
    hostname only (the full address after ticking it), the video block only on YouTube / Twitch,
    the page is asked for the player state only after "Report" is pressed, and Back restores the
    popup.

The last point is what failed on Twitch in 2.0.3: the Twitch section made the grid row taller than
the popup, the support panel stretched with it, and its crypto section ended up below the bottom
edge of the popup (cut off), with an empty gap in the middle of the panel.

Run with:  python3 -I tests/test_popup_layout.py   (prints "RESULT OK <n> passed"; needs Google
Chrome; without it the test says SKIPPED and passes 0 tests). ADBRAKE_ROOT=<dir> checks another
copy of the extension (for example an older commit) instead of this one.
"""
import os
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.environ.get("ADBRAKE_ROOT") or os.path.dirname(HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "tools"))
import live_test as lt  # noqa: E402

# chrome.* stand-ins. ?twitch=1: the current tab is a Twitch channel with the page script loaded;
# ?youtube=1: a YouTube video (the report's player probe answers; window.__probes counts the calls);
# ?highlight=1: the occasional support note is due. Counts are made up; no address or link here
# (src/shared/donate.js supplies them).
STUB = r"""
(function () {
  var q = new URLSearchParams(location.search);
  var twitch = q.has('twitch'), highlight = q.has('highlight'), youtube = q.has('youtube');
  window.__probes = 0;
  var tabUrl = twitch ? 'https://www.twitch.tv/somechannel' : youtube ? 'https://www.youtube.com/watch?v=abcdefghijk&t=42'
    : 'https://news.example.com/world/today?id=12345';
  var DAY = 86400000;
  var store = {
    adbrakeInstalledAt: Date.now() - 40 * DAY,
    adbrakeSeenBlocked: { total: highlight ? 9990 : 120, lastKey: 'x', lastCount: 0 },
    adbrakeSupportPrompt: { version: '2.0.3', lastMilestone: highlight ? 1000 : 0, lastShownAt: highlight ? Date.now() - 90 * DAY : 0 }
  };
  var tw = { detected: 3, backup: 2, stripped: 1, standalone: 0, failures: 0 };
  var twState = { tab: { stats: tw, degraded: false, lastEvent: { at: Date.now() - 60000, text: 'Ad blocked' } },
    lifetime: { detected: 412, backup: 380, stripped: 30, standalone: 9, failures: 2 } };
  function infos() {
    var out = [], add = function (set, n) { for (var i = 0; i < n; i++) out.push({ rule: { ruleId: 100 + out.length, rulesetId: set } }); };
    add('ads_1', 31); add('privacy_1', 17); add('cookie_strip', 6); add('cookies_1', 1);
    return out;
  }
  var noop = function () {};
  window.chrome = {
    runtime: { getManifest: function () { return { version: '2.0.3' }; }, openOptionsPage: noop, lastError: undefined,
      sendMessage: function (m) { return Promise.resolve(m && m.type === 'popup-get-state' && twitch ? twState : null); },
      getURL: function (p) { return p; }, onMessage: { addListener: noop } },
    tabs: { query: function () { return Promise.resolve([{ id: 7, url: tabUrl }]); },
      create: function () { return Promise.resolve({}); }, reload: noop,
      sendMessage: function (a, b, c, cb) { cb && cb(twitch ? { pageHooked: true, degraded: [] } : null); } },
    storage: {
      local: { get: function (k) { var o = {}; [].concat(k).forEach(function (x) { if (x in store) o[x] = store[x]; }); return Promise.resolve(o); },
        set: function (o) { Object.assign(store, o); return Promise.resolve(); } },
      session: { get: function () { return Promise.resolve({ 'page:7': { t: 1, hidden: 2, rejected: 0 } }); } },
      onChanged: { addListener: noop }
    },
    declarativeNetRequest: { getMatchedRules: function () { return Promise.resolve({ rulesMatchedInfo: infos() }); } },
    scripting: { executeScript: function (o) {
      if (!o || o.world !== 'MAIN') return Promise.resolve();
      window.__probes++;
      return Promise.resolve([{ result: { player: true, video: true, state: 1, adShowing: false, live: false, errorCode: 0,
        errorScreen: false, adblockWall: false, paused: false, ended: false, readyState: 4 } }]);
    } }
  };
})();
"""

# The popup's preferred size, as Chrome sizes a popup to its document (capped at 800x600): measured
# in a very short viewport so that 100vh (body min-height in src/ui/common.css) adds nothing.
SIZE_JS = """(() => { const r = document.body.getBoundingClientRect();
  return [Math.min(800, Math.ceil(r.right)), Math.min(600, Math.ceil(document.documentElement.scrollHeight))]; })()"""

CHECK_JS = r"""(() => {
  const problems = [];
  const vis = e => { const s = getComputedStyle(e); return s.display !== 'none' && s.visibility !== 'hidden' && e.getClientRects().length > 0; };
  const name = e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).join('.') : '');
  const scroll = e => { if (e.scrollHeight > e.clientHeight || e.scrollWidth > e.clientWidth)
    problems.push(name(e) + ' scrolls: ' + e.scrollWidth + 'x' + e.scrollHeight + ' in ' + e.clientWidth + 'x' + e.clientHeight); };
  scroll(document.documentElement); scroll(document.body);
  for (const p of document.querySelectorAll('.panel')) {
    if (!vis(p)) continue;
    scroll(p);
    const pr = p.getBoundingClientRect();
    if (pr.left < -0.5 || pr.top < -0.5 || pr.right > innerWidth + 0.5 || pr.bottom > innerHeight + 0.5)
      problems.push(name(p) + ' leaves the popup: ' + [pr.left, pr.top, pr.right, pr.bottom].map(Math.round) + ' vs ' + innerWidth + 'x' + innerHeight);
    for (const e of p.querySelectorAll('*')) {
      if (e.closest('svg') && e.tagName.toLowerCase() !== 'svg') continue;
      if (e.closest('.sr-only')) continue;   // clipped to 1px on purpose (screen readers only)
      if (!vis(e)) continue;
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (r.left < pr.left - 0.5 || r.top < pr.top - 0.5 || r.right > pr.right + 0.5 || r.bottom > pr.bottom + 0.5)
        problems.push(name(e) + ' leaves ' + name(p) + ': ' + [r.left, r.top, r.right, r.bottom].map(Math.round));
    }
  }
  return problems;
})()"""

# Is the element on screen, inside the popup, and the topmost thing at its centre?
REACH_JS = r"""((id) => {
  const e = document.getElementById(id);
  if (!e) return id + ' missing';
  const s = getComputedStyle(e);
  if (s.display === 'none' || s.visibility === 'hidden' || !e.getClientRects().length) return id + ' not rendered';
  const r = e.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return id + ' too small: ' + r.width + 'x' + r.height;
  if (r.left < 0 || r.top < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5)
    return id + ' outside the popup: ' + [r.left, r.top, r.right, r.bottom].map(Math.round) + ' vs ' + innerWidth + 'x' + innerHeight;
  let op = 1; for (let n = e; n && n.nodeType === 1; n = n.parentElement) op *= Number(getComputedStyle(n).opacity);
  if (op < 0.99) return id + ' faded out (opacity ' + op + ')';
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  if (!hit || !(hit === e || e.contains(hit) || hit.contains(e))) return id + ' covered by ' + (hit ? hit.outerHTML.slice(0, 80) : 'nothing');
  return '';
})"""

# The square popup window: the panels sit on the body with one small even gutter (the same on
# every side and between the panels), a modest corner radius, and equal heights.
FRAME_JS = r"""(() => {
  const b = document.body.getBoundingClientRect();
  const H = document.documentElement.scrollHeight;
  const ps = [...document.querySelectorAll('.panel')].filter(p => getComputedStyle(p).display !== 'none')
    .map(p => p.getBoundingClientRect());
  const g = [ps[0].left - b.left, ps[0].top - b.top, b.right - ps[ps.length - 1].right, H - ps[0].bottom];
  for (let i = 1; i < ps.length; i++) g.push(ps[i].left - ps[i - 1].right);
  const radii = [...document.querySelectorAll('.panel')].filter(p => getComputedStyle(p).display !== 'none')
    .map(p => parseFloat(getComputedStyle(p).borderTopLeftRadius));
  return { gutters: g.map(x => Math.round(x * 10) / 10), radii, heights: ps.map(r => Math.round(r.height)) };
})()"""

# Dark mode: every piece of text in the panels reaches 4.5:1 against the lightest background it
# can sit on (every colour stop of every ancestor's background composited, worst case kept).
# Text on the red controls (power, primary buttons, heart, chip button) is left out.
CONTRAST_JS = r"""(() => {
  const parse = s => { const out = []; const re = /rgba?\(([^)]+)\)/g; let m;
    while ((m = re.exec(s))) { const p = m[1].split(/[\s,\/]+/).filter(Boolean).map(Number); out.push([p[0], p[1], p[2], p.length > 3 ? p[3] : 1]); }
    return out; };
  const over = (c, bg) => [0, 1, 2].map(i => c[i] * c[3] + bg[i] * (1 - c[3]));
  const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const bgOf = e => {
    const chain = []; for (let n = e; n; n = n.parentElement) chain.unshift(n);
    let bg = [255, 255, 255];
    for (const n of chain) {
      const s = getComputedStyle(n); const cols = parse(s.backgroundColor + ' ' + s.backgroundImage);
      let best = null;
      for (const c of cols) { const o = over(c, bg); if (!best || lum(o) > lum(best)) best = o; }
      if (best) bg = best;
    }
    return bg;
  };
  const skip = 'button.primary, a.button.primary, .chip-btn, .heart, .power, .sr-only, .qr-tile';
  const bad = [];
  for (const p of document.querySelectorAll('.panel')) {
    if (getComputedStyle(p).display === 'none') continue;
    for (const e of p.querySelectorAll('*')) {
      if (e.closest(skip) || e.closest('svg')) continue;
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden' || !e.getClientRects().length) continue;
      if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      const bg = bgOf(e); const fg = over(parse(s.color)[0], bg); const r = ratio(fg, bg);
      if (r < 4.5) bad.push((e.id || e.className || e.tagName) + ' ' + r.toFixed(2) + ':1 (' + s.color + ')');
    }
  }
  return { bad, bodyBg: parse(getComputedStyle(document.documentElement).backgroundColor)[0] };
})()"""

VIEWS = (("phone", "support-phone", ("support-phone",)),
         ("usdc", "coin-usdc", ("usdc-address", "usdc-copy")),
         ("btc", "coin-btc", ("btc-address", "btc-copy")))


def harness_url(tmp):
    src_dir = os.path.join(ROOT, "src", "popup")
    with open(os.path.join(src_dir, "popup.html"), encoding="utf-8") as fh:
        html = fh.read()
    html = html.replace("<head>", '<head>\n<base href="file://%s/">\n<script>%s</script>' % (src_dir, STUB), 1)
    path = os.path.join(tmp, "popup.html")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(html)
    return "file://" + path


@unittest.skipUnless(os.path.exists(lt.CHROME), "Google Chrome not found at " + lt.CHROME)
class PopupLayout(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="adbrake-popup-layout-")
        cls.url = harness_url(cls.tmp)
        cls.cdp = lt.PipeCDP(["--window-size=1000,800", "--hide-scrollbars", "--allow-file-access-from-files"], headless=True)

    @classmethod
    def tearDownClass(cls):
        cls.cdp.close()

    def open(self, query, dark):
        cdp = self.cdp
        tid, sid = lt.open_page(cdp, self.url + query)
        self.addCleanup(lambda: cdp.send("Target.closeTarget", {"targetId": tid}))
        cdp.send("Emulation.setDeviceMetricsOverride", {"width": 800, "height": 40, "deviceScaleFactor": 1, "mobile": False}, session=sid)
        cdp.send("Emulation.setEmulatedMedia", {"features": [{"name": "prefers-color-scheme", "value": "dark" if dark else "light"},
                                                             {"name": "prefers-reduced-motion", "value": "reduce"}]}, session=sid)
        cdp.send("Page.reload", session=sid)
        deadline = time.time() + 10
        while time.time() < deadline:   # popup.js has run and the counts are in
            time.sleep(0.2)
            try:
                if cdp.evaluate(sid, "document.readyState === 'complete' && document.getElementById('g-ads').textContent !== '–'"):
                    break
            except lt.CDPError:
                pass
        time.sleep(0.3)
        w, h = cdp.evaluate(sid, SIZE_JS)
        cdp.send("Emulation.setDeviceMetricsOverride", {"width": w, "height": h, "deviceScaleFactor": 1, "mobile": False}, session=sid)
        time.sleep(0.3)
        return sid, w, h

    def check_state(self, query, dark, twitch):
        sid, w, h = self.open(query, dark)
        label = "%s %s (%dx%d)" % (query or "normal tab", "dark" if dark else "light", w, h)
        ev = lambda js: self.cdp.evaluate(sid, js)  # noqa: E731
        with self.subTest(label, check="twitch row"):
            self.assertEqual(ev("!document.getElementById('twitch').hidden"), twitch, label + ": Twitch row shown only on Twitch")
        with self.subTest(label, check="size"):
            self.assertLessEqual(w, 800, label)
            self.assertLessEqual(h, 600, label)
        with self.subTest(label, check="no scroll or clipping"):
            self.assertEqual(ev(CHECK_JS), [], label)
        with self.subTest(label, check="square frame"):
            self.check_frame(ev(FRAME_JS), label)
        if dark:
            with self.subTest(label, check="dark backdrop"):
                self.assertLess(max(ev(CONTRAST_JS)["bodyBg"][:3]), 60, label + ": dark backdrop")
        for key, view, parts in VIEWS:
            with self.subTest(label, view=key):
                tab = "tab-" + key
                self.assertEqual(ev(REACH_JS + "(%r)" % tab), "", label + ": " + tab + " reachable")
                ev("document.getElementById(%r).click()" % tab)
                time.sleep(0.3)
                self.assertEqual(ev("document.getElementById(%r).getAttribute('aria-selected')" % tab), "true", label)
                for part in (view,) + parts:
                    self.assertEqual(ev(REACH_JS + "(%r)" % part), "", label + ": " + key + " view")
                qr = ev("(() => { const i = document.querySelector('#%s img'); if (!i) return 'no QR image';"
                        " const r = i.getBoundingClientRect(); return r.width >= 80 && r.bottom <= innerHeight && i.complete && i.naturalWidth > 0 ? '' :"
                        " 'QR not shown: ' + [r.width, r.bottom, i.complete, i.naturalWidth]; })()" % view)
                self.assertEqual(qr, "", label + ": " + key + " QR code")
                self.assertEqual(ev(CHECK_JS), [], label + " with " + key + " selected")
                if dark:
                    self.assertEqual(ev(CONTRAST_JS)["bad"], [], label + " with " + key + ": text below 4.5:1 in dark")
        return w, h

    REPORT_PARTS = ("report-back", "kind-ad", "kind-broken", "kind-other", "report-note", "rf-site", "rf-url", "rf-version",
                    "rf-browser", "rf-mode", "rf-counts", "report-preview", "report-copy", "report-issue")

    def resize_to_content(self, sid):
        self.cdp.send("Emulation.setDeviceMetricsOverride", {"width": 800, "height": 40, "deviceScaleFactor": 1, "mobile": False}, session=sid)
        time.sleep(0.3)
        w, h = self.cdp.evaluate(sid, SIZE_JS)
        self.cdp.send("Emulation.setDeviceMetricsOverride", {"width": w, "height": h, "deviceScaleFactor": 1, "mobile": False}, session=sid)
        time.sleep(0.3)
        return w, h

    def check_report(self, query, dark, video):
        sid, w0, h0 = self.open(query, dark)
        ev = lambda js: self.cdp.evaluate(sid, js)  # noqa: E731
        label = "report %s %s" % (query or "normal tab", "dark" if dark else "light")
        self.assertEqual(ev("window.__probes"), 0, label + ": nothing read from the page before Report is pressed")
        self.assertEqual(ev(REACH_JS + "('report-open')"), "", label + ": Report button reachable")
        ev("document.getElementById('report-open').click()")
        time.sleep(0.5)
        w, h = self.resize_to_content(sid)
        label += " (%dx%d)" % (w, h)
        self.assertLessEqual(w, 800, label)
        self.assertLessEqual(h, 600, label)
        self.assertLessEqual(abs(h - h0), 2, label + ": the popup keeps its height (%d before)" % h0)
        self.assertEqual(ev("[...document.querySelectorAll('.panel')].filter(p => getComputedStyle(p).display !== 'none').map(p => p.id)"),
                         ["report"], label + ": only the report panel is shown")
        self.assertEqual(ev(CHECK_JS), [], label)
        self.check_frame(ev(FRAME_JS), label)
        for part in self.REPORT_PARTS + (("rf-video",) if video else ()):
            self.assertEqual(ev(REACH_JS + "(%r)" % part), "", label + ": " + part)
        self.assertEqual(ev("!document.getElementById('rf-video-row').hidden"), bool(video), label + ": video tick box only on video sites")
        self.assertEqual(ev("window.__probes"), 1 if video else 0, label + ": player probe once, on video sites only")
        text = ev("document.getElementById('report-preview').textContent")
        self.assertIn("AdBrake problem report: Ad got through", text, label)
        self.assertEqual("Video (" in text, bool(video), label + ": video block")
        if video == "youtube":
            self.assertIn("- Site: www.youtube.com\n", text, label)
            self.assertIn("Video (YouTube): playing (state 1)", text, label)
            self.assertNotIn("abcdefghijk", text, label + ": no video id")
        if video == "twitch":
            self.assertIn("- Site: www.twitch.tv\n", text, label)
            self.assertIn("AdBrake Twitch: active; ads on this tab 3", text, label)
            self.assertNotIn("somechannel", text, label + ": no channel name")
        self.assertEqual(ev("(() => { const p = document.getElementById('report-preview'); return p.scrollHeight <= p.clientHeight; })()"),
                         True, label + ": the preview fits without scrolling")
        if dark:
            self.assertEqual(ev(CONTRAST_JS)["bad"], [], label + ": text below 4.5:1 in dark")
        if not video:
            self.assertIn("- Site: news.example.com\n", text, label)
            self.assertNotIn("/world", text, label)
            ev("document.getElementById('rf-url').click(); document.getElementById('kind-broken').click()")
            time.sleep(0.2)
            text = ev("document.getElementById('report-preview').textContent")
            self.assertIn("- Site: https://news.example.com/world/today?id=12345\n", text, label + ": full address after ticking it")
            self.assertIn("report: Site broken", text, label)
            ev("document.getElementById('rf-counts').click()")
            time.sleep(0.2)
            self.assertNotIn("Blocked on this tab", ev("document.getElementById('report-preview').textContent"), label + ": unticked line gone")
            self.assertEqual(ev(CHECK_JS), [], label + " after changes")
        ev("document.getElementById('report-back').click()")
        time.sleep(0.4)
        w2, h2 = self.resize_to_content(sid)
        self.assertEqual(ev("document.getElementById('report').hidden"), True, label + ": Back closes it")
        self.assertEqual((w2, h2), (w0, h0), label + ": the popup is as before")
        self.assertEqual(ev(CHECK_JS), [], label + " after Back")

    def test_report_view_light_and_dark(self):
        for dark in (False, True):
            with self.subTest(dark=dark, tab="normal"):
                self.check_report("", dark, None)
            with self.subTest(dark=dark, tab="youtube"):
                self.check_report("?youtube=1", dark, "youtube")
            with self.subTest(dark=dark, tab="twitch"):
                self.check_report("?twitch=1", dark, "twitch")

    def check_frame(self, f, label):
        g = f["gutters"]
        self.assertTrue(all(6 <= x <= 8 for x in g), label + ": gutters 6-8 px: %r" % g)
        self.assertLessEqual(max(g) - min(g), 1, label + ": even gutters: %r" % g)
        self.assertTrue(all(12 <= r <= 14 for r in f["radii"]), label + ": panel radius 12-14 px: %r" % f["radii"])
        self.assertLessEqual(max(f["heights"]) - min(f["heights"]), 1, label + ": panels the same height: %r" % f["heights"])

    def test_single_panel_light_and_dark(self):
        # No support panel (no tip link or address configured): one panel, same even gutter.
        for dark in (False, True):
            sid, _, _ = self.open("", dark)
            ev = lambda js: self.cdp.evaluate(sid, js)  # noqa: E731
            ev("document.getElementById('support').hidden = true; document.getElementById('layout').className = 'layout single'")
            self.cdp.send("Emulation.setDeviceMetricsOverride", {"width": 800, "height": 40, "deviceScaleFactor": 1, "mobile": False}, session=sid)
            time.sleep(0.3)
            w, h = ev(SIZE_JS)
            self.cdp.send("Emulation.setDeviceMetricsOverride", {"width": w, "height": h, "deviceScaleFactor": 1, "mobile": False}, session=sid)
            time.sleep(0.3)
            label = "single panel %s (%dx%d)" % ("dark" if dark else "light", w, h)
            self.assertEqual(ev(CHECK_JS), [], label)
            self.check_frame(ev(FRAME_JS), label)
            if dark:
                self.assertEqual(ev(CONTRAST_JS)["bad"], [], label + ": text below 4.5:1 in dark")

    def test_normal_tab_light_and_dark(self):
        for dark in (False, True):
            self.check_state("", dark, twitch=False)

    def test_twitch_tab_light_and_dark(self):
        # 2.0.3: the crypto section was pushed below the popup's bottom edge on Twitch tabs.
        for dark in (False, True):
            self.check_state("?twitch=1", dark, twitch=True)

    def test_support_note_shown(self):
        self.check_state("?highlight=1", False, twitch=False)


if __name__ == "__main__":
    if not os.path.exists(lt.CHROME):
        print("SKIPPED: Google Chrome not found at " + lt.CHROME)
    result = unittest.TextTestRunner(verbosity=1).run(unittest.defaultTestLoader.loadTestsFromModule(sys.modules[__name__]))
    if result.wasSuccessful():
        print("RESULT OK %d passed" % (result.testsRun - len(result.skipped)))
        sys.exit(0)
    print("RESULT FAILED")
    sys.exit(1)
