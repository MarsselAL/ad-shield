/*
 * Scam shield, wallet warnings: the request check (src/shared/walletcheck.js) on realistic
 * payloads (permits, Permit2, unlimited approvals, setApprovalForAll, eth_sign) and on a
 * false-positive set of everyday wallet flows that must never warn; then the MAIN-world wrapper
 * (src/content/wallet-main.js) with the isolated guard (src/content/scamguard.js) on a fake DOM:
 * lazy wrapping (in place, by Proxy, left alone), EIP-6963, legacy send/sendAsync, pause /
 * Reject (4001) / Continue, pass-through without delay. The drawing is replaced
 * (scamGuard.setShow); tests/test_scamguard_live.py checks the real one in Chrome.
 */
globalThis.self = globalThis;
loadSrc('src/shared/walletcheck.js');
var WC = globalThis.__TAS__.walletCheck;
var NOW = 1765200000;   // 2025-12-08

function flush() {
  var p = Promise.resolve();
  for (var i = 0; i < 20; i++) p = p.then(function () {});
  return p;
}

var ME = '0x9a8f92a830a5cb89a3816e3d267cb7791c16b04d';
var SPENDER = '0x1f9840a85d5af5bf1d1762f925bdaddc4201f984';
var USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
var DAI = '0x6b175474e89094c44da98b954eedeac495271d0f';
var WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
var BAYC = '0xbc4ca0eda7647a8ab7c2061c2e118a18a936f13d';
var ROUTER = '0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad';
var PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
var MAX256 = '115792089237316195423570985008687907853269984665640564039457584007913129639935';
var MAX160 = '1461501637330902918203684832716283019655932542975';
var MAX48 = '281474976710655';

function pad(hex) { hex = hex.replace(/^0x/, ''); return new Array(65 - hex.length).join('0') + hex; }
function calldata(sel, words) { return sel + words.map(pad).join(''); }
var FF = new Array(65).join('f');
var D712 = [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }];

function permit(value, deadline) {
  return {
    types: { EIP712Domain: D712, Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
    primaryType: 'Permit',
    domain: { name: 'USD Coin', version: '2', chainId: 1, verifyingContract: USDC },
    message: { owner: ME, spender: SPENDER, value: value, nonce: 0, deadline: deadline }
  };
}
var DAI_PERMIT = {
  types: { EIP712Domain: D712, Permit: [{ name: 'holder', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'expiry', type: 'uint256' }, { name: 'allowed', type: 'bool' }] },
  primaryType: 'Permit',
  domain: { name: 'Dai Stablecoin', version: '1', chainId: 1, verifyingContract: DAI },
  message: { holder: ME, spender: SPENDER, nonce: 3, expiry: 0, allowed: true }
};
var P2_DOMAIN = { name: 'Permit2', chainId: 1, verifyingContract: '0x000000000022D473030F116dDEE9F6B43aC78BA3' };
var PERMIT_SINGLE = {
  types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }],
    PermitSingle: [{ name: 'details', type: 'PermitDetails' }, { name: 'spender', type: 'address' }, { name: 'sigDeadline', type: 'uint256' }],
    PermitDetails: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint160' }, { name: 'expiration', type: 'uint48' }, { name: 'nonce', type: 'uint48' }] },
  primaryType: 'PermitSingle',
  domain: P2_DOMAIN,
  message: { details: { token: USDC, amount: MAX160, expiration: MAX48, nonce: '0' }, spender: ROUTER, sigDeadline: String(NOW + 1800) }
};
var PERMIT_BATCH = {
  types: { PermitBatch: [], PermitDetails: [] }, primaryType: 'PermitBatch', domain: P2_DOMAIN,
  message: { details: [{ token: USDC, amount: '5000000', expiration: String(NOW + 30 * 86400), nonce: '1' },
    { token: WETH, amount: MAX160, expiration: String(NOW + 3 * 365 * 86400), nonce: '0' }], spender: SPENDER, sigDeadline: String(NOW + 1800) }
};
var PERMIT_TRANSFER = {
  types: { PermitTransferFrom: [], TokenPermissions: [] }, primaryType: 'PermitTransferFrom', domain: P2_DOMAIN,
  message: { permitted: { token: WETH, amount: '1000000000000000000' }, spender: SPENDER, nonce: '7', deadline: String(NOW + 600) }
};
var PERMIT_WITNESS = {
  types: { PermitWitnessTransferFrom: [], TokenPermissions: [], ExclusiveDutchOrder: [] }, primaryType: 'PermitWitnessTransferFrom', domain: P2_DOMAIN,
  message: { permitted: { token: USDC, amount: '250000000' }, spender: '0x6000da47483062a0d734ba3dc7576ce6a0b645c4', nonce: '1993', deadline: String(NOW + 120),
    witness: { info: { reactor: '0x6000da47483062a0d734ba3dc7576ce6a0b645c4', swapper: ME }, inputToken: USDC } }
};
var GENERIC_UNLIMITED = {
  types: { EIP712Domain: D712, Allowance: [] }, primaryType: 'Allowance', domain: { name: 'Drainer', version: '1', chainId: 1, verifyingContract: USDC },
  message: { grant: { operator: SPENDER, allowance: MAX256 }, owner: ME }
};

