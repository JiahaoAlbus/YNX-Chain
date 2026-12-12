import assert from "node:assert/strict";
import test from "node:test";
import { createSignedNativeTransfer, ynxAddressFromEVM } from "@ynx-chain/wallet-auth";
import { NativeBroadcastUnknown, NativeChainClient } from "./nativeTransfer";
import { NATIVE_DURABILITY_MODEL,createNativeDurabilityEvidence } from "./nativeDurability";
import { NATIVE_PREPARATION_PREFIX,NativePreparationFailure,NativeSigningResultUnknown,NATIVE_OUTBOX_PREFIX,NATIVE_HISTORY_PREFIX,NATIVE_OUTBOX_HISTORY_PREFIX, NativeOutboxBlocked, NativeOutboxStorageError, NativeTransferOutbox } from "./nativeTransferOutbox";
import { WalletOperationLifecycle } from "../security/operationLifecycle";
import type { SecureStorageAdapter } from "../storage/walletRepository";
import {WalletRepository,WalletSecretRecoveryRequired} from "../storage/walletRepository";

const account=ynxAddressFromEVM("0x7e5f4552091a69125d5dfcb7b8c2659029395bdf"),to=ynxAddressFromEVM("0xffffffffffffffffffffffffffffffffffffffff");
const signed=createSignedNativeTransfer({accountSecret:"0".repeat(63)+"1",to,amount:25,nonce:7});
const storageKey=NATIVE_OUTBOX_PREFIX+account;
const noGuard=()=>{};
for(const arm of ["normal","typed"] as const)for(const fault of ["before-write","after-write","readback","mismatch"] as const)test(`r2 post-sign second marker ${arm} ${fault} keeps original in normal owner read after lock`,async()=>{
 const storage=new MemoryStorage(),set=storage.setItem.bind(storage),get=storage.getItem.bind(storage);let markers=0,prepares=0,posts=0;const operations=lifecycle(),lease=operations.scope().begin();
 storage.setItem=async(k,v)=>{if(k.startsWith(NATIVE_PREPARATION_PREFIX)&&++markers===2){if(fault==="before-write")throw Error('QA_SECOND_MARKER_BEFORE');await set(k,v);if(fault==="after-write")throw Error('QA_SECOND_MARKER_AFTER');return}await set(k,v)};
 storage.getItem=async k=>{if(k.startsWith(NATIVE_PREPARATION_PREFIX)&&markers===2){if(fault==="readback")throw Error('QA_SECOND_MARKER_READ');if(fault==="mismatch")return 'wrong'}return get(k)};
 const remote=client(async()=>{posts++;throw Error('unexpected broadcast')}),owner=new NativeTransferOutbox(storage);let original:any,caught:any;
 try{await owner.sendNew(account,remote,lease.assert,async()=>{prepares++;original=createSignedNativeTransfer({accountSecret:'0'.repeat(63)+'1',to,amount:25,nonce:7});operations.lock();if(arm==='typed')throw new NativePreparationFailure(Error('QA_ORIGINAL_CAUSE'),original);return original})}catch(e){caught=e}finally{lease.finish()}
 assert.ok(caught instanceof NativeOutboxStorageError);assert.equal(caught.retainedOriginal?.payload,original.payload);assert.ok(caught.storageCause);
 const retained=(await new NativeTransferOutbox(storage).read(account))!;assert.equal(retained.payload,original.payload);assert.equal(retained.hash,original.hash);assert.equal(retained.localRetention?.durable,false);
 if(arm==='typed')assert.equal(retained.localRetention?.originalCause?.message,'QA_ORIGINAL_CAUSE');
 assert.ok(retained.localRetention?.storageCause);assert.equal(operations.isUnlocked(),false);assert.equal(prepares,1);assert.equal(posts,0);
 const recovered=await owner.recover(account,remote,noGuard);assert.equal(recovered?.payload,original.payload);
 if(recovered?.localRetention||arm==='typed')await assert.rejects(owner.retry(account,original.hash,remote,noGuard,async()=>{throw Error('must not prompt')}),NativeOutboxBlocked);
 else{const stop=Error('Fresh explicit authorization still required');await assert.rejects(owner.retry(account,original.hash,remote,noGuard,async()=>{throw stop}),e=>e===stop);}
 await assert.rejects(owner.sendNew(account,remote,noGuard,async()=>{prepares++;return original}),NativeOutboxBlocked);assert.equal(prepares,1);
 const cold=new MemoryStorage();cold.values=new Map(storage.values);
 if(recovered?.localRetention){await assert.rejects(new NativeTransferOutbox(cold).read(account),NativeSigningResultUnknown);await assert.rejects(new NativeTransferOutbox(cold).sendNew(account,remote,noGuard,async()=>{prepares++;return original}),NativeSigningResultUnknown);}
 else{assert.equal((await new NativeTransferOutbox(cold).read(account))?.payload,original.payload);await assert.rejects(new NativeTransferOutbox(cold).sendNew(account,remote,noGuard,async()=>{prepares++;return original}),NativeOutboxBlocked);}
 assert.equal(prepares,1);assert.equal(posts,0);
});
test("r2 unresolved public-owner capacity is checked before signing and never evicts originals",async()=>{
 const storage=new MemoryStorage();const set=storage.setItem.bind(storage);storage.setItem=async(k,v)=>{if(k.startsWith(NATIVE_PREPARATION_PREFIX)&&JSON.parse(v).phase!=='preparing')throw Error('QA_FAIL_AFTER_SIGN');await set(k,v)};let signs=0;
 const owner=new NativeTransferOutbox(storage),remote=client(async()=>{throw Error('must not broadcast')});
 const originals:any[]=[];
 for(let i=1;i<=8;i++){
  const prepared=createSignedNativeTransfer({accountSecret:i.toString(16).padStart(64,'0'),to,amount:25,nonce:7}),a=ynxAddressFromEVM(prepared.transaction.from);originals.push({a,prepared});
  await assert.rejects(owner.sendNew(a,remote,noGuard,async()=>{signs++;return prepared}),NativeOutboxStorageError);
 }
 const ninth=createSignedNativeTransfer({accountSecret:'9'.padStart(64,'0'),to,amount:25,nonce:7});
 await assert.rejects(owner.sendNew(ynxAddressFromEVM(ninth.transaction.from),remote,noGuard,async()=>{signs++;return ninth}),NativeOutboxBlocked);assert.equal(signs,8);
 for(const {a,prepared} of originals)assert.equal((await owner.read(a))?.payload,prepared.payload);
});
test("durable preparation persisted marker ACK loss never invokes a signer and blocks after cold reopen",async()=>{
 const storage=new MemoryStorage();storage.setItem=async(k,v)=>{storage.values.set(k,v);throw Error('marker persisted but acknowledgement lost')};let signs=0;
 await assert.rejects(new NativeTransferOutbox(storage).sendNew(account,client(async()=>{throw Error('unexpected')}),noGuard,async()=>{signs++;return signed}),NativeOutboxStorageError);
 await assert.rejects(new NativeTransferOutbox(storage).read(account),NativeSigningResultUnknown);
 await assert.rejects(new NativeTransferOutbox(storage).sendNew(account,client(async()=>{throw Error('unexpected')}),noGuard,async()=>{signs++;return signed}),NativeSigningResultUnknown);assert.equal(signs,0);
});
test("durable preparation typed native-only failure blocks retry without prompting or POST",async()=>{
 const storage=new MemoryStorage();let posts=0,prompts=0;
 const remote=client(async()=>{posts++;throw Error('unexpected')});
 await assert.rejects(new NativeTransferOutbox(storage).sendNew(account,remote,noGuard,async()=>{throw new NativePreparationFailure(Error('Pay binding failed'),signed)}));
 const cold=new NativeTransferOutbox(storage);assert.equal((await cold.read(account))?.hash,signed.hash);
 await assert.rejects(cold.retry(account,signed.hash,remote,noGuard,async()=>{prompts++}),NativeOutboxBlocked);
 assert.equal(prompts,0);assert.equal(posts,0);
});
test("durable preparation marker rejection prevents even the first signer invocation",async()=>{
 const storage=new MemoryStorage();storage.setItem=async()=>{throw Error('preparation marker denied')};let signs=0,posts=0;
 await assert.rejects(new NativeTransferOutbox(storage).sendNew(account,client(async()=>{posts++;throw Error('unexpected')}),noGuard,async()=>{signs++;return signed}),NativeOutboxStorageError);
 assert.equal(signs,0);assert.equal(posts,0);
});
test("durable preparation process death and cold null block replacement signing",async()=>{
 const storage=new MemoryStorage();let signs=0;
 await assert.rejects(new NativeTransferOutbox(storage).sendNew(account,client(async()=>{throw Error('unexpected')}),noGuard,async()=>{signs++;throw Error('simulated process death after unknown producer result')}));
 assert.equal(storage.values.has(storageKey),false);assert.ok(storage.values.has(NATIVE_PREPARATION_PREFIX+account));
 await assert.rejects(new NativeTransferOutbox(storage).read(account),NativeSigningResultUnknown);
 await assert.rejects(new NativeTransferOutbox(storage).sendNew(account,client(async()=>{throw Error('unexpected')}),noGuard,async()=>{signs++;return signed}),NativeSigningResultUnknown);
 assert.equal(signs,1);
});
test("durable preparation late lock and producer error retain public original without POST",async()=>{
 for(const typed of [false,true]){
  const storage=new MemoryStorage();let locked=false,posts=0;
  await assert.rejects(new NativeTransferOutbox(storage).sendNew(account,client(async()=>{posts++;throw Error('unexpected')}),()=>{if(locked)throw Error('locked')},async()=>{locked=true;if(typed)throw new NativePreparationFailure(Error('locked'),signed);return signed}));
  const retained=await new NativeTransferOutbox(storage).read(account);assert.equal(retained?.phase,'prepared');assert.equal(retained?.hash,signed.hash);assert.equal(posts,0);
 }
});
test("durable preparation signed-record write rejection preserves UNKNOWN barrier after restart",async()=>{
 const storage=new MemoryStorage();storage.failWrite=1;let signs=0;
 await assert.rejects(new NativeTransferOutbox(storage).sendNew(account,client(async()=>{throw Error('unexpected')}),noGuard,async()=>{signs++;return signed}),NativeOutboxStorageError);
 const warm=await new NativeTransferOutbox(storage).read(account);assert.equal(warm?.hash,signed.hash);assert.equal(warm?.localRetention?.durable,false);
 const cold=new MemoryStorage();cold.values=new Map(storage.values);
 await assert.rejects(new NativeTransferOutbox(cold).read(account),NativeSigningResultUnknown);
 await assert.rejects(new NativeTransferOutbox(cold).sendNew(account,client(async()=>{throw Error('unexpected')}),noGuard,async()=>{signs++;return signed}),NativeSigningResultUnknown);assert.equal(signs,1);
});
class MemoryStorage implements SecureStorageAdapter {
  values=new Map<string,string>();events:string[]=[];writes=0;failWrite=0;failRead=0;reads=0;afterRead:(key:string)=>void=()=>{};
  // Legacy numbered fault injection remains scoped to original outbox/history
  // I/O. The new preparation namespace has separate targeted fault controls.
  async getItem(key:string){const preparation=key.startsWith(NATIVE_PREPARATION_PREFIX);if(!preparation)this.events.push("read");const value=this.values.get(key)??null;if(!preparation)this.afterRead(key);if(!preparation&&++this.reads===this.failRead)throw new Error("synthetic read failure");return value}
  async setItem(key:string,value:string){const preparation=key.startsWith(NATIVE_PREPARATION_PREFIX);if(!preparation){this.events.push("write");if(++this.writes===this.failWrite)throw new Error("synthetic write failure")}this.values.set(key,value)}
  async deleteItem(){throw new Error("Outbox must never delete the record")}
}
function response(value:unknown,status=200){return new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json"}})}
function success(replayed=false){return {transaction:{hash:signed.hash,...signed.transaction},replayed,truthfulStatus:"signature-verified-authoritative-native-transfer"}}
const blockHash="0x"+"a".repeat(64);
function receipt(){return {transactionHash:signed.hash,from:signed.transaction.from,to:signed.transaction.to,blockNumber:"0x2",blockHash,status:"0x1",contractAddress:null,transactionIndex:"0x0",gasUsed:"0x5208",ynxNativeTransaction:{type:"transfer",amountYNXT:"25",feeYNXT:"1",nonce:"0x7"},ynxDurability:{version:NATIVE_DURABILITY_MODEL.version,scope:"local-snapshot",status:"durable",transactionHash:signed.hash,blockNumber:"0x2",blockHash,checkpointBlockNumber:"0x2",checkpointBlockHash:blockHash,snapshotIntegrity:"0x"+"b".repeat(64)}}}
function client(fetcher:(url:string,init?:RequestInit)=>Promise<Response>,verify=false,rpcPassthrough=false){return new NativeChainClient("https://rpc.ynxweb4.com",async(url,init)=>{if(rpcPassthrough||!url.endsWith("/evm"))return fetcher(url,init);const {id,method}=JSON.parse(String(init?.body));const value=method==="eth_chainId"?"0x1917":method==="ynx_getDurabilityModel"?NATIVE_DURABILITY_MODEL:verify&&method==="ynx_getTransactionDurability"?receipt().ynxDurability:verify&&method==="eth_getTransactionReceipt"?receipt():undefined;if(value===undefined)return fetcher(url,init);return response({jsonrpc:"2.0",id,result:value})})}
function fixtureOutbox(storage:MemoryStorage){return new NativeTransferOutbox(storage)}
function lifecycle(){const operations=new WalletOperationLifecycle();operations.setAccount(account);const unlock=operations.scope().begin({requireUnlocked:false});operations.unlock(unlock);unlock.finish();return operations}
function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r});return {promise,resolve}}

