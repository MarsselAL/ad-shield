/*
 * Element picker ("Hide an element on this page" in the popup) and zapper ("Zap elements": click
 * to remove elements until the page is reloaded, nothing saved). Injected on demand only, with
 * src/shared/selector.js and src/shared/pickerguard.js before it: chrome.scripting.executeScript,
 * ISOLATED world, top frame. Nothing of it runs on pages where the user did not click the button.
 * The popup sets globalThis.__as_picker_mode__ = 'zap' (same isolated world, a func injected just
 * before) for the zapper; the page cannot read or set it. In pick mode the same func sets
 * globalThis.__as_picker_token__, a one-time secret (src/shared/pickertoken.js) that the popup
 * also stored in chrome.storage.session for this tab and document; picker.js reads both once,
 * deletes them, and sends the token with the save. The background saves nothing without it.
 *
 * UI: one <as-picker> element on <html>, fixed, full-viewport, max z-index, pointer-events none,
 * styled inline with !important (page CSS cannot hide or restyle it), with a CLOSED shadow root
 * holding the highlight box and the panel. All styles are set through CSSOM (element.style),
 * which a page's Content-Security-Policy does not block, unlike <style> elements.
 *  - Moving the mouse outlines the element under it; a click picks it (the click never reaches
 *    the page). Clicks on our panel are let through to the panel.
 *  - The panel shows the generated selector (editable), "Wider" / "Narrower" (parent / back
 *    towards the picked element), and a live preview: every match is hidden with an inline
 *    style while the picker is open, and the count is shown.
 *  - "Hide" (or Enter) sends {type: 'as-picker-save', selector, token} to the background, which stores
 *    it in "My filters" for this site and inserts the CSS into the tab. "Cancel" / Esc quits and
 *    restores everything the preview hid.
 * Running it again while it is open restarts it.
 *
 * Security (src/shared/pickerguard.js; cf. uBO 1.77.0's picker XSS / clickjacking fix):
 *  - only trusted events (real user input) pick, move the highlight, zap or save; a page that
 *    dispatches a synthetic click or Enter keydown gets nothing;
 *  - "Hide" and Enter work only while an IntersectionObserver with trackVisibility says the panel
 *    is fully visible and unaltered (nothing over it, no opacity / filter / transform), and once
 *    the panel has been unchanged for pickerGuard.SETTLE_MS;
 *  - the selector goes to the background via chrome.runtime.sendMessage only (never postMessage),
 *    where it gets src/shared/userfilters.js's strict check; the site comes from the sender
 *    frame's own URL; the save needs the popup's one-time token (src/shared/pickertoken.js), so
 *    no other content script can file a selector without the user opening the picker;
 *  - all text is set with textContent; nothing from the page is ever parsed as HTML.
 */
