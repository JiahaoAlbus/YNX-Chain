import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer, createConnection } from 'node:net';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import * as supervisor from './local-debug-session.mjs';
import { observeJsDebugOutputFailure, jsDebugRetirementFailure, notifyJsDebugOutputFailure } from './local-js-debug-session.mjs';
const { debugSessionPolicy, dapDecoder, resolveDebugWorkingDirectory } = supervisor;

for(const {sandbox,literal} of [{sandbox:false},{sandbox:true},{sandbox:true,literal:true}])test(`retained Python debug bootstrap runs a real breakpoint ${sandbox?'under the project sandbox':'with the original adapter'}${literal?' with literal project URI':''}`, {skip:!process.env.YNX_TEST_DEBUGPY_ROOT || !process.env.YNX_TEST_PYTHON || sandbox && (process.platform!=='darwin' || process.env.YNX_TEST_DEBUGPY_SANDBOX!=='1'),timeout:30000},async()=>{
 let debugpy=await realpath(process.env.YNX_TEST_DEBUGPY_ROOT);const python=await realpath(process.env.YNX_TEST_PYTHON);
 const root=await realpath(await mkdtemp(join(tmpdir(),literal?'ynx-debug-$literal-':'ynx-debug-项目-'))),program=join(root,'sample 路径.py');
 const allocation=await supervisor.allocateDebugEndpoints(new Set());let child,closed,watchdog,outside,released=false,stderr='',terminalLifecycle,terminalCapability;
 try{
  await writeFile(program,'value = 40\nanswer = value + 2\nprint(answer)\ntry:\n    raise ValueError("expected test exception")\nexcept ValueError:\n    pass\ntry:\n    raise ValueError("disabled exception")\nexcept ValueError:\n    pass\n');
  const bootstrap=fileURLToPath(new URL('./local-debugpy-bootstrap.py',import.meta.url));let command=python,args,env={...process.env,PYTHONDONTWRITEBYTECODE:'1'};
  if(sandbox){
   const {localWorkbenchPathIdentities,localWorkbenchSandboxPolicy,localWorkbenchEnvironment}=await import('./local-workbench.mjs');
   const {composedTreeDigest}=await import('../services/codeoss-service/src/composed-runtime.mjs');
   const profile=join(root,'profile'),temporary=join(root,'tmp'),runtimeRoot=join(root,'runtime'),libs=join(temporary,'libs'),helper=join(root,'workspace-path-identity');
   await Promise.all([profile,temporary,runtimeRoot].map(path=>mkdir(path,{mode:0o700})));await cp(dirname(debugpy),libs,{recursive:true,errorOnExist:true,force:false});
   assert.equal(await composedTreeDigest(libs),'f4d77913f33c887299f3772dbe948cb567a2dc97cfdc171759797699045117ef');debugpy=join(libs,'debugpy');
   const compiled=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',fileURLToPath(new URL('./macos/workspace-path-identity.c',import.meta.url)),'-o',helper],{encoding:'utf8'});assert.equal(compiled.status,0,compiled.stderr);
   const context={id:'00000000-0000-4000-8000-000000000001',workspace:root,profile,temporary},input={node:await realpath(process.execPath),lockHelper:helper,runtime:{root:runtimeRoot},context,plugins:libs,port:43119,gitConfig:'/dev/null',python:{executable:python}};
   const pathIdentities=await localWorkbenchPathIdentities({...input,helper}),base=localWorkbenchSandboxPolicy({...input,pathIdentities});
   const policy=debugSessionPolicy(base,allocation.ports,bootstrap);env={...localWorkbenchEnvironment(input),PYTHONDONTWRITEBYTECODE:'1'};
   outside=await realpath(await mkdtemp(join(tmpdir(),'ynx-debug-outside-')));const secret=join(outside,'sentinel.txt');await writeFile(secret,'owned fixture');
   const deniedRead=spawnSync('/usr/bin/sandbox-exec',['-p',policy,python,'-c','import sys; open(sys.argv[1]).read()',secret],{cwd:root,env,encoding:'utf8',timeout:5000});
   assert.notEqual(deniedRead.status,0);assert.match(deniedRead.stderr,/Operation not permitted|Permission denied/);
   const deniedBind=spawnSync('/usr/bin/sandbox-exec',['-p',policy,python,'-c','import socket; s=socket.socket(); s.bind(("127.0.0.1",0))'],{cwd:root,env,encoding:'utf8',timeout:5000});
   assert.notEqual(deniedBind.status,0);assert.match(deniedBind.stderr,/Operation not permitted|Permission denied/);
   command='/usr/bin/sandbox-exec';args=['-p',policy,python,bootstrap,JSON.stringify({debugpy,ports:allocation.ports,args:[]})];
  }else args=[bootstrap,JSON.stringify({debugpy,ports:allocation.ports,args:[]})];
  await allocation.release();released=true;child=spawn(command,args,{cwd:root,env,stdio:['pipe','pipe','pipe']});
  closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));watchdog=setTimeout(()=>child.kill('SIGTERM'),15000);watchdog.unref();child.stderr.on('data',chunk=>stderr+=chunk.toString());
  const received=[],waiters=[],streamErrors=[];let sequence=0;
  const deliver=message=>{received.push(message);for(const waiter of [...waiters])if(waiter.match(message)){waiters.splice(waiters.indexOf(waiter),1);waiter.resolve(message);}};
  const decode=dapDecoder(deliver);supervisor.observeDebugAdapterOutput(child.stdout,decode,error=>streamErrors.push(error));
  const wait=match=>{const existing=received.find(match);if(existing)return Promise.resolve(existing);return new Promise((resolve,reject)=>{const waiter={match,resolve};waiters.push(waiter);closed.then(exit=>{if(waiters.includes(waiter)){waiters.splice(waiters.indexOf(waiter),1);reject(Error(`debugpy exited ${JSON.stringify(exit)}: ${stderr}`));}});});};
  const request=(command,args={})=>{const seq=++sequence,body=JSON.stringify({type:'request',seq,command,arguments:args});child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);return wait(message=>message.type==='response'&&message.request_seq===seq).then(message=>{assert.equal(message.success,true,`${command}: ${message.message||stderr}`);return message;});};
  const initialized=await request('initialize',{clientID:'ynx-local-test',adapterID:'python',linesStartAt1:true,columnsStartAt1:true,pathFormat:'path'});
  const configuration={name:'isolated',type:'python',request:'launch',program,cwd:root,console:'internalConsole',justMyCode:true};
  if(literal){
   const runtimeRequire=createRequire(new URL('../runtime/theia/package.json',import.meta.url)),ownedPath=fileURLToPath(new URL('../runtime/ynx-workbench/lib/python-terminal-lifecycle.js',import.meta.url)),ownedRequire=createRequire(ownedPath),owned={exports:{}};
   vm.runInNewContext(await readFile(ownedPath,'utf8'),{module:owned,exports:owned.exports,require:id=>id==='./python-terminal-widget'?{PythonTerminalWidget:class{}}:id.startsWith('@theia/')?runtimeRequire(id):ownedRequire(id),globalThis:{crypto:globalThis.crypto},setTimeout,clearTimeout,console});
   const explicitUri=pathToFileURL(root).href,URI=runtimeRequire('@theia/core/lib/common/uri').default;assert.notEqual(explicitUri,new URI().withScheme('file').withPath(root).normalizePath().toString());
   const session={configuration,options:{workspaceFolderUri:explicitUri}},sessions={getSession:id=>id==='original'?session:undefined},terminals={onDidCreateTerminal:()=>({dispose(){}})};
   terminalLifecycle=new owned.exports.PythonTerminalLifecycle({getContext:async()=>({mode:'local',workspace:root,projectId:'original'})},terminals,{},sessions);
   terminalCapability=await terminalLifecycle.prepare('original');
  }
  let launch, pickNotifications;
  {
   // Exercise the actual Theia picker methods, command registry, and YNX
   // acknowledgement adapter against this real debugpy process.
   const runtimeRequire=createRequire(new URL('../runtime/theia/package.json',import.meta.url)),selection=runtimeRequire.resolve('@theia/debug/lib/browser/debug-prefix-configuration'),pickerSource=await readFile(selection,'utf8');
   const pickStart=pickerSource.indexOf('    async getPicks(filter, token) {'),pickEnd=pickerSource.indexOf('\n    /**',pickStart),runStart=pickerSource.indexOf('    runConfiguration(configurationOptions) {'),runEnd=pickerSource.indexOf('\n    /**',runStart);
   const prototype=vm.runInNewContext(`(class { ${pickerSource.slice(pickStart,pickEnd)} ${pickerSource.slice(runStart,runEnd)} }).prototype`,{quick_input_service_1:{filterItems:items=>items},debug_commands_1:{DebugCommands:{START:{id:'workbench.action.debug.start'}}}}),selected={name:'isolated',configuration},notifications=[];
   createRequire(import.meta.url)('../runtime/ynx-workbench/lib/debug-selection.js').installDebugPickReporting(prototype,message=>notifications.push(message));
   const {CommandRegistry}=runtimeRequire('@theia/core/lib/common/command'),commands=new CommandRegistry({getContributions:()=>[]});
   const managerSource=await readFile(runtimeRequire.resolve('@theia/debug/lib/browser/debug-session-manager'),'utf8'),saveStart=managerSource.indexOf('    async saveAll() {'),saveEnd=managerSource.indexOf('    async start(optionsOrName)',saveStart),start=managerSource.indexOf('    async startConfiguration(options) {'),end=managerSource.indexOf('    async startCompound(',start);
   const Manager=vm.runInNewContext(`(class {${managerSource.slice(saveStart,saveEnd)} ${managerSource.slice(start,end)}})`,{core_1:{nls:{localizeByDefault:value=>value,localize:(_key,value)=>value}},debug_service_1:{DebugError:{NotFound:{is:()=>false}}}});Manager.prototype.resolveConfiguration=async value=>value;
   const {Emitter}=runtimeRequire('@theia/core/lib/common/event'),changes=new Emitter(),widget={dirty:false,saveable:{onContentChanged:changes.event}};createRequire(import.meta.url)('../runtime/ynx-workbench/lib/native-save-confirmation.js').installDebugSaveAll(Manager.prototype,value=>!!value.dirty,value=>value.saveable);
   let launchRequests=0;const manager=Object.assign(new Manager(),{shell:{get widgets(){return[widget];},canSaveAll:()=>false,onDidAddWidget:()=>({dispose(){}})},workspaceTrustService:{requestWorkspaceTrust:async()=>true},progressService:{withProgress:(_text,_area,fn)=>fn()},messageService:{warn:message=>notifications.push(message),error:message=>notifications.push(message)},logger:{error:error=>notifications.push(String(error))},fireWillStartDebugSession:async()=>{},sessionConfigurationLabelProvider:{getLabel:value=>value.name},sessions:[],runTask:async()=>true,debug:{createDebugSession:async value=>{launchRequests++;return request('launch',value);}},doStart:async()=>true});
   // A changed-and-saved editor is still a different input. The real adapter
   // must receive no launch before the user deliberately starts again.
   manager.fireWillStartDebugSession=async()=>changes.fire();assert.equal(await manager.startConfiguration(selected),undefined);assert.equal(launchRequests,0);assert.equal(notifications.length,1);notifications.length=0;manager.fireWillStartDebugSession=async()=>{};
   const provider=Object.assign(Object.create(prototype),{debugConfigurationManager:{all:[selected],provideDynamicDebugConfigurations:async()=>({})},resolveRootFolderName:()=>'',commandRegistry:commands});commands.registerCommand({id:'workbench.action.debug.start'},{execute(value){assert.equal(value,selected);assert.equal(provider.debugConfigurationManager.current,selected);return manager.startConfiguration(value);}});
   const picks=await provider.getPicks('',{});assert.equal(picks.length,1);launch=picks[0].execute();pickNotifications=notifications;
  }
  await wait(message=>message.type==='event'&&message.event==='initialized');
  // Send the product's exception-filter adapter to the actual debugpy
  // process before exercising the normal breakpoint and stepping flow.
  const filter=initialized.body.exceptionBreakpointFilters?.find(value=>value.filter==='raised');assert.ok(filter,'debugpy must supply its raised exception filter');
  const sessionPrototype={sendExceptionBreakpoints(){}};createRequire(import.meta.url)('../runtime/ynx-workbench/lib/debug-state-persistence.js').guardExceptionSession(sessionPrototype);
  const exception={id:'real-filter',enabled:true,origin:{raw:filter},isEnabledForSession:id=>id==='real-debugpy'},exceptionCalls=[];
  const exceptionSession=Object.assign(Object.create(sessionPrototype),{id:'real-debugpy',capabilities:initialized.body,breakpoints:{getExceptionBreakpoints:()=>[exception],updateSessionData(){}},logger:{error:error=>{throw error;}},sendRequest:(name,args)=>{exceptionCalls.push({name,args});return request(name,args);}});
  await exceptionSession.sendExceptionBreakpoints();exception.enabled=false;await exceptionSession.sendExceptionBreakpoints();
  assert.equal(exceptionCalls.length,2);assert.equal(exceptionCalls[0].name,'setExceptionBreakpoints');
  if(initialized.body.supportsExceptionFilterOptions)assert.equal(exceptionCalls[0].args.filterOptions[0].filterId,filter.filter);else assert.deepEqual(exceptionCalls[0].args.filters,[filter.filter]);
  assert.equal(exceptionCalls[1].args.filters.length,0);if(exceptionCalls[1].args.filterOptions)assert.equal(exceptionCalls[1].args.filterOptions.length,0);
  const breakpoint=await request('setBreakpoints',{source:{path:program},breakpoints:[{line:2}]});assert.equal(breakpoint.body.breakpoints[0].verified,true);
  await request('configurationDone');await launch;if(pickNotifications)assert.deepEqual(pickNotifications,[]);const stopped=await wait(message=>message.type==='event'&&message.event==='stopped');
  const stack=await request('stackTrace',{threadId:stopped.body.threadId});assert.equal(stack.body.stackFrames[0].source.path,program);
  const value=await request('evaluate',{expression:'value',frameId:stack.body.stackFrames[0].id,context:'watch'});assert.equal(value.body.result,'40');
  const scopes=await request('scopes',{frameId:stack.body.stackFrames[0].id});let reference;
  for(const scope of scopes.body.scopes){const variables=await request('variables',{variablesReference:scope.variablesReference});if(variables.body.variables.some(variable=>variable.name==='value')){reference=scope.variablesReference;break;}}
  assert.ok(reference,'the stopped frame must expose the original local variable');
  // Execute the retained Theia variable model and the production ordering
  // adapter against this real debugpy session; only browser rendering is stubbed.
  const runtimeRequire=createRequire(new URL('../runtime/theia/package.json',import.meta.url));runtimeRequire('reflect-metadata');
  const expressionPath=runtimeRequire.resolve('@theia/debug/lib/browser/console/debug-console-items'),expressionRequire=createRequire(expressionPath),expressions={};
  vm.runInNewContext(await readFile(expressionPath,'utf8'),{exports:expressions,require:id=>{
   if(id==='@theia/core')return{nls:{localizeByDefault:value=>value,localize:(_key,value,...values)=>value.replace(/\{(\d+)\}/g,(_match,index)=>values[index])}};
   if(['@theia/core/lib/browser','@theia/console/lib/browser/console-session','../debug-session','@theia/monaco-editor-core'].includes(id))return{};
   return expressionRequire(id);
  }});
  const adapter=createRequire(import.meta.url)('../runtime/ynx-workbench/lib/debug-variable-fetch-adapter.js');adapter.fixVariableValue(expressions.DebugVariable.prototype);adapter.fixVariableSet(expressions.DebugVariable.prototype);
  let changes=0,setCalls=0,dialogs=0;const session={capabilities:{supportsSetVariable:true},sendRequest:(name,args)=>{if(name==='setVariable')setCalls++;return request(name,args);},fireDidChange:()=>changes++};
  class Dialog {constructor(properties){this.properties=properties;}async open(){dialogs++;assert.equal(await this.properties.validate('100','preview'),true);assert.equal(setCalls,0);assert.equal(await this.properties.validate('100','open'),true);}}
  const nls={localize:(_key,value,...values)=>value.replace(/\{(\d+)\}/g,(_match,index)=>values[index]),localizeByDefault:value=>value};
  adapter.fixVariableDialog(expressions.DebugVariable.prototype,{SingleTextInputDialog:Dialog,nls,formatMessage:value=>value});
  const parent=new expressions.ExpressionContainer({id:'locals',session:()=>session,variablesReference:reference});
  const variable=new expressions.DebugVariable(()=>session,{name:'value',value:'40',variablesReference:0},parent);await variable.open();assert.equal(variable.value,'100');assert.equal(changes,1);assert.equal(dialogs,1);assert.equal(setCalls,1);
  await request('next',{threadId:stopped.body.threadId});const stepped=await wait(message=>message.type==='event'&&message.event==='stopped'&&message.seq!==stopped.seq);
  const afterStep=await request('stackTrace',{threadId:stepped.body.threadId});assert.equal(afterStep.body.stackFrames[0].line,3);
  const answer=await request('evaluate',{expression:'answer',frameId:afterStep.body.stackFrames[0].id,context:'watch'});assert.equal(answer.body.result,'102');
  exception.enabled=true;await exceptionSession.sendExceptionBreakpoints();await request('continue',{threadId:stepped.body.threadId});
  const exceptionStop=await wait(message=>message.type==='event'&&message.event==='stopped'&&message.body.reason==='exception');
  const exceptionStack=await request('stackTrace',{threadId:exceptionStop.body.threadId});assert.equal(exceptionStack.body.stackFrames[0].line,5);
  exception.enabled=false;await exceptionSession.sendExceptionBreakpoints();await request('continue',{threadId:exceptionStop.body.threadId});await wait(message=>message.type==='event'&&message.event==='terminated');
  assert.equal(received.filter(message=>message.type==='event'&&message.event==='stopped'&&message.body.reason==='exception').length,1);assert.ok(received.some(message=>message.type==='event'&&message.event==='output'&&message.body.output.includes('102')));
  await request('disconnect',{terminateDebuggee:true});child.stdin.end();const exit=await closed;assert.equal(exit.code,0,stderr);assert.deepEqual(streamErrors,[]);
 }finally{clearTimeout(watchdog);try{if(terminalCapability)terminalLifecycle.abandon(terminalCapability);terminalLifecycle?.onStop();}finally{if(!released)await allocation.release();if(child && child.exitCode===null && child.signalCode===null){child.kill('SIGTERM');await closed;}if(outside)await rm(outside,{recursive:true,force:true});await rm(root,{recursive:true,force:true});}}
});

