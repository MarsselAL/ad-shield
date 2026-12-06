/* One-time picker secret (src/shared/pickertoken.js): only a save carrying the token the popup
 * stored for this tab, from the top frame of the same document, before it expires, is accepted. */
loadSrc('src/shared/pickertoken.js');
var T = __TAS__.pickerToken;

var BYTES = [0, 1, 15, 16, 127, 128, 200, 255, 9, 10, 11, 12, 13, 14, 171, 205];
var HEX = '00010f107f80c8ff090a0b0c0d0eabcd';
var NOW = 1700000000000;
var SENDER = { frameId: 0, documentId: 'DOC-A', tab: { id: 7 } };

test('key: per tab, in storage.session', function () {
  assert.equal(T.key(7), 'pickerToken:7');
  assert.equal(T.key(123), T.PREFIX + '123');
});

test('create: 32 lower-case hex chars from 16 bytes, documentId, exp = now + 30 min', function () {
  var t = T.create(new Uint8Array(BYTES), 'DOC-A', NOW);
  assert.deepEqual(t, { token: HEX, documentId: 'DOC-A', exp: NOW + 30 * 60 * 1000 });
  assert.equal(T.TTL_MS, 30 * 60 * 1000);
  assert.equal(T.create(BYTES, undefined, NOW).documentId, null, 'unknown documentId');
  assert.equal(T.create(BYTES, 5, NOW).documentId, null);
  assert.equal(T.create(new Uint8Array(15), 'd', NOW), null, 'too short');
  assert.equal(T.create(new Uint8Array(17), 'd', NOW), null, 'too long');
  assert.equal(T.create(null, 'd', NOW), null);
  assert.equal(T.create(BYTES.slice(0, 15).concat([256]), 'd', NOW), null, 'not a byte');
  assert.equal(T.create(BYTES.slice(0, 15).concat(['a']), 'd', NOW), null);
  assert.equal(T.create(new Uint8Array(16), 'd', NOW).token, '00000000000000000000000000000000');
});

test('check: the right token from the top frame of the same document is accepted', function () {
  var stored = T.create(BYTES, 'DOC-A', NOW);
  assert.equal(T.check(stored, HEX, SENDER, NOW + 1000), null);
  assert.equal(T.check(stored, HEX, { frameId: 0 }, NOW), null, 'sender without documentId (older Chrome)');
  assert.equal(T.check(T.create(BYTES, null, NOW), HEX, SENDER, NOW), null, 'popup did not learn the documentId');
});

test('check: wrong token, non-hex and missing tokens are refused', function () {
  var stored = T.create(BYTES, 'DOC-A', NOW);
  assert.equal(T.check(stored, '00010f107f80c8ff090a0b0c0d0eabce', SENDER, NOW), 'wrong-token');
  assert.equal(T.check(stored, HEX.toUpperCase(), SENDER, NOW), 'bad-token', 'upper case is not the token');
  assert.equal(T.check(stored, HEX.slice(0, 31), SENDER, NOW), 'bad-token', 'too short');
  assert.equal(T.check(stored, HEX + '0', SENDER, NOW), 'bad-token', 'too long');
  assert.equal(T.check(stored, 'zz010f107f80c8ff090a0b0c0d0eabcd', SENDER, NOW), 'bad-token', 'not hex');
  assert.equal(T.check(stored, undefined, SENDER, NOW), 'bad-token', 'no token in the message');
  assert.equal(T.check(stored, { toString: function () { return HEX; } }, SENDER, NOW), 'bad-token', 'object');
});

test('check: expired tokens are refused', function () {
  var stored = T.create(BYTES, 'DOC-A', NOW);
  assert.equal(T.check(stored, HEX, SENDER, stored.exp - 1), null);
  assert.equal(T.check(stored, HEX, SENDER, stored.exp), 'expired');
  assert.equal(T.check(stored, HEX, SENDER, stored.exp + 1), 'expired');
  assert.equal(T.check(stored, HEX, SENDER, undefined), 'expired', 'no clock');
});

test('check: only the top frame of the document the popup injected into', function () {
  var stored = T.create(BYTES, 'DOC-A', NOW);
  assert.equal(T.check(stored, HEX, { frameId: 3, documentId: 'DOC-A' }, NOW), 'frame', 'sub-frame');
  assert.equal(T.check(stored, HEX, { documentId: 'DOC-A' }, NOW), 'frame', 'no frameId');
  assert.equal(T.check(stored, HEX, { frameId: '0', documentId: 'DOC-A' }, NOW), 'frame');
  assert.equal(T.check(stored, HEX, null, NOW), 'frame');
  assert.equal(T.check(stored, HEX, { frameId: 0, documentId: 'DOC-B' }, NOW), 'document', 'page navigated since');
});

test('check: missing or malformed stored record is refused', function () {
  assert.equal(T.check(undefined, HEX, SENDER, NOW), 'no-token', 'picker never opened from the popup');
  assert.equal(T.check(null, HEX, SENDER, NOW), 'no-token');
  assert.equal(T.check('x', HEX, SENDER, NOW), 'no-token');
  assert.equal(T.check({ token: HEX }, HEX, SENDER, NOW), 'no-token', 'no exp');
  assert.equal(T.check({ token: 'abc', exp: NOW + 1 }, 'abc', SENDER, NOW), 'no-token', 'stored token not 32 hex');
  assert.equal(T.check({ token: '', exp: NOW + 1 }, '', SENDER, NOW), 'no-token');
});

test('REFUSED: the text the picker shows', function () {
  assert.equal(T.REFUSED, 'Open the picker from the AdBrake button to save.');
});
