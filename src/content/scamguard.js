/*
 * Scam shield, in-page warnings: the ISOLATED-world half of the ClickFix guard
 * (src/content/clickfix-main.js) and of the wallet warnings (src/content/wallet-main.js).
 * Registered by src/background/scamshield.js (id ss-guard, every http(s) frame, document_start)
 * while at least one of them is on, after the decision file of each feature that is on
 * (src/shared/clickfix.js, src/shared/walletcheck.js): a feature whose file is not loaded is not
 * paired, so nothing listens for it.
 *
 * - Pairs with each MAIN-world script through its 'adbrake-<tag>-hello' event (tags cf, wg; see
 *   the header of clickfix-main.js) and then listens to 'adbrake-<key>' only. The decisions run
 *   here, where the page cannot change the built-in functions we call. A wallet request is
 *   answered synchronously by cancelling its event when a warning is shown, and later with an
 *   'adbrake-r-<key>' event { id, ok }.
 * - Remembers the target and time of the last trusted pointerdown / mousedown / click / keydown
 *   (capture listeners on the window, added before any page script) and the visitor's selection
 *   at each 'copy' event, so clickFix.decide can tell a copy button the visitor pressed, or their
 *   own Ctrl+C, from a write the page made on its own.
 * - Draws the warning: a <div> host on <html> with a closed shadow root, put in the top layer
 *   (popover="manual", so a page dialog or full-screen element does not cover it), inline
 *   !important styles; put back if the page removes, restyles or hides it (at most 20 times).
 *   Clicks on it never reach the page: a window capture listener (ours runs first) stops every
 *   pointer, mouse and key event aimed at the host and handles trusted clicks itself (the button
 *   under the pointer, or the focused one for Enter / Space), so the page can neither see nor
 *   fake a press.
 *
 * ClickFix warning: "This page put a command into your clipboard. Do not paste it into Run,
 * Terminal or PowerShell", the command, and two buttons: "Clear clipboard" (recommended; writes
 * an empty text with navigator.clipboard, or a 'copy' event if that is refused) and "Dismiss".
 * Nothing is blocked. The same text is not warned about again for 30 s after "Dismiss".
 *
 * Wallet warning (src/shared/walletcheck.js decides): what the request allows in plain words,
 * the site, and "Reject" (recommended) / "Continue to wallet". Only in frames of at least
 * 240 x 160 px; where no warning can be drawn the request goes to the wallet unchanged. Several
 * flagged requests are shown one after the other.
 *
 * Exception-safe: every handler is wrapped in try/catch; a page where the warning cannot be drawn
 * (no <html> element) only loses the warning.
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__ = root.__TAS__ || {};
  if (ns.scamGuard) return;
  var doc = root.document;
  if (!doc) return;

  var MAX_REATTACH = 20;
  var DISMISS_MS = 30000;
  var BRAND = 'AdBrake Scam shield';
  var lastAct = null;      // { at, target }: last trusted pointerdown / mousedown / click / keydown
  var lastCopy = null;     // { at, sel }: last trusted-or-not 'copy' event and the selection then
  var dismissed = {};      // command text -> time of "Dismiss"
  var queue = [];          // warnings waiting while one is shown
  var ui = null;           // the warning on screen: { host, shadow, spec, observer, fixes }
  var showImpl = null;     // tests replace the drawing

  function now() { return Date.now(); }

  function hex() {
    var b = new Uint8Array(16);
    root.crypto.getRandomValues(b);
    var s = '';
    for (var i = 0; i < 16; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return s;
  }

  // ------------------------------------------------------------------ channel to the MAIN world
  var keys = {};           // tag -> key

  function pair(tag, onMessage) {
    var hello = 'adbrake-' + tag + '-hello';
    function start(key) {
      keys[tag] = key;
      doc.addEventListener('adbrake-' + key, function (e) {
        var m = null;
        try { m = JSON.parse(e.detail); } catch (err) { return; }
        if (!m || typeof m !== 'object') return;
        try { if (onMessage(m) === true) e.preventDefault(); } catch (err) { /* never break the page */ }
      }, true);
    }
    var mine = hex();
    if (!doc.dispatchEvent(new root.CustomEvent(hello, { detail: mine, cancelable: true }))) { start(mine); return; }
    function onHello(e) {
      var k = e.detail;
      if (keys[tag] || typeof k !== 'string' || !/^[0-9a-f]{32}$/.test(k)) return;
      doc.removeEventListener(hello, onHello, true);
      e.preventDefault();
      start(k);
    }
    doc.addEventListener(hello, onHello, true);
  }

  /** Answer to the MAIN world of `tag` (used by request/response features). */
  function reply(tag, obj) {
    var key = keys[tag];
    if (!key) return;
    doc.dispatchEvent(new root.CustomEvent('adbrake-r-' + key, { detail: JSON.stringify(obj) }));
  }

  // ------------------------------------------------------------------ what the visitor did
  function onAct(e) {
    try {
      if (ui && e.target === ui.host) { guardHost(e); return; }
      if (e.isTrusted && (e.type === 'pointerdown' || e.type === 'mousedown' || e.type === 'click' || e.type === 'keydown')) {
        lastAct = { at: now(), target: e.target };
      }
    } catch (err) { /* never break the page */ }
  }

  function selectionText() {
    var a = doc.activeElement;
    if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT')) {
      try {
        if (a.selectionEnd > a.selectionStart) return String(a.value).slice(a.selectionStart, a.selectionEnd);
      } catch (e) { /* no selection API on this input */ }
    }
    var s = doc.getSelection ? doc.getSelection() : null;
    return s ? String(s) : '';
  }

  function onCopy(e) {
    try { if (e.isTrusted) lastCopy = { at: now(), sel: selectionText() }; } catch (err) { /* ignore */ }
  }

  function pageText() {
    var t = String(doc.title || '');
    try { if (doc.body) t += '\n' + String(doc.body.innerText || ''); } catch (e) { /* ignore */ }
    return t;
  }

  // ------------------------------------------------------------------ ClickFix
  function onClickFix(m) {
    var CF = ns.clickFix;
    if (!CF || typeof m.x !== 'string') return false;
    if (m.s === 'setData' && m.e && m.e !== 'copy' && m.e !== 'cut') return false;
    var kind = CF.commandKind(m.x);
    if (!kind) return false;
    var t = now();
    var copyClick = !!(lastAct && t - lastAct.at <= CF.CLICK_MS && CF.isCopyControl(lastAct.target));
    var userCopied = !!(m.s === 'setData' && lastCopy && t - lastCopy.at <= CF.CLICK_MS && CF.sameAsSelection(m.x, lastCopy.sel));
    var lure = CF.hasLure(pageText());
    if (!CF.decide({ kind: kind, lure: lure, copyClick: copyClick, userCopied: userCopied })) return false;
    if (dismissed[m.x] && t - dismissed[m.x] < DISMISS_MS) return false;
    if (ui && ui.spec.kind === 'cf' && ui.spec.code === m.x) return true;
    show({
      kind: 'cf',
      title: 'This page put a command into your clipboard',
      lead: 'Do not paste it into Run, Terminal or PowerShell.',
      lines: [
        'Pages that ask you to press Win+R, Ctrl+V and Enter, or to open Terminal and paste, to "verify you are human" or to fix an error are a scam: the command installs malware.',
        lure ? 'This page shows such instructions.' : 'The page wrote it without you pressing a copy button.'
      ],
      codeLabel: 'What it put in your clipboard (' + kind + '):',
      code: m.x,
      buttons: [{ act: 'clear', label: 'Clear clipboard', primary: true }, { act: 'dismiss', label: 'Dismiss' }],
      onAction: function (act, done, note) {
        if (act === 'dismiss') { dismissed[m.x] = now(); done(); return; }
        if (act === 'clear') {
          clearClipboard().then(function (ok) {
            if (ok) done();
            else note('Could not clear the clipboard. Copy some other text before you paste anything.');
          });
        }
      }
    });
    return true;
  }

  // ------------------------------------------------------------------ wallet requests
  function onWallet(m) {
    var WC = ns.walletCheck;
    if (!WC || typeof m.id !== 'number' || typeof m.m !== 'string') return false;
    if (!(root.innerWidth >= 240 && root.innerHeight >= 160)) return false;
    var r = WC.check(m.m, m.p, now() / 1000);
    if (!r) return false;
    var answered = false;
    function answer(ok) {
      if (answered) return;
      answered = true;
      reply('wg', { id: m.id, ok: ok });
    }
    var host = '';
    try { host = String(root.location.hostname || ''); } catch (e) { /* ignore */ }
    return show({
      kind: 'wg',
      title: r.title,
      lead: r.lead,
      lines: r.lines,
      foot: (host ? 'Site: ' + host + '. ' : '') + 'Request: ' + m.m + '. Checked on this device by AdBrake; nothing was sent anywhere.',
      buttons: [{ act: 'reject', label: 'Reject', primary: true }, { act: 'continue', label: 'Continue to wallet' }],
      onAction: function (act, done) {
        if (act === 'reject') { answer(false); done(); }
        if (act === 'continue' || act === 'unshown') { answer(true); done(); }
      }
    });
  }

  function execClear() {
    var ok = false;
    function h(e) {
      try { e.clipboardData.setData('text/plain', ''); e.preventDefault(); e.stopImmediatePropagation(); ok = true; } catch (err) { /* ignore */ }
    }
    root.addEventListener('copy', h, true);
    try { doc.execCommand('copy'); } catch (e) { /* ignore */ }
    root.removeEventListener('copy', h, true);
    return ok;
  }

  function clearClipboard() {
    var p;
    try {
      var cb = root.navigator && root.navigator.clipboard;
      p = cb && typeof cb.writeText === 'function' ? cb.writeText('') : Promise.reject(new Error('no clipboard'));
    } catch (e) { p = Promise.reject(e); }
    return p.then(function () { return true; }, function () { return execClear(); });
  }

  // ------------------------------------------------------------------ the warning
  var HOST_CSS = 'all:initial!important;position:fixed!important;inset:0!important;width:100%!important;height:100%!important;' +
    'max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;' +
    'background:transparent!important;overflow:visible!important;z-index:2147483647!important;display:block!important;' +
    'visibility:visible!important;opacity:1!important;pointer-events:auto!important;transform:none!important;filter:none!important;' +
    'clip-path:none!important;contain:none!important';
  var CSS = ':host{all:initial}' +
    '.bd{position:fixed;inset:0;background:rgba(15,18,25,.6);display:flex;align-items:center;justify-content:center;' +
    'font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1b1f24}' +
    '.card{box-sizing:border-box;max-width:480px;width:calc(100% - 32px);max-height:calc(100% - 32px);overflow:auto;background:#fff;' +
    'border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.4);padding:18px 22px 16px;border-top:5px solid #d51d28}' +
    '.brand{font-size:12px;color:#6b7280;margin:0 0 6px}' +
    'h2{font-size:18px;line-height:1.3;margin:0 0 6px;color:inherit}' +
    'p{margin:0 0 8px}.lead{font-weight:600;color:#b3141f}' +
    'ul{margin:0 0 8px;padding-left:20px}li{margin:0 0 4px}' +
    'code{display:block;max-height:96px;overflow:auto;background:#f3f4f6;border-radius:6px;padding:8px;margin:0 0 8px;' +
    'font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-all;color:inherit}' +
    '.small{font-size:12px;color:#4b5563}.note{font-size:13px;color:#b3141f}' +
    '.row{display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;margin-top:12px}' +
    'button{font:inherit;font-weight:600;border-radius:8px;padding:8px 14px;border:1px solid #c9ced6;background:#fff;color:#1b1f24;cursor:pointer}' +
    'button.primary{background:#d51d28;border-color:#d51d28;color:#fff}button:focus-visible{outline:3px solid #2563eb;outline-offset:2px}' +
    '@media (prefers-color-scheme:dark){.bd{color:#e8eaed}.card{background:#1f2329}code{background:#2b3038}.small{color:#aab1bb}' +
    '.brand{color:#9aa3ad}.lead,.note{color:#ff8a8f}button{background:#2b3038;color:#e8eaed;border-color:#3b414b}' +
    'button.primary{background:#d51d28;border-color:#d51d28;color:#fff}}';

  function el(tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  function build(spec) {
    var host = doc.createElement('div');
    host.style.cssText = HOST_CSS;
    var shadow = host.attachShadow({ mode: 'closed' });
    var style = el('style');
    style.textContent = CSS;
    var bd = el('div', 'bd');
    var card = el('div', 'card');
    card.setAttribute('role', 'alertdialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', spec.title);
    card.appendChild(el('p', 'brand', BRAND));
    card.appendChild(el('h2', '', spec.title));
    if (spec.lead) card.appendChild(el('p', 'lead', spec.lead));
    if (spec.lines && spec.lines.length) {
      var ul = el('ul');
      spec.lines.forEach(function (l) { ul.appendChild(el('li', '', l)); });
      card.appendChild(ul);
    }
    if (spec.codeLabel) card.appendChild(el('p', 'small', spec.codeLabel));
    if (spec.code) card.appendChild(el('code', '', spec.code.length > 2000 ? spec.code.slice(0, 2000) + ' ...' : spec.code));
    if (spec.foot) card.appendChild(el('p', 'small', spec.foot));
    var note = el('p', 'note');
    note.setAttribute('role', 'status');
    card.appendChild(note);
    var row = el('div', 'row');
    var first = null;
    spec.buttons.forEach(function (b) {
      var btn = el('button', b.primary ? 'primary' : '', b.label);
      btn.type = 'button';
      btn.setAttribute('data-act', b.act);
      row.appendChild(btn);
      if (b.primary && !first) first = btn;
    });
    card.appendChild(row);
    bd.appendChild(card);
    shadow.appendChild(style);
    shadow.appendChild(bd);
    return { host: host, shadow: shadow, note: note, first: first };
  }

  function attach(u) {
    var de = doc.documentElement;
    if (u.host.parentNode !== de) de.appendChild(u.host);
    if (u.host.style.cssText !== HOST_CSS) u.host.style.cssText = HOST_CSS;
    try {
      if (u.host.getAttribute('popover') !== 'manual') u.host.setAttribute('popover', 'manual');
      if (!u.host.matches(':popover-open')) u.host.showPopover();
    } catch (e) { /* no popover support: z-index only */ }
  }

  function draw(spec) {
    if (!doc.documentElement || typeof doc.createElement !== 'function') return false;
    var b = build(spec);
    var u = { host: b.host, shadow: b.shadow, note: b.note, spec: spec, fixes: 0, observer: null };
    ui = u;
    try {
      attach(u);
    } catch (e) { ui = null; return false; }
    var popover = typeof u.host.showPopover === 'function';
    function fix() {
      if (ui !== u) return;
      if (u.fixes >= MAX_REATTACH) return;
      var open = true;
      if (popover) {
        try { open = u.host.getAttribute('popover') === 'manual' && u.host.matches(':popover-open'); } catch (e) { /* ignore */ }
      }
      if (u.host.parentNode === doc.documentElement && u.host.style.cssText === HOST_CSS && open) return;
      u.fixes++;
      try { attach(u); } catch (e) { /* page fights back: leave it */ }
    }
    try {
      u.observer = new root.MutationObserver(fix);
      u.observer.observe(doc.documentElement, { childList: true });
      u.observer.observe(u.host, { attributes: true });
    } catch (e) { /* ignore */ }
    try { u.host.addEventListener('toggle', function () { fix(); }); } catch (e) { /* ignore */ }
    try { if (b.first) b.first.focus(); } catch (e) { /* ignore */ }
    return true;
  }

  function close(keepQueue) {
    var u = ui;
    ui = null;
    if (u) {
      try { if (u.observer) u.observer.disconnect(); } catch (e) { /* ignore */ }
      try { if (u.host) u.host.remove(); } catch (e) { /* ignore */ }
    }
    while (!keepQueue && queue.length) {
      var next = queue.shift();
      if (showNow(next)) return;
      if (next.onAction) try { next.onAction('unshown', function () {}, function () {}); } catch (e) { /* ignore */ }
    }
  }

  function showNow(spec) {
    try {
      if (!showImpl) return draw(spec);
      if (!showImpl(spec)) return false;
      ui = { host: null, shadow: null, note: null, spec: spec, fixes: 0, observer: null };
      return true;
    } catch (e) { ui = null; return false; }
  }

  /** Show a warning now, or after the one on screen. Returns false when it cannot be drawn. */
  function show(spec) {
    if (ui) {
      if (ui.spec.kind !== 'cf' || spec.kind !== 'cf') { queue.push(spec); return true; }
      close(true);                     // a newer clipboard write replaces the older warning
    }
    return showNow(spec);
  }

  function act(name) {
    var u = ui;
    if (!u) return;
    var finished = false;
    u.spec.onAction(name, function () {
      if (finished || ui !== u) return;
      finished = true;
      close(false);
    }, function (text) { if (ui === u && u.note) u.note.textContent = text; });
  }

  function guardHost(e) {
    e.stopImmediatePropagation();
    if (e.type !== 'click' || !e.isTrusted || !ui || !ui.shadow) return;
    var t = e.detail === 0 ? ui.shadow.activeElement : ui.shadow.elementFromPoint(e.clientX, e.clientY);
    var b = t && t.closest ? t.closest('button[data-act]') : null;
    if (b && !b.disabled) act(b.getAttribute('data-act'));
  }

  // ------------------------------------------------------------------ start
  try {
    ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu',
      'keydown', 'keyup', 'keypress'].forEach(function (type) {
      root.addEventListener(type, onAct, true);
    });
    root.addEventListener('copy', onCopy, true);
    if (ns.clickFix) pair('cf', function (m) { return m.t === 'cf' ? onClickFix(m) : false; });
    if (ns.walletCheck) pair('wg', function (m) { return m.t === 'wg' ? onWallet(m) : false; });
  } catch (e) { /* never break the page */ }

  ns.scamGuard = {
    // for tests
    setShow: function (fn) { showImpl = fn; },
    current: function () { return ui; },
    reply: reply,
    act: function (name) { act(name); },
    close: function () { close(false); }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
