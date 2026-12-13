import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {isolatedReview,publicTransfer} from './helpers/isolated-transfer-member.mjs';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import {decodePQTransferRequest} from '@ynx-chain/wallet-auth/pq-wallet-authorization';

test('after verified handoff and local publication, abrupt exit before Vault returns keeps the same original',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'ynx-transfer-exit-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const helper=new URL('./helpers/isolated-transfer-member.mjs',import.meta.url).href;
  // Child never finishes its Vault return or releases its pending owner.
  // Its only output is the public identity of a new disposable fixture.
  const child=spawnSync(process.execPath,['--input-type=module','--eval',`
    import {writeSync} from 'node:fs';
    import {setTimeout as wait} from 'node:timers/promises';
    import {decodePQTransferRequest} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
    import {isolatedReview,publicTransfer} from '${helper}';
    const data=await publicTransfer(),hash=decodePQTransferRequest(data.wire).transportHash;
    const f=await isolatedReview({after(){}},data,data.wire,{directory:process.argv[1],
      afterCapture:async()=>{
        writeSync(1,JSON.stringify({account:data.account,operationId:f.operationId,hash}));
        for(let i=0;i<100;i++){
          if((await f.cold().readPQOriginals(data.account,()=>{})).length===1)process.exit(23);
          await wait(10);
        }
        process.exit(24);
      }});
    await f.approve();
    process.exit(25);
  `,directory],{encoding:'utf8',timeout:15000});
  assert.equal(child.status,23,child.stderr||'no durable original while the callback owner was still alive');
  const {account,operationId,hash}=JSON.parse(child.stdout),filePath=path.join(directory,'journal.json');
  const cold=new FileTransactionIntentStore({filePath}),before=await readFile(filePath);
  const [record]=await cold.readPQOriginals(account,()=>{});
  assert.equal(record.operationId,operationId);assert.equal(record.hash,hash);
  assert.equal(decodePQTransferRequest(Buffer.from(record.wire,'base64url')).transportHash,hash);
  assert.equal(record.status,'signed-unsubmitted');
  const observed=await cold.reconcilePQOriginal(account,hash,()=>{});
  assert.equal(observed.submitted,false);assert.equal(observed.confirmed,false);
  await assert.rejects(cold.assertNoPreparation(account),e=>e.data?.code==='TRANSACTION_SIGNING_RESULT_UNKNOWN');
  assert.deepEqual(await readFile(filePath),before);
});

