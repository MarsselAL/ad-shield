/*
 * Options page: "What was blocked on a tab" (#sec-log). Lists what the network rules did on the
 * chosen tab since its page last loaded (the page's own time origin from src/content/general.js,
 * else chrome.storage.session "page:<tabId>".t, written by the background), from chrome.declarativeNetRequest.getMatchedRules, or from the developer-install
 * records "rlog:<tabId>" (src/background/requestlog.js) when present, which add the address.
 * Rules are described in plain language by src/shared/requestlog.js after looking them up in our
 * packaged rules/<rulesetId>.json (manifest rulesets only) or getDynamicRules (updated lists).
 * Everything stays on this device; all text is set with textContent.
 * options.html#log=<tabId> (the popup's "What was blocked on this tab") preselects that tab.
 */
(function () {
  'use strict';
  var R = globalThis.__TAS__.requestLog;
  var $ = function (id) { return document.getElementById(id); };
  var manifestIds = ((chrome.runtime.getManifest().declarative_net_request || {}).rule_resources || []).map(function (r) { return r.id; });
  var lookup = {};        // 'rulesetId#ruleId' -> rule
  var files = {};         // rulesetId -> Promise of { id: rule }
  var busy = false;

  function hashTab() {
    var m = /(?:^#|&)log=(\d+)/.exec(location.hash || '');
    return m ? Number(m[1]) : null;
  }

  function loadFile(rs) {
    var path = R.fetchablePath(rs, manifestIds);
    if (!path) return Promise.resolve({});
    if (!files[rs]) {
      files[rs] = fetch(chrome.runtime.getURL(path)).then(function (r) { return r.json(); }).then(function (list) {
        var byId = {};
        (Array.isArray(list) ? list : []).forEach(function (rule) { if (rule && typeof rule.id === 'number') byId[rule.id] = rule; });
        return byId;
      });
      files[rs].catch(function () { delete files[rs]; });
    }
    return files[rs];
  }

  function lookUp(miss) {
    return Promise.all(Object.keys(miss).map(function (rs) {
      if (rs === '_dynamic') {
        return chrome.declarativeNetRequest.getDynamicRules({ ruleIds: miss[rs] }).then(function (rules) {
          (rules || []).forEach(function (rule) { lookup[R.key(rs, rule.id)] = rule; });
        }, function () {});
      }
      return loadFile(rs).then(function (byId) {
        miss[rs].forEach(function (id) { if (byId[id]) lookup[R.key(rs, id)] = byId[id]; });
      }, function () {});
    }));
  }

  function td(tr, text, cls) {
    var c = document.createElement('td');
    c.textContent = text;
    if (cls) c.className = cls;
    tr.appendChild(c);
  }

  function render(rows) {
    var body = $('log-rows');
    body.textContent = '';
    rows.forEach(function (r) {
      var tr = document.createElement('tr');
      var time = '';
      try { time = r.t ? new Date(r.t).toLocaleTimeString() : ''; } catch (e) { /* ignore */ }
      td(tr, time);
      td(tr, r.action, 'act' + (r.action === 'Blocked' ? ' blocked' : ''));
      td(tr, r.what || '–');
      td(tr, r.source);
      td(tr, r.rule || '');
      body.appendChild(tr);
    });
  }

  /** The tab's top page time origin from src/content/general.js (as-page-t), or 0. */
  function pageTime(tabId) {
    return new Promise(function (resolve) {
      try {
        chrome.tabs.sendMessage(tabId, { type: 'as-page-t' }, { frameId: 0 }, function (resp) {
          void chrome.runtime.lastError; // no receiver: not a web page, or blocking off there
          resolve(resp && typeof resp.t === 'number' ? resp.t : 0);
        });
      } catch (e) { resolve(0); }
    });
  }

  function refresh() {
    var tabId = Number($('log-tab').value);
    if (busy || !isFinite(tabId) || !$('log-tab').value) return;
    busy = true;
    $('log-refresh').disabled = true;
    $('log-status').textContent = 'Reading…';
    var pk = 'page:' + tabId, dk = R.DEBUG_PREFIX + tabId;
    Promise.all([chrome.storage.session.get([pk, dk]), pageTime(tabId)]).then(function (all) {
      var r = all[0];
      var t = r[pk] && typeof r[pk].t === 'number' ? r[pk].t : 0;
      // Pages of sites without site data never wake the background (src/content/general.js), so
      // the stored record may be an earlier page's: the page's own time origin wins (as in the popup).
      if (all[1] > 0) t = all[1];
      var debug = (Array.isArray(r[dk]) ? r[dk] : []).filter(function (x) { return x && (!t || x.t >= t); });
      var filter = { tabId: tabId };
      if (t > 0) filter.minTimeStamp = t;
      return chrome.declarativeNetRequest.getMatchedRules(filter).then(function (res) {
        return { infos: (res && res.rulesMatchedInfo) || [], debug: debug };
      }, function (e) {
        if (debug.length) return { infos: [], debug: debug };
        throw e;
      });
    }).then(function (d) {
      return lookUp(R.missing(d.infos, d.debug, lookup)).then(function () {
        var rows = R.rows(d.infos, d.debug, lookup);
        render(rows);
        var s = R.summary(rows);
        $('log-status').textContent = rows.length ? s.blocked + ' blocked, ' + s.other + ' other' + (d.debug.length ? '' : ' (addresses not available in this install)') : 'Nothing handled on this tab since it loaded.';
      });
    }).catch(function (e) {
      $('log-status').textContent = 'Chrome did not answer (' + ((e && e.message) || 'error') + '). It limits how often this can be read; try again in a few minutes.';
    }).then(function () {
      busy = false;
      $('log-refresh').disabled = false;
    });
  }

  function fillTabs() {
    return chrome.tabs.query({}).then(function (tabs) {
      var sel = $('log-tab'), want = hashTab(), chosen = false;
      sel.textContent = '';
      (tabs || []).filter(function (t) { return typeof t.id === 'number' && /^https?:/i.test(String(t.url || '')); }).forEach(function (t) {
        var o = document.createElement('option');
        var host = '';
        try { host = new URL(t.url).hostname; } catch (e) { /* ignore */ }
        o.value = String(t.id);
        o.textContent = (t.title ? String(t.title).slice(0, 60) + ' – ' : '') + host;
        if (t.id === want) { o.selected = true; chosen = true; }
        sel.appendChild(o);
      });
      if (!sel.options.length) { $('log-status').textContent = 'No open web pages.'; return; }
      if (chosen) {
        try { $('sec-log').scrollIntoView(); } catch (e) { /* ignore */ }
        refresh();
      }
    });
  }

  $('log-refresh').addEventListener('click', refresh);
  $('log-tab').addEventListener('change', refresh);
  window.addEventListener('hashchange', fillTabs);
  fillTabs().catch(function () {});
})();
