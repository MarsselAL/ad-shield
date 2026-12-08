/*
 * Options page: the Scam shield switch (chrome.storage.local "scamShield".enabled), one switch
 * per feature ("scamShield".phishing / lookalike / clickfix / wallet; disabled while the shield
 * is off) and the remembered "Continue anyway" sites ("scamShieldAllow" and, for lookalike
 * warnings, "scamShieldAllowLook"; src/shared/scamshield.js).
 */
/* global chrome */
(function () {
  'use strict';
  var SS = globalThis.__TAS__ && globalThis.__TAS__.scamShield;
  if (!SS) return;
  var $ = function (id) { return document.getElementById(id); };
  var shield = SS.defaults();
  var allow = [];

  function render() {
    Array.prototype.forEach.call(document.querySelectorAll('input[data-sskey]'), function (el) {
      var key = el.getAttribute('data-sskey');
      el.checked = !!shield[key];
      if (key !== 'enabled') {
        el.disabled = !shield.enabled;           // the feature switches only count while the shield is on
        var row = el.closest('.opt');
        if (row) row.classList.toggle('off', !shield.enabled);
      }
    });
    $('ss-allowed').textContent = allow.length ? 'Sites you chose to open anyway: ' + allow.join(', ') + '.' : '';
    $('ss-forget-row').hidden = !allow.length;
  }

  function load() {
    return chrome.storage.local.get([SS.STORAGE_KEY, SS.ALLOW_KEY, SS.ALLOW_LOOK_KEY]).then(function (r) {
      shield = SS.normalize(r[SS.STORAGE_KEY]);
      allow = SS.cleanAllow(SS.cleanAllow(r[SS.ALLOW_KEY]).concat(SS.cleanAllow(r[SS.ALLOW_LOOK_KEY])));
      render();
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll('input[data-sskey]'), function (el) {
    el.addEventListener('change', function () {
      var next = Object.assign({}, shield);
      next[el.getAttribute('data-sskey')] = el.checked;
      var o = {};
      o[SS.STORAGE_KEY] = SS.normalize(next);
      chrome.storage.local.set(o).then(function () { shield = o[SS.STORAGE_KEY]; render(); }, render);
    });
  });

  $('ss-forget').addEventListener('click', function () {
    chrome.storage.local.remove([SS.ALLOW_KEY, SS.ALLOW_LOOK_KEY]).then(function () {
      allow = [];
      render();
      $('ss-forget-done').textContent = 'Forgotten.';
    }, function () { $('ss-forget-done').textContent = 'Could not clear the list.'; });
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area === 'local' && (changes[SS.STORAGE_KEY] || changes[SS.ALLOW_KEY] || changes[SS.ALLOW_LOOK_KEY])) load();
  });

  load();
})();
