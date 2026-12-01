import test from 'node:test';import assert from 'node:assert/strict';import {createServer} from 'node:net';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';import {createRequire} from 'node:module';import {spawn} from 'node:child_process';
import {jsLaunchObservation} from '../../../desktop/local-js-debug-session.mjs';
const {adaptLocalJsDebugging}=createRequire(import.meta.url)('../../ynx-workbench/lib/plugin-vscode-init-adapter');
const until=async check=>{for(let i=0;i<100;i++){if(check())return;await new Promise(ok=>setTimeout(ok,5));}throw Error('Expected exact session lifecycle');};
async function fixture(fn){const root=await mkdtemp(join(tmpdir(),'yl-')),path=join(root,'s'),sockets=new Set(),observed=new Map(),cancelled=[],queries=[],stops=[],messages=[];let provider,onStart,onEnd,cancelHandler,prepareHandler,status='unknown';
 const env={YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:path,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_JS_DEBUG_PROJECT:'project',YNX_LOCAL_PROJECT_ID:'project',YNX_JS_DEBUG_LAUNCHER:'/runtime/local-js-debug-launcher.sh',YNX_JS_DEBUG_NODE:'/runtime/node'};
 const server=createServer(s=>{sockets.add(s);s.once('close',()=>sockets.delete(s));let buffer='';s.on('data',data=>{buffer+=data;for(let i;(i=buffer.indexOf('\n'))>=0;){const q=JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);assert.equal(q.credential,env.YNX_JS_DEBUG_CREDENTIAL);assert.equal(q.projectId,'project');if(q.op==='prepare'){if(prepareHandler)prepareHandler(s,q);else s.write(JSON.stringify({kind:'prepared',launchId:q.launchId||randomUUID()})+'\n');}else if(q.op==='observe'){observed.set(q.launchId,s);s.write('{"kind":"observing"}\n');}else if(q.op==='cancel'){cancelled.push(q.launchId);if(cancelHandler)cancelHandler(s,q);else s.write('{"kind":"cancelled","retirementConfirmed":true}\n');}else if(q.op==='status'){queries.push(q.launchId);s.write(JSON.stringify({kind:'status',status})+'\n');}}});});await new Promise(ok=>server.listen(path,ok));
 const api={window:{showErrorMessage:m=>messages.push(m)},debug:{registerDebugConfigurationProvider:(type,p)=>{provider=p;},onDidStartDebugSession:cb=>onStart=cb,onDidTerminateDebugSession:cb=>onEnd=cb,stopDebugging:async session=>{stops.push(session.id);onEnd(session);}}};
 const lifecycle=adaptLocalJsDebugging(api,env);api.debug.registerDebugConfigurationProvider('pwa-node',{});
 const configure=()=>provider.resolveDebugConfigurationWithSubstitutedVariables(undefined,{type:'pwa-node',request:'launch',program:'/project/a.js',cwd:'/project',console:'integratedTerminal',noDebug:true});
 try{await fn({configure,onStart:session=>onStart(session),onEnd:session=>onEnd(session),observed,stops,cancelled,queries,messages,lifecycle,setCancelHandler:fn=>cancelHandler=fn,setPrepareHandler:fn=>prepareHandler=fn,setStatus:value=>status=value});}finally{try{await lifecycle.dispose();}finally{for(const s of sockets)s.destroy();await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}}
}
test('lost prepare acknowledgement retains its original identity and blocks redispatch until retirement',()=>fixture(async f=>{
 const requests=[];f.setPrepareHandler((socket,request)=>{requests.push(request.launchId);socket.destroy();});
 assert.equal(await f.configure(),null);assert.match(requests[0],/^[a-f0-9-]{36}$/);await assert.rejects(f.lifecycle.whenIdle(),/preparation remains unconfirmed/);
 for(const status of ['unknown','pending','active','failed']){f.setStatus(status);assert.equal(await f.configure(),null);assert.equal(requests.length,1);}
 assert.deepEqual(f.queries,Array(4).fill(requests[0]));f.setStatus('retired');f.setPrepareHandler(undefined);const next=await f.configure();assert.ok(next?.__ynxJsLaunch);assert.notEqual(next.__ynxJsLaunch,requests[0]);assert.deepEqual(f.queries,Array(5).fill(requests[0]));
}));
test('unconfirmed cancellation retains the original launch and prevents a duplicate dispatch',()=>fixture(async f=>{
 let originalSocket;f.setCancelHandler(s=>{if(!originalSocket)originalSocket=s;else s.write('{"kind":"cancelled","retirementConfirmed":true}\n');});
 const first=await f.configure(),session={id:'original',configuration:first};f.onStart(session);f.onEnd(session);await until(()=>originalSocket);
 assert.equal(await f.configure(),null);assert.equal(f.cancelled.length,1);
 originalSocket.end('{"kind":"error","message":"original cancellation unconfirmed"}\n');await assert.rejects(f.lifecycle.whenIdle(),/cleanup failed/i);
 for(const status of ['unknown','pending','failed','active']){f.setStatus(status);assert.equal(await f.configure(),null);}assert.deepEqual(f.queries,Array(4).fill(first.__ynxJsLaunch));f.onEnd(session);await new Promise(resolve=>setImmediate(resolve));assert.equal(f.cancelled.length,1);assert.ok(f.messages.some(message=>/unconfirmed|unresolved/i.test(message)));
 f.setStatus('retired');const next=await f.configure();assert.ok(next?.__ynxJsLaunch);assert.notEqual(next.__ynxJsLaunch,first.__ynxJsLaunch);assert.deepEqual(f.queries,Array(5).fill(first.__ynxJsLaunch));assert.equal(f.cancelled.length,1);
}));
test('legacy cancellation without retirement proof keeps the original launch unresolved',()=>fixture(async f=>{
 f.setCancelHandler(s=>s.write('{"kind":"cancelled"}\n'));const original=await f.configure(),session={id:'legacy',configuration:original};f.onStart(session);f.onEnd(session);
 await assert.rejects(f.lifecycle.whenIdle(),/cleanup failed/i);assert.equal(await f.configure(),null);assert.deepEqual(f.cancelled,[original.__ynxJsLaunch]);assert.deepEqual(f.queries,[original.__ynxJsLaunch]);assert.ok(f.messages.some(message=>/unconfirmed/i.test(message)));
}));
test('fast result before session started ends exactly that session; unrelated concurrent launch survives',()=>fixture(async f=>{
 const a=await f.configure(),b=await f.configure();f.observed.get(a.__ynxJsLaunch).end('{"kind":"ended","code":0,"cancelled":false}\n');await new Promise(ok=>setImmediate(ok));
 f.onStart({id:'other',configuration:b});f.onStart({id:'finished',configuration:a});await until(()=>f.stops.length===1);assert.deepEqual(f.stops,['finished']);await until(()=>f.cancelled.includes(a.__ynxJsLaunch));assert.ok(!f.cancelled.includes(b.__ynxJsLaunch));
}));
test('cancel before late result cannot restart or stop another session; observer disconnect ends current session',()=>fixture(async f=>{
 const a=await f.configure(),session={id:'cancelled',configuration:a};f.onStart(session);f.onEnd(session);await until(()=>f.cancelled.length===1);f.observed.get(a.__ynxJsLaunch).end('{"kind":"ended","code":0,"cancelled":false}\n');
 const b=await f.configure();f.onStart({id:'disconnected',configuration:b});f.observed.get(b.__ynxJsLaunch).destroy();await until(()=>f.stops.length===1);assert.deepEqual(f.stops,['disconnected']);assert.ok(f.messages.some(x=>x.includes('disconnected')));
}));
test('prepare expiry or failed start ends Running session and reports failure',()=>fixture(async f=>{const a=await f.configure();f.onStart({id:'not-started',configuration:a});f.observed.get(a.__ynxJsLaunch).end('{"kind":"ended","code":null,"cancelled":true}\n');await until(()=>f.stops.length===1);assert.deepEqual(f.stops,['not-started']);assert.ok(f.messages.some(x=>x.includes('did not complete')));}));
test('a null observer response retires only the original session and reports the invalid response',()=>fixture(async f=>{
 const original=await f.configure(),other=await f.configure();f.onStart({id:'invalid-observer',configuration:original});f.onStart({id:'other-observer',configuration:other});
 f.observed.get(original.__ynxJsLaunch).end('null\n');await until(()=>f.stops.length===1);
 assert.deepEqual(f.stops,['invalid-observer']);assert.ok(f.messages.some(message=>message.includes('Invalid JavaScript observation response')));assert.ok(!f.cancelled.includes(other.__ynxJsLaunch));
}));
test('signal termination and an unknown old-host exit are not presented as successful runs',()=>fixture(async f=>{
 for(const [id,result,expected] of [['signal',{kind:'ended',code:null,signal:'SIGTERM',cancelled:false},'SIGTERM'],['unknown',{kind:'ended',code:null,cancelled:false},'unknown']]){
  const a=await f.configure();f.onStart({id,configuration:a});f.observed.get(a.__ynxJsLaunch).end(JSON.stringify(result)+'\n');
  await until(()=>f.stops.includes(id));assert.ok(f.messages.some(x=>x.includes(expected)),JSON.stringify(f.messages));
 }
}));
test('supervisor observation preserves actual child signal and ordinary exit statuses',async()=>{
 for(const [source,expected] of [['process.kill(process.pid,"SIGTERM")',{code:null,signal:'SIGTERM'}],['process.exit(0)',{code:0,signal:null}],['process.exit(17)',{code:17,signal:null}]]){
  const child=spawn(process.execPath,['-e',source]);const result=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});
  assert.deepEqual(jsLaunchObservation(result),{kind:'ended',...expected,cancelled:false});
 }
});
