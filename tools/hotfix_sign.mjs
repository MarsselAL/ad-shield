#!/usr/bin/env node
/*
 * Signing tool for the hotfix channel (docs/HOTFIX.md). Node 20+, no npm packages: node's
 * WebCrypto (Ed25519) and the extension's own validation module (src/shared/hotfix.js, run in a
 * node:vm sandbox together with src/config.js), so a file this tool signs passes the same checks.
 *
 *   node tools/hotfix_sign.mjs keygen [--out keys/hotfix-ed25519.pem]
 *       New Ed25519 key pair. Writes the private key (PKCS#8 PEM, mode 0600; refuses to overwrite)
 *       and prints the key id and the base64 raw public key for src/config.js hotfix.publicKeys.
 *       The private key is never printed.
 *   node tools/hotfix_sign.mjs sign <payload.json> <out.json> [--key <pem>]
 *       Checks the payload (hotfix or revoke) like the extension does, then writes
 *       { payload, sig, kid } with the payload as one compact JSON string.
 *   node tools/hotfix_sign.mjs revoke <out.json> --seq N [--below S] [--kill | --unkill]
 *                                     [--revoke-kid K]... [--days D] [--key <pem>]
 *       Builds, checks and signs a revoke file (default expiry: 30 days).
 *   node tools/hotfix_sign.mjs verify <file.json> [--pub <base64>]
 *       Verifies the signature with crypto.subtle exactly as the extension does (key from
 *       src/config.js by kid unless --pub is given) and checks the payload. Exit 1 when invalid.
 *
 * Key path: --key / --out, else $ADBRAKE_HOTFIX_KEY, else <repo>/keys/hotfix-ed25519.pem
 * (keys/ and *.pem are in .gitignore). Keep a copy of the key somewhere safe and offline.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const subtle = crypto.webcrypto.subtle;

function die(msg) {
  process.stderr.write('hotfix_sign: ' + msg + '\n');
  process.exit(1);
}

function loadModule() {
  const sandbox = vm.createContext({});
  for (const f of ['src/config.js', 'src/shared/hotfix.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
  }
  const ns = vm.runInContext('__TAS__', sandbox);
  return { H: ns.hotfix, config: ns.config, sandbox };
}

function manifestVersion() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')).version;
}

function scriptletTable(sandbox) {
  // Parsed inside the sandbox so every object comes from the module's own realm.
  return vm.runInContext('JSON.parse(' + JSON.stringify(fs.readFileSync(path.join(ROOT, 'rules/scriptlets.json'), 'utf8')) + ')', sandbox);
}

function args(argv) {
  const pos = [], opt = { revokeKid: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--kill') opt.kill = true;
    else if (a === '--unkill') opt.unkill = true;
    else if (a === '--revoke-kid') opt.revokeKid.push(argv[++i]);
    else if (a.startsWith('--')) opt[a.slice(2)] = argv[++i];
    else pos.push(a);
  }
  return { pos, opt };
}

function keyPath(opt, name) {
  return path.resolve(opt[name] || process.env.ADBRAKE_HOTFIX_KEY || path.join(ROOT, 'keys', 'hotfix-ed25519.pem'));
}

function b64(buf) { return Buffer.from(buf).toString('base64'); }

/** Key id: "ed1-" + the first 12 hex digits of SHA-256 over the raw public key. */
function kidOf(rawPub) {
  return 'ed1-' + crypto.createHash('sha256').update(Buffer.from(rawPub)).digest('hex').slice(0, 12);
}

async function keygen(opt) {
  const out = keyPath(opt, 'out');
  if (fs.existsSync(out)) die('refusing to overwrite ' + out);
  const pair = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const pkcs8 = Buffer.from(await subtle.exportKey('pkcs8', pair.privateKey));
  const raw = Buffer.from(await subtle.exportKey('raw', pair.publicKey));
  const pem = '-----BEGIN PRIVATE KEY-----\n' + pkcs8.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END PRIVATE KEY-----\n';
  fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
  fs.writeFileSync(out, pem, { mode: 0o600, flag: 'wx' });
  const kid = kidOf(raw);
  process.stdout.write('private key written to ' + out + ' (never commit it; keep an offline copy)\n');
  process.stdout.write('kid: ' + kid + '\n');
  process.stdout.write('public key (base64, raw 32 bytes): ' + raw.toString('base64') + '\n');
  process.stdout.write("src/config.js hotfix.publicKeys entry:  '" + kid + "': '" + raw.toString('base64') + "'\n");
}

async function loadPrivate(opt) {
  const p = keyPath(opt, 'key');
  if (!fs.existsSync(p)) die('no private key at ' + p + ' (run keygen, or pass --key)');
  const keyObj = crypto.createPrivateKey(fs.readFileSync(p, 'utf8'));
  if (keyObj.asymmetricKeyType !== 'ed25519') die('not an Ed25519 key: ' + p);
  const der = keyObj.export({ format: 'der', type: 'pkcs8' });
  const priv = await subtle.importKey('pkcs8', der, { name: 'Ed25519' }, false, ['sign']);
  const spki = crypto.createPublicKey(keyObj).export({ format: 'der', type: 'spki' });
  const raw = spki.subarray(spki.length - 32);
  return { priv, raw, kid: kidOf(raw) };
}

