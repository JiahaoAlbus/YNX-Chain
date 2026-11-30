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
test('task cancellation and recovery clients share one original cancel request',async()=>{
 const seen=[],request='12345678-1234-1234-1234-123456789abc',f=fixture((frame,out)=>{seen.push(frame);setImmediate(()=>out.write(JSON.stringify({op:'control-accepted',request:frame.request})+'\n'));});
 const recovery=createRecoveryRpc(f.channel),[first,second]=await Promise.all([f.channel.call({op:'cancel',request}),recovery.call({op:'cancel',request})]);
 assert.equal(first.op,'control-accepted');assert.equal(second.request,request);assert.deepEqual(seen.map(row=>row.op),['cancel']);f.channel.close();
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