function v4(td, asObject) { return { method: 'eth_signTypedData_v4', params: [ME, asObject ? td : JSON.stringify(td)] }; }
function tx(data, to, value) { return { method: 'eth_sendTransaction', params: [{ from: ME, to: to, data: data, value: value || '0x0' }] }; }

var APPROVE_MAX = tx(calldata('0x095ea7b3', [SPENDER, FF]), USDC);
var POSITIVE = [
  ['eth_sign', { method: 'eth_sign', params: [ME, '0x879a053d4800c6354e76c7985a865d2922c82fb5b3f4577b2fe08b998954f2e0'] }, 'raw hash'],
  ['permit (unlimited, far deadline)', v4(permit(MAX256, 4102444800)), 'unlimited amount'],
  ['permit (exact amount, soon)', v4(permit('1000000', NOW + 1200)), 'up to 1000000'],
  ['permit as object, params reversed', { method: 'eth_signTypedData_v4', params: [permit(MAX256, NOW + 60), ME] }, 'unlimited amount'],
  ['permit with eth_signTypedData_v3', { method: 'eth_signTypedData_v3', params: [ME, JSON.stringify(permit('0x' + FF, NOW + 60))] }, 'unlimited amount'],
  ['DAI permit (allowed, expiry 0)', v4(DAI_PERMIT), 'never expires'],
  ['Permit2 PermitSingle (max uint160, max uint48)', v4(PERMIT_SINGLE), 'never expires'],
  ['Permit2 PermitBatch', v4(PERMIT_BATCH), 'more than a year'],
  ['Permit2 PermitTransferFrom', v4(PERMIT_TRANSFER), 'Permit2 signature'],
  ['Permit2 PermitWitnessTransferFrom (UniswapX)', v4(PERMIT_WITNESS), 'Permit2 signature'],
  ['generic typed data with an operator and an unlimited amount', v4(GENERIC_UNLIMITED), 'unlimited token amount'],
  ['approve(spender, max uint256)', APPROVE_MAX, 'with no limit'],
  ['approve(spender, 2^255)', tx(calldata('0x095ea7b3', [SPENDER, '8' + new Array(64).join('0')]), USDC), 'with no limit'],
  ['approve(spender, max uint96)', tx(calldata('0x095ea7b3', [SPENDER, 'ffffffffffffffffffffffff']), USDC), 'with no limit'],
  ['increaseAllowance unlimited', tx(calldata('0x39509351', [SPENDER, FF]), USDC), 'with no limit'],
  ['increaseApproval unlimited (input field)', { method: 'eth_sendTransaction', params: [{ from: ME, to: DAI, input: calldata('0xd73dd623', [SPENDER, FF]) }] }, 'with no limit'],
  ['setApprovalForAll(operator, true)', tx(calldata('0xa22cb465', [SPENDER, '1']), BAYC), 'every NFT you own'],
  ['Permit2 approve', tx(calldata('0x87517c45', [USDC, SPENDER, 'ffffffffffffffffffffffffffffffffffffffff', 'ffffffffffff']), PERMIT2), 'Permit2 approval'],
  ['eth_signTransaction approve', { method: 'eth_signTransaction', params: [{ from: ME, to: USDC, data: calldata('0x095ea7b3', [SPENDER, FF]) }] }, 'with no limit'],
  ['wallet_sendCalls with an unlimited approve', { method: 'wallet_sendCalls', params: [{ version: '1.0', chainId: '0x1', from: ME,
    calls: [{ to: USDC, data: calldata('0xa9059cbb', [SPENDER, '64']) }, { to: WETH, data: calldata('0x095ea7b3', [SPENDER, FF]) }] }] }, 'with no limit']
];

