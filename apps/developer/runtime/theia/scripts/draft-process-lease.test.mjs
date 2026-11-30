import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, realpath, symlink, writeFile, rm } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { withDraftProcessLease } = require('../../ynx-workbench/lib/draft-process-lease');
const { DraftRecoveryStore } = require('../../ynx-workbench/lib/draft-store');
test('a cross-process newer draft remains intact through a stale removal and later edit',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const root=await realpath(await mkdtemp('/private/tmp/ynx-draft-rpc-cross-process-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),helper=join(root,'helper'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'saved file');
 const source=fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c',import.meta.url)),built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',source,'-o',helper],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
 const store=new DraftRecoveryStore({workspace,profile,processLease:(directory,task)=>withDraftProcessLease(directory,task,helper)}),entry={uri:pathToFileURL(file).toString(),text:'original draft',baseHash:null},receipt=await store.upsertSnapshot(entry,null);
 const storeFile=fileURLToPath(new URL('../../ynx-workbench/lib/draft-store.js',import.meta.url)),leaseFile=fileURLToPath(new URL('../../ynx-workbench/lib/draft-process-lease.js',import.meta.url));
 const code="const {DraftRecoveryStore}=require(process.argv[1]),{withDraftProcessLease}=require(process.argv[2]);const [workspace,profile,helper,json]=process.argv.slice(3),entry=JSON.parse(json);new DraftRecoveryStore({workspace,profile,processLease:(d,t)=>withDraftProcessLease(d,t,helper)}).upsertSnapshot({...entry,text:'newer draft'},{entry,generation:1}).catch(e=>{console.error(e);process.exitCode=1});";
 const child=spawnSync(process.execPath,['-e',code,storeFile,leaseFile,workspace,profile,helper,JSON.stringify(entry)],{encoding:'utf8',timeout:10000});assert.equal(child.status,0,child.stderr);
 const vm=await import('node:vm'),rpcModule={exports:{}},frontend={exports:{}};
 vm.runInNewContext(await readFile(new URL('../../ynx-workbench/lib/draft-recovery-rpc.js',import.meta.url),'utf8'),{module:rpcModule,require});
 vm.runInNewContext(await readFile(new URL('../../ynx-workbench/lib/draft-recovery.js',import.meta.url),'utf8'),{module:frontend,require:name=>name==='./draft-recovery-rpc'?rpcModule.exports:require(name),setTimeout,clearTimeout,Date});
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder'),factory=new RpcProxyFactory(rpcModule.exports.createDraftApi(store));let removals=0,checkpoints=0;
 const call=method=>(...args)=>{if(method==='removeSnapshot')removals++;else checkpoints++;return Promise.resolve(factory.onRequest(method,...args)).catch(error=>{throw factory.deserializeError(Error('remote request'),defaultMsgPack.decode(defaultMsgPack.encode(error)));});};
 const document={dirty:false,version:1,text:'original draft',getText(){return this.text;}},record={document,baseline:Promise.resolve({hash:null})};
 const recovery=new frontend.exports.DraftRecoveryContribution({all:[]},{removeSnapshot:call('removeSnapshot'),upsertSnapshot:call('upsertSnapshot')},{warn(){}},{});
 recovery.tracked.set(entry.uri,record);recovery.snapshots.set(entry.uri,{entry,generation:receipt.generation});recovery.removeClean(entry.uri);await recovery.serial;
 assert.equal(recovery.prewriteErrors.has(entry.uri),true);assert.equal(rpcModule.exports.isConflictError(recovery.errors.get(entry.uri)),true);
 document.dirty=true;document.version++;document.text='later unsaved edit';recovery.checkpoint(entry.uri,record);await recovery.serial;
 assert.equal(removals,1);assert.equal(checkpoints,1);assert.equal(recovery.prewriteErrors.has(entry.uri),true);
 assert.equal((await store.list()).entries[0].text,'newer draft');assert.equal(document.text,'later unsaved edit');assert.equal(await readFile(file,'utf8'),'saved file');
});
test('a cross-process conflict retains an independent view snapshot without replaying retirement',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const root=await realpath(await mkdtemp('/private/tmp/ynx-draft-independent-cross-process-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),helper=join(root,'helper'),file=join(workspace,'existing.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'saved file');
 const source=fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c',import.meta.url)),built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',source,'-o',helper],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
 const store=new DraftRecoveryStore({workspace,profile,processLease:(directory,task)=>withDraftProcessLease(directory,task,helper)}),entry={uri:'untitled:existing-recovery-snapshot',text:'old independent view',baseHash:null},receipt=await store.upsertSnapshot(entry,null);
 const storeFile=fileURLToPath(new URL('../../ynx-workbench/lib/draft-store.js',import.meta.url)),leaseFile=fileURLToPath(new URL('../../ynx-workbench/lib/draft-process-lease.js',import.meta.url));
 const code="const {DraftRecoveryStore}=require(process.argv[1]),{withDraftProcessLease}=require(process.argv[2]);const [workspace,profile,helper,json]=process.argv.slice(3),entry=JSON.parse(json);new DraftRecoveryStore({workspace,profile,processLease:(d,t)=>withDraftProcessLease(d,t,helper)}).upsertSnapshot({...entry,text:'newer independent view'},{entry,generation:1}).catch(e=>{console.error(e);process.exitCode=1});";
 const child=spawnSync(process.execPath,['-e',code,storeFile,leaseFile,workspace,profile,helper,JSON.stringify(entry)],{encoding:'utf8',timeout:10000});assert.equal(child.status,0,child.stderr);
 const vm=await import('node:vm'),rpcModule={exports:{}},frontend={exports:{}};
 vm.runInNewContext(await readFile(new URL('../../ynx-workbench/lib/draft-recovery-rpc.js',import.meta.url),'utf8'),{module:rpcModule,require});
 vm.runInNewContext(await readFile(new URL('../../ynx-workbench/lib/draft-recovery.js',import.meta.url),'utf8'),{module:frontend,require:name=>name==='./draft-recovery-rpc'?rpcModule.exports:require(name),setTimeout,clearTimeout,Date});
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder'),factory=new RpcProxyFactory(rpcModule.exports.createDraftApi(store));let removals=0,checkpoints=0;
 const call=method=>(...args)=>{if(method==='removeSnapshot')removals++;else checkpoints++;return Promise.resolve(factory.onRequest(method,...args)).catch(error=>{throw factory.deserializeError(Error('remote request'),defaultMsgPack.decode(defaultMsgPack.encode(error)));});};
 const document={dirty:false,version:1,text:entry.text,getText(){return this.text;}},widget={isDisposed:false,editor:{document}},monitor={uri:entry.uri,document,live:true,widgets:new Set([widget]),confirmed:{version:1,text:entry.text}};
 const recovery=new frontend.exports.DraftRecoveryContribution({all:[]},{removeSnapshot:call('removeSnapshot'),upsertSnapshot:call('upsertSnapshot')},{warn(){}},{});recovery.snapshots.set(entry.uri,{entry,generation:receipt.generation});
 recovery.retireSeparate(monitor);await recovery.serial;assert.equal(recovery.prewriteErrors.has(entry.uri),true);assert.equal(rpcModule.exports.isConflictError(recovery.errors.get(entry.uri)),true);
 recovery.retireSeparate(monitor);await recovery.serial;assert.equal(removals,1);
 document.dirty=true;document.version++;document.text='later independent edit';recovery.checkpointSeparate(monitor);await recovery.serial;
 assert.equal(checkpoints,1);assert.equal(recovery.prewriteErrors.has(entry.uri),true);assert.equal((await store.list()).entries[0].text,'newer independent view');assert.equal(document.text,'later independent edit');assert.equal(await readFile(file,'utf8'),'saved file');
});
test('independent backend cannot overwrite a newer draft using an old receipt',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const root=await realpath(await mkdtemp('/private/tmp/ynx-draft-cas-process-'));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile'),helper=join(root,'helper');await mkdir(workspace);await mkdir(profile);
 const source=fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c',import.meta.url)),built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',source,'-o',helper],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
 const store=new DraftRecoveryStore({workspace,profile,processLease:(directory,task)=>withDraftProcessLease(directory,task,helper)}),entry={uri:'untitled:shared',text:'original',baseHash:null},receipt=await store.upsertSnapshot(entry,null);
 const storeFile=fileURLToPath(new URL('../../ynx-workbench/lib/draft-store.js',import.meta.url)),leaseFile=fileURLToPath(new URL('../../ynx-workbench/lib/draft-process-lease.js',import.meta.url));
 const code="const {DraftRecoveryStore}=require(process.argv[1]),{withDraftProcessLease}=require(process.argv[2]);const [workspace,profile,helper]=process.argv.slice(3);new DraftRecoveryStore({workspace,profile,processLease:(d,t)=>withDraftProcessLease(d,t,helper)}).upsertSnapshot({uri:'untitled:shared',text:'newer',baseHash:null},{entry:{uri:'untitled:shared',text:'original',baseHash:null},generation:1}).catch(e=>{console.error(e);process.exitCode=1});";
 const child=spawnSync(process.execPath,['-e',code,storeFile,leaseFile,workspace,profile,helper],{encoding:'utf8'});assert.equal(child.status,0,child.stderr);
 await assert.rejects(store.upsertSnapshot({...entry,text:'stale'},{entry,generation:receipt.generation}),{code:'RECOVERY_STALE'});assert.equal((await store.list()).entries[0].text,'newer');
});
test('another backend cannot retire a newer independently committed draft',{skip:process.platform!=='darwin',timeout:30000},async()=>{
 const root=await realpath(await mkdtemp('/private/tmp/ynx-draft-remove-owner-')),workspace=join(root,'workspace'),profile=join(root,'profile'),helper=join(root,'helper');await mkdir(workspace);await mkdir(profile);
 const source=fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c',import.meta.url)),built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',source,'-o',helper],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
 const store=new DraftRecoveryStore({workspace,profile,processLease:(directory,task)=>withDraftProcessLease(directory,task,helper)}),entry={uri:'untitled:shared',text:'draft',baseHash:null},receipt=await store.upsert(entry);
 const storeFile=fileURLToPath(new URL('../../ynx-workbench/lib/draft-store.js',import.meta.url)),leaseFile=fileURLToPath(new URL('../../ynx-workbench/lib/draft-process-lease.js',import.meta.url));
 const code="const {DraftRecoveryStore}=require(process.argv[1]),{withDraftProcessLease}=require(process.argv[2]);const [workspace,profile,helper]=process.argv.slice(3);new DraftRecoveryStore({workspace,profile,processLease:(directory,task)=>withDraftProcessLease(directory,task,helper)}).upsert({uri:'untitled:shared',text:'draft',baseHash:null}).then(()=>{},e=>{console.error(e);process.exitCode=1});";
 const child=spawnSync(process.execPath,['-e',code,storeFile,leaseFile,workspace,profile,helper],{encoding:'utf8'});assert.equal(child.status,0,child.stderr);
 await assert.rejects(store.remove(entry.uri,{entry,generation:receipt.generation}),{code:'RECOVERY_STALE'});assert.deepEqual((await store.list()).entries,[entry]);const latest=await store.list();await store.remove(entry.uri,{entry,generation:latest.generation});assert.deepEqual((await store.list()).entries,[]);
});
test('atomic relocation waits for an independently held real draft lease',{skip:process.platform!=='darwin',timeout:30000},async()=>{
 const root=await realpath(await mkdtemp('/private/tmp/ynx-relocate-lease-')),workspace=join(root,'workspace'),profile=join(root,'profile'),helper=join(root,'helper');await mkdir(workspace);await mkdir(profile);
 const source=fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c',import.meta.url)),built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',source,'-o',helper],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
 const file=join(workspace,'main.js');await writeFile(file,'original');const uri=require('node:url').pathToFileURL(file).toString(),store=new DraftRecoveryStore({workspace,profile,processLease:(dir,task)=>withDraftProcessLease(dir,task,helper)}),expected={uri,text:'unsaved',baseHash:(await store.getBaseline(uri,'original')).hash},copy={uri:'untitled:Recovered-lease',text:'unsaved',baseHash:null};await store.upsert(expected);
 const leasePath=fileURLToPath(new URL('../../ynx-workbench/lib/draft-process-lease.js',import.meta.url)),directory=join(profile,'ynx-draft-recovery-v1'),code="const {withDraftProcessLease}=require(process.argv[1]);withDraftProcessLease(process.argv[2],()=>new Promise(r=>{process.send('locked');process.once('message',r)}),process.argv[3]).then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});";
 const child=spawn(process.execPath,['-e',code,leasePath,directory,helper],{stdio:['ignore','ignore','pipe','ipc']}),exited=new Promise(resolve=>child.once('exit',resolve));
 try{assert.equal(await new Promise((resolve,reject)=>{child.once('message',resolve);child.once('error',reject);}), 'locked');await assert.rejects(store.relocate(uri,expected,copy,1),{code:'RECOVERY_BUSY'});assert.equal((await store.list()).status,'unavailable');child.send('release');assert.equal(await exited,0);assert.deepEqual((await store.list()).entries,[expected]);await store.relocate(uri,expected,copy,1);assert.deepEqual((await store.list()).entries,[copy]);assert.equal(await readFile(file,'utf8'),'original');}
 finally{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await exited;}}
});