test('early custody cannot replace permission, overwrite a different operation or retry lost acknowledgements',async t=>{
  const data=await publicTransfer(),{account,wire}=data,{transportHash:hash}=decodePQTransferRequest(wire);
  await t.test('failed permission completion leaves only the same UNKNOWN preparation',async t=>{
    const failure=Error('isolated approval interrupted');
    const f=await isolatedReview(t,data,wire,{beforeComplete(){throw failure;}});
    await assert.rejects(f.approve,e=>e===failure);
    const slot=f.store.localOriginal(account);
    assert.equal(slot.originalCause,failure);assert.deepEqual(slot.pqMemberData,wire);
    assert.equal((await f.cold().unresolvedPreparation(account)).operationId,f.operationId);
    assert.deepEqual(await f.cold().readPQOriginals(account,()=>{}),[]);
    assert.deepEqual(f.counts,{captures:1,completed:0});
  });
  await t.test('Native failure after handing over a valid Member remains the original failure',async t=>{
    const failure=Error('isolated cleanup status failure');
    const f=await isolatedReview(t,data,wire,{outcome:{cleanupStatus:3},afterCapture(){throw failure;}});
    await assert.rejects(f.approve,e=>e===failure);
    const slot=f.store.localOriginal(account);
    assert.equal(slot.originalCause,failure);assert.deepEqual(slot.pqMemberData,wire);
    assert.equal(slot.pq,null);await assert.rejects(f.store.saveOriginal(account,hash,()=>{}));
    assert.equal((await f.cold().unresolvedPreparation(account)).operationId,f.operationId);
    assert.deepEqual(await f.cold().readPQOriginals(account,()=>{}),[]);
    assert.deepEqual(f.counts,{captures:1,completed:0});
  });
  await t.test('lock during staging blocks publication and leaves the durable preparation intact',async t=>{
    const f=await isolatedReview(t,data,wire);
    const policy=f.store.filePolicy,protect=policy.protect.bind(policy);
    let count=0;
    policy.protect=async file=>{await protect(file);if(++count===2)f.lock();};
    await assert.rejects(f.approve);
    assert.equal(count,2);
    const slot=f.store.localOriginal(account);
    assert.equal(slot.storageCausePresent,true);assert.deepEqual(slot.pqMemberData,wire);
    assert.equal((await f.cold().unresolvedPreparation(account)).operationId,f.operationId);
    assert.deepEqual(await f.cold().readPQOriginals(account,()=>{}),[]);
    assert.deepEqual(f.counts,{captures:1,completed:1});
  });
  await t.test('a prior marker without this operation ID cannot be upgraded even when its preview matches',async t=>{
    const f=await isolatedReview(t,data,wire);
    const reserve=f.store.reserveOriginal.bind(f.store);
    f.store.reserveOriginal=async(...args)=>{
      const selected=await reserve(...args),state=JSON.parse(await readFile(f.filePath,'utf8'));
      // Replace the whole preparation with its valid pre-V2 version. A partial
      // V2 record lacking the operation is instead rejected as corruption.
      delete state.preparations[0].operationId;
      delete state.preparations[0].v2Original;
      delete state.v2Transfers;
      delete state.v2Reads;
      state.schemaVersion=12;
      const {writeFile}=await import('node:fs/promises');
      await writeFile(f.filePath,JSON.stringify(state));
      return selected;
    };
    await assert.rejects(f.approve);
    const marker=await f.cold().unresolvedPreparation(account);
    assert.equal(marker.intent.id,f.operationId);assert.equal(marker.operationId,undefined);
    assert.deepEqual(await f.cold().readPQOriginals(account,()=>{}),[]);
  });
  await t.test('lost durable-write acknowledgement and late Vault error retain both causes and only allow readback',async t=>{
    const vaultFailure=Error('isolated late Vault error'),storageFailure=Error('isolated lost storage acknowledgement');
    const f=await isolatedReview(t,data,wire,{afterCapture:async()=>{
      // The queued read runs after the publication attempt; it cannot release
      // the owner until the outer Vault call has settled.
      await assert.rejects(f.store.reconcilePQOriginal(account,hash,()=>{}));
      assert.equal(f.store.localOriginal(account).pq.operationId,f.operationId);
      throw vaultFailure;
    }});
    const policy=f.store.filePolicy,replace=policy.replace.bind(policy);
    let count=0;
    policy.replace=async(...args)=>{await replace(...args);if(++count===2)throw storageFailure;};
    await assert.rejects(f.approve,e=>e===vaultFailure);
    const slot=f.store.localOriginal(account);
    assert.equal(slot.originalCause,vaultFailure);assert.equal(slot.storageCause.cause,storageFailure);
    assert.equal(slot.pq.operationId,f.operationId);
    await assert.rejects(f.store.saveOriginal(account,hash,()=>{}));
    const before=await readFile(f.filePath);
    const result=await f.store.reconcilePQOriginal(account,hash,()=>{});
    assert.equal(result.submitted,false);assert.equal(result.confirmed,false);
    assert.equal(f.store.localOriginal(account),null);
    assert.equal((await f.cold().readPQOriginals(account,()=>{}))[0].operationId,f.operationId);
    assert.deepEqual(await readFile(f.filePath),before);assert.equal(count,2);
    assert.deepEqual(f.counts,{captures:1,completed:1});
  });
  await t.test('a failing permission close retains the original and never reports approval success',async t=>{
    const failure=Error('isolated closing failure');
    const f=await isolatedReview(t,data,wire,{close:async()=>{throw failure;}});
    await assert.rejects(f.approve,e=>e===failure);
    const slot=f.store.localOriginal(account);
    assert.equal(slot.originalCause,failure);assert.equal(slot.pq.operationId,f.operationId);
    const [saved]=await f.cold().readPQOriginals(account,()=>{});
    assert.equal(saved.operationId,f.operationId);assert.equal(saved.hash,hash);
    await assert.rejects(f.store.assertPQProgressSafeToClose());
    assert.deepEqual(f.counts,{captures:1,completed:1});
  });
});
