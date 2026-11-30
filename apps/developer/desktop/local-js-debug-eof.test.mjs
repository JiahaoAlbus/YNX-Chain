import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {writeJsDebugInput,endJsDebugInput,acceptJsDebugInput,decodeJsDebugInput} from './local-js-debug-session.mjs';

test('launcher forwards closed pipe input so the original target can finish',{skip:process.platform!=='darwin',timeout:8000},async()=>{
 const root=await mkdtemp('/private/tmp/yi-'),path=join(root,'supervisor.sock'),messages=[],sockets=new Set();
 const target=spawn(process.execPath,['-e',"let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>process.stdout.write('RECEIVED:'+s))"],{stdio:['pipe','pipe','pipe']});
 let output='';target.stdout.on('data',d=>output+=d);let connection;
 const entry={consoleMode:'internalConsole',child:target};
 const server=createServer(socket=>{connection=socket;sockets.add(socket);socket.once('close',()=>sockets.delete(socket));let buffer='';socket.on('data',data=>{buffer+=data;for(let end;(end=buffer.indexOf('\n'))>=0;){const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);messages.push(message);if(message.op==='start')socket.write('{"kind":"ready","inputMode":"internalConsole"}\n');else if(message.op==='input')writeJsDebugInput(entry,Buffer.from(message.data,'base64'));else if(message.op==='eof')endJsDebugInput(entry);}});});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(path,resolve);});
 const launcher=spawn(process.execPath,[fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url))],{env:{...process.env,YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:path,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},stdio:['pipe','pipe','pipe']});
 try{
  const done=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Target did not receive input EOF')),2000);target.once('error',reject);target.once('close',(code,signal)=>{clearTimeout(timer);resolve({code,signal});});});
  launcher.stdin.end('hello');assert.deepEqual(await done,{code:0,signal:null});assert.equal(output,'RECEIVED:hello');
  assert.deepEqual(messages.filter(x=>x.op==='input'||x.op==='eof').map(x=>x.op),['input','eof']);connection.end('{"kind":"exit","code":0}\n');
  assert.equal(messages.find(x=>x.op==='start').inputReceipts,true);assert.equal(messages.find(x=>x.op==='input').sequence,undefined);
  const exit=await new Promise(resolve=>launcher.once('close',(code,signal)=>resolve({code,signal})));assert.deepEqual(exit,{code:0,signal:null});
 }finally{
  for(const child of [launcher,target])if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});
 }
});
test('EOF is dispatched only once to its original pipe and never to a PTY',()=>{
 let calls=0;const failure=Error('original input close failed');const entry={consoleMode:'internalConsole',child:{stdin:{end(){calls++;throw failure;}}}};
 assert.throws(()=>endJsDebugInput(entry),error=>error===failure);assert.throws(()=>endJsDebugInput(entry),/cannot be closed/);assert.throws(()=>writeJsDebugInput(entry,Buffer.from('late')),/already closed/);assert.equal(calls,1);
 assert.throws(()=>endJsDebugInput({consoleMode:'integratedTerminal'}),/cannot be closed/);
});
test('input acknowledgements wait for the original pipe and never accept a duplicate',()=>{
 const input=new EventEmitter(),written=[],acks=[];input.write=value=>{written.push(value);return false;};input.end=()=>assert.fail('EOF must not overtake pending input');
 const entry={consoleMode:'internalConsole',child:{stdin:input}};acceptJsDebugInput(entry,Buffer.from('one'),1,value=>acks.push(value),()=>true);
 assert.throws(()=>acceptJsDebugInput(entry,Buffer.from('again'),1,()=>{},()=>true),/sequence/i);assert.throws(()=>endJsDebugInput(entry),/cannot be closed/);assert.deepEqual(acks,[]);
 input.emit('drain');assert.deepEqual(acks,[1]);input.emit('drain');assert.deepEqual(acks,[1]);assert.equal(written.length,1);
});
test('launcher waits for the last input receipt before forwarding EOF to the original target',{skip:process.platform!=='darwin',timeout:8000},async()=>{
 const root=await mkdtemp('/private/tmp/yi-'),path=join(root,'supervisor.sock'),messages=[],sockets=new Set();let connection,releaseReceipt,receivedInput,receivedEof;
 const inputSeen=new Promise(resolve=>receivedInput=resolve),eofSeen=new Promise(resolve=>receivedEof=resolve);
 const target=spawn(process.execPath,['-e',"let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>process.stdout.write('RECEIVED:'+s))"],{stdio:['pipe','pipe','pipe']});
 let output='';target.stdout.on('data',chunk=>output+=chunk);target.stderr.resume();const targetDone=new Promise(resolve=>target.once('close',(code,signal)=>resolve({code,signal})));
 const entry={consoleMode:'internalConsole',child:target};
 const server=createServer(socket=>{connection=socket;sockets.add(socket);socket.once('close',()=>sockets.delete(socket));let buffer='';socket.on('data',data=>{buffer+=data;for(let end;(end=buffer.indexOf('\n'))>=0;){const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);messages.push(message.op);
  if(message.op==='start')socket.write('{"kind":"ready","inputMode":"internalConsole","inputReceipts":true}\n');
  else if(message.op==='input'){acceptJsDebugInput(entry,decodeJsDebugInput(message.data),message.sequence,sequence=>{releaseReceipt=()=>socket.write(JSON.stringify({kind:'input-accepted',sequence})+'\n');receivedInput();},()=>!socket.destroyed);}
  else if(message.op==='eof'){endJsDebugInput(entry);receivedEof();}
 }});});await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(path,resolve);});
 const launcher=spawn(process.execPath,[fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url))],{env:{...process.env,YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:path,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},stdio:['pipe','pipe','pipe']});launcher.stdout.resume();launcher.stderr.resume();const launcherDone=new Promise(resolve=>launcher.once('close',(code,signal)=>resolve({code,signal})));
 try{
  launcher.stdin.end('last input');await inputSeen;await new Promise(resolve=>setTimeout(resolve,100));assert.deepEqual(messages,['start','input']);assert.equal(target.exitCode,null);
  releaseReceipt();await eofSeen;assert.deepEqual(await targetDone,{code:0,signal:null});assert.equal(output,'RECEIVED:last input');assert.deepEqual(messages,['start','input','eof']);
  connection.end('{"kind":"exit","code":0}\n');assert.deepEqual(await launcherDone,{code:0,signal:null});
 }finally{for(const child of [launcher,target])if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});