for(const cancelled of [false,true])test(`actual Native offline key recovery ${cancelled?"cancelled":"completed"} preserves other accounts and the cold original unknown outbox`,async()=>{
  class RecoveryStorage extends MemoryStorage{
    assertSecretProtectionAvailable?: (guard?:()=>void)=>Promise<void>;
    authenticatedSecrets={getItem:(key:string)=>this.getItem(key),setItem:(key:string,value:string)=>this.setItem(key,value),deleteItem:(key:string)=>this.deleteItem(key)};
    async deleteItem(key?:string){assert.ok(key);assert.ok(!key.startsWith(NATIVE_OUTBOX_PREFIX),"key recovery must not delete a transaction");this.values.delete(key)}
  }
  const storage=new RecoveryStorage(),repository=new WalletRepository(storage),secret="1".padStart(64,"0");
  await repository.addAccount({secretHex:secret,label:"Offline primary",createdAt:"2026-10-04T00:00:00.000Z",backupConfirmed:true});
  await repository.addAccount({secretHex:"2".padStart(64,"0"),label:"Other account",createdAt:"2026-10-04T00:01:00.000Z",backupConfirmed:true});
  await repository.selectAccount(account);
  await fixtureOutbox(storage).sendNew(account,client(async()=>{throw Error("synthetic lost ACK")}),noGuard,async()=>signed);
  const original=storage.values.get(storageKey),manifest=await repository.load();
  storage.values.delete(`ynx.wallet.account.auth.v3.${account}`);
  await assert.rejects(repository.accountSecret(account),WalletSecretRecoveryRequired);
  const operations=lifecycle();operations.lock();const lease=operations.scope().begin({requireUnlocked:false});
  const entered=deferred<void>(),released=deferred<void>();storage.assertSecretProtectionAvailable=async guard=>{entered.resolve();await released.promise;guard?.()};
  const restoring=repository.restoreAccountSecret(account,secret,lease.assert);await entered.promise;
  if(cancelled)operations.lock();released.resolve();
  if(cancelled)await assert.rejects(restoring);else await restoring;
  lease.finish();assert.deepEqual(await repository.load(),manifest);assert.equal(storage.values.get(storageKey),original);
  const cold=new NativeTransferOutbox(storage),retained=await cold.read(account);assert.equal(retained?.phase,"unknown");assert.equal(retained?.payload,signed.payload);assert.equal(retained?.hash,signed.hash);
  let prepares=0,posts=0;
  await assert.rejects(cold.sendNew(account,client(async()=>{posts++;throw Error("must not post")}),noGuard,async()=>{prepares++;return signed}),NativeOutboxBlocked);
  assert.equal(prepares,0);assert.equal(posts,0);assert.equal(storage.values.get(storageKey),original);
  if(cancelled)await assert.rejects(repository.accountSecret(account),WalletSecretRecoveryRequired);
  else assert.equal(await repository.accountSecret(account),secret);
});

// Exact production signature and durability validator; synthetic local checkpoint,
// not a real network receipt. No key or signed payload is returned by history.
function retainedFixture(prepared=signed,phase="accepted"){
  const r=receipt();Object.assign(r,{transactionHash:prepared.hash,from:prepared.transaction.from,to:prepared.transaction.to});
  Object.assign(r.ynxNativeTransaction,{amountYNXT:String(prepared.transaction.amount),feeYNXT:String(prepared.transaction.fee),nonce:"0x"+prepared.transaction.nonce.toString(16)});
  r.ynxDurability.transactionHash=prepared.hash;
  return {version:1,account,origin:"https://rpc.ynxweb4.com",...prepared,phase,attempts:1,createdAt:"2026-10-03T01:00:00.000Z",updatedAt:"2026-10-03T01:01:00.000Z",replayed:false,
    durabilityEvidence:createNativeDurabilityEvidence("https://rpc.ynxweb4.com",NATIVE_DURABILITY_MODEL,r,prepared.transaction,prepared.hash)};
}

