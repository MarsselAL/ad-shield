/*
 * Weekly filter-list update. Loaded by service-worker.js with importScripts after blocking.js,
 * filterlist.js, lists.js and general.js.
 *
 *  - Network: GET the three public list URLs in lists.js (EasyList, EasyPrivacy, EasyList Cookie
 *    List; https only, credentials omitted, no cache, 15 MB cap, 60 s timeout). Only weekly
 *    (chrome.alarms) while "Update filter lists automatically" is on, or when the options page
 *    asks ("Update now"). Nothing else is requested or sent: no telemetry, no remote config.
 *  - Conversion: filterlist.convertLists, the JavaScript port of tools/filterlist.py.
 *  - All or nothing: the update is applied only when all three lists download, have a version
 *    header, give at least 60 % of the packaged rule count, are not older than the lists in use
 *    and at least one is newer, and all rules fit Chrome's dynamic rule limits. Otherwise the
 *    lists in use stay (the cosmetic data is merged from all three lists, so a partial update
 *    would mix list versions in site.json).
 *  - Install: general.installLists (one queue with the rest of the general blocker's DNR work):
 *    one atomic updateDynamicRules, then chrome.storage.local "listRules" / "listSite" / "lists".
 *  - Extension update: if a packaged list is newer than the updated one, back to the packaged lists.
 * Generic cosmetic CSS (rules/cosmetic/*.css, generic.json, generic_excepted.json) is not updated.
 */
