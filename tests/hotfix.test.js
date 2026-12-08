/*
 * The signed hotfix channel: src/shared/hotfix.js (pure checks and merges) and
 * src/background/hotfix.js against a fake chrome.*, fetch and DNR. jsc has no WebCrypto, so the
 * Ed25519 check is replaced by a fake verifier (a keyed hash over the exact payload string);
 * tests/test_hotfix_crypto.py does the real Ed25519 round trip with node.
 */
globalThis.self = globalThis;
globalThis.console = globalThis.console || { log: function () {}, debug: function () {}, info: function () {}, warn: function () {}, error: function () {} };

function flush() {
  var p = Promise.resolve();
  for (var i = 0; i < 120; i++) p = p.then(function () {});
  return p;
}

globalThis.AbortController = function () { this.signal = { aborted: false }; this.abort = function () { this.signal.aborted = true; }; };
var BASE = 'chrome-extension://test-id/';
var local = {}, alarms = {}, fetches = [], dynamicRules = [], dnrCalls = 0, dnrFails = false;
var listeners = { message: [], installed: [], startup: [], storage: [], alarm: [] };
var manifestVersion = '2.0.6';
var SCRIPTLETS_TEXT = readFile('rules/scriptlets.json');
var scriptletsServed = SCRIPTLETS_TEXT;
var serve = {};

