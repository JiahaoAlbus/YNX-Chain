import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
const require=createRequire(import.meta.url);
const {createTsOperationJournal}=require('./ts-operation-journal.cjs');
const {createTsOperationRecovery}=require('./ts-operation-recovery.cjs');
const skip=process.platform==='win32'?'Windows requires the protected host storage owner.':false;

test('an exact live backend witness is shown without presenting it as durable recovery',async()=>{
 const root='/project',projectId=randomUUID(),request=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}};let message='',calls=0;
 const api={workspace:{isTrusted:true,workspaceFolders:[folder]},commands:{async executeCommand(name,id){calls++;assert.equal(name,'ynx.internal.tsTaskWitness');assert.equal(id,request);return {request:id,status:'running',taskId:12};}},window:{showInformationMessage(value){message=value;}}};
 const recovery=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({readRequest:()=>({state:'no_record'})})});
 assert.equal((await recovery.inspect(request)).state,'no_record');assert.equal(calls,1);assert.match(message,/running/i);assert.match(message,/not.*durable/i);assert.match(message,new RegExp(request));recovery.dispose();
});
test('inspection displays the exact backend pre-dispatch refusal without claiming durable recovery',async()=>{
 const root='/project',projectId=randomUUID(),request=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}};let message='';
 const witness=require('../../../runtime/ynx-workbench/lib/ts-task-witness').createTsTaskWitness(env),{pathToFileURL}=require('node:url');
 assert.throws(()=>witness.admit({type:'ynx-typescript',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxTsRequest:request,options:{env:{YNX_WORKSPACE_MODE:'foreign'}}}),/execution environment/i);
 const api={workspace:{isTrusted:true,workspaceFolders:[folder]},commands:{async executeCommand(_name,id){return witness.query(id);}},window:{showInformationMessage(value){message=value;}}};
 const recovery=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({readRequest:()=>({state:'no_record'})})});
 assert.equal((await recovery.inspect(request)).state,'no_record');assert.match(message,/not started/i);assert.match(message,/not.*durable/i);assert.match(message,/retained/i);recovery.dispose();
 const translations=require('../l10n/bundle.l10n.zh-cn.json'),chinese=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({readRequest:()=>({state:'no_record'})}),translate:(text,...args)=>(translations[text]||text).replace(/\{(\d+)\}/g,(_match,index)=>args[index]??'')});
 await chinese.inspect(request);assert.match(message,/任务未启动/);assert.match(message,/不是持久恢复记录/);assert.match(message,/输出已保留/);chinese.dispose();
});
test('foreign, unknown, malformed or unavailable live witnesses remain unknown',async()=>{
 const root='/project',projectId=randomUUID(),request=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}};let message='',response;
 const api={workspace:{isTrusted:true,workspaceFolders:[folder]},commands:{async executeCommand(){if(response instanceof Error)throw response;return response;}},window:{showInformationMessage(value){message=value;}}};
 const recovery=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({readRequest:()=>({state:'no_record'})})});
 for(response of [{request:randomUUID(),status:'running',taskId:1},{request,status:'unknown'},{request,status:'ended',taskId:-1},{request:randomUUID(),status:'not-started',reason:'invalid-execution'},{request,status:'not-started',reason:'busy'},new Error('backend unavailable')]){await recovery.inspect(request);assert.match(message,/does not establish/i);}
 response={request,status:'ended',taskId:5};await recovery.inspect(request);assert.match(message,/ended/i);assert.match(message,/not.*durable/i);assert.match(message,/output remain unconfirmed/i);recovery.dispose();
});
test('project change during live witness lookup never displays the old project',async()=>{
 const root='/project',projectId=randomUUID(),request=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}};let change,release,entered,shown=0;
 const ready=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve),api={workspace:{isTrusted:true,workspaceFolders:[folder],onDidChangeWorkspaceFolders(fn){change=fn;return{dispose(){}};}},commands:{async executeCommand(){entered();await gate;return{request,status:'running',taskId:1};}},window:{showInformationMessage(){shown++;}}};
 const recovery=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({readRequest:()=>({state:'no_record'})})}),pending=recovery.inspect(request);await ready;api.workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:'/other'}}];change();await assert.rejects(pending,/original trusted local project/i);release();assert.equal(shown,0);recovery.dispose();
});
test('recovery reads the actual backend witness and treats a restarted backend as unknown',async()=>{
 const root='/project',projectId=randomUUID(),request=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}};
 const {createTsTaskWitness}=require('../../../runtime/ynx-workbench/lib/ts-task-witness'),{pathToFileURL}=require('node:url');let witness=createTsTaskWitness(env),message='';
 const config=witness.admit({type:'ynx-typescript',_source:'YNX',_scope:pathToFileURL(root).toString(),ynxTsRequest:request}),task={id:17,options:{config}},server={taskManager:{get:id=>id===17?task:undefined}};witness.observe({taskId:17},task,false,server);
 const api={workspace:{isTrusted:true,workspaceFolders:[folder]},commands:{async executeCommand(_name,id){return witness.query(id);}},window:{showInformationMessage(value){message=value;}}};
 const recovery=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({readRequest:()=>({state:'no_record'})})});await recovery.inspect(request);assert.match(message,/running/i);assert.match(message,/not.*durable/i);
 witness=createTsTaskWitness(env);await recovery.inspect(request);assert.match(message,/does not establish/i);recovery.dispose();
});
test('a stalled backend witness leaves the operation unknown without blocking inspection',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const root='/project',projectId=randomUUID(),request=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}};let message='',queried=false;
 const api={workspace:{isTrusted:true,workspaceFolders:[folder]},commands:{executeCommand(){queried=true;return new Promise(()=>{});}},window:{showInformationMessage(value){message=value;}}};
 const recovery=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({readRequest:()=>({state:'no_record'})})}),pending=recovery.inspect(request);await new Promise(resolve=>setImmediate(resolve));assert.equal(queried,true);t.mock.timers.tick(2000);
 assert.equal((await pending).state,'no_record');assert.match(message,/does not establish/i);recovery.dispose();
});

