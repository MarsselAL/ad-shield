/*
 * Scam shield, lookalike domains (src/shared/lookalike.js): the false-positive fixture
 * (tests/fixtures/lookalike/legit.txt, popular and near-miss legitimate hosts) must never warn,
 * the positive fixture (bad.txt, "host brand") must all warn for the right brand; plus the
 * building blocks (punycode, skeleton, distance, registrable domain) and the speed of a check.
 * The background wiring and the warning-page address are in tests/scamshield.test.js.
 */
globalThis.self = globalThis;
loadSrc('src/shared/lookalike.js');
var LA = globalThis.__TAS__.lookalike;

function lines(name) {
  return fixture(name).split('\n').map(function (s) { return s.trim(); }).filter(function (s) { return s && s.charAt(0) !== '#'; });
}
var LEGIT = lines('lookalike/legit.txt');
var BAD = lines('lookalike/bad.txt').map(function (l) { var p = l.split(/\s+/); return { host: p[0], brand: p[1] }; });

test('brand list: 50-150 brands, each with its official domains', function () {
  assert.ok(LA.BRAND_COUNT >= 50 && LA.BRAND_COUNT <= 150, 'brand count ' + LA.BRAND_COUNT);
  assert.deepEqual(LA.brand('paypal').domains.indexOf('paypal-community.com') !== -1, true);
  assert.equal(LA.brand('nope'), null);
});

test('false positives: no legitimate host in the fixture warns (500+ hosts)', function () {
  assert.ok(LEGIT.length >= 500, 'fixture size ' + LEGIT.length);
  var bad = LEGIT.filter(function (h) { return LA.check(h) !== null; }).map(function (h) { return h + ' -> ' + LA.check(h).brand; });
  assert.deepEqual(bad, []);
});

test('false positives: the tricky names of the brief are in the fixture and do not warn', function () {
  ['paypal-community.com', 'amazon.co.uk', 'aws.amazon.com', 'appleid.apple.com', 'microsoftonline.com', 'live.com',
    'binance.us', 'coinbase.com', 'metamask.io', 'uniswap.org', 'apple.news', 'applebees.com'].forEach(function (h) {
    assert.ok(LEGIT.indexOf(h) !== -1, h + ' in fixture');
    assert.equal(LA.check(h), null, h);
  });
});

test('positives: every lookalike in the fixture warns for its brand', function () {
  assert.ok(BAD.length >= 100, 'fixture size ' + BAD.length);
  var miss = BAD.filter(function (x) { var r = LA.check(x.host); return !r || r.brand !== x.brand; })
    .map(function (x) { return x.host + ' (' + x.brand + ') -> ' + JSON.stringify(LA.check(x.host)); });
  assert.deepEqual(miss, []);
});

test('each rule gives its reason, the brand and the registrable domain to remember', function () {
  var r = LA.check('xn--pypal-4ve.com');
  assert.deepEqual(r, { brand: 'paypal', name: 'PayPal', official: 'paypal.com', reason: 'lookalike', entry: 'xn--pypal-4ve.com' });
  assert.equal(LA.check('www.paypa1.com').reason, 'lookalike');
  assert.equal(LA.check('www.paypa1.com').entry, 'paypa1.com');
  assert.equal(LA.check('rnetamask.io').reason, 'lookalike', 'rn -> m');
  assert.equal(LA.check('pay-pal.com').reason, 'lookalike', 'hyphen');
  assert.equal(LA.check('coinbsae.com').reason, 'typo', 'swap');
  assert.equal(LA.check('paypall.com').reason, 'typo', 'added');
  assert.equal(LA.check('paypl.com').reason, 'typo', 'dropped');
  assert.equal(LA.check('amazom.com').reason, 'typo', 'changed');
  assert.equal(LA.check('metamask-verify.app').reason, 'combo');
  assert.equal(LA.check('secure.paypal-login.co.uk').entry, 'paypal-login.co.uk', 'co.uk-like suffix');
  assert.equal(LA.check('metamask-restore.vercel.app').entry, 'metamask-restore.vercel.app', 'hosting suffix');
  var s = LA.check('www.paypal.com.evil.xyz');
  assert.equal(s.reason, 'subdomain');
  assert.equal(s.entry, 'evil.xyz');
  assert.equal(LA.check('metamask-verify.cheap-hosting.net').reason, 'subdomain');
});

