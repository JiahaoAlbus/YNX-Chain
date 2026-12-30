import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {setImmediate as tick,setTimeout as sleep} from 'node:timers/promises';

const {createReservationInspector}=await import(pathToFileURL(process.env.E11_DEVELOPMENT_BUILD+'/operator.mjs'));
const id='PUBLIC-operation';
const selection=Object.freeze({requestId:id,requestIdSHA256:createHash('sha256').update(id).digest('hex'),reviewSHA256:'1'.repeat(64)});
const invoke=(read,signal=new AbortController().signal)=>read({},selection,{signal});
async function cancelled(p,controller){
 const reason=Error('original caller left');
 controller.abort(reason);
 const timer=new AbortController();
 try{
  await assert.rejects(Promise.race([p,sleep(350,null,{signal:timer.signal}).then(()=>{throw Error('read still pending')})]),e=>e===reason);
 }finally{timer.abort()}
}

test('late acquisition drains once after caller cancellation and bars duplicate reads until release',async()=>{
 const late=Promise.withResolvers(),release=Promise.withResolvers();
 const c=new AbortController();
 let calls=0,closed=0;
 const read=createReservationInspector(()=>{calls++;return late.promise});
 const first=invoke(read,c.signal);
 try{
  await cancelled(first,c);
  await assert.rejects(invoke(read));
  assert.equal(calls,1);
  late.resolve({release(){closed++;return release.promise}});
  await tick();
  await assert.rejects(invoke(read));
  assert.equal(calls,1);
  assert.equal(closed,1);
 } finally {release.resolve();late.resolve(null)}
 await tick();
 await assert.rejects(invoke(read));
 assert.equal(calls,2);
 assert.equal(closed,1);
});

test('concurrent reads with different review digests cannot enter the same held request',async()=>{
 const open=Promise.withResolvers();
 let calls=0;
 const read=createReservationInspector(async()=>{calls++;return open.promise});
 const first=invoke(read);
 const second=read({}, {...selection,reviewSHA256:'2'.repeat(64)}, {signal:new AbortController().signal});
 open.resolve(null);
 const results=await Promise.allSettled([first,second]);
 assert.ok(results.every(x=>x.status==='rejected'));
 assert.equal(calls,1);
});

test('failed release retains the first failure and fences the original request',async()=>{
 const first=Error('public original'),cleanup=Error('public release');
 let calls=0;
 const read=createReservationInspector(async()=>{
  calls++;
  return {get socket(){throw first},release(){throw cleanup}};
 });
 const combined=e=>e instanceof AggregateError&&e.errors[0]===first&&e.errors[1]===cleanup;
 await assert.rejects(invoke(read),combined);
 await assert.rejects(invoke(read),/Installer observation unavailable/);
 assert.equal(calls,1);
});

test('already aborted never acquires, later cancellation during release cannot publish a result',async()=>{
 const c=new AbortController(),release=Promise.withResolvers(),closing=Promise.withResolvers();
 let calls=0;
 const read=createReservationInspector(async()=>{
  calls++;return {release(){closing.resolve();return release.promise}};
 });
 await assert.rejects(invoke(read,AbortSignal.abort()));
 assert.equal(calls,0);
 const pending=invoke(read,c.signal);
 await closing.promise;
 try{await cancelled(pending,c)}finally{release.resolve()}
 assert.equal(calls,1);
});

test('five second deadline closes the caller even if the provider never settles',async()=>{
 let calls=0;
 const read=createReservationInspector(()=>{calls++;return new Promise(()=>{})});
 const timer=new AbortController();
 try{
  await assert.rejects(Promise.race([invoke(read),sleep(7000,null,{signal:timer.signal}).then(()=>{throw Error('hung')})]),{name:'TimeoutError'});
  await assert.rejects(invoke(read),/unavailable/);
  assert.equal(calls,1);
 }finally{timer.abort()}
});

test('one pending request does not block another original ID',async()=>{
 const open=Promise.withResolvers();
 let calls=0;
 const read=createReservationInspector(async()=>{calls++;return calls===1?open.promise:null});
 const first=invoke(read);
 const other='PUBLIC-other';
 await assert.rejects(read({}, {...selection,requestId:other,requestIdSHA256:createHash('sha256').update(other).digest('hex')},
  {signal:new AbortController().signal}),/unavailable/);
 open.resolve(null);
 await assert.rejects(first);
 assert.equal(calls,2);
});
