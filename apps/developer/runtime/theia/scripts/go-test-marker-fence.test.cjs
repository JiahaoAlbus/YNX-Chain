'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{createRequire}=require('node:module');
const source=path.resolve(__dirname,'../../../../..');const load=createRequire(path.join(source,'apps/developer/runtime/theia/package.json'));load('reflect-metadata');
const {TaskWatcher}=load('@theia/task/lib/common/task-watcher'),{Emitter}=load('@theia/core/lib/common/event'),URI=load('@theia/core/lib/common/uri').default;
const {install}=require('../../ynx-workbench/lib/go-test-marker-fence.cjs');
function fixture(){
 const watcher=new TaskWatcher(),changed=new Emitter(),edits=new Emitter(),root=URI.fromFilePath('/tmp/original'),workspace={workspace:{resource:root},tryGetRoots:()=>[{resource:workspace.workspace.resource}],onWorkspaceChanged:changed.event};
 const data=[],manager={findMarkers:({owner})=>data.filter(item=>item.owner===owner),setMarkers(uri,owner,markers){for(let i=data.length-1;i>=0;i--)if(data[i].uri===uri.toString()&&data[i].owner===owner)data.splice(i,1);for(const marker of markers)data.push({uri:uri.toString(),owner,data:marker});}};
 const other=[],documents={onDidChangeTextDocument:edits.event,getTextDocument:()=>undefined};watcher.onOutputProcessed(e=>other.push(e));const dispose=install(watcher,workspace,manager,URI,documents);const client=watcher.getTaskClient(),ctx=root.toString();
 const created=id=>client.onTaskCreated({taskId:id,ctx,config:{type:'ynx-go',stage:'test',_scope:ctx}});
 const marker=(id,file='test.go')=>client.onDidProcessTaskOutput({taskId:id,ctx,problems:[{resource:URI.fromFilePath('/tmp/original/'+file),description:{owner:'ynx-go-test:run',applyTo:0},marker:{message:'broken'}}]});
 return {workspace,root,changed,edits,data,other,dispose,created,marker,client,documents};
}
test('owned marker follows real TaskWatcher and is invalidated by switching away and back',()=>{const f=fixture();f.created(1);f.workspace.workspace={resource:URI.fromFilePath('/tmp/other')};f.changed.fire();f.workspace.workspace={resource:f.root};f.changed.fire();f.marker(1);assert.equal(f.data.length,0);assert.equal(f.other.length,0);f.dispose();});
test('owned current task adds its marker without forwarding it twice',()=>{const f=fixture();f.created(1);f.marker(1);assert.equal(f.data.length,1);assert.equal(f.other.length,0);f.dispose();});
test('unrelated task output keeps its original watcher route',()=>{const f=fixture();const event={taskId:7,problems:[{description:{owner:'other-extension'},marker:{message:'untouched'}}]};f.client.onDidProcessTaskOutput(event);assert.deepEqual(f.other,[event]);assert.equal(f.data.length,0);f.dispose();});
test('editing a source during the original task suppresses its late marker but not another file',()=>{const f=fixture();f.created(1);f.edits.fire({model:{uri:URI.fromFilePath('/tmp/original/test.go').toString()}});f.marker(1);f.marker(1,'other.go');assert.equal(f.data.length,1);assert.equal(f.data[0].uri,URI.fromFilePath('/tmp/original/other.go').toString());f.dispose();});
test('editing a source removes its already displayed Go test marker',()=>{const f=fixture();f.created(1);f.marker(1);assert.equal(f.data.length,1);f.edits.fire({model:{uri:URI.fromFilePath('/tmp/original/test.go').toString()}});assert.equal(f.data.length,0);f.dispose();});
test('an already dirty editor is not assigned a disk-test marker',()=>{const f=fixture();f.documents.getTextDocument=uri=>uri===URI.fromFilePath('/tmp/original/test.go').toString()?{dirty:true}:undefined;f.created(1);f.marker(1);assert.equal(f.data.length,0);f.dispose();});
test('disposed editor fence no longer removes existing markers',()=>{const f=fixture();f.created(1);f.marker(1);f.dispose();f.edits.fire({model:{uri:URI.fromFilePath('/tmp/original/test.go').toString()}});assert.equal(f.data.length,1);});
