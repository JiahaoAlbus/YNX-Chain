import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir,rm,realpath,readFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
const {createEvmProject}=createRequire(import.meta.url)('./evm-project.cjs');
async function fixture(fn){
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-evm-'))), calls=[], subscriptions=[];
 const folder={uri:{scheme:'file',fsPath:root}};let onEnd;
 const document={uri:{scheme:'file',fsPath:join(root,'Counter.sol')},version:1,isDirty:false,save:async()=>true};await writeFile(document.uri.fsPath,'contract Counter {}');
 class ProcessExecution{constructor(command,args,options){Object.assign(this,{command,args,options});}}
 class Task{constructor(definition,scope,name,source,execution){Object.assign(this,{definition,scope,name,source,execution});}}
 const api={workspace:{workspaceFolders:[folder],isTrusted:true,textDocuments:[document],saveAll:async()=>true},window:{showQuickPick:async options=>options[0]},commands:{executeCommand:async(name,token)=>{if(name==='ynx.workbench.awaitTaskRestoration')return 1;assert.equal(name,'ynx.internal.evmTaskCancel');const execution=calls.find(value=>value.task.definition.ynxEvmRequest===token);assert.ok(execution);await execution.terminate();return{request:token,status:'requested'};}},ProcessExecution,Task,TaskRevealKind:{Always:1},TaskPanelKind:{Dedicated:2},tasks:{taskExecutions:[],onDidEndTask:fn=>{onEnd=fn;return{dispose(){}};},executeTask:async task=>{const execution={task,terminated:0,terminate(){this.terminated++;}};calls.push(execution);return execution;}}};
 const app=createEvmProject(api,{subscriptions},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root});
 async function hardhat(version='3.0.0'){await writeFile(join(root,'hardhat.config.ts'),'export default {};');const dir=join(root,'node_modules/hardhat');await mkdir(dir,{recursive:true});await writeFile(join(dir,'package.json'),JSON.stringify({name:'hardhat',version,bin:{hardhat:'cli.cjs'}}));await writeFile(join(dir,'cli.cjs'),'');}
 try{await fn({root,api,app,calls,document,hardhat,end:execution=>onEnd({execution}),dispose:()=>subscriptions.forEach(s=>s.dispose())});}finally{api.tasks.taskExecutions=[];app.cancel();await rm(root,{recursive:true,force:true});}
}
test('Foundry uses owned terminal task, offline flag, preserves configuration, allows repeat after exit',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'[profile.default]\n');await mkdir(join(f.root,'.vscode'));const file=join(f.root,'.vscode/tasks.json');await writeFile(file,'{"tasks":[]}');
 await f.app.build();assert.deepEqual(f.calls[0].task.execution.args,['build','--offline']);assert.equal(f.calls[0].task.execution.command,'forge');
 await assert.rejects(f.app.test(),/already running/);f.end(f.calls[0]);await f.app.test();assert.deepEqual(f.calls[1].task.execution.args,['test','--offline']);assert.equal(await readFile(file,'utf8'),'{"tasks":[]}');f.app.cancel();assert.equal(f.calls[1].terminated,1);
}));
test('Hardhat 2 compile and Hardhat 3 build use existing local package without npx/install',()=>fixture(async f=>{
 await f.hardhat('2.26.0');await f.app.build();assert.equal(f.calls[0].task.execution.command,process.execPath);assert.equal(f.calls[0].task.execution.args[1],'compile');f.end(f.calls[0]);
 await f.hardhat();await f.app.build();assert.equal(f.calls[1].task.execution.args[1],'build');f.end(f.calls[1]);await f.app.test();assert.equal(f.calls[2].task.execution.args[1],'test');
}));
test('early task exit cannot leave a permanent active task',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const execute=f.api.tasks.executeTask;f.api.tasks.executeTask=async task=>{const e=await execute(task);f.end(e);return e;};await f.app.build();await f.app.build();assert.equal(f.calls.length,2);
}));
test('existing same-project EVM execution prevents duplicate dispatch after extension reload',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const folder=f.api.workspace.workspaceFolders[0];
 const existing={task:{definition:{type:'ynx-evm'},source:'YNX',scope:folder},terminate(){throw Error('must not terminate an observed task');}};
 f.api.tasks.taskExecutions=[existing];await assert.rejects(f.app.build(),/existing EVM task/);assert.equal(f.calls.length,0);
 const other=await mkdtemp(join(tmpdir(),'ynx-evm-other-'));f.api.tasks.taskExecutions=[{task:{definition:{type:'ynx-evm'},source:'YNX',scope:{uri:{scheme:'file',fsPath:other}}}}];
 try {
 await f.app.build();assert.equal(f.calls.length,1);
 } finally {await rm(other,{recursive:true,force:true});}
}));
test('EVM stop after extension reload requests cancellation only through the original backend',()=>fixture(async f=>{
 const folder=f.api.workspace.workspaceFolders[0],token='11111111-2222-4333-8444-555555555555';let generic=0,calls=0;
 const existing={task:{definition:{type:'ynx-evm',ynxEvmRequest:token},source:'YNX',scope:folder},terminate(){generic++;}};f.api.tasks.taskExecutions=[existing];
 f.api.commands.executeCommand=async(name,value)=>{if(name==='ynx.workbench.awaitTaskRestoration')return 1;assert.equal(name,'ynx.internal.evmTaskCancel');assert.equal(value,token);calls++;return{request:token,status:'requested'};};
 const first=f.app.cancel(),second=f.app.cancel();assert.equal(await first,true);assert.equal(await second,true);assert.equal(calls,1);assert.equal(generic,0);
 f.api.tasks.taskExecutions=[];
}));
test('EVM stop after reload refuses an invalid original task identity',()=>fixture(async f=>{
 const folder=f.api.workspace.workspaceFolders[0];let calls=0;f.api.tasks.taskExecutions=[{task:{definition:{type:'ynx-evm',ynxEvmRequest:'invalid'},source:'YNX',scope:folder},terminate(){throw Error('must not terminate');}}];
 f.api.commands.executeCommand=async name=>{if(name==='ynx.workbench.awaitTaskRestoration')return 1;calls++;};
 await assert.rejects(f.app.cancel(),/original EVM task identity/i);assert.equal(calls,0);f.api.tasks.taskExecutions=[];
}));
test('EVM restored stop with a lost acknowledgement is never dispatched twice',()=>fixture(async f=>{
 const folder=f.api.workspace.workspaceFolders[0],token='11111111-2222-4333-8444-555555555555',failure=Error('stop receipt lost');let calls=0;
 f.api.tasks.taskExecutions=[{task:{definition:{type:'ynx-evm',ynxEvmRequest:token},source:'YNX',scope:folder},terminate(){throw Error('must not terminate');}}];
 f.api.commands.executeCommand=async name=>{if(name==='ynx.workbench.awaitTaskRestoration')return 1;calls++;throw failure;};
 await assert.rejects(f.app.cancel(),error=>error===failure);await assert.rejects(f.app.cancel(),error=>error===failure);assert.equal(calls,1);f.api.tasks.taskExecutions=[];
}));
test('EVM restored stop times out without redispatching its original request',()=>fixture(async f=>{
 const folder=f.api.workspace.workspaceFolders[0],token='11111111-2222-4333-8444-555555555555';let calls=0,reply;
 f.api.tasks.taskExecutions=[{task:{definition:{type:'ynx-evm',ynxEvmRequest:token},source:'YNX',scope:folder},terminate(){throw Error('must not terminate');}}];
 f.api.commands.executeCommand=name=>name==='ynx.workbench.awaitTaskRestoration'?Promise.resolve(1):(calls++,new Promise(resolve=>reply=resolve));
 try{await assert.rejects(f.app.cancel(),/acknowledgement is unavailable/);await assert.rejects(f.app.cancel(),/acknowledgement is unavailable/);assert.equal(calls,1);reply({request:token,status:'requested'});}
 finally{reply?.({request:token,status:'requested'});f.api.tasks.taskExecutions=[];}
}));
test('EVM waits for the original task restoration before saving or dispatching',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');let reply,entered,saves=0;const ready=new Promise(resolve=>entered=resolve);
 f.api.tasks.taskExecutions=[];f.api.commands={executeCommand:()=>{entered();return new Promise(resolve=>reply=resolve);}};f.document.save=async()=>{saves++;return true;};
 const pending=f.app.build();await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('restoration barrier was not reached')),200))]);assert.equal(saves,0);assert.equal(f.calls.length,0);
 f.api.commands.executeCommand=async()=>1;reply(1);await pending;assert.equal(saves,1);assert.equal(f.calls.length,1);
}));
test('EVM cannot start on an unavailable restoration snapshot',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');f.api.commands={executeCommand:async()=>1};delete f.api.tasks.taskExecutions;
 await assert.rejects(f.app.build(),/task restoration|task snapshot/i);await assert.rejects(f.app.cancel(),/task snapshot/i);assert.equal(f.calls.length,0);
}));
test('a malformed restored EVM execution cannot be treated as an empty snapshot',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');f.api.tasks.taskExecutions=[{task:{definition:{type:'ynx-evm'},source:'YNX'}}];
 await assert.rejects(f.app.build(),/task snapshot/i);assert.equal(f.calls.length,0);
}));
test('restored EVM scope aliasing the current project prevents another dispatch',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const outside=await mkdtemp(join(tmpdir(),'ynx-evm-alias-')),alias=join(outside,'project');
 try{await symlink(f.root,alias);f.api.tasks.taskExecutions=[{task:{definition:{type:'ynx-evm'},source:'YNX',scope:{uri:{scheme:'file',fsPath:alias}}}}];
  await assert.rejects(f.app.build(),/existing EVM task/);assert.equal(f.calls.length,0);
 }finally{await rm(outside,{recursive:true,force:true});}
}));
test('EVM refuses dispatch when the task restoration generation changes',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');f.api.tasks.taskExecutions=[];let reads=0;f.api.commands={executeCommand:async()=>++reads};
 await assert.rejects(f.app.build(),/task restoration.*changed/i);assert.equal(f.calls.length,0);
}));
test('cancelled EVM restoration cannot reuse its late acknowledgement',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const replies=[];let saves=0;
 f.api.commands.executeCommand=()=>new Promise(resolve=>replies.push(resolve));f.document.save=async()=>{saves++;return true;};
 const first=f.app.build();while(replies.length<1)await new Promise(resolve=>setImmediate(resolve));f.app.cancel();await assert.rejects(first,/cancelled/);
 const second=f.app.build();while(replies.length<2)await new Promise(resolve=>setImmediate(resolve));replies[0](1);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(saves,0);assert.equal(f.calls.length,0);f.api.commands.executeCommand=async()=>1;replies[1](1);await second;assert.equal(saves,1);assert.equal(f.calls.length,1);
}));
test('EVM task appearing during project save prevents a second dispatch',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const folder=f.api.workspace.workspaceFolders[0];
 f.document.save=async()=>{f.api.tasks.taskExecutions=[{task:{definition:{type:'ynx-evm'},source:'YNX',scope:folder}}];return true;};
 await assert.rejects(f.app.build(),/existing EVM task/);assert.equal(f.calls.length,0);
}));
test('cancel during execute terminates only late owned result, then retry works',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const execute=f.api.tasks.executeTask;let resolve;
 f.api.tasks.executeTask=async task=>{const e=await execute(task);return new Promise(r=>resolve=()=>r(e));};const pending=f.app.build();while(!resolve)await new Promise(r=>setImmediate(r));f.app.cancel();resolve();await pending;assert.equal(f.calls[0].terminated,1);f.api.tasks.executeTask=execute;await assert.rejects(f.app.build(),/already running/);f.end(f.calls[0]);await f.app.build();assert.equal(f.calls.length,2);
}));
for(const mismatch of ['request','scope','command','arguments','action'])test('EVM rejects a mismatched '+mismatch+' launch receipt without terminating it',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const execute=f.api.tasks.executeTask;let returned;
 f.api.tasks.executeTask=async task=>{returned=await execute(task);const copy={...task,definition:{...task.definition},execution:{...task.execution,options:{...task.execution.options}}};
  if(mismatch==='request')copy.definition.ynxEvmRequest='another-request';
  if(mismatch==='scope')copy.scope={uri:{scheme:'file',fsPath:join(f.root,'other')}};
  if(mismatch==='command')copy.execution.command='other';
  if(mismatch==='arguments')copy.execution.args=['test'];
  if(mismatch==='action')copy.definition.action='test';returned.task=copy;return returned;};
 await assert.rejects(f.app.build(),/receipt.*match/i);assert.equal(returned.terminated,0);await assert.rejects(f.app.build(),/unresolved/i);
}));
test('cancellation cannot terminate a late mismatched EVM receipt',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');let reply,returned;const execute=f.api.tasks.executeTask;
 f.api.tasks.executeTask=async task=>{returned=await execute(task);returned.task={...task,definition:{...task.definition,ynxEvmRequest:'other'}};return new Promise(resolve=>reply=()=>resolve(returned));};
 const running=f.app.build();while(!reply)await new Promise(resolve=>setImmediate(resolve));f.app.cancel();reply();
 await assert.rejects(running,/receipt.*match/i);assert.equal(returned.terminated,0);await assert.rejects(f.app.build(),/unresolved/i);
}));
test('trust revoked while task starts terminates the owned execution',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const execute=f.api.tasks.executeTask;f.api.tasks.executeTask=async task=>{const e=await execute(task);f.api.workspace.isTrusted=false;return e;};await assert.rejects(f.app.build(),/trusted/);assert.equal(f.calls[0].terminated,1);
}));
test('missing project, missing package, rejected save and trust do not launch tasks',()=>fixture(async f=>{
 await assert.rejects(f.app.build(),/No Foundry/);await writeFile(join(f.root,'hardhat.config.js'),'');await assert.rejects(f.app.build(),/not installed/);await writeFile(join(f.root,'foundry.toml'),'');f.document.save=async()=>false;await assert.rejects(f.app.build(),/Save/);f.api.workspace.isTrusted=false;await assert.rejects(f.app.build(),/trusted/);assert.equal(f.calls.length,0);
}));
test('Hardhat executable symlink outside project is refused',()=>fixture(async f=>{
 await f.hardhat();const cli=join(f.root,'node_modules/hardhat/cli.cjs');await rm(cli);await symlink(process.execPath,cli);await assert.rejects(f.app.build(),/outside its package/);assert.equal(f.calls.length,0);
}));

