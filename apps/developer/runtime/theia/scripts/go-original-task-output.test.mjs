import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const require=createRequire(import.meta.url);
require('reflect-metadata');
const {TaskServerImpl}=require('@theia/task/lib/node/task-server');
const {TaskManager}=require('@theia/task/lib/node/task-manager');
const {ProcessTaskRunner}=require('@theia/task/lib/node/process/process-task-runner');
const {ProcessTask}=require('@theia/task/lib/node/process/process-task');
const {ProblemMatcherRegistry}=require('@theia/task/lib/browser/task-problem-matcher-registry');
const pty=require('node-pty');
const metadata=require('../../../native/ynx-go/package.json');

test('task terminal hydration continues for the new project after the old project query fails',async()=>{
 const source=readFileSync(require.resolve('@theia/task/lib/browser/task-terminal-widget-manager'),'utf8'),start=source.indexOf('var TaskTerminalWidget;'),end=source.indexOf('exports.TaskTerminalWidgetManager = TaskTerminalWidgetManager;',start)+'exports.TaskTerminalWidgetManager = TaskTerminalWidgetManager;'.length;
 const context={exports:{},common_1:require('@theia/task/lib/common/task-protocol'),core_1:{nls:{localize:(_key,text)=>text}},uri_1:{default:class URI {}}};vm.runInNewContext(source.slice(start,end),context);
 const Manager=context.exports.TaskTerminalWidgetManager;require('../../ynx-workbench/lib/go-task-terminal-ownership').installOn(Manager.prototype);
 const manager=new Manager(),queries=[];let project='file:///project-a',changed,rejectOld;
 const idle={kind:'task',id:'idle',terminalId:17,busy:false,dedicated:false,taskConfig:{type:'user'}};
 manager.taskWatcher={onTaskCreated(){},onTaskExit(){}};manager.terminalService={all:[idle],onDidCreateTerminal(){},getByTerminalId(){}};manager.newTaskTerminal=async()=>({kind:'task'});
 manager.workspaceService={ready:Promise.resolve(),workspace:{resource:{toString:()=>project}},onWorkspaceChanged(fn){changed=fn;return{dispose(){}};}};
 manager.taskServer={getTasks(ctx){queries.push(ctx);return ctx==='file:///project-a'?new Promise((_,reject)=>{rejectOld=reject;}):Promise.resolve([]);}};manager.logger={error(){}};manager.init();
 while(!rejectOld)await new Promise(resolve=>setImmediate(resolve));project='file:///project-b';changed();rejectOld(Error('old project lookup failed'));
 for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(queries,['file:///project-a','file:///project-b']);
 const result=await manager.getWidgetToRunTask({},{taskConfig:{presentation:{panel:'shared'}}});assert.equal(result.widget,idle);assert.equal(result.isNew,false);
 manager.taskServer.getTasks=ctx=>{queries.push(ctx);return Promise.reject(Error('current project lookup failed'));};project='file:///project-c';changed();
 for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(queries,['file:///project-a','file:///project-b','file:///project-c']);
 const uncertain=await manager.getWidgetToRunTask({},{taskConfig:{presentation:{panel:'shared'}}});assert.notEqual(uncertain.widget,idle);assert.equal(uncertain.isNew,true);
});