function publishedResolution(){
  const record=retainedFixture();
  return {version:1,account,origin:record.origin,payload:record.payload,hash:record.hash,transaction:record.transaction,resolvedAt:record.updatedAt,durabilityEvidence:record.durabilityEvidence};
}

test("published Android resolution remains exact-hash readable after active journal replacement without writes",async()=>{
  const storage=new MemoryStorage(),legacyKey=NATIVE_OUTBOX_HISTORY_PREFIX+account+"."+signed.hash;
  storage.values.set(legacyKey,JSON.stringify(publishedResolution()));
  const next=createSignedNativeTransfer({accountSecret:"0".repeat(63)+"1",to,amount:28,nonce:8});
  storage.values.set(storageKey,JSON.stringify({...retainedFixture(next,"unknown"),durabilityEvidence:null}));
  const before=new Map(storage.values),outbox=fixtureOutbox(storage);
  assert.deepEqual(await outbox.resolution(account,signed.hash),publishedResolution());
  assert.equal(await outbox.resolution(to,signed.hash),null);
  assert.deepEqual(storage.values,before);assert.equal(storage.writes,0);
  assert.equal((await outbox.read(account))?.hash,next.hash);
  assert.equal((await outbox.history(account,noGuard)).records.length,0,"known-hash access is not pretend archive enumeration");
});

for(const field of ["account","hash","transaction","durabilityEvidence","resolvedAt","origin","extra"] as const)test(`published resolution rejects corrupt ${field} without rewriting the archive`,async()=>{
  const storage=new MemoryStorage(),value:any=publishedResolution();
  if(field==="transaction")value.transaction={...value.transaction,amount:26};
  else if(field==="durabilityEvidence")value.durabilityEvidence=null;
  else value[field]=field==="account"?to:field==="hash"?"0x"+"0".repeat(64):field==="origin"?"https://rpc.ynxweb4.com/":"invalid";
  storage.values.set(NATIVE_OUTBOX_HISTORY_PREFIX+account+"."+signed.hash,JSON.stringify(value));const before=new Map(storage.values);
  await assert.rejects(fixtureOutbox(storage).resolution(account,signed.hash),NativeOutboxStorageError);
  assert.deepEqual(storage.values,before);assert.equal(storage.writes,0);
});

test("known-hash resolution verifies current archives too and does not conceal a corrupt published copy",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage);
  storage.values.set(storageKey,JSON.stringify(retainedFixture()));await outbox.acknowledge(account,signed.hash,noGuard);
  const before=new Map(storage.values);assert.deepEqual(await outbox.resolution(account,signed.hash),publishedResolution());assert.deepEqual(storage.values,before);
  storage.values.set(NATIVE_OUTBOX_HISTORY_PREFIX+account+"."+signed.hash,"{}");
  await assert.rejects(outbox.resolution(account,signed.hash),NativeOutboxStorageError);
});

test("reopen recovers only the retained original by public reads, never signs, POSTs or auto-Dones",async()=>{
  const storage=new MemoryStorage();storage.values.set(storageKey,JSON.stringify({...retainedFixture(signed,"unknown"),durabilityEvidence:null}));
  let posts=0;const remote=client(async(_url,init)=>{if(init?.method==="POST")posts++;throw new Error("unexpected request")},true);
  const recovered=await fixtureOutbox(storage).recover(account,remote,noGuard);
  assert.equal(recovered?.hash,signed.hash);assert.equal(recovered?.payload,signed.payload);assert.equal(recovered?.phase,"accepted");assert.equal(posts,0);
  await assert.rejects(fixtureOutbox(storage).sendNew(account,remote,noGuard,async()=>{throw new Error("must not sign")}),NativeOutboxBlocked);
  assert.equal(storage.values.has(NATIVE_HISTORY_PREFIX+account+"."+signed.hash),false);
});

test("accepted checkpoint survives reopen and repeated check without network downgrade or resend permission",async()=>{
  const storage=new MemoryStorage();storage.values.set(storageKey,JSON.stringify(retainedFixture()));const before=new Map(storage.values);let reads=0;
  const remote=client(async()=>{reads++;throw new Error("node no longer has the checkpoint")});
  assert.equal((await fixtureOutbox(storage).recover(account,remote,noGuard))?.phase,"accepted");
  assert.equal((await fixtureOutbox(storage).checkStatus(account,signed.hash,remote,noGuard)).phase,"accepted");
  assert.equal(reads,0);assert.deepEqual(storage.values,before);
  await assert.rejects(fixtureOutbox(storage).retry(account,signed.hash,remote,noGuard,async()=>{}),NativeOutboxBlocked);
  await assert.rejects(fixtureOutbox(storage).recover(account,new NativeChainClient("https://other.example"),noGuard),/different RPC origin/);
});

test("recovery returns missing/Done unchanged and stale account guard prevents any network query",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage);let reads=0;const remote=client(async()=>{reads++;throw new Error()});
  assert.equal(await outbox.recover(account,remote,noGuard),null);
  storage.values.set(storageKey,JSON.stringify(retainedFixture(signed,"done")));const before=new Map(storage.values);
  assert.equal((await outbox.recover(account,remote,noGuard))?.phase,"done");
  await assert.rejects(outbox.recover(account,remote,()=>{throw new Error("account changed")}),/account changed/);
  assert.equal(reads,0);assert.deepEqual(storage.values,before);
});

test("completed history retains independent originals across pages, restart and the next unknown transfer",async()=>{
  const storage=new MemoryStorage(),hashes:string[]=[];
  for(let nonce=7;nonce<10;nonce++){
    const next=createSignedNativeTransfer({accountSecret:"0".repeat(63)+"1",to,amount:nonce+18,nonce});hashes.push(next.hash);
    storage.values.set(storageKey,JSON.stringify(retainedFixture(next)));
    await fixtureOutbox(storage).acknowledge(account,next.hash,noGuard);
  }
  const outbox=fixtureOutbox(storage),first=await outbox.history(account,noGuard,null,2);
  assert.deepEqual(first.records.map(value=>value.hash),hashes.slice(1).reverse());assert.equal(first.nextCursor,hashes[0]);
  const last=await outbox.history(account,noGuard,first.nextCursor,2);assert.deepEqual(last.records.map(value=>value.hash),[hashes[0]]);assert.equal(last.nextCursor,null);
  const newest=first.records[0];assert.ok(newest);
  assert.equal(newest.to,to);assert.equal(newest.scope,"local-snapshot");assert.equal(newest.consensusFinality,false);
  assert.equal(Object.hasOwn(newest,"payload"),false);assert.equal(Object.hasOwn(newest,"transaction"),false);assert.equal(Object.hasOwn(newest,"durabilityEvidence"),false);
  const next=createSignedNativeTransfer({accountSecret:"0".repeat(63)+"1",to,amount:28,nonce:10});
  await outbox.sendNew(account,client(async()=>{throw new Error("lost ACK")}),noGuard,async()=>next);
  assert.equal((await outbox.read(account))?.phase,"unknown");
  assert.deepEqual((await fixtureOutbox(storage).history(account,noGuard)).records.map(value=>value.hash),hashes.reverse());
});

test("history never promotes an unresolved record and migrates only an older proven Done original",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage);
  storage.values.set(storageKey,JSON.stringify(retainedFixture(signed,"observed")));
  assert.equal((await outbox.history(account,noGuard)).records.length,0);
  storage.values.set(storageKey,JSON.stringify(retainedFixture(signed,"done")));
  const saved=storage.values.get(storageKey);
  assert.equal((await outbox.history(account,noGuard)).records[0]?.hash,signed.hash);
  assert.equal(storage.values.get(storageKey),saved,"migration does not rewrite the original journal");
  const before=new Map(storage.values);await outbox.history(account,noGuard);assert.deepEqual(storage.values,before);
});

for(const prefix of [NATIVE_HISTORY_PREFIX,"ynx.wallet.native-history-node.v1.","ynx.wallet.native-history-head.v1."])for(const mode of ["write","readback"] as const)test(`history ${prefix} ${mode} interruption retains the accepted journal and resumes without duplicates`,async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage);storage.values.set(storageKey,JSON.stringify(retainedFixture()));
  const set=storage.setItem.bind(storage),get=storage.getItem.bind(storage);let interrupted=false;
  storage.setItem=async(key,value)=>{if(key.startsWith(prefix)){if(mode==="write")throw new Error("interrupted");await set(key,value);interrupted=true;return}await set(key,value)};
  storage.getItem=async key=>{if(interrupted&&key.startsWith(prefix))throw new Error("lost readback");return get(key)};
  await assert.rejects(()=>outbox.acknowledge(account,signed.hash,noGuard),NativeOutboxStorageError);
  assert.equal(JSON.parse(storage.values.get(storageKey)!).phase,"accepted");
  storage.setItem=set;storage.getItem=get;
  await fixtureOutbox(storage).acknowledge(account,signed.hash,noGuard);
  assert.equal((await fixtureOutbox(storage).history(account,noGuard)).records.length,1);
  assert.equal((await outbox.read(account))?.phase,"done");
});

