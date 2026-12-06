/*
 * Pure rules of the signed hotfix channel (docs/HOTFIX.md): envelope parsing, payload schema,
 * patch allowlists, sequence / expiry / revoke / kill-switch decisions, the DNR rules built from
 * the "networkRules" patch, and merge helpers for the data patches. No chrome.*, no DOM, no
 * crypto: the signature is checked by the caller (src/background/hotfix.js with WebCrypto,
 * tools/hotfix_sign.mjs with node) BEFORE the payload string is parsed.
 *
 * What a hotfix can change is data only, and only parameters of features already in the package:
 *  - twitchConfig   values of an explicit list of src/config.js keys (same JSON type as packaged)
 *  - scriptletArgs  string arguments of scriptlets already in rules/scriptlets.json (same rule,
 *                   same index, same scriptlet name, same number of arguments)
 *  - selectors      CSS selectors for YouTube / Twitch cosmetic hiding
 *  - networkRules   block-only URL filters, limited to the YouTube / Twitch hosts below; the
 *                   DNR rules are built here (action always "block"), never taken from the file
 * Unknown keys anywhere reject the whole file. No code, no scriptlet names, no hosts beyond the
 * allowlist, no allow / redirect / header rules.
 *
 * Loaded by the service worker (importScripts), the jsc tests and tools/hotfix_sign.mjs (node vm).
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__ = root.__TAS__ || {};

  var FORMAT = 1;
  var CHANNEL = 'adbrake-hotfix';
  var REVOKE_CHANNEL = 'adbrake-revoke';
  var MAX_PAYLOAD_BYTES = 256 * 1024;      // UTF-8 bytes of the signed payload string
  var MAX_FILE_BYTES = 640 * 1024;         // the downloaded envelope (payload escaped inside JSON)
  var MAX_REVOKE_BYTES = 8 * 1024;
  var MAX_FUTURE_MS = 24 * 3600 * 1000;    // "issued" may be at most one day ahead of this clock
  var STR_MAX = 512;                       // config strings, selectors, URL filters
  var ARG_MAX = 2048;                      // scriptlet arguments (packaged ones reach 606 chars)
  var ARR_MAX = 64;
  var NOTE_MAX = 200;
  var MAX_SCRIPTLET_PATCHES = 64;
  var MAX_SELECTORS = 100;                 // per site
  var RULE_BASE = 4000000;                 // dynamic DNR ids 4000001 .. 4000999 (blocking.js uses 1..3999999)
  var RULE_SPAN = 1000;
  var MAX_NETWORK_RULES = 200;
  var MAX_KIDS = 16;
  var STATE_KEY = 'hotfixState';
  var DATA_KEY = 'hotfixData';

  // Hosts a network rule may target (each covers its subdomains). Not googlevideo.com (video
  // itself), not ad networks: those belong in the filter lists.
  var NET_HOSTS = ['youtube.com', 'youtubekids.com', 'youtube-nocookie.com', 'twitch.tv', 'ttvnw.net'];
  // main_frame is left out: a hotfix must never be able to block the site itself.
  var NET_TYPES = ['sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest',
    'ping', 'media', 'websocket', 'webtransport', 'other'];
  var SELECTOR_SITES = ['youtube', 'twitch'];

  /*
   * src/config.js keys a hotfix may override: pure data that Twitch changes. kind 'strings' =
   * array of strings, 'string' = one string. re: compiled with new RegExp by the consumer (must
   * compile here, with at least `groups` capture groups). pattern: each string must match it.
   * selector: each string must pass selectorError. Left out on purpose: URLs, hosts, client id,
   * captured headers, frame hosts, message keys, numbers and timeouts.
   */
  var PLAYER_TYPE = /^[a-z][a-z_-]{0,31}$/;
  var TWITCH_KEYS = {
    'adMarkers': { kind: 'strings' },
    'adDaterangeClasses': { kind: 'strings' },
    'clientAdDaterangeClasses': { kind: 'strings' },
    'clientAdDaterangeIdPrefixes': { kind: 'strings' },
    'ignoredDaterangeClasses': { kind: 'strings' },
    'midrollMarkers': { kind: 'strings' },
    'liveSegmentTitle': { kind: 'string' },
    'adSegmentTitlePrefixes': { kind: 'strings' },
    'adSegmentTitlePatterns': { kind: 'strings', re: true },
    'adSegmentUrlPatterns': { kind: 'strings' },
    'prefetchTag': { kind: 'string' },
    'adUrlAttributePattern': { kind: 'string', re: true, groups: 2 },
    'gql.persistedQueryHashes': { kind: 'strings', pattern: /^[0-9a-f]{64}$/ },
    'gql.androidPlatformPlayerTypes': { kind: 'strings', pattern: PLAYER_TYPE },
    'forcedPlayerType': { kind: 'string', pattern: PLAYER_TYPE },
    'forcedPlayerTypeFrom': { kind: 'strings', pattern: PLAYER_TYPE },
    'usherDropParams': { kind: 'strings', pattern: /^[A-Za-z0-9_.-]{1,64}$/ },
    'usherLivePattern': { kind: 'string', re: true, groups: 1 },
    'usherVodPattern': { kind: 'string', re: true, groups: 1 },
    'usherIgnoreSubstrings': { kind: 'strings' },
    'vodPagePathPattern': { kind: 'string', re: true },
    'backupPlayerTypes': { kind: 'strings', pattern: PLAYER_TYPE },
    'knownPlayerTypes': { kind: 'strings', pattern: PLAYER_TYPE },
    'lastResortPlayerTypes': { kind: 'strings', pattern: PLAYER_TYPE },
    'bridgePlayerTypes': { kind: 'strings', pattern: PLAYER_TYPE },
    'cosmetic.adVideoSelectors': { kind: 'strings', selector: true },
    'cosmetic.overlaySelectors': { kind: 'strings', selector: true },
    'cosmetic.displayAdSelectors': { kind: 'strings', selector: true }
  };

  var HOTFIX_KEYS = { format: 1, channel: 1, seq: 1, issued: 1, expires: 1, minVersion: 1, maxVersion: 0, note: 0, patches: 1 };
  var REVOKE_KEYS = { format: 1, channel: 1, seq: 1, issued: 1, expires: 1, revokeAllBelow: 0, killSwitch: 0, revokeKids: 0 };
  var PATCH_KEYS = ['twitchConfig', 'scriptletArgs', 'selectors', 'networkRules'];
  var ENVELOPE_KEYS = ['payload', 'sig', 'kid'];
  var KID_RE = /^[A-Za-z0-9._-]{1,64}$/;
  var B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
  var ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
  var VERSION_RE = /^\d{1,5}(\.\d{1,5}){0,3}$/;
  var CONTROL_RE = /[\x00-\x1f\x7f\u2028\u2029]/;

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function isPlain(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o) || Object.prototype.toString.call(o) !== '[object Object]') return false;
    var proto = Object.getPrototypeOf(o);
    return proto === null || Object.getPrototypeOf(proto) === null; // also plain objects from another realm (node vm)
  }
  function isPosInt(n) { return typeof n === 'number' && Math.floor(n) === n && n >= 1 && n <= 9007199254740991; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  /** Unknown keys (not in `allowed`, an object or array of names) -> first one, or null. */
  function unknownKey(o, allowed) {
    var keys = Object.keys(o);
    for (var i = 0; i < keys.length; i++) {
      var ok = Array.isArray(allowed) ? allowed.indexOf(keys[i]) !== -1 : has(allowed, keys[i]);
      if (!ok) return keys[i];
    }
    return null;
  }

  // ---------------------------------------------------------------- bytes
  /** UTF-8 bytes of a string (lone surrogates as U+FFFD, like TextEncoder). */
  function utf8Bytes(s) {
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        var d = s.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; } else c = 0xfffd;
      } else if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return new Uint8Array(out);
  }

  function utf8Length(s) { return utf8Bytes(s).length; }

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  /** Standard base64 (padding optional) -> Uint8Array; null when malformed. */
  function base64Decode(s) {
    if (typeof s !== 'string') return null;
    var t = s.replace(/=+$/, '');
    if (!t || !/^[A-Za-z0-9+/]+$/.test(t) || t.length % 4 === 1) return null;
    var out = [], buf = 0, bits = 0;
    for (var i = 0; i < t.length; i++) {
      buf = (buf << 6) | B64.indexOf(t.charAt(i));
      bits += 6;
      if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 255); }
    }
    return new Uint8Array(out);
  }

  // ---------------------------------------------------------------- small checks
  function parseTime(s) {
    if (typeof s !== 'string' || !ISO_RE.test(s)) return null;
    var t = Date.parse(s);
    return isNaN(t) ? null : t;
  }

  /** "2.0.6" vs "2.0.10": 1, 0, -1; null when either is not a dotted version. */
  function compareVersions(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || !VERSION_RE.test(a) || !VERSION_RE.test(b)) return null;
    var x = a.split('.'), y = b.split('.');
    for (var i = 0; i < 4; i++) {
      var p = +(x[i] || 0), q = +(y[i] || 0);
      if (p !== q) return p > q ? 1 : -1;
    }
    return 0;
  }

  function stringError(s, max, what) {
    if (typeof s !== 'string') return what + ' is not a string';
    if (!s) return what + ' is empty';
    if (s.length > max) return what + ' is longer than ' + max + ' characters';
    if (CONTROL_RE.test(s)) return what + ' contains control characters';
    return null;
  }

  /** Conservative CSS selector check: plain selector syntax only, nothing that loads or escapes. */
  function selectorError(sel) {
    var e = stringError(sel, STR_MAX, 'selector');
    if (e) return e;
    var s = sel.trim();
    if (s !== sel) return 'selector has leading or trailing spaces';
    if (/[{}@<;\\]/.test(s)) return 'selector must not contain { } @ < ; or \\';
    if (/url\s*\(/i.test(s) || /expression\s*\(/i.test(s)) return 'selector must not contain url( or expression(';
    if (/\/\*|\*\//.test(s)) return 'selector must not contain comments';
    if (/^[>+~,]/.test(s) || /[>+~,]$/.test(s)) return 'selector starts or ends with a combinator or comma';
    var stack = [], quote = null;
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (quote) { if (c === quote) quote = null; continue; }
      if (c === '"' || c === "'") { quote = c; continue; }
      if (c === '[' || c === '(') stack.push(c);
      else if (c === ']' || c === ')') {
        var open = stack.pop();
        if ((c === ']' && open !== '[') || (c === ')' && open !== '(')) return 'selector has unbalanced brackets';
      }
    }
    if (quote) return 'selector has an unclosed quote';
    if (stack.length) return 'selector has unbalanced brackets';
    return null;
  }

  /** Error when a pattern does not compile (or has fewer than `groups` capture groups). */
  function regexError(s, groups) {
    var re;
    try { re = new RegExp(s); } catch (e) { return 'pattern does not compile: ' + s.slice(0, 60); }
    if (groups) {
      var n = new RegExp(s + '|').exec('').length - 1;
      if (n < groups) return 'pattern needs ' + groups + ' capture groups: ' + s.slice(0, 60);
    }
    return re ? null : 'pattern does not compile';
  }

  function hostAllowed(h) {
    if (typeof h !== 'string' || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(h) || h.indexOf('..') !== -1) return false;
    for (var i = 0; i < NET_HOSTS.length; i++) {
      var a = NET_HOSTS[i];
      if (h === a || (h.length > a.length && h.slice(-a.length - 1) === '.' + a)) return true;
    }
    return false;
  }

  function configValue(config, path) {
    var parts = path.split('.'), o = config;
    for (var i = 0; i < parts.length; i++) {
      if (!o || typeof o !== 'object' || !has(o, parts[i])) return undefined;
      o = o[parts[i]];
    }
    return o;
  }

  // ---------------------------------------------------------------- patches
  function validateTwitchConfig(p, config) {
    if (!isPlain(p)) return { error: 'twitchConfig is not an object' };
    var out = {}, keys = Object.keys(p);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i], spec = has(TWITCH_KEYS, k) ? TWITCH_KEYS[k] : null, v = p[k];
      if (!spec) return { error: 'twitchConfig: key not allowed: ' + k };
      var base = config ? configValue(config, k) : undefined;
      if (config && base === undefined) return { error: 'twitchConfig: ' + k + ' is not in this version' };
      var list;
      if (spec.kind === 'string') {
        if (config && typeof base !== 'string') return { error: 'twitchConfig: ' + k + ' is not a string here' };
        list = [v];
      } else {
        if (config && !Array.isArray(base)) return { error: 'twitchConfig: ' + k + ' is not a list here' };
        if (!Array.isArray(v)) return { error: 'twitchConfig: ' + k + ' must be a list of strings' };
        if (v.length > ARR_MAX) return { error: 'twitchConfig: ' + k + ' has more than ' + ARR_MAX + ' items' };
        list = v;
      }
      for (var j = 0; j < list.length; j++) {
        var e = stringError(list[j], STR_MAX, 'twitchConfig.' + k);
        if (!e && spec.pattern && !spec.pattern.test(list[j])) e = 'twitchConfig.' + k + ': value not allowed: ' + list[j];
        if (!e && spec.re) e = regexError(list[j], spec.groups);
        if (!e && spec.selector) e = selectorError(list[j]);
        if (e) return { error: e };
      }
      out[k] = spec.kind === 'string' ? v : v.slice();
    }
    return { value: out };
  }

  /** table: rules/scriptlets.json ({ rules: [{ id, scriptlets: [[name, ...args]] }] }). */
  function findScriptlet(table, ruleId, index) {
    var rules = table && Array.isArray(table.rules) ? table.rules : [];
    for (var i = 0; i < rules.length; i++) {
      if (rules[i] && rules[i].id === ruleId) {
        var s = Array.isArray(rules[i].scriptlets) ? rules[i].scriptlets[index] : null;
        return Array.isArray(s) ? s : null;
      }
    }
    return null;
  }

  function validateScriptletArgs(p, table) {
    if (!Array.isArray(p)) return { error: 'scriptletArgs is not a list' };
    if (p.length > MAX_SCRIPTLET_PATCHES) return { error: 'scriptletArgs has more than ' + MAX_SCRIPTLET_PATCHES + ' entries' };
    var out = [], seen = {};
    for (var i = 0; i < p.length; i++) {
      var e = p[i], where = 'scriptletArgs[' + i + ']';
      if (!isPlain(e)) return { error: where + ' is not an object' };
      var bad = unknownKey(e, ['rule', 'index', 'name', 'args']);
      if (bad) return { error: where + ': unknown key ' + bad };
      if (typeof e.rule !== 'string' || !e.rule) return { error: where + ': rule must be a rule id' };
      if (typeof e.index !== 'number' || Math.floor(e.index) !== e.index || e.index < 0) return { error: where + ': index must be an integer' };
      if (typeof e.name !== 'string') return { error: where + ': name must be a string' };
      if (!Array.isArray(e.args)) return { error: where + ': args must be a list' };
      var key = e.rule + '#' + e.index;
      if (seen[key]) return { error: where + ': ' + key + ' patched twice' };
      seen[key] = true;
      var packaged = findScriptlet(table, e.rule, e.index);
      if (!packaged) return { error: where + ': no packaged scriptlet ' + key };
      if (packaged[0] !== e.name) return { error: where + ': ' + key + ' is ' + packaged[0] + ', not ' + e.name };
      if (packaged.length - 1 !== e.args.length) return { error: where + ': ' + e.name + ' takes ' + (packaged.length - 1) + ' arguments here, not ' + e.args.length };
      for (var j = 0; j < e.args.length; j++) {
        var se = stringError(e.args[j], ARG_MAX, where + '.args[' + j + ']');
        if (se) return { error: se };
      }
      out.push({ rule: e.rule, index: e.index, name: e.name, args: e.args.slice() });
    }
    return { value: out };
  }

  function validateSelectors(p) {
    if (!isPlain(p)) return { error: 'selectors is not an object' };
    var bad = unknownKey(p, SELECTOR_SITES);
    if (bad) return { error: 'selectors: site not allowed: ' + bad };
    var out = {};
    for (var i = 0; i < SELECTOR_SITES.length; i++) {
      var site = SELECTOR_SITES[i];
      if (!has(p, site)) continue;
      var list = p[site];
      if (!Array.isArray(list)) return { error: 'selectors.' + site + ' is not a list' };
      if (list.length > MAX_SELECTORS) return { error: 'selectors.' + site + ' has more than ' + MAX_SELECTORS + ' items' };
      for (var j = 0; j < list.length; j++) {
        var e = selectorError(list[j]);
        if (e) return { error: 'selectors.' + site + '[' + j + ']: ' + e };
      }
      out[site] = list.slice();
    }
    return { value: out };
  }

  function urlFilterError(f) {
    var e = stringError(f, STR_MAX, 'urlFilter');
    if (e) return e;
    if (!/^[\x21-\x7e]+$/.test(f)) return 'urlFilter must be printable ASCII without spaces';
    if (f.length < 4) return 'urlFilter is too short';
    if (/^\|\|\*/.test(f) || /^\*+$/.test(f)) return 'urlFilter is too broad';
    return null;
  }

  function domainList(v, what) {
    if (!Array.isArray(v) || !v.length) return { error: what + ' must be a non-empty list' };
    if (v.length > ARR_MAX) return { error: what + ' has more than ' + ARR_MAX + ' items' };
    for (var i = 0; i < v.length; i++) {
      if (!hostAllowed(v[i])) return { error: what + ': host not allowed: ' + String(v[i]).slice(0, 80) };
    }
    return { value: v.slice() };
  }

  function validateNetworkRules(p) {
    if (!Array.isArray(p)) return { error: 'networkRules is not a list' };
    if (p.length > MAX_NETWORK_RULES) return { error: 'networkRules has more than ' + MAX_NETWORK_RULES + ' entries' };
    var out = [];
    for (var i = 0; i < p.length; i++) {
      var e = p[i], where = 'networkRules[' + i + ']';
      if (!isPlain(e)) return { error: where + ' is not an object' };
      var bad = unknownKey(e, ['urlFilter', 'resourceTypes', 'requestDomains', 'initiatorDomains']);
      if (bad) return { error: where + ': unknown key ' + bad + ' (only block rules by urlFilter are allowed)' };
      var fe = urlFilterError(e.urlFilter);
      if (fe) return { error: where + ': ' + fe };
      if (!Array.isArray(e.resourceTypes) || !e.resourceTypes.length) return { error: where + ': resourceTypes must be a non-empty list' };
      for (var j = 0; j < e.resourceTypes.length; j++) {
        if (NET_TYPES.indexOf(e.resourceTypes[j]) === -1) return { error: where + ': resource type not allowed: ' + String(e.resourceTypes[j]) };
      }
      var r = { urlFilter: e.urlFilter, resourceTypes: e.resourceTypes.slice() };
      if (has(e, 'requestDomains')) {
        var rd = domainList(e.requestDomains, where + '.requestDomains');
        if (rd.error) return rd;
        r.requestDomains = rd.value;
      }
      if (has(e, 'initiatorDomains')) {
        var id = domainList(e.initiatorDomains, where + '.initiatorDomains');
        if (id.error) return id;
        r.initiatorDomains = id.value;
      }
      out.push(r);
    }
    return { value: out };
  }

  /** ctx: { config (src/config.js values), scriptlets (rules/scriptlets.json) }. */
  function validatePatches(p, ctx) {
    if (!isPlain(p)) return { error: 'patches is not an object' };
    var bad = unknownKey(p, PATCH_KEYS);
    if (bad) return { error: 'patches: unknown key ' + bad };
    var out = {}, r;
    if (has(p, 'twitchConfig')) { r = validateTwitchConfig(p.twitchConfig, ctx.config); if (r.error) return r; out.twitchConfig = r.value; }
    if (has(p, 'scriptletArgs')) { r = validateScriptletArgs(p.scriptletArgs, ctx.scriptlets); if (r.error) return r; out.scriptletArgs = r.value; }
    if (has(p, 'selectors')) { r = validateSelectors(p.selectors); if (r.error) return r; out.selectors = r.value; }
    if (has(p, 'networkRules')) { r = validateNetworkRules(p.networkRules); if (r.error) return r; out.networkRules = r.value; }
    return { value: out };
  }

  // ---------------------------------------------------------------- envelope and payloads
  /**
   * The downloaded file -> { envelope: { payload, sig, kid } } or { error }. The payload stays a
   * string: it is parsed only after its signature has been checked.
   */
  function parseEnvelope(text, maxPayloadBytes) {
    if (typeof text !== 'string') return { error: 'not text' };
    if (text.length > MAX_FILE_BYTES) return { error: 'file larger than ' + MAX_FILE_BYTES + ' bytes' };
    var o;
    try { o = JSON.parse(text); } catch (e) { return { error: 'not JSON' }; }
    if (!isPlain(o)) return { error: 'not an object' };
    var bad = unknownKey(o, ENVELOPE_KEYS);
    if (bad) return { error: 'unknown key ' + bad };
    if (typeof o.payload !== 'string' || !o.payload) return { error: 'payload must be a string' };
    if (utf8Length(o.payload) > (maxPayloadBytes || MAX_PAYLOAD_BYTES)) return { error: 'payload larger than ' + (maxPayloadBytes || MAX_PAYLOAD_BYTES) + ' bytes' };
    if (typeof o.kid !== 'string' || !KID_RE.test(o.kid)) return { error: 'bad key id' };
    if (typeof o.sig !== 'string' || !B64_RE.test(o.sig)) return { error: 'bad signature encoding' };
    var sig = base64Decode(o.sig);
    if (!sig || sig.length !== 64) return { error: 'bad signature length' };
    return { envelope: { payload: o.payload, sig: o.sig, kid: o.kid } };
  }

  /** Signed payload string -> object, or { error } (called only after the signature passed). */
  function parsePayload(s) {
    var o;
    try { o = JSON.parse(s); } catch (e) { return { error: 'payload is not JSON' }; }
    if (!isPlain(o)) return { error: 'payload is not an object' };
    return { value: o };
  }

  function commonError(p, keys, channel, now) {
    var bad = unknownKey(p, keys);
    if (bad) return 'unknown key ' + bad;
    var req = Object.keys(keys);
    for (var i = 0; i < req.length; i++) if (keys[req[i]] && !has(p, req[i])) return 'missing ' + req[i];
    if (p.format !== FORMAT) return 'unknown format ' + JSON.stringify(p.format);
    if (p.channel !== channel) return 'wrong channel ' + JSON.stringify(p.channel);
    if (!isPosInt(p.seq)) return 'seq must be a positive integer';
    var issued = parseTime(p.issued), expires = parseTime(p.expires);
    if (issued === null) return 'issued is not an ISO time';
    if (expires === null) return 'expires is not an ISO time';
    if (expires <= issued) return 'expires before issued';
    if (issued > now + MAX_FUTURE_MS) return 'issued in the future';
    if (expires <= now) return 'expired';
    return null;
  }

  /**
   * Hotfix payload (object) -> { value: { seq, issued, expires, minVersion, maxVersion, note,
   * patches } } or { error }. ctx: { now, version (extension), config, scriptlets }.
   */
  function validateHotfix(p, ctx) {
    if (!isPlain(p)) return { error: 'payload is not an object' };
    var e = commonError(p, HOTFIX_KEYS, CHANNEL, ctx.now);
    if (e) return { error: e };
    if (compareVersions(p.minVersion, p.minVersion) === null) return { error: 'minVersion is not a version' };
    if (has(p, 'maxVersion') && compareVersions(p.maxVersion, p.maxVersion) === null) return { error: 'maxVersion is not a version' };
    var lo = compareVersions(ctx.version, p.minVersion);
    if (lo === null || lo < 0) return { error: 'needs version ' + p.minVersion + ' or later' };
    if (has(p, 'maxVersion') && compareVersions(ctx.version, p.maxVersion) > 0) return { error: 'only for versions up to ' + p.maxVersion };
    if (has(p, 'note')) {
      if (typeof p.note !== 'string' || p.note.length > NOTE_MAX || CONTROL_RE.test(p.note)) return { error: 'note must be text up to ' + NOTE_MAX + ' characters' };
    }
    var pr = validatePatches(p.patches, ctx);
    if (pr.error) return { error: pr.error };
    return {
      value: {
        seq: p.seq, issued: p.issued, expires: p.expires, minVersion: p.minVersion,
        maxVersion: has(p, 'maxVersion') ? p.maxVersion : null, note: has(p, 'note') ? p.note : '',
        patches: pr.value
      }
    };
  }

  /** Revoke payload -> { value: { seq, revokeAllBelow, killSwitch, revokeKids } } or { error }. */
  function validateRevoke(p, ctx) {
    if (!isPlain(p)) return { error: 'payload is not an object' };
    var e = commonError(p, REVOKE_KEYS, REVOKE_CHANNEL, ctx.now);
    if (e) return { error: e };
    if (!has(p, 'revokeAllBelow') && !has(p, 'killSwitch') && !has(p, 'revokeKids')) return { error: 'revokes nothing' };
    if (has(p, 'revokeAllBelow') && !isPosInt(p.revokeAllBelow)) return { error: 'revokeAllBelow must be a positive integer' };
    if (has(p, 'killSwitch') && typeof p.killSwitch !== 'boolean') return { error: 'killSwitch must be true or false' };
    if (has(p, 'revokeKids')) {
      if (!Array.isArray(p.revokeKids) || p.revokeKids.length > MAX_KIDS) return { error: 'revokeKids must be a list of up to ' + MAX_KIDS + ' key ids' };
      for (var i = 0; i < p.revokeKids.length; i++) {
        if (typeof p.revokeKids[i] !== 'string' || !KID_RE.test(p.revokeKids[i])) return { error: 'revokeKids: bad key id' };
      }
    }
    return {
      value: {
        seq: p.seq,
        revokeAllBelow: has(p, 'revokeAllBelow') ? p.revokeAllBelow : 0,
        killSwitch: has(p, 'killSwitch') ? p.killSwitch : null,
        revokeKids: has(p, 'revokeKids') ? p.revokeKids.slice() : []
      }
    };
  }

  // ---------------------------------------------------------------- persistent channel state
  /**
   * chrome.storage.local "hotfixState": { v, hotfixSeq (highest hotfix seq ever accepted),
   * minSeq (raised by revokeAllBelow), revokeSeq (highest revoke seq accepted), killSwitch,
   * revokedKids, active ({ seq, expires } of "hotfixData", for a cheap expiry check), lastCheck,
   * lastResult }. Seqs never go down, not even on rollback.
   */
  function newState() {
    return { v: 1, hotfixSeq: 0, minSeq: 0, revokeSeq: 0, killSwitch: false, revokedKids: [], active: null, lastCheck: null, lastResult: null };
  }

  /** Stored (possibly corrupt) state -> a usable one, keeping every readable counter. */
  function normalizeState(s) {
    var out = newState();
    if (!isPlain(s)) return out;
    ['hotfixSeq', 'minSeq', 'revokeSeq'].forEach(function (k) { if (isPosInt(s[k])) out[k] = s[k]; });
    // A corrupt kill switch fails closed (off channel), never open.
    if (has(s, 'killSwitch')) out.killSwitch = s.killSwitch !== false;
    if (Array.isArray(s.revokedKids)) out.revokedKids = s.revokedKids.filter(function (k) { return typeof k === 'string' && KID_RE.test(k); });
    if (isPlain(s.active) && isPosInt(s.active.seq) && typeof s.active.expires === 'string') out.active = { seq: s.active.seq, expires: s.active.expires };
    if (typeof s.lastCheck === 'number') out.lastCheck = s.lastCheck;
    if (isPlain(s.lastResult)) out.lastResult = { ok: !!s.lastResult.ok, message: String(s.lastResult.message || ''), at: s.lastResult.at || null };
    return out;
  }

  function kidUsable(state, kid, publicKeys) {
    if (typeof kid !== 'string' || !publicKeys || !has(publicKeys, kid) || typeof publicKeys[kid] !== 'string') return 'unknown key id ' + kid;
    if (state.revokedKids.indexOf(kid) !== -1) return 'key ' + kid + ' was revoked';
    return null;
  }

  /**
   * A verified revoke payload against the state. Returns { state } (new state), { unchanged } or
   * { error }. Equal seq: already applied, nothing to do.
   */
  function applyRevoke(state, payloadObj, ctx) {
    var r = validateRevoke(payloadObj, ctx);
    if (r.error) return { error: r.error };
    var v = r.value;
    if (v.seq === state.revokeSeq) return { unchanged: true };
    if (v.seq < state.revokeSeq) return { error: 'revoke seq ' + v.seq + ' is not newer than ' + state.revokeSeq };
    var s = clone(state);
    s.revokeSeq = v.seq;
    if (v.revokeAllBelow > s.minSeq) s.minSeq = v.revokeAllBelow;
    if (v.killSwitch !== null) s.killSwitch = v.killSwitch;
    v.revokeKids.forEach(function (k) { if (s.revokedKids.indexOf(k) === -1) s.revokedKids.push(k); });
    return { state: s };
  }

  /**
   * A verified hotfix payload (string, exactly as signed) against the state and the active
   * hotfix. Returns { value } (accept), { unchanged } (same seq, same payload as the active one)
   * or { error }.
   */
  function acceptHotfix(state, payloadStr, active, ctx) {
    if (state.killSwitch) return { error: 'hotfix channel switched off by a revoke file' };
    var pp = parsePayload(payloadStr);
    if (pp.error) return pp;
    if (isPosInt(pp.value.seq) && pp.value.seq === state.hotfixSeq && active && active.envelope && active.envelope.payload === payloadStr) {
      return { unchanged: true };
    }
    var r = validateHotfix(pp.value, ctx);
    if (r.error) return r;
    if (r.value.seq <= state.hotfixSeq) return { error: 'seq ' + r.value.seq + ' is not newer than ' + state.hotfixSeq + ' (replay)' };
    if (r.value.seq < state.minSeq) return { error: 'seq ' + r.value.seq + ' was revoked (below ' + state.minSeq + ')' };
    return r;
  }

  /**
   * Is the stored active hotfix ("hotfixData") still usable? Re-runs the whole payload check
   * (expiry, version range, packaged scriptlet table) plus the revoke state. null = usable,
   * else the reason to drop it. The signature is checked separately by the caller.
   */
  function activeError(state, active, ctx, publicKeys) {
    if (!isPlain(active) || !isPlain(active.envelope) || typeof active.envelope.payload !== 'string') return 'stored hotfix is corrupt';
    if (state.killSwitch) return 'hotfix channel switched off by a revoke file';
    var ke = kidUsable(state, active.envelope.kid, publicKeys);
    if (ke) return ke;
    var pp = parsePayload(active.envelope.payload);
    if (pp.error) return 'stored hotfix is corrupt';
    var r = validateHotfix(pp.value, ctx);
    if (r.error) return r.error;
    if (r.value.seq !== active.seq) return 'stored hotfix is corrupt';
    if (r.value.seq > state.hotfixSeq) return 'stored hotfix is newer than the channel state';
    if (r.value.seq < state.minSeq) return 'hotfix ' + r.value.seq + ' was revoked';
    if (JSON.stringify(r.value.patches) !== JSON.stringify(active.patches)) return 'stored hotfix is corrupt';
    return null;
  }

  /** "hotfixData" for an accepted hotfix. */
  function activeRecord(envelope, value, now) {
    return {
      v: 1, seq: value.seq, kid: envelope.kid, issued: value.issued, expires: value.expires,
      note: value.note, acceptedAt: now, envelope: { payload: envelope.payload, sig: envelope.sig, kid: envelope.kid },
      patches: value.patches
    };
  }

  // ---------------------------------------------------------------- DNR and merges
  /** Validated networkRules -> dynamic DNR block rules (ids RULE_BASE + 1 ..). */
  function networkRulesToDnr(list) {
    return (list || []).slice(0, MAX_NETWORK_RULES).map(function (e, i) {
      var cond = { urlFilter: e.urlFilter, resourceTypes: e.resourceTypes.slice(), requestDomains: (e.requestDomains || NET_HOSTS).slice() };
      if (e.initiatorDomains) cond.initiatorDomains = e.initiatorDomains.slice();
      return { id: RULE_BASE + i + 1, priority: 1, action: { type: 'block' }, condition: cond };
    });
  }

  function isHotfixRuleId(id) { return typeof id === 'number' && id > RULE_BASE && id < RULE_BASE + RULE_SPAN; }

  /** A copy of the packaged config with the validated twitchConfig overrides applied. */
  function applyTwitchConfig(base, overrides) {
    var out = clone(base);
    Object.keys(overrides || {}).forEach(function (k) {
      if (!has(TWITCH_KEYS, k)) return;
      var parts = k.split('.'), o = out;
      for (var i = 0; i < parts.length - 1; i++) {
        if (!o[parts[i]] || typeof o[parts[i]] !== 'object') return;
        o = o[parts[i]];
      }
      var last = parts[parts.length - 1];
      if (!has(o, last) || Array.isArray(o[last]) !== Array.isArray(overrides[k])) return;
      o[last] = clone(overrides[k]);
    });
    return out;
  }

  /** A copy of rules/scriptlets.json with the validated scriptletArgs applied (name and arity must still match). */
  function applyScriptletArgs(table, overrides) {
    var out = clone(table);
    (overrides || []).forEach(function (e) {
      var s = findScriptlet(out, e.rule, e.index);
      if (!s || s[0] !== e.name || s.length - 1 !== e.args.length) return;
      for (var i = 0; i < e.args.length; i++) s[i + 1] = e.args[i];
    });
    return out;
  }

  /** "https://host/path" with a real host -> true; .invalid placeholders, http, junk -> false. */
  function urlUsable(url) {
    if (typeof url !== 'string') return false;
    var m = /^https:\/\/([^/?#:@]+)(:\d+)?(\/[^\s]*)?$/.exec(url);
    if (!m) return false;
    var host = m[1].toLowerCase().replace(/\.$/, '');
    if (!/^[a-z0-9.-]+$/.test(host) || host.indexOf('.') === -1) return false;
    return !(host === 'invalid' || /\.invalid$/.test(host) || host === 'localhost' || /\.(test|example|localhost)$/.test(host));
  }

  ns.hotfix = {
    FORMAT: FORMAT,
    CHANNEL: CHANNEL,
    REVOKE_CHANNEL: REVOKE_CHANNEL,
    MAX_PAYLOAD_BYTES: MAX_PAYLOAD_BYTES,
    MAX_FILE_BYTES: MAX_FILE_BYTES,
    MAX_REVOKE_BYTES: MAX_REVOKE_BYTES,
    MAX_FUTURE_MS: MAX_FUTURE_MS,
    STR_MAX: STR_MAX,
    ARG_MAX: ARG_MAX,
    ARR_MAX: ARR_MAX,
    RULE_BASE: RULE_BASE,
    RULE_SPAN: RULE_SPAN,
    MAX_NETWORK_RULES: MAX_NETWORK_RULES,
    NET_HOSTS: NET_HOSTS,
    NET_TYPES: NET_TYPES,
    TWITCH_KEYS: Object.keys(TWITCH_KEYS),
    STATE_KEY: STATE_KEY,
    DATA_KEY: DATA_KEY,
    utf8Bytes: utf8Bytes,
    utf8Length: utf8Length,
    base64Decode: base64Decode,
    compareVersions: compareVersions,
    selectorError: selectorError,
    hostAllowed: hostAllowed,
    validatePatches: validatePatches,
    parseEnvelope: parseEnvelope,
    parsePayload: parsePayload,
    validateHotfix: validateHotfix,
    validateRevoke: validateRevoke,
    newState: newState,
    normalizeState: normalizeState,
    kidUsable: kidUsable,
    applyRevoke: applyRevoke,
    acceptHotfix: acceptHotfix,
    activeError: activeError,
    activeRecord: activeRecord,
    networkRulesToDnr: networkRulesToDnr,
    isHotfixRuleId: isHotfixRuleId,
    applyTwitchConfig: applyTwitchConfig,
    applyScriptletArgs: applyScriptletArgs,
    urlUsable: urlUsable
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