test('original Theia process completion remains bound to its Go task after switching projects',{timeout:10000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-original-project-task-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl(),runner=new ProcessTaskRunner();
 runner.logger=logger;let terminalText='',terminalId=1;
 runner.taskTerminalProcessFactory=options=>{
  const terminal=pty.spawn(options.command,options.args,{...options.options,name:'xterm',cols:100,rows:24});
  const stream=new PassThrough(),listeners=new Set();terminal.onData(data=>{terminalText+=data;stream.write(data);});
  terminal.onExit(event=>{stream.end();for(const fn of [...listeners])fn({code:event.exitCode,signal:event.signal||undefined});});
  return{id:terminalId++,pid:terminal.pid,outputStream:stream,onStart:fn=>queueMicrotask(fn),onError(){},onClose:fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};},kill:()=>terminal.kill()};
 };
 runner.taskFactory=options=>new ProcessTask(manager,logger,options);server.logger=logger;server.taskManager=manager;server.runnerRegistry={getRunner:()=>runner};
 const source=readFileSync(require.resolve('@theia/task/lib/browser/task-service'),'utf8'),start=source.indexOf('let TaskService = class TaskService'),end=source.indexOf('    getTaskIdentifier(',start);
 const isolated={exports:{},async_mutex_1:require('async-mutex'),promise_util_1:require('@theia/core/lib/common/promise-util')};vm.runInNewContext(source.slice(start,end)+'}; exports.TaskService = TaskService;',isolated);
 const {TaskService}=isolated.exports;require('../../ynx-workbench/lib/go-foreign-task-result').installOn(TaskService.prototype);
 const {TaskWatcher}=require('@theia/task/lib/common/task-watcher'),watcher=new TaskWatcher(),service=new TaskService();service.taskWatcher=watcher;service.getRunningTasks=async()=>[];
 let workspace='file:///project-a';service.isEventForThisClient=ctx=>ctx===workspace;service.messageService={error(){assert.fail('old project leaked an error');},info(){assert.fail('old project leaked a notification');}};service.logger=logger;
 service.init();await new Promise(resolve=>setImmediate(resolve));
 const managerSource=readFileSync(require.resolve('@theia/task/lib/browser/task-terminal-widget-manager'),'utf8'),managerStart=managerSource.indexOf('var TaskTerminalWidget;'),managerEnd=managerSource.indexOf('exports.TaskTerminalWidgetManager = TaskTerminalWidgetManager;',managerStart)+'exports.TaskTerminalWidgetManager = TaskTerminalWidgetManager;'.length;
 const managerContext={exports:{},common_1:require('@theia/task/lib/common/task-protocol'),core_1:{nls:{localize:(_key,text)=>text}},uri_1:{default:class URI {}}};vm.runInNewContext(managerSource.slice(managerStart,managerEnd),managerContext);
 const {TaskTerminalWidgetManager}=managerContext.exports;require('../../ynx-workbench/lib/go-task-terminal-ownership').installOn(TaskTerminalWidgetManager.prototype);
 const terminalManager=new TaskTerminalWidgetManager(),created=[],openedWidgets=[],terminalService={all:[],onDidCreateTerminal(fn){created.push(fn);},getByTerminalId(id){return this.all.find(widget=>widget.terminalId===id);},open(widget){openedWidgets.push(widget);}};
 terminalManager.taskWatcher=watcher;terminalManager.terminalService=terminalService;terminalManager.workspaceService={workspace:{resource:{toString:()=>workspace}},onWorkspaceChanged(){return{dispose(){}};}};terminalManager.taskServer=server;const fresh={kind:'task'};terminalManager.newTaskTerminal=async()=>fresh;terminalManager.init();server.clients=[watcher.getTaskClient()];
 const config={type:'ynx-go',_source:'YNX Go',_scope:'file:///project-a',stage:'build',target:'.',runId:'11111111-2222-4333-8444-555555555555',__ynxGoExecution:'22222222-3333-4444-8555-666666666666',executionType:'process',label:'Original task',command:process.execPath,args:['-e','setTimeout(()=>{console.log("original-project-output");process.exit(7)},800)'],options:{cwd:root,env:process.env}};
 try{
  const task=await server.run(config,workspace,{}),original=service.runningTasks.get(task.taskId);assert.ok(original);workspace='file:///project-b';
  let opened;const widget={kind:'task',terminalId:task.terminalId,busy:false,dedicated:false,buffer:{get length(){return terminalText.split(/\r?\n/).length;},getLines(){return terminalText.split(/\r?\n/);}},onDidOpen(fn){opened=fn;return{dispose(){}};},onDidOpenFailure(){return{dispose(){}};},onDidDispose(){},scrollToBottom(){},writeLine(){},close(){}};terminalService.all=[widget];for(const fn of created)fn(widget);await opened();assert.equal(widget.busy,true);
  workspace='file:///project-a';const restoredWatcher=new TaskWatcher(),restoredManager=new TaskTerminalWidgetManager(),restoredCreated=[];let hydrated,restoreChanged;
  const snapshot=new Promise(resolve=>{hydrated=resolve;}),restoredTerminals={all:[widget],onDidCreateTerminal(fn){restoredCreated.push(fn);},getByTerminalId(id){return this.all.find(value=>value.terminalId===id);}};
  restoredManager.taskWatcher=restoredWatcher;restoredManager.terminalService=restoredTerminals;restoredManager.workspaceService={ready:Promise.resolve(),workspace:{resource:{toString:()=>workspace}},onWorkspaceChanged(fn){restoreChanged=fn;return{dispose(){}};}};
  restoredManager.taskServer={async getTasks(ctx){const values=await server.getTasks(ctx);if(ctx==='file:///project-a'){assert.ok(values.some(value=>value.taskId===task.taskId));hydrated();}return values;}};restoredManager.newTaskTerminal=async()=>fresh;restoredManager.init();server.clients.push(restoredWatcher.getTaskClient());
  const restoredService=new TaskService();restoredService.taskWatcher=restoredWatcher;restoredService.getContext=()=>workspace;restoredService.isEventForThisClient=ctx=>ctx===workspace;restoredService.getRunningTasks=()=>server.getTasks(workspace);restoredService.messageService=service.messageService;restoredService.logger=logger;restoredService.init();
  const delayedWatcher=new TaskWatcher(),delayedService=new TaskService();let releaseDelayed,snapshotCaptured;const captured=new Promise(resolve=>{snapshotCaptured=resolve;});
  delayedService.taskWatcher=delayedWatcher;delayedService.getContext=()=>workspace;delayedService.isEventForThisClient=ctx=>ctx===workspace;delayedService.getRunningTasks=()=>server.getTasks(workspace).then(values=>new Promise(resolve=>{releaseDelayed=()=>resolve(values);snapshotCaptured();}));delayedService.messageService=service.messageService;delayedService.logger=logger;delayedService.init();server.clients.push(delayedWatcher.getTaskClient());
  const faultWatcher=new TaskWatcher(),faultManager=new TaskTerminalWidgetManager(),faultListeners=new Set(),faultQueries=[];let failOnce=true;
  faultManager.taskWatcher=faultWatcher;faultManager.terminalService=restoredTerminals;faultManager.workspaceService={ready:Promise.resolve(),workspace:{resource:{toString:()=>workspace}},onWorkspaceChanged(fn){faultListeners.add(fn);return{dispose(){faultListeners.delete(fn);}};}};
  faultManager.taskServer={getTasks(ctx){faultQueries.push(ctx);if(ctx==='file:///project-a' && failOnce){failOnce=false;return Promise.reject(Error('injected first read failure'));}return server.getTasks(ctx);}};faultManager.newTaskTerminal=async()=>fresh;faultManager.init();server.clients.push(faultWatcher.getTaskClient());
  await Promise.all([snapshot,captured]);await new Promise(resolve=>setImmediate(resolve));const restoredWaiter=restoredService.runningTasks.get(task.taskId);assert.ok(restoredWaiter);workspace='file:///project-b';restoreChanged();for(const fn of [...faultListeners])fn();await new Promise(resolve=>setImmediate(resolve));
  const channels=[],outputs={getChannels:()=>channels,getChannel(name){const channel={name,text:'',append(value){this.text+=value;},show(){}};channels.push(channel);return channel;}},warnings=[];
  assert.equal(await require('../../ynx-workbench/lib/go-task-terminal-ownership').openPrevious(faultManager,{show:async()=>assert.fail('original query was not yet retried')},{warn:value=>warnings.push(value)},outputs),false);await new Promise(resolve=>setImmediate(resolve));assert.match(warnings[0],/unconfirmed/i);assert.deepEqual(faultQueries,['file:///project-a','file:///project-b','file:///project-a','file:///project-b']);
  assert.equal(await original.exitCode.promise,7);assert.equal(await restoredWaiter.exitCode.promise,7);releaseDelayed();await new Promise(resolve=>setImmediate(resolve));const delayedWaiter=delayedService.runningTasks.get(task.taskId);assert.ok(delayedWaiter);assert.equal(await delayedWaiter.exitCode.promise,7);assert.match(terminalText,/original-project-output/);assert.equal(service.runningTasks.get(task.taskId),original);assert.equal(widget.busy,false);
  const next=await terminalManager.getWidgetToRunTask({}, {taskConfig:{presentation:{panel:'shared'}}});assert.equal(next.widget,fresh);
  assert.equal(await require('../../ynx-workbench/lib/go-task-terminal-ownership').openPrevious(terminalManager,{show:async items=>items[0]},{},outputs),true);assert.deepEqual(openedWidgets,[]);assert.match(channels[0].text,/original-project-output/);
  assert.equal(await require('../../ynx-workbench/lib/go-task-terminal-ownership').openPrevious(restoredManager,{show:async items=>items[0]},{},outputs),true);assert.match(channels[1].text,/original-project-output/);
  assert.equal(await require('../../ynx-workbench/lib/go-task-terminal-ownership').openPrevious(faultManager,{show:async items=>items[0]},{},outputs),true);assert.match(channels[2].text,/original-project-output/);
  await import('./python-terminal-test-fixture.mjs');const {Terminal}=require('xterm'),term=new Terminal({cols:5,rows:2,allowProposedApi:true}),limited=new Terminal({cols:5,rows:2,scrollback:0,allowProposedApi:true}),previous=widget.buffer;
  const bufferFor=term=>({term,get length(){return term.buffer.active.length;},getLines(start,count,trim){const b=term.buffer.active;return Array.from({length:count},(_,i)=>b.getLine(start+i).translateToString(trim));}});
  try{await new Promise(resolve=>term.write('abc  def\r\nabcd中X',resolve));widget.buffer=bufferFor(term);
   assert.equal(await require('../../ynx-workbench/lib/go-task-terminal-ownership').openPrevious(terminalManager,{show:async items=>items[0]},{},outputs),true);
   assert.match(channels[3].text,/abc  def\nabcd中X/);
   await new Promise(resolve=>limited.write('abcdefghijk',resolve));widget.buffer=bufferFor(limited);
   assert.equal(await require('../../ynx-workbench/lib/go-task-terminal-ownership').openPrevious(terminalManager,{show:async items=>items[0]},{},outputs),true);
   assert.match(channels[4].text,/Earlier terminal lines are not shown\.\nfghijk/);
  }finally{widget.buffer=previous;term.dispose();limited.dispose();}
 }finally{server.dispose();}
});

