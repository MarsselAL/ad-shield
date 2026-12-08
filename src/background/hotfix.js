/*
 * Signed hotfix channel (docs/HOTFIX.md). Loaded by service-worker.js with importScripts after
 * src/shared/hotfix.js, general.js and updater.js.
 *
 *  - Network: GET config.hotfix.revokeUrl, then config.hotfix.url (https only, credentials
 *    omitted, no cache, size cap, 30 s timeout; updater.download). Every config.hotfix.checkHours
 *    (chrome.alarms) while the extension is on and "Update filter lists automatically" is on.
 *    Nothing is sent. The URLs are this repo's GitHub Pages (docs/hotfix/); HTTP 404 on a file
 *    means "not published" (no hotfix, packaged data). A URL on a host ending in .invalid would
 *    switch the channel off: no alarm, no request.
 *  - Trust: an Ed25519 signature (WebCrypto) over the exact payload string, by a key packaged in
 *    config.hotfix.publicKeys, checked before the payload is parsed. Chrome without Ed25519 in
 *    WebCrypto (before about 137): the channel is off, packaged data only.
 *  - State (chrome.storage.local "hotfixState", src/shared/hotfix.js): highest accepted seqs
 *    (never lowered), revokeAllBelow, kill switch, revoked key ids. "hotfixData": the active
 *    hotfix (signed envelope + validated patches).
 *  - Applied today: the networkRules patch, as dynamic DNR block rules in ids 4000001..4000999
 *    through general.js's DNR queue, only while the extension and "Ads" are on. twitchConfig,
 *    scriptletArgs and selectors are validated and stored only (page-side consumption is not
 *    wired; docs/HOTFIX.md says why).
 *  - Any failure keeps the last good hotfix while it is valid; an expired, revoked, corrupt or
 *    no longer matching hotfix is dropped (its rules removed): back to packaged data.
 */
