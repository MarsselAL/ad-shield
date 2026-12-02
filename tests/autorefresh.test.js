/*
 * Auto-refresh countdown (src/page/autorefresh.js): a stuck player is reloaded after a cancellable
 * countdown, judged on visible, unthrottled time only (a background tab is never declared dead),
 * never during a deliberate hold, while typing in chat, paused or in picture-in-picture, and at
 * most once per tab per minIntervalMs. Fake video, document, timers, storage and UI.
 */
loadSrc('src/config.js', 'src/page/autorefresh.js');
var ns = __TAS__;
var cfg = ns.config;
var rc = cfg.recovery;
var S = cfg.health.sampleMs;
var quietLog = { debug: function () {}, info: function () {}, warn: function () {}, error: function () {} };

function makeEnv(o) {
  o = o || {};
  var env = { t: 1000000, events: [], reloads: 0, timers: {}, nextId: 1, listeners: {}, enabled: true, ui: [], store: {} };
  var ct = 10;
  var video = { nodeName: 'VIDEO', currentSrc: 'blob:https://www.twitch.tv/abc', paused: false, ended: false, error: null };
  Object.defineProperty(video, 'currentTime', { get: function () { return ct; } });
  env.video = video;
  env.doc = {
    visibilityState: 'visible', activeElement: null, pictureInPictureElement: null,
    querySelectorAll: function () { return [video]; },
    addEventListener: function (type, fn) { (env.listeners[type] = env.listeners[type] || []).push(fn); }
  };
  env.fire = function (type, target) {
    var e = { type: type, target: target || video, isTrusted: true };
    (env.listeners[type] || []).forEach(function (fn) { fn(e); });
  };
  var storage = o.noStorage ? null : {
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(env.store, k) ? env.store[k] : null; },
    setItem: function (k, v) { env.store[k] = String(v); }
  };
  env.r = ns.autoRefresh.createAutoRefresh({
    cfg: cfg, log: quietLog, doc: env.doc, win: {},
    isEnabled: function () { return env.enabled; },
    emit: function (n, d) { env.events.push({ name: n, data: d }); },
    now: function () { return env.t; },
    setInterval: function (fn, ms) { var id = env.nextId++; env.timers[id] = { fn: fn, ms: ms }; return id; },
    clearInterval: function (id) { delete env.timers[id]; },
    storage: storage,
    reload: function () { env.reloads++; },
    ui: {
      show: function (s, onCancel) { env.ui.push('show:' + s); env.cancelBtn = onCancel; },
      update: function (s) { env.ui.push('update:' + s); },
      hide: function () { env.ui.push('hide'); }
    }
  });
  /** ms pass in sample steps (gap: ms between samples); the playhead moves when playing. */
  env.run = function (ms, playing, gap) {
    var step = gap || S;
    for (var done = 0; done < ms; done += step) {
      env.t += step;
      if (playing) ct += step / 1000;
      Object.keys(env.timers).forEach(function (id) { if (env.timers[id]) env.timers[id].fn(); });
    }
  };
  env.names = function () { return env.events.map(function (e) { return e.name; }); };
  env.armed = function () { return Object.keys(env.timers).length; };
  return env;
}

/** Stuck long enough for a countdown (one sample to start the clock, then stuckMs). */
function stuckFor(env) { env.run(rc.stuckMs + 2 * S, false); }

test('config: 5 s countdown, at most once per 10 min, judged only on visible time', function () {
  assert.equal(rc.countdownMs, 5000);
  assert.equal(rc.minIntervalMs, 600000);
  assert.ok(rc.maxSampleGapMs > S && rc.maxSampleGapMs < rc.stuckMs);
  assert.ok(rc.stuckMs > cfg.health.nudge.frozenMs, 'the one nudge goes first');
});

test('idle: no timer until something can wedge the player (worker event or video trouble)', function () {
  var env = makeEnv();
  assert.equal(env.armed(), 0);
  env.r.onEvent('health', {});
  assert.equal(env.armed(), 0, 'other events do not arm');
  env.r.onEvent('ad-detected', { channel: 'c' });
  assert.equal(env.armed(), 1);
  env.r.onEvent('playlist-switch', { to: 'backup:embed' });
  assert.equal(env.armed(), 1, 'never two timers');
  var env2 = makeEnv();
  env2.fire('error', { nodeName: 'VIDEO', currentSrc: 'https://m.media-amazon.com/ad.mp4' });
  assert.equal(env2.armed(), 0, 'an ad video is not the player');
  env2.fire('stalled');
  assert.equal(env2.armed(), 1);
});

test('playing fine: no countdown, and the sampler stops after a quiet minute', function () {
  var env = makeEnv();
  env.r.onEvent('playlist-switch', { to: 'native' });
  env.run(120000, true);
  assert.deepEqual(env.names(), []);
  assert.equal(env.armed(), 0, 'disarmed');
});

test('frozen while visible for stuckMs: countdown, then one reload after countdownMs', function () {
  var env = makeEnv();
  env.r.onEvent('ad-detected', {});
  stuckFor(env);
  assert.ok(env.r.isCountingDown());
  assert.deepEqual(env.names(), ['recovery-countdown']);
  assert.equal(env.ui[0], 'show:5');
  assert.equal(env.reloads, 0, 'not yet');
  env.run(rc.countdownMs, false);
  assert.equal(env.reloads, 1);
  assert.deepEqual(env.names(), ['recovery-countdown', 'recovery-reload']);
  assert.ok(env.store[rc.storageKey], 'time stored per tab');
  env.run(60000, false);
  assert.equal(env.reloads, 1, 'once');
});

