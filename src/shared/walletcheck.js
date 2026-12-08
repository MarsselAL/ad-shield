/*
 * Scam shield, wallet warnings: the pure check of one wallet request. No chrome.*, no DOM, so it
 * runs in the page's ISOLATED world (src/content/scamguard.js) and the jsc tests
 * (tests/wallet.test.js). Our own code (MIT), written from the public standards: EIP-1193
 * (provider requests), EIP-712 (typed data), EIP-2612 and DAI permits, Uniswap Permit2, ERC-20 /
 * ERC-721 / ERC-1155 approvals, EIP-5792 wallet_sendCalls. The idea of local pattern checks
 * before the wallet opens is the one Rabby (MIT) and Wallet Guard (Apache-2.0) use; no code is
 * copied from them.
 *
 * check(method, params, nowSec) -> null (nothing risky found) or
 *   { kind, title, lines: [plain-words facts] }
 * Flagged:
 *   eth_sign                                   always: a blind signature of a raw hash
 *   eth_signTypedData, _v3, _v4 (and _v1)      EIP-2612 Permit, DAI Permit, Permit2 (PermitSingle,
 *                                              PermitBatch, PermitTransferFrom,
 *                                              PermitBatchTransferFrom, Permit(Batch)Witness-
 *                                              TransferFrom), any other primary type named
 *                                              *Permit*, and any typed data that names a spender /
 *                                              operator with an unlimited amount
 *   eth_sendTransaction, eth_signTransaction,  approve (0x095ea7b3), increaseAllowance
 *   wallet_sendCalls                           (0x39509351) or increaseApproval (0xd73dd623) of an
 *                                              unlimited amount; setApprovalForAll (0xa22cb465)
 *                                              to true; Permit2 approve (0x87517c45)
 * Details added to the lines: unlimited amounts (>= 2^255, or exactly the largest uint96, uint128,
 * uint160 or uint192), permissions that never end (DAI expiry 0, Permit2 expiration at the uint48
 * maximum) or last more than a year.
 * Not flagged: account and chain requests, personal_sign (SIWE log-ins), plain ETH transfers,
 * approvals of an exact amount, swap calldata, other typed data (orders, mail, votes).
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__ = root.__TAS__ || {};

  var PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
  var ONE = BigInt(1);
  var HALF = ONE << BigInt(255);
  var MAXES = [96, 128, 160, 192].map(function (b) { return (ONE << BigInt(b)) - ONE; });
  var MAX48 = (ONE << BigInt(48)) - ONE;
  var YEAR = 365 * 24 * 3600;
  var SEL = {
    approve: '0x095ea7b3',
    increaseAllowance: '0x39509351',
    increaseApproval: '0xd73dd623',
    setApprovalForAll: '0xa22cb465',
    permit2Approve: '0x87517c45'
  };
  var TYPED = { eth_signTypedData: 1, eth_signTypedData_v1: 1, eth_signTypedData_v3: 1, eth_signTypedData_v4: 1 };
  var TX = { eth_sendTransaction: 1, eth_signTransaction: 1 };
  var PERMIT2_TYPES = {
    PermitSingle: 1, PermitBatch: 1, PermitTransferFrom: 1, PermitBatchTransferFrom: 1,
    PermitWitnessTransferFrom: 1, PermitBatchWitnessTransferFrom: 1
  };
  var LEAD = 'Scammers use this to empty wallets. Continue only if you trust this site and meant to do this.';

  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }

  /** A uint from a JSON value (decimal or 0x hex string, safe integer number) or null. */
  function big(v) {
    try {
      if (typeof v === 'number') return isFinite(v) && Math.floor(v) === v && v >= 0 ? BigInt(v) : null;
      if (typeof v === 'bigint') return v >= 0 ? v : null;
      if (typeof v !== 'string') return null;
      var s = v.trim();
      if (/^[0-9]{1,90}$/.test(s)) return BigInt(s);
      if (/^0x[0-9a-fA-F]{1,80}$/.test(s)) return BigInt(s);
    } catch (e) { /* not a number */ }
    return null;
  }

  function unlimited(v) {
    var b = big(v);
    if (b === null) return false;
    if (b >= HALF) return true;
    for (var i = 0; i < MAXES.length; i++) if (b === MAXES[i]) return true;
    return false;
  }

  function addr(a) {
    if (typeof a !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(a)) return 'an unknown address';
    var s = a.toLowerCase();
    if (s === PERMIT2) return 'Permit2 (' + s.slice(0, 6) + '…' + s.slice(-4) + ')';
    return s.slice(0, 6) + '…' + s.slice(-4);
  }

  function amountText(v) {
    if (unlimited(v)) return 'an unlimited amount';
    var b = big(v);
    return b === null ? 'an amount' : 'up to ' + b.toString() + ' (in the token\'s smallest units)';
  }

  /** Words about when a permission or signature ends; '' when it ends soon. kind: 'dai' | 'permit2' | 'deadline'. */
  function endText(v, nowSec, kind) {
    var b = big(v);
    if (b === null) return '';
    if (b === BigInt(0)) return kind === 'dai' ? 'It never expires.' : '';
    if (b >= MAX48) return 'It never expires.';
    var n = Number(b);
    if (n > nowSec + YEAR) return 'It stays valid until ' + new Date(n * 1000).toISOString().slice(0, 10) + ' (more than a year).';
    return '';
  }

  function push(lines, s) { if (s) lines.push(s); }

  // ------------------------------------------------------------------ typed data
  function typedData(params) {
    var list = Array.isArray(params) ? params : [params];
    for (var i = 0; i < list.length; i++) {
      var x = list[i];
      if (typeof x === 'string' && x.charAt(0) === '{') {
        try { x = JSON.parse(x); } catch (e) { continue; }
      }
      if (isObj(x) && (isObj(x.types) || typeof x.primaryType === 'string') && isObj(x.message)) return x;
    }
    return null;
  }

  var SPENDER_KEYS = { spender: 1, operator: 1, to: 0, delegate: 1, guy: 1 };
  var AMOUNT_KEYS = { value: 1, amount: 1, allowance: 1, wad: 1 };

  /** Depth-limited search for a spender-like address and an unlimited amount anywhere in a message. */
  function scan(o, depth, found) {
    if (depth > 5 || o === null || typeof o !== 'object') return found;
    var keys = Object.keys(o);
    for (var i = 0; i < keys.length && i < 200; i++) {
      var k = keys[i], v = o[k];
      if (SPENDER_KEYS[k] === 1 && typeof v === 'string' && !found.spender) found.spender = v;
      if (AMOUNT_KEYS[k] === 1 && unlimited(v)) found.unlimited = true;
      if (v && typeof v === 'object') scan(v, depth + 1, found);
    }
    return found;
  }

  function checkTyped(params, nowSec) {
    var td = typedData(params);
    if (!td) return null;
    var pt = typeof td.primaryType === 'string' ? td.primaryType : '';
    var dom = isObj(td.domain) ? td.domain : {};
    var msg = td.message;
    var vc = typeof dom.verifyingContract === 'string' ? dom.verifyingContract.toLowerCase() : '';
    var lines = [];
    var title = 'This site asks you to sign a token permit';

    if (PERMIT2_TYPES[pt] === 1 && (dom.name === 'Permit2' || vc === PERMIT2)) {
      var det = msg.details !== undefined ? msg.details : msg.permitted;
      var dets = Array.isArray(det) ? det : (isObj(det) ? [det] : []);
      lines.push('A Permit2 signature: it lets ' + addr(msg.spender) + ' take tokens from your wallet without asking again.');
      dets.slice(0, 5).forEach(function (d) {
        if (!isObj(d)) return;
        lines.push('Token ' + addr(d.token) + ': ' + amountText(d.amount) + '.');
        push(lines, endText(d.expiration, nowSec, 'permit2'));
      });
      if (dets.length > 5) lines.push('And ' + (dets.length - 5) + ' more tokens.');
      return { kind: 'permit2', title: title, lines: lines };
    }
    if (pt === 'Permit' && isObj(msg) && msg.allowed !== undefined && msg.holder !== undefined) {
      var on = msg.allowed === true || msg.allowed === 'true' || msg.allowed === 1;
      lines.push('A DAI-style permit for the token ' + addr(dom.verifyingContract) + (dom.name ? ' (' + String(dom.name).slice(0, 40) + ')' : '') + '.');
      lines.push(on ? 'It lets ' + addr(msg.spender) + ' spend an unlimited amount of it, without another approval.'
        : 'It removes the permission of ' + addr(msg.spender) + '.');
      push(lines, endText(msg.expiry, nowSec, 'dai'));
      return { kind: 'permit', title: title, lines: lines };
    }
    if (pt === 'Permit' && isObj(msg) && msg.spender !== undefined) {
      lines.push('A permit for the token ' + addr(dom.verifyingContract) + (dom.name ? ' (' + String(dom.name).slice(0, 40) + ')' : '') + '.');
      lines.push('It lets ' + addr(msg.spender) + ' spend ' + amountText(msg.value) + ' of it, without another approval.');
      push(lines, endText(msg.deadline, nowSec, 'deadline'));
      return { kind: 'permit', title: title, lines: lines };
    }
    if (/permit/i.test(pt)) {
      var f = scan(msg, 0, {});
      lines.push('A "' + pt.slice(0, 40) + '" signature: permits like this let another address move your tokens.');
      if (f.spender) lines.push('Spender: ' + addr(f.spender) + (f.unlimited ? ', unlimited amount.' : '.'));
      return { kind: 'permit', title: title, lines: lines };
    }
    var g = scan(msg, 0, {});
    if (g.spender && g.unlimited) {
      lines.push('This signature names ' + addr(g.spender) + ' with an unlimited token amount.');
      return { kind: 'unlimited', title: 'This site asks you to sign unlimited access to your tokens', lines: lines };
    }
    return null;
  }

  // ------------------------------------------------------------------ transactions
  function word(data, i) {
    var w = data.slice(10 + 64 * i, 10 + 64 * (i + 1));
    return w.length === 64 ? w : null;
  }
  function wordAddr(data, i) {
    var w = word(data, i);
    return w ? '0x' + w.slice(24) : null;
  }
  function wordNum(data, i) {
    var w = word(data, i);
    return w ? '0x' + w : null;
  }

  function checkCall(to, data, nowSec) {
    if (typeof data !== 'string' || !/^0x[0-9a-fA-F]{8}/.test(data)) return null;
    data = data.toLowerCase();
    var sel = data.slice(0, 10);
    var lines = [];
    if (sel === SEL.approve || sel === SEL.increaseAllowance || sel === SEL.increaseApproval) {
      var amt = wordNum(data, 1);
      if (!unlimited(amt)) return null;
      lines.push('It gives ' + addr(wordAddr(data, 0)) + ' permission to spend all of your tokens of ' + addr(to) + ', with no limit, now and later.');
      return { kind: 'approve', title: 'This site asks for unlimited access to your tokens', lines: lines };
    }
    if (sel === SEL.setApprovalForAll) {
      var flag = big(wordNum(data, 1));
      if (flag === null || flag === BigInt(0)) return null;
      lines.push('It gives ' + addr(wordAddr(data, 0)) + ' control of every NFT you own in the collection ' + addr(to) + '.');
      return { kind: 'approveAll', title: 'This site asks for control of all your NFTs in a collection', lines: lines };
    }
    if (sel === SEL.permit2Approve) {
      lines.push('A Permit2 approval: it lets ' + addr(wordAddr(data, 1)) + ' take ' + amountText(wordNum(data, 2)) +
        ' of the token ' + addr(wordAddr(data, 0)) + ' from your wallet.');
      var exp = wordNum(data, 3);
      if (exp) push(lines, endText(exp, nowSec, 'permit2'));
      return { kind: 'permit2', title: 'This site asks for access to your tokens through Permit2', lines: lines };
    }
    return null;
  }

  function checkTx(tx, nowSec) {
    if (!isObj(tx)) return null;
    return checkCall(tx.to, typeof tx.data === 'string' ? tx.data : tx.input, nowSec);
  }

  // ------------------------------------------------------------------ entry
  function check(method, params, nowSec) {
    try {
      if (typeof method !== 'string') return null;
      var now = typeof nowSec === 'number' ? nowSec : Date.now() / 1000;
      var r = null;
      if (method === 'eth_sign') {
        r = { kind: 'eth_sign', title: 'This site asks for a blind signature',
          lines: ['eth_sign signs a raw hash your wallet cannot show you. It can authorize anything, such as moving everything you own.'] };
      } else if (TYPED[method] === 1) {
        r = checkTyped(params, now);
      } else if (TX[method] === 1) {
        r = checkTx(Array.isArray(params) ? params[0] : params, now);
      } else if (method === 'wallet_sendCalls') {
        var p = Array.isArray(params) ? params[0] : params;
        var calls = isObj(p) && Array.isArray(p.calls) ? p.calls : [];
        for (var i = 0; i < calls.length && i < 50 && !r; i++) r = checkTx(calls[i], now);
      }
      if (r) r.lead = LEAD;
      return r;
    } catch (e) {
      return null;
    }
  }

  ns.walletCheck = {
    PERMIT2: PERMIT2,
    SEL: SEL,
    check: check,
    unlimited: unlimited
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
