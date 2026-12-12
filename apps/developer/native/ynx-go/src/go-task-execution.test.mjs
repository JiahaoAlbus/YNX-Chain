import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
import {execFileSync,spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {readFile,writeFile,mkdtemp,mkdir,realpath,rm,chmod,rename,readdir,lstat} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import vm from 'node:vm';
const {executeGoTask}=createRequire(import.meta.url)('./go-tasks.cjs');
const {createGoMenuTerminal}=createRequire(import.meta.url)('./go-menu-terminal.cjs');
const {selectNativeGoToolchain}=createRequire(import.meta.url)('../../../runtime/ynx-workbench/lib/native-workbench-commands.js');
test('Go extension staging includes its task controller and rejects a changing source',async()=>{
 const {stageGoExtension}=await import('../../../runtime/theia/scripts/stage-go-extension.mjs'),{cp}=await import('node:fs/promises');
 const base=await mkdtemp(join(tmpdir(),'ynx-go-stage-'));try{
  const source=(await import('node:url')).fileURLToPath(new URL('../',import.meta.url)),target=join(base,'staged');
  await stageGoExtension(source,target);assert.deepEqual(await readFile(join(target,'src/go-menu-terminal.cjs')),await readFile(new URL('./go-menu-terminal.cjs',import.meta.url)));
  const stagedIconv=createRequire(join(target,'src/go-tasks.cjs'))('../vendor/iconv-lite');assert.equal(stagedIconv.encode('日本','shiftjis').toString('hex'),'93fa967b');
  assert.match(await readFile(join(target,'vendor/iconv-lite/node_modules/safer-buffer/LICENSE'),'utf8'),/MIT/i);
  assert.deepEqual(await readFile(join(target,'src/go-embed-inputs.cjs')),await readFile(new URL('./go-embed-inputs.cjs',import.meta.url)));
  const changing=join(base,'changing'),changedTarget=join(base,'changed-target');await mkdir(changing);await writeFile(join(changing,'source'),'original');
  await assert.rejects(stageGoExtension(changing,changedTarget,async(...args)=>{await cp(...args);await writeFile(join(changing,'source'),'new');}),/changed during packaging/);
  assert.equal(await readFile(join(changedTarget,'source'),'utf8'),'original');assert.equal(await readFile(join(changing,'source'),'utf8'),'new');
  const tampered=join(base,'tampered');await assert.rejects(stageGoExtension(changing,tampered,async(...args)=>{await cp(...args);await writeFile(join(tampered,'source'),'different');}),/changed during packaging/);
  assert.equal(await readFile(join(tampered,'source'),'utf8'),'different');
 }finally{await rm(base,{recursive:true,force:true});}
});
test('vendored Go editor encodings match retained Theia dependency pins and file hashes',async()=>{
 const root=new URL('../vendor/',import.meta.url),manifest=JSON.parse(await readFile(new URL('ENCODING_INPUTS.json',root),'utf8'));
 const lock=JSON.parse(await readFile(new URL('../../../runtime/theia/package-lock.json',import.meta.url),'utf8'));
 for(const pkg of manifest.packages){const expected=lock.packages[`node_modules/${pkg.name}`];assert.equal(pkg.version,expected.version);assert.equal(pkg.integrity,expected.integrity);assert.ok((await lstat(new URL(pkg.license,root))).isFile());}
 const files={};async function visit(url,prefix){for(const entry of await readdir(url,{withFileTypes:true})){const next=new URL(entry.name+(entry.isDirectory()?'/':''),url),name=prefix+'/'+entry.name;assert.ok(!entry.isSymbolicLink());if(entry.isDirectory())await visit(next,name);else{assert.ok(entry.isFile());files[name]=createHash('sha256').update(await readFile(next)).digest('hex');}}}
 await visit(new URL('iconv-lite/',root),'iconv-lite');assert.deepEqual(Object.keys(files).sort(),Object.keys(manifest.files).sort());
 for(const [file,digest] of Object.entries(files))assert.equal(digest,manifest.files[file],file);
});
function fixture(execute){const listeners=new Set(),starts=new Set(),task={definition:{runId:'owned',stage:'build'}},operation={cancelled:false};let original;const api={tasks:{onDidStartTask:fn=>(starts.add(fn),{dispose:()=>starts.delete(fn)}),onDidEndTaskProcess:fn=>{listeners.add(fn);return{dispose:()=>listeners.delete(fn)};},onDidEndTask:()=>({dispose(){}}),async executeTask(...args){const value=await execute(...args);if(value){value.task ||= task;original=value;}return value;}}};return{task,api,operation,start:()=>{original ||= {task,terminate:()=>Promise.resolve()};for(const f of starts)f({execution:original});},end:code=>{original ||= {task,terminate:()=>Promise.resolve()};for(const f of listeners)f({execution:original,exitCode:code});},listeners};}
test('Go task-list terminal waits for the original build result after cancellation',async()=>{
 class Emitter{listeners=[];event=listener=>{this.listeners.push(listener);return{dispose(){}};};fire(value){for(const listener of this.listeners)listener(value);}}
 let resolve,cancels=0;const terminal=createGoMenuTerminal({EventEmitter:Emitter},()=>new Promise(done=>{resolve=done;}),()=>{cancels++;}),exits=[];
 terminal.onDidClose(value=>exits.push(value));terminal.open();await new Promise(done=>setImmediate(done));terminal.close();terminal.close();assert.equal(cancels,1);assert.deepEqual(exits,[]);
 resolve({cancelled:true});await new Promise(done=>setImmediate(done));assert.deepEqual(exits,[130]);
});
test('Go task-list shows the original build exit when its inputs cannot be verified',async()=>{
 for(const code of [0,7]){
  const f=await requestFixture();try{
   await f.workflow.configure();const [task]=await f.provider.provideTasks();
   f.hooks.execute=async(_task,execution,listeners)=>{await writeFile(f.document.uri.fsPath,'package main\n// changed during build\n');setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:code});});return execution;};
   const terminal=await task.execution.callback(task.definition),messages=[],exits=[];
   terminal.onDidWrite(value=>messages.push(value));const closed=new Promise(resolve=>terminal.onDidClose(value=>{exits.push(value);resolve();}));terminal.open();await closed;
   assert.deepEqual(exits,[1]);assert.match(messages.join(''),/could not be verified/);assert.match(messages.join(''),new RegExp(`Go build process exit code: ${code}\\b`));assert.deepEqual(f.executions,['build']);
  }finally{await f.close();}
 }
});
test('Go task-list shows the unverified original exit in Chinese',async()=>{
 const bundle=JSON.parse(await readFile(new URL('../l10n/bundle.l10n.zh-cn.json',import.meta.url),'utf8'));
 const f=await requestFixture(undefined,false,value=>bundle[value]||value);try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks();
  f.hooks.execute=async(_task,execution,listeners)=>{await writeFile(f.document.uri.fsPath,'package main\n// changed\n');setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:7});});return execution;};
  const terminal=await task.execution.callback(task.definition),messages=[];terminal.onDidWrite(value=>messages.push(value));const closed=new Promise(resolve=>terminal.onDidClose(resolve));terminal.open();assert.equal(await closed,1);
  assert.match(messages.join(''),/无法验证项目或源文件/);assert.match(messages.join(''),/Go 构建进程退出码： 7/);
 }finally{await f.close();}
});
test('Go task-list reports the original build after project switch without claiming verified success',async()=>{
 const f=await requestFixture();let finish,started;const ready=new Promise(resolve=>{started=resolve;});
 try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks();
  f.hooks.execute=(_task,execution,listeners)=>{finish=()=>{for(const fn of listeners)fn({execution,exitCode:0});};started();return execution;};
  const terminal=await task.execution.callback(task.definition),messages=[];terminal.onDidWrite(value=>messages.push(value));const closed=new Promise(resolve=>terminal.onDidClose(resolve));terminal.open();
  await ready;f.api.workspace.workspaceFolders=[];f.workspaceChanged();finish();assert.equal(await closed,1);
  assert.match(messages.join(''),/original project changed/i);assert.match(messages.join(''),/exit code: 0/i);assert.doesNotMatch(messages.join(''),/did not start/i);assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('Go task-list terminal retains an unconfirmed build rather than reporting completion',async()=>{
 class Emitter{listeners=[];event=listener=>{this.listeners.push(listener);return{dispose(){}};};fire(value){for(const listener of this.listeners)listener(value);}}
 for(const run of [async()=>({unknown:true}),async()=>{throw Error('lost reply');}]){let cancels=0;const terminal=createGoMenuTerminal({EventEmitter:Emitter},run,()=>{cancels++;}),exits=[],messages=[];terminal.onDidClose(value=>exits.push(value));terminal.onDidWrite(value=>messages.push(value));terminal.open();await new Promise(done=>setImmediate(done));assert.deepEqual(exits,[]);assert.equal(messages.length,1);terminal.close();assert.equal(cancels,1);}
});
test('Go task-list rejects an invalid controller before dispatch and closes with failure',async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks();
  const terminal=await task.execution.callback({...task.definition,runId:randomUUID()}),exits=[],messages=[];
  terminal.onDidClose(value=>exits.push(value));terminal.onDidWrite(value=>messages.push(value));terminal.open();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(exits,[1]);assert.match(messages.join(''),/controller identity is unavailable/i);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('a reused Go task-list controller identity remains unconfirmed',async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks(),instance=randomUUID();f.hooks.menuInstance=()=>instance;
  const original=await task.execution.callback(task.definition),duplicate=await task.execution.callback(task.definition),exits=[],messages=[];
  duplicate.onDidClose(value=>exits.push(value));duplicate.onDidWrite(value=>messages.push(value));duplicate.open();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(exits,[]);assert.match(messages.join(''),/controller identity is unavailable/i);assert.deepEqual(f.executions,[]);original.close();duplicate.close();
 }finally{await f.close();}
});
test('a duplicate controller cannot complete or replace an active original Go build',async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks(),instance=randomUUID();f.hooks.menuInstance=()=>instance;
  let release,entered;const started=new Promise(resolve=>{entered=resolve;});
  f.hooks.execute=async(_task,execution,listeners)=>{release=()=>{for(const listener of listeners)listener({execution,exitCode:0});};entered();return execution;};
  const original=await task.execution.callback(task.definition),originalEnds=[],duplicateEnds=[];
  original.onDidClose(value=>originalEnds.push(value));original.open();await started;
  const duplicate=await task.execution.callback(task.definition);duplicate.onDidClose(value=>duplicateEnds.push(value));duplicate.open();
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(duplicateEnds,[]);assert.deepEqual(f.executions,['build']);
  release();while(!originalEnds.length)await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(originalEnds,[0]);assert.deepEqual(duplicateEnds,[]);assert.deepEqual(f.executions,['build']);duplicate.close();
 }finally{await f.close();}
});
test('a malformed backend controller identity remains unconfirmed without dispatch',async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks();f.hooks.menuInstance=()=> 'malformed';
  const terminal=await task.execution.callback(task.definition),messages=[],ends=[];
  terminal.onDidWrite(value=>messages.push(value));terminal.onDidClose(value=>ends.push(value));terminal.open();await new Promise(resolve=>setImmediate(resolve));
  assert.match(messages.join(''),/identity.*unavailable/i);assert.deepEqual(ends,[]);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('a missing backend controller identity shows its original unconfirmed state in Chinese',async()=>{
 const bundle=JSON.parse(await readFile(new URL('../l10n/bundle.l10n.zh-cn.json',import.meta.url),'utf8'));
 const f=await requestFixture(undefined,false,value=>bundle[value]||value);try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks();f.hooks.menuInstance=()=> 'malformed';
  const terminal=await task.execution.callback(task.definition),messages=[],ends=[];
  terminal.onDidWrite(value=>messages.push(value));terminal.onDidClose(value=>ends.push(value));terminal.open();await new Promise(resolve=>setImmediate(resolve));
  assert.match(messages.join(''),/无法确认原 Go 构建控制器身份/);assert.deepEqual(ends,[]);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('invalid Go task-list controller failure is displayed in Chinese',async()=>{
 const bundle=JSON.parse(await readFile(new URL('../l10n/bundle.l10n.zh-cn.json',import.meta.url),'utf8'));
 const f=await requestFixture(undefined,false,value=>bundle[value]||value);try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks(),terminal=await task.execution.callback({...task.definition,runId:randomUUID()}),messages=[],exits=[];
  terminal.onDidWrite(value=>messages.push(value));terminal.onDidClose(value=>exits.push(value));terminal.open();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(exits,[1]);assert.match(messages.join(''),/无法确认原 Go 构建控制器身份/);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('Go task-list recovery requires a real process exit and handles it before the rejected reply',async()=>{
 class Emitter{listeners=[];event=listener=>{this.listeners.push(listener);return{dispose(){}};};fire(value){for(const listener of this.listeners)listener(value);}}
 let reject;const terminal=createGoMenuTerminal({EventEmitter:Emitter},()=>new Promise((_resolve,fail)=>{reject=fail;}),()=>{}),exits=[];terminal.onDidClose(value=>exits.push(value));terminal.open();await new Promise(resolve=>setImmediate(resolve));
 terminal.confirmOriginalExit(undefined);reject(Error('reply lost'));await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(exits,[]);terminal.confirmOriginalExit(143);assert.deepEqual(exits,[1]);
 let rejectAgain;const early=createGoMenuTerminal({EventEmitter:Emitter},()=>new Promise((_resolve,fail)=>{rejectAgain=fail;}),()=>{}),earlyExits=[];early.onDidClose(value=>earlyExits.push(value));early.open();await new Promise(resolve=>setImmediate(resolve));
 early.confirmOriginalExit(0);assert.deepEqual(earlyExits,[]);rejectAgain(Error('late reply failure'));await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(earlyExits,[1]);
});
test('Go task-list unknown result reconciles only after a proven original exit',async()=>{
 class Emitter{listeners=[];event=listener=>{this.listeners.push(listener);return{dispose(){}};};fire(value){for(const listener of this.listeners)listener(value);}}
 for(const early of [false,true]){let resolve;const terminal=createGoMenuTerminal({EventEmitter:Emitter},()=>new Promise(done=>{resolve=done;}),()=>{}),exits=[];terminal.onDidClose(value=>exits.push(value));terminal.open();await new Promise(done=>setImmediate(done));if(early)terminal.confirmOriginalExit(7);resolve({unknown:true});await new Promise(done=>setImmediate(done));if(!early){assert.deepEqual(exits,[]);terminal.confirmOriginalExit(undefined);assert.deepEqual(exits,[]);terminal.confirmOriginalExit(7);}assert.deepEqual(exits,[1]);}
});
test('first-use Go uses native admission without granting or launching in the old sandbox',async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-native-first-use-')));
 try {
  const {createGoTasks}=createRequire(import.meta.url)('./go-tasks.cjs');
  let selections=0,launches=0,writes=0;
  const api={workspace:{isTrusted:true,workspaceFolders:[{uri:{scheme:'file',fsPath:root}}],getConfiguration:()=>({inspect:()=>({}),update:()=>{writes++;}})},
   CancellationTokenSource:class{token={};cancel(){}dispose(){}},
   commands:{executeCommand:async id=>{if(id==='ynx.workbench.awaitTaskRestoration')return 1;assert.equal(id,'ynx.workbench.selectGoToolchain');selections++;return selectNativeGoToolchain({ynxDesktopGo:{selectToolchain:async()=>({effective:'after-reopen',version:'go version go1.25.7 darwin/arm64'})}});}},
   tasks:{taskExecutions:[],registerTaskProvider:()=>({dispose(){}}),executeTask:()=>{launches++;}}};
  const environment={YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROJECT_ID:'00000000-0000-4000-8000-000000000001',YNX_WORKSPACE_MODE:'local'};
  const workflow=createGoTasks(api,{subscriptions:[]},environment);
  await workflow.run();assert.equal(selections,1);assert.equal(launches,0);assert.equal(writes,0);assert.equal(environment.YNX_IDE_GO_ROOT,undefined);assert.deepEqual(workflow.status(),{running:false,configuring:false});
  api.workspace.isTrusted=false;await assert.rejects(workflow.run(),/trusted/);assert.equal(selections,1);
  api.workspace.isTrusted=true;environment.YNX_IDE_GO_ROOT='/partial-unverified';await assert.rejects(workflow.run(),/verified Go toolchain/);assert.equal(selections,1);
  delete environment.YNX_IDE_GO_ROOT;
  let reply;api.commands.executeCommand=id=>id==='ynx.workbench.awaitTaskRestoration'?Promise.resolve(1):new Promise(resolve=>reply=resolve);
  const pending=workflow.run();while(!reply)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(workflow.cancel(),true);await pending;reply({effective:'after-reopen',version:'late'});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(launches,0);assert.equal(writes,0);assert.deepEqual(workflow.status(),{running:false,configuring:false});workflow.dispose();
 } finally {await rm(root,{recursive:true,force:true});}
});
test('native Go picker cancellation crosses command RPC as a normal result, permitting retry without launch',async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-native-cancel-')));
 try {
  const {createGoTasks}=createRequire(import.meta.url)('./go-tasks.cjs');let selections=0,launches=0,writes=0;
  const api={workspace:{isTrusted:true,workspaceFolders:[{uri:{scheme:'file',fsPath:root}}],getConfiguration:()=>({inspect:()=>({}),update:()=>{writes++;}})},
   CancellationTokenSource:class{token={};cancel(){}dispose(){}},
   commands:{executeCommand:async id=>id==='ynx.workbench.awaitTaskRestoration'?1:JSON.parse(JSON.stringify(await selectNativeGoToolchain({ynxDesktopGo:{selectToolchain:async()=>{selections++;throw Object.assign(Error('Go toolchain selection cancelled.'),{cancelled:true});}}})))},
   tasks:{taskExecutions:[],registerTaskProvider:()=>({dispose(){}}),executeTask:()=>{launches++;}}};
  const workflow=createGoTasks(api,{subscriptions:[]},{YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROJECT_ID:'00000000-0000-4000-8000-000000000001',YNX_WORKSPACE_MODE:'local'});
  try {await workflow.run();await workflow.run();assert.equal(selections,2);assert.equal(launches,0);assert.equal(writes,0);assert.deepEqual(workflow.status(),{running:false,configuring:false});}
  finally{workflow.dispose();}
 }finally{await rm(root,{recursive:true,force:true});}
});
test('native Go selection preserves real errors instead of interpreting their text as cancellation',async()=>{
 const failure=Error('Go toolchain selection cancelled.');
 await assert.rejects(selectNativeGoToolchain({ynxDesktopGo:{selectToolchain:async()=>{throw failure;}}}),error=>error===failure);
});
test('native Go cancellation requires its own true DATA marker and preserves every other original failure',async()=>{
 const getter=Object.defineProperty({},'cancelled',{get(){throw Error('PRIVATE getter');}});
 const computed=Object.defineProperty({},'cancelled',{get(){return true;}});
 for(const failure of [undefined,null,false,0,{cancelled:false},{cancelled:'true'},Object.create({cancelled:true}),getter,computed]){
  await assert.rejects(selectNativeGoToolchain({ynxDesktopGo:{selectToolchain:async()=>{throw failure;}}}),error=>error===failure);
 }
});
test('actual injected native Go bridge cancellation becomes a serializable result, then selects on retry',async()=>{
 const source=await readFile(new URL('../../../desktop/macos/main.m',import.meta.url),'utf8');
 const injected=source.match(/NSString \*goScript=@"(.*)";/)[1];const posted=[];let sequence=0;
 const target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>posted.push(value)}}}};
 vm.runInNewContext(injected,{window:target,location:{pathname:'/'},crypto:{randomUUID:()=>String(++sequence)},addEventListener(){}});
 const first=selectNativeGoToolchain(target);
 target.__ynxNativeGoReply({id:posted[0].requestId,status:'cancelled',error:'Go toolchain selection cancelled.'});
 assert.deepEqual(JSON.parse(JSON.stringify(await first)),{cancelled:true});
 const retry=selectNativeGoToolchain(target);
 target.__ynxNativeGoReply({id:posted[0].requestId,status:'selected',version:'late'});
 target.__ynxNativeGoReply({id:posted[1].requestId,status:'selected',version:'go version go1.25.7 darwin/arm64'});
 assert.equal((await retry).effective,'after-reopen');assert.equal(posted.length,2);
});

async function requestFixture(selectedToolchain, actualAdmission=false, translate, projectName) {
 const parent=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-request-')));if(projectName)await mkdir(join(parent,projectName));
 const root=projectName?await realpath(join(parent,projectName)):parent,require=createRequire(import.meta.url),module={exports:{}};
 const toolchain=selectedToolchain||{root:'/fixture/go',executable:'/fixture/go/bin/go'},helpers=require('./go-toolchain.cjs'),hooks={buildExit:0};
 const originalFS=require('node:fs/promises'),observedFS={...originalFS,async realpath(...args){if(hooks.realpath)return hooks.realpath(...args);return originalFS.realpath(...args);},async lstat(...args){const stat=await originalFS.lstat(...args);if(/\/program-[a-f0-9-]+$/.test(args[0]))await hooks.afterOutputStat?.(args[0]);return stat;},async open(...args){const output=/\/program-[a-f0-9-]+$/.test(args[0]);if(output)await hooks.beforeOpen?.(...args);const handle=await originalFS.open(...args);if(output){const read=handle.read.bind(handle);handle.read=async(...values)=>{await hooks.headerRead?.();return read(...values);};}else if(hooks.afterSourceClose){const close=handle.close.bind(handle);handle.close=async()=>{await close();await hooks.afterSourceClose?.(args[0]);};}return handle;}};
 vm.runInNewContext(await readFile(new URL('./go-tasks.cjs',import.meta.url),'utf8'),{module,exports:module.exports,process,AbortController,Buffer,setTimeout:(callback,delay,...args)=>setTimeout(callback,hooks.scopeTimeoutMs??delay,...args),clearTimeout,require:name=>name==='node:fs/promises'?observedFS:name==='node:crypto'?{...require(name),randomUUID:()=>hooks.randomUUID?.()??require(name).randomUUID()}:name==='./go-embed-inputs.cjs'?(actualAdmission?require(name):{...require(name),listGoEmbedInputs:async(...args)=>hooks.embedInputs?hooks.embedInputs(...args):[]}):name==='./go-toolchain.cjs'?(actualAdmission?helpers:{...helpers,admittedToolchain:async()=>toolchain,verifyToolchain:async saved=>{if(hooks.verify)return hooks.verify(saved,toolchain);if(saved?.root!==toolchain.root)return helpers.verifyToolchain(saved,{YNX_IDE_GO_ROOT:toolchain.root});return toolchain;}}):require(name)});
 const file=join(root,'hello.go');await writeFile(file,'package main; func main() {}');
 const document={uri:{scheme:'file',fsPath:file},version:1,isDirty:false,isClosed:false,getText(){return require('node:fs').readFileSync(this.uri.fsPath,'utf8');},save:async()=>true},folder={uri:{scheme:'file',fsPath:root}},listeners=new Set(),startListeners=new Set(),editorListeners=new Set(),workspaceListeners=new Set();
 let saved,picks=0,notices=0,workflow,provider;
 const executions=[],submitted=[];
 class Task {constructor(definition,scope,name,source,execution,matchers){Object.assign(this,{definition,scope,name,source,execution,matchers});}}
 class ProcessExecution {constructor(command,args,options){Object.assign(this,{command,args,options});}}
 class CustomExecution {constructor(callback){this.callback=definition=>{this.instance=hooks.menuInstance?.()||randomUUID();return callback({...definition,__ynxGoMenuExecution:this.instance});};}}
 class EventEmitter {listeners=[];event=listener=>{this.listeners.push(listener);return{dispose(){}};};fire(value){for(const listener of this.listeners)listener(value);}}
 const api={workspace:{isTrusted:true,workspaceFolders:[folder],textDocuments:[],onDidChangeWorkspaceFolders:fn=>{workspaceListeners.add(fn);return{dispose:()=>workspaceListeners.delete(fn)};},getConfiguration:()=>({inspect:()=>({workspaceFolderValue:saved}),update:async(key,value)=>{saved=value;await hooks.update?.();}})},
  window:{activeTextEditor:{document},onDidChangeActiveTextEditor:fn=>{editorListeners.add(fn);return{dispose:()=>editorListeners.delete(fn)};},showQuickPick:async items=>{picks++;return hooks.pick?hooks.pick(items):items[0];},showInformationMessage:()=>{notices++;hooks.notice?.();return new Promise(()=>{});}},
  CancellationTokenSource:class {token={};cancel(){}dispose(){}},ConfigurationTarget:{WorkspaceFolder:3},Task,ProcessExecution,CustomExecution,EventEmitter,TaskGroup:{Build:'build',Test:'test'},TaskRevealKind:{Always:1},TaskPanelKind:{Shared:1},
  commands:{executeCommand:async(id,expected)=>{assert.equal(id,'ynx.workbench.awaitTaskRestoration');return hooks.restoration?hooks.restoration(expected):1;}},
  tasks:{taskExecutions:[],registerTaskProvider:(_type,value)=>{provider=value;return{dispose(){}};},onDidStartTask:fn=>{startListeners.add(fn);return{dispose:()=>startListeners.delete(fn)};},onDidEndTaskProcess:fn=>{listeners.add(fn);return{dispose:()=>listeners.delete(fn)};},onDidEndTask:()=>({dispose(){}}),executeTask:async task=>{
   executions.push(task.definition.stage);submitted.push(task);const execution={task,terminate(){return Promise.resolve();}};
   if(hooks.execute){const reply=hooks.execute(task,execution,listeners);if(hooks.signalStart)for(const fn of startListeners)fn({execution});return reply;}
   if(hooks.signalStart)for(const fn of startListeners)fn({execution});
   if(task.definition.stage==='build' && hooks.buildExit===0){const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);}
   setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:task.definition.stage==='build'?hooks.buildExit:task.definition.stage==='test'?(hooks.testExit??0):0});});return execution;
  }} };
 // Plain fixture documents emulate the TextDocument.getText API. Tests that
 // model an unsaved buffer supply their own captured text explicitly.
 let fixtureDocuments=api.workspace.textDocuments;
 Object.defineProperty(api.workspace,'textDocuments',{configurable:true,get(){for(const item of fixtureDocuments||[])if(item && !item.getText && item.uri?.scheme==='file')item.getText=function(){return require('node:fs').readFileSync(this.uri.fsPath,'utf8');};return fixtureDocuments;},set(value){fixtureDocuments=value;}});
 const environment={YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROJECT_ID:'00000000-0000-4000-8000-000000000001',YNX_WORKSPACE_MODE:'local'};
 if(actualAdmission)Object.assign(environment,{YNX_IDE_GO_ROOT:toolchain.root,YNX_IDE_GO_ENTRY:toolchain.executable,YNX_IDE_GO_VERSION:toolchain.version,YNX_IDE_GO_SHA:toolchain.binarySha256});
 const open=()=>workflow=module.exports.createGoTasks(api,{subscriptions:[]},environment,translate);open();
 return {api,hooks,environment,executions,submitted,get saved(){return saved;},set saved(value){saved=value;},get workflow(){return workflow;},get provider(){return provider;},open,counts:()=>({picks,notices}),signalStart(execution){for(const fn of startListeners)fn({execution});},workspaceChanged(){for(const fn of workspaceListeners)fn({added:[],removed:[]});},switchEditor(value){api.window.activeTextEditor=value?{document:value}:undefined;for(const fn of editorListeners)fn(api.window.activeTextEditor);},document,async close(){workflow.dispose();await rm(parent,{recursive:true,force:true});}};
}

test('current-file Go run uses the selected package without changing the saved project target',async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();const saved=JSON.stringify(f.saved),root=f.api.workspace.workspaceFolders[0].uri.fsPath,dir=join(root,'sub');await mkdir(dir);const file=join(dir,'main.go');await writeFile(file,'package main\nfunc main() {}\n');
  const doc={uri:{scheme:'file',fsPath:file},languageId:'go',version:1,isDirty:false,isClosed:false,getText:()=>createRequire(import.meta.url)('node:fs').readFileSync(file,'utf8'),save:async()=>true};f.switchEditor(doc);
  await f.workflow.run({currentFile:true});assert.equal(f.submitted[0].definition.target,'sub');assert.equal(JSON.stringify(f.saved),saved);
  await f.workflow.run();assert.equal(f.submitted[2].definition.target,'.');assert.equal(JSON.stringify(f.saved),saved);
 }finally{await f.close();}
});
test('admitted Go runs the selected subpackage without changing the saved project target',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);let output='';
 try{
  const project=f.environment.YNX_LOCAL_WORKSPACE,dir=join(project,'sub'),file=join(dir,'main.go');await mkdir(dir);
  await writeFile(join(project,'go.mod'),'module example.test/current\n\ngo 1.25\n');await writeFile(f.document.uri.fsPath,'package main\nfunc main(){println("ROOT_PACKAGE")}\n');await writeFile(file,'package main\nfunc main(){println("SELECTED_PACKAGE")}\n');
  f.hooks.execute=async(task,execution,listeners)=>{const child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>output+=part);child.once('close',code=>{for(const listener of listeners)listener({execution,exitCode:code??1});});return execution;};
  await f.workflow.configure();const saved=JSON.stringify(f.saved),doc={uri:{scheme:'file',fsPath:file},languageId:'go',version:1,isDirty:false,isClosed:false,getText:()=>createRequire(import.meta.url)('node:fs').readFileSync(file,'utf8'),save:async()=>true};f.switchEditor(doc);
  assert.equal((await f.workflow.run({currentFile:true})).exitCode,0);assert.match(output,/SELECTED_PACKAGE/);assert.doesNotMatch(output,/ROOT_PACKAGE/);assert.equal(f.submitted[0].definition.target,'sub');assert.equal(JSON.stringify(f.saved),saved);
 }finally{await f.close();}
});
test('Go project commands preserve unknown restoration when the execution snapshot is missing',async()=>{
 const f=await requestFixture();try{
  for(const missing of [undefined,null,{},[null],[{}],[{task:{}}],[{task:{definition:[]}}]]){
   f.api.tasks.taskExecutions=missing;assert.equal(f.workflow.status().running,true);await assert.rejects(f.workflow.configure(),/task.*terminal/i);assert.deepEqual(f.executions,[]);assert.equal(f.counts().picks,0);
  }
  f.api.tasks.taskExecutions=[];await f.workflow.configure();assert.equal(f.workflow.status().running,false);assert.equal(f.counts().picks,1);
 }finally{await f.close();}
});

test('a saved Go embed editor does not test externally replaced resource bytes',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),actualAdmission=process.env.YNX_TEST_REAL_GO_VERIFY==='1';
 const toolchain=actualAdmission?await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root):{root,executable:join(root,'bin','go'),version:'real fixture'},f=await requestFixture(toolchain,actualAdmission);let output='';
 try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt'),intended='editor',replacement='other!';await writeFile(asset,intended);
  await writeFile(f.document.uri.fsPath,'package main\nimport _ "embed"\n//go:embed message.txt\nvar message string\nfunc main() {}\n');
  await writeFile(join(f.environment.YNX_LOCAL_WORKSPACE,'value_test.go'),'package main\nimport "testing"\nfunc TestValue(t *testing.T){if message!="other!" {t.Fatal("not replacement")}}\n');
  const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url)),{DocumentDataExt}=runtime('@theia/plugin-ext/lib/plugin/document-data'),{URI}=runtime('@theia/core/shared/vscode-uri');
  let model;const proxy={$trySaveDocument:async()=>{await writeFile(asset,intended);await writeFile(asset,replacement);model.acceptIsDirty(false);return true;}};
  model=new DocumentDataExt(proxy,URI.file(asset),[intended],'\n','plaintext',1,true,'utf8');const document=model.document;
  f.api.workspace.textDocuments=[f.document,document];f.hooks.embedInputs=()=>[asset];
  f.hooks.execute=async(task,execution,listeners)=>{const child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>output+=part);child.once('close',code=>{for(const listener of listeners)listener({execution,exitCode:code??1});});return execution;};
  await assert.rejects(f.workflow.test(),/embedded.*editor|editor.*embedded/i);assert.deepEqual(f.executions,[]);assert.equal(output,'');assert.equal(await readFile(asset,'utf8'),replacement);
 }finally{await f.close();}
});
for(const [name,encoding,text,initialBom] of [
 ['default UTF-8',undefined,'hello 世界',false],['UTF-8','utf8','hello 世界',false],['UTF-8 preserved BOM','utf8','hello 世界',true],
 ['UTF-8 with BOM','utf8bom','hello 世界',false],['UTF-16 LE','utf16le','hello 世界',false],['UTF-16 BE','utf16be','hello 世界',false],
 ['Windows-1252','windows1252','Euro €',false],['Shift JIS','shiftjis','日本語',false],
 ['UTF-8 user-leading FEFF','utf8','\ufeffhello',false],['UTF-8 BOM and user-leading FEFF','utf8bom','\ufeffhello',false],
 ['UTF-16 LE user-leading FEFF','utf16le','\ufeffhello',false],['UTF-16 BE user-leading FEFF','utf16be','\ufeffhello',false],
 ['empty UTF-8 BOM','utf8bom','',false],['empty UTF-16 LE','utf16le','',false],['empty UTF-16 BE','utf16be','',false],
])test(`Go embedded editor verifies Theia ${name} bytes`,async()=>{
 const f=await requestFixture();try{
  const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');const {EncodingService}=runtime('@theia/core/lib/common/encoding-service'),service=new EncodingService();
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt'),initial=Buffer.from(initialBom?[0xef,0xbb,0xbf]:[0x41]);await writeFile(asset,initial);
  const options=await service.toResourceEncoding(encoding,{read:async count=>initial.subarray(0,count)}),expected=Buffer.from(service.encode(text,options).buffer);
  const document={uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,encoding,getText:()=>text,save:async()=>{await writeFile(asset,expected);document.isDirty=false;return true;}};
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document,document];
  assert.equal((await f.workflow.test()).exitCode,0);assert.deepEqual(f.executions,['test']);assert.deepEqual(await readFile(asset),expected);
 }finally{await f.close();}
});
for(const initialBom of [false,true])test(`Go embedded editor rejects an unexpected ${initialBom?'removed':'added'} UTF-8 BOM`,async()=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt'),text='content',bom=Buffer.from([0xef,0xbb,0xbf]);
  await writeFile(asset,Buffer.concat([initialBom?bom:Buffer.alloc(0),Buffer.from(text)]));
  const document={uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,encoding:'utf8',getText:()=>text,save:async()=>{await writeFile(asset,Buffer.concat([initialBom?Buffer.alloc(0):bom,Buffer.from(text)]));document.isDirty=false;return true;}};
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document,document];await assert.rejects(f.workflow.test(),/embedded.*editor/i);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('unsupported Go embedded editor encoding stops before its save',async()=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'original');let saves=0;
  const document={uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,encoding:'not-an-encoding',getText:()=> 'edited',save:async()=>{saves++;return true;}};
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document,document];await assert.rejects(f.workflow.test(),/encoding cannot be verified/i);
  assert.equal(saves,0);assert.deepEqual(f.executions,[]);assert.equal(await readFile(asset,'utf8'),'original');
 }finally{await f.close();}
});
test('lossy Go embedded editor encoding cannot authorize a task',async()=>{
 const f=await requestFixture();try{
  const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');const {EncodingService}=runtime('@theia/core/lib/common/encoding-service'),service=new EncodingService();
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'original');const encoded=Buffer.from(service.encode('日本語',{encoding:'windows1252',hasBOM:false}).buffer);
  const document={uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,encoding:'windows1252',getText:()=> '日本語',save:async()=>{await writeFile(asset,encoded);document.isDirty=false;return true;}};
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document,document];await assert.rejects(f.workflow.test(),/embedded.*editor/i);
  assert.deepEqual(f.executions,[]);assert.deepEqual(await readFile(asset),encoded);
 }finally{await f.close();}
});
test('a Go embedded editor encoding change during save cannot authorize a task',async()=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'hello');
  const document={uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,encoding:'utf8',getText:()=> 'hello',save:async()=>{document.encoding='windows1252';document.isDirty=false;return true;}};
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document,document];await assert.rejects(f.workflow.test(),/embedded.*editor/i);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('an embedded editor changing while its verification handle closes cannot authorize a task',async()=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'original');let text='saved';
  const document={uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,encoding:'utf8bom',getText:()=>text,save:async()=>{await writeFile(asset,'\ufeffsaved');document.isDirty=false;return true;}};
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document,document];f.hooks.afterSourceClose=async file=>{if(file===asset)text='changed';};
  await assert.rejects(f.workflow.test(),/embedded.*editor/i);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
