/*
 * Scam shield, run-time phishing check (service worker). Loaded by service-worker.js after
 * src/shared/phishset.js and src/shared/scamshield.js. No network requests: the list is the
 * packaged rules/phishing.bin (tools/build_phishing.py), read with fetch(chrome.runtime.getURL()).
 *
 * Trigger: chrome.tabs.onUpdated. No new permission: the address of a tab is visible to the
 * extension through its <all_urls> host permission. The listener looks at changeInfo.url and,
 * while the tab is loading, at tab.pendingUrl. Measured in headless Chrome (2026-12-06, a page
 * whose server answered after 1 s): the event came when the listed page committed, ~15 ms after
 * its response, and the tab showed the warning ~30 ms later; the listed page's HTML had started
 * to load, so it can run briefly. Catching it before its request is sent needs
 * webRequest.onBeforeRequest (the "webRequest" permission); webNavigation.onBeforeNavigate needs
 * a permission with an install warning; the content script general.js runs after commit too.
 *
 * On a hit for an http(s) top-level page (tab events are top-level only) the tab is sent to
 * src/warning/warning.html?u=<address>&m=<listed name>. Nothing is done while the shield, its
 * phishing check or the master switch is off: no lookup and no data load. The data is loaded
 * once per worker start, on the first page to check (a header and index parse, no decoding).
 *
 * Lookalike domains (src/shared/lookalike.js, loaded before this file): on the same trigger,
 * after the phishing list found nothing, a host made to look like a well-known brand's site
 * (pаypal.com, paypa1.com, metamask-verify.io, paypal.com.evil.xyz) is sent to the same page
 * with &k=l and its registrable domain as the name. Pure string checks, no data to load;
 * skipped while the lookalike switch, the shield or AdBrake is off, and for the sites in
 * "scamShieldAllowLook".
 *
 * In-page features (ClickFix guard, wallet warnings): their content scripts (src/shared/scamshield.js
 * scriptPlan, ids "ss-*") are registered with chrome.scripting.registerContentScripts while
 * they are on and unregistered when they, the shield or AdBrake are switched off; checked at
 * every worker start, on install and on every change of "scamShield" or "settings".
 *
 * Messages from the warning page (sender must be that page of this extension):
 *   ss-allow {entry, kind}  "Continue anyway": adds the listed name to chrome.storage.local
 *                     "scamShieldAllow", or "scamShieldAllowLook" for kind 'lookalike' (written
 *                     here only, so the next check already sees it)
 *   ss-back {entry}   "Go back": for 10 s, landing on that listed page again in this tab (the
 *                     history entry before the warning) goes back once more instead of warning;
 *                     with no page to go back to, the tab opens the new-tab page.
 */
