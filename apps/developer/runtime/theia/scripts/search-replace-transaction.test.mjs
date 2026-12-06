import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const { replaceBatch, createReplacementPreview, openSearchResult } = require('../../ynx-workbench/lib/search-replace-transaction');
const { ReferenceCollection } = require('@theia/core/lib/common/reference');
const { Emitter } = require('@theia/core/lib/common/event');
function fixture(resources=['a','b']) {
  const rows=resources.map(fileUri=>({kind:'line',fileUri,lineText:'old',character:1,length:3}));
  const gate={};gate.started=new Promise(resolve=>gate.entered=resolve);gate.wait=new Promise(resolve=>gate.release=resolve);
  let reads=0,applies=0,saves=0,disposals=0,removed=0;const errors=[];
  const models=new Map(rows.map(row=>[row.fileUri,{getVersionId:()=>1,getValueInRange:()=> 'old'}]));
  const documents=new Map(rows.map(row=>{const events=new Emitter();const document={textEditorModel:models.get(row.fileUri),dirty:false,version:1,getText:()=> 'new',onContentChanged:events.event,onDirtyChanged:events.event,dispose(){disposals++;events.dispose();},setDirty(value){this.dirty=value;events.fire();}};return [row.fileUri,document];}));
  const collection=new ReferenceCollection(async uri=>documents.get(uri)),root={folderUri:'project',children:[]};
  for(const row of rows){const file={kind:'file',fileUri:row.fileUri,parent:root,children:[row]};row.parent=file;root.children.push(file);}
  const widget={resultTree:new Map([[root.folderUri,root]]),searchTerm:'old',_replaceTerm:'new',
    confirmReplaceAll:async()=>true,findEndCharacterPosition:()=>({line:0,character:3}),removeNode(){removed++;},
    ynxSearchMessages:{error:message=>{errors.push(message);}},
    ynxSearchWorkspace:{textModelService:{async createModelReference(uri){if(++reads===1){gate.entered();await gate.wait;}return collection.acquire(uri);}},
      async applyBulkEdit(){applies++;for(const document of documents.values())document.dirty=true;return {isApplied:true};},async saveAll(){saves++;for(const document of documents.values())document.dirty=false;}},
  };
  const deps={isFile:node=>node.kind==='file',isLine:node=>node.kind==='line',range:()=>({}),uri:value=>value,edit:(target,text,version)=>({target,text,version}),expandReplacement:(_document,_range,_query,_options,replacement)=>replacement,original(){assert.fail('must use multi-file path');}};
  return {widget,deps,gate,errors,documents,models,rows,collection,counts:()=>({applies,saves,disposals,removed})};
}
test('replacement preview discards an obsolete search and releases its model',async()=>{
 const f=fixture(['a']),pending=createReplacementPreview(f.widget,f.rows[0].parent,f.deps);await f.gate.started;f.widget.searchTerm='new search';f.gate.release();
 await assert.rejects(pending,/changed/i);assert.equal(f.counts().disposals,1);assert.equal(f.counts().applies,0);
});
test('preview open failures are reported without hiding normal editor open failures',async()=>{
 const errors=[],widget={ynxSearchMessages:{error:message=>{errors.push(message);return new Promise(()=>{});}}},failure=Error('Preview changed.');
 assert.equal(await openSearchResult(widget,async()=>{throw failure;},[{},true,true]),undefined);assert.deepEqual(errors,['Preview changed.']);
 await assert.rejects(openSearchResult(widget,async()=>{throw failure;},[{}]),error=>error===failure);
});
test('installed Theia preview uses the current model and its normal in-memory URI',async()=>{
 await import('./python-terminal-test-fixture.mjs');require('reflect-metadata');
 const adapter=require('../../ynx-workbench/lib/search-replace-transaction'),{SearchInWorkspaceResultTreeWidget}=require('@theia/search-in-workspace/lib/browser/search-in-workspace-result-tree-widget'),Module=require('node:module'),load=Module._load;
 // Match the product's install order: the replacement adapter delegates
 // non-Monaco documents to the lifecycle adapter installed before it.
 require('../../ynx-workbench/lib/search-lifecycle').install(SearchInWorkspaceResultTreeWidget.prototype,require('@theia/core/lib/common/cancellation').CancellationTokenSource);
 try{Module._load=function(id,...args){if(id==='@theia/core/shared/inversify')return{inject:()=>()=>{}};if(id==='@theia/monaco/lib/browser/monaco-workspace')return{MonacoWorkspace:class{}};if(id==='./draft-recovery')return{DraftRecoveryContribution:class{}};if(id==='@theia/monaco-editor-core/esm/vs/editor/browser/services/bulkEditService')return{ResourceTextEdit:class{}};return load.call(this,id,...args);};adapter.install();}finally{Module._load=load;}
 const virtualDocument={findMatches:()=>[{matches:['bbb'],range:{start:{line:1,character:4},end:{line:1,character:7}}}],getLineContent:()=> 'aa bbb'};
 const virtualMatch=SearchInWorkspaceResultTreeWidget.prototype.findMatches.call({},'b+',{editor:{document:virtualDocument}},{useRegExp:true})[0];
 assert.equal(virtualMatch.length,3);assert.equal(virtualMatch.__ynxOriginalMatch,'bbb');
 const root={id:'project',folderUri:'file:///project',path:'/project',parent:{},selected:false,expanded:true,children:[]};
 const file={id:'file',fileUri:'file:///project/file.txt',path:'/project',parent:root,selected:false,expanded:true,children:[]};root.children.push(file);
 const row={id:'match',fileUri:file.fileUri,line:1,character:1,length:3,lineText:'old',parent:file,selected:false};file.children.push(row);
 const model={getVersionId:()=>1,getValueInRange:()=> 'old',validateRange:range=>range,getOffsetAt:position=>position.column-1,getValue:()=> 'old',getEOL:()=> '\n'};
 let disposed=0;const widget={resultTree:new Map([[root.folderUri,root]]),searchTerm:'old',searchOptions:{useRegExp:false},_replaceTerm:'new',findEndCharacterPosition:()=>({line:0,character:3}),ynxSearchWorkspace:{textModelService:{async createModelReference(){return{object:{textEditorModel:model},dispose(){disposed++;}};}}}};
 const result=await SearchInWorkspaceResultTreeWidget.prototype.createReplacePreview.call(widget,file);assert.equal(result.scheme,'mem-txt');assert.equal(result.query,'new');assert.equal(disposed,1);
 const file2={id:'file2',fileUri:'file:///project/other.txt',path:'/project',parent:root,selected:false,expanded:true,children:[]},row2={id:'match2',fileUri:file2.fileUri,line:1,character:1,length:3,lineText:'old',parent:file2,selected:true};file2.children.push(row2);root.children.push(file2);row.selected=true;
 let applied=0,refreshed=0,stopped=0;widget.selectionService={selection:[row,row2]};widget.confirmReplaceAll=async()=>true;widget.ynxSearchMessages={error:message=>assert.fail(message)};widget.ynxSearchWorkspace.applyBulkEdit=async edits=>{applied=edits.length;return{isApplied:true};};widget.ynxSearchWorkspace.saveAll=async()=>{};widget.ynxSearchWorkspace.textModelService.createModelReference=async()=>({object:{textEditorModel:model,dirty:false},dispose(){}});widget.search=async()=>{refreshed++;};
 await SearchInWorkspaceResultTreeWidget.prototype.doReplace.call(widget,row,{stopPropagation(){stopped++;}});assert.equal(stopped,1);assert.equal(applied,2);assert.equal(refreshed,1);
});
for(const field of ['searchTerm','_replaceTerm'])test(`multi-file replacement refuses a changed ${field} while documents open`,async()=>{
 const f=fixture(),pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.widget[field]='different';f.gate.release();await pending;
 assert.equal(f.counts().applies,0);assert.equal(f.counts().saves,0);assert.equal(f.counts().disposals,2);assert.match(f.errors[0],/changed/i);assert.equal(f.widget.ynxReplacing,false);
});
for(const [field,value] of [['line',2],['character',2],['length',2],['lineText','new'],['fileUri','different'],['__ynxOriginalMatch','new']])test(`multi-file replacement refuses a mutated result ${field} while documents open`,async()=>{
 const f=fixture(),pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.rows[0][field]=value;f.gate.release();await pending;
 assert.equal(f.counts().applies,0);assert.equal(f.counts().saves,0);assert.match(f.errors[0],/changed/i);
});
test('multi-file replacement refuses an in-place preview update while documents open',async()=>{
 const f=fixture();f.rows[0].lineText={text:'old',character:1};const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.rows[0].lineText.text='new';f.gate.release();await pending;
 assert.equal(f.counts().applies,0);assert.match(f.errors[0],/changed/i);
});
test('a result changed in place during save is retained for review',async()=>{
 const f=fixture();let entered,release;const saving=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve),removed=[];
 f.widget.removeNode=row=>removed.push(row);f.widget.ynxSearchWorkspace.saveAll=async()=>{entered();await gate;for(const document of f.documents.values())document.dirty=false;};
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await saving;f.rows[0].character=2;release();await pending;
 assert.deepEqual(removed,[f.rows[1]]);assert.deepEqual(f.errors,[]);
});
test('multi-file replacement reports errors without waiting for notification dismissal',async()=>{
 const f=fixture();f.widget.ynxSearchMessages.error=message=>{f.errors.push(message);return new Promise(()=>{});};
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.widget._replaceTerm='different';f.gate.release();
 const result=await Promise.race([pending.then(()=> 'settled'),new Promise(resolve=>setImmediate(()=>resolve('pending')))]);
 assert.equal(result,'settled');assert.equal(f.counts().applies,0);assert.equal(f.widget.ynxReplacing,false);
});
test('unchanged multi-file replacement applies and saves its original matches',async()=>{
 const f=fixture(),pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.deepEqual(f.counts(),{applies:1,saves:1,disposals:2,removed:2});assert.deepEqual(f.errors,[]);
});
test('selected results across files form one transaction and refresh their search',async()=>{
 const f=fixture(),nodes=f.rows.slice();let refresh=0;f.widget.search=async(query)=>{assert.equal(query,'old');refresh++;};
 const pending=replaceBatch(f.widget,nodes,f.deps);assert.equal(await Promise.race([f.gate.started.then(()=>true),pending.then(()=>false,()=>false)]),true);f.gate.release();await pending;
 assert.equal(f.counts().applies,1);assert.equal(f.counts().saves,1);assert.equal(refresh,1);assert.deepEqual(f.errors,[]);
});
test('overlapping selected file and result nodes replace each result only once',async()=>{
 const f=fixture(),nodes=[f.rows[0].parent,f.rows[0],f.rows[1]];let edits;f.widget.ynxSearchWorkspace.applyBulkEdit=async value=>{edits=value;for(const doc of f.documents.values())doc.dirty=true;return{isApplied:true};};f.widget.search=async()=>{};
 const pending=replaceBatch(f.widget,nodes,f.deps);assert.equal(await Promise.race([f.gate.started.then(()=>true),pending.then(()=>false,()=>false)]),true);f.gate.release();await pending;
 assert.equal(edits.length,2);assert.deepEqual(f.errors,[]);
});
test('a multi-selection with an unconfirmed save retains its results and dirty models',async()=>{
 const f=fixture(),nodes=f.rows.slice();let refresh=0;f.widget.search=async()=>refresh++;f.widget.ynxSearchWorkspace.saveAll=async()=>{};
 const pending=replaceBatch(f.widget,nodes,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.equal(f.counts().applies,1);assert.equal(refresh,0);assert.equal(f.counts().removed,0);assert.match(f.errors[0],/could not be confirmed/i);
 for(const doc of f.documents.values())doc.setDirty(false);
});
test('an unconfirmed retained model release is never dispatched twice',async()=>{
 const isolated={exports:{}};vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/search-replace-transaction.js',import.meta.url),'utf8'),{module:isolated,require});
 const f=fixture(['a']);let releases=0;const acquire=f.widget.ynxSearchWorkspace.textModelService.createModelReference;
 f.widget.ynxSearchWorkspace.textModelService.createModelReference=async uri=>{const ref=await acquire(uri);return{object:ref.object,dispose(){releases++;ref.dispose();throw Error('release acknowledgement unknown');}};};
 f.widget.ynxSearchWorkspace.saveAll=async()=>{};
 const pending=isolated.exports.replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 f.documents.get('a').setDirty(false);assert.equal(releases,1);
 assert.throws(()=>isolated.exports.assertNoPendingSearchReplacements(),/unsaved|unconfirmed/i);
 assert.throws(()=>isolated.exports.assertNoPendingSearchReplacements(),/unsaved|unconfirmed/i);assert.equal(releases,1);
});
test('a swallowed real reference-collection model disposal failure remains unconfirmed',async()=>{
 const isolated={exports:{}};vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/search-replace-transaction.js',import.meta.url),'utf8'),{module:isolated,require});
 const f=fixture(['a']),failure=Error('model disposal failed');let disposals=0;
 f.documents.get('a').dispose=()=>{disposals++;throw failure;};f.widget.ynxSearchWorkspace.textModelService._models=f.collection;
 f.widget.ynxSearchWorkspace.saveAll=async()=>{};
 const pending=isolated.exports.replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 const previous=console.error;console.error=()=>{};try{f.documents.get('a').setDirty(false);}finally{console.error=previous;}
 assert.equal(disposals,1);assert.equal(f.collection.get('a'),f.documents.get('a'));
 assert.throws(()=>isolated.exports.assertNoPendingSearchReplacements(),/unsaved|unconfirmed/i);assert.equal(disposals,1);
});
test('model release validation uses the normalized key passed to the real model service',async()=>{
 const isolated={exports:{}};vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/search-replace-transaction.js',import.meta.url),'utf8'),{module:isolated,require});
 const raw='file:///project/%61.txt',key='file:///project/a.txt',f=fixture([raw]),failure=Error('model disposal failed');
 f.documents.get(raw).dispose=()=>{throw failure;};f.collection.factory=async()=>f.documents.get(raw);
 f.deps.uri=value=>({toString:()=>value.replace('%61','a')});
 const models=f.widget.ynxSearchWorkspace.textModelService;models._models=f.collection;
 models.createModelReference=async uri=>{f.gate.entered();await f.gate.wait;return f.collection.acquire(uri.toString());};
 f.widget.ynxSearchWorkspace.saveAll=async()=>{};
 const pending=isolated.exports.replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 const previous=console.error;console.error=()=>{};try{f.documents.get(raw).setDirty(false);}finally{console.error=previous;}
 assert.equal(f.collection.get(key),f.documents.get(raw));assert.throws(()=>isolated.exports.assertNoPendingSearchReplacements(),/unsaved|unconfirmed/i);
});
for(const cleanDuringRelease of [false,true])test(`an unknown second reference release stays unconfirmed when clean=${cleanDuringRelease}`,async()=>{
 const isolated={exports:{}};vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/search-replace-transaction.js',import.meta.url),'utf8'),{module:isolated,require});
 const f=fixture(['a']),acquire=f.widget.ynxSearchWorkspace.textModelService.createModelReference;let acquired=0,first=0,second=0;
 f.widget.ynxSearchWorkspace.textModelService.createModelReference=async uri=>{const ref=await acquire(uri),index=++acquired;return{object:ref.object,dispose(){ref.dispose();if(index===1)first++;else{second++;if(cleanDuringRelease)f.documents.get('a').setDirty(false);throw Error('second release unknown');}}};};
 f.widget.ynxSearchWorkspace.saveAll=async()=>{};
 const initial=isolated.exports.replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await initial;
 await isolated.exports.replaceBatch(f.widget,undefined,f.deps);assert.equal(second,1);f.documents.get('a').setDirty(false);assert.equal(first,1);
 assert.throws(()=>isolated.exports.assertNoPendingSearchReplacements(),/unsaved|unconfirmed/i);assert.equal(second,1);
});
test('releasing a retained search reference permits another real editor reference to remain',async()=>{
 const isolated={exports:{}};vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/search-replace-transaction.js',import.meta.url),'utf8'),{module:isolated,require});
 const f=fixture(['a']);f.widget.ynxSearchWorkspace.textModelService._models=f.collection;const other=await f.collection.acquire('a');
 f.widget.ynxSearchWorkspace.saveAll=async()=>{};
 try {const pending=isolated.exports.replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
  f.documents.get('a').setDirty(false);assert.doesNotThrow(()=>isolated.exports.assertNoPendingSearchReplacements());assert.equal(f.collection.get('a'),other.object);
 } finally {other.dispose();}
});
test('replace all with one matching file confirms and uses the verified save path',async()=>{
 const f=fixture(['a']);let confirms=0;f.widget.confirmReplaceAll=async()=>{confirms++;return true;};
 const pending=replaceBatch(f.widget,undefined,f.deps);assert.equal(await Promise.race([f.gate.started.then(()=>true),pending.then(()=>false,()=>false)]),true);f.gate.release();await pending;
 assert.equal(confirms,1);assert.deepEqual(f.counts(),{applies:1,saves:1,disposals:1,removed:1});assert.deepEqual(f.errors,[]);
});
test('replace all with one matching file keeps its result when persistence is unconfirmed',async()=>{
 const f=fixture(['a']);f.widget.ynxSearchWorkspace.saveAll=async()=>{};
 const pending=replaceBatch(f.widget,undefined,f.deps);assert.equal(await Promise.race([f.gate.started.then(()=>true),pending.then(()=>false,()=>false)]),true);f.gate.release();await pending;
 assert.equal(f.counts().applies,1);assert.equal(f.counts().removed,0);assert.match(f.errors[0],/could not be confirmed/i);
 for(const document of f.documents.values())document.setDirty(false);
});
test('explicit result replacement opens the editor, verifies its save and refreshes the file results',async()=>{
 const f=fixture(['a']),node=f.rows[0],editor={editor:{document:f.documents.get('a')}};let opened,refresh;f.widget.doOpen=async row=>{opened=row;return editor;};f.widget.searchActiveEditor=(...args)=>{refresh=args;};f.widget.confirmReplaceAll=()=>assert.fail('individual replacement must not confirm');
 const pending=replaceBatch(f.widget,node,f.deps);assert.equal(await Promise.race([f.gate.started.then(()=>true),pending.then(()=>false,()=>false)]),true);f.gate.release();await pending;
 assert.equal(opened,node);assert.deepEqual(refresh,[editor,'old',null]);assert.equal(f.counts().applies,1);assert.equal(f.counts().saves,1);assert.equal(f.counts().removed,0);assert.deepEqual(f.errors,[]);
});
test('explicit result replacement preserves results when the save is not confirmed',async()=>{
 const f=fixture(['a']),node=f.rows[0];let refresh=0;f.widget.doOpen=async()=>({editor:{document:f.documents.get('a')}});f.widget.searchActiveEditor=()=>refresh++;f.widget.ynxSearchWorkspace.saveAll=async()=>{};
 const pending=replaceBatch(f.widget,node,f.deps);assert.equal(await Promise.race([f.gate.started.then(()=>true),pending.then(()=>false,()=>false)]),true);f.gate.release();await pending;
 assert.equal(refresh,0);assert.equal(f.counts().removed,0);assert.match(f.errors[0],/could not be confirmed/i);f.documents.get('a').setDirty(false);
});
test('explicit result replacement does not refresh an obsolete search after saving',async()=>{
 const f=fixture(['a']),node=f.rows[0];let entered,release,refresh=0;const saving=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 f.widget.doOpen=async()=>({editor:{document:f.documents.get('a')}});f.widget.searchActiveEditor=()=>refresh++;f.widget.ynxSearchWorkspace.saveAll=async()=>{entered();await gate;f.documents.get('a').dirty=false;};
 const pending=replaceBatch(f.widget,node,f.deps);await f.gate.started;f.gate.release();await saving;f.widget.searchTerm='new search';release();await pending;
 assert.equal(refresh,0);assert.equal(f.counts().removed,0);assert.deepEqual(f.errors,[]);
});
test('a refresh failure reports that the replacement was already saved',async()=>{
 const f=fixture(['a']),node=f.rows[0];f.widget.doOpen=async()=>({editor:{document:f.documents.get('a')}});f.widget.searchActiveEditor=()=>{throw Error('refresh failed');};
 const pending=replaceBatch(f.widget,node,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.equal(f.counts().applies,1);assert.equal(f.counts().saves,1);assert.match(f.errors[0],/was saved.*search results could not be refreshed/i);assert.equal(f.counts().removed,0);
});
test('explicit file replacement opens the original editor and verifies saving without a confirmation',async()=>{
 const f=fixture(['a']),node=f.rows[0].parent;let opened,confirmations=0;f.widget.doOpen=async row=>{opened=row;return{editor:{document:f.documents.get('a')}};};f.widget.confirmReplaceAll=async()=>{confirmations++;return true;};
 const pending=replaceBatch(f.widget,node,f.deps);assert.equal(await Promise.race([f.gate.started.then(()=>true),pending.then(()=>false,()=>false)]),true);f.gate.release();await pending;
 assert.equal(opened,f.rows[0]);assert.equal(confirmations,0);assert.deepEqual(f.counts(),{applies:1,saves:1,disposals:1,removed:1});assert.deepEqual(f.errors,[]);
});
test('explicit file replacement refuses a changed or mismatched editor before applying',async()=>{
 for(const change of ['editor','search']){
  const f=fixture(['a']),node=f.rows[0].parent;f.widget.doOpen=async()=>{if(change==='search')f.widget.searchTerm='changed';return{editor:{document:change==='editor'?{}:f.documents.get('a')}};};
  const pending=replaceBatch(f.widget,node,f.deps);const entered=await Promise.race([f.gate.started.then(()=>true),pending.then(()=>false,()=>false)]);if(entered)f.gate.release();await pending;
  assert.equal(f.counts().applies,0);assert.match(f.errors[0],/changed|original/i);
 }
});
test('explicit file replacement retains the original editor and results after an unconfirmed save',async()=>{
 const f=fixture(['a']),node=f.rows[0].parent;f.widget.doOpen=async()=>({editor:{document:f.documents.get('a')}});f.widget.ynxSearchWorkspace.saveAll=async()=>{};
 const pending=replaceBatch(f.widget,node,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.equal(f.counts().applies,1);assert.equal(f.counts().removed,0);assert.equal(f.collection.get('a'),f.documents.get('a'));assert.match(f.errors[0],/could not be confirmed/i);
 f.documents.get('a').setDirty(false);
});
test('a newer search result tree survives the older replacement save',async()=>{
 const f=fixture();let entered,release;const saving=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 f.widget.ynxSearchWorkspace.saveAll=async()=>{entered();await gate;for(const document of f.documents.values())document.dirty=false;};
 f.widget.removeNode=row=>{const file=row.parent,root=file.parent;file.children.splice(file.children.indexOf(row),1);if(!file.children.length)root.children.splice(root.children.indexOf(file),1);if(!root.children.length)f.widget.resultTree.delete(root.folderUri);};
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await saving;
 const newer={folderUri:'project',children:[{id:'new-result'}]};f.widget.resultTree.set('project',newer);release();await pending;
 assert.equal(f.widget.resultTree.get('project'),newer);assert.deepEqual(newer.children,[{id:'new-result'}]);
});
test('the retained Theia tree removal cannot delete a newer same-root search',async()=>{
 await import('./python-terminal-test-fixture.mjs');require('reflect-metadata');
 const {SearchInWorkspaceResultTreeWidget}=require('@theia/search-in-workspace/lib/browser/search-in-workspace-result-tree-widget'),f=fixture();
 const tree=Object.create(SearchInWorkspaceResultTreeWidget.prototype);tree.resultTree=f.widget.resultTree;tree.refreshModelChildren=()=>{};
 const root=tree.resultTree.get('project');Object.assign(root,{id:'project',path:'/project',parent:{},selected:false,expanded:true});
 for(const [index,file] of root.children.entries()){Object.assign(file,{id:`project::${file.fileUri}`,path:'/project',selected:false,expanded:true});Object.assign(f.rows[index],{id:`match-${index}`,line:1,selected:false});}
 f.widget.removeNode=row=>tree.removeNode(row);let entered,release;const saving=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 f.widget.ynxSearchWorkspace.saveAll=async()=>{entered();await gate;for(const document of f.documents.values())document.dirty=false;};
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await saving;
 const newer={id:'project',folderUri:'project',path:'/project',parent:{},selected:false,expanded:true,children:[]};tree.resultTree.set('project',newer);release();await pending;
 assert.equal(tree.resultTree.get('project'),newer);
 // Confirm the retained upstream removal itself would delete the newer root
 // if given these detached nodes; the guard above must prevent those calls.
 tree.removeNode(f.rows[0]);tree.removeNode(f.rows[1]);assert.equal(tree.resultTree.has('project'),false);
});
test('a replacement file node in the same root survives an older save',async()=>{
 const f=fixture();let entered,release;const saving=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 f.widget.ynxSearchWorkspace.saveAll=async()=>{entered();await gate;for(const document of f.documents.values())document.dirty=false;};
 let touchedOld=false;f.widget.removeNode=row=>{if(row===f.rows[0])touchedOld=true;};
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await saving;
 const root=f.widget.resultTree.get('project'),newer={kind:'file',fileUri:'a',parent:root,children:[{kind:'line',fileUri:'a'}]};root.children[0]=newer;release();await pending;
 assert.equal(touchedOld,false);assert.equal(root.children[0],newer);
});
test('literal trailing spaces remain replaceable when disk-search previews trim them',async()=>{
 const f=fixture();f.widget.searchTerm='   ';f.widget.searchOptions={useRegExp:false};
 for(const row of f.rows){row.lineText='abc';row.character=4;row.length=3;f.models.get(row.fileUri).getValueInRange=()=> '   ';}
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.equal(f.counts().applies,1);assert.equal(f.counts().saves,1);assert.deepEqual(f.errors,[]);
});
for(const scenario of ['different text','regular expression','whole word'])test(`trimmed search previews do not authorize ${scenario}`,async()=>{
 const f=fixture();f.widget.searchTerm='   ';f.widget.searchOptions={useRegExp:scenario==='regular expression',matchWholeWord:scenario==='whole word'};
 for(const row of f.rows){row.lineText='abc';row.character=4;row.length=3;f.models.get(row.fileUri).getValueInRange=()=>scenario==='different text'?'  x':'   ';}
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.equal(f.counts().applies,0);assert.match(f.errors[0],/match changed/i);
});
test('changed search options invalidate confirmation while documents open',async()=>{
 const f=fixture();f.widget.searchOptions={useRegExp:false,matchCase:false};
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.widget.searchOptions.matchCase=true;f.gate.release();await pending;
 assert.equal(f.counts().applies,0);assert.equal(f.counts().saves,0);assert.match(f.errors[0],/changed/i);
});
for(const scenario of ['new tree','removed match','replaced file','added match'])test(`an old replacement cannot apply after ${scenario} while models open`,async()=>{
 const f=fixture(),pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;
 const root=f.widget.resultTree.get('project');
 if(scenario==='new tree')f.widget.resultTree.set('project',{folderUri:'project',children:[]});
 else if(scenario==='removed match')f.rows[0].parent.children.splice(0,1);
 else if(scenario==='replaced file')root.children[0]={kind:'file',fileUri:'a',parent:root,children:[]};
 else {const file=root.children[0],row={kind:'line',fileUri:'a',parent:file,lineText:'old',character:5,length:3};file.children.push(row);}
 f.gate.release();await pending;
 assert.equal(f.counts().applies,0);assert.equal(f.counts().saves,0);assert.match(f.errors[0],/search.*changed/i);assert.equal(f.counts().disposals,2);
});
test('removing a result through the real Theia tree invalidates a pending replacement',async()=>{
 await import('./python-terminal-test-fixture.mjs');require('reflect-metadata');
 const {SearchInWorkspaceResultTreeWidget}=require('@theia/search-in-workspace/lib/browser/search-in-workspace-result-tree-widget'),f=fixture(),tree=Object.create(SearchInWorkspaceResultTreeWidget.prototype);
 tree.resultTree=f.widget.resultTree;tree.refreshModelChildren=()=>{};const root=tree.resultTree.get('project');Object.assign(root,{id:'project',path:'/project',parent:{},selected:false,expanded:true});
 for(const [index,file] of root.children.entries()){Object.assign(file,{id:`project::${file.fileUri}`,path:'/project',selected:false,expanded:true});Object.assign(f.rows[index],{id:`match-${index}`,line:1,selected:false});}
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;tree.removeNode(f.rows[0]);f.gate.release();await pending;
 assert.equal(f.counts().applies,0);assert.equal(f.counts().saves,0);assert.match(f.errors[0],/search.*changed/i);
});
for(const scenario of ['lookbehind','zero-width'])test(`a stale ${scenario} match cannot authorize a replacement`,async()=>{
 const f=fixture();f.widget.searchTerm=scenario==='lookbehind'?'(?<=a)b':'(?=old)';f.widget.searchOptions={useRegExp:true};
 for(const row of f.rows){row.lineText=scenario==='lookbehind'?'b':'';row.character=1;row.length=scenario==='lookbehind'?1:0;f.models.get(row.fileUri).getValueInRange=()=>row.lineText;}
 f.deps.findCurrentMatch=()=>false;
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.equal(f.counts().applies,0);assert.match(f.errors[0],/match changed/i);
});
test('real backend match evidence allows unchanged whitespace and refuses a later edit',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-search-replace-evidence-'));try{
  await writeFile(join(root,'sample.txt'),'old \n');require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri'),{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  const logger={debug(){},error(){}},server=new RipgrepSearchInWorkspaceServer(logger,({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});return{outputStream:child.stdout,onError:fn=>child.on('error',fn),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const proto=Object.create(RipgrepSearchInWorkspaceServer.prototype);require('../../ynx-workbench/lib/search-match-evidence').installOn(proto,FileUri);Object.setPrototypeOf(server,proto);let result,finish;const done=new Promise(resolve=>finish=resolve);
  server.setClient({onResult(_id,value){result=value;},onDone(_id,error){assert.equal(error,undefined);finish();}});await server.search('old\\s',[URI.fromFilePath(root).toString()],{useRegExp:true});await done;
  const captured=result.matches[0];assert.equal(captured.__ynxOriginalMatch,'old ');assert.equal(captured.lineText,'old');
  for(const current of ['old ','old\t']){const f=fixture(['a']);Object.assign(f.rows[0],captured);f.rows[0].fileUri='a';f.widget.searchTerm='old\\s';f.widget.searchOptions={useRegExp:true};f.models.get('a').getValueInRange=()=>current;f.deps.findCurrentMatch=()=>/old\s/.test(current);
   const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;assert.equal(f.counts().applies,current==='old '?1:0);if(current!=='old ')assert.match(f.errors[0],/match changed/i);}
 }finally{await rm(root,{recursive:true,force:true});}
});
test('a stale regex match cannot replace different trimmed trailing whitespace',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-search-exact-'));try{
  const file=join(root,'sample.txt');await writeFile(file,'old \n');
  const search=spawnSync(require('@vscode/ripgrep').rgPath,['--json','--regexp','old\\s',file],{encoding:'utf8'});assert.equal(search.status,0,search.stderr);
  const event=search.stdout.trim().split('\n').map(line=>JSON.parse(line)).find(value=>value.type==='match');assert.equal(event.data.submatches[0].match.text,'old ');
  const f=fixture(['a']),row=f.rows[0];row.line=event.data.line_number;row.lineText=event.data.lines.text.trimEnd();row.character=1;row.length=event.data.submatches[0].match.text.length;
  f.widget.searchTerm='old\\s';f.widget.searchOptions={useRegExp:true};f.models.get('a').getValueInRange=()=> 'old\t';f.deps.findCurrentMatch=()=>/old\s/.test('old\t');
  const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
  assert.equal(f.counts().applies,0);assert.match(f.errors[0],/match changed/i);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('a revalidated regular-expression match can use a captured original behind a trimmed preview',async()=>{
 const f=fixture();f.widget.searchTerm='\\s+';f.widget.searchOptions={useRegExp:true,matchCase:false};
 for(const row of f.rows){row.lineText='abc';row.character=4;row.length=3;row.__ynxOriginalMatch='   ';f.models.get(row.fileUri).getValueInRange=()=> '   ';}
 let checked=0;f.deps.findCurrentMatch=()=>{checked++;return true;};
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.equal(checked,2);assert.equal(f.counts().applies,1);assert.equal(f.counts().saves,1);assert.deepEqual(f.errors,[]);
});
test('native close guard rejects while a replacement is still opening models',async()=>{
 const {assertNoPendingSearchReplacements}=require('../../ynx-workbench/lib/search-replace-transaction'),f=fixture();
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;
 assert.throws(()=>assertNoPendingSearchReplacements(),/unsaved|unconfirmed/i);f.gate.release();await pending;assert.doesNotThrow(()=>assertNoPendingSearchReplacements());
});
test('native close keeps an unsaved search replacement open until its model is resolved',async()=>{
 const search=require('../../ynx-workbench/lib/search-replace-transaction'),f=fixture(),module={exports:{}};
 vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/native-window-close.js',import.meta.url),'utf8'),{module,require,setTimeout,clearTimeout});
 const {NativeWindowClose}=module.exports,bridge={postMessage(){}},target={webkit:{messageHandlers:{ynxLocalWorkbench:bridge}}};
 const close=new NativeWindowClose({isSafeToShutDown:async()=>true},target,undefined,undefined,undefined,undefined,5000,undefined,()=>search.assertNoPendingSearchReplacements(),1000,1000,1000,search.assertNoPendingSearchReplacements);
 try{
  f.widget.ynxSearchWorkspace.saveAll=async()=>{f.documents.get('a').dirty=false;};
  const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
  close.onStart({});const id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';assert.equal(await target.__ynxLocalWorkbenchClose(id),false);
  f.documents.get('b').setDirty(false);assert.equal(await target.__ynxLocalWorkbenchClose(id),true);
 }finally{f.documents.get('b').setDirty(false);close.onStop();}
});
test('a replacement starting during debug shutdown prevents the final native close',async()=>{
 const search=require('../../ynx-workbench/lib/search-replace-transaction'),f=fixture(),module={exports:{}};
 vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/native-window-close.js',import.meta.url),'utf8'),{module,require,setTimeout,clearTimeout});
 const target={webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage(){}}}}},close=new module.exports.NativeWindowClose({isSafeToShutDown:async()=>true},target,undefined,undefined,undefined,undefined,5000,undefined,()=>search.assertNoPendingSearchReplacements(),1000,1000,1000,search.assertNoPendingSearchReplacements);
 let release,entered;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);close.stopDebugSessions=async()=>{entered();await gate;};
 try{
  close.onStart({});const closing=target.__ynxLocalWorkbenchClose('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');await started;
  const replacing=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;release();assert.equal(await closing,false);
  f.gate.release();await replacing;assert.doesNotThrow(()=>search.assertNoPendingSearchReplacements());
 }finally{release();f.gate.release();close.onStop();}
});
test('malformed search results release the replacement and close guards',async()=>{
 const {assertNoPendingSearchReplacements}=require('../../ynx-workbench/lib/search-replace-transaction'),f=fixture();
 f.deps.range=()=>{throw Error('invalid range');};await replaceBatch(f.widget,undefined,f.deps);
 assert.equal(f.widget.ynxReplacing,false);assert.match(f.errors[0],/invalid range/);assert.doesNotThrow(()=>assertNoPendingSearchReplacements());
});
test('a silently unsuccessful model save keeps search results and unsaved replacements',async()=>{
 const f=fixture();f.widget.ynxSearchWorkspace.saveAll=async()=>{f.documents.get('a').dirty=false;};
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.equal(f.counts().applies,1);assert.equal(f.documents.get('b').dirty,true);assert.equal(f.counts().removed,0);assert.match(f.errors[0],/sav/i);
 assert.equal(f.collection.get('b'),f.documents.get('b'),'the unsaved model must not be disposed');
 const {assertNoPendingSearchReplacements}=require('../../ynx-workbench/lib/search-replace-transaction');assert.throws(()=>assertNoPendingSearchReplacements(),/unsaved/i);
 f.documents.get('b').setDirty(false);assert.equal(f.collection.get('b'),undefined);assert.doesNotThrow(()=>assertNoPendingSearchReplacements());
});
test('review action opens the retained original model and requests its draft backup',async()=>{
 const f=fixture(),opened=[];let backups=0,done;const completed=new Promise(resolve=>done=resolve);
 f.widget.ynxSearchWorkspace.saveAll=async()=>{f.documents.get('a').dirty=false;};
 f.widget.ynxSearchMessages.error=(message,action)=>{f.errors.push(message);return Promise.resolve(action);};
 f.deps.open=async resource=>{opened.push(resource);return {editor:{document:f.documents.get(resource)}};};
 f.deps.backup=async()=>{backups++;done();};
 try{const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;await completed;
  assert.deepEqual(opened,['b']);assert.equal(backups,1);assert.equal(f.collection.get('b'),f.documents.get('b'));assert.equal(f.counts().removed,0);
 }finally{f.documents.get('b').setDirty(false);}
});
test('reviewed unsaved replacement reaches the original draft store and survives store reopen',async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-search-draft-'))),workspace=join(root,'workspace'),profile=join(root,'profile');
 await mkdir(workspace);await mkdir(profile);const a=join(workspace,'a.txt'),b=join(workspace,'b.txt');await writeFile(a,'old');await writeFile(b,'old');
 const uris=[pathToFileURL(a).href,pathToFileURL(b).href],f=fixture(uris),rpcModule={exports:{}},recoveryModule={exports:{}};
 vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/draft-recovery-rpc.js',import.meta.url),'utf8'),{module:rpcModule,require});
 vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/draft-recovery.js',import.meta.url),'utf8'),{module:recoveryModule,require:name=>name==='./draft-recovery-rpc'?rpcModule.exports:require(name),setTimeout,clearTimeout,Date});
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),options={workspace,profile,processLease:async(_directory,task)=>task()},store=new DraftRecoveryStore(options),created=new Emitter(),editors={all:[],onCreated:created.event};
 const recovery=new recoveryModule.exports.DraftRecoveryContribution(editors,rpcModule.exports.createDraftApi(store),{warn(){}},{reachedState:async()=>{}});recovery.onStart();await recovery.whenRestored();
 let finish,fail;const backedUp=new Promise((resolve,reject)=>{finish=resolve;fail=reject;});
 f.widget.ynxSearchWorkspace.saveAll=async()=>{f.documents.get(uris[0]).dirty=false;};f.widget.ynxSearchMessages.error=(_message,action)=>Promise.resolve(action);
 f.deps.open=async resource=>{const widget={editor:{document:f.documents.get(resource)},getResourceUri:()=>({toString:()=>resource}),onDispose:()=>({dispose(){}})};editors.all.push(widget);created.fire(widget);return widget;};
 f.deps.backup=async()=>{try{await recovery.flush();finish();}catch(error){fail(error);throw error;}};
 try{const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;await backedUp;
  const reopened=await new DraftRecoveryStore(options).list();assert.equal(reopened.status,'ready');assert.ok(reopened.entries.some(entry=>entry.uri===uris[1] && entry.text==='new'));assert.equal(f.documents.get(uris[1]).dirty,true);
 }finally{for(const record of recovery.tracked.values()){clearTimeout(record.timer);record.content?.dispose();record.dirty?.dispose();}f.documents.get(uris[1]).setDirty(false);await recovery.serial;created.dispose();await rm(root,{recursive:true,force:true});}
});
test('dismissing the recovery action never opens or writes another file',async()=>{
 const f=fixture();let opened=0,backups=0;
 f.widget.ynxSearchWorkspace.saveAll=async()=>{f.documents.get('a').dirty=false;};f.widget.ynxSearchMessages.error=()=>Promise.resolve(undefined);
 f.deps.open=async()=>{opened++;};f.deps.backup=async()=>{backups++;};
 try{const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;await new Promise(resolve=>setImmediate(resolve));assert.equal(opened,0);assert.equal(backups,0);assert.equal(f.collection.get('b'),f.documents.get('b'));}
 finally{f.documents.get('b').setDirty(false);}
});
test('review still backs up opened models when another original cannot be opened',async()=>{
 const f=fixture(),opened=[];let backups=0,done,notifications=0;const completed=new Promise(resolve=>done=resolve);
 f.widget.ynxSearchWorkspace.saveAll=async()=>{};f.widget.ynxSearchMessages.error=(message,action)=>{f.errors.push(message);return Promise.resolve(++notifications===1?action:undefined);};
 f.deps.open=async resource=>{opened.push(resource);if(resource==='b')throw Error('editor unavailable');return {editor:{document:f.documents.get(resource)}};};
 f.deps.backup=async()=>{backups++;done();};
 try{const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;await completed;await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(opened,['b','a']);assert.equal(backups,1);assert.ok(f.errors.some(message=>/could not be confirmed/i.test(message)));assert.equal(f.collection.get('b'),f.documents.get('b'));
 }finally{f.documents.get('a').setDirty(false);f.documents.get('b').setDirty(false);}
});
test('a failed review can be retried without repeating the original replacement',async()=>{
 const f=fixture(['a']);let opens=0,backups=0,done;const completed=new Promise(resolve=>done=resolve);
 f.widget.ynxSearchWorkspace.saveAll=async()=>{};
 f.widget.ynxSearchMessages.error=(message,action)=>{f.errors.push(message);return Promise.resolve(action);};
 f.deps.open=async resource=>{if(++opens===1)throw Error('temporary editor failure');return {editor:{document:f.documents.get(resource)}};};
 f.deps.backup=async()=>{backups++;done();};
 try {const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
  const outcome=await Promise.race([completed.then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),100))]);
  assert.equal(outcome,true);assert.equal(opens,2);assert.equal(backups,1);assert.equal(f.counts().applies,1);assert.equal(f.collection.get('a'),f.documents.get('a'));
 } finally {f.documents.get('a').setDirty(false);}
});
test('retrying review never replays an unknown original draft write',async()=>{
 const uri='file:///project/unknown.cpp',f=fixture([uri]),rpcModule={exports:{}},recoveryModule={exports:{}},unknown=Error('original draft write outcome unknown');
 vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/draft-recovery-rpc.js',import.meta.url),'utf8'),{module:rpcModule,require});
 vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/draft-recovery.js',import.meta.url),'utf8'),{module:recoveryModule,require:name=>name==='./draft-recovery-rpc'?rpcModule.exports:require(name),setTimeout,clearTimeout,Date});
 const created=new Emitter(),editors={all:[],onCreated:created.event};let writes=0,notifications=0,finish;
 const complete=new Promise(resolve=>finish=resolve),service={list:async()=>({status:'ready',entries:[]}),getBaseline:async()=>({hash:null}),upsertSnapshot:async()=>{writes++;throw unknown;}};
 const recovery=new recoveryModule.exports.DraftRecoveryContribution(editors,service,{warn(){}},{reachedState:async()=>{}});recovery.onStart();await recovery.whenRestored();
 f.widget.ynxSearchWorkspace.saveAll=async()=>{};
 f.widget.ynxSearchMessages.error=(_message,action)=>{notifications++;if(notifications===3)finish();return Promise.resolve(notifications<3?action:undefined);};
 f.deps.open=async resource=>{const widget={editor:{document:f.documents.get(resource)},getResourceUri:()=>({toString:()=>resource}),onDispose:()=>({dispose(){}})};editors.all.push(widget);created.fire(widget);return widget;};
 f.deps.backup=()=>recovery.flush();
 try {const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
  const result=await Promise.race([complete.then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),300))]);
  assert.equal(result,true);assert.equal(writes,1);assert.equal(f.counts().applies,1);assert.equal(f.collection.get(uri),f.documents.get(uri));
 } finally {f.documents.get(uri).setDirty(false);created.dispose();}
});
test('a failed bulk edit that leaves a dirty model retains it for user recovery',async()=>{
 const f=fixture(),{assertNoPendingSearchReplacements}=require('../../ynx-workbench/lib/search-replace-transaction');
 f.widget.ynxSearchWorkspace.applyBulkEdit=async()=>{f.documents.get('b').dirty=true;return {isApplied:false,ariaSummary:'rollback was not confirmed'};};
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.equal(f.collection.get('b'),f.documents.get('b'));assert.equal(f.counts().removed,0);assert.match(f.errors[0],/not confirmed/);assert.throws(()=>assertNoPendingSearchReplacements(),/unsaved/i);
 f.documents.get('b').setDirty(false);assert.equal(f.collection.get('b'),undefined);assert.doesNotThrow(()=>assertNoPendingSearchReplacements());
});
test('a document changed during save keeps search results even if the dirty flag is cleared',async()=>{
 const f=fixture();f.widget.ynxSearchWorkspace.saveAll=async()=>{for(const document of f.documents.values())document.dirty=false;f.models.get('b').getVersionId=()=>2;};
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.equal(f.counts().applies,1);assert.equal(f.counts().removed,0);assert.match(f.errors[0],/changed during saving/i);
});

