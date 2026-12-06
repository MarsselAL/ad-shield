/*
 * Scam shield warning page. Opened by src/background/scamshield.js with
 * ?u=<page address>&m=<listed name>; both are checked (scamShield.parseWarning: http(s) only,
 * the listed name must be the page's host or a parent). Text is set with textContent only.
 *   Go back          tells the background (ss-back) and goes back in history; without history the
 *                    tab opens the new-tab page.
 *   Continue anyway  asks the background to remember the listed name (ss-allow) and then loads the
 *                    original address.
 */
/* global chrome */
(function () {
  'use strict';
  var SS = globalThis.__TAS__ && globalThis.__TAS__.scamShield;
  var $ = function (id) { return document.getElementById(id); };
  var w = SS ? SS.parseWarning(location.search) : null;

  function newTab() {
    chrome.tabs.getCurrent().then(function (tab) {
      if (tab && typeof tab.id === 'number') return chrome.tabs.update(tab.id, { url: 'chrome://newtab/' });
      return null;
    }).catch(function () { window.close(); });
  }

  $('ss-sources').textContent = SS ? SS.SOURCES.join(' and ') : '';
  if (!w) {
    $('ss-lead').hidden = true;
    $('ss-bad').hidden = false;
    $('ss-continue').hidden = true;
    $('ss-url').textContent = '-';
  } else {
    $('ss-host').textContent = w.host;
    $('ss-entry').textContent = w.entry;
    $('ss-entry2').textContent = w.entry;
    $('ss-url').textContent = w.url;
    document.title = 'AdBrake – Possible phishing site: ' + w.host;
  }

  $('ss-back').addEventListener('click', function () {
    if (!w || history.length < 2) { newTab(); return; }
    chrome.runtime.sendMessage({ type: 'ss-back', entry: w.entry }).catch(function () {}).then(function () {
      history.back();
    });
  });

  $('ss-continue').addEventListener('click', function () {
    if (!w) return;
    $('ss-continue').disabled = true;
    chrome.runtime.sendMessage({ type: 'ss-allow', entry: w.entry }).then(function (r) {
      if (!r || !r.ok) throw new Error('not saved');
      location.replace(w.url);
    }).catch(function () {
      $('ss-continue').disabled = false;
      $('ss-error').textContent = 'Could not save your choice. Try again, or turn the Scam shield off in the settings.';
    });
  });
})();
