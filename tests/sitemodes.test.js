/* Per-site modes (src/shared/sitemodes.js): pause for an hour, adblock-wall (network off) mode. */
loadSrc('src/config.js', 'src/shared/blocking.js', 'src/shared/sitemodes.js');
var B = __TAS__.blocking;
var SM = __TAS__.siteModes;
var H = 3600000;

test('normalize: junk in, clean modes out', function () {
  assert.deepEqual(SM.normalize(null), { light: [], pause: {} });
  assert.deepEqual(SM.normalize([1]), { light: [], pause: {} });
  assert.deepEqual(SM.normalize({ light: ['B.com', 'a.com', 'a.com', 'not a host', 5], pause: { 'x.com': 10, 'Bad Host': 5, 'y.com': 'soon', 'z.com': -1 } }),
    { light: ['a.com', 'b.com'], pause: { 'x.com': 10 } });
});

test('adblock-wall mode: set, covers subdomains, unset', function () {
  var m = SM.setLight(null, 'www.News.example', true);
  assert.deepEqual(m.light, ['news.example']);
  assert.ok(SM.isLight('video.news.example', m));
  assert.notOk(SM.isLight('othernews.example', m));
  assert.deepEqual(SM.setLight(m, 'news.example', true).light, ['news.example'], 'no duplicate');
  assert.deepEqual(SM.setLight(m, 'video.news.example', false).light, [], 'off from a subdomain removes the covering entry');
  assert.deepEqual(SM.setLight(m, 'not a host', true), m);
});

test('lightRules: one allowAllRequests rule, only while AdBrake is on', function () {
  var m = SM.setLight(SM.setLight(null, 'a.com', true), 'b.org', true);
  var r = SM.lightRules(true, m);
  assert.equal(r.length, 1);
  assert.equal(r[0].id, SM.LIGHT_RULE_ID);
  assert.ok(r[0].id !== B.ALLOWLIST_RULE_ID, "own id");
  assert.equal(r[0].action.type, 'allowAllRequests');
  assert.deepEqual(r[0].condition.requestDomains, ['a.com', 'b.org']);
  assert.deepEqual(r[0].condition.resourceTypes, ['main_frame', 'sub_frame']);
  assert.ok(B.dynamicFeature(r[0].id) === null, 'not counted as a list rule');
  assert.deepEqual(SM.lightRules(false, m), []);
  assert.deepEqual(SM.lightRules(true, null), []);
});

test('pause: allowlists the site and records the end; covers subdomains', function () {
  var p = SM.pause(['other.com'], null, 'www.shop.example', undefined, 1000);
  assert.deepEqual(p.allowlist, ['other.com', 'shop.example']);
  assert.deepEqual(p.modes.pause, { 'shop.example': 1000 + H });
  assert.equal(SM.pausedUntil('m.shop.example', p.modes, 2000), 1000 + H);
  assert.equal(SM.pausedUntil('shop.example', p.modes, 1000 + H), 0, 'over');
  assert.equal(SM.pause([], null, 'about:blank', 0, 0), null);
  assert.equal(SM.pause([], null, 'a.com', 30 * 24 * H, 0).modes.pause['a.com'], 7 * 24 * H, 'capped at a week');
});

test('pause: a site already off for good stays off for good', function () {
  var p = SM.pause(['shop.example'], null, 'shop.example', H, 0);
  assert.deepEqual(p.allowlist, ['shop.example']);
  assert.deepEqual(p.modes.pause, {}, 'no expiry added to a permanent entry');
  var parent = SM.pause(['example.com'], null, 'news.example.com', H, 0);
  assert.deepEqual(parent.modes.pause, {});
});

test('pause twice extends; clearPause drops it', function () {
  var p = SM.pause([], null, 'a.com', H, 0);
  var again = SM.pause(p.allowlist, p.modes, 'a.com', H, 5000);
  assert.equal(again.modes.pause['a.com'], 5000 + H);
  assert.deepEqual(SM.clearPause(again.modes, 'www.a.com').pause, {});
});

test('expire: past pauses leave the allowlist; resumed sites drop their entry; others stay', function () {
  var modes = { pause: { 'a.com': 100, 'b.com': 900, 'gone.com': 900 } };
  var r = SM.expire(['a.com', 'b.com', 'keep.com'], modes, 500);
  assert.ok(r.changed);
  assert.deepEqual(r.allowlist, ['b.com', 'keep.com']);
  assert.deepEqual(r.modes.pause, { 'b.com': 900 }, 'gone.com was resumed by hand');
  var none = SM.expire(['b.com'], { pause: { 'b.com': 900 } }, 500);
  assert.notOk(none.changed);
  assert.equal(SM.nextExpiry(r.modes), 900);
  assert.equal(SM.nextExpiry(null), 0);
});
