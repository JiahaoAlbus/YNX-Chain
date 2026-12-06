import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
const require=createRequire(import.meta.url);
const {createJsCurrentFile}=require('./js-current-file.cjs');
async function fixture(fn){
 const root=await mkdtemp(join(tmpdir(),'ynx-js-entry-'));
 const uri=p=>({scheme:'file',fsPath:p,toString:()=>`file://${p}`});
 const document={uri:uri(join(root,'hello.js')),languageId:'javascript',getText(){return readFileSync(this.uri.fsPath,'utf8');},save:async()=>true};
 await writeFile(document.uri.fsPath,'console.log(42);\n');
 const folder={uri:uri(root)},calls=[];
 const vscode={workspace:{isTrusted:true,getWorkspaceFolder:()=>folder},window:{activeTextEditor:{document}},extensions:{getExtension:()=>({activate:async()=>{}})},debug:{startDebugging:async(...args)=>{calls.push(args);return true;}}};
 const context={subscriptions:[]};
 const environment={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root};
 const run=createJsCurrentFile(vscode,environment,context);
 try{await fn({root,document,folder,calls,vscode,run,context,environment});}finally{await rm(root,{recursive:true,force:true});}
}
test('current-file Run and Debug hand literal file/cwd to official extension without writing project configuration',()=>fixture(async f=>{
 await f.run(true);await f.run(false);
 assert.equal(f.calls.length,2);
 for(const [folder,configuration,options] of f.calls){assert.equal(folder,f.folder);assert.equal(configuration.type,'pwa-node');assert.equal(configuration.program,f.document.uri.fsPath);assert.equal(configuration.cwd,f.root);assert.equal(configuration.console,'integratedTerminal');assert.equal(configuration.runtimeExecutable,undefined);assert.equal(configuration.noDebug,options.noDebug);}
 assert.equal(f.calls[0][1].noDebug,true);assert.equal(f.calls[1][1].noDebug,false);
 const {readdir}=await import('node:fs/promises');assert.deepEqual(await readdir(f.root),['hello.js']);
}));
test('saved editor changes reach a real Node process through the current-file runner',()=>fixture(async f=>{
 let output='',saves=0;f.document.version=1;f.document.isDirty=true;f.document.save=async()=>{saves++;await writeFile(f.document.uri.fsPath,'console.log("saved editor content");\n');f.document.version++;f.document.isDirty=false;return true;};
 f.vscode.debug.startDebugging=async(folder,configuration)=>{assert.equal(folder,f.folder);const child=spawn(process.execPath,[configuration.program],{cwd:configuration.cwd,stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});assert.equal(code,0);return true;};
 assert.equal(await f.run(true),true);assert.equal(saves,1);assert.equal(output.trim(),'saved editor content');
}));
test('workbench and plugin dispatch preserve the selected JavaScript file through a real Node run',()=>fixture(async f=>{
 require('reflect-metadata');const {CommandRegistry}=require('@theia/core/lib/common/command'),{WaitUntilEvent}=require('@theia/core/lib/common/event'),{CommandRegistryImpl}=require('@theia/plugin-ext/lib/plugin/command-registry'),TheiaURI=require('@theia/core/lib/common/uri').default,{URI}=require('@theia/plugin-ext/lib/plugin/types-impl');
 const {DebugSelectionContribution}=require('../../../runtime/ynx-workbench/lib/debug-selection'),{createRunCommandHandler}=require('./run-command-handler.cjs');
 f.document.uri=URI.file(f.document.uri.fsPath);f.vscode.window.showErrorMessage=()=>{};const second={uri:URI.file(join(f.root,'other.js')),languageId:'javascript'};await writeFile(second.uri.fsPath,'console.log("WRONG FILE");\n');
 let output='',starts=0;f.vscode.debug.startDebugging=async(_folder,configuration)=>{starts++;const child=spawn(process.execPath,[configuration.program],{cwd:configuration.cwd,stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});assert.equal(code,0);return true;};
 const plugin=new CommandRegistryImpl({getProxy:()=>({$registerCommand(){},$registerHandler(){},$unregisterCommand(){},$unregisterHandler(){}})});plugin.registerCommand({id:'ynx.js.runActive'},createRunCommandHandler(f.vscode,()=>f.run(true),value=>value));
 const commands=new CommandRegistry({getContributions:()=>[]});commands.fireWillExecuteCommand=function(commandId,args){return WaitUntilEvent.fire(this.onWillExecuteCommandEmitter,{commandId,args},1000);};commands.registerCommand({id:'ynx.js.runActive'},{execute:arg=>plugin.$executeCommand('ynx.js.runActive',JSON.parse(JSON.stringify(arg)))});
 const editor=document=>({uri:new TheiaURI(document.uri.toString()),document:{languageId:'javascript'}}),editors={currentEditor:{editor:editor(f.document)}};new DebugSelectionContribution(commands,editors,{}).registerCommands(commands);
 let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),subscription=commands.onWillExecuteCommand(event=>{if(event.commandId==='ynx.js.runActive'){event.waitUntil(gate);entered();}});
 try{const pending=commands.executeCommand('ynx.workbench.runEditorFile');await waiting;editors.currentEditor={editor:editor(second)};f.vscode.window.activeTextEditor={document:second};release();await assert.rejects(pending,/active file changed/i);assert.equal(starts,0);}
 finally{subscription.dispose();release();}
 editors.currentEditor={editor:editor(f.document)};f.vscode.window.activeTextEditor={document:f.document};assert.equal(await commands.executeCommand('ynx.workbench.runEditorFile'),true);assert.equal(starts,1);assert.equal(output.trim(),'42');
}));
test('a different disk file after a successful save is not run as the editor content',()=>fixture(async f=>{
 const intended='console.log("editor content");\n',replacement='console.log("other content");\n';let output='';
 f.document.getText=()=>intended;f.document.version=1;f.document.isDirty=false;
 f.document.save=async()=>{await writeFile(f.document.uri.fsPath,intended);await writeFile(f.document.uri.fsPath,replacement);return true;};
 f.vscode.debug.startDebugging=async(_folder,configuration)=>{const child=spawn(process.execPath,[configuration.program],{cwd:configuration.cwd,stdio:['ignore','pipe','pipe']});child.stdout.on('data',part=>output+=part);await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});return true;};
 await assert.rejects(f.run(true),/disk.*editor|editor.*disk/i);assert.equal(output,'');
}));
test('same-length replacement content is not run after save',()=>fixture(async f=>{
 const intended='console.log("right");\n',replacement='console.log("wrong");\n';assert.equal(Buffer.byteLength(intended),Buffer.byteLength(replacement));
 f.document.getText=()=>intended;f.document.save=async()=>{await writeFile(f.document.uri.fsPath,replacement);return true;};
 await assert.rejects(f.run(true),/disk.*editor/i);assert.equal(f.calls.length,0);
}));
test('a normal atomic save that replaces the inode and matches the editor still runs',()=>fixture(async f=>{
 const {rename}=await import('node:fs/promises'),content='console.log("saved atomic content");\n',temporary=join(f.root,'save-temp');f.document.getText=()=>content;
 f.document.save=async()=>{await writeFile(temporary,content);await rename(temporary,f.document.uri.fsPath);return true;};
 assert.equal(await f.run(true),true);assert.equal(f.calls.length,1);
}));
for(const bom of [false,true])test(`saved UTF-8 JavaScript with CRLF ${bom?'and BOM':'without BOM'} still runs`,()=>fixture(async f=>{
 const content='console.log("line one");\r\nconsole.log("line two");\r\n';f.document.getText=()=>content;
 f.document.save=async()=>{await writeFile(f.document.uri.fsPath,(bom?'\ufeff':'')+content);return true;};
 assert.equal(await f.run(true),true);assert.equal(f.calls.length,1);
}));
test('saved syntax errors reach the real Node diagnostic in the selected file',()=>fixture(async f=>{
 let stderr='',exitCode,saves=0;f.document.version=1;f.document.isDirty=true;
 f.document.save=async()=>{saves++;await writeFile(f.document.uri.fsPath,'const value = ;\n');f.document.version++;f.document.isDirty=false;return true;};
 f.vscode.debug.startDebugging=async(folder,configuration)=>{
  assert.equal(folder,f.folder);const child=spawn(process.execPath,[configuration.program],{cwd:configuration.cwd,stdio:['ignore','pipe','pipe']});
  child.stderr.on('data',part=>stderr+=part);exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});return true;
 };
 assert.equal(await f.run(true),true);assert.equal(saves,1);assert.ok(Number.isInteger(exitCode)&&exitCode>0);
 assert.ok(stderr.includes(f.document.uri.fsPath+':1'));assert.match(stderr,/SyntaxError/);
}));
test('a stalled save releases the runner while retaining the original file as unconfirmed',t=>fixture(async f=>{
 t.mock.timers.enable({apis:['setTimeout']});
 try {
  let enter,reply,saves=0,outcome;const entered=new Promise(resolve=>{enter=resolve;}),receipt=new Promise(resolve=>{reply=resolve;});
  f.document.save=()=>{saves++;enter();return receipt;};
  void f.run().then(value=>outcome={value},error=>outcome={error});await entered;
  t.mock.timers.tick(60000);await new Promise(resolve=>setImmediate(resolve));
  assert.match(outcome?.error?.message||'',/save.*unconfirmed/i);
  await assert.rejects(f.run(),/save.*unconfirmed/i);assert.equal(saves,1);assert.equal(f.calls.length,0);
  const other=join(f.root,'other.js');await writeFile(other,'console.log(1);\n');
  f.vscode.window.activeTextEditor={document:{uri:{scheme:'file',fsPath:other},languageId:'javascript',getText(){return readFileSync(this.uri.fsPath,'utf8');},save:async()=>true}};
  assert.equal(await f.run(),true);assert.equal(f.calls.length,1);
  reply(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(f.calls.length,1);
  f.vscode.window.activeTextEditor={document:f.document};f.document.save=async()=>{saves++;return true;};
  assert.equal(await f.run(),true);assert.equal(saves,2);assert.equal(f.calls.length,2);
 } finally {t.mock.timers.reset();}
}));
for(const receipt of [undefined,null,{},'saved',1])test(`an unconfirmed JavaScript save receipt cannot launch or be repeated: ${String(receipt)}`,()=>fixture(async f=>{
 let saves=0,launches=0;f.document.save=async()=>{saves++;return receipt;};f.vscode.debug.startDebugging=async()=>{launches++;return true;};
 await assert.rejects(f.run(),/save.*unconfirmed/i);await assert.rejects(f.run(),/save.*unconfirmed/i);assert.equal(saves,1);assert.equal(launches,0);
}));
for(const mode of ['throw','reject'])test(`an original JavaScript save ${mode} after dispatch is not replayed`,()=>fixture(async f=>{
 const failure=Error('save result lost');let saves=0;f.document.save=()=>{saves++;if(mode==='throw')throw failure;return Promise.reject(failure);};
 await assert.rejects(f.run(),error=>error===failure);await assert.rejects(f.run(),/save.*unconfirmed/i);assert.equal(saves,1);assert.equal(f.calls.length,0);
}));
test('a late original save receipt permits an explicit later run without resuming the retired one',()=>fixture(async f=>{
 let release,entered,saves=0;const ready=new Promise(resolve=>{entered=resolve;}),pendingReceipt=new Promise(resolve=>{release=resolve;});
 f.document.save=()=>{saves++;entered();return pendingReceipt;};const pending=f.run().then(value=>({value}),error=>({error}));await ready;f.context.subscriptions.forEach(item=>item.dispose());
 const first=await pending;assert.match(first.error?.message||'',/retired/i);const next=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});await assert.rejects(next(),/save.*unconfirmed/i);assert.equal(saves,1);assert.equal(f.calls.length,0);
 release(true);await new Promise(resolve=>setImmediate(resolve));f.document.save=async()=>{saves++;return true;};assert.equal(await next(),true);assert.equal(saves,2);assert.equal(f.calls.length,1);
}));
test('a late malformed save receipt remains unconfirmed across replacement runners',()=>fixture(async f=>{
 let release,entered,saves=0;const ready=new Promise(resolve=>{entered=resolve;}),pendingReceipt=new Promise(resolve=>{release=resolve;});
 f.document.save=()=>{saves++;entered();return pendingReceipt;};const pending=f.run().then(value=>({value}),error=>({error}));await ready;f.context.subscriptions.forEach(item=>item.dispose());await pending;
 const next=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});release({});await new Promise(resolve=>setImmediate(resolve));await assert.rejects(next(),/save.*unconfirmed/i);assert.equal(saves,1);assert.equal(f.calls.length,0);
}));
test('an unknown JavaScript save does not block a different project file',()=>fixture(async f=>{
 let saves=0;f.document.save=async()=>{saves++;return undefined;};await assert.rejects(f.run(),/save.*unconfirmed/i);
 const file=join(f.root,'other.js');await writeFile(file,'console.log("other");\n');const other={uri:{scheme:'file',fsPath:file},languageId:'javascript',getText(){return readFileSync(this.uri.fsPath,'utf8');},save:async()=>true};f.vscode.window.activeTextEditor={document:other};
 assert.equal(await f.run(),true);assert.equal(saves,1);assert.equal(f.calls.length,1);assert.equal(f.calls[0][1].program,file);
}));
test('an unknown JavaScript save cannot be replayed through an in-project alias of the same file',()=>fixture(async f=>{
 const {symlink}=await import('node:fs/promises');const alias=join(f.root,'alias.js');await symlink(f.document.uri.fsPath,alias);let saves=0;
 f.document.save=async()=>{saves++;return undefined;};await assert.rejects(f.run(),/save.*unconfirmed/i);
 const other={uri:{scheme:'file',fsPath:alias},languageId:'javascript',save:async()=>{saves++;return true;}};f.vscode.window.activeTextEditor={document:other};
 await assert.rejects(f.run(),/save.*unconfirmed/i);assert.equal(saves,1);assert.equal(f.calls.length,0);
}));
test('an unknown JavaScript save cannot be replayed through a hard link to the same file',()=>fixture(async f=>{
 const {link}=await import('node:fs/promises');const alias=join(f.root,'hardlink.js');await link(f.document.uri.fsPath,alias);let saves=0;
 f.document.save=async()=>{saves++;return undefined;};await assert.rejects(f.run(),/save.*unconfirmed/i);
 f.vscode.window.activeTextEditor={document:{uri:{scheme:'file',fsPath:alias},languageId:'javascript',save:async()=>{saves++;return true;}}};
 await assert.rejects(f.run(),/save.*unconfirmed/i);assert.equal(saves,1);assert.equal(f.calls.length,0);
}));
test('a project binding change cannot replay an unknown save to the same file',()=>fixture(async f=>{
 let saves=0;f.environment.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000001';f.document.save=async()=>{saves++;return undefined;};
 await assert.rejects(f.run(),/save.*unconfirmed/i);f.environment.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000002';
 await assert.rejects(f.run(),/save.*unconfirmed/i);assert.equal(saves,1);assert.equal(f.calls.length,0);
}));
test('a late confirmed save releases both alias protections without resuming the retired run',()=>fixture(async f=>{
 const {link}=await import('node:fs/promises');const alias=join(f.root,'hardlink.js');await link(f.document.uri.fsPath,alias);let release,entered,saves=0;
 const ready=new Promise(resolve=>{entered=resolve;}),receipt=new Promise(resolve=>{release=resolve;});f.document.save=()=>{saves++;entered();return receipt;};
 const old=f.run().then(value=>({value}),error=>({error}));await ready;f.context.subscriptions.forEach(item=>item.dispose());await old;
 const next=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});f.vscode.window.activeTextEditor={document:{uri:{scheme:'file',fsPath:alias},languageId:'javascript',getText(){return readFileSync(this.uri.fsPath,'utf8');},save:async()=>{saves++;return true;}}};
 await assert.rejects(next(),/save.*unconfirmed/i);release(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(await next(),true);assert.equal(saves,2);assert.equal(f.calls.length,1);
}));
test('a save thenable is observed only once',()=>fixture(async f=>{
 let observations=0;f.document.save=()=>({then(resolve){observations++;resolve(true);}});
 assert.equal(await f.run(),true);assert.equal(observations,1);assert.equal(f.calls.length,1);
}));
test('save cancellation, changed focus and revoked trust never launch; rejection releases start lock for retry',()=>fixture(async f=>{
 f.document.save=async()=>false;assert.equal(await f.run(),false);
 f.document.save=async()=>{f.vscode.window.activeTextEditor=undefined;return true;};await assert.rejects(f.run(),/active file changed/);
 f.vscode.window.activeTextEditor={document:f.document};f.document.save=async()=>{f.vscode.workspace.isTrusted=false;return true;};await assert.rejects(f.run(),/Trust/);
 assert.equal(f.calls.length,0);f.vscode.workspace.isTrusted=true;f.document.save=async()=>true;assert.equal(await f.run(),true);
}));
test('duplicate pending clicks admit once and false start can be retried',()=>fixture(async f=>{
 let resolve,entered;const ready=new Promise(ok=>entered=ok);f.document.save=()=>new Promise(ok=>{resolve=ok;entered();});const pending=f.run();assert.equal(await f.run(),false);await ready;resolve(true);await pending;assert.equal(f.calls.length,1);
 f.document.save=async()=>true;f.vscode.debug.startDebugging=async()=>false;await assert.rejects(f.run(),/cancelled or failed/);
 f.vscode.debug.startDebugging=async()=>true;assert.equal(await f.run(),true);
}));
for(const receipt of [undefined,null,{},'true',1])test(`a non-boolean JavaScript launch receipt remains unconfirmed: ${String(receipt)}`,()=>fixture(async f=>{
 let dispatches=0,saves=0;const warnings=[];f.vscode.window.showWarningMessage=message=>warnings.push(message);f.document.save=async()=>{saves++;return true;};
 f.vscode.debug.startDebugging=async()=>{dispatches++;return receipt;};
 await assert.rejects(f.run(),/launch.*unconfirmed/i);await assert.rejects(f.run(),/unresolved/i);assert.equal(dispatches,1);assert.equal(saves,1);assert.match(warnings[0],/may still be running/i);
}));
test('a malformed launch receipt remains unconfirmed after the observed debug session ends',()=>fixture(async f=>{
 let onStart,onEnd,session,dispatches=0;f.vscode.debug.onDidStartDebugSession=handler=>{onStart=handler;return{dispose(){}};};f.vscode.debug.onDidTerminateDebugSession=handler=>{onEnd=handler;return{dispose(){}};};
 f.vscode.debug.startDebugging=async(_folder,configuration)=>{dispatches++;session={configuration};onStart(session);return {};};const run=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});
 await assert.rejects(run(),/launch.*unconfirmed/i);onEnd(session);await assert.rejects(run(),/unresolved/i);assert.equal(dispatches,1);
}));
test('TSX, TypeScript, Python and disabled js-debug are rejected without fallback execution',()=>fixture(async f=>{
 for(const language of ['typescript','typescriptreact','python']){f.document.languageId=language;await assert.rejects(f.run(),/JavaScript file/);}f.document.languageId='javascript';f.vscode.extensions.getExtension=()=>undefined;await assert.rejects(f.run(),/JavaScript Debugger/);assert.equal(f.calls.length,0);
}));
test('changing workspace during extension activation cancels; user launch configuration remains byte-identical',()=>fixture(async f=>{
 const {mkdir,readFile}=await import('node:fs/promises');await mkdir(join(f.root,'.vscode'));
 const config='{"configurations":[{"type":"lldb-dap","name":"user target"}]}';await writeFile(join(f.root,'.vscode','launch.json'),config);
 f.vscode.extensions.getExtension=()=>({activate:async()=>{f.vscode.workspace.getWorkspaceFolder=()=>undefined;}});
 await assert.rejects(f.run(),/active local project/);assert.equal(f.calls.length,0);assert.equal(await readFile(join(f.root,'.vscode','launch.json'),'utf8'),config);
}));
test('editing during asynchronous debugger activation cannot run stale disk contents',()=>fixture(async f=>{
 f.document.version=1;f.document.isDirty=false;
 f.vscode.extensions.getExtension=()=>({activate:async()=>{f.document.version=2;f.document.isDirty=true;}});
 await assert.rejects(f.run(),/changed after saving/);assert.equal(f.calls.length,0);
 f.vscode.extensions.getExtension=()=>({activate:async()=>{}});f.document.isDirty=false;assert.equal(await f.run(),true);
}));
for(const change of ['replace','modify'])test('JavaScript refuses external '+change+' during debugger activation',()=>fixture(async f=>{
 const {rename,readFile}=await import('node:fs/promises'),file=f.document.uri.fsPath;
 f.vscode.extensions.getExtension=()=>({activate:async()=>{if(change==='replace')await rename(file,file+'.original');await writeFile(file,'console.log("external edit");\n');}});
 await assert.rejects(f.run(),/file.*changed/i);assert.equal(f.calls.length,0);assert.equal(await readFile(file,'utf8'),'console.log("external edit");\n');
 f.vscode.extensions.getExtension=()=>({activate:async()=>{}});assert.equal(await f.run(),true);assert.equal(f.calls.length,1);
}));
test('a file redirected outside the project during debugger activation is not launched',()=>fixture(async f=>{
 const {symlink,unlink}=await import('node:fs/promises');
 const outside=await mkdtemp(join(tmpdir(),'ynx-js-foreign-'));
 try {
  const target=join(outside,'other.js');await writeFile(target,'console.log("foreign");\n');
  f.vscode.extensions.getExtension=()=>({activate:async()=>{await unlink(f.document.uri.fsPath);await symlink(target,f.document.uri.fsPath);}});
  await assert.rejects(f.run(),/outside this project|changed/);assert.equal(f.calls.length,0);
 } finally {await rm(outside,{recursive:true,force:true});}
}));
test('a JavaScript file linked outside the project is never saved or launched',()=>fixture(async f=>{
 const {symlink,unlink,readFile}=await import('node:fs/promises');const outside=await mkdtemp(join(tmpdir(),'ynx-js-save-foreign-'));let saves=0;
 try{const target=join(outside,'foreign.js');await writeFile(target,'foreign original');await unlink(f.document.uri.fsPath);await symlink(target,f.document.uri.fsPath);
  f.document.save=async()=>{saves++;await writeFile(f.document.uri.fsPath,'overwritten');return true;};
  await assert.rejects(f.run(),/outside this project/);assert.equal(saves,0);assert.equal(await readFile(target,'utf8'),'foreign original');assert.equal(f.calls.length,0);
 }finally{await rm(outside,{recursive:true,force:true});}
}));