test('a clean search model with an unconfirmed release blocks close without repeating release', async () => {
 const isolated={exports:{}};vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/search-replace-transaction.js',import.meta.url),'utf8'),{module:isolated,require,AggregateError});
 const f=fixture(['a']);let releases=0;const acquire=f.widget.ynxSearchWorkspace.textModelService.createModelReference;
 f.widget.ynxSearchWorkspace.textModelService.createModelReference=async uri=>{const ref=await acquire(uri);return{object:ref.object,dispose(){releases++;ref.dispose();throw Error('release acknowledgement unknown');}};};
 const pending=isolated.exports.replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.equal(f.documents.get('a').dirty,false);assert.equal(releases,1);assert.match(f.errors[0],/release.*unconfirmed/i);
 assert.throws(()=>isolated.exports.assertNoPendingSearchReplacements(),/unsaved|unconfirmed/i);
 assert.throws(()=>isolated.exports.assertNoPendingSearchReplacements(),/unsaved|unconfirmed/i);assert.equal(releases,1);
});

test('a swallowed clean model disposal failure stays unconfirmed after a saved replacement', async () => {
 const isolated={exports:{}};vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/search-replace-transaction.js',import.meta.url),'utf8'),{module:isolated,require,AggregateError});
 const f=fixture(['a']);let disposals=0;f.documents.get('a').dispose=()=>{disposals++;throw Error('model disposal failed');};
 f.widget.ynxSearchWorkspace.textModelService._models=f.collection;
 const previous=console.error;console.error=()=>{};
 try {const pending=isolated.exports.replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;} finally {console.error=previous;}
 assert.equal(f.documents.get('a').dirty,false);assert.equal(disposals,1);assert.match(f.errors[0],/release.*unconfirmed/i);
 assert.throws(()=>isolated.exports.assertNoPendingSearchReplacements(),/unsaved|unconfirmed/i);assert.equal(disposals,1);
});

