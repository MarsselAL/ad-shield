/*
 * "Report a problem" (src/shared/report.js and its popup wiring in src/popup/popup.js):
 * the report holds the hostname only unless the user opts in to the full address, removed lines
 * are gone from the text, nothing cookie- or account-like ever gets in, the video block exists
 * only on YouTube and Twitch, the GitHub link is encoded, capped and built on config.repoUrl,
 * and nothing is read, run or sent until the user opens the panel and presses a button.
 */

// ------------------------------------------------------------------ nothing runs on load
(function () {
  var touched = [];
  var spy = function (name) {
    return new Proxy({}, { get: function (t, k) { touched.push(name + '.' + String(k)); return undefined; } });
  };
  var saved = { chrome: globalThis.chrome, navigator: globalThis.navigator, document: globalThis.document };
  globalThis.chrome = spy('chrome');
  globalThis.navigator = spy('navigator');
  globalThis.document = spy('document');
  try { loadSrc('src/shared/report.js'); } finally {
    globalThis.chrome = saved.chrome; globalThis.navigator = saved.navigator; globalThis.document = saved.document;
  }
  test('report: loading report.js touches no chrome.*, navigator or document', function () {
    assert.deepEqual(touched, []);
    assert.ok(__TAS__.report && typeof __TAS__.report.buildReport === 'function');
  });
})();

loadSrc('src/config.js', 'src/shared/settings.js', 'src/shared/blocking.js', 'src/shared/stats.js',
  'src/shared/sitemodes.js', 'src/shared/donate.js', 'src/shared/supportprompt.js');
var R = __TAS__.report;
var CFG = __TAS__.config;

function facts(over) {
  var f = {
    url: 'https://user:secret@news.example.com:8443/world/today?id=12345&token=abc#comments',
    version: '2.0.6',
    browser: 'Chrome 142',
    mode: { enabled: true, web: true, on: true, paused: false, light: false, features: { ads: true, trackers: true, gpc: false } },
    counts: { ads: 31, trackers: 17, cookies: 6, banners: 2 },
    video: null,
    twitch: null
  };
  Object.keys(over || {}).forEach(function (k) { f[k] = over[k]; });
  return f;
}

// ------------------------------------------------------------------ site and address
test('report: hostname only by default (no path, query, port or user:password)', function () {
  var r = R.buildReport(facts(), {});
  assert.includes(r.text, '- Site: news.example.com\n');
  ['/world', 'token', 'abc', '12345', 'secret', 'user:', '8443', '#comments'].forEach(function (s) {
    assert.notIncludes(r.text, s, 'default report leaks ' + s);
  });
  assert.equal(r.title, 'Ad got through on news.example.com');
});

test('report: full address only when the user opts in, never with user:password', function () {
  var r = R.buildReport(facts(), { fullUrl: true });
  assert.includes(r.text, '- Site: https://news.example.com:8443/world/today?id=12345&token=abc#comments\n');
  assert.notIncludes(r.text, 'secret');
  assert.notIncludes(r.text, 'user:');
  assert.equal(R.buildReport(facts(), { fullUrl: 'yes' }).text.indexOf('/world'), -1, 'only true opts in');
  var off = R.buildReport(facts(), { fullUrl: true, include: { site: false } });
  assert.notIncludes(off.text, 'news.example.com', 'site removed: no address at all');
  assert.equal(off.title, 'Ad got through');
});

test('report: a non-web page is named as such', function () {
  var r = R.buildReport(facts({ url: 'chrome://newtab/' }), { fullUrl: true });
  assert.includes(r.text, '- Site: not a web page');
  assert.notIncludes(r.text, 'newtab');
  assert.equal(r.title, 'Ad got through');
});

// ------------------------------------------------------------------ fields
test('report: default report has every line, in order, and the kind', function () {
  var r = R.buildReport(facts(), {});
  assert.equal(r.text, [
    'AdBrake problem report: Ad got through',
    '',
    '- Site: news.example.com',
    '- AdBrake: 2.0.6',
    '- Browser: Chrome 142',
    '- Settings: blocking on; features off: GPC',
    '- Blocked on this tab: 31 ads, 17 trackers, 6 tracking cookies, 2 cookie banners',
    ''].join('\n'));
  assert.equal(r.issueLabel, 'ad-report');
  assert.equal(R.buildReport(facts(), { kind: 'broken' }).issueLabel, 'breakage');
  assert.includes(R.buildReport(facts(), { kind: 'broken' }).text, 'report: Site broken');
  assert.equal(R.buildReport(facts(), { kind: 'other' }).issueLabel, '');
  assert.includes(R.buildReport(facts(), { kind: 'nonsense' }).text, 'report: Ad got through', 'unknown kind: default');
});