for(const phase of ['save','activation'])test('disposed JavaScript runner cannot resume a late '+phase+' reply into launch',()=>fixture(async f=>{
 let enter,reply;const entered=new Promise(resolve=>enter=resolve),waiting=new Promise(resolve=>reply=resolve);
 if(phase==='save')f.document.save=()=>{enter();return waiting;};else f.vscode.extensions.getExtension=()=>({activate:()=>{enter();return waiting;}});
 const work=f.run(true),rejected=assert.rejects(work,/retired|disposed/i);await entered;
 assert.ok(f.context.subscriptions.length,'production runner must own a disposal guard');
 for(const item of f.context.subscriptions)item.dispose();
 await rejected;reply(true);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.calls.length,0);assert.equal(await f.run(true),false,'disposed owner cannot restart');
}));
test('already disposed JavaScript owner never saves or activates on a new click',()=>fixture(async f=>{
 let saves=0;f.document.save=async()=>{saves++;return true;};assert.ok(f.context.subscriptions.length);for(const item of f.context.subscriptions)item.dispose();assert.equal(await f.run(),false);assert.equal(saves,0);assert.equal(f.calls.length,0);
}));

test('late debugger activation after owner disposal never enters the official launcher',()=>fixture(async f=>{
 let enter,reply;const entered=new Promise(resolve=>enter=resolve),waiting=new Promise(resolve=>reply=resolve);
 f.vscode.extensions.getExtension=()=>({activate:()=>{enter();return waiting;}});
 const work=f.run(true),observed=work.then(value=>value,error=>error);await entered;for(const item of f.context.subscriptions)item.dispose();reply();await observed;
 assert.equal(f.calls.length,0,'disposed owner must not start a new debug/terminal process');
}));
test('a stalled debugger activation reports the delay without replaying activation or launching later',t=>fixture(async f=>{
 t.mock.timers.enable({apis:['setTimeout']});
 try{
  let enter,reply,activations=0,outcome;const entered=new Promise(resolve=>enter=resolve),waiting=new Promise(resolve=>reply=resolve);
  f.vscode.extensions.getExtension=()=>({activate:()=>{activations++;enter();return waiting;}});
  const run=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});void run().then(value=>outcome={value},error=>outcome={error});await entered;
  t.mock.timers.tick(60000);await new Promise(resolve=>setImmediate(resolve));assert.match(outcome?.error?.message||'',/activation.*unconfirmed/i);assert.equal(f.calls.length,0);
  await assert.rejects(run(),/activation.*unconfirmed/i);assert.equal(activations,1);
  reply();await new Promise(resolve=>setImmediate(resolve));assert.equal(f.calls.length,0);assert.equal(await run(),true);assert.equal(activations,2);assert.equal(f.calls.length,1);
 }finally{t.mock.timers.reset();}
}));
test('a late activation failure is observed before a replacement runner can retry',t=>fixture(async f=>{
 t.mock.timers.enable({apis:['setTimeout']});
 try{
  let enter,reject,outcome,activations=0;const entered=new Promise(resolve=>enter=resolve),waiting=new Promise((_,fail)=>reject=fail);
  f.vscode.extensions.getExtension=()=>({activate:()=>{activations++;enter();return waiting;}});
  const original=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]}),replacement=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});
  void original().then(value=>outcome={value},error=>outcome={error});await entered;t.mock.timers.tick(60000);await new Promise(resolve=>setImmediate(resolve));
  assert.match(outcome?.error?.message||'',/activation.*unconfirmed/i);await assert.rejects(replacement(),/activation.*unconfirmed/i);assert.equal(activations,1);
  reject(Error('original activation failed'));await new Promise(resolve=>setImmediate(resolve));assert.equal(f.calls.length,0);
  f.vscode.extensions.getExtension=()=>({activate:async()=>{activations++;}});assert.equal(await replacement(),true);assert.equal(activations,2);assert.equal(f.calls.length,1);
 }finally{t.mock.timers.reset();}
}));

