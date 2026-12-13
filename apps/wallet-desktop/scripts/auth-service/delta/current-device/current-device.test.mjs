import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,symlinkSync,mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {verifiedWalletReview,sha} from '../../commissioning/stage.mjs';
import {reviewDATA,DEVICE,FINAL,deviceScopeDATA} from './scope.mjs';

const base=process.env.YNX_WALLET_REVIEW_STAGE;
assert.ok(base,'Pinned isolated build-nine/wallet-v4 stage required');
const c=await verifiedWalletReview(base);
const dir=mkdtempSync('/private/tmp/ynx-current-device-');
mkdirSync(join(dir,'node_modules/@ynx-chain'),{recursive:true});
symlinkSync(c.sdk,join(dir,'node_modules/@ynx-chain/wallet-auth'),'dir');
copyFileSync(new URL('live.mjs',import.meta.url),join(dir,'live.mjs'));
const live=await import(pathToFileURL(join(dir,'live.mjs')));
const net='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const sdk=await c.load('src/index.js');
const {PQ_SUITE}=await c.load('src/pq-wallet-contract.js');
const {inspectProductSessionDeviceRegistrationOriginalV4Data:registration}=await c.load('src/product-session-device-registration-v4.js');
const registry=JSON.parse(readFileSync(join(c.sdk,'product-session-registry.json')));
const client=sdk.productPlatformBinding(registry,'wallet','macos');
const now=Date.parse('2026-01-05T12:00:00.000Z');
const iso=x=>new Date(now+x).toISOString();
const raw=c.canonical;
const owner=i=>'0x'+String(i).repeat(40);
function snapshot(i,height='10'){
  const algorithmVersion='YNX-BATCH/v0.1';
  return raw({enabled:true,algorithmVersion,owner:owner(i),executionHeight:height,ledgerNonce:'1',
    records:[{algorithmVersion,owner:owner(i),pkA:String(i).repeat(5184),pkB:String(i).repeat(128),
      revision:'1',registeredAt:'2',activeFrom:'3',ledgerNonce:'1'}],
    policyVersion:'YNX-ACCOUNT-POLICY/v1',networkId:net,enableAt:'1',activeRevision:'1'});
}
function packet(){
  const rootRaw=raw({version:2,purpose:DEVICE,networkId:net,rootOwner:owner(1),algorithmVersion:'YNX-BATCH/v0.1',rootId:'public'});
  return {mode:'enrollment',version:1,sdkDigest:c.inputs.stamp.digest,rootRaw,
    policy:{rootDigest:sha(rootRaw),endpoint:'https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current',
      applicationId:client.applicationId,productId:'wallet',spki:sha('PUBLIC'),
      signatureContract:{purpose:DEVICE,enrollmentFrame:'PUBLIC-E',profileFrame:'PUBLIC-P',currentFrame:'PUBLIC-C'}},
    node:{origin:'https://public.invalid',nativeChainId:'6423',spki:sha('PUBLIC-N')},
    registrations:{root:snapshot(1),profile:snapshot(2),current:snapshot(3),subject:snapshot(4)},
    registrationWindow:{notBeforeMs:now,expiresAtMs:now+10000},
    terms:{sourceId:'PUBLIC',currentStatePath:'/not-used',issuedAtMs:now,expiresAtMs:now+30000}};
}
test('public role DATA yield only the exact existing SDK enrollment frame',async()=>{
  const input=packet(),v=await reviewDATA(c,input,now);
  assert.equal(v.identityIssued,false);assert.equal(v.current,false);
  assert.equal(v.review.decision,undefined);assert.equal(v.review.messageSHA256,sha(v.bytes));
  assert.deepEqual(JSON.parse(v.bodyRaw).operations,['device.current','device.http-proof']);
  assert.equal(v.review.owner,owner(1));
  const {encodeOriginalAuthSourceStatementV2:encode}=await c.load('native/original-auth-identity-source-v2-verifier.mjs');
  assert.deepEqual(v.bytes,encode('enrollment','PUBLIC-E',
    {networkId:net,owner:owner(1),keyVersion:'1',executionHeight:'10'},v.bodyRaw));
});
test('wrong graph, borrowed role, inactive window, invalid pin, unauthenticated current and mixed heights refuse',async()=>{
  for(const change of [r=>r.sdkDigest=sha('other'),r=>r.policy.productId='developer',
    r=>r.policy.signatureContract.purpose=FINAL,r=>r.node.spki='0'.repeat(64),
    r=>r.registrationWindow.expiresAtMs=now,r=>r.registrations.subject=snapshot(4,'9'),
    r=>r.registrations.profile=snapshot(1),r=>r.mode='current',r=>r.roleKeys={},
    r=>r.policy.signatureContract.profileFrame='PUBLIC-C']){
    const input=packet();change(input);await assert.rejects(reviewDATA(c,input,now));
  }
});
test('scope uses all original session and device fields, never a Final image binding',async()=>{
  const fields=Object.fromEntries(['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback'].map(k=>[k,client[k]]));
  const account=sdk.ynxAddressFromEVM(owner(4));
  const expected={...fields,deviceId:'PUBLIC-ONLY',networkId:net,canonicalOwner:owner(4),generation:'1',
    registrationId:'11111111-1111-4111-8111-111111111111',revision:'1'};
  const registrationOriginal=raw({...expected,version:'4',registeredAt:iso(-2000),expiresAt:iso(240000),
    revokedAt:null,pkA:'00'.repeat(2592),pkB:'00'.repeat(64)});
  const {registrationDigest}=registration(Buffer.from(registrationOriginal));
  const request=sdk.createProductSessionRequest(registry,{productId:'wallet',platform:'macos',deviceId:expected.deviceId,
    deviceAlgorithm:PQ_SUITE,deviceRegistrationId:expected.registrationId,deviceRegistrationRevision:'1',
    deviceRegistrationDigest:registrationDigest,nonce:'N'.repeat(32),state:'S'.repeat(32),purpose:'PUBLIC DATA',
    scopes:['account:read']},new Date(now-1000));
  const {purpose,...core}=request;
  const session={...core,account,accountAuthorization:{policyVersion:'YNX-ACCOUNT-POLICY/v1',
    algorithmVersion:'YNX-BATCH/v0.1',networkId:net,canonicalOwner:owner(4),revision:'1',registeredAt:'2',activeFrom:'3',
    pkA:'44'.repeat(2592),pkB:'44'.repeat(64)},approvalDigest:sha('PUBLIC syntax only'),
    requestDigest:sdk.productSessionRequestDigest(registry,request,new Date(now)),issuedAt:iso(0),expiresAt:iso(180000)};
  const sessionOriginal=raw({...session,sessionBinding:sdk.deriveProductSessionBindingV4Data(session)});
  const association={account,clientId:client.clientId,productId:'wallet',platform:'macos',applicationId:client.applicationId,deviceId:expected.deviceId};
  const selected={subjectOwner:owner(4),selection:{association,
    productSessionDeviceV4RegisteredFinalization:{registrationOriginal,expected:{...expected,registrationDigest,account}}}};
  const v=await deviceScopeDATA(c,selected,sessionOriginal,now,now,now+1000);
  assert.equal(v.scope.sessionOriginal,sessionOriginal);assert.equal(v.head,sha(raw(v.scope)));
  assert.equal(v.scope.context.purpose,'PRODUCT-SESSION-HTTP-PROOF');
  assert.equal(v.authorized,false);assert.equal(v.scope.runtimeImageBindingV1,undefined);
  await assert.rejects(deviceScopeDATA(c,selected,sessionOriginal,now,now,now+180001));
  await assert.rejects(deviceScopeDATA(c,selected,sessionOriginal+' ',now,now,now+1));
  selected.selection.association.deviceId='PUBLIC-OTHER';
  await assert.rejects(deviceScopeDATA(c,selected,sessionOriginal,now,now,now+1));
});
test('one route per digest, no generic/disguised request or unbranded owner',async()=>{
  const a=sha('PUBLIC Final'),b=sha('PUBLIC Device');
  const uri=x=>'/v1/auth-identity/source-current?profile='+x+'&nonce='+'A'.repeat(43);
  assert.equal(live.routeCurrentDATA(a,b,'GET',uri(a)),'final');
  assert.equal(live.routeCurrentDATA(a,b,'GET',uri(b)),'device');
  for(const u of [uri(sha('other')),uri(a)+'&profile='+b,uri(a).slice(0,-1)+'B',uri(a)+'#']){
    assert.throws(()=>live.routeCurrentDATA(a,b,'GET',u));
  }
  assert.throws(()=>live.routeCurrentDATA(a,a,'GET',uri(a)));
  assert.throws(()=>live.routeCurrentDATA(a,b,'POST',uri(b)));
  assert.throws(()=>live.openBoundCurrentRequest({},'device',a,b,'GET',uri(a)),{code:'DEVICE_ROUTE_MISMATCH'});
  assert.throws(()=>live.openBoundCurrentRequest({},'device',a,b,'GET',uri(b)),{code:'AUTH_SOURCE_CURRENT_SERVICE_NOT_CONFIGURED'});
  await assert.rejects(live.checkHeldDeviceOriginalDATA({},'{}',new AbortController().signal),
    {code:'PAIR_V4_ORIGINAL_SERVER_CURRENT_OWNER_REQUIRED'});
});
test('no independent release in this SDK and no fallback to Final for a device purpose',async()=>{
  const {inspectOriginalAuthRuntimeImageBindingV1DATA:inspect}=await c.load('native/original-auth-runtime-image-binding-v1.mjs');
  assert.throws(()=>inspect({},DEVICE),{code:'AUTH_RUNTIME_IMAGE_BINDING_V1_PURPOSE'});
  const {acquireOriginalProductSessionDeviceV4ServerCurrent:acquire}=await c.load('src/product-pair-session-v4-source.js');
  await assert.rejects(acquire(),{code:'PAIR_V4_SOURCE_NOT_CONFIGURED'});
  const {loadOriginalAuthSourceCurrentService:load}=await c.load('src/original-auth-identity-source-current.js');
  assert.equal(await load(),null);
});
test('unprivileged files cannot produce an operator request',()=>{
  const packetPath=join(dir,'public.json'),out=join(dir,'no-output');
  const b=raw(packet());writeFileSync(packetPath,b,{flag:'wx',mode:0o600});
  const r=spawnSync(process.execPath,['--no-addons',fileURLToPath(new URL('stage.mjs',import.meta.url)),base,
    packetPath,sha(b),out],{encoding:'utf8',timeout:30000,env:{PATH:process.env.PATH}});
  assert.equal(r.status,1);assert.equal(r.stdout,'');assert.equal(JSON.parse(r.stderr).code,'DEVICE_REVIEW_PARENT');
  assert.equal(existsSync(out),false);
});
test('a Final projection or an unsigned enrollment cannot substitute for a signed Device profile',async()=>{
  const r=packet();r.mode='profile';
  r.installed={node:r.node,policy:r.policy,registrations:r.registrations,binding:{},
    rootRaw:r.rootRaw,enrollmentRaw:'{}',profileRaw:'{}'};
  r.enrollmentRaw='{}';r.history={};
  await assert.rejects(reviewDATA(c,r,now),{code:'DEVICE_PURPOSE'});
  r.installed.rootRaw=raw({...JSON.parse(r.rootRaw),purpose:FINAL});
  r.installed.policy={...r.policy,rootDigest:sha(r.installed.rootRaw),enrollmentDigest:sha('{}'),
    signatureContract:{...r.policy.signatureContract,purpose:FINAL}};
  await assert.rejects(reviewDATA(c,r,now),{code:'AUTH_SOURCE_V2_SCHEMA'});
  r.installed.node={...r.node,spki:sha('unrelated original')};
  await assert.rejects(reviewDATA(c,r,now),{code:'DEVICE_FINAL_BINDING'});
});

