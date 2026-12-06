import test from 'node:test';import assert from 'node:assert/strict';import {createRequire,registerHooks} from 'node:module';import {spawn} from 'node:child_process';import {once} from 'node:events';
await import('./python-terminal-test-fixture.mjs');window.location={href:'http://127.0.0.1:43119'};globalThis.UIEvent=class{};
const hook=registerHooks({load(url,context,next){return url.endsWith('.css')?{format:'module',source:'export default {};',shortCircuit:true}:next(url,context);}});
const r=createRequire(import.meta.url),{DebugSession}=r('@theia/debug/lib/browser/debug-session'),{DebugSessionManager}=r('@theia/debug/lib/browser/debug-session-manager');hook.deregister();
const {LocalJsDebugTerminalContribution}=r('../../ynx-workbench/lib/local-js-debug-terminal');
const config=()=>({type:'pwa-node',request:'launch',console:'integratedTerminal',runtimeExecutable:'/trusted/runtime/local-js-debug-launcher.sh',__ynxJsLaunch:'6b059717-80f9-4d94-83e7-af6cd017a063',env:{YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063',YNX_WORKSPACE_MODE:'local',YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_CREDENTIAL:'f'.repeat(64)}});
const projectId=config().env.YNX_LOCAL_PROJECT_ID;
test('same-path project replacement during JavaScript terminal creation cannot start the original command',async()=>{
 const {manager,contribution}=fixture(),value=session(),context={mode:'local',workspace:'/project',projectId:config().env.YNX_LOCAL_PROJECT_ID};let release,entered,starts=0,commands=0,disposed=0;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);contribution.context.getContext=async()=>context;
 value.terminalServer={async newTerminal(){entered();await gate;return{dispose(){disposed++;},async start(){starts++;},async executeCommand(){commands++;}};},async open(){}};
 manager.onDidCreateDebugSessionEmitter.fire(value);const pending=value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}});
 await started;context.projectId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';release();await assert.rejects(pending,/project.*changed/i);
 assert.equal(starts,0);assert.equal(commands,0);assert.equal(disposed,1);contribution.onStop();
});
for(const currentId of [undefined,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])test(`local JavaScript terminal refuses ${currentId?'different':'missing'} project identity`,async()=>{
 const {manager,contribution}=fixture(),value=session();let created=0,fallbacks=0;
 contribution.context.getContext=async()=>({mode:'local',workspace:'/project',projectId:currentId});value.runInTerminal=async()=>fallbacks++;
 value.terminalServer={async newTerminal(){created++;}};manager.onDidCreateDebugSessionEmitter.fire(value);
 await assert.rejects(value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}}),/project.*identity|project.*changed/i);
 assert.equal(created,0);assert.equal(fallbacks,0);contribution.onStop();
});
function session(configuration=config(),folder='file:///project'){const value=new DebugSession();value.data={id:'session',options:{configuration,workspaceFolderUri:folder}};return value;}
function fixture(mode='local'){const manager=new DebugSessionManager(),contribution=new LocalJsDebugTerminalContribution({getContext:async()=>({mode,workspace:'/project',projectId})},manager);contribution.initialize();return{manager,contribution};}
test('stalled project context cannot hold or later start an owned JavaScript terminal',async()=>{
 for(const stallAt of [1,3,4]){
  const {manager,contribution}=fixture(),value=session();contribution.contextTimeoutMs=20;let reads=0,release,created=0,started=0,commands=0,disposed=0,closed=0;
  contribution.context.getContext=()=>++reads===stallAt?new Promise(resolve=>release=resolve):Promise.resolve({mode:'local',workspace:'/project',projectId});
  value.terminalServer={async newTerminal(){created++;return{terminalId:456,shellTerminalServer:{async close(){closed++;}},dispose(){disposed++;},async start(){started++;},async executeCommand(){commands++;}};},async open(){}};
  manager.onDidCreateDebugSessionEmitter.fire(value);const pending=value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}});
  const outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('stalled'),100))]);
  if(outcome==='stalled'){release({mode:'local',workspace:'/project'});await pending.catch(()=>{});contribution.onStop();assert.fail('project query did not expire');}
  assert.match(outcome?.message||'',/timed out/i);release({mode:'local',workspace:'/project'});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(created,stallAt>1?1:0);assert.equal(disposed,stallAt===3?1:0);assert.equal(started,stallAt===4?1:0);assert.equal(closed,stallAt===4?1:0);assert.equal(commands,0);contribution.onStop();
 }
});
test('actual Theia startup initializes the real debug session manager exactly once',async()=>{
 const manager=new DebugSessionManager(),contribution=new LocalJsDebugTerminalContribution({getContext:async()=>({mode:'local',workspace:'/project'})},manager),value=session(),original=value.runInTerminal;
 const {readFile}=await import('node:fs/promises'),source=await readFile(r.resolve('@theia/core/lib/browser/frontend-application'),'utf8');
 const begin=source.indexOf('    async startContributions() {'),end=source.indexOf('    /**\n     * Stop the frontend application contributions.',begin);assert.ok(begin>=0&&end>begin);
 const start=Function('return ({'+source.slice(begin,end).trim()+'})')().startContributions;
 const app={contributions:{getContributions:()=>[contribution]},measureContribution:(_c,_name,task)=>task(),measure:(_name,task)=>task(),commands:{onStart(){}},keybindings:{onStart(){}},menus:{onStart(){}},logger:{error(){assert.fail('startup failed');}}};
 await start.call(app);await start.call(app);manager.onDidCreateDebugSessionEmitter.fire(value);
 assert.notEqual(value.runInTerminal,original);assert.equal(contribution.records.size,1);manager.onDidDestroyDebugSessionEmitter.fire(value);assert.equal(value.runInTerminal,original);contribution.onStop();
});
test('unknown original JavaScript terminal close is not dispatched again',async()=>{
 const {contribution}=fixture(),failure=Error('original close unknown');let calls=0;
 const terminal={terminalId:7,shellTerminalServer:{async close(){calls++;throw failure;}}};
 await assert.rejects(contribution.closeTerminal(terminal),error=>error===failure);await assert.rejects(contribution.closeTerminal(terminal),error=>error===failure);
 assert.equal(calls,1);contribution.onStop();
});
test('JavaScript launch and terminal cleanup failures both retain their original causes',async()=>{
 const {manager,contribution}=fixture(),value=session(),primary=Error('original launch failed'),cleanup=Error('original terminal close unknown');let closes=0;
 const terminal={terminalId:7,start:async()=>{throw primary;},shellTerminalServer:{async close(){closes++;throw cleanup;}}};
 value.terminalServer={async newTerminal(){return terminal;}};manager.onDidCreateDebugSessionEmitter.fire(value);
 await assert.rejects(value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}}),error=>error instanceof AggregateError&&error.cause===primary&&error.errors[0]===primary&&error.errors[1]===cleanup);
 manager.onDidDestroyDebugSessionEmitter.fire(value);await new Promise(resolve=>setImmediate(resolve));assert.equal(closes,1);contribution.onStop();
});
test('lost JavaScript shell close acknowledgement settles without another close or launch',async()=>{
 const {manager,contribution}=fixture(),value=session(),primary=Error('original launch failed');let closes=0,created=0,release;contribution.cleanupTimeoutMs=10;
 const terminal={terminalId:7,start:async()=>{throw primary;},shellTerminalServer:{close(){closes++;return new Promise(resolve=>release=resolve);}}};
 value.terminalServer={async newTerminal(){created++;return terminal;}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}},pending=value.runInTerminal(request);
 const outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
 if(outcome==='hung')release();assert.notEqual(outcome,'hung');assert.ok(outcome instanceof AggregateError);assert.equal(outcome.cause,primary);assert.match(outcome.errors[1].message,/close.*timed out/i);
 await assert.rejects(value.runInTerminal(request),/unresolved/);release();await new Promise(resolve=>setImmediate(resolve));assert.equal(closes,1);assert.equal(created,1);contribution.onStop();
});
test('an unknown shell cleanup blocks the next launch even before command input',async()=>{
 const {manager,contribution}=fixture(),value=session(),primary=Error('terminal start failed'),cleanup=Error('original close outcome unknown');let created=0,closes=0;
 const terminal={terminalId:7,start:async()=>{throw primary;},shellTerminalServer:{async close(){closes++;throw cleanup;}}};
 value.terminalServer={async newTerminal(){created++;return terminal;}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}};
 try {
  await assert.rejects(value.runInTerminal(request),error=>error instanceof AggregateError&&error.cause===primary&&error.errors[1]===cleanup);
  await assert.rejects(value.runInTerminal(request),/unresolved/);
  assert.equal(created,1);assert.equal(closes,1);
 } finally {manager.onDidDestroyDebugSessionEmitter.fire(value);contribution.onStop();}
});
test('real manager creation adapts only current local Node session, native runInTerminal retains execution and live shell PID',async()=>{
 const {manager,contribution}=fixture(),value=session(),shell=spawn('/bin/bash',['--noprofile','--norc'],{stdio:['pipe','pipe','pipe']});let executed;
 try{const terminal={start:async()=>{},title:{label:'Native test'},processId:Promise.resolve(shell.pid),hasChildProcesses:async()=>false,executeCommand:async options=>{executed=options;shell.stdin.write('printf ORIGINAL_EXECUTED\\n\n');}};value.terminalServer={all:[terminal],newTerminal:async options=>{assert.deepEqual(options.env,{X:'preserved'});return terminal;},open:()=>{}};
 const original=value.runInTerminal;manager.onDidCreateDebugSessionEmitter.fire(value);assert.notEqual(value.runInTerminal,original);
 const args={kind:'integrated',title:'Native test',cwd:'/project',args:['node','main.js'],env:{X:'preserved'}};const result=await value.runInTerminal({arguments:args});assert.deepEqual(result,{shellProcessId:shell.pid});assert.equal(executed.args,args.args);assert.equal(executed.env,undefined);process.kill(shell.pid,0);
 manager.onDidDestroyDebugSessionEmitter.fire(value);assert.equal(value.runInTerminal,original);assert.equal(contribution.records.size,0);
 }finally{contribution.onStop();shell.stdin.end();await once(shell,'close');}
});
test('hosted or another workspace keeps native PID response; ordinary and nonmarked terminals remain untouched',async()=>{
 for(const [mode,folder] of [['hosted','file:///project'],['local','file:///another']]){const {manager,contribution}=fixture(mode),value=session(config(),folder);value.terminalServer={all:[{title:{label:'x'},processId:Promise.resolve(123),hasChildProcesses:async()=>false,executeCommand:async()=>{}}],open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);assert.deepEqual(await value.runInTerminal({arguments:{kind:'integrated',title:'x',args:[]}}),{processId:123});contribution.onStop();}
 for(const changed of [{__ynxJsLaunch:undefined},{type:'debugpy'},{request:'attach'},{console:'externalTerminal'},{env:{}}]){const {manager,contribution}=fixture(),value=session({...config(),...changed}),original=value.runInTerminal;manager.onDidCreateDebugSessionEmitter.fire(value);assert.equal(value.runInTerminal,original);contribution.onStop();}
});
test('shutdown restores exact own descriptor and never overwrites another contribution',()=>{const {manager,contribution}=fixture(),value=session();const own=value.runInTerminal.bind(value);Object.defineProperty(value,'runInTerminal',{configurable:true,writable:true,value:own});manager.onDidCreateDebugSessionEmitter.fire(value);contribution.onStop();assert.equal(value.runInTerminal,own);contribution.onStop();const next=fixture(),other=session();next.manager.onDidCreateDebugSessionEmitter.fire(other);const replacement=()=>{};other.runInTerminal=replacement;next.contribution.onStop();assert.equal(other.runInTerminal,replacement);});
test('supervised noDebug terminal never supplies a shell PID for adapter liveness or termination',async()=>{
 const {manager,contribution}=fixture(),value=session({...config(),noDebug:true});
 let executed=false;value.terminalServer={newTerminal:async()=>({start:async()=>{},processId:Promise.resolve(321),executeCommand:async()=>{executed=true;}}),open(){}};
 manager.onDidCreateDebugSessionEmitter.fire(value);
 assert.deepEqual(await value.runInTerminal({arguments:{kind:'integrated',title:'run',args:[]}}),{});assert.equal(executed,true);contribution.onStop();
});