test('Stop waits for matching end; unrelated end cannot unlock the project',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');await f.app.build();f.app.cancel();f.app.cancel();assert.equal(f.calls[0].terminated,1);await assert.rejects(f.app.test(),/already running/);f.end({terminate(){}});await assert.rejects(f.app.build(),/already running/);f.end(f.calls[0]);await f.app.test();assert.equal(f.calls.length,2);
}));

test('EVM termination failures retain the original task and warn without retry',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const warnings=[];f.api.window.showWarningMessage=message=>warnings.push(message);
 for(const mode of ['throw','reject']){
  await f.app.build();const original=f.calls.at(-1),failure=Error('termination failed');let attempts=0;
  original.terminate=()=>{attempts++;if(mode==='throw')throw failure;return Promise.reject(failure);};
  f.app.cancel();f.app.cancel();await new Promise(r=>setImmediate(r));assert.equal(attempts,1);assert.match(warnings.at(-1),/not confirmed/);
  await assert.rejects(f.app.build(),error=>/already running/.test(error.message)&&error.cause===failure);f.end(original);
 }
 await f.app.build();assert.equal(f.calls.length,3);
}));

test('late EVM termination failure does not warn about a replacement task',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const warnings=[];f.api.window.showWarningMessage=message=>warnings.push(message);
 await f.app.build();const original=f.calls[0];let reject;original.terminate=()=>new Promise((_,fail)=>reject=fail);f.app.cancel();f.end(original);await f.app.build();
 reject(Error('late failure'));await new Promise(r=>setImmediate(r));assert.deepEqual(warnings,[]);await assert.rejects(f.app.build(),/already running/);assert.equal(f.calls[1].terminated,0);
}));

