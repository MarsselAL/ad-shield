/*
 * src/background/updater.js against a fake chrome.* and fetch: the fixture lists stand in for the
 * downloads, a synthetic build-info.json for the packaged lists, and a stub general.installLists /
 * resetLists records what would be applied (general.test.js covers those against DNR).
 */
globalThis.self = globalThis;
globalThis.console = globalThis.console || { log: function () {}, debug: function () {}, info: function () {}, warn: function () {}, error: function () {} };

function flush() {
  var p = Promise.resolve();
  for (var i = 0; i < 80; i++) p = p.then(function () {});
  return p;
}

globalThis.AbortController = function () { this.signal = { aborted: false }; this.abort = function () { this.signal.aborted = true; }; };
var BASE = 'chrome-extension://test-id/';
var local = {}, alarms = {}, fetches = [], installs = [], resets = [];
var listeners = { message: [], installed: [], startup: [], storage: [], alarm: [] };
var FIX = { easylist: fixture('lists/easylist.txt'), easyprivacy: fixture('lists/easyprivacy.txt'), cookie: fixture('lists/easylist-cookie.txt') };
var serve = {};
function resetServe() {
  serve = {
    'https://easylist.to/easylist/easylist.txt': { status: 200, text: FIX.easylist },
    'https://easylist.to/easylist/easyprivacy.txt': { status: 200, text: FIX.easyprivacy },
    'https://secure.fanboy.co.nz/fanboy-cookiemonster.txt': { status: 200, text: FIX.cookie }
  };
}
resetServe();
var buildInfo = {
  lists: { easylist: { version: '202611010000' }, easyprivacy: { version: '202611010000' }, 'easylist-cookie': { version: '2026-11-01 00:00 UTC' } },
  rulesets: { ads_1: { rules: 80 }, privacy_1: { rules: 20 }, cookies_1: { rules: 8 }, ads_curated: { rules: 1 } }
};
var regexSupported = true;
var dnr = {
  MAX_NUMBER_OF_DYNAMIC_RULES: 30000, MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 5000, MAX_NUMBER_OF_REGEX_RULES: 1000,
  isRegexSupported: function () { return Promise.resolve({ isSupported: regexSupported }); }
};

globalThis.chrome = {
  runtime: {
    id: 'test-id',
    getURL: function (p) { return BASE + p; },
    onMessage: { addListener: function (fn) { listeners.message.push(fn); } },
    onInstalled: { addListener: function (fn) { listeners.installed.push(fn); } },
    onStartup: { addListener: function (fn) { listeners.startup.push(fn); } }
  },
  storage: {
    local: {
      get: function (keys) {
        var o = {};
        [].concat(keys).forEach(function (k) { if (local[k] !== undefined) o[k] = JSON.parse(JSON.stringify(local[k])); });
        return Promise.resolve(o);
      },
      set: function (o) {
        var ch = {};
        Object.keys(o).forEach(function (k) { ch[k] = { newValue: o[k] }; local[k] = JSON.parse(JSON.stringify(o[k])); });
        listeners.storage.forEach(function (fn) { fn(ch, 'local'); });
        return Promise.resolve();
      },
      remove: function (keys) {
        [].concat(keys).forEach(function (k) { delete local[k]; });
        return Promise.resolve();
      }
    },
    onChanged: { addListener: function (fn) { listeners.storage.push(fn); } }
  },
  alarms: {
    get: function (n) { return Promise.resolve(alarms[n]); },
    create: function (n, o) { alarms[n] = Object.assign({ name: n }, o); },
    clear: function (n) { var had = !!alarms[n]; delete alarms[n]; return Promise.resolve(had); },
    onAlarm: { addListener: function (fn) { listeners.alarm.push(fn); } }
  },
  declarativeNetRequest: dnr
};
globalThis.fetch = function (url, opts) {
  url = String(url);
  if (url.indexOf(BASE) === 0) {
    var path = url.slice(BASE.length);
    var body = path === 'rules/build-info.json' ? buildInfo
      : path === 'rules/cosmetic/generic.json' ? { ads: ['.old-generic', '.ad-banner', '.generic-excepted2'], cookies: [] }
      : path === 'rules/cosmetic/generic_excepted.json' ? { ads: ['.ad-banner'], cookies: [] } : null;
    return Promise.resolve({ json: function () { return Promise.resolve(JSON.parse(JSON.stringify(body))); } });
  }
  fetches.push({ url: url, opts: opts });
  var s = serve[url];
  if (!s) return Promise.reject(new TypeError('Failed to fetch'));
  if (s.hang) return new Promise(function () {});
  return Promise.resolve({
    status: s.status, url: url, headers: { get: function () { return null; } },
    text: function () { return Promise.resolve(s.text); }
  });
};