test('same exact two-backend route map, independently pinned, no current without an SDK service',async()=>{
  const signedA=sha('PUBLIC A'),signedB=sha('PUBLIC B'),spki=sha('PUBLIC-SPKI');
  const time=Date.now();
  const map={version:'YNX-WALLET-DEVICE-ROUTES/v1',endpoint:'https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current',
    registryDigest:c.inputs.registryDigest,spki,issuedAtMs:time-500,expiresAtMs:time+30000,
    finalDigest:signedA,deviceDigest:signedB};
  const bytes=raw(map),bind=live.bindCurrentRoutesDATA;
  const selector=bind(bytes,sha(bytes),spki);
  const request=profile=>{
    const u=new URL(map.endpoint);u.searchParams.set('profile',profile);
    u.searchParams.set('nonce',Buffer.alloc(32,1).toString('base64url'));
    return {method:'GET',url:u.pathname+u.search};
  };
  for(const [role,digest] of [['final',signedA],['device',signedB]]){
    const req=request(digest);
    assert.equal(selector.select(req.method,req.url),role);
    await assert.rejects(selector.serve({},role,req,null),{code:'AUTH_SOURCE_CURRENT_SERVICE_NOT_CONFIGURED'});
    await assert.rejects(selector.serve({},role==='device'?'final':'device',req,null),{code:'DEVICE_ROUTE_MISMATCH'});
  }
  assert.throws(()=>bind(bytes,sha('unrelated'),spki),{code:'DEVICE_ROUTE_PIN'});
  assert.throws(()=>bind(bytes,sha(bytes),signedA),{code:'DEVICE_ROUTE_BINDING'});
  for(const diff of [{endpoint:'https://public.invalid'},{extra:'role'},{deviceDigest:signedA},
                    {expiresAtMs:time-1},{issuedAtMs:time+10000},{registryDigest:signedB}]){
    const rawMap=raw({...map,...diff});assert.throws(()=>bind(rawMap,sha(rawMap),spki));
  }
  selector.retire();
  assert.throws(()=>selector.select('GET',request(signedA).url),{code:'DEVICE_ROUTE_EXPIRED'});
});

test('private paired store observer refuses absent registration and never borrows an owner',async()=>{
  const signal=new AbortController().signal;
  await assert.rejects(live.observePairedDeviceOriginalDATA('{}',sha('other'),signal),{code:'DEVICE_PROFILE_PIN'});
  const aborted=AbortSignal.abort(new Error('public cancellation'));
  await assert.rejects(live.observePairedDeviceOriginalDATA('{}',sha('{}'),aborted),/public cancellation/);
  await assert.rejects(live.observePairedDeviceOriginalDATA('{}',sha('{}'),signal),{code:'PAIR_V4_SOURCE_NOT_CONFIGURED'});
});
