import test from 'node:test';import assert from 'node:assert/strict';
import adapter from '../../ynx-workbench/lib/macos-bash-input.js';
function fixture(limit){const data=[],timers=new Map();let id=0,exit;const terminal={write(b){data.push(Buffer.from(b))},kill(){return 42},onExit(fn){exit=fn}};adapter.paceBashInput(terminal,{limit,schedule(fn){timers.set(++id,fn);return id},cancel(i){timers.delete(i)}});return{terminal,data,timers,exit(){exit()},tick(){const[i,fn]=timers.entries().next().value;timers.delete(i);fn()},flush(){while(timers.size)this.tick()}}}
test('bounded byte chunks preserve UTF8 and later input FIFO across original write boundaries',()=>{const f=fixture();const input='a'.repeat(127)+'中文🙂'.repeat(800)+'\n';f.terminal.write(input);f.terminal.write('next\n');f.flush();assert.equal(Buffer.concat(f.data).toString('utf8'),input+'next\n');assert.ok(f.data.every(b=>b.length<=128));});
test('exit and kill cancel timers and queued bytes without replay',()=>{for(const action of ['exit','kill']){const f=fixture();f.terminal.write('x'.repeat(1000));if(action==='exit')f.exit();else assert.equal(f.terminal.kill(),42);assert.equal(f.timers.size,0);f.terminal.write('never');assert.equal(Buffer.concat(f.data).length,128);}});
test('capacity rejection is atomic and original pending bytes remain intact',()=>{const f=fixture(256);f.terminal.write('a'.repeat(256));assert.throws(()=>f.terminal.write('b'.repeat(129)),RangeError);f.flush();assert.equal(Buffer.concat(f.data).toString(),'a'.repeat(256));});
test('only actual system Bash on darwin is adapted; prototype installation is idempotent',()=>{for(const platform of ['linux','darwin'])for(const command of ['/bin/bash','/bin/zsh','/usr/local/bin/bash']){const terminal={write(){},kill(){},onExit(){}},proto={createPseudoTerminal(){return{terminal,inputStream:123}}},old=terminal.write;adapter.install(proto,platform);const wrapper=proto.createPseudoTerminal;adapter.install(proto,platform);assert.equal(proto.createPseudoTerminal,wrapper);assert.equal(proto.createPseudoTerminal(command).inputStream,123);assert.equal(terminal.write!==old,platform==='darwin'&&command==='/bin/bash');}});
test('Ctrl-C cancels a queued command before its newline and permits ordered subsequent retry',()=>{const f=fixture();f.terminal.write('x'.repeat(1000)+'\n');f.terminal.write('\x03');f.terminal.write('retry\n');f.flush();assert.equal(Buffer.concat(f.data).toString(),'x'.repeat(128)+'\x03retry\n');});
test('official TerminalProcess receives the actual selected Bash and forwards through the owned adapter',async()=>{
 const {createRequire}=await import('node:module');const require=createRequire(import.meta.url);require('reflect-metadata');
 const {TerminalProcess}=require('@theia/process/lib/node/terminal-process');const pty=require('node-pty');const original=pty.spawn,events=[],data=[];
 const terminal={write(b){data.push(Buffer.from(b))},kill(){},onExit(fn){events.push(fn)},onData(){}};
 pty.spawn=(command,args)=>{assert.equal(command,'/bin/bash');assert.deepEqual(args,['--noprofile','--norc']);return terminal;};
 try{adapter.install(TerminalProcess.prototype,'darwin');const receiver=Object.assign(Object.create(TerminalProcess.prototype),{emitOnStarted(){},emitOnClose(){},onTerminalExit(){}});const result=receiver.createPseudoTerminal('/bin/bash',{args:['--noprofile','--norc'],options:{}},{enq(){}});receiver.terminal=result.terminal;receiver.write('x'.repeat(300));await new Promise(ok=>setTimeout(ok,30));assert.equal(Buffer.concat(data).toString(),'x'.repeat(300));result.terminal.kill();result.inputStream.destroy();}finally{pty.spawn=original;}
});
test('asynchronous PTY error retires the queue and reports once rather than crashing its timer',()=>{let timer,reports=0,calls=0;const terminal={write(){if(++calls===2)throw Error('QA closed PTY')},kill(){},onExit(){}};adapter.paceBashInput(terminal,{schedule(fn){timer=fn;return 1},cancel(){timer=undefined},onError(){reports++}});terminal.write('x'.repeat(400));assert.doesNotThrow(()=>timer());assert.equal(reports,1);terminal.write('never');assert.equal(calls,2);});
test('real macOS Bash PTY preserves paced UTF-8 input and exits normally',{skip:process.platform!=='darwin',timeout:12000},async t=>{
 const {createRequire}=await import('node:module'),pty=createRequire(import.meta.url)('node-pty');
 const terminal=pty.spawn('/bin/bash',['--noprofile','--norc'],{name:'xterm',cols:120,rows:24,env:{PATH:'/usr/bin:/bin',TERM:'xterm',PS1:'',LC_ALL:'en_US.UTF-8'}});
 adapter.paceBashInput(terminal);let exited=false; t.after(()=>{if(!exited)terminal.kill();});
 const payload='a'.repeat(127)+'中文🙂'.repeat(35)+'-terminal-end';let received='',state='ready',matched=false;
 const completion=new Promise((resolve,reject)=>{
  terminal.onData(data=>{
   received+=data;
   if(state==='ready'&&/(?:^|\r?\n)__YNX_READY__\r?\n/.test(received)){
    state='output';received='';terminal.write("printf '%s\\n' '"+payload+"'; printf '__YNX_DONE__\\n'\n");
   } else if(state==='output'&&/(?:^|\r?\n)__YNX_DONE__\r?\n/.test(received)){
    matched=received.replace(/\r/g,'').split('\n').includes(payload);state='exit';terminal.write('exit\n');
   }
  });
  terminal.onExit(({exitCode,signal})=>{exited=true;if(state!=='exit'||exitCode!==0)reject(Error(`Unexpected PTY exit: ${exitCode}, ${signal}, ${state}`));else resolve();});
 });
 terminal.write("stty -echo; printf '__YNX_READY__\\n'\n");await completion;assert.equal(matched,true);
});
test('real macOS Bash PTY cancels queued input before the original command can execute',{skip:process.platform!=='darwin',timeout:12000},async t=>{
 const {createRequire}=await import('node:module'),pty=createRequire(import.meta.url)('node-pty');
 const terminal=pty.spawn('/bin/bash',['--noprofile','--norc'],{name:'xterm',cols:120,rows:24,env:{PATH:'/usr/bin:/bin',TERM:'xterm',PS1:'',LC_ALL:'en_US.UTF-8'}});
 adapter.paceBashInput(terminal);let exited=false;t.after(()=>{if(!exited)terminal.kill();});let received='',state='ready',cancelledCommandRan=false;
 const completion=new Promise((resolve,reject)=>{
  terminal.onData(data=>{
   received+=data;
   if(state==='ready'&&/(?:^|\r?\n)__YNX_READY__\r?\n/.test(received)){
    state='running';received='';terminal.write(' '.repeat(2000)+"printf '__YNX_CANCELED_COMMAND__\\n'\n");terminal.write('\x03');terminal.write("printf '__YNX_AFTER_CANCEL__\\n'\n");
   } else if(state==='running'&&/(?:^|\r?\n)__YNX_AFTER_CANCEL__\r?\n/.test(received)){
    cancelledCommandRan=/(?:^|\r?\n)__YNX_CANCELED_COMMAND__\r?\n/.test(received);state='exit';terminal.write('exit\n');
   }
  });
  terminal.onExit(({exitCode,signal})=>{exited=true;if(state!=='exit'||exitCode!==0)reject(Error(`Unexpected PTY exit: ${exitCode}, ${signal}, ${state}`));else resolve();});
 });
 terminal.write("stty -echo; printf '__YNX_READY__\\n'\n");await completion;assert.equal(cancelledCommandRan,false);
});
test('retained Theia terminal process sends paced input through a real macOS PTY',{skip:process.platform!=='darwin',timeout:12000},async t=>{
 const {createRequire}=await import('node:module'),require=createRequire(import.meta.url);require('reflect-metadata');
 const {TerminalProcess}=require('@theia/process/lib/node/terminal-process');adapter.install(TerminalProcess.prototype,'darwin');
 const receiver=Object.assign(Object.create(TerminalProcess.prototype),{emitOnStarted(){},emitOnClose(){},onTerminalExit(){}});
 const payload='a'.repeat(127)+'中文🙂'.repeat(35)+'-theia-end';let received='',state='ready',matched=false,exited=false;
 const result=receiver.createPseudoTerminal('/bin/bash',{args:['--noprofile','--norc'],options:{name:'xterm',cols:120,rows:24,env:{PATH:'/usr/bin:/bin',TERM:'xterm',PS1:'',LC_ALL:'en_US.UTF-8'}}},{enq(data){
  received+=data;
  if(state==='ready'&&/(?:^|\r?\n)__YNX_READY__\r?\n/.test(received)){
   state='output';received='';receiver.write("printf '%s\\n' '"+payload+"'; printf '__YNX_DONE__\\n'\n");
  }else if(state==='output'&&/(?:^|\r?\n)__YNX_DONE__\r?\n/.test(received)){
   matched=received.replace(/\r/g,'').split('\n').includes(payload);state='exit';receiver.write('exit\n');
  }
 }});receiver.terminal=result.terminal;t.after(()=>{result.inputStream.destroy();if(!exited)result.terminal.kill();});
 const completion=new Promise((resolve,reject)=>result.terminal.onExit(({exitCode,signal})=>{exited=true;if(state!=='exit'||exitCode!==0)reject(Error(`Unexpected PTY exit: ${exitCode}, ${signal}, ${state}`));else resolve();}));
 receiver.write("stty -echo; printf '__YNX_READY__\\n'\n");await completion;assert.equal(matched,true);
});
