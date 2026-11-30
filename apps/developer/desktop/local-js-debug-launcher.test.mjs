import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('real launcher retains valid terminal size through transient zero dimensions', {skip:process.platform !== 'darwin'}, async () => {
  const root = await mkdtemp('/private/tmp/yi-');
  const socketPath = join(root, 'supervisor.sock'), preload = join(root, 'tty.cjs');
  const messages = [], sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket));
    let buffer = '';
    socket.on('data', data => {
      buffer += data;
      for (let end; (end = buffer.indexOf('\n')) >= 0;) {
        const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1); messages.push(message);
        if (message.op === 'start') socket.write('{"kind":"ready"}\n');
        if (message.op === 'resize' && message.columns === 80) socket.end('{"kind":"exit","code":0}\n');
      }
    });
  });
  await writeFile(preload, `Object.defineProperties(process.stdout,{isTTY:{value:true,configurable:true},columns:{value:0,writable:true,configurable:true},rows:{value:0,writable:true,configurable:true}});process.on('message',()=>{for(const [columns,rows] of [[-1,24],[5000,24],[80,24]]){process.stdout.columns=columns;process.stdout.rows=rows;process.stdout.emit('resize')}process.disconnect()});`);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
  const child = spawn(process.execPath, ['--require', preload, fileURLToPath(new URL('./local-js-debug-launcher.mjs', import.meta.url))], {
    env: {...process.env, YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:socketPath,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},
    stdio:['pipe','pipe','pipe','ipc'],
  });
  try {
    await new Promise((resolve, reject) => { const deadline=Date.now()+3000;let timer = setInterval(() => { if (messages.some(message => message.op === 'start')) {clearInterval(timer);resolve();} else if(Date.now()>deadline){clearInterval(timer);reject(Error('Launcher admission timed out'));} }, 5); child.once('error', reject); child.once('exit', () => {clearInterval(timer);reject(Error('Launcher exited before admission'));}); });
    await new Promise(resolve => setTimeout(resolve, 50)); child.send('valid-size');
    const result = await new Promise((resolve, reject) => { const timer=setTimeout(()=>reject(Error('Launcher did not exit')),3000); child.once('error',reject);child.once('close',(code,signal)=>{clearTimeout(timer);resolve({code,signal});}); });
    assert.deepEqual(result,{code:0,signal:null});
    assert.deepEqual(messages.filter(message => message.op === 'resize'),[{op:'resize',columns:1000,rows:24},{op:'resize',columns:80,rows:24}]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve)); await rm(root,{recursive:true,force:true});
  }
});
test('launcher waits for terminal drain before consuming later output and exit',{skip:process.platform!=='darwin',timeout:8000},async()=>{
 const root=await mkdtemp('/private/tmp/yi-'),socketPath=join(root,'s.sock'),preload=join(root,'slow.cjs'),sockets=new Set(),events=[];
 await writeFile(preload,`const original=process.stdout.write.bind(process.stdout);let first=true;process.stdout.write=function(value,...args){if(first&&Buffer.isBuffer(value)){first=false;process.send({kind:'blocked',text:value.toString()});setTimeout(()=>{process.send({kind:'drain'});process.stdout.emit('drain');},150);return false;}if(Buffer.isBuffer(value))process.send({kind:'output',text:value.toString()});return original(value,...args)};`);
 const server=createServer(socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.once('data',()=>{socket.write(JSON.stringify({kind:'output',stream:'stdout',data:Buffer.from('one').toString('base64')})+'\n'+JSON.stringify({kind:'output',stream:'stdout',data:Buffer.from('two').toString('base64')})+'\n'+JSON.stringify({kind:'exit',code:0})+'\n');});});await new Promise((ok,bad)=>{server.once('error',bad);server.listen(socketPath,ok);});
 const child=spawn(process.execPath,['--require',preload,fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url))],{env:{...process.env,YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:socketPath,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},stdio:['pipe','pipe','pipe','ipc']});child.stdout.resume();child.stderr.resume();child.on('message',value=>events.push(value));
 try{const result=await new Promise((ok,bad)=>{child.once('error',bad);child.once('close',(code,signal)=>ok({code,signal}));});assert.deepEqual(result,{code:0,signal:null});assert.deepEqual(events.map(value=>value.kind),['blocked','drain','output']);assert.equal(events[2].text,'two');}
 finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');for(const socket of sockets)socket.destroy();await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
});
test('a malformed supervisor output frame cannot become a successful empty result',{skip:process.platform!=='darwin',timeout:8000},async()=>{
 const root=await mkdtemp('/private/tmp/yi-'),socketPath=join(root,'invalid-output.sock'),sockets=new Set(),messages=[];
 const server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));let pending='';socket.on('data',data=>{pending+=data;for(let end;(end=pending.indexOf('\n'))>=0;){const message=JSON.parse(pending.slice(0,end));pending=pending.slice(end+1);messages.push(message);if(message.op==='start'){socket.write('{"kind":"ready","inputMode":"internalConsole"}\n{"kind":"output","stream":"stdout","data":"YR=="}\n');setTimeout(()=>{if(!socket.destroyed)socket.end('{"kind":"exit","code":0}\n');},150);}if(message.op==='stop')socket.end('{"kind":"exit","code":0}\n');}});});await new Promise((ok,bad)=>{server.once('error',bad);server.listen(socketPath,ok);});
 const child=spawn(process.execPath,[fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url))],{env:{...process.env,YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:socketPath,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},stdio:['pipe','pipe','pipe']});let output='',error='';child.stdout.on('data',value=>output+=value);child.stderr.on('data',value=>error+=value);
 try{const result=await new Promise((ok,bad)=>{child.once('error',bad);child.once('close',(code,signal)=>ok({code,signal}));});assert.deepEqual(result,{code:1,signal:null});assert.equal(output,'');assert.match(error,/invalid.*response/i);assert.equal(messages.filter(x=>x.op==='stop').length,1);}
 finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');for(const socket of sockets)socket.destroy();await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
});
test('a supervisor error cannot be overwritten by a later zero exit',{skip:process.platform!=='darwin',timeout:8000},async()=>{
 const root=await mkdtemp('/private/tmp/yi-'),socketPath=join(root,'error-exit.sock'),sockets=new Set();
 const server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));let pending='';socket.on('data',data=>{pending+=data;for(let end;(end=pending.indexOf('\n'))>=0;){const message=JSON.parse(pending.slice(0,end));pending=pending.slice(end+1);if(message.op==='start')socket.write('{"kind":"ready","inputMode":"internalConsole"}\n{"kind":"error","message":"original input failed"}\n');if(message.op==='stop')socket.end('{"kind":"exit","code":0}\n');}});});await new Promise((ok,bad)=>{server.once('error',bad);server.listen(socketPath,ok);});
 const child=spawn(process.execPath,[fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url))],{env:{...process.env,YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:socketPath,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},stdio:['pipe','pipe','pipe']});let error='';child.stdout.resume();child.stderr.on('data',value=>error+=value);
 try{const result=await new Promise((ok,bad)=>{child.once('error',bad);child.once('close',(code,signal)=>ok({code,signal}));});assert.deepEqual(result,{code:1,signal:null});assert.match(error,/original input failed/);}
 finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');for(const socket of sockets)socket.destroy();await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
});
test('a stopping launcher sends one stop and never forwards input after a late ready',{skip:process.platform!=='darwin',timeout:8000},async()=>{
 const root=await mkdtemp('/private/tmp/yi-'),socketPath=join(root,'stop.sock'),sockets=new Set(),messages=[];let started,stopped;const start=new Promise(ok=>started=ok),stop=new Promise(ok=>stopped=ok);
 const server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));let pending='';socket.on('data',data=>{pending+=data;for(let end;(end=pending.indexOf('\n'))>=0;){const message=JSON.parse(pending.slice(0,end));pending=pending.slice(end+1);messages.push(message);if(message.op==='start'){socket.write('{"kind":"ready","inputMode":"internalConsole"}\n');started();}if(message.op==='stop'&&messages.filter(value=>value.op==='stop').length===1){socket.write('{"kind":"ready","inputMode":"internalConsole"}\n');stopped();setTimeout(()=>socket.end('{"kind":"exit","code":0}\n'),120);}}});});await new Promise((ok,bad)=>{server.once('error',bad);server.listen(socketPath,ok);});
 const child=spawn(process.execPath,[fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url))],{env:{...process.env,YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:socketPath,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},stdio:['pipe','pipe','pipe']});child.stdout.resume();child.stderr.resume();
 try{const done=new Promise((ok,bad)=>{child.once('error',bad);child.once('close',(code,signal)=>ok({code,signal}));});await start;child.kill('SIGINT');await stop;child.stdin.write('late input');await new Promise(ok=>setTimeout(ok,30));child.kill('SIGTERM');assert.deepEqual(await done,{code:0,signal:null});assert.equal(messages.filter(value=>value.op==='stop').length,1);assert.equal(messages.filter(value=>value.op==='input').length,0);}
 finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');for(const socket of sockets)socket.destroy();await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
});
test('stop remains deliverable while original input waits for a drain receipt',{skip:process.platform!=='darwin',timeout:8000},async()=>{
 const root=await mkdtemp('/private/tmp/yi-'),socketPath=join(root,'stop-input.sock'),sockets=new Set(),messages=[];let gotInput,gotStop;const inputSeen=new Promise(resolve=>gotInput=resolve),stopSeen=new Promise(resolve=>gotStop=resolve);
 const server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));let pending='';socket.on('data',data=>{pending+=data;for(let end;(end=pending.indexOf('\n'))>=0;){const message=JSON.parse(pending.slice(0,end));pending=pending.slice(end+1);messages.push(message);if(message.op==='start')socket.write('{"kind":"ready","inputMode":"internalConsole","inputReceipts":true}\n');if(message.op==='input')gotInput(message);if(message.op==='stop'){gotStop();socket.write('{"kind":"input-accepted","sequence":1}\n');socket.end('{"kind":"exit","code":0}\n');}}});});
 await new Promise((ok,bad)=>{server.once('error',bad);server.listen(socketPath,ok);});
 const child=spawn(process.execPath,[fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url))],{env:{...process.env,YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:socketPath,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},stdio:['pipe','pipe','pipe']});child.stdout.resume();child.stderr.resume();child.stdin.on('error',()=>{});
 try{const done=new Promise((ok,bad)=>{child.once('error',bad);child.once('close',(code,signal)=>ok({code,signal}));});child.stdin.write(Buffer.alloc(1024*1024,65));const input=await inputSeen;assert.equal(input.sequence,1);child.kill('SIGTERM');await stopSeen;assert.deepEqual(await done,{code:0,signal:null});assert.equal(messages.filter(value=>value.op==='stop').length,1);assert.equal(messages.filter(value=>value.op==='input').length,1);}
 finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');for(const socket of sockets)socket.destroy();await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
});
test('a signal-terminated JavaScript target retains its shell exit status',{skip:process.platform!=='darwin',timeout:8000},async()=>{
 const root=await mkdtemp('/private/tmp/yi-'),socketPath=join(root,'signal.sock'),sockets=new Set(),server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));socket.once('data',()=>socket.end('{"kind":"exit","code":null,"signal":"SIGTERM"}\n'));});await new Promise((ok,bad)=>{server.once('error',bad);server.listen(socketPath,ok);});
 const child=spawn(process.execPath,[fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url))],{env:{...process.env,YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:socketPath,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},stdio:['pipe','pipe','pipe']});child.stdout.resume();child.stderr.resume();
 try{const result=await new Promise((ok,bad)=>{child.once('error',bad);child.once('close',(code,signal)=>ok({code,signal}));});assert.deepEqual(result,{code:143,signal:null});}
 finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');for(const socket of sockets)socket.destroy();await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
});
test('an unknown target signal cannot be mistaken for exit code zero',{skip:process.platform!=='darwin',timeout:8000},async()=>{
 const root=await mkdtemp('/private/tmp/yi-'),socketPath=join(root,'signal.sock'),sockets=new Set(),server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));socket.once('data',()=>socket.end('{"kind":"exit","code":0,"signal":"UNKNOWN_SIGNAL"}\n'));});await new Promise((ok,bad)=>{server.once('error',bad);server.listen(socketPath,ok);});
 const child=spawn(process.execPath,[fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url))],{env:{...process.env,YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:socketPath,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},stdio:['pipe','pipe','pipe']});child.stdout.resume();child.stderr.resume();
 try{const result=await new Promise((ok,bad)=>{child.once('error',bad);child.once('close',(code,signal)=>ok({code,signal}));});assert.deepEqual(result,{code:1,signal:null});}
 finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');for(const socket of sockets)socket.destroy();await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
});
test('guardian reports a failed target spawn once after its original close',{skip:process.platform!=='darwin',timeout:8000},async()=>{
 const root=await mkdtemp('/private/tmp/yi-'),socketPath=join(root,'g.sock'),sockets=new Set(),results=[];let resolveFirst;const first=new Promise(ok=>resolveFirst=ok);
 const server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));let pending='';socket.on('data',data=>{pending+=data;for(let end;(end=pending.indexOf('\n'))>=0;){const frame=JSON.parse(pending.slice(0,end));pending=pending.slice(end+1);if(frame.op==='guard')socket.write(JSON.stringify({kind:'target',executable:join(root,'missing-executable'),args:[],cwd:root,env:{PATH:'/usr/bin:/bin'}})+'\n');if(frame.op==='target-exit'){results.push(frame);resolveFirst();}}});});await new Promise((ok,bad)=>{server.once('error',bad);server.listen(socketPath,ok);});
 const child=spawn(process.execPath,[fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url)),'--ynx-guardian'],{env:{...process.env,YNX_JS_DEBUG_SOCKET:socketPath,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},stdio:['ignore','pipe','pipe']});child.stdout.resume();child.stderr.resume();let exited=false;const done=new Promise(ok=>child.once('close',()=>{exited=true;ok();}));
 try{await Promise.race([first,new Promise((_,bad)=>setTimeout(()=>bad(Error('Original spawn failure was not observed')),2000))]);await new Promise(ok=>setTimeout(ok,100));assert.equal(results.length,1);assert.match(results[0].error,/ENOENT/);}
 finally{for(const socket of sockets)socket.destroy();if(!exited)child.kill('SIGKILL');await done;await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
});
test('current guardian result reaches the current launcher once for normal, signalled and failed targets',{skip:process.platform!=='darwin',timeout:15000},async()=>{
 const {jsTargetExitFrame}=await import('./local-js-debug-session.mjs');const root=await mkdtemp('/private/tmp/yi-'),socketPath=join(root,'bridge.sock'),sockets=new Set(),children=new Set();let active;
 const env={...process.env,YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:socketPath,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'};const launcherPath=fileURLToPath(new URL('./local-js-debug-launcher.mjs',import.meta.url));
 const server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));let pending='';socket.on('data',data=>{pending+=data;for(let end;(end=pending.indexOf('\n'))>=0;){const frame=JSON.parse(pending.slice(0,end));pending=pending.slice(end+1);if(frame.op==='start'){active.launcher=socket;socket.write('{"kind":"ready","inputMode":"internalConsole"}\n');const guardian=spawn(process.execPath,[launcherPath,'--ynx-guardian'],{env,stdio:['ignore','pipe','pipe']});guardian.stdout.resume();guardian.stderr.resume();children.add(guardian);guardian.once('close',()=>children.delete(guardian));active.guardian=guardian;}else if(frame.op==='guard')socket.write(JSON.stringify({kind:'target',executable:active.executable,args:active.args,cwd:root,env:{PATH:'/usr/bin:/bin'}})+'\n');else if(frame.op==='target-exit'){active.results.push(frame);active.launcher.end(JSON.stringify(jsTargetExitFrame(frame))+'\n');}}});});await new Promise((ok,bad)=>{server.once('error',bad);server.listen(socketPath,ok);});
 try{for(const [executable,args,expected] of [[process.execPath,['-e','process.exit(0)'],0],[process.execPath,['-e',"process.kill(process.pid,'SIGTERM')"],143],[join(root,'missing'),[],1]]){active={executable,args,results:[]};const launcher=spawn(process.execPath,[launcherPath],{env,stdio:['pipe','pipe','pipe']});children.add(launcher);launcher.stdout.resume();launcher.stderr.resume();const outcome=await new Promise((ok,bad)=>{launcher.once('error',bad);launcher.once('close',(code,signal)=>{children.delete(launcher);ok({code,signal});});});assert.deepEqual(outcome,{code:expected,signal:null});assert.equal(active.results.length,1);active.guardian.kill('SIGKILL');await new Promise(ok=>active.guardian.exitCode!==null||active.guardian.signalCode!==null?ok():active.guardian.once('close',ok));}}
 finally{for(const child of children)if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');for(const socket of sockets)socket.destroy();await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true});}
});
