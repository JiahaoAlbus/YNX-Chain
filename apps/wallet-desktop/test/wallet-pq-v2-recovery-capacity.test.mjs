import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {encodePQNativeTransfer,preparePQTransferTransport} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {TRANSACTION_JOURNAL_MAX_BYTES} from '../src/bounded-private-file-read.mjs';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import {createPQOriginalRecord,PQ_ORIGINAL_RESERVE_BYTES} from '../src/wallet-pq-intent-record.mjs';
import {readInterruptedTransfer} from '../src/wallet-pq-original-read.mjs';
import {createPQTransferPreview} from '../src/wallet-pq-transfer-preview.mjs';
import {capturePQTransferV2OriginalDATA} from '../src/wallet-pq-v2-original.mjs';
import {publicTransfer} from './helpers/isolated-transfer-member.mjs';

// Offline public members only. Never override the private Native read ticket.
// Exercise the real cold parser and the same journal writer used by retainPQV2Read.
async function publicOriginal(operationId){
  const {account,chainId,snapshot,transfer,wire}=await publicTransfer();
  const origin='ynx-wallet:local-pq',policyRevision='1',kind='pq-transfer';
  const intent=createPQTransferPreview({id:operationId,origin,method:'ynx_signPQNativeTransfer',params:[],
    createdAt:'2026-10-31T00:00:00.000Z',review:{title:'Public',account,...transfer,policyRevision,
      expiresAt:'2026-10-31T00:01:00.000Z',warning:'Public test only'}},{account,networkId:chainId});
  const review={action:'sign',networkId:chainId,nativeChainId:'6423',account,operationId,origin,transfer,
    requestDigest:createHash('sha256').update(encodePQNativeTransfer(transfer)).digest('hex'),policyRevision,
    issuedAt:'2026-10-31T00:00:01.000Z',expiresAt:'2026-10-31T00:00:31.000Z'};
  const policyOriginal=Buffer.from(JSON.stringify({version:snapshot.policyVersion,networkId:chainId,
    enableAt:snapshot.enableAt,records:snapshot.records}));
  const v2Original=capturePQTransferV2OriginalDATA({intent,review,policyOriginal,signingSnapshot:snapshot});
  const record=createPQOriginalRecord({account,kind,operationId,request:preparePQTransferTransport(wire)});
  return {account,kind,options:{intent,operationId,v2Original},
    read:{...record,status:'signature-recovered-submission-unknown'}};
}
const encoded=state=>JSON.stringify(state)+'\n';
const bytes=state=>Buffer.byteLength(encoded(state));

test('verified V2 reads use their own original reservations exactly once and retain the no-retry marker',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'ynx-wallet-read-capacity-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const filePath=join(directory,'journal.json');
  const cold=()=>new FileTransactionIntentStore({filePath});
  const a=await publicOriginal('public-a'),b=await publicOriginal('public-b');
  for(const row of [a,b])await cold().reserveOriginal(row.account,row.kind,row.options);
  const typed='0x'+'ba'.repeat(20),other='0x'+'ab'.repeat(20);
  const state=JSON.parse(await readFile(filePath));
  const typedMarker={account:typed,kind:'pq-typed-action',maxBytes:1000000};
  const nextMarker={account:other,kind:'native'};
  const budget=TRANSACTION_JOURNAL_MAX_BYTES-2*PQ_ORIGINAL_RESERVE_BYTES-
    bytes({...state,preparations:[...state.preparations,typedMarker,nextMarker]});
  assert.equal(String(budget).length,7);
  await cold().reserveOriginal(typed,typedMarker.kind,{reserveBytes:budget});
  const before=JSON.parse(await readFile(filePath));
  assert.equal(bytes({...before,preparations:[...before.preparations,nextMarker]})+
    budget+2*PQ_ORIGINAL_RESERVE_BYTES,TRANSACTION_JOURNAL_MAX_BYTES);

  // Seed the existing V2 disk format. Both members must pass SDK validation
  // before their serialized lengths (including the comma) can consume space.
  const observed={...before,v2Reads:[a.read,b.read]};
  const over=structuredClone(observed);
  over.preparations.find(x=>x.account===typed).maxBytes++;
  await writeFile(filePath,encoded(over));
  await assert.rejects(cold().reserveOriginal(other,nextMarker.kind),err=>
    err.data?.code==='TRANSACTION_JOURNAL_WRITE_FAILED'&&err.cause?.data?.code==='SESSION_ORIGINAL_STORAGE_CAPACITY');
  assert.equal(await readFile(filePath,'utf8'),encoded(over));
  await writeFile(filePath,encoded(observed));
  await cold().reserveOriginal(other,nextMarker.kind);
  const preserved=await readFile(filePath,'utf8');
  const saved=JSON.parse(preserved);
  assert.deepEqual(saved.v2Reads,observed.v2Reads);
  assert.deepEqual(saved.preparations,[...before.preparations,nextMarker]);
  for(const {account,options:{intent,operationId},read} of [a,b]){
    const result=await readInterruptedTransfer({operationId,networkId:intent.networkId,store:cold(),
      vault:{readPQTransactionOriginalV2(){assert.fail('cold result must not reopen Native');}},guard:{account,assert(){}}});
    assert.equal(result.hash,read.hash);
    assert.equal(result.submissionUnknown,true);
    assert.equal(result.canRetry,false);
    await assert.rejects(cold().assertNoPreparation(account),{data:{code:'TRANSACTION_SIGNING_RESULT_UNKNOWN'}});
    assert.deepEqual(await cold().readPQOriginals(account,()=>{}),[]);
  }
  assert.equal(await readFile(filePath,'utf8'),preserved);
});

test('a cold recovery leaves the full budget for an unresolved neighbour with the same operation name',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'ynx-wallet-mixed-capacity-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const filePath=join(directory,'journal.json'),cold=()=>new FileTransactionIntentStore({filePath});
  const a=await publicOriginal('same-id'),b=await publicOriginal('same-id');
  for(const row of [a,b])await cold().reserveOriginal(row.account,row.kind,row.options);
  const before=JSON.parse(await readFile(filePath));
  const other='0x'+'ee'.repeat(20),kind='pq-typed-action';
  const budget=TRANSACTION_JOURNAL_MAX_BYTES-2*PQ_ORIGINAL_RESERVE_BYTES-
    bytes({...before,preparations:[...before.preparations,{account:other,kind,maxBytes:1000000}]});
  const observed={...before,v2Reads:[a.read]};
  await writeFile(filePath,encoded(observed));
  await assert.rejects(cold().reserveOriginal(other,kind,{reserveBytes:budget+1}),
    err=>err.cause?.data?.code==='SESSION_ORIGINAL_STORAGE_CAPACITY');
  assert.equal(await readFile(filePath,'utf8'),encoded(observed));
  await cold().reserveOriginal(other,kind,{reserveBytes:budget});
  assert.equal((await cold().unresolvedPreparation(a.account)).originalReadHash,a.read.hash);
  assert.equal((await cold().unresolvedPreparation(b.account)).originalReadHash,undefined);
  const mismatch={...observed,v2Reads:[{...a.read,account:b.account}]};
  await writeFile(filePath,encoded(mismatch));
  await assert.rejects(cold().reserveOriginal(other,kind,{reserveBytes:budget}));
  assert.equal(await readFile(filePath,'utf8'),encoded(mismatch));
});
