/*
 * Scam shield settings on the options page (src/options/options.html + src/options/scamshield.js)
 * on a fake DOM and chrome.storage: one master switch and one switch per feature, matching the
 * stored keys of src/shared/scamshield.js; the feature switches are disabled while the shield is
 * off; a change is stored and decides which in-page scripts are registered (scriptPlan) and
 * whether the lookalike / phishing checks run; "Forget" clears both "Continue anyway" lists.
 */
globalThis.self = globalThis;

function flush() {
  var p = Promise.resolve();
  for (var i = 0; i < 30; i++) p = p.then(function () {});
  return p;
}

var HTML = readFile('src/options/options.html');
var KEYS = [];
HTML.replace(/data-sskey="([a-z]+)"/g, function (m, k) { KEYS.push(k); return m; });

var local = {};
var listeners = [];
globalThis.chrome = {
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
        listeners.forEach(function (fn) { fn(ch, 'local'); });
        return Promise.resolve();
      },
      remove: function (k) {
        var ch = {};
        [].concat(k).forEach(function (x) { ch[x] = {}; delete local[x]; });
        listeners.forEach(function (fn) { fn(ch, 'local'); });
        return Promise.resolve();
      }
    },
    onChanged: { addListener: function (fn) { listeners.push(fn); } }
  }
};

function makeEl(id) {
  var cls = {};
  return {
    id: id, hidden: false, textContent: '', checked: false, disabled: false, handlers: {},
    classList: { toggle: function (c, on) { if (on) cls[c] = true; else delete cls[c]; }, contains: function (c) { return !!cls[c]; } },
    addEventListener: function (t, fn) { (this.handlers[t] = this.handlers[t] || []).push(fn); },
    fire: function (t) { (this.handlers[t] || []).forEach(function (fn) { fn({}); }); }
  };
}

var byId = {};
['ss-allowed', 'ss-forget-row', 'ss-forget', 'ss-forget-done'].forEach(function (id) { byId[id] = makeEl(id); });
var inputs = KEYS.map(function (k) {
  var el = makeEl('in-' + k);
  var row = makeEl('row-' + k);
  el.getAttribute = function (a) { return a === 'data-sskey' ? k : null; };
  el.closest = function () { return row; };
  el.row = row;
  return el;
});
function input(k) { return inputs[KEYS.indexOf(k)]; }
globalThis.document = {
  getElementById: function (id) { return byId[id] || null; },
  querySelectorAll: function (sel) { return sel === 'input[data-sskey]' ? inputs : []; }
};

loadSrc('src/shared/scamshield.js');
var SS = globalThis.__TAS__.scamShield;
loadSrc('src/options/scamshield.js');

function toggle(k, on) { var el = input(k); el.checked = on; el.fire('change'); return flush(); }

test('options page: a master switch and one switch per stored feature key', function () {
  assert.deepEqual(KEYS, ['enabled', 'phishing', 'lookalike', 'clickfix', 'wallet']);
  assert.deepEqual(KEYS.slice().sort(), Object.keys(SS.defaults()).sort(), 'every stored key has a switch');
});

test('options page: defaults all on (ClickFix, wallet and lookalike included), nothing disabled', function () {
  return flush().then(function () {
    KEYS.forEach(function (k) {
      assert.equal(input(k).checked, true, k);
      assert.equal(input(k).disabled, false, k);
    });
  });
});

test('options page: a feature switch is stored and removes only that feature', function () {
  return toggle('wallet', false).then(function () {
    assert.deepEqual(local.scamShield, { enabled: true, phishing: true, clickfix: true, wallet: false, lookalike: true });
    assert.deepEqual(SS.scriptPlan(local.scamShield, {}).map(function (x) { return x.id; }), ['ss-clickfix', 'ss-guard']);
    return toggle('lookalike', false);
  }).then(function () {
    assert.equal(SS.lookalikeOn(local.scamShield, {}), false);
    assert.equal(SS.phishingOn(local.scamShield, {}), true);
    return toggle('clickfix', false);
  }).then(function () {
    assert.deepEqual(SS.scriptPlan(local.scamShield, {}), [], 'no MAIN-world script while both are off');
    return toggle('wallet', true);
  }).then(function () {
    return toggle('clickfix', true);
  }).then(function () {
    return toggle('lookalike', true);
  });
});

test('options page: shield off disables the feature switches and turns every feature off', function () {
  return toggle('enabled', false).then(function () {
    ['phishing', 'lookalike', 'clickfix', 'wallet'].forEach(function (k) {
      assert.equal(input(k).disabled, true, k);
      assert.ok(input(k).row.classList.contains('off'), k);
      assert.equal(input(k).checked, true, k + ' keeps its own value');
    });
    assert.deepEqual(SS.scriptPlan(local.scamShield, {}), []);
    assert.equal(SS.lookalikeOn(local.scamShield, {}), false);
    assert.equal(SS.phishingOn(local.scamShield, {}), false);
    return toggle('enabled', true);
  }).then(function () {
    assert.equal(input('wallet').disabled, false);
    assert.notOk(input('wallet').row.classList.contains('off'));
  });
});

test('options page: remembered sites of both lists are shown; Forget clears both', function () {
  return chrome.storage.local.set({ scamShieldAllow: ['evil.test'], scamShieldAllowLook: ['paypa1.com'] }).then(flush).then(function () {
    assert.equal(byId['ss-allowed'].textContent, 'Sites you chose to open anyway: evil.test, paypa1.com.');
    assert.equal(byId['ss-forget-row'].hidden, false);
    byId['ss-forget'].fire('click');
    return flush();
  }).then(function () {
    assert.equal(local.scamShieldAllow, undefined);
    assert.equal(local.scamShieldAllowLook, undefined);
    assert.equal(byId['ss-forget-row'].hidden, true);
    assert.equal(byId['ss-forget-done'].textContent, 'Forgotten.');
  });
});