for(const [name,encoding,text,initialBom] of [['Shift JIS','shiftjis','日本語',false],['UTF-8 leading FEFF','utf8','\ufeffhello',false],['UTF-16 LE multiline','utf16le','第一行\n第二行',false],['UTF-8 preserved BOM','utf8','hello',true]])test(`admitted Go compiler embeds the exact ${name} bytes saved by Theia`,{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),actualAdmission=process.env.YNX_TEST_REAL_GO_VERIFY==='1';
 const toolchain=actualAdmission?await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root):{root,executable:join(root,'bin','go'),version:'real fixture'},f=await requestFixture(toolchain,actualAdmission);let output='';
 try{
  const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');const {EncodingService}=runtime('@theia/core/lib/common/encoding-service'),service=new EncodingService();
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt'),initial=Buffer.concat([initialBom?Buffer.from([0xef,0xbb,0xbf]):Buffer.alloc(0),Buffer.from('original')]);await writeFile(asset,initial);
  const options=await service.toResourceEncoding(encoding,{read:async count=>initial.subarray(0,count)}),expected=Buffer.from(service.encode(text,options).buffer);
  await writeFile(f.document.uri.fsPath,'package main\nimport _ "embed"\n//go:embed message.txt\nvar message []byte\nfunc main() {}\n');
  await writeFile(join(f.environment.YNX_LOCAL_WORKSPACE,'value_test.go'),`package main\nimport ("testing";"encoding/hex")\nfunc TestValue(t *testing.T){if hex.EncodeToString(message)!="${expected.toString('hex')}" {t.Fatal("wrong embedded bytes")}}\n`);
  const {DocumentDataExt}=runtime('@theia/plugin-ext/lib/plugin/document-data'),{URI}=runtime('@theia/core/shared/vscode-uri');let model;
  const proxy={$trySaveDocument:async()=>{await writeFile(asset,expected);model.acceptIsDirty(false);return true;}};
  model=new DocumentDataExt(proxy,URI.file(asset),text.split('\n'),'\n','plaintext',1,true,encoding);const document=model.document;
  f.api.workspace.textDocuments=[f.document,document];f.hooks.execute=async(task,execution,listeners)=>{const child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>output+=part);child.once('close',code=>{for(const listener of listeners)listener({execution,exitCode:code??1});});return execution;};
  const result=await f.workflow.test();assert.equal(result.exitCode,0,output);assert.deepEqual(await readFile(asset),expected);assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
for(const preserve of [true,false])test(`Go source also embedded ${preserve?'preserves':'cannot silently lose'} its original UTF-8 BOM`,async()=>{
 const f=await requestFixture();try{
  const file=f.document.uri.fsPath,text='package main\nfunc main() {}\n',bom=Buffer.from([0xef,0xbb,0xbf]);await writeFile(file,Buffer.concat([bom,Buffer.from(text)]));
  f.document.encoding='utf8';f.document.getText=()=>text;f.document.save=async()=>{await writeFile(file,Buffer.concat([preserve?bom:Buffer.alloc(0),Buffer.from(text)]));return true;};
  f.hooks.embedInputs=()=>[file];f.api.workspace.textDocuments=[f.document];
  if(preserve){assert.equal((await f.workflow.test()).exitCode,0);assert.deepEqual(f.executions,['test']);}
  else {await assert.rejects(f.workflow.test(),/embedded.*editor/i);assert.deepEqual(f.executions,[]);}
 }finally{await f.close();}
});
test('a saved Go editor does not test externally replaced source as its own',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),actualAdmission=process.env.YNX_TEST_REAL_GO_VERIFY==='1';
 const toolchain=actualAdmission?await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root):{root,executable:join(root,'bin','go'),version:'real fixture'},f=await requestFixture(toolchain,actualAdmission);let output='';
 try{
  const intended='package main\nfunc Value() int { return 1 }\nfunc main() {}\n',replacement='package main\nfunc Value() int { return 2 }\nfunc main() {}\n';
  await writeFile(join(f.environment.YNX_LOCAL_WORKSPACE,'value_test.go'),'package main\nimport "testing"\nfunc TestValue(t *testing.T){if Value()!=2 {t.Fatal("not replacement")}}\n');
  f.document.getText=()=>intended;f.document.save=async()=>{await writeFile(f.document.uri.fsPath,intended);await writeFile(f.document.uri.fsPath,replacement);return true;};f.api.workspace.textDocuments=[f.document];
  f.hooks.execute=async(task,execution,listeners)=>{const child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>output+=part);child.once('close',code=>{for(const listener of listeners)listener({execution,exitCode:code??1});});return execution;};
  await assert.rejects(f.workflow.test(),/disk.*editor|editor.*disk/i);assert.deepEqual(f.executions,[]);assert.equal(output,'');assert.equal(await readFile(f.document.uri.fsPath,'utf8'),replacement);
 }finally{await f.close();}
});
for(const bom of [false,true])test(`saved Go source with CRLF ${bom?'and BOM':'without BOM'} can run`,async()=>{
 const f=await requestFixture();try{
  const text='package main\r\nfunc main() { println("你好") }\r\n';f.document.getText=()=>text;f.document.save=async()=>{await writeFile(f.document.uri.fsPath,(bom?'\ufeff':'')+text);return true;};f.api.workspace.textDocuments=[f.document];
  assert.equal((await f.workflow.test()).exitCode,0);assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
test('Go source changed while its verification handle closes is not dispatched',async()=>{
 const f=await requestFixture();try{
  let text='package main; func main() {}';f.document.getText=()=>text;f.api.workspace.textDocuments=[f.document];
  f.hooks.afterSourceClose=async file=>{if(file===f.document.uri.fsPath){text='package main; func main() { println(1) }';f.document.version++;}};
  await assert.rejects(f.workflow.test(),/disk.*editor/i);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('Go source replaced while its verification handle closes is not adopted as the saved input',async()=>{
 const f=await requestFixture();try{
  const intended='package main; func main() {}',replacement='package main; func main() { println(1) }';let changed=false;
  f.document.getText=()=>intended;f.document.save=async()=>{await writeFile(f.document.uri.fsPath,intended);return true;};f.api.workspace.textDocuments=[f.document];
  f.hooks.afterSourceClose=async file=>{if(!changed&&file===f.document.uri.fsPath){changed=true;await writeFile(file,replacement);}};
  await assert.rejects(f.workflow.test(),/disk.*editor/i);assert.equal(changed,true);assert.deepEqual(f.executions,[]);assert.equal(await readFile(f.document.uri.fsPath,'utf8'),replacement);
 }finally{await f.close();}
});
test('unavailable saved Go editor content cannot authorize a task',async()=>{
 const f=await requestFixture();try{f.document.getText=()=>undefined;f.api.workspace.textDocuments=[f.document];await assert.rejects(f.workflow.test(),/disk.*editor/i);assert.deepEqual(f.executions,[]);}finally{await f.close();}
});
test('a real Theia Go document rejects different saved bytes before task dispatch',async()=>{
 const f=await requestFixture();try{
  const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url)),{DocumentDataExt}=runtime('@theia/plugin-ext/lib/plugin/document-data'),{URI}=runtime('@theia/core/shared/vscode-uri');
  const intended='package main; func main() {}',replacement='package main; func main() { println(1) }';
  const proxy={$trySaveDocument:async()=>{await writeFile(f.document.uri.fsPath,replacement);return true;}};
  const document=new DocumentDataExt(proxy,URI.file(f.document.uri.fsPath),[intended],'\n','go',1,false,'utf8').document;
  f.api.workspace.textDocuments=[document];f.switchEditor(document);
  await assert.rejects(f.workflow.test(),/disk.*editor/i);assert.deepEqual(f.executions,[]);assert.equal(await readFile(f.document.uri.fsPath,'utf8'),replacement);
 }finally{await f.close();}
});
test('a saved Go module with different disk content does not authorize a task',async()=>{
 const f=await moduleSaveFixture();try{
  const original='module example.test/editor\ngo 1.25\n',replacement='module example.test/other\ngo 1.25\n';
  f.descriptor.getText=()=>original;f.descriptor.save=async()=>{await writeFile(f.descriptor.uri.fsPath,replacement);f.descriptor.isDirty=false;return true;};
  await assert.rejects(f.workflow.test(),/disk.*editor/i);assert.deepEqual(f.executions,[]);assert.equal(await readFile(f.descriptor.uri.fsPath,'utf8'),replacement);
 }finally{await f.close();}
});
test('Go Project Test uses the actual offline compiler and reports a real test failure',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),actualAdmission=process.env.YNX_TEST_REAL_GO_VERIFY==='1';
 const toolchain=actualAdmission?await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root):{root,executable:join(root,'bin','go'),version:'real fixture'},f=await requestFixture(toolchain,actualAdmission);let output='';
 try {
  await writeFile(f.document.uri.fsPath,'package main\nfunc Value() int { return 42 }\nfunc main() { println("original Go program") }\n');
  const testFile=join(f.environment.YNX_LOCAL_WORKSPACE,'value_test.go');
  const source=want=>`package main\nimport "testing"\nfunc TestValue(t *testing.T) { if Value() != ${want} { t.Fatal("wrong value") } }\n`;
  await writeFile(testFile,source(42));
  f.hooks.execute=async(task,execution,listeners)=>{
   const child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe']});
   child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>output+=part);
   execution.terminate=()=>new Promise((resolve,reject)=>{if(child.exitCode!==null)return resolve();child.once('close',resolve);if(!child.kill('SIGTERM'))reject(Error('fixture termination unavailable'));});
   child.once('error',error=>{output+=String(error);for(const listener of listeners)listener({execution,exitCode:1});});
   child.once('close',code=>{for(const listener of listeners)listener({execution,exitCode:code??1});});
   return execution;
  };
  assert.equal((await f.workflow.test()).exitCode,0);assert.match(output,/PASS/);
  await writeFile(testFile,source(0));output='';assert.equal((await f.workflow.test()).exitCode,1);assert.match(output,/wrong value/);
  await writeFile(testFile,source(42));await writeFile(join(f.environment.YNX_LOCAL_WORKSPACE,'go.mod'),'module example.test/ynxfixture\n\ngo 1.25\n');f.saved=undefined;output='';
  assert.equal((await f.workflow.test()).exitCode,0);assert.match(output,/PASS/);assert.deepEqual(Array.from(f.submitted.at(-1).execution.args),['test','-mod=readonly','-count=1','-v','.']);
  output='';assert.equal((await f.workflow.build()).exitCode,0);assert.doesNotMatch(output,/original Go program/);
  output='';assert.equal((await f.workflow.run()).exitCode,0);assert.match(output,/original Go program/);assert.deepEqual(f.executions,['test','test','test','build','build','run']);
 }finally{await f.close();}
});

