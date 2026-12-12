import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {FileTransactionIntentStore,originalRetention,originalStorageCause,publicOriginalCause} from '../src/transaction-intent-store.mjs';
import {TransactionSubmissions} from '../src/transaction-submissions.mjs';
import {projectPendingTransactions} from '../src/transaction-resolution-display.mjs';
const account='0x'+'1'.repeat(40);
test('storage cause extraction retains data presence without invoking accessors or proxies',()=>{
 let calls=0;const accessor=Object.defineProperty({},'cause',{get(){calls++;throw Error('PUBLIC getter must not run');}}),proxy=new Proxy({}, {getOwnPropertyDescriptor(){calls++;throw Error('PUBLIC trap must not run');}});
 for(const raw of [null,undefined,false,0,''])assert.equal(originalStorageCause({cause:raw}),raw);
 assert.equal(originalStorageCause(accessor),accessor);assert.equal(originalStorageCause(proxy),proxy);assert.equal(calls,0);
});
for(const first of [false,null,undefined,0,''])test(`original journal retains first ${String(first)} failure separately from cleanup/storage`,async t=>{
 const directory=await mkdtemp(path.join(tmpdir(),'ynx-original-causes-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const store=new FileTransactionIntentStore({filePath:path.join(directory,'journal.json')});await store.reserveOriginal(account,'native');
 store.originalFailed(account,first);store.originalFailed(account,Error('LATER_OPERATION'));
 store.originalFailed(account,first,{storage:true});store.originalFailed(account,Error('LATER_STORAGE'),{storage:true});
 const original=store.localOriginal(account);assert.equal(original.originalCause,first);assert.equal(original.storageCause,first);
 assert.equal(original.originalCausePresent,true);assert.equal(original.storageCausePresent,true);
 const visible=originalRetention(original);assert.equal(visible.originalCausePresent,true);assert.equal(visible.storageCausePresent,true);assert.equal(visible.durable,false);
 assert.equal((await store.unresolvedPreparation(account)).kind,'native');await assert.rejects(store.assertNoPreparation(account));
});
test('storage wrapper is not promoted to an operation failure and cause getters are never invoked',async t=>{
 const directory=await mkdtemp(path.join(tmpdir(),'ynx-original-causes-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const store=new FileTransactionIntentStore({filePath:path.join(directory,'journal.json')});await store.reserveOriginal(account,'native');
 assert.equal(originalRetention(store.localOriginal(account)).originalCausePresent,false);
 store.originalFailed(account,null,{storage:true});store.originalFailed(account,{cause:null});
 assert.equal(store.localOriginal(account).originalCausePresent,false);assert.equal(store.localOriginal(account).storageCausePresent,true);
 let reads=0;const operation=Object.defineProperty(Error('operation'), 'cause',{get(){reads++;throw Error('do not invoke');}});
 store.originalFailed(account,operation);assert.equal(reads,0);assert.equal(store.localOriginal(account).originalCause,operation);
 store.originalFailed(account,Error('later'));assert.equal(store.localOriginal(account).originalCause,operation);
});
test('PUBLIC held original stays visible without invoking hostile error accessors or coercions',async t=>{
 for(const kind of ['getter','coercion','proxy']){
  const directory=await mkdtemp(path.join(tmpdir(),'ynx-original-cause-display-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const filePath=path.join(directory,'journal.json'),store=new FileTransactionIntentStore({filePath});await store.reserveOriginal(account,'native');
  const hash='0x'+'2'.repeat(64),to='0x'+'3'.repeat(40);store.captureOriginal(account,{hash,raw:'PUBLIC original',transaction:{from:account,to,value:'0xde0b6b3a7640000'},capabilities:{}},'native');
  let reads=0,cause;
  if(kind==='getter'){cause={};for(const key of ['name','code','message'])Object.defineProperty(cause,key,{get(){reads++;throw Error('PUBLIC accessor must not execute');}});}
  else if(kind==='coercion')cause={name:{toString(){reads++;throw Error('PUBLIC coercion must not execute');}},message:{toString(){reads++;throw Error('PUBLIC coercion must not execute');}}};
  else cause=new Proxy({},{get(){reads++;throw Error('PUBLIC proxy must not execute');},getOwnPropertyDescriptor(){reads++;throw Error('PUBLIC proxy must not execute');}});
  store.originalFailed(account,cause,{storage:true});const held=store.localOriginal(account);assert.equal(held.storageCause,cause);
  const rows=await new TransactionSubmissions({intentStore:store}).list(account),view=projectPendingTransactions({ok:true,value:rows},account);
  assert.equal(reads,0);assert.equal(view.length,1);assert.equal(view[0].hash,hash);assert.equal(view[0].status,'signed_unpersisted');assert.equal(view[0].canRetryExact,false);assert.equal(view[0].localRetention.storageCausePresent,true);assert.equal('raw' in view[0],false);assert.equal(held.storageCause,cause);await assert.rejects(store.assertNoPreparation(account));
 }
});
test('normal Error details remain bounded public data while raw error stays separate',()=>{
 const error=Object.assign(new TypeError('PUBLIC failure'),{code:'PUBLIC_CODE'});
 assert.deepEqual(publicOriginalCause(error),{name:'TypeError',code:'PUBLIC_CODE',message:'PUBLIC failure'});
 assert.equal(publicOriginalCause(Error('x'.repeat(3000))).message.length,2048);
});
