import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, access, cp, lstat, realpath, symlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import Module, { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
const require = createRequire(import.meta.url);
const { createCppTaskIntent } = require('../../../native/ynx-cpp/src/cpp-task-intent.cjs');
const { install, installCancellation } = require('../../ynx-workbench/lib/cpp-task-supervision.js');
const supervisor = fileURLToPath(new URL('../../ynx-workbench/lib/cpp-task-supervisor.cjs',import.meta.url));
async function reconnectableSupervisorFixture({slowOutput=false,inputTimeoutMs,retirementFailure,spawnedWithoutPid=false,livenessOverride,onLeaseOpen,onLeaseClose,onLeaseUnlink,leaseStatFailure=false,journalCheckFailure=false}={}){
 class Socket extends EventEmitter {
  constructor(backend){super();this.backend=backend;this.destroyed=false;this.writes=[];this.paused=false;}
  setEncoding(){return this;} setTimeout(){return this;}
  pause(){this.paused=true;return this;} resume(){this.paused=false;return this;}
  write(value){this.writes.push(value);if(this.backend)setImmediate(()=>this.emit('data','OK\n'));return true;}
  destroy(){if(!this.destroyed){this.destroyed=true;this.emit('close');}} end(){this.destroy();}
 }
 const sockets=[],fakeNet={createConnection(){const socket=new Socket(sockets.length===0);sockets.push(socket);setImmediate(()=>socket.emit('connect'));return socket;}};
 const nativeFs=require('node:fs'),fakeFs={...nativeFs,lstatSync:()=>({isFile:()=>true,isSymbolicLink:()=>false,dev:1,ino:1,nlink:1}),realpathSync:p=>p,openSync:()=>{onLeaseOpen?.();return 42;},fstatSync:()=>{if(leaseStatFailure)throw Error('injected lease identity failure');return {dev:1,ino:1,nlink:1};},closeSync(){onLeaseClose?.();if(retirementFailure==='close')throw Error('injected close failure');},unlinkSync(){onLeaseUnlink?.();if(retirementFailure==='unlink')throw Error('injected unlink failure');}};
 const owner={pid:spawnedWithoutPid?0:123,hasSpawned:spawnedWithoutPid,async start(){if(spawnedWithoutPid)throw Error('post-spawn setup failed');},cancel(){},async shutdown(){}};
 let ownerOptions,acknowledgements=0;const failures=[];const module=new Module(supervisor);module.filename=supervisor;module.paths=Module._nodeModulePaths(dirname(supervisor));const originalRequire=module.require;
 module.require=function(name){if(name==='node:net')return fakeNet;if(name==='node:fs')return fakeFs;if(name==='./cpp-pty-owner.cjs')return {createPtyOwner:options=>{ownerOptions=options;return owner;}};if(name==='/fixture/pty.cjs')return {};return originalRequire.call(this,name);};
 module._compile((await readFile(supervisor,'utf8'))+'\nmodule.exports.testReconnectable = superviseReconnectable;\n',supervisor);
 const runtime=new EventEmitter();Object.assign(runtime,{stdin:new PassThrough(),stdout:new PassThrough(slowOutput?{highWaterMark:1024}:undefined),stderr:new PassThrough(),cwd:()=>'/fixture',pid:1,kill(){}});
 let outputBytes=0,outputText='';if(!slowOutput)runtime.stdout.on('data',chunk=>{outputBytes+=chunk.length;outputText+=chunk.toString();});
 const request=randomUUID(),journal={terminalLocation:join,publishTerminal(){},recordSupervisedTarget(){},terminalInputRecord(){},assertTerminalInputSettled(_request,requirePublication,token){assert.equal(requirePublication,true);assert.match(token,/^[a-f0-9]{64}$/);if(journalCheckFailure)throw Error('original terminal publication unavailable');},finish:()=>true,terminalAcknowledged(){acknowledgements++;},recordBackendFailure(id,error){failures.push({id,error});}};
 try{await module.exports.testReconnectable({binding:{TMPDIR:'/fixture'},request,command:'fixture',args:[],targetEnv:{},journal,ptyEntry:'/fixture/pty.cjs',liveness:livenessOverride??{socket:'/fixture/backend.sock',token:'a'.repeat(64)},runtime,inputTimeoutMs});}catch(error){sockets[0]?.destroy();runtime.stdin.destroy();runtime.stdout.destroy();runtime.stderr.destroy();throw error;}
 await new Promise(resolve=>setImmediate(resolve));const bridge=sockets[1];
 return {bridge,runtime,ownerOptions,failures,getAcknowledgements:()=>acknowledgements,getOutputBytes:()=>outputBytes,getOutputText:()=>outputText,close(){sockets[0].destroy();runtime.stdin.destroy();runtime.stdout.destroy();runtime.stderr.destroy();}};
}
test('invalid backend liveness creates no terminal lease',async()=>{
 let opened=0;await assert.rejects(reconnectableSupervisorFixture({livenessOverride:{socket:'/fixture/backend.sock',token:'invalid'},onLeaseOpen:()=>opened++}),/backend connection is invalid/);assert.equal(opened,0);
});
test('lease identity failure closes its descriptor without deleting an unverified path',async()=>{
 let opened=0,closed=0,unlinked=0;await assert.rejects(reconnectableSupervisorFixture({leaseStatFailure:true,onLeaseOpen:()=>opened++,onLeaseClose:()=>closed++,onLeaseUnlink:()=>unlinked++}),/injected lease identity failure/);assert.deepEqual({opened,closed,unlinked},{opened:1,closed:1,unlinked:0});
});
test('missing terminal publication cannot remove the original lease',async()=>{
 let unlinked=0,closed=0;const f=await reconnectableSupervisorFixture({journalCheckFailure:true,onLeaseUnlink:()=>unlinked++,onLeaseClose:()=>closed++});
 try{assert.throws(()=>f.ownerOptions.onAcknowledge(),/publication unavailable/i);assert.equal(unlinked,0);assert.equal(closed,0);assert.equal(f.getAcknowledgements(),0);}finally{f.close();}
});
test('post-spawn failure retains the original owner even before its PID is visible',async()=>{
 const f=await reconnectableSupervisorFixture({spawnedWithoutPid:true});try{assert.equal(f.bridge,undefined);assert.equal(f.failures.length,1);assert.match(f.failures[0].error.message,/post-spawn setup failed/);}finally{f.close();}
});
test('failed lease cleanup never records the original terminal as acknowledged',async t=>{
 for(const retirementFailure of ['unlink','close'])await t.test(retirementFailure,async()=>{const f=await reconnectableSupervisorFixture({retirementFailure});try{assert.throws(()=>f.ownerOptions.onAcknowledge(),/injected/);assert.equal(f.getAcknowledgements(),0);}finally{f.close();}});
});
test('supervisor waits for terminal output backpressure before reading more or retiring',async()=>{
 const f=await reconnectableSupervisorFixture({slowOutput:true}),{bridge,runtime}=f;try{
  const first=Buffer.alloc(16384,65),second=Buffer.alloc(16384,66),frames=[{op:'attached',first:0,next:first.length+second.length},{op:'output',offset:0,data:first.toString('base64')},{op:'output',offset:first.length,data:second.toString('base64')},{op:'exit',code:0,signal:null}];bridge.emit('data',frames.map(frame=>JSON.stringify(frame)+'\n').join(''));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(bridge.paused,true);assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='ack'),false);const chunks=[];runtime.stdout.on('data',chunk=>chunks.push(chunk));await new Promise(resolve=>setTimeout(resolve,30));assert.equal(Buffer.concat(chunks).equals(Buffer.concat([first,second])),true);assert.equal(bridge.paused,false);assert.equal(bridge.writes.filter(value=>JSON.parse(value).op==='ack').length,1);
 }finally{f.close();}
});
test('a disconnected slow output never resumes or acknowledges its old original bridge',async()=>{
 const f=await reconnectableSupervisorFixture({slowOutput:true}),{bridge,runtime}=f;try{
  const bytes=Buffer.alloc(16384,65);bridge.emit('data',JSON.stringify({op:'attached',first:0,next:bytes.length})+'\n'+JSON.stringify({op:'output',offset:0,data:bytes.toString('base64')})+'\n'+JSON.stringify({op:'exit',code:0,signal:null})+'\n');assert.equal(bridge.paused,true);bridge.destroy();runtime.stdout.resume();await new Promise(resolve=>setTimeout(resolve,30));assert.equal(bridge.destroyed,true);assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='ack'),false);assert.equal(runtime.stdout.listenerCount('drain'),0);
 }finally{f.close();}
});
test('a synchronous outer output failure retains the original task without acknowledgement',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{
  runtime.stdout.write=()=>{throw Error('original output failed');};const bytes=Buffer.from('original');assert.doesNotThrow(()=>bridge.emit('data',JSON.stringify({op:'attached',first:0,next:bytes.length})+'\n'+JSON.stringify({op:'output',offset:0,data:bytes.toString('base64')})+'\n'+JSON.stringify({op:'exit',code:0,signal:null})+'\n'));assert.equal(bridge.destroyed,true);assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='ack'),false);
 }finally{f.close();}
});
test('synchronous notice and final flush failures retain the original task',async()=>{
 for(const frame of [{op:'gap',droppedBytes:1},{op:'error',message:'control failed',controlUnknown:true},{op:'exit',code:0,signal:null}]){
  const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{runtime.stdout.write=()=>{throw Error('outer output unavailable');};const first=frame.op==='gap'?1:0;assert.doesNotThrow(()=>bridge.emit('data',JSON.stringify({op:'attached',first,next:first})+'\n'+JSON.stringify(frame)+'\n'));assert.equal(bridge.destroyed,true);assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='ack'),false);}finally{f.close();}
 }
});
test('a synchronous input observation write failure retains the original task',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{const write=bridge.write.bind(bridge);bridge.write=value=>{if(JSON.parse(value).op==='input-observed')throw Error('observation write failed');return write(value);};bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');runtime.stdin.write('first');await new Promise(resolve=>setImmediate(resolve));assert.doesNotThrow(()=>bridge.emit('data',JSON.stringify({op:'input-accepted',sequence:1})+'\n'));assert.equal(bridge.destroyed,true);assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='ack'),false);}finally{f.close();}
});
test('a synchronous retirement request write failure keeps the original task record',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge}=f;try{const write=bridge.write.bind(bridge);let attempts=0;bridge.write=value=>{if(JSON.parse(value).op==='ack'){attempts++;throw Error('retirement write failed');}return write(value);};bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0})+'\n'+JSON.stringify({op:'exit',code:0,signal:null})+'\n');await new Promise(resolve=>setImmediate(resolve));assert.equal(attempts,1);assert.equal(bridge.destroyed,true);assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='ack'),false);}finally{f.close();}
});
test('outer input EOF does not discard output already under backpressure',async()=>{
 const f=await reconnectableSupervisorFixture({slowOutput:true}),{bridge,runtime}=f;try{
  const bytes=Buffer.alloc(16384,65);bridge.emit('data',JSON.stringify({op:'attached',first:0,next:bytes.length,inputReceipts:true})+'\n'+JSON.stringify({op:'output',offset:0,data:bytes.toString('base64')})+'\n');assert.equal(bridge.paused,true);runtime.stdin.end();await new Promise(resolve=>setImmediate(resolve));assert.equal(bridge.destroyed,false);
  const chunks=[];runtime.stdout.on('data',chunk=>chunks.push(chunk));await new Promise(resolve=>setTimeout(resolve,30));assert.equal(Buffer.concat(chunks).equals(bytes),true);assert.equal(bridge.destroyed,true);assert.equal(bridge.writes.filter(value=>JSON.parse(value).op==='detach').length,1);
 }finally{f.close();}
});
test('terminal output backpressure does not time out a receipt buffered behind that output',async()=>{
 const f=await reconnectableSupervisorFixture({slowOutput:true,inputTimeoutMs:20}),{bridge,runtime}=f;try{
  const bytes=Buffer.alloc(16384,65);bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');runtime.stdin.write('first');await new Promise(resolve=>setImmediate(resolve));
  bridge.emit('data',JSON.stringify({op:'output',offset:0,data:bytes.toString('base64')})+'\n'+JSON.stringify({op:'input-accepted',sequence:1})+'\n'+JSON.stringify({op:'input-confirmed',sequence:1})+'\n');assert.equal(bridge.paused,true);await new Promise(resolve=>setTimeout(resolve,60));assert.equal(bridge.destroyed,false);
  runtime.stdout.resume();await new Promise(resolve=>setTimeout(resolve,30));runtime.stdin.write('second');await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(bridge.writes.map(value=>JSON.parse(value)).filter(frame=>frame.op==='input').map(frame=>frame.data),['first','second']);
 }finally{f.close();}
});
test('a genuinely missing original receipt still times out after output resumes',async()=>{
 const f=await reconnectableSupervisorFixture({slowOutput:true,inputTimeoutMs:20}),{bridge,runtime}=f;try{
  const bytes=Buffer.alloc(16384,65);bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');runtime.stdin.write('first');await new Promise(resolve=>setImmediate(resolve));bridge.emit('data',JSON.stringify({op:'output',offset:0,data:bytes.toString('base64')})+'\n');await new Promise(resolve=>setTimeout(resolve,40));assert.equal(bridge.destroyed,false);
  runtime.stdout.resume();await new Promise(resolve=>setTimeout(resolve,60));assert.equal(bridge.destroyed,true);assert.equal(bridge.writes.map(value=>JSON.parse(value)).some(frame=>frame.op==='ack'),false);
 }finally{f.close();}
});
test('reconnectable supervisor accepts coalesced output frames and acknowledges after delivery',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge}=f;
 const output={op:'output',offset:0,data:Buffer.alloc(16384,65).toString('base64')};
 bridge.emit('data',JSON.stringify({op:'attached',first:0,next:20*16384,exited:true})+'\n'+Array.from({length:20},(_,i)=>JSON.stringify({...output,offset:i*16384})+'\n').join('')+JSON.stringify({op:'exit',code:0,signal:null})+'\n');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.getOutputBytes(),20*16384);assert.equal(bridge.destroyed,false);assert.ok(bridge.writes.some(value=>JSON.parse(value).op==='ack'));
 bridge.emit('data',JSON.stringify({op:'output',data:'A'.repeat(256*1024)})+'\n'+JSON.stringify(output)+'\n');
 assert.equal(bridge.destroyed,true);assert.equal(f.getOutputBytes(),20*16384);f.close();
});
test('supervisor waits for original attachment and serializes input receipt confirmation',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{
  runtime.stdin.write('early');await new Promise(resolve=>setImmediate(resolve));assert.equal(bridge.writes.map(value=>JSON.parse(value)).some(frame=>frame.op==='input'),false);
  bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');await new Promise(resolve=>setImmediate(resolve));let inputs=bridge.writes.map(value=>JSON.parse(value)).filter(frame=>frame.op==='input');assert.deepEqual(inputs.map(frame=>frame.data),['early']);assert.equal(inputs[0].sequence,1);
  runtime.stdin.write('later');await new Promise(resolve=>setImmediate(resolve));assert.equal(bridge.writes.map(value=>JSON.parse(value)).filter(frame=>frame.op==='input').length,1);
  bridge.emit('data',JSON.stringify({op:'input-accepted',sequence:1})+'\n');assert.ok(bridge.writes.some(value=>JSON.parse(value).op==='input-observed'));bridge.emit('data',JSON.stringify({op:'input-confirmed',sequence:1})+'\n');await new Promise(resolve=>setImmediate(resolve));inputs=bridge.writes.map(value=>JSON.parse(value)).filter(frame=>frame.op==='input');assert.deepEqual(inputs.map(frame=>frame.data),['early','later']);assert.equal(inputs[1].sequence,2);
 }finally{f.close();}
});
test('normal terminal input waits for the original replay output',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{runtime.stdin.write('early');bridge.emit('data',JSON.stringify({op:'attached',first:0,next:3,inputReceipts:true})+'\n');await new Promise(resolve=>setImmediate(resolve));assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='input'),false);
  bridge.emit('data',JSON.stringify({op:'output',offset:0,data:Buffer.from('a').toString('base64')})+'\n');assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='input'),false);bridge.emit('data',JSON.stringify({op:'output',offset:1,data:Buffer.from('bc').toString('base64')})+'\n');await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(bridge.writes.map(value=>JSON.parse(value)).filter(frame=>frame.op==='input').map(frame=>frame.data),['early']);
 }finally{f.close();}
});
test('input waiting for a stalled original replay is reported unsent and is never dispatched',async()=>{
 const f=await reconnectableSupervisorFixture({inputTimeoutMs:20}),{bridge,runtime}=f;try{bridge.emit('data',JSON.stringify({op:'attached',first:0,next:3,inputReceipts:true})+'\n');runtime.stdin.write('original input');await new Promise(resolve=>setTimeout(resolve,60));assert.equal(bridge.destroyed,true);assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='input'),false);assert.match(f.getOutputText(),/input was not sent/i);assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='ack'),false);}finally{f.close();}
});
test('input waiting for a stalled original attachment is reported unsent',async()=>{
 const f=await reconnectableSupervisorFixture({inputTimeoutMs:20}),{bridge,runtime}=f;try{runtime.stdin.write('original input');await new Promise(resolve=>setTimeout(resolve,60));assert.equal(bridge.destroyed,true);assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='input'),false);assert.match(f.getOutputText(),/input was not sent/i);}finally{f.close();}
});
test('a full terminal input queue drops the partial sequence and rejects later input',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{
  runtime.stdin.write(Buffer.alloc(1024*1024,0x61));runtime.stdin.write('overflow');runtime.stdin.write('later');
  await new Promise(resolve=>setImmediate(resolve));assert.match(f.getOutputText(),/input queue is full/i);
  bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='input'),false);
 }finally{f.close();}
});
test('a confirmed input journal limit reports unsent input and permits the original exit acknowledgement',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{
  bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');runtime.stdin.write('first');runtime.stdin.write('queued');await new Promise(resolve=>setImmediate(resolve));
  bridge.emit('data',JSON.stringify({op:'input-rejected',sequence:1,reason:'capacity'})+'\n');runtime.stdin.write('later');bridge.emit('data',JSON.stringify({op:'exit',code:0,signal:null})+'\n');await new Promise(resolve=>setImmediate(resolve));
  const frames=bridge.writes.map(value=>JSON.parse(value));assert.deepEqual(frames.filter(frame=>frame.op==='input').map(frame=>frame.data),['first']);assert.equal(frames.filter(frame=>frame.op==='ack').length,1);assert.match(f.getOutputText(),/history is full.*not sent/i);assert.doesNotMatch(f.getOutputText(),/outcome is unknown/i);
 }finally{f.close();}
});
test('terminal input overflow still observes the already dispatched original input',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{
  bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');runtime.stdin.write('sent');
  await new Promise(resolve=>setImmediate(resolve));assert.equal(bridge.writes.map(value=>JSON.parse(value)).filter(frame=>frame.op==='input').length,1);
  runtime.stdin.write(Buffer.alloc(1024*1024,0x61));runtime.stdin.write('later');await new Promise(resolve=>setImmediate(resolve));
  bridge.emit('data',JSON.stringify({op:'input-accepted',sequence:1})+'\n');bridge.emit('data',JSON.stringify({op:'input-confirmed',sequence:1})+'\n');
  await new Promise(resolve=>setImmediate(resolve));const frames=bridge.writes.map(value=>JSON.parse(value));
  assert.deepEqual(frames.filter(frame=>frame.op==='input').map(frame=>frame.data),['sent']);assert.equal(frames.filter(frame=>frame.op==='input-observed').length,1);assert.match(f.getOutputText(),/input queue is full/i);
 }finally{f.close();}
});
test('original replay progress renews the unsent-input deadline',async()=>{
 const f=await reconnectableSupervisorFixture({inputTimeoutMs:100}),{bridge,runtime}=f;try{bridge.emit('data',JSON.stringify({op:'attached',first:0,next:3,inputReceipts:true})+'\n');runtime.stdin.write('original input');await new Promise(resolve=>setTimeout(resolve,60));bridge.emit('data',JSON.stringify({op:'output',offset:0,data:Buffer.from('a').toString('base64')})+'\n');await new Promise(resolve=>setTimeout(resolve,60));assert.equal(bridge.destroyed,false);bridge.emit('data',JSON.stringify({op:'output',offset:1,data:Buffer.from('bc').toString('base64')})+'\n');await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(bridge.writes.map(value=>JSON.parse(value)).filter(frame=>frame.op==='input').map(frame=>frame.data),['original input']);}finally{f.close();}
});
test('normal terminal input waits for the original replay gap warning',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{runtime.stdin.write('early');bridge.emit('data',JSON.stringify({op:'attached',first:3,next:3,inputReceipts:true})+'\n');await new Promise(resolve=>setImmediate(resolve));assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='input'),false);bridge.emit('data',JSON.stringify({op:'gap',droppedBytes:3})+'\n');await new Promise(resolve=>setImmediate(resolve));assert.ok(f.getOutputBytes()>0);assert.deepEqual(bridge.writes.map(value=>JSON.parse(value)).filter(frame=>frame.op==='input').map(frame=>frame.data),['early']);
 }finally{f.close();}
});
test('outer input EOF waits for the original queued input receipt before detaching',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{
  runtime.stdin.end('last input');await new Promise(resolve=>setImmediate(resolve));assert.equal(bridge.destroyed,false);assert.equal(bridge.writes.map(value=>JSON.parse(value)).some(frame=>frame.op==='input'),false);
  bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');await new Promise(resolve=>setImmediate(resolve));assert.equal(bridge.writes.map(value=>JSON.parse(value)).find(frame=>frame.op==='input')?.data,'last input');assert.equal(bridge.destroyed,false);
  bridge.emit('data',JSON.stringify({op:'input-accepted',sequence:1})+'\n');assert.equal(bridge.destroyed,false);bridge.emit('data',JSON.stringify({op:'input-confirmed',sequence:1})+'\n');await new Promise(resolve=>setImmediate(resolve));assert.equal(bridge.destroyed,true);
 }finally{f.close();}
});
test('outer input EOF drains every queued event in order before one orderly detach',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{
  bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');runtime.stdin.write('first');runtime.stdin.end('second');await new Promise(resolve=>setImmediate(resolve));
  bridge.emit('data',JSON.stringify({op:'input-accepted',sequence:1})+'\n'+JSON.stringify({op:'input-confirmed',sequence:1})+'\n');assert.equal(bridge.destroyed,false);assert.deepEqual(bridge.writes.map(value=>JSON.parse(value)).filter(frame=>frame.op==='input').map(frame=>frame.data),['first','second']);
  bridge.emit('data',JSON.stringify({op:'input-accepted',sequence:2})+'\n'+JSON.stringify({op:'input-confirmed',sequence:2})+'\n');await new Promise(resolve=>setImmediate(resolve));assert.equal(bridge.destroyed,true);assert.equal(bridge.writes.map(value=>JSON.parse(value)).filter(frame=>frame.op==='detach').length,1);
 }finally{f.close();}
});
test('an unconfirmed original exit stops terminal controls without acknowledging',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{
  Object.defineProperty(runtime.stdout,'columns',{value:100,configurable:true});Object.defineProperty(runtime.stdout,'rows',{value:30,configurable:true});
  bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n'+JSON.stringify({op:'exit',code:7,signal:null,recoveryError:'output setup failed'})+'\n');
  runtime.stdin.write('late input');runtime.stdout.emit('resize');await new Promise(resolve=>setImmediate(resolve));const operations=bridge.writes.map(value=>JSON.parse(value).op);
  assert.equal(operations.includes('input'),false);assert.equal(operations.includes('resize'),false);assert.equal(operations.includes('ack'),false);assert.match(f.getOutputText(),/recovery is unconfirmed/i);
 }finally{f.close();}
});
for(const recoveryError of ['',null,false])test(`supervisor retains an original exit with recovery failure ${String(recoveryError)}`,async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge}=f;try{
  bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n'+JSON.stringify({op:'exit',code:0,signal:null,recoveryError})+'\n');
  await new Promise(resolve=>setImmediate(resolve));assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='ack'),false);assert.match(f.getOutputText(),/recovery is unconfirmed/i);
 }finally{f.close();}
});
test('supervisor never acknowledges incomplete original exit records',async()=>{
 for(const exit of [{},{code:null,signal:null},{code:-1,signal:null},{code:0,signal:'SIGTERM'},{code:null,signal:'invalid'},{code:0,signal:null,unknownSignal:9}]){
  const f=await reconnectableSupervisorFixture(),{bridge}=f;try{
   bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n'+JSON.stringify({op:'exit',...exit})+'\n');await new Promise(resolve=>setImmediate(resolve));
   assert.equal(bridge.writes.some(value=>JSON.parse(value).op==='ack'),false);assert.match(f.getOutputText(),/recovery is unconfirmed/i);
  }finally{f.close();}
 }
});
test('a late input receipt cannot acknowledge an unconfirmed original exit',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{
  bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');runtime.stdin.write('original');await new Promise(resolve=>setImmediate(resolve));
  bridge.emit('data',JSON.stringify({op:'exit',code:7,signal:null,recoveryError:'output setup failed'})+'\n'+JSON.stringify({op:'input-accepted',sequence:1})+'\n'+JSON.stringify({op:'input-confirmed',sequence:1})+'\n');runtime.stdin.write('late');await new Promise(resolve=>setImmediate(resolve));
  const frames=bridge.writes.map(value=>JSON.parse(value));assert.deepEqual(frames.filter(frame=>frame.op==='input').map(frame=>frame.data),['original']);assert.equal(frames.some(frame=>frame.op==='ack'),false);assert.match(f.getOutputText(),/recovery is unconfirmed/i);
 }finally{f.close();}
});
test('supervisor cannot retire a task while its original input receipt remains unconfirmed',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{
  bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');runtime.stdin.write('command');await new Promise(resolve=>setImmediate(resolve));bridge.emit('data',JSON.stringify({op:'exit',code:0,signal:null})+'\n');runtime.stdin.write('after exit');await new Promise(resolve=>setImmediate(resolve));assert.equal(bridge.writes.map(value=>JSON.parse(value)).some(frame=>frame.op==='ack'),false);assert.deepEqual(bridge.writes.map(value=>JSON.parse(value)).filter(frame=>frame.op==='input').map(frame=>frame.data),['command']);
  bridge.emit('data',JSON.stringify({op:'input-accepted',sequence:1})+'\n'+JSON.stringify({op:'input-confirmed',sequence:1})+'\n');await new Promise(resolve=>setImmediate(resolve));assert.equal(bridge.writes.map(value=>JSON.parse(value)).filter(frame=>frame.op==='ack').length,1);
 }finally{f.close();}
});
test('a mismatched supervisor input receipt retains the original task without replay',async()=>{
 const f=await reconnectableSupervisorFixture(),{bridge,runtime}=f;try{
  bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');runtime.stdin.write('first');runtime.stdin.write('second');await new Promise(resolve=>setImmediate(resolve));bridge.emit('data',JSON.stringify({op:'input-accepted',sequence:2})+'\n');assert.equal(bridge.destroyed,true);assert.deepEqual(bridge.writes.map(value=>JSON.parse(value)).filter(frame=>frame.op==='input').map(frame=>frame.data),['first']);assert.equal(bridge.writes.map(value=>JSON.parse(value)).some(frame=>frame.op==='ack'),false);
 }finally{f.close();}
});
test('reconnectable supervisor never acknowledges missing or reordered output',async()=>{
 const cases=[
  [{op:'attached',first:0,next:3,exited:true},{op:'exit',code:0}],
  [{op:'attached',first:0,next:3,exited:true},{op:'exit',code:0},{op:'output',offset:0,data:Buffer.from('abc').toString('base64')}],
  [{op:'attached',first:0,next:3,exited:true},{op:'output',offset:1,data:Buffer.from('abc').toString('base64')},{op:'exit',code:0}],
  [{op:'attached',first:0,next:3,exited:true},{op:'output',offset:0,data:Buffer.from('abc').toString('base64')},{op:'output',offset:0,data:Buffer.from('abc').toString('base64')},{op:'exit',code:0}],
  [{op:'attached',first:3,next:6,exited:true},{op:'gap',droppedBytes:3},{op:'output',offset:3,data:Buffer.from('abc').toString('base64')},{op:'exit',code:0}],
 ];
 for(const frames of cases){const f=await reconnectableSupervisorFixture();f.bridge.emit('data',frames.map(frame=>JSON.stringify(frame)+'\n').join(''));await new Promise(resolve=>setImmediate(resolve));assert.equal(f.bridge.writes.some(value=>JSON.parse(value).op==='ack'),false);f.close();}
});
test('reconnectable supervisor retains the original task on invalid output frames',async()=>{
 for(const frame of [null,[],{op:'output'},{op:'output',data:12},{op:'output',data:'invalid!'}]){
  const f=await reconnectableSupervisorFixture();
  assert.doesNotThrow(()=>f.bridge.emit('data',JSON.stringify(frame)+'\n'+JSON.stringify({op:'exit',code:0})+'\n'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.bridge.destroyed,true);assert.equal(f.getOutputBytes(),0);assert.equal(f.bridge.writes.some(value=>JSON.parse(value).op==='ack'),false);f.close();
 }
});
test('reconnectable supervisor stops sending input and acknowledgements after bridge EOF',async()=>{
 const f=await reconnectableSupervisorFixture();
 f.bridge.emit('data',JSON.stringify({op:'attached',first:0,next:0,exited:false})+'\n');
 f.bridge.emit('end');
 f.runtime.stdin.write('must not reach the original task');
 f.bridge.emit('data',JSON.stringify({op:'exit',code:0})+'\n');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.bridge.destroyed,true);
 assert.deepEqual(f.bridge.writes.map(value=>JSON.parse(value).op),['attach']);
 f.close();
});
async function fixture(t) {
 const base=await realpath(await mkdtemp(join(tmpdir(),'ynx-cpp-supervisor-'))),workspace=join(base,'workspace'),profile=join(base,'profile'),projectId=randomUUID();
 await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});let retain=false;t.after(()=>retain?undefined:rm(base,{recursive:true,force:true}));
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile};
 return {env,workspace,profile,journal:createCppTaskIntent(env),retain:()=>{retain=true;}};
}
function wrap(f,command,args,extraEnv={},hookOptions={}) {
 const proto={getResolvedCommand(){return{command,args,options:{cwd:f.workspace,env:{...process.env,...extraEnv}}};},getCommand(_type,value){return [value.command,...value.args].join(' ');}};
 install(proto,{env:f.env,node:process.execPath,script:supervisor,ptyEntry:require.resolve('node-pty'),...hookOptions});const request=randomUUID();f.journal.prepare(request);
 const config={__ynxCppSupervision:1,__ynxExecutionRequest:request,_scope:pathToFileURL(f.workspace).toString()};return {request,wrapped:proto.getResolvedCommand(config),display:proto.getCommand('process',proto.getResolvedCommand(config))};
}
function launch(wrapped,options={}) {
 const child=spawn(wrapped.command,wrapped.args,{...wrapped.options,stdio:['pipe','pipe','pipe'],...options});let out='',err='';child.stdout?.on('data',b=>out+=b);child.stderr?.on('data',b=>err+=b);
 const done=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal,out,err}));});return{child,done};
}
test('product C/C++ build does not pass loader injection variables into the original supervisor',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const f=await fixture(t),source=join(f.workspace,'injection.c'),library=join(f.workspace,'injection.dylib');
 await writeFile(source,'#include <unistd.h>\n__attribute__((constructor)) static void notice(void){write(2,"INJECTED\\n",9);}\n');
 const sdk=await realpath('/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk'),build=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-dynamiclib','-isysroot',sdk,source,'-o',library],{encoding:'utf8'});assert.equal(build.status,0,build.stderr);
 const proto={getResolvedCommand(){return{command:'/usr/bin/true',args:[],options:{cwd:f.workspace,env:{...process.env,DYLD_INSERT_LIBRARIES:library,PYTHONPATH:f.workspace,CPP_TEST:'retained'}}};},getCommand(_type,value){return value.command;}};
 install(proto,{env:f.env,node:process.execPath,script:supervisor,ptyEntry:require.resolve('node-pty'),platform:'darwin'});const request=randomUUID();f.journal.prepare(request);
 const config={type:'ynx-cpp-build-v1',__ynxCppSupervision:1,__ynxExecutionRequest:request,_scope:pathToFileURL(f.workspace).toString()},wrapped=proto.getResolvedCommand(config);
 assert.equal(wrapped.options.env.DYLD_INSERT_LIBRARIES,undefined);assert.equal(wrapped.options.env.PYTHONPATH,undefined);assert.equal(wrapped.options.env.CPP_TEST,'retained');
 const result=await launch(wrapped).done;assert.equal(result.code,0,result.err);assert.doesNotMatch(result.err,/INJECTED/);
});
test('user-defined supervised tasks retain their requested loader and Python environment',async t=>{
 const f=await fixture(t),expected={DYLD_INSERT_LIBRARIES:'/user/chosen/library',PYTHONPATH:'/user/chosen/python'};
 const {wrapped}=wrap(f,'/usr/bin/true',[],expected,{platform:'darwin'});
 assert.equal(wrapped.options.env.DYLD_INSERT_LIBRARIES,expected.DYLD_INSERT_LIBRARIES);assert.equal(wrapped.options.env.PYTHONPATH,expected.PYTHONPATH);
});
test('an unauthenticated liveness peer cannot close the original backend connection',{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t),root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}const ipc=await mkdtemp(join(root,'13572468-'));t.after(()=>rm(ipc,{recursive:true,force:true}));
 const lease=await require('../../ynx-workbench/lib/cpp-task-liveness.js').createBackendLiveness(f.journal,ipc);t.after(()=>lease.close());
 const intruder=net.createConnection(lease.socket);await new Promise(resolve=>intruder.once('connect',resolve));
 const original=net.createConnection(lease.socket);await new Promise(resolve=>original.once('connect',resolve));original.write(lease.token+'\n');await new Promise(resolve=>original.once('data',resolve));
 intruder.write('bad\n');await new Promise(resolve=>intruder.once('close',resolve));assert.equal(original.destroyed,false);original.destroy();
});
test('a real PTY task survives a liveness listener failure and reconnects to the original process',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const f=await fixture(t),root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
 const ipc=await mkdtemp(join(root,'91827364-'));let success=false;t.after(()=>success?rm(ipc,{recursive:true,force:true}):undefined);f.env.TMPDIR=ipc;
 let server;const create=net.createServer;let liveness;
 try{net.createServer=function(...args){return server=create.apply(this,args);};liveness=await require('../../ynx-workbench/lib/cpp-task-liveness.js').createBackendLiveness(f.journal,ipc);}finally{net.createServer=create;}
 const calls=join(f.workspace,'calls'),pidFile=join(f.workspace,'target-pid'),target=`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(calls)},'x');fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));process.stdout.write('ORIGINAL_READY\\n');process.stdin.on('data',v=>{if(v.toString().includes('resume'))process.stdout.write('ORIGINAL_RESUMED\\n',()=>process.exit(0))});setTimeout(()=>process.exit(9),20000).unref();`;
 const {request,wrapped}=wrap(f,process.execPath,['-e',target],{},{liveness}),run=launch(wrapped);
 const waitFor=async check=>{const deadline=Date.now()+10000;for(;;){const result=await check();if(result)return result;if(Date.now()>deadline)throw Error('Timed out waiting for liveness recovery');await new Promise(resolve=>setTimeout(resolve,25));}};
 const emitter=()=>{const listeners=new Set();return{event:fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};},fire:value=>{for(const fn of listeners)fn(value);},dispose:()=>listeners.clear()};};
 let output='',view;
 try{
  await waitFor(()=>f.journal.listTerminals().find(value=>value.request===request));
  const targetPid=await waitFor(async()=>{try{return Number(await readFile(pidFile,'utf8'))||false;}catch(error){if(error.code==='ENOENT')return false;throw error;}});
  server.emit('error',Error('injected liveness failure'));assert.throws(()=>f.journal.assertClear(),/unresolved/);
  const control=f.journal.listTerminals().find(value=>value.request===request),vscode={EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>output+=value);return{show(){pty.open({columns:80,rows:24});}};}}};
  view=require('../../../native/ynx-cpp/src/cpp-terminal-recovery.cjs').createRecoveredTerminal(vscode,createCppTaskIntent(f.env),control);
  await waitFor(()=>output.includes('ORIGINAL_READY'));process.kill(targetPid,0);view.pty.handleInput('resume\n');await waitFor(()=>view.ended);assert.match(output,/ORIGINAL_RESUMED/);assert.equal(await readFile(calls,'utf8'),'x');
  assert.equal(await view.acknowledge(),true);await waitFor(()=>f.journal.listTerminals().length===0);view.pty.close();const ended=await run.done;assert.equal(ended.code,0,ended.err);f.journal.assertClear();success=true;
 }finally{liveness.close();if(!success){f.retain();view?.pty.close();}}
});
test('Windows process tasks use the original owner proxy without leaking its capability to command arguments',async t=>{
 const f=await fixture(t),proxy=require.resolve('../../ynx-workbench/lib/cpp-windows-task-proxy.cjs'),request=randomUUID(),ownerPipe='ynx-cpp-'+'a'.repeat(48),capability='b'.repeat(64);
 const env={...f.env,YNX_CPP_OWNER_PIPE:ownerPipe,YNX_CPP_OWNER_CAPABILITY:capability},base={command:'/usr/bin/true',args:['value'],options:{cwd:f.workspace,env:{node_options:'--trace-warnings',ynx_cpp_owner_capability:'untrusted',YNX_WINDOWS_TASK_PIPE:'10',ynx_windows_project_pipe:'9',KEEP:'ok'}}};
 const proto={getResolvedCommand(){return base;},getCommand(_type,value){return[value.command,...value.args].join(' ');}};install(proto,{env,node:process.execPath,windowsProxy:proxy,platform:'win32'});
 const wrapped=proto.getResolvedCommand({__ynxCppSupervision:1,__ynxExecutionRequest:request,_scope:pathToFileURL(f.workspace).toString()});assert.equal(wrapped.args[0],proxy);assert.equal(wrapped.args[2],request);assert.equal(wrapped.args[3],base.command);assert.equal(wrapped.options.env.YNX_CPP_OWNER_CAPABILITY,capability);assert.equal(wrapped.options.env.ynx_cpp_owner_capability,undefined);assert.equal(wrapped.options.env.YNX_WINDOWS_TASK_PIPE,undefined);assert.equal(wrapped.options.env.ynx_windows_project_pipe,undefined);assert.equal(wrapped.options.env.node_options,undefined);assert.equal(JSON.parse(wrapped.options.env[wrapped.args[1]]).node.node_options,'--trace-warnings');assert.equal(wrapped.args.join(' ').includes(capability),false);assert.equal(proto.getCommand('process',wrapped),'/usr/bin/true value');
});
test('Windows cancellation targets the original owner once and waits for its exit',async()=>{
 const request=randomUUID();let listener,kills=0,calls=0,closed=false;const proto={kill(){kills++;},get process(){return{onClose(fn){listener=fn;return{dispose(){}};}};}};
 installCancellation(proto,{platform:'win32',channel:{async call(frame){calls++;assert.deepEqual(frame,{op:'cancel',request});return{op:'control-accepted',request};}},timeoutMs:1000});const task=Object.create(proto);task.options={config:{__ynxCppSupervision:1,__ynxExecutionRequest:request}};const first=task.kill(),second=task.kill();assert.equal(first,second);await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);first.then(()=>closed=true);await new Promise(resolve=>setImmediate(resolve));assert.equal(closed,false);listener();await first;assert.equal(kills,0);
});
test('unconfirmed Windows cancellation is not resent and late original exit reconciles it',async()=>{
 const request=randomUUID(),failure=Error('cancel reply lost');let listener,calls=0;
 const proto={kill(){throw Error('unexpected original cancellation');},get process(){return{onClose(fn){listener=fn;return{dispose(){}};}};}};
 installCancellation(proto,{platform:'win32',channel:{async call(){calls++;throw failure;}},timeoutMs:1000});const task=Object.create(proto);task.options={config:{__ynxCppSupervision:1,__ynxExecutionRequest:request}};
 const first=task.kill();await assert.rejects(first,error=>error===failure);const second=task.kill();assert.equal(second,first);await assert.rejects(second,error=>error===failure);assert.equal(calls,1);
 listener();await task.kill();assert.equal(calls,1);
});
test('unconfirmed cancellation timeout retains the original request until its own close',async()=>{
 const request=randomUUID();let listener,calls=0;const proto={kill(){},get process(){return{onClose(fn){listener=fn;return{dispose(){}};}};}};
 installCancellation(proto,{platform:'win32',channel:{async call(){calls++;return{op:'control-accepted',request};}},timeoutMs:10});const task=Object.create(proto);task.options={config:{__ynxCppSupervision:1,__ynxExecutionRequest:request}};
 const first=task.kill();await assert.rejects(first,/not confirmed/);assert.equal(task.kill(),first);await assert.rejects(task.kill(),/not confirmed/);assert.equal(calls,1);listener();await task.kill();assert.equal(calls,1);
});
test('a late unsent cancellation failure cannot restart dispatch after timeout',async()=>{
 const request=randomUUID();let listener,calls=0,rejectCall;const proto={kill(){},get process(){return{onClose(fn){listener=fn;return{dispose(){}};}};}};
 installCancellation(proto,{platform:'win32',channel:{call(){calls++;return new Promise((_,reject)=>{rejectCall=reject;});}},timeoutMs:10});const task=Object.create(proto);task.options={config:{__ynxCppSupervision:1,__ynxExecutionRequest:request}};
 const first=task.kill();await assert.rejects(first,/not confirmed/);rejectCall(Object.assign(Error('late connection failure'),{sent:false}));await new Promise(resolve=>setTimeout(resolve,120));assert.equal(calls,1);assert.equal(task.kill(),first);listener();await task.kill();
});
test('an old process exit cannot confirm cancellation after the task request changes',async()=>{
 const request=randomUUID(),failure=Error('cancel reply lost');let listener,calls=0;const proto={kill(){},get process(){return{onClose(fn){listener=fn;return{dispose(){}};}};}};
 installCancellation(proto,{platform:'win32',channel:{async call(){calls++;throw failure;}},timeoutMs:1000});const task=Object.create(proto);task.options={config:{__ynxCppSupervision:1,__ynxExecutionRequest:request}};
 const first=task.kill();await assert.rejects(first,error=>error===failure);task.options.config.__ynxExecutionRequest=randomUUID();listener();await assert.rejects(task.kill(),/identity changed/);task.options.config.__ynxCppSupervision=0;await assert.rejects(task.kill(),/identity changed/);assert.equal(calls,1);
});
test('falsy cancellation failures stay rejected and are never resent',async()=>{
 for(const failure of [null,undefined,false]){const request=randomUUID();let calls=0,listener;const proto={kill(){},get process(){return{onClose(fn){listener=fn;return{dispose(){}};}};}};
  installCancellation(proto,{platform:'win32',channel:{async call(){calls++;throw failure;}},timeoutMs:1000});const task=Object.create(proto);task.options={config:{__ynxCppSupervision:1,__ynxExecutionRequest:request}};
  const first=task.kill(),outcome=await first.then(()=>({ok:true}),error=>({error}));assert.equal(outcome.error,failure);assert.equal(task.kill(),first);assert.equal(calls,1);listener();await task.kill();
 }
});
test('Windows shell proxy retains Theia\'s exact quoted command line',async t=>{
 const f=await fixture(t),proxy=require.resolve('../../ynx-workbench/lib/cpp-windows-task-proxy.cjs'),request=randomUUID(),env={...f.env,YNX_CPP_OWNER_PIPE:'ynx-cpp-'+'a'.repeat(48),YNX_CPP_OWNER_CAPABILITY:'b'.repeat(64)},commandLine='/s /c "node -p process.argv 1 2 "  3""';
 const base={command:'/usr/bin/true',args:['/s','/c','node -p'],commandLine,options:{cwd:f.workspace,env:{}}},proto={getResolvedCommand(){return base;},getCommand(_type,value){return value.commandLine;}};install(proto,{env,node:process.execPath,windowsProxy:proxy,platform:'win32'});
 const wrapped=proto.getResolvedCommand({__ynxCppSupervision:1,__ynxExecutionRequest:request,_scope:pathToFileURL(f.workspace).toString()});assert.equal(JSON.parse(wrapped.options.env[wrapped.args[1]]).commandLine,commandLine);assert.equal(proto.getCommand('shell',wrapped),commandLine);
});
test('supervisor preserves command, task environment, input, output and exit result',async t=>{
 const f=await fixture(t),preload=join(f.workspace,'preload.cjs'),count=join(f.workspace,'preload-count');await writeFile(preload,`require('node:fs').appendFileSync(${JSON.stringify(count)},'x');`);
 const code=`process.stdout.write(process.env.CPP_TEST+'|');process.stdin.once('data',v=>{process.stdout.write(v);process.exitCode=7;});`,originalArgs=['-e',code];
 const {request,wrapped,display}=wrap(f,process.execPath,originalArgs,{CPP_TEST:'bound',NODE_OPTIONS:'--require '+preload});
 assert.equal(display,[process.execPath,...originalArgs].join(' '));assert.equal(wrapped.options.env.NODE_OPTIONS,undefined);
 const run=launch(wrapped);run.child.stdin.end('input');const result=await run.done;assert.equal(result.code,7,result.err);assert.equal(result.out,'bound|input');assert.equal(await readFile(count,'utf8'),'x');f.journal.assertClear();
 const history=JSON.parse(await readFile(join(f.profile,'ynx-cpp-task-intent-v1','history',request+'.json'),'utf8'));assert.equal(history.outcome,'ended');assert.deepEqual(history.exit,{code:7,signal:null});
});
test('cold process observes only a retired original supervisor completion',async t=>{
 const f=await fixture(t),{request,wrapped}=wrap(f,'/usr/bin/true',[]);
 assert.deepEqual(f.journal.inspectSupervisedCompletion(request),{status:'unknown'});
 const run=launch(wrapped);run.child.stdin.end();const result=await run.done;assert.equal(result.code,0,result.err);
 const modulePath=require.resolve('../../../native/ynx-cpp/src/cpp-task-intent.cjs');
 const script="const j=require(process.argv[1]).createCppTaskIntent(JSON.parse(process.argv[2]));process.stdout.write(JSON.stringify(j.inspectSupervisedCompletion(process.argv[3])));";
 const cold=spawnSync(process.execPath,['-e',script,modulePath,JSON.stringify(f.env),request],{encoding:'utf8'});
 assert.equal(cold.status,0,cold.stderr);assert.deepEqual(JSON.parse(cold.stdout),{status:'ended',request,exit:{code:0,signal:null}});
 const old=randomUUID();f.journal.prepare(old);assert.equal(f.journal.finish(old),true);assert.deepEqual(f.journal.inspectSupervisedCompletion(old),{status:'unknown'});
 const owner=join(f.profile,'ynx-cpp-task-intent-v1','retired',request,'supervisor','owner.json'),value=JSON.parse(await readFile(owner,'utf8'));value.request=randomUUID();await writeFile(owner,JSON.stringify(value));
 assert.throws(()=>f.journal.inspectSupervisedCompletion(request),/identity differs/);
});
test('completion observation does not create an absent task journal',async t=>{
 const f=await fixture(t),path=join(f.profile,'ynx-cpp-task-intent-v1');
 assert.deepEqual(f.journal.inspectSupervisedCompletion(randomUUID()),{status:'unknown'});
 await assert.rejects(lstat(path),{code:'ENOENT'});
});
test('local PTY owner relays normal input and retires only after output acknowledgement',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const f=await fixture(t),root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
 const ipc=await mkdtemp(join(root,'87654321-'));t.after(()=>rm(ipc,{recursive:true,force:true}));f.env.TMPDIR=ipc;
 const liveness=await require('../../ynx-workbench/lib/cpp-task-liveness.js').createBackendLiveness(f.journal,ipc);
 const {request,wrapped}=wrap(f,process.execPath,['-e',`process.stdout.write('READY\\n');process.stdin.once('data',()=>{process.stdout.write('DONE\\n');process.exit(3)});`],{},{liveness});const run=launch(wrapped);
 try{
  await new Promise((resolve,reject)=>{let text='';const timer=setTimeout(()=>reject(Error('supervised PTY not ready')),10000);run.child.stdout.on('data',chunk=>{text+=chunk;if(text.includes('READY')){clearTimeout(timer);resolve();}});});
  assert.equal(f.journal.listTerminals().length,1);run.child.stdin.write('go\n');const result=await run.done;assert.equal(result.code,3,result.err);assert.match(result.out,/DONE/);f.journal.assertClear();assert.deepEqual(f.journal.listTerminals(),[]);
  assert.deepEqual(JSON.parse(await readFile(join(f.profile,'ynx-cpp-task-intent-v1','history',request+'.json'),'utf8')).exit,{code:3,signal:null});
  const journalRoot=join(f.profile,'ynx-cpp-task-intent-v1'),inputPath=join(journalRoot,'terminal-input',request),inputs=await readdir(inputPath);assert.deepEqual(inputs,['events.log']);assert.match(await readFile(join(inputPath,'events.log'),'utf8'),/^I ([a-f0-9-]{36})\nC \1\n$/);
 }finally{if(run.child.exitCode===null&&run.child.signalCode===null){run.child.kill('SIGTERM');await run.done;}liveness.close();}
});
test('supervised native compiler and executable perform a fresh build and run',{skip:process.platform==='win32'},async t=>{
 const f=await fixture(t),source=join(f.workspace,'hello.cpp'),binary=join(f.workspace,'hello');await writeFile(source,'#include <stdio.h>\nint main(){puts("supervised native 42");return 0;}\n');
 const compiler=process.platform==='darwin'?'/Library/Developer/CommandLineTools/usr/bin/clang++':'/usr/bin/c++';
 const build=launch(wrap(f,compiler,[...(process.platform==='darwin'?['-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk']:[]),source,'-o',binary],process.platform==='darwin'?{DEVELOPER_DIR:'/Library/Developer/CommandLineTools'}:{}).wrapped);build.child.stdin.end();const built=await build.done;assert.equal(built.code,0,built.err);f.journal.assertClear();
 const run=launch(wrap(f,binary,[]).wrapped);run.child.stdin.end();const result=await run.done;assert.equal(result.code,0,result.err);assert.match(result.out,/supervised native 42/);f.journal.assertClear();
});
test('original supervisor preserves descriptor-bound compiler output through a real PTY',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const f=await fixture(t),helper=join(f.workspace,'output-helper'),source=join(f.workspace,'source.cpp'),outputDir=join(f.workspace,'output');
 const {buildProcessHelper,verifyProcessHelper}=await import('./process-helper-build.mjs');
 const helperSource=fileURLToPath(new URL('../../ynx-workbench/native/cpp-output-fd.c',import.meta.url));
 await buildProcessHelper({source:helperSource,output:helper});await verifyProcessHelper({source:helperSource,output:helper});
 await mkdir(outputDir,{mode:0o700});await writeFile(source,'int main(){return 0;}\n');const identity=await lstat(outputDir,{bigint:true});
 const compiler='/Library/Developer/CommandLineTools/usr/bin/clang++',sdk='/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk';
 const {request,wrapped}=wrap(f,helper,[outputDir,String(identity.dev),String(identity.ino),compiler,'-isysroot',sdk,source,'-o',join(outputDir,'program')]);
 const pty=require('node-pty'),terminal=pty.spawn(wrapped.command,wrapped.args,{...wrapped.options,name:'xterm-256color',cols:80,rows:24});let output='';
 terminal.onData(value=>{output+=value;});const exited=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{terminal.kill();reject(Error('supervised build timed out'));},15000);terminal.onExit(value=>{clearTimeout(timer);resolve(value);});});
 assert.equal(exited.exitCode,0,output);assert.ok((await readFile(join(outputDir,'program'))).length>0);
 assert.deepEqual(createCppTaskIntent(f.env).inspectSupervisedCompletion(request),{status:'ended',request,exit:{code:0,signal:null}});
 const blockedDir=join(f.workspace,'blocked'),sentinel=join(f.workspace,'sentinel');await mkdir(blockedDir,{mode:0o700});await writeFile(sentinel,'KEEP');await symlink(sentinel,join(blockedDir,'program'));
 const blockedIdentity=await lstat(blockedDir,{bigint:true}),blocked=wrap(f,helper,[blockedDir,String(blockedIdentity.dev),String(blockedIdentity.ino),compiler,'-isysroot',sdk,source,'-o',join(blockedDir,'program')]);
 const blockedPty=pty.spawn(blocked.wrapped.command,blocked.wrapped.args,{...blocked.wrapped.options,name:'xterm-256color',cols:80,rows:24});blockedPty.onData(()=>{});
 const blockedExit=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{blockedPty.kill();reject(Error('blocked build timed out'));},15000);blockedPty.onExit(value=>{clearTimeout(timer);resolve(value);});});
 assert.equal(blockedExit.exitCode,125);assert.equal(await readFile(sentinel,'utf8'),'KEEP');
 assert.deepEqual(createCppTaskIntent(f.env).inspectSupervisedCompletion(blocked.request),{status:'ended',request:blocked.request,exit:{code:125,signal:null}});
 const missing=wrap(f,join(f.workspace,'missing-helper'),[]),missingPty=pty.spawn(missing.wrapped.command,missing.wrapped.args,{...missing.wrapped.options,name:'xterm-256color',cols:80,rows:24});missingPty.onData(()=>{});
 const missingExit=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{missingPty.kill();reject(Error('missing helper timed out'));},15000);missingPty.onExit(value=>{clearTimeout(timer);resolve(value);});});
 assert.notEqual(missingExit.exitCode,0);assert.deepEqual(createCppTaskIntent(f.env).inspectSupervisedCompletion(missing.request),{status:'unknown'});
});
test('the actual Theia shell resolver preserves argument quoting and the visible command',{skip:process.platform==='win32'},async t=>{
 require('reflect-metadata');const {ProcessTaskRunner}=require('@theia/task/lib/node/process/process-task-runner'),f=await fixture(t),request=randomUUID();f.journal.prepare(request);
 install(ProcessTaskRunner.prototype,{env:f.env,node:process.execPath,script:supervisor});const runner=new ProcessTaskRunner();
 const config={type:'shell',executionType:'shell',command:'printf',args:['%s','hello with space'],options:{cwd:f.workspace,shell:{executable:'/bin/bash'}},_scope:pathToFileURL(f.workspace).toString(),__ynxExecutionRequest:request,__ynxCppSupervision:1};
 const resolved=runner.getResolvedCommand(config);assert.doesNotMatch(runner.getCommand('shell',resolved),/cpp-task-supervisor/);
 const {shell,...spawnOptions}=resolved.options;const run=launch({...resolved,options:spawnOptions});run.child.stdin.end();const result=await run.done;assert.equal(result.code,0,result.err);assert.equal(result.out,'hello with space');f.journal.assertClear();
});
test('supervised task runs under the local sandbox with the host Node closure',{skip:process.platform!=='darwin'},async t=>{
 const {localProjectContext,localWorkbenchEnvironment,localWorkbenchSandboxPolicy}=await import('../../../desktop/local-workbench.mjs');
 const base=await realpath(await mkdtemp(join(tmpdir(),'ynx-cpp-supervisor-sandbox-'))),workspace=join(base,'project');await mkdir(workspace,{mode:0o700});t.after(()=>rm(base,{recursive:true,force:true}));
 const context=await localProjectContext({supportRoot:join(base,'support'),projectDirectory:workspace}),worker=join(workspace,'cpp-task-supervisor.cjs'),intent=join(workspace,'cpp-task-intent.cjs');
 const ipcRoot=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(ipcRoot,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}context.ipcTemporary=await mkdtemp(join(ipcRoot,'1234abcd-'));t.after(()=>rm(context.ipcTemporary,{recursive:true,force:true}));
 await writeFile(worker,await readFile(supervisor));await writeFile(intent,await readFile(require.resolve('../../../native/ynx-cpp/src/cpp-task-intent.cjs')));await cp(require.resolve('../../ynx-workbench/lib/cpp-pty-owner.cjs'),join(workspace,'cpp-pty-owner.cjs'));
 const packageRoot=dirname(dirname(require.resolve('node-pty'))),ptyRuntime=join(workspace,'pty-runtime'),ptyRoot=join(ptyRuntime,'node_modules/node-pty');await mkdir(ptyRoot,{recursive:true});await cp(join(packageRoot,'lib'),join(ptyRoot,'lib'),{recursive:true});await cp(join(packageRoot,'package.json'),join(ptyRoot,'package.json'));await cp(join(packageRoot,'prebuilds',process.platform+'-'+process.arch),join(ptyRoot,'prebuilds',process.platform+'-'+process.arch),{recursive:true});await cp(join(packageRoot,'prebuilds',process.platform+'-'+process.arch),join(ptyRuntime,'lib/prebuilds',process.platform+'-'+process.arch),{recursive:true});await cp(new URL('../package-lock.json',import.meta.url),join(ptyRuntime,'package-lock.json'));await (await import('./stage-cpp-pty-runtime.mjs')).stageCppPtyRuntime(ptyRuntime);
 const runtimeRoot=process.execPath.startsWith('/opt/homebrew/')?'/opt/homebrew':process.execPath.startsWith('/usr/local/Cellar/')?'/usr/local':dirname(dirname(process.execPath));
 const input={node:process.execPath,lockHelper:'/usr/bin/true',runtime:{root:runtimeRoot},context,plugins:workspace,port:43872},env=localWorkbenchEnvironment(input),policy=localWorkbenchSandboxPolicy(input),journal=createCppTaskIntent(env),request=randomUUID();journal.prepare(request);
 const liveness=await require('../../ynx-workbench/lib/cpp-task-liveness.js').createBackendLiveness(journal,context.ipcTemporary);t.after(()=>liveness.close());const proto={getResolvedCommand(){return{command:'/usr/bin/true',args:[],options:{cwd:workspace,env}};},getCommand(){return '/usr/bin/true';}};install(proto,{env,node:process.execPath,script:worker,liveness,ptyEntry:join(ptyRuntime,'lib/node-pty-js/index.js')});
 const wrapped=proto.getResolvedCommand({__ynxCppSupervision:1,__ynxExecutionRequest:request,_scope:pathToFileURL(workspace).toString()});
 const child=spawn('/usr/bin/sandbox-exec',['-p',policy,wrapped.command,...wrapped.args],{cwd:workspace,env:wrapped.options.env,stdio:['pipe','pipe','pipe']});let stderr='';child.stderr.on('data',value=>stderr+=value);const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});assert.equal(code,0,stderr);journal.assertClear();
});
test('the original runtime seal copies the supervisor and its journal unchanged',async t=>{
 const f=await fixture(t),source=join(f.workspace,'source'),runtime=join(f.workspace,'runtime');await mkdir(join(source,'lib'),{recursive:true});await mkdir(join(runtime,'lib/backend'),{recursive:true});
 for(const name of ['python-terminal-creation.js','local-js-launch-observer.js','cpp-task-supervisor.cjs','cpp-task-intent.cjs','cpp-pty-owner.cjs','cpp-conpty-worker.cjs','cpp-windows-task-proxy.cjs','cpp-windows-task-channel.cjs'])await cp(new URL('../../ynx-workbench/lib/'+name,import.meta.url),join(source,'lib',name));
 const script=await readFile(new URL('./sync-owned-workbench.mjs',import.meta.url),'utf8'),start=script.indexOf('  for (const helper of ['),end=script.indexOf('\n  const hashFile',start);
 assert.ok(start>=0&&end>start);const block=script.slice(start,end),copy=new (Object.getPrototypeOf(async function(){}).constructor)('assert','lstat','cp','readFile','join','source','runtime',block);
 await copy(assert,lstat,cp,readFile,join,source,runtime);
 for(const name of ['cpp-task-supervisor.cjs','cpp-task-intent.cjs','cpp-pty-owner.cjs','cpp-conpty-worker.cjs','cpp-windows-task-proxy.cjs','cpp-windows-task-channel.cjs'])assert.deepEqual(await readFile(join(runtime,'lib/backend',name)),await readFile(join(source,'lib',name)));
 assert.equal(typeof createRequire(join(runtime,'lib/backend/cpp-task-supervisor.cjs'))('./cpp-task-supervisor.cjs').supervise,'function');
});
test('unmarked tasks are unchanged and a missing supervisor fails before target dispatch',async t=>{
 const f=await fixture(t),request=randomUUID(),missing=join(f.workspace,'missing-supervisor.cjs'),base={command:'/usr/bin/true',args:[],options:{cwd:f.workspace,env:process.env}};
 const proto={getResolvedCommand(){return base;},getCommand(_type,value){return value.command;}};install(proto,{env:f.env,node:process.execPath,script:missing});
 assert.equal(proto.getResolvedCommand({type:'process'}),base);assert.equal(proto.getCommand('process',base),'/usr/bin/true');f.journal.prepare(request);
 assert.throws(()=>proto.getResolvedCommand({__ynxCppSupervision:1,__ynxExecutionRequest:request,_scope:pathToFileURL(f.workspace).toString()}),{code:'ENOENT'});
 assert.throws(()=>f.journal.assertClear(),/unresolved/);
});
test('a second supervisor cannot dispatch the same original request',async t=>{
 const f=await fixture(t),{request,wrapped}=wrap(f,process.execPath,['-e',`process.stdout.write('started');process.stdin.once('data',()=>process.exit(0));`]);const first=launch(wrapped);
 try {
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('target did not start')),5000);first.child.stdout.once('data',()=>{clearTimeout(timer);resolve();});});
  const second=launch(wrapped);second.child.stdin.end();const rejected=await second.done;assert.notEqual(rejected.code,0);assert.match(rejected.err,/already has a supervisor/);assert.equal(rejected.out,'');assert.throws(()=>f.journal.assertClear(),/unresolved/);
  await assert.rejects(access(join(f.profile,'ynx-cpp-task-intent-v1','backend-failures',request+'.json')),{code:'ENOENT'});
  first.child.stdin.end('finish');assert.equal((await first.done).code,0);f.journal.assertClear();
 } finally {if(first.child.exitCode===null&&first.child.signalCode===null){first.child.kill('SIGTERM');await first.done;}}
});
test('simultaneous supervisors execute an original request only once',async t=>{
 const f=await fixture(t),calls=join(f.workspace,'race-calls'),{wrapped}=wrap(f,process.execPath,['-e',`require('node:fs').appendFileSync(${JSON.stringify(calls)},'x')`]);
 const first=launch(wrapped),second=launch(wrapped);first.child.stdin.end();second.child.stdin.end();const outcomes=await Promise.all([first.done,second.done]);
 assert.equal(outcomes.filter(value=>value.code===0).length,1);assert.equal(outcomes.filter(value=>value.code!==0).length,1);assert.equal(await readFile(calls,'utf8'),'x');f.journal.assertClear();
});
test('definite exec failure records the original error and retires without a replay',async t=>{
 const f=await fixture(t),{request,wrapped}=wrap(f,join(f.workspace,'missing-executable'),[]);const run=launch(wrapped);run.child.stdin.end();const result=await run.done;assert.notEqual(result.code,0);f.journal.assertClear();
 const failure=JSON.parse(await readFile(join(f.profile,'ynx-cpp-task-intent-v1','backend-failures',request+'.json'),'utf8'));assert.match(failure.message,/ENOENT/);
});
test('a child identity write failure retains UNKNOWN even after the child exits',async t=>{
 const f=await fixture(t),{request,wrapped}=wrap(f,'/usr/bin/true',[]),helper=require.resolve('../../ynx-workbench/lib/cpp-task-intent.cjs');
 const injection=`const h=require(${JSON.stringify(helper)}),create=h.createCppTaskIntent;h.createCppTaskIntent=env=>({...create(env),recordSupervisedTarget(){throw Error('target identity fsync failed')}});require(${JSON.stringify(supervisor)}).supervise(process.argv.slice(1));`;
 const child=spawn(process.execPath,['-e',injection,...wrapped.args.slice(1)],{cwd:f.workspace,env:wrapped.options.env,stdio:['ignore','pipe','pipe']});let errors='';child.stderr.on('data',value=>errors+=value);
 const result=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});assert.notEqual(result.code,0);assert.match(errors,/target identity fsync failed/);assert.throws(()=>f.journal.assertClear(),/unresolved/);
 assert.equal(JSON.parse(await readFile(join(f.profile,'ynx-cpp-task-intent-v1','backend-failures',request+'.json'),'utf8')).message,'target identity fsync failed');
 await assert.rejects(access(join(f.profile,'ynx-cpp-task-intent-v1','history',request+'.json')),{code:'ENOENT'});
});
test('cancellation is relayed to the owned child and preserves its signal result',async t=>{
 const f=await fixture(t),{request,wrapped}=wrap(f,process.execPath,['-e',`process.stdout.write('ready');setTimeout(()=>{},30000);`]),run=launch(wrapped);
 try {
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('target did not start')),5000);run.child.stdout.once('data',()=>{clearTimeout(timer);resolve();});});
  run.child.kill('SIGTERM');const result=await run.done;assert.equal(result.signal,'SIGTERM');f.journal.assertClear();
  const history=JSON.parse(await readFile(join(f.profile,'ynx-cpp-task-intent-v1','history',request+'.json'),'utf8'));assert.deepEqual(history.exit,{code:null,signal:'SIGTERM'});
 } finally {if(run.child.exitCode===null&&run.child.signalCode===null){run.child.kill('SIGTERM');await run.done;}}
});
test('terminal Ctrl-C reaches the original task once',{skip:process.platform==='win32'},async t=>{
 const f=await fixture(t),signals=join(f.workspace,'signals'),{wrapped}=wrap(f,process.execPath,['-e',`const fs=require('node:fs');process.on('SIGINT',()=>{fs.appendFileSync(${JSON.stringify(signals)},'x');setTimeout(()=>process.exit(0),100)});process.stdout.write('ready');setInterval(()=>{},30000);`]);
 const terminal=require('node-pty').spawn(wrapped.command,wrapped.args,{...wrapped.options,name:'xterm',cols:80,rows:24});let output='';
 let closed=false;const ended=new Promise(resolve=>terminal.onExit(value=>{closed=true;resolve(value);}));
 try {
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('PTY target did not start')),5000);terminal.onData(data=>{output+=data;if(output.includes('ready')){clearTimeout(timer);resolve();}});});
  terminal.write('\x03');const result=await ended;assert.equal(result.exitCode,0);assert.equal(await readFile(signals,'utf8'),'x');f.journal.assertClear();
 } finally {if(!closed)try{terminal.kill();}catch{}}
});
test('the non-local task cancellation path stops a supervised PTY and waits for its actual end',{skip:process.platform==='win32'},async t=>{
 const f=await fixture(t),{request,wrapped}=wrap(f,process.execPath,['-e',`process.stdout.write('ready');setTimeout(()=>{},30000);`]);
 const terminal=require('node-pty').spawn(wrapped.command,wrapped.args,{...wrapped.options,name:'xterm',cols:80,rows:24});let output='',closed=false;
 const ended=new Promise(resolve=>terminal.onExit(value=>{closed=true;resolve(value);}));
 const prototype={kill(){throw Error('unexpected original cancellation');}};installCancellation(prototype,{platform:'linux',env:{YNX_WORKSPACE_MODE:'core'}});
 const task=Object.create(prototype);task.options={config:{__ynxCppSupervision:1}};task.process={onClose:fn=>terminal.onExit(fn),kill:signal=>terminal.kill(signal)};
 try {
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('PTY target did not start')),5000);terminal.onData(data=>{output+=data;if(output.includes('ready')){clearTimeout(timer);resolve();}});});
  const first=task.kill(),second=task.kill();assert.equal(first,second);await first;await ended;
  const history=JSON.parse(await readFile(join(f.profile,'ynx-cpp-task-intent-v1','history',request+'.json'),'utf8'));assert.deepEqual(history.exit,{code:null,signal:'SIGTERM'});f.journal.assertClear();
 } finally {if(!closed)try{terminal.kill('SIGKILL');}catch{}}
});
test('ordinary tasks and local macOS keep their original cancellation implementation',()=>{
 let called=0;const proto={kill(){called++;return 'original';}};installCancellation(proto,{platform:'darwin',env:{YNX_WORKSPACE_MODE:'local'}});
 const task=Object.create(proto);task.options={config:{__ynxCppSupervision:1}};assert.equal(task.kill(),'original');task.options.config={};assert.equal(task.kill(),'original');assert.equal(called,2);
});
test('a killed supervisor never invents completion for its still-running child',async t=>{
 const f=await fixture(t),release=join(f.workspace,'guardian-release'),{request,wrapped}=wrap(f,process.execPath,['-e',`const fs=require('node:fs');process.stdout.write('ready');const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);process.exit(0)}},20);setTimeout(()=>process.exit(9),10000).unref();`]),run=launch(wrapped);
 try {
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('target did not start')),5000);run.child.stdout.once('data',()=>{clearTimeout(timer);resolve();});});
  const exited=new Promise(resolve=>run.child.once('exit',resolve));run.child.kill('SIGKILL');await exited;assert.throws(()=>f.journal.assertClear(),/unresolved/);
  await writeFile(release,'finish');const result=await run.done;assert.equal(result.signal,'SIGKILL');assert.throws(()=>f.journal.assertClear(),/unresolved/);
  await assert.rejects(access(join(f.profile,'ynx-cpp-task-intent-v1','history',request+'.json')),{code:'ENOENT'});
 } finally {await writeFile(release,'finish');if(run.child.exitCode===null&&run.child.signalCode===null)run.child.kill('SIGKILL');await run.done;}
});
test('supervisor records the original child exit after its backend is killed and replaced',async t=>{
 const f=await fixture(t),started=join(f.workspace,'started'),release=join(f.workspace,'release'),calls=join(f.workspace,'calls');
 const code=`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(calls)},'x');fs.writeFileSync(${JSON.stringify(started)},String(process.pid));const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);process.exit(0)}},20);setTimeout(()=>process.exit(9),10000).unref();`;
 const {request,wrapped}=wrap(f,process.execPath,['-e',code]);
 const hostCode=`const {spawn}=require('node:child_process');const child=spawn(process.argv[1],process.argv.slice(2),{env:process.env,stdio:'ignore',detached:true});child.unref();process.stdout.write(String(child.pid)+'\\n');setTimeout(()=>{},30000);`;
 const backend=spawn(process.execPath,['-e',hostCode,wrapped.command,...wrapped.args],{cwd:f.workspace,env:wrapped.options.env,stdio:['ignore','pipe','pipe']}),backendEnded=new Promise(resolve=>backend.once('exit',resolve));let supervisorPid,targetPid;
 const waitFor=async path=>{const deadline=Date.now()+7000;while(Date.now()<deadline){try{await access(path);return;}catch(error){if(error.code!=='ENOENT')throw error;}await new Promise(resolve=>setTimeout(resolve,20));}throw Error('Timed out waiting for original task state');};
 try {
  supervisorPid=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('backend did not start supervisor')),5000);backend.stdout.once('data',value=>{clearTimeout(timer);resolve(Number(value.toString().trim()));});backend.once('error',reject);});
  await waitFor(started);targetPid=Number(await readFile(started,'utf8'));assert.ok(supervisorPid>1&&targetPid>1);
  backend.kill('SIGKILL');await backendEnded;process.kill(supervisorPid,0);process.kill(targetPid,0);
  const reopened=createCppTaskIntent(f.env);assert.throws(()=>reopened.assertClear(),/unresolved/);await writeFile(release,'go');
  await waitFor(join(f.profile,'ynx-cpp-task-intent-v1','history',request+'.json'));
  const deadline=Date.now()+5000;for(;;){try{reopened.assertClear();break;}catch(error){if(!/unresolved/.test(error.message)||Date.now()>deadline)throw error;await new Promise(resolve=>setTimeout(resolve,20));}}
  assert.equal(await readFile(calls,'utf8'),'x');assert.deepEqual(JSON.parse(await readFile(join(f.profile,'ynx-cpp-task-intent-v1','history',request+'.json'),'utf8')).exit,{code:0,signal:null});
 } finally {
  if(backend.exitCode===null&&backend.signalCode===null){backend.kill('SIGKILL');await backendEnded;}
  if(targetPid) { await writeFile(release,'go'); await waitFor(join(f.profile,'ynx-cpp-task-intent-v1','history',request+'.json')).catch(()=>{}); }
 }
});
test('real Theia TaskServer and PTY preserve a supervised child across backend SIGKILL',{skip:process.platform==='win32',timeout:150000},async t=>{
 const f=await fixture(t),request=randomUUID(),started=join(f.workspace,'pty-started'),release=join(f.workspace,'pty-release'),calls=join(f.workspace,'pty-calls');f.journal.prepare(request);
 let ipc,success=false;
 if(process.platform==='darwin'){
  const root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
  ipc=await mkdtemp(join(root,'b2c3d4e5-'));f.env.TMPDIR=ipc;t.after(()=>success?rm(ipc,{recursive:true,force:true}):undefined);
 }else f.env.TMPDIR='';
 const target=`const fs=require('node:fs');process.on('SIGHUP',()=>{});fs.appendFileSync(${JSON.stringify(calls)},'x');fs.writeFileSync(${JSON.stringify(started)},JSON.stringify({pid:process.pid,stdin:process.stdin.isTTY,stdout:process.stdout.isTTY}));const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);process.exit(0)}},20);setTimeout(()=>process.exit(9),120000).unref();`;
 const serverModule=require.resolve('@theia/task/lib/node/task-server'),managerModule=require.resolve('@theia/task/lib/node/task-manager'),runnerModule=require.resolve('@theia/task/lib/node/process/process-task-runner'),taskModule=require.resolve('@theia/task/lib/node/process/process-task'),ptyModule=require.resolve('node-pty'),hook=require.resolve('../../ynx-workbench/lib/cpp-task-supervision.js'),endHook=require.resolve('../../ynx-workbench/lib/cpp-task-end-reconciliation.js');
 const code=`require(${JSON.stringify(require.resolve('reflect-metadata'))});const {TaskServerImpl}=require(${JSON.stringify(serverModule)}),{TaskManager}=require(${JSON.stringify(managerModule)}),{ProcessTaskRunner}=require(${JSON.stringify(runnerModule)}),{ProcessTask}=require(${JSON.stringify(taskModule)}),pty=require(${JSON.stringify(ptyModule)}),{PassThrough}=require('node:stream');
 require(${JSON.stringify(hook)}).install(ProcessTaskRunner.prototype,{env:process.env,node:process.execPath,script:${JSON.stringify(supervisor)},ptyEntry:${JSON.stringify(ptyModule)}});require(${JSON.stringify(endHook)}).install(TaskServerImpl.prototype,{env:process.env});
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),runner=new ProcessTaskRunner(),server=new TaskServerImpl();runner.logger=logger;
 runner.taskTerminalProcessFactory=opts=>{const terminal=pty.spawn(opts.command,opts.args,{...opts.options,name:'xterm',cols:80,rows:24});const stream=new PassThrough(),listeners=new Set();terminal.onData(value=>{stream.write(value);process.stderr.write(value)});terminal.onExit(value=>{for(const fn of [...listeners])fn({code:value.exitCode,signal:value.signal});stream.end()});return{id:77,pid:terminal.pid,outputStream:stream,onStart:fn=>queueMicrotask(fn),onError(){},onClose:fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn)}}},kill:()=>terminal.kill()}};
 runner.taskFactory=options=>new ProcessTask(manager,logger,options);server.logger=logger;server.taskManager=manager;server.runnerRegistry={getRunner:()=>runner};server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){}}];
 server.run({type:'process',executionType:'process',label:'test',_scope:${JSON.stringify(pathToFileURL(f.workspace).toString())},__ynxExecutionRequest:${JSON.stringify(request)},__ynxCppSupervision:1,command:process.execPath,args:['-e',${JSON.stringify(target)}],options:{cwd:${JSON.stringify(f.workspace)}}},'test').then(()=>process.stdout.write('ADMITTED\\n'),error=>{process.stderr.write(error.stack);process.exitCode=1});setInterval(()=>{},30000);`;
 const backendFile=join(f.workspace,'backend.cjs');await writeFile(backendFile,code);
 const backend=spawn(process.execPath,[backendFile],{cwd:f.workspace,env:{...process.env,...f.env},stdio:['ignore','pipe','pipe']}),backendEnded=new Promise(resolve=>backend.once('exit',resolve));let errors='';backend.stderr.on('data',value=>errors+=value);
 const intentModule=require.resolve('../../../native/ynx-cpp/src/cpp-task-intent.cjs');
 const probeSource=`require(${JSON.stringify(require.resolve('reflect-metadata'))});new (require(${JSON.stringify(serverModule)}).TaskServerImpl)();try{require(${JSON.stringify(intentModule)}).createCppTaskIntent(process.env).assertClear();process.stdout.write('CLEAR')}catch(e){if(!/unresolved/.test(e.message))throw e;process.stdout.write('BLOCKED')}`;
 const probe=()=>spawnSync(process.execPath,['-e',probeSource],{cwd:f.workspace,env:{...process.env,...f.env},encoding:'utf8',timeout:15000});
 const waitFor=async path=>{const deadline=Date.now()+90000;while(Date.now()<deadline){try{await access(path);return;}catch(error){if(error.code!=='ENOENT')throw error;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out waiting for real PTY task: '+errors);};
 const waitForJson=async path=>{const deadline=Date.now()+90000;for(;;){try{return JSON.parse(await readFile(path,'utf8'));}catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;if(Date.now()>deadline)throw Error('Timed out waiting for real PTY identity: '+errors,{cause:error});await new Promise(resolve=>setTimeout(resolve,100));}}};
 let targetStarted=false;
 try {
  const targetState=await waitForJson(started);targetStarted=true;const owner=await waitForJson(join(f.profile,'ynx-cpp-task-intent-v1','active','supervisor','owner.json'));assert.equal(owner.request,request);
  assert.equal(targetState.stdin,true);assert.equal(targetState.stdout,true);
  const observed=await waitForJson(join(f.profile,'ynx-cpp-task-intent-v1','active','supervisor','target.json'));assert.deepEqual(observed,{request,supervisorPid:owner.pid,pid:targetState.pid});
  backend.kill('SIGKILL');await backendEnded;process.kill(owner.pid,0);const blocked=probe();assert.equal(blocked.status,0,blocked.stderr);assert.equal(blocked.stdout,'BLOCKED');
  await writeFile(release,'go');const history=join(f.profile,'ynx-cpp-task-intent-v1','history',request+'.json');await waitFor(history);
  const deadline=Date.now()+20000;for(;;){try{createCppTaskIntent(f.env).assertClear();break;}catch(error){if(!/unresolved/.test(error.message)||Date.now()>deadline)throw error;await new Promise(resolve=>setTimeout(resolve,20));}}
  assert.equal(await readFile(calls,'utf8'),'x');assert.deepEqual(JSON.parse(await readFile(history,'utf8')).exit,{code:0,signal:null});
  assert.deepEqual(JSON.parse(await readFile(join(f.profile,'ynx-cpp-task-intent-v1','retired',request,'supervisor','target.json'),'utf8')),observed);const restored=probe();assert.equal(restored.status,0,restored.stderr);assert.equal(restored.stdout,'CLEAR');success=true;
 } finally {
  await writeFile(release,'go');
  if(backend.exitCode===null&&backend.signalCode===null){backend.kill('SIGKILL');await backendEnded;}
  if(targetStarted)await waitFor(join(f.profile,'ynx-cpp-task-intent-v1','history',request+'.json')).catch(()=>{});
  if(!success)f.retain();
 }
});
test('a restarted client reconnects to the original real PTY after Theia backend SIGKILL',{skip:process.platform!=='darwin',timeout:150000},async t=>{
 const f=await fixture(t),root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}const ipc=await mkdtemp(join(root,'a1b2c3d4-'));let retainIpc=false;t.after(()=>retainIpc?undefined:rm(ipc,{recursive:true,force:true}));f.env.TMPDIR=ipc;
 const request=randomUUID(),started=join(f.workspace,'reconnect-started'),calls=join(f.workspace,'reconnect-calls');f.journal.prepare(request);
 const target=`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(calls)},'x');fs.writeFileSync(${JSON.stringify(started)},JSON.stringify({pid:process.pid,stdin:process.stdin.isTTY,stdout:process.stdout.isTTY}));process.stdout.write('PTY_READY\\n');process.stdin.on('data',v=>{if(v.toString().includes('resume')){process.stdout.write('PTY_RESUMED\\n');setTimeout(()=>process.exit(0),30)}});setTimeout(()=>process.exit(9),120000).unref();`;
 const serverModule=require.resolve('@theia/task/lib/node/task-server'),managerModule=require.resolve('@theia/task/lib/node/task-manager'),runnerModule=require.resolve('@theia/task/lib/node/process/process-task-runner'),taskModule=require.resolve('@theia/task/lib/node/process/process-task'),ptyModule=require.resolve('node-pty'),hook=require.resolve('../../ynx-workbench/lib/cpp-task-supervision.js'),endHook=require.resolve('../../ynx-workbench/lib/cpp-task-end-reconciliation.js');
 const code=`require(${JSON.stringify(require.resolve('reflect-metadata'))});const {TaskServerImpl}=require(${JSON.stringify(serverModule)}),{TaskManager}=require(${JSON.stringify(managerModule)}),{ProcessTaskRunner}=require(${JSON.stringify(runnerModule)}),{ProcessTask}=require(${JSON.stringify(taskModule)}),pty=require(${JSON.stringify(ptyModule)}),{PassThrough}=require('node:stream');
 require(${JSON.stringify(hook)}).install(ProcessTaskRunner.prototype,{env:process.env,node:process.execPath,script:${JSON.stringify(supervisor)},ptyEntry:${JSON.stringify(ptyModule)}});require(${JSON.stringify(endHook)}).install(TaskServerImpl.prototype,{env:process.env});
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),runner=new ProcessTaskRunner(),server=new TaskServerImpl();runner.logger=logger;
 runner.taskTerminalProcessFactory=opts=>{const terminal=pty.spawn(opts.command,opts.args,{...opts.options,name:'xterm',cols:80,rows:24});const stream=new PassThrough(),listeners=new Set();terminal.onData(value=>{stream.write(value);process.stderr.write(value)});terminal.onExit(value=>{for(const fn of [...listeners])fn({code:value.exitCode,signal:value.signal});stream.end()});return{id:77,pid:terminal.pid,outputStream:stream,onStart:fn=>queueMicrotask(fn),onError(){},onClose:fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn)}}},kill:()=>terminal.kill()}};
 runner.taskFactory=options=>new ProcessTask(manager,logger,options);server.logger=logger;server.taskManager=manager;server.runnerRegistry={getRunner:()=>runner};server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){}}];
 server.run({type:'process',executionType:'process',label:'test',_scope:${JSON.stringify(pathToFileURL(f.workspace).toString())},__ynxExecutionRequest:${JSON.stringify(request)},__ynxCppSupervision:1,command:process.execPath,args:['-e',${JSON.stringify(target)}],options:{cwd:${JSON.stringify(f.workspace)}}},'test').then(()=>process.stdout.write('ADMITTED\\n'),error=>{process.stderr.write(error.stack);process.exitCode=1});setInterval(()=>{},30000);`;
 const backendFile=join(f.workspace,'reconnect-backend.cjs');await writeFile(backendFile,code);const backend=spawn(process.execPath,[backendFile],{cwd:f.workspace,env:{...process.env,...f.env},stdio:['ignore','pipe','pipe']}),backendEnded=new Promise(resolve=>backend.once('exit',resolve));let errors='';backend.stderr.on('data',value=>errors+=value);
 const waitFor=async check=>{const deadline=Date.now()+90000;for(;;){const value=await check();if(value)return value;if(Date.now()>deadline)throw Error('Timed out waiting for original PTY reconnect: '+errors);await new Promise(resolve=>setTimeout(resolve,100));}};
 const emitter=()=>{const listeners=new Set();return{event:fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};},fire:value=>{for(const fn of listeners)fn(value);},dispose:()=>listeners.clear()};};
 let view,success=false,output='';
 try{
  await waitFor(async()=>{try{await access(started);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}});
  const control=await waitFor(()=>f.journal.listTerminals().find(value=>value.request===request));backend.kill('SIGKILL');await backendEnded;assert.throws(()=>createCppTaskIntent(f.env).assertClear(),/unresolved/);
  const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>{output+=value;});return{show(){pty.open({columns:80,rows:24});}};}}};
  view=require('../../../native/ynx-cpp/src/cpp-terminal-recovery.cjs').createRecoveredTerminal(vscode,createCppTaskIntent(f.env),control);
  await waitFor(()=>output.includes('PTY_READY'));view.pty.handleInput('resume\n');await waitFor(()=>view.ended);assert.match(output,/PTY_RESUMED/);assert.equal(await readFile(calls,'utf8'),'x');
  const history=JSON.parse(await readFile(join(f.profile,'ynx-cpp-task-intent-v1','history',request+'.json'),'utf8'));assert.deepEqual(history.exit,{code:0,signal:null});assert.equal(await view.acknowledge(),true);
  await waitFor(()=>f.journal.listTerminals().length===0);view.pty.close();await waitFor(async()=>{try{await access(join(ipc,control.socketName));return false;}catch(error){if(error.code==='ENOENT')return true;throw error;}});createCppTaskIntent(f.env).assertClear();success=true;
 }finally{
  if(backend.exitCode===null&&backend.signalCode===null){backend.kill('SIGKILL');await backendEnded;}
  if(!success){f.retain();retainIpc=true;view?.pty.close();}
 }
});
test('a published original PTY spawn failure retains its first cause without replay',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const f=await fixture(t),root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}const ipc=await mkdtemp(join(root,'35792468-'));t.after(()=>rm(ipc,{recursive:true,force:true}));f.env.TMPDIR=ipc;
 const calls=join(f.workspace,'spawn-attempts'),fake=join(f.workspace,'failing-pty.cjs');await writeFile(fake,`const fs=require('node:fs');exports.spawn=()=>{fs.appendFileSync(${JSON.stringify(calls)},'x');throw Error('original PTY spawn failure');};`);
 const liveness=await require('../../ynx-workbench/lib/cpp-task-liveness.js').createBackendLiveness(f.journal,ipc),{request,wrapped}=wrap(f,process.execPath,[],{},{liveness,ptyEntry:fake}),run=launch(wrapped);
 try{const result=await run.done;assert.equal(result.code,1);assert.match(result.err,/original PTY spawn failure/);assert.equal(await readFile(calls,'utf8'),'x');
  const failure=JSON.parse(await readFile(join(f.profile,'ynx-cpp-task-intent-v1','backend-failures',request+'.json'),'utf8'));assert.match(failure.message,/original PTY spawn failure/);assert.throws(()=>f.journal.assertClear(),/unresolved/);const controls=f.journal.listTerminals().filter(item=>item.request===request);assert.equal(controls.length,1);assert.match(controls[0].firstFailure,/original PTY spawn failure/);
  const emitter=()=>{const listeners=new Set();return{event:fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};},fire:value=>{for(const fn of listeners)fn(value);},dispose:()=>listeners.clear()};};let output='';const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>output+=value);return{show(){pty.open();}};}}};
  const view=require('../../../native/ynx-cpp/src/cpp-terminal-recovery.cjs').createRecoveredTerminal(vscode,f.journal,controls[0]);try{assert.match(output,/original PTY spawn failure/);assert.match(output,/retained/i);assert.equal(view.canAcknowledge,false);}finally{view.pty.close();}
  const failurePath=join(f.profile,'ynx-cpp-task-intent-v1','backend-failures',request+'.json'),original=await readFile(failurePath,'utf8');try{await writeFile(failurePath,'{invalid');const damaged=f.journal.listTerminals().find(item=>item.request===request);assert.equal(damaged.firstFailureUnavailable,true);assert.equal(Object.hasOwn(damaged,'firstFailure'),false);assert.throws(()=>f.journal.assertClear(),/unresolved/);}finally{await writeFile(failurePath,original);}
 }finally{if(run.child.exitCode===null&&run.child.signalCode===null){run.child.kill('SIGKILL');await run.done;}liveness.close();}
});
test('local PTY gap retains the original terminal until recovery review',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const f=await fixture(t),root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}const ipc=await mkdtemp(join(root,'24681357-'));t.after(()=>rm(ipc,{recursive:true,force:true}));f.env.TMPDIR=ipc;
 const fake=join(f.workspace,'fake-pty.cjs');await writeFile(fake,"exports.spawn=()=>({pid:process.pid,on(){},onData(fn){fn('x'.repeat(1100000));},onExit(fn){fn({exitCode:0});},write(){},resize(){},kill(){}});");
 const liveness=await require('../../ynx-workbench/lib/cpp-task-liveness.js').createBackendLiveness(f.journal,ipc),{request,wrapped}=wrap(f,process.execPath,[],{},{liveness,ptyEntry:fake}),run=launch(wrapped);let text='',recovery;
 try{
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Missing gap warning')),10000);run.child.stdout.on('data',chunk=>{text+=chunk;if(text.includes('Earlier terminal output is unavailable.')){clearTimeout(timer);resolve();}});run.child.once('close',()=>{clearTimeout(timer);reject(Error('Supervisor closed without retaining the terminal.'));});});
  await new Promise(resolve=>setTimeout(resolve,100));assert.equal(run.child.exitCode,null);const item=f.journal.listTerminals().find(value=>value.request===request);assert.ok(item);assert.match(text,/review/i);
  recovery=net.createConnection(join(item.ipc,item.socketName));recovery.setEncoding('utf8');let pending='';await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Original terminal could not be reviewed')),10000);recovery.on('error',reject);recovery.on('connect',()=>recovery.write(JSON.stringify({op:'attach',request,token:item.token,cursor:0})+'\n'));recovery.on('data',chunk=>{pending+=chunk;for(let i;(i=pending.indexOf('\n'))>=0;){const frame=JSON.parse(pending.slice(0,i));pending=pending.slice(i+1);if(frame.op==='exit')recovery.write(JSON.stringify({op:'ack'})+'\n');if(frame.op==='acknowledged'){clearTimeout(timer);resolve();}}});});
  const result=await run.done;assert.equal(result.code,0,result.err);assert.deepEqual(f.journal.listTerminals(),[]);
 }finally{recovery?.destroy();if(run.child.exitCode===null&&run.child.signalCode===null){run.child.kill('SIGKILL');await run.done;}liveness.close();}
});
