import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const ts = require('../../../services/language-service/node_modules/typescript/lib/typescript.js');
const { compile } = require('./ts-compile.cjs');
async function project(fn) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'ynx-ts-test-'));
  const file = path.join(root, 'hello.ts'), output = await fs.mkdtemp(path.join(root, '.ynx-ts-run-'));
  try { await fn({ root, file, output }); } finally { await fs.rm(root, { recursive: true, force: true }); }
}
test('real retained compiler emits typed code, executes output and maps to original source', () => project(async ({ root, file, output }) => {
  await fs.writeFile(file, 'enum Answer { Value = 42 }; console.log(Answer.Value);\n');
  const emitted = compile(ts, root, file, output);
  assert.equal(execFileSync(process.execPath, [emitted], { encoding: 'utf8' }).trim(), '42');
  const map = JSON.parse(await fs.readFile(emitted + '.map', 'utf8'));
  assert.equal(path.resolve(output, map.sources[0]), file);
  assert.match(map.sourcesContent[0], /enum Answer/);
}));
test('actual tsconfig settings and imports are compiled without changing configured output', () => project(async ({ root, file, output }) => {
  await fs.writeFile(file, 'import { answer } from "./answer"; console.log(answer);');
  await fs.writeFile(path.join(root, 'answer.ts'), 'export const answer: number = 42;');
  const config = '{"compilerOptions":{"strict":true,"module":"CommonJS","outDir":"user-output"}}';
  await fs.writeFile(path.join(root, 'tsconfig.json'), config);
  const emitted = compile(ts, root, file, output);
  assert.equal(execFileSync(process.execPath, [emitted], { encoding: 'utf8' }).trim(), '42');
  assert.equal(await fs.readFile(path.join(root, 'tsconfig.json'), 'utf8'), config);
  await assert.rejects(fs.access(path.join(root, 'user-output')));
}));
test('type errors, noEmit and excluded entry never become runnable output', () => project(async ({ root, file, output }) => {
  await fs.writeFile(file, 'const answer: number = "bad";');
  assert.throws(() => compile(ts, root, file, output), /not assignable/);
  await fs.writeFile(path.join(root, 'tsconfig.json'), '{"compilerOptions":{"noEmit":true}}');
  assert.throws(() => compile(ts, root, file, output), /does not emit/);
  await fs.writeFile(path.join(root, 'tsconfig.json'), '{"files":["other.ts"]}');
  await fs.writeFile(path.join(root, 'other.ts'), 'console.log(1)');
  assert.throws(() => compile(ts, root, file, output), /excluded/);
}));
test('project imports cannot read a symlinked source outside the workspace', () => project(async ({ root, file, output }) => {
  const outside = await fs.mkdtemp(path.join(tmpdir(), 'ynx-ts-outside-'));
  try {
    await fs.writeFile(path.join(outside, 'secret.ts'), 'export const secret = 42;');
    await fs.symlink(path.join(outside, 'secret.ts'), path.join(root, 'secret.ts'));
    await fs.writeFile(file, 'import {secret} from "./secret"; console.log(secret);');
    assert.throws(() => compile(ts, root, file, output), /Cannot find module/);
  } finally { await fs.rm(outside, { recursive: true, force: true }); }
}));
test('effective compiler default and nested NodeNext scopes stay runnable', () => project(async ({ root, file, output }) => {
  await fs.writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  await fs.writeFile(path.join(root, 'tsconfig.json'), '{"compilerOptions":{"target":"ES2022"}}');
  await fs.writeFile(file, 'export const answer: number = 42; console.log(answer);');
  assert.equal(execFileSync(process.execPath, [compile(ts, root, file, output)], { encoding: 'utf8' }).trim(), '42');
  const second = await fs.mkdtemp(path.join(root, '.ynx-ts-run-'));
  await fs.mkdir(path.join(root, 'nested'));
  await fs.writeFile(path.join(root, 'nested/package.json'), '{"type":"commonjs"}');
  await fs.writeFile(path.join(root, 'nested/answer.ts'), 'export const answer: number = 42;');
  await fs.writeFile(file, 'import {answer} from "./nested/answer.js"; console.log(answer);');
  await fs.writeFile(path.join(root, 'tsconfig.json'), '{"compilerOptions":{"module":"NodeNext","target":"ES2022"}}');
  assert.equal(execFileSync(process.execPath, [compile(ts, root, file, second)], { encoding: 'utf8' }).trim(), '42');
}));
test('JSON package metadata import preserves its data and executes normally', () => project(async ({ root, file, output }) => {
  const metadata = { name: 'public-fixture', version: '1.2.3', custom: { answer: 42 } };
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(metadata));
  await fs.writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { module: 'CommonJS', resolveJsonModule: true, esModuleInterop: true } }));
  await fs.writeFile(file, 'import metadata from "./package.json"; console.log(JSON.stringify(metadata));');
  const emitted = compile(ts, root, file, output);
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [emitted], { encoding: 'utf8' })), metadata);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(output, 'package.json'), 'utf8')), metadata);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')), metadata);
}));
test('NodeNext declaration dependencies use their existing runtime package', () => project(async ({ root, file, output }) => {
  await fs.writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  await fs.writeFile(path.join(root, 'tsconfig.json'), '{"compilerOptions":{"module":"NodeNext","target":"ES2022"}}');
  const dependency = path.join(root, 'node_modules/public-answer');
  await fs.mkdir(dependency, { recursive: true });
  await fs.writeFile(path.join(dependency, 'package.json'), JSON.stringify({ name: 'public-answer', type: 'module', exports: { '.': { types: './index.d.ts', default: './index.js' } } }));
  await fs.writeFile(path.join(dependency, 'index.d.ts'), 'export declare const answer: number;');
  await fs.writeFile(path.join(dependency, 'index.js'), 'export const answer = 42;');
  await fs.writeFile(file, 'import {answer} from "public-answer"; console.log(answer);');
  const emitted = compile(ts, root, file, output);
  assert.equal(execFileSync(process.execPath, [emitted], { encoding: 'utf8' }).trim(), '42');
  await assert.rejects(fs.access(path.join(output, 'node_modules')));
}));
test('nested data-only package JSON does not control the importing CommonJS output', () => project(async ({ root, file, output }) => {
  const metadata = { type: 'module', version: '1.2.3', custom: { answer: 42 } };
  await fs.mkdir(path.join(root, 'fixtures'));
  await fs.writeFile(path.join(root, 'fixtures/package.json'), JSON.stringify(metadata));
  await fs.writeFile(path.join(root, 'tsconfig.json'), '{"compilerOptions":{"module":"CommonJS","resolveJsonModule":true,"esModuleInterop":true}}');
  await fs.writeFile(file, 'import metadata from "./fixtures/package.json"; console.log(JSON.stringify(metadata));');
  const emitted = compile(ts, root, file, output);
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [emitted], { encoding: 'utf8' })), metadata);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(output, 'fixtures/package.json'), 'utf8')), metadata);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'fixtures/package.json'), 'utf8')), metadata);
}));
test('conflicting imported metadata is diagnosed before writing output without changing user JSON', () => project(async ({ root, file, output }) => {
  const metadata = '{"type":"module","version":"1.2.3"}';
  await fs.writeFile(path.join(root, 'package.json'), metadata);
  await fs.writeFile(path.join(root, 'tsconfig.json'), '{"compilerOptions":{"module":"CommonJS","resolveJsonModule":true,"esModuleInterop":true}}');
  await fs.writeFile(file, 'import metadata from "./package.json"; console.log(metadata.version);');
  assert.throws(() => compile(ts, root, file, output), /Imported package.json type conflicts/);
  assert.deepEqual(await fs.readdir(output), []);
  assert.equal(await fs.readFile(path.join(root, 'package.json'), 'utf8'), metadata);
}));
test('buffered emit still refuses to overwrite an existing run artifact', () => project(async ({ root, file, output }) => {
  await fs.writeFile(file, 'console.log(42);');
  const existing = path.join(output, 'hello.js');
  await fs.writeFile(existing, 'retained artifact');
  assert.throws(() => compile(ts, root, file, output), /EEXIST/);
  assert.equal(await fs.readFile(existing, 'utf8'), 'retained artifact');
  await assert.rejects(fs.access(existing+'.map'));
}));
test('compiler refuses a symlinked output subdirectory and leaves its target untouched', () => project(async ({ root, file, output }) => {
 const outside=await fs.mkdtemp(path.join(tmpdir(),'ynx-ts-output-outside-'));
 try {
  await fs.mkdir(path.join(root,'nested'));await fs.writeFile(path.join(root,'nested','answer.ts'),'export const answer = 42;');
  await fs.writeFile(file,'import {answer} from "./nested/answer"; console.log(answer);');await fs.symlink(outside,path.join(output,'nested'));
  assert.throws(()=>compile(ts,root,file,output),/output.*(link|directory|changed)/i);assert.deepEqual(await fs.readdir(outside),[]);
 } finally {await fs.rm(outside,{recursive:true,force:true});}
}));
test('compiler refuses a replaced output directory before writing buffered artifacts', () => project(async ({ root, file, output }) => {
 await fs.writeFile(file,'console.log(42);');const sync=require('node:fs'),original=output+'-original';
 const compiler={...ts,createProgram(...args){const program=ts.createProgram(...args),emit=program.emit.bind(program);program.emit=(...values)=>{const result=emit(...values);sync.renameSync(output,original);sync.mkdirSync(output);return result;};return program;}};
 assert.throws(()=>compile(compiler,root,file,output),/output directory changed/i);assert.deepEqual(await fs.readdir(original),[]);assert.deepEqual(await fs.readdir(output),[]);
}));
async function lifecycle(fn) {
  await project(async ({ root, file }) => {
    await fs.writeFile(file, 'console.log(42)');
    const uri = p => ({ scheme: 'file', fsPath: p });
    const document = { uri: uri(file), languageId: 'typescript', version: 1, isDirty: false, save: async () => true, getText() { return require('node:fs').readFileSync(this.uri.fsPath, 'utf8'); } };
    const folder = { uri: uri(root) }, handlers = {}, calls = [], subscriptions = [], faults = {}, debugSessions = [];
    const event = key => handler => { handlers[key] = handler; return { dispose() { delete handlers[key]; } }; };
    const emit = (key, value) => handlers[key]?.(value);
    // TEST_ONLY: actual Theia stopPlugin disposes subscriptions FIFO without awaiting them.
    const dispose = () => { for (const subscription of subscriptions) subscription.dispose(); };
    const api = { window: { activeTextEditor: { document } }, workspace: { isTrusted: true, getWorkspaceFolder: () => folder, saveAll: async () => true },
      extensions: { getExtension: () => ({ activate: async () => {} }) },
      ProcessExecution: class { constructor(command, args) { Object.assign(this, { command, args }); } },
      Task: class { constructor(definition, scope, name, source, execution) { Object.assign(this, { definition, scope, name, source, execution }); } },
      TaskRevealKind: { Always: 1 }, TaskPanelKind: { Shared: 1 },
      tasks: { onDidEndTaskProcess: event('process'), onDidEndTask: event('end'), executeTask: async task => {
        const execution = { task, terminate() { calls.push('terminate'); handlers.process({ execution, exitCode: 1 }); } };
        calls.push(execution); return execution;
      } },
      debug: { onDidStartDebugSession: event('start'), onDidTerminateDebugSession: event('debugEnd'),
        startDebugging: async (_, config) => { calls.push(config); const session={configuration:config};debugSessions.push(session);handlers.start(session);return true; }, stopDebugging: async session => handlers.debugEnd(session) },
    };
    const module = { exports: {} }, filename = require.resolve('./ts-current-file.cjs');
    vm.runInNewContext(await fs.readFile(filename, 'utf8'), { module, process, __dirname: path.dirname(filename), require: id => id === 'node:fs/promises'
      ? { ...fs, rm: (...args) => faults.rm ? faults.rm(...args) : fs.rm(...args), realpath: async name => { const result=await fs.realpath(name);await faults.afterRealpath?.(name);return result; }, access: async name => { if(name.includes('/runtime/typescript/'))return;await fs.access(name);await faults.afterAccess?.(name); } }
      : id === './guards.cjs' ? { ...require(id), assertWorkspacePath: async (...args) => {
        const result = await require(id).assertWorkspacePath(...args);
        faults.afterAdmission?.(...args);
        return result;
      } } : require(id) });
    const runner = module.exports.createTsCurrentFile(api, { subscriptions }, { YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: root });
    const waitTask = async () => { for (let i = 0; i < 100 && !calls.length; i++) await new Promise(resolve => setTimeout(resolve, 10)); assert.ok(calls.length); return calls[0]; };
    try { await fn({ runner, api, handlers, calls, document, waitTask, emit, dispose, faults, debugSessions, createRunner: module.exports.createTsCurrentFile }); }
    finally { dispose(); }
  });
}
test('compile exit zero launches one matching mapped debugger and normal end cleans its artifacts', () => lifecycle(async f => {
  const running = f.runner.start(false), task = await f.waitTask();
  assert.equal(await f.runner.start(), false);
  const [root, file, output] = task.task.execution.args.slice(1);
  compile(ts, root, file, output);
  f.handlers.process({ execution: task, exitCode: 0 }); assert.equal(await running, true);
  const config = f.calls[1]; assert.equal(config.type, 'pwa-node'); assert.equal(config.console, 'integratedTerminal'); assert.equal(config.sourceMaps, true);
  f.handlers.debugEnd(f.debugSessions[0]);
  for (let i = 0; i < 100; i++) { try { await fs.access(output); } catch { return; } await new Promise(resolve => setImmediate(resolve)); }
  assert.fail('run artifacts remained after debugger end');
}));
test('a replaced compile output is not launched after a successful task', () => lifecycle(async f => {
 const running=f.runner.start(),task=await f.waitTask(),[root,file,output]=task.task.execution.args.slice(1),original=output+'-original';compile(ts,root,file,output);
 await fs.rename(output,original);await fs.mkdir(output);await fs.writeFile(path.join(output,'hello.js'),'replacement');
 f.emit('process',{execution:task,exitCode:0});await assert.rejects(running,/output.*changed/i);assert.equal(f.calls.length,1);
 assert.equal(await fs.readFile(path.join(output,'hello.js'),'utf8'),'replacement');await fs.access(original);
}));
test('output replacement during program access cannot launch the replacement', () => lifecycle(async f => {
 const running=f.runner.start(),task=await f.waitTask(),[root,file,output]=task.task.execution.args.slice(1),original=output+'-original';compile(ts,root,file,output);let swapped=false;
 f.faults.afterAccess=async name=>{if(name!==path.join(output,'hello.js')||swapped)return;swapped=true;await fs.rename(output,original);await fs.mkdir(output);await fs.writeFile(path.join(output,'hello.js'),'replacement');};
 f.emit('process',{execution:task,exitCode:0});await assert.rejects(running,/output.*changed/i);assert.equal(swapped,true);assert.equal(f.calls.length,1);
 assert.equal(await fs.readFile(path.join(output,'hello.js'),'utf8'),'replacement');await fs.access(original);
}));
test('a linked program substituted after compilation is not launched', () => lifecycle(async f => {
 const running=f.runner.start(),task=await f.waitTask(),[root,file,output]=task.task.execution.args.slice(1),program=compile(ts,root,file,output),target=path.join(root,'other.js');
 await fs.writeFile(target,'other project file');await fs.unlink(program);await fs.symlink(target,program);
 f.emit('process',{execution:task,exitCode:0});await assert.rejects(running,/output.*changed/i);assert.equal(f.calls.length,1);assert.equal(await fs.readFile(target,'utf8'),'other project file');
}));
test('a different debug session with the same request cannot retire a live original output', () => lifecycle(async f => {
 const running=f.runner.start(),task=await f.waitTask();const [root,file,output]=task.task.execution.args.slice(1);compile(ts,root,file,output);
 f.emit('process',{execution:task,exitCode:0});assert.equal(await running,true);
 let removals=0;f.faults.rm=(...args)=>{removals++;return fs.rm(...args);};
 const owned=f.debugSessions[0],other={configuration:owned.configuration};f.emit('debugEnd',other);assert.equal(removals,0);await fs.access(output);
 f.emit('debugEnd',owned);await waitUntil(()=>outputGone(output));
}));
test('shared TypeScript output survives until every observed same-request session ends', () => lifecycle(async f => {
 const running=f.runner.start(),task=await f.waitTask();const [root,file,output]=task.task.execution.args.slice(1);compile(ts,root,file,output);
 f.emit('process',{execution:task,exitCode:0});assert.equal(await running,true);
 let removals=0;f.faults.rm=(...args)=>{removals++;return fs.rm(...args);};
 const first=f.debugSessions[0],second={configuration:first.configuration};f.emit('start',second);f.emit('debugEnd',first);assert.equal(removals,0);await fs.access(output);
 f.emit('debugEnd',second);await waitUntil(()=>outputGone(output));assert.equal(removals,1);
}));
test('disposing a TypeScript run requests each observed session stop only once', () => lifecycle(async f => {
 const stops=[];f.api.debug.stopDebugging=async session=>{stops.push(session);};
 const running=f.runner.start(),task=await f.waitTask();const [root,file,output]=task.task.execution.args.slice(1);compile(ts,root,file,output);
 f.emit('process',{execution:task,exitCode:0});assert.equal(await running,true);
 const first=f.debugSessions[0],second={configuration:first.configuration};f.emit('start',second);f.dispose();f.dispose();await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(stops,[first,second]);f.emit('debugEnd',first);await fs.access(output);f.emit('debugEnd',second);await waitUntil(()=>outputGone(output));
}));
test('lost compile start reply preserves its output and original identity until task end', () => lifecycle(async f => {
 const lost=Error('original task start reply lost');let dispatches=0,original;
 f.api.tasks.executeTask=async task=>{dispatches++;original={task};throw lost;};
 await assert.rejects(f.runner.start(),error=>error===lost);const output=original.task.execution.args[3];await fs.access(output);
 await assert.rejects(f.runner.start(),/original TypeScript compile.*unresolved/i);assert.equal(dispatches,1);
 f.emit('end',{execution:original});for(let i=0;i<100;i++){try{await fs.access(output);}catch{break;}await new Promise(resolve=>setImmediate(resolve));}
 await assert.rejects(fs.access(output));f.document.save=async()=>false;assert.equal(await f.runner.start(),false);assert.equal(dispatches,1);
}));
test('a compile end observed before a lost start reply permits cleanup', () => lifecycle(async f => {
 const lost=Error('reply lost after task end');let output;
 f.api.tasks.executeTask=async task=>{output=task.execution.args[3];f.emit('end',{execution:{task}});throw lost;};
 await assert.rejects(f.runner.start(),error=>error===lost);await assert.rejects(fs.access(output));
 f.document.save=async()=>false;assert.equal(await f.runner.start(),false);
}));
test('extension disposal keeps the original uncertain compile end listener until cleanup', () => lifecycle(async f => {
 const lost=Error('original compile reply lost');let original;
 f.api.tasks.executeTask=async task=>{original={task};throw lost;};await assert.rejects(f.runner.start(),error=>error===lost);
 const output=original.task.execution.args[3];f.dispose();assert.equal(typeof f.handlers.end,'function');await fs.access(output);
 f.emit('end',{execution:original});await waitUntil(()=>Object.keys(f.handlers).length===0);await assert.rejects(fs.access(output));
}));
test('unrelated task events during the save phase do not match an absent request token', () => lifecycle(async f => {
 let reply;f.document.save=()=>new Promise(resolve=>reply=resolve);const running=f.runner.start();
 await waitUntil(()=>reply);const event={execution:{task:{definition:{type:'other'}}},exitCode:0};
 assert.doesNotThrow(()=>f.emit('process',event));assert.doesNotThrow(()=>f.emit('end',event));reply(false);assert.equal(await running,false);
}));
test('cancel and late compile callback cannot launch a debugger or leave the run pending', () => lifecycle(async f => {
  const running = f.runner.start(), task = await f.waitTask(); f.runner.cancel();
  await assert.rejects(running, /cancelled/); assert.equal(f.calls[1], 'terminate');
  f.handlers.process({ execution: task, exitCode: 0 }); assert.equal(f.calls.length, 2);
}));
test('failed compilation cannot remove a replacement output directory', () => lifecycle(async f => {
 const running=f.runner.start(),task=await f.waitTask(),output=task.task.execution.args[3],original=output+'-original';
 await fs.rename(output,original);await fs.mkdir(output);await fs.writeFile(path.join(output,'user-data'),'retain');
 f.handlers.process({execution:task,exitCode:1});await assert.rejects(running,error=>/compilation failed/.test(error.message)&&/output.*changed/i.test(error.cleanupError?.message));
 assert.equal(await fs.readFile(path.join(output,'user-data'),'utf8'),'retain');await fs.access(original);
}));
test('output replacement after cleanup identity check never deletes the replacement', () => lifecycle(async f => {
 const running=f.runner.start(),task=await f.waitTask(),output=task.task.execution.args[3],original=output+'-original';let raced=0;
 f.faults.afterRealpath=async target=>{if(target!==output||raced)return;raced++;execFileSync(process.execPath,['-e',"const f=require('fs'),p=require('path');f.renameSync(process.argv[1],process.argv[2]);f.mkdirSync(process.argv[1]);f.writeFileSync(p.join(process.argv[1],'user-data'),'retain')",target,original]);};
 f.handlers.process({execution:task,exitCode:1});await assert.rejects(running,/compilation failed/);
 assert.equal(raced,1);assert.equal(await fs.readFile(path.join(output,'user-data'),'utf8'),'retain');await fs.access(original);
}));
test('successful debug retirement never deletes an output replacement after identity check', () => lifecycle(async f => {
 const running=f.runner.start(),task=await f.waitTask(),[root,file,output]=task.task.execution.args.slice(1),original=output+'-original';compile(ts,root,file,output);
 f.handlers.process({execution:task,exitCode:0});assert.equal(await running,true);let raced=false,finish;const removed=new Promise(resolve=>finish=resolve);
 f.faults.afterRealpath=async target=>{if(target!==output||raced)return;raced=true;execFileSync(process.execPath,['-e',"const f=require('fs'),p=require('path');f.renameSync(process.argv[1],process.argv[2]);f.mkdirSync(process.argv[1]);f.writeFileSync(p.join(process.argv[1],'user-data'),'retain')",target,original]);};
 f.faults.rm=async(...args)=>{try{return await fs.rm(...args);}finally{finish();}};f.handlers.debugEnd(f.debugSessions[0]);
 await Promise.race([removed,new Promise(resolve=>setTimeout(resolve,300))]);assert.equal(raced,true);assert.equal(await fs.readFile(path.join(output,'user-data'),'utf8'),'retain');await fs.access(original);
}));
test('the original compile task carries observed output and source identities', () => lifecycle(async f => {
 const running=f.runner.start(),task=await f.waitTask(),args=task.task.execution.args,output=args[3],identity=await fs.lstat(output,{bigint:true}),source=await fs.lstat(args[2],{bigint:true});
 assert.equal(args[4],identity.dev.toString());assert.equal(args[5],identity.ino.toString());
 assert.equal(args[6],source.dev.toString());assert.equal(args[7],source.ino.toString());
 assert.equal(args[8],source.size.toString());assert.equal(args[9],source.mtimeNs.toString());assert.equal(args[10],source.ctimeNs.toString());
 f.handlers.process({execution:task,exitCode:1});await assert.rejects(running,/compilation failed/);
}));
test('file switch during compilation prevents execution even after successful compiler exit', () => lifecycle(async f => {
  const running = f.runner.start(), task = await f.waitTask();
  f.api.window.activeTextEditor = undefined; f.handlers.process({ execution: task, exitCode: 0 });
  await assert.rejects(running, /active project or file changed/); assert.equal(f.calls.length, 1);
}));
test('confirmed debugger refusal removes generated output and allows a retry', () => lifecycle(async f => {
  f.api.debug.startDebugging = async () => false;
  const running = f.runner.start(), task = await f.waitTask();
  const [root, file, output] = task.task.execution.args.slice(1); compile(ts, root, file, output);
  f.handlers.process({ execution: task, exitCode: 0 });
  await assert.rejects(running, /launch failed/); await assert.rejects(fs.access(output));
  f.document.save = async () => false; assert.equal(await f.runner.start(), false);
}));
test('debugger refusal after an observed start retains unresolved identity after session end', () => lifecycle(async f => {
 let session,stops=0;
 f.api.debug.startDebugging=async(_,configuration)=>{session={configuration};f.emit('start',session);return false;};
 f.api.debug.stopDebugging=async observed=>{assert.equal(observed,session);stops++;};
 const running=f.runner.start(),task=await f.waitTask(),[root,file,output]=task.task.execution.args.slice(1);compile(ts,root,file,output);
 f.handlers.process({execution:task,exitCode:0});await assert.rejects(running,/launch failed/);assert.equal(stops,0);await fs.access(output);
 await assert.rejects(f.runner.start(),/original TypeScript debug.*unresolved/i);assert.equal(f.calls.length,1);
 f.emit('debugEnd',session);await assert.rejects(f.runner.start(),/original TypeScript debug.*unresolved/i);
}));
test('debugger refusal does not stop a session using a matching token alone', () => lifecycle(async f => {
 let session,stops=0;
 f.api.debug.startDebugging=async(_,configuration)=>{session={configuration};f.emit('start',session);return false;};
 f.api.debug.stopDebugging=async()=>{stops++;};
 const running=f.runner.start(),task=await f.waitTask(),[root,file,output]=task.task.execution.args.slice(1);compile(ts,root,file,output);
 f.handlers.process({execution:task,exitCode:0});await assert.rejects(running,/launch failed/);assert.equal(stops,0);
 await assert.rejects(f.runner.start(),/original TypeScript debug.*unresolved/i);await fs.access(output);f.emit('debugEnd',session);
}));
test('lost debugger start reply retains original output until its late session ends', () => lifecycle(async f => {
 const lost=Error('debug start reply lost');let configuration;
 f.api.debug.startDebugging=async(_,config)=>{configuration=config;throw lost;};
 const running=f.runner.start(),task=await f.waitTask();const [root,file,output]=task.task.execution.args.slice(1);compile(ts,root,file,output);
 f.handlers.process({execution:task,exitCode:0});await assert.rejects(running,error=>error===lost);await fs.access(output);
 await assert.rejects(f.runner.start(),/original TypeScript debug.*unresolved/i);
 f.emit('end',{execution:task});await fs.access(output);await assert.rejects(f.runner.start(),/original TypeScript debug.*unresolved/i);
 const session={configuration};f.emit('start',session);await fs.access(output);f.emit('debugEnd',session);
 await waitUntil(async()=>{try{await fs.access(output);return false;}catch{return true;}});f.document.save=async()=>false;assert.equal(await f.runner.start(),false);
}));
test('lost debug start and failed owned stop retain both errors and original artifacts', () => lifecycle(async f => {
 const lost=Error('debug reply lost'),stopError=Error('original stop unknown');let owned,stops=0;
 f.api.debug.startDebugging=async(_,configuration)=>{owned={configuration};f.emit('start',owned);throw lost;};
 f.api.debug.stopDebugging=async session=>{assert.equal(session,owned);stops++;throw stopError;};
 const running=f.runner.start(),task=await f.waitTask();const [root,file,output]=task.task.execution.args.slice(1);compile(ts,root,file,output);
 f.handlers.process({execution:task,exitCode:0});await assert.rejects(running,error=>error.cause===lost&&error.errors?.[0]===lost&&error.errors?.[1]===stopError);
 await fs.access(output);await assert.rejects(f.runner.start(),/original TypeScript debug.*unresolved/i);assert.equal(stops,1);
 f.emit('debugEnd',owned);await waitUntil(()=>outputGone(output));
}));
test('cancellation during debugger startup stops only the owned late session', () => lifecycle(async f => {
  let ready;
  f.api.debug.startDebugging = async (_, config) => {
    const session = { configuration: config }; f.calls.push(config);
    f.handlers.start(session);
    return new Promise(resolve => { ready = resolve; });
  };
  const running = f.runner.start(), task = await f.waitTask();
  const [root, file, output] = task.task.execution.args.slice(1); compile(ts, root, file, output);
  f.handlers.process({ execution: task, exitCode: 0 });
  for (let i = 0; i < 100 && !ready; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(ready); f.runner.cancel(); ready(true);
  await assert.rejects(running, /cancelled/); await assert.rejects(fs.access(output));
  assert.equal(f.calls.length, 2, 'one build and one owned launch, no unrelated execution');
}));

async function waitUntil(check) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.fail('bounded TEST_ONLY lifecycle observation did not settle');
}
async function outputGone(output) { try { await fs.access(output); return false; } catch (error) { if (error.code === 'ENOENT') return true; throw error; } }
test('FIFO dispose during compilation waits for actual termination before removing artifacts', () => lifecycle(async f => {
  const running = f.runner.start(); const observed = running.then(() => 'resolved', e => e.message);
  const task = await f.waitTask(); const output = task.task.execution.args.at(-1);
  let terminations = 0; task.terminate = () => { terminations++; };
  f.dispose(); assert.equal(terminations, 1); await fs.access(output);
  f.emit('process', { execution: task, exitCode: 1 });
  let result; observed.then(value => { result = value; });
  await waitUntil(() => result !== undefined); assert.match(result, /cancelled/);
  await waitUntil(() => outputGone(output)); await waitUntil(() => Object.keys(f.handlers).length === 0);
  assert.equal(f.calls.length, 1, 'no debugger starts after disposal');
}));
test('FIFO dispose during launch stops exactly the owned late session and drains listeners', () => lifecycle(async f => {
  let config, complete; const stopped = [];
  f.api.debug.startDebugging = async (_, value) => { config = value; return new Promise(resolve => { complete = resolve; }); };
  f.api.debug.stopDebugging = async session => { stopped.push(session); f.emit('debugEnd', session); };
  const running = f.runner.start(); const observed = running.then(() => 'resolved', e => e.message);
  const task = await f.waitTask(); const [root, file, output] = task.task.execution.args.slice(1); compile(ts, root, file, output);
  f.emit('process', { execution: task, exitCode: 0 }); await waitUntil(() => complete);
  f.dispose(); const foreign = { configuration: { ynxTsRequest: 'foreign' } }; f.emit('start', foreign);
  const owned = { configuration: config }; f.emit('start', owned); complete(true);
  assert.match(await observed, /cancelled/); assert.deepEqual(stopped, [owned]);
  await waitUntil(() => outputGone(output)); await waitUntil(() => Object.keys(f.handlers).length === 0);
}));
test('FIFO dispose of active owned session retains termination listener until cleanup', () => lifecycle(async f => {
  let owned; const stopped = [];
  f.api.debug.startDebugging = async (_, config) => { owned = { configuration: config }; f.emit('start', owned); return true; };
  f.api.debug.stopDebugging = async session => { stopped.push(session); };
  const running = f.runner.start(), task = await f.waitTask(); const [root, file, output] = task.task.execution.args.slice(1); compile(ts, root, file, output);
  f.emit('process', { execution: task, exitCode: 0 }); assert.equal(await running, true);
  f.emit('start', { configuration: { ynxTsRequest: 'foreign' } }); f.dispose(); f.dispose();
  assert.deepEqual(stopped, [owned]); await fs.access(output); assert.ok(f.handlers.debugEnd);
  f.emit('debugEnd', owned); await waitUntil(() => outputGone(output)); await waitUntil(() => Object.keys(f.handlers).length === 0);
}));

