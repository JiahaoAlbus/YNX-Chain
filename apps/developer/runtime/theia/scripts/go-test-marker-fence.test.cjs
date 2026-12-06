'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{createRequire}=require('node:module');
const source=path.resolve(__dirname,'../../../../..');const load=createRequire(path.join(source,'apps/developer/runtime/theia/package.json'));load('reflect-metadata');
const {TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),URI=load('@theia/core/lib/common/uri').default;
const {FileChangesEvent}=load('@theia/filesystem/lib/common/files');
const {install}=require('../../ynx-workbench/lib/go-test-marker-fence.cjs');
function fixture(){
 const watcher=new TaskWatcher(),changed=new Emitter(),edits=new Emitter(),fileChanges=new Emitter(),root=URI.fromFilePath('/tmp/original'),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:workspace.workspace.resource}],onWorkspaceChanged:changed.event};
 const data=[],manager={findMarkers:({owner})=>data.filter(item=>item.owner===owner),setMarkers(uri,owner,markers){for(let i=data.length-1;i>=0;i--)if(data[i].uri===uri.toString()&&data[i].owner===owner)data.splice(i,1);for(const marker of markers)data.push({uri:uri.toString(),owner,data:marker});}};
 const other=[],notices=[],documents={onDidChangeTextDocument:edits.event,getTextDocument:()=>undefined};watcher.onOutputProcessed(e=>other.push(e));const dispose=install(watcher,workspace,manager,URI,documents,{onDidFilesChange:fileChanges.event},{onAmbiguous:()=>notices.push('unknown'),onResolved:()=>notices.push('resolved')});const client=watcher.getTaskClient(),ctx=root.toString();
 const config=id=>({type:'ynx-go',stage:'test',target:'.',_scope:ctx,runId:'run-'+id}),created=id=>client.onTaskCreated({taskId:id,ctx,config:config(id)});
 const marker=(id,file='test.go')=>client.onDidProcessTaskOutput({taskId:id,ctx,config:config(id),problems:[{resource:URI.fromFilePath('/tmp/original/'+file),description:{owner:'ynx-go-test:run',applyTo:0},marker:{message:'broken'}}]});
 return {workspace,root,changed,edits,fileChanges,data,other,notices,dispose,created,marker,client,documents};
}
test('owned marker follows real TaskWatcher and is invalidated by switching away and back',()=>{const f=fixture();f.created(1);f.workspace.workspace={resource:URI.fromFilePath('/tmp/other')};f.changed.fire();f.workspace.workspace={resource:f.root};f.changed.fire();f.marker(1);assert.equal(f.data.length,0);assert.equal(f.other.length,0);f.dispose();});
test('compiler markers require the original project and package owner',()=>{
 const f=fixture(),ctx=f.root.toString(),owner='ynx-go:'+JSON.stringify([ctx,'pkg']);
 const config={type:'ynx-go',stage:'build',target:'pkg',_scope:ctx,runId:'run'};f.client.onTaskCreated({taskId:7,ctx,config});
 const output=actual=>f.client.onDidProcessTaskOutput({taskId:7,ctx,config,problems:[{resource:URI.fromFilePath('/tmp/original/pkg/main.go'),description:{owner:actual,applyTo:0},marker:{message:'compile failure'}}]});
 output('ynx-go:'+JSON.stringify([ctx,'other']));assert.equal(f.data.length,0);output(owner);assert.equal(f.data.length,1);assert.equal(f.data[0].owner,owner);
 f.workspace.workspace={resource:URI.fromFilePath('/tmp/other')};f.changed.fire();assert.equal(f.data.length,0);output(owner);assert.equal(f.data.length,0);f.dispose();
});
test('newer compiler task suppresses late diagnostics only for its own package',()=>{
 const f=fixture(),ctx=f.root.toString(),config=(id,target)=>({type:'ynx-go',stage:'build',target,_scope:ctx,runId:'run-'+id}),create=(id,target)=>f.client.onTaskCreated({taskId:id,ctx,config:config(id,target)});
 const output=(id,target,message)=>f.client.onDidProcessTaskOutput({taskId:id,ctx,config:config(id,target),problems:[{resource:URI.fromFilePath('/tmp/original/'+target+'/main.go'),description:{owner:'ynx-go:'+JSON.stringify([ctx,target]),applyTo:0},marker:{message}}]});
 create(1,'first');create(2,'second');create(3,'first');output(1,'first','old');output(2,'second','other');output(3,'first','new');
 assert.deepEqual(f.data.map(value=>value.data.message),['other','new']);f.dispose();
});
test('a reused numeric task id cannot adopt the previous Go compiler result',()=>{
 const f=fixture(),ctx=f.root.toString(),owner='ynx-go:'+JSON.stringify([ctx,'pkg']);
 const config=runId=>({type:'ynx-go',stage:'build',target:'pkg',_scope:ctx,runId});
 f.client.onTaskCreated({taskId:7,ctx,config:config('old-run')});f.client.onTaskExit({taskId:7,ctx,config:config('old-run')});f.client.onTaskCreated({taskId:7,ctx,config:config('new-run')});
 const output=(runId,message)=>f.client.onDidProcessTaskOutput({taskId:7,ctx,config:config(runId),problems:[{resource:URI.fromFilePath('/tmp/original/pkg/main.go'),description:{owner,applyTo:0},marker:{message}}]});
 output('old-run','stale');output(undefined,'unknown');f.client.onTaskExit({taskId:7,ctx,config:config('old-run')});output('new-run','current');assert.deepEqual(f.data.map(value=>value.data.message),['current']);f.dispose();
});
test('a reused numeric task id cannot adopt the previous Go test result',()=>{
 const f=fixture(),ctx=f.root.toString(),config=runId=>({type:'ynx-go',stage:'test',target:'pkg',_scope:ctx,runId});
 f.client.onTaskCreated({taskId:7,ctx,config:config('old-run')});f.client.onTaskExit({taskId:7,ctx,config:config('old-run')});f.client.onTaskCreated({taskId:7,ctx,config:config('new-run')});
 const output=(runId,message)=>f.client.onDidProcessTaskOutput({taskId:7,ctx,config:config(runId),problems:[{resource:URI.fromFilePath('/tmp/original/pkg/main_test.go'),description:{owner:'ynx-go-test:'+runId,applyTo:0},marker:{message}}]});
 output('old-run','stale');output(undefined,'unknown');output('new-run','current');assert.deepEqual(f.data.map(value=>value.data.message),['current']);f.dispose();
});
test('conflicting live task identities remain unconfirmed and do not publish diagnostics',()=>{
 const f=fixture(),ctx=f.root.toString(),config=runId=>({type:'ynx-go',stage:'build',target:'pkg',_scope:ctx,runId}),owner='ynx-go:'+JSON.stringify([ctx,'pkg']);
 f.client.onTaskCreated({taskId:7,ctx,config:config('old')});f.client.onTaskExit({taskId:7,ctx});for(const runId of ['new','old'])f.client.onTaskCreated({taskId:7,ctx,config:config(runId)});
 for(const runId of ['old','new'])f.client.onDidProcessTaskOutput({taskId:7,ctx,config:config(runId),problems:[{resource:URI.fromFilePath('/tmp/original/pkg/main.go'),description:{owner,applyTo:0},marker:{message:runId}}]});
 assert.deepEqual(f.data,[]);assert.deepEqual(f.notices,['unknown']);f.dispose();
});
test('conflicting task id is reusable only after every original identity exits',()=>{
 const f=fixture(),ctx=f.root.toString(),config=runId=>({type:'ynx-go',stage:'build',target:'pkg',_scope:ctx,runId}),create=runId=>f.client.onTaskCreated({taskId:7,ctx,config:config(runId)}),owner='ynx-go:'+JSON.stringify([ctx,'pkg']);
 const output=runId=>f.client.onDidProcessTaskOutput({taskId:7,ctx,config:config(runId),problems:[{resource:URI.fromFilePath('/tmp/original/pkg/main.go'),description:{owner,applyTo:0},marker:{message:runId}}]});
 create('old');create('other');f.client.onTaskExit({taskId:7,ctx,config:config('old'),code:0});f.client.onTaskExit({taskId:7,ctx,config:config('other')});output('other');assert.equal(f.data.length,0);
 f.client.onTaskExit({taskId:7,ctx,config:config('other'),signal:'SIGTERM'});create('new');create('old');output('new');assert.deepEqual(f.data.map(value=>value.data.message),['new']);assert.deepEqual(f.notices,['unknown','resolved']);f.dispose();
});
test('owned current task adds its marker without forwarding it twice',()=>{const f=fixture();f.created(1);f.marker(1);assert.equal(f.data.length,1);assert.equal(f.other.length,0);f.dispose();});
test('unrelated task output keeps its original watcher route',()=>{const f=fixture();const event={taskId:7,problems:[{description:{owner:'other-extension'},marker:{message:'untouched'}}]};f.client.onDidProcessTaskOutput(event);assert.deepEqual(f.other,[event]);assert.equal(f.data.length,0);f.dispose();});
test('mixed diagnostics keep Go ownership checks and forward other matchers',()=>{
 const f=fixture(),ctx=f.root.toString(),config={type:'ynx-go',stage:'build',target:'pkg',_scope:ctx,runId:'run'};
 f.client.onTaskCreated({taskId:7,ctx,config});const owned={resource:URI.fromFilePath('/tmp/original/pkg/main.go'),description:{owner:'ynx-go:'+JSON.stringify([ctx,'pkg']),applyTo:0},marker:{message:'go'}},foreign={description:{owner:'other-extension'},marker:{message:'other'}};
 f.client.onDidProcessTaskOutput({taskId:7,ctx,config,problems:[owned,foreign]});assert.equal(f.data.length,1);assert.equal(f.data[0].data.message,'go');assert.equal(f.other.length,1);assert.deepEqual(f.other[0].problems,[foreign]);
 f.workspace.workspace={resource:URI.fromFilePath('/tmp/other')};f.changed.fire();f.client.onDidProcessTaskOutput({taskId:7,ctx,config,problems:[owned,foreign]});assert.equal(f.data.length,0);assert.equal(f.other.length,2);assert.deepEqual(f.other[1].problems,[foreign]);f.dispose();
});
test('a duplicate task creation cannot erase observed source edits',()=>{
 const f=fixture();f.created(1);f.edits.fire({model:{uri:URI.fromFilePath('/tmp/original/test.go').toString()}});f.created(1);f.marker(1);assert.equal(f.data.length,0);f.dispose();
});
test('a duplicate old task creation cannot supersede a newer compiler task',()=>{
 const f=fixture(),ctx=f.root.toString(),config=id=>({type:'ynx-go',stage:'build',target:'pkg',_scope:ctx,runId:'run-'+id}),create=id=>f.client.onTaskCreated({taskId:id,ctx,config:config(id)});
 create(1);create(2);create(1);const owner='ynx-go:'+JSON.stringify([ctx,'pkg']);f.client.onDidProcessTaskOutput({taskId:1,ctx,config:config(1),problems:[{resource:URI.fromFilePath('/tmp/original/pkg/main.go'),description:{owner,applyTo:0},marker:{message:'old'}}]});assert.equal(f.data.length,0);f.dispose();
});
test('a retired task creation cannot replace a new task reusing its numeric id',()=>{
 const f=fixture(),ctx=f.root.toString(),config=runId=>({type:'ynx-go',stage:'build',target:'pkg',_scope:ctx,runId}),create=runId=>f.client.onTaskCreated({taskId:7,ctx,config:config(runId)}),owner='ynx-go:'+JSON.stringify([ctx,'pkg']);
 create('old');f.client.onTaskExit({taskId:7,ctx,config:config('old')});create('new');create('old');f.client.onDidProcessTaskOutput({taskId:7,ctx,config:config('new'),problems:[{resource:URI.fromFilePath('/tmp/original/pkg/main.go'),description:{owner,applyTo:0},marker:{message:'new'}}]});
 assert.deepEqual(f.data.map(value=>value.data.message),['new']);f.dispose();
});
test('retired task identity survives switching away and back to the project',()=>{
 const f=fixture(),ctx=f.root.toString(),config=runId=>({type:'ynx-go',stage:'build',target:'pkg',_scope:ctx,runId}),create=runId=>f.client.onTaskCreated({taskId:7,ctx,config:config(runId)}),owner='ynx-go:'+JSON.stringify([ctx,'pkg']);
 create('old');f.client.onTaskExit({taskId:7,ctx,config:config('old')});f.workspace.workspace={resource:URI.fromFilePath('/tmp/other')};f.changed.fire();f.workspace.workspace={resource:f.root};f.changed.fire();create('new');create('old');
 f.client.onDidProcessTaskOutput({taskId:7,ctx,config:config('new'),problems:[{resource:URI.fromFilePath('/tmp/original/pkg/main.go'),description:{owner,applyTo:0},marker:{message:'new'}}]});assert.deepEqual(f.data.map(value=>value.data.message),['new']);f.dispose();
});
test('editing a source during the original task suppresses its late marker but not another file',()=>{const f=fixture();f.created(1);f.edits.fire({model:{uri:URI.fromFilePath('/tmp/original/test.go').toString()}});f.marker(1);f.marker(1,'other.go');assert.equal(f.data.length,1);assert.equal(f.data[0].uri,URI.fromFilePath('/tmp/original/other.go').toString());f.dispose();});
test('editing a source removes its already displayed Go test marker',()=>{const f=fixture();f.created(1);f.marker(1);assert.equal(f.data.length,1);f.edits.fire({model:{uri:URI.fromFilePath('/tmp/original/test.go').toString()}});assert.equal(f.data.length,0);f.dispose();});
test('an already dirty editor is not assigned a disk-test marker',()=>{const f=fixture();f.documents.getTextDocument=uri=>uri===URI.fromFilePath('/tmp/original/test.go').toString()?{dirty:true}:undefined;f.created(1);f.marker(1);assert.equal(f.data.length,0);f.dispose();});
test('disposed editor fence no longer removes existing markers',()=>{const f=fixture();f.created(1);f.marker(1);f.dispose();f.edits.fire({model:{uri:URI.fromFilePath('/tmp/original/test.go').toString()}});assert.equal(f.data.length,1);});
test('project file update retains later locations with an explicit verification notice',()=>{const f=fixture();f.created(1);f.fileChanges.fire(new FileChangesEvent([{type:0,resource:URI.fromFilePath('/tmp/original/test.go')}]));f.marker(1);f.marker(1,'other.go');assert.equal(f.data.length,2);for(const item of f.data)assert.match(item.data.message,/file change.*verify/i);f.dispose();});
test('external directory deletion marks descendant locations unverified',()=>{const f=fixture();f.created(1);f.marker(1,'sub/test.go');assert.equal(f.data.length,1);f.fileChanges.fire(new FileChangesEvent([{type:2,resource:URI.fromFilePath('/tmp/original/sub')}]));assert.equal(f.data.length,1);assert.match(f.data[0].data.message,/file change.*verify/i);f.dispose();});
test('a project update labels existing locations once and preserves them',()=>{const f=fixture();f.created(1);f.marker(1);f.marker(1,'other.go');const event=new FileChangesEvent([{type:0,resource:URI.fromFilePath('/tmp/original/test.go')}]);f.fileChanges.fire(event);f.fileChanges.fire(event);assert.equal(f.data.length,2);for(const item of f.data)assert.equal((item.data.message.match(/file change/gi)||[]).length,1);f.dispose();});
test('changes outside the project do not relabel its test markers',()=>{const f=fixture();f.created(1);f.marker(1);f.edits.fire({model:{uri:URI.fromFilePath('/tmp/unrelated/other.txt').toString()}});f.fileChanges.fire(new FileChangesEvent([{type:0,resource:URI.fromFilePath('/tmp/unrelated/other.go')}]));assert.equal(f.data.length,1);assert.equal(f.data[0].data.message,'broken');f.dispose();});
test('editing a real hard-link alias warns that the project test location may be stale',async t=>{
 const fs=require('node:fs/promises'),os=require('node:os'),root=await fs.mkdtemp(path.join(os.tmpdir(),'ynx-marker-alias-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const file=path.join(root,'test.go'),alias=path.join(root,'notes.txt');await fs.writeFile(file,'old');await fs.link(file,alias);assert.equal((await fs.stat(file)).ino,(await fs.stat(alias)).ino);
 const watcher=new TaskWatcher(),changed=new Emitter(),edits=new Emitter(),disk=new Emitter(),rootUri=URI.fromFilePath(root),workspace={workspace:{resource:rootUri},tryGetRoots:()=>[{resource:rootUri}],onWorkspaceChanged:changed.event},data=[];
 const manager={findMarkers:({owner})=>data.filter(item=>item.owner===owner),setMarkers(uri,owner,rows){for(let i=data.length-1;i>=0;i--)if(data[i].uri===uri.toString()&&data[i].owner===owner)data.splice(i,1);for(const row of rows)data.push({uri:uri.toString(),owner,data:row});}};
 const dispose=install(watcher,workspace,manager,URI,{onDidChangeTextDocument:edits.event},{onDidFilesChange:disk.event});t.after(dispose);const client=watcher.getTaskClient(),ctx=rootUri.toString();
 const config={type:'ynx-go',stage:'test',target:'.',_scope:ctx,runId:'run-1'};client.onTaskCreated({taskId:1,ctx,config});client.onDidProcessTaskOutput({taskId:1,ctx,config,problems:[{resource:URI.fromFilePath(file),description:{owner:'ynx-go-test:run',applyTo:0},marker:{message:'old failure'}}]});
 await fs.writeFile(alias,'new');edits.fire({model:{uri:URI.fromFilePath(alias).toString()}});assert.equal(await fs.readFile(file,'utf8'),'new');assert.equal(data.length,1);assert.match(data[0].data.message,/verify/i);
 client.onDidProcessTaskOutput({taskId:1,ctx,config,problems:[{resource:URI.fromFilePath(file),description:{owner:'ynx-go-test:run',applyTo:0},marker:{message:'late failure'}}]});assert.equal(data.length,2);assert.match(data[1].data.message,/verify.*late failure/i);
});