test('report: each removed field is absent from the text', function () {
  var all = R.buildReport(facts(), {});
  var probes = { site: 'Site:', version: 'AdBrake: 2.0.6', browser: 'Chrome 142', mode: 'Settings:', counts: 'Blocked on this tab' };
  Object.keys(probes).forEach(function (k) {
    assert.includes(all.text, probes[k]);
    var inc = {}; inc[k] = false;
    var r = R.buildReport(facts(), { include: inc });
    assert.notIncludes(r.text, probes[k], k + ' removed');
    Object.keys(probes).forEach(function (o) { if (o !== k) assert.includes(r.text, probes[o], o + ' kept when ' + k + ' removed'); });
    assert.equal(r.fields.filter(function (f) { return f.key === k; })[0].on, false);
  });
  var none = R.buildReport(facts(), { include: { site: false, version: false, browser: false, mode: false, counts: false } });
  assert.equal(none.text, 'AdBrake problem report: Ad got through\n');
});

test('report: the note is trimmed, control characters dropped, capped, and only shown when written', function () {
  assert.notIncludes(R.buildReport(facts(), { note: '   ' }).text, 'What happened');
  var r = R.buildReport(facts(), { note: '  Banner\r\nabove the\u0007 video  ' });
  assert.includes(r.text, '\nWhat happened:\nBanner\nabove the video\n');
  var long = R.buildReport(facts(), { note: new Array(3000).join('x') });
  assert.equal(long.note.length, R.NOTE_MAX);
});

test('report: settings line covers off, allowlisted, paused and adblock-wall mode', function () {
  var m = function (mode) { return R.buildReport(facts({ mode: mode }), {}).text; };
  assert.includes(m({ enabled: false, web: true, on: true }), 'Settings: AdBrake switched off everywhere');
  assert.includes(m({ enabled: true, web: true, on: false }), 'Settings: blocking off on this site (allowlisted)');
  assert.includes(m({ enabled: true, web: true, on: false, paused: true }), 'Settings: blocking paused on this site');
  assert.includes(m({ enabled: true, web: true, on: true, light: true }), 'Settings: blocking on; adblock-wall mode on');
  assert.includes(m({ enabled: true, web: true, on: true, features: { ads: true, trackers: true } }), 'features off: none');
  assert.includes(R.buildReport(facts({ counts: null }), {}).text, 'Blocked on this tab: not available');
});

test('report: no cookie, account, id or page-text fields ever get in', function () {
  var f = facts({
    cookies: 'SID=topsecretcookie', account: 'someone@example.com', userId: 'UC1234567890', channel: 'somechannel',
    title: 'Private video title', history: ['https://bank.example/'], filters: '||ads.example^'
  });
  f.mode.cookie = 'SID=topsecretcookie';
  f.counts.user = 'someone@example.com';
  f.video = { player: true, video: true, state: 1, adShowing: false, author: 'Some Channel', video_id: 'dQw4w9WgXcQ', title: 'Private video title' };
  f.twitch = { status: 'active', detected: 2, channel: 'somechannel', degraded: ['somechannel'] };
  f.version = '2.0.6 SID=topsecretcookie';
  f.browser = 'Chrome 142 someone@example.com';
  ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.twitch.tv/somechannel', 'https://news.example.com/'].forEach(function (url) {
    f.url = url;
    var text = R.buildReport(f, { note: '' }).text;
    ['topsecretcookie', 'someone@', 'UC1234567890', 'Some Channel', 'dQw4w9WgXcQ', 'Private video title', 'bank.example',
      'ads.example', 'somechannel'].forEach(function (bad) { assert.notIncludes(text, bad, url + ': ' + bad); });
    assert.includes(text, 'AdBrake: unknown', 'a version that is not a version is dropped');
    assert.includes(text, 'Browser: Unknown browser', 'a browser that is not a known name is dropped');
  });
});