test('debug RPC preserves split Unicode and rejects malformed input without dispatching it', async () => {
 const input = new PassThrough(), received = [], failures = [];
 supervisor.observeDebugRpcInput(input, text => received.push(text), error => failures.push(error));
 const bytes = Buffer.from('{"path":"项目/调试.py"}\n');
 for (const byte of bytes) input.write(Buffer.from([byte]));
 assert.equal(received.join(''), '{"path":"项目/调试.py"}\n');
 const before = received.join('');
 input.write(Buffer.from([0xff]));
 input.write(Buffer.from('{"op":"stop"}\n'));
 input.end(); await once(input, 'end');
 assert.equal(received.join(''), before);
 assert.equal(failures.length, 1); assert.match(failures[0].message, /Invalid UTF-8/);
 const truncated = new PassThrough(), errors = [];
 supervisor.observeDebugRpcInput(truncated, () => assert.fail('partial character must not be dispatched'), error => errors.push(error));
 truncated.end(Buffer.from([0xe9, 0xa1])); await once(truncated, 'end');
 assert.equal(errors.length, 1); assert.match(errors[0].message, /Invalid UTF-8/);
});
test('debug RPC socket does not dispatch a path containing invalid UTF-8', {timeout:3000}, async () => {
 const dispatched = [], errors = [];
 const server = createServer(socket => {
  let buffer = '';
  const enqueue = supervisor.createDebugRpcQueue(message => dispatched.push(message), () => socket.destroyed, error => { errors.push(error); socket.end(); });
  supervisor.observeDebugRpcInput(socket, text => {
   buffer += text;
   for (let end; (end = buffer.indexOf('\n')) >= 0;) { enqueue(buffer.slice(0,end)); buffer = buffer.slice(end+1); }
  }, error => { errors.push(error); socket.end(); });
 });
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 const client = createConnection(server.address().port, '127.0.0.1');
 try {
  await once(client, 'connect');
  client.write(Buffer.concat([Buffer.from('{"path":"'), Buffer.from([0xff]), Buffer.from('.py"}\n')]));
  await once(client, 'end');
  assert.deepEqual(dispatched, []); assert.equal(errors.length, 1); assert.match(errors[0].message, /Invalid UTF-8/);
 } finally { client.destroy(); await new Promise(resolve => server.close(resolve)); }
});
test('debug RPC preserves the original receiver error and stops receiving', async () => {
 const input = new PassThrough(), original = Error('original receiver failure'), errors = []; let calls = 0;
 supervisor.observeDebugRpcInput(input, () => { calls++; throw original; }, error => errors.push(error));
 input.write('first'); input.write('second'); input.end(); await once(input, 'end');
 assert.equal(calls, 1); assert.deepEqual(errors, [original]);
});

