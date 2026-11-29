import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
await import('./python-terminal-test-fixture.mjs');
const require=createRequire(import.meta.url);
const {EditorWidget}=require('@theia/editor/lib/browser/editor-widget');
const {DraftRecoveryContribution}=require('../../ynx-workbench/lib/draft-recovery');
const {Emitter}=require('@theia/core/lib/common/event');

test('real Theia EditorWidget captures dirty text before releasing its model',async()=>{
 let modelDisposed=false;const writes=[],events=new Emitter();
 const document={dirty:true,version:1,getText(){if(modelDisposed)throw Error('editor model has been released');return 'unsaved changes';},onContentChanged:events.event,onDirtyChanged:events.event};
 const resource={toString:()=> 'file:///project/source.cpp'};
 const editor={node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:events.event,onFocusChanged:events.event,onDidChangeReadOnly:events.event,dispose(){modelDisposed=true;}};
 const widget=new EditorWidget(editor,{}),contribution=new DraftRecoveryContribution({all:[widget]},{async getBaseline(){return{hash:null};},async upsert(entry){writes.push(entry.text);return{generation:1};}},{warn(){}},{});
 contribution.track(widget);widget.dispose();await contribution.serial;
 assert.equal(modelDisposed,true);assert.equal(contribution.errors.size,0);assert.deepEqual(writes,['unsaved changes']);
});
test('two real editor views capture the final shared draft exactly once',async()=>{
 let references=2,disposed=false;const writes=[],events=new Emitter();
 const document={dirty:true,version:1,text:'first',getText(){if(disposed)throw Error('model released');return this.text;},onContentChanged:events.event,onDirtyChanged:events.event};
 const resource={toString:()=> 'file:///project/shared.cpp'};
 const make=()=>new EditorWidget({node:globalThis.document.createElement('div'),document,isReadonly:false,getResourceUri:()=>resource,onSelectionChanged:events.event,onFocusChanged:events.event,onDidChangeReadOnly:events.event,dispose(){if(!--references)disposed=true;}},{});
 const first=make(),second=make(),contribution=new DraftRecoveryContribution({all:[first,second]},{async getBaseline(){return{hash:null};},async upsert(entry){writes.push(entry.text);return{generation:1};}},{warn(){}},{});
 contribution.track(first);contribution.track(second);first.dispose();assert.equal(disposed,false);assert.deepEqual(writes,[]);
 document.text='final';document.version++;second.dispose();await contribution.serial;
 assert.equal(disposed,true);assert.equal(contribution.errors.size,0);assert.deepEqual(writes,['final']);
});
