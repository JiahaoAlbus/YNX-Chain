import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {spawn,spawnSync} from 'node:child_process';
import {createServer,createConnection} from 'node:net';
import {once} from 'node:events';
import {EventEmitter} from 'node:events';
import {PassThrough,Writable} from 'node:stream';
import {registerHooks} from 'node:module';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {writeJsDebugInput,observeJsDebugInputFailure,createJsDebugRpcQueue,prepareConnectedJsLaunch,acknowledgeJsDebugResult,confirmJsDebugResultReceipt,receiveJsGuardianResult,createJsPreparationTracker,withJsPreparationIdentity,beginJsDebugPreparation,reserveJsDebugPort,assertJsDebugLaunchActive,decodeJsDebugInput,createJsDebugOutputFlow,createJsDebugOutputFence,notifyJsDebugOutputFailure,observeJsDebugRpcInput} from './local-js-debug-session.mjs';
const require=createRequire(new URL('../runtime/theia/package.json',import.meta.url));

test('the actual JavaScript launcher displays an output failure and exits unsuccessfully', {timeout:5000},async()=>{
 const root=await mkdtemp('/private/tmp/yi-'),path=join(root,'debug.sock');let received='';
 const server=createServer(socket=>{socket.setEncoding('utf8');socket.on('error',()=>{});let buffer='',started=false;socket.on('data',chunk=>{if(started)return;buffer+=chunk;const at=buffer.indexOf('\n');if(at<0)return;const message=JSON.parse(buffer.slice(0,at));if(message.op!=='start')return;started=true;socket.write(JSON.stringify({kind:'ready',inputMode:'internalConsole'})+'\n');notifyJsDebugOutputFailure(socket);});});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(path,resolve);});
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('YNX_CORE_')));
 Object.assign(env,{YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'00000000-0000-4000-8000-000000000001',YNX_JS_DEBUG_LAUNCH:'11111111-1111-4111-8111-111111111111',YNX_JS_DEBUG_SOCKET:path});
 const child=spawn(process.execPath,[fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url))],{env,stdio:['ignore','ignore','pipe']});child.stderr.setEncoding('utf8');child.stderr.on('data',chunk=>received+=chunk);const done=once(child,'close');
 try{const [code]=await done;assert.equal(code,1);assert.match(received,/output could not be verified/i);}
 finally{if(child.exitCode===null&&child.signalCode===null){child.kill();await done.catch(()=>{});}await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});
