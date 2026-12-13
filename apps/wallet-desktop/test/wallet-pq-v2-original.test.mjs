import test,{before} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {decodePQTransferRequest,encodePQNativeTransfer} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {pqRegisteredPublicBinding} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import {createPQTransferPreview} from '../src/wallet-pq-transfer-preview.mjs';
import {assertPQTransactionV2Available,createOriginalNativePQCustody} from '../src/wallet-pq-native-custody.mjs';
import {
  capturePQTransferV2OriginalDATA,parsePQTransferV2OriginalDATA,pqTransferV2PublicOperandsDATA,
  inspectPQTransferV2ReadDATA,inspectPQTransferV2SignDATA
} from '../src/wallet-pq-v2-original.mjs';
import {publicTransfer} from './helpers/isolated-transfer-member.mjs';

// Only the SDK's ephemeral public test fixture and in-memory LP64 output spans.
// No Native actor, protected profile, transaction authority or transport.
let fixture;
before(async()=>{
  const {account,chainId,snapshot,transfer,wire}=await publicTransfer();
  const operationId='public-op-2',origin='ynx-wallet:local-pq',policyRevision='1';
  const intent=createPQTransferPreview({id:operationId,origin,method:'ynx_signPQNativeTransfer',params:[],
    createdAt:'2026-10-31T00:00:00.000Z',review:{title:'Public',account,...transfer,policyRevision,
      expiresAt:'2026-10-31T00:01:00.000Z',warning:'Public test only'}},{account,networkId:chainId});
  const review={action:'sign',networkId:chainId,nativeChainId:'6423',account,operationId,origin,transfer,
    requestDigest:createHash('sha256').update(encodePQNativeTransfer(transfer)).digest('hex'),policyRevision,
    issuedAt:'2026-10-31T00:00:01.000Z',expiresAt:'2026-10-31T00:00:31.000Z'};
  const policyOriginal=Buffer.from(JSON.stringify({version:snapshot.policyVersion,networkId:chainId,
    enableAt:snapshot.enableAt,records:snapshot.records}));
  const input={intent,review,policyOriginal,signingSnapshot:snapshot};
  const data=capturePQTransferV2OriginalDATA(input);
  const marker={account,kind:'pq-transfer',intent,operationId,v2Original:data};
  fixture={input,marker,data,wire:Buffer.from(wire)};
});
function span(wire,status=0,cleanup=2){
  const header=Buffer.alloc(16),buffer=Buffer.alloc(98304,0x55);
  header.writeBigUInt64LE(BigInt(wire.length));header.writeInt32LE(status,8);header.writeUInt32LE(cleanup,12);
  buffer.set(wire);
  return [header,buffer];
}

test('a legacy preparation cannot be upgraded by supplying an independent V2 original',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'ynx-public-pq-v2-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const filePath=join(directory,'journal.json'),{input,marker,data,wire}=fixture;
  const {account,intent,operationId}=marker;
  await new FileTransactionIntentStore({filePath}).reserveOriginal(account,marker.kind,{intent,operationId});
  const before=await readFile(filePath);
  const cold=await new FileTransactionIntentStore({filePath}).unresolvedPreparation(account);
  assert.throws(()=>parsePQTransferV2OriginalDATA(cold,data));
  assert.deepEqual(await readFile(filePath),before);
});

test('V2 public operands and original status survive archival without releasing any wire',()=>{
  const {input,marker,data,wire}=fixture;
  const {operationId,intent,account}=marker;
  const cold=JSON.parse(JSON.stringify(marker));
  const archived=JSON.parse(JSON.stringify(data));
  const checked=parsePQTransferV2OriginalDATA(cold,archived);
  assert.deepEqual(checked,data);
  assert.ok(Object.isFrozen(checked.signingSnapshot.records[0]));
  assert.equal(checked.reviewOriginal,canonicalJSON(input.review));
  assert.equal(checked.policyOriginal,input.policyOriginal.toString());
  const operands=pqTransferV2PublicOperandsDATA(cold,archived);
  assert.deepEqual(Object.keys(operands),['operation_id','review_original','message_original','policy_original','expected']);
  assert.equal(operands.operation_id.toString(),operationId);
  assert.equal(operands.review_original.toString(),data.reviewOriginal);
  assert.deepEqual(operands.message_original,Buffer.from(encodePQNativeTransfer(input.review.transfer)));
  assert.deepEqual(operands.policy_original,input.policyOriginal);
  const expected=operands.expected;
  assert.equal(expected.network_id.toString('hex'),intent.networkId);
  assert.equal(expected.owner.toString(),account);
  assert.equal(expected.native_chain_id,6423n);
  assert.equal(expected.key_version.toString(),'1');
  assert.equal(expected.execution_height.toString(),'6');
  assert.equal(expected.pk_a.length,2592);assert.equal(expected.pk_b.length,64);
  operands.policy_original.fill(0);expected.pk_b.fill(0);
  assert.deepEqual(pqTransferV2PublicOperandsDATA(cold,archived).policy_original,input.policyOriginal);
  const recovered=inspectPQTransferV2ReadDATA(cold,archived,12,...span(wire));
  assert.equal(recovered.observation,'recorded-member');
  assert.equal(recovered.transportHash,decodePQTransferRequest(wire).transportHash);
  assert.equal(recovered.memberVerified,true);assert.equal(recovered.authorized,false);
  assert.equal(recovered.canRetry,false);assert.equal(recovered.submissionUnknown,true);
  assert.ok(!Object.hasOwn(recovered,'member'));
  assert.equal(inspectPQTransferV2SignDATA(cold,archived,0,...span(wire)).observation,'returned-member');
  assert.throws(()=>inspectPQTransferV2ReadDATA(cold,archived,0,...span(wire)),{code:'PQ_V2_OUTCOME_STATUS'});
});