loadSrc('src/config.js', 'src/shared/settings.js', 'src/shared/logger.js', 'src/shared/blocking.js', 'src/shared/filterlist.js', 'src/shared/lists.js');
var B = __TAS__.blocking;
var installFails = false, installHang = null;
__TAS__.general = {
  installLists: function (data) {
    installs.push(data);
    if (installFails) return Promise.reject(new Error('quota exceeded'));
    if (installHang) return new Promise(function (resolve) { installHang = resolve; });
    return chrome.storage.local.set({ listRules: data.rules, listSite: data.site, lists: data.meta });
  },
  resetLists: function (meta) {
    resets.push(meta);
    return chrome.storage.local.remove(['listRules', 'listSite']).then(function () { return chrome.storage.local.set({ lists: meta }); });
  }
};
load('src/background/updater.js');
var U = __TAS__.updater;

var OPTIONS = { id: 'test-id', url: BASE + 'src/options/options.html', tab: { id: 3 } };
function send(msg, sender) {
  return new Promise(function (resolve) {
    var answered = false;
    listeners.message.forEach(function (fn) {
      var r = fn(msg, sender || OPTIONS, function (x) { answered = true; resolve(x); });
      if (r !== true && !answered) resolve('ignored');
    });
  });
}
function bump(text, from, to) { return text.replace(from, to); }

test('only extension pages may use the list messages', function () {
  assert.ok(U.fromExtensionPage(OPTIONS));
  assert.ok(U.fromExtensionPage({ id: 'test-id', url: BASE + 'src/popup/popup.html' }), 'popup: no tab');
  assert.notOk(U.fromExtensionPage({ id: 'test-id', url: 'https://evil.example/', tab: { id: 1 } }), 'content script');
  assert.notOk(U.fromExtensionPage({ id: 'test-id', url: BASE + 'src/popup/popup.html', tab: { id: 1 } }), 'other page in a tab');
  assert.notOk(U.fromExtensionPage({ id: 'other', url: BASE + 'src/options/options.html' }));
  return send({ type: 'as-lists-update-now' }, { id: 'test-id', url: 'https://evil.example/', tab: { id: 1 } }).then(function (r) {
    assert.equal(r, 'ignored');
    assert.equal(fetches.length, 0);
  });
});

test('install: weekly alarm, and a check soon because the packaged lists are over a week old', function () {
  listeners.installed.forEach(function (fn) { fn({ reason: 'install' }); });
  return flush().then(function () {
    assert.equal(alarms['as-lists-weekly'].periodInMinutes, 7 * 24 * 60);
    assert.equal(alarms['as-lists-soon'].delayInMinutes, 1);
  });
});

test('Update now: fetches exactly the three list URLs (no credentials, no cache), installs dynamic rules', function () {
  return send({ type: 'as-lists-update-now' }).then(function (r) {
    assert.deepEqual(r.ok, true, JSON.stringify(r));
    assert.deepEqual(fetches.map(function (f) { return f.url; }).sort(), Object.keys(serve).sort());
    fetches.forEach(function (f) {
      assert.equal(f.opts.credentials, 'omit');
      assert.equal(f.opts.cache, 'no-cache');
      assert.ok(f.opts.signal, 'abortable (timeout)');
    });
    var d = installs[0];
    ['ads', 'trackers', 'hideCookieBanners'].forEach(function (f) {
      assert.ok(d.rules[f].length > 0, f);
      d.rules[f].forEach(function (rule) { assert.equal(B.dynamicFeature(rule.id), f, f + ' id ' + rule.id); });
    });
    assert.ok(d.rules.ads.some(function (x) { return x.id > 1500000; }), 'allow rules in the allow range');
    assert.equal(d.site.v, 1);
    assert.ok(d.site.genericExceptionHosts.indexOf('e.example') !== -1, 'excepts a packaged generic selector');
    assert.deepEqual(d.site.genericFullHosts, ['e.example'], '.generic-excepted2 is in a big packaged file; a.com only excepts .ad-banner, which is in the excepted file');
    assert.equal(local.lists.source, 'updated');
    assert.equal(local.lists.lists.easylist.version, '202611100000');
    assert.equal(local.lists.lists.easylist.rules, d.rules.ads.length);
  });
});

test('same versions again: up to date, nothing installed', function () {
  return send({ type: 'as-lists-update-now' }).then(function (r) {
    assert.equal(r.ok, true);
    assert.includes(r.message, 'up to date');
    assert.equal(installs.length, 1);
    assert.equal(local.lists.source, 'updated');
  });
});

