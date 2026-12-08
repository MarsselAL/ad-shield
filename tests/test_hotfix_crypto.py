#!/usr/bin/env python3
"""Real Ed25519 round trip of the hotfix channel (docs/HOTFIX.md), with node:
tools/hotfix_sign.mjs makes a key pair in a temporary folder and signs a sample payload; the
signature is then checked by the extension's own verify function (webCryptoVerify in
src/background/hotfix.js, loaded in a node:vm sandbox with WebCrypto, as Chrome runs it). A
tampered payload, a tampered signature and the wrong key must fail. Also: the packaged public key
in src/config.js is a 32-byte key whose kid matches, the packaged URLs are this repo's GitHub Pages,
the published docs/hotfix/*.json carry valid signatures by a packaged key, and the private key
folder is git-ignored.

Skipped (still "RESULT OK") when node is not installed. jsc has no WebCrypto, so
tests/hotfix.test.js uses a fake verifier; this is the test of the real one.

Run with:  python3 -I tests/test_hotfix_crypto.py
"""
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
TOOL = os.path.join(ROOT, "tools", "hotfix_sign.mjs")
NODE = shutil.which("node")

# Loads src/background/hotfix.js with just enough chrome.* to start, then calls its verifier.
VERIFY_JS = r"""
const fs = require('fs'), path = require('path'), vm = require('vm');
const [root, pub, payloadFile, sig] = process.argv.slice(2);
const noop = { addListener() {} };
const sandbox = {
  crypto: globalThis.crypto, TextEncoder, console, setTimeout, clearTimeout, fetch: () => Promise.reject(new Error('offline')),
  chrome: {
    runtime: { id: 'x', getURL: (p) => 'chrome-extension://x/' + p, getManifest: () => ({ version: '2.0.6' }), onInstalled: noop, onStartup: noop, onMessage: noop },
    storage: { local: { get: () => Promise.resolve({}), set: () => Promise.resolve(), remove: () => Promise.resolve() }, onChanged: noop },
    alarms: { onAlarm: noop, get: () => Promise.resolve(null), create() {}, clear: () => Promise.resolve(false) }
  }
};
sandbox.self = sandbox;
vm.createContext(sandbox);
for (const f of ['src/config.js', 'src/shared/settings.js', 'src/shared/logger.js', 'src/shared/blocking.js', 'src/shared/hotfix.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), sandbox, { filename: f });
}
vm.runInContext('__TAS__.general = { enqueue: (fn) => Promise.resolve().then(fn) }; __TAS__.updater = { download: () => Promise.reject(new Error("offline")) };', sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'src/background/hotfix.js'), 'utf8'), sandbox, { filename: 'hotfix.js' });
const payload = fs.readFileSync(payloadFile, 'utf8');
sandbox.__TAS__.hotfixChannel.webCryptoVerify(pub, payload, sig)
  .then((ok) => { process.stdout.write(ok ? 'VALID\n' : 'INVALID\n'); }, (e) => { process.stdout.write('ERROR ' + e.message + '\n'); });
"""


def run(args, **kw):
    return subprocess.run(args, cwd=ROOT, capture_output=True, text=True, timeout=60, **kw)