globalThis.chrome = {
  runtime: {
    id: 'test-id',
    getURL: function (p) { return BASE + p; },
    getManifest: function () { return { version: manifestVersion }; },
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
  declarativeNetRequest: {
    MAX_NUMBER_OF_DYNAMIC_RULES: 30000,
    getDynamicRules: function () { return Promise.resolve(JSON.parse(JSON.stringify(dynamicRules))); },
    updateDynamicRules: function (o) {
      dnrCalls++;
      if (dnrFails) return Promise.reject(new Error('rule limit reached'));
      var rm = o.removeRuleIds || [];
      dynamicRules = dynamicRules.filter(function (r) { return rm.indexOf(r.id) === -1; }).concat(JSON.parse(JSON.stringify(o.addRules || [])));
      return Promise.resolve();
    }
  }
};
globalThis.fetch = function (url, opts) {
  url = String(url);
  if (url.indexOf(BASE) === 0) {
    var path = url.slice(BASE.length);
    var text = path === 'rules/scriptlets.json' ? scriptletsServed : path === 'rules/build-info.json' ? '{"lists":{},"rulesets":{}}' : null;
    if (text === null) return Promise.reject(new TypeError('not packaged: ' + path));
    return Promise.resolve({ json: function () { return Promise.resolve(JSON.parse(text)); } });
  }
  fetches.push({ url: url, opts: opts });
  var s = serve[url];
  if (!s) return Promise.reject(new TypeError('Failed to fetch'));
  return Promise.resolve({
    status: s.status, url: url, headers: { get: function () { return null; } },
    text: function () { return Promise.resolve(s.text); }
  });
};

loadSrc('src/config.js', 'src/shared/settings.js', 'src/shared/logger.js', 'src/shared/blocking.js', 'src/shared/filterlist.js', 'src/shared/lists.js', 'src/shared/hotfix.js');
var H = __TAS__.hotfix;
var B = __TAS__.blocking;
var S = __TAS__.settings;
var CONFIG = __TAS__.config;
var gQueue = Promise.resolve(), gQueued = 0;
__TAS__.general = {
  enqueue: function (fn) { gQueued++; var p = gQueue.then(fn, fn); gQueue = p.catch(function () {}); return p; },
  installLists: function () { return Promise.resolve(); },
  resetLists: function () { return Promise.resolve(); }
};
load('src/background/updater.js');
load('src/background/hotfix.js');
var HC = __TAS__.hotfixChannel;

// ---------------------------------------------------------------- fake signatures
var B64C = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function b64(bytes) {
  var s = '', i;
  for (i = 0; i + 2 < bytes.length; i += 3) {
    var n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    s += B64C[n >> 18] + B64C[(n >> 12) & 63] + B64C[(n >> 6) & 63] + B64C[n & 63];
  }
  var r = bytes.length - i;
  if (r === 1) { var a = bytes[i] << 16; s += B64C[a >> 18] + B64C[(a >> 12) & 63] + '=='; }
  if (r === 2) { var b = (bytes[i] << 16) | (bytes[i + 1] << 8); s += B64C[b >> 18] + B64C[(b >> 12) & 63] + B64C[(b >> 6) & 63] + '='; }
  return s;
}
function fill(n, v) { var a = []; for (var i = 0; i < n; i++) a.push((v + i * 7) & 255); return a; }
function fnv(s) {
  var h = 0x811c9dc5;
  for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}
function fakeSign(pubB64, payload) {
  var h = fnv(pubB64 + '|' + payload), out = [];
  for (var i = 0; i < 64; i++) out.push((h >>> ((i % 4) * 8)) & 255);
  return b64(out);
}
var KEYS = { k1: b64(fill(32, 1)), k2: b64(fill(32, 99)) };
var verifyCalls = 0, verifierBroken = false;
HC._setVerifier(function (pub, payload, sig) {
  verifyCalls++;
  if (verifierBroken) return Promise.reject(new Error('Unrecognized algorithm name'));
  return Promise.resolve(sig === fakeSign(pub, payload));
});
var HOTFIX_URL = 'https://hotfix.example.org/adbrake/hotfix.json';
var REVOKE_URL = 'https://hotfix.example.org/adbrake/revoke.json';
HC._setConfig({ url: HOTFIX_URL, revokeUrl: REVOKE_URL, publicKeys: KEYS, checkHours: 6 });

var NOW = Date.now();
function iso(ms) { return new Date(NOW + ms).toISOString(); }
var DAY = 86400000;
var NET = [{ urlFilter: '||youtube.com/api/stats/ads', resourceTypes: ['xmlhttprequest', 'ping'] }];
function hotfix(seq, extra, patches) {
  return Object.assign({
    format: 1, channel: 'adbrake-hotfix', seq: seq, issued: iso(-3600000), expires: iso(7 * DAY),
    minVersion: '2.0.0', note: 'test', patches: patches || { networkRules: NET }
  }, extra || {});
}
function revoke(seq, extra) {
  return Object.assign({ format: 1, channel: 'adbrake-revoke', seq: seq, issued: iso(-3600000), expires: iso(30 * DAY) }, extra || {});
}
function envelope(payload, kid, opt) {
  var o = opt || {};
  var str = typeof payload === 'string' ? payload : JSON.stringify(payload);
  var k = kid || 'k1';
  var sig = o.badSig ? fakeSign(KEYS[k], str + ' ') : fakeSign(KEYS[k] || KEYS.k1, str);
  return JSON.stringify({ payload: str, sig: sig, kid: k });
}
function publish(hotfixPayload, revokePayload, opt) {
  serve[HOTFIX_URL] = hotfixPayload === null ? { status: 404, text: '' } : { status: 200, text: envelope(hotfixPayload, opt && opt.kid, opt) };
  serve[REVOKE_URL] = revokePayload ? { status: 200, text: envelope(revokePayload, opt && opt.revokeKid) } : { status: 404, text: '' };
}
function hotfixRules() { return dynamicRules.filter(function (r) { return H.isHotfixRuleId(r.id); }); }
function ctx(extra) {
  return Object.assign({ now: NOW, version: '2.0.6', config: CONFIG, scriptlets: JSON.parse(SCRIPTLETS_TEXT) }, extra || {});
}
function patchError(p) { return H.validatePatches(p, ctx()).error || null; }

// ---------------------------------------------------------------- pure checks
var PAGES_HOTFIX_URL = 'https://marsselal.github.io/ad-shield/hotfix/hotfix.json';
var PAGES_REVOKE_URL = 'https://marsselal.github.io/ad-shield/hotfix/revoke.json';
var PLACEHOLDER = { url: 'https://hotfix.invalid/adbrake/hotfix.json', revokeUrl: 'https://hotfix.invalid/adbrake/revoke.json', publicKeys: KEYS, checkHours: 6 };

test('packaged URLs: this repo\'s GitHub Pages (docs/hotfix/), usable; .invalid hosts are refused', function () {
  assert.equal(CONFIG.hotfix.url, PAGES_HOTFIX_URL);
  assert.equal(CONFIG.hotfix.revokeUrl, PAGES_REVOKE_URL);
  assert.ok(H.urlUsable(CONFIG.hotfix.url), 'packaged hotfix URL is live');
  assert.ok(H.urlUsable(CONFIG.hotfix.revokeUrl));
  assert.equal(CONFIG.hotfix.checkHours, 6);
  assert.notOk(H.urlUsable(PLACEHOLDER.url), 'placeholder');
  assert.notOk(H.urlUsable('https://x.invalid/a.json'));
  assert.notOk(H.urlUsable('https://invalid/a.json'));
  assert.notOk(H.urlUsable('http://hotfix.example.org/a.json'), 'https only');
  assert.ok(H.urlUsable(HOTFIX_URL));
  assert.ok(Object.keys(CONFIG.hotfix.publicKeys).length >= 1);
  Object.keys(CONFIG.hotfix.publicKeys).forEach(function (k) {
    assert.equal(H.base64Decode(CONFIG.hotfix.publicKeys[k]).length, 32, 'raw 32-byte Ed25519 key ' + k);
  });
});

test('base64 and UTF-8 helpers', function () {
  assert.deepEqual(Array.prototype.slice.call(H.base64Decode('AAEC/w==')), [0, 1, 2, 255]);
  assert.equal(H.base64Decode('A'), null);
  assert.equal(H.base64Decode('**'), null);
  assert.equal(H.utf8Length('aé€😀'), 1 + 2 + 3 + 4);
});

test('envelope: strict keys, signature size, payload size', function () {
  var ok = H.parseEnvelope(envelope(hotfix(1)));
  assert.ok(ok.envelope && typeof ok.envelope.payload === 'string', JSON.stringify(ok));
  assert.includes(H.parseEnvelope('{"payload":"{}","sig":"' + fakeSign(KEYS.k1, '{}') + '","kid":"k1","extra":1}').error, 'unknown key');
  assert.includes(H.parseEnvelope('{"payload":{},"sig":"x","kid":"k1"}').error, 'string');
  assert.includes(H.parseEnvelope('{"payload":"{}","sig":"AAAA","kid":"k1"}').error, 'length');
  assert.includes(H.parseEnvelope('{"payload":"{}","sig":"' + fakeSign(KEYS.k1, '{}') + '","kid":"bad kid"}').error, 'key id');
  assert.includes(H.parseEnvelope('not json').error, 'JSON');
  var big = JSON.stringify(hotfix(1, { note: 'x' }));
  big = big.replace('"note":"x"', '"note":"' + new Array(H.MAX_PAYLOAD_BYTES).join('x') + '"');
  assert.includes(H.parseEnvelope(envelope(big)).error, 'larger than');
});

test('payload: format, channel, seq, times, versions, unknown keys', function () {
  assert.equal(H.validateHotfix(hotfix(1), ctx()).error, undefined);
  assert.includes(H.validateHotfix(hotfix(1, { extra: 1 }), ctx()).error, 'unknown key extra');
  assert.includes(H.validateHotfix(hotfix(1, { format: 2 }), ctx()).error, 'format');
  assert.includes(H.validateHotfix(hotfix(1, { channel: 'adbrake-revoke' }), ctx()).error, 'channel');
  assert.includes(H.validateHotfix(hotfix(0), ctx()).error, 'seq');
  assert.includes(H.validateHotfix(hotfix(1.5), ctx()).error, 'seq');
  assert.includes(H.validateHotfix(hotfix(1, { expires: iso(-1000) }), ctx()).error, 'expired');
  assert.includes(H.validateHotfix(hotfix(1, { issued: iso(2 * DAY), expires: iso(9 * DAY) }), ctx()).error, 'future');
  assert.equal(H.validateHotfix(hotfix(1, { issued: iso(3600000) }), ctx()).error, undefined, 'an hour of clock skew is fine');
  assert.includes(H.validateHotfix(hotfix(1, { issued: '2026-12-01' }), ctx()).error, 'ISO');
  assert.includes(H.validateHotfix(hotfix(1, { minVersion: '2.0.7' }), ctx()).error, 'needs version');
  assert.includes(H.validateHotfix(hotfix(1, { maxVersion: '2.0.5' }), ctx()).error, 'up to');
  assert.equal(H.validateHotfix(hotfix(1, { minVersion: '2.0.6', maxVersion: '2.0.6' }), ctx()).error, undefined);
  assert.includes(H.validateHotfix(hotfix(1, { minVersion: 'x' }), ctx()).error, 'version');
  var noMin = hotfix(1); delete noMin.minVersion;
  assert.includes(H.validateHotfix(noMin, ctx()).error, 'missing minVersion');
  assert.includes(H.validateHotfix(hotfix(1, {}, { networkRules: NET, code: 'alert(1)' }), ctx()).error, 'unknown key code');
  assert.equal(H.validateHotfix(hotfix(1, {}, {}), ctx()).error, undefined, 'an empty hotfix (to supersede one) is fine');
  assert.equal(H.compareVersions('2.0.10', '2.0.9'), 1);
});

test('patch twitchConfig: allowlisted keys, same types, sizes, patterns, regexes', function () {
  assert.equal(patchError({ twitchConfig: { adMarkers: ['stitched-ad', 'X-NEW'], 'gql.persistedQueryHashes': [new Array(65).join('a')] } }), null);
  assert.equal(patchError({ twitchConfig: { forcedPlayerType: 'embed', 'cosmetic.displayAdSelectors': ['[data-test-selector="x"]'] } }), null);
  assert.includes(patchError({ twitchConfig: { 'gql.clientId': 'x' } }), 'not allowed');
  assert.includes(patchError({ twitchConfig: { 'gql.capturedHeaders': ['cookie'] } }), 'not allowed');
  assert.includes(patchError({ twitchConfig: { clientAdOrigins: ['https://evil.example'] } }), 'not allowed');
  assert.includes(patchError({ twitchConfig: { tokenTimeoutMs: 1 } }), 'not allowed');
  assert.includes(patchError({ twitchConfig: { adMarkers: 'stitched-ad' } }), 'list of strings');
  assert.includes(patchError({ twitchConfig: { adMarkers: [1] } }), 'not a string');
  assert.includes(patchError({ twitchConfig: { liveSegmentTitle: ['live'] } }), 'not a string');
  assert.includes(patchError({ twitchConfig: { adMarkers: [new Array(514).join('x')] } }), 'longer than 512');
  var many = []; for (var i = 0; i < 65; i++) many.push('m' + i);
  assert.includes(patchError({ twitchConfig: { adMarkers: many } }), 'more than 64');
  assert.includes(patchError({ twitchConfig: { adSegmentTitlePatterns: ['(unclosed'] } }), 'does not compile');
  assert.includes(patchError({ twitchConfig: { usherLivePattern: '^https://usher\\.ttvnw\\.net/' } }), 'capture groups');
  assert.equal(patchError({ twitchConfig: { usherLivePattern: '^https://usher\\.ttvnw\\.net/api/channel/hls/([^/?#]+)\\.m3u8' } }), null);
  assert.includes(patchError({ twitchConfig: { 'gql.persistedQueryHashes': ['nothex'] } }), 'not allowed');
  assert.includes(patchError({ twitchConfig: { forcedPlayerType: 'Site Type' } }), 'not allowed');
  assert.includes(patchError({ twitchConfig: { 'cosmetic.overlaySelectors': ['div{}'] } }), 'selector');
  assert.includes(patchError({ twitchConfig: [] }), 'not an object');
});

test('patch scriptletArgs: packaged rule, index, name and arity; string args', function () {
  var ok = { rule: 'youtube', index: 10, name: 'adjust-setTimeout', args: ['[native code]', '17000', '0.01'] };
  assert.equal(patchError({ scriptletArgs: [ok] }), null);
  assert.includes(patchError({ scriptletArgs: [Object.assign({}, ok, { name: 'set-constant' })] }), 'is adjust-setTimeout');
  assert.includes(patchError({ scriptletArgs: [Object.assign({}, ok, { args: ['[native code]', '17000'] })] }), 'takes 3 arguments');
  assert.includes(patchError({ scriptletArgs: [Object.assign({}, ok, { rule: 'evil' })] }), 'no packaged scriptlet');
  assert.includes(patchError({ scriptletArgs: [Object.assign({}, ok, { index: 99 })] }), 'no packaged scriptlet');
  assert.includes(patchError({ scriptletArgs: [Object.assign({}, ok, { args: ['[native code]', 17000, '1'] })] }), 'not a string');
  assert.includes(patchError({ scriptletArgs: [Object.assign({}, ok, { hosts: ['evil.example'] })] }), 'unknown key hosts');
  assert.includes(patchError({ scriptletArgs: [ok, ok] }), 'twice');
  assert.includes(patchError({ scriptletArgs: [Object.assign({}, ok, { args: [new Array(H.ARG_MAX + 2).join('x'), '1', '1'] })] }), 'longer than');
});

test('patch selectors: youtube / twitch only, no blocks, at-rules, url( or markup', function () {
  assert.equal(patchError({ selectors: { youtube: ['ytd-ad-slot-renderer', 'div[id^="player-ads"] > .x:not(.y)'], twitch: ['.stream-display-ad'] } }), null);
  assert.includes(patchError({ selectors: { 'example.com': ['.ad'] } }), 'site not allowed');
  ['a{color:red}', '@import x', '<script>', 'a[style*=url(x)]', 'a;b', 'a /* c */', 'a[x', '>a', 'a,', '', ' a', 'a\\'].forEach(function (bad) {
    assert.ok(patchError({ selectors: { youtube: [bad] } }), 'rejected: ' + bad);
  });
  var many = []; for (var i = 0; i < 101; i++) many.push('.a' + i);
  assert.includes(patchError({ selectors: { twitch: many } }), 'more than 100');
});

test('patch networkRules: block-only urlFilter, host allowlist, resource types, count cap', function () {
  assert.equal(patchError({ networkRules: NET }), null);
  assert.equal(patchError({ networkRules: [{ urlFilter: '/ad_break', resourceTypes: ['xmlhttprequest'], requestDomains: ['www.youtube.com', 'usher.ttvnw.net'] }] }), null);
  assert.includes(patchError({ networkRules: [{ urlFilter: '||doubleclick.net^', resourceTypes: ['script'], requestDomains: ['doubleclick.net'] }] }), 'host not allowed');
  assert.includes(patchError({ networkRules: [{ urlFilter: '/x/y', resourceTypes: ['script'], requestDomains: ['notyoutube.com'] }] }), 'host not allowed');
  assert.includes(patchError({ networkRules: [{ urlFilter: '/x/y', resourceTypes: ['script'], initiatorDomains: ['evil.example'] }] }), 'host not allowed');
  assert.includes(patchError({ networkRules: [{ urlFilter: '/x/y', resourceTypes: ['script'], action: { type: 'allow' } }] }), 'unknown key action');
  assert.includes(patchError({ networkRules: [{ urlFilter: '/x/y', resourceTypes: ['script'], regexFilter: '.*' }] }), 'unknown key regexFilter');
  assert.includes(patchError({ networkRules: [{ urlFilter: '/x/y', resourceTypes: ['main_frame'] }] }), 'resource type not allowed');
  assert.includes(patchError({ networkRules: [{ urlFilter: '/x/y', resourceTypes: [] }] }), 'non-empty');
  assert.includes(patchError({ networkRules: [{ urlFilter: '||*', resourceTypes: ['script'] }] }), 'too');
  assert.includes(patchError({ networkRules: [{ urlFilter: 'has space', resourceTypes: ['script'] }] }), 'ASCII');
  var many = []; for (var i = 0; i <= H.MAX_NETWORK_RULES; i++) many.push({ urlFilter: '/ad' + i + '/', resourceTypes: ['script'] });
  assert.includes(patchError({ networkRules: many }), 'more than');
  var rules = H.networkRulesToDnr([NET[0], { urlFilter: '/x/y', resourceTypes: ['script'], requestDomains: ['twitch.tv'] }]);
  assert.deepEqual(rules[0], { id: 4000001, priority: 1, action: { type: 'block' }, condition: { urlFilter: '||youtube.com/api/stats/ads', resourceTypes: ['xmlhttprequest', 'ping'], requestDomains: H.NET_HOSTS } });
  assert.deepEqual(rules[1].condition.requestDomains, ['twitch.tv']);
  assert.equal(B.dynamicFeature(4000001), null, 'outside the list ranges that general.js manages');
  assert.ok(B.ALLOWLIST_RULE_ID < 4000001);
});

test('merge helpers: applyTwitchConfig and applyScriptletArgs return patched copies', function () {
  var merged = H.applyTwitchConfig(CONFIG, { adMarkers: ['NEW'], 'gql.persistedQueryHashes': [new Array(65).join('b')], forcedPlayerType: 'embed' });
  assert.deepEqual(merged.adMarkers, ['NEW']);
  assert.equal(merged.gql.persistedQueryHashes[0], new Array(65).join('b'));
  assert.equal(merged.forcedPlayerType, 'embed');
  assert.equal(merged.gql.clientId, CONFIG.gql.clientId, 'other keys untouched');
  assert.equal(CONFIG.adMarkers[0], 'stitched-ad', 'packaged config untouched');
  assert.deepEqual(H.applyTwitchConfig(CONFIG, { 'gql.clientId': 'x' }).gql.clientId, CONFIG.gql.clientId, 'non-allowlisted keys ignored');
  var table = JSON.parse(SCRIPTLETS_TEXT);
  var t2 = H.applyScriptletArgs(table, [{ rule: 'youtube', index: 10, name: 'adjust-setTimeout', args: ['[native code]', '16000', '0.01'] },
    { rule: 'youtube', index: 0, name: 'wrong-name', args: ['a', 'b'] }]);
  assert.deepEqual(t2.rules[0].scriptlets[10], ['adjust-setTimeout', '[native code]', '16000', '0.01']);
  assert.deepEqual(t2.rules[0].scriptlets[0], table.rules[0].scriptlets[0], 'a mismatched entry is skipped');
  assert.equal(table.rules[0].scriptlets[10][2], '17000', 'input untouched');
});

test('revoke state: revokeAllBelow, kill switch, revoked kids, seq order', function () {
  var s = H.newState();
  var r = H.applyRevoke(s, revoke(1, { revokeAllBelow: 5, revokeKids: ['k2'] }), ctx());
  assert.equal(r.state.minSeq, 5);
  assert.deepEqual(r.state.revokedKids, ['k2']);
  assert.ok(H.applyRevoke(r.state, revoke(1, { killSwitch: true }), ctx()).unchanged, 'same seq: already applied');
  assert.includes(H.applyRevoke(Object.assign({}, r.state, { revokeSeq: 3 }), revoke(2, { killSwitch: true }), ctx()).error, 'not newer');
  assert.includes(H.applyRevoke(s, revoke(1), ctx()).error, 'revokes nothing');
  assert.includes(H.applyRevoke(s, revoke(1, { killSwitch: 'yes' }), ctx()).error, 'true or false');
  assert.includes(H.applyRevoke(s, revoke(1, { killSwitch: true, expires: iso(-1) }), ctx()).error, 'expired');
  var r2 = H.applyRevoke(r.state, revoke(2, { revokeAllBelow: 2 }), ctx());
  assert.equal(r2.state.minSeq, 5, 'never lowered');
  assert.equal(H.normalizeState({ hotfixSeq: 7, killSwitch: 'corrupt' }).killSwitch, true, 'a corrupt kill switch fails closed');
  assert.equal(H.normalizeState({ hotfixSeq: 7 }).hotfixSeq, 7);
  assert.equal(H.normalizeState('junk').hotfixSeq, 0);
});

// ---------------------------------------------------------------- background channel
test('placeholder (.invalid) URLs: the channel is off, nothing is fetched, no alarm', function () {
  HC._setConfig(PLACEHOLDER);
  return HC.check().then(function (r) {
    assert.equal(r.off, true);
    assert.includes(r.message, 'placeholder');
    assert.equal(fetches.length, 0);
    return HC.schedule();
  }).then(function () {
    assert.equal(alarms['as-hotfix-check'], undefined);
    HC._setConfig({ url: HOTFIX_URL, revokeUrl: REVOKE_URL, publicKeys: KEYS, checkHours: 6 });
    return HC.schedule();
  }).then(function () {
    assert.equal(alarms['as-hotfix-check'].periodInMinutes, 360);
  });
});

test('valid hotfix: revoke file first, then the hotfix; rules installed, data stored', function () {
  publish(hotfix(1, {}, { networkRules: NET, selectors: { youtube: ['ytd-ad-slot-renderer'] } }), null);
  return HC.check().then(function (r) {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(fetches.map(function (f) { return f.url; }), [REVOKE_URL, HOTFIX_URL]);
    fetches.forEach(function (f) {
      assert.equal(f.opts.credentials, 'omit');
      assert.equal(f.opts.cache, 'no-cache');
    });
    assert.equal(local.hotfixState.hotfixSeq, 1);
    assert.equal(local.hotfixData.seq, 1);
    assert.deepEqual(local.hotfixData.patches.selectors, { youtube: ['ytd-ad-slot-renderer'] });
    assert.deepEqual(hotfixRules(), H.networkRulesToDnr(NET));
    assert.ok(alarms['as-hotfix-expire'], 'expiry alarm');
  });
});

test('the same file again: unchanged, no DNR call', function () {
  var n = dnrCalls;
  return HC.check().then(function (r) {
    assert.equal(r.ok, true);
    assert.includes(r.message, 'already in use');
    assert.equal(dnrCalls, n);
  });
});

test('bad signature, unknown kid, equal or lower seq: rejected, last good kept', function () {
  publish(hotfix(2), null, { badSig: true });
  return HC.check().then(function (r) {
    assert.equal(r.ok, false);
    assert.includes(r.message, 'bad signature');
    serve[HOTFIX_URL] = { status: 200, text: JSON.stringify({ payload: JSON.stringify(hotfix(2)), sig: fakeSign(KEYS.k1, JSON.stringify(hotfix(2))), kid: 'k9' }) };
    return HC.check();
  }).then(function (r) {
    assert.includes(r.message, 'unknown key id');
    publish(hotfix(1, { note: 'different' }), null);
    return HC.check();
  }).then(function (r) {
    assert.includes(r.message, 'replay');
    assert.equal(local.hotfixData.seq, 1, 'last good kept');
    assert.equal(local.hotfixData.note, 'test');
    assert.equal(hotfixRules().length, 1);
  });
});

test('rejected payloads: expired, issued in the future, version range, unknown keys, oversize', function () {
  var cases = [
    [hotfix(2, { expires: iso(-60000) }), 'expired'],
    [hotfix(2, { issued: iso(3 * DAY), expires: iso(9 * DAY) }), 'future'],
    [hotfix(2, { minVersion: '9.0.0' }), 'needs version'],
    [hotfix(2, { maxVersion: '1.0.0' }), 'up to'],
    [hotfix(2, { evil: true }), 'unknown key'],
    [hotfix(2, {}, { networkRules: [{ urlFilter: '||evil.example^', resourceTypes: ['script'], requestDomains: ['evil.example'] }] }), 'host not allowed']
  ];
  var chain = Promise.resolve();
  cases.forEach(function (c) {
    chain = chain.then(function () {
      publish(c[0], null);
      return HC.check();
    }).then(function (r) {
      assert.equal(r.ok, false, c[1]);
      assert.includes(r.message, c[1]);
      assert.equal(local.hotfixData.seq, 1);
    });
  });
  return chain.then(function () {
    var big = JSON.stringify(hotfix(2)).replace('"note":"test"', '"note":"' + new Array(300000).join('x') + '"');
    serve[HOTFIX_URL] = { status: 200, text: envelope(big) };
    return HC.check();
  }).then(function (r) {
    assert.equal(r.ok, false);
    assert.includes(r.message, 'larger than');
    assert.equal(local.hotfixState.hotfixSeq, 1, 'nothing rejected raised the seq');
  });
});

test('scriptletArgs name / arity mismatch: whole file rejected', function () {
  publish(hotfix(2, {}, { networkRules: NET, scriptletArgs: [{ rule: 'youtube', index: 10, name: 'json-prune', args: ['a', 'b', 'c'] }] }), null);
  return HC.check().then(function (r) {
    assert.equal(r.ok, false);
    assert.includes(r.message, 'is adjust-setTimeout');
    assert.equal(local.hotfixData.seq, 1);
  });
});

test('download failure (revoke or hotfix): the last good hotfix stays', function () {
  serve[REVOKE_URL] = { status: 503, text: '' };
  serve[HOTFIX_URL] = { status: 200, text: envelope(hotfix(2)) };
  var n = fetches.length;
  return HC.check().then(function (r) {
    assert.equal(r.ok, false);
    assert.includes(r.message, 'HTTP 503');
    assert.equal(fetches.length, n + 1, 'no hotfix taken while the revoke file cannot be read');
    assert.equal(local.hotfixData.seq, 1);
    delete serve[REVOKE_URL];
    serve[HOTFIX_URL] = { status: 404, text: '' };
    return HC.check();
  }).then(function (r) {
    assert.equal(r.ok, false, 'network error on the revoke file');
    serve[REVOKE_URL] = { status: 404, text: '' };
    delete serve[HOTFIX_URL];
    return HC.check();
  }).then(function (r) {
    assert.equal(r.ok, false);
    assert.includes(r.message, 'kept');
    assert.equal(local.hotfixData.seq, 1);
    assert.equal(hotfixRules().length, 1);
    assert.equal(local.hotfixState.lastResult.ok, false);
  });
});

test('a newer hotfix replaces the rules atomically', function () {
  var net2 = [{ urlFilter: '/ad_break', resourceTypes: ['xmlhttprequest'], requestDomains: ['youtube.com'] }, { urlFilter: '/adsquared/', resourceTypes: ['media'], requestDomains: ['ttvnw.net'] }];
  publish(hotfix(3, {}, { networkRules: net2 }), null);
  return HC.check().then(function (r) {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(local.hotfixState.hotfixSeq, 3);
    assert.deepEqual(hotfixRules(), H.networkRulesToDnr(net2));
  });
});

test('"Ads" off or extension off: hotfix rules removed; on again: back', function () {
  return chrome.storage.local.set({ blocking: Object.assign(B.defaults(), { ads: false }) }).then(flush).then(function () {
    assert.equal(hotfixRules().length, 0);
    return chrome.storage.local.set({ blocking: B.defaults() });
  }).then(flush).then(function () {
    assert.equal(hotfixRules().length, 2);
    return chrome.storage.local.set({ settings: Object.assign(S.defaults(), { enabled: false }) });
  }).then(flush).then(function () {
    assert.equal(hotfixRules().length, 0);
    return HC.check();
  }).then(function (r) {
    assert.equal(r.off, true, 'no fetch while the extension is off');
    return chrome.storage.local.set({ settings: S.defaults() });
  }).then(flush).then(function () {
    assert.equal(hotfixRules().length, 2);
  });
});

test('DNR refuses the rules: rolled back to packaged data; the seq stays raised (replay protection)', function () {
  publish(hotfix(4), null);
  dnrFails = true;
  return HC.check().then(function (r) {
    dnrFails = false;
    assert.equal(r.ok, false);
    assert.includes(r.message, 'rule limit reached');
    assert.equal(local.hotfixData, undefined, 'no active hotfix');
    assert.equal(local.hotfixState.hotfixSeq, 4, 'highest seq survives the rollback');
    return HC.check();
  }).then(function (r) {
    assert.equal(r.ok, false);
    assert.includes(r.message, 'replay');
    assert.equal(local.hotfixData, undefined);
  });
});

test('after the failed install the stale rules are cleaned up on the next maintenance', function () {
  return HC.maintain(true).then(function () {
    assert.equal(hotfixRules().length, 0, 'no hotfix rules without an active hotfix');
  });
});

test('revoke file: revokeAllBelow drops an active hotfix below it and raises the minimum', function () {
  publish(hotfix(5), null);
  return HC.check().then(function (r) {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(hotfixRules().length, 1);
    publish(hotfix(5), revoke(1, { revokeAllBelow: 6 }));
    return HC.check();
  }).then(function (r) {
    assert.equal(local.hotfixState.minSeq, 6);
    assert.equal(local.hotfixData, undefined, 'hotfix 5 revoked');
    assert.equal(hotfixRules().length, 0);
    assert.equal(r.ok, false, 'hotfix 5 itself is not newer: ' + JSON.stringify(r));
    publish(hotfix(6), revoke(1, { revokeAllBelow: 6 }));
    return HC.check();
  }).then(function (r) {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(local.hotfixData.seq, 6);
  });
});

test('kill switch: the hotfix goes, no hotfix is fetched; a later revoke with a higher seq re-enables', function () {
  publish(hotfix(7), revoke(2, { killSwitch: true }));
  var n = fetches.length;
  return HC.check().then(function (r) {
    assert.equal(r.ok, true);
    assert.includes(r.message, 'switched off');
    assert.equal(local.hotfixState.killSwitch, true);
    assert.equal(local.hotfixData, undefined);
    assert.equal(hotfixRules().length, 0);
    assert.equal(fetches.length, n + 1, 'only the revoke file');
    return HC.schedule();
  }).then(function () {
    assert.ok(alarms['as-hotfix-check'], 'still checking the revoke file while switched off');
    publish(hotfix(7), revoke(2, { killSwitch: false }));
    return HC.check();
  }).then(function (r) {
    assert.equal(local.hotfixState.killSwitch, true, 'same revoke seq: ignored');
    publish(hotfix(7), revoke(3, { killSwitch: false }));
    return HC.check();
  }).then(function (r) {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(local.hotfixState.killSwitch, false);
    assert.equal(local.hotfixData.seq, 7);
    assert.equal(hotfixRules().length, 1);
  });
});

test('revoked key id: its active hotfix goes, its files are rejected, other keys still work', function () {
  publish(hotfix(8), revoke(4, { revokeKids: ['k1'] }));
  return HC.check().then(function (r) {
    assert.deepEqual(local.hotfixState.revokedKids, ['k1']);
    assert.equal(r.ok, false);
    assert.includes(r.message, 'revoked');
    assert.equal(local.hotfixData, undefined, 'hotfix 7 (signed by k1) dropped');
    publish(hotfix(8), revoke(4, { revokeKids: ['k1'] }), { kid: 'k2' });
    return HC.check();
  }).then(function (r) {
    assert.includes(r.message, 'Revoke file rejected: key k1 was revoked', 'a revoked key signs nothing, revoke files included');
    publish(hotfix(8), revoke(4, { revokeKids: ['k1'] }), { kid: 'k2', revokeKid: 'k2' });
    return HC.check();
  }).then(function (r) {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(local.hotfixData.kid, 'k2');
  });
});

test('an active hotfix that expires is dropped (expiry alarm), back to packaged data', function () {
  var real = Date.now;
  Date.now = function () { return real() + 8 * DAY; };
  return HC.onAlarm({ name: 'as-hotfix-expire' }).then(function () {
    Date.now = real;
    assert.equal(local.hotfixData, undefined);
    assert.equal(hotfixRules().length, 0);
    assert.equal(local.hotfixState.hotfixSeq, 8, 'seq kept');
  }, function (e) { Date.now = real; throw e; });
});

test('corrupt stored hotfix: dropped at start-up, rules removed', function () {
  publish(hotfix(9), revoke(4, { revokeKids: ['k1'] }), { kid: 'k2', revokeKid: 'k2' });
  return HC.check().then(function (r) {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(hotfixRules().length, 1);
    local.hotfixData.patches.networkRules[0].urlFilter = '||evil.example^';
    return HC.maintain(true);
  }).then(function () {
    assert.equal(local.hotfixData, undefined);
    assert.equal(hotfixRules().length, 0);
    local.hotfixData = 'garbage';
    return HC.maintain(false);
  }).then(function () {
    assert.equal(local.hotfixData, undefined);
  });
});

test('stored hotfix with a tampered payload fails the signature check at start-up', function () {
  publish(hotfix(10), revoke(4, { revokeKids: ['k1'] }), { kid: 'k2', revokeKid: 'k2' });
  return HC.check().then(function (r) {
    assert.equal(r.ok, true, JSON.stringify(r));
    local.hotfixData.envelope.sig = fakeSign(KEYS.k2, 'something else');
    return HC.maintain(true);
  }).then(function () {
    assert.equal(local.hotfixData, undefined);
    assert.equal(hotfixRules().length, 0);
  });
});

test('extension update: the stored hotfix is checked against the new version and scriptlet table', function () {
  var patch = { networkRules: NET, scriptletArgs: [{ rule: 'youtube', index: 10, name: 'adjust-setTimeout', args: ['[native code]', '17000', '0.01'] }] };
  publish(hotfix(11, { maxVersion: '2.0.9' }, patch), revoke(4, { revokeKids: ['k1'] }), { kid: 'k2', revokeKid: 'k2' });
  return HC.check().then(function (r) {
    assert.equal(r.ok, true, JSON.stringify(r));
    manifestVersion = '2.0.7';
    return HC.onInstalled({ reason: 'update' });
  }).then(function () {
    assert.equal(local.hotfixData.seq, 11, 'still in range: kept');
    var t = JSON.parse(SCRIPTLETS_TEXT);
    t.rules[0].scriptlets[10] = ['adjust-setTimeout', '[native code]', '17000'];
    scriptletsServed = JSON.stringify(t);
    return HC.onInstalled({ reason: 'update' });
  }).then(function () {
    assert.equal(local.hotfixData, undefined, 'the packaged scriptlet changed arity: dropped');
    assert.equal(hotfixRules().length, 0);
    scriptletsServed = SCRIPTLETS_TEXT;
    publish(hotfix(12, { maxVersion: '2.0.9' }), revoke(4, { revokeKids: ['k1'] }), { kid: 'k2', revokeKid: 'k2' });
    return HC.check();
  }).then(function (r) {
    assert.equal(r.ok, true);
    manifestVersion = '2.1.0';
    return HC.onInstalled({ reason: 'update' });
  }).then(function () {
    manifestVersion = '2.0.6';
    assert.equal(local.hotfixData, undefined, 'past maxVersion: dropped');
  });
});

test('no Ed25519 in this browser: the channel is off (fail closed), no error loop', function () {
  verifierBroken = true;
  publish(hotfix(13), null, { kid: 'k2', revokeKid: 'k2' });
  return HC.check().then(function (r) {
    assert.equal(r.ok, false);
    assert.equal(r.off, true);
    assert.includes(r.message, 'cannot check Ed25519');
    assert.equal(local.hotfixData, undefined);
    assert.equal(local.hotfixState.hotfixSeq, 12);
    verifierBroken = false;
  });
});

test('the real verifier without WebCrypto rejects (treated as off), never throws', function () {
  var saved = globalThis.crypto;
  try { globalThis.crypto = undefined; } catch (e) { /* read-only */ }
  return HC.webCryptoVerify(KEYS.k1, '{}', fakeSign(KEYS.k1, '{}')).then(function () {
    globalThis.crypto = saved;
    throw new Error('should reject');
  }, function (e) {
    globalThis.crypto = saved;
    assert.ok(e);
  });
});

// ---------------------------------------------------------------- channel ON: packaged GitHub Pages config
// From here on the packaged config is used as shipped (Pages URLs, packaged key id), on a fresh
// browser. Files are "signed" with the fake verifier under the packaged public key.
var PKID = Object.keys(CONFIG.hotfix.publicKeys)[0];
var GH_404 = '<!DOCTYPE html><html><head><title>Page not found · GitHub Pages</title></head><body>404</body></html>';
function pagesEnvelope(payload, opt) {
  var o = opt || {};
  var str = typeof payload === 'string' ? payload : JSON.stringify(payload);
  var kid = o.kid || PKID;
  var pub = CONFIG.hotfix.publicKeys[PKID];
  return JSON.stringify({ payload: str, sig: fakeSign(pub, o.badSig ? str + ' ' : str), kid: kid });
}
function pagesServe(url, what) {
  if (what === 'network') delete serve[url];
  else if (what === 404) serve[url] = { status: 404, text: GH_404 };
  else if (typeof what === 'number') serve[url] = { status: what, text: 'Server error' };
  else serve[url] = { status: 200, text: what };
}
function freshBrowser() {
  local = {}; dynamicRules = []; alarms = {}; fetches.length = 0; dnrFails = false; verifierBroken = false;
  manifestVersion = '2.0.7';
  HC._setConfig(CONFIG.hotfix);
}
// Every way a Pages file can be bad, for the hotfix file (revoke file 404) and for the revoke file.
function failureCases() {
  var good = hotfix(2, { minVersion: '2.0.7' });
  return [
    ['network error', 'network'], ['HTTP 500', 500], ['HTTP 503', 503],
    ['non-JSON (HTML page)', '<!DOCTYPE html><p>Maintenance</p>'], ['empty body', ''],
    ['bad signature', pagesEnvelope(good, { badSig: true })],
    ['wrong key id', pagesEnvelope(good, { kid: 'ed1-000000000000' })],
    ['expired', pagesEnvelope(hotfix(2, { minVersion: '2.0.7', issued: iso(-9 * DAY), expires: iso(-DAY) }))],
    ['too new for this version', pagesEnvelope(hotfix(2, { minVersion: '9.0.0' }))]
  ];
}
function revokeFailureCases() {
  return [
    ['network error', 'network'], ['HTTP 500', 500], ['non-JSON (HTML page)', '<html>oops</html>'],
    ['bad signature', pagesEnvelope(revoke(1, { revokeAllBelow: 1 }), { badSig: true })],
    ['wrong key id', pagesEnvelope(revoke(1, { revokeAllBelow: 1 }), { kid: 'ed1-000000000000' })],
    ['expired', pagesEnvelope(revoke(1, { revokeAllBelow: 1, issued: iso(-40 * DAY), expires: iso(-DAY) }))]
  ];
}

test('channel ON (packaged config): configured, check alarm every 6 h', function () {
  freshBrowser();
  assert.ok(HC.channelConfigured(), 'Pages URLs + packaged key: channel on');
  return HC.schedule().then(function () {
    assert.ok(alarms['as-hotfix-check'], 'check alarm');
    assert.equal(alarms['as-hotfix-check'].periodInMinutes, 360);
  });
});

test('channel ON, both Pages files 404: no hotfix, packaged data, quiet ok result, retried on the next alarm', function () {
  freshBrowser();
  var configBefore = JSON.stringify(CONFIG);
  pagesServe(PAGES_REVOKE_URL, 404);
  pagesServe(PAGES_HOTFIX_URL, 404);
  var n = dnrCalls, q = gQueued;
  return HC.schedule().then(function () {
    return HC.onAlarm({ name: 'as-hotfix-check' });
  }).then(function (r) {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.message, 'No hotfix published.');
    assert.deepEqual(fetches.map(function (f) { return f.url; }), [PAGES_REVOKE_URL, PAGES_HOTFIX_URL]);
    assert.equal(local.hotfixData, undefined, 'nothing applied');
    assert.equal(hotfixRules().length, 0);
    assert.equal(dnrCalls, n, 'no DNR change');
    assert.equal(gQueued, q, 'nothing queued against the packaged rules');
    assert.deepEqual(Object.keys(local), ['hotfixState'], 'only the channel bookkeeping is written');
    assert.equal(local.hotfixState.hotfixSeq, 0);
    assert.equal(local.hotfixState.killSwitch, false);
    assert.equal(local.hotfixState.lastResult.ok, true, 'a 404 is not an error');
    assert.equal(JSON.stringify(CONFIG), configBefore, 'packaged config intact');
    assert.ok(alarms['as-hotfix-check'], 'alarm kept: retried');
    return HC.onAlarm({ name: 'as-hotfix-check' });
  }).then(function (r) {
    assert.equal(r.ok, true);
    assert.equal(fetches.length, 4, 'fetched again on the next alarm');
    return HC.maintain(true);
  }).then(function () {
    assert.equal(local.hotfixData, undefined);
    assert.equal(hotfixRules().length, 0, 'start-up maintenance with nothing published: no rules');
    return HC.status();
  }).then(function (st) {
    assert.equal(st.configured, true);
    assert.equal(st.active, null);
  });
});