test('one list fails to download: nothing applied, error recorded for that list', function () {
  serve['https://easylist.to/easylist/easyprivacy.txt'] = { status: 503, text: '' };
  serve['https://easylist.to/easylist/easylist.txt'].text = bump(FIX.easylist, '202611100000', '202611200000');
  return send({ type: 'as-lists-update-now' }).then(function (r) {
    assert.equal(r.ok, false);
    assert.equal(installs.length, 1);
    assert.includes(local.lists.lists.easyprivacy.error, 'HTTP 503');
    assert.equal(local.lists.lists.easylist.version, '202611100000', 'version in use kept');
    resetServe();
  });
});

test('too few rules or an older version: nothing applied', function () {
  serve['https://easylist.to/easylist/easylist.txt'].text = '! Version: 202611200000\n||only.example^\n';
  return send({ type: 'as-lists-update-now' }).then(function (r) {
    assert.equal(r.ok, false);
    assert.includes(local.lists.lists.easylist.error, 'only 1 rules');
    resetServe();
    serve['https://easylist.to/easylist/easylist.txt'].text = bump(FIX.easylist, '202611100000', '202611050000');
    return send({ type: 'as-lists-update-now' });
  }).then(function (r) {
    assert.equal(r.ok, false);
    assert.includes(local.lists.lists.easylist.error, 'older');
    assert.equal(installs.length, 1);
    resetServe();
  });
});

test('rules that do not fit this Chrome: nothing applied', function () {
  dnr.MAX_NUMBER_OF_DYNAMIC_RULES = 50;
  serve['https://easylist.to/easylist/easylist.txt'].text = bump(FIX.easylist, '202611100000', '202611200000');
  return send({ type: 'as-lists-update-now' }).then(function (r) {
    dnr.MAX_NUMBER_OF_DYNAMIC_RULES = 30000;
    assert.equal(r.ok, false);
    assert.includes(r.message, 'do not fit');
    assert.equal(installs.length, 1);
  });
});

test('regex rules Chrome cannot compile are dropped; Chrome refusing the rules rolls back to the packaged lists', function () {
  regexSupported = false;
  installFails = true;
  var r0 = resets.length;
  return send({ type: 'as-lists-update-now' }).then(function (r) {
    regexSupported = true;
    installFails = false;
    assert.equal(installs.length, 2);
    ['ads', 'trackers', 'hideCookieBanners'].forEach(function (f) {
      assert.notOk(installs[1].rules[f].some(function (x) { return x.condition.regexFilter; }), f);
    });
    assert.equal(r.ok, false);
    assert.includes(r.message, 'quota exceeded');
    assert.includes(r.message, 'back to the built-in lists');
    assert.equal(resets.length, r0 + 1, 'no half state: reset to the packaged lists');
    assert.equal(local.lists.source, 'packaged');
    assert.equal(local.listRules, undefined);
    assert.equal(local.listsInstalling, undefined, 'install marker cleared');
    return send({ type: 'as-lists-update-now' });
  }).then(function (r) {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(local.lists.lists.easylist.version, '202611200000');
    assert.equal(local.listsInstalling, undefined, 'install marker cleared');
    resetServe();
  });
});

test('status for the options page', function () {
  return send({ type: 'as-lists-status' }).then(function (s) {
    assert.equal(s.rows.length, 3);
    assert.equal(s.rows[0].version, '202611200000');
    assert.equal(s.rows[0].status, 'updated');
    assert.equal(s.running, false);
    assert.equal(s.autoUpdateLists, true);
  });
});

test('alarm: no download when not due', function () {
  var n = fetches.length;
  return U.onAlarm({ name: 'as-lists-weekly' }).then(function () {
    assert.equal(fetches.length, n);
  });
});

test('auto-update off: alarms cleared, no download on an alarm; existing lists stay', function () {
  return chrome.storage.local.set({ blocking: Object.assign(B.defaults(), { autoUpdateLists: false }) }).then(flush).then(function () {
    assert.equal(alarms['as-lists-weekly'], undefined);
    assert.equal(alarms['as-lists-soon'], undefined);
    local.lists.lastCheck = 0;
    var n = fetches.length;
    return U.onAlarm({ name: 'as-lists-weekly' }).then(function () {
      assert.equal(fetches.length, n);
      assert.equal(local.lists.source, 'updated');
    });
  });
});

test('"Use built-in lists" resets to the packaged lists', function () {
  var r0 = resets.length;
  return send({ type: 'as-lists-reset' }).then(function (r) {
    assert.equal(r.ok, true);
    assert.equal(resets.length, r0 + 1);
    assert.equal(local.lists.source, 'packaged');
  });
});

