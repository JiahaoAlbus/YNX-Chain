import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('load more appends the next page and ignores a stale workspace',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function loadMore\(\).*$/m);assert.ok(match);
 const context={token:'PUBLIC',account:'PUBLIC'},state={view:'files',parentId:'',objects:[{id:'one'}]},button={disabled:false,hidden:false},search={value:''},messages=[];let release,entered,mode='first';
 const started=new Promise(resolve=>{entered=resolve}),pending=new Promise(resolve=>{release=resolve});
 const api=async path=>{assert.match(path,/cursor=cursor1/);if(mode==='stale'){entered();await pending;}return {items:[{id:'two'}],nextCursor:''};};
 const page={context,generation:1,scope:{view:'files',parentId:'',query:''},cursor:'cursor1',query:'limit=200',seen:new Set()};
 const create=Function('state','$','api','workspaceCurrent','render','status','initial',`let workspacePage=initial,workspaceLoadGeneration=1;return {loadMore:(${match[0]}),setPage:p=>{workspacePage=p}}`);
 const app=create(state,q=>q==='#load-more'?button:search,api,()=>true,()=>{},m=>messages.push(m),page);
 await app.loadMore();assert.deepEqual(state.objects.map(x=>x.id),['one','two']);assert.equal(button.hidden,true);assert.equal(button.disabled,false);
 state.objects=[{id:'one'}];button.hidden=false;page.cursor='cursor1';mode='stale';const running=app.loadMore();await started;app.setPage(null);release();await running;
 assert.deepEqual(state.objects.map(x=>x.id),['one']);
});

test('an old page completion cannot unlock the new page request',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),line=source.match(/^async function loadMore\(\).*$/m)?.[0];assert.ok(line);
 const context={token:'PUBLIC',account:'PUBLIC'},state={view:'files',parentId:'',objects:[{id:'one'}]},button={disabled:false,hidden:false},search={value:''};let oldRelease,newRelease,oldStart,newStart;
 const oldEntered=new Promise(r=>oldStart=r),newEntered=new Promise(r=>newStart=r),oldWait=new Promise(r=>oldRelease=r),newWait=new Promise(r=>newRelease=r);
 const api=async(path)=>{if(path.includes('cursor=old')){oldStart();await oldWait;return {items:[{id:'old-next'}]}}newStart();await newWait;return {items:[{id:'new-next'}]}};
 const page=cursor=>({context,generation:1,scope:{view:'files',parentId:'',query:''},cursor,query:'limit=2'});
 const app=Function('state','$','api','workspaceCurrent','render','status','initial',`let workspacePage=initial,workspaceLoadGeneration=1;return {loadMore:(${line}),setPage:p=>{workspacePage=p}}`)(state,q=>q==='#load-more'?button:search,api,()=>true,()=>{},()=>{},page('old'));
 const old=app.loadMore();await oldEntered;app.setPage(page('new'));button.disabled=false;const current=app.loadMore();await newEntered;assert.equal(button.disabled,true);oldRelease();await old;assert.equal(button.disabled,true);newRelease();await current;assert.equal(button.disabled,false);assert.equal(state.objects.at(-1).id,'new-next');
});

test('folder navigation returns to the actual parent and clears stale selection',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),enter=source.match(/^function enterFolder\(o\).*$/m),leave=source.match(/^function leaveFolder\(\).*$/m);assert.ok(enter&&leave);
 const state={view:'recent',parentId:'',folderPath:[],selected:new Set(['old']),current:{id:'old'}},details={hidden:false},title={textContent:''};let loads=0;
 const make=Function('state','$','$$','load','render',`return {enter:(${enter[0]}),leave:(${leave[0]})}`),app=make(state,q=>q==='#details'?details:title,()=>[],()=>loads++,()=>{});
 app.enter({id:'parent',kind:'folder',name:'Parent'});app.enter({id:'child',kind:'folder',name:'Child'});
 assert.equal(state.view,'files');assert.equal(state.parentId,'child');assert.equal(state.selected.size,0);assert.equal(details.hidden,true);
 app.leave();assert.equal(state.parentId,'parent');app.leave();assert.equal(state.parentId,'');assert.equal(state.folderPath.length,0);assert.equal(loads,4);
});

test('entering a search result clears the old query before loading its children',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),line=source.match(/^function enterFolder\(o\).*$/m)?.[0];assert.ok(line);
 const state={view:'files',parentId:'',folderPath:[],selected:new Set(),current:null},search={value:'PUBLIC projects'},details={hidden:false},title={textContent:''};let queryAtLoad;
 const enter=Function('state','$','$$','load',`return (${line})`)(state,q=>q==='#search'?search:q==='#details'?details:title,()=>[],()=>{queryAtLoad=search.value});
 enter({id:'PUBLIC_FOLDER',kind:'folder',name:'PUBLIC projects'});assert.equal(state.parentId,'PUBLIC_FOLDER');assert.equal(queryAtLoad,'');
});

test('duplicate across live pages discards the partial listing and asks for refresh',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function loadMore\(\).*$/m);assert.ok(match);
 const context={token:'PUBLIC',account:'PUBLIC'},state={view:'files',parentId:'',objects:[{id:'one'}],selected:new Set(['one']),current:{id:'one'}},button={disabled:false,hidden:false},search={value:''},messages=[];
 const page={context,generation:1,scope:{view:'files',parentId:'',query:''},cursor:'one',query:'limit=200'};
 const make=Function('state','$','api','workspaceCurrent','render','status','initial',`let workspacePage=initial,workspaceLoadGeneration=1;return {loadMore:(${match[0]})}`);
 const app=make(state,q=>q==='#load-more'?button:search,async()=>({items:[{id:'two'},{id:'one'}],nextCursor:''}),()=>true,()=>{},(m,e)=>messages.push({m,e}),page);
 await app.loadMore();
 assert.deepEqual(state.objects,[]);assert.equal(state.selected.size,0);assert.equal(state.current,null);assert.equal(button.hidden,true);
 assert.match(messages.at(-1)?.m??'',/refresh/i);assert.equal(messages.at(-1)?.e,true);
});
