import test from 'node:test';
import assert from 'node:assert/strict';
import {createSignedNativeTransfer,ynxAddressFromEVM} from '@ynx-chain/wallet-auth';
import {NativeTransferOutbox,NATIVE_OUTBOX_PREFIX} from '../chain/nativeTransferOutbox';
import {readSavedNativeTransferDetails,savedNativeTransferCopy,savedNativeTransferPhase} from './savedNativeTransferDetails';

// Published deterministic software test material only, never a DEVICE holder.
const account=ynxAddressFromEVM('0x7e5f4552091a69125d5dfcb7b8c2659029395bdf'),other=ynxAddressFromEVM('0x'+'22'.repeat(20)),to=ynxAddressFromEVM('0x'+'ff'.repeat(20));
const signed=createSignedNativeTransfer({accountSecret:'0'.repeat(63)+'1',to,amount:25,nonce:7});
const original={version:1,account,origin:'https://rpc.ynxweb4.com',...signed,phase:'unknown',attempts:1,createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-01-02T00:00:00.000Z',replayed:null,durabilityEvidence:null};
function fixture(){
  const values=new Map([[NATIVE_OUTBOX_PREFIX+account,JSON.stringify(original)]]);let writes=0;
  const storage={getItem:async(key:string)=>values.get(key)??null,setItem:async()=>{writes++;throw Error('read must not write')},deleteItem:async()=>{writes++;throw Error('read must not delete')}};
  return{values,storage,get writes(){return writes},reference:{account,hash:signed.hash,origin:original.origin}};
}
test('cold real outbox restores the exact original into a public read-only projection with zero mutations',async()=>{
  const f=fixture(),before=[...f.values];
  const reopened=new NativeTransferOutbox(f.storage),details=await readSavedNativeTransferDetails(reopened,f.reference,()=>{});
  assert.deepEqual(details,{account,hash:signed.hash,origin:original.origin,to,amount:'25',fee:'1',nonce:'7',localPhase:'unknown',createdAt:original.createdAt,updatedAt:original.updatedAt,retention:'local-record'});
  assert.ok(Object.isFrozen(details));assert.deepEqual([...f.values],before);assert.equal(f.writes,0);
  for(const forbidden of ['payload','transaction','signature','durabilityEvidence','attempts','replayed','localRetention'])assert.equal(Object.hasOwn(details,forbidden),false);
  assert.equal((await reopened.read(account))?.phase,'unknown');
});
test('exact account/hash/origin, malformed storage and missing original all fail without changing the old row',async()=>{
  for(const fault of ['account','hash','origin','corrupt','missing']){
    const f=fixture(),reference={...f.reference};
    if(fault==='account')reference.account=other;else if(fault==='hash')reference.hash='0x'+'a'.repeat(64);else if(fault==='origin')reference.origin='https://other.invalid';
    else if(fault==='corrupt')f.values.set(NATIVE_OUTBOX_PREFIX+account,'damaged');else f.values.clear();
    const before=[...f.values];await assert.rejects(readSavedNativeTransferDetails(new NativeTransferOutbox(f.storage),reference,()=>{}));
    assert.deepEqual([...f.values],before);assert.equal(f.writes,0);
  }
});
test('same owner serial queue prevents bypassing an in-progress storage read; retired result never publishes',async()=>{
  const f=fixture(),get=f.storage.getItem;let release!:()=>void,entered!:()=>void,current=true,first=true;
  const started=new Promise<void>(resolve=>{entered=resolve});
  f.storage.getItem=async key=>{if(first){first=false;entered();await new Promise<void>(resolve=>{release=resolve})}return get(key)};
  const owner=new NativeTransferOutbox(f.storage),held=owner.read(account);await started;
  const guard=()=>{if(!current)throw Error('retired original view')};
  const pending=readSavedNativeTransferDetails(owner,f.reference,guard);current=false;release();await held;await assert.rejects(pending,/retired/);
  assert.equal(f.writes,0);assert.equal((await owner.read(account))?.hash,signed.hash);
});
test('process retention stays explicitly unverified and phase/copy never authorizes chain success or resending',async()=>{
  const f=fixture(),owner=new NativeTransferOutbox(f.storage),record=(await owner.read(account))!;
  const details=await readSavedNativeTransferDetails({readOriginal:async()=>({...record,localRetention:{scope:'operation-memory',durable:false,originalCause:null,storageCause:null}})},f.reference,()=>{});
  assert.equal(details.retention,'process-only');
  for(const locale of ['en','zh-Hans']){assert.ok(savedNativeTransferCopy(locale,'note'));assert.ok(savedNativeTransferPhase(locale,'unknown'));assert.ok(savedNativeTransferCopy(locale,'failed'))}
  assert.match(savedNativeTransferCopy('en','note'),/not a chain result/);assert.match(savedNativeTransferCopy('en','process'),/Persistence unverified/);
});
