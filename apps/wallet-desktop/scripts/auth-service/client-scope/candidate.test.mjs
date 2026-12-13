import test from 'node:test';
import assert from 'node:assert/strict';
import {realpathSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {file, sha, verifiedStage} from '../commissioning/stage.mjs';
import {candidate, generate, verify} from './candidate.mjs';

const stage = process.env.YNX_SERVICE6_TEST_STAGE;
test('Wallet macOS candidate on the fixed Auth SDK', {skip: !stage && 'requires the original service6 stage'}, async t => {
  const c = await verifiedStage(stage);
  const {bytes, report} = await candidate(c);
  const basePath = join(c.sdk, 'product-session-registry.json');
  const base = JSON.parse(file(basePath));
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'wallet-client-scope-'));
  const sdk = join(work, 'node_modules/@ynx-chain/wallet-auth');
  mkdirSync(join(work, 'node_modules/@ynx-chain'), {recursive: true, mode: 0o700});
  // Register cleanup only for our own new, disposable public inputs.
  t.after(() => rmSync(work, {recursive: true}));
  const {productPlatformBinding} = await c.load('src/product-session-registry.js');
  const {PQ_SUITE} = await c.load('src/pq-wallet-contract.js');
  const session = await c.load('src/product-session-v2.js');
  const router = await c.load('src/product-session-router.js');
  const {ynxAddressFromEVM} = await c.load('src/crypto.js');
  const registry = JSON.parse(bytes);
  const binding = productPlatformBinding(registry, 'wallet', 'macos');
  const developer = productPlatformBinding(base, 'developer', 'macos');

  await t.test('unmodified parent refuses Wallet and only macOS gains an independent entry', () => {
    assert.throws(() => productPlatformBinding(base, 'wallet', 'macos'), {code:'UNKNOWN_PRODUCT'});
    assert.deepEqual({...registry, products:registry.products.slice(0,-1)}, base);
    assert.deepEqual(productPlatformBinding(registry, 'developer', 'macos'), developer);
    assert.equal(binding.clientId, 'ynx-wallet-macos-v1');
    assert.equal(binding.bundleId, 'com.ynxweb4.wallet.macos');
    assert.equal(binding.packageId, null);
    assert.deepEqual(binding.scopes, ['account:read']);
    for (const platform of ['android', 'ios', 'linux', 'windows', 'web'])
      assert.throws(() => productPlatformBinding(registry, 'wallet', platform), {code:'INVALID_PLATFORM'});
    assert.equal(report.approved, false);
    assert.equal(report.nativeAdmission, false);
    assert.notEqual(report.parentRegistryDigest, report.candidateRegistryDigest);
  });

  await t.test('fresh output only, exact recheck rejects a structurally valid borrowed callback', () => {
    generate(c, sdk, bytes);
    verify(sdk, bytes);
    assert.throws(() => generate(c, sdk, bytes), {code:'EEXIST'});
    const altered = structuredClone(registry);
    altered.products.at(-1).nativeCallback = altered.wallet.authorizeCallback;
    altered.products.at(-1).legacyCallbacks = [altered.wallet.authorizeCallback];
    assert.equal(productPlatformBinding(altered, 'wallet', 'macos').callback, 'ynxwallet://authorize');
    writeFileSync(join(work, 'product-session-registry.json'), JSON.stringify(altered,null,2)+'\n');
    assert.throws(() => verify(work, bytes), {code:'CLIENT_SCOPE_CANDIDATE_CHANGED'});
  });

  // Copy the actual public sources. No import hook or change to Auth's JSON module cache.
  for (const rel of ['package.json', 'src', 'node_modules/@noble', 'node_modules/@ynx'])
    cpSync(join(c.sdk, rel), join(sdk, rel), {recursive:true, force:false, errorOnExist:true});
  for (const name of ['wallet-auth-contract.mjs', 'callback-policy.mjs', 'wallet-session-return-boundary.mjs']) {
    const src = fileURLToPath(new URL('../../../src/'+name, import.meta.url));
    writeFileSync(join(work, name), file(src), {flag:'wx'});
  }
  const {evaluateWalletCallback} = await import(pathToFileURL(join(work, 'callback-policy.mjs')));
  // Intentionally expired public syntax fixtures, no live device, owner, proof or permission.
  const at = new Date('2020-01-01T00:00:00.000Z');
  const request = session.createProductSessionRequest(registry, {
    productId:'wallet', platform:'macos', deviceAlgorithm:PQ_SUITE, deviceId:'PUBLIC-SYNTAX',
    deviceRegistrationId:'00000000-0000-4000-8000-000000000000',
    deviceRegistrationRevision:'1', deviceRegistrationDigest:'0'.repeat(64),
    scopes:['account:read'], purpose:'Offline contract only', nonce:'N'.repeat(32), state:'S'.repeat(32),
  }, at);

  await t.test('actual desktop authorization parser returns a V4 review only', () => {
    const url = router.encodeProductSessionWalletURL(registry, request, at);
    assert.match(url, /^ynxwallet:\/\/authorize\?request=/);
    const review = evaluateWalletCallback(url, {now:at});
    assert.equal(review.acceptedForReview, true);
    assert.equal(review.authorityGranted, false);
    assert.equal(review.callbackEmitted, false);
    assert.deepEqual(review.request, request);
    assert.throws(() => router.parseProductSessionWalletURL(base, url, at), {code:'UNKNOWN_PRODUCT'});
    assert.equal(evaluateWalletCallback(url, {now:new Date(+at+3600000)}).acceptedForReview, false);
  });

  await t.test('reject developer, old central, QA and widened V4 request scopes', () => {
    for (const patch of [
      {clientId:developer.clientId}, {clientId:'ynx-wallet-v1'}, {callback:developer.callback},
      {callback:'ynxwallet://authorize'}, {origin:developer.origin},
      ...[developer.applicationId, 'com.ynxweb4.wallet', 'com.ynxweb4.wallet.accountqa'].map(
        applicationId => ({applicationId, bundleId:applicationId})),
    ]) assert.throws(() => session.parseProductSessionRequest(registry, {...request,...patch}, at),
      {code:'SESSION_BINDING_MISMATCH'});
    for (const scope of ['developer:deploy','pay:settlement:submit','wallet:sessions'])
      assert.throws(() => session.parseProductSessionRequest(registry, {...request, scopes:[scope]}, at),
        {code:'SCOPE_WIDENING'});
  });

  await t.test('return to the same request only, no self-authorization or session', () => {
    const returned = router.createProductSessionReturnURL(registry, request,
      {result:'rejected', reason:'user_rejected'}, at);
    assert.ok(returned.startsWith('ynxwallet://wallet-auth/callback?'));
    assert.equal(evaluateWalletCallback(returned, {now:at}).acceptedForReview, false);
    assert.equal(router.parseProductSessionReturnURL(registry, request, returned, at).status, 'user-rejected');
    for (const mismatch of [returned.replace(request.state, 'X'.repeat(32)),
      returned.replace(request.nonce, 'Y'.repeat(32)), returned.replace(binding.callback, developer.callback)])
      assert.equal(router.parseProductSessionReturnURL(registry, request, mismatch, at).status, 'callback-mismatch');
  });

  await t.test('embedded registry is required in cold device identity read, DATA only', async () => {
    const old = await c.load('src/original-device-create-intent.js');
    const next = await import(pathToFileURL(join(sdk, 'src/original-device-create-intent.js')));
    const application = Object.fromEntries(['productId','clientId','platform','applicationId','bundleId',
      'packageId','origin','callback'].map(k => [k,binding[k]]));
    const canonicalOwner = '0x'+'0'.repeat(40);
    const query = {...application, canonicalOwner, account:ynxAddressFromEVM(canonicalOwner),
      networkId:'0'.repeat(64), deviceId:request.deviceId};
    assert.throws(() => old.createOriginalDeviceIdentityDATA(query), {code:'UNKNOWN_PRODUCT'});
    const data = next.createOriginalDeviceIdentityDATA(query);
    const cold = next.inspectOriginalDeviceIdentityDATA(Buffer.from(data.stableDeviceIdentity), application);
    assert.deepEqual(cold.applicationBinding, application);
    assert.equal(cold.currentVerified, false);
    assert.equal(cold.userApproved, false);
    assert.equal(cold.NativeAdmission, false);
    assert.throws(() => next.inspectOriginalDeviceIdentityDATA(Buffer.from(data.stableDeviceIdentity),
      {...application, clientId:developer.clientId}));
    assert.throws(() => old.createOriginalDeviceIdentityDATA(query), {code:'UNKNOWN_PRODUCT'});
    assert.equal(sha(file(basePath)), report.parentSHA256);
  });
});
