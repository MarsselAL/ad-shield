/*
 * Request addresses for the options page's "What was blocked" log (src/options/requestlog.js),
 * where Chrome allows it: chrome.declarativeNetRequest.onRuleMatchedDebug exists only for
 * unpacked (developer) installs with the declarativeNetRequestFeedback permission. Store installs
 * skip all of this; the log then uses getMatchedRules (rule and time, no address).
 * Records (src/shared/requestlog.js debugRecord: time, shortened address without its query, type,
 * ruleset, rule id) go to chrome.storage.session "rlog:<tabId>" (newest MAX_DEBUG per tab), written
 * at most once a second, removed with the tab. chrome.storage.session is in memory, readable by
 * extension pages only (not content scripts), and cleared when the browser closes. Nothing is
 * sent anywhere.
 */
/* global chrome */
(function () {
  'use strict';
  var ns = self.__TAS__;
  var R = ns.requestLog;
  var dnr = chrome.declarativeNetRequest;
  if (!R || !dnr || !dnr.onRuleMatchedDebug || !chrome.storage.session) return;

  var pending = {};
  var timer = 0;
  var chain = Promise.resolve();

  function flush() {
    timer = 0;
    var batch = pending;
    pending = {};
    chain = chain.then(function () {
      var keys = Object.keys(batch).map(function (t) { return R.DEBUG_PREFIX + t; });
      return chrome.storage.session.get(keys).then(function (r) {
        var o = {};
        Object.keys(batch).forEach(function (t) {
          o[R.DEBUG_PREFIX + t] = R.appendDebug(r[R.DEBUG_PREFIX + t], batch[t]);
        });
        return chrome.storage.session.set(o);
      });
    }).catch(function () { /* session storage full or gone: the log is best effort */ });
  }

  dnr.onRuleMatchedDebug.addListener(function (info) {
    var d = R.debugRecord(info, Date.now());
    if (!d) return;
    (pending[d.tabId] = pending[d.tabId] || []).push(d.rec);
    if (!timer) timer = setTimeout(flush, 1000);
  });

  chrome.tabs.onRemoved.addListener(function (tabId) {
    delete pending[tabId];
    chain = chain.then(function () { return chrome.storage.session.remove(R.DEBUG_PREFIX + tabId); }).catch(function () {});
  });
})();
