/*
 * Scam shield: the phishing-set reader (src/shared/phishset.js) against the fixture written by
 * tools/build_phishing.py --fixture (Python and JavaScript must agree on hashes, encoding and
 * lookup rules), the pure decisions (src/shared/scamshield.js), the background check
 * (src/background/scamshield.js) against a fake chrome.*, and the real packaged
 * rules/phishing.bin (popular sites must not be flagged; lookups are fast).
 */
globalThis.self = globalThis;
globalThis.console = globalThis.console || { log: function () {}, debug: function () {}, info: function () {}, warn: function () {}, error: function () {} };

function flush() {
  var p = Promise.resolve();
  for (var i = 0; i < 60; i++) p = p.then(function () {});
  return p;
}

var BASE = 'chrome-extension://test-id/';
var PAGE = BASE + 'src/warning/warning.html';
var local = {};
var storageListeners = [], messageListeners = [], updatedListeners = [], removedListeners = [], installedListeners = [];
var calls = { update: [], goBack: [], fetch: [] };
var goBackFails = false;

globalThis.chrome = {
  runtime: {
    id: 'test-id',
    getURL: function (p) { return BASE + p; },
    onMessage: { addListener: function (fn) { messageListeners.push(fn); } },
    onInstalled: { addListener: function (fn) { installedListeners.push(fn); } }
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
        Object.keys(o).forEach(function (k) { ch[k] = { oldValue: local[k], newValue: o[k] }; local[k] = JSON.parse(JSON.stringify(o[k])); });
        storageListeners.forEach(function (fn) { fn(ch, 'local'); });
        return Promise.resolve();
      },
      remove: function (k) {
        var ch = {};
        [].concat(k).forEach(function (x) { ch[x] = { oldValue: local[x] }; delete local[x]; });
        storageListeners.forEach(function (fn) { fn(ch, 'local'); });
        return Promise.resolve();
      }
    },
    onChanged: { addListener: function (fn) { storageListeners.push(fn); } }
  },
  tabs: {
    onUpdated: { addListener: function (fn) { updatedListeners.push(fn); } },
    onRemoved: { addListener: function (fn) { removedListeners.push(fn); } },
    update: function (tabId, props) { calls.update.push([tabId, props.url]); return Promise.resolve({}); },
    goBack: function (tabId) { calls.goBack.push(tabId); return goBackFails ? Promise.reject(new Error('no page')) : Promise.resolve(); }
  }
};

var FIXTURE_BYTES = readFile('tests/fixtures/phishset/set.bin', 'binary');
var EXPECTED = JSON.parse(readFile('tests/fixtures/phishset/expected.json'));
globalThis.fetch = function (url) {
  calls.fetch.push(url);
  return Promise.resolve({ ok: true, status: 200, arrayBuffer: function () { return Promise.resolve(FIXTURE_BYTES.slice().buffer); } });
};

loadSrc('src/config.js', 'src/shared/settings.js', 'src/shared/logger.js', 'src/shared/phishset.js', 'src/shared/scamshield.js',
  'src/shared/lookalike.js', 'src/background/scamshield.js');
var ns = globalThis.__TAS__;
var PS = ns.phishSet, SS = ns.scamShield, BG = ns.scamShieldBg;

function reset(store) {
  Object.keys(local).forEach(function (k) { delete local[k]; });
  Object.keys(store || {}).forEach(function (k) { local[k] = store[k]; });
  storageListeners.forEach(function (fn) { fn({ scamShield: {} }, 'local'); });   // drop the background's cache
  calls.update = []; calls.goBack = []; calls.fetch = [];
  goBackFails = false;
}

// ------------------------------------------------------------------ Python / JS agreement
test('hash64 equals the Python hash on the fixture names', function () {
  Object.keys(EXPECTED.hash64).forEach(function (name) {
    var hex = PS.hash64(name).toString(16);
    while (hex.length < 16) hex = '0' + hex;
    assert.equal(hex, EXPECTED.hash64[name], name);
    assert.equal(PS.hashValue(name, EXPECTED.n, EXPECTED.param), EXPECTED.values[name], 'value ' + name);
  });
});

