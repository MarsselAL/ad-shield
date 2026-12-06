#!/usr/bin/env python3
"""Element picker security in a real browser: loads this copy of AdBrake into headless Google
Chrome (Extensions.loadUnpacked), serves a page on 127.0.0.1, injects the picker the way the popup
does, and checks (src/shared/pickerguard.js, cf. uBO 1.77.0's picker fix):

  - a click and an Enter dispatched by the page itself (untrusted events) pick and save nothing;
  - with a page overlay over the panel (pointer-events:none, the clickjacking set-up), a real
    click and Enter save nothing (Intersection Observer v2 reports the panel as not visible);
  - once the overlay is gone, Enter saves "127.0.0.1": ["#pick-me"] and the picker closes;
  - zap mode: a real click removes the element, it stays removed after Esc, nothing is stored;
  - the save needs the popup's one-time token (src/shared/pickertoken.js): a save message sent
    from AdBrake's isolated world without it, with a wrong one, or with a used one stores nothing,
    while the normal flow (token in storage.session bound to the documentId) saves.

Run with:  python3 -I tests/test_picker_live.py   (prints "RESULT OK <n> passed"; without
Google Chrome it says SKIPPED and passes 0 tests).
"""
import json
import os
import sys
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "tools"))
import live_test as lt  # noqa: E402

PAGE = ('<!doctype html><title>p</title><link rel="icon" href="data:,">'
        '<div class="wrap"><div id="pick-me" class="promo-box" style="width:200px;height:80px">ad</div></div>'
        '<div id="other" class="other-box" style="width:200px;height:80px">other</div><p data-t="keep">keep</p>')

# Mirrors src/popup/popup.js startPicker: pick mode gets a one-time token, set in the picker's
# isolated world with the mode and stored in chrome.storage.session bound to the documentId.
INJECT = """(async (mode) => {
  const PT = self.__TAS__.pickerToken;
  const tabs = await chrome.tabs.query({ url: %s });
  const tabId = tabs[0].id;
  const target = { tabId, frameIds: [0] };
  const pick = mode !== 'zap';
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const now = Date.now();
  const first = pick ? PT.create(bytes, null, now) : null;
  const res = await chrome.scripting.executeScript({ target, func: (m, t) => {
    globalThis.__as_picker_mode__ = m;
    if (t) globalThis.__as_picker_token__ = t;
  }, args: [pick ? 'pick' : 'zap', first ? first.token : null] });
  if (pick) await chrome.storage.session.set({ [PT.key(tabId)]: PT.create(bytes, res[0].documentId, now) });
  await chrome.scripting.executeScript({ target, files: ['src/shared/selector.js', 'src/shared/pickerguard.js', 'src/content/picker.js'] });
  return tabId;
})"""

# A save message sent by AdBrake code in the page's isolated world (as a compromised or confused
# content script would), with the given token or none. Resolves the background's answer.
FORGE = """(async (token) => {
  const tabs = await chrome.tabs.query({ url: %s });
  const r = await chrome.scripting.executeScript({ target: { tabId: tabs[0].id, frameIds: [0] }, func: async (t) => {
    const msg = { type: 'as-picker-save', selector: '#other' };
    if (t) msg.token = t;
    return await chrome.runtime.sendMessage(msg);
  }, args: [token] });
  return r[0].result;
})"""

TOKEN = """(async () => {
  const tabs = await chrome.tabs.query({ url: %s });
  const k = self.__TAS__.pickerToken.key(tabs[0].id);
  return (await chrome.storage.session.get(k))[k] || null;
})()"""

REFUSED = {"ok": False, "error": "Open the picker from the AdBrake button to save."}


