import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import vm from 'node:vm';
const require=createRequire(new URL('../package.json',import.meta.url));
const {CancellationTokenSource}=require('@theia/core/lib/common/cancellation');
const {install,installLiteralFileLabels}=require('../ynx-workbench/lib/search-lifecycle');
const source=await readFile(require.resolve('@theia/search-in-workspace/lib/browser/search-in-workspace-result-tree-widget'),'utf8');
const method=source.slice(source.indexOf('    async search(searchTerm, searchOptions) {'),source.indexOf('    focusFirstResult() {')).trim();
function prototype(original=false){const proto=vm.runInNewContext(`({${method}})`,{core_1:{CancellationTokenSource},setTimeout,clearTimeout});if(!original)install(proto,CancellationTokenSource);return proto;}
function fixture(proto,file){
 let releaseFirst,progressCalls=0,nextId=0;const requests=[],callbacks=new Map(),cancelled=[],updates=[];
 const widget=Object.assign(Object.create(proto),{
  resultTree:new Map(),editorManager:{all:[]},workspaceService:{opened:true},defaultRootName:'outside',changeEmitter:{fire(){}},
  getExcludeGlobs:()=>[],refreshModelChildren(){updates.push([...this.resultTree.keys()]);},sortResultTree(){},
  searchInOpenEditors(term){const content=readFileSync(file,'utf8');return {numberOfResults:content.includes(term)?1:0,matches:content.includes(term)?[{root:'project',key:term}]:[]};},
  appendToResultTree(result){this.resultTree.set(result.key,result);},
  progressService:{showProgress(){if(++progressCalls===1)return new Promise(resolve=>{releaseFirst=()=>resolve({cancel(){}});});return Promise.resolve({cancel(){}});}},
  searchService:{async search(term,callback){const id=++nextId;requests.push(term);callbacks.set(id,callback);return id;},cancel(id){cancelled.push(id);}},
 });
 return {widget,requests,callbacks,cancelled,updates,releaseFirst:()=>releaseFirst()};
}
test('the original search service retains an early result for its returned search id',async()=>{
 const serviceSource=await readFile(require.resolve('@theia/search-in-workspace/lib/browser/search-in-workspace-service'),'utf8'),start=serviceSource.indexOf('let SearchInWorkspaceService');
 const methods=serviceSource.slice(serviceSource.indexOf('    onResult(searchId, result) {',start),serviceSource.indexOf('    async searchWithCallback',start)).trim(),Service=vm.runInNewContext(`(class {${methods}})`,{setTimeout});
 const received=[],server={async search(){service.onResult(7,{fileUri:'file:///project/a.txt',matches:[{line:1,character:1,length:3}]});return 7;}};
 const service=Object.assign(new Service(),{pendingSearches:new Map(),pendingOnDones:new Map(),lastKnownSearchId:-1,logger:{debug(){}},workspaceService:{opened:true,roots:Promise.resolve([])},searchServer:server});
 const id=await service.search('abc',{onResult:(_id,result)=>received.push(result),onDone(){}},{});assert.equal(id,7);assert.equal(received.length,1);assert.equal(received[0].fileUri,'file:///project/a.txt');
});
test('editing an unsearchable dirty document removes stale hits and warns the user',()=>{
 const start=source.indexOf('    searchActiveEditor(activeEditor, searchTerm, searchOptions) {');
 const end=source.indexOf('    searchInOpenEditors(',start);
 const original=vm.runInNewContext(`({${source.slice(start,end).trim()}})`);
 original.search=async()=>{};install(original,CancellationTokenSource);
 const warnings=[],removed=[];let finished=0;
 const uri={toString:()=> 'file:///project/a.txt'};
 const widget=Object.assign(Object.create(original),{
  resultTree:new Map(),defaultRootName:'outside',ynxSearchMessages:{warn:message=>warnings.push(message)},
  searchInEditor:()=>undefined,getFileNodesByUri:()=>[{id:'stale'}],removeFileNode:node=>removed.push(node.id),
  handleSearchCompleted:()=>finished++,searchTerm:'needle',searchOptions:{},
 });
 widget.searchActiveEditor({editor:{uri,document:{dirty:true}}},'needle',{});
 assert.deepEqual(removed,['stale']);assert.equal(finished,1);assert.equal(warnings.length,1);
 widget.searchActiveEditor({editor:{uri,document:{dirty:true,findMatches(){return [];}}}},'needle',{});
 widget.shouldApplySearch=()=>false;
 widget.searchActiveEditor({editor:{uri,document:{dirty:true}}},'needle',{});
 assert.equal(warnings.length,1);
});
test('a newer project search cannot receive results or dispatch from an older delayed search',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-life-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'old\nnew\n');
  const stale=fixture(prototype(true),file),old=stale.widget.search('old',{}),fresh=stale.widget.search('new',{});await fresh;stale.releaseFirst();await old;
  assert.deepEqual([...stale.widget.resultTree.keys()],['new','old']);assert.deepEqual(stale.requests,['new','old']);
  stale.widget.cancelIndicator?.cancel();
  const fixed=fixture(prototype(),file),first=fixed.widget.search('old',{}),second=fixed.widget.search('new',{});await second;fixed.releaseFirst();await first;
  assert.deepEqual([...fixed.widget.resultTree.keys()],['new']);assert.deepEqual(fixed.requests,['new']);assert.equal(fixed.widget.cancelIndicator.token.isCancellationRequested,false);
  fixed.callbacks.get(1).onDone(1);assert.equal(fixed.widget.cancelIndicator,undefined);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('switching projects clears old search results and ignores the original backend response',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-workspace-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');
  const f=fixture(prototype(),file),listeners=new Set();
  f.widget.toDispose={push(){}};
  f.widget.workspaceService.onWorkspaceChanged=fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};};
  f.widget.progressService.showProgress=async()=>({cancel(){}});
  await f.widget.search('needle',{});assert.deepEqual([...f.widget.resultTree.keys()],['needle']);
  for(const listener of [...listeners])listener();
  f.callbacks.get(1).onResult(1,{key:'old-backend'});f.callbacks.get(1).onDone(1);
  assert.deepEqual([...f.widget.resultTree.keys()],[]);assert.deepEqual(f.cancelled,[1]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('a completed search is cleared on a project change and a new search still works',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-switch-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');const f=fixture(prototype(),file),listeners=new Set();
  f.widget.toDispose={push(){}};f.widget.workspaceService.onWorkspaceChanged=fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};};
  f.widget.progressService.showProgress=async()=>({cancel(){}});
  await f.widget.search('needle',{});f.callbacks.get(1).onDone(1);
  for(const listener of [...listeners])listener();assert.equal(f.widget.resultTree.size,0);
  await f.widget.search('needle',{});f.callbacks.get(2).onResult(2,{key:'new-project'});f.callbacks.get(2).onDone(2);
  assert.deepEqual([...f.widget.resultTree.keys()],['needle','new-project']);assert.equal(listeners.size,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('a project switch before the original search acknowledgement cancels its returned id',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-pending-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');const f=fixture(prototype(),file),listeners=new Set();let release;
  f.widget.toDispose={push(){}};f.widget.workspaceService.onWorkspaceChanged=fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};};
  f.widget.progressService.showProgress=async()=>({cancel(){}});
  let calls=0;f.widget.searchService.search=(_term,callbacks)=>{const id=++calls===1?7:8;f.callbacks.set(id,callbacks);return id===7?new Promise(resolve=>{release=()=>resolve(7);}):Promise.resolve(id);};
  const pending=f.widget.search('needle',{});await new Promise(resolve=>setImmediate(resolve));
  for(const listener of [...listeners])listener();release();await pending;
  f.callbacks.get(7).onResult(7,{key:'old'});f.callbacks.get(8).onResult(8,{key:'new'});f.callbacks.get(8).onDone(8);
  assert.deepEqual([...f.widget.resultTree.keys()],['needle','new']);assert.deepEqual(f.cancelled,[7]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('switching projects reruns the existing query against the new workspace',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-project-refresh-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');const f=fixture(prototype(),file),listeners=new Set(),roots=[];let root='project-a';
  f.widget.toDispose={push(){}};f.widget.workspaceService.onWorkspaceChanged=fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};};
  f.widget.progressService.showProgress=async()=>({cancel(){}});f.widget.searchInOpenEditors=()=>({matches:[]});
  f.widget.searchService.search=async(_term,callback)=>{const id=roots.length+1;roots.push(root);f.callbacks.set(id,callback);return id;};
  await f.widget.search('needle',{});root='project-b';for(const listener of [...listeners])listener();
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(roots,['project-a','project-b']);
  f.callbacks.get(1).onResult(1,{key:'project-a'});f.callbacks.get(2).onResult(2,{key:'project-b'});f.callbacks.get(2).onDone(2);
  assert.deepEqual([...f.widget.resultTree.keys()],['project-b']);assert.deepEqual(f.cancelled,[1]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('a user-cancelled search does not restart on project switch, but a new query does',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-user-stop-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');const f=fixture(prototype(),file),listeners=new Set();
  f.widget.toDispose={push(){}};f.widget.workspaceService.onWorkspaceChanged=fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};};
  f.widget.progressService.showProgress=async()=>({cancel(){}});
  await f.widget.search('needle',{});f.widget.cancelIndicator.cancel();
  for(const listener of [...listeners])listener();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(f.requests,['needle']);assert.deepEqual(f.cancelled,[1]);assert.equal(f.widget.resultTree.size,0);
  await f.widget.search('needle',{});for(const listener of [...listeners])listener();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(f.requests,['needle','needle','needle']);f.callbacks.get(3).onDone(3);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('the real search service reruns against the new project after a workspace change',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-real-switch-'));try{
  const first=join(dir,'first'),second=join(dir,'second');await mkdir(first);await mkdir(second);
  await writeFile(join(first,'first.txt'),'needle\n');await writeFile(join(second,'second.txt'),'needle\n');
  require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  const logger={debug(){},error(){}},server=new RipgrepSearchInWorkspaceServer(logger,({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});return{outputStream:child.stdout,onError:fn=>child.on('error',fn),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const serviceSource=await readFile(require.resolve('@theia/search-in-workspace/lib/browser/search-in-workspace-service'),'utf8'),start=serviceSource.indexOf('let SearchInWorkspaceService');
  const methods=serviceSource.slice(serviceSource.indexOf('    onResult(searchId, result) {',start),serviceSource.indexOf('    async searchWithCallback',start)).trim(),Service=vm.runInNewContext(`(class {${methods}})`,{setTimeout});
  let root=first;const listeners=new Set(),workspace={opened:true,get roots(){return Promise.resolve([{resource:URI.fromFilePath(root)}]);},onWorkspaceChanged(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}};
  const service=Object.assign(new Service(),{pendingSearches:new Map(),pendingOnDones:new Map(),lastKnownSearchId:-1,logger,workspaceService:workspace,searchServer:server});service.cancel=id=>server.cancel(id);server.setClient(service);
  const f=fixture(prototype(),join(first,'first.txt'));f.widget.workspaceService=workspace;f.widget.toDispose={push(){}};f.widget.searchService=service;f.widget.searchInOpenEditors=()=>({matches:[]});
  f.widget.appendToResultTree=value=>f.widget.resultTree.set(value.fileUri,value);let done;f.widget.progressService.showProgress=async()=>({cancel(){done?.();}});
  const wait=()=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('search did not finish')),5000);done=()=>{clearTimeout(timer);resolve();};});
  let completed=wait();await f.widget.search('needle',{matchCase:true});await completed;assert.deepEqual([...f.widget.resultTree.keys()],[URI.fromFilePath(join(first,'first.txt')).toString()]);
  root=second;completed=wait();for(const listener of [...listeners])listener();await completed;
  assert.deepEqual([...f.widget.resultTree.keys()],[URI.fromFilePath(join(second,'second.txt')).toString()]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('a superseded backend start cancels only its original id and cannot retire the new search',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-start-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'old\nnew');const f=fixture(prototype(),file);f.widget.progressService.showProgress=async()=>({cancel(){}});
  let release;f.widget.searchService.search=(term,callback)=>{f.requests.push(term);if(term==='old'){f.callbacks.set(1,callback);return new Promise(resolve=>{release=()=>resolve(1);});}f.callbacks.set(2,callback);return Promise.resolve(2);};
  const first=f.widget.search('old',{});await new Promise(resolve=>setImmediate(resolve));const second=f.widget.search('new',{});await second;
  release();await first;f.callbacks.get(1).onResult(1,{key:'stale'});f.callbacks.get(1).onDone(1);
  assert.deepEqual(f.cancelled,[1]);assert.deepEqual([...f.widget.resultTree.keys()],['new']);assert.ok(f.widget.cancelIndicator);
  f.callbacks.get(2).onResult(2,{key:'fresh'});f.callbacks.get(2).onDone(2);assert.deepEqual([...f.widget.resultTree.keys()],['new','fresh']);assert.equal(f.widget.cancelIndicator,undefined);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('early callbacks are attributed to the returned search id',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-early-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');const f=fixture(prototype(),file);f.widget.progressService.showProgress=async()=>({cancel(){}});
  f.widget.searchService.search=async(_term,callbacks)=>{callbacks.onResult(99,{key:'foreign'});callbacks.onResult(7,{key:'owned'});callbacks.onDone(99);callbacks.onDone(7);return 7;};
  await f.widget.search('needle',{});assert.deepEqual([...f.widget.resultTree.keys()],['needle','owned']);assert.equal(f.widget.cancelIndicator,undefined);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('a search superseded while publishing editor matches never starts its backend',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-reentrant-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'old new');const f=fixture(prototype(),file);f.widget.progressService.showProgress=async()=>({cancel(){}});
  let next;const append=f.widget.appendToResultTree;f.widget.appendToResultTree=function(result){append.call(this,result);if(result.key==='old')next=this.search('new',{});};
  await f.widget.search('old',{});await next;assert.deepEqual(f.requests,['new']);assert.deepEqual([...f.widget.resultTree.keys()],['new']);f.callbacks.get(1).onDone(1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('open editor matches at the search limit finish without an unlimited backend request',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-limit-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');const f=fixture(prototype(),file);f.widget.progressService.showProgress=async()=>({cancel(){}});
  f.widget.searchInOpenEditors=()=>({numberOfResults:1,matches:[{root:'project',key:'editor',matches:[{line:1}]}]});
  await f.widget.search('needle',{maxResults:1});assert.deepEqual([...f.widget.resultTree.keys()],['editor']);assert.deepEqual(f.requests,[]);assert.equal(f.widget.cancelIndicator,undefined);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('editing an open file preserves the global workspace search result limit',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-edit-limit-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');
  const start=source.indexOf('    searchActiveEditor(activeEditor, searchTerm, searchOptions) {');
  const end=source.indexOf('\n    /**',start);
  const active=vm.runInNewContext(`({${source.slice(start,end).trim()}})`).searchActiveEditor;
  const proto=prototype(true);proto.searchActiveEditor=active;install(proto,CancellationTokenSource);
  const f=fixture(proto,file),editor={editor:{uri:'file:///opened.txt'}};let refreshed=0;
  f.widget.searchInEditor=()=>({root:'project',key:'editor',matches:[{line:1},{line:2},{line:3}]});
  f.widget.getFileNodesByUri=()=>[];f.widget.removeFileNode=()=>{};f.widget.handleSearchCompleted=()=>{};
  f.widget.search=async(term,options)=>{assert.equal(term,'needle');assert.equal(options.maxResults,2);refreshed++;};
  await f.widget.searchActiveEditor(editor,'needle',{maxResults:2});
  assert.equal(refreshed,1);assert.equal(f.widget.resultTree.size,0);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('an edited file refreshes its matches through the original limited search',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-edit-refresh-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle\n');
  const start=source.indexOf('    searchActiveEditor(activeEditor, searchTerm, searchOptions) {');
  const proto=prototype(true);proto.searchActiveEditor=vm.runInNewContext(`({${source.slice(start,source.indexOf('\n    /**',start)).trim()}})`).searchActiveEditor;install(proto,CancellationTokenSource);
  const f=fixture(proto,file);f.widget.progressService.showProgress=async()=>({cancel(){}});
  f.widget.searchInOpenEditors=()=>{const rows=readFileSync(file,'utf8').split('\n').filter(line=>line==='needle');return{matches:[{root:'project',key:'editor',matches:rows.map((_,i)=>({line:i+1}))}]};};
  await f.widget.search('needle',{maxResults:2});assert.equal(f.widget.resultTree.get('editor').matches.length,1);
  await writeFile(file,'needle\nneedle\nneedle\n');await f.widget.searchActiveEditor({editor:{uri:'file:///opened.txt'}},'needle',{maxResults:2});
  assert.equal(f.widget.resultTree.get('editor').matches.length,2);assert.equal(f.widget.cancelIndicator,undefined);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('unlimited open-file updates retain the upstream incremental refresh',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-edit-unlimited-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');
  const start=source.indexOf('    searchActiveEditor(activeEditor, searchTerm, searchOptions) {');
  const proto=prototype(true);proto.searchActiveEditor=vm.runInNewContext(`({${source.slice(start,source.indexOf('\n    /**',start)).trim()}})`).searchActiveEditor;install(proto,CancellationTokenSource);
  const f=fixture(proto,file);let complete=0;f.widget.searchInEditor=()=>({root:'project',key:'editor',matches:[{line:1}]});
  f.widget.getFileNodesByUri=()=>[];f.widget.removeFileNode=()=>{};f.widget.handleSearchCompleted=()=>complete++;
  f.widget.search=()=>assert.fail('unlimited search should remain incremental');
  f.widget.searchActiveEditor({editor:{uri:'file:///opened.txt'}},'needle',{});
  assert.equal(f.widget.resultTree.get('editor').matches.length,1);assert.equal(complete,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('open editor matches share one result limit across documents',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-limit-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');const f=fixture(prototype(),file);f.widget.progressService.showProgress=async()=>({cancel(){}});
  const rows=[{root:'project',key:'a',matches:[{line:1},{line:2}]},{root:'project',key:'b',matches:[{line:3},{line:4}]}];f.widget.searchInOpenEditors=()=>({numberOfResults:4,matches:rows});
  await f.widget.search('needle',{maxResults:3});assert.deepEqual([...f.widget.resultTree.keys()],['a','b']);assert.equal(f.widget.resultTree.get('b').matches.length,1);assert.equal(rows[1].matches.length,2);assert.deepEqual(f.requests,[]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('the actual Theia open-editor collector cannot exceed the global result limit',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-limit-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');const f=fixture(prototype(),file);f.widget.progressService.showProgress=async()=>({cancel(){}});
  const collector=source.slice(source.indexOf('    searchInOpenEditors(searchTerm, searchOptions) {'),source.indexOf('    /**\n     * Perform a search in the target editor.',source.indexOf('    searchInOpenEditors(searchTerm, searchOptions) {'))).trim();
  f.widget.searchInOpenEditors=vm.runInNewContext(`({${collector}})`).searchInOpenEditors;
  f.widget.editorManager.all=[{key:'first'},{key:'second'}];f.widget.searchInEditor=editor=>({root:'project',key:editor.key,matches:[{line:1},{line:2}]});
  await f.widget.search('needle',{maxResults:3});assert.equal(f.widget.resultTree.get('first').matches.length,2);assert.equal(f.widget.resultTree.get('second').matches.length,1);assert.deepEqual(f.requests,[]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('remaining search capacity is passed to the original backend',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-limit-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');const f=fixture(prototype(),file);f.widget.progressService.showProgress=async()=>({cancel(){}});
  f.widget.searchInOpenEditors=()=>({numberOfResults:1,matches:[{root:'project',key:'editor',matches:[{line:1}]}]});let options;f.widget.searchService.search=async(_term,_callbacks,value)=>{options=value;return 12;};
  await f.widget.search('needle',{maxResults:3});assert.equal(options.maxResults,2);f.widget.cancelIndicator.cancel();
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('split editors of the same file do not consume the search limit twice',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-split-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');const f=fixture(prototype(),file);f.widget.progressService.showProgress=async()=>({cancel(){}});
  const row={root:'project',fileUri:'file:///project/opened.txt',key:'editor',matches:[{line:1,character:1,length:6,lineText:'needle'}]};
  f.widget.searchInOpenEditors=()=>({numberOfResults:2,matches:[row,{...row,matches:[{...row.matches[0]}]}]});let options;
  f.widget.searchService.search=async(_term,callbacks,value)=>{options=value;f.callbacks.set(1,callbacks);f.requests.push('needle');return 1;};
  await f.widget.search('needle',{maxResults:2});assert.deepEqual(f.requests,['needle']);assert.equal(options.maxResults,1);assert.equal(f.widget.resultTree.get('editor').matches.length,1);
  f.callbacks.get(1).onResult(1,{key:'other-file'});f.callbacks.get(1).onDone(1);assert.deepEqual([...f.widget.resultTree.keys()],['editor','other-file']);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('matches at the same position in different files still consume separate capacity',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-distinct-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');const f=fixture(prototype(),file);f.widget.progressService.showProgress=async()=>({cancel(){}});
  const hit={line:1,character:1,length:6,lineText:'needle'},a={root:'project',fileUri:'file:///project/a.txt',key:'a',matches:[hit]},b={root:'project',fileUri:'file:///project/b.txt',key:'b',matches:[{...hit}]};
  f.widget.searchInOpenEditors=()=>({numberOfResults:3,matches:[a,{...a,matches:[{...hit}]},b]});let options;
  f.widget.searchService.search=async(_term,callbacks,value)=>{options=value;f.callbacks.set(1,callbacks);return 1;};await f.widget.search('needle',{maxResults:3});
  assert.equal(options.maxResults,1);assert.deepEqual([...f.widget.resultTree.keys()],['a','b']);f.callbacks.get(1).onDone(1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('split-result deduplication follows the actual Theia result node identity',()=>{
 const start=source.indexOf('    createResultLineNode(result, match, fileNode) {'),end=source.indexOf('    getFileNodesByUri(uri) {',start);
 const {createResultLineNode}=vm.runInNewContext(`({${source.slice(start,end).trim()}})`),hit={line:1,character:2,length:3,lineText:'needle'},row={fileUri:'file:///project/a.txt'};
 const first=createResultLineNode(row,hit,{}),split=createResultLineNode({...row},{...hit},{}),other=createResultLineNode({fileUri:'file:///project/b.txt'},hit,{});
 assert.equal(first.id,split.id);assert.notEqual(first.id,other.id);
});
test('editing a virtual document replaces only its own existing search results',()=>{
 const URI=require('@theia/core/lib/common/uri').default;
 const activeStart=source.indexOf('    searchActiveEditor(activeEditor, searchTerm, searchOptions) {'),activeEnd=source.indexOf('\n    /**',activeStart);
 const nodesStart=source.indexOf('    getFileNodesByUri(uri) {'),nodesEnd=source.indexOf('    filenameAndPath(',nodesStart);
 const Tree=vm.runInNewContext(`(class {search(){} ${source.slice(activeStart,activeEnd)} ${source.slice(nodesStart,nodesEnd)}})`,{uri_1:{default:URI}});install(Tree.prototype,CancellationTokenSource);
 const uri=new URI('untitled:///project/file.txt'),virtual={fileUri:uri.toString()},other={fileUri:uri.withQuery('revision=2').toString()},disk={fileUri:uri.withScheme('file').toString()},root={id:'outside',path:'/outside',children:[virtual,other,disk]},removed=[];
 const tree=Object.assign(new Tree(),{defaultRootName:'outside',resultTree:new Map([['outside',root]]),searchInEditor:()=>undefined,removeFileNode:node=>removed.push(node),handleSearchCompleted(){}});
 tree.searchActiveEditor({editor:{uri}},'needle',{});assert.deepEqual(removed,[virtual]);
 assert.equal(tree.getFileNodesByUri(uri.withQuery('revision=2'))[0],other);assert.equal(tree.getFileNodesByUri(uri.withScheme('file'))[0],disk);
});
test('open editor regex results use the actual match for selection and multiline navigation',()=>{
 const start=source.indexOf('    findMatches(searchTerm, widget, searchOptions) {'),end=source.indexOf('    /**\n     * Convert a pattern',start);
 const endStart=source.indexOf('    findEndCharacterPosition(node) {'),endEnd=source.indexOf('    renderRootFolderNode(',endStart);
 const Tree=vm.runInNewContext(`(class {search(){} ${source.slice(start,end)} ${source.slice(endStart,endEnd)}})`);install(Tree.prototype,CancellationTokenSource);
 const lines=['abc123 xyz','next line'],document={findMatches(){return [{matches:['123'],range:{start:{line:1,character:4},end:{line:1,character:7}}},{matches:['xyz\nnext'],range:{start:{line:1,character:8},end:{line:2,character:5}}}];},getLineContent(line){return lines[line-1];}};
 const tree=new Tree(),matches=tree.findMatches('\\d+|xyz\\nnext',{editor:{document}},{useRegExp:true,multiline:true});
 assert.deepEqual(matches.map(hit=>[hit.length,hit.__ynxOriginalMatch]),[[3,'123'],[8,'xyz\nnext']]);
 assert.deepEqual(JSON.parse(JSON.stringify(tree.findEndCharacterPosition(matches[0]))),{line:0,character:6});
 assert.deepEqual(JSON.parse(JSON.stringify(tree.findEndCharacterPosition(matches[1]))),{line:1,character:4});
});
test('an unsearchable virtual editor is reported even when marked clean',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-virtual-warning-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');const f=fixture(prototype(),file),warnings=[];
  const uri=require('@theia/core/lib/common/uri').default.fromFilePath(file).withScheme('untitled');f.widget.editorManager.all=[{editor:{uri,document:{dirty:false}}}];f.widget.searchInOpenEditors=()=>({matches:[]});f.widget.shouldApplySearch=()=>true;f.widget.ynxSearchMessages={warn:message=>warnings.push(message)};f.widget.progressService.showProgress=async()=>({cancel(){}});
  await f.widget.search('needle',{});f.callbacks.get(1).onDone(1);assert.equal(warnings.length,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('a disk result is not published after its unsearchable open editor becomes dirty',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-dirty-race-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'needle');const f=fixture(prototype(),file),warnings=[];
  const uri=require('@theia/core/lib/common/uri').default.fromFilePath(file),document={dirty:false};f.widget.editorManager.all=[{editor:{uri,document}}];f.widget.searchInOpenEditors=()=>({matches:[]});f.widget.shouldApplySearch=()=>true;f.widget.ynxSearchMessages={warn:message=>warnings.push(message)};f.widget.progressService.showProgress=async()=>({cancel(){}});
  await f.widget.search('needle',{});document.dirty=true;f.callbacks.get(1).onResult(1,{fileUri:uri.toString(),key:'stale'});f.callbacks.get(1).onDone(1);
  assert.equal(f.widget.resultTree.has('stale'),false);assert.equal(warnings.length,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('the current search reports backend failure without exposing stale failures',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-error-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'old new');const f=fixture(prototype(),file),errors=[];f.widget.progressService.showProgress=async()=>({cancel(){}});f.widget.ynxSearchMessages={error:message=>errors.push(message)};
  await f.widget.search('old',{});const stale=f.callbacks.get(1);await f.widget.search('new',{});stale.onDone(1,'old failure');assert.deepEqual(errors,[]);
  f.callbacks.get(2).onDone(2,'backend failure');assert.deepEqual(errors,['Workspace search failed. Check the project and try again.']);assert.equal(f.widget.cancelIndicator,undefined);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('the current invalid expression receives actionable feedback while a stale one stays quiet',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-regex-error-'));try{
  const file=join(dir,'opened.txt');await writeFile(file,'old new');const f=fixture(prototype(),file),errors=[];f.widget.progressService.showProgress=async()=>({cancel(){}});f.widget.ynxSearchMessages={error:message=>errors.push(message)};
  await f.widget.search('old',{});const stale=f.callbacks.get(1);await f.widget.search('new',{});stale.onDone(1,'Invalid search regular expression.');assert.deepEqual(errors,[]);
  f.callbacks.get(2).onDone(2,'Invalid search regular expression.');assert.deepEqual(errors,['Invalid search regular expression. Check the expression and try again.']);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('real workspace search treats open filenames as literal exclusions',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-literal-'));try{
  const windows=process.platform==='win32',open=windows?['a[1].txt','d{e,f}.txt']:['a[1].txt','b?.txt','c*.txt','d{e,f}.txt','trailing ','tab\t','unicode\u00a0','back\\slash.txt'],other=windows?['a1.txt','de.txt']:['a1.txt','bX.txt','cX.txt','de.txt','trailing','tab','unicode','backslash.txt'];
  for(const name of [...open,...other])await writeFile(join(dir,name),'needle\n');
  require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  const logger={debug(){},error(){}},server=new RipgrepSearchInWorkspaceServer(logger,({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});return{outputStream:child.stdout,onError:fn=>child.on('error',fn),kill:()=>child.kill()};});server.rgPath=process.env.YNX_TEST_RG || require('@vscode/ripgrep').rgPath;
  const serviceSource=await readFile(require.resolve('@theia/search-in-workspace/lib/browser/search-in-workspace-service'),'utf8'),serviceStart=serviceSource.indexOf('let SearchInWorkspaceService');
  const serviceMethods=serviceSource.slice(serviceSource.indexOf('    onResult(searchId, result) {',serviceStart),serviceSource.indexOf('    async searchWithCallback',serviceStart)).trim(),Service=vm.runInNewContext(`(class {${serviceMethods}})`,{setTimeout});
  const service=Object.assign(new Service(),{pendingSearches:new Map(),pendingOnDones:new Map(),lastKnownSearchId:-1,logger,workspaceService:{opened:true,roots:Promise.resolve([{resource:URI.fromFilePath(dir)}])},searchServer:server});service.cancel=id=>server.cancel(id);server.setClient(service);
  const f=fixture(prototype(),join(dir,open[0])),results=[];let done;const completed=new Promise(resolve=>done=resolve);
  f.widget.progressService.showProgress=async()=>({cancel:done});f.widget.searchService=service;f.widget.editorManager.all=open.map(name=>({editor:{uri:URI.fromFilePath(join(dir,name))}}));
  f.widget.searchInOpenEditors=()=>({numberOfResults:open.length,matches:open.map(name=>({root:URI.fromFilePath(dir).toString(),fileUri:URI.fromFilePath(join(dir,name)).toString(),matches:[{line:1,character:1,length:6,lineText:'needle'}]}))});f.widget.appendToResultTree=result=>results.push(result);
  await f.widget.search('needle',{matchCase:true,maxResults:open.length+other.length});let timer;try{await Promise.race([completed,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('search did not finish')),5000);})]);}finally{clearTimeout(timer);}
  assert.deepEqual(results.map(value=>basename(new URI(value.fileUri).codeUri.fsPath)).sort(),[...open,...other].sort());
  results.length=0;f.widget.getExcludeGlobs=patterns=>patterns||[];const next=new Promise(resolve=>done=resolve);
  await f.widget.search('needle',{matchCase:true,maxResults:open.length+other.length,exclude:['**/a1.txt']});try{await Promise.race([next,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('filtered search did not finish')),5000);})]);}finally{clearTimeout(timer);}
  assert.deepEqual(results.map(value=>basename(new URI(value.fileUri).codeUri.fsPath)).sort(),[...open,...other.filter(name=>name!=='a1.txt')].sort());
  // A virtual editor can have the same path as a disk file without being
  // that file. Its contents must not suppress the workspace file's result.
  results.length=0;f.widget.editorManager.all=[{editor:{uri:URI.fromFilePath(join(dir,other[0])).withScheme('untitled')}}];
  f.widget.searchInOpenEditors=()=>({numberOfResults:0,matches:[]});const virtualDone=new Promise(resolve=>done=resolve);
  await f.widget.search('needle',{matchCase:true});try{await Promise.race([virtualDone,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('virtual search did not finish')),5000);})]);}finally{clearTimeout(timer);}
  assert.deepEqual(results.map(value=>basename(new URI(value.fileUri).codeUri.fsPath)).sort(),[...open,...other].sort());
  // A clean editor without a document search API cannot supply in-memory
  // hits; its on-disk file must remain eligible for the original search.
  results.length=0;f.widget.editorManager.all=[{editor:{uri:URI.fromFilePath(join(dir,other[0])),document:{dirty:false}}}];
  f.widget.searchInOpenEditors=()=>({numberOfResults:0,matches:[]});const cleanDone=new Promise(resolve=>done=resolve);
  await f.widget.search('needle',{matchCase:true});try{await Promise.race([cleanDone,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('clean editor search did not finish')),5000);})]);}finally{clearTimeout(timer);}
  assert.deepEqual(results.map(value=>basename(new URI(value.fileUri).codeUri.fsPath)).sort(),[...open,...other].sort());
  results.length=0;f.widget.editorManager.all[0].editor.document.dirty=true;const warnings=[];f.widget.ynxSearchMessages={warn:message=>warnings.push(message)};f.widget.shouldApplySearch=()=>true;const dirtyDone=new Promise(resolve=>done=resolve);
  await f.widget.search('needle',{matchCase:true});try{await Promise.race([dirtyDone,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('dirty editor search did not finish')),5000);})]);}finally{clearTimeout(timer);}
  assert.deepEqual(results.map(value=>basename(new URI(value.fileUri).codeUri.fsPath)).sort(),[...open,...other.slice(1)].sort());
  assert.deepEqual(warnings,['Some open files could not be searched. Save them and search again, or open them in a text editor.']);
  warnings.length=0;f.widget.shouldApplySearch=()=>false;const filteredDone=new Promise(resolve=>done=resolve);
  await f.widget.search('needle',{matchCase:true});try{await Promise.race([filteredDone,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('filtered editor search did not finish')),5000);})]);}finally{clearTimeout(timer);}
  assert.deepEqual(warnings,[]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('the original ripgrep process supplies the complete match behind a trimmed preview',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-evidence-'));try{
  const file=join(dir,'sample.txt');await writeFile(file,'old \n');require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri'),{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  const logger={debug(){},error(){}},server=new RipgrepSearchInWorkspaceServer(logger,({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});return{outputStream:child.stdout,onError:fn=>child.on('error',fn),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const proto=Object.create(RipgrepSearchInWorkspaceServer.prototype);require('../ynx-workbench/lib/search-match-evidence').installOn(proto,FileUri);Object.setPrototypeOf(server,proto);
  let done;const completed=new Promise(resolve=>done=resolve),results=[];server.setClient({onResult(_id,value){results.push(value);},onDone(_id,error){done(error);}});
  await server.search('old\\s',[URI.fromFilePath(dir).toString()],{useRegExp:true});assert.equal(await completed,undefined);assert.equal(results.length,1);
  assert.equal(results[0].matches[0].lineText,'old');assert.equal(results[0].matches[0].__ynxOriginalMatch,'old ');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('real ripgrep results preserve Unicode when UTF-8 bytes cross stream chunks',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-utf8-'));try{
  const file=join(dir,'项目🙂.txt');await writeFile(file,'前🙂needle 后\n');require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri'),{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server'),{Transform}=require('node:stream');
  const server=new RipgrepSearchInWorkspaceServer({debug(){},error(){}},({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']}),split=new Transform({transform(chunk,_encoding,done){for(const byte of chunk)this.push(Buffer.from([byte]));done();}});child.stdout.pipe(split);return{outputStream:split,onError:fn=>child.on('error',fn),onClose:fn=>child.on('close',(code,signal)=>fn({code,signal})),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const proto=Object.create(RipgrepSearchInWorkspaceServer.prototype);require('../ynx-workbench/lib/search-match-evidence').installOn(proto,FileUri);Object.setPrototypeOf(server,proto);
  const results=[];let finish;const done=new Promise(resolve=>finish=resolve);server.setClient({onResult(_id,result){results.push(result);},onDone(_id,error){finish(error);}});await server.search('needle',[URI.fromFilePath(dir).toString()],{});assert.equal(await done,undefined);assert.equal(results.length,1);assert.equal(results[0].fileUri,URI.fromFilePath(file).toString());assert.equal(results[0].matches[0].lineText,'前🙂needle 后');assert.equal(results[0].matches[0].character,4);assert.equal(results[0].matches[0].__ynxOriginalMatch,'needle');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('multiline search locates each match on its actual source line',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-multiline-'));try{
  const file=join(dir,'sample.txt');await writeFile(file,'foo\nbar 前🙂 baz\n');require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri'),{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  const server=new RipgrepSearchInWorkspaceServer({debug(){},error(){}},({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});return{outputStream:child.stdout,onError:fn=>child.on('error',fn),onClose:fn=>child.on('close',(code,signal)=>fn({code,signal})),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const proto=Object.create(RipgrepSearchInWorkspaceServer.prototype);require('../ynx-workbench/lib/search-match-evidence').installOn(proto,FileUri);Object.setPrototypeOf(server,proto);const results=[];let finish;const done=new Promise(resolve=>finish=resolve);
  server.setClient({onResult(_id,result){results.push(result);},onDone(_id,error){finish(error);}});await server.search('foo\\nbar|baz',[URI.fromFilePath(dir).toString()],{useRegExp:true,multiline:true});assert.equal(await done,undefined);
  assert.deepEqual(results.flatMap(result=>result.matches).map(({line,character,__ynxOriginalMatch})=>({line,character,match:__ynxOriginalMatch})),[{line:1,character:1,match:'foo\nbar'},{line:2,character:9,match:'baz'}]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('opening a single-line hit in a multiline result selects only the hit',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-open-multiline-'));try{
  const file=join(dir,'sample.txt');await writeFile(file,'foo bar\nbaz\n');require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri'),{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  const server=new RipgrepSearchInWorkspaceServer({debug(){},error(){}},({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});return{outputStream:child.stdout,onError:fn=>child.on('error',fn),onClose:fn=>child.on('close',(code,signal)=>fn({code,signal})),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const proto=Object.create(RipgrepSearchInWorkspaceServer.prototype);require('../ynx-workbench/lib/search-match-evidence').installOn(proto,FileUri);Object.setPrototypeOf(server,proto);const results=[];let finish;const done=new Promise(resolve=>finish=resolve);server.setClient({onResult(_id,result){results.push(result);},onDone(_id,error){finish(error);}});await server.search('foo|bar\\nbaz',[URI.fromFilePath(dir).toString()],{useRegExp:true,multiline:true});assert.equal(await done,undefined);
  const endStart=source.indexOf('    findEndCharacterPosition(node) {'),endEnd=source.indexOf('    renderRootFolderNode(',endStart),openStart=source.indexOf('    async doOpen(node,'),openEnd=source.indexOf('    async createReplacePreview(',openStart),decorStart=source.indexOf('    decorateEditor(node,'),decorEnd=source.indexOf('    /**\n     * Get the list of exclude globs',decorStart),methods=source.slice(endStart,endEnd)+source.slice(openStart,openEnd)+source.slice(decorStart,decorEnd);
  const tree=vm.runInNewContext(`(class {search(){} ${methods}})`,{uri_1:{default:URI},browser_1:{DiffUris:{isDiffUri:()=>false}},browser_2:{OverviewRulerLane:{Center:2},TrackedRangeStickiness:{GrowsOnlyWhenTypingBefore:1}}}).prototype;install(tree,CancellationTokenSource);let opened,decorations;
  const widget=Object.assign(Object.create(tree),{editorManager:{async open(uri,options){opened={uri,options};return{editor:{uri,deltaDecorations(value){decorations=value.newDecorations;return[];}}};}},appliedDecorations:new Map(),isReplacing:false});const parent={children:results[0].matches},hit=results[0].matches[0];await widget.doOpen({...hit,parent,fileUri:results[0].fileUri});assert.deepEqual(JSON.parse(JSON.stringify(opened.options.selection)),{start:{line:0,character:0},end:{line:0,character:3}});assert.equal(opened.uri.toString(),URI.fromFilePath(file).toString());
  const multiline=results[0].matches[1];assert.equal(multiline.__ynxOriginalMatch,'bar\nbaz');await widget.doOpen({...multiline,parent,fileUri:results[0].fileUri});assert.deepEqual(JSON.parse(JSON.stringify(opened.options.selection)),{start:{line:0,character:4},end:{line:1,character:3}});assert.deepEqual(JSON.parse(JSON.stringify(decorations.map(value=>value.range))),[{start:{line:0,character:0},end:{line:0,character:3}},{start:{line:0,character:4},end:{line:1,character:3}}]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('long search result highlights the match and following text using its preview column',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-preview-'));try{
  await writeFile(join(dir,'sample.txt'),'a'.repeat(10)+'needle AFTER '+ 'a'.repeat(350)+'\n'+'a'.repeat(360)+' needle AFTER\n');require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri'),{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  const server=new RipgrepSearchInWorkspaceServer({debug(){},error(){}},({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});return{outputStream:child.stdout,onError:fn=>child.on('error',fn),onClose:fn=>child.on('close',(code,signal)=>fn({code,signal})),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const backend=Object.create(RipgrepSearchInWorkspaceServer.prototype);require('../ynx-workbench/lib/search-match-evidence').installOn(backend,FileUri);Object.setPrototypeOf(server,backend);const results=[];let finish;const done=new Promise(resolve=>finish=resolve);server.setClient({onResult(_id,result){results.push(result);},onDone(_id,error){finish(error);}});await server.search('needle',[URI.fromFilePath(dir).toString()],{});assert.equal(await done,undefined);
  const start=source.indexOf('    renderResultLineNode(node) {'),end=source.indexOf('    /**\n     * Get the editor widget',start),methods=source.slice(start,end).trim();const tree=vm.runInNewContext(`(class {search(){} ${methods}})`,{jsx_runtime_1:require('react/jsx-runtime'),React:require('react')}).prototype;install(tree,CancellationTokenSource);
  const widget=Object.assign(Object.create(tree),{_replaceTerm:'',isReplacing:false,searchInWorkspacePreferences:{'search.lineNumbers':true}});assert.equal(results[0].matches.length,2);
  for(const [match,column] of results[0].matches.map((value,index)=>[value,[11,362][index]])){const node={...match,selected:false},rendered=widget.renderResultLineNode(node),spans=[];
   const visit=value=>{if(!value||typeof value!=='object')return;if(value.type==='span')spans.push(value.props);const children=value.props?.children;for(const child of Array.isArray(children)?children:[children])visit(child);};visit(rendered);
   assert.equal(spans.find(span=>span.className==='match')?.children,'needle');assert.ok(spans.some(span=>typeof span.children==='string'&&span.children.includes('AFTER')));assert.equal(node.character,column);
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('a real invalid regular expression reports search failure instead of no matches',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-invalid-regex-'));try{
  await writeFile(join(dir,'sample.txt'),'searchable text\n');require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri'),{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  let stderr='',exit;const server=new RipgrepSearchInWorkspaceServer({debug(){},error(){}},({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});child.stderr.on('data',chunk=>stderr+=chunk);return{outputStream:child.stdout,errorStream:child.stderr,onError:fn=>child.on('error',fn),onClose:fn=>child.on('close',(code,signal)=>{exit=code;fn({code,signal});}),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const proto=Object.create(RipgrepSearchInWorkspaceServer.prototype);require('../ynx-workbench/lib/search-match-evidence').installOn(proto,FileUri);Object.setPrototypeOf(server,proto);
  let done;const completed=new Promise(resolve=>done=resolve);server.setClient({onResult(){},onDone(_id,error){done(error);}});
  await server.search('(',[URI.fromFilePath(dir).toString()],{useRegExp:true});const error=await completed;assert.equal(error,'Invalid search regular expression.');assert.match(stderr,/regex parse error/i);assert.equal(exit,2);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('a delayed original search exit cannot notify a replacement client',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-client-switch-'));try{
  await writeFile(join(dir,'sample.txt'),'searchable text\n');require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri'),{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  let release,entered;const closeReached=new Promise(resolve=>entered=resolve);let first=true;
  const server=new RipgrepSearchInWorkspaceServer({debug(){},error(){}},({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']}),hold=first;first=false;return{outputStream:child.stdout,onError:fn=>child.on('error',fn),onClose:fn=>child.on('close',(code,signal)=>{if(hold){release=()=>fn({code,signal});entered();}else fn({code,signal});}),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const proto=Object.create(RipgrepSearchInWorkspaceServer.prototype);require('../ynx-workbench/lib/search-match-evidence').installOn(proto,FileUri);Object.setPrototypeOf(server,proto);
  const original=[],replacement=[];server.setClient({onResult(){},onDone:(...args)=>original.push(args)});await server.search('absent',[URI.fromFilePath(dir).toString()],{});await closeReached;
  let finish;const nextDone=new Promise(resolve=>finish=resolve);server.setClient({onResult(){},onDone:(...args)=>{replacement.push(args);finish();}});release();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(original,[]);assert.deepEqual(replacement,[]);
  const id=await server.search('absent',[URI.fromFilePath(dir).toString()],{});await nextDone;assert.deepEqual(replacement,[[id,undefined]]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('search output after a client switch never enters the replacement client',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-client-output-'));try{
  await writeFile(join(dir,'sample.txt'),'searchable text\n');require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri'),{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server'),{PassThrough}=require('node:stream');
  let release;let first=true;const server=new RipgrepSearchInWorkspaceServer({debug(){},error(){}},({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']}),output=new PassThrough(),hold=first;first=false;if(hold)release=()=>child.stdout.pipe(output);else child.stdout.pipe(output);return{outputStream:output,onError:fn=>child.on('error',fn),onClose:fn=>child.on('close',(code,signal)=>fn({code,signal})),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const proto=Object.create(RipgrepSearchInWorkspaceServer.prototype);require('../ynx-workbench/lib/search-match-evidence').installOn(proto,FileUri);Object.setPrototypeOf(server,proto);
  const original=[],replacement=[];server.setClient({onResult:(...v)=>original.push(v),onDone:(...v)=>original.push(v)});await server.search('searchable',[URI.fromFilePath(dir).toString()],{});
  let finish;const done=new Promise(resolve=>finish=resolve);server.setClient({onResult:(...v)=>replacement.push(['result',...v]),onDone:(...v)=>{replacement.push(['done',...v]);finish();}});release();await new Promise(resolve=>setTimeout(resolve,200));assert.deepEqual(original,[]);assert.deepEqual(replacement,[]);
  const id=await server.search('searchable',[URI.fromFilePath(dir).toString()],{});await done;assert.deepEqual(replacement.map(value=>[value[0],value[1]]),[['result',id],['done',id]]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('a client switch during asynchronous search preparation keeps the original owner',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-client-prepare-'));try{
  await writeFile(join(dir,'sample.txt'),'searchable text\n');require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri'),{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  let exited;const closed=new Promise(resolve=>exited=resolve),server=new RipgrepSearchInWorkspaceServer({debug(){},error(){}},({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});return{outputStream:child.stdout,onError:fn=>child.on('error',fn),onClose:fn=>child.on('close',(code,signal)=>{fn({code,signal});exited();}),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const proto=Object.create(RipgrepSearchInWorkspaceServer.prototype);require('../ynx-workbench/lib/search-match-evidence').installOn(proto,FileUri);Object.setPrototypeOf(server,proto);
  let release,entered;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),extract=server.extractSearchPathsFromIncludes;server.extractSearchPathsFromIncludes=async function(...args){entered();await gate;return extract.apply(this,args);};
  const original=[],replacement=[];server.setClient({onResult:(...v)=>original.push(v),onDone:(...v)=>original.push(v)});const operation=server.search('searchable',[URI.fromFilePath(dir).toString()],{});await started;server.setClient({onResult:(...v)=>replacement.push(v),onDone:(...v)=>replacement.push(v)});release();await operation;await closed;await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(original,[]);assert.deepEqual(replacement,[]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('real successful and empty searches wait for their own process without reporting failure',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-exit-'));try{
  await writeFile(join(dir,'sample.txt'),'searchable text\n');require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri'),{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  const server=new RipgrepSearchInWorkspaceServer({debug(){},error(){}},({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});return{outputStream:child.stdout,onError:fn=>child.on('error',fn),onClose:fn=>child.on('close',(code,signal)=>fn({code,signal})),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const proto=Object.create(RipgrepSearchInWorkspaceServer.prototype);require('../ynx-workbench/lib/search-match-evidence').installOn(proto,FileUri);Object.setPrototypeOf(server,proto);
  const results=new Map(),ended=new Map();let finish;const done=new Promise(resolve=>finish=resolve);server.setClient({onResult(id,result){results.set(id,result);},onDone(id,error){ended.set(id,error);if(ended.size===2)finish();}});
  const [found,missing]=await Promise.all([server.search('searchable',[URI.fromFilePath(dir).toString()],{}),server.search('absent',[URI.fromFilePath(dir).toString()],{})]);await done;
  assert.equal(results.get(found).matches.length,1);assert.equal(results.has(missing),false);assert.equal(ended.get(found),undefined);assert.equal(ended.get(missing),undefined);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('cancelling the original real search is not reported as a search failure',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-cancel-'));try{
  await writeFile(join(dir,'sample.txt'),'searchable text\n');require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri'),{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  const server=new RipgrepSearchInWorkspaceServer({debug(){},error(){}},({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});return{outputStream:child.stdout,onError:fn=>child.on('error',fn),onClose:fn=>child.on('close',(code,signal)=>fn({code,signal})),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const proto=Object.create(RipgrepSearchInWorkspaceServer.prototype);require('../ynx-workbench/lib/search-match-evidence').installOn(proto,FileUri);Object.setPrototypeOf(server,proto);
  let finish;const done=new Promise(resolve=>finish=resolve);server.setClient({onResult(){},onDone(_id,error){finish(error);}});
  const id=await server.search('searchable',[URI.fromFilePath(dir).toString()],{});await server.cancel(id);assert.equal(await done,undefined);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('concurrent search processes keep exact match evidence bound to their own IDs',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-evidence-parallel-'));try{
  await writeFile(join(dir,'sample.txt'),'old \nnew\t\n');require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri'),{RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  const logger={debug(){},error(){}},server=new RipgrepSearchInWorkspaceServer(logger,({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});return{outputStream:child.stdout,onError:fn=>child.on('error',fn),kill:()=>child.kill()};});server.rgPath=require('@vscode/ripgrep').rgPath;
  const proto=Object.create(RipgrepSearchInWorkspaceServer.prototype);require('../ynx-workbench/lib/search-match-evidence').installOn(proto,FileUri);Object.setPrototypeOf(server,proto);
  server.setClient({onResult(){assert.fail('replaced client must not receive results');},onDone(){assert.fail('replaced client must not receive completion');}});
  const results=new Map(),ended=new Set();let finish;const completed=new Promise(resolve=>finish=resolve);server.setClient({onResult(id,value){results.set(id,value);},onDone(id,error){assert.equal(error,undefined);ended.add(id);if(ended.size===2)finish();}});
  const [first,second]=await Promise.all([server.search('old\\s',[URI.fromFilePath(dir).toString()],{useRegExp:true}),server.search('new\\s',[URI.fromFilePath(dir).toString()],{useRegExp:true})]);await completed;
  assert.equal(results.get(first).matches[0].__ynxOriginalMatch,'old ');assert.equal(results.get(second).matches[0].__ynxOriginalMatch,'new\t');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('Theia search shows and opens a literal backslash filename in its original directory',{skip:process.platform==='win32'},async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-search-label-'));try{
  const file=join(root,'back\\slash.txt');await writeFile(file,'original result');const URI=require('@theia/core/lib/common/uri').default,{FileUri}=require('@theia/core/lib/common/file-uri');
  const labelSource=await readFile(require.resolve('@theia/search-in-workspace/lib/browser/search-in-workspace-label-provider'),'utf8'),labelStart=labelSource.indexOf('    getName(node) {'),labelEnd=labelSource.indexOf('    affects(node, event) {',labelStart);
  const label=vm.runInNewContext(`({${labelSource.slice(labelStart,labelEnd).trim()}})`,{uri_1:{default:URI},search_in_workspace_result_tree_widget_1:{SearchInWorkspaceFileNode:{is:node=>typeof node.fileUri==='string'}}});
  const treeStart=source.indexOf('    filenameAndPath(rootUriStr, uriStr) {'),treeEnd=source.indexOf('    getDepthPadding(depth) {',treeStart),tree=vm.runInNewContext(`({${source.slice(treeStart,treeEnd).trim()}})`,{uri_1:{default:URI}});
  tree.labelProvider={getName:uri=>uri.displayName};const fileUri=URI.fromFilePath(file).toString(),rootUri=URI.fromFilePath(root).toString(),node={fileUri},foreign=URI.fromFilePath(join(root,'other')).toString();
  const foreignBefore=tree.filenameAndPath(foreign,fileUri);installLiteralFileLabels(label,tree,URI);assert.deepEqual(tree.filenameAndPath(foreign,fileUri),foreignBefore);
  assert.equal(label.getName(node),'back\\slash.txt');assert.equal(tree.filenameAndPath(rootUri,fileUri).path,'');assert.equal(await readFile(FileUri.fsPath(new URI(node.fileUri)),'utf8'),'original result');
  const nested=join(root,'dir\\name');await mkdir(nested);const nestedFile=join(nested,'child.txt');await writeFile(nestedFile,'nested result');const nestedUri=URI.fromFilePath(nestedFile).toString();
  assert.equal(label.getName({fileUri:nestedUri}),'child.txt');assert.equal(tree.filenameAndPath(rootUri,nestedUri).path,'dir\\name');assert.equal(await readFile(FileUri.fsPath(new URI(nestedUri)),'utf8'),'nested result');
  const windowsLabel=vm.runInNewContext(`({${labelSource.slice(labelStart,labelEnd).trim()}})`,{uri_1:{default:URI},search_in_workspace_result_tree_widget_1:{SearchInWorkspaceFileNode:{is:item=>typeof item.fileUri==='string'}}}),windowsTree={filenameAndPath(){return {path:'native'};}};
  installLiteralFileLabels(windowsLabel,windowsTree,URI,true);assert.equal(windowsLabel.getName(node),'slash.txt');assert.equal(windowsTree.filenameAndPath(rootUri,fileUri).path,'native');
 }finally{await rm(root,{recursive:true,force:true});}
});
test('actual Theia search backend finds and locates a match in an isolated project',{timeout:10000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-search-real-'));try{
  const file=join(dir,'example.txt');await writeFile(file,'first line\nneedle here\n');
  require('reflect-metadata');const URI=require('@theia/core/lib/common/uri').default;
  const {RipgrepSearchInWorkspaceServer}=require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server');
  const logger={debug(){},error(){}},server=new RipgrepSearchInWorkspaceServer(logger,({command,args})=>{const child=spawn(command,args,{stdio:['ignore','pipe','pipe']});return{outputStream:child.stdout,onError:fn=>child.on('error',fn),kill:()=>child.kill()};});server.rgPath=process.env.YNX_TEST_RG || require('@vscode/ripgrep').rgPath;
  const serviceSource=await readFile(require.resolve('@theia/search-in-workspace/lib/browser/search-in-workspace-service'),'utf8');
  const serviceMethods=serviceSource.slice(serviceSource.indexOf('    onResult(searchId, result) {',serviceSource.indexOf('let SearchInWorkspaceService')),serviceSource.indexOf('    async searchWithCallback',serviceSource.indexOf('let SearchInWorkspaceService'))).trim();
  const Service=vm.runInNewContext(`(class {${serviceMethods}})`,{setTimeout});
  const service=Object.assign(new Service(),{pendingSearches:new Map(),pendingOnDones:new Map(),lastKnownSearchId:-1,logger,workspaceService:{opened:true,roots:Promise.resolve([{resource:URI.fromFilePath(dir)}])},searchServer:server});
  service.cancel=id=>server.cancel(id);server.setClient(service);
  const f=fixture(prototype(),file),results=[];let done;const completed=new Promise(resolve=>{done=resolve;});
  f.widget.progressService.showProgress=async()=>({cancel:done});f.widget.searchService=service;f.widget.searchInOpenEditors=()=>({numberOfResults:0,matches:[]});f.widget.appendToResultTree=result=>results.push(result);
  await f.widget.search('needle',{matchCase:true});let timer;try{await Promise.race([completed,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('search did not finish')),5000);})]);}finally{clearTimeout(timer);}
  assert.equal(results.length,1);assert.equal(new URI(results[0].fileUri).path.toString(),file);assert.equal(results[0].matches[0].line,2);assert.equal(results[0].matches[0].character,1);assert.equal(f.widget.cancelIndicator,undefined);
  const disk=join(dir,'other.txt');await writeFile(disk,'needle\nneedle\nneedle\nneedle\n');results.length=0;
  f.widget.editorManager.all=[{editor:{uri:URI.fromFilePath(file)}},{editor:{uri:URI.fromFilePath(file)}}];const opened={root:URI.fromFilePath(dir).toString(),fileUri:URI.fromFilePath(file).toString(),matches:[{line:2,character:1,length:6,lineText:'needle here'}]};f.widget.searchInOpenEditors=()=>({numberOfResults:2,matches:[opened,{...opened,matches:[{...opened.matches[0]}]}]});
  const next=new Promise(resolve=>{done=resolve;});await f.widget.search('needle',{matchCase:true,maxResults:3});let nextTimer;try{await Promise.race([next,new Promise((_,reject)=>{nextTimer=setTimeout(()=>reject(Error('limited search did not finish')),5000);})]);}finally{clearTimeout(nextTimer);}
  assert.equal(results.reduce((count,result)=>count+result.matches.length,0),3);assert.equal(results.filter(result=>result.fileUri===URI.fromFilePath(file).toString()).length,1);assert.equal(results.filter(result=>result.fileUri===URI.fromFilePath(disk).toString()).length,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
