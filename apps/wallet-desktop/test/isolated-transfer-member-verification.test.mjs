import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createPQWalletKeyHandle,destroyPQWalletKeyHandle,readPQWalletKeyPublic,signPQWalletNativeTransfer} from '@ynx-chain/wallet-auth/pq-wallet-key-backup';
import {parsePQAccountAuthorization} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {decodePQTransferRequest,encodePQNativeTransfer,pqPublicBindingToRegistrationKeys} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {DesktopWalletAuthority,MemoryPermissionStore} from '../src/desktop-wallet-authority.mjs';
import {DesktopKeyLifecycle} from '../src/key-lifecycle.mjs';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import {captureCometPolicyObservation} from '../src/original-policy-supplier/comet-projection.mjs';
import {encodeObservedPolicyOriginal} from '../src/original-policy-supplier/operator-policy-original.mjs';

// Test-only ephemeral SDK math. No real Native, account, approval, network
// or transport. The controlled vault hands back only public Member bytes.
const {decodeMember,encodeMember}=createRequire(import.meta.resolve('@ynx-chain/wallet-auth/pq-wallet-authorization'))('@ynx/batch-v01-candidate');
async function publicTransfer(){
  const account='0x'+randomBytes(20).toString('hex'),chainId=randomBytes(32).toString('hex');
  const network={owner:account,chainId},handle=await createPQWalletKeyHandle(network);
  try{
    const {owner,pkA,pkB,algorithmVersion}=pqPublicBindingToRegistrationKeys(readPQWalletKeyPublic(handle));
    const snapshot=parsePQAccountAuthorization({
      owner,algorithmVersion,networkId:chainId,enabled:true,enableAt:'1',activeRevision:'1',ledgerNonce:'1',
      policyVersion:'YNX-ACCOUNT-POLICY/v1',executionHeight:'6',
      records:[{owner,pkA,pkB,algorithmVersion,revision:'1',registeredAt:'2',activeFrom:'3',ledgerNonce:'1'}]
    },{...network,nativeChainId:'6423'});
    const transfer={chainId,nativeChainId:'6423',from:account,to:'0x'+randomBytes(20).toString('hex'),amount:'5',fee:'1',nonce:'2'};
    const wire=signPQWalletNativeTransfer(handle,transfer,snapshot).body;
    return {account,chainId,snapshot,transfer,wire};
  }finally{destroyPQWalletKeyHandle(handle);}
}

async function isolatedReview(t,{account,chainId,snapshot,transfer},wire){
  const directory=await mkdtemp(path.join(tmpdir(),'ynx-isolated-member-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const filePath=path.join(directory,'journal.json'),store=new FileTransactionIntentStore({filePath});
  const lifecycle=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>({account}),method:'isolated'}});
  lifecycle.setFocused(true);await lifecycle.unlock();t.after(()=>lifecycle.lock());
  const policyBytes=JSON.stringify({version:snapshot.policyVersion,networkId:chainId,enableAt:snapshot.enableAt,records:snapshot.records});
  const observation=captureCometPolicyObservation({kind:'comet-node-observed-app-state/v1',source:'comet-rpc',recordsView:'committed',
    committedHeight:'5',committedAppHash:'a'.repeat(64),independentFinality:false},snapshot);
  const now=Date.now(),view=Object.freeze({version:'YNX-WALLET-TRANSACTION-POLICY/v3',networkId:chainId,nativeChainId:'6423',
    canonicalOwner:account,authorization:snapshot,observation,originalPolicy:encodeObservedPolicyOriginal(policyBytes,snapshot),
    observedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+60000).toISOString()});
  const policy={assertCurrent(){},readOriginal:()=>view,copyOriginalPolicyBytes:()=>Buffer.from(policyBytes),
    async recheck(){},retire(){},async join(){},async close(){}};
  const counts={captures:0,completed:0},capsule=Object.freeze({});
  const vault={authorization:lifecycle,async status(){return {initialized:true,account};},assertPQNativeTransactionAvailable(){},
    async withPQNativeTransaction(binding,request,capture,guard){
      guard.assert();assert.equal(binding.owner,account);assert.deepEqual(request.messageOriginal,Buffer.from(encodePQNativeTransfer(transfer)));
      counts.captures++;capture({member:Buffer.from(wire)});guard.assert();
    }};
  let permission;
  const authority=new DesktopWalletAuthority({vault,permissions:new MemoryPermissionStore(),transactionSender:{submissions:{intentStore:store}},
    pqPolicySource:async()=>policy,pqPolicyRecognized:c=>c===policy,pqNetworkId:chainId,
    pqTransactionPermissionSource:async(request,selected,borrow)=>{
      assert.equal(selected,capsule);assert.equal(request.action,'sign');
      permission={assertCurrent:borrow.assertCurrent,recheck:borrow.recheck,enterSign:()=>borrow.enterOriginal('sign'),
        complete(value){borrow.completeOriginal(value);counts.completed++;},close:borrow.close};
      return permission;
    },pqTransactionPermissionRecognized:p=>p===permission});
  const request=()=>lifecycle.run(()=>authority.requestPQTransfer({to:transfer.to,amount:transfer.amount}));
  const pending=await request(),operationId=pending.request.id;
  return {store,counts,operationId,request,lock:()=>lifecycle.lock(),cold:()=>new FileTransactionIntentStore({filePath}),
    approveWithoutPermission:()=>lifecycle.run(()=>authority.approve(operationId)),
    approve:()=>lifecycle.run(()=>authority.approve(operationId,capsule))};
}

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