test('cleanup rejection preserves the compilation cause and does not lock the next run', () => lifecycle(async f => {
  const cleanupError = Object.assign(Error('cleanup denied'), { code: 'EACCES' });
  f.faults.rm = async () => { throw cleanupError; };
  const running = f.runner.start(), task = await f.waitTask(); const output = task.task.execution.args.at(-1);
  f.emit('process', { execution: task, exitCode: 1 });
  await assert.rejects(running, error => /compilation failed/.test(error.message) && error.cleanupError === cleanupError);
  await fs.access(output);
  let saves = 0; f.document.save = async () => { saves++; return false; };
  assert.equal(await f.runner.start(), false); assert.equal(saves, 1, 'retry entered instead of returning from the stale pending gate');
}));

test('TypeScript saves only admitted project documents instead of the global save-all gate', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),config=path.join(root,'tsconfig.json');await fs.writeFile(config,'{}');
 const saved=[];f.document.save=async()=>{saved.push('source');return true;};
 const projectConfig={uri:{scheme:'file',fsPath:config},version:1,isDirty:true,save:async()=>{saved.push('config');return false;}};
 const foreign={uri:{scheme:'file',fsPath:path.join(root,'..','outside.ts')},isDirty:true,save:async()=>{saved.push('foreign');throw Error('foreign document must not be saved');}};
 f.api.workspace.textDocuments=[f.document,projectConfig,foreign];f.api.workspace.saveAll=async()=>{saved.push('GLOBAL');return false;};
 assert.equal(await f.runner.start(),false);assert.deepEqual(saved,['source','config']);assert.equal(f.calls.length,0);
}));
test('a successful source save with stale disk content never starts a TypeScript compile', () => lifecycle(async f => {
 f.document.getText=()=> 'console.log("unsaved editor");';f.document.save=async()=>true;
 let outcome;const running=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);
 await waitUntil(()=>outcome!==undefined || f.calls.length>0);
 if(f.calls.length)f.emit('process',{execution:f.calls[0],exitCode:1});await running;
 assert.match(outcome,/disk file does not match the editor content/i);assert.equal(f.calls.length,0);
}));
for(const name of ['dependency.ts','tsconfig.json'])test(`stale saved ${name} editor content never starts compilation`, () => lifecycle(async f => {
 const file=path.join(path.dirname(f.document.uri.fsPath),name);await fs.writeFile(file,name.endsWith('.json')?'{}':'export const value = 1;');
 const other={uri:{scheme:'file',fsPath:file},version:1,isDirty:false,save:async()=>true,getText:()=>name.endsWith('.json')?'{"compilerOptions":{"strict":true}}':'export const value = 2;'};
 f.api.workspace.textDocuments=[f.document,other];let outcome;const running=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);
 await waitUntil(()=>outcome!==undefined || f.calls.length>0);if(f.calls.length)f.emit('process',{execution:f.calls[0],exitCode:1});await running;
 assert.match(outcome,/disk file does not match the editor content/i);assert.equal(f.calls.length,0);
}));
for(const name of ['dependency.ts','tsconfig.json'])test(`external ${name} change while debugger activates blocks compilation`, () => lifecycle(async f => {
 const file=path.join(path.dirname(f.document.uri.fsPath),name),original=name.endsWith('.json')?'{}':'export const value = 1;';await fs.writeFile(file,original);
 const other={uri:{scheme:'file',fsPath:file},version:1,isDirty:false,save:async()=>true,getText:()=>original};f.api.workspace.textDocuments=[f.document,other];
 f.api.extensions.getExtension=()=>({activate:async()=>{await fs.writeFile(file,original+' ');}});
 let outcome;const running=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);await waitUntil(()=>outcome!==undefined || f.calls.length>0);
 if(f.calls.length)f.emit('process',{execution:f.calls[0],exitCode:1});await running;assert.match(outcome,/project input changed before compilation/i);assert.equal(f.calls.length,0);
}));
test('matching saved TypeScript dependency and project configuration compile with the real compiler', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),dep=path.join(root,'dependency.ts'),config=path.join(root,'tsconfig.json');
 await fs.writeFile(f.document.uri.fsPath,'import { value } from "./dependency"; console.log(value);');await fs.writeFile(dep,'export const value = 42;');await fs.writeFile(config,'{"compilerOptions":{"module":"commonjs"}}');
 const model=file=>({uri:{scheme:'file',fsPath:file},version:1,isDirty:false,save:async()=>true,getText:()=>require('node:fs').readFileSync(file,'utf8')});
 f.api.workspace.textDocuments=[f.document,model(dep),model(config)];const running=f.runner.start().then(()=> 'unexpected success',error=>error.message);const task=await f.waitTask(),[workspace,source,output]=task.task.execution.args.slice(1);
 const args=task.task.execution.args,expectedProjectInputs=require('./ts-compile.cjs').parseProjectInputs(args[11]);assert.equal(expectedProjectInputs.length,2);
 const emitted=compile(ts,workspace,source,output,{expectedProjectInputs});assert.equal(execFileSync(process.execPath,[emitted],{encoding:'utf8'}).trim(),'42');
 f.emit('process',{execution:task,exitCode:1});assert.match(await running,/compilation failed/i);
}));
test('project input identity parser preserves legacy records and rejects malformed manifests',()=>{
 const {parseProjectInputs}=require('./ts-compile.cjs');assert.deepEqual(parseProjectInputs(undefined),[]);
 for(const value of ['not json','{}','[1]','[["relative","/x","1","2","3","4","5","6"]]','x'.repeat(32769)])assert.throws(()=>parseProjectInputs(value),/identities are unavailable/i);
});
test('a changed project dependency after task dispatch is rejected by the original compiler', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),dep=path.join(root,'dependency.ts'),text='export const value = 42;';await fs.writeFile(dep,text);
 await fs.writeFile(f.document.uri.fsPath,'import { value } from "./dependency"; console.log(value);');
 const model={uri:{scheme:'file',fsPath:dep},version:1,isDirty:false,save:async()=>true,getText:()=>text};f.api.workspace.textDocuments=[f.document,model];
 const running=f.runner.start().then(()=> 'unexpected success',error=>error.message),task=await f.waitTask(),args=task.task.execution.args;
 try {
  await fs.writeFile(dep,'export const value = 99;');
  const parser=require('./ts-compile.cjs').parseProjectInputs,identity={dev:BigInt(args[6]),ino:BigInt(args[7]),size:BigInt(args[8]),mtimeNs:BigInt(args[9]),ctimeNs:BigInt(args[10])};
  const expectedProjectInputs=parser?parser(args[11]):[];
  assert.throws(()=>compile(ts,args[1],args[2],args[3],{expectedSourceIdentity:identity,expectedProjectInputs}),/project input changed/i);
 } finally {f.emit('process',{execution:task,exitCode:1});await running;}
}));
test('a project input changed during compilation is rejected before output delivery', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),dep=path.join(root,'dependency.ts'),text='export const value = 42;';await fs.writeFile(dep,text);
 await fs.writeFile(f.document.uri.fsPath,'import { value } from "./dependency"; console.log(value);');f.api.workspace.textDocuments=[f.document,{uri:{scheme:'file',fsPath:dep},version:1,isDirty:false,save:async()=>true,getText:()=>text}];
 const running=f.runner.start().then(()=> 'unexpected success',error=>error.message),task=await f.waitTask(),args=task.task.execution.args;
 try {
  const compiler={...ts,createProgram(...values){const program=ts.createProgram(...values);require('node:fs').writeFileSync(dep,'export const value = 99;');return program;}};
  assert.throws(()=>compile(compiler,args[1],args[2],args[3],{expectedProjectInputs:require('./ts-compile.cjs').parseProjectInputs(args[11])}),/project input changed/i);
  assert.deepEqual(await fs.readdir(args[3]),[]);
 } finally {f.emit('process',{execution:task,exitCode:1});await running;}
}));
test('a project input changed after compilation does not launch a stale debugger', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),dep=path.join(root,'dependency.ts'),text='export const value = 42;';await fs.writeFile(dep,text);
 await fs.writeFile(f.document.uri.fsPath,'import { value } from "./dependency"; console.log(value);');f.api.workspace.textDocuments=[f.document,{uri:{scheme:'file',fsPath:dep},version:1,isDirty:false,save:async()=>true,getText:()=>text}];
 const running=f.runner.start(),task=await f.waitTask(),args=task.task.execution.args;compile(ts,args[1],args[2],args[3],{expectedProjectInputs:require('./ts-compile.cjs').parseProjectInputs(args[11])});
 await fs.writeFile(dep,'export const value = 99;');f.emit('process',{execution:task,exitCode:0});
 await assert.rejects(running,/project input changed/i);assert.equal(f.calls.length,1);
}));
test('external source change while debugger activates never starts compilation', () => lifecycle(async f => {
 const original='console.log(42)';f.document.getText=()=>original;
 f.api.extensions.getExtension=()=>({activate:async()=>{await fs.writeFile(f.document.uri.fsPath,'console.log(43)');}});
 let outcome;const running=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);
 await waitUntil(()=>outcome!==undefined || f.calls.length>0);
 if(f.calls.length)f.emit('process',{execution:f.calls[0],exitCode:1});await running;
 assert.match(outcome,/source changed before compilation/i);assert.equal(f.calls.length,0);
}));
for(const encoding of ['utf16le','utf16be'])test(`saved ${encoding} TypeScript source reaches the real compiler`, () => lifecycle(async f => {
 const text='console.log(42)';let bytes=Buffer.from(text,'utf16le');if(encoding==='utf16be')bytes=Buffer.from(bytes).swap16();
 await fs.writeFile(f.document.uri.fsPath,Buffer.concat([Buffer.from(encoding==='utf16le'?[0xff,0xfe]:[0xfe,0xff]),bytes]));f.document.getText=()=>text;
 let outcome;const running=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);
 await waitUntil(()=>outcome!==undefined || f.calls.length>0);if(!f.calls.length){await running;assert.fail(outcome);}
 const task=f.calls[0],[root,file,output]=task.task.execution.args.slice(1);const emitted=compile(ts,root,file,output);
 assert.equal(execFileSync(process.execPath,[emitted],{encoding:'utf8'}).trim(),'42');
 f.emit('process',{execution:task,exitCode:1});await running;assert.match(outcome,/compilation failed/i);
}));
for(const bytes of [Buffer.from([0xff,0xfe,0x61]),Buffer.from([0xff,0xfe,0x62,0x00])])test('invalid or mismatched UTF-16 source never starts compilation', () => lifecycle(async f => {
 await fs.writeFile(f.document.uri.fsPath,bytes);f.document.getText=()=> 'a';
 await assert.rejects(f.runner.start(),/disk file does not match the editor content/i);assert.equal(f.calls.length,0);
}));
test('editing a saved JSONC project configuration during compilation prevents stale launch', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),configPath=path.join(root,'tsconfig.base.jsonc');await fs.writeFile(configPath,'{}');await fs.writeFile(path.join(root,'tsconfig.json'),'{"extends":"./tsconfig.base.jsonc"}');
 const config={uri:{scheme:'file',fsPath:configPath},version:1,isDirty:false,save:async()=>true,getText:()=>require('node:fs').readFileSync(configPath,'utf8')};f.api.workspace.textDocuments=[f.document,config];
 const running=f.runner.start(),task=await f.waitTask(),[workspace,source,output]=task.task.execution.args.slice(1);compile(ts,workspace,source,output);config.version++;config.isDirty=true;
 f.emit('process',{execution:task,exitCode:0});await assert.rejects(running,/changed after saving/i);assert.equal(f.calls.length,1);
}));
test('a newly opened dirty project dependency prevents launching a stale TypeScript build', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),dependency=path.join(root,'value.ts');await fs.writeFile(dependency,'export const value = 42;');await fs.writeFile(f.document.uri.fsPath,'import { value } from "./value"; console.log(value);');
 f.api.workspace.textDocuments=[f.document];const running=f.runner.start(),task=await f.waitTask(),[workspace,source,output]=task.task.execution.args.slice(1);compile(ts,workspace,source,output);
 f.api.workspace.textDocuments.push({uri:{scheme:'file',fsPath:dependency},version:2,isDirty:true});f.emit('process',{execution:task,exitCode:0});
 await assert.rejects(running,/changed after saving/i);assert.equal(f.calls.length,1);
}));
test('a dependency opened while project documents save stays tracked through compilation', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),dependency=path.join(root,'value.ts');await fs.writeFile(dependency,'export const value = 42;');await fs.writeFile(f.document.uri.fsPath,'import { value } from "./value"; console.log(value);');
 let release;f.document.save=()=>new Promise(resolve=>release=resolve);f.api.workspace.textDocuments=[f.document];
 const running=f.runner.start();await waitUntil(()=>release);const model={uri:{scheme:'file',fsPath:dependency},version:1,isDirty:false,getText:()=>require('node:fs').readFileSync(dependency,'utf8')};f.api.workspace.textDocuments.push(model);release(true);
 const task=await f.waitTask(),args=task.task.execution.args,[workspace,source,output]=args.slice(1),expectedProjectInputs=require('./ts-compile.cjs').parseProjectInputs(args[11]);assert.equal(expectedProjectInputs.length,1);assert.equal(expectedProjectInputs[0].path,dependency);
 compile(ts,workspace,source,output,{expectedProjectInputs});model.version++;await fs.writeFile(dependency,'export const value = 99;');
 f.emit('process',{execution:task,exitCode:0});await assert.rejects(running,/changed after saving/i);assert.equal(f.calls.length,1);
}));
test('a stale clean dependency opened while the original save is pending prevents compilation', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),dependency=path.join(root,'value.ts');await fs.writeFile(dependency,'export const value = 42;');
 let release;f.document.save=()=>new Promise(resolve=>release=resolve);f.api.workspace.textDocuments=[f.document];
 let outcome;const running=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);await waitUntil(()=>release);
 f.api.workspace.textDocuments.push({uri:{scheme:'file',fsPath:dependency},version:1,isDirty:false,getText:()=> 'export const value = 99;'});release(true);
 await waitUntil(()=>outcome!==undefined || f.calls.length>0);if(f.calls.length)f.emit('process',{execution:f.calls[0],exitCode:1});await running;
 assert.match(outcome,/disk file does not match the editor content/i);assert.equal(f.calls.length,0);
}));
for(const dirtyAtOpen of [false,true])test(`a newly opened dependency ${dirtyAtOpen?'already dirty':'edited'} then saved during compilation prevents stale launch`, () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),dependency=path.join(root,'value.ts');await fs.writeFile(dependency,'export const value = 42;');await fs.writeFile(f.document.uri.fsPath,'import { value } from "./value"; console.log(value);');
 let opened;f.api.workspace.onDidOpenTextDocument=listener=>{opened=listener;return{dispose(){opened=undefined;}};};f.api.workspace.textDocuments=[f.document];
 const running=f.runner.start(),task=await f.waitTask(),[workspace,source,output]=task.task.execution.args.slice(1);compile(ts,workspace,source,output);
 const model={uri:{scheme:'file',fsPath:dependency},version:1,isDirty:dirtyAtOpen};f.api.workspace.textDocuments.push(model);opened?.(model);
 if(!dirtyAtOpen)model.version++;model.isDirty=false;await fs.writeFile(dependency,'export const value = 99;');f.emit('process',{execution:task,exitCode:0});
 await assert.rejects(running,/changed after saving/i);assert.equal(f.calls.length,1);assert.equal(opened,undefined);
}));
test('new clean project inputs and dirty unrelated documents do not block a TypeScript run', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),dependency=path.join(root,'value.ts');await fs.writeFile(dependency,'export const value = 42;');await fs.writeFile(f.document.uri.fsPath,'import { value } from "./value"; console.log(value);');
 let opened;f.api.workspace.onDidOpenTextDocument=listener=>{opened=listener;return{dispose(){opened=undefined;}};};
 f.api.workspace.textDocuments=[f.document];const running=f.runner.start(),task=await f.waitTask(),[workspace,source,output]=task.task.execution.args.slice(1);compile(ts,workspace,source,output);
 f.api.workspace.textDocuments.push({uri:{scheme:'file',fsPath:dependency},version:1,isDirty:false},{uri:{scheme:'file',fsPath:path.join(root,'notes.md')},isDirty:true},{uri:{scheme:'file',fsPath:path.join(root,'..','other.ts')},isDirty:true});
 for(const model of f.api.workspace.textDocuments.slice(1))opened(model);
 f.emit('process',{execution:task,exitCode:0});assert.equal(await running,true);assert.equal(f.calls.length,2);assert.equal(opened,undefined);f.emit('debugEnd',f.debugSessions[0]);
}));
test('cancel retires a pending TypeScript save and allows retry after its original reply without late revival', () => lifecycle(async f => {
 let reply,result;const save=()=>new Promise(resolve=>reply=resolve);f.document.save=save;f.api.workspace.saveAll=save;
 const pending=f.runner.start().then(v=>{result=v;return v},e=>{result=e.message;return e.message});await waitUntil(()=>reply);f.runner.cancel();
 try{await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));assert.match(result||'',/cancelled/);
  f.document.save=async()=>false;f.api.workspace.saveAll=async()=>false;await assert.rejects(f.runner.start(),/save.*unconfirmed/i);reply(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(await f.runner.start(),false);assert.equal(f.calls.length,0);
 }finally{reply(false);await pending;}
}));

