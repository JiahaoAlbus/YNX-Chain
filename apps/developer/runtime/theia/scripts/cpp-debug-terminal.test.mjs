import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, realpath, open } from 'node:fs/promises';
import { constants } from 'node:fs';
const require = createRequire(import.meta.url);
const { CppDebugTerminalContribution } = require('../../ynx-workbench/lib/cpp-debug-terminal');
const { createCppTerminalDevice, createCppTerminalControl, createCppTerminalTerminator } = require('../../ynx-workbench/lib/cpp-terminal-device');
const id = '12345678-1234-4234-8234-123456789012';
const projectId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
function event() { const listeners = new Set(); return { subscribe(fn) { listeners.add(fn); return { dispose() { listeners.delete(fn); } }; }, fire(v) { for (const fn of [...listeners]) fn(v); } }; }
function projectRpc(target){
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{ForwardingChannel}=require('@theia/core/lib/common/message-rpc/channel'),{Uint8ArrayWriteBuffer,Uint8ArrayReadBuffer}=require('@theia/core/lib/common/message-rpc/uint8-array-message-buffer');let left,right;
 const writer=other=>{const buffer=new Uint8ArrayWriteBuffer();buffer.onCommit(bytes=>other().onMessageEmitter.fire(()=>new Uint8ArrayReadBuffer(bytes)));return buffer;};
 left=new ForwardingChannel('backend',()=>{},()=>writer(()=>right));right=new ForwardingChannel('frontend',()=>{},()=>writer(()=>left));
 const backend=new RpcProxyFactory(target),frontend=new RpcProxyFactory();backend.listen(left);frontend.listen(right);return frontend.createProxy();
}
function setup(autoInitialize = true) {
  const created = event(), destroyed = event(), closed = event(), disposed = event(); let close = 0, opens = 0;
  const terminal = { terminalId: -1, dispose() { disposed.fire(); }, onTerminalDidClose: fn => closed.subscribe(fn), onDidDispose: fn => disposed.subscribe(fn), async start() { this.terminalId = 2; }, shellTerminalServer: { async close() { close++; closed.fire(); } } };
  class URI { constructor(value) { this.value = value; } withScheme() { return this; } toString() { return 'file://' + this.value; } }
  const terminals = { async newTerminal() { return terminal; }, async open() { opens++; } };
  const context = { async getContext() { return { mode: 'local', workspace: '/project', projectId }; }, async getCppTerminalDevice() { return { device: '/dev/ttys001' }; }, async armCppTerminalExit(_terminalId, request) { return { armed: true, request }; }, async verifyCppTerminal(_terminalId, request) { return { alive: true, request }; }, async observeCppTerminalExit() { throw Error('C/C++ terminal exit is unconfirmed'); }, async terminateCppTerminal(terminalId, request) { await terminal.shellTerminalServer.close(terminalId); return { exited: true, request }; } };
  const contribution = new CppDebugTerminalContribution(context, terminals, { debug:{terminateDebugSession:async()=>{}}, onDidCreateDebugSession: fn => created.subscribe(fn), onDidDestroyDebugSession: fn => destroyed.subscribe(fn) }, URI, () => {}); if(autoInitialize)contribution.initialize();
  return { contribution, terminals, terminal, context, created, destroyed, closed, disposed, counts: () => ({close, opens}) };
}
test('workbench startup installs original C++ session lifecycle exactly once',async()=>{
 const h=setup(false),terminated=[];h.contribution.sessions.debug={async terminateDebugSession(sessionId){terminated.push(sessionId);}};
 h.contribution.initialize();h.contribution.initialize();await h.contribution.prepare(id,'/project');
 const session={id:'original-startup-session',configuration:{type:'lldb-dap',__ynxCppRunId:id},options:{workspaceFolderUri:'file:///project'},async stop(_restart,callback){callback();}};
 h.created.fire(session);assert.equal(h.contribution.records.get(id).session,session);await h.contribution.release(id);
 assert.deepEqual(terminated,['original-startup-session']);assert.equal(h.counts().close,1);await h.contribution.onStop();
});
test('real terminal endpoint is scoped to the current owned non-pseudo process', async () => {
  const workspace = await realpath(await mkdtemp('/private/tmp/ynx-cpp-device-'));
  class TerminalProcess {} const terminal = new TerminalProcess();
  terminal.options = { command: '/usr/bin/tail', args: ['-f', '/dev/null'], options: { cwd: workspace, env: { YNX_CPP_DEBUG_TERMINAL: id } } }; terminal.pid = 45; terminal.terminal = { ptsName: '/dev/ttys001' };
  const api = createCppTerminalDevice({ get: n => n === 2 ? terminal : undefined }, TerminalProcess, { YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: workspace });
  assert.deepEqual(await api(2, id, workspace), { device: '/dev/ttys001' });
  await assert.rejects(api(2,id,'/other')); await assert.rejects(api(3,id,workspace)); await assert.rejects(api(2,'invalid',workspace));
  terminal.options.isPseudo = true; await assert.rejects(api(2,id,workspace)); terminal.options.isPseudo = false;
  terminal.options.options.env.YNX_CPP_DEBUG_TERMINAL = 'different'; await assert.rejects(api(2,id,workspace)); terminal.options.options.env.YNX_CPP_DEBUG_TERMINAL = id;
  terminal.terminal.ptsName = '/dev/ttys001; evil'; await assert.rejects(api(2,id,workspace));
});
test('C++ device lookup rejects a holder changed during workspace resolution',async()=>{
 const workspace=await realpath(await mkdtemp('/private/tmp/ynx-cpp-device-race-'));class TerminalProcess{}
 for(const mutate of [t=>{t.options.options.env.YNX_CPP_DEBUG_TERMINAL='different';},t=>{t.pid=46;},t=>{t.terminal.ptsName='/dev/ttys002';},t=>{t.terminal={ptsName:'/dev/ttys001'};}]){
  const terminal=new TerminalProcess();terminal.options={command:'/usr/bin/tail',args:['-f','/dev/null'],options:{cwd:workspace,env:{YNX_CPP_DEBUG_TERMINAL:id}}};terminal.pid=45;terminal.terminal={ptsName:'/dev/ttys001'};
  const api=createCppTerminalDevice({get:()=>terminal},TerminalProcess,{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace}),pending=api(2,id,workspace);mutate(terminal);await assert.rejects(pending,/terminal.*(changed|owned|ended)/i);
 }
});
test('C++ backend close waits for the original terminal exit and never sends a second kill',async()=>{
 const workspace=await realpath(await mkdtemp('/private/tmp/ynx-cpp-termination-'));class TerminalProcess{}const terminal=new TerminalProcess();let exit,kills=0,disposed=0;
 terminal.options={command:'/usr/bin/tail',args:['-f','/dev/null'],options:{cwd:workspace,env:{YNX_CPP_DEBUG_TERMINAL:id}}};terminal.pid=45;terminal.terminal={ptsName:'/dev/ttys001'};terminal.onExit=fn=>{exit=fn;return{dispose(){disposed++;}};};terminal.kill=()=>{kills++;};
 const terminate=createCppTerminalTerminator({get:()=>terminal},TerminalProcess,{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace}),first=terminate(2,id,workspace),second=terminate(2,id,workspace);let settled=false;first.then(()=>settled=true,()=>settled=true);
 for(let i=0;i<100&&!exit;i++)await new Promise(resolve=>setTimeout(resolve,2));assert.equal(kills,1);assert.equal(settled,false);await assert.rejects(terminate(3,id,workspace),/identity changed/);
 exit({code:0});assert.deepEqual(await first,{exited:true,request:id});assert.deepEqual(await second,{exited:true,request:id});assert.equal(kills,1);assert.equal(disposed,1);
});
test('a completed C++ exit receipt cannot acknowledge a replacement using the same terminal id',async()=>{
 const workspace=await realpath(await mkdtemp('/private/tmp/ynx-cpp-reused-id-'));class TerminalProcess{}let current,exit,kills=0;
 const make=()=>{const terminal=new TerminalProcess();terminal.options={command:'/usr/bin/tail',args:['-f','/dev/null'],options:{cwd:workspace,env:{YNX_CPP_DEBUG_TERMINAL:id}}};terminal.pid=45;terminal.terminal={ptsName:'/dev/ttys001'};terminal.onExit=fn=>{exit=fn;return{dispose(){}};};terminal.kill=()=>{kills++;};return terminal;};
 current=make();const terminate=createCppTerminalTerminator({get:()=>current},TerminalProcess,{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace}),first=terminate(2,id,workspace);
 for(let i=0;i<100&&!exit;i++)await new Promise(resolve=>setTimeout(resolve,2));exit({code:0});await first;current=make();await assert.rejects(terminate(2,id,workspace),/identity changed/i);assert.equal(kills,1);
});
test('a C++ exit event after the holder object changes is not accepted as original proof',async()=>{
 const workspace=await realpath(await mkdtemp('/private/tmp/ynx-cpp-exit-race-'));class TerminalProcess{}const terminal=new TerminalProcess();let exit,kills=0;
 terminal.options={command:'/usr/bin/tail',args:['-f','/dev/null'],options:{cwd:workspace,env:{YNX_CPP_DEBUG_TERMINAL:id}}};terminal.pid=45;terminal.terminal={ptsName:'/dev/ttys001'};terminal.onExit=fn=>{exit=fn;return{dispose(){}};};terminal.kill=()=>{kills++;};
 const terminate=createCppTerminalTerminator({get:()=>terminal},TerminalProcess,{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace}),pending=terminate(2,id,workspace);
 for(let i=0;i<100&&!exit;i++)await new Promise(resolve=>setTimeout(resolve,2));assert.equal(kills,1);terminal.terminal={ptsName:'/dev/ttys001'};exit({code:0});await assert.rejects(pending,/identity changed/i);assert.equal(kills,1);
});
test('a fresh backend cannot invent an earlier C++ exit observation',async()=>{
 const workspace=await realpath(await mkdtemp('/private/tmp/ynx-cpp-observer-restart-'));class TerminalProcess{}const terminal=new TerminalProcess();let exit,kills=0;
 terminal.options={command:'/usr/bin/tail',args:['-f','/dev/null'],options:{cwd:workspace,env:{YNX_CPP_DEBUG_TERMINAL:id}}};terminal.pid=45;terminal.terminal={ptsName:'/dev/ttys001'};terminal.onExit=fn=>{exit=fn;return{dispose(){}};};terminal.kill=()=>{kills++;};
 const manager={get:()=>terminal},env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace},original=createCppTerminalControl(manager,TerminalProcess,env),restarted=createCppTerminalControl(manager,TerminalProcess,env);
 assert.deepEqual(await original.arm(2,id,workspace),{armed:true,request:id});assert.deepEqual(await original.verify(2,id,workspace),{alive:true,request:id});await assert.rejects(restarted.observe(2,id,workspace),/observer is unavailable/i);assert.equal(kills,0);
 exit({code:0});assert.deepEqual(await original.observe(2,id,workspace),{exited:true,request:id});await assert.rejects(original.verify(2,id,workspace),/terminal has ended/i);
});
test('the actual Theia process manager resolves the genuine C++ holder PTY', {skip:process.platform!=='darwin',timeout:10000},async()=>{
 require('reflect-metadata');const {TerminalProcess,ProcessManager,MultiRingBuffer}=require('@theia/process/lib/node');
 const workspace=await realpath(await mkdtemp('/private/tmp/ynx-cpp-live-device-')),logger={debug(){},warn(){},error(){}},manager=new ProcessManager(logger),ring=new MultiRingBuffer({size:4096});
 const terminal=new TerminalProcess({command:'/usr/bin/tail',args:['-f','/dev/null'],options:{cwd:workspace,env:{...process.env,YNX_CPP_DEBUG_TERMINAL:id},cols:80,rows:24}},manager,ring,logger);
 const exited=new Promise(resolve=>terminal.terminal.onExit(resolve));let stopped=false;
 try{const api=createCppTerminalDevice(manager,TerminalProcess,{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace});const result=await api(terminal.id,id,workspace);
  assert.equal(result.device,terminal.terminal.ptsName);assert.match(result.device,/^\/dev\/ttys[0-9]+$/);assert.ok(terminal.pid>1);
  let output='';const received=new Promise(resolve=>terminal.outputStream.on('data',chunk=>{output+=chunk;if(output.includes('YNX_CPP_DEVICE_OUTPUT'))resolve();}));
  const slave=await open(result.device,'w');try{await slave.writeFile('YNX_CPP_DEVICE_OUTPUT\n');}finally{await slave.close();}let timer;
  try{await Promise.race([received,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Original PTY output was not received.')),3000);})]);}finally{clearTimeout(timer);}
  const input=await open(result.device,constants.O_RDONLY|constants.O_NONBLOCK);try{
   terminal.write('YNX_CPP_DEVICE_INPUT\n');let data='',end=Date.now()+3000;const bytes=Buffer.alloc(1024);
   while(!data.includes('YNX_CPP_DEVICE_INPUT')&&Date.now()<end){try{const result=await input.read(bytes,0,bytes.length,null);data+=bytes.subarray(0,result.bytesRead).toString();}catch(error){if(error.code!=='EAGAIN')throw error;}if(!data.includes('YNX_CPP_DEVICE_INPUT'))await new Promise(resolve=>setTimeout(resolve,10));}
   assert.match(data,/YNX_CPP_DEVICE_INPUT/);
  }finally{await input.close();}
  const h=setup();
  const {createLocalProjectApi}=require('../../ynx-workbench/lib/local-project-context'),backendApi=createLocalProjectApi(manager,TerminalProcess,{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROJECT_ID:projectId},'darwin');
  const proxy=projectRpc(backendApi);
  h.context.getContext=()=>proxy.getContext();h.context.getCppTerminalDevice=(...args)=>proxy.getCppTerminalDevice(...args);h.context.armCppTerminalExit=(...args)=>proxy.armCppTerminalExit(...args);h.context.verifyCppTerminal=(...args)=>proxy.verifyCppTerminal(...args);h.context.observeCppTerminalExit=(...args)=>proxy.observeCppTerminalExit(...args);h.context.terminateCppTerminal=(...args)=>proxy.terminateCppTerminal(...args);h.terminal.start=async function(){this.terminalId=terminal.id;};
  assert.equal((await h.contribution.prepare(id,workspace)).device,result.device);assert.equal(await h.contribution.verify(id),true);await h.contribution.release(id,true);await exited;stopped=true;await assert.rejects(h.contribution.verify(id),/identity changed or ended/i);
  assert.equal(h.counts().close,0);await assert.rejects(api(terminal.id,id,workspace),/terminal.*(owned|ended)/i);assert.deepEqual(await proxy.terminateCppTerminal(terminal.id,id,workspace),{exited:true,request:id});
 }finally{if(!stopped){terminal.kill();await exited;}terminal.outputStream.destroy();terminal.inputStream.destroy();}
});
test('an earlier user terminal close is completed only after the real original PTY exits', {skip:process.platform!=='darwin',timeout:10000},async()=>{
 require('reflect-metadata');const {TerminalProcess,ProcessManager,MultiRingBuffer}=require('@theia/process/lib/node'),{createLocalProjectApi}=require('../../ynx-workbench/lib/local-project-context');
 const workspace=await realpath(await mkdtemp('/private/tmp/ynx-cpp-user-close-')),logger={debug(){},warn(){},error(){}},manager=new ProcessManager(logger),ring=new MultiRingBuffer({size:4096});
 const terminal=new TerminalProcess({command:'/usr/bin/tail',args:['-f','/dev/null'],options:{cwd:workspace,env:{...process.env,YNX_CPP_DEBUG_TERMINAL:id},cols:80,rows:24}},manager,ring,logger),exited=new Promise(resolve=>terminal.terminal.onExit(resolve));let stopped=false,closes=0,kills=0;
 try{const api=createLocalProjectApi(manager,TerminalProcess,{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROJECT_ID:projectId},'darwin'),h=setup();
  const proxy=projectRpc({...api,terminateCppTerminal:(...args)=>{kills++;return api.terminateCppTerminal(...args);}});
  h.context.getContext=()=>proxy.getContext();h.context.getCppTerminalDevice=(...args)=>proxy.getCppTerminalDevice(...args);h.context.armCppTerminalExit=(...args)=>proxy.armCppTerminalExit(...args);h.context.verifyCppTerminal=(...args)=>proxy.verifyCppTerminal(...args);h.context.observeCppTerminalExit=(...args)=>proxy.observeCppTerminalExit(...args);h.context.terminateCppTerminal=(...args)=>proxy.terminateCppTerminal(...args);
  h.terminal.start=async function(){this.terminalId=terminal.id;};h.terminal.shellTerminalServer.close=async value=>{assert.equal(value,terminal.id);closes++;terminal.kill();};
  await h.contribution.prepare(id,workspace);await h.terminal.shellTerminalServer.close(terminal.id);h.closed.fire();await h.contribution.release(id,true);await exited;stopped=true;
  assert.equal(closes,1);assert.equal(kills,0);assert.equal(h.contribution.records.has(id),false);
 }finally{if(!stopped){terminal.kill();await exited;}terminal.outputStream.destroy();terminal.inputStream.destroy();}
});
test('pending terminal creation cancellation closes eventual PTY without opening or resurrecting request', async () => {
  const h=setup(); let resolve,entered;const started=new Promise(r=>entered=r);h.terminals.newTerminal = () => { entered(); return new Promise(r => resolve = r); };
  const preparing = h.contribution.prepare(id,'/project'); await started;
  await h.contribution.release(id); resolve(h.terminal); await assert.rejects(preparing,/ended/);
  // No start ran, so no backend process exists to close.
  assert.deepEqual(h.counts(),{close:0,opens:0}); assert.equal(h.contribution.records.size,0);
});
test('project switch during C++ terminal creation cannot start the old project holder',async()=>{
 const h=setup();let release,entered,workspace='/project',starts=0,disposed=0;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 h.context.getContext=async()=>({mode:'local',workspace,projectId});h.terminals.newTerminal=async()=>{entered();await gate;return h.terminal;};
 h.terminal.start=async()=>{starts++;};h.terminal.dispose=()=>{disposed++;};
 const pending=h.contribution.prepare(id,'/project');await started;workspace='/other';release();
 await assert.rejects(pending,/project changed/);assert.equal(starts,0);assert.equal(disposed,1);assert.equal(h.counts().opens,0);
});
test('project switch during C++ PTY startup or device lookup closes the original holder',async()=>{
 for(const phase of ['start','device']){
  const h=setup();let release,entered,workspace='/project';const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
  h.context.getContext=async()=>({mode:'local',workspace,projectId});
  h.terminal.start=async function(){this.terminalId=2;if(phase==='start'){entered();await gate;}};
  h.context.getCppTerminalDevice=async()=>{if(phase==='device'){entered();await gate;}return{device:'/dev/ttys001'};};
  const pending=h.contribution.prepare(id,'/project');await started;workspace='/other';release();
  await assert.rejects(pending,/project changed/);assert.deepEqual(h.counts(),{close:1,opens:0});
 }
});
test('same-path project replacement during C++ PTY startup rejects the old debug request',async()=>{
 const h=setup();let release,entered,currentProject=projectId;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 h.context.getContext=async()=>({mode:'local',workspace:'/project',projectId:currentProject});h.terminal.start=async function(){this.terminalId=2;entered();await gate;};
 const pending=h.contribution.prepare(id,'/project');await started;currentProject='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';release();
 await assert.rejects(pending,/project changed/);assert.deepEqual(h.counts(),{close:1,opens:0});
});
test('a C++ debug terminal cannot start without a verifiable project identity',async()=>{
 for(const missing of [undefined,'invalid']){const h=setup();let created=0;h.context.getContext=async()=>({mode:'local',workspace:'/project',projectId:missing});h.terminals.newTerminal=async()=>{created++;return h.terminal;};
  await assert.rejects(h.contribution.prepare(id,'/project'),/project.*identity/i);assert.equal(created,0);assert.equal(h.counts().opens,0);}
});
test('a stalled project lookup cannot hang or later resume C++ terminal preparation',async()=>{
 for(const stallAt of [1,3]){const h=setup();h.contribution.contextTimeoutMs=10;let reads=0,release,devices=0;
  h.context.getContext=()=>++reads===stallAt?new Promise(resolve=>release=resolve):Promise.resolve({mode:'local',workspace:'/project',projectId});
  h.context.getCppTerminalDevice=async()=>{devices++;return{device:'/dev/ttys001'};};const pending=h.contribution.prepare(id,'/project');
  const outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
  if(outcome==='hung'){release({mode:'local',workspace:'/project',projectId});await pending.catch(()=>{});}assert.notEqual(outcome,'hung');assert.match(outcome?.message||'',/context.*timed out/i);
  release({mode:'local',workspace:'/project',projectId});await new Promise(resolve=>setImmediate(resolve));assert.equal(devices,0);assert.equal(h.counts().opens,0);assert.equal(h.counts().close,stallAt===3?1:0);
 }
});
test('a stalled C++ device lookup closes the original holder and ignores its late result',async()=>{
 const h=setup();h.contribution.contextTimeoutMs=10;let release;h.context.getCppTerminalDevice=()=>new Promise(resolve=>release=resolve);
 const pending=h.contribution.prepare(id,'/project'),outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
 if(outcome==='hung'){release({device:'/dev/ttys001'});await pending.catch(()=>{});}assert.notEqual(outcome,'hung');assert.match(outcome?.message||'',/timed out/i);
 release({device:'/dev/ttys001'});await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(h.counts(),{close:1,opens:0});
});
test('C++ terminal preparation refuses a holder that exits while the panel opens',async()=>{
 const h=setup();let alive=true,checks=0;h.context.verifyCppTerminal=async (_terminalId,request)=>{checks++;if(!alive)throw Error('C/C++ terminal has ended');return{alive:true,request};};
 h.terminals.open=async()=>{alive=false;};await assert.rejects(h.contribution.prepare(id,'/project'),/terminal has ended/i);assert.equal(checks,1);assert.equal(h.counts().close,1);
});
test('a prepared C++ terminal is rechecked against its backend before debugger launch',async()=>{
 const h=setup();let alive=true;h.context.verifyCppTerminal=async (_terminalId,request)=>{if(!alive)throw Error('C/C++ terminal has ended');return{alive:true,request};};
 await h.contribution.prepare(id,'/project');assert.equal(await h.contribution.verify(id),true);alive=false;
 await assert.rejects(h.contribution.verify(id),/terminal has ended/i);await h.contribution.release(id,true);
});
test('a replacement while C++ prelaunch verification is pending cannot authorize the debugger',async()=>{
 const h=setup();await h.contribution.prepare(id,'/project');let release,entered;const started=new Promise(resolve=>entered=resolve);h.context.verifyCppTerminal=(_terminalId,request)=>{entered();return new Promise(resolve=>release=()=>resolve({alive:true,request}));};
 const pending=h.contribution.verify(id);await started;h.terminal.terminalId=99;release();await assert.rejects(pending,/identity changed/i);assert.equal(h.counts().opens,1);
 await assert.rejects(h.contribution.release(id,true),/identity.*changed/i);assert.equal(h.counts().close,0);
});
test('the original local context supplies the project identity to C++ terminal preparation',async()=>{
 const {localProjectContext}=require('../../ynx-workbench/lib/local-project-context'),h=setup();
 h.context.getContext=async()=>localProjectContext({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:'/project',YNX_LOCAL_PROJECT_ID:projectId},'darwin');
 const result=await h.contribution.prepare(id,'/project');assert.equal(result.device,'/dev/ttys001');assert.equal(h.contribution.records.get(id).projectId,projectId);await h.contribution.release(id,true);
});
test('a replaced C++ PTY during device lookup is neither used nor closed',async()=>{
 const h=setup();let release,entered,closes=0;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 h.terminal.shellTerminalServer.close=async()=>{closes++;};h.context.getCppTerminalDevice=async()=>{entered();await gate;return{device:'/dev/ttys001'};};
 const pending=h.contribution.prepare(id,'/project');await started;h.terminal.terminalId=99;release();
 await assert.rejects(pending,error=>error instanceof AggregateError&&/identity.*changed/i.test(error.cause.message));h.terminal.terminalId=2;await assert.rejects(h.contribution.release(id),/identity.*changed/i);assert.equal(closes,0);assert.equal(h.counts().opens,0);
});
test('cancellation during PTY start closes its eventual backend process exactly once', async () => {
  const h=setup(); let resolve,entered;const started=new Promise(r=>entered=r);h.terminal.start = () => new Promise(r => {resolve=()=>{ h.terminal.terminalId=2;r(); };entered();});
  const preparing = h.contribution.prepare(id,'/project'); await started;
  await h.contribution.release(id); resolve(); await assert.rejects(preparing,/ended/);
  assert.deepEqual(h.counts(),{close:1,opens:0}); assert.equal(h.contribution.records.size,0);
});
test('a lost C++ PTY start receipt retains the original holder and never closes a late result',async()=>{
 const h=setup();h.contribution.startTimeoutMs=10;let release;h.terminal.start=function(){this.terminalId=2;return new Promise(resolve=>release=resolve);};
 const pending=h.contribution.prepare(id,'/project'),outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
 if(outcome==='hung'){release();await pending.catch(()=>{});}assert.notEqual(outcome,'hung');assert.ok(outcome instanceof AggregateError);assert.match(outcome.cause.message,/start.*timed out/i);
 await assert.rejects(h.contribution.prepare(id,'/project'),/invalid/i);release();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(h.counts(),{close:0,opens:0});
 await assert.rejects(h.contribution.release(id),/start.*unconfirmed/i);assert.equal(h.contribution.records.size,1);
});
test('a lost C++ terminal creation receipt retains the late widget without starting or replacing it',async()=>{
 const h=setup();h.contribution.creationTimeoutMs=10;let release,created=0,starts=0,disposed=0;
 h.terminals.newTerminal=()=>{created++;return new Promise(resolve=>release=resolve);};h.terminal.start=async()=>{starts++;};h.terminal.dispose=()=>{disposed++;};
 const pending=h.contribution.prepare(id,'/project'),outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
 if(outcome==='hung'){release(h.terminal);await pending.catch(()=>{});}assert.notEqual(outcome,'hung');assert.ok(outcome instanceof AggregateError);assert.match(outcome.cause.message,/creation.*timed out/i);
 await assert.rejects(h.contribution.prepare(id,'/project'),/invalid/i);release(h.terminal);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.contribution.records.get(id).unconfirmedTerminal,h.terminal);assert.equal(created,1);assert.equal(starts,0);assert.equal(disposed,0);assert.deepEqual(h.counts(),{close:0,opens:0});
 await assert.rejects(h.contribution.release(id),/creation.*unconfirmed/i);
});
test('a lost C++ terminal open receipt closes the original holder and preserves the unknown request',async()=>{
 const h=setup();h.contribution.openTimeoutMs=10;let release,opens=0;h.terminals.open=()=>{opens++;return new Promise(resolve=>release=resolve);};
 const pending=h.contribution.prepare(id,'/project'),outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
 if(outcome==='hung'){release();await pending.catch(()=>{});}assert.notEqual(outcome,'hung');assert.ok(outcome instanceof AggregateError);assert.match(outcome.cause.message,/open.*timed out/i);
 await assert.rejects(h.contribution.prepare(id,'/project'),/invalid/i);release();await new Promise(resolve=>setImmediate(resolve));assert.equal(opens,1);assert.equal(h.counts().close,1);
 await assert.rejects(h.contribution.release(id),/open.*unconfirmed/i);assert.equal(h.contribution.records.size,1);
});
test('session destruction closes only its matching terminal and preserves the widget output', async () => {
  const h=setup(); await h.contribution.prepare(id,'/project'); let stops=0;
  const session = { id:'owned-fixture', configuration:{type:'lldb-dap',__ynxCppRunId:id}, options:{workspaceFolderUri:'file:///project'}, isStopping:true, async stop(){stops++;} };
  h.created.fire(session); h.destroyed.fire({...session}); await Promise.resolve(); assert.equal(h.counts().close,0);
  h.destroyed.fire(session); await h.contribution.release(id); assert.equal(h.counts().close,1); assert.equal(stops,0); assert.equal(h.contribution.records.size,0);
});
test('frontend C++ cleanup waits for the backend original-exit receipt',async()=>{
 const h=setup();let acknowledge,calls=0;h.context.terminateCppTerminal=(_terminalId,request)=>{calls++;return new Promise(resolve=>acknowledge=()=>resolve({exited:true,request}));};
 await h.contribution.prepare(id,'/project');const closing=h.contribution.release(id,true);let settled=false;closing.then(()=>settled=true,()=>settled=true);
 for(let i=0;i<100&&!acknowledge;i++)await new Promise(resolve=>setTimeout(resolve,2));assert.equal(calls,1);assert.equal(settled,false);assert.equal(h.contribution.records.has(id),true);
 acknowledge();await closing;assert.equal(h.contribution.records.has(id),false);
});
test('an invalid backend exit receipt retains C++ cleanup and is not replayed',async()=>{
 const h=setup();let calls=0;h.context.terminateCppTerminal=async()=>{calls++;return{exited:true,request:'replacement'};};await h.contribution.prepare(id,'/project');
 await assert.rejects(h.contribution.release(id,true),/exit receipt.*unconfirmed/i);await assert.rejects(h.contribution.release(id,true),/exit receipt.*unconfirmed/i);assert.equal(calls,1);assert.equal(h.contribution.records.has(id),true);
});
test('an earlier framework close acknowledgement is not treated as original process exit',async()=>{
 const {closeOwnedTerminal}=require('../../ynx-workbench/lib/task-terminal-attachment'),h=setup();let closes=0,backend=0;
 h.terminal.shellTerminalServer.close=async()=>{closes++;};h.context.terminateCppTerminal=async()=>{backend++;return{exited:true,request:id};};await h.contribution.prepare(id,'/project');
 await closeOwnedTerminal(h.terminal,h.terminal.shellTerminalServer,h.terminal.terminalId);await assert.rejects(h.contribution.release(id,true),/exit.*unconfirmed/i);
 await assert.rejects(h.contribution.release(id,true),/exit.*unconfirmed/i);assert.equal(closes,1);assert.equal(backend,0);assert.equal(h.contribution.records.has(id),true);
});
test('a second session cannot replace the original C++ debug owner',async()=>{
 const h=setup(),terminated=[];h.contribution.sessions.debug={async terminateDebugSession(id){terminated.push(id);}};
 await h.contribution.prepare(id,'/project');
 const session=name=>({id:name,configuration:{type:'lldb-dap',__ynxCppRunId:id},options:{workspaceFolderUri:'file:///project'},async stop(_restart,callback){callback();}});
 const original=session('original'),late=session('late');h.created.fire(original);h.created.fire(late);
 h.destroyed.fire(late);assert.equal(h.contribution.records.get(id).session,original);await h.contribution.release(id);
 assert.deepEqual(terminated,['original']);assert.equal(h.counts().close,1);
});
test('closing the owned terminal stops its associated debug session and permits retry', async () => {
  const h=setup(); await h.contribution.prepare(id,'/project'); let stops=0;
  const session = { id:'owned-fixture', configuration:{type:'lldb-dap',__ynxCppRunId:id}, options:{workspaceFolderUri:'file:///project'}, async stop(){stops++; this.isStopping=true;} };
  h.context.observeCppTerminalExit=async (_terminalId,request)=>({exited:true,request});h.created.fire(session);await h.terminal.shellTerminalServer.close(2);await h.contribution.release(id);
  assert.equal(stops,1); assert.equal(h.counts().close,1); await h.contribution.prepare(id,'/project'); await h.contribution.release(id); assert.equal(h.counts().close,2);
});
test('endpoint failure and invalid workspace never leave a running holder', async () => {
  const h=setup(); await assert.rejects(h.contribution.prepare(id,'/other')); assert.equal(h.counts().close,0);
  h.context.getCppTerminalDevice = async()=>{throw Error('denied');}; await assert.rejects(h.contribution.prepare(id,'/project'),/denied/); assert.equal(h.counts().close,1);
});
test('failed terminal preparation and uncertain cleanup retain both original causes',async()=>{
 const h=setup(),primary=Error('original endpoint failure'),cleanup=Error('original PTY close unknown');let closes=0;
 h.context.getCppTerminalDevice=async()=>{throw primary;};h.terminal.shellTerminalServer.close=async()=>{closes++;throw cleanup;};
 await assert.rejects(h.contribution.prepare(id,'/project'),error=>error instanceof AggregateError&&error.cause===primary&&error.errors[0]===primary&&error.errors[1]===cleanup);
 await assert.rejects(h.contribution.release(id),error=>error===cleanup);assert.equal(closes,1);assert.equal(h.contribution.records.has(id),true);
});

test('duplicate concurrent requests cannot create a second terminal while context is pending', async () => {
 const h=setup();let resolve,firstContext=true;h.context.getContext=()=>{if(firstContext){firstContext=false;return new Promise(r=>resolve=r);}return Promise.resolve({mode:'local',workspace:'/project',projectId});};const first=h.contribution.prepare(id,'/project');await assert.rejects(h.contribution.prepare(id,'/project'),/invalid/);resolve({mode:'local',workspace:'/project',projectId});await first;assert.equal(h.counts().opens,1);await h.contribution.release(id);
});

test('closing before session creation retains an ended owner and stops the late debugger', async () => {
 const h=setup();await h.contribution.prepare(id,'/project');await h.contribution.release(id);let stops=0;const session={id:'owned-fixture',configuration:{type:'lldb-dap',__ynxCppRunId:id},options:{workspaceFolderUri:'file:///project'},async stop(){stops++;this.isStopping=true;}};h.created.fire(session);await Promise.resolve();assert.equal(stops,1);h.destroyed.fire(session);await h.contribution.release(id,true);assert.equal(h.contribution.records.size,0);assert.equal(h.counts().close,1);
});

async function retainedStop() {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../node_modules/@theia/debug/lib/browser/debug-session.js', import.meta.url), 'utf8');
  const start=source.indexOf('    async stop(isRestart, callback) {'), end=source.indexOf('    /**',start);
  assert.ok(start>0 && end>start);
  return Function('return ({'+source.slice(start,end).trim()+'})')().stop;
}
function realStopSession(stop, extra={}) {
  return { configuration:{type:'lldb-dap',__ynxCppRunId:id},options:{workspaceFolderUri:'file:///project'},initialized:true, capabilities:{supportsTerminateDebuggee:true},stopTimeout:1000,canTerminate:()=>false,sendRequest:async()=>({}),handleDisconnectError:error=>{throw error;},stop,...extra };
}
test('retained Theia stop callback contract terminates exact backend and closes owned PTY', async () => {
  const h=setup();let terminated=[];h.contribution.sessions.debug={terminateDebugSession:async sessionId=>terminated.push(sessionId)};
  await h.contribution.prepare(id,'/project');const session=realStopSession(await retainedStop(),{id:'owned-real-stop'});h.created.fire(session);
  await h.contribution.release(id);assert.deepEqual(terminated,['owned-real-stop']);assert.equal(h.counts().close,1);
});
test('retained Theia late session stop callback reaches exact backend after prior terminal closure', async () => {
  const h=setup();let terminated=[],errors=[];h.contribution.sessions.debug={terminateDebugSession:async sessionId=>terminated.push(sessionId)};
  await h.contribution.prepare(id,'/project');await h.contribution.release(id);const session=realStopSession(await retainedStop(),{id:'owned-late-stop',logger:{error:error=>errors.push(error)}});h.created.fire(session);
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(terminated,['owned-late-stop']);assert.deepEqual(errors,[]);assert.equal(h.counts().close,1);
});
test('an unacknowledged backend termination is not dispatched again',async()=>{
 const h=setup(),failure=Error('original backend termination unknown');let calls=0;
 h.contribution.sessions.debug={async terminateDebugSession(){calls++;throw failure;}};
 await h.contribution.prepare(id,'/project');const session=realStopSession(await retainedStop(),{id:'owned-unknown'});h.created.fire(session);
 await assert.rejects(h.contribution.release(id),error=>error===failure);
 await assert.rejects(h.contribution.release(id),error=>error===failure);assert.equal(calls,1);assert.equal(h.contribution.records.has(id),true);
 h.destroyed.fire(session);await h.contribution.release(id,true);assert.equal(h.contribution.records.has(id),false);
});
test('a changed debug session identity is never used for backend termination',async()=>{
 const h=setup();let release,entered;const terminations=[],gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);h.contribution.sessions.debug={async terminateDebugSession(value){terminations.push(value);}};
 await h.contribution.prepare(id,'/project');const session={id:'original',configuration:{type:'lldb-dap',__ynxCppRunId:id},options:{workspaceFolderUri:'file:///project'},async stop(_restart,callback){entered();await gate;callback();}};h.created.fire(session);
 const pending=h.contribution.release(id);await started;session.id='replacement';release();await assert.rejects(pending,/session identity.*changed/i);assert.deepEqual(terminations,[]);assert.equal(h.counts().close,1);assert.equal(h.contribution.records.has(id),true);
});
test('a debug session id changed after binding cannot terminate or retire its original owner',async()=>{
 const h=setup(),terminated=[];h.contribution.sessions.debug={async terminateDebugSession(value){terminated.push(value);}};await h.contribution.prepare(id,'/project');
 const session={id:'original',configuration:{type:'lldb-dap',__ynxCppRunId:id},options:{workspaceFolderUri:'file:///project'},async stop(_restart,callback){callback();}};h.created.fire(session);session.id='replacement';
 await assert.rejects(h.contribution.release(id),/session identity.*changed/i);assert.deepEqual(terminated,[]);assert.equal(h.counts().close,1);
 h.destroyed.fire(session);await new Promise(resolve=>setImmediate(resolve));assert.equal(h.contribution.records.has(id),true);session.id='original';h.destroyed.fire(session);await new Promise(resolve=>setImmediate(resolve));await assert.rejects(h.contribution.release(id),/session identity.*changed/i);assert.equal(h.contribution.records.has(id),true);assert.deepEqual(terminated,[]);
});
test('changed C++ session launch identity cannot terminate the previously bound session',async()=>{
 for(const mutate of [s=>{s.configuration.__ynxCppRunId='different';},s=>{s.configuration.type='other';},s=>{s.options.workspaceFolderUri='file:///other';}]){
  const h=setup(),terminated=[];h.contribution.sessions.debug={async terminateDebugSession(value){terminated.push(value);}};await h.contribution.prepare(id,'/project');
  const session={id:'original',configuration:{type:'lldb-dap',__ynxCppRunId:id},options:{workspaceFolderUri:'file:///project'},async stop(_restart,callback){callback();}};h.created.fire(session);mutate(session);
  await assert.rejects(h.contribution.release(id),/session identity.*changed/i);assert.deepEqual(terminated,[]);assert.equal(h.contribution.records.has(id),true);
 }
});
test('a destruction notice with a replaced run id remains unknown even if restored later',async()=>{
 const h=setup();await h.contribution.prepare(id,'/project');const session={id:'original',configuration:{type:'lldb-dap',__ynxCppRunId:id},options:{workspaceFolderUri:'file:///project'},async stop(){assert.fail('unknown session was stopped');}};
 h.created.fire(session);session.configuration.__ynxCppRunId='other';h.destroyed.fire(session);session.configuration.__ynxCppRunId=id;h.destroyed.fire(session);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.contribution.records.has(id),true);await assert.rejects(h.contribution.release(id),/session identity.*changed/i);
});
test('a mismatched destruction notice cannot later retire the original session by restoring its id',async()=>{
 const h=setup();await h.contribution.prepare(id,'/project');const session={id:'original',configuration:{type:'lldb-dap',__ynxCppRunId:id},options:{workspaceFolderUri:'file:///project'},async stop(){assert.fail('unknown session was stopped');}};
 h.created.fire(session);session.id='replacement';h.destroyed.fire(session);session.id='original';h.destroyed.fire(session);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.contribution.records.has(id),true);await assert.rejects(h.contribution.release(id),/session identity.*changed/i);
});
test('a stalled C++ debug stop settles without late backend dispatch or retry',async()=>{
 const h=setup();h.contribution.cleanupTimeoutMs=10;let release,lateCallback,stops=0,terminations=0;h.contribution.sessions.debug={async terminateDebugSession(){terminations++;}};
 await h.contribution.prepare(id,'/project');const session={id:'stalled-stop',configuration:{type:'lldb-dap',__ynxCppRunId:id},options:{workspaceFolderUri:'file:///project'},stop(_restart,callback){stops++;lateCallback=callback;return new Promise(resolve=>release=resolve);}};h.created.fire(session);
 const pending=h.contribution.release(id),outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
 if(outcome==='hung'){release();await pending.catch(()=>{});}assert.notEqual(outcome,'hung');assert.match(outcome?.message||'',/stop.*timed out/i);assert.equal(h.counts().close,1);
 await assert.rejects(h.contribution.release(id),/stop.*timed out/i);lateCallback();release();await new Promise(resolve=>setImmediate(resolve));assert.equal(stops,1);assert.equal(terminations,0);assert.equal(h.contribution.records.has(id),true);
});
test('a stalled C++ terminal close is retained without a second close',async()=>{
 const h=setup();h.contribution.cleanupTimeoutMs=10;let release,closes=0;await h.contribution.prepare(id,'/project');h.terminal.shellTerminalServer.close=()=>{closes++;return new Promise(resolve=>release=resolve);};
 const pending=h.contribution.release(id),outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
 if(outcome==='hung'){release();await pending.catch(()=>{});}assert.notEqual(outcome,'hung');assert.match(outcome?.message||'',/close.*timed out/i);
 await assert.rejects(h.contribution.release(id),/close.*timed out/i);release();await new Promise(resolve=>setImmediate(resolve));assert.equal(closes,1);assert.equal(h.contribution.records.has(id),true);
});
test('an unacknowledged PTY close is not dispatched again',async()=>{
 const h=setup(),failure=Error('original PTY close unknown');let calls=0;await h.contribution.prepare(id,'/project');
 h.terminal.shellTerminalServer.close=async()=>{calls++;throw failure;};
 await assert.rejects(h.contribution.release(id),error=>error===failure);
 await assert.rejects(h.contribution.release(id),error=>error===failure);assert.equal(calls,1);assert.equal(h.contribution.records.has(id),true);
});
test('failed C++ terminal attachment and debug cleanup retain the same original close',async()=>{
 const {installOn}=require('../../ynx-workbench/lib/task-terminal-attachment'),h=setup();let closes=0;const failure=Error('original close unknown');
 class Widget{}Widget.prototype.start=async function(){this.terminalId=2;this.waitForConnection={promise:Promise.reject(Error('original channel failed'))};await this.shellTerminalServer.onAttachAttempted(2);};installOn(Widget.prototype);
 const terminal=new Widget();Object.assign(terminal,{options:{},terminalId:-1,onTerminalDidClose(){return{dispose(){}};},onDidDispose(){return{dispose(){}};},
  shellTerminalServer:{async close(){closes++;throw failure;},async onAttachAttempted(){}}});h.terminals.newTerminal=async()=>terminal;
 await assert.rejects(h.contribution.prepare(id,'/project'));assert.equal(closes,1);await assert.rejects(h.contribution.release(id,true));assert.equal(closes,1);
});
test('lost C++ terminal creation reply retains the original unknown start',async()=>{
 const {installOn}=require('../../ynx-workbench/lib/task-terminal-attachment'),h=setup(),failure=Error('original create reply lost');let creates=0,disposals=0;
 class Widget{}Widget.prototype.start=async function(){await this.shellTerminalServer.create();};installOn(Widget.prototype);
 const terminal=new Widget();Object.assign(terminal,{options:{},terminalId:-1,dispose(){disposals++;},onTerminalDidClose(){return{dispose(){}};},onDidDispose(){return{dispose(){}};},
  shellTerminalServer:{async create(){creates++;throw failure;}}});h.terminals.newTerminal=async()=>terminal;
 await assert.rejects(h.contribution.prepare(id,'/project'));
 assert.equal(creates,1);assert.equal(disposals,0);assert.equal(h.contribution.records.has(id),true);
 await assert.rejects(h.contribution.release(id,true));assert.equal(creates,1);assert.equal(disposals,0);
});
test('a falsy lost C++ terminal creation reply remains unknown',async()=>{
 const {installOn,beginOwnedTerminalStart}=require('../../ynx-workbench/lib/task-terminal-attachment'),h=setup();let creates=0,disposals=0;
 class Widget{}Widget.prototype.start=async function(){await this.shellTerminalServer.create();};installOn(Widget.prototype);
 const terminal=new Widget();Object.assign(terminal,{options:{},terminalId:-1,dispose(){disposals++;},onTerminalDidClose(){return{dispose(){}};},onDidDispose(){return{dispose(){}};},
  shellTerminalServer:{async create(){creates++;throw undefined;}}});h.terminals.newTerminal=async()=>terminal;
 const result=await h.contribution.prepare(id,'/project').then(()=>({ok:true}),error=>({error}));
 assert.equal(Object.hasOwn(result,'error'),true);assert.equal(creates,1);assert.equal(disposals,0);assert.equal(h.contribution.records.has(id),true);
 assert.throws(()=>beginOwnedTerminalStart(terminal),value=>value===undefined);
 const again=await h.contribution.release(id,true).then(()=>({ok:true}),error=>({error}));assert.equal(Object.hasOwn(again,'error'),true);assert.equal(disposals,0);
});
test('a reused C++ terminal cannot start another process while its original close is unknown',async()=>{
 const h=setup(),failure=Error('original close unknown');let starts=0,closes=0;h.terminal.start=async function(){starts++;this.terminalId=2;};
 h.terminal.shellTerminalServer.close=async()=>{closes++;throw failure;};await h.contribution.prepare(id,'/project');
 await assert.rejects(h.contribution.release(id),error=>error===failure);
 await assert.rejects(h.contribution.prepare('22345678-1234-4234-8234-123456789012','/project'),/unresolved|cleanup failed/i);
 assert.equal(starts,1);assert.equal(closes,1);
});
test('simultaneous original session and PTY cleanup failures retain both causes without redispatch',async()=>{
 const h=setup(),stopFailure=Error('original session stop unknown'),closeFailure=Error('original PTY close unknown');let stops=0,closes=0;
 await h.contribution.prepare(id,'/project');h.terminal.shellTerminalServer.close=async()=>{closes++;throw closeFailure;};
 const session={id:'owned-dual-failure',configuration:{type:'lldb-dap',__ynxCppRunId:id},options:{workspaceFolderUri:'file:///project'},async stop(){stops++;throw stopFailure;}};h.created.fire(session);
 for(let attempt=0;attempt<2;attempt++)await assert.rejects(h.contribution.release(id),error=>error instanceof AggregateError&&error.cause===stopFailure&&error.errors[0]===stopFailure&&error.errors[1]===closeFailure);
 assert.equal(stops,1);assert.equal(closes,1);assert.equal(h.contribution.records.has(id),true);
});
test('a falsy original session cleanup failure remains unresolved',async()=>{
 const h=setup();let stops=0;await h.contribution.prepare(id,'/project');
 const session={id:'owned-falsy-failure',configuration:{type:'lldb-dap',__ynxCppRunId:id},options:{workspaceFolderUri:'file:///project'},async stop(){stops++;throw undefined;}};h.created.fire(session);
 for(let attempt=0;attempt<2;attempt++){const result=await h.contribution.release(id).then(()=>({ok:true}),error=>({error}));assert.equal(Object.hasOwn(result,'error'),true);assert.equal(result.error,undefined);}
 assert.equal(stops,1);assert.equal(h.counts().close,1);assert.equal(h.contribution.records.has(id),true);
});
test('cleanup reporting preserves the original failure when logging or notification fails',async()=>{
 for(const mode of ['throw','reject']){
  const h=setup(),failure=Error('original cleanup unknown'),record={session:{logger:{error(){throw Error('logger unavailable');}}}};
  h.contribution.messages={error(){if(mode==='throw')throw Error('notification unavailable');return Promise.reject(Error('notification unavailable'));}};
  assert.doesNotThrow(()=>h.contribution.reportCleanup(record,failure));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(record.cleanupError,failure);
 }
});