test('Go Project Test first configuration continues once with its notice open and uses the offline task terminal',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  await writeFile(f.document.uri.fsPath,'package library\nfunc Value() int { return 42 }\n');
  assert.equal((await f.workflow.test()).exitCode,0);assert.deepEqual(f.executions,['test']);assert.deepEqual(f.counts(),{picks:1,notices:1});
  const task=f.submitted[0];assert.equal(task.execution.command,'/fixture/go/bin/go');assert.deepEqual(Array.from(task.execution.args),['test','-count=1','-v','.']);
  assert.equal(task.execution.options.cwd,join(f.document.uri.fsPath,'..'));assert.equal(task.execution.options.env.GOPROXY,'off');assert.equal(task.execution.options.env.GOSUMDB,'off');assert.equal(task.execution.options.env.GOTOOLCHAIN,'local');assert.equal(task.execution.options.env.CGO_ENABLED,'0');
  assert.equal(task.group,'test');assert.equal(task.presentationOptions.panel,1);assert.equal(task.presentationOptions.reveal,1);assert.deepEqual(Array.from(task.matchers),['$ynx-go-compile']);
  assert.equal((await f.workflow.run()).exitCode,0);assert.deepEqual(f.executions,['test','build','run']);assert.equal(f.counts().picks,1);
  f.workflow.dispose();f.open();await f.workflow.test();assert.equal(f.counts().picks,1);assert.equal(f.executions.at(-1),'test');assert.equal(f.workflow.status().running,false);
 }finally{await f.close();}
});
test('Go Project Build saves sources and reports the original build without launching the program',async()=>{
 const f=await requestFixture();try{
  let saves=0;f.document.save=async()=>{saves++;return true;};f.api.workspace.textDocuments=[f.document];
  assert.equal((await f.workflow.build()).exitCode,0);assert.equal(saves,1);assert.deepEqual(f.executions,['build']);
  f.hooks.buildExit=1;assert.equal((await f.workflow.build()).exitCode,1);assert.deepEqual(f.executions,['build','build']);
 }finally{await f.close();}
});
test('Go build saves an open go:embed input before dispatch',async()=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'old');
  await writeFile(f.document.uri.fsPath,'package main\nimport _ "embed"\n//go:embed message.txt\nvar message string\nfunc main(){println(message)}\n');
  let saves=0;const document={uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;await writeFile(asset,'new');document.isDirty=false;return true;}};
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document,document];assert.equal((await f.workflow.build()).exitCode,0);
  assert.equal(saves,1);assert.equal(await readFile(asset,'utf8'),'new');
 }finally{await f.close();}
});
test('a replaced embedded editor is not saved after an asynchronous identity check',async()=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'original');let saves=0,replaced=false;
  const make=()=>({uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;await writeFile(asset,'overwritten');return true;}});
  const original=make(),replacement=make();f.api.workspace.textDocuments=[f.document,original];f.hooks.embedInputs=()=>[asset];
  f.hooks.realpath=async file=>{const value=await realpath(file);if(file===asset&&!replaced){replaced=true;f.api.workspace.textDocuments=[f.document,replacement];}return value;};
  await assert.rejects(f.workflow.build(),/embedded resource changed/i);assert.equal(replaced,true);assert.equal(saves,0);assert.equal(await readFile(asset,'utf8'),'original');assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('Go build saves an embedded file opened with alternate path casing',async t=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'Message.txt'),alternate=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'old');
  try{await readFile(alternate);}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  let saves=0;const document={uri:{scheme:'file',fsPath:alternate},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;await writeFile(alternate,'new');document.isDirty=false;return true;}};
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document,document];assert.equal((await f.workflow.build()).exitCode,0);
  assert.equal(saves,1);assert.equal(await readFile(asset,'utf8'),'new');
 }finally{await f.close();}
});
test('Go build refuses an unsaved source editor with alternate project path casing',async t=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,source=join(root,'Extra.go'),alternate=join(root.toLowerCase(),'extra.go');await writeFile(source,'package main\n// original\n');
  try{await readFile(alternate);}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  let saves=0;const document={uri:{scheme:'file',fsPath:alternate},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;return true;}};
  f.api.workspace.textDocuments=[f.document,document];
  await assert.rejects(f.workflow.build(),/Go source.*path|Save the Go sources/i);assert.equal(saves,0);assert.deepEqual(f.executions,[]);assert.equal(await readFile(source,'utf8'),'package main\n// original\n');
 }finally{await f.close();}
});
for(const name of ['go.mod','go.sum'])test(`Go build refuses an unsaved ${name} editor using alternate project casing`,async t=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,manifest=join(root,'go.mod'),file=join(root,name),alternate=join(root.toLowerCase(),name);
  await writeFile(manifest,'module example.test/original\n\ngo 1.25\n');if(name==='go.sum')await writeFile(file,'original checksum\n');
  try{await readFile(alternate);}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  let saves=0;const document={uri:{scheme:'file',fsPath:alternate},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;return true;}};f.api.workspace.textDocuments=[f.document,document];
  await assert.rejects(f.workflow.build(),/Go (?:project|module).*path|Save the Go sources/i);assert.equal(saves,0);assert.deepEqual(f.executions,[]);
  assert.equal(await readFile(file,'utf8'),name==='go.mod'?'module example.test/original\n\ngo 1.25\n':'original checksum\n');
 }finally{await f.close();}
});
test('a module editor opened through an alternate path during build prevents Go launch',async t=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,file=join(root,'go.mod'),alternate=join(root.toLowerCase(),'go.mod');await writeFile(file,'module example.test/original\n\ngo 1.25\n');
  try{await readFile(alternate);}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  let saves=0;const document={uri:{scheme:'file',fsPath:alternate},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;return true;}};
  f.hooks.execute=async(task,execution,listeners)=>{const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);f.api.workspace.textDocuments.push(document);setImmediate(()=>{for(const listener of listeners)listener({execution,exitCode:0});});return execution;};
  await assert.rejects(f.workflow.run(),/Go module.*path/i);assert.equal(saves,0);assert.deepEqual(f.executions,['build']);assert.equal(await readFile(file,'utf8'),'module example.test/original\n\ngo 1.25\n');
 }finally{await f.close();}
});
test('Go build refuses two source editors linked to the same file before saving either',async()=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,first=join(root,'first.go'),second=join(root,'second.go');await writeFile(first,'package main\n// original\n');await (await import('node:fs/promises')).link(first,second);
  let saves=0;const make=(file,text)=>{const document={uri:{scheme:'file',fsPath:file},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;await writeFile(file,text);document.isDirty=false;return true;}};return document;};
  f.api.workspace.textDocuments=[f.document,make(first,'first editor'),make(second,'second editor')];
  await assert.rejects(f.workflow.build(),/multiple.*Go source|Go source.*multiple/i);assert.equal(saves,0);assert.deepEqual(f.executions,[]);
  assert.equal(await readFile(first,'utf8'),'package main\n// original\n');assert.equal(await readFile(second,'utf8'),'package main\n// original\n');
 }finally{await f.close();}
});
test('a source editor opened through an alternate project path during build prevents launch',async t=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,source=join(root,'Extra.go'),alternate=join(root.toLowerCase(),'extra.go');await writeFile(source,'package main\n// original\n');
  try{await readFile(alternate);}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  let saves=0;const document={uri:{scheme:'file',fsPath:alternate},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;return true;}};
  f.hooks.execute=async(task,execution,listeners)=>{const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);f.api.workspace.textDocuments.push(document);setImmediate(()=>{for(const listener of listeners)listener({execution,exitCode:0});});return execution;};
  await assert.rejects(f.workflow.run(),/Go source.*path/i);assert.equal(saves,0);assert.deepEqual(f.executions,['build']);assert.equal(await readFile(source,'utf8'),'package main\n// original\n');
 }finally{await f.close();}
});
test('two differently cased editors of one embedded file cannot overwrite one another',async t=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'Message.txt'),alternate=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'original');
  try{await readFile(alternate);}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  let saves=0;const make=file=>({uri:{scheme:'file',fsPath:file},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;return true;}});
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document,make(asset),make(alternate)];
  await assert.rejects(f.workflow.build(),/multiple open editors/i);assert.equal(saves,0);assert.equal(await readFile(asset,'utf8'),'original');assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('a differently cased embedded editor opened during build prevents program launch',async t=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'Message.txt'),alternate=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'original');
  try{await readFile(alternate);}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  let saves=0;const document={uri:{scheme:'file',fsPath:alternate},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;return true;}};
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document];
  f.hooks.execute=async(task,execution,listeners)=>{
   const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);
   f.api.workspace.textDocuments.push(document);setImmediate(()=>{for(const listener of listeners)listener({execution,exitCode:0});});return execution;
  };
  await assert.rejects(f.workflow.run(),/embedded resource changed/i);assert.equal(saves,0);assert.deepEqual(f.executions,['build']);assert.equal(await readFile(asset,'utf8'),'original');
 }finally{await f.close();}
});
test('an embedded editor with alternate parent casing cannot be silently ignored',async t=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,asset=join(root,'Message.txt'),alternate=join(root.toLowerCase(),'message.txt');await writeFile(asset,'original');
  try{await readFile(alternate);}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  if(alternate===asset){t.skip('no distinct alternate path');return;}
  let saves=0;const document={uri:{scheme:'file',fsPath:alternate},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;return true;}};
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document,document];
  await assert.rejects(f.workflow.build(),error=>/embedded resource changed/i.test(error.message) && !!error.cause);assert.equal(saves,0);assert.deepEqual(f.executions,[]);assert.equal(await readFile(asset,'utf8'),'original');
 }finally{await f.close();}
});
test('a different hard-link path cannot authorize an embedded resource save',async()=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'resource.txt'),alternate=join(f.environment.YNX_LOCAL_WORKSPACE,'other.txt');await writeFile(asset,'original');await (await import('node:fs/promises')).link(asset,alternate);
  let saves=0;const document={uri:{scheme:'file',fsPath:alternate},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;return true;}};
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document,document];
  await assert.rejects(f.workflow.build(),error=>/embedded resource changed/i.test(error.message) && !!error.cause);assert.equal(saves,0);assert.equal(await readFile(asset,'utf8'),'original');assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('a changing embed listing prevents Go build dispatch',async()=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'old');let calls=0;
  f.hooks.embedInputs=()=>++calls===1?[asset]:[];await assert.rejects(f.workflow.build(),/embedded resource changed/i);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('an embed wildcard gaining a file during build prevents program launch',async()=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,first=join(root,'first.txt'),later=join(root,'later.txt');await writeFile(first,'first');let calls=0;
  f.hooks.embedInputs=()=>++calls<=2?[first]:[first,later];
  f.hooks.execute=async(task,execution,listeners)=>{
   const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);await writeFile(later,'later');
   setImmediate(()=>{for(const listener of listeners)listener({execution,exitCode:0});});return execution;
  };
  await assert.rejects(f.workflow.run(),/embedded resource changed/i);assert.deepEqual(f.executions,['build']);assert.equal(await readFile(later,'utf8'),'later');
 }finally{await f.close();}
});
test('an embedded resource changed during Go build prevents program launch',async()=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'original');f.hooks.embedInputs=()=>[asset];
  f.hooks.execute=async(task,execution,listeners)=>{
   const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);
   await writeFile(asset,'changed during build');setImmediate(()=>{for(const listener of listeners)listener({execution,exitCode:0});});return execution;
  };
  await assert.rejects(f.workflow.run(),/embedded resource changed/i);assert.deepEqual(f.executions,['build']);assert.equal(await readFile(asset,'utf8'),'changed during build');
 }finally{await f.close();}
});
for(const phase of [1,2,3])test(`cancelling Go embed discovery ${phase} stops the original workflow`,async()=>{
 const f=await requestFixture();try{
  let entered,calls=0;const started=new Promise(resolve=>{entered=resolve;});
  f.hooks.embedInputs=(_go,_cwd,_env,_root,_test,signal)=>++calls!==phase?[]:new Promise((_resolve,reject)=>{
   signal.addEventListener('abort',()=>reject(Object.assign(Error('Go list aborted'),{code:'ABORT_ERR'})),{once:true});entered();
  });
  const pending=f.workflow.build();await started;assert.equal(f.workflow.cancel(),true);
  const result=await pending;assert.equal(result.cancelled,true);if(phase===3){assert.equal(result.observedExitCode,0);assert.equal(result.inputUnverified,true);}assert.deepEqual(f.executions,phase===3?['build']:[]);assert.equal(f.workflow.status().running,false);
  f.hooks.embedInputs=()=>[];assert.equal((await f.workflow.build()).exitCode,0);assert.deepEqual(f.executions,phase===3?['build','build']:['build']);
 }finally{await f.close();}
});
test('Go task-list cancellation preserves the observed build exit and unverified status',async()=>{
 class Emitter{listeners=[];event=listener=>{this.listeners.push(listener);return{dispose(){}};};fire(value){for(const listener of this.listeners)listener(value);}}
 const terminal=createGoMenuTerminal({EventEmitter:Emitter},async()=>({cancelled:true,observedExitCode:0,inputUnverified:true}),()=>{}),messages=[],ends=[];
 terminal.onDidWrite(value=>messages.push(value));terminal.onDidClose(value=>ends.push(value));terminal.open();await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(ends,[130]);assert.match(messages.join(''),/exit code:\s*0/i);assert.match(messages.join(''),/verification.*cancelled/i);
});
test('Go task-list cancellation reports the unverified build exit in Chinese',async()=>{
 class Emitter{listeners=[];event=listener=>{this.listeners.push(listener);return{dispose(){}};};fire(value){for(const listener of this.listeners)listener(value);}}
 const bundle=JSON.parse(await readFile(new URL('../l10n/bundle.l10n.zh-cn.json',import.meta.url),'utf8'));
 const terminal=createGoMenuTerminal({EventEmitter:Emitter},async()=>({cancelled:true,observedExitCode:0,inputUnverified:true}),()=>{},text=>bundle[text]||text),messages=[];
 terminal.onDidWrite(value=>messages.push(value));terminal.open();await new Promise(resolve=>setImmediate(resolve));
 assert.match(messages.join(''),/Go 构建进程退出码： 0/);assert.match(messages.join(''),/输入核验已取消/);
});
test('cancelling verification after Go tests preserves their observed exit',async()=>{
 const f=await requestFixture();try{
  let entered,calls=0;const started=new Promise(resolve=>{entered=resolve;});
  f.hooks.embedInputs=(_go,_cwd,_env,_root,_test,signal)=>++calls!==3?[]:new Promise((_resolve,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});entered();});
  const pending=f.workflow.test();await started;f.workflow.cancel();const result=await pending;
  assert.equal(result.cancelled,true);assert.equal(result.inputUnverified,true);assert.equal(result.observedExitCode,0);assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
test('a Go embed discovery failure keeps the original error without starting a build',async()=>{
 const f=await requestFixture(),failure=Error('original Go list failure');try{
  f.hooks.embedInputs=()=>{throw failure;};await assert.rejects(f.workflow.build(),error=>error===failure);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('a missing Go embed pattern retains its original cause and removes terminal control characters',async()=>{
 const f=await requestFixture(),diagnostic=Error('pattern assets/missing.txt: no matching files found\x1b[31m'),failure=Object.assign(Error('original listing failure',{cause:diagnostic}),{code:'YNX_GO_EMBED_UNAVAILABLE'});
 try{
  f.hooks.embedInputs=()=>{throw failure;};await assert.rejects(f.workflow.build(),error=>error.cause===failure && /assets\/missing\.txt/.test(error.message) && !error.message.includes('\x1b'));
  assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('cancelled Go embed reads remain bounded until their original replies settle',{timeout:2000},async()=>{
 const f=await requestFixture(),replies=[];try{
  f.hooks.embedInputs=()=>new Promise(resolve=>replies.push(resolve));
  for(let index=0;index<2;index++){
   const pending=f.workflow.build();while(replies.length<=index)await new Promise(resolve=>setImmediate(resolve));
   assert.equal(f.workflow.cancel(),true);assert.equal((await pending).cancelled,true);
  }
  await assert.rejects(f.workflow.build(),/discovery.*pending/i);assert.equal(replies.length,2);assert.deepEqual(f.executions,[]);
  for(const reply of replies)reply([]);await new Promise(resolve=>setImmediate(resolve));
  f.hooks.embedInputs=()=>[];assert.equal((await f.workflow.build()).exitCode,0);assert.deepEqual(f.executions,['build']);
 }finally{for(const reply of replies)reply([]);await f.close();}
});
test('different open models of an embedded resource are never saved over one another',async()=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'original');let saves=0;
  const make=()=>({uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;return true;}});
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document,make(),make()];
  await assert.rejects(f.workflow.build(),/multiple open editors/i);assert.equal(saves,0);assert.equal(await readFile(asset,'utf8'),'original');assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('an unsaved new file in an embed package is not silently omitted',async()=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'new.txt'),inputs=[];Object.defineProperty(inputs,'patternDirectories',{value:[f.environment.YNX_LOCAL_WORKSPACE]});f.hooks.embedInputs=()=>inputs;
  f.api.workspace.textDocuments=[f.document,{uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,save:async()=>assert.fail('must not save an unrelated candidate')}];
  await assert.rejects(f.workflow.build(),/save new project files/i);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('an unsaved new embedded file is detected through a case-only directory alias',async t=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,canonical=join(root,'Assets'),alias=join(root,'assets');await mkdir(canonical);
  try{if(await realpath(alias)!==canonical){t.skip('case-sensitive filesystem');return;}}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  const file=join(alias,'new.txt'),inputs=[];
  Object.defineProperty(inputs,'patternDirectories',{value:[canonical]});Object.defineProperty(inputs,'patternRecords',{value:[{directory:canonical,patterns:['*.txt']}]});f.hooks.embedInputs=()=>inputs;
  f.api.workspace.textDocuments=[f.document,{uri:{scheme:'file',fsPath:file},isClosed:false,isDirty:true,version:1,save:async()=>assert.fail('must not save an unrelated candidate')}];
  await assert.rejects(f.workflow.build(),/save new project files/i);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('a matching unsaved embedded editor opened during discovery blocks dispatch',async()=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,assets=join(root,'assets');await mkdir(assets);const file=join(assets,'later.txt'),inputs=[];let calls=0;
  Object.defineProperty(inputs,'patternDirectories',{value:[assets]});Object.defineProperty(inputs,'patternRecords',{value:[{directory:assets,patterns:['*.txt']}]});
  f.hooks.embedInputs=()=>{if(++calls===2)f.api.workspace.textDocuments=[f.document,{uri:{scheme:'file',fsPath:file},isClosed:false,isDirty:true,version:1,save:async()=>assert.fail('must not save an unrelated candidate')}];return inputs;};
  await assert.rejects(f.workflow.build(),/save new project files/i);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('an unsaved embedded editor opened during a build blocks program launch',async()=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,assets=join(root,'assets');await mkdir(assets);const file=join(assets,'later.txt'),inputs=[];
  Object.defineProperty(inputs,'patternDirectories',{value:[assets]});Object.defineProperty(inputs,'patternRecords',{value:[{directory:assets,patterns:['*.txt']}]});f.hooks.embedInputs=()=>inputs;
  f.hooks.execute=async(task,execution,listeners)=>{
   const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);
   f.api.workspace.textDocuments=[f.document,{uri:{scheme:'file',fsPath:file},isClosed:false,isDirty:true,version:1,save:async()=>assert.fail('must not save a later editor')}];
   setImmediate(()=>{for(const listener of listeners)listener({execution,exitCode:0});});return execution;
  };
  await assert.rejects(f.workflow.run(),/save new project files/i);assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('a new embedded path under a missing directory and case alias blocks dispatch',async t=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,canonical=join(root,'Assets'),alias=join(root,'assets');await mkdir(canonical);
  try{if(await realpath(alias)!==canonical){t.skip('case-sensitive filesystem');return;}}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  const file=join(alias,'new-directory','new.txt'),inputs=[];Object.defineProperty(inputs,'patternDirectories',{value:[canonical]});Object.defineProperty(inputs,'patternRecords',{value:[{directory:canonical,patterns:['*']}]});f.hooks.embedInputs=()=>inputs;
  f.api.workspace.textDocuments=[f.document,{uri:{scheme:'file',fsPath:file},isClosed:false,isDirty:true,version:1,save:async()=>assert.fail('must not save an unrelated candidate')}];
  await assert.rejects(f.workflow.build(),/save new project files/i);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('a case-only alias for an unrelated new editor does not block the build',async t=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,canonical=join(root,'Assets'),alias=join(root,'assets');await mkdir(canonical);
  try{if(await realpath(alias)!==canonical){t.skip('case-sensitive filesystem');return;}}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  const file=join(alias,'notes.md'),inputs=[];Object.defineProperty(inputs,'patternDirectories',{value:[canonical]});Object.defineProperty(inputs,'patternRecords',{value:[{directory:canonical,patterns:['*.txt']}]});f.hooks.embedInputs=()=>inputs;
  f.api.workspace.textDocuments=[f.document,{uri:{scheme:'file',fsPath:file},isClosed:false,isDirty:true,version:1,save:async()=>assert.fail('unrelated editor must not be saved')}];
  assert.equal((await f.workflow.build()).exitCode,0);assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('cancelling while resolving an embedded-editor alias does not leave the workflow waiting',{timeout:3000},async t=>{
 const f=await requestFixture();let release;try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,canonical=join(root,'Assets'),alias=join(root,'assets');await mkdir(canonical);
  try{if(await realpath(alias)!==canonical){t.skip('case-sensitive filesystem');return;}}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  const file=join(alias,'new.txt'),inputs=[];Object.defineProperty(inputs,'patternDirectories',{value:[canonical]});Object.defineProperty(inputs,'patternRecords',{value:[{directory:canonical,patterns:['*.txt']}]});f.hooks.embedInputs=()=>inputs;
  f.api.workspace.textDocuments=[f.document,{uri:{scheme:'file',fsPath:file},isClosed:false,isDirty:true,version:1,save:async()=>assert.fail('must not save candidate')}];
  f.hooks.realpath=async path=>path===alias?new Promise(resolve=>{release=()=>resolve(canonical);}):realpath(path);
  const pending=f.workflow.build();while(!release)await new Promise(resolve=>setImmediate(resolve));assert.equal(f.workflow.cancel(),true);
  const outcome=await Promise.race([pending,new Promise(resolve=>setTimeout(()=>resolve('stalled'),100))]);release();assert.notEqual(outcome,'stalled');assert.equal(outcome.cancelled,true);assert.deepEqual(f.executions,[]);
 }finally{release?.();await f.close();}
});
test('cancelled embedded-editor alias lookups remain bounded until their original replies settle',{timeout:3000},async t=>{
 const f=await requestFixture(),releases=[];try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,canonical=join(root,'Assets'),alias=join(root,'assets');await mkdir(canonical);
  try{if(await realpath(alias)!==canonical){t.skip('case-sensitive filesystem');return;}}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  const file=join(alias,'new.txt'),inputs=[];Object.defineProperty(inputs,'patternDirectories',{value:[canonical]});Object.defineProperty(inputs,'patternRecords',{value:[{directory:canonical,patterns:['*.txt']}]});f.hooks.embedInputs=()=>inputs;
  f.api.workspace.textDocuments=[f.document,{uri:{scheme:'file',fsPath:file},isClosed:false,isDirty:true,version:1,save:async()=>assert.fail('must not save candidate')}];
  f.hooks.realpath=async path=>path===alias?new Promise(resolve=>releases.push(()=>resolve(canonical))):realpath(path);
  for(let i=0;i<2;i++){const pending=f.workflow.build();while(releases.length<=i)await new Promise(resolve=>setImmediate(resolve));assert.equal(f.workflow.cancel(),true);assert.equal((await pending).cancelled,true);}
  await assert.rejects(f.workflow.build(),/path lookups.*pending/i);assert.equal(releases.length,2);assert.deepEqual(f.executions,[]);
  releases.forEach(release=>release());await new Promise(resolve=>setImmediate(resolve));f.api.workspace.textDocuments=[f.document];assert.equal((await f.workflow.build()).exitCode,0);
 }finally{releases.forEach(release=>release());await f.close();}
});
test('a stalled embedded-editor alias lookup times out without dispatch',{timeout:3000},async t=>{
 const f=await requestFixture();let release;try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,canonical=join(root,'Assets'),alias=join(root,'assets');await mkdir(canonical);
  try{if(await realpath(alias)!==canonical){t.skip('case-sensitive filesystem');return;}}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  const inputs=[];Object.defineProperty(inputs,'patternDirectories',{value:[canonical]});Object.defineProperty(inputs,'patternRecords',{value:[{directory:canonical,patterns:['*.txt']}]});f.hooks.embedInputs=()=>inputs;
  f.api.workspace.textDocuments=[f.document,{uri:{scheme:'file',fsPath:join(alias,'new.txt')},isClosed:false,isDirty:true,version:1,save:async()=>assert.fail('must not save candidate')}];
  f.hooks.scopeTimeoutMs=20;f.hooks.realpath=async path=>path===alias?new Promise(resolve=>{release=()=>resolve(canonical);}):realpath(path);
  await assert.rejects(f.workflow.build(),/path lookup timed out/i);assert.deepEqual(f.executions,[]);
 }finally{release?.();await f.close();}
});
test('a clearly unrelated unsaved path does not block an embedded-resource build',async()=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,inputs=[];let saves=0;
  Object.defineProperties(inputs,{patternDirectories:{value:[root]},patternRecords:{value:[{directory:root,patterns:['*.txt']}]}});
  f.hooks.embedInputs=()=>inputs;f.api.workspace.textDocuments=[f.document,{uri:{scheme:'file',fsPath:join(root,'notes.md')},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;return false;}}];
  assert.equal((await f.workflow.build()).exitCode,0);assert.equal(saves,0);assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('embed precheck excludes impossible suffixes but retains matched directory descendants',()=>{
 const {couldMatchGoEmbed}=createRequire(import.meta.url)('./go-embed-inputs.cjs'),root='/project';
 const check=(pattern,name)=>couldMatchGoEmbed(join(root,name),[{directory:root,patterns:[pattern]}]);
 assert.equal(check('*.txt','notes.md'),false);assert.equal(check('*.txt','notes.txt'),true);
 assert.equal(check('assets/*.txt','assets/match.txt/child.md'),true);assert.equal(check('assets/*.txt','assets/notes.md'),false);
 assert.equal(check('all:assets','assets/.hidden/file'),true);assert.equal(check('a[bc].txt','ac.txt'),true);
 assert.equal(check('*/config.json','sub/config.json'),true);assert.equal(check('*/config.json','sub/notes.json'),false);
});
test('a potentially embedded unsaved path still prevents Go build dispatch',async()=>{
 const f=await requestFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,inputs=[];let saves=0;
  Object.defineProperties(inputs,{patternDirectories:{value:[root]},patternRecords:{value:[{directory:root,patterns:['assets/*.txt']}]}});
  f.hooks.embedInputs=()=>inputs;f.api.workspace.textDocuments=[f.document,{uri:{scheme:'file',fsPath:join(root,'assets','new.txt')},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;return false;}}];
  await assert.rejects(f.workflow.build(),/save new project files/i);assert.equal(saves,0);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('Go embed input listing uses the admitted toolchain for build and test resources',{skip:!process.env.YNX_TEST_REAL_GO_ROOT},async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-embed-list-'))),go=join(await realpath(process.env.YNX_TEST_REAL_GO_ROOT),'bin','go');
 try{
  await writeFile(join(root,'main.go'),'package main\nimport _ "embed"\n//go:embed main.txt\nvar message string\nfunc main(){}\n');
  await writeFile(join(root,'main_test.go'),'package main\nimport _ "embed"\n//go:embed test.txt\nvar testMessage string\n');
  await writeFile(join(root,'main.txt'),'main');await writeFile(join(root,'test.txt'),'test');
  const {listGoEmbedInputs}=createRequire(import.meta.url)('./go-embed-inputs.cjs'),env={GO111MODULE:'off',GOWORK:'off',GOTOOLCHAIN:'local',GOENV:'off',GOPROXY:'off',GOSUMDB:'off',CGO_ENABLED:'0'};
  assert.deepEqual(await listGoEmbedInputs(go,root,env,root,false),[join(root,'main.txt')]);
  assert.deepEqual(await listGoEmbedInputs(go,root,env,root,true),[join(root,'main.txt'),join(root,'test.txt')]);
  await rm(join(root,'test.txt'));assert.deepEqual(await listGoEmbedInputs(go,root,env,root,false),[join(root,'main.txt')]);
  await assert.rejects(listGoEmbedInputs(go,root,env,root,true),/embedded resources.*unavailable/i);
  await rm(join(root,'main.txt'));await assert.rejects(listGoEmbedInputs(go,root,env,root,false),error=>/embedded resources.*unavailable/i.test(error.message) && /main\.txt/.test(error.cause?.message));
 }finally{await rm(root,{recursive:true,force:true});}
});
test('Go embed input listing follows local package dependencies and retains their missing-resource error',{skip:!process.env.YNX_TEST_REAL_GO_ROOT},async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-embed-deps-'))),go=join(await realpath(process.env.YNX_TEST_REAL_GO_ROOT),'bin','go');
 try{
  await mkdir(join(root,'sub'));await writeFile(join(root,'go.mod'),'module example.test/fixture\n\ngo 1.25\n');
  await writeFile(join(root,'main.go'),'package main\nimport "example.test/fixture/sub"\nfunc main(){println(sub.Message)}\n');
  await writeFile(join(root,'sub','sub.go'),'package sub\nimport _ "embed"\n//go:embed content.txt\nvar Message string\n');await writeFile(join(root,'sub','content.txt'),'original');
  const {listGoEmbedInputs}=createRequire(import.meta.url)('./go-embed-inputs.cjs'),env={GO111MODULE:'on',GOWORK:'off',GOTOOLCHAIN:'local',GOENV:'off',GOPROXY:'off',GOSUMDB:'off',CGO_ENABLED:'0'};
  assert.deepEqual(await listGoEmbedInputs(go,root,env,root,false),[join(root,'sub','content.txt')]);
  await rm(join(root,'sub','content.txt'));await assert.rejects(listGoEmbedInputs(go,root,env,root,false),/embedded resources.*unavailable/i);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('Go test discovers embedded resources in a test-only local dependency',{skip:!process.env.YNX_TEST_REAL_GO_ROOT},async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-test-embed-deps-'))),go=join(await realpath(process.env.YNX_TEST_REAL_GO_ROOT),'bin','go');
 try{
  await mkdir(join(root,'sub'));await writeFile(join(root,'go.mod'),'module example.test/fixture\n\ngo 1.25\n');
  await writeFile(join(root,'main.go'),'package main\nfunc main(){}\n');
  await writeFile(join(root,'main_test.go'),'package main\nimport ("testing"; "example.test/fixture/sub")\nfunc TestValue(t *testing.T){if sub.Message==""{t.Fatal("empty")}}\n');
  await writeFile(join(root,'sub','sub.go'),'package sub\nimport _ "embed"\n//go:embed content.txt\nvar Message string\n');await writeFile(join(root,'sub','content.txt'),'test data');
  const {listGoEmbedInputs}=createRequire(import.meta.url)('./go-embed-inputs.cjs'),env={GO111MODULE:'on',GOWORK:'off',GOTOOLCHAIN:'local',GOENV:'off',GOPROXY:'off',GOSUMDB:'off',CGO_ENABLED:'0'};
  assert.deepEqual(await listGoEmbedInputs(go,root,env,root,false),[]);
  assert.deepEqual(await listGoEmbedInputs(go,root,env,root,true),[join(root,'sub','content.txt')]);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('admitted Go task saves a real listed embed resource before build dispatch',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:30000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);
 try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'old');
  await writeFile(f.document.uri.fsPath,'package main\nimport _ "embed"\n//go:embed message.txt\nvar message string\nfunc main(){println(message)}\n');
  let saves=0;const document={uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;await writeFile(asset,'new');document.isDirty=false;return true;}};
  const note={uri:{scheme:'file',fsPath:join(f.environment.YNX_LOCAL_WORKSPACE,'new-notes.md')},isClosed:false,isDirty:true,version:1,save:async()=>assert.fail('unrelated document must remain unsaved')};
  f.api.workspace.textDocuments=[f.document,document,note];assert.equal((await f.workflow.build()).exitCode,0);
  assert.equal(saves,1);assert.equal(await readFile(asset,'utf8'),'new');assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('admitted Go task saves an embedded input in a local dependency before build dispatch',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:30000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);
 try{
  const workspace=f.environment.YNX_LOCAL_WORKSPACE,sub=join(workspace,'sub'),asset=join(sub,'content.txt');await mkdir(sub);
  await writeFile(join(workspace,'go.mod'),'module example.test/fixture\n\ngo 1.25\n');
  await writeFile(f.document.uri.fsPath,'package main\nimport "example.test/fixture/sub"\nfunc main(){println(sub.Message)}\n');
  await writeFile(join(sub,'sub.go'),'package sub\nimport _ "embed"\n//go:embed content.txt\nvar Message string\n');await writeFile(asset,'old');
  let saves=0;const document={uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;await writeFile(asset,'new');document.isDirty=false;return true;}};
  f.api.workspace.textDocuments=[f.document,document];assert.equal((await f.workflow.build()).exitCode,0);
  assert.equal(saves,1);assert.equal(await readFile(asset,'utf8'),'new');assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('admitted Go test saves an embedded input used only by a test dependency',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:30000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);
 try{
  const workspace=f.environment.YNX_LOCAL_WORKSPACE,sub=join(workspace,'sub'),asset=join(sub,'content.txt');await mkdir(sub);await writeFile(join(workspace,'go.mod'),'module example.test/fixture\n\ngo 1.25\n');
  await writeFile(f.document.uri.fsPath,'package main\nfunc main(){}\n');await writeFile(join(workspace,'main_test.go'),'package main\nimport ("testing"; "example.test/fixture/sub")\nfunc TestValue(t *testing.T){if sub.Message==""{t.Fatal("empty")}}\n');
  await writeFile(join(sub,'sub.go'),'package sub\nimport _ "embed"\n//go:embed content.txt\nvar Message string\n');await writeFile(asset,'old');
  let saves=0;const document={uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;await writeFile(asset,'new');document.isDirty=false;return true;}};
  f.api.workspace.textDocuments=[f.document,document];assert.equal((await f.workflow.test()).exitCode,0);assert.equal(saves,1);assert.equal(await readFile(asset,'utf8'),'new');assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
test('admitted Go listing binds a differently cased embedded editor to its original file',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:30000},async t=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);
 try{
  const workspace=f.environment.YNX_LOCAL_WORKSPACE,asset=join(workspace,'Message.txt'),alternate=join(workspace,'message.txt');await writeFile(asset,'old');
  try{await readFile(alternate);}catch(error){if(error.code==='ENOENT'){t.skip('case-sensitive filesystem');return;}throw error;}
  await writeFile(f.document.uri.fsPath,'package main\nimport _ "embed"\n//go:embed Message.txt\nvar message string\nfunc main(){println(message)}\n');
  let saves=0;const document={uri:{scheme:'file',fsPath:alternate},isClosed:false,isDirty:true,version:1,save:async()=>{saves++;await writeFile(alternate,'new');document.isDirty=false;return true;}};
  f.api.workspace.textDocuments=[f.document,document];assert.equal((await f.workflow.build()).exitCode,0);assert.equal(saves,1);assert.equal(await readFile(asset,'utf8'),'new');assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('admitted Go listing notices a new wildcard input before program launch',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:30000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);
 try{
  const workspace=f.environment.YNX_LOCAL_WORKSPACE,assets=join(workspace,'assets');await mkdir(assets);await writeFile(join(assets,'first.txt'),'first');
  await writeFile(f.document.uri.fsPath,'package main\nimport "embed"\n//go:embed assets/*.txt\nvar data embed.FS\nfunc main(){}\n');
  f.hooks.execute=async(task,execution,listeners)=>{
   const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);await writeFile(join(assets,'later.txt'),'later');
   setImmediate(()=>{for(const listener of listeners)listener({execution,exitCode:0});});return execution;
  };
  await assert.rejects(f.workflow.run(),/embedded resource changed/i);assert.deepEqual(f.executions,['build']);assert.equal(await readFile(join(assets,'later.txt'),'utf8'),'later');
 }finally{await f.close();}
});
test('Go task provider builds the current editor contents with the real toolchain',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);
 try{
  await writeFile(f.document.uri.fsPath,'package main\nimport "fmt"\nfunc main(){fmt.Print("disk")}\n');
  await f.workflow.configure();f.document.isDirty=true;
  f.document.save=async()=>{await writeFile(f.document.uri.fsPath,'package main\nimport "fmt"\nfunc main(){fmt.Print("editor")}\n');f.document.isDirty=false;return true;};
  f.api.workspace.textDocuments=[f.document];const [task]=await f.provider.provideTasks();
  f.hooks.execute=async(inner,execution,listeners)=>{execFileSync(inner.execution.command,inner.execution.args,{cwd:inner.execution.options.cwd,env:{...process.env,...inner.execution.options.env,GOMAXPROCS:'2'},timeout:110000});setImmediate(()=>{for(const listener of listeners)listener({execution,exitCode:0});});return execution;};
  const terminal=await task.execution.callback(task.definition),done=new Promise(resolve=>terminal.onDidClose(resolve));terminal.open();assert.equal(await done,0);
  const inner=f.submitted[0],output=inner.execution.args[inner.execution.args.indexOf('-o')+1];assert.equal(execFileSync(output,{encoding:'utf8'}),'editor');
 }finally{await f.close();}
});
test('Go task provider reports the real compiler exit when source changes during build',{skip:!process.env.YNX_TEST_REAL_GO_ROOT || process.platform==='win32',timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);let child,observedExit;
 try{
  await writeFile(f.document.uri.fsPath,'package main\nfunc main() {}\n');await f.workflow.configure();const [task]=await f.provider.provideTasks();
  f.hooks.execute=async(inner,execution,listeners)=>{
   child=spawn(inner.execution.command,inner.execution.args,{cwd:inner.execution.options.cwd,env:{...process.env,...inner.execution.options.env,GOMAXPROCS:'2'},stdio:'ignore'});
   child.once('error',()=>{for(const fn of listeners)fn({execution,exitCode:undefined});});
   child.once('close',code=>{observedExit=code;for(const fn of listeners)fn({execution,exitCode:code??undefined});});
   if(!child.kill('SIGSTOP'))throw Error('Could not pause the original compiler.');
   try{await writeFile(f.document.uri.fsPath,'package main\nfunc main() {}\n// changed while compiler was running\n');}
   finally{child.kill('SIGCONT');}
   return execution;
  };
  const terminal=await task.execution.callback(task.definition),messages=[];terminal.onDidWrite(value=>messages.push(value));const done=new Promise(resolve=>terminal.onDidClose(resolve));terminal.open();
  assert.equal(await done,1);assert.ok(Number.isInteger(observedExit));assert.match(messages.join(''),/could not be verified/);assert.match(messages.join(''),new RegExp(`Go build process exit code: ${observedExit}\\b`));assert.deepEqual(f.executions,['build']);
 }finally{if(child && child.exitCode===null){child.kill('SIGCONT');child.kill();}await f.close();}
});
test('Go task-list build saves the editor and propagates the original build exit',async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();f.document.isDirty=true;let saves=0;f.document.save=async()=>{saves++;f.document.isDirty=false;return true;};f.api.workspace.textDocuments=[f.document];f.hooks.buildExit=2;
  const [task]=await f.provider.provideTasks(),terminal=await task.execution.callback(task.definition),done=new Promise(resolve=>terminal.onDidClose(resolve));terminal.open();
  assert.equal(await done,2);assert.equal(saves,1);assert.deepEqual(f.executions,['build']);assert.equal(f.workflow.status().running,false);
 }finally{await f.close();}
});
test('saved Go task configuration resolves to the guarded build for its original project',async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();const folder=f.api.workspace.workspaceFolders[0],saved={definition:{type:'ynx-go-menu',target:'.'},scope:folder};
  const resolved=await f.provider.resolveTask(saved);assert.equal(typeof resolved?.execution?.callback,'function');
  let saves=0;f.document.isDirty=true;f.document.save=async()=>{saves++;f.document.isDirty=false;return true;};f.api.workspace.textDocuments=[f.document];
  const terminal=await resolved.execution.callback(resolved.definition),done=new Promise(resolve=>terminal.onDidClose(resolve));terminal.open();assert.equal(await done,0);assert.equal(saves,1);assert.deepEqual(f.executions,['build']);
  assert.equal(await f.provider.resolveTask({...saved,definition:{type:'ynx-go-menu',target:'elsewhere'}}),undefined);
  assert.equal(await f.provider.resolveTask({...saved,scope:{uri:{scheme:'file',fsPath:'/other'}}}),undefined);
 }finally{await f.close();}
});
test('Go list callback refuses a missing backend execution identity before dispatch',async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url)),{CustomExecution}=runtime('@theia/plugin-ext/lib/plugin/types-impl'),f=await requestFixture();
 try{await f.workflow.configure();f.api.CustomExecution=CustomExecution;const [task]=await f.provider.provideTasks(),terminal=await task.execution.callback(task.definition),messages=[],ends=[];terminal.onDidWrite(value=>messages.push(value));terminal.onDidClose(value=>ends.push(value));terminal.open();await new Promise(resolve=>setImmediate(resolve));assert.match(messages.join(''),/identity.*unavailable/i);assert.deepEqual(ends,[]);assert.deepEqual(f.executions,[]);}finally{await f.close();}
});
test('Go list callback confirms rejection of changed type, target or request before dispatch',async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks();
  for(const change of [{type:'other'},{target:'other'},{runId:randomUUID()}]){const terminal=await task.execution.callback({...task.definition,...change}),messages=[],ends=[];terminal.onDidWrite(value=>messages.push(value));terminal.onDidClose(value=>ends.push(value));terminal.open();await new Promise(resolve=>setImmediate(resolve));assert.match(messages.join(''),/identity.*unavailable/i);assert.deepEqual(ends,[1]);}
  assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('real Theia task provider starts the guarded Go build and reports its exit',async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const types=runtime('@theia/plugin-ext/lib/plugin/types-impl'),{Emitter}=runtime('@theia/core/lib/common/event'),{TasksExtImpl}=runtime('@theia/plugin-ext/lib/plugin/tasks/tasks');
 const f=await requestFixture();try{
  await f.workflow.configure();let saves=0;f.document.isDirty=true;f.document.save=async()=>{saves++;f.document.isDirty=false;return true;};f.api.workspace.textDocuments=[f.document];
  const folder=f.api.workspace.workspaceFolders[0];folder.uri=types.URI.file(f.environment.YNX_LOCAL_WORKSPACE);Object.assign(f.api,{Task:types.Task,ProcessExecution:types.ProcessExecution,CustomExecution:types.CustomExecution,EventEmitter:Emitter});
  let handle,complete;const finished=new Promise(resolve=>{complete=resolve;});
  const ext=new TasksExtImpl({getProxy:()=>({$registerTaskProvider(id,type){handle=id;assert.equal(type,'ynx-go-menu');},$customExecutionComplete(id,code){complete({id,code});},$unregister(){}})},{attachPtyToTerminal(_id,terminal){terminal.open();}});
  ext.registerTaskProvider('ynx-go-menu',f.provider);const [dto]=await ext.$provideTasks(handle);assert.equal(dto.executionType,'customExecution');assert.ok(dto.executionId);
  const backend={fireTaskExitedEvent(){},async run(config){return config;}};createRequire(import.meta.url)('../../../runtime/ynx-workbench/lib/cpp-task-end-reconciliation').install(backend,{env:f.environment});
  const admitted=await backend.run({...dto,_scope:folder.uri.toString(),_source:dto.source});dto.__ynxGoMenuExecution=admitted.__ynxGoMenuExecution;
  Object.defineProperty(f.api.tasks,'taskExecutions',{get:()=>ext.taskExecutions});await ext.$onDidStartTask({id:701,task:dto},701);
  assert.deepEqual(await finished,{id:701,code:0});assert.equal(saves,1);assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('real Theia task host displays an unavailable controller without claiming completion',async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const types=runtime('@theia/plugin-ext/lib/plugin/types-impl'),{Emitter}=runtime('@theia/core/lib/common/event'),{TasksExtImpl}=runtime('@theia/plugin-ext/lib/plugin/tasks/tasks');
 const f=await requestFixture();try{
  await f.workflow.configure();const folder=f.api.workspace.workspaceFolders[0];folder.uri=types.URI.file(f.environment.YNX_LOCAL_WORKSPACE);Object.assign(f.api,{Task:types.Task,ProcessExecution:types.ProcessExecution,CustomExecution:types.CustomExecution,EventEmitter:Emitter});
  let handle,completions=0;const messages=[],ext=new TasksExtImpl({getProxy:()=>({$registerTaskProvider(id){handle=id;},$customExecutionComplete(){completions++;},$unregister(){}})},{attachPtyToTerminal(_id,terminal){terminal.onDidWrite(value=>messages.push(value));terminal.open();}});
  ext.registerTaskProvider('ynx-go-menu',f.provider);const [dto]=await ext.$provideTasks(handle);await ext.$onDidStartTask({id:703,task:dto},703);await new Promise(resolve=>setImmediate(resolve));
  assert.match(messages.join(''),/identity.*unavailable/i);assert.equal(completions,0);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('real Theia task resolver restores a saved Go build into the guarded lifecycle',async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const types=runtime('@theia/plugin-ext/lib/plugin/types-impl'),{Emitter}=runtime('@theia/core/lib/common/event'),{TasksExtImpl}=runtime('@theia/plugin-ext/lib/plugin/tasks/tasks');
 const f=await requestFixture();try{
  await f.workflow.configure();let saves=0;f.document.save=async()=>{saves++;return true;};f.api.workspace.textDocuments=[f.document];
  const folder=f.api.workspace.workspaceFolders[0];folder.uri=types.URI.file(f.environment.YNX_LOCAL_WORKSPACE);Object.assign(f.api,{Task:types.Task,ProcessExecution:types.ProcessExecution,CustomExecution:types.CustomExecution,EventEmitter:Emitter});
  let handle,complete;const finished=new Promise(resolve=>{complete=resolve;});
  const ext=new TasksExtImpl({getProxy:()=>({$registerTaskProvider(id){handle=id;},$customExecutionComplete(id,code){complete({id,code});},$unregister(){}})},{attachPtyToTerminal(_id,terminal){terminal.open();}});
  ext.registerTaskProvider('ynx-go-menu',f.provider);
  const dto=await ext.$resolveTask(handle,{type:'ynx-go-menu',target:'.',label:'Build Go package',source:'YNX Go Build',scope:folder.uri.toString(),runOptions:{}},{});
  assert.equal(dto.executionType,'customExecution');assert.ok(dto.executionId);Object.defineProperty(f.api.tasks,'taskExecutions',{get:()=>ext.taskExecutions});
  dto.__ynxGoMenuExecution=randomUUID();await ext.$onDidStartTask({id:702,task:dto},702);assert.deepEqual(await finished,{id:702,code:0});assert.equal(saves,1);assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('Go task-list build rejects configuration changed after task enumeration',async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks();f.saved={...f.saved,target:'other'};
  const terminal=await task.execution.callback(task.definition),messages=[],done=new Promise(resolve=>terminal.onDidClose(resolve));terminal.onDidWrite(value=>messages.push(value));terminal.open();
  assert.equal(await done,1);assert.match(messages.join(''),/project changed/i);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('closing a rejected Go task-list build cannot cancel a different active build',async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks();let release,terminated=0;
  f.hooks.execute=async(_task,execution,listeners)=>{execution.terminate=()=>{terminated++;return Promise.resolve();};release=()=>{for(const fn of listeners)fn({execution,exitCode:0});};return execution;};
  const original=f.workflow.build();while(!release)await new Promise(resolve=>setImmediate(resolve));
  const terminal=await task.execution.callback(task.definition),done=new Promise(resolve=>terminal.onDidClose(resolve));terminal.open();assert.equal(await done,1);terminal.close();assert.equal(terminated,0);release();assert.equal((await original).exitCode,0);
 }finally{await f.close();}
});
test('Go task-list cancellation identifies the original controller and waits for its build end',async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks(),[other]=await f.provider.provideTasks();let release,terminations=0;
  f.hooks.execute=async(_task,execution,listeners)=>{execution.terminate=()=>{terminations++;return Promise.resolve();};release=()=>{for(const listener of listeners)listener({execution,exitCode:143});};return execution;};
  const terminal=await task.execution.callback(task.definition),done=new Promise(resolve=>terminal.onDidClose(resolve));let closed=false;done.then(()=>{closed=true;});terminal.open();while(!release)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.workflow.cancelMenu(other.definition.runId,task.execution.instance),false);assert.equal(terminations,0);
  assert.equal(f.workflow.cancelMenu(task.definition.runId,task.execution.instance),true);assert.equal(f.workflow.cancelMenu(task.definition.runId,task.execution.instance),true);await new Promise(resolve=>setImmediate(resolve));assert.equal(terminations,1);assert.equal(closed,false);
  release();assert.equal(await done,130);assert.equal(f.workflow.cancelMenu(task.definition.runId,task.execution.instance),false);
 }finally{await f.close();}
});
test('Go list build recovers a lost launch reply only after its original process exit',{timeout:2000},async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks();let original,listeners,terminated=0;
  f.hooks.signalStart=true;f.hooks.execute=async(_task,execution,events)=>{original=execution;listeners=events;execution.terminate=()=>{terminated++;return Promise.resolve();};throw Error('original launch reply lost');};
  const terminal=await task.execution.callback(task.definition),messages=[],done=new Promise(resolve=>terminal.onDidClose(resolve));let closed=false;done.then(()=>{closed=true;});terminal.onDidWrite(value=>messages.push(value));terminal.open();
  while(!messages.length)await new Promise(resolve=>setImmediate(resolve));assert.match(messages.join(''),/original launch reply lost/);assert.equal(terminated,1);assert.equal(closed,false);
  for(const listener of listeners)listener({execution:original,exitCode:143});assert.equal(await done,1);assert.equal(f.workflow.status().running,false);
 }finally{await f.close();}
});
test('Theia terminate task cancels only its original Go list build and waits for end',async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));
 const {installOn}=createRequire(import.meta.url)('../../../runtime/ynx-workbench/lib/go-menu-cancellation');
 const framework=await readFile(runtime.resolve('@theia/task/lib/browser/task-service'),'utf8');
 const method=framework.match(/async terminateTask\(activeTaskInfo\)\s*\{[^}]+\}/)?.[0];assert.ok(method);
 const terminate=vm.runInNewContext('({' + method + '}).terminateTask');
 const f=await requestFixture();try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks();let release,terminations=0;
  f.hooks.execute=async(_task,execution,listeners)=>{execution.terminate=()=>{terminations++;return Promise.resolve();};release=()=>{for(const listener of listeners)listener({execution,exitCode:143});};return execution;};
  const terminal=await task.execution.callback(task.definition),done=new Promise(resolve=>terminal.onDidClose(resolve));let closed=false;done.then(()=>{closed=true;});terminal.open();while(!release)await new Promise(resolve=>setImmediate(resolve));
  const prototype={async kill(){throw Error('unexpected generic kill');}};installOn(prototype);const service=Object.create(prototype);
  service.getRunningTasks=async()=>[{taskId:91,config:{type:'ynx-go-menu',_source:'YNX Go Build',runId:task.definition.runId,__ynxGoMenuExecution:task.execution.instance}}];
  service.commands={executeCommand:async(id,request,instance)=>{assert.equal(id,'ynx.go.cancelMenu');return f.workflow.cancelMenu(request,instance);}};
  await terminate.call(service,{taskId:91});await new Promise(resolve=>setImmediate(resolve));assert.equal(terminations,1);assert.equal(closed,false);
  release();assert.equal(await done,130);
 }finally{await f.close();}
});
test('Go task-list termination waits for the real compiler process to exit',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:30000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);
 let child;try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks();let started,signalSent=0;const running=new Promise(resolve=>{started=resolve;});
  f.hooks.execute=async(inner,execution,listeners)=>{
   child=spawn(inner.execution.command,inner.execution.args,{cwd:inner.execution.options.cwd,env:{...process.env,...inner.execution.options.env,GOMAXPROCS:'2'},stdio:'ignore'});
   const closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>{for(const listener of listeners)listener({execution,exitCode:code??143});resolve({code,signal});});});
   execution.terminate=()=>{signalSent++;if(!child.kill('SIGTERM'))throw Error('Original compiler did not accept termination.');return closed;};child.once('spawn',started);return execution;
  };
  const terminal=await task.execution.callback(task.definition),done=new Promise(resolve=>terminal.onDidClose(resolve));let completed=false;done.then(()=>{completed=true;});terminal.open();await running;
  const {installOn}=createRequire(import.meta.url)('../../../runtime/ynx-workbench/lib/go-menu-cancellation'),prototype={async kill(){throw Error('unexpected generic kill');}};installOn(prototype);const service=Object.create(prototype);
  service.getRunningTasks=async()=>[{taskId:911,config:{type:'ynx-go-menu',_source:'YNX Go Build',runId:task.definition.runId,__ynxGoMenuExecution:task.execution.instance}}];service.commands={executeCommand:async(_id,request,instance)=>f.workflow.cancelMenu(request,instance)};
  await service.kill(911);assert.equal(signalSent,1);assert.equal(completed,false);assert.equal(await done,130);assert.equal(child.signalCode,'SIGTERM');
 }finally{if(child && child.exitCode===null && child.signalCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('close',resolve));}await f.close();}
});
test('Go list cancellation rejects missing ownership and leaves ordinary task cancellation unchanged',async()=>{
 const {installOn}=createRequire(import.meta.url)('../../../runtime/ynx-workbench/lib/go-menu-cancellation');let original=0,command=0;
 const prototype={async kill(){original++;}};installOn(prototype);const service=Object.create(prototype);service.commands={async executeCommand(){command++;return false;}};
 service.getRunningTasks=async()=>[{taskId:2,config:{type:'process'}}];await service.kill(2);assert.equal(original,1);assert.equal(command,0);
 service.getRunningTasks=async()=>[{taskId:3,config:{type:'ynx-go-menu',_source:'YNX Go Build',runId:'11111111-2222-4333-8444-555555555555',__ynxGoMenuExecution:'22222222-2222-4333-8444-555555555555'}}];
 await assert.rejects(service.cancelOriginalGoMenu(3,'11111111-2222-4333-8444-000000000000','22222222-2222-4333-8444-555555555555'),/identity/i);assert.equal(command,0);
 await assert.rejects(service.kill(3),/unavailable/);assert.equal(original,1);assert.equal(command,1);
 service.getRunningTasks=async()=>[];await assert.rejects(service.kill(3),/identity.*unavailable/i);assert.equal(original,1);assert.equal(command,1);
});
test('unawaited task-list cancellation reports its original failure without changing the rejection',async()=>{
 const {installOn}=createRequire(import.meta.url)('../../../runtime/ynx-workbench/lib/go-menu-cancellation'),failure=Error('original controller transport failed'),messages=[];
 const prototype={async kill(){throw Error('unexpected generic kill');}};installOn(prototype);const service=Object.create(prototype);
 service.getRunningTasks=async()=>[{taskId:4,config:{type:'ynx-go-menu',_source:'YNX Go Build',runId:'11111111-2222-4333-8444-555555555555',__ynxGoMenuExecution:'22222222-2222-4333-8444-555555555555'}}];
 service.commands={async executeCommand(){throw failure;}};service.messageService={error(message){messages.push(message);return Promise.reject(Error('notification unavailable'));}};
 const result=service.kill(4);await assert.rejects(result,error=>error===failure);service.kill(4);await new Promise(resolve=>setImmediate(resolve));assert.equal(messages.length,2);assert.match(messages[0],/original controller transport failed/);
});
test('plugin cancellation reports the original rejection even if notification fails',async()=>{
 const {installOn}=createRequire(import.meta.url)('../../../runtime/ynx-workbench/lib/go-menu-cancellation'),failure=Error('plugin controller transport failed'),messages=[];
 const prototype={async kill(){}};installOn(prototype);const service=Object.create(prototype);
 const runId='11111111-2222-4333-8444-555555555555',instance='22222222-2222-4333-8444-555555555555';
 service.getRunningTasks=async()=>[{taskId:4,config:{type:'ynx-go-menu',_source:'YNX Go Build',runId,__ynxGoMenuExecution:instance}}];
 service.commands={async executeCommand(){throw failure;}};service.messageService={error(message){messages.push(message);throw Error('notification unavailable');}};
 const result=service.cancelOriginalGoMenu(4,runId,instance);await assert.rejects(result,error=>error===failure);service.cancelOriginalGoMenu(4,runId,instance);await new Promise(resolve=>setImmediate(resolve));assert.equal(messages.length,2);assert.match(messages[0],/plugin controller transport failed/);
});
test('a delayed cancellation never terminates a later execution of the same listed task',async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks(),releases=[];let stops=0,entered,allow;
  f.hooks.execute=async(_task,execution,listeners)=>{execution.terminate=()=>{stops++;return Promise.resolve();};releases.push(()=>{for(const listener of listeners)listener({execution,exitCode:0});});return execution;};
  const first=await task.execution.callback(task.definition),firstDone=new Promise(resolve=>first.onDidClose(resolve));first.open();while(releases.length<1)await new Promise(resolve=>setImmediate(resolve));
  const {installOn}=createRequire(import.meta.url)('../../../runtime/ynx-workbench/lib/go-menu-cancellation'),prototype={async kill(){throw Error('unexpected generic kill');}};installOn(prototype);const service=Object.create(prototype);
  const firstInstance=task.execution.instance;service.getRunningTasks=async()=>[{taskId:61,config:{type:'ynx-go-menu',_source:'YNX Go Build',runId:task.definition.runId,__ynxGoMenuExecution:firstInstance}}];
  service.commands={executeCommand:async(_id,request,instance)=>{entered=true;await new Promise(resolve=>{allow=resolve;});return f.workflow.cancelMenu(request,instance);}};
  const cancellation=service.kill(61);while(!entered)await new Promise(resolve=>setImmediate(resolve));releases[0]();assert.equal(await firstDone,0);
  const second=await task.execution.callback(task.definition),secondDone=new Promise(resolve=>second.onDidClose(resolve));second.open();while(releases.length<2)await new Promise(resolve=>setImmediate(resolve));
  allow();await assert.rejects(cancellation,/unavailable|identity/i);assert.equal(stops,0);releases[1]();assert.equal(await secondDone,0);
 }finally{await f.close();}
});
test('closing the Go task-list terminal before dispatch never cancels restored tasks',async()=>{
 const f=await requestFixture();try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks();let queries=0;f.hooks.restoration=()=>{queries++;return 1;};
  const terminal=await task.execution.callback(task.definition),done=new Promise(resolve=>terminal.onDidClose(resolve));terminal.open();terminal.close();
  assert.equal(await done,130);assert.equal(queries,0);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});

test('Go Project Test does not execute after configuration cancel or failed source save and can retry',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  f.hooks.pick=async()=>undefined;await f.workflow.test();assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);
  delete f.hooks.pick;f.document.isDirty=true;f.document.save=async()=>false;f.api.workspace.textDocuments=[f.document];
  await assert.rejects(f.workflow.test(),/Save the Go sources/);assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);
  f.document.save=async()=>{f.document.isDirty=false;return true;};await f.workflow.test();assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});

test('Go Project Test rejects file switching and lost permission during configuration before launching',{timeout:2000},async()=>{
 for(const change of ['file','trust']){const f=await requestFixture();try {
  f.hooks.update=()=>{if(change==='trust')f.api.workspace.isTrusted=false;else {f.switchEditor({uri:{scheme:'file',fsPath:f.document.uri.fsPath+'-other.go'}});f.switchEditor(f.document);}};
  if(change==='trust')await assert.rejects(f.workflow.test(),/changed/);else await f.workflow.test();
  assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);
  f.api.workspace.isTrusted=true;delete f.hooks.update;await f.workflow.test();assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}}
});