test('native JavaScript cleanup cannot certify a missing original process',{skip:process.platform!=='darwin'},async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-js-snapshot-helper-')),helper=join(root,'ynx-process-tree');
 try{const built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk','-Wall','-Wextra','-Werror',fileURLToPath(new URL('../runtime/ynx-workbench/native/process-tree.c',import.meta.url)),'-o',helper],{encoding:'utf8'});assert.equal(built.status,0,built.stderr||built.error?.message);
  const missing=spawnSync(helper,['2147483647','--force-snapshot'],{encoding:'utf8'});assert.notEqual(missing.status,0);assert.equal(missing.stdout,'');
 }finally{await rm(root,{recursive:true,force:true});}
});
test('JavaScript terminal input requires canonical base64 without silently changing bytes',()=>{
 for(const input of ['A','YR==','YW=J','@@==','YQ='])assert.throws(()=>decodeJsDebugInput(input),/invalid.*input/i);
 const original=Buffer.from([0,255,128,65]);assert.deepEqual(decodeJsDebugInput(original.toString('base64')),original);assert.deepEqual(decodeJsDebugInput(''),Buffer.alloc(0));
});
test('real JavaScript process output pauses until its slow client drains without losing bytes',{timeout:8000},async()=>{
 const child=spawn(process.execPath,['-e','process.stdout.write(Buffer.alloc(2*1024*1024,65),()=>process.exit(0))'],{stdio:['ignore','pipe','pipe']}),socket=new PassThrough({highWaterMark:1024}),entry={consoleMode:'internalConsole',child};
 const flow=createJsDebugOutputFlow(entry,socket);child.stdout.on('data',data=>flow.write('stdout',data));child.stderr.on('data',data=>flow.write('stderr',data));const done=once(child,'close');
 try{
  const deadline=Date.now()+2000;while(!child.stdout.isPaused()){if(Date.now()>deadline)throw Error('Expected original output backpressure');await new Promise(resolve=>setTimeout(resolve,5));}
  await new Promise(resolve=>setTimeout(resolve,50));assert.equal(child.exitCode,null);assert.ok(socket.writableLength<256*1024);
  let pending='',bytes=0;socket.setEncoding('utf8');socket.on('data',chunk=>{pending+=chunk;for(let at;(at=pending.indexOf('\n'))>=0;){const frame=JSON.parse(pending.slice(0,at));pending=pending.slice(at+1);assert.equal(frame.stream,'stdout');bytes+=Buffer.from(frame.data,'base64').length;}});socket.resume();
  const [code,signal]=await done;assert.equal(code,0);assert.equal(signal,null);assert.equal(bytes,2*1024*1024);assert.equal(pending,'');
 }finally{flow.dispose();socket.destroy();if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await done.catch(()=>{});}}
});
test('PTY output resumes after drain only while the original session remains active',()=>{
 const socket=new EventEmitter();socket.destroyed=false;socket.writableEnded=false;socket.write=()=>false;let pauses=0,resumes=0;const entry={consoleMode:'integratedTerminal',child:{pause(){pauses++;},resume(){resumes++;}}};const flow=createJsDebugOutputFlow(entry,socket);
 flow.write('stdout','x');assert.equal(pauses,1);socket.emit('drain');assert.equal(resumes,1);flow.write('stdout','y');entry.stopping=Promise.resolve();socket.emit('drain');assert.equal(resumes,1);flow.dispose();
});
test('verified output fence releases paused guardian pipes without waiting for the client',()=>{
 const socket=new EventEmitter();socket.destroyed=false;socket.writableEnded=false;socket.write=()=>false;let paused=0,resumed=0;
 const source=()=>({pause(){paused++;},resume(){resumed++;}}),entry={consoleMode:'internalConsole',child:{stdout:source(),stderr:source()}},flow=createJsDebugOutputFlow(entry,socket);
 flow.write('stdout','last output');assert.equal(paused,2);flow.releaseAfterFence();assert.equal(resumed,2);entry.stopping=Promise.resolve();socket.emit('drain');assert.equal(resumed,2);flow.dispose();
});
test('output fence preserves binary and split output until both original streams end',()=>{
 const token='a'.repeat(64),seen={stdout:[],stderr:[]};let completed=0;
 const fence=createJsDebugOutputFence(token,(stream,bytes)=>seen[stream].push(bytes),()=>completed++);
 const marker=stream=>Buffer.from(`\0YNX-JS-${token}-${stream}\0`),out=Buffer.from([0,255,65,0,66]),err=Buffer.from('original error');
 const first=Buffer.concat([out,marker('stdout')]),second=Buffer.concat([err,marker('stderr')]);for(const byte of first)fence.write('stdout',Buffer.from([byte]));
 assert.equal(completed,0);for(const byte of second)fence.write('stderr',Buffer.from([byte]));assert.equal(completed,1);assert.equal(fence.complete(),true);assert.deepEqual(Buffer.concat(seen.stdout),out);assert.deepEqual(Buffer.concat(seen.stderr),err);
 assert.throws(()=>fence.write('stdout',Buffer.from('late')),/after its fence/);
});
test('output fence immediately forwards short interactive prompts',()=>{
 const output=[],fence=createJsDebugOutputFence('a'.repeat(64),(stream,bytes)=>output.push([stream,bytes.toString()]),()=>assert.fail('fence not yet complete'));
 fence.write('stdout',Buffer.from('Enter value: '));assert.deepEqual(output,[['stdout','Enter value: ']]);
 fence.write('stdout',Buffer.from([0]));assert.equal(output.length,1);fence.write('stdout',Buffer.from('not-a-marker'));assert.equal(output[1][1],'\0not-a-marker');
});

test('current JavaScript supervisor loads with the retained sealed PTY dependency contract',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-js-old-pty-')),stub=join(root,'legacy.mjs'),url=new URL('./local-js-debug-session.mjs?retained-pty-compat',import.meta.url).href;
 await writeFile(stub,'export async function loadSealedDebugPty() { return {}; }\n');
 const hook=registerHooks({resolve(specifier,context,next){if(context.parentURL===url && specifier==='./local-debug-session.mjs')return next(pathToFileURL(stub).href,context);return next(specifier,context);}});
 try{const current=await import(url);assert.equal(typeof current.createJsDebugSessionSupervisor,'function');assert.equal(typeof current.createJsDebugRpcQueue,'function');}
 finally{hook.deregister();await rm(root,{recursive:true,force:true});}
});