test('a failed stop closes the holder and preserves the original result until session destruction', async () => {
 const h=setup();await h.contribution.prepare(id,'/project');let calls=0;const failure=Error('stop failed'),session={id:'owned-failed-stop',configuration:{type:'lldb-dap',__ynxCppRunId:id},options:{workspaceFolderUri:'file:///project'},async stop(){calls++;throw failure;}};h.created.fire(session);await assert.rejects(h.contribution.release(id),error=>error===failure);assert.equal(h.counts().close,1);assert.equal(h.contribution.records.has(id),true);await assert.rejects(h.contribution.release(id),error=>error===failure);assert.equal(calls,1);h.destroyed.fire(session);await h.contribution.release(id,true);assert.equal(h.contribution.records.has(id),false);assert.equal(h.counts().close,1);
});

test('disposal reports retained Theia backend termination rejection without redispatch', async () => {
 const h=setup(),reported=[],terminated=[];let fail=true;
 h.contribution.messages={error:message=>reported.push(message)};
 h.contribution.sessions.debug={terminateDebugSession:async sessionId=>{terminated.push(sessionId);if(fail)throw Error('owned backend termination rejected');}};
 await h.contribution.prepare(id,'/project');
 h.created.fire(realStopSession(await retainedStop(),{id:'owned-disposal-rejection'}));
 h.disposed.fire();await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(reported,['C/C++ debug cleanup failed: owned backend termination rejected']);
 assert.equal(h.counts().close,1);assert.equal(h.contribution.records.has(id),true);
 assert.equal(h.contribution.records.get(id).cleanupError.message,'owned backend termination rejected');
 fail=false;await assert.rejects(h.contribution.release(id),/owned backend termination rejected/);
 assert.deepEqual(terminated,['owned-disposal-rejection']);
 h.destroyed.fire(h.contribution.records.get(id).session);await h.contribution.release(id,true);
 assert.equal(h.counts().close,1);assert.equal(h.contribution.records.size,0);
});
