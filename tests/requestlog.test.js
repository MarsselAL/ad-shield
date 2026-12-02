/* "What was blocked" log (src/shared/requestlog.js) against the real rulesets in rules/. */
loadSrc('src/config.js', 'src/shared/blocking.js', 'src/shared/sitemodes.js', 'src/shared/requestlog.js');
var B = __TAS__.blocking;
var R = __TAS__.requestLog;
var manifest = JSON.parse(readFile('manifest.json'));
var RULESET_IDS = manifest.declarative_net_request.rule_resources.map(function (r) { return r.id; });

function ruleOf(rs, id) {
  return JSON.parse(readFile('rules/' + rs + '.json')).filter(function (r) { return r.id === id; })[0];
}

test('sourceName: every manifest ruleset has a plain-language name', function () {
  RULESET_IDS.forEach(function (id) {
    var n = R.sourceName(id, 1);
    assert.ok(n && n.indexOf('(' + id + ')') === -1, id + ' -> ' + n);
  });
  assert.equal(R.sourceName('ads_1', 5), 'EasyList (ads)');
  assert.equal(R.sourceName('privacy_1', 5), 'EasyPrivacy (trackers)');
  assert.equal(R.sourceName('cookies_1', 5), 'EasyList Cookie List');
  assert.equal(R.sourceName('_dynamic', B.ALLOWLIST_RULE_ID), 'Your allowlist (blocking off on this site)');
  assert.equal(R.sourceName('_dynamic', __TAS__.siteModes.LIGHT_RULE_ID), 'Adblock-wall mode for this site');
  assert.equal(R.sourceName('_dynamic', B.DYNAMIC_BASES.trackers + 7), 'EasyPrivacy (trackers), updated');
});

test('actionText: block, stand-in, cookies, parameters, GPC, allow', function () {
  assert.equal(R.actionText(ruleOf('ads_1', 1), 'ads_1'), 'Blocked');
  assert.equal(R.actionText(ruleOf('ads_surrogates', 1), 'ads_surrogates'), 'Replaced');
  assert.equal(R.actionText(ruleOf('cookie_strip', 1), 'cookie_strip'), 'Cookies removed');
  assert.equal(R.actionText(ruleOf('removeparam', 1), 'removeparam'), 'Address cleaned');
  assert.equal(R.actionText(ruleOf('gpc', 1), 'gpc'), 'Privacy signal sent');
  assert.equal(R.actionText(ruleOf('client_ads', 500001), 'client_ads'), 'Allowed');
  assert.equal(R.actionText(null, 'cookie_strip'), 'Cookies removed', 'before the rule is looked up');
  assert.equal(R.actionText(null, 'ads_1'), 'Blocked');
});

test('ruleText: domains (naming the one that matched), url filters, types, party, initiators', function () {
  var r = { condition: { requestDomains: ['a.com', 'doubleclick.net', 'c.org', 'd.io', 'e.net'], resourceTypes: ['script'], domainType: 'thirdParty' } };
  assert.equal(R.ruleText(r), 'requests to a.com, doubleclick.net, c.org and 2 more (script) from other sites');
  assert.equal(R.ruleText(r, 'securepubads.g.doubleclick.net'), 'requests to doubleclick.net (one of 5 listed sites) (script) from other sites');
  assert.equal(R.ruleText(ruleOf('youtube', 1)), 'addresses matching "||youtube.com/pagead/"');
  assert.includes(R.ruleText(ruleOf('trackers', 1)), 'addresses matching a pattern');
  assert.includes(R.ruleText(ruleOf('trackers', 1)), 'on twitch.tv');
  assert.includes(R.ruleText(ruleOf('unwrap', 1)), 'except on ');
  assert.equal(R.ruleText(null), '');
  assert.equal(R.ruleText({ condition: {} }), 'all requests');
  assert.equal(R.ruleText(ruleOf('gpc', 1)), 'all requests (page)');
});

test('rows from getMatchedRules: newest first, described once the rules are looked up', function () {
  var infos = [
    { rule: { ruleId: 1, rulesetId: 'youtube' }, tabId: 7, timeStamp: 100 },
    { rule: { ruleId: 1, rulesetId: 'cookie_strip' }, tabId: 7, timeStamp: 300 },
    { rule: { ruleId: 'x', rulesetId: 'ads_1' }, tabId: 7, timeStamp: 200 },
    null
  ];
  var miss = R.missing(infos, null, {});
  assert.deepEqual(miss, { youtube: [1], cookie_strip: [1] });
  var lookup = {};
  lookup[R.key('youtube', 1)] = ruleOf('youtube', 1);
  var rows = R.rows(infos, null, lookup);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].t, 300);
  assert.equal(rows[0].source, 'AdBrake tracking-cookie rules');
  assert.equal(rows[0].rule, '', 'not looked up yet');
  assert.equal(rows[1].action, 'Blocked');
  assert.equal(rows[1].what, '', 'no address without the debug feed');
  assert.includes(rows[1].rule, 'youtube.com/pagead/');
  assert.deepEqual(R.missing(infos, null, lookup), { cookie_strip: [1] });
  assert.deepEqual(R.summary(rows), { blocked: 1, other: 1 });
});

test('rows from debug records carry the (shortened) address and type', function () {
  var dbg = [{ t: 5, url: 'https://securepubads.g.doubleclick.net/tag/js/gpt.js?x=secret', type: 'script', rulesetId: 'ads_surrogates', ruleId: 1 }];
  var lookup = {};
  lookup[R.key('ads_surrogates', 1)] = ruleOf('ads_surrogates', 1);
  var rows = R.rows([{ rule: { ruleId: 9, rulesetId: 'ads_1' }, timeStamp: 1 }], dbg, lookup);
  assert.equal(rows.length, 1, 'debug records win');
  assert.equal(rows[0].what, 'https://securepubads.g.doubleclick.net/tag/js/gpt.js?… (script)');
  assert.equal(rows[0].action, 'Replaced');
});

test('debugRecord / appendDebug: tab requests only, capped', function () {
  var ev = { request: { tabId: 4, url: 'https://ads.example/x.js?id=1', type: 'script' }, rule: { ruleId: 3, rulesetId: 'ads_1' } };
  assert.deepEqual(R.debugRecord(ev, 9), { tabId: 4, rec: { t: 9, url: 'https://ads.example/x.js?…', type: 'script', rulesetId: 'ads_1', ruleId: 3 } });
  assert.equal(R.debugRecord({ request: { tabId: -1, url: 'x' }, rule: { ruleId: 1, rulesetId: 'a' } }, 1), null, 'not in a tab');
  assert.equal(R.debugRecord({}, 1), null);
  var l = [];
  for (var i = 0; i < R.MAX_DEBUG + 10; i++) l = R.appendDebug(l, [{ t: i }]);
  assert.equal(l.length, R.MAX_DEBUG);
  assert.equal(l[0].t, 10);
});

test('fetchablePath: only manifest rulesets, no path tricks', function () {
  assert.equal(R.fetchablePath('ads_1', RULESET_IDS), 'rules/ads_1.json');
  assert.equal(R.fetchablePath('../manifest', RULESET_IDS), null);
  assert.equal(R.fetchablePath('_dynamic', RULESET_IDS), null);
  assert.equal(R.fetchablePath('nope', RULESET_IDS), null);
});

test('shortUrl: query dropped, long addresses capped', function () {
  assert.equal(R.shortUrl('https://a.com/p#frag'), 'https://a.com/p');
  assert.equal(R.shortUrl('https://a.com/' + 'x'.repeat(400)).length, 301);
});