test("older Done cannot be overwritten or trigger signing when its archive cannot be verified",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage);storage.values.set(storageKey,JSON.stringify(retainedFixture(signed,"done")));
  const original=storage.values.get(storageKey);let signatures=0,broadcasts=0;const set=storage.setItem.bind(storage);
  storage.setItem=async(key,value)=>{if(key.startsWith(NATIVE_HISTORY_PREFIX))throw new Error("storage unavailable");await set(key,value)};
  await assert.rejects(()=>outbox.sendNew(account,client(async()=>{broadcasts++;throw new Error()}),noGuard,async()=>{signatures++;return signed}),NativeOutboxStorageError);
  assert.equal(signatures,0);assert.equal(broadcasts,0);assert.equal(storage.values.get(storageKey),original);
});

test("history binds account, hash, saved signature and exact proof and rejects cyclic pages without deleting records",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage);storage.values.set(storageKey,JSON.stringify(retainedFixture()));await outbox.acknowledge(account,signed.hash,noGuard);
  assert.equal((await outbox.history(to,noGuard)).records.length,0);
  await assert.rejects(()=>outbox.history(to,noGuard,signed.hash),NativeOutboxStorageError);
  const savedKey=NATIVE_HISTORY_PREFIX+account+"."+signed.hash,good=storage.values.get(savedKey)!;
  const bad=JSON.parse(good);bad.durabilityEvidence.receipt.ynxNativeTransaction.amountYNXT="26";storage.values.set(savedKey,JSON.stringify(bad));
  await assert.rejects(()=>outbox.history(account,noGuard),NativeOutboxStorageError);
  let signs=0;await assert.rejects(()=>outbox.sendNew(account,client(async()=>response(success())),noGuard,async()=>{signs++;return signed}),NativeOutboxStorageError);assert.equal(signs,0);
  storage.values.set(savedKey,good);
  const nodeKey="ynx.wallet.native-history-node.v1."+account+"."+signed.hash;
  storage.values.set(nodeKey,JSON.stringify({version:1,account,hash:signed.hash,previous:signed.hash}));const before=new Map(storage.values);
  await assert.rejects(()=>outbox.history(account,noGuard),NativeOutboxStorageError);assert.deepEqual(storage.values,before);
  for(const limit of [0,51,1.5])await assert.rejects(()=>outbox.history(account,noGuard,null,limit),NativeOutboxStorageError);
});

test("locking during archive publication prevents Done and preserves an explicitly recoverable original",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage);storage.values.set(storageKey,JSON.stringify(retainedFixture()));
  let active=true;storage.afterRead=key=>{if(key.startsWith(NATIVE_HISTORY_PREFIX))active=false};
  await assert.rejects(()=>outbox.acknowledge(account,signed.hash,()=>{if(!active)throw new Error("locked")}),/locked/);
  assert.equal(JSON.parse(storage.values.get(storageKey)!).phase,"accepted");storage.afterRead=()=>{};
  await outbox.acknowledge(account,signed.hash,noGuard);assert.equal((await outbox.history(account,noGuard)).records.length,1);
});

test("real 25 YNXT signed bytes and dispatch marker are read back before POST; legacy acceptance stays observed",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage);let calls=0;
  const remote=client(async(url,init)=>{calls++;assert.equal(url,"https://rpc.ynxweb4.com/transactions/broadcast");assert.equal(init?.body,signed.payload);assert.equal(init?.method,"POST");assert.equal(init?.redirect,"error");const saved=JSON.parse(storage.values.get(storageKey)!);assert.equal(saved.phase,"unknown");assert.equal(saved.hash,signed.hash);assert.equal(saved.attempts,1);assert.deepEqual(storage.events,["read","write","read","write","read"]);return response(success(),201)});
  const result=await outbox.sendNew(account,remote,noGuard,async()=>signed);
  assert.equal(result.phase,"observed");assert.equal(result.replayed,false);assert.equal(calls,1);
  assert.equal((await fixtureOutbox(storage).read(account))?.payload,signed.payload);
  await assert.rejects(()=>outbox.sendNew(account,remote,noGuard,async()=>{throw new Error("must not sign")}),NativeOutboxBlocked);
  await assert.rejects(()=>outbox.acknowledge(account,signed.hash,noGuard),NativeOutboxBlocked);
});

for(const [name,fetcher] of [
  ["lost ACK",async()=>{throw new Error("connection lost")}],
  ["503 durability uncertainty",async()=>response({error:"needs confirmation",status:"transaction_durability_uncertain",transactionHash:signed.hash},503)],
  ["503 wrong server hash",async()=>response({status:"transaction_durability_uncertain",transactionHash:"0x"+"0".repeat(64)},503)],
  ["non JSON",async()=>new Response("proxy unavailable",{status:502})],
  ["hash mismatch",async()=>response({...success(),transaction:{...signed.transaction,hash:"0x"+"0".repeat(64)}})],
  ["wrong amount",async()=>response({...success(),transaction:{...signed.transaction,hash:signed.hash,amount:26}})],
  ["missing replayed flag",async()=>response({transaction:{...signed.transaction,hash:signed.hash},truthfulStatus:"signature-verified-authoritative-native-transfer"})],
  ["unbound HTTP400",async()=>response({error:"decode signed transaction"},400)],
  ["unbound HTTP403",async()=>response({error:"forbidden"},403)],
  ["nonce rejection",async()=>response({error:"nonce conflicts"},409)],
] as const)test(`${name} retains the original bytes/hash across reload and blocks any new signer`,async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage);let signatures=0;
  const result=await outbox.sendNew(account,client(fetcher),noGuard,async()=>{signatures++;return signed});
  assert.equal(result.phase,"unknown");assert.equal(result.payload,signed.payload);assert.equal(result.hash,signed.hash);
  const restarted=fixtureOutbox(storage);
  assert.deepEqual(await restarted.read(account),result);
  await assert.rejects(()=>restarted.sendNew(account,client(fetcher),noGuard,async()=>{signatures++;return signed}),NativeOutboxBlocked);assert.equal(signatures,1);
});

test("HTTP uncertainty preserves status and reported hash while keeping the expected hash separate",async()=>{
  const reported="0x"+"0".repeat(64);
  await assert.rejects(()=>client(async()=>response({status:"transaction_durability_uncertain",transactionHash:reported},503)).broadcast(signed.payload,signed.transaction,signed.hash),(error:unknown)=>{assert.ok(error instanceof NativeBroadcastUnknown);assert.equal(error.hash,signed.hash);assert.equal(error.reportedHash,reported);assert.equal(error.httpStatus,503);return true});
});

test("lost acknowledgment stays query-only even with a new authorization callback",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage),calls:string[]=[];let count=0,authorizations=0;
  const remote=client(async(url,init)=>{calls.push(String(init?.body));assert.equal(init?.method,"POST");assert.equal(url.endsWith("/transactions/broadcast"),true);if(++count===1)throw new Error("lost");return response({error:"nonce already used"},409)});
  await outbox.sendNew(account,remote,noGuard,async()=>signed);
  await assert.rejects(fixtureOutbox(storage).retry(account,signed.hash,remote,noGuard,async()=>{authorizations++}),NativeOutboxBlocked);
  const result=await fixtureOutbox(storage).read(account);
  assert.equal(result?.phase,"unknown");assert.equal(result.attempts,1);assert.equal(authorizations,0);assert.deepEqual(calls,[signed.payload]);
});

test("closing or locking during POST preserves observed ACK despite a cancelled UI lease and never promotes it to mined confirmation",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage),operations=lifecycle(),lease=operations.scope().begin(),started=deferred<void>(),network=deferred<Response>();
  const remote=client(async()=>{started.resolve();return network.promise},true);
  const pending=outbox.sendNew(account,remote,lease.assert,async()=>signed);await started.promise;operations.lock();network.resolve(response({...success(),fixtureDurabilityProof:"verified-test-checkpoint"},201));
  const result=await pending;assert.equal(result.phase,"observed");assert.equal(lease.isCurrent(),false);assert.equal((await fixtureOutbox(storage).read(account))?.phase,"observed");
  await assert.rejects(()=>outbox.sendNew(account,remote,noGuard,async()=>signed),NativeOutboxBlocked);
});