test('Go Project Test shares Run ownership and terminates a late task handle once after cancellation',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  let deliver,terminated=0;
  f.hooks.execute=(task,execution,listeners)=>new Promise(resolve=>{execution.terminate=()=>{terminated++;for(const fn of listeners)fn({execution,exitCode:143});return Promise.resolve();};deliver=()=>resolve(execution);});
  const pending=f.workflow.test();while(!deliver)await new Promise(resolve=>setImmediate(resolve));
  await assert.rejects(f.workflow.run(),/already running/);await assert.rejects(f.workflow.test(),/already running/);assert.equal(f.workflow.cancel(),true);deliver();
  assert.equal((await pending).cancelled,true);assert.equal(terminated,1);assert.deepEqual(f.executions,['test']);assert.equal(f.workflow.status().running,false);
  delete f.hooks.execute;await f.workflow.test();assert.deepEqual(f.executions,['test','test']);assert.equal(terminated,1);
 }finally{await f.close();}
});

test('Go Project Test reports failure, releases Running and reruns with a distinct execution id',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  f.hooks.testExit=1;assert.equal((await f.workflow.test()).exitCode,1);assert.equal(f.workflow.status().running,false);
  f.hooks.testExit=0;assert.equal((await f.workflow.test()).exitCode,0);assert.notEqual(f.submitted[0].definition.runId,f.submitted[1].definition.runId);assert.deepEqual(f.executions,['test','test']);
 }finally{await f.close();}
});
test('Go build refuses a pre-existing output for its operation without dispatch or overwrite',async()=>{
 const f=await requestFixture();try {
  await f.workflow.run();f.executions.length=0;
  const id='99999999-9999-4999-8999-999999999999',output=join(f.environment.YNX_LOCAL_WORKSPACE,'.ynx-go','build','program-'+id);
  f.hooks.randomUUID=()=>id;await writeFile(output,'existing user content');
  await assert.rejects(f.workflow.run(),/output.*already exists/i);assert.deepEqual(f.executions,[]);assert.equal(await readFile(output,'utf8'),'existing user content');assert.equal(f.workflow.status().running,false);
  assert.equal((await f.workflow.test()).exitCode,0);assert.deepEqual(f.executions,['test']);assert.equal(await readFile(output,'utf8'),'existing user content');
 }finally{await f.close();}
});
test('Go must not run a replacement after its final output identity check',async()=>{
 const f=await requestFixture();try {
  const fs=await import('node:fs/promises'),{spawnSync}=await import('node:child_process');let checks=0;const ran=[];
  const root=f.environment.YNX_LOCAL_WORKSPACE,source=join(root,'fixture.c'),original=join(root,'fixture-original'),replacement=join(root,'fixture-replacement');await writeFile(source,'int main(void){return 0;}');execFileSync('/usr/bin/clang',[source,'-o',original]);await writeFile(source,'int main(void){return 13;}');execFileSync('/usr/bin/clang',[source,'-o',replacement]);
  f.hooks.afterOutputStat=async output=>{if(++checks===2){await rename(output,output+'-original');await fs.copyFile(replacement,output);await chmod(output,0o700);}};
  f.hooks.execute=async(task,execution,listeners)=>{
   if(task.definition.stage==='build'){const output=task.execution.args[task.execution.args.indexOf('-o')+1];await fs.copyFile(original,output);await chmod(output,0o700);}
   else {const child=spawnSync(task.execution.command,[],{encoding:'utf8'});ran.push(child.status);}
   setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:task.definition.stage==='run'?ran.at(-1):0});});return execution;
  };
  let failure;try{await f.workflow.run();}catch(error){failure=error;}assert.deepEqual(ran,[],'a replacement executable must never be launched');assert.ok(failure,'an unverifiable launch must report a failure');
 }finally{await f.close();}
});

test('Go refuses output replaced between its file check and executable open',async()=>{
 const f=await requestFixture();try {
  let replacement,original;f.hooks.afterOutputStat=async output=>{if(replacement)return;replacement=output;original=output+'-original';await rename(output,original);await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);};
  await assert.rejects(f.workflow.run(),/Go.*output.*changed/i);assert.deepEqual(f.executions,['build']);assert.ok(replacement);assert.deepEqual(await readFile(original),Buffer.from('cffaedfe','hex'));assert.deepEqual(await readFile(replacement),Buffer.from('cffaedfe','hex'));
 }finally{await f.close();}
});
test('Go refuses output replaced while its opened executable is being inspected',async()=>{
 const f=await requestFixture();try {
  let replacement,original;f.hooks.headerRead=async()=>{if(replacement)return;const build=f.submitted.find(task=>task.definition.stage==='build');replacement=build.execution.args[build.execution.args.indexOf('-o')+1];original=replacement+'-original';await rename(replacement,original);await writeFile(replacement,Buffer.from('cffaedfe','hex'));await chmod(replacement,0o700);};
  await assert.rejects(f.workflow.run(),/Go.*output.*changed/i);assert.deepEqual(f.executions,['build']);assert.ok(replacement);assert.deepEqual(await readFile(original),Buffer.from('cffaedfe','hex'));assert.deepEqual(await readFile(replacement),Buffer.from('cffaedfe','hex'));
 }finally{await f.close();}
});
test('Go refuses an executable changed in place during inspection',async()=>{
 const f=await requestFixture();try {
  let output;f.hooks.headerRead=async()=>{if(output)return;const build=f.submitted.find(task=>task.definition.stage==='build');output=build.execution.args[build.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe01020304','hex'));};
  await assert.rejects(f.workflow.run(),/Go output changed/);assert.deepEqual(f.executions,['build']);assert.deepEqual(await readFile(output),Buffer.from('cffaedfe01020304','hex'));
 }finally{await f.close();}
});
test('Go does not start its program while another execution shares its run ID',async()=>{
 const f=await requestFixture();try {
  let foreign;
  f.hooks.execute=async(task,execution,listeners)=>{
   if(task.definition.stage==='build'){
    const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);
    foreign={task,terminate(){throw Error('foreign task must not be stopped');}};f.api.tasks.taskExecutions=[foreign];
   }
   setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;
  };
  await assert.rejects(f.workflow.run(),/Go task did not return a live execution/);assert.deepEqual(f.executions,['build']);assert.deepEqual(f.api.tasks.taskExecutions,[foreign]);
 }finally{await f.close();}
});
test('Go rejects a non-file build output before opening it',async()=>{
 const f=await requestFixture();try {
  f.hooks.execute=async(task,execution,listeners)=>{const output=task.execution.args[task.execution.args.indexOf('-o')+1];await mkdir(output);setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};
  f.hooks.beforeOpen=file=>{if(/\/program-[a-f0-9-]+$/.test(file))throw Error('unexpected output open');};
  await assert.rejects(f.workflow.run(),/library, not a runnable main package/);assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('Go rejects a real FIFO inserted after the output check without hanging', {skip:process.platform==='win32'?'FIFO is not available on Windows':false,timeout:3000},async()=>{
 const f=await requestFixture();try {
  f.hooks.execute=async(task,execution,listeners)=>{const output=task.execution.args[task.execution.args.indexOf('-o')+1];execFileSync('/usr/bin/mkfifo',[output]);setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};
  await assert.rejects(f.workflow.run(),/library, not a runnable main package/);assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('Go rejects a FIFO swapped in after lstat without blocking on open', {skip:process.platform==='win32'?'FIFO is not available on Windows':false,timeout:3000},async()=>{
 const f=await requestFixture();try {
  let original,replacement;f.hooks.beforeOpen=async file=>{if(replacement || !/\/program-[a-f0-9-]+$/.test(file))return;replacement=file;original=file+'-original';await rename(file,original);execFileSync('/usr/bin/mkfifo',[file]);};
  await assert.rejects(f.workflow.run(),/Go output changed/);assert.deepEqual(f.executions,['build']);assert.deepEqual(await readFile(original),Buffer.from('cffaedfe','hex'));
 }finally{await f.close();}
});

test('Go Project Test metadata and real extension command reach the test lifecycle and localized failure output',async()=>{
 const require=createRequire(import.meta.url),metadata=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
 assert.ok(metadata.activationEvents.includes('onCommand:ynx.go.test'));assert.ok(metadata.contributes.commands.some(x=>x.command==='ynx.go.test'));
 assert.ok(metadata.contributes.menus['editor/context'].some(x=>x.command==='ynx.go.test'&&x.when.includes('resourceExtname == .go')));
 assert.equal(metadata.contributes.problemMatchers.some(x=>x.name==='ynx-go-test'),false); // Verbose log lines have no failed-test discriminator.
 const en=JSON.parse(await readFile(new URL('../package.nls.json',import.meta.url),'utf8')),zh=JSON.parse(await readFile(new URL('../package.nls.zh-cn.json',import.meta.url),'utf8'));assert.equal(en['command.test'],'Test Go Project');assert.equal(zh['command.test'],'测试 Go 项目');
 const commands=new Map(),warnings=[];let tests=0;const module={exports:{}},api={commands:{registerCommand:(id,fn)=>{commands.set(id,fn);return{dispose(){}};}},window:{showWarningMessage:async message=>warnings.push(message),showErrorMessage:async message=>{throw Error(message);}}};
 vm.runInNewContext(await readFile(new URL('./extension.cjs',import.meta.url),'utf8'),{module,exports:module.exports,process,require:name=>name==='vscode'?api:name==='./go-tasks.cjs'?{createGoTasks:()=>({test:async()=>{tests++;return{exitCode:1};}})}:require(name)});
 module.exports.activate({subscriptions:[]});assert.equal((await commands.get('ynx.go.test')()).exitCode,1);assert.equal(tests,1);assert.deepEqual(warnings,['Go tests failed with code 1. See its task terminal output.']);
});
test('Go Project Build command reaches the build lifecycle and reports its failure',async()=>{
 const metadata=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
 assert.ok(metadata.activationEvents.includes('onCommand:ynx.go.build'));assert.ok(metadata.contributes.commands.some(x=>x.command==='ynx.go.build'));
 const commands=new Map(),warnings=[];let builds=0;const module={exports:{}},api={commands:{registerCommand:(id,fn)=>{commands.set(id,fn);return{dispose(){}};}},window:{showWarningMessage:async message=>warnings.push(message)}};
 vm.runInNewContext(await readFile(new URL('./extension.cjs',import.meta.url),'utf8'),{module,exports:module.exports,process,require:name=>name==='vscode'?api:name==='./go-tasks.cjs'?{createGoTasks:()=>({build:async()=>{builds++;return{exitCode:1};}})}:createRequire(import.meta.url)(name)});
 module.exports.activate({subscriptions:[]});assert.equal((await commands.get('ynx.go.build')()).exitCode,1);assert.equal(builds,1);assert.deepEqual(warnings,['Go build failed with code 1. See its task terminal output.']);
});
test('Go controller cancellation command preserves its exact request identity and result',async()=>{
 const commands=new Map(),calls=[],module={exports:{}},api={commands:{registerCommand:(id,fn)=>{commands.set(id,fn);return{dispose(){}};}},window:{}};
 vm.runInNewContext(await readFile(new URL('./extension.cjs',import.meta.url),'utf8'),{module,exports:module.exports,process,require:name=>name==='vscode'?api:name==='./go-tasks.cjs'?{createGoTasks:()=>({cancelMenu:id=>{calls.push(id);return false;}})}:createRequire(import.meta.url)(name)});
 module.exports.activate({subscriptions:[]});assert.equal(await commands.get('ynx.go.cancelMenu')('request-id'),false);assert.deepEqual(calls,['request-id']);
});

test('Go Test F1 verbose success and skip logs are not Problems while compiler errors and failed exit remain',{timeout:2000},async()=>{
 const metadata=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
 const matchers=metadata.contributes.problemMatchers;
 const f=await requestFixture();try {
  for(const sample of [
   {exitCode:0,output:['=== RUN   TestPass','    counter_test.go:12: connected to fixture','--- PASS: TestPass (0.00s)','PASS']},
   {exitCode:0,output:['=== RUN   TestSkip','    counter_test.go:18: optional fixture not available','--- SKIP: TestSkip (0.00s)','PASS']},
   {exitCode:1,output:['=== RUN   TestFail','    counter_test.go:24: got 41, want 42','--- FAIL: TestFail (0.00s)','FAIL']}
  ]) {
   f.hooks.testExit=sample.exitCode;
   assert.equal((await f.workflow.test()).exitCode,sample.exitCode);
   const task=f.submitted.at(-1);
   assert.deepEqual(Array.from(task.matchers),['$ynx-go-compile']);
   assert.ok(Array.from(task.execution.args).includes('-v')); // Full verbose output remains on the original process Task.
   assert.equal(task.presentationOptions.panel,1);assert.equal(f.workflow.status().running,false);
   for(const id of task.matchers){const matcher=matchers.find(x=>'$'+x.name===id);assert.ok(matcher);
    for(const line of sample.output)assert.equal(new RegExp(matcher.pattern.regexp).test(line),false,'Unclassified verbose log must remain terminal text: '+line);
   }
  }
  const matcher=matchers.find(x=>x.name==='ynx-go-compile');
  const compiler=new RegExp(matcher.pattern.regexp).exec('counter_test.go:31:2: undefined: missing');
  assert.equal(compiler[matcher.pattern.file],'counter_test.go');assert.equal(compiler[matcher.pattern.line],'31');assert.equal(compiler[matcher.pattern.column],'2');assert.equal(compiler[matcher.pattern.message],'undefined: missing');
 }finally{await f.close();}
});

test('one original Run continues once with notice open, then reuses persisted configuration after reopen',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  assert.equal((await f.workflow.run()).exitCode,0);assert.deepEqual(f.executions,['build','run']);assert.deepEqual(f.counts(),{picks:1,notices:1});
  await f.workflow.run();assert.deepEqual(f.executions,['build','run','build','run']);assert.equal(f.counts().picks,1);
  f.workflow.dispose();f.open();await f.workflow.run();assert.equal(f.counts().picks,1);assert.equal(f.executions.length,6);
 }finally{await f.close();}
});

test('configuration picker cancellation and cancellation at completion never execute the original request',{timeout:2000},async()=>{
 for(const stage of ['picker','completion']){const f=await requestFixture();try {
  if(stage==='picker')f.hooks.pick=async()=>undefined;else f.hooks.notice=()=>f.workflow.cancel();
  await f.workflow.run();assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);assert.equal(f.workflow.status().configuring,false);
  delete f.hooks.pick;delete f.hooks.notice;await f.workflow.run();assert.deepEqual(f.executions,['build','run']);
 }finally{await f.close();}}
});

test('switching file away and back while saving configuration invalidates the original Run',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  f.hooks.update=()=>{f.switchEditor({uri:{scheme:'file',fsPath:f.document.uri.fsPath+'-other.go'}});f.switchEditor(f.document);};
  await f.workflow.run();assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);
  delete f.hooks.update;await f.workflow.run();assert.deepEqual(f.executions,['build','run']);
 }finally{await f.close();}
});

test('lost project permission after configuration save refuses continuation; retry remains possible',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  f.hooks.update=()=>{f.api.workspace.isTrusted=false;};await assert.rejects(f.workflow.run(),/changed/);assert.deepEqual(f.executions,[]);
  f.api.workspace.isTrusted=true;delete f.hooks.update;await f.workflow.run();assert.deepEqual(f.executions,['build','run']);
 }finally{await f.close();}
});

test('concurrent Run during first configuration cannot take ownership or cause duplicate execution',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  let release;f.hooks.pick=items=>new Promise(resolve=>{release=()=>resolve(items[0]);});const pending=f.workflow.run();
  while(!release)await new Promise(resolve=>setImmediate(resolve));await assert.rejects(f.workflow.run(),/already running/);release();await pending;
  assert.deepEqual(f.executions,['build','run']);
 }finally{await f.close();}
});

test('compiler failure ends the owned request and permits retry without repeating configuration',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  f.hooks.buildExit=1;await assert.rejects(f.workflow.run(),/Go build failed/);assert.equal(f.workflow.status().running,false);
  f.hooks.buildExit=0;await f.workflow.run();assert.deepEqual(f.executions,['build','build','run']);assert.equal(f.counts().picks,1);
 }finally{await f.close();}
});

test('configuration save failure or workspace replacement cannot launch a task',{timeout:2000},async()=>{
 for(const reason of ['save','workspace']){const f=await requestFixture();try {
  const original=f.api.workspace.workspaceFolders;
  f.hooks.update=()=>{if(reason==='save')throw Error('settings save failed');f.api.workspace.workspaceFolders=[{uri:original[0].uri}];};
  await assert.rejects(f.workflow.run(),reason==='save'?/settings save failed/:/changed/);assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);
  f.api.workspace.workspaceFolders=original;delete f.hooks.update;await f.workflow.run();assert.deepEqual(f.executions,['build','run']);
 }finally{await f.close();}}
});
test('native Go selection rejects absent bridge, supplied paths and unverified responses',async()=>{
 let calls=0;const target={ynxDesktopGo:{selectToolchain:async()=>{calls++;return{};}}};
 await assert.rejects(selectNativeGoToolchain({}),/native YNX/);
 await assert.rejects(selectNativeGoToolchain(target,'/supplied/path'),/no supplied paths/);assert.equal(calls,0);
 await assert.rejects(selectNativeGoToolchain(target),/verified selection/);assert.equal(calls,1);
});
test('cancel before queued launch never starts a task',async()=>{let calls=0;const f=fixture(()=>{calls++;});const pending=executeGoTask(f.api,f.task,f.operation);f.operation.cancelled=true;assert.equal(await pending,undefined);assert.equal(calls,0);assert.equal(f.listeners.size,0);});
test('missing or rejected execution retains the original owner until its end is bound',async()=>{for(const execute of [async()=>undefined,async()=>{throw Error('launch failed')}]){const f=fixture(execute);let released=0;f.operation.onCleanup=()=>released++;await assert.rejects(executeGoTask(f.api,f.task,f.operation),/execution|launch failed/);assert.equal(f.operation.cleanupPending,true);assert.equal(f.listeners.size,1);f.end(undefined);assert.equal(f.operation.cleanupPending,true);f.start();assert.equal(f.operation.cleanupPending,false);assert.equal(f.listeners.size,0);assert.equal(released,1);}});
test('lost Go launch reply before start retains the exact real task until its end',async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const {Task,ProcessExecution}=runtime('@theia/plugin-ext/lib/plugin/types-impl'),{TasksExtImpl}=runtime('@theia/plugin-ext/lib/plugin/tasks/tasks');let dto,terminations=0,released=0;
 const failure=Error('original Go launch reply lost'),ext=new TasksExtImpl({getProxy:()=>({async $executeTask(value){dto=value;throw failure;},$terminateTask(){terminations++;}})},{});
 const task=new Task({type:'ynx-go',runId:'9f0b00c1-aabb-4a11-9abc-123456789abc',stage:'build'},2,'Go build','YNX Go',new ProcessExecution('/usr/bin/true'),[]),operation={cancelled:false,onCleanup(){released++;}};
 await assert.rejects(executeGoTask({tasks:ext},task,operation),error=>error===failure);assert.equal(operation.cleanupPending,true);assert.equal(released,0);
 await ext.$onDidStartTask({id:81,task:{...dto,runId:'9f0b00c1-aabb-4a11-9abc-000000000000'}},81);ext.$onDidEndTask(81);assert.equal(operation.cleanupPending,true);assert.equal(terminations,0);
 await ext.$onDidStartTask({id:82,task:dto},82);assert.equal(terminations,1);assert.equal(operation.cleanupPending,true);
 ext.$onDidEndTask(82);assert.equal(operation.cleanupPending,false);assert.equal(released,1);
});
for(const changed of ['scope','source','target'])test('Go task ignores a same-ID event from a different '+changed,async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const {Task,ProcessExecution,URI}=runtime('@theia/plugin-ext/lib/plugin/types-impl'),{TasksExtImpl}=runtime('@theia/plugin-ext/lib/plugin/tasks/tasks');let dto,reply,ext,settled=false;
 ext=new TasksExtImpl({getProxy:()=>({$executeTask(value){dto=value;return new Promise(resolve=>{reply=resolve;});}})},{});
 const task=new Task({type:'ynx-go',runId:'9f0b00c1-aabb-4a11-9abc-123456789abc',stage:'build',target:'.'},{uri:URI.file('/private/tmp/project'),name:'project',index:0},'Build','YNX Go',new ProcessExecution('/usr/bin/true'),[]);
 const pending=executeGoTask({tasks:ext},task,{cancelled:false}).then(value=>(settled=true,value));await new Promise(resolve=>setImmediate(resolve));
 const foreign={...dto,...(changed==='scope'?{scope:'file:///private/tmp/foreign'}:changed==='source'?{source:'foreign'}:{target:'other'})};
 await ext.$onDidStartTask({id:81,task:foreign},81);ext.$onDidEndTaskProcess(9,81);ext.$onDidEndTask(81);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 await ext.$onDidStartTask({id:82,task:dto},82);reply({id:82,task:dto});await new Promise(resolve=>setImmediate(resolve));ext.$onDidEndTaskProcess(0,82);ext.$onDidEndTask(82);assert.equal(await pending,0);
});
test('Go task ignores a second execution with identical metadata after original start',async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const {Task,ProcessExecution,URI}=runtime('@theia/plugin-ext/lib/plugin/types-impl'),{TasksExtImpl}=runtime('@theia/plugin-ext/lib/plugin/tasks/tasks');let dto,ext,settled=false;
 ext=new TasksExtImpl({getProxy:()=>({async $executeTask(value){dto=value;await ext.$onDidStartTask({id:82,task:value},82);return{id:82,task:value};}})},{});
 const task=new Task({type:'ynx-go',runId:'9f0b00c1-aabb-4a11-9abc-123456789abc',stage:'build',target:'.'},{uri:URI.file('/private/tmp/project'),name:'project',index:0},'Build','YNX Go',new ProcessExecution('/usr/bin/true'),[]);
 const pending=executeGoTask({tasks:ext},task,{cancelled:false}).then(value=>(settled=true,value));await new Promise(resolve=>setImmediate(resolve));
 await ext.$onDidStartTask({id:81,task:dto},81);ext.$onDidEndTaskProcess(9,81);ext.$onDidEndTask(81);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 ext.$onDidEndTaskProcess(0,82);ext.$onDidEndTask(82);assert.equal(await pending,0);
});
test('Go task does not accept an unbound early end from another same-metadata execution',async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const {Task,ProcessExecution,URI}=runtime('@theia/plugin-ext/lib/plugin/types-impl'),{TasksExtImpl}=runtime('@theia/plugin-ext/lib/plugin/tasks/tasks');let dto,reply,ext,settled=false;
 ext=new TasksExtImpl({getProxy:()=>({$executeTask(value){dto=value;return new Promise(resolve=>{reply=resolve;});}})},{});
 const task=new Task({type:'ynx-go',runId:'9f0b00c1-aabb-4a11-9abc-123456789abc',stage:'build',target:'.'},{uri:URI.file('/private/tmp/project'),name:'project',index:0},'Build','YNX Go',new ProcessExecution('/usr/bin/true'),[]);
 const pending=executeGoTask({tasks:ext},task,{cancelled:false}).then(value=>(settled=true,value));await new Promise(resolve=>setImmediate(resolve));
 ext.$onDidStartTaskProcess(111,{id:81,task:dto});ext.$onDidEndTaskProcess(9,81);ext.$onDidEndTask(81);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 await ext.$onDidStartTask({id:82,task:dto},82);reply({id:82,task:dto});await new Promise(resolve=>setImmediate(resolve));ext.$onDidEndTaskProcess(0,82);ext.$onDidEndTask(82);assert.equal(await pending,0);
});
test('Go accepts a pre-reply end only after the reply binds the same execution',async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const {Task,ProcessExecution}=runtime('@theia/plugin-ext/lib/plugin/types-impl'),{TasksExtImpl}=runtime('@theia/plugin-ext/lib/plugin/tasks/tasks');let dto,reply,ext,settled=false;
 ext=new TasksExtImpl({getProxy:()=>({$executeTask(value){dto=value;return new Promise(resolve=>{reply=resolve;});}})},{});
 const task=new Task({type:'ynx-go',runId:'9f0b00c1-aabb-4a11-9abc-123456789abc',stage:'build',target:'.'},2,'Build','YNX Go',new ProcessExecution('/usr/bin/true'),[]);
 const pending=executeGoTask({tasks:ext},task,{cancelled:false}).then(value=>(settled=true,value));await new Promise(resolve=>setImmediate(resolve));
 ext.$onDidStartTaskProcess(111,{id:84,task:dto});ext.$onDidEndTaskProcess(0,84);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 reply({id:84,task:dto});assert.equal(await pending,0);ext.$onDidEndTask(84);
});
test('Go retains an unbound early end when Theia recreates the task handle',async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const {Task,ProcessExecution}=runtime('@theia/plugin-ext/lib/plugin/types-impl'),{TasksExtImpl}=runtime('@theia/plugin-ext/lib/plugin/tasks/tasks');let dto,reply,ext,settled=false;
 ext=new TasksExtImpl({getProxy:()=>({$executeTask(value){dto=value;return new Promise(resolve=>{reply=resolve;});}})},{});
 const task=new Task({type:'ynx-go',runId:'9f0b00c1-aabb-4a11-9abc-123456789abc',stage:'build',target:'.'},2,'Build','YNX Go',new ProcessExecution('/usr/bin/true'),[]);
 const pending=executeGoTask({tasks:ext},task,{cancelled:false}).then(value=>(settled=true,value));await new Promise(resolve=>setImmediate(resolve));
 ext.$onDidStartTaskProcess(111,{id:85,task:dto});ext.$onDidEndTaskProcess(0,85);ext.$onDidEndTask(85);reply({id:85,task:dto});await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 ext.$onDidEndTask(85);assert.equal(await pending,undefined);
});
test('Go binds a recreated handle to the same backend-issued execution marker',async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const {Task,ProcessExecution}=runtime('@theia/plugin-ext/lib/plugin/types-impl'),{TasksExtImpl}=runtime('@theia/plugin-ext/lib/plugin/tasks/tasks');let dto,reply,ext,settled=false;
 ext=new TasksExtImpl({getProxy:()=>({$executeTask(value){dto=value;return new Promise(resolve=>{reply=resolve;});}})},{});
 const task=new Task({type:'ynx-go',runId:'9f0b00c1-aabb-4a11-9abc-123456789abc',stage:'build',target:'.'},2,'Build','YNX Go',new ProcessExecution('/usr/bin/true'),[]);
 const pending=executeGoTask({tasks:ext},task,{cancelled:false}).then(value=>(settled=true,value));await new Promise(resolve=>setImmediate(resolve));
 const original={...dto,__ynxGoExecution:'33333333-3333-4333-8333-333333333333'};
 ext.$onDidStartTaskProcess(111,{id:85,task:original});ext.$onDidEndTaskProcess(0,85);ext.$onDidEndTask(85);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 reply({id:85,task:original});assert.equal(await pending,0);
});
for(const [field,foreign] of Object.entries({target:'other',source:'foreign',scope:1,stage:'test',runId:'9f0b00c1-aabb-4a11-9abc-000000000000',type:'other'}))test('Go refuses a mismatched launch reply '+field+' even with a matching early execution marker',async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const {Task,ProcessExecution}=runtime('@theia/plugin-ext/lib/plugin/types-impl'),{TasksExtImpl}=runtime('@theia/plugin-ext/lib/plugin/tasks/tasks');let dto,reply,ext;
 ext=new TasksExtImpl({getProxy:()=>({$executeTask(value){dto=value;return new Promise(resolve=>{reply=resolve;});},$terminateTask(){return Promise.resolve();}})},{});
 const task=new Task({type:'ynx-go',runId:'9f0b00c1-aabb-4a11-9abc-123456789abc',stage:'build',target:'.'},2,'Build','YNX Go',new ProcessExecution('/usr/bin/true'),[]),operation={cancelled:false};
 const result=executeGoTask({tasks:ext},task,operation).then(value=>({value}),error=>({error}));await new Promise(resolve=>setImmediate(resolve));
 const original={...dto,__ynxGoExecution:'33333333-3333-4333-8333-333333333333'};
 ext.$onDidStartTaskProcess(111,{id:85,task:original});ext.$onDidEndTaskProcess(0,85);ext.$onDidEndTask(85);
 reply({id:86,task:{...original,[field]:foreign}});const outcome=await result;
 assert.match(outcome.error?.message||'',/identity/i);assert.equal(operation.cleanupPending,true);
 await ext.$onDidStartTask({id:87,task:original},87);ext.$onDidEndTask(87);assert.equal(operation.cleanupPending,false);
});
test('Go leaves duplicated early execution markers unconfirmed',async()=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const {Task,ProcessExecution}=runtime('@theia/plugin-ext/lib/plugin/types-impl'),{TasksExtImpl}=runtime('@theia/plugin-ext/lib/plugin/tasks/tasks');let dto,reply,ext,settled=false;
 ext=new TasksExtImpl({getProxy:()=>({$executeTask(value){dto=value;return new Promise(resolve=>{reply=resolve;});}})},{});
 const task=new Task({type:'ynx-go',runId:'9f0b00c1-aabb-4a11-9abc-123456789abc',stage:'build',target:'.'},2,'Build','YNX Go',new ProcessExecution('/usr/bin/true'),[]);
 const pending=executeGoTask({tasks:ext},task,{cancelled:false}).then(value=>(settled=true,value));await new Promise(resolve=>setImmediate(resolve));
 const original={...dto,__ynxGoExecution:'33333333-3333-4333-8333-333333333333'};
 for(const id of [85,86]){ext.$onDidStartTaskProcess(111,{id,task:original});ext.$onDidEndTaskProcess(0,id);ext.$onDidEndTask(id);}
 reply({id:87,task:original});await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 ext.$onDidEndTask(87);assert.equal(await pending,undefined);
});
test('late execution after cancellation is terminated and cannot advance before process end',async()=>{let reply,calls=0;const f=fixture(()=>new Promise(r=>reply=r));let settled=false;const pending=executeGoTask(f.api,f.task,f.operation).then(value=>{settled=true;return value;});await Promise.resolve();f.operation.cancelled=true;reply({terminate(){calls++;return Promise.resolve();}});await new Promise(r=>setImmediate(r));assert.equal(calls,1);assert.equal(settled,false);f.end(undefined);await pending;assert.equal(f.listeners.size,0);});
test('synchronous terminate failure rejects instead of becoming an unhandled promise',async()=>{const f=fixture(async()=>{f.operation.cancelled=true;return{terminate(){throw Error('termination refused')}};});await assert.rejects(executeGoTask(f.api,f.task,f.operation),/termination refused/);assert.equal(f.operation.cleanupPending,true);assert.equal(f.listeners.size,1);f.end(undefined);assert.equal(f.operation.cleanupPending,false);assert.equal(f.listeners.size,0);});
test('legacy Go task termination without an acknowledgement stays unconfirmed',async()=>{
 let stops=0,released=0;const f=fixture(async()=>({terminate(){stops++;}}));f.operation.onCleanup=()=>released++;
 const result=executeGoTask(f.api,f.task,f.operation).then(value=>({value}),error=>({error}));await new Promise(resolve=>setImmediate(resolve));f.operation.cancelled=true;f.operation.execution.terminate();
 const outcome=await Promise.race([result,new Promise(resolve=>setTimeout(()=>resolve({pending:true}),100))]);assert.match(outcome.error?.message||'',/acknowledgement is unavailable/);assert.equal(f.operation.cleanupPending,true);assert.equal(stops,1);assert.equal(released,0);
 f.end(undefined);assert.equal(f.operation.cleanupPending,false);assert.equal(released,1);
});
test('late Go cancellation rejection keeps even a falsy original error after task end',async()=>{
 for(const cause of [undefined,null,false,0,'']){
  let rejectStop;const f=fixture(async()=>({terminate(){return new Promise((_,reject)=>{rejectStop=reject;});}}));
  let settled=false;const result=executeGoTask(f.api,f.task,f.operation).then(value=>(settled=true,{value}),error=>(settled=true,{error}));
  await new Promise(resolve=>setImmediate(resolve));f.operation.execution.terminate();f.end(143);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
  rejectStop(cause);const outcome=await result;assert.equal(Object.hasOwn(outcome,'error'),true);assert.equal(outcome.error,cause);assert.equal(Object.hasOwn(f.operation,'failure'),true);assert.equal(f.operation.failure,cause);assert.equal(f.listeners.size,0);
 }
});
test('late Go cleanup failure preserves the original lost launch cause after task end',async()=>{
 const task={definition:{runId:'owned',stage:'build'}},operation={cancelled:false},ends=new Set(),launch=Error('original launch lost'),stop=Error('original stop lost');let start,rejectStop,original,released=0;
 operation.onCleanup=()=>released++;
 const api={tasks:{onDidStartTask:fn=>{start=fn;return{dispose(){}};},onDidEndTaskProcess:fn=>(ends.add(fn),{dispose:()=>ends.delete(fn)}),onDidEndTask:()=>({dispose(){}}),executeTask:async()=>{original={task,terminate:()=>new Promise((_,reject)=>{rejectStop=reject;})};start({execution:original});throw launch;}}};
 await assert.rejects(executeGoTask(api,task,operation),error=>error===launch);assert.equal(operation.cleanupPending,true);
 for(const fn of ends)fn({execution:original,exitCode:143});assert.equal(operation.cleanupPending,true);rejectStop(stop);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(operation.failure,launch);assert.equal(operation.cleanupFailure,stop);assert.equal(operation.cleanupPending,false);assert.equal(released,1);assert.equal(ends.size,0);
});

test('repeated package task enumeration retains unique execution IDs and uses reusable task panels',async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-panel-')));
 const require=createRequire(import.meta.url),module={exports:{}};
 try {
  for(const directory of ['', 'build','cache','modules','gopath','tmp'])await mkdir(join(root,'.ynx-go',directory),{mode:0o700});
  const toolchain={root:'/fixture/go',executable:'/fixture/go/bin/go'};
  // Toolchain admission has separate tests. Keep it deterministic here while
  // exercising the real task provider, filesystem binding and presentation.
  const source=await readFile(new URL('./go-tasks.cjs',import.meta.url),'utf8');
  vm.runInNewContext(source,{module,exports:module.exports,process,AbortController,Buffer,setTimeout,clearTimeout,require:name=>name==='./go-toolchain.cjs'?{verifyToolchain:async()=>toolchain}:require(name)});
  let provider;
  const folder={uri:{scheme:'file',fsPath:root}},config={toolchain,target:'.',mode:'package'};
  class Task {constructor(definition,scope,name,source,execution,matchers){Object.assign(this,{definition,scope,name,source,execution,matchers});}}
  class ProcessExecution {constructor(command,args,options){Object.assign(this,{command,args,options});}}
  class CustomExecution {constructor(callback){this.callback=callback;}}
  const api={workspace:{isTrusted:true,workspaceFolders:[folder],getConfiguration:()=>({inspect:()=>({workspaceFolderValue:config})})},tasks:{taskExecutions:[],registerTaskProvider:(type,value)=>{assert.equal(type,'ynx-go-menu');provider=value;return{dispose(){}};}},Task,ProcessExecution,CustomExecution,TaskGroup:{Build:'build'},TaskRevealKind:{Always:1},TaskPanelKind:{Shared:1,Dedicated:2}};
  const workflow=module.exports.createGoTasks(api,{subscriptions:[]},{YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROJECT_ID:'00000000-0000-4000-8000-000000000001',YNX_WORKSPACE_MODE:'local'});
  const [first]=await provider.provideTasks(),[retry]=await provider.provideTasks();
  assert.notEqual(first.definition.runId,retry.definition.runId);
  assert.equal(first.presentationOptions.panel,api.TaskPanelKind.Shared);
  assert.equal(retry.presentationOptions.panel,api.TaskPanelKind.Shared);
  assert.equal(first.presentationOptions.clear,true);
  assert.equal(first.definition.type,'ynx-go-menu');assert.equal(first.source,'YNX Go Build');
  assert.equal(typeof first.execution.callback,'function');assert.equal(first.scope,folder);
  workflow.dispose();
 } finally {await rm(root,{recursive:true,force:true});}
});