test('user can confirm an original clean reference was released without dispatching it again', async () => {
 const isolated={exports:{}};vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/search-replace-transaction.js',import.meta.url),'utf8'),{module:isolated,require,AggregateError});
 const f=fixture(['a']);let releases=0;const notices=[],acquire=f.widget.ynxSearchWorkspace.textModelService.createModelReference;
 f.widget.ynxSearchWorkspace.textModelService._models=f.collection;
 f.widget.ynxSearchWorkspace.textModelService.createModelReference=async uri=>{const ref=await acquire(uri),original=ref.dispose;ref.dispose=()=>{releases++;original();throw Error('reply lost');};return ref;};
 f.widget.ynxSearchMessages.error=(message,...actions)=>{notices.push([message,...actions]);return 'Check release status';};
 f.widget.ynxSearchMessages.info=message=>notices.push([message]);
 const pending=isolated.exports.replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;await new Promise(resolve=>setImmediate(resolve));
 assert.equal(releases,1);assert.ok(notices[0].includes('Check release status'));assert.match(notices.at(-1)[0],/release.*confirmed/i);
 assert.doesNotThrow(()=>isolated.exports.assertNoPendingSearchReplacements());assert.equal(releases,1);
});

test('status inspection retains an original model whose disposal failed', async () => {
 const isolated={exports:{}};vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/search-replace-transaction.js',import.meta.url),'utf8'),{module:isolated,require,AggregateError});
 const f=fixture(['a']);let disposals=0;const notices=[];f.documents.get('a').dispose=()=>{disposals++;throw Error('original disposal failed');};
 f.widget.ynxSearchWorkspace.textModelService._models=f.collection;
 f.widget.ynxSearchMessages.error=()=> 'Check release status';f.widget.ynxSearchMessages.warn=message=>notices.push(message);
 const previous=console.error;console.error=()=>{};
 try {const pending=isolated.exports.replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;await new Promise(resolve=>setImmediate(resolve));} finally {console.error=previous;}
 assert.equal(disposals,1);assert.match(notices[0],/remain unconfirmed/i);assert.throws(()=>isolated.exports.assertNoPendingSearchReplacements(),/unsaved|unconfirmed/i);
 assert.equal(disposals,1);
});

