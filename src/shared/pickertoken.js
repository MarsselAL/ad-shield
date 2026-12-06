/*
 * One-time secret for the element picker's save message (src/content/picker.js ->
 * as-picker-save in src/background/general.js). Pure functions, loaded by the popup, the service
 * worker and the jsc tests. No chrome.* use.
 *
 * Only the popup's on-demand injection hands the secret out: "Hide an element on this page"
 * makes 16 random bytes (crypto.getRandomValues), stores { token, documentId, exp } in
 * chrome.storage.session under key(tabId) (session storage stays out of reach of content
 * scripts: default TRUSTED_CONTEXTS access level, never changed) and gives the token to the
 * picker's isolated world. The background saves a selector only when the message carries that
 * token, from the top frame of the same document, before exp; it removes the token after a
 * successful save (single use). Any other AdBrake content script, or a page that found a way to
 * make one send messages, cannot save a selector without the user opening the picker.
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__ = root.__TAS__ || {};

  var PREFIX = 'pickerToken:';
  var TTL_MS = 30 * 60 * 1000;
  var HEX32 = /^[0-9a-f]{32}$/;
  var REFUSED = 'Open the picker from the AdBrake button to save.';

  /** chrome.storage.session key of a tab's token. */
  function key(tabId) {
    return PREFIX + tabId;
  }

  /**
   * Token record from 16 random bytes (Uint8Array or array of 0..255), the documentId of the
   * picker's frame (string, or anything else for unknown) and the time in ms. null when the
   * bytes are not 16 bytes.
   */
  function create(randomBytes16, documentId, now) {
    var b = randomBytes16;
    if (!b || typeof b.length !== 'number' || b.length !== 16) return null;
    var hex = '';
    for (var i = 0; i < 16; i++) {
      var v = b[i];
      if (typeof v !== 'number' || v !== Math.floor(v) || v < 0 || v > 255) return null;
      hex += (v < 16 ? '0' : '') + v.toString(16);
    }
    return { token: hex, documentId: typeof documentId === 'string' ? documentId : null, exp: (typeof now === 'number' ? now : 0) + TTL_MS };
  }

  /** Compares two 32-hex strings without stopping at the first difference. */
  function same(a, b) {
    var diff = 0;
    for (var i = 0; i < 32; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }

  /**
   * Why a save must be refused, or null when it may go ahead.
   * stored: the record from storage.session; msgToken: msg.token; sender: the runtime
   * MessageSender ({ frameId, documentId }); now: ms.
   */
  function check(stored, msgToken, sender, now) {
    if (!stored || typeof stored !== 'object' || typeof stored.token !== 'string' || !HEX32.test(stored.token) ||
        typeof stored.exp !== 'number') return 'no-token';
    if (typeof msgToken !== 'string' || !HEX32.test(msgToken)) return 'bad-token';
    if (!same(stored.token, msgToken)) return 'wrong-token';
    if (typeof now !== 'number' || now >= stored.exp) return 'expired';
    if (!sender || sender.frameId !== 0) return 'frame';
    if (typeof stored.documentId === 'string' && typeof sender.documentId === 'string' &&
        stored.documentId !== sender.documentId) return 'document';
    return null;
  }

  ns.pickerToken = {
    PREFIX: PREFIX,
    TTL_MS: TTL_MS,
    REFUSED: REFUSED,
    key: key,
    create: create,
    check: check
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
