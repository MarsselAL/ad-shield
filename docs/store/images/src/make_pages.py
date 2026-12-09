#!/usr/bin/env python3
"""Writes the composition pages (<name>-<w>x<h>.html) that tools/store_shots.py renders.
Every picture inside is a real capture in ../raw/ (tools/store_shots.py):
  <page>-before.png  a demo page (src/demo/) in Chrome WITHOUT the extension
  <page>-after.png   the same page in Chrome with AdBrake 2.0.7 loaded, as AdBrake left it
  popup-<page>.png   AdBrake's popup for that page, with its real counts (raw/counts.json)
  scam-after.png     the warning page AdBrake opened instead of a listed phishing host
  options-*.png      the settings page; options-autoreject.png is its auto-reject row, switched on
The pages here only add headlines, labels and frames around those captures.

No third-party brand names in any headline, caption or bullet (the first store submission was
rejected for keyword spam: docs/store/review-risks.md)."""
import json
import os
HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(os.path.dirname(HERE), "raw")
HEAD = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head>'
VERSION = "2.0.7"
POPUP_W = 630  # CSS width of the popup capture (src/popup/popup.css)
PAGE_W = 760   # CSS width of the settings page capture
DEMO_W, DEMO_H = 1000, 760  # CSS size of the demo page captures (tools/store_shots.py)


def load(name, default):
    try:
        with open(os.path.join(RAW, name)) as fh:
            return json.load(fh)
    except OSError:
        return default


def span(b, first, last, pad=0):
    """CSS y range from the top of section `first` to the bottom of section `last`."""
    return b[first]["y"] - pad, b[last]["y"] + b[last]["height"] + pad


def crop(img, y0, y1, s, x0=20, x1=740, page_w=PAGE_W, bar=None, extra=""):
    """A window onto a capture: CSS box (x0, y0)-(x1, y1) at scale s, with an optional title bar."""
    w, h = (x1 - x0) * s, (y1 - y0) * s
    b = '<div class="bar"><i></i><i></i><i></i><span>%s</span></div>' % bar if bar else ""
    return ('<div class="card" style="width:%dpx;%s">%s<div class="crop" style="width:%dpx;height:%dpx">'
            '<img src="../raw/%s" style="width:%dpx;left:%dpx;top:%dpx"></div></div>'
            % (w, extra, b, w, h, img, page_w * s, -x0 * s, -y0 * s))


def popup(img, width, extra=""):
    """The whole popup capture (both panels) at the given width."""
    return ('<div class="card popup" style="width:%dpx;%s"><img src="../raw/%s" style="width:100%%;display:block">'
            '</div>' % (width, extra, img))


def counter(page, s=0.84):
    """The popup's "This page" counts and site card, cropped from the real popup capture of `page`."""
    c = COUNTS.get(page) or {}
    st, si = c.get("stats"), c.get("site")
    y0, y1 = (st["y"] - 10, si["y"] + si["height"] + 10) if st and si else (206, 397)
    return crop("popup-%s.png" % page, y0, y1, s, x0=10, x1=338, page_w=POPUP_W, extra="border-radius:20px;")


def frame(img, label, host, w, after):
    """A browser-like frame around a demo page capture, with a Without/With label."""
    h = w * DEMO_H / DEMO_W
    return ('<div class="card ba"><div class="bar"><i></i><i></i><i></i><span class="host">%s</span>'
            '<b class="tag%s">%s</b></div><div class="crop" style="width:%dpx;height:%dpx">'
            '<img src="../raw/%s" style="width:%dpx;left:0;top:0"></div></div>'
            % (host, " on" if after else "", label, w, h, img, w))


def brand():
    return '<div class="brand"><img src="icon128.png">AdBrake</div>'


def page(name, body, cls=""):
    with open(os.path.join(HERE, name), "w") as fh:
        fh.write(HEAD + '<body class="%s">%s</body></html>' % (cls, body))


def before_after(name, h1, sub, demo, host, corner, below="", note_extra="", w=560, host_after=None):
    """Headline at the top left, `corner` (the real popup counts) at the top right, then the same
    demo page without and with AdBrake side by side."""
    body = ('<div class="ba-head"><div>%s<h1>%s</h1><p class="sub">%s</p></div><div class="corner">%s</div></div>'
            '<div class="ba-row">%s%s</div>%s'
            '<div class="note">Demo page. Real capture of AdBrake %s; left: the same page in Chrome without it.%s</div>'
            % (brand(), h1, sub, corner,
               frame("%s-before.png" % demo, "Without AdBrake", host, w, False),
               frame("%s-after.png" % demo, "With AdBrake", host_after or host, w, True), below, VERSION, note_extra))
    page(name, body, cls="ba-page")


def n(page, key):
    return (COUNTS.get(page) or {}).get(key, "?")


COUNTS = load("counts.json", {})
L = load("options-store-light.json", {})

# 1. Ads: the article page.
before_after("shot-1-ads-1280x800.html", "Ads gone. Page intact.",
             "Banners, sidebar and sticky ads are removed, and the article moves up to fill the space.",
             "article", "news.example.com",
             counter("article") + '<p class="cap">AdBrake\u2019s popup on this page</p>')

