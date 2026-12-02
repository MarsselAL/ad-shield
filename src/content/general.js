/*
 * General page script (ISOLATED world, top frame, document_start, all http(s) sites except the
 * allowlist). Registered by src/background/general.js only while ad or cookie-banner hiding is
 * on. Deliberately tiny: no MutationObserver, no DOM scanning loop, no timers that repeat.
 *
 *  1. Looks up the page host in its shard's host list in chrome.storage.local
 *     ("siteHosts/<shard>", written by src/background/general.js; blocking.siteWorkerHosts) and
 *     in "My filters". Only when the host or a parent has site data or a filter (or the list is
 *     not there yet) does it say hello to the background ({type: 'as-page'}), which wakes the
 *     service worker and injects this site's cosmetic CSS (EasyList / EasyList Cookie List site
 *     rules) with chrome.scripting.insertCSS. Elsewhere the worker is not woken at all.
 *     Generic hiding needs no script at all: it is a registered CSS file.
 *  2. Once, after the page has loaded and the browser is idle, checks whether one of this
 *     site's cookie-banner selectors matched, and if so reports one "banner hidden" for the
 *     popup count.
 *  3. Answers {type: 'as-page-t'} (popup, background) with the page's time origin, so the popup
 *     counts this page's requests even when no hello was sent.
 */
(function (root) {
  'use strict';
  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return;
  if (root.__as_general_installed__) return;
  root.__as_general_installed__ = true;
  var doc = root.document;
  var host = root.location && root.location.hostname;
  if (!host || !doc) return;

  function send(msg) {
    try {
      var p = chrome.runtime.sendMessage(msg);
      return p && typeof p.then === 'function' ? p.catch(function () { return null; }) : Promise.resolve(null);
    } catch (e) {
      return Promise.resolve(null); // extension reloaded or disabled
    }
  }

  function checkOnce(selectors) {
    for (var i = 0; i < selectors.length; i++) {
      try {
        if (doc.querySelector(selectors[i])) { send({ type: 'as-banner', t: t }); return true; }
      } catch (e) { /* selector not supported by this browser */ }
    }
    return false;
  }

  function later(selectors) {
    var run = function () {
      if (typeof root.requestIdleCallback === 'function') root.requestIdleCallback(function () { checkOnce(selectors); }, { timeout: 3000 });
      else checkOnce(selectors);
    };
    var wait = function () { setTimeout(run, 1500); };
    if (doc.readyState === 'complete') wait();
    else root.addEventListener('load', wait, { once: true });
  }

  var t = 0;
  try { t = Math.floor(root.performance.timeOrigin); } catch (e) { t = 0; }

  // Same shard function as blocking.siteShard / tools/cosmetic.py (tests/general.test.js checks).
  var SHARDS = 128;
  var SLD = ' ac co com edu gob gov gv ltd mil ne net nhs nic or org plc sch ';
  function shardName(h) {
    var l = h.split('.');
    var k = l.length <= 2 ? h : l.slice(SLD.indexOf(' ' + l[l.length - 2] + ' ') !== -1 ? -3 : -2).join('.');
    var x = 0x811c9dc5;
    for (var i = 0; i < k.length; i++) { x ^= k.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; }
    var n = (x >>> 0) % SHARDS;
    return (n < 16 ? '0' : '') + n.toString(16);
  }

  /** Resolves true when the background has something for this page (or we cannot tell). */
  function needsBackground(h) {
    var labels = h.split('.'), cands = [];
    for (var i = 0; i < labels.length; i++) cands.push(labels.slice(i).join('.'));
    var key = 'siteHosts/' + shardName(h);
    var p;
    try { p = chrome.storage.local.get([key, 'userFilters']); } catch (e) { return Promise.resolve(true); }
    if (!p || typeof p.then !== 'function') return Promise.resolve(true);
    return p.then(function (r) {
      var list = r && r[key];
      if (!Array.isArray(list)) return true;
      var uf = r.userFilters && typeof r.userFilters === 'object' ? r.userFilters : {};
      for (var j = 0; j < cands.length; j++) {
        if (list.indexOf(cands[j]) !== -1) return true;
        if (Object.prototype.hasOwnProperty.call(uf, cands[j]) && Array.isArray(uf[cands[j]]) && uf[cands[j]].length) return true;
      }
      return false;
    }, function () { return true; });
  }

  try {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || msg.type !== 'as-page-t' || !sender || sender.id !== chrome.runtime.id) return false;
      sendResponse({ t: t });
      return false;
    });
  } catch (e) { /* no listener: the popup falls back to the stored page time */ }

  needsBackground(String(host).toLowerCase().replace(/\.$/, '')).then(function (need) {
    if (!need) return;
    send({ type: 'as-page', host: host, t: t }).then(function (resp) {
      var sels = resp && Array.isArray(resp.cookieSelectors) ? resp.cookieSelectors : [];
      if (sels.length) later(sels);
    });
  });

})(typeof globalThis !== 'undefined' ? globalThis : this);