test('fixture set: header and every listed host found (several blocks decoded)', function () {
  var set = PS.parse(FIXTURE_BYTES);
  assert.equal(set.n, EXPECTED.hosts.length);
  assert.ok(set.m > 128 * 3, 'fixture spans several blocks');
  EXPECTED.hosts.forEach(function (h) { assert.equal(set.lookup(h), h, h); });
});

test('fixture set: every lookup equals the Python reader (hits, parents, never list, suffixes, IPs)', function () {
  var set = PS.parse(FIXTURE_BYTES);
  Object.keys(EXPECTED.lookups).forEach(function (q) {
    assert.equal(set.lookup(q), EXPECTED.lookups[q], q);
  });
});

test('parent-domain hit, never-flag parent not flagged while its listed subdomain is', function () {
  var set = PS.parse(FIXTURE_BYTES);
  assert.equal(set.lookup('a.b.evil.test'), 'evil.test');
  assert.equal(set.lookup('victim.github.io'), 'victim.github.io');
  assert.equal(set.lookup('login.victim.github.io'), 'victim.github.io');
  assert.equal(set.lookup('github.io'), null, '=github.io: bare host never flagged');
  assert.equal(set.lookup('docs.google.com'), null, 'google.com tree');
  assert.equal(set.lookup('anything.google.com'), null, 'google.com tree');
  assert.equal(set.lookup('scam.co.uk'), 'scam.co.uk');
});

test('no TLD or co.uk-like lookups', function () {
  assert.deepEqual(PS.candidates('a.b.evil.com'), ['a.b.evil.com', 'b.evil.com', 'evil.com']);
  assert.deepEqual(PS.candidates('www.example.co.uk'), ['www.example.co.uk', 'example.co.uk']);
  assert.deepEqual(PS.candidates('co.uk'), []);
  assert.deepEqual(PS.candidates('com'), []);
  assert.ok(PS.isSuffixLike('com.au') && PS.isSuffixLike('uk') && !PS.isSuffixLike('t.co') && !PS.isSuffixLike('example.com'));
  // A set that "contains" a TLD still never matches it: the name is never looked up.
  var set = PS.parse(FIXTURE_BYTES);
  assert.equal(set.lookup('test'), null);
  assert.equal(set.lookup('uk'), null);
});

test('damaged files are refused', function () {
  assert.throws(function () { PS.parse(new Uint8Array(10)); });
  var bad = FIXTURE_BYTES.slice(); bad[0] = 0x58;
  assert.throws(function () { PS.parse(bad); });
  assert.throws(function () { PS.parse(FIXTURE_BYTES.slice(0, FIXTURE_BYTES.length - 1)); });
});

// ------------------------------------------------------------------ pure decisions
test('settings: defaults on, filled in for older installs, master switch and sub-switch', function () {
  assert.deepEqual(SS.normalize(undefined), { enabled: true, phishing: true, clickfix: true, wallet: true, lookalike: true });
  assert.deepEqual(SS.normalize({ enabled: 'x', phishing: false }), { enabled: true, phishing: false, clickfix: true, wallet: true, lookalike: true });
  assert.ok(SS.phishingOn(undefined, undefined));
  assert.notOk(SS.phishingOn({ enabled: false }, {}));
  assert.notOk(SS.phishingOn({ phishing: false }, {}));
  assert.notOk(SS.phishingOn({}, { enabled: false }));
  assert.ok(SS.lookalikeOn(undefined, undefined));
  assert.notOk(SS.lookalikeOn({ lookalike: false }, {}));
  assert.notOk(SS.lookalikeOn({ enabled: false }, {}));
  assert.notOk(SS.lookalikeOn({}, { enabled: false }));
});

test('only http(s) pages with a host name are checked', function () {
  assert.equal(SS.webHost('https://Evil.Test./x?y#z'), 'evil.test');
  assert.equal(SS.webHost('http://user:pw@evil.test:8080/'), 'evil.test');
  ['chrome://newtab/', 'chrome-extension://abc/page.html', 'file:///etc/passwd', 'about:blank', 'javascript:alert(1)',
    'data:text/html,hi', 'ftp://evil.test/', 'https://1.2.3.4/', 'https://[::1]/', 'blob:https://evil.test/x', '', null].forEach(function (u) {
    assert.equal(SS.webHost(u), null, String(u));
  });
});