test("confirmed result requires explicit Done before any new signature, including after restart",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage),remote=client(async()=>response({...success(true),fixtureDurabilityProof:"verified-test-checkpoint"}),true);
  await outbox.sendNew(account,remote,noGuard,async()=>signed);
  await outbox.checkStatus(account,signed.hash,remote,noGuard);
  const restarted=fixtureOutbox(storage);
  await assert.rejects(()=>restarted.retry(account,signed.hash,remote,noGuard,async()=>{}),NativeOutboxBlocked);
  await assert.rejects(()=>restarted.acknowledge(account,"0x"+"0".repeat(64),noGuard),NativeOutboxBlocked);
  assert.equal((await restarted.acknowledge(account,signed.hash,noGuard)).phase,"done");
  assert.equal((await restarted.read(account))?.hash,signed.hash,"acknowledgement retains the last original receipt");
  const next=createSignedNativeTransfer({accountSecret:"0".repeat(63)+"1",to,amount:25,nonce:8});
  let signedAgain=false;await restarted.sendNew(account,remote,noGuard,async()=>{signedAgain=true;return next});assert.equal(signedAgain,true);
});

test("identity-extended receipt recovers a saved transfer, survives restart, and Done releases the next preparation without rebroadcast",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage);
  await outbox.sendNew(account,client(async()=>{throw new Error("lost ACK")}),noGuard,async()=>signed);
  const original=await outbox.read(account);let broadcasts=0;
  const r={...receipt(),ynxNativeTransaction:{...receipt().ynxNativeTransaction,from:signed.transaction.from,to:signed.transaction.to,identityProjection:{version:"ynx-native-identity-projection-v1",fromSystemIdentity:false,toSystemIdentity:false,systemAddressDomain:"YNX_NATIVE_IDENTITY_PROJECTION_V1",systemAddressScheme:"last-20-bytes-sha256-nul-domain-exact-native-identity",systemAddressesAreDisplayOnly:true}}};
  const remote=client(async(url,init)=>{
    if(!url.endsWith("/evm")){broadcasts++;throw new Error("unexpected broadcast")}
    const {id,method}=JSON.parse(String(init?.body));
    const values:Record<string,unknown>={eth_chainId:"0x1917",ynx_getDurabilityModel:NATIVE_DURABILITY_MODEL,ynx_getTransactionDurability:r.ynxDurability,eth_getTransactionReceipt:r};
    assert.ok(Object.hasOwn(values,method));return response({jsonrpc:"2.0",id,result:values[method]});
  },false,true);
  const recovered=await fixtureOutbox(storage).checkStatus(account,signed.hash,remote,noGuard);
  assert.equal(recovered.phase,"accepted");assert.equal(recovered.payload,original?.payload);assert.equal(recovered.attempts,1);
  const restarted=fixtureOutbox(storage);assert.equal((await restarted.read(account))?.phase,"accepted");
  assert.equal((await restarted.acknowledge(account,signed.hash,noGuard)).phase,"done");
  let preparations=0;const stop=new Error("stop at next preparation; do not sign or send");
  await assert.rejects(()=>fixtureOutbox(storage).sendNew(account,remote,noGuard,async()=>{preparations++;throw new NativePreparationFailure(stop,null)}),error=>error instanceof NativePreparationFailure&&error.failure===stop);
  assert.equal(preparations,1);assert.equal(broadcasts,0);assert.equal((await restarted.read(account))?.hash,signed.hash);
});

test("persisted accepted/done bits without a presently verified proof never release the account",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage),remote=client(async()=>response({...success(),fixtureDurabilityProof:"verified-test-checkpoint"}),true);
  await outbox.sendNew(account,remote,noGuard,async()=>signed);
  await outbox.checkStatus(account,signed.hash,remote,noGuard);
  const good=storage.values.get(storageKey)!;
  for(const phase of ["accepted","done"]){
    for(const durabilityEvidence of [null,{fixtureDurabilityProof:"wrong"}]){
      storage.values.set(storageKey,JSON.stringify({...JSON.parse(good),phase,durabilityEvidence}));
      assert.equal((await fixtureOutbox(storage).read(account))?.phase,"observed");
      await assert.rejects(()=>outbox.acknowledge(account,signed.hash,noGuard),NativeOutboxBlocked);
      await assert.rejects(()=>outbox.sendNew(account,remote,noGuard,async()=>signed),NativeOutboxBlocked);
    }
  }
  storage.values.set(storageKey,good);
  const productionDefault=new NativeTransferOutbox(storage);
  assert.equal((await productionDefault.read(account))?.phase,"accepted","the production verifier revalidates the saved exact capability and receipt");
  const wrong=JSON.parse(good);wrong.durabilityEvidence.capability.version="unknown-future-version";storage.values.set(storageKey,JSON.stringify(wrong));
  await assert.rejects(()=>productionDefault.acknowledge(account,signed.hash,noGuard),NativeOutboxBlocked);
});

for(const fail of ["prepared write","prepared readback","dispatch write","dispatch readback"] as const)test(`${fail} failure stops network dispatch and does not remove a stored original`,async()=>{
  const storage=new MemoryStorage();if(fail==="prepared write")storage.failWrite=1;if(fail==="dispatch write")storage.failWrite=2;if(fail==="prepared readback")storage.failRead=2;if(fail==="dispatch readback")storage.failRead=3;
  let broadcasts=0;await assert.rejects(()=>fixtureOutbox(storage).sendNew(account,client(async()=>{broadcasts++;return response(success())}),noGuard,async()=>signed),NativeOutboxStorageError);assert.equal(broadcasts,0);
  if(fail==="prepared write"){
    const held=await fixtureOutbox(storage).read(account);assert.equal(held?.hash,signed.hash);assert.equal(held?.localRetention?.durable,false);
    const cold=new MemoryStorage();cold.values=new Map(storage.values);await assert.rejects(fixtureOutbox(cold).read(account),NativeSigningResultUnknown);
  }
  else{const record=await fixtureOutbox(storage).read(account);assert.equal(record?.hash,signed.hash);assert.equal(record?.payload,signed.payload)}
});

test("observed ACK storage failure leaves the durable unknown marker and blocks new signing",async()=>{
  const storage=new MemoryStorage();storage.failWrite=3;const outbox=fixtureOutbox(storage),remote=client(async()=>response({...success(),fixtureDurabilityProof:"verified-test-checkpoint"}),true);
  await assert.rejects(()=>outbox.sendNew(account,remote,noGuard,async()=>signed),NativeOutboxStorageError);
  const held=await fixtureOutbox(storage).read(account);assert.equal(held?.phase,"observed");assert.equal(held?.localRetention?.durable,false);
  const cold=new MemoryStorage();cold.values=new Map(storage.values);assert.equal((await fixtureOutbox(cold).read(account))?.phase,"unknown");
  await assert.rejects(()=>outbox.sendNew(account,remote,noGuard,async()=>signed),NativeOutboxBlocked);
});

test("readback mismatch stops dispatch, and corrupted signed bytes cannot become a retry",async()=>{
  const storage=new MemoryStorage(),originalGet=storage.getItem.bind(storage);storage.getItem=async key=>{const value=await originalGet(key);return storage.reads===2?"unexpected readback":value};
  let calls=0;const outbox=fixtureOutbox(storage),remote=client(async()=>{calls++;return response(success())});
  await assert.rejects(()=>outbox.sendNew(account,remote,noGuard,async()=>signed),NativeOutboxStorageError);assert.equal(calls,0);
  const raw=JSON.parse(storage.values.get(storageKey)!);raw.payload=raw.payload.replace('"amount":25','"amount":26');storage.values.set(storageKey,JSON.stringify(raw));
  const held=await outbox.read(account);assert.equal(held?.payload,signed.payload);assert.equal(held?.localRetention?.durable,false);
  await assert.rejects(()=>outbox.retry(account,signed.hash,remote,noGuard,async()=>{}),NativeOutboxBlocked);
  const cold=new MemoryStorage();cold.values=new Map(storage.values);await assert.rejects(()=>fixtureOutbox(cold).read(account),NativeOutboxStorageError);await assert.rejects(()=>fixtureOutbox(cold).retry(account,signed.hash,remote,noGuard,async()=>{}),NativeOutboxStorageError);assert.equal(calls,0);
});

test("cancel during first-send authorization leaves prepared original untouched and never calls network",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage),remote=client(async()=>{throw new Error("unexpected")});
  let live=true;
  await assert.rejects(outbox.sendNew(account,remote,()=>{if(!live)throw Error("lock")},async()=>{live=false;return signed}),/lock/);
  assert.equal((await outbox.read(account))?.phase,"prepared");
  const before=storage.values.get(storageKey),operations=lifecycle(),lease=operations.scope().begin();let calls=0;
  await assert.rejects(()=>outbox.retry(account,signed.hash,client(async()=>{calls++;return response(success())}),lease.assert,async()=>{operations.lock()}),/cancelled/);
  assert.equal(storage.values.get(storageKey),before);assert.equal(calls,0);
});

