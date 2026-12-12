import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {DesktopKeyLifecycle} from '../src/key-lifecycle.mjs';
import {PasswordWalletVault} from '../src/password-wallet-vault.mjs';
import {DesktopWalletAuthority,MemoryPermissionStore,isOriginalPQTransactionReviewBorrow} from '../src/desktop-wallet-authority.mjs';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import * as keys from '@ynx-chain/wallet-auth/pq-wallet-key-backup';
import * as backup from '@ynx-chain/wallet-auth/pq-wallet-backup';
import * as contract from '@ynx-chain/wallet-auth/pq-wallet-contract';
import {pqPublicBindingToRegistrationKeys} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {parsePQAccountAuthorization} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {encodePQNativeAction,decodePQNativeAction} from '@ynx-chain/wallet-auth/pq-native-action';
import {captureCometPolicyObservation} from '../src/original-policy-supplier/comet-projection.mjs';
import {encodeObservedPolicyOriginal} from '../src/original-policy-supplier/operator-policy-original.mjs';
import {registerHooks} from 'node:module';
import {createPUBLICPeer} from './wallet-pq-typed-auth-peer.fixture.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {gunzipSync} from 'node:zlib';
import {captureWalletPQConnection} from '../src/wallet-pq-connection-contract.mjs';
import {PQ_DEPLOYMENT_MATERIAL_PINS} from '../src/features/pq-transaction/contract-deployment-material-pins.mjs';
import {WalletConnectRequestInbox} from '../src/walletconnect-request-inbox.mjs';
import {runInNewContext} from 'node:vm';
import {createPQTransactionSubmission} from '../src/features/pq-transaction/submission.mjs';
import {inspectPQReviewedTypedTransportOriginal} from '../src/features/pq-transaction/typed-action-reviewed-transport.mjs';
const hooks=registerHooks({resolve(specifier,context,next){return specifier==='electron'?{url:new URL('./wallet-pq-typed-auth-peer.fixture.mjs',import.meta.url).href,shortCircuit:true}:next(specifier,context)}});
const realFactory=await import('../src/original-policy-supplier/transaction-permission.mjs');hooks.deregister();
const SDK=Object.freeze({...keys,...backup,...contract}),PASSWORD='synthetic-typed-authority-QA-only';
const input=JSON.parse(readFileSync(new URL('../src/features/pq-transaction/fixtures/typed-action-public-inputs.json',import.meta.url))).rows.find(row=>row.kind==='resource_delegation_create');
// These resources model Auth boundaries, NOT real IPC/Root approval. Real SDK,
// Main private borrow, encrypted synthetic vault and protected journal execute.
async function fixture(t,{permission=true,afterComplete,actualFactory=false,broadcast=false,wireController=false,latePostLock=false,onSettled=()=>{},onPolicyClose,nativeAvailable=true,legacyPolicy=false}={}){
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-typed-authority-')),lifecycle=new DesktopKeyLifecycle();lifecycle.setFocused(true);
 const filePath=path.join(directory,'vault.json'),vault=new PasswordWalletVault({filePath,authorization:lifecycle,pqSDK:SDK,randomSecret:()=> '1'.padStart(64,'0')});lifecycle.authorizer=vault.authorizer();
 t.after(async()=>{lifecycle.lock();await fs.rm(directory,{recursive:true,force:true});});
 await lifecycle.custody(g=>vault.setup({password:PASSWORD,confirmation:PASSWORD},g));await lifecycle.unlock({password:PASSWORD});
 const status=await lifecycle.run(()=>vault.createAccount());lifecycle.setAccount(status.account);await lifecycle.unlock({password:PASSWORD});
 const handle=await keys.createPQWalletKeyHandle({chainId:input.chainId,owner:status.account}),binding=keys.readPQWalletKeyPublic(handle);t.after(()=>keys.destroyPQWalletKeyHandle(handle));
 await lifecycle.run(()=>vault.savePQKeys({handle,publicBinding:binding,operationId:'synthetic-existing-pair'}));
 const pair=pqPublicBindingToRegistrationKeys(binding),authorization=parsePQAccountAuthorization({owner:status.account,executionHeight:'9007199254740993',ledgerNonce:'9007199254740993',algorithmVersion:'YNX-BATCH/v0.1',enabled:true,policyVersion:'YNX-ACCOUNT-POLICY/v1',networkId:input.chainId,enableAt:'10',activeRevision:'1',records:[{algorithmVersion:pair.algorithmVersion,owner:status.account,pkA:pair.pkA,pkB:pair.pkB,revision:'1',registeredAt:'10',activeFrom:'11',ledgerNonce:'1'}]},{chainId:input.chainId,nativeChainId:'6423',owner:status.account});
 const policyText=JSON.stringify({version:'YNX-ACCOUNT-POLICY/v1',networkId:input.chainId,enableAt:'10',records:authorization.records}),policyBytes=Buffer.from(policyText);
 const observation=captureCometPolicyObservation({kind:'comet-node-observed-app-state/v1',source:'comet-rpc',recordsView:'committed',committedHeight:(BigInt(authorization.executionHeight)-1n).toString(),committedAppHash:'ab'.repeat(32),independentFinality:false},authorization);
 const view=Object.freeze({version:legacyPolicy?'YNX-WALLET-TRANSACTION-POLICY/v1':'YNX-WALLET-TRANSACTION-POLICY/v3',networkId:input.chainId,nativeChainId:'6423',canonicalOwner:status.account,authorization,observedAt:new Date(Date.now()-1000).toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),...(legacyPolicy?{}:{observation,originalPolicy:encodeObservedPolicyOriginal(policyText,authorization)})});
 const counts={source:0,sign:0,close:0,permission:0,complete:0,posts:0,portable:0,native:0};let request,completion;const policyResources=new WeakSet();
 const source=async r=>{counts.source++;assert.equal(r.operation,'typed-action');assert.equal(r.owner,status.account);let retired=false;const resource={assertCurrent(){if(retired)throw Error('QA_RETIRED');},readOriginal(){return view;},copyOriginalPolicyBytes(){return Buffer.from(policyBytes);},async recheck(){},retire(){retired=true;},async join(){},async close(){counts.close++;await onPolicyClose?.();}};policyResources.add(resource);return resource;};
 // PUBLIC Native boundary double only: the real Main never requests a JS
 // handle. Ephemeral SDK keys produce verifiable member bytes for this test.
 vault.withPQKeys=()=>{counts.portable++;throw Error('PORTABLE_TYPED_SIGNER_MUST_NOT_RUN');};
 vault.assertPQNativeTransactionAvailable=()=>{if(!nativeAvailable)throw Object.assign(Error('PQ_NATIVE_MATCHED_BINDING_REQUIRED'),{code:'PQ_NATIVE_MATCHED_BINDING_REQUIRED'});};
 vault.withPQNativeTransaction=async(expected,operands,capture,permission)=>{
  permission.assert();counts.native++;assert.equal(expected.owner,status.account);assert.deepEqual(operands.policyOriginal,policyBytes);assert.equal(operands.keyVersion,authorization.activeRevision);assert.equal(operands.executionHeight,authorization.executionHeight);
  const action=decodePQNativeAction(operands.messageOriginal);counts.sign++;const member=keys.signPQWalletNativeAction(handle,action,authorization);capture(Object.freeze({member}));permission.assert();return {member};
 };

 const capsule=Object.freeze({testOnly:true}),recognized=new WeakSet();
 const permissionSource=async(r,c,borrow)=>{
  counts.permission++;assert.equal(c,capsule);assert.equal(isOriginalPQTransactionReviewBorrow(borrow),true);assert.deepEqual(borrow.readOriginal().request,r);request=r;
  assert.deepEqual(Object.keys(r).sort(),['action','purpose','memberCount','memberIndex','networkId','nativeChainId','account','operationId','origin','typedAction','requestDigest','policyRevision','pair','reviewExecutionHeight','executionHeight','expiresAt'].sort());
  assert.equal(r.requestDigest,createHash('sha256').update(encodePQNativeAction(r.typedAction)).digest('hex'));assert.equal(r.purpose,'TX-BATCH');assert.equal(r.memberCount,1);assert.equal(r.memberIndex,0);assert.equal(Object.hasOwn(r,'transportHash'),false);
  const auth={assertCurrent(){borrow.assertCurrent();},async recheck(){await borrow.recheck();},enterSign(){borrow.enterOriginal('sign');},complete(result){counts.complete++;completion=result;borrow.completeOriginal(result);borrow.assertCompletedCurrent(result);afterComplete?.(lifecycle);},async close(){borrow.retire();await borrow.close();}};recognized.add(auth);return auth;
 };
 const store=new FileTransactionIntentStore({filePath:path.join(directory,'journal.json')});let execute;
 if(wireController){
  const context=new AsyncLocalStorage(),controller=createPQTransactionSubmission({intentStore:store,networkId:input.chainId,isOriginalWalletTransactionPermission:realFactory.isOriginalWalletTransactionPermission,
   acquireOriginalWalletTransactionPermission:request=>{const selected=context.getStore();assert.equal(selected.selected,false);assert.equal(JSON.stringify(selected.request),JSON.stringify(request));selected.selected=true;return realFactory.acquireOriginalWalletTransactionPermission(request,selected.capsule,selected.borrow)},
   transport:{async submitTypedAction(review,raw,original,assertCurrent){
    assertCurrent();counts.posts++;const local=inspectPQReviewedTypedTransportOriginal(review,raw,original),progress=await new FileTransactionIntentStore({filePath:path.join(directory,'journal.json')}).readPQProgress(status.account,original.transportHash,()=>{});assert.equal(progress.status,'submission-unknown');
    const view={type:local.action.kind,status:'committed',committed:true,source:'comet-rpc',nativeTransactionHash:local.memberHash,abciTransactionHash:local.transportHash,wire:Buffer.from(local.member).toString('base64'),transport:Buffer.from(raw).toString('base64'),executionHeight:(BigInt(local.executionHeight)+1n).toString(),cometIndex:0,from:status.account,to:local.action.payload.beneficiary,amount:local.action.payload.amountYNXT,fee:local.action.fee,nonce:local.action.nonce,effects:{synthetic:true},readbackUrl:'/transactions/pq/actions/originals/'+local.memberHash,abciReadbackUrl:'/transactions/pq/actions/'+local.transportHash};
    if(latePostLock)lifecycle.setFocused(false);
    return{method:'POST',requestPath:'/transactions/pq/actions/broadcast',status:200,contentType:'application/json',cacheControl:'no-store',body:Buffer.from(JSON.stringify(view))};
   }}});
  const main=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8'),start=main.indexOf('async function executeOriginalPQBroadcast('),end=main.indexOf('\nlet nativeWallet;',start);
  execute=runInNewContext(main.slice(start,end)+';executeOriginalPQBroadcast;',{pqBroadcastApprovalContext:context,pqTransactionSubmission:controller,retireUnusedOriginalWalletTransactionApproval:realFactory.retireUnusedOriginalWalletTransactionApproval});
 }
 const authority=new DesktopWalletAuthority({onPQReviewSettled:onSettled,vault,permissions:new MemoryPermissionStore(),transactionSender:{submissions:{intentStore:store}},pqPolicySource:source,pqPolicyRecognized:v=>policyResources.has(v),pqNetworkId:input.chainId,...(wireController?{pqBroadcastSource:execute}:broadcast?{pqBroadcastSource:async()=>{throw Error('QA_SENDER_MUST_NOT_ENTER_WITHOUT_APPROVAL')}}:{}),...(permission?{pqTransactionPermissionSource:actualFactory?realFactory.acquireOriginalWalletTransactionPermission:permissionSource,pqTransactionPermissionRecognized:actualFactory?realFactory.isOriginalWalletTransactionPermission:v=>recognized.has(v)}:{})});
 t.after(()=>authority.shutdownPQReviews());
 return {directory,filePath,lifecycle,vault,authority,store,counts,capsule,capsuleFor:(id,action='sign')=>realFactory.captureOriginalWalletTransactionApprovalIPC(createPUBLICPeer(new URL('../src/index.html',import.meta.url).href),id,action),account:status.account,get request(){return request},get completion(){return completion},action:{kind:input.kind,fee:input.fee,payload:{...input.payload,provider:status.account}}};
}
test('typed Main normal pending review and synthetic SDK sign retain both original hashes without submission',async t=>{
 const f=await fixture(t),before=await fs.readFile(f.filePath,'utf8'),response=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));
 assert.equal(response.request.method,'ynx_signPQNativeAction');assert.equal(f.authority.isPendingPQTransactionReview(response.request.id),true);assert.equal(f.counts.sign,0);
 const result=await f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule));assert.equal(result.result.submitted,false);
 const [record]=await f.store.readPQOriginals(f.account,()=>{});assert.equal(record.kind,'pq-typed-action');assert.equal(record.hash,f.completion.transportHash);assert.equal(record.typed.memberHash,f.completion.memberHash);assert.equal(f.request.typedAction.nonce,'9007199254740994');
 assert.equal(record.typed.reviewSnapshot.executionHeight,'9007199254740993');assert.equal(await fs.readFile(f.filePath,'utf8'),before);assert.equal(f.counts.sign,1);assert.equal(f.counts.complete,1);
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule)));assert.equal(f.counts.sign,1);
});
test('typed sign cannot fall back when original Auth transaction factory is missing',async t=>{
 const f=await fixture(t,{permission:false}),response=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule)),e=>e.data?.code==='PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED');assert.equal(f.counts.sign,0);assert.equal(await f.store.unresolvedPreparation(f.account),null);
});
test('typed lock after completion retains original member and no duplicate signature',async t=>{
 const f=await fixture(t,{afterComplete:l=>l.lock()}),response=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule)));const held=f.store.localOriginal(f.account);
 assert.ok(held.pqMemberData.length>0);assert.equal(held.pq.hash,f.completion.transportHash);assert.equal(held.pq.typed.memberHash,f.completion.memberHash);assert.equal(f.counts.sign,1);
 await f.lifecycle.unlock({password:PASSWORD});await assert.rejects(f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule)));assert.equal(f.counts.sign,1);
 await f.lifecycle.run(()=>f.store.saveOriginal(f.account,held.pq.hash,()=>f.lifecycle.current().assert()));assert.equal((await f.store.readPQOriginals(f.account,()=>{}))[0].wire,held.pq.wire);
});
test('typed cancel and absent classic witness never enter keys or accept renderer authority fields',async t=>{
 const f=await fixture(t);let getter=false;
 for(const extra of [{owner:f.account},{nonce:'1'},{get networkId(){getter=true;return input.chainId}}]){
  const candidate=Object.defineProperties({...f.action},Object.getOwnPropertyDescriptors(extra));
  await assert.rejects(f.lifecycle.run(()=>f.authority.requestPQTypedAction(candidate)));
 }
 assert.equal(getter,false);
 for(const kind of ['stake_delegate','stake_unbond','stake_withdraw'])await assert.rejects(f.lifecycle.run(()=>f.authority.requestPQTypedAction({...f.action,kind})),e=>e.data?.code==='PQ_TYPED_CLASSIC_ORIGINALS_NOT_SUPPLIED');
 await assert.rejects(f.lifecycle.run(()=>f.authority.requestPQTypedAction({...f.action,kind:'contract_deploy'})),e=>e.data?.code==='PQ_TYPED_DEPLOYMENT_MATERIAL_NOT_SUPPLIED');
 assert.equal(f.counts.source,0);const response=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));assert.throws(()=>f.authority.reject(response.request.id));await f.authority.shutdownPQReviews();assert.equal(f.counts.sign,0);assert.equal(await f.store.unresolvedPreparation(f.account),null);
});
function goDeploymentFixture(){
 const generations=JSON.parse(gunzipSync(readFileSync(new URL('../src/features/pq-transaction/fixtures/deployment-material-generations.json.gz',import.meta.url)),{maxOutputLength:1<<20})),pin=PQ_DEPLOYMENT_MATERIAL_PINS[0],row=generations.rows[2].contracts.find(c=>c.name===pin.name),files=row.files;
 return {source:Buffer.from(files['request-source.txt'].base64,'base64').toString('utf8'),payload:{name:pin.name,sourceHash:pin.sourceHash,deployedBytecodeHash:pin.deployedBytecodeHash,compilerConfigHash:pin.compilerConfigHash,constructorArgs:['7'],value:'0'},files:[{role:'artifactFile',bytes:files['artifact.json'].base64},{role:'buildInfoFile',bytes:files['build-info.json'].base64}]};
}
test('Main deployment review captures compiler materials before custody and retains complete signed original',async t=>{
 const f=await fixture(t),publicData=goDeploymentFixture();
 const material=Object.fromEntries(publicData.files.filter(x=>x.role!=='source').map(x=>[x.role,Buffer.from(x.bytes,'base64')]));
 const action={kind:'contract_deploy',fee:'10',payload:publicData.payload,deployment:{source:publicData.source,material}};
 const response=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(action));
 assert.equal(f.counts.sign,0);assert.equal(response.request.review.deployment.compilerMaterialValidationRequired,true);
 const expected=createHash('sha256').update(material.artifactFile).digest('hex');assert.equal(response.request.review.deployment.artifactFile.sha256,expected);
 material.artifactFile.fill(0);
 await f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule));
 const [record]=await new FileTransactionIntentStore({filePath:path.join(f.directory,'journal.json')}).readPQOriginals(f.account,()=>{});
 const network={chainId:input.chainId,nativeChainId:'6423',owner:f.account};
 const read=inspectPQReviewedTypedTransportOriginal(record.typed.review,Buffer.from(record.wire,'base64url'),{reviewSnapshot:parsePQAccountAuthorization(record.typed.reviewSnapshot,network),signingSnapshot:parsePQAccountAuthorization(record.typed.signingSnapshot,network),selectedBinding:{account:f.account,networkId:input.chainId},memberHash:record.typed.memberHash,transportHash:record.hash});
 assert.equal(createHash('sha256').update(read.material.artifactFile).digest('hex'),expected);assert.equal(read.source,publicData.source);assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule)));assert.equal(f.counts.sign,1);
});
test('deployment material capacity and focus-loss refuse before synthetic signing or reservation',async t=>{
 const f=await fixture(t),data=goDeploymentFixture();
 const material=Object.fromEntries(data.files.filter(x=>x.role!=='source').map(x=>[x.role,Buffer.from(x.bytes,'base64')]));
 const action={kind:'contract_deploy',fee:'10',payload:data.payload,deployment:{source:data.source,material}};
 await assert.rejects(f.lifecycle.run(()=>f.authority.requestPQTypedAction({...action,deployment:{source:data.source,material:{...material,buildInfoFile:Buffer.alloc(200000,65)}}})),e=>e.data?.code==='PQ_TYPED_ORIGINAL_CAPACITY');
 assert.equal(f.counts.sign,0);assert.equal(await f.store.unresolvedPreparation(f.account),null);
 const response=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(action));f.lifecycle.setFocused(false);f.lifecycle.setFocused(true);
 await f.lifecycle.unlock({password:PASSWORD});
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule)));
 assert.equal(f.counts.sign,0);assert.equal(f.counts.posts,0);assert.equal(await f.store.unresolvedPreparation(f.account),null);
});
function connectedDeployment(f){
 const data=goDeploymentFixture();
 return {version:1,account:f.account,action:{kind:'contract_deploy',fee:'10',payload:data.payload,deployment:{source:data.source,material:Object.fromEntries(data.files.filter(x=>x.role!=='source').map(x=>[x.role,x.bytes]))}}};
}
test('connected UNKNOWN retains the original request association across restart without another signing attempt',async t=>{
 const f=await fixture(t,{afterComplete:l=>l.lock()}),origin='https://ide.example';
 await f.lifecycle.run(()=>f.authority.approveOrigin(origin,f.account));
 const connect=key=>captureWalletPQConnection({origin,account:f.account,sessionBinding:'PUBLIC original session',requestKey:key,assertCurrent(){}});
 const original=connect('PUBLIC original request'),originalHash=createHash('sha256').update('PUBLIC original request').digest('hex');
 const pending=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractAction',params:[connectedDeployment(f)]},original));
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(pending.request.id,f.capsule)));assert.equal(f.counts.sign,1);
 const coldStore=new FileTransactionIntentStore({filePath:path.join(f.directory,'journal.json')}),marker=await coldStore.unresolvedPreparation(f.account);
 assert.equal(marker.intent.initiator.requestKeyHash,originalHash);
 await f.lifecycle.unlock({password:PASSWORD});
 const cold=new DesktopWalletAuthority({vault:f.vault,permissions:f.authority.permissions,transactionSender:{submissions:{intentStore:coldStore}},pqNetworkId:input.chainId});
 const response=await f.lifecycle.run(()=>cold.request({origin,method:'ynx_getPQContractOriginal',params:[{version:1,account:f.account,originalRequestKeyHash:originalHash,refresh:false}]},connect('PUBLIC new read')));
 assert.equal(response.result.status,'signing-result-unknown');assert.equal(response.result.operationId,pending.request.id);assert.equal(response.result.canRetry,false);assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);
 const query=(ref,refresh=false)=>({origin,method:'ynx_getPQContractOriginal',params:[{version:1,account:f.account,originalRequestKeyHash:ref,refresh}]});
 assert.equal((await f.lifecycle.run(()=>cold.request(query(originalHash,true),connect('PUBLIC refreshed read')))).result.status,'signing-result-unknown');
 const byOperation={origin,method:'ynx_getPQContractOriginal',params:[{version:1,account:f.account,operationId:pending.request.id,refresh:false}]};
 assert.equal((await f.lifecycle.run(()=>cold.request(byOperation,connect('PUBLIC operation read')))).result.status,'signing-result-unknown');
 await assert.rejects(f.lifecycle.run(()=>cold.request(query('ff'.repeat(32)),connect('PUBLIC wrong request'))),e=>e.data?.code==='PQ_CONNECTION_ORIGINAL_REQUIRED');
 const other='https://other.example';await f.lifecycle.run(()=>f.authority.approveOrigin(other,f.account));
 const otherConnection=captureWalletPQConnection({origin:other,account:f.account,sessionBinding:'PUBLIC another session',requestKey:'PUBLIC another read',assertCurrent(){}});
 await assert.rejects(f.lifecycle.run(()=>cold.request({...query(originalHash),origin:other},otherConnection)),e=>e.data?.code==='PQ_CONNECTION_ORIGINAL_REQUIRED');
 await assert.rejects(f.lifecycle.run(()=>cold.request({origin,method:'ynx_preparePQContractBroadcast',params:[{version:1,account:f.account,operationId:pending.request.id}]},connect('PUBLIC no broadcast'))),e=>e.data?.code==='PQ_CONNECTION_ORIGINAL_REQUIRED');
 assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);
 await cold.shutdownPQReviews();
});
test('connected original lookup remains consistent when original saves between journal reads',async t=>{
 const f=await fixture(t,{afterComplete:l=>l.lock()}),origin='https://ide.example';await f.lifecycle.run(()=>f.authority.approveOrigin(origin,f.account));
 const connect=key=>captureWalletPQConnection({origin,account:f.account,sessionBinding:'PUBLIC session',requestKey:key,assertCurrent(){}});
 const pending=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractAction',params:[connectedDeployment(f)]},connect('original')));
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(pending.request.id,f.capsule)));const held=f.store.localOriginal(f.account);assert.ok(held.pq);
 await f.lifecycle.unlock({password:PASSWORD});let moved=false;
 const move=async()=>{if(!moved){moved=true;await f.store.saveOriginal(f.account,held.pq.hash,()=>{});}};
 const read=f.store.readPQOriginals.bind(f.store);f.store.readPQOriginals=async(...args)=>{const data=await read(...args);await move();return data;};
 if(typeof f.store.readPQConnectionState==='function'){const snapshot=f.store.readPQConnectionState.bind(f.store);f.store.readPQConnectionState=async(...args)=>{const data=await snapshot(...args);await move();return data;};}
 const result=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_getPQContractOriginal',params:[{version:1,account:f.account,operationId:pending.request.id,refresh:false}]},connect('read')));
 assert.equal(result.result.operationId,pending.request.id);assert.equal(result.result.status,'signing-result-unknown');assert.equal(moved,true);assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);
 const saved=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_getPQContractOriginal',params:[{version:1,account:f.account,operationId:pending.request.id,refresh:false}]},connect('read again')));
 assert.equal(saved.result.status,'signed-unsubmitted');assert.equal(saved.result.transportHash,held.pq.hash);assert.equal(f.counts.sign,1);
});
test('connected replay stays blocked if UNKNOWN becomes a saved original during the read',async t=>{
 const f=await fixture(t,{afterComplete:l=>l.lock()}),origin='https://ide.example';await f.lifecycle.run(()=>f.authority.approveOrigin(origin,f.account));
 const connection=captureWalletPQConnection({origin,account:f.account,sessionBinding:'PUBLIC session',requestKey:'original',assertCurrent(){}}),input={origin,method:'ynx_preparePQContractAction',params:[connectedDeployment(f)]};
 const pending=await f.lifecycle.run(()=>f.authority.request(input,connection));await assert.rejects(f.lifecycle.run(()=>f.authority.approve(pending.request.id,f.capsule)));
 const held=f.store.localOriginal(f.account);await f.lifecycle.unlock({password:PASSWORD});let moved=false;const read=f.store.readPQConnectionState.bind(f.store);
 f.store.readPQConnectionState=async(...args)=>{const state=await read(...args);if(!moved){moved=true;await f.store.saveOriginal(f.account,held.pq.hash,()=>{});}return state;};
 await assert.rejects(f.lifecycle.run(()=>f.authority.request(input,connection)),e=>e.data?.code==='PQ_CONNECTION_ORIGINAL_RECONCILE_REQUIRED');
 assert.equal(moved,true);assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);
});
test('connected original snapshot is not disclosed after origin permission is revoked during read',async t=>{
 const f=await fixture(t,{afterComplete:l=>l.lock()}),origin='https://ide.example';await f.lifecycle.run(()=>f.authority.approveOrigin(origin,f.account));
 const connection=key=>captureWalletPQConnection({origin,account:f.account,sessionBinding:'PUBLIC session',requestKey:key,assertCurrent(){}});
 const pending=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractAction',params:[connectedDeployment(f)]},connection('original')));
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(pending.request.id,f.capsule)));await f.lifecycle.unlock({password:PASSWORD});
 let release,enter;const waiting=new Promise(r=>enter=r),gate=new Promise(r=>release=r),read=f.store.readPQConnectionState.bind(f.store);
 f.store.readPQConnectionState=async(...args)=>{const state=await read(...args);enter();await gate;return state;};
 const request=f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_getPQContractOriginal',params:[{version:1,account:f.account,operationId:pending.request.id,refresh:false}]},connection('read')));
 await waiting;await f.authority.revokeOrigin(origin);release();await assert.rejects(request);assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);
});
test('legacy UNKNOWN without DApp identity never guesses request ownership',async t=>{
 const f=await fixture(t,{afterComplete:l=>l.lock()}),origin='https://ide.example';await f.lifecycle.run(()=>f.authority.approveOrigin(origin,f.account));
 const connection=key=>captureWalletPQConnection({origin,account:f.account,sessionBinding:'PUBLIC session',requestKey:key,assertCurrent(){}});
 const pending=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractAction',params:[connectedDeployment(f)]},connection('original')));
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(pending.request.id,f.capsule)));
 const file=path.join(f.directory,'journal.json'),state=JSON.parse(await fs.readFile(file,'utf8'));delete state.preparations[0].intent.initiator;await fs.writeFile(file,JSON.stringify(state),{mode:0o600});
 const coldStore=new FileTransactionIntentStore({filePath:file});await f.lifecycle.unlock({password:PASSWORD});
 const cold=new DesktopWalletAuthority({vault:f.vault,permissions:f.authority.permissions,transactionSender:{submissions:{intentStore:coldStore}},pqNetworkId:input.chainId});
 await assert.rejects(f.lifecycle.run(()=>cold.request({origin,method:'ynx_getPQContractOriginal',params:[{version:1,account:f.account,operationId:pending.request.id,refresh:false}]},connection('read'))),e=>e.data?.code==='PQ_CONNECTION_ORIGINAL_REQUIRED');
 await assert.rejects(coldStore.assertNoPreparation(f.account),e=>e.data?.code==='TRANSACTION_SIGNING_RESULT_UNKNOWN');assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);await cold.shutdownPQReviews();
});
test('connected marker binds initiator to captured original; a different request stays UNKNOWN',async t=>{
 const f=await fixture(t),origin='https://ide.example';await f.lifecycle.run(()=>f.authority.approveOrigin(origin,f.account));
 const connection=captureWalletPQConnection({origin,account:f.account,sessionBinding:'PUBLIC original session',requestKey:'PUBLIC original request',assertCurrent(){}});
 const pending=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractAction',params:[connectedDeployment(f)]},connection));
 const capture=f.store.capturePQTypedMember.bind(f.store);f.store.capturePQTypedMember=(account,member,archive)=>capture(account,member,{...archive,initiator:{...archive.initiator,requestKeyHash:'ff'.repeat(32)}});
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(pending.request.id,f.capsule)));assert.equal(f.counts.sign,1);
 assert.ok(f.store.localOriginal(f.account).pqMemberUnverified);assert.equal((await f.store.unresolvedPreparation(f.account)).intent.initiator.requestKeyHash,createHash('sha256').update('PUBLIC original request').digest('hex'));
 assert.equal((await f.store.readPQOriginals(f.account,()=>{})).length,0);assert.equal(f.counts.posts,0);
});
test('connected contract pending requires explicit Wallet approval; cold original query is origin scoped and UNKNOWN read only',async t=>{
 const f=await fixture(t,{broadcast:true}),origin='https://ide.example';let live=true;
 await f.lifecycle.run(()=>f.authority.approveOrigin(origin,f.account));
 const connect=(requestKey,from=origin)=>captureWalletPQConnection({origin:from,account:f.account,sessionBinding:'PUBLIC approved original namespace',requestKey,assertCurrent(){if(!live)throw Error('SESSION_ENDED')}});
 const connection=connect('same-original-request'),input={origin,method:'ynx_preparePQContractAction',params:[connectedDeployment(f)]};
 await assert.rejects(f.lifecycle.run(()=>f.authority.request(input)),e=>e.data?.code==='PQ_CONNECTION_SOURCE_REQUIRED');
 const response=await f.lifecycle.run(()=>f.authority.request(input,connection));assert.equal(response.request.origin,origin);assert.equal(response.request.review.initiatorOrigin,origin);assert.equal(f.counts.sign,0);
 const signed=await f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule));assert.equal(f.counts.sign,1);assert.equal(signed.result.operationId,response.request.id);assert.match(signed.result.memberHash,/^0x[a-f0-9]{64}$/);assert.equal(signed.result.hash,signed.result.transportHash);
 const [saved]=await new FileTransactionIntentStore({filePath:path.join(f.directory,'journal.json')}).readPQOriginals(f.account,()=>{});assert.equal(saved.version,3);assert.equal(saved.typed.initiator.origin,origin);
 await assert.rejects(f.lifecycle.run(()=>f.authority.request(input,connection)),e=>e.data?.code==='PQ_CONNECTION_ORIGINAL_RECONCILE_REQUIRED');
 await f.store.beginPQSubmission(f.account,saved.hash,()=>{}); // Fault boundary only: no POST is performed.
 const query={origin,method:'ynx_getPQContractOriginal',params:[{version:1,account:f.account,operationId:saved.operationId,refresh:false}]};
 const result=await f.lifecycle.run(()=>f.authority.request(query,connect('new-read-request')));
 assert.equal(result.result.status,'submission-unknown');assert.equal(result.result.queryOnly,true);assert.equal(result.result.canRetry,false);assert.equal(result.result.transportHash,saved.hash);assert.equal(result.result.memberHash,saved.typed.memberHash);assert.equal(Object.hasOwn(result.result,'wire'),false);
 const recovery=await f.lifecycle.run(()=>f.authority.request({...query,params:[{version:1,account:f.account,originalRequestKeyHash:saved.typed.initiator.requestKeyHash,refresh:false}]},connect('reopen-after-lost-response')));
 assert.equal(recovery.result.operationId,saved.operationId);assert.equal(recovery.result.status,'submission-unknown');
 // A fresh Authority has neither the old inbox nor its old signing/broadcast
 // suppliers. A newly authenticated same-origin session can still query the
 // exact protected original by its OLD request hash, never re-enter effects.
 const coldStore=new FileTransactionIntentStore({filePath:path.join(f.directory,'journal.json')}),coldAuthority=new DesktopWalletAuthority({vault:f.vault,permissions:f.authority.permissions,transactionSender:{submissions:{intentStore:coldStore}},pqNetworkId:saved.typed.review.action.chainId});
 const freshConnection=captureWalletPQConnection({origin,account:f.account,sessionBinding:'PUBLIC fresh authenticated namespace after close',requestKey:JSON.stringify(['new-topic-after-reopen',93]),assertCurrent(){}});
 const cold=await f.lifecycle.run(()=>coldAuthority.request({...query,params:[{version:1,account:f.account,originalRequestKeyHash:saved.typed.initiator.requestKeyHash,refresh:false}]},freshConnection));
 assert.equal(cold.result.operationId,saved.operationId);assert.equal(cold.result.transportHash,saved.hash);assert.equal(cold.result.memberHash,saved.typed.memberHash);assert.equal(cold.result.status,'submission-unknown');assert.equal(cold.result.queryOnly,true);assert.equal(cold.result.canRetry,false);assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);await coldAuthority.shutdownPQReviews();
 f.authority.transactionSender.submissions.checkPQ=async()=>{throw Error('PUBLIC_OFFLINE')};
 await assert.rejects(f.lifecycle.run(()=>f.authority.request({...query,params:[{...query.params[0],refresh:true}]},connect('offline-read-request'))),/PUBLIC_OFFLINE/);
 assert.equal((await f.store.readPQProgress(f.account,saved.hash,()=>{})).status,'submission-unknown');
 const other='https://other.example';await f.lifecycle.run(()=>f.authority.approveOrigin(other,f.account));
 await assert.rejects(f.lifecycle.run(()=>f.authority.request({...query,origin:other},connect('other-read-request',other))),e=>e.data?.code==='PQ_CONNECTION_ORIGINAL_REQUIRED');
 await assert.rejects(f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractBroadcast',params:[{version:1,account:f.account,operationId:saved.operationId}]},connect('new-broadcast-request'))),e=>e.data?.code==='PQ_TRANSACTION_ALREADY_ENTERED');
 assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);
});
test('connected original query reports only the finality in the protected cold typed history',async t=>{
 // PUBLIC synthetic archive: validates journal/projection only, not a Host,
 // producer, blockchain proof or real consensus outcome.
 const f=await fixture(t),origin='https://ide.example';await f.lifecycle.run(()=>f.authority.approveOrigin(origin,f.account));
 const conn=key=>captureWalletPQConnection({origin,account:f.account,sessionBinding:'PUBLIC session',requestKey:key,assertCurrent(){}});
 const pending=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractAction',params:[connectedDeployment(f)]},conn('original')));
 await f.lifecycle.run(()=>f.authority.approve(pending.request.id,f.capsule));
 const [original]=await f.store.readPQOriginals(f.account,()=>{}),{row}=await import('./helpers/pq-host-export.mjs');
 const get={origin,method:'ynx_getPQContractOriginal',params:[{version:1,account:f.account,operationId:original.operationId,refresh:false}]};
 const before=await f.lifecycle.run(()=>f.authority.request(get,conn('before proof')));assert.equal(before.result.status,'signed-unsubmitted');assert.equal(before.result.consensusFinality,false);
 const {preparePQFinalityOriginal}=await import('../src/wallet-pq-finality-original.mjs');
 const checked=preparePQFinalityOriginal(original,{account:f.account,networkId:original.typed.networkId});
 assert.equal('0x'+createHash('sha256').update(checked.nativeWire).digest('hex'),original.typed.memberHash);assert.equal('0x'+createHash('sha256').update(checked.request.body).digest('hex'),original.hash);
 const {randomUUID,randomBytes,createCipheriv,createDecipheriv}=await import('node:crypto');
 const {parsePQFinalityRecord,pqFinalityRecordGeneration}=await import('../src/wallet-pq-finality-record.mjs');
 const {parsePQFinalityTerminalData,pqFinalityHistoryCore}=await import('../src/wallet-pq-finality-terminal.mjs');
 const {createPQFinalityHistoryProtection}=await import('../src/wallet-pq-finality-history-protection.mjs');
 const key=randomBytes(32),protection=createPQFinalityHistoryProtection({isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=> 'PUBLIC_TEST_ONLY',encryptString:text=>{const nonce=randomBytes(12),c=createCipheriv('aes-256-gcm',key,nonce),body=Buffer.concat([c.update(text,'utf8'),c.final()]);return Buffer.concat([nonce,c.getAuthTag(),body]);},decryptString:bytes=>{const d=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));d.setAuthTag(bytes.subarray(12,28));return Buffer.concat([d.update(bytes.subarray(28)),d.final()]).toString('utf8');}});
 const target={block:row.expectedTransaction.block,successor:row.expectedTransaction.successor,index:row.expectedTransaction.index};
 const refs={},kinds={context:'host-context',stdin:'verifier-stdin',stdout:'verifier-stdout',stderr:'verifier-stderr',manifest:'verifier-result'};for(const [name,kind] of Object.entries(kinds))refs[name]={eventId:randomUUID(),attemptId:randomUUID(),kind,bytes:1,sha256:createHash('sha256').update(name).digest('hex')};
 const observation={account:f.account,operationId:original.operationId,kind:original.kind,transactionType:'pq_action',nativeTransactionHash:original.typed.memberHash,abciTransactionHash:original.hash,executionHeight:target.block.headerHeight,cometIndex:Number(target.index),status:'verifier-result-data',verifierCode:'VERIFIED_TRANSACTION_DATA',reportedOutcome:'succeeded',reportedExecutionSuccessful:true,executionCode:'0',proofVerification:'result-data-only',independentFinality:false,consensusFinality:false,nativeGrant:false,canRetry:false,clearsOriginal:false};
 const record=parsePQFinalityRecord({version:1,account:f.account,hash:original.hash,operationId:original.operationId,networkId:original.typed.networkId,target,observation,references:refs,storageCause:null},original);
 const {originalPQVerifierReceipt}=await import('../src/wallet-pq-runtime-component.mjs');
 const finality=parsePQFinalityTerminalData({version:1,record,generation:pqFinalityRecordGeneration(record),host:{sourceId:'PUBLIC-ONLY',epoch:'1',sourceFingerprint:'a'.repeat(64),sourceSha256:'b'.repeat(64),lifecycleSha256:'c'.repeat(64),contextSha256:refs.context.sha256},verifier:originalPQVerifierReceipt,status:'finalized-succeeded',nativeGrant:false},original);
 const core={version:1,original,progress:null,finality,storageCause:null,previousSeal:null},history={...core,seal:protection.seal(core)};
 assert.deepEqual(pqFinalityHistoryCore(history),core);
 const file=path.join(f.directory,'journal.json'),state=JSON.parse(await fs.readFile(file,'utf8'));state.schemaVersion=12;state.pqOriginals=[];state.pqProgress=[];state.pqHistory=[history];state.pqFinalityObservations=[record];await fs.writeFile(file,JSON.stringify(state),{mode:0o600});
 const coldStore=new FileTransactionIntentStore({filePath:file,finalityProtection:protection});assert.equal((await coldStore.readPQProgress(f.account,original.hash,()=>{})).consensusFinality,true);
 const cold=new DesktopWalletAuthority({vault:f.vault,permissions:f.authority.permissions,transactionSender:{submissions:{intentStore:coldStore}},pqNetworkId:original.typed.networkId});
 const result=await f.lifecycle.run(()=>cold.request({origin,method:'ynx_getPQContractOriginal',params:[{version:1,account:f.account,operationId:original.operationId,refresh:false}]},conn('read')));
 assert.equal(result.result.status,'finalized-succeeded');assert.equal(result.result.consensusFinality,true);assert.equal(result.result.canRetry,false);assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);
 const refreshed=await f.lifecycle.run(()=>cold.request({...get,params:[{...get.params[0],refresh:true}]},conn('refresh archived')));
 assert.equal(refreshed.result.status,'finalized-succeeded');assert.equal(refreshed.result.consensusFinality,true);assert.equal(refreshed.result.observation,null);
 let remoteReads=0;cold.transactionSender.submissions.checkPQ=async()=>{remoteReads++;throw Error('PUBLIC_NETWORK_MUST_NOT_RUN_FOR_TERMINAL')};
 assert.equal((await f.lifecycle.run(()=>cold.request({...get,params:[{...get.params[0],refresh:true}]},conn('refresh with reader')))).result.status,'finalized-succeeded');assert.equal(remoteReads,0);
 const rejectedRecord=parsePQFinalityRecord({...record,observation:{...observation,verifierCode:'VERIFIED_TRANSACTION_REJECTED_DATA',reportedOutcome:'rejected',reportedExecutionSuccessful:false,executionCode:'7'}},original);
 const rejectedFinality=parsePQFinalityTerminalData({...finality,record:rejectedRecord,generation:pqFinalityRecordGeneration(rejectedRecord),status:'finalized-rejected'},original);
 const rejectedCore={...core,finality:rejectedFinality};state.pqHistory=[{...rejectedCore,seal:protection.seal(rejectedCore)}];state.pqFinalityObservations=[rejectedRecord];await fs.writeFile(file,JSON.stringify(state),{mode:0o600});
 const rejected=await f.lifecycle.run(()=>cold.request({...get,params:[{...get.params[0],refresh:true}]},conn('read rejected')));assert.equal(rejected.result.status,'finalized-rejected');assert.equal(rejected.result.consensusFinality,true);assert.equal(rejected.result.canRetry,false);assert.equal(rejected.result.observation,null);assert.equal(remoteReads,0);await cold.shutdownPQReviews();
 const altered=JSON.parse(await fs.readFile(file,'utf8'));altered.pqHistory[0].seal=Buffer.from('PUBLIC invalid seal').toString('base64');await fs.writeFile(file,JSON.stringify(altered),{mode:0o600});
 await assert.rejects(coldStore.readPQProgress(f.account,original.hash,()=>{}));assert.equal(f.counts.posts,0);
});
test('connected contract disconnect and account permission revocation invalidate pending before key entry',async t=>{
 for(const cause of ['disconnect','revoke']){
  const f=await fixture(t),origin='https://ide.example';let live=true;
  await f.lifecycle.run(()=>f.authority.approveOrigin(origin,f.account));
  const connection=captureWalletPQConnection({origin,account:f.account,sessionBinding:'PUBLIC original namespace',requestKey:cause,assertCurrent(){if(!live)throw Error('SESSION_ENDED')}});
  const response=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractAction',params:[connectedDeployment(f)]},connection));
  if(cause==='disconnect')live=false;else await f.authority.revokeOrigin(origin);
  await assert.rejects(f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule)));
  assert.equal(f.counts.sign,0);assert.equal(f.counts.posts,0);assert.equal(await f.store.unresolvedPreparation(f.account),null);
 }
});
test('connected contract call uses a separate original broadcast review and cancellation never posts',async t=>{
 const f=await fixture(t,{actualFactory:true,broadcast:true}),origin='https://ide.example';
 await f.lifecycle.run(()=>f.authority.approveOrigin(origin,f.account));
 const connect=key=>captureWalletPQConnection({origin,account:f.account,sessionBinding:'PUBLIC exact contract-call session',requestKey:key,assertCurrent(){}});
 const action=JSON.parse(readFileSync(new URL('../src/features/pq-transaction/fixtures/typed-action-public-inputs.json',import.meta.url))).rows.find(x=>x.kind==='contract_execute');
 const sign=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractAction',params:[{version:1,account:f.account,action:{kind:action.kind,fee:action.fee,payload:action.payload}}]},connect('original-call')));
 const signed=await f.lifecycle.run(()=>f.authority.approve(sign.request.id,f.capsuleFor(sign.request.id)));
 const broadcast=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractBroadcast',params:[{version:1,account:f.account,operationId:signed.result.operationId}]},connect('original-call-broadcast')));
 assert.notEqual(broadcast.request.id,sign.request.id);assert.equal(broadcast.request.origin,origin);assert.equal(broadcast.request.method,'ynx_broadcastPQNativeAction');assert.equal(broadcast.request.review.hash,signed.result.transportHash);
 assert.throws(()=>f.authority.reject(broadcast.request.id));assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);
});
test('qualified deployment reaches distinct original broadcast review, while unknown materials refuse before keys',async t=>{
 const f=await fixture(t,{actualFactory:true,broadcast:true}),origin='https://ide.example';
 await f.lifecycle.run(()=>f.authority.approveOrigin(origin,f.account));
 const connect=key=>captureWalletPQConnection({origin,account:f.account,sessionBinding:'PUBLIC exact deployment session',requestKey:key,assertCurrent(){}});
 const changed=connectedDeployment(f);changed.action.deployment.material.buildInfoFile=Buffer.from('{}').toString('base64');
 await assert.rejects(f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractAction',params:[changed]},connect('wrong-compiler'))),e=>e.code==='PQ_TYPED_CONTRACT_MATERIAL_UNAVAILABLE');
 assert.equal(f.counts.sign,0);assert.equal(await f.store.unresolvedPreparation(f.account),null);
 const pending=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractAction',params:[connectedDeployment(f)]},connect('qualified-deploy')));
 const signed=await f.lifecycle.run(()=>f.authority.approve(pending.request.id,f.capsuleFor(pending.request.id)));
 const broadcast=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractBroadcast',params:[{version:1,account:f.account,operationId:signed.result.operationId}]},connect('qualified-deploy-broadcast')));
 assert.equal(broadcast.request.method,'ynx_broadcastPQNativeAction');assert.equal(broadcast.request.review.typedAction.kind,'contract_deploy');assert.notEqual(broadcast.request.id,pending.request.id);assert.equal(broadcast.request.review.hash,signed.result.transportHash);
 assert.throws(()=>f.authority.reject(broadcast.request.id));assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);
});
test('both exact inbox-sized Go materials traverse normal64KiB inbox and Main independent sign/broadcast reviews',async t=>{
 const rows=JSON.parse(gunzipSync(readFileSync(new URL('../src/features/pq-transaction/fixtures/deployment-material-wallet-inbox.json.gz',import.meta.url)),{maxOutputLength:1<<20})).rows;
 for(const row of rows){
  const f=await fixture(t,{actualFactory:true,broadcast:true}),origin='https://ide.example',inbox=new WalletConnectRequestInbox({schedule:()=>({unref(){}}),unschedule(){}}),data=new Map();
  await inbox.start({getItem:async key=>data.get(key)??null,setItem:async(key,value)=>{data.set(key,structuredClone(value))}});
  await f.lifecycle.run(()=>f.authority.approveOrigin(origin,f.account));
  const p=row.pin,action={kind:'contract_deploy',fee:'10',payload:{name:p.name,sourceHash:p.sourceHash,deployedBytecodeHash:p.deployedBytecodeHash,compilerConfigHash:p.compilerConfigHash,constructorArgs:['1'],value:'0'},deployment:{source:Buffer.from(row.files['request-source.txt'].base64,'base64').toString('utf8'),material:{artifactFile:row.files['artifact.json'].base64,buildInfoFile:row.files['build-info.json'].base64}}};
  const queued=(method,params,id)=>{const event={topic:'PUBLIC-inbox-topic',id,params:{chainId:'eip155:6423',request:{method,params}}},authorized={origin,method,params,sessionBinding:'PUBLIC original namespace'};assert(Buffer.byteLength(JSON.stringify(event))<65536);const {entry}=inbox.accept(event,authorized,f.account);assert.ok(entry);const token=captureWalletPQConnection({origin,account:f.account,sessionBinding:entry.sessionBinding,requestKey:entry.key,assertCurrent:()=>inbox.assertLive(entry)});return{entry,token,input:{origin,method,params}}};
  const sign=queued('ynx_preparePQContractAction',[{version:1,account:f.account,action}],1);await inbox.persist();
  const review=await f.lifecycle.run(()=>f.authority.request(sign.input,sign.token));inbox.stage(sign.entry,review.request.id);assert.equal(f.counts.sign,0);
  await f.lifecycle.run(()=>inbox.markDecided(sign.entry,()=>f.lifecycle.current().assert()));
  const signed=await f.lifecycle.run(()=>f.authority.approve(review.request.id,f.capsuleFor(review.request.id)));inbox.finish(sign.entry.key);
  const original=(await new FileTransactionIntentStore({filePath:path.join(f.directory,'journal.json')}).readPQOriginals(f.account,()=>{}))[0];assert.equal(original.hash,signed.result.transportHash);assert.equal(original.typed.review.action.payload.name,row.name);
  const send=queued('ynx_preparePQContractBroadcast',[{version:1,account:f.account,operationId:signed.result.operationId}],2);
  const broadcast=await f.lifecycle.run(()=>f.authority.request(send.input,send.token));assert.notEqual(broadcast.request.id,review.request.id);assert.equal(broadcast.request.review.hash,original.hash);assert.equal(broadcast.request.review.typedAction.kind,'contract_deploy');
  assert.throws(()=>f.authority.reject(broadcast.request.id));inbox.finish(send.entry.key);assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);
 }
});
test('old large ERC20 compiler output remains rejected by unchanged normal inbox before any Main approval',()=>{
 const old=JSON.parse(gunzipSync(readFileSync(new URL('../src/features/pq-transaction/fixtures/deployment-material-generations.json.gz',import.meta.url)),{maxOutputLength:1<<20})).rows[2].contracts.find(x=>x.name==='SampleYNXTCompatibleERC20'),pin=PQ_DEPLOYMENT_MATERIAL_PINS.find(x=>x.name===old.name),account='0x'+'aa'.repeat(20);
 const params=[{version:1,account,action:{kind:'contract_deploy',fee:'10',payload:{name:pin.name,sourceHash:pin.sourceHash,deployedBytecodeHash:pin.deployedBytecodeHash,compilerConfigHash:pin.compilerConfigHash,constructorArgs:['1'],value:'0'},deployment:{source:Buffer.from(old.files['request-source.txt'].base64,'base64').toString('utf8'),material:{artifactFile:old.files['artifact.json'].base64,buildInfoFile:old.files['build-info.json'].base64}}}}];
 assert.equal(Buffer.byteLength(JSON.stringify(params)),75135);
 const inbox=new WalletConnectRequestInbox();assert.throws(()=>inbox.accept({topic:'PUBLIC-old-topic',id:1,params:{chainId:'eip155:6423',request:{method:'ynx_preparePQContractAction',params}}},{origin:'https://ide.example',sessionBinding:'PUBLIC'},account),e=>e.data?.code==='WALLETCONNECT_REQUEST_TOO_LARGE');assert.equal(inbox.pending().length,0);
});
test('connection ending after synthetic sign preserves the v3 original and never repeats the signature',async t=>{
 let live=true;const f=await fixture(t,{afterComplete:()=>{live=false}}),origin='https://ide.example';
 await f.lifecycle.run(()=>f.authority.approveOrigin(origin,f.account));
 const token=captureWalletPQConnection({origin,account:f.account,sessionBinding:'PUBLIC exact original session',requestKey:'late-disconnect',assertCurrent(){if(!live)throw Error('PUBLIC_LATE_DISCONNECT')}});
 const response=await f.lifecycle.run(()=>f.authority.request({origin,method:'ynx_preparePQContractAction',params:[connectedDeployment(f)]},token));
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule)),/PUBLIC_LATE_DISCONNECT/);
 const held=f.store.localOriginal(f.account);assert.equal(held.pq.version,3);assert.equal(held.pq.typed.initiator.origin,origin);assert.ok(held.pqMemberData.length>0);assert.equal(f.counts.sign,1);
 await f.lifecycle.run(()=>f.store.saveOriginal(f.account,held.pq.hash,()=>f.lifecycle.current().assert()));
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule)));assert.equal(f.counts.sign,1);assert.equal(f.counts.posts,0);
 assert.equal((await new FileTransactionIntentStore({filePath:path.join(f.directory,'journal.json')}).readPQOriginals(f.account,()=>{}))[0].hash,held.pq.hash);
});
test('actual Auth factory and typed kernel consume actual Main private borrow and SDK sign once (PUBLIC Electron only)',async t=>{
 const f=await fixture(t,{actualFactory:true}),response=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action)),capsule=f.capsuleFor(response.request.id);
 const result=await f.lifecycle.run(()=>f.authority.approve(response.request.id,capsule));assert.equal(result.result.submitted,false);assert.equal(result.result.confirmed,false);assert.equal(f.counts.sign,1);
 const [record]=await f.store.readPQOriginals(f.account,()=>{});assert.equal(record.operationId,response.request.id);assert.equal(record.typed.review.action.kind,f.action.kind);assert.equal(record.hash,result.result.hash);
 const cold=new FileTransactionIntentStore({filePath:path.join(f.directory,'journal.json')});assert.deepEqual((await cold.readPQOriginals(f.account,()=>{}))[0],record);
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(response.request.id,capsule)));assert.equal(f.counts.sign,1);
});
test('typed review remains invalid after focus-loss lock and re-unlock, before any signer or reservation',async t=>{
 const f=await fixture(t,{actualFactory:true}),response=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));
 f.lifecycle.setFocused(false);f.lifecycle.setFocused(true);await f.lifecycle.unlock({password:PASSWORD});
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsuleFor(response.request.id))));
 assert.equal(f.counts.sign,0);assert.equal(await f.store.unresolvedPreparation(f.account),null);assert.equal(f.store.localOriginal(f.account),null);
});
test('normal original broadcast review creates a distinct pending capsule identity and cancellation never signs or sends',async t=>{
 const f=await fixture(t,{actualFactory:true,broadcast:true}),sign=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));await f.lifecycle.run(()=>f.authority.approve(sign.request.id,f.capsuleFor(sign.request.id)));
 const [record]=await f.store.readPQOriginals(f.account,()=>{}),before=await fs.readFile(path.join(f.directory,'journal.json'),'utf8'),review=await f.lifecycle.run(()=>f.authority.requestPQBroadcast(record.hash));
 assert.equal(review.request.method,'ynx_broadcastPQNativeAction');assert.notEqual(review.request.id,sign.request.id);assert.equal(f.authority.isPendingPQBroadcastReview(review.request.id),true);assert.equal(f.authority.isPendingPQTransactionReview(review.request.id),false);
 assert.equal(review.request.review.operationId,record.operationId);assert.equal(review.request.review.hash,record.hash);assert.equal(review.request.review.memberHash,record.typed.memberHash);assert.deepEqual(review.request.review.typedAction,record.typed.review.action);assert.equal(Object.hasOwn(review.request.review,'wire'),false);assert.equal(f.counts.sign,1);
 assert.throws(()=>f.authority.reject(review.request.id));await f.authority.shutdownPQReviews();assert.equal(f.counts.close,2);assert.equal(f.counts.sign,1);assert.equal(await fs.readFile(path.join(f.directory,'journal.json'),'utf8'),before);
});
test('normal typed broadcast review refuses an existing uncertain submission before opening another policy or signer',async t=>{
 const f=await fixture(t,{actualFactory:true,broadcast:true}),sign=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));await f.lifecycle.run(()=>f.authority.approve(sign.request.id,f.capsuleFor(sign.request.id)));
 const [record]=await f.store.readPQOriginals(f.account,()=>{});await f.store.beginPQSubmission(f.account,record.hash,()=>{});
 await assert.rejects(f.lifecycle.run(()=>f.authority.requestPQBroadcast(record.hash)),e=>e.data?.code==='PQ_TRANSACTION_ALREADY_ENTERED');assert.equal(f.counts.source,1);assert.equal(f.counts.sign,1);
});
test('actual Main pending/private borrow/normal ALS/real Auth factory/sole controller retain one typed result (PUBLIC Electron and transport)',async t=>{
 const f=await fixture(t,{actualFactory:true,wireController:true}),sign=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));await f.lifecycle.run(()=>f.authority.approve(sign.request.id,f.capsuleFor(sign.request.id)));
 const [record]=await f.store.readPQOriginals(f.account,()=>{}),broadcast=await f.lifecycle.run(()=>f.authority.requestPQBroadcast(record.hash));
 const result=await f.lifecycle.run(()=>f.authority.approve(broadcast.request.id,f.capsuleFor(broadcast.request.id,'broadcast')));assert.equal(result.result.status,'inclusion-observed');assert.equal(result.result.consensusFinality,false);assert.equal(f.counts.posts,1);assert.equal(f.counts.sign,1);
 const cold=new FileTransactionIntentStore({filePath:path.join(f.directory,'journal.json')});assert.equal((await cold.readPQProgress(f.account,record.hash,()=>{})).status,'inclusion-observed');assert.deepEqual((await cold.readPQOriginals(f.account,()=>{}))[0],record);
 await assert.rejects(f.lifecycle.run(()=>f.authority.approve(broadcast.request.id,f.capsuleFor(broadcast.request.id,'broadcast'))));assert.equal(f.counts.posts,1);
});
test('actual Main composed typed broadcast saves complete result across focus-loss lock and never signs/posts again',async t=>{
 const f=await fixture(t,{actualFactory:true,wireController:true,latePostLock:true}),sign=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));await f.lifecycle.run(()=>f.authority.approve(sign.request.id,f.capsuleFor(sign.request.id)));
 const [record]=await f.store.readPQOriginals(f.account,()=>{}),broadcast=await f.lifecycle.run(()=>f.authority.requestPQBroadcast(record.hash));await assert.rejects(f.lifecycle.run(()=>f.authority.approve(broadcast.request.id,f.capsuleFor(broadcast.request.id,'broadcast'))));
 const cold=new FileTransactionIntentStore({filePath:path.join(f.directory,'journal.json')});assert.equal((await cold.readPQProgress(f.account,record.hash,()=>{})).status,'inclusion-observed');assert.equal(f.lifecycle.status().locked,true);assert.equal(f.counts.posts,1);assert.equal(f.counts.sign,1);
 f.lifecycle.setFocused(true);await f.lifecycle.unlock({password:PASSWORD});await assert.rejects(f.lifecycle.run(()=>f.authority.requestPQBroadcast(record.hash)));assert.equal(f.counts.posts,1);assert.equal(f.counts.sign,1);
});