/** Checks a payload string with the extension's own rules. Returns a one-line summary. */
function checkPayload(mod, payloadStr) {
  const { H, config, sandbox } = mod;
  const pp = H.parsePayload(payloadStr);
  if (pp.error) die(pp.error);
  const ctx = { now: Date.now(), version: manifestVersion(), config, scriptlets: scriptletTable(sandbox) };
  if (pp.value.channel === H.REVOKE_CHANNEL) {
    if (H.utf8Length(payloadStr) > H.MAX_REVOKE_BYTES) die('revoke payload larger than ' + H.MAX_REVOKE_BYTES + ' bytes');
    const r = H.validateRevoke(pp.value, ctx);
    if (r.error) die('revoke payload rejected: ' + r.error);
    return 'revoke seq ' + r.value.seq;
  }
  const r = H.validateHotfix(pp.value, ctx);
  if (r.error) die('hotfix payload rejected: ' + r.error);
  const parts = Object.keys(r.value.patches).map((k) => k + '(' + (Array.isArray(r.value.patches[k]) ? r.value.patches[k].length : Object.keys(r.value.patches[k]).length) + ')');
  return 'hotfix seq ' + r.value.seq + ', expires ' + r.value.expires + ', patches: ' + (parts.join(' ') || 'none');
}

async function signPayload(mod, obj, outFile, opt) {
  const payloadStr = JSON.stringify(obj);
  if (Buffer.byteLength(payloadStr, 'utf8') > mod.H.MAX_PAYLOAD_BYTES) die('payload larger than ' + mod.H.MAX_PAYLOAD_BYTES + ' bytes');
  const summary = checkPayload(mod, payloadStr);
  const k = await loadPrivate(opt);
  const keys = (mod.config.hotfix && mod.config.hotfix.publicKeys) || {};
  if (keys[k.kid] !== k.raw.toString('base64')) {
    process.stderr.write('warning: key ' + k.kid + ' is not in src/config.js hotfix.publicKeys; the extension will reject this file\n');
  }
  const sig = await subtle.sign({ name: 'Ed25519' }, k.priv, Buffer.from(payloadStr, 'utf8'));
  const env = { payload: payloadStr, sig: b64(sig), kid: k.kid };
  const envCheck = mod.H.parseEnvelope(JSON.stringify(env));
  if (envCheck.error) die('envelope rejected: ' + envCheck.error);
  fs.writeFileSync(outFile, JSON.stringify(env) + '\n');
  process.stdout.write('signed ' + summary + ' with ' + k.kid + ' -> ' + outFile + '\n');
}

async function sign(mod, pos, opt) {
  if (pos.length !== 2) die('usage: sign <payload.json> <out.json> [--key <pem>]');
  let obj;
  try { obj = JSON.parse(fs.readFileSync(pos[0], 'utf8')); } catch (e) { die('cannot read ' + pos[0] + ': ' + e.message); }
  await signPayload(mod, obj, pos[1], opt);
}

async function revoke(mod, pos, opt) {
  if (pos.length !== 1 || !opt.seq) die('usage: revoke <out.json> --seq N [--below S] [--kill | --unkill] [--revoke-kid K] [--days D]');
  const now = Date.now(), days = Number(opt.days || 30);
  const obj = {
    format: 1, channel: mod.H.REVOKE_CHANNEL, seq: Number(opt.seq),
    issued: new Date(now - 60000).toISOString(), expires: new Date(now + days * 86400000).toISOString()
  };
  if (opt.below) obj.revokeAllBelow = Number(opt.below);
  if (opt.kill && opt.unkill) die('--kill and --unkill together');
  if (opt.kill) obj.killSwitch = true;
  if (opt.unkill) obj.killSwitch = false;
  if (opt.revokeKid.length) obj.revokeKids = opt.revokeKid;
  await signPayload(mod, obj, pos[0], opt);
}

async function verify(mod, pos, opt) {
  if (pos.length !== 1) die('usage: verify <file.json> [--pub <base64>]');
  const { H, config } = mod;
  const pe = H.parseEnvelope(fs.readFileSync(pos[0], 'utf8'));
  if (pe.error) die('envelope rejected: ' + pe.error);
  const env = pe.envelope;
  const pubB64 = opt.pub || (config.hotfix && config.hotfix.publicKeys && config.hotfix.publicKeys[env.kid]);
  if (!pubB64) die('unknown key id ' + env.kid);
  // Same calls as src/background/hotfix.js.
  const key = await subtle.importKey('raw', H.base64Decode(pubB64), { name: 'Ed25519' }, false, ['verify']);
  const ok = await subtle.verify({ name: 'Ed25519' }, key, H.base64Decode(env.sig), H.utf8Bytes(env.payload));
  if (!ok) die('BAD SIGNATURE');
  process.stdout.write('signature OK (' + env.kid + '); ' + checkPayload(mod, env.payload) + '\n');
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, opt } = args(rest);
  const mod = loadModule();
  if (cmd === 'keygen') return keygen(opt);
  if (cmd === 'sign') return sign(mod, pos, opt);
  if (cmd === 'revoke') return revoke(mod, pos, opt);
  if (cmd === 'verify') return verify(mod, pos, opt);
  die('commands: keygen, sign, revoke, verify (see the header of tools/hotfix_sign.mjs)');
}

main().catch((e) => die(e && e.message ? e.message : String(e)));
