import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, cp, lstat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { createConnection, createServer } from 'node:net';
import Module, { createRequire } from 'node:module';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
const require = createRequire(import.meta.url);
const { createPtyOwner: createProductionPtyOwner } = require('../../ynx-workbench/lib/cpp-pty-owner.cjs');
// Isolated transport fixtures do not have a project journal. Tests with a real
// journal override this callback; absence is exercised explicitly below.
const createPtyOwner = options => createProductionPtyOwner({ onListening() {}, ...options });
const { terminalResizeFrame } = require('../../ynx-workbench/lib/cpp-task-supervisor.cjs');
const { createCppTaskIntent } = require('../../../native/ynx-cpp/src/cpp-task-intent.cjs');
const pty = require('node-pty');
async function waitFor(check) { const deadline=Date.now()+10000;for(;;){const value=check();if(value)return value;if(Date.now()>deadline)throw Error('Timed out waiting for original terminal');await new Promise(resolve=>setTimeout(resolve,20));} }
test('an unpublished original terminal cannot start a child',{timeout:5000},async t=>{
 for(const variant of ['missing','asynchronous','asynchronous rejection','rejected'])await t.test(variant,async t=>{
  const dir=await mkdtemp('/private/tmp/ynxpty-unpublished-');t.after(()=>rm(dir,{recursive:true,force:true}));let spawns=0;
  const owner=createPtyOwner({pty:{spawn(){spawns++;throw Error('unpublished spawn occurred');}},command:'fixture',args:[],cwd:dir,env:{},request:randomUUID(),token:randomBytes(32).toString('hex'),socket:join(dir,'task.sock'),onListening:variant==='missing'?undefined:variant==='asynchronous'?()=>Promise.resolve():variant==='asynchronous rejection'?()=>Promise.reject(Error('write failed')):()=>false});
  await assert.rejects(owner.start(),/publication/i);assert.equal(spawns,0);
 });
});
test('a post-spawn output setup failure still records the original exit as incomplete',async()=>{
 const modulePath=require.resolve('../../ynx-workbench/lib/cpp-pty-owner.cjs'),compiled=new Module(modulePath);compiled.filename=modulePath;compiled.paths=Module._nodeModulePaths(dirname(modulePath));const server=new EventEmitter();server.listen=(_path,callback)=>callback();server.close=callback=>callback?.();
 const originalRequire=compiled.require;compiled.require=function(name){return name==='node:net'?{createServer:()=>server}:originalRequire.call(this,name);};compiled._compile(await readFile(modulePath,'utf8'),modulePath);
 let exitListener,recorded;const terminal={pid:12345,on(){},onData(){throw Error('original output setup failed');},onExit(fn){exitListener=fn;},write(){},resize(){},kill(){}};
 const owner=compiled.exports.createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:'/fixture',env:{},request:randomUUID(),token:randomBytes(32).toString('hex'),socket:'/fixture/socket',onListening(){},onStarted(pid){assert.equal(pid,12345);},onExit(value){recorded=value;},onAcknowledge(){throw Error('unconfirmed output cannot be retired');}});
 await assert.rejects(owner.start(),/original output setup failed/);assert.equal(owner.hasSpawned,true);assert.equal(typeof exitListener,'function');exitListener({exitCode:7});assert.deepEqual(recorded,{code:7,signal:null});assert.match(owner.exited.recoveryError,/output setup failed/i);await owner.shutdown();
});
function client(path, token, request, cursor=0) {
 const socket=createConnection(path),frames=[];let pending='';socket.setEncoding('utf8');socket.on('error',()=>{});socket.on('data',data=>{pending+=data;for(let at;(at=pending.indexOf('\n'))>=0;){frames.push(JSON.parse(pending.slice(0,at)));pending=pending.slice(at+1);}});
 socket.once('connect',()=>socket.write(JSON.stringify({op:'attach',token,request,cursor})+'\n'));
 return {socket,frames,send:frame=>socket.write(JSON.stringify(frame)+'\n'),text:()=>Buffer.concat(frames.filter(frame=>frame.op==='output').map(frame=>Buffer.from(frame.data,'base64'))).toString('utf8')};
}
for(const cause of [Error(''),undefined,false])test(`a completion recorder throwing ${String(cause)} never authorizes terminal retirement`,{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-empty-completion-');t.after(()=>rm(dir,{recursive:true,force:true}));
 const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit,retired=0;
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(){},resize(){},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket,onStarted(){},onExit(){throw cause;},onAcknowledge(){retired++;}});await owner.start();
 try{
  const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='attached'));
  assert.doesNotThrow(()=>onExit({exitCode:0}));assert.equal(owner.completionFailed,true);assert.equal(owner.completionFailure,cause);await waitFor(()=>session.frames.some(frame=>frame.op==='exit'));
  const frame=session.frames.find(value=>value.op==='exit');assert.equal(typeof frame.recoveryError,'string');assert.ok(frame.recoveryError.length>0);
  session.send({op:'ack'});await waitFor(()=>session.socket.destroyed);assert.equal(retired,0);assert.equal(session.frames.some(value=>value.op==='acknowledged'),false);
 }finally{await owner.shutdown();}
});
for(const cause of [undefined,false])test(`a falsy identity failure ${String(cause)} is retained and never retried`,{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-identity-failure-');t.after(()=>rm(dir,{recursive:true,force:true}));let onExit,started=0,completed=0;
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(){},resize(){},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request:randomUUID(),token:randomBytes(32).toString('hex'),socket:join(dir,'task.sock'),onStarted(){started++;throw cause;},onExit(){completed++;}});
 await owner.start();try{assert.doesNotThrow(()=>onExit({exitCode:0}));assert.equal(started,1);assert.equal(completed,0);assert.equal(owner.completionFailed,true);assert.equal(owner.completionFailure,cause);assert.match(owner.exited.recoveryError,/completion.*confirm/i);}finally{await owner.shutdown();}
});
for(const cause of [undefined,false])test(`a falsy output setup failure ${String(cause)} remains unconfirmed after exit`,{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-setup-failure-');t.after(()=>rm(dir,{recursive:true,force:true}));let onExit;
 const terminal={pid:12345,onData(){throw cause;},onExit(fn){onExit=fn;},write(){},resize(){},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request:randomUUID(),token:randomBytes(32).toString('hex'),socket:join(dir,'task.sock'),onStarted(){},onExit(){}});
 const outcome=await owner.start().then(()=>({ok:true}),error=>({error}));try{assert.equal(Object.hasOwn(outcome,'error'),true);assert.equal(outcome.error,cause);onExit({exitCode:0});assert.match(owner.exited.recoveryError,/output setup failed/i);}finally{await owner.shutdown();}
});
test('an unobserved input receipt remains unknown for the next original controller',{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-receipt-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit;const writes=[];
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(value){writes.push(value);},resize(){},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket});await owner.start();
 try {const first=client(socket,token,request);await waitFor(()=>first.frames.some(frame=>frame.op==='attached'&&frame.inputReceipts));first.send({op:'input',sequence:1,data:'first'});await waitFor(()=>first.frames.some(frame=>frame.op==='input-accepted'));first.socket.destroy();await waitFor(()=>!owner.attached);
  const next=client(socket,token,request);await waitFor(()=>next.frames.some(frame=>frame.op==='error'&&frame.controlUnknown));next.send({op:'input',data:'second'});await waitFor(()=>next.frames.filter(frame=>frame.op==='error').length===2);assert.deepEqual(writes,['first']);next.socket.destroy();
 }finally{onExit({exitCode:0});await owner.shutdown();}
});
test('an observed receipt permits the next original input but rejects a repeated sequence',{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-receipt-order-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit;const writes=[];
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(value){writes.push(value);},resize(){},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket});await owner.start();
 try {const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='attached'));session.send({op:'input',sequence:1,data:'first'});await waitFor(()=>session.frames.some(frame=>frame.op==='input-accepted'));session.send({op:'input-observed',sequence:1});await waitFor(()=>session.frames.some(frame=>frame.op==='input-confirmed'));session.send({op:'input',sequence:1,data:'duplicate'});await waitFor(()=>session.socket.destroyed);assert.deepEqual(writes,['first']);}
 finally{onExit({exitCode:0});await owner.shutdown();}
});
test('original terminal input is journaled before write and confirmed before its receipt',{timeout:5000},async t=>{
 for(const fail of ['none','intent','confirmation'])await t.test(fail,async t=>{
  const dir=await mkdtemp('/private/tmp/ynxpty-input-journal-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock'),events=[];let onExit;
  const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(value){events.push(['write',value]);},resize(){},kill(){}};
  const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket,onInput(id){events.push(['intent',id]);if(fail==='intent')throw Error('original journal failure');},onInputObserved(id){events.push(['confirmed',id]);if(fail==='confirmation')throw Error('original confirmation failure');}});await owner.start();
  try{const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='attached'));session.send({op:'input',sequence:1,data:'hello'});
   if(fail==='intent'){await waitFor(()=>session.frames.some(frame=>frame.op==='error'&&frame.controlUnknown));assert.deepEqual(events.map(event=>event[0]),['intent']);}
   else{await waitFor(()=>session.frames.some(frame=>frame.op==='input-accepted'));session.send({op:'input-observed',sequence:1});await waitFor(()=>session.frames.some(frame=>frame.op===(fail==='confirmation'?'error':'input-confirmed')));assert.deepEqual(events.map(event=>event[0]),['intent','write','confirmed']);assert.equal(events[0][1],events[2][1]);if(fail==='confirmation')assert.equal(session.frames.some(frame=>frame.op==='input-confirmed'),false);}
   session.socket.destroy();
  }finally{onExit({exitCode:0});await owner.shutdown();}
 });
});
test('confirmed input capacity refusal sends no input and preserves normal retirement',{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-input-limit-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit,retired=0,writes=0;
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(){writes++;},resize(){},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket,onStarted(){},onExit(){},onInput(){throw Object.assign(Error('full'),{code:'YNX_TERMINAL_INPUT_LIMIT'});},onInputObserved(){},onAcknowledge(){retired++;}});await owner.start();
 try{const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='attached'));session.send({op:'input',sequence:1,data:'not sent'});await waitFor(()=>session.frames.some(frame=>frame.op==='input-rejected'));assert.deepEqual(session.frames.find(frame=>frame.op==='input-rejected'),{op:'input-rejected',sequence:1,reason:'capacity'});assert.equal(writes,0);onExit({exitCode:0});await waitFor(()=>session.frames.some(frame=>frame.op==='exit'));session.send({op:'ack'});await waitFor(()=>session.frames.some(frame=>frame.op==='acknowledged'));assert.equal(retired,1);session.socket.destroy();}
 finally{if(!owner.exited)onExit({exitCode:0});await owner.shutdown();}
});
test('legacy input cannot bypass a pending receipt on the same controller',{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-receipt-mixed-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit;const writes=[];
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(value){writes.push(value);},resize(){},kill(){}};const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket});await owner.start();
 try {const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='attached'));session.send({op:'input',sequence:1,data:'first'});await waitFor(()=>session.frames.some(frame=>frame.op==='input-accepted'));session.send({op:'input',data:'unsequenced'});await waitFor(()=>session.socket.destroyed);assert.deepEqual(writes,['first']);await waitFor(()=>!owner.attached);const next=client(socket,token,request);await waitFor(()=>next.frames.some(frame=>frame.op==='error'&&frame.controlUnknown));next.socket.destroy();}
 finally{onExit({exitCode:0});await owner.shutdown();}
});
test('a disconnected legacy controller leaves its original input outcome unknown',{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-legacy-owner-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit;const writes=[];
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(value){writes.push(value);},resize(){},kill(){}};const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket});await owner.start();
 try {const first=client(socket,token,request);await waitFor(()=>first.frames.some(frame=>frame.op==='attached'));first.send({op:'input',data:'first'});await waitFor(()=>writes.length===1);first.socket.destroy();await waitFor(()=>!owner.attached);const next=client(socket,token,request);await waitFor(()=>next.frames.some(frame=>frame.op==='attached'));await new Promise(resolve=>setTimeout(resolve,50));assert.ok(next.frames.some(frame=>frame.op==='error'&&frame.controlUnknown));next.send({op:'input',data:'second'});await waitFor(()=>next.frames.filter(frame=>frame.op==='error').length===2);assert.deepEqual(writes,['first']);next.socket.destroy();}
 finally{onExit({exitCode:0});await owner.shutdown();}
});
test('an unobserved input receipt cannot retire a completed original task',{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-pending-retire-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit,retired=0;
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(){},resize(){},kill(){}};const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket,onStarted(pid){assert.equal(pid,12345);},onExit(exit){assert.equal(exit.code,0);},onAcknowledge(){retired++;}});await owner.start();
 try {const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='attached'));session.send({op:'input',sequence:1,data:'first'});await waitFor(()=>session.frames.some(frame=>frame.op==='input-accepted'));onExit({exitCode:0});await waitFor(()=>session.frames.some(frame=>frame.op==='exit'));session.send({op:'ack'});await waitFor(()=>session.frames.some(frame=>frame.op==='error'&&frame.controlUnknown));assert.equal(retired,0);session.socket.destroy();}
 finally{if(!owner.exited)onExit({exitCode:0});await owner.shutdown();}
});
test('a disconnected unconfirmed input cannot retire the original task after reconnect',{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-unknown-retire-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit,retired=0;const writes=[];
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(value){writes.push(value);},resize(){},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket,onStarted(){},onExit(){},onAcknowledge(){retired++;}});await owner.start();
 try {const first=client(socket,token,request);await waitFor(()=>first.frames.some(frame=>frame.op==='attached'));first.send({op:'input',sequence:1,data:'original'});await waitFor(()=>first.frames.some(frame=>frame.op==='input-accepted'));first.socket.destroy();await waitFor(()=>!owner.attached);onExit({exitCode:0});
  const next=client(socket,token,request);await waitFor(()=>next.frames.some(frame=>frame.op==='exit')&&next.frames.some(frame=>frame.op==='error'&&frame.controlUnknown));next.send({op:'ack'});await waitFor(()=>next.frames.some(frame=>frame.op==='acknowledged')||next.frames.filter(frame=>frame.op==='error'&&frame.controlUnknown).length===2);assert.equal(retired,0);assert.deepEqual(writes,['original']);assert.equal(next.frames.some(frame=>frame.op==='acknowledged'),false);next.socket.destroy();
 }finally{if(!owner.exited)onExit({exitCode:0});await owner.shutdown();}
});
test('reconnecting to a wrapped terminal retains the complete bounded suffix',{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-suffix-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onData,onExit;
 const terminal={pid:12345,onData(fn){onData=fn;},onExit(fn){onExit=fn;},write(){},resize(){},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket,maxBytes:1024});await owner.start();
 try{onData('x'.repeat(1024));onData('yz');const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='gap')&&session.frames.some(frame=>frame.op==='output'));
  assert.equal(session.frames.find(frame=>frame.op==='gap').droppedBytes,2);assert.equal(session.text(),'x'.repeat(1022)+'yz');session.socket.destroy();await waitFor(()=>!owner.attached);
  onData('w'.repeat(1800));const resumed=client(socket,token,request,2000);await waitFor(()=>resumed.frames.some(frame=>frame.op==='output'));
  assert.equal(resumed.frames.some(frame=>frame.op==='gap'),false);assert.equal(resumed.frames.find(frame=>frame.op==='output').offset,2000);assert.equal(resumed.text(),'w'.repeat(826));resumed.socket.destroy();
 }finally{onExit({exitCode:0});await owner.shutdown();}
});
test('original terminal owner accepts coalesced bounded control frames in order',async()=>{
 const modulePath=require.resolve('../../ynx-workbench/lib/cpp-pty-owner.cjs'),compiled=new Module(modulePath);compiled.filename=modulePath;compiled.paths=Module._nodeModulePaths(dirname(modulePath));const server=new EventEmitter();
 server.listen=(_path,callback)=>callback();server.close=callback=>callback();const original=compiled.require;compiled.require=function(name){return name==='node:net'?{createServer:handler=>(server.on('connection',handler),server)}:original.call(this,name);};compiled._compile(await readFile(modulePath,'utf8'),modulePath);
 const request=randomUUID(),token=randomBytes(32).toString('hex'),connection=new EventEmitter(),received=[];let onExit;
 Object.assign(connection,{destroyed:false,setEncoding(){},write(){return true;},destroy(){this.destroyed=true;this.emit('close');},end(){this.destroy();}});
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(value){received.push(value);},resize(){},kill(){}};
 const owner=compiled.exports.createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:'/fixture',env:{},request,token,socket:'/fixture/socket',onListening(){}});await owner.start();server.emit('connection',connection);
 try{const values=Array.from({length:6},(_,i)=>String(i)+'x'.repeat(65535));connection.emit('data',JSON.stringify({op:'attach',request,token})+'\n'+values.map(data=>JSON.stringify({op:'input',data})+'\n').join(''));
  assert.equal(received.length,values.length);assert.ok(received.every((value,index)=>value===values[index]));assert.equal(connection.destroyed,false);
  connection.emit('data',JSON.stringify({op:'input',data:'x'.repeat(256*1024)})+'\n'+JSON.stringify({op:'input',data:'later'})+'\n');
  assert.equal(connection.destroyed,true);assert.equal(received.length,values.length);
 }finally{connection.destroy();onExit({exitCode:0});await owner.shutdown();}
});
test('ConPTY-style delayed identity, unsigned exit and signal-free cancellation keep the original owner',{skip:process.platform==='win32'},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-windows-contract-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onData,onExit,started,ended,killed;
 const terminal=new EventEmitter();Object.assign(terminal,{pid:0,onData(fn){onData=fn;},onExit(fn){onExit=fn;},write(){},resize(){},kill(...args){killed=args;}});
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture.exe',args:[],cwd:dir,env:{},request,token,socket,platform:'win32',onStarted:pid=>{started=pid;},onExit:value=>{ended=value;}});await owner.start();
 try{assert.equal(started,undefined);terminal.pid=12345;terminal.emit('ready_datapipe');assert.equal(started,12345);onData('READY');const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='attached'));session.send({op:'cancel'});await waitFor(()=>killed);assert.deepEqual(killed,[]);onExit({exitCode:0xc000013a});await waitFor(()=>session.frames.some(frame=>frame.op==='exit'));assert.deepEqual(ended,{code:0xc000013a,signal:null});session.socket.destroy();}finally{if(owner.exited)await owner.shutdown();}
});
test('repeated cancellation does not signal the same original PTY twice',{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-cancel-once-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit,kills=0;
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(){},resize(){},kill(){kills++;}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket});await owner.start();
 try{const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='attached'));session.send({op:'cancel'});session.send({op:'cancel'});await waitFor(()=>kills>=1);await new Promise(resolve=>setTimeout(resolve,30));assert.equal(kills,1);session.socket.destroy();}
 finally{onExit({exitCode:0});await owner.shutdown();}
});
test('an uncertain cancellation keeps the owner and is not repeated after reconnect',{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-cancel-unknown-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit,kills=0;
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(){},resize(){},kill(){kills++;throw Error('signal result unknown');}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket});await owner.start();
 try{const first=client(socket,token,request);await waitFor(()=>first.frames.some(frame=>frame.op==='attached'));first.send({op:'cancel'});await waitFor(()=>first.frames.some(frame=>frame.op==='error'&&frame.controlUnknown));assert.equal(owner.exited,undefined);first.socket.destroy();await waitFor(()=>!owner.attached);
  const second=client(socket,token,request);await waitFor(()=>second.frames.some(frame=>frame.op==='error'&&frame.controlUnknown));second.send({op:'cancel'});await new Promise(resolve=>setTimeout(resolve,30));assert.equal(kills,1);assert.equal(owner.exited,undefined);second.socket.destroy();
 }finally{onExit({exitCode:0});await owner.shutdown();}
});
test('a task cannot be confirmed without original identity and completion recorders',{timeout:5000},async t=>{
 for(const missing of ['identity','completion','asynchronous identity','asynchronous completion','rejected identity','rejected completion'])await t.test(missing,async t=>{
  const dir=await mkdtemp('/private/tmp/ynxpty-no-evidence-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit,retirements=0;
  const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(){},resize(){},kill(){}};
  const recorder=label=>missing===label?undefined:missing==='asynchronous '+label?()=>Promise.resolve():missing==='rejected '+label?()=>false:()=>{};
  const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket,onStarted:recorder('identity'),onExit:recorder('completion'),onAcknowledge(){retirements++;}});await owner.start();onExit({exitCode:0});
  try{const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='exit'));const exit=session.frames.find(frame=>frame.op==='exit');assert.match(exit.recoveryError,/identity|completion/i);assert.equal(retirements,0);session.socket.destroy();}finally{await owner.shutdown();}
 });
});
test('missing or asynchronous durable retirement cannot acknowledge the original task',{timeout:5000},async t=>{
 for(const callback of [undefined,()=>new Promise(()=>{}),()=>false])await t.test(callback?'unconfirmed callback':'missing callback',async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-no-retirement-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit;
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(){},resize(){},kill(){}};const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket,onStarted(pid){assert.equal(pid,12345);},onExit(exit){assert.equal(exit.code,0);},onAcknowledge:callback});await owner.start();onExit({exitCode:0});
 try{const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='exit'));session.send({op:'ack'});await waitFor(()=>session.frames.some(frame=>frame.op==='error'||frame.op==='acknowledged'));assert.ok(session.frames.some(frame=>frame.op==='error'&&frame.retirementUnknown===true));assert.equal(session.frames.some(frame=>frame.op==='acknowledged'),false);session.socket.destroy();}finally{await owner.shutdown();}
 });
});
test('an uncertain terminal retirement is never repeated after reconnect',{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-ack-unknown-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit,attempts=0;
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(){},resize(){},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket,onStarted(pid){assert.equal(pid,12345);},onExit(exit){assert.equal(exit.code,0);},onAcknowledge(){attempts++;throw Error('retirement result unknown');}});await owner.start();onExit({exitCode:0});
 try{const first=client(socket,token,request);await waitFor(()=>first.frames.some(frame=>frame.op==='exit'));first.send({op:'ack'});await waitFor(()=>first.frames.some(frame=>frame.op==='error'));first.socket.destroy();await waitFor(()=>!owner.attached);
  const second=client(socket,token,request);await waitFor(()=>second.frames.some(frame=>frame.op==='exit'));second.send({op:'ack'});await new Promise(resolve=>setTimeout(resolve,40));assert.equal(attempts,1);assert.ok(second.frames.some(frame=>frame.op==='error'&&frame.retirementUnknown===true));second.socket.destroy();
 }finally{await owner.shutdown();}
});
test('an unobserved ConPTY identity cannot publish a completed task',{skip:process.platform==='win32'},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-windows-unknown-');t.after(()=>rm(dir,{recursive:true,force:true}));let onExit,completed=false;const terminal={pid:0,onData(){},onExit(fn){onExit=fn;},write(){},resize(){},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture.exe',args:[],cwd:dir,env:{},request:randomUUID(),token:randomBytes(32).toString('hex'),socket:join(dir,'task.sock'),platform:'win32',onExit(){completed=true;}});assert.equal(owner.hasSpawned,false);await owner.start();assert.equal(owner.hasSpawned,true);assert.equal(owner.pid,0);onExit({exitCode:0});assert.equal(completed,false);assert.match(owner.exited.recoveryError,/identity was not observed/);await owner.shutdown();
});
test('the pinned ConPTY terminal accepts queued input and cancellation without waiting for output',async()=>{
 const vendor=require.resolve('node-pty/lib/windowsTerminal'),source=await readFile(vendor,'utf8'),{transformConptyReady}=await import('./cpp-conpty-ready.mjs');assert.throws(()=>transformConptyReady(source+'\n'),/source changed/);const log=[];let agent;
 class FakeAgent{constructor(){agent=this;this.outSocket=new EventEmitter();this.innerPid=0;this.inSocket=new EventEmitter();this.inSocket.write=value=>log.push(['input',value]);}kill(){log.push(['kill']);}}
 const compiled=new Module(vendor);compiled.filename=vendor;compiled.paths=Module._nodeModulePaths(dirname(vendor));const originalRequire=compiled.require;compiled.require=function(name){return name==='./windowsPtyAgent'?{WindowsPtyAgent:FakeAgent}:originalRequire.call(this,name);};compiled._compile(transformConptyReady(source),vendor);
 const terminal=new compiled.exports.WindowsTerminal('fixture.exe',[],{cwd:tmpdir(),env:{},cols:80,rows:24});terminal.write('input\n');terminal.kill();assert.deepEqual(log,[]);agent.innerPid=12345;agent.outSocket.emit('ready_datapipe');assert.equal(terminal.pid,12345);assert.deepEqual(log,[['input','input\n'],['kill']]);let failure;terminal.on('ynxWriteError',error=>{failure=error;});const expected=Object.assign(new Error('pipe failure'),{code:'EPIPE'});agent.inSocket.emit('error',expected);assert.equal(failure,expected);
});
test('Windows ConPTY staging verifies the retained x64 native and worker closure without executing it',async t=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-conpty-input-'));t.after(()=>rm(root,{recursive:true,force:true}));const original=dirname(dirname(require.resolve('node-pty'))),packageRoot=join(root,'node_modules/node-pty');await mkdir(packageRoot,{recursive:true});await cp(join(original,'lib'),join(packageRoot,'lib'),{recursive:true});await cp(join(original,'package.json'),join(packageRoot,'package.json'));const metadata=JSON.parse(await readFile(join(original,'package.json'),'utf8'));await writeFile(join(root,'package-lock.json'),JSON.stringify({packages:{'node_modules/node-pty':{version:metadata.version}}}));
 await cp(join(original,'prebuilds/win32-x64'),join(packageRoot,'prebuilds/win32-x64'),{recursive:true});await cp(join(original,'prebuilds/win32-x64'),join(root,'lib/prebuilds/win32-x64'),{recursive:true});
 const {stageCppPtyRuntime}=await import('./stage-cpp-pty-runtime.mjs');await stageCppPtyRuntime(root,{platform:'win32',arch:'x64'});const {transformConptyReady}=await import('./cpp-conpty-ready.mjs');assert.equal(await readFile(join(root,'lib/node-pty-js/windowsTerminal.js'),'utf8'),transformConptyReady(await readFile(join(packageRoot,'lib/windowsTerminal.js'),'utf8')));const binary=await readFile(join(root,'lib/prebuilds/win32-x64/conpty.node'));assert.equal(binary.readUInt16LE(0),0x5a4d);assert.equal(binary.readUInt16LE(binary.readUInt32LE(0x3c)+4),0x8664);
 await writeFile(join(root,'lib/prebuilds/win32-x64/conpty.node'),'changed');await assert.rejects(stageCppPtyRuntime(root,{platform:'win32',arch:'x64'}),/differs from the locked/);
});
test('original PTY accepts input after authenticated detach and reattach without relaunch',{skip:process.platform==='win32',timeout:30000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let result;
 const code=`process.stdout.write('READY\\n');process.stdin.on('data',b=>{let s=b.toString();if(s.includes('one'))process.stdout.write('FIRST\\n');if(s.includes('two')){process.stdout.write('SECOND\\n');process.exit(4)}});`;
 const owner=createPtyOwner({pty,command:process.execPath,args:['-e',code],cwd:dir,env:process.env,request,token,socket,onStarted(pid){assert.ok(pid>1);},onExit:value=>{result=value;}});await owner.start();
 try {
  const bad=client(socket,'0'.repeat(64),request);await new Promise(resolve=>bad.socket.once('close',resolve));assert.equal(owner.attached,false);
  const first=client(socket,token,request);await waitFor(()=>first.frames.some(frame=>frame.op==='attached'));await waitFor(()=>first.text().includes('READY'));
  const duplicate=client(socket,token,request);await new Promise(resolve=>duplicate.socket.once('close',resolve));assert.throws(()=>owner.shutdown(),/active original/);
  first.send({op:'input',data:'one\n'});await waitFor(()=>first.text().includes('FIRST'));
  const last=first.frames.filter(frame=>frame.op==='output').at(-1),cursor=last.offset+Buffer.from(last.data,'base64').length;
  first.send({op:'detach'});await new Promise(resolve=>first.socket.once('close',resolve));await waitFor(()=>!owner.attached);
  const second=client(socket,token,request,cursor);await waitFor(()=>second.frames.some(frame=>frame.op==='attached'));assert.equal(second.text(),'');
  second.send({op:'resize',cols:100,rows:31});second.send({op:'input',data:'two\n'});await waitFor(()=>second.frames.some(frame=>frame.op==='exit'));
  assert.match(second.text(),/SECOND/);assert.deepEqual(result,{code:4,signal:null});assert.equal(owner.pid>1,true);second.socket.destroy();
 } finally { if(!owner.exited){owner.cancel();await waitFor(()=>owner.exited);}await owner.shutdown(); }
});
test('oversized outer terminal resize keeps the original PTY attached and interactive',{skip:process.platform==='win32',timeout:10000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-resize-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');
 const owner=createPtyOwner({pty,command:process.execPath,args:['-e',"process.stdout.write('READY\\n');process.stdin.once('data',()=>{process.stdout.write('DONE\\n');process.exit(0)})"],cwd:dir,env:process.env,request,token,socket});await owner.start();
 try{const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='attached'));await waitFor(()=>session.text().includes('READY'));
  session.send(terminalResizeFrame({columns:1200,rows:24}));await new Promise(resolve=>setTimeout(resolve,80));assert.equal(session.socket.destroyed,false);
  session.send({op:'input',data:'go\n'});await waitFor(()=>session.frames.some(frame=>frame.op==='exit'));assert.match(session.text(),/DONE/);session.socket.destroy();
 }finally{if(!owner.exited){owner.cancel();await waitFor(()=>owner.exited);}await owner.shutdown();}
});
test('outer PTY resize ignores transient invalid dimensions and bounds large dimensions',()=>{
 for(const dimensions of [{columns:0,rows:24},{columns:80,rows:0},{columns:-1,rows:24},{columns:80.5,rows:24},{columns:undefined,rows:24}])assert.equal(terminalResizeFrame(dimensions),undefined);
 assert.deepEqual(terminalResizeFrame({columns:1200,rows:1500}),{op:'resize',cols:1000,rows:1000});assert.deepEqual(terminalResizeFrame({columns:80,rows:24}),{op:'resize',cols:80,rows:24});
});
for(const operation of ['input','resize'])test(`a failing PTY ${operation} reports an unknown control without retiring the original owner`,{timeout:4000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-control-error-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit,kills=0,calls=0;
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(){calls++;throw Error('original input failure');},resize(){calls++;throw Error('original resize failure');},kill(){kills++;}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket});await owner.start();
 try{const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='attached'));
  session.send(operation==='input'?{op:'input',data:'abc'}:{op:'resize',cols:80,rows:24});await waitFor(()=>session.frames.some(frame=>frame.op==='error'));
  assert.match(session.frames.find(frame=>frame.op==='error').message,/unknown/i);session.send({op:'input',data:'must not replay'});await waitFor(()=>session.frames.filter(frame=>frame.op==='error').length===2);
  assert.equal(calls,1);assert.equal(kills,0);assert.equal(owner.exited,undefined);session.socket.destroy();await waitFor(()=>!owner.attached);
  const reconnected=client(socket,token,request);await waitFor(()=>reconnected.frames.some(frame=>frame.op==='error'));assert.match(reconnected.frames.find(frame=>frame.op==='error').message,/unknown/i);assert.equal(calls,1);reconnected.socket.destroy();
 }finally{onExit({exitCode:0});await owner.shutdown();}
});
test('a real PTY continues output and records its natural exit after an input control failure',{skip:process.platform==='win32',timeout:10000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-control-live-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let result;
 const wrapped={spawn(...args){const child=pty.spawn(...args);child.write=()=>{throw Error('injected original input failure');};return child;}};
 const code="process.stdout.write('READY\\n');setTimeout(()=>process.stdout.write('STILL_RUNNING\\n'),150);setTimeout(()=>process.exit(7),350)";
 const owner=createPtyOwner({pty:wrapped,command:process.execPath,args:['-e',code],cwd:dir,env:process.env,request,token,socket,onStarted(pid){assert.ok(pid>1);},onExit:value=>result=value});await owner.start();
 try{const session=client(socket,token,request);await waitFor(()=>session.text().includes('READY'));session.send({op:'input',data:'x'});await waitFor(()=>session.frames.some(frame=>frame.op==='error'));
  await waitFor(()=>session.frames.some(frame=>frame.op==='exit'));assert.match(session.text(),/STILL_RUNNING/);assert.deepEqual(result,{code:7,signal:null});session.socket.destroy();
 }finally{if(!owner.exited){owner.cancel();await waitFor(()=>owner.exited);}await owner.shutdown();}
});
test('a staged real PTY retries backpressure and reports a later asynchronous failure without replay',{skip:process.platform!=='darwin',timeout:10000},async t=>{
 const root=await mkdtemp('/private/tmp/ynxpty-async-write-');t.after(()=>rm(root,{recursive:true,force:true}));const packageRoot=dirname(dirname(require.resolve('node-pty'))),metadata=JSON.parse(await readFile(join(packageRoot,'package.json'),'utf8'));
 await mkdir(join(root,'node_modules/node-pty'),{recursive:true});await mkdir(join(root,'lib/prebuilds',process.platform+'-'+process.arch),{recursive:true});
 await cp(join(packageRoot,'package.json'),join(root,'node_modules/node-pty/package.json'));await cp(join(packageRoot,'lib'),join(root,'node_modules/node-pty/lib'),{recursive:true});await cp(join(packageRoot,'prebuilds',process.platform+'-'+process.arch),join(root,'node_modules/node-pty/prebuilds',process.platform+'-'+process.arch),{recursive:true});
 for(const name of ['pty.node','spawn-helper'])await cp(join(packageRoot,'prebuilds',process.platform+'-'+process.arch,name),join(root,'lib/prebuilds',process.platform+'-'+process.arch,name));await writeFile(join(root,'package-lock.json'),JSON.stringify({packages:{'node_modules/node-pty':{version:metadata.version}}}));
 const {stageCppPtyRuntime}=await import('./stage-cpp-pty-runtime.mjs');await stageCppPtyRuntime(root);const staged=createRequire(join(root,'lib/node-pty-js/index.js'))('./index.js'),request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(root,'task.sock');let terminal,writes=0;
 const owner=createPtyOwner({pty:{spawn(...args){terminal=staged.spawn(...args);return terminal;}},command:process.execPath,args:['-e',"process.stdin.on('data',d=>process.stdout.write('GOT:'+d))"],cwd:root,env:process.env,request,token,socket});await owner.start();
 let phase='backpressure';const io=require('node:fs'),originalWrite=io.write;io.write=function(fd,...args){if(fd===terminal._writeStream._fd){writes++;const callback=args.at(-1);if(phase==='backpressure'&&writes===1){setImmediate(()=>callback(Object.assign(Error('retry later'),{code:'EAGAIN'})));return;}if(phase==='failure'){setImmediate(()=>callback(Object.assign(Error('original asynchronous write failed'),{code:'EIO'})));return;}}return originalWrite.call(this,fd,...args);};
 try{const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='attached'));session.send({op:'input',data:'first\n'});await waitFor(()=>session.text().includes('GOT:first'));
  assert.equal(writes,2);assert.equal(session.frames.some(frame=>frame.op==='error'),false);phase='failure';session.send({op:'input',data:'second'});await waitFor(()=>session.frames.some(frame=>frame.op==='error'&&frame.controlUnknown===true));
  session.send({op:'input',data:'third'});await waitFor(()=>session.frames.filter(frame=>frame.op==='error').length===2);assert.equal(writes,3);assert.equal(owner.exited,undefined);session.socket.destroy();
 }finally{io.write=originalWrite;if(!owner.exited){owner.cancel();await waitFor(()=>owner.exited);}await owner.shutdown();}
});
test('only the exact retained Unix PTY source accepts write-error instrumentation',async()=>{
 const source=await readFile(require.resolve('node-pty/lib/unixTerminal'),'utf8'),{transformUnixWriteError}=await import('./cpp-unix-write-error.mjs');
 assert.match(transformUnixWriteError(source),/ynxWriteError/);assert.throws(()=>transformUnixWriteError(source+'\n'),/source changed/);
});
test('an asynchronous write failure while detached is reported to the next original controller',{timeout:5000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-async-detached-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let onExit,calls=0;
 const terminal=new EventEmitter();Object.assign(terminal,{pid:12345,onData(){},onExit(fn){onExit=fn;},write(){calls++;},resize(){},kill(){}});
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:dir,env:{},request,token,socket,platform:'darwin'});await owner.start();
 try{terminal.emit('ynxWriteError',Error('original write failed'));const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='error'));assert.equal(session.frames.find(frame=>frame.op==='error').controlUnknown,true);session.send({op:'input',data:'do not replay'});await new Promise(resolve=>setTimeout(resolve,40));assert.equal(calls,0);session.socket.destroy();}
 finally{onExit({exitCode:0});await owner.shutdown();}
});
test('a bounded replay reports a gap and authenticated cancellation waits for the original PTY exit',{skip:process.platform==='win32',timeout:30000},async t=>{
 const dir=await mkdtemp('/private/tmp/ynxpty-');t.after(()=>rm(dir,{recursive:true,force:true}));const request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(dir,'task.sock');let result;
 const code=`process.stdout.write('X'.repeat(6000));setTimeout(()=>{},30000);`;
 const owner=createPtyOwner({pty,command:process.execPath,args:['-e',code],cwd:dir,env:process.env,request,token,socket,maxBytes:1024,onStarted(pid){assert.ok(pid>1);},onExit:value=>{result=value;}});await owner.start();
 try {
  await waitFor(()=>owner.offset>=6000);const session=client(socket,token,request);await waitFor(()=>session.frames.some(frame=>frame.op==='attached'));
  await waitFor(()=>session.frames.some(frame=>frame.op==='gap'));assert.ok(session.frames.find(frame=>frame.op==='gap').droppedBytes>0);
  session.send({op:'cancel'});await waitFor(()=>session.frames.some(frame=>frame.op==='exit'));assert.equal(result.signal,'SIGTERM');session.socket.destroy();
 } finally {if(!owner.exited){owner.cancel();await waitFor(()=>owner.exited);}await owner.shutdown();}
});
test('bound original terminal remains discoverable through exit until explicit acknowledgement',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-profile-'),workspace=join(base,'workspace'),profile=join(base,'profile');await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});
 const root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
 const ipc=await mkdtemp(join(root,'12345678-'));t.after(async()=>{await rm(ipc,{recursive:true,force:true});await rm(base,{recursive:true,force:true});});
 const projectId=randomUUID(),request=randomUUID(),token=randomBytes(32).toString('hex'),socketName='cpp-'+randomBytes(8).toString('hex')+'.sock',socket=join(ipc,socketName);
 await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile},journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);
 const owner=createPtyOwner({pty,command:process.execPath,args:['-e',`process.stdout.write('REPLAY\\n');process.stdin.once('data',()=>process.exit(0));`],cwd:workspace,env:process.env,request,token,socket,
  onListening:()=>journal.publishTerminal(request,{ipc,socketName,token}),onStarted:pid=>journal.recordSupervisedTarget(request,pid),onExit:value=>journal.finish(request,value),onInput:id=>journal.terminalInputRecord(request,id,false),onInputObserved:id=>journal.terminalInputRecord(request,id,true),onAcknowledge:()=>journal.terminalAcknowledged(request,token)});
 await owner.start();try{
  const original=journal.listTerminals();assert.equal(original.length,1);assert.equal(original[0].request,request);
  const session=client(socket,token,request);await waitFor(()=>session.text().includes('REPLAY'));session.send({op:'input',sequence:1,data:'done\n'});await waitFor(()=>session.frames.some(frame=>frame.op==='input-accepted'&&frame.sequence===1));session.send({op:'input-observed',sequence:1});await waitFor(()=>session.frames.some(frame=>frame.op==='input-confirmed'&&frame.sequence===1));await waitFor(()=>session.frames.some(frame=>frame.op==='exit'));
  assert.equal(createCppTaskIntent(env).listTerminals().length,1);session.send({op:'ack'});await waitFor(()=>session.frames.some(frame=>frame.op==='acknowledged'));
  assert.deepEqual(createCppTaskIntent(env).listTerminals(),[]);assert.ok((await readFile(join(profile,'ynx-cpp-task-intent-v1','terminal-closed',request+'.json'))).length>0);journal.assertClear();
 }finally{if(!owner.exited){owner.cancel();await waitFor(()=>owner.exited);}await owner.shutdown();}
});
test('the locked Theia PTY JS runs beside its existing native prebuild',{skip:process.platform==='win32',timeout:30000},async t=>{
 const root=await mkdtemp('/private/tmp/ynxpty-stage-');t.after(()=>rm(root,{recursive:true,force:true}));const packageRoot=dirname(dirname(require.resolve('node-pty'))),metadata=JSON.parse(await readFile(join(packageRoot,'package.json'),'utf8'));
 await mkdir(join(root,'node_modules/node-pty'),{recursive:true});await mkdir(join(root,'lib/prebuilds',process.platform+'-'+process.arch),{recursive:true});
 await cp(join(packageRoot,'package.json'),join(root,'node_modules/node-pty/package.json'));await cp(join(packageRoot,'lib'),join(root,'node_modules/node-pty/lib'),{recursive:true});
 await cp(join(packageRoot,'prebuilds',process.platform+'-'+process.arch),join(root,'node_modules/node-pty/prebuilds',process.platform+'-'+process.arch),{recursive:true});
 for(const name of ['pty.node','spawn-helper'])await cp(join(packageRoot,'prebuilds',process.platform+'-'+process.arch,name),join(root,'lib/prebuilds',process.platform+'-'+process.arch,name));
 await writeFile(join(root,'package-lock.json'),JSON.stringify({packages:{'node_modules/node-pty':{version:metadata.version}}}));
 const {stageCppPtyRuntime}=await import('./stage-cpp-pty-runtime.mjs');await stageCppPtyRuntime(root);
 const staged=createRequire(join(root,'lib/node-pty-js/index.js'))('./index.js'),terminal=staged.spawn('/usr/bin/printf',['stage-ok'],{cwd:root,env:process.env,name:'xterm',cols:80,rows:24});let output='';terminal.onData(data=>output+=data);
 const result=await new Promise(resolve=>terminal.onExit(resolve));assert.equal(result.exitCode,0);assert.equal(output,'stage-ok');
});
test('only the original project session and socket qualify for a recovery sandbox exception',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const {originalCppTerminalSessions}=await import('../../../desktop/local-workbench-ipc.mjs'),workspace=await mkdtemp('/private/tmp/ynxpty-project-'),root=`/private/tmp/yi-${process.getuid()}`;
 try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}const ipc=await mkdtemp(join(root,'0123abcd-')),name=ipc.slice(root.length+1),metadata=ipc+'.json',stat=await lstat(ipc);
 const projectId=randomUUID(),request=randomUUID(),token=randomBytes(32).toString('hex'),socketName='cpp-'+randomBytes(8).toString('hex')+'.sock',server=createServer(connection=>connection.destroy());
 await writeFile(metadata,JSON.stringify({schemaVersion:1,name,projectId,workspaceSha256:createHash('sha256').update(workspace).digest('hex'),token:randomBytes(16).toString('hex'),ownerPid:process.pid,backendPid:process.pid,phase:'running',dev:stat.dev,ino:stat.ino}),{flag:'wx',mode:0o600});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(join(ipc,socketName),resolve);});
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(metadata,{force:true});await rm(ipc,{recursive:true,force:true});await rm(workspace,{recursive:true,force:true});});
 const record={request,projectId,workspace,ipc,socketName,token},context={id:projectId,workspace};assert.deepEqual(await originalCppTerminalSessions(context,[record]),[ipc]);
 assert.deepEqual(await originalCppTerminalSessions(context,[{...record,projectId:randomUUID()},{...record,socketName:'../foreign.sock'}]),[]);
 assert.deepEqual(await originalCppTerminalSessions({...context,id:randomUUID()},[record]),[]);
 const {admitLocalCppRecovery,localWorkbenchSandboxPolicy}=await import('../../../desktop/local-workbench.mjs'),profile=await mkdtemp('/private/tmp/ynxpty-policy-'),nextIpc=await mkdtemp(join(root,'deadbeef-'));
 t.after(async()=>{await rm(profile,{recursive:true,force:true});await rm(nextIpc,{recursive:true,force:true});});
 const bound={...context,profile,temporary:workspace,ipcTemporary:nextIpc},admission=await admitLocalCppRecovery(bound,[record]);
 const runtimeRoot=process.execPath.startsWith('/opt/homebrew/')?'/opt/homebrew':process.execPath.startsWith('/usr/local/Cellar/')?'/usr/local':dirname(dirname(process.execPath));
 const input={node:process.execPath,lockHelper:'/usr/bin/true',runtime:{root:runtimeRoot},context:bound,port:43873,cppRecovery:admission};const policy=localWorkbenchSandboxPolicy(input);
 assert.throws(()=>localWorkbenchSandboxPolicy({...input,cppRecovery:{}}),/original project binding/);
 const child=spawn('/usr/bin/sandbox-exec',['-p',policy,process.execPath,'-e',`const net=require('node:net');const s=net.createConnection(${JSON.stringify(join(ipc,socketName))});s.once('connect',()=>process.exit(0));s.once('error',e=>{process.stderr.write(e.message);process.exit(1)});`],{env:{PATH:process.env.PATH},stdio:['ignore','pipe','pipe']});let stderr='';child.stderr.on('data',value=>stderr+=value);
 const exit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});assert.equal(exit,0,stderr);
});
