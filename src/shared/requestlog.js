/*
 * "What was blocked on this tab" (options page, #sec-log): turns Chrome's declarativeNetRequest
 * match records into plain-language rows. Pure functions (no chrome.*, no DOM), used by
 * src/options/requestlog.js, src/background/requestlog.js and the jsc tests. Loaded after
 * src/shared/blocking.js and src/shared/sitemodes.js.
 *
 * Sources of match records, both kept on this device only:
 *  - chrome.declarativeNetRequest.getMatchedRules({ tabId, minTimeStamp }) (the
 *    declarativeNetRequestFeedback permission): { rule: { ruleId, rulesetId }, tabId, timeStamp }.
 *    No request address; the rule itself is looked up in our rules/<rulesetId>.json, or with
 *    getDynamicRules for updated lists, and described.
 *  - chrome.declarativeNetRequest.onRuleMatchedDebug, which Chrome offers only to unpacked
 *    (developer) installs: { request: { url, type, initiator, tabId, ... }, rule }. The background
 *    keeps the latest MAX_DEBUG per tab in chrome.storage.session (cleared with the tab), so the
 *    log can also show the address of each request.
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__ = root.__TAS__ || {};
  var B = ns.blocking;
  var SM = ns.siteModes;

  var DEBUG_PREFIX = 'rlog:';
  var MAX_DEBUG = 300;
  var MAX_ROWS = 500;
  var MAX_URL = 300;

  // Plain-language names of our rulesets (manifest.json declarative_net_request).
  var FIXED = {
    ads_curated: 'AdBrake ad-server list',
    ads_surrogates: 'AdBrake script stand-ins (ads)',
    privacy_curated: 'AdBrake tracker list',
    privacy_surrogates: 'AdBrake script stand-ins (trackers)',
    youtube: 'AdBrake YouTube rules',
    cookie_strip: 'AdBrake tracking-cookie rules',
    removeparam: 'AdBrake tracking-parameter rules',
    unwrap: 'AdBrake link unwrapping',
    gpc: 'Global Privacy Control',
    client_ads: 'AdBrake Twitch rules',
    trackers: 'AdBrake Twitch tracker rules'
  };
  var LISTS = { ads: 'EasyList (ads)', privacy: 'EasyPrivacy (trackers)', cookies: 'EasyList Cookie List' };
  var DYNAMIC = { ads: 'EasyList (ads), updated', trackers: 'EasyPrivacy (trackers), updated', hideCookieBanners: 'EasyList Cookie List, updated' };

  var TYPES = {
    main_frame: 'page', sub_frame: 'frame', stylesheet: 'style sheet', script: 'script', image: 'image',
    font: 'font', object: 'plug-in', xmlhttprequest: 'data request', ping: 'ping', csp_report: 'CSP report',
    media: 'media', websocket: 'web socket', webtransport: 'web transport', webbundle: 'web bundle', other: 'other'
  };

  /** Plain-language source of a matched rule. */
  function sourceName(rulesetId, ruleId) {
    if (rulesetId === '_dynamic') {
      if (ruleId === B.ALLOWLIST_RULE_ID) return 'Your allowlist (blocking off on this site)';
      if (SM && ruleId === SM.LIGHT_RULE_ID) return 'Adblock-wall mode for this site';
      var f = B.dynamicFeature(ruleId);
      return f ? DYNAMIC[f] : 'AdBrake (dynamic rule)';
    }
    if (rulesetId === '_session') return 'AdBrake (session rule)';
    if (Object.prototype.hasOwnProperty.call(FIXED, rulesetId)) return FIXED[rulesetId];
    var m = /^(ads|privacy|cookies)_\d+$/.exec(String(rulesetId || ''));
    if (m) return LISTS[m[1]];
    return 'AdBrake (' + String(rulesetId || 'unknown') + ')';
  }

  /** What the rule did, in a word or three. rule may be null (not looked up). */
  function actionText(rule, rulesetId) {
    var a = rule && rule.action;
    var t = a && a.type;
    if (!t) {
      if (rulesetId === 'cookie_strip') return 'Cookies removed';
      if (rulesetId === 'removeparam') return 'Address cleaned';
      if (rulesetId === 'unwrap') return 'Opened directly';
      if (rulesetId === 'gpc') return 'Privacy signal sent';
      if (/_surrogates$/.test(String(rulesetId))) return 'Replaced';
      return 'Blocked';
    }
    if (t === 'block') return 'Blocked';
    if (t === 'allow' || t === 'allowAllRequests') return 'Allowed';
    if (t === 'upgradeScheme') return 'Upgraded to HTTPS';
    if (t === 'redirect') {
      var r = a.redirect || {};
      if (r.extensionPath) return 'Replaced';
      if (r.transform && r.transform.queryTransform) return 'Address cleaned';
      return 'Redirected';
    }
    if (t === 'modifyHeaders') {
      var req = a.requestHeaders || [], res = a.responseHeaders || [];
      var cookie = req.concat(res).some(function (h) { return /^(set-)?cookie$/i.test(h && h.header); });
      if (cookie) return 'Cookies removed';
      if (req.some(function (h) { return /^sec-gpc$/i.test(h && h.header); })) return 'Privacy signal sent';
      return 'Headers changed';
    }
    return String(t);
  }

  function listText(list, max) {
    var l = (list || []).filter(function (x) { return typeof x === 'string'; });
    if (l.length <= max) return l.join(', ');
    var more = l.length - max;
    return l.slice(0, max).join(', ') + ' and ' + more + ' more';
  }

  /**
   * The rule's condition in plain language, e.g. 'requests to doubleclick.net (scripts) from
   * other sites'. `host` (optional): the request's host, to name the listed domain that matched.
   */
  function ruleText(rule, host) {
    var c = rule && rule.condition;
    if (!c) return '';
    var parts = [];
    if (Array.isArray(c.requestDomains) && c.requestDomains.length) {
      var hit = null;
      if (host) {
        var h = String(host).toLowerCase();
        c.requestDomains.forEach(function (d) {
          if (!hit && (h === d || h.slice(-(d.length + 1)) === '.' + d)) hit = d;
        });
      }
      parts.push(hit ? 'requests to ' + hit + (c.requestDomains.length > 1 ? ' (one of ' + c.requestDomains.length + ' listed sites)' : '')
        : 'requests to ' + listText(c.requestDomains, 3));
    }
    if (c.urlFilter) parts.push('addresses matching ' + JSON.stringify(String(c.urlFilter).slice(0, 160)));
    if (c.regexFilter) parts.push('addresses matching a pattern');
    if (Array.isArray(c.resourceTypes) && c.resourceTypes.length && c.resourceTypes.length < 6) {
      parts.push('(' + c.resourceTypes.map(function (t) { return TYPES[t] || t; }).join(', ') + ')');
    }
    if (c.domainType === 'thirdParty') parts.push('from other sites');
    else if (c.domainType === 'firstParty') parts.push('from the same site');
    if (Array.isArray(c.initiatorDomains) && c.initiatorDomains.length) parts.push('on ' + listText(c.initiatorDomains, 3));
    if (Array.isArray(c.excludedInitiatorDomains) && c.excludedInitiatorDomains.length) parts.push('except on ' + listText(c.excludedInitiatorDomains, 2));
    if (!parts.length) parts.push('every matching request');
    return parts.join(' ');
  }

  function hostOf(url) {
    var m = /^[a-z][a-z0-9+.-]*:\/\/([^/:?#@]+)/i.exec(String(url || ''));
    return m ? m[1].toLowerCase() : '';
  }

  /** Request address shortened for display (query string dropped, length capped). */
  function shortUrl(url) {
    var u = String(url || '');
    var q = u.search(/[?#]/);
    if (q !== -1) u = u.slice(0, q) + (u.charAt(q) === '?' ? '?…' : '');
    return u.length > MAX_URL ? u.slice(0, MAX_URL) + '…' : u;
  }

  function key(rulesetId, ruleId) { return String(rulesetId) + '#' + ruleId; }

  /**
   * Rows for the log, newest first, at most MAX_ROWS.
   * infos: getMatchedRules().rulesMatchedInfo; debug: stored onRuleMatchedDebug records
   * ({ t, url, type, rulesetId, ruleId }); rules: { 'rulesetId#ruleId': rule } looked up so far.
   * When debug records exist they are used (they carry the address); otherwise the infos.
   * Row: { t, what, action, source, rule, rulesetId, ruleId }.
   */
  function rows(infos, debug, rules) {
    var lookup = rules || {};
    var out = [];
    var useDebug = Array.isArray(debug) && debug.length > 0;
    (useDebug ? debug : (infos || [])).forEach(function (x) {
      var rs = useDebug ? x.rulesetId : x && x.rule && x.rule.rulesetId;
      var id = useDebug ? x.ruleId : x && x.rule && x.rule.ruleId;
      if (typeof id !== 'number' || typeof rs !== 'string') return;
      var rule = lookup[key(rs, id)] || null;
      var url = useDebug ? x.url : '';
      out.push({
        t: useDebug ? x.t : x.timeStamp,
        what: url ? shortUrl(url) + (x.type ? ' (' + (TYPES[x.type] || x.type) + ')' : '') : '',
        action: actionText(rule, rs),
        source: sourceName(rs, id),
        rule: ruleText(rule, hostOf(url)),
        rulesetId: rs,
        ruleId: id
      });
    });
    out.sort(function (a, b) { return (b.t || 0) - (a.t || 0); });
    return out.slice(0, MAX_ROWS);
  }

  /** { rulesetId: [ruleIds] } still to look up (rows without a rule text). */
  function missing(infos, debug, rules) {
    var lookup = rules || {}, want = {};
    var useDebug = Array.isArray(debug) && debug.length > 0;
    (useDebug ? debug : (infos || [])).forEach(function (x) {
      var rs = useDebug ? x.rulesetId : x && x.rule && x.rule.rulesetId;
      var id = useDebug ? x.ruleId : x && x.rule && x.rule.ruleId;
      if (typeof id !== 'number' || typeof rs !== 'string' || lookup[key(rs, id)]) return;
      var l = want[rs] = want[rs] || [];
      if (l.indexOf(id) === -1) l.push(id);
    });
    return want;
  }

  /** Short summary: { blocked, other } counts of the rows. */
  function summary(list) {
    var s = { blocked: 0, other: 0 };
    (list || []).forEach(function (r) { if (r.action === 'Blocked') s.blocked++; else s.other++; });
    return s;
  }

  /** One onRuleMatchedDebug event -> the record we keep, or null. */
  function debugRecord(info, now) {
    var req = info && info.request, rule = info && info.rule;
    if (!req || !rule || typeof req.tabId !== 'number' || req.tabId < 0) return null;
    if (typeof rule.ruleId !== 'number' || typeof rule.rulesetId !== 'string') return null;
    return {
      tabId: req.tabId,
      rec: { t: now, url: shortUrl(req.url), type: typeof req.type === 'string' ? req.type : '', rulesetId: rule.rulesetId, ruleId: rule.ruleId }
    };
  }

  /** Append records to a stored list, keeping the newest MAX_DEBUG. */
  function appendDebug(list, recs) {
    var l = (Array.isArray(list) ? list : []).concat(recs || []);
    return l.length > MAX_DEBUG ? l.slice(l.length - MAX_DEBUG) : l;
  }

  /** Ruleset ids we may fetch as rules/<id>.json (only names from manifest.json). */
  function fetchablePath(rulesetId, manifestIds) {
    if (!/^[a-z0-9_]+$/.test(String(rulesetId)) || (manifestIds || []).indexOf(rulesetId) === -1) return null;
    return 'rules/' + rulesetId + '.json';
  }

  ns.requestLog = {
    DEBUG_PREFIX: DEBUG_PREFIX,
    MAX_DEBUG: MAX_DEBUG,
    MAX_ROWS: MAX_ROWS,
    sourceName: sourceName,
    actionText: actionText,
    ruleText: ruleText,
    shortUrl: shortUrl,
    key: key,
    rows: rows,
    missing: missing,
    summary: summary,
    debugRecord: debugRecord,
    appendDebug: appendDebug,
    fetchablePath: fetchablePath
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