// ------------------------------------------------------------------ video diagnostics
test('report: video block only on YouTube and Twitch hosts', function () {
  [['https://www.youtube.com/watch?v=x', 'youtube'], ['https://m.youtube.com/', 'youtube'], ['https://music.youtube.com/', 'youtube'],
    ['https://www.twitch.tv/x', 'twitch'], ['https://clips.twitch.tv/x', 'twitch'], ['https://news.example.com/', ''],
    ['https://notyoutube.com/', ''], ['https://youtube.com.evil.example/', ''], ['https://twitch.tv.example/', ''],
    ['chrome://newtab/', '']].forEach(function (c) {
    assert.equal(R.videoSite(c[0]), c[1], c[0]);
    var r = R.buildReport(facts({ url: c[0], video: { player: true, video: true } }), {});
    assert.equal(r.text.indexOf('Video (') !== -1, !!c[1], c[0] + ' video line');
    assert.equal(r.fields.filter(function (f) { return f.key === 'video'; })[0].available, !!c[1]);
  });
});

test('report: YouTube block: player state, ad showing, error code, stream type, warnings; removable', function () {
  var v = { player: true, video: true, state: 1, adShowing: true, live: false, errorCode: 3, errorScreen: false, adblockWall: true, paused: false };
  var r = R.buildReport(facts({ url: 'https://www.youtube.com/watch?v=abc', video: v }), {});
  assert.includes(r.text, '- Video (YouTube): playing (state 1); ad showing: yes; video error: 3 (decode); error screen: no; adblock warning: yes; stream: VOD\n');
  v.live = true; v.state = 3; v.adShowing = false; v.errorCode = 0;
  assert.includes(R.buildReport(facts({ url: 'https://www.youtube.com/watch?v=abc', video: v }), {}).text,
    'Video (YouTube): buffering (state 3); ad showing: no; video error: none; error screen: no; adblock warning: yes; stream: live');
  assert.includes(R.buildReport(facts({ url: 'https://www.youtube.com/shorts/abc', video: v }), {}).text, 'stream: short');
  assert.includes(R.buildReport(facts({ url: 'https://www.youtube.com/watch?v=abc', video: undefined }), {}).text, 'reading the player');
  assert.includes(R.buildReport(facts({ url: 'https://www.youtube.com/', video: null }), {}).text, 'no video player found');
  assert.notIncludes(R.buildReport(facts({ url: 'https://www.youtube.com/watch?v=abc', video: v }), { include: { video: false } }).text, 'Video (');
});

test('report: Twitch block: video state, ad video, stream type from the address, AdBrake Twitch status', function () {
  var v = { player: true, video: true, paused: false, ended: false, readyState: 4, errorCode: 0, adShowing: false };
  var t = { status: 'active', detected: 3, backup: 2, stripped: 1, standalone: 0, failures: 0 };
  var r = R.buildReport(facts({ url: 'https://www.twitch.tv/somechannel', video: v, twitch: t }), {});
  assert.includes(r.text, '- Video (Twitch): playing; ad video showing: no; video error: none; stream: live\n' +
    '- AdBrake Twitch: active; ads on this tab 3 (backup 2, stripped 1, standalone 0, not removed 0)\n');
  assert.includes(R.buildReport(facts({ url: 'https://www.twitch.tv/videos/123', video: v }), {}).text, 'stream: VOD');
  assert.includes(R.buildReport(facts({ url: 'https://www.twitch.tv/ch/clip/Abc', video: v }), {}).text, 'stream: clip');
  assert.includes(R.buildReport(facts({ url: 'https://clips.twitch.tv/Abc', video: v }), {}).text, 'stream: clip');
  v.errorCode = 2; v.readyState = 1;
  assert.includes(R.buildReport(facts({ url: 'https://www.twitch.tv/x', video: v }), {}).text, 'buffering (readyState 1); ad video showing: no; video error: 2 (network)');
  var off = R.buildReport(facts({ url: 'https://www.twitch.tv/x', video: v, twitch: t }), { include: { video: false } }).text;
  assert.notIncludes(off, 'Video (');
  assert.notIncludes(off, 'AdBrake Twitch');
});

test('report: cleanVideo keeps only checked numbers and booleans', function () {
  assert.equal(R.cleanVideo(null), null);
  assert.equal(R.cleanVideo('x'), null);
  assert.deepEqual(R.cleanVideo({ player: true, video: 'yes', state: 7, readyState: 2.5, errorCode: 9, adShowing: 'true', live: true, title: 'x' }),
    { player: true, video: false, live: true });
  assert.deepEqual(R.cleanVideo({ player: true, video: true, state: -1, readyState: 4, errorCode: 4, paused: true }),
    { player: true, video: true, state: -1, paused: true, readyState: 4, errorCode: 4 });
});

