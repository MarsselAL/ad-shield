/*
 * Scam shield, ClickFix / fake-CAPTCHA guard: the pure decisions. No chrome.* use and no DOM
 * beyond reading the fake-or-real element objects passed in, so it runs in the page's ISOLATED
 * world (src/content/scamguard.js) and the jsc tests (tests/clickfix.test.js).
 *
 * The attack: a page shows a fake "verify you are human" check, writes a command to the
 * clipboard (PowerShell, mshta, cmd /c, curl | bash ...) when the visitor clicks its checkbox,
 * and asks them to press Win+R (or open Terminal), Ctrl+V and Enter. Variants are called
 * ClickFix, FileFix, CrashFix, TerminalFix.
 *
 * src/content/clickfix-main.js (MAIN world) reports every text the page writes to the clipboard;
 * scamguard.js asks here whether to warn:
 *   commandKind(text)  the kind of dangerous command in the text, or null. Plain install lines
 *                      (npm/pip/brew install, git clone) are not commands in this sense.
 *   hasLure(text)      the page's visible text reads like a fake verification ("verify you are
 *                      human", "I'm not a robot", "verification ID", "press Win+R" ...).
 *   isCopyControl(el)  the element the visitor clicked looks like a copy button: its own or a
 *                      close ancestor's tag, id, class, aria-label, title, data-* attributes or
 *                      short text mention copy / clipboard, or a <pre>/<code> block is next to it.
 *   decide(o)          warn when a command was written and either the page shows lure text, or
 *                      the write did not follow, within CLICK_MS, a trusted click on a copy
 *                      control (o.copyClick) or the visitor's own copy of that text (o.userCopied:
 *                      Ctrl+C of a selection that contains it).
 * So a docs page whose "Copy" button copies `/bin/bash -c "$(curl -fsSL ...)"` (Homebrew), a
 * GitHub code-block copy button or `npm install` never warns, while a page that writes a
 * command when its "I'm not a robot" box is clicked does, and so does any command write on a
 * page that tells the visitor to press Win+R.
 */
