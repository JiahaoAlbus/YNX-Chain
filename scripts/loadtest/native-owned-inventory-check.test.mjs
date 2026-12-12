import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {EventEmitter} from 'node:events';
import {assertControlledWorkerExit,assertControlledFamilyStop,assertControlledFamilyObserved,createStopRequester,waitStopSettlement,receiveControlledFamilyMessage} from './native-owned-inventory-check.mjs';

test('actual worker1 cannot qualify an otherwise successful host differential',()=>{
  const actual=JSON.parse(fs.readFileSync(new URL('./fixtures/native-owned-worker-exit.json',import.meta.url)));
  assert.equal(actual.job.code,1);
  assert.throws(()=>assertControlledWorkerExit(actual.job),/not qualified/);
  assert.equal(actual.job.code,1);
});
test('only observed clean worker termination qualifies',()=>{
  assert.doesNotThrow(()=>assertControlledWorkerExit({exited:true,code:0,signal:null}));
  for(const job of [undefined,{exited:false,code:0,signal:null},{exited:true,code:null,signal:null},{exited:true,code:null,signal:'SIGTERM'},{exited:true,code:1,signal:null}])assert.throws(()=>assertControlledWorkerExit(job));
});

test('family cleanup accepts only two registered children with observed clean closes',()=>{
  const good={familyReady:true,stopRequested:true,stopDelivery:'delivered',
    children:[{pid:101,group:false},{pid:102,group:true}],
    stopAck:{type:'stopped',children:[
      {pid:101,group:false,closed:true,code:0,signal:null,early:false},
      {pid:102,group:true,closed:true,code:0,signal:null,early:false},
    ]},job:{exited:true,code:0,signal:null},groupGone:true,childrenGone:true};
  assert.doesNotThrow(()=>assertControlledFamilyStop(good));
  const faults=[
    r=>{r.familyReady=false},r=>{r.stopRequested=false},r=>{r.stopDelivery='failed'},r=>{r.stopDelivery='unknown'},r=>{delete r.stopAck},
    r=>{r.stopAck.type='unknown'},r=>{r.children=[]},r=>{r.children[1].pid=101},
    r=>{r.stopAck.children.pop()},r=>{r.stopAck.children[1].pid=999},r=>{r.stopAck.children[1].pid=101},
    r=>{r.stopAck.children[1].group=false},r=>{r.stopAck.children[0].closed=false},
    r=>{r.stopAck.children[0].code=1},r=>{r.stopAck.children[0].signal='SIGTERM'},
    r=>{r.stopAck.children[0].early=true},r=>{r.job.code=1},
    r=>{r.groupGone=false},r=>{r.groupGone=null},r=>{r.childrenGone=false},r=>{r.childrenGone=null},
  ];
  for(const fault of faults){const sample=structuredClone(good);fault(sample);assert.throws(()=>assertControlledFamilyStop(sample));}
});

test('stop delivery cannot qualify before its callback, even if worker already closed',async()=>{
  const job=new EventEmitter();job.connected=true;
  let callback,calls=0;
  job.send=(message,done)=>{assert.deepEqual(message,{type:'stop'});calls++;callback=done};
  const result={stopRequested:false},failures=[];
  const control=createStopRequester(job,result,error=>failures.push(error));
  control.requestStop();control.requestStop();
  assert.equal(calls,1);
  let settled=false;
  const completion=waitStopSettlement(Promise.resolve(),control.delivery,200).then(value=>{settled=true;return value});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(settled,false);
  callback(Object.assign(new Error('closed pipe'),{code:'EPIPE'}));
  assert.deepEqual(await completion,{completed:true,delivery:'failed'});
  assert.equal(result.stopDelivery,'failed');
  assert.equal(failures.length,1);
});

test('stop delivery handles success, disconnect, thrown send and late callback fail closed',async()=>{
  const make=()=>{const job=new EventEmitter();job.connected=true;const result={stopRequested:false},failures=[];return {job,result,failures,control:createStopRequester(job,result,error=>failures.push(error))}};
  const good=make();good.job.send=(_message,done)=>done(null);good.control.requestStop();
  assert.equal(await good.control.delivery,'delivered');assert.equal(good.result.stopDelivery,'delivered');
  const thrown=make();thrown.job.send=()=>{throw new Error('send failed')};thrown.control.requestStop();
  assert.equal(await thrown.control.delivery,'failed');assert.equal(thrown.failures.length,1);
  const closed=make();closed.job.connected=false;closed.control.requestStop();
  assert.equal(await closed.control.delivery,'failed');assert.equal(closed.failures.length,1);
  const dropped=make();let late;dropped.job.send=(_message,done)=>{late=done};dropped.control.requestStop();dropped.job.emit('disconnect');
  assert.equal(await dropped.control.delivery,'failed');late(null);assert.equal(dropped.result.stopDelivery,'failed');
  const expired=make();let after;expired.job.send=(_message,done)=>{after=done};expired.control.requestStop();expired.control.expire();
  assert.equal(await expired.control.delivery,'unknown');after(null);assert.equal(expired.result.stopDelivery,'unknown');assert.equal(expired.failures.length,1);
  assert.deepEqual(await waitStopSettlement(Promise.resolve(),new Promise(()=>{}),10),{completed:false,delivery:null});
  assert.deepEqual(await waitStopSettlement(new Promise(()=>{}),Promise.resolve('delivered'),10),{completed:false,delivery:null});
  const earlier=make();let first='earlier preflight failure';earlier.job.send=()=>{throw new Error('later IPC failure')};
  const keepFirst=createStopRequester(earlier.job,earlier.result,message=>{first??=message});keepFirst.requestStop();
  assert.equal(await keepFirst.delivery,'failed');assert.equal(first,'earlier preflight failure');
});

