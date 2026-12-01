/*
 * Surrogate for https://c.amazon-adsystem.com/aax2/apstag.js (Amazon Publisher Services TAM / UAM
 * header bidding). Served by AdBrake's ads_surrogates DNR redirect rule instead of the blocked
 * script. Our own code (MIT), written from Amazon's published publisher API; no bid, no request.
 *
 * Pages often wait for fetchBids' callback before they ask Google Publisher Tag for ads or show
 * content, so every callback runs soon after, with "no bid" for each requested slot:
 *  - init(config, callback), rpa / upa(config, callback), dpa(callback): callback runs;
 *  - fetchBids(config, callback): callback([{ slotID, amznbid: '', amzniid: '', amznp: '',
 *    amznsz: '0x0', size: '0x0' }, ...]), one entry per config.slots item;
 *  - setDisplayBids, renderImp, punt: nothing; targetingKeys(): [].
 * Commands the publisher snippet queued in apstag._Q (["i", args] init, ["f", args] fetchBids)
 * run once, in order; later _Q.push calls run too.
 */
(function () {
  'use strict';
  var w = window;
  var old = w.apstag;
  if (old && old.__adbrake === true) return; // already loaded

  function later(fn, arg) {
    if (typeof fn !== 'function') return;
    setTimeout(function () {
      try { fn(arg); } catch (e) { /* the page's callback failed: not ours to report */ }
    }, 0);
  }

  function noBids(config) {
    var slots = config && Array.isArray(config.slots) ? config.slots : [];
    return slots.map(function (s) {
      var bid = { slotID: s && typeof s.slotID === 'string' ? s.slotID : '', amzniid: '', amznbid: '', amznp: '', amznsz: '0x0', size: '0x0' };
      if (s && typeof s.slotName === 'string') bid.slotName = s.slotName;
      return bid;
    });
  }

  function noop() {}

  var api = {
    init: function (config, callback) { later(callback); },
    fetchBids: function (config, callback) { later(callback, noBids(config)); },
    setDisplayBids: noop,
    targetingKeys: function () { return []; },
    renderImp: noop,
    punt: noop,
    rpa: function (config, callback) { later(callback); },
    upa: function (config, callback) { later(callback); },
    dpa: function (callback) { later(callback); },
    _Q: []
  };
  Object.defineProperty(api, '__adbrake', { value: true });

  function runCommand(cmd) {
    if (!Array.isArray(cmd)) return;
    var args = cmd[1] && typeof cmd[1].length === 'number' ? Array.prototype.slice.call(cmd[1]) : [];
    if (cmd[0] === 'i') api.init.apply(api, args);
    else if (cmd[0] === 'f') api.fetchBids.apply(api, args);
  }
  api._Q.push = function () {
    for (var i = 0; i < arguments.length; i++) runCommand(arguments[i]);
    return 0;
  };

  var queued = old && Array.isArray(old._Q) ? old._Q.slice() : [];
  w.apstag = api;
  queued.forEach(runCommand);
})();