/* global chrome */
(function () {
  'use strict';
  var ns = self.__TAS__;
  var S = ns.settings;
  var B = ns.blocking;
  var F = ns.filterlist;
  var L = ns.lists;
  var G = ns.general;
  var log = ns.createLogger('lists', function () { return false; });
  var ALARM_WEEKLY = 'as-lists-weekly';
  var ALARM_SOON = 'as-lists-soon';
  var OPTIONS_PAGE = 'src/options/options.html';
  var running = null;
  var ops = Promise.resolve();

  function serial(fn) {
    var p = ops.then(fn, fn);
    ops = p.catch(function () {});
    return p;
  }

  function packagedInfo() {
    return fetch(chrome.runtime.getURL('rules/build-info.json')).then(function (r) { return r.json(); });
  }
  function packagedJson(path) {
    return fetch(chrome.runtime.getURL(path)).then(function (r) { return r.json(); }).catch(function () { return null; });
  }

  function readAll() {
    return Promise.all([
      chrome.storage.local.get([L.META_KEY, S.STORAGE_KEY, B.STORAGE_KEY]),
      packagedInfo()
    ]).then(function (res) {
      return {
        meta: res[0][L.META_KEY] || null,
        settings: S.normalize(res[0][S.STORAGE_KEY]),
        blocking: B.normalize(res[0][B.STORAGE_KEY]),
        info: res[1],
        packaged: L.packagedLists(res[1])
      };
    });
  }

  function saveMeta(meta) {
    var o = {};
    o[L.META_KEY] = meta;
    return chrome.storage.local.set(o);
  }

  // ---------------------------------------------------------------- download
  /** Response body as text, at most max bytes (streamed when possible). */
  function readCapped(resp, max) {
    var len = Number(resp.headers && resp.headers.get && resp.headers.get('content-length'));
    if (len > max) return Promise.reject(new Error('larger than ' + max + ' bytes'));
    if (!resp.body || typeof resp.body.getReader !== 'function' || typeof TextDecoder !== 'function') {
      return resp.text().then(function (t) {
        if (t.length > max) throw new Error('larger than ' + max + ' bytes');
        return t;
      });
    }
    var reader = resp.body.getReader(), dec = new TextDecoder('utf-8'), parts = [], total = 0;
    function pump() {
      return reader.read().then(function (r) {
        if (r.done) { parts.push(dec.decode()); return parts.join(''); }
        total += r.value.byteLength;
        if (total > max) {
          try { reader.cancel(); } catch (e) { /* ignore */ }
          throw new Error('larger than ' + max + ' bytes');
        }
        parts.push(dec.decode(r.value, { stream: true }));
        return pump();
      });
    }
    return pump();
  }

  /**
   * GET a public https URL: credentials omitted, no cache, size cap, timeout. opts: { maxBytes,
   * timeoutMs, watchdog } (watchdog: { aborted, ctls: [] } of a whole update; its abort() stops
   * this download too). Rejects with an Error whose .status is the HTTP status when there was one.
   * Shared with src/background/hotfix.js (ns.updater.download).
   */
  function download(url, opts) {
    var o = opts || {};
    var max = o.maxBytes || L.MAX_BYTES;
    if (url.indexOf('https://') !== 0) return Promise.reject(new Error('not https'));
    if (o.watchdog && o.watchdog.aborted) return Promise.reject(new Error('timed out'));
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    if (ctl && o.watchdog) o.watchdog.ctls.push(ctl);
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, o.timeoutMs || L.TIMEOUT_MS);
    var fo = { credentials: 'omit', cache: 'no-cache', redirect: 'follow' };
    if (ctl) fo.signal = ctl.signal;
    return fetch(url, fo).then(function (resp) {
      if (resp.status !== 200) { var he = new Error('HTTP ' + resp.status); he.status = resp.status; throw he; }
      if (resp.url && resp.url.indexOf('https://') !== 0) throw new Error('redirected away from https');
      return readCapped(resp, max);
    }).then(function (text) {
      clearTimeout(timer);
      return text;
    }, function (e) {
      clearTimeout(timer);
      var err = new Error(e && e.name === 'AbortError' ? 'timed out' : (e && e.message) || String(e));
      if (e && e.status) err.status = e.status;
      throw err;
    });
  }

  /** Total deadline of one update (L.UPDATE_DEADLINE_MS): abort() stops every download. */
  function newWatchdog() {
    var w = { aborted: false, ctls: [] };
    w.abort = function () {
      w.aborted = true;
      w.ctls.forEach(function (c) { try { c.abort(); } catch (e) { /* ignore */ } });
    };
    return w;
  }

  // ---------------------------------------------------------------- update
  /** Drop regex rules this Chrome cannot compile (one bad rule would fail the whole update). */
  function dropUnsupportedRegex(rules) {
    var dnr = chrome.declarativeNetRequest;
    if (typeof dnr.isRegexSupported !== 'function') return Promise.resolve(rules);
    return Promise.all(rules.map(function (r) {
      var rx = r.condition && r.condition.regexFilter;
      if (!rx) return true;
      return dnr.isRegexSupported({ regex: rx, isCaseSensitive: !!r.condition.isUrlFilterCaseSensitive })
        .then(function (res) { return !!(res && res.isSupported); }, function () { return false; });
    })).then(function (keep) {
      return rules.filter(function (r, i) { return keep[i]; });
    });
  }

  /**
   * Rules other than the lists' that share Chrome's dynamic budget: the allowlist rule, the
   * site-mode rule and the hotfix channel's block rules (src/shared/hotfix.js).
   */
  function reservedRules() {
    return 2 + (ns.hotfix ? ns.hotfix.MAX_NETWORK_RULES : 0);
  }

  function setInstalling(on) {
    if (!on) return chrome.storage.local.remove(L.INSTALLING_KEY);
    var o = {};
    o[L.INSTALLING_KEY] = { at: Date.now() };
    return chrome.storage.local.set(o);
  }

  /** Back to the packaged lists after a failed or interrupted install (not queued: G.resetLists is). */
  function rollback(message) {
    return chrome.storage.local.get(L.META_KEY).then(function (r) {
      return G.resetLists(L.packagedMeta(r[L.META_KEY], Date.now(), message));
    }).then(function () { return setInstalling(false); }, function (e) {
      log.error('rollback to the built-in lists failed', e && e.message);
      return setInstalling(false);
    });
  }

  function update() {
    var now = Date.now();
    var dog = newWatchdog();
    var installing = false;
    var timer = null;
    var timedOut = new Promise(function (resolve) {
      timer = setTimeout(function () { dog.abort(); resolve(true); }, L.UPDATE_DEADLINE_MS);
    });
    var work = run().then(function (res) { clearTimeout(timer); return res; }, function (e) { clearTimeout(timer); throw e; });
    return Promise.race([work, timedOut.then(function () { return null; })]).then(function (res) {
      if (res) return res;
      log.warn('filter list update timed out');
      if (!installing) return finish(false, 'Update timed out; the lists in use were kept.', null);
      // An install is under way in general.js's queue: the reset queues behind it.
      return rollback('The update timed out while installing; back to the built-in lists.').then(function () {
        return { ok: false, message: 'Update timed out while installing; back to the built-in lists.', errors: null };
      });
    });

    function checkDog() {
      if (dog.aborted) throw new Error('timed out');
    }

    function run() {
      var ctx;
      return readAll().then(function (c) {
        ctx = c;
        var texts = {}, errors = {};
        return Promise.all(L.LISTS.map(function (l) {
          return download(l.url, { watchdog: dog }).then(function (t) { texts[l.key] = t; }, function (e) { errors[l.key] = 'download failed: ' + e.message; });
        })).then(function () {
          if (dog.aborted) return null;
          if (Object.keys(errors).length) return finish(false, 'Download failed; the lists in use were kept.', errors);
          var conv = F.convertLists(texts);
          var inUse = L.installedVersions(ctx.meta, ctx.packaged);
          var checks = {};
          L.LISTS.forEach(function (l) { checks[l.key] = L.checkList(conv.lists[l.key], ctx.packaged[l.key], inUse[l.key]); });
          var d = L.decide(checks);
          if (d.upToDate) return finish(true, 'Already up to date.', null);
          if (!d.apply) return finish(false, 'A list failed its checks; the lists in use were kept.', d.errors);
          var rules = {}, counts = {};
          return Promise.all(L.LISTS.map(function (l) {
            return dropUnsupportedRegex(L.toDynamic(conv.lists[l.key].rules, B.DYNAMIC_BASES[l.feature])).then(function (r) {
              rules[l.feature] = r;
              counts[l.feature] = r.length;
            });
          })).then(function () {
            checkDog();
            var bad = L.rulesError(rules, B.DYNAMIC_BASES, B.DYNAMIC_SPAN);
            if (bad) return finish(false, 'The new rules failed their checks (' + bad + '); the lists in use were kept.', null);
            var tooMany = L.fitCheck(rules, L.limitsFrom(chrome.declarativeNetRequest), reservedRules());
            if (tooMany) return finish(false, tooMany + '; the lists in use were kept.', null);
            return Promise.all([packagedJson('rules/cosmetic/generic.json'), packagedJson('rules/cosmetic/generic_excepted.json')]).then(function (pg) {
              checkDog();
              var site = L.addPackagedGenericExceptions(conv.site, pg[0], pg[1]);
              var siteBad = L.siteError(site);
              if (siteBad) return finish(false, 'The new site data failed its checks (' + siteBad + '); the lists in use were kept.', null);
              var meta = L.successMeta(conv, counts, now);
              installing = true;
              return setInstalling(true).then(function () {
                return G.installLists({ rules: rules, site: site, meta: meta });
              }).then(function () {
                return setInstalling(false).then(function () {
                  if (dog.aborted) return null; // the watchdog already rolled back (queued behind this install)
                  log.info('filter lists updated', JSON.stringify(counts));
                  return { ok: true, message: 'Updated.' };
                });
              }, function (e) {
                if (dog.aborted) return null;
                // Never a half state: back to the packaged lists.
                var msg = 'Chrome refused the rules (' + (e && e.message) + '); back to the built-in lists.';
                return rollback(msg).then(function () { return finish(false, msg, null); });
              });
            });
          });
        });
      }).catch(function (e) {
        if (dog.aborted) return null;
        return finish(false, 'Update failed: ' + ((e && e.message) || e), null);
      });
    }

    function finish(ok, message, errors) {
      return chrome.storage.local.get(L.META_KEY).then(function (r) {
        return saveMeta(L.checkedMeta(r[L.META_KEY], now, ok, message, errors));
      }).then(function () { return { ok: ok, message: message, errors: errors || null }; });
    }
  }

  /** One update at a time; a second request while one runs gets the same result. */
  function updateNow() {
    if (!running) {
      running = serial(update).then(function (res) { running = null; return res; }, function (e) { running = null; throw e; });
    }
    return running;
  }

  function reset(message) {
    return serial(function () {
      return chrome.storage.local.get(L.META_KEY).then(function (r) {
        return G.resetLists(L.packagedMeta(r[L.META_KEY], Date.now(), message));
      }).then(function () { return { ok: true, message: message }; });
    });
  }

  // ---------------------------------------------------------------- scheduling
  /** Weekly alarm while auto-update is on (no alarm at all when off); a check soon when one is due. */
  function schedule() {
    return readAll().then(function (c) {
      var auto = c.settings.enabled !== false && c.blocking.autoUpdateLists;
      if (!auto) return Promise.all([chrome.alarms.clear(ALARM_WEEKLY), chrome.alarms.clear(ALARM_SOON)]);
      return chrome.alarms.get(ALARM_WEEKLY).then(function (a) {
        if (!a) chrome.alarms.create(ALARM_WEEKLY, { delayInMinutes: 7 * 24 * 60, periodInMinutes: 7 * 24 * 60 });
        if (L.isDue(c.meta, c.packaged, Date.now())) chrome.alarms.create(ALARM_SOON, { delayInMinutes: 1 });
      });
    }).catch(function (e) { log.warn('schedule failed', e && e.message); });
  }

  function onAlarm(alarm) {
    if (!alarm || (alarm.name !== ALARM_WEEKLY && alarm.name !== ALARM_SOON)) return undefined;
    return readAll().then(function (c) {
      if (c.settings.enabled === false || !c.blocking.autoUpdateLists) return undefined;
      if (!L.isDue(c.meta, c.packaged, Date.now())) return undefined;
      return updateNow();
    }).catch(function (e) { log.warn('scheduled update failed', e && e.message); });
  }

  /**
   * Stored list state that cannot be used (an install cut short by a killed worker, or corrupt
   * storage) goes back to the packaged lists. full: also read the stored rules (start-up and
   * extension install / update); otherwise only the small marker and metadata (every worker start).
   */
  function checkStored(full) {
    var keys = full ? [L.INSTALLING_KEY, L.META_KEY, L.RULES_KEY, L.SITE_KEY] : [L.INSTALLING_KEY, L.META_KEY];
    return chrome.storage.local.get(keys).then(function (r) {
      var why = full ? L.storedStateError(r) : (r[L.INSTALLING_KEY] !== undefined ? 'an update was interrupted'
        : (r[L.META_KEY] !== undefined && (!r[L.META_KEY] || typeof r[L.META_KEY] !== 'object') ? 'list metadata is corrupt' : null));
      if (!why) return false;
      log.warn('back to the built-in lists:', why);
      return serial(function () { return rollback('Back to the built-in lists (' + why + ').'); }).then(function () { return true; });
    }).catch(function (e) { log.warn('list state check failed', e && e.message); return false; });
  }

  function onInstalled(details) {
    var p = checkStored(true);
    if (details && details.reason === 'update') {
      p = p.then(function (rolledBack) {
        if (rolledBack) return undefined;
        return readAll().then(function (c) {
          if (L.shouldRevert(c.meta, c.packaged)) return reset('The new version brings newer built-in lists.');
          return undefined;
        });
      });
    }
    return p.catch(function (e) { log.warn('post-update check failed', e && e.message); }).then(schedule);
  }

  function onStartup() {
    return checkStored(true).then(schedule);
  }

  // ---------------------------------------------------------------- messages (options page)
  function fromExtensionPage(sender) {
    if (!sender || sender.id !== chrome.runtime.id) return false;
    var url = String(sender.url || '');
    if (url.indexOf(chrome.runtime.getURL('')) !== 0) return false;
    return !sender.tab || url.indexOf(chrome.runtime.getURL(OPTIONS_PAGE)) === 0;
  }

  function status() {
    return readAll().then(function (c) {
      return {
        meta: c.meta,
        packaged: c.packaged,
        rows: L.statusRows(c.meta, c.packaged),
        running: !!running,
        autoUpdateLists: c.blocking.autoUpdateLists
      };
    });
  }

  var HANDLERS = {
    'as-lists-status': status,
    'as-lists-update-now': updateNow,
    'as-lists-reset': function () { return reset('Using the built-in lists.'); }
  };

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || typeof msg !== 'object' || !Object.prototype.hasOwnProperty.call(HANDLERS, msg.type)) return false;
    if (!fromExtensionPage(sender)) return false;
    HANDLERS[msg.type]().then(sendResponse, function (e) {
      sendResponse({ ok: false, message: (e && e.message) || String(e) });
    });
    return true;
  });

  if (chrome.alarms) chrome.alarms.onAlarm.addListener(onAlarm);
  chrome.runtime.onInstalled.addListener(onInstalled);
  chrome.runtime.onStartup.addListener(function () { onStartup(); });
  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area === 'local' && (changes[S.STORAGE_KEY] || changes[B.STORAGE_KEY])) schedule();
  });

  // Every worker start: an install cut short by a killed worker leaves its marker behind.
  var startCheck = checkStored(false);

  ns.updater = {
    updateNow: updateNow, reset: reset, schedule: schedule, onAlarm: onAlarm, onInstalled: onInstalled, onStartup: onStartup,
    status: status, fromExtensionPage: fromExtensionPage, download: download, checkStored: checkStored, startCheck: startCheck
  };
})();