test('family IPC registration and acknowledgement reject duplicate and out-of-order messages',()=>{
  const make=()=>{const state={children:[],familyReady:false,stopRequested:false,stopAck:null,firstCause:null};return {state,fail:message=>{state.firstCause??=message}}};
  const ready=make();
  assert.equal(receiveControlledFamilyMessage(ready.state,{type:'child',pid:101,group:false},ready.fail)?.error,undefined);
  assert.equal(receiveControlledFamilyMessage(ready.state,{type:'child',pid:102,group:true},ready.fail)?.error,undefined);
  assert.equal(receiveControlledFamilyMessage(ready.state,{type:'ready'},ready.fail)?.ready,true);
  ready.state.stopRequested=true;
  const ack={type:'stopped',children:[]};
  receiveControlledFamilyMessage(ready.state,ack,ready.fail);
  assert.equal(ready.state.stopAck,ack);
  receiveControlledFamilyMessage(ready.state,ack,ready.fail);
  assert.ok(ready.state.firstCause);
  const first=ready.state.firstCause;
  receiveControlledFamilyMessage(ready.state,{type:'error',message:'later failure'},ready.fail);
  assert.equal(ready.state.firstCause,first);
  for(const sequence of [
    [{type:'stopped'}],
    [{type:'ready'}],
    [{type:'child',pid:101,group:false},{type:'child',pid:101,group:true}],
    [{type:'child',pid:101,group:false},{type:'child',pid:102,group:true},{type:'ready'},{type:'ready'}],
    [{type:'child',pid:101,group:false},{type:'child',pid:102,group:true},{type:'ready'},{type:'child',pid:103,group:false}],
  ]){
    const sample=make();for(const message of sequence)receiveControlledFamilyMessage(sample.state,message,sample.fail);
    assert.ok(sample.state.firstCause,JSON.stringify(sequence));
  }
});

test('parent IPC requires both delivered stop and a matching ACK despite event ordering',async()=>{
  const make=()=>{
    const job=new EventEmitter();job.connected=true;let callback;
    job.send=(_message,done)=>{callback=done};
    const result={children:[],familyReady:false,stopRequested:false,stopDelivery:'not_requested',stopAck:null,
      firstCause:null,job:{exited:false},groupGone:true,childrenGone:true};
    const fail=error=>{result.firstCause??=String(error)};
    const control=createStopRequester(job,result,fail);
    job.on('message',message=>receiveControlledFamilyMessage(result,message,fail));
    const closed=new Promise(resolve=>job.once('close',(code,signal)=>{result.job={exited:true,code,signal};resolve()}));
    job.emit('message',{type:'child',pid:101,group:false});
    job.emit('message',{type:'child',pid:102,group:true});
    job.emit('message',{type:'ready'});
    control.requestStop();
    const ack={type:'stopped',children:[
      {pid:101,group:false,closed:true,code:0,signal:null,early:false},
      {pid:102,group:true,closed:true,code:0,signal:null,early:false},
    ]};
    return {job,result,control,closed,ack,finish:error=>callback(error)};
  };
  const good=make();good.finish(null);good.job.emit('message',good.ack);good.job.emit('disconnect');good.job.emit('close',0,null);
  assert.deepEqual(await waitStopSettlement(good.closed,good.control.delivery,200),{completed:true,delivery:'delivered'});
  assert.equal(good.result.firstCause,null);assert.doesNotThrow(()=>assertControlledFamilyStop(good.result));

  const bad=make();bad.job.emit('message',bad.ack);bad.job.emit('close',0,null);
  const completion=waitStopSettlement(bad.closed,bad.control.delivery,200);
  bad.finish(Object.assign(new Error('late EPIPE'),{code:'EPIPE'}));
  assert.deepEqual(await completion,{completed:true,delivery:'failed'});
  assert.match(bad.result.firstCause,/late EPIPE/);assert.throws(()=>assertControlledFamilyStop(bad.result));
});

test('both observations must contain exactly the registered four-process family',()=>{
  const launcher=100,job=101,children=[{pid:102,group:false},{pid:103,group:true}];
  const nativeOwned=[100,101,102,103],psOwned=[100,101,102,103];
  const rows=[{pid:100,parent:1,group:100},{pid:101,parent:100,group:101},
    {pid:102,parent:101,group:101},{pid:103,parent:101,group:103},
    {pid:999,parent:1,group:999}];
  const ps=new Map(rows.map(({pid,parent,group})=>[pid,{parent,group}]));
  const check=(c=children,n=nativeOwned,p=psOwned,nr=rows,pr=ps)=>assertControlledFamilyObserved(launcher,job,c,n,p,nr,pr);
  assert.doesNotThrow(()=>check());
  assert.throws(()=>check(children,[100,101,102],[100,101,102]));
  assert.throws(()=>check(children,nativeOwned,[100,101,102]));
  assert.throws(()=>check(children,[100,101,102,102],psOwned));
  assert.throws(()=>check(children,[100,101,102,103,999],psOwned));
  assert.throws(()=>check([{pid:100,group:false},{pid:103,group:true}]));
  assert.throws(()=>check([{pid:102,group:false},{pid:102,group:true}]));
  const badNative=structuredClone(rows);badNative.find(r=>r.pid===103).group=101;
  assert.throws(()=>check(children,nativeOwned,psOwned,badNative,ps));
  const badPs=new Map(ps);badPs.set(102,{parent:1,group:101});
  assert.throws(()=>check(children,nativeOwned,psOwned,rows,badPs));
  const missingPs=new Map(ps);missingPs.delete(103);
  assert.throws(()=>check(children,nativeOwned,psOwned,rows,missingPs));
});