test('allow list: add, covers subdomains, dedupe, invalid ignored', function () {
  var l = SS.addAllow([], 'evil.test');
  assert.deepEqual(l, ['evil.test']);
  assert.ok(SS.isAllowed('a.evil.test', l));
  assert.notOk(SS.isAllowed('notevil.test', l));
  assert.deepEqual(SS.addAllow(l, 'a.evil.test'), ['evil.test']);
  assert.deepEqual(SS.addAllow(l, 'javascript:x'), ['evil.test']);
  assert.equal(SS.shouldCheck('https://a.evil.test/', l), null);
  assert.deepEqual(SS.shouldCheck('https://b.other.test/', l), { host: 'b.other.test' });
});

test('warning page address round-trips and is validated', function () {
  var u = SS.warningUrl(PAGE, 'https://a.evil.test/login?x=1&y=2#h', 'evil.test');
  var q = u.slice(u.indexOf('?'));
  assert.deepEqual(SS.parseWarning(q), { url: 'https://a.evil.test/login?x=1&y=2#h', host: 'a.evil.test', entry: 'evil.test', kind: 'phishing' });
  var lq = SS.warningUrl(PAGE, 'https://www.paypa1.com/', 'paypa1.com', 'lookalike');
  assert.equal(lq.slice(-4), '&k=l');
  assert.deepEqual(SS.parseWarning(lq.slice(lq.indexOf('?'))), { url: 'https://www.paypa1.com/', host: 'www.paypa1.com', entry: 'paypa1.com', kind: 'lookalike' });
  assert.equal(SS.parseWarning(lq.slice(lq.indexOf('?')) + '&k=l'), null, 'duplicate kind');
  assert.equal(SS.parseWarning('?u=' + encodeURIComponent('https://a.evil.test/') + '&m=evil.test&k=x'), null, 'unknown kind');
  assert.equal(SS.parseWarning('?u=' + encodeURIComponent('javascript:alert(1)') + '&m=evil.test'), null);
  assert.equal(SS.parseWarning('?u=' + encodeURIComponent('https://good.test/') + '&m=evil.test'), null, 'entry must cover the host');
  assert.equal(SS.parseWarning('?u=' + encodeURIComponent('https://a.evil.test/') + '&m=evil.test&u=x'), null, 'duplicate key');
  assert.equal(SS.parseWarning('?u=%E0%A4%A&m=evil.test'), null, 'bad escape');
  assert.equal(SS.parseWarning(''), null);
});

// ------------------------------------------------------------------ background
test('background: a listed page goes to the warning page; others and non-http are left alone', function () {
  reset({});
  return BG.check(1, 'https://login.evil.test/x').then(function (entry) {
    assert.equal(entry, 'evil.test');
    assert.equal(calls.update.length, 1);
    assert.equal(calls.update[0][0], 1);
    assert.equal(calls.update[0][1], SS.warningUrl(PAGE, 'https://login.evil.test/x', 'evil.test'));
    return BG.check(1, 'https://fine.test/');
  }).then(function (entry) {
    assert.equal(entry, null);
    return BG.check(1, 'chrome://settings/');
  }).then(function (entry) {
    assert.equal(entry, null);
    assert.equal(calls.update.length, 1);
  });
});

test('background: tabs.onUpdated url and pendingUrl both trigger the check', function () {
  reset({});
  updatedListeners.forEach(function (fn) { fn(2, { status: 'loading' }, { id: 2, url: 'https://prev.test/', pendingUrl: 'https://victim.github.io/' }); });
  return flush().then(function () {
    assert.deepEqual(calls.update.map(function (c) { return c[0]; }), [2]);
    updatedListeners.forEach(function (fn) { fn(3, { url: 'http://h7.example-phish.test/' }, { id: 3 }); });
    return flush();
  }).then(function () {
    assert.equal(calls.update.length, 2);
    assert.includes(calls.update[1][1], encodeURIComponent('http://h7.example-phish.test/'));
  });
});

