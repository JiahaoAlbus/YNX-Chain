import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {observeOriginalTrashReceipt} from "./trash-original-observation.ts";

test("trash and restore do not send without durable original custody",async()=>{
  const source=readFileSync(new URL("../App.tsx",import.meta.url),"utf8").split("\n").find(x=>x.startsWith("async function action("))?.replace("o:CloudObject,kind:string","o,kind");assert.ok(source);
  for(const kind of ["trash","restore"]){let writes=0,error="";const o={id:"PUBLIC"},refs={base:"PUBLIC_BASE",token:"PUBLIC_TOKEN",epoch:1};const c={base:refs.base,token:refs.token,currentSession:{current:refs},currentSelection:{current:o},selectionEpoch:{current:1},api:{mutate:async()=>{writes++;throw Error("lost response")}},setError:(v:string)=>error=v};vm.createContext(c);await vm.runInContext("("+source+")",c)(o,kind);assert.equal(writes,0);assert.match(error,/unavailable/i)}
});

test("trash receipt observes only bound historical original using native GET interface",async()=>{
  const receipt={schemaVersion:1,kind:"object-trash-mutation",endpoint:"https://cloud.invalid/api/v1",account:"PUBLIC_ACCOUNT",product:"cloud",selection:{action:"trash",objectId:"PUBLIC_FILE",expectedRevision:"2"},resultVersion:0,requestID:"PUBLIC_REQUEST_123456",state:"UNKNOWN"},calls:string[]=[];let mode="ok";
  const native={get:async(_id:string,url:string,token:string)=>{calls.push(url);assert.equal(token,"PUBLIC_TOKEN");const session=url.endsWith("/session"),value=session?{schemaVersion:1,product:"cloud",account:mode==="account"?"OTHER":"PUBLIC_ACCOUNT",scopes:["files.write"],issuedAt:"2026-01-01T00:00:00Z",expiresAt:"2099-01-01T00:00:00Z"}:{outcome:mode==="unknown"?"UNKNOWN":"COMMITTED",objectId:mode==="different"?"OTHER":"PUBLIC_FILE",selection:receipt.selection,revision:"3"};return {status:mode==="503"&&!session?503:200,headers:session?{"x-cloud-object-protocols":"trash-once-v1"}:{},encoding:"utf8",body:JSON.stringify(value)}},cancel:()=>{}};
  const observe=()=>observeOriginalTrashReceipt(receipt,{endpoint:receipt.endpoint,token:"PUBLIC_TOKEN",objectID:"PUBLIC_FILE"},()=>true,undefined,native);
  assert.deepEqual(await observe(),{outcome:"COMMITTED",currentTrashState:"NOT_ASSERTED"});assert.equal(calls.length,3);assert.ok(calls[1].endsWith("/object-operations/PUBLIC_REQUEST_123456"));
  for(mode of ["unknown","different","503"])assert.equal((await observe()).outcome,"UNKNOWN");mode="account";await assert.rejects(observe());
  await assert.rejects(observeOriginalTrashReceipt({...receipt,selection:{...receipt.selection,objectId:"OTHER"}},{endpoint:receipt.endpoint,token:"PUBLIC_TOKEN",objectID:"PUBLIC_FILE"},()=>true,undefined,native));
});

test("selected file receipt control reaches trash observation and does not claim present state",async()=>{
  const line=readFileSync(new URL("../App.tsx",import.meta.url),"utf8").split("\n").find(x=>x.startsWith("async function checkAccessReceipt("));assert.ok(line);const o={id:"PUBLIC_FILE"},refs={base:"PUBLIC_BASE",token:"PUBLIC_TOKEN",epoch:1},draft={epoch:1,opening:4,object:o,value:JSON.stringify({kind:"object-trash-mutation"})};let note="",calls=0;const c={AbortController,TextEncoder,base:refs.base,token:refs.token,selected:o,currentSession:{current:refs},currentSelection:{current:o},selectionEpoch:{current:4},accessReceiptRef:{current:draft},accessReceiptAbort:{current:null},accessReceiptRequest:{current:0},setAccessReceiptBusy:()=>{},setAccessReceiptNote:(x:{text:string})=>note=x.text,NativeModules:{YNXCloudBoundedSharing:{}},observeOriginalTrashReceipt:async()=>{calls++;return {outcome:"COMMITTED"}},observeOriginalGrantReceipt:()=>assert.fail(),observeOriginalAccessReceipt:()=>assert.fail()};vm.createContext(c);await vm.runInContext("("+line.replace("opening:number","opening")+")",c)(4);assert.equal(calls,1);assert.match(note,/historical/);assert.match(note,/trash state are not asserted/);
});
