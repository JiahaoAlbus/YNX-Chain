import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,mkdir,readFile,writeFile,realpath,rename,rm,symlink,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
const require=createRequire(import.meta.url);
const {LocalWorkbenchStorageStore,MAX_VALUE}=require('../../ynx-workbench/lib/local-workbench-storage-store');
const {LocalWorkbenchStorage}=require('../../ynx-workbench/lib/local-workbench-storage');
async function fixture(task){const root=await realpath(await mkdtemp('/private/tmp/ynx-local-ui-store-'));try{const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});const projectId='12345678-1234-1234-1234-123456789abc';await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,THEIA_CONFIG_DIR:profile,YNX_LOCAL_PROJECT_ID:projectId};await task({root,workspace,profile,env,store:new LocalWorkbenchStorageStore(env)});}finally{await rm(root,{recursive:true,force:true});}}
test('failed native layout serialization preserves the real project archive and a retry persists both perspectives',async()=>fixture(async({store,profile,env})=>{
 await store.setData('layout',{tabs:['original.cpp']});await store.setData('perspective-layouts',{prior:'retained'});
 const archive=join(profile,'ynx-workbench-ui-v1.json'),before=await readFile(archive),messages=[];
 const target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>messages.push(value)}}}},storage=new LocalWorkbenchStorage({},store,{error:assert.fail},target);
 const source=await readFile(require.resolve('@theia/core/lib/browser/shell/shell-layout-restorer'),'utf8');
 const part=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start))).trim();
 const methods=vm.runInNewContext('({'+part('    storeLayout(app) {','    storePerspectiveLayouts(app) {')+','+part('    storePerspectiveLayouts(app) {','    async restoreLayout(app) {')+'})',{exports:{PERSPECTIVE_LAYOUTS_STORAGE_KEY:'perspective-layouts'}});
 let broken=true;const layout={...methods,shouldStoreLayout:true,storageKey:'layout',storageService:storage,logger:{info(){},warn(){},error(){}},
  perspectiveService:{defaultPerspectiveId:'default',getActivePerspectiveId:()=> 'default',getSavedPerspectiveIds:()=>['default','other'],getSavedLayout:()=>({tab:'other.cpp'})},
  deflate(value){if(broken && value.tab==='other.cpp')throw Error('original widget state unavailable');return JSON.stringify(value);}};
 const nativeModule={exports:{}};vm.runInNewContext(await readFile(new URL('../../ynx-workbench/lib/native-window-close.js',import.meta.url),'utf8'),{module:nativeModule,require,setTimeout,clearTimeout});
 const close=new nativeModule.exports.NativeWindowClose({isSafeToShutDown:async()=>true},target,layout,storage);
 try{close.onStart({shell:{getLayoutData:()=>({tab:'active.cpp'})}});close.onDidInitializeLayout();assert.equal(await target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),false);
  assert.deepEqual(await readFile(archive),before);broken=false;assert.equal(await target.__ynxLocalWorkbenchClose('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),true);
  const restored=await new LocalWorkbenchStorageStore(env).getData('perspective-layouts');assert.equal(restored.found,true);assert.equal(JSON.parse(restored.value.layouts.default).tab,'active.cpp');assert.equal(JSON.parse(restored.value.layouts.other).tab,'other.cpp');
 }finally{close.onStop();}
}));
test('live project layout refuses a replacement workspace at the original path',async()=>fixture(async({store,workspace,profile})=>{
 await store.setData('layout',{tabs:['original.cpp']});const archive=join(profile,'ynx-workbench-ui-v1.json'),before=await readFile(archive),original=workspace+'-original';await rename(workspace,original);await mkdir(workspace,{mode:0o700});
 await assert.rejects(store.getData('layout'),/directory.*changed/i);await assert.rejects(store.setData('layout',{tabs:['replacement.cpp']}),/directory.*changed/i);assert.deepEqual(await readFile(archive),before);
 await rm(workspace,{recursive:true});await rename(original,workspace);assert.deepEqual(await store.getData('layout'),{found:true,value:{tabs:['original.cpp']}});
}));
test('new project layout refuses a replacement workspace after backend restart',async()=>fixture(async({store,env,workspace,profile})=>{
 await store.setData('layout',{tabs:['original.cpp']});await store.setData('layout',{tabs:['original.cpp']});const archive=join(profile,'ynx-workbench-ui-v1.json'),before=await readFile(archive),original=workspace+'-original';assert.ok(JSON.parse(before).data.workspaceIdentity);await rename(workspace,original);await mkdir(workspace,{mode:0o700});
 const restarted=new LocalWorkbenchStorageStore(env);await assert.rejects(restarted.getData('layout'),/workspace identity/i);await assert.rejects(restarted.setData('layout',{tabs:['replacement.cpp']}),/workspace identity/i);assert.deepEqual(await readFile(archive),before);
 await rm(workspace,{recursive:true});await rename(original,workspace);assert.deepEqual(await new LocalWorkbenchStorageStore(env).getData('layout'),{found:true,value:{tabs:['original.cpp']}});
}));
test('legacy project layout remains readable without assigning unproved workspace identity',async()=>fixture(async({env,workspace,profile})=>{
 const data={schemaVersion:1,projectId:env.YNX_LOCAL_PROJECT_ID,workspace,entries:{layout:{tabs:['legacy.cpp']}}},file=join(profile,'ynx-workbench-ui-v1.json');await writeFile(file,JSON.stringify({data,sha256:createHash('sha256').update(JSON.stringify(data)).digest('hex')}),{mode:0o600});
 const store=new LocalWorkbenchStorageStore(env);assert.deepEqual(await store.getData('layout'),{found:true,value:{tabs:['legacy.cpp']}});await store.setData('layout',{tabs:['edited.cpp']});assert.equal(JSON.parse(await readFile(file,'utf8')).data.workspaceIdentity,undefined);
}));
test('live project layout refuses a replacement profile with copied binding and layout',async()=>fixture(async({store,profile})=>{
 await store.setData('layout',{tabs:['original.cpp']});const archive=join(profile,'ynx-workbench-ui-v1.json'),before=await readFile(archive),binding=await readFile(join(profile,'ynx-local-project.json')),original=profile+'-original';await rename(profile,original);await mkdir(profile,{mode:0o700});
 await writeFile(join(profile,'ynx-local-project.json'),binding,{mode:0o600});await writeFile(archive,before,{mode:0o600});
 await assert.rejects(store.getData('layout'),/directory.*changed/i);await assert.rejects(store.setData('layout',{tabs:['replacement.cpp']}),/directory.*changed/i);assert.deepEqual(await readFile(archive),before);assert.deepEqual(await readFile(join(original,'ynx-workbench-ui-v1.json')),before);
 await rm(profile,{recursive:true});await rename(original,profile);assert.deepEqual(await store.getData('layout'),{found:true,value:{tabs:['original.cpp']}});
}));
test('real profile UI state survives fresh store and workspace prefix; atomic file private',async()=>fixture(async({store,env,profile,workspace})=>{
 await Promise.all([store.setData('layout',{tabs:['file:///test.sol']}),store.setData(pathToFileURL(workspace).href+':perspective-layouts',{main:{widgets:[]}})]);await store.flush();
 const reopened=new LocalWorkbenchStorageStore(env);assert.deepEqual(await reopened.getData('layout'),{found:true,value:{tabs:['file:///test.sol']}});assert.equal((await lstat(join(profile,'ynx-workbench-ui-v1.json'))).mode&0o777,0o600);
 await reopened.setData('layout',null,true);assert.deepEqual(await reopened.getData('layout'),{found:false});
}));
test('frontend layout API round-trips through Theia RPC into bound project storage across reopen',async()=>fixture(async({store,env,workspace,root})=>{
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder');
 const roundTrip=value=>defaultMsgPack.decode(defaultMsgPack.encode(value));let fallbacks=0;
 const fallback={async getData(){fallbacks++;throw Error('unexpected browser storage');},async setData(){fallbacks++;throw Error('unexpected browser storage');}};
 const target={webkit:{messageHandlers:{ynxLocalWorkbench:{}}}},messages={error(){throw Error('unexpected error');}};
 const adapterFor=backend=>{const rpc=new RpcProxyFactory({getData:key=>backend.getData(key),setData:(key,value,remove)=>backend.setData(key,value,remove),flush:()=>backend.flush()});const call=method=>(...args)=>Promise.resolve(rpc.onRequest(method,...roundTrip(args))).then(roundTrip);return new LocalWorkbenchStorage(fallback,{getData:call('getData'),setData:call('setData'),flush:call('flush')},messages,target);};
 const first=adapterFor(store),key=pathToFileURL(workspace).href+':perspective-layouts',layout={main:{widgets:['editor:main.js']}};
 await first.setData(key,layout);await first.flush();const reopened=adapterFor(new LocalWorkbenchStorageStore(env));assert.deepEqual(await reopened.getData(key,null),layout);assert.deepEqual(await reopened.getData('layout',{empty:true}),{empty:true});
 const otherWorkspace=join(root,'other-workspace'),otherProfile=join(root,'other-profile'),otherId='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';await mkdir(otherWorkspace,{mode:0o700});await mkdir(otherProfile,{mode:0o700});await writeFile(join(otherProfile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace:otherWorkspace,profile:otherProfile,projectId:otherId}),{mode:0o600});
 const other=adapterFor(new LocalWorkbenchStorageStore({...env,YNX_LOCAL_WORKSPACE:otherWorkspace,YNX_LOCAL_PROFILE:otherProfile,THEIA_CONFIG_DIR:otherProfile,YNX_LOCAL_PROJECT_ID:otherId}));await other.setData('layout',{tabs:['other.js']});await other.flush();assert.deepEqual(await reopened.getData('layout',{empty:true}),{empty:true});assert.deepEqual(await other.getData('layout',null),{tabs:['other.js']});assert.deepEqual(await reopened.getData(key,null),layout);
 await reopened.setData(key,undefined);await reopened.flush();const after=adapterFor(new LocalWorkbenchStorageStore(env));assert.deepEqual(await after.getData(key,{empty:true}),{empty:true});assert.equal(fallbacks,0);
}));
test('damaged saved UI archive is reported and remains byte-identical',async()=>fixture(async({store,profile})=>{
 const path=join(profile,'ynx-workbench-ui-v1.json');await writeFile(path,'damaged-user-record',{mode:0o600});
 await assert.rejects(store.getData('layout'),/damaged/);await assert.rejects(store.setData('layout',{}),/damaged/);assert.equal(await readFile(path,'utf8'),'damaged-user-record');
}));
test('a layout archive with invalid UTF-8 is rejected and preserved',async()=>fixture(async({store,profile,env})=>{
 await store.setData('layout',{tabs:['main.cpp']});const path=join(profile,'ynx-workbench-ui-v1.json'),original=await readFile(path);
 const damaged=Buffer.concat([original.subarray(0,original.length-1),Buffer.from(',"note":"'),Buffer.from([0xff]),Buffer.from('"}')]);await writeFile(path,damaged);
 const reopened=new LocalWorkbenchStorageStore(env);await assert.rejects(reopened.getData('layout'),/encoding.*damaged/i);await assert.rejects(reopened.setData('layout',{}),/encoding.*damaged/i);assert.deepEqual(await readFile(path),damaged);
}));
test('a project binding with invalid UTF-8 is rejected without altering its layout',async()=>fixture(async({store,profile,env})=>{
 await store.setData('layout',{tabs:['main.cpp']});const archive=join(profile,'ynx-workbench-ui-v1.json'),before=await readFile(archive),binding=join(profile,'ynx-local-project.json'),original=await readFile(binding);
 const damaged=Buffer.concat([original.subarray(0,original.length-1),Buffer.from(',"note":"'),Buffer.from([0xff]),Buffer.from('"}')]);await writeFile(binding,damaged);
 await assert.rejects(new LocalWorkbenchStorageStore(env).getData('layout'),/encoding.*damaged/i);assert.deepEqual(await readFile(binding),damaged);assert.deepEqual(await readFile(archive),before);
}));
test('a Unicode project layout remains readable after reopening',async()=>fixture(async({store,env})=>{
 const layout={tabs:['项目/调试🙂.cpp']};await store.setData('layout',layout);assert.deepEqual(await new LocalWorkbenchStorageStore(env).getData('layout'),{found:true,value:layout});
}));
test('growing layout and binding files are bounded and retained during reads',async()=>{
 for(const name of ['ynx-workbench-ui-v1.json','ynx-local-project.json'])await fixture(async({store,profile,env})=>{
  await store.setData('layout',{tabs:['original.cpp']});const file=join(profile,name),before=await readFile(file),io=require('node:fs/promises'),open=io.open;let raced=false;
  try{io.open=async(path,...args)=>{const handle=await open(path,...args);if(path===file){handle.readFile=async()=>{throw Error('unbounded read');};const read=handle.read.bind(handle);handle.read=async(...values)=>{const result=await read(...values);if(!raced){raced=true;await io.appendFile(file,'growth');}return result;};}return handle;};await assert.rejects(new LocalWorkbenchStorageStore(env).getData('layout'),/changed/);assert.equal(raced,true);}
  finally{io.open=open;}
  assert.deepEqual(await readFile(file),Buffer.concat([before,Buffer.from('growth')]));
 });
});
test('layout reading continues through partial reads and refuses premature EOF',async()=>fixture(async({store,profile,env})=>{
 await store.setData('layout',{tabs:['original.cpp']});const file=join(profile,'ynx-workbench-ui-v1.json'),before=await readFile(file),io=require('node:fs/promises'),open=io.open;let truncate=false,reads=0;
 try{io.open=async(path,...args)=>{const handle=await open(path,...args);if(path===file){const read=handle.read.bind(handle);handle.read=async(buffer,offset,length,position)=>{reads++;if(truncate&&reads>1)return {bytesRead:0,buffer};return read(buffer,offset,Math.min(length,3),position);};}return handle;};
  assert.deepEqual(await new LocalWorkbenchStorageStore(env).getData('layout'),{found:true,value:{tabs:['original.cpp']}});assert.ok(reads>2);truncate=true;reads=0;await assert.rejects(new LocalWorkbenchStorageStore(env).getData('layout'),/changed/);assert.equal(reads,2);
 }finally{io.open=open;}
 assert.deepEqual(await readFile(file),before);
}));
test('a layout archive removed after admission is not treated as an empty history',async()=>fixture(async({store,profile,env})=>{
 await store.setData('layout',{tabs:['original.cpp']});const archive=join(profile,'ynx-workbench-ui-v1.json'),retained=archive+'-retained',io=require('node:fs/promises'),originalOpen=io.open;let raced=false;
 try {io.open=async(file,...args)=>{if(file===archive&&!raced){raced=true;await io.rename(archive,retained);}return originalOpen(file,...args);};await assert.rejects(new LocalWorkbenchStorageStore(env).getData('layout'),/changed|ENOENT/i);assert.equal(raced,true);}
 finally {io.open=originalOpen;}
 assert.match(await readFile(retained,'utf8'),/original\.cpp/);
}));
test('a layout archive removed during canonical-path validation is not treated as empty',async()=>fixture(async({store,profile,env})=>{
 await store.setData('layout',{tabs:['original.cpp']});const archive=join(profile,'ynx-workbench-ui-v1.json'),retained=archive+'-retained',io=require('node:fs/promises'),originalRealpath=io.realpath;let raced=false;
 try {io.realpath=async(file,...args)=>{if(file===archive&&!raced){raced=true;await io.rename(archive,retained);}return originalRealpath(file,...args);};await assert.rejects(new LocalWorkbenchStorageStore(env).getData('layout'),/changed/);assert.equal(raced,true);}
 finally {io.realpath=originalRealpath;}
 assert.match(await readFile(retained,'utf8'),/original\.cpp/);
}));
test('layout recovery refuses an archive swapped for a symlink after validation',async()=>fixture(async({store,profile,root,env})=>{
 await store.setData('layout',{tabs:['original.cpp']});const archive=join(profile,'ynx-workbench-ui-v1.json'),retained=archive+'-retained',foreign=join(root,'foreign.json'),io=require('node:fs/promises'),originalRead=io.readFile,originalOpen=io.open;let raced=false;
 const original=JSON.parse(await readFile(archive,'utf8'));original.data.entries.layout={tabs:['foreign.cpp']};original.sha256=createHash('sha256').update(JSON.stringify(original.data)).digest('hex');await writeFile(foreign,JSON.stringify(original),{mode:0o600});
 const swap=async file=>{if(file===archive&&!raced){raced=true;await io.rename(archive,retained);await symlink(foreign,archive);}};
 try {io.readFile=async(file,...args)=>{await swap(file);return originalRead(file,...args);};io.open=async(file,...args)=>{await swap(file);return originalOpen(file,...args);};await assert.rejects(new LocalWorkbenchStorageStore(env).getData('layout'),/changed|ELOOP/i);assert.equal(raced,true);}
 finally {io.readFile=originalRead;io.open=originalOpen;}
 assert.match(await readFile(retained,'utf8'),/original\.cpp/);assert.match(await readFile(foreign,'utf8'),/foreign\.cpp/);
}));
test('layout recovery refuses a regular-file replacement with identical bytes',async()=>fixture(async({store,profile,env})=>{
 await store.setData('layout',{tabs:['original.cpp']});const archive=join(profile,'ynx-workbench-ui-v1.json'),retained=archive+'-retained',io=require('node:fs/promises'),originalOpen=io.open,bytes=await readFile(archive);let raced=false;
 try {io.open=async(file,...args)=>{if(file===archive&&!raced){raced=true;await io.rename(archive,retained);await writeFile(archive,bytes,{mode:0o600});}return originalOpen(file,...args);};await assert.rejects(new LocalWorkbenchStorageStore(env).getData('layout'),/changed/);assert.equal(raced,true);}
 finally {io.open=originalOpen;}
 assert.deepEqual(await readFile(retained),bytes);assert.deepEqual(await readFile(archive),bytes);
}));
test('layout recovery refuses a replacement after the final descriptor check',async()=>fixture(async({store,profile,env})=>{
 await store.setData('layout',{tabs:['original.cpp']});const archive=join(profile,'ynx-workbench-ui-v1.json'),retained=archive+'-retained',io=require('node:fs/promises'),open=io.open,before=await readFile(archive);let raced=false;
 const replacement=JSON.parse(before);replacement.data.entries.layout={tabs:['newer.cpp']};replacement.sha256=createHash('sha256').update(JSON.stringify(replacement.data)).digest('hex');const newer=Buffer.from(JSON.stringify(replacement));
 try{io.open=async(file,...args)=>{const handle=await open(file,...args);if(file===archive){const stat=handle.stat.bind(handle);let checks=0;handle.stat=async()=>{const value=await stat();if(++checks===2){raced=true;await rename(archive,retained);await writeFile(archive,newer,{mode:0o600});}return value;};}return handle;};
  await assert.rejects(new LocalWorkbenchStorageStore(env).getData('layout'),/changed/i);assert.equal(raced,true);assert.deepEqual(await readFile(retained),before);assert.deepEqual(await readFile(archive),newer);
 }finally{io.open=open;}
}));
test('layout recovery does not treat a file removed after reading as an empty layout',async()=>fixture(async({store,profile,env})=>{
 await store.setData('layout',{tabs:['original.cpp']});const archive=join(profile,'ynx-workbench-ui-v1.json'),retained=archive+'-retained',io=require('node:fs/promises'),open=io.open,before=await readFile(archive);let raced=false;
 try{io.open=async(file,...args)=>{const handle=await open(file,...args);if(file===archive){const stat=handle.stat.bind(handle);let checks=0;handle.stat=async()=>{const value=await stat();if(++checks===2){raced=true;await rename(archive,retained);}return value;};}return handle;};
  await assert.rejects(new LocalWorkbenchStorageStore(env).getData('layout'),/changed/i);assert.equal(raced,true);assert.deepEqual(await readFile(retained),before);await assert.rejects(readFile(archive),{code:'ENOENT'});
 }finally{io.open=open;}
}));
test('layout recovery does not treat a file that appears after a missing check as empty',async()=>fixture(async({store,profile,env})=>{
 await store.setData('layout',{tabs:['original.cpp']});const archive=join(profile,'ynx-workbench-ui-v1.json'),retained=archive+'-retained',io=require('node:fs/promises'),stat=io.lstat,before=await readFile(archive);await rename(archive,retained);let raced=false;
 try{io.lstat=async(file,...args)=>{try{return await stat(file,...args);}catch(error){if(file===archive&&error.code==='ENOENT'&&!raced){raced=true;await rename(retained,archive);}throw error;}};
  await assert.rejects(new LocalWorkbenchStorageStore(env).getData('layout'),/changed/i);assert.equal(raced,true);assert.deepEqual(await readFile(archive),before);
 }finally{io.lstat=stat;}
}));
test('layout recovery notices an interrupted write that appears during a missing check',async()=>fixture(async({profile,env})=>{
 const archive=join(profile,'ynx-workbench-ui-v1.json'),pending=join(profile,'.ynx-ui-pending-12345678-1234-4234-8234-123456789abc'),io=require('node:fs/promises'),stat=io.lstat;let raced=false;
 try{io.lstat=async(file,...args)=>{try{return await stat(file,...args);}catch(error){if(file===archive&&error.code==='ENOENT'&&!raced){raced=true;await writeFile(pending,'original pending bytes',{mode:0o600});}throw error;}};
  await assert.rejects(new LocalWorkbenchStorageStore(env).getData('layout'),/interrupted/i);assert.equal(raced,true);assert.equal(await readFile(pending,'utf8'),'original pending bytes');
 }finally{io.lstat=stat;}
}));
test('a layout write does not replace a history that vanished during its initial read',async()=>fixture(async({store,profile,env})=>{
 await store.setData('layout',{tabs:['original.cpp']});const archive=join(profile,'ynx-workbench-ui-v1.json'),retained=archive+'-retained',io=require('node:fs/promises'),originalOpen=io.open;let raced=false;
 try {io.open=async(file,...args)=>{if(file===archive&&!raced){raced=true;await io.rename(archive,retained);}return originalOpen(file,...args);};await assert.rejects(new LocalWorkbenchStorageStore(env).setData('layout',{tabs:['new.cpp']}),/changed/);assert.equal(raced,true);}
 finally {io.open=originalOpen;}
 await assert.rejects(lstat(archive),{code:'ENOENT'});assert.match(await readFile(retained,'utf8'),/original\.cpp/);
}));
test('an interrupted original layout write blocks reads and writes while preserving both records',async()=>fixture(async({store,profile,env})=>{
 await store.setData('layout',{tabs:['original.cpp']});
 const archive=join(profile,'ynx-workbench-ui-v1.json'),original=await readFile(archive);
 const pending=join(profile,'.ynx-ui-pending-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),interrupted=Buffer.from('retained interrupted original');await writeFile(pending,interrupted,{mode:0o600});
 const reopened=new LocalWorkbenchStorageStore(env);
 await assert.rejects(reopened.getData('layout'),/interrupted/i);
 await assert.rejects(reopened.setData('layout',{tabs:['replacement.cpp']}),/interrupted/i);
 await assert.rejects(reopened.flush(),/interrupted/i);
 assert.deepEqual(await readFile(archive),original);assert.deepEqual(await readFile(pending),interrupted);
}));
test('two layout stores for the same project serialize the original read-modify-write',async()=>fixture(async({store,env})=>{
 const other=new LocalWorkbenchStorageStore(env);let release,entered,otherEntered=false;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 const firstLoad=store.load.bind(store),secondLoad=other.load.bind(other);
 store.load=async(...args)=>{const state=await firstLoad(...args);entered();await gate;return state;};
 other.load=async(...args)=>{otherEntered=true;return secondLoad(...args);};
 const first=store.setData('layout',{tabs:['first.cpp']});await started;
 const second=other.setData('_global_:perspective-layouts',{active:'second'});
 await new Promise(resolve=>setTimeout(resolve,50));const overlapped=otherEntered;release();
 const results=await Promise.allSettled([first,second]);assert.equal(overlapped,false);assert.ok(results.every(result=>result.status==='fulfilled'));
 const reopened=new LocalWorkbenchStorageStore(env);assert.equal((await reopened.getData('layout')).value.tabs[0],'first.cpp');
 assert.equal((await reopened.getData('_global_:perspective-layouts')).value.active,'second');
}));
test('a second backend cannot enter the same project layout mutation', {skip:process.platform!=='darwin',timeout:30000},async()=>fixture(async({env,root,profile})=>{
 const helper=join(root,'helper'),source=fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c',import.meta.url));
 const built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',source,'-o',helper],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
 const {withDraftProcessLease}=require('../../ynx-workbench/lib/draft-process-lease'),lease=(directory,task)=>withDraftProcessLease(directory,task,helper,'.ynx-ui-commit.lock'),store=new LocalWorkbenchStorageStore(env,{processLease:lease});
 const io=require('node:fs/promises'),open=io.open;let release,entered;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 try {io.open=async(file,...args)=>{if(typeof file==='string'&&file.includes('.ynx-ui-pending-')){entered();await gate;}return open(file,...args);};const first=store.setData('layout',{tabs:['first.cpp']});await started;
  const storePath=require.resolve('../../ynx-workbench/lib/local-workbench-storage-store'),leasePath=require.resolve('../../ynx-workbench/lib/draft-process-lease'),code="const {LocalWorkbenchStorageStore}=require(process.argv[1]),{withDraftProcessLease}=require(process.argv[2]);const env=JSON.parse(process.argv[3]),helper=process.argv[4];const store=new LocalWorkbenchStorageStore(env,{processLease:(directory,task)=>withDraftProcessLease(directory,task,helper,'.ynx-ui-commit.lock')});store.setData('layout',{tabs:['second.cpp']}).then(()=>process.exit(2),e=>process.exit(e.code==='RECOVERY_BUSY'?0:3));";
  const other=spawnSync(process.execPath,['-e',code,storePath,leasePath,JSON.stringify(env),helper],{encoding:'utf8'});release();await first;assert.equal(other.status,0,other.stderr);assert.equal((await store.getData('layout')).value.tabs[0],'first.cpp');
 }finally{io.open=open;release?.();}
}));
test('a lost layout lease release after a committed write blocks later writes',async()=>fixture(async({env,profile})=>{
 const failure=Error('original layout lease release unknown'),store=new LocalWorkbenchStorageStore(env,{processLease:async(_directory,task)=>{await task();throw failure;}}),other=new LocalWorkbenchStorageStore(env);
 await assert.rejects(store.setData('layout',{tabs:['original.cpp']}),error=>error===failure);const archive=join(profile,'ynx-workbench-ui-v1.json'),before=await readFile(archive);
 await assert.rejects(other.setData('layout',{tabs:['replacement.cpp']}),error=>error===failure);assert.deepEqual(await readFile(archive),before);assert.equal(JSON.parse(before).data.entries.layout.tabs[0],'original.cpp');
}));
test('brief prewrite contention retries once the original layout owner releases',async()=>fixture(async({env})=>{
 let attempts=0;const store=new LocalWorkbenchStorageStore(env,{processLease:async(_directory,task)=>{if(++attempts<3)throw Object.assign(Error('in use'),{code:'RECOVERY_BUSY'});return task();}});
 await store.setData('layout',{tabs:['main.cpp']});assert.equal(attempts,3);assert.deepEqual((await store.getData('layout')).value,{tabs:['main.cpp']});
}));
test('a layout reader waits for brief contention before opening the snapshot',async()=>fixture(async({env,store})=>{
 await store.setData('layout',{tabs:['opened.cpp']});let attempts=0;const reader=new LocalWorkbenchStorageStore(env,{processLease:async(_directory,task)=>{if(++attempts<3)throw Object.assign(Error('in use'),{code:'RECOVERY_BUSY'});return task();}});
 assert.deepEqual((await reader.getData('layout')).value,{tabs:['opened.cpp']});assert.equal(attempts,3);
}));
test('a layout read failure after entering its lease is not retried',async()=>fixture(async({env})=>{
 let attempts=0,reads=0;const failure=Object.assign(Error('read failed'),{code:'RECOVERY_BUSY'}),reader=new LocalWorkbenchStorageStore(env,{processLease:async(_directory,task)=>{attempts++;return task();}});
 reader.load=async()=>{reads++;throw failure;};await assert.rejects(reader.getData('layout'),error=>error===failure);assert.equal(attempts,1);assert.equal(reads,1);
}));
test('an error after entering a layout mutation is never replayed as lock contention',async()=>fixture(async({env})=>{
 let leases=0,loads=0;const failure=Object.assign(Error('mutation outcome'),{code:'RECOVERY_BUSY'}),store=new LocalWorkbenchStorageStore(env,{processLease:async(_directory,task)=>{leases++;return task();}});
 store.load=async()=>{loads++;throw failure;};await assert.rejects(store.setData('layout',{}),error=>error===failure);assert.equal(leases,1);assert.equal(loads,1);
}));
test('layout save succeeds after a real competing backend releases its lock', {skip:process.platform!=='darwin',timeout:30000},async()=>fixture(async({env,root,profile})=>{
 const helper=join(root,'helper'),source=fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c',import.meta.url)),built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',source,'-o',helper],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
 const leasePath=require.resolve('../../ynx-workbench/lib/draft-process-lease'),code="const {withDraftProcessLease}=require(process.argv[1]);withDraftProcessLease(process.argv[2],()=>new Promise(r=>{process.send('locked');process.once('message',r)}),process.argv[3],'.ynx-ui-commit.lock').then(()=>process.disconnect(),e=>{console.error(e);process.exitCode=1;process.disconnect();});";
 const holder=spawn(process.execPath,['-e',code,leasePath,profile,helper],{stdio:['ignore','ignore','pipe','ipc']}),exited=new Promise(resolve=>holder.once('exit',resolve));
 try{assert.equal(await new Promise((resolve,reject)=>{holder.once('message',resolve);holder.once('error',reject);}), 'locked');const {withDraftProcessLease}=require(leasePath),store=new LocalWorkbenchStorageStore(env,{processLease:(directory,task)=>withDraftProcessLease(directory,task,helper,'.ynx-ui-commit.lock')});
  const pending=store.setData('layout',{tabs:['after-release.cpp']});setTimeout(()=>holder.send('release'),100);await pending;assert.equal(await exited,0);assert.equal((await store.getData('layout')).value.tabs[0],'after-release.cpp');
 }finally{if(holder.exitCode===null&&holder.signalCode===null){holder.kill('SIGTERM');await exited;}}
}));
test('layout restore waits for a real writer and its pending file', {skip:process.platform!=='darwin',timeout:30000},async()=>fixture(async({env,root,profile,store})=>{
 await store.setData('layout',{tabs:['restored.cpp']});const helper=join(root,'helper'),source=fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c',import.meta.url)),built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',source,'-o',helper],{encoding:'utf8'});assert.equal(built.status,0,built.stderr);
 const leasePath=require.resolve('../../ynx-workbench/lib/draft-process-lease'),code="const fs=require('node:fs/promises'),path=require('node:path'),{withDraftProcessLease}=require(process.argv[1]);const profile=process.argv[2],pending=path.join(profile,'.ynx-ui-pending-controlled');withDraftProcessLease(profile,async()=>{await fs.writeFile(pending,'in progress');process.send('locked');await new Promise(r=>process.once('message',r));await fs.unlink(pending);},process.argv[3],'.ynx-ui-commit.lock').then(()=>process.disconnect(),e=>{console.error(e);process.exitCode=1;process.disconnect();});";
 const holder=spawn(process.execPath,['-e',code,leasePath,profile,helper],{stdio:['ignore','ignore','pipe','ipc']}),exited=new Promise(resolve=>holder.once('exit',resolve));
 try{assert.equal(await new Promise((resolve,reject)=>{holder.once('message',resolve);holder.once('error',reject);}), 'locked');const {withDraftProcessLease}=require(leasePath),reader=new LocalWorkbenchStorageStore(env,{processLease:(directory,task)=>withDraftProcessLease(directory,task,helper,'.ynx-ui-commit.lock')});
  const reading=reader.getData('layout');setTimeout(()=>holder.send('release'),100);assert.deepEqual((await reading).value,{tabs:['restored.cpp']});assert.equal(await exited,0);
 }finally{if(holder.exitCode===null&&holder.signalCode===null){holder.kill('SIGTERM');await exited;}}
}));
test('an unacknowledged layout rename blocks a second store from overwriting it',async()=>fixture(async({store,env,profile})=>{
 const io=require('node:fs/promises'),originalOpen=io.open,failure=Object.assign(Error('directory sync unavailable'),{code:'EIO'});
 io.open=async(path,...args)=>{if(path===profile&&args[0]==='r')throw failure;return originalOpen(path,...args);};
 try{await assert.rejects(store.setData('layout',{tabs:['original.cpp']}),error=>error===failure);}finally{io.open=originalOpen;}
 const archive=join(profile,'ynx-workbench-ui-v1.json'),before=await readFile(archive),other=new LocalWorkbenchStorageStore(env);
 await assert.rejects(other.setData('layout',{tabs:['replacement.cpp']}),error=>error===failure);
 assert.deepEqual(await readFile(archive),before);assert.equal(JSON.parse(before).data.entries.layout.tabs[0],'original.cpp');
}));
test('canonical mode, changed binding, unrelated prefixes and identity keys refused',async()=>fixture(async({store,env,profile})=>{
 await assert.rejects(new LocalWorkbenchStorageStore({...env,YNX_WORKSPACE_MODE:'canonical'}).getData('layout'),/not bound/);
 await assert.rejects(store.setData('authentication-session-provider','secret'),/presentation state/);await assert.rejects(store.setData('file:///another:layout',{}),/presentation state/);
 await assert.rejects(store.setData('layout','x'.repeat(MAX_VALUE+1)),/exceeds/);
 await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace:'/other',profile,projectId:env.YNX_LOCAL_PROJECT_ID}));await assert.rejects(store.setData('layout',{}),/binding changed/);
}));
test('symlinked existing archive cannot replace outside data',async()=>fixture(async({store,root,profile})=>{
 const outside=join(root,'outside');await writeFile(outside,'retained',{mode:0o600});await symlink(outside,join(profile,'ynx-workbench-ui-v1.json'));await assert.rejects(store.setData('layout',{}),/file changed/);assert.equal(await readFile(outside,'utf8'),'retained');
}));
test('frontend standard API flush waits UI writes; identity/nonlocal uses original browser only',async()=>{
 const calls=[], fallback={async setData(key,data){calls.push(['browser-set',key,data]);},async getData(key,defaultValue){calls.push(['browser-get',key]);return defaultValue;}};
 let release;const writing=new Promise(resolve=>{release=resolve;});const api={async setData(key){calls.push(['disk-set',key]);await writing;},async getData(){return {found:true,value:{tabs:2}};},async flush(){calls.push(['disk-flush']);}};
 const target={webkit:{messageHandlers:{ynxLocalWorkbench:{}}}};const adapter=new LocalWorkbenchStorage(fallback,api,{async error(message){calls.push(['error',message]);}},target);
 const write=adapter.setData('layout',{});let flushed=false;const flush=adapter.flush().then(()=>{flushed=true;});await new Promise(resolve=>setTimeout(resolve,5));assert.equal(flushed,false);release();await Promise.all([write,flush]);assert.deepEqual(await adapter.getData('layout'),{tabs:2});
 await adapter.setData('authentication-session',123);target.webkit=undefined;await adapter.setData('layout',{});assert.deepEqual(calls.filter(row=>row[0]==='browser-set').map(row=>row[1]),['authentication-session','layout']);
 const failure=new LocalWorkbenchStorage(fallback,{...api,async getData(){throw Error('damaged');}}, {async error(message){calls.push(['error',message]);}}, {webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});await assert.rejects(failure.getData('layout'),/damaged/);await assert.rejects(failure.flush(),/damaged/);assert.equal(calls.filter(row=>row[0]==='error').length,1);
});
test('prelayout storage failure rejects immediately even when its toast never resolves; damaged bytes survive',async()=>fixture(async({store,profile})=>{
 const path=join(profile,'ynx-workbench-ui-v1.json'), damaged='retained-before-layout';await writeFile(path,damaged,{mode:0o600});
 let notifications=0;const adapter=new LocalWorkbenchStorage({async getData(){throw Error('local failure must not use browser fallback');}},store,{error(){notifications++;return new Promise(()=>{});}}, {webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const promptly=async job=>{let timer;try{return await Promise.race([job,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('storage waited for the toast')),250);})]);}finally{clearTimeout(timer);}};
 await assert.rejects(promptly(adapter.getData('layout')),/damaged/);
 await assert.rejects(promptly(adapter.flush()),/damaged/);
 assert.equal(notifications,1);assert.equal(await readFile(path,'utf8'),damaged);
 const rejectsNotification=new LocalWorkbenchStorage({},store,{error(){return Promise.reject(Error('notification unavailable'));}}, {webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 await assert.rejects(promptly(rejectsNotification.getData('layout')),/damaged/);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(await readFile(path,'utf8'),damaged);
}));
test('local storage retains falsy first failure across later writes and close flush',async()=>{
 for(const cause of [undefined,null,false,0,'']) {
  let calls=0;const notifications=[];
  const adapter=new LocalWorkbenchStorage({}, {setData(){calls++;return Promise.reject(calls===1?cause:Error('later failure'));},async flush(){assert.fail('failed state must not flush successfully');}}, {error(message){notifications.push(message);}}, {webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
  for(let attempt=0;attempt<2;attempt++){
   const result=await adapter.setData('layout',{}).then(()=>({ok:true}),error=>({error}));
   assert.equal(Object.hasOwn(result,'error'),true);assert.equal(result.error,cause);
  }
  const result=await adapter.flush().then(()=>({ok:true}),error=>({error}));
  assert.equal(Object.hasOwn(result,'error'),true);assert.equal(result.error,cause);assert.equal(notifications.length,1);assert.equal(calls,1);
 }
});
test('a second local layout write waits for the original acknowledgement and is not dispatched after an unknown result',async()=>{
 let failOriginal,started;const entered=new Promise(resolve=>started=resolve),unknown=Error('original layout acknowledgement unknown'),calls=[];
 const api={setData(key){calls.push(key);started();return new Promise((_,reject)=>failOriginal=reject);},async flush(){assert.fail('unknown layout must not flush');}};
 const adapter=new LocalWorkbenchStorage({},api,{error(){}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const first=adapter.setData('layout',{value:1}).then(()=>null,error=>error);await entered;const failFirst=failOriginal;
 const second=adapter.setData('layout',{value:2}).then(()=>null,error=>error);
 await new Promise(resolve=>setImmediate(resolve));const before=[...calls];failFirst(unknown);if(failOriginal!==failFirst)failOriginal(Error('unexpected second request'));
 assert.equal(await first,unknown);assert.equal(await second,unknown);assert.deepEqual(before,['layout']);assert.deepEqual(calls,['layout']);
});
test('successful queued layout writes retain the original order',async()=>{
 let release,entered;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),values=[];
 const adapter=new LocalWorkbenchStorage({}, {async setData(_key,value){values.push(value);if(value===1){entered();await gate;}},async flush(){}}, {error(){}}, {webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const first=adapter.setData('layout',1);await started;const second=adapter.setData('layout',2);
 await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(values,[1]);release();await Promise.all([first,second]);await adapter.flush();assert.deepEqual(values,[1,2]);
});
test('flush observes write failures that arrive while the backend flush is pending',async()=>{
 let release,entered;const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve),failure=Error('late write failure');
 const adapter=new LocalWorkbenchStorage({}, {setData:()=>Promise.reject(failure),async flush(){entered();await gate;}}, {error(){}}, {webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const closing=adapter.flush().then(()=>({ok:true}),error=>({error}));await started;
 await adapter.setData('layout',{}).catch(error=>assert.equal(error,failure));release();
 const result=await closing;assert.equal(result.error,failure);assert.equal(Object.hasOwn(result,'ok'),false);
});
test('flush waits for a successful write started during backend flush before reporting completion',async()=>{
 let releaseFlush,enterFlush,releaseWrite,flushCalls=0;const entered=new Promise(resolve=>enterFlush=resolve),gate=new Promise(resolve=>releaseFlush=resolve),writing=new Promise(resolve=>releaseWrite=resolve);
 const adapter=new LocalWorkbenchStorage({}, {setData:()=>writing,async flush(){flushCalls++;if(flushCalls===1){enterFlush();await gate;}}}, {error(){}}, {webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 let done=false;const closing=adapter.flush().then(()=>{done=true;});await entered;const write=adapter.setData('layout',{});releaseFlush();await new Promise(resolve=>setImmediate(resolve));assert.equal(done,false);releaseWrite();await Promise.all([write,closing]);assert.equal(flushCalls,2);
});
test('synchronous write failure is retained for the native close barrier',async()=>{
 const failure=Error('synchronous backend failure');const adapter=new LocalWorkbenchStorage({}, {setData(){throw failure;},async flush(){assert.fail('must not flush');}}, {error(){}}, {webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const result=await adapter.setData('layout',{}).then(()=>({ok:true}),error=>({error}));assert.equal(result.error,failure);
 const close=await adapter.flush().then(()=>({ok:true}),error=>({error}));assert.equal(close.error,failure);
});
test('Windows local context uses the bound project storage and flushes in-flight writes',async()=>{
 const calls=[];let release;const writing=new Promise(resolve=>release=resolve);
 const fallback={setData(){assert.fail('Windows local state must not fall back');},getData(){assert.fail('Windows local state must not fall back');}};
 const api={async getData(){return {found:true,value:{tabs:['main.cpp']}};},setData(key,value){calls.push(['set',key,value]);return writing;},async flush(){calls.push(['flush']);}};
 let contexts=0;const context={async getContext(){contexts++;return {mode:'local',platform:'win32'};}};
 const adapter=new LocalWorkbenchStorage(fallback,api,{error(){}},{chrome:{webview:{}}},context);
 const write=adapter.setData('layout',{tabs:['main.cpp']});let done=false;const closing=adapter.flush().then(()=>done=true);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(done,false);release();await Promise.all([write,closing]);
 assert.deepEqual(await adapter.getData('layout'),{tabs:['main.cpp']});assert.equal(contexts,1);assert.deepEqual(calls.map(row=>row[0]),['set','flush']);
});
test('Windows context loss blocks local state and close instead of falling back',async()=>{
 const failure=Error('original project unavailable');let fallbacks=0;
 const adapter=new LocalWorkbenchStorage({setData(){fallbacks++;},getData(){fallbacks++;}}, {}, {error(){}}, {chrome:{webview:{}}}, {getContext:async()=>{throw failure;}});
 await assert.rejects(adapter.setData('layout',{}),error=>error===failure);await assert.rejects(adapter.flush(),error=>error===failure);assert.equal(fallbacks,0);
});
test('hosted Windows WebView continues to use its browser storage',async()=>{
 const calls=[];const adapter=new LocalWorkbenchStorage({async setData(key){calls.push(key);},async getData(){return 'hosted';}}, {}, {error(){}}, {chrome:{webview:{}}}, {getContext:async()=>({mode:'hosted'})});
 await adapter.setData('layout',{});assert.equal(await adapter.getData('layout'),'hosted');await adapter.flush();assert.deepEqual(calls,['layout']);
});
test('Windows workspace storage retries a transient context read before writing',async()=>{
 let contexts=0,localWrites=0,fallbackWrites=0;const context={async getContext(){if(++contexts===1)throw Error('temporary context failure');return {mode:'local',platform:'win32'};}};
 const adapter=new LocalWorkbenchStorage({setData(){fallbackWrites++;}},{async setData(){localWrites++;},async flush(){}},{error(){assert.fail('transient context should recover');}},{chrome:{webview:{}}},context);
 await adapter.setData('layout',{tabs:['main.go']});await adapter.flush();assert.equal(contexts,2);assert.equal(localWrites,1);assert.equal(fallbackWrites,0);
});
test('a stalled Windows project context is retried before one original layout write',async()=>{
 let contexts=0,localWrites=0,fallbackWrites=0,late;const context={getContext(){if(++contexts===1)return new Promise(resolve=>late=resolve);return Promise.resolve({mode:'local',platform:'win32'});}};
 const adapter=new LocalWorkbenchStorage({setData(){fallbackWrites++;}},{async setData(){localWrites++;},async flush(){}},{error(){assert.fail('read-only context retry should recover');}},{chrome:{webview:{}}},context,{contextTimeoutMs:10});
 await adapter.setData('layout',{tabs:['main.go']});late({mode:'hosted'});await new Promise(resolve=>setImmediate(resolve));await adapter.flush();assert.equal(contexts,2);assert.equal(localWrites,1);assert.equal(fallbackWrites,0);
});
test('two stalled Windows project checks retain the original layout and report the first timeout',async()=>{
 let contexts=0,writes=0,notifications=0;const late=[];const adapter=new LocalWorkbenchStorage({setData(){writes++;}},{setData(){writes++;}},{error(){notifications++;}},{chrome:{webview:{}}},{getContext(){contexts++;return new Promise(resolve=>late.push(resolve));}},{contextTimeoutMs:10});
 const error=await adapter.setData('layout',{}).then(()=>assert.fail('unverified layout was written'),error=>error);assert.match(error.message,/timed out/);await assert.rejects(adapter.flush(),cause=>cause===error);for(const resolve of late)resolve({mode:'hosted'});await new Promise(resolve=>setImmediate(resolve));assert.equal(writes,0);assert.equal(contexts,2);assert.equal(notifications,1);
});
test('invalid Windows workspace context cannot authorize browser-storage fallback',async()=>{
 for(const value of [undefined,null,{}, {mode:'local'}, {mode:'local',platform:'darwin'}, {mode:'unexpected'}]){
  let fallbackWrites=0,localWrites=0;const adapter=new LocalWorkbenchStorage({setData(){fallbackWrites++;}},{setData(){localWrites++;}},{error(){}},{chrome:{webview:{}}},{getContext:async()=>value});
  await assert.rejects(adapter.setData('layout',{}),/context.*unavailable/i);await assert.rejects(adapter.flush(),/context.*unavailable/i);assert.equal(fallbackWrites,0);assert.equal(localWrites,0);
 }
});
test('concurrent Windows writes share the same context retry and preserve write order',async()=>{
 let contexts=0,release;const ready=new Promise(resolve=>{release=resolve;}),writes=[];const context={async getContext(){if(++contexts===1)return undefined;await ready;return {mode:'local',platform:'win32'};}};
 const adapter=new LocalWorkbenchStorage({setData(){assert.fail('must not use browser fallback');}},{async setData(key,value){writes.push([key,value]);},async flush(){}},{error(){assert.fail('context should recover');}},{chrome:{webview:{}}},context);
 const first=adapter.setData('layout',{n:1}),second=adapter.setData('layout',{n:2});await new Promise(resolve=>setImmediate(resolve));assert.equal(contexts,2);assert.deepEqual(writes,[]);release();await Promise.all([first,second]);await adapter.flush();assert.deepEqual(writes,[['layout',{n:1}],['layout',{n:2}]]);
});
test('repeated Windows context errors preserve the first cause and never write',async()=>{
 const first=Error('first context failure'),second=Error('second context failure');let contexts=0,writes=0;const adapter=new LocalWorkbenchStorage({setData(){writes++;}},{setData(){writes++;}},{error(){}},{chrome:{webview:{}}},{async getContext(){throw ++contexts===1?first:second;}});
 await assert.rejects(adapter.setData('layout',{}),error=>error===first);await assert.rejects(adapter.flush(),error=>error===first);assert.equal(contexts,2);assert.equal(writes,0);
});
test('malformed local layout read receipts cannot be treated as missing data or overwritten',async()=>{
 for(const target of [{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}},{chrome:{webview:{}}}])for(const row of [{},{found:'false'},{found:0},{found:true},{found:true,value:undefined},{found:false,value:{tabs:['retained']}}]){
  let writes=0,fallbacks=0;const adapter=new LocalWorkbenchStorage({getData(){fallbacks++;},setData(){fallbacks++;}},{async getData(){return row;},async setData(){writes++;},async flush(){}},{error(){}},target,{getContext:async()=>({mode:'local',platform:'win32'})});
  await assert.rejects(adapter.getData('layout',{default:true}),/layout.*receipt/i);await assert.rejects(adapter.setData('layout',{tabs:[]}),/layout.*receipt/i);await assert.rejects(adapter.flush(),/layout.*receipt/i);assert.equal(writes,0);assert.equal(fallbacks,0);
 }
});
test('native layout receipts preserve explicit null and accept both missing-value formats',async()=>{
 for(const row of [{found:true,value:null},{found:false},{found:false,value:null}]){
  const adapter=new LocalWorkbenchStorage({}, {async getData(){return row;}},{error(){assert.fail('valid receipt');}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
  assert.equal(await adapter.getData('layout','default'),row.found?null:'default');
 }
});
test('an in-flight layout read must resolve before a later write can mutate native storage',async()=>{
 let release,writes=0;const reading=new Promise(resolve=>{release=resolve;}),adapter=new LocalWorkbenchStorage({},{getData:()=>reading,async setData(){writes++;},async flush(){}},{error(){}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const read=adapter.getData('layout',{}),write=adapter.setData('layout',{tabs:[]});await new Promise(resolve=>setImmediate(resolve));assert.equal(writes,0);
 release({});await assert.rejects(read,/layout.*receipt/i);await assert.rejects(write,/layout.*receipt/i);await assert.rejects(adapter.flush(),/layout.*receipt/i);assert.equal(writes,0);
});
test('successful prior layout reads release queued writes in order',async()=>{
 let release;const reading=new Promise(resolve=>{release=resolve;}),writes=[],adapter=new LocalWorkbenchStorage({},{getData:()=>reading,async setData(key,value){writes.push(value);},async flush(){}},{error(){assert.fail('valid storage');}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const read=adapter.getData('layout',{}),first=adapter.setData('layout',{n:1}),second=adapter.setData('layout',{n:2});await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(writes,[]);
 release({found:true,value:{tabs:['original']}});assert.deepEqual(await read,{tabs:['original']});await Promise.all([first,second]);await adapter.flush();assert.deepEqual(writes,[{n:1},{n:2}]);
});
test('native close waits for an in-flight layout read and retains its failure',async()=>{
 let release,flushes=0;const reading=new Promise(resolve=>{release=resolve;}),adapter=new LocalWorkbenchStorage({},{getData:()=>reading,async flush(){flushes++;}},{error(){}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const read=adapter.getData('layout',{}),closing=adapter.flush();let ended=false;closing.then(()=>{ended=true;},()=>{ended=true;});await new Promise(resolve=>setImmediate(resolve));assert.equal(ended,false);assert.equal(flushes,0);
 release({});await assert.rejects(read,/layout.*receipt/i);await assert.rejects(closing,/layout.*receipt/i);assert.equal(flushes,0);
});
test('layout reads wait for an earlier native write before observing its value',async()=>{
 let release,stored={tabs:['old']},reads=0;const gate=new Promise(resolve=>{release=resolve;}),adapter=new LocalWorkbenchStorage({},{async setData(key,value){await gate;stored=value;},async getData(){reads++;return {found:true,value:stored};},async flush(){}},{error(){}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const writing=adapter.setData('layout',{tabs:['new']}),reading=adapter.getData('layout',{});await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,0);release();await writing;assert.deepEqual(await reading,{tabs:['new']});assert.equal(reads,1);
});
test('unconfirmed prior layout write blocks a later automatic read without inventing old state',async()=>{
 const original=Error('original write receipt lost');let reads=0;const adapter=new LocalWorkbenchStorage({},{async setData(){throw original;},async getData(){reads++;return {found:false};},async flush(){}},{error(){}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const writing=adapter.setData('layout',{tabs:['new']}),reading=adapter.getData('layout',{});await assert.rejects(writing,error=>error===original);await assert.rejects(reading,error=>error===original);await assert.rejects(adapter.flush(),error=>error===original);assert.equal(reads,0);
});
test('interleaved layout reads and writes retain invocation order without deadlock',async()=>{
 let value={n:0};const seen=[];const adapter=new LocalWorkbenchStorage({},{async setData(key,next){value=next;seen.push(`write:${next.n}`);},async getData(){seen.push(`read:${value.n}`);return {found:true,value};},async flush(){}},{error(){}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const first=adapter.getData('layout',{}),write1=adapter.setData('layout',{n:1}),second=adapter.getData('layout',{}),write2=adapter.setData('layout',{n:2}),third=adapter.getData('layout',{});
 const result=await Promise.all([first,write1,second,write2,third]);assert.deepEqual([result[0],result[2],result[4]],[{n:0},{n:1},{n:2}]);assert.deepEqual(seen,['read:0','write:1','read:1','write:2','read:2']);
});
test('Theia RPC and native profile store keep write-before-read order across a delayed reply',async()=>fixture(async({store})=>{
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder');
 const roundTrip=value=>defaultMsgPack.decode(defaultMsgPack.encode(value));await store.setData('layout',{tabs:['original']});let release,entered;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
 const rpc=new RpcProxyFactory({async setData(key,value,remove){entered();await gate;return store.setData(key,value,remove);},getData:key=>store.getData(key),flush:()=>store.flush()});const call=method=>(...args)=>Promise.resolve(rpc.onRequest(method,...roundTrip(args))).then(roundTrip);
 const adapter=new LocalWorkbenchStorage({}, {getData:call('getData'),setData:call('setData'),flush:call('flush')},{error(){assert.fail('native storage');}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const write=adapter.setData('layout',{tabs:['updated']}),read=adapter.getData('layout',{});await started;let settled=false;read.then(()=>{settled=true;});await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 release();await write;assert.deepEqual(await read,{tabs:['updated']});await adapter.flush();assert.deepEqual(await store.getData('layout'),{found:true,value:{tabs:['updated']}});
}));
test('a queued layout write retains the value supplied at invocation',async()=>{
 let release;const gate=new Promise(resolve=>{release=resolve;}),writes=[];const adapter=new LocalWorkbenchStorage({}, {getData:()=>gate,async setData(key,value,remove){writes.push({key,value,remove});},async flush(){}},{error(){}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const read=adapter.getData('layout',{}),layout={tabs:['first'],active:{index:0}},write=adapter.setData('layout',layout);layout.tabs.push('later');layout.active.index=1;
 release({found:false});await Promise.all([read,write]);assert.deepEqual(writes,[{key:'layout',value:{tabs:['first'],active:{index:0}},remove:false}]);
});
test('a queued layout write snapshots nested values before an earlier write completes',async()=>{
 let release;const gate=new Promise(resolve=>{release=resolve;}),writes=[];const adapter=new LocalWorkbenchStorage({}, {async setData(key,value){writes.push(value);if(writes.length===1)await gate;},async flush(){}},{error(){}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const first=adapter.setData('layout',{tabs:['original']}),next={tabs:['second']},second=adapter.setData('layout',next);next.tabs[0]='mutated';release();await Promise.all([first,second]);assert.deepEqual(writes,[{tabs:['original']},{tabs:['second']}]);
});
test('Theia RPC persists the original queued layout even if the caller mutates its object',async()=>fixture(async({store})=>{
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder');const roundTrip=value=>defaultMsgPack.decode(defaultMsgPack.encode(value));
 let release,entered;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});const rpc=new RpcProxyFactory({async getData(key){entered();await gate;return store.getData(key);},setData:(key,value,remove)=>store.setData(key,value,remove),flush:()=>store.flush()});const call=method=>(...args)=>Promise.resolve(rpc.onRequest(method,...roundTrip(args))).then(roundTrip);
 const adapter=new LocalWorkbenchStorage({}, {getData:call('getData'),setData:call('setData'),flush:call('flush')},{error(){assert.fail('native storage');}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const read=adapter.getData('layout',{});await started;const layout={tabs:['original']},write=adapter.setData('layout',layout);layout.tabs.push('later');release();await Promise.all([read,write]);await adapter.flush();assert.deepEqual(await store.getData('layout'),{found:true,value:{tabs:['original']}});
}));
test('unserializable layout requests retain failure without a native write or false close',async()=>{
 let writes=0;const adapter=new LocalWorkbenchStorage({}, {async setData(){writes++;},async flush(){assert.fail('unresolved write');}},{error(){}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}}),value={};value.self=value;
 let first;await assert.rejects(adapter.setData('layout',value),error=>{first=error;return error instanceof TypeError;});await assert.rejects(adapter.flush(),error=>error===first);assert.equal(writes,0);
});
test('a queued Theia layout snapshot is readable by an independent backend process',async()=>fixture(async({store,env})=>{
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder');const roundTrip=value=>defaultMsgPack.decode(defaultMsgPack.encode(value));
 let release,entered;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});const rpc=new RpcProxyFactory({async getData(key){entered();await gate;return store.getData(key);},setData:(key,value,remove)=>store.setData(key,value,remove),flush:()=>store.flush()});const call=method=>(...args)=>Promise.resolve(rpc.onRequest(method,...roundTrip(args))).then(roundTrip);
 const adapter=new LocalWorkbenchStorage({}, {getData:call('getData'),setData:call('setData'),flush:call('flush')},{error(){assert.fail('native storage');}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 const read=adapter.getData('layout',{});await started;const layout={tabs:['original.cpp'],active:0},write=adapter.setData('layout',layout);layout.tabs.push('later.cpp');layout.active=1;release();await Promise.all([read,write]);await adapter.flush();
 const storePath=require.resolve('../../ynx-workbench/lib/local-workbench-storage-store'),code="const {LocalWorkbenchStorageStore}=require(process.argv[1]);const env=JSON.parse(process.argv[2]);new LocalWorkbenchStorageStore(env).getData('layout').then(value=>process.stdout.write(JSON.stringify(value)),error=>{console.error(error);process.exitCode=1;});";
 const child=spawnSync(process.execPath,['-e',code,storePath,JSON.stringify(env)],{encoding:'utf8'});assert.equal(child.status,0,child.stderr);assert.deepEqual(JSON.parse(child.stdout),{found:true,value:{tabs:['original.cpp'],active:0}});
}));
test('a fresh backend process restores a layout committed by an exited backend',{skip:process.platform!=='darwin',timeout:60000},async()=>fixture(async({env,root})=>{
 const helper=join(root,'helper'),source=fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c',import.meta.url));
 const built=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',source,'-o',helper],{encoding:'utf8',timeout:20000});assert.equal(built.status,0,built.stderr);
 const modules=[require.resolve('../../ynx-workbench/lib/local-workbench-storage-store'),require.resolve('../../ynx-workbench/lib/draft-process-lease'),require.resolve('../../ynx-workbench/lib/local-workbench-storage'),require.resolve('@theia/core/lib/common/messaging/proxy-factory'),require.resolve('@theia/core/lib/common/message-rpc/rpc-message-encoder')];
 const code=`const {LocalWorkbenchStorageStore}=require(process.argv[1]),{withDraftProcessLease}=require(process.argv[2]),{LocalWorkbenchStorage}=require(process.argv[3]),{RpcProxyFactory}=require(process.argv[4]),{defaultMsgPack}=require(process.argv[5]);
 const env=JSON.parse(process.argv[6]),helper=process.argv[7],mode=process.argv[8],store=new LocalWorkbenchStorageStore(env,{processLease:(dir,task)=>withDraftProcessLease(dir,task,helper,'.ynx-ui-commit.lock')}),rpc=new RpcProxyFactory({getData:key=>store.getData(key),setData:(key,value,remove)=>store.setData(key,value,remove),flush:()=>store.flush()}),round=value=>defaultMsgPack.decode(defaultMsgPack.encode(value)),call=method=>(...args)=>Promise.resolve(rpc.onRequest(method,...round(args))).then(round);
 const adapter=new LocalWorkbenchStorage({}, {getData:call('getData'),setData:call('setData'),flush:call('flush')},{error:message=>{throw Error(message);}},{webkit:{messageHandlers:{ynxLocalWorkbench:{}}}});
 (async()=>{if(mode==='write'){const original={tabs:['main.cpp'],active:0};const pending=adapter.setData('layout',original);original.tabs.push('later.cpp');await pending;await adapter.flush();process.stdout.write('committed');}else process.stdout.write(JSON.stringify(await adapter.getData('layout',null)));})().catch(error=>{console.error(error);process.exitCode=1;});`;
 const run=mode=>spawnSync(process.execPath,['-e',code,...modules,JSON.stringify(env),helper,mode],{encoding:'utf8',timeout:20000});const writer=run('write');assert.equal(writer.status,0,writer.stderr);assert.equal(writer.stdout,'committed');
 const reader=run('read');assert.equal(reader.status,0,reader.stderr);assert.deepEqual(JSON.parse(reader.stdout),{tabs:['main.cpp'],active:0});
}));