test('the original claim cannot be relabelled with equivalent policy or changed review time or height',()=>{
  const {marker,data,input}=fixture;
  for(const changed of [
    {...data,policyOriginal:JSON.stringify(JSON.parse(data.policyOriginal),null,2)},
    {...data,reviewOriginal:canonicalJSON({...input.review,expiresAt:'2026-10-31T00:00:30.000Z'})},
    {...data,signingSnapshot:{...data.signingSnapshot,executionHeight:'7'}}
  ])assert.throws(()=>parsePQTransferV2OriginalDATA(marker,changed),{code:'PQ_V2_ORIGINAL_BINDING'});
});

test('no invention from historical intent, altered account, amount, lease, message, policy or nonce',()=>{
  const {marker,data,input}=fixture;
  for(const changed of [null,{...marker,operationId:'another-op'},{...marker,account:input.review.transfer.to},
    {...marker,intent:{...marker.intent,amount:'7'}},{...marker,kind:'pq-typed-action'}]){
    assert.throws(()=>parsePQTransferV2OriginalDATA(changed,data));
  }
  for(const record of [undefined,{...data,operationId:'new'},{...data,version:1},
    {...data,reviewOriginal:data.reviewOriginal+' '},
    {...data,policyOriginal:data.policyOriginal.replace('"enableAt":"1"','"enableAt":"4"')},
    {...data,signingSnapshot:{...data.signingSnapshot,ledgerNonce:'2'}}]){
    assert.throws(()=>parsePQTransferV2OriginalDATA(marker,record));
  }
  for(const partial of [{action:'broadcast'},{operationId:'retry'},{policyRevision:'2'},
    {issuedAt:'2026-10-30T23:59:59.000Z'},{expiresAt:'2026-10-31T00:00:31.001Z'},
    {requestDigest:'a'.repeat(64)},{transfer:{...input.review.transfer,amount:'1'}}]){
    assert.throws(()=>capturePQTransferV2OriginalDATA({...input,review:{...input.review,...partial}}));
  }
  assert.throws(()=>capturePQTransferV2OriginalDATA({...input,policyOriginal:Buffer.from([0xff])}));
});

test('both signature components are checked after the SDK wire and account decode',async()=>{
  const {marker,data,wire}=fixture;
  const require=createRequire(import.meta.resolve('@ynx-chain/wallet-auth/pq-registered-member'));
  const {decodeMember,encodeMember}=await import(pathToFileURL(require.resolve('@ynx/batch-v01-candidate')));
  for(const component of ['sigmaA','sigmaB']){
    const member=decodeMember(wire);
    member.certificate[component][0]^=1;
    const changed=encodeMember(member);
    assert.deepEqual(decodePQTransferRequest(changed).transfer,fixture.input.review.transfer);
    assert.throws(()=>inspectPQTransferV2ReadDATA(marker,data,12,...span(changed)),{code:'PQ_REGISTERED_MEMBER_SIGNATURE_INVALID'});
  }
});

test('recorded failure, missing history and lost ACK are never retryable or grants',()=>{
  const {marker,data}=fixture;
  for(const [rc,status,cleanup] of [[12,7,2],[12,8,2],[12,9,3],[12,10,0],[11,11,1],[11,0,2],[11,11,0],[4,11,0]]){
    const result=inspectPQTransferV2ReadDATA(marker,data,rc,...span([],status,cleanup));
    assert.equal(result.observation,rc===12?'recorded-failure':'unknown');
    assert.equal(result.memberVerified,false);assert.equal(result.transportHash,null);
    assert.equal(result.authorized,false);assert.equal(result.canRetry,false);assert.equal(result.submissionUnknown,true);
  }
  for(const [rc,status,cleanup] of [[12,0,2],[12,11,0],[12,9,2],[12,7,3],[12,10,2]]){
    assert.throws(()=>inspectPQTransferV2ReadDATA(marker,data,rc,...span([],status,cleanup)));
  }
});