test("cancel after a durable save but before dispatch keeps original bytes and never POSTs",async()=>{
  for(const cancelOnRead of [2,3]){
    const storage=new MemoryStorage(),operations=lifecycle(),lease=operations.scope().begin();let calls=0;storage.afterRead=()=>{if(storage.reads+1===cancelOnRead)operations.lock()};
    await assert.rejects(()=>fixtureOutbox(storage).sendNew(account,client(async()=>{calls++;return response(success())}),lease.assert,async()=>signed),/cancelled/);
    assert.equal(calls,0);const result=await fixtureOutbox(storage).read(account);assert.equal(result?.hash,signed.hash);assert.equal(result?.phase,cancelOnRead===2?"prepared":"unknown");
  }
});

test("two controllers sharing storage cannot both sign while one attempt is active",async()=>{
  const storage=new MemoryStorage(),first=fixtureOutbox(storage),second=fixtureOutbox(storage),started=deferred<void>(),gate=deferred<Response>();let signatures=0;
  const remote=client(async()=>{started.resolve();return gate.promise});const one=first.sendNew(account,remote,noGuard,async()=>{signatures++;return signed});await started.promise;
  const two=second.sendNew(account,remote,noGuard,async()=>{signatures++;return signed});gate.resolve(response(success()));await one;await assert.rejects(()=>two,NativeOutboxBlocked);assert.equal(signatures,1);
});

test("a changed RPC origin or stale review hash cannot authorize original replay",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage);await outbox.sendNew(account,client(async()=>{throw new Error("lost")}),noGuard,async()=>signed);let prompts=0;
  await assert.rejects(()=>outbox.retry(account,signed.hash,new NativeChainClient("https://other.example",async()=>response(success())),noGuard,async()=>{prompts++}),/different RPC origin/);
  await assert.rejects(()=>outbox.retry(account,"0x"+"0".repeat(64),client(async()=>response(success())),noGuard,async()=>{prompts++}),NativeOutboxBlocked);assert.equal(prompts,0);
});

test("unsafe whole-YNXT totals and mismatched locally signed identity stop before any POST",async()=>{
  let calls=0;const remote=client(async()=>{calls++;return response(success())});
  const excessive=createSignedNativeTransfer({accountSecret:"0".repeat(63)+"1",to,amount:Number.MAX_SAFE_INTEGER,nonce:7});
  await assert.rejects(()=>remote.broadcast(excessive.payload,excessive.transaction,excessive.hash),/safe whole-YNXT/);
  await assert.rejects(()=>remote.broadcast(signed.payload,signed.transaction,"0x"+"0".repeat(64)),/reviewed identity/);
  const storage=new MemoryStorage();
  await assert.rejects(()=>fixtureOutbox(storage).sendNew(account,remote,noGuard,async()=>excessive),/identity/);
  await assert.rejects(()=>fixtureOutbox(storage).sendNew(to,remote,noGuard,async()=>signed),/identity/);
  assert.equal(calls,0);assert.equal(storage.values.has(storageKey),false);assert.equal(storage.values.has(NATIVE_OUTBOX_PREFIX+to),false);
  await assert.rejects(fixtureOutbox(storage).read(account),NativeSigningResultUnknown);
  await assert.rejects(fixtureOutbox(storage).read(to),NativeSigningResultUnknown);
});

test("body-read timeout remains unknown even if fetch ignores abort",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const remote=client(async()=>({ok:true,status:200,redirected:false,url:"",text:()=>new Promise<string>(()=>{})}) as Response);
  const pending=remote.broadcast(signed.payload,signed.transaction,signed.hash);await Promise.resolve();t.mock.timers.tick(15001);await assert.rejects(()=>pending,NativeBroadcastUnknown);
});

function rpcClient(options:{state?:any;receipt?:any;model?:any;error?:(method:string)=>any;envelope?:(value:any,method:string)=>any;before?:(method:string)=>Promise<void>}={},methods:string[]=[]){
  return client(async(url,init)=>{
    assert.equal(url,"https://rpc.ynxweb4.com/evm");assert.equal(init?.method,"POST");assert.equal(init?.redirect,"error");
    const request=JSON.parse(String(init?.body));methods.push(request.method);await options.before?.(request.method);
    assert.deepEqual(request.params,request.method==="eth_chainId"||request.method==="ynx_getDurabilityModel"?[]:[signed.hash]);
    const values:Record<string,unknown>={eth_chainId:"0x1917",ynx_getDurabilityModel:options.model??NATIVE_DURABILITY_MODEL,ynx_getTransactionDurability:options.state??receipt().ynxDurability,eth_getTransactionReceipt:Object.hasOwn(options,"receipt")?options.receipt:receipt()};
    assert.equal(Object.hasOwn(values,request.method),true,"check must not call nonce, key or broadcast methods");
    const error=options.error?.(request.method),value={jsonrpc:"2.0",id:request.id,...(error?{error}:{result:values[request.method]})};
    return response(options.envelope?options.envelope(value,request.method):value);
  },false,true);
}
async function unknown(storage:MemoryStorage){await fixtureOutbox(storage).sendNew(account,client(async()=>{throw new Error("lost ACK")}),noGuard,async()=>signed)}

test("lost ACK recovers through public receipt checks with no authorization, broadcast, nonce or new signature, including restart and Done",async()=>{
  const storage=new MemoryStorage();await unknown(storage);const methods:string[]=[];
  const result=await fixtureOutbox(storage).checkStatus(account,signed.hash,rpcClient({},methods),noGuard);
  assert.equal(result.phase,"accepted");assert.equal(result.replayed,null);assert.equal(result.attempts,1);assert.equal(result.payload,signed.payload);
  assert.deepEqual(methods,["eth_chainId","ynx_getDurabilityModel","ynx_getTransactionDurability","eth_getTransactionReceipt","eth_chainId","ynx_getDurabilityModel","eth_chainId"]);
  const restarted=fixtureOutbox(storage);assert.equal((await restarted.read(account))?.phase,"accepted");
  await assert.rejects(()=>restarted.sendNew(account,rpcClient(),noGuard,async()=>{throw new Error("must not sign before Done")}),NativeOutboxBlocked);
  assert.equal((await restarted.acknowledge(account,signed.hash,noGuard)).phase,"done");assert.equal((await fixtureOutbox(storage).read(account))?.phase,"done");
});

for(const status of ["pending_durable","uncertain","memory_only","not_found","unsupported"] as const)test(`${status} remains stored across restart and cannot authorize Done or replacement`,async()=>{
  const storage=new MemoryStorage();await unknown(storage);const methods:string[]=[];
  const state={version:NATIVE_DURABILITY_MODEL.version,scope:"local-snapshot",status,transactionHash:signed.hash,...(status==="pending_durable"?{checkpointBlockNumber:"0x0",checkpointBlockHash:blockHash,snapshotIntegrity:"0x"+"b".repeat(64)}:{})};
  const remote=rpcClient({state,...(status==="unsupported"?{error:(method:string)=>method==="ynx_getDurabilityModel"?{code:-32601,message:"Method not found"}:null}:{})},methods);
  const result=await fixtureOutbox(storage).checkStatus(account,signed.hash,remote,noGuard);
  assert.equal(result.phase,status);assert.equal(result.payload,signed.payload);assert.equal(result.durabilityEvidence,null);assert.equal(methods.includes("eth_getTransactionReceipt"),false);
  const restarted=fixtureOutbox(storage);assert.equal((await restarted.read(account))?.phase,status);
  await assert.rejects(()=>restarted.acknowledge(account,signed.hash,noGuard),NativeOutboxBlocked);
  await assert.rejects(()=>restarted.sendNew(account,remote,noGuard,async()=>{throw new Error("must not sign")}),NativeOutboxBlocked);
});

test("query accepts a later snapshot checkpoint only when it still covers the identical mined inclusion",async()=>{
  const later=receipt();later.ynxDurability.checkpointBlockNumber="0x3";later.ynxDurability.checkpointBlockHash="0x"+"c".repeat(64);later.ynxDurability.snapshotIntegrity="0x"+"d".repeat(64);
  assert.equal((await rpcClient({receipt:later}).checkTransferDurability(signed.transaction,signed.hash)).status,"durable");
  const wrong=receipt();wrong.blockNumber="0x3";wrong.ynxDurability.blockNumber="0x3";wrong.ynxDurability.checkpointBlockNumber="0x3";
  await assert.rejects(()=>rpcClient({receipt:wrong}).checkTransferDurability(signed.transaction,signed.hash),/could not be verified/);
});