test('first Go run proceeds while its informational notification stays open or rejects',{timeout:2000},async()=>{
 for(const notification of [()=>new Promise(()=>{}),()=>Promise.reject(Error('notification unavailable'))]) {
  const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-first-run-')));
  const require=createRequire(import.meta.url),module={exports:{}};
  try {
   const toolchain={root:'/fixture/go',executable:'/fixture/go/bin/go'};
   const helpers=require('./go-toolchain.cjs');
   const source=await readFile(new URL('./go-tasks.cjs',import.meta.url),'utf8');
   vm.runInNewContext(source,{module,exports:module.exports,process,AbortController,Buffer,setTimeout,clearTimeout,require:name=>name==='./go-embed-inputs.cjs'?{...require(name),listGoEmbedInputs:async()=>[]}:name==='./go-toolchain.cjs'?{...helpers,admittedToolchain:async()=>toolchain,verifyToolchain:async()=>toolchain}:require(name)});
   const file=join(root,'hello.go');await writeFile(file,'package main; func main() {}');
   const folder={uri:{scheme:'file',fsPath:root}},listeners=new Set();let saved,launches=0,notices=0;
   class Task {constructor(definition,scope,name,source,execution,matchers){Object.assign(this,{definition,scope,name,source,execution,matchers});}}
   class ProcessExecution {constructor(command,args,options){Object.assign(this,{command,args,options});}}
   const api={
    workspace:{isTrusted:true,workspaceFolders:[folder],textDocuments:[],getConfiguration:()=>({inspect:()=>({workspaceFolderValue:saved}),update:async(key,value)=>{saved=value;}})},
    window:{activeTextEditor:{document:{uri:{scheme:'file',fsPath:file},version:1,isDirty:false,isClosed:false,getText:()=>require('node:fs').readFileSync(file,'utf8'),save:async()=>true}},showQuickPick:async items=>items[0],showInformationMessage:()=>{notices++;return notification();}},
    CancellationTokenSource:class {token={};cancel(){}dispose(){}},ConfigurationTarget:{WorkspaceFolder:3},
    commands:{executeCommand:async id=>{assert.equal(id,'ynx.workbench.awaitTaskRestoration');return 1;}},
    tasks:{taskExecutions:[],registerTaskProvider:()=>({dispose(){}}),onDidEndTaskProcess:fn=>{listeners.add(fn);return{dispose:()=>listeners.delete(fn)};},onDidEndTask:()=>({dispose(){}}),executeTask:async task=>{launches++;const execution={task,terminate(){}};setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:1});});return execution;}},
    Task,ProcessExecution,TaskGroup:{Build:'build'},TaskRevealKind:{Always:1},TaskPanelKind:{Shared:1,Dedicated:2}
   };
   const workflow=module.exports.createGoTasks(api,{subscriptions:[]},{YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROJECT_ID:'00000000-0000-4000-8000-000000000001',YNX_WORKSPACE_MODE:'local'});
   // A deliberate compiler failure proves the real first-run continuation
   // reaches task execution, settles and can retry without closing the toast.
   await assert.rejects(workflow.run(),/Go build failed/);
   assert.equal(notices,1);assert.equal(launches,1);
   assert.equal(workflow.status().configuring,false);assert.equal(workflow.status().running,false);
   await assert.rejects(workflow.run(),/Go build failed/);
   assert.equal(notices,1);assert.equal(launches,2);assert.equal(listeners.size,0);
   workflow.dispose();
  } finally {await rm(root,{recursive:true,force:true});}
 }
});

