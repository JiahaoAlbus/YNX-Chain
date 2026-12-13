import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath } from 'node:fs/promises';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { startNymProofServer } from './normal-proof-server.mjs';
import { PROOF_RESPONSE_SHA256 } from './normal-proof-site.mjs';

const origin = 'https://proof.example.org'; // Synthetic Host, never resolved or fetched.
const path = '/ynx-route-probe/01234567-89ab-cdef-0123-456789abcdef/proof';
function get(port, suffix = path, method = 'GET', headers = {}) {
  return new Promise((accept, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: suffix, method,
      headers: { host: 'proof.example.org', ...headers }, agent: false }, response => {
      const chunks = [];
      response.on('data', bytes => { chunks.push(bytes); if (Buffer.concat(chunks).length > 4096) request.destroy(); });
      response.on('end', () => accept({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    request.setTimeout(2000, () => request.destroy(new Error('local request timeout')));
    request.on('error', reject);
    request.end();
  });
}

test('real HTTP loopback GET/HEAD and terminal rejects; stop closes original listener', { timeout: 8000 }, async () => {
  const runtime = await startNymProofServer({ origin, responseSHA256: PROOF_RESPONSE_SHA256, port: 0 });
  try {
    const success = await get(runtime.address.port);
    assert.equal(success.status, 200);
    assert.equal(success.body.length, 26);
    assert.equal(createHash('sha256').update(success.body).digest('hex'), PROOF_RESPONSE_SHA256);
    const head = await get(runtime.address.port, path, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    assert.equal(head.headers['content-length'], '26');
    for (const [suffix, method, headers, status] of [
      [path + '?x', 'GET', {}, 404], [path, 'POST', {}, 405],
      [path, 'GET', { host: 'wrong.example.org' }, 404],
      [path, 'GET', { range: 'bytes=0-1' }, 400],
      ['/other-file', 'GET', {}, 404],
    ]) {
      const response = await get(runtime.address.port, suffix, method, headers);
      assert.equal(response.status, status);
      assert.equal(response.body.length, 0);
      assert.match(response.headers['cache-control'], /no-store/);
      assert.equal(response.headers.location, undefined);
    }
    assert.equal(runtime.snapshot().normalTLSValidated, false);
    assert.equal(runtime.snapshot().publicDeploymentStarted, false);
  } finally { await runtime.stop(); }
  assert.equal(runtime.snapshot().listenerStopped, true);
  await assert.rejects(get(runtime.address.port));
});

test('real CLI original child SIGTERM produces closed receipt and wait0', { timeout: 8000 }, async () => {
  const root = await realpath(await mkdtemp('/tmp/nym-proof-server-child-'));
  const receipt = join(root, 'receipt.json');
  const child = spawn(process.execPath, [fileURLToPath(new URL('./normal-proof-server.mjs', import.meta.url)),
    '--serve-loopback', '--origin', origin, '--response-sha256', PROOF_RESPONSE_SHA256,
    '--port', '0', '--receipt', receipt], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', bytes => { stderr += bytes; });
  const terminal = once(child, 'exit');
  try {
    const line = await new Promise((accept, reject) => {
      let text = '';
      child.stdout.on('data', bytes => {
        text += bytes;
        if (text.length > 4096) reject(new Error('ready output cap'));
        if (text.includes('\n')) accept(text.split('\n')[0]);
      });
      child.once('error', reject);
      child.once('exit', () => reject(new Error('child ended before ready')));
    });
    const ready = JSON.parse(line);
    assert.equal(ready.pid, child.pid);
    assert.equal((await get(ready.loopbackPort)).status, 200);
    child.kill('SIGTERM');
    const [code, signal] = await terminal;
    assert.equal(code, 0, stderr);
    assert.equal(signal, null);
    const final = JSON.parse(await readFile(receipt));
    assert.equal(final.pid, child.pid);
    assert.equal(final.listenerStopped, true);
    assert.equal(final.requests, 1);
    assert.equal(final.normalTLSValidated, false);
    console.log(JSON.stringify({ ownedChildPID: child.pid, originalWait: code, signal, receipt }));
  } finally {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await terminal; }
  }
});