function hexOf(s) { var h = '0x'; for (var i = 0; i < s.length; i++) h += ('0' + s.charCodeAt(i).toString(16)).slice(-2); return h; }
var SIWE = 'app.example.org wants you to sign in with your Ethereum account:\n' + ME + '\n\nSign in to Example.\n\nURI: https://app.example.org\nVersion: 1\nChain ID: 1\nNonce: 32891756\nIssued At: 2025-12-08T16:25:24Z';
var MAIL = {
  types: { EIP712Domain: D712, Person: [{ name: 'name', type: 'string' }, { name: 'wallet', type: 'address' }],
    Mail: [{ name: 'from', type: 'Person' }, { name: 'to', type: 'Person' }, { name: 'contents', type: 'string' }] },
  primaryType: 'Mail',
  domain: { name: 'Ether Mail', version: '1', chainId: 1, verifyingContract: '0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC' },
  message: { from: { name: 'Cow', wallet: '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826' }, to: { name: 'Bob', wallet: '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB' }, contents: 'Hello, Bob!' }
};
var SEAPORT_LISTING = {
  types: { EIP712Domain: D712, OrderComponents: [], OfferItem: [], ConsiderationItem: [] }, primaryType: 'OrderComponents',
  domain: { name: 'Seaport', version: '1.6', chainId: 1, verifyingContract: '0x0000000000000068f116a894984e2db1123eb395' },
  message: { offerer: ME, zone: '0x0000000000000000000000000000000000000000',
    offer: [{ itemType: '2', token: BAYC, identifierOrCriteria: '1234', startAmount: '1', endAmount: '1' }],
    consideration: [{ itemType: '0', token: '0x0000000000000000000000000000000000000000', identifierOrCriteria: '0', startAmount: '9750000000000000000', endAmount: '9750000000000000000', recipient: ME }],
    orderType: '0', startTime: String(NOW), endTime: String(NOW + 30 * 86400), zoneHash: '0x' + pad('0'), salt: '1', conduitKey: '0x' + pad('0'), counter: '0' }
};
var VOTE = { types: { EIP712Domain: D712, Vote: [] }, primaryType: 'Vote', domain: { name: 'snapshot', version: '0.1.4' },
  message: { from: ME, space: 'example.eth', timestamp: NOW, proposal: '0x' + pad('ab'), choice: 1, reason: '', app: 'snapshot', metadata: '{}' } };
var SAFE_TX = { types: { EIP712Domain: [], SafeTx: [] }, primaryType: 'SafeTx', domain: { chainId: 1, verifyingContract: '0x1234567890123456789012345678901234567890' },
  message: { to: USDC, value: '0', data: calldata('0xa9059cbb', [SPENDER, 'f4240']), operation: 0, safeTxGas: 0, baseGas: 0, gasPrice: 0, gasToken: '0x0000000000000000000000000000000000000000', refundReceiver: '0x0000000000000000000000000000000000000000', nonce: 5 } };
var V2_SWAP = calldata('0x38ed1739', ['de0b6b3a7640000', '1', 'a0', ME, (NOW + 1200).toString(16), '2', USDC, WETH]);
var UR_EXECUTE = '0x3593564c' + pad('60') + pad('a0') + pad((NOW + 1800).toString(16)) + pad('2') + '0b00000000000000000000000000000000000000000000000000000000000000' + pad('2');