test('JavaScript debug socket rejects invalid input before any queued launch',async()=>{
 let started=0,failures=0;const server=createServer(socket=>{
  let buffer='';socket.setEncoding('utf8');const enqueue=createJsDebugRpcQueue(async message=>{if(message.op==='start')started++;},()=>socket.destroyed||socket.writableEnded,()=>{failures++;socket.end();});
  socket.on('data',chunk=>{buffer+=chunk;for(let at;(at=buffer.indexOf('\n'))>=0;){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);enqueue(line);}});
 });server.listen(0,'127.0.0.1');await once(server,'listening');const socket=createConnection({host:'127.0.0.1',port:server.address().port});
 try{await once(socket,'connect');socket.end('{bad json\n{"op":"start"}\n');await once(socket,'close');assert.equal(failures,1);assert.equal(started,0);}
 finally{socket.destroy();await new Promise(resolve=>server.close(resolve));}
});
test('JavaScript debug socket preserves split UTF-8 and rejects corrupted paths', {timeout:3000}, async()=>{
 const seen=[],errors=[];let received;const first=new Promise(resolve=>{received=resolve;});const server=createServer(socket=>{let buffer='';const enqueue=createJsDebugRpcQueue(message=>{seen.push(message);received();},()=>socket.destroyed||socket.writableEnded,error=>{errors.push(error);socket.end();});
  observeJsDebugRpcInput(socket,text=>{buffer+=text;for(let at;(at=buffer.indexOf('\n'))>=0;){enqueue(buffer.slice(0,at));buffer=buffer.slice(at+1);}},error=>{errors.push(error);socket.end();});
 });server.listen(0,'127.0.0.1');await once(server,'listening');const socket=createConnection({host:'127.0.0.1',port:server.address().port});
 try{await once(socket,'connect');const valid=Buffer.from('{"path":"项目.js"}\n');for(const byte of valid)socket.write(Buffer.from([byte]));await first;
  socket.write(Buffer.concat([Buffer.from('{"path":"'),Buffer.from([0xff]),Buffer.from('.js"}\n')]));await once(socket,'end');
  assert.deepEqual(seen,[{path:'项目.js'}]);assert.equal(errors.length,1);assert.match(errors[0].message,/Invalid UTF-8/);
 }finally{socket.destroy();await new Promise(resolve=>server.close(resolve));}
});
test('JavaScript debug connection loss retires pending preparation and prevents target launch',async()=>{
 let closed=false,release,retired=0;const original={id:'original'},pending=prepareConnectedJsLaunch(()=>closed,()=>new Promise(resolve=>release=()=>resolve(original)),async value=>{assert.equal(value,original);retired++;});
 closed=true;release();assert.equal(await pending,undefined);assert.equal(retired,1);assert.throws(()=>assertJsDebugLaunchActive(()=>closed,{}),/closed before target launch/);
 closed=false;assert.throws(()=>assertJsDebugLaunchActive(()=>closed,{stopping:Promise.resolve()}),/closed before target launch/);assert.doesNotThrow(()=>assertJsDebugLaunchActive(()=>closed,{}));
});
test('JavaScript result acknowledgement remains pending until its original write completes',async()=>{
 let release,frame;const stream=new Writable({write(chunk,_encoding,callback){frame=chunk.toString();release=callback;}}),entry={id:'original'};
 const pending=acknowledgeJsDebugResult(entry,stream);assert.equal(entry.resultReceiptPending,true);assert.deepEqual(JSON.parse(frame),{kind:'result-received',launchId:'original'});
 release();await pending;assert.equal(entry.resultReceiptPending,false);stream.destroy();
 const closed=new Writable({write(_chunk,_encoding,callback){callback();}});closed.destroy();const unresolved={id:'unconfirmed'};
 await assert.rejects(acknowledgeJsDebugResult(unresolved,closed),/receipt was lost/);assert.equal(unresolved.resultReceiptPending,true);
});
test('a stalled result acknowledgement remains unconfirmed after timeout and late completion',async()=>{
 let release,released=false;const stream=new Writable({write(_chunk,_encoding,callback){release=()=>{if(!released){released=true;callback();}};}}),entry={id:'stalled'};
 const original=acknowledgeJsDebugResult(entry,stream,20).then(()=>null,error=>error);
 const outcome=await Promise.race([original,new Promise(resolve=>setTimeout(()=>resolve('still-pending'),100))]);
 try{assert.notEqual(outcome,'still-pending');assert.match(outcome.message,/receipt.*unconfirmed/i);assert.equal(entry.resultReceiptPending,true);release();await new Promise(resolve=>setImmediate(resolve));assert.equal(entry.resultReceiptPending,true);}
 finally{release?.();stream.destroy();}
});
test('negotiated result receipt remains pending until the matching guardian confirms it',async()=>{
 let frame;const stream=new Writable({write(chunk,_encoding,callback){frame=chunk.toString();callback();}}),entry={id:'original',resultReceiptConfirmation:true};
 await acknowledgeJsDebugResult(entry,stream);assert.deepEqual(JSON.parse(frame),{kind:'result-received',launchId:'original'});assert.equal(entry.resultReceiptPending,true);
 assert.throws(()=>confirmJsDebugResultReceipt(entry,'different'),/confirmation is invalid/);assert.equal(entry.resultReceiptPending,true);
 confirmJsDebugResultReceipt(entry,'original');assert.equal(entry.resultReceiptPending,false);assert.equal(entry.resultReceiptConfirmed,true);
 assert.throws(()=>confirmJsDebugResultReceipt(entry,'original'),/confirmation is invalid/);stream.destroy();
});
test('lost guardian receipt confirmation retains its timeout cause and never retires early',{timeout:3000},async()=>{
 const entry={id:'original',resultReceipt:true,resultReceiptConfirmation:true};let retired=0,handlerError;const sockets=new Set();
 const server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));socket.once('data',()=>{receiveJsGuardianResult(entry,{op:'target-exit',code:0,signal:null},socket,async()=>{retired++;},{confirmationTimeoutMs:20}).catch(error=>{handlerError=error;socket.destroy();});});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const client=createConnection({host:'127.0.0.1',port:server.address().port});client.resume();
 try{await once(client,'connect');client.write('result');const closed=await Promise.race([once(client,'close').then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),150))]);assert.equal(closed,true);assert.equal(handlerError,undefined);assert.equal(retired,0);assert.equal(entry.resultReceiptPending,true);assert.match(entry.resultReceiptFailure?.message||'',/confirmation.*timed out/i);assert.throws(()=>confirmJsDebugResultReceipt(entry,'original'),/confirmation is invalid/);assert.equal(entry.resultReceiptPending,true);}
 finally{clearTimeout(entry.resultReceiptTimer);client.destroy();for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));}
});
test('legacy guardian spawn error waits for the original close and preserves its first cause',async()=>{
 const launch=new PassThrough(),frames=[];launch.on('data',chunk=>frames.push(JSON.parse(chunk.toString())));const entry={id:'legacy',launchSocket:launch},socket=new PassThrough();socket.resume();let retired=0;
 await receiveJsGuardianResult(entry,{op:'target-exit',error:'spawn ENOENT'},socket,async()=>{retired++;});
 assert.equal(retired,0);assert.equal(entry.targetExit,undefined);assert.equal(entry.targetFailure,'spawn ENOENT');assert.equal(frames.length,1);assert.equal(frames[0].kind,'notice');assert.match(frames[0].message,/spawn ENOENT/);
 await assert.rejects(receiveJsGuardianResult(entry,{op:'target-exit'},socket,async()=>{retired++;}),/exit code/);assert.equal(retired,0);
 await receiveJsGuardianResult(entry,{op:'target-exit',code:-2,signal:null},socket,async()=>{retired++;});
 assert.equal(retired,1);assert.deepEqual(entry.targetExit,{code:null,signal:null,error:true});assert.equal(entry.targetFailure,'spawn ENOENT');assert.equal(frames.length,1);socket.destroy();launch.destroy();
});
test('current guardian spawn failure normalizes its negative OS code without hiding the cause',async()=>{
 const entry={id:'current'},socket=new PassThrough();socket.resume();let retired=0;
 await receiveJsGuardianResult(entry,{op:'target-exit',code:-2,signal:null,error:'spawn ENOENT'},socket,async()=>{retired++;});
 assert.equal(retired,1);assert.deepEqual(entry.targetExit,{code:null,signal:null,error:true});assert.equal(entry.targetFailure,'spawn ENOENT');socket.destroy();
});
test('a target failure is shown without stopping before the original receipt confirmation',async()=>{
 const launch=new PassThrough(),guard=new PassThrough(),frames=[];launch.on('data',chunk=>frames.push(JSON.parse(chunk.toString())));guard.resume();let retired=0,released=0;
 const entry={id:'original',launchSocket:launch,resultReceipt:true,resultReceiptConfirmation:true,outputFence:{complete:()=>true},outputFlow:{releaseAfterFence(){released++;}}};
 await receiveJsGuardianResult(entry,{op:'target-exit',code:-2,signal:null,error:'spawn ENOENT'},guard,async()=>{retired++;});
 assert.equal(retired,0);assert.equal(entry.resultReceiptPending,true);assert.equal(frames.length,1);assert.equal(frames[0].kind,'notice');assert.match(frames[0].message,/spawn ENOENT/);
 await receiveJsGuardianResult(entry,{op:'result-receipt-confirmed',launchId:'original'},guard,async()=>{retired++;});
 assert.equal(retired,1);assert.equal(released,1);assert.equal(frames.length,1);launch.destroy();guard.destroy();
});
test('JavaScript preparation reserves identity during preflight and only confirms a pre-dispatch failure',async()=>{
 const id='12345678-abcd-4abc-8abc-123456789abc',later='12345678-abcd-4abc-8abc-123456789abd',launches=new Map(),retired=new Set(),preparing=new Set();let finish;
 const pending=withJsPreparationIdentity(id,launches,retired,preparing,async()=>{await new Promise(resolve=>finish=resolve);throw Error('preflight disconnected');});
 assert.equal(preparing.has(id),true);await assert.rejects(withJsPreparationIdentity(id,launches,retired,preparing,async()=>assert.fail('duplicate dispatched')),/already used/);
 finish();await assert.rejects(pending,/preflight disconnected/);assert.equal(preparing.has(id),false);assert.equal(retired.has(id),true);
 await assert.rejects(withJsPreparationIdentity(later,launches,retired,preparing,async(_id,dispatch)=>{dispatch();throw Error('allocation lost');}),/allocation lost/);
 assert.equal(retired.has(later),false);assert.equal(preparing.has(later),false);
});
test('JavaScript preflights reserve bounded capacity before asynchronous validation',async()=>{
 const launches=new Map(),retired=new Set(),preparing=new Set(),id=n=>`12345678-abcd-4abc-8abc-${n.toString(16).padStart(12,'0')}`;let finish,called=0;
 const gate=new Promise(resolve=>{finish=resolve;}),running=Array.from({length:8},(_,i)=>withJsPreparationIdentity(id(i),launches,retired,preparing,async()=>{called++;await gate;}));
 assert.equal(called,8);assert.equal(preparing.size,8);await assert.rejects(withJsPreparationIdentity(id(8),launches,retired,preparing,async()=>assert.fail('over-limit preflight ran')),/admission is unavailable/);
 assert.equal(retired.has(id(8)),true);assert.equal(preparing.size,8);finish();await Promise.all(running);assert.equal(preparing.size,0);
 await withJsPreparationIdentity(id(9),launches,retired,preparing,async()=>{called++;});assert.equal(called,9);
 for(let i=0;i<7;i++)launches.set(id(i),{});preparing.add(id(0));await withJsPreparationIdentity(id(10),launches,retired,preparing,async()=>{called++;});assert.equal(called,10);
});
test('a rejected console can be retired before allocation; a dispatched preparation remains unknown',async()=>{
 const launches=new Map(),retired=new Set(),preparing=new Set(),id='12345678-abcd-4abc-8abc-123456789abc',next='12345678-abcd-4abc-8abc-123456789abd';
 const admission={stopped:false,faulted:false,launches:0,preparing:0,leased:0,consoleMode:'externalTerminal'};let allocations=0;
 await assert.rejects(withJsPreparationIdentity(id,launches,retired,preparing,async(_id,mark)=>{beginJsDebugPreparation(admission,mark);allocations++;}),/External JavaScript terminals/);
 assert.equal(allocations,0);assert.equal(retired.has(id),true);
 await assert.rejects(withJsPreparationIdentity(next,launches,retired,preparing,async(_id,mark)=>{beginJsDebugPreparation({...admission,consoleMode:'integratedTerminal'},mark);allocations++;throw Error('allocation reply lost');}),/allocation reply lost/);
 assert.equal(allocations,1);assert.equal(retired.has(next),false);
});
test('JavaScript shutdown waits for original preparation and reports an unconfirmed timeout',async()=>{
 const tracker=createJsPreparationTracker();let finish,settled=false;
 const original=tracker.track(new Promise(resolve=>{finish=resolve;}));const closing=tracker.wait(1000).then(()=>{settled=true;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);finish();await original;await closing;assert.equal(settled,true);
 let late;const pending=tracker.track(new Promise(resolve=>{late=resolve;}));await assert.rejects(tracker.wait(20),/request cleanup is unconfirmed/);
 late();await pending;await tracker.wait(20);
});
test('shutdown waits for an in-flight start and suppresses queued work',async()=>{
 const tracker=createJsPreparationTracker(),seen=[];let closed=false,finish,entered;
 const gate=new Promise(resolve=>{finish=resolve;}),started=new Promise(resolve=>{entered=resolve;});
 const enqueue=createJsDebugRpcQueue(message=>tracker.track((async()=>{seen.push(message.op);entered();await gate;})()),()=>closed,error=>assert.fail(error));
 const start=enqueue('{"op":"start"}');await started;const queued=enqueue('{"op":"input"}');closed=true;
 await assert.rejects(tracker.wait(20),/request cleanup is unconfirmed/);finish();await Promise.all([start,queued]);await tracker.wait(20);assert.deepEqual(seen,['start']);
});
test('JavaScript admission rechecks an unconfirmed cleanup after port allocation',async()=>{
 let finish,unavailable=false,allocations=0,created=0;const leased=new Set();
 const allocation=()=>{allocations++;return new Promise(resolve=>finish=()=>{leased.add(41234);resolve(41234);});};
 const pending=reserveJsDebugPort(allocation,()=>unavailable,port=>leased.delete(port),port=>{created++;return port;});
 unavailable=true;finish();await assert.rejects(pending,/admission is unavailable/);assert.equal(allocations,1);assert.equal(leased.size,0);assert.equal(created,0);
 unavailable=false;const port=await reserveJsDebugPort(async()=>{leased.add(41235);return 41235;},()=>unavailable,value=>leased.delete(value),value=>{created++;return value;});
 assert.equal(port,41235);assert.equal(leased.has(port),true);assert.equal(created,1);
 assert.throws(()=>assertJsDebugLaunchActive(()=>false,{},()=>true),/admission is unavailable/);
 assert.doesNotThrow(()=>assertJsDebugLaunchActive(()=>false,{},()=>false));
});
test('JavaScript debug queued messages are bounded while admission is pending',async()=>{
 let release,entered;const ready=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve),seen=[],errors=[];
 const enqueue=createJsDebugRpcQueue(async message=>{seen.push(message.op);if(message.op==='prepare'){entered();await gate;}},()=>false,error=>errors.push(error));
 const first=enqueue('{"op":"prepare"}');await ready;const pending=[];for(let i=0;i<1100;i++)pending.push(enqueue('{"op":"start"}'));
 assert.equal(errors.length,1);assert.match(errors[0].message,/queue.*bound/i);release();await Promise.all([first,...pending]);assert.deepEqual(seen,['prepare']);
});

