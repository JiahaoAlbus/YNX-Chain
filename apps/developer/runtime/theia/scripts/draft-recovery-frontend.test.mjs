import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,realpath,rename,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
const require=createRequire(import.meta.url);
const module={exports:{}};
const rpcModule = {exports:{}};
vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/draft-recovery-rpc.js',import.meta.url),'utf8'),{module:rpcModule,require});
const recoveryRequire = name => name === './draft-recovery-rpc' ? rpcModule.exports : require(name);
vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/draft-recovery.js',import.meta.url),'utf8'),{module,require:recoveryRequire,setTimeout,clearTimeout,Date});
const {DraftRecoveryContribution}=module.exports;
for(const replacement of ['document','editor','disposed'])test(`draft recovery cannot apply an old baseline after ${replacement} changes`,async()=>{
 const uri='file:///project/main.js',hash='a'.repeat(64),entry={uri,baseHash:hash,text:'recovered draft'},applied=[];let release,entered,writes=0;
 const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve),makeDocument=text=>({dirty:false,version:1,getText:()=>text,applySnapshot:value=>applied.push([text,value.value])});
 const oldDocument=makeDocument('old disk'),newDocument=makeDocument('replacement disk'),widget={editor:{document:oldDocument}},editors={all:[],async open(){return widget;}},service={async list(){return{status:'ready',generation:1,entries:[entry]};},async getBaseline(){entered();await gate;return{hash};},async relocate(){writes++;},async upsertSnapshot(){writes++;},async removeSnapshot(){writes++;}};
 const recovery=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{}),pending=recovery.restore();await waiting;
 if(replacement==='document')widget.editor.document=newDocument;else if(replacement==='editor')widget.editor={document:newDocument};else widget.isDisposed=true;release();
 await assert.rejects(pending,/changed during recovery/i);assert.deepEqual(applied,[]);assert.equal(writes,0);
});
for(const failure of ['throw','reject'])test(`a ${failure} from the draft warning permits a later warning without replaying a write`,async()=>{
 let calls=0,writes=0;const uri='untitled:warning-failed',error=Error('original draft outcome unknown');
 const recovery=new DraftRecoveryContribution({all:[]},{upsertSnapshot(){writes++;}},{warn(){if(++calls===1){if(failure==='throw')throw Error('notification unavailable');return Promise.reject(Error('notification unavailable'));}return Promise.resolve();}},{});
 recovery.errors.set(uri,error);recovery.warning(uri,error);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(recovery.warned.has(uri),false);assert.equal(recovery.errors.get(uri),error);recovery.warning(uri,error);await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,2);assert.equal(writes,0);assert.equal(recovery.errors.get(uri),error);
});
test('a late failure from an older draft warning cannot clear the newer warning',async()=>{
 let rejectFirst,calls=0;const uri='untitled:warning-owner',first=Error('first'),second=Error('second');
 const recovery=new DraftRecoveryContribution({all:[]},{},{warn(){return ++calls===1?new Promise((_,reject)=>{rejectFirst=reject;}):Promise.resolve();}},{});
 recovery.warning(uri,first);recovery.warned.delete(uri);recovery.warning(uri,second);rejectFirst(Error('late'));await new Promise(resolve=>setImmediate(resolve));
 assert.equal(recovery.warned.has(uri),true);recovery.warning(uri,second);assert.equal(calls,2);
});
test('an older conflict warning cannot open a recovery copy for a newer failure',async()=>{
 const uri='untitled:stale-warning',first=Object.assign(Error('first'),{code:'RECOVERY_STALE'}),second=Object.assign(Error('second'),{code:'RECOVERY_STALE'});let choose,actions=0,calls=0;
 const recovery=new DraftRecoveryContribution({all:[]},{},{warn(){return ++calls===1?new Promise(resolve=>{choose=resolve;}):Promise.resolve();}},{});
 recovery.tracked.set(uri,{document:{dirty:true}});recovery.errors.set(uri,first);recovery.recoverOpenConflict=()=>{actions++;};recovery.warning(uri,first);
 recovery.clearWarning(uri);recovery.errors.set(uri,second);recovery.warning(uri,second);choose('Open recovery copy');await new Promise(resolve=>setImmediate(resolve));assert.equal(actions,0);
});
test('a failed warning can be shown on a later checkpoint without replaying an unknown draft write',async()=>{
 const uri='untitled:unknown-warning',unknown=Error('original draft outcome unknown');let calls=0,writes=0;
 const document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const recovery=new DraftRecoveryContribution({all:[widget]},{async getBaseline(){return{hash:null};},async upsertSnapshot(){writes++;throw unknown;}},{warn(){if(++calls===1)return Promise.reject(Error('notification unavailable'));return Promise.resolve();}},{});
 recovery.track(widget);const record=recovery.tracked.get(uri);try{
  recovery.checkpoint(uri,record);await recovery.serial;await new Promise(resolve=>setImmediate(resolve));
  assert.equal(writes,1);assert.equal(recovery.errors.get(uri),unknown);recovery.checkpoint(uri,record);await recovery.serial;await new Promise(resolve=>setImmediate(resolve));
  assert.equal(writes,1);assert.equal(calls,2);assert.equal(recovery.errors.get(uri),unknown);
 }finally{clearTimeout(record.timer);}
});
for(const receipt of [undefined,{status:'saved'}, {status:'unchanged',generation:1}])test(`an unconfirmed checkpoint receipt ${JSON.stringify(receipt)} remains unknown and blocks replay`,async()=>{
 const uri='untitled:receipt-check',document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};let writes=0;
 const recovery=new DraftRecoveryContribution({all:[widget]},{async getBaseline(){return{hash:null};},async upsertSnapshot(){writes++;return receipt;}},{warn(){}},{});
 recovery.track(widget);await assert.rejects(recovery.flush(),/acknowledgement|receipt/i);assert.equal(writes,1);assert.equal(recovery.snapshots.has(uri),false);
 await assert.rejects(recovery.flush(),/acknowledgement|receipt/i);assert.equal(writes,1);clearTimeout(recovery.tracked.get(uri).timer);
});
test('an unconfirmed removal receipt retains the known original snapshot and blocks replay',async()=>{
 const uri='untitled:remove-receipt',document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};let removes=0;
 const recovery=new DraftRecoveryContribution({all:[widget]},{async getBaseline(){return{hash:null};},async upsertSnapshot(){return{status:'saved',generation:1};},async removeSnapshot(){removes++;}},{warn(){}},{});
 recovery.track(widget);await recovery.flush();document.dirty=false;document.version++;await assert.rejects(recovery.flush(),/acknowledgement|receipt/i);
 assert.equal(removes,1);assert.equal(recovery.snapshots.get(uri).entry.text,'unsaved');await assert.rejects(recovery.flush(),/acknowledgement|receipt/i);assert.equal(removes,1);clearTimeout(recovery.tracked.get(uri).timer);
});
for(const generation of [1,3])test(`a checkpoint receipt with unexpected generation ${generation} remains unknown`,async()=>{
 const uri='untitled:wrong-generation',document={dirty:true,version:1,text:'first',getText(){return this.text;},onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};let writes=0;
 const recovery=new DraftRecoveryContribution({all:[widget]},{async getBaseline(){return{hash:null};},async upsertSnapshot(){return{status:'saved',generation:++writes===1?1:generation};}},{warn(){}},{});
 recovery.track(widget);await recovery.flush();document.version++;document.text='second';await assert.rejects(recovery.flush(),/acknowledgement|receipt/i);
 assert.equal(recovery.snapshots.get(uri).entry.text,'first');await assert.rejects(recovery.flush(),/acknowledgement|receipt/i);assert.equal(writes,2);clearTimeout(recovery.tracked.get(uri).timer);
});
test('an unchanged removal cannot retire an acknowledged existing draft',async()=>{
 const uri='untitled:unexpected-unchanged',document={dirty:true,version:1,getText:()=> 'draft',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};let removes=0;
 const recovery=new DraftRecoveryContribution({all:[widget]},{async getBaseline(){return{hash:null};},async upsertSnapshot(){return{status:'saved',generation:1};},async removeSnapshot(){removes++;return{status:'unchanged'};}},{warn(){}},{});
 recovery.track(widget);await recovery.flush();document.dirty=false;document.version++;await assert.rejects(recovery.flush(),/acknowledgement|receipt/i);assert.equal(recovery.snapshots.get(uri).entry.text,'draft');
 await assert.rejects(recovery.flush(),/acknowledgement|receipt/i);assert.equal(removes,1);clearTimeout(recovery.tracked.get(uri).timer);
});
for(const generation of [1,3])test(`a removal receipt with unexpected generation ${generation} retains the prior draft`,async()=>{
 const uri='untitled:wrong-removal-generation',document={dirty:true,version:1,getText:()=> 'draft',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};let removes=0;
 const recovery=new DraftRecoveryContribution({all:[widget]},{async getBaseline(){return{hash:null};},async upsertSnapshot(){return{status:'saved',generation:1};},async removeSnapshot(){removes++;return{status:'saved',generation};}},{warn(){}},{});
 recovery.track(widget);await recovery.flush();document.dirty=false;document.version++;await assert.rejects(recovery.flush(),/acknowledgement|receipt/i);assert.equal(recovery.snapshots.get(uri).entry.text,'draft');
 await assert.rejects(recovery.flush(),/acknowledgement|receipt/i);assert.equal(removes,1);clearTimeout(recovery.tracked.get(uri).timer);
});
test('a saved removal receipt is not accepted for an absent original snapshot',async()=>{
 const uri='untitled:no-original-snapshot';let removals=0;
 const recovery=new DraftRecoveryContribution({all:[]},{async removeSnapshot(_uri,expected){assert.equal(expected,null);removals++;return{status:'saved',generation:1};}},{warn(){}},{});
 recovery.removeClean(uri);await recovery.serial;assert.match(recovery.errors.get(uri)?.message,/acknowledgement|receipt/i);
 recovery.removeClean(uri);await recovery.serial;assert.equal(removals,1);
});
test('a missing checkpoint receipt through the real RPC proxy cannot authorize close or replay',async()=>{
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory');let writes=0;
 const factory=new RpcProxyFactory(rpcModule.exports.createDraftApi({async getBaseline(){return{hash:null};},async upsertSnapshot(){writes++;}}));
 const service=Object.fromEntries(['getBaseline','upsertSnapshot'].map(method=>[method,(...args)=>factory.onRequest(method,...args)]));
 const uri='untitled:rpc-missing-receipt',document={dirty:true,version:1,getText:()=> 'retained',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const recovery=new DraftRecoveryContribution({all:[widget]},service,{warn(){}},{});recovery.track(widget);
 await assert.rejects(recovery.flush(),/acknowledgement|receipt/i);assert.equal(writes,1);assert.equal(recovery.snapshots.has(uri),false);
 await assert.rejects(recovery.flush(),/acknowledgement|receipt/i);assert.equal(writes,1);clearTimeout(recovery.tracked.get(uri).timer);
});
test('a missing recovery migration removal receipt keeps restoration unavailable',async()=>{
 const original={uri:'file:///project/main.cpp',text:'unsaved',baseHash:'a'.repeat(64)};let copies=0,removals=0;
 const service={async list(){return{status:'ready',generation:2,entries:[original]};},async getBaseline(){return{hash:'b'.repeat(64)};},async upsertSnapshot(){copies++;return{status:'saved',generation:3};},async removeSnapshot(){removals++;}};
 const editors={all:[],onCreated(){},async open(uri){return{editor:{document:uri.scheme==='file'?{dirty:false,version:1,getText:()=> 'new disk text'}:{dirty:false,applySnapshot(){}}}};}},recovery=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{reachedState:async()=>{}});
 recovery.onStart();await assert.rejects(recovery.whenRestored(),/acknowledgement|receipt/i);assert.equal(copies,1);assert.equal(removals,1);assert.equal(recovery.snapshots.size,1);
 await assert.rejects(recovery.whenRestored(),/acknowledgement|receipt/i);assert.equal(copies,1);assert.equal(removals,1);
});
test('a confirmed prewrite busy checkpoint offers an explicit retry for the current edit',async()=>{
 const uri='untitled:busy',busy=Object.assign(Error('drafts busy'),{code:'RECOVERY_BUSY'}),writes=[];let choose,offered,attempts=0;
 const document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const service={async getBaseline(){return{hash:null};},async upsertSnapshot(entry){attempts++;if(attempts===1)throw busy;writes.push(entry.text);return{status:'saved',generation:1};}};
 const contribution=new DraftRecoveryContribution({all:[widget]},service,{warn(_message,action){offered=action;return new Promise(resolve=>choose=resolve);}},{});
 contribution.track(widget);contribution.checkpoint(uri,contribution.tracked.get(uri));await contribution.serial;
 assert.equal(offered,'Retry draft backup');choose(offered);await new Promise(resolve=>setImmediate(resolve));await contribution.serial;
 assert.deepEqual(writes,['unsaved']);assert.equal(attempts,2);assert.equal(contribution.errors.has(uri),false);
 clearTimeout(contribution.tracked.get(uri).timer);
});
test('a delayed busy retry cannot replay a superseding unknown write',async()=>{
 const uri='untitled:busy-unknown',busy=Object.assign(Error('drafts busy'),{code:'RECOVERY_BUSY'}),unknown=Error('original write unknown');let choose,offered,attempts=0;
 const document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{async getBaseline(){return{hash:null};},async upsertSnapshot(){attempts++;throw busy;}},{warn(_message,action){offered=action;return new Promise(resolve=>choose=resolve);}},{ });
 contribution.track(widget);contribution.checkpoint(uri,contribution.tracked.get(uri));await contribution.serial;
 assert.equal(offered,'Retry draft backup');contribution.errors.set(uri,unknown);choose(offered);await new Promise(resolve=>setImmediate(resolve));await contribution.serial;
 assert.equal(attempts,1);assert.equal(contribution.errors.get(uri),unknown);clearTimeout(contribution.tracked.get(uri).timer);
});
test('a closed dirty editor can retry its confirmed prewrite busy backup',async()=>{
 const uri='untitled:closed-busy',busy=Object.assign(Error('drafts busy'),{code:'RECOVERY_BUSY'}),written=[];let dispose,choose,offered,attempts=0;
 const document={dirty:true,version:1,getText:()=> 'closed edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(fn){dispose=fn;}};
 const service={async getBaseline(){return{hash:null};},async upsertSnapshot(entry){attempts++;if(attempts===1)throw busy;written.push(entry.text);return{status:'saved',generation:1};}};
 const contribution=new DraftRecoveryContribution({all:[widget]},service,{warn(_message,action){offered=action;return new Promise(resolve=>choose=resolve);}},{ });
 contribution.track(widget);dispose();await contribution.serial;assert.equal(offered,'Retry draft backup');assert.equal(attempts,1);
 choose(offered);await new Promise(resolve=>setImmediate(resolve));await contribution.serial;
 assert.deepEqual(written,['closed edit']);assert.equal(attempts,2);assert.equal(contribution.detachedCheckpoints.has(uri),false);
});
test('an open-editor retry remains usable after that editor closes',async()=>{
 const uri='untitled:close-after-warning',written=[];let dispose,choose,offered,attempts=0;
 const document={dirty:true,version:1,getText:()=> 'preserved edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(fn){dispose=fn;}};
 const service={async getBaseline(){return{hash:null};},async upsertSnapshot(entry){attempts++;if(attempts<=2)throw Object.assign(Error('drafts busy'),{code:'RECOVERY_BUSY'});written.push(entry.text);return{status:'saved',generation:1};}};
 const contribution=new DraftRecoveryContribution({all:[widget]},service,{warn(_message,action){offered=action;return new Promise(resolve=>choose=resolve);}},{ });
 contribution.track(widget);contribution.checkpoint(uri,contribution.tracked.get(uri));await contribution.serial;assert.equal(offered,'Retry draft backup');
 dispose();await contribution.serial;assert.equal(attempts,2);choose(offered);await new Promise(resolve=>setImmediate(resolve));await contribution.serial;
 assert.deepEqual(written,['preserved edit']);assert.equal(attempts,3);assert.equal(contribution.detachedCheckpoints.has(uri),false);
});
test('an old editor retry cannot replay an unknown write after the editor closes',async()=>{
 const uri='untitled:close-unknown',unknown=Error('original write outcome unknown');let dispose,choose,offered,attempts=0;
 const document={dirty:true,version:1,getText:()=> 'preserved edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(fn){dispose=fn;}};
 const service={async getBaseline(){return{hash:null};},async upsertSnapshot(){attempts++;if(attempts===1)throw Object.assign(Error('drafts busy'),{code:'RECOVERY_BUSY'});throw unknown;}};
 const contribution=new DraftRecoveryContribution({all:[widget]},service,{warn(_message,action){if(action){offered=action;return new Promise(resolve=>choose=resolve);}}},{ });
 contribution.track(widget);contribution.checkpoint(uri,contribution.tracked.get(uri));await contribution.serial;dispose();await contribution.serial;
 assert.equal(contribution.errors.get(uri),unknown);choose(offered);await new Promise(resolve=>setImmediate(resolve));await contribution.serial;
 assert.equal(attempts,2);assert.equal(contribution.errors.get(uri),unknown);assert.equal(contribution.detachedCheckpoints.get(uri).size,1);
});
test('a delayed closed-editor retry cannot overwrite a newer detached capture',async()=>{
 const uri='untitled:closed-newer',busy=Object.assign(Error('drafts busy'),{code:'RECOVERY_BUSY'});let dispose,choose,offered,attempts=0;
 const document={dirty:true,version:1,getText:()=> 'old edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(fn){dispose=fn;}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{async getBaseline(){return{hash:null};},async upsertSnapshot(){attempts++;throw busy;}},{warn(_message,action){offered=action;return new Promise(resolve=>choose=resolve);}},{ });
 contribution.track(widget);dispose();await contribution.serial;assert.equal(offered,'Retry draft backup');
 contribution.detachedCheckpoints.get(uri).add({text:'new edit',state:'retry'});choose(offered);await new Promise(resolve=>setImmediate(resolve));await contribution.serial;
 assert.equal(attempts,1);assert.deepEqual([...contribution.detachedCheckpoints.get(uri)].map(entry=>entry.text),['old edit','new edit']);
});
test('the editor retries a busy original draft broker through the recovery API',async()=>{
 const {createHash}=require('node:crypto'),hash=bytes=>createHash('sha256').update(bytes).digest('hex');
 const {WindowsBrokeredDraftStore}=require('../../ynx-workbench/lib/windows-brokered-draft-store.cjs');
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:'C:\\project',YNX_LOCAL_PROFILE:'C:\\profile',THEIA_CONFIG_DIR:'C:\\profile',YNX_LOCAL_PROJECT_ID:'12345678-1234-1234-1234-123456789abc'};
 const records=new Map();let busy=true,commits=0,choose,offered;
 const channel={async draftCheck(){},async draftBaseline(){return{exists:false,hash:null};},async draftManifest(){if(busy){busy=false;throw Object.assign(Error('sharing violation'),{code:'PROJECT_DRAFT_BUSY'});}return [...records].map(([name,bytes])=>({name,sha256:hash(bytes)}));},async draftRead(name){return records.get(name);},async draftCommit(target,_id,bytes,expected){assert.equal(expected.length,records.size);records.set(target,Buffer.from(bytes));commits++;return{saved:true,generation:JSON.parse(bytes).data.generation,sha256:hash(bytes)};},close(){}};
 const store=new WindowsBrokeredDraftStore(channel,env),uri='untitled:real-broker-retry',document={dirty:true,version:1,getText:()=> 'new edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},rpcModule.exports.createDraftApi(store),{warn(_message,action){offered=action;return new Promise(resolve=>choose=resolve);}},{ });
 contribution.track(widget);contribution.checkpoint(uri,contribution.tracked.get(uri));await contribution.serial;
 assert.equal(commits,0);assert.equal(offered,'Retry draft backup');choose(offered);await new Promise(resolve=>setImmediate(resolve));await contribution.serial;
 assert.equal(commits,1);assert.equal((await store.list()).entries[0].text,'new edit');clearTimeout(contribution.tracked.get(uri).timer);
});
test('a recovered save backup is durably recorded before its editor is opened',async()=>{
 const events=[];let snapshot;
 const contribution=new DraftRecoveryContribution({async open(uri){events.push('open');return {editor:{document:{dirty:false,applySnapshot(value){snapshot=value.value;events.push('apply');}}}}; }},
  {async upsertSnapshot(entry,expected){events.push('backup');assert.equal(expected,null);assert.equal(entry.text,'original text');return {status:'saved',generation:1};}}, {}, {});
 contribution.restoration=Promise.resolve('ready');const uri=await contribution.createRecoveryCopy('original text','main.cpp');
 assert.match(uri,/^untitled:/);assert.deepEqual(events,['backup','open','apply']);assert.equal(snapshot,'original text');assert.equal(contribution.snapshots.get(uri).entry.text,'original text');
});
test('an unknown recovery-copy acknowledgement never opens an unbacked editor',async()=>{
 let opens=0;const contribution=new DraftRecoveryContribution({async open(){opens++;}}, {async upsertSnapshot(){throw Error('receipt lost');}}, {}, {});
 contribution.restoration=Promise.resolve('ready');await assert.rejects(contribution.createRecoveryCopy('text','file'),/receipt lost/);assert.equal(opens,0);assert.equal(contribution.errors.size,1);
});
test('a queued interrupted-save copy cannot write through a different project draft broker',async()=>{
 const {createHash}=require('node:crypto'),hash=bytes=>createHash('sha256').update(bytes).digest('hex');
 const {WindowsBrokeredDraftStore}=require('../../ynx-workbench/lib/windows-brokered-draft-store.cjs');
 const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:'C:\\project',YNX_LOCAL_PROFILE:'C:\\profile',THEIA_CONFIG_DIR:'C:\\profile',YNX_LOCAL_PROJECT_ID:'12345678-1234-1234-1234-123456789abc'};
 const records=new Map();let commits=0,opens=0;
 const channel={async draftCheck(){},async draftManifest(){return [...records].map(([name,bytes])=>({name,sha256:hash(bytes)}));},async draftRead(name){return records.get(name);},async draftCommit(target,_id,bytes){records.set(target,Buffer.from(bytes));commits++;return{saved:true,generation:JSON.parse(bytes).data.generation,sha256:hash(bytes)};},close(){}};
 const store=new WindowsBrokeredDraftStore(channel,env),api=rpcModule.exports.createDraftApi(store);
 const contribution=new DraftRecoveryContribution({async open(){opens++;return {editor:{document:{dirty:false,applySnapshot(){}}}};}},api,{},{});
 contribution.restoration=Promise.resolve('ready');
 await assert.rejects(contribution.createRecoveryCopy('original','main.cpp','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),/original local project changed/i);
 assert.equal(commits,0);assert.equal(opens,0);assert.equal(records.size,0);
 await contribution.createRecoveryCopy('original','main.cpp',env.YNX_LOCAL_PROJECT_ID);
 assert.equal(commits,1);assert.equal(opens,1);assert.equal((await store.list()).entries[0].text,'original');
});
test('a project-bound recovery copy fails closed if an older draft service lacks its RPC',async()=>{
 let writes=0;const contribution=new DraftRecoveryContribution({}, {async upsertSnapshot(){writes++;}}, {}, {});
 contribution.restoration=Promise.resolve('ready');await assert.rejects(contribution.createRecoveryCopy('original','main.cpp','original-project'));
 assert.equal(writes,0);
});
for (const stage of ['write', 'editor']) test(`project replacement during recovery ${stage} retains the backup without displaying it`,async()=>{
 const {WindowsSaveRecovery}=require('../../ynx-workbench/lib/windows-save-recovery');
 const current={mode:'local',platform:'win32',workspace:'C:\\project',projectId:'original'},row={Id:'a'.repeat(32),Path:'src/main.cpp',OriginalSha256:'b'.repeat(64),State:'missing'};
 let release,started,opens=0,applied=0,saved;const ready=new Promise(resolve=>started=resolve),notices=[];
 const wait=()=>new Promise(resolve=>{release=resolve;started();});
 const drafts=new DraftRecoveryContribution({async open(){opens++;if(stage==='editor')await wait();return{editor:{document:{dirty:false,applySnapshot(){applied++;}}}};}},
  {async upsertProjectRecoveryCopy(entry,id){assert.equal(id,'original');saved=entry;if(stage==='write')await wait();return{status:'saved',generation:1};}}, {}, {});
 drafts.restoration=Promise.resolve('ready');
 const view=new WindowsSaveRecovery({async getContext(){return current;}},{async list(){return[row];},async backup(){return btoa('original text');}},
  {warn:value=>notices.push(value),info:value=>notices.push(value)},{async show(items){return items[0];}},drafts);
 await view.initialize();const opening=view.openCopy();await ready;current.projectId='replacement';release();await opening;
 assert.equal(applied,0);assert.equal(opens,stage==='editor'?1:0);assert.equal(saved.text,'original text');assert.equal(drafts.snapshots.get(saved.uri).entry.text,'original text');
 assert.match(notices.at(-1),/project changed/i);assert.equal(view.copyAttempts.has(row.Id),true);
});
test('selected interrupted save backup becomes a durable original draft through the real recovery owner',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-save-backup-recovery-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()});
 let displayed;const recovery=new DraftRecoveryContribution({async open(){return{editor:{document:{dirty:false,applySnapshot(value){displayed=value.value;}}}};}},rpcModule.exports.createDraftApi(store),{},{});
 recovery.restoration=Promise.resolve('ready');const {WindowsSaveRecovery}=require('../../ynx-workbench/lib/windows-save-recovery');
 const row={Id:'a'.repeat(32),Path:'src/main.cpp',OriginalSha256:'b'.repeat(64),State:'missing'},original=Buffer.from('retained backup');let reads=0;
 const view=new WindowsSaveRecovery({async getContext(){return{mode:'local',platform:'win32',workspace:'C:\\project'};}},
  {async list(){return[row];},async backup(){reads++;return original.toString('base64');}}, {warn(){},info(){}}, {async show(items){return items[0];}}, recovery);
 await view.initialize();await view.openCopy();const listing=await store.list();assert.equal(listing.status,'ready');assert.equal(listing.entries.length,1);
 assert.equal(listing.entries[0].text,'retained backup');assert.match(listing.entries[0].uri,/^untitled:/);assert.equal(displayed,'retained backup');assert.equal(reads,1);assert.equal(original.toString(),'retained backup');
});
test('user-selected editor conflict copy is persisted through the original draft owner',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-conflict-copy-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()});
 let opened;const displayed=new Promise(resolve=>opened=resolve);
 const recovery=new DraftRecoveryContribution({async open(){return{editor:{document:{dirty:false,applySnapshot(value){opened(value.value);}}}};}},rpcModule.exports.createDraftApi(store),{},{});
 recovery.restoration=Promise.resolve('ready');const {createConflictNotifier}=require('../../ynx-workbench/lib/windows-identified-editor');
 const notifier=createConflictNotifier({async warn(_message,action){return action;},info(){}},recovery);
 const URI=require('@theia/core/lib/common/uri').default;notifier.notify(new URI('file:///C:/project/main.cpp'),'unsaved edits');
 assert.equal(await displayed,'unsaved edits');const state=await store.list();assert.equal(state.status,'ready');assert.equal(state.entries.length,1);
 assert.equal(state.entries[0].text,'unsaved edits');assert.match(state.entries[0].uri,/^untitled:/);notifier.dispose();
});
test('a new workbench never asks a server without snapshot removal to remove a draft by URI',async()=>{
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory');let legacyRemovals=0;
 const legacy=new RpcProxyFactory({async getBaseline(){return {hash:null};},async upsertSnapshot(){return {status:'saved',generation:1};},async remove(){legacyRemovals++;}});
 const service=Object.fromEntries(['getBaseline','upsertSnapshot','remove','removeSnapshot'].map(method=>[method,(...args)=>legacy.onRequest(method,...args)]));
 const uri='untitled:legacy',document={dirty:true,version:1,getText:()=> 'draft',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};const contribution=new DraftRecoveryContribution({all:[widget]},service,{warn(){}},{});contribution.track(widget);await contribution.flush();document.dirty=false;document.version++;
 await assert.rejects(contribution.flush());assert.equal(legacyRemovals,0);
});
test('a new workbench refuses an older server that cannot compare draft writes',async()=>{
 let writes=0;const legacy={async getBaseline(){return{hash:null};},async upsert(){writes++;}};
 const document={dirty:true,version:1,getText:()=> 'draft',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=> 'untitled:old-server'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},legacy,{warn(){}},{});contribution.track(widget);
 await assert.rejects(contribution.flush(),/upsertSnapshot/);assert.equal(writes,0);
});
test('an older workbench cannot replace drafts through the new RPC server',async()=>{
 let writes=0;const api=rpcModule.exports.createDraftApi({async upsert(){writes++;}});
 await assert.rejects(api.upsert({uri:'untitled:old-client',text:'stale',baseHash:null}),/cannot safely update/);assert.equal(writes,0);
});
test('a legacy workbench cannot remove a draft through the new RPC server',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-old-client-')));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),entry={uri:'untitled:legacy',text:'retained',baseHash:null};await store.upsert(entry);
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),server=new RpcProxyFactory(rpcModule.exports.createDraftApi(store));await assert.rejects(server.onRequest('remove',entry.uri),/changed/);assert.deepEqual((await store.list()).entries,[entry]);
});
test('an older workbench cannot remove a newer workbench draft on save',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-two-windows-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'saved');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),lease=async(_directory,task)=>task(),a=new DraftRecoveryStore({workspace,profile,processLease:lease}),b=new DraftRecoveryStore({workspace,profile,processLease:lease}),uri=require('node:url').pathToFileURL(file).toString();
 const document={dirty:true,version:1,getText:()=> 'first draft',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},rpcModule.exports.createDraftApi(a),{warn(){}},{});contribution.track(widget);await contribution.flush();
 const original=(await b.list()).entries[0];await b.upsert({...original,text:'newer draft'});document.dirty=false;document.version++;
 await assert.rejects(contribution.flush(),/changed/);assert.equal((await b.list()).entries[0].text,'newer draft');assert.equal(await readFile(file,'utf8'),'saved');
});
test('a stale draft removal preserves another workbench and lets later edits reach conflict handling',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-stale-remove-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'saved');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),lease=async(_directory,task)=>task(),a=new DraftRecoveryStore({workspace,profile,processLease:lease}),b=new DraftRecoveryStore({workspace,profile,processLease:lease}),uri=require('node:url').pathToFileURL(file).toString();
 let dirtyChanged;const warnings=[];const document={dirty:true,version:1,text:'first draft',getText(){return this.text;},onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},rpcModule.exports.createDraftApi(a),{warn(...args){warnings.push(args);}},{ });contribution.track(widget);await contribution.flush();
 const previous=(await b.list()).entries[0];await b.upsert({...previous,text:'newer draft'});
 document.dirty=false;document.version++;dirtyChanged();await assert.rejects(contribution.flush(),/changed/);assert.equal(contribution.prewriteErrors.has(uri),true);assert.equal(warnings.length,1);assert.equal(warnings[0].length,1);
 document.dirty=true;document.version++;document.text='later unsaved edit';dirtyChanged();await assert.rejects(contribution.flush(),/changed/);
 assert.equal(warnings.length,2);assert.equal(warnings[1][1],'Open recovery copy');assert.equal(contribution.prewriteErrors.has(uri),true);assert.equal((await b.list()).entries[0].text,'newer draft');assert.equal(document.text,'later unsaved edit');assert.equal(await readFile(file,'utf8'),'saved');
});
test('two workbenches with the same baseline cannot overwrite each other’s drafts',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-write-conflict-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),lease=async(_directory,task)=>task(),a=new DraftRecoveryStore({workspace,profile,processLease:lease}),b=new DraftRecoveryStore({workspace,profile,processLease:lease}),uri=require('node:url').pathToFileURL(file).toString();
 const make=(store,text)=>{const document={dirty:true,version:1,getText:()=>text,onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};const widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};const contribution=new DraftRecoveryContribution({all:[widget]},rpcModule.exports.createDraftApi(store),{warn(){}},{});contribution.track(widget);return contribution;};
 const first=make(a,'first draft'),second=make(b,'second draft');await first.flush();await assert.rejects(second.flush(),/changed|review/i);
 assert.equal(second.prewriteErrors.has(uri),true);await assert.rejects(second.flush(),/changed|review/i);
 assert.equal((await a.list()).entries[0].text,'first draft');assert.equal(await readFile(file,'utf8'),'disk');
});
test('a closed conflicting draft is recovered separately without replacing the other workbench',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-conflict-copy-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),lease=async(_directory,task)=>task(),a=new DraftRecoveryStore({workspace,profile,processLease:lease}),b=new DraftRecoveryStore({workspace,profile,processLease:lease}),uri=require('node:url').pathToFileURL(file).toString();
 let close,copy;const document={dirty:true,version:1,getText:()=> 'second draft',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(fn){close=fn;}};
 const editors={all:[widget],async open(resource){const doc={dirty:false,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;}};copy={uri:resource.toString(),editor:{document:doc}};return copy;}};
 const saved={uri,text:'first draft',baseHash:null};await a.upsertSnapshot(saved,null);
 const recovery=new DraftRecoveryContribution(editors,rpcModule.exports.createDraftApi(b),{warn(){}},{});recovery.track(widget);await assert.rejects(recovery.flush(),/changed/);
 close();await recovery.serial;editors.all=[];await recovery.flush();
 const entries=(await b.list()).entries;assert.equal(entries.find(entry=>entry.uri===uri).text,'first draft');assert.equal(entries.find(entry=>entry.uri===copy.uri).text,'second draft');assert.equal(copy.editor.document.text,'second draft');assert.equal(await readFile(file,'utf8'),'disk');
});
test('an open conflicting editor offers a backed-up recovery copy without changing its text',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-open-conflict-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),uri='untitled:original';
 await store.upsertSnapshot({uri,text:'other draft',baseHash:null},null);let choose,offered,copy;
 const document={dirty:true,version:1,text:'my first edit',getText(){return this.text;},onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const editors={all:[widget],async open(resource){const doc={dirty:false,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;}};copy={uri:resource.toString(),editor:{document:doc}};return copy;}};
 const recovery=new DraftRecoveryContribution(editors,rpcModule.exports.createDraftApi(store),{warn(_message,action){offered=action;return new Promise(resolve=>choose=resolve);}},{});recovery.track(widget);
 await assert.rejects(recovery.flush(),/changed/);assert.equal(offered,'Open recovery copy');document.text='latest edit';document.version++;choose(offered);
 await new Promise(resolve=>setImmediate(resolve));await recovery.serial;
 assert.equal(document.text,'latest edit');assert.equal(document.dirty,true);assert.equal(copy.editor.document.text,'latest edit');
 const entries=(await store.list()).entries;assert.equal(entries.find(entry=>entry.uri===uri).text,'other draft');assert.equal(entries.find(entry=>entry.uri===copy.uri).text,'latest edit');
});
test('concurrent recovery choices share one copy and an unknown receipt is not replayed',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-open-unknown-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),uri='untitled:original';await store.upsertSnapshot({uri,text:'other draft',baseHash:null},null);
 const api=rpcModule.exports.createDraftApi(store),lost=Error('copy result unknown');let enter,release,copies=0;const started=new Promise(resolve=>enter=resolve),gate=new Promise(resolve=>release=resolve);
 const service={...api,async upsertSnapshot(entry,expected){if(entry.uri===uri)return api.upsertSnapshot(entry,expected);copies++;enter();await gate;await api.upsertSnapshot(entry,expected);throw lost;}};
 const document={dirty:true,version:1,getText:()=> 'my draft',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const editors={all:[widget],async open(){const doc={dirty:false,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;}};return{editor:{document:doc}};}};
 const recovery=new DraftRecoveryContribution(editors,service,{warn(){}},{});recovery.track(widget);await assert.rejects(recovery.flush(),/changed/);
 const first=recovery.recoverOpenConflict(uri),second=recovery.recoverOpenConflict(uri);assert.equal(first,second);await started;release();await assert.rejects(first,error=>error===lost);
 await assert.rejects(recovery.recoverOpenConflict(uri),/no longer current/);assert.equal(copies,1);assert.deepEqual((await store.list()).entries.map(entry=>entry.text).sort(),['my draft','other draft']);
});
test('a lost conflicting-copy receipt never replays or retires either draft',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-conflict-unknown-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),uri='untitled:original';
 await store.upsertSnapshot({uri,text:'other draft',baseHash:null},null);const api=rpcModule.exports.createDraftApi(store),lost=Error('copy receipt lost');let close,copies=0;
 const document={dirty:true,version:1,getText:()=> 'my draft',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(fn){close=fn;}};
 const editors={all:[widget],async open(){const doc={dirty:false,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;}};return{editor:{document:doc}};}};
 const service={...api,async upsertSnapshot(entry,expected){if(entry.uri!==uri){copies++;await api.upsertSnapshot(entry,expected);throw lost;}return api.upsertSnapshot(entry,expected);}};
 const recovery=new DraftRecoveryContribution(editors,service,{warn(){}},{});recovery.track(widget);await assert.rejects(recovery.flush(),/changed/);close();await recovery.serial;editors.all=[];
 await assert.rejects(recovery.flush(),error=>error===lost);await assert.rejects(recovery.flush(),error=>error===lost);assert.equal(copies,1);
 const entries=(await store.list()).entries;assert.deepEqual(entries.map(entry=>entry.text).sort(),['my draft','other draft']);
});
test('a workbench removes its own unchanged draft after saving',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-saved-')));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'saved');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),uri=require('node:url').pathToFileURL(file).toString();
 const document={dirty:true,version:1,getText:()=> 'draft',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};const widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},rpcModule.exports.createDraftApi(store),{warn(){}},{});contribution.track(widget);await contribution.flush();document.dirty=false;document.version++;await contribution.flush();assert.deepEqual((await store.list()).entries,[]);assert.equal(await readFile(file,'utf8'),'saved');
});
test('close flush waits for a draft operation appended while an earlier one is pending',async()=>{
 let releaseFirst,releaseSecond,enteredSecond;const first=new Promise(resolve=>releaseFirst=resolve),second=new Promise(resolve=>releaseSecond=resolve),started=new Promise(resolve=>enteredSecond=resolve);
 const contribution=new DraftRecoveryContribution({}, {}, {warn(){}},{});
 contribution.enqueue('file:///project/a.cpp',()=>first);
 let closed=false;const closing=contribution.flush().then(()=>closed=true);
 contribution.enqueue('file:///project/b.cpp',async()=>{enteredSecond();await second;});
 releaseFirst();await started;await new Promise(resolve=>setImmediate(resolve));assert.equal(closed,false);
 releaseSecond();await closing;assert.equal(closed,true);
});
test('close flush detects an editor becoming dirty before its delayed event',async()=>{let mockDraftGeneration=2;
 let release,entered;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),writes=[];
 const document={dirty:false,version:1,getText:()=> 'new unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push(entry.text);return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(){writes.push('removed');return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});contribution.track(widget);
 contribution.enqueue('file:///project/other.cpp',async()=>{entered();await gate;});await started;const closing=contribution.flush();document.dirty=true;document.version++;release();
 await closing;assert.deepEqual(writes,['new unsaved']);document.dirty=false;await contribution.flush();assert.deepEqual(writes,['new unsaved','removed']);
});
test('close flush removes a saved draft when its clean event is delayed during baseline lookup',async()=>{let mockDraftGeneration=2;
 let release;const baseline=new Promise(resolve=>release=resolve),actions=[];
 const document={dirty:true,version:1,getText:()=> 'saved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:()=>baseline,async upsertSnapshot(){actions.push('upsert');return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(_uri,expected){actions.push('remove');return expected===null?{status:'unchanged'}:{status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});contribution.track(widget);
 const closing=contribution.flush();await Promise.resolve();document.dirty=false;release({hash:null});await closing;assert.deepEqual(actions,['remove']);
});
test('close flush checkpoints a newer model version even before its change event',async()=>{let mockDraftGeneration=2;
 let release,entered;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),writes=[];
 const document={dirty:true,version:1,text:'first',getText(){return this.text;},onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push(entry.text);if(writes.length===1){entered();await gate;}return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});contribution.track(widget);
 const closing=contribution.flush();await started;document.version++;document.text='second';release();await closing;assert.deepEqual(writes,['first','second']);
});
test('close flush includes an editor opened and edited during a pending checkpoint',async()=>{let mockDraftGeneration=2;
 let release,entered;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),writes=[];
 const editors={all:[]},contribution=new DraftRecoveryContribution(editors,{getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push(entry.text);return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.enqueue('file:///project/other.cpp',async()=>{entered();await gate;});await started;const closing=contribution.flush();
 const document={dirty:false,version:1,getText:()=> 'new editor',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/new.cpp'}),onDispose(){}};editors.all.push(widget);contribution.track(widget);document.dirty=true;document.version++;release();
 await closing;assert.deepEqual(writes,['new editor']);
});
test('closing before any editor opens waits for original draft restoration',async()=>{
 let ready,listed;const gate=new Promise(resolve=>ready=resolve),actions=[];
 const contribution=new DraftRecoveryContribution({all:[],onCreated(){}},{async list(){listed=true;actions.push('list');return {status:'ready',entries:[]};}},{warn(){}},{reachedState:()=>gate});
 contribution.onStart();let finished=false;const closing=contribution.flush().then(()=>finished=true);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(finished,false);assert.equal(listed,undefined);
 ready();await closing;assert.equal(finished,true);assert.deepEqual(actions,['list']);
});
test('closing with no editors preserves a failed original restoration result',async()=>{
 const failure=Error('original draft recovery unavailable');
 const contribution=new DraftRecoveryContribution({all:[],onCreated(){}},{async list(){throw failure;}},{warn(){}},{async reachedState(){}});
 contribution.onStart();await assert.rejects(contribution.flush(),error=>error===failure);
});
test('invalid or unavailable recovery listings cannot open or migrate original drafts',async()=>{
 for(const status of ['unavailable','unexpected',undefined]){
  const actions=[],entry={uri:'file:///project/main.cpp',text:'original draft',baseHash:'a'.repeat(64)};
  const editors={all:[],onCreated(){},async open(){actions.push('open');throw Error('unexpected open');}};
  const service={async list(){return {status,entries:[entry],generation:2};},async upsertSnapshot(){actions.push('write');},async removeSnapshot(){actions.push('remove');}};
  const contribution=new DraftRecoveryContribution(editors,service,{warn(){}},{async reachedState(){}});contribution.onStart();
  await assert.rejects(contribution.whenRestored(),/recovery.*(invalid|unavailable)/i);await assert.rejects(contribution.flush());assert.deepEqual(actions,[]);
 }
});
test('a malformed later draft blocks recovery before any editor or archive changes',async()=>{
 const original={uri:'file:///project/first.cpp',text:'original',baseHash:'a'.repeat(64)};
 for(const invalid of [null,{uri:'file:///project/second.cpp',text:42,baseHash:null},{uri:'file:///project/second.cpp',text:'x',baseHash:'invalid'},{...original},{uri:'https://example.invalid/a',text:'x',baseHash:null}]){
  const actions=[],editors={all:[],async open(){actions.push('open');throw Error('unexpected open');}};
  const service={async list(){return {status:'ready',entries:[original,invalid],generation:2};},async upsertSnapshot(){actions.push('write');},async removeSnapshot(){actions.push('remove');}};
  const contribution=new DraftRecoveryContribution(editors,service,{warn(){}},{});await assert.rejects(contribution.restore(),/recovery.*invalid/i);assert.deepEqual(actions,[]);
 }
});
test('an invalid supplied archive generation cannot drive draft recovery',async()=>{
 for(const generation of [-1,0,1.5,NaN,'2',Number.MAX_SAFE_INTEGER+1]){
  const actions=[],entry={uri:'file:///project/main.cpp',text:'original draft',baseHash:'a'.repeat(64)};
  const editors={all:[],async open(){actions.push('open');throw Error('unexpected editor access');}};
  const service={async list(){return{status:'ready',generation,entries:[entry]};},async upsertSnapshot(){actions.push('write');},async removeSnapshot(){actions.push('remove');}};
  const contribution=new DraftRecoveryContribution(editors,service,{warn(){}},{});
  await assert.rejects(contribution.restore(),/recovery.*invalid/i);assert.deepEqual(actions,[]);
 }
});
test('draft addresses with query or fragment cannot open or migrate any entry',async()=>{
 for(const uri of ['file:///project/second.cpp?view=other','file:///project/second.cpp#other','untitled:Recovered?view=other','untitled:Recovered#other']){
  const actions=[],entries=[{uri:'file:///project/first.cpp',text:'first',baseHash:null},{uri,text:'second',baseHash:null}];
  const editors={all:[],async open(){actions.push('open');throw Error('unexpected editor access');}};
  const service={async list(){return{status:'ready',generation:2,entries};},async upsertSnapshot(){actions.push('write');},async removeSnapshot(){actions.push('remove');}};
  await assert.rejects(new DraftRecoveryContribution(editors,service,{warn(){}},{}).restore(),/recovery.*invalid/i);assert.deepEqual(actions,[]);
 }
});
test('a dirty editor cannot overwrite an original draft while startup restoration is pending',async()=>{let mockDraftGeneration=2;
 let markReady;const ready=new Promise(resolve=>markReady=resolve),actions=[],source='file:///project/main.cpp';
 const document={dirty:true,version:2,getText:()=> 'new edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=>source}),onDispose(){},isDisposed:false};
 const editors={all:[widget],onCreated(){},async open(uri){if(uri.scheme==='file')return widget;return {editor:{document:{dirty:false,applySnapshot(value){actions.push(['apply',value.value]);}}}};}};
 const service={async list(){actions.push(['list']);return {status:'ready',entries:[{uri:source,text:'older draft',baseHash:'a'.repeat(64)}]};},
  async getBaseline(){return {hash:'a'.repeat(64)};},async upsertSnapshot(entry){actions.push(['upsert',entry.uri,entry.text]);return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(uri){actions.push(['remove',uri]);return {status:'saved',generation:++mockDraftGeneration};}};
 const contribution=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{reachedState:()=>ready});contribution.onStart();
 await new Promise(resolve=>setTimeout(resolve,230));assert.deepEqual(actions,[]);
 markReady();await contribution.whenRestored();await contribution.flush();
 const copied=actions.find(row=>row[0]==='upsert'&&row[2]==='older draft');assert.ok(copied);assert.ok(copied[1].startsWith('untitled:'));
 assert.ok(actions.some(row=>row[0]==='upsert'&&row[1]===source&&row[2]==='new edit'));
 assert.ok(actions.findIndex(row=>row===copied)<actions.findIndex(row=>row[0]==='remove'&&row[1]===source));
});
test('a failed startup restoration blocks later dirty checkpoints and preserves the original failure',async()=>{
 const failure=Error('original recovery unavailable'),actions=[],source='file:///project/main.cpp';
 const document={dirty:true,version:1,getText:()=> 'edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=>source}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget],onCreated(){}},{async getBaseline(){return {hash:null};},async list(){throw failure;},async upsertSnapshot(){actions.push('upsert');}},
  {warn(){}},{reachedState:async()=>{}});
 contribution.onStart();await assert.rejects(contribution.whenRestored(),error=>error===failure);
 await assert.rejects(contribution.flush(),error=>error===failure);assert.deepEqual(actions,[]);
});
test('two conflicting drafts with the same basename never share a recovered copy',async()=>{let mockDraftGeneration=2;
 const entries=['one','two'].map((dir,i)=>({uri:`file:///project/${dir}/main.cpp`,text:`draft-${i}`,baseHash:'a'.repeat(64)}));
 const state=new Map(entries.map(entry=>[entry.uri,entry])),applied=new Map();
 const editors={all:[],async open(uri){const key=uri.toString();if(uri.scheme==='file')return {editor:{document:{dirty:false,version:1,getText:()=> 'changed'}}};
  return {editor:{document:{dirty:false,applySnapshot(value){applied.set(key,value.value);}}}};}};
 const service={async list(){return {status:'ready',entries:[...state.values()]};},async getBaseline(){return {hash:'b'.repeat(64)};},
  async upsertSnapshot(entry){state.set(entry.uri,entry);return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(uri){state.delete(uri);return {status:'saved',generation:++mockDraftGeneration};}};
 const realNow=Date.now;Date.now=()=>12345;
 try {const contribution=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{});assert.equal(await contribution.restore(),'ready');}
 finally {Date.now=realNow;}
 assert.equal(state.size,2);assert.deepEqual([...state.values()].map(row=>row.text).sort(),['draft-0','draft-1']);assert.equal(applied.size,2);
});
test('a failed recovered-copy notification does not stop remaining original drafts',async()=>{let mockDraftGeneration=2;
 const entries=['one','two'].map(dir=>({uri:`file:///project/${dir}.cpp`,text:dir,baseHash:'a'.repeat(64)})),actions=[];
 const editors={all:[],async open(uri){if(uri.scheme==='file')return {editor:{document:{dirty:false,version:1,getText:()=> 'changed'}}};return {editor:{document:{dirty:false,applySnapshot(value){actions.push(['apply',value.value]);}}}};}};
 const service={async list(){return {status:'ready',entries};},async getBaseline(){return {hash:'b'.repeat(64)};},async upsertSnapshot(entry){actions.push(['upsert',entry.text]);return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(uri){actions.push(['remove',uri]);return {status:'saved',generation:++mockDraftGeneration};}};
 const contribution=new DraftRecoveryContribution(editors,service,{warn(){},info(){throw Error('notification unavailable');}},{});
 assert.equal(await contribution.restore(),'ready');assert.deepEqual(actions.map(row=>row[0]),['apply','upsert','remove','apply','upsert','remove']);
});
test('a recovered filename with a hash is encoded as a path and never a URI fragment',async()=>{let mockDraftGeneration=2;
 const source='file:///project/a%23b.cpp',entries=[{uri:source,text:'unsaved',baseHash:'a'.repeat(64)}],writes=[];
 const editors={all:[],async open(uri){if(uri.scheme==='file')return {editor:{document:{dirty:false,version:1,getText:()=> 'changed'}}};return {editor:{document:{dirty:false,applySnapshot(){}}}};}};
 const service={async list(){return {status:'ready',entries};},async getBaseline(){return {hash:'b'.repeat(64)};},async upsertSnapshot(entry){writes.push(entry);return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(){return {status:'saved',generation:++mockDraftGeneration};}};
 const contribution=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{});await contribution.restore();
 const restored=new URL(writes[0].uri);assert.equal(restored.hash,'');assert.match(restored.pathname,/%23/);
});
test('a preexisting dirty recovered editor is never overwritten or used to retire the original',async()=>{
 const source='file:///project/main.cpp',actions=[];
 const editors={all:[],async open(uri){if(uri.scheme==='file')return {editor:{document:{dirty:false,version:1,getText:()=> 'changed'}}};return {editor:{document:{dirty:true,applySnapshot(){actions.push('overwrite');}}}};}};
 const service={async list(){return {status:'ready',entries:[{uri:source,text:'unsaved',baseHash:'a'.repeat(64)}]};},async getBaseline(){return {hash:'b'.repeat(64)};},async upsertSnapshot(){actions.push('upsert');},async removeSnapshot(){actions.push('remove');}};
 const contribution=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{});
 await assert.rejects(contribution.restore(),/already open/);assert.deepEqual(actions,[]);
});
test('a confirmed deleted original is recovered as a backed-up untitled draft',async()=>{let mockDraftGeneration=2;
 const {FileOperationError}=require('@theia/filesystem/lib/common/files'),actions=[];
 const source='file:///project/deleted.cpp',copy={applySnapshot(value){actions.push(['apply',value.value]);}};
 const editors={async open(uri){if(uri.scheme==='file')throw new FileOperationError('confirmed missing',1);return {editor:{document:copy}};}};
 const service={async list(){return {status:'ready',entries:[{uri:source,text:'unsaved',baseHash:'a'.repeat(64)}]};},
  async upsertSnapshot(entry){actions.push(['upsert',entry.text]);return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(uri){actions.push(['remove',uri]);return {status:'saved',generation:++mockDraftGeneration};}};
 const contribution=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{});
 assert.equal(await contribution.restore(),'ready');assert.deepEqual(actions,[['apply','unsaved'],['upsert','unsaved'],['remove',source]]);
});
test('a missing-looking untyped error never authorizes replacing an original draft',async()=>{
 const failure=Object.assign(Error('not found'),{fileOperationResult:1}),actions=[];
 const service={async list(){return {status:'ready',entries:[{uri:'file:///project/a.cpp',text:'unsaved',baseHash:'a'.repeat(64)}]};},async upsertSnapshot(){actions.push('upsert');},async removeSnapshot(){actions.push('remove');}};
 const contribution=new DraftRecoveryContribution({async open(){throw failure;}},service,{warn(){},info(){}},{});
 await assert.rejects(contribution.restore(),error=>error===failure);assert.deepEqual(actions,[]);
});
test('a deleted original remains recorded if its recovered copy cannot be backed up',async()=>{
 const {FileOperationError}=require('@theia/filesystem/lib/common/files'),failure=Error('backup outcome unknown'),actions=[];
 const service={async list(){return {status:'ready',entries:[{uri:'file:///project/deleted.cpp',text:'unsaved',baseHash:'a'.repeat(64)}]};},async upsertSnapshot(){throw failure;},async removeSnapshot(){actions.push('remove');}};
 const contribution=new DraftRecoveryContribution({async open(uri){if(uri.scheme==='file')throw new FileOperationError('confirmed missing',1);return {editor:{document:{applySnapshot(){}}}};}},service,{warn(){},info(){}},{});
 await assert.rejects(contribution.restore(),error=>error===failure);assert.deepEqual(actions,[]);
});
test('an unresolved draft write cannot be replayed or removed by later queued edits',async()=>{
 const failure=Error('original acknowledgement unknown'),actions=[],uri='file:///project/a.cpp';
 const contribution=new DraftRecoveryContribution({}, {}, {warn(){}},{});
 contribution.enqueue(uri,async()=>{actions.push('original');throw failure;});
 contribution.enqueue(uri,async()=>{actions.push('replay');});
 contribution.enqueue(uri,async()=>{actions.push('remove');});
 await contribution.serial;await assert.rejects(contribution.flush(),error=>error===failure);
 assert.deepEqual(actions,['original']);
});
test('a confirmed prewrite capacity error clears after the user removes a draft',async()=>{
 const actions=[],uri='file:///project/a.cpp',failure=Object.assign(Error('backup full'),{code:'RECOVERY_LIMIT'});
 const contribution=new DraftRecoveryContribution({}, {}, {warn(){}},{});
 contribution.enqueue(uri,async()=>{throw failure;});await contribution.serial;
 await assert.rejects(contribution.flush(),error=>error===failure);
 contribution.enqueue(uri,async()=>actions.push('remove'));await contribution.serial;
 await contribution.flush();assert.deepEqual(actions,['remove']);
});
test('an unknown result after a capacity error remains latched',async()=>{
 const actions=[],uri='file:///project/a.cpp',limit=Object.assign(Error('full'),{code:'RECOVERY_LIMIT'}),unknown=Error('checkpoint unknown');
 const contribution=new DraftRecoveryContribution({}, {}, {warn(){}},{});
 contribution.enqueue(uri,async()=>{throw limit;});contribution.enqueue(uri,async()=>{throw unknown;});
 contribution.enqueue(uri,async()=>actions.push('replay'));await contribution.serial;
 await assert.rejects(contribution.flush(),error=>error===unknown);assert.deepEqual(actions,[]);
});
test('a falsy unresolved result remains latched while a different draft can proceed',async()=>{
 const actions=[],first='file:///project/a.cpp',second='file:///project/b.cpp';
 const contribution=new DraftRecoveryContribution({}, {}, {warn(){}},{});
 contribution.enqueue(first,async()=>{throw undefined;});contribution.enqueue(first,async()=>actions.push('replay'));
 contribution.enqueue(second,async()=>actions.push('other'));await contribution.serial;
 const result=await contribution.flush().then(()=>({ok:true}),error=>({error}));
 assert.equal(Object.hasOwn(result,'error'),true);assert.equal(result.error,undefined);assert.deepEqual(actions,['other']);
});
test('disposing a dirty editor before its debounce still checkpoints its last draft',async()=>{
 let dispose;const written=[],document={dirty:true,version:1,getText:()=> 'latest unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(fn){dispose=fn;}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{async getBaseline(){return {hash:'a'.repeat(64)};},async upsertSnapshot(entry){written.push(entry);}}, {warn(){}},{});
 contribution.track(widget);dispose();await contribution.serial;
 assert.equal(written.length,1);assert.equal(written[0].text,'latest unsaved');assert.equal(written[0].baseHash,'a'.repeat(64));
});
test('a dirty disposed editor retries its captured draft after a confirmed busy lease',async()=>{let mockDraftGeneration=2;
 const busy=Object.assign(Error('original lease busy'),{code:'RECOVERY_BUSY'}),writes=[];let close,attempt=0;
 const document={dirty:true,version:1,getText:()=> 'original unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(fn){close=fn;}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push(entry.text);if(++attempt===1)throw busy;return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.track(widget);close();await contribution.serial;await contribution.flush();assert.deepEqual(writes,['original unsaved','original unsaved']);
});
test('a clean reopened editor with the same text permits the original busy draft to retry',async()=>{let mockDraftGeneration=2;
 const busy=Object.assign(Error('original lease busy'),{code:'RECOVERY_BUSY'}),writes=[];let close,attempt=0;
 const uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),editors={all:[]};
 const document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const first={editor:{document},getResourceUri:resource,onDispose(fn){close=fn;}};editors.all=[first];
 const contribution=new DraftRecoveryContribution(editors,{getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push(entry.text);if(++attempt===1)throw busy;return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.track(first);close();await contribution.serial;
 const reopened={dirty:false,version:1,getText:()=> 'unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const second={editor:{document:reopened},getResourceUri:resource,onDispose(){}};editors.all=[second];contribution.track(second);
 await contribution.flush();assert.deepEqual(writes,['unsaved','unsaved']);assert.equal(contribution.detachedCheckpoints.has(uri),false);
});
test('editing the reopened editor during the original retry retains both snapshots',async()=>{let mockDraftGeneration=2;
 const busy=Object.assign(Error('original lease busy'),{code:'RECOVERY_BUSY'}),writes=[];let close,dirtyChanged,attempt=0,entered,release;
 const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve),uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),editors=recoveredCopyEditors();
 const firstDocument={dirty:true,version:1,getText:()=> 'old',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const first={editor:{document:firstDocument},getResourceUri:resource,onDispose(fn){close=fn;}};editors.all=[first];
 const contribution=new DraftRecoveryContribution(editors,{list:async()=>({status:'ready',entries:[]}),getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push({uri:entry.uri,text:entry.text});if(++attempt===1)throw busy;if(attempt===2){entered();await gate;}return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.track(first);close();await contribution.serial;
 const document={dirty:false,version:1,text:'old',getText(){return this.text;},onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const second={editor:{document},getResourceUri:resource,onDispose(){}};editors.all=[second];contribution.track(second);
 const closing=contribution.flush();await started;document.text='new';document.version++;document.dirty=true;dirtyChanged();release();await closing;
 assert.deepEqual(writes.map(entry=>entry.text),['old','old','old','new']);assert.match(writes[2].uri,/^untitled:/);assert.equal(writes[3].uri,uri);
});
test('a disposed editor retains an unknown checkpoint without dispatching it again',async()=>{
 const unknown=Error('original checkpoint unknown');let close,writes=0;
 const document={dirty:true,version:1,getText:()=> 'original unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(fn){close=fn;}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(){writes++;throw unknown;}},{warn(){}},{});
 contribution.track(widget);close();await contribution.serial;await assert.rejects(contribution.flush(),error=>error===unknown);assert.equal(writes,1);
});
function recoveredCopyEditors(){return {all:[],async open(uri){const document={dirty:false,text:'',getText(){return this.text;},applySnapshot(value){this.text=value.value;this.dirty=true;}};const widget={editor:{document},getResourceUri:()=>uri,isDisposed:false};this.all.push(widget);return widget;}};}
test('a reopened dirty editor preserves a different busy snapshot as a recovered copy',async()=>{let mockDraftGeneration=2;
 const busy=Object.assign(Error('original lease busy'),{code:'RECOVERY_BUSY'}),writes=[];let close,attempt=0;
 const firstDocument={dirty:true,version:1,getText:()=> 'old unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),first={editor:{document:firstDocument},getResourceUri:resource,onDispose(fn){close=fn;}};
 const editors=recoveredCopyEditors();editors.all=[first];const contribution=new DraftRecoveryContribution(editors,{list:async()=>({status:'ready',entries:[]}),getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push({uri:entry.uri,text:entry.text});if(++attempt===1)throw busy;return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.track(first);close();await contribution.serial;
 const secondDocument={dirty:true,version:2,getText:()=> 'new unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const second={editor:{document:secondDocument},getResourceUri:resource,onDispose(){}};editors.all=[second];contribution.track(second);
 await contribution.flush();assert.deepEqual(writes.map(entry=>entry.text),['old unsaved','old unsaved','new unsaved']);assert.match(writes[1].uri,/^untitled:/);assert.equal(writes[2].uri,uri);assert.equal(contribution.detachedCheckpoints.has(uri),false);
});
test('a busy recovered-copy write retries the same copy without losing either draft',async()=>{let mockDraftGeneration=2;
 const busy=Object.assign(Error('original lease busy'),{code:'RECOVERY_BUSY'}),writes=[];let close,attempt=0,opens=0;
 const uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),editors=recoveredCopyEditors(),open=editors.open;editors.open=async(...args)=>{opens++;return open.apply(editors,args);};
 const contribution=new DraftRecoveryContribution(editors,{list:async()=>({status:'ready',entries:[]}),getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push({uri:entry.uri,text:entry.text});if(++attempt<=2)throw busy;return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 const firstDocument={dirty:true,version:1,getText:()=> 'old',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const first={editor:{document:firstDocument},getResourceUri:resource,onDispose(fn){close=fn;}};editors.all=[first];contribution.track(first);close();await contribution.serial;
 const secondDocument={dirty:true,version:2,getText:()=> 'new',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const second={editor:{document:secondDocument},getResourceUri:resource,onDispose(){}};editors.all=[second];contribution.track(second);await assert.rejects(contribution.flush());await contribution.flush();
 assert.equal(opens,1);assert.equal(writes[1].uri,writes[2].uri);assert.deepEqual(writes.map(value=>value.text),['old','old','old','new']);assert.equal(contribution.detachedCheckpoints.has(uri),false);
});
test('an unknown recovered-copy write retains both drafts and is never replayed',async()=>{
 const busy=Object.assign(Error('original lease busy'),{code:'RECOVERY_BUSY'}),unknown=Error('copy outcome unknown'),writes=[];let close,attempt=0;
 const uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),editors=recoveredCopyEditors();
 const contribution=new DraftRecoveryContribution(editors,{list:async()=>({status:'ready',entries:[]}),getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push(entry.text);if(++attempt===1)throw busy;contribution.errors.set(entry.uri,busy);contribution.prewriteErrors.add(entry.uri);throw unknown;}},{warn(){}},{});
 const firstDocument={dirty:true,version:1,getText:()=> 'old',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const first={editor:{document:firstDocument},getResourceUri:resource,onDispose(fn){close=fn;}};editors.all=[first];contribution.track(first);close();await contribution.serial;
 const secondDocument={dirty:true,version:2,getText:()=> 'new',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const second={editor:{document:secondDocument},getResourceUri:resource,onDispose(){}};editors.all=[second];contribution.track(second);
 await assert.rejects(contribution.flush(),error=>error===unknown);const copyUri=[...contribution.detachedCheckpoints.get(uri)][0].copy.uri;await contribution.enqueue(copyUri,async()=>{writes.push('replayed');});await assert.rejects(contribution.flush(),error=>error===unknown);assert.equal(contribution.errors.get(copyUri),unknown);assert.equal(contribution.prewriteErrors.has(copyUri),false);assert.deepEqual(writes,['old','old']);assert.equal([...contribution.detachedCheckpoints.get(uri)][0].text,'old');assert.equal(secondDocument.getText(),'new');
});
test('editing a recovered copy during a busy write never gets overwritten on retry',async()=>{
 const busy=Object.assign(Error('original lease busy'),{code:'RECOVERY_BUSY'}),writes=[],warnings=[];let close,attempt=0;
 const uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),editors=recoveredCopyEditors();
 const contribution=new DraftRecoveryContribution(editors,{list:async()=>({status:'ready',entries:[]}),getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push(entry.text);if(++attempt<=2)throw busy;}},{warn:value=>warnings.push(value)},{});
 const firstDocument={dirty:true,version:1,getText:()=> 'old',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const first={editor:{document:firstDocument},getResourceUri:resource,onDispose(fn){close=fn;}};editors.all=[first];contribution.track(first);close();await contribution.serial;
 const secondDocument={dirty:true,version:2,getText:()=> 'new',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const second={editor:{document:secondDocument},getResourceUri:resource,onDispose(){}};editors.all=[second];contribution.track(second);await assert.rejects(contribution.flush());
 const copy=editors.all.find(widget=>widget!==second);copy.editor.document.text='user edited copy';
 await assert.rejects(contribution.flush(),/needs review/);assert.ok(warnings.some(value=>/recovered draft changed/i.test(value)));assert.deepEqual(writes,['old','old']);assert.equal(copy.editor.document.text,'user edited copy');assert.equal([...contribution.detachedCheckpoints.get(uri)][0].text,'old');
});
test('saving different reopened text first preserves the earlier closed snapshot',async()=>{let mockDraftGeneration=2;
 const busy=Object.assign(Error('original lease busy'),{code:'RECOVERY_BUSY'}),actions=[];let close,dirtyChanged;
 const uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),editors=recoveredCopyEditors();let attempts=0;
 const contribution=new DraftRecoveryContribution(editors,{list:async()=>({status:'ready',entries:[]}),getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){actions.push(entry.text);if(++attempts===1)throw busy;return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(_uri,expected){actions.push('remove');return expected===null?{status:'unchanged'}:{status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 const firstDocument={dirty:true,version:1,getText:()=> 'old unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const first={editor:{document:firstDocument},getResourceUri:resource,onDispose(fn){close=fn;}};editors.all=[first];contribution.track(first);close();await contribution.serial;
 const secondDocument={dirty:true,version:2,getText:()=> 'different saved text',onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const second={editor:{document:secondDocument},getResourceUri:resource,onDispose(){}};editors.all=[second];contribution.track(second);secondDocument.dirty=false;dirtyChanged();
 await contribution.flush();assert.deepEqual(actions,['old unsaved','old unsaved','remove']);assert.equal(contribution.detachedCheckpoints.has(uri),false);
});
test('different busy disposed snapshots are preserved as separate recovered copies',async()=>{let mockDraftGeneration=2;
 const busy=Object.assign(Error('original lease busy'),{code:'RECOVERY_BUSY'}),writes=[];let locked=true,close;
 const uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),editors=recoveredCopyEditors();
 const contribution=new DraftRecoveryContribution(editors,{list:async()=>({status:'ready',entries:[]}),getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push({uri:entry.uri,text:entry.text});if(locked)throw busy;return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 for(const text of ['first','second']){const document={dirty:true,version:1,getText:()=>text,onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
  const widget={editor:{document},getResourceUri:resource,onDispose(fn){close=fn;}};editors.all=[widget];contribution.track(widget);close();await contribution.serial;}
 locked=false;await contribution.flush();assert.deepEqual(writes.map(entry=>entry.text),['first','first','second']);assert.ok(writes.slice(1).every(entry=>entry.uri.startsWith('untitled:')));assert.notEqual(writes[1].uri,writes[2].uri);assert.equal(contribution.detachedCheckpoints.has(uri),false);
});
test('identical busy disposed snapshots can safely retry as one draft',async()=>{let mockDraftGeneration=2;
 const busy=Object.assign(Error('original lease busy'),{code:'RECOVERY_BUSY'}),writes=[];let locked=true,close;
 const uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),editors={all:[]};
 const contribution=new DraftRecoveryContribution(editors,{getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push(entry.text);if(locked)throw busy;return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 for(let i=0;i<2;i++){const document={dirty:true,version:1,getText:()=> 'same',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
  const widget={editor:{document},getResourceUri:resource,onDispose(fn){close=fn;}};editors.all=[widget];contribution.track(widget);close();await contribution.serial;}
 locked=false;await contribution.flush();assert.deepEqual(writes,['same','same','same']);assert.equal(contribution.detachedCheckpoints.has(uri),false);
});
test('an unknown disposed checkpoint retains later captured text without replay',async()=>{
 const unknown=Error('original checkpoint unknown'),writes=[];let close;
 const uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),editors={all:[]};
 const contribution=new DraftRecoveryContribution(editors,{getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push(entry.text);throw unknown;}},{warn(){}},{});
 for(const text of ['first','second']){const document={dirty:true,version:1,getText:()=>text,onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
  const widget={editor:{document},getResourceUri:resource,onDispose(fn){close=fn;}};editors.all=[widget];contribution.track(widget);close();await contribution.serial;}
 await assert.rejects(contribution.flush(),error=>error===unknown);assert.deepEqual(writes,['first']);assert.deepEqual([...contribution.detachedCheckpoints.get(uri)].map(entry=>entry.text),['first','second']);
});
test('a late unknown disposed checkpoint retains a newer capture without dispatching it',async()=>{
 const unknown=Error('original checkpoint unknown'),writes=[];let close,reject,entered;const gate=new Promise((_,bad)=>reject=bad),started=new Promise(resolve=>entered=resolve);
 const uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),editors={all:[]};
 const contribution=new DraftRecoveryContribution(editors,{getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push(entry.text);entered();await gate;}},{warn(){}},{});
 for(const text of ['first','second']){const document={dirty:true,version:1,getText:()=>text,onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
  const widget={editor:{document},getResourceUri:resource,onDispose(fn){close=fn;}};editors.all=[widget];contribution.track(widget);close();if(text==='first')await started;}
 reject(unknown);await contribution.serial;await assert.rejects(contribution.flush(),error=>error===unknown);assert.deepEqual(writes,['first']);assert.deepEqual([...contribution.detachedCheckpoints.get(uri)].map(entry=>entry.text),['first','second']);
});
test('a late successful clean removal cannot erase a newer disposed capture',async()=>{let mockDraftGeneration=2;
 const busy=Object.assign(Error('original lease busy'),{code:'RECOVERY_BUSY'}),actions=[];let close,dirtyChanged,release,entered,attempts=0;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),editors={all:[]};
 const contribution=new DraftRecoveryContribution(editors,{getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){actions.push(entry.text);if(++attempts===1)throw busy;return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(_uri,expected){actions.push('remove');entered();await gate;return expected===null?{status:'unchanged'}:{status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 const firstDocument={dirty:true,version:1,getText:()=> 'old',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const first={editor:{document:firstDocument},getResourceUri:resource,onDispose(fn){close=fn;}};editors.all=[first];contribution.track(first);close();await contribution.serial;
 const secondDocument={dirty:true,version:2,text:'old',getText(){return this.text;},onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const second={editor:{document:secondDocument},getResourceUri:resource,onDispose(fn){close=fn;}};editors.all=[second];contribution.track(second);secondDocument.dirty=false;dirtyChanged();await started;
 secondDocument.dirty=true;secondDocument.version++;secondDocument.text='new unsaved';dirtyChanged();close();release();await contribution.serial;await contribution.flush();assert.deepEqual(actions,['old','remove','new unsaved']);
});
test('a failed disposed-editor checkpoint blocks close flush and retains the original failure',async()=>{
 let dispose;const failure=Error('original checkpoint unknown'),document={dirty:true,version:1,getText:()=> 'draft',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(fn){dispose=fn;}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{async getBaseline(){return {hash:null};},async upsertSnapshot(){throw failure;}}, {warn(){}},{});
 contribution.track(widget);dispose();await assert.rejects(contribution.flush(),error=>error===failure);
});
test('a disposed editor prewrite read failure clears after a reopened document is edited and saved',async()=>{let mockDraftGeneration=2;
 const failure=Error('temporary disposed editor read failed'),actions=[];let closeFirst,dirtyChanged,fail=false;
 const firstDocument={dirty:true,version:1,getText(){if(fail)throw failure;return 'original';},onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),first={editor:{document:firstDocument},getResourceUri:resource,onDispose(fn){closeFirst=fn;}};
 const editors={all:[first]},service={getBaseline:async()=>({hash:null}),async upsertSnapshot(){actions.push('upsert');return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(_uri,expected){actions.push('remove');return expected===null?{status:'unchanged'}:{status:'saved',generation:++mockDraftGeneration};}};
 const contribution=new DraftRecoveryContribution(editors,service,{warn(){}},{});contribution.track(first);fail=true;closeFirst();await contribution.serial;await assert.rejects(contribution.flush(),error=>error===failure);
 const secondDocument={dirty:false,version:2,getText:()=> 'saved',onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const second={editor:{document:secondDocument},getResourceUri:resource,onDispose(){}};editors.all=[second];contribution.track(second);secondDocument.dirty=true;dirtyChanged();secondDocument.dirty=false;dirtyChanged();
 await contribution.flush();assert.deepEqual(actions,['remove']);
});
test('a disposed editor read failure cannot clear an earlier unknown draft write',async()=>{
 const unknown=Error('original draft write unknown'),later=Error('later disposed editor read failed'),actions=[];let closeFirst,dirtyChanged,fail=false;
 const firstDocument={dirty:true,version:1,getText(){if(fail)throw later;return 'original';},onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const uri='file:///project/a.cpp',resource=()=>({toString:()=>uri}),first={editor:{document:firstDocument},getResourceUri:resource,onDispose(fn){closeFirst=fn;}};
 const editors={all:[first]},service={getBaseline:async()=>({hash:null}),async removeSnapshot(){actions.push('remove');}};
 const contribution=new DraftRecoveryContribution(editors,service,{warn(){}},{});contribution.track(first);contribution.enqueue(uri,async()=>{throw unknown;});await contribution.serial;fail=true;closeFirst();await contribution.serial;
 const secondDocument={dirty:false,version:2,getText:()=> 'saved',onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const second={editor:{document:secondDocument},getResourceUri:resource,onDispose(){}};editors.all=[second];contribution.track(second);secondDocument.dirty=true;dirtyChanged();secondDocument.dirty=false;dirtyChanged();
 await assert.rejects(contribution.flush(),error=>error===unknown);assert.deepEqual(actions,[]);
});
test('synchronous editor read failure is retained by checkpoint and close barrier',async()=>{
 const failure=Error('original editor read failed'),warnings=[];let fail=false,writes=0;
 const document={dirty:false,version:1,getText(){if(fail)throw failure;return 'original';},onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const uri='file:///project/a.cpp',widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(){writes++;}},{warn:value=>warnings.push(value)},{});
 contribution.track(widget);document.dirty=true;fail=true;assert.doesNotThrow(()=>contribution.checkpoint(uri,contribution.tracked.get(uri)));await contribution.serial;
 await assert.rejects(contribution.flush(),error=>error===failure);assert.equal(writes,0);assert.equal(warnings.length,1);
});
test('a prewrite editor read failure clears after the user saves the document',async()=>{let mockDraftGeneration=2;
 const failure=Error('temporary editor read failed'),actions=[];let fail=false,dirtyChanged;
 const document={dirty:true,version:1,getText(){if(fail)throw failure;return 'saved';},onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const uri='file:///project/a.cpp',widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(){actions.push('upsert');return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(_uri,expected){actions.push('remove');return expected===null?{status:'unchanged'}:{status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.track(widget);fail=true;contribution.checkpoint(uri,contribution.tracked.get(uri));await contribution.serial;await assert.rejects(contribution.flush(),error=>error===failure);
 fail=false;document.dirty=false;dirtyChanged();await contribution.flush();assert.deepEqual(actions,['remove']);
});
test('a prewrite baseline failure clears after the user saves the document',async()=>{let mockDraftGeneration=2;
 const failure=Error('temporary baseline read failed'),actions=[];let fail=true,dirtyChanged;
 const document={dirty:true,version:1,getText:()=> 'saved',onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline(){if(fail)throw failure;return Promise.resolve({hash:null});},async upsertSnapshot(){actions.push('upsert');return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(_uri,expected){actions.push('remove');return expected===null?{status:'unchanged'}:{status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.track(widget);await assert.rejects(contribution.flush(),error=>error===failure);fail=false;document.dirty=false;dirtyChanged();await contribution.flush();assert.deepEqual(actions,['remove']);
});
test('a transient baseline read failure can retry and back up the still-dirty document',async()=>{
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),root=await realpath(await mkdtemp(join(tmpdir(),'ynx-baseline-retry-')));
 try{
  const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.cpp');await mkdir(workspace);await mkdir(profile);await writeFile(file,'saved original');
  const uri=require('node:url').pathToFileURL(file).toString(),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),failure=Error('temporary baseline read failed');let reads=0;
  const document={dirty:true,version:1,getText:()=> 'unsaved edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
  const widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
  const service={getBaseline(...args){if(++reads===1)return Promise.reject(failure);return store.getBaseline(...args);},upsertSnapshot:(entry,expected)=>store.upsertSnapshot(entry,expected)};
  const contribution=new DraftRecoveryContribution({all:[widget]},service,{warn(){}},{});contribution.track(widget);
  await assert.rejects(contribution.flush(),error=>error===failure);await contribution.flush();assert.equal(reads,2);
  assert.equal(await readFile(file,'utf8'),'saved original');assert.deepEqual((await store.list()).entries.map(entry=>({text:entry.text,baseHash:entry.baseHash})),[{text:'unsaved edit',baseHash:null}]);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('a disposed dirty editor retries only its read-only baseline before its original checkpoint',async()=>{let mockDraftGeneration=2;
 const failure=Error('temporary baseline read failed'),writes=[];let reads=0,close;
 const document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(fn){close=fn;}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline(){if(++reads===1)return Promise.reject(failure);return Promise.resolve({hash:null});},async upsertSnapshot(entry){writes.push(entry.text);return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.track(widget);await assert.rejects(contribution.flush(),error=>error===failure);close();await contribution.serial;await contribution.flush();assert.equal(reads,2);assert.deepEqual(writes,['unsaved']);
});
test('an unknown checkpoint after baseline recovery cannot trigger another read or write',async()=>{
 const failure=Error('temporary baseline read failed'),unknown=Error('original checkpoint unknown');let reads=0,writes=0;
 const document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline(){if(++reads===1)return Promise.reject(failure);return Promise.resolve({hash:null});},async upsertSnapshot(){writes++;throw unknown;}},{warn(){}},{});
 contribution.track(widget);await assert.rejects(contribution.flush(),error=>error===failure);await assert.rejects(contribution.flush(),error=>error===unknown);
 await assert.rejects(contribution.flush(),error=>error===unknown);assert.equal(reads,2);assert.equal(writes,1);
});
test('a late failed baseline cannot replace the baseline from a completed save',async()=>{let mockDraftGeneration=2;
 let rejectBaseline,dirtyChanged,reads=0;const failure=Error('old baseline failed'),writes=[],hash='a'.repeat(64);
 const old=new Promise((_,reject)=>rejectBaseline=reject),document={dirty:true,version:1,getText:()=> 'text',onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline(){return ++reads===1?old:Promise.resolve({hash});},async upsertSnapshot(entry){writes.push(entry.baseHash);return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(_uri,expected){return expected===null?{status:'unchanged'}:{status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.track(widget);const first=contribution.flush().catch(()=>{});document.dirty=false;dirtyChanged();rejectBaseline(failure);await first;await contribution.serial;
 document.dirty=true;document.version++;dirtyChanged();await contribution.flush();assert.equal(reads,2);assert.deepEqual(writes,[hash]);
});
test('a transient prewrite editor read failure can checkpoint the original dirty document',async()=>{let mockDraftGeneration=2;
 const failure=Error('temporary read failed'),writes=[];let fail=false;
 const document={dirty:true,version:1,getText(){if(fail)throw failure;return 'unsaved';},onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const uri='file:///project/a.cpp',widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){writes.push(entry.text);return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.track(widget);fail=true;await assert.rejects(contribution.flush(),error=>error===failure);fail=false;await contribution.flush();assert.deepEqual(writes,['unsaved']);
});
test('an unknown write following a prewrite read failure remains locked after save',async()=>{
 const readFailure=Error('temporary read failed'),unknown=Error('original draft write unknown'),actions=[];let fail=false,dirtyChanged;
 const document={dirty:true,version:1,getText(){if(fail)throw readFailure;return 'edit';},onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const uri='file:///project/a.cpp',widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(){actions.push('upsert');throw unknown;},async removeSnapshot(){actions.push('remove');}},{warn(){}},{});
 contribution.track(widget);fail=true;await assert.rejects(contribution.flush(),error=>error===readFailure);fail=false;
 await assert.rejects(contribution.flush(),error=>error===unknown);document.dirty=false;dirtyChanged();await assert.rejects(contribution.flush(),error=>error===unknown);assert.deepEqual(actions,['upsert']);
});
test('a later prewrite read failure cannot replace an earlier unknown draft write',async()=>{
 const unknown=Error('original write unknown'),readFailure=Error('later read failed'),actions=[];
 const document={dirty:false,version:1,getText(){throw readFailure;},onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const uri='file:///project/a.cpp',widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async removeSnapshot(){actions.push('remove');}},{warn(){}},{});
 contribution.track(widget);contribution.enqueue(uri,async()=>{throw unknown;});await contribution.serial;document.dirty=true;contribution.checkpoint(uri,contribution.tracked.get(uri));await contribution.serial;
 contribution.enqueue(uri,async()=>actions.push('replay'));await contribution.serial;await assert.rejects(contribution.flush(),error=>error===unknown);assert.deepEqual(actions,[]);
});
test('debounced draft checkpoint reports a synchronous editor read failure',async()=>{
 const failure=Error('original debounced read failed'),warnings=[];let changed,fail=false;
 const document={dirty:false,version:1,getText(){if(fail)throw failure;return 'original';},onContentChanged(fn){changed=fn;return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(){assert.fail('failed read cannot write');}},{warn:value=>warnings.push(value)},{});
 contribution.track(widget);document.dirty=true;fail=true;changed();await new Promise(resolve=>setTimeout(resolve,230));await contribution.serial;
 await assert.rejects(contribution.flush(),error=>error===failure);assert.equal(warnings.length,1);
});
test('synchronous initial baseline read failure does not escape editor tracking',async()=>{
 const failure=Error('original initial read failed');let baselines=0,writes=0;
 const document={dirty:true,version:1,getText(){throw failure;},onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline(){baselines++;},async upsertSnapshot(){writes++;}},{warn(){}},{});
 assert.doesNotThrow(()=>contribution.track(widget));await assert.rejects(contribution.flush(),error=>error===failure);assert.equal(baselines,0);assert.equal(writes,0);
});
test('synchronous baseline service failure retains the original error and never writes',async()=>{
 const failure=Error('original baseline service failed');let writes=0;
 const document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline(){throw failure;},async upsertSnapshot(){writes++;}},{warn(){}},{});
 assert.doesNotThrow(()=>contribution.track(widget));await assert.rejects(contribution.flush(),error=>error===failure);assert.equal(writes,0);
});
test('disposing one of two views does not checkpoint or discard the live shared model',async()=>{let mockDraftGeneration=2;
 let dispose;const actions=[],document={dirty:true,version:1,getText:()=> 'draft',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const uri=()=>({toString:()=> 'file:///project/a.cpp'}),second={editor:{document},getResourceUri:uri,isDisposed:false,onDispose(){}};
 const first={editor:{document},getResourceUri:uri,onDispose(fn){dispose=fn;}};
 const contribution=new DraftRecoveryContribution({all:[first,second]},{async getBaseline(){return {hash:null};},async upsertSnapshot(){actions.push('upsert');return {status:'saved',generation:++mockDraftGeneration};}}, {warn(){}},{});
 contribution.track(first);dispose();assert.equal(contribution.tracked.get(uri().toString()).widget,second);assert.deepEqual(actions,[]);
 await contribution.flush();assert.deepEqual(actions,['upsert']);
});
for(const registered of [false,true])test(`last surviving view is watched once when separately registered: ${registered}`,async()=>{
 let closeFirst,closeSecond;const writes=[],document={dirty:true,version:1,text:'first',getText(){return this.text;},onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const uri=()=>({toString:()=> 'file:///project/multi.cpp'}),first={editor:{document},getResourceUri:uri,isDisposed:false,onDispose(fn){closeFirst=fn;}},second={editor:{document},getResourceUri:uri,isDisposed:false,onDispose(fn){closeSecond=fn;}};
 let registrations=0;second.onDispose=fn=>{registrations++;closeSecond=fn;};
 const editors={all:[first,second]},service={async getBaseline(){return{hash:null};},async upsertSnapshot(entry){writes.push(entry.text);return{status:'saved',generation:1};}};
 const contribution=new DraftRecoveryContribution(editors,service,{warn(){}},{});contribution.track(first);if(registered)contribution.track(second);first.isDisposed=true;closeFirst();
 document.text='latest';document.version++;assert.equal(typeof closeSecond,'function');second.isDisposed=true;closeSecond();await contribution.serial;
 assert.deepEqual(writes,['latest']);assert.equal(contribution.tracked.size,0);assert.equal(registrations,1);
});
test('dirty draft is captured before Theia releases the editor model',async()=>{
 const {DisposableCollection,Disposable}=require('@theia/core/lib/common/disposable');let modelDisposed=false;const writes=[];
 const document={dirty:true,version:1,getText(){if(modelDisposed)throw Error('model already disposed');return 'last changes';},onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const toDispose=new DisposableCollection();toDispose.push(Disposable.create(()=>{modelDisposed=true;}));
 const widget={editor:{document},isDisposed:false,getResourceUri:()=>({toString:()=> 'file:///project/closing.cpp'}),toDispose,onDispose:toDispose.onDispose};
 const contribution=new DraftRecoveryContribution({all:[widget]},{async getBaseline(){return{hash:null};},async upsertSnapshot(entry){writes.push(entry.text);return{status:'saved',generation:1};}},{warn(){}},{});
 contribution.track(widget);widget.isDisposed=true;toDispose.dispose();await contribution.serial;
 assert.deepEqual(writes,['last changes']);assert.equal(contribution.errors.size,0);
});
test('failed original file open or baseline lookup preserves the original draft and rejects readiness',async()=>{
 for(const failAt of ['open','baseline']){
  const failure=Error('original lookup unavailable'),actions=[];
  const document={dirty:false,version:1,getText:()=> 'disk'};
  const editors={async open(uri){actions.push(['open',uri.toString()]);if(failAt==='open')throw failure;return {editor:{document}};}};
  const service={async list(){return {status:'ready',entries:[{uri:'file:///project/a.cpp',text:'unsaved',baseHash:'a'.repeat(64)}]};},
   async getBaseline(){throw failure;},async upsertSnapshot(){actions.push(['upsert']);},async removeSnapshot(){actions.push(['remove']);}};
  const contribution=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{});
  await assert.rejects(contribution.restore(),error=>error===failure);
  assert.deepEqual(actions.map(row=>row[0]),['open']);
 }
});
test('matching original baseline restores the unsaved text without retiring the original draft',async()=>{
 const actions=[],document={dirty:false,version:1,getText:()=> 'disk',applySnapshot(value){actions.push(['apply',value.value]);}};
 const service={async list(){return {status:'ready',entries:[{uri:'file:///project/a.cpp',text:'unsaved',baseHash:'a'.repeat(64)}]};},
  async getBaseline(){return {hash:'a'.repeat(64),exists:true};},async removeSnapshot(){actions.push(['remove']);},async upsertSnapshot(){actions.push(['upsert']);}};
 const contribution=new DraftRecoveryContribution({async open(){return {editor:{document}};}},service,{warn(){},info(){}},{});
 assert.equal(await contribution.restore(),'ready');assert.deepEqual(actions,[['apply','unsaved']]);
});
test('confirmed changed file retains its original draft until the recovered copy is backed up',async()=>{let mockDraftGeneration=2;
 const actions=[],document={dirty:false,version:1,getText:()=> 'new disk'},copy={applySnapshot(value){actions.push(['apply',value.value]);}};
 const editors={async open(uri){actions.push(['open',uri.scheme]);return {editor:{document:uri.scheme==='untitled'?copy:document}};}};
 const service={async list(){return {status:'ready',entries:[{uri:'file:///project/a.cpp',text:'unsaved',baseHash:'a'.repeat(64)}]};},
  async getBaseline(){return {hash:'b'.repeat(64),exists:true};},async upsertSnapshot(value){actions.push(['upsert',value.text]);return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(uri){actions.push(['remove',uri]);return {status:'saved',generation:++mockDraftGeneration};}};
 const contribution=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{});
 assert.equal(await contribution.restore(),'ready');assert.deepEqual(actions.map(row=>row[0]),['open','open','apply','upsert','remove']);
 assert.equal(actions.at(-1)[1],'file:///project/a.cpp');
});
test('failed recovered-copy backup never retires the original draft',async()=>{
 const failure=Error('backup unknown'),actions=[],document={dirty:false,version:1,getText:()=> 'new disk'},copy={applySnapshot(){}};
 const service={async list(){return {status:'ready',entries:[{uri:'file:///project/a.cpp',text:'unsaved',baseHash:'a'.repeat(64)}]};},
  async getBaseline(){return {hash:'b'.repeat(64),exists:true};},async upsertSnapshot(){throw failure;},async removeSnapshot(){actions.push('remove');}};
 const contribution=new DraftRecoveryContribution({async open(uri){return {editor:{document:uri.scheme==='untitled'?copy:document}};}},service,{warn(){},info(){}},{});
 await assert.rejects(contribution.restore(),error=>error===failure);assert.deepEqual(actions,[]);
});
test('close flush checkpoints a dirty editor and waits for its original draft acknowledgement',async()=>{
 let finish;const saving=new Promise(resolve=>finish=resolve),calls=[];
 const document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const service={getBaseline:async()=>({hash:'a'.repeat(64)}),upsertSnapshot:async entry=>{calls.push(entry);await saving;return {status:'saved',generation:1};}};
 const contribution=new DraftRecoveryContribution({all:[widget]},service,{warn(){}},{});contribution.track(widget);
 let done=false;const pending=contribution.flush().then(()=>done=true);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(done,false);assert.equal(calls.length,1);assert.equal(calls[0].text,'unsaved');finish();await pending;assert.equal(done,true);
});
test('failed original draft checkpoint rejects close flush without falling back',async()=>{
 const failure=Error('original acknowledgement unknown');const document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),upsertSnapshot:async()=>{throw failure;}},{warn(){}},{});
 contribution.track(widget);await assert.rejects(contribution.flush(),error=>error===failure);
});
test('an edit arriving during draft flush is checkpointed before close completes',async()=>{let mockDraftGeneration=2;
 let changed,release;const first=new Promise(resolve=>release=resolve),written=[];
 const document={dirty:true,version:1,text:'first',getText(){return this.text;},onContentChanged(fn){changed=fn;return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){written.push(entry.text);if(written.length===1)await first;return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.track(widget);let done=false;const closing=contribution.flush().then(()=>done=true);await new Promise(resolve=>setImmediate(resolve));
 document.version=2;document.text='second';changed();release();await closing;assert.equal(done,true);assert.deepEqual(written,['first','second']);
});
test('close flush retires the original draft after a confirmed clean editor even if its event is delayed',async()=>{
 const removed=[];const document={dirty:true,version:1,getText:()=> 'saved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),upsertSnapshot:async()=>({status:'saved',generation:1}),removeSnapshot:async uri=>{removed.push(uri);return {status:'saved',generation:2};}},{warn(){}},{});
 contribution.track(widget);await contribution.flush();document.dirty=false;await contribution.flush();assert.deepEqual(removed,['file:///project/a.cpp']);
});
test('a saved document retries draft removal after a confirmed busy lease',async()=>{let mockDraftGeneration=2;
 const busy=Object.assign(Error('original draft lease busy'),{code:'RECOVERY_BUSY'}),actions=[];let dirtyChanged,removes=0;
 const document={dirty:true,version:1,getText:()=> 'saved',onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(){actions.push('upsert');return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(){actions.push('remove');if(++removes===1)throw busy;return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.track(widget);await contribution.flush();document.dirty=false;dirtyChanged();await contribution.serial;
 await contribution.flush();assert.deepEqual(actions,['upsert','remove','remove']);
});
test('a closed saved editor retains its busy removal for the next close flush',async()=>{let mockDraftGeneration=2;
 const busy=Object.assign(Error('original lease busy'),{code:'RECOVERY_BUSY'}),actions=[];let close,removes=0;
 const document={dirty:true,version:1,getText:()=> 'saved',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(fn){close=fn;}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(){actions.push('upsert');return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(){actions.push('remove');if(++removes===1)throw busy;return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.track(widget);await contribution.flush();document.dirty=false;close();await contribution.serial;await contribution.flush();assert.deepEqual(actions,['upsert','remove','remove']);
});
test('an unknown draft removal is never retried by a later close flush',async()=>{let mockDraftGeneration=2;
 const unknown=Error('original removal outcome unknown');let dirtyChanged,removes=0;
 const document={dirty:true,version:1,getText:()=> 'saved',onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(){return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(){removes++;throw unknown;}},{warn(){}},{});
 contribution.track(widget);await contribution.flush();document.dirty=false;dirtyChanged();await contribution.serial;await assert.rejects(contribution.flush(),error=>error===unknown);assert.equal(removes,1);
});
test('an editor dirtied again does not retry an obsolete busy draft removal',async()=>{let mockDraftGeneration=2;
 const busy=Object.assign(Error('original lease busy'),{code:'RECOVERY_BUSY'}),actions=[];let dirtyChanged;
 const document={dirty:true,version:1,text:'first',getText(){return this.text;},onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){actions.push(entry.text);return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(){actions.push('remove');throw busy;}},{warn(){}},{});
 contribution.track(widget);await contribution.flush();document.dirty=false;dirtyChanged();await contribution.serial;document.dirty=true;document.version++;document.text='second';dirtyChanged();await contribution.flush();assert.deepEqual(actions,['first','remove','second']);
});
test('queued clean removal does not delete a draft after the editor becomes dirty again',async()=>{let mockDraftGeneration=2;
 let release,entered,dirtyChanged;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),actions=[];
 const document={dirty:true,version:1,text:'first',getText(){return this.text;},onContentChanged(){return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.cpp'}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget]},{getBaseline:async()=>({hash:null}),async upsertSnapshot(entry){actions.push(entry.text);return {status:'saved',generation:++mockDraftGeneration};},async removeSnapshot(){actions.push('remove');return {status:'saved',generation:++mockDraftGeneration};}},{warn(){}},{});
 contribution.track(widget);await contribution.flush();contribution.enqueue('file:///project/other.cpp',async()=>{entered();await gate;});await started;
 document.dirty=false;dirtyChanged();document.dirty=true;document.version++;document.text='second';release();await contribution.serial;await contribution.flush();assert.deepEqual(actions,['first','second']);
});
test('unavailable empty backup archive warns the user without opening or deleting drafts',async()=>{
 const warnings=[],actions=[];
 const contribution=new DraftRecoveryContribution({open:async()=>actions.push('open')},{list:async()=>({status:'unavailable',entries:[],warning:'Draft backups need review. Existing backups have been kept.'}),removeSnapshot:async()=>actions.push('remove')},{warn:message=>warnings.push(message)},{});
 await contribution.restore();assert.equal(warnings.length,1);assert.match(warnings[0],/backups need review/);assert.deepEqual(actions,[]);
});
test('a falsy baseline failure is reported and never used to write a replacement draft',async()=>{
 let changed,dirtyChanged,writes=0;const warnings=[];
 const document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(fn){changed=fn;return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.py'}),onDispose(){}};
 const service={getBaseline:()=>Promise.reject(undefined),async upsertSnapshot(){writes++;}};
 const contribution=new DraftRecoveryContribution({all:[widget]},service,{warn:message=>warnings.push(message)},{});
 contribution.track(widget);await new Promise(resolve=>setTimeout(resolve,230));await contribution.serial;
 assert.equal(writes,0);assert.equal(warnings.length,1);assert.match(warnings[0],/Save your changes/);
 assert.equal(typeof changed,'function');assert.equal(typeof dirtyChanged,'function');
});
test('backend reports unavailable draft archive even if its original failure has no message',async()=>{
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store');
 for(const failure of [undefined,null,false,0,Error('archive damaged')]){
  const store=new DraftRecoveryStore({});store.load=()=>Promise.reject(failure);
  const result=await store.list();assert.equal(result.status,'unavailable');assert.equal(result.entries.length,0);assert.ok(result.warning);if(failure instanceof Error)assert.match(result.warning,/archive damaged/);
 }
});
test('a failed notification cannot block subsequent draft operations',async()=>{
 let attempts=0;const contribution=new DraftRecoveryContribution({}, {}, {warn(){return Promise.reject(Error('toast unavailable'));}}, {});
 await contribution.enqueue('file:///one',async()=>{throw Error('first failure');});
 await contribution.enqueue('file:///two',async()=>{attempts++;});assert.equal(attempts,1);
});
test('real damaged backup with no valid entries displays its warning and preserves original bytes',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-warning-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),archive=join(profile,'ynx-draft-recovery-v1');
 await mkdir(workspace);await mkdir(profile);await mkdir(archive);const file=join(archive,'a.json'),original='{damaged';await writeFile(file,original);
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile}),warnings=[];
 const contribution=new DraftRecoveryContribution({open:()=>assert.fail('no draft should open')},store,{warn:message=>warnings.push(message)},{});
 await contribution.restore();assert.equal(warnings.length,1);assert.match(warnings[0],/backups need review/);assert.equal(await readFile(file,'utf8'),original);
});
test('read-only recovery opens a changed-file draft as a copy without altering either archive',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-readonly-recover-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'original on disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile}),uri=require('node:url').pathToFileURL(file).toString(),base=await store.getBaseline(uri,'original on disk');
 await store.upsert({uri,baseHash:base.hash,text:'unsaved original draft'});const archive=join(profile,'ynx-draft-recovery-v1'),original=await readFile(join(archive,'a.json'));await writeFile(join(archive,'b.json'),'{damaged');await writeFile(file,'changed on disk');
 const applied=[],opened=[],warnings=[],editors={all:[],async open(resource){opened.push(resource.toString());return resource.scheme==='file'?{editor:{document:{dirty:false,version:1,getText:()=> 'changed on disk'}}}:{editor:{document:{dirty:false,applySnapshot(value){applied.push(value.value);}}}};}};
 const contribution=new DraftRecoveryContribution(editors,store,{warn:message=>warnings.push(message),info(){}},{});assert.equal(await contribution.restore(),'read-only');assert.deepEqual(applied,['unsaved original draft']);assert.equal(opened.length,2);assert.match(opened[1],/^untitled:/);assert.equal(warnings.length,2);assert.match(warnings[1],/not backed up automatically/);assert.deepEqual(await readFile(join(archive,'a.json')),original);assert.equal(await readFile(join(archive,'b.json'),'utf8'),'{damaged');assert.equal(await readFile(file,'utf8'),'changed on disk');
});
test('changed-file recovery checkpoints the copy through Theia RPC before retiring the original',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-rpc-recover-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'original on disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),uri=require('node:url').pathToFileURL(file).toString(),base=await store.getBaseline(uri,'original on disk');await store.upsert({uri,baseHash:base.hash,text:'unsaved original draft'});await writeFile(file,'changed on disk');
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder');let copyAtRemoval;
 const bound=rpcModule.exports.createDraftApi(store),factory=new RpcProxyFactory({...bound,async removeSnapshot(value,expected){copyAtRemoval=(await store.list()).entries.find(entry=>entry.uri.startsWith('untitled:'));return bound.removeSnapshot(value,expected);}}),roundTrip=value=>defaultMsgPack.decode(defaultMsgPack.encode(value));
 const service=Object.fromEntries(['list','getBaseline','upsertSnapshot','removeSnapshot'].map(method=>[method,(...args)=>Promise.resolve(factory.onRequest(method,...roundTrip(args))).then(result=>result===undefined?undefined:roundTrip(result))]));
 const opened=[],applied=[],editors={all:[],async open(resource){opened.push(resource.toString());return resource.scheme==='file'?{editor:{document:{dirty:false,version:1,getText:()=> 'changed on disk'}}}:{editor:{document:{dirty:false,applySnapshot(value){applied.push(value.value);}}}};}};
 const contribution=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{});assert.equal(await contribution.restore(),'ready');assert.deepEqual(applied,['unsaved original draft']);assert.equal(opened.length,2);assert.equal(copyAtRemoval?.text,'unsaved original draft');
 const reopened=await new DraftRecoveryStore({workspace,profile}).list();assert.equal(reopened.status,'ready');assert.equal(reopened.entries.length,1);assert.equal(reopened.entries[0].uri,opened[1]);assert.equal(reopened.entries[0].text,'unsaved original draft');assert.equal(await readFile(file,'utf8'),'changed on disk');
});
for(const lostReply of [false,true])test('atomic draft relocation through Theia RPC '+(lostReply?'retains the committed copy after a lost reply':'commits one recovered copy'),async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-rpc-atomic-recover-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'original on disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),uri=require('node:url').pathToFileURL(file).toString(),base=await store.getBaseline(uri,'original on disk');await store.upsert({uri,baseHash:base.hash,text:'unsaved draft'});await writeFile(file,'changed on disk');
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder');let calls=0;const bound=rpcModule.exports.createDraftApi(store),factory=new RpcProxyFactory({...bound,async relocate(...args){calls++;const receipt=await bound.relocate(...args);if(lostReply)throw Error('atomic relocation reply lost');return receipt;}}),round=value=>defaultMsgPack.decode(defaultMsgPack.encode(value));
 const service=Object.fromEntries(['list','getBaseline','upsertSnapshot','removeSnapshot','relocate'].map(method=>[method,(...args)=>Promise.resolve(factory.onRequest(method,...round(args))).then(result=>result===undefined?undefined:round(result))]));const opened=[],editors={all:[],async open(resource){opened.push(resource.toString());return resource.scheme==='file'?{editor:{document:{dirty:false,version:1,getText:()=> 'changed on disk'}}}:{editor:{document:{dirty:false,applySnapshot(){}}}};}};
 const restoring=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{}).restore();if(lostReply)await assert.rejects(restoring,/reply lost/);else assert.equal(await restoring,'ready');assert.equal(calls,1);
 const after=await new DraftRecoveryStore({workspace,profile}).list();assert.equal(after.status,'ready');assert.equal(after.entries.length,1);assert.equal(after.entries[0].uri,opened[1]);assert.equal(after.entries[0].text,'unsaved draft');assert.equal(await readFile(file,'utf8'),'changed on disk');
 if(lostReply){const values=[],restartEditors={all:[],async open(resource){assert.equal(resource.scheme,'untitled');return {editor:{document:{dirty:false,version:1,getText:()=>'',applySnapshot(value){values.push(value.value);}}}};}};assert.equal(await new DraftRecoveryContribution(restartEditors,service,{warn(){},info(){}},{}).restore(),'ready');assert.deepEqual(values,['unsaved draft']);assert.equal(calls,1);}
});
test('atomic recovery rejects an original snapshot changed before relocation even when its text is identical',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-rpc-stale-recover-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'original on disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),uri=require('node:url').pathToFileURL(file).toString(),base=await store.getBaseline(uri,'original on disk'),entry={uri,baseHash:base.hash,text:'unsaved draft'};await store.upsert(entry);await writeFile(file,'changed on disk');
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder'),bound=rpcModule.exports.createDraftApi(store);let calls=0;
 const factory=new RpcProxyFactory({...bound,async relocate(...args){calls++;await store.upsert(entry);return bound.relocate(...args);}}),round=value=>defaultMsgPack.decode(defaultMsgPack.encode(value)),service=Object.fromEntries(['list','getBaseline','upsertSnapshot','removeSnapshot','relocate'].map(method=>[method,(...args)=>Promise.resolve(factory.onRequest(method,...round(args))).then(result=>result===undefined?undefined:round(result),error=>{throw factory.deserializeError(Error('remote request'),round(error));})]));
 const editors={all:[],async open(resource){return resource.scheme==='file'?{editor:{document:{dirty:false,version:1,getText:()=> 'changed on disk'}}}:{editor:{document:{dirty:false,applySnapshot(){}}}};}};
 await assert.rejects(new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{}).restore(),error=>/changed/.test(error.message)&&rpcModule.exports.isConflictError(error));assert.equal(calls,1);const after=await new DraftRecoveryStore({workspace,profile}).list();assert.deepEqual(after.entries,[entry]);assert.equal(await readFile(file,'utf8'),'changed on disk');
});
test('a lost copy checkpoint acknowledgement retains both the original and actual copy',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-rpc-recover-unknown-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'original on disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),uri=require('node:url').pathToFileURL(file).toString(),base=await store.getBaseline(uri,'original on disk');await store.upsert({uri,baseHash:base.hash,text:'unsaved original draft'});await writeFile(file,'changed on disk');
 const {RpcProxyFactory}=require('@theia/core/lib/common/messaging/proxy-factory'),{defaultMsgPack}=require('@theia/core/lib/common/message-rpc/rpc-message-encoder');let removes=0;const lost=Error('original copy acknowledgement lost');
 const bound=rpcModule.exports.createDraftApi(store),factory=new RpcProxyFactory({...bound,async upsertSnapshot(...args){await bound.upsertSnapshot(...args);throw lost;},async removeSnapshot(value){removes++;return bound.removeSnapshot(value);}}),roundTrip=value=>defaultMsgPack.decode(defaultMsgPack.encode(value));
 const service=Object.fromEntries(['list','getBaseline','upsertSnapshot','removeSnapshot'].map(method=>[method,(...args)=>Promise.resolve(factory.onRequest(method,...roundTrip(args))).then(result=>result===undefined?undefined:roundTrip(result))]));
 const opened=[],editors={all:[],async open(resource){opened.push(resource.toString());return resource.scheme==='file'?{editor:{document:{dirty:false,version:1,getText:()=> 'changed on disk'}}}:{editor:{document:{dirty:false,applySnapshot(){}}}};}};
 await assert.rejects(new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{}).restore(),/acknowledgement lost/);assert.equal(removes,0);
 const reopened=await new DraftRecoveryStore({workspace,profile}).list();assert.equal(reopened.status,'ready');assert.deepEqual(new Set(reopened.entries.map(entry=>entry.uri)),new Set([uri,opened[1]]));assert.ok(reopened.entries.every(entry=>entry.text==='unsaved original draft'));assert.equal(await readFile(file,'utf8'),'changed on disk');
 let replayWrites=0;const secondStore=new DraftRecoveryStore({workspace,profile}),secondService={list:()=>secondStore.list(),getBaseline:(...args)=>secondStore.getBaseline(...args),async upsertSnapshot(...args){replayWrites++;return secondStore.upsert(...args);},async removeSnapshot(...args){replayWrites++;return secondStore.remove(...args);}},warnings=[];
 const secondEditors={all:[],async open(resource){return resource.scheme==='file'?{editor:{document:{dirty:false,version:1,getText:()=> 'changed on disk'}}}:{editor:{document:{dirty:false,version:1,getText:()=>'',applySnapshot(){}}}};}};
 const resumed=new DraftRecoveryContribution(secondEditors,secondService,{warn:message=>warnings.push(message),info(){}},{});resumed.restoration=resumed.restore();assert.equal(await resumed.restoration,'read-only');await assert.rejects(resumed.whenRestored(),/unavailable/);assert.equal(replayWrites,0);assert.ok(warnings.length);assert.deepEqual(new Set((await secondStore.list()).entries.map(entry=>entry.uri)),new Set([uri,opened[1]]));
});
test('identical unrelated drafts do not block recovery when the file baseline is unchanged',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-independent-drafts-')));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'original on disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile}),uri=require('node:url').pathToFileURL(file).toString(),base=await store.getBaseline(uri,'original on disk');await store.upsert({uri,baseHash:base.hash,text:'same unsaved'});await store.upsert({uri:'untitled:Independent',baseHash:null,text:'same unsaved'});
 const applied=[],warnings=[],editors={all:[],async open(resource){return {editor:{document:{dirty:false,version:1,getText:()=>resource.scheme==='file'?'original on disk':'',applySnapshot(value){applied.push([resource.toString(),value.value]);}}}};}};
 const before=await store.list(),result=await new DraftRecoveryContribution(editors,store,{warn:message=>warnings.push(message),info(){}},{}).restore();assert.equal(result,'ready');assert.equal(warnings.length,0);assert.deepEqual(applied,[[uri,'same unsaved'],['untitled:Independent','same unsaved']]);assert.deepEqual((await store.list()).entries,before.entries);
});
test('a baseline change after matching-draft preflight never migrates or overwrites drafts',async()=>{
 const source='file:///project/main.js',entries=[{uri:source,baseHash:'a'.repeat(64),text:'same draft'},{uri:'untitled:Independent',baseHash:null,text:'same draft'}];let reads=0,writes=0,applied=0;
 const service={async list(){return {status:'ready',generation:2,entries};},async getBaseline(){return {hash:++reads===1?'a'.repeat(64):'b'.repeat(64)};},async relocate(){writes++;},async upsertSnapshot(){writes++;},async removeSnapshot(){writes++;}};
 const editors={all:[],async open(){return {editor:{document:{dirty:false,version:1,getText:()=> 'disk',applySnapshot(){applied++;}}}};}};
 await assert.rejects(new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{}).restore(),/changed during recovery/);assert.equal(reads,2);assert.equal(writes,0);assert.equal(applied,0);
});
test('a FIFO substituted for the original file blocks recovery without retiring its draft',{skip:process.platform==='win32'?'FIFO is not available on Windows':false,timeout:3000},async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-recover-fifo-')));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'saved');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile}),uri=require('node:url').pathToFileURL(file).toString(),base=await store.getBaseline(uri,'saved'),entry={uri,baseHash:base.hash,text:'unsaved draft'};await store.upsert(entry);const archive=join(profile,'ynx-draft-recovery-v1','a.json'),before=await readFile(archive),io=require('node:fs/promises');await io.rename(file,file+'-retained');execFileSync('/usr/bin/mkfifo',[file]);
 let writes=0;const service={list:()=>store.list(),getBaseline:(...args)=>store.getBaseline(...args),async upsertSnapshot(){writes++;},async removeSnapshot(){writes++;},async relocate(){writes++;}},editors={all:[],async open(){return {editor:{document:{dirty:false,version:1,getText:()=> 'saved',applySnapshot(){assert.fail('no draft should be applied');}}}};}};
 await assert.rejects(new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{}).restore(),/regular file/);assert.equal(writes,0);assert.deepEqual(await readFile(archive),before);assert.equal(await readFile(file+'-retained','utf8'),'saved');
});
test('a file disappearing during baseline admission does not migrate its original draft',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-recover-vanished-')));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'saved');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile}),uri=require('node:url').pathToFileURL(file).toString(),base=await store.getBaseline(uri,'saved'),entry={uri,baseHash:base.hash,text:'unsaved draft'};await store.upsert(entry);const archive=join(profile,'ynx-draft-recovery-v1','a.json'),before=await readFile(archive),io=require('node:fs/promises'),oldStat=io.stat;let raced=false,writes=0;
 const service={list:()=>store.list(),getBaseline:(...args)=>store.getBaseline(...args),async upsertSnapshot(){writes++;},async removeSnapshot(){writes++;},async relocate(){writes++;}},editors={all:[],async open(){return {editor:{document:{dirty:false,version:1,getText:()=> 'saved',applySnapshot(){assert.fail('no draft should be applied');}}}};}};
 try{io.stat=async(path,...args)=>{if(path===file&&!raced){raced=true;await io.rename(file,file+'-retained');}return oldStat(path,...args);};await assert.rejects(new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{}).restore(),/changed/);assert.equal(raced,true);}
 finally{io.stat=oldStat;}
 assert.equal(writes,0);assert.deepEqual(await readFile(archive),before);assert.equal(await readFile(file+'-retained','utf8'),'saved');
});

test('a reloaded workbench restores its original draft after the same backend profile returns',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-retry-ui-')));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile'),offline=profile+'-offline',file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),lease=async(_directory,task)=>task(),seed=new DraftRecoveryStore({workspace,profile,processLease:lease}),uri=require('node:url').pathToFileURL(file).toString(),base=(await seed.getBaseline(uri,'disk')).hash;await seed.upsertSnapshot({uri,text:'unsaved draft',baseHash:base},null);const original=await readFile(join(profile,'ynx-draft-recovery-v1','a.json'));await rename(profile,offline);
 const backend=new DraftRecoveryStore({workspace,profile,processLease:lease}),service=rpcModule.exports.createDraftApi(backend),state={reachedState:async()=>{}};const unavailable=new DraftRecoveryContribution({all:[],onCreated(){}},service,{warn(){}},state);unavailable.onStart();await assert.rejects(unavailable.whenRestored(),/unavailable/);await rename(offline,profile);
 const document={dirty:false,version:1,text:'disk',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}},editors={all:[],onCreated(){},async open(){return {editor:{document}};}};const reloaded=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},state);reloaded.onStart();await reloaded.whenRestored();assert.equal(document.text,'unsaved draft');assert.equal(document.dirty,true);assert.equal(await readFile(file,'utf8'),'disk');assert.deepEqual(await readFile(join(profile,'ynx-draft-recovery-v1','a.json')),original);
});
test('the current workbench can retry an unavailable draft profile without replacing the original',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-retry-action-')));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile'),offline=profile+'-offline',file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),lease=async(_directory,task)=>task(),seed=new DraftRecoveryStore({workspace,profile,processLease:lease}),uri=require('node:url').pathToFileURL(file).toString(),base=(await seed.getBaseline(uri,'disk')).hash;await seed.upsertSnapshot({uri,text:'unsaved draft',baseHash:base},null);const original=await readFile(join(profile,'ynx-draft-recovery-v1','a.json'));await rename(profile,offline);
 let choose,offered;const backend=new DraftRecoveryStore({workspace,profile,processLease:lease}),service=rpcModule.exports.createDraftApi(backend),document={dirty:false,version:1,text:'disk',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}},editors={all:[],onCreated(){},async open(){return{editor:{document}};}};
 const contribution=new DraftRecoveryContribution(editors,service,{warn(_message,action){if(action){offered=action;return new Promise(ok=>choose=ok);}},info(){}},{reachedState:async()=>{}});contribution.onStart();await assert.rejects(contribution.whenRestored(),/unavailable/);assert.equal(offered,'Retry draft recovery');await rename(offline,profile);choose(offered);await new Promise(ok=>setImmediate(ok));await contribution.whenRestored();assert.equal(document.text,'unsaved draft');assert.equal(document.dirty,true);assert.equal(await readFile(file,'utf8'),'disk');assert.deepEqual(await readFile(join(profile,'ynx-draft-recovery-v1','a.json')),original);
});
test('a confirmed busy recovery listing can be retried without mutating drafts',async()=>{
 let calls=0,choice,offered;const actions=[],warnings=[],failure=Object.assign(Error('original recovery store busy'),{code:'RECOVERY_BUSY'});
 const service={async list(){calls++;if(calls===1)throw failure;return{status:'ready',entries:[],generation:0};},async removeSnapshot(){actions.push('remove');},async upsertSnapshot(){actions.push('write');}};
 const contribution=new DraftRecoveryContribution({all:[],onCreated(){},async open(){actions.push('open');}},service,{warn(message,action){warnings.push(message);if(action){offered=action;return new Promise(resolve=>{choice=resolve;});}}},{reachedState:async()=>{}});
 contribution.onStart();await assert.rejects(contribution.whenRestored(),/unavailable/);assert.equal(offered,'Retry draft recovery');assert.equal(contribution.recoveryReadFailure,failure);assert.ok(warnings.some(message=>message.includes(failure.message)));assert.deepEqual(actions,[]);
 choice(offered);await new Promise(resolve=>setImmediate(resolve));await contribution.whenRestored();assert.equal(calls,2);assert.deepEqual(actions,[]);
});
test('dirty edits made during a confirmed busy listing are backed up before the close barrier',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-busy-list-')));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),backend=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),read=backend.list.bind(backend),write=backend.upsertSnapshot.bind(backend);let calls=0,writes=0,choice,offered,changed;
 backend.list=async()=>{if(++calls===1)throw Object.assign(Error('original draft store busy'),{code:'RECOVERY_BUSY'});return read();};backend.upsertSnapshot=async(...args)=>{writes++;return write(...args);};
 const service=rpcModule.exports.createDraftApi(backend),uri='untitled:busy-list',document={dirty:true,version:1,text:'unsaved while busy',getText(){return this.text;},onContentChanged(handler){changed=handler;return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const contribution=new DraftRecoveryContribution({all:[widget],onCreated(){}},service,{warn(_message,action){if(action){offered=action;return new Promise(resolve=>{choice=resolve;});}}},{reachedState:async()=>{}});contribution.onStart();await assert.rejects(contribution.whenRestored(),/unavailable/);
 contribution.checkpoint(uri,contribution.tracked.get(uri));await contribution.serial;assert.equal(writes,0);assert.equal(offered,'Retry draft recovery');assert.equal(contribution.prewriteErrors.has(uri),true);
 choice(offered);await new Promise(resolve=>setImmediate(resolve));await contribution.whenRestored();await contribution.serial;assert.equal(writes,1);assert.equal((await read()).entries[0].text,'unsaved while busy');
 await new Promise(resolve=>setTimeout(resolve,250));await contribution.serial;assert.equal(writes,1);
 document.text='later edit';document.version++;changed();await new Promise(resolve=>setTimeout(resolve,250));await contribution.serial;assert.equal(writes,2);assert.equal((await read()).entries[0].text,'later edit');
 await contribution.flush();assert.equal(writes,3);assert.equal((await read()).entries[0].text,'later edit');
});
test('a dirty editor closed during unavailable recovery is backed up after explicit recovery retry',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-closed-retry-')));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.cpp');await mkdir(workspace);await mkdir(profile);await writeFile(file,'disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),backend=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),read=backend.list.bind(backend),write=backend.upsertSnapshot.bind(backend);let calls=0,writes=0,choice,dispose;
 backend.list=async()=>{if(++calls===1)throw Object.assign(Error('original draft store busy'),{code:'RECOVERY_BUSY'});return read();};backend.upsertSnapshot=async(...args)=>{writes++;return write(...args);};
 const service=rpcModule.exports.createDraftApi(backend),uri=require('node:url').pathToFileURL(file).toString(),document={dirty:true,version:1,getText:()=> 'unsaved closed edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(handler){dispose=handler;}};
 const editors={all:[widget],onCreated(){}},contribution=new DraftRecoveryContribution(editors,service,{warn(_message,action){if(action==='Retry draft recovery')return new Promise(resolve=>{choice=resolve;});}},{reachedState:async()=>{}});contribution.onStart();await assert.rejects(contribution.whenRestored(),/unavailable/);
 dispose();editors.all=[];await contribution.serial;assert.equal(writes,0);assert.equal(contribution.detachedCheckpoints.get(uri)?.size,1);
 choice('Retry draft recovery');await new Promise(resolve=>setImmediate(resolve));await contribution.whenRestored();await new Promise(resolve=>setImmediate(resolve));await contribution.serial;
 assert.equal(writes,1);assert.equal((await read()).entries[0].text,'unsaved closed edit');assert.equal(await readFile(file,'utf8'),'disk');assert.equal(contribution.detachedCheckpoints.has(uri),false);
});
test('a matching clean reopened editor still backs up its closed draft after recovery retry',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-reopened-retry-')));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.cpp');await mkdir(workspace);await mkdir(profile);await writeFile(file,'disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),backend=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),read=backend.list.bind(backend),write=backend.upsertSnapshot.bind(backend);let calls=0,writes=0,choice,dispose,created;
 backend.list=async()=>{if(++calls===1)throw Object.assign(Error('original draft store busy'),{code:'RECOVERY_BUSY'});return read();};backend.upsertSnapshot=async(...args)=>{writes++;return write(...args);};
 const service=rpcModule.exports.createDraftApi(backend),uri=require('node:url').pathToFileURL(file).toString(),makeDocument=dirty=>({dirty,version:1,getText:()=> 'unsaved closed edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}}),widget={editor:{document:makeDocument(true)},getResourceUri:()=>({toString:()=>uri}),onDispose(handler){dispose=handler;}};
 const editors={all:[widget],onCreated(handler){created=handler;}},contribution=new DraftRecoveryContribution(editors,service,{warn(_message,action){if(action==='Retry draft recovery')return new Promise(resolve=>{choice=resolve;});}},{reachedState:async()=>{}});contribution.onStart();await assert.rejects(contribution.whenRestored(),/unavailable/);
 dispose();editors.all=[];await contribution.serial;const reopened={editor:{document:makeDocument(false)},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};editors.all=[reopened];created(reopened);
 choice('Retry draft recovery');await new Promise(resolve=>setImmediate(resolve));await contribution.whenRestored();await new Promise(resolve=>setImmediate(resolve));await contribution.serial;
 assert.equal(writes,1);assert.equal((await read()).entries[0].text,'unsaved closed edit');assert.equal(await readFile(file,'utf8'),'disk');assert.equal(contribution.detachedCheckpoints.has(uri),false);
});
test('a dirty reopened editor keeps its earlier closed draft after recovery retry',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-reopened-retry-')));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.cpp');await mkdir(workspace);await mkdir(profile);await writeFile(file,'disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),backend=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),read=backend.list.bind(backend),write=backend.upsertSnapshot.bind(backend);let calls=0,writes=0,choice,dispose,created;
 backend.list=async()=>{if(++calls===1)throw Object.assign(Error('original draft store busy'),{code:'RECOVERY_BUSY'});return read();};backend.upsertSnapshot=async(...args)=>{writes++;return write(...args);};
 const service=rpcModule.exports.createDraftApi(backend),uri=require('node:url').pathToFileURL(file).toString(),makeDocument=dirty=>({dirty,version:1,getText:()=> 'unsaved closed edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}}),widget={editor:{document:makeDocument(true)},getResourceUri:()=>({toString:()=>uri}),onDispose(handler){dispose=handler;}};
 const editors={all:[widget],onCreated(handler){created=handler;}},contribution=new DraftRecoveryContribution(editors,service,{warn(_message,action){if(action==='Retry draft recovery')return new Promise(resolve=>{choice=resolve;});}},{reachedState:async()=>{}});contribution.onStart();await assert.rejects(contribution.whenRestored(),/unavailable/);
 dispose();editors.all=[];await contribution.serial;const changed=makeDocument(true);changed.getText=()=> 'new unsaved edit';const reopened={editor:{document:changed},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};editors.all=[reopened];created(reopened);
 choice('Retry draft recovery');await new Promise(resolve=>setImmediate(resolve));await contribution.whenRestored();await new Promise(resolve=>setImmediate(resolve));await contribution.serial;
 assert.equal(await readFile(file,'utf8'),'disk');assert.ok(contribution.detachedCheckpoints.get(uri)?.size);assert.ok(!((await read()).entries||[]).some(entry=>entry.uri===uri && entry.text==='unsaved closed edit'));
});
test('closed drafts with an unknown earlier write are not replayed after recovery retry',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-closed-unknown-')));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.cpp');await mkdir(workspace);await mkdir(profile);await writeFile(file,'disk');
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),backend=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),read=backend.list.bind(backend),write=backend.upsertSnapshot.bind(backend);let calls=0,writes=0,choice,dispose;
 backend.list=async()=>{if(++calls===1)throw Object.assign(Error('original draft store busy'),{code:'RECOVERY_BUSY'});return read();};backend.upsertSnapshot=async(...args)=>{writes++;return write(...args);};
 const service=rpcModule.exports.createDraftApi(backend),uri=require('node:url').pathToFileURL(file).toString(),document={dirty:true,version:1,getText:()=> 'unsaved closed edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(handler){dispose=handler;}};
 const editors={all:[widget],onCreated(){}},contribution=new DraftRecoveryContribution(editors,service,{warn(_message,action){if(action==='Retry draft recovery')return new Promise(resolve=>{choice=resolve;});}},{reachedState:async()=>{}});contribution.onStart();await assert.rejects(contribution.whenRestored(),/unavailable/);
 const unknown=Object.assign(Error('previous write outcome unknown'),{code:'WRITE_UNKNOWN'});contribution.errors.set(uri,unknown);dispose();editors.all=[];await contribution.serial;assert.equal(contribution.prewriteErrors.has(uri),false);
 choice('Retry draft recovery');await new Promise(resolve=>setImmediate(resolve));await contribution.whenRestored();await new Promise(resolve=>setImmediate(resolve));await contribution.serial;
 assert.equal(writes,0);assert.equal(contribution.errors.get(uri),unknown);assert.equal(contribution.detachedCheckpoints.get(uri)?.size,1);assert.equal(await readFile(file,'utf8'),'disk');
});
test('edits blocked before an unavailable recovery are backed up after explicit retry',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-draft-retry-dirty-')));t.after(()=>rm(root,{recursive:true,force:true}));const workspace=join(root,'workspace'),profile=join(root,'profile'),offline=profile+'-offline';await mkdir(workspace);await mkdir(profile);await rename(profile,offline);
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),backend=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),service=rpcModule.exports.createDraftApi(backend),uri='untitled:retry-edit',document={dirty:true,version:1,getText:()=> 'new unsaved edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};let choose,action;
 const contribution=new DraftRecoveryContribution({all:[widget],onCreated(){}},service,{warn(_message,choice){if(choice){action=choice;return new Promise(ok=>choose=ok);}}},{reachedState:async()=>{}});contribution.onStart();await assert.rejects(contribution.whenRestored(),/unavailable/);contribution.checkpoint(uri,contribution.tracked.get(uri));await contribution.serial;assert.equal(contribution.prewriteErrors.has(uri),true);await rename(offline,profile);choose(action);await new Promise(ok=>setImmediate(ok));await contribution.whenRestored();await contribution.serial;await contribution.flush();assert.equal((await backend.list()).entries[0].text,'new unsaved edit');
});
test('explicit unavailable-profile retry never clears an earlier unknown draft write',async()=>{
 const uri='untitled:unknown',unknown=Error('original write outcome unknown');let available=false,writes=0,choose,action;const document={dirty:true,version:1,getText:()=> 'keep edit',onContentChanged(){return{dispose(){}};},onDirtyChanged(){return{dispose(){}};}},widget={editor:{document},getResourceUri:()=>({toString:()=>uri}),onDispose(){}};
 const service={async list(){return available?{status:'ready',entries:[],generation:0}:{status:'unavailable',entries:[],warning:'Profile unavailable'};},async getBaseline(){return{hash:null};},async upsertSnapshot(){writes++;}};const contribution=new DraftRecoveryContribution({all:[widget],onCreated(){}},service,{warn(_message,choice){if(choice){action=choice;return new Promise(ok=>choose=ok);}}},{reachedState:async()=>{}});contribution.onStart();await assert.rejects(contribution.whenRestored(),/unavailable/);contribution.errors.set(uri,unknown);available=true;choose(action);await new Promise(ok=>setImmediate(ok));await contribution.whenRestored();await contribution.serial;await assert.rejects(contribution.flush(),error=>error===unknown);assert.equal(writes,0);assert.equal(contribution.prewriteErrors.has(uri),false);
});
test('partial or rejected original restoration never permits an automatic retry',async()=>{
 const failure=Error('original restore interrupted'),contribution=new DraftRecoveryContribution({all:[],onCreated(){}},{async list(){throw failure;}},{warn(){}},{reachedState:async()=>{}});contribution.onStart();await assert.rejects(contribution.whenRestored(),error=>error===failure);await assert.rejects(contribution.retryRestoration(),/cannot be retried safely/);
});
