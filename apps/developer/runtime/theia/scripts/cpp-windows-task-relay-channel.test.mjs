import test from 'node:test';
import assert from 'node:assert/strict';
import { Duplex, PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url),{createTaskRelayClient}=require('../../ynx-workbench/lib/cpp-windows-task-relay-channel.cjs');
const {createRecoveryRpc}=require('../../ynx-workbench/lib/cpp-windows-recovery-rpc.cjs');
const {installCancellation}=require('../../ynx-workbench/lib/cpp-task-supervision.js');
function fixture(onFrame) {
 const toHost=new PassThrough(),toClient=new PassThrough(),stream=Duplex.from({writable:toHost,readable:toClient});let buffer='';
 toHost.setEncoding('utf8');toHost.on('data',chunk=>{buffer+=chunk;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);onFrame(frame,toClient);}});
 return {channel:createTaskRelayClient(stream),toClient};
}
test('task relay preserves a bounded original failure and rejects invalid failure data',async t=>{
 for(const value of ['original failure',null,7,'x'.repeat(2049)])await t.test(typeof value==='string'&&value.length>2048?'oversized':String(value),async()=>{
  const request='12345678-1234-1234-1234-123456789abc',response={op:'snapshot',request,first:0,next:0,gap:false,ended:false,unknown:true,outputUnavailable:true,draining:false,output:[],firstFailure:value};
  const {channel}=fixture((_frame,out)=>out.write(JSON.stringify(response)+'\n'));try{const call=channel.call({op:'inspect',request,cursor:0});if(value===7||typeof value==='string'&&value.length>2048)await assert.rejects(call);else assert.equal((await call).firstFailure,value);}finally{channel.close();}
 });
});
test('task relay serializes calls and preserves the original request',async()=>{
 const seen=[],request='12345678-1234-1234-1234-123456789abc';
 const {channel}=fixture((frame,out)=>{seen.push(frame);setImmediate(()=>out.write(JSON.stringify({op:'control-accepted',request:frame.request})+'\n'));});
 const [first,second]=await Promise.all([channel.call({op:'input',request,data:'x'}),channel.call({op:'cancel',request})]);
 assert.equal(first.request,request);assert.equal(second.request,request);assert.deepEqual(seen.map(x=>x.op),['input','cancel']);channel.close();
});
test('a lost acknowledgement is unknown and neither it nor queued work is replayed',async()=>{
 const seen=[];const {channel,toClient}=fixture(frame=>{seen.push(frame);toClient.end();});
 const first=channel.call({op:'start',request:'original'}),second=channel.call({op:'cancel',request:'original'});
 await assert.rejects(first,error=>error.sent===true);await assert.rejects(second,error=>error.sent===false);assert.deepEqual(seen.map(x=>x.op),['start']);channel.close();
});
test('an original relay error retires the channel before queued controls dispatch',async()=>{
 const seen=[],request='12345678-1234-1234-1234-123456789abc';let output;
 const {channel}=fixture((frame,out)=>{seen.push(frame);output=out;});
 const first=channel.call({op:'input',request,data:'one'}).catch(error=>error),second=channel.call({op:'resize',request,cols:80,rows:24}).catch(error=>error);
 try {await new Promise(resolve=>setImmediate(resolve));output.write(JSON.stringify({op:'error',message:'original result unresolved'})+'\n');
  assert.equal((await first).sent,true);assert.equal((await second).sent,false);assert.deepEqual(seen.map(frame=>frame.op),['input']);
 } finally {channel.close();}
});
test('a mismatched task acknowledgement cannot dispatch a queued control',async()=>{
 const seen=[],request='12345678-1234-1234-1234-123456789abc';let output;
 const {channel}=fixture((frame,out)=>{seen.push(frame);output=out;});
 const first=channel.call({op:'input',request,data:'one'}).catch(error=>error),second=channel.call({op:'resize',request,cols:80,rows:24}).catch(error=>error);
 try {await new Promise(resolve=>setImmediate(resolve));output.write(JSON.stringify({op:'control-accepted',request:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'})+'\n');
  assert.equal((await first).sent,true);assert.equal((await second).sent,false);assert.deepEqual(seen.map(frame=>frame.op),['input']);
 } finally {channel.close();}
});
test('an incomplete original task snapshot cannot release queued input',async()=>{
 const seen=[],request='12345678-1234-1234-1234-123456789abc';let output;
 const {channel}=fixture((frame,out)=>{seen.push(frame);output=out;});
 const first=channel.call({op:'inspect',request,cursor:0}).catch(error=>error),second=channel.call({op:'input',request,data:'later'}).catch(error=>error);
 try {await new Promise(resolve=>setImmediate(resolve));output.write(JSON.stringify({op:'snapshot',request,first:0,next:3,gap:false,ended:false,code:null,unknown:false,outputUnavailable:false,draining:false,output:[{offset:0,data:Buffer.from('ab').toString('base64')}]})+'\n');
  assert.equal((await first).sent,true);assert.equal((await second).sent,false);assert.deepEqual(seen.map(frame=>frame.op),['inspect']);
 } finally {channel.close();}
});
test('a rejected read-only inspection retains the channel and blocks input until a fresh snapshot',async()=>{
 const seen=[],request='12345678-1234-1234-1234-123456789abc';let output;
 const {channel}=fixture((frame,out)=>{seen.push(frame);output=out;});
 const first=channel.call({op:'inspect',request,cursor:0}).catch(error=>error),queued=channel.call({op:'input',request,data:'must not send'}).catch(error=>error);
 try {
  await new Promise(resolve=>setImmediate(resolve));output.write(JSON.stringify({op:'error',message:'Original task control was not accepted; the original record was retained.'})+'\n');
  assert.equal((await first).sent,true);assert.equal((await queued).sent,false);assert.deepEqual(seen.map(frame=>frame.op),['inspect']);
  assert.equal((await channel.call({op:'input',request,data:'still blocked'}).catch(error=>error)).sent,false);
  const retry=channel.call({op:'inspect',request,cursor:0});await new Promise(resolve=>setImmediate(resolve));
  output.write(JSON.stringify({op:'snapshot',request,first:0,next:0,gap:false,ended:false,unknown:false,outputUnavailable:false,draining:false,output:[]})+'\n');
  assert.equal((await retry).unknown,false);
  const input=channel.call({op:'input',request,data:'new input'});await new Promise(resolve=>setImmediate(resolve));output.write(JSON.stringify({op:'control-accepted',request})+'\n');await input;
  assert.deepEqual(seen.map(frame=>frame.op),['inspect','inspect','input']);
 } finally {channel.close();}
});
test('an unknown original snapshot rejects queued input until a new ready snapshot',async()=>{
 const seen=[],request='12345678-1234-1234-1234-123456789abc';let output;
 const {channel}=fixture((frame,out)=>{seen.push(frame);output=out;});
 const snapshot=unknown=>({op:'snapshot',request,first:0,next:0,gap:false,ended:false,code:null,unknown,outputUnavailable:false,draining:false,output:[]});
 const first=channel.call({op:'inspect',request,cursor:0}),queued=channel.call({op:'input',request,data:'not sent'}).catch(error=>error);
 try {
  await new Promise(resolve=>setImmediate(resolve));output.write(JSON.stringify(snapshot(true))+'\n');assert.equal((await first).unknown,true);
  assert.equal((await queued).sent,false);assert.equal((await channel.call({op:'input',request,data:'still blocked'}).catch(error=>error)).sent,false);assert.deepEqual(seen.map(frame=>frame.op),['inspect']);
  const again=channel.call({op:'inspect',request,cursor:0});await new Promise(resolve=>setImmediate(resolve));output.write(JSON.stringify(snapshot(false))+'\n');assert.equal((await again).unknown,false);
  const input=channel.call({op:'input',request,data:'new input'});await new Promise(resolve=>setImmediate(resolve));output.write(JSON.stringify({op:'control-accepted',request})+'\n');assert.equal((await input).op,'control-accepted');
  assert.deepEqual(seen.map(frame=>frame.op),['inspect','inspect','input']);
 } finally {channel.close();}
});
for(const [label,flags] of [['ended',{ended:true,code:0}],['draining',{draining:true}],['unavailable output',{outputUnavailable:true}]]) test(`${label} task blocks its controls without blocking another task`,async()=>{
 const seen=[],request='12345678-1234-1234-1234-123456789abc',other='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';let output;
 const {channel}=fixture((frame,out)=>{seen.push(frame);output=out;});
 const inspect=channel.call({op:'inspect',request,cursor:0}),blocked=channel.call({op:'resize',request,cols:80,rows:24}).catch(error=>error),independent=channel.call({op:'input',request:other,data:'other'});
 try {await new Promise(resolve=>setImmediate(resolve));output.write(JSON.stringify({op:'snapshot',request,first:0,next:0,gap:false,ended:false,code:null,unknown:false,outputUnavailable:false,draining:false,output:[],...flags})+'\n');await inspect;
  assert.equal((await blocked).sent,false);await new Promise(resolve=>setImmediate(resolve));output.write(JSON.stringify({op:'control-accepted',request:other})+'\n');assert.equal((await independent).request,other);
  assert.deepEqual(seen.map(frame=>frame.op),['inspect','input']);
 } finally {channel.close();}
});
test('task cancellation and recovery clients share one original cancel request',async()=>{
 const seen=[],request='12345678-1234-1234-1234-123456789abc',f=fixture((frame,out)=>{seen.push(frame);setImmediate(()=>out.write(JSON.stringify({op:'control-accepted',request:frame.request})+'\n'));});
 const recovery=createRecoveryRpc(f.channel),[first,second]=await Promise.all([f.channel.call({op:'cancel',request}),recovery.call({op:'cancel',request})]);
 assert.equal(first.op,'control-accepted');assert.equal(second.request,request);assert.deepEqual(seen.map(row=>row.op),['cancel']);f.channel.close();
});
test('cancel deduplication uses the same serialized request sent to the original relay',async()=>{
 const seen=[],firstId='12345678-1234-1234-1234-123456789abc',sentId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 const f=fixture((frame,out)=>{seen.push(frame);setImmediate(()=>out.write(JSON.stringify({op:'control-accepted',request:frame.request})+'\n'));});
 const original={op:'cancel',request:firstId,toJSON(){return{op:'cancel',request:sentId};}};
 try{const first=f.channel.call(original),second=f.channel.call({op:'cancel',request:sentId});assert.equal((await first).request,sentId);assert.equal((await second).request,sentId);assert.deepEqual(seen,[{op:'cancel',request:sentId}]);}
 finally{f.channel.close();}
});
test('synchronous relay reentry cannot dispatch an original cancellation twice',async()=>{
 const seen=[],request='12345678-1234-1234-1234-123456789abc';let reentrant,channel;
 const f=fixture((frame,out)=>{seen.push(frame);if(seen.length===1)reentrant=channel.call({op:'cancel',request});setImmediate(()=>out.write(JSON.stringify({op:'control-accepted',request:frame.request})+'\n'));});channel=f.channel;
 try{const first=channel.call({op:'cancel',request});await first;assert.equal((await reentrant).request,request);assert.deepEqual(seen,[{op:'cancel',request}]);}finally{channel.close();}
});
test('a lost original cancellation reply is returned again without another dispatch',async()=>{
 const seen=[],request='12345678-1234-1234-1234-123456789abc',f=fixture((frame,out)=>{seen.push(frame);out.end();});
 const first=f.channel.call({op:'cancel',request}),original=await first.then(()=>undefined,error=>error);assert.equal(original.sent,true);
 const second=await createRecoveryRpc(f.channel).call({op:'cancel',request}).then(()=>undefined,error=>error);assert.equal(second,original);assert.deepEqual(seen.map(row=>row.op),['cancel']);f.channel.close();
});
test('actual task cancellation and recovery RPC share one relay dispatch',async()=>{
 const seen=[],request='12345678-1234-1234-1234-123456789abc',f=fixture((frame,out)=>{seen.push(frame);setImmediate(()=>out.write(JSON.stringify({op:'control-accepted',request:frame.request})+'\n'));});
 let close;const proto={kill(){throw Error('unexpected fallback');},get process(){return{onClose(fn){close=fn;return{dispose(){}};}};}};
 installCancellation(proto,{platform:'win32',channel:f.channel,timeoutMs:1000});const task=Object.create(proto);task.options={config:{__ynxCppSupervision:1,__ynxExecutionRequest:request}};
 const taskResult=task.kill(),recoveryResult=createRecoveryRpc(f.channel).call({op:'cancel',request});await recoveryResult;assert.deepEqual(seen.map(value=>value.op),['cancel']);close();await taskResult;f.channel.close();
});
test('task relay binds durable control and observation to the same identity',async()=>{
 const request='12345678-1234-4234-8234-123456789abc',controlId='23456789-1234-4234-8234-123456789abc',receiptToken='34567890-1234-4234-8234-123456789abc',seen=[];const {channel}=fixture((frame,out)=>{seen.push(frame);out.write(JSON.stringify({op:frame.op==='control-observed'?'control-observed':'control-accepted',request,controlId:frame.controlId,...(frame.op==='control-observed'?{}:{receiptToken})})+'\n');});
 try{assert.equal((await channel.call({op:'input',request,controlId,data:'once'})).controlId,controlId);assert.equal((await channel.call({op:'control-observed',request,controlId,receiptToken})).controlId,controlId);assert.deepEqual(seen.map(frame=>frame.op),['input','control-observed']);}finally{channel.close();}
});
test('task relay rejects a control receipt for a different identity',async()=>{
 const request='12345678-1234-4234-8234-123456789abc',controlId='23456789-1234-4234-8234-123456789abc';const {channel}=fixture((_frame,out)=>out.write(JSON.stringify({op:'control-accepted',request,controlId:'34567890-1234-4234-8234-123456789abc'})+'\n'));
 try{await assert.rejects(channel.call({op:'input',request,controlId,data:'once'}));}finally{channel.close();}
});
