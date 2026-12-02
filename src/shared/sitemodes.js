/*
 * Per-site modes set from the popup's "This website" card. Pure functions (no chrome.*, no DOM),
 * used by the background (src/background/general.js), the popup and the jsc tests. Loaded after
 * src/shared/blocking.js (host helpers, allowlist).
 *
 * Storage: chrome.storage.local key "siteModes" = { light: ["example.com", ...],
 *                                                   pause: { "example.com": untilMs, ... } }.
 *  - Pause for a while ("Pause 1 hour"): the site is put on the ordinary allowlist (blocking
 *    "allowlist", so every part of AdBrake treats it as off, the Twitch module included) and
 *    pause[siteKey] records when to take it off again. The background removes expired pauses
 *    (alarm "as-unpause", and at start-up). A pause entry whose site is no longer on the
 *    allowlist (the user switched blocking back on) is dropped; one that the user turned into a
 *    permanent entry is removed with clearPause().
 *  - Adblock-wall mode ("This site shows an adblock wall"): network blocking is off on the site
 *    (one dynamic allowAllRequests rule, LIGHT_RULE_ID, for all such sites, like the allowlist
 *    rule), while element hiding (site and generic cosmetic CSS, My filters) and our page scripts
 *    stay. Many walls only check whether their ad / bait requests load.
 * Keys are siteKey(host) (no "www."); an entry covers its subdomains.
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__ = root.__TAS__ || {};
  var B = ns.blocking;

  var STORAGE_KEY = 'siteModes';
  var PAUSE_MS = 60 * 60 * 1000;
  var MAX_SITES = 1000;
  var MAX_PAUSE_MS = 7 * 24 * 60 * 60 * 1000;
  var LIGHT_RULE_ID = 2;            // dynamic rule id (ALLOWLIST_RULE_ID is 1; list rules from 1000001)
  var LIGHT_PRIORITY = 100;         // as the allowlist rule: above every static rule
  var ALARM = 'as-unpause';

  function covers(entry, host) {
    return host === entry || (host.length > entry.length && host.slice(-(entry.length + 1)) === '.' + entry);
  }

  function empty() { return { light: [], pause: {} }; }

  /** Stored (possibly corrupt) value -> { light: [sorted hosts], pause: { host: ms } }; never throws. */
  function normalize(stored) {
    var out = empty();
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return out;
    var seen = {};
    (Array.isArray(stored.light) ? stored.light : []).forEach(function (x) {
      var h = B.normalizeHost(x);
      if (h && !seen[h] && out.light.length < MAX_SITES) { seen[h] = true; out.light.push(h); }
    });
    out.light.sort();
    var p = stored.pause;
    if (p && typeof p === 'object' && !Array.isArray(p)) {
      Object.keys(p).sort().slice(0, MAX_SITES).forEach(function (k) {
        var h = B.normalizeHost(k), t = p[k];
        if (h && h === k && typeof t === 'number' && isFinite(t) && t > 0) out.pause[h] = t;
      });
    }
    return out;
  }

  function findCover(list, hostname) {
    var h = B.normalizeHost(hostname);
    if (!h) return null;
    for (var i = 0; i < list.length; i++) if (covers(list[i], h)) return list[i];
    return null;
  }

  /** Adblock-wall (network blocking off, hiding on) mode for this page host? */
  function isLight(hostname, modes) {
    return !!findCover(normalize(modes).light, hostname);
  }

  /** New modes with the adblock-wall mode on / off for the site of `hostname`. */
  function setLight(modes, hostname, on) {
    var m = normalize(modes);
    var h = B.normalizeHost(hostname);
    if (!h) return m;
    if (on) {
      if (!findCover(m.light, h)) m.light = m.light.concat([B.siteKey(h)]).sort();
    } else {
      m.light = m.light.filter(function (e) { return !covers(e, h); });
    }
    return m;
  }

  /** ms when the pause covering this host ends, or 0 (no pause, or already over at `now`). */
  function pausedUntil(hostname, modes, now) {
    var m = normalize(modes);
    var key = findCover(Object.keys(m.pause), hostname);
    var t = key ? m.pause[key] : 0;
    return t > (now || 0) ? t : 0;
  }

  /**
   * Pause blocking on the site of `hostname` for `ms` (default PAUSE_MS, at most a week).
   * Returns { allowlist, modes } to store together (blocking.allowlist and siteModes), or null for
   * a host that is not a web site.
   */
  function pause(allowlist, modes, hostname, ms, now) {
    var h = B.normalizeHost(hostname);
    if (!h) return null;
    var d = typeof ms === 'number' && ms > 0 ? Math.min(ms, MAX_PAUSE_MS) : PAUSE_MS;
    var m = normalize(modes);
    var list = B.setSiteAllowed(allowlist, h, true);
    // The allowlist entry that now covers the host (an existing parent entry, or siteKey(h)).
    var key = findCover(list, h);
    var wasPermanent = B.isAllowlisted(h, allowlist) && !findCover(Object.keys(m.pause), h);
    if (wasPermanent) return { allowlist: list, modes: m }; // already off for good: keep it so
    m.pause[key] = (now || 0) + d;
    return { allowlist: list, modes: m };
  }

  /** Drop the pause entries covering this host (blocking back on, or made permanent). */
  function clearPause(modes, hostname) {
    var m = normalize(modes);
    var h = B.normalizeHost(hostname);
    if (!h) return m;
    Object.keys(m.pause).forEach(function (k) { if (covers(k, h)) delete m.pause[k]; });
    return m;
  }

  /**
   * Expire pauses at `now`: their sites leave the allowlist; entries whose site is no longer on
   * the allowlist are dropped. Returns { allowlist, modes, changed }.
   */
  function expire(allowlist, modes, now) {
    var m = normalize(modes);
    var list = (Array.isArray(allowlist) ? allowlist : []).slice();
    var changed = false;
    Object.keys(m.pause).forEach(function (k) {
      if (list.indexOf(k) === -1) { delete m.pause[k]; changed = true; return; }
      if (m.pause[k] <= now) {
        list = list.filter(function (e) { return e !== k; });
        delete m.pause[k];
        changed = true;
      }
    });
    return { allowlist: list, modes: m, changed: changed };
  }

  /** Earliest pause end (ms), or 0 when nothing is paused. */
  function nextExpiry(modes) {
    var m = normalize(modes), t = 0;
    Object.keys(m.pause).forEach(function (k) { if (!t || m.pause[k] < t) t = m.pause[k]; });
    return t;
  }

  /** Dynamic rules for the adblock-wall sites: one allowAllRequests rule (main and sub frames). */
  function lightRules(masterEnabled, modes) {
    var l = normalize(modes).light;
    if (!masterEnabled || !l.length) return [];
    return [{
      id: LIGHT_RULE_ID,
      priority: LIGHT_PRIORITY,
      action: { type: 'allowAllRequests' },
      condition: { requestDomains: l, resourceTypes: ['main_frame', 'sub_frame'] }
    }];
  }

  ns.siteModes = {
    STORAGE_KEY: STORAGE_KEY,
    PAUSE_MS: PAUSE_MS,
    LIGHT_RULE_ID: LIGHT_RULE_ID,
    ALARM: ALARM,
    normalize: normalize,
    isLight: isLight,
    setLight: setLight,
    pausedUntil: pausedUntil,
    pause: pause,
    clearPause: clearPause,
    expire: expire,
    nextExpiry: nextExpiry,
    lightRules: lightRules
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