test('settlement delta actual Authority reject notifies SAME owner only after real policy close settles',{timeout:15000},async t=>{
 let enter,release,notify;const entered=new Promise(r=>enter=r),gate=new Promise(r=>release=r),notified=new Promise(r=>notify=r);let count=0,f;
 t.after(()=>release());f=await fixture(t,{onPolicyClose:async()=>{enter();await gate;},onSettled:(id,owner)=>{assert.equal(owner,f.authority);assert.equal(f.authority.pendingRequests().some(p=>p.id===id),false);count++;notify();}});
 const review=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));assert.throws(()=>f.authority.reject(review.request.id),e=>e.data?.code==='USER_REJECTED_REQUEST');await entered;assert.equal(count,0);release();await notified;assert.equal(count,1);assert.equal(f.counts.sign,0);
});
test('settlement delta actual Authority refused approval preserves error and notifies completed cleanup without signing',{timeout:15000},async t=>{
 let f,count=0;f=await fixture(t,{permission:false,onSettled:(id,owner)=>{assert.equal(owner,f.authority);assert.equal(f.authority.pendingRequests().some(p=>p.id===id),false);count++;}});const review=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));await assert.rejects(f.lifecycle.run(()=>f.authority.approve(review.request.id,f.capsule)),e=>e.data?.code==='PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED');assert.equal(count,1);assert.equal(f.counts.sign,0);
});

