import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import {encodePQEthereumValueIntent} from '../src/wallet-pq-ethereum-value-intent.mjs';
import {parsePQEthereumValueOriginal} from '../src/wallet-pq-ethereum-value-original.mjs';
const req=createRequire(import.meta.resolve('@ynx-chain/wallet-auth/pq-registered-member'));
const {keyGen,batchSign,extract,encodeMember,decodeMember,discardBatch,destroyKey}=req('@ynx/batch-v01-candidate');
const account='0x'+'12'.repeat(20),networkId='ab'.repeat(32);
const review={to:'0x'+'34'.repeat(20),txType:0,value:'8',gasLimit:'21000',gasPrice:'1',maxPriorityFeePerGas:'0',maxFeePerGas:'0',data:'',accessList:''};
async function fixture(t,selectedNetwork=networkId,selectedReview=review){
 const networkId=selectedNetwork,review=selectedReview;
 const dir=await fs.mkdtemp(path.join(tmpdir(),'PUBLIC-ethereum-original-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const keys=keyGen({provider:'portable'}),row={algorithmVersion:'YNX-BATCH/v0.1',owner:account,pkA:keys.publicKey.pkA.toString('hex'),pkB:keys.publicKey.pkB.toString('hex'),revision:'1',registeredAt:'1',activeFrom:'2',ledgerNonce:'1'};
 const signingSnapshot={owner:account,executionHeight:'6',ledgerNonce:'3',algorithmVersion:'YNX-BATCH/v0.1',enabled:true,policyVersion:'YNX-ACCOUNT-POLICY/v1',networkId,enableAt:'1',activeRevision:'1',records:[row]};
 const message=encodePQEthereumValueIntent({...signingSnapshot,nativeChainId:'6423'},review);
 const signed=batchSign(keys.privateKey,{chainId:Buffer.from(networkId,'hex'),owner:account,purpose:'TX-BATCH'},[message]);
 t.after(()=>{discardBatch(signed.batch);destroyKey(keys.privateKey);});
 const member=encodeMember(extract(signed.batch,0)),archive={operationId:'PUBLIC-ethereum-1',networkId,review,signingSnapshot};
 const filePath=path.join(dir,'journal.json'),store=new FileTransactionIntentStore({filePath});
 return {store,filePath,member,archive};
}
test('Ethereum original is adopted, saved and read on cold restart without sign or send',async t=>{
 const f=await fixture(t);await f.store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive});
 const {memberHash}=f.store.capturePQEthereumValueMember(account,f.member,f.archive);
 await f.store.saveOriginal(account,memberHash,()=>{});
 const cold=new FileTransactionIntentStore({filePath:f.filePath}),[saved]=await cold.readPQOriginals(account,()=>{});
 assert.equal(saved.kind,'pq-ethereum-value');assert.equal(saved.hash,memberHash);assert.equal(saved.wire,Buffer.from(f.member).toString('base64url'));
 assert.equal(parsePQEthereumValueOriginal(saved).status,'signed-unsubmitted');
 const {TransactionSubmissions}=await import('../src/transaction-submissions.mjs'),{projectPendingTransactions}=await import('../src/transaction-resolution-display.mjs');
 const projected=projectPendingTransactions({ok:true,value:await new TransactionSubmissions({intentStore:cold}).list(account)},account);
 assert.equal(projected[0].kind,'pq-ethereum-value');assert.equal(projected[0].hash,memberHash);assert.equal(projected[0].status,'pq-signed-unsubmitted');assert.equal(projected[0].canRetryExact,false);
 await assert.rejects(()=>cold.beginPQSubmission(account,memberHash,()=>{}),e=>e.data?.code==='PQ_ETHEREUM_VALUE_SUBMISSION_NOT_SUPPLIED'&&/broadcast is not supplied/.test(e.message)&&/observation does not establish finality/.test(e.message));
 assert.equal((await cold.readPQOriginals(account,()=>{}))[0].hash,memberHash);
 await assert.rejects(()=>cold.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive}));
 assert.throws(()=>parsePQEthereumValueOriginal({...saved,ethereum:{...saved.ethereum,review:{...review,value:'9'}}}));
 const damaged=decodeMember(f.member);damaged.certificate.sigmaA[0]^=1;assert.throws(()=>f.store.capturePQEthereumValueMember(account,encodeMember(damaged),f.archive));
});
test('cold Ethereum original supports the Main local custody check without network or authority',async t=>{
 const f=await fixture(t);await f.store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive});
 const {memberHash}=f.store.capturePQEthereumValueMember(account,f.member,f.archive);await f.store.saveOriginal(account,memberHash,()=>{});
 const cold=new FileTransactionIntentStore({filePath:f.filePath}),before=await fs.readFile(f.filePath,'utf8');
 const {inspectRetainedPQOriginal}=await import('../src/wallet-pq-local-original.mjs');
 const {projectPQOriginalObservation}=await import('../src/transaction-resolution-display.mjs');
 let networkCalls=0;const submissions={intentStore:cold,checkPQ(){networkCalls++;throw Error('Unexpected network query');}};
 const guard={account,assert(){}};const value=await inspectRetainedPQOriginal(submissions,memberHash,account,guard);
 assert.deepEqual(projectPQOriginalObservation({ok:true,value},{account,hash:memberHash,kind:'pq-ethereum-value'}),{outcome:'original-retained-locally'});
 for(const key of ['networkQueryPerformed','signatureVerified','retryAuthorized','clearsOriginal','consensusFinality']){assert.equal(value[key],false);assert.throws(()=>projectPQOriginalObservation({ok:true,value:{...value,[key]:true}},{account,hash:memberHash,kind:'pq-ethereum-value'}));}
 await assert.rejects(()=>inspectRetainedPQOriginal(submissions,memberHash,'0x'+'ff'.repeat(20),guard),{code:'PQ_READ_BINDING_REQUIRED'});
 assert.equal(networkCalls,0);assert.equal(await fs.readFile(f.filePath,'utf8'),before);
 await assert.rejects(()=>cold.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive}));
});
test('failed binding and late lock keep first Member and durable unknown across restart',async t=>{
 const f=await fixture(t);await f.store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive});
 assert.throws(()=>f.store.capturePQEthereumValueMember(account,f.member,{...f.archive,review:{...review,value:'9'}}));
 assert.deepEqual(Buffer.from(f.store.localOriginal(account).pqMemberData),Buffer.from(f.member));
 assert.throws(()=>f.store.capturePQEthereumValueMember(account,f.member,f.archive));
 const cold=new FileTransactionIntentStore({filePath:f.filePath});assert.ok(await cold.unresolvedPreparation(account));
 await assert.rejects(()=>cold.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive}));
});
test('late lock after capture retains exact original and restart fences replacement',async t=>{
 const f=await fixture(t);await f.store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive});const {memberHash}=f.store.capturePQEthereumValueMember(account,f.member,f.archive);
 await assert.rejects(()=>f.store.saveOriginal(account,memberHash,()=>{throw Error('PUBLIC-lock')}));
 assert.equal(f.store.localOriginal(account).pq.hash,memberHash);
 const cold=new FileTransactionIntentStore({filePath:f.filePath});assert.ok(await cold.unresolvedPreparation(account));await assert.rejects(()=>cold.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive}));
 await f.store.saveOriginal(account,memberHash,()=>{});assert.equal((await cold.readPQOriginals(account,()=>{}))[0].hash,memberHash);
});
test('write failure preserves first error and member, restart keeps preparation and refuses retry',async t=>{
 const f=await fixture(t);let armed=false;const cause=Error('PUBLIC-disk-failure');
 const io={...fs,open:async(...args)=>{if(armed&&String(args[0]).includes('.tmp'))throw cause;return fs.open(...args);}};
 const store=new FileTransactionIntentStore({filePath:f.filePath,io});await store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive});const {memberHash}=store.capturePQEthereumValueMember(account,f.member,f.archive);
 armed=true;await assert.rejects(()=>store.saveOriginal(account,memberHash,()=>{}));armed=false;
 assert.equal(store.localOriginal(account).storageCause.cause,cause);assert.equal(store.localOriginal(account).pq.hash,memberHash);
 await assert.rejects(()=>store.saveOriginal(account,memberHash,()=>{}),e=>e.data?.code==='PQ_ORIGINAL_RECONCILE_REQUIRED');
 const cold=new FileTransactionIntentStore({filePath:f.filePath});assert.ok(await cold.unresolvedPreparation(account));await assert.rejects(()=>cold.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive}));
});
test('binding rejects different nonce and either damaged signature without accepting replacement',async t=>{
 for(const variant of ['nonce','sigmaA','sigmaB']){
  const f=await fixture(t);await f.store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive});let member=f.member,archive=f.archive;
  if(variant==='nonce')archive={...archive,signingSnapshot:{...archive.signingSnapshot,ledgerNonce:'4'}};
  else {const decoded=decodeMember(member);decoded.certificate[variant][0]^=1;member=encodeMember(decoded);}
  assert.throws(()=>f.store.capturePQEthereumValueMember(account,member,archive));
  assert.deepEqual(Buffer.from(f.store.localOriginal(account).pqMemberData),Buffer.from(member));
  assert.throws(()=>f.store.capturePQEthereumValueMember(account,f.member,f.archive));
 }
});
test('lost save acknowledgement reconciles the same Ethereum Member without rewriting',async t=>{
 const f=await fixture(t);let armed=false,replaces=0;const io={...fs,rename:async(...args)=>{await fs.rename(...args);if(armed){replaces++;throw Error('PUBLIC-LOST-ACK');}}};
 const store=new FileTransactionIntentStore({filePath:f.filePath,io});await store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive});const {memberHash}=store.capturePQEthereumValueMember(account,f.member,f.archive);armed=true;
 await assert.rejects(()=>store.saveOriginal(account,memberHash,()=>{}));assert.equal(replaces,1);
 const cold=new FileTransactionIntentStore({filePath:f.filePath});assert.equal((await cold.readPQOriginals(account,()=>{}))[0].hash,memberHash);
 const before=await fs.readFile(f.filePath,'utf8');await assert.rejects(()=>store.saveOriginal(account,memberHash,()=>{}),e=>e.data?.code==='PQ_ORIGINAL_RECONCILE_REQUIRED');
 await store.reconcilePQOriginal(account,memberHash,()=>{});assert.equal(replaces,1);assert.equal(await fs.readFile(f.filePath,'utf8'),before);
 await assert.rejects(()=>cold.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive}));
});
test('durable preparation binds original operation and review; a valid Member cannot be relabeled',async t=>{
 const f=await fixture(t);await f.store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive});
 const cold=new FileTransactionIntentStore({filePath:f.filePath}),marker=await cold.unresolvedPreparation(account);
 assert.equal(marker.kind,'pq-ethereum-value');assert.deepEqual(marker.intent,f.archive);
 assert.throws(()=>f.store.capturePQEthereumValueMember(account,f.member,{...f.archive,operationId:'PUBLIC-other-operation'}));
 assert.deepEqual(Buffer.from(f.store.localOriginal(account).pqMemberData),Buffer.from(f.member));
 assert.throws(()=>f.store.capturePQEthereumValueMember(account,f.member,f.archive));
 await assert.rejects(()=>cold.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive}));
});
test('pre-sign marker lost acknowledgement survives restart and blocks a second reservation',async t=>{
 const f=await fixture(t);let replaces=0;const io={...fs,rename:async(...args)=>{await fs.rename(...args);replaces++;throw Error('PUBLIC-PREPARE-ACK-LOST');}};
 const store=new FileTransactionIntentStore({filePath:f.filePath,io});
 await assert.rejects(()=>store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive}));assert.equal(replaces,1);
 const cold=new FileTransactionIntentStore({filePath:f.filePath}),marker=await cold.unresolvedPreparation(account);
 assert.deepEqual(marker.intent,f.archive);const before=await fs.readFile(f.filePath,'utf8');
 await assert.rejects(()=>cold.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive}));assert.equal(await fs.readFile(f.filePath,'utf8'),before);
});
test('pre-sign marker requires complete exact Ethereum review and rejects nonce or account substitution',async t=>{
 const f=await fixture(t);await assert.rejects(()=>f.store.reserveOriginal(account,'pq-ethereum-value'));
 await assert.rejects(()=>f.store.reserveOriginal(account,'pq-ethereum-value',{intent:{...f.archive,unexpected:true}}));
 await assert.rejects(()=>f.store.reserveOriginal('0x'+'56'.repeat(20),'pq-ethereum-value',{intent:f.archive}));
 assert.equal(await f.store.unresolvedPreparation(account),null);
});
test('PUBLIC policy and incomplete permission cannot stand in for Ethereum authorization',async()=>{
 const {TransactionPolicyResourceKernel,isOriginalWalletEthereumValuePolicy}=await import('../src/original-policy-supplier/transaction-resource.mjs');
 const {bindTransactionPermissionRequest}=await import('../src/original-policy-supplier/transaction-permission-kernel.mjs');
 const {CANONICAL_NETWORK_ID}=await import('../src/original-policy-supplier/operator-query.mjs');
 const publicSource={async readOriginal(){throw Error('PUBLIC')},async recheck(){},retire(){},async join(){},async close(){}};
 const resource=new TransactionPolicyResourceKernel({networkId:CANONICAL_NETWORK_ID,nativeChainId:'6423',owner:account,operation:'ethereum-value',at:new Date().toISOString()},publicSource);
 assert.equal(isOriginalWalletEthereumValuePolicy(resource),false);
 assert.throws(()=>bindTransactionPermissionRequest({action:'sign',networkId:CANONICAL_NETWORK_ID,nativeChainId:'6423',account,operationId:'PUBLIC-ethereum-1',origin:'ynx-wallet:local-pq',ethereumValue:review,requestDigest:'00'.repeat(32),policyRevision:'1',expiresAt:new Date(Date.now()+30000).toISOString()}),{code:'AUTH_TX_PERMISSION_SCHEMA'});
});
test('wallet lifecycle focus loss or account switch after durable marker blocks the original operation',async t=>{
 const {DesktopKeyLifecycle}=await import('../src/key-lifecycle.mjs');
 for(const invalidation of ['focus-lost','account-changed']){
  const f=await fixture(t),lifecycle=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>({account}),method:'PUBLIC-controlled'}});
  lifecycle.setFocused(true);await lifecycle.unlock();
  await assert.rejects(()=>lifecycle.run(async lease=>{
   lease.assert();await f.store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive});lease.assert();
   if(invalidation==='focus-lost')lifecycle.setFocused(false);else lifecycle.setAccount('0x'+'56'.repeat(20));
   lease.assert();
  }),e=>e.data?.code==='WALLET_OPERATION_CANCELLED');
  const cold=new FileTransactionIntentStore({filePath:f.filePath}),marker=await cold.unresolvedPreparation(account);
  assert.equal(marker.intent.operationId,f.archive.operationId);assert.deepEqual(marker.intent.review,f.archive.review);
  await assert.rejects(()=>cold.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive}));
  lifecycle.lock();
 }
});
test('concurrent original requests for one account retain exactly one durable preparation',async t=>{
 const f=await fixture(t),second={...f.archive,operationId:'PUBLIC-concurrent-2'};
 const results=await Promise.allSettled([f.store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive}),f.store.reserveOriginal(account,'pq-ethereum-value',{intent:second})]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(results.filter(x=>x.status==='rejected').length,1);
 const cold=new FileTransactionIntentStore({filePath:f.filePath}),marker=await cold.unresolvedPreparation(account);
 assert.equal(marker.intent.operationId,f.archive.operationId);await assert.rejects(()=>cold.reserveOriginal(account,'pq-ethereum-value',{intent:second}));
});
test('nonce change and conflicting original marker retain first Member and never relabel it',async t=>{
 const f=await fixture(t);await f.store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive});
 const changed={...f.archive,operationId:'PUBLIC-other',signingSnapshot:{...f.archive.signingSnapshot,ledgerNonce:'4'}};
 assert.throws(()=>f.store.capturePQEthereumValueMember(account,f.member,changed));
 const held=f.store.localOriginal(account);assert.deepEqual(Buffer.from(held.pqMemberData),Buffer.from(f.member));assert.equal(held.pq,null);
 const cold=new FileTransactionIntentStore({filePath:f.filePath}),marker=await cold.unresolvedPreparation(account);
 assert.deepEqual(marker.intent,f.archive);await assert.rejects(()=>cold.reserveOriginal(account,'pq-ethereum-value',{intent:changed}));
});
test('PUBLIC unresolved Ethereum signing marker projects only bound original integer facts',async t=>{
 const {TransactionSubmissions}=await import('../src/transaction-submissions.mjs');
 for(const txType of [0,2]){
  const f=await fixture(t),nextReview=txType===0?review:{...review,txType:2,gasPrice:'0',maxPriorityFeePerGas:'2',maxFeePerGas:'3'},archive={...f.archive,review:nextReview};
  await f.store.reserveOriginal(account,'pq-ethereum-value',{intent:archive});
  const service=new TransactionSubmissions({intentStore:f.store}),[row]=await service.list(account);
  assert.equal(row.signingUnknown,true);assert.deepEqual(row.signingIntent,{operationId:archive.operationId,networkId,nativeChainId:'6423',recipient:review.to,amountAtoms:'8',feeAtoms:txType===0?'21000':'63000',nonce:'3'});
  assert.doesNotMatch(JSON.stringify(row),/wire|pkA|pkB|signature|member/i);assert.equal(row.canRetryExact,false);
 }
});
test('PUBLIC Ethereum original query uses durable same-account Member and never advances finality or resends',async t=>{
 const {EventEmitter}=await import('node:events'),{createHash}=await import('node:crypto');
 const {NORMAL_OPERATOR,CANONICAL_NETWORK_ID}=await import('../src/original-policy-supplier/operator-query.mjs');
 const {PQTransactionNodeTransportKernel,createPQTransactionNodeTransport}=await import('../src/features/pq-transaction/node-transport.mjs');assert.equal(typeof createPQTransactionNodeTransport().readEthereumOriginal,'function');
 const {createPQTransactionSubmission}=await import('../src/features/pq-transaction/submission.mjs');
 const f=await fixture(t,CANONICAL_NETWORK_ID);await f.store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive});const {memberHash}=f.store.capturePQEthereumValueMember(account,f.member,f.archive);await f.store.saveOriginal(account,memberHash,()=>{});
 const original=(await f.store.readPQOriginals(account,()=>{}))[0],wire=Buffer.from(original.wire,'base64url'),payload=Buffer.from(JSON.stringify({version:1,type:'pq_ethereum_value',wireHex:wire.toString('hex')})),abci='0x'+createHash('sha256').update(payload).digest('hex'),before=await fs.readFile(f.filePath,'utf8');
 let live=true;const calls=[],health={chainId:6423,catchingUp:false,persistence:true,persistenceError:'',build:{commit:NORMAL_OPERATOR.reportedCommit,release:NORMAL_OPERATOR.reportedRelease}};let mode='unknown',postRead=false,clock=1000;
 const transport=new PQTransactionNodeTransportKernel((url,options,receive)=>{const req=new EventEmitter();req.destroy=()=>{};req.end=()=>{calls.push({url,options});queueMicrotask(()=>{const res=new EventEmitter();res.statusCode=url.pathname.startsWith('/transactions/')&&['unknown','post-unknown'].includes(mode)?202:200;res.headers={'content-type':'application/json','cache-control':'no-store'};res.destroy=()=>{};const review=original.ethereum.review,snapshot=original.ethereum.signingSnapshot;
 const row={type:'pq_ethereum_value',source:'comet-rpc',nativeTransactionHash:memberHash,status:'unknown',committed:false};if(!['unknown','post-unknown'].includes(mode))Object.assign(row,{status:'committed',committed:true,profile:'ABCI-INTEGER-GAS/v1',abciTransactionHash:abci,wire:wire.toString('base64'),transport:payload.toString('base64'),from:account,to:review.to,transactionType:'0',value:mode==='tampered'?'9':review.value,nonce:snapshot.ledgerNonce,gasLimit:review.gasLimit,gasPrice:review.gasPrice,maxPriorityFeePerGas:'0',maxFeePerGas:'0',executionHeight:'6',cometIndex:'0',submitted:false,consumedNonce:'4',effectiveGasPrice:'1',fee:'21000',readbackUrl:'/transactions/pq/ethereum/originals/'+memberHash,abciReadbackUrl:'/transactions/pq/ethereum/'+abci,original:{source:'comet-rpc',nativeTransactionHash:memberHash,abciTransactionHash:abci,executionHeight:'6',wire:wire.toString('base64'),transport:payload.toString('base64')}});
 if(mode==='fee')row.fee='21001';if(mode==='price')row.effectiveGasPrice='2';if(mode==='nonce')row.consumedNonce='3';if(mode==='missing-original')delete row.original;if(mode==='wrong-original')row.original.nativeTransactionHash='0x'+'8'.repeat(64);if(mode==='wrong-height')row.original.executionHeight='7';if(mode==='index')row.cometIndex='4294967296';
 const after=postRead;if(url.pathname.startsWith('/transactions/'))postRead=true;const body=url.pathname==='/status'?(after&&['post-version','post-unknown'].includes(mode)?{...health,build:{...health.build,commit:'unexpected'}}:health):url.pathname==='/blocks/0'?{height:0,hash:after&&mode==='post-genesis'?'0'.repeat(64):CANONICAL_NETWORK_ID}:row;receive(res);if(mode==='lock'&&url.pathname.startsWith('/transactions/'))live=false;if(mode==='deadline'&&url.pathname.startsWith('/transactions/'))clock+=NORMAL_OPERATOR.lifetimeMs;res.emit('data',mode==='oversized'&&url.pathname.startsWith('/transactions/')?Buffer.alloc(524289,32):Buffer.from(JSON.stringify(body)));res.emit('end');});};return req;},()=>clock);
 const service=createPQTransactionSubmission({intentStore:f.store,networkId:CANONICAL_NETWORK_ID,transport}),guard={account,assert(){if(!live)throw Object.assign(Error('PUBLIC locked'),{code:'PUBLIC_LOCKED'})}};
 const unknown=await service.reconcile(memberHash,guard);assert.equal(unknown.observation,'unknown');assert.equal(unknown.consensusFinality,false);assert.equal(unknown.clearsOriginal,false);assert.equal(unknown.canRetry,false);
 mode='committed';const observed=await service.reconcile(memberHash,guard);assert.equal(observed.observation,'committed-on-configured-rpc');assert.equal(observed.abciHash,abci);assert.equal(observed.consensusFinality,false);assert.equal(observed.clearsOriginal,false);
 for(const variant of ['tampered','fee','price','nonce','missing-original','wrong-original','wrong-height','index']){mode=variant;await assert.rejects(service.reconcile(memberHash,guard),{code:'PQ_ETHEREUM_ORIGINAL_OBSERVATION_INVALID'});}for(const [variant,code] of [['post-version','PQ_TRANSACTION_NODE_VERSION_OR_HEALTH'],['post-unknown','PQ_TRANSACTION_NODE_VERSION_OR_HEALTH'],['post-genesis','PQ_TRANSACTION_NODE_NETWORK'],['deadline','PQ_TRANSACTION_NODE_TIMEOUT']]){mode=variant;postRead=false;await assert.rejects(service.reconcile(memberHash,guard),{code});clock=1000;}mode='oversized';await assert.rejects(service.reconcile(memberHash,guard),{code:'PQ_TRANSACTION_NODE_RESPONSE_SIZE'});mode='lock';await assert.rejects(service.reconcile(memberHash,guard),{code:'PUBLIC_LOCKED'});live=true;assert.equal(await fs.readFile(f.filePath,'utf8'),before);assert.equal((await f.store.readPQOriginals(account,()=>{}))[0].hash,memberHash);
 assert.equal(calls.filter(c=>c.url.pathname.startsWith('/transactions/')).length,16);assert.ok(calls.every(c=>c.options.method==='GET'));assert.ok(calls.filter(c=>c.url.pathname.startsWith('/transactions/')).every(c=>c.url.pathname==='/transactions/pq/ethereum/originals/'+memberHash));
 await assert.rejects(service.reconcile(memberHash,{account:'0x'+'99'.repeat(20),assert(){}}));assert.equal(calls.filter(c=>c.url.pathname.startsWith('/transactions/')).length,16);
});

