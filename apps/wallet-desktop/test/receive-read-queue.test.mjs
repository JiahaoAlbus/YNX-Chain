import test from 'node:test';import assert from 'node:assert/strict';import {createReceiveReadQueue} from '../src/receive-read-queue.mjs';
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const tick=()=>new Promise(r=>setImmediate(r));
test('only latest same-account waiter starts a fresh physical read after the original settles',async()=>{
 const calls=[],read=createReceiveReadQueue(),d=deferred();let current=1;const request=account=>{calls.push(account);return calls.length===1?d.promise:Promise.resolve('fresh');};
 const first=read(request,'A',{live:()=>current===1});current=2;const second=read(request,'A',{live:()=>current===2});const rejected=assert.rejects(second,e=>e.code==='RECEIVE_READ_SUPERSEDED');current=3;const third=read(request,'A',{live:()=>current===3});await rejected;assert.deepEqual(calls,['A']);d.resolve('old');assert.equal(await first,'old');assert.equal(await third,'fresh');assert.deepEqual(calls,['A','A']);
});
test('waiter timeout never starts a later read after the old physical operation settles',async()=>{
 const timers=[],old=deferred(),calls=[],read=createReceiveReadQueue({schedule:fn=>{const t={fn,active:true};timers.push(t);return t;},cancel:t=>t.active=false}),request=account=>{calls.push(account);return old.promise;};
 const first=read(request,'A',{live:()=>true}),second=read(request,'A',{live:()=>true}),rejected=assert.rejects(second,e=>e.code==='RECEIVE_READ_TIMEOUT');timers[1].fn();await rejected;old.resolve('old');await first;await tick();assert.deepEqual(calls,['A']);
});
test('changed security generation while waiting cannot start a fresh read',async()=>{
 const old=deferred(),calls=[],read=createReceiveReadQueue();let revision=1;const request=account=>{calls.push(account);return old.promise;};const first=read(request,'A',{live:()=>true}),second=read(request,'A',{live:()=>revision===1}),rejected=assert.rejects(second,e=>e.code==='RECEIVE_READ_SUPERSEDED');revision=2;old.resolve('old');await first;await rejected;assert.deepEqual(calls,['A']);
});
test('different accounts have separate physical slots and a third is bounded',async()=>{
 const a=deferred(),b=deferred(),calls=[],read=createReceiveReadQueue(),request=account=>{calls.push(account);return account==='A'?a.promise:b.promise;};const one=read(request,'A',{live:()=>true}),two=read(request,'B',{live:()=>true});await assert.rejects(read(request,'C',{live:()=>true}),e=>e.code==='RECEIVE_READ_BUSY');assert.deepEqual(calls,['A','B']);a.reject(false);await assert.rejects(one,e=>e===false);b.resolve('B');assert.equal(await two,'B');
});
test('synchronous reentry waits on the original physical owner before starting fresh',async()=>{
 const old=deferred(),calls=[],read=createReceiveReadQueue();let nested;const request=account=>{calls.push(account);if(calls.length===1){nested=read(request,account,{live:()=>true});return old.promise;}return Promise.resolve('fresh');};const first=read(request,'A',{live:()=>true});assert.deepEqual(calls,['A']);old.resolve('old');assert.equal(await first,'old');assert.equal(await nested,'fresh');assert.deepEqual(calls,['A','A']);
});
test('independent QR and copy waiters keep their own place and never overlap same-account reads',async()=>{
 const old=deferred(),next=deferred(),calls=[],queue=createReceiveReadQueue(),a={},b={},c={};const request=account=>{calls.push(account);return calls.length===1?old.promise:calls.length===2?next.promise:Promise.resolve('third fresh');};
 const first=queue(request,'A',{owner:a,live:()=>true}),second=queue(request,'A',{owner:b,live:()=>true}),third=queue(request,'A',{owner:c,live:()=>true});assert.deepEqual(calls,['A']);old.resolve('old');assert.equal(await first,'old');await tick();assert.deepEqual(calls,['A','A']);next.resolve('second fresh');assert.equal(await second,'second fresh');assert.equal(await third,'third fresh');assert.deepEqual(calls,['A','A','A']);
});
test('replacing one component waiter does not supersede another component',async()=>{
 const old=deferred(),calls=[],queue=createReceiveReadQueue(),qr={},share={};let revision=1;const request=account=>{calls.push(account);return calls.length===1?old.promise:Promise.resolve('fresh '+calls.length);};const first=queue(request,'A',{owner:qr,live:()=>true}),obsolete=queue(request,'A',{owner:qr,live:()=>revision===1}),rejected=assert.rejects(obsolete,e=>e.code==='RECEIVE_READ_SUPERSEDED'),copy=queue(request,'A',{owner:share,live:()=>true});revision=2;const latest=queue(request,'A',{owner:qr,live:()=>revision===2});await rejected;old.resolve('old');assert.equal(await first,'old');assert.match(await copy,/fresh/);assert.match(await latest,/fresh/);assert.equal(calls.length,3);
});
test('one component deadline spans successive same-account physical owners',async()=>{
 const old=deferred(),next=deferred(),calls=[],timers=[],queue=createReceiveReadQueue({schedule:fn=>{const t={fn,active:true};timers.push(t);return t;},cancel:t=>t.active=false}),request=account=>{calls.push(account);return calls.length===1?old.promise:next.promise;};const first=queue(request,'A',{owner:{},live:()=>true}),second=queue(request,'A',{owner:{},live:()=>true}),third=queue(request,'A',{owner:{},live:()=>true}),thirdError=assert.rejects(third,e=>e.code==='RECEIVE_READ_TIMEOUT');old.resolve('old');await first;await tick();assert.deepEqual(calls,['A','A']);timers[2].fn();await thirdError;next.resolve('fresh');assert.equal(await second,'fresh');await tick();assert.deepEqual(calls,['A','A']);
});
