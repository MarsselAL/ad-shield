/*
 * Scam shield warning page. Opened by src/background/scamshield.js with
 * ?u=<page address>&m=<listed name> (phishing list) or ...&k=l (lookalike domain; m is the
 * site's registrable domain and the brand is worked out again here with src/shared/lookalike.js);
 * both are checked (scamShield.parseWarning: http(s) only, the name must be the page's host or a
 * parent). Text is set with textContent only.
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
  var LA = globalThis.__TAS__ && globalThis.__TAS__.lookalike;
  var w = SS ? SS.parseWarning(location.search) : null;
  var WHY = {
    lookalike: 'Some of its letters are look-alikes (for example a Cyrillic "а" or a "1" for an "l").',
    typo: 'It is one letter away from the real name.',
    combo: 'It adds words such as "login", "verify" or "wallet" to the brand name.',
    subdomain: 'The brand name is only the first part of the address; the site itself is the part at the end.'
  };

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
  } else if (w.kind === 'lookalike') {
    var r = LA ? LA.check(w.host) : null;
    var name = r ? r.name : 'a well-known brand';
    $('ss-title').textContent = r ? 'This site may be pretending to be ' + r.name : 'This site may be pretending to be another site';
    $('ss-lead').hidden = true;
    $('ss-look').hidden = false;
    $('ss-about').hidden = true;
    $('ss-about-look').hidden = false;
    $('ss-look-host').textContent = w.host;
    $('ss-look-brand').textContent = name;
    $('ss-look-brand2').textContent = r ? r.name + ' (' + r.official + ')' : 'that site';
    $('ss-look-official').textContent = r ? r.official : 'the real site';
    $('ss-look-why').textContent = r && WHY[r.reason] ? WHY[r.reason] : '';
    $('ss-entry2').textContent = w.entry;
    $('ss-url').textContent = w.url;
    document.title = 'AdBrake – Possible fake site: ' + w.host;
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
    chrome.runtime.sendMessage({ type: 'ss-allow', entry: w.entry, kind: w.kind }).then(function (r) {
      if (!r || !r.ok) throw new Error('not saved');
      location.replace(w.url);
    }).catch(function () {
      $('ss-continue').disabled = false;
      $('ss-error').textContent = 'Could not save your choice. Try again, or turn the Scam shield off in the settings.';
    });
  });
})();