test('PUBLIC Ethereum original summaries retain exact reviewed integer facts before and after save',async t=>{
 const large={...review,value:'9007199254740993',gasPrice:'123456789'},f=await fixture(t,networkId,large);
 await f.store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive});const {memberHash}=f.store.capturePQEthereumValueMember(account,f.member,f.archive);
 const {TransactionSubmissions}=await import('../src/transaction-submissions.mjs'),{projectPendingTransactions}=await import('../src/transaction-resolution-display.mjs');
 const expected={networkId,recipient:large.to,value:'9007199254740993',maximumFee:(21000n*123456789n).toString(),nonce:'3'};
 let rows=await new TransactionSubmissions({intentStore:f.store}).list(account);assert.equal(rows[0].status,'pq-save-unconfirmed');assert.deepEqual(rows[0].ethereumIntent,expected);assert.deepEqual(projectPendingTransactions({ok:true,value:rows},account)[0].ethereumIntent,expected);
 await f.store.saveOriginal(account,memberHash,()=>{});const cold=new FileTransactionIntentStore({filePath:f.filePath});rows=await new TransactionSubmissions({intentStore:cold}).list(account);
 assert.equal(rows[0].status,'pq-signed-unsubmitted');assert.deepEqual(rows[0].ethereumIntent,expected);assert.deepEqual(projectPendingTransactions({ok:true,value:rows},account)[0].ethereumIntent,expected);
 assert.equal(JSON.stringify(rows).includes(f.member.toString('base64url')),false);
});
test('PUBLIC dynamic-fee node observation checks actual priority fee and keeps unknown nonterminal',async t=>{
 const {createHash}=await import('node:crypto'),{inspectPQEthereumOriginalObservation}=await import('../src/features/pq-transaction/ethereum-original-observation.mjs');
 const dynamic={...review,txType:2,gasPrice:'0',maxPriorityFeePerGas:'2',maxFeePerGas:'5'},f=await fixture(t,networkId,dynamic);await f.store.reserveOriginal(account,'pq-ethereum-value',{intent:f.archive});const {memberHash}=f.store.capturePQEthereumValueMember(account,f.member,f.archive);await f.store.saveOriginal(account,memberHash,()=>{});const original=(await f.store.readPQOriginals(account,()=>{}))[0],wire=Buffer.from(original.wire,'base64url'),payload=Buffer.from(JSON.stringify({version:1,type:'pq_ethereum_value',wireHex:wire.toString('hex')})),abci='0x'+createHash('sha256').update(payload).digest('hex');
 const row={type:'pq_ethereum_value',source:'comet-rpc',nativeTransactionHash:memberHash,status:'committed',committed:true,submitted:false,profile:'ABCI-INTEGER-GAS/v1',abciTransactionHash:abci,wire:wire.toString('base64'),transport:payload.toString('base64'),from:account,to:dynamic.to,transactionType:'2',value:dynamic.value,nonce:'3',consumedNonce:'4',gasLimit:'21000',gasPrice:'0',maxPriorityFeePerGas:'2',maxFeePerGas:'5',effectiveGasPrice:'2',fee:'42000',executionHeight:'6',cometIndex:'0',readbackUrl:'/transactions/pq/ethereum/originals/'+memberHash,abciReadbackUrl:'/transactions/pq/ethereum/'+abci,original:{source:'comet-rpc',nativeTransactionHash:memberHash,abciTransactionHash:abci,executionHeight:'6',wire:wire.toString('base64'),transport:payload.toString('base64')}};
 const inspect=value=>inspectPQEthereumOriginalObservation(original,{status:200,text:JSON.stringify(value)});assert.equal(inspect(row).observation,'committed-on-configured-rpc');assert.throws(()=>inspect({...row,fee:'105000'}));assert.throws(()=>inspect({...row,effectiveGasPrice:'5'}));
 const unknown=inspectPQEthereumOriginalObservation(original,{status:202,text:JSON.stringify({type:'pq_ethereum_value',source:'comet-rpc',status:'unknown',committed:false})});assert.equal(unknown.observation,'unknown');assert.equal(unknown.consensusFinality,false);assert.equal(unknown.clearsOriginal,false);
});