test('status inspection respects other live references and refuses newly dirty content', async () => {
 const isolated={exports:{}};vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/search-replace-transaction.js',import.meta.url),'utf8'),{module:isolated,require,AggregateError});
 const f=fixture(['a']),other=await f.collection.acquire('a');let releases=0,choose;const notices=[];
 const acquire=f.widget.ynxSearchWorkspace.textModelService.createModelReference;f.widget.ynxSearchWorkspace.textModelService._models=f.collection;
 f.widget.ynxSearchWorkspace.textModelService.createModelReference=async uri=>{const ref=await acquire(uri),original=ref.dispose;ref.dispose=()=>{releases++;original();throw Error('reply lost');};return ref;};
 f.widget.ynxSearchMessages.error=()=>new Promise(resolve=>{choose=resolve;});f.widget.ynxSearchMessages.warn=message=>notices.push(message);f.widget.ynxSearchMessages.info=message=>notices.push(message);
 try {
  const pending=isolated.exports.replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
  f.documents.get('a').dirty=true;choose('Check release status');await new Promise(resolve=>setImmediate(resolve));
  assert.match(notices.at(-1),/unconfirmed|unsaved/i);assert.throws(()=>isolated.exports.assertNoPendingSearchReplacements(),/unsaved|unconfirmed/i);
  f.documents.get('a').dirty=false;await isolated.exports.reportSearchModelReleases(f.widget.ynxSearchMessages);
  assert.match(notices.at(-1),/release.*confirmed/i);assert.doesNotThrow(()=>isolated.exports.assertNoPendingSearchReplacements());assert.equal(releases,1);
  assert.equal(f.collection.get('a'),other.object);
 } finally {other.dispose();}
});

