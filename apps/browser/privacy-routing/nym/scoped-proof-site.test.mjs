import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, realpath, readdir, readFile, writeFile, chmod, symlink, rm } from 'node:fs/promises';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProofConsumptionStore, createScopedProofSite } from './scoped-proof-site.mjs';
import { readProofAdmission, startScopedProofServer } from './scoped-proof-server.mjs';
import { PROOF_RESPONSE_SHA256, PROOF_RESPONSE_TEXT } from './normal-proof-site.mjs';
import { verificationPlan } from './normal-proof-verify.mjs';

const input = { origin: 'https://proof.example.org', responseSHA256: PROOF_RESPONSE_SHA256 };
function admission(milliseconds = 5000) {
  return { scopeID: randomUUID(), expiresAtUTC: new Date(Date.now() + milliseconds).toISOString() };
}
function request(scope, options = {}) {
  return new Request(input.origin + '/ynx-route-probe/' + scope.scopeID + '/proof', options);
}
async function privateDirectory(t) {
  const path = await realpath(await mkdtemp('/tmp/nym-scoped-proof-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
function get(port, scope, method = 'GET') {
  return new Promise((accept, reject) => {
    const child = http.request({ host: '127.0.0.1', port, path: '/ynx-route-probe/' + scope.scopeID + '/proof',
      method, headers: { host: 'proof.example.org' }, agent: false }, response => {
      const chunks = [];
      response.on('data', bytes => chunks.push(bytes));
      response.once('end', () => accept({ status: response.statusCode, body: Buffer.concat(chunks), headers: response.headers }));
    });
    child.setTimeout(1000, () => child.destroy(new Error('loopback deadline')));
    child.once('error', reject);
    child.end();
  });
}

test('fixed 26-byte response is once-only, hash-only persistence survives restart', async t => {
  const directory = await privateDirectory(t);
  const scope = admission();
  const make = () => createScopedProofSite(input, scope, createProofConsumptionStore(directory));
  const site = make();
  const first = site.fetch(request(scope));
  assert.equal(first.status, 200);
  const bytes = Buffer.from(await first.arrayBuffer());
  assert.equal(bytes.toString(), PROOF_RESPONSE_TEXT);
  assert.equal(bytes.length, 26);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), PROOF_RESPONSE_SHA256);
  assert.equal(site.fetch(request(scope)).status, 409);
  assert.equal(make().fetch(request(scope)).status, 409);
  const leaves = await readdir(directory);
  assert.equal(leaves.length, 1);
  assert.match(leaves[0], /^[a-f0-9]{64}\.used$/);
  assert.ok(!(await readFile(join(directory, leaves[0]), 'utf8')).includes(scope.scopeID));
  assert.ok(!JSON.stringify(site.snapshot()).includes(scope.scopeID));
});

test('HEAD, wrong scope, body, query and other methods never consume GET', async t => {
  const directory = await privateDirectory(t);
  const scope = admission();
  const site = createScopedProofSite(input, scope, createProofConsumptionStore(directory));
  assert.equal(site.fetch(request(scope, { method: 'HEAD' })).status, 405);
  assert.equal(site.fetch(request(admission())).status, 404);
  assert.equal(site.fetch(request(scope, { headers: { cookie: 'DATA' } })).status, 400);
  assert.equal(site.fetch(new Request(request(scope).url + '?x')).status, 404);
  assert.equal(site.fetch(request(scope, { method: 'POST', body: 'DATA' })).status, 405);
  assert.equal((await readdir(directory)).length, 0);
  assert.equal(site.fetch(request(scope)).status, 200);
});

test('monotonic and wall deadlines independently reject, including wall rollback', async () => {
  const scope = { scopeID: randomUUID(), expiresAtUTC: new Date(10_000).toISOString() };
  let wall = 9000;
  let mono = 100;
  let claims = 0;
  const site = createScopedProofSite(input, scope, { claim() { claims += 1; return true; } },
    { wall: () => wall, monotonic: () => mono });
  wall = 1;
  mono = 1100;
  assert.equal(site.fetch(request(scope)).status, 410);
  assert.equal(claims, 0);
  wall = 9000;
  mono = 100;
  const second = createScopedProofSite(input, scope, { claim() { claims += 1; return true; } },
    { wall: () => wall, monotonic: () => mono });
  wall = 10_000;
  assert.equal(second.fetch(request(scope)).status, 410);
  assert.equal(claims, 0);
});

test('revocation persists before restart; uncertain persistence never serves bytes', async t => {
  const directory = await privateDirectory(t);
  const scope = admission();
  const site = createScopedProofSite(input, scope, createProofConsumptionStore(directory));
  assert.equal(site.revoke(), true);
  assert.equal(site.fetch(request(scope)).status, 410);
  const restarted = createScopedProofSite(input, scope, createProofConsumptionStore(directory));
  assert.equal(restarted.fetch(request(scope)).status, 409);
  const failed = createScopedProofSite(input, admission(), { claim() { throw new Error('DATA I/O failure'); } });
  const target = admission();
  const failedBound = createScopedProofSite(input, target, { claim() { throw new Error('DATA I/O failure'); } });
  assert.equal(failedBound.fetch(request(target)).status, 503);
  assert.equal(failedBound.fetch(request(target)).status, 409);
  assert.equal(failed.snapshot().responsesPrepared, 0);
});

test('deadline bound, malformed records, unsafe state and links are rejected', async t => {
  const directory = await privateDirectory(t);
  for (const record of [{ ...admission(), scopeID: 'not-a-scope' }, admission(-1), admission(121_000),
    { ...admission(), device: 'must-not-be-supplied' }]) {
    assert.throws(() => createScopedProofSite(input, record, createProofConsumptionStore(directory)));
  }
  await chmod(directory, 0o755);
  assert.throws(() => createProofConsumptionStore(directory));
  await chmod(directory, 0o700);
  const file = join(directory, 'admission.json');
  await writeFile(file, JSON.stringify(admission()), { mode: 0o600 });
  assert.match((await readProofAdmission(file)).scopeID, /^[a-f0-9-]{36}$/);
  await symlink(file, join(directory, 'link'));
  await assert.rejects(readProofAdmission(join(directory, 'link')));
});

test('real loopback server rejects replay and revokes before original listener close', { timeout: 5000 }, async t => {
  const directory = await privateDirectory(t);
  const scope = admission();
  const runtime = await startScopedProofServer({ ...input, port: 0, admission: scope, stateDirectory: directory });
  try {
    assert.equal((await get(runtime.address.port, scope, 'HEAD')).status, 405);
    const response = await get(runtime.address.port, scope);
    assert.equal(response.status, 200);
    assert.equal(response.body.length, 26);
    assert.match(response.headers['cache-control'], /no-store/);
    assert.equal(response.headers.location, undefined);
    assert.equal((await get(runtime.address.port, scope)).status, 409);
    assert.equal(runtime.snapshot().responsesPrepared, 1);
    assert.equal(runtime.snapshot().responsesFinished, 3);
    assert.equal(runtime.snapshot().responseDeliveryProved, false);
  } finally { await runtime.stop(); }
  assert.equal(runtime.snapshot().revocationDurable, true);
  assert.equal(runtime.snapshot().listenerStopped, true);
  assert.equal(runtime.snapshot().normalTLSValidated, false);
  await assert.rejects(get(runtime.address.port, scope));
});

test('actual CLI deadline ends original child and writes redacted final receipt', { timeout: 6000 }, async t => {
  const directory = await privateDirectory(t);
  const scope = admission(2000);
  const file = join(directory, 'admission.json');
  const receipt = join(directory, 'RESULT.json');
  await writeFile(file, JSON.stringify(scope), { mode: 0o600 });
  const child = spawn(process.execPath, [fileURLToPath(new URL('./scoped-proof-server.mjs', import.meta.url)),
    '--serve-scoped-loopback', '--origin', input.origin, '--response-sha256', PROOF_RESPONSE_SHA256,
    '--port', '0', '--admission', file, '--state-directory', directory, '--receipt', receipt],
  { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', data => { stdout += data; });
  child.stderr.on('data', data => { stderr += data; });
  const [code, signal] = await once(child, 'exit');
  assert.equal(code, 0, stderr);
  assert.equal(signal, null);
  assert.ok(!stdout.includes(scope.scopeID));
  const result = JSON.parse(await readFile(receipt));
  assert.equal(result.listenerStopped, true);
  assert.equal(result.expired, true);
  assert.equal(result.responsesPrepared, 0);
  assert.equal(result.productionEligibility, false);
  console.log(JSON.stringify({ originalPID: child.pid, originalWait: code, signal, listenerStopped: true }));
});

test('facility verifier uses explicit separate self-check UUID, never supplied measurement ticket', () => {
  const selfCheckScopeID = randomUUID();
  const plan = verificationPlan(input, { selfCheckScopeID });
  assert.equal(new URL(plan.url).pathname, '/ynx-route-probe/' + selfCheckScopeID + '/proof');
  assert.throws(() => verificationPlan(input, { selfCheckScopeID: selfCheckScopeID.toUpperCase() }));
  assert.notEqual(verificationPlan(input).url, plan.url);
});