test('channel ON, nothing in use: every bad hotfix file (network, 500, HTML, bad signature, wrong kid, expired) applies nothing', function () {
  freshBrowser();
  var chain = Promise.resolve();
  pagesServe(PAGES_REVOKE_URL, 404);
  failureCases().forEach(function (c) {
    chain = chain.then(function () {
      pagesServe(PAGES_HOTFIX_URL, c[1]);
      return HC.onAlarm({ name: 'as-hotfix-check' });
    }).then(function (r) {
      assert.equal(r.ok, false, c[0] + ': ' + JSON.stringify(r));
      assert.notOk(r.off, c[0] + ': not reported as channel off');
      assert.equal(local.hotfixData, undefined, c[0] + ': nothing applied');
      assert.equal(hotfixRules().length, 0, c[0]);
      assert.equal(local.hotfixState.hotfixSeq, 0, c[0] + ': seq not raised');
      assert.equal(local.hotfixState.killSwitch, false, c[0]);
    });
  });
  return chain.then(function () {
    return HC.schedule();
  }).then(function () {
    assert.ok(alarms['as-hotfix-check'], 'still scheduled after failures');
    // No stuck state: once a good file is published it is taken.
    pagesServe(PAGES_HOTFIX_URL, pagesEnvelope(hotfix(2, { minVersion: '2.0.7' })));
    return HC.onAlarm({ name: 'as-hotfix-check' });
  }).then(function (r) {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(local.hotfixData.seq, 2);
  });
});

