import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import {createOriginalNativePQCustody} from '../src/wallet-pq-native-custody.mjs';
import {decodePQTransferRequest} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {pqRegisteredPublicBinding} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {isolatedReview,publicTransfer} from './helpers/isolated-transfer-member.mjs';

// Exercise the real JS owner against the N-API return shape. The Member comes
// from a fresh ephemeral SDK key. This seam has no real Native or ledger.
function isolatedOwner(data,{loseAck=false,late=false,firstCause=false}={}){
  const counts={once:0,copy:0,close:0,release:0};
  const raw=()=>({callStatus:0,copyStatus:0,primitiveStatus:0,cleanupStatus:2,selected:true,member:Buffer.from(data.wire)});
  const v2=()=>{
    const outcome=Buffer.alloc(16),memberBuffer=Buffer.alloc(98304);
    outcome.writeBigUInt64LE(BigInt(data.wire.length));outcome.writeUInt32LE(2,12);memberBuffer.set(data.wire);
    return {nativeStatus:0,callStatus:0,outcome,memberBuffer};
  };
  const api={
    originalPQV2Capabilities:()=>2,
    originalPQReadOriginalV2:()=>assert.fail('No cold reads during the signing callback'),
    originalPQTransactionOnceV2(id,operation){
      assert.equal(id,1n);assert.match(operation.toString('ascii'),/^[a-z0-9_-]+$/i);
      counts.once++;if(loseAck)throw firstCause;return v2();
    },
    originalPQCopyOutcomeV2(id){
      assert.equal(id,1n);counts.copy++;
      if(late&&!counts.close)throw Error('isolated V2 copy not yet available');
      return v2();
    },
    originalPQOpen:()=>({status:0,ownerId:1n}),
    originalPQCurrent:()=>0,originalPQRetire:()=>0,
    originalPQTransactionOnce(id){assert.equal(id,1n);counts.once++;if(loseAck)throw firstCause;return raw();},
    originalPQCopyOutcome(id){
      assert.equal(id,1n);counts.copy++;
      if(late&&!counts.close)throw Error('isolated copy not yet available');
      // PQTXCopy reports callStatus=0 for the copy, not for PQTXOnce.
      return raw();
    },
    originalPQClose(){counts.close++;return 0;},originalPQReleaseClosed(){counts.release++;return 0;}
  };
  api.originalPQCapabilities=()=>3;
  api.originalPQOpenInitial=api.originalPQOpen;
  api.originalPQInitialOnce=api.originalPQTransactionOnce;
  const custody=createOriginalNativePQCustody({load:()=>api});
  const open=binding=>custody.open(Buffer.from('PUBLIC disposable holder input'),'A'.repeat(43),binding);
  function captureNative(binding,request,capture){
    const owner=open(binding);
    let failed=false,failure,result;
    try{result=owner.transactionOnce(request,capture);}catch(error){failed=true;failure=error;}
    try{owner.close(capture);}catch(error){if(!failed)throw error;}
    if(failed)throw failure;
    return result;
  }
  return {open,counts,captureNative,custody};
}