var FALSE_POSITIVES = [
  ['eth_requestAccounts', { method: 'eth_requestAccounts' }],
  ['eth_accounts', { method: 'eth_accounts', params: [] }],
  ['eth_chainId', { method: 'eth_chainId' }],
  ['net_version', { method: 'net_version' }],
  ['wallet_switchEthereumChain', { method: 'wallet_switchEthereumChain', params: [{ chainId: '0x89' }] }],
  ['wallet_addEthereumChain', { method: 'wallet_addEthereumChain', params: [{ chainId: '0xa4b1', chainName: 'Arbitrum One', rpcUrls: ['https://arb1.arbitrum.io/rpc'] }] }],
  ['wallet_requestPermissions', { method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] }],
  ['eth_getBalance', { method: 'eth_getBalance', params: [ME, 'latest'] }],
  ['eth_call with approve calldata (a read, not a transaction)', { method: 'eth_call', params: [{ to: USDC, data: calldata('0x095ea7b3', [SPENDER, FF]) }, 'latest'] }],
  ['eth_estimateGas', { method: 'eth_estimateGas', params: [{ from: ME, to: SPENDER, value: '0x1' }] }],
  ['SIWE personal_sign', { method: 'personal_sign', params: [hexOf(SIWE), ME] }],
  ['personal_sign plain text', { method: 'personal_sign', params: ['Welcome to OpenSea! Click to sign in.', ME] }],
  ['plain ETH transfer', { method: 'eth_sendTransaction', params: [{ from: ME, to: SPENDER, value: '0xde0b6b3a7640000' }] }],
  ['plain ETH transfer with data 0x', tx('0x', SPENDER, '0x2386f26fc10000')],
  ['approve of an exact small amount (1 USDC)', tx(calldata('0x095ea7b3', [SPENDER, 'f4240']), USDC)],
  ['approve of 0 (revoke)', tx(calldata('0x095ea7b3', [SPENDER, '0']), USDC)],
  ['ERC-721 approve(to, tokenId)', tx(calldata('0x095ea7b3', [SPENDER, '4d2']), BAYC)],
  ['setApprovalForAll(operator, false) (revoke)', tx(calldata('0xa22cb465', [SPENDER, '0']), BAYC)],
  ['ERC-20 transfer', tx(calldata('0xa9059cbb', [SPENDER, 'f4240']), USDC)],
  ['Uniswap V2 swapExactTokensForTokens', tx(V2_SWAP, '0x7a250d5630b4cf539739df2c5dacb4c659f2488d')],
  ['Uniswap Universal Router execute', tx(UR_EXECUTE, ROUTER, '0x16345785d8a0000')],
  ['WETH deposit', tx('0xd0e30db0', WETH, '0xde0b6b3a7640000')],
  ['wallet_sendCalls of transfers', { method: 'wallet_sendCalls', params: [{ version: '1.0', calls: [{ to: USDC, data: calldata('0xa9059cbb', [SPENDER, '64']) }, { to: SPENDER, value: '0x1' }] }] }],
  ['EIP-712 Mail example (v4, string)', v4(MAIL)],
  ['EIP-712 Mail example (v3, object)', { method: 'eth_signTypedData_v3', params: [ME, MAIL] }],
  ['Seaport listing order', v4(SEAPORT_LISTING)],
  ['Snapshot vote', v4(VOTE)],
  ['Safe transaction (SafeTx)', v4(SAFE_TX)],
  ['legacy eth_signTypedData (v1 array)', { method: 'eth_signTypedData', params: [[{ type: 'string', name: 'Message', value: 'Hi, Alice!' }, { type: 'uint32', name: 'A number', value: '1337' }], ME] }],
  ['malformed typed data', { method: 'eth_signTypedData_v4', params: [ME, '{not json'] }],
  ['malformed transaction', { method: 'eth_sendTransaction', params: ['nonsense'] }],
  ['no params', { method: 'eth_sendTransaction' }]
];

test('flags permits, Permit2, unlimited approvals, setApprovalForAll and eth_sign (' + POSITIVE.length + ' payloads)', function () {
  POSITIVE.forEach(function (c) {
    var r = WC.check(c[1].method, c[1].params, NOW);
    assert.ok(r, c[0] + ' flagged');
    assert.ok(typeof r.title === 'string' && r.title.indexOf('This site asks') === 0, c[0] + ' title');
    assert.includes(r.lines.join(' '), c[2], c[0]);
    assert.includes(r.lead, 'Scammers use this to empty wallets', c[0]);
  });
});

