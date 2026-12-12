import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';

// Actual e26db51a5 Gateway HTTP receipts from a disposable single-validator
// loopback test. These public values do not provide a production holder.
const walletRoot = fileURLToPath(new URL('../../../', import.meta.url));
const receiptsDir = fileURLToPath(new URL('./fixtures/chain-e26-authorization/', import.meta.url));
const supplier = join(walletRoot, 'apps/wallet-desktop/src/original-policy-supplier');
const {inspectCometOperatorProjection, isCometPolicyObservation} =
  await import(pathToFileURL(join(supplier, 'comet-projection.mjs')));
const {captureAuthorizationHTTPOriginal, encodeObservedPolicyOriginal, decodeObservedPolicyOriginal} =
  await import(pathToFileURL(join(supplier, 'operator-policy-original.mjs')));
const {inspectPQWalletActionPolicy} =
  await import(pathToFileURL(join(walletRoot, 'packages/wallet-auth/src/pq-wallet-policy.js')));

const cases = [
  {phase: 'legacy', nonce: '0', committed: 'legacy', next: 'legacy'},
  {phase: 'legacy-unavailable', unavailable: true},
  {phase: 'legacy-cold-restart', nonce: '0', committed: 'legacy', next: 'legacy', sameAs: 'legacy'},
  {phase: 'after-registration', nonce: '1', committed: 'pending_activation', next: 'active'},
  {phase: 'after-whole', nonce: '2', committed: 'active', next: 'active'},
  {phase: 'unavailable', unavailable: true},
  {phase: 'cold-restart', nonce: '2', committed: 'active', next: 'active', sameAs: 'after-whole'},
];
const name = phase => `wallet-authorization-${phase}.json`;
assert.deepEqual((await readdir(receiptsDir)).sort(), cases.map(test => name(test.phase)).sort());
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const receiptHashes = {
  'legacy':'9c219fb83d28a81f1eb3426169e6007c0e9c48a9a88100545653e5f497849a9d',
  'legacy-unavailable':'74d29c77dcb7a9ab9213d81f9660d38da777f71a10c041e73ba3426dd32237ea',
  'legacy-cold-restart':'9c219fb83d28a81f1eb3426169e6007c0e9c48a9a88100545653e5f497849a9d',
  'after-registration':'0270ad7f91db97d68621bb18b3e5cc5af94db6f783ad52adf9c69623672b9a50',
  'after-whole':'79cccd9d40ace8a07353f5cbe613071b2c6ac168175b3ee4a2c4ed87234d455f',
  'unavailable':'af391914801731a2cf65036d6c99c55f855eb83cf4aae3ba6b42b79607a0f453',
  'cold-restart':'79cccd9d40ace8a07353f5cbe613071b2c6ac168175b3ee4a2c4ed87234d455f'
};
const originalBodies = new Map();
const results = [];

for (const test of cases) {
  const receiptBytes = await readFile(join(receiptsDir, name(test.phase)));
  assert.equal(sha(receiptBytes), receiptHashes[test.phase]);
  const receipt = JSON.parse(receiptBytes.toString('utf8'));
  const owner = /^\/accounts\/(0x[0-9a-f]{40})\/authorization$/.exec(receipt.route)?.[1];
  assert.ok(owner, test.phase);
  assert.match(receipt.expectedNetwork, /^[0-9a-f]{64}$/);
  assert.equal(receipt.status, test.unavailable ? 502 : 200, test.phase);
  assert.deepEqual(receipt.headers['Content-Type'], ['application/json']);
  assert.deepEqual(receipt.headers['Cache-Control'], ['no-store']);
  assert.equal(receipt.headers['Content-Encoding'], undefined);
  const body = Buffer.from(receipt.bodyBase64, 'base64');
  assert.equal(body.toString('base64'), receipt.bodyBase64);
  const length = receipt.headers['Content-Length'];
  if (length !== undefined) assert.deepEqual(length, [String(body.length)]);
  const text = new TextDecoder('utf-8', {fatal: true}).decode(body);
  assert.deepEqual(Buffer.from(text, 'utf8'), body);
  const raw = captureAuthorizationHTTPOriginal(text);
  const base = {phase: test.phase, status: receipt.status, bodySHA256: sha(body)};
  if (test.unavailable) {
    assert.deepEqual(Object.keys(raw.body), ['error']);
    assert.ok(raw.body.error);
    assert.throws(() => inspectCometOperatorProjection(raw.body, owner, receipt.expectedNetwork),
      {code: 'AUTH_POLICY_COMET_SCHEMA'});
    results.push({...base, parsedAsAuthorization: false});
    continue;
  }
  if (test.sameAs) assert.deepEqual(body, originalBodies.get(test.sameAs));
  originalBodies.set(test.phase, body);
  const view = inspectCometOperatorProjection(raw.body, owner, receipt.expectedNetwork);
  assert.equal(view.dataOnly, true);
  assert.equal(view.signingAuthorized, false);
  assert.equal(isCometPolicyObservation(view.observation), true);
  assert.equal(view.observation.independentFinality, false);
  assert.equal(view.authorization.ledgerNonce, test.nonce);
  assert.equal(view.committedView.authorizationStatus, test.committed);
  assert.equal(view.nextView.authorizationStatus, test.next);
  assert.equal(view.committedView.pqSigningEnabled, test.committed === 'active');
  assert.equal(view.nextView.pqSigningEnabled, test.next === 'active');
  assert.equal(view.authorization.records.length, test.next === 'legacy' ? 0 : 1);
  const mode = test.next === 'legacy' ? 'legacy' : 'pq';
  const plan = inspectPQWalletActionPolicy(view.authorization,
    mode === 'legacy' ? 'legacy-native-transfer' : 'pq-native-transfer');
  assert.equal(plan.mode, mode);
  assert.equal(plan.nextNonce, String(BigInt(test.nonce) + 1n));
  assert.equal(plan.policyRevision, mode === 'legacy' ? '0' : '1');
  assert.ok(raw.policyText);
  const packet = encodeObservedPolicyOriginal(raw.policyText, view.authorization);
  const reopened = decodeObservedPolicyOriginal(packet, view.authorization);
  const policyBytes = Buffer.from(reopened.utf8, 'base64url');
  assert.deepEqual(policyBytes, Buffer.from(raw.policyText, 'utf8'));
  assert.equal(reopened.sha256, sha(policyBytes));
  results.push({...base, height: view.committedHeight, nonce: view.authorization.ledgerNonce,
    committed: test.committed, next: test.next, policySHA256: reopened.sha256,
    independentFinality: false, signingAuthorized: false});
}

process.stdout.write(JSON.stringify({scope: 'disposable loopback HTTP receipts and Wallet parser only',
  checks: results}, null, 2) + '\n');