test('owner disposal during JavaScript debugger launch preserves the uncertain session',()=>fixture(async f=>{
 let onStart,onEnd,reply,entered,stops=0,configuration;const warnings=[],ready=new Promise(resolve=>entered=resolve),waiting=new Promise(resolve=>reply=resolve);
 f.vscode.debug.onDidStartDebugSession=handler=>{onStart=handler;return{dispose(){onStart=undefined;}};};
 f.vscode.debug.onDidTerminateDebugSession=handler=>{onEnd=handler;return{dispose(){onEnd=undefined;}};};
 f.vscode.debug.stopDebugging=async()=>{stops++;};f.vscode.window.showWarningMessage=message=>warnings.push(message);
 f.vscode.debug.startDebugging=async(_,config)=>{configuration=config;entered();await waiting;return true;};
 // Recreate the owner after the event API is available, as in the product.
 const context={subscriptions:[]},run=createJsCurrentFile(f.vscode,f.environment,context),work=run();await ready;
 context.subscriptions.forEach(item=>item.dispose());assert.ok(onStart,'the owner must keep its listener while launch is unresolved');
 const session={configuration};onStart(session);assert.equal(stops,0);assert.match(warnings[0],/may still be running/);reply();await assert.rejects(work,/retired/i);
 onEnd(session);await new Promise(resolve=>setImmediate(resolve));assert.equal(onStart,undefined);assert.equal(onEnd,undefined);
}));
test('owner disposal releases a stalled launch caller without replaying its unknown result',()=>fixture(async f=>{
 let enter,reject,dispatches=0;const started=new Promise(resolve=>enter=resolve),late=new Promise((_,fail)=>reject=fail);
 f.vscode.debug.startDebugging=async()=>{dispatches++;enter();return late;};
 const context={subscriptions:[]},original=createJsCurrentFile(f.vscode,f.environment,context),work=original(),observed=work.catch(error=>error);await started;
 context.subscriptions.forEach(item=>item.dispose());
 const outcome=await Promise.race([observed,new Promise(resolve=>setTimeout(()=>resolve('stalled'),100))]);
 assert.notEqual(outcome,'stalled');assert.match(outcome.message,/retired/);
 const replacement=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});await assert.rejects(replacement(),/unresolved/);assert.equal(dispatches,1);
 reject(Error('late original failure'));await new Promise(resolve=>setImmediate(resolve));
}));
test('a stalled JavaScript launch reports an unknown result and observes its late receipt',t=>fixture(async f=>{
 t.mock.timers.enable({apis:['setTimeout']});
 try {
  let enter,reply,dispatches=0,outcome;const started=new Promise(resolve=>enter=resolve),late=new Promise(resolve=>reply=resolve),warnings=[];
  f.vscode.window.showWarningMessage=message=>warnings.push(message);
  f.vscode.debug.startDebugging=async()=>{dispatches++;if(dispatches>1)return true;enter();return late;};
  const run=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});void run().then(value=>outcome={value},error=>outcome={error});await started;
  t.mock.timers.tick(60000);await new Promise(resolve=>setImmediate(resolve));
  assert.match(outcome?.error?.message||'',/unconfirmed/i);assert.equal(warnings.length,1);
  await assert.rejects(run(),/unresolved/);assert.equal(dispatches,1);
  reply(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(await run(),true);assert.equal(dispatches,2);
 } finally {t.mock.timers.reset();}
}));
for(const receipt of [true,false])test(`a late ${receipt} original launch receipt after disposal is handled without replay`,()=>fixture(async f=>{
 let enter,reply,dispatches=0;const started=new Promise(resolve=>enter=resolve),late=new Promise(resolve=>reply=resolve);
 f.vscode.debug.startDebugging=async()=>{dispatches++;if(dispatches>1)return true;enter();return late;};
 const context={subscriptions:[]},original=createJsCurrentFile(f.vscode,f.environment,context),observed=original().catch(error=>error);await started;
 context.subscriptions.forEach(item=>item.dispose());assert.match((await observed).message,/retired/);
 const replacement=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});await assert.rejects(replacement(),/unresolved/);
 reply(receipt);await new Promise(resolve=>setImmediate(resolve));
 if(receipt){assert.equal(await replacement(),true);assert.equal(dispatches,2);}else{await assert.rejects(replacement(),/unresolved/);assert.equal(dispatches,1);}
}));
test('lost JavaScript launch reply is not resolved by a token-matching session alone',()=>fixture(async f=>{
 let onStart,onEnd,configuration,dispatches=0;const failure=Error('launch reply lost'),warnings=[];
 f.vscode.window.showWarningMessage=message=>warnings.push(message);
 f.vscode.debug.onDidStartDebugSession=handler=>{onStart=handler;return{dispose(){}};};
 f.vscode.debug.onDidTerminateDebugSession=handler=>{onEnd=handler;return{dispose(){}};};
 f.vscode.debug.startDebugging=async(_,config)=>{dispatches++;configuration=config;throw failure;};
 const run=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});await assert.rejects(run(),error=>error===failure);
 assert.equal(warnings.length,1);assert.match(warnings[0],/may still be running/);
 await assert.rejects(run(),error=>/unresolved/.test(error.message)&&error.cause===failure);assert.equal(dispatches,1);
 const original={configuration};onStart(original);onEnd({configuration});await assert.rejects(run(),/unresolved/);
 onEnd(original);await assert.rejects(run(),/unresolved/);assert.equal(dispatches,1);assert.equal(warnings.length,1);
}));
test('a warning failure never hides the original unresolved JavaScript launch error',()=>fixture(async f=>{
 const failure=Error('original debug start error');let dispatches=0;
 f.vscode.window.showWarningMessage=()=>{throw Error('warning unavailable');};
 f.vscode.debug.onDidStartDebugSession=()=>({dispose(){}});f.vscode.debug.onDidTerminateDebugSession=()=>({dispose(){}});
 f.vscode.debug.startDebugging=async()=>{dispatches++;throw failure;};
 const run=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});
 await assert.rejects(run(),error=>error===failure);await assert.rejects(run(),error=>error.cause===failure);assert.equal(dispatches,1);
}));
test('a lost JavaScript launch result stays unresolved without session event support',()=>fixture(async f=>{
 const failure=Error('original launch receipt lost'),warnings=[];let dispatches=0;
 f.vscode.window.showWarningMessage=message=>warnings.push(message);
 f.vscode.debug.startDebugging=async()=>{dispatches++;throw failure;};
 const run=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});
 await assert.rejects(run(),error=>error===failure);
 await assert.rejects(run(),error=>/unresolved/.test(error.message)&&error.cause===failure);
 assert.equal(dispatches,1);assert.equal(warnings.length,1);assert.match(warnings[0],/may still be running/);
}));
test('recreating a JavaScript runner on the same debug host cannot replay a pending or lost launch',()=>fixture(async f=>{
 const failure=Error('original debug reply lost');let enter,reject,dispatches=0;
 const entered=new Promise(resolve=>enter=resolve),waiting=new Promise((_,fail)=>reject=fail);
 f.vscode.debug.startDebugging=async()=>{dispatches++;if(dispatches>1)return true;enter();return waiting;};
 const original=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]}),replacement=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});
 const first=original(),observed=first.catch(error=>error);await entered;
 assert.equal(await replacement(),false);assert.equal(dispatches,1);
 reject(failure);assert.equal(await observed,failure);
 await assert.rejects(replacement(),error=>/unresolved/.test(error.message)&&error.cause===failure);
 assert.equal(dispatches,1);
}));
test('a replacement runner retains a refused launch with an observed session',()=>fixture(async f=>{
 let onStart,dispatches=0;
 f.vscode.debug.onDidStartDebugSession=handler=>{onStart=handler;return{dispose(){}};};
 f.vscode.debug.onDidTerminateDebugSession=()=>({dispose(){}});
 f.vscode.debug.startDebugging=async(_,configuration)=>{dispatches++;onStart({configuration});return false;};
 const original=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});
 await assert.rejects(original(),/cancelled or failed/);
 const replacement=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});
 await assert.rejects(replacement(),/unresolved/);assert.equal(dispatches,1);
}));
test('Theia debug API wrappers over the same event owner retain an unknown launch',()=>fixture(async f=>{
 const runtime=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));runtime('reflect-metadata');
 const {DebugExtImpl}=runtime('@theia/plugin-ext/lib/plugin/debug/debug-ext'),backend=new DebugExtImpl(),failure=Error('original wrapper launch lost');let dispatches=0;
 const wrapper=()=>({get onDidStartDebugSession(){return backend.onDidStartDebugSession;},get onDidTerminateDebugSession(){return backend.onDidTerminateDebugSession;},startDebugging:async()=>{dispatches++;throw failure;}});
 const firstApi={...f.vscode,debug:wrapper()},nextApi={...f.vscode,debug:wrapper()};
 assert.notEqual(firstApi.debug,nextApi.debug);assert.equal(firstApi.debug.onDidStartDebugSession,nextApi.debug.onDidStartDebugSession);
 const original=createJsCurrentFile(firstApi,f.environment,{subscriptions:[]});await assert.rejects(original(),error=>error===failure);
 const replacement=createJsCurrentFile(nextApi,f.environment,{subscriptions:[]});await assert.rejects(replacement(),error=>error.cause===failure&&/unresolved/.test(error.message));assert.equal(dispatches,1);
}));
test('different debug event-owner pairs do not share an unresolved launch',()=>fixture(async f=>{
 const event=()=>({dispose(){}}),endA=()=>({dispose(){}}),endB=()=>({dispose(){}}),failure=Error('first host failed');let second=0;
 const firstApi={...f.vscode,debug:{onDidStartDebugSession:event,onDidTerminateDebugSession:endA,startDebugging:async()=>{throw failure;}}};
 const otherApi={...f.vscode,debug:{onDidStartDebugSession:event,onDidTerminateDebugSession:endB,startDebugging:async()=>{second++;return true;}}};
 await assert.rejects(createJsCurrentFile(firstApi,f.environment,{subscriptions:[]})(),error=>error===failure);
 assert.equal(await createJsCurrentFile(otherApi,f.environment,{subscriptions:[]})(),true);assert.equal(second,1);
}));
test('JavaScript launch refusal after an observed session remains unresolved',()=>fixture(async f=>{
 let onStart,onEnd,session;const warnings=[];f.vscode.window.showWarningMessage=message=>warnings.push(message);
 f.vscode.debug.onDidStartDebugSession=handler=>{onStart=handler;return{dispose(){}};};
 f.vscode.debug.onDidTerminateDebugSession=handler=>{onEnd=handler;return{dispose(){}};};
 f.vscode.debug.startDebugging=async(_,configuration)=>{session={configuration};onStart(session);return false;};
 const run=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});await assert.rejects(run(),/cancelled or failed/);
 assert.match(warnings[0],/may still be running/);onEnd(session);await assert.rejects(run(),/unresolved/);
}));
test('JavaScript launch refusal after an early session end remains unresolved',()=>fixture(async f=>{
 let onStart,onEnd,dispatches=0;const warnings=[];f.vscode.window.showWarningMessage=message=>warnings.push(message);
 f.vscode.debug.onDidStartDebugSession=handler=>{onStart=handler;return{dispose(){}};};
 f.vscode.debug.onDidTerminateDebugSession=handler=>{onEnd=handler;return{dispose(){}};};
 f.vscode.debug.startDebugging=async(_,configuration)=>{dispatches++;const session={configuration};onStart(session);onEnd(session);return false;};
 const run=createJsCurrentFile(f.vscode,f.environment,{subscriptions:[]});await assert.rejects(run(),/cancelled or failed/);
 await assert.rejects(run(),/unresolved/);assert.equal(dispatches,1);assert.match(warnings[0],/may still be running/);
}));
test('a successful JavaScript session ending before its receipt releases its owner',()=>fixture(async f=>{
 let onStart,onEnd,dispatches=0;
 f.vscode.debug.onDidStartDebugSession=handler=>{onStart=handler;return{dispose(){onStart=undefined;}};};
 f.vscode.debug.onDidTerminateDebugSession=handler=>{onEnd=handler;return{dispose(){onEnd=undefined;}};};
 f.vscode.debug.startDebugging=async(_,configuration)=>{dispatches++;const session={configuration};onStart(session);onEnd(session);return true;};
 const context={subscriptions:[]},run=createJsCurrentFile(f.vscode,f.environment,context);
 assert.equal(await run(),true);assert.equal(await run(),true);assert.equal(dispatches,2);
 context.subscriptions.forEach(item=>item.dispose());assert.equal(onStart,undefined);assert.equal(onEnd,undefined);
}));