test('extension update with newer packaged lists falls back to them', function () {
  local.lists = { source: 'updated', lastCheck: Date.now(), lists: { easylist: { version: '202611200000' }, easyprivacy: { version: '202611100010' }, 'easylist-cookie': { version: '2026-11-10 08:30 UTC' } } };
  local.listRules = { ads: [] };
  local.listSite = { v: 2, n: 128 };
  buildInfo.lists.easyprivacy.version = '202611150000';
  var r0 = resets.length;
  listeners.installed.forEach(function (fn) { fn({ reason: 'update' }); });
  return flush().then(function () {
    assert.equal(resets.length, r0 + 1);
    assert.equal(local.lists.source, 'packaged');
  });
});

// ---------------------------------------------------------------- hardening
var L = __TAS__.lists;
function freshServe() {
  // Newer than everything used above (packaged easyprivacy is 202611150000 by now).
  resetServe();
  serve['https://easylist.to/easylist/easylist.txt'].text = bump(FIX.easylist, '202611100000', '202612010000');
  serve['https://easylist.to/easylist/easyprivacy.txt'].text = bump(FIX.easyprivacy, '202611100010', '202612010000');
  serve['https://secure.fanboy.co.nz/fanboy-cookiemonster.txt'].text = bump(FIX.cookie, '2026-11-10 08:30 UTC', '2026-12-01 00:00 UTC');
}

test('schema check of converted rules: ids out of range, unknown actions, no condition, bad priority', function () {
  var bases = B.DYNAMIC_BASES, span = B.DYNAMIC_SPAN;
  var ok = { id: 1000001, priority: 1, action: { type: 'block' }, condition: { urlFilter: '||a.example^' } };
  assert.equal(L.rulesError({ ads: [ok] }, bases, span), null);
  assert.includes(L.rulesError({ ads: [Object.assign({}, ok, { id: 2000001 })] }, bases, span), 'out of range');
  assert.includes(L.rulesError({ ads: [Object.assign({}, ok, { id: 1000001.5 })] }, bases, span), 'out of range');
  assert.includes(L.rulesError({ ads: [ok, ok] }, bases, span), 'duplicate');
  assert.includes(L.rulesError({ ads: [Object.assign({}, ok, { action: { type: 'redirect' } })] }, bases, span), 'unknown action');
  assert.includes(L.rulesError({ ads: [Object.assign({}, ok, { action: { type: 'modifyHeaders' } })] }, bases, span), 'unknown action');
  assert.includes(L.rulesError({ ads: [{ id: 1000001, action: { type: 'block' } }] }, bases, span), 'no condition');
  assert.includes(L.rulesError({ ads: [Object.assign({}, ok, { priority: 0 })] }, bases, span), 'priority');
  assert.includes(L.rulesError({ ads: ['x'] }, bases, span), 'not an object');
  assert.includes(L.rulesError({ other: [] }, bases, span), 'unknown rule category');
  var many = [];
  for (var i = 0; i <= L.MAX_RULES_PER_LIST; i++) many.push({ id: 1000001 + i, action: { type: 'block' }, condition: {} });
  assert.includes(L.rulesError({ ads: many }, bases, span), 'max');
});

test('shape and size check of site data', function () {
  var site = { v: 1, ads: { 'a.com': ['.x'] }, cookies: {}, exceptions: {}, genericExceptionHosts: [], generichide: [], elemhide: [], genericFullHosts: [] };
  assert.equal(L.siteError(site), null);
  assert.includes(L.siteError(Object.assign({}, site, { ads: { 'a.com': '.x' } })), 'not a list');
  assert.includes(L.siteError(Object.assign({}, site, { ads: { 'a.com': [1] } })), 'not a list');
  assert.includes(L.siteError(Object.assign({}, site, { elemhide: null })), 'elemhide');
  assert.includes(L.siteError(Object.assign({}, site, { v: 9 })), 'version');
  assert.includes(L.siteError(null), 'not an object');
  var big = Object.assign({}, site, { ads: { 'a.com': [new Array(L.MAX_SITE_BYTES + 2).join('x')] } });
  assert.includes(L.siteError(big), 'bytes');
});

test('an update whose converted rules fail the schema check is not installed', function () {
  freshServe();
  var real = __TAS__.filterlist.convertLists;
  __TAS__.filterlist.convertLists = function (t) {
    var c = real(t);
    c.lists.easylist.rules[0].action = { type: 'redirect', redirect: { url: 'https://evil.example/' } };
    return c;
  };
  var n = installs.length;
  return send({ type: 'as-lists-update-now' }).then(function (r) {
    __TAS__.filterlist.convertLists = real;
    assert.equal(r.ok, false);
    assert.includes(r.message, 'failed their checks');
    assert.equal(installs.length, n, 'nothing installed');
    assert.equal(local.listsInstalling, undefined);
  });
});

