/* Element picker safety rules (src/shared/pickerguard.js): trusted input only, no action while
 * the panel is covered (Intersection Observer v2) or right after it changed. */
loadSrc('src/shared/pickerguard.js');
var G = __TAS__.pickerGuard;

test('trusted: only isTrusted === true events count', function () {
  assert.ok(G.trusted({ isTrusted: true }));
  assert.notOk(G.trusted({ isTrusted: false }), 'page-dispatched event');
  assert.notOk(G.trusted({}), 'no flag');
  assert.notOk(G.trusted(null));
  assert.notOk(G.trusted({ isTrusted: 'true' }));
});

test('visibleFrom: IOv2 isVisible, intersecting, and browsers without v2', function () {
  assert.equal(G.visibleFrom({ isIntersecting: true, isVisible: true }), true);
  assert.equal(G.visibleFrom({ isIntersecting: true, isVisible: false }), false, 'covered or faded');
  assert.equal(G.visibleFrom({ isIntersecting: false, isVisible: true }), false, 'off screen');
  assert.equal(G.visibleFrom({ isIntersecting: true }), null, 'no v2: cannot tell');
  assert.equal(G.visibleFrom({ isIntersecting: false }), false);
  assert.equal(G.visibleFrom(null), false);
});

test('blockReason: untrusted, covered, settling, then allowed', function () {
  var base = { trusted: true, visible: true, visibleSince: 0, changedAt: 0, now: 10000 };
  assert.equal(G.blockReason(base), null);
  assert.equal(G.blockReason(Object.assign({}, base, { trusted: false })), 'untrusted');
  assert.equal(G.blockReason(Object.assign({}, base, { visible: false })), 'covered');
  assert.equal(G.blockReason(Object.assign({}, base, { visible: false, trusted: false })), 'untrusted');
  assert.equal(G.blockReason(Object.assign({}, base, { visibleSince: 10000 - G.SETTLE_MS + 1 })), 'settling', 'just uncovered');
  assert.equal(G.blockReason(Object.assign({}, base, { changedAt: 9990 })), 'settling', 'selection just changed');
  assert.equal(G.blockReason(Object.assign({}, base, { changedAt: 10000 - G.SETTLE_MS })), null);
  assert.equal(G.blockReason(Object.assign({}, base, { visible: null, visibleSince: null })), null, 'no v2: not blocked');
  assert.equal(G.blockReason(null), 'untrusted');
});

test('message: plain text for refusals', function () {
  assert.includes(G.message('covered'), 'covers');
  assert.includes(G.message('settling'), 'again');
  assert.equal(G.message('untrusted'), '');
});
