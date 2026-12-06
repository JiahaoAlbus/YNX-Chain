import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { DebugSelectionContribution } = require('../../ynx-workbench/lib/debug-selection');
require('reflect-metadata');
const { CommandRegistry } = require('@theia/core/lib/common/command');
test('Go task reports an unverified result from the previous project',async()=>{
 const vm=require('node:vm'),{readFileSync}=require('node:fs'),registry=new CommandRegistry({getContributions:()=>[]}),warnings=[],extension={exports:{}};
 const detached={detached:true,inputUnverified:true,originalProject:'/old-project',observedExitCode:0},api={window:{showWarningMessage:message=>warnings.push(message),showErrorMessage:()=>{}},commands:{registerCommand:(id,execute)=>registry.registerCommand({id},{execute})}};
 vm.runInNewContext(readFileSync(require.resolve('../../../native/ynx-go/src/extension.cjs'),'utf8'),{module:extension,exports:extension.exports,process,require:name=>name==='vscode'?api:name==='./go-tasks.cjs'?{createGoTasks:()=>({build:async()=>detached,test:async()=>detached,run:async()=>detached})}:require(name)});extension.exports.activate({subscriptions:[]});
 for(const id of ['ynx.go.build','ynx.go.test','ynx.go.run']){assert.equal(await registry.executeCommand(id),detached);assert.match(warnings.at(-1),/previous project.*not verified/i);}
 assert.equal(warnings.length,3);
});
test('project toolbar cannot build a replacement Go workspace after command delay',async()=>{
 const vm=require('node:vm'),{readFileSync}=require('node:fs'),{WaitUntilEvent}=require('@theia/core/lib/common/event'),{WorkbenchControlsContribution}=require('../../ynx-workbench/lib/workbench-controls'),registry=new CommandRegistry({getContributions:()=>[]});
 const uri=value=>({scheme:'file',toString:()=>value}),first=uri('file:///project-a'),second=uri('file:///project-b'),workspace={tryGetRoots:()=>[{resource:first}]},api={workspace:{workspaceFolders:[{uri:first}]},window:{showErrorMessage(){}},commands:{registerCommand:(id,execute)=>registry.registerCommand({id},{execute})}},extension={exports:{}};let builds=0;
 vm.runInNewContext(readFileSync(require.resolve('../../../native/ynx-go/src/extension.cjs'),'utf8'),{module:extension,exports:extension.exports,process,require:name=>name==='vscode'?api:name==='./go-tasks.cjs'?{createGoTasks:()=>({build:async()=>{builds++;return{exitCode:0};}})}:require(name)});extension.exports.activate({subscriptions:[]});
 const controls={stopped:false,workspace,commands:registry,state:()=>({enabled:true}),translate:(_key,text)=>text,projectCommand:()=> 'ynx.go.build',run:WorkbenchControlsContribution.prototype.run};
 registry.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),listener=registry.onWillExecuteCommand(event=>{if(event.commandId==='ynx.go.build'){event.waitUntil(gate);entered();}});
 try{const pending=WorkbenchControlsContribution.prototype.runProject.call(controls,{id:'task:run:build'});await waiting;api.workspace.workspaceFolders=[{uri:second}];workspace.tryGetRoots=()=>[{resource:second}];release();await pending;assert.equal(builds,0);}finally{listener.dispose();release();}
});
test('Go project toolbar binds build and test to the selected workspace and preserves direct commands',async()=>{
 const vm=require('node:vm'),{readFileSync}=require('node:fs'),{WorkbenchControlsContribution}=require('../../ynx-workbench/lib/workbench-controls'),registry=new CommandRegistry({getContributions:()=>[]});
 const {URI}=require('vscode-uri'),TheiaURI=require('@theia/core/lib/common/uri').default,first=URI.file('/tmp/项目 #?/main'),second=URI.file('/tmp/其他项目'),workspace={tryGetRoots:()=>[{resource:new TheiaURI(first.toString())}]},messages=[],calls=[];
 const api={workspace:{workspaceFolders:[{uri:first}]},window:{showErrorMessage:message=>messages.push(message)},commands:{registerCommand:(id,execute)=>registry.registerCommand({id},{execute})}},extension={exports:{}};
 vm.runInNewContext(readFileSync(require.resolve('../../../native/ynx-go/src/extension.cjs'),'utf8'),{module:extension,exports:extension.exports,process,require:name=>name==='vscode'?api:name==='./go-tasks.cjs'?{createGoTasks:()=>({build:async()=>{calls.push('build');return{exitCode:0};},test:async()=>{calls.push('test');return{exitCode:0};}})}:require(name)});extension.exports.activate({subscriptions:[]});
 const controls={stopped:false,workspace,commands:registry,state:()=>({enabled:true}),translate:(_key,text)=>text,projectCommand:action=>action.id==='build'?'ynx.go.build':'ynx.go.test',run:WorkbenchControlsContribution.prototype.run};
 await WorkbenchControlsContribution.prototype.runProject.call(controls,{id:'build'});await WorkbenchControlsContribution.prototype.runProject.call(controls,{id:'test'});
 api.workspace.workspaceFolders=[{uri:second}];await WorkbenchControlsContribution.prototype.runProject.call(controls,{id:'test'});assert.match(messages.at(-1),/workspace changed/i);
 await registry.executeCommand('ynx.go.build');assert.deepEqual(calls,['build','test','build']);
});
test('toolbar run cannot select a different editor while its outer command waits',async()=>{
 const {WaitUntilEvent}=require('@theia/core/lib/common/event'),{WorkbenchControlsContribution}=require('../../ynx-workbench/lib/workbench-controls'),registry=new CommandRegistry({getContributions:()=>[]}),runs=[];
 registry.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};
 for(const id of ['ynx.js.runActive','ynx.ts.runActive'])registry.registerCommand({id},{execute:()=>runs.push(id)});
 const editor=(uri,languageId)=>({editor:{uri:{scheme:'file',toString:()=>uri},document:{languageId}}}),first=editor('file:///first.js','javascript'),second=editor('file:///second.ts','typescript'),editors={currentEditor:first};
 new DebugSelectionContribution(registry,editors,{}).registerCommands(registry);
 const controls={stopped:false,editors,commands:registry,state:()=>({enabled:true}),closeRunMenu(){},translate:(_key,text)=>text,run:WorkbenchControlsContribution.prototype.run};
 let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),listener=registry.onWillExecuteCommand(event=>{if(event.commandId==='ynx.workbench.runEditorFile'){event.waitUntil(gate);entered();}});
 try{const pending=WorkbenchControlsContribution.prototype.runEditor.call(controls,first);await waiting;editors.currentEditor=second;release();await assert.rejects(pending,/editor.*changed/i);assert.deepEqual(runs,[]);}finally{listener.dispose();release();}
});
test('toolbar run cannot adopt a replacement widget for the same file',async()=>{
 const {WaitUntilEvent}=require('@theia/core/lib/common/event'),{WorkbenchControlsContribution}=require('../../ynx-workbench/lib/workbench-controls'),registry=new CommandRegistry({getContributions:()=>[]}),runs=[];
 registry.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};registry.registerCommand({id:'ynx.js.runActive'},{execute:()=>runs.push('run')});
 const make=id=>({id,editor:{uri:{scheme:'file',toString:()=> 'file:///project/main.js'},document:{languageId:'javascript'}}}),first=make('first'),editors={currentEditor:first};new DebugSelectionContribution(registry,editors,{}).registerCommands(registry);
 const controls={stopped:false,editors,commands:registry,state:()=>({enabled:true}),closeRunMenu(){},translate:(_key,text)=>text,run:WorkbenchControlsContribution.prototype.run};
 let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),listener=registry.onWillExecuteCommand(event=>{if(event.commandId==='ynx.workbench.runEditorFile'){event.waitUntil(gate);entered();}});
 try{const pending=WorkbenchControlsContribution.prototype.runEditor.call(controls,first);await waiting;editors.currentEditor=make('replacement');release();await assert.rejects(pending,/editor.*changed/i);assert.deepEqual(runs,[]);}finally{listener.dispose();release();}
});
test('toolbar run cannot adopt a replacement document in the same widget',async()=>{
 const {WaitUntilEvent}=require('@theia/core/lib/common/event'),{WorkbenchControlsContribution}=require('../../ynx-workbench/lib/workbench-controls'),registry=new CommandRegistry({getContributions:()=>[]}),runs=[];
 registry.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};registry.registerCommand({id:'ynx.js.runActive'},{execute:()=>runs.push('run')});
 const widget={id:'editor',editor:{uri:{scheme:'file',toString:()=> 'file:///project/main.js'},document:{languageId:'javascript'}}},editors={currentEditor:widget};new DebugSelectionContribution(registry,editors,{}).registerCommands(registry);
 const controls={stopped:false,editors,commands:registry,state:()=>({enabled:true}),closeRunMenu(){},translate:(_key,text)=>text,run:WorkbenchControlsContribution.prototype.run};
 let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),listener=registry.onWillExecuteCommand(event=>{if(event.commandId==='ynx.workbench.runEditorFile'){event.waitUntil(gate);entered();}});
 try{const pending=WorkbenchControlsContribution.prototype.runEditor.call(controls,widget);await waiting;widget.editor.document={languageId:'javascript'};release();await assert.rejects(pending,/editor.*changed/i);assert.deepEqual(runs,[]);}finally{listener.dispose();release();}
});
test('toolbar run cannot dispatch after the workbench controls stop',async()=>{
 const {WaitUntilEvent}=require('@theia/core/lib/common/event'),{WorkbenchControlsContribution}=require('../../ynx-workbench/lib/workbench-controls'),registry=new CommandRegistry({getContributions:()=>[]}),runs=[];
 registry.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};registry.registerCommand({id:'ynx.js.runActive'},{execute:()=>runs.push('run')});
 const widget={id:'editor',editor:{uri:{scheme:'file',toString:()=> 'file:///project/main.js'},document:{languageId:'javascript'}}},editors={currentEditor:widget};new DebugSelectionContribution(registry,editors,{}).registerCommands(registry);
 const controls={stopped:false,editors,commands:registry,state:()=>({enabled:true}),closeRunMenu(){},translate:(_key,text)=>text,run:WorkbenchControlsContribution.prototype.run,disposables:[],widgets:[],nodes:[],discoveryWidgets:[],changed:{dispose(){}}};
 let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),listener=registry.onWillExecuteCommand(event=>{if(event.commandId==='ynx.workbench.runEditorFile'){event.waitUntil(gate);entered();}});
 try{const pending=WorkbenchControlsContribution.prototype.runEditor.call(controls,widget);await waiting;WorkbenchControlsContribution.prototype.dispose.call(controls);release();await assert.rejects(pending,/editor.*changed/i);assert.deepEqual(runs,[]);}finally{listener.dispose();release();}
});
test('a toolbar run intent cannot dispatch twice',async()=>{
 const intent=require('../../ynx-workbench/lib/toolbar-run-intent'),registry=new CommandRegistry({getContributions:()=>[]}),widget={editor:{uri:{scheme:'file',toString:()=> 'file:///project/main.js'},document:{languageId:'javascript'}}};let runs=0;
 registry.registerCommand({id:'ynx.js.runActive'},{execute:()=>++runs});new DebugSelectionContribution(registry,{currentEditor:widget},{}).registerCommands(registry);
 const id=intent.issue(widget);try{assert.equal(await registry.executeCommand('ynx.workbench.runEditorFile',{__ynxToolbarIntent:id}),1);await assert.rejects(registry.executeCommand('ynx.workbench.runEditorFile',{__ynxToolbarIntent:id}),/editor.*changed/i);assert.equal(runs,1);}finally{intent.release(id);}
});
test('Go project actions retain workspace identity across the actual Theia command RPC',{timeout:5000},async t=>{
 const vm=require('node:vm'),{readFileSync}=require('node:fs'),{RPCProtocolImpl}=require('@theia/plugin-ext/lib/common/rpc-protocol'),{MAIN_RPC_CONTEXT,PLUGIN_RPC_CONTEXT}=require('@theia/plugin-ext/lib/common/plugin-api-rpc'),{BasicChannel}=require('@theia/core/lib/common/message-rpc/channel'),{Uint8ArrayReadBuffer,Uint8ArrayWriteBuffer}=require('@theia/core/lib/common/message-rpc/uint8-array-message-buffer'),{CommandRegistryImpl}=require('@theia/plugin-ext/lib/plugin/command-registry'),{URI}=require('vscode-uri'),TheiaURI=require('@theia/core/lib/common/uri').default,{WaitUntilEvent}=require('@theia/core/lib/common/event'),{WorkbenchControlsContribution}=require('../../ynx-workbench/lib/workbench-controls');
 let left,right;const channel=receiver=>new BasicChannel(()=>{const writer=new Uint8ArrayWriteBuffer();writer.onCommit(bytes=>receiver().onMessageEmitter.fire(()=>new Uint8ArrayReadBuffer(bytes)));return writer;});left=channel(()=>right);right=channel(()=>left);
 const mainRpc=new RPCProtocolImpl(left),extRpc=new RPCProtocolImpl(right),registry=new CommandRegistry({getContributions:()=>[]}),contributions={registerCommand:command=>registry.registerCommand(command),registerCommandHandler:(id,execute)=>registry.registerHandler(id,{execute})};
 const source=readFileSync(require.resolve('@theia/plugin-ext/lib/main/browser/command-registry-main'),'utf8'),start=source.indexOf('    $registerHandler(id) {'),end=source.indexOf('    $unregisterHandler(id)',start),registerHandler=vm.runInNewContext(`({${source.slice(start,end).trim()}})`,{disposable_1:{Disposable:{create:dispose=>({dispose})}}}).$registerHandler;
 const main={handlers:new Map(),argumentProcessors:[],contributions,proxy:mainRpc.getProxy(MAIN_RPC_CONTEXT.COMMAND_REGISTRY_EXT),toDispose:{push(){}},$registerHandler:registerHandler,$registerCommand:command=>contributions.registerCommand(command),$unregisterHandler(){},$unregisterCommand(){}};mainRpc.set(PLUGIN_RPC_CONTEXT.COMMAND_REGISTRY_MAIN,main);
 const plugin=new CommandRegistryImpl(extRpc);extRpc.set(MAIN_RPC_CONTEXT.COMMAND_REGISTRY_EXT,plugin);
 const first=URI.file('/tmp/项目 #?'),second=URI.file('/tmp/other'),workspace={tryGetRoots:()=>[{resource:new TheiaURI(first.toString())}]},messages=[],calls=[],api={workspace:{workspaceFolders:[{uri:first}]},window:{showErrorMessage:message=>messages.push(message)},commands:{registerCommand:(id,execute)=>plugin.registerCommand({id},execute)}},extension={exports:{}};
 vm.runInNewContext(readFileSync(require.resolve('../../../native/ynx-go/src/extension.cjs'),'utf8'),{module:extension,exports:extension.exports,process,require:name=>name==='vscode'?api:name==='./go-tasks.cjs'?{createGoTasks:()=>({build:async()=>{calls.push('build');return{exitCode:0};},test:async()=>{calls.push('test');return{exitCode:0};}})}:require(name)});
 const subscriptions=[];extension.exports.activate({subscriptions});t.after(()=>{for(const subscription of subscriptions)subscription.dispose();mainRpc.dispose();extRpc.dispose();left.close();right.close();});
 for(let i=0;i<100&&(!registry.isEnabled('ynx.go.build')||!registry.isEnabled('ynx.go.test'));i++)await new Promise(resolve=>setImmediate(resolve));
 const controls={stopped:false,workspace,commands:registry,state:()=>({enabled:true}),translate:(_key,text)=>text,projectCommand:action=>action.id==='build'?'ynx.go.build':'ynx.go.test',run:WorkbenchControlsContribution.prototype.run};
 await WorkbenchControlsContribution.prototype.runProject.call(controls,{id:'build'});await WorkbenchControlsContribution.prototype.runProject.call(controls,{id:'test'});assert.deepEqual(calls,['build','test']);
 registry.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};
 for(const [action,id] of [['build','ynx.go.build'],['test','ynx.go.test']]){
  api.workspace.workspaceFolders=[{uri:first}];let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),listener=registry.onWillExecuteCommand(event=>{if(event.commandId===id){event.waitUntil(gate);entered();}});
  try{const pending=WorkbenchControlsContribution.prototype.runProject.call(controls,{id:action});await waiting;api.workspace.workspaceFolders=[{uri:second}];release();await pending;assert.deepEqual(calls,['build','test']);assert.match(messages.at(-1),/workspace changed/i);}finally{listener.dispose();release();}
 }
});
test('Go editor identity crosses the actual Theia command RPC to the extension',{timeout:5000},async t=>{
 const vm=require('node:vm'),{readFileSync}=require('node:fs'),{RPCProtocolImpl}=require('@theia/plugin-ext/lib/common/rpc-protocol'),{MAIN_RPC_CONTEXT,PLUGIN_RPC_CONTEXT}=require('@theia/plugin-ext/lib/common/plugin-api-rpc'),{BasicChannel}=require('@theia/core/lib/common/message-rpc/channel'),{Uint8ArrayReadBuffer,Uint8ArrayWriteBuffer}=require('@theia/core/lib/common/message-rpc/uint8-array-message-buffer'),{CommandRegistryImpl}=require('@theia/plugin-ext/lib/plugin/command-registry'),{URI}=require('vscode-uri'),TheiaURI=require('@theia/core/lib/common/uri').default,{WaitUntilEvent}=require('@theia/core/lib/common/event');
 let left,right;const channel=receiver=>new BasicChannel(()=>{const writer=new Uint8ArrayWriteBuffer();writer.onCommit(bytes=>receiver().onMessageEmitter.fire(()=>new Uint8ArrayReadBuffer(bytes)));return writer;});left=channel(()=>right);right=channel(()=>left);
 const mainRpc=new RPCProtocolImpl(left),extRpc=new RPCProtocolImpl(right),registry=new CommandRegistry({getContributions:()=>[]});
 const contributions={registerCommand:command=>registry.registerCommand(command),registerCommandHandler:(id,execute)=>registry.registerHandler(id,{execute})};
 const mainSource=readFileSync(require.resolve('@theia/plugin-ext/lib/main/browser/command-registry-main'),'utf8'),start=mainSource.indexOf('    $registerHandler(id) {'),end=mainSource.indexOf('    $unregisterHandler(id)',start);
 const registerHandler=vm.runInNewContext(`({${mainSource.slice(start,end).trim()}})`,{disposable_1:{Disposable:{create:dispose=>({dispose})}}}).$registerHandler;
 const main={handlers:new Map(),argumentProcessors:[],contributions,proxy:mainRpc.getProxy(MAIN_RPC_CONTEXT.COMMAND_REGISTRY_EXT),toDispose:{push(){}},$registerHandler:registerHandler,$registerCommand:command=>contributions.registerCommand(command),$unregisterHandler(){},$unregisterCommand(){}};mainRpc.set(PLUGIN_RPC_CONTEXT.COMMAND_REGISTRY_MAIN,main);
 const plugin=new CommandRegistryImpl(extRpc);extRpc.set(MAIN_RPC_CONTEXT.COMMAND_REGISTRY_EXT,plugin);
 const first=URI.file('/tmp/项目 #?.go'),second=URI.file('/tmp/other.go'),editors={currentEditor:{editor:{uri:new TheiaURI(first.toString()),document:{languageId:'go'}}}},window={activeTextEditor:{document:{uri:first}},showErrorMessage:()=>{}};let launches=0;const targets=[];
 const api={window,commands:{registerCommand:(id,execute)=>plugin.registerCommand({id},execute)}},extension={exports:{}};
 vm.runInNewContext(readFileSync(require.resolve('../../../native/ynx-go/src/extension.cjs'),'utf8'),{module:extension,exports:extension.exports,process,require:name=>name==='vscode'?api:name==='./go-tasks.cjs'?{createGoTasks:()=>({run:async options=>{targets.push(options?.currentFile);launches++;return true;}})}:require(name)});
 const subscriptions=[];extension.exports.activate({subscriptions});new DebugSelectionContribution(registry,editors,{}).registerCommands(registry);
 t.after(()=>{for(const subscription of subscriptions)subscription.dispose();mainRpc.dispose();extRpc.dispose();left.close();right.close();});
 for(let i=0;i<100&&!registry.isEnabled('ynx.go.run');i++)await new Promise(resolve=>setImmediate(resolve));
 assert.equal(await registry.executeCommand('ynx.workbench.runEditorFile'),true);assert.equal(launches,1);assert.deepEqual(targets,[true]);
 registry.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};
 let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),listener=registry.onWillExecuteCommand(event=>{if(event.commandId==='ynx.go.run'){event.waitUntil(gate);entered();}});
 try{const pending=registry.executeCommand('ynx.workbench.runEditorFile');await waiting;editors.currentEditor.editor.uri=new TheiaURI(second.toString());window.activeTextEditor.document.uri=second;release();assert.equal(await pending,false);assert.equal(launches,1);}finally{listener.dispose();release();}
});
test('Go current-file run does not start after the editor changes during command dispatch',async()=>{
 const vm=require('node:vm'),{readFileSync}=require('node:fs'),{WaitUntilEvent}=require('@theia/core/lib/common/event');
 const registry=new CommandRegistry({getContributions:()=>[]}),first={scheme:'file',toString:()=> 'file:///project/first.go'},second={scheme:'file',toString:()=> 'file:///project/second.go'};
 const editors={currentEditor:{editor:{uri:first,document:{languageId:'go'}}}},window={activeTextEditor:{document:{uri:first}},showErrorMessage:()=>{}};let launches=0;
 const api={window,commands:{registerCommand:(id,execute)=>registry.registerCommand({id},{execute})}},extension={exports:{}};
 const content=readFileSync(require.resolve('../../../native/ynx-go/src/extension.cjs'),'utf8');
 vm.runInNewContext(content,{module:extension,exports:extension.exports,process,require:name=>name==='vscode'?api:name==='./go-tasks.cjs'?{createGoTasks:()=>({run:async()=>{launches++;return true;}})}:require(name)});
 extension.exports.activate({subscriptions:[]});new DebugSelectionContribution(registry,editors,{}).registerCommands(registry);
 registry.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};
 let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve);
 const listener=registry.onWillExecuteCommand(event=>{if(event.commandId==='ynx.go.run'){event.waitUntil(gate);entered();}});
 try{
  const pending=registry.executeCommand('ynx.workbench.runEditorFile');await waiting;editors.currentEditor.editor.uri=second;window.activeTextEditor.document.uri=second;release();assert.equal(await pending,false);assert.equal(launches,0);
  listener.dispose();assert.equal(await registry.executeCommand('ynx.workbench.runEditorFile'),true);assert.equal(await registry.executeCommand('ynx.go.run'),true);assert.equal(launches,2);
 }finally{listener.dispose();release();}
});
test('selected debug configuration preserves and reports its original launch failure',async()=>{
 const {readFileSync}=require('node:fs'),vm=require('node:vm'),source=readFileSync(require.resolve('@theia/debug/lib/browser/debug-prefix-configuration'),'utf8'),start=source.indexOf('    runConfiguration(configurationOptions) {'),end=source.indexOf('\n    /**',start),pickStart=source.indexOf('    async getPicks(filter, token) {'),pickEnd=source.indexOf('\n    /**',pickStart),methods=source.slice(pickStart,pickEnd)+source.slice(start,end);
 const prototype=vm.runInNewContext(`(class { ${methods} }).prototype`,{debug_commands_1:{DebugCommands:{START:{id:'workbench.action.debug.start'}}},quick_input_service_1:{filterItems:items=>items}}),failure=Error('original start failed'),calls=[],messages=[];
 const selected={name:'project debug'},provider=Object.assign(Object.create(prototype),{debugConfigurationManager:{all:[selected],provideDynamicDebugConfigurations:async()=>({})},resolveRootFolderName:()=>'',commandRegistry:{executeCommand(id){calls.push(id);return Promise.reject(failure);}}});
 require('../../ynx-workbench/lib/debug-selection').installDebugPickReporting(prototype,message=>messages.push(message));const picks=await provider.getPicks('',{});assert.equal(picks.length,1);
 await assert.rejects(picks[0].execute(),error=>error===failure);await new Promise(resolve=>setImmediate(resolve));assert.equal(provider.debugConfigurationManager.current,selected);assert.deepEqual(calls,['workbench.action.debug.start']);assert.equal(messages.length,1);assert.match(messages[0],/could not be confirmed/i);
 provider.commandRegistry.executeCommand=id=>{calls.push(id);return Promise.resolve('started');};assert.equal(await picks[0].execute(),'started');assert.deepEqual(calls,['workbench.action.debug.start','workbench.action.debug.start']);assert.equal(messages.length,1);
});
test('a selected debug configuration remains bound while Theia command dispatch waits',async()=>{
 const {readFileSync}=require('node:fs'),vm=require('node:vm'),file=readFileSync(require.resolve('@theia/debug/lib/browser/debug-frontend-application-contribution'),'utf8'),start=file.indexOf('    async start(noDebug, debugSessionOptions) {'),end=file.indexOf('    async runTo(',start),method=file.slice(start,end);
 const Frontend=vm.runInNewContext(`(class { ${method} })`),{DebugSessionOptions}=require('@theia/debug/lib/browser/debug-session-options'),{installDebugPickReporting}=require('../../ynx-workbench/lib/debug-selection');
 const commands=new CommandRegistry({getContributions:()=>[]}),first={name:'first',configuration:{name:'first',type:'debugpy',request:'launch',program:'first.py'}},second={name:'second',configuration:{name:'second',type:'debugpy',request:'launch',program:'second.py'}},configurations={current:undefined},launched=[];
 const {WaitUntilEvent}=require('@theia/core/lib/common/event');commands.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};
 const frontend=Object.assign(new Frontend(),{configurations,manager:{async start(value){launched.push(value);}}});commands.registerCommand({id:'workbench.action.debug.start'},{execute:config=>frontend.start(false,DebugSessionOptions.is(config)?config:undefined)});
 let release,entered;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);const subscription=commands.onWillExecuteCommand(event=>{if(event.commandId==='workbench.action.debug.start'){event.waitUntil(gate);entered();}});
 const picker={runConfiguration(){}};installDebugPickReporting(picker,()=>{});const provider=Object.assign(Object.create(picker),{debugConfigurationManager:configurations,commandRegistry:commands});
 try{const pending=provider.runConfiguration(first);await started;configurations.current=second;release();await pending;assert.equal(launched.length,1);assert.equal(launched[0].configuration.program,'first.py');assert.equal(configurations.current,second);}finally{subscription.dispose();release?.();}
});
for (const debug of [false,true]) test(`workbench ${debug?'debug':'run'} retains its selected configuration while command dispatch waits`,async()=>{
 const {readFileSync}=require('node:fs'),vm=require('node:vm'),file=readFileSync(require.resolve('@theia/debug/lib/browser/debug-frontend-application-contribution'),'utf8'),start=file.indexOf('    async start(noDebug, debugSessionOptions) {'),end=file.indexOf('    async runTo(',start);
 const Frontend=vm.runInNewContext(`(class { ${file.slice(start,end)} })`),{DebugSessionOptions}=require('@theia/debug/lib/browser/debug-session-options'),{WaitUntilEvent}=require('@theia/core/lib/common/event');
 const registry=new CommandRegistry({getContributions:()=>[]}),first={name:'first',configuration:{name:'first',type:'debugpy',request:'launch',program:'first.py'}},second={name:'second',configuration:{name:'second',type:'debugpy',request:'launch',program:'second.py'}},configurations={current:first},launched=[];
 registry.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};
 const frontend=Object.assign(new Frontend(),{configurations,manager:{async start(value){launched.push(value);}}}),target=debug?'workbench.action.debug.start':'workbench.action.debug.run';
 registry.registerCommand({id:target},{execute:config=>frontend.start(!debug,DebugSessionOptions.is(config)?config:undefined)});
 new DebugSelectionContribution(registry,{},configurations).registerCommands(registry);
 let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve);
 const sub=registry.onWillExecuteCommand(event=>{if(event.commandId===target){event.waitUntil(gate);entered();}});
 try{const pending=registry.executeCommand(debug?'ynx.workbench.debugCurrentFile':'ynx.workbench.runCurrentFile');await waiting;configurations.current=second;release();await pending;assert.equal(launched.length,1);assert.equal(launched[0].configuration.program,'first.py');assert.equal(launched[0].configuration.noDebug,!debug);}finally{sub.dispose();release();}
});
for (const [entry,target,language] of [['ynx.workbench.runEditorFile','ynx.js.runActive','javascript'],['ynx.workbench.debugCurrentFile','ynx.js.debugActive','javascript'],['ynx.workbench.runEditorFile','ynx.ts.runActive','typescript'],['ynx.workbench.debugCurrentFile','ynx.ts.debugActive','typescript']]) test(`${entry} does not run a different ${language} editor after delayed command dispatch`,async()=>{
 const {WaitUntilEvent}=require('@theia/core/lib/common/event'),{createRunCommandHandler}=require('../../../native/ynx-tools/src/run-command-handler.cjs');
 const registry=new CommandRegistry({getContributions:()=>[]});registry.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};
 const editor=path=>({uri:{scheme:'file',toString:()=>`file://${path}`},document:{languageId:language}}),first=editor('/first.js'),second=editor('/second.js'),editors={currentEditor:{editor:first}},launched=[];
 const vscode={window:{activeTextEditor:{document:{uri:first.uri}},showErrorMessage(){}}};
 registry.registerCommand({id:target},{execute:createRunCommandHandler(vscode,async()=>{launched.push(vscode.window.activeTextEditor.document.uri.toString());},value=>value)});
 new DebugSelectionContribution(registry,editors,{}).registerCommands(registry);
 let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),subscription=registry.onWillExecuteCommand(event=>{if(event.commandId===target){event.waitUntil(gate);entered();}});
 try{const pending=registry.executeCommand(entry);await waiting;editors.currentEditor={editor:second};vscode.window.activeTextEditor={document:{uri:second.uri}};release();await assert.rejects(pending,/active file changed/i);assert.deepEqual(launched,[]);}finally{subscription.dispose();release();}
});
test('a matching real Theia and VS Code file URI admits the original run, including special characters',async()=>{
 const TheiaURI=require('@theia/core/lib/common/uri').default,{URI}=require('vscode-uri'),{createRunCommandHandler}=require('../../../native/ynx-tools/src/run-command-handler.cjs');
 const uri=URI.file('/tmp/项目 #?.js'),editors={currentEditor:{editor:{uri:new TheiaURI(uri.toString()),document:{languageId:'javascript'}}}},vscode={window:{activeTextEditor:{document:{uri}},showErrorMessage(){}}};
 const registry=new CommandRegistry({getContributions:()=>[]});let runs=0;registry.registerCommand({id:'ynx.js.runActive'},{execute:createRunCommandHandler(vscode,async()=>++runs,value=>value)});
 new DebugSelectionContribution(registry,editors,{}).registerCommands(registry);assert.equal(await registry.executeCommand('ynx.workbench.runEditorFile'),1);assert.equal(runs,1);
});
for(const [entry,target] of [['ynx.workbench.runEditorFile','ynx.cpp.runActive'],['ynx.workbench.debugCurrentFile','ynx.cpp.debugActive']])test(`${entry} does not run a different C++ editor after delayed command dispatch`,async()=>{
 const {WaitUntilEvent}=require('@theia/core/lib/common/event'),{createCppCommandHandler}=require('../../../native/ynx-cpp/src/cpp-command-handler.cjs');
 const registry=new CommandRegistry({getContributions:()=>[]});registry.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};
 const editor=path=>({uri:{scheme:'file',toString:()=>`file://${path}`},document:{languageId:'cpp'}}),first=editor('/first.cpp'),second=editor('/second.cpp'),editors={currentEditor:{editor:first}},messages=[],launched=[];
 const vscode={window:{activeTextEditor:{document:{uri:first.uri}},showErrorMessage:value=>messages.push(value)}};
 registry.registerCommand({id:target},{execute:createCppCommandHandler(vscode,async()=>{launched.push(true);return true;},value=>value)});new DebugSelectionContribution(registry,editors,{}).registerCommands(registry);
 let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),subscription=registry.onWillExecuteCommand(event=>{if(event.commandId===target){event.waitUntil(gate);entered();}});
 try{const pending=registry.executeCommand(entry);await waiting;editors.currentEditor={editor:second};vscode.window.activeTextEditor={document:{uri:second.uri}};release();assert.equal(await pending,false);assert.deepEqual(launched,[]);assert.match(messages[0],/active file changed/i);}finally{subscription.dispose();release();}
});
test('a matching C++ editor URI starts the original product command',async()=>{
 const TheiaURI=require('@theia/core/lib/common/uri').default,{URI}=require('vscode-uri'),{createCppCommandHandler}=require('../../../native/ynx-cpp/src/cpp-command-handler.cjs');
 const uri=URI.file('/tmp/项目 #?.cpp'),editors={currentEditor:{editor:{uri:new TheiaURI(uri.toString()),document:{languageId:'cpp'}}}},vscode={window:{activeTextEditor:{document:{uri}},showErrorMessage(){}}};
 const registry=new CommandRegistry({getContributions:()=>[]});let runs=0;registry.registerCommand({id:'ynx.cpp.runActive'},{execute:createCppCommandHandler(vscode,async()=>{runs++;return true;},value=>value)});
 new DebugSelectionContribution(registry,editors,{}).registerCommands(registry);assert.equal(await registry.executeCommand('ynx.workbench.runEditorFile'),true);assert.equal(runs,1);
});
for(const [entry,target] of [['ynx.workbench.runEditorFile','python.execInTerminal'],['ynx.workbench.debugCurrentFile','debugpy.debugInTerminal']])test(`${entry} sends the original Python URI through the Theia plugin command receiver`,async()=>{
 const TheiaURI=require('@theia/core/lib/common/uri').default,{URI}=require('vscode-uri'),{URI:PluginURI}=require('@theia/plugin-ext/lib/plugin/types-impl'),{CommandRegistryImpl}=require('@theia/plugin-ext/lib/plugin/command-registry'),{WaitUntilEvent}=require('@theia/core/lib/common/event');
 const plugin=new CommandRegistryImpl({getProxy:()=>({$registerCommand(){},$registerHandler(){},$unregisterCommand(){},$unregisterHandler(){}})}),seen=[];
 plugin.registerCommand({id:target},uri=>{seen.push(uri);return true;});
 const registry=new CommandRegistry({getContributions:()=>[]});registry.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};
 registry.registerCommand({id:target},{execute:arg=>plugin.$executeCommand(target,JSON.parse(JSON.stringify(arg)))});
 const makeEditor=path=>({uri:new TheiaURI(URI.file(path).toString()),document:{languageId:'python'}}),first=makeEditor('/tmp/项目 #?.py'),second=makeEditor('/tmp/other.py'),editors={currentEditor:{editor:first}};
 new DebugSelectionContribution(registry,editors,{}).registerCommands(registry);
 let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),subscription=registry.onWillExecuteCommand(event=>{if(event.commandId===target){event.waitUntil(gate);entered();}});
 try{const pending=registry.executeCommand(entry);await waiting;editors.currentEditor={editor:second};release();assert.equal(await pending,true);assert.equal(seen.length,1);assert.ok(seen[0] instanceof PluginURI);assert.equal(seen[0].fsPath,'/tmp/项目 #?.py');}finally{subscription.dispose();release();}
});
test('Python current-file commands refuse an unavailable or inconsistent file URI',()=>{
 const editors={currentEditor:{editor:{uri:{scheme:'file',toString:()=> 'file:///first.py'},document:{languageId:'python'}}}},calls=[],handlers=new Map(),contribution=new DebugSelectionContribution({executeCommand:(...args)=>calls.push(args),isEnabled:()=>true},editors,{});
 contribution.registerCommands({registerCommand:(command,handler)=>handlers.set(command.id,handler)});
 assert.throws(()=>handlers.get('ynx.workbench.runEditorFile').execute(),/identity is unavailable/);
 editors.currentEditor.editor.uri.codeUri=require('vscode-uri').URI.file('/other.py');
 assert.throws(()=>handlers.get('ynx.workbench.debugCurrentFile').execute(),/identity is unavailable/);assert.deepEqual(calls,[]);
});
test('selected compound and dynamic debug configurations retain their Theia launch options',async()=>{
 const {readFileSync}=require('node:fs'),vm=require('node:vm'),pickerSource=readFileSync(require.resolve('@theia/debug/lib/browser/debug-prefix-configuration'),'utf8'),pickStart=pickerSource.indexOf('    async getPicks(filter, token) {'),pickEnd=pickerSource.indexOf('\n    /**',pickStart),runStart=pickerSource.indexOf('    runConfiguration(configurationOptions) {'),runEnd=pickerSource.indexOf('\n    /**',runStart);
 const source=readFileSync(require.resolve('@theia/debug/lib/browser/debug-frontend-application-contribution'),'utf8'),start=source.indexOf('    async start(noDebug, debugSessionOptions) {'),end=source.indexOf('    async runTo(',start),Frontend=vm.runInNewContext(`(class { ${source.slice(start,end)} })`);
 const picker=vm.runInNewContext(`(class { ${pickerSource.slice(pickStart,pickEnd)} ${pickerSource.slice(runStart,runEnd)} }).prototype`,{quick_input_service_1:{filterItems:items=>items},debug_commands_1:{DebugCommands:{START:{id:'workbench.action.debug.start'}}}}),{DebugSessionOptions}=require('@theia/debug/lib/browser/debug-session-options');
 const folder='file:///workspace',compound={name:'Both',compound:{name:'Both',configurations:['One','Two']},workspaceFolderUri:folder},dynamic={name:'Generated',configuration:{name:'Generated',type:'debugpy',request:'launch',program:'app.py'},workspaceFolderUri:folder},configurations={current:undefined,all:[compound],provideDynamicDebugConfigurations:async()=>({python:[dynamic]})},launches=[];
 const frontend=Object.assign(new Frontend(),{configurations,manager:{async start(value){launches.push(value);}}}),commands=new CommandRegistry({getContributions:()=>[]});commands.registerCommand({id:'workbench.action.debug.start'},{execute:config=>frontend.start(false,DebugSessionOptions.is(config)?config:undefined)});require('../../ynx-workbench/lib/debug-selection').installDebugPickReporting(picker,()=>{});
 const provider=Object.assign(Object.create(picker),{debugConfigurationManager:configurations,resolveRootFolderName:()=>'',commandRegistry:commands}),picks=await provider.getPicks('',{});await picks.find(item=>item.label==='Both').execute();await picks.find(item=>item.label==='Generated').execute();
 assert.equal(launches.length,2);assert.equal(launches[0].compound,compound.compound);assert.equal(launches[0].workspaceFolderUri,folder);assert.equal(launches[1].providerType,'python');assert.equal(launches[1].workspaceFolderUri,folder);assert.equal(launches[1].configuration.program,'app.py');assert.equal(launches[1].configuration.noDebug,false);
});
test('debug picker failure reporting belongs to the active workbench lifecycle',async()=>{
 const {installDebugPickReporting}=require('../../ynx-workbench/lib/debug-selection'),prototype={runConfiguration(){}},oldMessages=[],newMessages=[];let rejectOld,rejectNew;
 const oldProvider=Object.assign(Object.create(prototype),{debugConfigurationManager:{},commandRegistry:{executeCommand:()=>new Promise((_,reject)=>rejectOld=reject)}}),newProvider=Object.assign(Object.create(prototype),{debugConfigurationManager:{},commandRegistry:{executeCommand:()=>new Promise((_,reject)=>rejectNew=reject)}});
 const retireOld=installDebugPickReporting(prototype,message=>oldMessages.push(message));const oldFailure=Error('old workbench failure'),oldResult=oldProvider.runConfiguration({name:'old'}).catch(error=>error);retireOld();
 const retireNew=installDebugPickReporting(prototype,message=>newMessages.push(message));retireOld();const newFailure=Error('new workbench failure'),newResult=newProvider.runConfiguration({name:'new'}).catch(error=>error);rejectOld(oldFailure);assert.equal(await oldResult,oldFailure);await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(oldMessages,[]);assert.deepEqual(newMessages,[]);
 rejectNew(newFailure);assert.equal(await newResult,newFailure);await new Promise(resolve=>setImmediate(resolve));assert.equal(newMessages.length,1);retireNew();
});
test('native run command preserves cancellation and original launch failure through its extension handler',async()=>{
 const {createRunCommandHandler}=require('../../../native/ynx-tools/src/run-command-handler.cjs');
 const {NativeWorkbenchCommands}=require('../../ynx-workbench/lib/native-workbench-commands');
 const registry=new CommandRegistry({getContributions:()=>[]}),messages=[],failure=Error('Original debugger refused launch');let action=async()=>false;
 const document={languageId:'javascript'},uri={scheme:'file',toString:()=> 'file:///main.js'};
 registry.registerCommand({id:'ynx.js.runActive'},{execute:createRunCommandHandler({window:{activeTextEditor:{document:{uri}},showErrorMessage:message=>{messages.push(message);return Promise.reject(Error('notification unavailable'));}}},()=>action(),value=>value)});
 new DebugSelectionContribution(registry,{currentEditor:{editor:{uri,document}}},{}).registerCommands(registry);
 const target={chrome:{webview:{}}},native=new NativeWorkbenchCommands(registry,target,'en',{getContext:async()=>({mode:'local',platform:'win32'})});await native.onStart();
 try{
  const id='fbcf6585-a642-40b7-bc06-57d8f7aff876';assert.equal((await target.__ynxWindowsWorkbenchCommand('workbench.action.debug.run',id)).accepted,false);
  action=async()=>{throw failure;};await assert.rejects(registry.executeCommand('ynx.workbench.runCurrentFile'),error=>error===failure);
  assert.equal((await target.__ynxWindowsWorkbenchCommand('workbench.action.debug.run',id)).accepted,false);assert.deepEqual(messages,[failure.message,failure.message]);
  action=async()=>true;assert.equal((await target.__ynxWindowsWorkbenchCommand('workbench.action.debug.run',id)).accepted,true);
 }finally{native.onStop();}
});
test('native C++ run reports an unsuccessful runner outcome',async()=>{
 const {NativeWorkbenchCommands}=require('../../ynx-workbench/lib/native-workbench-commands'),registry=new CommandRegistry({getContributions:()=>[]});
 const {createCppCommandHandler}=require('../../../native/ynx-cpp/src/cpp-command-handler.cjs');let notice;
 const uri={scheme:'file',toString:()=> 'file:///main.cpp'},document={languageId:'cpp'};
 registry.registerCommand({id:'ynx.cpp.runActive'},{execute:createCppCommandHandler({window:{activeTextEditor:{document:{uri}},showErrorMessage:message=>{notice=message;return new Promise(()=>{});}}},async()=>{throw Error('Original compile failure');},value=>value)});
 new DebugSelectionContribution(registry,{currentEditor:{editor:{uri,document}}},{}).registerCommands(registry);
 const target={chrome:{webview:{}}},native=new NativeWorkbenchCommands(registry,target,'en',{getContext:async()=>({mode:'local',platform:'win32'})});await native.onStart();
 try{assert.equal((await target.__ynxWindowsWorkbenchCommand('workbench.action.debug.run','fbcf6585-a642-40b7-bc06-57d8f7aff876')).accepted,false);assert.equal(notice,'Original compile failure');}finally{native.onStop();}
});
for(const result of [{cancelled:true},{unknown:true}])test(`native Go run does not accept ${Object.keys(result)[0]} as a confirmed start`,async()=>{
 const {NativeWorkbenchCommands}=require('../../ynx-workbench/lib/native-workbench-commands'),registry=new CommandRegistry({getContributions:()=>[]});
 registry.registerCommand({id:'ynx.go.run'},{execute:async()=>result});const uri={scheme:'file',toString:()=> 'file:///project/main.go'},document={languageId:'go'};
 new DebugSelectionContribution(registry,{currentEditor:{editor:{uri,document}}},{}).registerCommands(registry);
 const target={chrome:{webview:{}}},native=new NativeWorkbenchCommands(registry,target,'en',{getContext:async()=>({mode:'local',platform:'win32'})});await native.onStart();
 try{assert.equal((await target.__ynxWindowsWorkbenchCommand('workbench.action.debug.run','fbcf6585-a642-40b7-bc06-57d8f7aff876')).accepted,false);}finally{native.onStop();}
});
test('Theia debug command retains an ambiguous JavaScript launch after an early session exit',async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-js-routing-')));
 try {
  const file=join(root,'main.js');await writeFile(file,'console.log(42);\n');
  const uri=fsPath=>({scheme:'file',fsPath,toString:()=>require('vscode-uri').URI.file(fsPath).toString()}),document={uri:uri(file),languageId:'javascript',getText:()=> 'console.log(42);\n',save:async()=>true},folder={uri:uri(root)};
  let onStart,onEnd,dispatches=0;const warnings=[];
  const vscode={workspace:{isTrusted:true,getWorkspaceFolder:()=>folder},window:{activeTextEditor:{document},showWarningMessage:value=>warnings.push(value)},extensions:{getExtension:()=>({activate:async()=>{}})},debug:{
   onDidStartDebugSession:fn=>{onStart=fn;return{dispose(){}};},onDidTerminateDebugSession:fn=>{onEnd=fn;return{dispose(){}};},
   startDebugging:async(_folder,configuration)=>{dispatches++;const session={configuration};onStart(session);onEnd(session);return false;},
  }};
  const {createJsCurrentFile}=require('../../../native/ynx-tools/src/js-current-file.cjs');
  const launch=createJsCurrentFile(vscode,{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root},{subscriptions:[]});
  const registry=new CommandRegistry({getContributions:()=>[]});registry.registerCommand({id:'ynx.js.debugActive'},{execute:()=>launch(false)});
  new DebugSelectionContribution(registry,{currentEditor:{editor:{uri:document.uri,document}}},{}).registerCommands(registry);
  await assert.rejects(registry.executeCommand('ynx.workbench.debugCurrentFile'),/cancelled or failed/);
  await assert.rejects(registry.executeCommand('ynx.workbench.debugCurrentFile'),/unresolved/);
  assert.equal(dispatches,1);assert.match(warnings[0],/may still be running/);
 } finally {await rm(root,{recursive:true,force:true});}
});
test('real Theia document content is checked before launching the saved JavaScript',async()=>{
 const {DocumentDataExt}=require('@theia/plugin-ext/lib/plugin/document-data'),{URI}=require('@theia/core/shared/vscode-uri'),{spawn,spawnSync}=await import('node:child_process');
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-js-document-')));
 try{
  const file=join(root,'main.js'),content='console.log("Theia saved");\n';let replace=false,launches=0,output='';
  await writeFile(file,content);const proxy={$trySaveDocument:async()=>{await writeFile(file,content);if(replace){const external=spawnSync(process.execPath,['-e','require("node:fs").writeFileSync(process.argv[1],process.argv[2])',file,'console.log("other code");\n'],{encoding:'utf8'});assert.equal(external.status,0,external.stderr);}return true;}};
  const document=new DocumentDataExt(proxy,URI.file(file),['console.log("Theia saved");',''],'\n','javascript',1,false,'utf8').document,folder={uri:URI.file(root)};
  const vscode={workspace:{isTrusted:true,getWorkspaceFolder:()=>folder},window:{activeTextEditor:{document}},extensions:{getExtension:()=>({activate:async()=>{}})},debug:{startDebugging:async(_folder,configuration)=>{
   launches++;const child=spawn(process.execPath,[configuration.program],{cwd:configuration.cwd,stdio:['ignore','pipe','pipe']});child.stdout.on('data',chunk=>output+=chunk);const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});assert.equal(code,0);return true;
  }}};
  const {createJsCurrentFile}=require('../../../native/ynx-tools/src/js-current-file.cjs'),run=createJsCurrentFile(vscode,{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root},{subscriptions:[]});
  assert.equal(await run(true),true);assert.equal(output.trim(),'Theia saved');replace=true;await assert.rejects(run(true),/disk.*editor/i);assert.equal(launches,1);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('extension debug-view command reveals the existing debugger without toggling it closed or launching a session', async () => {
  const registry = new CommandRegistry({ getContributions: () => [] });
  const openings = [], widget = { id: 'debug' };
  const view = { openView: async options => { openings.push(options); return widget; } };
  new DebugSelectionContribution(registry, {}, {}, view).registerCommands(registry);
  for (let i = 0; i < 2; i++) assert.equal(await registry.executeCommand('workbench.view.debug'), widget);
  assert.deepEqual(openings, [{ activate: true }, { activate: true }]);
});
test('debug-view compatibility preserves an existing implementation and propagates actual open failures', async () => {
  const registry = new CommandRegistry({ getContributions: () => [] });
  registry.registerCommand({ id: 'workbench.view.debug' }, { execute: () => 'original' });
  new DebugSelectionContribution(registry, {}, {}, { openView: () => assert.fail('must retain original') }).registerCommands(registry);
  assert.equal(await registry.executeCommand('workbench.view.debug'), 'original');
  const failed = new CommandRegistry({ getContributions: () => [] });
  new DebugSelectionContribution(failed, {}, {}, { openView: async () => { throw Error('view unavailable'); } }).registerCommands(failed);
  await assert.rejects(failed.executeCommand('workbench.view.debug'), /view unavailable/);
});
test('current-file routing follows language and preserves explicit launch selections', () => {
  const editors = { currentEditor: { editor: { uri: { scheme: 'file', codeUri:require('vscode-uri').URI.file('/main.js'), toString:()=> 'file:///main.js' }, document: { languageId: 'javascript' } } } };
  const configurations = {};
  const called = [], handlers = new Map();
  const commands = { executeCommand: id => called.push(id), isEnabled: () => true };
  const contribution = new DebugSelectionContribution(commands, editors, configurations);
  contribution.registerCommands({ registerCommand: (command, handler) => handlers.set(command.id, handler) });
  for (const [language, run, debug] of [
    ['javascript', 'ynx.js.runActive', 'ynx.js.debugActive'], ['cpp', 'ynx.cpp.runActive', 'ynx.cpp.debugActive'],
    ['python', 'python.execInTerminal', 'debugpy.debugInTerminal'], ['typescript', 'ynx.ts.runActive', 'ynx.ts.debugActive'],
  ]) {
    editors.currentEditor.editor.document.languageId = language;
    handlers.get('ynx.workbench.runCurrentFile').execute(); handlers.get('ynx.workbench.debugCurrentFile').execute();
    assert.deepEqual(called.splice(0), [run, debug]);
  }
  configurations.current = { name: 'user configuration' };
  assert.equal(contribution.currentFileCommand(true), 'workbench.action.debug.start');
  assert.equal(contribution.currentFileCommand(false), 'workbench.action.debug.run');
  configurations.current = undefined; editors.currentEditor.editor.uri.scheme = 'debug';
  assert.equal(contribution.currentFileCommand(true), 'select.debug.configuration');
});
test('triangle current-editor route ignores selected launch configuration and refuses non-file or unsupported editors',()=>{
 const editors={currentEditor:{editor:{uri:{scheme:'file',codeUri:require('vscode-uri').URI.file('/main.go'),toString:()=> 'file:///main.go'},document:{languageId:'go'}}}},configurations={current:{name:'unrelated Node launch'}};
 const called=[],handlers=new Map();let enabled=true;
 const c=new DebugSelectionContribution({executeCommand:id=>called.push(id),isEnabled:()=>enabled},editors,configurations);
 c.registerCommands({registerCommand:(command,handler)=>handlers.set(command.id,handler)});
 const run=handlers.get('ynx.workbench.runEditorFile');assert.equal(run.isEnabled(),true);run.execute();
 assert.equal(called.pop(),'ynx.go.run');assert.equal(c.currentFileCommand(false),'workbench.action.debug.run');
 for(const [language,command] of [['javascript','ynx.js.runActive'],['cpp','ynx.cpp.runActive'],['python','python.execInTerminal'],['typescript','ynx.ts.runActive']]){
  editors.currentEditor.editor.document.languageId=language;run.execute();assert.equal(called.pop(),command);
 }
 enabled=false;assert.equal(run.isEnabled(),false);enabled=true;
 editors.currentEditor.editor.document.languageId='json';assert.equal(run.isEnabled(),false);assert.throws(()=>run.execute(),/No current-file runner/);
 editors.currentEditor.editor.document.languageId='javascript';editors.currentEditor.editor.uri.scheme='untitled';assert.equal(run.isEnabled(),false);
 editors.currentEditor=undefined;assert.equal(run.isEnabled(),false);assert.equal(called.length,0);
});