(function (root) {
  'use strict';
  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return;
  var doc = root.document;
  var Sel = root.__TAS__ && root.__TAS__.selector;
  var G = root.__TAS__ && root.__TAS__.pickerGuard;
  if (!doc || !doc.documentElement || !Sel || !G) return;
  if (root.__as_picker__) root.__as_picker__.quit();
  var zap = root.__as_picker_mode__ === 'zap';
  try { delete root.__as_picker_mode__; } catch (e) { root.__as_picker_mode__ = undefined; }
  // One-time save secret from the popup (src/shared/pickertoken.js); read once, then gone.
  var token = typeof root.__as_picker_token__ === 'string' ? root.__as_picker_token__ : '';
  try { delete root.__as_picker_token__; } catch (e) { root.__as_picker_token__ = undefined; }

  var Z = '2147483647';
  var host = doc.createElement('as-picker');
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;display:block!important;' +
    'z-index:' + Z + '!important;pointer-events:none!important;visibility:visible!important;opacity:1!important;';
  var shadow = host.attachShadow({ mode: 'closed' });

  function el(tag, css, text) {
    var e = doc.createElement(tag);
    if (css) e.style.cssText = css;
    if (text) e.textContent = text;
    return e;
  }

  var FONT = 'font:13px/1.4 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif;';
  var box = el('div', 'position:fixed;display:none;pointer-events:none;box-sizing:border-box;' +
    'border:2px solid #e5242b;background:rgba(229,36,43,.14);border-radius:4px;');
  var panel = el('div', 'position:fixed;right:16px;bottom:16px;width:360px;max-width:calc(100vw - 32px);' +
    'box-sizing:border-box;padding:14px;border-radius:16px;background:rgba(255,255,255,.97);color:#1c1c1e;' +
    // No backdrop-filter: Intersection Observer v2 counts it as an effect and would report the
    // panel as never visible (the clickjacking guard), so the glass look is an opaque white.
    'pointer-events:auto;' +
    'box-shadow:0 1px 2px rgba(0,0,0,.06),0 12px 36px rgba(0,0,0,.22);border:1px solid rgba(255,255,255,.6);' + FONT);
  var title = el('div', 'font-weight:600;margin:0 0 4px;', zap ? 'AdBrake: zap elements' : 'AdBrake: hide an element');
  var hint = el('div', 'color:#636366;margin:0 0 8px;', zap
    ? 'Click elements to remove them until you reload the page. Nothing is saved. Esc or Done ends.'
    : 'Point at the element and click it. Esc cancels.');
  var input = el('input', 'display:block;width:100%;box-sizing:border-box;margin:0 0 6px;padding:5px 6px;' +
    'border:1px solid rgba(60,60,67,.24);border-radius:10px;background:rgba(255,255,255,.9);color:#1c1c1e;' +
    'font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;');
  input.type = 'text';
  input.spellcheck = false;
  input.placeholder = 'CSS selector';
  input.setAttribute('aria-label', 'CSS selector of the elements to hide');
  var info = el('div', 'color:#636366;margin:0 0 8px;min-height:1.4em;', '');
  var row = el('div', 'display:flex;flex-wrap:wrap;gap:6px;');
  function button(label, primary) {
    var b = el('button', 'all:initial;cursor:pointer;padding:6px 12px;border-radius:10px;font-weight:500;' + FONT +
      (primary ? 'background:#e5242b;color:#fff;border:1px solid #e5242b;font-weight:600;'
        : 'background:rgba(255,255,255,.9);color:#1c1c1e;border:1px solid rgba(60,60,67,.18);'), label);
    b.type = 'button';
    row.appendChild(b);
    return b;
  }
  var wider = button('Wider');
  var narrower = button('Narrower');
  var move = button('Move panel');
  var hide = button('Hide', true);
  var undo = button('Undo');
  var cancel = button(zap ? 'Done' : 'Cancel');
  wider.hidden = narrower.hidden = hide.hidden = zap;
  undo.hidden = !zap;
  if (zap) { wider.style.display = narrower.style.display = hide.style.display = 'none'; }
  else undo.style.display = 'none';
  panel.appendChild(title);
  panel.appendChild(hint);
  if (!zap) panel.appendChild(input);
  panel.appendChild(info);
  panel.appendChild(row);
  shadow.appendChild(box);
  shadow.appendChild(panel);

  var chain = [];      // picked element, then its ancestors up to (not including) <body>
  var level = 0;
  var selector = '';
  var hidden = [];     // preview: [{ el, value, priority }]
  var hoverEl = null;
  var frame = 0;
  var busy = false;
  var zapped = [];     // zap mode: [{ el, value, priority }], newest last
  // Clickjacking guard state (src/shared/pickerguard.js).
  var hasIOv2 = typeof root.IntersectionObserverEntry === 'function' &&
    'isVisible' in root.IntersectionObserverEntry.prototype;
  var visible = hasIOv2 ? false : null;
  var visibleSince = null;
  var changedAt = Date.now();
  var observer = null;
  var previewOk = false; // the selector is valid and matches something

  function setDisabled(b, off) {
    b.disabled = off;
    b.style.opacity = off ? '0.45' : '1';
    b.style.cursor = off ? 'default' : 'pointer';
  }

  function drawBox(target) {
    if (!target || target === host || !target.getBoundingClientRect) { box.style.display = 'none'; return; }
    var r = target.getBoundingClientRect();
    if (!r.width && !r.height) { box.style.display = 'none'; return; }
    box.style.display = 'block';
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = r.width + 'px';
    box.style.height = r.height + 'px';
  }

  function restorePreview() {
    hidden.forEach(function (h) {
      try { h.el.style.setProperty('display', h.value, h.priority); if (!h.value) h.el.style.removeProperty('display'); } catch (e) { /* gone */ }
    });
    hidden = [];
  }

  /** Validate the selector, hide its matches (preview), update the count and the buttons. */
  function preview(sel) {
    restorePreview();
    changedAt = Date.now();
    selector = (sel || '').trim();
    var list = null, err = '';
    if (selector) {
      try { list = doc.querySelectorAll(selector); } catch (e) { err = 'Not a valid CSS selector.'; }
    }
    if (list) {
      var arr = Array.prototype.slice.call(list);
      if (arr.indexOf(doc.body) !== -1 || arr.indexOf(doc.documentElement) !== -1 || host.matches(selector)) {
        err = 'This would hide the whole page.';
        list = null;
      }
    }
    if (list) {
      Array.prototype.forEach.call(list, function (m) {
        hidden.push({ el: m, value: m.style.getPropertyValue('display'), priority: m.style.getPropertyPriority('display') });
        m.style.setProperty('display', 'none', 'important');
      });
    }
    var n = list ? list.length : 0;
    info.style.color = err ? '#b91c1c' : '#636366';
    info.textContent = err || (!selector ? 'Nothing picked yet.' : n === 0 ? 'Matches nothing on this page.'
      : 'Hides ' + n + (n === 1 ? ' element' : ' elements') + ' (preview).');
    previewOk = !err && n > 0;
    if (previewOk && visible === false && !busy) { info.style.color = '#b91c1c'; info.textContent = G.message('covered'); }
    setDisabled(hide, busy || !previewOk || visible === false);
    setDisabled(wider, busy || !chain.length || level >= chain.length - 1);
    setDisabled(narrower, busy || level <= 0);
  }

  function generate() {
    var target = chain[level];
    restorePreview(); // the selector must be built on the unmodified page
    input.value = (target && Sel.forElement(target, doc)) || '';
    preview(input.value);
  }

  function pick(target) {
    if (!target || target.nodeType !== 1 || target === host || target === doc.body || target === doc.documentElement) return;
    restorePreview();
    chain = [];
    for (var n = target; n && n !== doc.body && n !== doc.documentElement; n = n.parentElement) chain.push(n);
    level = 0;
    hint.textContent = 'Use Wider / Narrower or edit the selector, then Hide. Esc cancels.';
    generate();
  }

  function save(e) {
    if (busy || zap || !selector) return;
    var why = G.blockReason({ trusted: G.trusted(e), visible: visible, visibleSince: visibleSince, changedAt: changedAt, now: Date.now() });
    if (why) {
      if (G.message(why)) { info.style.color = '#b91c1c'; info.textContent = G.message(why); }
      return;
    }
    if (hide.disabled) return;
    busy = true;
    preview(selector);
    info.style.color = '#636366';
    info.textContent = 'Saving…';
    var sent;
    try {
      sent = chrome.runtime.sendMessage({ type: 'as-picker-save', selector: selector, token: token });
    } catch (e) {
      sent = Promise.reject(e);
    }
    Promise.resolve(sent).then(function (r) {
      if (r && r.ok) {
        info.textContent = 'Saved. Hidden on this site from now on (Settings > My filters).';
        setTimeout(quit, 1200);
        return;
      }
      throw new Error(r && r.error ? r.error : 'Could not save.');
    }).catch(function (e) {
      busy = false;
      preview(selector);
      info.style.color = '#b91c1c';
      info.textContent = (e && e.message) || 'Could not save (reload the page and try again).';
    });
  }

  // ---------------------------------------------------------------- events
  function ours(e) { return e.target === host; }

  function onMove(e) {
    if (!G.trusted(e)) return;
    if (ours(e)) { hoverEl = null; box.style.display = 'none'; return; }
    hoverEl = e.target;
    if (!frame) {
      frame = root.requestAnimationFrame(function () { frame = 0; drawBox(hoverEl); });
    }
  }

  function swallow(e) {
    if (ours(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type !== 'click' || busy || !G.trusted(e)) return;
    if (zap) zapOne(e.target); else pick(e.target);
  }

  /** Zap mode: hide the clicked element at once (inline style, until reload); Undo restores. */
  function zapOne(target) {
    if (!target || target.nodeType !== 1 || target === host || target === doc.body || target === doc.documentElement) return;
    zapped.push({ el: target, value: target.style.getPropertyValue('display'), priority: target.style.getPropertyPriority('display') });
    target.style.setProperty('display', 'none', 'important');
    box.style.display = 'none';
    zapInfo();
  }

  function unzap() {
    var z = zapped.pop();
    if (z) {
      try { z.el.style.setProperty('display', z.value, z.priority); if (!z.value) z.el.style.removeProperty('display'); } catch (e) { /* gone */ }
    }
    zapInfo();
  }

  function zapInfo() {
    var n = zapped.length;
    info.style.color = '#636366';
    info.textContent = n ? n + (n === 1 ? ' element' : ' elements') + ' removed until you reload.' : 'Nothing removed yet.';
    setDisabled(undo, !n);
  }

  function onKey(e) {
    if (!G.trusted(e)) {
      // Synthetic keys from the page: never act on them, and keep them from our input.
      if (ours(e)) e.stopImmediatePropagation();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === 'keydown') quit();
      return;
    }
    if (e.key === 'Enter' && e.type === 'keydown' && !zap) {
      e.preventDefault();
      e.stopImmediatePropagation();
      save(e);
      return;
    }
    // Typing in our selector field must not trigger the page's keyboard shortcuts.
    if (ours(e)) e.stopImmediatePropagation();
  }

  function onScroll() { if (hoverEl) drawBox(hoverEl); }

  var MOUSE = ['mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'pointerdown', 'pointerup', 'contextmenu'];
  var KEYS = ['keydown', 'keyup', 'keypress'];

  function listen(on) {
    var f = on ? 'addEventListener' : 'removeEventListener';
    root[f]('mousemove', onMove, true);
    MOUSE.forEach(function (t) { root[f](t, swallow, true); });
    KEYS.forEach(function (t) { root[f](t, onKey, true); });
    root[f]('scroll', onScroll, true);
    root[f]('resize', onScroll, true);
  }

  function quit() {
    listen(false);
    if (observer) { try { observer.disconnect(); } catch (e) { /* ignore */ } observer = null; }
    restorePreview(); // zapped elements stay hidden until the page is reloaded
    if (host.parentNode) host.parentNode.removeChild(host);
    if (root.__as_picker__ === api) delete root.__as_picker__;
  }

  function onTrusted(fn) { return function (e) { if (G.trusted(e)) fn(e); }; }
  wider.addEventListener('click', onTrusted(function () { if (level < chain.length - 1) { level++; generate(); } }));
  narrower.addEventListener('click', onTrusted(function () { if (level > 0) { level--; generate(); } }));
  hide.addEventListener('click', save);
  undo.addEventListener('click', onTrusted(unzap));
  cancel.addEventListener('click', onTrusted(quit));
  move.addEventListener('click', onTrusted(function () {
    var right = panel.style.right !== 'auto';
    panel.style.right = right ? 'auto' : '16px';
    panel.style.left = right ? '16px' : 'auto';
    changedAt = Date.now();
  }));
  input.addEventListener('input', function (e) { if (!busy && G.trusted(e)) preview(input.value); });

  // Intersection Observer v2: is the panel fully visible, uncovered and unaltered right now?
  if (hasIOv2) {
    try {
      observer = new root.IntersectionObserver(function (entries) {
        var v = G.visibleFrom(entries[entries.length - 1]);
        if (v === true && visible !== true) visibleSince = Date.now();
        visible = v;
        if (!zap && !busy) preview(selector); // re-evaluates the Hide button and the message
      }, { threshold: [1], trackVisibility: true, delay: G.IO_DELAY_MS });
      observer.observe(panel);
    } catch (e) {
      observer = null;
      visible = null; // no v2 after all: the other guards still apply
    }
  }

  var api = { quit: quit };
  root.__as_picker__ = api;
  doc.documentElement.appendChild(host);
  listen(true);
  if (zap) zapInfo(); else preview('');
})(typeof globalThis !== 'undefined' ? globalThis : this);
