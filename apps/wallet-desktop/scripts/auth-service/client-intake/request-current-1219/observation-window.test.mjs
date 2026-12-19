// Run with node --no-addons --test observation-window.test.mjs. The opaque
// keys below exercise scheduling only. None is ever passed to an issuer.
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {performance} from 'node:perf_hooks';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {test} from 'node:test';
import {prepareIntakeRequestReview} from './original.mjs';
import {observeOnce} from './observation-window.mjs';

const unchanged=()=>{};
const run=(key,fn,signal=new AbortController().signal,binding='a',check=unchanged)=>
  observeOnce(key,binding,signal,check,fn);
const pending={code:'INTAKE_V4_OBSERVATION_PENDING'};
const expired={code:'INTAKE_V4_OBSERVATION'};

test('the real private reader still refuses an unselected service graph before loading it',async()=>{
  await assert.rejects(prepareIntakeRequestReview('not-an-absolute-reader','unselected'),
    {code:'INTAKE_ABSOLUTE'});
});

test('cancellation at entry prevents I/O and preserves the original reason',async()=>{
  const controller=new AbortController(),cause=Error('cancelled before selection');
  controller.abort(cause);
  let reads=0;
  await assert.rejects(run({},()=>++reads,controller.signal),err=>err===cause);
  assert.equal(reads,0);
});

test('abandoning a read does not free the original pair or publish a late result',async()=>{
  const key={},controller=new AbortController(),cause=Error('caller left');
  const io=Promise.withResolvers(),drain=Promise.withResolvers();
  let calls=0,observations=0,context;
  controller.signal.addEventListener('abort',event=>event.stopImmediatePropagation(),{once:true});
  const first=run(key,async ({abortContext,live})=>{
    context=abortContext;
    calls++;
    try{
      await io.promise;
      live();
      observations++;
    }finally{await drain.promise;}
  },controller.signal);
  assert.ok(Object.isFrozen(context));
  assert.deepEqual(Object.keys(context),['signal']);
  controller.abort(cause);
  await assert.rejects(first,err=>err===cause);
  assert.equal(context.signal.reason,cause);
  assert.equal(getEventListeners(context.signal,'abort').length,0);
  const again=()=>run(key,()=>++calls);
  await assert.rejects(again(),pending);
  // Neither an unrelated session nor a different reference waits for this one.
  assert.equal(await run(key,()=>1,undefined,'b'),1);
  assert.equal(await run({},()=>2),2);
  io.resolve();
  await nextTurn();
  await assert.rejects(again(),pending);
  assert.equal(calls,1);
  assert.equal(observations,0);
  drain.resolve();
  await nextTurn();
  assert.equal(await again(),2);
});

for(const [ttl,at] of [[700,700],[12000,5000]]){
  test('a '+ttl+' ms session stops waiting at '+at+' ms and consumes late rejection',async t=>{
    t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
    t.mock.method(performance,'now',()=>Date.now()-100000);
    const key={},io=Promise.withResolvers();
    let context;
    const read=run(key,({limit,abortContext})=>{
      context=abortContext;
      limit(100000+ttl);
      return io.promise;
    });
    t.mock.timers.tick(at-1);
    assert.equal(context.signal.aborted,false);
    t.mock.timers.tick(1);
    await assert.rejects(read,expired);
    assert.equal(context.signal.aborted,true);
    assert.equal(getEventListeners(context.signal,'abort').length,0);
    await assert.rejects(run(key,()=>assert.fail('read retried')),pending);
    io.reject(Error('late provider failure'));
    await nextTurn();
    assert.equal(await run(key,()=>42),42);
  });
}

test('a delayed timer cannot extend an expired session or allow a clock regression',async t=>{
  let wall,tick;
  t.mock.method(Date,'now',()=>wall);
  t.mock.method(performance,'now',()=>tick);
  for(const [ms,elapsed] of [[100,1],[1,100],[-1,1],[1,-1]]){
    wall=20000;tick=100;
    const key={};
    await assert.rejects(run(key,({limit})=>{
      limit(wall+100);
      wall+=ms;tick+=elapsed;
      return 'late';
    }),expired);
    assert.equal(await run(key,()=>true),true);
  }
});

test('the original lookup consumes the same budget and cannot extend an earlier expiry',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  t.mock.method(performance,'now',()=>Date.now()-100000);
  const key={};
  let calls=0;
  await assert.rejects(run(key,({limit})=>{
    // Time spent selecting the original COMPLETE must count before I/O.
    t.mock.timers.setTime(100120);
    limit(100120);
    calls++;
  }),expired);
  assert.equal(calls,0);
  const io=Promise.withResolvers();
  const next=run(key,({limit})=>{
    limit(100300);
    limit(102000);
    return io.promise;
  });
  t.mock.timers.tick(180);
  await assert.rejects(next,expired);
  io.resolve();
  await nextTurn();
  assert.equal(await run(key,()=>++calls),1);
});

test('a changed issuer reference at completion prevents a successful response',async()=>{
  const reason=Error('original owner retired');
  let current=true;
  await assert.rejects(run({},async ()=>{
    await nextTurn();
    current=false;
    return 'obsolete';
  },undefined,'a',()=>{if(!current)throw reason;}),err=>err===reason);
});

test('original errors survive and settled calls remove listeners and deadlines',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const key={},original=Error('original unavailable'),contexts=[];
  for(const failure of ['throw','reject',null]){
    const call=run(key,({abortContext})=>{
      contexts.push(abortContext);
      if(failure==='throw')throw original;
      if(failure==='reject')return Promise.reject(original);
      return 7;
    });
    if(failure)await assert.rejects(call,e=>e===original);
    else assert.equal(await call,7);
  }
  assert.equal(new Set(contexts).size,3);
  t.mock.timers.tick(5100);
  for(const {signal} of contexts){
    assert.equal(signal.aborted,false);
    assert.equal(getEventListeners(signal,'abort').length,0);
  }
});