test('EVM saves only the admitted project and does not use the global save gate',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const saved=[];f.document.save=async()=>{saved.push('project');return true;};
 f.api.workspace.textDocuments.push({uri:{scheme:'file',fsPath:join(f.root,'..','foreign.sol')},save:async()=>{saved.push('foreign');return false;}});
 f.api.workspace.saveAll=async()=>{saved.push('global');return false;};await f.app.build();assert.deepEqual(saved,['project']);assert.equal(f.calls.length,1);
}));

test('EVM cancellation retires a pending save before its reply and permits retry',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');let reply,result;const save=()=>new Promise(resolve=>reply=resolve);f.document.save=save;f.api.workspace.saveAll=save;
 const pending=f.app.build().then(()=>{result='unexpected';},e=>{result=e.message;});while(!reply)await new Promise(r=>setImmediate(r));f.app.cancel();
 try{await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));assert.match(result||'',/cancelled/);
  f.document.save=async()=>false;f.api.workspace.saveAll=async()=>false;await assert.rejects(f.app.build(),/Save/);reply(true);await pending;assert.equal(f.calls.length,0);
 }finally{reply(false);await pending;}
}));

test('EVM disposal retires the save request without awaiting its late reply',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');let reply;f.document.save=()=>new Promise(resolve=>reply=resolve);
 const pending=f.app.build().then(()=> 'unexpected',e=>e.message);while(!reply)await new Promise(r=>setImmediate(r));f.dispose();assert.match(await pending,/cancelled/);
 reply(true);await new Promise(r=>setImmediate(r));assert.equal(f.calls.length,0);
}));

