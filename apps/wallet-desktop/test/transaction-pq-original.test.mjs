import test,{before} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import {TRANSACTION_JOURNAL_MAX_BYTES} from '../src/bounded-private-file-read.mjs';
import {PQ_ORIGINAL_RESERVE_BYTES} from '../src/wallet-pq-intent-record.mjs';
import {TransactionSubmissions} from '../src/transaction-submissions.mjs';
import {projectPendingTransactions} from '../src/transaction-resolution-display.mjs';
import {createPQOriginalRecord,parsePQOriginalRecord} from '../src/wallet-pq-intent-record.mjs';
import {createPQWalletKeyHandle,readPQWalletKeyPublic,destroyPQWalletKeyHandle,createPQWalletMigrationPossession,signPQWalletCurrentMigration,signPQWalletNativeTransfer} from '@ynx-chain/wallet-auth/pq-wallet-key-backup';
import {pqPublicBindingToRegistrationKeys,encodePQMigrationRequest,preparePQMigrationTransport,decodePQTransferRequest} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {parsePQAccountAuthorization} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {createPQTransferPreview} from '../src/wallet-pq-transfer-preview.mjs';
const account='0x'+'1'.repeat(40),network={chainId:'71'.repeat(32),owner:account},guard=()=>{};
test('PUBLIC transfer preparation retains the exact operation and reviewed intent after restart',async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-pq-transfer-marker-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const filePath=path.join(directory,'journal.json'),store=new FileTransactionIntentStore({filePath});
 const intent=createPQTransferPreview({id:'original-transfer',origin:'ynx-wallet:local-pq',method:'ynx_signPQNativeTransfer',params:[],createdAt:'2026-10-31T00:00:00.000Z',review:{title:'Pending',account,chainId:network.chainId,nativeChainId:'6423',from:account,to:'0x'+'2'.repeat(40),amount:'3',fee:'1',nonce:'7',policyRevision:'1',expiresAt:'2026-10-31T00:01:00.000Z',warning:'Not approved'}},{account,networkId:network.chainId});
 await store.reserveOriginal(account,'pq-transfer',{intent,operationId:'original-transfer'});
 const cold=new FileTransactionIntentStore({filePath});assert.deepEqual(await cold.unresolvedPreparation(account),{account,kind:'pq-transfer',intent,operationId:'original-transfer'});
 await assert.rejects(cold.reserveOriginal(account,'pq-transfer',{intent,operationId:'replacement'}));
 const row=(await new TransactionSubmissions({intentStore:cold}).list(account))[0];assert.equal(row.signingUnknown,true);assert.equal(row.canRetryExact,false);
 const tampered=JSON.parse(await fs.readFile(filePath,'utf8'));tampered.preparations[0].operationId='other-valid-id';await fs.writeFile(filePath,JSON.stringify(tampered));
 await assert.rejects(new FileTransactionIntentStore({filePath}).unresolvedPreparation(account));
});
test('PUBLIC schema12 and schema13 preparations survive schema14 upgrade without invented operation IDs',async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-pq-schema-upgrade-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const filePath=path.join(directory,'journal.json'),store=new FileTransactionIntentStore({filePath}),migration='0x'+'3'.repeat(40),transfer='0x'+'4'.repeat(40);
 const intent=createPQTransferPreview({id:'legacy-intent',origin:'ynx-wallet:local-pq',method:'ynx_signPQNativeTransfer',params:[],createdAt:'2026-10-31T00:00:00.000Z',review:{title:'Pending',account,chainId:network.chainId,nativeChainId:'6423',from:account,to:'0x'+'2'.repeat(40),amount:'3',fee:'1',nonce:'7',policyRevision:'1',expiresAt:'2026-10-31T00:01:00.000Z',warning:'Not approved'}},{account,networkId:network.chainId});
 await store.reserveOriginal(account,'pq-transfer',{intent});assert.equal(JSON.parse(await fs.readFile(filePath,'utf8')).schemaVersion,12);
 await store.reserveOriginal(migration,'pq-migration',{operationId:'original-migration'});const schema13=await fs.readFile(filePath,'utf8');assert.equal(JSON.parse(schema13).schemaVersion,13);
 const beforeUpgrade=new FileTransactionIntentStore({filePath});assert.deepEqual(await beforeUpgrade.unresolvedPreparation(account),{account,kind:'pq-transfer',intent});assert.deepEqual(await beforeUpgrade.unresolvedPreparation(migration),{account:migration,kind:'pq-migration',operationId:'original-migration'});assert.equal(await fs.readFile(filePath,'utf8'),schema13);
 await beforeUpgrade.reserveOriginal(transfer,'pq-transfer',{operationId:'original-transfer'});const schema14=await fs.readFile(filePath,'utf8');assert.equal(JSON.parse(schema14).schemaVersion,14);
 const cold=new FileTransactionIntentStore({filePath});assert.deepEqual(await cold.unresolvedPreparation(account),{account,kind:'pq-transfer',intent});assert.deepEqual(await cold.unresolvedPreparation(migration),{account:migration,kind:'pq-migration',operationId:'original-migration'});assert.deepEqual(await cold.unresolvedPreparation(transfer),{account:transfer,kind:'pq-transfer',operationId:'original-transfer'});
 for(const owner of [account,migration,transfer]){const [row]=await new TransactionSubmissions({intentStore:cold}).list(owner);assert.equal(row.signingUnknown,true);assert.equal(row.canRetryExact,false);await assert.rejects(cold.reserveOriginal(owner,'native'));}
 assert.equal(await fs.readFile(filePath,'utf8'),schema14);
});
test('revocation retains its first returned request before original record validation',async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-revocation-adopt-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const filePath=path.join(directory,'journal.json'),store=new FileTransactionIntentStore({filePath});
 await store.reserveOriginal(account,'pq-revocation');const request=Object.freeze({invalid:true});
 assert.throws(()=>store.capturePQRevocationRequest(account,request,'original-operation'));
 const slot=store.localOriginal(account);assert.equal(slot.pqRequestUnverified,request);assert.equal(slot.pq,null);assert.ok(slot.originalCausePresent);
 const held=(await new TransactionSubmissions({intentStore:store}).list(account))[0];assert.equal(held.unverifiedResultInMemory,true);assert.equal(held.canRetryExact,false);assert.equal('pqRequestUnverified' in held,false);
 assert.throws(()=>store.capturePQRevocationRequest(account,{},'other-operation'));assert.equal(slot.pqRequestUnverified,request);
 await assert.rejects(store.assertPQProgressSafeToClose(),{data:{code:'PQ_NATIVE_MEMBER_CLOSE_UNCONFIRMED'}});
 const cold=new FileTransactionIntentStore({filePath});assert.equal((await cold.unresolvedPreparation(account)).kind,'pq-revocation');assert.equal('unverifiedResultInMemory' in (await new TransactionSubmissions({intentStore:cold}).list(account))[0],false);await assert.rejects(cold.reserveOriginal(account,'pq-revocation'));
});
test('migration partial original cannot be replaced, reordered or closed unsaved',async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-migration-parts-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const filePath=path.join(directory,'journal.json'),store=new FileTransactionIntentStore({filePath});await store.reserveOriginal(account,'pq-migration');
 const first=Object.freeze({r:'first'});assert.throws(()=>store.retainPQMigrationPart(account,'newKeyWholeProof',Buffer.from([1])));
 store.retainPQMigrationPart(account,'classicSignature',first);assert.throws(()=>store.retainPQMigrationPart(account,'classicSignature',{}));
 assert.equal(store.localOriginal(account).pqMigrationParts.classicSignature,first);
 await assert.rejects(store.assertPQProgressSafeToClose(),{data:{code:'PQ_NATIVE_MEMBER_CLOSE_UNCONFIRMED'}});
 const cold=new FileTransactionIntentStore({filePath});assert.equal((await cold.unresolvedPreparation(account)).kind,'pq-migration');await assert.rejects(cold.reserveOriginal(account,'pq-migration'));
});
test('PUBLIC original revocation and migration operation IDs survive cold UNKNOWN without granting retry',async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-pq-op-marker-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const filePath=path.join(directory,'journal.json'),store=new FileTransactionIntentStore({filePath}),other='0x'+'2'.repeat(40);
 await store.reserveOriginal(account,'pq-migration',{operationId:'PUBLIC-original-migration'});await store.reserveOriginal(other,'pq-revocation',{operationId:'PUBLIC-original-revocation'});
 const cold=new FileTransactionIntentStore({filePath}),before=await fs.readFile(filePath,'utf8');
 for(const [owner,kind,id] of [[account,'pq-migration','PUBLIC-original-migration'],[other,'pq-revocation','PUBLIC-original-revocation']]){
  assert.deepEqual(await cold.unresolvedPreparation(owner),{account:owner,kind,operationId:id});
  const row=(await new TransactionSubmissions({intentStore:cold}).list(owner))[0];assert.deepEqual(row.signingOperation,{kind,operationId:id});assert.equal(row.signingUnknown,true);assert.equal(row.canRetryExact,false);
  await assert.rejects(cold.reserveOriginal(owner,kind,{operationId:'replacement'}));
 }
 assert.throws(()=>store.captureOriginal(account,{...original,operationId:'different-operation'},'pq-migration'));assert.equal(store.localOriginal(account).pq,null);
 assert.equal(await fs.readFile(filePath,'utf8'),before);
 const altered=JSON.parse(before);altered.preparations[0].operationId='invalid operation';await fs.writeFile(filePath,JSON.stringify(altered));
 await assert.rejects(new FileTransactionIntentStore({filePath}).unresolvedPreparation(account));
});
let original,transferOriginal;
// Actual SDK signatures, fresh QA keys and synthetic policy only. No network,
// real account approval, registration, user profile or chain finality.
before(async()=>{
 const old=await createPQWalletKeyHandle(network),fresh=await createPQWalletKeyHandle(network);
 try{
  const keys=pqPublicBindingToRegistrationKeys(readPQWalletKeyPublic(old)),next=pqPublicBindingToRegistrationKeys(readPQWalletKeyPublic(fresh));
  const snapshot=parsePQAccountAuthorization({owner:account,executionHeight:'30',ledgerNonce:'9007199254740993',algorithmVersion:'YNX-BATCH/v0.1',enabled:true,policyVersion:'YNX-ACCOUNT-POLICY/v1',networkId:network.chainId,enableAt:'10',activeRevision:'1',records:[{algorithmVersion:keys.algorithmVersion,owner:account,pkA:keys.pkA,pkB:keys.pkB,revision:'1',registeredAt:'10',activeFrom:'20',ledgerNonce:'1'}]},{...network,nativeChainId:'6423'});
  const intent={...next,priorRevision:'1',newRevision:'2',ledgerNonce:'9007199254740994',activateAt:'60'};
  const wire=encodePQMigrationRequest({intent,classicPublicKey:Buffer.alloc(0),classicSignature:Buffer.alloc(0),currentPQMember:signPQWalletCurrentMigration(old,intent,snapshot),newKeyWholeProof:createPQWalletMigrationPossession(fresh,intent)});
  original=createPQOriginalRecord({account,kind:'pq-migration',operationId:'QA-migration-original',request:preparePQMigrationTransport(wire)});
  transferOriginal=createPQOriginalRecord({account,kind:'pq-transfer',operationId:'QA-transfer-original',request:signPQWalletNativeTransfer(old,{chainId:network.chainId,nativeChainId:'6423',from:account,to:'0x'+'2'.repeat(40),amount:'3',fee:'1',nonce:'9007199254740994'},snapshot)});
 }finally{destroyPQWalletKeyHandle(old);destroyPQWalletKeyHandle(fresh);}
});
async function fixture(t,io){const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-pq-original-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));const filePath=path.join(directory,'journal.json');return {filePath,store:new FileTransactionIntentStore({filePath,...(io?{io}:{} )})};}
test('PUBLIC transfer original must match its reserved operation and schema14 refuses corruption',async t=>{
 const {store,filePath}=await fixture(t);await store.reserveOriginal(account,'pq-transfer',{operationId:'QA-transfer-original'});
 assert.throws(()=>store.captureOriginal(account,{...transferOriginal,operationId:'other-operation'},'pq-transfer'));assert.equal(store.localOriginal(account).pq,null);
 store.captureOriginal(account,transferOriginal,'pq-transfer');await store.saveOriginal(account,transferOriginal.hash,guard);
 const cold=new FileTransactionIntentStore({filePath});assert.deepEqual(await cold.readPQOriginals(account,guard),[transferOriginal]);
 const other='0x'+'3'.repeat(40);await cold.reserveOriginal(other,'pq-transfer',{operationId:'other-original'});
 const state=JSON.parse(await fs.readFile(filePath,'utf8'));assert.equal(state.schemaVersion,14);state.preparations[0].operationId='bad id';await fs.writeFile(filePath,JSON.stringify(state));
 await assert.rejects(new FileTransactionIntentStore({filePath}).unresolvedPreparation(other));
});
test('PQ migration uses the same journal owner/save/cold-read engine without effects',async t=>{
 const {store,filePath}=await fixture(t);await store.reserveOriginal(account,'pq-migration');store.captureOriginal(account,original,'pq-migration');
 const result=await store.saveOriginal(account,original.hash,guard);assert.deepEqual(result,{account,hash:original.hash,savedLocally:true,submitted:false,confirmed:false});
 assert.equal(store.localOriginal(account),null);assert.equal(JSON.parse(await fs.readFile(filePath,'utf8')).schemaVersion,6);
 const cold=new FileTransactionIntentStore({filePath});assert.deepEqual(await cold.readPQOriginals(account,guard),[original]);
 const before=await fs.readFile(filePath,'utf8');await cold.saveOriginal(account,original.hash,guard);assert.equal(await fs.readFile(filePath,'utf8'),before);
 await assert.rejects(cold.assertNoPreparation(account));await assert.rejects(cold.reserveOriginal(account,'native'));await assert.rejects(cold.reserveOriginal(account,'pq-migration'));
 await cold.reserveOriginal('0x'+'3'.repeat(40),'native');assert.deepEqual(await cold.readPQOriginals(account,guard),[original]);
});
test('PQ save lost acknowledgement reconciles the same committed file without a second write',async t=>{
 let armed=false,writes=0;const io={...fs,rename:async(...args)=>{await fs.rename(...args);if(armed){writes++;throw Error('QA_AFTER_ACTUAL_RENAME');}}};
 const {store,filePath}=await fixture(t,io);await store.reserveOriginal(account,'pq-migration');store.captureOriginal(account,original,'pq-migration');armed=true;
 await assert.rejects(store.saveOriginal(account,original.hash,guard));assert.equal(writes,1);assert.equal(store.localOriginal(account).pq.hash,original.hash);
 const before=await fs.readFile(filePath,'utf8');await assert.rejects(store.saveOriginal(account,original.hash,guard),{data:{code:'PQ_ORIGINAL_RECONCILE_REQUIRED'}});
 await store.reconcilePQOriginal(account,original.hash,guard);assert.equal(writes,1);assert.equal(await fs.readFile(filePath,'utf8'),before);assert.equal(store.localOriginal(account),null);
});
test('PQ lock before save preserves the original and cold unsigned reservation',async t=>{
 const {store,filePath}=await fixture(t);await store.reserveOriginal(account,'pq-migration');store.captureOriginal(account,original,'pq-migration');
 const before=await fs.readFile(filePath,'utf8');await assert.rejects(store.saveOriginal(account,original.hash,()=>{throw Error('QA_LOCKED');}));
 assert.equal(await fs.readFile(filePath,'utf8'),before);assert.equal(store.localOriginal(account).pq.wire,original.wire);
 const cold=new FileTransactionIntentStore({filePath});assert.equal((await cold.unresolvedPreparation(account)).kind,'pq-migration');await assert.rejects(cold.assertNoPreparation(account));await assert.rejects(cold.reconcilePQOriginal(account,original.hash,guard));
});
test('PQ parser refuses tampered owner/hash/wire/status and extra fields',()=>{
 for(const value of [{...original,account:'0x'+'2'.repeat(40)},{...original,hash:'0x'+'0'.repeat(64)},{...original,wire:original.wire+'='},{...original,status:'submitted'},{...original,raw:'0x00'}])assert.throws(()=>parsePQOriginalRecord(value),{code:'PQ_ORIGINAL_RECORD_INVALID'});
});
test('PQ capture rejects accessors before serialization and retains original account reservation',async t=>{
 const {store}=await fixture(t);await store.reserveOriginal(account,'pq-migration');let reads=0;
 const accessor={...original};Object.defineProperty(accessor,'wire',{get(){reads++;return original.wire;},enumerable:true});
 assert.throws(()=>store.captureOriginal(account,accessor,'pq-migration'),{code:'PQ_ORIGINAL_RECORD_INVALID'});assert.equal(reads,0);assert.equal(store.localOriginal(account).pq,null);
 store.captureOriginal(account,original,'pq-migration');assert.throws(()=>store.captureOriginal(account,{...original,operationId:'different'},'pq-migration'));assert.equal(store.localOriginal(account).pq.operationId,original.operationId);
});
test('PQ reserves worst-case signed-wire capacity before another producer can start',async t=>{
 const {store,filePath}=await fixture(t);await store.reserveOriginal(account,'pq-migration');store.captureOriginal(account,original,'pq-migration');await store.saveOriginal(account,original.hash,guard);
 // Exercise the real 8 MiB journal limit while retaining a signed original.
 const occupied=Buffer.byteLength(await fs.readFile(filePath,'utf8'));
 await store.reserveOriginal('0x'+'2'.repeat(40),'pq-typed-action',{reserveBytes:TRANSACTION_JOURNAL_MAX_BYTES-PQ_ORIGINAL_RESERVE_BYTES-occupied-65_536});
 await store.reserveOriginal('0x'+'3'.repeat(40),'pq-migration');
 const before=await fs.readFile(filePath,'utf8');await assert.rejects(store.reserveOriginal('0x'+'4'.repeat(40),'pq-migration'));
 assert.equal(store.localOriginal('0x'+'4'.repeat(40)),null);assert.equal(await fs.readFile(filePath,'utf8'),before);
 const cold=new FileTransactionIntentStore({filePath});assert.deepEqual(await cold.readPQOriginals(account,guard),[original]);assert.equal((await cold.unresolvedPreparation('0x'+'3'.repeat(40))).kind,'pq-migration');
});
test('PQ transfer cold read binds actual signed owner and preserves nonce above 2^53 without EVM raw',async t=>{
 const {store,filePath}=await fixture(t);await store.reserveOriginal(account,'pq-transfer');store.captureOriginal(account,transferOriginal,'pq-transfer');
 await store.saveOriginal(account,transferOriginal.hash,guard);const cold=new FileTransactionIntentStore({filePath}),[saved]=await cold.readPQOriginals(account,guard);
 assert.deepEqual(saved,transferOriginal);assert.equal('raw' in saved,false);assert.equal(decodePQTransferRequest(Buffer.from(saved.wire,'base64url')).transfer.nonce,'9007199254740994');
 assert.throws(()=>parsePQOriginalRecord({...saved,account:'0x'+'3'.repeat(40)}));await assert.rejects(cold.reserveOriginal(account,'native'));await assert.rejects(cold.reserveOriginal(account,'pq-migration'));
});
test('PQ transfer cannot masquerade as migration and getters cannot supply the original',async t=>{
 const {store}=await fixture(t);await store.reserveOriginal(account,'pq-transfer');
 assert.throws(()=>store.captureOriginal(account,transferOriginal,'pq-migration'));assert.throws(()=>parsePQOriginalRecord({...transferOriginal,kind:'pq-migration'}));
 assert.throws(()=>store.captureOriginal(account,original,'pq-transfer'));assert.equal(store.localOriginal(account).pq,null);
 store.captureOriginal(account,transferOriginal,'pq-transfer');assert.equal(store.localOriginal(account).pq.hash,transferOriginal.hash);
});
test('original normal pending caller displays PQ custody without signed bytes or legacy retry authority',async t=>{
 const {store}=await fixture(t),submissions=new TransactionSubmissions({intentStore:store});await store.reserveOriginal(account,'pq-transfer');store.captureOriginal(account,transferOriginal,'pq-transfer');
 const held=projectPendingTransactions({ok:true,value:await submissions.list(account)},account);assert.equal(held[0].status,'pq-save-unconfirmed');
 await store.saveOriginal(account,transferOriginal.hash,guard);const saved=projectPendingTransactions({ok:true,value:await submissions.list(account)},account);assert.equal(saved[0].status,'pq-signed-unsubmitted');assert.equal(saved[0].canRetryExact,false);assert.equal(saved[0].kind,'pq-transfer');
 assert.equal(JSON.stringify(saved).includes(transferOriginal.wire),false);assert.equal(Object.hasOwn(saved[0],'raw'),false);assert.equal(Object.hasOwn(saved[0],'wire'),false);
});
for(const phase of ['unresolvedPreparation','pqSummaries','snapshot'])test(`PUBLIC original owner entered during ${phase} cannot be hidden by a stale pending view`,async t=>{
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-pending-owner-race-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));const store=new FileTransactionIntentStore({filePath:path.join(directory,'journal.json')}),submissions=new TransactionSubmissions({intentStore:store}),originalRead=store[phase].bind(store);let entered,release;const ready=new Promise(r=>{entered=r;}),gate=new Promise(r=>{release=r;});
 store[phase]=async(...args)=>{const result=await originalRead(...args);entered();await gate;return result;};const pending=submissions.list(account);await ready;await store.reserveOriginal(account,'native');store[phase]=originalRead;release();
 await assert.rejects(pending,e=>e.data?.code==='TRANSACTION_PENDING_SNAPSHOT_CHANGED');const rows=await submissions.list(account);assert.equal(rows.length,1);assert.equal(rows[0].signingUnknown,true);assert.equal(rows[0].canRetryExact,false);await assert.rejects(store.assertNoPreparation(account));
});
