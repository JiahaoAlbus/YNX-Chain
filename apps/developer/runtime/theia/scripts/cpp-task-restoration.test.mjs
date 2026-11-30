import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {createCppRestorationGuard}=require('../../../native/ynx-cpp/src/cpp-task-restoration.cjs');
const marked=(id,path)=>({task:{definition:{__ynxExecutionRequest:id},scope:path===undefined?2:{uri:{scheme:'file',fsPath:path}}}});
function fixture(){let generation=1,items=[],gate,entered;const calls=[];const vscode={commands:{async executeCommand(id,expected){calls.push([id,expected]);if(gate){entered();await gate;}if(expected!==undefined&&expected!==generation)throw Error('session changed');return generation;}},tasks:{get taskExecutions(){return items;}}};return{vscode,calls,set:value=>items=value,replace:()=>generation++,hold(){gate=new Promise(resolve=>this.release=resolve);return new Promise(resolve=>entered=resolve);}};}
test('waits for acknowledged restoration before inspecting exact existing task handles',async()=>{
 const f=fixture(),guard=createCppRestorationGuard(f.vscode,'/project',new Set(),{realpath:async path=>path}),waiting=f.hold();let finished=false;
 const pending=guard.verify().then(()=>{finished=true;});await waiting;assert.equal(finished,false);f.set([marked('original','/project')]);f.release();await assert.rejects(pending,/previous C\/C\+\+ task/);assert.equal(finished,false);
});
test('stalled restoration barriers fail closed, bound pending reads and ignore late acknowledgements',async()=>{
 const releases=[];let calls=0;const vscode={tasks:{taskExecutions:[]},commands:{executeCommand(){calls++;if(calls<=2)return new Promise(resolve=>releases.push(resolve));return Promise.resolve(7);}}};
 const guard=createCppRestorationGuard(vscode,'/project',new Set(),{realpath:async path=>path,barrierTimeoutMs:20});
 try{
  let outcome=await Promise.race([guard.verify().then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('stalled'),120))]);assert.notEqual(outcome,'stalled');assert.match(outcome?.message||'',/unavailable/);assert.throws(()=>guard.assertCurrent(),/changed/);
  await assert.rejects(guard.verify(),/unavailable/);const other=createCppRestorationGuard(vscode,'/project',new Set(),{barrierTimeoutMs:20});await assert.rejects(other.verify(),/unavailable/);assert.equal(calls,2);
  releases[0](99);await new Promise(resolve=>setImmediate(resolve));await guard.verify();guard.assertCurrent();assert.equal(calls,4);
 }finally{for(const release of releases)release(99);}
});
test('a stalled foreign task path cannot hang or authorize C++ dispatch',async()=>{
 const f=fixture(),releases=[];let calls=0;f.set([marked('foreign','/other')]);
 const options={scopeTimeoutMs:20,realpath:()=>{calls++;if(calls<=2)return new Promise(resolve=>releases.push(resolve));return Promise.resolve('/other');}},guard=createCppRestorationGuard(f.vscode,'/project',new Set(),options);
 try{
  const result=await Promise.race([guard.verify().then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('stalled'),120))]);assert.notEqual(result,'stalled');assert.match(result?.message||'',/unavailable/);assert.throws(()=>guard.assertCurrent(),/changed/);
  await assert.rejects(guard.verify(),/unavailable/);const other=createCppRestorationGuard(f.vscode,'/project',new Set(),options);await assert.rejects(other.verify(),/unavailable/);assert.equal(calls,2);
  releases[0]('/other');await new Promise(resolve=>setImmediate(resolve));await guard.verify();guard.assertCurrent();assert.equal(calls,4);releases[1]('/project');await new Promise(resolve=>setImmediate(resolve));guard.assertCurrent();
 }finally{for(const release of releases)release('/other');}
});
test('blocks same-project and ambiguous ownership while leaving unrelated project tasks alone',async()=>{
 const f=fixture(),guard=createCppRestorationGuard(f.vscode,'/project',new Set(),{realpath:async path=>path});
 f.set([marked('old','/other')]);await guard.verify();f.set([marked('old','/project')]);await assert.rejects(guard.verify(),/previous C\/C\+\+ task/);
 f.set([marked('old')]);await assert.rejects(guard.verify(),/project is unknown/);
});
test('blocks restored tasks in ancestor or descendant projects while allowing disjoint paths',async()=>{
 const f=fixture(),guard=createCppRestorationGuard(f.vscode,'/project/work',new Set(),{realpath:async path=>path});
 for(const scope of ['/project','/project/work/sub']){f.set([marked('old',scope)]);await assert.rejects(guard.verify(),/previous C\/C\+\+ task/);}
 f.set([marked('old','/project/work-other')]);await guard.verify();guard.assertCurrent();
});
test('a foreign scope changed across the restoration barrier invalidates the snapshot',async()=>{
 const f=fixture();f.set([marked('old','/alias')]);let target='/other',calls=0;
 f.vscode.commands.executeCommand=async()=>{if(++calls===2)target='/project';return 1;};
 const guard=createCppRestorationGuard(f.vscode,'/project',new Set(),{realpath:async()=>target});
 await assert.rejects(guard.verify(),/task state changed/);assert.throws(()=>guard.assertCurrent(),/changed/);
});
test('ignores only the exact current operation markers and unmarked tasks',async()=>{
 const f=fixture(),guard=createCppRestorationGuard(f.vscode,'/project',new Set(['ours']),{realpath:async path=>path});
 f.set([marked('ours','/project'),{task:{definition:{type:'shell'},scope:2}}]);await guard.verify();f.set([marked('ours','/project'),marked('old','/project')]);await assert.rejects(guard.verify(),/previous C\/C\+\+ task/);
});
test('duplicate executions for a current request cannot be silently ignored',async()=>{
 const f=fixture(),guard=createCppRestorationGuard(f.vscode,'/project',new Set(['ours']),{realpath:async path=>path});
 f.set([marked('ours','/project'),marked('ours','/project')]);await assert.rejects(guard.verify(),/ambiguous/);
});
test('legacy YNX C/C++ tasks without a request marker are treated as unproven work',async()=>{
 const f=fixture(),guard=createCppRestorationGuard(f.vscode,'/project',new Set(),{realpath:async path=>path});
 f.set([{task:{definition:{type:'process'},name:'YNX: Build active C++',source:'Workspace',scope:{uri:{scheme:'file',fsPath:'/project'}}}}]);
 await assert.rejects(guard.verify(),/previous C\/C\+\+ task/);
});
test('fails closed on changed session, missing snapshot or unresolved project identity',async()=>{
 const f=fixture(),guard=createCppRestorationGuard(f.vscode,'/project',new Set(),{realpath:async()=>{throw Error('no path');}});await guard.verify();f.replace();await assert.rejects(guard.verify(),/session changed/);
 const g=fixture(),other=createCppRestorationGuard(g.vscode,'/project',new Set(),{realpath:async()=>{throw Error('no path');}});g.set([marked('old','/gone')]);await assert.rejects(other.verify(),/restoration is unavailable/);g.set(undefined);await assert.rejects(other.verify(),/restoration is unavailable/);
});
test('malformed restored task handles cannot be treated as an empty snapshot',async()=>{
 for(const invalid of [null,{}, {task:null}, {task:{}}, {task:{definition:null}}, {task:{definition:[]}}]){
  const f=fixture(),guard=createCppRestorationGuard(f.vscode,'/project',new Set(),{realpath:async path=>path});f.set([invalid]);await assert.rejects(guard.verify(),/restoration is unavailable/);assert.throws(()=>guard.assertCurrent(),/changed|unavailable/);f.set([]);await guard.verify();guard.assertCurrent();
 }
});
test('rechecks when the visible task set changes while a foreign project is resolved',async()=>{
 const f=fixture();let release,entered;const wait=new Promise(resolve=>release=resolve),enteredPromise=new Promise(resolve=>entered=resolve);const guard=createCppRestorationGuard(f.vscode,'/project',new Set(),{realpath:async path=>{entered();await wait;return path;}});
 f.set([marked('foreign','/other')]);const pending=guard.verify();await enteredPromise;f.set([marked('old','/project')]);release();await assert.rejects(pending,/previous C\/C\+\+ task/);
});
test('actual restored Theia task blocks the project until its own task-end event',async()=>{
 require('reflect-metadata');const {TasksExtImpl}=require('@theia/plugin-ext/lib/plugin/tasks/tasks');let kills=0;
 const ext=new TasksExtImpl({getProxy:()=>({$terminateTask(){kills++;}})},{}),f=fixture();f.vscode.tasks=ext;
 await ext.$initLoadedTasks([{id:92,task:{type:'process',__ynxExecutionRequest:'11111111-2222-4333-8444-555555555555',scope:'file:///project',source:'Workspace',label:'build',executionType:'process',command:'/usr/bin/true',args:[],options:{cwd:'/project'}}}]);
 const guard=createCppRestorationGuard(f.vscode,'/project',new Set(),{realpath:async path=>path});await assert.rejects(guard.verify(),/previous C\/C\+\+ task/);assert.equal(kills,0);
 ext.$onDidEndTask(92);await guard.verify();assert.equal(kills,0);
});
async function admissionFixture(t,options={}){
 const {mkdtemp,realpath,writeFile,rm,mkdir}=await import('node:fs/promises'),{join}=await import('node:path'),{tmpdir}=await import('node:os'),vm=await import('node:vm'),{readFileSync}=await import('node:fs');
 const base=await realpath(await mkdtemp(join(tmpdir(),'ynx-cpp-admission-'))),root=join(base,'workspace');await mkdir(root,{mode:0o700});t.after(()=>rm(base,{recursive:true,force:true}));const file=join(root,'main.cpp');await writeFile(file,'int main(){}');
 const cppPath=new URL('../../../native/ynx-cpp/src/cpp-run.cjs',import.meta.url),cppRequire=createRequire(cppPath),module={exports:{}};
 vm.runInNewContext(readFileSync(cppPath,'utf8'),{module,require:name=>name==='./build-tasks.cjs'?(options.buildTasks||{}):name==='./cpp-task-restoration.cjs'&&options.guardOptions?{createCppRestorationGuard:(api,root,requests,original)=>createCppRestorationGuard(api,root,requests,{...original,...options.guardOptions})}:name==='node:fs/promises'&&options.realpath?{...cppRequire(name),realpath:options.realpath}:cppRequire(name),process,setTimeout,clearTimeout,Promise,Error,Map,Set,console});
 const commands=new Map(),messages=[],errors=[],folder={uri:{scheme:'file',fsPath:root}},document={uri:{scheme:'file',fsPath:file},languageId:'cpp',version:1,isDirty:false,async save(){return false;}};
 const profile=join(base,'profile');await mkdir(profile,{mode:0o700});const projectId='12345678-1234-1234-1234-123456789abc';
 await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace:root,profile,projectId}),{mode:0o600});
 const vscode={Uri:{file:path=>({scheme:'file',fsPath:path})},env:{language:'en'},debug:{},workspace:{workspaceFolders:[folder],isTrusted:true},window:{activeTextEditor:{document},showInformationMessage:message=>messages.push(message),showErrorMessage:message=>errors.push(message)},tasks:{taskExecutions:[],onDidEndTask:()=>({dispose(){}})},commands:{async executeCommand(id){assert.equal(id,'ynx.workbench.awaitTaskRestoration');return 1;},registerCommand(id,callback){commands.set(id,callback);return{dispose(){}};}}};
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROJECT_ID:projectId,YNX_LOCAL_PROFILE:profile,THEIA_CONFIG_DIR:profile};
 const register=(settings=env)=>module.exports.registerCppRun(vscode,{subscriptions:[]},settings),state=register();
 return{vscode,root,folder,document,commands,messages,errors,state,env,register};
}
test('normal registered C++ run and configure share ownership before source save',async t=>{
 const f=await admissionFixture(t);let release,entered,saves=0;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 f.document.save=async()=>{saves++;entered();return gate;};const run=f.commands.get('ynx.cpp.runActive')();await started;
 await f.commands.get('ynx.cpp.configureBuildTasks')();await f.commands.get('ynx.cpp.runActive')();assert.equal(saves,1);assert.equal(f.messages.length,2);
 release(false);await run;assert.equal(f.state.active.size,0);
});
test('normal registered C++ run checks restored task before saving a project',async t=>{
 const f=await admissionFixture(t);let saves=0;f.document.save=async()=>{saves++;return true;};f.vscode.tasks.taskExecutions=[marked('prior',f.root)];
 await f.commands.get('ynx.cpp.runActive')();assert.equal(saves,0);assert.equal(f.errors.length,1);assert.match(f.errors[0],/previous C\/C\+\+ task/);assert.equal(f.state.active.size,0);
});
test('normal C++ run neither saves nor dispatches for a malformed restored task handle',async t=>{
 const f=await admissionFixture(t);let saves=0;f.document.save=async()=>{saves++;return true;};
 for(const task of [{},{task:{}},{task:{definition:[]}}]){f.vscode.tasks.taskExecutions=[task];f.errors.length=0;await f.commands.get('ynx.cpp.runActive')();assert.equal(saves,0);assert.equal(f.errors.length,1);assert.match(f.errors[0],/restoration is unavailable/);assert.equal(f.state.active.size,0);}
});
test('normal C++ run fails closed when its restoration acknowledgement stalls',{timeout:8000},async t=>{
 const f=await admissionFixture(t);let saves=0,release,entered;const waiting=new Promise(resolve=>entered=resolve);
 f.document.save=async()=>{saves++;return true;};f.vscode.commands.executeCommand=()=>{entered();return new Promise(resolve=>release=resolve);};
 const pending=f.commands.get('ynx.cpp.runActive')();await waiting;await pending;assert.equal(saves,0);assert.equal(f.state.active.size,0);assert.equal(f.errors.length,1);assert.match(f.errors[0],/restoration is unavailable/);
 release(1);await new Promise(resolve=>setImmediate(resolve));assert.equal(saves,0);assert.equal(f.state.active.size,0);
});
test('normal C++ run does not save after a foreign task path stalls or returns late',async t=>{
 let release,entered,saves=0;const waiting=new Promise(resolve=>entered=resolve),f=await admissionFixture(t,{guardOptions:{scopeTimeoutMs:20,realpath:()=>{entered();return new Promise(resolve=>release=resolve);}}});
 f.vscode.tasks.taskExecutions=[marked('foreign','/other')];f.document.save=async()=>{saves++;return true;};const pending=f.commands.get('ynx.cpp.runActive')();await waiting;await pending;
 assert.equal(saves,0);assert.equal(f.state.active.size,0);assert.match(f.errors[0],/restoration is unavailable/);release('/other');await new Promise(resolve=>setImmediate(resolve));assert.equal(saves,0);assert.equal(f.state.active.size,0);
});
test('switching projects during path resolution prevents the original source save',async t=>{
 const realpath=require('node:fs/promises').realpath;let hold,entered,first=true;
 const blocked=new Promise(resolve=>hold=resolve),started=new Promise(resolve=>entered=resolve);
 const f=await admissionFixture(t,{realpath:async path=>{if(first){first=false;entered();await blocked;}return realpath(path);}});
 let saves=0;f.document.save=async()=>{saves++;return true;};const running=f.commands.get('ynx.cpp.runActive')();await started;
 f.vscode.workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:'/different-project'}}];hold();await running;
 assert.equal(saves,0);assert.equal(f.state.active.size,0);assert.equal(f.errors.length,1);
});
test('focus, trust, language and file changes during source resolution never save the retired source',async t=>{
 for(const mutate of [f=>{f.vscode.window.activeTextEditor=undefined;},f=>{f.vscode.workspace.isTrusted=false;},f=>{f.document.languageId='python';},f=>{f.document.uri.fsPath='/different.cpp';}]){
  const realpath=require('node:fs/promises').realpath;let hold,entered,count=0;const blocked=new Promise(resolve=>hold=resolve),started=new Promise(resolve=>entered=resolve);
  const f=await admissionFixture(t,{realpath:async path=>{if(++count===2){entered();await blocked;}return realpath(path);}});let saves=0;f.document.save=async()=>{saves++;return true;};
  const pending=f.commands.get('ynx.cpp.runActive')();await started;mutate(f);hold();await pending;assert.equal(saves,0);assert.equal(f.state.active.size,0);assert.equal(f.errors.length,1);
 }
});
test('a document edit during the save acknowledgement cannot launch an older disk version',async t=>{
 const f=await admissionFixture(t);let release,entered;const saving=new Promise(resolve=>entered=resolve),pendingSave=new Promise(resolve=>release=resolve);
 f.document.save=()=>{entered();return pendingSave;};const running=f.commands.get('ynx.cpp.runActive')();await saving;
 f.document.version++;f.document.isDirty=false;release(true);await running;
 assert.equal(f.state.active.size,0);assert.equal(f.errors.length,1);assert.match(f.errors[0],/Save the source/);
});
test('configuration opening cannot refocus an old project after its async document lookup',async t=>{
 const f=await admissionFixture(t,{buildTasks:{existingConfiguration:async()=>'/old/tasks.json'}});let release,entered,shown=0;
 const pendingDocument=new Promise(resolve=>release=resolve),enteredPromise=new Promise(resolve=>entered=resolve);
 f.document.save=async()=>true;f.vscode.workspace.openTextDocument=()=>{entered();return pendingDocument;};f.vscode.window.showTextDocument=async()=>{shown++;};
 const pending=f.commands.get('ynx.cpp.configureBuildTasks')();await Promise.race([enteredPromise,pending.then(()=>{throw Error('configuration ended before lookup: '+f.errors.join('; '));})]);f.vscode.workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:'/new-project'}}];release({});await pending;
 assert.equal(shown,0);assert.equal(f.state.active.size,0);assert.equal(f.errors.length,1);
});
test('a task arriving after the asynchronous readiness check invalidates the final dispatch snapshot',async()=>{
 const f=fixture(),guard=createCppRestorationGuard(f.vscode,'/project',new Set(),{realpath:async path=>path});await guard.verify();f.set([marked('late','/project')]);assert.throws(()=>guard.assertCurrent(),/changed|unavailable/);
});
test('an existing task whose request changes during the restoration barrier is rechecked',async()=>{
 let release,entered,calls=0;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),task={task:{definition:{type:'process'},scope:{uri:{scheme:'file',fsPath:'/project'}}}};
 const vscode={tasks:{taskExecutions:[task]},commands:{async executeCommand(){if(++calls===2){entered();await gate;}return 1;}}};
 const guard=createCppRestorationGuard(vscode,'/project',new Set(),{realpath:async path=>path}),pending=guard.verify();await waiting;task.task.definition.__ynxExecutionRequest='old';release();await assert.rejects(pending,/previous C\/C\+\+ task/);
});
test('an existing task whose project or request changes after verification invalidates dispatch',async()=>{
 for(const mutate of [task=>{task.task.definition.__ynxExecutionRequest='old';},task=>{task.task.scope.uri.fsPath='/project';},task=>{task.task.name='YNX: Build active C++';}]){
  const f=fixture(),task={task:{definition:{type:'process'},scope:{uri:{scheme:'file',fsPath:'/other'}},name:'ordinary'}};f.set([task]);const guard=createCppRestorationGuard(f.vscode,'/project',new Set(),{realpath:async path=>path});await guard.verify();mutate(task);assert.throws(()=>guard.assertCurrent(),/changed/);
 }
});
test('the registered C++ run does not save or dispatch after a task handle changes identity',async t=>{
 const f=await admissionFixture(t),task={task:{definition:{type:'process'},scope:{uri:{scheme:'file',fsPath:f.root}}}};f.vscode.tasks.taskExecutions=[task];
 let release,entered,calls=0,saves=0;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve);
 f.document.save=async()=>{saves++;return true;};f.vscode.commands.executeCommand=async()=>{if(++calls===2){entered();await gate;}return 1;};
 const pending=f.commands.get('ynx.cpp.runActive')();await waiting;task.task.definition.__ynxExecutionRequest='old';release();await pending;
 assert.equal(saves,0);assert.equal(f.state.active.size,0);assert.equal(f.errors.length,1);assert.match(f.errors[0],/previous C\/C\+\+ task/);
});
test('normal C++ configuration opens its existing project task file after a stable save and restoration check',async t=>{
 const expected={kind:'project task file'},f=await admissionFixture(t,{buildTasks:{existingConfiguration:async()=>'/project/tasks.json'}});let shown;
 f.document.save=async()=>true;f.vscode.workspace.openTextDocument=async uri=>{assert.equal(uri.fsPath,'/project/tasks.json');return expected;};f.vscode.window.showTextDocument=async value=>{shown=value;};
 await f.commands.get('ynx.cpp.configureBuildTasks')();assert.equal(shown,expected);assert.deepEqual(f.errors,[]);assert.equal(f.state.active.size,0);
});
test('core workbench configures its C++ project through the same durable admission',async t=>{
 const expected={},f=await admissionFixture(t,{buildTasks:{existingConfiguration:async()=>'/project/tasks.json'}});let shown;
 f.register({YNX_CORE_WORKSPACE:f.root,YNX_CORE_SESSION_ID:'12345678-1234-1234-1234-123456789abc',THEIA_CONFIG_DIR:f.env.THEIA_CONFIG_DIR});
 f.document.save=async()=>true;f.vscode.workspace.openTextDocument=async()=>expected;f.vscode.window.showTextDocument=async value=>{shown=value;};
 await f.commands.get('ynx.cpp.configureBuildTasks')();assert.equal(shown,expected);assert.deepEqual(f.errors,[]);
});
test('normal C++ command retains unknown original owner and blocks retries until its task ends',async t=>{
 require('reflect-metadata');const {TasksExtImpl}=require('@theia/plugin-ext/lib/plugin/tasks/tasks'),{Task,ProcessExecution,URI}=require('@theia/plugin-ext/lib/plugin/types-impl');
 const f=await admissionFixture(t,{buildTasks:{existingConfiguration:async()=>'/project/tasks.json',installedCompiler:async()=>({}),readGeneratedTasks:async()=>undefined}});
 f.folder.uri=URI.file(f.root);let dto,saves=0;const failure=Error('original task acknowledgement lost');
 const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(value){dto=value;throw failure;},$terminateTask(){assert.fail('no implicit termination');}})},{});
 ext.onDidEndTask(event=>require('../../../native/ynx-cpp/src/cpp-task-intent.cjs').createCppTaskIntent(f.env).finish(event.execution.task.definition.__ynxExecutionRequest));
 const selected=new Task({type:'process'},f.folder,'User build','Workspace',new ProcessExecution('/usr/bin/true'),[]);ext.fetchTasks=async()=>[selected];f.vscode.tasks=ext;f.vscode.Task=Task;f.vscode.ProcessExecution=ProcessExecution;f.vscode.ProgressLocation={Notification:15};
 const cancel={isCancellationRequested:false,onCancellationRequested:()=>({dispose(){}})};
 let notify;const unknownNotice=new Promise(resolve=>notify=resolve);
 f.vscode.window.withProgress=(_options,action)=>action({},cancel);f.vscode.window.showQuickPick=async items=>items[0];f.vscode.window.showErrorMessage=message=>{f.errors.push(message);if(/unknown/i.test(message))notify();};f.document.save=async()=>{saves++;return true;};
 const running=f.commands.get('ynx.cpp.runActive')();
 let timer;try{await Promise.race([unknownNotice,running.then(()=>{throw Error('operation ended before unknown state');}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('unknown state not reported')),5000);})]);}finally{clearTimeout(timer);}
 const original=f.state.active.get(f.root).unknown;assert.equal(original.error,failure);assert.equal(original.request,dto.__ynxExecutionRequest);assert.equal(saves,1);
 const {readFile}=await import('node:fs/promises'),{join}=await import('node:path');
 assert.equal(JSON.parse(await readFile(join(f.env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','failures',original.request+'.json'),'utf8')).message,failure.message);
 await f.commands.get('ynx.cpp.runActive')();assert.equal(saves,1);assert.ok(f.messages.some(message=>/already|running/i.test(message)));
 await ext.$onDidStartTask({id:99,task:dto},99);ext.$onDidEndTask(99);await running;assert.equal(f.state.active.size,0);assert.ok(f.errors.some(message=>/acknowledgement lost/.test(message)));
 assert.equal(JSON.parse(await readFile(join(f.env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','history',original.request+'.json'),'utf8')).outcome,'ended');
});
test('changing editors while recovery is pending never saves or runs the newly focused file',async t=>{
 const f=await admissionFixture(t);let release,entered,saves=0;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve);
 f.vscode.commands.executeCommand=async()=>{entered();await gate;return 1;};f.document.save=async()=>{saves++;return false;};
 const second={...f.document,uri:{scheme:'file',fsPath:f.root+'/other.cpp'},save:async()=>{saves++;return false;}};
 await (await import('node:fs/promises')).writeFile(second.uri.fsPath,'int main(){}');
 const pending=f.commands.get('ynx.cpp.runActive')();await waiting;f.vscode.window.activeTextEditor={document:second};release();await pending;
 assert.equal(saves,0);assert.equal(f.state.active.size,0);assert.equal(f.errors.length,1);
});
test('switching away and back during recovery retires the original command',async t=>{
 const f=await admissionFixture(t);let release,entered,saves=0,listener,disposed=false;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve);
 f.vscode.window.onDidChangeActiveTextEditor=callback=>{listener=callback;return{dispose(){disposed=true;}};};
 f.vscode.commands.executeCommand=async()=>{entered();await gate;return 1;};f.document.save=async()=>{saves++;return true;};
 const pending=f.commands.get('ynx.cpp.runActive')();await waiting;
 f.vscode.window.activeTextEditor={document:{}};listener(f.vscode.window.activeTextEditor);
 f.vscode.window.activeTextEditor={document:f.document};listener(f.vscode.window.activeTextEditor);release();await pending;
 assert.equal(saves,0);assert.equal(f.state.active.size,0);assert.equal(f.errors.length,1);assert.equal(disposed,true);
});
test('a source identity change during the final restoration barrier prevents configuration',async t=>{
 const f=await admissionFixture(t,{buildTasks:{existingConfiguration:async()=>'/project/tasks.json'}});let release,entered,calls=0,opened=0;
 const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve);
 f.document.save=async()=>true;f.vscode.workspace.openTextDocument=async()=>{opened++;};
 f.vscode.commands.executeCommand=async()=>{if(++calls===3){entered();await gate;}return 1;};
 const pending=f.commands.get('ynx.cpp.configureBuildTasks')();await waiting;f.document.uri.fsPath=f.root+'/other.cpp';release();await pending;
 assert.equal(opened,0);assert.equal(f.state.active.size,0);assert.equal(f.errors.length,1);
});
test('a new plugin session preserves a lost original start until its restored end is reconciled',async t=>{
 require('reflect-metadata');const {TasksExtImpl}=require('@theia/plugin-ext/lib/plugin/tasks/tasks'),{Task,ProcessExecution,URI}=require('@theia/plugin-ext/lib/plugin/types-impl');
 const f=await admissionFixture(t,{buildTasks:{existingConfiguration:async()=>'/project/tasks.json',installedCompiler:async()=>({}),readGeneratedTasks:async()=>undefined}});f.folder.uri=URI.file(f.root);
 let dto,saves=0,notify;const unknown=new Promise(resolve=>notify=resolve),failure=Error('lost launch reply');
 const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(value){dto=value;throw failure;},$terminateTask(){assert.fail('must not kill');}})},{});
 ext.onDidEndTask(event=>require('../../../native/ynx-cpp/src/cpp-task-intent.cjs').createCppTaskIntent(f.env).finish(event.execution.task.definition.__ynxExecutionRequest));
 ext.fetchTasks=async()=>[new Task({type:'process'},f.folder,'User build','Workspace',new ProcessExecution('/usr/bin/true'),[])];
 f.vscode.tasks=ext;f.vscode.Task=Task;f.vscode.ProcessExecution=ProcessExecution;f.vscode.ProgressLocation={Notification:15};
 f.vscode.window.withProgress=(_options,action)=>action({},{isCancellationRequested:false,onCancellationRequested:()=>({dispose(){}})});
 f.vscode.window.showQuickPick=async items=>items[0];f.vscode.window.showErrorMessage=message=>{f.errors.push(message);if(/unknown/i.test(message))notify();};f.document.save=async()=>{saves++;return true;};
 const first=f.commands.get('ynx.cpp.runActive')();await unknown;assert.equal(saves,1);
 const next=f.register();await f.commands.get('ynx.cpp.runActive')();assert.equal(saves,1);assert.equal(next.active.size,0);assert.match(f.errors.at(-1),/unresolved/);
 assert.match(f.errors.at(-1),/lost launch reply/);assert.ok(f.errors.at(-1).includes(dto.__ynxExecutionRequest));
 const other={...dto,__ynxExecutionRequest:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'};await ext.$onDidStartTask({id:103,task:other},103);ext.$onDidEndTask(103);
 const {createCppTaskIntent}=require('../../../native/ynx-cpp/src/cpp-task-intent.cjs');assert.throws(()=>createCppTaskIntent(f.env).assertClear(),/unresolved/);
 await ext.$initLoadedTasks([{id:104,task:dto}]);ext.$onDidEndTask(104);await first;createCppTaskIntent(f.env).assertClear();
});
test('real backend task reconciles a lost plugin acknowledgement before a new session can configure',async t=>{
 require('reflect-metadata');const {TasksExtImpl}=require('@theia/plugin-ext/lib/plugin/tasks/tasks'),{Task,ProcessExecution,URI}=require('@theia/plugin-ext/lib/plugin/types-impl');
 const {TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{ProcessTask}=require('@theia/task/lib/node/process/process-task'),{ProcessTaskRunner}=require('@theia/task/lib/node/process/process-task-runner');
 const {spawn}=await import('node:child_process'),{readFile,access}=await import('node:fs/promises');
 const f=await admissionFixture(t,{buildTasks:{existingConfiguration:async()=>'/project/tasks.json',installedCompiler:async()=>({}),readGeneratedTasks:async()=>undefined}});f.folder.uri=URI.file(f.root);
 require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js').install(TaskServerImpl.prototype,{env:f.env});
 require('../../ynx-workbench/lib/cpp-task-supervision.js').install(ProcessTaskRunner.prototype,{env:f.env,node:process.execPath,script:require.resolve('../../ynx-workbench/lib/cpp-task-supervisor.cjs')});
 const source=await readFile(require.resolve('@theia/plugin-ext/lib/main/browser/tasks-main'),'utf8');
 const to=source.slice(source.indexOf('    toTaskConfiguration('),source.indexOf('    fromTaskConfiguration(')),from=source.slice(source.indexOf('    fromTaskConfiguration('),source.indexOf('    convertTaskPresentation(')),presentation=source.slice(source.indexOf('    convertTaskPresentation('),source.lastIndexOf('\n}'));
 const main=Function('revealKindMap','panelKindMap','return ({'+to.trim()+','+from.trim()+','+presentation.trim()+'})')(new Map([[1,'always'],['always',1]]),new Map([[1,'shared'],['shared',1]]));
 const logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl();server.logger=logger;server.taskManager=manager;
 let child,finish;const ended=new Promise(resolve=>finish=resolve);
 const resolver=new ProcessTaskRunner(),started=f.root+'/controlled-task-started';
 server.runnerRegistry={getRunner:()=>({run:async config=>{
  const wrapped=resolver.getResolvedCommand(config);child=spawn(wrapped.command,wrapped.args,{...wrapped.options,stdio:['ignore','pipe','pipe']});const listeners=new Set();
  const processHandle={id:77,pid:child.pid,outputStream:child.stdout,onClose:fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};},kill:()=>child.kill()};
  const task=new ProcessTask(manager,logger,{process:processHandle,config,command:'controlled child',context:'local',label:config.label});child.on('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});return task;
 }})};
 server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){finish();}}];
 const ext=new TasksExtImpl({getProxy:()=>({async $executeTask(dto){await server.run(main.toTaskConfiguration(dto),'local');throw Error('original acknowledgement lost');},$terminateTask(){assert.fail('unexpected termination');}})},{});
 ext.fetchTasks=async()=>[new Task({type:'process'},f.folder,'Project task','Workspace',new ProcessExecution(process.execPath,['-e',`require('node:fs').writeFileSync(${JSON.stringify(started)},'started');setTimeout(()=>{},30000)`],{cwd:f.root}),[])];
 f.vscode.tasks=ext;f.vscode.Task=Task;f.vscode.ProcessExecution=ProcessExecution;f.vscode.ProgressLocation={Notification:15};f.vscode.window.withProgress=(_o,action)=>action({},{isCancellationRequested:false,onCancellationRequested:()=>({dispose(){}})});f.vscode.window.showQuickPick=async items=>items[0];
 let notify,saves=0,shown=0;const unknown=new Promise(resolve=>notify=resolve);f.vscode.window.showErrorMessage=message=>{f.errors.push(message);if(/unknown/i.test(message))notify();};f.document.save=async()=>{saves++;return true;};
 f.vscode.workspace.openTextDocument=async()=>({});f.vscode.window.showTextDocument=async()=>{shown++;};f.register();
 void f.commands.get('ynx.cpp.runActive')();
 try {
  await unknown;assert.equal(saves,1);assert.ok(child&&child.exitCode===null);
  const deadline=Date.now()+5000;for(;;){try{await access(started);break;}catch(error){if(error.code!=='ENOENT'||Date.now()>deadline)throw error;await new Promise(resolve=>setTimeout(resolve,20));}}
  f.register();await f.commands.get('ynx.cpp.configureBuildTasks')();assert.equal(saves,1);assert.equal(shown,0);assert.match(f.errors.at(-1),/unresolved/);
  child.kill('SIGTERM');await ended;
  await f.commands.get('ynx.cpp.configureBuildTasks')();assert.equal(saves,2);assert.equal(shown,1);
 } finally { if(child&&child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await ended;}server.dispose(); }
});