test('background: setting off (shield, sub-switch or master) = no lookup and no data load', function () {
  var cases = [{ scamShield: { enabled: false, phishing: true } }, { scamShield: { enabled: true, phishing: false } },
    { settings: { enabled: false } }];
  var chain = Promise.resolve();
  cases.forEach(function (store) {
    chain = chain.then(function () {
      reset(store);
      // a fresh background state: forget the loaded data too
      return BG.check(4, 'https://evil.test/?' + JSON.stringify(store).length);
    }).then(function (entry) {
      assert.equal(entry, null, JSON.stringify(store));
      assert.equal(calls.update.length, 0);
    });
  });
  return chain;
});

test('background: data is loaded once, only when needed', function () {
  // Fresh copy of the module so the data cache starts empty.
  var saved = [updatedListeners, removedListeners, messageListeners, storageListeners, installedListeners].map(function (a) { return a.length; });
  reset({ scamShield: { enabled: false } });
  delete ns.scamShieldBg;
  load('src/background/scamshield.js');
  var bg2 = ns.scamShieldBg;
  return bg2.check(5, 'https://evil.test/a').then(function () {
    assert.equal(calls.fetch.length, 0, 'off: no data load');
    reset({});
    return bg2.check(5, 'https://evil.test/b');
  }).then(function () {
    return bg2.check(5, 'https://fine.test/c');
  }).then(function () {
    assert.deepEqual(calls.fetch, [BASE + 'rules/phishing.bin']);
    // stop the second copy's listeners from doubling later tests
    [updatedListeners, removedListeners, messageListeners, storageListeners, installedListeners].forEach(function (a, i) { a.length = saved[i]; });
    ns.scamShieldBg = BG;
  });
});

function sendMessage(msg, sender) {
  var resp;
  var results = messageListeners.map(function (fn) { return fn(msg, sender, function (r) { resp = r; }); });
  return flush().then(function () { return { resp: resp, async: results }; });
}

test('background: "Continue anyway" from the warning page remembers the entry; others are refused', function () {
  reset({});
  var page = { id: 'test-id', url: PAGE + '?u=x&m=evil.test', tab: { id: 6 } };
  return sendMessage({ type: 'ss-allow', entry: 'evil.test' }, { id: 'test-id', url: 'https://evil.test/', tab: { id: 6 } }).then(function (r) {
    assert.deepEqual(r.resp, { ok: false }, 'web page sender refused');
    return sendMessage({ type: 'ss-allow', entry: 'not a host' }, page);
  }).then(function (r) {
    assert.deepEqual(r.resp, { ok: false });
    assert.equal(local.scamShieldAllow, undefined);
    return sendMessage({ type: 'ss-allow', entry: 'evil.test' }, page);
  }).then(function (r) {
    assert.deepEqual(r.resp, { ok: true });
    assert.deepEqual(local.scamShieldAllow, ['evil.test']);
    return BG.check(6, 'https://login.evil.test/again');
  }).then(function (entry) {
    assert.equal(entry, null, 'allowed site is not flagged again');
    assert.equal(calls.update.length, 0);
    return BG.check(6, 'https://victim.github.io/');
  }).then(function (entry) {
    assert.equal(entry, 'victim.github.io', 'other listed sites still flagged');
  });
});

test('background: "Go back" skips the listed history entry; no history -> new tab page', function () {
  reset({});
  var page = { id: 'test-id', url: PAGE + '?u=x&m=evil.test', tab: { id: 7 } };
  return sendMessage({ type: 'ss-back', entry: 'evil.test' }, page).then(function (r) {
    assert.deepEqual(r.resp, { ok: true });
    return BG.check(7, 'https://evil.test/back');
  }).then(function () {
    assert.deepEqual(calls.goBack, [7]);
    assert.equal(calls.update.length, 0);
    goBackFails = true;
    return sendMessage({ type: 'ss-back', entry: 'evil.test' }, page);
  }).then(function () {
    return BG.check(7, 'https://evil.test/back2');
  }).then(function () {
    assert.deepEqual(calls.update, [[7, 'chrome://newtab/']]);
    return BG.check(7, 'https://evil.test/back3');
  }).then(function () {
    assert.equal(calls.update[1][0], 7);
    assert.equal(calls.update[1][1].indexOf(PAGE + '?'), 0, 'next visit warns again');
  });
});