test('false-positive set: everyday wallet flows never warn (' + FALSE_POSITIVES.length + ' payloads)', function () {
  var bad = FALSE_POSITIVES.filter(function (c) { return WC.check(c[1].method, c[1].params, NOW) !== null; }).map(function (c) { return c[0]; });
  assert.deepEqual(bad, [], 'warned on normal flows');
});

test('plain words: spender, token and amounts shown, exact permits without "unlimited"', function () {
  var r = WC.check('eth_signTypedData_v4', [ME, JSON.stringify(permit('1000000', NOW + 1200))], NOW);
  assert.includes(r.lines.join(' '), '0x1f98…f984');
  assert.includes(r.lines.join(' '), '0xa0b8…eb48 (USD Coin)');
  assert.notIncludes(r.lines.join(' '), 'unlimited');
  assert.notIncludes(r.lines.join(' '), 'never expires');
  var a = WC.check('eth_sendTransaction', APPROVE_MAX.params, NOW);
  assert.equal(a.title, 'This site asks for unlimited access to your tokens');
  var s = WC.check('eth_sendTransaction', tx(calldata('0xa22cb465', [SPENDER, '1']), BAYC).params, NOW);
  assert.equal(s.title, 'This site asks for control of all your NFTs in a collection');
  assert.ok(WC.unlimited(MAX256) && WC.unlimited(MAX160) && WC.unlimited('0x' + FF) && !WC.unlimited('1000000') && !WC.unlimited('abc'));
  assert.equal(WC.check(null, null, NOW), null);
  assert.equal(WC.check('eth_signTypedData_v4', null, NOW), null);
});

// ---------------------------------------------------------------- the wrapper on a fake DOM
var env;
function makeEnv(opts) {
  opts = opts || {};
  function ET() {}
  ET.prototype.addEventListener = function (t, fn) { var l = this._l || (this._l = {}); (l[t] = l[t] || []).push(fn); };
  ET.prototype.removeEventListener = function (t, fn) {
    var a = (this._l || {})[t] || [];
    var i = a.indexOf(fn);
    if (i !== -1) a.splice(i, 1);
  };
  ET.prototype.dispatchEvent = function (e) {
    var self = this;
    ((this._l || {})[e.type] || []).slice().forEach(function (fn) { fn.call(self, e); });
    return !e.defaultPrevented;
  };
  function Ev(type, init) {
    init = init || {};
    this.type = type;
    this.detail = init.detail === undefined ? null : init.detail;
    this.cancelable = !!init.cancelable;
    this.defaultPrevented = false;
  }
  Ev.prototype.preventDefault = function () { if (this.cancelable) this.defaultPrevented = true; };
  var e = { shown: [], Ev: Ev };
  var doc = new ET();
  doc.title = 'dapp';
  doc.body = { innerText: '' };
  doc.documentElement = {};
  e.doc = doc;
  globalThis.EventTarget = ET;
  globalThis.Event = Ev;
  globalThis.CustomEvent = Ev;
  globalThis.document = doc;
  globalThis.innerWidth = opts.width || 1280;
  globalThis.innerHeight = 800;
  globalThis.location = { hostname: 'app.example.org' };
  globalThis.crypto = { getRandomValues: function (b) { for (var i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256); return b; } };
  globalThis._l = {};
  globalThis.addEventListener = ET.prototype.addEventListener;
  globalThis.removeEventListener = ET.prototype.removeEventListener;
  globalThis.dispatchEvent = ET.prototype.dispatchEvent;
  delete globalThis.ethereum;
  if (opts.before) opts.before(e);
  if (globalThis.__TAS__) { delete globalThis.__TAS__.scamGuard; delete globalThis.__TAS__.clickFix; }
  if (opts.guard !== false) {
    load('src/shared/walletcheck.js');
    load('src/content/scamguard.js');
  }
  load('src/content/wallet-main.js');
  e.SG = globalThis.__TAS__.scamGuard;
  if (e.SG) e.SG.setShow(function (spec) { e.shown.push(spec); return true; });
  env = e;
  return e;
}