@unittest.skipUnless(NODE, "node not installed")
class HotfixCrypto(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="adbrake-hotfix-")
        cls.key = os.path.join(cls.tmp, "k", "test.pem")
        r = run([NODE, TOOL, "keygen", "--out", cls.key])
        assert r.returncode == 0, r.stderr
        cls.keygen_out = r.stdout
        cls.kid = re.search(r"^kid: (\S+)$", r.stdout, re.M).group(1)
        cls.pub = re.search(r"^public key \(base64, raw 32 bytes\): (\S+)$", r.stdout, re.M).group(1)
        now = datetime.now(timezone.utc)
        payload = {
            "format": 1, "channel": "adbrake-hotfix", "seq": 1,
            "issued": (now - timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "expires": (now + timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "minVersion": "2.0.0", "note": "round trip é",
            "patches": {"networkRules": [{"urlFilter": "||youtube.com/api/stats/ads", "resourceTypes": ["xmlhttprequest"]}],
                        "selectors": {"youtube": ["ytd-ad-slot-renderer"]}},
        }
        cls.payload_file = os.path.join(cls.tmp, "payload.json")
        with open(cls.payload_file, "w", encoding="utf-8") as fh:
            json.dump(payload, fh)
        cls.signed = os.path.join(cls.tmp, "hotfix.json")
        r = run([NODE, TOOL, "sign", cls.payload_file, cls.signed, "--key", cls.key])
        assert r.returncode == 0, r.stderr
        with open(cls.signed, encoding="utf-8") as fh:
            cls.env = json.load(fh)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def extension_verify(self, payload, sig, pub=None):
        pf = os.path.join(self.tmp, "p.txt")
        with open(pf, "w", encoding="utf-8") as fh:
            fh.write(payload)
        js = os.path.join(self.tmp, "verify.cjs")
        with open(js, "w", encoding="utf-8") as fh:
            fh.write(VERIFY_JS)
        r = run([NODE, js, ROOT, pub or self.pub, pf, sig])
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout.strip()

    def test_keygen_never_prints_the_private_key(self):
        with open(self.key, encoding="utf-8") as fh:
            pem = fh.read()
        self.assertIn("BEGIN PRIVATE KEY", pem)
        body = "".join(pem.strip().splitlines()[1:-1])
        self.assertNotIn(body[:24], self.keygen_out)
        self.assertNotIn("PRIVATE KEY-----", self.keygen_out)
        self.assertEqual(os.stat(self.key).st_mode & 0o077, 0, "private key readable by others")
        self.assertEqual(len(base64.b64decode(self.pub)), 32)
        r = run([NODE, TOOL, "keygen", "--out", self.key])
        self.assertNotEqual(r.returncode, 0, "keygen must not overwrite a key")

    def test_envelope_shape(self):
        self.assertEqual(sorted(self.env), ["kid", "payload", "sig"])
        self.assertEqual(self.env["kid"], self.kid)
        self.assertEqual(len(base64.b64decode(self.env["sig"])), 64)
        self.assertEqual(json.loads(self.env["payload"])["seq"], 1)

    def test_extension_verifier_accepts_the_signed_payload(self):
        self.assertEqual(self.extension_verify(self.env["payload"], self.env["sig"]), "VALID")

    def test_tampered_payload_signature_or_key_fail(self):
        p = self.env["payload"].replace('"seq":1', '"seq":2')
        self.assertNotEqual(p, self.env["payload"])
        self.assertEqual(self.extension_verify(p, self.env["sig"]), "INVALID")
        sig = bytearray(base64.b64decode(self.env["sig"]))
        sig[10] ^= 1
        self.assertEqual(self.extension_verify(self.env["payload"], base64.b64encode(bytes(sig)).decode()), "INVALID")
        other = base64.b64encode(bytes(range(32))).decode()
        self.assertIn(self.extension_verify(self.env["payload"], self.env["sig"], pub=other), ("INVALID", "ERROR"))

    def test_tool_verify(self):
        r = run([NODE, TOOL, "verify", self.signed, "--pub", self.pub])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("signature OK", r.stdout)
        bad = os.path.join(self.tmp, "bad.json")
        env = dict(self.env, payload=self.env["payload"].replace("round trip", "round trap"))
        with open(bad, "w", encoding="utf-8") as fh:
            json.dump(env, fh)
        r = run([NODE, TOOL, "verify", bad, "--pub", self.pub])
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("BAD SIGNATURE", r.stderr)

    def test_sign_refuses_an_invalid_payload(self):
        with open(self.payload_file, encoding="utf-8") as fh:
            p = json.load(fh)
        p["patches"]["networkRules"][0]["requestDomains"] = ["doubleclick.net"]
        f = os.path.join(self.tmp, "bad-payload.json")
        with open(f, "w", encoding="utf-8") as fh:
            json.dump(p, fh)
        r = run([NODE, TOOL, "sign", f, os.path.join(self.tmp, "x.json"), "--key", self.key])
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("host not allowed", r.stderr)

    def test_revoke_file(self):
        out = os.path.join(self.tmp, "revoke.json")
        r = run([NODE, TOOL, "revoke", out, "--seq", "1", "--below", "2", "--key", self.key])
        self.assertEqual(r.returncode, 0, r.stderr)
        with open(out, encoding="utf-8") as fh:
            env = json.load(fh)
        self.assertEqual(json.loads(env["payload"])["revokeAllBelow"], 2)
        self.assertEqual(self.extension_verify(env["payload"], env["sig"]), "VALID")


@unittest.skipUnless(NODE, "node not installed")
class PublishedFiles(unittest.TestCase):
    """docs/hotfix/*.json (served by GitHub Pages at config.hotfix.url / revokeUrl): real Ed25519
    signatures by a packaged key, checked by the extension's own verifier. Expiry is not asserted
    here (the files are re-signed on a schedule, docs/hotfix-publishing.md)."""

    def published(self, name):
        with open(os.path.join(ROOT, "docs", "hotfix", name), encoding="utf-8") as fh:
            env = json.load(fh)
        self.assertEqual(sorted(env), ["kid", "payload", "sig"])
        with open(os.path.join(ROOT, "src", "config.js"), encoding="utf-8") as fh:
            src = fh.read()
        keys = dict(re.findall(r"'(ed1-[0-9a-f]{12})': '([A-Za-z0-9+/=]+)'", src[src.index("hotfix: {"):]))
        self.assertIn(env["kid"], keys, name + " is signed by a key the extension does not carry")
        self.tmp = tempfile.mkdtemp(prefix="adbrake-pub-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.assertEqual(HotfixCrypto.extension_verify(self, env["payload"], env["sig"], pub=keys[env["kid"]]), "VALID")
        return json.loads(env["payload"])

    def test_hotfix_file(self):
        p = self.published("hotfix.json")
        self.assertEqual(p["channel"], "adbrake-hotfix")
        self.assertGreaterEqual(p["seq"], 1)

    def test_revoke_file(self):
        p = self.published("revoke.json")
        self.assertEqual(p["channel"], "adbrake-revoke")
        self.assertGreaterEqual(p["seq"], 1)


class PackagedKey(unittest.TestCase):
    def test_config_public_key_and_kid(self):
        with open(os.path.join(ROOT, "src", "config.js"), encoding="utf-8") as fh:
            src = fh.read()
        block = src[src.index("hotfix: {"):]
        self.assertIn("url: 'https://marsselal.github.io/ad-shield/hotfix/hotfix.json'", block)
        self.assertIn("revokeUrl: 'https://marsselal.github.io/ad-shield/hotfix/revoke.json'", block)
        self.assertNotIn(".invalid/", block[:block.index("publicKeys")], "the channel is on: no placeholder URL")
        keys = re.findall(r"'(ed1-[0-9a-f]{12})': '([A-Za-z0-9+/=]+)'", block)
        self.assertTrue(keys)
        for kid, pub in keys:
            raw = base64.b64decode(pub)
            self.assertEqual(len(raw), 32)
            self.assertEqual(kid, "ed1-" + hashlib.sha256(raw).hexdigest()[:12])

    def test_private_keys_are_git_ignored(self):
        if not shutil.which("git"):
            self.skipTest("git not installed")
        for p in ("keys/hotfix-ed25519.pem", "anything.pem"):
            r = run(["git", "check-ignore", "-q", p])
            self.assertEqual(r.returncode, 0, p + " is not ignored")


if __name__ == "__main__":
    res = unittest.main(exit=False, verbosity=1).result
    ok = res.wasSuccessful()
    print("RESULT OK %d passed" % res.testsRun if ok else "RESULT FAIL")
    sys.exit(0 if ok else 1)
