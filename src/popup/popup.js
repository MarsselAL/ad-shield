/*
 * Popup: two panels side by side (Chrome allows popups up to 800x600; this one is 630 wide).
 * Left: master switch, per-site switch (allowlist), counts for the current page, quick actions and,
 * on Twitch tabs, one compact Twitch row (status, Reload button; counts in its tooltip and for
 * screen readers). Right: "Support AdBrake", always fully visible.
 * Counts: chrome.declarativeNetRequest.getMatchedRules({tabId, minTimeStamp}) (needs the
 * declarativeNetRequestFeedback permission) gives the DNR matches of this tab since the page
 * started (the page script reports performance.timeOrigin); "banners handled" adds the page's
 * hidden-banner and autoconsent counts kept by the background. getMatchedRules is limited to 20
 * calls per 10 minutes outside user gestures, so it runs once per popup open and at most every
 * 5 s while the popup stays open.
 * "Hide an element on this page" (web pages with blocking on) injects the element picker
 * (src/shared/selector.js + src/content/picker.js) into the tab's top frame and closes the popup.
 * It first stores a one-time save secret (src/shared/pickertoken.js) in chrome.storage.session for
 * the tab and gives it to the picker's isolated world: the background saves picked selectors only
 * with that token, so no other content script can add "My filters" without this click.
 * Support panel: the tip button (link from src/shared/donate.js), then one QR code at a time picked
 * with a "Phone | USDC | BTC" control (arrow keys, Home and End move between them): Phone is the tip
 * link's QR code; USDC and BTC show the address's QR code, the shortened address (Copy copies the
 * full one) and the network warning. Hidden when donate.js sets nothing.
 * Occasional support note (src/shared/supportprompt.js): when due, the support panel glows once
 * and shows a short thank-you line; nothing covers the popup.
 * Layout, left panel: header (icon, name, Settings button), the big power button (#enabled, the
 * master switch) with the "Ad Blocking On/Off/Paused" line, the page counts, the "This website"
 * card (its chevron opens the per-site switch #site-on), quick actions ("Hide an element" and
 * "Allowlist site" / "Remove from allowlist", which flips the same allowlist entry as #site-on).
 * The site card's panel also holds "Pause on this site: 1 hour" (allowlist entry with an end,
 * src/shared/sitemodes.js; the background takes it off again), "Site shows an adblock wall"
 * (network blocking off there, hiding stays) and a link to the options page's "What was blocked"
 * log for this tab (options.html#log=<tabId>). "Zap" opens the picker in zap mode (click to remove
 * elements until reload, nothing saved).
 * "Report" (header) opens the "Report a problem" panel in place of both panels: kind (Ad got
 * through | Site broken | Other), a note, a tick box per line, and the exact text as a preview
 * (src/shared/report.js builds it from what the popup already knows). Only on YouTube and Twitch
 * tabs, and only when the panel opens, the page's top frame is asked for the video player's state
 * (report.videoProbe via scripting.executeScript, MAIN world). "Copy report" puts the text on the
 * clipboard; "Open GitHub issue" opens config.repoUrl's new-issue page with it filled in. Nothing
 * is stored or sent by the extension.
 */
