import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Transaction} from 'ethers';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import {TransactionSubmissions} from '../src/transaction-submissions.mjs';
import {parseFeeModel} from '../src/rpc-capabilities.mjs';
import {rpcResponseError} from '../src/rpc-errors.mjs';
import {projectTransactionResolution} from '../src/transaction-resolution-display.mjs';

test('saved-only native original remains check-only after cold reopen',async t=>{
 const dir=await fs.mkdtemp(join(tmpdir(),'ynx-cold-original-public-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const path=join(dir,'journal.json'),native=JSON.parse(await fs.readFile(new URL('./fixtures/transaction-durability/native-json-contract-fixture.json',import.meta.url),'utf8'));
 const caps=parseFeeModel({version:'ynx-ethereum-native-v1',enabled:true,chainId:'0x1917',transactionType:'0x0',feeYNXT:'1',feeWei:'0xde0b6b3a7640000',gas:'0x61a8',gasPrice:'0x246139ca8000',decimals:18,amountQuantumWei:'0xde0b6b3a7640000',scope:'whole-YNXT plain native transfers',fullEVM:false,eip1559:false,durability:native.capability});
 // Public synthetic r/s values: no key, signer, signature request or network.
 const tx=Transaction.from({type:0,chainId:6423,nonce:1,to:'0x'+'22'.repeat(20),value:10n**18n,gasLimit:25000,gasPrice:BigInt(caps.gasPrice),signature:{r:'0x'+'0'.repeat(63)+'1',s:'0x'+'0'.repeat(63)+'1',yParity:0}}),account=tx.from.toLowerCase();
 const transaction={from:account,to:tx.to.toLowerCase(),chainId:'0x1917',nonce:'0x1',value:'0xde0b6b3a7640000'},guard={account,assert(){}};
 const store=new FileTransactionIntentStore({filePath:path});await store.reserveOriginal(account,'native');store.captureOriginal(account,{hash:tx.hash,raw:tx.serialized,transaction,capabilities:caps},'native');
 let posts=0;const provider={send:async(method)=>{if(method==='eth_sendRawTransaction'){posts++;throw Error('Unexpected send');}if(method==='eth_getTransactionReceipt')return null;if(method==='ynx_getTransactionDurability')return {version:native.capability.version,scope:'local-snapshot',status:'not_found',transactionHash:tx.hash};throw Error('Unexpected query');}};
 const current=new TransactionSubmissions({intentStore:store,provider,capabilities:async()=>caps,verifyChain:async()=>{}});await current.saveOriginal(tx.hash,account,guard);
 assert.equal((await current.list(account))[0].canRetryExact,false);
 const before=await fs.readFile(path),coldStore=new FileTransactionIntentStore({filePath:path}),cold=new TransactionSubmissions({intentStore:coldStore,provider,capabilities:async()=>caps,verifyChain:async()=>{}});
 assert.equal((await cold.list(account))[0].canRetryExact,false);
 const observation=await cold.check(tx.hash,account);assert.equal(observation.confirmed,false);assert.equal(observation.durabilityStatus,'not_found');assert.equal(observation.canRetryExact,false);
 await assert.rejects(cold.retry(tx.hash,account,guard),e=>e.data?.code==='EXACT_RETRY_UNAVAILABLE');
 assert.equal(posts,0);assert.deepEqual(await fs.readFile(path),before);
});
for(const point of ['before-replace','after-replace'])test(`PUBLIC native rejection ${point} preserves unconfirmed original and both failures`,async t=>{
 const dir=await fs.mkdtemp(join(tmpdir(),'ynx-native-reject-unknown-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const path=join(dir,'journal.json'),native=JSON.parse(await fs.readFile(new URL('./fixtures/transaction-durability/native-json-contract-fixture.json',import.meta.url),'utf8'));
 const caps=parseFeeModel({version:'ynx-ethereum-native-v1',enabled:true,chainId:'0x1917',transactionType:'0x0',feeYNXT:'1',feeWei:'0xde0b6b3a7640000',gas:'0x61a8',gasPrice:'0x246139ca8000',decimals:18,amountQuantumWei:'0xde0b6b3a7640000',scope:'whole-YNXT plain native transfers',fullEVM:false,eip1559:false,durability:native.capability});
 const tx=Transaction.from({type:0,chainId:6423,nonce:1,to:'0x'+'22'.repeat(20),value:10n**18n,gasLimit:25000,gasPrice:BigInt(caps.gasPrice),signature:{r:'0x'+'0'.repeat(63)+'1',s:'0x'+'0'.repeat(63)+'1',yParity:0}}),account=tx.from.toLowerCase(),transaction={from:account,to:tx.to.toLowerCase(),chainId:'0x1917',nonce:'0x1',value:'0xde0b6b3a7640000'};let armed=false,calls=0;
 const cleanup=Error('PUBLIC rejection write failure'),io={...fs,async rename(...args){if(armed&&point==='before-replace')throw cleanup;await fs.rename(...args);if(armed&&point==='after-replace')throw cleanup;}};
 const store=new FileTransactionIntentStore({filePath:path,io});await store.reserveOriginal(account,'native');store.captureOriginal(account,{hash:tx.hash,raw:tx.serialized,transaction,capabilities:caps},'native');
 const first=rpcResponseError({code:-32003,message:'PUBLIC rejection'},{method:'eth_sendRawTransaction',id:1,origin:'https://rpc-testnet.ynxweb4.com',httpSuccess:true});const service=new TransactionSubmissions({intentStore:store,provider:{async send(){calls++;armed=true;throw first;}},capabilities:async()=>caps,verifyChain:async()=>{}});
 let error;try{await service.submit(tx.serialized,transaction,caps,{account,assert(){}});assert.fail('expected failure');}catch(e){error=e;}
 assert.equal(error.data.code,'EXTERNAL_OUTCOME_UNKNOWN');assert.equal(error.cause,first);assert.equal(error.cleanupCause.cause,cleanup);assert.equal(calls,1);
 const rows=await service.list(account);assert.equal(rows.length,1);assert.equal(rows[0].hash,tx.hash);assert.equal(rows[0].status,'uncertain');assert.equal(rows[0].canRetryExact,false);await assert.rejects(service.assertResolved(account));assert.throws(()=>service.assertSafeToClose(),e=>e.cause===first&&e.cleanupCause.cause===cleanup);
 await assert.rejects(service.submit(tx.serialized,transaction,caps,{account,assert(){}}),e=>e.data?.code==='TRANSACTION_REJECTION_SAVE_UNCONFIRMED');const disk=await fs.readFile(path);
 await assert.rejects(service.check(tx.hash,account),e=>e.data?.code==='TRANSACTION_REJECTION_SAVE_UNCONFIRMED');
 if(point==='before-replace')await assert.rejects(service.check(tx.hash,account,()=>{}),e=>e.data?.code==='TRANSACTION_REJECTION_SAVE_UNCONFIRMED');
 else{
  await assert.rejects(service.check('0x'+'ab'.repeat(32),account,()=>{}),e=>e.data?.code==='TRANSACTION_REJECTION_SAVE_UNCONFIRMED');const changed=JSON.parse(disk);changed.rejections[0].proof.rpcRequestId=2;await fs.writeFile(path,JSON.stringify(changed));await assert.rejects(service.check(tx.hash,account,()=>{}),e=>e.data?.code==='TRANSACTION_REJECTION_SAVE_UNCONFIRMED');assert.throws(()=>service.assertSafeToClose(),e=>e.cause===first&&e.cleanupCause.cause===cleanup);const duplicate=JSON.parse(disk);duplicate.rejections.push(duplicate.rejections[0]);await fs.writeFile(path,JSON.stringify(duplicate));await assert.rejects(service.check(tx.hash,account,()=>{}));assert.throws(()=>service.assertSafeToClose());await fs.writeFile(path,disk);
  let guards=0;await assert.rejects(service.check(tx.hash,account,()=>{if(++guards===3)throw Error('PUBLIC context changed');}));assert.throws(()=>service.assertSafeToClose());
  const observation=await service.check(tx.hash,account,()=>{});assert.deepEqual(observation,{hash:tx.hash,account,status:'local-rejection-saved',confirmed:false,consensusFinality:false,canRetryExact:false});assert.deepEqual(projectTransactionResolution({ok:true,value:observation},{account,hash:tx.hash}),observation);assert.deepEqual(await fs.readFile(path),disk);assert.doesNotThrow(()=>service.assertSafeToClose());await service.assertResolved(account);
 }
 assert.equal(calls,1);
});
for(const failurePoint of ['before-replace','after-replace'])test(`submission journal ${failurePoint} failure sends nothing and retains original UNKNOWN`,async t=>{
 const dir=await fs.mkdtemp(join(tmpdir(),'ynx-native-write-public-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const path=join(dir,'journal.json'),native=JSON.parse(await fs.readFile(new URL('./fixtures/transaction-durability/native-json-contract-fixture.json',import.meta.url),'utf8'));
 const caps=parseFeeModel({version:'ynx-ethereum-native-v1',enabled:true,chainId:'0x1917',transactionType:'0x0',feeYNXT:'1',feeWei:'0xde0b6b3a7640000',gas:'0x61a8',gasPrice:'0x246139ca8000',decimals:18,amountQuantumWei:'0xde0b6b3a7640000',scope:'whole-YNXT plain native transfers',fullEVM:false,eip1559:false,durability:native.capability});
 const tx=Transaction.from({type:0,chainId:6423,nonce:1,to:'0x'+'22'.repeat(20),value:10n**18n,gasLimit:25000,gasPrice:BigInt(caps.gasPrice),signature:{r:'0x'+'0'.repeat(63)+'1',s:'0x'+'0'.repeat(63)+'1',yParity:0}}),account=tx.from.toLowerCase();
 const transaction={from:account,to:tx.to.toLowerCase(),chainId:'0x1917',nonce:'0x1',value:'0xde0b6b3a7640000'},guard={account,assert(){}};let fault=false,posts=0;
 const io={...fs,async rename(...args){if(fault&&failurePoint==='before-replace')throw Error('PUBLIC_REPLACE_FAILED');await fs.rename(...args);if(fault&&failurePoint==='after-replace')throw Error('PUBLIC_ACK_LOST');}};
 const store=new FileTransactionIntentStore({filePath:path,io});await store.reserveOriginal(account,'native');store.captureOriginal(account,{hash:tx.hash,raw:tx.serialized,transaction,capabilities:caps},'native');
 const service=new TransactionSubmissions({intentStore:store,provider:{send:async()=>{posts++;throw Error('unexpected network');}},capabilities:async()=>caps,verifyChain:async()=>{}});fault=true;
 await assert.rejects(service.submit(tx.serialized,transaction,caps,guard),e=>e.data?.code==='TRANSACTION_JOURNAL_WRITE_FAILED');assert.equal(posts,0);assert.equal(store.localOriginal(account).native.hash,tx.hash);
 const cold=new FileTransactionIntentStore({filePath:path});
 if(failurePoint==='before-replace')assert.equal((await cold.unresolvedPreparation(account)).kind,'native');
 else {const row=(await cold.snapshot())[0];assert.equal(row.hash,tx.hash);assert.equal(row.raw,tx.serialized);const readOnly=new TransactionSubmissions({intentStore:cold,verifyChain:async()=>{},capabilities:async()=>caps,provider:{send:async(method)=>{if(method==='eth_sendRawTransaction'){posts++;throw Error('Unexpected send');}if(method==='eth_getTransactionReceipt')return null;if(method==='ynx_getTransactionDurability')return {version:native.capability.version,scope:'local-snapshot',status:'not_found',transactionHash:tx.hash};throw Error('Unexpected query');}}});assert.equal((await readOnly.list(account))[0].canRetryExact,false);await assert.rejects(readOnly.retry(tx.hash,account,guard),e=>e.data?.code==='EXACT_RETRY_UNAVAILABLE');assert.equal(posts,0);}
});
test('cold original read never alters its journal format or bytes',async t=>{
 const dir=await fs.mkdtemp(join(tmpdir(),'ynx-legacy-read-public-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const path=join(dir,'journal.json');
 const native=JSON.parse(await fs.readFile(new URL('./fixtures/transaction-durability/native-json-contract-fixture.json',import.meta.url),'utf8'));
 const caps=parseFeeModel({version:'ynx-ethereum-native-v1',enabled:true,chainId:'0x1917',transactionType:'0x0',feeYNXT:'1',feeWei:'0xde0b6b3a7640000',gas:'0x61a8',gasPrice:'0x246139ca8000',decimals:18,amountQuantumWei:'0xde0b6b3a7640000',scope:'whole-YNXT plain native transfers',fullEVM:false,eip1559:false,durability:native.capability});
 const tx=Transaction.from({type:0,chainId:6423,nonce:1,to:'0x'+'22'.repeat(20),value:10n**18n,gasLimit:25000,gasPrice:BigInt(caps.gasPrice),signature:{r:'0x'+'0'.repeat(63)+'1',s:'0x'+'0'.repeat(63)+'1',yParity:0}}),account=tx.from.toLowerCase();
 const store=new FileTransactionIntentStore({filePath:path}),intent={account,to:tx.to.toLowerCase(),chainId:'0x1917',nonce:'0x1',value:'0xde0b6b3a7640000',hash:tx.hash,raw:tx.serialized,capabilities:caps,origin:'https://rpc-testnet.ynxweb4.com'};
 await store.add(intent);const before=await fs.readFile(path),schema=JSON.parse(before).schemaVersion;
 const cold=new FileTransactionIntentStore({filePath:path});assert.equal((await cold.snapshot())[0].hash,tx.hash);assert.equal(JSON.parse(before).schemaVersion,schema);assert.deepEqual(await fs.readFile(path),before);
});
for(const mode of ['save','submit'])for(const raw of [null,undefined])test(`PUBLIC native ${mode} preserves ${String(raw)} original write failure`,async t=>{
 const dir=await fs.mkdtemp(join(tmpdir(),'ynx-native-cause-public-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const path=join(dir,'journal.json'),native=JSON.parse(await fs.readFile(new URL('./fixtures/transaction-durability/native-json-contract-fixture.json',import.meta.url),'utf8'));
 const caps=parseFeeModel({version:'ynx-ethereum-native-v1',enabled:true,chainId:'0x1917',transactionType:'0x0',feeYNXT:'1',feeWei:'0xde0b6b3a7640000',gas:'0x61a8',gasPrice:'0x246139ca8000',decimals:18,amountQuantumWei:'0xde0b6b3a7640000',scope:'whole-YNXT plain native transfers',fullEVM:false,eip1559:false,durability:native.capability});
 const tx=Transaction.from({type:0,chainId:6423,nonce:1,to:'0x'+'22'.repeat(20),value:10n**18n,gasLimit:25000,gasPrice:BigInt(caps.gasPrice),signature:{r:'0x'+'0'.repeat(63)+'1',s:'0x'+'0'.repeat(63)+'1',yParity:0}}),account=tx.from.toLowerCase(),transaction={from:account,to:tx.to.toLowerCase(),chainId:'0x1917',nonce:'0x1',value:'0xde0b6b3a7640000'};
 let fault=false,posts=0;const io={...fs,async rename(...args){if(fault)throw raw;return fs.rename(...args);}};const store=new FileTransactionIntentStore({filePath:path,io});await store.reserveOriginal(account,'native');store.captureOriginal(account,{hash:tx.hash,raw:tx.serialized,transaction,capabilities:caps},'native');
 const service=new TransactionSubmissions({intentStore:store,provider:{send:async()=>{posts++;throw Error('PUBLIC no network');}},capabilities:async()=>caps,verifyChain:async()=>{}});fault=true;
 await assert.rejects(mode==='save'?store.saveOriginal(account,tx.hash,()=>{}):service.submit(tx.serialized,transaction,caps,{account,assert(){}}),e=>Object.hasOwn(e,'cause')&&e.cause===raw);
 const held=store.localOriginal(account);assert.equal(held.storageCausePresent,true);assert.equal(held.storageCause,raw);assert.equal(held.originalCausePresent,false);assert.equal(held.native.hash,tx.hash);assert.equal(posts,0);await assert.rejects(store.assertNoPreparation(account));
});
for(const kind of ['outer-proxy','data-getter','data-proxy','field-getter'])test(`PUBLIC native submission ${kind} failure preserves original UNKNOWN`,async t=>{
 const dir=await fs.mkdtemp(join(tmpdir(),'ynx-native-send-failure-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const path=join(dir,'journal.json'),native=JSON.parse(await fs.readFile(new URL('./fixtures/transaction-durability/native-json-contract-fixture.json',import.meta.url),'utf8'));
 const caps=parseFeeModel({version:'ynx-ethereum-native-v1',enabled:true,chainId:'0x1917',transactionType:'0x0',feeYNXT:'1',feeWei:'0xde0b6b3a7640000',gas:'0x61a8',gasPrice:'0x246139ca8000',decimals:18,amountQuantumWei:'0xde0b6b3a7640000',scope:'whole-YNXT plain native transfers',fullEVM:false,eip1559:false,durability:native.capability});
 const tx=Transaction.from({type:0,chainId:6423,nonce:1,to:'0x'+'22'.repeat(20),value:10n**18n,gasLimit:25000,gasPrice:BigInt(caps.gasPrice),signature:{r:'0x'+'0'.repeat(63)+'1',s:'0x'+'0'.repeat(63)+'1',yParity:0}}),account=tx.from.toLowerCase(),transaction={from:account,to:tx.to.toLowerCase(),chainId:'0x1917',nonce:'0x1',value:'0xde0b6b3a7640000'};let traps=0,calls=0;
 const trap=()=>{traps++;throw Error('PUBLIC getter must not run');},proxy=()=>new Proxy({},{get:trap,getOwnPropertyDescriptor:trap,ownKeys:trap});let raw;
 if(kind==='outer-proxy')raw=proxy();else if(kind==='data-getter')raw=Object.defineProperty(Error('PUBLIC failure'),'data',{get:trap});else if(kind==='data-proxy')raw={data:proxy()};else raw={data:Object.defineProperty({},'rpcCode',{get:trap,enumerable:true})};
 const store=new FileTransactionIntentStore({filePath:path});await store.reserveOriginal(account,'native');store.captureOriginal(account,{hash:tx.hash,raw:tx.serialized,transaction,capabilities:caps},'native');
 const service=new TransactionSubmissions({intentStore:store,provider:{async send(){calls++;throw raw;}},capabilities:async()=>caps,verifyChain:async()=>{}});let caught;try{await service.submit(tx.serialized,transaction,caps,{account,assert(){}});assert.fail('expected failure');}catch(e){caught=e;}
 assert.equal(caught.data.code,'EXTERNAL_OUTCOME_UNKNOWN');assert.equal(caught.data.transactionHash,tx.hash);assert.equal(caught.cause,raw);assert.equal(traps,0);assert.equal(calls,1);assert.equal((await new FileTransactionIntentStore({filePath:path}).snapshot())[0].hash,tx.hash);await assert.rejects(service.assertResolved(account));
});
for(const phase of ['unresolvedPreparation','pqSummaries','snapshot'])for(const sameAccount of [true,false])test(`PUBLIC ${phase} owner enter-save-release ABA ${sameAccount?'invalidates same account':'preserves other account view'}`,async t=>{
 const dir=await fs.mkdtemp(join(tmpdir(),'ynx-owner-aba-public-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const path=join(dir,'journal.json'),native=JSON.parse(await fs.readFile(new URL('./fixtures/transaction-durability/native-json-contract-fixture.json',import.meta.url),'utf8'));
 const caps=parseFeeModel({version:'ynx-ethereum-native-v1',enabled:true,chainId:'0x1917',transactionType:'0x0',feeYNXT:'1',feeWei:'0xde0b6b3a7640000',gas:'0x61a8',gasPrice:'0x246139ca8000',decimals:18,amountQuantumWei:'0xde0b6b3a7640000',scope:'whole-YNXT plain native transfers',fullEVM:false,eip1559:false,durability:native.capability});
 const tx=Transaction.from({type:0,chainId:6423,nonce:1,to:'0x'+'22'.repeat(20),value:10n**18n,gasLimit:25000,gasPrice:BigInt(caps.gasPrice),signature:{r:'0x'+'0'.repeat(63)+'1',s:'0x'+'0'.repeat(63)+'1',yParity:0}}),account=tx.from.toLowerCase(),transaction={from:account,to:tx.to.toLowerCase(),chainId:'0x1917',nonce:'0x1',value:'0xde0b6b3a7640000'},selected=sameAccount?account:'0x'+'44'.repeat(20);
 const store=new FileTransactionIntentStore({filePath:path}),service=new TransactionSubmissions({intentStore:store}),read=store[phase].bind(store),before=store.originalOwnerRevision(account),otherBefore=store.originalOwnerRevision('0x'+'44'.repeat(20));let signal,release;const entered=new Promise(r=>{signal=r;}),gate=new Promise(r=>{release=r;});store[phase]=async(...args)=>{const result=await read(...args);signal();await gate;return result;};const pending=service.list(selected);await entered;
 await store.reserveOriginal(account,'native');const enteredVersion=store.originalOwnerRevision(account);assert.notEqual(enteredVersion,before);store.captureOriginal(account,{hash:tx.hash,raw:tx.serialized,transaction,capabilities:caps},'native');await store.saveOriginal(account,tx.hash,()=>{});assert.notEqual(store.originalOwnerRevision(account),enteredVersion);assert.equal(store.originalOwnerRevision('0x'+'44'.repeat(20)),otherBefore);assert.equal(store.localOriginal(account),null);store[phase]=read;release();
 if(sameAccount){await assert.rejects(pending,e=>e.data?.code==='TRANSACTION_PENDING_SNAPSHOT_CHANGED');const rows=await service.list(account);assert.equal(rows.length,1);assert.equal(rows[0].hash,tx.hash);assert.equal(rows[0].canRetryExact,false);if(phase==='snapshot'){const beforeFailedReserve=store.originalOwnerRevision(account);await assert.rejects(store.reserveOriginal(account,'native'));assert.notEqual(store.originalOwnerRevision(account),beforeFailedReserve);assert.equal(store.originalOwnerRevision('0x'+'44'.repeat(20)),otherBefore);}}else assert.deepEqual(await pending,[]);
});
