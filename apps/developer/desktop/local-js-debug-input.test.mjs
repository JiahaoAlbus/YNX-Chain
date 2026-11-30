import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {createServer,createConnection} from 'node:net';
import {once} from 'node:events';
import {registerHooks} from 'node:module';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {writeJsDebugInput,observeJsDebugInputFailure,createJsDebugRpcQueue,prepareConnectedJsLaunch,assertJsDebugLaunchActive,decodeJsDebugInput} from './local-js-debug-session.mjs';
const require=createRequire(new URL('../runtime/theia/package.json',import.meta.url));

test('JavaScript terminal input requires canonical base64 without silently changing bytes',()=>{
 for(const input of ['A','YR==','YW=J','@@==','YQ='])assert.throws(()=>decodeJsDebugInput(input),/invalid.*input/i);
 const original=Buffer.from([0,255,128,65]);assert.deepEqual(decodeJsDebugInput(original.toString('base64')),original);assert.deepEqual(decodeJsDebugInput(''),Buffer.alloc(0));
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
test('JavaScript debug connection loss retires pending preparation and prevents target launch',async()=>{
 let closed=false,release,retired=0;const original={id:'original'},pending=prepareConnectedJsLaunch(()=>closed,()=>new Promise(resolve=>release=()=>resolve(original)),async value=>{assert.equal(value,original);retired++;});
 closed=true;release();assert.equal(await pending,undefined);assert.equal(retired,1);assert.throws(()=>assertJsDebugLaunchActive(()=>closed,{}),/closed before target launch/);
 closed=false;assert.throws(()=>assertJsDebugLaunchActive(()=>closed,{stopping:Promise.resolve()}),/closed before target launch/);assert.doesNotThrow(()=>assertJsDebugLaunchActive(()=>closed,{}));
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