test('channel ON, nothing in use: a bad revoke file blocks a valid hotfix that round (fail closed)', function () {
  freshBrowser();
  var chain = Promise.resolve();
  pagesServe(PAGES_HOTFIX_URL, pagesEnvelope(hotfix(1, { minVersion: '2.0.7' })));
  revokeFailureCases().forEach(function (c) {
    chain = chain.then(function () {
      pagesServe(PAGES_REVOKE_URL, c[1]);
      var n = fetches.length;
      return HC.onAlarm({ name: 'as-hotfix-check' }).then(function (r) {
        assert.equal(r.ok, false, c[0] + ': ' + JSON.stringify(r));
        assert.equal(fetches.length, n + 1, c[0] + ': hotfix file not even fetched');
        assert.equal(local.hotfixData, undefined, c[0]);
        assert.equal(hotfixRules().length, 0, c[0]);
        assert.equal(local.hotfixState.revokeSeq, 0, c[0]);
      });
    });
  });
  return chain;
});

test('channel ON, hotfix in use: every failure (either file) keeps it; 404 keeps it; expiry then drops it', function () {
  freshBrowser();
  pagesServe(PAGES_REVOKE_URL, 404);
  pagesServe(PAGES_HOTFIX_URL, pagesEnvelope(hotfix(1, { minVersion: '2.0.7' })));
  var chain = HC.schedule().then(function () {
    return HC.onAlarm({ name: 'as-hotfix-check' });
  }).then(function (r) {
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(hotfixRules().length, 1);
  });
  function kept(label) {
    assert.equal(local.hotfixData.seq, 1, label + ': last good hotfix kept');
    assert.deepEqual(hotfixRules(), H.networkRulesToDnr(NET), label + ': its rules kept');
    assert.equal(local.hotfixState.hotfixSeq, 1, label);
  }
  failureCases().forEach(function (c) {
    chain = chain.then(function () {
      pagesServe(PAGES_REVOKE_URL, 404);
      pagesServe(PAGES_HOTFIX_URL, c[1]);
      return HC.onAlarm({ name: 'as-hotfix-check' });
    }).then(function (r) {
      assert.equal(r.ok, false, 'hotfix file ' + c[0]);
      kept('hotfix file ' + c[0]);
    });
  });
  revokeFailureCases().forEach(function (c) {
    chain = chain.then(function () {
      pagesServe(PAGES_REVOKE_URL, c[1]);
      pagesServe(PAGES_HOTFIX_URL, pagesEnvelope(hotfix(2, { minVersion: '2.0.7' })));
      return HC.onAlarm({ name: 'as-hotfix-check' });
    }).then(function (r) {
      assert.equal(r.ok, false, 'revoke file ' + c[0]);
      kept('revoke file ' + c[0]);
    });
  });
  return chain.then(function () {
    pagesServe(PAGES_REVOKE_URL, 404);
    pagesServe(PAGES_HOTFIX_URL, 404);
    return HC.onAlarm({ name: 'as-hotfix-check' });
  }).then(function (r) {
    assert.equal(r.ok, true);
    kept('both files 404 (taking hotfix.json down does not withdraw a taken hotfix; a revoke file does)');
    var real = Date.now;
    Date.now = function () { return real() + 8 * DAY; };
    return HC.onAlarm({ name: 'as-hotfix-check' }).then(function (r2) {
      Date.now = real;
      return r2;
    }, function (e) { Date.now = real; throw e; });
  }).then(function (r) {
    assert.equal(r.ok, true, '404 after expiry: still a quiet result');
    assert.equal(local.hotfixData, undefined, 'expired: dropped');
    assert.equal(hotfixRules().length, 0, 'back to packaged data');
    assert.ok(alarms['as-hotfix-check'], 'still scheduled');
    manifestVersion = '2.0.6';
  });
});

test('no popup or options page reads the hotfix state: a 404 or failed check is never shown to the user', function () {
  ['src/popup/popup.js', 'src/popup/popup.html', 'src/options/options.js', 'src/options/options.html',
    'src/options/scamshield.js', 'src/options/requestlog.js', 'src/warning/warning.js'].forEach(function (f) {
    assert.notOk(/hotfix/i.test(readFile(f)), f + ' mentions the hotfix channel');
  });
});
