import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import Module, { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
const require=createRequire(import.meta.url),ptyModule=require('node-pty');
const {createCppTaskIntent}=require('../../../native/ynx-cpp/src/cpp-task-intent.cjs');
const {createRecoveredTerminal}=require('../../../native/ynx-cpp/src/cpp-terminal-recovery.cjs');
const {createPtyOwner:createProductionPtyOwner}=require('../../ynx-workbench/lib/cpp-pty-owner.cjs');
// Standalone socket fixtures have no project journal; real recovery fixtures
// provide their own publication callback and exercise durable records.
const createPtyOwner=options=>createProductionPtyOwner({onListening(){},...options});
function emitter(){const listeners=new Set();return{event:fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};},fire:value=>{for(const fn of listeners)fn(value);},dispose:()=>listeners.clear()};}
async function waitFor(check){const deadline=Date.now()+10000;for(;;){const value=check();if(value)return value;if(Date.now()>deadline)throw Error('Timed out waiting for recovered terminal');await new Promise(resolve=>setTimeout(resolve,20));}}
test('unavailable terminal shows a bounded first failure without terminal control bytes',()=>{
 for(const control of [{firstFailure:'first\u001b[31m failure\nsecond'}, {firstFailureUnavailable:true}]){
  let text='';const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
  const view=createRecoveredTerminal(vscode,{terminalLocation(){throw Error('socket unavailable');}},{request:randomUUID(),...control});try{assert.match(text,/task record is retained/i);if(control.firstFailure){assert.match(text,/first.*failure.*second/);assert.equal(text.includes('\u001b'),false);}else assert.match(text,/failure record could not be read/i);}finally{view.pty.close();}
 }
});
for(const pending of [true,false])test('unavailable original terminal requires input review with '+(pending?'pending':'complete-looking')+' journal',{skip:process.platform!=='darwin'},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-offline-input-'),workspace=join(base,'workspace'),profile=join(base,'profile');await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});
 const root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}const ipc=await mkdtemp(join(root,'ab34cd56-'));
 t.after(async()=>{await rm(ipc,{recursive:true,force:true});await rm(base,{recursive:true,force:true});});
 const projectId=randomUUID(),request=randomUUID(),id=randomUUID(),socketName='cpp-'+randomBytes(8).toString('hex')+'.sock';await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile},owner=createCppTaskIntent(env);owner.prepare(request);owner.claimSupervisor(request);owner.initializeTerminalInputJournal(request);owner.terminalInputRecord(request,id,false);if(!pending)owner.terminalInputRecord(request,id,true);
 let text='';const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,createCppTaskIntent(env),{ipc,socketName,request,token:randomBytes(32).toString('hex')});try{assert.match(text,/task record is retained/i);assert.match(text,/input needs review.*unknown/i);assert.equal(view.ended,false);assert.equal(view.acknowledge(),false);assert.throws(()=>owner.assertClear(),/unresolved/i);}finally{view.pty.close();}
});
test('a receipt after project invalidation keeps the original input unknown and never confirms it',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-scope-receipt-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex'),frames=[],clients=new Set();let current=true,clientSocket,text='';
 const server=createServer(client=>{clientSocket=client;clients.add(client);client.on('close',()=>clients.delete(client));let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);frames.push(frame);if(frame.op==='attach')client.write(JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token},{isCurrent:()=>current});t.after(async()=>{view.pty.close();for(const client of clients)client.destroy();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>frames.some(frame=>frame.op==='attach'));await new Promise(resolve=>setTimeout(resolve,30));view.pty.handleInput('original');await waitFor(()=>frames.some(frame=>frame.op==='input'));current=false;clientSocket.write(JSON.stringify({op:'input-accepted',sequence:1})+'\n');await waitFor(()=>text.includes('outcome is unknown'));view.pty.handleInput('later');await new Promise(resolve=>setTimeout(resolve,30));assert.equal(frames.filter(frame=>frame.op==='input').length,1);assert.equal(frames.filter(frame=>frame.op==='input-observed').length,0);
});
test('closed recovered views reject late input, resize and acknowledgement',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-closed-control-'),socketPath=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex'),server=createServer();
 await new Promise((resolve,reject)=>server.listen(socketPath,resolve).once('error',reject));t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 for(const ended of [false,true]){
  const socket=new EventEmitter(),frames=[];socket.destroyed=false;socket.writableLength=0;socket.setEncoding=()=>socket;socket.write=value=>{frames.push(JSON.parse(value));return true;};socket.end=()=>{};socket.destroy=()=>{socket.destroyed=true;};
  const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal(){return{show(){}};}}};const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socketPath},{ipc:base,socketName:'original.sock',request,token},{connect:()=>socket});
  view.pty.open();socket.emit('connect');socket.emit('data',JSON.stringify({op:'attached',first:0,next:0})+'\n');if(ended)socket.emit('data',JSON.stringify({op:'exit',code:0,signal:null})+'\n');
  view.pty.close();const prior=frames.length;view.pty.handleInput('late');view.pty.setDimensions({columns:90,rows:30});socket.emit('connect');socket.emit('data',JSON.stringify({op:'attached',first:0,next:0})+'\n');assert.equal(view.acknowledge(),false);assert.equal(frames.length,prior);
 }
});
test('a recovery failure field never authorizes acknowledgement even when its value is falsy',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-falsy-failure-'),socketPath=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex'),server=createServer();
 await new Promise((resolve,reject)=>server.listen(socketPath,resolve).once('error',reject));t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 for(const recoveryError of ['',null,false]){
  const socket=new EventEmitter(),frames=[];socket.destroyed=false;socket.writableLength=0;socket.setEncoding=()=>socket;socket.write=value=>{frames.push(JSON.parse(value));return true;};socket.end=()=>{};socket.destroy=()=>{socket.destroyed=true;};
  const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal(){return{show(){}};}}};const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socketPath},{ipc:base,socketName:'original.sock',request,token},{connect:()=>socket});
  try{view.pty.open();socket.emit('connect');socket.emit('data',JSON.stringify({op:'attached',first:0,next:0})+'\n'+JSON.stringify({op:'exit',code:0,signal:null,recoveryError})+'\n');
   assert.equal(view.ended,false);assert.equal(view.canAcknowledge,false);assert.equal(view.acknowledge(),false);assert.equal(frames.some(frame=>frame.op==='ack'),false);
  }finally{view.pty.close();}
 }
});
test('an incomplete original exit never authorizes terminal acknowledgement',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-invalid-exit-'),socketPath=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex'),server=createServer();
 await new Promise((resolve,reject)=>server.listen(socketPath,resolve).once('error',reject));t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 for(const exit of [{},{code:null,signal:null},{code:-1,signal:null},{code:0,signal:'SIGTERM'},{code:null,signal:'invalid'},{code:0,signal:null,unknownSignal:9}]){
  const socket=new EventEmitter(),frames=[];socket.destroyed=false;socket.writableLength=0;socket.setEncoding=()=>socket;socket.write=value=>{frames.push(JSON.parse(value));return true;};socket.end=()=>{};socket.destroy=()=>{socket.destroyed=true;};
  const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal(){return{show(){}};}}};const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socketPath},{ipc:base,socketName:'original.sock',request,token},{connect:()=>socket});
  try{view.pty.open();socket.emit('connect');socket.emit('data',JSON.stringify({op:'attached',first:0,next:0})+'\n'+JSON.stringify({op:'exit',...exit})+'\n');assert.equal(view.ended,false);assert.equal(view.canAcknowledge,false);assert.equal(view.acknowledge(),false);assert.equal(frames.some(frame=>frame.op==='ack'),false);}
  finally{view.pty.close();}
 }
});
test('closing a recovered terminal twice detaches and notifies exactly once',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-close-once-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let attached=false,closes=0;const frames=[],clients=new Set();
 const server=createServer(client=>{clients.add(client);client.on('close',()=>clients.delete(client));let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);frames.push(frame);if(frame.op==='attach'){attached=true;client.write(JSON.stringify({op:'attached',first:0,next:0})+'\n');}}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal(){return{show(){}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token},{onClose:()=>closes++});t.after(async()=>{view.pty.close();for(const client of clients)client.destroy();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 view.pty.open();await waitFor(()=>attached);await new Promise(resolve=>setTimeout(resolve,20));view.pty.close();view.pty.close();await waitFor(()=>frames.some(frame=>frame.op==='detach'));assert.equal(closes,1);assert.equal(frames.filter(frame=>frame.op==='detach').length,1);
});
test('reopening a recovered terminal preserves its original connection and input',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-reopen-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let connections=0,attached=false;const clients=new Set(),inputs=[];
 const server=createServer(client=>{connections++;clients.add(client);client.on('close',()=>clients.delete(client));let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach'){attached=true;client.write(JSON.stringify({op:'attached',first:0,next:0})+'\n');}else if(frame.op==='input')inputs.push(frame.data);}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal(){return{show(){}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});t.after(async()=>{view.pty.close();for(const client of clients)client.destroy();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 view.pty.open();await waitFor(()=>attached);view.pty.open({columns:100,rows:30});await new Promise(resolve=>setTimeout(resolve,60));assert.equal(connections,1);
 view.pty.handleInput('hello');await waitFor(()=>inputs.length);assert.deepEqual(inputs,['hello']);
});
test('input during original attachment waits for authenticated task readiness',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-attach-input-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let clientSocket,received=false,text='';const inputs=[];
 const server=createServer(client=>{clientSocket=client;let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach')received=true;else if(frame.op==='input')inputs.push(frame.data);}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>received);view.pty.handleInput('early');await new Promise(resolve=>setTimeout(resolve,30));assert.deepEqual(inputs,[]);
 clientSocket.write(JSON.stringify({op:'attached',first:0,next:0})+'\n');await waitFor(()=>inputs.length===1);assert.deepEqual(inputs,['early']);assert.doesNotMatch(text,/input was not sent/i);
});
test('input waiting for original attachment is not replayed after a disconnect',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-attach-loss-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let connections=0,first,text='';const inputs=[];
 const server=createServer(client=>{const number=++connections;if(number===1)first=client;let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach'&&number>1)client.write(JSON.stringify({op:'attached',first:0,next:0})+'\n');else if(frame.op==='input')inputs.push(frame.data);}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>connections===1);view.pty.handleInput('early');first.destroy();await waitFor(()=>connections===2);await new Promise(resolve=>setTimeout(resolve,30));view.pty.handleInput('later');await new Promise(resolve=>setTimeout(resolve,30));assert.deepEqual(inputs,[]);assert.match(text,/queued terminal input was not sent/i);
});
test('input waiting for a stalled attachment expires without late dispatch',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-attach-stall-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let clientSocket,received=false,text='';const inputs=[];
 const server=createServer(client=>{clientSocket=client;let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach')received=true;else if(frame.op==='input')inputs.push(frame.data);}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token},{replayTimeoutMs:25});t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>received);view.pty.handleInput('early');await waitFor(()=>text.includes('input was not sent'));clientSocket.write(JSON.stringify({op:'attached',first:0,next:0})+'\n');await new Promise(resolve=>setTimeout(resolve,50));view.pty.handleInput('later');assert.deepEqual(inputs,[]);
});
test('recovered input overflow stops later input on the same attachment',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-input-full-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let connected=false,text='';const inputs=[];
 const server=createServer(client=>{let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach'){connected=true;client.write(JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');}else if(frame.op==='input')inputs.push(frame.data);}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});
 t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>connected);await new Promise(resolve=>setTimeout(resolve,30));view.pty.handleInput('a'.repeat(1024*1024+1));view.pty.handleInput('later');await new Promise(resolve=>setTimeout(resolve,50));
 assert.match(text,/input queue is full/i);assert.deepEqual(inputs,[]);
});
test('recovered input overflow still confirms an already dispatched input',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-input-pending-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let connected=false,text='',clientSocket,observed=0;const inputs=[];
 const server=createServer(client=>{clientSocket=client;let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach'){connected=true;client.write(JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');}else if(frame.op==='input')inputs.push(frame.data);else if(frame.op==='input-observed'){observed++;client.write(JSON.stringify({op:'input-confirmed',sequence:frame.sequence})+'\n');}}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});
 t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>connected);await new Promise(resolve=>setTimeout(resolve,30));view.pty.handleInput('first');await waitFor(()=>inputs.length===1);
 view.pty.handleInput('a'.repeat(1024*1024));view.pty.handleInput('later');clientSocket.write(JSON.stringify({op:'input-accepted',sequence:1})+'\n');
 await waitFor(()=>observed===1);await new Promise(resolve=>setTimeout(resolve,50));assert.deepEqual(inputs,['first']);assert.match(text,/input queue is full/i);
});
test('cold recovery reconnects to the original socket when it appears after the view opens', { timeout: 5000 }, async t => {
 const base=await mkdtemp('/private/tmp/ynxpty-late-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let text='',connections=0;
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>{text+=value;});return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});
 const server=createServer(client=>{connections++;client.once('data',data=>{const frame=JSON.parse(data.toString().trim());assert.equal(frame.request,request);assert.equal(frame.token,token);assert.equal(frame.cursor,0);client.write(JSON.stringify({op:'attached',first:0,next:Buffer.byteLength('ORIGINAL READY')})+'\n'+JSON.stringify({op:'output',offset:0,data:Buffer.from('ORIGINAL READY').toString('base64')})+'\n');});});
 t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));
 await waitFor(()=>text.includes('ORIGINAL READY'));assert.equal(connections,1);
});
test('closing an unavailable recovery view cancels its pending reconnect', async () => {
 let lookups=0;const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation(){lookups++;throw Error('original unavailable');}},{});
 assert.equal(lookups,1);view.pty.close();await new Promise(resolve=>setTimeout(resolve,350));assert.equal(lookups,1);
});
test('a completed original terminal reconnects before explicit acknowledgement', {timeout:5000}, async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-ended-reconnect-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let connections=0,acks=0,text='';
 const server=createServer(client=>{const number=++connections;let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach'){client.write(JSON.stringify({op:'attached',first:0,next:frame.cursor})+'\n'+JSON.stringify({op:'exit',code:0,signal:null})+'\n',()=>{if(number===1)client.destroy();});}else if(frame.op==='ack'){acks++;client.write(JSON.stringify({op:'acknowledged'})+'\n');}}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});
 t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>view.ended);await new Promise(resolve=>setTimeout(resolve,700));assert.equal(connections,2);assert.equal(await view.acknowledge(),true);await waitFor(()=>acks===1);assert.match(text,/task ended/);
});
test('an exit before the advertised replay is complete cannot retire the original task', {timeout:5000}, async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-incomplete-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let connections=0,acks=0,text='';
 const server=createServer(client=>{const number=++connections;client.setEncoding('utf8');client.once('data',data=>{const frame=JSON.parse(data.toString().trim());assert.equal(frame.cursor,0);const attached=JSON.stringify({op:'attached',first:0,next:3,exited:true})+'\n',exit=JSON.stringify({op:'exit',code:0,signal:null})+'\n';client.write(attached+(number===1?'':JSON.stringify({op:'output',offset:0,data:Buffer.from('abc').toString('base64')})+'\n')+exit);});client.on('data',data=>{if(data.includes('"op":"ack"'))acks++;});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await new Promise(resolve=>setTimeout(resolve,100));assert.equal(view.ended,false);assert.equal(view.acknowledge(),false);assert.equal(acks,0);await waitFor(()=>connections===2&&view.ended);assert.match(text,/abc/);
});
test('noncanonical original output is rejected without advancing the recovery cursor', {timeout:5000}, async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-output-invalid-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let connections=0,text='';
 const server=createServer(client=>{const number=++connections;client.once('data',data=>{const frame=JSON.parse(data.toString().trim());assert.equal(frame.cursor,0);client.write(JSON.stringify({op:'attached',first:0,next:1})+'\n'+JSON.stringify({op:'output',offset:0,data:number===1?'YR==':'YQ=='})+'\n');});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>connections===2&&text.includes('a'));assert.equal(text,'a');
});
test('input is not sent until the original terminal replay has finished', {timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-replay-input-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let text='',connected,release;const inputs=[],ready=new Promise(resolve=>connected=resolve);
 const server=createServer(client=>{let buffer='';release=()=>client.write(JSON.stringify({op:'output',offset:0,data:Buffer.from('abc').toString('base64')})+'\n');client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach'){client.write(JSON.stringify({op:'attached',first:0,next:3})+'\n');connected();}else if(frame.op==='input')inputs.push(frame.data);}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});
 t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});await ready;await new Promise(resolve=>setTimeout(resolve,20));view.pty.handleInput('before');await new Promise(resolve=>setTimeout(resolve,30));assert.deepEqual(inputs,[]);release();await waitFor(()=>text.includes('abc'));view.pty.handleInput('after');await waitFor(()=>inputs.length===2);assert.deepEqual(inputs,['before','after']);
});
test('unsent input queued during replay is never replayed after disconnect',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-replay-disconnect-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let text='',connections=0,first;const inputs=[];
 const server=createServer(client=>{const number=++connections;if(number===1)first=client;let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach')client.write(JSON.stringify({op:'attached',first:0,next:number===1?3:0,inputReceipts:true})+'\n');else if(frame.op==='input')inputs.push(frame.data);}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>connections===1);await new Promise(resolve=>setTimeout(resolve,30));view.pty.handleInput('before');first.destroy();await waitFor(()=>connections===2);await new Promise(resolve=>setTimeout(resolve,30));view.pty.handleInput('after');await new Promise(resolve=>setTimeout(resolve,30));
 assert.deepEqual(inputs,[]);assert.match(text,/queued terminal input was not sent/i);
});
test('input waiting on stalled recovery is reported unsent and not sent later',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-replay-stall-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let text='',clientSocket,connected=false;const inputs=[];
 const server=createServer(client=>{clientSocket=client;let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach'){connected=true;client.write(JSON.stringify({op:'attached',first:0,next:3,inputReceipts:true})+'\n');}else if(frame.op==='input')inputs.push(frame.data);}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token},{replayTimeoutMs:25});t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>connected);await new Promise(resolve=>setTimeout(resolve,20));view.pty.handleInput('queued');await waitFor(()=>/input was not sent/i.test(text));
 clientSocket.write(JSON.stringify({op:'output',offset:0,data:Buffer.from('abc').toString('base64')})+'\n');await waitFor(()=>text.includes('abc'));view.pty.handleInput('later');await new Promise(resolve=>setTimeout(resolve,30));assert.deepEqual(inputs,[]);
});
test('original replay progress renews the queued input deadline',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-replay-progress-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let text='',clientSocket,connected=false;const inputs=[];
 const server=createServer(client=>{clientSocket=client;let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach'){connected=true;client.write(JSON.stringify({op:'attached',first:0,next:2})+'\n');}else if(frame.op==='input')inputs.push(frame.data);}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token},{replayTimeoutMs:200});t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>connected);await new Promise(resolve=>setTimeout(resolve,20));view.pty.handleInput('queued');await new Promise(resolve=>setTimeout(resolve,120));clientSocket.write(JSON.stringify({op:'output',offset:0,data:Buffer.from('a').toString('base64')})+'\n');await waitFor(()=>text.includes('a'));
 await new Promise(resolve=>setTimeout(resolve,120));clientSocket.write(JSON.stringify({op:'output',offset:1,data:Buffer.from('b').toString('base64')})+'\n');await waitFor(()=>inputs.length===1);assert.deepEqual(inputs,['queued']);assert.doesNotMatch(text,/input was not sent/i);
});
test('a changed exit on reconnect cannot acknowledge the original terminal', {timeout:5000}, async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-exit-conflict-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let connections=0,acks=0,text='';
 const server=createServer(client=>{const number=++connections;client.setEncoding('utf8');client.on('data',data=>{for(const line of data.trim().split('\n')){const frame=JSON.parse(line);if(frame.op==='attach')client.write(JSON.stringify({op:'attached',first:0,next:frame.cursor})+'\n'+JSON.stringify({op:'exit',code:number===1?0:1,signal:null})+'\n',()=>{if(number===1)client.destroy();});else if(frame.op==='ack')acks++;}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});
 t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>text.includes('exit changed'));assert.equal(view.acknowledge(),false);assert.equal(acks,0);
});
test('recovered terminal acknowledgement waits for the original owner receipt', {timeout:5000}, async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-ack-wait-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let original,acks=0;
 const server=createServer(client=>{let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach')client.write(JSON.stringify({op:'attached',first:0,next:frame.cursor})+'\n'+JSON.stringify({op:'exit',code:0,signal:null})+'\n');else if(frame.op==='ack'){acks++;original=client;}}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>view.ended);assert.equal(view.canAcknowledge,true);let settled=false;const outcome=Promise.resolve(view.acknowledge()).then(value=>(settled=true,value));await waitFor(()=>acks===1);assert.equal(view.canAcknowledge,false);assert.equal(settled,false);original.write(JSON.stringify({op:'acknowledged'})+'\n');assert.equal(await outcome,true);assert.equal(view.canAcknowledge,false);
});
test('a lost explicit acknowledgement is not replayed after disconnect', {timeout:5000}, async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-ack-lost-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let connections=0,acks=0;
 const server=createServer(client=>{connections++;client.setEncoding('utf8');client.on('data',data=>{for(const line of data.trim().split('\n')){const frame=JSON.parse(line);if(frame.op==='attach')client.write(JSON.stringify({op:'attached',first:0,next:frame.cursor})+'\n'+JSON.stringify({op:'exit',code:0,signal:null})+'\n');else if(frame.op==='ack'){acks++;client.destroy();}}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});
 t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>view.ended);assert.equal(await view.acknowledge(),false);await waitFor(()=>acks===1);await new Promise(resolve=>setTimeout(resolve,600));assert.equal(connections,1);assert.equal(view.acknowledge(),false);
});
test('a stalled original acknowledgement remains unknown and a late receipt is observed without replay', {timeout:5000}, async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-ack-timeout-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let original,acks=0,text='';
 const server=createServer(client=>{let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach')client.write(JSON.stringify({op:'attached',first:0,next:frame.cursor})+'\n'+JSON.stringify({op:'exit',code:0,signal:null})+'\n');else if(frame.op==='ack'){acks++;original=client;}}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token},{ackTimeoutMs:20});t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>view.ended);assert.equal(await view.acknowledge(),false);assert.equal(acks,1);assert.match(text,/acknowledgement is unknown/i);assert.equal(view.acknowledge(),false);
 original.write(JSON.stringify({op:'acknowledged'})+'\n');await waitFor(()=>text.includes('terminal acknowledged'));assert.equal(acks,1);assert.equal(view.acknowledge(),false);
});
test('synchronous recovered control and acknowledgement write failures retain the original task', {timeout:5000}, async t=>{
 for(const operation of ['input','input-observed','resize','ack']) {
  const base=await mkdtemp('/private/tmp/ynxpty-write-failure-'),socketPath=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex'),server=createServer();await new Promise((resolve,reject)=>server.listen(socketPath,resolve).once('error',reject));
  const socket=new EventEmitter();socket.destroyed=false;socket.writableLength=0;socket.setEncoding=()=>socket;socket.write=value=>{if(JSON.parse(value).op===operation)throw Error('original socket write failed');return true;};socket.destroy=()=>{if(!socket.destroyed){socket.destroyed=true;socket.emit('close');}};socket.end=()=>socket.destroy();let text='';
  const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socketPath},{ipc:base,socketName:'original.sock',request,token},{connect:()=>socket});
  try{socket.emit('connect');socket.emit('data',JSON.stringify({op:'attached',first:0,next:0,inputReceipts:operation==='input-observed'})+'\n');if(operation==='ack'){socket.emit('data',JSON.stringify({op:'exit',code:0,signal:null})+'\n');assert.equal(view.ended,true);let accepted;assert.doesNotThrow(()=>{accepted=view.acknowledge();});assert.equal(await accepted,false);assert.equal(view.acknowledge(),false);}else if(operation==='resize'){assert.doesNotThrow(()=>view.pty.setDimensions({columns:80,rows:24}));assert.match(text,/unknown/i);}else{assert.doesNotThrow(()=>view.pty.handleInput('original'));if(operation==='input-observed')assert.doesNotThrow(()=>socket.emit('data',JSON.stringify({op:'input-accepted',sequence:1})+'\n'));assert.match(text,/unknown/i);}assert.equal(socket.destroyed,true);}
  finally{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});}
 }
});
test('a partial Unicode input is not replayed across recovery connections', { timeout: 5000 }, async t => {
 const base=await mkdtemp('/private/tmp/ynxpty-input-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let text='',connections=0,first;const inputs=[];
 const server=createServer(client=>{const number=++connections;if(number===1)first=client;client.setEncoding('utf8');let buffer='';client.on('data',data=>{buffer+=data;let at;while((at=buffer.indexOf('\n'))>=0){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach'){const marker=Buffer.from('CONNECTION'+number);client.write(JSON.stringify({op:'attached',first:0,next:frame.cursor+marker.length})+'\n'+JSON.stringify({op:'output',offset:frame.cursor,data:marker.toString('base64')})+'\n');}else if(frame.op==='input')inputs.push(frame.data);}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>{text+=value;});return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});let reopened;
 t.after(async()=>{view.pty.close();reopened?.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>text.includes('CONNECTION1'));view.pty.handleInput('\uD83D');first.destroy();
 await waitFor(()=>text.includes('CONNECTION2'));view.pty.handleInput('\uDE00\n');await new Promise(resolve=>setTimeout(resolve,30));assert.deepEqual(inputs,[]);assert.match(text,/input was not sent/i);
 view.pty.close();reopened=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});await waitFor(()=>text.includes('CONNECTION3'));reopened.pty.handleInput('😀\n');await waitFor(()=>inputs.length===1);assert.deepEqual(inputs,['😀\n']);
});
test('a lost original input receipt blocks later input after reconnect without replay', { timeout: 5000 }, async t => {
 const base=await mkdtemp('/private/tmp/ynxpty-input-receipt-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let text='',connections=0;const inputs=[];
 const server=createServer(client=>{const number=++connections;let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach')client.write(JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');else if(frame.op==='input'){inputs.push(frame.data);if(number===1)client.destroy();}}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>connections===1);await new Promise(resolve=>setTimeout(resolve,30));view.pty.handleInput('first');await waitFor(()=>connections===2);view.pty.handleInput('second');await new Promise(resolve=>setTimeout(resolve,60));assert.deepEqual(inputs,['first']);assert.match(text,/unknown/i);
});
test('lost terminal input receipt prevents acknowledgement after the original task exits', {timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-input-unknown-exit-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let text='',connections=0,acks=0;const inputs=[];
 const server=createServer(client=>{const number=++connections;let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach'){client.write(JSON.stringify({op:'attached',first:0,next:0,inputReceipts:true})+'\n');if(number>1)client.write(JSON.stringify({op:'exit',code:0,signal:null})+'\n');}else if(frame.op==='input'){inputs.push(frame.data);client.destroy();}else if(frame.op==='ack'){acks++;client.write(JSON.stringify({op:'acknowledged'})+'\n');}}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>connections===1);await new Promise(resolve=>setTimeout(resolve,30));view.pty.handleInput('original');await waitFor(()=>connections===2&&view.ended);assert.match(text,/input outcome is unknown/i);assert.deepEqual(inputs,['original']);assert.equal(view.canAcknowledge,false);assert.equal(view.acknowledge(),false);assert.equal(acks,0);
});
test('a confirmed capacity refusal is shown as unsent and permits review of the original exit',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-limit-view-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let onExit,writes=0,retired=0,text='';
 const terminal={pid:12345,onData(){},onExit(fn){onExit=fn;},write(){writes++;},resize(){},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>terminal},command:'fixture',args:[],cwd:base,env:{},request,token,socket,onStarted(){},onExit(){},onInput(){throw Object.assign(Error('full'),{code:'YNX_TERMINAL_INPUT_LIMIT'});},onInputObserved(){},onAcknowledge(){retired++;}});await owner.start();
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});
 t.after(async()=>{view.pty.close();if(!owner.exited)onExit({exitCode:0});await owner.shutdown();await rm(base,{recursive:true,force:true});});
 await waitFor(()=>owner.attached);view.pty.handleInput('not sent');await waitFor(()=>text.includes('history is full'));view.pty.handleInput('also not sent');assert.equal(writes,0);onExit({exitCode:0});await waitFor(()=>view.ended);assert.equal(view.canAcknowledge,true);assert.equal(await view.acknowledge(),true);assert.equal(retired,1);
});
test('a legacy owner without input receipts does not permit new input after a disconnected write', { timeout: 5000 }, async t => {
 const base=await mkdtemp('/private/tmp/ynxpty-legacy-input-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let text='',connections=0;const inputs=[];
 const server=createServer(client=>{const number=++connections;let buffer='';client.setEncoding('utf8');client.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attach')client.write(JSON.stringify({op:'attached',first:0,next:0})+'\n');else if(frame.op==='input'){inputs.push(frame.data);if(number===1)client.destroy();}}});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await waitFor(()=>connections===1);await new Promise(resolve=>setTimeout(resolve,30));view.pty.handleInput('first');await waitFor(()=>connections===2);view.pty.handleInput('second');await new Promise(resolve=>setTimeout(resolve,60));assert.deepEqual(inputs,['first']);assert.match(text,/unknown/i);
});
test('recovered input uses original owner receipts and preserves chunk order', {timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-receipt-live-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');t.after(()=>rm(base,{recursive:true,force:true}));let onExit;const inputs=[];
 const child={pid:12345,onData(){},onExit(fn){onExit=fn;},write(value){inputs.push(value);},resize(){},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>child},command:'fixture',args:[],cwd:base,env:{},request,token,socket});await owner.start();const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});
 try {await waitFor(()=>owner.attached);await new Promise(resolve=>setTimeout(resolve,30));const text='x'.repeat(4095)+'😀'+'y'.repeat(5000);view.pty.handleInput(text);view.pty.handleInput('next');await waitFor(()=>inputs.join('')===text+'next');assert.ok(inputs.every(value=>value.length<=4096));await new Promise(resolve=>setTimeout(resolve,30));}
 finally {view.pty.close();onExit({exitCode:0});await owner.shutdown();}
});
test('real original PTY receives recovered multi-chunk input once in order',{skip:process.platform!=='darwin',timeout:15000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-receipt-raw-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');t.after(()=>rm(base,{recursive:true,force:true}));let output='',retirements=0;
 const text='a'.repeat(24*1024)+'😀'+'b'.repeat(24*1024),expected=createHash('sha256').update(text).digest('hex'),length=Buffer.byteLength(text);
 const program=`const c=require('node:crypto'),h=c.createHash('sha256');let n=0;process.stdin.setRawMode(true);process.stdout.write('RAW_READY\\n');process.stdin.on('data',b=>{n+=b.length;h.update(b);if(n>=${length}){process.stdout.write('HASH:'+h.digest('hex')+'\\n');process.exit(n===${length}?0:2)}});`;
 const owner=createPtyOwner({pty:ptyModule,command:process.execPath,args:['-e',program],cwd:base,env:process.env,request,token,socket,onStarted(pid){assert.ok(pid>1);},onExit(exit){assert.equal(exit.code,0);},onAcknowledge(){retirements++;}});await owner.start();
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>output+=value);return{show(){pty.open();}};}}};const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});
 try {await waitFor(()=>output.includes('RAW_READY'));view.pty.handleInput(text);await waitFor(()=>view.ended);assert.match(output,new RegExp('HASH:'+expected));assert.equal(await view.acknowledge(),true);assert.equal(retirements,1);}
 finally {view.pty.close();await owner.shutdown();}
});
test('recovered view reports an unknown original control and stops sending more input', {timeout:5000}, async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-control-view-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');t.after(()=>rm(base,{recursive:true,force:true}));
 let onExit,calls=0,text='',result;const child={pid:12345,onData(){},onExit(fn){onExit=fn;},write(){calls++;throw Error('original write failed');},resize(){calls++;},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>child},command:'fixture',args:[],cwd:base,env:{},request,token,socket,onStarted(pid){assert.equal(pid,12345);},onExit:value=>result=value});await owner.start();
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});
 try{await waitFor(()=>owner.attached);view.pty.handleInput('first');await waitFor(()=>text.includes('control outcome is unknown'));view.pty.handleInput('second');view.pty.setDimensions({columns:80,rows:24});
  assert.match(text,/input was not sent/);assert.equal(calls,1);onExit({exitCode:3});await waitFor(()=>view.ended);assert.deepEqual(result,{code:3,signal:null});
 }finally{view.pty.close();if(!owner.exited)onExit({exitCode:0});await owner.shutdown();}
});
test('recovered macOS view bounds oversized resize without losing the owner connection',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-view-size-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');t.after(()=>rm(base,{recursive:true,force:true}));let onExit;const sizes=[];
 const child={pid:12345,onData(){},onExit(fn){onExit=fn;},write(){},resize(cols,rows){sizes.push([cols,rows]);},kill(){}};
 const owner=createPtyOwner({pty:{spawn:()=>child},command:'fixture',args:[],cwd:base,env:{},request,token,socket});await owner.start();
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});
 try{await waitFor(()=>owner.attached);view.pty.setDimensions({columns:0,rows:24});view.pty.setDimensions({columns:1200,rows:1500});await new Promise(resolve=>setTimeout(resolve,80));assert.deepEqual(sizes,[[1000,1000]]);assert.equal(owner.attached,true);}
 finally{view.pty.close();onExit({exitCode:0});await owner.shutdown();}
});
test('a new frontend reads the original durable acknowledgement after its receipt is lost',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-ack-restart-'),workspace=join(base,'workspace'),profile=join(base,'profile');await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});
 const root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}const ipc=await mkdtemp(join(root,'abcdef12-'));
 t.after(async()=>{await rm(ipc,{recursive:true,force:true});await rm(base,{recursive:true,force:true});});
 const projectId=randomUUID(),request=randomUUID(),token=randomBytes(32).toString('hex'),socketName='cpp-'+randomBytes(8).toString('hex')+'.sock',socket=join(ipc,socketName);
 await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile},journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);let acknowledgements=0;
 const owner=createPtyOwner({pty:ptyModule,command:process.execPath,args:['-e','process.stdout.write("original output\\n");'],cwd:workspace,env:process.env,request,token,socket,onListening:()=>journal.publishTerminal(request,{ipc,socketName,token}),onStarted:pid=>journal.recordSupervisedTarget(request,pid),onExit:value=>journal.finish(request,value),onAcknowledge:()=>{acknowledgements++;journal.terminalAcknowledged(request,token);}});
 await owner.start();
 const run=async(args)=>{const child=spawn(process.execPath,args,{stdio:['ignore','pipe','pipe']});let output='',errors='';child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>errors+=data);const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});assert.equal(code,0,errors);return output;};
 try{
  await waitFor(()=>owner.exited);assert.equal(journal.listTerminals().length,1);
  const frontend=`const net=require('node:net');const [path,request,token]=process.argv.slice(1);const socket=net.createConnection(path);let buffer='';const timer=setTimeout(()=>process.exit(2),5000);socket.on('error',()=>process.exit(3));socket.on('connect',()=>socket.write(JSON.stringify({op:'attach',request,token,cursor:0})+'\\n'));socket.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='exit')socket.write(JSON.stringify({op:'ack'})+'\\n',()=>{clearTimeout(timer);socket.destroy();process.exit(0);});}});`;
  await run(['-e',frontend,socket,request,token]);await waitFor(()=>acknowledgements===1);assert.equal(journal.listTerminals().length,0);
  const modulePath=require.resolve('../../../native/ynx-cpp/src/cpp-task-intent.cjs');const restarted=`const journal=require(process.argv[1]).createCppTaskIntent(JSON.parse(process.argv[2]));process.stdout.write(String(journal.listTerminals().length));`;
  assert.equal(await run(['-e',restarted,modulePath,JSON.stringify(env)]),'0');assert.equal(acknowledgements,1);
 }finally{if(!owner.exited){owner.cancel();await waitFor(()=>owner.exited);}await owner.shutdown();}
});
test('a new frontend observes a failed original retirement without replaying it',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-ack-unknown-'),workspace=join(base,'workspace'),profile=join(base,'profile');await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});
 const root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}const ipc=await mkdtemp(join(root,'abcdef12-'));
 t.after(async()=>{await rm(ipc,{recursive:true,force:true});await rm(base,{recursive:true,force:true});});
 const projectId=randomUUID(),request=randomUUID(),token=randomBytes(32).toString('hex'),socketName='cpp-'+randomBytes(8).toString('hex')+'.sock',socket=join(ipc,socketName);
 await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile},journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);let attempts=0;
 const owner=createPtyOwner({pty:ptyModule,command:process.execPath,args:['-e','process.stdout.write("original output\\n");'],cwd:workspace,env:process.env,request,token,socket,onListening:()=>journal.publishTerminal(request,{ipc,socketName,token}),onStarted:pid=>journal.recordSupervisedTarget(request,pid),onExit:value=>journal.finish(request,value),onAcknowledge:()=>{attempts++;throw Error('original retirement write failed');}});await owner.start();
 const run=async script=>{const child=spawn(process.execPath,['-e',script,socket,request,token],{stdio:['ignore','pipe','pipe']});let output='',errors='';child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>errors+=data);const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});assert.equal(code,0,errors);return output;};
 try{
  await waitFor(()=>owner.exited);
  const first=`const net=require('node:net');const [path,request,token]=process.argv.slice(1);const socket=net.createConnection(path);let buffer='';const timer=setTimeout(()=>process.exit(2),5000);socket.on('error',()=>process.exit(3));socket.on('connect',()=>socket.write(JSON.stringify({op:'attach',request,token,cursor:0})+'\\n'));socket.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='exit')socket.write(JSON.stringify({op:'ack'})+'\\n');if(frame.op==='error'){clearTimeout(timer);socket.destroy();process.exit(0);}}});`;
  await run(first);assert.equal(attempts,1);assert.equal(journal.listTerminals().length,1);await waitFor(()=>!owner.attached);
  const restarted=`const net=require('node:net');const [path,request,token]=process.argv.slice(1);const socket=net.createConnection(path);let buffer='',unknown=false;const timer=setTimeout(()=>process.exit(2),5000);socket.on('error',()=>process.exit(3));socket.on('connect',()=>socket.write(JSON.stringify({op:'attach',request,token,cursor:0})+'\\n'));socket.on('data',data=>{buffer+=data;for(let at;(at=buffer.indexOf('\\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='error'&&frame.retirementUnknown===true)unknown=true;if(frame.op==='exit'){clearTimeout(timer);process.stdout.write(String(unknown));socket.destroy();}}});`;
  assert.equal(await run(restarted),'true');assert.equal(attempts,1);assert.equal(journal.listTerminals().length,1);
 }finally{if(!owner.exited){owner.cancel();await waitFor(()=>owner.exited);}await owner.shutdown();}
});
test('recovered terminal reconnects, accepts input, and retains output until explicit acknowledgement',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-client-'),workspace=join(base,'workspace'),profile=join(base,'profile');await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});
 const root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}const ipc=await mkdtemp(join(root,'abcdef12-'));
 t.after(async()=>{await rm(ipc,{recursive:true,force:true});await rm(base,{recursive:true,force:true});});
 const projectId=randomUUID(),request=randomUUID(),token=randomBytes(32).toString('hex'),socketName='cpp-'+randomBytes(8).toString('hex')+'.sock',socket=join(ipc,socketName);
 await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile},journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);
 const owner=createPtyOwner({pty:ptyModule,command:process.execPath,args:['-e',`process.stdout.write('READY\\n');process.stdin.on('data',v=>{if(v.toString().includes('go'))process.stdout.write('WORK\\n');if(v.toString().includes('😀'))process.stdout.write('UNICODE_OK\\n');if(v.toString().includes('done')){process.stdout.write('FINISHED\\n');process.exit(0)}});`],cwd:workspace,env:process.env,request,token,socket,onListening:()=>journal.publishTerminal(request,{ipc,socketName,token}),onStarted:pid=>journal.recordSupervisedTarget(request,pid),onExit:value=>journal.finish(request,value),onAcknowledge:()=>journal.terminalAcknowledged(request,token)});
 await owner.start();let output='';const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(text=>{output+=text;});return{show(){pty.open({columns:80,rows:24});}};}}};
 try{
  const control=journal.listTerminals()[0],first=createRecoveredTerminal(vscode,journal,control);await waitFor(()=>output.includes('READY'));first.pty.handleInput('go\n');await waitFor(()=>output.includes('WORK'));
  first.pty.close();await waitFor(()=>!owner.attached);assert.equal(journal.listTerminals().length,1);
  output='';const second=createRecoveredTerminal(vscode,journal,control);await waitFor(()=>output.includes('READY')&&output.includes('WORK'));second.pty.handleInput('\uD83D');second.pty.handleInput('\uDE00\n');await waitFor(()=>output.includes('UNICODE_OK'));second.pty.handleInput('done\n');await waitFor(()=>second.ended);
  assert.match(output,/FINISHED/);assert.equal(journal.listTerminals().length,1);assert.equal(await second.acknowledge(),true);await waitFor(()=>journal.listTerminals().length===0);second.pty.close();journal.assertClear();
 }finally{if(!owner.exited){owner.cancel();await waitFor(()=>owner.exited);}await owner.shutdown();}
});
test('real recovered PTY rejects input at journal capacity and can retire its original task',{skip:process.platform!=='darwin',timeout:20000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-capacity-real-'),workspace=join(base,'workspace'),profile=join(base,'profile');await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});
 const root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}const ipc=await mkdtemp(join(root,'ab12cd34-'));t.after(async()=>{await rm(ipc,{recursive:true,force:true});await rm(base,{recursive:true,force:true});});
 const modulePath=require.resolve('../../../native/ynx-cpp/src/cpp-task-intent.cjs'),source=(await readFile(modulePath,'utf8')).replace('const MAX_TERMINAL_INPUT_LOG_BYTES = 32 * 1024 * 1024;','const MAX_TERMINAL_INPUT_LOG_BYTES = 156;');assert.match(source,/MAX_TERMINAL_INPUT_LOG_BYTES = 156;/);const injected=new Module(modulePath);injected.filename=modulePath;injected.paths=Module._nodeModulePaths(dirname(modulePath));injected._compile(source,modulePath);
 const projectId=randomUUID(),request=randomUUID(),token=randomBytes(32).toString('hex'),socketName='cpp-'+randomBytes(8).toString('hex')+'.sock',socket=join(ipc,socketName),received=join(workspace,'received'),release=join(workspace,'release');
 await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile},journal=injected.exports.createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);let confirmed=0;
 const program=`const fs=require('node:fs');process.stdout.write('READY\\n');process.stdin.on('data',data=>{fs.appendFileSync(${JSON.stringify(received)},data);process.stdout.write('GOT:'+data)});const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);process.exit(0)}},20);`;
 const owner=createPtyOwner({pty:ptyModule,command:process.execPath,args:['-e',program],cwd:workspace,env:process.env,request,token,socket,onListening:()=>journal.publishTerminal(request,{ipc,socketName,token}),onStarted:pid=>journal.recordSupervisedTarget(request,pid),onExit:value=>journal.finish(request,value),onInput:id=>journal.terminalInputRecord(request,id,false),onInputObserved:id=>{journal.terminalInputRecord(request,id,true);confirmed++;},onAcknowledge:()=>journal.terminalAcknowledged(request,token)});
 await owner.start();let output='',view;const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(text=>output+=text);return{show(){pty.open();}};}}};
 try{view=createRecoveredTerminal(vscode,journal,journal.listTerminals()[0]);await waitFor(()=>output.includes('READY'));view.pty.handleInput('first\n');await waitFor(()=>confirmed===1);view.pty.handleInput('second\n');await waitFor(()=>confirmed===2);view.pty.handleInput('third\n');await waitFor(()=>output.includes('history is full'));await waitFor(()=>{try{return require('node:fs').readFileSync(received,'utf8').includes('second');}catch{return false;}});assert.equal(await readFile(received,'utf8'),'first\nsecond\n');
  await writeFile(release,'go');await waitFor(()=>view.ended);assert.equal(await readFile(received,'utf8'),'first\nsecond\n');assert.equal(await view.acknowledge(),true);await waitFor(()=>journal.listTerminals().length===0);journal.assertClear();
 }finally{view?.pty.close();if(!owner.exited){owner.cancel();await waitFor(()=>owner.exited);}await owner.shutdown();}
});
test('recovered terminal renders error metadata without terminal control sequences',{timeout:5000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-safe-error-'),socketPath=join(base,'original.sock'),server=createServer();await new Promise((resolve,reject)=>server.listen(socketPath,resolve).once('error',reject));
 const socket=new EventEmitter();socket.destroyed=false;socket.writableLength=0;socket.setEncoding=()=>socket;socket.write=()=>true;socket.end=()=>{};socket.destroy=()=>{socket.destroyed=true;};let text='';
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>text+=value);return{show(){}};}}};const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socketPath},{ipc:base,socketName:'original.sock',request:randomUUID(),token:randomBytes(32).toString('hex')},{connect:()=>socket});
 t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});view.pty.open();socket.emit('connect');socket.emit('data',JSON.stringify({op:'attached',first:0,next:0})+'\n'+JSON.stringify({op:'error',message:'failed\u001b]0;unsafe\u0007\nnext'})+'\n'+JSON.stringify({op:'exit',code:0,signal:null,recoveryError:'exit\u001b[2J\nfailed'})+'\n');
 assert.match(text,/failed.*unsafe.*next/);assert.match(text,/exit.*failed/);assert.equal(text.includes('\u001b'),false);assert.equal(text.includes('\u0007'),false);assert.equal(view.ended,false);assert.equal(view.canAcknowledge,false);
});
