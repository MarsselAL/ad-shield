/*
 * Safety rules for the element picker's in-page panel (src/content/picker.js). Pure functions,
 * injected with the picker (chrome.scripting.executeScript, ISOLATED world) and loaded by the jsc
 * tests. No chrome.* use.
 *
 * The panel lives in the page (a closed shadow root on <html>), so the page could try to:
 *  - drive it with synthetic events (dispatchEvent of a click or an Enter keydown reaches our
 *    capture listeners on window): every event the picker acts on must be isTrusted;
 *  - clickjack it: lay something over the panel (pointer-events:none, so the click still lands on
 *    our button) or fade / filter / transform it, so the user clicks "Hide" without seeing it.
 *    An IntersectionObserver with trackVisibility (Intersection Observer v2) reports isVisible
 *    false as soon as anything covers the panel or an effect changes how it looks; the action
 *    buttons and Enter do nothing while it is not visible;
 *  - swap what is under the cursor right before a click: actions need the panel to have been
 *    unchanged and visible for SETTLE_MS.
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__ = root.__TAS__ || {};

  var SETTLE_MS = 400;
  var IO_DELAY_MS = 100; // minimum for trackVisibility

  /** Only real user input counts (page scripts can dispatch events but not trusted ones). */
  function trusted(e) {
    return !!e && e.isTrusted === true;
  }

  /**
   * Visibility from an IntersectionObserver entry: true / false, or null when the browser has no
   * Intersection Observer v2 (no boolean isVisible), which the caller treats as "cannot tell".
   */
  function visibleFrom(entry) {
    if (!entry) return false;
    if (typeof entry.isVisible !== 'boolean') return entry.isIntersecting === false ? false : null;
    return entry.isVisible === true && entry.isIntersecting !== false;
  }

  /**
   * Why the panel's action (Hide / Enter) must not run now, or null when it may.
   * o: { trusted, visible (true | false | null), visibleSince (ms, when it last became visible),
   *      changedAt (ms, last change of the panel's content or position), now (ms) }.
   */
  function blockReason(o) {
    if (!o || !o.trusted) return 'untrusted';
    if (o.visible === false) return 'covered';
    var now = typeof o.now === 'number' ? o.now : 0;
    if (o.visible === true && typeof o.visibleSince === 'number' && now - o.visibleSince < SETTLE_MS) return 'settling';
    if (typeof o.changedAt === 'number' && now - o.changedAt < SETTLE_MS) return 'settling';
    return null;
  }

  /** Text for the panel when an action was refused. */
  function message(reason) {
    if (reason === 'covered') return 'Something on the page covers or changes this panel, so Hide is off. Move the panel or press Esc.';
    if (reason === 'settling') return 'Check the selection, then press Hide again.';
    return '';
  }

  ns.pickerGuard = {
    SETTLE_MS: SETTLE_MS,
    IO_DELAY_MS: IO_DELAY_MS,
    trusted: trusted,
    visibleFrom: visibleFrom,
    blockReason: blockReason,
    message: message
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
