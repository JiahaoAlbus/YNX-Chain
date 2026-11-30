import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { replaceBatch } = require('../../ynx-workbench/lib/search-replace-transaction');
function fixture() {
  const rows=['a','b'].map(fileUri=>({fileUri,lineText:'old',character:1,length:3}));
  const gate={};gate.started=new Promise(resolve=>gate.entered=resolve);gate.wait=new Promise(resolve=>gate.release=resolve);
  let reads=0,applies=0,saves=0,disposals=0,removed=0;const errors=[];
  const models=new Map(rows.map(row=>[row.fileUri,{getVersionId:()=>1,getValueInRange:()=> 'old'}]));
  const documents=new Map(rows.map(row=>[row.fileUri,{textEditorModel:models.get(row.fileUri),dirty:false}]));for(const row of rows)row.parent={children:[row]};
  const widget={resultTree:new Map(rows.map(row=>[row.fileUri,row])),searchTerm:'old',_replaceTerm:'new',
    confirmReplaceAll:async()=>true,findEndCharacterPosition:()=>({line:0,character:3}),removeNode(){removed++;},
    ynxSearchMessages:{error:message=>{errors.push(message);}},
    ynxSearchWorkspace:{textModelService:{async createModelReference(uri){if(++reads===1){gate.entered();await gate.wait;}return {object:documents.get(uri),dispose(){disposals++;}};}},
      async applyBulkEdit(){applies++;for(const document of documents.values())document.dirty=true;return {isApplied:true};},async saveAll(){saves++;for(const document of documents.values())document.dirty=false;}},
  };
  const deps={isFile:()=>false,isLine:row=>!!row.fileUri,range:()=>({}),uri:value=>value,edit:(target,text,version)=>({target,text,version}),original(){assert.fail('must use multi-file path');}};
  return {widget,deps,gate,errors,documents,models,counts:()=>({applies,saves,disposals,removed})};
}
for(const field of ['searchTerm','_replaceTerm'])test(`multi-file replacement refuses a changed ${field} while documents open`,async()=>{
 const f=fixture(),pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.widget[field]='different';f.gate.release();await pending;
 assert.equal(f.counts().applies,0);assert.equal(f.counts().saves,0);assert.equal(f.counts().disposals,2);assert.match(f.errors[0],/changed/i);assert.equal(f.widget.ynxReplacing,false);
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
test('a silently unsuccessful model save keeps search results and unsaved replacements',async()=>{
 const f=fixture();f.widget.ynxSearchWorkspace.saveAll=async()=>{f.documents.get('a').dirty=false;};
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.equal(f.counts().applies,1);assert.equal(f.documents.get('b').dirty,true);assert.equal(f.counts().removed,0);assert.match(f.errors[0],/sav/i);
});
test('a document changed during save keeps search results even if the dirty flag is cleared',async()=>{
 const f=fixture();f.widget.ynxSearchWorkspace.saveAll=async()=>{for(const document of f.documents.values())document.dirty=false;f.models.get('b').getVersionId=()=>2;};
 const pending=replaceBatch(f.widget,undefined,f.deps);await f.gate.started;f.gate.release();await pending;
 assert.equal(f.counts().applies,1);assert.equal(f.counts().removed,0);assert.match(f.errors[0],/changed during saving/i);
});