@unittest.skipUnless(os.path.exists(lt.CHROME), "Google Chrome not found at " + lt.CHROME)
class PickerLive(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.url, cls.stop = lt.serve_local_page(PAGE)
        cls.cdp = lt.PipeCDP(["--window-size=1200,800"], headless=True)
        ext = lt.load_extension(cls.cdp, ROOT)
        sw = lt.find_sw_target(cls.cdp, ext)
        cls.sw = lt.attach(cls.cdp, sw["targetId"])

    @classmethod
    def tearDownClass(cls):
        cls.cdp.close()
        cls.stop()

    def setUp(self):
        self.cdp.evaluate(self.sw, "chrome.storage.local.set({ userFilters: {} }).then(() => chrome.storage.session.clear()).then(() => true)")
        tid, self.sid = lt.open_page(self.cdp, self.url)
        self.addCleanup(lambda: self.cdp.send("Target.closeTarget", {"targetId": tid}))
        time.sleep(1.5)

    def ev(self, js):
        return self.cdp.evaluate(self.sid, js)

    def inject(self, mode):
        self.cdp.evaluate(self.sw, (INJECT % json.dumps(self.url)) + "(%s)" % json.dumps(mode))
        time.sleep(0.7)

    def forge(self, token):
        return self.cdp.evaluate(self.sw, (FORGE % json.dumps(self.url)) + "(%s)" % json.dumps(token))

    def token(self):
        return self.cdp.evaluate(self.sw, TOKEN % json.dumps(self.url))

    def stored(self):
        return self.cdp.evaluate(self.sw, "chrome.storage.local.get('userFilters').then(r => r.userFilters || {})")

    def click(self, el_id):
        p = self.ev("(() => { const r = document.getElementById(%r).getBoundingClientRect();"
                    " return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()" % el_id)
        for typ in ("mouseMoved", "mousePressed", "mouseReleased"):
            self.cdp.send("Input.dispatchMouseEvent", {"type": typ, "x": p["x"], "y": p["y"], "button": "left",
                                                       "clickCount": 0 if typ == "mouseMoved" else 1}, session=self.sid)

    def key(self, name, code):
        for typ in ("keyDown", "keyUp"):
            self.cdp.send("Input.dispatchKeyEvent", {"type": typ, "key": name, "code": name, "windowsVirtualKeyCode": code,
                                                     "nativeVirtualKeyCode": code}, session=self.sid)

    def test_untrusted_then_covered_then_saved(self):
        self.inject("pick")
        self.ev("document.getElementById('pick-me').dispatchEvent(new MouseEvent('click', { bubbles: true }));"
                "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); true")
        time.sleep(1.0)
        self.assertEqual(self.stored(), {}, "page-dispatched click + Enter must not save")
        self.assertEqual(self.ev("document.getElementById('pick-me').style.display"), "", "nor preview-hide anything")
        self.ev("(() => { const d = document.createElement('div'); d.id = 'ov';"
                " d.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;background:rgba(255,255,255,.01)';"
                " document.documentElement.appendChild(d); return true; })()")
        time.sleep(0.5)
        self.click("pick-me")
        time.sleep(0.8)
        self.key("Enter", 13)
        time.sleep(1.2)
        self.assertEqual(self.stored(), {}, "panel covered by a page overlay: Enter must not save")
        self.ev("document.getElementById('ov').remove(); true")
        time.sleep(0.8)
        self.key("Enter", 13)
        time.sleep(1.5)
        self.assertEqual(self.stored(), {"127.0.0.1": ["#pick-me"]})
        self.assertTrue(self.ev("!document.querySelector('as-picker')"), "picker closed after saving")

    def test_save_needs_the_popup_token(self):
        self.assertEqual(self.forge(None), REFUSED, "picker never opened: no token")
        self.assertEqual(self.stored(), {})
        self.inject("pick")
        tok = self.token()
        self.assertIsNotNone(tok, "token stored in storage.session")
        self.assertRegex(tok["token"], r"^[0-9a-f]{32}$")
        self.assertIsInstance(tok.get("documentId"), str, "bound to the frame's documentId")
        self.assertEqual(self.forge(None), REFUSED, "picker open, message without the token")
        wrong = ("0" if tok["token"][0] != "0" else "1") + tok["token"][1:]
        self.assertEqual(self.forge(wrong), REFUSED, "wrong token")
        self.assertEqual(self.stored(), {}, "nothing stored by forged saves")
        self.assertTrue(self.ev("!!document.querySelector('as-picker')"), "picker still open")
        self.assertEqual(self.ev("typeof window.__as_picker_token__"), "undefined", "the page never sees the token")
        self.click("pick-me")
        time.sleep(0.8)
        self.key("Enter", 13)
        time.sleep(1.5)
        self.assertEqual(self.stored(), {"127.0.0.1": ["#pick-me"]}, "the real picker still saves")
        self.assertIsNone(self.token(), "token used up")
        self.assertEqual(self.forge(tok["token"]), REFUSED, "a used token saves nothing")
        self.assertEqual(self.stored(), {"127.0.0.1": ["#pick-me"]})

    def test_zap_mode(self):
        self.inject("zap")
        self.click("other")
        time.sleep(0.5)
        self.assertEqual(self.ev("getComputedStyle(document.getElementById('other')).display"), "none")
        self.key("Escape", 27)
        time.sleep(0.4)
        self.assertTrue(self.ev("!document.querySelector('as-picker')"), "Esc ends zap mode")
        self.assertEqual(self.ev("getComputedStyle(document.getElementById('other')).display"), "none", "stays removed until reload")
        self.assertEqual(self.ev("getComputedStyle(document.getElementById('pick-me')).display"), "block")
        self.assertEqual(self.stored(), {}, "zap saves nothing")
        self.assertIsNone(self.token(), "zap mode gets no token")


if __name__ == "__main__":
    if not os.path.exists(lt.CHROME):
        print("SKIPPED: Google Chrome not found at " + lt.CHROME)
    result = unittest.TextTestRunner(verbosity=1).run(unittest.defaultTestLoader.loadTestsFromModule(sys.modules[__name__]))
    if result.wasSuccessful():
        print("RESULT OK %d passed" % (result.testsRun - len(result.skipped)))
        sys.exit(0)
    print("RESULT FAILED")
    sys.exit(1)