test('watchdog: a download that never ends fails the update after the deadline', function () {
  freshServe();
  serve['https://easylist.to/easylist/easyprivacy.txt'] = { hang: true };
  var n = installs.length, res = null;
  U.updateNow().then(function (r) { res = r; });
  return flush().then(function () {
    assert.equal(res, null, 'still running');
    __advanceTimers(L.UPDATE_DEADLINE_MS + 1);
    return flush();
  }).then(function () {
    assert.ok(res, 'settled');
    assert.equal(res.ok, false);
    assert.includes(res.message, 'timed out');
    assert.equal(installs.length, n);
    return send({ type: 'as-lists-status' });
  }).then(function (s) {
    assert.equal(s.running, false, 'a new update may start');
    assert.includes(local.lists.lastResult.message, 'timed out');
  });
});

test('watchdog during the install: rolled back to the packaged lists', function () {
  freshServe();
  installHang = true;
  var r0 = resets.length, res = null;
  U.updateNow().then(function (r) { res = r; });
  return flush().then(function () {
    assert.equal(typeof installHang, 'function', 'install started');
    assert.ok(local.listsInstalling, 'install marker written before installing');
    __advanceTimers(L.UPDATE_DEADLINE_MS + 1);
    return flush();
  }).then(function () {
    assert.ok(res && res.ok === false, JSON.stringify(res));
    assert.includes(res.message, 'timed out while installing');
    assert.equal(resets.length, r0 + 1);
    var finishInstall = installHang;
    installHang = null;
    finishInstall();
    return flush();
  }).then(function () {
    assert.equal(local.listsInstalling, undefined, 'marker cleared');
  });
});

test('start-up after a worker killed mid-install (marker left): back to the packaged lists', function () {
  local.lists = { source: 'updated', lastCheck: 1, lists: { easylist: { version: '202612010000' } } };
  local.listRules = { ads: [] };
  local.listSite = { v: 2, n: 128 };
  local.listsInstalling = { at: 1 };
  var r0 = resets.length;
  return U.onStartup().then(flush).then(function () {
    assert.equal(resets.length, r0 + 1);
    assert.equal(local.lists.source, 'packaged');
    assert.includes(local.lists.lastResult.message, 'interrupted');
    assert.equal(local.listsInstalling, undefined);
    assert.equal(local.listRules, undefined);
  });
});

test('worker start (light check) also finds the marker', function () {
  local.listsInstalling = { at: 2 };
  var r0 = resets.length;
  return U.checkStored(false).then(function (rolled) {
    assert.equal(rolled, true);
    assert.equal(resets.length, r0 + 1);
    assert.equal(local.listsInstalling, undefined);
  });
});

test('start-up with inconsistent stored lists (updated, rules missing): back to the packaged lists', function () {
  local.lists = { source: 'updated', lastCheck: 1, lists: { easylist: { version: '202612010000' } } };
  delete local.listRules;
  local.listSite = { v: 2, n: 128 };
  var r0 = resets.length;
  return U.onStartup().then(flush).then(function () {
    assert.equal(resets.length, r0 + 1);
    assert.includes(local.lists.lastResult.message, 'missing');
    // Consistent now: nothing more happens.
    return U.onStartup();
  }).then(flush).then(function () {
    assert.equal(resets.length, r0 + 1);
  });
});

test('stored state check (pure)', function () {
  assert.equal(L.storedStateError({}), null);
  assert.equal(L.storedStateError({ lists: { source: 'packaged', lists: {} } }), null);
  assert.equal(L.storedStateError({ lists: { source: 'updated', lists: {} }, listRules: { ads: [] }, listSite: { v: 2 } }), null);
  assert.includes(L.storedStateError({ listsInstalling: { at: 1 } }), 'interrupted');
  assert.includes(L.storedStateError({ lists: 'junk' }), 'corrupt');
  assert.includes(L.storedStateError({ lists: { source: 'updated', lists: {} }, listRules: { ads: 'x' }, listSite: { v: 2 } }), 'corrupt');
  assert.includes(L.storedStateError({ lists: { source: 'updated', lists: {} }, listRules: { ads: [] } }), 'site data');
  assert.includes(L.storedStateError({ lists: { source: 'packaged', lists: {} }, listRules: { ads: [] } }), 'left over');
});