test('background: a lookalike host goes to the warning page in lookalike mode; phishing list first', function () {
  reset({});
  return BG.check(20, 'https://www.paypa1.com/signin').then(function (entry) {
    assert.equal(entry, 'paypa1.com');
    assert.deepEqual(calls.update, [[20, SS.warningUrl(PAGE, 'https://www.paypa1.com/signin', 'paypa1.com', 'lookalike')]]);
    return BG.check(20, 'https://www.paypal.com/signin');
  }).then(function (entry) {
    assert.equal(entry, null, 'the real site');
    return BG.check(20, 'https://evil.test/');
  }).then(function (entry) {
    assert.equal(entry, 'evil.test');
    assert.equal(calls.update[1][1], SS.warningUrl(PAGE, 'https://evil.test/', 'evil.test'), 'listed: phishing mode');
  });
});

test('background: lookalike off (switch, shield or AdBrake) = no lookalike check; phishing unaffected', function () {
  var cases = [{ scamShield: { lookalike: false } }, { scamShield: { enabled: false } }, { settings: { enabled: false } }];
  var chain = Promise.resolve();
  cases.forEach(function (store, i) {
    chain = chain.then(function () {
      reset(store);
      return BG.check(21, 'https://metamask-verify.app/' + i);
    }).then(function (entry) {
      assert.equal(entry, null, JSON.stringify(store));
      assert.equal(calls.update.length, 0);
    });
  });
  return chain.then(function () {
    reset({ scamShield: { lookalike: false } });
    return BG.check(21, 'https://evil.test/x');
  }).then(function (entry) {
    assert.equal(entry, 'evil.test', 'phishing check still on');
    reset({ scamShield: { phishing: false } });
    return BG.check(21, 'https://metamask-verify.app/y');
  }).then(function (entry) {
    assert.equal(entry, 'metamask-verify.app', 'lookalike on without the phishing check');
    assert.equal(calls.fetch.length, 0, 'no phishing data load for it');
  });
});

test('background: "Continue anyway" on a lookalike warning uses its own allow list', function () {
  reset({});
  var page = { id: 'test-id', url: PAGE + '?u=x&m=paypa1.com&k=l', tab: { id: 22 } };
  return sendMessage({ type: 'ss-allow', entry: 'paypa1.com', kind: 'lookalike' }, page).then(function (r) {
    assert.deepEqual(r.resp, { ok: true });
    assert.deepEqual(local.scamShieldAllowLook, ['paypa1.com']);
    assert.equal(local.scamShieldAllow, undefined, 'phishing allow list untouched');
    return BG.check(22, 'https://login.paypa1.com/');
  }).then(function (entry) {
    assert.equal(entry, null, 'allowed lookalike not flagged again');
    return BG.check(22, 'https://paypal-login.com/');
  }).then(function (entry) {
    assert.equal(entry, 'paypal-login.com', 'other lookalikes still flagged');
    reset({ scamShieldAllowLook: ['evil.test'] });
    return BG.check(22, 'https://evil.test/z');
  }).then(function (entry) {
    assert.equal(entry, 'evil.test', 'a lookalike allowance does not cover the phishing list');
  });
});

test('background: "Go back" from a lookalike warning skips that entry once', function () {
  reset({});
  var page = { id: 'test-id', url: PAGE + '?u=x&m=paypa1.com&k=l', tab: { id: 23 } };
  return sendMessage({ type: 'ss-back', entry: 'paypa1.com' }, page).then(function () {
    return BG.check(23, 'https://paypa1.com/');
  }).then(function () {
    assert.deepEqual(calls.goBack, [23]);
    assert.equal(calls.update.length, 0);
  });
});

test('background: install fills scamShield defaults for older installs', function () {
  reset({ scamShield: { enabled: false } });
  installedListeners.forEach(function (fn) { fn({ reason: 'update' }); });
  return flush().then(function () {
    assert.deepEqual(local.scamShield, { enabled: false, phishing: true, clickfix: true, wallet: true, lookalike: true });
  });
});