test('dispose retires a pending save and releases listeners without waiting for its late reply', () => lifecycle(async f => {
 let reply;f.document.save=()=>new Promise(resolve=>reply=resolve);const running=f.runner.start();const observed=running.then(()=> 'unexpected',error=>error.message);await waitUntil(()=>reply);f.dispose();
 assert.match(await observed,/cancelled/);await waitUntil(()=>Object.keys(f.handlers).length===0);reply(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(f.calls.length,0);
}));
test('cancel releases a stalled debugger activation without starting it twice', () => lifecycle(async f => {
 let release,activations=0,outcome;f.api.extensions.getExtension=()=>({activate(){activations++;return new Promise(resolve=>release=resolve);}});
 const original=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);await waitUntil(()=>release);f.runner.cancel();await new Promise(resolve=>setImmediate(resolve));
 if(outcome===undefined){release();await original;assert.fail('cancel did not release the stalled activation');}
 assert.match(outcome,/cancelled/i);await assert.rejects(f.runner.start(),/activation.*unconfirmed/i);assert.equal(activations,1);assert.equal(f.calls.length,0);
 release();await new Promise(resolve=>setImmediate(resolve));f.document.save=async()=>false;assert.equal(await f.runner.start(),false);assert.equal(activations,1);
}));
test('project switch retires a stalled debugger activation and preserves its original receipt', () => lifecycle(async f => {
 let release,change,outcome,activations=0,removed=0;const originalFolder=f.api.workspace.getWorkspaceFolder;
 f.api.workspace.onDidChangeWorkspaceFolders=handler=>{change=handler;return{dispose(){removed++;}};};f.api.extensions.getExtension=()=>({activate(){activations++;return new Promise(resolve=>release=resolve);}});
 const original=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);await waitUntil(()=>release);
 f.api.workspace.getWorkspaceFolder=()=>({uri:{scheme:'file',fsPath:'/other'}});change?.();await new Promise(resolve=>setImmediate(resolve));
 if(outcome===undefined){release();await original;assert.fail('project switch did not release the stalled activation');}
 assert.match(outcome,/project.*changed/i);assert.equal(removed,1);assert.equal(f.calls.length,0);await assert.rejects(f.runner.start(),/activation.*unconfirmed/i);assert.equal(activations,1);
 f.api.workspace.getWorkspaceFolder=originalFolder;release();await new Promise(resolve=>setImmediate(resolve));f.document.save=async()=>false;assert.equal(await f.runner.start(),false);
}));
test('active editor switch retires a stalled debugger activation without compilation', () => lifecycle(async f => {
 let release,change,outcome,removed=0;const originalEditor=f.api.window.activeTextEditor;
 f.api.window.onDidChangeActiveTextEditor=handler=>{change=handler;return{dispose(){removed++;}};};f.api.extensions.getExtension=()=>({activate:()=>new Promise(resolve=>release=resolve)});
 const original=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);await waitUntil(()=>release);f.api.window.activeTextEditor=undefined;change?.();await new Promise(resolve=>setImmediate(resolve));
 if(outcome===undefined){release();await original;assert.fail('editor switch did not release the stalled activation');}
 assert.match(outcome,/active project or file changed/i);assert.equal(removed,1);assert.equal(f.calls.length,0);await assert.rejects(f.runner.start(),/activation.*unconfirmed/i);
 f.api.window.activeTextEditor=originalEditor;release();await new Promise(resolve=>setImmediate(resolve));f.document.save=async()=>false;assert.equal(await f.runner.start(),false);
}));
test('an unrelated workspace notification does not cancel the original activation', () => lifecycle(async f => {
 let release,change,outcome,removed=0;f.api.workspace.onDidChangeWorkspaceFolders=handler=>{change=handler;return{dispose(){removed++;}};};f.api.extensions.getExtension=()=>({activate:()=>new Promise(resolve=>release=resolve)});
 const original=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);await waitUntil(()=>release);change();await new Promise(resolve=>setImmediate(resolve));assert.equal(outcome,undefined);
 release();const task=await f.waitTask();f.emit('process',{execution:task,exitCode:1});await original;assert.match(outcome,/compilation failed/i);assert.equal(removed,1);
}));
test('disposing a stalled debugger activation retains it until its original reply', () => lifecycle(async f => {
 let release,outcome,activations=0;f.api.extensions.getExtension=()=>({activate(){activations++;return new Promise(resolve=>release=resolve);}});
 const original=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);await waitUntil(()=>release);f.dispose();await original;assert.match(outcome,/cancelled/i);assert.equal(activations,1);assert.equal(f.calls.length,0);
 release();await new Promise(resolve=>setImmediate(resolve));assert.equal(f.calls.length,0);
}));
test('a replacement API wrapper cannot repeat an unconfirmed debugger activation', () => lifecycle(async f => {
 let release,activations=0;f.api.extensions.getExtension=()=>({activate(){activations++;return new Promise(resolve=>release=resolve);}});
 const original=f.runner.start().then(()=> 'unexpected',error=>error.message);await waitUntil(()=>release);f.runner.cancel();assert.match(await original,/cancelled/i);
 const api={...f.api,workspace:{...f.api.workspace},debug:{...f.api.debug}},subscriptions=[],replacement=f.createRunner(api,{subscriptions},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:path.dirname(f.document.uri.fsPath)});
 try{await assert.rejects(replacement.start(),/activation.*unconfirmed/i);assert.equal(activations,1);assert.equal(f.calls.length,0);release();await new Promise(resolve=>setImmediate(resolve));f.document.save=async()=>false;assert.equal(await replacement.start(),false);}
 finally{for(const item of subscriptions)item.dispose();}
}));
test('stalled debugger activation times out and remains unconfirmed until its original reply',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});await lifecycle(async f=>{
  let release,outcome,activations=0;f.api.extensions.getExtension=()=>({activate(){activations++;return new Promise(resolve=>release=resolve);}});
  const original=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);for(let i=0;i<1000&&!release;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(typeof release,'function');
  t.mock.timers.tick(60000);await new Promise(resolve=>setImmediate(resolve));if(outcome===undefined)f.runner.cancel();await original;assert.match(outcome,/activation.*unconfirmed/i);
  await assert.rejects(f.runner.start(),/activation.*unconfirmed/i);assert.equal(activations,1);assert.equal(f.calls.length,0);
  release();await new Promise(resolve=>setImmediate(resolve));f.document.save=async()=>false;assert.equal(await f.runner.start(),false);
 });
});
test('closed or still dirty saved document blocks compilation and retry can enter the same runner', () => lifecycle(async f => {
 for(const state of ['closed','dirty']){
  f.document.isClosed=false;f.document.isDirty=false;f.document.save=async()=>{f.document.isClosed=state==='closed';f.document.isDirty=state==='dirty';return true;};
  await assert.rejects(f.runner.start(),/changed after saving/);assert.equal(f.calls.length,0);
 }
 f.document.isClosed=false;f.document.isDirty=false;f.document.save=async()=>false;assert.equal(await f.runner.start(),false);
}));
for(const cause of [undefined,null,false,0,'']) test(`a falsy rejected TypeScript save (${String(cause)}) remains a failure and never starts compilation`, () => lifecycle(async f => {
  f.document.save=async()=>{throw cause;};const outcome=await f.runner.start().then(value=>({resolved:true,value}),error=>({resolved:false,error}));
  assert.equal(outcome.resolved,false);assert.equal(outcome.error,cause);assert.equal(f.calls.length,0);
  f.document.save=async()=>false;await assert.rejects(f.runner.start(),/save.*unconfirmed/i);assert.equal(f.calls.length,0);
}));
for(const kind of ['process','end'])test('a foreign TypeScript '+kind+' event cannot finish the owned compile', () => lifecycle(async f => {
 let finished=false;const running=f.runner.start(),result=running.then(()=>{finished=true;return 'unexpected';},error=>{finished=true;return error.message;}),owned=await f.waitTask(),foreign={task:owned.task,terminate(){}};
 f.emit(kind,kind==='process'?{execution:foreign,exitCode:1}:{execution:foreign});await Promise.race([result,new Promise(resolve=>setTimeout(resolve,100))]);assert.equal(finished,false);assert.equal(await f.runner.start(),false);
 f.emit('process',{execution:owned,exitCode:1});assert.match(await result,/compilation failed/);
}));
test('events before a compile receipt wait for exact execution identity', () => lifecycle(async f => {
 let release,owned,finished=false;const gate=new Promise(resolve=>release=resolve);f.api.tasks.executeTask=async task=>{owned={task,terminate(){}};await gate;return owned;};
 const running=f.runner.start(),result=running.then(()=>{finished=true;return 'unexpected';},error=>{finished=true;return error.message;});await waitUntil(()=>owned);
 f.emit('process',{execution:{task:owned.task},exitCode:0});release();await new Promise(resolve=>setTimeout(resolve,100));assert.equal(finished,false);
 f.emit('process',{execution:owned,exitCode:1});assert.match(await result,/compilation failed/);
}));
test('an original fast compile end before its receipt is replayed after identity is known', () => lifecycle(async f => {
 let release,owned;const gate=new Promise(resolve=>release=resolve);f.api.tasks.executeTask=async task=>{owned={task,terminate(){}};await gate;return owned;};
 const running=f.runner.start(),result=running.then(()=> 'unexpected',error=>error.message);await waitUntil(()=>owned);f.emit('process',{execution:owned,exitCode:1});release();assert.match(await result,/compilation failed/);
}));
test('a compile without its original receipt cannot be retired by a token-only end', () => lifecycle(async f => {
 const lost=Error('original receipt unknown');let task,dispatches=0;f.api.tasks.executeTask=async value=>{dispatches++;task=value;throw lost;};await assert.rejects(f.runner.start(),error=>error===lost);
 f.emit('end',{execution:{task}});await new Promise(resolve=>setTimeout(resolve,100));await assert.rejects(f.runner.start(),/compile.*unresolved/i);assert.equal(dispatches,1);await fs.access(task.execution.args[3]);
}));
test('invalid compile receipts cannot authorize token-only retirement or another dispatch', () => lifecycle(async f => {
 let task,dispatches=0;f.api.tasks.executeTask=async value=>{dispatches++;task=value;return undefined;};await assert.rejects(f.runner.start(),/receipt is unavailable/);
 f.emit('end',{execution:{task}});await new Promise(resolve=>setTimeout(resolve,100));await assert.rejects(f.runner.start(),/compile.*unresolved/i);assert.equal(dispatches,1);await fs.access(task.execution.args[3]);
}));
test('a compile receipt for another task is never used or terminated', () => lifecycle(async f => {
 let foreign,stops=0,dispatches=0;f.api.tasks.executeTask=async task=>{dispatches++;foreign={task:{...task,definition:{...task.definition,ynxTsRequest:'foreign'}},terminate(){stops++;}};return foreign;};
 const running=f.runner.start().then(()=>({success:true}),error=>({error}));const result=await Promise.race([running,new Promise(resolve=>setTimeout(()=>resolve({timedOut:true}),100))]);
 assert.equal(result.timedOut,undefined);assert.match(result.error?.message||'',/receipt.*does not match/i);f.runner.cancel();assert.equal(stops,0);await assert.rejects(f.runner.start(),/compile.*unresolved/i);assert.equal(dispatches,1);
}));
for(const field of ['type','source','scope'])test('a compile receipt with a different '+field+' stays unresolved', () => lifecycle(async f => {
 let stops=0;f.api.tasks.executeTask=async task=>{const returned={...task,definition:{...task.definition}};if(field==='type')returned.definition.type='foreign';if(field==='source')returned.source='foreign';if(field==='scope')returned.scope={uri:{scheme:'file',fsPath:'/foreign'}};return {task:returned,terminate(){stops++;}};};
 await assert.rejects(f.runner.start(),/receipt.*does not match/i);f.runner.cancel();assert.equal(stops,0);await assert.rejects(f.runner.start(),/compile.*unresolved/i);
}));
for(const field of ['command','args','cwd'])test('a compile receipt with different '+field+' is not owned or terminated', () => lifecycle(async f => {
 let stops=0;f.api.tasks.executeTask=async task=>{const execution={...task.execution};if(field==='command')execution.command='/foreign/runtime';if(field==='args')execution.args=[...execution.args,'foreign'];if(field==='cwd')execution.options={cwd:'/foreign'};const handle={task:{...task,execution},terminate(){stops++;}};setImmediate(()=>f.emit('process',{execution:handle,exitCode:1}));return handle;};
 await assert.rejects(f.runner.start(),/receipt.*does not match/i);f.runner.cancel();assert.equal(stops,0);await assert.rejects(f.runner.start(),/compile.*unresolved/i);
}));
for(const env of [{YNX_WORKSPACE_MODE:'hosted'},Object.create({YNX_WORKSPACE_MODE:'hosted'}),'invalid'])test('a compile receipt with altered execution environment remains unresolved', () => lifecycle(async f => {
 let stops=0;f.api.tasks.executeTask=async task=>{const execution={...task.execution,options:{...task.execution.options,env}},handle={task:{...task,execution},terminate(){stops++;}};setImmediate(()=>f.emit('process',{execution:handle,exitCode:1}));return handle;};
 await assert.rejects(f.runner.start(),/receipt.*does not match/i);f.runner.cancel();assert.equal(stops,0);await assert.rejects(f.runner.start(),/compile.*unresolved/i);
}));
test('an empty environment in a compile receipt remains equivalent to no overrides', () => lifecycle(async f => {
 f.api.tasks.executeTask=async task=>{const execution={...task.execution,options:{...task.execution.options,env:{}}},handle={task:{...task,execution},terminate(){}};setImmediate(()=>f.emit('process',{execution:handle,exitCode:1}));return handle;};
 await assert.rejects(f.runner.start(),/compilation failed/i);
}));
for(const field of ['type','source','scope'])test('a mutated original task '+field+' cannot validate its own altered receipt', () => lifecycle(async f => {
 let stops=0;f.api.tasks.executeTask=async task=>{if(field==='type')task.definition.type='foreign';if(field==='source')task.source='foreign';if(field==='scope')task.scope={uri:{scheme:'file',fsPath:'/foreign'}};const handle={task,terminate(){stops++;}};setImmediate(()=>f.emit('process',{execution:handle,exitCode:1}));return handle;};
 await assert.rejects(f.runner.start(),/receipt.*does not match/i);f.runner.cancel();assert.equal(stops,0);await assert.rejects(f.runner.start(),/compile.*unresolved/i);
}));
test('actual Theia task conversion preserves the TypeScript receipt identity fields',()=>{
 const theiaRequire=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));theiaRequire('reflect-metadata');const {Task,ProcessExecution}=theiaRequire('@theia/plugin-ext/lib/plugin/types-impl'),converter=theiaRequire('@theia/plugin-ext/lib/plugin/type-converters'),{URI}=theiaRequire('vscode-uri');
 const folder={uri:URI.file('/private/tmp/ynx-ts-contract'),name:'test',index:0},task=new Task({type:'ynx-typescript',ynxTsRequest:'token'},folder,'Compile TypeScript File','YNX',new ProcessExecution(process.execPath,['compiler','root','file','output'],{cwd:folder.uri.fsPath}),[]),result=converter.toTask(converter.fromTask(task));
 assert.equal(result.definition.type,task.definition.type);assert.equal(result.definition.ynxTsRequest,task.definition.ynxTsRequest);assert.equal(result.source,task.source);assert.equal(result.scope.uri.scheme,folder.uri.scheme);assert.equal(result.scope.uri.fsPath,folder.uri.fsPath);assert.equal(result.execution.process??result.execution.command,task.execution.process);assert.deepEqual(result.execution.args,task.execution.args);assert.equal(result.execution.options.cwd,task.execution.options.cwd);
});
test('the TypeScript runner accepts an actual Theia-converted process receipt',()=>lifecycle(async f=>{
 const theiaRequire=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));theiaRequire('reflect-metadata');const {Task,ProcessExecution}=theiaRequire('@theia/plugin-ext/lib/plugin/types-impl'),converter=theiaRequire('@theia/plugin-ext/lib/plugin/type-converters'),{URI}=theiaRequire('vscode-uri'),folder=f.api.workspace.getWorkspaceFolder(f.document.uri);
 folder.uri=URI.file(folder.uri.fsPath);f.document.uri=URI.file(f.document.uri.fsPath);f.api.Task=Task;f.api.ProcessExecution=ProcessExecution;
 const dep=path.join(folder.uri.fsPath,'dependency.ts'),text='export const value=42;';await fs.writeFile(dep,text);f.api.workspace.textDocuments=[f.document,{uri:URI.file(dep),version:1,isDirty:false,save:async()=>true,getText:()=>text}];
 f.api.tasks.executeTask=async task=>{const execution={task:converter.toTask(converter.fromTask(task)),terminate(){}};assert.deepEqual(execution.task.execution.args,task.execution.args);assert.equal(require('./ts-compile.cjs').parseProjectInputs(execution.task.execution.args[11]).length,1);setImmediate(()=>f.emit('process',{execution,exitCode:1}));return execution;};
 await assert.rejects(f.runner.start(),/compilation failed/);
}));
test('too many early task events leave the original compile unresolved', () => lifecycle(async f => {
 let execution;f.api.tasks.executeTask=async task=>{execution={task,terminate(){}};for(let i=0;i<65;i++)f.emit('process',{execution:{task},exitCode:0});return execution;};
 await assert.rejects(f.runner.start(),/events exceeded/);await assert.rejects(f.runner.start(),/compile.*unresolved/i);await fs.access(execution.task.execution.args[3]);
}));
test('lost TypeScript receipt uses the backend witness before retiring the original task', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),{pathToFileURL}=require('node:url'),{createTsTaskWitness,install}=require('../../../runtime/ynx-workbench/lib/ts-task-witness'),witness=createTsTaskWitness({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root}),lost=Error('original receipt lost');let original,serverTask,queries=0,releaseQuery;
 const firstQuery=new Promise(resolve=>releaseQuery=resolve),prototype={async run(config){serverTask={id:71,options:{config}};server.fireTaskCreatedEvent({taskId:71},serverTask);throw lost;},fireTaskCreatedEvent(){},fireTaskExitedEvent(){}};install(prototype,witness);const server=Object.create(prototype);server.taskManager={get:id=>id===71?serverTask:undefined};
 const theiaRequire=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url)),{RpcProxyFactory}=theiaRequire('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=theiaRequire('@theia/core/lib/common/message-rpc/rpc-message-encoder'),round=value=>defaultMsgPack.decode(defaultMsgPack.encode(value)),rpc=new RpcProxyFactory({query:request=>witness.query(request)});
 f.api.commands={async executeCommand(name,request){assert.equal(name,'ynx.internal.tsTaskWitness');const proof=round(await rpc.onRequest('query',round(request)));if(++queries===1)await firstQuery;return proof;}};
 f.api.tasks.executeTask=async task=>{original={task};return server.run({...task.definition,_source:task.source,_scope:pathToFileURL(root).toString()});};
 await assert.rejects(f.runner.start(),error=>error===lost);await waitUntil(()=>queries===1);assert.equal(witness.query(original.task.definition.ynxTsRequest).status,'running');
 f.emit('end',{execution:{task:original.task}});server.fireTaskExitedEvent({taskId:71},serverTask);f.emit('end',{execution:{task:original.task}});releaseQuery();
 f.document.save=async()=>false;await waitUntil(async()=>{try{return await f.runner.start()===false;}catch{return false;}});assert.ok(queries>=2);await fs.access(original.task.execution.args[3]);
}));
test('a backend-proven TypeScript dispatch refusal permits a later explicit retry', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),{pathToFileURL}=require('node:url'),{createTsTaskWitness,install}=require('../../../runtime/ynx-workbench/lib/ts-task-witness'),witness=createTsTaskWitness({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root}),messages=[];let dispatches=0,task;
 const proto={async run(){assert.fail('refused task must never reach the executor');},fireTaskCreatedEvent(){},fireTaskExitedEvent(){}};install(proto,witness);const server=Object.create(proto);
 f.api.window.showWarningMessage=value=>messages.push(value);f.api.commands={async executeCommand(name,id){assert.equal(name,'ynx.internal.tsTaskWitness');return witness.query(id);}};
 f.api.tasks.executeTask=async value=>{dispatches++;task=value;return server.run({...value.definition,_source:value.source,_scope:pathToFileURL(root).toString(),options:{env:{YNX_WORKSPACE_MODE:'foreign'}}});};
 await assert.rejects(f.runner.start(),/execution environment/i);await fs.access(task.execution.args[3]);f.document.save=async()=>false;
 await waitUntil(async()=>{try{return await f.runner.start()===false;}catch{return false;}});assert.equal(dispatches,1);assert.match(messages.join('\n'),/not started/i);await fs.access(task.execution.args[3]);
}));
for(const invalid of ['foreign-request','wrong-reason','restarted'])test('TypeScript keeps an unresolved task when refusal proof is '+invalid, () => lifecycle(async f => {
 let task,dispatches=0;f.api.commands={async executeCommand(_name,id){return invalid==='foreign-request'?{request:'foreign',status:'not-started',reason:'invalid-execution'}:invalid==='wrong-reason'?{request:id,status:'not-started',reason:'busy'}:{request:id,status:'unknown'};}};
 f.api.tasks.executeTask=async value=>{task=value;dispatches++;throw Error('original task receipt lost');};await assert.rejects(f.runner.start(),/receipt lost/);await new Promise(resolve=>setImmediate(resolve));
 await assert.rejects(f.runner.start(),/compile.*unresolved/i);assert.equal(dispatches,1);await fs.access(task.execution.args[3]);
}));
test('a lost compile receipt exposes the original request ID without retrying', () => lifecycle(async f => {
 const messages=[],lost=Error('original receipt lost');let task,dispatches=0;f.api.window.showWarningMessage=value=>{messages.push(value);};
 f.api.tasks.executeTask=async value=>{dispatches++;task=value;throw lost;};await assert.rejects(f.runner.start(),error=>error===lost);
 assert.equal(dispatches,1);assert.match(messages.join('\n'),new RegExp(task.definition.ynxTsRequest));assert.match(messages.join('\n'),/inspect/i);
 await assert.rejects(f.runner.start(),/compile.*unresolved/i);assert.equal(dispatches,1);
}));
test('the lost-receipt action inspects the original task without dispatching another', () => lifecycle(async f => {
 let choose,task,dispatches=0;const inspections=[];f.api.window.showWarningMessage=(_message,...actions)=>{assert.ok(actions.includes('Inspect original task'));return new Promise(resolve=>choose=resolve);};
 f.api.commands={async executeCommand(name,id){if(name==='ynx.internal.tsTaskWitness')return {request:id,status:'unknown'};assert.equal(name,'ynx.ts.inspectOriginal');inspections.push(id);}};
 f.api.tasks.executeTask=async value=>{task=value;dispatches++;throw Error('lost receipt');};await assert.rejects(f.runner.start(),/lost receipt/i);choose('Inspect original task');await waitUntil(()=>inspections.length>0);
 assert.deepEqual(inspections,[task.definition.ynxTsRequest]);assert.equal(dispatches,1);await assert.rejects(f.runner.start(),/compile.*unresolved/i);assert.equal(dispatches,1);
}));
test('a delayed lost-receipt action cannot inspect in a different project', () => lifecycle(async f => {
 let choose,inspections=0;f.api.window.showWarningMessage=(_message,...actions)=>actions.length?new Promise(resolve=>choose=resolve):undefined;
 f.api.commands={async executeCommand(name,id){if(name==='ynx.internal.tsTaskWitness')return {request:id,status:'unknown'};inspections++;}};
 f.api.tasks.executeTask=async()=>{throw Error('lost receipt');};await assert.rejects(f.runner.start(),/lost receipt/i);f.api.workspace.getWorkspaceFolder=()=>({uri:{scheme:'file',fsPath:'/other'}});choose('Inspect original task');
 await new Promise(resolve=>setImmediate(resolve));assert.equal(inspections,0);
}));
test('a missing recovery command is shown without replaying the original task', () => lifecycle(async f => {
 const messages=[];let dispatches=0;f.api.window.showWarningMessage=(message,...actions)=>{messages.push(message);return actions.length?Promise.resolve('Inspect original task'):undefined;};
 f.api.tasks.executeTask=async()=>{dispatches++;throw Error('lost receipt');};await assert.rejects(f.runner.start(),/lost receipt/i);await waitUntil(()=>messages.length>1);
 assert.match(messages[1],/inspection.*unavailable/i);assert.equal(dispatches,1);
}));
test('the lost-receipt action reaches recovery and displays the original live backend witness', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),folder=f.api.workspace.getWorkspaceFolder(f.document.uri),{randomUUID}=require('node:crypto'),{pathToFileURL}=require('node:url');
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root,YNX_LOCAL_PROFILE:'/profile',THEIA_CONFIG_DIR:'/profile',YNX_LOCAL_PROJECT_ID:randomUUID()},witness=require('../../../runtime/ynx-workbench/lib/ts-task-witness').createTsTaskWitness(env);let choose,task,message='';
 f.api.workspace.workspaceFolders=[folder];f.api.window.showWarningMessage=()=>new Promise(resolve=>choose=resolve);f.api.window.showInformationMessage=value=>{message=value;};
 const recovery=require('./ts-operation-recovery.cjs').createTsOperationRecovery(f.api,env,{platform:'darwin',journalFactory:()=>({readRequest:()=>({state:'no_record'})})});
 f.api.commands={async executeCommand(name,id){if(name==='ynx.internal.tsTaskWitness')return witness.query(id);if(name==='ynx.ts.inspectOriginal')return recovery.inspect(id);throw Error('unexpected command');}};
 f.api.tasks.executeTask=async value=>{task=value;const config=witness.admit({...task.definition,_source:task.source,_scope:pathToFileURL(root).toString()}),original={id:7,options:{config}};witness.observe({taskId:7},original,false,{taskManager:{get:id=>id===7?original:undefined}});throw Error('lost receipt');};
 try{await assert.rejects(f.runner.start(),/lost receipt/i);choose('Inspect original task');await waitUntil(()=>message.length>0);assert.match(message,new RegExp(task.definition.ynxTsRequest));assert.match(message,/running/i);assert.match(message,/not.*durable/i);}
 finally{recovery.dispose();}
}));
test('a missing backend witness never retires a receiptless TypeScript task', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),{createTsTaskWitness}=require('../../../runtime/ynx-workbench/lib/ts-task-witness'),restarted=createTsTaskWitness({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root}),lost=Error('original receipt lost');let task;
 f.api.commands={async executeCommand(_name,request){return restarted.query(request);}};f.api.tasks.executeTask=async value=>{task=value;throw lost;};await assert.rejects(f.runner.start(),error=>error===lost);f.emit('end',{execution:{task}});
 await new Promise(resolve=>setTimeout(resolve,100));await assert.rejects(f.runner.start(),/compile.*unresolved/i);await fs.access(task.execution.args[3]);
}));
test('process end rechecks the original backend witness after a lost TypeScript receipt', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),{pathToFileURL}=require('node:url'),{createTsTaskWitness,install}=require('../../../runtime/ynx-workbench/lib/ts-task-witness'),witness=createTsTaskWitness({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root}),lost=Error('original receipt lost');let original,serverTask,queries=0,dispatches=0;
 const prototype={async run(config){serverTask={id:73,options:{config}};server.fireTaskCreatedEvent({taskId:73},serverTask);throw lost;},fireTaskCreatedEvent(){},fireTaskExitedEvent(){}};install(prototype,witness);const server=Object.create(prototype);server.taskManager={get:id=>id===73?serverTask:undefined};
 f.api.commands={async executeCommand(_name,request){queries++;return witness.query(request);}};f.api.tasks.executeTask=async task=>{dispatches++;original={task};return server.run({...task.definition,_source:task.source,_scope:pathToFileURL(root).toString()});};
 await assert.rejects(f.runner.start(),error=>error===lost);await waitUntil(()=>queries===1);server.fireTaskExitedEvent({taskId:73},serverTask);
 f.emit('process',{execution:{task:original.task},exitCode:0});await waitUntil(()=>queries>=2);await new Promise(resolve=>setImmediate(resolve));f.document.save=async()=>false;
 assert.equal(await f.runner.start(),false);assert.equal(dispatches,1);await fs.access(original.task.execution.args[3]);
}));
test('a process-end token without backend proof never retires the original TypeScript task', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),{createTsTaskWitness}=require('../../../runtime/ynx-workbench/lib/ts-task-witness'),witness=createTsTaskWitness({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root}),lost=Error('original receipt lost');let original,queries=0,dispatches=0;
 f.api.commands={async executeCommand(_name,request){queries++;return witness.query(request);}};f.api.tasks.executeTask=async task=>{dispatches++;original={task};throw lost;};
 await assert.rejects(f.runner.start(),error=>error===lost);await waitUntil(()=>queries===1);
 f.emit('process',{execution:{task:{...original.task,definition:{...original.task.definition,ynxTsRequest:'foreign'}}},exitCode:0});await new Promise(resolve=>setImmediate(resolve));assert.equal(queries,1);
 f.emit('process',{execution:{task:original.task},exitCode:0});await waitUntil(()=>queries>=2);await new Promise(resolve=>setImmediate(resolve));
 await assert.rejects(f.runner.start(),/compile.*unresolved/i);assert.equal(dispatches,1);await fs.access(original.task.execution.args[3]);
}));
test('lost TypeScript receipt recovers through the real Theia task server and original child exit', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),{pathToFileURL}=require('node:url'),{spawn}=require('node:child_process'),{createTsTaskWitness,install,installManager}=require('../../../runtime/ynx-workbench/lib/ts-task-witness'),theia=createRequire(new URL('../../../runtime/theia/package.json',import.meta.url));
 const {TaskServerImpl}=theia('@theia/task/lib/node/task-server'),{TaskManager}=theia('@theia/task/lib/node/task-manager'),{ProcessTask}=theia('@theia/task/lib/node/process/process-task'),logger={debug(){},info(){},warn(){},error(){}},manager=new TaskManager(logger),server=new TaskServerImpl(),witness=createTsTaskWitness({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root}),mp=Object.create(TaskManager.prototype),sp=Object.create(TaskServerImpl.prototype);
 installManager(mp,witness,'ynx-typescript');install(sp,witness);Object.setPrototypeOf(manager,mp);Object.setPrototypeOf(server,sp);server.logger=logger;server.taskManager=manager;let child,original,queries=0,dispatches=0,finish;const ended=new Promise(resolve=>finish=resolve),lost=Error('original receipt lost');
 server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(event){f.emit('process',{execution:{task:original},exitCode:event.code});},onTaskExit(){finish();}}];
 server.runnerRegistry={getRunner:()=>({run:async config=>{child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore','pipe','pipe']});const listeners=new Set(),processHandle={id:89,pid:child.pid,outputStream:child.stdout,onClose:fn=>(listeners.add(fn),{dispose(){listeners.delete(fn);}}),kill:()=>child.kill('SIGTERM')};const task=new ProcessTask(manager,logger,{process:processHandle,config,command:'node',context:'test',label:'compile'});child.on('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});return task;}})};
 f.api.commands={async executeCommand(_name,request){queries++;return witness.query(request);}};f.api.tasks.executeTask=async task=>{dispatches++;original=task;await server.run({...task.definition,_source:task.source,_scope:pathToFileURL(root).toString(),executionType:'process',command:process.execPath,args:[],label:'compile'},'test');throw lost;};
 try{
  await assert.rejects(f.runner.start(),error=>error===lost);await waitUntil(()=>queries===1);assert.equal(witness.query(original.definition.ynxTsRequest).status,'running');await assert.rejects(f.runner.start(),/compile.*unresolved/i);assert.equal(dispatches,1);
  child.kill('SIGTERM');await ended;await waitUntil(()=>witness.query(original.definition.ynxTsRequest).status==='ended');await new Promise(resolve=>setImmediate(resolve));f.document.save=async()=>false;
  assert.equal(await f.runner.start(),false);assert.equal(dispatches,1);await fs.access(original.execution.args[3]);
 }finally{if(child && child.exitCode===null && child.signalCode===null)child.kill('SIGTERM');server.dispose();}
}));
test('retrying after a transient witness query failure only rechecks the original task', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),{pathToFileURL}=require('node:url'),{createTsTaskWitness,install}=require('../../../runtime/ynx-workbench/lib/ts-task-witness'),witness=createTsTaskWitness({YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root}),lost=Error('receipt lost');let original,serverTask,queries=0,dispatches=0;
 const prototype={async run(config){serverTask={id:72,options:{config}};server.fireTaskCreatedEvent({taskId:72},serverTask);throw lost;},fireTaskCreatedEvent(){},fireTaskExitedEvent(){}};install(prototype,witness);const server=Object.create(prototype);server.taskManager={get:id=>id===72?serverTask:undefined};
 f.api.commands={async executeCommand(_name,request){if(++queries===1)throw Error('temporary RPC failure');return witness.query(request);}};f.api.tasks.executeTask=async task=>{dispatches++;original={task};return server.run({...task.definition,_source:task.source,_scope:pathToFileURL(root).toString()});};
 await assert.rejects(f.runner.start(),error=>error===lost);await waitUntil(()=>queries===1);server.fireTaskExitedEvent({taskId:72},serverTask);await assert.rejects(f.runner.start(),/compile.*unresolved/i);
 f.document.save=async()=>false;await waitUntil(async()=>{try{return await f.runner.start()===false;}catch{return false;}});assert.ok(queries>=2);assert.equal(dispatches,1);await fs.access(original.task.execution.args[3]);
}));
for(const kind of ['throw','reject'])test('TypeScript cancellation retains its task after termination '+kind, () => lifecycle(async f => {
 const warnings=[],failure=Error('original termination not confirmed');f.api.window.showWarningMessage=value=>{warnings.push(value);};
 const running=f.runner.start(),result=running.then(()=> 'unexpected',error=>error.message),task=await f.waitTask();let stops=0;
 task.terminate=()=>{stops++;if(kind==='throw')throw failure;return Promise.reject(failure);};
 assert.doesNotThrow(()=>f.runner.cancel());await new Promise(resolve=>setImmediate(resolve));assert.equal(stops,1);assert.equal(await f.runner.start(),false);assert.match(warnings[0],/not confirmed/i);
 f.emit('process',{execution:task,exitCode:1});assert.match(await result,/cancelled/);f.document.save=async()=>false;assert.equal(await f.runner.start(),false);assert.equal(stops,1);
}));
test('a late compile receipt after cancellation is terminated only once and remains owned', () => lifecycle(async f => {
 let release,execution,stops=0;const gate=new Promise(resolve=>release=resolve),warnings=[];f.api.window.showWarningMessage=value=>warnings.push(value);
 f.api.tasks.executeTask=async task=>{execution={task,terminate(){stops++;return Promise.reject(Error('termination unknown'));}};await gate;return execution;};
 const running=f.runner.start(),result=running.then(()=> 'unexpected',error=>error.message);await waitUntil(()=>execution);f.runner.cancel();release();await waitUntil(()=>stops===1);await new Promise(resolve=>setImmediate(resolve));f.runner.cancel();
 assert.equal(stops,1);assert.match(warnings.join('\n'),/termination was not confirmed/i);await assert.rejects(f.runner.start(),/compile.*unresolved/i);f.emit('process',{execution,exitCode:1});assert.match(await result,/cancelled/);
}));
test('cancelling a stalled compile receipt returns while preserving the original task', () => lifecycle(async f => {
 let release,execution,dispatches=0,stops=0,outcome;
 f.api.tasks.executeTask=task=>{dispatches++;execution={task,terminate(){stops++;}};return new Promise(resolve=>release=resolve);};
 const running=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);await waitUntil(()=>release);f.runner.cancel();await new Promise(resolve=>setImmediate(resolve));
 if(outcome===undefined){release(execution);await waitUntil(()=>stops);f.emit('process',{execution,exitCode:1});await running;assert.fail('cancellation waited for the missing task receipt');}
 assert.match(outcome,/cancelled/i);await assert.rejects(f.runner.start(),/compile.*unresolved/i);assert.equal(dispatches,1);
 release(execution);await waitUntil(()=>stops===1);f.emit('process',{execution,exitCode:1});f.emit('end',{execution});await new Promise(resolve=>setImmediate(resolve));assert.equal(stops,1);assert.equal(dispatches,1);
}));
test('a project switch releases a stalled compile receipt without stopping the original task', () => lifecycle(async f => {
 let release,execution,change,outcome,stops=0,removed=0;f.api.workspace.onDidChangeWorkspaceFolders=handler=>{change=handler;return{dispose(){removed++;}};};
 f.api.tasks.executeTask=task=>{execution={task,terminate(){stops++;}};return new Promise(resolve=>release=resolve);};
 const running=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);await waitUntil(()=>release);f.api.workspace.getWorkspaceFolder=()=>({uri:{scheme:'file',fsPath:'/other'}});change?.();await new Promise(resolve=>setImmediate(resolve));
 if(outcome===undefined){f.runner.cancel();release(execution);await waitUntil(()=>stops);f.emit('process',{execution,exitCode:1});await running;assert.fail('project switch waited for the original task receipt');}
 assert.match(outcome,/project.*changed/i);assert.ok(removed>=1);assert.equal(stops,0);await assert.rejects(f.runner.start(),/compile.*unresolved/i);release(execution);await new Promise(resolve=>setImmediate(resolve));assert.equal(stops,0);
 f.emit('process',{execution,exitCode:1});f.emit('end',{execution});await new Promise(resolve=>setImmediate(resolve));await fs.access(execution.task.execution.args[3]);
}));
test('an unrelated workspace notification leaves the original compile receipt pending', () => lifecycle(async f => {
 let release,execution,change,outcome;f.api.workspace.onDidChangeWorkspaceFolders=handler=>{change=handler;return{dispose(){}};};
 f.api.tasks.executeTask=task=>{execution={task,terminate(){}};return new Promise(resolve=>release=resolve);};
 const running=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);await waitUntil(()=>release);change();await new Promise(resolve=>setImmediate(resolve));assert.equal(outcome,undefined);
 release(execution);await new Promise(resolve=>setImmediate(resolve));f.emit('process',{execution,exitCode:1});await running;assert.match(outcome,/compilation failed/i);
}));
test('a foreign late compile receipt cannot be terminated or retire the original task', () => lifecycle(async f => {
 let release,task,stops=0,dispatches=0;f.api.tasks.executeTask=value=>{task=value;dispatches++;return new Promise(resolve=>release=resolve);};
 const running=f.runner.start().then(()=> 'unexpected',error=>error.message);await waitUntil(()=>release);f.runner.cancel();assert.match(await running,/cancelled/i);
 const foreign={task:{...task,definition:{...task.definition,ynxTsRequest:'foreign'}},terminate(){stops++;}};release(foreign);await new Promise(resolve=>setImmediate(resolve));
 f.emit('end',{execution:foreign});await assert.rejects(f.runner.start(),/compile.*unresolved/i);assert.equal(dispatches,1);assert.equal(stops,0);await fs.access(task.execution.args[3]);
}));
test('a late compile receipt with altered environment cannot be terminated', () => lifecycle(async f => {
 let release,task,stops=0;f.api.tasks.executeTask=value=>{task=value;return new Promise(resolve=>release=resolve);};
 const running=f.runner.start().then(()=> 'unexpected',error=>error.message);await waitUntil(()=>release);f.runner.cancel();assert.match(await running,/cancelled/i);
 const altered={...task.execution,options:{...task.execution.options,env:{YNX_WORKSPACE_MODE:'hosted'}}},foreign={task:{...task,execution:altered},terminate(){stops++;}};release(foreign);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(stops,0);await assert.rejects(f.runner.start(),/compile.*unresolved/i);await fs.access(task.execution.args[3]);
}));
test('an original compile that ended before its late receipt is not terminated or deleted', () => lifecycle(async f => {
 let release,execution,stops=0;f.api.tasks.executeTask=task=>{execution={task,terminate(){stops++;}};return new Promise(resolve=>release=resolve);};
 const running=f.runner.start().then(()=> 'unexpected',error=>error.message);await waitUntil(()=>release);f.runner.cancel();assert.match(await running,/cancelled/i);
 f.emit('process',{execution,exitCode:1});f.emit('end',{execution});release(execution);await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));
 assert.equal(stops,0);await fs.access(execution.task.execution.args[3]);f.document.save=async()=>false;assert.equal(await f.runner.start(),false);
}));
test('a stalled compile receipt times out without redispatching',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});await lifecycle(async f=>{
  let release,execution,outcome,dispatches=0,stops=0;f.api.tasks.executeTask=task=>{dispatches++;execution={task,terminate(){stops++;}};return new Promise(resolve=>release=resolve);};
  const running=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);for(let i=0;i<1000&&!release;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(typeof release,'function');
  t.mock.timers.tick(60000);await new Promise(resolve=>setImmediate(resolve));if(outcome===undefined)f.runner.cancel();await running;assert.match(outcome,/receipt.*unconfirmed/i);
  await assert.rejects(f.runner.start(),/compile.*unresolved/i);assert.equal(dispatches,1);release(execution);await new Promise(resolve=>setImmediate(resolve));assert.equal(stops,0,'timeout alone must not stop the original task');f.emit('process',{execution,exitCode:1});f.emit('end',{execution});
 });
});
test('an explicit cancellation after receipt timeout stops only the original late task',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});await lifecycle(async f=>{
  let release,execution,outcome,stops=0;f.api.tasks.executeTask=task=>{execution={task,terminate(){stops++;}};return new Promise(resolve=>release=resolve);};
  const running=f.runner.start().then(()=>outcome='unexpected success',error=>outcome=error.message);for(let i=0;i<1000&&!release;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(typeof release,'function');
  t.mock.timers.tick(60000);await new Promise(resolve=>setImmediate(resolve));await running;assert.match(outcome,/receipt.*unconfirmed/i);f.runner.cancel();assert.equal(stops,0);release(execution);await new Promise(resolve=>setImmediate(resolve));assert.equal(stops,1);
  f.emit('process',{execution,exitCode:1});f.emit('end',{execution});await new Promise(resolve=>setImmediate(resolve));assert.equal(stops,1);
 });
});
test('late reply from a cancelled save cannot release or cancel a newer compile for another file', () => lifecycle(async f => {
 let reply;f.document.save=()=>new Promise(resolve=>reply=resolve);const first=f.runner.start().then(()=> 'unexpected',error=>error.message);await waitUntil(()=>reply);f.runner.cancel();assert.match(await first,/cancelled/);
 const file=path.join(path.dirname(f.document.uri.fsPath),'other.ts');await fs.writeFile(file,'console.log(43)');const other={...f.document,uri:{scheme:'file',fsPath:file},save:async()=>true};f.api.window.activeTextEditor={document:other};
 const retry=f.runner.start();const observed=retry.then(()=> 'unexpected',error=>error.message);const task=await f.waitTask();reply(true);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(await f.runner.start(),false,'new compile remains owned');assert.equal(f.calls.length,1);f.emit('process',{execution:task,exitCode:1});assert.match(await observed,/compilation failed/);
}));
test('saved source changing while another project document saves never starts compilation', () => lifecycle(async f => {
 const config=path.join(path.dirname(f.document.uri.fsPath),'tsconfig.json');await fs.writeFile(config,'{}');f.document.save=async()=>true;
 const other={uri:{scheme:'file',fsPath:config},version:1,isDirty:false,save:async()=>{f.document.version++;return true;}};f.api.workspace.textDocuments=[other];
 await assert.rejects(f.runner.start(),/changed after saving/);assert.equal(f.calls.length,0);
}));
test('trust or local project change during a save refuses continuation', () => lifecycle(async f => {
 f.document.save=async()=>{f.api.workspace.isTrusted=false;return true;};await assert.rejects(f.runner.start(),/trusted local TypeScript/);assert.equal(f.calls.length,0);
 f.api.workspace.isTrusted=true;f.document.save=async()=>{f.api.window.activeTextEditor=undefined;return true;};await assert.rejects(f.runner.start(),/active project or file changed/);assert.equal(f.calls.length,0);
}));
test('a symlinked document outside the admitted project is not saved', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),outside=await fs.mkdtemp(path.join(tmpdir(),'ynx-ts-save-outside-'));try{
  await fs.writeFile(path.join(outside,'outside.ts'),'untouched');await fs.symlink(path.join(outside,'outside.ts'),path.join(root,'linked.ts'));let writes=0;
  f.api.workspace.textDocuments=[{uri:{scheme:'file',fsPath:path.join(root,'linked.ts')},version:1,isDirty:true,save:async()=>{writes++;return true;}}];
  await assert.rejects(f.runner.start(),/outside this project/);assert.equal(writes,0);assert.equal(f.calls.length,0);assert.equal(await fs.readFile(path.join(outside,'outside.ts'),'utf8'),'untouched');
 }finally{await fs.rm(outside,{recursive:true,force:true});}
}));

