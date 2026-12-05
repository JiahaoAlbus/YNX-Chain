import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
const require=createRequire(import.meta.url),{createWindowsTaskChannel}=require('../../../native/ynx-cpp/src/cpp-windows-task-channel.cjs');
const {bridge}=require('../../ynx-workbench/lib/cpp-windows-task-proxy.cjs');
test('completed bridge exits while its inherited input remains open',{timeout:5000},async()=>{
 const proxy=require.resolve('../../ynx-workbench/lib/cpp-windows-task-proxy.cjs');
 const code="const {bridge}=require(process.argv[1]);const request='12345678-1234-1234-1234-123456789abc';const channel={async call(f){if(f.op==='start')return{op:'admitted',request};if(f.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:true,code:0,unknown:false,outputUnavailable:false};if(f.op==='ack')return{op:'acknowledged',request};throw Error('unexpected')}};bridge({channel,request,command:'fixture',args:[],cwd:process.cwd(),env:{},input:process.stdin,output:process.stdout}).then(code=>{process.exitCode=code},()=>{process.exitCode=1})";
 const child=spawn(process.execPath,['-e',code,proxy],{stdio:['pipe','pipe','pipe']});child.stdout.resume();let stderr='';child.stderr.on('data',data=>stderr+=data);
 let timer;try{const result=await Promise.race([new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));}),new Promise(resolve=>{timer=setTimeout(()=>resolve('timeout'),2000);})]);assert.deepEqual(result,{code:0,signal:null},stderr);}
 finally{clearTimeout(timer);if(child.exitCode===null&&child.signalCode===null)child.kill();child.stdin.destroy();}
});
test('closed output during the final flush retains the original task without acknowledging', {timeout:1000},async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new EventEmitter(),calls=[];output.destroyed=false;output.write=(value,callback)=>{if(value===''){setImmediate(()=>{output.destroyed=true;output.emit('close');});return true;}if(callback)callback();return true;};
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:true,code:0,unknown:false,outputUnavailable:false};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 try{assert.equal(await bridge({channel,request,command:'fixture',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0}),1);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);}finally{input.destroy();}
});
test('a final output flush failure retains the original task without acknowledging',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new EventEmitter(),calls=[];output.destroyed=false;output.write=(value,callback)=>{if(value==='' && callback)callback(Error('output flush failed'));return true;};
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:true,code:0,unknown:false,outputUnavailable:false};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 try{assert.equal(await bridge({channel,request,command:'fixture',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0}),1);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);}finally{input.destroy();}
});
test('the backend and extension ship the same original Windows task channel',async()=>{
 const native=await readFile(new URL('../../../native/ynx-cpp/src/cpp-windows-task-channel.cjs',import.meta.url));const backend=await readFile(new URL('../../ynx-workbench/lib/cpp-windows-task-channel.cjs',import.meta.url));assert.deepEqual(backend,native);
});
test('synchronous Windows task channel write failure retains a sent unknown result without crashing',async()=>{
 const socket=new EventEmitter();let destroyed=0;socket.setEncoding=()=>socket;socket.write=()=>{throw Error('original write failed');};socket.destroy=()=>{destroyed++;};
 const channel=createWindowsTaskChannel({YNX_CPP_OWNER_PIPE:'ynx-cpp-'+'a'.repeat(48),YNX_CPP_OWNER_CAPABILITY:'b'.repeat(64)},{connect:()=>socket});const pending=channel.call({op:'cancel',request:randomUUID()}).then(()=>assert.fail('write was not confirmed'),error=>error);
 assert.doesNotThrow(()=>socket.emit('connect'));const error=await pending;assert.equal(error.sent,true);assert.equal(destroyed,1);
});
test('a request that cannot be encoded never reaches the Windows task channel',async()=>{
 const socket=new EventEmitter();let writes=0,destroyed=0;socket.setEncoding=()=>socket;socket.write=()=>{writes++;};socket.destroy=()=>{destroyed++;};
 const channel=createWindowsTaskChannel({YNX_CPP_OWNER_PIPE:'ynx-cpp-'+'a'.repeat(48),YNX_CPP_OWNER_CAPABILITY:'b'.repeat(64)},{connect:()=>socket}),frame={op:'list'};frame.self=frame;const pending=channel.call(frame).then(()=>assert.fail('invalid request was accepted'),error=>error);
 assert.doesNotThrow(()=>socket.emit('connect'));const error=await pending;assert.equal(error.sent,false);assert.equal(writes,0);assert.equal(destroyed,1);
});
test('a Windows task connection arriving after its timeout cannot dispatch the original request',async()=>{
 const socket=new EventEmitter();let writes=0;socket.setEncoding=()=>socket;socket.write=()=>{writes++;};socket.destroy=()=>{};
 const channel=createWindowsTaskChannel({YNX_CPP_OWNER_PIPE:'ynx-cpp-'+'a'.repeat(48),YNX_CPP_OWNER_CAPABILITY:'b'.repeat(64)},{connect:()=>socket,timeoutMs:10});const pending=channel.call({op:'cancel',request:randomUUID()}).then(()=>assert.fail('late request was accepted'),error=>error);
 await new Promise(resolve=>setTimeout(resolve,25));const error=await pending;assert.equal(error.sent,false);socket.emit('connect');assert.equal(writes,0);
});
test('a synchronous Windows task connection failure is proven unsent',async()=>{
 const channel=createWindowsTaskChannel({YNX_CPP_OWNER_PIPE:'ynx-cpp-'+'a'.repeat(48),YNX_CPP_OWNER_CAPABILITY:'b'.repeat(64)},{connect(){throw Error('connect failed');}});
 await assert.rejects(channel.call({op:'cancel',request:randomUUID()}),error=>error.sent===false);
});
async function fixture(t){
 const dir=await mkdtemp('/private/tmp/ynx-win-channel-'),socketPath=join(dir,'pipe'),name='ynx-cpp-'+'a'.repeat(48),token='b'.repeat(64),state={active:null,unreviewed:{},prepares:0,failures:[],losePrepare:false};
 const server=createServer(socket=>{socket.setEncoding('utf8');let pending='',authenticated=false;socket.on('error',()=>{});socket.on('data',chunk=>{pending+=chunk;for(let at;(at=pending.indexOf('\n'))>=0;){const line=pending.slice(0,at);pending=pending.slice(at+1);if(!authenticated){if(line!==token)return socket.destroy();authenticated=true;continue;}const frame=JSON.parse(line);let response;if(frame.op==='list')response={op:'list',active:state.active,unreviewed:state.unreviewed};else if(frame.op==='prepare'){state.prepares++;state.active=frame.request;if(state.losePrepare)return socket.destroy();response={op:'prepared',request:frame.request};}else if(frame.op==='abandon-prepared'&&state.active===frame.request){state.active=null;response={op:'prepared-abandoned',request:frame.request};}else if(frame.op==='failure'){state.failures.push(frame);response={op:'failure-recorded',request:frame.request};}else response={op:'error'};socket.write(JSON.stringify(response)+'\n');}});});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,resolve);});t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
 return{state,channel:createWindowsTaskChannel({YNX_CPP_OWNER_PIPE:name,YNX_CPP_OWNER_CAPABILITY:token},{socketPath,timeoutMs:1000})};
}
test('Windows task channel persists one original admission and its first-cause request',async t=>{
 const {state,channel}=await fixture(t),request=randomUUID();await channel.assertClear();await channel.prepare(request);assert.equal(state.prepares,1);await assert.rejects(channel.assertClear(),/previous C\/C\+\+ task/);await channel.recordFailure(request,Error('original error'));assert.equal(state.failures[0].request,request);assert.equal(state.failures[0].message,'original error');
});
test('a lost admission acknowledgement is not replayed and remains discoverable',async t=>{
 const {state,channel}=await fixture(t),request=randomUUID();state.losePrepare=true;await assert.rejects(channel.prepare(request),/closed before acknowledgement/);assert.equal(state.prepares,1);assert.equal((await channel.list()).active,request);await assert.rejects(channel.assertClear(),/previous C\/C\+\+ task/);
});
test('an unreviewed completion blocks a new task and invalid capabilities fail closed',async t=>{
 const {state,channel}=await fixture(t);state.unreviewed[randomUUID()]=0;await assert.rejects(channel.assertClear(),/awaiting review/);assert.throws(()=>createWindowsTaskChannel({YNX_CPP_OWNER_PIPE:'bad',YNX_CPP_OWNER_CAPABILITY:'bad'}),/unavailable/);
});
test('only the original acknowledged preparation can be explicitly abandoned',async t=>{
 const {state,channel}=await fixture(t),request=randomUUID();await channel.prepare(request);await assert.rejects(channel.abandonPrepared(randomUUID()),/unresolved/);assert.equal(state.active,request);await channel.abandonPrepared(request);await channel.assertClear();
});
test('a lost start reply inspects the same task, forwards split UTF-8 once and acknowledges its original exit',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[],ready=Buffer.from('READY\n'),done=Buffer.from('DONE\n');let entered=false,received='',text='';output.on('data',chunk=>{text+=chunk.toString();if(!entered&&text.includes('READY')){entered=true;const bytes=Buffer.from('你\n');input.write(bytes.subarray(0,1));input.write(bytes.subarray(1));}});
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')throw Error('reply lost');if(frame.op==='input'){received+=frame.data;return{op:'control-accepted',request};}if(frame.op==='inspect'){if(!received)return{op:'snapshot',request,first:0,next:ready.length,output:frame.cursor?[]:[{offset:0,data:ready.toString('base64')}],ended:false,unknown:false,outputUnavailable:false};return{op:'snapshot',request,first:0,next:ready.length+done.length,output:[{offset:ready.length,data:done.toString('base64')}],ended:true,code:0,unknown:false,outputUnavailable:false};}if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 const code=await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0,sleep:()=>new Promise(resolve=>setImmediate(resolve))});assert.equal(code,0);assert.equal(received,'你\n');assert.equal(calls.filter(frame=>frame.op==='start').length,1);assert.equal(calls.filter(frame=>frame.op==='input').length,1);assert.equal(calls.filter(frame=>frame.op==='ack').length,1);assert.match(text,/DONE/);input.end();output.end();
});
test('a bridge that cannot recover status never replays the start',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[];output.resume();const channel={async call(frame){calls.push(frame);throw Error('offline');}};
 assert.equal(await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0,sleep:async()=>{}}),1);assert.equal(calls.filter(frame=>frame.op==='start').length,1);assert.equal(calls.filter(frame=>frame.op==='inspect').length,30);input.end();output.end();
});
test('an uncertain original control keeps output visible and never sends later input',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[],ready=Buffer.from('READY\n'),later=Buffer.from('AFTER\n');let text='',phase=0;
 output.on('data',chunk=>{text+=chunk.toString();if(text.includes('READY')&&phase===0){phase=1;input.write('first');input.write('second');}if(text.includes('outcome is unknown')&&phase===1){phase=2;input.write('third');}});
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='input')throw Error('reply lost');if(frame.op==='inspect'){if(!phase)return{op:'snapshot',request,first:0,next:ready.length,output:[{offset:0,data:ready.toString('base64')}],ended:false,unknown:false,outputUnavailable:false};if(phase<3){phase=3;return{op:'snapshot',request,first:0,next:ready.length+later.length,output:[{offset:ready.length,data:later.toString('base64')}],ended:false,unknown:true,outputUnavailable:false};}return{op:'snapshot',request,first:0,next:ready.length+later.length,output:[],ended:true,code:0,unknown:false,outputUnavailable:false};}if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 const code=await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0,sleep:()=>new Promise(resolve=>setImmediate(resolve))});assert.equal(code,0);assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['first']);assert.match(text,/AFTER/);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);assert.match(text,/record was retained/i);input.end();output.end();
});
test('an owner-reported unknown blocks input before warning while original output continues',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[];let polls=0,text='';output.on('data',chunk=>{text+=chunk.toString();if(text.includes('observing the original task'))input.write('must not send');});
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='inspect'){polls++;if(polls===1)return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:false,outputUnavailable:false};if(polls===2)return{op:'snapshot',request,first:0,next:0,output:[],ended:false,unknown:true,outputUnavailable:false};return{op:'snapshot',request,first:0,next:0,output:[],ended:true,code:0,unknown:false,outputUnavailable:false};}if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 assert.equal(await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0,sleep:()=>new Promise(resolve=>setImmediate(resolve))}),0);assert.equal(calls.filter(frame=>frame.op==='input').length,0);input.end();output.end();
});
for(const transition of ['ended','unknown','unavailable','invalid','partial','draining'])test('proxy does not dispatch input queued while inspection becomes '+transition,async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[];output.resume();let polls=0,release,entered;
 const gate=new Promise(resolve=>release=resolve),inspecting=new Promise(resolve=>entered=resolve);
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='input')return{op:'control-accepted',request};if(frame.op==='ack')return{op:'acknowledged',request};if(frame.op==='inspect'){polls++;if(polls===2){entered();await gate;if(transition==='unavailable')throw Error('inspection unavailable');return{op:'snapshot',request,first:0,next:transition==='invalid'?1:0,output:[],ended:transition==='ended',...(transition==='ended'?{code:0}:{}),unknown:transition==='unknown',outputUnavailable:transition==='partial',draining:transition==='draining'};}return{op:'snapshot',request,first:0,next:0,output:[],ended:polls>2,...(polls>2?{code:0}:{}),unknown:false,outputUnavailable:false};}throw Error('unexpected');}};
 const result=bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0,sleep:()=>new Promise(resolve=>setImmediate(resolve))});
 try{await inspecting;input.write('must not dispatch');release();await result;assert.equal(calls.filter(frame=>frame.op==='input').length,0);}
 finally{release();input.end();output.end();}
});
test('proxy sends input queued during a confirmed running inspection once',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[];output.resume();let polls=0,release,entered,received=false;
 const gate=new Promise(resolve=>release=resolve),inspecting=new Promise(resolve=>entered=resolve);
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='input'){received=true;return{op:'control-accepted',request};}if(frame.op==='ack')return{op:'acknowledged',request};if(frame.op==='inspect'){polls++;if(polls===2){entered();await gate;}return{op:'snapshot',request,first:0,next:0,output:[],ended:received,...(received?{code:0}:{}),unknown:false,outputUnavailable:false};}throw Error('unexpected');}};
 const result=bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0,sleep:()=>new Promise(resolve=>setImmediate(resolve))});
 try{await inspecting;input.write('continue');release();assert.equal(await result,0);assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['continue']);}
 finally{release();input.end();output.end();}
});
test('a draining original task displays its last output before acknowledging the exit',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[];let polls=0,text='';output.on('data',chunk=>{text+=chunk.toString();if(text.includes('first'))input.write('must not send');});
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='inspect'){polls++;const bytes=Buffer.from(polls===1?'first':'tail');return{op:'snapshot',request,first:0,next:polls===1?5:9,output:[{offset:polls===1?0:5,data:bytes.toString('base64')}],ended:polls>1,...(polls>1?{code:7}:{}),unknown:false,outputUnavailable:false,draining:polls===1};}if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 assert.equal(await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0,sleep:()=>new Promise(resolve=>setImmediate(resolve))}),7);assert.match(text,/first/);assert.match(text,/tail/);assert.equal(calls.filter(frame=>frame.op==='input').length,0);assert.equal(calls.filter(frame=>frame.op==='ack').length,1);input.end();output.end();
});
test('an ended snapshot with unknown outcome is retained and never acknowledged',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[];let text='';output.on('data',chunk=>text+=chunk.toString());
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:0,output:[],ended:true,code:0,unknown:true,outputUnavailable:false};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 assert.equal(await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0}),1);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);assert.match(text,/unknown/);input.end();output.end();
});
test('an incomplete task output snapshot is not partially displayed or acknowledged',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[],bytes=Buffer.from('UNVERIFIED OUTPUT');let text='';output.on('data',chunk=>text+=chunk.toString());
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:bytes.length+1,output:[{offset:0,data:bytes.toString('base64')}],ended:true,code:0,unknown:false,outputUnavailable:false};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 assert.equal(await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0}),1);assert.doesNotMatch(text,/UNVERIFIED OUTPUT/);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);input.end();output.end();
});
test('the normal task terminal accepts a full-size original output snapshot',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[],bytes=Buffer.alloc(1024*1024,0x61);let size=0;output.on('data',chunk=>size+=chunk.length);
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:bytes.length,output:[{offset:0,data:bytes.toString('base64')}],ended:true,code:0,unknown:false,outputUnavailable:false};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 try{assert.equal(await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0}),0);assert.equal(size,bytes.length);assert.equal(calls.filter(frame=>frame.op==='ack').length,1);}finally{input.end();output.end();}
});
test('the normal task terminal rejects noncanonical output before display or acknowledgement',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[];let text='';output.on('data',chunk=>text+=chunk.toString());
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:1,output:[{offset:0,data:'YR=='}],ended:true,code:0,unknown:false,outputUnavailable:false};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 try{assert.equal(await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0}),1);assert.doesNotMatch(text,/^a/);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);}finally{input.end();output.end();}
});
test('a bounded cold snapshot shows its verified prefix and retains the original record',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[],bytes=Buffer.from('original prefix');let text='';output.on('data',chunk=>text+=chunk.toString());
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')throw Error('original reply lost');if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:bytes.length,output:[{offset:0,data:bytes.toString('base64')}],ended:true,code:7,unknown:false,outputUnavailable:true};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 assert.equal(await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0}),1);assert.match(text,/original prefix/);assert.match(text,/output is unavailable/);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);input.end();output.end();
});
test('an invalid bounded cold snapshot never exposes its unverified output',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[],bytes=Buffer.from('unverified prefix');let text='';output.on('data',chunk=>text+=chunk.toString());
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')throw Error('original reply lost');if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:bytes.length+1,output:[{offset:0,data:bytes.toString('base64')}],ended:true,code:7,unknown:false,outputUnavailable:true};throw Error('unexpected');}};
 assert.equal(await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0}),1);assert.doesNotMatch(text,/unverified prefix/);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);input.end();output.end();
});
test('an output gap retains the original exit for explicit review',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[],remaining=Buffer.from('tail');let text='';output.on('data',chunk=>text+=chunk.toString());
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='inspect')return{op:'snapshot',request,first:10,next:14,output:[{offset:10,data:remaining.toString('base64')}],ended:true,code:0,unknown:false,outputUnavailable:false};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 assert.equal(await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0}),0);assert.match(text,/Earlier original task output is unavailable/);assert.match(text,/tail/);assert.match(text,/review/i);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);input.end();output.end();
});
test('an earlier running output gap stays reviewable after a later normal exit',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[];let polls=0;output.resume();
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='inspect'){polls++;if(polls===1)return{op:'snapshot',request,first:3,next:4,output:[{offset:3,data:Buffer.from('x').toString('base64')}],ended:false,unknown:false,outputUnavailable:false};return{op:'snapshot',request,first:3,next:4,output:[],ended:true,code:7,unknown:false,outputUnavailable:false};}if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 assert.equal(await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0,sleep:()=>new Promise(resolve=>setImmediate(resolve))}),7);assert.equal(calls.filter(frame=>frame.op==='ack').length,0);input.end();output.end();
});
test('normal Windows task confirms the original durable input before acknowledging the exit',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[],ready=Buffer.from('READY');let sent=false,confirmed=false,text='';output.on('data',chunk=>{text+=chunk.toString();if(!sent&&text.includes('READY')){sent=true;input.write('once');}});
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:ready.length,output:frame.cursor?[]:[{offset:0,data:ready.toString('base64')}],ended:confirmed,...(confirmed?{code:0}:{}),unknown:false,outputUnavailable:false,controlReceiptVersion:1};if(frame.op==='input')return{op:'control-accepted',request,controlId:frame.controlId,receiptToken:'34567890-1234-4234-8234-123456789abc'};if(frame.op==='control-observed'){assert.equal(frame.controlId,calls.find(item=>item.op==='input').controlId);assert.equal(frame.receiptToken,'34567890-1234-4234-8234-123456789abc');confirmed=true;return{op:'control-observed',request,controlId:frame.controlId};}if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 try{assert.equal(await bridge({channel,request,command:'C:\\cc.exe',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0,sleep:()=>new Promise(resolve=>setImmediate(resolve))}),0);assert.deepEqual(calls.filter(frame=>['input','control-observed','ack'].includes(frame.op)).map(frame=>frame.op),['input','control-observed','ack']);}finally{input.end();output.end();}
});
test('oversized Windows terminal input closes further input after rejecting its event',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[],ready=Buffer.from('READY');let text='',started=false,safeQueued=false,received=false;
 output.on('data',chunk=>{text+=chunk.toString();if(!started&&text.includes('READY')){started=true;input.write('x'.repeat(4096*32+1));}if(!safeQueued&&text.includes('input was not sent')){safeQueued=true;received=true;setImmediate(()=>input.write('safe\n'));}});
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='input'){received=true;return{op:'control-accepted',request};}if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:ready.length,output:frame.cursor?[]:[{offset:0,data:ready.toString('base64')}],ended:received,...(received?{code:0}:{}),unknown:false,outputUnavailable:false};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 try{assert.equal(await bridge({channel,request,command:'fixture',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0,sleep:()=>new Promise(resolve=>setImmediate(resolve))}),0);assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),[]);}finally{input.destroy();output.destroy();}
});
test('Windows terminal admits no part of an input event when earlier controls occupy its queue',async()=>{
 const request=randomUUID(),input=new PassThrough(),output=new PassThrough(),calls=[],ready=Buffer.from('READY');let text='',started=false,rejected=false,release,completed=false;
 output.on('data',chunk=>{text+=chunk.toString();if(!started&&text.includes('READY')){started=true;input.write('first');}if(!rejected&&text.includes('input was not sent')){rejected=true;input.write('tail\n');release();}});
 const channel={async call(frame){calls.push(frame);if(frame.op==='start')return{op:'admitted',request};if(frame.op==='input'){if(frame.data==='first'){await new Promise(resolve=>{release=resolve;setImmediate(()=>input.write('x'.repeat(4096*32)));});completed=true;}return{op:'control-accepted',request};}if(frame.op==='inspect')return{op:'snapshot',request,first:0,next:ready.length,output:frame.cursor?[]:[{offset:0,data:ready.toString('base64')}],ended:completed,...(completed?{code:0}:{}),unknown:false,outputUnavailable:false};if(frame.op==='ack')return{op:'acknowledged',request};throw Error('unexpected');}};
 try{assert.equal(await bridge({channel,request,command:'fixture',args:[],cwd:'C:\\project',env:{},input,output,intervalMs:0,sleep:()=>new Promise(resolve=>setImmediate(resolve))}),0);assert.equal(rejected,true);assert.deepEqual(calls.filter(frame=>frame.op==='input').map(frame=>frame.data),['first']);}finally{release?.();input.destroy();output.destroy();}
});