test('EVM preserves the original save failure and permits a normal retry',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const failure=Object.assign(Error('document RPC failed'),{code:'ENOENT'});f.document.save=async()=>{throw failure;};
 await assert.rejects(f.app.build(),e=>e===failure);assert.equal(f.calls.length,0);f.document.save=async()=>true;await f.app.build();assert.equal(f.calls.length,1);
}));

test('EVM closed, dirty or moved documents cannot launch a build after saving',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const original=f.document.uri.fsPath;
 for(const state of ['closed','dirty','moved']){
  f.document.isClosed=false;f.document.isDirty=false;f.document.uri.fsPath=original;
  f.document.save=async()=>{f.document.isClosed=state==='closed';f.document.isDirty=state==='dirty';if(state==='moved')f.document.uri.fsPath=join(f.root,'Other.sol');return true;};
  await assert.rejects(f.app.build(),/files changed after saving/);assert.equal(f.calls.length,0);
 }
 f.document.isClosed=false;f.document.isDirty=false;f.document.uri.fsPath=original;f.document.save=async()=>true;await f.app.build();assert.equal(f.calls.length,1);
}));

test('EVM late cancelled save cannot release or terminate a newer owned build',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');let reply;f.document.save=()=>new Promise(resolve=>reply=resolve);const first=f.app.build().then(()=> 'unexpected',e=>e.message);
 while(!reply)await new Promise(r=>setImmediate(r));f.app.cancel();assert.match(await first,/cancelled/);f.document.save=async()=>true;await f.app.build();const newer=f.calls[0];
 reply(true);await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));assert.equal(f.calls.length,1);assert.equal(newer.terminated,0);await assert.rejects(f.app.build(),/already running/);
 f.app.cancel();assert.equal(newer.terminated,1);await assert.rejects(f.app.build(),/already running/);f.end(newer);await f.app.build();assert.equal(f.calls.length,2);
}));