test('report: videoProbe reads the YouTube player and video, nothing else, and never throws', function () {
  function el(o) { o.getClientRects = function () { return o.shown ? [1] : []; }; return o; }
  var video = el({ paused: false, ended: false, readyState: 4, error: { code: 2 }, src: 'blob:x', currentSrc: 'secret' });
  var player = el({
    classList: { contains: function (c) { return c === 'ad-showing'; } },
    getPlayerState: function () { return 1; },
    getVideoData: function () { return { isLive: true, video_id: 'abc', author: 'Someone', title: 'T' }; },
    querySelector: function (s) { return s === 'video' ? video : null; }
  });
  var asked = [];
  var saved = globalThis.document;
  globalThis.document = {
    getElementById: function (id) { asked.push('#' + id); return id === 'movie_player' ? player : null; },
    querySelector: function (s) { asked.push(s); return s === 'ytd-enforcement-message-view-model' ? el({ shown: true }) : s === '.ytp-error' ? el({ shown: false }) : null; },
    cookie: 'SID=nope'
  };
  try {
    var out = R.videoProbe('youtube', []);
    assert.deepEqual(out, { player: true, video: true, state: 1, adShowing: true, live: true, errorScreen: false, adblockWall: true,
      paused: false, ended: false, readyState: 4, errorCode: 2 });
    globalThis.document = { getElementById: function () { throw new Error('x'); }, querySelector: function () { throw new Error('y'); } };
    assert.deepEqual(R.videoProbe('youtube', []), { player: false, video: false }, 'throws inside: still an answer');
  } finally { globalThis.document = saved; }
  assert.notIncludes(String(R.videoProbe), 'cookie');
  assert.notIncludes(String(R.videoProbe), 'localStorage');
  assert.notIncludes(String(R.videoProbe), 'textContent');
  assert.notIncludes(String(R.videoProbe), 'innerText');
});

test('report: videoProbe on Twitch uses the ad selectors it is given', function () {
  var video = { paused: true, ended: false, readyState: 4, error: null };
  var player = { querySelector: function () { return video; } };
  var saved = globalThis.document;
  globalThis.document = {
    querySelector: function (s) {
      if (s === '.video-player, [data-a-target="video-player"]') return player;
      if (s === 'video[src*="media-amazon.com"]') return { getClientRects: function () { return [1]; } };
      return null;
    }
  };
  try {
    var out = R.videoProbe('twitch', CFG.cosmetic.adVideoSelectors);
    assert.deepEqual(out, { player: true, video: true, adShowing: true, paused: true, ended: false, readyState: 4, errorCode: 0 });
    // the function is serialised for executeScript: it must work without its module scope
    var copy = new Function('return (' + String(R.videoProbe) + ')')();
    assert.deepEqual(copy('twitch', []), { player: true, video: true, adShowing: false, paused: true, ended: false, readyState: 4, errorCode: 0 });
  } finally { globalThis.document = saved; }
});

// ------------------------------------------------------------------ browser
test('report: browser name and major version, Edge detected', function () {
  var b = function (brands, ua) { return R.browserName(brands ? { brands: brands } : null, ua); };
  assert.equal(b([{ brand: 'Not_A Brand', version: '24' }, { brand: 'Chromium', version: '142' }, { brand: 'Google Chrome', version: '142' }]), 'Chrome 142');
  assert.equal(b([{ brand: 'Chromium', version: '142' }, { brand: 'Microsoft Edge', version: '142' }]), 'Edge 142');
  assert.equal(b([{ brand: 'Chromium', version: '140' }]), 'Chromium 140');
  assert.equal(b([{ brand: 'Chromium', version: '140' }, { brand: 'Opera', version: '126' }]), 'Opera 126');
  var ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
  assert.equal(b(null, ua), 'Chrome 142');
  assert.equal(b(null, ua + ' Edg/142.0.3595.53'), 'Edge 142');
  assert.equal(b([], 'something'), 'Unknown browser');
  assert.equal(b([{ brand: 'Google Chrome', version: '142; evil' }]), 'Chrome 142');
});

// ------------------------------------------------------------------ GitHub link
test('report: config.repoUrl is the README repository and a valid GitHub repo', function () {
  assert.equal(CFG.repoUrl, 'https://github.com/MarsselAL/ad-shield');
  assert.includes(readFile('README.md'), CFG.repoUrl);
  assert.ok(R.validRepo(CFG.repoUrl));
  ['http://github.com/a/b', 'https://github.com/a/b/', 'https://github.com.evil.example/a/b', 'https://evil.example/a/b',
    'https://github.com/a', 'javascript:alert(1)'].forEach(function (u) {
    assert.notOk(R.validRepo(u), u);
    assert.equal(R.issueUrl(u, R.buildReport(facts(), {})), '', u + ': no link');
  });
});

