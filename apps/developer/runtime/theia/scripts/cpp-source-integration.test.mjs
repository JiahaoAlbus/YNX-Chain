import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import vm from 'node:vm';

async function languageFixture() {
 const folder={uri:{scheme:'file',fsPath:'/original-project'}},listeners=new Set(),errors=[],children=[];let release,startGate,releaseStart,delay=false,stops=0,starts=0;
 const workspace={isTrusted:true,workspaceFolders:[folder],onDidChangeWorkspaceFolders:fn=>{listeners.add(fn);return{dispose:()=>listeners.delete(fn)};}};
 const vscode={workspace,window:{createOutputChannel:()=>({append(){},dispose(){}}),showWarningMessage(){},showErrorMessage:message=>errors.push(message)}};
 class LanguageClient {constructor(_id,_name,server){this.server=server;}async start(){starts++;if(startGate)await startGate;await this.server();}async stop(){stops++;}}
 const spawn=()=>{const child=new EventEmitter();Object.assign(child,{stdout:{},stdin:{},stderr:new EventEmitter(),exitCode:null,signalCode:null,kill(signal){this.signalCode=signal;return true;}});children.push(child);queueMicrotask(()=>child.emit('spawn'));return child;};
 const module={exports:{}},source=await readFile(new URL('../../../native/ynx-cpp/src/extension.cjs',import.meta.url),'utf8');
 const environment={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:'/original-project',YNX_LOCAL_PROJECT_ID:'00000000-0000-4000-8000-000000000001',YNX_IDE_CLANGD_ENTRY:'/clangd'};
 vm.runInNewContext(source,{module,exports:module.exports,process:{env:environment},console,require:id=>id==='vscode'?vscode:id==='vscode-languageclient/node'?{LanguageClient}:id==='node:child_process'?{spawn}:id==='node:fs/promises'?{realpath:async value=>delay&&value==='/original-project'?new Promise(resolve=>{release=()=>resolve(value);}):value,access:async()=>{}}:id==='./project-root.cjs'?{cppProjectRoot:env=>env.YNX_LOCAL_WORKSPACE}:id==='./cpp-run.cjs'?{registerCppRun(){}}:createRequire(import.meta.url)(id)});
 const context={subscriptions:[]};return{module,context,workspace,folder,children,errors,listeners,get stops(){return stops;},get starts(){return starts;},pause(){delay=true;},release(){delay=false;release();},pauseStart(){startGate=new Promise(resolve=>{releaseStart=resolve;});},releaseStart(){releaseStart();},change(){workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:'/other-project'}}];for(const listener of [...listeners])listener({});}};
}
test('C++ language service does not start for a project replaced during path validation',async()=>{
 const f=await languageFixture();f.pause();const pending=f.module.exports.activate(f.context);await new Promise(resolve=>setImmediate(resolve));f.change();f.release();await pending;
 assert.equal(f.starts,0);assert.equal(f.children.length,0);await f.module.exports.deactivate();
});
test('C++ language service does not start after workspace trust is withdrawn during validation',async()=>{
 const f=await languageFixture();f.pause();const pending=f.module.exports.activate(f.context);await new Promise(resolve=>setImmediate(resolve));f.workspace.isTrusted=false;f.release();await pending;
 assert.equal(f.starts,0);assert.equal(f.children.length,0);assert.equal(f.listeners.size,0);assert.equal(f.errors.length,1);await f.module.exports.deactivate();
});
test('a retired C++ language client cannot spawn its delayed server for the old project',async()=>{
 const f=await languageFixture();f.pauseStart();const pending=f.module.exports.activate(f.context);await new Promise(resolve=>setImmediate(resolve));assert.equal(f.starts,1);f.change();f.releaseStart();await pending;
 assert.equal(f.children.length,0);assert.equal(f.stops,1);assert.equal(f.listeners.size,0);await f.module.exports.deactivate();
});
test('C++ language service stops its original process when the workspace changes',async()=>{
 const f=await languageFixture();await f.module.exports.activate(f.context);assert.equal(f.children.length,1);f.change();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.stops,1);assert.equal(f.children[0].signalCode,'SIGTERM');assert.equal(f.listeners.size,0);await f.module.exports.deactivate();
});
for(const sandbox of [false,true])test(`actual C++ extension receives Clangd diagnostics ${sandbox?'under the project sandbox':'from the local toolchain'} and retires on project switch`,{skip:!process.env.YNX_TEST_CPP_CLANGD || sandbox && (process.platform!=='darwin'||process.env.YNX_TEST_CPP_SANDBOX!=='1'),timeout:20000},async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-clangd-项目-'))),entry=await realpath(process.env.YNX_TEST_CPP_CLANGD),file=join(root,'sample.cpp');
 const source='int main() { return unknown_value; }\n',listeners=new Set(),children=[],clients=[],errors=[],folder={uri:{scheme:'file',fsPath:root}},workspace={isTrusted:true,workspaceFolders:[folder],onDidChangeWorkspaceFolders:fn=>{listeners.add(fn);return{dispose:()=>listeners.delete(fn)};}};
 let diagnosticsResolve,clearedResolve,outside;const diagnostics=new Promise(resolve=>{diagnosticsResolve=resolve;}),cleared=new Promise(resolve=>{clearedResolve=resolve;});
 class LanguageClient {
  constructor(_id,_name,server){this.server=server;this.requests=new Map();this.next=0;this.buffer=Buffer.alloc(0);clients.push(this);}
  send(value){const body=JSON.stringify(value);this.writer.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);}
  request(method,params){const id=++this.next,pending=new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.requests.delete(id);reject(Error(`Clangd ${method} timed out`));},5000);timer.unref();this.requests.set(id,{resolve:value=>{clearTimeout(timer);resolve(value);},reject:error=>{clearTimeout(timer);reject(error);}});});this.send({jsonrpc:'2.0',id,method,params});return pending;}
  async start(){const {reader,writer}=await this.server();this.writer=writer;reader.on('close',()=>{for(const request of this.requests.values())request.reject(Error('Clangd closed before its response'));this.requests.clear();});reader.on('data',chunk=>{this.buffer=Buffer.concat([this.buffer,chunk]);for(;;){const end=this.buffer.indexOf('\r\n\r\n');if(end<0)return;const header=this.buffer.subarray(0,end).toString(),size=Number(/Content-Length:\s*(\d+)/i.exec(header)?.[1]);if(this.buffer.length<end+4+size)return;const message=JSON.parse(this.buffer.subarray(end+4,end+4+size));this.buffer=this.buffer.subarray(end+4+size);if(message.id&&this.requests.has(message.id)){this.requests.get(message.id).resolve(message);this.requests.delete(message.id);}if(message.method==='textDocument/publishDiagnostics'){if(message.params.diagnostics.length)diagnosticsResolve(message.params.diagnostics);else if(message.params.version===2)clearedResolve(message.params);}}});
   const uri=pathToFileURL(root).href;await this.request('initialize',{processId:process.pid,rootUri:uri,capabilities:{},workspaceFolders:[{uri,name:'fixture'}]});this.send({jsonrpc:'2.0',method:'initialized',params:{}});this.send({jsonrpc:'2.0',method:'textDocument/didOpen',params:{textDocument:{uri:pathToFileURL(file).href,languageId:'cpp',version:1,text:source}}});}
  async stop(){await this.request('shutdown',null);this.send({jsonrpc:'2.0',method:'exit',params:null});}
 }
 const api={workspace,window:{createOutputChannel:()=>({append(){},dispose(){}}),showWarningMessage:message=>errors.push(message),showErrorMessage:message=>errors.push(message)}};
 const module={exports:{}},environment={...process.env,YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROJECT_ID:'00000000-0000-4000-8000-000000000001',YNX_IDE_CLANGD_ENTRY:entry,DEVELOPER_DIR:'/Library/Developer/CommandLineTools',TMPDIR:root};
 const realRequire=createRequire(import.meta.url),extension=await readFile(new URL('../../../native/ynx-cpp/src/extension.cjs',import.meta.url),'utf8');let policy;
 try{
  await writeFile(file,source);
  if(sandbox){const {localWorkbenchPathIdentities,localWorkbenchSandboxPolicy}=await import('../../../desktop/local-workbench.mjs');const profile=join(root,'profile'),temporary=join(root,'tmp'),runtimeRoot=join(root,'runtime'),helper=join(root,'workspace-path-identity');await Promise.all([profile,temporary,runtimeRoot].map(path=>mkdir(path,{mode:0o700})));
   const compiled=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',fileURLToPath(new URL('../../../desktop/macos/workspace-path-identity.c',import.meta.url)),'-o',helper],{encoding:'utf8'});assert.equal(compiled.status,0,compiled.stderr);
   const context={workspace:root,profile,temporary},input={node:await realpath(process.execPath),lockHelper:helper,runtime:{root:runtimeRoot},context,port:43119};const pathIdentities=await localWorkbenchPathIdentities({...input,helper});policy=localWorkbenchSandboxPolicy({...input,pathIdentities});
   outside=await realpath(await mkdtemp(join(tmpdir(),'ynx-clangd-outside-')));const secret=join(outside,'sentinel.txt');await writeFile(secret,'owned fixture');const denied=spawnSync('/usr/bin/sandbox-exec',['-p',policy,'/bin/cat',secret],{encoding:'utf8',timeout:5000});assert.notEqual(denied.status,0);assert.match(denied.stderr,/Operation not permitted|Permission denied/);
  }
  vm.runInNewContext(extension,{module,exports:module.exports,process:{env:environment},console,require:id=>id==='vscode'?api:id==='vscode-languageclient/node'?{LanguageClient}:id==='node:child_process'?{spawn:(command,args,options)=>{const child=sandbox?spawn('/usr/bin/sandbox-exec',['-p',policy,command,...args],options):spawn(command,args,options);children.push(child);return child;}}:id==='./project-root.cjs'?realRequire('../../../native/ynx-cpp/src/project-root.cjs'):id==='./cpp-run.cjs'?{registerCppRun(){}}:realRequire(id)});
  const deadline=label=>new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error(`Clangd ${label} timed out`)),5000);timer.unref();});
  await module.exports.activate({subscriptions:[]});const found=await Promise.race([diagnostics,deadline('diagnostics')]);assert.ok(found.some(item=>/unknown_value/.test(item.message)));assert.equal(children.length,1);
  clients[0].send({jsonrpc:'2.0',method:'textDocument/didChange',params:{textDocument:{uri:pathToFileURL(file).href,version:2},contentChanges:[{text:'int main() { return 0; }\n'}]}});assert.deepEqual((await Promise.race([cleared,deadline('diagnostic refresh')])).diagnostics,[]);
  const closed=new Promise(resolve=>children[0].once('close',resolve));
  workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:'/different-project'}}];for(const listener of [...listeners])listener({});await closed;assert.equal(listeners.size,0);assert.deepEqual(errors,[]);
 }finally{await module.exports.deactivate?.();for(const child of children)if(child.exitCode===null && child.signalCode===null)child.kill('SIGTERM');if(outside)await rm(outside,{recursive:true,force:true});await rm(root,{recursive:true,force:true});}
});