test("null and request-bound durability RPC errors remain nonterminal even after a prior durable state read",async()=>{
  assert.equal((await rpcClient({receipt:null}).checkTransferDurability(signed.transaction,signed.hash)).status,"uncertain");
  for(const [code,status,wire] of [[-32002,"uncertain","transaction_durability_uncertain"],[-32004,"memory_only","transaction_durability_unavailable"]] as const){
    const data={status:wire,transactionHash:signed.hash,durabilityVersion:NATIVE_DURABILITY_MODEL.version,ynxDurability:{version:NATIVE_DURABILITY_MODEL.version,scope:"local-snapshot",status,transactionHash:signed.hash}};
    const error=(method:string)=>method==="eth_getTransactionReceipt"?{code,message:"Checkpoint unavailable",data}:null;
    assert.equal((await rpcClient({error}).checkTransferDurability(signed.transaction,signed.hash)).status,status);
    for(const patch of [{transactionHash:"0x"+"0".repeat(64)},{durabilityVersion:"future"},{ynxDurability:{...data.ynxDurability,status:"not_found"}}])await assert.rejects(()=>rpcClient({error:method=>method==="eth_getTransactionReceipt"?{code,message:"Unavailable",data:{...data,...patch}}:null}).checkTransferDurability(signed.transaction,signed.hash));
  }
});

test("malformed capability, RPC envelopes, receipt and wrong-chain replies preserve the prior unknown bytes",async()=>{
  const cases=[
    {model:{...NATIVE_DURABILITY_MODEL,version:"future"}},
    {envelope:(value:any)=>({...value,id:"unmatched"})},
    {envelope:(value:any)=>({...value,error:{code:-1,message:"conflicting"}})},
    {envelope:(value:any,method:string)=>method==="eth_chainId"?{...value,result:"0x1"}:value},
    {receipt:{...receipt(),ynxNativeTransaction:{type:"transfer",amountYNXT:"25",feeYNXT:"0",nonce:"0x7"}}},
    {receipt:{...receipt(),ynxDurability:null}},
  ];
  for(const options of cases){const storage=new MemoryStorage();await unknown(storage);const original=storage.values.get(storageKey);
    await assert.rejects(()=>fixtureOutbox(storage).checkStatus(account,signed.hash,rpcClient(options),noGuard));assert.equal(storage.values.get(storageKey),original);
    await assert.rejects(()=>fixtureOutbox(storage).acknowledge(account,signed.hash,noGuard),NativeOutboxBlocked);
  }
});

test("a chain or model change during receipt I/O keeps original bytes and never saves accepted proof",async()=>{
  for(const change of ["chain","model"]){
    const storage=new MemoryStorage();await unknown(storage);const before=storage.values.get(storageKey);let receiptRead=false;
    const remote=rpcClient({envelope:(value,method)=>{
      if(method==="eth_getTransactionReceipt")receiptRead=true;
      if(receiptRead&&change==="chain"&&method==="eth_chainId")return {...value,result:"0x1"};
      if(receiptRead&&change==="model"&&method==="ynx_getDurabilityModel")return {...value,result:{...NATIVE_DURABILITY_MODEL,version:"future"}};
      return value;
    }});
    await assert.rejects(()=>fixtureOutbox(storage).checkStatus(account,signed.hash,remote,noGuard),/could not be verified/);
    assert.equal(receiptRead,true);assert.equal(storage.values.get(storageKey),before);
    await assert.rejects(()=>fixtureOutbox(storage).acknowledge(account,signed.hash,noGuard),NativeOutboxBlocked);
  }
});

test("a chain change while the final model response awaits cannot save accepted proof or permit Done",async()=>{
  const storage=new MemoryStorage();await unknown(storage);const before=storage.values.get(storageKey);
  const started=deferred<void>(),gate=deferred<void>();let models=0,chain="0x1917";
  const remote=rpcClient({before:async method=>{if(method==="ynx_getDurabilityModel"&&++models===2){started.resolve();await gate.promise}},envelope:(value,method)=>method==="eth_chainId"?{...value,result:chain}:value});
  const pending=fixtureOutbox(storage).checkStatus(account,signed.hash,remote,noGuard);await started.promise;chain="0x1";gate.resolve();
  await assert.rejects(()=>pending,/could not be verified/);assert.equal(storage.values.get(storageKey),before);
  await assert.rejects(()=>fixtureOutbox(storage).acknowledge(account,signed.hash,noGuard),NativeOutboxBlocked);
});

test("a query begun before lock saves the exact public proof after lock; a queued replacement still cannot sign",async()=>{
  const storage=new MemoryStorage();await unknown(storage);const operations=lifecycle(),lease=operations.scope().begin(),started=deferred<void>(),gate=deferred<void>();
  const remote=rpcClient({before:async method=>{if(method==="eth_getTransactionReceipt"){started.resolve();await gate.promise}}});
  const pending=fixtureOutbox(storage).checkStatus(account,signed.hash,remote,lease.assert);await started.promise;operations.lock();
  const replacement=fixtureOutbox(storage).sendNew(account,remote,noGuard,async()=>{throw new Error("must not sign")});gate.resolve();
  assert.equal((await pending).phase,"accepted");assert.equal(lease.isCurrent(),false);await assert.rejects(()=>replacement,NativeOutboxBlocked);
  assert.equal((await fixtureOutbox(storage).read(account))?.phase,"accepted");
});

test("cancellation before status dispatch and stale account/hash/origin reviews issue no RPC",async()=>{
  const storage=new MemoryStorage();await unknown(storage);const before=storage.values.get(storageKey),methods:string[]=[],remote=rpcClient({},methods);
  const operations=lifecycle(),lease=operations.scope().begin();operations.lock();
  await assert.rejects(()=>fixtureOutbox(storage).checkStatus(account,signed.hash,remote,lease.assert),/cancelled/);
  await assert.rejects(()=>fixtureOutbox(storage).checkStatus(to,signed.hash,remote,noGuard),NativeOutboxBlocked);
  await assert.rejects(()=>fixtureOutbox(storage).checkStatus(account,"0x"+"0".repeat(64),remote,noGuard),NativeOutboxBlocked);
  await assert.rejects(()=>fixtureOutbox(storage).checkStatus(account,signed.hash,new NativeChainClient("https://other.example"),noGuard),/different RPC origin/);
  assert.deepEqual(methods,[]);assert.equal(storage.values.get(storageKey),before);
});

test("proof write/readback and Done failures never lose original bytes or permit unacknowledged replacement",async()=>{
  for(const failure of ["write","readback"]){
    const storage=new MemoryStorage();await unknown(storage);
    if(failure==="write")storage.failWrite=storage.writes+1;else storage.failRead=storage.reads+2;
    await assert.rejects(()=>fixtureOutbox(storage).checkStatus(account,signed.hash,rpcClient(),noGuard),NativeOutboxStorageError);
    const loaded=await fixtureOutbox(storage).read(account);assert.equal(loaded?.payload,signed.payload);assert.equal(loaded?.phase,"accepted");assert.equal(loaded?.localRetention?.durable,false);
    const cold=new MemoryStorage();cold.values=new Map(storage.values);assert.equal((await fixtureOutbox(cold).read(account))?.phase,failure==="write"?"unknown":"accepted");
    await assert.rejects(()=>fixtureOutbox(storage).sendNew(account,rpcClient(),noGuard,async()=>signed),NativeOutboxBlocked);
  }
  const storage=new MemoryStorage();await unknown(storage);await fixtureOutbox(storage).checkStatus(account,signed.hash,rpcClient(),noGuard);
  storage.failWrite=storage.writes+1;await assert.rejects(()=>fixtureOutbox(storage).acknowledge(account,signed.hash,noGuard),NativeOutboxStorageError);
  assert.equal((await fixtureOutbox(storage).read(account))?.phase,"accepted");
});

test("tampered saved mined evidence cannot release an unknown-ACK transfer through reload or Done",async()=>{
  const storage=new MemoryStorage();await unknown(storage);await fixtureOutbox(storage).checkStatus(account,signed.hash,rpcClient(),noGuard);const good=storage.values.get(storageKey)!;
  for(const mutate of [(e:any)=>{e.origin="https://other.example"},(e:any)=>{e.capability.consensusFinality=true},(e:any)=>{e.receipt.from=e.receipt.to},(e:any)=>{e.receipt.ynxNativeTransaction.nonce="0x6"},(e:any)=>{e.receipt.ynxDurability.snapshotIntegrity="bad"},(e:any)=>{delete e.receipt.ynxNativeTransaction}]){
    const entry=JSON.parse(good);entry.phase="done";mutate(entry.durabilityEvidence);storage.values.set(storageKey,JSON.stringify(entry));
    assert.equal((await fixtureOutbox(storage).read(account))?.phase,"uncertain");
    await assert.rejects(()=>fixtureOutbox(storage).acknowledge(account,signed.hash,noGuard),NativeOutboxBlocked);
    await assert.rejects(()=>fixtureOutbox(storage).sendNew(account,rpcClient(),noGuard,async()=>signed),NativeOutboxBlocked);
  }
});