test('report: issue link is encoded and opens the new-issue page of config.repoUrl with title, label and body', function () {
  var r = R.buildReport(facts(), { kind: 'broken', note: 'Video & chat: 100% broken? #1 <b>' });
  var u = R.issueUrl(CFG.repoUrl, r);
  assert.equal(u.indexOf(CFG.repoUrl + '/issues/new?title='), 0);
  assert.notIncludes(u, ' ');
  assert.notIncludes(u, '\n');
  assert.notIncludes(u.slice(u.indexOf('?')), '#');
  var q = {};
  u.slice(u.indexOf('?') + 1).split('&').forEach(function (kv) { var i = kv.indexOf('='); q[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); });
  assert.deepEqual(Object.keys(q), ['title', 'labels', 'body']);
  assert.equal(q.title, 'Site broken on news.example.com');
  assert.equal(q.labels, 'breakage');
  assert.equal(q.body, r.text, 'body is exactly the previewed text');
  var other = R.issueUrl(CFG.repoUrl, R.buildReport(facts(), { kind: 'other' }));
  assert.notIncludes(other, 'labels=', 'no label for "other"');
});

test('report: issue link stays within the cap; the note is shortened first and the change is reported', function () {
  var r = R.buildReport(facts(), { note: new Array(1001).join('ж') });   // 1000 two-byte characters: 6000 encoded
  var l = R.issueLink(CFG.repoUrl, r);
  assert.ok(l.url.length <= R.URL_MAX, 'length ' + l.url.length);
  assert.ok(l.truncated);
  assert.equal(l.body.indexOf(r.head), 0, 'the facts are kept whole');
  assert.includes(l.body, '… [shortened]');
  assert.equal(decodeURIComponent(l.url.slice(l.url.indexOf('&body=') + 6)), l.body, 'reported body is what the link carries');
  var short = R.issueLink(CFG.repoUrl, R.buildReport(facts(), { note: 'short' }));
  assert.equal(short.truncated, false);
  // A huge opted-in address (cut at 1000 characters) and a long note still fit a smaller cap.
  var big = R.buildReport(facts({ url: 'https://a.example/' + new Array(5000).join('%F0%9F%98%80') }), { fullUrl: true, note: 'n' });
  var bl = R.issueLink(CFG.repoUrl, big, 1500);
  assert.ok(bl.url.length <= 1500, 'small cap ' + bl.url.length);
  assert.ok(bl.truncated);
  assert.notOk(/[\ud800-\udbff]$/.test(bl.body.replace(' … [shortened]', '')), 'no half characters');
});

// ------------------------------------------------------------------ popup wiring (src/popup/popup.js)
/** popup.js against a small DOM built from popup.html's ids; records every chrome.* side effect. */
function runPopupOn(url) {
  var env = { els: {}, probes: [], copied: [], tabsCreated: [], closed: 0 };
  var html = readFile('src/popup/popup.html'), re = /<([a-zA-Z0-9]+)\b([^>]*)>/g, m;
  while ((m = re.exec(html))) {
    var id = /\sid="([^"]+)"/.exec(m[2]);
    if (!id) continue;
    env.els[id[1]] = (function (attrs) {
      return {
        hidden: /\shidden(?=[\s=>]|$)/.test(attrs), checked: /\schecked(?=[\s=>]|$)/.test(attrs), disabled: false,
        value: '', textContent: '', title: '', className: '', attrs: {}, listeners: {}, tabIndex: 0,
        addEventListener: function (t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
        setAttribute: function (k, v) { this.attrs[k] = String(v); },
        getAttribute: function (k) { return k in this.attrs ? this.attrs[k] : null; },
        focus: function () {},
        fire: function (t, extra) {
          var ev = { type: t, target: this, preventDefault: function () {} };
          Object.keys(extra || {}).forEach(function (k) { ev[k] = extra[k]; });
          (this.listeners[t] || []).forEach(function (fn) { fn(ev); });
        }
      };
    })(m[2]);
  }
  globalThis.document = { getElementById: function (i) { return env.els[i] || null; }, querySelectorAll: function () { return []; },
    querySelector: function () { return null; }, activeElement: null };
  globalThis.window = { close: function () { env.closed++; }, addEventListener: function () {} };
  globalThis.navigator = {
    userAgentData: { brands: [{ brand: 'Chromium', version: '142' }, { brand: 'Microsoft Edge', version: '142' }] },
    userAgent: 'x', clipboard: { writeText: function (t) { env.copied.push(t); return Promise.resolve(); } }
  };
  globalThis.chrome = {
    runtime: { getManifest: function () { return { version: '2.0.6' }; }, openOptionsPage: function () {},
      sendMessage: function () { return Promise.resolve(null); }, getURL: function (p) { return p; }, lastError: undefined },
    tabs: { query: function () { return Promise.resolve([{ id: 7, url: url }]); },
      create: function (o) { env.tabsCreated.push(o); return Promise.resolve({}); }, reload: function () {},
      sendMessage: function (a, b, c, cb) { if (cb) cb(null); } },
    storage: { local: { get: function () { return Promise.resolve({}); }, set: function () { return Promise.resolve(); } },
      session: { get: function () { return Promise.resolve({}); } }, onChanged: { addListener: function () {} } },
    declarativeNetRequest: { getMatchedRules: function () { return Promise.resolve({ rulesMatchedInfo: [] }); } },
    scripting: { executeScript: function (o) {
      env.probes.push(o);
      return Promise.resolve([{ result: { player: true, video: true, state: 2, adShowing: true, live: false, errorCode: 0 } }]);
    } }
  };
  load('src/popup/popup.js');
  return env;
}

