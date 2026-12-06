import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, Module } from 'node:module';
import { readFileSync } from 'node:fs';
import { mkdtemp,realpath,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import vm from 'node:vm';
import { transformCustomTaskFetch } from './cpp-custom-task-fetch-build.mjs';

const require = createRequire(import.meta.url);
require('reflect-metadata');
const { createTaskRestoration, COMMAND } = require('../../ynx-workbench/lib/task-restoration');
const taskExtPath=require.resolve('@theia/plugin-ext/lib/plugin/tasks/tasks'),taskExtModule=new Module(taskExtPath);
taskExtModule.filename=taskExtPath;taskExtModule.paths=Module._nodeModulePaths(dirname(taskExtPath));taskExtModule._compile(transformCustomTaskFetch(readFileSync(taskExtPath,'utf8')),taskExtPath);
const { TasksExtImpl } = taskExtModule.exports;
const { RPCProtocolImpl } = require('@theia/plugin-ext/lib/common/rpc-protocol');
const apiRpc = require('@theia/plugin-ext/lib/common/plugin-api-rpc');
const { BasicChannel } = require('@theia/core/lib/common/message-rpc/channel');
const { Uint8ArrayReadBuffer, Uint8ArrayWriteBuffer } = require('@theia/core/lib/common/message-rpc/uint8-array-message-buffer');
const { TaskWatcher } = require('@theia/task/lib/common/task-watcher');
const mainSource = readFileSync(require.resolve('@theia/plugin-ext/lib/main/browser/tasks-main'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
testForeignTaskCompletion();
function testForeignTaskCompletion() {
  nodeTest('the original task exit remains attributable after a workspace switch', {timeout:4000}, async () => {
    const source = readFileSync(require.resolve('@theia/task/lib/browser/task-service'), 'utf8');
    const start = source.indexOf('let TaskService = class TaskService'), end = source.indexOf('    getTaskIdentifier(', start);
    const isolated = { exports:{}, async_mutex_1:require('async-mutex'), promise_util_1:require('@theia/core/lib/common/promise-util') };
    vm.runInNewContext(source.slice(start, end) + '}; exports.TaskService = TaskService;', isolated);
    const { TaskService } = isolated.exports;
    require('../../ynx-workbench/lib/go-foreign-task-result').installOn(TaskService.prototype);
    const service = new TaskService(), watcher = new TaskWatcher(), client = watcher.getTaskClient();
    service.taskWatcher = watcher; service.getRunningTasks = async () => [];
    service.workspaceService = { workspace: { resource: { toString: () => 'file:///original' } } };
    service.isEventForThisClient = ctx => ctx === service.workspaceService.workspace.resource.toString();
    service.messageService = { error() { assert.fail('Old project must not display errors in the new project'); }, info() { assert.fail('Old project must not display messages in the new project'); } };
    service.logger = { error() {} }; service.init(); await tick();
    const config = { type:'ynx-go', _source:'YNX Go', _scope:'file:///original', stage:'build', target:'.', runId:'11111111-2222-4333-8444-555555555555', __ynxGoExecution:'22222222-3333-4444-8555-666666666666' };
    client.onTaskCreated({ taskId:71, ctx:'file:///original', config });
    const original = service.runningTasks.get(71); assert.ok(original);
    service.workspaceService.workspace.resource = { toString: () => 'file:///new' };
    client.onTaskExit({ taskId:71, ctx:'file:///original', config:{...config,__ynxGoExecution:'33333333-4444-4555-8666-777777777777'}, code:0 });
    assert.equal(await Promise.race([original.exitCode.promise, tick().then(() => 'unresolved')]), 'unresolved');
    client.onTaskExit({ taskId:71, ctx:'file:///original', config, code:7 });
    assert.equal(await Promise.race([original.exitCode.promise, tick().then(() => 'unresolved')]), 7);
    const nextConfig = {...config, _scope:'file:///new', __ynxGoExecution:'44444444-5555-4666-8777-888888888888'};
    client.onTaskCreated({ taskId:71, ctx:'file:///new', config:nextConfig }); const next = service.runningTasks.get(71); assert.notEqual(next, original);
    client.onTaskExit({ taskId:71, ctx:'file:///original', config, code:0 });
    assert.equal(await Promise.race([next.exitCode.promise, tick().then(() => 'unresolved')]), 'unresolved');
  });
}
nodeTest('a task restored from the original snapshot keeps its exit after the workspace changes', {timeout:4000}, async () => {
  const source=readFileSync(require.resolve('@theia/task/lib/browser/task-service'),'utf8');
  const start=source.indexOf('let TaskService = class TaskService'),end=source.indexOf('    getTaskIdentifier(',start);
  const isolated={exports:{},async_mutex_1:require('async-mutex'),promise_util_1:require('@theia/core/lib/common/promise-util')};vm.runInNewContext(source.slice(start,end)+'}; exports.TaskService = TaskService;',isolated);
  const {TaskService}=isolated.exports;require('../../ynx-workbench/lib/go-foreign-task-result').installOn(TaskService.prototype);
  const watcher=new TaskWatcher(),client=watcher.getTaskClient(),service=new TaskService();let current='file:///original',queries=0;
  const config={type:'ynx-go',_source:'YNX Go',_scope:'file:///original',stage:'build',target:'.',runId:'11111111-2222-4333-8444-555555555555',__ynxGoExecution:'22222222-3333-4444-8555-666666666666'};
  service.taskWatcher=watcher;service.getContext=()=>current;service.isEventForThisClient=ctx=>ctx===current;service.getRunningTasks=()=>{queries++;return Promise.resolve([{taskId:71,terminalId:12,ctx:'file:///original',config}]);};service.messageService={error(){assert.fail('old project notification');},info(){assert.fail('old project notification');}};service.logger={error(){}};
  const getOriginal=service.getRunningTasks;service.init();assert.equal(service.getRunningTasks,getOriginal);await tick();const original=service.runningTasks.get(71);assert.ok(original);assert.equal(queries,1);current='file:///new';
  client.onTaskExit({taskId:71,terminalId:12,ctx:'file:///original',config});assert.equal(await Promise.race([original.exitCode.promise,tick().then(()=>'unresolved')]),'unresolved');
  client.onTaskExit({taskId:71,terminalId:12,ctx:'file:///original',config,code:7});assert.equal(await Promise.race([original.exitCode.promise,tick().then(()=>'unresolved')]),7);
  let release;current='file:///original';const nextWatcher=new TaskWatcher(),nextClient=nextWatcher.getTaskClient(),nextService=new TaskService();
  nextService.taskWatcher=nextWatcher;nextService.getContext=()=>current;nextService.isEventForThisClient=ctx=>ctx===current;nextService.getRunningTasks=()=>new Promise(resolve=>{release=resolve;});nextService.messageService=service.messageService;nextService.logger=service.logger;nextService.init();
  current='file:///new';const nextConfig={...config,_scope:'file:///new',__ynxGoExecution:'33333333-4444-4555-8666-777777777777'};
  nextClient.onTaskCreated({taskId:71,ctx:'file:///new',config:nextConfig});const next=nextService.runningTasks.get(71);
  release([{taskId:71,terminalId:12,ctx:'file:///original',config}]);await tick();nextClient.onTaskExit({taskId:71,terminalId:12,ctx:'file:///original',config,code:0});
  assert.equal(await Promise.race([next.exitCode.promise,tick().then(()=>'unresolved')]),'unresolved');
});
nodeTest('an original task exit before its snapshot is matched without trusting a reused task ID', {timeout:4000}, async () => {
  const source=readFileSync(require.resolve('@theia/task/lib/browser/task-service'),'utf8');
  const start=source.indexOf('let TaskService = class TaskService'),end=source.indexOf('    getTaskIdentifier(',start);
  const isolated={exports:{},async_mutex_1:require('async-mutex'),promise_util_1:require('@theia/core/lib/common/promise-util')};vm.runInNewContext(source.slice(start,end)+'}; exports.TaskService = TaskService;',isolated);
  const {TaskService}=isolated.exports;require('../../ynx-workbench/lib/go-foreign-task-result').installOn(TaskService.prototype);
  for(const mismatch of ['none','execution','terminal','process']) {
    const watcher=new TaskWatcher(),client=watcher.getTaskClient(),service=new TaskService();let current='file:///original',release;
    const config={type:'ynx-go',_source:'YNX Go',_scope:'file:///original',stage:'build',target:'.',runId:'11111111-2222-4333-8444-555555555555',__ynxGoExecution:'22222222-3333-4444-8555-666666666666'};
    service.taskWatcher=watcher;service.getContext=()=>current;service.isEventForThisClient=ctx=>ctx===current;service.getRunningTasks=()=>new Promise(resolve=>{release=resolve;});service.messageService={error(){assert.fail('old project notification');},info(){assert.fail('old project notification');}};service.logger={error(){}};
    service.init();current='file:///new';client.onTaskExit({taskId:71,terminalId:mismatch==='terminal'?13:12,processId:mismatch==='process'?35:34,ctx:'file:///original',config:mismatch==='execution'?{...config,__ynxGoExecution:'33333333-4444-4555-8666-777777777777'}:config,code:7});
    release([{taskId:71,terminalId:12,processId:34,ctx:'file:///original',config}]);await tick();const waiter=service.runningTasks.get(71);assert.ok(waiter);
    assert.equal(await Promise.race([waiter.exitCode.promise,tick().then(()=>'unresolved')]),mismatch==='none'?7:'unresolved',mismatch);
  }
});
const test = (name, body) => nodeTest(name, { timeout: 4000 }, body);
test('a running original Go terminal cannot be reused after the workspace changes during connection', async () => {
  const source=readFileSync(require.resolve('@theia/task/lib/browser/task-terminal-widget-manager'),'utf8');
  const begin=source.indexOf('var TaskTerminalWidget;'),end=source.indexOf('exports.TaskTerminalWidgetManager = TaskTerminalWidgetManager;',begin)+'exports.TaskTerminalWidgetManager = TaskTerminalWidgetManager;'.length;
  const isolated={exports:{},common_1:require('@theia/task/lib/common/task-protocol'),core_1:{nls:{localize:(_key,text)=>text}},uri_1:{default:class URI {}}};
  vm.runInNewContext(source.slice(begin,end),isolated);
  require('../../ynx-workbench/lib/go-task-terminal-ownership').installOn(isolated.exports.TaskTerminalWidgetManager.prototype);
  const manager=new isolated.exports.TaskTerminalWidgetManager(),watcher=new TaskWatcher(),client=watcher.getTaskClient();
  const created=[];let opened,reuseMessages=0;const disposeListeners=[];const original={kind:'task',terminalId:12,taskId:71,busy:true,dedicated:false,buffer:{length:2,getLines(){return ['original line','last line'];}},onDidOpen(fn){opened=fn;return{dispose(){}};},onDidOpenFailure(){return{dispose(){}};},onDidDispose(fn){disposeListeners.push(fn);},scrollToBottom(){},writeLine(){reuseMessages++;},close(){}};
  const openedWidgets=[],messages=[];const replacement={kind:'task'},terminalService={all:[original],lastUsedTerminal:original,onDidCreateTerminal(fn){created.push(fn);},getByTerminalId(id){return this.all.find(widget=>widget.terminalId===id);},open(widget,options){openedWidgets.push([widget,options]);}};
  const channels=[],outputs={getChannels:()=>channels,getChannel(name){const channel={name,text:'',shown:false,append(value){this.text+=value;},show(){this.shown=true;}};channels.push(channel);return channel;}};
  let workspaceChanged;manager.taskWatcher=watcher;manager.terminalService=terminalService;manager.workspaceService={workspace:{resource:{toString:()=> 'file:///new'}},onWorkspaceChanged(fn){workspaceChanged=fn;return{dispose(){workspaceChanged=undefined;}};}};manager.taskServer={getTasks:async()=>[]};manager.newTaskTerminal=async()=>replacement;manager.init();
  const config={type:'ynx-go',_source:'YNX Go',_scope:'file:///original',stage:'build',target:'.',runId:'11111111-2222-4333-8444-555555555555',__ynxGoExecution:'22222222-3333-4444-8555-666666666666'};
  client.onTaskCreated({taskId:71,terminalId:12,ctx:'file:///original',config});for(const fn of created)fn(original);await opened();
  assert.equal(original.busy,true);
  const selected=await manager.getWidgetToRunTask({}, {taskConfig:{presentation:{panel:'shared'}}});assert.equal(selected.widget,replacement);
  client.onTaskExit({taskId:71,terminalId:12,ctx:'file:///original',config:{...config,__ynxGoExecution:'33333333-4444-4555-8666-777777777777'},code:0});assert.equal(original.busy,true);
  client.onTaskExit({taskId:71,terminalId:12,ctx:'file:///original',config});assert.equal(original.busy,true);
  client.onTaskExit({taskId:71,terminalId:12,ctx:'file:///original',config,code:0});assert.equal(original.busy,false);assert.equal(reuseMessages,0);
  const afterExit=await manager.getWidgetToRunTask({}, {taskConfig:{presentation:{panel:'shared'}}});assert.equal(afterExit.widget,replacement);
  const ownership=require('../../ynx-workbench/lib/go-task-terminal-ownership'),alerts={info:message=>messages.push(message),warn:message=>messages.push(message)};
  let command,definition;ownership.registerCommands({registerCommand(info,handler){definition=info;command=handler.execute;}},()=>({manager,picker:{show:async items=>items[0]},messages:alerts,outputs}),'zh-cn');
  assert.equal(definition.id,'ynx.workbench.openPreviousGoTask');assert.match(definition.label,/查看/);assert.equal(await command(),true);assert.equal(openedWidgets.length,0);assert.equal(channels.length,1);assert.equal(channels[0].shown,true);assert.match(channels[0].text,/输出快照/);assert.match(channels[0].text,/original line\nlast line/);
  const firstSnapshot=channels[0].text;assert.equal(await command(),true);assert.equal(channels.length,2);assert.notEqual(channels[0].name,channels[1].name);assert.equal(channels[0].text,firstSnapshot);
  assert.equal(await ownership.openPrevious(manager,{show:async()=>undefined},alerts,outputs),false);assert.equal(messages.length,0);
  let choose,picks;const pending=ownership.openPrevious(manager,{show:items=>{picks=items;return new Promise(resolve=>{choose=resolve;});}},alerts,outputs);
  manager.workspaceService.workspace.resource={toString:()=> 'file:///third'};workspaceChanged();manager.workspaceService.workspace.resource={toString:()=> 'file:///new'};workspaceChanged();
  choose(picks[0]);assert.equal(await pending,false);assert.equal(channels.length,2);assert.equal(messages.length,1);
  manager.workspaceService.workspace.resource={toString:()=> 'file:///new'};
  const replaced=ownership.openPrevious(manager,{show:items=>{picks=items;return new Promise(resolve=>{choose=resolve;});}},alerts,outputs);
  terminalService.all=[{kind:'task',terminalId:12,taskId:72}];choose(picks[0]);assert.equal(await replaced,false);assert.equal(channels.length,2);assert.equal(messages.length,2);
  terminalService.all=[original];
  for(const fn of disposeListeners)fn();const next={kind:'task',terminalId:12,busy:false,dedicated:false,taskConfig:{type:'shell'}};terminalService.all=[next];terminalService.lastUsedTerminal=next;
  const afterClose=await manager.getWidgetToRunTask({}, {taskConfig:{presentation:{panel:'shared'}}});assert.equal(afterClose.widget,next);
  assert.equal(await ownership.openPrevious(manager,{show:async()=>assert.fail('No previous output should be selectable')},alerts,outputs),false);assert.equal(messages.length,3);
});
test('previous project output can be opened while its original task is still running', async () => {
  const ownership=require('../../ynx-workbench/lib/go-task-terminal-ownership');
  class Manager { init(){} updateTerminalOnTaskExit(){} getTaskTerminalWidgets(){return this.terminalService.all;} async getWidgetToRunTask(){} }
  ownership.installOn(Manager.prototype);const manager=new Manager(),watcher=new TaskWatcher(),client=watcher.getTaskClient(),created=[];
  const config={type:'ynx-go',_source:'YNX Go',_scope:'file:///original',stage:'test',target:'.',runId:'11111111-2222-4333-8444-555555555555',__ynxGoExecution:'22222222-3333-4444-8555-666666666666'};
  const widget={kind:'task',terminalId:12,taskId:71,taskConfig:config,busy:true,buffer:{length:1,getLines(){return ['still running'];}}},opened=[],channels=[];
  manager.taskWatcher=watcher;manager.terminalService={all:[widget],onDidCreateTerminal(fn){created.push(fn);},getByTerminalId(id){return this.all.find(item=>item.terminalId===id);},open(value){opened.push(value);}};
  manager.workspaceService={workspace:{resource:{toString:()=> 'file:///new'}},onWorkspaceChanged(){return{dispose(){}};}};manager.init();
  client.onTaskCreated({taskId:71,terminalId:12,ctx:'file:///original',config});
  const outputs={getChannels:()=>channels,getChannel(name){const channel={name,text:'',append(value){this.text+=value;},show(){}};channels.push(channel);return channel;}};
  assert.equal(await ownership.openPrevious(manager,{show:async items=>{assert.match(items[0].description,/running/i);return items[0];}},{},outputs),true);assert.deepEqual(opened,[]);assert.match(channels[0].text,/still running/);
});
test('available old output is marked incomplete while other task identities are still being recovered', async () => {
  const ownership=require('../../ynx-workbench/lib/go-task-terminal-ownership');
  class Manager { init(){} updateTerminalOnTaskExit(){} getTaskTerminalWidgets(){return this.terminalService.all;} async getWidgetToRunTask(){} }
  ownership.installOn(Manager.prototype);
  const manager=new Manager(),watcher=new TaskWatcher(),client=watcher.getTaskClient(),warnings=[];
  const config={type:'ynx-go',_source:'YNX Go',_scope:'file:///original',stage:'test',target:'.',runId:'11111111-2222-4333-8444-555555555555',__ynxGoExecution:'22222222-3333-4444-8555-666666666666'};
  const widget={kind:'task',terminalId:12,taskId:71,taskConfig:config,buffer:{length:1,getLines(){return ['old output'];}}};
  manager.taskWatcher=watcher;manager.terminalService={all:[widget],onDidCreateTerminal(){},getByTerminalId(id){return this.all.find(item=>item.terminalId===id);}};
  manager.workspaceService={ready:Promise.resolve(),workspace:{resource:{toString:()=> 'file:///new'}},onWorkspaceChanged(){return{dispose(){}};}};
  let release;manager.taskServer={getTasks:()=>new Promise(resolve=>{release=resolve;})};manager.init();await tick();
  client.onTaskCreated({taskId:71,terminalId:12,ctx:'file:///original',config});
  const channels=[],outputs={getChannels:()=>channels,getChannel(name){const channel={name,append(){},show(){}};channels.push(channel);return channel;}};
  assert.equal(await ownership.openPrevious(manager,{show:async items=>items[0]},{warn:value=>warnings.push(value)},outputs),true);
  assert.match(warnings[0],/incomplete/i);
  release([]);await tick();
  manager.terminalService.all.push({kind:'task',terminalId:13});
  assert.equal(await ownership.openPrevious(manager,{show:async items=>items[0]},{warn:value=>warnings.push(value)},outputs),true);
  assert.match(warnings[1],/incomplete/i);
});
test('a task already running at workbench reconnect is recovered before its terminal can be reused', async () => {
  const source=readFileSync(require.resolve('@theia/task/lib/browser/task-terminal-widget-manager'),'utf8');
  const begin=source.indexOf('var TaskTerminalWidget;'),end=source.indexOf('exports.TaskTerminalWidgetManager = TaskTerminalWidgetManager;',begin)+'exports.TaskTerminalWidgetManager = TaskTerminalWidgetManager;'.length;
  const isolated={exports:{},common_1:require('@theia/task/lib/common/task-protocol'),core_1:{nls:{localize:(_key,text)=>text}},uri_1:{default:class URI {}}};vm.runInNewContext(source.slice(begin,end),isolated);
  const ownership=require('../../ynx-workbench/lib/go-task-terminal-ownership'),Manager=isolated.exports.TaskTerminalWidgetManager;ownership.installOn(Manager.prototype);
  const manager=new Manager(),watcher=new TaskWatcher();let release,workspaceChanged,current='file:///original';const queries=[];
  const config={type:'ynx-go',_source:'YNX Go',_scope:'file:///original',stage:'build',target:'.',runId:'11111111-2222-4333-8444-555555555555',__ynxGoExecution:'22222222-3333-4444-8555-666666666666'};
  const widget={kind:'task',terminalId:12,taskId:71,taskConfig:config,busy:false,dedicated:false,buffer:{length:1,getLines(){return ['original output'];}},onDidDispose(){},scrollToBottom(){},writeLine(){},close(){}};
  const replacement={kind:'task'},terminalService={all:[widget],lastUsedTerminal:widget,onDidCreateTerminal(){},getByTerminalId(id){return this.all.find(item=>item.terminalId===id);}};
  manager.taskWatcher=watcher;manager.terminalService=terminalService;manager.workspaceService={ready:Promise.resolve(),workspace:{resource:{toString:()=>current}},onWorkspaceChanged(fn){workspaceChanged=fn;return{dispose(){}};}};
  manager.taskServer={getTasks(ctx){queries.push(ctx);return new Promise(resolve=>{release=resolve;});}};manager.newTaskTerminal=async()=>replacement;manager.init();await tick();
  assert.deepEqual(queries,['file:///original']);let selected=await manager.getWidgetToRunTask({}, {taskConfig:{presentation:{panel:'shared'}}});assert.equal(selected.widget,replacement);
  current='file:///new';workspaceChanged();assert.deepEqual(queries,['file:///original']);release([{taskId:71,terminalId:12,ctx:'file:///original',config}]);await tick();
  assert.equal(widget.busy,true);assert.deepEqual(queries,['file:///original','file:///new']);release([]);await tick();
  selected=await manager.getWidgetToRunTask({}, {taskConfig:{presentation:{panel:'shared'}}});assert.equal(selected.widget,replacement);
  const channels=[],outputs={getChannels:()=>channels,getChannel(name){const channel={name,text:'',append(value){this.text+=value;},show(){}};channels.push(channel);return channel;}};
  assert.equal(await ownership.openPrevious(manager,{show:async items=>items[0]},{},outputs),true);assert.match(channels[0].text,/original output/);
  const unknown=new Manager(),unknownWidget={kind:'task',terminalId:44,busy:false,dedicated:false},unknownService={all:[unknownWidget],lastUsedTerminal:unknownWidget,onDidCreateTerminal(){},getByTerminalId(id){return this.all.find(item=>item.terminalId===id);}};let failedQueries=0,releaseRetry;
  unknown.taskWatcher=new TaskWatcher();unknown.terminalService=unknownService;unknown.workspaceService={ready:Promise.resolve(),workspace:{resource:{toString:()=> 'file:///new'}},onWorkspaceChanged(){return{dispose(){}};}};
  unknown.taskServer={getTasks(){failedQueries++;return failedQueries===1?Promise.reject(Error('snapshot unavailable')):new Promise(resolve=>{releaseRetry=resolve;});}};unknown.newTaskTerminal=async()=>replacement;unknown.init();await tick();
  assert.equal((await unknown.getWidgetToRunTask({}, {taskConfig:{presentation:{panel:'shared'}}})).widget,replacement);
  assert.equal((await unknown.getWidgetToRunTask({}, {taskConfig:{presentation:{panel:'shared'}}})).widget,replacement);assert.equal(failedQueries,1);
  const warnings=[];const notification={warn:value=>warnings.push(value),info:value=>warnings.push(value)},noPick={show:async()=>assert.fail('Unconfirmed state must not offer a guessed task')};
  assert.equal(await ownership.openPrevious(unknown,noPick,notification,outputs),false);await tick();assert.equal(failedQueries,2);assert.match(warnings[0],/unconfirmed/i);
  assert.equal(await ownership.openPrevious(unknown,noPick,notification,outputs),false);assert.equal(failedQueries,2);releaseRetry([]);await tick();
  assert.equal(await ownership.openPrevious(unknown,noPick,notification,outputs),false);assert.match(warnings[2],/unconfirmed/i);
  const empty=new Manager(),oldWidget={...widget,busy:false},emptyService={all:[oldWidget],lastUsedTerminal:oldWidget,onDidCreateTerminal(){}};
  empty.taskWatcher=new TaskWatcher();empty.terminalService=emptyService;empty.workspaceService={ready:Promise.resolve(),workspace:{resource:{toString:()=> 'file:///new'}},onWorkspaceChanged(){return{dispose(){}};}};
  empty.taskServer={getTasks:async()=>[]};empty.newTaskTerminal=async()=>replacement;empty.init();await tick();
  assert.equal((await empty.getWidgetToRunTask({}, {taskConfig:{presentation:{panel:'shared'}}})).widget,replacement);
  emptyService.all=[unknownWidget];emptyService.lastUsedTerminal=unknownWidget;
  assert.equal((await empty.getWidgetToRunTask({}, {taskConfig:{presentation:{panel:'shared'}}})).widget,replacement);
});
test('the user can retry a failed original-project task query after switching projects', async () => {
  const ownership=require('../../ynx-workbench/lib/go-task-terminal-ownership');
  class Manager { init(){} updateTerminalOnTaskExit(){} getTaskTerminalWidgets(){return this.terminalService.all;} async getWidgetToRunTask(){} }
  ownership.installOn(Manager.prototype);const manager=new Manager(),watcher=new TaskWatcher(),listeners=new Set(),queries=[],warnings=[];let current='file:///original',release,originalQueries=0;
  const config={type:'ynx-go',_source:'YNX Go',_scope:'file:///original',stage:'test',target:'.',runId:'11111111-2222-4333-8444-555555555555',__ynxGoExecution:'22222222-3333-4444-8555-666666666666'};
  const widget={kind:'task',terminalId:12,taskId:71,taskConfig:config,busy:false,buffer:{length:1,getLines(){return ['old project output'];}},onDidDispose(){}};
  manager.taskWatcher=watcher;manager.terminalService={all:[widget],onDidCreateTerminal(){},getByTerminalId(id){return this.all.find(value=>value.terminalId===id);}};
  manager.workspaceService={ready:Promise.resolve(),workspace:{resource:{toString:()=>current}},onWorkspaceChanged(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}};
  manager.taskServer={getTasks(ctx){queries.push(ctx);if(ctx!=='file:///original')return Promise.resolve([]);if(++originalQueries===1)return Promise.reject(Error('old backend query failed'));return new Promise(resolve=>{release=resolve;});}};
  manager.init();await tick();current='file:///new';for(const fn of [...listeners])fn();await tick();assert.deepEqual(queries,['file:///original','file:///new']);
  const channels=[],outputs={getChannels:()=>channels,getChannel(name){const channel={name,text:'',append(value){this.text+=value;},show(){}};channels.push(channel);return channel;}},messages={warn:value=>warnings.push(value)};
  assert.equal(await ownership.openPrevious(manager,{show:async()=>assert.fail('original task is not confirmed yet')},messages,outputs),false);await tick();
  assert.deepEqual(queries,['file:///original','file:///new','file:///original']);assert.match(warnings[0],/unconfirmed/i);
  assert.equal(await ownership.openPrevious(manager,{show:async()=>assert.fail('original query is still pending')},messages,outputs),false);assert.equal(originalQueries,2);
  release([{taskId:71,terminalId:12,ctx:'file:///original',config}]);await tick();assert.deepEqual(queries,['file:///original','file:///new','file:///original','file:///new']);
  assert.equal(await ownership.openPrevious(manager,{show:async items=>items[0]},messages,outputs),true);assert.match(channels[0].text,/old project output/);
});
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}
function observe(promise) {
  let settled = false;
  const result = promise.finally(() => { settled = true; });
  void result.catch(() => {});
  return { promise: result, get settled() { return settled; } };
}
async function waitAfterOriginal(restoration) {
  for (let attempt=0;attempt<100;attempt++) {
    try { return await restoration.wait(); }
    catch (error) { if (error?.code!=='TASK_RESTORATION_UNCONFIRMED') throw error; await new Promise(ok=>setTimeout(ok,2)); }
  }
  throw Error('Original restoration did not settle.');
}
function config(label = 'old Go task', extra = {}) {
  return { type: 'ynx-go', stage: 'run', runId: '11111111-2222-4333-8444-555555555555', target: '.',
    label, _source: 'YNX Go', _scope: 'file:///project', executionType: 'process',
    command: '/project/.ynx-go/build/program-11111111-2222-4333-8444-555555555555', args: [],
    options: { cwd: '/project' }, ...extra };
}
function loadMain() {
  const exports = {}, tokens = {
    TaskProviderRegistry: Symbol('providers'), TaskResolverRegistry: Symbol('resolvers'),
    TaskService: Symbol('service'), TaskDefinitionRegistry: Symbol('definitions'),
  };
  const dependencies = {
    '../../common/plugin-api-rpc': apiRpc,
    '@theia/core/lib/common': require('@theia/core/lib/common'),
    '@theia/task/lib/browser/task-contribution': tokens,
    '@theia/task/lib/common/task-protocol': require('@theia/task/lib/common/task-protocol'),
    '@theia/task/lib/common/task-watcher': { TaskWatcher },
    '@theia/task/lib/browser/task-service': tokens,
    '@theia/task/lib/browser': tokens,
  };
  vm.runInNewContext(mainSource, { exports, require(id) {
    assert.ok(Object.hasOwn(dependencies, id), 'Only browser dependency injection is stubbed: ' + id);
    return dependencies[id];
  } }, { filename: 'actual-framework-tasks-main.js' });
  return { Main: exports.TasksMainImpl, tokens };
}
function fixture(options = {}, restoration = createTaskRestoration()) {
  const { Main, tokens } = loadMain();
  class SessionRpc extends RPCProtocolImpl { getProxy(id) { return super.getProxy(id); } }
  restoration.installOn(Main.prototype, SessionRpc.prototype);
  let left, right;
  const channel = receiver => new BasicChannel(() => {
    const writer = new Uint8ArrayWriteBuffer();
    writer.onCommit(bytes => receiver().onMessageEmitter.fire(() => new Uint8ArrayReadBuffer(bytes)));
    return writer;
  });
  left = channel(() => right); right = channel(() => left);
  const mainRpc = new SessionRpc(left), extRpc = new RPCProtocolImpl(right);
  const trace = [], snapshots = [];
  class Ext extends TasksExtImpl {
    async $initLoadedTasks(executions) {
      snapshots.push(executions.map(value => value.id));
      if (options.init) await options.init(executions, snapshots.length);
      return super.$initLoadedTasks(executions);
    }
    $ynxDeliverObservedGoExit(execution,code) {
      const result=super.$ynxDeliverObservedGoExit(execution,code);
      return options.exitAck ? options.exitAck(result) : result;
    }
  }
  const ext = new Ext(extRpc, { attachPtyToTerminal() { trace.push('pty attached'); } });
  extRpc.set(apiRpc.MAIN_RPC_CONTEXT.TASKS_EXT, ext);
  ext.onDidStartTask(({ execution }) => trace.push('start:' + execution.task.name));
  ext.onDidEndTask(({ execution }) => trace.push('end:' + execution.task.name));
  ext.onDidStartTaskProcess(({ processId }) => trace.push('process:' + processId));
  ext.onDidEndTaskProcess(({ exitCode }) => trace.push('exit:' + exitCode));
  const watcher = new TaskWatcher(), client = watcher.getTaskClient();
  options.configureWatcher?.(watcher);
  let queries = 0;
  const values = new Map([
    [tokens.TaskProviderRegistry, {}], [tokens.TaskResolverRegistry, {}],
    [tokens.TaskDefinitionRegistry, {}], [TaskWatcher, watcher],
    [tokens.TaskService, { getRunningTasks() { queries++; return options.query ? options.query() : Promise.resolve(options.snapshot ?? []); }, runTask(config) { return options.runTask?.(config); } }],
  ]);
  const main = new Main(mainRpc, { get(token) { assert.ok(values.has(token)); return values.get(token); } });
  mainRpc.set(apiRpc.PLUGIN_RPC_CONTEXT.TASKS_MAIN, main);
  let closed = false;
  return { restoration, main, ext, mainRpc, extRpc, trace, snapshots, client,
    get queries() { return queries; },
    close() {
      if (closed) return; closed = true;
      mainRpc.dispose(); extRpc.dispose();
      left.onCloseEmitter.fire({ reason: 'test session closed' });
      right.onCloseEmitter.fire({ reason: 'test session closed' });
      left.close(); right.close();
    },
  };
}

test('delayed empty snapshot blocks readiness until actual Ext acknowledgement and initializes once', async t => {
  const query = deferred(), ack = deferred();
  const f = fixture({ query: () => query.promise, init: (_values, count) => count === 1 ? ack.promise : undefined });
  t.after(f.close);
  const ready = observe(f.restoration.wait());
  await tick(); assert.equal(f.queries, 1); assert.equal(ready.settled, false);
  query.resolve([]); await tick(); await tick();
  assert.equal(f.snapshots.length, 1); assert.equal(ready.settled, false);
  ack.resolve(); const generation = await ready.promise;
  assert.ok(Number.isSafeInteger(generation) && generation > 0);
  assert.deepEqual(f.snapshots, [[], []]);
  assert.equal(await f.restoration.wait(generation), generation);
  assert.equal(f.queries, 3); assert.deepEqual(f.ext.taskExecutions, []);
});
test('a stalled original restore reports unconfirmed without starting a second restore',async t=>{
 const query=deferred(),restoration=createTaskRestoration({waitTimeoutMs:20}),f=fixture({query:()=>query.promise},restoration);t.after(f.close);
 const first=f.restoration.wait().then(()=>null,error=>error),observed=await Promise.race([first,new Promise(ok=>setTimeout(()=>ok('still pending'),80))]);
 if(observed==='still pending')query.resolve([]);assert.notEqual(observed,'still pending');assert.match(observed.message,/unconfirmed/i);assert.equal(f.queries,1);
 await assert.rejects(f.restoration.wait(),/unconfirmed/i);assert.equal(f.queries,1);query.resolve([]);assert.equal(typeof await waitAfterOriginal(f.restoration),'number');assert.equal(f.snapshots[0].length,0);
});
test('a stalled refresh stays attached to its original snapshot query after timeout',async t=>{
 const pending=deferred();let calls=0;const restoration=createTaskRestoration({waitTimeoutMs:20}),f=fixture({query:()=>++calls===1?Promise.resolve([]):pending.promise},restoration);t.after(f.close);
 const first=f.restoration.wait().then(()=>null,error=>error),observed=await Promise.race([first,new Promise(ok=>setTimeout(()=>ok('still pending'),80))]);
 if(observed==='still pending')pending.resolve([]);assert.notEqual(observed,'still pending');assert.match(observed.message,/unconfirmed/i);assert.equal(calls,2);
 await assert.rejects(f.restoration.wait(),/unconfirmed/i);assert.equal(calls,2);pending.resolve([]);assert.equal(typeof await waitAfterOriginal(f.restoration),'number');
});
test('a timed-out original task initialization is never replayed',async t=>{
 const ack=deferred(),task=config('retained original'),restoration=createTaskRestoration({waitTimeoutMs:20});
 const f=fixture({snapshot:[{taskId:119,config:task}],init:(_values,count)=>count===1?ack.promise:undefined},restoration);t.after(f.close);
 await assert.rejects(f.restoration.wait(),/unconfirmed/i);await assert.rejects(f.restoration.wait(),/unconfirmed/i);assert.deepEqual(f.snapshots,[[119]]);
 ack.resolve();assert.equal(typeof await waitAfterOriginal(f.restoration),'number');assert.deepEqual([...f.ext.executions.keys()],[119]);assert.equal(f.snapshots.filter(row=>row.includes(119)).length,1);
});
test('a later task check cannot accept a snapshot taken before its request',async t=>{
 const pending=deferred(),task=config('new original'),restoration=createTaskRestoration({waitTimeoutMs:1000});let calls=0,visible=false;
 const f=fixture({query:()=>{calls++;return calls===3?pending.promise:Promise.resolve(visible?[{taskId:117,config:task}]:[]);}},restoration);t.after(f.close);
 const generation=await f.restoration.wait(),earlier=f.restoration.wait(generation);await tick();assert.equal(calls,3);visible=true;
 const later=observe(f.restoration.wait(generation)),another=observe(f.restoration.wait(generation));await tick();assert.equal(later.settled,false);assert.equal(another.settled,false);pending.resolve([]);await earlier;
 assert.equal(await later.promise,generation);assert.equal(await another.promise,generation);assert.equal(calls,4);assert.deepEqual([...f.ext.executions.keys()],[117]);
});
test('timed-out queued task checks do not launch a later background snapshot',async t=>{
 const pending=deferred(),restoration=createTaskRestoration({waitTimeoutMs:20});let calls=0;
 const f=fixture({query:()=>++calls===1?Promise.resolve([]):pending.promise},restoration);t.after(f.close);
 const first=f.restoration.wait().then(()=>null,error=>error),later=f.restoration.wait().then(()=>null,error=>error);assert.match((await first).message,/unconfirmed/i);assert.match((await later).message,/unconfirmed/i);assert.equal(calls,2);
 pending.resolve([]);await new Promise(ok=>setTimeout(ok,15));assert.equal(calls,2);
});
test('a queued task check retains an original falsy query failure',async t=>{
 const query=deferred(),restoration=createTaskRestoration({waitTimeoutMs:1000}),f=fixture({query:()=>query.promise},restoration);t.after(f.close);
 const first=f.restoration.wait().then(()=>({failed:false}),error=>({failed:true,error})),later=f.restoration.wait().then(()=>({failed:false}),error=>({failed:true,error}));
 query.reject(undefined);assert.deepEqual(await first,{failed:true,error:undefined});assert.deepEqual(await later,{failed:true,error:undefined});assert.equal(f.queries,1);
});
test('a queued task check cannot survive retirement of its original session',async t=>{
 const query=deferred(),restoration=createTaskRestoration({waitTimeoutMs:1000}),f=fixture({query:()=>query.promise},restoration);t.after(f.close);
 const first=f.restoration.wait(),later=f.restoration.wait();f.mainRpc.dispose();await assert.rejects(first,/session changed/i);await assert.rejects(later,/session changed/i);query.resolve([{taskId:118,config:config('retired')}]);await tick();assert.equal(f.ext.taskExecutions.length,0);
});
test('retiring the original session after a timeout cannot revive its late task snapshot',async t=>{
 const query=deferred(),restoration=createTaskRestoration({waitTimeoutMs:20}),f=fixture({query:()=>query.promise},restoration);t.after(f.close);
 await assert.rejects(f.restoration.wait(),/unconfirmed/i);assert.equal(f.queries,1);f.mainRpc.dispose();query.resolve([{taskId:17,config:config('retired')}]);
 await tick();await tick();assert.equal(f.ext.taskExecutions.length,0);await assert.rejects(f.restoration.wait(),/session changed/i);
});
test('a concurrent task snapshot request waits for original restoration acknowledgement',async t=>{
 const query=deferred(),ack=deferred(),f=fixture({query:()=>query.promise,init:(_values,count)=>count===1?ack.promise:undefined});t.after(f.close);
 await tick();assert.equal(f.queries,1);const later=observe(f.main.$taskExecutions());await tick();assert.equal(f.queries,1);assert.equal(later.settled,false);
 query.resolve([]);await tick();await tick();assert.equal(f.queries,1);assert.equal(later.settled,false);ack.resolve();await later.promise;assert.equal(f.queries,2);
});
test('a concurrent task snapshot preserves an original restoration failure without a second query',async t=>{
 const query=deferred(),failure=Error('original snapshot failed'),f=fixture({query:()=>query.promise});t.after(f.close);await tick();const later=observe(f.main.$taskExecutions());query.reject(failure);
 await assert.rejects(later.promise,error=>error===failure);assert.equal(f.queries,1);
});
test('a concurrent task snapshot retires with the original session before its query completes',async t=>{
 const query=deferred(),f=fixture({query:()=>query.promise});t.after(f.close);await tick();const later=observe(f.main.$taskExecutions());f.mainRpc.dispose();
 await assert.rejects(later.promise,/session changed/);assert.equal(f.queries,1);query.resolve([]);
});
test('a later task snapshot rejects if its original session retires while querying',async t=>{
 const pending=deferred();let calls=0;const f=fixture({query:()=>++calls<=2?Promise.resolve([]):pending.promise});t.after(f.close);await f.restoration.wait();const later=observe(f.main.$taskExecutions());await tick();assert.equal(calls,3);f.mainRpc.dispose();
 await assert.rejects(later.promise,/session changed/);pending.resolve([]);
});

test('restored owned task is visible before ready and original constructor cannot initialize it twice', async t => {
  const f = fixture({ snapshot: [{ taskId: 11, config: config() }] }); t.after(f.close);
  await f.restoration.wait(); await tick();
  assert.deepEqual([...f.ext.executions.keys()], [11]);
  assert.equal(f.ext.taskExecutions[0].task.definition.type, 'ynx-go');
  assert.equal(f.ext.taskExecutions[0].task.scope.uri.fsPath, '/project');
  assert.deepEqual(f.snapshots, [[11], []]); assert.deepEqual(f.trace, []);
});

test('end arriving before stale snapshot return removes the old handle without resurrecting it', async t => {
  const query = deferred(), f = fixture({ query: () => query.promise }); t.after(f.close);
  const ready = f.restoration.wait();
  f.client.onTaskExit({ taskId: 11 });
  f.client.onTaskExit({ taskId: 999 });
  query.resolve([{ taskId: 11, config: config() }]);
  await ready;
  assert.deepEqual([...f.ext.executions.keys()], []);
  assert.deepEqual(f.trace, ['end:old Go task']);
});

test('start, process start, process exit and end during snapshot retain real task event order', async t => {
  const query = deferred(), f = fixture({ query: () => query.promise }); t.after(f.close);
  const ready = f.restoration.wait(), task = config('new Go task');
  f.client.onTaskCreated({ taskId: 22, config: task, terminalId: 2 });
  f.client.onDidStartTaskProcess({ taskId: 22, config: task, processId: 456 });
  f.client.onDidEndTaskProcess({ taskId: 22, code: 0 });
  f.client.onTaskExit({ taskId: 22 });
  query.resolve([]); await ready;
  assert.deepEqual(f.trace, ['start:new Go task', 'process:456', 'exit:0', 'end:new Go task']);
  assert.equal(f.ext.taskExecutions.length, 0);
});

test('late process-start after task end during restoration cannot resurrect that execution', async t => {
  const query = deferred(), f = fixture({ query: () => query.promise }); t.after(f.close);
  const ready = f.restoration.wait(), task = config('ended before process event');
  f.client.onTaskExit({ taskId: 23 });
  f.client.onDidStartTaskProcess({ taskId: 23, config: task, processId: 457 });
  query.resolve([{ taskId: 23, config: task }]); await ready;
  assert.equal(f.ext.taskExecutions.length, 0, 'terminal task end must remain authoritative over late process-start');
  assert.deepEqual(f.trace, ['end:ended before process event']);
});
test('a process exit observed before task identity cannot be assigned to a later start',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('late original');
 f.client.onDidEndTaskProcess({taskId:223,code:7});f.client.onTaskCreated({taskId:223,config:task,terminalId:2});
 await assert.rejects(f.restoration.wait(generation),/process identity is unresolved/);assert.deepEqual(f.trace,[]);
 await assert.rejects(f.restoration.wait(generation),/process identity is unresolved/);
});
test('a Go exit with the same backend execution UUID is delivered after its late task start',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('matched Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'});
 f.client.onDidEndTaskProcess({taskId:228,code:7,config:task});await assert.rejects(f.restoration.wait(generation),/process identity is unresolved/);
 f.client.onTaskCreated({taskId:228,config:task,terminalId:2});assert.equal(await f.restoration.wait(generation),generation);assert.deepEqual(f.trace,['start:matched Go','exit:7']);
 f.client.onDidStartTaskProcess({taskId:228,config:task,processId:459});await f.restoration.wait(generation);assert.deepEqual(f.trace,['start:matched Go','exit:7']);
});
test('a matched Go exit and task end arriving before start are delivered once in order',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('finished Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'});
 f.client.onDidEndTaskProcess({taskId:233,code:7,config:task});f.client.onTaskExit({taskId:233});await assert.rejects(f.restoration.wait(generation),/process identity is unresolved/);
 f.client.onTaskCreated({taskId:233,config:task,terminalId:2});assert.equal(await f.restoration.wait(generation),generation);assert.deepEqual(f.trace,['start:finished Go','exit:7','end:finished Go']);assert.equal(f.ext.taskExecutions.length,0);
});
test('matching original Go process and task exit events restore the result without a start notification',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('fast Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:234,code:7,processId:123,terminalId:123,config:task};
 f.client.onDidEndTaskProcess(event);f.client.onTaskExit(event);assert.equal(await f.restoration.wait(generation),generation);
 assert.deepEqual(f.trace,['exit:7','end:fast Go']);assert.equal(f.ext.taskExecutions.length,0);
 f.client.onTaskCreated({taskId:234,config:task,terminalId:123});await f.restoration.wait(generation);assert.deepEqual(f.trace,['exit:7','end:fast Go']);
});
test('a duplicate matching Go task end after confirmed recovery does not block the next operation',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('completed duplicate',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:251,code:7,processId:123,terminalId:123,config:task};
 f.client.onDidEndTaskProcess(event);f.client.onTaskExit(event);await f.restoration.wait(generation);assert.deepEqual(f.trace,['exit:7','end:completed duplicate']);
 f.client.onDidEndTaskProcess(event);f.client.onTaskExit(event);assert.equal(await f.restoration.wait(generation),generation);assert.deepEqual(f.trace,['exit:7','end:completed duplicate']);
});
test('a known Go task also ignores matching duplicate exit evidence after its normal completion',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('known completed',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:254,code:7,processId:123,terminalId:123,config:task};
 f.client.onTaskCreated({taskId:254,config:task,terminalId:123});await f.restoration.wait(generation);f.client.onDidEndTaskProcess(event);f.client.onTaskExit(event);await f.restoration.wait(generation);
 assert.deepEqual(f.trace,['start:known completed','exit:7','end:known completed']);f.client.onDidEndTaskProcess(event);f.client.onTaskExit(event);
 assert.equal(await f.restoration.wait(generation),generation);assert.deepEqual(f.trace,['start:known completed','exit:7','end:known completed']);
});
test('a known Go task cannot receive a process exit from a different execution with the same ID',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('known original',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),foreign={...task,__ynxGoExecution:'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'};
 f.client.onTaskCreated({taskId:255,config:task,terminalId:123});await f.restoration.wait(generation);f.client.onDidEndTaskProcess({taskId:255,code:7,processId:123,terminalId:123,config:foreign});
 await assert.rejects(f.restoration.wait(generation),/identity is unresolved/);assert.deepEqual(f.trace,['start:known original']);
});
test('a conflicting Go process exit queued during restoration cannot complete a snapshot task',async t=>{
 const query=deferred(),f=fixture({query:()=>query.promise});t.after(f.close);const ready=f.restoration.wait(),task=config('snapshot original',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),foreign={...task,__ynxGoExecution:'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'};
 f.client.onDidEndTaskProcess({taskId:257,code:7,processId:123,terminalId:123,config:foreign});query.resolve([{taskId:257,config:task}]);
 await assert.rejects(ready,/identity is unresolved/);assert.deepEqual(f.trace,[]);assert.equal(f.ext.taskExecutions.length,1);
});
for(const field of ['processId','terminalId','code','config'])test(`a known Go task does not accept conflicting task-end ${field}`,async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('known mismatch',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:256,code:7,processId:123,terminalId:123,config:task};
 f.client.onTaskCreated({taskId:256,config:task,terminalId:123});await f.restoration.wait(generation);f.client.onDidEndTaskProcess(event);
 const conflict={...event,[field]:field==='config'?{...task,__ynxGoExecution:'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'}:event[field]+1};f.client.onTaskExit(conflict);
 await assert.rejects(f.restoration.wait(generation),/identity is unresolved/);assert.deepEqual(f.trace,['start:known mismatch','exit:7']);
});
for(const field of ['processId','terminalId','code','config'])test(`a conflicting later Go process exit ${field} remains unresolved`,async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('completed process conflict',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:253,code:7,processId:123,terminalId:123,config:task};
 f.client.onDidEndTaskProcess(event);f.client.onTaskExit(event);await f.restoration.wait(generation);
 const conflict={...event,[field]:field==='config'?{...task,__ynxGoExecution:'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'}:event[field]+1};f.client.onDidEndTaskProcess(conflict);f.client.onTaskExit(event);
 await assert.rejects(f.restoration.wait(generation),/identity is unresolved/);assert.deepEqual(f.trace,['exit:7','end:completed process conflict']);
});
for(const field of ['processId','terminalId','code','config'])test(`a conflicting later Go task end ${field} is not treated as a duplicate`,async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('completed conflict',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:252,code:7,processId:123,terminalId:123,config:task};
 f.client.onDidEndTaskProcess(event);f.client.onTaskExit(event);await f.restoration.wait(generation);
 const conflict={...event,[field]:field==='config'?{...task,__ynxGoExecution:'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'}:event[field]+1};f.client.onTaskExit(conflict);
 await assert.rejects(f.restoration.wait(generation),/identity is unresolved/);assert.deepEqual(f.trace,['exit:7','end:completed conflict']);
});
test('matching Go task end before process exit restores the original result without a start notification',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('fast Go reverse',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:243,code:7,processId:123,terminalId:123,config:task};
 f.client.onTaskExit(event);f.client.onDidEndTaskProcess(event);assert.equal(await f.restoration.wait(generation),generation);
 assert.deepEqual(f.trace,['exit:7','end:fast Go reverse']);assert.equal(f.ext.taskExecutions.length,0);
 f.client.onTaskCreated({taskId:243,config:task,terminalId:123});await f.restoration.wait(generation);assert.deepEqual(f.trace,['exit:7','end:fast Go reverse']);
});
test('a Go task end alone remains unresolved until its matching process exit arrives',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('await Go process exit',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:244,code:7,processId:123,terminalId:123,config:task};
 f.client.onTaskExit(event);await assert.rejects(f.restoration.wait(generation),/identity is unresolved/);assert.deepEqual(f.trace,[]);
 f.client.onDidEndTaskProcess(event);assert.equal(await f.restoration.wait(generation),generation);assert.deepEqual(f.trace,['exit:7','end:await Go process exit']);
});
for(const field of ['processId','terminalId','code','config'])test(`Go task-end-first ${field} mismatch remains unresolved`,async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('reverse mismatch',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:245,code:7,processId:123,terminalId:123,config:task};
 const other={...event,[field]:field==='config'?{...task,__ynxGoExecution:'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'}:event[field]+1};
 f.client.onTaskExit(event);f.client.onDidEndTaskProcess(other);await assert.rejects(f.restoration.wait(generation),/identity is unresolved/);assert.deepEqual(f.trace,[]);
});
test('a lost task-end-first Go exit acknowledgement is retained and never replayed',async t=>{
 const failure=Error('original reverse exit acknowledgement lost');let calls=0;const f=fixture({exitAck(){calls++;throw failure;}});t.after(f.close);const generation=await f.restoration.wait(),task=config('reverse lost reply',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:246,code:7,processId:123,terminalId:123,config:task};
 f.client.onTaskExit(event);f.client.onDidEndTaskProcess(event);await assert.rejects(f.restoration.wait(generation),/reverse exit acknowledgement lost/);
 assert.deepEqual(f.trace,['exit:7','end:reverse lost reply']);await assert.rejects(f.restoration.wait(generation));assert.equal(calls,1);
});
test('duplicate task-end-first evidence cannot be assigned to a Go process exit',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('ambiguous reverse',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:247,code:7,processId:123,terminalId:123,config:task};
 f.client.onTaskExit(event);await assert.rejects(f.restoration.wait(generation),/identity is unresolved/);f.client.onTaskExit(event);f.client.onDidEndTaskProcess(event);
 await assert.rejects(f.restoration.wait(generation),/identity is unresolved/);assert.deepEqual(f.trace,[]);
});
test('the real Go caller receives its exit when task end precedes process exit and launch acknowledgement',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),dto=config('reverse Go caller',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:248,code:7,processId:123,terminalId:123,config:dto};
 const {Task,ProcessExecution}=require('@theia/plugin-ext/lib/plugin/types-impl'),{executeGoTask}=require('../../../native/ynx-go/src/go-tasks.cjs');
 const task=new Task({type:'ynx-go',runId:dto.runId,stage:'run',target:'.'},{uri:{scheme:'file',fsPath:'/project'}},'reverse Go caller','YNX Go',new ProcessExecution('/usr/bin/true'),[]);let reply,observed;
 f.ext.onDidEndTaskProcess(value=>{observed=value.execution;});const api={tasks:{onDidEndTaskProcess:f.ext.onDidEndTaskProcess,onDidEndTask:f.ext.onDidEndTask,onDidStartTask:f.ext.onDidStartTask,executeTask(){return new Promise(resolve=>reply=resolve);}}};
 const result=executeGoTask(api,task,{cancelled:false});await tick();f.client.onTaskExit(event);f.client.onDidEndTaskProcess(event);await f.restoration.wait(generation);
 assert.ok(observed);reply(observed);assert.equal(await result,7);assert.deepEqual(f.trace,['exit:7','end:reverse Go caller']);
});
test('observed Go exits cannot complete a different pre-existing plugin execution with the same ID',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('actual Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),foreign=config('foreign Go',{__ynxGoExecution:'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:235,code:7,processId:123,terminalId:123,config:task};
 await f.ext.$initLoadedTasks([{id:235,task:foreign}]);f.client.onDidEndTaskProcess(event);f.client.onTaskExit(event);
 await assert.rejects(f.restoration.wait(generation),/identity|unresolved/);assert.deepEqual(f.trace,[]);assert.equal(f.ext.taskExecutions[0].task.name,'foreign Go');
});
for(const field of ['processId','terminalId','code','config'])test(`unmatched original Go exit ${field} stays unresolved`,async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('actual Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),first={taskId:236,code:7,processId:123,terminalId:123,config:task};
 const second={...first,[field]:field==='config'?{...task,__ynxGoExecution:'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'}:first[field]+1};f.client.onDidEndTaskProcess(first);f.client.onTaskExit(second);
 await assert.rejects(f.restoration.wait(generation),/identity is unresolved/);assert.deepEqual(f.trace,[]);assert.equal(f.ext.taskExecutions.length,0);
});
for(const field of ['processId','terminalId','code','config'])test(`a later start cannot resolve a mismatched prior Go task exit ${field}`,async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('original with mismatched end',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),first={taskId:249,code:7,processId:123,terminalId:123,config:task};
 const other={...first,[field]:field==='config'?{...task,__ynxGoExecution:'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'}:first[field]+1};
 f.client.onDidEndTaskProcess(first);f.client.onTaskExit(other);f.client.onTaskCreated({taskId:249,config:task,terminalId:123});
 await assert.rejects(f.restoration.wait(generation),/identity is unresolved/);assert.deepEqual(f.trace,[]);
});
test('a later matching Go task end cannot overwrite conflicting earlier end evidence',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('conflicting Go ends',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),first={taskId:250,code:7,processId:123,terminalId:123,config:task};
 f.client.onDidEndTaskProcess(first);f.client.onTaskExit({...first,processId:124});await assert.rejects(f.restoration.wait(generation),/identity is unresolved/);
 f.client.onTaskExit(first);f.client.onTaskCreated({taskId:250,config:task,terminalId:123});await assert.rejects(f.restoration.wait(generation),/identity is unresolved/);assert.deepEqual(f.trace,[]);
});
test('the real Go caller receives a matched exit before its launch acknowledgement',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),configDto=config('fast Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:237,code:7,processId:123,terminalId:123,config:configDto};
 const {Task,ProcessExecution}=require('@theia/plugin-ext/lib/plugin/types-impl'),{executeGoTask}=require('../../../native/ynx-go/src/go-tasks.cjs');
 const task=new Task({type:'ynx-go',runId:configDto.runId,stage:'run',target:'.'},{uri:{scheme:'file',fsPath:'/project'}},'fast Go','YNX Go',new ProcessExecution('/usr/bin/true'),[]);let reply,observed;
 f.ext.onDidEndTaskProcess(value=>{observed=value.execution;});const api={tasks:{onDidEndTaskProcess:f.ext.onDidEndTaskProcess,onDidEndTask:f.ext.onDidEndTask,onDidStartTask:f.ext.onDidStartTask,executeTask(){return new Promise(resolve=>reply=resolve);}}};
 const result=executeGoTask(api,task,{cancelled:false});await tick();f.client.onDidEndTaskProcess(event);f.client.onTaskExit(event);await f.restoration.wait(generation);assert.ok(observed);reply(observed);assert.equal(await result,7);
});
test('a real late executeTask acknowledgement cannot resurrect the finished Go task',async t=>{
 const launch=deferred(),f=fixture({runTask:()=>launch.promise});t.after(f.close);const generation=await f.restoration.wait(),dto=config('fast Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:239,code:7,processId:123,terminalId:123,config:dto};
 const {Task,ProcessExecution}=require('@theia/plugin-ext/lib/plugin/types-impl'),{executeGoTask}=require('../../../native/ynx-go/src/go-tasks.cjs');
 const task=new Task({type:'ynx-go',runId:dto.runId,stage:'run',target:'.'},{uri:{scheme:'file',fsPath:'/project'}},'fast Go','YNX Go',new ProcessExecution('/usr/bin/true'),[]);
 const result=executeGoTask({tasks:f.ext},task,{cancelled:false});await tick();f.client.onDidEndTaskProcess(event);f.client.onTaskExit(event);await f.restoration.wait(generation);assert.equal(f.ext.taskExecutions.length,0);assert.equal(f.ext.__ynxRetiredGoTasks.size,1);
 launch.resolve({taskId:239,config:dto});assert.equal(await result,7);assert.equal(f.ext.taskExecutions.length,0);assert.equal(f.ext.__ynxRetiredGoTasks.size,0);
 f.client.onTaskCreated({taskId:239,config:dto,terminalId:123});await f.restoration.wait(generation);assert.equal(f.ext.taskExecutions.length,0);
});
test('a lost original Go launch acknowledgement retains its completed identity',async t=>{
 const launch=deferred(),f=fixture({runTask:()=>launch.promise});t.after(f.close);const generation=await f.restoration.wait(),dto=config('fast Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:240,code:7,processId:123,terminalId:123,config:dto};
 const {Task,ProcessExecution}=require('@theia/plugin-ext/lib/plugin/types-impl'),{executeGoTask}=require('../../../native/ynx-go/src/go-tasks.cjs');
 const task=new Task({type:'ynx-go',runId:dto.runId,stage:'run',target:'.'},{uri:{scheme:'file',fsPath:'/project'}},'fast Go','YNX Go',new ProcessExecution('/usr/bin/true'),[]);
 const result=executeGoTask({tasks:f.ext},task,{cancelled:false});await tick();f.client.onDidEndTaskProcess(event);f.client.onTaskExit(event);await f.restoration.wait(generation);assert.equal(f.ext.__ynxRetiredGoTasks.size,1);
 launch.reject(Error('original launch acknowledgement lost'));await assert.rejects(result,/original launch acknowledgement lost/);assert.equal(f.ext.__ynxRetiredGoTasks.size,1);assert.equal(f.ext.taskExecutions.length,0);
});
test('a Go launch already acknowledged before its observed exit leaves no pending reply record',async t=>{
 const launch=deferred(),f=fixture({runTask:()=>launch.promise});t.after(f.close);const generation=await f.restoration.wait(),dto=config('fast Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:241,code:7,processId:123,terminalId:123,config:dto};
 const {Task,ProcessExecution}=require('@theia/plugin-ext/lib/plugin/types-impl'),{executeGoTask}=require('../../../native/ynx-go/src/go-tasks.cjs');const task=new Task({type:'ynx-go',runId:dto.runId,stage:'run',target:'.'},{uri:{scheme:'file',fsPath:'/project'}},'fast Go','YNX Go',new ProcessExecution('/usr/bin/true'),[]);
 const result=executeGoTask({tasks:f.ext},task,{cancelled:false});void result.catch(()=>{});await tick();launch.resolve({taskId:241,config:dto});for(let i=0;i<20&&!f.ext.taskExecutions.length;i++)await tick();assert.equal(f.ext.taskExecutions.length,1);
 f.client.onDidEndTaskProcess(event);f.client.onTaskExit(event);await f.restoration.wait(generation);assert.equal(await result,7);assert.equal(f.ext.taskExecutions.length,0);assert.equal(f.ext.__ynxRetiredGoTasks?.size||0,0);
});
test('a lost matched Go exit acknowledgement remains unknown and is never replayed',async t=>{
 const failure=Error('original exit acknowledgement lost');let calls=0;const f=fixture({exitAck(){calls++;throw failure;}});t.after(f.close);const generation=await f.restoration.wait(),task=config('fast Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),event={taskId:238,code:7,processId:123,terminalId:123,config:task};
 f.client.onDidEndTaskProcess(event);f.client.onTaskExit(event);await assert.rejects(f.restoration.wait(generation),error=>error===failure || /original exit acknowledgement lost/.test(error.message));
 assert.deepEqual(f.trace,['exit:7','end:fast Go']);await assert.rejects(f.restoration.wait(generation));assert.equal(calls,1);
});
test('a Go exit cannot be assigned to a different backend execution with the same task ID',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),old=config('old Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),next={...old,__ynxGoExecution:'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'};
 f.client.onDidEndTaskProcess({taskId:229,code:0,config:old});f.client.onTaskCreated({taskId:229,config:next,terminalId:2});await assert.rejects(f.restoration.wait(generation),/process identity is unresolved/);assert.deepEqual(f.trace,[]);
});
test('a refreshed Go task can receive only its matching previously observed exit',async t=>{
 const task=config('snapshot Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'});let visible=false;const f=fixture({query:()=>Promise.resolve(visible?[{taskId:230,config:task}]:[])});t.after(f.close);const generation=await f.restoration.wait();
 f.client.onDidEndTaskProcess({taskId:230,code:5,config:task});await assert.rejects(f.restoration.wait(generation),/process identity is unresolved/);visible=true;
 assert.equal(await f.restoration.wait(generation),generation);assert.deepEqual(f.trace,['exit:5']);assert.deepEqual([...f.ext.executions.keys()],[230]);
});
test('reused Go execution UUID with different task configuration is not the same original task',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),old=config('old Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}),next={...old,command:'/project/other'};
 f.client.onDidEndTaskProcess({taskId:231,code:0,config:old});f.client.onTaskCreated({taskId:231,config:next,terminalId:2});await assert.rejects(f.restoration.wait(generation),/process identity is unresolved/);assert.deepEqual(f.trace,[]);
});
test('multiple early exits with one task ID remain ambiguous even when one has Go identity',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('Go',{__ynxGoExecution:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'});
 f.client.onDidEndTaskProcess({taskId:232,code:0,config:task});f.client.onDidEndTaskProcess({taskId:232,code:0,config:task});f.client.onTaskCreated({taskId:232,config:task,terminalId:2});
 await assert.rejects(f.restoration.wait(generation),/process identity is unresolved/);assert.deepEqual(f.trace,[]);
});
test('a refreshed snapshot cannot assign an unidentified prior exit to a reused task ID',async t=>{
 let snapshot=[];const f=fixture({query:()=>Promise.resolve(snapshot)});t.after(f.close);const generation=await f.restoration.wait();
 f.client.onDidEndTaskProcess({taskId:224,code:3});await assert.rejects(f.restoration.wait(generation),/process identity is unresolved/);
 snapshot=[{taskId:224,config:config('ambiguous')}];await assert.rejects(f.restoration.wait(generation),/process identity is unresolved/);assert.deepEqual(f.ext.taskExecutions,[]);
});
test('an unidentified process exit keeps readiness unresolved while unrelated notifications continue',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait();
 f.client.onDidEndTaskProcess({taskId:225,code:4});f.client.onTaskCreated({taskId:226,config:config('independent'),terminalId:2});
 await assert.rejects(f.restoration.wait(generation),/process identity is unresolved/);assert.deepEqual(f.trace,['start:independent']);
 f.client.onTaskExit({taskId:225});await assert.rejects(f.restoration.wait(generation),/process identity is unresolved/);
});

test('late task-start after an observed task end cannot resurrect the stale task ID', async t => {
  const query = deferred(), f = fixture({ query: () => query.promise }); t.after(f.close);
  const ready = f.restoration.wait(), task = config('late old start');
  f.client.onTaskExit({ taskId: 24 });
  f.client.onTaskCreated({ taskId: 24, config: task, terminalId: 24 });
  query.resolve([]); await ready;
  assert.equal(f.ext.taskExecutions.length, 0); assert.deepEqual(f.trace, []);
});

test('event arriving while snapshot ACK is pending is drained before readiness', async t => {
  const ack = deferred(), f = fixture({ init: (_values, count) => count === 1 ? ack.promise : undefined }); t.after(f.close);
  const ready = observe(f.restoration.wait()); await tick(); await tick();
  f.client.onTaskCreated({ taskId: 33, config: config('during ACK'), terminalId: 3 });
  assert.equal(ready.settled, false); ack.resolve(); await ready.promise;
  assert.deepEqual([...f.ext.executions.keys()], [33]); assert.deepEqual(f.trace, ['start:during ACK']);
});

test('real custom execution start must complete before its event request acknowledges readiness', async t => {
  const query = deferred(), pty = deferred(), f = fixture({ query: () => query.promise }); t.after(f.close);
  f.ext.customExecutionFunctions.set('slow-custom', () => pty.promise);
  const ready = observe(f.restoration.wait());
  f.client.onTaskCreated({ taskId: 44, terminalId: 4, config: config('custom', { executionType: 'customExecution', executionId: 'slow-custom' }) });
  query.resolve([]); await tick(); await tick();
  assert.equal(ready.settled, false); assert.equal(f.ext.taskExecutions.length, 0);
  f.client.onDidEndTaskProcess({ taskId: 44, code: 0 });
  f.client.onTaskExit({ taskId: 44 });
  pty.resolve({}); await ready.promise;
  assert.deepEqual(f.trace, ['pty attached', 'start:custom', 'exit:0', 'end:custom']);
  assert.equal(f.ext.taskExecutions.length, 0);
});

for (const failure of [new Error('original snapshot query failed'), undefined, null, false, 0, '']) {
  test('query failure preserves original first cause including ' + String(failure), async t => {
    const f = fixture({ query: () => Promise.reject(failure) }); t.after(f.close);
    for (let attempt = 0; attempt < 2; attempt++) {
      let caught = false;
      await f.restoration.wait().catch(error => { caught = true; assert.equal(error, failure); });
      assert.equal(caught, true);
    }
    assert.equal(f.queries, 1); assert.deepEqual(f.snapshots, []);
  });
}

test('actual DTO conversion failure rejects readiness without admitting an empty success', async t => {
  const f = fixture({ snapshot: [{ taskId: 55, config: null }] }); t.after(f.close);
  await assert.rejects(f.restoration.wait(), /null|destructure/);
  assert.deepEqual(f.snapshots, []);
});

test('snapshot initialization failure is retained and does not continue to event replay', async t => {
  const f = fixture({ init: () => { throw Error('original Ext init failed'); } }); t.after(f.close);
  f.client.onTaskCreated({ taskId: 66, config: config('never replayed') });
  await assert.rejects(f.restoration.wait(), /original Ext init failed/);
  await assert.rejects(f.restoration.wait(), /original Ext init failed/);
  assert.deepEqual(f.trace, []);
});

for (const failure of [undefined, null, false, 0, '']) {
  test('initialization request failure preserves falsy first cause ' + String(failure), async t => {
    const f = fixture(); t.after(f.close);
    const send = f.mainRpc.rpc.sendRequest.bind(f.mainRpc.rpc);
    f.mainRpc.rpc.sendRequest = (method, args) => method === '$initLoadedTasks' ? Promise.reject(failure) : send(method, args);
    let caught = false;
    await f.restoration.wait().catch(error => { caught = true; assert.equal(error, failure); });
    assert.equal(caught, true); assert.deepEqual(f.snapshots, []);
  });
}

for (const failure of [new Error('original replay request failed'), undefined, null, false, 0, '']) {
  test('replay request failure preserves first cause including ' + String(failure), async t => {
    const query = deferred(), f = fixture({ query: () => query.promise }); t.after(f.close);
    const send = f.mainRpc.rpc.sendRequest.bind(f.mainRpc.rpc);
    f.mainRpc.rpc.sendRequest = (method, args) => method === '$onDidStartTask' ? Promise.reject(failure) : send(method, args);
    f.client.onTaskCreated({ taskId: 77, config: config('failed replay') });
    const ready = f.restoration.wait(); query.resolve([]);
    let caught = false;
    await ready.catch(error => { caught = true; assert.equal(error, failure); });
    assert.equal(caught, true); assert.equal(f.ext.taskExecutions.length, 0);
  });
}

test('RPC dispose invalidates pending query through the actual rpc.set disposal chain', async t => {
  const query = deferred(), f = fixture({ query: () => query.promise }); t.after(f.close);
  const ready = f.restoration.wait(); f.mainRpc.dispose();
  await assert.rejects(ready, /session changed/);
  query.resolve([{ taskId: 88, config: config() }]); await tick(); await tick();
  assert.deepEqual(f.snapshots, []); assert.equal(f.ext.taskExecutions.length, 0);
});

test('retiring a pending task query survives observer disposal failure', async t => {
 const query=deferred(),cleanupFailure=Error('original observer disposal failed'),disposed=[];let armed=false;
 const f=fixture({query:()=>query.promise,configureWatcher(watcher){
  for(const key of ['onDidEndTaskProcess','onTaskExit']) {
   const subscribe=watcher[key];Object.defineProperty(watcher,key,{value:listener=>{
    const original=subscribe(listener);return {dispose(){original.dispose();if(armed){disposed.push(key);if(key==='onDidEndTaskProcess')throw cleanupFailure;}}};
   }});
  }
 }});t.after(()=>{armed=false;query.resolve([]);f.close();});
 const ready=f.restoration.wait();await tick();armed=true;
 assert.throws(()=>f.main.dispose(),error=>error===cleanupFailure);
 await assert.rejects(ready,/session changed/);
 assert.ok(disposed.includes('onDidEndTaskProcess'));assert.ok(disposed.includes('onTaskExit'));
 assert.equal(f.main.toDispose.disposed,true);query.resolve([]);await tick();assert.deepEqual(f.snapshots,[]);
});

test('dispose during initial ACK rejects pending command and late ACK cannot restore ready state', async t => {
  const ack = deferred(), f = fixture({ init: (_values, count) => count === 1 ? ack.promise : undefined }); t.after(f.close);
  const ready = f.restoration.wait(); await tick(); await tick(); f.mainRpc.dispose();
  await assert.rejects(ready, /session changed/); ack.resolve(); await tick();
  await assert.rejects(f.restoration.wait(), /session changed/);
});

test('dispose during command FIFO ACK rejects the command even when initial snapshot was ready', async t => {
  const ack = deferred(), f = fixture({ init: (_values, count) => count === 3 ? ack.promise : undefined }); t.after(f.close);
  const generation = await f.restoration.wait(), ready = f.restoration.wait(generation);
  await tick(); await tick(); assert.equal(f.snapshots.length, 3); f.mainRpc.dispose();
  await assert.rejects(ready, /session changed/); ack.resolve();
});

test('dispose during real custom-start replay rejects pending readiness without waiting for the old handler', async t => {
  const pty = deferred(), f = fixture(); t.after(f.close);
  f.ext.customExecutionFunctions.set('pending-old-custom', () => pty.promise);
  f.client.onTaskCreated({ taskId: 89, terminalId: 89, config: config('retired custom', { executionType: 'customExecution', executionId: 'pending-old-custom' }) });
  const ready = f.restoration.wait(); await tick(); await tick(); f.mainRpc.dispose();
  await assert.rejects(ready, /session changed/);
  pty.resolve({}); await tick();
  await assert.rejects(f.restoration.wait(), /session changed/);
});

test('failed later command acknowledgement preserves its first error across further attempts', async t => {
  const f = fixture(); t.after(f.close); const generation = await f.restoration.wait();
  const first = Error('original command ACK failed'), later = Error('later failure');
  f.mainRpc.rpc.sendRequest = () => Promise.reject(first);
  await assert.rejects(f.restoration.wait(generation), error => error === first);
  f.mainRpc.rpc.sendRequest = () => Promise.reject(later);
  await assert.rejects(f.restoration.wait(generation), error => error === first);
});

test('adding and replacing RPC sessions invalidates captured generation and pending wait', async t => {
  const restoration = createTaskRestoration(), first = fixture({}, restoration); t.after(first.close);
  const generation = await restoration.wait(), delayed = deferred(), second = fixture({ query: () => delayed.promise }, restoration); t.after(second.close);
  await assert.rejects(restoration.wait(generation), /session changed/);
  const pending = restoration.wait(); second.mainRpc.dispose();
  await assert.rejects(pending, /session changed/); delayed.resolve([]);
  const replacement = fixture({}, restoration); t.after(replacement.close);
  const next = await restoration.wait(); assert.ok(next > generation);
  await assert.rejects(restoration.wait(generation), /session changed/);
});

test('empty registry fails and internal command preserves expected generation contract', async t => {
  const restoration = createTaskRestoration(); await assert.rejects(restoration.wait(), /session changed/);
  let definition, handler;
  restoration.registerCommands({ registerCommand(command, value) { definition = command; handler = value; } });
  assert.equal(definition.id, COMMAND); await assert.rejects(handler.execute(), /session changed/);
  const f = fixture({}, restoration); t.after(f.close);
  const generation = await handler.execute(); assert.equal(await handler.execute(generation), generation);
});

test('ordinary ready-session notifications keep original events and retry waits for end processing', async t => {
  const f = fixture(); t.after(f.close); const generation = await f.restoration.wait();
  const task = config('ordinary');
  f.client.onTaskCreated({ taskId: 99, config: task, terminalId: 9 });
  f.client.onDidStartTaskProcess({ taskId: 99, config: task, processId: 789 });
  f.client.onDidEndTaskProcess({ taskId: 99, code: 1 });
  f.client.onTaskExit({ taskId: 99 });
  assert.equal(await f.restoration.wait(generation), generation);
  assert.deepEqual(f.trace, ['start:ordinary', 'process:789', 'exit:1', 'end:ordinary']);
  assert.equal(f.ext.taskExecutions.length, 0);
});
test('ready-session custom start completes before the next restoration barrier',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),pty=deferred();
 f.ext.customExecutionFunctions.set('slow-ready-custom',()=>pty.promise);
 f.client.onTaskCreated({taskId:101,terminalId:5,config:config('ready custom',{executionType:'customExecution',executionId:'slow-ready-custom'})});
 await tick();f.client.onDidEndTaskProcess({taskId:101,code:0});f.client.onTaskExit({taskId:101});
 const barrier=observe(f.restoration.wait(generation));await tick();await tick();assert.equal(barrier.settled,false);
 pty.resolve({});assert.equal(await barrier.promise,generation);assert.deepEqual(f.trace,['pty attached','start:ready custom','exit:0','end:ready custom']);assert.equal(f.ext.taskExecutions.length,0);
});
test('ready-session custom start failure rejects the barrier and never replays its end',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),pty=deferred();
 f.ext.customExecutionFunctions.set('failed-ready-custom',()=>pty.promise);
 f.client.onTaskCreated({taskId:102,terminalId:6,config:config('failed custom',{executionType:'customExecution',executionId:'failed-ready-custom'})});
 f.client.onTaskExit({taskId:102});const barrier=f.restoration.wait(generation);pty.reject(Error('original custom startup failed'));
 await assert.rejects(barrier,/original custom startup failed/);await assert.rejects(f.restoration.wait(generation),/original custom startup failed/);assert.deepEqual(f.trace,[]);
});
test('session retirement rejects a barrier while an already-ready custom task is pending',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),pty=deferred();
 f.ext.customExecutionFunctions.set('retired-ready-custom',()=>pty.promise);
 f.client.onTaskCreated({taskId:103,terminalId:7,config:config('retired custom',{executionType:'customExecution',executionId:'retired-ready-custom'})});await tick();
 const barrier=f.restoration.wait(generation);f.mainRpc.dispose();await assert.rejects(barrier,/session changed/);pty.resolve({});
});
test('a task arriving during the ready-session barrier is drained before it returns',async t=>{
 const gate=deferred(),f=fixture({init:(_values,count)=>count===3?gate.promise:undefined});t.after(f.close);
 const generation=await f.restoration.wait(),barrier=observe(f.restoration.wait(generation));await tick();await tick();assert.equal(barrier.settled,false);
 f.client.onTaskCreated({taskId:104,terminalId:8,config:config('during barrier')});f.client.onTaskExit({taskId:104});
 gate.resolve();assert.equal(await barrier.promise,generation);assert.deepEqual(f.trace,['start:during barrier','end:during barrier']);assert.equal(f.ext.taskExecutions.length,0);
});
test('a late ready-session start cannot resurrect an ended task or block a new task',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),old=config('old completed'),fresh=config('new task');
 f.client.onTaskCreated({taskId:105,terminalId:9,config:old});f.client.onTaskExit({taskId:105});
 f.client.onTaskCreated({taskId:105,terminalId:9,config:old});f.client.onDidStartTaskProcess({taskId:105,config:old,processId:700});
 f.client.onTaskCreated({taskId:106,terminalId:10,config:fresh});await f.restoration.wait(generation);
 assert.deepEqual(f.trace,['start:old completed','end:old completed','start:new task']);assert.deepEqual([...f.ext.executions.keys()],[106]);
});
test('a different task reusing a completed ID in a start event remains unresolved',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),old=config('completed original'),replacement=config('different task');
 f.client.onTaskCreated({taskId:151,terminalId:9,config:old});f.client.onTaskExit({taskId:151});await f.restoration.wait(generation);
 f.client.onTaskCreated({taskId:151,terminalId:9,config:replacement});await assert.rejects(f.restoration.wait(generation),/Conflicting identity/);
 assert.deepEqual(f.trace,['start:completed original','end:completed original']);assert.deepEqual(f.ext.taskExecutions,[]);
});
test('a different task reusing a completed ID in a refreshed snapshot remains unresolved',async t=>{
 let snapshot=[];const f=fixture({query:()=>Promise.resolve(snapshot)});t.after(f.close);const generation=await f.restoration.wait(),old=config('completed original');
 f.client.onTaskCreated({taskId:152,terminalId:9,config:old});f.client.onTaskExit({taskId:152});await f.restoration.wait(generation);
 snapshot=[{taskId:152,config:config('different task')}];await assert.rejects(f.restoration.wait(generation),/Conflicting identity/);
 assert.deepEqual(f.trace,['start:completed original','end:completed original']);assert.deepEqual(f.ext.taskExecutions,[]);
});
test('ready-session end without a known start stays retired, but a new RPC session may use the same id',async t=>{
 const restoration=createTaskRestoration(),old=fixture({},restoration);t.after(old.close);const generation=await restoration.wait(),task=config('old session');
 old.client.onTaskExit({taskId:107});old.client.onTaskCreated({taskId:107,terminalId:11,config:task});await restoration.wait(generation);assert.deepEqual(old.trace,[]);assert.equal(old.ext.taskExecutions.length,0);
 old.mainRpc.dispose();const fresh=fixture({},restoration);t.after(fresh.close);const next=await restoration.wait();fresh.client.onTaskCreated({taskId:107,terminalId:12,config:config('new session')});await restoration.wait(next);
 assert.deepEqual(fresh.trace,['start:new session']);assert.deepEqual([...fresh.ext.executions.keys()],[107]);
});
test('duplicate start and process events do not rerun a custom task or revive its exited process',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait();let customCalls=0;
 f.ext.customExecutionFunctions.set('one-custom',async()=>{customCalls++;return{};});const task=config('one custom',{executionType:'customExecution',executionId:'one-custom'});
 f.client.onTaskCreated({taskId:108,terminalId:13,config:task});f.client.onTaskCreated({taskId:108,terminalId:13,config:task});
 f.client.onDidStartTaskProcess({taskId:108,config:task,processId:801});f.client.onDidStartTaskProcess({taskId:108,config:task,processId:801});
 f.client.onDidEndTaskProcess({taskId:108,code:0});f.client.onDidEndTaskProcess({taskId:108,code:0});f.client.onDidStartTaskProcess({taskId:108,config:task,processId:801});f.client.onTaskExit({taskId:108});
 await f.restoration.wait(generation);assert.equal(customCalls,1);assert.deepEqual(f.trace,['pty attached','start:one custom','process:801','exit:0','end:one custom']);assert.equal(f.ext.taskExecutions.length,0);
});
for(const kind of ['task','process'])test(`conflicting ${kind} identity fails the original session instead of silently deduplicating`,async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait(),task=config('original');
 f.client.onTaskCreated({taskId:109,terminalId:14,config:task});
 if(kind==='task')f.client.onTaskCreated({taskId:109,terminalId:14,config:config('different')});
 else {f.client.onDidStartTaskProcess({taskId:109,config:task,processId:801});f.client.onDidStartTaskProcess({taskId:109,config:task,processId:802});}
 await assert.rejects(f.restoration.wait(generation),/Conflicting (events|identity)/);assert.deepEqual([...f.ext.executions.keys()],[109]);assert.equal(f.trace.filter(row=>row==='start:original').length,1);
});
test('duplicate custom start during initial restoration invokes the original callback once',async t=>{
 const query=deferred(),f=fixture({query:()=>query.promise});t.after(f.close);let calls=0;
 f.ext.customExecutionFunctions.set('initial-custom',async()=>{calls++;return{};});const task=config('initial custom',{executionType:'customExecution',executionId:'initial-custom'}),barrier=f.restoration.wait();
 f.client.onTaskCreated({taskId:110,terminalId:15,config:task});f.client.onTaskCreated({taskId:110,terminalId:15,config:task});query.resolve([]);await barrier;
 assert.equal(calls,1);assert.deepEqual(f.trace,['pty attached','start:initial custom']);assert.deepEqual([...f.ext.executions.keys()],[110]);
});
test('a later barrier discovers an original running task when its start event was lost',async t=>{
 let visible=false;const f=fixture({query:()=>Promise.resolve(visible?[{taskId:111,config:config('lost start')}]:[])});t.after(f.close);
 const generation=await f.restoration.wait();assert.equal(f.ext.taskExecutions.length,0);visible=true;
 assert.equal(await f.restoration.wait(generation),generation);assert.deepEqual([...f.ext.executions.keys()],[111]);assert.equal(f.ext.taskExecutions[0].task.name,'lost start');
});
test('the real Go workflow refuses duplicate dispatch when a refreshed snapshot reveals the original task',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-restoration-live-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const runId='11111111-2222-4333-8444-555555555555',task=config('original Go run',{_scope:'file://'+root,command:join(root,'.ynx-go/build/program-'+runId),options:{cwd:root}});let visible=false,dispatches=0;
 const f=fixture({query:()=>Promise.resolve(visible?[{taskId:115,config:task}]:[])});t.after(f.close);await f.restoration.wait();
 const folder={uri:{scheme:'file',fsPath:root}},document={uri:{scheme:'file',fsPath:join(root,'main.go')},isDirty:false,isClosed:false,version:1};
 const api={workspace:{isTrusted:true,workspaceFolders:[folder],textDocuments:[document]},window:{activeTextEditor:{document}},commands:{executeCommand:(_id,expected)=>f.restoration.wait(expected)},tasks:{get taskExecutions(){return f.ext.taskExecutions;},registerTaskProvider(){return{dispose(){}};},executeTask(){dispatches++;throw Error('unexpected duplicate');}}};
 const {createGoTasks}=require('../../../native/ynx-go/src/go-tasks.cjs'),workflow=createGoTasks(api,{subscriptions:[]},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROJECT_ID:'00000000-0000-4000-8000-000000000001'});t.after(()=>workflow.dispose());
 visible=true;await assert.rejects(workflow.run(),/already running/);assert.equal(dispatches,0);assert.deepEqual([...f.ext.executions.keys()],[115]);
 visible=false;f.client.onTaskExit({taskId:115});await f.restoration.wait();assert.equal(workflow.status().running,false);assert.equal(dispatches,0);
});
test('the real EVM workflow refuses duplicate dispatch when task restoration finds the original',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-evm-restoration-live-')));t.after(()=>rm(root,{recursive:true,force:true}));await writeFile(join(root,'foundry.toml'),'');
 const task=config('original EVM build',{type:'ynx-evm',_source:'YNX',_scope:'file://'+root,ynxEvmRequest:'11111111-2222-4333-8444-555555555555',command:'forge',args:['build','--offline'],options:{cwd:root}});let visible=false,dispatches=0;
 const f=fixture({query:()=>Promise.resolve(visible?[{taskId:125,config:task}]:[])});t.after(f.close);await f.restoration.wait();
 const folder={uri:{scheme:'file',fsPath:root}},api={workspace:{isTrusted:true,workspaceFolders:[folder],textDocuments:[]},window:{},commands:{executeCommand:(_id,expected)=>f.restoration.wait(expected)},tasks:{get taskExecutions(){return f.ext.taskExecutions;},onDidEndTask:f.ext.onDidEndTask,executeTask(){dispatches++;throw Error('unexpected duplicate');}}};
 const {createEvmProject}=require('../../../native/ynx-tools/src/evm-project.cjs'),workflow=createEvmProject(api,{subscriptions:[]},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root});
 visible=true;await assert.rejects(workflow.build(),/existing EVM task/);assert.equal(dispatches,0);assert.deepEqual([...f.ext.executions.keys()],[125]);
});
test('the real EVM workflow stops a restored handle through original backend authority',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-evm-restored-stop-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const token='11111111-2222-4333-8444-555555555555',task=config('original EVM build',{type:'ynx-evm',_source:'YNX',_scope:'file://'+root,ynxEvmRequest:token,command:'forge',args:['build','--offline'],options:{cwd:root}});
 const f=fixture({query:()=>Promise.resolve([{taskId:126,config:task}])});t.after(f.close);await f.restoration.wait();let cancellations=0;
 const folder={uri:{scheme:'file',fsPath:root}},api={workspace:{isTrusted:true,workspaceFolders:[folder],textDocuments:[]},window:{},commands:{executeCommand:async(name,value)=>{if(name==='ynx.workbench.awaitTaskRestoration')return f.restoration.wait(value);assert.equal(name,'ynx.internal.evmTaskCancel');assert.equal(value,token);cancellations++;return{request:token,status:'requested'};}},tasks:{get taskExecutions(){return f.ext.taskExecutions;},onDidEndTask:f.ext.onDidEndTask}};
 const {createEvmProject}=require('../../../native/ynx-tools/src/evm-project.cjs'),workflow=createEvmProject(api,{subscriptions:[]},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root});
 assert.equal(await workflow.cancel(),true);assert.equal(cancellations,1);assert.deepEqual([...f.ext.executions.keys()],[126]);
});
test('the real C/C++ restoration guard blocks a task found after its start event was lost',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-cpp-restoration-live-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const task=config('original C++ build',{type:'cppbuild',_source:'YNX C/C++',_scope:'file://'+root,__ynxExecutionRequest:'11111111-2222-4333-8444-555555555555'});let visible=false;
 const f=fixture({query:()=>Promise.resolve(visible?[{taskId:121,config:task}]:[])});t.after(f.close);await f.restoration.wait();
 const api={commands:{executeCommand:(_id,expected)=>f.restoration.wait(expected)},tasks:{get taskExecutions(){return f.ext.taskExecutions;}}};
 const {createCppRestorationGuard}=require('../../../native/ynx-cpp/src/cpp-task-restoration.cjs'),guard=createCppRestorationGuard(api,root,new Set());
 visible=true;await assert.rejects(guard.verify(),/previous C\/C\+\+ task/);assert.deepEqual([...f.ext.executions.keys()],[121]);
 visible=false;f.client.onTaskExit({taskId:121});await guard.verify();assert.doesNotThrow(()=>guard.assertCurrent());assert.equal(f.ext.taskExecutions.length,0);
});
test('the real Go workflow does not dispatch when an earlier process exit has ambiguous identity',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-ambiguous-exit-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const task=config('ambiguous Go run',{_scope:'file://'+root,options:{cwd:root}});let visible=false,dispatches=0;const f=fixture({query:()=>Promise.resolve(visible?[{taskId:227,config:task}]:[])});t.after(f.close);await f.restoration.wait();
 const folder={uri:{scheme:'file',fsPath:root}},document={uri:{scheme:'file',fsPath:join(root,'main.go')},isDirty:false,isClosed:false,version:1};
 const api={workspace:{isTrusted:true,workspaceFolders:[folder],textDocuments:[document]},window:{activeTextEditor:{document}},commands:{executeCommand:(_id,expected)=>f.restoration.wait(expected)},tasks:{get taskExecutions(){return f.ext.taskExecutions;},registerTaskProvider(){return{dispose(){}};},executeTask(){dispatches++;throw Error('unexpected duplicate');}}};
 const {createGoTasks}=require('../../../native/ynx-go/src/go-tasks.cjs'),workflow=createGoTasks(api,{subscriptions:[]},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROJECT_ID:'00000000-0000-4000-8000-000000000001'});t.after(()=>workflow.dispose());
 f.client.onDidEndTaskProcess({taskId:227,code:0});await assert.rejects(workflow.run(),/process identity is unresolved/);assert.equal(dispatches,0);
});
test('a stale refreshed snapshot cannot revive a task ended while the query was pending',async t=>{
 const pending=deferred();let calls=0;const f=fixture({query:()=>++calls<=2?Promise.resolve([]):pending.promise});t.after(f.close);
 const generation=await f.restoration.wait(),barrier=f.restoration.wait(generation);await tick();f.client.onTaskExit({taskId:112});
 pending.resolve([{taskId:112,config:config('already ended')}]);assert.equal(await barrier,generation);assert.equal(f.ext.taskExecutions.length,0);
});
for(const identified of [false,true])test(`a later running snapshot cannot silently discard a completed ${identified?'identified':'unidentified'} task ID`,async t=>{
 let snapshot=[];const f=fixture({query:()=>Promise.resolve(snapshot)});t.after(f.close);const generation=await f.restoration.wait(),task=config('possibly reused task');
 if(identified)f.client.onTaskCreated({taskId:153,terminalId:8,config:task});f.client.onTaskExit({taskId:153});await f.restoration.wait(generation);
 snapshot=[{taskId:153,config:task}];await assert.rejects(f.restoration.wait(generation),/task identity is unresolved/i);assert.deepEqual(f.ext.taskExecutions,[]);
});
test('a refresh waits for an already queued task exit before classifying its snapshot',async t=>{
 let snapshot=[];const pty=deferred(),f=fixture({query:()=>Promise.resolve(snapshot)});t.after(f.close);const generation=await f.restoration.wait();
 f.ext.customExecutionFunctions.set('queued-end-custom',()=>pty.promise);const task=config('queued original',{executionType:'customExecution',executionId:'queued-end-custom'});
 f.client.onTaskCreated({taskId:154,terminalId:8,config:task});await tick();f.client.onTaskExit({taskId:154});snapshot=[{taskId:154,config:task}];
 const barrier=f.restoration.wait(generation);await tick();pty.resolve({});await assert.rejects(barrier,/task identity is unresolved/i);assert.deepEqual(f.ext.taskExecutions,[]);
});
test('absence from a later running snapshot never proves an original task ended',async t=>{
 let visible=true;const f=fixture({query:()=>Promise.resolve(visible?[{taskId:113,config:config('original running')}]:[])});t.after(f.close);
 const generation=await f.restoration.wait();visible=false;await f.restoration.wait(generation);assert.deepEqual([...f.ext.executions.keys()],[113]);
});
test('a refreshed task ID with different configuration cannot silently replace the original identity',async t=>{
 let task=config('original task');const f=fixture({query:()=>Promise.resolve([{taskId:116,config:task}])});t.after(f.close);
 const generation=await f.restoration.wait();task=config('different task');await assert.rejects(f.restoration.wait(generation),/Conflicting.*task/);
 assert.equal(f.ext.taskExecutions.length,1);assert.equal(f.ext.taskExecutions[0].task.name,'original task');
});
test('the same task configuration with reordered object keys remains the original identity',async t=>{
 const original=config('same task',{options:{cwd:'/project',env:{FIRST:'a',SECOND:'b'}}});let task=original;
 const f=fixture({query:()=>Promise.resolve([{taskId:118,config:task}])});t.after(f.close);const generation=await f.restoration.wait();
 task=Object.fromEntries(Object.entries(original).reverse());task.options={env:{SECOND:'b',FIRST:'a'},cwd:'/project'};
 assert.equal(await f.restoration.wait(generation),generation);assert.equal(f.ext.taskExecutions.length,1);assert.equal(f.ext.taskExecutions[0].task.name,'same task');
});
test('reordered keys in a repeated task event are deduplicated without rerunning it',async t=>{
 const f=fixture();t.after(f.close);const generation=await f.restoration.wait();let calls=0;
 f.ext.customExecutionFunctions.set('ordered-custom',async()=>{calls++;return{};});
 const task=config('ordered custom',{executionType:'customExecution',executionId:'ordered-custom',options:{cwd:'/project',env:{FIRST:'a',SECOND:'b'}}});
 const reordered=Object.fromEntries(Object.entries(task).reverse());reordered.options={env:{SECOND:'b',FIRST:'a'},cwd:'/project'};
 f.client.onTaskCreated({taskId:119,terminalId:16,config:task});f.client.onTaskCreated({taskId:119,terminalId:16,config:reordered});
 await f.restoration.wait(generation);assert.equal(calls,1);assert.deepEqual(f.trace,['pty attached','start:ordered custom']);
});
test('a changed argument order remains a conflicting original task identity',async t=>{
 let task=config('arguments',{args:['first','second']});const f=fixture({query:()=>Promise.resolve([{taskId:120,config:task}])});t.after(f.close);
 const generation=await f.restoration.wait();task=config('arguments',{args:['second','first']});await assert.rejects(f.restoration.wait(generation),/Conflicting identity/);assert.equal(f.ext.taskExecutions.length,1);
});
test('conflicting identities in the initial snapshot are rejected before handles are published',async t=>{
 const f=fixture({snapshot:[{taskId:117,config:config('first')},{taskId:117,config:config('different')}]});t.after(f.close);
 await assert.rejects(f.restoration.wait(),/Conflicting identity/);assert.equal(f.ext.taskExecutions.length,0);
});
test('a refreshed task ending during initialization is removed after its original acknowledgement',async t=>{
 const gate=deferred();let visible=false;const f=fixture({query:()=>Promise.resolve(visible?[{taskId:114,config:config('refresh then end')}]:[]),init:(_values,count)=>count===3?gate.promise:undefined});t.after(f.close);
 const generation=await f.restoration.wait();visible=true;const barrier=observe(f.restoration.wait(generation));await tick();await tick();assert.equal(barrier.settled,false);
 f.client.onTaskExit({taskId:114});gate.resolve();await barrier.promise;assert.equal(f.ext.taskExecutions.length,0);assert.deepEqual(f.trace,['end:refresh then end']);
});
test('a failed refreshed query retains the original failure and cannot return ready',async t=>{
 const failure=Error('original refresh unavailable');let calls=0;const f=fixture({query:()=>++calls<=2?Promise.resolve([]):Promise.reject(failure)});t.after(f.close);
 const generation=await f.restoration.wait();await assert.rejects(f.restoration.wait(generation),error=>error===failure);await assert.rejects(f.restoration.wait(generation),error=>error===failure);
});

test('normal owned frontend installs and registers restoration and original prebuild includes this regression', () => {
  const frontend = readFileSync(new URL('../../ynx-workbench/lib/frontend-module.js', import.meta.url), 'utf8');
  assert.match(frontend, /const taskRestoration\s*=\s*require\('\.\/task-restoration'\)/);
  assert.match(frontend, /taskRestoration\.install\(\)/);
  assert.match(frontend, /taskRestoration\.registerCommands\(registry\)/);
  const runtime = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(runtime.scripts.prebuild.split(/\s+/).includes('scripts/task-restoration.test.mjs'));
});