for(const [name,change]of [
 ['runtime root',f=>{f.environment.YNX_LOCAL_WORKSPACE=f.root+'-other';}],
 ['project identity',f=>{f.environment.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000002';}],
 ['workspace folder instance',f=>{f.vscode.workspace.getWorkspaceFolder=()=>({uri:f.folder.uri});}],
 ['folder URI path',f=>{f.folder.uri.fsPath=f.root+'-other';}],
 ['document URI path',f=>{f.document.uri={...f.document.uri,fsPath:join(f.root,'other.js')};}],
])test('JavaScript never launches after '+name+' changes during activation and allows valid retry',()=>fixture(async f=>{
 const file=f.document.uri,folderPath=f.folder.uri.fsPath;await writeFile(join(f.root,'other.js'),'console.log(99);\n');
 f.vscode.extensions.getExtension=()=>({activate:async()=>change(f)});
 await assert.rejects(f.run(true),/changed|active local project/);assert.equal(f.calls.length,0);
 f.environment.YNX_LOCAL_WORKSPACE=f.root;delete f.environment.YNX_LOCAL_PROJECT_ID;f.document.uri=file;f.folder.uri.fsPath=folderPath;
 f.vscode.workspace.getWorkspaceFolder=()=>f.folder;f.vscode.extensions.getExtension=()=>({activate:async()=>{}});
 assert.equal(await f.run(true),true);assert.equal(f.calls.length,1);assert.equal(f.calls[0][1].console,'integratedTerminal');
}));

test('extension activation gives the runner its lifecycle owner', async () => {
 const source = await (await import('node:fs/promises')).readFile(new URL('./extension.cjs', import.meta.url), 'utf8');
 assert.match(source, /createJsCurrentFile\(vscode,\s*process\.env,\s*context\)/);
});
test('a JavaScript file inside a filesystem-root project reaches the normal debugger',()=>fixture(async f=>{
 const {parse}=await import('node:path');const filesystemRoot=parse(f.root).root;f.folder.uri.fsPath=filesystemRoot;f.environment.YNX_LOCAL_WORKSPACE=filesystemRoot;
 assert.equal(await f.run(),true);assert.equal(f.calls.length,1);assert.equal(f.calls[0][1].program,f.document.uri.fsPath);assert.equal(f.calls[0][1].cwd,filesystemRoot);
}));
test('workspace directory admission handles roots and rejects sibling or linked directories',()=>fixture(async f=>{
 const {mkdir,symlink,realpath}=await import('node:fs/promises'),{parse}=await import('node:path'),{assertWorkspaceDirectory}=require('./guards.cjs');
 const outside=await mkdtemp(join(tmpdir(),'ynx-guard-sibling-'));try{const child=join(f.root,'..notes'),link=join(f.root,'link');await mkdir(child);await symlink(outside,link,'dir');
  assert.equal((await assertWorkspaceDirectory(child,parse(f.root).root)).realDirectory,await realpath(child));assert.equal((await assertWorkspaceDirectory(child,f.root)).realDirectory,await realpath(child));
  await assert.rejects(assertWorkspaceDirectory(outside,f.root),/outside/);await assert.rejects(assertWorkspaceDirectory(link,f.root),/outside/);
 }finally{await rm(outside,{recursive:true,force:true});}
}));
