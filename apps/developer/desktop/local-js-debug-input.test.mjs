import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {writeJsDebugInput,observeJsDebugInputFailure} from './local-js-debug-session.mjs';
const require=createRequire(new URL('../runtime/theia/package.json',import.meta.url));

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
