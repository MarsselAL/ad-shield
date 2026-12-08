/*
 * Reader of rules/phishing.bin, the Scam shield's local phishing-domain set (written by
 * tools/build_phishing.py; its docstring has the file layout). Pure: no chrome.*, no DOM, no
 * network, so it runs in the service worker and the jsc tests.
 *
 * The file is a Golomb-Rice coded set of 64-bit host hashes:
 *   hash(name) = fmix64(fnv1a64(name))   value = (hash * n * 2^P) >> 64
 * sorted, cut into blocks whose first value and bit offset are in an index. A lookup is a binary
 * search in the index plus the decoding of at most one block (128 values), so it takes
 * microseconds; parse() only reads the header and the index (no decoding of the whole set).
 * A name that is not listed matches by accident with probability 2^-P per name (P = 22: 2.4e-7).
 *
 * lookup(host) walks the host and its parents (a.b.evil.com, b.evil.com, evil.com) but never a
 * bare top-level name or a "co.uk"-like suffix (isSuffixLike), stops at a host whose whole tree
 * is on the never-flag list, and skips hosts the list protects alone (both stored in the file).
 * The same rules are in tools/build_phishing.py (PhishSet.lookup); tests/scamshield.test.js
 * checks both agree on tests/fixtures/phishset/.
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__ = root.__TAS__ || {};

  var MAGIC = 'ABPS';
  var VERSION = 1;
  var HEADER = 32;
  var MASK64 = (BigInt(1) << BigInt(64)) - BigInt(1);
  var FNV_OFFSET = BigInt('0xcbf29ce484222325');
  var FNV_PRIME = BigInt('0x100000001b3');
  var C1 = BigInt('0xff51afd7ed558ccd');
  var C2 = BigInt('0xc4ceb9fe1a85ec53');
  var B33 = BigInt(33);
  var B64 = BigInt(64);
  // Second-level labels under which a two-letter country code is a public suffix (co.uk, com.au);
  // the same as SLD in tools/build_phishing.py and src/content/general.js.
  var SLD = ' ac co com edu gob gov gv ltd mil ne net nhs nic or org plc sch ';
  var HOST_RE = /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/;

  /** fmix64(fnv1a64(name)) as a BigInt; name must be ASCII. */
  function hash64(name) {
    var h = FNV_OFFSET;
    for (var i = 0; i < name.length; i++) {
      h ^= BigInt(name.charCodeAt(i));
      h = (h * FNV_PRIME) & MASK64;
    }
    h ^= h >> B33;
    h = (h * C1) & MASK64;
    h ^= h >> B33;
    h = (h * C2) & MASK64;
    h ^= h >> B33;
    return h;
  }

  /** The set value of a name for a set of n hosts and Rice parameter p (a Number below 2^53). */
  function hashValue(name, n, p) {
    return Number((hash64(name) * (BigInt(n) << BigInt(p))) >> B64);
  }

  function isSuffixLike(name) {
    var l = name.split('.');
    if (l.length < 2) return true;
    return l.length === 2 && l[1].length === 2 && SLD.indexOf(' ' + l[0] + ' ') !== -1;
  }

  /** The names a lookup tries, longest first (host, then parents above the suffix). */
  function candidates(host) {
    var labels = host.split('.'), out = [];
    for (var i = 0; i < labels.length; i++) {
      var name = labels.slice(i).join('.');
      if (isSuffixLike(name)) break;
      out.push(name);
    }
    return out;
  }

  /** "evil.com." / "EVIL.com" -> "evil.com"; null for IP addresses and anything not a host name. */
  function cleanHost(host) {
    if (typeof host !== 'string') return null;
    var h = host.toLowerCase();
    if (h.charAt(h.length - 1) === '.') h = h.slice(0, -1);
    if (!h || h.length > 253 || !HOST_RE.test(h)) return null;
    if (/^\d+$/.test(h.slice(h.lastIndexOf('.') + 1))) return null;   // IPv4 (or numeric TLD)
    return h;
  }

  /**
   * Parse the file (ArrayBuffer or Uint8Array). Throws on a damaged or unknown file.
   * Returns { n, m, bytes, has(name), lookup(host) }.
   */
  function parse(buf) {
    var u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (u8.length < HEADER) throw new Error('phishing set: file too short');
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    var magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
    if (magic !== MAGIC) throw new Error('phishing set: bad magic');
    if (dv.getUint16(4, true) !== VERSION) throw new Error('phishing set: unknown version');
    var P = u8[6];
    var n = dv.getUint32(8, true), m = dv.getUint32(12, true), block = dv.getUint32(16, true);
    var nblocks = dv.getUint32(20, true), nlen = dv.getUint32(24, true), slen = dv.getUint32(28, true);
    var idxOff = HEADER + nlen + ((4 - (nlen % 4)) % 4);
    var sOff = idxOff + 12 * nblocks;
    if (P < 1 || P > 30 || !n || !m || m > n || !block || nblocks !== Math.ceil(m / block) || sOff + slen !== u8.length) {
      throw new Error('phishing set: inconsistent header');
    }
    var text = '';
    for (var i = 0; i < nlen; i++) text += String.fromCharCode(u8[HEADER + i]);
    var trees = Object.create(null), exact = Object.create(null);
    text.split('\n').forEach(function (line) {
      if (!line) return;
      if (line.charAt(0) === '=') exact[line.slice(1)] = true;
      else trees[line] = true;
    });
    var firsts = new Float64Array(nblocks), offs = new Uint32Array(nblocks);
    for (var b = 0; b < nblocks; b++) {
      firsts[b] = dv.getUint32(idxOff + 12 * b, true) * 4294967296 + dv.getUint32(idxOff + 12 * b + 4, true);
      offs[b] = dv.getUint32(idxOff + 12 * b + 8, true);
    }
    var stream = u8.subarray(sOff, sOff + slen);
    var totalBits = slen * 8;
    var span = Math.pow(2, P);

    function hasValue(v) {
      var lo = 0, hi = nblocks - 1;
      if (v < firsts[0]) return false;
      while (lo < hi) {                       // last block whose first value <= v
        var mid = (lo + hi + 1) >> 1;
        if (firsts[mid] <= v) lo = mid; else hi = mid - 1;
      }
      var cur = firsts[lo];
      if (cur === v) return true;
      var pos = offs[lo];
      var count = Math.min(block, m - lo * block) - 1;
      for (var k = 0; k < count; k++) {
        var q = 0;
        while (pos < totalBits && (stream[pos >>> 3] >>> (7 - (pos & 7))) & 1) { q++; pos++; }
        pos++;
        var r = 0;
        for (var j = 0; j < P; j++, pos++) r = (r << 1) | ((stream[pos >>> 3] >>> (7 - (pos & 7))) & 1);
        cur += q * span + r;
        if (cur === v) return true;
        if (cur > v) return false;
      }
      return false;
    }

    function has(name) { return hasValue(hashValue(name, n, P)); }

    /** The listed name that flags this host (the host or a parent), or null. */
    function lookup(host) {
      var h = cleanHost(host);
      if (!h) return null;
      var names = candidates(h);
      for (var i = 0; i < names.length; i++) {
        if (trees[names[i]]) return null;
        if (exact[names[i]]) continue;
        if (has(names[i])) return names[i];
      }
      return null;
    }

    return { n: n, m: m, bytes: u8.length, param: P, has: has, lookup: lookup };
  }

  ns.phishSet = {
    parse: parse,
    hash64: hash64,
    hashValue: hashValue,
    isSuffixLike: isSuffixLike,
    candidates: candidates,
    cleanHost: cleanHost
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