/** A wallet-like provider: request / send / sendAsync record their calls. */
function provider(name) {
  var p = { name: name || 'w', calls: [], listeners: [] };
  p.request = function (args) { p.calls.push(['request', args, this]); return Promise.resolve('ok:' + args.method); };
  p.sendAsync = function (payload, cb) { p.calls.push(['sendAsync', payload]); cb(null, { id: payload.id, jsonrpc: '2.0', result: 'ok' }); };
  p.send = function (a, b) {
    p.calls.push(['send', a, b]);
    if (typeof a === 'string') return Promise.resolve('ok:' + a);
    if (typeof b === 'function') { b(null, { id: a.id, jsonrpc: '2.0', result: 'ok' }); return undefined; }
    return { id: a.id, jsonrpc: '2.0', result: [ME] };
  };
  p.on = function (ev, fn) { p.listeners.push([ev, fn]); return p; };
  return p;
}

test('unflagged calls pass straight through: same arguments object, same promise, no delay', function () {
  var w = provider();
  makeEnv({ before: function () { globalThis.ethereum = w; } });
  var args = { method: 'eth_chainId' };
  var p = ethereum.request(args);
  assert.equal(w.calls.length, 1, 'called synchronously');
  assert.equal(w.calls[0][1], args, 'the page\'s own object (method not inspected)');
  assert.equal(w.calls[0][2], w, 'this = the provider');
  var t = ethereum.request(tx('0x', SPENDER, '0x1'));
  assert.equal(w.calls.length, 2, 'plain ETH transfer forwarded at once');
  assert.deepEqual(w.calls[1][1], tx('0x', SPENDER, '0x1'), 'unchanged content');
  assert.equal(env.shown.length, 0);
  return Promise.all([p, t]).then(function (r) { assert.deepEqual(r, ['ok:eth_chainId', 'ok:eth_sendTransaction']); });
});

test('flagged call waits; Reject answers 4001 like a wallet, Continue forwards it unchanged', function () {
  var w = provider();
  makeEnv({ before: function () { globalThis.ethereum = w; } });
  var rejected = ethereum.request(APPROVE_MAX);
  assert.equal(w.calls.length, 0, 'held back');
  assert.equal(env.shown.length, 1);
  assert.equal(env.shown[0].title, 'This site asks for unlimited access to your tokens');
  assert.deepEqual(env.shown[0].buttons.map(function (b) { return b.label; }), ['Reject', 'Continue to wallet']);
  assert.includes(env.shown[0].foot, 'app.example.org');
  env.SG.act('reject');
  return rejected.then(function () { throw new Error('should reject'); }, function (err) {
    assert.equal(err.code, 4001);
    assert.equal(err.message, 'User rejected the request (AdBrake warning)');
    assert.equal(w.calls.length, 0, 'never reached the wallet');
    var cont = ethereum.request(v4(PERMIT_SINGLE));
    assert.equal(env.shown.length, 2);
    env.SG.act('continue');
    return flush().then(function () { return cont; });
  }).then(function (r) {
    assert.equal(r, 'ok:eth_signTypedData_v4');
    assert.equal(w.calls.length, 1);
    assert.deepEqual(w.calls[0][1], v4(PERMIT_SINGLE), 'forwarded unchanged');
  });
});

test('what was checked is what the wallet gets: getters run once, no toJSON tricks', function () {
  var w = provider();
  makeEnv({ before: function () { globalThis.ethereum = w; } });
  var reads = 0;
  var txo = { from: ME, to: USDC };
  Object.defineProperty(txo, 'data', { enumerable: true, get: function () { reads++; return reads === 1 ? '0x' : APPROVE_MAX.params[0].data; } });
  var params = [txo];
  params.toJSON = function () { return [{ to: USDC, data: '0x' }]; };
  ethereum.request({ method: 'eth_sendTransaction', params: params });
  assert.equal(reads, 1, 'the getter ran once');
  assert.equal(w.calls.length, 1, 'benign on that read: forwarded');
  assert.equal(w.calls[0][1].params[0].data, '0x', 'and the wallet got exactly the checked value');
  var p2 = [{ from: ME, to: USDC, data: APPROVE_MAX.params[0].data }];
  p2.toJSON = function () { return [{ to: USDC, data: '0x' }]; };
  ethereum.request({ method: 'eth_sendTransaction', params: p2 });
  assert.equal(env.shown.length, 1, 'toJSON does not hide the real calldata');
});