test('native typed delta missing matched Native binding cannot fall back to portable keys',async t=>{
 const f=await fixture(t,{nativeAvailable:false}),review=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));await assert.rejects(f.lifecycle.run(()=>f.authority.approve(review.request.id,f.capsule)),e=>e.code==='PQ_NATIVE_MATCHED_BINDING_REQUIRED'||e.data?.code==='PQ_NATIVE_MATCHED_BINDING_REQUIRED');assert.equal(f.counts.native,0);assert.equal(f.counts.portable,0);assert.equal(await f.store.unresolvedPreparation(f.account),null);
});
test('native typed delta legacy policy without original bytes is refused before Native entry',async t=>{
 const f=await fixture(t,{legacyPolicy:true}),review=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));await assert.rejects(f.lifecycle.run(()=>f.authority.approve(review.request.id,f.capsule)),{code:'PQ_NATIVE_POLICY_ORIGINAL_NOT_SUPPLIED'});assert.equal(f.counts.native,0);assert.equal(f.counts.portable,0);
});
test('native typed delta same reviewed ACTION Member uses Native boundary once and keeps original journal',async t=>{
 const f=await fixture(t),review=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action)),result=await f.lifecycle.run(()=>f.authority.approve(review.request.id,f.capsule));assert.equal(result.result.submitted,false);assert.equal(f.counts.native,1);assert.equal(f.counts.portable,0);const [saved]=await f.store.readPQOriginals(f.account,()=>{});assert.equal(saved.hash,f.completion.transportHash);assert.equal(saved.typed.memberHash,f.completion.memberHash);await assert.rejects(f.lifecycle.run(()=>f.authority.approve(review.request.id,f.capsule)));assert.equal(f.counts.native,1);
});
test('PUBLIC Main typed original pre-sign marker retains exact review identity before Native entry',async t=>{
 const f=await fixture(t),reserve=f.store.reserveOriginal.bind(f.store);let marker;
 f.store.reserveOriginal=async(...args)=>{const out=await reserve(...args);marker=await new FileTransactionIntentStore({filePath:f.store.filePath}).unresolvedPreparation(f.account);return out;};
 const response=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));await f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule));
 assert.equal(marker.kind,'pq-typed-action');assert.equal(marker.intent.operationId,response.request.id);assert.equal(marker.intent.intentDigest,f.request.requestDigest);assert.equal(marker.intent.nonce,f.request.typedAction.nonce);assert.equal(marker.intent.networkId,f.request.networkId);assert.equal(marker.intent.account,f.account);assert.equal(f.counts.sign,1);
});
test('PUBLIC typed pre-sign marker survives lock before Native without a replacement signature',async t=>{
 const f=await fixture(t),reserve=f.store.reserveOriginal.bind(f.store);let marked;
 f.store.reserveOriginal=async(...args)=>{const out=await reserve(...args);marked=await new FileTransactionIntentStore({filePath:f.store.filePath}).unresolvedPreparation(f.account);f.lifecycle.lock('focus-lost');return out;};
 const response=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));await assert.rejects(()=>f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule)));
 assert.equal(f.counts.sign,0);assert.equal(marked.intent.operationId,response.request.id);assert.equal(marked.intent.nonce,f.request.typedAction.nonce);assert.equal((await new FileTransactionIntentStore({filePath:f.store.filePath}).unresolvedPreparation(f.account)).intent.intentDigest,f.request.requestDigest);
 await f.lifecycle.unlock({password:PASSWORD});await assert.rejects(()=>f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action)));assert.equal(f.counts.sign,0);
});
test('PUBLIC typed original with changed review ID stays held and cannot replace pre-sign marker',async t=>{
 const f=await fixture(t),capture=f.store.capturePQTypedMember.bind(f.store);
 f.store.capturePQTypedMember=(account,member,archive)=>capture(account,member,{...archive,review:{...archive.review,operationId:'PUBLIC-other-operation'}});
 const response=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));await assert.rejects(()=>f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule)));
 const held=f.store.localOriginal(f.account),marker=await new FileTransactionIntentStore({filePath:f.store.filePath}).unresolvedPreparation(f.account);
 assert.ok(held.pqMemberData.length>0);assert.equal(held.pq,null);assert.equal(marker.intent.operationId,response.request.id);assert.equal(f.counts.sign,1);
 await f.lifecycle.unlock({password:PASSWORD});await assert.rejects(()=>f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action)));assert.equal(f.counts.sign,1);
});
test('PUBLIC typed marker lost write acknowledgement preserves the cold original and does not enter Native',async t=>{
 const f=await fixture(t);let writes=0;const io={...fs,async rename(...args){await fs.rename(...args);writes++;throw Error('PUBLIC marker ACK lost');}};
 const {PrivateFilePolicy}=await import('../src/platform-private-file.mjs');f.store.io=io;f.store.filePolicy=new PrivateFilePolicy({io});
 const response=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action));await assert.rejects(()=>f.lifecycle.run(()=>f.authority.approve(response.request.id,f.capsule)));
 assert.equal(writes,1);assert.equal(f.counts.sign,0);const cold=new FileTransactionIntentStore({filePath:f.store.filePath}),marker=await cold.unresolvedPreparation(f.account);assert.equal(marker.intent.operationId,response.request.id);assert.equal(marker.intent.intentDigest,f.request.requestDigest);
 await assert.rejects(()=>cold.reserveOriginal(f.account,'pq-typed-action'));assert.equal(writes,1);
});
test('PUBLIC typed review refuses a marker that appears while original policy is acquired',async t=>{
 const f=await fixture(t),check=f.store.assertNoPreparation.bind(f.store);let checks=0;
 f.store.assertNoPreparation=async account=>{await check(account);if(++checks===1)await f.store.reserveOriginal(account,'pq-typed-action');};
 await assert.rejects(()=>f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action)),e=>e.data?.code==='TRANSACTION_SIGNING_RESULT_UNKNOWN');
 assert.equal(checks,1);assert.equal(f.counts.source,1);assert.equal(f.counts.sign,0);assert.equal(f.authority.pendingRequests().length,0);
 const marker=await new FileTransactionIntentStore({filePath:f.store.filePath}).unresolvedPreparation(f.account);assert.equal(marker.kind,'pq-typed-action');assert.equal(Object.hasOwn(marker,'intent'),false);
});
test('PUBLIC typed legacy marker stays UNKNOWN and refuses a new policy review',async t=>{
 const f=await fixture(t);await f.store.reserveOriginal(f.account,'pq-typed-action');
 const cold=new FileTransactionIntentStore({filePath:f.store.filePath}),marker=await cold.unresolvedPreparation(f.account);assert.equal(Object.hasOwn(marker,'intent'),false);
 await assert.rejects(()=>f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action)),e=>e.data?.code==='TRANSACTION_SIGNING_RESULT_UNKNOWN');assert.equal(f.counts.source,0);assert.equal(f.counts.sign,0);
 assert.deepEqual(await cold.unresolvedPreparation(f.account),marker);
});
test('PUBLIC typed pre-sign identity rejects altered digest, nonce, network and account',async t=>{
 const f=await fixture(t),response=await f.lifecycle.run(()=>f.authority.requestPQTypedAction(f.action)),review=response.request.review.typedReview;
 const {createPQTypedPreparation}=await import('../src/wallet-pq-typed-preparation.mjs');const original=createPQTypedPreparation(review,f.account);
 assert.equal(original.operationId,response.request.id);assert.equal(original.intentDigest,review.requestDigest);assert.equal(original.nonce,review.action.nonce);
 for(const changed of [{...review,requestDigest:'ff'.repeat(32)},{...review,networkId:'ff'.repeat(32)},{...review,account:'0x'+'ff'.repeat(20)},{...review,action:{...review.action,nonce:(BigInt(review.action.nonce)+1n).toString()}}])assert.throws(()=>createPQTypedPreparation(changed,f.account));
 assert.deepEqual(Object.keys(original).sort(),['account','intentDigest','nativeChainId','networkId','nonce','operationId','version']);assert.equal(f.counts.sign,0);
});
test('PUBLIC typed capture preserves a malformed falsy first Member and never accepts replacement',async t=>{
 for(const value of [undefined,null,new Uint8Array(0),new Uint8Array(new SharedArrayBuffer(4)),new Uint8Array(98305)]){
  const f=await fixture(t);await f.store.reserveOriginal(f.account,'pq-typed-action');let first;
  try{f.store.capturePQTypedMember(f.account,value,{});assert.fail('must reject');}catch(error){first=error;}
  const slot=f.store.localOriginal(f.account);assert.equal(Object.hasOwn(slot,'pqMemberUnverified'),true);assert.equal(slot.pqMemberUnverified,value);assert.equal(slot.originalCause,first);
  assert.throws(()=>f.store.capturePQTypedMember(f.account,Buffer.from([1]),{}));assert.equal(slot.pqMemberUnverified,value);assert.equal(slot.originalCause,first);assert.equal(slot.pq,null);
  const cold=new FileTransactionIntentStore({filePath:f.store.filePath});assert.equal((await cold.unresolvedPreparation(f.account)).kind,'pq-typed-action');await assert.rejects(()=>cold.assertNoPreparation(f.account));
 }
});
