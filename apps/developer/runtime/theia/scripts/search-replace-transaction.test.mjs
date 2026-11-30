import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { replaceBatch } = require('../../ynx-workbench/lib/search-replace-transaction');
function fixture() {
  const rows=['a','b'].map(fileUri=>({fileUri,lineText:'old',character:1,length:3}));
  const gate={};gate.started=new Promise(resolve=>gate.entered=resolve);gate.wait=new Promise(resolve=>gate.release=resolve);
  let reads=0,applies=0,saves=0,disposals=0;const errors=[];
  const models=new Map(rows.map(row=>[row.fileUri,{getVersionId:()=>1,getValueInRange:()=> 'old'}]));
  const widget={resultTree:new Map(rows.map(row=>[row.fileUri,row])),searchTerm:'old',_replaceTerm:'new',
    confirmReplaceAll:async()=>true,findEndCharacterPosition:()=>({line:0,character:3}),removeNode(){},
    ynxSearchMessages:{error:message=>{errors.push(message);}},
    ynxSearchWorkspace:{textModelService:{async createModelReference(uri){if(++reads===1){gate.entered();await gate.wait;}return {object:{textEditorModel:models.get(uri)},dispose(){disposals++;}};}},
      async applyBulkEdit(){applies++;return {isApplied:true};},async saveAll(){saves++;}},
  };
  const deps={isFile:()=>false,isLine:row=>!!row.fileUri,range:()=>({}),uri:value=>value,edit:(target,text,version)=>({target,text,version}),original(){assert.fail('must use multi-file path');}};
  return {widget,deps,gate,errors,counts:()=>({applies,saves,disposals})};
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
 assert.deepEqual(f.counts(),{applies:1,saves:1,disposals:2});assert.deepEqual(f.errors,[]);
});
