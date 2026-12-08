/*
 * Scam shield: settings, the "Continue anyway" allow list, and the pure decisions of the
 * phishing check (which pages are checked, the warning-page address and its validation).
 * No chrome.* or DOM use, so it runs in the service worker, the warning page, the options page
 * and the jsc tests. The lookup itself is src/shared/phishset.js; the run-time check is
 * src/background/scamshield.js.
 *
 * chrome.storage.local:
 *   "scamShield"      { enabled, phishing, clickfix, wallet, lookalike }: enabled = the whole
 *                     shield (options page switch), phishing = the phishing-list check,
 *                     clickfix = the ClickFix / fake-CAPTCHA clipboard guard
 *                     (src/content/clickfix-main.js + scamguard.js), wallet = the wallet-request
 *                     warnings (src/content/wallet-main.js + src/shared/walletcheck.js),
 *                     lookalike = the lookalike-domain warning (src/shared/lookalike.js); all
 *                     default true, a missing or invalid key takes its default (older installs
 *                     get the shield on).
 *   "scamShieldAllow" sorted list of listed names the user chose "Continue anyway" for; a page
 *                     whose host is one of them or under one is never flagged again.
 *   "scamShieldAllowLook" the same for lookalike warnings (kept apart, so a site allowed as a
 *                     lookalike is still flagged if it later appears on the phishing list).
 * The master switch (settings.enabled, src/shared/settings.js) turns the shield off too.
 *
 * scriptPlan(): the content scripts of the in-page features, registered by
 * src/background/scamshield.js with chrome.scripting.registerContentScripts (ids "ss-*"), only
 * for the features that are on: nothing at all while the shield or AdBrake is off.
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__ = root.__TAS__ || {};

  var STORAGE_KEY = 'scamShield';
  var ALLOW_KEY = 'scamShieldAllow';
  var ALLOW_LOOK_KEY = 'scamShieldAllowLook';
  var KINDS = { p: 'phishing', l: 'lookalike' };
  var DATA_PATH = 'rules/phishing.bin';
  var PAGE_PATH = 'src/warning/warning.html';
  var MAX_ALLOW = 1000;
  var MAX_URL = 8192;
  var HOST_RE = /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/;
  var SOURCES = ['Phishing.Database', 'MetaMask eth-phishing-detect'];
  var SCRIPT_PREFIX = 'ss-';
  var WEB = ['http://*/*', 'https://*/*'];

  function defaults() {
    return { enabled: true, phishing: true, clickfix: true, wallet: true, lookalike: true };
  }

  /** Stored (possibly missing or corrupt) value -> valid settings; never throws. */
  function normalize(stored) {
    var d = defaults();
    var s = stored && typeof stored === 'object' ? stored : {};
    var out = {};
    Object.keys(d).forEach(function (k) { out[k] = typeof s[k] === 'boolean' ? s[k] : d[k]; });
    return out;
  }

  /** True when pages are to be checked against the phishing list. */
  function phishingOn(shield, settings) {
    var s = normalize(shield);
    var master = !settings || typeof settings !== 'object' || settings.enabled !== false;
    return master && s.enabled && s.phishing;
  }

  /** True when page hosts are to be checked for lookalikes of well-known brands. */
  function lookalikeOn(shield, settings) {
    return masterOn(shield, settings) && normalize(shield).lookalike;
  }

  function masterOn(shield, settings) {
    var master = !settings || typeof settings !== 'object' || settings.enabled !== false;
    return master && normalize(shield).enabled;
  }

  function script(id, files, world) {
    var o = { id: id, js: files, matches: WEB.slice(), allFrames: true, matchOriginAsFallback: true,
      runAt: 'document_start', persistAcrossSessions: true };
    if (world) o.world = world;
    return o;
  }

  /**
   * The registered content scripts for the in-page features that are on (see the header): the
   * MAIN-world hook of each feature, then the ISOLATED-world guard that decides and warns.
   */
  function scriptPlan(shield, settings) {
    if (!masterOn(shield, settings)) return [];
    var s = normalize(shield);
    var plan = [], guard = [];
    if (s.clickfix) {
      plan.push(script('ss-clickfix', ['src/content/clickfix-main.js'], 'MAIN'));
      guard.push('src/shared/clickfix.js');
    }
    if (s.wallet) {
      plan.push(script('ss-wallet', ['src/content/wallet-main.js'], 'MAIN'));
      guard.push('src/shared/walletcheck.js');
    }
    if (!plan.length) return plan;
    plan.push(script('ss-guard', guard.concat(['src/content/scamguard.js'])));
    return plan;
  }

  /** A listed-name-like host (lowercase ASCII, two or more labels, not an IPv4 address) or null. */
  function validHost(h) {
    if (typeof h !== 'string' || !h || h.length > 253 || !HOST_RE.test(h)) return null;
    if (/^\d+$/.test(h.slice(h.lastIndexOf('.') + 1))) return null;
    return h;
  }

  /**
   * The host of a top-level page address that the shield checks: http(s) only, lowercase, no
   * user info or port; null for every other scheme, IP addresses and malformed addresses.
   * (Chrome reports tab URLs in canonical form: lowercase punycode host.)
   */
  function webHost(url) {
    if (typeof url !== 'string' || url.length > MAX_URL) return null;
    var m = /^https?:\/\/([^/?#\\]*)/.exec(url);
    if (!m) return null;
    var auth = m[1];
    auth = auth.slice(auth.lastIndexOf('@') + 1);
    if (auth.charAt(0) === '[') return null;               // IPv6 literal
    auth = auth.replace(/:\d*$/, '').toLowerCase();
    if (auth.charAt(auth.length - 1) === '.') auth = auth.slice(0, -1);
    return validHost(auth);
  }

  function covers(entry, host) {
    return host === entry || (host.length > entry.length && host.slice(-(entry.length + 1)) === '.' + entry);
  }

  function cleanAllow(list) {
    var seen = {}, out = [];
    (Array.isArray(list) ? list : []).forEach(function (x) {
      var h = validHost(typeof x === 'string' ? x.toLowerCase() : null);
      if (h && !seen[h]) { seen[h] = true; out.push(h); }
    });
    out.sort();
    return out.slice(0, MAX_ALLOW);
  }

  function isAllowed(host, list) {
    if (!host || !Array.isArray(list)) return false;
    for (var i = 0; i < list.length; i++) if (typeof list[i] === 'string' && covers(list[i], host)) return true;
    return false;
  }

  /** The allow list with `entry` added (unchanged when the entry is invalid or covered). */
  function addAllow(list, entry) {
    var cur = cleanAllow(list);
    var h = validHost(entry);
    if (!h || isAllowed(h, cur)) return cur;
    if (cur.length >= MAX_ALLOW) cur = cur.slice(1);       // drop the alphabetically first one
    return cleanAllow(cur.concat([h]));
  }

  /**
   * What to do with a top-level page address: null (not checked: not http(s), allowed, shield
   * off) or { host } to look up. `allow` is the stored allow list.
   */
  function shouldCheck(url, allow) {
    var host = webHost(url);
    if (!host || isAllowed(host, allow)) return null;
    return { host: host };
  }

  /**
   * chrome-extension://<id>/src/warning/warning.html?u=<page address>&m=<listed name>, plus
   * &k=l for a lookalike warning (kind 'lookalike'; m is then the site's registrable domain).
   */
  function warningUrl(pageBase, url, entry, kind) {
    return pageBase + '?u=' + encodeURIComponent(url) + '&m=' + encodeURIComponent(entry) + (kind === 'lookalike' ? '&k=l' : '');
  }

  /**
   * The warning page's query string -> { url, host, entry, kind } or null. The address must be
   * http(s) with a valid host, and the listed name must be that host or one of its parents;
   * kind is 'phishing' (no k) or 'lookalike' (k=l).
   */
  function parseWarning(search) {
    if (typeof search !== 'string') return null;
    var q = search.charAt(0) === '?' ? search.slice(1) : search;
    var params = {};
    q.split('&').forEach(function (pair) {
      var i = pair.indexOf('=');
      if (i <= 0) return;
      var k = pair.slice(0, i);
      if (k !== 'u' && k !== 'm' && k !== 'k' || Object.prototype.hasOwnProperty.call(params, k)) { params.bad = true; return; }
      try { params[k] = decodeURIComponent(pair.slice(i + 1)); } catch (e) { params.bad = true; }
    });
    if (params.bad || typeof params.u !== 'string' || typeof params.m !== 'string') return null;
    if (params.k !== undefined && !Object.prototype.hasOwnProperty.call(KINDS, params.k)) return null;
    var host = webHost(params.u);
    var entry = validHost(params.m);
    if (!host || !entry || !covers(entry, host)) return null;
    return { url: params.u, host: host, entry: entry, kind: KINDS[params.k || 'p'] };
  }

  ns.scamShield = {
    STORAGE_KEY: STORAGE_KEY,
    ALLOW_KEY: ALLOW_KEY,
    ALLOW_LOOK_KEY: ALLOW_LOOK_KEY,
    DATA_PATH: DATA_PATH,
    PAGE_PATH: PAGE_PATH,
    MAX_ALLOW: MAX_ALLOW,
    SOURCES: SOURCES,
    SCRIPT_PREFIX: SCRIPT_PREFIX,
    defaults: defaults,
    masterOn: masterOn,
    scriptPlan: scriptPlan,
    normalize: normalize,
    phishingOn: phishingOn,
    lookalikeOn: lookalikeOn,
    validHost: validHost,
    webHost: webHost,
    covers: covers,
    cleanAllow: cleanAllow,
    isAllowed: isAllowed,
    addAllow: addAllow,
    shouldCheck: shouldCheck,
    warningUrl: warningUrl,
    parseWarning: parseWarning
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