test('C/C++ source runs with the locked runtime dependency on macOS', { skip: process.platform !== 'darwin' }, async () => {
  const runtime = dirname(dirname(fileURLToPath(import.meta.url)));
  const require = createRequire(join(runtime, 'package.json'));
  assert.equal(require('jsonc-parser/package.json').version, '3.3.1');
  const extension = fileURLToPath(new URL('../../../native/ynx-cpp/', import.meta.url));
  const nodePath = [join(runtime, 'node_modules'), process.env.NODE_PATH].filter(Boolean).join(delimiter);
  const env = { ...process.env, NODE_PATH: nodePath };
  // A child test runner must not inherit the parent's worker protocol.
  delete env.NODE_TEST_CONTEXT;
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', '--test-timeout=30000', 'src/build-tasks.test.mjs', 'src/cpp-run.test.mjs', 'src/cpp-legacy-build-guard.test.mjs', 'src/cpp-product-build-runner.test.mjs'],
      { cwd: extension, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, output }));
  });
  assert.equal(result.signal, null, result.output);
  assert.equal(result.code, 0, result.output);
  const count = result.output.match(/^# tests (\d+)$/m);
  assert.ok(count && Number(count[1]) >= 50, result.output || 'C/C++ source tests did not run.');
  assert.match(result.output, /^ok \d+ - generated C\+\+ debug never launches after its prepared terminal has ended$/m, 'C/C++ prelaunch terminal regression did not run successfully.');
});