test('split UTF-8 input reaches the real JavaScript PTY without replacement characters',{skip:process.platform!=='darwin',timeout:10000},async t=>{
 const pty=require('node-pty'),terminal=pty.spawn(process.execPath,['-e',"process.stdin.once('data',d=>{process.stdout.write('BYTES:'+d.toString('hex'),()=>process.exit(0))})"],{name:'xterm',cols:80,rows:24,env:{PATH:'/usr/bin:/bin',TERM:'xterm'}});
 let closed=false,output='';t.after(()=>{if(!closed)terminal.kill();});terminal.onData(data=>output+=data);
 const exited=new Promise(resolve=>terminal.onExit(result=>{closed=true;resolve(result);}));
 const bytes=Buffer.from('A中🙂\n'),entry={consoleMode:'integratedTerminal',child:terminal};
 for(const byte of bytes)writeJsDebugInput(entry,Buffer.from([byte]));
 const result=await exited;assert.equal(result.exitCode,0);assert.match(output,new RegExp('BYTES:'+bytes.toString('hex')));
});
test('PTY decoder state belongs to one launch and pipe input retains raw bytes',()=>{
 const a=[],b=[],pipe=[];
 const first={consoleMode:'integratedTerminal',child:{write:value=>a.push(value)}},second={consoleMode:'integratedTerminal',child:{write:value=>b.push(value)}},plain={consoleMode:'internalConsole',child:{stdin:{write:value=>pipe.push(value)}}};
 const bytes=Buffer.from('中');writeJsDebugInput(first,bytes.subarray(0,1));writeJsDebugInput(second,Buffer.from('x'));writeJsDebugInput(first,bytes.subarray(1));
 const raw=Buffer.from([0xff,0x00,0x80]);writeJsDebugInput(plain,raw);
 assert.deepEqual(a,['中']);assert.deepEqual(b,['x']);assert.deepEqual(pipe,[raw]);
});
test('JavaScript exit is not reported successful before original cleanup is confirmed',async()=>{
 const {reportJsDebugExit}=await import('./local-js-debug-session.mjs');let finish;const pending=new Promise(resolve=>finish=resolve),frames=[];
 const reported=reportJsDebugExit({code:0,signal:null},()=>pending,frame=>frames.push(frame));await Promise.resolve();assert.deepEqual(frames,[]);finish();await reported;assert.deepEqual(frames,[{kind:'exit',code:0,signal:null}]);
 const failure=Error('original process cleanup failed'),failed=[];await assert.rejects(reportJsDebugExit({code:0,signal:null},()=>Promise.reject(failure),frame=>failed.push(frame)),error=>error===failure);
 assert.deepEqual(failed,[{kind:'error',message:'JavaScript process cleanup could not be verified'},{kind:'exit',code:null,signal:null}]);
});
test('real target closing its input reports EPIPE without crashing its supervisor',{timeout:5000},async t=>{
 const child=spawn(process.execPath,['-e',"require('node:fs').closeSync(0);process.stdout.write('READY');setTimeout(()=>{},3000)"],{stdio:['pipe','pipe','pipe']});let closed=false;
 t.after(()=>{if(!closed)child.kill('SIGKILL');});child.once('close',()=>closed=true);
 const entry={consoleMode:'internalConsole',child};let failure;
 const failed=new Promise(resolve=>observeJsDebugInputFailure(entry,error=>{failure=error;resolve();}));
 await new Promise((resolve,reject)=>{child.once('error',reject);child.stdout.once('data',resolve);});
 writeJsDebugInput(entry,Buffer.alloc(65536));await failed;
 assert.equal(failure.code,'EPIPE');assert.equal(entry.inputEnded,true);assert.throws(()=>writeJsDebugInput(entry,Buffer.from('late')),/already closed/);
});
test('native debug admission accepts root workspaces while rejecting sibling paths',async()=>{
 for(const module of [await import('./local-debug-session.mjs'),await import('./local-js-debug-session.mjs')]) {const check=module.isDebugPathInside;assert.equal(check('/','/tmp/project/main.js'),true);assert.equal(check('/tmp/project','/tmp/project/main.js'),true);assert.equal(check('/tmp/project','/tmp/project-other/main.js'),false);assert.equal(check('/tmp/project','/tmp/project'),true);assert.equal(check(process.cwd(),'relative.js'),false);assert.equal(check('.','file.js'),false);}
});
test('JavaScript launcher exit identifies the target, never the retired guardian',async()=>{
 const {jsTargetExitFrame}=await import('./local-js-debug-session.mjs');
 assert.deepEqual(jsTargetExitFrame({code:0,signal:null},9),{kind:'exit',code:0,signal:null});
 assert.deepEqual(jsTargetExitFrame({code:null,signal:'SIGTERM'},9),{kind:'exit',code:null,signal:'SIGTERM'});
 assert.deepEqual(jsTargetExitFrame(undefined,9),{kind:'exit',code:null,signal:null});
 assert.deepEqual(jsTargetExitFrame({error:true,code:0},9),{kind:'exit',code:null,signal:null});
});