test('same-owner retained copies preserve the first outcome without completing a lost signing acknowledgement',async t=>{
  const data=await publicTransfer(),{wire,account}=data,{transportHash:hash}=decodePQTransferRequest(wire);
  for(const late of [false,true])await t.test(late?'copy available only after close':'immediate copy after a falsy throw',async t=>{
    const firstCause=late?Error('isolated lost acknowledgement'):false;
    const h=isolatedOwner(data,{loseAck:true,late,firstCause});
    const f=await isolatedReview(t,data,wire,h);
    const thrown=await f.approve().then(()=>assert.fail('must retain original failure'),cause=>cause);
    assert.equal(thrown,firstCause);
    assert.deepEqual(f.counts,{captures:1,completed:0});
    const retained=f.store.localOriginal(account);
    assert.equal(retained.originalCausePresent,true);assert.equal(retained.originalCause,firstCause);
    assert.deepEqual(retained.pqMemberData,wire);assert.equal(retained.pq,null);
    await assert.rejects(f.store.saveOriginal(account,hash,()=>{}));
    await assert.rejects(f.approve);await assert.rejects(f.request,e=>e.data?.code==='PQ_ORIGINAL_RECONCILE_REQUIRED');
    assert.equal((await f.cold().unresolvedPreparation(account)).operationId,f.operationId);
    assert.deepEqual(await f.cold().readPQOriginals(account,()=>{}),[]);
    assert.equal(h.counts.once,1);assert.equal(h.counts.close,1);
  });
  await t.test('a direct successful result still completes exactly once',async t=>{
    const h=isolatedOwner(data),f=await isolatedReview(t,data,wire,h);
    const done=await f.approve();
    assert.equal(done.result.submitted,false);assert.equal(done.result.confirmed,false);
    assert.equal((await f.cold().readPQOriginals(account,()=>{}))[0].operationId,f.operationId);
    assert.deepEqual(f.counts,{captures:1,completed:1});assert.equal(h.counts.once,1);assert.equal(h.counts.release,1);
  });
  await t.test('initial-registration owner keeps an unconfirmed copy as opaque DATA only',async t=>{
    const directory=await mkdtemp(join(tmpdir(),'ynx-registration-copy-'));
    t.after(()=>rm(directory,{recursive:true,force:true}));
    const filePath=join(directory,'journal.json'),store=new FileTransactionIntentStore({filePath});
    const operationId='isolated-initial';
    await store.reserveOriginal(account,'pq-account-initial',{operationId});
    // The copied bytes deliberately belong to a transfer. The failed initial
    // call cannot turn any bytes into a verified registration or a permission.
    const h=isolatedOwner(data,{loseAck:true}),owner=h.custody.openInitial(
      Buffer.from('PUBLIC disposable holder input'),'A'.repeat(43),pqRegisteredPublicBinding(data.snapshot),
      {messageOriginal:Buffer.from('PUBLIC'),genesisOriginal:Buffer.from('PUBLIC'),
       genesisPin:Buffer.from(data.chainId,'hex'),nativeChainId:'6423',executionHeight:'6'});
    let captures=0;
    assert.throws(()=>owner.initialOnce(outcome=>{
      captures++;
      assert.equal(outcome.readbackOnly,true);
      assert.equal(store.capturePQAccountInitialMember(account,outcome.member,{operationId},outcome.readbackOnly),null);
    }),cause=>cause===false);
    owner.close(()=>assert.fail('unexpected second capture'));
    assert.equal(captures,1);assert.equal(h.counts.once,1);
    const slot=store.localOriginal(account);
    assert.ok(slot.pqMemberData.equals(wire));assert.equal(slot.pq,null);
    await assert.rejects(store.saveOriginal(account,hash,()=>{}));
    const cold=new FileTransactionIntentStore({filePath});
    assert.equal((await cold.unresolvedPreparation(account)).operationId,operationId);
    assert.deepEqual(await cold.readPQOriginals(account,()=>{}),[]);
  });
  await t.test('callback and result buffers cannot modify the owner’s retained bytes',()=>{
    const h=isolatedOwner(data),owner=h.open(pqRegisteredPublicBinding(data.snapshot));
    const request={messageOriginal:Buffer.from('PUBLIC'),policyOriginal:Buffer.from('PUBLIC'),nativeChainId:'6423',keyVersion:'1',executionHeight:'6'};
    const outcome=owner.transactionOnce(request,v=>v.member.fill(0));
    assert.ok(outcome.member.equals(wire),'callback modified the retained Member');
    outcome.member.fill(0);
    const copy=owner.copyOutcome(()=>assert.fail('must not repeat capture'));
    assert.ok(copy.member.equals(wire),'returned buffer modified the retained Member');assert.equal(copy.readbackOnly,true);copy.member.fill(0);
    owner.close(()=>assert.fail('must not repeat capture'));
    const before=h.counts.copy;
    assert.throws(()=>owner.copyOutcome(()=>{}),{code:'PQ_NATIVE_RETIRED'});
    assert.equal(h.counts.copy,before);
    assert.equal(h.counts.once,1);assert.equal(h.counts.release,1);
  });
});

test('typed Native action cannot complete from a copied result, even when its original signature is valid',async t=>{
  const data=await publicTransfer({typed:true});
  const failure=Error('isolated typed acknowledgement lost');
  const h=isolatedOwner(data,{loseAck:true,firstCause:failure});
  const f=await isolatedReview(t,data,data.wire,h);
  await assert.rejects(f.approve,cause=>cause===failure);
  assert.deepEqual(f.counts,{captures:1,completed:0});
  const slot=f.store.localOriginal(data.account);
  assert.equal(slot.pq,null);assert.ok(slot.pqMemberData.equals(data.wire));
  assert.equal(slot.originalCause,failure);
  assert.equal((await f.cold().unresolvedPreparation(data.account)).kind,'pq-typed-action');
  assert.deepEqual(await f.cold().readPQOriginals(data.account,()=>{}),[]);
  assert.equal(h.counts.once,1);
});
