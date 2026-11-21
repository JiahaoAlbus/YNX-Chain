import test from 'node:test';
import assert from 'node:assert/strict';
import { Duplex, PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url),{createTaskRelayClient}=require('../../ynx-workbench/lib/cpp-windows-task-relay-channel.cjs');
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