test('several flagged calls are shown one after the other', function () {
  var w = provider();
  makeEnv({ before: function () { globalThis.ethereum = w; } });
  var a = ethereum.request(APPROVE_MAX);
  var b = ethereum.request({ method: 'eth_sign', params: [ME, '0x' + pad('1')] });
  assert.equal(env.shown.length, 1, 'second one queued');
  env.SG.act('reject');
  assert.equal(env.shown.length, 2, 'then shown');
  assert.equal(env.shown[1].title, 'This site asks for a blind signature');
  env.SG.act('continue');
  return Promise.all([a.then(null, function (e) { return e.code; }), b]).then(function (r) {
    assert.deepEqual(r, [4001, 'ok:eth_sign']);
  });
});

test('legacy sendAsync and send: flagged calls get a 4001 JSON-RPC error, others pass', function () {
  var w = provider();
  makeEnv({ before: function () { globalThis.ethereum = w; } });
  var got = [];
  ethereum.sendAsync({ id: 7, jsonrpc: '2.0', method: 'eth_sendTransaction', params: APPROVE_MAX.params }, function (err, res) { got.push([err && err.code, res]); });
  env.SG.act('reject');
  assert.equal(got.length, 1);
  assert.equal(got[0][0], 4001);
  assert.deepEqual(got[0][1], { id: 7, jsonrpc: '2.0', error: { code: 4001, message: 'User rejected the request (AdBrake warning)' } });
  ethereum.sendAsync({ id: 8, jsonrpc: '2.0', method: 'eth_accounts' }, function (err, res) { got.push([err, res.result]); });
  assert.deepEqual(got[1], [null, 'ok']);
  var s = ethereum.send('eth_sign', [ME, '0x' + pad('2')]);
  env.SG.act('reject');
  var sync = ethereum.send({ id: 9, method: 'eth_accounts' });
  assert.deepEqual(sync.result, [ME], 'synchronous form untouched');
  ethereum.send({ id: 10, method: 'eth_sendTransaction', params: APPROVE_MAX.params }, function (err, res) { got.push([err, res && res.result]); });
  env.SG.act('continue');
  assert.deepEqual(got[2], [null, 'ok'], 'send(payload, cb) continued');
  return s.then(function () { throw new Error('should reject'); }, function (err) { assert.equal(err.code, 4001); });
});

test('a provider\'s own nested calls are not warned twice', function () {
  var w = provider();
  w.sendAsync = function (payload, cb) {
    this.request({ method: payload.method, params: payload.params }).then(function (r) { cb(null, { id: payload.id, result: r }); });
  };
  makeEnv({ before: function () { globalThis.ethereum = w; } });
  var out = [];
  ethereum.sendAsync({ id: 1, method: 'eth_sendTransaction', params: APPROVE_MAX.params }, function (e, r) { out.push(r.result); });
  assert.equal(env.shown.length, 1);
  env.SG.act('continue');
  return flush().then(function () {
    assert.equal(env.shown.length, 1, 'inner request not shown again');
    assert.deepEqual(out, ['ok:eth_sendTransaction']);
  });
});

test('lazy: no window.ethereum is created; a wallet defined later (defineProperty, read-only) is wrapped', function () {
  makeEnv();
  assert.notOk('ethereum' in globalThis, 'no stub on pages without a wallet');
  var w = provider('late');
  Object.defineProperty(globalThis, 'ethereum', { value: w, writable: false, configurable: true, enumerable: true });
  env.doc.dispatchEvent(new env.Ev('DOMContentLoaded'));
  assert.equal(ethereum, w, 'the wallet\'s own object stays (wrapped in place)');
  ethereum.request(APPROVE_MAX);
  assert.equal(env.shown.length, 1, 'wrapped in place on DOMContentLoaded');
  env.SG.act('reject');
  var w2 = provider('later');
  delete globalThis.ethereum;
  makeEnv();
  globalThis.ethereum = w2;
  __advanceTimers(1000);
  w2.request(APPROVE_MAX);
  assert.equal(env.shown.length, 1, 'wrapped by the 1 s check');
  env.SG.act('reject');
  delete globalThis.ethereum;
});

