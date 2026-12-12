import assert from "node:assert/strict";
import test from "node:test";
import {cancellationTarget,GenerationJournal,observationCurrent} from "./generationJournal";

const original={owner:"a".repeat(64),conversationId:"conv-original",generationId:"gen-original"};
function fixture(){let data:string|null=null;const storage={get:async()=>data,set:async(value:string)=>{data=value}};return {storage,get data(){return data},set data(value:string|null){data=value}}}

test("original locator survives recreation, blocks duplicates and stores no prompt or token",async()=>{
 const disk=fixture(),first=new GenerationJournal(disk.storage);
 await first.reserve(original);
 assert.deepEqual(await new GenerationJournal(disk.storage).find(original.conversationId),original);
 await assert.rejects(first.reserve({...original,generationId:"new-id"}),/ORIGINAL_GENERATION_UNCONFIRMED/);
 assert.equal(disk.data?.includes("secret prompt"),false);
 assert.equal(disk.data?.includes("bearer token"),false);
});

test("competing claims allow only one original and mismatched completion cannot clear it",async()=>{
 const disk=fixture(),journal=new GenerationJournal(disk.storage);
 const results=await Promise.allSettled([journal.reserve(original),journal.reserve({...original,generationId:"new-id"})]);
 assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
 await assert.rejects(journal.resolve({...original,owner:"b".repeat(64)}),/CONFLICT/);
 assert.deepEqual(await journal.find(original.conversationId),original);
 await journal.resolve(original);
 assert.equal(await journal.find(original.conversationId),null);
});

test("unreadable storage and a write that persisted before failing remain fail-closed",async()=>{
 const disk=fixture();disk.data="broken";const journal=new GenerationJournal(disk.storage);
 await assert.rejects(journal.reserve(original),/UNREADABLE/);
 disk.data=null;
 const uncertain=new GenerationJournal({get:disk.storage.get,set:async value=>{disk.data=value;throw Error("write uncertain")}});
 await assert.rejects(uncertain.reserve(original),/write uncertain/);
 assert.deepEqual(await new GenerationJournal(disk.storage).find(original.conversationId),original);
 await assert.rejects(new GenerationJournal(disk.storage).reserve({...original,generationId:"replacement"}),/UNCONFIRMED/);
});

test("cancel before dispatch cannot target an older generation; active cancel retains its draft",()=>{
 const stale={generationId:"old",prompt:"old prompt"};
 assert.equal(cancellationTarget(null,stale),null);
 let aborted=false;const active={abort:()=>{aborted=true}};
 const target=cancellationTarget(active,{generationId:"current",prompt:"unfinished prompt"});
 assert.equal(target?.generationId,"current");assert.equal(target?.prompt,"unfinished prompt");
 target?.stream.abort();assert.equal(aborted,true);
});
test("a late observation cannot populate a replacement generation in the same conversation",async()=>{
 let finish!:(value:string)=>void;const response=new Promise<string>(resolve=>{finish=resolve});
 let current:typeof original|null=original,visible="";
 const query=(async()=>{const value=await response;if(observationCurrent(original,current,true))visible=value})();
 current={...original,generationId:"new-generation"};finish("old answer");await query;
 assert.equal(visible,"");
 assert.equal(observationCurrent(original,original,false),false);
 assert.equal(observationCurrent(original,original,true),true);
});
