import test from "node:test";
import assert from "node:assert/strict";
import {readPickedFile} from "./picked-file-read.ts";

function sample(bytes:Uint8Array,options:{short?:number;zero?:boolean;wrongOffset?:boolean;oversized?:boolean;changed?:boolean;pickerSize?:number}={}){
  const state={offset:0,closed:false,reads:0,stats:0,max:0};
  const handle={get offset(){return state.offset},get size(){return bytes.length},readBytes(length:number){state.reads++;state.max=Math.max(state.max,length);if(options.zero)return new Uint8Array();if(options.oversized)return new Uint8Array(length+1);const count=Math.min(options.short??length,length,bytes.length-state.offset),out=bytes.slice(state.offset,state.offset+count);state.offset+=options.wrongOffset?0:count;return out},close(){state.closed=true}};
  return {state,port:{stat:async()=>({exists:true,isDirectory:false,size:bytes.length,modificationTime:options.changed&&++state.stats>1?2:1}),open:()=>handle,yield:async()=>{}}};
}
test('preview bound rejects oversized original records before opening or allocating file content',async()=>{const {state,port}=sample(new Uint8Array(131073));await assert.rejects(readPickedFile('file:///PUBLIC',undefined,port,()=>true,131072));assert.equal(state.reads,0);assert.equal(state.closed,false)});
test('preview bound accepts its exact limit and rejects invalid caller limits',async()=>{const bytes=new Uint8Array(131072),{state,port}=sample(bytes);assert.equal((await readPickedFile('file:///PUBLIC',undefined,port,()=>true,131072)).length,Math.ceil(bytes.length/3)*4);assert.equal(state.closed,true);for(const max of [-1,8388609,1.5,NaN]){const f=sample(new Uint8Array(1));await assert.rejects(readPickedFile('file:///PUBLIC',undefined,f.port,()=>true,max));assert.equal(f.state.reads,0)}});
test("picked file uses one read-only handle and continues legal short reads",async()=>{
  const bytes=Uint8Array.from([1,2,3,4,5]),{state,port}=sample(bytes,{short:2});assert.equal(await readPickedFile('file:///PUBLIC',bytes.length,port,()=>true),Buffer.from(bytes).toString('base64'));assert.equal(state.reads,3);assert.equal(state.closed,true);
});
test("picked file rejects mismatch, oversized bytes, late changes, zero progress and bad offsets",async()=>{
  for(const mode of ['picker','big','changed','zero','wrongOffset','oversized','cancel']){const bytes=new Uint8Array(mode==='big'?8388609:3),{state,port}=sample(bytes,{changed:mode==='changed',zero:mode==='zero',wrongOffset:mode==='wrongOffset',oversized:mode==='oversized',short:mode==='cancel'?1:undefined});let current=true;if(mode==='cancel')port.yield=async()=>{current=false};await assert.rejects(readPickedFile('file:///PUBLIC',mode==='picker'?4:undefined,port,()=>current));if(['picker','big'].includes(mode))assert.equal(state.reads,0);else assert.equal(state.closed,true)}
});
test("empty picked file closes its handle without reading",async()=>{
  const {state,port}=sample(new Uint8Array());assert.equal(await readPickedFile('file:///EMPTY',0,port,()=>true),'');assert.equal(state.reads,0);assert.equal(state.closed,true);
});
test("rejects unavailable metadata and unsupported URI before opening",async()=>{
  const {state,port}=sample(new Uint8Array([1]));await assert.rejects(readPickedFile('content://PUBLIC',1,port,()=>true));const invalid={...port,stat:async()=>({exists:true,isDirectory:false,size:1})};await assert.rejects(readPickedFile('file:///PUBLIC',1,invalid,()=>true));assert.equal(state.reads,0);assert.equal(state.closed,false);
});
test("8 MiB file is read in bounded chunks from one handle",async()=>{
  const bytes=new Uint8Array(8388608),{state,port}=sample(bytes);const result=await readPickedFile('file:///PUBLIC',bytes.length,port,()=>true);assert.equal(result.length,11184812);assert.equal(state.max,65536);assert.equal(state.reads,128);assert.equal(state.closed,true);
});