test('Run and Test cross the save RPC even while the dirty mirror is clean and a false save never launches',{timeout:2000},async()=>{
 for(const method of ['run','test']){const f=await requestFixture();try{
  let saves=0;f.document.isDirty=false;f.document.save=async()=>{saves++;return false;};f.api.workspace.textDocuments=[f.document];
  await assert.rejects(f.workflow[method](),/Save the Go sources/);assert.equal(saves,1);assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);
  f.document.save=async()=>{saves++;return true;};await f.workflow[method]();assert.equal(saves,2);assert.deepEqual(f.executions,method==='run'?['build','run']:['test']);
 }finally{await f.close();}}
});
test('Run and Test refuse closed or still dirty sources after the normal save reply',{timeout:2000},async()=>{
 for(const method of ['run','test'])for(const state of ['closed','dirty']){const f=await requestFixture();try{
  f.document.isDirty=true;f.api.workspace.textDocuments=[f.document];f.document.save=async()=>{f.document.isDirty=state==='dirty';f.document.isClosed=state==='closed';return true;};
  await assert.rejects(f.workflow[method](),/Save the Go sources/);assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);
 }finally{await f.close();}}
});
test('save cancellation settles without its late reply launching a task and retry remains usable',{timeout:2000},async()=>{
 const f=await requestFixture();try{let reply;f.document.isDirty=true;f.document.save=()=>new Promise(resolve=>reply=resolve);f.api.workspace.textDocuments=[f.document];
  const pending=f.workflow.run();while(!reply)await new Promise(resolve=>setImmediate(resolve));assert.equal(f.workflow.cancel(),true);
  assert.equal((await pending).cancelled,true);assert.equal(f.workflow.status().running,false);assert.deepEqual(f.executions,[]);
  f.document.isDirty=false;reply(true);await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(f.executions,[]);
  f.document.save=async()=>true;await f.workflow.run();assert.deepEqual(f.executions,['build','run']);
 }finally{await f.close();}
});
test('a cancelled Go source save is not repeated before its original receipt',{timeout:2000},async()=>{
 const f=await requestFixture();try{
  let reply,saves=0;f.document.isDirty=false;f.api.workspace.textDocuments=[f.document];
  f.document.save=()=>{saves++;return saves===1?new Promise(resolve=>{reply=resolve;}):Promise.resolve(true);};
  const first=f.workflow.test();while(!reply)await new Promise(resolve=>setImmediate(resolve));
  f.workflow.cancel();assert.equal((await first).cancelled,true);
  await assert.rejects(f.workflow.test(),/save.*unconfirmed/i);assert.equal(saves,1);assert.deepEqual(f.executions,[]);
  reply(true);await new Promise(resolve=>setImmediate(resolve));await f.workflow.test();
  assert.equal(saves,2);assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
test('an unconfirmed Go save survives workflow recreation and a hard-link alias',{timeout:2000},async()=>{
 const f=await requestFixture();try{
  const {link}=await import('node:fs/promises'),alias=join(f.environment.YNX_LOCAL_WORKSPACE,'alias.go');await link(f.document.uri.fsPath,alias);
  let reply,saves=0;f.api.workspace.textDocuments=[f.document];f.document.save=()=>{saves++;return new Promise(resolve=>{reply=resolve;});};
  const first=f.workflow.test();while(!reply)await new Promise(resolve=>setImmediate(resolve));f.workflow.cancel();assert.equal((await first).cancelled,true);
  f.workflow.dispose();f.open();const other={...f.document,uri:{scheme:'file',fsPath:alias},save:async()=>{saves++;return true;}};
  f.api.workspace.textDocuments=[other];f.switchEditor(other);
  await assert.rejects(f.workflow.test(),/save.*unconfirmed/i);assert.equal(saves,1);assert.deepEqual(f.executions,[]);
  reply(true);await new Promise(resolve=>setImmediate(resolve));await f.workflow.test();assert.equal(saves,2);assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
test('concurrent Go workflows dispatch at most one save for the same file',{timeout:2000},async()=>{
 const f=await requestFixture();try{
  const firstWorkflow=f.workflow;f.open();const secondWorkflow=f.workflow,replies=[];f.api.workspace.textDocuments=[f.document];
  f.document.save=()=>new Promise(resolve=>replies.push(resolve));
  const first=firstWorkflow.test().then(value=>({value}),error=>({error}));
  const second=secondWorkflow.test().then(value=>({value}),error=>({error}));
  while(!replies.length)await new Promise(resolve=>setImmediate(resolve));
  for(let index=0;index<30;index++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(replies.length,1);assert.deepEqual(f.executions,[]);
  if(firstWorkflow.status().running)firstWorkflow.cancel();if(secondWorkflow.status().running)secondWorkflow.cancel();
  const outcomes=await Promise.all([first,second]);assert.equal(outcomes.filter(outcome=>/save.*unconfirmed/i.test(outcome.error?.message||'')).length,1);
  replies[0](true);await new Promise(resolve=>setImmediate(resolve));firstWorkflow.dispose();
 }finally{await f.close();}
});
test('a real Theia document save remains owned after Go cancellation',{timeout:2000},async()=>{
 const f=await requestFixture();try{
  const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));
  const {DocumentDataExt}=runtime('@theia/plugin-ext/lib/plugin/document-data'),{URI}=runtime('@theia/core/shared/vscode-uri');
  let reply,saves=0;const proxy={$trySaveDocument:()=>{saves++;return saves===1?new Promise(resolve=>{reply=resolve;}):Promise.resolve(true);}};
  const document=new DocumentDataExt(proxy,URI.file(f.document.uri.fsPath),['package main; func main() {}'],'\n','go',1,false,'utf8').document;
  f.api.workspace.textDocuments=[document];f.switchEditor(document);
  const first=f.workflow.test();while(!reply)await new Promise(resolve=>setImmediate(resolve));f.workflow.cancel();assert.equal((await first).cancelled,true);
  await assert.rejects(f.workflow.test(),/save.*unconfirmed/i);assert.equal(saves,1);assert.deepEqual(f.executions,[]);
  reply(true);await new Promise(resolve=>setImmediate(resolve));await f.workflow.test();assert.equal(saves,2);assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
test('a cancelled embedded-resource save is not repeated before its original receipt',{timeout:2000},async()=>{
 const f=await requestFixture();try{
  const asset=join(f.environment.YNX_LOCAL_WORKSPACE,'message.txt');await writeFile(asset,'original');let reply,saves=0;
  const document={uri:{scheme:'file',fsPath:asset},isClosed:false,isDirty:true,version:1,save:()=>{saves++;return saves===1?new Promise(resolve=>{reply=resolve;}):Promise.resolve(true);}};
  f.hooks.embedInputs=()=>[asset];f.api.workspace.textDocuments=[f.document,document];
  const first=f.workflow.test();while(!reply)await new Promise(resolve=>setImmediate(resolve));f.workflow.cancel();assert.equal((await first).cancelled,true);
  await assert.rejects(f.workflow.test(),/save.*unconfirmed/i);assert.equal(saves,1);assert.deepEqual(f.executions,[]);
  document.isDirty=false;reply(true);await new Promise(resolve=>setImmediate(resolve));await f.workflow.test();
  assert.equal(saves,2);assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
for(const receipt of [undefined,null,{},'saved',1])test(`a malformed Go save receipt remains unconfirmed: ${String(receipt)}`,{timeout:2000},async()=>{
 const f=await requestFixture();try{
  let saves=0;f.api.workspace.textDocuments=[f.document];f.document.save=async()=>{saves++;return receipt;};
  await assert.rejects(f.workflow.test(),/Save the Go sources/);await assert.rejects(f.workflow.test(),/save.*unconfirmed/i);
  assert.equal(saves,1);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('a rejected Go save is not automatically repeated',{timeout:2000},async()=>{
 const f=await requestFixture(),failure=Error('save reply lost');try{
  let saves=0;f.api.workspace.textDocuments=[f.document];f.document.save=async()=>{saves++;throw failure;};
  await assert.rejects(f.workflow.test(),error=>error===failure);await assert.rejects(f.workflow.test(),/save.*unconfirmed/i);
  assert.equal(saves,1);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('all project Go files cross save while foreign and non-Go documents stay untouched',{timeout:2000},async()=>{
 const f=await requestFixture();try{let currentSaves=0,otherSaves=0,foreignSaves=0;f.document.save=async()=>{currentSaves++;return true;};
  const other={uri:{scheme:'file',fsPath:join(f.document.uri.fsPath,'..','other.go')},version:1,isDirty:false,save:async()=>{otherSaves++;await writeFile(other.uri.fsPath,'package main\n');return true;}};
  const outside={uri:{scheme:'file',fsPath:join(f.document.uri.fsPath,'..','..','foreign.go')},isDirty:true,save:async()=>{foreignSaves++;return true;}};
  const readme={uri:{scheme:'file',fsPath:join(f.document.uri.fsPath,'..','README.md')},save:outside.save};
  f.api.workspace.textDocuments=[f.document,other,outside,readme];await f.workflow.test();assert.equal(currentSaves,1);assert.equal(otherSaves,1);assert.equal(foreignSaves,0);assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
test('edits to an already saved source during another save invalidate the same request',{timeout:2000},async()=>{
 const f=await requestFixture();try{f.document.isDirty=false;f.document.version=1;f.document.save=async()=>true;
  const other={uri:{scheme:'file',fsPath:join(f.document.uri.fsPath,'..','other.go')},version:1,isDirty:false,save:async()=>{f.document.version++;return true;}};
  f.api.workspace.textDocuments=[f.document,other];await assert.rejects(f.workflow.test(),/Save the Go sources/);assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);
 }finally{await f.close();}
});

test('an edit during Go compilation prevents running the completed older binary',{timeout:2000},async()=>{
 const f=await requestFixture();try{const execute=f.api.tasks.executeTask;f.api.tasks.executeTask=async task=>{const result=await execute(task);if(task.definition.stage==='build')f.document.version++;return result;};
  await assert.rejects(f.workflow.run(),/Save the Go sources/);assert.deepEqual(f.executions,['build']);assert.equal(f.workflow.status().running,false);
  f.api.tasks.executeTask=execute;await f.workflow.run();assert.deepEqual(f.executions,['build','build','run']);
 }finally{await f.close();}
});
test('switching editor during a pending save cancels the old request without waiting for its reply',{timeout:2000},async()=>{
 const f=await requestFixture();try{let reply;f.document.save=()=>new Promise(resolve=>reply=resolve);const pending=f.workflow.test();while(!reply)await new Promise(resolve=>setImmediate(resolve));
  f.switchEditor({uri:{scheme:'file',fsPath:f.document.uri.fsPath+'-other.go'}});f.switchEditor(f.document);assert.equal((await pending).cancelled,true);assert.equal(f.workflow.status().running,false);
  reply(true);await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(f.executions,[]);f.document.save=async()=>true;await f.workflow.test();assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});

test('standalone Configure cannot retarget to another directory while its toolchain picker is pending',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  let release;f.hooks.pick=items=>new Promise(resolve=>{release=()=>resolve(items[0]);});
  const pending=f.workflow.configure();while(!release)await new Promise(resolve=>setImmediate(resolve));
  const directory=join(f.document.uri.fsPath,'..','other');await mkdir(directory);const file=join(directory,'other.go');await writeFile(file,'package main; func main() {}');
  f.switchEditor({...f.document,uri:{scheme:'file',fsPath:file}});release();await pending;
  assert.equal(f.api.workspace.getConfiguration().inspect().workspaceFolderValue,undefined);
  assert.equal(f.workflow.status().running,false);assert.equal(f.workflow.status().configuring,false);assert.deepEqual(f.executions,[]);
  delete f.hooks.pick;f.switchEditor(f.document);await f.workflow.configure();await f.workflow.run();assert.deepEqual(f.executions,['build','run']);
 }finally{await f.close();}
});
test('standalone Configure retires on away-and-back without awaiting a picker reply and allows a fresh choice',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  let release;f.hooks.pick=items=>new Promise(resolve=>{release=()=>resolve(items[0]);});
  const pending=f.workflow.configure();while(!release)await new Promise(resolve=>setImmediate(resolve));
  await assert.rejects(f.workflow.configure(),/already running/);await assert.rejects(f.workflow.run(),/already running/);
  f.switchEditor(undefined);f.switchEditor(f.document);await pending;
  assert.equal(f.workflow.status().configuring,false);assert.equal(f.api.workspace.getConfiguration().inspect().workspaceFolderValue,undefined);
  delete f.hooks.pick;await f.workflow.configure();const chosen=f.api.workspace.getConfiguration().inspect().workspaceFolderValue;
  release();await new Promise(resolve=>setImmediate(resolve));assert.equal(f.api.workspace.getConfiguration().inspect().workspaceFolderValue,chosen);
  await f.workflow.run();assert.deepEqual(f.executions,['build','run']);
 }finally{await f.close();}
});

// Join the real toolbar method/current-editor handler, Go registration and
// retained requestFixture's original Go workflow/task callbacks. The default
// fixture controls toolchain and process boundaries; opt-in tests use Go itself.
async function currentGoButtonFixture(toolchain,actualAdmission=false) {
 const f=await requestFixture(toolchain,actualAdmission),require=createRequire(import.meta.url),handlers=new Map(),calls=[],warnings=[],errors=[];
 const api=f.api;
 api.window.showWarningMessage=async message=>warnings.push(message);api.window.showErrorMessage=async message=>errors.push(message);
 const restore=api.commands.executeCommand;
 api.commands={registerCommand:(id,execute)=>{handlers.set(id,{execute});return{dispose(){}};},executeCommand:async(id,...args)=>{if(id==='ynx.workbench.awaitTaskRestoration')return restore(id,...args);calls.push(id);const handler=handlers.get(id);if(!handler)throw Error('Unexpected fallback: '+id);return handler.execute(...args);},isEnabled:id=>handlers.has(id)};
 const module={exports:{}};
 vm.runInNewContext(await readFile(new URL('./extension.cjs',import.meta.url),'utf8'),{module,exports:module.exports,process,require:name=>name==='vscode'?api:name==='./go-tasks.cjs'?{createGoTasks:()=>f.workflow}:require(name)});
 module.exports.activate({subscriptions:[]});
 const {DebugSelectionContribution}=require('../../../runtime/ynx-workbench/lib/debug-selection.js');
 const uri=require('node:url').pathToFileURL(f.document.uri.fsPath).toString();f.document.uri.toString=()=>uri;f.document.languageId='go';
 const editors={currentEditor:{editor:{uri:{scheme:'file',toString:()=>uri},document:{languageId:'go'}}}},configurations={};
 const contribution=new DebugSelectionContribution(api.commands,editors,configurations);
 contribution.registerCommands({registerCommand:(command,handler)=>handlers.set(command.id,handler)});
 const {WorkbenchControlsContribution}=require('../../../runtime/ynx-workbench/lib/workbench-controls.js');
 const clickTriangle=()=>WorkbenchControlsContribution.prototype.runEditor.call({editors,run:(id,...args)=>api.commands.executeCommand(id,...args),closeRunMenu(){},translate:(_key,text)=>text},editors.currentEditor);
 return {...f,api,handlers,calls,warnings,errors,editors,configurations,contribution,clickTriangle,workflow:f.workflow};
}
test('toolbar runs the selected Go package with the admitted compiler',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await currentGoButtonFixture(toolchain,true);let output='';
 try{
  const project=f.environment.YNX_LOCAL_WORKSPACE,dir=join(project,'sub'),file=join(dir,'main.go');await mkdir(dir);
  await writeFile(join(project,'go.mod'),'module example.test/toolbar\n\ngo 1.25\n');await writeFile(f.document.uri.fsPath,'package main\nfunc main(){println("ROOT_PACKAGE")}\n');await writeFile(file,'package main\nfunc main(){println("TOOLBAR_PACKAGE")}\n');
  f.hooks.execute=async(task,execution,listeners)=>{const child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>output+=part);child.once('close',code=>{for(const listener of listeners)listener({execution,exitCode:code??1});});return execution;};
  await f.workflow.configure();const saved=JSON.stringify(f.saved),uri=createRequire(import.meta.url)('node:url').pathToFileURL(file).toString(),doc={uri:{scheme:'file',fsPath:file,toString:()=>uri},languageId:'go',version:1,isDirty:false,isClosed:false,getText:()=>createRequire(import.meta.url)('node:fs').readFileSync(file,'utf8'),save:async()=>true};
  f.switchEditor(doc);f.editors.currentEditor.editor.uri={scheme:'file',toString:()=>uri};
  assert.equal((await f.clickTriangle()).exitCode,0);assert.match(output,/TOOLBAR_PACKAGE/);assert.doesNotMatch(output,/ROOT_PACKAGE/);assert.equal(f.submitted[0].definition.target,'sub');assert.equal(JSON.stringify(f.saved),saved);assert.deepEqual(f.errors,[]);
  output='';await writeFile(file,'package main\nfunc main( {\n');doc.version++;
  const failure=await f.clickTriangle();assert.equal(failure,false);assert.match(output,/syntax error/i);assert.deepEqual(f.executions,['build','run','build']);assert.equal(f.submitted[2].definition.target,'sub');assert.equal(JSON.stringify(f.saved),saved);assert.ok(f.errors.some(message=>/Go build failed/i.test(message)));
 }finally{await f.close();}
});
test('native Go Run preserves cancelled setup and an original lost task without replay',{timeout:4000},async()=>{
 const f=await currentGoButtonFixture(),require=createRequire(import.meta.url),{NativeWorkbenchCommands}=require('../../../runtime/ynx-workbench/lib/native-workbench-commands.js');
 f.api.commands.getCommand=id=>f.handlers.has(id)?{id}:undefined;const target={chrome:{webview:{}}},native=new NativeWorkbenchCommands(f.api.commands,target,'en',{getContext:async()=>({mode:'local',platform:'win32'})});await native.onStart();
 const invoke=()=>target.__ynxWindowsWorkbenchCommand('workbench.action.debug.run','fbcf6585-a642-40b7-bc06-57d8f7aff876');
 try{
  f.hooks.pick=()=>undefined;assert.equal((await invoke()).accepted,false);assert.deepEqual(f.executions,[]);
  f.hooks.pick=items=>items[0];f.hooks.signalStart=true;let end,terminations=0;
  f.hooks.execute=async(_task,execution,listeners)=>{execution.terminate=()=>{terminations++;};end=()=>{for(const listener of listeners)listener({execution,exitCode:143});};throw Error('original build reply lost');};
  assert.equal((await invoke()).accepted,false);assert.equal(f.workflow.status().running,true);assert.deepEqual(f.executions,['build']);assert.equal(terminations,1);
  assert.equal((await invoke()).accepted,false);assert.deepEqual(f.executions,['build']);assert.equal(terminations,1);end();assert.equal(f.workflow.status().running,false);
 }finally{native.onStop();await f.close();}
});
test('normal toolbar triangle reaches original Go task terminal, cwd and repeat result with first notice open',{timeout:2000},async()=>{
 const f=await currentGoButtonFixture();try {
  const run=f.handlers.get('ynx.workbench.runEditorFile');assert.equal(run.isEnabled(),true);
  assert.equal((await f.clickTriangle()).exitCode,0);assert.deepEqual(f.executions,['build','run']);assert.deepEqual(f.counts(),{picks:1,notices:1});
  for(const task of f.submitted){assert.equal(task.execution.options.cwd,join(f.document.uri.fsPath,'..'));assert.equal(task.presentationOptions.reveal,f.api.TaskRevealKind.Always);assert.equal(task.presentationOptions.panel,f.api.TaskPanelKind.Shared);}
  const first=f.submitted[0].definition.runId;assert.equal((await f.clickTriangle()).exitCode,0);assert.deepEqual(f.executions,['build','run','build','run']);assert.notEqual(f.submitted[2].definition.runId,first);
  assert.deepEqual(f.counts(),{picks:1,notices:1});assert.deepEqual(f.errors,[]);assert.deepEqual(f.warnings,[]);assert.equal(f.workflow.status().running,false);assert.deepEqual(f.calls,['ynx.workbench.runEditorFile','ynx.go.run','ynx.workbench.runEditorFile','ynx.go.run']);
 }finally{await f.close();}
});
test('toolbar triangle retains owned cancel, terminal exit and retry instead of starting stale run',{timeout:2000},async()=>{
 const f=await currentGoButtonFixture();try {
  // A stale C++ debugger must not steal the current Go Run or its cancel.
  const selected={configuration:{name:'TEST_ONLY_cpp_launch',type:'lldb-dap'}};
  f.configurations.current=selected;
  let deliver,terminated=0,entered;
  const entry=new Promise(resolve=>{entered=resolve;});
  f.hooks.execute=(task,execution,listeners)=>new Promise(resolve=>{execution.terminate=()=>{terminated++;for(const fn of listeners)fn({execution,exitCode:143});return Promise.resolve();};deliver=()=>resolve(execution);entered();});
  const pending=f.clickTriangle();
  // Abort quickly on the old incorrect fallback, without a timeout polling loop.
  await Promise.race([pending.then(()=>{throw Error('Run returned before Go task entry');}),entry]);
  assert.equal(await f.handlers.get('ynx.go.cancel').execute(),true);deliver();assert.equal((await pending).cancelled,true);assert.equal(terminated,1);assert.deepEqual(f.executions,['build']);assert.equal(f.workflow.status().running,false);
  delete f.hooks.execute;assert.equal((await f.clickTriangle()).exitCode,0);assert.deepEqual(f.executions,['build','build','run']);assert.deepEqual(f.errors,[]);assert.equal(f.workflow.status().running,false);assert.equal(f.configurations.current,selected);
 }finally{await f.close();}
});
test('current Go triangle owns its real task while explicit project Run and Debug preserve launch selection',async()=>{
 const f=await currentGoButtonFixture();try {
  assert.equal(f.contribution.currentFileCommand(true),'select.debug.configuration');
  const selected={configuration:{name:'TEST_ONLY_user_launch',type:'lldb-dap'}};
  f.configurations.current=selected;
  assert.equal(f.contribution.fileCommands()[0],'ynx.go.run');assert.equal(f.contribution.currentFileCommand(false),'workbench.action.debug.run');
  assert.equal((await f.clickTriangle()).exitCode,0);
  assert.deepEqual(f.executions,['build','run']);assert.equal(f.workflow.status().running,false);
  assert.equal(f.configurations.current,selected);
  assert.equal(f.contribution.currentFileCommand(true),'workbench.action.debug.start');
  let debugCalls=0;f.handlers.set('workbench.action.debug.start',{execute:()=>{debugCalls++;return 'explicit-project-debug';}});
  assert.equal(await f.handlers.get('ynx.workbench.debugCurrentFile').execute(),'explicit-project-debug');
  assert.equal(debugCalls,1);assert.deepEqual(f.executions,['build','run']);assert.equal(f.configurations.current,selected);
  // A debug-source tab is not a saved current file. The current-file triangle
  // must not run a stale project launcher; explicit project commands remain
  // available through their own framework command IDs and saved selection.
  f.editors.currentEditor.editor.uri.scheme='debug';
  assert.equal(f.contribution.fileCommands(),undefined);
  assert.equal(f.handlers.get('ynx.workbench.runEditorFile').isEnabled(),false);
  await assert.rejects(f.clickTriangle(),/No current-file runner/);
  let projectRuns=0;f.handlers.set('workbench.action.debug.run',{execute:()=>{projectRuns++;return 'explicit-project-run';}});
  assert.equal(await f.api.commands.executeCommand('workbench.action.debug.run'),'explicit-project-run');
  assert.equal(projectRuns,1);
  assert.equal(f.contribution.currentFileCommand(true),'workbench.action.debug.start');
  assert.equal(await f.handlers.get('ynx.workbench.debugCurrentFile').execute(),'explicit-project-debug');
  assert.equal(debugCalls,2);assert.equal(f.configurations.current,selected);
  assert.deepEqual(f.executions,['build','run']);
 }finally{await f.close();}
});

test('Go final launch refuses source, editor or permission changes during executable inspection and permits retry',{timeout:5000},async()=>{
 for(const change of ['source','editor','trust']){
  const f=await requestFixture();try {
   f.hooks.headerRead=()=>{
    if(change==='source'){f.document.version++;f.document.isDirty=true;}
    if(change==='editor')f.switchEditor({uri:{scheme:'file',fsPath:f.document.uri.fsPath+'-other.go'}});
    if(change==='trust')f.api.workspace.isTrusted=false;
   };
   await assert.rejects(f.workflow.run(),change==='source'?/Save the Go sources/:/changed/);
   assert.deepEqual(f.executions,['build'],'Invalidated request must not launch the old program');
   assert.equal(f.workflow.status().running,false);
   delete f.hooks.headerRead;f.document.isDirty=false;f.api.workspace.isTrusted=true;f.switchEditor(f.document);
   assert.equal((await f.workflow.run()).exitCode,0);
   assert.deepEqual(f.executions,['build','build','run']);assert.equal(f.counts().picks,1);
  }finally{await f.close();}
 }
});

test('stale saved Go root reconfigures from admitted toolchain and continues the original Run once', {timeout:2000}, async()=>{
 const f=await requestFixture();try {
  await f.workflow.run();f.executions.length=0;
  f.saved={...f.saved,toolchain:{...f.saved.toolchain,root:'/old/runtime/go'}};
  assert.equal((await f.workflow.run()).exitCode,0);assert.deepEqual(f.executions,['build','run']);
  assert.equal(f.saved.toolchain.root,'/fixture/go');assert.equal(f.counts().picks,2);
  await f.workflow.run();assert.equal(f.counts().picks,2);assert.equal(f.executions.length,4);
 }finally{await f.close();}
});
test('stale Go recovery cancellation preserves the old setting and does not run, then retries', {timeout:2000},async()=>{
 const f=await requestFixture();try {
  await f.workflow.run();f.executions.length=0;
  const stale={...f.saved,toolchain:{...f.saved.toolchain,root:'/old/runtime/go'}};f.saved=stale;
  f.hooks.pick=async()=>undefined;await f.workflow.run();assert.equal(f.saved,stale);assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);
  delete f.hooks.pick;await f.workflow.run();assert.deepEqual(f.executions,['build','run']);
 }finally{await f.close();}
});
test('stale Go recovery cannot revive a cancelled or switched original request', {timeout:2000},async()=>{
 for(const change of ['cancel','file','trust']){const f=await requestFixture();try {
  await f.workflow.run();f.executions.length=0;const stale={...f.saved,toolchain:{...f.saved.toolchain,root:'/old/runtime/go'}};f.saved=stale;
  f.hooks.pick=async items=>{if(change==='cancel')f.workflow.cancel();if(change==='file')f.switchEditor({uri:{scheme:'file',fsPath:f.document.uri.fsPath+'other.go'}});if(change==='trust')f.api.workspace.isTrusted=false;return items[0];};
  if(change==='trust')await assert.rejects(f.workflow.run(),/changed/);else await f.workflow.run();
  assert.equal(f.saved,stale);assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);
 }finally{await f.close();}}
});
test('runtime Go verification failure is not mistaken for stale project configuration', {timeout:2000},async()=>{
 const f=await requestFixture();try {
  await f.workflow.run();f.executions.length=0;const saved=f.saved,picks=f.counts().picks;
  f.hooks.verify=async()=>{throw Error('runtime metadata does not match installed binary');};
  await assert.rejects(f.workflow.run(),/metadata does not match/);assert.equal(f.saved,saved);assert.equal(f.counts().picks,picks);assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);
 }finally{await f.close();}
});

test('persisted Go choice without current runtime admission uses native selection, preserving settings until reopen',async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-stale-no-admission-')));
 try {
  const {createGoTasks}=createRequire(import.meta.url)('./go-tasks.cjs');let selections=0,launches=0,writes=0;
  const old={mode:'package',target:'.',toolchain:{root:'/old/runtime/go'}};
  const api={workspace:{isTrusted:true,workspaceFolders:[{uri:{scheme:'file',fsPath:root}}],getConfiguration:()=>({inspect:()=>({workspaceFolderValue:old}),update:()=>{writes++;}})},
   CancellationTokenSource:class{token={};cancel(){}dispose(){}},
   commands:{executeCommand:async id=>{if(id==='ynx.workbench.awaitTaskRestoration')return 1;assert.equal(id,'ynx.workbench.selectGoToolchain');selections++;return{effective:'after-reopen'};}},
   tasks:{taskExecutions:[],registerTaskProvider:()=>({dispose(){}}),executeTask:()=>{launches++;}}};
  const workflow=createGoTasks(api,{subscriptions:[]},{YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROJECT_ID:'00000000-0000-4000-8000-000000000001',YNX_WORKSPACE_MODE:'local'});
  await workflow.run();assert.equal(selections,1);assert.equal(launches,0);assert.equal(writes,0);assert.equal(workflow.status().running,false);workflow.dispose();
 }finally{await rm(root,{recursive:true,force:true});}
});

test('a started Go task with a lost reply keeps ownership, terminates once and releases only on its own end',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  let end,foreignEnd,terminations=0;const failure=Error('accepted task reply lost');f.hooks.signalStart=true;
  f.hooks.execute=async(task,execution,listeners)=>{execution.terminate=()=>{terminations++;};end=()=>{for(const fn of listeners)fn({execution,exitCode:143});};foreignEnd=()=>{for(const fn of listeners)fn({execution:{task:{definition:{...task.definition,runId:'foreign'}}},exitCode:0});};throw failure;};
  await assert.rejects(f.workflow.run(),error=>error===failure);assert.equal(terminations,1);assert.equal(f.workflow.status().running,true);
  await assert.rejects(f.workflow.run(),/already running/);foreignEnd();assert.equal(f.workflow.status().running,true);
  assert.equal(f.workflow.cancel(),true);assert.equal(terminations,1);end();assert.equal(f.workflow.status().running,false);
  delete f.hooks.execute;await f.workflow.run();assert.deepEqual(f.executions,['build','build','run']);assert.equal(terminations,1);
 }finally{await f.close();}
});
test('Go run blocks a second build after a lost reply until its late original task ends',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  const failure=Error('original build reply lost');let original,end,terminations=0;
  f.hooks.execute=async(task,execution,listeners)=>{original=execution;execution.terminate=()=>{terminations++;};end=()=>{for(const fn of listeners)fn({execution,exitCode:143});};throw failure;};
  await assert.rejects(f.workflow.run(),error=>error===failure);assert.equal(f.workflow.status().running,true);await assert.rejects(f.workflow.run(),/already running/);assert.deepEqual(f.executions,['build']);
  f.signalStart(original);assert.equal(terminations,1);assert.equal(f.workflow.status().running,true);end();assert.equal(f.workflow.status().running,false);
  delete f.hooks.execute;await f.workflow.run();assert.deepEqual(f.executions,['build','build','run']);
 }finally{await f.close();}
});
test('cancellation after observed start stops once before a late reply and never revives the old request',{timeout:2000},async()=>{
 const f=await requestFixture();try {
  let reply,terminations=0;f.hooks.signalStart=true;
  f.hooks.execute=(task,execution,listeners)=>new Promise(resolve=>{reply=()=>resolve(execution);execution.terminate=()=>{terminations++;for(const fn of listeners)fn({execution,exitCode:143});return Promise.resolve();};});
  const pending=f.workflow.run();while(!reply)await new Promise(resolve=>setImmediate(resolve));assert.equal(f.workflow.cancel(),true);
  assert.equal((await pending).cancelled,true);assert.equal(terminations,1);assert.equal(f.workflow.status().running,false);
  delete f.hooks.execute;await f.workflow.run();reply();await new Promise(resolve=>setImmediate(resolve));assert.equal(terminations,1);assert.deepEqual(f.executions,['build','build','run']);assert.equal(f.workflow.status().running,false);
 }finally{await f.close();}
});
test('a started task missing its reply handle retains first failure when owned termination also fails',async()=>{
 const task={definition:{runId:'owned',stage:'build'}},operation={cancelled:false},ends=new Set();let start,original,terminated=0;
 const api={tasks:{onDidStartTask:fn=>{start=fn;return{dispose(){}};},onDidEndTaskProcess:fn=>{ends.add(fn);return{dispose:()=>ends.delete(fn)};},onDidEndTask:()=>({dispose(){}}),executeTask:async()=>{original={task,terminate(){terminated++;throw Error('cleanup refused');}};start({execution:original});return undefined;}}};
 await assert.rejects(executeGoTask(api,task,operation),/did not return a live execution/);
 assert.match(operation.failure.message,/did not return/);assert.equal(operation.cleanupFailure.message,'cleanup refused');assert.equal(operation.cleanupPending,true);assert.equal(terminated,1);
 operation.execution.terminate();assert.equal(terminated,1);for(const fn of ends)fn({execution:original,exitCode:143});assert.equal(operation.cleanupPending,false);assert.equal(ends.size,0);
});

async function commandFixture(workflow,window,l10n) {
 const module={exports:{}},commands=new Map(),require=createRequire(import.meta.url);
 vm.runInNewContext(await readFile(new URL('./extension.cjs',import.meta.url),'utf8'),{module,exports:module.exports,process,require:name=>name==='vscode'?{l10n,window,commands:{registerCommand:(id,fn)=>{commands.set(id,fn);return{dispose(){}};}}}:name==='./go-tasks.cjs'?{createGoTasks:()=>workflow}:require(name)});
 module.exports.activate({subscriptions:[]});return commands;
}
test('Go command failure notices do not hold completion or prevent another run',async()=>{
 const warnings=[],result={exitCode:1};let runs=0;
 const commands=await commandFixture({run:async()=>{runs++;return result;}},{showWarningMessage:message=>{warnings.push(message);return new Promise(()=>{});},showErrorMessage:()=>{throw Error('unexpected error notice');}});
 for(let i=0;i<2;i++){
  const pending=commands.get('ynx.go.run')();
  const outcome=await Promise.race([pending,new Promise(resolve=>setImmediate(()=>resolve('NOT_SETTLED')))]);
  assert.equal(outcome,result);
 }
 assert.equal(runs,2);assert.equal(warnings.length,2);
});
test('unknown Go task result is returned while warning remains open',async()=>{
 const result={unknown:true};let notices=0;
 const commands=await commandFixture({test:async()=>result},{showWarningMessage:()=>{notices++;return new Promise(()=>{});}});
 const outcome=await Promise.race([commands.get('ynx.go.test')(),new Promise(resolve=>setImmediate(()=>resolve('NOT_SETTLED')))]);
 assert.equal(outcome,result);assert.equal(notices,1);
});
test('cancelled post-process verification reports the observed exit without blocking the command',async()=>{
 const result={cancelled:true,inputUnverified:true,observedExitCode:0},warnings=[];
 const commands=await commandFixture({build:async()=>result},{showWarningMessage:message=>{warnings.push(message);return new Promise(()=>{});}});
 const outcome=await Promise.race([commands.get('ynx.go.build')(),new Promise(resolve=>setImmediate(()=>resolve('NOT_SETTLED')))]);
 assert.equal(outcome,result);assert.match(warnings.join(''),/exited with code 0.*verification was cancelled/i);
});
test('a Go run cancelled before its first task returns an explicit unsuccessful result',async()=>{
 const commands=await commandFixture({run:async()=>undefined},{});assert.equal(await commands.get('ynx.go.run')(),false);
});
test('Go command preserves failure presentation for falsy and unreadable causes without secondary rejection',async()=>{
 const fallback='The Go command failed. Check the task terminal and project configuration, then retry.';
 for(const cause of [undefined,null,false,0,'PUBLIC failure',Object.defineProperty({},'message',{get(){throw Error('unreadable');}})]){
  const errors=[];const commands=await commandFixture({run:async()=>{throw cause;}},{showErrorMessage:message=>{errors.push(message);return new Promise(()=>{});}});
  const outcome=await Promise.race([commands.get('ynx.go.run')(),new Promise(resolve=>setImmediate(()=>resolve('NOT_SETTLED')))]);
  assert.equal(outcome,false);assert.deepEqual(errors,[fallback]);
 }
});
test('Go notification transport throws or rejects without changing the original command result',async()=>{
 for(const kind of ['throw','reject']){
  const notice=()=>{if(kind==='throw')throw Error('disposed notification');return Promise.reject(Error('disposed notification'));};
  const result={exitCode:2};const commands=await commandFixture({run:async()=>result,cancel:()=>{throw Error('PUBLIC original stop failure');}},{showWarningMessage:notice,showErrorMessage:notice});
  assert.equal(await commands.get('ynx.go.run')(),result);assert.equal(await commands.get('ynx.go.cancel')(),undefined);
 }
});
test('Go fallback command failure is localized by the shipped Chinese bundle',async()=>{
 const bundle=JSON.parse(await readFile(new URL('../l10n/bundle.l10n.zh-cn.json',import.meta.url),'utf8')),errors=[];
 const commands=await commandFixture({run:async()=>{throw undefined;}},{showErrorMessage:message=>errors.push(message)},{t:message=>bundle[message]||message});
 await commands.get('ynx.go.run')();assert.deepEqual(errors,['Go 命令失败。请检查任务终端和项目配置，然后重试。']);
});
test('Go embedded-resource failures reach the command user in Chinese',async()=>{
 const bundle=JSON.parse(await readFile(new URL('../l10n/bundle.l10n.zh-cn.json',import.meta.url),'utf8'));
 for(const message of ['Go embedded resource changed. Review it and run again.','Go embedded resources are unavailable. Save the original resource files before running.','Go embedded resource discovery is unavailable.','Earlier Go embedded resource discovery is still pending. Wait before retrying.','Earlier Go project path lookups are still pending. Wait before retrying.','Go project path lookup timed out.','Save new project files before running a package with embedded resources.','The Go embedded resource has multiple open editors. Review them before running.','Invalid Go embedded resource listing.']){
  const errors=[];const commands=await commandFixture({build:async()=>{throw Error(message);}},{showErrorMessage:value=>errors.push(value)},{t:value=>bundle[value]||value});
  await commands.get('ynx.go.build')();assert.ok(bundle[message],message);assert.deepEqual(errors,[bundle[message]]);
 }
});
test('Go source and module identity failures reach the command user in Chinese',async()=>{
 const bundle=JSON.parse(await readFile(new URL('../l10n/bundle.l10n.zh-cn.json',import.meta.url),'utf8'));
 for(const message of ['Go source uses an alternate project path. Reopen the original file before running.','Go module file uses an alternate project path. Reopen the original file before running.','Multiple Go source editors refer to the same file. Review them before running.']){
  const errors=[],commands=await commandFixture({build:async()=>{throw Error(message);}},{showErrorMessage:value=>errors.push(value)},{t:value=>bundle[value]||value});
  await commands.get('ynx.go.build')();assert.ok(bundle[message],message);assert.deepEqual(errors,[bundle[message]]);
 }
});

test('saved first Go configuration continues when its completion notification is disposed',async()=>{
 for(const cause of [undefined,Error('notification disposed')]){
  const f=await requestFixture();try{
   f.hooks.notice=()=>{throw cause;};
   assert.equal((await f.workflow.run()).exitCode,0);
   assert.deepEqual(f.executions,['build','run']);assert.deepEqual(f.counts(),{picks:1,notices:1});
   assert.equal(f.workflow.status().running,false);assert.equal(f.workflow.status().configuring,false);
   delete f.hooks.notice;await f.workflow.run();assert.equal(f.counts().picks,1);assert.deepEqual(f.executions,['build','run','build','run']);
  }finally{await f.close();}
 }
});

for(const [name,change,pattern]of [
 ['trust revoked',f=>{f.api.workspace.isTrusted=false;},/changed/],
 ['workspace instance replaced',f=>{f.api.workspace.workspaceFolders=[{uri:{...f.api.workspace.workspaceFolders[0].uri}}];},/changed/],
 ['folder URI retargeted',f=>{f.api.workspace.workspaceFolders[0].uri.fsPath+='-other';},/changed/],
 ['project identity replaced',f=>{f.environment.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000099';},/changed/],
 ['saved source changed',f=>{f.document.version++;f.document.isDirty=true;},/Save the Go sources/],
])test('queued Go task never launches after '+name+' and permits an explicit valid retry',{timeout:3000},async()=>{
 const f=await requestFixture();const folder=f.api.workspace.workspaceFolders[0],folderPath=folder.uri.fsPath,projectId=f.environment.YNX_LOCAL_PROJECT_ID,register=f.api.tasks.onDidStartTask;let queued=false;
 try{
  f.api.tasks.onDidStartTask=callback=>{const subscription=register(callback);if(!queued){queued=true;queueMicrotask(()=>change(f));}return subscription;};
  await assert.rejects(f.workflow.run(),pattern);assert.equal(queued,true);assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);
  f.api.tasks.onDidStartTask=register;f.api.workspace.isTrusted=true;f.api.workspace.workspaceFolders=[folder];folder.uri.fsPath=folderPath;f.environment.YNX_LOCAL_PROJECT_ID=projectId;f.document.isDirty=false;
  await f.workflow.run();assert.deepEqual(f.executions,['build','run']);assert.equal(f.workflow.status().running,false);
 }finally{await f.close();}
});

async function moduleSaveFixture(name='go.mod') {
 const f=await requestFixture(),root=join(f.document.uri.fsPath,'..');
 await writeFile(join(root,'go.mod'),'module example.test/local\ngo 1.25\n');
 const descriptor={uri:{scheme:'file',fsPath:join(root,name)},version:1,isDirty:true,isClosed:false,save:async()=>{descriptor.isDirty=false;return true;}};
 if(name==='go.sum')await writeFile(descriptor.uri.fsPath,'');
 f.api.workspace.textDocuments=[f.document,descriptor];return Object.assign(f,{descriptor,root});
}
for(const name of ['go.mod','go.sum'])test(`Go module save: ${name} refusal blocks task dispatch`,async()=>{
 const f=await moduleSaveFixture(name);try{let saves=0;f.descriptor.save=async()=>{saves++;return false;};await assert.rejects(f.workflow.test(),/Save the Go sources/);assert.equal(saves,1);assert.deepEqual(f.executions,[]);}finally{await f.close();}
});
for(const name of ['go.mod','go.sum'])test(`Go module save: newly opened ${name} blocks dispatch until its editor is saved`,async()=>{
 const f=await moduleSaveFixture(name);try{
  f.api.workspace.textDocuments=[f.document];let saves=0;
  f.descriptor.save=async()=>{saves++;f.descriptor.isDirty=false;return true;};
  f.document.save=async()=>{f.api.workspace.textDocuments.push(f.descriptor);return true;};
  await assert.rejects(f.workflow.test(),/Save the Go sources/);assert.deepEqual(f.executions,[]);assert.equal(saves,0);
  f.document.save=async()=>true;await f.workflow.test();assert.deepEqual(f.executions,['test']);assert.equal(saves,1);
 }finally{await f.close();}
});
test('Go module save: a newly opened nearer module cannot be skipped during dispatch',async()=>{
 const f=await moduleSaveFixture();try{
  const nested=join(f.root,'nested');await mkdir(nested);await writeFile(join(nested,'main.go'),'package main\n');f.document.uri.fsPath=join(nested,'main.go');
  f.api.workspace.textDocuments=[f.document];const nearer={uri:{scheme:'file',fsPath:join(nested,'go.mod')},isDirty:true,isClosed:false,version:1,save:async()=>true};
  f.document.save=async()=>{f.api.workspace.textDocuments.push(nearer);return true;};
  await assert.rejects(f.workflow.test(),/Save the Go sources/);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('Go module save: a nearer manifest created during build prevents program dispatch',async()=>{
 const f=await moduleSaveFixture();try{
  const nested=join(f.root,'nested');await mkdir(nested);await writeFile(join(nested,'main.go'),'package main\n');f.document.uri.fsPath=join(nested,'main.go');
  f.hooks.execute=async(task,execution,listeners)=>{if(task.definition.stage==='build'){const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);await writeFile(join(nested,'go.mod'),'module example.test/new\n');}setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};
  await assert.rejects(f.workflow.run(),/Save the Go sources/);assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('Go module save: saves owning module before dispatch and leaves unrelated modules alone',async()=>{
 const f=await moduleSaveFixture();try{
  const child=join(f.root,'other');await mkdir(child);await writeFile(join(child,'go.mod'),'module other\n');
  let unrelated=0,saves=0;const foreign={...f.descriptor,uri:{scheme:'file',fsPath:join(child,'go.mod')},save:async()=>{unrelated++;return false;}};
  f.api.workspace.textDocuments.push(foreign,{...foreign,uri:{scheme:'file',fsPath:join(f.root,'..','go.mod')}});
  f.descriptor.save=async()=>{saves++;f.descriptor.isDirty=false;return true;};
  f.hooks.execute=async(task,execution,listeners)=>{assert.equal(saves,1);assert.equal(f.descriptor.isDirty,false);setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};
  await f.workflow.test();assert.equal(unrelated,0);assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
test('Go module save: cancellation during save blocks dispatch and permits retry',async()=>{
 const f=await moduleSaveFixture();try{let entered;f.descriptor.save=()=>new Promise(resolve=>{entered=resolve;});const pending=f.workflow.test();while(!entered && !f.executions.length)await new Promise(r=>setImmediate(r));assert.equal(typeof entered,'function','module save must be awaited');f.workflow.cancel();assert.equal((await pending).cancelled,true);assert.deepEqual(f.executions,[]);entered(true);f.descriptor.save=async()=>{f.descriptor.isDirty=false;return true;};await f.workflow.test();assert.deepEqual(f.executions,['test']);}finally{await f.close();}
});
test('Go module save: module changed during build cannot launch program',async()=>{
 const f=await moduleSaveFixture();try{f.hooks.execute=async(task,execution,listeners)=>{if(task.definition.stage==='build'){const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);}f.descriptor.version++;f.descriptor.isDirty=true;setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};await assert.rejects(f.workflow.run(),/Save the Go sources/);assert.deepEqual(f.executions,['build']);}finally{await f.close();}
});
test('Go module save: nearest nested module owns descriptors, not its parent',async()=>{
 const f=await moduleSaveFixture();try{
  const nested=join(f.root,'nested');await mkdir(nested);await writeFile(join(nested,'go.mod'),'module example.test/nested\n');await writeFile(join(nested,'main.go'),'package main\n');
  let parentSaves=0,nestedSaves=0;f.descriptor.save=async()=>{parentSaves++;return false;};
  const local={...f.descriptor,uri:{scheme:'file',fsPath:join(nested,'go.mod')},save:async()=>{nestedSaves++;local.isDirty=false;return true;}};
  f.api.workspace.textDocuments.push(local);f.document.uri.fsPath=join(nested,'main.go');await f.workflow.test();assert.equal(parentSaves,0);assert.equal(nestedSaves,1);assert.equal(f.submitted[0].execution.options.cwd,nested);
 }finally{await f.close();}
});
test('Go module save: linked checksum is refused without saving or dispatch',async()=>{
 const f=await moduleSaveFixture('go.sum');try{
  const {symlink}=await import('node:fs/promises');await rm(f.descriptor.uri.fsPath);await symlink(f.document.uri.fsPath,f.descriptor.uri.fsPath);let saves=0;f.descriptor.save=async()=>{saves++;return true;};await assert.rejects(f.workflow.test(),/Save the Go sources/);assert.equal(saves,0);assert.deepEqual(f.executions,[]);
 }finally{await f.close();}
});
test('Go module save: descriptor closed while saving blocks dispatch',async()=>{
 const f=await moduleSaveFixture();try{f.descriptor.save=async()=>{f.descriptor.isClosed=true;f.descriptor.isDirty=false;return true;};await assert.rejects(f.workflow.test(),/Save the Go sources/);assert.deepEqual(f.executions,[]);}finally{await f.close();}
});
for(const state of ['new-unsaved','removed-after-configure'])test(`Go missing module: ${state} save refusal blocks dispatch`,async()=>{
 const f=await requestFixture();try{const file=join(f.document.uri.fsPath,'..','go.mod');if(state==='removed-after-configure'){await writeFile(file,'module example.test/old\ngo 1.25\n');await f.workflow.configure();await rm(file);}let saves=0;const descriptor={uri:{scheme:'file',fsPath:file},isDirty:true,isClosed:false,version:2,save:async()=>{saves++;return false;}};f.api.workspace.textDocuments=[f.document,descriptor];await assert.rejects(f.workflow.test(),/Save the Go sources/);assert.equal(saves,1);assert.deepEqual(f.executions,[]);}finally{await f.close();}
});
test('Go missing module: an open new manifest is saved and run in module mode on the first request',async()=>{
 const f=await requestFixture();try{const file=join(f.document.uri.fsPath,'..','go.mod');let saves=0;const descriptor={uri:{scheme:'file',fsPath:file},isDirty:true,isClosed:false,version:1,save:async()=>{saves++;await writeFile(file,'module example.test/new\ngo 1.25\n');descriptor.isDirty=false;return true;}};f.api.workspace.textDocuments=[f.document,descriptor];await f.workflow.test();assert.equal(saves,1);assert.equal(f.saved.mode,'module');assert.deepEqual(f.executions,['test']);assert.equal(f.submitted[0].execution.options.env.GO111MODULE,'on');}finally{await f.close();}
});
test('Go missing module: removed manifest can be saved under its original module mode',async()=>{
 const f=await moduleSaveFixture();try{await f.workflow.configure();const saved=f.saved;await rm(f.descriptor.uri.fsPath);let saves=0;f.descriptor.save=async()=>{saves++;await writeFile(f.descriptor.uri.fsPath,'module example.test/restored\ngo 1.25\n');f.descriptor.isDirty=false;return true;};await f.workflow.test();assert.equal(f.saved,saved);assert.equal(saves,1);assert.equal(f.submitted[0].execution.options.env.GO111MODULE,'on');}finally{await f.close();}
});
test('Go missing module: nearest open manifest is saved without saving parent or sibling modules',async()=>{
 const f=await moduleSaveFixture();try{const nested=join(f.root,'nested');await mkdir(nested);await writeFile(join(nested,'main.go'),'package main\n');f.document.uri.fsPath=join(nested,'main.go');let parentSaves=0,localSaves=0;f.descriptor.save=async()=>{parentSaves++;return false;};const local={uri:{scheme:'file',fsPath:join(nested,'go.mod')},isDirty:true,isClosed:false,version:1,save:async()=>{localSaves++;await writeFile(local.uri.fsPath,'module example.test/nested\ngo 1.25\n');local.isDirty=false;return true;}};f.api.workspace.textDocuments.push(local,{...local,uri:{scheme:'file',fsPath:join(f.root,'unrelated','go.mod')},save:async()=>{throw Error('unrelated save');}});await f.workflow.test();assert.equal(parentSaves,0);assert.equal(localSaves,1);assert.deepEqual(f.executions,['test']);}finally{await f.close();}
});
test('Go missing module: cancellation while new manifest save waits does not dispatch',async()=>{
 const f=await requestFixture();try{let entered;const descriptor={uri:{scheme:'file',fsPath:join(f.document.uri.fsPath,'..','go.mod')},isDirty:true,isClosed:false,version:1,save:()=>new Promise(resolve=>{entered=resolve;})};f.api.workspace.textDocuments.push(descriptor);const pending=f.workflow.test();while(!entered && !f.executions.length)await new Promise(r=>setImmediate(r));assert.equal(typeof entered,'function');f.workflow.cancel();assert.equal((await pending).cancelled,true);entered(false);assert.deepEqual(f.executions,[]);assert.equal(f.saved.mode,'module');assert.equal(f.workflow.status().running,false);}finally{await f.close();}
});
test('Go descriptor race: checksum replaced by symlink during save blocks dispatch',async()=>{
 const f=await moduleSaveFixture('go.sum');try{const {symlink}=await import('node:fs/promises');f.descriptor.save=async()=>{await rm(f.descriptor.uri.fsPath);await symlink(f.document.uri.fsPath,f.descriptor.uri.fsPath);f.descriptor.isDirty=false;return true;};await assert.rejects(f.workflow.test(),/Save the Go sources/);assert.deepEqual(f.executions,[]);}finally{await f.close();}
});
test('Go descriptor race: later source save cannot replace a saved checksum',async()=>{
 const f=await moduleSaveFixture('go.sum');try{const {rename}=await import('node:fs/promises');f.api.workspace.textDocuments=[f.descriptor,f.document];f.document.save=async()=>{const next=f.descriptor.uri.fsPath+'.next';await writeFile(next,'changed');await rename(next,f.descriptor.uri.fsPath);return true;};await assert.rejects(f.workflow.test(),/Save the Go sources/);assert.deepEqual(f.executions,[]);}finally{await f.close();}
});
test('Go descriptor race: normal atomic save may replace its own inode',async()=>{
 const f=await moduleSaveFixture('go.sum');try{const {rename}=await import('node:fs/promises');f.descriptor.save=async()=>{const next=f.descriptor.uri.fsPath+'.next';await writeFile(next,'saved');await rename(next,f.descriptor.uri.fsPath);f.descriptor.isDirty=false;return true;};await f.workflow.test();assert.deepEqual(f.executions,['test']);}finally{await f.close();}
});
test('Go descriptor race: disk replacement during build blocks program dispatch',async()=>{
 const f=await moduleSaveFixture('go.sum');try{f.hooks.execute=async(task,execution,listeners)=>{await writeFile(f.descriptor.uri.fsPath,'changed on disk');setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};await assert.rejects(f.workflow.run(),/Save the Go sources/);assert.deepEqual(f.executions,['build']);}finally{await f.close();}
});
test('Go task rejection: actual TasksExt keeps a started execution for every falsy RPC failure',async()=>{
 const require=createRequire(import.meta.url),{TasksExtImpl}=require('../../../runtime/theia/node_modules/@theia/plugin-ext/lib/plugin/tasks/tasks'),types=require('../../../runtime/theia/node_modules/@theia/plugin-ext/lib/plugin/types-impl');
 for(const cause of [undefined,null,false,0,'']){
  let ext,terminated=0;const bridge={async $executeTask(dto){await ext.$onDidStartTask({id:1,task:dto},1);throw cause;},$terminateTask(){terminated++;}};ext=new TasksExtImpl({getProxy:()=>bridge},{});
  const task=new types.Task({type:'ynx-go',runId:'owned',stage:'build'},types.TaskScope.Workspace,'Build','YNX Go',new types.ProcessExecution('/fixture/not-executed',[]),[]),operation={cancelled:false};
  const result=await executeGoTask({tasks:ext},task,operation).then(value=>({resolved:true,value}),error=>({rejected:true,error}));
  try{assert.equal(result.rejected,true);assert.equal(result.error,cause);assert.equal(Object.hasOwn(operation,'failure'),true);assert.equal(operation.failure,cause);assert.equal(operation.cleanupPending,true);assert.equal(terminated,1);assert.equal(ext.taskExecutions.length,1);}finally{ext.$onDidEndTask(1);}
  assert.equal(operation.cleanupPending,false);
 }
});
test('Go task rejection: falsy started failure blocks retries until its own end',async()=>{
 for(const cause of [undefined,null,false,0,'']){const f=await requestFixture();try{
  let end,terminations=0;f.hooks.signalStart=true;f.hooks.execute=async(task,execution,listeners)=>{execution.terminate=()=>{terminations++;};end=()=>{for(const fn of listeners)fn({execution,exitCode:143});};throw cause;};
  const result=await f.workflow.test().then(()=>({resolved:true}),error=>({rejected:true,error}));assert.equal(result.rejected,true);assert.equal(result.error,cause);assert.equal(f.workflow.status().running,true);await assert.rejects(f.workflow.run(),/already running/);assert.equal(f.workflow.cancel(),true);assert.equal(terminations,1);end();assert.equal(f.workflow.status().running,false);delete f.hooks.execute;await f.workflow.test();assert.deepEqual(f.executions,['test','test']);
 }finally{await f.close();}}
});
test('Go task rejection: falsy cleanup failure cannot replace the first launch cause',async()=>{
 const task={definition:{runId:'owned',stage:'build'}},operation={cancelled:false},ends=new Set();let start,original;
 const api={tasks:{onDidStartTask:fn=>{start=fn;return{dispose(){}};},onDidEndTaskProcess:fn=>{ends.add(fn);return{dispose:()=>ends.delete(fn)};},onDidEndTask:()=>({dispose(){}}),executeTask:async()=>{original={task,terminate(){throw null;}};start({execution:original});throw false;}}};
 const result=await executeGoTask(api,task,operation).then(()=>({resolved:true}),error=>({rejected:true,error}));assert.equal(result.rejected,true);assert.equal(result.error,false);assert.equal(operation.failure,false);assert.equal(Object.hasOwn(operation,'cleanupFailure'),true);assert.equal(operation.cleanupFailure,null);assert.equal(operation.cleanupPending,true);for(const fn of ends)fn({execution:original,exitCode:143});assert.equal(operation.cleanupPending,false);
});
test('a current Go cancellation cannot terminate a task whose original request identity changed',async()=>{
 for(const changed of ['request','terminate']){
  const task={definition:{runId:'original',stage:'build',type:'ynx-go',target:'.'},source:'YNX Go',scope:2},operation={cancelled:false},ends=new Set();let execution,terminations=0;
  const api={tasks:{onDidEndTaskProcess:fn=>{ends.add(fn);return{dispose:()=>ends.delete(fn)};},onDidEndTask:()=>({dispose(){}}),executeTask:async()=>execution={task,terminate(){terminations++;return Promise.resolve();}}}};
  const pending=executeGoTask(api,task,operation);await new Promise(resolve=>setImmediate(resolve));assert.ok(operation.execution);const terminate=execution.terminate;
  if(changed==='request')task.definition.runId='replacement';else execution.terminate=()=>{terminations++;return Promise.resolve();};operation.execution.terminate();assert.equal(terminations,0);
  await assert.rejects(pending,/identity/i);assert.equal(operation.cleanupPending,true);
  task.definition.runId='original';execution.terminate=terminate;for(const fn of ends)fn({execution,exitCode:143});assert.equal(operation.cleanupPending,false);
 }
});
for(const dirty of [true,false])test(`Go source set: newly opened source with dirty mirror ${dirty} blocks dispatch then retries`,async()=>{
 const f=await requestFixture();try{
  const file=join(f.document.uri.fsPath,'..','helper.go');await writeFile(file,'package main\nfunc value() int { return 1 }\n');let saves=0;
  const sibling={uri:{scheme:'file',fsPath:file},isDirty:dirty,isClosed:false,version:1,save:async()=>{saves++;sibling.isDirty=false;return true;}};
  f.document.save=async()=>{f.api.workspace.textDocuments.push(sibling);return true;};await assert.rejects(f.workflow.test(),/Save the Go sources/);assert.deepEqual(f.executions,[]);assert.equal(saves,0);assert.equal(f.workflow.status().running,false);
  f.document.save=async()=>true;await f.workflow.test();assert.deepEqual(f.executions,['test']);assert.equal(saves,1);
 }finally{await f.close();}
});
test('Go source set: a newly opened source during build blocks program dispatch',async()=>{
 const f=await requestFixture();try{
  const file=join(f.document.uri.fsPath,'..','helper.go');await writeFile(file,'package main\n');
  f.hooks.execute=async(task,execution,listeners)=>{const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);f.api.workspace.textDocuments.push({uri:{scheme:'file',fsPath:file},isDirty:false,isClosed:false,version:1,save:async()=>true});setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};
  await assert.rejects(f.workflow.run(),/Save the Go sources/);assert.deepEqual(f.executions,['build']);assert.equal(f.workflow.status().running,false);
 }finally{await f.close();}
});
test('Go source set: outside-project and non-Go models do not block or get saved',async()=>{
 const f=await requestFixture();try{
  let unrelatedSaves=0;f.document.save=async()=>{for(const file of [join(f.document.uri.fsPath,'..','..','external.go'),join(f.document.uri.fsPath,'..','notes.txt')])f.api.workspace.textDocuments.push({uri:{scheme:'file',fsPath:file},isDirty:true,isClosed:false,version:1,save:async()=>{unrelatedSaves++;return false;}});return true;};
  await f.workflow.run();assert.deepEqual(f.executions,['build','run']);assert.equal(unrelatedSaves,0);
 }finally{await f.close();}
});
async function recoveredTaskFixture(options={}) {
 const f=await requestFixture(),require=createRequire(import.meta.url),{TasksExtImpl}=require('../../../runtime/theia/node_modules/@theia/plugin-ext/lib/plugin/tasks/tasks');
 let terminations=0;const ext=new TasksExtImpl({getProxy:()=>({$terminateTask(){terminations++;if(options.failure)throw options.failure;}})},{}),root=join(f.document.uri.fsPath,'..'),id='11111111-2222-4333-8444-555555555555';
 // This fixture models the current receipt-bearing host. The legacy option
 // retains upstream Theia's void termination result for mixed-version checks.
 if(!options.legacy){const get=ext.getTaskExecution.bind(ext),wrapped=new WeakSet();ext.getTaskExecution=dto=>{const value=get(dto);if(!wrapped.has(value)){const terminate=value.terminate;value.terminate=()=>{terminate();return Promise.resolve();};wrapped.add(value);}return value;};}
 const dto={type:'ynx-go',source:'YNX Go',stage:'run',target:'.',runId:id,scope:'file://'+root,label:'Run Go package',executionType:'process',command:join(root,'.ynx-go/build/program-'+id),args:[],options:{cwd:root},...options.task};
 Object.defineProperty(f.api.tasks,'taskExecutions',{get:()=>ext.taskExecutions});
 const restore=()=>ext.$initLoadedTasks([{id:99,task:dto}]);if(!options.delayed)await restore();
 return Object.assign(f,{ext,restore,end:()=>ext.$onDidEndTask(99),terminations:()=>terminations});
}
test('Go recovery: visible owned task blocks duplicate work until its real end and cancels once',async()=>{
 const f=await recoveredTaskFixture();try{
  assert.equal(f.workflow.status().running,true);await assert.rejects(f.workflow.test(),/already running/);await assert.rejects(f.workflow.configure(),/already running/);assert.deepEqual(f.executions,[]);
  assert.equal(await f.workflow.cancel(),true);assert.equal(await f.workflow.cancel(),true);assert.equal(f.terminations(),1);await assert.rejects(f.workflow.run(),/already running/);assert.equal(f.workflow.status().running,true);
  f.end();assert.equal(f.workflow.status().running,false);await f.workflow.test();assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
test('Go recovered cancellation never terminates a task whose request changes before dispatch',async()=>{
 const f=await recoveredTaskFixture();try{
  const execution=f.ext.taskExecutions[0],definition=execution.task.definition,original=definition.runId;let current=original,queued=false;
  Object.defineProperty(definition,'runId',{configurable:true,get(){if(!queued){queued=true;queueMicrotask(()=>{current='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';});}return current;}});
  await assert.rejects(f.workflow.cancel(),/identity|terminal/i);assert.equal(f.terminations(),0);
  Object.defineProperty(definition,'runId',{configurable:true,writable:true,value:original});assert.equal(await f.workflow.cancel(),true);assert.equal(f.terminations(),1);f.end();
 }finally{await f.close();}
});
test('a prior Go cancellation receipt cannot confirm a reused task handle for a different request',async()=>{
 const f=await recoveredTaskFixture();try{
  const execution=f.ext.taskExecutions[0],definition=execution.task.definition,process=execution.task.execution,old=definition.runId,oldLine=process.commandLine,next='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  assert.equal(await f.workflow.cancel(),true);assert.equal(f.terminations(),1);definition.runId=next;process.commandLine=join(f.environment.YNX_LOCAL_WORKSPACE,'.ynx-go/build/program-'+next);
  await assert.rejects(f.workflow.cancel(),/identity/i);assert.equal(f.terminations(),1);definition.runId=old;process.commandLine=oldLine;f.end();
 }finally{await f.close();}
});
test('Go recovery: a legacy void cancellation is not reported as acknowledged',async()=>{
 const f=await recoveredTaskFixture({legacy:true});try{
  await assert.rejects(f.workflow.cancel(),/acknowledgement is unavailable/);await assert.rejects(f.workflow.cancel(),/acknowledgement is unavailable/);
  assert.equal(f.terminations(),1);assert.equal(f.workflow.status().running,true);await assert.rejects(f.workflow.run(),/already running/);
  f.end();assert.equal(f.workflow.status().running,false);
 }finally{await f.close();}
});
test('Go recovery: foreign project task is neither stopped nor treated as current work',async()=>{
 const f=await recoveredTaskFixture(),other=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-other-project-')));try{f.ext.taskExecutions[0].task.scope={uri:{scheme:'file',fsPath:other}};assert.equal(await f.workflow.cancel(),false);await f.workflow.test();assert.equal(f.terminations(),0);assert.deepEqual(f.executions,['test']);}finally{f.end();await f.close();await rm(other,{recursive:true,force:true});}
});
test('Go recovery does not ignore the current project through a symbolic-link alias',async()=>{
 const f=await recoveredTaskFixture();try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,alias=join(root,'project-alias');await (await import('node:fs/promises')).symlink(root,alias);const execution=f.ext.taskExecutions[0];execution.task.scope={uri:{scheme:'file',fsPath:alias}};
  assert.equal(f.workflow.status().running,true);await assert.rejects(f.workflow.test(),/terminal|already running/i);await assert.rejects(f.workflow.cancel(),/terminal|identity/i);assert.equal(f.terminations(),0);assert.deepEqual(f.executions,[]);f.end();
 }finally{await f.close();}
});
test('Go recovery blocks external aliases and overlapping project scopes without stopping them',async()=>{
 const f=await recoveredTaskFixture(),outside=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-alias-')));try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,alias=join(outside,'alias');await (await import('node:fs/promises')).symlink(root,alias);const execution=f.ext.taskExecutions[0];
  for(const scope of [alias,join(root,'..')]){execution.task.scope={uri:{scheme:'file',fsPath:scope}};await assert.rejects(f.workflow.test(),/terminal|already running/i);await assert.rejects(f.workflow.cancel(),/terminal|identity/i);assert.equal(f.terminations(),0);assert.deepEqual(f.executions,[]);}
  f.end();
 }finally{await f.close();await rm(outside,{recursive:true,force:true});}
});
test('Go recovery retains an unavailable foreign project scope as unknown',async()=>{
 const f=await recoveredTaskFixture();try{f.ext.taskExecutions[0].task.scope={uri:{scheme:'file',fsPath:join(f.environment.YNX_LOCAL_WORKSPACE,'missing')}};assert.equal(f.workflow.status().running,true);await assert.rejects(f.workflow.test(),/task.*terminal/i);await assert.rejects(f.workflow.cancel(),/task.*terminal/i);assert.equal(f.terminations(),0);assert.deepEqual(f.executions,[]);f.end();}finally{await f.close();}
});
test('Go recovery rejects a task scope changed while its original path lookup is pending',async()=>{
 const f=await recoveredTaskFixture(),other=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-lookup-')));let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve);
 try{
  const execution=f.ext.taskExecutions[0];execution.task.scope={uri:{scheme:'file',fsPath:other}};f.hooks.realpath=async value=>{if(value===other){entered();await gate;}return realpath(value);};
  const pending=f.workflow.test();await waiting;execution.task.scope={uri:{scheme:'file',fsPath:f.environment.YNX_LOCAL_WORKSPACE}};release();await assert.rejects(pending,/project changed/i);assert.equal(f.terminations(),0);assert.deepEqual(f.executions,[]);f.end();
 }finally{release();await f.close();await rm(other,{recursive:true,force:true});}
});
test('cancelling a Go run during foreign scope lookup cannot revive it from a late path result',async()=>{
 const f=await recoveredTaskFixture(),other=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-lookup-cancel-')));let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve);
 try{
  f.ext.taskExecutions[0].task.scope={uri:{scheme:'file',fsPath:other}};f.hooks.realpath=async value=>{if(value===other){entered();await gate;}return realpath(value);};
  const pending=f.workflow.test();await waiting;assert.equal(f.workflow.cancel(),true);assert.equal((await pending).cancelled,true);release();await new Promise(resolve=>setImmediate(resolve));assert.equal(f.terminations(),0);assert.deepEqual(f.executions,[]);f.end();
 }finally{release();await f.close();await rm(other,{recursive:true,force:true});}
});
test('Go recovery bounds stuck scope queries and permits a fresh check after one settles',async()=>{
 const f=await recoveredTaskFixture(),other=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-stalled-scope-'))),releases=[];try{
  f.ext.taskExecutions[0].task.scope={uri:{scheme:'file',fsPath:other}};f.hooks.scopeTimeoutMs=20;
  f.hooks.realpath=value=>value===other?new Promise(resolve=>releases.push(resolve)):realpath(value);
  for(let i=0;i<2;i++)await assert.rejects(f.workflow.test(),/task.*terminal/i);
  f.workflow.dispose();f.open();await assert.rejects(f.workflow.test(),/task.*terminal/i);
  assert.equal(releases.length,2);assert.deepEqual(f.executions,[]);assert.equal(f.terminations(),0);
  releases[0](other);await new Promise(resolve=>setImmediate(resolve));f.hooks.realpath=value=>realpath(value);
  await f.workflow.test();assert.deepEqual(f.executions,['test']);f.end();
 }finally{for(const release of releases)release(other);await f.close();await rm(other,{recursive:true,force:true});}
});
test('a foreign scope retargeted to this project during build blocks program launch',async()=>{
 const f=await recoveredTaskFixture(),outside=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-scope-switch-')));try{
  const root=f.environment.YNX_LOCAL_WORKSPACE,alias=join(outside,'alias'),other=join(outside,'other');await mkdir(other);await (await import('node:fs/promises')).symlink(other,alias);
  f.ext.taskExecutions[0].task.scope={uri:{scheme:'file',fsPath:alias}};let changed=false;f.hooks.afterOutputStat=async()=>{if(changed)return;changed=true;await rm(alias);await (await import('node:fs/promises')).symlink(root,alias);};
  await assert.rejects(f.workflow.run(),/task.*terminal/i);assert.equal(changed,true);assert.deepEqual(f.executions,['build']);assert.equal(f.terminations(),0);f.end();
 }finally{await f.close();await rm(outside,{recursive:true,force:true});}
});
test('Go recovery: ambiguous identity blocks new work without stopping an unproven task',async()=>{
 for(const task of [{scope:2},{source:'Other extension'},{command:'/unproven/program'},{runId:'not-an-owned-id'}]){const f=await recoveredTaskFixture({task});try{await assert.rejects(f.workflow.test(),/Check its task terminal/);await assert.rejects(f.workflow.cancel(),/Check its task terminal/);assert.equal(f.terminations(),0);assert.deepEqual(f.executions,[]);}finally{f.end();await f.close();}}
});
test('Go recovery: task restored during pending save is caught before dispatch',async()=>{
 const f=await recoveredTaskFixture({delayed:true});try{f.document.save=async()=>{await f.restore();return true;};await assert.rejects(f.workflow.test(),/already running/);assert.deepEqual(f.executions,[]);assert.equal(f.terminations(),0);f.end();f.document.save=async()=>true;await f.workflow.test();assert.deepEqual(f.executions,['test']);}finally{await f.close();}
});
test('Go recovery: rejected stop preserves its original cause and holds the visible task',async()=>{
 const cause=Error('owned stop rejected'),f=await recoveredTaskFixture({failure:cause});try{await assert.rejects(Promise.resolve().then(()=>f.workflow.cancel()),error=>error===cause);await assert.rejects(Promise.resolve().then(()=>f.workflow.cancel()),error=>error===cause);assert.equal(f.terminations(),1);await assert.rejects(f.workflow.test(),/already running/);f.end();await f.workflow.test();}finally{await f.close();}
});

function restorationGate(f) {
 let resolve,entered;const calls=[],promise=new Promise(ok=>resolve=ok),started=new Promise(ok=>entered=ok);
 f.hooks.restoration=expected=>{calls.push(expected);entered();return promise;};
 return {resolve,calls,async wait(pending){await Promise.race([started,pending.then(()=>{throw Error('Go command completed without waiting for restoration');},error=>{throw error;})]);}};
}
test('Go restoration barrier bounds stalled queries across reopen and never dispatches on late replies',async()=>{
 const f=await requestFixture(),releases=[];let pending;try{
  f.hooks.scopeTimeoutMs=20;f.hooks.restoration=()=>new Promise(resolve=>releases.push(resolve));
  pending=f.workflow.test();const first=await Promise.race([pending.then(()=>({ok:true}),error=>({error})),new Promise(resolve=>setTimeout(()=>resolve({stalled:true}),150))]);
  assert.match(first.error?.message||'',/task.*terminal/i);assert.deepEqual(f.executions,[]);
  await assert.rejects(f.workflow.test(),/task.*terminal/i);
  f.workflow.dispose();f.open();await assert.rejects(f.workflow.test(),/task.*terminal/i);assert.equal(releases.length,2);
  releases[0](1);await new Promise(resolve=>setImmediate(resolve));delete f.hooks.restoration;
  await f.workflow.test();assert.deepEqual(f.executions,['test']);releases[1](1);await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(f.executions,['test']);
 }finally{for(const release of releases)release(1);f.workflow.dispose();await pending?.catch(()=>{});await f.close();}
});
for(const method of ['run','test','configure'])test('Go restoration barrier: '+method+' waits for an acknowledged empty snapshot before any work',async()=>{
 const f=await requestFixture(),gate=restorationGate(f);let pending;
 try{
  pending=f.workflow[method]();await gate.wait(pending);assert.equal(f.saved,undefined);assert.deepEqual(f.executions,[]);assert.equal(f.counts().picks,0);
  await assert.rejects(f.workflow.run(),/already running/);gate.resolve(17);await pending;
  assert.equal(gate.calls[0],undefined);assert.ok(gate.calls.slice(1).length>0);assert.ok(gate.calls.slice(1).every(expected=>expected===17));
  assert.deepEqual(f.executions,method==='run'?['build','run']:method==='test'?['test']:[]);
 }finally{gate.resolve(17);await pending?.catch(()=>{});await f.close();}
});
test('Go restoration barrier: late owned snapshot blocks a waiting test and first Cancel reaches its exact task',async()=>{
 const f=await recoveredTaskFixture({delayed:true}),gate=restorationGate(f);let pending;
 try{
  pending=f.workflow.test();await gate.wait(pending);await f.restore();gate.resolve(11);await assert.rejects(pending,/already running/);assert.deepEqual(f.executions,[]);assert.equal(f.saved,undefined);
  assert.equal(await f.workflow.cancel(),true);assert.equal(f.terminations(),1);assert.equal(f.workflow.status().running,true);
  f.end();await f.workflow.test();assert.deepEqual(f.executions,['test']);
 }finally{gate.resolve(11);await pending?.catch(()=>{});if(f.ext.taskExecutions.length)f.end();await f.close();}
});
for(const cause of [undefined,null,false,0,Error('restoration query rejected')])test('Go restoration barrier: preserves original failure '+String(cause),async()=>{
 const f=await requestFixture();try{
  f.hooks.restoration=()=>Promise.reject(cause);const result=await f.workflow.test().then(()=>({ok:true}),error=>({error}));
  assert.equal(Object.hasOwn(result,'error'),true);assert.equal(result.error,cause);assert.equal(f.saved,undefined);assert.deepEqual(f.executions,[]);assert.equal(f.workflow.status().running,false);
  delete f.hooks.restoration;await f.workflow.test();assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
test('Go restoration barrier: standalone Configure preserves the original query failure',async()=>{
 for(const cause of [undefined,false,Error('configure restoration failed')]){
  const f=await requestFixture();try{
   f.hooks.restoration=()=>Promise.reject(cause);
   const result=await f.workflow.configure().then(()=>({ok:true}),error=>({error}));
   assert.equal(Object.hasOwn(result,'error'),true);assert.equal(result.error,cause);assert.equal(f.saved,undefined);assert.deepEqual(f.executions,[]);
  }finally{await f.close();}
 }
});
test('Go restoration barrier: missing command and malformed acknowledgement never fall back to an empty task list',async()=>{
 for(const value of ['missing',undefined,null,false,0,-1,1.5,Number.MAX_SAFE_INTEGER+1,'1',{}]){
  const f=await requestFixture();try{
   if(value==='missing')delete f.api.commands;else f.hooks.restoration=()=>value;
   await assert.rejects(f.workflow.test());assert.equal(f.saved,undefined);assert.deepEqual(f.executions,[]);
  }finally{await f.close();}
 }
});
test('Go restoration barrier: generation replacement during save or build cannot dispatch the old request',async()=>{
 for(const stage of ['save','build']){
  const f=await requestFixture();let generation=21;try{
   f.hooks.restoration=()=>generation;
   if(stage==='save')f.document.save=async()=>{generation=22;return true;};
   else f.hooks.execute=async(task,execution,listeners)=>{generation=22;setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};
   await assert.rejects(f.workflow.run(),/changed/);assert.deepEqual(f.executions,stage==='build'?['build']:[]);assert.equal(f.workflow.status().running,false);
   delete f.hooks.execute;f.document.save=async()=>true;await f.workflow.test();assert.equal(f.executions.at(-1),'test');
  }finally{await f.close();}
 }
});
for(const action of ['cancel','editor','workspace','dispose'])test('Go restoration barrier: '+action+' retires waiting Run without consuming a late acknowledgement',async()=>{
 const f=await requestFixture(),gate=restorationGate(f);let pending;
 try{
  pending=f.workflow.run();await gate.wait(pending);
  if(action==='cancel')assert.equal(f.workflow.cancel(),true);else if(action==='editor'){f.switchEditor(undefined);f.switchEditor(f.document);}else if(action==='workspace')f.workspaceChanged();else f.workflow.dispose();
  assert.equal((await pending).cancelled,true);assert.equal(f.workflow.status().running,false);gate.resolve(31);await new Promise(ok=>setImmediate(ok));
  assert.equal(f.saved,undefined);assert.deepEqual(f.executions,[]);
  if(action==='dispose')f.open();delete f.hooks.restoration;await f.workflow.test();assert.deepEqual(f.executions,['test']);
 }finally{gate.resolve(31);await pending?.catch(()=>{});await f.close();}
});
test('Go restoration barrier: Configure cancels its pending acknowledgement and cannot save after late success',async()=>{
 const f=await requestFixture(),gate=restorationGate(f);let pending;
 try{
  pending=f.workflow.configure();await gate.wait(pending);assert.equal(f.workflow.cancel(),true);await pending;gate.resolve(7);await new Promise(ok=>setImmediate(ok));
  assert.equal(f.saved,undefined);assert.equal(f.counts().picks,0);assert.equal(f.workflow.status().configuring,false);
  delete f.hooks.restoration;await f.workflow.configure();assert.ok(f.saved);
 }finally{gate.resolve(7);await pending?.catch(()=>{});await f.close();}
});
test('Go restoration barrier: cancellation after reopen waits once, blocks new work and stops only restored task',async()=>{
 const f=await recoveredTaskFixture({delayed:true}),gate=restorationGate(f);let pending;
 try{
  pending=f.workflow.cancel();await gate.wait(Promise.resolve(pending));assert.equal(f.workflow.cancel(),pending);
  await assert.rejects(f.workflow.test(),/already running/);await assert.rejects(f.workflow.configure(),/already running/);
  await f.restore();gate.resolve(9);assert.equal(await pending,true);assert.equal(f.terminations(),1);assert.deepEqual(f.executions,[]);f.end();
 }finally{gate.resolve(9);await Promise.resolve(pending).catch(()=>{});if(f.ext.taskExecutions.length)f.end();await f.close();}
});
for(const action of ['dispose','workspace'])test('Go restoration barrier: '+action+' retires a pending restored-task cancellation without stopping a late handle',async()=>{
 const f=await recoveredTaskFixture({delayed:true}),gate=restorationGate(f);let pending;
 try{
  pending=f.workflow.cancel();await gate.wait(pending);const rejected=assert.rejects(pending,error=>error?.name==='AbortError');
  if(action==='dispose')f.workflow.dispose();else f.workspaceChanged();await rejected;assert.equal(f.workflow.status().running,false);
  await f.restore();gate.resolve(13);await new Promise(ok=>setImmediate(ok));assert.equal(f.terminations(),0);assert.deepEqual(f.executions,[]);f.end();
  if(action==='dispose')f.open();delete f.hooks.restoration;await f.workflow.test();assert.deepEqual(f.executions,['test']);
 }finally{gate.resolve(13);await pending?.catch(()=>{});if(f.ext.taskExecutions.length)f.end();await f.close();}
});
test('Go source race: a later source save cannot replace an earlier saved source',async()=>{
 const f=await requestFixture();try{const file=join(f.document.uri.fsPath,'..','other.go');await writeFile(file,'package main\n');const other={uri:{scheme:'file',fsPath:file},version:1,isDirty:false,isClosed:false,save:async()=>{const next=f.document.uri.fsPath+'.next';await writeFile(next,'package main\n// replaced\n');await rename(next,f.document.uri.fsPath);return true;}};f.api.workspace.textDocuments=[f.document,other];await assert.rejects(f.workflow.test(),/Save the Go sources/);assert.deepEqual(f.executions,[]);}finally{await f.close();}
});
test('Go source race: external source replacement during build blocks program launch',async()=>{
 const f=await requestFixture();try{f.hooks.execute=async(task,execution,listeners)=>{const next=f.document.uri.fsPath+'.next';await writeFile(next,'package main\n// replaced\n');await rename(next,f.document.uri.fsPath);setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};await assert.rejects(f.workflow.run(),/Save the Go sources/);assert.deepEqual(f.executions,['build']);}finally{await f.close();}
});
test('Go source save may atomically replace its own previous file',async()=>{
 const f=await requestFixture();try{f.document.save=async()=>{const next=f.document.uri.fsPath+'.next';await writeFile(next,'package main\nfunc main() {}\n');await rename(next,f.document.uri.fsPath);return true;};await f.workflow.test();assert.deepEqual(f.executions,['test']);}finally{await f.close();}
});
test('Go build keeps its original result when the user switches tabs during execution',async()=>{
 for(const code of [0,1]){
  const f=await requestFixture();try{
   f.hooks.execute=async(task,execution,listeners)=>{f.switchEditor(undefined);setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:code});});return execution;};
   assert.equal((await f.workflow.build()).exitCode,code);assert.deepEqual(f.executions,['build']);
  }finally{await f.close();}
 }
});
test('Go build still rejects changed sources after the user switches tabs',async()=>{
 const f=await requestFixture();try{
  f.hooks.execute=async(task,execution,listeners)=>{f.switchEditor(undefined);await writeFile(f.document.uri.fsPath,'package main\n// changed\n');setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};
  await assert.rejects(f.workflow.build(),error=>error.code==='YNX_GO_BUILD_UNVERIFIED' && error.exitCode===0 && /Save the Go sources/.test(error.cause?.message));assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('Go build keeps an unknown exit unknown after switching tabs',async()=>{
 const f=await requestFixture();try{
  f.hooks.execute=async(task,execution,listeners)=>{f.switchEditor(undefined);setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:undefined});});return execution;};
  const result=await f.workflow.build();assert.equal(result.unknown,true);assert.equal(Object.hasOwn(result,'exitCode'),false);assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('Go build command retains the observed exit when sources change during execution',async()=>{
 for(const code of [0,3]){
  const f=await requestFixture();try{
   const errors=[];f.hooks.execute=async(task,execution,listeners)=>{await writeFile(f.document.uri.fsPath,'package main\n// changed while building\n');setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:code});});return execution;};
   const commands=await commandFixture(f.workflow,{showErrorMessage:message=>errors.push(message)}),result=await commands.get('ynx.go.build')();
   assert.equal(result.inputUnverified,true);assert.equal(result.observedExitCode,code);assert.equal(Object.hasOwn(result,'exitCode'),false);assert.match(errors[0],/could not be verified/);assert.deepEqual(f.executions,['build']);
  }finally{await f.close();}
 }
});
test('Go build keeps a real child exit and output when the child changes a source',async()=>{
 const f=await requestFixture();try{
  const errors=[],output=[];f.hooks.execute=async(task,execution,listeners)=>{
   const child=spawn(process.execPath,['-e',"require('node:fs').writeFileSync(process.argv[1], 'package main\\n// changed by child\\n'); process.stdout.write('build output retained\\n'); process.exitCode=7;",f.document.uri.fsPath],{stdio:['ignore','pipe','pipe']});
   child.stdout.on('data',data=>output.push(data.toString()));child.once('close',code=>{for(const fn of listeners)fn({execution,exitCode:code});});child.once('error',()=>{for(const fn of listeners)fn({execution,exitCode:undefined});});return execution;
  };
  const commands=await commandFixture(f.workflow,{showErrorMessage:message=>errors.push(message)}),result=await commands.get('ynx.go.build')();
  assert.equal(result.inputUnverified,true);assert.equal(result.observedExitCode,7);assert.equal(output.join(''),'build output retained\n');assert.match(errors[0],/could not be verified/);assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('Go Run does not launch its program after the user switches tabs during build',async()=>{
 const f=await requestFixture();try{
  f.hooks.execute=async(task,execution,listeners)=>{f.switchEditor(undefined);setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};
  await assert.rejects(f.workflow.run(),/Go project changed/);assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('Go Test reports changed source after its original process ends',async()=>{
 const f=await requestFixture();try{f.hooks.execute=async(task,execution,listeners)=>{const next=f.document.uri.fsPath+'.next';await writeFile(next,'package main\n// changed during test\n');await rename(next,f.document.uri.fsPath);setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};await assert.rejects(f.workflow.test(),error=>error.exitCode===0 && /Save the Go sources/.test(error.cause?.message));assert.deepEqual(f.executions,['test']);assert.equal(f.workflow.status().running,false);}finally{await f.close();}
});
test('Go Test reports changed module descriptor after its original process ends',async()=>{
 const f=await moduleSaveFixture('go.sum');try{f.hooks.execute=async(task,execution,listeners)=>{await writeFile(f.descriptor.uri.fsPath,'changed during test');setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:1});});return execution;};await assert.rejects(f.workflow.test(),error=>error.exitCode===1 && /Save the Go sources/.test(error.cause?.message));assert.deepEqual(f.executions,['test']);assert.equal(f.workflow.status().running,false);}finally{await f.close();}
});
test('Go Test command retains an unverified test exit without reporting a normal success',async()=>{
 for(const observedExitCode of [0,1]){
  const errors=[],failure=Object.assign(Error('Go test finished, but the project or sources could not be verified. Check the task terminal and run the test again.'),{code:'YNX_GO_TEST_UNVERIFIED',exitCode:observedExitCode});
  const commands=await commandFixture({test:async()=>{throw failure;}},{showErrorMessage:message=>errors.push(message)});
  const result=await commands.get('ynx.go.test')();assert.equal(result.inputUnverified,true);assert.equal(result.observedExitCode,observedExitCode);assert.equal(Object.hasOwn(result,'exitCode'),false);assert.match(errors[0],/could not be verified/);
 }
});
test('Go Test command carries the original task exit when a source changes during execution',async()=>{
 const f=await requestFixture();try{const errors=[];f.hooks.execute=async(task,execution,listeners)=>{await writeFile(f.document.uri.fsPath,'package main\n// changed during test\n');setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:3});});return execution;};
  const commands=await commandFixture(f.workflow,{showErrorMessage:message=>errors.push(message)});const result=await commands.get('ynx.go.test')();assert.equal(result.inputUnverified,true);assert.equal(result.observedExitCode,3);assert.equal(Object.hasOwn(result,'exitCode'),false);assert.deepEqual(f.executions,['test']);assert.match(errors[0],/could not be verified/);
 }finally{await f.close();}
});
test('Go Test command preserves observed exit when project trust changes during execution',async()=>{
 const f=await requestFixture();try{const errors=[];f.hooks.execute=async(task,execution,listeners)=>{f.api.workspace.isTrusted=false;setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:4});});return execution;};
  const commands=await commandFixture(f.workflow,{showErrorMessage:message=>errors.push(message)});const result=await commands.get('ynx.go.test')();assert.equal(result.inputUnverified,true);assert.equal(result.observedExitCode,4);assert.equal(Object.hasOwn(result,'exitCode'),false);assert.deepEqual(f.executions,['test']);assert.match(errors[0],/could not be verified/);
 }finally{await f.close();}
});

test('Go Test command retains actual child exit and output when that process changes its source',async()=>{
 const f=await requestFixture();try{const errors=[],output=[];f.hooks.execute=async(task,execution,listeners)=>{
  const child=spawn(process.execPath,['-e',"require('node:fs').writeFileSync(process.argv[1], 'package main\\n// changed by child\\n'); process.stdout.write('test output retained\\n'); process.exitCode=7;",f.document.uri.fsPath],{stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',data=>output.push(data.toString()));child.on('close',code=>{for(const fn of listeners)fn({execution,exitCode:code});});child.on('error',()=>{for(const fn of listeners)fn({execution,exitCode:undefined});});return execution;
 };const commands=await commandFixture(f.workflow,{showErrorMessage:message=>errors.push(message)});const result=await commands.get('ynx.go.test')();
 assert.equal(result.inputUnverified,true);assert.equal(result.observedExitCode,7);assert.equal(Object.hasOwn(result,'exitCode'),false);assert.equal(output.join(''),'test output retained\n');assert.match(errors[0],/could not be verified/);assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
test('Go Test command returns the successful exit of a real child with unchanged input',async()=>{
 const f=await requestFixture();try{const output=[],errors=[];f.hooks.execute=async(task,execution,listeners)=>{
  const child=spawn(process.execPath,['-e',"process.stdout.write('completed\\n');"],{stdio:['ignore','pipe','pipe']});child.stdout.on('data',data=>output.push(data.toString()));child.on('close',code=>{for(const fn of listeners)fn({execution,exitCode:code});});child.on('error',()=>{for(const fn of listeners)fn({execution,exitCode:undefined});});return execution;
 };const commands=await commandFixture(f.workflow,{showErrorMessage:message=>errors.push(message)});const result=await commands.get('ynx.go.test')();assert.equal(result.exitCode,0);assert.equal(result.inputUnverified,undefined);assert.equal(output.join(''),'completed\n');assert.deepEqual(errors,[]);assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});
test('Go Test remains valid when the user only changes editor tabs while it runs',async()=>{
 const f=await requestFixture();try{f.hooks.execute=async(task,execution,listeners)=>{f.switchEditor({uri:{scheme:'file',fsPath:join(f.document.uri.fsPath,'..','README.md')}});setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};
  const result=await f.workflow.test();assert.equal(result.exitCode,0);assert.equal(result.inputUnverified,undefined);assert.deepEqual(f.executions,['test']);assert.equal(f.workflow.status().running,false);
 }finally{await f.close();}
});
test('Go Test still detects source changes after the user switches editor tabs',async()=>{
 const f=await requestFixture();try{f.hooks.execute=async(task,execution,listeners)=>{f.switchEditor({uri:{scheme:'file',fsPath:join(f.document.uri.fsPath,'..','README.md')}});await writeFile(f.document.uri.fsPath,'package main\n// changed\n');setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;};
  await assert.rejects(f.workflow.test(),error=>error.code==='YNX_GO_TEST_UNVERIFIED'&&error.exitCode===0&&/Save the Go sources/.test(error.cause?.message));assert.deepEqual(f.executions,['test']);
 }finally{await f.close();}
});

for(const stage of ['test','build','run','run-failure','run-root'])test(`${stage==='test'?'Go test':'real Go '+stage} preserves literal task variables in its project target`,{skip:stage!=='test'&&!process.env.YNX_TEST_REAL_GO_ROOT,timeout:120000},async()=>{
 const real=stage!=='test';
 const toolchain=real?await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(await realpath(process.env.YNX_TEST_REAL_GO_ROOT)):undefined,f=await requestFixture(toolchain,real,undefined,stage==='run-root'?'project-${workspaceFolder}':undefined);let output='';
 try{
  const project=f.environment.YNX_LOCAL_WORKSPACE,target=stage==='run-root'?'.':'pkg-${workspaceFolder}',directory=join(project,target),file=join(directory,'hello.go');if(target!=='.')await mkdir(directory);await writeFile(file,stage==='run-failure'?'package main\nfunc main() { missingFunction() }\n':'package main\nfunc main() { println("ynx-original-program") }\n');f.document.uri.fsPath=file;
  await f.workflow.configure();f.saved={...f.saved,target};
  const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');const types=runtime('@theia/plugin-ext/lib/plugin/types-impl'),converter=runtime('@theia/plugin-ext/lib/plugin/type-converters');
  const code=await readFile(runtime.resolve('@theia/task/lib/browser/process/process-task-resolver'),'utf8'),start=code.indexOf('class ProcessTaskResolver');
  const Resolver=vm.runInNewContext('('+code.slice(start,code.indexOf('\n};',start)+2)+')',{uri_1:{default:runtime('@theia/core/lib/common/uri').default}}),resolver=new Resolver();
  const {VariableResolverService}=runtime('@theia/variable-resolver/lib/browser/variable-resolver-service'),variables=new VariableResolverService();variables.variableRegistry={getVariable:name=>name==='workspaceFolder'?{resolve:()=>project}:undefined};resolver.variableResolverService=variables;
  const {GeneratedCppTaskGuard}=createRequire(import.meta.url)('../../../runtime/ynx-workbench/lib/generated-cpp-task-guard'),guard=new GeneratedCppTaskGuard(resolver,{getRawTaskConfigurations:()=>[]},{},{},'en');
  f.hooks.execute=async(task,execution,listeners)=>{
   const original=new types.Task(task.definition,{uri:types.URI.file(project)},task.name,task.source,new types.ProcessExecution(task.execution.command,task.execution.args,task.execution.options));
   const {scope,source,...dto}=converter.fromTask(original),resolved=await guard.resolveTask({...dto,_scope:scope,_source:source});
   assert.equal(resolved.options.cwd,directory);assert.deepEqual(resolved.options.env,task.execution.options.env);
   if(real){const child=spawn(resolved.command,resolved.args,{cwd:resolved.options.cwd,env:{...process.env,...resolved.options.env,GOMAXPROCS:'1'},stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>output+=part);child.once('error',error=>{output+=String(error);for(const listener of listeners)listener({execution,exitCode:1});});child.once('close',code=>{for(const listener of listeners)listener({execution,exitCode:code??1});});}
   else setImmediate(()=>{for(const listener of listeners)listener({execution,exitCode:0});});return execution;
  };
  if(stage==='run-failure'){await assert.rejects(f.workflow.run(),/Go build failed/);assert.match(output,/undefined: missingFunction/);assert.deepEqual(f.executions,['build']);return;}
  const action=stage==='run-root'?'run':stage,result=await f.workflow[action]();assert.equal(result.exitCode,0,output);assert.deepEqual(f.executions,action==='run'?['build','run']:[action]);
  if(action==='run'){assert.match(output,/ynx-original-program/);const [build,run]=f.submitted;assert.equal(run.definition.runId,build.definition.runId);assert.equal(run.execution.command,build.execution.args[build.execution.args.indexOf('-o')+1]);if(stage==='run-root')assert.match(build.execution.options.env.GOCACHE,/\$\{workspaceFolder\}/);}
 }finally{await f.close();}
});

test('first Go test saves an open module manifest and uses the admitted real compiler',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);let output='';
 try{
  await writeFile(f.document.uri.fsPath,'package main\nfunc Value() int { return 42 }\nfunc main() {}\n');
  await writeFile(join(f.environment.YNX_LOCAL_WORKSPACE,'value_test.go'),'package main\nimport "testing"\nfunc TestValue(t *testing.T) { if Value() != 42 { t.Fatal("wrong value") } }\n');
  const file=join(f.environment.YNX_LOCAL_WORKSPACE,'go.mod');let saves=0;const descriptor={uri:{scheme:'file',fsPath:file},isDirty:true,isClosed:false,version:1,save:async()=>{saves++;await writeFile(file,'module example.test/ynxfixture\n\ngo 1.25\n');descriptor.isDirty=false;return true;}};f.api.workspace.textDocuments=[f.document,descriptor];
  f.hooks.execute=async(task,execution,listeners)=>{const child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>output+=part);child.once('error',error=>{output+=String(error);for(const listener of listeners)listener({execution,exitCode:1});});child.once('close',code=>{for(const listener of listeners)listener({execution,exitCode:code??1});});return execution;};
  const result=await f.workflow.test();assert.equal(result.exitCode,0,output);assert.match(output,/PASS/);assert.equal(saves,1);assert.equal(f.saved.mode,'module');assert.equal(f.submitted[0].execution.options.env.GO111MODULE,'on');assert.deepEqual(Array.from(f.submitted[0].execution.args),['test','-mod=readonly','-count=1','-v','.']);
 }finally{await f.close();}
});

test('first Go run saves an open module manifest and runs the real compiled program',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);let output='';
 try{
  await writeFile(f.document.uri.fsPath,'package main\nimport "fmt"\nfunc main() { fmt.Print("original-module-run") }\n');
  const file=join(f.environment.YNX_LOCAL_WORKSPACE,'go.mod');let saves=0;const descriptor={uri:{scheme:'file',fsPath:file},isDirty:true,isClosed:false,version:1,save:async()=>{saves++;await writeFile(file,'module example.test/ynxfixture\n\ngo 1.25\n');descriptor.isDirty=false;return true;}};f.api.workspace.textDocuments=[f.document,descriptor];
  f.hooks.execute=async(task,execution,listeners)=>{const child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>output+=part);child.once('error',error=>{output+=String(error);for(const listener of listeners)listener({execution,exitCode:1});});child.once('close',code=>{for(const listener of listeners)listener({execution,exitCode:code??1});});return execution;};
  const result=await f.workflow.run();assert.equal(result.exitCode,0,output);assert.match(output,/original-module-run/);assert.equal(saves,1);assert.equal(f.saved.mode,'module');assert.deepEqual(f.executions,['build','run']);assert.equal(f.submitted[0].execution.options.env.GO111MODULE,'on');assert.deepEqual(Array.from(f.submitted[0].execution.args.slice(0,2)),['build','-mod=readonly']);
 }finally{await f.close();}
});
for(const action of ['cancel'])test(`real Go program stops its original process on ${action}`,{skip:!process.env.YNX_TEST_REAL_GO_ROOT || process.platform==='win32',timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);
 let program,programClosed,signalCount=0,readyResolve,releaseAck,output='';const ready=new Promise(resolve=>{readyResolve=resolve;}),ack=new Promise(resolve=>{releaseAck=resolve;});
 try{
  await writeFile(f.document.uri.fsPath,'package main\nimport ("fmt"; "time")\nfunc main(){ fmt.Println("original-ready"); time.Sleep(time.Hour) }\n');
  f.hooks.execute=async(task,execution,listeners)=>{
   const child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe']});
   if(task.definition.stage==='run')program=child;
   const closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>{for(const fn of listeners)fn({execution,exitCode:code??143});resolve({code,signal});});});
   if(task.definition.stage==='run')programClosed=closed;
   child.stdout.on('data',part=>{output+=part;if(output.includes('original-ready'))readyResolve();});
   execution.terminate=()=>{signalCount++;if(!child.kill('SIGTERM'))throw Error('Original task did not accept termination.');return closed.then(()=>ack);};
   return execution;
  };
  const notices=[],commands=await commandFixture(f.workflow,{showErrorMessage:message=>notices.push(message),showWarningMessage:message=>notices.push(message)});
  const pending=commands.get('ynx.go.run')();let settled=false;void pending.then(()=>{settled=true;});await ready;assert.ok(program && program.exitCode===null);
  if(action==='cancel')assert.equal(f.workflow.cancel(),true);
  else{f.api.workspace.workspaceFolders=[];f.workspaceChanged();}
  await programClosed;await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);releaseAck();
  const result=await pending.then(value=>({value}),error=>({error}));
  assert.equal(result.value?.cancelled,true);
  assert.equal(signalCount,1);assert.equal(program.signalCode,'SIGTERM');assert.deepEqual(f.executions,['build','run']);assert.deepEqual(notices,[]);assert.equal(f.workflow.status().running,false);
 }finally{releaseAck();if(program && program.exitCode===null && program.signalCode===null){program.kill('SIGTERM');await new Promise(resolve=>program.once('close',resolve));}await f.close();}
});
test('a dispatched Go program remains attached to its original project after a workspace change',{timeout:4000},async()=>{
 const f=await requestFixture();let finish,started,terminations=0;const ready=new Promise(resolve=>{started=resolve;});
 try{
  f.hooks.execute=async(task,execution,listeners)=>{
   if(task.definition.stage==='build'){const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;}
   execution.terminate=()=>{terminations++;return Promise.resolve();};finish=code=>{for(const fn of listeners)fn({execution,exitCode:code});};started();return execution;
  };
  const notices=[],commands=await commandFixture(f.workflow,{showErrorMessage:message=>notices.push(message),showWarningMessage:message=>notices.push(message)});
  const pending=commands.get('ynx.go.run')();await ready;f.api.workspace.workspaceFolders=[];f.workspaceChanged();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(terminations,0);assert.equal(f.workflow.cancel(),false);finish(0);const result=await pending;
  assert.equal(result.detached,true);assert.equal(result.observedExitCode,0);assert.equal(result.originalProject,f.environment.YNX_LOCAL_WORKSPACE);assert.deepEqual(f.executions,['build','run']);assert.equal(notices.length,1);assert.match(notices[0],/previous project.*not verified/i);
 }finally{finish?.(1);await f.close();}
});
test('returning to the original Go project permits one verified cancellation of its running program',{timeout:4000},async()=>{
 const f=await requestFixture(),folder=f.api.workspace.workspaceFolders[0];let started,terminations=0;const ready=new Promise(resolve=>{started=resolve;});
 try{
  f.hooks.execute=async(task,execution,listeners)=>{
   if(task.definition.stage==='build'){const output=task.execution.args[task.execution.args.indexOf('-o')+1];await writeFile(output,Buffer.from('cffaedfe','hex'));await chmod(output,0o700);setImmediate(()=>{for(const fn of listeners)fn({execution,exitCode:0});});return execution;}
   execution.terminate=()=>{terminations++;for(const fn of listeners)fn({execution,exitCode:143});return Promise.resolve();};started();return execution;
  };
  const pending=f.workflow.run();await ready;f.api.workspace.workspaceFolders=[];f.workspaceChanged();assert.equal(f.workflow.cancel(),false);assert.equal(terminations,0);
  f.api.workspace.workspaceFolders=[{uri:{...folder.uri}}];f.workspaceChanged();const first=f.workflow.cancel(),second=f.workflow.cancel();assert.equal(first,second);assert.equal(await first,true);
  assert.equal((await pending).cancelled,true);assert.equal(terminations,1);assert.deepEqual(f.executions,['build','run']);
 }finally{await f.close();}
});
test('a second project switch during original task cancellation prevents the stop',{timeout:4000},async()=>{
 const f=await requestFixture(),folder=f.api.workspace.workspaceFolders[0];let started,finish,release,entered,terminations=0;
 const ready=new Promise(resolve=>{started=resolve;}),checking=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
 try{
  f.hooks.execute=(_task,execution,listeners)=>{execution.terminate=()=>{terminations++;return Promise.resolve();};finish=()=>{for(const fn of listeners)fn({execution,exitCode:0});};started();return execution;};
  const pending=f.workflow.build();await ready;f.api.workspace.workspaceFolders=[];f.workspaceChanged();f.api.workspace.workspaceFolders=[folder];f.workspaceChanged();
  let delayed=false;f.hooks.realpath=async value=>{if(!delayed && value===f.environment.YNX_LOCAL_WORKSPACE){delayed=true;entered();await gate;}return realpath(value);};
  const stop=f.workflow.cancel();await checking;f.api.workspace.workspaceFolders=[];f.workspaceChanged();f.api.workspace.workspaceFolders=[folder];f.workspaceChanged();release();
  assert.equal(await stop,false);assert.equal(terminations,0);finish();assert.equal((await pending).detached,true);assert.deepEqual(f.executions,['build']);
 }finally{release();finish?.();await f.close();}
});
test('a replacement directory at the old project path cannot authorize stopping the original task',{timeout:4000},async()=>{
 const f=await requestFixture(),folder=f.api.workspace.workspaceFolders[0],root=f.environment.YNX_LOCAL_WORKSPACE,moved=root+'-original';let started,finish,terminations=0,movedOwned=false;
 const ready=new Promise(resolve=>{started=resolve;});
 try{
  f.hooks.execute=(_task,execution,listeners)=>{execution.terminate=()=>{terminations++;return Promise.resolve();};finish=()=>{for(const fn of listeners)fn({execution,exitCode:0});};started();return execution;};
  const pending=f.workflow.build();await ready;f.api.workspace.workspaceFolders=[];f.workspaceChanged();await rename(root,moved);movedOwned=true;await mkdir(root);
  f.api.workspace.workspaceFolders=[{uri:{...folder.uri}}];f.workspaceChanged();await assert.rejects(f.workflow.cancel(),/project changed/i);assert.equal(terminations,0);
  finish();assert.equal((await pending).detached,true);assert.deepEqual(f.executions,['build']);
 }finally{finish?.();await f.close();if(movedOwned)await rm(moved,{recursive:true,force:true});}
});
test('a workspace change during the Go build does not launch the old project program',{timeout:4000},async()=>{
 const f=await requestFixture();let started,terminations=0;const ready=new Promise(resolve=>{started=resolve;});
 try{
  f.hooks.execute=(task,execution,listeners)=>{execution.terminate=()=>{terminations++;for(const fn of listeners)fn({execution,exitCode:143});return Promise.resolve();};started();return execution;};
  const pending=f.workflow.run();await ready;f.api.workspace.workspaceFolders=[];f.workspaceChanged();const result=await pending;
  assert.equal(result.cancelled,true);assert.equal(terminations,1);assert.deepEqual(f.executions,['build']);
 }finally{await f.close();}
});
test('a real Go project accepts interactive input through its original PTY',{skip:!process.env.YNX_TEST_REAL_GO_ROOT || process.platform==='win32',timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);
 const pty=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url))('node-pty');let processHandle,buildChild,output='',sent=false,exited=false;
 try{
  await writeFile(f.document.uri.fsPath,'package main\nimport ("bufio"; "fmt"; "os"; "strings")\nfunc main(){fmt.Print("name? "); s,_:=bufio.NewReader(os.Stdin).ReadString(\'\\n\'); fmt.Println("hello",strings.TrimSpace(s))}\n');
  f.hooks.execute=(task,execution,listeners)=>{
   const env=Object.fromEntries(Object.entries({...process.env,...task.execution.options.env,GOMAXPROCS:'2',TERM:'xterm'}).filter(([,value])=>typeof value==='string'));
   if(task.definition.stage==='build'){
    buildChild=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env,stdio:['ignore','pipe','pipe']});buildChild.stdout.on('data',value=>output+=value);buildChild.stderr.on('data',value=>output+=value);
    buildChild.once('error',error=>{output+=String(error);for(const listener of listeners)listener({execution,exitCode:1});});buildChild.once('close',code=>{for(const listener of listeners)listener({execution,exitCode:code??1});});
    execution.terminate=()=>{buildChild.kill('SIGTERM');return Promise.resolve();};return execution;
   }
   processHandle=pty.spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env,name:'xterm',cols:80,rows:24});
   processHandle.onData(value=>{output+=value;if(!sent&&output.includes('name? ')){sent=true;processHandle.write('Ada\n');}});
   processHandle.onExit(({exitCode})=>{exited=true;for(const listener of listeners)listener({execution,exitCode});});execution.terminate=()=>{processHandle.kill();return Promise.resolve();};return execution;
  };
  const result=await f.workflow.run();assert.equal(result.exitCode,0,output);assert.equal(sent,true);assert.match(output,/hello Ada/);assert.deepEqual(f.executions,['build','run']);
 }finally{if(processHandle&&!exited)processHandle.kill();if(buildChild&&buildChild.exitCode===null&&buildChild.signalCode===null)buildChild.kill('SIGTERM');await f.close();}
});
test('a real Go program continues its original output after a workspace change',{skip:!process.env.YNX_TEST_REAL_GO_ROOT || process.platform==='win32',timeout:90000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);
 let child,closed,started,signals=0,output='',timer;const ready=new Promise((resolve,reject)=>{started=resolve;timer=setTimeout(()=>reject(Error('The original Go program did not start.')),30000);});
 try{
  await writeFile(f.document.uri.fsPath,'package main\nimport ("fmt"; "time")\nfunc main(){fmt.Println("original-ready");time.Sleep(700*time.Millisecond);fmt.Println("original-after-switch")}\n');
  f.hooks.execute=(task,execution,listeners)=>{
   const processHandle=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe'],detached:true});
   const result=new Promise((resolve,reject)=>{processHandle.once('error',reject);processHandle.once('close',(code,signal)=>{for(const fn of listeners)fn({execution,exitCode:code??undefined});resolve({code,signal});});});
   processHandle.stdout.on('data',part=>{output+=part;if(task.definition.stage==='run' && output.includes('original-ready'))started();});processHandle.stderr.on('data',part=>{output+=part;});
   execution.terminate=()=>{signals++;process.kill(-processHandle.pid,'SIGTERM');return result;};if(task.definition.stage==='run'){child=processHandle;closed=result;}return execution;
  };
  const pending=f.workflow.run();await ready;clearTimeout(timer);f.api.workspace.workspaceFolders=[];f.workspaceChanged();assert.equal(f.workflow.cancel(),false);
  const result=await pending,exit=await closed;assert.equal(signals,0);assert.equal(exit.code,0,output);assert.equal(result.detached,true);assert.equal(result.observedExitCode,0);assert.equal(result.originalProject,f.environment.YNX_LOCAL_WORKSPACE);assert.match(output,/original-after-switch/);assert.deepEqual(f.executions,['build','run']);
 }finally{clearTimeout(timer);if(child && child.exitCode===null && child.signalCode===null){try{process.kill(-child.pid,'SIGTERM');}catch{}await closed?.catch(()=>{});}await f.close();}
});
test('a real Go program can be stopped after returning to its original project',{skip:!process.env.YNX_TEST_REAL_GO_ROOT || process.platform==='win32',timeout:90000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true),folder=f.api.workspace.workspaceFolders[0];
 let child,closed,started,signals=0,output='',timer;const ready=new Promise((resolve,reject)=>{started=resolve;timer=setTimeout(()=>reject(Error('The original Go program did not start.')),30000);});
 try{
  await writeFile(f.document.uri.fsPath,'package main\nimport ("fmt"; "time")\nfunc main(){fmt.Println("original-ready");time.Sleep(time.Hour)}\n');
  f.hooks.execute=(task,execution,listeners)=>{
   const handle=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe'],detached:true});
   const result=new Promise((resolve,reject)=>{handle.once('error',reject);handle.once('close',(code,signal)=>{for(const fn of listeners)fn({execution,exitCode:code??143});resolve({code,signal});});});
   handle.stdout.on('data',part=>{output+=part;if(task.definition.stage==='run' && output.includes('original-ready'))started();});handle.stderr.on('data',part=>{output+=part;});
   execution.terminate=()=>{signals++;process.kill(-handle.pid,'SIGTERM');return result;};if(task.definition.stage==='run'){child=handle;closed=result;}return execution;
  };
  const pending=f.workflow.run();await ready;clearTimeout(timer);f.api.workspace.workspaceFolders=[];f.workspaceChanged();assert.equal(f.workflow.cancel(),false);assert.equal(signals,0);
  f.api.workspace.workspaceFolders=[{uri:{...folder.uri}}];f.workspaceChanged();assert.equal(await f.workflow.cancel(),true);const result=await pending,exit=await closed;
  assert.equal(result.cancelled,true);assert.equal(signals,1);assert.equal(exit.signal,'SIGTERM');assert.deepEqual(f.executions,['build','run']);
 }finally{clearTimeout(timer);if(child && child.exitCode===null && child.signalCode===null){try{process.kill(-child.pid,'SIGTERM');}catch{}await closed?.catch(()=>{});}await f.close();}
});
for(const kind of ['build','test'])test(`real Go ${kind} stops its original process on explicit cancellation`,{skip:!process.env.YNX_TEST_REAL_GO_ROOT || process.platform==='win32',timeout:60000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);
 let child,closed,signals=0,releaseAck,resolveReady,output='',timer;const ack=new Promise(resolve=>{releaseAck=resolve;}),ready=new Promise((resolve,reject)=>{resolveReady=resolve;timer=setTimeout(()=>reject(Error('The original Go task did not become ready.')),25000);});
 try{
  if(kind==='test')await writeFile(join(f.environment.YNX_LOCAL_WORKSPACE,'owned_test.go'),'package main\nimport ("fmt"; "testing"; "time")\nfunc TestOriginal(t *testing.T){fmt.Println("original-test-ready");time.Sleep(time.Hour)}\n');
  f.hooks.execute=async(task,execution,listeners)=>{
   child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe'],detached:true});
   closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>{for(const fn of listeners)fn({execution,exitCode:code??143});resolve({code,signal});});});
   child.stdout.on('data',part=>{output+=part;if(kind==='test' && output.includes('original-test-ready'))resolveReady();});if(kind==='build')child.once('spawn',resolveReady);
   execution.terminate=()=>{signals++;process.kill(-child.pid,'SIGTERM');return closed.then(()=>ack);};return execution;
  };
  const notices=[],commands=await commandFixture(f.workflow,{showErrorMessage:message=>notices.push(message),showWarningMessage:message=>notices.push(message)}),pending=commands.get(`ynx.go.${kind}`)();let settled=false;void pending.then(()=>{settled=true;});
  await ready;clearTimeout(timer);assert.equal(f.workflow.cancel(),true);await closed;await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);releaseAck();
  const result=await pending;assert.equal(result?.cancelled,true);assert.equal(signals,1);assert.equal(child.signalCode,'SIGTERM');assert.deepEqual(f.executions,[kind]);assert.deepEqual(notices,[]);assert.equal(f.workflow.status().running,false);
 }finally{clearTimeout(timer);releaseAck();if(child && child.exitCode===null && child.signalCode===null){try{process.kill(-child.pid,'SIGTERM');}catch{}await closed?.catch(()=>{});}await f.close();}
});

