import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import Module, { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { transformConptyReady } from './cpp-conpty-ready.mjs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const require=createRequire(import.meta.url),{createConptyWorker}=require('../../ynx-workbench/lib/cpp-conpty-worker.cjs');
const workerFile=fileURLToPath(new URL('../../ynx-workbench/lib/cpp-conpty-worker.cjs',import.meta.url));
async function waitFor(check){const until=Date.now()+10000;for(;;){const value=check();if(value)return value;if(Date.now()>until)throw Error('Timed out waiting for original worker');await new Promise(resolve=>setTimeout(resolve,20));}}
function frames(stream){let pending='';const found=[];stream.setEncoding('utf8');stream.on('data',value=>{pending+=value;for(let at;(at=pending.indexOf('\n'))>=0;){found.push(JSON.parse(pending.slice(0,at)));pending=pending.slice(at+1);}});return found;}
function control(input,frame){input.write(JSON.stringify(frame)+'\n');}

test('the private ConPTY worker runs one admitted command and retains delayed identity',async()=>{
 const input=new PassThrough(),output=new PassThrough(),messages=frames(output);let data,exit,spawns=0,killArgs,dimensions,writes='';const terminal=new EventEmitter();Object.assign(terminal,{pid:0,onData(fn){data=fn;},onExit(fn){exit=fn;},write(value){writes+=value;},resize(cols,rows){dimensions=[cols,rows];},kill(...args){killArgs=args;},pause(){},resume(){}});
 const worker=createConptyWorker({pty:{spawn(){spawns++;return terminal;}},input,output,platform:'win32'}),request=randomUUID(),start={op:'start',request,command:'C:\\tools\\cc.exe',cwd:'C:\\project',args:['a b'],env:{PATH:'C:\\tools'},cols:80,rows:24};
 control(input,{...start,command:'relative.exe'});assert.equal(spawns,0);control(input,start);assert.equal(spawns,1);control(input,start);assert.equal(spawns,1);assert.equal(worker.claimed,true);
 terminal.pid=1234;terminal.emit('ready_datapipe');data('ready');control(input,{op:'input',data:'go\n\0'});control(input,{op:'resize',cols:99,rows:30});control(input,{op:'cancel'});assert.equal(writes,'go\n\0');assert.deepEqual(dimensions,[99,30]);assert.deepEqual(killArgs,[]);exit({exitCode:0xc000013a});assert.equal(worker.ended,true);
 await waitFor(()=>messages.some(value=>value.op==='exit'));assert.ok(messages.some(value=>value.op==='started'&&value.pid===1234));assert.ok(messages.some(value=>value.op==='output'&&Buffer.from(value.data,'base64').toString()==='ready'));assert.equal(messages.find(value=>value.op==='exit').code,0xc000013a);assert.ok(messages.some(value=>value.op==='error'&&/already admitted/.test(value.message)));input.end();output.end();
});

test('uncertain asynchronous input stops further controls but retains original output and exit',async()=>{
 const input=new PassThrough(),output=new PassThrough(),messages=frames(output),terminal=new EventEmitter();let data,exit,writes=0,kills=0,resizes=0;Object.assign(terminal,{pid:4321,onData(fn){data=fn;},onExit(fn){exit=fn;},write(){writes++;},resize(){resizes++;},kill(){kills++;},pause(){},resume(){}});
 const worker=createConptyWorker({pty:{spawn(){return terminal;}},input,output,platform:'win32'});control(input,{op:'start',request:randomUUID(),command:'C:\\cc.exe',cwd:'C:\\project',args:[],env:{PATH:'C:\\bin'},cols:80,rows:24});control(input,{op:'input',data:'first'});terminal.emit('ynxWriteError',new Error('pipe failed'));control(input,{op:'input',data:'second'});control(input,{op:'resize',cols:90,rows:30});control(input,{op:'cancel'});data('still running');exit({exitCode:0});await waitFor(()=>messages.some(value=>value.op==='exit'));assert.equal(writes,1);assert.equal(resizes,0);assert.equal(kills,0);assert.equal(worker.ended,true);assert.ok(messages.some(value=>value.op==='unknown'));assert.ok(messages.some(value=>value.op==='output'&&Buffer.from(value.data,'base64').toString()==='still running'));input.end();output.end();
});

test('pinned ConPTY input failure reaches the original worker and keeps its output and exit',async()=>{
 const vendor=require.resolve('node-pty/lib/windowsTerminal'),source=await readFile(vendor,'utf8'),input=new PassThrough(),output=new PassThrough(),messages=frames(output);let agent,writes=[];
 class Agent { constructor(){agent=this;this.innerPid=0;this.exitCode=0;this.outSocket=new EventEmitter();this.inSocket=new EventEmitter();this.inSocket.write=value=>writes.push(value);} kill(){} }
 const compiled=new Module(vendor);compiled.filename=vendor;compiled.paths=Module._nodeModulePaths(dirname(vendor));const original=compiled.require;compiled.require=function(name){return name==='./windowsPtyAgent'?{WindowsPtyAgent:Agent}:original.call(this,name);};compiled._compile(transformConptyReady(source),vendor);
 const worker=createConptyWorker({pty:{spawn(){return new compiled.exports.WindowsTerminal('fixture.exe',[],{cwd:tmpdir(),env:{},cols:80,rows:24});}},input,output,platform:'win32'});
 control(input,{op:'start',request:randomUUID(),command:'C:\\cc.exe',cwd:'C:\\project',args:[],env:{PATH:'C:\\bin'},cols:80,rows:24});agent.innerPid=1234;agent.outSocket.emit('ready_datapipe');control(input,{op:'input',data:'first'});agent.inSocket.emit('error',Object.assign(new Error('lost pipe'),{code:'EPIPE'}));control(input,{op:'input',data:'second'});agent.outSocket.emit('data','after error');agent.outSocket.emit('close');await waitFor(()=>messages.some(value=>value.op==='exit'));assert.deepEqual(writes,['first']);assert.equal(worker.ended,true);assert.equal(messages.filter(value=>value.op==='unknown').length,1);assert.ok(messages.some(value=>value.op==='output'&&Buffer.from(value.data,'base64').toString()==='after error'));assert.equal(messages.find(value=>value.op==='exit').code,0);input.end();output.end();
});

test('lost supervisor connection pauses output without cancelling or replaying the original child',async()=>{
 const input=new PassThrough(),output=new PassThrough(),terminal=new EventEmitter();let pauses=0,kills=0,spawns=0;Object.assign(terminal,{pid:4321,onData(){},onExit(){},pause(){pauses++;},resume(){},kill(){kills++;}});
 const worker=createConptyWorker({pty:{spawn(){spawns++;return terminal;}},input,output,platform:'win32'});control(input,{op:'start',request:randomUUID(),command:'C:\\cc.exe',cwd:'C:\\project',args:[],env:{PATH:'C:\\bin'},cols:80,rows:24});input.end();await waitFor(()=>worker.outputLost);assert.equal(spawns,1);assert.equal(kills,0);assert.equal(pauses,1);assert.equal(worker.ended,false);output.end();
});
test('Windows ConPTY receives the exact original shell command line',()=>{
 const input=new PassThrough(),output=new PassThrough(),request=randomUUID(),raw='/s /c "node -p process.argv 1 2 "  3""';let received,exit;const terminal=new EventEmitter();Object.assign(terminal,{pid:321,onData(){},onExit(fn){exit=fn;},pause(){},resume(){}});output.resume();createConptyWorker({pty:{spawn(_command,args){received=args;return terminal;}},input,output,platform:'win32'});control(input,{op:'start',request,command:'C:\\Windows\\System32\\cmd.exe',cwd:'C:\\project',args:raw,env:{PATH:'C:\\bin'},cols:80,rows:24});assert.equal(received,raw);exit({exitCode:0});input.end();output.end();
});
test('coalesced individually bounded input frames reach the same task in order',async()=>{
 const input=new PassThrough(),output=new PassThrough(),messages=frames(output),terminal=new EventEmitter(),received=[];let exit;
 Object.assign(terminal,{pid:321,onData(){},onExit(fn){exit=fn;},write(value){received.push(value);},pause(){},resume(){}});
 const worker=createConptyWorker({pty:{spawn(){return terminal;}},input,output,platform:'win32'});
 control(input,{op:'start',request:randomUUID(),command:'C:\\cc.exe',cwd:'C:\\project',args:[],env:{},cols:80,rows:24});
 const values=Array.from({length:20},(_,i)=>String(i).padStart(2,'0')+'x'.repeat(65534));input.write(values.map(data=>JSON.stringify({op:'input',data})+'\n').join(''));
 assert.equal(received.length,values.length);assert.ok(received.every((value,index)=>value===values[index]));assert.equal(worker.outputLost,false);exit({exitCode:0});await waitFor(()=>messages.some(value=>value.op==='exit'));input.end();output.end();
});
test('an oversized control frame still closes input without dispatching a later frame',()=>{
 const input=new PassThrough(),output=new PassThrough(),terminal=new EventEmitter();let writes=0,pauses=0;output.resume();
 Object.assign(terminal,{pid:321,onData(){},onExit(){},write(){writes++;},pause(){pauses++;},resume(){}});
 const worker=createConptyWorker({pty:{spawn(){return terminal;}},input,output,platform:'win32'});
 control(input,{op:'start',request:randomUUID(),command:'C:\\cc.exe',cwd:'C:\\project',args:[],env:{},cols:80,rows:24});
 input.write(JSON.stringify({op:'input',data:'x'.repeat(1024*1024)})+'\n'+JSON.stringify({op:'input',data:'later'})+'\n');
 assert.equal(writes,0);assert.equal(worker.outputLost,true);assert.equal(pauses,1);output.end();
});

test('the actual private worker relays a real original PTY and its exit once',{skip:process.platform==='win32',timeout:30000},async()=>{
 const child=spawn(process.execPath,[workerFile],{env:{...process.env,YNX_CPP_PTY_ENTRY:require.resolve('node-pty')},stdio:['pipe','pipe','pipe']}),messages=frames(child.stdout);let errors='';child.stderr.on('data',value=>errors+=value);const exited=new Promise(resolve=>child.once('exit',resolve));
 try{
  const request=randomUUID(),script="process.stdout.write('READY\\n');process.stdin.once('data',()=>{process.stdout.write('DONE\\n');process.exit(0);});";
  const start={op:'start',request,command:process.execPath,cwd:process.cwd(),args:['-e',script],env:process.env,cols:80,rows:24};control(child.stdin,start);control(child.stdin,start);await waitFor(()=>messages.some(value=>value.op==='output'&&Buffer.from(value.data,'base64').toString().includes('READY')));control(child.stdin,{op:'input',data:'go\n'});await waitFor(()=>messages.some(value=>value.op==='exit'));assert.equal(messages.filter(value=>value.op==='started').length,1);assert.equal(messages.find(value=>value.op==='exit').code,0);assert.ok(messages.some(value=>value.op==='error'&&/already admitted/.test(value.message)));assert.equal(errors,'');
 }finally{child.stdin.end();await exited;}
});