test('JavaScript output failure reaches the original client before transport closes', {timeout:3000},async()=>{
 const server=createServer(socket=>notifyJsDebugOutputFailure(socket));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const client=createConnection(server.address().port,'127.0.0.1');let output='';client.setEncoding('utf8');client.on('data',data=>output+=data);
 try{await once(client,'end');assert.deepEqual(JSON.parse(output),{kind:'error',message:'JavaScript target output could not be verified.'});}
 finally{client.destroy();await new Promise(resolve=>server.close(resolve));}
});
test('JavaScript debugger retains the original output stream failure',async()=>{
 const stdout=new PassThrough(),stderr=new PassThrough(),entry={child:{stdout,stderr}},failure=Error('original output failure'),observed=[];
 observeJsDebugOutputFailure(entry,error=>observed.push(error));
 const closed=new Promise(resolve=>stderr.once('close',resolve));stderr.destroy(failure);await closed;
 assert.equal(entry.outputFailure,failure);assert.deepEqual(observed,[failure]);const result=jsDebugRetirementFailure(entry);assert.match(result.message,/output.*verified/i);assert.equal(result.cause,failure);stdout.destroy();
});
test('JavaScript debugger preserves output and concurrent cleanup failures',()=>{
 const output=Error('original output failure'),cleanup=Error('original cleanup failure'),result=jsDebugRetirementFailure({outputFailure:output},cleanup);
 assert.ok(result instanceof AggregateError);assert.ok(result.errors.includes(cleanup));assert.ok(result.errors.some(error=>error.cause===output));
});
test('debug adapter stderr preserves Unicode split across stream chunks',async()=>{
 const stream=new PassThrough(),messages=[];supervisor.forwardDebugAdapterStderr(stream,message=>messages.push(message));
 const bytes=Buffer.from('编译错误 🙂\n');for(const byte of bytes)stream.write(Buffer.from([byte]));stream.end();await once(stream,'end');
 assert.equal(messages.map(message=>message.data).join(''),'编译错误 🙂\n');assert.ok(messages.every(message=>message.kind==='stderr'));
});
test('debug adapter stderr reports its original stream failure',async()=>{
 const stream=new PassThrough(),failure=Error('original stderr read failure');let observed;supervisor.forwardDebugAdapterStderr(stream,()=>{},error=>{observed=error;});
 const closed=new Promise(resolve=>stream.once('close',resolve));stream.destroy(failure);await closed;assert.equal(observed,failure);
});
test('debug protocol preserves split Unicode and rejects corrupted UTF-8 without publishing it',()=>{
 const received=[],decode=dapDecoder(message=>received.push(message)),body=Buffer.from(JSON.stringify({value:'调试🙂'})),frame=Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`),body]);
 for(const byte of frame)decode(Buffer.from([byte]));
 assert.deepEqual(received,[{value:'调试🙂'}]);
 const invalid=Buffer.concat([Buffer.from('{"value":"'),Buffer.from([0xff]),Buffer.from('"}')]);
 assert.throws(()=>decode(Buffer.concat([Buffer.from(`Content-Length: ${invalid.length}\r\n\r\n`),invalid])),/UTF-8/i);
 assert.deepEqual(received,[{value:'调试🙂'}]);
});
test('debug protocol reports an incomplete final frame without publishing it', () => {
 const received = [], decode = dapDecoder(message => received.push(message));
 const first = Buffer.from('{"value":"完成"}'), incomplete = Buffer.from('{"value":"未完成"}');
 decode(Buffer.concat([Buffer.from(`Content-Length: ${first.length}\r\n\r\n`), first,
   Buffer.from(`Content-Length: ${incomplete.length}\r\n\r\n`), incomplete.subarray(0, incomplete.length - 2)]));
 assert.throws(() => decode.finish(), /incomplete/i);
 assert.deepEqual(received, [{ value: '完成' }]);
 const headerOnly = dapDecoder(() => assert.fail('partial header must not be published'));
 headerOnly(Buffer.from('Content-Length: 4\r\n'));
 assert.throws(() => headerOnly.finish(), /incomplete/i);
 const complete = dapDecoder(() => {}); complete(Buffer.from('Content-Length: 2\r\n\r\n{}'));
 assert.doesNotThrow(() => complete.finish());
});
test('adapter output stream reports truncation and its original read failure', async () => {
 const stream = new PassThrough(), failures = [], messages = [];
 supervisor.observeDebugAdapterOutput(stream, dapDecoder(message => messages.push(message)), error => failures.push(error));
 const ended = once(stream, 'end');
 stream.end('Content-Length: 8\r\n\r\n{}');
 await ended;
 assert.equal(failures.length, 1); assert.match(failures[0].message, /incomplete/i); assert.deepEqual(messages, []);
 const broken = new PassThrough(), original = Error('original stdout read failure'), observed = [];
 supervisor.observeDebugAdapterOutput(broken, dapDecoder(() => {}), error => observed.push(error));
 const closed = new Promise(resolve => broken.once('close', resolve)); broken.destroy(original); await closed;
 assert.equal(observed[0], original);
});
test('adapter output closed without end reports an unconfirmed stream', async () => {
 const stream = new PassThrough(), failures = [];
 supervisor.observeDebugAdapterOutput(stream, dapDecoder(() => {}), error => failures.push(error));
 const closed = new Promise(resolve => stream.once('close', resolve));
 stream.write('Content-Length: 8\r\n\r\n{}'); stream.destroy(); await closed;
 assert.equal(failures.length, 1); assert.match(failures[0].message, /closed.*before.*end/i);
});
test('normal adapter subprocess output ends and closes without a false error', async () => {
 const child = spawn('/usr/bin/printf', ['Content-Length: 2\r\n\r\n{}'], { stdio: ['ignore', 'pipe', 'ignore'] });
 const failures = [], messages = [];
 supervisor.observeDebugAdapterOutput(child.stdout, dapDecoder(message => messages.push(message)), error => failures.push(error));
 const [code, signal] = await once(child, 'close');
 assert.equal(code, 0); assert.equal(signal, null); assert.deepEqual(messages, [{}]); assert.deepEqual(failures, []);
});
test('adapter output never publishes later data after the original stream failure', async () => {
 const stream = new PassThrough(), failures = [], messages = [], original = Error('read failed');
 supervisor.observeDebugAdapterOutput(stream, dapDecoder(message => messages.push(message)), error => failures.push(error));
 const ended = new Promise(resolve => stream.once('end', resolve)); stream.emit('error', original); stream.end('Content-Length: 2\r\n\r\n{}'); await ended;
 assert.deepEqual(failures, [original]); assert.deepEqual(messages, []);
});
test('an adapter output failure during explicit stop takes precedence over stop success', async () => {
 let release, failed = false, closed = false; const messages = [];
 const stop = new Promise(resolve => { release = resolve; });
 const finishing = supervisor.finishExplicitPythonDebugStop(() => stop, () => !failed, message => messages.push(message), () => { closed = true; });
 const stream = new PassThrough(), ended = once(stream, 'end');
 supervisor.observeDebugAdapterOutput(stream, dapDecoder(() => {}), () => { failed = true; });
 stream.end('Content-Length: 8\r\n\r\n{}'); await ended; release(); await finishing;
 assert.equal(failed, true); assert.deepEqual(messages, []); assert.equal(closed, false);
});
test('a closed adapter input reports the real pipe failure without crashing the host', {timeout:3000},async()=>{
 const child=spawn('/bin/sh',['-c','exec 0<&-; printf ready; exec sleep 2'],{stdio:['pipe','pipe','ignore']});
 const closed=once(child,'close');
 try{
  await once(child.stdout,'data');let failure;const reported=new Promise(resolve=>supervisor.observeDebugAdapterInput(child.stdin,error=>{failure=error;resolve();}));
  child.stdin.write('debug request');await reported;assert.equal(failure.code,'EPIPE');
 }finally{child.kill();await closed;}
});
test('a debug IPC listener closes when securing its socket fails',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-debug-listen-')),path=join(root,'debug.sock'),server=createServer(),failure=Error('socket permissions failed');
 try{
  await assert.rejects(supervisor.listenDebugEndpoint(server,path,async()=>{throw failure;}),error=>error===failure);
  assert.equal(server.listening,false);
  const replacement=createServer();try{await new Promise((resolve,reject)=>{replacement.once('error',reject);replacement.listen(path,resolve);});}finally{if(replacement.listening)await new Promise(resolve=>replacement.close(resolve));}
 }finally{if(server.listening)await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});
test('a debug IPC security failure also closes accepted connections before retiring the listener', {timeout:3000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-debug-listen-')),path=join(root,'debug.sock'),sockets=new Set(),server=createServer(socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));}),failure=Error('permission setup failed');let client;
 try{
  await assert.rejects(supervisor.listenDebugEndpoint(server,path,async()=>{client=createConnection(path);await once(server,'connection');throw failure;},()=>{for(const socket of sockets)socket.destroy();}),error=>error===failure);
  assert.equal(server.listening,false);
 }finally{client?.destroy();for(const socket of sockets)socket.destroy();if(server.listening)await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});
test('debug IPC startup preserves both permission and listener close failures',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-debug-listen-')),path=join(root,'debug.sock'),server=createServer(),failure=Error('permission setup failed'),closeFailure=Error('close receipt failed'),close=server.close;
 server.close=function(callback){return close.call(this,()=>callback(closeFailure));};
 try{await assert.rejects(supervisor.listenDebugEndpoint(server,path,async()=>{throw failure;}),error=>error instanceof AggregateError&&error.cause===failure&&error.errors.includes(closeFailure));assert.equal(server.listening,false);}
 finally{if(server.listening)await new Promise(resolve=>close.call(server,resolve));await rm(root,{recursive:true,force:true});}
});
test('debug IPC still closes its listener if disconnecting clients fails',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-debug-listen-')),path=join(root,'debug.sock'),server=createServer(),failure=Error('permission setup failed'),disconnectFailure=Error('disconnect failed');
 try{
  await assert.rejects(supervisor.listenDebugEndpoint(server,path,async()=>{throw failure;},()=>{throw disconnectFailure;}),error=>error instanceof AggregateError&&error.cause===failure&&error.errors.includes(disconnectFailure));
  assert.equal(server.listening,false);
 }finally{if(server.listening)await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});
test('debug IPC reports an unconfirmed close when an accepted connection cannot be disconnected', {timeout:3000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-debug-listen-')),path=join(root,'debug.sock'),server=createServer(),failure=Error('permission setup failed'),disconnectFailure=Error('disconnect failed');let client,peer,closed;
 server.on('connection',socket=>{peer=socket;});
 try{
  await assert.rejects(supervisor.listenDebugEndpoint(server,path,async()=>{client=createConnection(path);await once(server,'connection');closed=once(server,'close');throw failure;},()=>{throw disconnectFailure;},30),error=>error instanceof AggregateError&&error.cause===failure&&error.errors.includes(disconnectFailure)&&error.errors.some(item=>/close.*unconfirmed/i.test(item.message)));
 }finally{client?.destroy();peer?.destroy();if(closed)await closed;else if(server.listening)await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});
test('debug failures retain a safe message even for falsy or throwing values',()=>{
 const fallback='Debug session failed; original outcome is unconfirmed';for(const value of [null,undefined,false,0,{get message(){throw Error('getter failed');}}])assert.equal(supervisor.debugFailureMessage(value),fallback);
 assert.equal(supervisor.debugFailureMessage(Error('original failure')),'original failure');assert.equal(supervisor.debugFailureMessage(null,'Debug cleanup is unconfirmed'),'Debug cleanup is unconfirmed');
});
test('a failed debug RPC never dispatches later frames queued on the same connection',async()=>{
 let failed=false;const received=[],errors=[];
 const enqueue=supervisor.createDebugRpcQueue(async message=>{received.push(message);},()=>failed,error=>{failed=true;errors.push(error);});
 const first=enqueue('{malformed'),second=enqueue('{"op":"start"}');await Promise.all([first,second]);
 assert.equal(errors.length,1);assert.deepEqual(received,[]);await enqueue('{"op":"start"}');assert.deepEqual(received,[]);
});
test('an asynchronous debug RPC failure stops queued operations and preserves the original error',async()=>{
 let failed=false,entered,release;const waiting=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve),received=[],failure=Error('original debug failure'),errors=[];
 const enqueue=supervisor.createDebugRpcQueue(async message=>{received.push(message.op);if(message.op==='first'){entered();await gate;throw failure;}},()=>failed,error=>{failed=true;errors.push(error);});
 const first=enqueue('{"op":"first"}');await waiting;const second=enqueue('{"op":"second"}');release();await Promise.all([first,second]);
 assert.deepEqual(received,['first']);assert.deepEqual(errors,[failure]);
});
test('debug RPC messages remain ordered during asynchronous admission',async()=>{
 let entered,release;const waiting=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve),received=[];
 const enqueue=supervisor.createDebugRpcQueue(async message=>{received.push(message.op);if(message.op==='start'){entered();await gate;}},()=>false,error=>assert.fail(error));
 const first=enqueue('{"op":"start"}');await waiting;const second=enqueue('{"op":"dap"}');assert.deepEqual(received,['start']);release();await Promise.all([first,second]);assert.deepEqual(received,['start','dap']);
});
test('debug RPC rejects a backlog without dispatching queued messages after admission stalls',async()=>{
 let entered,release;const waiting=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve),received=[],errors=[];
 const enqueue=supervisor.createDebugRpcQueue(async message=>{received.push(message.op);if(message.op==='start'){entered();await gate;}},()=>false,error=>errors.push(error));
 const first=enqueue('{"op":"start"}');await waiting;const pending=[];for(let i=0;i<1100;i++)pending.push(enqueue('{"op":"dap"}'));
 assert.equal(errors.length,1);assert.match(errors[0].message,/queue.*bound/i);release();await Promise.all([first,...pending]);assert.deepEqual(received,['start']);
});
test('debug RPC bounds accumulated UTF-8 bytes independently of message count',async()=>{
 let entered,release;const waiting=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve),received=[],errors=[];
 const enqueue=supervisor.createDebugRpcQueue(async message=>{received.push(message.op);if(message.op==='start'){entered();await gate;}},()=>false,error=>errors.push(error));
 const first=enqueue('{"op":"start"}');await waiting;
 const large=JSON.stringify({op:'input',data:'中'.repeat(1400000)}),pending=enqueue(large);await enqueue(large);
 assert.equal(errors.length,1);assert.match(errors[0].message,/queue.*bound/i);release();await Promise.all([first,pending]);assert.deepEqual(received,['start']);
});
test('debug shutdown waits for the original in-flight preparation to settle',async()=>{
 const tracker=supervisor.createDebugPreparationTracker();let release;const pending=new Promise(resolve=>release=resolve);tracker.track(pending);
 let settled=false;const shutdown=tracker.wait(1000).then(()=>{settled=true;});await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 release();await shutdown;assert.equal(settled,true);assert.equal(tracker.size(),0);
});
test('debug shutdown reports unknown when an in-flight preparation does not settle',async()=>{
 const tracker=supervisor.createDebugPreparationTracker();let release;const pending=new Promise(resolve=>release=resolve);tracker.track(pending);
 await assert.rejects(tracker.wait(20),/preparation.*unconfirmed/i);assert.equal(tracker.size(),1);release();await pending;await tracker.wait(1000);assert.equal(tracker.size(),0);
});
test('real debug endpoints release once and can be rebound only after the release receipt',async()=>{
 const leased=new Set(),allocation=await supervisor.allocateDebugEndpoints(leased);assert.equal(new Set(allocation.ports).size,3);assert.equal(leased.size,3);
 const first=allocation.release(),second=allocation.release();assert.equal(first,second);await first;
 const server=createServer();try{server.listen(allocation.ports[0],'127.0.0.1');await once(server,'listening');assert.equal(server.address().port,allocation.ports[0]);}
 finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
 assert.equal(leased.size,3);
});
test('a bound debug listener is closed if its address cannot be obtained',async()=>{
 const leased=new Set();let server,closes=0;
 const factory=()=>{server=createServer();const close=server.close;server.address=()=>null;server.close=function(callback){closes++;return close.call(this,callback);};return server;};
 try{await assert.rejects(supervisor.allocateDebugEndpoints(leased,factory));assert.equal(closes,1);assert.equal(server.listening,false);assert.equal(leased.size,0);}
 finally{if(server?.listening)await new Promise(resolve=>server.close(resolve));}
});
test('an unconfirmed close after an invalid address preserves earlier leases',async()=>{
 const leased=new Set(),failure=Error('original close receipt failure');let created=0,closed=0;
 const factory=()=>{const server=createServer(),close=server.close,invalid=created++===1;if(invalid)server.address=()=>null;server.close=function(callback){return close.call(this,error=>{closed++;callback(invalid?failure:error);});};return server;};
 await assert.rejects(supervisor.allocateDebugEndpoints(leased,factory),error=>error.code==='YNX_DEBUG_ENDPOINT_RELEASE_UNKNOWN'&&error.errors.some(item=>item.errors?.includes(failure)));
 assert.equal(closed,2);assert.equal(leased.size,1);
});
test('debug endpoint release drains all real servers but preserves an unconfirmed close',async()=>{
 const leased=new Set(),failure=Error('simulated close receipt failure');let created=0,closed=0;
 const factory=()=>{const server=createServer(),close=server.close;const fail=created++===0;server.close=function(callback){return close.call(this,error=>{closed++;callback(fail?failure:error);});};return server;};
 const allocation=await supervisor.allocateDebugEndpoints(leased,factory);await assert.rejects(allocation.release(),error=>error instanceof AggregateError&&error.errors.includes(failure));
 assert.equal(closed,3);assert.equal(leased.size,3);
});
test('a delayed real endpoint close receipt times out without replay or releasing leases',async()=>{
 const leased=new Set(),callbacks=[];let closeCalls=0;
 const factory=()=>{const server=createServer(),close=server.close;server.close=function(callback){closeCalls++;return close.call(this,error=>callbacks.push(()=>callback(error)));};return server;};
 const allocation=await supervisor.allocateDebugEndpoints(leased,factory),original=allocation.release();while(callbacks.length<3)await new Promise(resolve=>setImmediate(resolve));
 try{
  await assert.rejects(supervisor.waitForDebugReceipt(original,20,'Debug endpoint release'),/release.*unconfirmed/i);
  assert.equal(closeCalls,3);assert.equal(allocation.release(),original);assert.equal(leased.size,3);assert.equal(callbacks.length,3);
 }finally{for(const callback of callbacks)callback();await original;}
});
test('a failed debug cleanup receipt retains the original error',async()=>{
 const failure=Error('original close failure');await assert.rejects(supervisor.waitForDebugReceipt(Promise.reject(failure),100,'Debug endpoint release'),error=>error===failure);
 assert.equal(await supervisor.waitForDebugReceipt(Promise.resolve('closed'),100,'Debug endpoint release'),'closed');
});
test('a duplicate leased port with an unconfirmed close refuses further allocation',async()=>{
 const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise((resolve,reject)=>probe.close(error=>error?reject(error):resolve()));
 const leased=new Set([port]),failure=Error('duplicate close receipt failed');let created=0;
 const factory=()=>{created++;const server=createServer(),listen=server.listen,close=server.close;server.listen=function(_port,host,callback){return listen.call(this,port,host,callback);};server.close=function(callback){return close.call(this,()=>callback(failure));};return server;};
 let error,allocation;try{allocation=await supervisor.allocateDebugEndpoints(leased,factory);await allocation.release();}catch(caught){error=caught;}
 assert.equal(error?.code,'YNX_DEBUG_ENDPOINT_RELEASE_UNKNOWN');assert.ok(error.errors.includes(failure));
 assert.equal(created,1);assert.deepEqual([...leased],[port]);
});
test('Python launch forwards safe environment overrides and preserves explicit removals',()=>{
 const overrides=Object.freeze({APP_MODE:'debug',UNSET_THIS:null,YNX_DEBUG_CREDENTIAL:'forged',PYTHONDONTWRITEBYTECODE:'0'});
 const forwarded=supervisor.normalizePythonLaunchEnvironment(overrides);
 assert.deepEqual(forwarded,{APP_MODE:'debug',UNSET_THIS:null,PYTHONDONTWRITEBYTECODE:'1'});
 assert.deepEqual(supervisor.normalizePythonLaunchEnvironment(undefined),{PYTHONDONTWRITEBYTECODE:'1'});
 assert.throws(()=>supervisor.normalizePythonLaunchEnvironment({'bad-name':'value'}),/environment/i);
 assert.throws(()=>supervisor.normalizePythonLaunchEnvironment({VALID:'bad\0value'}),/environment/i);
});
test('a real socket with an invalid frame followed by start closes without dispatch',async()=>{
 let starts=0,failures=0;const server=createServer(socket=>{
  let buffer='',failed=false;const enqueue=supervisor.createDebugRpcQueue(async message=>{if(message.op==='start')starts++;},()=>failed||socket.destroyed||socket.writableEnded,()=>{failed=true;failures++;socket.end();});
  socket.setEncoding('utf8');socket.on('data',chunk=>{buffer+=chunk;for(let index;(index=buffer.indexOf('\n'))>=0;){const line=buffer.slice(0,index);buffer=buffer.slice(index+1);enqueue(line);}});
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');const socket=createConnection({host:'127.0.0.1',port:server.address().port});
 try{await once(socket,'connect');socket.end('{bad json\n{"op":"start"}\n');await once(socket,'close');assert.equal(failures,1);assert.equal(starts,0);}
 finally{socket.destroy();await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

test('Python terminal is not spawned when its session closes during path verification',async()=>{
 let release,entered,live=true,spawned=0;
 const waiting=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 const start=supervisor.launchVerifiedDebugTerminal({verify:async()=>{entered();await gate;},active:()=>live,spawn:()=>++spawned});
 await waiting;live=false;release();await assert.rejects(start,/ended|closed|cancel/i);assert.equal(spawned,0);
 live=true;assert.equal(await supervisor.launchVerifiedDebugTerminal({verify:async()=>{},active:()=>live,spawn:()=>++spawned}),1);
});

test('Python debug cwd resolves relative to the original project and rejects escapes',async()=>{
 const base=await realpath(await mkdtemp(join(tmpdir(),'ynx-python-cwd-'))),root=join(base,'project'),outside=join(base,'outside');
 try {
  await mkdir(root);await mkdir(outside);await mkdir(join(root,'子 # %'));
  assert.equal(await resolveDebugWorkingDirectory(root,root,'.'),root);
  assert.equal(await resolveDebugWorkingDirectory(root,root,'子 # %'),join(root,'子 # %'));
  assert.equal(await resolveDebugWorkingDirectory(root,root,join(root,'子 # %')),join(root,'子 # %'));
  assert.equal(await resolveDebugWorkingDirectory(root,join(root,'子 # %'),'..'),root);
  await assert.rejects(resolveDebugWorkingDirectory(root,root,'../outside'),/outside/);
  await assert.rejects(resolveDebugWorkingDirectory(root,join(root,'子 # %'),'../../outside'),/outside/);
  await symlink(outside,join(root,'linked'));await assert.rejects(resolveDebugWorkingDirectory(root,root,'linked'),/canonical|outside/);
 } finally {await rm(base,{recursive:true,force:true});}
});

test('debug policy escapes quotes and backslashes consistently in bootstrap ancestor paths', () => {
  const bootstrap = '/private/tmp/YNX\\work "project"/nested/bootstrap.py';
  const policy = debugSessionPolicy('(version 1)(allow default)', [30101, 30102, 30103], bootstrap);
  const escaped = value => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  for (const ancestor of ['/private/tmp/YNX\\work "project"', '/private/tmp/YNX\\work "project"/nested'])
    assert.ok(policy.includes(`(allow file-read-metadata (literal "${escaped(ancestor)}"))`), policy);
  assert.ok(policy.includes(`(allow file-read* (literal "${escaped(bootstrap)}"))`));
  if (process.platform === 'darwin') {
    const parsed = spawnSync('/usr/bin/sandbox-exec', ['-p', policy, '/usr/bin/true'], { encoding: 'utf8' });
    assert.equal(parsed.status, 0, parsed.stderr);
  }
});

test('debug protocol rejects an oversized header regardless of chunk boundaries', () => {
  const oversized = Buffer.from(`Content-Length: 2\r\nX-Filler: ${'x'.repeat(8192)}\r\n\r\n{}`);
  for (const chunks of [[oversized], [oversized.subarray(0, 200), oversized.subarray(200)]]) {
    let received = 0; const decode = dapDecoder(() => received++);
    assert.throws(() => { for (const chunk of chunks) decode(chunk); }, /header/i);
    assert.equal(received, 0);
  }
  const messages = [], decode = dapDecoder(value => messages.push(value)), valid = Buffer.from('Content-Length: 2\r\n\r\n{}');
  decode(valid.subarray(0, 8)); decode(valid.subarray(8)); assert.deepEqual(messages, [{}]);
  const prefix = 'Content-Length: 2\r\nX-Filler: ', boundary = Buffer.from(prefix + 'x'.repeat(8192 - prefix.length) + '\r\n\r\n{}');
  for (const split of [8192, 8193, 8194, 8195, 8196]) {
    const received = [], parse = dapDecoder(value => received.push(value));
    parse(boundary.subarray(0, split)); parse(boundary.subarray(split)); assert.deepEqual(received, [{}]);
  }
});