for(const json of [false,true])test(`original Theia Go task ${json?'exposes JSON to terminal':'keeps terminal logs without a failed-test marker'}`,{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:30000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-go-task-output-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await writeFile(join(root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestPass(t *testing.T){t.Log("ordinary log")}\nfunc TestSkip(t *testing.T){t.Skip("skip log")}\nfunc TestBad(t *testing.T){t.Error("bad result")}\n`);
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl(),runner=new ProcessTaskRunner();
 runner.logger=logger;let terminalText='',id=1;const output=[];
 runner.taskTerminalProcessFactory=options=>{
  const terminal=pty.spawn(options.command,options.args,{...options.options,name:'xterm',cols:100,rows:24});
  const stream=new PassThrough(),listeners=new Set();terminal.onData(data=>{terminalText+=data;stream.write(data);});
  terminal.onExit(event=>{stream.end();for(const fn of [...listeners])fn({code:event.exitCode,signal:event.signal||undefined});});
  return {id:id++,pid:terminal.pid,outputStream:stream,onStart:fn=>queueMicrotask(fn),onError(){},onClose:fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};},kill:()=>terminal.kill()};
 };
 runner.taskFactory=options=>{const task=new ProcessTask(manager,logger,options);task.onOutput(event=>output.push(event));return task;};
 server.logger=logger;server.taskManager=manager;server.runnerRegistry={getRunner:()=>runner};
 let finish;const finished=new Promise(resolve=>{finish=resolve;}),markers=[];
 server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit:finish,onDidProcessTaskOutput:event=>markers.push(...event.problems)}];
 const registry=new ProblemMatcherRegistry(),contribution=metadata.contributes.problemMatchers.find(item=>item.name==='ynx-go-compile');
 const matcher=await registry.getProblemMatcherFromContribution(contribution);
 const task=await server.run({type:'ynx-go',executionType:'process',stage:'test',target:'.',label:'Go test',command:join(process.env.YNX_TEST_REAL_GO_ROOT,'bin/go'),args:['test','-count=1',json?'-json':'-v','.'],options:{cwd:root,env:{...process.env,GO111MODULE:'off',GOTOOLCHAIN:'local',GOPROXY:'off',GOSUMDB:'off',GOMAXPROCS:'2'}}},'go-fixture',{customization:{problemMatcher:[matcher]}});
 const exit=await finished;assert.equal(exit.taskId,task.taskId);assert.equal(exit.code,1);
 assert.match(terminalText,/ordinary log/);assert.match(terminalText,/skip log/);assert.match(terminalText,/bad result/);
 assert.ok(output.some(event=>event.taskId===task.taskId&&/sample_test.go:5: bad result/.test(event.line)));
 if(json)assert.ok(output.some(event=>event.taskId===task.taskId&&JSON.parse(event.line).Action==='fail'));
 assert.equal(markers.length,0);server.dispose();
});
