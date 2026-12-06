'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {createRequire}=require('node:module');
const goRoot=process.env.YNX_TEST_REAL_GO_ROOT;
const realGo=!!goRoot && process.platform!=='win32';
const goVersion=realGo?require('node:child_process').execFileSync(path.join(goRoot,'bin','go'),['version'],{encoding:'utf8'}).trim():'';
if(realGo && !/^go version go1\.25\.7 (?:darwin|linux)\/(?:arm64|amd64)$/.test(goVersion))throw Error('The requested real Go fixture must be Go 1.25.7.');
class Element {
  get childNodes() { return this.children; }
  get parentNode() { return this.parentElement; }
  insertBefore(node, ref) { node.parentElement?.removeChild(node); const i=this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i,0,node); node.parentElement=this; return node; }
  removeChild(node) { this.children=this.children.filter(x=>x!==node); node.parentElement=undefined; return node; }
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.dataset = {}; this.style = {}; this.events = {}; this._text = ''; this._value = ''; this.classList = { add() {}, remove() {}, contains: () => false, toggle() {} }; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(x => x.textContent).join(''); }
  set value(value) { this._value = value; }
  get value() { return this._value; }
  append(...nodes) { for (const node of nodes) { this.children.push(node); node.parentElement = this; if (this.tagName === 'SELECT' && this.children.length === 1) this.value = node.value; } }
  appendChild(node) { this.append(node); return node; }
  replaceChildren(...nodes) { this.children = []; this._text = ''; this.append(...nodes); }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key]; }
  removeAttribute(key) { delete this.attrs[key]; }
  addEventListener(key, callback) { (this.events[key] ||= []).push(callback); }
  removeEventListener(key, callback) { this.events[key] = (this.events[key] || []).filter(x => x !== callback); }
  fire(key, event = {}) { for (const callback of this.events[key] || []) callback(event); }
  matches(selector) { if (selector === 'option[value=Workspace]') return this.tagName === 'OPTION' && this.value === 'Workspace'; if (selector === '[role="alert"]') return this.attrs.role === 'alert'; return this.tagName.toLowerCase() === selector; }
  querySelector(selector) { return this.children.find(child => child.matches(selector)) || this.children.map(child => child.querySelector(selector)).find(Boolean); }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  getContext() { return {createLinearGradient:()=>({addColorStop(){}}), fillRect(){}, measureText:t=>({width:String(t).length*8}),getImageData:()=>({data:new Uint8ClampedArray([0,0,0,255])})}; }
  focus() {} select() {} showModal() { this.open = true; } close() { this.open = false; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(x => x !== this); }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
}
const document = { queryCommandSupported:()=>false, createElement: tag => { const node = new Element(tag); node.ownerDocument = document; return node; }, addEventListener() {}, removeEventListener() {} };
document.body = document.createElement('body'); document.documentElement = document.createElement('html');
globalThis.Element = Element; globalThis.HTMLElement = Element; globalThis.document = document;
globalThis.DragEvent = class {};
globalThis.window = { document, localStorage: { getItem: () => null }, addEventListener() {}, removeEventListener() {}, getComputedStyle: () => ({}) };
Object.defineProperty(globalThis, 'navigator', { value: { platform: 'MacIntel', userAgent: 'retained-node-test' }, configurable: true });
window.navigator = globalThis.navigator; globalThis.self=window;
const source=path.resolve(__dirname,'../../../../..');
const load=createRequire(path.join(source,'apps/developer/runtime/theia/package.json'));load('reflect-metadata');
const {TaskServerImpl}=load('@theia/task/lib/node/task-server'),{TaskManager}=load('@theia/task/lib/node/task-manager');
const {ProcessTaskRunner}=load('@theia/task/lib/node/process/process-task-runner'),{ProcessTask}=load('@theia/task/lib/node/process/process-task');
const {TerminalProcess,TaskTerminalProcess,ProcessManager,MultiRingBuffer}=load('@theia/process/lib/node');
const {ProblemMatcherRegistry}=load('@theia/task/lib/browser/task-problem-matcher-registry');
const bridge=require('../../ynx-workbench/lib/go-test-terminal.cjs');
bridge.installServer(TaskServerImpl.prototype,load('@theia/core/lib/common/uri').default);
bridge.installTerminal(TerminalProcess.prototype);
const logger={debug(){},info(){},warn(){},error(){}};
async function setup(t,{preserve=false}={}){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ynx-go-terminal-')));if(!preserve)t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.writeFile(path.join(root,'sample_test.go'),`package sample\nimport ("testing";"time")\nfunc TestPass(t *testing.T){t.Log("pass 中文")}\nfunc TestSkip(t *testing.T){t.Skip("skip")}\nfunc TestBad(t *testing.T){t.Error("bad result")}\nfunc TestSlow(t *testing.T){t.Log("ready");time.Sleep(time.Minute)}\n`);
 const manager=new TaskManager(logger),pm=new ProcessManager(logger),delegate=new ProcessTaskRunner(),server=new TaskServerImpl();delegate.logger=logger;
 const texts=new Map(),processes=new Map(),taskRefs=new Map(),finish=new Map(),completed=new Map(),markers=[],exits=[];
 delegate.taskTerminalProcessFactory=options=>{const p=new TerminalProcess(options,pm,new MultiRingBuffer({size:1048576}),logger);let text='';const stream=p.createOutputStream();stream.on('data',chunk=>{text+=chunk;texts.set(p.id,text)});processes.set(p.id,p);return p;};
 delegate.taskFactory=options=>{const task=new ProcessTask(manager,logger,options);taskRefs.set(task.id,task);return task;};
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_IDE_GO_ENTRY:path.join(goRoot,'bin','go'),YNX_IDE_GO_VERSION:goVersion};
 const runner=bridge.createRunner(delegate,env);server.logger=logger;server.taskManager=manager;server.runnerRegistry={getRunner:()=>runner};
 server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onDidProcessTaskOutput(event){markers.push(event);},onTaskExit(event){exits.push(event);completed.set(event.taskId,event);finish.get(event.taskId)?.(event)}}];
 const config=(name='yes',args=['test','-count=1','-v','.'])=>({_scope:require('node:url').pathToFileURL(root).toString(),runId:require('node:crypto').randomUUID(),type:name==='yes'?'ynx-go':'other',_source:'YNX Go',executionType:'process',stage:'test',target:'.',label:'test',command:env.YNX_IDE_GO_ENTRY,args,options:{cwd:root,env:{...process.env,GO111MODULE:'off',GOTOOLCHAIN:'local',GOPROXY:'off',GOSUMDB:'off',GOMAXPROCS:'2'}}});
 const wait=id=>completed.has(id)?Promise.resolve(completed.get(id)):new Promise(resolve=>finish.set(id,resolve));
 t.after(()=>server.dispose());return {root,server,config,wait,texts,taskRefs,processes,markers,exits,env,delegate,pm};
}
test('real Theia original task keeps readable output, early lines and original task identity', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);const config=f.config('yes',['test','-count=1','-v','.']);
 // Fixture has a long test, so select only the immediate test cases.
 await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestPass(t *testing.T){t.Log("pass 中文")}\nfunc TestSkip(t *testing.T){t.Skip("skip")}\nfunc TestBad(t *testing.T){t.Error("bad result")}\n`);
 const info=await f.server.run(config,'fixture');const task=f.taskRefs.get(info.taskId),exit=await f.wait(info.taskId);assert.equal(exit.taskId,info.taskId);assert.equal(exit.code,1);
 const text=f.texts.get(info.terminalId)||'';assert.match(text,/=== RUN[^\r\n]*TestPass\r\n/);assert.match(text,/pass 中文/);assert.match(text,/--- SKIP: TestSkip/);assert.match(text,/bad result/);assert.doesNotMatch(text,/"Action"\s*:/);
 const session=bridge.getSession(task);assert.ok(session);assert.equal(session.original,config);assert.equal(session.degraded,false);assert.equal(session.diagnostics.length,1);assert.equal(session.diagnostics[0].test,'TestBad');
 assert.equal(f.markers.length,1);assert.equal(f.markers[0].taskId,info.taskId);assert.equal(f.markers[0].ctx,'fixture');assert.equal(f.markers[0].problems[0].resource.path.fsPath(),path.join(f.root,'sample_test.go'));assert.match(f.markers[0].problems[0].marker.message,/bad result/);
 assert.deepEqual(config.args,['test','-count=1','-v','.']);
});
test('real Go example mismatch discloses missing Problems location on the original task', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t),printed=JSON.stringify(`header\n    ${path.join(f.root,'sample_test.go')}:9: ordinary output`);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "fmt"\nfunc Value(){}\nfunc Good(){}\nfunc ExampleValue(){\n fmt.Println(${printed})\n // Output: expected\n}\nfunc ExampleGood(){\n fmt.Println("good")\n // Output: good\n}\n`);
 const info=await f.server.run(f.config(),'example'),exit=await f.wait(info.taskId),text=f.texts.get(info.terminalId)||'',session=bridge.getSession(f.taskRefs.get(info.taskId));
 assert.equal(exit.code,1);assert.match(text,/--- FAIL: ExampleValue/);assert.match(text,/got:\r?\nheader/);assert.match(text,/ordinary output/);assert.match(text,/want:\r?\nexpected/);assert.match(text,/--- PASS: ExampleGood/);
 assert.equal(session.diagnostics.length,0);assert.equal(f.markers.length,0);assert.equal((text.match(/Go test diagnostics incomplete/g)||[]).length,1);assert.equal(session.degraded,true);
});
test('real Go test output preserves existing CRLF without adding a second carriage return', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);
 await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing";"fmt")\nfunc TestLineEndings(t *testing.T){fmt.Print("YNX_CRLF\\r\\nYNX_LF\\n")}\n`);
 const info=await f.server.run(f.config(),'line-endings'),exit=await f.wait(info.taskId),text=f.texts.get(info.terminalId)||'';
 assert.equal(exit.code,0);assert.match(text,/YNX_CRLF\r\nYNX_LF\r\n/);assert.doesNotMatch(text,/YNX_CRLF\r\r\n/);
});
test('real Go test output preserves CRLF split across JSON output events', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t),raw=[],original=TerminalProcess.prototype.createPseudoTerminal;
 TerminalProcess.prototype.createPseudoTerminal=function(...args){const result=original.apply(this,args),ring=args[2],enqueue=ring.enq;ring.enq=function(data,...rest){if(typeof data==='string')raw.push(data);return enqueue.call(this,data,...rest);};return result;};
 t.after(()=>{TerminalProcess.prototype.createPseudoTerminal=original;});
 await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing";"fmt";"strings")\nfunc TestSplitCRLF(t *testing.T){fmt.Print(strings.Repeat("Q",1023)+"\\r\\nYNX_END\\n")}\n`);
 const info=await f.server.run(f.config(),'split-line-endings'),exit=await f.wait(info.taskId),text=f.texts.get(info.terminalId)||'';
 const outputs=raw.join('').split(/\r?\n/).flatMap(line=>{try{const event=JSON.parse(line);return typeof event.Output==='string'?[event.Output]:[];}catch{return[];}});
 assert.ok(outputs.some((value,index)=>value.endsWith('\r') && outputs[index+1]?.startsWith('\n')),'the original Go JSON stream must split the CRLF across two output events');
 assert.equal(exit.code,0);assert.ok(text.includes('Q'.repeat(1023)+'\r\nYNX_END\r\n'));assert.doesNotMatch(text,/Q\r\r\nYNX_END/);
});
test('real Go multiline test failure keeps its continuation in Problems', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);
 await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestMultiline(t *testing.T){\n t.Errorf("first failure line\\nsecond failure line\\n/project/not_a_location.go:999: example")\n t.Error("independent failure")\n}\n`);
 const info=await f.server.run(f.config(),'multiline'),exit=await f.wait(info.taskId),text=f.texts.get(info.terminalId)||'';
 const markers=f.markers.flatMap(event=>event.problems||[]).filter(item=>item.marker);
 assert.equal(exit.code,1);assert.equal(markers.length,2);assert.match(markers[0].marker.message,/first failure line[\s\S]*second failure line[\s\S]*not_a_location\.go:999/,text);
 assert.match(markers[1].marker.message,/independent failure/);assert.ok(markers.every(item=>item.resource.path.fsPath()===path.join(f.root,'sample_test.go')));
});
test('unmatched task retains original arguments and output', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestPass(t *testing.T){t.Log("untouched")}\n`);
 const info=await f.server.run(f.config('other'),'fixture'),task=f.taskRefs.get(info.taskId),exit=await f.wait(info.taskId);assert.equal(exit.code,0);assert.equal(bridge.getSession(task),undefined);
 assert.match(f.texts.get(info.terminalId)||'',/untouched/);assert.doesNotMatch(f.texts.get(info.terminalId)||'',/"Action"\s*:/);assert.equal(f.markers.length,0);
});
test('original Theia task kill cancels the same transformed process', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing";"time")\nfunc TestSlow(t *testing.T){t.Log("ready");time.Sleep(time.Minute)}\n`);const info=await f.server.run(f.config(),'fixture'),task=f.taskRefs.get(info.taskId);const deadline=Date.now()+15000;
 while(!(f.texts.get(info.terminalId)||'').includes('ready')){if(Date.now()>deadline)throw Error('Go test did not reach ready');await new Promise(r=>setTimeout(r,30));}
 assert.equal(f.processes.get(info.terminalId),task.process);await f.server.kill(info.taskId);const exit=await f.wait(info.taskId);assert.equal(exit.taskId,info.taskId);assert.ok(exit.signal||exit.code!==0);assert.equal(f.markers.length,0);
});
test('concurrent original Theia Go tasks retain independent process and output sessions', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestBad(t *testing.T){t.Error("parallel failure")}\n`);
 const [a,b]=await Promise.all([f.server.run(f.config(),'first'),f.server.run(f.config(),'second')]);
 assert.notEqual(a.taskId,b.taskId);assert.notEqual(a.terminalId,b.terminalId);
 const [ea,eb]=await Promise.all([f.wait(a.taskId),f.wait(b.taskId)]);assert.equal(ea.code,1);assert.equal(eb.code,1);
 for(const [info,ctx] of [[a,'first'],[b,'second']]){const task=f.taskRefs.get(info.taskId),session=bridge.getSession(task);assert.equal(session.ctx,ctx);assert.equal(session.diagnostics.length,1);assert.match(f.texts.get(info.terminalId)||'',/parallel failure/);assert.doesNotMatch(f.texts.get(info.terminalId)||'',/"Action"\s*:/);assert.equal(f.markers.filter(event=>event.taskId===info.taskId&&event.ctx===ctx).length,1);}
});
test('output before TaskServer creation is retained for the same real task', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing"; "time")\nfunc TestBad(t *testing.T){t.Error("early failure")}\nfunc TestWait(t *testing.T){time.Sleep(2*time.Second)}\n`);
 const original=f.server.runnerRegistry.getRunner;
 f.server.runnerRegistry.getRunner=(...args)=>{const runner=original(...args);return {async run(...params){const task=await runner.run(...params),deadline=Date.now()+15000;while(!(f.texts.get(task.process.id)||'').includes('early failure')){if(Date.now()>deadline)throw Error('Original early output unavailable');await new Promise(resolve=>setTimeout(resolve,20));}return task;}};};
 const info=await f.server.run(f.config(),'early');assert.equal(f.markers.length,1);assert.equal(f.markers[0].taskId,info.taskId);assert.equal(f.markers[0].ctx,'early');assert.match(f.markers[0].problems[0].marker.message,/early failure/);
 const exit=await f.wait(info.taskId);assert.equal(exit.code,1);assert.match(f.texts.get(info.terminalId)||'',/=== RUN\s+TestBad/);
});
test('compiler diagnostics still pass through original Theia collector', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'bad.go'),'package sample\nfunc bad(){ missing() }\n');await fs.writeFile(path.join(f.root,'sample_test.go'),'package sample\n');
 const meta=load(path.join(source,'apps/developer/native/ynx-go/package.json')),registry=new ProblemMatcherRegistry();
 const matcher=await registry.getProblemMatcherFromContribution(meta.contributes.problemMatchers.find(x=>x.name==='ynx-go-compile'));
 const info=await f.server.run(f.config(),'compile',{customization:{problemMatcher:[matcher]}});const exit=await f.wait(info.taskId);assert.equal(exit.code,1);
 assert.match(f.texts.get(info.terminalId)||'',/undefined: missing/);assert.ok(f.markers.some(e=>e.taskId===info.taskId&&e.problems.some(p=>/undefined: missing/.test(p.marker?.message||''))));
});
test('late real Go compiler output cannot replace a newer task result', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t),URI=load('@theia/core/lib/common/uri').default,{TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),{ProblemManager}=load('@theia/markers/lib/browser/problem/problem-manager');
 const root=URI.fromFilePath(f.root),changed=new Emitter(),watcher=new TaskWatcher(),problems=new ProblemManager(),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:root}],onWorkspaceChanged:changed.event};
 const dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,problems,URI,{onDidChangeTextDocument:new Emitter().event},{onDidFilesChange:new Emitter().event});t.after(dispose);
 const client=watcher.getTaskClient(),held=[],old=f.config();let firstId;f.server.clients.push(new Proxy(client,{get(target,key){if(key==='onTaskCreated')return event=>{if(event.config?.runId===old.runId)firstId=event.taskId;return target.onTaskCreated(event);};if(key==='onDidProcessTaskOutput')return event=>{if(event.config?.runId===old.runId&&event.problems?.some(row=>row.marker)){held.push(event);return;}return target.onDidProcessTaskOutput(event);};if(key==='onTaskExit')return event=>{if(event.taskId===firstId)return;return target.onTaskExit(event);};const value=target[key];return typeof value==='function'?value.bind(target):value;}}));
 const registry=new ProblemMatcherRegistry(),meta=load(path.join(source,'apps/developer/native/ynx-go/package.json')),matcher=await registry.getProblemMatcherFromContribution(meta.contributes.problemMatchers.find(value=>value.name==='ynx-go-compile'));matcher.owner='ynx-go:'+JSON.stringify([root.toString(),'.']);matcher.filePrefix=f.root;
 await fs.writeFile(path.join(f.root,'bad.go'),'package sample\nfunc bad(){ missing() }\n');await fs.writeFile(path.join(f.root,'sample_test.go'),'package sample\n');
 const first=await f.server.run(old,root.toString(),{customization:{problemMatcher:[matcher]}});assert.equal((await f.wait(first.taskId)).code,1);assert.ok(held.length);
 for(const event of held)client.onDidProcessTaskOutput(event);assert.ok(problems.findMarkers().length>0,'the original task remains observable before the newer task starts');
 for(const item of problems.findMarkers())problems.setMarkers(new URI(item.uri),item.owner,[]);
 await fs.writeFile(path.join(f.root,'bad.go'),'package sample\nfunc good(){}\n');const next=await f.server.run(f.config(),root.toString(),{customization:{problemMatcher:[matcher]}});assert.equal((await f.wait(next.taskId)).code,0);
 for(const event of held)client.onDidProcessTaskOutput(event);assert.equal(problems.findMarkers().length,0);
});
test('a delayed real Go compiler marker cannot cross a project switch', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t),vm=require('node:vm'),URI=load('@theia/core/lib/common/uri').default,{TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),{ProblemManager}=load('@theia/markers/lib/browser/problem/problem-manager');
 await fs.writeFile(path.join(f.root,'bad.go'),'package sample\nfunc bad(){ missing() }\n');await fs.writeFile(path.join(f.root,'sample_test.go'),'package sample\n');
 const root=URI.fromFilePath(f.root),other=URI.fromFilePath(path.join(f.root,'other')),changed=new Emitter(),watcher=new TaskWatcher(),problems=new ProblemManager(),workspace={workspace:{resource:root},tryGetRoots(){return[{resource:this.workspace.resource}];},onWorkspaceChanged:changed.event};
 const dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,problems,URI,{onDidChangeTextDocument:new Emitter().event},{onDidFilesChange:new Emitter().event});t.after(dispose);
 const sourceText=await fs.readFile(load.resolve('@theia/task/lib/browser/task-service'),'utf8'),begin=sourceText.indexOf('        this.taskWatcher.onOutputProcessed(async (event) => {'),end=sourceText.indexOf('        this.taskWatcher.onBackgroundTaskEnded(',begin);
 const listen=vm.runInNewContext(`(function(){${sourceText.slice(begin,end)}})`,{common_2:load('@theia/task/lib/common'),uri_1:{default:URI},vscode_languageserver_protocol_1:load('@theia/core/shared/vscode-languageserver-protocol')});
 let release,entered;const gate=new Promise(resolve=>release=resolve),arrived=new Promise(resolve=>entered=resolve);t.after(()=>release());
 listen.call({taskWatcher:watcher,problemManager:problems,isEventForThisClient:ctx=>ctx===workspace.workspace.resource.toString(),getRunningTasks:async()=>{await gate;return[];},taskDefinitionRegistry:{compareTasks:()=>false},monacoWorkspace:{getTextDocument:()=>undefined}});f.server.clients.push({onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){},onDidProcessTaskOutput(event){if(event.problems?.some(problem=>problem.description?.owner?.startsWith('ynx-go:')))entered();}},watcher.getTaskClient());
 const registry=new ProblemMatcherRegistry(),meta=load(path.join(source,'apps/developer/native/ynx-go/package.json')),matcher=await registry.getProblemMatcherFromContribution(meta.contributes.problemMatchers.find(value=>value.name==='ynx-go-compile'));matcher.owner='ynx-go:'+JSON.stringify([root.toString(),'.']);
 const info=await f.server.run(f.config(),root.toString(),{customization:{problemMatcher:[matcher]}});await arrived;workspace.workspace={resource:other};changed.fire();release();await f.wait(info.taskId);await new Promise(resolve=>setImmediate(resolve));assert.equal(problems.findMarkers().length,0);
});
test('real Go compiler tasks preserve other packages and custom matcher problems', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t),vm=require('node:vm'),URI=load('@theia/core/lib/common/uri').default,{TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{ProblemManager}=load('@theia/markers/lib/browser/problem/problem-manager');
 const watcher=new TaskWatcher(),problems=new ProblemManager(),root=URI.fromFilePath(f.root),sourceText=await fs.readFile(load.resolve('@theia/task/lib/browser/task-service'),'utf8'),{Emitter}=load('@theia/core/lib/common/event'),changed=new Emitter();
 const workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:root}],onWorkspaceChanged:changed.event},dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,problems,URI,{onDidChangeTextDocument:new Emitter().event},{onDidFilesChange:new Emitter().event});t.after(dispose);
 const begin=sourceText.indexOf('        this.taskWatcher.onOutputProcessed(async (event) => {'),end=sourceText.indexOf('        this.taskWatcher.onBackgroundTaskEnded(',begin);assert.ok(begin>=0&&end>begin);
 const listen=vm.runInNewContext(`(function(){${sourceText.slice(begin,end)}})`,{common_2:load('@theia/task/lib/common'),uri_1:{default:URI},vscode_languageserver_protocol_1:load('@theia/core/shared/vscode-languageserver-protocol')});
 const service={taskWatcher:watcher,problemManager:problems,isEventForThisClient:ctx=>ctx===root.toString(),getRunningTasks:async()=>[],taskDefinitionRegistry:{compareTasks:()=>false},monacoWorkspace:{getTextDocument:()=>undefined}};listen.call(service);f.server.clients.push(watcher.getTaskClient());
 const removeStart=sourceText.indexOf('    async removeProblemMarkers(option) {'),removeEnd=sourceText.indexOf('    /**',removeStart),{removeProblemMarkers}=vm.runInNewContext(`({${sourceText.slice(removeStart,removeEnd).trim()}})`,{uri_1:{default:URI}});
 const matcherStart=sourceText.indexOf('    async resolveProblemMatchers(task, customizationObject) {'),matcherEnd=sourceText.indexOf('    async getTaskCustomization(task) {'),matcherProto=vm.runInNewContext(`({${sourceText.slice(matcherStart,matcherEnd).trim()}})`,{uri_1:{default:URI}});
 require('../../ynx-workbench/lib/go-diagnostic-path').install(matcherProto,URI,load('@theia/task/lib/common/problem-matcher-protocol').FileLocationKind);
 const registry=new ProblemMatcherRegistry(),meta=load(path.join(source,'apps/developer/native/ynx-go/package.json')),shared=await registry.getProblemMatcherFromContribution(meta.contributes.problemMatchers.find(value=>value.name==='ynx-go-compile'));registry.matchers.set(shared.name,shared);registry.onReady=async()=>{};
 Object.assign(service,{problemMatcherRegistry:registry,variableResolverService:{resolve:async()=>f.root},workspaceService:workspace});Object.setPrototypeOf(service,matcherProto);
 const configs=[];for(const target of ['first','second']){const dir=path.join(f.root,target);await fs.mkdir(dir);await fs.writeFile(path.join(dir,'main.go'),'package sample\nfunc bad(){ missing() }\n');const config=f.config();config.target=target;config.options.cwd=dir;configs.push(config);
  const matcher=await service.resolveProblemMatchers(config,{problemMatcher:['$ynx-go-compile']});if(target==='first')matcher.push({...matcher[0],owner:'user-custom-go'});const info=await f.server.run(config,root.toString(),{customization:{problemMatcher:matcher}});assert.equal((await f.wait(info.taskId)).code,1);
  const expected=configs.length+1;for(let n=0;n<100&&problems.findMarkers().length<expected;n++)await new Promise(resolve=>setTimeout(resolve,10));assert.equal(problems.findMarkers().length,expected);
 }
 const matcher=await service.resolveProblemMatchers(configs[0],{problemMatcher:['$ynx-go-compile']});await removeProblemMarkers.call(service,{customization:{problemMatcher:matcher}});await fs.writeFile(path.join(f.root,'first','main.go'),'package sample\nfunc good(){}\n');
 const retry=await f.server.run(configs[0],root.toString(),{customization:{problemMatcher:matcher}});assert.equal((await f.wait(retry.taskId)).code,0);
 assert.deepEqual(problems.findMarkers().map(value=>value.uri).sort(),[URI.fromFilePath(path.join(f.root,'first','main.go')).toString(),URI.fromFilePath(path.join(f.root,'second','main.go')).toString()].sort());
 assert.ok(f.markers.some(event=>event.problems?.some(row=>row.description?.owner==='user-custom-go')&&event.problems?.some(row=>row.description?.owner?.startsWith('ynx-go:'))));
});
test('project switch before failure never publishes a marker to the old or new project', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing";"time")\nfunc TestBad(t *testing.T){time.Sleep(700*time.Millisecond);t.Error("old project")}\n`);
 const info=await f.server.run(f.config(),'original');f.env.YNX_LOCAL_WORKSPACE=path.join(f.root,'other');await f.wait(info.taskId);assert.equal(f.markers.length,0);
});
test('mutating original task configuration cannot publish a marker under a different identity', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing";"time")\nfunc TestBad(t *testing.T){time.Sleep(700*time.Millisecond);t.Error("old task")}\n`);
 const config=f.config(),info=await f.server.run(config,'original');config.options.cwd=path.join(f.root,'other');await f.wait(info.taskId);assert.equal(f.markers.length,0);
});
test('an older overlapping Go test cannot publish problems after a newer passing test', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing";"time";"os")\nfunc TestSame(t *testing.T){if os.Getenv("YNX_TEST_ORDER")=="old" {t.Log("older ready");time.Sleep(4*time.Second);t.Error("old failure")}}\n`);
 const old=f.config();old.options.env.YNX_TEST_ORDER='old';const first=await f.server.run(old,'same');
 for(let n=0;n<400&&!/older ready/.test(f.texts.get(first.terminalId)||'');n++)await new Promise(resolve=>setTimeout(resolve,25));
 assert.match(f.texts.get(first.terminalId)||'',/older ready/);const newer=f.config();newer.options.env.YNX_TEST_ORDER='new';const second=await f.server.run(newer,'same');
 const newerExit=await f.wait(second.taskId);assert.equal(newerExit.code,0);const olderExit=await f.wait(first.taskId);assert.equal(olderExit.code,1);
 assert.match(f.texts.get(first.terminalId)||'',/old failure/);assert.equal(f.markers.some(event=>event.taskId===first.taskId&&event.problems?.some(problem=>problem.marker)),false);
});
test('a newer Go test retires problems already emitted by an older running test', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing";"time";"os")\nfunc TestSame(t *testing.T){if os.Getenv("YNX_TEST_ORDER")=="old" {t.Run("early",func(t *testing.T){t.Error("early failure")});t.Log("older ready");time.Sleep(4*time.Second);t.Error("late failure")}}\n`);
 const old=f.config();old.options.env.YNX_TEST_ORDER='old';const first=await f.server.run(old,'same');
 for(let n=0;n<400&&!f.markers.some(event=>event.taskId===first.taskId&&event.problems?.some(problem=>problem.marker));n++)await new Promise(resolve=>setTimeout(resolve,25));
 const early=f.markers.find(event=>event.taskId===first.taskId&&event.problems?.some(problem=>problem.marker));assert.ok(early);const owner=early.problems.find(problem=>problem.marker).description.owner;
 const newer=f.config();newer.options.env.YNX_TEST_ORDER='new';const second=await f.server.run(newer,'same'),count=f.markers.filter(event=>event.taskId===first.taskId&&event.problems?.some(problem=>problem.marker)).length;
 assert.ok(f.markers.some(event=>event.taskId===second.taskId&&event.problems?.some(problem=>!problem.marker&&problem.description.owner===owner)));
 assert.equal((await f.wait(second.taskId)).code,0);assert.equal((await f.wait(first.taskId)).code,1);assert.equal(f.markers.filter(event=>event.taskId===first.taskId&&event.problems?.some(problem=>problem.marker)).length,count);
 assert.match(f.texts.get(first.terminalId)||'',/late failure/);
});
test('a later passing task clears completed failure markers for the same project', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestBad(t *testing.T){t.Error("failure")}\n`);
 const first=await f.server.run(f.config(),'same');await f.wait(first.taskId);const old=f.markers.find(e=>e.problems?.some(p=>p.marker));assert.ok(old);const owner=old.problems[0].description.owner;
 await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestGood(t *testing.T){}\n`);
 const second=await f.server.run(f.config(),'same');await f.wait(second.taskId);assert.ok(f.markers.some(e=>e.taskId===second.taskId&&e.problems?.some(p=>!p.marker&&p.description.owner===owner)));
});
test('unavailable ring buffer never exposes structured JSON to the user', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestGood(t *testing.T){}\n`);
 const factory=f.delegate.taskTerminalProcessFactory;f.delegate.taskTerminalProcessFactory=options=>{const process=factory(options);Object.defineProperty(process,'ringBuffer',{value:undefined,configurable:true});return process;};
 const info=await f.server.run(f.config(),'missing-ring');await f.wait(info.taskId);assert.doesNotMatch(f.texts.get(info.terminalId)||'',/"Action"\s*:/);
});
test('switching away and back before the failure does not accept the old marker', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing";"time")\nfunc TestBad(t *testing.T){time.Sleep(700*time.Millisecond);t.Error("old project")}\n`);
 const {TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),URI=load('@theia/core/lib/common/uri').default;
 const watcher=new TaskWatcher(),changed=new Emitter(),root=URI.fromFilePath(f.root),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:workspace.workspace.resource}],onWorkspaceChanged:changed.event},items=[];
 const manager={findMarkers:({owner})=>items.filter(item=>item.owner===owner),setMarkers(uri,owner,markers){for(let i=items.length-1;i>=0;i--)if(items[i].uri===uri.toString()&&items[i].owner===owner)items.splice(i,1);for(const item of markers)items.push({uri:uri.toString(),owner,data:item});}};
 const dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,manager,URI,{onDidChangeTextDocument:new Emitter().event},{onDidFilesChange:new Emitter().event});t.after(dispose);f.server.clients.push(watcher.getTaskClient());
 const info=await f.server.run(f.config(),root.toString());workspace.workspace={resource:URI.fromFilePath(path.join(f.root,'other'))};changed.fire();workspace.workspace={resource:root};changed.fire();await f.wait(info.taskId);assert.equal(items.length,0);assert.equal(f.markers.length,1);
});
test('a buffer missing before PTY creation rejects without dispatch', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);let processCreated=false;
 f.delegate.taskTerminalProcessFactory=options=>{const process=new TerminalProcess(options,new ProcessManager(logger),undefined,logger);processCreated=true;return process;};
 await assert.rejects(f.server.run(f.config(),'missing-before-start'));assert.equal(processCreated,false);assert.equal(f.taskRefs.size,0);assert.equal(f.markers.length,0);
});
test('a real original task that exits before TaskServer subscription reports its own exit exactly once', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestBad(t *testing.T){t.Error("quick failure")}\n`);
 const original=f.server.runnerRegistry.getRunner;
 f.server.runnerRegistry.getRunner=(...args)=>{const runner=original(...args);return {async run(...params){const task=await runner.run(...params),deadline=Date.now()+15000;while(!bridge.getSession(task)?.closed){if(Date.now()>deadline)throw Error('Original fast task did not exit');await new Promise(resolve=>setTimeout(resolve,20));}return task;}};};
 const info=await f.server.run(f.config(),'quick'),outcome=await Promise.race([f.wait(info.taskId),new Promise(resolve=>setTimeout(()=>resolve('missing'),150))]);
 assert.notEqual(outcome,'missing');assert.equal(outcome.taskId,info.taskId);assert.equal(outcome.code,1);assert.equal(f.exits.filter(event=>event.taskId===info.taskId).length,1);assert.equal(f.markers.filter(event=>event.taskId===info.taskId&&event.problems.some(p=>p.marker)).length,1);
});
test('changing original run identity before output does not attribute a failure to it', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing";"time")\nfunc TestBad(t *testing.T){time.Sleep(700*time.Millisecond);t.Error("old request")}\n`);
 const config=f.config(),info=await f.server.run(config,'original');config.runId=require('node:crypto').randomUUID();await f.wait(info.taskId);assert.equal(f.markers.length,0);
});
test('real TaskTerminalProcess preserves command-history control sequences and readable output', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestGood(t *testing.T){t.Log("hello")}\n`);
 f.delegate.taskTerminalProcessFactory=options=>{const p=new TaskTerminalProcess(options,f.pm,new MultiRingBuffer({size:1048576}),logger);let text='';p.createOutputStream().on('data',chunk=>{text+=chunk;f.texts.set(p.id,text)});f.processes.set(p.id,p);return p;};
 const config=f.config();config.enableCommandHistory=true;const info=await f.server.run(config,'history'),exit=await f.wait(info.taskId);assert.equal(exit.code,0);
 const text=f.texts.get(info.terminalId)||'';assert.match(text,/hello/);assert.match(text,/\x1b\]133;command_started;/);assert.match(text,/\x1b\]133;prompt_started/);assert.doesNotMatch(text,/"Action"\s*:/);
});
test('actual Theia TaskWatcher and ProblemManager receive the original failed task marker', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestPass(t *testing.T){t.Log("pass log")}\nfunc TestSkip(t *testing.T){t.Skip("skip log")}\nfunc TestParent(t *testing.T){t.Run("bad",func(t *testing.T){t.Error("failed output")});t.Run("good",func(t *testing.T){t.Log("child pass")})}\n`);
 const {TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),{ProblemManager}=load('@theia/markers/lib/browser/problem/problem-manager'),URI=load('@theia/core/lib/common/uri').default;
 const watcher=new TaskWatcher(),changed=new Emitter(),root=URI.fromFilePath(f.root),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:root}],onWorkspaceChanged:changed.event},problems=new ProblemManager();
 const dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,problems,URI,{onDidChangeTextDocument:new Emitter().event},{onDidFilesChange:new Emitter().event});t.after(dispose);f.server.clients.push(watcher.getTaskClient());
 const info=await f.server.run(f.config(),root.toString()),exit=await f.wait(info.taskId);assert.equal(exit.code,1);
 const markers=problems.findMarkers();assert.equal(markers.length,1);assert.equal(markers[0].uri,URI.fromFilePath(path.join(f.root,'sample_test.go')).toString());assert.match(markers[0].data.message,/TestParent\/bad: failed output/);
});
test('actual ProblemManager removes completed failure markers after a new passing task', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestBad(t *testing.T){t.Error("old failure")}\n`);
 const {TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),{ProblemManager}=load('@theia/markers/lib/browser/problem/problem-manager'),URI=load('@theia/core/lib/common/uri').default;
 const watcher=new TaskWatcher(),changed=new Emitter(),root=URI.fromFilePath(f.root),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:root}],onWorkspaceChanged:changed.event},problems=new ProblemManager();
 const dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,problems,URI,{onDidChangeTextDocument:new Emitter().event},{onDidFilesChange:new Emitter().event});t.after(dispose);f.server.clients.push(watcher.getTaskClient());
 const first=await f.server.run(f.config(),root.toString());await f.wait(first.taskId);assert.equal(problems.findMarkers().length,1);
 await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestGood(t *testing.T){}\n`);
 const second=await f.server.run(f.config(),root.toString());await f.wait(second.taskId);assert.equal(problems.findMarkers().length,0);
});
test('actual ProblemManager keeps newer Go test results when an older task finishes late', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing";"time";"os")\nfunc TestSame(t *testing.T){if os.Getenv("YNX_TEST_ORDER")=="old" {t.Run("early",func(t *testing.T){t.Error("old early")});t.Log("ready");time.Sleep(4*time.Second);t.Error("old late")}}\n`);
 const {TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),{ProblemManager}=load('@theia/markers/lib/browser/problem/problem-manager'),URI=load('@theia/core/lib/common/uri').default;
 const watcher=new TaskWatcher(),changed=new Emitter(),root=URI.fromFilePath(f.root),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:root}],onWorkspaceChanged:changed.event},problems=new ProblemManager();
 const dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,problems,URI,{onDidChangeTextDocument:new Emitter().event},{onDidFilesChange:new Emitter().event});t.after(dispose);f.server.clients.push(watcher.getTaskClient());
 const old=f.config();old.options.env.YNX_TEST_ORDER='old';const first=await f.server.run(old,root.toString());
 for(let n=0;n<400&&!problems.findMarkers().length;n++)await new Promise(resolve=>setTimeout(resolve,25));assert.match(problems.findMarkers()[0]?.data.message||'',/old early/);
 const next=f.config();next.options.env.YNX_TEST_ORDER='new';const second=await f.server.run(next,root.toString());assert.equal(problems.findMarkers().length,0);
 assert.equal((await f.wait(second.taskId)).code,0);assert.equal((await f.wait(first.taskId)).code,1);assert.equal(problems.findMarkers().length,0);assert.match(f.texts.get(first.terminalId)||'',/old late/);
});
test('a passing Go test in another package keeps the original package failure', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t),firstDir=path.join(f.root,'first'),secondDir=path.join(f.root,'second');await fs.mkdir(firstDir);await fs.mkdir(secondDir);
 await fs.writeFile(path.join(firstDir,'first_test.go'),'package first\nimport "testing"\nfunc TestBad(t *testing.T){t.Error("first package failure")}\n');
 await fs.writeFile(path.join(secondDir,'second_test.go'),'package second\nimport "testing"\nfunc TestGood(t *testing.T){}\n');
 const {TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),{ProblemManager}=load('@theia/markers/lib/browser/problem/problem-manager'),URI=load('@theia/core/lib/common/uri').default;
 const watcher=new TaskWatcher(),root=URI.fromFilePath(f.root),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:root}],onWorkspaceChanged:new Emitter().event},problems=new ProblemManager();
 const dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,problems,URI,{onDidChangeTextDocument:new Emitter().event},{onDidFilesChange:new Emitter().event});t.after(dispose);f.server.clients.push(watcher.getTaskClient());
 const config=target=>{const value=f.config();value.target=target;value.options.cwd=path.join(f.root,target);return value;};
 const first=await f.server.run(config('first'),root.toString());assert.equal((await f.wait(first.taskId)).code,1);assert.equal(problems.findMarkers().length,1);
 const second=await f.server.run(config('second'),root.toString());assert.equal((await f.wait(second.taskId)).code,0);
 const markers=problems.findMarkers();assert.equal(markers.length,1);assert.equal(markers[0].uri,URI.fromFilePath(path.join(firstDir,'first_test.go')).toString());assert.match(markers[0].data.message,/first package failure/);
 await fs.writeFile(path.join(firstDir,'first_test.go'),'package first\nimport "testing"\nfunc TestGood(t *testing.T){}\n');
 const retry=await f.server.run(config('first'),root.toString());assert.equal((await f.wait(retry.taskId)).code,0);assert.equal(problems.findMarkers().length,0);
});
test('editing a Go source while its real test runs suppresses its stale failure marker', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t),file=path.join(f.root,'sample_test.go');await fs.writeFile(file,`package sample\nimport ("testing";"time")\nfunc TestBad(t *testing.T){t.Log("ready");time.Sleep(700*time.Millisecond);t.Error("old result")}\n`);
 const {TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),{ProblemManager}=load('@theia/markers/lib/browser/problem/problem-manager'),URI=load('@theia/core/lib/common/uri').default;
 const watcher=new TaskWatcher(),changed=new Emitter(),edits=new Emitter(),root=URI.fromFilePath(f.root),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:root}],onWorkspaceChanged:changed.event},problems=new ProblemManager();
 const dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,problems,URI,{onDidChangeTextDocument:edits.event},{onDidFilesChange:new Emitter().event});t.after(dispose);f.server.clients.push(watcher.getTaskClient());
 const info=await f.server.run(f.config(),root.toString()),deadline=Date.now()+15000;while(!(f.texts.get(info.terminalId)||'').includes('ready')){if(Date.now()>deadline)throw Error('Original Go test did not start');await new Promise(resolve=>setTimeout(resolve,20));}
 await fs.writeFile(file,'package sample\n// source changed during the original test\n');edits.fire({model:{uri:URI.fromFilePath(file).toString()}});
 const exit=await f.wait(info.taskId);assert.equal(exit.code,1);assert.match(f.texts.get(info.terminalId)||'',/old result/);assert.ok(f.markers.some(event=>event.taskId===info.taskId&&event.problems.some(item=>/old result/.test(item.marker?.message||''))));assert.equal(problems.findMarkers().length,0);
});
test('real native watcher labels changed Go test results and a passing retest clears them', {timeout:30000,skip:!realGo||process.platform!=='darwin'},async t=>{
 const f=await setup(t),file=path.join(f.root,'sample_test.go');await fs.writeFile(file,`package sample\nimport ("testing";"time")\nfunc TestBad(t *testing.T){t.Log("ready");time.Sleep(3*time.Second);t.Error("old disk result")}\n`);
 const {TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),{ProblemManager}=load('@theia/markers/lib/browser/problem/problem-manager'),URI=load('@theia/core/lib/common/uri').default;
 const {Container}=load('@theia/core/shared/inversify'),{ILogger}=load('@theia/core/lib/common'),backend=load('@theia/filesystem/lib/node/filesystem-backend-module');
 const {FileSystemWatcherService,FileSystemWatcherServer}=load('@theia/filesystem/lib/common/filesystem-watcher-protocol'),{ParcelWatcherOptions}=load('@theia/filesystem/lib/node/parcel-watcher/parcel-options');
 const {DiskFileSystemProvider}=load('@theia/filesystem/lib/node/disk-file-system-provider'),{FileService}=load('@theia/filesystem/lib/browser/file-service');
 const container=new Container();container.bind(ILogger).toConstantValue(logger);backend.bindFileSystemWatcherServer(container.bind.bind(container));
 container.rebind(ParcelWatcherOptions).toConstantValue({backend:'kqueue'});container.rebind(FileSystemWatcherService).toDynamicValue(backend.createParcelFileSystemWatcherService).inSingletonScope();
 const service=container.get(FileSystemWatcherService),disk=new DiskFileSystemProvider();disk.watcher=container.get(FileSystemWatcherServer);disk.logger=logger;disk.init();
 const files=new FileService();files.preferences={get:(_key,fallback)=>fallback};files.logger=logger;files.registerProvider('file',disk);
 const watcher=new TaskWatcher(),changed=new Emitter(),root=URI.fromFilePath(f.root),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:root}],onWorkspaceChanged:changed.event},problems=new ProblemManager();
 const dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,problems,URI,{onDidChangeTextDocument:new Emitter().event},files);f.server.clients.push(watcher.getTaskClient());
 let observed=false;const listener=files.onDidFilesChange(event=>{if(event.contains(URI.fromFilePath(file)))observed=true;});const watch=files.watch(root,{recursive:true,excludes:[]});
 try{
  const wait=async predicate=>{const deadline=Date.now()+7000;while(!predicate()){if(Date.now()>deadline)throw Error('Native watcher event did not arrive');await new Promise(resolve=>setTimeout(resolve,30));}};
  await wait(()=>service.watchers.size>0);await Promise.all([...service.watchers.values()].map(item=>item.whenStarted));
  const info=await f.server.run(f.config(),root.toString());await wait(()=>(f.texts.get(info.terminalId)||'').includes('ready'));
  const external=require('node:child_process').spawnSync(process.execPath,['-e','require("node:fs").writeFileSync(process.argv[1],process.argv[2])',file,'package sample\n// changed by another process\n'],{encoding:'utf8'});assert.equal(external.status,0,external.stderr);await wait(()=>observed);const exit=await f.wait(info.taskId);
  assert.equal(exit.code,1);assert.match(f.texts.get(info.terminalId)||'',/old disk result/);assert.ok(f.markers.some(event=>event.taskId===info.taskId&&event.problems.some(item=>/old disk result/.test(item.marker?.message||''))));assert.ok(problems.findMarkers().some(item=>/file change.*verify.*old disk result/i.test(item.data.message)));
  observed=false;await fs.writeFile(file,`package sample\nimport "testing"\nfunc TestBad(t *testing.T){t.Error("current failure")}\n`);await wait(()=>observed);
  const second=await f.server.run(f.config(),root.toString()),failed=await f.wait(second.taskId);assert.equal(failed.code,1);assert.ok(problems.findMarkers().some(item=>/current failure/.test(item.data.message)));
  observed=false;await fs.writeFile(file,`package sample\nimport "testing"\nfunc TestGood(t *testing.T){}\n`);await wait(()=>observed);assert.ok(problems.findMarkers().some(item=>/file change.*verify.*current failure/i.test(item.data.message)));
  const third=await f.server.run(f.config(),root.toString()),passed=await f.wait(third.taskId);assert.equal(passed.code,0);assert.equal(problems.findMarkers().length,0);
 }finally{watch.dispose();listener.dispose();dispose();disk.dispose();for(const item of service.watchers.values()){clearTimeout(item.deferredDisposalTimer);await item._dispose();}}
});
test('a symlinked test file outside the original project does not create an external marker', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t),outside=await fs.mkdtemp(path.join(os.tmpdir(),'ynx-go-outside-'));t.after(()=>fs.rm(outside,{recursive:true,force:true}));
 await fs.writeFile(path.join(outside,'external_test.go'),`package sample\nimport "testing"\nfunc TestExternal(t *testing.T){t.Error("outside project")}\n`);await fs.rm(path.join(f.root,'sample_test.go'));await fs.symlink(path.join(outside,'external_test.go'),path.join(f.root,'external_test.go'));
 const info=await f.server.run(f.config(),'outside'),exit=await f.wait(info.taskId),text=f.texts.get(info.terminalId)||'';assert.equal(exit.code,1);assert.match(text,/outside project/);assert.equal((text.match(/Go test diagnostics incomplete/gi)||[]).length,1);assert.equal(f.markers.length,0);
});
test('a post-test runtime fatal error warns in the original Go task terminal',{timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t,{preserve:true});await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing";"sync")\nfunc TestOne(t *testing.T){}\nfunc TestMain(m *testing.M){m.Run();var lock sync.Mutex;lock.Unlock()}\n`);
 const info=await f.server.run(f.config(),'post-test-fatal'),exit=await f.wait(info.taskId),text=f.texts.get(info.terminalId)||'';
 assert.notEqual(exit.code,0);assert.match(text,/fatal error:/);assert.equal((text.match(/Go test diagnostics incomplete/gi)||[]).length,1);assert.equal(f.markers.length,0);assert.equal(f.taskRefs.size,1);
});
test('a post-test panic warns in the original Go task terminal without a guessed marker',{timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t,{preserve:true});await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestOne(t *testing.T){}\nfunc TestMain(m *testing.M){m.Run();panic("after tests")}\n`);
 const info=await f.server.run(f.config(),'post-test-panic'),exit=await f.wait(info.taskId),text=f.texts.get(info.terminalId)||'';
 assert.notEqual(exit.code,0);assert.match(text,/panic: after tests/);assert.equal((text.match(/Go test diagnostics incomplete/gi)||[]).length,1);assert.equal(f.markers.length,0);assert.equal(f.taskRefs.size,1);
});
test('a vanished test source reports incomplete diagnostics without inventing a marker',{timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("os"; "testing")\nfunc TestMissing(t *testing.T){if err:=os.Remove("sample_test.go");err!=nil{t.Fatal(err)};t.Error("original failing assertion")}\n`);
 const info=await f.server.run(f.config(),'missing-source'),exit=await f.wait(info.taskId),text=f.texts.get(info.terminalId)||'';
 assert.equal(exit.code,1);assert.match(text,/original failing assertion/);assert.match(text,/Go test diagnostics incomplete/);assert.equal(f.markers.length,0);
});
test('a helper and project file with the same basename never point at the wrong source', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.mkdir(path.join(f.root,'helper'));
 await fs.writeFile(path.join(f.root,'helper','helper.go'),'package helper\nimport "testing"\nfunc Fail(t *testing.T){t.Error("helper failure")}\n');await fs.writeFile(path.join(f.root,'helper.go'),'package sample\n');
 await fs.writeFile(path.join(f.root,'sample_test.go'),'package sample\nimport ("testing"; "./helper")\nfunc TestBad(t *testing.T){helper.Fail(t)}\n');
 const info=await f.server.run(f.config(),'same-name'),exit=await f.wait(info.taskId);assert.equal(exit.code,1);const problem=f.markers.flatMap(x=>x.problems).find(x=>x.marker);
 assert.ok(problem);assert.equal(problem.resource.path.fsPath(),path.join(f.root,'helper','helper.go'));
});
test('an unverified Go version retains the original task without JSON conversion', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestGood(t *testing.T){t.Log("normal output")}\n`);
 f.env.YNX_IDE_GO_VERSION='go version go1.24.0 darwin/arm64';const config=f.config(),info=await f.server.run(config,'older');const exit=await f.wait(info.taskId);
 assert.equal(exit.code,0);assert.equal(bridge.getSession(f.taskRefs.get(info.taskId)),undefined);assert.match(f.texts.get(info.terminalId)||'',/normal output/);assert.deepEqual(config.args,['test','-count=1','-v','.']);
});
test('excessive test output reports incomplete diagnostics without replaying the task', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing";"strings")\nfunc TestBad(t *testing.T){t.Log(strings.Repeat("x",270000));t.Error("final failure")}\n`);
 const info=await f.server.run(f.config(),'flood'),exit=await f.wait(info.taskId),text=f.texts.get(info.terminalId)||'';
 assert.equal(exit.code,1);assert.match(text,/final failure/);assert.equal((text.match(/Go test diagnostics incomplete/gi)||[]).length,1);assert.equal(f.taskRefs.size,1);assert.equal(f.markers.length,0);
});
test('a noisy passing test does not hide a later independent failure', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.root,'sample_test.go'),`package sample\nimport ("testing";"strings")\nfunc TestFlood(t *testing.T){t.Log(strings.Repeat("x",270000))}\nfunc TestBad(t *testing.T){t.Error("independent failure")}\n`);
 const info=await f.server.run(f.config(),'flood-then-failure'),exit=await f.wait(info.taskId),text=f.texts.get(info.terminalId)||'';
 assert.equal(exit.code,1);assert.match(text,/Go test diagnostics incomplete/);assert.match(text,/independent failure/);
 assert.ok(f.markers.some(event=>event.taskId===info.taskId&&event.problems.some(item=>/TestBad: independent failure/.test(item.marker?.message||''))));assert.equal(f.taskRefs.size,1);
});
test('a real Go test panic reports its project stack frame through the original task', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t),file=path.join(f.root,'sample_test.go');await fs.writeFile(file,'package sample\nimport "testing"\nfunc TestPanic(t *testing.T){panic("broken invariant")}\n');
 const {TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),{ProblemManager}=load('@theia/markers/lib/browser/problem/problem-manager'),URI=load('@theia/core/lib/common/uri').default;
 const watcher=new TaskWatcher(),changed=new Emitter(),root=URI.fromFilePath(f.root),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:root}],onWorkspaceChanged:changed.event},problems=new ProblemManager();
 const dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,problems,URI,{onDidChangeTextDocument:new Emitter().event},{onDidFilesChange:new Emitter().event});t.after(dispose);f.server.clients.push(watcher.getTaskClient());
 const info=await f.server.run(f.config(),root.toString()),exit=await f.wait(info.taskId),text=f.texts.get(info.terminalId)||'';assert.equal(exit.code,1);assert.match(text,/panic: broken invariant/);
 const markers=f.markers.flatMap(event=>event.problems).filter(item=>item.marker);assert.equal(markers.length,1);assert.equal(markers[0].resource.path.fsPath(),file);assert.equal(markers[0].marker.range.start.line,2);assert.match(markers[0].marker.message,/TestPanic.*panic: broken invariant/);
 const displayed=problems.findMarkers();assert.equal(displayed.length,1);assert.equal(displayed[0].uri,URI.fromFilePath(file).toString());assert.match(displayed[0].data.message,/TestPanic.*panic: broken invariant/);
});
test('a real background goroutine panic reports its project frame as a process failure', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t),file=path.join(f.root,'sample_test.go');await fs.writeFile(file,'package sample\nimport ("testing"; "time")\nfunc TestChild(t *testing.T){go func(){panic("child crash")}();time.Sleep(time.Second)}\n');
 const {TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),{ProblemManager}=load('@theia/markers/lib/browser/problem/problem-manager'),URI=load('@theia/core/lib/common/uri').default;
 const watcher=new TaskWatcher(),changed=new Emitter(),root=URI.fromFilePath(f.root),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:root}],onWorkspaceChanged:changed.event},problems=new ProblemManager();
 const dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,problems,URI,{onDidChangeTextDocument:new Emitter().event},{onDidFilesChange:new Emitter().event});t.after(dispose);f.server.clients.push(watcher.getTaskClient());
 const info=await f.server.run(f.config(),root.toString()),exit=await f.wait(info.taskId),text=f.texts.get(info.terminalId)||'';assert.equal(exit.code,1);assert.match(text,/panic: child crash/);
 const displayed=problems.findMarkers();assert.equal(displayed.length,1);assert.equal(displayed[0].uri,URI.fromFilePath(file).toString());assert.match(displayed[0].data.message,/Go test process: panic: child crash/);assert.equal(displayed[0].data.range.start.line,2);
});
test('a real package initialization panic reaches the original task and Problems view', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t),file=path.join(f.root,'value.go');
 await fs.writeFile(file,'package sample\nfunc init(){panic("initialization failed")}\n');
 await fs.writeFile(path.join(f.root,'sample_test.go'),'package sample\nimport "testing"\nfunc TestValue(t *testing.T){}\n');
 const {TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),{ProblemManager}=load('@theia/markers/lib/browser/problem/problem-manager'),URI=load('@theia/core/lib/common/uri').default;
 const watcher=new TaskWatcher(),changed=new Emitter(),root=URI.fromFilePath(f.root),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:root}],onWorkspaceChanged:changed.event},problems=new ProblemManager();
 const dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,problems,URI,{onDidChangeTextDocument:new Emitter().event},{onDidFilesChange:new Emitter().event});t.after(dispose);f.server.clients.push(watcher.getTaskClient());
 const info=await f.server.run(f.config(),root.toString()),exit=await f.wait(info.taskId),text=f.texts.get(info.terminalId)||'';
 assert.equal(exit.code,1);assert.match(text,/panic: initialization failed/);assert.doesNotMatch(text,/"Action"\s*:/);
 const displayed=problems.findMarkers();assert.equal(displayed.length,1);assert.equal(displayed[0].uri,URI.fromFilePath(file).toString());
 assert.equal(displayed[0].data.range.start.line,1);assert.match(displayed[0].data.message,/Go test process: panic: initialization failed/);assert.match(displayed[0].data.message,/inferred from output; verify location/);
});
test('a real task labels panic-shaped printed output as unverified', {timeout:30000,skip:!realGo},async t=>{
 const f=await setup(t),file=path.join(f.root,'value.go'),printed=`panic: printed text\n\ngoroutine 1 [running]:\nsample.init.0()\n\t${file}:3 +0x20\n`;
 await fs.writeFile(file,`package sample\nimport ("fmt"; "os")\nfunc init(){fmt.Print(${JSON.stringify(printed)});os.Exit(1)}\n`);
 await fs.writeFile(path.join(f.root,'sample_test.go'),'package sample\nimport "testing"\nfunc TestValue(t *testing.T){}\n');
 const {TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),{ProblemManager}=load('@theia/markers/lib/browser/problem/problem-manager'),URI=load('@theia/core/lib/common/uri').default;
 const watcher=new TaskWatcher(),changed=new Emitter(),root=URI.fromFilePath(f.root),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:root}],onWorkspaceChanged:changed.event},problems=new ProblemManager();
 const dispose=require('../../ynx-workbench/lib/go-test-marker-fence.cjs').install(watcher,workspace,problems,URI,{onDidChangeTextDocument:new Emitter().event},{onDidFilesChange:new Emitter().event});t.after(dispose);f.server.clients.push(watcher.getTaskClient());
 const info=await f.server.run(f.config(),root.toString()),exit=await f.wait(info.taskId);assert.equal(exit.code,1);
 const displayed=problems.findMarkers();assert.equal(displayed.length,1);assert.equal(displayed[0].uri,URI.fromFilePath(file).toString());
 assert.match(displayed[0].data.message,/panic: printed text.*inferred from output; verify location/);
});