for(const failure of ["missing model","unknown model","wrong chain","chain changes during model read"] as const)test(`new send with ${failure} never enters key preparation, signing or POST`,async()=>{
  const storage=new MemoryStorage();let prepares=0,posts=0,modelRead=false;
  const remote=new NativeChainClient("https://rpc.ynxweb4.com",async(url,init)=>{
    if(url.endsWith("/transactions/broadcast")){posts++;return response(success())}
    const {id,method}=JSON.parse(String(init?.body));assert.equal(url,"https://rpc.ynxweb4.com/evm");
    if(method==="ynx_getDurabilityModel"){
      modelRead=true;
      return response({jsonrpc:"2.0",id,...(failure==="missing model"?{error:{code:-32601,message:"Method not found"}}:{result:failure==="unknown model"?{...NATIVE_DURABILITY_MODEL,version:"future"}:NATIVE_DURABILITY_MODEL})});
    }
    assert.equal(method,"eth_chainId");return response({jsonrpc:"2.0",id,result:failure==="wrong chain"||failure==="chain changes during model read"&&modelRead?"0x1":"0x1917"});
  });
  await assert.rejects(()=>fixtureOutbox(storage).sendNew(account,remote,noGuard,async()=>{prepares++;return createSignedNativeTransfer({accountSecret:"0".repeat(63)+"1",to,amount:25,nonce:7})}));
  assert.equal(prepares,0,"the callback that would authorize, read a secret and sign is never entered");assert.equal(posts,0);assert.equal(storage.values.size,0);
});

for(const failure of ["missing model","unknown model","wrong chain"] as const)test(`${failure} after signing preserves read-back original bytes and blocks dispatch`,async()=>{
  const storage=new MemoryStorage();let prepares=0,posts=0,afterSign=false;
  const remote=new NativeChainClient("https://rpc.ynxweb4.com",async(url,init)=>{
    if(url.endsWith("/transactions/broadcast")){posts++;return response(success())}
    const {id,method}=JSON.parse(String(init?.body));
    if(afterSign){const saved=JSON.parse(storage.values.get(storageKey)!);assert.equal(saved.phase,"unknown");assert.equal(saved.payload,signed.payload);assert.equal(storage.events.at(-1),"read","exact final dispatch marker readback must precede post-sign capability I/O")}
    if(method==="eth_chainId")return response({jsonrpc:"2.0",id,result:afterSign&&failure==="wrong chain"?"0x1":"0x1917"});
    assert.equal(method,"ynx_getDurabilityModel");
    return response({jsonrpc:"2.0",id,...(afterSign&&failure==="missing model"?{error:{code:-32601,message:"Method not found"}}:{result:afterSign&&failure==="unknown model"?{...NATIVE_DURABILITY_MODEL,version:"future"}:NATIVE_DURABILITY_MODEL})});
  });
  await assert.rejects(()=>fixtureOutbox(storage).sendNew(account,remote,noGuard,async()=>{prepares++;const prepared=createSignedNativeTransfer({accountSecret:"0".repeat(63)+"1",to,amount:25,nonce:7});afterSign=true;return prepared}));
  assert.equal(prepares,1);assert.equal(posts,0);const restored=await fixtureOutbox(storage).read(account);
  assert.equal(restored?.phase,"unknown");assert.equal(restored?.attempts,1);assert.equal(restored?.payload,signed.payload);assert.equal(restored?.hash,signed.hash);
  await assert.rejects(()=>fixtureOutbox(storage).sendNew(account,remote,noGuard,async()=>{prepares++;return signed}),NativeOutboxBlocked);assert.equal(prepares,1);
});

test("missing new-send capability keeps queries available and forbids replay",async()=>{
  const storage=new MemoryStorage();await unknown(storage);const original=storage.values.get(storageKey);let posts=0,prompts=0,modelReads=0;
  const remote=new NativeChainClient("https://rpc.ynxweb4.com",async(url,init)=>{
    if(url.endsWith("/transactions/broadcast")){posts++;assert.equal(init?.body,signed.payload);return response(success(true))}
    const {id,method}=JSON.parse(String(init?.body));if(method==="eth_chainId")return response({jsonrpc:"2.0",id,result:"0x1917"});
    assert.equal(method,"ynx_getDurabilityModel");modelReads++;return response({jsonrpc:"2.0",id,error:{code:-32601,message:"Method not found"}});
  });
  const outbox=fixtureOutbox(storage);await assert.rejects(()=>outbox.sendNew(account,remote,noGuard,async()=>{throw new Error("must never sign replacement")}),NativeOutboxBlocked);assert.equal(storage.values.get(storageKey),original);
  const checked=await outbox.checkStatus(account,signed.hash,remote,noGuard);assert.equal(checked.phase,"unsupported");assert.equal(checked.payload,signed.payload);
  await assert.rejects(fixtureOutbox(storage).retry(account,signed.hash,remote,noGuard,async()=>{prompts++}),NativeOutboxBlocked);
  assert.equal((await outbox.read(account))?.payload,signed.payload);assert.equal(posts,0);assert.equal(prompts,0);assert.equal(modelReads,1);
});

test("capability change during final dispatch-marker storage readback stops the new-send POST",async()=>{
  const storage=new MemoryStorage();let downgraded=false,posts=0,signatures=0;
  storage.afterRead=key=>{const raw=storage.values.get(key);if(raw&&JSON.parse(raw).phase==="unknown")downgraded=true};
  const remote=new NativeChainClient("https://rpc.ynxweb4.com",async(url,init)=>{
    if(url.endsWith("/transactions/broadcast")){posts++;return response(success())}
    const {id,method}=JSON.parse(String(init?.body));return response({jsonrpc:"2.0",id,result:method==="eth_chainId"?"0x1917":downgraded?{...NATIVE_DURABILITY_MODEL,version:"future"}:NATIVE_DURABILITY_MODEL});
  });
  await assert.rejects(()=>fixtureOutbox(storage).sendNew(account,remote,noGuard,async()=>{signatures++;return createSignedNativeTransfer({accountSecret:"0".repeat(63)+"1",to,amount:25,nonce:7})}));
  assert.equal(downgraded,true);assert.equal(signatures,1);assert.equal(posts,0);
  const original=await fixtureOutbox(storage).read(account);assert.equal(original?.phase,"unknown");assert.equal(original?.payload,signed.payload);assert.equal(original?.hash,signed.hash);
});

for (const phase of ["unknown","uncertain","memory_only","pending_durable","not_found","unsupported","observed"]) {
  test(`cold ${phase} never prompts or dispatches a replacement`,async()=>{
    const first=new MemoryStorage();await unknown(first);
    const storage=new MemoryStorage();storage.values=new Map(first.values);
    const retained=JSON.parse(storage.values.get(storageKey)!);
    storage.values.set(storageKey,JSON.stringify({...retained,phase,replayed:phase==="observed"?false:null}));
    const before=new Map(storage.values);let prompts=0,posts=0;
    const remote=client(async()=>{posts++;return response(success())});
    await assert.rejects(fixtureOutbox(storage).retry(account,signed.hash,remote,noGuard,async()=>{prompts++}),NativeOutboxBlocked);
    assert.deepEqual(storage.values,before);assert.equal(prompts,0);assert.equal(posts,0);
  });
}
test("Pay original read refuses a different hash instead of returning the active slot",async()=>{
  const storage=new MemoryStorage();await unknown(storage);
  const outbox=fixtureOutbox(storage),before=new Map(storage.values);
  await assert.rejects(outbox.readOriginal(account,"0x"+"a".repeat(64)),NativeOutboxBlocked);
  assert.equal((await outbox.readOriginal(account,signed.hash))?.payload,signed.payload);
  assert.deepEqual(storage.values,before);
});

test("offline browsing never upgrades a previous Done or touches UNKNOWN, and still reads earlier history",async()=>{
  const storage=new MemoryStorage(),outbox=fixtureOutbox(storage);
  storage.values.set(storageKey,JSON.stringify(retainedFixture(signed,"done")));
  const before=new Map(storage.values);
  assert.deepEqual((await outbox.history(account,noGuard,null,10,"read-only")).records,[]);
  assert.equal((await outbox.read(account))?.hash,signed.hash);
  assert.deepEqual(storage.values,before);
  await outbox.history(account,noGuard);
  storage.values.set(storageKey,JSON.stringify(retainedFixture(signed,"observed")));
  const after=new Map(storage.values);
  assert.equal((await outbox.history(account,noGuard,null,10,"read-only")).records[0]?.hash,signed.hash);
  assert.equal((await outbox.read(account))?.phase,"observed");
  assert.deepEqual(storage.values,after);
});
