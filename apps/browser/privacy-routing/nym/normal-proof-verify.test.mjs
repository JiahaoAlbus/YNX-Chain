import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessProofBody, verificationPlan, verifyNymProofOrigin } from './normal-proof-verify.mjs';
import { PROOF_RESPONSE_SHA256, PROOF_RESPONSE_TEXT } from './normal-proof-site.mjs';

const input = { origin: 'https://proof.example.org', responseSHA256: PROOF_RESPONSE_SHA256 };

test('plan binds current UUID to exact normal HTTPS origin and immutable request caps', () => {
  const one = verificationPlan(input);
  const two = verificationPlan(input);
  assert.match(one.url, /^https:\/\/proof\.example\.org\/ynx-route-probe\/[a-f0-9-]{36}\/proof$/);
  assert.notEqual(one.url, two.url);
  assert.equal(one.maximumBytes, 4096);
  assert.equal(one.timeoutMilliseconds, 20000);
  assert.ok(Object.isFrozen(one));
  assert.throws(() => verificationPlan({ ...input, origin: 'http://proof.example.org' }));
  assert.throws(() => verificationPlan({ ...input, responseSHA256: '0'.repeat(64) }));
});

test('pure body classification rejects empty, excessive, truncated and mismatching bytes', () => {
  const bytes = Buffer.from(PROOF_RESPONSE_TEXT);
  assert.equal(assessProofBody(bytes, '26'), 'bodyMatches');
  assert.equal(assessProofBody(bytes), 'bodyMatches');
  assert.equal(assessProofBody(Buffer.alloc(0)), 'bodyEmpty');
  assert.equal(assessProofBody(Buffer.alloc(4097)), 'bodyTooLarge');
  assert.equal(assessProofBody(bytes, '27'), 'bodyLengthMismatch');
  assert.equal(assessProofBody(bytes, '00026'), 'bodyLengthMismatch');
  assert.equal(assessProofBody(Buffer.from('different'), '9'), 'bodyHashMismatch');
  // This says nothing about a TLS session, HTTP transfer or Nym route.
});

test('already-cancelled owner returns before any request or TLS proof', async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await verifyNymProofOrigin(input, { signal: controller.signal });
  assert.equal(result.reason, 'cancelled');
  assert.equal(result.passed, false);
  assert.equal(result.normalTLSVerified, false);
  assert.equal(result.cleanupConfirmed, true);
  assert.equal(result.nymTraversalProved, false);
});


test('actual verifier CLI rejects before file/network when explicit execution or HTTPS input is missing', { timeout: 5000 }, async () => {
  const root = await realpath(await mkdtemp('/tmp/nym-proof-verifier-reject-'));
  for (const args of [[], ['--execute', '--origin', 'http://proof.example.org',
    '--response-sha256', PROOF_RESPONSE_SHA256, '--receipt', join(root, 'must-not-exist.json')]]) {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./normal-proof-verify.mjs', import.meta.url)), ...args],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', bytes => { stdout += bytes; });
    child.stderr.resume();
    const [code, signal] = await once(child, 'exit');
    assert.equal(code, 2);
    assert.equal(signal, null);
    assert.equal(stdout, '');
    console.log(JSON.stringify({ localRejectedChildPID: child.pid, originalWait: code, signal }));
  }
  await assert.rejects(access(join(root, 'must-not-exist.json')));
});
