import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile, mkdtemp, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
const require=createRequire(import.meta.url),{CommandRegistry}=require('@theia/core/lib/common/command');
const {NativeWorkbenchCommands}=require('../../ynx-workbench/lib/native-workbench-commands');
const {install,installSaveAll}=require('../../ynx-workbench/lib/native-save-confirmation');
const request='fbcf6585-a642-40b7-bc06-57d8f7aff876';
const mockCloseEvent=()=>({dispose(){}});
test('remote watch readiness waits for the original native acknowledgement',async()=>{
 require('reflect-metadata');const {RemoteFileSystemProvider}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
 const provider=new RemoteFileSystemProvider();let finish;provider.server={watch:()=>new Promise(resolve=>{finish=resolve;}),unwatch:async()=>{},onDidCloseConnection:mockCloseEvent};
 const handle=provider.watch({toString:()=> 'file:///project/main.py'},{recursive:false,excludes:[]});let settled=false;
 const ready=handle.ynxNativeWatchReady().then(value=>{settled=true;return value;});await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 finish({ynxNativeWatchReady:1});assert.equal(await ready,true);handle.dispose();provider.dispose();
});
test('remote watch readiness rejects old replies and a changed subscription',async()=>{
 require('reflect-metadata');const {RemoteFileSystemProvider}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
 const provider=new RemoteFileSystemProvider(),pending=[];provider.server={watch:()=>new Promise(resolve=>pending.push(resolve)),unwatch:async()=>{},onDidCloseConnection:mockCloseEvent};
 const handle=provider.watch({toString:()=> 'file:///project/main.py'},{recursive:false,excludes:[]});
 const old=handle.ynxNativeWatchReady();provider.reconnect();pending[0]({ynxNativeWatchReady:1});await assert.rejects(old,/retired|changed/);
 const current=handle.ynxNativeWatchReady();pending[1](undefined);await assert.rejects(current,/acknowledgement is unavailable/);
 handle.dispose();await assert.rejects(handle.ynxNativeWatchReady(),/retired/);provider.dispose();
});
test('remote watch readiness requires an observable connection lifecycle',async()=>{
 require('reflect-metadata');const {RemoteFileSystemProvider}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
 const provider=new RemoteFileSystemProvider();provider.server={watch:async()=>({ynxNativeWatchReady:1}),unwatch:async()=>{}};
 const handle=provider.watch({toString:()=> 'file:///project/main.py'},{recursive:false,excludes:[]});
 await assert.rejects(handle.ynxNativeWatchReady(),/connection lifecycle is unavailable/);handle.dispose();provider.dispose();
});
test('remote watch acknowledgement cannot cross a connection closure',async()=>{
 require('reflect-metadata');const {RemoteFileSystemProvider}=require('@theia/filesystem/lib/common/remote-file-system-provider'),{Emitter}=require('@theia/core/lib/common/event');
 require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
 const closed=new Emitter(),provider=new RemoteFileSystemProvider(),replies=[];provider.server={watch:()=>new Promise(resolve=>replies.push(resolve)),unwatch:async()=>{},onDidCloseConnection:closed.event};
 const handle=provider.watch({toString:()=> 'file:///project/main.py'},{recursive:false,excludes:[]}),old=handle.ynxNativeWatchReady();
 closed.fire();replies[0]({ynxNativeWatchReady:1});await assert.rejects(old,/retired/);
 provider.reconnect();const current=handle.ynxNativeWatchReady();replies[1]({ynxNativeWatchReady:1});assert.equal(await current,true);
 handle.dispose();provider.dispose();closed.dispose();
});
test('the actual Theia RPC proxy invalidates native watch readiness on channel close',async()=>{
 require('reflect-metadata');const {RemoteFileSystemProvider}=require('@theia/filesystem/lib/common/remote-file-system-provider'),{RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{Emitter}=require('@theia/core/lib/common/event');
 require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
 const factory=new RpcProxyFactory(undefined,channel=>({channel,onNotification(){},sendRequest:async()=>({ynxNativeWatchReady:1}),sendNotification(){}}));
 const first=new Emitter(),second=new Emitter(),server=factory.createProxy();factory.listen({onClose:first.event});await new Promise(resolve=>setImmediate(resolve));
 const provider=new RemoteFileSystemProvider();provider.server=server;const handle=provider.watch({toString:()=> 'file:///project/main.py'},{recursive:false,excludes:[]});
 assert.equal(await handle.ynxNativeWatchReady(),true);first.fire();assert.throws(()=>handle.ynxNativeWatchAttempt(),/connection was retired/);
 factory.listen({onClose:second.event});await new Promise(resolve=>setImmediate(resolve));provider.reconnect();assert.equal(await handle.ynxNativeWatchReady(),true);
 handle.dispose();provider.dispose();first.dispose();second.dispose();
});
test('actual local WebSocket disconnect invalidates and restores original watch readiness',{timeout:20000,skip:process.platform!=='darwin'},async t=>{
 require('reflect-metadata');const {createServer}=require('node:http'),{Server}=require('socket.io'),{io}=require('socket.io-client');
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{WebSocketChannel}=require('@theia/core/lib/common/messaging/web-socket-channel'),{FileSystemProviderServer,RemoteFileSystemProvider}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 const {DiskFileSystemProvider}=require('@theia/filesystem/lib/node/disk-file-system-provider'),{ParcelFileSystemWatcherService}=require('@theia/filesystem/lib/node/parcel-watcher/parcel-filesystem-service');
 const diskAdapter=require('../../ynx-workbench/lib/disk-file-watch-errors');diskAdapter.install(DiskFileSystemProvider.prototype);diskAdapter.installServer(FileSystemProviderServer.prototype);
 require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-watch-socket-'))),source=join(root,'source.py');await writeFile(source,'before\n');
 const http=createServer(),sockets=new Server(http),clients=[],backends=[];let watches=0,provider,handle;
 sockets.on('connection',socket=>{
  const service=require('../../ynx-workbench/lib/local-filesystem-watcher').requireNativeWatcherReadiness(new ParcelFileSystemWatcherService({parcelOptions:{backend:'kqueue'}}));
  const watch=service.watchFileChanges.bind(service);service.watchFileChanges=(...args)=>{watches++;return watch(...args);};
  const disk=new DiskFileSystemProvider();disk.watcher={setClient:client=>service.setClient(client),watchFileChanges:(uri,options)=>service.watchFileChanges(0,uri,options),unwatchFileChanges:id=>service.unwatchFileChanges(id),dispose(){}};disk.init();
  const target=new FileSystemProviderServer();target.provider=disk;target.init();const factory=new RpcProxyFactory(target);target.setClient(factory.createProxy());factory.listen(new WebSocketChannel(socket));
  socket.on('disconnect',()=>target.dispose());backends.push({service,target});
 });
 await new Promise((resolve,reject)=>{http.once('error',reject);http.listen(0,'127.0.0.1',resolve);});
 t.after(async()=>{handle?.dispose();provider?.dispose();for(const client of clients)client.disconnect();await new Promise(resolve=>sockets.close(resolve));for(const backend of backends){backend.target.dispose();for(const watcher of backend.service.watchers.values())await watcher._dispose();}await rm(root,{recursive:true,force:true});});
 const factory=new RpcProxyFactory(),server=factory.createProxy();provider=new RemoteFileSystemProvider();provider.server=server;provider.init();
 async function connect(){const client=io(`http://127.0.0.1:${http.address().port}`,{autoConnect:false,transports:['websocket'],reconnection:false});clients.push(client);const channel=new WebSocketChannel(client);
  const connected=new Promise((resolve,reject)=>{client.once('connect',resolve);client.once('connect_error',reject);});client.connect();await connected;
  const opened=new Promise(resolve=>{const listener=server.onDidOpenConnection(()=>{listener.dispose();resolve();});});factory.listen(channel);await opened;return client;}
 const first=await connect();await provider.ready;const URI=require('@theia/core/lib/common/uri').default;handle=provider.watch(new URI(require('node:url').pathToFileURL(source).href),{recursive:false,excludes:[]});
 async function changeAndObserve(text){let listener,timer;const observed=new Promise((resolve,reject)=>{listener=provider.onDidChangeFile(events=>{if(events.some(event=>event.resource.path.toString()===source))resolve();});timer=setTimeout(()=>reject(Error('Original watched file change was not delivered.')),4000);});
  try{await writeFile(source,text);await observed;}finally{listener.dispose();clearTimeout(timer);}}
 assert.equal(await handle.ynxNativeWatchReady(),true);assert.equal(watches,1);
 await changeAndObserve('first connection\n');
 const closed=new Promise(resolve=>{const listener=server.onDidCloseConnection(()=>{listener.dispose();resolve();});});first.disconnect();await closed;
 assert.throws(()=>handle.ynxNativeWatchAttempt(),/connection was retired/);await connect();
 assert.equal(await handle.ynxNativeWatchReady(),true);assert.equal(watches,2);await changeAndObserve('second connection\n');
});
test('remote file watch rejection reports the original live subscription error',async()=>{
 require('reflect-metadata');const {RemoteFileSystemProvider}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
 const provider=new RemoteFileSystemProvider(),failure=Error('controlled watch RPC failure'),response=Promise.reject(failure);response.catch(()=>{});
 provider.server={watch:()=>response,unwatch:async()=>{}};let errors=0;provider.onFileWatchError(()=>errors++);
 const resource={toString:()=> 'file:///project/main.py'},handle=provider.watch(resource,{recursive:false,excludes:[]});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(errors,1);handle.dispose();provider.dispose();
});
test('retired remote watch errors cannot poison a disposed or reconnected subscription',async()=>{
 require('reflect-metadata');const {RemoteFileSystemProvider}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
 const provider=new RemoteFileSystemProvider(),pending=[],calls=[];let errors=0;
 provider.server={watch:(...args)=>{calls.push(args);return new Promise((resolve,reject)=>pending.push({resolve,reject}));},unwatch:async()=>{}};provider.onFileWatchError(()=>errors++);
 const resource={toString:()=> 'file:///project/main.py'},options={recursive:false,excludes:[]},first=provider.watch(resource,options);
 provider.reconnect();assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);pending[0].reject(Error('retired connection'));await new Promise(resolve=>setImmediate(resolve));assert.equal(errors,0);
 pending[1].reject(Error('current connection'));await new Promise(resolve=>setImmediate(resolve));assert.equal(errors,1);
 first.dispose();const second=provider.watch(resource,options);second.dispose();pending[2].reject(Error('disposed subscription'));await new Promise(resolve=>setImmediate(resolve));assert.equal(errors,1);provider.dispose();
});
test('a synchronous remote watch failure cannot leave a phantom subscription',()=>{
 require('reflect-metadata');const {RemoteFileSystemProvider}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
 const provider=new RemoteFileSystemProvider(),failure=Error('watch RPC refused');let calls=0;
 provider.server={watch:()=>{calls++;throw failure;},unwatch:async()=>{}};
 assert.throws(()=>provider.watch({toString:()=> 'file:///project/main.py'},{recursive:false,excludes:[]}),error=>error===failure);
 assert.equal(provider.watchOptions.size,0);provider.reconnect();assert.equal(calls,1);provider.dispose();
});
test('a failed original local file watch marks the watcher unavailable',async()=>{
 const source=await readFile(require.resolve('@theia/filesystem/lib/browser/file-service'),'utf8');
 const start=source.indexOf('    watch(resource, options ='),end=source.indexOf('    /**',start);assert.ok(start>=0&&end>start);
 const Service=vm.runInNewContext(`(class FileService {${source.slice(start,end)}})`,{disposable_1:{Disposable:{create:dispose=>({dispose})}}});
 const expected=Error('watch failed');let logged;const reported=new Promise(resolve=>logged=resolve);
 Service.prototype.doWatch=async()=>{throw expected;};
 require('../../ynx-workbench/lib/native-save-confirmation').installFileWatchGuard(Service.prototype);
 const service=new Service();service.resolveWatcherExcludes=()=>[];service.logger={error:logged};service.watcherErrorHandler={watchHandlesExhausted:false,handleError(){this.watchHandlesExhausted=true;}};
 const disposable=service.watch({scheme:'file'},{recursive:false,excludes:[]});assert.equal(await reported,expected);assert.equal(service.watcherErrorHandler.watchHandlesExhausted,true);disposable.dispose();
});
test('the watcher guard preserves successful and non-file subscriptions',async()=>{
 class Service {async doWatch(resource){if(resource.fail)throw resource.fail;return resource.value;}}
 require('../../ynx-workbench/lib/native-save-confirmation').installFileWatchGuard(Service.prototype);
 const service=new Service();let errors=0;service.watcherErrorHandler={handleError(){errors++;}};
 const result={dispose(){}};assert.equal(await service.doWatch({scheme:'file',value:result}),result);
 const failure=Error('remote provider');await assert.rejects(service.doWatch({scheme:'remote',fail:failure}),error=>error===failure);assert.equal(errors,0);
});
async function debugFixture(widgets,canSaveAll,saveAll,getSaveable=widget=>widget.saveable) {
 const source=await readFile(require.resolve('@theia/debug/lib/browser/debug-session-manager'),'utf8'),a=source.indexOf('    async saveAll() {'),b=source.indexOf('    async start(optionsOrName)',a),c=source.indexOf('    async startConfiguration(options) {'),d=source.indexOf('    async startCompound(',c);
 assert.ok(a>=0&&b>a&&c>b&&d>c);
 let confirm=async()=>true;
 const Manager=vm.runInNewContext(`(class {${source.slice(a,b)} ${source.slice(c,d)}})`,{browser_1:{ConfirmDialog:class{open(){return confirm();}}},core_1:{nls:{localizeByDefault:x=>x,localize:(_key,x)=>x}},debug_service_1:{DebugError:{NotFound:{is:()=>false}}}});
 Manager.prototype.resolveConfiguration=async function(o){await this.onResolve?.();return o;};
 require('../../ynx-workbench/lib/native-save-confirmation').installDebugSaveAll?.(Manager.prototype,widget=>!!widget.dirty,getSaveable);
 const manager=new Manager(),notices=[];let launches=0;
 Object.assign(manager,{shell:{get widgets(){return [...widgets];},canSaveAll,saveAll},workspaceTrustService:{requestWorkspaceTrust:async()=>true},progressService:{withProgress:(_text,_area,fn)=>fn()},messageService:{warn:message=>notices.push(message),error:message=>notices.push(message)},logger:{error(){}},fireWillStartDebugSession:async()=>{},sessionConfigurationLabelProvider:{getLabel:()=> 'test'},sessions:[],runTask:async()=>true,debug:{createDebugSession:async()=>{launches++;return 'session';}},doStart:async()=> 'started'});
 return {manager,notices,launches:()=>launches,setConfirm:fn=>{confirm=fn;}};
}
async function compoundFixture(widget,configurations) {
 const source=await readFile(require.resolve('@theia/debug/lib/browser/debug-session-manager'),'utf8'),a=source.indexOf('    async saveAll() {'),b=source.indexOf('    async start(optionsOrName)',a),c=source.indexOf('    async startCompound(options) {'),d=source.indexOf('    getCompoundConfigurations(',c);
 const Manager=vm.runInNewContext(`(class {${source.slice(a,b)} ${source.slice(c,d)}})`,{core_1:{nls:{localizeByDefault:x=>x,localize:(_key,x)=>x}}});
 require('../../ynx-workbench/lib/native-save-confirmation').installDebugSaveAll(Manager.prototype,w=>!!w.dirty,w=>w.saveable);
 const manager=new Manager(),events=[],hooks={};
 Object.assign(manager,{shell:{get widgets(){return[widget];},canSaveAll:()=>widget.dirty,saveAll:async()=>{events.push('save');if(hooks.save)return hooks.save();widget.dirty=false;}},workspaceTrustService:{requestWorkspaceTrust:async()=>true},messageService:{warn:message=>events.push(message),error(){}},logger:{error(){}},getCompoundConfigurations:()=>configurations,runTask:async()=>{events.push(widget.dirty?'task-dirty':'task-clean');if(hooks.task)return hooks.task();return true;},startConfiguration:async()=>{events.push('start');return true;}});
 return {manager,events,hooks};
}
test('compound prelaunch receives saved sources before its task starts',async()=>{
 const widget={dirty:true},f=await compoundFixture(widget,[{configuration:{type:'python',request:'launch'}}]);
 assert.equal(await f.manager.startCompound({compound:{preLaunchTask:'build'}}),true);assert.deepEqual(f.events,['save','task-clean','start']);
});
test('a failed compound save never dispatches its prelaunch task',async()=>{
 const widget={dirty:true},f=await compoundFixture(widget,[{configuration:{type:'python',request:'launch'}}]);f.hooks.save=async()=>{};
 assert.equal(await f.manager.startCompound({compound:{preLaunchTask:'build'}}),undefined);assert.equal(f.events.includes('task-dirty'),false);assert.equal(f.events.includes('start'),false);assert.equal(widget.dirty,true);
});
test('compound prelaunch preserves explicitly suppressed saves',async()=>{
 const widget={dirty:true},f=await compoundFixture(widget,[{configuration:{type:'python',request:'launch',suppressSaveBeforeStart:true}}]);
 assert.equal(await f.manager.startCompound({compound:{preLaunchTask:'build'}}),true);assert.deepEqual(f.events,['task-dirty','start']);assert.equal(widget.dirty,true);
});
test('compound prelaunch cannot launch after an editor changes and is saved during the task',async()=>{
 const listeners=new Set(),widget={dirty:false,saveable:{onContentChanged(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}}},f=await compoundFixture(widget,[{configuration:{type:'python',request:'launch'}}]);
 f.hooks.task=async()=>{for(const notify of listeners)notify();widget.dirty=false;return true;};
 assert.equal(await f.manager.startCompound({compound:{preLaunchTask:'build'}}),undefined);assert.equal(f.events.includes('start'),false);assert.equal(listeners.size,0);
});
test('compound prelaunch and actual child startup preserve both session targets',async()=>{
 const source=await readFile(require.resolve('@theia/debug/lib/browser/debug-session-manager'),'utf8'),a=source.indexOf('    async saveAll() {'),b=source.indexOf('    async start(optionsOrName)',a),c=source.indexOf('    async startConfiguration(options) {'),d=source.indexOf('    async startCompound(',c),e=source.indexOf('    getCompoundConfigurations(',d);
 const Manager=vm.runInNewContext(`(class {${source.slice(a,b)} ${source.slice(c,d)} ${source.slice(d,e)}})`,{core_1:{nls:{localizeByDefault:x=>x,localize:(_key,x)=>x}},debug_service_1:{DebugError:{NotFound:{is:()=>false}}}});
 Manager.prototype.resolveConfiguration=async options=>options;
 require('../../ynx-workbench/lib/native-save-confirmation').installDebugSaveAll(Manager.prototype,w=>!!w.dirty,w=>w.saveable);
 const listeners=new Set(),widget={dirty:true,saveable:{onContentChanged(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}}},manager=new Manager(),events=[],configs=['one','two'].map(name=>({configuration:{type:'python',request:'launch',name}}));
 Object.assign(manager,{shell:{get widgets(){return[widget];},canSaveAll:()=>widget.dirty,saveAll:async()=>{events.push('save');widget.dirty=false;}},workspaceTrustService:{requestWorkspaceTrust:async()=>true},progressService:{withProgress:(_text,_area,fn)=>fn()},messageService:{warn:message=>events.push(message),error:message=>events.push(message)},logger:{error(){}},getCompoundConfigurations:()=>configs,fireWillStartDebugSession:async()=>{},sessionConfigurationLabelProvider:{getLabel:options=>options.configuration.name},sessions:[],runTask:async(_folder,name)=>{if(name)events.push('task:'+name);return true;},debug:{createDebugSession:async configuration=>{events.push('launch:'+configuration.name);return configuration.name;}},doStart:async id=>({id})});
 assert.equal(await manager.startCompound({compound:{preLaunchTask:'build'}}),true);assert.deepEqual(events,['save','task:build','launch:one','launch:two']);assert.equal(listeners.size,0);
});
test('mixed compound cannot start a late child after the shared prelaunch input changes',async()=>{
 const source=await readFile(require.resolve('@theia/debug/lib/browser/debug-session-manager'),'utf8'),a=source.indexOf('    async saveAll() {'),b=source.indexOf('    async start(optionsOrName)',a),c=source.indexOf('    async startConfiguration(options) {'),d=source.indexOf('    async startCompound(',c),e=source.indexOf('    getCompoundConfigurations(',d);
 const Manager=vm.runInNewContext(`(class {${source.slice(a,b)} ${source.slice(c,d)} ${source.slice(d,e)}})`,{core_1:{nls:{localizeByDefault:x=>x,localize:(_key,x)=>x}},debug_service_1:{DebugError:{NotFound:{is:()=>false}}}});
 let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve);
 Manager.prototype.resolveConfiguration=async options=>{if(options.configuration.name==='late'){entered();await gate;}return options;};
 require('../../ynx-workbench/lib/native-save-confirmation').installDebugSaveAll(Manager.prototype,w=>!!w.dirty,w=>w.saveable);
 const listeners=new Set(),widget={dirty:false,saveable:{onContentChanged(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}}},manager=new Manager(),launched=[],configs=[{configuration:{type:'python',request:'launch',name:'normal'}},{configuration:{type:'python',request:'launch',name:'late',suppressSaveBeforeStart:true}}];
 Object.assign(manager,{shell:{get widgets(){return[widget];},canSaveAll:()=>false},workspaceTrustService:{requestWorkspaceTrust:async()=>true},progressService:{withProgress:(_text,_area,fn)=>fn()},messageService:{warn(){},error(){}},logger:{error(){}},getCompoundConfigurations:()=>configs,fireWillStartDebugSession:async()=>{},sessionConfigurationLabelProvider:{getLabel:options=>options.configuration.name},sessions:[],runTask:async()=>true,debug:{createDebugSession:async configuration=>{launched.push(configuration.name);return configuration.name;}},doStart:async id=>({id})});
 const pending=manager.startCompound({compound:{preLaunchTask:'build'}});await waiting;for(const notify of listeners)notify();widget.dirty=false;release();
 assert.equal(await pending,false);assert.equal(launched.includes('late'),false);assert.equal(listeners.size,0);
});
test('an edit saved while confirming a duplicate debug session prevents startup',async()=>{
 const listeners=new Set(),widget={dirty:false,saveable:{onContentChanged(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}}},f=await debugFixture([widget],()=>false,()=>assert.fail('No save required.'));
 f.manager.sessions=[{options:{}}];f.setConfirm(async()=>{for(const notify of listeners)notify();widget.dirty=false;return true;});
 assert.equal(await f.manager.startConfiguration({startedByUser:true,configuration:{type:'python',request:'launch'}}),undefined);assert.equal(f.launches(),0);assert.equal(f.notices.length,1);assert.equal(listeners.size,0);
});
test('concurrent duplicate-session confirmations retain independent observations',async()=>{
 const listeners=new Set(),widget={dirty:false,saveable:{onContentChanged(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}}},f=await debugFixture([widget],()=>false,()=>assert.fail('No save required.')),gates=[];
 f.manager.sessions=[{options:{}}];f.setConfirm(()=>new Promise(resolve=>gates.push(resolve)));
 const first=f.manager.startConfiguration({startedByUser:true,configuration:{type:'python',request:'launch'}}),second=f.manager.startConfiguration({startedByUser:true,configuration:{type:'python',request:'launch'}});
 for(let i=0;i<30&&gates.length<2;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(gates.length,2);assert.equal(listeners.size,2);
 gates[0](true);assert.equal(await first,'started');assert.equal(listeners.size,1);gates[1](true);assert.equal(await second,'started');assert.equal(f.launches(),2);assert.equal(listeners.size,0);assert.deepEqual(f.notices,[]);
});
test('declining a duplicate debug session releases its editor observations',async()=>{
 const listeners=new Set(),widget={dirty:false,saveable:{onContentChanged(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}}},f=await debugFixture([widget],()=>false,()=>assert.fail('No save required.'));
 f.manager.sessions=[{options:{}}];f.setConfirm(async()=>false);
 assert.equal(await f.manager.startConfiguration({startedByUser:true,configuration:{type:'python',request:'launch'}}),undefined);assert.equal(f.launches(),0);assert.equal(listeners.size,0);
});
test('an edit after debug save but before configuration resolution prevents startup',async()=>{
 const widget={dirty:true},f=await debugFixture([widget],()=>true,async()=>{widget.dirty=false;});
 f.manager.fireWillStartDebugSession=async()=>{widget.dirty=true;};
 assert.equal(await f.manager.startConfiguration({configuration:{type:'python',request:'launch'}}),undefined);assert.equal(f.launches(),0);assert.equal(widget.dirty,true);assert.equal(f.notices.length,1);
});
test('an edit during asynchronous debug configuration resolution prevents startup',async()=>{
 const widget={dirty:false},f=await debugFixture([widget],()=>false,()=>assert.fail('No save required.'));let release,entered;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);f.manager.onResolve=async()=>{entered();await gate;};
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch'}});await started;widget.dirty=true;release();
 assert.equal(await pending,undefined);assert.equal(f.launches(),0);assert.equal(f.notices.length,1);
});
test('an editor changed and saved during debug configuration resolution prevents startup',async()=>{
 const listeners=new Set(),widget={dirty:false,saveable:{onContentChanged(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}}},f=await debugFixture([widget],()=>false,()=>assert.fail('No save required.'));let release,entered;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);f.manager.onResolve=async()=>{entered();await gate;};
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch'}});await started;for(const listener of listeners)listener();widget.dirty=false;release();
 assert.equal(await pending,undefined);assert.equal(f.launches(),0);assert.equal(f.notices.length,1);assert.equal(listeners.size,0);
});
test('the retained Theia saveable change event blocks stale debug configuration',async()=>{
 const source=await readFile(require.resolve('@theia/core/lib/browser/saveable'),'utf8'),start=source.indexOf('    function isSource(arg) {'),marker='    Saveable.get = get;',end=source.indexOf(marker,start)+marker.length;
 const getSaveable=vm.runInNewContext(`(()=>{const Saveable={};${source.slice(start,end)};return Saveable.get;})()`,{common_1:{isObject:value=>value!==null&&typeof value==='object'}}),{Emitter}=require('@theia/core/lib/common/event'),events=new Emitter(),widget={dirty:false,saveable:{dirty:false,onDirtyChanged:()=>({dispose(){}}),onContentChanged:events.event}},f=await debugFixture([widget],()=>false,()=>assert.fail('No save required.'),getSaveable);
 try{f.manager.onResolve=async()=>events.fire();assert.equal(await f.manager.startConfiguration({configuration:{type:'python',request:'launch'}}),undefined);assert.equal(f.launches(),0);assert.equal(f.notices.length,1);}finally{events.dispose();}
});
test('an editor opened and changed during debug configuration resolution is observed and released',async()=>{
 const widgets=[{dirty:false}],listeners=new Set(),f=await debugFixture(widgets,()=>false,()=>assert.fail('No save required.'));let added;
 f.manager.shell.onDidAddWidget=fn=>{added=fn;return{dispose(){added=undefined;}};};
 f.manager.onResolve=async()=>{const widget={dirty:false,saveable:{onContentChanged(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}}};widgets.push(widget);added(widget);for(const listener of listeners)listener();widgets.pop();};
 assert.equal(await f.manager.startConfiguration({configuration:{type:'python',request:'launch'}}),undefined);assert.equal(f.launches(),0);assert.equal(f.notices.length,1);assert.equal(listeners.size,0);assert.equal(added,undefined);
});
for(const flag of ['suppressSaveBeforeStart','parentSessionId'])test(`debug retains the explicit ${flag} save behavior`,async()=>{
 const widget={dirty:true},f=await debugFixture([widget],()=>true,()=>assert.fail('Explicit configuration skips this save.'));
 assert.equal(await f.manager.startConfiguration({configuration:{type:'python',request:'launch',[flag]:flag==='parentSessionId'?'parent':true}}),'started');assert.equal(f.launches(),1);assert.equal(widget.dirty,true);assert.deepEqual(f.notices,[]);
});
test('debug start refuses unsaved editor content even when the shell reports no saveable items',async()=>{
 const widget={dirty:true},f=await debugFixture([widget],()=>false,()=>assert.fail('No save is available'));
 assert.equal(await f.manager.startConfiguration({configuration:{type:'python',request:'launch'}}),undefined);assert.equal(f.launches(),0);assert.equal(widget.dirty,true);assert.equal(f.notices.length,1);
});
test('debug start continues after an ordinary confirmed save',async()=>{
 const widget={dirty:true},f=await debugFixture([widget],()=>true,async()=>{widget.dirty=false;});
 assert.equal(await f.manager.startConfiguration({configuration:{type:'python',request:'launch'}}),'started');assert.equal(f.launches(),1);assert.deepEqual(f.notices,[]);
});
test('debug start retains dirty editors removed or added during the original save',async()=>{
 const old={dirty:true},widgets=[old],f=await debugFixture(widgets,()=>true,async()=>{widgets.splice(0,1,{dirty:true});});
 assert.equal(await f.manager.startConfiguration({configuration:{type:'python',request:'launch'}}),undefined);assert.equal(f.launches(),0);assert.equal(f.notices.length,1);
});
test('debug save failure is not repeated or treated as success',async()=>{
 const widget={dirty:true};let calls=0;const f=await debugFixture([widget],()=>true,async()=>{calls++;throw Error('original save failed');});
 assert.equal(await f.manager.startConfiguration({configuration:{type:'python',request:'launch'}}),undefined);assert.equal(f.launches(),0);assert.equal(calls,1);assert.equal(f.notices.length,1);
});
async function prelaunchFixture(widget,t,options={}) {
 const source=await readFile(require.resolve('@theia/debug/lib/browser/debug-session-manager'),'utf8'),a=source.indexOf('    async saveAll() {'),b=source.indexOf('    async start(optionsOrName)',a),c=source.indexOf('    async startConfiguration(options) {'),d=source.indexOf('    async startCompound(',c),e=source.indexOf('    async runTask(workspaceFolderUri, taskName, checkErrors) {'),f=source.indexOf('    async doPostTaskAction(',e);
 assert.ok(a>=0&&b>a&&c>b&&d>c&&e>d&&f>e);
 const Manager=vm.runInNewContext(`(class {${source.slice(a,b)} ${source.slice(c,d)} ${source.slice(e,f)}})`,{core_1:{nls:{localizeByDefault:x=>x,localize:(_key,x)=>x}},debug_service_1:{DebugError:{NotFound:{is:()=>false}}},task_service_1:{TaskEndedTypes:{TaskExited:1,BackgroundTaskEnded:2}}});
 const adapter=require('../../ynx-workbench/lib/native-save-confirmation');adapter.installDebugSaveAll(Manager.prototype,w=>!!w.dirty);adapter.installDebugTaskGuard?.(Manager.prototype,w=>!!w.dirty,w=>w.saveable);
 const manager=new Manager(),notices=[],widgets=[widget],added=new Set(),fileListeners=new Set();let child,started,launches=0,excludes=[];const taskStarted=new Promise(resolve=>started=resolve);
 t.after(()=>{if(child && child.exitCode===null && child.signalCode===null)child.kill();});
 const taskService={startUserAction:()=>1,runWorkspaceTask:async()=>{child=spawn(process.execPath,['-e','process.stdin.resume();process.stdin.once("data",()=>process.exit(0))'],{stdio:['pipe','ignore','pipe']});started();return{taskId:1};},getExitCode:()=>new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);}),isBackgroundTaskEnded:()=>new Promise(()=>{})};
 Object.assign(manager,{shell:{get widgets(){return[...widgets];},canSaveAll:()=>false,onDidAddWidget(fn){added.add(fn);return{dispose(){added.delete(fn);}};}},taskService,workspaceTrustService:{requestWorkspaceTrust:async()=>true},progressService:{withProgress:(_text,_area,fn)=>fn()},messageService:{warn:message=>notices.push(message),error:message=>notices.push(message)},logger:{error(){}},fireWillStartDebugSession:async()=>{},resolveConfiguration:async o=>o,sessionConfigurationLabelProvider:{getLabel:()=> 'test'},sessions:[],debug:{createDebugSession:async()=>{launches++;return 'session';}},doStart:async()=> 'started'});
 require('reflect-metadata');const {FileSystemWatcherErrorHandler}=require('@theia/filesystem/lib/browser/filesystem-watcher-error-handler'),watcherErrorHandler=new FileSystemWatcherErrorHandler();watcherErrorHandler.messageService={warn:async()=>{}};watcherErrorHandler.isElectron=()=>false;
 const releaseFiles=adapter.bindDebugFileChanges?.(manager,{watcherErrorHandler,resolveWatcherExcludes:()=>excludes,onDidFilesChange(fn){fileListeners.add(fn);return{dispose(){fileListeners.delete(fn);}};},...options.fileService},options.context);t.after(()=>releaseFiles?.());
 return {manager,taskStarted,finish:()=>child.stdin.end('done'),add(widget){widgets.push(widget);for(const fn of [...added])fn(widget);},remove(widget){widgets.splice(widgets.indexOf(widget),1);},filesChanged(event){for(const fn of [...fileListeners])fn(event);},setExcludes(value){excludes=value;},watcherError:()=>watcherErrorHandler.handleError(),retireFiles:()=>releaseFiles?.(),fileListeners:()=>fileListeners.size,addedListeners:()=>added.size,notices,launches:()=>launches};
}
test('macOS debug waits for the original file watch acknowledgement before prelaunch',{timeout:5000},async t=>{
 require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{RemoteFileSystemProvider}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
 const uri=new URI('file:///project/main.py'),remote=new RemoteFileSystemProvider();let acknowledge;
 remote.server={watch:()=>new Promise(resolve=>{acknowledge=resolve;}),unwatch:async()=>{},onDidCloseConnection:mockCloseEvent};
 const handle=remote.watch(uri,{recursive:false,excludes:[]}),entry={resource:uri,options:{recursive:false,excludes:[]},realWatcher:handle,provider:remote};
 t.after(()=>{handle.dispose();remote.dispose();});
 const fileService={activeWatchers:new Map([['watch',entry]]),withProvider:async()=>remote,toWatchKey:()=> 'watch',doWatch:async()=>({dispose(){}})};
 const context={getContext:async()=>({mode:'local',platform:'darwin',workspace:'/project',workspaceUri:'file:///project',projectId:'project',instanceId:'instance'})};
 const f=await prelaunchFixture({dirty:false,editor:{uri}},t,{fileService,context});let dispatched=false;void f.taskStarted.then(()=>{dispatched=true;});
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});
 await new Promise(resolve=>setTimeout(resolve,30));const early=dispatched;if(early)f.finish();acknowledge({ynxNativeWatchReady:1});if(!early){await f.taskStarted;f.finish();}
 assert.equal(await pending,'started');assert.equal(early,false);
});
async function macWatchFixture(t) {
 require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{RemoteFileSystemProvider}=require('@theia/filesystem/lib/common/remote-file-system-provider');
 require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
 const uri=new URI('file:///project/main.py'),remote=new RemoteFileSystemProvider(),replies=[],closed=new (require('@theia/core/lib/common/event').Emitter)();
 remote.server={watch:()=>new Promise(resolve=>replies.push(resolve)),unwatch:async()=>{},onDidCloseConnection:closed.event};t.after(()=>closed.dispose());
 const handle=remote.watch(uri,{recursive:false,excludes:[]}),entry={resource:uri,options:{recursive:false,excludes:[]},realWatcher:handle,provider:remote};
 t.after(()=>{handle.dispose();remote.dispose();});
 const fileService={activeWatchers:new Map([['watch',entry]]),withProvider:async()=>remote,toWatchKey:()=> 'watch',doWatch:async()=>({dispose(){}})};
 const state={mode:'local',platform:'darwin',workspace:'/project',workspaceUri:'file:///project',projectId:'project',instanceId:'instance'};
 const f=await prelaunchFixture({dirty:false,editor:{uri}},t,{fileService,context:{getContext:async()=>({...state})}});
 return {f,remote,replies,state,closeConnection:()=>closed.fire()};
}
test('macOS debug does not dispatch without the original native acknowledgement',{timeout:5000},async t=>{
 const {f,replies}=await macWatchFixture(t),pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});
 replies[0](undefined);await assert.rejects(pending,/acknowledgement is unavailable/);assert.equal(f.launches(),0);
});
test('macOS debug rejects a watcher reconnected during prelaunch',{timeout:5000},async t=>{
 const {f,remote,replies}=await macWatchFixture(t);replies[0]({ynxNativeWatchReady:1});
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});await f.taskStarted;
 remote.reconnect();f.finish();await assert.rejects(pending,/file watch request changed/i);replies[1]({ynxNativeWatchReady:1});assert.equal(f.launches(),0);
});
test('macOS debug rejects a file service disconnect before reconnection',{timeout:5000},async t=>{
 const {f,replies,closeConnection}=await macWatchFixture(t);replies[0]({ynxNativeWatchReady:1});
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});await f.taskStarted;
 closeConnection();f.finish();await assert.rejects(pending,/file watch.*(connection|retired|changed)/i);assert.equal(f.launches(),0);
});
test('macOS debug rejects a project switch during prelaunch',{timeout:5000},async t=>{
 const {f,replies,state}=await macWatchFixture(t);replies[0]({ynxNativeWatchReady:1});
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});await f.taskStarted;
 state.projectId='another-project';f.finish();await assert.rejects(pending,/project context changed/i);assert.equal(f.launches(),0);
});
test('macOS debug does not assume a file opened during prelaunch was already watched',{timeout:5000},async t=>{
 const URI=require('@theia/core/lib/common/uri').default,context={getContext:async()=>({mode:'local',platform:'darwin',workspace:'/project',workspaceUri:'file:///project',projectId:'project',instanceId:'instance'})};
 const f=await prelaunchFixture({dirty:false},t,{context}),pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});await f.taskStarted;
 f.add({dirty:false,editor:{uri:new URI('file:///project/opened.py')}});f.finish();assert.equal(await pending,undefined);assert.equal(f.launches(),0);
});
test('timed-out file watch acquisition does not issue a duplicate and releases a late lease',async()=>{
 const {acquireNativeWatch}=require('../../ynx-workbench/lib/native-watch-readiness'),uri={toString:()=> 'file:///project/main.py'};let finish,calls=0,disposed=0;
 const service={activeWatchers:new Map(),resolveWatcherExcludes:()=>[],withProvider:async()=>({}),toWatchKey:()=> 'key',doWatch:()=>{calls++;return new Promise(resolve=>{finish=resolve;});}};
 await assert.rejects(acquireNativeWatch(service,uri,10),/timed out/);await assert.rejects(acquireNativeWatch(service,uri,10),/still unconfirmed/);assert.equal(calls,1);
 finish({dispose(){disposed++;}});await new Promise(resolve=>setImmediate(resolve));assert.equal(disposed,1);
});
test('a new unsaved edit during the original prelaunch process stops debug startup',{timeout:5000},async t=>{
 const widget={dirty:false},f=await prelaunchFixture(widget,t),pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});
 await f.taskStarted;widget.dirty=true;f.finish();assert.equal(await pending,undefined);assert.equal(f.launches(),0);assert.equal(f.notices.length,1);
});
test('a completed prelaunch process starts debug when editor state remains unchanged',{timeout:5000},async t=>{
 const widget={dirty:false},f=await prelaunchFixture(widget,t),pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});
 await f.taskStarted;f.finish();assert.equal(await pending,'started');assert.equal(f.launches(),1);assert.deepEqual(f.notices,[]);
});
test('an edit saved during the original prelaunch process still stops debug startup',{timeout:5000},async t=>{
 const listeners=new Set(),widget={dirty:false,saveable:{onContentChanged(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}}};
 const f=await prelaunchFixture(widget,t),pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});
 await f.taskStarted;widget.dirty=true;for(const fn of [...listeners])fn();widget.dirty=false;f.finish();
 assert.equal(await pending,undefined);assert.equal(f.launches(),0);assert.equal(f.notices.length,1);assert.equal(listeners.size,0);
});
test('an existing file opened, edited, saved and closed during prelaunch still stops debug startup',{timeout:5000},async t=>{
 const initial={dirty:false},listeners=new Set(),other={dirty:false,saveable:{onContentChanged(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}}};
 const f=await prelaunchFixture(initial,t),pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});
 await f.taskStarted;f.add(other);other.dirty=true;for(const fn of [...listeners])fn();other.dirty=false;f.remove(other);f.finish();
 assert.equal(await pending,undefined);assert.equal(f.launches(),0);assert.equal(f.notices.length,1);assert.equal(listeners.size,0);assert.equal(f.addedListeners(),0);
});
test('opening an unchanged existing editor during prelaunch does not block debug',{timeout:5000},async t=>{
 const listeners=new Set(),other={dirty:false,saveable:{onContentChanged(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}}};
 const f=await prelaunchFixture({dirty:false},t),pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});
 await f.taskStarted;f.add(other);f.finish();assert.equal(await pending,'started');assert.equal(f.launches(),1);assert.deepEqual(f.notices,[]);assert.equal(listeners.size,0);assert.equal(f.addedListeners(),0);
});
test('an external change to an open source during prelaunch stops debug startup',{timeout:5000},async t=>{
 const URI=require('@theia/core/lib/common/uri').default,{FileChangesEvent}=require('@theia/filesystem/lib/common/files'),uri=new URI('file:///project/main.py'),widget={dirty:false,editor:{uri}},f=await prelaunchFixture(widget,t);
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});await f.taskStarted;
 f.filesChanged(new FileChangesEvent([{resource:uri,type:0}]));f.finish();assert.equal(await pending,undefined);assert.equal(f.launches(),0);assert.equal(f.notices.length,1);assert.equal(f.fileListeners(),0);
});
for(const sourceChanged of [true,false])test(`the native Theia watcher ${sourceChanged?'blocks a source change':'allows an unrelated output change'} during prelaunch`,{timeout:10000},async t=>{
 require('reflect-metadata');const {FileUri}=require('@theia/core/lib/common/file-uri'),{FileChangesEvent}=require('@theia/filesystem/lib/common/files'),{ParcelFileSystemWatcherService}=require('@theia/filesystem/lib/node/parcel-watcher/parcel-filesystem-service'),{DiskFileSystemProvider}=require('@theia/filesystem/lib/node/disk-file-system-provider');
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-debug-watch-'))),file=join(root,'existing.py'),output=join(root,'output.bin'),marker=join(root,'watcher-ready');await writeFile(file,'before\n');await writeFile(output,'before\n');await writeFile(marker,'before\n');
 const service=new ParcelFileSystemWatcherService({verbose:false}),provider=new DiskFileSystemProvider();provider.watcher={setClient:client=>service.setClient(client),dispose(){service.setClient(undefined);}};provider.init();let watcher,subscription,timer;
 t.after(async()=>{clearTimeout(timer);subscription?.dispose();if(watcher)await watcher._dispose();provider.dispose();await rm(root,{recursive:true,force:true});});
 const uri=FileUri.create(file),changedUri=FileUri.create(sourceChanged?file:output),markerUri=FileUri.create(marker),f=await prelaunchFixture({dirty:false,editor:{uri}},t),observed=[];let resolveEvent,resolveReady,armed=false;
 const received=new Promise(resolve=>resolveEvent=resolve),ready=new Promise(resolve=>resolveReady=resolve);subscription=provider.onDidChangeFile(changes=>{observed.push(...changes.map(c=>({type:c.type,uri:c.resource.toString()})));const event=new FileChangesEvent(changes);f.filesChanged(event);if(event.contains(markerUri))resolveReady();if(armed&&event.contains(changedUri))resolveEvent();});
 await service.watchFileChanges(0,FileUri.create(root).toString(),{ignored:[]});watcher=[...service.watchers.values()][0];assert.equal(await watcher.whenStarted,true);
 await writeFile(marker,'watcher-ready\n');await Promise.race([ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Watcher readiness event did not arrive.')),5000);})]);clearTimeout(timer);observed.length=0;
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});await f.taskStarted;
 armed=true;
 const writer=spawn(process.execPath,['-e','require("node:fs").writeFileSync(process.argv[1],"after\\n")',sourceChanged?file:output],{stdio:'ignore'});
 const writerCode=await new Promise((resolve,reject)=>{writer.once('error',reject);writer.once('exit',resolve);});assert.equal(writerCode,0);
 await Promise.race([received,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Original file change event did not arrive.')),5000);})]);clearTimeout(timer);
 f.finish();assert.equal(await pending,sourceChanged?undefined:'started',JSON.stringify(observed));assert.equal(f.launches(),sourceChanged?0:1);assert.equal(f.notices.length,sourceChanged?1:0);
});
test('an unrelated build output event does not block debug',{timeout:5000},async t=>{
 const URI=require('@theia/core/lib/common/uri').default,{FileChangesEvent}=require('@theia/filesystem/lib/common/files'),uri=new URI('file:///project/main.py'),widget={dirty:false,editor:{uri}},f=await prelaunchFixture(widget,t);
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});await f.taskStarted;
 f.filesChanged(new FileChangesEvent([{resource:new URI('file:///project/build/output'),type:0}]));f.finish();assert.equal(await pending,'started');assert.equal(f.launches(),1);assert.deepEqual(f.notices,[]);assert.equal(f.fileListeners(),0);
});
test('a real Theia watcher error during prelaunch prevents debug startup',{timeout:5000},async t=>{
 const URI=require('@theia/core/lib/common/uri').default,widget={dirty:false,editor:{uri:new URI('file:///project/main.py')}},f=await prelaunchFixture(widget,t);
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});await f.taskStarted;await f.watcherError();f.finish();
 await assert.rejects(pending,/file watcher.*error/i);assert.equal(f.launches(),0);assert.equal(f.fileListeners(),0);
});
test('a previously reported watcher error prevents a new prelaunch dispatch',{timeout:5000},async t=>{
 const URI=require('@theia/core/lib/common/uri').default,widget={dirty:false,editor:{uri:new URI('file:///project/main.py')}},f=await prelaunchFixture(widget,t);
 await f.watcherError();const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}}),dispatched=await Promise.race([f.taskStarted.then(()=>true),pending.then(()=>false,()=>false)]);if(dispatched)f.finish();
 await assert.rejects(pending,/file watcher.*error/i);assert.equal(f.launches(),0);
});
test('a source excluded from the original watcher cannot start a prelaunch task',{timeout:5000},async t=>{
 const URI=require('@theia/core/lib/common/uri').default,widget={dirty:false,editor:{uri:new URI('file:///project/main.py')}},f=await prelaunchFixture(widget,t);f.setExcludes(['**/*.py']);
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}}),dispatched=await Promise.race([f.taskStarted.then(()=>true),pending.then(()=>false,()=>false)]);if(dispatched)f.finish();
 await assert.rejects(pending,/excluded from file monitoring/i);assert.equal(f.launches(),0);
});
test('excluding an unrelated file does not stop the original prelaunch task',{timeout:5000},async t=>{
 const URI=require('@theia/core/lib/common/uri').default,widget={dirty:false,editor:{uri:new URI('file:///project/main.py')}},f=await prelaunchFixture(widget,t);f.setExcludes(['**/*.txt']);
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});await f.taskStarted;f.finish();assert.equal(await pending,'started');assert.equal(f.launches(),1);
});
test('a source excluded while prelaunch runs cannot start debugging',{timeout:5000},async t=>{
 const URI=require('@theia/core/lib/common/uri').default,widget={dirty:false,editor:{uri:new URI('file:///project/main.py')}},f=await prelaunchFixture(widget,t);
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});await f.taskStarted;f.setExcludes(['**/project/**']);f.finish();
 await assert.rejects(pending,/excluded from file monitoring/i);assert.equal(f.launches(),0);
});
test('a watcher error does not block debugging without a prelaunch task',{timeout:5000},async t=>{
 const URI=require('@theia/core/lib/common/uri').default,widget={dirty:false,editor:{uri:new URI('file:///project/main.py')}},f=await prelaunchFixture(widget,t);
 await f.watcherError();assert.equal(await f.manager.startConfiguration({configuration:{type:'python',request:'launch'}}),'started');
 assert.equal(f.launches(),1);assert.deepEqual(f.notices,[]);assert.equal(f.fileListeners(),0);
});
test('a watcher error does not block a prelaunch task when no source editor is observed',{timeout:5000},async t=>{
 const f=await prelaunchFixture({dirty:false},t);await f.watcherError();const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});
 await f.taskStarted;f.finish();assert.equal(await pending,'started');assert.equal(f.launches(),1);
});
test('an external change to a previously opened and closed source remains attributed to the task',{timeout:5000},async t=>{
 const URI=require('@theia/core/lib/common/uri').default,{FileChangesEvent}=require('@theia/filesystem/lib/common/files'),uri=new URI('file:///project/other.py'),other={dirty:false,editor:{uri}},f=await prelaunchFixture({dirty:false},t);
 const pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});await f.taskStarted;f.add(other);f.remove(other);
 f.filesChanged(new FileChangesEvent([{resource:uri,type:0}]));f.finish();assert.equal(await pending,undefined);assert.equal(f.launches(),0);assert.equal(f.fileListeners(),0);
});
test('retiring the original file-change service during prelaunch cannot admit debug',{timeout:5000},async t=>{
 const f=await prelaunchFixture({dirty:false},t),pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});
 await f.taskStarted;f.retireFiles();f.finish();await assert.rejects(pending,/File change observation is unavailable/);assert.equal(f.launches(),0);assert.equal(f.fileListeners(),0);
});
test('an invalid file-change event cannot admit debug or disrupt its sender',{timeout:5000},async t=>{
 const f=await prelaunchFixture({dirty:false},t),pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});
 await f.taskStarted;assert.doesNotThrow(()=>f.filesChanged({}));f.finish();await assert.rejects(pending,/Editor change observation is unavailable/);assert.equal(f.launches(),0);assert.equal(f.fileListeners(),0);
});
test('a later editor observation failure does not break opening the editor or admit debug',{timeout:5000},async t=>{
 const failure=Error('original editor observer failed'),other={dirty:false,saveable:{onContentChanged(){throw failure;}}};
 const f=await prelaunchFixture({dirty:false},t),pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build'}});
 await f.taskStarted;assert.doesNotThrow(()=>f.add(other));f.finish();await assert.rejects(pending,error=>error.message==='Editor change observation is unavailable.'&&error.cause===failure);
 assert.equal(f.launches(),0);assert.equal(f.addedListeners(),0);
});
test('missing editor-add observation prevents prelaunch dispatch',async()=>{
 let runs=0;class Manager{async runTask(){runs++;return true;}}const manager=new Manager();manager.shell={widgets:[]};
 require('../../ynx-workbench/lib/native-save-confirmation').installDebugTaskGuard(Manager.prototype,w=>!!w.dirty,w=>w.saveable);
 await assert.rejects(manager.runTask('file:///project','build',true),/observation is unavailable/);assert.equal(runs,0);
});
test('missing file-change observation prevents prelaunch dispatch',async()=>{
 let runs=0;class Manager{async runTask(){runs++;return true;}}const manager=new Manager();manager.shell={widgets:[],onDidAddWidget:()=>({dispose(){}})};
 require('../../ynx-workbench/lib/native-save-confirmation').installDebugTaskGuard(Manager.prototype,w=>!!w.dirty,w=>w.saveable);
 await assert.rejects(manager.runTask('file:///project','build',true),/File change observation is unavailable/);assert.equal(runs,0);
});
test('prelaunch failure preserves its cause and removes editor observers',async()=>{
 const failure=Error('original task failed');let disposed=0;class Manager{async runTask(){throw failure;}}
 const widget={dirty:false,saveable:{onContentChanged(){return{dispose(){disposed++;}};}}},manager=new Manager();manager.shell={widgets:[widget],onDidAddWidget:()=>({dispose(){}})};
 const adapter=require('../../ynx-workbench/lib/native-save-confirmation');adapter.installDebugTaskGuard(Manager.prototype,w=>w.dirty,w=>w.saveable);const release=adapter.bindDebugFileChanges(manager,{onDidFilesChange:()=>({dispose(){}})});
 try{await assert.rejects(manager.runTask('file:///project','build',true),error=>error===failure);assert.equal(disposed,1);}finally{release();}
});
test('an editor observer cleanup failure cannot admit debug startup',async()=>{
 const failure=Error('original observer cleanup failed');class Manager{async runTask(){return true;}}
 const widget={dirty:false,saveable:{onContentChanged(){return{dispose(){throw failure;}};}}},manager=new Manager();manager.shell={widgets:[widget],onDidAddWidget:()=>({dispose(){}})};
 const adapter=require('../../ynx-workbench/lib/native-save-confirmation');adapter.installDebugTaskGuard(Manager.prototype,w=>w.dirty,w=>w.saveable);const release=adapter.bindDebugFileChanges(manager,{onDidFilesChange:()=>({dispose(){}})});
 try{await assert.rejects(manager.runTask('file:///project','build',true),error=>error instanceof AggregateError&&error.errors.includes(failure));}finally{release();}
});
test('the pinned Theia saveable and content event fence a prelaunch task',async()=>{
 const source=await readFile(require.resolve('@theia/core/lib/browser/saveable'),'utf8'),start=source.indexOf('    function isSource(arg) {'),marker='    Saveable.get = get;',end=source.indexOf(marker,start)+marker.length;assert.ok(start>=0&&end>start);
 const getSaveable=vm.runInNewContext(`(()=>{const Saveable={};${source.slice(start,end)};return Saveable.get;})()`,{common_1:{isObject:value=>value!==null&&typeof value==='object'}}),{Emitter}=require('@theia/core/lib/common/event'),events=new Emitter(),widget={saveable:{dirty:false,onDirtyChanged:()=>({dispose(){}}),onContentChanged:events.event}};
 let release;const gate=new Promise(resolve=>release=resolve);class Manager{async runTask(){await gate;return true;}}const manager=new Manager();manager.shell={widgets:[widget],onDidAddWidget:()=>({dispose(){}})};manager.messageService={warn(){}};
 const adapter=require('../../ynx-workbench/lib/native-save-confirmation');adapter.installDebugTaskGuard(Manager.prototype,w=>!!w.saveable?.dirty,getSaveable);const releaseFiles=adapter.bindDebugFileChanges(manager,{onDidFilesChange:()=>({dispose(){}})});
 try{const pending=manager.runTask('file:///project','build',true);events.fire();release();assert.equal(await pending,false);}finally{releaseFiles();events.dispose();}
});
test('an explicitly suppressed save retains its existing dirty state through prelaunch',{timeout:5000},async t=>{
 const widget={dirty:true},f=await prelaunchFixture(widget,t),pending=f.manager.startConfiguration({configuration:{type:'python',request:'launch',preLaunchTask:'build',suppressSaveBeforeStart:true}});
 await f.taskStarted;f.finish();assert.equal(await pending,'started');assert.equal(f.launches(),1);assert.deepEqual(f.notices,[]);
});
async function frameworkClass(){
 const source=await readFile(require.resolve('@theia/core/lib/browser/common-frontend-contribution'),'utf8');
 const method=source.match(/    async save\(options\) \{[^}]*\n    \}/)?.[0];assert.ok(method,'The pinned framework save implementation must be reviewed.');
 return vm.runInNewContext(`(class FrameworkSave { ${method} })`);
}
async function fixture(t,save,{mac=false,isDirty=widget=>!!widget?.dirty}={}){
 const Framework=await frameworkClass();install(Framework.prototype,isDirty);const instance=new Framework(),widget={dirty:true};instance.shell={currentWidget:widget};instance.saveResourceService={save:(current,options)=>save(current,options)};
 const commands=new CommandRegistry({getContributions:()=>[]});commands.registerCommand({id:'core.save'},{execute:()=>instance.save({formatType:1})});
 const messages=[],target=mac?{webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>messages.push(value)}}}}:{chrome:{webview:{}}},native=new NativeWorkbenchCommands(commands,target,'en',{getContext:async()=>({mode:'local',platform:'win32'})});await native.onStart();t.after(()=>native.onStop());return{target,widget,Framework,instance,messages};
}
for(const change of ['document','editor','disposed'])test(`ordinary save cannot confirm after the original ${change} changes`,async t=>{
 let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),original={dirty:true},replacement={dirty:false};
 const f=await fixture(t,async widget=>{entered();await gate;original.dirty=false;return{scheme:'file'};},{isDirty:widget=>!!widget?.editor?.document?.dirty});
 f.widget.editor={document:original};const pending=f.target.__ynxWindowsWorkbenchCommand('core.save',request);await waiting;
 if(change==='document')f.widget.editor.document=replacement;else if(change==='editor')f.widget.editor={document:replacement};else f.widget.isDisposed=true;release();
 const result=await pending;assert.equal(result.accepted,false);assert.equal(replacement.dirty,false);
});
test('native save waits for the original file write before confirming',async t=>{
 const directory=await realpath(await mkdtemp(join(tmpdir(),'ynx-save-confirm-')));t.after(()=>rm(directory,{recursive:true,force:true}));const file=join(directory,'existing.txt');await writeFile(file,'before');let release;const gate=new Promise(ok=>release=ok);
 const f=await fixture(t,async widget=>{await gate;await writeFile(file,'after');widget.dirty=false;return{scheme:'file'};});let settled=false;const saving=f.target.__ynxWindowsWorkbenchCommand('core.save',request).then(result=>(settled=true,result));
 await new Promise(ok=>setImmediate(ok));const early=settled;assert.equal(await readFile(file,'utf8'),'before');release();const result=await saving;assert.equal(early,false);assert.equal(result.accepted,true);assert.equal(await readFile(file,'utf8'),'after');
});
test('native save does not confirm an unavailable save result',async t=>{
 const f=await fixture(t,async()=>undefined);const result=await f.target.__ynxWindowsWorkbenchCommand('core.save',request);assert.equal(result.accepted,false);
});
test('native save reports write failure without disclosing its path',async t=>{
 const f=await fixture(t,async()=>{throw Error('/private/project/write failed');});const result=await f.target.__ynxWindowsWorkbenchCommand('core.save',request);assert.equal(result.accepted,false);assert.doesNotMatch(result.error,/\/private\/project/);
});
test('edits remaining after a save are not reported as saved',async t=>{
 const f=await fixture(t,async()=>({scheme:'file'}));const result=await f.target.__ynxWindowsWorkbenchCommand('core.save',request);assert.equal(result.accepted,false);assert.equal(f.widget.dirty,true);
});
test('switching editors while the original save is pending cannot confirm the new editor',async t=>{
 let release;const gate=new Promise(ok=>release=ok),f=await fixture(t,async widget=>{await gate;widget.dirty=false;return{scheme:'file'};});const saving=f.target.__ynxWindowsWorkbenchCommand('core.save',request);await new Promise(ok=>setImmediate(ok));f.instance.shell.currentWidget={dirty:true};release();assert.equal((await saving).accepted,false);
});
test('macOS native save replies only after its original write completes',async t=>{
 let release;const gate=new Promise(ok=>release=ok),f=await fixture(t,async widget=>{await gate;widget.dirty=false;return{scheme:'file'};},{mac:true});f.messages.length=0;
 const saving=f.target.__ynxLocalWorkbenchCommand('core.save',request);await new Promise(ok=>setImmediate(ok));assert.deepEqual(f.messages,[]);release();assert.equal((await saving).accepted,true);assert.equal(f.messages.length,1);assert.equal(f.messages[0].accepted,true);
});
test('the pinned save service, native command and file write share one completion',async t=>{
 const directory=await realpath(await mkdtemp(join(tmpdir(),'ynx-save-service-')));t.after(()=>rm(directory,{recursive:true,force:true}));const file=join(directory,'existing.txt');await writeFile(file,'before');let release;const gate=new Promise(ok=>release=ok);
 const source=await readFile(require.resolve('@theia/core/lib/browser/saveable-service'),'utf8'),start=source.indexOf('    async save(widget, options) {'),end=source.indexOf('    canSaveAs(saveable)',start);assert.ok(start>=0&&end>start);
 const savedUri={scheme:'file'},SaveService=vm.runInNewContext(`(class FrameworkSaveService { ${source.slice(start,end)} })`,{saveable_1:{Saveable:{save:(widget,options)=>widget.saveable.save(options)}},navigatable_types_1:{NavigatableWidget:{getUri:()=>savedUri}}});
 const saveableSource=await readFile(require.resolve('@theia/core/lib/browser/saveable'),'utf8'),a=saveableSource.indexOf('    function isSource(arg) {'),last='    Saveable.isDirty = isDirty;',b=saveableSource.indexOf(last,a)+last.length;assert.ok(a>=0&&b>a);
 const isDirty=vm.runInNewContext(`(()=>{const Saveable={};${saveableSource.slice(a,b)};return Saveable.isDirty;})()`,{common_1:{isObject:value=>value!==null&&typeof value==='object'}});
 const service=new SaveService();service.canSaveNotSaveAs=()=>true;let widget;const f=await fixture(t,(_widget,options)=>service.save(widget,options),{isDirty});widget=f.widget;widget.saveable={dirty:true,onDirtyChanged(){},async save(){await gate;await writeFile(file,'after');widget.saveable.dirty=false;}};
 let settled=false;const saving=f.target.__ynxWindowsWorkbenchCommand('core.save',request).then(value=>(settled=true,value));await new Promise(ok=>setImmediate(ok));assert.equal(settled,false);release();assert.equal((await saving).accepted,true);assert.equal(await readFile(file,'utf8'),'after');
});
test('owned frontend and prebuild include the save confirmation adapter',async()=>{
 const frontend=await readFile(new URL('../../ynx-workbench/lib/frontend-module.js',import.meta.url),'utf8'),adapter=await readFile(new URL('../../ynx-workbench/lib/native-save-confirmation.js',import.meta.url),'utf8'),pkg=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
 assert.match(frontend,/require\('\.\/native-save-confirmation'\)\.install\(\)/);assert.match(frontend,/bindDebugFileChanges\(context\.container\.get\(DebugSessionManager\), context\.container\.get\(FileService\), context\.container\.get\(LocalWorkspaceContextApi\)\)/);assert.match(adapter,/installDebugSaveAll\(require\('@theia\/debug\/lib\/browser\/debug-session-manager'\)\.DebugSessionManager\.prototype, isDirty\)/);assert.match(adapter,/installDebugTaskGuard\(require\('@theia\/debug\/lib\/browser\/debug-session-manager'\)\.DebugSessionManager\.prototype, isDirty, require\('@theia\/core\/lib\/browser\/saveable'\)\.Saveable\.get\)/);assert.match(pkg.scripts.prebuild,/scripts\/native-save-confirmation\.test\.mjs/);
});
async function allFixture(t,widgets,save){
 const source=await readFile(require.resolve('@theia/core/lib/browser/shell/application-shell'),'utf8'),start=source.indexOf('    async saveAll(options) {'),end=source.indexOf('    /**',start);assert.ok(start>=0&&end>start);
 const Shell=vm.runInNewContext(`(class FrameworkShell { ${source.slice(start,end)} })`,{saveable_1:{Saveable:{isDirty:widget=>!!widget.dirty}}});installSaveAll(Shell.prototype,widget=>!!widget?.dirty);
 const shell=new Shell();Object.defineProperty(shell,'widgets',{get:()=>[...widgets]});shell.saveableService={canSaveNotSaveAs:()=>true,save};const commands=new CommandRegistry({getContributions:()=>[]});commands.registerCommand({id:'core.saveAll'},{execute:()=>shell.saveAll({formatType:3})});
 const target={chrome:{webview:{}}},native=new NativeWorkbenchCommands(commands,target,'en',{getContext:async()=>({mode:'local',platform:'win32'})});await native.onStart();t.after(()=>native.onStop());return{target,shell};
}
test('native save all rejects a save that returns with original changes still dirty',async t=>{
 const widgets=[{dirty:true}],f=await allFixture(t,widgets,async()=>{});const result=await f.target.__ynxWindowsWorkbenchCommand('core.saveAll',request);assert.equal(result.accepted,false);assert.equal(widgets[0].dirty,true);
});
for(const change of ['document','editor','disposed'])test(`native save all cannot confirm after original ${change} changes`,async t=>{
 const original={dirty:true},replacement={dirty:false},widget={editor:{document:original},get dirty(){return this.editor.document.dirty;}},widgets=[widget];let release,entered;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),f=await allFixture(t,widgets,async()=>{entered();await gate;original.dirty=false;});
 const pending=f.target.__ynxWindowsWorkbenchCommand('core.saveAll',request);await started;
 if(change==='document')widget.editor.document=replacement;else if(change==='editor')widget.editor={document:replacement};else widget.isDisposed=true;release();
 assert.equal((await pending).accepted,false);assert.equal(replacement.dirty,false);
});
test('native save all waits for each original file and notices a later dirty editor',async t=>{
 const widgets=[{dirty:true},{dirty:true}];let release;const gate=new Promise(ok=>release=ok),calls=[];
 const f=await allFixture(t,widgets,async widget=>{calls.push(widget);if(calls.length===1)await gate;widget.dirty=false;});let settled=false;
 const saving=f.target.__ynxWindowsWorkbenchCommand('core.saveAll',request).then(value=>(settled=true,value));await new Promise(ok=>setImmediate(ok));assert.equal(settled,false);widgets.push({dirty:true});release();const result=await saving;
 assert.equal(result.accepted,false);assert.equal(calls.length,2);assert.equal(widgets[2].dirty,true);
});
test('native save all confirms only after all original files finish',async t=>{
 const widgets=[{dirty:true},{dirty:true}];let release;const gate=new Promise(ok=>release=ok);let calls=0;const f=await allFixture(t,widgets,async widget=>{if(++calls===2)await gate;widget.dirty=false;});let settled=false;
 const saving=f.target.__ynxWindowsWorkbenchCommand('core.saveAll',request).then(value=>(settled=true,value));await new Promise(ok=>setImmediate(ok));assert.equal(settled,false);release();assert.equal((await saving).accepted,true);assert.equal(calls,2);assert.ok(widgets.every(widget=>!widget.dirty));
});
test('native save all does not lose a dirty editor removed while saving',async t=>{
 const widget={dirty:true},widgets=[widget];let release;const gate=new Promise(ok=>release=ok),f=await allFixture(t,widgets,async()=>{await gate;});
 const saving=f.target.__ynxWindowsWorkbenchCommand('core.saveAll',request);await new Promise(ok=>setImmediate(ok));widgets.splice(0,1);release();assert.equal((await saving).accepted,false);assert.equal(widget.dirty,true);
});
test('native save all uses each file write before returning confirmation',async t=>{
 const directory=await realpath(await mkdtemp(join(tmpdir(),'ynx-save-all-')));t.after(()=>rm(directory,{recursive:true,force:true}));const widgets=[{dirty:true,file:join(directory,'one.txt')},{dirty:true,file:join(directory,'two.txt')}];
 for(const widget of widgets)await writeFile(widget.file,'before');let release,calls=0;const gate=new Promise(ok=>release=ok),f=await allFixture(t,widgets,async widget=>{if(++calls===2)await gate;await writeFile(widget.file,'after');widget.dirty=false;});let settled=false;
 const saving=f.target.__ynxWindowsWorkbenchCommand('core.saveAll',request).then(value=>(settled=true,value));while(calls<2)await new Promise(ok=>setImmediate(ok));assert.equal(settled,false);assert.equal(await readFile(widgets[0].file,'utf8'),'after');assert.equal(await readFile(widgets[1].file,'utf8'),'before');
 release();assert.equal((await saving).accepted,true);assert.equal(await readFile(widgets[1].file,'utf8'),'after');
});
test('a failed save all preserves later dirty files and does not retry',async t=>{
 const widgets=[{dirty:true},{dirty:true},{dirty:true}];let calls=0;const f=await allFixture(t,widgets,async widget=>{calls++;if(calls===2)throw Error('/private/project/write failed');widget.dirty=false;});
 const result=await f.target.__ynxWindowsWorkbenchCommand('core.saveAll',request);assert.equal(result.accepted,false);assert.doesNotMatch(result.error,/\/private\/project/);assert.equal(calls,2);assert.equal(widgets[0].dirty,false);assert.equal(widgets[1].dirty,true);assert.equal(widgets[2].dirty,true);
});