test('the command reads the exact original operation without changing its records or output',{skip},async()=>{
 const base=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'ynx-ts-inspect-'))),workspace=path.join(base,'workspace'),profile=path.join(base,'profile'),projectId=randomUUID();
 try {
  await fs.mkdir(workspace,{mode:0o700});await fs.mkdir(profile,{mode:0o700});await fs.writeFile(path.join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});
  const source=path.join(workspace,'main.ts'),output=await fs.mkdtemp(path.join(workspace,'.ynx-ts-run-'));await fs.writeFile(source,'let value=42;');await fs.writeFile(path.join(output,'evidence'),'retained');
  const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile},journal=createTsOperationJournal(env),request=randomUUID();journal.prepare(request,output,source);
  const folder={uri:{scheme:'file',fsPath:workspace}},messages=[];let input=request,shown;
  const api={workspace:{isTrusted:true,workspaceFolders:[folder]},window:{showInputBox:async options=>{shown=options;return input;},showInformationMessage(message){messages.push(message);return new Promise(()=>{});}}};
  const recovery=createTsOperationRecovery(api,env,{platform:'darwin'}),active=path.join(profile,'ynx-ts-operations-v1','active'),before=await fs.readFile(path.join(active,'intent.json'));
  assert.equal((await recovery.inspect()).state,'unknown');assert.equal(shown.value,request);assert.match(messages.at(-1),/unresolved/);assert.match(messages.at(-1),new RegExp(request));
  input=randomUUID();assert.equal((await recovery.inspect()).state,'no_record');assert.match(messages.at(-1),/does not establish/);
  const claimed=journal.claim(request),child=spawn(process.execPath,['-e','process.exitCode=0'],{stdio:'ignore'}),[code,signal]=await once(child,'exit');journal.recordObservedExit(request,claimed.capability,code,signal);
  assert.equal((await recovery.inspect(request)).state,'exited');assert.match(messages.at(-1),/exited \(0\)/);assert.deepEqual(await fs.readFile(path.join(active,'intent.json')),before);assert.equal(await fs.readFile(path.join(output,'evidence'),'utf8'),'retained');
  journal.archiveExited(request);assert.equal((await recovery.inspect(request)).state,'exited');assert.deepEqual(await fs.readFile(path.join(profile,'ynx-ts-operations-v1','completed',request,'original','intent.json')),before);assert.equal(await fs.readFile(path.join(output,'evidence'),'utf8'),'retained');
  input=request;assert.equal((await recovery.inspect()).state,'exited');assert.equal(shown.value,undefined);assert.match(messages.at(-1),new RegExp(request));
 } finally {await fs.rm(base,{recursive:true,force:true});}
});