test('in-page scripts: registered only for features that are on, never with the shield or AdBrake off', function () {
  function ids(p) { return p.map(function (x) { return x.id; }); }
  var plan = SS.scriptPlan(undefined, undefined);
  assert.deepEqual(ids(plan), ['ss-clickfix', 'ss-wallet', 'ss-guard'], 'ClickFix and wallet warnings on by default');
  assert.deepEqual(plan[0].js, ['src/content/clickfix-main.js']);
  assert.equal(plan[0].world, 'MAIN');
  assert.deepEqual(plan[1].js, ['src/content/wallet-main.js']);
  assert.equal(plan[1].world, 'MAIN');
  assert.equal(plan[2].world, undefined, 'the guard is ISOLATED');
  assert.deepEqual(plan[2].js, ['src/shared/clickfix.js', 'src/shared/walletcheck.js', 'src/content/scamguard.js']);
  plan.forEach(function (x) {
    assert.equal(x.id.indexOf(SS.SCRIPT_PREFIX), 0, 'ss- prefix (general.js only touches as-*)');
    assert.deepEqual(x.matches, ['http://*/*', 'https://*/*']);
    assert.equal(x.runAt, 'document_start');
    assert.equal(x.allFrames, true);
    assert.equal(x.matchOriginAsFallback, true);
    assert.equal(x.persistAcrossSessions, true);
  });
  assert.deepEqual(ids(SS.scriptPlan({ clickfix: false }, {})), ['ss-wallet', 'ss-guard'], 'ClickFix off');
  assert.deepEqual(SS.scriptPlan({ clickfix: false }, {})[1].js, ['src/shared/walletcheck.js', 'src/content/scamguard.js'],
    'only the decision file of a feature that is on (the guard pairs only with those)');
  assert.deepEqual(ids(SS.scriptPlan({ wallet: false }, {})), ['ss-clickfix', 'ss-guard'], 'wallet off');
  assert.deepEqual(SS.scriptPlan({ clickfix: false, wallet: false }, {}), [], 'both off: nothing');
  assert.deepEqual(SS.scriptPlan({ enabled: false }, {}), [], 'shield off');
  assert.deepEqual(SS.scriptPlan({}, { enabled: false }), [], 'AdBrake off');
  assert.deepEqual(ids(SS.scriptPlan({ phishing: false }, { enabled: true })), ['ss-clickfix', 'ss-wallet', 'ss-guard'], 'independent of the phishing check');
});

test('background: syncScripts registers the plan once and follows the switches', function () {
  var registered = [];
  var log = [];
  chrome.scripting = {
    getRegisteredContentScripts: function () { return Promise.resolve(JSON.parse(JSON.stringify(registered))); },
    registerContentScripts: function (list) { log.push('register ' + list.map(function (x) { return x.id; }).join(',')); registered = registered.concat(list); return Promise.resolve(); },
    unregisterContentScripts: function (f) {
      log.push('unregister ' + f.ids.join(','));
      registered = registered.filter(function (x) { return f.ids.indexOf(x.id) === -1; });
      return Promise.resolve();
    }
  };
  registered.push({ id: 'as-site', js: ['src/content/general.js'] });
  reset({});
  return BG.syncScripts().then(function () {
    assert.deepEqual(log, ['register ss-clickfix,ss-wallet,ss-guard']);
    return BG.syncScripts();
  }).then(function () {
    assert.equal(log.length, 1, 'already right: nothing done');
    return chrome.storage.local.set({ scamShield: { enabled: false } });
  }).then(flush).then(function () {
    assert.deepEqual(log.slice(1), ['unregister ss-clickfix,ss-wallet,ss-guard'], 'shield off -> unregistered');
    assert.deepEqual(registered.map(function (x) { return x.id; }), ['as-site'], 'general scripts untouched');
    return chrome.storage.local.set({ scamShield: { enabled: true }, settings: { enabled: false } });
  }).then(flush).then(function () {
    assert.equal(log.length, 2, 'AdBrake off: still nothing');
    return chrome.storage.local.set({ settings: { enabled: true } });
  }).then(flush).then(function () {
    assert.deepEqual(log.slice(2), ['register ss-clickfix,ss-wallet,ss-guard']);
    return chrome.storage.local.set({ scamShield: { wallet: false } });
  }).then(flush).then(function () {
    assert.deepEqual(log.slice(3), ['unregister ss-clickfix,ss-wallet,ss-guard', 'register ss-clickfix,ss-guard'], 'one feature off');
    delete chrome.scripting;
  }, function (e) { delete chrome.scripting; throw e; });
});

