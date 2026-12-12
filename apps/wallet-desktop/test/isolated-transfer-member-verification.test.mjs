import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {decodePQTransferRequest} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {isolatedReview,publicTransfer} from './helpers/isolated-transfer-member.mjs';

const {decodeMember,encodeMember}=createRequire(import.meta.resolve('@ynx-chain/wallet-auth/pq-wallet-authorization'))('@ynx/batch-v01-candidate');

test('isolated transfer accepts both signatures only; a corrupt original stays held and cannot be saved as signed',async t=>{
  const data=await publicTransfer(),{account,wire}=data;
  await t.test('valid SDK bytes cannot replace independent approval or reserve a preparation',async t=>{
    const f=await isolatedReview(t,data,wire);
    await assert.rejects(f.approveWithoutPermission,e=>e.data?.code==='PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED');
    assert.deepEqual(f.counts,{captures:0,completed:0});
    assert.equal(await f.cold().unresolvedPreparation(account),null);
    assert.deepEqual(await f.cold().readPQOriginals(account,()=>{}),[]);
  });
  await t.test('unmodified SDK pair survives exact cold journal read, without submission',async t=>{
    const f=await isolatedReview(t,data,wire),out=await f.approve();
    assert.equal(out.status,'success');assert.equal(out.result.submitted,false);assert.equal(out.result.confirmed,false);
    const [stored]=await f.cold().readPQOriginals(account,()=>{});
    assert.equal(stored.operationId,f.operationId);assert.equal(stored.wire,wire.toString('base64url'));
    assert.equal(stored.status,'signed-unsubmitted');assert.deepEqual(f.counts,{captures:1,completed:1});
  });
  await t.test('a genuine pair on a different amount cannot satisfy this original review',async t=>{
    const f=await isolatedReview(t,{...data,transfer:{...data.transfer,amount:'6'}},wire);
    await assert.rejects(f.approve,{code:'PQ_REGISTERED_MEMBER_BINDING_MISMATCH'});
    const held=f.store.localOriginal(account);
    assert.deepEqual(held.pqMemberData,wire);assert.equal(held.pq,null);
    assert.equal((await f.cold().unresolvedPreparation(account)).intent.amount,'6');
    assert.deepEqual(f.counts,{captures:1,completed:0});
  });
  await t.test('late lock preserves a verified original without completing or repeating the approval',async t=>{
    const f=await isolatedReview(t,data,wire);
    const capture=f.store.capturePQTransferMember.bind(f.store);
    f.store.capturePQTransferMember=(...args)=>{const selected=capture(...args);f.lock();return selected;};
    await assert.rejects(f.approve);
    const held=f.store.localOriginal(account);
    assert.equal(held.pq.operationId,f.operationId);assert.equal(held.pq.wire,wire.toString('base64url'));
    assert.equal((await f.cold().unresolvedPreparation(account)).operationId,f.operationId);
    assert.deepEqual(f.counts,{captures:1,completed:0});
  });
  for(const branch of ['sigmaA','sigmaB'])await t.test('reject altered '+branch+' with identical message and registered keys',async t=>{
    const changed=decodeMember(wire);changed.certificate[branch][0]^=1;
    const bytes=encodeMember(changed),decoded=decodePQTransferRequest(bytes);
    assert.deepEqual(decoded.transfer,data.transfer);
    const f=await isolatedReview(t,data,bytes);
    await assert.rejects(f.approve,{code:'PQ_REGISTERED_MEMBER_SIGNATURE_INVALID'});
    const slot=f.store.localOriginal(account);
    assert.equal(slot.pq,null);assert.deepEqual(slot.pqMemberData,bytes);
    assert.equal(slot.originalCause.code,'PQ_REGISTERED_MEMBER_SIGNATURE_INVALID');
    await assert.rejects(f.store.saveOriginal(account,decoded.transportHash,()=>{}));
    await assert.rejects(f.approve);await assert.rejects(f.request,e=>e.data?.code==='PQ_ORIGINAL_RECONCILE_REQUIRED');
    const cold=f.cold();assert.equal((await cold.unresolvedPreparation(account)).operationId,f.operationId);
    assert.deepEqual(await cold.readPQOriginals(account,()=>{}),[]);
    await assert.rejects(cold.assertNoPreparation(account),e=>e.data?.code==='TRANSACTION_SIGNING_RESULT_UNKNOWN');
    assert.deepEqual(f.counts,{captures:1,completed:0});
  });
});
