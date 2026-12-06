/*
 * "Report a problem" (popup): builds the text of a user-triggered problem report. Pure functions
 * (no chrome.*, no DOM, nothing runs on load), used by src/popup/popup.js and tests/report.test.js.
 *
 * Nothing is collected or sent by this module or by the popup on its own. The popup gathers a few
 * facts it already shows (site, AdBrake version, browser, this site's settings, the page's block
 * counts) only when the user opens the report panel; the user picks the kind of problem, writes a
 * note, removes any line, and sees the exact text. It leaves the popup only when the user presses
 * "Copy report" (clipboard) or "Open GitHub issue" (a github.com page opens in a new tab with the
 * text filled in; the user decides there whether to submit it). The extension makes no request.
 *
 * What a report can hold, and nothing else (every value is checked or rebuilt from a fixed list,
 * so a page cannot put its own text into it):
 *  - the kind: "Ad got through", "Site broken" or "Other problem";
 *  - the site's hostname; the full page address only when the user ticks "full address" (any
 *    user:password@ part is always dropped);
 *  - AdBrake's version and the browser's name and major version ("Chrome 142", "Edge 142");
 *  - this site's settings (on / allowlisted / paused / adblock-wall mode) and which blocking
 *    features are switched off;
 *  - the counts the popup shows for this tab (ads, trackers, tracking cookies, cookie banners);
 *  - on YouTube and Twitch only: the video player's state, error code, whether an ad is showing,
 *    and the kind of stream (live, VOD, clip, short), read by videoProbe() when the report panel
 *    opens; on Twitch also AdBrake's own Twitch status and counts for the tab;
 *  - the user's own note.
 * Never: cookies, storage, account or user names, channel or video ids, titles, page text, filter
 * lists or history.
 *
 * Text layout (also the GitHub issue body):
 *   AdBrake problem report: Ad got through
 *
 *   - Site: www.youtube.com
 *   - AdBrake: 2.0.6
 *   ...
 *
 *   What happened:
 *   <note>
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__ = root.__TAS__ || {};

  var KINDS = {
    ad: { label: 'Ad got through', issueLabel: 'ad-report' },
    broken: { label: 'Site broken', issueLabel: 'breakage' },
    other: { label: 'Other problem', issueLabel: '' }
  };
  var KIND_ORDER = ['ad', 'broken', 'other'];
  // The lines a user can remove, in the order they appear. "video" exists on YouTube and Twitch only.
  var FIELDS = ['site', 'version', 'browser', 'mode', 'counts', 'video'];
  var NOTE_MAX = 1000;          // characters (the popup's textarea has the same maxlength)
  var URL_MAX = 6000;           // whole issue link; GitHub refuses much longer ones
  var FULL_URL_MAX = 1000;      // a full page address longer than this is cut
  // Blocking features (blocking.js settings keys) named when they are switched off.
  var FEATURES = [
    ['ads', 'ads'], ['trackers', 'trackers'], ['stripCookies', 'tracking cookies'],
    ['hideCookieBanners', 'cookie banners'], ['autoRejectCookies', 'auto-reject cookies'],
    ['scriptlets', 'site fixes'], ['stripTrackingParams', 'tracking parameters'], ['gpc', 'GPC']
  ];
  var YT_STATES = { '-1': 'unstarted', '0': 'ended', '1': 'playing', '2': 'paused', '3': 'buffering', '5': 'cued' };
  var MEDIA_ERRORS = { 1: 'aborted', 2: 'network', 3: 'decode', 4: 'source not supported' };
  var TWITCH_STATUS = { active: 'active', degraded: 'degraded (strip-only fallback)', reload: 'reload needed',
    disabled: 'disabled', 'not-twitch': 'not active here' };

  function str(v) { return typeof v === 'string' ? v : ''; }
  function int(v, lo, hi) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= lo && v <= hi ? v : null; }
  function count(v) { return int(v, 0, 1e9); }
  function yesNo(b) { return b ? 'yes' : 'no'; }

  /** "https://user:pw@Www.Example.com:8080/a?b#c" -> { web, hostname, url (no user:pw), path }. */
  function parseUrl(url) {
    var m = /^(https?):\/\/([^/?#]*)([^#]*)(#.*)?$/i.exec(str(url));
    if (!m) return { web: false, hostname: '', url: '', path: '' };
    var auth = m[2], at = auth.lastIndexOf('@');
    var host = at >= 0 ? auth.slice(at + 1) : auth;
    var hostname = host.replace(/:\d*$/, '').toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(hostname) && !/^\[[0-9a-f:.]+\]$/.test(hostname)) return { web: false, hostname: '', url: '', path: '' };
    var pathq = m[3] || '/';
    var path = pathq.split('?')[0] || '/';
    return { web: true, hostname: hostname, url: m[1].toLowerCase() + '://' + host.toLowerCase() + pathq + (m[4] || ''), path: path };
  }

  function hostIs(hostname, domain) {
    return hostname === domain || hostname.slice(-(domain.length + 1)) === '.' + domain;
  }

  /** 'youtube', 'twitch' or '' for a page address (the video diagnostics exist only for those two). */
  function videoSite(url) {
    var h = parseUrl(url).hostname;
    if (!h) return '';
    if (hostIs(h, 'youtube.com') || hostIs(h, 'youtube-nocookie.com')) return 'youtube';
    if (hostIs(h, 'twitch.tv')) return 'twitch';
    return '';
  }

  /** "Chrome 142", "Edge 142", "Opera 126", "Brave 142", "Chromium 142" or "Unknown browser", from
   * navigator.userAgentData (brands) or, without it, the user-agent string. Only a fixed name and
   * a number come out. */
  function browserName(uaData, ua) {
    var brands = uaData && Array.isArray(uaData.brands) ? uaData.brands : [];
    var known = [['Microsoft Edge', 'Edge'], ['Opera', 'Opera'], ['Brave', 'Brave'], ['Google Chrome', 'Chrome'], ['Chromium', 'Chromium']];
    for (var i = 0; i < known.length; i++) {
      for (var j = 0; j < brands.length; j++) {
        var b = brands[j];
        if (b && b.brand === known[i][0]) {
          var v = /^(\d{1,4})/.exec(str(b.version));
          return known[i][1] + (v ? ' ' + v[1] : '');
        }
      }
    }
    ua = str(ua);
    var res = [[/\bEdg(?:e|A|iOS)?\/(\d{1,4})/, 'Edge'], [/\bOPR\/(\d{1,4})/, 'Opera'], [/\bFirefox\/(\d{1,4})/, 'Firefox'],
      [/\bChrome\/(\d{1,4})/, 'Chrome'], [/\bVersion\/(\d{1,4})[\d.]* Safari\//, 'Safari']];
    for (var k = 0; k < res.length; k++) {
      var m = res[k][0].exec(ua);
      if (m) return res[k][1] + ' ' + m[1];
    }
    return 'Unknown browser';
  }

  /**
   * Runs in the page's top frame (MAIN world, so YouTube's player methods are visible) through
   * chrome.scripting.executeScript({func: videoProbe, args: [site, adSelectors]}), only when the
   * user opens the report panel on a YouTube or Twitch tab. Must stay self-contained (it is
   * serialised). Reads only: the player element's state, its ad classes, whether the stream is
   * live, the <video> element's paused / ended / readyState / error code, and whether an error
   * screen or adblock warning is on screen. Returns numbers and booleans only; cleanVideo() checks
   * them again in the popup.
   */
  function videoProbe(site, adSelectors) {
    var out = { player: false, video: false };
    function shown(el) { try { return !!(el && el.getClientRects && el.getClientRects().length); } catch (e) { return false; } }
    try {
      var p = null, v = null;
      if (site === 'youtube') {
        p = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
        if (p) {
          out.player = true;
          try { if (typeof p.getPlayerState === 'function') out.state = Number(p.getPlayerState()); } catch (e) {}
          try { out.adShowing = !!(p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting')); } catch (e) {}
          try { if (typeof p.getVideoData === 'function') { var d = p.getVideoData(); out.live = !!(d && d.isLive === true); } } catch (e) {}
          try { v = p.querySelector('video'); } catch (e) {}
        }
        out.errorScreen = shown(document.querySelector('.ytp-error'));
        out.adblockWall = shown(document.querySelector('ytd-enforcement-message-view-model'));
      } else if (site === 'twitch') {
        try { p = document.querySelector('.video-player, [data-a-target="video-player"]'); } catch (e) {}
        out.player = !!p;
        var ad = false;
        (adSelectors || []).forEach(function (s) {
          try { if (typeof s === 'string' && shown(document.querySelector(s))) ad = true; } catch (e) {}
        });
        out.adShowing = ad;
        try { v = (p && p.querySelector('video')) || null; } catch (e) {}
      }
      if (!v) v = document.querySelector('video');
      if (v) {
        out.video = true;
        out.paused = !!v.paused;
        out.ended = !!v.ended;
        out.readyState = Number(v.readyState);
        out.errorCode = v.error ? Number(v.error.code) : 0;
      }
    } catch (e) {}
    return out;
  }

  /** videoProbe()'s answer with every value checked (anything else dropped); null when unusable. */
  function cleanVideo(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var out = { player: raw.player === true, video: raw.video === true };
    var s = int(raw.state, -1, 5);
    if (s !== null && YT_STATES[String(s)]) out.state = s;
    ['adShowing', 'live', 'errorScreen', 'adblockWall', 'paused', 'ended'].forEach(function (k) {
      if (typeof raw[k] === 'boolean') out[k] = raw[k];
    });
    var rs = int(raw.readyState, 0, 4);
    if (rs !== null) out.readyState = rs;
    var ec = int(raw.errorCode, 0, 4);
    if (ec !== null) out.errorCode = ec;
    return out;
  }

  /** AdBrake's own Twitch status for the tab (popup: stats.popupStatus key and the tab's counts). */
  function cleanTwitch(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var out = { status: TWITCH_STATUS[str(raw.status)] ? str(raw.status) : '' };
    ['detected', 'backup', 'stripped', 'standalone', 'failures'].forEach(function (k) {
      var n = count(raw[k]);
      if (n !== null) out[k] = n;
    });
    return out;
  }

  function streamType(site, parsed, video) {
    if (site === 'twitch') {
      if (parsed.hostname === 'clips.twitch.tv' || /^\/[^/]+\/clip\//.test(parsed.path)) return 'clip';
      if (/^\/videos\//.test(parsed.path)) return 'VOD';
      return 'live';
    }
    if (/^\/shorts\//.test(parsed.path)) return 'short';
    if (video && typeof video.live === 'boolean') return video.live ? 'live' : 'VOD';
    return 'unknown';
  }

  function playerState(v) {
    if (typeof v.state === 'number') return YT_STATES[String(v.state)] + ' (state ' + v.state + ')';
    if (!v.video) return 'no video element';
    if (v.ended) return 'ended';
    if (v.paused) return 'paused';
    if (typeof v.readyState === 'number' && v.readyState < 3) return 'buffering (readyState ' + v.readyState + ')';
    return 'playing';
  }

  function videoLine(site, parsed, video, twitch) {
    var name = site === 'youtube' ? 'YouTube' : 'Twitch';
    var parts = [];
    if (video === undefined) {
      parts.push('reading the player…');
    } else if (!video || (!video.player && !video.video)) {
      parts.push('no video player found');
    } else {
      parts.push(playerState(video));
      parts.push((site === 'twitch' ? 'ad video showing: ' : 'ad showing: ') + yesNo(video.adShowing));
      var ec = video.errorCode;
      parts.push('video error: ' + (ec ? ec + ' (' + MEDIA_ERRORS[ec] + ')' : 'none'));
      if (site === 'youtube') {
        parts.push('error screen: ' + yesNo(video.errorScreen));
        parts.push('adblock warning: ' + yesNo(video.adblockWall));
      }
    }
    parts.push('stream: ' + streamType(site, parsed, video));
    var line = 'Video (' + name + '): ' + parts.join('; ');
    if (site === 'twitch' && twitch) {
      var t = 'AdBrake Twitch: ' + (twitch.status ? TWITCH_STATUS[twitch.status] : 'unknown');
      if (typeof twitch.detected === 'number') {
        t += '; ads on this tab ' + twitch.detected + ' (backup ' + (twitch.backup || 0) + ', stripped ' + (twitch.stripped || 0) +
          ', standalone ' + (twitch.standalone || 0) + ', not removed ' + (twitch.failures || 0) + ')';
      }
      line += '\n- ' + t;
    }
    return line;
  }

  function modeLine(m) {
    m = m && typeof m === 'object' ? m : {};
    var parts = [];
    if (m.enabled === false) parts.push('AdBrake switched off everywhere');
    else if (m.web === false) parts.push('not a web page');
    else if (m.paused === true) parts.push('blocking paused on this site');
    else if (m.on === false) parts.push('blocking off on this site (allowlisted)');
    else {
      parts.push('blocking on');
      if (m.light === true) parts.push('adblock-wall mode on (requests allowed, hiding on)');
    }
    var f = m.features && typeof m.features === 'object' ? m.features : null;
    if (f) {
      var off = FEATURES.filter(function (x) { return f[x[0]] === false; }).map(function (x) { return x[1]; });
      parts.push('features off: ' + (off.length ? off.join(', ') : 'none'));
    }
    return 'Settings: ' + parts.join('; ');
  }

  function countsLine(c) {
    if (!c || typeof c !== 'object') return 'Blocked on this tab: not available';
    var ads = count(c.ads), tr = count(c.trackers), ck = count(c.cookies), bn = count(c.banners);
    var n = function (v) { return v === null ? '?' : String(v); };
    return 'Blocked on this tab: ' + n(ads) + ' ads, ' + n(tr) + ' trackers, ' + n(ck) + ' tracking cookies, ' + n(bn) + ' cookie banners';
  }

  function cleanNote(note) {
    // no control characters except line breaks and tabs; Windows line ends made plain
    var s = str(note).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, '');
    s = s.replace(/^\s+|\s+$/g, '');
    return s.length > NOTE_MAX ? s.slice(0, NOTE_MAX) : s;
  }

  /**
   * facts: { url, version, browser, mode: {enabled, web, on, paused, light, features: {ads: bool…}},
   *          counts: {ads, trackers, cookies, banners} | null,
   *          video: cleanVideo() | null | undefined (undefined: still being read), twitch: cleanTwitch() | null }
   * options: { kind: 'ad'|'broken'|'other', note: string, fullUrl: bool,
   *            include: { site, version, browser, mode, counts, video } (false removes the line) }
   * Returns { kind, kindLabel, issueLabel, title, text, head, note, fields: [{key, available, on, line}] }.
   * Only these facts are read; anything else on the objects passed in is ignored.
   */
  function buildReport(facts, options) {
    facts = facts && typeof facts === 'object' ? facts : {};
    options = options && typeof options === 'object' ? options : {};
    var include = options.include && typeof options.include === 'object' ? options.include : {};
    var kind = KINDS[options.kind] ? options.kind : 'ad';
    var parsed = parseUrl(facts.url);
    var site = videoSite(facts.url);
    var fullUrl = options.fullUrl === true && parsed.web;
    var shownUrl = parsed.url.length > FULL_URL_MAX ? parsed.url.slice(0, FULL_URL_MAX) + '…' : parsed.url;
    var version = /^\d+(\.\d+){0,3}$/.test(str(facts.version)) ? facts.version : 'unknown';
    var browser = /^(Chrome|Edge|Opera|Brave|Chromium|Firefox|Safari)( \d{1,4})?$|^Unknown browser$/.test(str(facts.browser)) ? facts.browser : 'Unknown browser';

    var lines = {
      site: 'Site: ' + (!parsed.web ? 'not a web page' : fullUrl ? shownUrl : parsed.hostname),
      version: 'AdBrake: ' + version,
      browser: 'Browser: ' + browser,
      mode: modeLine(facts.mode),
      counts: countsLine(facts.counts),
      video: site ? videoLine(site, parsed, facts.video === undefined ? undefined : cleanVideo(facts.video), cleanTwitch(facts.twitch)) : ''
    };
    var fields = FIELDS.map(function (k) {
      var available = k !== 'video' || !!site;
      return { key: k, available: available, on: available && include[k] !== false, line: available ? lines[k] : '' };
    });
    var head = 'AdBrake problem report: ' + KINDS[kind].label + '\n';
    var body = fields.filter(function (f) { return f.on; }).map(function (f) { return '- ' + f.line; });
    if (body.length) head += '\n' + body.join('\n') + '\n';
    var note = cleanNote(options.note);
    var siteOn = fields[0].on && parsed.web;
    return {
      kind: kind,
      kindLabel: KINDS[kind].label,
      issueLabel: KINDS[kind].issueLabel,
      title: KINDS[kind].label + (siteOn ? ' on ' + parsed.hostname : ''),
      head: head,
      note: note,
      text: joinText(head, note),
      fields: fields
    };
  }

  function joinText(head, note) { return note ? head + '\nWhat happened:\n' + note + '\n' : head; }

  /** True for "https://github.com/<owner>/<repo>" (no trailing slash, nothing else). */
  function validRepo(repoUrl) { return /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(str(repoUrl)); }

  function linkFor(repoUrl, report, body) {
    return repoUrl + '/issues/new?title=' + encodeURIComponent(report.title) +
      (report.issueLabel ? '&labels=' + encodeURIComponent(report.issueLabel) : '') +
      '&body=' + encodeURIComponent(body);
  }

  /** Longest prefix of s (whole characters) for which fits(prefix) holds. */
  function longestFit(s, fits) {
    var lo = 0, hi = s.length;
    while (lo < hi) {
      var mid = Math.ceil((lo + hi) / 2);
      if (fits(s.slice(0, mid))) lo = mid; else hi = mid - 1;
    }
    var cut = s.slice(0, lo);
    if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);   // never half a character
    return cut;
  }

  /**
   * The "new issue" link on repoUrl with the report's title, label and text, at most maxLen
   * characters (default 6000). When the text does not fit, the note is shortened first (marked
   * "[shortened]"), then, only if still needed, the end of the text. Returns { url, body, truncated }:
   * body is exactly the text in the link. url is '' for anything but a https://github.com/owner/repo.
   */
  function issueLink(repoUrl, report, maxLen) {
    maxLen = typeof maxLen === 'number' && maxLen > 200 ? maxLen : URL_MAX;
    if (!validRepo(repoUrl) || !report || typeof report.text !== 'string') return { url: '', body: '', truncated: false };
    var fits = function (body) { return linkFor(repoUrl, report, body).length <= maxLen; };
    if (fits(report.text)) return { url: linkFor(repoUrl, report, report.text), body: report.text, truncated: false };
    var mark = ' … [shortened]';
    var body;
    if (report.note && fits(joinText(report.head, mark))) {
      var note = longestFit(report.note, function (n) { return fits(joinText(report.head, n + mark)); });
      body = joinText(report.head, note + mark);
    } else {
      body = longestFit(report.text, function (t) { return fits(t + mark); }) + mark;
    }
    return { url: linkFor(repoUrl, report, body), body: body, truncated: true };
  }

  function issueUrl(repoUrl, report, maxLen) { return issueLink(repoUrl, report, maxLen).url; }

  ns.report = {
    KINDS: KINDS,
    KIND_ORDER: KIND_ORDER,
    FIELDS: FIELDS,
    NOTE_MAX: NOTE_MAX,
    URL_MAX: URL_MAX,
    parseUrl: parseUrl,
    videoSite: videoSite,
    browserName: browserName,
    videoProbe: videoProbe,
    cleanVideo: cleanVideo,
    cleanTwitch: cleanTwitch,
    buildReport: buildReport,
    validRepo: validRepo,
    issueLink: issueLink,
    issueUrl: issueUrl
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