test('EVM changed saved source during a later configuration save never launches',()=>fixture(async f=>{
 const config=join(f.root,'foundry.toml');await writeFile(config,'');f.api.workspace.textDocuments.push({uri:{scheme:'file',fsPath:config},version:1,isDirty:false,save:async()=>{f.document.version++;return true;}});
 await assert.rejects(f.app.build(),/files changed after saving/);assert.equal(f.calls.length,0);
}));
test('EVM dirty project source opened during saving prevents a stale build',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const added={uri:{scheme:'file',fsPath:join(f.root,'Opened.sol')},version:1,isDirty:true};
 f.document.save=async()=>{f.api.workspace.textDocuments.push(added);return true;};
 await assert.rejects(f.app.build(),/files changed after saving/);assert.equal(f.calls.length,0);
}));
test('EVM source opened after saving and changed before dispatch prevents a stale build',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');let opened,disposed=0;
 f.api.workspace.onDidOpenTextDocument=listener=>{opened=listener;return{dispose(){disposed++;}};};
 const Base=f.api.ProcessExecution;f.api.ProcessExecution=class extends Base{constructor(...args){super(...args);const doc={uri:{scheme:'file',fsPath:join(f.root,'Later.sol')},version:1,isDirty:false};opened(doc);doc.version++;doc.isDirty=true;}};
 await assert.rejects(f.app.build(),/files changed after saving/);assert.equal(f.calls.length,0);assert.equal(disposed,1);
}));
test('new clean project input and dirty unrelated documents do not block EVM build',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');
 f.document.save=async()=>{f.api.workspace.textDocuments.push({uri:{scheme:'file',fsPath:join(f.root,'Fresh.sol')},version:1,isDirty:false},{uri:{scheme:'file',fsPath:join(f.root,'notes.txt')},version:1,isDirty:true},{uri:{scheme:'file',fsPath:join(f.root,'..','other.sol')},version:1,isDirty:true});return true;};
 await f.app.build();assert.equal(f.calls.length,1);
}));

test('EVM trust loss or a project switch during saving refuses continuation',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const folders=f.api.workspace.workspaceFolders;
 f.document.save=async()=>{f.api.workspace.isTrusted=false;return true;};await assert.rejects(f.app.build(),/trusted/);assert.equal(f.calls.length,0);
 f.api.workspace.isTrusted=true;f.document.save=async()=>{f.api.workspace.workspaceFolders=[];return true;};await assert.rejects(f.app.build(),/project changed/);assert.equal(f.calls.length,0);
 f.api.workspace.workspaceFolders=folders;f.document.save=async()=>true;await f.app.build();assert.equal(f.calls.length,1);
}));

