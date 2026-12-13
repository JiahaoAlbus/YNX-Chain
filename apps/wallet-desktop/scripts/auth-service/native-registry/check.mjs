import assert from 'node:assert/strict';
import {dirname,join} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import {verifiedStage,verifiedWalletReview} from '../commissioning/stage.mjs';
import {prepareFirstEnrollment} from './prepare.mjs';
import {captureRegistration,compareCurrent} from './live.mjs';
export async function testRegistry(wallet){
const [stage,phase,origin,spki,network,path]=process.argv.slice(2);
const c=await (wallet?verifiedWalletReview:verifiedStage)(stage);
const owners=JSON.parse(readFileSync(path,'utf8'));
const node={origin,spki,nativeChainId:'6423'};
assert.equal(new URL(origin).hostname,'127.0.0.1');
const {fetchOriginalNativeAuthorization:fetchAccount}=await c.load('native/original-ide-auth-proof-dispatch.mjs');
const value=await fetchAccount(node,owners[0].owner);
assert.equal(value.owner,owners[0].owner);
assert.equal(value.source,'authoritative_producer');
assert.equal(value.checkpointStatus,'durable');
const read=(ps=owners,binding=node)=>compareCurrent(c,binding,network,ps);
let result;
if(phase==='active'||phase==='reopened'){
  const now=Date.now();
  const request={version:1,sdkDigest:c.inputs.stamp.digest,node,networkId:network,
    roles:Object.fromEntries(['root','profile','current','subject'].map((k,i)=>[k,owners[i]])),
    purpose:'product-session-device-registered-finalization-source-v4',rootId:'UNSIGNED-QA',
    signatureContract:{purpose:'product-session-device-registered-finalization-source-v4',
      enrollmentFrame:'TEST-NO-AUTHORITY/ENROLLMENT',profileFrame:'TEST-NO-AUTHORITY/PROFILE',
      currentFrame:'TEST-NO-AUTHORITY/CURRENT'},
    sourceId:'UNSIGNED-QA',applicationId:'com.ynxweb4.developer.testnetpreview',productId:'developer',
    currentStatePath:'/UNAPPROVED/test-only',spki,issuedAtMs:now-1000,expiresAtMs:now+20000};
  if(wallet){
    await assert.rejects(prepareFirstEnrollment(c,request,now),{code:'REGISTRY_SCOPE'});
    request.productId='wallet';request.applicationId='com.ynxweb4.wallet.macos';
    await assert.rejects(prepareFirstEnrollment(c,{...request,applicationId:'com.ynxweb4.wallet.accountqa'},now),{code:'REGISTRY_SCOPE'});
    await assert.rejects(prepareFirstEnrollment(c,{...request,purpose:'product-session-device-http-binary-source-v5'},now),{code:'REGISTRY_CLIENT_BINDING'});
  }else await assert.rejects(prepareFirstEnrollment(c,{...request,productId:'wallet'},now),{code:'REGISTRY_SCOPE'});
  await assert.rejects(prepareFirstEnrollment(c,{...request,signatureContract:{...request.signatureContract,
    purpose:'wrong'}},now),{code:'REGISTRY_SIGNATURE_SCOPE'});
  const {capture:data,root,enrollment,message,review,subjectFingerprint}=await prepareFirstEnrollment(c,request,now);
  const {createHash}=await import('node:crypto');
  const subject=owners[3];
  const expected=createHash('sha256').update(c.canonical({kind:'YNX_WALLET_PQ_PUBLIC_PROPOSAL/v1',
    protocolVersion:'YNX-BATCH/v0.1',suite:'ML-DSA-87+SHA3-512/AND/SLH-DSA-SHA2-256f+SHA-512',
    networkId:network,nativeChainId:'6423',owner:subject.owner,pkA:subject.pkA,pkB:subject.pkB})).digest('hex');
  assert.equal(subjectFingerprint,expected);
  assert.equal(review.purpose,'AUTH-SOURCE-ENROLLMENT');
  assert.equal(review.owner,owners[0].owner);
  assert.equal(review.keyVersion,'1');
  assert.ok(message.length>0);
  assert.ok(!Object.hasOwn(review,'decision'));
  assert.equal(JSON.parse(root).rootOwner,owners[0].owner);
  const body=JSON.parse(enrollment);
  assert.equal(body.productId,request.productId);assert.equal(body.applicationId,request.applicationId);
  assert.equal(body.registryDigest,c.inputs.registryDigest);
  if(wallet)console.log(JSON.stringify({applicationId:body.applicationId,registryDigest:body.registryDigest,
    sdkDigest:c.inputs.stamp.digest,reviewMessage:review.messageSHA256,approved:false}));
  assert.equal(JSON.parse(enrollment).profileOwner,owners[1].owner);
  assert.deepEqual(JSON.parse(enrollment).operations,['device.registered-finalize']);
  assert.equal(data.consensusFinality,false);
  assert.equal(data.checkpoint.integrity,value.checkpointIntegrity);
  assert.deepEqual(Object.values(data.policies).map(raw=>JSON.parse(raw).owner),owners.map(v=>v.owner));
  await assert.rejects(captureRegistration(c,node,network,owners,{...data.checkpoint,integrity:'0'.repeat(64)}),
    {code:'REGISTRY_CHECKPOINT_CHANGED'});
  assert.equal(data.authorized,false);
  assert.equal(data.checkpoint.executionHeight,'3');
  assert.equal(value.committedPQSigningEnabled,true);
  if(phase==='active'){
    writeFileSync(join(dirname(path),'cold.json'),JSON.stringify(data.checkpoint),{mode:0o600,flag:'wx'});
    await assert.rejects(compareCurrent(c,node,'1'.repeat(64),owners),{code:'REGISTRY_SCOPE'});
    const swapped=structuredClone(owners);
    [swapped[0].pkB,swapped[1].pkB]=[swapped[1].pkB,swapped[0].pkB];
    await assert.rejects(read(swapped),{code:'REGISTRY_PAIR'});
    await assert.rejects(read(owners,{...node,spki:'1'.repeat(64)}),{code:'AUTH_IDENTITY_NATIVE_NODE_PIN_MISMATCH'});
  }else{
    const prior=JSON.parse(readFileSync(join(dirname(path),'cold.json'),'utf8'));
    for(const key of ['network','blockHash','committedHeight','publicDigest','executionHeight'])
      assert.equal(prior[key],data.checkpoint[key]);
    // Native devnet rewrites savedAt on open. A future byte-stable snapshot
    // would still require a new read and a match on the entire selection.
    await assert.rejects(captureRegistration(c,node,network,owners,prior),{code:'REGISTRY_CHECKPOINT_CHANGED'});
    if(prior.integrity!==data.checkpoint.integrity)
      await assert.rejects(captureRegistration(c,node,network,owners,{...data.checkpoint,integrity:prior.integrity}),
        {code:'REGISTRY_CHECKPOINT_CHANGED'});
  }
  result='matched';
}else{
  assert.ok(['pending','revoking','revoked'].includes(phase));
  await assert.rejects(read(),{code:'PAIR_V4_COMMITTED_NODE_REQUIRED'});
  result='refused';
}
console.log(JSON.stringify({phase,result,network,committedHeight:value.committedHeight,
  block:value.committedBlockHash,checkpoint:value.checkpointIntegrity,
  committed:value.committedAuthorizationStatus,next:value.authorizationStatus,
  roleGranted:false,deviceRegistered:false}));
}
if(import.meta.main)await testRegistry(false);