test('editing project notes during compilation does not invalidate the saved TypeScript inputs', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),note=path.join(root,'README.md');await fs.writeFile(note,'notes');
 const readme={uri:{scheme:'file',fsPath:note},version:1,isDirty:false,save:async()=>true};f.api.workspace.textDocuments=[readme];
 const running=f.runner.start(),task=await f.waitTask();const [workspace,file,output]=task.task.execution.args.slice(1);compile(ts,workspace,file,output);
 readme.version++;readme.isDirty=true;f.emit('process',{execution:task,exitCode:0});assert.equal(await running,true);f.emit('debugEnd',f.debugSessions[0]);
}));

test('a project document moving during admission is never saved under its new path', () => lifecycle(async f => {
 const root=path.dirname(f.document.uri.fsPath),config=path.join(root,'tsconfig.json');await fs.writeFile(config,'{}');let writes=0;
 const other={uri:{scheme:'file',fsPath:config},version:1,isDirty:true,save:async()=>{writes++;return true;}};f.api.workspace.textDocuments=[other];
 f.faults.afterAdmission=file=>{if(file===config)other.uri.fsPath=path.join(root,'..','foreign.json');};
 await assert.rejects(f.runner.start(),/changed after saving/);assert.equal(writes,0);assert.equal(f.calls.length,0);
}));
