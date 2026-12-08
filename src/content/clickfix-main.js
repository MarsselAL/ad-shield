/*
 * Scam shield, ClickFix / fake-CAPTCHA guard: the MAIN-world half. Registered by
 * src/background/scamshield.js (id ss-clickfix, every http(s) frame, document_start) only while
 * the Scam shield, its ClickFix switch and AdBrake itself are on; the ISOLATED-world half is
 * src/content/scamguard.js (id ss-guard), which decides and draws the warning.
 *
 * Reports every text the page writes to the clipboard, after the write succeeded:
 *   navigator.clipboard.writeText(text)          (Clipboard.prototype.writeText)
 *   navigator.clipboard.write([ClipboardItem])   (its text/plain part, read back from the item)
 *   document.execCommand('copy' | 'cut')         (the selected text, read before the command)
 *   DataTransfer.setData('text/plain', text)     (a page's 'copy' handler; the event type is sent
 *                                                 so drag-and-drop data is ignored)
 * It never changes, delays or blocks the write: the warning comes after it.
 *
 * Channel to the isolated world (no page can read or fake it without running before us): this
 * script runs before any page script, so it can keep the original EventTarget, CustomEvent,
 * JSON and Reflect functions, and agree on a random key with scamguard.js through one
 * 'adbrake-cf-hello' CustomEvent on document (whichever of the two runs second sends its key;
 * the first one listening takes it and cancels the event, so the sender knows it was heard).
 * Messages then go as 'adbrake-<key>' CustomEvents with a JSON string detail. A page cannot
 * listen to an event name it does not know, and our listeners are gone after the hello.
 *
 * Tiny and exception-safe: every hook calls the original first and wraps its own work in
 * try/catch; nothing is exposed on window.
 */
(function (root) {
  'use strict';
  try {
    var doc = root.document;
    var ETP = root.EventTarget && root.EventTarget.prototype;
    if (!doc || !ETP || typeof root.CustomEvent !== 'function') return;
    var apply = root.Reflect.apply;
    var getOwn = Object.getOwnPropertyDescriptor;
    var defineProp = Object.defineProperty;
    var dispatch = ETP.dispatchEvent, addL = ETP.addEventListener, removeL = ETP.removeEventListener;
    var CE = root.CustomEvent;
    var stringify = JSON.stringify;
    var prevent = root.Event && root.Event.prototype.preventDefault;
    var slice = String.prototype.slice, toLower = String.prototype.toLowerCase;
    var then = root.Promise && root.Promise.prototype.then;
    var rnd = root.crypto && root.crypto.getRandomValues;
    var U8 = root.Uint8Array;
    var evtDesc = getOwn(root, 'event') || (root.Window && getOwn(root.Window.prototype, 'event'));
    var evtGet = evtDesc && evtDesc.get;
    var typeDesc = root.Event && getOwn(root.Event.prototype, 'type');
    var typeGet = typeDesc && typeDesc.get;
    var MAX = 20000;
    var key = null;

    var hex = function () {
      var b = new U8(16);
      apply(rnd, root.crypto, [b]);
      var s = '';
      for (var i = 0; i < 16; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
      return s;
    };

    // ---- pairing with scamguard.js (see the header)
    var hello = 'adbrake-cf-hello';
    var mine = hex();
    if (!apply(dispatch, doc, [new CE(hello, { detail: mine, cancelable: true })])) {
      key = mine;
    } else {
      var onHello = function (e) {
        var k = e.detail;
        if (key || typeof k !== 'string' || k.length !== 32) return;
        key = k;
        apply(removeL, doc, [hello, onHello, true]);
        if (prevent) apply(prevent, e, []);
      };
      apply(addL, doc, [hello, onHello, true]);
    }

    var report = function (src, text, evType) {
      try {
        if (!key || typeof text !== 'string' || text.length < 6) return;
        if (text.length > MAX) text = apply(slice, text, [0, MAX]);
        var msg = stringify({ t: 'cf', s: src, x: text, e: evType || '' });
        apply(dispatch, doc, [new CE('adbrake-' + key, { detail: msg })]);
      } catch (e) { /* never break the page */ }
    };

    var later = function (p, fn) {
      try { if (p && then) apply(then, p, [fn, function () {}]); } catch (e) { /* not a promise */ }
    };

    var hook = function (proto, name, make) {
      try {
        if (!proto) return;
        var d = getOwn(proto, name);
        if (!d || typeof d.value !== 'function' || (!d.writable && !d.configurable)) return;
        defineProp(proto, name, { value: make(d.value), writable: d.writable, enumerable: d.enumerable, configurable: d.configurable });
      } catch (e) { /* leave it alone */ }
    };

    var CP = root.Clipboard && root.Clipboard.prototype;
    hook(CP, 'writeText', function (orig) {
      return function writeText(data) {
        var p = apply(orig, this, arguments);
        try {
          var text = typeof data === 'string' ? data : String(data);
          later(p, function () { report('writeText', text); });
        } catch (e) { /* odd argument */ }
        return p;
      };
    });

    var CIP = root.ClipboardItem && root.ClipboardItem.prototype;
    var getType = CIP && CIP.getType;
    var typesGet = CIP && getOwn(CIP, 'types') && getOwn(CIP, 'types').get;
    var blobText = root.Blob && root.Blob.prototype.text;
    hook(CP, 'write', function (orig) {
      return function write(items) {
        var p = apply(orig, this, arguments);
        try {
          var list = [];
          for (var i = 0; items && i < items.length && i < 8; i++) list.push(items[i]);
          later(p, function () {
            list.forEach(function (item) {
              try {
                var types = typesGet ? apply(typesGet, item, []) : [];
                var ok = false;
                for (var j = 0; types && j < types.length; j++) if (types[j] === 'text/plain') ok = true;
                if (!ok) return;
                later(apply(getType, item, ['text/plain']), function (blob) {
                  later(apply(blobText, blob, []), function (text) { report('write', text); });
                });
              } catch (e) { /* not a ClipboardItem */ }
            });
          });
        } catch (e) { /* odd argument */ }
        return p;
      };
    });

    var selectedText = function (d) {
      var a = d.activeElement;
      if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT')) {
        try {
          var v = a.value;
          if (typeof v === 'string' && a.selectionEnd > a.selectionStart) return apply(slice, v, [a.selectionStart, a.selectionEnd]);
        } catch (e) { /* input type without a selection */ }
      }
      var sel = d.getSelection && d.getSelection();
      return sel ? String(sel) : '';
    };

    var DP = root.Document && root.Document.prototype;
    hook(DP, 'execCommand', function (orig) {
      return function execCommand(cmd) {
        var text = null;
        try {
          var c = apply(toLower, String(cmd), []);
          if (c === 'copy' || c === 'cut') text = selectedText(this);
        } catch (e) { /* odd argument */ }
        var r = apply(orig, this, arguments);
        if (r && text) report('execCommand', text);
        return r;
      };
    });

    var DTP = root.DataTransfer && root.DataTransfer.prototype;
    hook(DTP, 'setData', function (orig) {
      return function setData(format, data) {
        var r = apply(orig, this, arguments);
        try {
          var f = apply(toLower, String(format), []);
          if (f === 'text' || f === 'text/plain' || f === 'text/unicode') {
            var ev = evtGet ? apply(evtGet, root, []) : null;
            var t = ev && typeGet ? apply(typeGet, ev, []) : '';
            report('setData', String(data), t);
          }
        } catch (e) { /* odd argument */ }
        return r;
      };
    });
  } catch (e) { /* never break the page */ }
})(typeof globalThis !== 'undefined' ? globalThis : this);