/* global chrome */
(function () {
  'use strict';
  var ns = self.__TAS__;
  var H = ns.hotfix;
  var S = ns.settings;
  var B = ns.blocking;
  var G = ns.general;
  var U = ns.updater;
  var CFG = (ns.config && ns.config.hotfix) || {};
  var log = ns.createLogger('hotfix', function () { return false; });
  var ALARM_CHECK = 'as-hotfix-check';
  var ALARM_EXPIRE = 'as-hotfix-expire';
  var TIMEOUT_MS = 30000;
  var REVOKE_FILE_BYTES = 32 * 1024;
  var ops = Promise.resolve();
  var verifier = webCryptoVerify;
  var scriptletsP = null;

  function serial(fn) {
    var p = ops.then(fn, fn);
    ops = p.catch(function () {});
    return p;
  }

  // ---------------------------------------------------------------- signature
  /** Resolves true / false; rejects when this browser cannot check Ed25519 (channel off). */
  function webCryptoVerify(pubB64, payloadStr, sigB64) {
    var subtle = self.crypto && self.crypto.subtle;
    if (!subtle || typeof subtle.importKey !== 'function') return Promise.reject(new Error('no WebCrypto'));
    var pub = H.base64Decode(pubB64), sig = H.base64Decode(sigB64);
    if (!pub || pub.length !== 32 || !sig) return Promise.resolve(false);
    var data = typeof TextEncoder === 'function' ? new TextEncoder().encode(payloadStr) : H.utf8Bytes(payloadStr);
    return Promise.resolve().then(function () {
      return subtle.importKey('raw', pub, { name: 'Ed25519' }, false, ['verify']);
    }).then(function (key) {
      return subtle.verify({ name: 'Ed25519' }, key, sig, data);
    }).then(function (ok) { return ok === true; });
  }

  /** env: { payload, sig, kid }. Resolves null (valid), { error } or { error, off: true }. */
  function verifyEnvelope(env, state) {
    var ke = H.kidUsable(state, env.kid, CFG.publicKeys);
    if (ke) return Promise.resolve({ error: ke });
    var p;
    try { p = Promise.resolve(verifier(CFG.publicKeys[env.kid], env.payload, env.sig)); } catch (e) { p = Promise.reject(e); }
    return p.then(function (ok) {
      return ok ? null : { error: 'bad signature' };
    }, function (e) {
      return { error: 'this browser cannot check Ed25519 signatures (' + ((e && e.message) || e) + '); hotfixes are off', off: true };
    });
  }

  // ---------------------------------------------------------------- state
  function channelConfigured() {
    var keys = CFG.publicKeys && typeof CFG.publicKeys === 'object' ? Object.keys(CFG.publicKeys) : [];
    return H.urlUsable(CFG.url) && H.urlUsable(CFG.revokeUrl) && keys.length > 0;
  }

  function readAll() {
    return chrome.storage.local.get([S.STORAGE_KEY, B.STORAGE_KEY, H.STATE_KEY, H.DATA_KEY]).then(function (r) {
      return {
        settings: S.normalize(r[S.STORAGE_KEY]),
        blocking: B.normalize(r[B.STORAGE_KEY]),
        state: H.normalizeState(r[H.STATE_KEY]),
        active: r[H.DATA_KEY] === undefined ? null : r[H.DATA_KEY]
      };
    });
  }

  function packagedScriptlets() {
    if (!scriptletsP) {
      scriptletsP = fetch(chrome.runtime.getURL('rules/scriptlets.json')).then(function (r) { return r.json(); });
      scriptletsP.catch(function () { scriptletsP = null; });
    }
    return scriptletsP;
  }

  function extensionVersion() {
    try { return chrome.runtime.getManifest().version; } catch (e) { return ns.config.version; }
  }

  /** Context of the payload checks: now, this version, packaged config and scriptlet table. */
  function context() {
    return packagedScriptlets().then(function (t) {
      return { now: Date.now(), version: extensionVersion(), config: ns.config, scriptlets: t };
    });
  }

  function saveState(state, extra) {
    var o = {};
    o[H.STATE_KEY] = state;
    Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
    return chrome.storage.local.set(o);
  }

  function rulesWanted(active, c) {
    if (!active || !active.patches || c.settings.enabled === false || !c.blocking.ads) return [];
    return H.networkRulesToDnr(active.patches.networkRules);
  }

  /** Installed hotfix rules := the active hotfix's (one atomic call, in general.js's DNR queue). */
  function syncRules(active, c) {
    var want = rulesWanted(active, c);
    var dnr = chrome.declarativeNetRequest;
    return G.enqueue(function () {
      return dnr.getDynamicRules().then(function (cur) {
        var have = (cur || []).filter(function (r) { return H.isHotfixRuleId(r.id); });
        have.sort(function (a, b) { return a.id - b.id; });
        if (JSON.stringify(have) === JSON.stringify(want)) return undefined;
        return dnr.updateDynamicRules({ removeRuleIds: have.map(function (r) { return r.id; }), addRules: want });
      });
    });
  }

  function armExpiry(active) {
    if (!chrome.alarms) return undefined;
    var t = active && Date.parse(active.expires);
    if (!t || isNaN(t)) return chrome.alarms.clear(ALARM_EXPIRE);
    chrome.alarms.create(ALARM_EXPIRE, { when: t + 1000 });
    return undefined;
  }

  /** Back to packaged data: the active hotfix and its rules go; the seqs stay. */
  function drop(c, reason) {
    log.warn('hotfix dropped:', reason);
    c.state.active = null;
    return chrome.storage.local.remove(H.DATA_KEY).then(function () {
      return saveState(c.state);
    }).then(function () {
      c.active = null;
      return syncRules(null, c).catch(function (e) { log.error('hotfix rules not removed', e && e.message); });
    }).then(function () { return armExpiry(null); });
  }

  /**
   * Checks the stored hotfix (expiry, version, packaged scriptlets, revokes; with full also the
   * signature again) and brings the installed rules in line. Drops anything not usable.
   */
  function maintain(full) {
    return serial(function () {
      return readAll().then(function (c) {
        if (c.active === null) {
          return syncRules(null, c).then(function () { return armExpiry(null); });
        }
        return context().then(function (ctx) {
          var why = H.activeError(c.state, c.active, ctx, CFG.publicKeys);
          if (why) return drop(c, why);
          var p = full ? verifyEnvelope(c.active.envelope, c.state) : Promise.resolve(null);
          return p.then(function (bad) {
            if (bad) return drop(c, bad.error);
            return syncRules(c.active, c).then(function () { return armExpiry(c.active); }, function (e) {
              return drop(c, 'Chrome refused the hotfix rules (' + (e && e.message) + ')');
            });
          });
        }, function (e) {
          return drop(c, 'packaged scriptlet table not readable (' + (e && e.message) + ')');
        });
      });
    }).catch(function (e) { log.warn('hotfix maintenance failed', e && e.message); });
  }

  // ---------------------------------------------------------------- check
  /** The file at url, or null when it is not published (HTTP 404). */
  function fetchFile(url, maxBytes) {
    return U.download(url, { maxBytes: maxBytes, timeoutMs: TIMEOUT_MS }).then(null, function (e) {
      if (e && e.status === 404) return null;
      throw e;
    });
  }

  function check() {
    return serial(function () {
      if (!channelConfigured()) return { ok: false, off: true, message: 'Hotfix channel not configured (placeholder URL).' };
      var c, ctx;
      return readAll().then(function (res) {
        c = res;
        if (c.settings.enabled === false || !c.blocking.autoUpdateLists) return { ok: false, off: true, message: 'Automatic updates are off.' };
        return context().then(function (x) { ctx = x; return revokeStep(); });
      }).catch(function (e) {
        return { ok: false, message: 'Hotfix check failed: ' + ((e && e.message) || e) };
      }).then(function (result) {
        if (!c || result.off) return result;
        // Whatever happened, a stored hotfix that is no longer valid goes.
        var p = c.active && ctx ? (function () {
          var why = H.activeError(c.state, c.active, ctx, CFG.publicKeys);
          return why ? drop(c, why) : undefined;
        })() : undefined;
        return Promise.resolve(p).then(function () {
          c.state.lastCheck = Date.now();
          c.state.lastResult = { ok: !!result.ok, message: result.message, at: c.state.lastCheck };
          return saveState(c.state);
        }).then(function () { return result; });
      });

      function revokeStep() {
        return fetchFile(CFG.revokeUrl, REVOKE_FILE_BYTES).then(function (text) {
          if (text === null) return hotfixStep();
          var pe = H.parseEnvelope(text, H.MAX_REVOKE_BYTES);
          if (pe.error) return { ok: false, message: 'Revoke file rejected: ' + pe.error };
          return verifyEnvelope(pe.envelope, c.state).then(function (bad) {
            if (bad) return { ok: false, off: !!bad.off, message: 'Revoke file rejected: ' + bad.error };
            var pp = H.parsePayload(pe.envelope.payload);
            if (pp.error) return { ok: false, message: 'Revoke file rejected: ' + pp.error };
            var r = H.applyRevoke(c.state, pp.value, ctx);
            if (r.error) return { ok: false, message: 'Revoke file rejected: ' + r.error };
            var p = Promise.resolve();
            if (r.state) {
              c.state = r.state;
              p = saveState(c.state);
            }
            return p.then(function () {
              // A hotfix this revoke covers goes now, before anything else is fetched.
              var why = c.active ? H.activeError(c.state, c.active, ctx, CFG.publicKeys) : null;
              return why ? drop(c, why) : undefined;
            }).then(function () {
              if (c.state.killSwitch) {
                var d = c.active ? drop(c, 'kill switch') : Promise.resolve();
                return d.then(function () { return { ok: true, message: 'Hotfix channel switched off by the revoke file.' }; });
              }
              return hotfixStep();
            });
          });
        }, function (e) {
          // Not reachable (other than 404): no hotfix is taken this time either.
          return { ok: false, message: 'Revoke file not downloaded (' + e.message + '); the hotfix in use was kept.' };
        });
      }

      function hotfixStep() {
        return fetchFile(CFG.url, H.MAX_FILE_BYTES).then(function (text) {
          if (text === null) return { ok: true, message: 'No hotfix published.' };
          var pe = H.parseEnvelope(text, H.MAX_PAYLOAD_BYTES);
          if (pe.error) return { ok: false, message: 'Hotfix rejected: ' + pe.error };
          return verifyEnvelope(pe.envelope, c.state).then(function (bad) {
            if (bad) return { ok: false, off: !!bad.off, message: 'Hotfix rejected: ' + bad.error };
            var a = H.acceptHotfix(c.state, pe.envelope.payload, c.active, ctx);
            if (a.unchanged) return { ok: true, message: 'Hotfix ' + c.active.seq + ' already in use.' };
            if (a.error) return { ok: false, message: 'Hotfix rejected: ' + a.error };
            return install(H.activeRecord(pe.envelope, a.value, Date.now()));
          });
        }, function (e) {
          return { ok: false, message: 'Hotfix not downloaded (' + e.message + '); the hotfix in use was kept.' };
        });
      }

      function install(record) {
        c.state.hotfixSeq = record.seq; // raised for good: a rollback never lowers it (replay protection)
        c.state.active = { seq: record.seq, expires: record.expires };
        var extra = {};
        extra[H.DATA_KEY] = record;
        return saveState(c.state, extra).then(function () {
          c.active = record;
          return syncRules(record, c);
        }).then(function () {
          armExpiry(record);
          log.info('hotfix', record.seq, 'in use');
          return { ok: true, message: 'Hotfix ' + record.seq + ' in use.' };
        }, function (e) {
          var msg = 'Chrome refused the hotfix rules (' + ((e && e.message) || e) + '); back to the built-in data.';
          return drop(c, msg).then(function () { return { ok: false, message: msg }; });
        });
      }
    });
  }

  // ---------------------------------------------------------------- scheduling
  /** Check alarm while the channel is configured and automatic updates are on; none otherwise. */
  function schedule() {
    if (!chrome.alarms) return Promise.resolve();
    return readAll().then(function (c) {
      // Kept while the kill switch is on: only a later revoke file can switch the channel back on.
      var on = channelConfigured() && c.settings.enabled !== false && c.blocking.autoUpdateLists;
      if (!on) return chrome.alarms.clear(ALARM_CHECK);
      var hours = typeof CFG.checkHours === 'number' && CFG.checkHours >= 1 ? CFG.checkHours : 6;
      return chrome.alarms.get(ALARM_CHECK).then(function (a) {
        if (!a) chrome.alarms.create(ALARM_CHECK, { delayInMinutes: 1, periodInMinutes: hours * 60 });
      });
    }).catch(function (e) { log.warn('hotfix schedule failed', e && e.message); });
  }

  function onAlarm(alarm) {
    if (!alarm) return undefined;
    if (alarm.name === ALARM_EXPIRE) return maintain(false);
    if (alarm.name !== ALARM_CHECK) return undefined;
    // With the kill switch on, check() fetches only the revoke file.
    return check().catch(function (e) { log.warn('hotfix check failed', e && e.message); });
  }

  function onInstalled() {
    // After an extension update: the stored hotfix against the new version and scriptlet table.
    scriptletsP = null;
    return maintain(true).then(schedule);
  }

  function status() {
    return readAll().then(function (c) {
      return {
        configured: channelConfigured(), state: c.state,
        active: c.active ? { seq: c.active.seq, expires: c.active.expires, note: c.active.note, patches: Object.keys(c.active.patches || {}) } : null
      };
    });
  }

  if (chrome.alarms) chrome.alarms.onAlarm.addListener(onAlarm);
  chrome.runtime.onInstalled.addListener(function () { onInstalled(); });
  chrome.runtime.onStartup.addListener(function () { maintain(true).then(schedule); });
  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local' || !(changes[S.STORAGE_KEY] || changes[B.STORAGE_KEY])) return;
    schedule();
    // Extension or "Ads" switched: the hotfix rules follow.
    serial(function () { return readAll().then(function (c) { return syncRules(c.active, c); }); })
      .catch(function (e) { log.warn('hotfix rules not synced', e && e.message); });
  });

  // Every worker start: an active hotfix past its expiry goes at once (small read only).
  var startCheck = chrome.storage.local.get(H.STATE_KEY).then(function (r) {
    var s = H.normalizeState(r[H.STATE_KEY]);
    var t = s.active && Date.parse(s.active.expires);
    if (t && t <= Date.now()) return maintain(false);
    return undefined;
  }).catch(function () {});

  ns.hotfixChannel = {
    check: check, maintain: maintain, schedule: schedule, onAlarm: onAlarm, onInstalled: onInstalled, status: status,
    channelConfigured: channelConfigured, startCheck: startCheck, webCryptoVerify: webCryptoVerify,
    /** Tests only (jsc has no WebCrypto): fn(publicKeyB64, payloadString, sigB64) -> Promise<boolean>. */
    _setVerifier: function (fn) { verifier = fn || webCryptoVerify; },
    _setConfig: function (c) { CFG = c; }
  };
})();
