/*
 * Scam shield, wallet warnings: the MAIN-world half. Registered by src/background/scamshield.js
 * (id ss-wallet, every http(s) frame, document_start) only while the Scam shield, its wallet
 * switch and AdBrake are on; the ISOLATED-world half is src/content/scamguard.js with
 * src/shared/walletcheck.js (id ss-guard), which decides and draws the warning.
 *
 * Wraps the wallet providers the page can talk to, lazily: nothing is defined on a page without a
 * wallet (no window.ethereum stub: dapps test `'ethereum' in window`). A provider is wrapped when
 * it shows up:
 *   - window.ethereum at start, on 'ethereum#initialized', DOMContentLoaded, load and 1 s / 3 s
 *     later (a wallet that defines it later or with Object.defineProperty), with its
 *     .providers list (several wallets);
 *   - every EIP-6963 'eip6963:announceProvider' event (our window listener runs before the
 *     page's, so the dapp receives the wrapped provider).
 * Wrapping replaces request, send and sendAsync on the provider object itself. Where that is
 * refused (frozen provider, non-writable method) window.ethereum is replaced with a Proxy that
 * answers those three names, if the property can be redefined or assigned (an accessor gets a
 * wrapping accessor); otherwise the provider is left alone.
 *
 * Only eth_sign, eth_signTypedData*, eth_sendTransaction, eth_signTransaction and
 * wallet_sendCalls are looked at. For those the params are copied once into plain JSON-like data
 * (no getters run twice, no toJSON), the copy is shown to the isolated world through the channel
 * (see clickfix-main.js: same pairing, tag 'wg') and the copy is what the wallet receives, so
 * what was checked is what gets signed. The isolated world answers synchronously by cancelling
 * the event when it shows a warning:
 *   not cancelled (nothing risky, no isolated half, frame too small for a warning) -> the call
 *                 goes to the wallet at once, unchanged;
 *   cancelled     -> the call waits for the visitor: "Continue to wallet" forwards it
 *                 unchanged, "Reject" answers like a wallet would:
 *                 { code: 4001, message: 'User rejected the request (AdBrake warning)' }
 *                 (legacy send/sendAsync callbacks get the same error as a JSON-RPC response).
 * Every other request passes straight through. Never blocks silently; any error in our code
 * forwards the call.
 */