test('EVM refuses a linked foreign document before saving its contents',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const outside=await mkdtemp(join(tmpdir(),'ynx-evm-foreign-'));try{
  const target=join(outside,'secret.sol'),linked=join(f.root,'linked.sol');await writeFile(target,'untouched');await symlink(target,linked);let saves=0;
  f.api.workspace.textDocuments.push({uri:{scheme:'file',fsPath:linked},version:1,isDirty:true,save:async()=>{saves++;return true;}});
  await assert.rejects(f.app.build(),/outside this project/);assert.equal(saves,0);assert.equal(f.calls.length,0);assert.equal(await readFile(target,'utf8'),'untouched');
 }finally{await rm(outside,{recursive:true,force:true});}
}));

test('EVM cancellation before queued project saving prevents the save RPC',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');let saves=0;f.document.save=async()=>{saves++;return true;};const pending=f.app.build();f.app.cancel();
 await assert.rejects(pending,/cancelled/);assert.equal(saves,0);assert.equal(f.calls.length,0);
}));

test('EVM lost launch receipt is not resolved by a token-matching end alone',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const execute=f.api.tasks.executeTask;const failure=Error('task receipt lost');let original;
 f.api.tasks.executeTask=async task=>{original=await execute(task);throw failure;};
 await assert.rejects(f.app.build(),error=>error===failure);f.api.tasks.executeTask=execute;
 await assert.rejects(f.app.build(),error=>/start is unresolved/.test(error.message) && error.cause===failure);f.end({task:{definition:{ynxEvmRequest:'unrelated'}}});
 await assert.rejects(f.app.build(),/already running/);f.end(original);await assert.rejects(f.app.build(),/already running/);assert.equal(f.calls.length,1);
}));

test('EVM end before a lost launch receipt is not independent execution proof',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const execute=f.api.tasks.executeTask;const failure=Error('task receipt lost');
 f.api.tasks.executeTask=async task=>{const original=await execute(task);f.end(original);throw failure;};
 await assert.rejects(f.app.build(),error=>error===failure);f.api.tasks.executeTask=execute;await assert.rejects(f.app.build(),/already running/);assert.equal(f.calls.length,1);
}));

test('EVM missing launch receipt remains pending across cancellation',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const execute=f.api.tasks.executeTask;let original;
 f.api.tasks.executeTask=async task=>{original=await execute(task);return undefined;};
 await assert.rejects(f.app.build(),/receipt is unavailable/);f.api.tasks.executeTask=execute;f.app.cancel();
 await assert.rejects(f.app.test(),/already running/);assert.equal(original.terminated,0);f.end(original);await assert.rejects(f.app.test(),/already running/);assert.equal(f.calls.length,1);
}));

test('EVM lost receipt resolves only with backend proof for the original request',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');const execute=f.api.tasks.executeTask;let original,proof;
 f.api.commands={executeCommand:async (name,token)=>{if(name==='ynx.workbench.awaitTaskRestoration')return 1;assert.equal(name,'ynx.internal.evmTaskWitness');return proof?.(token) ?? {request:token,status:'unknown'};}};
 f.api.tasks.executeTask=async task=>{original=await execute(task);throw Error('receipt lost');};
 await assert.rejects(f.app.build(),/receipt lost/);f.api.tasks.executeTask=execute;await new Promise(r=>setImmediate(r));
 proof=()=>({request:'other',status:'ended',taskId:4});f.end(original);await new Promise(r=>setImmediate(r));await assert.rejects(f.app.build(),/already running/);
 await new Promise(r=>setImmediate(r));proof=token=>({request:token,status:'ended',taskId:4});f.end(original);await new Promise(r=>setImmediate(r));await f.app.build();assert.equal(f.calls.length,2);
}));
test('EVM backend pre-dispatch busy proof permits a later fresh attempt',()=>fixture(async f=>{
 await writeFile(join(f.root,'foundry.toml'),'');let attempts=0;
 f.api.commands.executeCommand=async(name,token)=>name==='ynx.workbench.awaitTaskRestoration'?1:{request:token,status:'not-started',reason:'busy'};
 f.api.tasks.executeTask=async task=>{if(++attempts===1)throw Error('backend busy');const execution={task,terminate(){}};f.calls.push(execution);return execution;};
 await assert.rejects(f.app.build(),/backend busy/);await new Promise(resolve=>setImmediate(resolve));await f.app.build();assert.equal(attempts,2);
}));