test('never: official domains and their subdomains, brand words alone, short-brand typos, non-hosts', function () {
  ['paypal.com', 'www.paypal.com', 'login.microsoftonline.com', 'steamcommunity.com', 't.me', 'cash.app', 'telegra.ph',
    'paypal.de', 'paypal.co', 'apple.co.jp', 'google.github.io', 'chase.co',            // brand label on another TLD
    'upd.com', 'ebey.com', 'aave.fi', 'dhl-group.com',                                   // short brands: no typo, words only
    'applx.com', 'chasse.com', 'steem.com', 'ledgr.com',                                // everyday-word brands: no typo
    'localhost', 'com', '192.168.1.1', '', 'xn--zz.com', 'PAYPA1.COM', 'a..b'].forEach(function (h) {
    assert.equal(LA.check(h), null, JSON.stringify(h));
  });
  assert.equal(LA.check(null), null);
  assert.equal(LA.check(new Array(300).join('a') + '.com'), null, 'over 253');
});

test('shared hosting: only a listed site itself is official there', function () {
  assert.equal(LA.check('metamask-restore.s3.amazonaws.com').brand, 'metamask', 'not covered by amazonaws.com');
  assert.equal(LA.check('opensea-airdrop.github.io').brand, 'opensea');
  assert.equal(LA.check('my-portfolio.netlify.app'), null);
});

test('punycode: RFC 3492 decoding of homoglyph and ordinary IDN labels', function () {
  assert.equal(LA.decodeLabel('xn--pypal-4ve'), 'pаypal');
  assert.equal(LA.decodeLabel('xn--80ak6aa92e'), 'аррӏе');
  assert.equal(LA.decodeLabel('xn--mnchen-3ya'), 'münchen');
  assert.equal(LA.decodeLabel('xn--e1afmkfd'), 'пример');
  assert.equal(LA.decodeLabel('plain'), 'plain');
  assert.equal(LA.decodeLabel('xn--zz'), null, 'broken encoding');
  assert.equal(LA.skeleton('аррӏе'), 'apple');
  assert.equal(LA.skeleton('rnicr0s0ft'), 'microsoft');
  assert.equal(LA.skeleton('vvhats-app'), 'whatsapp');
});

test('distance: at most one edit or one swap of neighbours', function () {
  assert.equal(LA.dl1('paypal', 'paypal'), 0);
  assert.equal(LA.dl1('paypal', 'paypla'), 1);
  assert.equal(LA.dl1('paypal', 'paypa'), 1);
  assert.equal(LA.dl1('paypal', 'ppaypal'), 1);
  assert.equal(LA.dl1('paypal', 'paxpal'), 1);
  assert.equal(LA.dl1('paypal', 'pyapla'), 2);
  assert.equal(LA.dl1('paypal', 'pa'), 2);
});

test('registrable domain: last two labels, co.uk-like and hosting suffixes', function () {
  assert.deepEqual(LA.split('a.b.example.com'), { reg: 'example.com', label: 'example', sub: ['a', 'b'], shared: false });
  assert.equal(LA.split('x.example.co.uk').reg, 'example.co.uk');
  assert.equal(LA.split('x.example.com.au').reg, 'example.com.au');
  assert.equal(LA.split('a.proj.vercel.app').reg, 'proj.vercel.app');
  assert.equal(LA.split('proj.vercel.app').shared, true);
  assert.equal(LA.split('vercel.app').reg, 'vercel.app', 'the platform itself');
  assert.equal(LA.split('com'), null);
});

test('speed: a check takes well under a millisecond', function () {
  var hosts = LEGIT.concat(BAD.map(function (x) { return x.host; }));
  var t0 = Date.now(), n = 0;
  while (n < 3000) { LA.check(hosts[n % hosts.length]); n++; }
  var per = (Date.now() - t0) / n;
  print('  lookalike check: ' + per.toFixed(3) + ' ms per host');
  assert.ok(per < 1, per + ' ms');
});