(function (root) {
  'use strict';
  try {
    var doc = root.document;
    var ETP = root.EventTarget && root.EventTarget.prototype;
    if (!doc || !ETP || typeof root.CustomEvent !== 'function') return;
    var R = root.Reflect;
    var apply = R.apply, rget = R.get, rset = R.set, rhas = R.has, rkeys = R.ownKeys, rdesc = R.getOwnPropertyDescriptor;
    var rdef = R.defineProperty, rdel = R.deleteProperty, rproto = R.getPrototypeOf;
    var getOwn = Object.getOwnPropertyDescriptor, defineProp = Object.defineProperty, keysOf = Object.keys;
    var isArray = Array.isArray;
    var hasOwn = Object.prototype.hasOwnProperty;
    var dispatch = ETP.dispatchEvent, addL = ETP.addEventListener, removeL = ETP.removeEventListener;
    var CE = root.CustomEvent;
    var stringify = JSON.stringify, parse = JSON.parse;
    var prevent = root.Event && root.Event.prototype.preventDefault;
    var P = root.Promise, Err = root.Error, Px = root.Proxy;
    var isFin = root.isFinite;
    var bind = Function.prototype.bind;
    var WS = root.WeakSet, WM = root.WeakMap;
    var wsAdd = WS.prototype.add, wsHas = WS.prototype.has, wmGet = WM.prototype.get, wmSet = WM.prototype.set;
    var setT = root.setTimeout;
    var rnd = root.crypto && root.crypto.getRandomValues;
    var U8 = root.Uint8Array;
    var MSG = 'User rejected the request (AdBrake warning)';
    var INSPECT = {
      eth_sign: 1, eth_signTypedData: 1, eth_signTypedData_v1: 1, eth_signTypedData_v3: 1, eth_signTypedData_v4: 1,
      eth_sendTransaction: 1, eth_signTransaction: 1, wallet_sendCalls: 1
    };
    var key = null;
    var pending = {};
    var seq = 0;
    var passing = 0;
    var seen = new WS();          // providers we looked at
    var failed = new WS();        // providers that refused in-place wrapping
    var proxies = new WM();       // provider -> Proxy
    var bound = new WM();         // function -> bound to its provider (stable identity)
    var FAIL = {};

    var hex = function () {
      var b = new U8(16);
      apply(rnd, root.crypto, [b]);
      var s = '';
      for (var i = 0; i < 16; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
      return s;
    };
    var own = function (o, k, v) { defineProp(o, k, { value: v, writable: true, enumerable: true, configurable: true }); };

    // ---- pairing with scamguard.js (see clickfix-main.js)
    var onKey = function (k) {
      key = k;
      apply(addL, doc, ['adbrake-r-' + k, function (e) {
        try {
          var m = parse(e.detail);
          var done = m && pending[m.id];
          if (!done) return;
          delete pending[m.id];
          done(m.ok === true);
        } catch (err) { /* ignore */ }
      }, true]);
    };
    var hello = 'adbrake-wg-hello';
    var mine = hex();
    if (!apply(dispatch, doc, [new CE(hello, { detail: mine, cancelable: true })])) {
      onKey(mine);
    } else {
      var onHello = function (e) {
        var k = e.detail;
        if (key || typeof k !== 'string' || k.length !== 32) return;
        apply(removeL, doc, [hello, onHello, true]);
        if (prevent) apply(prevent, e, []);
        onKey(k);
      };
      apply(addL, doc, [hello, onHello, true]);
    }

    // ---- plain copies and our own serializer (page-proof: no toJSON, no setters, getters run once)
    var copy = function (v, d) {
      if (v === null || v === undefined) return v;
      var t = typeof v;
      if (t === 'string' || t === 'boolean' || t === 'number' || t === 'bigint') return v;
      if (t !== 'object' || d > 20) throw FAIL;
      var out, i;
      if (isArray(v)) {
        out = [];
        var n = v.length;
        if (!(n <= 5000)) throw FAIL;
        for (i = 0; i < n; i++) own(out, i, copy(v[i], d + 1));
        return out;
      }
      out = {};
      var ks = keysOf(v);
      if (ks.length > 5000) throw FAIL;
      for (i = 0; i < ks.length; i++) own(out, ks[i], copy(v[ks[i]], d + 1));
      return out;
    };
    var ser = function (v) {
      if (v === null || v === undefined) return 'null';
      var t = typeof v, s, i;
      if (t === 'string') return stringify(v);
      if (t === 'number') return isFin(v) ? stringify(v) : 'null';
      if (t === 'boolean') return v ? 'true' : 'false';
      if (t === 'bigint') return stringify('' + v);
      if (isArray(v)) {
        s = '[';
        for (i = 0; i < v.length; i++) s += (i ? ',' : '') + ser(v[i]);
        return s + ']';
      }
      var ks = keysOf(v);
      s = '{';
      for (i = 0; i < ks.length; i++) s += (i ? ',' : '') + stringify(ks[i]) + ':' + ser(v[ks[i]]);
      return s + '}';
    };

    /** Show the call to the isolated world; true = it shows a warning and will answer. */
    var ask = function (id, method, params) {
      if (!key) return false;
      var msg = '{"t":"wg","id":' + id + ',"m":' + stringify(method) + ',"p":' + ser(params) + '}';
      return !apply(dispatch, doc, [new CE('adbrake-' + key, { detail: msg, cancelable: true })]);
    };

    var rejection = function () {
      var e = new Err(MSG);
      own(e, 'code', 4001);
      return e;
    };

    /** { method, params copy } of a request object to inspect, or null (pass through). */
    var inspectable = function (args) {
      if (!args || typeof args !== 'object') return null;
      var m = args.method;
      if (typeof m !== 'string' || INSPECT[m] !== 1) return null;
      var p = args.params;
      return { method: m, params: p === undefined ? undefined : copy(p, 0) };
    };

    /** Ask, then run forward() now or after the visitor's answer; onReject() on "Reject". */
    var gate = function (method, params, forward, onReject) {
      var id = ++seq;
      var flagged = false;
      try { flagged = ask(id, method, params); } catch (e) { flagged = false; }
      if (!flagged) return { now: true };
      pending[id] = function (ok) {
        if (ok) forward(); else onReject();
      };
      return { now: false };
    };

    var call = function (fn, self, args) {
      passing++;
      try { return apply(fn, self, args); } finally { passing--; }
    };

    // ---- request({ method, params })
    var makeRequest = function (orig) {
      return function request(args) {
        var self = this, a = arguments;
        if (passing || !key) return apply(orig, self, a);
        var x;
        try { x = inspectable(args); } catch (e) { x = null; }
        if (!x) return apply(orig, self, a);
        var fwd = {};
        try {
          var ks = keysOf(args);
          for (var i = 0; i < ks.length; i++) if (ks[i] !== 'params') own(fwd, ks[i], args[ks[i]]);
          own(fwd, 'method', x.method);
          if (x.params !== undefined) own(fwd, 'params', x.params);
        } catch (e) { return apply(orig, self, a); }
        var res, rej;
        var g = gate(x.method, x.params, function () {
          try { res(call(orig, self, [fwd])); } catch (e) { rej(e); }
        }, function () { rej(rejection()); });
        if (g.now) return call(orig, self, [fwd]);
        return new P(function (y, n) { res = y; rej = n; });
      };
    };

    // ---- sendAsync(payload, cb) and send(payload, cb) / send(method, params)
    var legacyGate = function (orig, self, payload, cb) {
      var list = isArray(payload) ? payload : [payload];
      var fwdList = [];
      var hit = null;
      for (var i = 0; i < list.length && i < 100; i++) {
        var item = list[i];
        var x = inspectable(item);
        if (!x) { fwdList.push(item); continue; }
        var f = {};
        var ks = keysOf(item);
        for (var j = 0; j < ks.length; j++) if (ks[j] !== 'params') own(f, ks[j], item[ks[j]]);
        if (x.params !== undefined) own(f, 'params', x.params);
        fwdList.push(f);
        if (!hit) hit = x;
      }
      if (list.length > 100) return null;
      var fwdPayload = isArray(payload) ? fwdList : fwdList[0];
      if (!hit) return { now: true, payload: fwdPayload };
      var g = gate(hit.method, hit.params, function () { call(orig, self, [fwdPayload, cb]); }, function () {
        var err = rejection();
        var resp = function (it) { return { id: it && it.id, jsonrpc: '2.0', error: { code: 4001, message: MSG } }; };
        cb(err, isArray(payload) ? list.map(resp) : resp(payload));
      });
      return { now: g.now, payload: fwdPayload };
    };

    var makeSendAsync = function (orig) {
      return function sendAsync(payload, cb) {
        var self = this, a = arguments;
        if (passing || !key || typeof cb !== 'function') return apply(orig, self, a);
        var g;
        try { g = legacyGate(orig, self, payload, cb); } catch (e) { g = null; }
        if (!g) return apply(orig, self, a);
        if (g.now) return call(orig, self, [g.payload, cb]);
        return undefined;
      };
    };

    var makeSend = function (orig) {
      var asyncForm = makeSendAsync(orig);
      return function send(a0, a1) {
        var self = this, a = arguments;
        if (passing || !key) return apply(orig, self, a);
        if (typeof a0 === 'string') {
          var x;
          try { x = inspectable({ method: a0, params: a1 }); } catch (e) { x = null; }
          if (!x) return apply(orig, self, a);
          var res, rej;
          var g = gate(x.method, x.params, function () {
            try { res(call(orig, self, [x.method, x.params])); } catch (e) { rej(e); }
          }, function () { rej(rejection()); });
          if (g.now) return call(orig, self, [x.method, x.params]);
          return new P(function (y, n) { res = y; rej = n; });
        }
        if (typeof a1 === 'function') return apply(asyncForm, self, [a0, a1]);
        return apply(orig, self, a);        // synchronous form: only a few read-only methods exist
      };
    };

    var MAKERS = { request: makeRequest, send: makeSend, sendAsync: makeSendAsync };
    var NAMES = ['request', 'send', 'sendAsync'];

    // ---- providers
    /** Wrap in place; true when done (or nothing to do), false when the provider refused. */
    var wrapInPlace = function (p) {
      if (apply(wsHas, seen, [p])) return !apply(wsHas, failed, [p]);
      apply(wsAdd, seen, [p]);
      var ok = true;
      for (var i = 0; i < NAMES.length; i++) {
        var name = NAMES[i];
        try {
          var fn = p[name];
          if (typeof fn !== 'function') continue;
          var w = MAKERS[name](fn);
          defineProp(p, name, { value: w, writable: true, enumerable: false, configurable: true });
          if (p[name] !== w) ok = false;
        } catch (e) { ok = false; }
      }
      if (!ok) apply(wsAdd, failed, [p]);
      return ok;
    };

    var proxyFor = function (p) {
      var px = apply(wmGet, proxies, [p]);
      if (px) return px;
      var over = {};
      for (var i = 0; i < NAMES.length; i++) {
        var fn;
        try { fn = rget(p, NAMES[i]); } catch (e) { fn = null; }
        if (typeof fn === 'function') own(over, NAMES[i], MAKERS[NAMES[i]](fn));
      }
      // The Proxy's own target is an empty object: Proxy invariants pin the values of a frozen
      // target's properties, so every trap reads and writes the provider p instead.
      px = new Px({}, {
        get: function (t, k) {
          if (typeof k === 'string' && apply(hasOwn, over, [k])) return over[k];
          var v = rget(p, k);
          if (typeof v !== 'function') return v;
          var b = apply(wmGet, bound, [v]);
          if (!b) { b = apply(bind, v, [p]); apply(wmSet, bound, [v, b]); }
          return b;
        },
        set: function (t, k, v) { return rset(p, k, v); },
        has: function (t, k) { return rhas(p, k); },
        ownKeys: function () { return rkeys(p); },
        getOwnPropertyDescriptor: function (t, k) {
          var d = rdesc(p, k);
          if (d) d.configurable = true;
          return d;
        },
        defineProperty: function (t, k, d) { return rdef(p, k, d); },
        deleteProperty: function (t, k) { return rdel(p, k); },
        getPrototypeOf: function () { return rproto(p); }
      });
      apply(wmSet, proxies, [p, px]);
      apply(wsAdd, seen, [px]);
      return px;
    };

    var wrapProvider = function (p) {
      if (!p || (typeof p !== 'object' && typeof p !== 'function')) return;
      wrapInPlace(p);
      try {
        var list = p.providers;
        if (isArray(list)) for (var i = 0; i < list.length && i < 20; i++) if (list[i] && list[i] !== p) wrapInPlace(list[i]);
      } catch (e) { /* ignore */ }
    };

    var accessorHooked = false;
    var checkWindow = function () {
      try {
        var d = getOwn(root, 'ethereum');
        if (!d) return;
        if (d.get) {
          var v0 = apply(d.get, root, []);
          if (!v0) return;
          wrapProvider(v0);
          if (!apply(wsHas, failed, [v0]) || accessorHooked || !d.configurable) return;
          accessorHooked = true;
          var get0 = d.get;
          defineProp(root, 'ethereum', {
            get: function () { var v = apply(get0, this, []); return v && apply(wsHas, failed, [v]) ? proxyFor(v) : v; },
            set: d.set, enumerable: d.enumerable, configurable: true
          });
          return;
        }
        var p = d.value;
        if (!p || (typeof p !== 'object' && typeof p !== 'function')) return;
        wrapProvider(p);
        if (!apply(wsHas, failed, [p])) return;
        var px = proxyFor(p);
        if (d.configurable) defineProp(root, 'ethereum', { value: px, writable: d.writable, enumerable: d.enumerable, configurable: true });
        else if (d.writable) root.ethereum = px;
        // neither: leave the provider alone
      } catch (e) { /* leave it alone */ }
    };

    apply(addL, root, ['eip6963:announceProvider', function (e) {
      try { var det = e.detail; if (det) wrapProvider(det.provider); } catch (err) { /* ignore */ }
    }, true]);
    apply(addL, root, ['ethereum#initialized', checkWindow, true]);
    apply(addL, doc, ['DOMContentLoaded', checkWindow, true]);
    apply(addL, root, ['load', checkWindow, true]);
    checkWindow();
    if (setT) { setT(checkWindow, 1000); setT(checkWindow, 3000); }
  } catch (e) { /* never break the page */ }
})(typeof globalThis !== 'undefined' ? globalThis : this);