test('invalid sizes, status, overlap, shared spans and stale bytes cannot become an observation',()=>{
  const {marker,data,wire}=fixture;
  const [header,buffer]=span(wire);
  for(const [rc,h,b] of [[11,header,buffer],[12,...span(wire,0,1)],[12,...span(wire,7,2)],
     [12,header.subarray(1),buffer],[12,header,buffer.subarray(1)],[12,buffer.subarray(0,16),buffer],
     [12,header,new Uint8Array(new SharedArrayBuffer(98304))]]){
    assert.throws(()=>inspectPQTransferV2ReadDATA(marker,data,rc,h,b));
  }
  header.writeBigUInt64LE(2n**63n);
  assert.throws(()=>inspectPQTransferV2ReadDATA(marker,data,12,header,buffer));
});

test('V2 fails closed before the V1 transaction boundary, with no fallback',()=>{
  const {data,marker}=fixture;
  const fail={code:'PQ_NATIVE_V2_ORIGINAL_OWNER_NOT_SUPPLIED'};
  assert.throws(assertPQTransactionV2Available,fail);
  const unexpected=()=>assert.fail('V1 transaction must not be entered');
  const custody=createOriginalNativePQCustody({load:()=>({
    originalPQCapabilities:()=>1,originalPQOpen:()=>({ownerId:1n,status:0}),originalPQTransactionOnce:unexpected,
    originalPQCurrent:()=>0,originalPQRetire:()=>0,originalPQClose:()=>0,originalPQReleaseClosed:()=>0,
    originalPQCopyOutcome:()=>({callStatus:0,copyStatus:0,primitiveStatus:-1,cleanupStatus:0,selected:false,member:Buffer.alloc(0)})
  })});
  const owner=custody.open(Buffer.from('PUBLIC'), 'A'.repeat(43),pqRegisteredPublicBinding(data.signingSnapshot));
  try{
    for(const request of [data,pqTransferV2PublicOperandsDATA(marker,data)])
      assert.throws(()=>owner.transactionOnce(request,unexpected),fail);
  }finally{owner.close(unexpected);}
  assert.equal(custody.cleanupUnresolved(),false);
});

import {writeFile} from 'node:fs/promises';
import {readInterruptedTransfer} from '../src/wallet-pq-original-read.mjs';
import {TransactionSubmissions} from '../src/transaction-submissions.mjs';
import {projectPendingTransactions,projectOriginalSignatureRead} from '../src/transaction-resolution-display.mjs';

