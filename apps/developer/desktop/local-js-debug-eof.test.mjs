import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {writeJsDebugInput,endJsDebugInput} from './local-js-debug-session.mjs';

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