for(const kind of ['build','test'])test(`Go ${kind} keeps its dispatched original task when the workspace changes`,{timeout:4000},async()=>{
 const f=await requestFixture();let finish,started,terminations=0;const ready=new Promise(resolve=>{started=resolve;});
 try{
  f.hooks.execute=(task,execution,listeners)=>{execution.terminate=()=>{terminations++;return Promise.resolve();};finish=code=>{for(const listener of listeners)listener({execution,exitCode:code});};started();return execution;};
  const notices=[],commands=await commandFixture(f.workflow,{showErrorMessage:message=>notices.push(message),showWarningMessage:message=>notices.push(message)});
  const pending=commands.get(`ynx.go.${kind}`)();await ready;f.api.workspace.workspaceFolders=[];f.workspaceChanged();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(terminations,0);assert.equal(f.workflow.status().running,true);assert.equal(f.workflow.cancel(),false);assert.equal(terminations,0);finish(0);
  const result=await pending;assert.equal(result.detached,true);assert.equal(result.observedExitCode,0);assert.equal(result.inputUnverified,true);assert.equal(f.workflow.status().running,false);assert.equal(notices.length,1);assert.match(notices[0],/previous project.*not verified/i);
 }finally{finish?.(1);await f.close();}
});
test('the original task-list terminal can still cancel its own detached build', {timeout:4000}, async()=>{
 const f=await requestFixture();let finish,started,terminations=0;const ready=new Promise(resolve=>{started=resolve;});
 try{
  await f.workflow.configure();const [task]=await f.provider.provideTasks();
  f.hooks.execute=(_task,execution,listeners)=>{finish=()=>{for(const fn of listeners)fn({execution,exitCode:143});};execution.terminate=()=>{terminations++;finish();return Promise.resolve();};started();return execution;};
  const terminal=await task.execution.callback(task.definition),closed=new Promise(resolve=>terminal.onDidClose(resolve));terminal.open();await ready;
  f.api.workspace.workspaceFolders=[];f.workspaceChanged();assert.equal(f.workflow.cancel(),false);terminal.close();assert.equal(await closed,130);assert.equal(terminations,1);
 }finally{await f.close();}
});

