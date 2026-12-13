// Isolated PUBLIC syntax and private-store recovery checks. The registration
// data deliberately contains unusable public byte strings. No keys or claims
// are supplied to Auth. The store exercise uses only a new temp directory.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const selected=process.env.YNX_WALLET_MANAGEMENT_SDK||resolve(root,'../../packages/wallet-auth');
const base=realpathSync(selected);
const registryBytes=readFileSync(join(base,'product-session-registry.json'));
const v4=hash(registryBytes)==='5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6';
const sdk=await import(pathToFileURL(join(base,'src/index.js')));
const {canonicalJSON,deriveProductSessionBindingV4Data,productSessionRequestDigest,productPlatformBinding,
  createProductSessionRequest,ynxAddressFromEVM}=sdk;
const {PQ_SUITE}=await import(pathToFileURL(join(base,'src/pq-wallet-contract.js')));
const {inspectProductSessionDeviceRegistrationOriginalV4Data:registration}=await import(pathToFileURL(
  join(base,'src/product-session-device-registration-v4.js')));
const registry=JSON.parse(registryBytes);
const at=Date.parse('2026-01-31T12:00:00.000Z'),iso=n=>new Date(n).toISOString();
const networkId='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const owner='0x'+'11'.repeat(20),account=ynxAddressFromEVM(owner);
const operationId=hash('public revoke syntax');
function syntax(){
  const binding=productPlatformBinding(registry,'wallet','macos');
  const fields=Object.fromEntries(['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback'].map(k=>[k,binding[k]]));
  const record={...fields,version:'4',registrationId:'11111111-1111-4111-8111-111111111111',networkId,
    canonicalOwner:owner,deviceId:'PUBLIC-DATA-ONLY',generation:'1',revision:'1',pkA:'00'.repeat(2592),pkB:'00'.repeat(64),
    registeredAt:iso(at-2000),expiresAt:iso(at+240000),revokedAt:null};
  const registrationOriginal=canonicalJSON(record);
  const {registrationDigest}=registration(Buffer.from(registrationOriginal));
  const request=createProductSessionRequest(registry,{productId:'wallet',platform:'macos',deviceId:record.deviceId,
    deviceAlgorithm:PQ_SUITE,deviceRegistrationId:record.registrationId,deviceRegistrationRevision:record.revision,
    deviceRegistrationDigest:registrationDigest,nonce:'N'.repeat(32),state:'S'.repeat(32),purpose:'PUBLIC syntactic data',
    scopes:['account:read']},new Date(at-1000));
  const {purpose,...core}=request;
  const session={...core,account,accountAuthorization:{policyVersion:'YNX-ACCOUNT-POLICY/v1',
    algorithmVersion:'YNX-BATCH/v0.1',networkId,canonicalOwner:owner,revision:'1',registeredAt:'0',activeFrom:'1',
    pkA:'00'.repeat(2592),pkB:'00'.repeat(64)},approvalDigest:hash('PUBLIC unverified'),
    requestDigest:productSessionRequestDigest(registry,request,new Date(at)),issuedAt:iso(at),expiresAt:iso(at+180000)};
  const sessionBinding=deriveProductSessionBindingV4Data(session);
  return Object.freeze({requestOriginal:canonicalJSON(request),registrationOriginal,
    sessionOriginal:canonicalJSON({...session,sessionBinding}),operationId});
}
test('ordinary Wallet V4 management under the selected SDK, data only',async t=>{
  const dir=mkdtempSync('/private/tmp/ynx-v4-management-');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for(const file of ['src/wallet-v4-management.mjs','scripts/auth-service/delta/management/recover.mjs']){
    const dest=join(dir,file);mkdirSync(dirname(dest),{recursive:true});copyFileSync(join(root,file),dest);
  }
  mkdirSync(join(dir,'node_modules/@ynx-chain'),{recursive:true});
  symlinkSync(base,join(dir,'node_modules/@ynx-chain/wallet-auth'),'dir');
  const client=await import(pathToFileURL(join(dir,'src/wallet-v4-management.mjs')));
  const {readOriginalWalletRevocation,inspectManagementDeviceOriginDATA}=await import(pathToFileURL(join(dir,'scripts/auth-service/delta/management/recover.mjs')));
  let invoked=0;
  await assert.rejects(readOriginalWalletRevocation({owner:{recover(){invoked++;}}}),
    {code:'PAIR_V4_ORIGINAL_SOURCE_REQUIRED'});
  await assert.rejects(inspectManagementDeviceOriginDATA({owner:{deviceCurrent:{readCurrent(){invoked++;}}}}),
    {code:'PAIR_V4_ORIGINAL_SERVER_CURRENT_OWNER_REQUIRED'});
  assert.equal(invoked,0);
  await assert.rejects(client.prepareWalletRevocationDATA({operationId,signal:AbortSignal.abort()}),
    {code:'WALLET_V4_CONTEXT_REQUIRED'});
  if(!v4){
    assert.throws(()=>client.walletManagementTargetDATA({},at),{code:'WALLET_V4_REGISTRY_NOT_SUPPLIED'});
    return;
  }
  const input=syntax(),target=client.walletManagementTargetDATA(input,at);
  const session=JSON.parse(input.sessionOriginal),request=JSON.parse(input.requestOriginal);
  const {sessionBinding,deviceRegistrationId:registrationId}=session;
  assert.equal(target.revokeOriginal,canonicalJSON({account,operationId,request,registrationOriginal:input.registrationOriginal,sessionBinding}));
  assert.equal(target.recoverOriginal,canonicalJSON({account,operationId,request,registrationOriginal:input.registrationOriginal}));
  assert.equal(target.managementApproved,false);
  await t.test('only one canonical Wallet session can be selected',()=>{
    for(const changed of [{operationId:''},{operationId:operationId.toUpperCase()},
      {sessionOriginal:canonicalJSON({...session,sessionBinding:null})},
      {requestOriginal:canonicalJSON({...request,productId:'developer'})},
      {requestOriginal:canonicalJSON({...request,nonce:'Q'.repeat(32)})},
      {registrationOriginal:input.registrationOriginal+' '},{sessionOriginal:input.sessionOriginal+' '},
      {sessionOriginal:canonicalJSON({...session,account:ynxAddressFromEVM('0x'+'44'.repeat(20))})},
      {registrationOriginal:canonicalJSON({...JSON.parse(input.registrationOriginal),networkId:'00'.repeat(32)})},
      {operationId,authorized:true}])
      assert.throws(()=>client.walletManagementTargetDATA({...input,...changed},at));
    for(const time of [at-1,at+180000,at+300000])assert.throws(()=>client.walletManagementTargetDATA(input,time));
  });
  await t.test('same E5 as native formatter, no GET, no dummy signatures',()=>{
    const packet=client.walletManagementHTTPInputDATA(input,at);
    assert.equal(packet.authorized,false);assert.equal(packet.managementApproved,false);
    const proof=JSON.parse(packet.unsignedOriginal);
    assert.equal(proof.bodyDigest,hash(target.revokeOriginal));
    assert.equal(proof.sessionBinding,sessionBinding);assert.equal(proof.method,'POST');
    assert.equal(proof.path,'/v4/product-sessions/revoke');
    assert.equal(proof.expiresAt,iso(at+30000));
    const late=client.walletManagementHTTPInputDATA(input,at+179900);
    assert.equal(JSON.parse(late.unsignedOriginal).expiresAt,session.expiresAt);
    assert.throws(()=>client.inspectWalletManagementHTTPProofDATA(input,packet,'invalid',at));
    for(const changes of [{method:'GET',bodyDigest:hash('')},{path:'/v4/product-sessions/current'},{bodyDigest:hash('other')}])
      assert.throws(()=>client.inspectWalletManagementHTTPProofDATA(input,{...packet,unsignedOriginal:canonicalJSON({...proof,...changes})},'invalid',at),
        {code:'WALLET_V4_MANAGEMENT_TARGET'});
    const exe=join(dir,'public-frame');
    execFileSync('cc',['-std=c11','-Wall','-Wextra','-Werror',join(root,'native/product-device-v4-e5.c'),
      join(root,'native/v4-management/public-frame.c'),'-o',exe]);
    const original=Buffer.concat([Buffer.from(networkId,'hex'),Buffer.from(owner),Buffer.from(packet.unsignedOriginal)]);
    assert.equal(hash(execFileSync(exe,[],{input:original})),packet.messageSHA256);
  });
  await t.test('isolated issuer store reopens ENTERED as UNKNOWN without changing a byte',async()=>{
    const {openProductPairSessionV4Store}=await import(pathToFileURL(join(base,'src/product-pair-session-v4-store.js')));
    const path=join(dir,'isolated.sqlite'),config={path,namespace:'public-data'};
    const actor=hash('PUBLIC actor'),lookup={actor,operation:operationId};
    const result=record=>client.inspectWalletManagementRecoveryDATA(input,{recoverOnly:true,newSession:false,
      sourceAdmission:false,nativeAdmission:false,record},at);
    const first=openProductPairSessionV4Store(config);
    try{
      assert.equal(result(first.recover(lookup)).observation,'missing');
      first.reserve({...lookup,kind:'REVOKE',input:target.revokeOriginal,at});
    }finally{first.close();}
    const second=openProductPairSessionV4Store(config);
    try{
      const before=hash(readFileSync(path)),record=second.recover(lookup);
      assert.equal(record.phase,'UNKNOWN');
      const state=result(record);
      assert.equal(state.outcomeUnknown,true);assert.equal(state.retryAuthorized,false);
      assert.equal(state.authorized,false);assert.throws(()=>second.recover({...lookup,actor:'0'.repeat(64)}));
      assert.equal(hash(readFileSync(path)),before);
      const data={...record,phase:'COMMITTED',original:canonicalJSON({sessionBinding,registrationId,revoked:true})};
      assert.equal(result(data).observation,'matching-committed-record');
      assert.equal(result(data).managementApproved,false);
      for(const changed of [{input:target.recoverOriginal},{input:target.revokeOriginal+' '},{phase:'UNKNOWN'},
          {original:canonicalJSON({registrationId,sessionBinding:null,revoked:true})},{original:null}])
        assert.throws(()=>result({...data,...changed}));
    }finally{second.close();}
  });
});
