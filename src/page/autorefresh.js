/*
 * Auto-refresh countdown (MAIN world, Twitch only). Numbers in cfg.recovery; docs/ARCHITECTURE.md
 * "Auto-refresh countdown". Idea from TTV-AB 28.0.2 (changelog only; no code taken).
 *
 * When the main Twitch <video> is stuck and stays stuck (the one nudge of health.js did not help),
 * a small notice counts down cfg.recovery.countdownMs with a Cancel button, then the tab reloads.
 *
 * Armed only after something that can wedge the player: a worker event (ad-detected,
 * playlist-switch, ad-held, ad-blanked) or an 'error' / 'stalled' / 'waiting' event of a video.
 * While armed, one sample every cfg.health.sampleMs; disarmed again once playback has been fine
 * for a while. No timer otherwise.
 *
 * "Stuck" is judged only on visible, unthrottled time (a background tab is never declared dead):
 *  - tab hidden: the clock restarts; after the tab is shown again the first visibleGraceMs never
 *    count (the player catches up by itself);
 *  - two samples more than maxSampleGapMs apart (timers throttled): the clock restarts;
 *  - video paused (by the viewer or the player) and no video.error: not stuck;
 *  - video.error set, or the playhead not advancing while playing, for stuckMs: stuck;
 *  - never while the worker holds the player on purpose (serving 'hold' or 'blanked': fMP4
 *    silent hold, blanked preroll) until that ends (another playlist-switch, or ad-end).
 * The countdown only runs down while the tab is visible, the viewer is not typing (a key in an
 * input / textarea / contenteditable in the last typingWindowMs, or one focused), the video is not
 * paused without an error and picture-in-picture is off. It stops for good when the playhead moves
 * again or the viewer cancels. At most one countdown per tab per minIntervalMs (sessionStorage,
 * so the limit survives the reload it causes; without storage: once per page).
 *
 * opts.isEnabled() false: nothing starts, a running countdown is cancelled. Every step is wrapped.
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__;
  if (!ns || !ns.config) throw new Error('[TAS] autorefresh.js needs config.js first');

  var ARM_EVENTS = ['ad-detected', 'playlist-switch', 'ad-held', 'ad-blanked', 'ad-end'];
  var DISARM_AFTER_MS = 60000; // fine this long after the last arm: the sampler stops

  /**
   * @param opts { cfg, log, doc, win, isEnabled, emit(name, data),
   *               now?, setInterval?, clearInterval?, storage? (sessionStorage-like or null),
   *               reload?(), ui? ({ show(seconds, onCancel), update(seconds), hide() }) }
   */
  function createAutoRefresh(opts) {
    var cfg = opts.cfg;
    var rc = cfg.recovery;
    var sampleMs = cfg.health.sampleMs;
    var log = opts.log;
    var doc = opts.doc;
    var win = opts.win;
    var now = opts.now || function () { return Date.now(); };
    var setIv = opts.setInterval || function (f, ms) { return setInterval(f, ms); };
    var clearIv = opts.clearInterval || function (id) { clearInterval(id); };
    var emit = opts.emit || function () {};
    var isEnabled = opts.isEnabled || function () { return true; };
    var reload = opts.reload || function () { win.location.reload(); };
    var ui = opts.ui || domUi(doc);
    var storage = opts.storage !== undefined ? opts.storage : sessionStore(win);

    var timer = null;
    var armedAt = -Infinity;
    var lastSampleAt = null;
    var lastTime = null;           // playhead at the last sample
    var stuckSince = null;         // visible, unthrottled stuck time starts here
    var visibleSince = -Infinity;  // tab shown again at (grace period)
    var lastTypingAt = -Infinity;
    var countdown = null;          // { left (ms), lastAt }
    var usedThisPage = false;
    var holding = false;           // the worker serves a hold / blanked playlist on purpose

    function visible() {
      return !doc || doc.visibilityState === undefined || doc.visibilityState === 'visible';
    }

    function isMainVideo(v) {
      return !!v && v.nodeName === 'VIDEO' && String(v.currentSrc || v.src || '').indexOf('blob:') === 0;
    }

    function findVideo() {
      var vids = doc.querySelectorAll(cfg.player.videoSelector);
      for (var i = 0; i < vids.length; i++) if (isMainVideo(vids[i])) return vids[i];
      return null;
    }

    function isTypingTarget(t) {
      if (!t) return false;
      var tag = String(t.nodeName || '').toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA' || !!t.isContentEditable;
    }

    function typing(t) {
      if (t - lastTypingAt <= rc.typingWindowMs) return true;
      try { return isTypingTarget(doc.activeElement); } catch (e) { return false; }
    }

    function pip() {
      try { return !!doc.pictureInPictureElement; } catch (e) { return false; }
    }

    // ------------------------------------------------------------- rate limit (per tab)
    function lastUsedAt() {
      try {
        var v = storage ? parseInt(storage.getItem(rc.storageKey), 10) : NaN;
        return isNaN(v) ? -Infinity : v;
      } catch (e) { return -Infinity; }
    }

    function allowed(t) {
      if (usedThisPage) return false;
      return t - lastUsedAt() >= rc.minIntervalMs;
    }

    function markUsed(t) {
      usedThisPage = true;
      try { if (storage) storage.setItem(rc.storageKey, String(t)); } catch (e) { /* once per page then */ }
    }

    // ------------------------------------------------------------- sampler
    function arm() {
      if (!isEnabled()) return;
      armedAt = now();
      if (timer === null) {
        lastSampleAt = null;
        lastTime = null;
        stuckSince = null;
        timer = setIv(sample, sampleMs);
      }
    }

    function disarm() {
      if (timer !== null) { clearIv(timer); timer = null; }
      lastSampleAt = null;
      lastTime = null;
      stuckSince = null;
    }

    function sample() {
      try {
        if (!isEnabled()) { cancel('disabled'); disarm(); return; }
        var t = now();
        var gap = lastSampleAt === null ? 0 : t - lastSampleAt;
        lastSampleAt = t;
        var v = findVideo();
        var time = v ? v.currentTime : null;
        var moved = v && lastTime !== null && Math.abs(time - lastTime) > 0.05;
        lastTime = time;

        if (countdown) { tickCountdown(v, t, moved); return; }

        if (holding || !visible() || gap > rc.maxSampleGapMs || t - visibleSince < rc.visibleGraceMs) {
          stuckSince = null; // a deliberate hold, background or throttled time never counts
          return;
        }
        var broken = !!(v && v.error);
        var frozen = !!v && !v.paused && !v.ended && !moved;
        if (!broken && !frozen) {
          stuckSince = null;
          if (t - armedAt > DISARM_AFTER_MS) disarm();
          return;
        }
        if (stuckSince === null) { stuckSince = t; return; }
        if (t - stuckSince >= rc.stuckMs && allowed(t)) startCountdown(t, broken ? 'error' : 'frozen');
      } catch (e) {
        log.warn('recovery sample failed', e && e.message);
        disarm();
      }
    }

    // ------------------------------------------------------------- countdown
    function startCountdown(t, why) {
      countdown = { left: rc.countdownMs, lastAt: t };
      markUsed(t);
      log.debug('player stuck (' + why + '): reload countdown');
      emit('recovery-countdown', { why: why, seconds: Math.ceil(rc.countdownMs / 1000) });
      try { ui.show(Math.ceil(rc.countdownMs / 1000), function () { cancel('viewer'); }); } catch (e) { /* no notice */ }
    }

    function waiting(v, t) {
      return !visible() || typing(t) || pip() || (!!v && v.paused && !v.error);
    }

    function tickCountdown(v, t, moved) {
      if (moved && v && !v.paused) { cancel('recovered'); return; }
      var dt = t - countdown.lastAt;
      countdown.lastAt = t;
      if (waiting(v, t) || dt > rc.maxSampleGapMs) return; // paused countdown
      countdown.left -= dt;
      if (countdown.left > 0) {
        try { ui.update(Math.ceil(countdown.left / 1000)); } catch (e) { /* ignore */ }
        return;
      }
      countdown = null;
      try { ui.hide(); } catch (e) { /* ignore */ }
      disarm();
      emit('recovery-reload', {});
      try { reload(); } catch (e) { log.warn('reload failed', e && e.message); }
    }

    function cancel(why) {
      if (!countdown) return;
      countdown = null;
      stuckSince = null;
      try { ui.hide(); } catch (e) { /* ignore */ }
      emit('recovery-cancelled', { why: why });
    }

    // ------------------------------------------------------------- listeners
    function onVideoTrouble(e) {
      try { if (isMainVideo(e && e.target)) arm(); } catch (err) { /* ignore */ }
    }

    function onKey(e) {
      try { if (e && e.isTrusted !== false && isTypingTarget(e.target)) lastTypingAt = now(); } catch (err) { /* ignore */ }
    }

    function onVisibility() {
      try { if (visible()) { visibleSince = now(); stuckSince = null; } } catch (err) { /* ignore */ }
    }

    if (doc && typeof doc.addEventListener === 'function') {
      // Media events do not bubble, but a capturing listener on the document sees them.
      ['error', 'stalled', 'waiting'].forEach(function (type) { doc.addEventListener(type, onVideoTrouble, true); });
      doc.addEventListener('keydown', onKey, true);
      doc.addEventListener('visibilitychange', onVisibility, true);
    }

    function onEvent(name, data) {
      try {
        if (!isEnabled()) return;
        if (name === 'playlist-switch') holding = !!data && (data.to === 'hold' || data.to === 'blanked');
        else if (name === 'ad-end') holding = false;
        if (ARM_EVENTS.indexOf(name) !== -1) arm();
      } catch (e) {
        log.warn('recovery event failed', e && e.message);
      }
    }

    return {
      onEvent: onEvent,
      sample: sample,
      isArmed: function () { return timer !== null; },
      isCountingDown: function () { return !!countdown; },
      cancel: function () { cancel('viewer'); }
    };
  }

  function sessionStore(win) {
    try { return win && win.sessionStorage ? win.sessionStorage : null; } catch (e) { return null; }
  }

  /** The notice: a closed shadow root at the bottom of the page, text only, one Cancel button. */
  function domUi(doc) {
    var host = null, label = null;
    function text(s) { return 'Stream stuck. Reloading in ' + s + ' s'; }
    return {
      show: function (seconds, onCancel) {
        if (!doc || !doc.createElement || host) return;
        host = doc.createElement('div');
        var shadow = host.attachShadow({ mode: 'closed' });
        var box = doc.createElement('div');
        box.setAttribute('role', 'status');
        box.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;' +
          'background:rgba(24,24,27,.92);color:#fff;font:14px/1.4 system-ui,sans-serif;padding:10px 14px;' +
          'border-radius:8px;display:flex;gap:12px;align-items:center;box-shadow:0 4px 16px rgba(0,0,0,.4)';
        label = doc.createElement('span');
        label.textContent = text(seconds);
        var btn = doc.createElement('button');
        btn.type = 'button';
        btn.textContent = 'Cancel';
        btn.style.cssText = 'font:inherit;color:#fff;background:#e11d48;border:0;border-radius:6px;padding:4px 10px;cursor:pointer';
        btn.addEventListener('click', function () { onCancel(); });
        box.appendChild(label);
        box.appendChild(btn);
        shadow.appendChild(box);
        (doc.body || doc.documentElement).appendChild(host);
      },
      update: function (seconds) { if (label) label.textContent = text(seconds); },
      hide: function () {
        if (host && host.parentNode) host.parentNode.removeChild(host);
        host = null; label = null;
      }
    };
  }

  ns.autoRefresh = { createAutoRefresh: createAutoRefresh };
})(typeof globalThis !== 'undefined' ? globalThis : this);