(function () {
  'use strict';
  var ns = globalThis.__TAS__;
  var S = ns.settings;
  var B = ns.blocking;
  var SM = ns.siteModes;
  var PT = ns.pickerToken;
  var Stats = ns.stats;
  var $ = function (id) { return document.getElementById(id); };
  var activeTab = null;
  var settings = S.defaults();
  var blocking = B.defaults();
  var modes = SM.normalize(null);
  var lastCounts = 0;
  var countTimer = null;
  var shownCounts = null;      // the counts on screen, for the problem report
  var twitchFacts = null;      // AdBrake's Twitch status for this tab, for the problem report

  function fmtTime(ts) {
    try { return new Date(ts).toLocaleTimeString(); } catch (e) { return ''; }
  }

  function fmtClock(ts) {
    try { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; }
  }

  function tabUrl() { return activeTab && activeTab.url ? String(activeTab.url) : ''; }

  // ---------------------------------------------------------------- general part
  function renderSite() {
    var site = B.popupSite({ url: tabUrl(), enabled: settings.enabled, allowlist: blocking.allowlist });
    $('site-host').textContent = site.host || 'This page';
    $('site-detail').textContent = site.detail;
    $('site-on').checked = site.on;
    $('site-on').disabled = !site.web || !settings.enabled;
    $('pick').hidden = !(site.web && site.on && settings.enabled);
    $('zap').hidden = !site.web;
    // Pause for an hour / resume, adblock-wall mode
    var until = site.web ? SM.pausedUntil(site.hostname, modes, Date.now()) : 0;
    var light = site.web && SM.isLight(site.hostname, modes);
    $('pause-row').hidden = !site.web || !settings.enabled || (!site.on && !until);
    $('pause-text').textContent = until ? 'Paused until ' + fmtClock(until) : 'Pause on this site';
    $('pause').textContent = until ? 'Resume' : '1 hour';
    $('pause').title = until ? 'Turn blocking back on for this site now' : 'Turn blocking off on this site for one hour';
    $('site-light').checked = light;
    $('site-light').disabled = !site.web || !settings.enabled || !site.on;
    $('open-log').hidden = !site.web || !activeTab || typeof activeTab.id !== 'number';
    if (until && settings.enabled) $('site-detail').textContent = 'Blocking is paused until ' + fmtClock(until) + '.';
    else if (light && site.on && settings.enabled) $('site-detail').textContent = 'Adblock-wall mode: requests allowed, ads still hidden.';
    // Status line and quick actions
    var word = !settings.enabled ? 'Off' : (site.web && !site.on ? 'Paused' : 'On');
    $('state-word').textContent = word;
    $('state-word').className = 'state-word ' + (word === 'On' ? 'on' : 'off');
    $('site-ico').className = 'site-ico ' + (site.on && settings.enabled ? 'on' : 'off');
    var canAllow = site.web && settings.enabled;
    $('allow-toggle').hidden = !canAllow;
    $('allow-label').textContent = site.on ? 'Allowlist site' : 'Remove from allowlist';
    $('allow-toggle').title = site.on ? 'Turn blocking off on this site' : 'Turn blocking back on for this site';
    $('allow-icon').setAttribute('href', site.on ? '#i-list-plus' : '#i-list-minus');
    $('actions').hidden = $('pick').hidden && $('allow-toggle').hidden;
  }

  function setCount(id, n) {
    var el = $(id), v = typeof n === 'number' ? String(n) : '–';
    if (el.textContent === v) return;
    el.textContent = v;
    // a short pop when the number changes (popup.css .bump); restarted on every change
    if (typeof n === 'number' && el.classList) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
  }

  /** The top page's timeOrigin from src/content/general.js, or 0 (no page script there). */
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

  function refreshCounts() {
    if (!activeTab || typeof activeTab.id !== 'number') return Promise.resolve();
    var now = Date.now();
    if (now - lastCounts < 5000) {
      if (!countTimer) countTimer = setTimeout(function () { countTimer = null; refreshCounts(); }, 5000 - (now - lastCounts));
      return Promise.resolve();
    }
    lastCounts = now;
    var key = 'page:' + activeTab.id;
    return Promise.all([chrome.storage.session.get(key), pageTime(activeTab.id)]).then(function (res) {
      var page = res[0][key] || { t: 0, hidden: 0, rejected: 0 };
      // Pages of sites without site data never wake the background (src/content/general.js), so
      // the stored record may be an earlier page's: the page's own time origin wins.
      if (res[1] > 0 && page.t !== res[1]) page = { t: res[1], hidden: 0, rejected: 0 };
      var filter = { tabId: activeTab.id };
      if (page.t > 0) filter.minTimeStamp = page.t;
      return chrome.declarativeNetRequest.getMatchedRules(filter).then(function (res) {
        var c = B.countMatches(res && res.rulesMatchedInfo);
        setCount('g-ads', c.ads);
        setCount('g-trackers', c.trackers);
        setCount('g-cookies', c.cookies);
        setCount('g-banners', c.banners + (page.hidden || 0) + (page.rejected || 0));
        shownCounts = { ads: c.ads, trackers: c.trackers, cookies: c.cookies, banners: c.banners + (page.hidden || 0) + (page.rejected || 0) };
        $('counts-note').textContent = '';
        supportNote(c.ads, page.t);
      }, function () {
        ['g-ads', 'g-trackers', 'g-cookies'].forEach(function (id) { setCount(id, null); });
        setCount('g-banners', (page.hidden || 0) + (page.rejected || 0));
        shownCounts = { ads: null, trackers: null, cookies: null, banners: (page.hidden || 0) + (page.rejected || 0) };
        $('counts-note').textContent = 'Request counts are unavailable for a few minutes (Chrome limits how often they can be read).';
      });
    }).catch(function () {});
  }

  // ---------------------------------------------------------------- Twitch part
  function setTwitchCounts(prefix, s) {
    ['detected', 'backup', 'stripped', 'standalone', 'failures'].forEach(function (k) {
      $(prefix + '-' + k).textContent = String(s[k]);
    });
  }

  function tabStatus(tabId) {
    return new Promise(function (resolve) {
      try {
        chrome.tabs.sendMessage(tabId, { type: 'get-status' }, { frameId: 0 }, function (resp) {
          void chrome.runtime.lastError; // no receiver = scripts not loaded in this tab
          resolve(resp && typeof resp === 'object' && 'pageHooked' in resp ? resp : null);
        });
      } catch (e) { resolve(null); }
    });
  }

  function renderTwitch(state, status) {
    var degraded = !!(state && state.tab.degraded) || !!(status && status.degraded && status.degraded.length);
    var st = Stats.popupStatus({
      url: tabUrl(),
      enabled: settings.enabled && !B.isAllowlisted(B.popupSite({ url: tabUrl() }).hostname, blocking.allowlist),
      hooked: !!(status && status.pageHooked),
      degraded: degraded
    });
    $('twitch').hidden = st.key === 'not-twitch';
    twitchFacts = { status: st.key };
    if (state && state.tab && state.tab.stats) {
      ['detected', 'backup', 'stripped', 'standalone', 'failures'].forEach(function (k) { twitchFacts[k] = Number(state.tab.stats[k]) || 0; });
    }
    $('status-text').textContent = st.text;
    $('status-detail').textContent = st.detail;
    $('status-dot').className = 'dot ' + st.level;
    $('reload').hidden = !st.reload;
    var tip = [st.detail];
    if (state) {
      setTwitchCounts('t', state.tab.stats);
      setTwitchCounts('l', state.lifetime);
      $('last-event').textContent = state.tab.lastEvent ? fmtTime(state.tab.lastEvent.at) + ' – ' + state.tab.lastEvent.text : 'No events yet.';
      var n = Number(state.tab.stats.detected) || 0;
      $('twitch-count').textContent = n + (n === 1 ? ' ad' : ' ads');
      $('twitch-count').hidden = st.key !== 'active';
      tip.push('Ads on this tab: ' + n + ' · lifetime: ' + (Number(state.lifetime.detected) || 0), $('last-event').textContent);
    } else {
      $('twitch-count').hidden = true;
    }
    $('status-card').title = tip.filter(Boolean).join('\n');
  }

  function refreshTwitch() {
    if (!activeTab || typeof activeTab.id !== 'number' || Stats.popupStatus({ url: tabUrl() }).key === 'not-twitch') {
      $('twitch').hidden = true;
      return Promise.resolve();
    }
    return Promise.all([
      chrome.runtime.sendMessage({ type: 'popup-get-state', tabId: activeTab.id }).catch(function () { return null; }),
      tabStatus(activeTab.id)
    ]).then(function (res) { renderTwitch(res[0], res[1]); });
  }

  function readSettings() {
    return chrome.storage.local.get([S.STORAGE_KEY, B.STORAGE_KEY, SM.STORAGE_KEY]).then(function (r) {
      settings = S.normalize(r[S.STORAGE_KEY]);
      blocking = B.normalize(r[B.STORAGE_KEY]);
      modes = SM.normalize(r[SM.STORAGE_KEY]);
      $('enabled').checked = settings.enabled;
      renderSite();
    });
  }

  // ---------------------------------------------------------------- events
  $('enabled').addEventListener('change', function (e) {
    var next = Object.assign({}, settings, { enabled: e.target.checked });
    var o = {};
    o[S.STORAGE_KEY] = next;
    chrome.storage.local.set(o);
  });

  /** Blocking on (true) or off for good (false) for the current site: edits the allowlist and
   * drops any timed pause (switching by hand ends it either way). */
  function setSiteBlocking(on) {
    var host = B.popupSite({ url: tabUrl() }).hostname;
    var next = Object.assign({}, blocking, { allowlist: B.setSiteAllowed(blocking.allowlist, host, !on) });
    var o = {};
    o[B.STORAGE_KEY] = next;
    o[SM.STORAGE_KEY] = SM.clearPause(modes, host);
    chrome.storage.local.set(o).then(function () { $('site-reload').hidden = false; });
  }

  $('pause').addEventListener('click', function () {
    var host = B.popupSite({ url: tabUrl() }).hostname;
    if (!host) return;
    if (SM.pausedUntil(host, modes, Date.now())) { setSiteBlocking(true); return; }
    var p = SM.pause(blocking.allowlist, modes, host, SM.PAUSE_MS, Date.now());
    if (!p) return;
    var o = {};
    o[B.STORAGE_KEY] = Object.assign({}, blocking, { allowlist: p.allowlist });
    o[SM.STORAGE_KEY] = p.modes;
    chrome.storage.local.set(o).then(function () { $('site-reload').hidden = false; });
  });

  $('site-light').addEventListener('change', function (e) {
    var host = B.popupSite({ url: tabUrl() }).hostname;
    if (!host) return;
    var o = {};
    o[SM.STORAGE_KEY] = SM.setLight(modes, host, e.target.checked);
    chrome.storage.local.set(o).then(function () { $('site-reload').hidden = false; });
  });

  $('open-log').addEventListener('click', function () {
    if (!activeTab || typeof activeTab.id !== 'number') return;
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html#log=' + activeTab.id) })
      .then(function () { window.close(); }, function () {});
  });

  $('site-on').addEventListener('change', function (e) { setSiteBlocking(e.target.checked); });

  $('allow-toggle').addEventListener('click', function () {
    var site = B.popupSite({ url: tabUrl(), enabled: settings.enabled, allowlist: blocking.allowlist });
    if (site.web) setSiteBlocking(!site.on);
  });

  $('site-toggle').addEventListener('click', function () {
    var open = $('site-panel').hidden;
    $('site-panel').hidden = !open;
    $('site-toggle').setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  function reloadTab() {
    if (activeTab && typeof activeTab.id === 'number') chrome.tabs.reload(activeTab.id);
    window.close();
  }
  $('reload').addEventListener('click', reloadTab);
  $('site-reload').addEventListener('click', reloadTab);

  /**
   * Element picker (mode 'pick') or zapper ('zap', nothing saved) in the tab's top frame.
   * Pick mode also hands out the one-time save secret (src/shared/pickertoken.js): 16 random
   * bytes, set in the picker's isolated world with the mode, and stored with the frame's
   * documentId (from the injection result) in chrome.storage.session, which content scripts
   * cannot read. The background saves a selector only with that token. Zap mode gets none.
   */
  function startPicker(mode) {
    if (!activeTab || typeof activeTab.id !== 'number') return;
    var tabId = activeTab.id;
    var target = { tabId: tabId, frameIds: [0] };
    var pick = mode !== 'zap';
    var bytes = pick ? crypto.getRandomValues(new Uint8Array(16)) : null;
    var now = Date.now();
    var first = pick ? PT.create(bytes, null, now) : null;
    if (pick && !first) return;
    // Mode and token go into the picker's own isolated world (the page cannot see or set them).
    chrome.scripting.executeScript({
      target: target,
      func: function (m, t) {
        globalThis.__as_picker_mode__ = m;
        if (t) globalThis.__as_picker_token__ = t;
      },
      args: [pick ? 'pick' : 'zap', first ? first.token : null]
    }).then(function (res) {
      if (!pick) return null;
      var o = {};
      o[PT.key(tabId)] = PT.create(bytes, res && res[0] ? res[0].documentId : null, now);
      return chrome.storage.session.set(o);
    }).then(function () {
      return chrome.scripting.executeScript({
        target: target,
        files: ['src/shared/selector.js', 'src/shared/pickerguard.js', 'src/content/picker.js']
      });
    }).then(function () { window.close(); }, function (e) {
      $('pick-error').hidden = false;
      $('pick-error').textContent = 'Cannot open the picker on this page' + (e && e.message ? ' (' + e.message + ')' : '') + '.';
    });
  }
  $('pick').addEventListener('click', function () { startPicker('pick'); });
  $('zap').addEventListener('click', function () { startPicker('zap'); });

  $('open-options').addEventListener('click', function (e) {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });

  // ---------------------------------------------------------------- support
  // The tip link from src/shared/donate.js with its QR code, and the USDC / BTC addresses with
  // theirs (static SVGs made by tools/make_qr.py). Values are set at runtime from donate.js only.
  var donate = ns.donate || {};

  /** "0xD26B…b18A": the start and end people compare; the full address is copied and in the title. */
  function shortAddress(a) {
    a = String(a || '');
    return a.length > 14 ? a.slice(0, 6) + '…' + a.slice(-4) : a;
  }

  var coins = [
    { id: 'usdc', name: 'USDC', address: donate.usdcErc20, note: donate.usdcNote },
    { id: 'btc', name: 'Bitcoin', address: donate.btc, note: donate.btcNote }
  ].filter(function (c) { return !!c.address; });
  var copyTimers = {};

  // The Phone | USDC | BTC control: one view at a time, in this order, for what donate.js sets.
  var views = (donate.url ? [{ key: 'phone', panel: 'support-phone' }] : []).concat(coins.map(function (c) {
    return { key: c.id, panel: 'coin-' + c.id };
  }));

  function selectView(key, focus) {
    views.forEach(function (v, i) {
      var on = v.key === key;
      $('tab-' + v.key).setAttribute('aria-selected', on ? 'true' : 'false');
      $('tab-' + v.key).tabIndex = on ? 0 : -1;
      $(v.panel).hidden = !on;
      if (on) {
        var seg = $('support-tabs');
        if (seg && seg.style) { seg.style.setProperty('--seg-i', String(i)); seg.style.setProperty('--seg-n', String(views.length)); }
      }
    });
    if (focus) { try { $('tab-' + key).focus(); } catch (e) {} }
  }

  views.forEach(function (v, i) {
    var tab = $('tab-' + v.key);
    tab.hidden = false;
    tab.addEventListener('click', function () { selectView(v.key, false); });
    tab.addEventListener('keydown', function (e) {
      var to = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') to = (i + 1) % views.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') to = (i - 1 + views.length) % views.length;
      else if (e.key === 'Home') to = 0;
      else if (e.key === 'End') to = views.length - 1;
      if (to < 0) return;
      e.preventDefault();
      selectView(views[to].key, true);
    });
  });

  function copyAddress(c) {
    var label = $(c.id + '-copy-label');
    var btn = $(c.id + '-copy');
    return navigator.clipboard.writeText(c.address).then(function () {
      label.textContent = 'Copied ✓';
      btn.className = 'copy copied';
    }, function () {
      label.textContent = 'Select it';
      btn.className = 'copy';
    }).then(function () {
      if (copyTimers[c.id]) clearTimeout(copyTimers[c.id]);
      copyTimers[c.id] = setTimeout(function () {
        copyTimers[c.id] = null;
        label.textContent = 'Copy';
        btn.className = 'copy';
      }, 1500);
    });
  }

  coins.forEach(function (c) {
    $(c.id + '-address').textContent = shortAddress(c.address);
    $(c.id + '-address').title = c.address;
    $(c.id + '-address').setAttribute('aria-label', c.name + ' address ' + c.address);
    $(c.id + '-note').textContent = c.note || '';
    $(c.id + '-copy').addEventListener('click', function () { copyAddress(c); });
  });
  $('support-crypto').hidden = !coins.length;
  if (views.length) selectView(views[0].key, false);

  if (donate.url) {
    $('support-link').href = donate.url;
    $('support-revolut').hidden = false;
    $('support-link').addEventListener('click', function (e) {
      e.preventDefault();
      chrome.tabs.create({ url: donate.url }).then(function () { window.close(); }, function () {});
    });
  }
  var hasSupport = !!(donate.url || coins.length);
  $('support').hidden = !hasSupport;
  $('layout').className = hasSupport ? 'layout' : 'layout single';

  // ---------------------------------------------------------------- occasional support note
  // src/shared/supportprompt.js decides; this adds the page's ads count to a lower-bound total
  // (no extra getMatchedRules calls). When due, the support panel glows once and shows a short
  // thank-you line; "Don't remind me" turns the note off (as the settings switch does).
  var SP = ns.supportPrompt;
  var promptChecked = false;

  function updateState(fn) {
    return chrome.storage.local.get(SP.STATE_KEY).then(function (r) {
      var o = {};
      o[SP.STATE_KEY] = fn(r[SP.STATE_KEY]);
      return chrome.storage.local.set(o);
    }).catch(function () {});
  }

  function highlightSupport(count) {
    $('prompt-text').textContent = SP.thanks(count);
    $('support-prompt').hidden = false;
    $('support').className = 'panel support highlight';
  }

  function supportNote(ads, loadedAt) {
    if (!SP || !activeTab || typeof activeTab.id !== 'number') return Promise.resolve();
    var key = SP.pageKey(activeTab.id, tabUrl(), loadedAt);
    return chrome.storage.local.get([SP.SEEN_KEY, SP.INSTALL_KEY, SP.STATE_KEY]).then(function (r) {
      var now = Date.now();
      var seen = SP.accumulate(r[SP.SEEN_KEY], key, ads);
      var o = {};
      o[SP.SEEN_KEY] = seen;
      var installedAt = r[SP.INSTALL_KEY];
      if (!installedAt) { installedAt = now; o[SP.INSTALL_KEY] = now; } // installed before this key existed
      if (!promptChecked) {
        promptChecked = true;
        var version = chrome.runtime.getManifest().version;
        var d = SP.decide({ now: now, installedAt: installedAt, seen: seen, state: r[SP.STATE_KEY],
          version: version, hasLink: !!donate.url });
        var st = SP.normalizeState(r[SP.STATE_KEY]);
        st.version = version;
        if (d.show) {
          st = SP.shown(st, now, d.milestone);
          highlightSupport(d.count);
        }
        o[SP.STATE_KEY] = st;
      }
      return chrome.storage.local.set(o);
    }).catch(function () {});
  }

  if (SP) {
    $('prompt-never').addEventListener('click', function () {
      $('support-prompt').hidden = true;
      $('support').className = 'panel support';
      updateState(function (st) { return SP.never(st); });
    });
  }

  // ---------------------------------------------------------------- report a problem
  // Nothing here runs before the user presses "Report". The facts are what the popup already
  // shows; on YouTube and Twitch the player's state is read once, when the panel opens.
  var R = ns.report;
  var report = { open: false, kind: 'ad', video: null, text: '', link: null, copyTimer: null };
  var KIND_IDS = R ? R.KIND_ORDER : [];

  function reportFacts() {
    var site = B.popupSite({ url: tabUrl(), enabled: settings.enabled, allowlist: blocking.allowlist });
    var features = {};
    ['ads', 'trackers', 'stripCookies', 'hideCookieBanners', 'autoRejectCookies', 'scriptlets', 'stripTrackingParams', 'gpc']
      .forEach(function (k) { if (typeof blocking[k] === 'boolean') features[k] = blocking[k]; });
    var ua = typeof navigator !== 'undefined' ? navigator : {};
    return {
      url: tabUrl(),
      version: chrome.runtime.getManifest().version,
      browser: R.browserName(ua.userAgentData, ua.userAgent),
      mode: {
        enabled: settings.enabled, web: site.web, on: site.on,
        paused: site.web && SM.pausedUntil(site.hostname, modes, Date.now()) > 0,
        light: site.web && SM.isLight(site.hostname, modes),
        features: features
      },
      counts: shownCounts,
      video: report.video,
      twitch: twitchFacts
    };
  }

  function reportOptions() {
    var include = {};
    R.FIELDS.forEach(function (k) { include[k] = !!$('rf-' + k).checked; });
    return { kind: report.kind, note: $('report-note').value, fullUrl: !!$('rf-url').checked && include.site, include: include };
  }

  function renderReport() {
    var r = R.buildReport(reportFacts(), reportOptions());
    report.text = r.text;
    report.link = R.issueLink(ns.config.repoUrl, r);
    $('report-preview').textContent = r.text;
    $('rf-url').disabled = !$('rf-site').checked || !B.popupSite({ url: tabUrl() }).web;
    $('report-issue').disabled = !report.link.url;
    $('report-hint').textContent = report.link.truncated
      ? 'Too long for a GitHub link: the issue gets a shortened note. Copy report has the full text.'
      : 'Open GitHub issue fills in a new issue on github.com; you decide there whether to submit it. AdBrake sends nothing itself.';
  }

  function selectKind(kind, focus) {
    report.kind = kind;
    KIND_IDS.forEach(function (k, i) {
      var b = $('kind-' + k), on = k === kind;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
      if (on) {
        // the segments differ in width: the thumb takes the selected one's place and size
        var seg = $('report-kinds');
        if (seg.style && typeof b.offsetWidth === 'number') {
          seg.style.setProperty('--seg-x', (b.offsetLeft - 2) + 'px');
          seg.style.setProperty('--seg-w', b.offsetWidth + 'px');
        }
        if (focus) { try { b.focus(); } catch (e) {} }
      }
    });
    renderReport();
  }

  /** The video player's state on YouTube / Twitch tabs (report.videoProbe in the page's top frame). */
  function readVideo(site) {
    if (!site || !activeTab || typeof activeTab.id !== 'number' || !chrome.scripting) return Promise.resolve(null);
    var cos = ns.config.cosmetic || {};
    return chrome.scripting.executeScript({
      target: { tabId: activeTab.id, frameIds: [0] },
      world: 'MAIN',
      func: R.videoProbe,
      args: [site, site === 'twitch' ? [].concat(cos.adVideoSelectors || []) : []]
    }).then(function (res) {
      return res && res[0] ? R.cleanVideo(res[0].result) : null;
    }, function () { return null; });
  }

  /** byKeyboard: focus moves into the panel (a mouse click leaves it where it is, without a ring). */
  function openReport(byKeyboard) {
    if (report.open) return;
    report.open = true;
    var layout = $('layout');
    var h = layout.offsetHeight;
    var site = R.videoSite(tabUrl());
    report.video = site ? undefined : null;
    $('rf-video-row').hidden = !site;
    $('rf-video-label').textContent = site === 'twitch' ? 'Twitch player state' : 'YouTube player state';
    if ($('report').style && h) $('report').style.minHeight = h + 'px';   // the popup keeps its height
    layout.className = layout.className.replace(/\s*reporting/g, '') + ' reporting';
    $('report').hidden = false;
    selectKind(report.kind, byKeyboard === true);
    if (site) {
      readVideo(site).then(function (v) {
        report.video = v;
        if (report.open) renderReport();
      });
    }
  }

  function closeReport() {
    report.open = false;
    $('report').hidden = true;
    $('layout').className = $('layout').className.replace(/\s*reporting/g, '');
    try { $('report-open').focus(); } catch (e) {}
  }

  if (R && ns.config && R.validRepo(ns.config.repoUrl)) {
    $('report-open').addEventListener('click', function (e) { openReport(!!e && e.detail === 0); });
    $('report-back').addEventListener('click', closeReport);
    KIND_IDS.forEach(function (k, i) {
      var b = $('kind-' + k);
      b.addEventListener('click', function () { selectKind(k, false); });
      b.addEventListener('keydown', function (e) {
        var to = -1;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') to = (i + 1) % KIND_IDS.length;
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') to = (i - 1 + KIND_IDS.length) % KIND_IDS.length;
        if (to < 0) return;
        e.preventDefault();
        selectKind(KIND_IDS[to], true);
      });
    });
    $('report-note').addEventListener('input', renderReport);
    ['site', 'url', 'version', 'browser', 'mode', 'counts', 'video'].forEach(function (k) {
      $('rf-' + k).addEventListener('change', renderReport);
    });
    $('report-copy').addEventListener('click', function () {
      var label = $('report-copy-label');
      navigator.clipboard.writeText(report.text).then(function () {
        label.textContent = 'Copied ✓';
        $('report-copy').className = 'copy-report copied';
      }, function () {
        label.textContent = 'Copy failed: select the text';
        $('report-copy').className = 'copy-report';
      }).then(function () {
        if (report.copyTimer) clearTimeout(report.copyTimer);
        report.copyTimer = setTimeout(function () {
          label.textContent = 'Copy report';
          $('report-copy').className = 'copy-report';
        }, 1800);
      });
    });
    $('report-issue').addEventListener('click', function () {
      if (!report.link || !report.link.url) return;
      chrome.tabs.create({ url: report.link.url }).then(function () { window.close(); }, function () {});
    });
  } else {
    $('report-open').hidden = true;
  }

  $('version').textContent = 'v' + chrome.runtime.getManifest().version;

  // Chrome focuses the first control when the popup opens and may draw the focus ring on it.
  // Drop that focus so the ring appears only after the user presses Tab.
  function dropAutofocus() {
    try {
      var el = document.activeElement;
      if (el && el !== document.body && el.blur) el.blur();
    } catch (e) {}
  }
  dropAutofocus();
  try { window.addEventListener('focus', dropAutofocus, { once: true }); } catch (e) {}

  chrome.tabs.query({ active: true, currentWindow: true }).then(function (tabs) {
    activeTab = tabs && tabs[0] ? tabs[0] : null;
    return readSettings().then(function () { return Promise.all([refreshCounts(), refreshTwitch()]); });
  }).catch(function () { renderSite(); });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area === 'local' && (changes[S.STORAGE_KEY] || changes[B.STORAGE_KEY] || changes[SM.STORAGE_KEY])) readSettings().then(refreshTwitch);
    if (area === 'session') {
      refreshTwitch();
      if (activeTab && changes['page:' + activeTab.id]) refreshCounts();
    }
  });
})();
