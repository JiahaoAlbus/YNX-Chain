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

test('real editor replacement during baseline lookup leaves the original draft on disk',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-restore-replacement-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),file=join(workspace,'main.py');await mkdir(workspace);await mkdir(profile);await writeFile(file,'original disk');
 const uri=pathToFileURL(file).toString(),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),baseline=await store.getBaseline(uri,'original disk');
 await store.upsert({uri,baseHash:baseline.hash,text:'original unsaved draft'});
 const events=new Emitter(),resource={toString:()=>uri},applied=[],makeDocument=text=>({dirty:false,version:1,getText:()=>text,applySnapshot:({value})=>applied.push(value),onContentChanged:events.event,onDirtyChanged:events.event});
 const editor={node:globalThis.document.createElement('div'),document:makeDocument('original disk'),isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:events.event,onFocusChanged:events.event,onDidChangeReadOnly:events.event,dispose(){}};
 const widget=new EditorWidget(editor,{}),original=createDraftApi(store);let release,entered;const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>entered=resolve);
 const service={...original,async getBaseline(...args){const result=await original.getBaseline(...args);entered();await gate;return result;}},editors={all:[],async open(){return widget;}},recovery=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{});
 try{const pending=recovery.restore();await waiting;editor.document=makeDocument('new document');release();await assert.rejects(pending,/changed during recovery/i);assert.deepEqual(applied,[]);assert.equal((await store.list()).entries[0].text,'original unsaved draft');assert.equal(await readFile(file,'utf8'),'original disk');}
 finally{release();widget.dispose();events.dispose();}
});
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
for(const closing of ['first','second'])test(`different dirty documents for one URI survive closing the ${closing} real editor`,async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-distinct-models-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);
 const uri='untitled:separate-views',resource={toString:()=>uri},events=new Emitter(),views=[];
 const make=text=>{const document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:events.event,onDirtyChanged:events.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:events.event,onFocusChanged:events.event,onDidChangeReadOnly:events.event,dispose(){}},{});views.push(widget);return widget;};
 const first=make('first unsaved'),second=make('second unsaved');
 const store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),editors={all:views,async open(target){const document={dirty:false,version:1,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}};return{editor:{document},getResourceUri:()=>target};}};
 const recovery=new DraftRecoveryContribution(editors,createDraftApi(store),{warn(){},info(){}},{});recovery.track(first);recovery.track(second);
 (closing==='first'?first:second).dispose();await recovery.serial;await recovery.flush();
 const records=await store.list();assert.deepEqual(records.entries.map(entry=>entry.text).sort(),['first unsaved','second unsaved']);
 (closing==='first'?second:first).dispose();await recovery.serial;
});
test('three distinct editor models retain every draft when the primary and another view close',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-three-models-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const resource={toString:()=> 'untitled:three-views'},events=new Emitter(),views=[];
 const make=text=>{const document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:events.event,onDirtyChanged:events.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:events.event,onFocusChanged:events.event,onDidChangeReadOnly:events.event,dispose(){}},{});views.push(widget);return widget;};
 const first=make('first draft'),second=make('second draft'),third=make('third draft'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()});
 const editors={all:views,async open(target){const document={dirty:false,version:1,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}};return{editor:{document},getResourceUri:()=>target};}};
 const recovery=new DraftRecoveryContribution(editors,createDraftApi(store),{warn(){},info(){}},{});recovery.track(first);recovery.track(second);recovery.track(third);
 first.dispose();third.dispose();await recovery.serial;await recovery.flush();assert.deepEqual((await store.list()).entries.map(entry=>entry.text).sort(),['first draft','second draft','third draft']);
 second.dispose();await recovery.serial;
});
test('close barrier preserves different dirty documents while both real editors remain open',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-open-models-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);
 const resource={toString:()=> 'untitled:separate-open-views'},events=new Emitter(),views=[];
 const make=text=>{const document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:events.event,onDirtyChanged:events.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:events.event,onFocusChanged:events.event,onDidChangeReadOnly:events.event,dispose(){}},{});views.push(widget);return widget;};
 const first=make('first open draft'),second=make('second open draft'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()});
 const editors={all:views,async open(target){const document={dirty:false,version:1,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}};return{editor:{document},getResourceUri:()=>target};}};
 const recovery=new DraftRecoveryContribution(editors,createDraftApi(store),{warn(){},info(){}},{});recovery.track(first);recovery.track(second);await recovery.flush();
 const records=await store.list();assert.deepEqual(records.entries.map(entry=>entry.text).sort(),['first open draft','second open draft']);
 first.dispose();second.dispose();await recovery.serial;
});
test('saving one of two matching documents does not remove the other unsaved draft',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-shared-text-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const resource={toString:()=> 'untitled:matching-open-views'},events=new Emitter(),editorEvents=new Emitter(),views=[];
 const make=()=>{const document={dirty:true,version:1,text:'matching unsaved',getText(){return this.text;},onContentChanged:events.event,onDirtyChanged:events.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return widget;};
 const first=make(),second=make(),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),recovery=new DraftRecoveryContribution({all:views},createDraftApi(store),{warn(){}},{});
 recovery.track(first);recovery.track(second);await recovery.flush();first.editor.document.dirty=false;first.editor.document.version++;events.fire();await recovery.serial;
 assert.ok((await store.list()).entries.some(entry=>entry.text==='matching unsaved'));assert.equal(second.editor.document.dirty,true);first.dispose();second.dispose();await recovery.serial;
});
test('a separate editor edit during the close barrier is also backed up',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-barrier-edit-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const uri='untitled:barrier-views',resource={toString:()=>uri},events=new Emitter(),views=[];
 const make=text=>{const document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:events.event,onDirtyChanged:events.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:events.event,onFocusChanged:events.event,onDidChangeReadOnly:events.event,dispose(){}},{});views.push(widget);return widget;};
 const first=make('primary'),second=make('secondary before'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store);let started,release,paused=false;
 const waiting=new Promise(resolve=>started=resolve),gate=new Promise(resolve=>release=resolve),service={...api,async upsertSnapshot(entry,expected){if(entry.uri!==uri&&!paused){paused=true;started();await gate;}return api.upsertSnapshot(entry,expected);}};
 const editors={all:views,async open(target){const document={dirty:false,version:1,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}};return{editor:{document},getResourceUri:()=>target};}};
 const recovery=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{});recovery.track(first);recovery.track(second);
 const pending=recovery.flush();try{await waiting;second.editor.document.text='secondary after';second.editor.document.version++;release();await pending;
  const entries=(await store.list()).entries;assert.ok(entries.some(entry=>entry.text==='primary'));assert.ok(entries.some(entry=>entry.text==='secondary after'));
 }finally{release();first.dispose();second.dispose();await recovery.serial;}
});
test('different open editor models receive independent automatic draft checkpoints',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-separate-auto-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const resource={toString:()=> 'untitled:auto-views'},editorEvents=new Emitter(),views=[];
 const make=text=>{const changes=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:changes.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return{widget,document,changes};};
 const first=make('first auto'),second=make('second auto'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),recovery=new DraftRecoveryContribution({all:views},createDraftApi(store),{warn(){}},{});
 recovery.track(first.widget);recovery.track(second.widget);await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;
 let entries=(await store.list()).entries;assert.deepEqual(entries.map(entry=>entry.text).sort(),['first auto','second auto']);
 second.document.text='second updated';second.document.version++;second.changes.fire();await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;
 entries=(await store.list()).entries;assert.deepEqual(entries.map(entry=>entry.text).sort(),['first auto','second updated']);first.widget.dispose();second.widget.dispose();await recovery.serial;
});
for(const registered of [true,false])test(`two views sharing a secondary document keep one backup when the surviving view is ${registered?'already tracked':'new'}`,async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-shared-secondary-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const resource={toString:()=> 'untitled:shared-secondary'},editorEvents=new Emitter(),views=[];
 const model=text=>{const changes=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:changes.event};return{document,changes};};
 const view=document=>{const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return widget;};
 const primary=model('primary'),secondary=model('shared secondary'),first=view(primary.document),second=view(secondary.document),third=view(secondary.document),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()});
 const recovery=new DraftRecoveryContribution({all:views},createDraftApi(store),{warn(){}},{});recovery.track(first);recovery.track(second);if(registered)recovery.track(third);
 try{await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;assert.deepEqual((await store.list()).entries.map(entry=>entry.text).sort(),['primary','shared secondary']);
  second.dispose();secondary.document.text='updated shared secondary';secondary.document.version++;secondary.changes.fire();await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;
  assert.deepEqual((await store.list()).entries.map(entry=>entry.text).sort(),['primary','updated shared secondary']);
 }finally{first.dispose();if(!second.isDisposed)second.dispose();third.dispose();await recovery.serial;}
});
test('a promoted editor retires its duplicate only after its original draft is confirmed',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-promoted-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const resource={toString:()=> 'untitled:promoted-view'},events=new Emitter(),views=[];
 const make=text=>{const document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:events.event,onDirtyChanged:events.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:events.event,onFocusChanged:events.event,onDidChangeReadOnly:events.event,dispose(){}},{});views.push(widget);return widget;};
 const first=make('former primary'),second=make('promoted draft'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()});
 const editors={all:views,async open(target){const document={dirty:false,version:1,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}};return{editor:{document},getResourceUri:()=>target};}};
 const recovery=new DraftRecoveryContribution(editors,createDraftApi(store),{warn(){},info(){}},{});recovery.track(first);recovery.track(second);await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;
 assert.deepEqual((await store.list()).entries.map(entry=>entry.text).sort(),['former primary','promoted draft']);first.dispose();await recovery.serial;await recovery.flush();
 assert.deepEqual((await store.list()).entries.map(entry=>entry.text).sort(),['former primary','promoted draft']);second.dispose();await recovery.serial;
});
test('a promoted shared document keeps auto-saving after its first view closes',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-promote-shared-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const resource={toString:()=> 'untitled:promote-shared'},editorEvents=new Emitter(),views=[];
 const model=text=>{const changes=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:changes.event};return{document,changes};};
 const view=document=>{const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return widget;};
 const original=model('former primary'),shared=model('promoted initial'),first=view(original.document),second=view(shared.document),third=view(shared.document),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()});
 const editors={all:views,async open(target){const document={dirty:false,version:1,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}};return{editor:{document},getResourceUri:()=>target};}};
 const recovery=new DraftRecoveryContribution(editors,createDraftApi(store),{warn(){},info(){}},{});recovery.track(first);recovery.track(second);recovery.track(third);
 try{await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;first.dispose();await recovery.serial;await recovery.flush();second.dispose();
  shared.document.text='promoted updated';shared.document.version++;shared.changes.fire();await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;
  assert.deepEqual((await store.list()).entries.map(entry=>entry.text).sort(),['former primary','promoted updated']);
 }finally{if(!first.isDisposed)first.dispose();if(!second.isDisposed)second.dispose();third.dispose();await recovery.serial;}
});
test('a promoted editor keeps its independent backup when the original write reply is lost',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-promote-unknown-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const uri='untitled:promote-unknown',resource={toString:()=>uri},events=new Emitter(),views=[];
 const make=text=>{const document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:events.event,onDirtyChanged:events.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:events.event,onFocusChanged:events.event,onDidChangeReadOnly:events.event,dispose(){}},{});views.push(widget);return widget;};
 const first=make('former primary'),second=make('promoted draft'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store),lost=Error('promoted write reply lost');let removals=0;
 const service={...api,async upsertSnapshot(entry,expected){const receipt=await api.upsertSnapshot(entry,expected);if(entry.uri===uri&&entry.text==='promoted draft')throw lost;return receipt;},async removeSnapshot(...args){removals++;return api.removeSnapshot(...args);}};
 const editors={all:views,async open(target){const document={dirty:false,version:1,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}};return{editor:{document},getResourceUri:()=>target};}};
 const recovery=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{});recovery.track(first);recovery.track(second);
 try{await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;first.dispose();await recovery.serial;await assert.rejects(recovery.flush(),error=>error===lost);
  assert.equal(removals,0);assert.equal((await store.list()).entries.filter(entry=>entry.text==='promoted draft').length,2);assert.equal(second.editor.document.dirty,true);
 }finally{if(!first.isDisposed)first.dispose();second.dispose();await recovery.serial;}
});
test('a promoted backup removal with a lost receipt remains unknown and is not repeated',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-promote-remove-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const uri='untitled:promote-remove',resource={toString:()=>uri},events=new Emitter(),views=[];
 const make=text=>{const document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:events.event,onDirtyChanged:events.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:events.event,onFocusChanged:events.event,onDidChangeReadOnly:events.event,dispose(){}},{});views.push(widget);return widget;};
 const first=make('former primary'),second=make('promoted draft'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store),lost=Error('promoted removal reply lost');let removals=0;
 const service={...api,async removeSnapshot(target,expected){removals++;await api.removeSnapshot(target,expected);throw lost;}};
 const editors={all:views,async open(target){const document={dirty:false,version:1,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}};return{editor:{document},getResourceUri:()=>target};}};
 const recovery=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{});recovery.track(first);recovery.track(second);
 try{await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;first.dispose();await recovery.serial;await assert.rejects(recovery.flush(),error=>error===lost);
  await assert.rejects(recovery.flush(),error=>error===lost);assert.equal(removals,1);assert.ok((await store.list()).entries.some(entry=>entry.text==='promoted draft'));
 }finally{if(!first.isDisposed)first.dispose();second.dispose();await recovery.serial;}
});
test('a saved separate editor retires only its confirmed matching automatic backup',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-separate-saved-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const resource={toString:()=> 'untitled:auto-saved'},editorEvents=new Emitter(),views=[];
 const make=text=>{const changes=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:changes.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return{widget,document,changes};};
 const first=make('primary remains dirty'),second=make('secondary saved'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),recovery=new DraftRecoveryContribution({all:views},createDraftApi(store),{warn(){}},{});
 recovery.track(first.widget);recovery.track(second.widget);await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;assert.equal((await store.list()).entries.length,2);
 second.document.dirty=false;second.document.version++;second.changes.fire();await recovery.serial;
 assert.deepEqual((await store.list()).entries.map(entry=>entry.text),['primary remains dirty']);assert.equal(first.document.dirty,true);
 first.widget.dispose();second.widget.dispose();await recovery.serial;
});
test('saving a separate editor retains its backup while that recovery copy is open',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-open-backup-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const resource={toString:()=> 'untitled:open-backup'},editorEvents=new Emitter(),views=[];
 const make=text=>{const changes=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:changes.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return{widget,document,changes};};
 const first=make('primary'),second=make('separate'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),recovery=new DraftRecoveryContribution({all:views},createDraftApi(store),{warn(){}},{});
 recovery.track(first.widget);recovery.track(second.widget);await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;
 const copyUri=recovery.separateMonitors.get(second.widget).uri;views.push({isDisposed:false,getResourceUri:()=>({toString:()=>copyUri})});
 second.document.dirty=false;second.document.version++;second.changes.fire();await recovery.serial;assert.ok((await store.list()).entries.some(entry=>entry.uri===copyUri&&entry.text==='separate'));
 first.widget.dispose();second.widget.dispose();await recovery.serial;
});
test('a separate backup removal with a lost receipt is not dispatched again',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-separate-remove-unknown-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const uri='untitled:separate-remove-unknown',resource={toString:()=>uri},editorEvents=new Emitter(),views=[];
 const make=text=>{const changes=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:changes.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return{widget,document,changes};};
 const first=make('primary'),second=make('separate'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store),lost=Error('original removal reply lost');let attempts=0;
 const service={...api,async removeSnapshot(target,expected){if(target!==uri){attempts++;await api.removeSnapshot(target,expected);throw lost;}return api.removeSnapshot(target,expected);}};
 const recovery=new DraftRecoveryContribution({all:views},service,{warn(){}},{});recovery.track(first.widget);recovery.track(second.widget);
 try{await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;second.document.dirty=false;second.document.version++;second.changes.fire();await recovery.serial;
  second.changes.fire();await recovery.serial;assert.equal(attempts,1);await assert.rejects(recovery.flush(),error=>error===lost);assert.ok((await store.list()).entries.some(entry=>entry.text==='primary'));
 }finally{first.widget.dispose();second.widget.dispose();await recovery.serial;}
});
test('an unknown separate-model backup is never replayed after its receipt is lost',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-separate-unknown-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const uri='untitled:auto-unknown',resource={toString:()=>uri},editorEvents=new Emitter(),views=[];
 const make=text=>{const changes=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:changes.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return{widget,document,changes};};
 const first=make('first'),second=make('original separate'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store),lost=Error('original separate backup reply lost');let attempts=0;
 const service={...api,async upsertSnapshot(entry,expected){if(entry.uri!==uri){attempts++;await api.upsertSnapshot(entry,expected);throw lost;}return api.upsertSnapshot(entry,expected);}};
 const recovery=new DraftRecoveryContribution({all:views},service,{warn(){}},{});recovery.track(first.widget);recovery.track(second.widget);
 try{await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;second.document.text='new separate';second.document.version++;second.changes.fire();await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;
  assert.equal(attempts,1);await assert.rejects(recovery.flush(),error=>error===lost);assert.ok((await store.list()).entries.some(entry=>entry.text==='original separate'));assert.equal(second.document.text,'new separate');
  const monitor=recovery.separateMonitors.get(second.widget);second.document.dirty=false;second.document.version++;second.changes.fire();await recovery.serial;
  recovery.restoration=Promise.resolve('unavailable');recovery.retryableUnavailable=true;recovery.restore=async()=> 'ready';await recovery.retryRestoration();await new Promise(resolve=>setImmediate(resolve));await recovery.serial;
  assert.equal(recovery.errors.get(monitor.uri),lost);assert.equal(attempts,1);await assert.rejects(recovery.flush(),error=>error===lost);
 }finally{first.widget.dispose();second.widget.dispose();await recovery.serial;}
});
test('retrying unavailable recovery checkpoints an unchanged separate editor',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-separate-restore-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const resource={toString:()=> 'untitled:separate-restoration'},editorEvents=new Emitter(),created=new Emitter(),views=[];
 const make=text=>{const changes=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:changes.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return widget;};
 const first=make('primary'),second=make('separate'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store);let available=false;
 const service={...api,async list(){return available?api.list():{status:'unavailable',entries:[],warning:'offline'};}};
 const recovery=new DraftRecoveryContribution({all:views,onCreated:created.event},service,{warn(){}},{reachedState:async()=>{}});recovery.onStart();
 try{assert.equal(await recovery.restoration,'unavailable');await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;assert.deepEqual((await store.list()).entries,[]);
  available=true;assert.equal(await recovery.retryRestoration(),'ready');await new Promise(resolve=>setImmediate(resolve));
  for(;;){const pending=recovery.serial;await pending;if(pending===recovery.serial)break;}
  assert.deepEqual((await store.list()).entries.map(entry=>entry.text).sort(),['primary','separate']);
 }finally{first.dispose();second.dispose();await recovery.serial;}
});
test('close during recovery retry waits for the already queued separate checkpoint',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-retry-close-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const uri='untitled:retry-close',resource={toString:()=>uri},editorEvents=new Emitter(),created=new Emitter(),views=[];
 const make=text=>{const changes=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:changes.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return widget;};
 const first=make('primary'),second=make('separate'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store);let available=false,entered,release,settled=false;
 const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 const service={...api,async list(){return available?api.list():{status:'unavailable',entries:[],warning:'offline'};},async upsertSnapshot(entry,expected){if(entry.uri!==uri){entered();await gate;}return api.upsertSnapshot(entry,expected);}};
 const recovery=new DraftRecoveryContribution({all:views,onCreated:created.event},service,{warn(){}},{reachedState:async()=>{}});recovery.onStart();
 try{assert.equal(await recovery.restoration,'unavailable');await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;available=true;assert.equal(await recovery.retryRestoration(),'ready');
  const closing=recovery.flush();void closing.then(()=>{settled=true;},()=>{settled=true;});await started;await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
  release();await closing;assert.deepEqual((await store.list()).entries.map(entry=>entry.text).sort(),['primary','separate']);
 }finally{release();first.dispose();second.dispose();await recovery.serial;}
});
test('a separate editor saved while recovery is unavailable does not block close after retry',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-saved-offline-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const resource={toString:()=> 'untitled:saved-offline'},editorEvents=new Emitter(),created=new Emitter(),views=[];
 const make=text=>{const changes=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:changes.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return{widget,document,changes};};
 const first=make('primary'),second=make('saved separate'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store);let available=false;
 const service={...api,async list(){return available?api.list():{status:'unavailable',entries:[],warning:'offline'};}};
 const recovery=new DraftRecoveryContribution({all:views,onCreated:created.event},service,{warn(){}},{reachedState:async()=>{}});recovery.onStart();
 try{assert.equal(await recovery.restoration,'unavailable');await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;
  second.document.dirty=false;second.document.version++;second.changes.fire();await recovery.serial;available=true;assert.equal(await recovery.retryRestoration(),'ready');
  await new Promise(resolve=>setImmediate(resolve));for(;;){const pending=recovery.serial;await pending;if(pending===recovery.serial)break;}
  await recovery.flush();assert.deepEqual((await store.list()).entries.map(entry=>entry.text),['primary']);
 }finally{first.widget.dispose();second.widget.dispose();await recovery.serial;}
});
for(const superseded of [false,true])test(`separate backup retry notification ${superseded?'cannot replay a later unknown write':'retries the original busy backup'}`,async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-separate-notice-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const uri='untitled:separate-notice',resource={toString:()=>uri},editorEvents=new Emitter(),views=[];
 const make=text=>{const changes=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:changes.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return widget;};
 const first=make('primary'),second=make('separate'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store),busy=Object.assign(Error('store busy'),{code:'RECOVERY_BUSY'}),lost=Error('later backup reply lost');let attempts=0,choose,offered;
 const service={...api,async upsertSnapshot(entry,expected){if(entry.uri!==uri){if(++attempts===1)throw busy;const receipt=await api.upsertSnapshot(entry,expected);if(superseded)throw lost;return receipt;}return api.upsertSnapshot(entry,expected);}};
 const recovery=new DraftRecoveryContribution({all:views},service,{warn(_message,action){if(action){offered=action;return new Promise(resolve=>choose=resolve);}}},{});recovery.track(first);recovery.track(second);
 try{await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;assert.equal(offered,'Retry draft backup');
  if(superseded){recovery.checkpointSeparate(recovery.separateMonitors.get(second));await recovery.serial;assert.equal(attempts,2);}
  choose(offered);await new Promise(resolve=>setImmediate(resolve));for(;;){const pending=recovery.serial;await pending;if(pending===recovery.serial)break;}
  assert.equal(attempts,2);if(superseded)await assert.rejects(recovery.flush(),error=>error===lost);else assert.ok((await store.list()).entries.some(entry=>entry.text==='separate'));
 }finally{first.dispose();second.dispose();await recovery.serial;}
});
test('a confirmed busy separate cleanup offers a retry for that cleanup',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-separate-cleanup-notice-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const uri='untitled:separate-cleanup-notice',resource={toString:()=>uri},editorEvents=new Emitter(),views=[];
 const make=text=>{const changes=new Emitter(),dirtyChanged=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:dirtyChanged.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return{widget,document,dirtyChanged};};
 const first=make('primary'),second=make('separate'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store),busy=Object.assign(Error('store busy'),{code:'RECOVERY_BUSY'});let attempts=0,offered,choose;
 const service={...api,async removeSnapshot(target,expected){if(target!==uri&&++attempts===1)throw busy;return api.removeSnapshot(target,expected);}};
 const recovery=new DraftRecoveryContribution({all:views},service,{warn(_message,action){if(action){offered=action;return new Promise(resolve=>choose=resolve);}}},{});recovery.track(first.widget);recovery.track(second.widget);
 try{await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;second.document.dirty=false;second.document.version++;second.dirtyChanged.fire();await recovery.serial;assert.equal(offered,'Retry draft cleanup');
  choose(offered);await new Promise(resolve=>setImmediate(resolve));await recovery.serial;assert.equal(attempts,2);assert.deepEqual((await store.list()).entries.map(entry=>entry.text),['primary']);
 }finally{first.widget.dispose();second.widget.dispose();await recovery.serial;}
});
for(const operation of ['checkpoint','removal'])test(`a confirmed busy separate draft ${operation} can retry through the close barrier`,async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-separate-busy-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const uri='untitled:separate-busy',resource={toString:()=>uri},editorEvents=new Emitter(),views=[];
 const make=text=>{const changes=new Emitter(),dirtyChanged=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:dirtyChanged.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return{widget,document,changes,dirtyChanged};};
 const first=make('primary'),second=make('separate'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store),busy=Object.assign(Error('original draft store busy'),{code:'RECOVERY_BUSY'});let attempts=0;
 const service={...api,async upsertSnapshot(entry,expected){if(operation==='checkpoint'&&entry.uri!==uri&&++attempts===1)throw busy;return api.upsertSnapshot(entry,expected);},async removeSnapshot(target,expected){if(operation==='removal'&&target!==uri&&++attempts===1)throw busy;return api.removeSnapshot(target,expected);}};
 const editors={all:views,async open(target){const document={dirty:false,version:1,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}};return{editor:{document},getResourceUri:()=>target};}};
 const recovery=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{});recovery.track(first.widget);recovery.track(second.widget);
 try{await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;if(operation==='removal'){second.document.dirty=false;second.document.version++;second.dirtyChanged.fire();await recovery.serial;}
  assert.equal(attempts,1);await recovery.flush();assert.equal(attempts,2);const texts=(await store.list()).entries.map(entry=>entry.text).sort();assert.deepEqual(texts,operation==='checkpoint'?['primary','separate']:['primary']);
 }finally{first.widget.dispose();second.widget.dispose();await recovery.serial;}
});
test('a busy separate checkpoint followed by a lost receipt is not retried again',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-busy-unknown-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const uri='untitled:busy-then-unknown',resource={toString:()=>uri},editorEvents=new Emitter(),views=[];
 const make=text=>{const changes=new Emitter(),document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:changes.event,onDirtyChanged:changes.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:editorEvents.event,onFocusChanged:editorEvents.event,onDidChangeReadOnly:editorEvents.event,dispose(){}},{});views.push(widget);return{widget,document};};
 const first=make('primary'),second=make('separate'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store),busy=Object.assign(Error('store busy'),{code:'RECOVERY_BUSY'}),lost=Error('retry reply lost');let attempts=0;
 const service={...api,async upsertSnapshot(entry,expected){if(entry.uri!==uri){if(++attempts===1)throw busy;await api.upsertSnapshot(entry,expected);throw lost;}return api.upsertSnapshot(entry,expected);}};
 const recovery=new DraftRecoveryContribution({all:views},service,{warn(){}},{});recovery.track(first.widget);recovery.track(second.widget);
 try{await new Promise(resolve=>setTimeout(resolve,250));await recovery.serial;await assert.rejects(recovery.flush(),error=>error===lost);await assert.rejects(recovery.flush(),error=>error===lost);
  assert.equal(attempts,2);assert.ok((await store.list()).entries.some(entry=>entry.text==='separate'));assert.equal(second.document.dirty,true);
 }finally{first.widget.dispose();second.widget.dispose();await recovery.serial;}
});
for(const outcome of ['busy-before-close','busy-after-close','unknown-after-close'])test(`closing a separate editor preserves ${outcome} correctly`,async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-editor-close-separate-outcome-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace);await mkdir(profile);const uri='untitled:close-separate-outcome',resource={toString:()=>uri},events=new Emitter(),views=[];
 const make=text=>{const document={dirty:true,version:1,text,getText(){return this.text;},onContentChanged:events.event,onDirtyChanged:events.event};
  const widget=new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:events.event,onFocusChanged:events.event,onDidChangeReadOnly:events.event,dispose(){}},{});views.push(widget);return widget;};
 const first=make('primary'),second=make('separate'),store=new DraftRecoveryStore({workspace,profile,processLease:async(_directory,task)=>task()}),api=createDraftApi(store),busy=Object.assign(Error('store busy'),{code:'RECOVERY_BUSY'}),lost=Error('original reply lost');let attempts=0,entered,release;
 const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 const service={...api,async upsertSnapshot(entry,expected){if(entry.uri!==uri && entry.text==='separate' && ++attempts===1){entered();if(outcome!=='busy-before-close')await gate;if(outcome==='unknown-after-close'){await api.upsertSnapshot(entry,expected);throw lost;}throw busy;}return api.upsertSnapshot(entry,expected);}};
 const editors={all:views,async open(target){const document={dirty:false,version:1,text:'',getText(){return this.text;},applySnapshot({value}){this.text=value;this.dirty=true;this.version++;}};return{editor:{document},getResourceUri:()=>target};}};
 const recovery=new DraftRecoveryContribution(editors,service,{warn(){},info(){}},{});recovery.track(first);recovery.track(second);
 try{await started;if(outcome==='busy-before-close')await recovery.serial;second.dispose();release();await recovery.serial;
  if(outcome==='unknown-after-close'){await assert.rejects(recovery.flush(),error=>error===lost);await assert.rejects(recovery.flush(),error=>error===lost);assert.equal(attempts,1);}
  else {await recovery.flush();assert.deepEqual((await store.list()).entries.map(entry=>entry.text).sort(),['primary','separate']);}
 }finally{release();first.dispose();if(!second.isDisposed)second.dispose();await recovery.serial;}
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
