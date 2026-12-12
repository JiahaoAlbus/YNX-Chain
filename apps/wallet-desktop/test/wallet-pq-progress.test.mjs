import test from 'node:test';import assert from 'node:assert/strict';import * as fs from 'node:fs/promises';import {readFileSync} from 'node:fs';import path from 'node:path';import {tmpdir} from 'node:os';import {gunzipSync} from 'node:zlib';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import {createPQOriginalRecord,PQ_ORIGINAL_RESERVE_BYTES} from '../src/wallet-pq-intent-record.mjs';
import {preparePQTransferTransport} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {projectPendingTransactions} from '../src/transaction-resolution-display.mjs';
import {TransactionSubmissions} from '../src/transaction-submissions.mjs';
import {DesktopKeyLifecycle} from '../src/key-lifecycle.mjs';
import {createPQWalletKeyHandle,readPQWalletKeyPublic,destroyPQWalletKeyHandle,signPQWalletNativeTransfer} from '@ynx-chain/wallet-auth/pq-wallet-key-backup';
import {pqPublicBindingToRegistrationKeys} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {parsePQAccountAuthorization} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {TRANSACTION_JOURNAL_MAX_BYTES} from '../src/bounded-private-file-read.mjs';
import {PQ_PAY_PROGRESS_RESERVE_BYTES,PQ_PAY_QUERY_RESERVE_BYTES} from '../src/wallet-pq-pay-progress.mjs';
import {PQ_PROGRESS_RESPONSE_BYTES} from '../src/wallet-pq-progress.mjs';
import {preparePQTypedActionReview,signPQReviewedTypedAction} from '../src/features/pq-transaction/typed-action-caller.mjs';
import {createPQTypedOriginalFromMember} from '../src/wallet-pq-typed-original.mjs';
import vectors from '../src/features/pq-transaction/invoice-review-data.fixture.mjs';
const vector=JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/pq-public-http-af1cbaf.json.gz',import.meta.url)),{maxOutputLength:8*1024*1024})),v=vector.originals.find(r=>r.name==='transfer-lost-response'),account=vector.owner;
const original=createPQOriginalRecord({account,kind:'pq-transfer',operationId:'QA-progress-original',request:preparePQTransferTransport(Buffer.from(v.wire,'base64'))});
const packet=name=>{const row=vector.http.find(r=>r.name===name);return {phase:row.method==='POST'?'submission':'read',statusCode:row.statusCode,text:Buffer.from(row.bodyWire,'base64').toString('utf8')};};
const unknown=packet('transfer-outcome-unknown'),committed=packet('transfer-original-reconciled'),guard=()=>{};
// Actual private journal + exact producer public fixtures, not a live sender,
// user account, transport grant, source qualification or chain finality.
async function fixture(t,record=original){
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-pq-progress-')),filePath=path.join(directory,'journal.json'),fault={armed:false,mode:null,writes:0};t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const io={...fs,rename:async(...args)=>{if(fault.armed){fault.writes++;if(fault.mode==='before')throw false;}await fs.rename(...args);if(fault.armed&&fault.mode==='after')throw false;}};
 const store=new FileTransactionIntentStore({filePath,io});await store.reserveOriginal(account,'pq-transfer');store.captureOriginal(account,record,'pq-transfer');await store.saveOriginal(account,record.hash,guard);fault.writes=0;fault.armed=true;
 return {directory,filePath,store,fault,cold:()=>new FileTransactionIntentStore({filePath}),read:()=>fs.readFile(filePath,'utf8')};
}
test('PQ submission marker is durable before acknowledgement and cold status never returns to unsubmitted',async t=>{
 const f=await fixture(t),before=await f.read();assert.equal((await f.store.pqSummaries(account))[0].status,'pq-signed-unsubmitted');assert.equal(await f.read(),before);
 assert.deepEqual(await f.store.beginPQSubmission(account,original.hash,guard),{created:true,status:'submission-unknown'});assert.equal(JSON.parse(await f.read()).schemaVersion,9);
 assert.equal((await f.cold().readPQProgress(account,original.hash,guard)).status,'submission-unknown');assert.equal((await f.cold().pqSummaries(account))[0].status,'pq-submission-unknown');assert.equal((await f.store.beginPQSubmission(account,original.hash,guard)).created,false);assert.equal(f.fault.writes,1);
 await assert.rejects(f.cold().reserveOriginal(account,'pq-transfer'));assert.deepEqual(await f.cold().readPQOriginals(account,guard),[original]);
});
test('late result after lock saves original inclusion observation without a live key lease or replay',async t=>{
 const f=await fixture(t),lifecycle=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>{},inProcess:true},focused:()=>true,schedule:()=>null,unschedule:()=>{}});lifecycle.setAccount(account);await lifecycle.unlock();
 await lifecycle.run(g=>f.store.beginPQSubmission(account,original.hash,()=>g.assert()));lifecycle.setFocused(false);assert.equal(lifecycle.status().locked,true);
 // Storage continuation after returned effect is intentionally guard-free;
 // neither a signer nor transport can be selected through this method.
 await f.store.savePQSubmissionResult(account,original.hash,committed);
 const cold=f.cold(),result=await cold.readPQProgress(account,original.hash,guard);assert.equal(result.status,'inclusion-observed');assert.equal(result.storageConfirmed,true);assert.equal(result.retryAuthorized,false);assert.equal(result.consensusFinality,false);assert.equal((await cold.pqSummaries(account))[0].status,'pq-inclusion-observed');
 assert.equal((await cold.saveOriginal(account,original.hash,guard)).submitted,true);assert.equal((await cold.reconcilePQOriginal(account,original.hash,guard)).submissionStatus,'inclusion-observed');assert.deepEqual(await cold.readPQOriginals(account,guard),[original]);
});
test('actual producer rejection stays distinct from unsubmitted/unknown and never permits a replay',async t=>{
 const v=vector.originals.find(row=>row.name==='transfer-after-revocation'),rejected=createPQOriginalRecord({account,kind:'pq-transfer',operationId:'QA-rejected-original',request:preparePQTransferTransport(Buffer.from(v.wire,'base64'))}),f=await fixture(t,rejected);
 await f.store.beginPQSubmission(account,rejected.hash,guard);await f.store.savePQSubmissionResult(account,rejected.hash,packet('transfer-rejected-after-revocation'));
 const result=await f.cold().readPQProgress(account,rejected.hash,guard);assert.equal(result.status,'rejection-observed');assert.equal(result.retryAuthorized,false);assert.equal(result.clearsOriginal,false);assert.equal((await f.cold().pqSummaries(account))[0].status,'pq-rejection-observed');assert.equal((await f.store.beginPQSubmission(account,rejected.hash,guard)).created,false);
 const before=await f.read();await f.store.savePQSubmissionResult(account,rejected.hash,{phase:'read',statusCode:202,text:JSON.stringify({status:'unknown',committed:false,source:'comet-rpc',nativeTransactionHash:rejected.hash,readbackUrl:'/transactions/pq/originals/'+rejected.hash,amount:'0',fee:'0',nonce:'0',executionHeight:'0'})});assert.equal(await f.read(),before);
});
test('real 202 then GET inclusion advances same original; duplicate callbacks and later UNKNOWN do not rewrite or regress',async t=>{
 const f=await fixture(t);await f.store.beginPQSubmission(account,original.hash,guard);await f.store.savePQSubmissionResult(account,original.hash,unknown);assert.equal((await f.cold().readPQProgress(account,original.hash,guard)).status,'submission-unknown');
 await f.store.savePQSubmissionResult(account,original.hash,committed);const before=await f.read(),writes=f.fault.writes;
 assert.equal((await f.store.savePQSubmissionResult(account,original.hash,committed)).changed,false);await f.store.savePQSubmissionResult(account,original.hash,unknown);assert.equal(await f.read(),before);assert.equal(f.fault.writes,writes);assert.equal((await f.store.readPQProgress(account,original.hash,guard)).status,'inclusion-observed');
});
test('marker write lost ACK never admits a second outward attempt, even after cold reopen',async t=>{
 const f=await fixture(t);f.fault.mode='after';await assert.rejects(f.store.beginPQSubmission(account,original.hash,guard));f.fault.mode=null;
 assert.equal((await f.store.readPQProgress(account,original.hash,guard)).status,'submission-unknown');assert.equal((await f.store.beginPQSubmission(account,original.hash,guard)).created,false);assert.equal((await f.cold().beginPQSubmission(account,original.hash,guard)).created,false);assert.equal(f.fault.writes,1);
});
test('marker write before commit fails closed in process and cannot manufacture successful admission',async t=>{
 const f=await fixture(t),before=await f.read();f.fault.mode='before';await assert.rejects(f.store.beginPQSubmission(account,original.hash,guard));f.fault.mode=null;assert.equal(await f.read(),before);
 await assert.rejects(f.store.beginPQSubmission(account,original.hash,guard),{data:{code:'PQ_SUBMISSION_RECONCILE_REQUIRED'}});assert.equal((await f.store.readPQProgress(account,original.hash,guard)).storageConfirmed,false);assert.equal(f.fault.writes,1);
});
test('result save lost ACK reconciles readonly, preserving raw result and distinct falsy storage cause',async t=>{
 const f=await fixture(t);await f.store.beginPQSubmission(account,original.hash,guard);f.fault.mode='after';await assert.rejects(f.store.savePQSubmissionResult(account,original.hash,committed));f.fault.mode=null;const writes=f.fault.writes,before=await f.read();
 const result=await f.store.readPQProgress(account,original.hash,guard);assert.equal(result.storageConfirmed,true);assert.equal(result.status,'inclusion-observed');assert.deepEqual(result.storageCause,{kind:'boolean',value:false,code:null});assert.equal(f.fault.writes,writes);assert.equal(await f.read(),before);
 f.store.selectPQProgressOutcome(account,original.hash,slot=>{assert.equal(slot.storageRawPresent,true);assert.equal(slot.storageRaw,false);assert.equal(slot.latestResult.text,committed.text);});
 await f.store.savePQSubmissionResult(account,original.hash,committed);assert.equal(f.fault.writes,writes);
});
test('failed result save retains complete response in memory; explicit local flush writes it without another submission',async t=>{
 const f=await fixture(t);await f.store.beginPQSubmission(account,original.hash,guard);f.fault.mode='before';await assert.rejects(f.store.savePQSubmissionResult(account,original.hash,committed));f.fault.mode=null;
 const held=await f.store.readPQProgress(account,original.hash,guard);assert.equal(held.status,'inclusion-observed');assert.equal(held.storageConfirmed,false);assert.equal(held.localResultHeld,true);assert.equal((await f.cold().readPQProgress(account,original.hash,guard)).status,'submission-unknown');
 const result=await f.store.flushPQProgressResult(account,original.hash,guard);assert.equal(result.status,'inclusion-observed');assert.equal(result.retryAuthorized,false);assert.equal((await f.cold().readPQProgress(account,original.hash,guard)).status,'inclusion-observed');assert.equal((await f.cold().beginPQSubmission(account,original.hash,guard)).created,false);
});
test('read IO failure after returned response keeps raw bytes before validation and explicit flush binds the same original',async t=>{
 const f=await fixture(t);await f.store.beginPQSubmission(account,original.hash,guard);const open=f.store.io.open;let armed=true;f.store.io.open=async(file,...args)=>{if(armed&&file===f.filePath){armed=false;throw Error('QA_READ_IO_FAILURE');}return open(file,...args);};
 await assert.rejects(f.store.savePQSubmissionResult(account,original.hash,committed));f.store.io.open=open;f.store.selectPQProgressOutcome(account,original.hash,slot=>{assert.equal(slot.latestResult.text,committed.text);assert.equal(slot.unparsedResult.text,committed.text);assert.equal(slot.storageRawPresent,true);});
 assert.equal((await f.cold().readPQProgress(account,original.hash,guard)).status,'submission-unknown');await f.store.flushPQProgressResult(account,original.hash,guard);assert.equal((await f.cold().readPQProgress(account,original.hash,guard)).status,'inclusion-observed');assert.equal((await f.store.beginPQSubmission(account,original.hash,guard)).created,false);
});
test('fresh durable inclusion wins over stale in-process UNKNOWN during later callback and failure metadata',async t=>{
 const f=await fixture(t);await f.store.beginPQSubmission(account,original.hash,guard);await f.cold().savePQSubmissionResult(account,original.hash,committed);const before=await f.read();assert.equal((await f.store.readPQProgress(account,original.hash,guard)).status,'inclusion-observed');
 await f.store.savePQSubmissionResult(account,original.hash,unknown);assert.equal(await f.read(),before);await f.store.savePQSubmissionFailure(account,original.hash,false);assert.equal((await f.cold().readPQProgress(account,original.hash,guard)).status,'inclusion-observed');assert.equal((await f.store.pqSummaries(account))[0].status,'pq-inclusion-observed');
});
test('unreconciled signing save cannot enter submission even when its original bytes reached disk',async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-pq-sign-save-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));const filePath=path.join(directory,'journal.json');let armed=false;const io={...fs,rename:async(...args)=>{await fs.rename(...args);if(armed)throw false;}};
 const store=new FileTransactionIntentStore({filePath,io});await store.reserveOriginal(account,'pq-transfer');store.captureOriginal(account,original,'pq-transfer');armed=true;await assert.rejects(store.saveOriginal(account,original.hash,guard));armed=false;await assert.rejects(store.beginPQSubmission(account,original.hash,guard),{data:{code:'PQ_ORIGINAL_RECONCILE_REQUIRED'}});
 const before=JSON.parse(await fs.readFile(filePath,'utf8'));assert.equal(before.schemaVersion,6);assert.equal('pqProgress' in before,false);await store.reconcilePQOriginal(account,original.hash,guard);assert.equal((await store.beginPQSubmission(account,original.hash,guard)).created,true);
});
test('private response capacity is checked before another submission marker without pruning originals',async t=>{
 const f=await fixture(t),merchant=vectors.envelope.owner,chainId=vectors.envelope.networkHex,intentId='npi_'+'ab'.repeat(24);
 const keys=await createPQWalletKeyHandle({chainId,owner:merchant});t.after(()=>destroyPQWalletKeyHandle(keys));const pair=pqPublicBindingToRegistrationKeys(readPQWalletKeyPublic(keys));
 const dto={owner:merchant,executionHeight:'100',ledgerNonce:'1',algorithmVersion:'YNX-BATCH/v0.1',enabled:true,policyVersion:'YNX-ACCOUNT-POLICY/v1',networkId:chainId,enableAt:'10',activeRevision:'1',records:[{algorithmVersion:'YNX-BATCH/v0.1',owner:merchant,pkA:pair.pkA,pkB:pair.pkB,revision:'1',registeredAt:'10',activeFrom:'11',ledgerNonce:'1'}]};
 const snapshot=parsePQAccountAuthorization(dto,{owner:merchant,chainId,nativeChainId:'6423'}),action={chainId,nativeChainId:'6423',owner:merchant,nonce:'2',fee:'1',kind:'invoice_terms',payload:{...vectors.vectors.find(v=>v.kind==='invoice_terms').input,keyEpoch:'1',payer:'0x'+'22'.repeat(20)}};
 const at=Date.parse('2026-11-01T00:00:00Z'),review=preparePQTypedActionReview(snapshot,action,{account:merchant,networkId:chainId,operationId:'PUBLIC-capacity-pay',createdAt:new Date(at).toISOString(),expiresAt:new Date(at+60000).toISOString()},null);
 const member=signPQReviewedTypedAction(review,snapshot,keys,{account:merchant,networkId:chainId},at),payOriginal=createPQTypedOriginalFromMember(member,{review,reviewSnapshot:dto,signingSnapshot:dto});
 await f.store.reserveOriginal(merchant,'pq-typed-action');f.store.captureOriginal(merchant,payOriginal,'pq-typed-action');await f.store.saveOriginal(merchant,payOriginal.hash,guard);
 const {target}=await f.store.bindPQPaySubmissionTarget(merchant,payOriginal.hash,{hash:payOriginal.hash,kind:'invoice_terms',intentId},guard);
 const retained=[original];await f.store.beginPQSubmission(account,original.hash,guard);await f.store.savePQSubmissionResult(account,original.hash,{...committed,text:committed.text+' '.repeat(500000-Buffer.byteLength(committed.text))});
 for(let i=0;i<4;i++){
  const other='0x'+(32+i).toString(16).repeat(20),handle=await createPQWalletKeyHandle({chainId:vector.networkId,owner:other});t.after(()=>destroyPQWalletKeyHandle(handle));
  const p=pqPublicBindingToRegistrationKeys(readPQWalletKeyPublic(handle)),s=parsePQAccountAuthorization({owner:other,executionHeight:'30',ledgerNonce:'1',algorithmVersion:'YNX-BATCH/v0.1',enabled:true,policyVersion:'YNX-ACCOUNT-POLICY/v1',networkId:vector.networkId,enableAt:'10',activeRevision:'1',records:[{algorithmVersion:p.algorithmVersion,owner:other,pkA:p.pkA,pkB:p.pkB,revision:'1',registeredAt:'10',activeFrom:'20',ledgerNonce:'1'}]},{chainId:vector.networkId,nativeChainId:'6423',owner:other});
  const record=createPQOriginalRecord({account:other,kind:'pq-transfer',operationId:`QA-capacity-${i}`,request:signPQWalletNativeTransfer(handle,{chainId:vector.networkId,nativeChainId:'6423',from:other,to:'0x'+'33'.repeat(20),amount:'1',fee:'1',nonce:'2'},s)});
  await f.store.reserveOriginal(other,'pq-transfer');f.store.captureOriginal(other,record,'pq-transfer');await f.store.saveOriginal(other,record.hash,guard);await f.store.beginPQSubmission(other,record.hash,guard);
  const body=JSON.stringify({status:'unknown',committed:false,source:'comet-rpc',nativeTransactionHash:record.hash,readbackUrl:'/transactions/pq/originals/'+record.hash,amount:'0',fee:'0',nonce:'0',executionHeight:'0'});
  await f.store.savePQSubmissionResult(other,record.hash,{phase:'read',statusCode:202,text:body+' '.repeat(500000-Buffer.byteLength(body))});retained.push(record);
 }
 const before=await f.read(),writes=f.fault.writes,needed=PQ_PAY_PROGRESS_RESERVE_BYTES+PQ_PAY_QUERY_RESERVE_BYTES;
 assert.ok(Buffer.byteLength(before)<TRANSACTION_JOURNAL_MAX_BYTES);assert.ok(Buffer.byteLength(before)+needed>TRANSACTION_JOURNAL_MAX_BYTES);
 await assert.rejects(f.store.beginPQSubmission(merchant,payOriginal.hash,guard,target),{data:{code:'PQ_SUBMISSION_STORAGE_CAPACITY'}});
 assert.equal(await f.read(),before);assert.equal(f.fault.writes,writes);assert.deepEqual(await f.store.readPQOriginals(merchant,guard),[payOriginal]);
 for(const record of retained)assert.deepEqual(await f.store.readPQOriginals(record.account,guard),[record]);
});
test('PUBLIC typed preparation reserves response capacity before another original enters submission',async t=>{
 const f=await fixture(t),occupied=Buffer.byteLength(await f.read()),other='0x'+'9'.repeat(40),budget=TRANSACTION_JOURNAL_MAX_BYTES-PQ_ORIGINAL_RESERVE_BYTES-occupied-65536;
 await f.store.reserveOriginal(other,'pq-typed-action',{reserveBytes:budget});const before=await f.read(),writes=f.fault.writes;
 assert.ok(Buffer.byteLength(before)+budget+PQ_PROGRESS_RESPONSE_BYTES+4096>TRANSACTION_JOURNAL_MAX_BYTES);
 await assert.rejects(f.store.beginPQSubmission(account,original.hash,guard),{data:{code:'PQ_SUBMISSION_STORAGE_CAPACITY'}});
 assert.equal(await f.read(),before);assert.equal(f.fault.writes,writes);
 assert.equal((await f.cold().unresolvedPreparation(other)).maxBytes,budget);assert.deepEqual(await f.cold().readPQOriginals(account,guard),[original]);
});
test('PUBLIC entered original reserves response capacity before another typed preparation',async t=>{
 const f=await fixture(t);await f.store.beginPQSubmission(account,original.hash,guard);
 const before=await f.read(),writes=f.fault.writes,other='0x'+'9'.repeat(40),budget=TRANSACTION_JOURNAL_MAX_BYTES-PQ_ORIGINAL_RESERVE_BYTES-Buffer.byteLength(before)-65536;
 assert.ok(Buffer.byteLength(before)+budget+PQ_PROGRESS_RESPONSE_BYTES+4096>TRANSACTION_JOURNAL_MAX_BYTES);
 await assert.rejects(f.store.reserveOriginal(other,'pq-typed-action',{reserveBytes:budget}));
 assert.equal(await f.read(),before);assert.equal(f.fault.writes,writes);assert.equal(await f.cold().unresolvedPreparation(other),null);
 assert.equal((await f.cold().readPQProgress(account,original.hash,guard)).status,'submission-unknown');assert.deepEqual(await f.cold().readPQOriginals(account,guard),[original]);
});
test('PUBLIC two entered originals each reserve response capacity before a typed preparation',async t=>{
 const f=await fixture(t),other='0x'+'22'.repeat(20),handle=await createPQWalletKeyHandle({chainId:vector.networkId,owner:other});t.after(()=>destroyPQWalletKeyHandle(handle));
 const p=pqPublicBindingToRegistrationKeys(readPQWalletKeyPublic(handle)),s=parsePQAccountAuthorization({owner:other,executionHeight:'30',ledgerNonce:'1',algorithmVersion:'YNX-BATCH/v0.1',enabled:true,policyVersion:'YNX-ACCOUNT-POLICY/v1',networkId:vector.networkId,enableAt:'10',activeRevision:'1',records:[{algorithmVersion:p.algorithmVersion,owner:other,pkA:p.pkA,pkB:p.pkB,revision:'1',registeredAt:'10',activeFrom:'20',ledgerNonce:'1'}]},{chainId:vector.networkId,nativeChainId:'6423',owner:other});
 const second=createPQOriginalRecord({account:other,kind:'pq-transfer',operationId:'PUBLIC-second',request:signPQWalletNativeTransfer(handle,{chainId:vector.networkId,nativeChainId:'6423',from:other,to:'0x'+'33'.repeat(20),amount:'1',fee:'1',nonce:'2'},s)});
 await f.store.reserveOriginal(other,'pq-transfer');f.store.captureOriginal(other,second,'pq-transfer');await f.store.saveOriginal(other,second.hash,guard);
 await f.store.beginPQSubmission(account,original.hash,guard);await f.store.beginPQSubmission(other,second.hash,guard);
 const before=await f.read(),writes=f.fault.writes,third='0x'+'9'.repeat(40),one=PQ_PROGRESS_RESPONSE_BYTES+4096,budget=TRANSACTION_JOURNAL_MAX_BYTES-Buffer.byteLength(before)-one-65536;
 assert.ok(Buffer.byteLength(before)+budget+one<TRANSACTION_JOURNAL_MAX_BYTES);assert.ok(Buffer.byteLength(before)+budget+2*one>TRANSACTION_JOURNAL_MAX_BYTES);
 await assert.rejects(f.store.reserveOriginal(third,'pq-typed-action',{reserveBytes:budget}));assert.equal(await f.read(),before);assert.equal(f.fault.writes,writes);
 assert.equal(await f.cold().unresolvedPreparation(third),null);for(const record of [original,second]){assert.equal((await f.cold().readPQProgress(record.account,record.hash,guard)).status,'submission-unknown');assert.deepEqual(await f.cold().readPQOriginals(record.account,guard),[record]);}
});
test('first falsy operation cause stays separate from later storage cause and never exposes error payload',async t=>{
 const f=await fixture(t);await f.store.beginPQSubmission(account,original.hash,guard);await f.store.savePQSubmissionFailure(account,original.hash,false);f.fault.mode='before';await assert.rejects(f.store.savePQSubmissionResult(account,original.hash,committed));f.fault.mode=null;
 const state=await f.store.readPQProgress(account,original.hash,guard);assert.deepEqual(state.firstCause,{kind:'boolean',value:false,code:null});assert.deepEqual(state.storageCause,{kind:'boolean',value:false,code:null});await f.store.flushPQProgressResult(account,original.hash,guard);
 const before=await f.read();await f.store.savePQSubmissionFailure(account,original.hash,'QA-secret-message-not-for-journal');assert.equal((await f.store.readPQProgress(account,original.hash,guard)).firstCause.value,false);assert.equal((await f.read()).includes('QA-secret-message'),false);assert.equal(await f.read(),before);
});
test('wrong hash/wire or conflicting inclusion cannot replace the observed original',async t=>{
 const f=await fixture(t);await f.store.beginPQSubmission(account,original.hash,guard);await f.store.savePQSubmissionResult(account,original.hash,committed);const before=await f.read(),body=JSON.parse(committed.text);body.executionHeight=String(Number(body.executionHeight)+1);body.transaction.blockNumber++;
 await assert.rejects(f.store.savePQSubmissionResult(account,original.hash,{...committed,text:JSON.stringify(body)}),{code:'PQ_PROGRESS_OBSERVATION_CONFLICT'});assert.equal(await f.read(),before);assert.equal((await f.store.readPQProgress(account,original.hash,guard)).status,'inclusion-observed');
 const bad=JSON.parse(committed.text);bad.nativeTransactionHash='0x'+'00'.repeat(32);await assert.rejects(f.store.savePQSubmissionResult(account,original.hash,{...committed,text:JSON.stringify(bad)}));assert.equal(await f.read(),before);
});
test('cold journal tampering fails closed; previous reader refuses v9 without rewriting it',async t=>{
 const {FileTransactionIntentStore:OldStore}=await import('/Users/huangjiahao/.ynx-build-capacity-20261011/wallet-r33-payload-consumer-20261018/apps/wallet-desktop/src/transaction-intent-store.mjs');
 const f=await fixture(t);await f.store.beginPQSubmission(account,original.hash,guard);await f.store.savePQSubmissionResult(account,original.hash,committed);const before=await f.read();await assert.rejects(new OldStore({filePath:f.filePath}).readPQOriginals(account,guard));assert.equal(await f.read(),before);
 const changed=JSON.parse(before);changed.pqProgress[0].abciTransactionHash=changed.pqProgress[0].nativeTransactionHash;await fs.writeFile(f.filePath,JSON.stringify(changed)+'\n',{mode:0o600});const corrupt=await f.read();await assert.rejects(f.cold().readPQProgress(account,original.hash,guard));assert.equal(await f.read(),corrupt);
});
test('normal pending caller displays real progress rather than calling an entered submission unsubmitted',async t=>{
 const f=await fixture(t);await f.store.beginPQSubmission(account,original.hash,guard);const service=new TransactionSubmissions({intentStore:f.store});let rows=projectPendingTransactions({ok:true,value:await service.list(account)},account);assert.equal(rows[0].status,'pq-submission-unknown');
 await f.store.savePQSubmissionResult(account,original.hash,committed);rows=projectPendingTransactions({ok:true,value:await service.list(account)},account);assert.equal(rows[0].status,'pq-inclusion-observed');assert.equal(rows[0].canRetryExact,false);assert.equal('wire' in rows[0],false);assert.equal('text' in rows[0],false);
});
for(const mode of ['enter','enter-failed','result'])for(const same of [true,false])test(`PUBLIC pending view detects original progress ${mode} for ${same?'same':'different'} account`,async t=>{
 const f=await fixture(t),selected=same?account:'0x'+'44'.repeat(20);if(mode==='result')await f.store.beginPQSubmission(account,original.hash,guard);
 const read=f.store.pqSummaries.bind(f.store);let signal,release;const entered=new Promise(r=>{signal=r;}),gate=new Promise(r=>{release=r;});f.store.pqSummaries=async a=>{const result=await read(a);signal();await gate;return result;};const service=new TransactionSubmissions({intentStore:f.store}),pending=service.list(selected);await entered;
 if(mode==='enter')await f.store.beginPQSubmission(account,original.hash,guard);else if(mode==='enter-failed'){f.fault.mode='before';await assert.rejects(f.store.beginPQSubmission(account,original.hash,guard));f.fault.mode=null;}else await f.store.savePQSubmissionResult(account,original.hash,committed);
 f.store.pqSummaries=read;release();if(same){await assert.rejects(pending,e=>e.data?.code==='TRANSACTION_PENDING_SNAPSHOT_CHANGED');const rows=await service.list(account);assert.equal(rows[0].hash,original.hash);assert.equal(rows[0].status,mode==='result'?'pq-inclusion-observed':'pq-submission-unknown');assert.equal(rows[0].canRetryExact,false);}else assert.deepEqual(await pending,[]);
});
for(const same of [true,false])for(const outcome of ['success','failure'])test(`PUBLIC pending view notices original progress write completion ${outcome} for ${same?'same':'different'} account`,async t=>{
 const f=await fixture(t);await f.store.beginPQSubmission(account,original.hash,guard);const rename=f.store.io.rename;let writerEntered,writerRelease,readEntered,readRelease;const writing=new Promise(r=>{writerEntered=r;}),writeGate=new Promise(r=>{writerRelease=r;}),reading=new Promise(r=>{readEntered=r;}),readGate=new Promise(r=>{readRelease=r;});f.store.io.rename=async(...args)=>{writerEntered();await writeGate;if(outcome==='failure')throw false;return rename(...args);};
 const saving=f.store.savePQSubmissionResult(account,original.hash,committed);await writing;const read=f.store.pqSummaries.bind(f.store);f.store.pqSummaries=async a=>{const result=await read(a);readEntered();await readGate;return result;};const service=new TransactionSubmissions({intentStore:f.store}),pending=service.list(same?account:'0x'+'44'.repeat(20));await reading;writerRelease();if(outcome==='failure')await assert.rejects(saving);else await saving;f.store.pqSummaries=read;readRelease();if(same){await assert.rejects(pending,e=>e.data?.code==='TRANSACTION_PENDING_SNAPSHOT_CHANGED');const rows=await service.list(account);assert.equal(rows[0].status,'pq-inclusion-observed');assert.equal(rows[0].resultStorageConfirmed,outcome==='success');assert.equal(rows[0].canRetryExact,false);}else assert.deepEqual(await pending,[]);
});
test('PUBLIC in-flight original observation fences same original submission marker',async t=>{
 const f=await fixture(t),before=await f.read();let entered,release;const ready=new Promise(r=>{entered=r;}),gate=new Promise(r=>{release=r;});const read=f.store.withPQReadObservation(account,original.hash,guard,async()=>{entered();await gate;return 'PUBLIC original observation';});await ready;
 try{await assert.rejects(f.store.beginPQSubmission(account,original.hash,guard),e=>e.data?.code==='PQ_ORIGINAL_OBSERVATION_IN_PROGRESS');assert.equal(await f.read(),before);}finally{release();await read;}
 assert.equal((await f.store.beginPQSubmission(account,original.hash,guard)).created,true);
});
test('PUBLIC observation arriving during marker write prevents admission until original remains UNKNOWN',async t=>{
 const f=await fixture(t),rename=f.store.io.rename;let writeEntered,writeRelease,readEntered,readRelease;const readyWrite=new Promise(r=>{writeEntered=r;}),gateWrite=new Promise(r=>{writeRelease=r;}),readyRead=new Promise(r=>{readEntered=r;}),gateRead=new Promise(r=>{readRelease=r;});f.store.io.rename=async(...args)=>{writeEntered();await gateWrite;return rename(...args);};
 const admission=f.store.beginPQSubmission(account,original.hash,guard);await readyWrite;const read=f.store.withPQReadObservation(account,original.hash,guard,async()=>{readEntered();await gateRead;return 'PUBLIC original observation';});await readyRead;writeRelease();try{await assert.rejects(admission,e=>e.data?.code==='PQ_ORIGINAL_OBSERVATION_IN_PROGRESS');}finally{readRelease();await read;}
 f.store.selectPQProgressOutcome(account,original.hash,slot=>{assert.equal(slot.firstRawPresent,true);assert.equal(slot.firstRaw.data.code,'PQ_ORIGINAL_OBSERVATION_IN_PROGRESS');assert.equal(slot.storageRawPresent,false);});const cold=await f.cold().readPQProgress(account,original.hash,guard);assert.equal(cold.status,'submission-unknown');assert.equal(cold.retryAuthorized,false);assert.equal((await f.store.beginPQSubmission(account,original.hash,guard)).created,false);
});
test('PUBLIC acknowledged original marker fences new observation until its original outcome settles',async t=>{
 const f=await fixture(t);assert.equal((await f.store.beginPQSubmission(account,original.hash,guard)).created,true);let reads=0;await assert.rejects(f.store.withPQReadObservation(account,original.hash,guard,async()=>{reads++;}),e=>e.data?.code==='PQ_SUBMISSION_RESULT_IN_PROGRESS');assert.equal(reads,0);
 await f.store.savePQSubmissionFailure(account,original.hash,false);assert.equal(await f.store.withPQReadObservation(account,original.hash,guard,async()=>{reads++;return 'PUBLIC readonly';}),'PUBLIC readonly');assert.equal(reads,1);const cold=await f.cold().readPQProgress(account,original.hash,guard);assert.equal(cold.status,'submission-unknown');assert.equal(cold.retryAuthorized,false);
});
test('PUBLIC completed original observation during marker write still fences admission',async t=>{
 const f=await fixture(t),rename=f.store.io.rename;let entered,release;const ready=new Promise(r=>{entered=r;}),gate=new Promise(r=>{release=r;});f.store.io.rename=async(...args)=>{entered();await gate;return rename(...args);};
 const admission=f.store.beginPQSubmission(account,original.hash,guard);await ready;assert.equal(await f.store.withPQReadObservation(account,original.hash,guard,async()=> 'PUBLIC original observation'),'PUBLIC original observation');release();await assert.rejects(admission,e=>e.data?.code==='PQ_ORIGINAL_OBSERVATION_IN_PROGRESS');const cold=await f.cold().readPQProgress(account,original.hash,guard);assert.equal(cold.status,'submission-unknown');assert.equal(cold.retryAuthorized,false);
});
for(const other of [{account,hash:'0x'+'44'.repeat(32)},{account:'0x'+'44'.repeat(20),hash:original.hash}])test(`PUBLIC observation on different ${other.account===account?'hash':'account'} does not fence original marker`,async t=>{
 const f=await fixture(t);let entered,release;const ready=new Promise(r=>{entered=r;}),gate=new Promise(r=>{release=r;});const read=f.store.withPQReadObservation(other.account,other.hash,guard,async()=>{entered();await gate;return 'PUBLIC scope control';});await ready;try{assert.equal((await f.store.beginPQSubmission(account,original.hash,guard)).created,true);}finally{release();await read;}await f.store.savePQSubmissionFailure(account,original.hash,false);const cold=await f.cold().readPQProgress(account,original.hash,guard);assert.equal(cold.status,'submission-unknown');assert.equal(cold.retryAuthorized,false);
});
for(const failure of [null,undefined,Error('PUBLIC guard failure')])test(`PUBLIC ${failure===null?'null':failure===undefined?'undefined':'Error'} marker guard failure retains storage cause and UNKNOWN`,async t=>{
 const f=await fixture(t),rename=f.store.io.rename;let wrote=false;f.store.io.rename=async(...args)=>{await rename(...args);wrote=true;};const guardAfterWrite=()=>{if(wrote)throw failure;};let caught=Symbol('not-thrown');try{await f.store.beginPQSubmission(account,original.hash,guardAfterWrite);}catch(e){caught=e;}assert.equal(caught,failure);
 f.store.selectPQProgressOutcome(account,original.hash,slot=>{assert.equal(slot.storageRawPresent,true);assert.equal(slot.storageRaw,failure);assert.equal(slot.firstRawPresent,false);});const cold=await f.cold().readPQProgress(account,original.hash,guard);assert.equal(cold.status,'submission-unknown');assert.equal(cold.retryAuthorized,false);
});