/* global chrome */
(function () {
  'use strict';
  var ns = self.__TAS__;
  var SS = ns.scamShield;
  var PS = ns.phishSet;
  var LA = ns.lookalike || null;
  if (!SS || !PS || !chrome.tabs || !chrome.tabs.onUpdated) return;

  var SETTINGS_KEY = ns.settings ? ns.settings.STORAGE_KEY : 'settings';
  var BACK_MS = 10000;
  var REPEAT_MS = 2000;
  var NEW_TAB = 'chrome://newtab/';
  var log = ns.createLogger ? ns.createLogger('scam', function () { return !!(cache && cache.debug); }) : console;

  var cache = null;        // { on, look, allow, allowLook, debug }
  var cacheP = null;
  var dataP = null;
  var recent = {};         // tabId -> { url, at }: the same address reported twice in a row
  var backing = {};        // tabId -> { entry, until }

  function readState() {
    if (!cacheP) {
      cacheP = chrome.storage.local.get([SS.STORAGE_KEY, SS.ALLOW_KEY, SS.ALLOW_LOOK_KEY, SETTINGS_KEY]).then(function (r) {
        var st = r[SETTINGS_KEY];
        cache = {
          on: SS.phishingOn(r[SS.STORAGE_KEY], st),
          look: !!LA && SS.lookalikeOn(r[SS.STORAGE_KEY], st),
          allow: SS.cleanAllow(r[SS.ALLOW_KEY]),
          allowLook: SS.cleanAllow(r[SS.ALLOW_LOOK_KEY]),
          debug: !!(st && st.debug === true)
        };
        return cache;
      });
      cacheP.catch(function () { cacheP = null; });
    }
    return cacheP;
  }

  function loadData() {
    if (!dataP) {
      var t0 = Date.now();
      dataP = fetch(chrome.runtime.getURL(SS.DATA_PATH)).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer();
      }).then(function (buf) {
        var set = PS.parse(buf);
        log.debug('phishing set loaded:', set.n, 'hosts,', set.bytes, 'bytes in', Date.now() - t0, 'ms');
        return set;
      });
      dataP.catch(function (e) { dataP = null; log.warn('phishing set not loaded', e && e.message); });
    }
    return dataP;
  }

  function pageBase() { return chrome.runtime.getURL(SS.PAGE_PATH); }

  function showWarning(tabId, url, entry, kind) {
    return chrome.tabs.update(tabId, { url: SS.warningUrl(pageBase(), url, entry, kind) });
  }

  function leave(tabId) {
    return chrome.tabs.goBack(tabId).catch(function () {
      return chrome.tabs.update(tabId, { url: NEW_TAB });
    });
  }

  /** Warn (or, right after "Go back" from that warning, go back once more); resolves to entry. */
  function flag(tabId, url, entry, kind) {
    var b = backing[tabId];
    if (b && b.entry === entry && b.until > Date.now()) {
      delete backing[tabId];
      return leave(tabId).then(function () { return entry; });
    }
    return showWarning(tabId, url, entry, kind).then(function () { return entry; });
  }

  /** The phishing-list name that flags host, or null (loads the data on first use). */
  function phishingHit(st, host) {
    if (!st.on || SS.isAllowed(host, st.allow)) return Promise.resolve(null);
    return loadData().then(function (set) {
      var t0 = Date.now();
      var entry = set.lookup(host);
      log.debug('checked', host, '->', entry, 'in', Date.now() - t0, 'ms');
      if (entry && SS.isAllowed(host, (cache || st).allow)) return null;   // allowed while the data loaded
      return entry;
    });
  }

  /** The lookalike result for host ({ brand, entry, ... }), or null. */
  function lookalikeHit(st, host) {
    if (!st.look || SS.isAllowed(host, st.allowLook)) return null;
    var t0 = Date.now();
    var r = LA.check(host);
    log.debug('lookalike', host, '->', r && r.brand, 'in', Date.now() - t0, 'ms');
    if (!r || SS.isAllowed(r.entry, (cache || st).allowLook) || !SS.validHost(r.entry)) return null;
    return r;
  }

  /**
   * Check one top-level address of a tab: the phishing list first, then lookalike domains.
   * Resolves to the name that flagged it (listed name or registrable domain), or null.
   */
  function check(tabId, url) {
    var now = Date.now();
    var last = recent[tabId];
    if (last && last.url === url && now - last.at < REPEAT_MS) return Promise.resolve(null);
    recent[tabId] = { url: url, at: now };
    var host = SS.webHost(url);
    if (!host) return Promise.resolve(null);
    return readState().then(function (st) {
      if (!st.on && !st.look) return null;
      return phishingHit(st, host).then(function (entry) {
        if (entry) return flag(tabId, url, entry, 'phishing');
        var r = lookalikeHit(cache || st, host);
        return r ? flag(tabId, url, r.entry, 'lookalike') : null;
      });
    }).catch(function (e) {
      log.warn('check failed', e && e.message ? e.message : e);
      return null;
    });
  }

  chrome.tabs.onUpdated.addListener(function (tabId, info, tab) {
    if (info && typeof info.url === 'string') check(tabId, info.url);
    if (info && info.status === 'loading' && tab && typeof tab.pendingUrl === 'string' && tab.pendingUrl !== info.url) {
      check(tabId, tab.pendingUrl);
    }
  });

  chrome.tabs.onRemoved.addListener(function (tabId) {
    delete recent[tabId];
    delete backing[tabId];
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local') return;
    if (changes[SS.STORAGE_KEY] || changes[SS.ALLOW_KEY] || changes[SS.ALLOW_LOOK_KEY] || changes[SETTINGS_KEY]) {
      cacheP = null;
      cache = null;
      recent = {};
    }
    if (changes[SS.STORAGE_KEY] || changes[SETTINGS_KEY]) syncScripts();
  });

  chrome.runtime.onInstalled.addListener(function () {
    chrome.storage.local.get(SS.STORAGE_KEY).then(function (r) {
      var o = {};
      o[SS.STORAGE_KEY] = SS.normalize(r[SS.STORAGE_KEY]);
      return chrome.storage.local.set(o);
    }).catch(function () {}).then(syncScripts);
  });

  // ---------------------------------------------------------------- in-page feature scripts
  var scriptsChain = Promise.resolve();

  function scriptSig(list) {
    return JSON.stringify((list || []).map(function (x) {
      return [x.id, x.js || [], x.world || 'ISOLATED', x.matches || [], !!x.allFrames, !!x.matchOriginAsFallback];
    }).sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; }));
  }

  /** Register exactly the "ss-*" scripts of scriptPlan (nothing when they are already right). */
  function syncScripts() {
    var sc = chrome.scripting;
    if (!sc || typeof sc.registerContentScripts !== 'function') return Promise.resolve();
    scriptsChain = scriptsChain.then(function () {
      return Promise.all([chrome.storage.local.get([SS.STORAGE_KEY, SETTINGS_KEY]), sc.getRegisteredContentScripts()]).then(function (res) {
        var plan = SS.scriptPlan(res[0][SS.STORAGE_KEY], res[0][SETTINGS_KEY]);
        var ours = (res[1] || []).filter(function (x) { return x.id.indexOf(SS.SCRIPT_PREFIX) === 0; });
        if (scriptSig(ours) === scriptSig(plan)) return undefined;
        var ids = ours.map(function (x) { return x.id; });
        return (ids.length ? sc.unregisterContentScripts({ ids: ids }) : Promise.resolve()).then(function () {
          if (!plan.length) return undefined;
          return sc.registerContentScripts(plan);
        }).then(function () {
          log.debug('scam shield scripts:', plan.map(function (x) { return x.id; }).join(', ') || 'none');
        });
      });
    }).catch(function (e) { log.warn('scam shield scripts not registered', e && e.message); });
    return scriptsChain;
  }

  function fromWarningPage(sender) {
    return sender && sender.id === chrome.runtime.id && typeof sender.url === 'string' &&
      sender.url.indexOf(pageBase() + '?') === 0;
  }

  var allowChain = Promise.resolve();

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || typeof msg !== 'object' || (msg.type !== 'ss-allow' && msg.type !== 'ss-back')) return false;
    if (!fromWarningPage(sender) || !SS.validHost(msg.entry)) { sendResponse({ ok: false }); return false; }
    var tabId = sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
    if (msg.type === 'ss-back') {
      if (tabId !== null) backing[tabId] = { entry: msg.entry, until: Date.now() + BACK_MS };
      sendResponse({ ok: true });
      return false;
    }
    var look = msg.kind === 'lookalike';
    var key = look ? SS.ALLOW_LOOK_KEY : SS.ALLOW_KEY;
    allowChain = allowChain.then(function () {
      return chrome.storage.local.get(key).then(function (r) {
        var o = {};
        o[key] = SS.addAllow(r[key], msg.entry);
        return chrome.storage.local.set(o).then(function () {
          if (cache) cache[look ? 'allowLook' : 'allow'] = o[key];
          if (tabId !== null) delete backing[tabId];
        });
      });
    }).then(function () { sendResponse({ ok: true }); }, function () { sendResponse({ ok: false }); });
    return true;
  });

  syncScripts();

  ns.scamShieldBg = { check: check, loadData: loadData, syncScripts: syncScripts };
})();
