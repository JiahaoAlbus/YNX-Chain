import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {writeJsDebugInput} from './local-js-debug-session.mjs';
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