test('video.error (e.g. error 4000) counts as stuck even when the player paused the video', function () {
  var env = makeEnv();
  env.video.paused = true;
  env.video.error = { code: 4 };
  env.fire('error');
  stuckFor(env);
  env.run(rc.countdownMs, false);
  assert.equal(env.reloads, 1);
});

test('background tab: hidden time and throttled samples never count (worker not declared dead)', function () {
  var env = makeEnv();
  env.r.onEvent('playlist-switch', { to: 'backup:embed' });
  env.doc.visibilityState = 'hidden';
  env.run(10 * 60000, false);
  assert.equal(env.r.isCountingDown(), false, 'hidden');
  env.doc.visibilityState = 'visible';
  env.run(5 * 60000, false, 60000); // throttled: one sample per minute
  assert.equal(env.r.isCountingDown(), false, 'throttled samples');
  env.fire('visibilitychange');
  env.run(rc.visibleGraceMs - S, false);
  assert.equal(env.r.isCountingDown(), false, 'grace after the tab is shown');
  assert.deepEqual(env.names(), []);
  env.run(rc.stuckMs + 2 * S, false);
  assert.equal(env.r.isCountingDown(), true, 'really stuck once visible: countdown');
});

test('paused by the viewer: not stuck', function () {
  var env = makeEnv();
  env.r.onEvent('ad-detected', {});
  env.video.paused = true;
  env.run(10 * 60000, false);
  assert.deepEqual(env.names(), []);
});

test('deliberate hold (fMP4 silent hold / blanked preroll): never judged until it ends', function () {
  var env = makeEnv();
  env.r.onEvent('playlist-switch', { to: 'hold' });
  env.run(5 * 60000, false);
  assert.deepEqual(env.names(), [], 'hold');
  env.r.onEvent('playlist-switch', { to: 'blanked' });
  env.run(60000, false);
  assert.deepEqual(env.names(), [], 'blanked');
  env.r.onEvent('ad-end', {});
  stuckFor(env);
  assert.ok(env.r.isCountingDown(), 'stuck after the break: countdown');
});

test('countdown waits while typing in chat, paused or in picture-in-picture; resumes after', function () {
  var env = makeEnv();
  env.r.onEvent('ad-detected', {});
  stuckFor(env);
  var input = { nodeName: 'TEXTAREA' };
  env.doc.activeElement = input;
  env.run(60000, false);
  assert.equal(env.reloads, 0, 'chat input focused');
  env.doc.activeElement = null;
  env.fire('keydown', input);
  env.run(rc.typingWindowMs - S, false);
  assert.equal(env.reloads, 0, 'just typed');
  env.doc.pictureInPictureElement = env.video;
  env.run(60000, false);
  assert.equal(env.reloads, 0, 'picture-in-picture');
  env.doc.pictureInPictureElement = null;
  env.video.paused = true;
  env.run(60000, false);
  assert.equal(env.reloads, 0, 'paused');
  env.video.paused = false;
  env.run(rc.countdownMs + S, false);
  assert.equal(env.reloads, 1, 'counted down once nothing holds it');
});

test('playhead moves again during the countdown: cancelled silently, no reload', function () {
  var env = makeEnv();
  env.r.onEvent('ad-detected', {});
  stuckFor(env);
  env.run(S, true);
  assert.equal(env.r.isCountingDown(), false);
  assert.deepEqual(env.names(), ['recovery-countdown', 'recovery-cancelled']);
  assert.equal(env.events[1].data.why, 'recovered');
  assert.equal(env.ui[env.ui.length - 1], 'hide');
  env.run(60000, false);
  assert.equal(env.reloads, 0);
});

test('Cancel button: no reload, and no second countdown within minIntervalMs (sessionStorage)', function () {
  var env = makeEnv();
  env.r.onEvent('ad-detected', {});
  stuckFor(env);
  env.cancelBtn();
  assert.equal(env.r.isCountingDown(), false);
  env.run(5 * 60000, false);
  assert.equal(env.reloads, 0);
  assert.equal(env.names().filter(function (n) { return n === 'recovery-countdown'; }).length, 1);
  // A reloaded page in the same tab sees the stored time.
  var env2 = makeEnv();
  env2.store = env.store;
  env2.t = env.t;
  env2.r.onEvent('ad-detected', {});
  stuckFor(env2);
  assert.equal(env2.r.isCountingDown(), false, 'within 10 min of the last one');
  env2.t += rc.minIntervalMs;
  env2.r.onEvent('ad-detected', {});
  stuckFor(env2);
  assert.equal(env2.r.isCountingDown(), true, 'allowed again later');
});

test('no sessionStorage: at most once per page', function () {
  var env = makeEnv({ noStorage: true });
  env.r.onEvent('ad-detected', {});
  stuckFor(env);
  env.cancelBtn();
  env.t += 2 * rc.minIntervalMs;
  env.r.onEvent('ad-detected', {});
  stuckFor(env);
  assert.equal(env.r.isCountingDown(), false);
});

test('switched off: nothing arms; a running countdown is cancelled', function () {
  var env = makeEnv();
  env.enabled = false;
  env.r.onEvent('ad-detected', {});
  assert.equal(env.armed(), 0);
  env.enabled = true;
  env.r.onEvent('ad-detected', {});
  stuckFor(env);
  env.enabled = false;
  env.run(rc.countdownMs * 2, false);
  assert.equal(env.reloads, 0);
  assert.equal(env.armed(), 0);
  assert.ok(env.names().indexOf('recovery-cancelled') !== -1);
});
