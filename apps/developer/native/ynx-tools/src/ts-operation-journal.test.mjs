import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const journalPath = require.resolve('./ts-operation-journal.cjs');
const { createTsOperationJournal } = require(journalPath);
const posixOnly = process.platform === 'win32' ? 'Windows requires the protected host storage owner.' : false;
test('journal refuses a record whose permissions change before its descriptor opens',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);const target=path.join(f.profile,'ynx-ts-operations-v1','active','intent.json'),native=require('node:fs'),open=native.openSync;let raced=false;
 try {native.openSync=function(file,...args){if(file===target&&!raced){raced=true;native.chmodSync(file,0o644);}return open.call(this,file,...args);};assert.throws(()=>f.journal.read(),/record changed|Unsafe TypeScript task record/);assert.equal(raced,true);}
 finally {native.openSync=open;await fs.chmod(target,0o600);}
 assert.equal(f.journal.read().state,'unknown');await fs.access(f.output);
}));
test('journal refuses a record changed while its open descriptor is read',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);const target=path.join(f.profile,'ynx-ts-operations-v1','active','intent.json'),native=require('node:fs'),open=native.openSync,read=native.readFileSync;let descriptor,raced=false;
 try {native.openSync=function(file,...args){const fd=open.call(this,file,...args);if(file===target)descriptor=fd;return fd;};native.readFileSync=function(file,...args){const bytes=read.call(this,file,...args);if(file===descriptor&&!raced){raced=true;native.chmodSync(target,0o644);}return bytes;};assert.throws(()=>f.journal.read(),/record changed/);assert.equal(raced,true);}
 finally {native.openSync=open;native.readFileSync=read;await fs.chmod(target,0o600);}
 assert.equal(f.journal.read().state,'unknown');await fs.access(f.output);
}));