// ------------------------------------------------------------------ the packaged data
var REAL = PS.parse(readFile('rules/phishing.bin', 'binary'));
var POPULAR = [
  'google.com', 'www.google.com', 'mail.google.com', 'docs.google.com', 'drive.google.com', 'accounts.google.com', 'sites.google.com',
  'youtube.com', 'www.youtube.com', 'facebook.com', 'www.facebook.com', 'instagram.com', 'www.instagram.com', 'wikipedia.org',
  'en.wikipedia.org', 'amazon.com', 'www.amazon.com', 'twitter.com', 'x.com', 'linkedin.com', 'www.linkedin.com', 'reddit.com',
  'www.reddit.com', 'netflix.com', 'microsoft.com', 'www.microsoft.com', 'login.microsoftonline.com', 'outlook.live.com',
  'office.com', 'www.office.com', 'apple.com', 'www.apple.com', 'icloud.com', 'yahoo.com', 'mail.yahoo.com', 'bing.com',
  'github.com', 'gist.github.com', 'raw.githubusercontent.com', 'stackoverflow.com', 'twitch.tv', 'www.twitch.tv', 'ebay.com',
  'paypal.com', 'www.paypal.com', 'zoom.us', 'whatsapp.com', 'web.whatsapp.com', 'tiktok.com', 'www.tiktok.com', 'pinterest.com',
  'quora.com', 'imdb.com', 'cnn.com', 'bbc.co.uk', 'www.bbc.co.uk', 'nytimes.com', 'theguardian.com', 'spotify.com',
  'open.spotify.com', 'dropbox.com', 'adobe.com', 'salesforce.com', 'cloudflare.com', 'mozilla.org', 'duckduckgo.com',
  'metamask.io', 'coinbase.com', 'binance.com', 'etherscan.io', 'opensea.io', 'uniswap.org', 'github.io', 'pages.dev',
  'workers.dev', 'web.app', 'firebaseapp.com', 'vercel.app', 'netlify.app', 'blogspot.com', 'wordpress.com', 'medium.com',
  'gitbook.io', 'ipfs.io', 'dweb.link', 'sharepoint.com', 'bit.ly', 't.me', 'discord.com', 'telegram.org', 'chatgpt.com',
  'claude.ai', 'anthropic.com', 'openai.com', 'news.ycombinator.com', 'booking.com', 'airbnb.com', 'walmart.com'
];

test('real data: popular sites and never-flag hosts are not flagged', function () {
  assert.ok(REAL.n > 100000, 'packaged list has ' + REAL.n + ' hosts');
  var hits = POPULAR.filter(function (h) { return REAL.lookup(h) !== null; });
  assert.deepEqual(hits, [], 'flagged popular sites');
  var never = readFile('rules/phishing_never.txt').split('\n').map(function (l) { return l.split('#')[0].trim().replace(/^=/, ''); }).filter(Boolean);
  assert.ok(never.length > 50);
  assert.deepEqual(never.filter(function (h) { return REAL.lookup(h) !== null || REAL.has(h); }), []);
});

test('real data: lookups take well under 1 ms', function () {
  var names = [];
  for (var i = 0; i < 2000; i++) names.push('host' + i + '.sub.example' + (i % 7) + '.com');
  var t0 = Date.now();
  var hits = 0;
  names.forEach(function (h) { if (REAL.lookup(h)) hits++; });
  var per = (Date.now() - t0) / names.length;
  print('       ' + names.length + ' lookups (3 names each): ' + per.toFixed(4) + ' ms per lookup; ' + hits + ' accidental hits');
  assert.ok(per < 0.5, 'per lookup ' + per + ' ms');
  assert.ok(hits <= 1, 'false positives on made-up hosts: ' + hits);
});

test('real data: parse is cheap (header and index only)', function () {
  var bytes = readFile('rules/phishing.bin', 'binary');
  var t0 = Date.now();
  for (var i = 0; i < 5; i++) PS.parse(bytes);
  var ms = (Date.now() - t0) / 5;
  print('       parse: ' + ms.toFixed(2) + ' ms for ' + bytes.length + ' bytes');
  assert.ok(ms < 100, 'parse took ' + ms + ' ms');
});