test('real PTY receives launch env without shell command, output or history exposure; stdin and owned close remain usable',async()=>{
 const {mkdtempSync,writeFileSync,readFileSync,rmSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const pty=r('node-pty'),{ShellCommandBuilder}=r('@theia/process/lib/common/shell-command-builder'),builder=new ShellCommandBuilder();
 const root=mkdtempSync(join(tmpdir(),'ynx-js-private-terminal-')),history=join(root,'history'),target=join(root,'target.cjs');
 const secret='f'.repeat(64);writeFileSync(target,`if(process.env.YNX_JS_DEBUG_CREDENTIAL!==${JSON.stringify(secret)}||process.env.NODE_OPTIONS!=='--no-warnings'||process.env.USER_CHOICE!=='kept')process.exit(19);console.log('ENV_OK');require('readline').createInterface({input:process.stdin}).once('line',line=>{console.log('INPUT_'+line);process.exit(0)});`);
 const {manager,contribution}=fixture();const value=session();let processTerminal,output='',command,created=0,closed,backendClosed=0;
 const until=async check=>{for(let i=0;i<200;i++){if(check())return;await new Promise(ok=>setTimeout(ok,10))}throw Error('PTY wait timed out')};
 try{
 value.terminalServer={newTerminal:async options=>{created++;processTerminal=pty.spawn('/bin/bash',['--noprofile','--norc','-i'],{cwd:root,env:{...process.env,...options.env,PS1:'QA> ',HISTFILE:history,HISTCONTROL:'',HISTSIZE:'100'},cols:120,rows:30});processTerminal.onData(data=>output+=data);closed=new Promise(ok=>processTerminal.onExit(ok));return{terminalId:1234,processId:Promise.resolve(processTerminal.pid),start:async()=>until(()=>output.includes('QA> ')),shellTerminalServer:{close:async id=>{assert.equal(id,1234);backendClosed++;processTerminal.kill('SIGHUP');}},executeCommand:async options=>{command=builder.buildCommand({executable:'/bin/bash'},options);processTerminal.write(command+'\n');}}},open(){},all:[{title:{label:'same'},hasChildProcesses:async()=>false}]};
 manager.onDidCreateDebugSessionEmitter.fire(value);
 const result=await value.runInTerminal({arguments:{kind:'integrated',title:'same',cwd:root,args:[process.execPath,target],env:{YNX_JS_DEBUG_CREDENTIAL:secret,NODE_OPTIONS:'--no-warnings',USER_CHOICE:'kept'}}});
 assert.deepEqual(result,{shellProcessId:processTerminal.pid});assert.equal(created,1);await until(()=>output.includes('ENV_OK'));processTerminal.write('works\n');await until(()=>output.includes('INPUT_works'));processTerminal.write('history -w\n');await until(()=>output.includes('QA> ',output.indexOf('INPUT_works')));await new Promise(ok=>setTimeout(ok,50));
 const stored=readFileSync(history,'utf8');for(const text of [command,output,stored]){assert.equal(text.includes(secret),false);assert.equal(text.includes('YNX_JS_DEBUG_CREDENTIAL'),false);assert.equal(text.includes('NODE_OPTIONS'),false)}
 manager.onDidDestroyDebugSessionEmitter.fire(value);await closed;assert.equal(backendClosed,1);assert.ok(output.includes('INPUT_works'));
 }finally{contribution.onStop();if(processTerminal){try{processTerminal.kill('SIGKILL')}catch{}await closed}rmSync(root,{recursive:true,force:true})}
});
test('destroy during terminal creation prevents start; destroy during start closes only owned shell without command',async()=>{
 for(const phase of ['create','start']){
 const {manager,contribution}=fixture(),value=session();let release,started=0,executed=0,disposed=0,closes=0;
 const gate=new Promise(ok=>release=ok);const terminal={terminalId:456,processId:Promise.resolve(123),dispose(){disposed++},start:async()=>{started++;if(phase==='start')await gate},executeCommand:async()=>{executed++},shellTerminalServer:{close:async id=>{assert.equal(id,456);closes++}}};
 value.terminalServer={newTerminal:async()=>{if(phase==='create')await gate;return terminal},open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const pending=value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}});await new Promise(ok=>setTimeout(ok,0));manager.onDidDestroyDebugSessionEmitter.fire(value);release();await assert.rejects(pending,/has ended/);assert.equal(executed,0);
 if(phase==='create'){assert.equal(started,0);assert.equal(disposed,1)}else assert.ok(closes>=1);contribution.onStop();
 }
});
test('a lost terminal widget creation reply never starts or replaces its late widget',async()=>{
 const {manager,contribution}=fixture(),value=session();let release,created=0,started=0,commands=0,disposed=0;contribution.creationTimeoutMs=10;
 value.terminalServer={newTerminal(){created++;return new Promise(resolve=>release=resolve);},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}},pending=value.runInTerminal(request),outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
 const late={dispose(){disposed++;},async start(){started++;},async executeCommand(){commands++;}};
 if(outcome==='hung')release(late);assert.notEqual(outcome,'hung');assert.match(outcome?.message||'',/creation.*timed out/i);
 await assert.rejects(value.runInTerminal(request),/unresolved/);release(late);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(created,1);assert.equal(started,0);assert.equal(commands,0);assert.equal(disposed,0);contribution.onStop();
});
test('a lost terminal start reply preserves the original shell and never dispatches another',async()=>{
 const {manager,contribution}=fixture(),value=session();let release,created=0,starts=0,commands=0,closes=0;
 contribution.startTimeoutMs=10;const terminal={terminalId:456,start(){starts++;return new Promise(resolve=>release=resolve);},async executeCommand(){commands++;},shellTerminalServer:{async close(){closes++;}}};
 value.terminalServer={async newTerminal(){created++;return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}},pending=value.runInTerminal(request),outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
 if(outcome==='hung')release();assert.notEqual(outcome,'hung');assert.match(outcome?.message||'',/start.*timed out/i);
 await assert.rejects(value.runInTerminal(request),/unresolved/i);manager.onDidDestroyDebugSessionEmitter.fire(value);release();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(created,1);assert.equal(starts,1);assert.equal(commands,0);assert.equal(closes,0);contribution.onStop();
});
test('ending a session while terminal start is unresolved does not close an unconfirmed shell',async()=>{
 const {manager,contribution}=fixture(),value=session();let release,entered,closes=0,commands=0;
 contribution.startTimeoutMs=20;const started=new Promise(resolve=>entered=resolve),terminal={terminalId:456,start(){entered();return new Promise(resolve=>release=resolve);},async executeCommand(){commands++;},shellTerminalServer:{async close(){closes++;}}};
 value.terminalServer={async newTerminal(){return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const pending=value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}});await started;manager.onDidDestroyDebugSessionEmitter.fire(value);
 await assert.rejects(pending,/start.*timed out/i);release();await new Promise(resolve=>setImmediate(resolve));assert.equal(closes,0);assert.equal(commands,0);contribution.onStop();
});
test('a lost terminal open reply settles without command input or another launch',async()=>{
 const {manager,contribution}=fixture(),value=session();let release,created=0,commands=0,closes=0,opens=0;
 contribution.openTimeoutMs=10;const terminal={terminalId:456,async start(){},async executeCommand(){commands++;},shellTerminalServer:{async close(){closes++;}}};
 value.terminalServer={async newTerminal(){created++;return terminal;},open(){opens++;return new Promise(resolve=>release=resolve);}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}},pending=value.runInTerminal(request),outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
 if(outcome==='hung')release();assert.notEqual(outcome,'hung');assert.match(outcome?.message||'',/open.*timed out/i);
 await assert.rejects(value.runInTerminal(request),/unresolved/i);release();await new Promise(resolve=>setImmediate(resolve));manager.onDidDestroyDebugSessionEmitter.fire(value);
 assert.equal(created,1);assert.equal(opens,1);assert.equal(commands,0);assert.equal(closes,1);contribution.onStop();
});
test('a timed out terminal open retains an unconfirmed shell close without replay',async()=>{
 const {manager,contribution}=fixture(),value=session(),failure=Error('original close unavailable');let release,created=0,closes=0,commands=0;
 contribution.openTimeoutMs=10;const terminal={terminalId:456,async start(){},async executeCommand(){commands++;},shellTerminalServer:{async close(){closes++;throw failure;}}};
 value.terminalServer={async newTerminal(){created++;return terminal;},open(){return new Promise(resolve=>release=resolve);}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}};await assert.rejects(value.runInTerminal(request),error=>error instanceof AggregateError&&/open.*timed out/i.test(error.cause.message)&&error.errors[1]===failure);
 await assert.rejects(value.runInTerminal(request),/unresolved/i);release();await new Promise(resolve=>setImmediate(resolve));manager.onDidDestroyDebugSessionEmitter.fire(value);
 assert.equal(created,1);assert.equal(closes,1);assert.equal(commands,0);contribution.onStop();
});
test('a missing shell identity after start is an unresolved close, not permission to relaunch',async()=>{
 const {manager,contribution}=fixture(),value=session(),failure=Error('open failed');let created=0,closes=0;
 const terminal={async start(){},shellTerminalServer:{async close(){closes++;}}};value.terminalServer={async newTerminal(){created++;return terminal;},async open(){throw failure;}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}};
 try{await assert.rejects(value.runInTerminal(request),error=>error instanceof AggregateError&&error.cause===failure&&/identity.*unavailable/i.test(error.errors[1].message));
  await assert.rejects(value.runInTerminal(request),/unresolved/i);terminal.terminalId=456;await assert.rejects(contribution.closeTerminal(terminal),/identity.*unavailable/i);assert.equal(created,1);assert.equal(closes,0);
 }finally{manager.onDidDestroyDebugSessionEmitter.fire(value);contribution.onStop();}
});
test('a replaced terminal identity is never closed as the original debug shell',async()=>{
 const {manager,contribution}=fixture(),value=session(),failure=Error('open failed');let created=0;const closes=[];
 const terminal={terminalId:456,async start(){},shellTerminalServer:{async close(id){closes.push(id);}}};value.terminalServer={async newTerminal(){created++;return terminal;},async open(){terminal.terminalId=789;throw failure;}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}};
 try{await assert.rejects(value.runInTerminal(request),error=>error instanceof AggregateError&&error.cause===failure&&/identity.*changed/i.test(error.errors[1].message));
  await assert.rejects(value.runInTerminal(request),/unresolved/i);assert.equal(created,1);assert.deepEqual(closes,[]);
 }finally{manager.onDidDestroyDebugSessionEmitter.fire(value);contribution.onStop();}
});
test('a replaced terminal server is never used to close the original debug shell',async()=>{
 const {manager,contribution}=fixture(),value=session(),failure=Error('open failed');const closes=[];
 const terminal={terminalId:456,async start(){},shellTerminalServer:{async close(id){closes.push(['original',id]);}}};value.terminalServer={async newTerminal(){return terminal;},async open(){terminal.shellTerminalServer={async close(id){closes.push(['replacement',id]);}};throw failure;}};manager.onDidCreateDebugSessionEmitter.fire(value);
 try{await assert.rejects(value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}}),error=>error instanceof AggregateError&&error.cause===failure&&/identity.*changed/i.test(error.errors[1].message));assert.deepEqual(closes,[]);}
 finally{manager.onDidDestroyDebugSessionEmitter.fire(value);contribution.onStop();}
});
test('destroy while the debug terminal is opening never executes its original command',async()=>{
 const {manager,contribution}=fixture(),value=session();let release,entered,executed=0,closes=0;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 const terminal={terminalId:456,processId:Promise.resolve(123),start:async()=>{},executeCommand:async()=>{executed++;},shellTerminalServer:{async close(){closes++;}}};
 value.terminalServer={async newTerminal(){return terminal;},async open(){entered();await gate;}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const pending=value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}});await started;
 manager.onDidDestroyDebugSessionEmitter.fire(value);release();await assert.rejects(pending,/has ended/);
 assert.equal(executed,0);assert.equal(closes,1);contribution.onStop();
});
test('owned JavaScript launch cannot report a shell PID when its original terminal input fails',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session(),failure=Error('original input commit failed');let writes=0,closes=0;
 class Widget{}Widget.prototype.start=async()=>{};Widget.prototype.sendText=function(){};installOn(Widget.prototype);
 const terminal=new Widget();Object.assign(terminal,{options:{},terminalId:456,processId:Promise.resolve(123),start:async()=>{},executeCommand:async function(){this.sendText('original command\n');},
  waitForConnection:{promise:Promise.resolve({getWriteBuffer(){return{writeString(){writes++;return this;},commit(){throw failure;}};}})},shellTerminalServer:{async close(){closes++;}}});
 value.terminalServer={async newTerminal(){return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 await assert.rejects(value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}}),error=>error===failure);
 await assert.rejects(value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}}),/unresolved input outcome/);
 assert.equal(writes,1);assert.equal(closes,1);manager.onDidDestroyDebugSessionEmitter.fire(value);contribution.onStop();
});
test('a concurrent launch cannot overtake an unresolved original input failure',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session();
 let connect,created=0,writes=0;const failure=Error('original input commit failed');
 class Widget{}Widget.prototype.start=async()=>{};Widget.prototype.sendText=function(){};installOn(Widget.prototype);
 const connection=new Promise(resolve=>connect=resolve);
 value.terminalServer={async newTerminal(){const terminal=new Widget();created++;Object.assign(terminal,{options:{},terminalId:455+created,processId:Promise.resolve(123),start:async()=>{},executeCommand:async function(){this.sendText('original\n');},
  waitForConnection:{promise:connection},shellTerminalServer:{async close(){}}});return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}},first=value.runInTerminal(request).then(()=>null,error=>error);await new Promise(resolve=>setImmediate(resolve));
 const second=value.runInTerminal(request).then(()=>null,error=>error);await new Promise(resolve=>setImmediate(resolve));const createdBeforeFailure=created;
 connect({getWriteBuffer(){return{writeString(){writes++;return this;},commit(){throw failure;}};}});
 assert.equal(await first,failure);assert.match((await second).message,/unresolved input outcome/);assert.equal(createdBeforeFailure,1);
 assert.equal(created,1);assert.equal(writes,1);contribution.onStop();
});
test('concurrent owned launches proceed in order after the first input succeeds',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session();let connect,created=0;const writes=[];
 class Widget{}Widget.prototype.start=async()=>{};Widget.prototype.sendText=function(){};installOn(Widget.prototype);
 const gate=new Promise(resolve=>connect=resolve),connection={getWriteBuffer(){return{writeString(text){writes.push(text);return this;},commit(){}};}};
 value.terminalServer={async newTerminal(){const n=++created,terminal=new Widget();Object.assign(terminal,{options:{},terminalId:455+n,processId:Promise.resolve(120+n),start:async()=>{},executeCommand:async function(){this.sendText('command '+n);},
  waitForConnection:{promise:n===1?gate:Promise.resolve(connection)},shellTerminalServer:{async close(){}}});return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}},first=value.runInTerminal(request);await new Promise(resolve=>setImmediate(resolve));
 const second=value.runInTerminal(request);await new Promise(resolve=>setImmediate(resolve));assert.equal(created,1);
 connect(connection);assert.deepEqual(await first,{shellProcessId:121});assert.deepEqual(await second,{shellProcessId:122});assert.deepEqual(writes,['command 1','command 2']);contribution.onStop();
});
test('ending a session releases a queued launch without creating a terminal',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session();let connect,created=0,writes=0;
 class Widget{}Widget.prototype.start=async()=>{};Widget.prototype.sendText=function(){};installOn(Widget.prototype);
 const terminal=new Widget();Object.assign(terminal,{options:{},terminalId:456,processId:Promise.resolve(123),start:async()=>{},executeCommand:async function(){this.sendText('original');},
  waitForConnection:{promise:new Promise(resolve=>connect=resolve)},shellTerminalServer:{async close(){}}});
 value.terminalServer={async newTerminal(){created++;return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}},first=value.runInTerminal(request).then(()=>null,error=>error);await new Promise(resolve=>setImmediate(resolve));
 const second=value.runInTerminal(request).then(()=>null,error=>error);await new Promise(resolve=>setImmediate(resolve));manager.onDidDestroyDebugSessionEmitter.fire(value);
 assert.match((await second).message,/has ended/);assert.equal(created,1);
 connect({getWriteBuffer(){return{writeString(){writes++;return this;},commit(){}};}});assert.match((await first).message,/unavailable|has ended/);assert.equal(writes,0);contribution.onStop();
});
test('connection failure and debug cleanup share one original shell close',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment');
 const {TerminalWidgetImpl}=r('@theia/terminal/lib/browser/terminal-widget-impl'),{Deferred}=r('@theia/core/lib/common/promise-util');
 for(const fail of [false,true]){
  const {manager,contribution}=fixture(),value=session();let closes=0,onExit;const failure=Error('original shell close unknown');
  class Widget{}Widget.prototype.start=TerminalWidgetImpl.prototype.start;installOn(Widget.prototype,10);
  const terminal=new Widget();Object.assign(terminal,{options:{},kind:'debug',createTerminal:async()=>17,resizeTerminalProcess(){},connectTerminalProcess(){this.waitForConnection=new Deferred();},
   terminalWatcher:{onTerminalExit(fn){onExit=fn;return{dispose(){onExit=undefined;}};}},shellTerminalServer:{async close(){closes++;if(fail)throw failure;onExit?.({terminalId:17});},async onAttachAttempted(){}},onDidOpenEmitter:{fire(){}},onDidOpenFailureEmitter:{fire(){}}});
  Object.defineProperty(terminal,'terminalId',{get(){return this._terminalId;}});
  value.terminalServer={async newTerminal(){return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
  await assert.rejects(value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}}),error=>{
   if(fail){assert.ok(error instanceof AggregateError);assert.equal(error.errors[1],failure);assert.ok(error.cause instanceof AggregateError);}
   else assert.match(error.message,/timed out/);return true;
  });assert.equal(closes,1);contribution.onStop();
 }
});
test('lost original shell creation reply blocks another debug launch in the same session',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session();let creates=0,terminals=0;
 const lost=Error('original shell creation reply lost');class Widget{}Widget.prototype.start=async function(){return this.shellTerminalServer.create();};installOn(Widget.prototype);
 value.terminalServer={async newTerminal(){terminals++;const terminal=new Widget();terminal.options={};terminal.shellTerminalServer={async create(){creates++;throw lost;}};return terminal;},async open(){}};
 manager.onDidCreateDebugSessionEmitter.fire(value);const request={arguments:{kind:'integrated',args:[],env:{}}};
 await assert.rejects(value.runInTerminal(request),error=>error===lost);
 await assert.rejects(value.runInTerminal(request),/unresolved/);assert.equal(creates,1);assert.equal(terminals,1);contribution.onStop();
});
test('a falsy lost shell creation reply retains the original JavaScript terminal',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session();let creates=0,closes=0,terminal;
 class Widget{}Widget.prototype.start=async function(){return this.shellTerminalServer.create();};installOn(Widget.prototype);
 value.terminalServer={async newTerminal(){terminal=new Widget();terminal.options={};terminal.terminalId=-1;terminal.shellTerminalServer={async create(){creates++;throw undefined;},async close(){closes++;}};return terminal;},async open(){}};
 manager.onDidCreateDebugSessionEmitter.fire(value);const request={arguments:{kind:'integrated',args:[],env:{}}};
 const first=await value.runInTerminal(request).then(()=>({ok:true}),error=>({error}));
 assert.equal(Object.hasOwn(first,'error'),true);assert.equal(first.error,undefined);
 assert.equal(contribution.records.get(value).unconfirmedTerminals.has(terminal),true);
 await assert.rejects(value.runInTerminal(request),/unresolved/);assert.equal(creates,1);assert.equal(closes,0);contribution.onStop();
});
test('the read-only terminal inspection survives the original debug session ending',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session();let creates=0,closes=0,terminal;
 const lost=Error('original shell creation reply lost'),messages=[],handlers=new Map();
 class Widget{}Widget.prototype.start=async function(){return this.shellTerminalServer.create();};installOn(Widget.prototype);
 value.terminalServer={async newTerminal(){terminal=new Widget();terminal.id='owned-js-terminal';terminal.options={};terminal.terminalId=-1;terminal.shellTerminalServer={async create(){creates++;throw lost;},async close(){closes++;}};return terminal;},async open(){assert.fail('inspection must not open the terminal');}};
 contribution.terminals={get all(){return terminal?[terminal]:[];}};contribution.messages={async info(text){messages.push(text);}};
 contribution.registerCommands({registerCommand(command,handler){handlers.set(command.id,handler);}});
 manager.onDidCreateDebugSessionEmitter.fire(value);await assert.rejects(value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}}),error=>error===lost);
 manager.onDidDestroyDebugSessionEmitter.fire(value);assert.equal(contribution.records.size,0);
 await handlers.get('ynx.debug.inspectUnconfirmedJsTerminals').execute();assert.match(messages[0],/owned-js-terminal/);assert.equal(creates,1);assert.equal(closes,0);
 terminal.isDisposed=true;await handlers.get('ynx.debug.inspectUnconfirmedJsTerminals').execute();assert.match(messages[1],/does not confirm/i);assert.equal(creates,1);assert.equal(closes,0);contribution.onStop();
});
test('a widget arriving after a lost creation reply is inspectable without starting it',async()=>{
 const {manager,contribution}=fixture(),value=session(),messages=[],handlers=new Map();let reply,starts=0,closes=0,terminal;
 contribution.creationTimeoutMs=10;contribution.terminals={get all(){return terminal?[terminal]:[];}};contribution.messages={async info(text){messages.push(text);}};
 contribution.registerCommands({registerCommand(command,handler){handlers.set(command.id,handler);}});
 value.terminalServer={newTerminal(){return new Promise(resolve=>reply=resolve);},open(){assert.fail('inspection must not open the terminal');}};
 manager.onDidCreateDebugSessionEmitter.fire(value);await assert.rejects(value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}}),/creation.*timed out/i);
 manager.onDidDestroyDebugSessionEmitter.fire(value);terminal={id:'late-js-terminal',async start(){starts++;},dispose(){closes++;}};reply(terminal);await new Promise(resolve=>setImmediate(resolve));
 await handlers.get('ynx.debug.inspectUnconfirmedJsTerminals').execute();assert.match(messages[0],/late-js-terminal/);assert.equal(starts,0);assert.equal(closes,0);contribution.onStop();
});
test('actual Theia widget manager retains the inspectable original after session destruction',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{WidgetManager}=r('@theia/core/lib/browser/widget-manager'),{Widget}=r('@theia/core/lib/browser/widgets');
 const {TerminalFrontendContribution}=r('@theia/terminal/lib/browser/terminal-frontend-contribution'),{TERMINAL_WIDGET_FACTORY_ID}=r('@theia/terminal/lib/browser/terminal-widget-impl');
 const {manager,contribution}=fixture(),value=session(),widgets=new WidgetManager(),service=Object.create(TerminalFrontendContribution.prototype),messages=[];
 const lost=Error('original create reply lost');let terminal,creates=0,closes=0;
 class OwnedWidget extends Widget{async start(){return this.shellTerminalServer.create();}}installOn(OwnedWidget.prototype);
 widgets.factoryProvider={getContributions:()=>[{id:TERMINAL_WIDGET_FACTORY_ID,async createWidget(options){terminal=new OwnedWidget();terminal.id='actual-owned-widget';terminal.options=options;terminal.terminalId=-1;terminal.shellTerminalServer={async create(){creates++;throw lost;},async close(){closes++;}};return terminal;}}]};
 service.widgetManager=widgets;service.open=()=>assert.fail('inspection must not open a terminal');contribution.terminals=service;contribution.messages={async info(text){messages.push(text);}};value.terminalServer=service;
 try{
  manager.onDidCreateDebugSessionEmitter.fire(value);await assert.rejects(value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}}),error=>error===lost);
  manager.onDidDestroyDebugSessionEmitter.fire(value);assert.equal(service.all.includes(terminal),true);await contribution.inspectUnconfirmedTerminals();
  assert.match(messages[0],/actual-owned-widget/);assert.equal(creates,1);assert.equal(closes,0);
 }finally{terminal?.dispose();contribution.onStop();}
});
test('an uncertain JavaScript shell start is retained even when a numeric terminal id appeared',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session();let creates=0,closes=0,terminal;
 const lost=Error('original shell start unknown');class Widget{}Widget.prototype.start=async function(){this.terminalId=77;return this.shellTerminalServer.create();};installOn(Widget.prototype);
 value.terminalServer={async newTerminal(){terminal=new Widget();terminal.options={};terminal.terminalId=-1;terminal.shellTerminalServer={async create(){creates++;throw lost;},async close(){closes++;}};return terminal;},async open(){}};
 manager.onDidCreateDebugSessionEmitter.fire(value);const request={arguments:{kind:'integrated',args:[],env:{}}};
 await assert.rejects(value.runInTerminal(request),error=>error===lost);
 assert.equal(contribution.records.get(value).unconfirmedTerminals.has(terminal),true);
 await assert.rejects(value.runInTerminal(request),/unresolved/);assert.equal(creates,1);assert.equal(closes,0);contribution.onStop();
});
test('project switch during terminal creation prevents starting the old project command',async()=>{
 const {manager,contribution}=fixture(),value=session();let workspace='/project',release,entered,starts=0,commands=0,disposed=0;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 contribution.context.getContext=async()=>({mode:'local',workspace,projectId});
 value.terminalServer={async newTerminal(){entered();await gate;return{dispose(){disposed++;},async start(){starts++;},async executeCommand(){commands++;}};},async open(){}};
 manager.onDidCreateDebugSessionEmitter.fire(value);const pending=value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}});
 await started;workspace='/other';release();await assert.rejects(pending,/project.*changed/i);assert.equal(starts,0);assert.equal(commands,0);assert.equal(disposed,1);contribution.onStop();
});
test('project switch during Theia process lookup prevents the original terminal write',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session();
 const {TerminalWidgetImpl}=r('@theia/terminal/lib/browser/terminal-widget-impl');let workspace='/project',release,entered,writes=0,closes=0;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);contribution.context.getContext=async()=>({mode:'local',workspace,projectId});
 class Widget{}Widget.prototype.start=async()=>{};Widget.prototype.sendText=function(){};Widget.prototype.executeCommand=TerminalWidgetImpl.prototype.executeCommand;installOn(Widget.prototype);
 const terminal=new Widget();Object.assign(terminal,{options:{},terminalId:456,processId:Promise.resolve(123),shellCommandBuilder:{buildCommand:()=> 'original'},resetCommandOutputMarker(){},start:async()=>{},
  waitForConnection:{promise:Promise.resolve({getWriteBuffer(){return{writeString(){writes++;return this;},commit(){}};}})},shellTerminalServer:{async close(){closes++;}}});
 Object.defineProperty(terminal,'processInfo',{get(){entered();return gate;}});value.terminalServer={async newTerminal(){return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const pending=value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}});await started;workspace='/other';release({});
 await assert.rejects(pending,/project.*changed/i);assert.equal(writes,0);assert.equal(closes,1);contribution.onStop();
});
test('terminal replacement during process lookup never receives the original debug command',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session(),{TerminalWidgetImpl}=r('@theia/terminal/lib/browser/terminal-widget-impl');let release,entered,writes=0,closes=0;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);class Widget{}Widget.prototype.start=async()=>{};Widget.prototype.sendText=function(){};Widget.prototype.executeCommand=TerminalWidgetImpl.prototype.executeCommand;installOn(Widget.prototype);
 const terminal=new Widget();Object.assign(terminal,{options:{},terminalId:456,processId:Promise.resolve(123),shellCommandBuilder:{buildCommand:()=> 'original'},resetCommandOutputMarker(){},start:async()=>{},waitForConnection:{promise:Promise.resolve({getWriteBuffer(){return{writeString(){writes++;return this;},commit(){}};}})},shellTerminalServer:{async close(){closes++;}}});
 Object.defineProperty(terminal,'processInfo',{get(){entered();return gate;}});value.terminalServer={async newTerminal(){return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 try{const pending=value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}});await started;terminal.terminalId=789;release({});await assert.rejects(pending,error=>error instanceof AggregateError&&/identity.*changed/i.test(error.cause.message));assert.equal(writes,0);assert.equal(closes,0);}
 finally{manager.onDidDestroyDebugSessionEmitter.fire(value);contribution.onStop();}
});
test('a bound local debug session never falls back to native execution after its project changes',async()=>{
 const {manager,contribution}=fixture(),value=session();let workspace='/project',fallbacks=0;contribution.context.getContext=async()=>({mode:'local',workspace,projectId});
 value.runInTerminal=async()=>{fallbacks++;};value.terminalServer={async newTerminal(){return{async start(){},async executeCommand(){},processId:Promise.resolve(123)};},async open(){}};
 manager.onDidCreateDebugSessionEmitter.fire(value);const request={arguments:{kind:'integrated',args:[],env:{}}};assert.deepEqual(await value.runInTerminal(request),{shellProcessId:123});
 workspace='/other';await assert.rejects(value.runInTerminal(request),/project.*changed/i);assert.equal(fallbacks,0);contribution.onStop();
});
test('owned JavaScript launch refuses an untracked terminal before dispatching a command',async()=>{
 const {manager,contribution}=fixture(),value=session();let commands=0,closes=0;
 const terminal={terminalId:456,sendText(){},start:async()=>{},executeCommand:async()=>{commands++;},shellTerminalServer:{async close(){closes++;}}};
 value.terminalServer={async newTerminal(){return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 await assert.rejects(value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}}),/tracking is unavailable/);
 assert.equal(commands,0);assert.equal(closes,1);manager.onDidDestroyDebugSessionEmitter.fire(value);contribution.onStop();
});
test('owned JavaScript launch waits for the original terminal input before returning its shell PID',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session();let connect,writes=0;
 const {TerminalWidgetImpl}=r('@theia/terminal/lib/browser/terminal-widget-impl');
 class Widget{}Widget.prototype.start=async()=>{};Widget.prototype.sendText=function(){};Widget.prototype.executeCommand=TerminalWidgetImpl.prototype.executeCommand;installOn(Widget.prototype);
 const terminal=new Widget();Object.assign(terminal,{options:{},terminalId:456,processId:Promise.resolve(123),processInfo:Promise.resolve({}),shellCommandBuilder:{buildCommand:()=> 'original command'},resetCommandOutputMarker(){},start:async()=>{},
  waitForConnection:{promise:new Promise(resolve=>connect=resolve)},shellTerminalServer:{async close(){}}});
 value.terminalServer={async newTerminal(){return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 let done=false;const run=value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}}).then(result=>{done=true;return result;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(done,false);
 connect({getWriteBuffer(){return{writeString(){writes++;return this;},commit(){}};}});assert.deepEqual(await run,{shellProcessId:123});assert.equal(writes,1);
 manager.onDidDestroyDebugSessionEmitter.fire(value);contribution.onStop();
});
test('a stalled process-info read cannot hang launch or send its command after timeout',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session(),{TerminalWidgetImpl}=r('@theia/terminal/lib/browser/terminal-widget-impl');
 let release,entered,writes=0,closes=0;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);contribution.inputTimeoutMs=10;
 class Widget{}Widget.prototype.start=async()=>{};Widget.prototype.sendText=function(){};Widget.prototype.executeCommand=TerminalWidgetImpl.prototype.executeCommand;installOn(Widget.prototype);
 const terminal=new Widget();Object.assign(terminal,{options:{},terminalId:456,processId:Promise.resolve(123),shellCommandBuilder:{buildCommand:()=> 'original command'},resetCommandOutputMarker(){},start:async()=>{},
  waitForConnection:{promise:Promise.resolve({getWriteBuffer(){return{writeString(){writes++;return this;},commit(){}};}})},shellTerminalServer:{async close(){closes++;}}});
 Object.defineProperty(terminal,'processInfo',{get(){entered();return gate;}});value.terminalServer={async newTerminal(){return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}},pending=value.runInTerminal(request);await started;
 const outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
 if(outcome==='hung')release({});assert.notEqual(outcome,'hung');assert.match(outcome?.message||'',/timed out/i);assert.equal(closes,1);
 await assert.rejects(value.runInTerminal(request),/unresolved/);release({});await new Promise(resolve=>setImmediate(resolve));assert.equal(writes,0);assert.equal(closes,1);contribution.onStop();
});
test('a lost shell PID reply settles a launched JavaScript terminal without replay',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session();let release,writes=0,closes=0,created=0;
 contribution.pidTimeoutMs=10;const pid=new Promise(resolve=>release=resolve);class Widget{}Widget.prototype.start=async()=>{};Widget.prototype.sendText=function(){};installOn(Widget.prototype);
 const terminal=new Widget();Object.assign(terminal,{options:{},terminalId:456,processId:pid,start:async()=>{},executeCommand:async function(){this.sendText('original command');},
  waitForConnection:{promise:Promise.resolve({getWriteBuffer(){return{writeString(){writes++;return this;},commit(){}};}})},shellTerminalServer:{async close(){closes++;}}});
 value.terminalServer={async newTerminal(){created++;return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}},pending=value.runInTerminal(request),outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
 if(outcome==='hung')release(123);assert.notEqual(outcome,'hung');assert.match(outcome?.message||'',/PID.*timed out/i);assert.equal(writes,1);assert.equal(closes,1);
 await assert.rejects(value.runInTerminal(request),/unresolved/);release(123);await new Promise(resolve=>setImmediate(resolve));assert.equal(created,1);assert.equal(writes,1);contribution.onStop();
});
test('a JavaScript terminal PID cannot be returned to a replaced same-path project',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session(),context={mode:'local',workspace:'/project',projectId};
 let release,entered,writes=0,closes=0;const pid=new Promise(resolve=>release=resolve),sent=new Promise(resolve=>entered=resolve);contribution.context.getContext=async()=>context;
 class Widget{}Widget.prototype.start=async()=>{};Widget.prototype.sendText=function(){};installOn(Widget.prototype);
 const terminal=new Widget();Object.assign(terminal,{options:{},terminalId:456,processId:pid,start:async()=>{},executeCommand:async function(){this.sendText('original command');},
  waitForConnection:{promise:Promise.resolve({getWriteBuffer(){return{writeString(){writes++;entered();return this;},commit(){}};}})},shellTerminalServer:{async close(){closes++;}}});
 value.terminalServer={async newTerminal(){return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const request={arguments:{kind:'integrated',args:[],env:{}}},pending=value.runInTerminal(request);await sent;context.projectId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';release(123);
 await assert.rejects(pending,/project.*changed/i);assert.equal(writes,1);assert.equal(closes,1);await assert.rejects(value.runInTerminal(request),/project.*changed|unresolved/i);contribution.onStop();
});
test('ending the original session during Theia process-info lookup prevents terminal input',async()=>{
 const {installOn}=r('../../ynx-workbench/lib/task-terminal-attachment'),{manager,contribution}=fixture(),value=session(),{TerminalWidgetImpl}=r('@theia/terminal/lib/browser/terminal-widget-impl');
 let release,entered,writes=0,closes=0;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 class Widget{}Widget.prototype.start=async()=>{};Widget.prototype.sendText=function(){};Widget.prototype.executeCommand=TerminalWidgetImpl.prototype.executeCommand;installOn(Widget.prototype);
 const terminal=new Widget();Object.assign(terminal,{options:{},terminalId:456,processId:Promise.resolve(123),shellCommandBuilder:{buildCommand:()=> 'original command'},resetCommandOutputMarker(){},start:async()=>{},
  waitForConnection:{promise:Promise.resolve({getWriteBuffer(){return{writeString(){writes++;return this;},commit(){}};}})},shellTerminalServer:{async close(){closes++;}}});
 Object.defineProperty(terminal,'processInfo',{get(){entered();return gate;}});
 value.terminalServer={async newTerminal(){return terminal;},async open(){}};manager.onDidCreateDebugSessionEmitter.fire(value);
 const pending=value.runInTerminal({arguments:{kind:'integrated',args:[],env:{}}});await started;manager.onDidDestroyDebugSessionEmitter.fire(value);release({});
 await assert.rejects(pending,/unavailable|has ended/);assert.equal(writes,0);assert.equal(closes,1);contribution.onStop();
});

test('actual Theia deferred process/channel exit drains output and retains owned widget until explicit close',()=>{
 const {TerminalWidgetImpl}=r('@theia/terminal/lib/browser/terminal-widget-impl');
 const {retainTerminalOutput}=r('../../ynx-workbench/lib/local-js-debug-terminal');
 function widget(){const value=Object.create(TerminalWidgetImpl.prototype);let disposed=0,finished=0,closeKey;const writes=[];Object.defineProperty(value,'isDisposed',{get:()=>disposed>0});value.term={textarea:{},write:(text,callback)=>writes.push(callback)};value.dispose=()=>disposed++;value.finishCurrentCommand=()=>finished++;value._commandHistoryState={currentCommand:'launcher target.js'};value.addKeyListener=(_element,_key,callback)=>closeKey=callback;return{value,writes,get disposed(){return disposed},get finished(){return finished},pressClose:()=>closeKey()}}
 // Negative control is the framework implementation that caused the native loss.
 const baseline=widget();baseline.value.connectionClosed=true;baseline.value.deferredFinalizeCommandHistory();baseline.writes.shift()();assert.equal(baseline.disposed,1);
 for(const alreadyClosed of [true,false]){const owned=widget();retainTerminalOutput(owned.value);owned.value.connectionClosed=alreadyClosed;owned.value.deferredFinalizeCommandHistory();if(!alreadyClosed){assert.equal(owned.value.waitingForConnectionCloseToDispose,true);owned.value.connectionClosed=true;owned.value.finalizeAndDispose()}
 assert.equal(owned.disposed,0);assert.equal(owned.finished,0);owned.writes.shift()();assert.equal(owned.finished,1);assert.equal(owned.disposed,0);assert.equal(owned.value.isAttachedCloseListener,true);owned.value.finalizeAndDispose();assert.equal(owned.writes.length,0);owned.pressClose();assert.equal(owned.disposed,1);
 }
});

test('the real frontend module binds terminal inspection and lifecycle to one contribution',async()=>{
 const {Module}=await import('node:module'),{fileURLToPath}=await import('node:url'),{delimiter}=await import('node:path');
 const oldPath=process.env.NODE_PATH,oldPng=Module._extensions['.png'];
 process.env.NODE_PATH=[fileURLToPath(new URL('../node_modules',import.meta.url)),oldPath].filter(Boolean).join(delimiter);Module._initPaths();
 Module._extensions['.png']=module=>{module.exports='test-asset';};
 const loader=registerHooks({load(url,context,next){return url.endsWith('.css')?{format:'module',source:'export default {};',shortCircuit:true}:next(url,context);}});
 try{
  const frontend=r('../../ynx-workbench/lib/frontend-module').default,entries=[];
  const capture=id=>{const entry={id};entries.push(entry);const chain=new Proxy({}, {get(_target,key){return (...args)=>{if(key==='toDynamicValue')entry.factory=args[0];if(key==='toService')entry.service=args[0];return chain;};}});return chain;};
  frontend.registry(capture,()=>{},()=>true,capture);
  const owned=entries.filter(entry=>entry.id?.description==='YNXLocalJsDebugTerminal');assert.equal(owned.length,1);
  const links=entries.filter(entry=>entry.service===owned[0].id),{CommandContribution}=r('@theia/core/lib/common/command'),{FrontendApplicationContribution}=r('@theia/core/lib/browser');
  assert.equal(links.length,2);assert.ok(links.some(link=>link.id===CommandContribution));assert.ok(links.some(link=>link.id===FrontendApplicationContribution));
  const {Container}=r('@theia/core/shared/inversify'),container=new Container(),notices=[];
  container.bind(owned[0].id).toDynamicValue(owned[0].factory).inSingletonScope();for(const link of links)container.bind(link.id).toService(owned[0].id);
  const originalGet=container.get.bind(container),{TerminalService}=r('@theia/terminal/lib/browser/base/terminal-service'),{MessageService}=r('@theia/core/lib/common/message-service');
  container.get=(id,...args)=>id===owned[0].id?originalGet(id,...args):id===TerminalService?{all:[]}:id===MessageService?{async info(message){notices.push(message);}}:{};
  const commands=container.getAll(CommandContribution)[0],lifecycle=container.getAll(FrontendApplicationContribution)[0];assert.equal(commands,lifecycle);
  const handlers=new Map();commands.registerCommands({registerCommand(command,handler){handlers.set(command.id,handler);}});
  await handlers.get('ynx.debug.inspectUnconfirmedJsTerminals').execute();assert.match(notices[0],/does not confirm/i);
  const workspaceEntries=entries.filter(entry=>typeof entry.factory==='function' && String(entry.factory).includes('bindWorkspaceBoundary'));assert.equal(workspaceEntries.length,1);
  const {Emitter}=r('@theia/core/lib/common/event'),{WorkspaceService}=r('@theia/workspace/lib/browser'),changed=new Emitter();
  const startup=workspaceEntries[0].factory({container:{get:id=>id===WorkspaceService?{onWorkspaceChanged:changed.event}:{warn(){},error(){}}}});
  try{startup.onStart();const guard=r('../../ynx-workbench/lib/workspace-text-edit-adapter').captureWorkspaceBoundary();assert.doesNotThrow(guard);changed.fire();assert.throws(guard,/workspace changed/i);
   startup.onStop();startup.onStart();const next=r('../../ynx-workbench/lib/workspace-text-edit-adapter').captureWorkspaceBoundary();assert.doesNotThrow(next);assert.throws(guard,/workspace changed/i);}
  finally{startup.onStop();changed.dispose();}
 }finally{
  loader.deregister();if(oldPng)Module._extensions['.png']=oldPng;else delete Module._extensions['.png'];
  if(oldPath===undefined)delete process.env.NODE_PATH;else process.env.NODE_PATH=oldPath;Module._initPaths();
 }
});

test('real WorkspaceService and local project context agree on special-character project identity',async t=>{
 const {mkdtemp,realpath,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx 项目 # % ')));t.after(()=>rm(root,{recursive:true,force:true}));
 const {WorkspaceService}=r('@theia/workspace/lib/browser'),URI=r('@theia/core/lib/common/uri').default,{localProjectContext}=r('../../ynx-workbench/lib/local-project-context');
 const {bindWorkspaceBoundary,captureWorkspaceIdentity}=r('../../ynx-workbench/lib/workspace-text-edit-adapter');
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROJECT_ID:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'},context={getContext:async()=>localProjectContext(env,process.platform)};
 const service=new WorkspaceService(),uri=URI.fromComponents({scheme:'file',path:root});service._roots=[{resource:uri}];service._workspace={resource:uri};
 const unbind=bindWorkspaceBoundary(service,context);try{
  const original=await captureWorkspaceIdentity(),binding=JSON.parse(original);assert.equal(binding.projectId,env.YNX_LOCAL_PROJECT_ID);assert.equal(binding.projectPath,root);
  service._roots=[{resource:URI.fromComponents({scheme:'file',path:root+'/other'})}];service.onWorkspaceChangeEmitter.fire();await assert.rejects(captureWorkspaceIdentity(),/workspace changed/i);
  service._roots=[{resource:uri}];service.onWorkspaceChangeEmitter.fire();assert.equal(await captureWorkspaceIdentity(),original);
 }finally{unbind();service.onWorkspaceChangeEmitter.dispose();}
});
test('Windows drive URI from the native context matches the real Theia workspace URI',async()=>{
 const {WorkspaceService}=r('@theia/workspace/lib/browser'),URI=r('@theia/core/lib/common/uri').default;
 const {bindWorkspaceBoundary,captureWorkspaceIdentity}=r('../../ynx-workbench/lib/workspace-text-edit-adapter');
 const workspaceUri='file:///C:/Users/Test/%E9%A1%B9%E7%9B%AE%20%23',context={getContext:async()=>({mode:'local',platform:'win32',workspace:'C:\\Users\\Test\\项目 #',workspaceUri,projectId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'})};
 const service=new WorkspaceService(),uri=new URI(workspaceUri);service._roots=[{resource:uri}];service._workspace={resource:uri};
 const unbind=bindWorkspaceBoundary(service,context);try{
  const identity=JSON.parse(await captureWorkspaceIdentity());assert.equal(identity.projectId,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  for(const foreign of ['file:///D:/Users/Test/%E9%A1%B9%E7%9B%AE%20%23','file:///C:/Users/Other/%E9%A1%B9%E7%9B%AE%20%23','file://server/share/%E9%A1%B9%E7%9B%AE%20%23']){
   service._roots=[{resource:new URI(foreign)}];service.onWorkspaceChangeEmitter.fire();await assert.rejects(captureWorkspaceIdentity(),/workspace changed/i);
  }
  service._roots=[{resource:uri}];service.onWorkspaceChangeEmitter.fire();assert.equal((await captureWorkspaceIdentity()),JSON.stringify(identity));
 }
 finally{unbind();service.onWorkspaceChangeEmitter.dispose();}
});
test('Windows UNC workspace comparison retains the original server and share',async()=>{
 const {WorkspaceService}=r('@theia/workspace/lib/browser'),URI=r('@theia/core/lib/common/uri').default;
 const {bindWorkspaceBoundary,captureWorkspaceIdentity}=r('../../ynx-workbench/lib/workspace-text-edit-adapter');
 const workspaceUri='file://server/share/%E9%A1%B9%E7%9B%AE',context={getContext:async()=>({mode:'local',platform:'win32',workspace:'\\\\server\\share\\项目',workspaceUri,projectId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'})};
 const service=new WorkspaceService(),uri=new URI(workspaceUri);service._roots=[{resource:uri}];service._workspace={resource:uri};
 const unbind=bindWorkspaceBoundary(service,context);try{
  await captureWorkspaceIdentity();for(const foreign of ['file://other/share/%E9%A1%B9%E7%9B%AE','file://server/other/%E9%A1%B9%E7%9B%AE']){service._roots=[{resource:new URI(foreign)}];service.onWorkspaceChangeEmitter.fire();await assert.rejects(captureWorkspaceIdentity(),/workspace changed/i);}
 }finally{unbind();service.onWorkspaceChangeEmitter.dispose();}
});