(function (root) {
  'use strict';
  var ns = root.__TAS__ = root.__TAS__ || {};

  var CLICK_MS = 1500;
  var MAX_TEXT = 20000;
  var MAX_PAGE_TEXT = 200000;

  // Each entry: [kind, test(lowercase text, the same without ^ ` " ' obfuscation)].
  var PS_RISK = /(^|[\s;|(])-(e|ec|en|enc|enco|encod|encode|encodedcommand)\s+[a-z0-9+\/=]{8,}|\b(iex|invoke-expression|iwr|invoke-webrequest|irm|invoke-restmethod|downloadstring|downloadfile|downloaddata|net\.webclient|start-bitstransfer|frombase64string|start-process|bypass|hidden|-noni|-nop|-noprofile|-noninteractive)\b|https?:\/\/|\\\\[a-z0-9.-]+@?[0-9]*\\/;
  var RULES = [
    ['PowerShell', function (s) { return /\b(powershell|pwsh)(\.exe)?\b/.test(s) && PS_RISK.test(s); }],
    ['PowerShell', function (s) {
      return /\b(iex|invoke-expression)\b/.test(s) &&
        /\b(irm|iwr|invoke-restmethod|invoke-webrequest|downloadstring|net\.webclient|frombase64string)\b/.test(s);
    }],
    ['mshta', function (s) { return /\bmshta(\.exe)?\b/.test(s); }],
    ['cmd', function (s) {
      return /\b(cmd(\.exe)?|%comspec%)\s+\/[a-z]*[ck]\b/.test(s) || /\bconhost(\.exe)?\s+--headless\b/.test(s) ||
        /\bforfiles(\.exe)?\b[^\n]*\/c\b/.test(s) || /\bfinger(\.exe)?\s+\S+@\S+[^\n]*\|\s*cmd\b/.test(s);
    }],
    ['shell', function (s) {
      return /\b(curl|wget)\b[^\n|;&]*\|\s*(sudo\s+)?(\/(usr\/)?bin\/)?(env\s+)?(ba|z|da|k|fi)?sh\b/.test(s) ||
        /\b(ba|z|da)?sh\s+-c\s+["']?\$\(\s*(curl|wget)\b/.test(s) ||
        /\b(ba|z|da)?sh\s+<\(\s*(curl|wget)\b/.test(s) ||
        /\b(curl|wget)\b[^\n|;&]*\|\s*(sudo\s+)?(python3?|perl|ruby|osascript)\b/.test(s) ||
        /\bbase64\s+(-d|-D|--decode)\b[^\n]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/.test(s) ||
        /\b(curl|wget)\b[^\n]*(&&|;)\s*(sudo\s+)?chmod\s+\+?[0-7x]+/.test(s);
    }],
    ['osascript', function (s) { return /\bosascript\b/.test(s); }],
    ['certutil', function (s) { return /\bcertutil(\.exe)?\b[^\n]*-(urlcache|decode|decodehex)\b/.test(s); }],
    ['msiexec', function (s) { return /\bmsiexec(\.exe)?\b[^\n]*\/(i|package|q[a-z]*)\s*["']?(https?:|\\\\)/.test(s); }],
    ['rundll32', function (s) { return /\brundll32(\.exe)?\b/.test(s); }],
    ['regsvr32', function (s) { return /\bregsvr32(\.exe)?\b[^\n]*(\/i:|https?:|scrobj)/.test(s); }],
    ['bitsadmin', function (s) { return /\bbitsadmin(\.exe)?\b/.test(s); }],
    ['script host', function (s) { return /\b(wscript|cscript)(\.exe)?\s+\S/.test(s); }],
    ['python', function (s) { return /\bpython[23w]?(\.exe)?\s+-c\b[^\n]*(urllib|requests|exec\s*\(|base64|socket)/.test(s); }]
  ];
  var BLOB = /[A-Za-z0-9+\/]{120,}={0,2}/;
  var BLOB_EXEC = /\biex\b|(^|\s)-e(nc[a-z]*)?\s|frombase64|base64\s+(-d|-D|--decode)|\batob\s*\(|\beval\b|\|\s*(ba|z)?sh\b/i;

  function clean(text) {
    var t = typeof text === 'string' ? text : '';
    if (t.length > MAX_TEXT) t = t.slice(0, MAX_TEXT);
    return t;
  }

  /** The kind of dangerous command in a text written to the clipboard ('PowerShell', 'shell' ...), or null. */
  function commandKind(text) {
    var raw = clean(text);
    if (raw.length < 6) return null;
    var low = raw.toLowerCase().replace(/[  -​　]/g, ' ');
    var plain = low.replace(/[\^`"']/g, '');
    for (var i = 0; i < RULES.length; i++) {
      if (RULES[i][1](low) || RULES[i][1](plain)) return RULES[i][0];
    }
    if (BLOB.test(raw) && BLOB_EXEC.test(raw)) return 'encoded';
    return null;
  }

  var LURES = [
    /\bverify (that )?you('re| are)( a)? human\b/,
    /\bverifying you('re| are)( a)? human\b/,
    /\bi('m| am) not a (ro)?bot\b/,
    /\bare you (a )?(human|robot)\b/,
    /\bhuman verification\b/,
    /\bverification (id|steps?)\b/,
    /\bcomplete (these|the following|the) (verification )?steps\b/,
    /\b(win|windows)( logo)?( key| button)?\s*(\+|and)\s*["']?r\b/,
    /(⊞|❖)\s*(\+|and)?\s*["']?r\b/,
    /\bpress\s+["']?(win|windows)( logo)?( key| button)?\s*(\+|and)\s*["']?x\b/
  ];

  function normText(text) {
    var t = typeof text === 'string' ? text : '';
    if (t.length > MAX_PAGE_TEXT) t = t.slice(0, MAX_PAGE_TEXT);
    return t.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/\s+/g, ' ');
  }

  /** The page text reads like a fake verification (see LURES; Ctrl+V only next to verify/robot/captcha words). */
  function hasLure(pageText) {
    var t = normText(pageText);
    if (!t) return false;
    for (var i = 0; i < LURES.length; i++) if (LURES[i].test(t)) return true;
    var verifyish = /\b(verif[a-z]*|captcha|recaptcha|robot|human)\b/.test(t);
    if (verifyish && /\b(ctrl|control|cmd|command|⌘)\s*\+\s*["']?v\b/.test(t)) return true;
    if (verifyish && /\bcloudflare\b/.test(t) && /\bray id\b/.test(t)) return true;
    return false;
  }

  var COPY_WORD = /copy|clipboard|kopier|copier|copiar|copia|kopiuj|kopya|kopi[eë]r|копир|复制|複製|コピー|복사/i;
  var CODE_TAGS = { PRE: 1, CODE: 1, KBD: 1, SAMP: 1 };
  var MAX_UP = 4;

  function attr(el, name) {
    try { var v = el.getAttribute ? el.getAttribute(name) : null; return typeof v === 'string' ? v : ''; } catch (e) { return ''; }
  }

  function classText(el) {
    var c = el.className;
    if (c && typeof c === 'object' && typeof c.baseVal === 'string') c = c.baseVal;   // SVG
    return typeof c === 'string' ? c : '';
  }

  function mentionsCopy(el) {
    if (COPY_WORD.test(String(el.tagName || ''))) return true;
    if (COPY_WORD.test(String(el.id || '')) || COPY_WORD.test(classText(el))) return true;
    if (COPY_WORD.test(attr(el, 'aria-label')) || COPY_WORD.test(attr(el, 'title'))) return true;
    var attrs = el.attributes;
    if (attrs && typeof attrs.length === 'number') {
      for (var i = 0; i < attrs.length && i < 40; i++) {
        var a = attrs[i];
        if (!a || typeof a.name !== 'string' || a.name.indexOf('data-') !== 0) continue;
        if (COPY_WORD.test(a.name) || COPY_WORD.test(String(a.value || '').slice(0, 200))) return true;
      }
    }
    var txt = String(el.textContent || '').trim();
    return txt.length > 0 && txt.length <= 40 && COPY_WORD.test(txt);
  }

  function hasCode(el) {
    try {
      if (typeof el.querySelector === 'function' && el.querySelector('pre, code')) return true;
    } catch (e) { /* not an element */ }
    return false;
  }

  /**
   * The clicked element (or one of its 4 nearest ancestors) looks like a copy button, or sits in
   * or next to a code block (<pre>/<code> inside it, inside one of its 2 nearest ancestors, or
   * around it).
   */
  function isCopyControl(el) {
    var node = el;
    for (var up = 0; node && up <= MAX_UP; up++) {
      if (node.nodeType !== 1) { node = node.parentNode; continue; }
      var tag = String(node.tagName || '').toUpperCase();
      if (tag === 'BODY' || tag === 'HTML') break;
      if (CODE_TAGS[tag] === 1) return true;
      if (mentionsCopy(node)) return true;
      if (up <= 2 && hasCode(node)) return true;
      node = node.parentNode;
    }
    return false;
  }

  /**
   * o: { kind: commandKind(...), lure: hasLure(...), copyClick: bool, userCopied: bool } ->
   * true when the visitor is to be warned.
   */
  function decide(o) {
    if (!o || !o.kind) return false;
    if (o.lure) return true;
    return !(o.copyClick || o.userCopied);
  }

  /** Whitespace-collapsed text, for comparing what the visitor selected with what was written. */
  function squash(text) {
    return (typeof text === 'string' ? text : '').replace(/\s+/g, ' ').trim();
  }

  /** The visitor's own selection (Ctrl+C) contains the written text. */
  function sameAsSelection(written, selection) {
    var w = squash(written), s = squash(selection);
    return w.length > 0 && s.length > 0 && s.indexOf(w) !== -1;
  }

  ns.clickFix = {
    CLICK_MS: CLICK_MS,
    commandKind: commandKind,
    hasLure: hasLure,
    isCopyControl: isCopyControl,
    decide: decide,
    sameAsSelection: sameAsSelection
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