async function originalJournal(t){
  const dir=await mkdtemp(join(tmpdir(),'ynx-v2-marker-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const filePath=join(dir,'intent.json'),cold=()=>new FileTransactionIntentStore({filePath});
  const {marker:{account,intent,operationId,v2Original,kind}}=fixture;
  const store=cold();
  await store.reserveOriginal(account,kind,{intent,operationId,v2Original});
  return {store,cold,filePath,account,operationId,networkId:intent.networkId,guard:{account,assert(){}}};
}
test('schema 15 preserves pre-entry operands exactly, rejects partial markers, never upgrades a legacy unknown',async t=>{
  const {account,operationId,cold,filePath}=await originalJournal(t);
  const original=await readFile(filePath),state=JSON.parse(original);
  assert.equal(state.schemaVersion,15);
  const read=await cold().readPQV2Original(account,operationId,()=>{});
  assert.deepEqual(read,{marker:fixture.marker,hash:null,queryOnly:true});
  assert.equal(await cold().readPQV2Original(account,'other',()=>{}),null);
  assert.deepEqual(await cold().unresolvedPreparation(account),fixture.marker);
  await assert.rejects(cold().reserveOriginal(account,'pq-transfer',{operationId}));
  assert.deepEqual(await readFile(filePath),original);
  for(const edit of [
    m=>delete m.operationId,m=>m.v2Original.reviewOriginal+=' ',m=>m.v2Original.policyOriginal='{}',
    m=>m.v2Original.signingSnapshot.executionHeight='8',m=>m.intent.amount='123',m=>m.kind='pay'
  ]){
    const corrupt=structuredClone(state);edit(corrupt.preparations[0]);
    // Execution height alone can intentionally differ in an independent
    // admissible snapshot. Native must still compare its own retained bytes.
    await writeFile(filePath,JSON.stringify(corrupt));
    if(corrupt.preparations[0].v2Original.signingSnapshot.executionHeight==='8') {
      const recovered=await cold().readPQV2Original(account,operationId,()=>{}).catch(()=>null);
      if(recovered)assert.throws(()=>parsePQTransferV2OriginalDATA(recovered.marker,fixture.data));
    }else await assert.rejects(cold().unresolvedPreparation(account));
  }
});

test('cold actor read uses only the frozen V2 locator and blocks false positive, mismatched account and inactive guards',async t=>{
  const state=await originalJournal(t),{account,operationId,cold,filePath}=state;
  const original=await readFile(filePath),calls=[];
  const api={originalPQCapabilities:()=>1,originalPQV2Capabilities:()=>2,
    originalPQReadOriginalV2(op){
      calls.push(op.toString());
      return {nativeStatus:0,callStatus:11,outcome:Buffer.alloc(16),memberBuffer:Buffer.alloc(98304)};
    }};
  for(const k of ['Open','Current','Retire','TransactionOnce','TransactionOnceV2','CopyOutcome','CopyOutcomeV2','Close','ReleaseClosed'])
    api['originalPQ'+k]=()=>assert.fail('read must not enter the signing owner');
  const custody=createOriginalNativePQCustody({load:()=>api});
  const query={...state,store:cold(),vault:{readPQTransactionOriginalV2:custody.readOriginalV2}};
  const view=await readInterruptedTransfer(query);
  assert.equal(view.observation,'unknown');assert.equal(view.hash,null);
  assert.deepEqual(calls,[operationId]);
  const rows=await new TransactionSubmissions({intentStore:cold()}).list(account);
  const [pending]=projectPendingTransactions({ok:true,value:rows},account);
  assert.deepEqual(pending.originalQuery,{operationId,queryOnly:true,hash:null});
  assert.equal(JSON.stringify(rows).includes('reviewOriginal'),false);
  assert.equal(projectOriginalSignatureRead({ok:true,value:view},account,pending.signingIntent).canRetry,false);
  for(const change of [{operationId:'other'},{account:'0x'+'2'.repeat(40)},{authorized:true},{submissionUnknown:false},{hash:'0x'+'3'.repeat(64)}])
    assert.throws(()=>projectOriginalSignatureRead({ok:true,value:{...view,...change}},account,pending.signingIntent));
  for(const change of [{operationId:'different'},{networkId:'fe'.repeat(32)},{guard:{account,assert(){throw Error('locked')}}},
    {guard:{account:'0x'+'0'.repeat(40),assert(){}}},{store:state.store}])
    await assert.rejects(readInterruptedTransfer({...query,...change}));
  assert.deepEqual(calls,[operationId]);
  const [outcome,memberBuffer]=span(fixture.wire);
  api.originalPQReadOriginalV2=()=>({nativeStatus:0,callStatus:12,outcome,memberBuffer});
  // A valid offline signature from a caller-selected test addon grants nothing.
  await assert.rejects(readInterruptedTransfer(query),{code:'PQ_NATIVE_ORIGINAL_READ_REQUIRED'});
  assert.deepEqual(await readFile(filePath),original);
});

test('verified prior query is available cold with immutable UNKNOWN and no signing or broadcast path',async t=>{
  const state=await originalJournal(t),{cold,filePath,account,operationId}=state;
  const stored=JSON.parse(await readFile(filePath));
  const hash=decodePQTransferRequest(fixture.wire).transportHash;
  stored.v2Reads.push({status:'signature-recovered-submission-unknown',hash,operationId,account,
    kind:'pq-transfer',version:1,wire:fixture.wire.toString('base64url')});
  await writeFile(filePath,JSON.stringify(stored));
  const prev=await readFile(filePath);
  const view=await readInterruptedTransfer({...state,store:cold(),vault:{readPQTransactionOriginalV2(){assert.fail('already held')}}});
  assert.equal(view.hash,hash);assert.equal(view.submissionUnknown,true);
  const rows=await new TransactionSubmissions({intentStore:cold()}).list(account);
  const [pending]=projectPendingTransactions({ok:true,value:rows},account);
  assert.deepEqual(pending.originalQuery,{operationId,queryOnly:true,hash});
  assert.equal(pending.canRetryExact,false);
  assert.deepEqual(await cold().readPQOriginals(account,()=>{}),[]);
  await assert.rejects(cold().reserveOriginal(account,'pq-transfer',{operationId}));
  assert.deepEqual(await readFile(filePath),prev);
  stored.v2Reads[0].wire=stored.v2Reads[0].wire.slice(0,-10);
  await writeFile(filePath,JSON.stringify(stored));
  await assert.rejects(cold().unresolvedPreparation(account));
});