async function fixture(run) {
 const base = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'ynx-ts-journal-'))), workspace=path.join(base,'workspace'),profile=path.join(base,'profile'),projectId=randomUUID();
 await fs.mkdir(workspace,{mode:0o700});await fs.mkdir(profile,{mode:0o700});
 await fs.writeFile(path.join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});
 const output=await fs.mkdtemp(path.join(workspace,'.ynx-ts-run-'));
 const source=path.join(workspace,'hello.ts');await fs.writeFile(source,'console.log(42);');
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile};
 try {await run({base,workspace,profile,output,source,env,journal:createTsOperationJournal(env)});} finally {await fs.rm(base,{recursive:true,force:true});}
}
test('read-only lookup distinguishes no record from an original unresolved operation',{skip:posixOnly},()=>fixture(async f=>{
 assert.deepEqual(f.journal.read(),{state:'no_record'});await assert.rejects(fs.access(path.join(f.profile,'ynx-ts-operations-v1')));
 const id=randomUUID(),intent=f.journal.prepare(id,f.output,f.source);assert.equal(intent.request,id);assert.equal(f.journal.read().state,'unknown');
 assert.equal(f.journal.readRequest(id).intent.request,id);assert.deepEqual(f.journal.readRequest(randomUUID()),{state:'no_record'});
 assert.throws(()=>f.journal.prepare(randomUUID(),f.output,f.source),/previous TypeScript operation/);assert.throws(()=>f.journal.recordObservedExit(randomUUID(),'f'.repeat(64),0,null),/does not match/);
 assert.equal(f.journal.read().state,'unknown');await fs.access(f.output);
}));
test('durable original intent retains project input identities and refuses a changed input',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID(),dependency=path.join(f.workspace,'value.ts');await fs.writeFile(dependency,'export const value=42;');const identity=await fs.lstat(dependency,{bigint:true});
 const manifest=JSON.stringify([[dependency,dependency,...['dev','ino','mode','size','mtimeNs','ctimeNs'].map(key=>String(identity[key]))]]),intent=f.journal.prepare(id,f.output,f.source,manifest);
 assert.equal(intent.projectInputs,manifest);const script="const j=require(process.argv[1]).createTsOperationJournal(JSON.parse(process.argv[2]));process.stdout.write(JSON.stringify(j.readRequest(process.argv[3])));";
 const reader=spawnSync(process.execPath,['-e',script,journalPath,JSON.stringify(f.env),id],{encoding:'utf8'});assert.equal(reader.status,0,reader.stderr);const observed=JSON.parse(reader.stdout);assert.equal(observed.state,'unknown');assert.equal(observed.intent.projectInputs,manifest);
 await fs.writeFile(dependency,'export const value=99;');assert.throws(()=>f.journal.claim(id),/project input changed/i);assert.equal(f.journal.readRequest(id).state,'unknown');await fs.access(f.output);
}));
test('a valid large project input manifest survives durable cross-process lookup and claim',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID(),entries=[];
 for(let i=0;i<40;i++){
  const file=path.join(f.workspace,`${String(i).padStart(2,'0')}-${'x'.repeat(160)}.ts`);await fs.writeFile(file,'export {};');const stat=await fs.lstat(file,{bigint:true});
  entries.push([file,file,...['dev','ino','mode','size','mtimeNs','ctimeNs'].map(key=>String(stat[key]))]);
 }
 const manifest=JSON.stringify(entries);assert.ok(Buffer.byteLength(manifest)>8192);assert.ok(Buffer.byteLength(manifest)<=32768);
 const intent=f.journal.prepare(id,f.output,f.source,manifest);assert.equal(intent.projectInputs,manifest);const record=path.join(f.profile,'ynx-ts-operations-v1','active','intent.json');assert.ok((await fs.stat(record)).size>16384);
 const script="const j=require(process.argv[1]).createTsOperationJournal(JSON.parse(process.argv[2]));process.stdout.write(JSON.stringify(j.readRequest(process.argv[3])));";
 const reader=spawnSync(process.execPath,['-e',script,journalPath,JSON.stringify(f.env),id],{encoding:'utf8'});assert.equal(reader.status,0,reader.stderr);const observed=JSON.parse(reader.stdout);assert.equal(observed.state,'unknown');assert.equal(observed.intent.projectInputs,manifest);
 assert.equal(f.journal.claim(id).intent.projectInputs,manifest);await fs.access(f.output);
}));
test('invalid project input identities never create or claim a durable operation',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();for(const manifest of ['bad-json','['+' '.repeat(32767)+']',JSON.stringify([['/outside','/outside','1','1','1','1','1','1']])]){
  assert.throws(()=>f.journal.prepare(id,f.output,f.source,manifest),/project input identities/i);assert.equal(f.journal.read().state,'no_record');
 }
 const intent=f.journal.prepare(id,f.output,f.source,'[]'),record=path.join(f.profile,'ynx-ts-operations-v1','active','intent.json');intent.projectInputs='bad-json';const damaged=JSON.stringify(intent);await fs.writeFile(record,damaged);
 assert.equal(f.journal.readRequest(id).state,'unknown');assert.throws(()=>f.journal.claim(id),/original operation/i);assert.equal(await fs.readFile(record,'utf8'),damaged);await fs.access(f.output);
}));
test('an oversized durable intent remains unreadable and is retained',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source,'[]');const record=path.join(f.profile,'ynx-ts-operations-v1','active','intent.json'),content='x'.repeat(131073);await fs.writeFile(record,content);
 assert.throws(()=>f.journal.readRequest(id),/Unsafe TypeScript task record/i);assert.equal((await fs.stat(record)).size,content.length);await fs.access(f.output);
}));
test('original supervisor passes saved input identities to the real compiler after claim',{timeout:15000,skip:process.platform==='darwin'?false:'The secure local compiler helper requires macOS.'},()=>fixture(async f=>{
 const id=randomUUID(),dependency=path.join(f.workspace,'value.ts');await fs.writeFile(dependency,'export const value=42;');const identity=await fs.lstat(dependency,{bigint:true});
 const manifest=JSON.stringify([[dependency,dependency,...['dev','ino','mode','size','mtimeNs','ctimeNs'].map(key=>String(identity[key]))]]);f.journal.prepare(id,f.output,f.source,manifest);
 const src=path.join(f.base,'extension','src'),runtime=path.join(f.base,'extension','runtime'),app=path.join(f.base,'app'),backend=path.join(app,'lib/backend');await fs.mkdir(src,{recursive:true});await fs.mkdir(runtime,{recursive:true});await fs.mkdir(backend,{recursive:true});
 for(const name of ['ts-operation-journal.cjs','ts-operation-owner.cjs','ts-operation-log.cjs','ts-compile.cjs'])await fs.copyFile(new URL('./'+name,import.meta.url),path.join(src,name));
 await fs.symlink(path.dirname(path.dirname(require.resolve('../../../services/language-service/node_modules/typescript/lib/typescript.js'))),path.join(runtime,'typescript'),'dir');
 const helperSource=fileURLToPath(new URL('../../../runtime/ynx-workbench/native/process-tree.c',import.meta.url)),helper=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',helperSource,'-o',path.join(backend,'ynx-process-tree')],{encoding:'utf8'});assert.equal(helper.status,0,helper.stderr);
 const script="const fs=require('fs'),cp=require('child_process'),spawn=cp.spawn;cp.spawn=(...args)=>{fs.writeFileSync(process.argv[3],'export const value=99;');return spawn(...args)};require(process.argv[1]).main(process.argv[2]).then(r=>{if(r.code!==1)process.exitCode=2},()=>process.exitCode=3)";
 const result=spawnSync(process.execPath,['-e',script,path.join(src,'ts-operation-owner.cjs'),id,dependency],{encoding:'utf8',env:{...process.env,...f.env,THEIA_APP_PROJECT_PATH:app},timeout:10000});assert.equal(result.status,0,result.stderr);assert.match(result.stderr,/project input changed/i);
 const state=f.journal.readRequest(id);assert.equal(state.state,'exited');assert.equal(state.end.code,1);assert.equal(state.intent.projectInputs,manifest);assert.equal(await fs.readFile(dependency,'utf8'),'export const value=99;');
}));
test('source changed in place after preparation cannot be claimed as the original task',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID(),intent=f.journal.prepare(id,f.output,f.source),before=await fs.lstat(f.source,{bigint:true});await fs.writeFile(f.source,'console.log(43);');await fs.utimes(f.source,new Date(),new Date(Date.now()+2000));const after=await fs.lstat(f.source,{bigint:true});assert.equal(after.ino,before.ino);assert.equal(after.size,before.size);
 assert.ok(intent.sourceVersion);assert.throws(()=>f.journal.claim(id),/source.*changed/i);assert.equal(f.journal.read().state,'unknown');await assert.rejects(fs.access(path.join(f.profile,'ynx-ts-operations-v1','active','owner.json')));
}));
test('legacy task records remain readable while malformed source versions stay unknown',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);const file=path.join(f.profile,'ynx-ts-operations-v1','active','intent.json'),intent=JSON.parse(await fs.readFile(file,'utf8'));
 intent.sourceVersion={size:'1'};await fs.writeFile(file,JSON.stringify(intent));assert.equal(f.journal.read().state,'unknown');assert.equal(f.journal.read().intent,undefined);assert.throws(()=>f.journal.claim(id),/does not match/);
 delete intent.sourceVersion;await fs.writeFile(file,JSON.stringify(intent));const result=f.journal.claim(id);assert.equal(result.intent.request,id);assert.equal(result.intent.sourceVersion,undefined);
}));
test('original process exit proof persists across independent readers without clearing output',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);const owner=f.journal.claim(id);
 assert.throws(()=>f.journal.claim(id),/EEXIST/);assert.throws(()=>f.journal.recordObservedExit(id,'f'.repeat(64),0,null),/not the original process/);
 for(const [code,signal] of [[null,null],[0,'SIGTERM'],[256,null]])assert.throws(()=>f.journal.recordObservedExit(id,owner.capability,code,signal),/Invalid TypeScript process exit/);
 const script="const j=require(process.argv[1]).createTsOperationJournal(JSON.parse(process.argv[2]));process.stdout.write(JSON.stringify(j.read()))";
 const read=()=>{const child=spawnSync(process.execPath,['-e',script,journalPath,JSON.stringify(f.env)],{encoding:'utf8'});assert.equal(child.status,0,child.stderr);return JSON.parse(child.stdout);};
 assert.equal(read().state,'unknown');
 const child=spawn(process.execPath,['-e','process.exitCode=7'],{stdio:'ignore'});const [code,signal]=await once(child,'exit');assert.equal(code,7);assert.equal(signal,null);
 f.journal.recordObservedExit(id,owner.capability,code,signal);const recovered=read();assert.equal(recovered.state,'exited');assert.equal(recovered.intent.request,id);assert.equal(recovered.end.code,7);await fs.access(f.output);
 assert.throws(()=>f.journal.recordObservedExit(id,owner.capability,code,signal));
}));
test('a completion record changing during read remains UNKNOWN until a stable reread',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);const owner=f.journal.claim(id);f.journal.recordObservedExit(id,owner.capability,0,null);
 const target=path.join(f.profile,'ynx-ts-operations-v1','active','end.json'),native=require('node:fs'),open=native.openSync,read=native.readFileSync;let descriptor,raced=false;
 try{
  native.openSync=function(file,...args){const fd=open.call(this,file,...args);if(file===target)descriptor=fd;return fd;};
  native.readFileSync=function(file,...args){const bytes=read.call(this,file,...args);if(file===descriptor&&!raced){raced=true;native.appendFileSync(target,' ');}return bytes;};
  const result=f.journal.readRequest(id);assert.equal(raced,true);assert.equal(result.state,'unknown');assert.equal(result.intent.request,id);
 }finally{native.openSync=open;native.readFileSync=read;}
 assert.equal(f.journal.readRequest(id).state,'exited');await fs.access(f.output);await fs.access(f.source);
}));
test('the original child exit remains recoverable while its output is inaccessible',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);const owner=f.journal.claim(id),child=spawn(process.execPath,['-e','process.exitCode=7'],{stdio:'ignore'}),[code,signal]=await once(child,'exit');
 await fs.chmod(f.workspace,0o000);
 try {
  f.journal.recordObservedExit(id,owner.capability,code,signal);
  const result=f.journal.readRequest(id);assert.equal(result.state,'exited');assert.equal(result.end.code,7);assert.equal(result.outputState,'unknown');assert.equal(result.outputError,'EACCES');
  const script="const j=require(process.argv[1]).createTsOperationJournal(JSON.parse(process.argv[2]));process.stdout.write(JSON.stringify(j.readRequest(process.argv[3])))";
  const reader=spawnSync(process.execPath,['-e',script,journalPath,JSON.stringify(f.env),id],{encoding:'utf8'});assert.equal(reader.status,0,reader.stderr);const recovered=JSON.parse(reader.stdout);assert.equal(recovered.end.code,7);assert.equal(recovered.outputState,'unknown');assert.equal(recovered.outputError,'EACCES');
  assert.throws(()=>f.journal.archiveExited(id),/unresolved/);
 } finally {await fs.chmod(f.workspace,0o700);}
 const recovered=f.journal.readRequest(id);assert.equal(recovered.state,'exited');assert.equal(recovered.outputState,'same');await fs.access(f.output);
}));
test('the original owner records its child exit while the workspace is temporarily moved',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);const owner=f.journal.claim(id),moved=f.workspace+'-original';
 const child=spawn(process.execPath,['-e','process.exitCode=9'],{stdio:'ignore'}),[code,signal]=await once(child,'exit');await fs.rename(f.workspace,moved);
 try {
  assert.throws(()=>f.journal.readRequest(id),/ENOENT/);assert.throws(()=>f.journal.recordObservedExit(id,'f'.repeat(64),code,signal),/not the original process/);
  const bindingPath=path.join(f.profile,'ynx-local-project.json'),original=await fs.readFile(bindingPath,'utf8'),changed={...JSON.parse(original),projectId:randomUUID()};
  try {await fs.writeFile(bindingPath,JSON.stringify(changed));assert.throws(()=>f.journal.recordObservedExit(id,owner.capability,code,signal),/binding changed/);} finally {await fs.writeFile(bindingPath,original);}
  await assert.rejects(fs.access(path.join(f.profile,'ynx-ts-operations-v1','active','end.json')));f.journal.recordObservedExit(id,owner.capability,code,signal);
  assert.throws(()=>f.journal.archiveExited(id),/ENOENT/);await fs.access(path.join(moved,path.basename(f.output)));
 } finally {await fs.rename(moved,f.workspace);}
 const result=f.journal.readRequest(id);assert.equal(result.state,'exited');assert.equal(result.end.code,9);assert.equal(result.outputState,'same');await fs.access(f.output);
}));
test('the separate original owner persists its real child exit while the workspace is moved',{skip:posixOnly,timeout:15000},()=>fixture(async f=>{
 const id=randomUUID(),extension=path.join(f.base,'extension');await fs.mkdir(extension);f.journal.prepare(id,f.output,f.source);
 for(const name of ['ts-operation-owner.cjs','ts-operation-journal.cjs','ts-operation-log.cjs'])await fs.copyFile(new URL('./'+name,import.meta.url),path.join(extension,name));
 // TEST_ONLY compiler waits for a controlled gate, so the actual owner and
 // child remain live while only the isolated project directory is moved.
 await fs.writeFile(path.join(extension,'ts-compile.cjs'),"const fs=require('node:fs');fs.writeFileSync(process.env.YNX_TEST_READY,'ready');const timer=setInterval(()=>{if(fs.existsSync(process.env.YNX_TEST_RELEASE)){clearInterval(timer);process.exitCode=9;}},10);setTimeout(()=>process.exit(88),5000).unref();");
 const ready=path.join(f.base,'ready'),release=path.join(f.base,'release'),moved=f.workspace+'-original',owner=spawn(process.execPath,[path.join(extension,'ts-operation-owner.cjs'),id],{env:{...process.env,...f.env,YNX_TEST_READY:ready,YNX_TEST_RELEASE:release},stdio:'ignore'});let movedWorkspace=false;
 const exited=once(owner,'exit');
 try {
  let started=false;for(let i=0;i<500;i++){try{await fs.access(ready);started=true;break;}catch{}await new Promise(resolve=>setTimeout(resolve,10));}
  assert.equal(started,true);await fs.rename(f.workspace,moved);movedWorkspace=true;
  const script="const j=require(process.argv[1]).createTsOperationJournal(JSON.parse(process.argv[2]));process.stdout.write(JSON.stringify(j.inspectUnavailableRequest(process.argv[3])))";
  const inspect=()=>{const child=spawnSync(process.execPath,['-e',script,journalPath,JSON.stringify(f.env),id],{encoding:'utf8'});assert.equal(child.status,0,child.stderr);return JSON.parse(child.stdout);};
  const running=inspect();assert.equal(running.state,'unknown');assert.equal(running.outputState,'unknown');assert.equal(running.outputError,'WORKSPACE_UNAVAILABLE');
  await fs.writeFile(release,'go');
  const [code,signal]=await exited;assert.equal(code,9);assert.equal(signal,null);await fs.access(path.join(moved,path.basename(f.output)));
  const observed=inspect();assert.equal(observed.state,'exited');assert.equal(observed.end.code,9);assert.equal(observed.outputState,'unknown');assert.equal(observed.outputError,'WORKSPACE_UNAVAILABLE');
  assert.throws(()=>f.journal.readRequest(id),/ENOENT/);await fs.rename(moved,f.workspace);movedWorkspace=false;
  const result=f.journal.readRequest(id);assert.equal(result.state,'exited');assert.equal(result.end.code,9);assert.equal(result.outputState,'same');
 } finally {
  await fs.writeFile(release,'go').catch(()=>{});if(owner.exitCode===null&&owner.signalCode===null){owner.kill('SIGTERM');await exited.catch(()=>{});}
  if(movedWorkspace)await fs.rename(moved,f.workspace);
 }
}));
test('the original owner survives SIGHUP between durable claim and compiler spawn',{skip:posixOnly,timeout:10000},()=>fixture(async f=>{
 const id=randomUUID(),extension=path.join(f.base,'extension'),ready=path.join(f.base,'claimed');await fs.mkdir(extension);f.journal.prepare(id,f.output,f.source);
 await fs.copyFile(new URL('./ts-operation-owner.cjs',import.meta.url),path.join(extension,'ts-operation-owner.cjs'));await fs.copyFile(new URL('./ts-operation-log.cjs',import.meta.url),path.join(extension,'ts-operation-log.cjs'));await fs.copyFile(new URL('./ts-operation-journal.cjs',import.meta.url),path.join(extension,'journal-real.cjs'));
 // TEST_ONLY delays the return of the real durable claim so the signal lands
 // after owner.json exists and before the owner's next JavaScript statement.
 await fs.writeFile(path.join(extension,'ts-operation-journal.cjs'),"const fs=require('node:fs'),real=require('./journal-real.cjs');exports.createTsOperationJournal=(...args)=>{const j=real.createTsOperationJournal(...args),claim=j.claim;j.claim=(...input)=>{const result=claim(...input);fs.writeFileSync(process.env.YNX_TEST_CLAIMED,'ready');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,400);return result;};return j;};");
 await fs.writeFile(path.join(extension,'ts-compile.cjs'),'process.exitCode=0;');const owner=spawn(process.execPath,[path.join(extension,'ts-operation-owner.cjs'),id],{env:{...process.env,...f.env,YNX_TEST_CLAIMED:ready},stdio:'ignore'}),exited=once(owner,'exit');
 try{
  let claimed=false;for(let i=0;i<500;i++){try{await fs.access(ready);claimed=true;break;}catch{}await new Promise(resolve=>setTimeout(resolve,5));}assert.equal(claimed,true);
  const ownerRecord=JSON.parse(await fs.readFile(path.join(f.profile,'ynx-ts-operations-v1','active','owner.json'),'utf8'));assert.equal(ownerRecord.pid,owner.pid);assert.equal(owner.kill('SIGHUP'),true);
  const [code,signal]=await exited;assert.equal(signal,null);assert.equal(code,0);const proof=f.journal.readRequest(id);assert.equal(proof.state,'exited');assert.equal(proof.end.code,0);assert.equal(proof.outputState,'same');await fs.access(f.output);
 }finally{if(owner.exitCode===null&&owner.signalCode===null){owner.kill('SIGTERM');await exited.catch(()=>{});}}
}));
test('the original owner retains compiler output after its client pipes close',{skip:process.platform==='darwin'?false:'The secure local compiler helper requires macOS.',timeout:15000},()=>fixture(async f=>{
 const id=randomUUID(),src=path.join(f.base,'extension','src'),backend=path.join(f.base,'app','lib/backend'),ready=path.join(f.base,'ready'),release=path.join(f.base,'release');await fs.mkdir(src,{recursive:true});await fs.mkdir(backend,{recursive:true});f.journal.prepare(id,f.output,f.source);
 for(const name of ['ts-operation-journal.cjs','ts-operation-owner.cjs','ts-operation-log.cjs'])await fs.copyFile(new URL('./'+name,import.meta.url),path.join(src,name));
 await fs.writeFile(path.join(src,'ts-compile.cjs'),"const f=require('node:fs');f.writeFileSync(process.env.YNX_TEST_READY,'ready');const t=setInterval(()=>{if(f.existsSync(process.env.YNX_TEST_RELEASE)){clearInterval(t);console.log('original stdout');console.error('original stderr');}},10);setTimeout(()=>process.exit(88),5000).unref();");
 const helperSource=new URL('../../../runtime/ynx-workbench/native/process-tree.c',import.meta.url),built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',fileURLToPath(helperSource),'-o',path.join(backend,'ynx-process-tree')],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
 const owner=spawn(process.execPath,[path.join(src,'ts-operation-owner.cjs'),id],{env:{...process.env,...f.env,THEIA_APP_PROJECT_PATH:path.join(f.base,'app'),YNX_TEST_READY:ready,YNX_TEST_RELEASE:release},stdio:['ignore','pipe','pipe']}),exited=once(owner,'exit');
 try{
  let started=false;for(let i=0;i<500;i++){try{await fs.access(ready);started=true;break;}catch{}await new Promise(resolve=>setTimeout(resolve,10));}assert.equal(started,true);
  owner.stdout.destroy();owner.stderr.destroy();await fs.writeFile(release,'go');const [code,signal]=await exited;assert.equal(signal,null);assert.equal(code,0);
  const proof=f.journal.readRequest(id);assert.equal(proof.state,'exited');assert.equal(proof.end.log.status,'complete');const log=await require('./ts-operation-log.cjs').readOriginalCompilerLog(proof.intent,{...f.env,THEIA_APP_PROJECT_PATH:path.join(f.base,'app')},proof.end.log);assert.equal(log.status,'available');assert.match(log.text,/original stdout/);assert.match(log.text,/original stderr/);
 }finally{await fs.writeFile(release,'go').catch(()=>{});if(owner.exitCode===null&&owner.signalCode===null){owner.kill('SIGTERM');await exited.catch(()=>{});}}
}));
test('the original compiler finishes and retains output when its client stops reading',{skip:process.platform==='darwin'?false:'The secure local compiler helper requires macOS.',timeout:15000},()=>fixture(async f=>{
 const id=randomUUID(),src=path.join(f.base,'extension','src'),backend=path.join(f.base,'app','lib/backend');await fs.mkdir(src,{recursive:true});await fs.mkdir(backend,{recursive:true});f.journal.prepare(id,f.output,f.source);
 for(const name of ['ts-operation-journal.cjs','ts-operation-owner.cjs','ts-operation-log.cjs'])await fs.copyFile(new URL('./'+name,import.meta.url),path.join(src,name));
 await fs.writeFile(path.join(src,'ts-compile.cjs'),"process.stdout.write(Buffer.alloc(1024*1024,65));");
 const helperSource=new URL('../../../runtime/ynx-workbench/native/process-tree.c',import.meta.url),built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',fileURLToPath(helperSource),'-o',path.join(backend,'ynx-process-tree')],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
 const owner=spawn(process.execPath,[path.join(src,'ts-operation-owner.cjs'),id],{env:{...process.env,...f.env,THEIA_APP_PROJECT_PATH:path.join(f.base,'app')},stdio:['ignore','pipe','pipe']}),exited=once(owner,'exit');
 try{
  let proof;for(let i=0;i<300;i++){proof=f.journal.readRequest(id);if(proof.state==='exited')break;await new Promise(resolve=>setTimeout(resolve,10));}
  assert.equal(proof.state,'exited','an unconsumed client pipe must not prevent the original compiler from finishing');
  const log=await require('./ts-operation-log.cjs').readOriginalCompilerLog(proof.intent,{...f.env,THEIA_APP_PROJECT_PATH:path.join(f.base,'app')},proof.end.log);assert.equal(log.status,'available');assert.equal(Buffer.byteLength(log.text),1024*1024);
  assert.equal(proof.end.liveOutputOmitted,true);const completion=await Promise.race([exited,new Promise(resolve=>setTimeout(()=>resolve(undefined),1000))]);assert.ok(completion,'the original task supervisor must also exit without waiting for its stalled client');assert.equal(completion[0],0);
 }finally{owner.stdout.destroy();owner.stderr.destroy();if(owner.exitCode===null&&owner.signalCode===null){await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,1000))]);if(owner.exitCode===null&&owner.signalCode===null){owner.kill('SIGTERM');await exited.catch(()=>{});}}}
}));
test('failed durable exit leaves UNKNOWN and releases a stalled supervisor',{skip:posixOnly,timeout:10000},()=>fixture(async f=>{
 const id=randomUUID(),src=path.join(f.base,'extension','src');await fs.mkdir(src,{recursive:true});f.journal.prepare(id,f.output,f.source);
 for(const name of ['ts-operation-owner.cjs','ts-operation-log.cjs'])await fs.copyFile(new URL('./'+name,import.meta.url),path.join(src,name));
 await fs.copyFile(new URL('./ts-operation-journal.cjs',import.meta.url),path.join(src,'journal-real.cjs'));
 await fs.writeFile(path.join(src,'ts-operation-journal.cjs'),"const original=require('./journal-real.cjs');exports.createTsOperationJournal=(env)=>{const journal=original.createTsOperationJournal(env);return {...journal,recordObservedExit(){throw Error('TEST_ONLY durable write failed');}}};");
 await fs.writeFile(path.join(src,'ts-compile.cjs'),"process.stdout.write(Buffer.alloc(1024*1024,65));");
 const owner=spawn(process.execPath,[path.join(src,'ts-operation-owner.cjs'),id],{env:{...process.env,...f.env,THEIA_APP_PROJECT_PATH:path.join(f.base,'missing-app')},stdio:['ignore','pipe','pipe']}),exited=once(owner,'exit');
 let diagnostic='';owner.stderr.setEncoding('utf8');owner.stderr.on('data',chunk=>{diagnostic+=chunk;});
 try{
  const completion=await Promise.race([exited,new Promise(resolve=>setTimeout(()=>resolve(undefined),2000))]);assert.ok(completion,'the supervisor must not remain alive after durable exit recording failed');assert.equal(completion[0],1);
  assert.match(diagnostic,/TEST_ONLY durable write failed/);
  const proof=f.journal.readRequest(id);assert.equal(proof.state,'unknown');assert.equal(proof.intent.request,id);await fs.access(path.join(f.profile,'ynx-ts-operations-v1','active','owner.json'));await fs.access(f.output);await fs.access(f.source);
 }finally{owner.stdout.destroy();owner.stderr.destroy();if(owner.exitCode===null&&owner.signalCode===null){owner.kill('SIGTERM');await exited.catch(()=>{});}}
}));
test('confirmed completion archives original identity without deleting output or allowing request reuse',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);assert.throws(()=>f.journal.archiveExited(id),/unresolved/);
 const owner=f.journal.claim(id);f.journal.recordObservedExit(id,owner.capability,0,null);f.journal.archiveExited(id);
 assert.deepEqual(f.journal.read(),{state:'no_record'});const recorded=f.journal.readRequest(id);assert.equal(recorded.state,'exited');assert.equal(recorded.outputState,'same');assert.equal(recorded.end.code,0);await fs.access(f.output);
 assert.throws(()=>f.journal.prepare(id,f.output,f.source),/already used/);assert.equal(f.journal.readRequest(id).intent.request,id);
 const nextOutput=await fs.mkdtemp(path.join(f.workspace,'.ynx-ts-run-')),next=randomUUID();f.journal.prepare(next,nextOutput,f.source);assert.equal(f.journal.readRequest(next).state,'unknown');assert.equal(f.journal.readRequest(id).state,'exited');
}));
for(const missing of [false,true])test(`archived task lookup rejects a changed project binding with workspace ${missing?'unavailable':'available'}`,{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);const owner=f.journal.claim(id);f.journal.recordObservedExit(id,owner.capability,0,null);f.journal.archiveExited(id);
 const next=await fs.mkdtemp(path.join(f.workspace,'.ynx-ts-run-'));f.journal.prepare(randomUUID(),next,f.source);
 const binding=path.join(f.profile,'ynx-local-project.json'),original=await fs.readFile(binding,'utf8'),target=path.join(f.profile,'ynx-ts-operations-v1','active','intent.json'),moved=f.workspace+'-held';
 if(missing)await fs.rename(f.workspace,moved);
 const native=require('node:fs'),open=native.openSync,read=native.readFileSync;let descriptor,raced=false;
 try {
  native.openSync=function(file,...args){const fd=open.call(this,file,...args);if(file===target)descriptor=fd;return fd;};
  native.readFileSync=function(file,...args){const bytes=read.call(this,file,...args);if(file===descriptor&&!raced){raced=true;native.writeFileSync(binding,JSON.stringify({...JSON.parse(original),projectId:randomUUID()}));}return bytes;};
  assert.throws(()=>missing?f.journal.inspectUnavailableRequest(id):f.journal.readRequest(id),/binding changed/);assert.equal(raced,true);
 } finally {native.openSync=open;native.readFileSync=read;await fs.writeFile(binding,original);if(missing)await fs.rename(moved,f.workspace);}
 assert.equal(f.journal.readRequest(id).state,'exited');await fs.access(f.output);
}));
test('incomplete archive reservation remains UNKNOWN and blocks original identity reuse',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID(),holder=path.join(f.profile,'ynx-ts-operations-v1','completed',id);await fs.mkdir(holder,{recursive:true,mode:0o700});
 assert.equal(f.journal.readRequest(id).state,'unknown');assert.throws(()=>f.journal.prepare(id,f.output,f.source),/archive is unresolved/);assert.throws(()=>f.journal.prepare(randomUUID(),f.output,f.source),/archive is unresolved/);await fs.access(holder);await fs.access(f.output);
}));
test('two independent archive requests preserve one original completion',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);const owner=f.journal.claim(id);f.journal.recordObservedExit(id,owner.capability,0,null);
 const script="try{require(process.argv[1]).createTsOperationJournal(JSON.parse(process.argv[2])).archiveExited(process.argv[3]);process.exitCode=0}catch(e){process.exitCode=1}";
 const run=()=>spawn(process.execPath,['-e',script,journalPath,JSON.stringify(f.env),id],{stdio:'ignore'}),a=run(),b=run(),results=await Promise.all([once(a,'exit'),once(b,'exit')]);
 assert.deepEqual(results.map(value=>value[0]).sort(),[0,1]);assert.equal(f.journal.readRequest(id).state,'exited');await fs.access(f.output);
}));
test('real compiler owner records its child exit after its creating host is killed', { timeout: 15000, skip:process.platform==='darwin'?false:'The secure local compiler helper requires macOS.' },()=>fixture(async f=>{
 const id=randomUUID(),entries=[];for(let i=0;i<40;i++){const dependency=path.join(f.workspace,`${String(i).padStart(2,'0')}-${'x'.repeat(160)}.ts`);await fs.writeFile(dependency,'export const value=42;');const identity=await fs.lstat(dependency,{bigint:true});entries.push([dependency,dependency,...['dev','ino','mode','size','mtimeNs','ctimeNs'].map(key=>String(identity[key]))]);}
 const manifest=JSON.stringify(entries);assert.ok(Buffer.byteLength(manifest)>8192);assert.ok(Buffer.byteLength(manifest)<=32768);f.journal.prepare(id,f.output,f.source,manifest);
 const src=path.join(f.base,'extension','src'),runtime=path.join(f.base,'extension','runtime');await fs.mkdir(src,{recursive:true});await fs.mkdir(runtime,{recursive:true});
 for(const name of ['ts-operation-journal.cjs','ts-operation-owner.cjs','ts-operation-log.cjs','ts-compile.cjs'])await fs.copyFile(new URL('./'+name,import.meta.url),path.join(src,name));
 const typescript=path.dirname(path.dirname(require.resolve('../../../services/language-service/node_modules/typescript/lib/typescript.js')));
 await fs.symlink(typescript,path.join(runtime,'typescript'),'dir');
 const app=path.join(f.base,'app'),backend=path.join(app,'lib/backend');await fs.mkdir(backend,{recursive:true});
 const helperSource=new URL('../../../runtime/ynx-workbench/native/process-tree.c',import.meta.url);
 const helper=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',fileURLToPath(helperSource),'-o',path.join(backend,'ynx-process-tree')],{encoding:'utf8'});assert.equal(helper.status,0,helper.stderr);
 const owner=path.join(src,'ts-operation-owner.cjs');
 const hostScript="const {spawn}=require('node:child_process');const c=spawn(process.execPath,[process.argv[1],process.argv[2]],{env:{...process.env,...JSON.parse(process.argv[3])},stdio:'ignore'});c.unref();process.stdout.write(String(c.pid));setInterval(()=>{},1000);";
 const host=spawn(process.execPath,['-e',hostScript,owner,id,JSON.stringify({...f.env,THEIA_APP_PROJECT_PATH:app})],{stdio:['ignore','pipe','pipe']});
 try {
  const [message]=await once(host.stdout,'data');assert.ok(Number(message.toString())>1);
  const ownerFile=path.join(f.profile,'ynx-ts-operations-v1','active','owner.json');let claimed=false;
  for(let i=0;i<300;i++){try{await fs.access(ownerFile);claimed=true;break;}catch{}await new Promise(resolve=>setTimeout(resolve,10));}
  assert.equal(claimed,true);assert.equal(f.journal.read().state,'unknown');const hostExit=once(host,'exit');host.kill('SIGKILL');await hostExit;
  let state;for(let i=0;i<300;i++){state=f.journal.read();if(state.state==='exited')break;await new Promise(resolve=>setTimeout(resolve,20));}
  assert.equal(state.state,'exited');assert.equal(state.intent.projectInputs,manifest);assert.equal(state.end.code,0);assert.equal(state.end.signal,null);assert.equal(state.end.log.status,'complete');
  const log=await require('./ts-operation-log.cjs').readOriginalCompilerLog(state.intent,{...f.env,THEIA_APP_PROJECT_PATH:app},state.end.log);assert.equal(log.status,'available');assert.match(log.text,/TypeScript 5\.9\.3/);
  let text='',shown=0;const folder={uri:{scheme:'file',fsPath:f.workspace}},recoveryApi={workspace:{isTrusted:true,workspaceFolders:[folder]},window:{showInformationMessage(){},createOutputChannel(){return{clear(){text='';},append(value){text+=value;},show(){shown++;},dispose(){}};}}};
  const recovery=require('./ts-operation-recovery.cjs').createTsOperationRecovery(recoveryApi,{...f.env,THEIA_APP_PROJECT_PATH:app});const inspected=await recovery.inspect(id);assert.equal(inspected.end.log.status,'complete');assert.equal(shown,1);assert.match(text,/TypeScript 5\.9\.3/);recovery.dispose();
  const result=spawnSync(process.execPath,[path.join(f.output,'hello.js')],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'42');
 } finally {if(host.exitCode===null&&host.signalCode===null){const exited=once(host,'exit');host.kill('SIGKILL');await exited;}}
}));
for(const kind of ['output','source','source-in-place'])test(`original owner records failed compiler exit when ${kind} changes after claim`, { timeout: 15000, skip:process.platform==='darwin'?false:'The secure local compiler helper requires macOS.' },()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);
 const src=path.join(f.base,'extension','src'),runtime=path.join(f.base,'extension','runtime');await fs.mkdir(src,{recursive:true});await fs.mkdir(runtime,{recursive:true});
 for(const name of ['ts-operation-journal.cjs','ts-operation-owner.cjs','ts-operation-log.cjs','ts-compile.cjs'])await fs.copyFile(new URL('./'+name,import.meta.url),path.join(src,name));
 await fs.symlink(path.dirname(path.dirname(require.resolve('../../../services/language-service/node_modules/typescript/lib/typescript.js'))),path.join(runtime,'typescript'),'dir');
 const app=path.join(f.base,'app'),backend=path.join(app,'lib/backend');await fs.mkdir(backend,{recursive:true});const helperSource=new URL('../../../runtime/ynx-workbench/native/process-tree.c',import.meta.url);
 const helper=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',fileURLToPath(helperSource),'-o',path.join(backend,'ynx-process-tree')],{encoding:'utf8'});assert.equal(helper.status,0,helper.stderr);
 const owner=path.join(src,'ts-operation-owner.cjs'),target=kind==='output'?f.output:f.source,original=target+'-original';
 const script="const fs=require('node:fs'),cp=require('node:child_process'),spawn=cp.spawn;let raced=false;cp.spawn=(...args)=>{if(!raced&&args[1]?.[0]?.endsWith('/ts-compile.cjs')){raced=true;if(process.argv[5]!=='source-in-place')fs.renameSync(process.argv[3],process.argv[4]);if(process.argv[5]==='output'){fs.mkdirSync(process.argv[3]);fs.writeFileSync(require('node:path').join(process.argv[3],'user-data'),'keep')}else fs.writeFileSync(process.argv[3],'replacement');}return spawn(...args)};require(process.argv[1]).main(process.argv[2]).then(r=>{if(r.code!==1)process.exitCode=2},()=>process.exitCode=3)";
 const result=spawnSync(process.execPath,['-e',script,owner,id,target,original,kind],{encoding:'utf8',env:{...process.env,...f.env,THEIA_APP_PROJECT_PATH:app},timeout:10000});assert.equal(result.status,0,result.stderr);assert.match(result.stderr,kind==='output'?/output directory changed/i:/source changed/i);
 const state=f.journal.readRequest(id);assert.equal(state.state,'exited');assert.equal(state.end.code,1);assert.equal(state.outputState,kind==='output'?'changed':'same');
 assert.equal(state.end.log.status,'complete');
 if(kind==='output'){assert.deepEqual(await fs.readdir(original),['.ynx-compiler.log']);assert.match(await fs.readFile(path.join(original,'.ynx-compiler.log'),'utf8'),/output directory changed/i);assert.equal(await fs.readFile(path.join(target,'user-data'),'utf8'),'keep');}else{assert.deepEqual(await fs.readdir(f.output),['.ynx-compiler.log']);assert.match(await fs.readFile(path.join(f.output,'.ynx-compiler.log'),'utf8'),/source changed/i);assert.equal(await fs.readFile(target,'utf8'),'replacement');if(kind==='source')assert.equal(await fs.readFile(original,'utf8'),'console.log(42);');}
}));
test('a killed original owner leaves UNKNOWN and cannot be claimed or completed again',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);
 const script="require(process.argv[1]).createTsOperationJournal(JSON.parse(process.argv[2])).claim(process.argv[3]);process.stdout.write('claimed');setInterval(()=>{},1000)";
 const owner=spawn(process.execPath,['-e',script,journalPath,JSON.stringify(f.env),id],{stdio:['ignore','pipe','pipe']});
 try {
  let output='';owner.stdout.on('data',chunk=>output+=chunk);for(let i=0;i<100&&!output.includes('claimed');i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(output,'claimed');const exited=once(owner,'exit');owner.kill('SIGKILL');await exited;
  assert.equal(f.journal.read().state,'unknown');assert.throws(()=>f.journal.claim(id),/EEXIST/);assert.throws(()=>f.journal.recordObservedExit(id,'f'.repeat(64),0,null),/not the original process/);await fs.access(f.output);
 } finally {if(owner.exitCode===null&&owner.signalCode===null){const exited=once(owner,'exit');owner.kill('SIGKILL');await exited;}}
}));
test('partial, altered and unsafe records remain blocked without changing original data',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);const active=path.join(f.profile,'ynx-ts-operations-v1','active');
 await fs.writeFile(path.join(active,'end.json'),'{bad',{mode:0o600});assert.equal(f.journal.read().state,'unknown');
 assert.throws(()=>f.journal.prepare(randomUUID(),f.output,f.source),/unresolved/);assert.equal(await fs.readFile(path.join(active,'end.json'),'utf8'),'{bad');await fs.access(f.output);
}));
test('a malformed compiler log status cannot be presented as a confirmed exit',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);const owner=f.journal.claim(id);f.journal.recordObservedExit(id,owner.capability,0,null,{status:'unavailable'});
 const end=path.join(f.profile,'ynx-ts-operations-v1','active','end.json'),record=JSON.parse(await fs.readFile(end,'utf8'));record.log.status='unexpected';await fs.writeFile(end,JSON.stringify(record));
 assert.equal(f.journal.readRequest(id).state,'unknown');await fs.access(f.output);
}));
test('a damaged unidentifiable active record cannot prove another request absent',{skip:posixOnly},()=>fixture(async f=>{
 const directory=path.join(f.profile,'ynx-ts-operations-v1','active');await fs.mkdir(directory,{recursive:true,mode:0o700});
 await fs.writeFile(path.join(directory,'intent.json'),'{bad',{mode:0o600});assert.deepEqual(f.journal.readRequest(randomUUID()),{state:'unknown'});
}));
test('readback reports replacement of the original output without deleting either directory',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);assert.equal(f.journal.read().outputState,'same');
 const previous=f.output+'-retained';await fs.rename(f.output,previous);await fs.mkdir(f.output,{mode:0o700});
 assert.equal(f.journal.read().outputState,'changed');assert.throws(()=>f.journal.claim(id),/changed/);await fs.access(previous);await fs.access(f.output);
}));
test('output replacement after observed exit cannot archive or remove either directory',{skip:posixOnly},()=>fixture(async f=>{
 const id=randomUUID();f.journal.prepare(id,f.output,f.source);const owner=f.journal.claim(id);f.journal.recordObservedExit(id,owner.capability,0,null);
 const original=f.output+'-retained';await fs.rename(f.output,original);await fs.mkdir(f.output,{mode:0o700});
 assert.equal(f.journal.readRequest(id).outputState,'changed');assert.throws(()=>f.journal.archiveExited(id),/unresolved/);assert.equal(f.journal.readRequest(id).state,'exited');await fs.access(original);await fs.access(f.output);
}));
test('original project binding, output identity and private profile are required',{skip:posixOnly},()=>fixture(async f=>{
 assert.throws(()=>createTsOperationJournal({...f.env,YNX_LOCAL_PROJECT_ID:randomUUID()}).prepare(randomUUID(),f.output,f.source),/binding/);
 const outside=path.join(f.base,'outside');await fs.mkdir(outside);assert.throws(()=>f.journal.prepare(randomUUID(),outside,f.source),/identity/);
 await fs.chmod(f.profile,0o755);assert.throws(()=>f.journal.read(),/Unsafe/);await fs.chmod(f.profile,0o700);
}));
