// Cross-version control. No key, approval, signature, issuer, listener, or
// editable selector. Only public enrollment DATA crosses the SDK boundary.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {existsSync} from 'node:fs';
import {sha,file,verifiedWalletReview} from '../../../commissioning/stage.mjs';
import {stamp,bytes,node} from '../../../native-registry/bootstrap/service-runtime/pins.mjs';
import {prepare} from '../../../native-registry/bootstrap/service-runtime/launch/prepare.mjs';
import {requestDATA} from '../issuer-input.mjs';
import {historicalPoint,verifyRetainedDATA} from '../read-issuer.mjs';
import {DEVICE,FINAL} from '../scope.mjs';
const [review,base,split,out]=process.argv.slice(2);
assert.equal(process.argv.length,6);
assert.ok(process.execArgv.includes('--no-addons'));
bytes(process.execPath,node);
const c=await verifiedWalletReview(review), canon=c.canonical;
bytes(join(base,'host.mjs'),'b871d5fdaee141410b203f79f48a0eb7139cebd4940d318fbe5356c979f175e2');
const release=join(base,'release');
assert.deepEqual(stamp(release),{files:10435,sha256:'ed7c601f3b5674219f1ef1b466e5d01523764baa2ab3a75a31a7b1768b4b0844'});
const sdk=join(release,'packages/wallet-auth');
const load=rel=>import(pathToFileURL(join(sdk,rel)));
const net='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f', at=1767300000000;
function packet(){
  const algorithmVersion='YNX-BATCH/v0.1',registrations={};
  for(const [i,role] of ['root','profile','current','subject'].entries()){
    const key=String(i+1),owner='0x'+key.repeat(40);
    registrations[role]=canon({algorithmVersion,owner,executionHeight:'8',ledgerNonce:'1',networkId:net,
      records:[{algorithmVersion,owner,pkA:key.repeat(5184),pkB:key.repeat(128),revision:'1',
        registeredAt:'2',activeFrom:'3',ledgerNonce:'1'}],enableAt:'1',enabled:true,
      policyVersion:'YNX-ACCOUNT-POLICY/v1',activeRevision:'1'});
  }
  const rootRaw=canon({networkId:net,algorithmVersion,purpose:DEVICE,version:2,rootId:'PUBLIC',
    rootOwner:JSON.parse(registrations.root).owner});
  return {version:1,mode:'enrollment',sdkDigest:c.inputs.stamp.digest,rootRaw,registrations,
    terms:{sourceId:'PUBLIC',currentStatePath:'/not-an-install',issuedAtMs:at,expiresAtMs:at+30000},
    policy:{rootDigest:sha(rootRaw),productId:'wallet',applicationId:'com.ynxweb4.wallet.macos',
      signatureContract:{purpose:DEVICE,enrollmentFrame:'PUBLIC-E',profileFrame:'PUBLIC-P',currentFrame:'PUBLIC-C'},
      endpoint:'https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current',spki:sha('PUBLIC')},
    node:{origin:'https://public.invalid',spki:sha('PUBLIC-N'),nativeChainId:'6423'},
    registrationWindow:{notBeforeMs:at,expiresAtMs:at+10000}};
}

test('real role host SDK accepts exact unsigned Wallet enrollment DATA and rejects policy widening',async()=>{
  const p=packet(), r=await requestDATA(c,p,at), {bodyRaw,review,bytes}=r.review;
  const policy={...p.policy,enrollmentDigest:sha(bodyRaw)};
  const {parsePQAccountAuthorization}=await load('src/pq-wallet-policy.js');
  const views=Object.fromEntries(Object.entries(p.registrations).map(([role,raw])=>{
    const value=JSON.parse(raw);
    return [role,parsePQAccountAuthorization(value,{owner:value.owner,nativeChainId:'6423',chainId:net})];
  }));
  const v=await load('native/original-auth-identity-source-v2-verifier.mjs');
  const inspect=b=>v.inspectOriginalProductDeviceV4IssuanceBodyDATA('enrollment',p.rootRaw,null,b,policy,views,at);
  assert.deepEqual(inspect(bodyRaw),{role:'enrollment',bodySHA256:review.bodySHA256,dataOnly:true,authorized:false,nativeAdmission:false});
  assert.deepEqual(bytes,v.encodeOriginalAuthSourceStatementV2('enrollment',policy.signatureContract.enrollmentFrame,r.binding,bodyRaw));
  assert.equal(sha(bytes),review.messageSHA256);
  assert.equal(review.decision,undefined);
  const body=JSON.parse(bodyRaw);
  for(const delta of [{productId:'developer'},{platform:'android'},{platform:'ios'},
    {applicationId:'com.ynxweb4.wallet'},{purpose:FINAL},{operations:['device.current','transfer']}])
      assert.throws(()=>inspect(canon({...body,...delta})));
  const {productPlatformBinding}=await load('src/product-session-registry.js');
  const registry=JSON.parse(file(join(sdk,'product-session-registry.json')));
  const mac=productPlatformBinding(registry,'wallet','macos');
  assert.equal(mac.applicationId,body.applicationId);
  assert.equal(mac.clientId,'ynx-wallet-macos-v1');
  assert.deepEqual(mac.scopes,['account:read']);
  for(const platform of ['android','ios']) assert.throws(()=>productPlatformBinding(registry,'wallet',platform));
  for(const extra of [{roleKeys:{}},{script:'untrusted'},{admittedSourceIssuance:[]},{host:'caller'}])
    await assert.rejects(requestDATA(c,{...p,...extra},at));
});

test('no caller can install a selector via normal role readers or open sealed material from DATA',async()=>{
  const api=await load('src/sealed-release.mjs');
  const selector=await load('src/original-auth-identity-source-current.js');
  const publicRequest=await requestDATA(c,packet(),at);
  for(const role of ['root','profile','current']) assert.throws(()=>selector.requireSealedSourceSelection(role,DEVICE),{code:'AUTH_SEALED_SELECTION_MISSING'});
  assert.equal(await selector.loadOriginalAuthSourceIssuanceService(publicRequest),null);
  assert.equal(await selector.loadOriginalAuthSourceCurrentService(publicRequest),null);
  assert.throws(()=>api.assertRoleCurrent(),{code:'ROLE_CUSTODY_NOT_BOUND'});
  assert.throws(()=>api.openSealedRole('root',DEVICE),{code:'ROLE_CUSTODY_NOT_BOUND'});
});

test('cold-read time is a historical intersection only. UNKNOWN never permits current use',async()=>{
  const p=packet(), window={notBeforeMs:at+2,expiresAtMs:at+4000};
  const t=historicalPoint(window,p,{issuedAtMs:at+1,expiresAtMs:at+100},window,at+50000);
  assert.equal(t,at+2);
  await assert.rejects(requestDATA(c,p,at+50000));
  const value=await verifyRetainedDATA(c,p,null,{state:'UNKNOWN'},t);
  assert.equal(value.state,'UNKNOWN');
  for(const field of ['admitted','authorized','current','maySign','deviceRegistered','transactionAuthorized'])
    assert.equal(value[field],false);
  assert.throws(()=>historicalPoint(window,p,{issuedAtMs:at,expiresAtMs:t},window,at+50000));
});

test('pinned independent launch reaches missing decision, not a stale source digest',async()=>{
  assert.ok(!existsSync(out));
  await assert.rejects(prepare(review,split,'device',undefined,undefined,out),{code:'CURRENT_INDEPENDENT_DECISION_REQUIRED'});
  assert.ok(!existsSync(out));
});