test('frozen provider: replaced by a Proxy when the property allows it, left alone when not', function () {
  var w = provider('frozen');
  Object.freeze(w);
  makeEnv({ before: function () { globalThis.ethereum = w; } });
  assert.ok(ethereum !== w, 'window.ethereum is now a Proxy');
  assert.equal(ethereum.name, 'frozen', 'other properties read through');
  assert.ok('request' in ethereum && Object.keys(ethereum).indexOf('request') !== -1, 'in / keys see the provider');
  assert.equal(ethereum.on, ethereum.on, 'methods keep a stable identity');
  ethereum.on('accountsChanged', function () {});
  assert.equal(w.listeners.length, 1, 'methods run on the real provider');
  ethereum.request(APPROVE_MAX);
  assert.equal(env.shown.length, 1, 'Proxy request is checked');
  env.SG.act('reject');
  var w2 = Object.freeze(provider('locked'));
  makeEnv({ before: function () { Object.defineProperty(globalThis, 'ethereum', { value: w2, writable: false, configurable: true }); } });
  assert.ok(ethereum !== w2, 'configurable read-only property: redefined');
  delete globalThis.ethereum;
});

test('EIP-6963: announced providers are wrapped before the dapp receives them', function () {
  makeEnv();
  var w = provider('6963');
  var received = null;
  globalThis.addEventListener('eip6963:announceProvider', function (e) { received = e.detail.provider; });
  globalThis.dispatchEvent(new env.Ev('eip6963:announceProvider', { detail: Object.freeze({ info: { uuid: 'x', name: 'Wallet', rdns: 'io.example' }, provider: w }) }));
  assert.equal(received, w, 'same object');
  received.request(APPROVE_MAX);
  assert.equal(env.shown.length, 1, 'its request is checked');
  env.SG.act('continue');
  assert.equal(w.calls.length, 1);
  var multi = provider('multi');
  multi.providers = [provider('a'), provider('b')];
  makeEnv({ before: function () { globalThis.ethereum = multi; } });
  multi.providers[1].request(APPROVE_MAX);
  assert.equal(env.shown.length, 1, 'window.ethereum.providers entries too');
  env.SG.act('reject');
  delete globalThis.ethereum;
});

test('no isolated half, or a frame too small for a warning: everything goes to the wallet', function () {
  var w = provider();
  makeEnv({ guard: false, before: function () { globalThis.ethereum = w; } });
  ethereum.request(APPROVE_MAX);
  assert.equal(w.calls.length, 1, 'forwarded');
  var w2 = provider();
  makeEnv({ width: 120, before: function () { globalThis.ethereum = w2; } });
  ethereum.request(APPROVE_MAX);
  assert.equal(w2.calls.length, 1, 'tiny frame: forwarded');
  assert.equal(env.shown.length, 0);
  delete globalThis.ethereum;
});

test('the reply channel has a secret name; a page cannot pair after the scripts did', function () {
  var w = provider();
  makeEnv({ before: function () { globalThis.ethereum = w; } });
  var forged = new env.Ev('adbrake-wg-hello', { detail: '0123456789abcdef0123456789abcdef', cancelable: true });
  assert.equal(env.doc.dispatchEvent(forged), true, 'nobody answers');
  var names = Object.keys(env.doc._l).filter(function (k) { return env.doc._l[k].length && k.indexOf('adbrake-') === 0; }).sort();
  assert.equal(names.length, 2, names.join());
  assert.ok(/^adbrake-[0-9a-f]{32}$/.test(names[0]) && /^adbrake-r-[0-9a-f]{32}$/.test(names[1]), names.join());
  delete globalThis.ethereum;
});

test('(last: it pins window.ethereum) frozen provider on a locked property: left alone, nothing breaks', function () {
  var w = Object.freeze(provider('locked'));
  makeEnv({ before: function () { Object.defineProperty(globalThis, 'ethereum', { value: w, writable: false, configurable: false }); } });
  assert.equal(ethereum, w, 'not replaced');
  return ethereum.request(APPROVE_MAX).then(function (r) {
    assert.equal(r, 'ok:eth_sendTransaction', 'the wallet still answers (no warning possible here)');
    assert.equal(env.shown.length, 0);
  });
});