test('a missing helper or replaced lock cannot authorize a draft mutation',async()=>{
 const dir=await realpath(await mkdtemp('/private/tmp/ynx-draft-lease-invalid-')),outside=join(dir,'outside'),lock=join(dir,'.commit.lock');let calls=0;
 await assert.rejects(withDraftProcessLease(dir,()=>{calls++;},undefined),/unavailable/);
 await writeFile(outside,'original');await symlink(outside,lock);
 await assert.rejects(withDraftProcessLease(dir,()=>{calls++;},'/nonexistent/helper'));
 assert.equal(calls,0);assert.equal(await readFile(outside,'utf8'),'original');
});
test('draft mutation and lease-close failures retain both original causes',async()=>{
 const fs=require('node:fs/promises'),originalOpen=fs.open,dir=await realpath(await mkdtemp('/private/tmp/ynx-draft-lease-close-'));
 const mutation=Error('original draft mutation failed'),closing=Error('original lease close unknown');
 fs.open=async(...args)=>{const file=await originalOpen(...args),close=file.close.bind(file);file.close=async()=>{await close();throw closing;};return file;};
 try{
  for(const original of [mutation,undefined])await assert.rejects(withDraftProcessLease(dir,async()=>{throw original;},'/usr/bin/true'),error=>error instanceof AggregateError&&error.cause===original&&error.errors[0]===original&&error.errors[1]===closing);
  await assert.rejects(withDraftProcessLease(dir,async()=>true,'/usr/bin/true'),error=>error===closing);
 }
 finally{fs.open=originalOpen;}
});
test('saved draft retries after a real independent backend releases its lease',{skip:process.platform!=='darwin',timeout:30000},async()=>{
 const root=await realpath(await mkdtemp('/private/tmp/ynx-draft-busy-save-')),workspace=join(root,'workspace'),profile=join(root,'profile'),helper=join(root,'helper');
 await mkdir(workspace);await mkdir(profile);const source=fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c',import.meta.url));
 const built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',source,'-o',helper],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
 const store=new DraftRecoveryStore({workspace,profile,processLease:(dir,task)=>withDraftProcessLease(dir,task,helper)}),vm=await import('node:vm'),rpc={exports:{}},frontend={exports:{}};let dirtyChanged;
 vm.runInNewContext(await readFile(new URL('../../ynx-workbench/lib/draft-recovery-rpc.js',import.meta.url),'utf8'),{module:rpc,require});
 vm.runInNewContext(await readFile(new URL('../../ynx-workbench/lib/draft-recovery.js',import.meta.url),'utf8'),{module:frontend,require:name=>name==='./draft-recovery-rpc'?rpc.exports:require(name),setTimeout,clearTimeout,Date});
 const {DraftRecoveryContribution}=frontend.exports;
 const document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'untitled:Draft-Real-Lock'}),onDispose(){}};
 const service={list:store.list.bind(store),getBaseline:store.getBaseline.bind(store),upsertSnapshot:store.upsertSnapshot.bind(store),removeSnapshot:store.remove.bind(store)};
 const recovery=new DraftRecoveryContribution({all:[widget]},service,{warn(){}},{});recovery.track(widget);await recovery.flush();assert.equal((await store.list()).entries.length,1);
 const leasePath=fileURLToPath(new URL('../../ynx-workbench/lib/draft-process-lease.js',import.meta.url)),dir=join(profile,'ynx-draft-recovery-v1');
 const code=`const {withDraftProcessLease}=require(process.argv[1]);withDraftProcessLease(process.argv[2],async()=>{process.send('locked');await new Promise(resolve=>process.once('message',resolve));},process.argv[3]).then(()=>process.disconnect(),e=>{console.error(e);process.exitCode=1;process.disconnect();});`;
 const holder=spawn(process.execPath,['-e',code,leasePath,dir,helper],{stdio:['ignore','ignore','inherit','ipc']}),exited=new Promise(resolve=>holder.once('exit',resolve));
 try{assert.equal(await new Promise((resolve,reject)=>{holder.once('message',resolve);holder.once('error',reject);}), 'locked');document.dirty=false;dirtyChanged();await recovery.serial;
  assert.equal(recovery.errors.get('untitled:Draft-Real-Lock')?.code,'RECOVERY_BUSY');holder.send('release');await exited;await recovery.flush();assert.deepEqual((await store.list()).entries,[]);
  const secondHolder=spawn(process.execPath,['-e',code,leasePath,dir,helper],{stdio:['ignore','ignore','inherit','ipc']}),secondExit=new Promise(resolve=>secondHolder.once('exit',resolve));
  try{
   assert.equal(await new Promise((resolve,reject)=>{secondHolder.once('message',resolve);secondHolder.once('error',reject);}), 'locked');let close;
   const secondDocument={dirty:true,version:1,getText:()=> 'captured unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
   const second={editor:{document:secondDocument},getResourceUri:()=>({toString:()=> 'untitled:Draft-Closed-Lock'}),onDispose(fn){close=fn;}};
   recovery.editors.all=[widget,second];recovery.track(second);close();await recovery.serial;assert.equal(recovery.errors.get('untitled:Draft-Closed-Lock')?.code,'RECOVERY_BUSY');
   const reopenedDocument={dirty:false,version:1,getText:()=> 'captured unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
   const reopened={editor:{document:reopenedDocument},getResourceUri:()=>({toString:()=> 'untitled:Draft-Closed-Lock'}),onDispose(){}};
   recovery.editors.all=[widget,reopened];recovery.track(reopened);secondHolder.send('release');await secondExit;await recovery.flush();assert.deepEqual((await store.list()).entries.map(entry=>entry.text),['captured unsaved']);
  }finally{if(secondHolder.exitCode===null&&secondHolder.signalCode===null){secondHolder.kill('SIGKILL');await secondExit;}}
  const thirdHolder=spawn(process.execPath,['-e',code,leasePath,dir,helper],{stdio:['ignore','ignore','inherit','ipc']}),thirdExit=new Promise(resolve=>thirdHolder.once('exit',resolve));
  try{
   assert.equal(await new Promise((resolve,reject)=>{thirdHolder.once('message',resolve);thirdHolder.once('error',reject);}), 'locked');let close;
   const oldDocument={dirty:true,version:1,getText:()=> 'old conflict',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
   const conflictUri='untitled:Draft-Conflict-Lock',oldWidget={editor:{document:oldDocument},getResourceUri:()=>({toString:()=>conflictUri}),onDispose(fn){close=fn;}};
   recovery.editors.all=[widget,oldWidget];recovery.track(oldWidget);close();await recovery.serial;assert.equal(recovery.errors.get(conflictUri)?.code,'RECOVERY_BUSY');thirdHolder.send('release');await thirdExit;
   const currentDocument={dirty:true,version:2,getText:()=> 'new conflict',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
   const currentWidget={editor:{document:currentDocument},getResourceUri:()=>({toString:()=>conflictUri}),onDispose(){}};
   recovery.editors.all=[widget,currentWidget];recovery.editors.open=async uri=>{const document={dirty:false,text:'',getText(){return this.text;},applySnapshot(value){this.text=value.value;this.dirty=true;}};return{editor:{document},getResourceUri:()=>uri};};
   recovery.track(currentWidget);await recovery.flush();const texts=(await store.list()).entries.map(entry=>entry.text).sort();assert.deepEqual(texts,['captured unsaved','new conflict','old conflict']);
  }finally{if(thirdHolder.exitCode===null&&thirdHolder.signalCode===null){thirdHolder.kill('SIGKILL');await thirdExit;}}
 }finally{if(holder.exitCode===null&&holder.signalCode===null){holder.kill('SIGKILL');await exited;}}
});

test('real macOS flock spans the original transaction across independent backends and releases on process death', { skip: process.platform !== 'darwin' }, async () => {
 const root = await realpath(await mkdtemp('/private/tmp/ynx-draft-lease-')), workspace = join(root,'workspace'), profile = join(root,'profile'), helper = join(root,'helper');
 await mkdir(workspace); await mkdir(profile);
 const source=fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c',import.meta.url));
 const compiled=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',source,'-o',helper],{encoding:'utf8'});
 assert.equal(compiled.status,0,compiled.stderr);
 const storePath=fileURLToPath(new URL('../../ynx-workbench/lib/draft-store.js',import.meta.url)), leasePath=fileURLToPath(new URL('../../ynx-workbench/lib/draft-process-lease.js',import.meta.url));
 const childCode=`const {DraftRecoveryStore}=require(process.argv[1]),{withDraftProcessLease}=require(process.argv[2]);const [workspace,profile,helper]=process.argv.slice(3);const store=new DraftRecoveryStore({workspace,profile,processLease:(d,task)=>withDraftProcessLease(d,async()=>{process.send('locked');await new Promise(resolve=>process.once('message',resolve));return task()},helper)});store.upsert({uri:'untitled:first',text:'first',baseHash:null}).then(()=>{process.send('saved');process.disconnect()},e=>{process.send(String(e));process.exitCode=1;process.disconnect()});`;
 const child=spawn(process.execPath,['-e',childCode,storePath,leasePath,workspace,profile,helper],{stdio:['ignore','ignore','inherit','ipc']});
 const exited=new Promise(resolve=>child.once('exit',resolve));
 try {
  const message=await new Promise((resolve,reject)=>{child.once('message',resolve);child.once('error',reject);});assert.equal(message,'locked');
  const store=new DraftRecoveryStore({workspace,profile,processLease:(dir,task)=>withDraftProcessLease(dir,task,helper)});
  await assert.rejects(store.upsert({uri:'untitled:second',text:'second',baseHash:null}),{code:'RECOVERY_BUSY'});
  const blockedRead=await store.list();assert.equal(blockedRead.status,'unavailable');assert.match(blockedRead.warning,/in use/);assert.deepEqual(blockedRead.entries,[]);
  const saved=new Promise(resolve=>child.once('message',resolve));child.send('continue');assert.equal(await saved,'saved');await exited;
  await store.upsert({uri:'untitled:second',text:'second',baseHash:null});
  const reopened=new DraftRecoveryStore({workspace,profile});assert.deepEqual((await reopened.list()).entries.map(entry=>entry.text).sort(),['first','second']);
  assert.ok(await readFile(join(profile,'ynx-draft-recovery-v1','b.json')));
  const holder=spawn(process.execPath,['-e',childCode,storePath,leasePath,workspace,profile,helper],{stdio:['ignore','ignore','inherit','ipc']});
  const holderExit=new Promise(resolve=>holder.once('exit',resolve));
  try { assert.equal(await new Promise(resolve=>holder.once('message',resolve)),'locked'); holder.kill('SIGKILL'); await holderExit; }
  finally { if(holder.exitCode===null && holder.signalCode===null){holder.kill('SIGKILL');await holderExit;} }
  await store.upsert({uri:'untitled:third',text:'third',baseHash:null});
  assert.deepEqual((await reopened.list()).entries.map(entry=>entry.text).sort(),['first','second','third']);
  // Exercise the real native helper from a separately sandboxed Node process
  // using the deny-network and explicit private-write structure of isolated QA.
  const escape=value=>value.replaceAll('\\','\\\\').replaceAll('"','\\"');
  const policy=`(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath "${escape(root)}"))(allow file-write* (subpath "/dev"))`;
  const sandboxCode=`const {DraftRecoveryStore}=require(process.argv[1]),{withDraftProcessLease}=require(process.argv[2]);const [workspace,profile,helper]=process.argv.slice(3);new DraftRecoveryStore({workspace,profile,processLease:(dir,task)=>withDraftProcessLease(dir,task,helper)}).upsert({uri:'untitled:sandbox',text:'sandbox',baseHash:null}).then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});`;
  const sandbox=spawnSync('/usr/bin/sandbox-exec',['-p',policy,process.execPath,'-e',sandboxCode,storePath,leasePath,workspace,profile,helper],{encoding:'utf8',timeout:10000});
  assert.equal(sandbox.status,0,sandbox.stderr||String(sandbox.error));
  assert.ok((await reopened.list()).entries.some(entry=>entry.text==='sandbox'));
  const dir=join(profile,'ynx-draft-recovery-v1');
  const interruptedCode=`const fs=require('node:fs/promises'),open=fs.open;fs.open=async(...args)=>{const file=await open(...args);if(String(args[0]).includes('/.pending-')){const sync=file.sync.bind(file);file.sync=async()=>{await sync();process.send('persisted-pending');await new Promise(()=>{});}}return file;};const {DraftRecoveryStore}=require(process.argv[1]),{withDraftProcessLease}=require(process.argv[2]);const [workspace,profile,helper]=process.argv.slice(3);new DraftRecoveryStore({workspace,profile,processLease:(dir,task)=>withDraftProcessLease(dir,task,helper)}).upsert({uri:'untitled:interrupted',text:'retained',baseHash:null}).catch(e=>{process.send(String(e));process.exitCode=1});`;
  const interrupted=spawn(process.execPath,['-e',interruptedCode,storePath,leasePath,workspace,profile,helper],{stdio:['ignore','ignore','inherit','ipc']});
  const interruptedExit=new Promise(resolve=>interrupted.once('exit',resolve));
  try { assert.equal(await new Promise(resolve=>interrupted.once('message',resolve)),'persisted-pending');interrupted.kill('SIGKILL');await interruptedExit; }
  finally { if(interrupted.exitCode===null && interrupted.signalCode===null){interrupted.kill('SIGKILL');await interruptedExit;} }
  const pendingNames=(await readdir(dir)).filter(name=>name.startsWith('.pending-'));assert.equal(pendingNames.length,1);
  const pending=join(dir,pendingNames[0]),before=await readFile(pending);assert.equal(JSON.parse(before).data.entries.at(-1).text,'retained');
  await assert.rejects(store.upsert({uri:'untitled:fourth',text:'fourth',baseHash:null}),{code:'RECOVERY_DAMAGED'});
  assert.deepEqual(await readFile(pending),before);
 } finally { if(child.exitCode===null && child.signalCode===null){child.kill('SIGKILL');await exited;} }
});