test('stopping with a pending final input never sends EOF after its late receipt',{skip:process.platform!=='darwin',timeout:8000},async()=>{
 const root=await mkdtemp('/private/tmp/yi-'),path=join(root,'supervisor.sock'),messages=[],sockets=new Set();let gotInput;
 const inputSeen=new Promise(resolve=>gotInput=resolve);
 const server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));let buffer='';socket.on('data',data=>{buffer+=data;for(let end;(end=buffer.indexOf('\n'))>=0;){const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);messages.push(message.op);
  if(message.op==='start')socket.write('{"kind":"ready","inputMode":"internalConsole","inputReceipts":true}\n');
  else if(message.op==='input')gotInput(message.sequence);
  else if(message.op==='stop'){socket.write('{"kind":"input-accepted","sequence":1}\n');setTimeout(()=>socket.end('{"kind":"exit","code":0}\n'),50);}
 }});});await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(path,resolve);});
 const launcher=spawn(process.execPath,[fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url))],{env:{...process.env,YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:path,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},stdio:['pipe','pipe','pipe']});launcher.stdout.resume();launcher.stderr.resume();const done=new Promise(resolve=>launcher.once('close',(code,signal)=>resolve({code,signal})));
 try{launcher.stdin.end('last input');assert.equal(await inputSeen,1);await new Promise(resolve=>setTimeout(resolve,50));assert.deepEqual(messages,['start','input']);launcher.kill('SIGTERM');await done;assert.deepEqual(messages,['start','input','stop']);}
 finally{if(launcher.exitCode===null&&launcher.signalCode===null)launcher.kill('SIGKILL');for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});
test('launcher and original target preserve input and EOF through real pipe backpressure',{skip:process.platform!=='darwin',timeout:10000},async()=>{
 const root=await mkdtemp('/private/tmp/yi-'),path=join(root,'supervisor.sock'),sockets=new Set(),sequences=[];let connection;
 const target=spawn(process.execPath,['-e',"const h=require('node:crypto').createHash('sha256');process.stdout.write('READY\\n');process.once('message',()=>{process.disconnect();process.stdin.on('data',d=>h.update(d));process.stdin.on('end',()=>console.log('HASH:'+h.digest('hex')));});"],{stdio:['pipe','pipe','pipe','ipc']});
 let output='';target.stdout.on('data',chunk=>output+=chunk);const targetDone=new Promise(resolve=>target.once('close',(code,signal)=>resolve({code,signal})));
 const entry={consoleMode:'internalConsole',child:target};target.stdin.on('error',()=>{});
 const server=createServer(socket=>{connection=socket;sockets.add(socket);socket.once('close',()=>sockets.delete(socket));let buffer='';socket.on('data',data=>{buffer+=data;for(let end;(end=buffer.indexOf('\n'))>=0;){const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);
  if(message.op==='start'){assert.equal(message.inputReceipts,true);socket.write('{"kind":"ready","inputMode":"internalConsole","inputReceipts":true}\n');}
  else if(message.op==='input'){sequences.push(message.sequence);acceptJsDebugInput(entry,decodeJsDebugInput(message.data),message.sequence,sequence=>socket.write(JSON.stringify({kind:'input-accepted',sequence})+'\n'),()=>!socket.destroyed);}
  else if(message.op==='eof')endJsDebugInput(entry);
 }});});await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(path,resolve);});
 const launcher=spawn(process.execPath,[fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url))],{env:{...process.env,YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:path,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},stdio:['pipe','pipe','pipe']});launcher.stdout.resume();launcher.stderr.resume();const launcherDone=new Promise(resolve=>launcher.once('close',(code,signal)=>resolve({code,signal})));
 try{
  const payload=Buffer.alloc(2*1024*1024,65),expected=createHash('sha256').update(payload).digest('hex');launcher.stdin.end(payload);
  const deadline=Date.now()+3000;while(!entry.inputPending||!target.stdin.writableNeedDrain){if(Date.now()>deadline)throw Error('Expected original input backpressure');await new Promise(resolve=>setTimeout(resolve,5));}
  const atPause=sequences.length;await new Promise(resolve=>setTimeout(resolve,50));assert.equal(sequences.length,atPause);assert.ok(target.stdin.writableLength<=65536);assert.equal(target.exitCode,null);
  target.send('read');assert.deepEqual(await targetDone,{code:0,signal:null});assert.match(output,new RegExp('HASH:'+expected));assert.ok(sequences.length>1);assert.deepEqual(sequences,sequences.map((_,i)=>i+1));
  connection.end('{"kind":"exit","code":0}\n');assert.deepEqual(await launcherDone,{code:0,signal:null});
 }finally{for(const child of [launcher,target])if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});