# 2. Video page: overlay and banner ads.
before_after("shot-2-video-1280x800.html", "Watch without the clutter",
             "Ad overlays and banners around the player are removed. The video stays.",
             "video", "video.example.net",
             counter("video") + '<p class="cap">AdBrake\u2019s popup on this page</p>')

# 3. Cookie dialog rejected by auto-reject (a settings switch, off by default).
before_after("shot-3-cookies-1280x800.html", "Cookie pop-ups: rejected for you",
             "With auto-reject on, AdBrake clicks “Reject all” on known consent pop-ups.",
             "cookies", "recipes.example.org",
             counter("cookies") + '<p class="cap">AdBrake’s popup on this page</p>', w=520,
             below='<div class="switch-row"><img src="../raw/options-autoreject.png"><span>Auto-reject is a settings switch, '
                   'off by default and on for this capture. The page itself records the choice: '
                   '\u201cCookie choice: %s\u201d.</span></div>' % COUNTS.get("cookies_page_choice", "?"))

# 4. Scam shield: a host on the built-in phishing list.
before_after("shot-4-scam-1280x800.html", "Warns before known scam sites",
             "A page on the built-in list of phishing sites is stopped. The check runs on your device.",
             "scam", "account-security-verify.com",
             '<ul class="pts">' + "".join("<li>%s</li>" % p for p in [
                 "Over 500,000 known phishing sites", "Lookalike addresses flagged", "Nothing is sent anywhere"]) + "</ul>",
             note_extra=" List credits cut from the warning text.", host_after="AdBrake warning page")

# 5. Popup (with Report) in front of the settings switches.
y0, y1 = span(L, "General", "All sites", 6) if L else (0, 600)
s5 = min(0.72, 560.0 / (y1 - y0))
page("shot-5-popup-1280x800.html", '<div class="wrap hero">'
     '<div class="text narrow">' + brand() + '<h1>Simple popup. Every feature a switch.</h1>'
     '<p class="sub">See what was blocked on each page. Settings stay on your device.</p><ul class="pts">' +
     "".join("<li>%s</li>" % p for p in ["Report a missed ad or a broken site", "Turn blocking off for one site",
                                         "Hide any element with one click", "No account, no sign-in"]) +
     '</ul></div><div class="stage"><div class="stack" style="width:760px;height:640px">'
     '<div style="position:absolute;right:0;top:0">' + crop("options-store-light.png", y0, y1, s5, bar="AdBrake settings") +
     '</div><div style="position:absolute;left:0;bottom:0">' + popup("popup-light.png", 520) + '</div>'
     '</div></div></div><div class="note">Real capture of AdBrake %s</div>' % VERSION)

# 440x280 small promo tile
page("promo-small-440x280.html", '<div style="position:absolute;inset:0;background:linear-gradient(150deg,#e5222e,#a5121c);'
     'display:flex;flex-direction:column;justify-content:center;padding:0 34px;color:#fff">'
     '<div style="display:flex;align-items:center;gap:16px"><div style="width:84px;height:84px;border-radius:22px;background:#fff;display:flex;align-items:center;justify-content:center;'
     'box-shadow:0 8px 20px rgba(0,0,0,.22)"><img src="icon128.png" style="width:64px;height:64px"></div><div style="font-size:44px;font-weight:800;'
     'letter-spacing:-.02em">AdBrake</div></div><div style="margin-top:18px;font-size:20px;line-height:1.35;'
     'color:#ffe3e5;font-weight:500">Blocks ads, trackers<br>and cookie banners.<br><span style=\'color:#fff;font-weight:700\'>Free. Open source. No telemetry.</span></div></div>')

# 1400x560 marquee: the article page without and with AdBrake, overlapping.
mw = 470
page("promo-marquee-1400x560.html", '<div style="position:absolute;inset:0;background:radial-gradient(900px 500px at 80% 30%,#ff6874 0%,rgba(255,104,116,0) 65%),'
     'linear-gradient(150deg,#e5222e,#8f0f19);color:#fff"></div><div class="wrap" style="padding:0 60px;gap:40px">'
     '<div style="flex:0 0 520px;color:#fff"><div style="display:flex;align-items:center;gap:18px"><div style="width:96px;height:96px;border-radius:26px;background:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 10px 24px rgba(0,0,0,.22)"><img src="icon128.png" style="width:74px;height:74px"></div>'
     '<div style="font-size:56px;font-weight:800;letter-spacing:-.02em">AdBrake</div></div>'
     '<div style="margin-top:26px;font-size:34px;font-weight:700;line-height:1.2">Blocks ads, trackers and cookie banners on every site.</div>'
     '<div style="margin-top:16px;font-size:22px;color:#ffe3e5">Free. Open source. No telemetry.</div></div>'
     '<div class="stage"><div class="stack" style="width:740px;height:470px">'
     '<div style="position:absolute;left:0;top:0;opacity:.96">' + frame("article-before.png", "Without AdBrake", "news.example.com", mw, False) + '</div>'
     '<div style="position:absolute;right:0;bottom:0">' + frame("article-after.png", "With AdBrake", "news.example.com", mw, True) + '</div>'
     '</div></div></div><div class="note" style="color:#ffd4d7;bottom:16px;right:28px">Demo page. Real capture of AdBrake %s</div>' % VERSION)
