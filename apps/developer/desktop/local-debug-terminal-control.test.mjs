import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {forwardDebugTerminalControl,pythonTerminalExitEvent,finishPythonDebugAdapter,finishPythonDebugFailure,retirePythonDebugTree} from './local-debug-session.mjs';

test('debug cleanup never sends an observed exited process PID to the tree helper', async () => {
 let calls = 0;
 for (const snapshot of [false, true]) {
  await assert.rejects(retirePythonDebugTree({pid:1234, exited:()=>true, snapshot, run:async()=>{calls++;}}), /identity is unconfirmed/);
 }
 assert.equal(calls, 0);
 const argumentsSeen = [];
 await retirePythonDebugTree({pid:1234, exited:()=>false, snapshot:true, run:async(...args)=>{argumentsSeen.push(args);return {stdout:'YNX_PROCESS_TREE_SNAPSHOT_CAPTURED\n'};}});
 assert.deepEqual(argumentsSeen, [['1234','--force-snapshot']]);
 await assert.rejects(retirePythonDebugTree({pid:1234, exited:()=>false, snapshot:true, run:async()=>({stdout:''})}), /snapshot was not confirmed/);
});
const require=createRequire(new URL('../runtime/theia/package.json',import.meta.url));
test('Python failure reports the original error and unconfirmed cleanup before closing',async()=>{
 let reject;const pending=new Promise((_,fail)=>reject=fail),events=[];
 const finished=finishPythonDebugFailure(Error('original protocol failure'),()=>pending,message=>events.push(message),()=>events.push('closed'));
 await Promise.resolve();assert.deepEqual(events,[]);reject(Error('original cleanup failure'));await finished;
 assert.deepEqual(events,[{kind:'error',message:'original protocol failure; debug cleanup is unconfirmed: original cleanup failure'},'closed']);
 const clean=[];await finishPythonDebugFailure(Error('original protocol failure'),()=>Promise.resolve(),message=>clean.push(message),()=>clean.push('closed'));
 assert.deepEqual(clean,[{kind:'error',message:'original protocol failure'},'closed']);
});
test('Python adapter exit waits for cleanup and reports an unconfirmed cleanup failure',async()=>{
 let complete;const pending=new Promise(resolve=>complete=resolve),events=[];const finished=finishPythonDebugAdapter(0,null,()=>pending,message=>events.push(message),()=>events.push('closed'));
 await Promise.resolve();assert.deepEqual(events,[]);complete();await finished;assert.deepEqual(events,[{kind:'exit',code:0,signal:null},'closed']);
 const failed=[];await finishPythonDebugAdapter(0,null,()=>Promise.reject(Error('original cleanup failed')),message=>failed.push(message),()=>failed.push('closed'));
 assert.deepEqual(failed,[{kind:'error',message:'Python debug cleanup could not be verified'},'closed']);
});
test('a protocol failure supersedes adapter exit while cleanup is pending',async()=>{
 let complete,failed=false;const pending=new Promise(resolve=>complete=resolve),events=[];
 const finished=finishPythonDebugAdapter(0,null,()=>pending,message=>events.push(message),()=>events.push('closed'),()=>!failed);
 failed=true;complete();await finished;assert.deepEqual(events,[]);
});
test('Python terminal controls validate dimensions and preserve live PTY errors',()=>{
 const failure=Error('original PTY resize failure'),terminal={write(){},resize(){throw failure;}};
 assert.throws(()=>forwardDebugTerminalControl({op:'resize',columns:0,rows:24},terminal,false),/Invalid terminal dimensions/);
 assert.throws(()=>forwardDebugTerminalControl({op:'resize',columns:0,rows:24},terminal,true),/Invalid terminal dimensions/);
 assert.throws(()=>forwardDebugTerminalControl({op:'input',data:null},terminal,true),/Invalid terminal input/);
 assert.throws(()=>forwardDebugTerminalControl({op:'resize',columns:80,rows:24},terminal,false),error=>error===failure);
 assert.equal(forwardDebugTerminalControl({op:'stop'},terminal,false),false);
});
test('late input and resize do not replace the real PTY exit outcome',{skip:process.platform!=='darwin',timeout:10000},async t=>{
 const pty=require('node-pty'),terminal=pty.spawn(process.execPath,['-e',"process.stdin.once('data',d=>{process.stdout.write('CHILD_INPUT:'+d,()=>process.exit(7));});"],{name:'xterm',cols:80,rows:24,env:{PATH:'/usr/bin:/bin',TERM:'xterm'}});let closed=false,output='';t.after(()=>{if(!closed)terminal.kill();});terminal.onData(data=>{output+=data;});
 const exited=new Promise(resolve=>terminal.onExit(result=>{closed=true;resolve(result);}));assert.equal(forwardDebugTerminalControl({op:'resize',columns:101,rows:37},terminal,false),true);assert.equal(forwardDebugTerminalControl({op:'input',data:'hello\n'},terminal,false),true);
 const result=await exited;assert.equal(result.exitCode,7);assert.match(output,/CHILD_INPUT:hello/);assert.equal(forwardDebugTerminalControl({op:'input',data:'late\n'},terminal,true),true);assert.equal(forwardDebugTerminalControl({op:'resize',columns:80,rows:24},terminal,true),true);
});

test('a signal on a real macOS PTY is not converted to successful exit zero',{skip:process.platform!=='darwin',timeout:10000},async t=>{
 const pty=require('node-pty'),terminal=pty.spawn('/bin/cat',[],{name:'xterm',cols:80,rows:24,env:{PATH:'/usr/bin:/bin',TERM:'xterm'}});let closed=false;t.after(()=>{if(!closed)terminal.kill();});
 const exited=new Promise(resolve=>terminal.onExit(value=>{closed=true;resolve(value);}));terminal.kill('SIGTERM');const raw=await exited;assert.equal(raw.signal,15);const sent=JSON.parse(JSON.stringify(pythonTerminalExitEvent(raw)));assert.equal(sent.kind,'terminalExit');assert.equal(sent.signal,15);assert.equal(Object.hasOwn(sent,'exitCode'),false);
});
test('ordinary Python PTY exit codes remain unchanged in the supervisor receipt',()=>{
 for(const exitCode of [0,7])assert.deepEqual(pythonTerminalExitEvent({exitCode,signal:0}),{kind:'terminalExit',exitCode,signal:0});
});
