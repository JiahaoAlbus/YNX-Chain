import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {verifiedStage,file,sha} from '../commissioning/stage.mjs';
import {candidate} from './candidate.mjs';

const root = process.env.YNX_SERVICE6_TEST_STAGE;
test('macOS Wallet product registry with original Pair V4 and Gateway handlers', {
  skip:!root && 'requires the fixed service6 source',
}, async t => {
  const context = await verifiedStage(root);
  const {bytes,report} = await candidate(context);
  const registry = JSON.parse(bytes);
  const dir = mkdtempSync(fileURLToPath(new URL('./.service-test-', import.meta.url)));
  t.after(() => rmSync(dir, {recursive:true}));
  const sdk = join(dir, 'packages/wallet-auth');
  const scope = join(dir, 'apps/wallet-desktop/scripts/auth-service/client-scope');
  mkdirSync(scope, {recursive:true});
  mkdirSync(join(sdk, 'scripts'), {recursive:true});
  for (const rel of ['package.json','src','node_modules/@noble','node_modules/@ynx',
    'scripts/original-device-v4-server-current-launcher.mjs'])
    cpSync(join(context.sdk,rel),join(sdk,rel),{recursive:true,errorOnExist:true,force:false});
  cpSync(join(context.sdk,'native'),join(sdk,'native'),{
    recursive:true,filter:p => p===join(context.sdk,'native') || p.endsWith('.mjs')
  });
  writeFileSync(join(sdk, 'product-session-registry.json'), bytes, {flag:'wx'});
  cpSync(fileURLToPath(new URL('./wallet-current.mjs', import.meta.url)),join(scope,'wallet-current.mjs'));
  const load = rel => import(pathToFileURL(join(sdk,rel)));
  const current = await import(pathToFileURL(join(scope,'wallet-current.mjs')));
  const launcher = await load('scripts/original-device-v4-server-current-launcher.mjs');
  const daemon = await load('src/product-pair-session-v4-daemon.js');
  const {canonicalJSON} = await load('src/canonical.js');
  const {ynxAddressFromEVM} = await load('src/crypto.js');
  const {PQ_SUITE} = await load('src/pq-wallet-contract.js');
  const {createProductSessionRequest} = await load('src/product-session-v2.js');
  const {ProductSessionGatewayFetchAdapter} = await load('src/product-session-gateway-client.js');
  const {ProductSessionGatewayHttpHandler} = await load('src/product-session-gateway-http.js');
  const {pairV4Digest} = await load('src/product-pair-session-v4-store.js');
  const clock = new Date('2020-01-01T00:00:00.000Z');
  const request = createProductSessionRequest(registry, {
    productId:'wallet',platform:'macos',deviceId:'PUBLIC-SYNTAX',deviceAlgorithm:PQ_SUITE,
    deviceRegistrationId:'00000000-0000-4000-8000-000000000000',deviceRegistrationRevision:'1',
    deviceRegistrationDigest:'0'.repeat(64),nonce:'N'.repeat(32),state:'S'.repeat(32),
    purpose:'Closed offline negative controls',scopes:['account:read'],
  }, clock);
  const parent = JSON.parse(file(join(context.sdk, 'product-session-registry.json')));
  const issuerHash = pairV4Digest(canonicalJSON(registry));
  const server = source => new ProductSessionGatewayHttpHandler(source, () => randomBytes(32).toString('base64url'));

  await t.test('unchanged verified service6 has no live local registration reader', async () => {
    const original = await context.load('scripts/original-device-v4-server-current-launcher.mjs');
    const ref = await original.openOriginalDeviceV4ServerCurrentBeforeHost();
    try {
      const status = original.originalDeviceV4ServerCurrentStartupStatus(ref);
      assert.equal(status.configured,false);
      assert.equal(status.failure.code,'PAIR_V4_SOURCE_NOT_CONFIGURED');
      assert.equal(original.originalDeviceV4ServerCurrentHostOptions(ref).deviceCurrent,undefined);
      // Even a startup reference from another import graph cannot be borrowed.
      assert.throws(() => launcher.originalDeviceV4ServerCurrentHostOptions(ref),
        {code:'DEVICE_V4_SERVER_CURRENT_STARTUP_REQUIRED'});
    } finally {
      await original.closeOriginalDeviceV4ServerCurrentAfterHost(ref);
    }
    assert.equal(original.originalDeviceV4ServerCurrentStartupStatus(ref).closed,true);
  });

  await t.test('the two real Gateway registries diverge before approval, neither grants', async () => {
    assert.equal(issuerHash, report.candidateRegistryDigest);
    assert.notEqual(issuerHash,report.parentRegistryDigest);
    for (const [config,code] of [[parent,'UNKNOWN_PRODUCT'],[registry,'PQ_APPROVAL_VERSION_MISMATCH']]) {
      const gateway = server(config);
      const authority = gateway.snapshot().authority;
      let calls = 0;
      const client = new ProductSessionGatewayFetchAdapter({
        endpoint:'https://wallet.invalid',timeoutMs:1000,walletInstalled:async()=>false,schemeRegistered:async()=>false,
        fetch:async (url,init) => {
          calls++;
          const path = new URL(url).pathname;
          assert.equal(path,'/v2/product-sessions/challenge');
          const result = gateway.handle({requestId:init.headers['x-request-id'],method:init.method,path,
            contentType:init.headers['content-type'],body:init.body,proofHeader:null,networkAvailable:true}, clock);
          return new Response(result.body, {status:result.status,headers:result.headers});
        }
      });
      await assert.rejects(client.challenge({requestId:'req_PUBLIC_REFUSAL',request,approval:null}), {code});
      assert.equal(calls,1);
      assert.deepEqual(gateway.snapshot().authority,authority);
    }
  });

  await t.test('legacy introspection, logout and device revocation require their own proof', () => {
    const gateway = server(registry);
    const authority = gateway.snapshot().authority;
    for (const route of ['introspect','revoke','devices/revoke']) {
      const response = gateway.handle({requestId:'req_PUBLIC_REFUSAL',method:'POST',
        path:'/v2/product-sessions/'+route,contentType:'application/json',proofHeader:null,networkAvailable:true,
        body:canonicalJSON(route==='introspect'?{requiredScopes:['account:read']}: {})},clock);
      assert.equal(response.status,403);
      assert.equal(JSON.parse(response.body).error.code,'PROOF_REQUIRED');
    }
    assert.deepEqual(gateway.snapshot().authority,authority);
  });

  await t.test('same SDK service dispatch stays disabled with only the registry changed', async () => {
    const handle = await daemon.openOriginalProductPairSessionV4Daemon();
    try {
      const state = daemon.originalProductPairSessionV4DaemonStatus(handle);
      assert.equal(state.disabled,true);
      assert.equal(state.configured,false);
      assert.equal(state.failurePresent,false);
      for (const url of ['/v4/product-pairs','/v4/product-session-challenges','/v4/product-sessions']) {
        let status, body;
        assert.equal(await daemon.dispatchOriginalProductPairSessionV4Daemon(handle,{url,method:'POST'},{
          writeHead(s){status=s;},end(text){body=JSON.parse(text);}
        }),true);
        assert.equal(status,503);
        assert.deepEqual(body,{code:'PAIR_V4_SOURCE_NOT_CONFIGURED',authorized:false,newSession:false});
      }
      for (const op of ['active','recover','revoke','cancel'])
        assert.equal(await daemon.dispatchOriginalProductPairSessionV4Daemon(handle,
          {url:'/v4/product-sessions/'+op,method:'POST'},{}),false);
    } finally {
      await daemon.closeOriginalProductPairSessionV4Daemon(handle);
    }
  });

  await t.test('only the same original current owner may observe a session', async () => {
    const ref = await launcher.openOriginalDeviceV4ServerCurrentBeforeHost();
    const abort = Object.freeze({signal:new AbortController().signal});
    try {
      const status = launcher.originalDeviceV4ServerCurrentStartupStatus(ref);
      assert.equal(status.configured,false);
      assert.equal(status.failure.code,'PAIR_V4_SOURCE_NOT_CONFIGURED');
      await assert.rejects(current.readWalletCurrentDATA(ref,'','',abort),{code:'WALLET_CURRENT_NOT_SUPPLIED'});
      await assert.rejects(current.readWalletCurrentDATA({},'','',abort),{code:'DEVICE_V4_SERVER_CURRENT_STARTUP_REQUIRED'});
    } finally {
      await launcher.closeOriginalDeviceV4ServerCurrentAfterHost(ref);
    }
    assert.equal(launcher.originalDeviceV4ServerCurrentStartupStatus(ref).closed,true);
    await assert.rejects(current.readWalletCurrentDATA(ref,'','',abort),{code:'WALLET_CURRENT_NOT_SUPPLIED'});
  });

  await t.test('independent expected tuple cannot substitute for signed, committed history', async () => {
    const owner = '0x'+'0'.repeat(40);
    const expected = {networkId:'16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f',canonicalOwner:owner,account:ynxAddressFromEVM(owner),
      sessionBinding:'0'.repeat(64),generation:'1',registrationId:request.deviceRegistrationId,
      revision:'1',registrationDigest:request.deviceRegistrationDigest,
      ...Object.fromEntries(['productId','clientId','platform','applicationId','bundleId','packageId',
        'origin','callback','deviceId'].map(key=>[key,request[key]]))};
    const inspect = patch => current.inspectWalletIssueHistoryDATA(canonicalJSON({...expected,...patch}), '{}');
    for (const patch of [{productId:'developer'}, {clientId:'ynx-developer-v1'},
      {applicationId:'com.ynxweb4.wallet.accountqa'}, {platform:'ios'}, {callback:'ynxwallet://authorize'}])
      assert.throws(() => inspect(patch), {code:'WALLET_CURRENT_CLIENT_SCOPE'});
    for (const patch of [{networkId:'a'.repeat(64)},{generation:'0'}, {canonicalOwner:'0x'+'1'.repeat(40)}, {sessionBinding:null}])
      assert.throws(() => inspect(patch), {code:'WALLET_CURRENT_SELECTION'});
    assert.throws(() => inspect({}), {code:'PQ_STORED_V4_ISSUE_DATA_INVALID'});
    assert.equal(sha(file(join(context.sdk,'product-session-registry.json'))),report.parentSHA256);
  });
  // Separate client installation of the exact same public SDK. Only this
  // throwaway tree receives the candidate registry, never the service6 stage.
  const clientSDK = join(dir,'node_modules/@ynx-chain/wallet-auth');
  cpSync(sdk,clientSDK,{recursive:true});
  cpSync(fileURLToPath(new URL('../../../src/wallet-client-return.mjs',import.meta.url)),join(scope,'wallet-client-return.mjs'));
  const {isWalletClientReturn,consumeWalletClientReturn} = await import(pathToFileURL(join(scope,'wallet-client-return.mjs')));
  const session = await load('src/product-session-v2.js');
  const router = await load('src/product-session-router.js');
  const {inspectProductSessionDeviceRegistrationOriginalV4Data:registration} =
    await load('src/product-session-device-registration-v4.js');
  const at = new Date(Date.now()-1000);
  const account = '0x'+'1'.repeat(40);
  const networkId = '16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
  function syntax(devicePatch = {}, requestPatch = {}, when = at) {
    // Public wire grammar only. These zero-filled fields have no keys or PoP.
    const registrationOriginal = canonicalJSON({version:'4',
      ...Object.fromEntries(['productId','clientId','platform','applicationId','bundleId','packageId',
        'origin','callback','deviceId'].map(k=>[k,request[k]])),
      networkId,canonicalOwner:account,registrationId:request.deviceRegistrationId,generation:'1',revision:'1',
      registeredAt:new Date(+when-10000).toISOString(),expiresAt:new Date(+when+600000).toISOString(),
      revokedAt:null,pkA:'00'.repeat(2592),pkB:'00'.repeat(64),...devicePatch});
    const data = registration(Buffer.from(registrationOriginal));
    assert.equal(data.registered,false);
    const original = createProductSessionRequest(registry, {
      productId:'wallet',platform:'macos',deviceId:request.deviceId,deviceAlgorithm:PQ_SUITE,
      deviceRegistrationId:request.deviceRegistrationId,deviceRegistrationRevision:'1',
      deviceRegistrationDigest:data.registrationDigest,nonce:request.nonce,state:request.state,
      purpose:'PUBLIC offline rejection grammar',scopes:['account:read'],...requestPatch},when);
    return {requestOriginal:canonicalJSON(original),registrationOriginal,account,networkId,
      requestDigest:session.productSessionRequestDigest(registry,original,when),assertCurrent(){}};
  }
  const live = syntax();
  const r = JSON.parse(live.requestOriginal);
  const rejected = router.createProductSessionReturnURL(registry,r,{result:'rejected',reason:'user_rejected'},at);
  const located = router.createProductSessionReferenceReturnURL(registry,r,{
    reference:'ynxpsr1_'+'P'.repeat(43),nonce:r.nonce,state:r.state,expiresAt:r.expiresAt},at);
  async function read(url, retained, code, matched = false) {
    const seen = await consumeWalletClientReturn(url,retained);
    assert.deepEqual(seen,{code:'WALLET_CLIENT_'+code,matched,dataOnly:true,authorityGranted:false,
      transactionAuthorized:false,sessionCreated:false,retryAuthorized:false,outcomeUnknown:true});
    assert.ok(Object.isFrozen(seen));
  }
  await t.test('original return correlates a rejection only, no trusted completion or disclosure', async () => {
    assert.ok(isWalletClientReturn(rejected));
    assert.ok(!isWalletClientReturn(router.encodeProductSessionWalletURL(registry,r,at)));
    await read(rejected,live,'REJECTION_REPORTED',true);
    await read(located,live,'REFERENCE_UNKNOWN');
    await read(rejected,null,'ORIGINAL_REQUIRED');
    await read(rejected,{...live,extra:true},'ORIGINAL_REQUIRED');
    await read(rejected,{...live,get account(){throw Error('unexpected read');}},'ORIGINAL_REQUIRED');
    for (const raw of [rejected.replace(r.state,'X'.repeat(32)),rejected.replace(r.nonce,'Y'.repeat(32)),
      rejected.replace('rejected','approved'),rejected.replace('/callback','/wallet/../callback'),
      rejected.replace('reason=user','reason=%75ser'),rejected+'#',rejected+'&extra=1',rejected+' '.repeat(4096),
      located.replace('ynxpsr1_','xynxpsr1_'),located.replace('reference&','reference&unknown=1&'),
      rejected.replace('result=rejected&reason=user_rejected','result=approved&approval=e30')])
      await read(raw,live,'RETURN_INVALID');
  });
  await t.test('reject stale, revoked, foreign and historical original data even with fresh digests', async () => {
    for (const patch of [{productId:'developer'}, {clientId:'ynx-developer-v1'},
      {applicationId:'com.ynxweb4.wallet.accountqa',bundleId:'com.ynxweb4.wallet.accountqa'},
      {platform:'ios'}, {callback:'ynxwallet://authorize'}, {deviceId:'OTHER-DEVICE'}, {revision:'2'},
      {networkId:'a'.repeat(64)}, {canonicalOwner:'0x'+'2'.repeat(40)}, {revokedAt:at.toISOString()},
      {registeredAt:new Date(+at+1).toISOString()}, {expiresAt:new Date(+at+1).toISOString()}])
      await read(rejected,syntax(patch),'RETURN_INVALID');
    for (const pending of [syntax({}, {}, clock),syntax({}, {},new Date(Date.now()+20000)),
      syntax({networkId:'b'.repeat(64)}),syntax({}, {deviceRegistrationRevision:'2'}),
      {...live,requestOriginal:' '+live.requestOriginal}, {...live,registrationOriginal:live.registrationOriginal+' '},
      {...live,requestDigest:'0'.repeat(64)}, {...live,account:'0x'+'9'.repeat(40)},
      {...syntax({networkId:'c'.repeat(64)}),networkId:'c'.repeat(64)}])
      await read(rejected,pending,'RETURN_INVALID');
  });
  await t.test('a changed Main epoch, owner or inactive registration invalidates the return',async () => {
    for (const assertCurrent of [()=>false, async()=>{}, ()=>{throw Error('revoked');}])
      await read(rejected,{...live,assertCurrent},'NOT_CURRENT');
    const pending = {...live};
    const task = read(rejected,pending,'NOT_CURRENT');
    pending.requestDigest = 'a'.repeat(64);
    await task;
    let epoch = 1;
    const task2 = read(located,{...live,assertCurrent(){if(epoch!==1)throw Error();}},'NOT_CURRENT');
    epoch += 2;
    await task2;
  });
  await t.test('server query requires the same original request and live daemon', async () => {
    const ref = await launcher.openOriginalDeviceV4ServerCurrentBeforeHost();
    const abort = Object.freeze({signal:new AbortController().signal});
    const expected = {networkId,canonicalOwner:account,account:ynxAddressFromEVM(account),
      sessionBinding:'0'.repeat(64),generation:'1',registrationId:r.deviceRegistrationId,
      revision:r.deviceRegistrationRevision,registrationDigest:r.deviceRegistrationDigest,
      ...Object.fromEntries(['productId','clientId','platform','applicationId','bundleId','packageId',
        'origin','callback','deviceId'].map(key=>[key,r[key]]))};
    const query = (patch={}, original=live, owner=ref) => current.readWalletRequestCurrentDATA(owner,
      canonicalJSON({...expected,...patch}),original.requestOriginal,original.requestDigest,abort);
    try {
      await assert.rejects(query({networkId:'a'.repeat(64)}),{code:'WALLET_CURRENT_SELECTION'});
      await assert.rejects(query({productId:'developer'}),{code:'WALLET_CURRENT_CLIENT_SCOPE'});
      await assert.rejects(query({deviceId:'OTHER-DEVICE'}),{code:'WALLET_CURRENT_REQUEST_CHANGED'});
      await assert.rejects(query({}, {...live,requestDigest:'0'.repeat(64)}),{code:'WALLET_CURRENT_REQUEST_CHANGED'});
      await assert.rejects(query({},syntax({}, {}, clock)),{code:'INVALID_EXPIRY'});
      await assert.rejects(query({},live,{}),{code:'DEVICE_V4_SERVER_CURRENT_STARTUP_REQUIRED'});
      await assert.rejects(query(),{code:'WALLET_CURRENT_NOT_SUPPLIED'});
    } finally {
      await launcher.closeOriginalDeviceV4ServerCurrentAfterHost(ref);
    }
    await assert.rejects(query(),{code:'WALLET_CURRENT_NOT_SUPPLIED'});
  });
  await t.test('the unchanged shipping registry does not accept candidate returns', async () => {
    writeFileSync(join(clientSDK,'product-session-registry.json'),file(join(context.sdk,'product-session-registry.json')));
    await read(rejected,live,'REGISTRY_UNAVAILABLE');
    assert.equal(sha(file(join(context.sdk,'product-session-registry.json'))),report.parentSHA256);
  });
});
