import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,mkdir,realpath,writeFile,readFile,rename,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
await import('./python-terminal-test-fixture.mjs');
const require=createRequire(import.meta.url);
const {EditorWidget}=require('@theia/editor/lib/browser/editor-widget');
const {DraftRecoveryContribution}=require('../../ynx-workbench/lib/draft-recovery');
const {Emitter}=require('@theia/core/lib/common/event');
const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store');
const {createDraftApi}=require('../../ynx-workbench/lib/draft-recovery-rpc');

test('real Theia EditorWidget captures dirty text before releasing its model',async()=>{
 let modelDisposed=false;const writes=[],events=new Emitter();
 const document={dirty:true,version:1,getText(){if(modelDisposed)throw Error('editor model has been released');return 'unsaved changes';},onContentChanged:events.event,onDirtyChanged:events.event};
 const resource={toString:()=> 'file:///project/source.cpp'};
 const editor={node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:events.event,onFocusChanged:events.event,onDidChangeReadOnly:events.event,dispose(){modelDisposed=true;}};
 const widget=new EditorWidget(editor,{}),contribution=new DraftRecoveryContribution({all:[widget]},{async getBaseline(){return{hash:null};},async upsertSnapshot(entry){writes.push(entry.text);return{status:'saved',generation:1};}},{warn(){}},{});
 contribution.track(widget);widget.dispose();await contribution.serial;
 assert.equal(modelDisposed,true);assert.equal(contribution.errors.size,0);assert.deepEqual(writes,['unsaved changes']);
});
test('two real editor views capture the final shared draft exactly once',async()=>{
 let references=2,disposed=false;const writes=[],events=new Emitter();
 const document={dirty:true,version:1,text:'first',getText(){if(disposed)throw Error('model released');return this.text;},onContentChanged:events.event,onDirtyChanged:events.event};
 const resource={toString:()=> 'file:///project/shared.cpp'};
 const make=()=>new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:events.event,onFocusChanged:events.event,onDidChangeReadOnly:events.event,dispose(){if(!--references)disposed=true;}},{});
 const first=make(),second=make(),contribution=new DraftRecoveryContribution({all:[first,second]},{async getBaseline(){return{hash:null};},async upsertSnapshot(entry){writes.push(entry.text);return{status:'saved',generation:1};}},{warn(){}},{});
 contribution.track(first);contribution.track(second);first.dispose();assert.equal(disposed,false);assert.deepEqual(writes,[]);
 document.text='final';document.version++;second.dispose();await contribution.serial;
 assert.equal(disposed,true);assert.equal(contribution.errors.size,0);assert.deepEqual(writes,['final']);
});
test('real editor close persists a draft that a fresh store restores without changing the file',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-reopen-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'disk contents');
 const uri=pathToFileURL(file).toString(),resource={toString:()=>uri},lease=async(_directory,task)=>task(),events=new Emitter(),editorEvents=new Emitter();let disposed=false;
 const original={dirty:false,version:1,text:'disk contents',getText(){if(disposed)throw Error('model released');return this.text;},onContentChanged:events.event,onDirtyChanged:events.event};
 const editor={node:globalThis.document.createElement('div'),document:original,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){disposed=true;}};
 const widget=new EditorWidget(editor,{}),store=new DraftRecoveryStore({workspace,profile,processLease:lease});
 const contribution=new DraftRecoveryContribution({all:[widget]},createDraftApi(store),{warn(){}},{});contribution.track(widget);
 original.text='unsaved changes';original.dirty=true;original.version++;events.fire();widget.dispose();await contribution.serial;
 assert.equal(disposed,true);assert.equal(contribution.errors.size,0);assert.equal(await readFile(file,'utf8'),'disk contents');
 const restarted=new DraftRecoveryStore({workspace,profile,processLease:lease}),records=await restarted.list();assert.equal(records.entries.length,1);assert.equal(records.entries[0].text,'unsaved changes');
 const restored={dirty:false,version:1,text:'disk contents',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}};
 const recovery=new DraftRecoveryContribution({all:[],async open(){return{editor:{document:restored}};}},createDraftApi(restarted),{warn(){},info(){}},{});
 assert.equal(await recovery.restore(),'ready');assert.equal(restored.text,'unsaved changes');assert.equal(restored.dirty,true);assert.equal(await readFile(file,'utf8'),'disk contents');
});
test('a malformed recovery listing leaves the real saved archive and editor untouched',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-invalid-list-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.js');await mkdir(workspace);await mkdir(profile);await writeFile(file,'disk contents');
 const uri=pathToFileURL(file).toString(),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store);
 const baseline=await store.getBaseline(uri,'disk contents');await store.upsertSnapshot({uri,text:'unsaved draft',baseHash:baseline.hash},null);
 const archive=join(profile,'ynx-draft-recovery-v1','a.json'),before=await readFile(archive);let opens=0,writes=0;
 const service={...api,async list(){const listing=await api.list();return {...listing,entries:[...listing.entries,{uri:'file:///other.js',text:42,baseHash:null}]};},async upsertSnapshot(...args){writes++;return api.upsertSnapshot(...args);},async removeSnapshot(...args){writes++;return api.removeSnapshot(...args);}};
 const recovery=new DraftRecoveryContribution({all:[],async open(){opens++;throw Error('unexpected editor open');}},service,{warn(){},info(){}},{});
 await assert.rejects(recovery.restore(),/recovery.*invalid/i);assert.equal(opens,0);assert.equal(writes,0);assert.deepEqual(await readFile(archive),before);assert.equal(await readFile(file,'utf8'),'disk contents');assert.equal((await store.list()).entries[0].text,'unsaved draft');
});
test('a replaced workspace never receives a previous workspace draft after restart',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-workspace-replaced-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),original=join(root,'workspace-original'),profile=join(root,'profile'),file=join(workspace,'main.js'),lease=async(_directory,task)=>task();await mkdir(workspace);await mkdir(profile);await writeFile(file,'same saved content');
 const uri=pathToFileURL(file).toString(),store=new DraftRecoveryStore({workspace,profile,processLease:lease}),baseline=await store.getBaseline(uri,'same saved content');await store.upsertSnapshot({uri,text:'original unsaved draft',baseHash:baseline.hash},null);
 await rename(workspace,original);await mkdir(workspace);await writeFile(file,'same saved content');let opens=0;
 const replacement=new DraftRecoveryContribution({all:[],async open(){opens++;throw Error('replacement must not open');}},createDraftApi(new DraftRecoveryStore({workspace,profile,processLease:lease})),{warn(){},info(){}},{});
 assert.equal(await replacement.restore(),'unavailable');assert.equal(opens,0);assert.equal(await readFile(file,'utf8'),'same saved content');
 await rm(workspace,{recursive:true});await rename(original,workspace);
 const recovered={dirty:false,version:1,text:'same saved content',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}};
 const originalRecovery=new DraftRecoveryContribution({all:[],async open(){return{editor:{document:recovered}};}},createDraftApi(new DraftRecoveryStore({workspace,profile,processLease:lease})),{warn(){},info(){}},{});
 assert.equal(await originalRecovery.restore(),'ready');assert.equal(recovered.text,'original unsaved draft');assert.equal(await readFile(file,'utf8'),'same saved content');
});
test('real editor views preserve both sides when a user opens a conflict recovery copy',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-conflict-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);
 const store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),uri='untitled:original';await store.upsertSnapshot({uri,text:'other window',baseHash:null},null);
 const documents=new Map(),views=[],event=new Emitter();let recovery,choose,copy;
 function makeView(resource,text,dirty){
  const changes=new Emitter(),document={dirty,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:changes.event,applySnapshot({value}){this.text=value;this.dirty=true;this.version++;changes.fire();}};
  const editor={node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:event.event,onFocusChanged:event.event,onDidChangeReadOnly:event.event,dispose(){}};
  const widget=new EditorWidget(editor,{});documents.set(resource.toString(),document);views.push(widget);return widget;
 }
 const original=makeView({toString:()=>uri},'my work',true),editors={all:views,async open(resource){copy=makeView(resource,'',false);recovery.track(copy);return copy;}};
 recovery=new DraftRecoveryContribution(editors,createDraftApi(store),{warn(_text,action){return new Promise(resolve=>choose=()=>resolve(action));},info(){}},{});recovery.track(original);
 await assert.rejects(recovery.flush(),/changed/);choose();await new Promise(resolve=>setImmediate(resolve));await recovery.serial;await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;
 const records=await store.list(),copyUri=copy.getResourceUri().toString();assert.equal(records.entries.find(entry=>entry.uri===uri).text,'other window');assert.equal(records.entries.find(entry=>entry.uri===copyUri).text,'my work');
 assert.equal(documents.get(uri).dirty,true);assert.equal(documents.get(uri).text,'my work');assert.equal(documents.get(copyUri).text,'my work');
});