test('project changes and unsupported Windows never query a task record',async()=>{
 const root='/project',projectId=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}};let reads=0,answer;
 const api={workspace:{isTrusted:true,workspaceFolders:[folder]},window:{showInputBox:()=>new Promise(resolve=>answer=resolve),showInformationMessage(){}}};
 const options={platform:'darwin',journalFactory:()=>({read(){return{state:'no_record'};},readRequest(){reads++;return{state:'no_record'};}})},recovery=createTsOperationRecovery(api,env,options),pending=recovery.inspect();
 api.workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:'/other'}}];answer(randomUUID());await assert.rejects(pending,/original trusted local project/);assert.equal(reads,0);
 api.workspace.workspaceFolders=[folder];await assert.rejects(recovery.inspect('not-a-uuid'),/operation ID/);assert.equal(reads,0);
 const pendingProfile=recovery.inspect();env.YNX_LOCAL_PROFILE='/other-profile';answer(randomUUID());await assert.rejects(pendingProfile,/original trusted local project/);assert.equal(reads,0);env.YNX_LOCAL_PROFILE='/profile';
 await assert.rejects(createTsOperationRecovery(api,env,{...options,platform:'win32'}).inspect(randomUUID()),/not available yet/);assert.equal(reads,0);
});
test('switching away and back while entering an operation ID never queries the old project',async()=>{
 const root='/project',projectId=randomUUID(),request=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}};let reads=0,answer,changed,disposals=0;
 const api={workspace:{isTrusted:true,workspaceFolders:[folder],onDidChangeWorkspaceFolders(fn){changed=fn;return{dispose(){disposals++;}};}},window:{showInputBox:()=>new Promise(resolve=>answer=resolve),showInformationMessage(){}}};
 const recovery=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({read:()=>({state:'no_record'}),readRequest(){reads++;return{state:'no_record'};}})}),pending=recovery.inspect();
 api.workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:'/other'}}];changed({});api.workspace.workspaceFolders=[folder];changed({});answer(request);
 await assert.rejects(pending,/original trusted local project/i);assert.equal(reads,0);assert.equal(disposals,1);
});
test('project switch cancels a pending operation prompt without waiting for a late reply',async()=>{
 const root='/project',projectId=randomUUID(),request=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}};let reads=0,answer,changed,cancelled=0,disposed=0,receivedToken;
 const token={};const api={CancellationTokenSource:class{constructor(){this.token=token;}cancel(){cancelled++;}dispose(){disposed++;}},workspace:{isTrusted:true,workspaceFolders:[folder],onDidChangeWorkspaceFolders(fn){changed=fn;return{dispose(){disposed++;}};}},window:{showInputBox:(_options,value)=>{receivedToken=value;return new Promise(resolve=>answer=resolve);},showInformationMessage(){}}};
 const recovery=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({read:()=>({state:'no_record'}),readRequest(){reads++;return{state:'no_record'};}})}),pending=recovery.inspect();
 assert.equal(receivedToken,token);api.workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:'/other'}}];changed({});await assert.rejects(pending,/original trusted local project/i);
 assert.equal(cancelled,1);assert.equal(disposed,2);answer(request);await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,0);
});
test('recovery releases the project listener after success and prompt cancellation',async()=>{
 const root='/project',projectId=randomUUID(),request=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}};let disposed=0,reads=0;
 const api={workspace:{isTrusted:true,workspaceFolders:[folder],onDidChangeWorkspaceFolders(){return{dispose(){disposed++;}};}},window:{showInputBox:async()=>undefined,showInformationMessage(){}}};
 const recovery=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({read:()=>({state:'no_record'}),readRequest(){reads++;return{state:'no_record'};}})});
 assert.equal((await recovery.inspect(request)).state,'no_record');assert.equal(await recovery.inspect(),undefined);assert.equal(reads,1);assert.equal(disposed,2);
});
test('the recovery command can read an original exit while the workspace is temporarily unavailable',{skip},async()=>{
 const base=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'ynx-ts-unavailable-inspect-'))),workspace=path.join(base,'workspace'),profile=path.join(base,'profile'),projectId=randomUUID(),moved=workspace+'-held';let renamed=false;
 try {
  await fs.mkdir(workspace,{mode:0o700});await fs.mkdir(profile,{mode:0o700});await fs.writeFile(path.join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});
  const source=path.join(workspace,'main.ts'),output=await fs.mkdtemp(path.join(workspace,'.ynx-ts-run-'));await fs.writeFile(source,'let value=42;');await fs.writeFile(path.join(output,'evidence'),'retained');
  const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile},journal=createTsOperationJournal(env),request=randomUUID();journal.prepare(request,output,source);const owner=journal.claim(request);
  await fs.rename(workspace,moved);renamed=true;journal.recordObservedExit(request,owner.capability,7,null);
  const folder={uri:{scheme:'file',fsPath:workspace}},messages=[],api={workspace:{isTrusted:true,workspaceFolders:[folder]},window:{showInformationMessage(value){messages.push(value);}}};
  const result=await createTsOperationRecovery(api,env,{platform:'darwin'}).inspect(request);
  assert.equal(result.state,'exited');assert.equal(result.end.code,7);assert.equal(result.outputState,'unknown');assert.equal(result.outputError,'WORKSPACE_UNAVAILABLE');
  assert.match(messages.at(-1),/exited \(7\).*unknown \(WORKSPACE_UNAVAILABLE\)/);assert.equal(await fs.readFile(path.join(moved,path.basename(output),'evidence'),'utf8'),'retained');
  assert.equal((await createTsOperationRecovery(api,env,{platform:'darwin'}).inspect(randomUUID())).state,'no_record');assert.match(messages.at(-1),/does not establish/);
  const bindingFile=path.join(profile,'ynx-local-project.json'),binding=await fs.readFile(bindingFile,'utf8');
  try {await fs.writeFile(bindingFile,JSON.stringify({...JSON.parse(binding),projectId:randomUUID()}));await assert.rejects(createTsOperationRecovery(api,env,{platform:'darwin'}).inspect(request),/binding changed/);} finally {await fs.writeFile(bindingFile,binding);}
  assert.throws(()=>journal.archiveExited(request),/ENOENT/);await fs.rename(moved,workspace);renamed=false;assert.equal(journal.readRequest(request).outputState,'same');
 } finally {if(renamed)await fs.rename(moved,workspace);await fs.rm(base,{recursive:true,force:true});}
});
test('recovery reports a proven exit separately from an inaccessible output',async()=>{
 const root='/project',projectId=randomUUID(),request=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}};let message;
 const api={workspace:{isTrusted:true,workspaceFolders:[folder]},window:{showInformationMessage(value){message=value;}}};
 const record={state:'exited',intent:{request},end:{code:7,signal:null},outputState:'unknown',outputError:'EACCES'};
 const result=await createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({readRequest:()=>record})}).inspect(request);
 assert.equal(result,record);assert.match(message,/exited \(7\)/);assert.match(message,/unknown \(EACCES\)/);assert.match(message,/No output was removed/);
});
test('completed or truncated original compiler output is shown without changing the original record',async()=>{
 for(const logStatus of ['complete','truncated']){
  const root='/project',projectId=randomUUID(),request=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}},record={state:'exited',intent:{request},end:{code:0,signal:null,log:{status:logStatus,bytes:logStatus==='truncated'?8*1024*1024:16,sha256:'a'.repeat(64)}},outputState:'same'};let content='',shown=0,disposed=0,reads=0;
  const api={workspace:{isTrusted:true,workspaceFolders:[folder]},window:{showInformationMessage(){},createOutputChannel(){return{clear(){content='';},append(text){content+=text;},show(preserveFocus){assert.equal(preserveFocus,true);shown++;},dispose(){disposed++;}};}}};
  const recovery=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({readRequest:()=>record}),readCompilerLog:async intent=>{reads++;assert.equal(intent,record.intent);return{status:'available',text:'compiler output\n'};}});
  assert.equal(await recovery.inspect(request),record);assert.equal(reads,1);assert.equal(shown,1);assert.match(content,/compiler output/);assert.equal(/truncated/.test(content),logStatus==='truncated');recovery.dispose();assert.equal(disposed,1);
 }
});
test('recovery reports omitted live output even when the original log is unavailable',async()=>{
 const root='/project',projectId=randomUUID(),request=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}};let message='';
 const api={workspace:{isTrusted:true,workspaceFolders:[folder]},window:{showInformationMessage(value){message=value;}}};
 const record={state:'exited',intent:{request},end:{code:0,signal:null,log:{status:'unavailable'},liveOutputOmitted:true},outputState:'same'};
 const recovery=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({readRequest:()=>record})});await recovery.inspect(request);
 assert.match(message,/live compiler output was omitted/i);assert.match(message,/output could not be confirmed/i);recovery.dispose();
});
test('a changed output or project switch never displays an unrelated compiler log',async()=>{
 const root='/project',projectId=randomUUID(),request=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}},record={state:'exited',intent:{request},end:{code:0,signal:null,log:{status:'complete',bytes:0,sha256:'a'.repeat(64)}},outputState:'changed'};let reads=0,shown=0,changed,release,entered;
 const api={workspace:{isTrusted:true,workspaceFolders:[folder],onDidChangeWorkspaceFolders(fn){changed=fn;return{dispose(){}};}},window:{showInformationMessage(){},createOutputChannel(){return{clear(){},append(){},show(){shown++;},dispose(){}};}}};
 const waiting=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve),recovery=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({readRequest:()=>record}),readCompilerLog:async()=>{reads++;entered();await gate;return{status:'available',text:'old output'};}});
 await recovery.inspect(request);assert.equal(reads,0);assert.equal(shown,0);record.outputState='same';const pending=recovery.inspect(request);await waiting;api.workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:'/other'}}];changed({});await assert.rejects(pending,/original trusted local project/i);release();await new Promise(resolve=>setImmediate(resolve));assert.equal(shown,0);recovery.dispose();
});
test('a late older log cannot replace a newer inspected operation in the output channel',async()=>{
 const root='/project',projectId=randomUUID(),first=randomUUID(),second=randomUUID(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:projectId},folder={uri:{scheme:'file',fsPath:root}};let content='',shown=0,entered,release;
 const waiting=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve),api={workspace:{isTrusted:true,workspaceFolders:[folder]},window:{showInformationMessage(){},createOutputChannel(){return{clear(){content='';},append(value){content+=value;},show(){shown++;},dispose(){}};}}};
 const recovery=createTsOperationRecovery(api,env,{platform:'darwin',journalFactory:()=>({readRequest:request=>({state:'exited',intent:{request},end:{code:0,signal:null,log:{status:'complete',bytes:0,sha256:'a'.repeat(64)}},outputState:'same'})}),readCompilerLog:async intent=>{if(intent.request===first){entered();await gate;}return{status:'available',text:intent.request};}});
 const old=recovery.inspect(first);await waiting;await recovery.inspect(second);assert.match(content,new RegExp(second));release();await old;assert.match(content,new RegExp(second));assert.equal(shown,1);recovery.dispose();
});
test('a damaged unattributable record is not presented as the requested operation',{skip},async()=>{
 const base=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'ynx-ts-unattributed-'))),workspace=path.join(base,'workspace'),profile=path.join(base,'profile'),projectId=randomUUID();
 try {
  await fs.mkdir(workspace,{mode:0o700});await fs.mkdir(profile,{mode:0o700});await fs.writeFile(path.join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});
  const source=path.join(workspace,'main.ts'),output=await fs.mkdtemp(path.join(workspace,'.ynx-ts-run-'));await fs.writeFile(source,'let a=1;');await fs.writeFile(path.join(output,'evidence'),'retain');
  const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile},journal=createTsOperationJournal(env);journal.prepare(randomUUID(),output,source);
  const intent=path.join(profile,'ynx-ts-operations-v1','active','intent.json');await fs.writeFile(intent,'{damaged');let message;
  const folder={uri:{scheme:'file',fsPath:workspace}},api={workspace:{isTrusted:true,workspaceFolders:[folder]},window:{showInformationMessage(value){message=value;}}};
  const request=randomUUID(),result=await createTsOperationRecovery(api,env,{platform:'darwin'}).inspect(request);
  assert.equal(result.state,'unknown');assert.equal(result.intent,undefined);assert.match(message,/cannot be attributed/i);assert.equal(await fs.readFile(intent,'utf8'),'{damaged');assert.equal(await fs.readFile(path.join(output,'evidence'),'utf8'),'retain');
 } finally {await fs.rm(base,{recursive:true,force:true});}
});