test('status inspection never infers release when the original reference remains', async () => {
 const isolated={exports:{}};vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/search-replace-transaction.js',import.meta.url),'utf8'),{module:isolated,require,AggregateError});
 const f=fixture(['a']);let releases=0;const notices=[],acquire=f.widget.ynxSearchWorkspace.textModelService.createModelReference;
 f.widget.ynxSearchWorkspace.textModelService._models=f.collection;
 f.widget.ynxSearchWorkspace.textModelService.createModelReference=async uri=>{const ref=await acquire(uri);ref.dispose=()=>{releases++;throw Error('release did not acknowledge');};return ref;};
 f.widget.ynxSearchMessages.error=()=> 'Check release status';f.widget.ynxSearchMessages.warn=message=>notices.push(message);
 const pending=isolated.exports.replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;await new Promise(resolve=>setImmediate(resolve));
 assert.equal(releases,1);assert.match(notices[0],/unconfirmed/i);assert.throws(()=>isolated.exports.assertNoPendingSearchReplacements(),/unconfirmed/i);assert.equal(releases,1);
});

test('status inspection preserves unknown when the original reference identity was not captured', async () => {
 const isolated={exports:{}};vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/search-replace-transaction.js',import.meta.url),'utf8'),{module:isolated,require,AggregateError});
 const f=fixture(['a']);let releases=0;const notices=[],acquire=f.widget.ynxSearchWorkspace.textModelService.createModelReference;
 f.widget.ynxSearchWorkspace.textModelService._models=f.collection;
 f.widget.ynxSearchWorkspace.textModelService.createModelReference=async uri=>{const original=await acquire(uri);return{object:original.object,dispose(){releases++;original.dispose();throw Error('wrapper reply lost');}};};
 f.widget.ynxSearchMessages.error=()=> 'Check release status';f.widget.ynxSearchMessages.warn=message=>notices.push(message);
 const pending=isolated.exports.replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;await new Promise(resolve=>setImmediate(resolve));
 assert.equal(releases,1);assert.match(notices[0],/unconfirmed/i);assert.throws(()=>isolated.exports.assertNoPendingSearchReplacements(),/unconfirmed/i);assert.equal(releases,1);
});

test('a later clean transition can be inspected after its original release reply is lost', async () => {
 const isolated={exports:{}};vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/search-replace-transaction.js',import.meta.url),'utf8'),{module:isolated,require,AggregateError});
 const f=fixture(['a']);let releases=0;const acquire=f.widget.ynxSearchWorkspace.textModelService.createModelReference;
 f.widget.ynxSearchWorkspace.textModelService._models=f.collection;f.widget.ynxSearchWorkspace.saveAll=async()=>{};
 f.widget.ynxSearchWorkspace.textModelService.createModelReference=async uri=>{const ref=await acquire(uri),original=ref.dispose;ref.dispose=()=>{releases++;original();throw Error('reply lost');};return ref;};
 const pending=isolated.exports.replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.throws(()=>isolated.exports.assertNoPendingSearchReplacements(),/unsaved|unconfirmed/i);
 f.documents.get('a').setDirty(false);assert.equal(releases,1);
 const result=isolated.exports.inspectSearchModelReleases();assert.equal(result.resolved,1);assert.equal(result.unresolved,0);
 assert.doesNotThrow(()=>isolated.exports.assertNoPendingSearchReplacements());assert.equal(releases,1);
});