for(const kind of ['build','test'])test(`real Go ${kind} retains its original process and output after project switch`,{skip:!process.env.YNX_TEST_REAL_GO_ROOT || process.platform==='win32',timeout:90000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);
 let child,closed,signals=0,readyResolve,output='',timer;const ready=new Promise((resolve,reject)=>{readyResolve=resolve;timer=setTimeout(()=>reject(Error('The original Go task did not start.')),30000);});
 try{
  if(kind==='test')await writeFile(join(f.environment.YNX_LOCAL_WORKSPACE,'owned_test.go'),'package main\nimport ("fmt"; "testing"; "time")\nfunc TestOriginal(t *testing.T){fmt.Println("original-ready");time.Sleep(500*time.Millisecond);fmt.Println("original-after-switch")}\n');
  f.hooks.execute=(task,execution,listeners)=>{
   child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe'],detached:true});
   closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>{for(const listener of listeners)listener({execution,exitCode:code??undefined});resolve({code,signal});});});
   child.stdout.on('data',part=>{output+=part;if(kind==='test' && output.includes('original-ready'))readyResolve();});child.stderr.on('data',part=>{output+=part;});if(kind==='build')child.once('spawn',readyResolve);
   execution.terminate=()=>{signals++;process.kill(-child.pid,'SIGTERM');return closed;};return execution;
  };
  const notices=[],commands=await commandFixture(f.workflow,{showErrorMessage:message=>notices.push(message),showWarningMessage:message=>notices.push(message)});
  const pending=commands.get(`ynx.go.${kind}`)();await ready;clearTimeout(timer);f.api.workspace.workspaceFolders=[];f.workspaceChanged();
  const result=await pending,exit=await closed;assert.equal(signals,0);assert.equal(exit.code,0,output);assert.equal(result.detached,true);assert.equal(result.inputUnverified,true);assert.equal(result.observedExitCode,0);assert.equal(result.originalProject,f.environment.YNX_LOCAL_WORKSPACE);
  if(kind==='test')assert.match(output,/original-after-switch/);assert.deepEqual(f.executions,[kind]);assert.equal(notices.length,1);assert.match(notices[0],/previous project.*not verified/i);
 }finally{clearTimeout(timer);if(child && child.exitCode===null && child.signalCode===null){try{process.kill(-child.pid,'SIGTERM');}catch{}await closed?.catch(()=>{});}await f.close();}
});

test('Go project menu and toolbar reach the registered extension and actual offline build and test',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);let output='';
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const {CommandRegistry}=runtime('@theia/core/lib/common/command'),registry=new CommandRegistry({getContributions:()=>[]}),extension={exports:{}},subscriptions=[],warnings=[],errors=[];
 let controls;
 try{
  await writeFile(f.document.uri.fsPath,'package main\nfunc Value() int { return 42 }\nfunc main() {}\n');
  await writeFile(join(f.environment.YNX_LOCAL_WORKSPACE,'value_test.go'),'package main\nimport "testing"\nfunc TestValue(t *testing.T) { if Value() != 42 { t.Fatal("wrong value") } }\n');
  f.hooks.execute=async(task,execution,listeners)=>{const child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>output+=part);child.once('error',error=>{output+=String(error);for(const listener of listeners)listener({execution,exitCode:1});});child.once('close',code=>{for(const listener of listeners)listener({execution,exitCode:code??1});});return execution;};
  const api={commands:{registerCommand:(id,execute)=>registry.registerCommand({id},{execute})},window:{showWarningMessage:message=>warnings.push(message),showErrorMessage:message=>errors.push(message)}};
  vm.runInNewContext(await readFile(new URL('./extension.cjs',import.meta.url),'utf8'),{module:extension,exports:extension.exports,process,require:id=>id==='vscode'?api:id==='./go-tasks.cjs'?{createGoTasks:()=>f.workflow}:runtime(id)});extension.exports.activate({subscriptions});
  const ui={exports:{}};vm.runInNewContext(await readFile(new URL('../../../runtime/ynx-workbench/lib/workbench-controls.js',import.meta.url),'utf8'),{module:ui,require:runtime,setInterval,clearInterval});
  const {WorkbenchControlsContribution,PROJECT_ACTIONS}=ui.exports,editor={editor:{document:{languageId:'go'}}};controls=new WorkbenchControlsContribution({commands:registry,shell:{},editors:{currentEditor:editor},views:{}});
  const menu=[];controls.registerMenus({registerMenuAction:(path,item)=>{menu.push({path,item});return{dispose(){}};}});
  const configure=menu.find(entry=>entry.path.includes('go')&&entry.item.commandId==='ynx.go.configure');assert.ok(configure);assert.equal(configure.item.when,'editorLangId == go');
  const configured=await controls.run(configure.item.commandId);assert.equal(configured.target,'.');assert.equal(configured.mode,'package');assert.equal(f.counts().picks,1);
  const build=PROJECT_ACTIONS.find(action=>action.id==='task:run:build'),testAction=PROJECT_ACTIONS.find(action=>action.id==='testing.runAll');
  assert.equal((await controls.runProject(build)).exitCode,0,output);assert.equal((await controls.runProject(testAction)).exitCode,0,output);assert.match(output,/PASS/);assert.deepEqual(warnings,[]);assert.deepEqual(errors,[]);
  await writeFile(join(f.environment.YNX_LOCAL_WORKSPACE,'value_test.go'),'package main\nimport "testing"\nfunc TestValue(t *testing.T) { if Value() != 0 { t.Fatal("expected fixture failure") } }\n');output='';
  assert.equal((await controls.runProject(testAction)).exitCode,1,output);assert.match(output,/expected fixture failure/);assert.equal(warnings.length,1);assert.match(warnings[0],/tests failed with code 1/i);assert.deepEqual(errors,[]);assert.deepEqual(f.executions,['build','test','test']);
 }finally{controls?.dispose();for(const subscription of subscriptions)subscription.dispose();await f.close();}
});

test('local Go run ignores inherited cross-compilation target and executes on the host',{skip:!process.env.YNX_TEST_REAL_GO_ROOT||process.platform!=='darwin',timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);let output='';const oldOS=process.env.GOOS,oldArch=process.env.GOARCH;
 try{
  process.env.GOOS='linux';process.env.GOARCH='amd64';await writeFile(f.document.uri.fsPath,'package main\nimport "fmt"\nfunc main() { fmt.Print("host-go-run") }\n');
  f.hooks.execute=async(task,execution,listeners)=>{const child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>output+=part);child.once('error',error=>{output+=String(error);for(const listener of listeners)listener({execution,exitCode:1});});child.once('close',code=>{for(const listener of listeners)listener({execution,exitCode:code??1});});return execution;};
  const result=await f.workflow.run();assert.equal(result.exitCode,0,output);assert.match(output,/host-go-run/);assert.deepEqual(f.executions,['build','run']);assert.equal(f.submitted[0].execution.options.env.GOOS,'darwin');assert.equal(f.submitted[0].execution.options.env.GOARCH,process.arch==='x64'?'amd64':process.arch);
 }finally{if(oldOS===undefined)delete process.env.GOOS;else process.env.GOOS=oldOS;if(oldArch===undefined)delete process.env.GOARCH;else process.env.GOARCH=oldArch;await f.close();}
});

test('local Go tests use the host target while standalone build keeps its existing target behavior',async()=>{
 const f=await requestFixture();try{
  await f.workflow.test();const env=f.submitted[0].execution.options.env;assert.equal(env.GOOS,{darwin:'darwin',linux:'linux',win32:'windows'}[process.platform]);assert.equal(env.GOARCH,{x64:'amd64',arm64:'arm64'}[process.arch]);
  await f.workflow.build();const build=f.submitted.at(-1).execution.options.env;assert.equal(Object.hasOwn(build,'GOOS'),false);assert.equal(Object.hasOwn(build,'GOARCH'),false);
 }finally{await f.close();}
});

test('local Go test runs on the host despite an inherited cross-compilation target',{skip:!process.env.YNX_TEST_REAL_GO_ROOT||process.platform!=='darwin',timeout:120000},async()=>{
 const root=await realpath(process.env.YNX_TEST_REAL_GO_ROOT),toolchain=await createRequire(import.meta.url)('./go-toolchain.cjs').inspectToolchain(root),f=await requestFixture(toolchain,true);let output='';const oldOS=process.env.GOOS,oldArch=process.env.GOARCH;
 try{
  process.env.GOOS='linux';process.env.GOARCH='amd64';await writeFile(f.document.uri.fsPath,'package main\nfunc Value() int { return 42 }\nfunc main() {}\n');await writeFile(join(f.environment.YNX_LOCAL_WORKSPACE,'value_test.go'),'package main\nimport "testing"\nfunc TestValue(t *testing.T) { if Value() != 42 { t.Fatal("wrong value") } }\n');
  f.hooks.execute=async(task,execution,listeners)=>{const child=spawn(task.execution.command,task.execution.args,{cwd:task.execution.options.cwd,env:{...process.env,...task.execution.options.env,GOMAXPROCS:'2'},stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);child.stderr.on('data',part=>output+=part);child.once('error',error=>{output+=String(error);for(const listener of listeners)listener({execution,exitCode:1});});child.once('close',code=>{for(const listener of listeners)listener({execution,exitCode:code??1});});return execution;};
  const result=await f.workflow.test();assert.equal(result.exitCode,0,output);assert.match(output,/PASS/);assert.deepEqual(f.executions,['test']);assert.equal(f.submitted[0].execution.options.env.GOOS,'darwin');assert.equal(f.submitted[0].execution.options.env.GOARCH,process.arch==='x64'?'amd64':process.arch);
 }finally{if(oldOS===undefined)delete process.env.GOOS;else process.env.GOOS=oldOS;if(oldArch===undefined)delete process.env.GOARCH;else process.env.GOARCH=oldArch;await f.close();}
});
test('Go task completion preserves listener cleanup failure without hanging or skipping other listeners',async()=>{
 const failure=Error('original listener cleanup failed'),disposed=[],operation={cancelled:false},task={definition:{type:'ynx-go',runId:'original',stage:'build',target:'.'},source:'YNX Go',scope:2};let onEnd;
 const execution={task,terminate(){return Promise.resolve();}},api={tasks:{onDidEndTaskProcess(fn){onEnd=fn;return{dispose(){disposed.push('process');throw failure;}};},onDidEndTask(){return{dispose(){disposed.push('task');}};},onDidStartTask(){return{dispose(){disposed.push('start');}};},async executeTask(){return execution;}}};
 const pending=executeGoTask(api,task,operation),result=pending.then(value=>({value}),error=>({error}));await new Promise(resolve=>setImmediate(resolve));
 assert.doesNotThrow(()=>onEnd({execution,exitCode:0}));const outcome=await Promise.race([result,new Promise(resolve=>setTimeout(()=>resolve({pending:true}),100))]);assert.equal(outcome.error,failure);assert.deepEqual(disposed,['process','task','start']);assert.equal(operation.cleanupPending,true);assert.equal(operation.cleanupFailure,failure);
});
test('Go task preserves every listener cleanup failure without retrying a disposer',async()=>{
 const first=Error('first cleanup failed'),second=Error('second cleanup failed'),disposed=[],operation={cancelled:false},task={definition:{type:'ynx-go',runId:'original',stage:'build',target:'.'},source:'YNX Go',scope:2};let onEnd;
 const execution={task,terminate(){return Promise.resolve();}},api={tasks:{onDidEndTaskProcess(fn){onEnd=fn;return{dispose(){disposed.push('process');throw first;}};},onDidEndTask(){return{dispose(){disposed.push('task');throw second;}};},onDidStartTask(){return{dispose(){disposed.push('start');}};},async executeTask(){return execution;}}};
 const pending=executeGoTask(api,task,operation),result=pending.then(value=>({value}),error=>({error}));await new Promise(resolve=>setImmediate(resolve));onEnd({execution,exitCode:0});const outcome=await result;
 assert.ok(outcome.error instanceof AggregateError);assert.equal(outcome.error.cause,first);assert.deepEqual(outcome.error.errors,[first,second]);assert.equal(operation.cleanupPending,true);assert.deepEqual(disposed,['process','task','start']);onEnd({execution,exitCode:0});assert.deepEqual(disposed,['process','task','start']);
});
test('a failed Go listener cleanup retains the original unknown launch and does not release it',async()=>{
 const original=Error('original launch reply lost'),failure=Error('listener cleanup failed'),disposed=[],operation={cancelled:false};let onStart,onEnd,rejectLaunch,released=0;
 const task={definition:{type:'ynx-go',runId:'original',stage:'build',target:'.'},source:'YNX Go',scope:2},execution={task,terminate(){return Promise.resolve();}};
 operation.onCleanup=()=>{released++;};const api={tasks:{onDidEndTaskProcess(fn){onEnd=fn;return{dispose(){disposed.push('process');throw failure;}};},onDidEndTask(){return{dispose(){disposed.push('task');}};},onDidStartTask(fn){onStart=fn;return{dispose(){disposed.push('start');}};},executeTask(){return new Promise((_,reject)=>{rejectLaunch=reject;});}}};
 const pending=executeGoTask(api,task,operation),result=pending.then(value=>({value}),error=>({error}));await new Promise(resolve=>setImmediate(resolve));onStart({execution});rejectLaunch(original);const outcome=await result;assert.equal(outcome.error,original);assert.equal(operation.cleanupPending,true);
 await new Promise(resolve=>setImmediate(resolve));assert.doesNotThrow(()=>onEnd({execution,exitCode:0}));assert.equal(operation.cleanupPending,true);assert.equal(operation.failure,original);assert.equal(operation.cleanupFailure,failure);assert.equal(released,0);assert.deepEqual(disposed,['process','task','start']);onEnd({execution,exitCode:0});assert.deepEqual(disposed,['process','task','start']);
});
test('a falsy Go listener cleanup failure stays unconfirmed after the original exit',async()=>{
 const disposed=[],operation={cancelled:false},task={definition:{type:'ynx-go',runId:'original',stage:'build',target:'.'},source:'YNX Go',scope:2};let onEnd;
 const execution={task,terminate(){return Promise.resolve();}},api={tasks:{onDidEndTaskProcess(fn){onEnd=fn;return{dispose(){disposed.push('process');throw undefined;}};},onDidEndTask(){return{dispose(){disposed.push('task');}};},onDidStartTask(){return{dispose(){disposed.push('start');}};},async executeTask(){return execution;}}};
 const pending=executeGoTask(api,task,operation),result=pending.then(value=>({value}),error=>({error}));await new Promise(resolve=>setImmediate(resolve));onEnd({execution,exitCode:0});const outcome=await result;
 assert.equal(Object.hasOwn(outcome,'error'),true);assert.equal(outcome.error,undefined);assert.equal(operation.cleanupPending,true);assert.equal(Object.hasOwn(operation,'cleanupFailure'),true);assert.deepEqual(disposed,['process','task','start']);
});

test('configured Go project builds and tests with no active editor while saving open sources', async () => {
 const f=await requestFixture();
 try {
  await f.workflow.configure();f.switchEditor(undefined);let saves=0;
  f.document.save=async()=>{saves++;f.document.isDirty=false;return true;};f.document.isDirty=true;f.api.workspace.textDocuments=[f.document];
  assert.equal((await f.workflow.build()).exitCode,0);assert.equal(saves,1);assert.deepEqual(f.executions,['build']);
  f.document.isDirty=true;assert.equal((await f.workflow.test()).exitCode,0);assert.equal(saves,2);assert.deepEqual(f.executions,['build','test']);
 } finally {await f.close();}
});

test('project build refuses an active untitled Go buffer rather than compiling an older disk project', async () => {
 const f=await requestFixture();
 try {
  await f.workflow.configure();
  const untitled={languageId:'go',uri:{scheme:'untitled'},isDirty:true,isClosed:false};f.switchEditor(untitled);f.api.workspace.textDocuments=[untitled];
  for (const kind of ['build','test','run']) await assert.rejects(f.workflow[kind](),/untitled.*Go|Go.*untitled/i);
  assert.deepEqual(f.executions,[]);
 } finally {await f.close();}
});


test('an unrelated untitled non-Go buffer does not block a configured project build', async () => {
 const f=await requestFixture();
 try {
  await f.workflow.configure();const note={languageId:'plaintext',uri:{scheme:'untitled'},isDirty:true,isClosed:false};f.switchEditor(note);f.api.workspace.textDocuments=[note];
  assert.equal((await f.workflow.build()).exitCode,0);assert.deepEqual(f.executions,['build']);
 } finally {await f.close();}
});

test('the actual Go build command reports an untitled source in Chinese without dispatch', async () => {
 const f=await requestFixture(),errors=[],bundle=JSON.parse(await readFile(new URL('../l10n/bundle.l10n.zh-cn.json',import.meta.url),'utf8'));
 try {
  await f.workflow.configure();const untitled={languageId:'go',uri:{scheme:'untitled'},isDirty:true,isClosed:false};f.switchEditor(untitled);f.api.workspace.textDocuments=[untitled];
  const commands=await commandFixture(f.workflow,{showErrorMessage:message=>errors.push(message)},{t:message=>bundle[message]||message});
  await commands.get('ynx.go.build')();assert.deepEqual(errors,['当前 Go 文件尚未命名。请先打开已保存的项目源文件，再构建或测试。']);assert.deepEqual(f.executions,[]);
 } finally {await f.close();}
});

test('a configured Go project recovers a stale toolchain without an active editor', async () => {
 const f=await requestFixture();try {
  await f.workflow.configure();const stale={...f.saved,toolchain:{...f.saved.toolchain,root:'/old/runtime/go'}};f.saved=stale;f.switchEditor(undefined);
  assert.equal((await f.workflow.build()).exitCode,0);assert.equal((await f.workflow.test()).exitCode,0);assert.deepEqual(f.executions,['build','test']);
  assert.equal(f.saved,stale,'a one-operation recovery must not overwrite the saved project setting');assert.equal(f.counts().notices,3);
 } finally {await f.close();}
});

test('stale toolchain recovery preserves a project setting changed during selection', async () => {
 const f=await requestFixture();try {
  await f.workflow.configure();const stale={...f.saved,toolchain:{...f.saved.toolchain,root:'/old/runtime/go'}};f.saved=stale;f.switchEditor(undefined);
  const changed={...stale,target:'other'};f.hooks.pick=async items=>{f.saved=changed;return items[0];};
  await assert.rejects(f.workflow.build(),/project changed/i);assert.equal(f.saved,changed);assert.deepEqual(f.executions,[]);
 } finally {await f.close();}
});

test('stale toolchain recovery preserves cancellation and refuses a changed module boundary', async () => {
 const f=await requestFixture();try {
  await f.workflow.configure();const stale={...f.saved,toolchain:{...f.saved.toolchain,root:'/old/runtime/go'}};f.saved=stale;f.switchEditor(undefined);
  f.hooks.pick=async()=>undefined;assert.equal(await f.workflow.build(),undefined);assert.equal(f.saved,stale);assert.deepEqual(f.executions,[]);
  delete f.hooks.pick;await writeFile(join(f.environment.YNX_LOCAL_WORKSPACE,'go.mod'),'module example.test/changed\n');
  await assert.rejects(f.workflow.build(),/project changed/i);assert.equal(f.saved,stale);assert.deepEqual(f.executions,[]);
 } finally {await f.close();}
});


test('stale toolchain recovery refuses configuration changes during input discovery', async () => {
 const f=await requestFixture();try {
  await f.workflow.configure();const stale={...f.saved,toolchain:{...f.saved.toolchain,root:'/old/runtime/go'}};f.saved=stale;f.switchEditor(undefined);
  const changed={...stale,target:'other'};f.hooks.embedInputs=async()=>{f.saved=changed;return [];};
  await assert.rejects(f.workflow.build(),/project changed/i);assert.equal(f.saved,changed);assert.deepEqual(f.executions,[]);
 } finally {await f.close();}
});

test('stale Go toolchain can be used for one build while a project README is active', async () => {
 const f=await requestFixture();try {
  await f.workflow.configure();const stale={...f.saved,toolchain:{...f.saved.toolchain,root:'/old/runtime/go'}};f.saved=stale;
  const readme={languageId:'markdown',uri:{scheme:'file',fsPath:join(f.environment.YNX_LOCAL_WORKSPACE,'README.md')},isDirty:false,isClosed:false};
  await writeFile(readme.uri.fsPath,'project notes');f.switchEditor(readme);f.api.workspace.textDocuments=[readme];
  assert.equal((await f.workflow.build()).exitCode,0);assert.deepEqual(f.executions,['build']);assert.equal(f.saved,stale);
 } finally {await f.close();}
});

test('stale toolchain recovery saves the active Go module before building', async () => {
 const f=await requestFixture();try {
  await f.workflow.configure();const stale={...f.saved,mode:'module',toolchain:{...f.saved.toolchain,root:'/old/runtime/go'}};f.saved=stale;
  const file=join(f.environment.YNX_LOCAL_WORKSPACE,'go.mod');await writeFile(file,'module old.example\n');let saves=0;
  const document={languageId:'go.mod',uri:{scheme:'file',fsPath:file},version:1,isDirty:true,isClosed:false,async save(){saves++;await writeFile(file,'module new.example\n');this.isDirty=false;return true;}};
  f.switchEditor(document);f.api.workspace.textDocuments=[document];
  assert.equal((await f.workflow.build()).exitCode,0);assert.equal(saves,1);assert.equal(await readFile(file,'utf8'),'module new.example\n');assert.equal(f.saved,stale);assert.deepEqual(f.executions,['build']);
 } finally {await f.close();}
});

test('README-based stale recovery refuses a project setting changed in the picker', async () => {
 const f=await requestFixture();try {
  await f.workflow.configure();const stale={...f.saved,toolchain:{...f.saved.toolchain,root:'/old/runtime/go'}};f.saved=stale;
  const readme={languageId:'markdown',uri:{scheme:'file',fsPath:join(f.environment.YNX_LOCAL_WORKSPACE,'README.md')},isDirty:false,isClosed:false};await writeFile(readme.uri.fsPath,'notes');f.switchEditor(readme);f.api.workspace.textDocuments=[readme];
  const changed={...stale,target:'other'};f.hooks.pick=async items=>{f.saved=changed;return items[0];};
  await assert.rejects(f.workflow.build(),/project changed/i);assert.equal(f.saved,changed);assert.deepEqual(f.executions,[]);
 } finally {await f.close();}
});

test('saved-target recovery supports each declared project metadata language', async () => {
 const f=await requestFixture();try {
  await f.workflow.configure();const stale={...f.saved,toolchain:{...f.saved.toolchain,root:'/old/runtime/go'}};f.saved=stale;
  const file=join(f.environment.YNX_LOCAL_WORKSPACE,'metadata.txt');await writeFile(file,'notes');
  for(const languageId of ['markdown','plaintext','json','jsonc','yaml','go.mod','go.sum']) {
   const document={languageId,uri:{scheme:'file',fsPath:file},isDirty:false,isClosed:false};f.switchEditor(document);f.api.workspace.textDocuments=[document];
   assert.equal((await f.workflow.build()).exitCode,0);assert.equal(f.saved,stale);
  }
  assert.equal(f.executions.length,7);assert.ok(f.executions.every(stage=>stage==='build'));
 } finally {await f.close();}
});