function settle() { var p = Promise.resolve(); for (var i = 0; i < 8; i++) p = p.then(function () {}); return p; }

test('report popup: nothing is read or sent until Report is pressed; then one probe on YouTube only', function () {
  var env = runPopupOn('https://www.youtube.com/watch?v=abcdefghijk');
  return settle().then(function () {
    assert.equal(env.probes.length, 0, 'no executeScript on popup open');
    assert.equal(env.copied.length + env.tabsCreated.length, 0);
    assert.equal(env.els['report'].hidden, true);
    env.els['report-open'].fire('click', { detail: 1 });
    assert.equal(env.els['report'].hidden, false);
    assert.includes(env.els['layout'].className, 'reporting');
    assert.equal(env.probes.length, 1);
    var p = env.probes[0];
    assert.equal(p.world, 'MAIN');
    assert.deepEqual(p.target, { tabId: 7, frameIds: [0] });
    assert.equal(p.func, R.videoProbe);
    assert.deepEqual(p.args, ['youtube', []]);
    assert.equal(p.files, undefined, 'no files injected');
    return settle();
  }).then(function () {
    var text = env.els['report-preview'].textContent;
    assert.includes(text, '- Site: www.youtube.com\n');
    assert.includes(text, '- Browser: Edge 142\n');
    assert.includes(text, 'Video (YouTube): paused (state 2); ad showing: yes');
    assert.notIncludes(text, 'abcdefghijk');
    assert.equal(env.els['rf-video-row'].hidden, false);
    assert.equal(env.copied.length + env.tabsCreated.length, 0, 'opening the panel sends nothing');
  });
});

test('report popup: Copy copies the preview exactly; Open GitHub issue opens config.repoUrl with it', function () {
  var env = runPopupOn('https://news.example.com/a/b?c=d');
  return settle().then(function () {
    env.els['report-open'].fire('click', { detail: 1 });
    assert.equal(env.probes.length, 0, 'no probe outside YouTube / Twitch');
    assert.equal(env.els['rf-video-row'].hidden, true);
    env.els['kind-broken'].fire('click');
    env.els['report-note'].value = 'Login button does nothing';
    env.els['report-note'].fire('input');
    env.els['rf-browser'].checked = false;
    env.els['rf-browser'].fire('change');
    var text = env.els['report-preview'].textContent;
    assert.includes(text, 'report: Site broken');
    assert.includes(text, 'Login button does nothing');
    assert.notIncludes(text, 'Browser:');
    assert.notIncludes(text, '/a/b');
    env.els['report-copy'].fire('click');
    assert.deepEqual(env.copied, [text]);
    env.els['report-issue'].fire('click');
    assert.equal(env.tabsCreated.length, 1);
    assert.equal(env.tabsCreated[0].url.indexOf(CFG.repoUrl + '/issues/new?title=' + encodeURIComponent('Site broken on news.example.com')), 0);
    assert.includes(env.tabsCreated[0].url, '&body=' + encodeURIComponent(text));
    env.els['report-back'].fire('click');
    assert.equal(env.els['report'].hidden, true);
    assert.notIncludes(env.els['layout'].className, 'reporting');
    return settle();
  });
});
