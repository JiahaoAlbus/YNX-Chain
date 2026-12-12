import {decodeBase64} from "./base64.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {API,makeNativeClaimPort,nativeClaimHistoryStatus,prepareOfflineUpload,queueObservationMessage,runOfflineUpload,type OfflineUpload,type QueuePorts} from "./api.ts";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {createServer} from "node:http";
import {once} from "node:events";
import {readPickedFile} from "./picked-file-read.ts";

const content=Buffer.from("PUBLIC queue fixture").toString("base64");
const binding=async(value:string)=>{const bytes=Buffer.from(value,"base64");return {bytes:String(bytes.length),sha512:createHash("sha512").update(bytes).digest("hex")}};
const identity={endpoint:"https://cloud.invalid/api/v1",account:"PUBLIC_OWNER",product:"cloud" as const};
async function fixture(){
  const record:OfflineUpload={schemaVersion:2,id:"abcdef0123456789abcdef0123456789",identity,name:"public.txt",mime:"text/plain",content,...await binding(content),queuedAt:"2026-11-21T00:00:00Z"};
  const markers=new Map<string,string>();
  const ports:QueuePorts={binding,readRecord:async()=>JSON.parse(JSON.stringify(record)),readMarker:async id=>markers.get(id)??null,writeMarker:async(id,value)=>{markers.set(id,value)},claimEntry:async(id,value)=>{if(markers.has(id))return "EXISTS";markers.set(id,value);return "CLAIMED"}};
  await prepareOfflineUpload(record,ports);
  return {record,markers,ports};
}
function mockFetch(options:{drop?:boolean;account?:string;lookup?:unknown;hold?:Promise<void>}={}){
  let writes=0,reads=0;
  const original=globalThis.fetch;
  globalThis.fetch=async(input,init={})=>{
    const url=String(input),method=init.method??"GET";
    if(url.endsWith("/session"))return new Response(JSON.stringify({schemaVersion:1,account:options.account??identity.account,product:"cloud",scopes:["files.write"],expiresAt:"2099-01-01T00:00:00Z"}),{headers:{"content-type":"application/json","x-cloud-object-protocols":"create-once-v1"}});
    if(url.endsWith("/objects")&&method==="POST"){
      writes++;assert.equal(new Headers(init.headers).get("Idempotency-Key"),"abcdef0123456789abcdef0123456789");
      if(options.hold)await options.hold;
      if(options.drop)throw Error("PUBLIC lost response");
      return new Response('{"id":"PUBLIC_OBJECT"}',{headers:{"content-type":"application/json"}});
    }
    if(url.endsWith("/object-operations/abcdef0123456789abcdef0123456789")){
      reads++;return new Response(JSON.stringify(options.lookup??{outcome:"UNKNOWN"}),{headers:{"content-type":"application/json"}});
    }
    throw Error("unexpected PUBLIC request");
  };
  return {counts:()=>({writes,reads}),restore:()=>{globalThis.fetch=original}};
}
test("entered upload cold recovery uses only the selected bounded native read",async()=>{
  const {record,ports,markers}=await fixture();markers.set(record.id,markers.get(record.id+"p")!);let calls:string[]=[],writes=0;const native={get:async(_id:string,url:string,token:string)=>{calls.push(url);assert.equal(token,"PUBLIC_SESSION");const session=url.endsWith('/session'),body=session?{schemaVersion:1,account:identity.account,product:'cloud',scopes:['files.write'],expiresAt:'2099-01-01T00:00:00Z'}:{outcome:'COMMITTED',objectId:'PUBLIC_OBJECT',kind:'file',version:1,binding:{bytes:record.bytes,sha512:record.sha512,sha3_512:'a'.repeat(128)}};return {status:200,encoding:'utf8',headers:session?{'x-cloud-object-protocols':'create-once-v1'}:{},body:JSON.stringify(body)}},cancel:()=>{}};const old=globalThis.fetch;globalThis.fetch=async()=>{writes++;throw Error('unexpected unbounded transport')};try{const result=await runOfflineUpload(record,new API(identity.endpoint,'PUBLIC_SESSION',native),{...ports,claimEntry:undefined});assert.deepEqual(result,{outcome:'UNKNOWN',originalObservation:'COMMITTED',originalObjectId:'PUBLIC_OBJECT'});assert.equal(writes,0);assert.equal(calls.length,3);assert.ok(calls[1].endsWith('/object-operations/'+record.id));assert.equal(markers.has(record.id),true)}finally{globalThis.fetch=old}
});
test("entered upload recovery refuses missing bridge, oversized response and account change without writes",async()=>{
  for(const mode of ['missing','large','account']){const {record,ports,markers}=await fixture();markers.set(record.id,markers.get(record.id+'p')!);let calls=0,writes=0;const native=mode==='missing'?null:{get:async(_id:string,url:string)=>{calls++;if(mode==='large')return {status:200,encoding:'utf8',headers:{'x-cloud-object-protocols':'create-once-v1'},body:' '.repeat(32769)};return {status:200,encoding:'utf8',headers:{'x-cloud-object-protocols':'create-once-v1'},body:JSON.stringify({schemaVersion:1,account:'OTHER',product:'cloud',scopes:['files.write'],expiresAt:'2099-01-01T00:00:00Z'})}},cancel:()=>{}};const old=globalThis.fetch;globalThis.fetch=async()=>{writes++;throw Error('unexpected')};try{await assert.rejects(runOfflineUpload(record,new API(identity.endpoint,'PUBLIC_SESSION',native),{...ports,claimEntry:undefined}));assert.equal(writes,0);assert.equal(calls,mode==='missing'?0:1);assert.equal(markers.has(record.id),true)}finally{globalThis.fetch=old}}
});
test("stopping entered queue observation cancels a stalled native read without submission",async()=>{
  const {record,ports,markers}=await fixture();markers.set(record.id,markers.get(record.id+'p')!);const controller=new AbortController();let reached:()=>void=()=>{},cancelled=0;const ready=new Promise<void>(r=>reached=r),native={get:()=>{reached();return new Promise(()=>{})},cancel:()=>{cancelled++}};const work=runOfflineUpload(record,new API(identity.endpoint,'PUBLIC_SESSION',native),{...ports,claimEntry:undefined,signal:controller.signal} as QueuePorts);await ready;controller.abort();const outcome=await Promise.race([work.then(()=>"resolved",()=>"rejected"),new Promise<string>(r=>setTimeout(()=>r('hung'),40))]);assert.equal(outcome,'rejected');assert.equal(cancelled,1);assert.equal(markers.has(record.id),true);
});
test("stop after a PUBLIC upload has entered retains UNKNOWN and never retries",async()=>{
  const {record,ports,markers}=await fixture(),controller=new AbortController();let entered:()=>void=()=>{},release:()=>void=()=>{};const ready=new Promise<void>(r=>entered=r),hold=new Promise<void>(r=>release=r),original=globalThis.fetch;let posts=0,reads=0;globalThis.fetch=async(input,init={})=>{const url=String(input);if(url.endsWith('/session'))return new Response(JSON.stringify({schemaVersion:1,account:identity.account,product:'cloud',scopes:['files.write'],expiresAt:'2099-01-01T00:00:00Z'}),{headers:{'content-type':'application/json','x-cloud-object-protocols':'create-once-v1'}});if(init.method==='POST'){posts++;entered();await hold;return Response.json({id:'PUBLIC_OBJECT'})}reads++;throw Error('unexpected read')};try{const work=runOfflineUpload(record,new API(identity.endpoint,'PUBLIC_TOKEN'),{...ports,signal:controller.signal});await ready;controller.abort();release();await assert.rejects(work,/UNKNOWN/);assert.equal(posts,1);assert.equal(reads,0);assert.equal(markers.has(record.id),true)}finally{globalThis.fetch=original}
});
test("stop while atomic claim is pending cannot send after claim resolves",async()=>{
  const {record,ports,markers}=await fixture(),controller=new AbortController();let reached:()=>void=()=>{},release:()=>void=()=>{};const ready=new Promise<void>(r=>reached=r),pending=new Promise<void>(r=>release=r),http=mockFetch();const claimEntry=async(id:string,value:string)=>{reached();await pending;markers.set(id,value);return 'CLAIMED' as const};try{const work=runOfflineUpload(record,new API(identity.endpoint,'PUBLIC_TOKEN'),{...ports,claimEntry,signal:controller.signal});await ready;controller.abort();release();await assert.rejects(work,/UNKNOWN/);assert.equal(http.counts().writes,0);assert.equal(markers.has(record.id),true)}finally{http.restore()}
});
test("lost response enters once and cold retry only queries original",async()=>{
  const {record,ports}=await fixture(),http=mockFetch({drop:true});
  try{
    const api=new API(identity.endpoint,"PUBLIC_SESSION");
    await assert.rejects(runOfflineUpload(record,api,ports),/UNKNOWN/);
    await assert.rejects(runOfflineUpload(JSON.parse(JSON.stringify(record)),api,ports),/UNKNOWN/);
    assert.deepEqual(http.counts(),{writes:1,reads:1});
  }finally{http.restore()}
});
test("original binding must match before reporting committed",async()=>{
  const {record,ports}=await fixture();
  const good={outcome:"COMMITTED",objectId:"PUBLIC_OBJECT",kind:"file",version:1,binding:{bytes:record.bytes,sha512:record.sha512,sha3_512:"a".repeat(128)}};
  const http=mockFetch({lookup:good});
  try{assert.equal((await runOfflineUpload(record,new API(identity.endpoint,"PUBLIC_SESSION"),ports)).outcome,"COMMITTED");assert.deepEqual(http.counts(),{writes:1,reads:1})}finally{http.restore()}
});
test("original upload accepts only root parent and numeric version one",async()=>{
  for(const fields of [{version:1},{version:1,parentId:""}]){
    const {record,ports}=await fixture();
    const http=mockFetch({lookup:{outcome:"COMMITTED",objectId:"PUBLIC_OBJECT",kind:"file",binding:{bytes:record.bytes,sha512:record.sha512,sha3_512:"a".repeat(128)},...fields}});
    try{assert.equal((await runOfflineUpload(record,new API(identity.endpoint,"PUBLIC_SESSION"),ports)).outcome,"COMMITTED");assert.deepEqual(http.counts(),{writes:1,reads:1})}finally{http.restore()}
  }
  for(const fields of [{version:1,parentId:null},{version:1,parentId:"PUBLIC_PARENT"},{version:1,parentId:0},{version:1,objectId:"../bad"},{version:1,objectId:"a".repeat(161)},{version:2},{version:0},{version:"1"},{version:null},{}]){
    const {record,ports}=await fixture();
    const http=mockFetch({lookup:{outcome:"COMMITTED",objectId:"PUBLIC_OBJECT",kind:"file",binding:{bytes:record.bytes,sha512:record.sha512,sha3_512:"a".repeat(128)},...fields}});
    try{
      const api=new API(identity.endpoint,"PUBLIC_SESSION");
      await assert.rejects(runOfflineUpload(record,api,ports),/UNKNOWN/);
      await assert.rejects(runOfflineUpload(record,api,ports),/UNKNOWN/);
      assert.deepEqual(http.counts(),{writes:1,reads:2});
    }finally{http.restore()}
  }
});
test("legacy, missing preparation, changed content and account never submit",async()=>{
  const {record,markers,ports}=await fixture(),http=mockFetch({account:"PUBLIC_OTHER"});
  try{
    const api=new API(identity.endpoint,"PUBLIC_SESSION");
    await assert.rejects(runOfflineUpload({...record,schemaVersion:1} as unknown as OfflineUpload,api,ports),/UNKNOWN/);
    await assert.rejects(runOfflineUpload({...record,content:Buffer.from("changed").toString("base64")},api,ports),/changed/);
    await assert.rejects(runOfflineUpload(record,api,ports),/another Cloud account/);
    assert.deepEqual(http.counts(),{writes:0,reads:0});
    markers.delete(record.id+"p");
  }finally{http.restore()}
  const retry=mockFetch();try{await assert.rejects(runOfflineUpload(record,new API(identity.endpoint,"PUBLIC_SESSION"),ports),/preparation unavailable/);assert.deepEqual(retry.counts(),{writes:0,reads:0})}finally{retry.restore()}
});
test("concurrent sync cannot send another request",async()=>{
  const {record,ports}=await fixture();let release!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve}),http=mockFetch({hold});
  try{
    const api=new API(identity.endpoint,"PUBLIC_SESSION"),first=runOfflineUpload(record,api,ports);
    while(http.counts().writes===0)await new Promise(resolve=>setTimeout(resolve,0));
    await assert.rejects(runOfflineUpload(record,api,ports),/already running/);
    release();await assert.rejects(first,/UNKNOWN/);assert.deepEqual(http.counts(),{writes:1,reads:1});
  }finally{release();http.restore()}
});
test("failed entry persistence never starts transport; missing or conflicting receipt stays UNKNOWN",async()=>{
  const {record,markers,ports}=await fixture(),http=mockFetch({lookup:{outcome:"COMMITTED",objectId:"PUBLIC_OBJECT",kind:"file",version:1,binding:{bytes:record.bytes,sha512:"0".repeat(128),sha3_512:"a".repeat(128)}}});
  try{
    const api=new API(identity.endpoint,"PUBLIC_SESSION");
    await assert.rejects(runOfflineUpload(record,api,{...ports,claimEntry:async()=>{throw Error("storage unavailable")}}),/claim UNKNOWN/);
    assert.deepEqual(http.counts(),{writes:0,reads:0});
    await assert.rejects(runOfflineUpload(record,api,ports),/binding UNKNOWN/);
    await assert.rejects(runOfflineUpload(record,api,ports),/binding UNKNOWN/);
    assert.deepEqual(http.counts(),{writes:1,reads:2});
    markers.set(record.id,"unexpected");
    await assert.rejects(runOfflineUpload(record,api,ports),/marker differs/);
    assert.deepEqual(http.counts(),{writes:1,reads:2});
  }finally{http.restore()}
});
test("different endpoint and absent create-once protocol never submit",async()=>{
  const {record,ports}=await fixture(),original=globalThis.fetch;let writes=0;
  globalThis.fetch=async(input,init={})=>{
    if(init.method==="POST")writes++;
    return new Response(JSON.stringify({schemaVersion:1,account:identity.account,product:"cloud",scopes:["files.write"],expiresAt:"2099-01-01T00:00:00Z"}),{headers:{"content-type":"application/json"}});
  };
  try{await assert.rejects(runOfflineUpload(record,new API("https://elsewhere.invalid/api/v1","PUBLIC_SESSION"),ports),/protocol unavailable/);assert.equal(writes,0)}finally{globalThis.fetch=original}
  const http=mockFetch();
  try{await assert.rejects(runOfflineUpload(record,new API("https://elsewhere.invalid/api/v1","PUBLIC_SESSION"),ports),/another Cloud account or endpoint/);assert.equal(http.counts().writes,0)}finally{http.restore()}
});
test("ambiguous entry persistence never resends on restart",async()=>{
  const {record,markers,ports}=await fixture(),http=mockFetch();
  try{
    const api=new API(identity.endpoint,"PUBLIC_SESSION");
    await assert.rejects(runOfflineUpload(record,api,{...ports,claimEntry:async(id,value)=>{markers.set(id,value);throw Error("storage acknowledgement lost")}}),/claim UNKNOWN/);
    assert.deepEqual(http.counts(),{writes:0,reads:0});
    await assert.rejects(runOfflineUpload(record,api,ports),/UNKNOWN/);
    assert.deepEqual(http.counts(),{writes:0,reads:1});
  }finally{http.restore()}
});
test("SecureStore without cross-runtime CAS never sends a new upload",async()=>{
  const {record,ports}=await fixture(),http=mockFetch();
  try{
    await assert.rejects(runOfflineUpload(record,new API(identity.endpoint,"PUBLIC_SESSION"),{...ports,claimEntry:undefined}),/Atomic original upload claim unavailable/);
    assert.deepEqual(http.counts(),{writes:0,reads:0});
  }finally{http.restore()}
});
test("uncertain or competing native claim never submits or erases original",async()=>{
  for(const result of ["EXISTS","UNKNOWN"] as const){
    const {record,markers,ports}=await fixture(),http=mockFetch();
    try{
      const before=[...markers.entries()];
      await assert.rejects(runOfflineUpload(record,new API(identity.endpoint,"PUBLIC_SESSION"),{...ports,claimEntry:async()=>result}),/claim not owned; UNKNOWN/);
      assert.deepEqual(http.counts(),{writes:0,reads:0});
      assert.deepEqual([...markers.entries()],before);
    }finally{http.restore()}
  }
});
test("native bridge adapter preserves ambiguous native or marker outcomes",async()=>{
  const id="abcdef0123456789abcdef0123456789",value="PUBLIC marker",markers=new Map<string,string>();let claims=0;
  const hash=async()=>"a".repeat(64),write=async(k:string,v:string)=>{markers.set(k,v)},read=async(k:string)=>markers.get(k)??null;
  const missing=makeNativeClaimPort(undefined,hash,write,read);assert.equal(await missing(id,value),"UNKNOWN");
  const claim=makeNativeClaimPort({claim:async(_id,digest)=>{claims++;assert.equal(digest,"a".repeat(64));return claims===1?"CLAIMED":"EXISTS"}},hash,write,read);
  assert.equal(await claim(id,value),"CLAIMED");assert.equal(markers.get(id),value);
  assert.equal(await claim(id,value),"EXISTS");assert.equal(markers.get(id),value);
  const lost=makeNativeClaimPort({claim:async()=>"CLAIMED"},hash,async()=>{throw Error("PUBLIC storage failure")},read);
  assert.equal(await lost(id,value),"UNKNOWN");assert.equal(markers.get(id),value);
  assert.equal(await claim("invalid",value),"UNKNOWN");assert.equal(claims,2);
  const app=readFileSync(new URL("../App.tsx",import.meta.url),"utf8");
  assert.match(app,/const NATIVE_ATOMIC_CLAIM_QUALIFIED=false/);
  assert.match(app,/NATIVE_ATOMIC_CLAIM_QUALIFIED\?\{claimEntry:makeNativeClaimPort/);
});
test("native history status never invents first install or confirms completeness",async()=>{
  assert.equal(await nativeClaimHistoryStatus(undefined),"UNKNOWN");
  for(const status of ["FIRST_INSTALL","EMPTY","MISSING","CLAIMED",null])assert.equal(await nativeClaimHistoryStatus({historyStatus:async()=>status}),"UNKNOWN");
  assert.equal(await nativeClaimHistoryStatus({historyStatus:async()=>{throw Error("PUBLIC storage failure")}}),"UNKNOWN");
  assert.equal(await nativeClaimHistoryStatus({historyStatus:async()=>"PRESENT_UNVERIFIED"}),"PRESENT_UNVERIFIED");
});
test("native claim retained after marker failure prevents a cold replay",async()=>{
  const {record,markers,ports}=await fixture(),http=mockFetch();let claimed=false;
  const native={claim:async()=>{if(claimed)return "EXISTS";claimed=true;return "CLAIMED"}};
  const hash=async()=>"a".repeat(64),read=async(id:string)=>markers.get(id)??null;
  const first=makeNativeClaimPort(native,hash,async()=>{throw Error("PUBLIC marker failure")},read);
  const cold=makeNativeClaimPort(native,hash,async(id,value)=>{markers.set(id,value)},read);
  try{
    const api=new API(identity.endpoint,"PUBLIC_SESSION");
    await assert.rejects(runOfflineUpload(record,api,{...ports,claimEntry:first}),/UNKNOWN/);
    await assert.rejects(runOfflineUpload(record,api,{...ports,claimEntry:cold}),/UNKNOWN/);
    assert.deepEqual(http.counts(),{writes:0,reads:0});assert.equal(markers.has(record.id),false);
  }finally{http.restore()}
});
test("session transport remains bound despite later mutable API changes",async()=>{
  const {record,ports}=await fixture(),original=globalThis.fetch,calls:Array<{url:string;authorization:string}>=[];
  let release!:()=>void,entered!:()=>void;
  const hold=new Promise<void>(r=>{release=r}),arrived=new Promise<void>(r=>{entered=r});
  globalThis.fetch=async(input,init={})=>{
    const url=String(input),authorization=new Headers(init.headers).get("Authorization")??"";calls.push({url,authorization});
    if(url.endsWith("/session")){entered();await hold;return new Response(JSON.stringify({schemaVersion:1,account:identity.account,product:"cloud",scopes:["files.write"],expiresAt:"2099-01-01T00:00:00Z"}),{headers:{"content-type":"application/json","x-cloud-object-protocols":"create-once-v1"}})}
    if(url.endsWith("/objects"))return new Response('{"id":"PUBLIC_OBJECT"}',{headers:{"content-type":"application/json"}});
    return new Response(JSON.stringify({outcome:"COMMITTED",objectId:"PUBLIC_OBJECT",kind:"file",version:1,binding:{bytes:record.bytes,sha512:record.sha512,sha3_512:"a".repeat(128)}}),{headers:{"content-type":"application/json"}});
  };
  try{
    const api=new API(identity.endpoint,"PUBLIC_SESSION"),pending=runOfflineUpload(record,api,ports);await arrived;
    Object.assign(api,{base:"https://elsewhere.invalid/api/v1",token:"PUBLIC_OTHER"});release();
    assert.equal((await pending).outcome,"COMMITTED");
    assert.equal(calls.length,4);assert.ok(calls.every(x=>x.url.startsWith(identity.endpoint+"/")&&x.authorization==="Bearer PUBLIC_SESSION"));
  }finally{release();globalThis.fetch=original}
});
test("create response inconsistent with original result remains UNKNOWN",async()=>{
  const {record,ports}=await fixture(),original=globalThis.fetch;
  globalThis.fetch=async(input)=>{
    const url=String(input);
    if(url.endsWith("/session"))return new Response(JSON.stringify({schemaVersion:1,account:identity.account,product:"cloud",scopes:["files.write"],expiresAt:"2099-01-01T00:00:00Z"}),{headers:{"content-type":"application/json","x-cloud-object-protocols":"create-once-v1"}});
    if(url.endsWith("/objects"))return new Response('{"id":"PUBLIC_DIFFERENT"}',{headers:{"content-type":"application/json"}});
    return new Response(JSON.stringify({outcome:"COMMITTED",objectId:"PUBLIC_OBJECT",kind:"file",version:1,binding:{bytes:record.bytes,sha512:record.sha512,sha3_512:"a".repeat(128)}}),{headers:{"content-type":"application/json"}});
  };
  try{await assert.rejects(runOfflineUpload(record,new API(identity.endpoint,"PUBLIC_SESSION"),ports),/response differs; UNKNOWN/)}finally{globalThis.fetch=original}
});
test("entered original shows server observation without asserting local success or resending",async()=>{
  const {record,markers,ports}=await fixture();markers.set(record.id,markers.get(record.id+"p")!);
  const http=mockFetch({lookup:{outcome:"COMMITTED",objectId:"PUBLIC_OBJECT",kind:"file",version:1,binding:{bytes:record.bytes,sha512:record.sha512,sha3_512:"a".repeat(128)}}});
  try{
    const result=await runOfflineUpload(record,new API(identity.endpoint,"PUBLIC_SESSION"),ports);
    assert.deepEqual(result,{outcome:"UNKNOWN",originalObservation:"COMMITTED",originalObjectId:"PUBLIC_OBJECT"});
    assert.deepEqual(http.counts(),{writes:0,reads:1});
    assert.equal(markers.size,2);
  }finally{http.restore()}
});
test("entered observation rejects record or marker changes during read",async()=>{
  for(const kind of ["record","marker"]){
    const {record,markers,ports}=await fixture();markers.set(record.id,markers.get(record.id+"p")!);
    const original=globalThis.fetch;let changed=false,writes=0;
    globalThis.fetch=async(input,init={})=>{
      const url=String(input);
      if(init.method==="POST")writes++;
      if(url.endsWith("/session"))return new Response(JSON.stringify({schemaVersion:1,account:identity.account,product:"cloud",scopes:["files.write"],expiresAt:"2099-01-01T00:00:00Z"}),{headers:{"content-type":"application/json","x-cloud-object-protocols":"create-once-v1"}});
      assert.equal(init.cache,"no-store");changed=true;if(kind==="marker")markers.set(record.id,"changed");
      return new Response(JSON.stringify({outcome:"COMMITTED",objectId:"PUBLIC_OBJECT",kind:"file",version:1,binding:{bytes:record.bytes,sha512:record.sha512,sha3_512:"a".repeat(128)}}),{headers:{"content-type":"application/json"}});
    };
    const changedPorts:QueuePorts={...ports,readRecord:async()=>changed&&kind==="record"?{...record,name:"changed"}:JSON.parse(JSON.stringify(record))};
    try{await assert.rejects(runOfflineUpload(record,new API(identity.endpoint,"PUBLIC_SESSION"),changedPorts),/changed; UNKNOWN/);assert.equal(writes,0)}finally{globalThis.fetch=original}
  }
});
test("entered observation rejects session changes between read and display",async()=>{
  const {record,markers,ports}=await fixture();markers.set(record.id,markers.get(record.id+"p")!);
  const original=globalThis.fetch;let sessions=0,writes=0;
  globalThis.fetch=async(input,init={})=>{
    const url=String(input);if(init.method==="POST")writes++;
    if(url.endsWith("/session")){sessions++;return new Response(JSON.stringify({schemaVersion:1,account:sessions===1?identity.account:"PUBLIC_OTHER",product:"cloud",scopes:["files.write"],expiresAt:"2099-01-01T00:00:00Z"}),{headers:{"content-type":"application/json","x-cloud-object-protocols":"create-once-v1"}})}
    return new Response(JSON.stringify({outcome:"COMMITTED",objectId:"PUBLIC_OBJECT",kind:"file",version:1,binding:{bytes:record.bytes,sha512:record.sha512,sha3_512:"a".repeat(128)}}),{headers:{"content-type":"application/json"}});
  };
  try{await assert.rejects(runOfflineUpload(record,new API(identity.endpoint,"PUBLIC_SESSION"),ports),/session changed; UNKNOWN/);assert.equal(writes,0)}finally{globalThis.fetch=original}
});
test("entered observation rejects a record changed during final session check",async()=>{
  const {record,markers,ports}=await fixture();markers.set(record.id,markers.get(record.id+"p")!);
  const original=globalThis.fetch;let sessions=0,writes=0;
  globalThis.fetch=async(input,init={})=>{
    const url=String(input);if(init.method==="POST")writes++;
    if(url.endsWith("/session")){sessions++;return new Response(JSON.stringify({schemaVersion:1,account:identity.account,product:"cloud",scopes:["files.write"],expiresAt:"2099-01-01T00:00:00Z"}),{headers:{"content-type":"application/json","x-cloud-object-protocols":"create-once-v1"}})}
    return new Response(JSON.stringify({outcome:"COMMITTED",objectId:"PUBLIC_OBJECT",kind:"file",version:1,binding:{bytes:record.bytes,sha512:record.sha512,sha3_512:"a".repeat(128)}}),{headers:{"content-type":"application/json"}});
  };
  const changingPorts:QueuePorts={...ports,readRecord:async()=>sessions>=2?{...record,name:"changed"}:JSON.parse(JSON.stringify(record))};
  try{await assert.rejects(runOfflineUpload(record,new API(identity.endpoint,"PUBLIC_SESSION"),changingPorts),/changed; UNKNOWN/);assert.equal(writes,0)}finally{globalThis.fetch=original}
});
test("actual sync UI preserves prior observation with later error or old queue",async()=>{
  const app=readFileSync(new URL("../App.tsx",import.meta.url),"utf8");
  const line=app.split("\n").find(x=>x.startsWith("async function sync()"));assert.ok(line);
  const syncSource=line.replace("const record:OfflineUpload=","const record=");
  for(const mode of ["later-error","legacy","session-change"]){
    const alerts:string[]=[],errors:string[]=[],id="a".repeat(32),refs={base:"PUBLIC_BASE",token:"PUBLIC_TOKEN"};let writes=0;
    const context={queueAction:false,AbortController,queueCheckAbort:{current:null},queueScanCursor:{current:null},setQueueCheckBusy:()=>{},setQueueObservations:()=>{},base:refs.base,token:refs.token,currentSession:{current:refs},api:{},queuePorts:{},queueObservationMessage,
      Alert:{alert:(_title:string,message:string)=>alerts.push(message)},setError:(message:string)=>errors.push(message),setOffline:()=>{},load:async()=>{},
      FileSystem:{documentDirectory:"/PUBLIC/",getInfoAsync:async(path:string)=>path.endsWith("cloud-pending.json")?{exists:mode==="legacy"}:{exists:true,isDirectory:true},
        readDirectoryAsync:async()=>mode==="later-error"?[id+".json","bad"]:[id+".json"],readAsStringAsync:async()=>JSON.stringify({id,name:"PUBLIC item"})},
      runOfflineUpload:async()=>{if(mode==="session-change")refs.token="PUBLIC_OTHER";return {outcome:"UNKNOWN",originalObservation:"COMMITTED",originalObjectId:"PUBLIC_OBJECT"}},
      createOriginal:()=>{writes++}};
    vm.createContext(context);await vm.runInContext("("+syncSource+")()",context);
    assert.equal(writes,0);
    if(mode==="session-change"){assert.equal(alerts.length,0);assert.equal(errors.length,0)}
    else{assert.equal(alerts.length,1);assert.match(alerts[0]!,/Server observed COMMITTED.*local outcome remains UNKNOWN/);assert.match(alerts[0]!,mode==="legacy"?/Older offline uploads have UNKNOWN/:/queue operation.*UNKNOWN/);assert.equal(errors.length,mode==="later-error"?1:0)}
  }
});
test("queue read recovery continues after an earlier bad entry without submitting later originals",async()=>{
  const line=readFileSync(new URL("../App.tsx",import.meta.url),"utf8").split("\n").find(x=>x.startsWith("async function sync()"));assert.ok(line);const source=line.replace("const record:OfflineUpload=","const record="),id='b'.repeat(32),refs={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let reads=0,claims=0,alert='',notice='';const c={queueAction:false,AbortController,queueCheckAbort:{current:null},queueScanCursor:{current:null},setQueueCheckBusy:()=>{},setQueueObservations:()=>{},base:refs.base,token:refs.token,currentSession:{current:refs},api:{},queuePorts:{claimEntry:async()=>{claims++;return 'CLAIMED'}},queueObservationMessage,Alert:{alert:(_:string,v:string)=>alert=v},setError:(v:string)=>notice=v,setOffline:()=>{},load:async()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('cloud-pending.json')?{exists:false}:{exists:true,isDirectory:true},readDirectoryAsync:async()=>['bad',id+'.json'],readAsStringAsync:async()=>JSON.stringify({id,name:"PUBLIC item"})},runOfflineUpload:async(_r:unknown,_a:unknown,ports:{claimEntry?:unknown})=>{reads++;assert.equal(ports.claimEntry,undefined);return {outcome:'UNKNOWN',originalObservation:'COMMITTED',originalObjectId:'PUBLIC_OBJECT'}}};vm.createContext(c);await vm.runInContext('('+source+')()',c);assert.equal(reads,1);assert.equal(claims,0);assert.match(alert,/Server observed COMMITTED/);assert.match(alert,/UNKNOWN/);assert.ok(notice);
});
test("queue recovery stops before later records when the account changes",async()=>{
  const line=readFileSync(new URL("../App.tsx",import.meta.url),"utf8").split("\n").find(x=>x.startsWith("async function sync()"));assert.ok(line);const source=line.replace("const record:OfflineUpload=","const record="),first='a'.repeat(32),second='b'.repeat(32),refs={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let reads=0,notice='',alerts=0;const c={queueAction:false,AbortController,queueCheckAbort:{current:null},queueScanCursor:{current:null},setQueueCheckBusy:()=>{},setQueueObservations:()=>{},base:refs.base,token:refs.token,currentSession:{current:refs},api:{},queuePorts:{},queueObservationMessage,Alert:{alert:()=>alerts++},setError:(v:string)=>notice=v,setOffline:()=>{},load:async()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('cloud-pending.json')?{exists:false}:{exists:true,isDirectory:true},readDirectoryAsync:async()=>[first+'.json',second+'.json'],readAsStringAsync:async(p:string)=>{reads++;if(p.includes(first)){refs.token='OTHER';refs.epoch++}return JSON.stringify({id:p.includes(first)?first:second})}},runOfflineUpload:async()=>{throw Error('must not run')}};vm.createContext(c);await vm.runInContext('('+source+')()',c);assert.equal(reads,1);assert.equal(alerts,0);assert.equal(notice,'');
});
test("queue stop preserves earlier observations and cannot stop a replacement",async()=>{
  const lines=readFileSync(new URL('../App.tsx',import.meta.url),'utf8').split('\n'),sync=lines.find(x=>x.startsWith('async function sync()'))?.replace('const record:OfflineUpload=','const record='),stop=lines.find(x=>x.startsWith('function stopQueueCheck('))?.replace('expected:AbortController|null','expected');assert.ok(sync&&stop);const ids=['a'.repeat(32),'b'.repeat(32)],refs={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let reached:()=>void=()=>{},calls=0,notice='',alert='',busy=false;const ready=new Promise<void>(r=>reached=r),c={queueAction:false,AbortController,queueCheckAbort:{current:null as AbortController|null},queueScanCursor:{current:null},setQueueCheckBusy:(v:boolean)=>busy=v,setQueueObservations:()=>{},base:refs.base,token:refs.token,currentSession:{current:refs},api:{},queuePorts:{},queueObservationMessage,Alert:{alert:(_:string,v:string)=>alert=v},setError:(v:string)=>notice=v,setOffline:()=>{},load:async()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('cloud-pending.json')?{exists:false}:{exists:true,isDirectory:true},readDirectoryAsync:async()=>ids.map(x=>x+'.json'),readAsStringAsync:async(p:string)=>JSON.stringify({id:ids.find(x=>p.includes(x))})},runOfflineUpload:async(_r:unknown,_a:unknown,ports:{signal:AbortSignal})=>{if(++calls===1)return {outcome:'UNKNOWN',originalObservation:'COMMITTED',originalObjectId:'PUBLIC_OBJECT'};reached();return await new Promise((_,reject)=>ports.signal.addEventListener('abort',()=>reject(Error('stopped')),{once:true}))}};vm.createContext(c);const work=vm.runInContext('('+sync+')()',c);await ready;const old=c.queueCheckAbort.current;assert.ok(old);assert.equal(busy,true);vm.runInContext('('+stop+')',c)(old);await work;assert.equal(busy,false);assert.match(notice,/stopped.*UNKNOWN/);assert.match(alert,/Server observed COMMITTED/);assert.equal(calls,2);const replacement=new AbortController();c.queueCheckAbort.current=replacement;vm.runInContext('('+stop+')',c)(old);assert.equal(replacement.signal.aborted,false);
});
test("queue review exposes verified historical originals with session-bound identities",async()=>{
  const line=readFileSync(new URL('../App.tsx',import.meta.url),'utf8').split('\n').find(x=>x.startsWith('async function sync()'));assert.ok(line);const ids=['a'.repeat(32),'b'.repeat(32)],refs={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:3};let displayed:any=null;const c={queueAction:false,AbortController,queueCheckAbort:{current:null},queueScanCursor:{current:null},setQueueCheckBusy:()=>{},setQueueObservations:(v:any)=>displayed=v,base:refs.base,token:refs.token,currentSession:{current:refs},api:{},queuePorts:{},queueObservationMessage,Alert:{alert:()=>{}},setError:()=>{},setOffline:()=>{},load:async()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('cloud-pending.json')?{exists:false}:{exists:true,isDirectory:true},readDirectoryAsync:async()=>ids.map(x=>x+'.json'),readAsStringAsync:async(p:string)=>{const id=ids.find(x=>p.includes(x));return JSON.stringify({id,name:id===ids[0]?'PUBLIC first':'PUBLIC second'})}},runOfflineUpload:async()=>({outcome:'UNKNOWN',originalObservation:'COMMITTED',originalObjectId:'PUBLIC_OBJECT'})};vm.createContext(c);await vm.runInContext('('+line.replace('const record:OfflineUpload=','const record=')+')()',c);assert.equal(displayed.epoch,3);assert.deepEqual(Array.from(displayed.items,(x:any)=>x.name),['PUBLIC first','PUBLIC second']);assert.deepEqual(Array.from(displayed.items,(x:any)=>x.id),ids);
});
test("observed upload can open only a matching current listed file in the same session",()=>{
  const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),line=app.split('\n').find(x=>x.startsWith('function openObservedUpload('));assert.ok(line);const source=line.replace('objectID:string,openingEpoch:number,openingRequest:number','objectID,openingEpoch,openingRequest'),refs={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:4},file={id:'PUBLIC_OBJECT',kind:'file'},folder={id:'PUBLIC_FOLDER',kind:'folder'};let opened:any=null;const c={base:refs.base,token:refs.token,currentSession:{current:refs},currentItems:{current:[file,folder]},selectObject:(o:unknown,epoch:number,request:number)=>opened={o,epoch,request}};vm.createContext(c);const open=vm.runInContext('('+source+')',c);open('PUBLIC_OBJECT',4,7);assert.equal(opened.o,file);assert.equal(opened.request,7);opened=null;open('PUBLIC_FOLDER',4,7);open('MISSING',4,7);open('PUBLIC_OBJECT',3,7);assert.equal(opened,null);refs.token='OTHER';open('PUBLIC_OBJECT',4,7);assert.equal(opened,null);assert.match(app,/items\.some\(o=>o\.id===item\.objectId&&o\.kind==="file"\)/);
});
test("observed upload opening reuses the actual selection guard against stale lists",()=>{
  const lines=readFileSync(new URL('../App.tsx',import.meta.url),'utf8').split('\n'),open=lines.find(x=>x.startsWith('function openObservedUpload('))?.replace('objectID:string,openingEpoch:number,openingRequest:number','objectID,openingEpoch,openingRequest'),select=lines.find(x=>x.startsWith('function selectObject('))?.replace('o:CloudObject,openingEpoch:number,openingRequest:number','o,openingEpoch,openingRequest');assert.ok(open&&select);const refs={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:2},file={id:'PUBLIC_OBJECT',kind:'file'},page={epoch:2,request:4,view:'files',parentId:'',query:''};let selected:any=null,reads=0;const c:any={base:refs.base,token:refs.token,view:'files',parentId:'',search:'',currentSession:{current:refs},currentItems:{current:[file]},filePage:{current:page},currentView:{current:'files'},currentParent:{current:''},currentQuery:{current:''},loadRequest:{current:4},currentSelection:{current:undefined},selectionEpoch:{current:0},versionRequest:{current:0},accessRequest:{current:0},downloadAbort:{current:null},accessAbort:{current:null},linkObservationAbort:{current:null},versionAbort:{current:null},setAccessBusy:()=>{},setObservationBusy:()=>{},setObservationNote:()=>{},setVersionBusy:()=>{},setVersionError:()=>{},accessReceiptAbort:{current:null},accessReceiptRequest:{current:0},setAccessReceiptBusy:()=>{},setDownloadError:()=>{},setVersionList:()=>{},setAccessData:()=>{},setSelected:(v:any)=>selected=v,setAIResult:()=>{},access:async()=>{reads++}};vm.createContext(c);c.selectObject=vm.runInContext('('+select+')',c);const run=vm.runInContext('('+open+')',c);run(file.id,2,3);assert.equal(selected,null);assert.equal(reads,0);run(file.id,2,4);assert.equal(selected,file);assert.equal(reads,1);selected=null;c.filePage.current=null;run(file.id,2,4);assert.equal(selected,null);assert.equal(reads,1);
});
test("queue review bounds displayed local names and never lists unverified originals",async()=>{
  const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),line=app.split('\n').find(x=>x.startsWith('async function sync()'));assert.ok(line);assert.match(app,/queueObservations\?\.epoch===currentSession\.current\.epoch/);const ids=Array.from({length:52},(_,i)=>i.toString(16).padStart(32,'0')),refs={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:2};let shown:any=null,n=0;const c={queueAction:false,AbortController,queueCheckAbort:{current:null},queueScanCursor:{current:null},setQueueCheckBusy:()=>{},setQueueObservations:(v:any)=>shown=v,base:refs.base,token:refs.token,currentSession:{current:refs},api:{},queuePorts:{},queueObservationMessage,Alert:{alert:()=>{}},setError:()=>{},setOffline:()=>{},load:async()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('cloud-pending.json')?{exists:false}:{exists:true,isDirectory:true},readDirectoryAsync:async()=>ids.map(id=>id+'.json'),readAsStringAsync:async(p:string)=>JSON.stringify({id:ids.find(id=>p.includes(id)),name:'PUBLIC\n'+'x'.repeat(200)})},runOfflineUpload:async()=>++n===1?{outcome:'UNKNOWN'}:{outcome:'UNKNOWN',originalObservation:'COMMITTED',originalObjectId:'PUBLIC_OBJECT'}};vm.createContext(c);const run=vm.runInContext('('+line.replace('const record:OfflineUpload=','const record=')+')',c);for(let i=0;i<6;i++)await run();assert.equal(shown.epoch,2);assert.equal(shown.items.length,50);assert.equal(shown.more,true);assert.ok(shown.items.every((x:any)=>x.name.length<=120&&!x.name.includes('\n')));assert.ok(shown.items.every((x:any)=>x.id!==ids[0]));
});
test("PUBLIC loopback queue stop cancels an entered session read and preserves the original",async()=>{
  let started:()=>void=()=>{},closed:()=>void=()=>{},writes=0;const ready=new Promise<void>(r=>started=r),ended=new Promise<void>(r=>closed=r),server=createServer((req,res)=>{if(req.method!=='GET')writes++;res.on('close',closed);res.writeHead(200,{'content-type':'application/json','x-cloud-object-protocols':'create-once-v1'});res.write('{');started()});server.listen(0,'127.0.0.1');await once(server,'listening');const a=server.address();assert.ok(a&&typeof a!=='string');const base=`http://127.0.0.1:${a.port}/api/v1`,refs={base,token:'PUBLIC_TOKEN',epoch:1},id='a'.repeat(32),record:OfflineUpload={schemaVersion:2,id,identity:{endpoint:base,account:'PUBLIC_OWNER',product:'cloud'},name:'public.txt',mime:'text/plain',content,...await binding(content),queuedAt:'2026-11-21T00:00:00Z'},marker=JSON.stringify({schemaVersion:1,id,identity:record.identity,bytes:record.bytes,sha512:record.sha512,name:record.name,mime:record.mime}),active=new Map<string,AbortController>();let cancelled=0,notice='',busy=false;
  const native={get:async(key:string,url:string,token:string)=>{const controller=new AbortController();active.set(key,controller);try{const r=await fetch(url,{headers:{Authorization:`Bearer ${token}`},redirect:'error',signal:controller.signal});return {status:r.status,encoding:'utf8',headers:Object.fromEntries(r.headers),body:await r.text()}}finally{active.delete(key)}},cancel:(key:string)=>{cancelled++;active.get(key)?.abort()}},ports:QueuePorts={binding,readRecord:async()=>JSON.parse(JSON.stringify(record)),readMarker:async k=>k===id||k===id+'p'?marker:null,writeMarker:async()=>{throw Error('unexpected write')}};const lines=readFileSync(new URL('../App.tsx',import.meta.url),'utf8').split('\n'),sync=lines.find(x=>x.startsWith('async function sync()'))?.replace('const record:OfflineUpload=','const record='),stop=lines.find(x=>x.startsWith('function stopQueueCheck('))?.replace('expected:AbortController|null','expected');assert.ok(sync&&stop);const c={queueAction:false,AbortController,queueCheckAbort:{current:null as AbortController|null},queueScanCursor:{current:null},setQueueCheckBusy:(v:boolean)=>busy=v,setQueueObservations:()=>{},base,token:refs.token,currentSession:{current:refs},api:new API(base,refs.token,native),queuePorts:ports,queueObservationMessage,runOfflineUpload,Alert:{alert:()=>assert.fail('unexpected success')},setError:(v:string)=>notice=v,setOffline:()=>{},load:async()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('cloud-pending.json')?{exists:false}:{exists:true,isDirectory:true},readDirectoryAsync:async()=>[id+'.json'],readAsStringAsync:async()=>JSON.stringify(record)}};
  try{vm.createContext(c);const work=vm.runInContext('('+sync+')()',c);await ready;assert.equal(busy,true);vm.runInContext('('+stop+')',c)(c.queueCheckAbort.current);await work;await ended;assert.equal(busy,false);assert.match(notice,/stopped.*UNKNOWN/);assert.equal(cancelled,1);assert.equal(writes,0);assert.equal(await ports.readMarker(id),marker)}finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()))}
});
test("PUBLIC loopback queue UI observes a later original after a bad entry without any write",async()=>{
  const paths:string[]=[];let record:OfflineUpload;const server=createServer((req,res)=>{paths.push(`${req.method} ${req.url}`);assert.equal(req.headers.authorization,'Bearer PUBLIC_TOKEN');res.setHeader('content-type','application/json');if(req.url==='/api/v1/session'){res.setHeader('x-cloud-object-protocols','create-once-v1');res.end(JSON.stringify({schemaVersion:1,account:'PUBLIC_OWNER',product:'cloud',scopes:['files.write'],expiresAt:'2099-01-01T00:00:00Z'}));return}res.end(JSON.stringify({outcome:'COMMITTED',objectId:'PUBLIC_OBJECT',kind:'file',version:1,binding:{bytes:record.bytes,sha512:record.sha512,sha3_512:'a'.repeat(128)}}))});server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();assert.ok(address&&typeof address!=='string');const base=`http://127.0.0.1:${address.port}/api/v1`,id='b'.repeat(32),session={base,token:'PUBLIC_TOKEN',epoch:1};record={schemaVersion:2,id,identity:{endpoint:base,account:'PUBLIC_OWNER',product:'cloud'},name:'public.txt',mime:'text/plain',content,...await binding(content),queuedAt:'2026-11-21T00:00:00Z'};const marker=JSON.stringify({schemaVersion:1,id,identity:record.identity,bytes:record.bytes,sha512:record.sha512,name:record.name,mime:record.mime}),ports:QueuePorts={binding,readMarker:async(k)=>k===id||k===id+'p'?marker:null,writeMarker:async()=>{throw Error('unexpected write')},readRecord:async()=>JSON.parse(JSON.stringify(record)),claimEntry:async()=>{throw Error('unexpected claim')}};const native={get:async(_id:string,url:string,token:string)=>{const r=await fetch(url,{headers:{Authorization:`Bearer ${token}`},redirect:'error'});return {status:r.status,encoding:'utf8',headers:Object.fromEntries(r.headers),body:await r.text()}},cancel:()=>{}};let alert='',error='',review:any=null;const line=readFileSync(new URL('../App.tsx',import.meta.url),'utf8').split('\n').find(x=>x.startsWith('async function sync()'));assert.ok(line);const c={queueAction:false,AbortController,queueCheckAbort:{current:null},queueScanCursor:{current:null},setQueueCheckBusy:()=>{},setQueueObservations:(v:any)=>review=v,base,token:session.token,currentSession:{current:session},api:new API(base,session.token,native),queuePorts:ports,queueObservationMessage,runOfflineUpload,Alert:{alert:(_:string,v:string)=>alert=v},setError:(v:string)=>error=v,setOffline:()=>{},load:async()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('cloud-pending.json')?{exists:false}:{exists:true,isDirectory:true},readDirectoryAsync:async()=>['bad',id+'.json'],readAsStringAsync:async()=>JSON.stringify(record)}};try{vm.createContext(c);await vm.runInContext('('+line.replace('const record:OfflineUpload=','const record=')+')()',c);assert.match(alert,/Server observed COMMITTED/);assert.match(alert,/UNKNOWN/);assert.match(error,/preserved/);assert.equal(review.epoch,1);assert.equal(review.items.length,1);assert.equal(review.items[0].id,id);assert.equal(review.items[0].name,'public.txt');assert.equal(review.items[0].objectId,'PUBLIC_OBJECT');assert.equal(paths.length,3);assert.ok(paths.every(p=>p.startsWith('GET ')))}finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()))}
});
test("actual online upload stores an original and refuses without CAS",async()=>{
  const app=readFileSync(new URL("../App.tsx",import.meta.url),"utf8");
  const line=app.split("\n").find(x=>x.startsWith("async function upload()"));assert.ok(line);
  const source=line.replace("const record:OfflineUpload=","const record=").replace("let identity:QueueIdentity;","let identity;");
  for(const mode of ["no-cas","switch-before","switch-after-identity"]){
    const errors:string[]=[],refs={base:identity.endpoint,token:"PUBLIC_TOKEN",epoch:0},files=new Map<string,string>(),markers=new Map<string,string>();let writes=0,loads=0;
    const id="abcdef0123456789abcdef0123456789",http=mockFetch();
    const queuePorts:QueuePorts={binding,readRecord:async()=>JSON.parse(files.get("/PUBLIC/cloud-pending-v2/"+id+".json")!),readMarker:async key=>markers.get(key)??null,writeMarker:async(key,value)=>{markers.set(key,value)}};
    const api=new API(identity.endpoint,"PUBLIC_TOKEN"),originalIdentity=api.originalIdentity.bind(api);
    api.originalIdentity=async()=>{const result=await originalIdentity();if(mode==="switch-after-identity"){refs.token="OTHER";refs.epoch++}return result};
    const context={queueAction:false,AbortController,uploadPreparation:{current:null},uploadPreparationOwner:{current:null},setUploadPreparing:()=>{},queueCheckAbort:{current:null},queueScanCursor:{current:null},setQueueCheckBusy:()=>{},setQueueObservations:()=>{},offline:false,base:refs.base,token:refs.token,currentSession:{current:refs},currentView:{current:"files"},currentParent:{current:""},loadRequest:{current:0},setError:(s:string)=>errors.push(s),api,queuePorts,prepareOfflineUpload,runOfflineUpload,readPickedFile,
      hex:()=>id,getRandomBytesAsync:async()=>new Uint8Array(16),load:async()=>{loads++},FileMode:{ReadOnly:"r"},ExpoFile:class{constructor(uri:string){assert.equal(uri,"file:///PUBLIC")}open(mode:string){assert.equal(mode,"r");const raw=Buffer.from(content,"base64");let offset=0;return {get offset(){return offset},get size(){return raw.length},readBytes(length:number){const part=raw.subarray(offset,offset+length);offset+=part.length;return part},close(){}}}},
      DocumentPicker:{getDocumentAsync:async()=>{if(mode==="switch-before"){refs.token="OTHER";refs.epoch++}return {canceled:false,assets:[{name:"PUBLIC",uri:"file:///PUBLIC",size:Buffer.from(content,"base64").length}]} }},
      FileSystem:{documentDirectory:"/PUBLIC/",EncodingType:{Base64:"base64"},getInfoAsync:async(path:string)=>path==="file:///PUBLIC"?{exists:true,isDirectory:false,size:Buffer.from(content,"base64").length,modificationTime:1}:{exists:path.endsWith("/"),isDirectory:true},makeDirectoryAsync:async()=>{},writeAsStringAsync:async(path:string,value:string)=>{writes++;files.set(path,value)},readAsStringAsync:async(path:string,options?:any)=>{if(path==="file:///PUBLIC"){assert.equal(options.position,0);assert.equal(options.length,Buffer.from(content,"base64").length+1);return content}return files.get(path)}}};
    try{
      vm.createContext(context);await vm.runInContext("("+source+")()",context);
      assert.equal(http.counts().writes,0);assert.equal(loads,0);
      if(mode==="no-cas"){assert.equal(writes,1);assert.equal(markers.size,1);const coldRecord=JSON.parse([...files.values()][0]!);assert.equal(coldRecord.id,id);assert.match(errors[0]!,/preserved.*Atomic original upload claim unavailable.*UNKNOWN/);await assert.rejects(runOfflineUpload(coldRecord,api,queuePorts),/Atomic original upload claim unavailable/);assert.equal(http.counts().writes,0);assert.equal(writes,1)}
      else{assert.equal(writes,0);assert.equal(errors.length,0)}
    }finally{http.restore()}
  }
});
test("session change after atomic claim cannot enter upload transport",async()=>{
  const {record,ports}=await fixture(),http=mockFetch();let current=true;
  const guarded:QueuePorts={...ports,isCurrent:()=>current,claimEntry:async(id,value)=>{const result=await ports.claimEntry!(id,value);current=false;return result}};
  try{await assert.rejects(runOfflineUpload(record,new API(identity.endpoint,"PUBLIC_TOKEN"),guarded),/session changed.*UNKNOWN/);assert.equal(http.counts().writes,0)}finally{http.restore()}
});
test("actual list refresh never displays results from a changed session",async()=>{
  const app=readFileSync(new URL("../App.tsx",import.meta.url),"utf8");
  const source=app.split("\n").find(x=>x.startsWith("async function load("));assert.ok(source);
  const refs={base:"PUBLIC_BASE",token:"PUBLIC_TOKEN",epoch:0};let items=0;
  const context={base:refs.base,token:refs.token,view:"files",parentId:"",currentView:{current:"files"},currentParent:{current:""},loadRequest:{current:0},filePage:{current:null},currentSelection:{current:undefined},currentSession:{current:refs},AbortController,listReadAbort:{current:null},listReadPending:{current:null},search:"",currentQuery:{current:""},queueIdentity:{current:null},setHasMore:()=>{},setMoreBusy:()=>{},setLoading:()=>{},setListError:()=>{},setOffline:()=>{},setItems:()=>{items++},
    api:{listSession:async()=>({account:"PUBLIC_OWNER",product:"cloud",snapshot:false}),listPage:async()=>{refs.token="OTHER";refs.epoch++;return {items:[{id:"PUBLIC"}],nextCursor:""}},originalIdentity:async()=>{throw Error("unexpected")}}};
  vm.createContext(context);await vm.runInContext("("+source+")()",context);assert.equal(items,0);
});
test('upload preparation can stop while selected file is being read without creating an original',async()=>{
  const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8');
  const upload=app.split('\n').find(x=>x.startsWith('async function upload()'))?.replace('const record:OfflineUpload=','const record=').replace('let identity:QueueIdentity;','let identity;');
  const stop=app.split('\n').find(x=>x.startsWith('function stopUploadPreparation('))?.replace('expected:AbortController|null','expected');
  assert.ok(upload&&stop);assert.match(app,/Stop upload preparation/);
  let reached:()=>void=()=>{},resume:()=>void=()=>{},writes=0,sends=0,busy=false,notice='';
  const reading=new Promise<void>(r=>reached=r),wait=new Promise<void>(r=>resume=r),session={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};
  const c={queueAction:false,AbortController,uploadPreparation:{current:null as AbortController|null},uploadPreparationOwner:{current:null},setUploadPreparing:(v:boolean)=>busy=v,base:session.base,token:session.token,currentSession:{current:session},currentView:{current:'files'},currentParent:{current:''},loadRequest:{current:1},setError:(s:string)=>notice=s,DocumentPicker:{getDocumentAsync:async()=>({canceled:false,assets:[{uri:'file:///PUBLIC',name:'PUBLIC',size:1}]})},readPickedFile:async(_uri:string,_size:number,_port:unknown,current:()=>boolean)=>{reached();await wait;if(!current())throw Error('Stopped');return 'YQ=='},FileSystem:{getInfoAsync:async()=>({}),writeAsStringAsync:async()=>{writes++}},ExpoFile:class{},FileMode:{ReadOnly:'r'},api:{originalIdentity:async()=>{sends++}}};
  vm.createContext(c);const pending=vm.runInContext('('+upload+')()',c);await reading;assert.equal(busy,true);const controller=c.uploadPreparation.current;assert.ok(controller);vm.runInContext('('+stop+')(uploadPreparation.current)',c);resume();await pending;assert.equal(writes,0);assert.equal(sends,0);assert.equal(busy,false);assert.match(notice,/stopped/i);assert.equal(c.uploadPreparation.current,null);
});
test('stale stop upload callback cannot cancel another preparation',()=>{
  const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),stop=app.split('\n').find(x=>x.startsWith('function stopUploadPreparation('))?.replace('expected:AbortController|null','expected');assert.ok(stop);
  const old=new AbortController(),active=new AbortController();let notices=0;const context={uploadPreparation:{current:active},setUploadPreparing:()=>{notices++},setError:()=>{notices++},old};vm.createContext(context);vm.runInContext('('+stop+')(old)',context);assert.equal(active.signal.aborted,false);assert.equal(notices,0);
});
test('old upload preparation cannot display an error in a different session',async()=>{
  const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8');const upload=app.split('\n').find(x=>x.startsWith('async function upload()'))?.replace('const record:OfflineUpload=','const record=').replace('let identity:QueueIdentity;','let identity;');assert.ok(upload);
  let resume:()=>void=()=>{},errors=0;const wait=new Promise<void>(r=>resume=r),session={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};
  const context={queueAction:false,AbortController,uploadPreparation:{current:null},uploadPreparationOwner:{current:null},setUploadPreparing:()=>{},base:session.base,token:session.token,currentSession:{current:session},currentView:{current:'files'},currentParent:{current:''},loadRequest:{current:1},setError:()=>{errors++},DocumentPicker:{getDocumentAsync:async()=>{await wait;throw Error('old picker failure')}}};
  vm.createContext(context);const pending=vm.runInContext('('+upload+')()',context);session.epoch++;session.token='OTHER';resume();await pending;assert.equal(errors,0);
});
test('new session cannot stop or relabel an old session upload preparation',()=>{
  const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),stop=app.split('\n').find(x=>x.startsWith('function stopUploadPreparation('))?.replace('expected:AbortController|null','expected');assert.ok(stop);const active=new AbortController();let notices=0;const context={uploadPreparation:{current:active},uploadPreparationOwner:{current:{base:'PUBLIC_BASE',token:'ONE',epoch:1}},currentSession:{current:{base:'PUBLIC_BASE',token:'TWO',epoch:2}},setUploadPreparing:()=>{notices++},setError:()=>{notices++},active};vm.createContext(context);vm.runInContext('('+stop+')(active)',context);assert.equal(active.signal.aborted,false);assert.equal(notices,0);
});
test('read-only review shows same-account UNKNOWN and COMMITTED without claim or send',async()=>{
  const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),line=app.split('\n').find(x=>x.startsWith('async function reviewOriginalUploads()'));assert.ok(line);assert.match(app,/Review original uploads \(read only\)/);
  const ids=['a'.repeat(32),'b'.repeat(32),'c'.repeat(32)],session={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let shown:any=null,claims=0,writes=0;
  const records=ids.map((id,i)=>({schemaVersion:2,id,name:'PUBLIC '+i,identity:{endpoint:session.base,account:i===2?'OTHER':'PUBLIC_OWNER',product:'cloud'}}));
  const c={queueAction:false,AbortController,queueCheckAbort:{current:null},originalReviewCursor:{current:null},currentOriginalReview:{current:null},setQueueCheckBusy:()=>{},setOriginalReview:(v:any)=>shown=v,base:session.base,token:session.token,currentSession:{current:session},api:{originalIdentity:async()=>({endpoint:session.base,account:'PUBLIC_OWNER',product:'cloud'})},queuePorts:{claimEntry:async()=>{claims++}},setError:()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('/')?{exists:true,isDirectory:true}:{exists:true,isDirectory:false,size:200},readDirectoryAsync:async()=>ids.map(x=>x+'.json'),readAsStringAsync:async(p:string)=>JSON.stringify(records[ids.findIndex(id=>p.includes(id))])},runOfflineUpload:async(r:any,_a:any,p:any)=>{assert.equal(p.claimEntry,undefined);if(r.id===ids[0])throw Error('UNKNOWN');return {outcome:'UNKNOWN',originalObservation:'COMMITTED',originalObjectId:'PUBLIC_OBJECT'}},Alert:{alert:()=>{writes++}}};vm.createContext(c);await vm.runInContext('('+line+')()',c);assert.equal(claims,0);assert.equal(writes,0);assert.equal(shown.items.length,2);assert.equal(shown.items[0].status,'UNKNOWN');assert.equal(shown.items[1].status,'OBSERVED_COMMITTED');assert.equal(shown.items[1].objectId,'PUBLIC_OBJECT');assert.ok(shown.items.every((v:any)=>v.id!==ids[2]));
});
test('read-only review suppresses results when verified account changes or operation is stopped',async()=>{
  const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),line=app.split('\n').find(x=>x.startsWith('async function reviewOriginalUploads()'));assert.ok(line);const id='a'.repeat(32);
  for(const mode of ['identity','abort','session']){const session={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let shown=0,identityCalls=0,claims=0;const c={queueAction:false,AbortController,queueCheckAbort:{current:null as AbortController|null},originalReviewCursor:{current:null},currentOriginalReview:{current:null},setQueueCheckBusy:()=>{},setOriginalReview:(value:any)=>{if(value)shown++},base:session.base,token:session.token,currentSession:{current:session},api:{originalIdentity:async()=>({endpoint:session.base,account:mode==='identity'&&++identityCalls===2?'OTHER':'PUBLIC_OWNER',product:'cloud'})},queuePorts:{claimEntry:()=>{claims++}},setError:()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('/')?{exists:true,isDirectory:true}:{exists:true,isDirectory:false,size:200},readDirectoryAsync:async()=>[id+'.json'],readAsStringAsync:async()=>JSON.stringify({schemaVersion:2,id,name:'PUBLIC',identity:{endpoint:session.base,account:'PUBLIC_OWNER',product:'cloud'}})},runOfflineUpload:async()=>{if(mode==='abort')c.queueCheckAbort.current!.abort();if(mode==='session')session.epoch++;return {outcome:'UNKNOWN',originalObservation:'COMMITTED',originalObjectId:'PUBLIC_OBJECT'}}};vm.createContext(c);await vm.runInContext('('+line+')()',c);assert.equal(shown,0);assert.equal(claims,0)}
});
test('read-only review caps matching records and refuses oversized local entries',async()=>{
  const line=readFileSync(new URL('../App.tsx',import.meta.url),'utf8').split('\n').find(x=>x.startsWith('async function reviewOriginalUploads()'));assert.ok(line);const ids=Array.from({length:52},(_,i)=>i.toString(16).padStart(32,'0')),session={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let shown:any=null,reads=0,observed=0;
  const c={queueAction:false,AbortController,queueCheckAbort:{current:null},originalReviewCursor:{current:null},currentOriginalReview:{current:null},setQueueCheckBusy:()=>{},setOriginalReview:(x:any)=>shown=x,base:session.base,token:session.token,currentSession:{current:session},api:{originalIdentity:async()=>({endpoint:session.base,account:'PUBLIC_OWNER',product:'cloud'})},queuePorts:{},setError:()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('/')?{exists:true,isDirectory:true}:{exists:true,isDirectory:false,size:p.includes(ids[0]!)?12582913:200},readDirectoryAsync:async()=>ids.map(id=>id+'.json'),readAsStringAsync:async(p:string)=>{reads++;return JSON.stringify({schemaVersion:2,id:ids.find(id=>p.includes(id)),name:'PUBLIC',identity:{endpoint:session.base,account:'PUBLIC_OWNER',product:'cloud'}})}},runOfflineUpload:async()=>{observed++;return {outcome:'UNKNOWN'}}};vm.createContext(c);await vm.runInContext('('+line+')()',c);assert.equal(shown.items.length,50);assert.equal(shown.more,true);assert.equal(observed,10);assert.equal(reads,51);assert.ok(shown.items.every((x:any)=>x.id!==ids[0]));
});
test('read-only review clears old results when fresh session verification fails',async()=>{
 const line=readFileSync(new URL('../App.tsx',import.meta.url),'utf8').split('\n').find(x=>x.startsWith('async function reviewOriginalUploads()'));assert.ok(line);const session={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let shown:any={epoch:1,items:[{id:'old'}]},error='';const c={queueAction:false,AbortController,queueCheckAbort:{current:null},originalReviewCursor:{current:null},currentOriginalReview:{current:null},setQueueCheckBusy:()=>{},setOriginalReview:(v:any)=>shown=v,base:session.base,token:session.token,currentSession:{current:session},api:{originalIdentity:async()=>{throw Error('unavailable')}},setError:(v:string)=>error=v};vm.createContext(c);await vm.runInContext('('+line+')()',c);assert.equal(shown,null);assert.match(error,/UNKNOWN.*preserved/);
});
test('read-only original review pages through every same-account record without sending',async()=>{
 const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),review=app.split('\n').find(x=>x.startsWith('async function reviewOriginalUploads()')),page=app.split('\n').find(x=>x.startsWith('function pageOriginalUploads('))?.replace('direction:number,expected:NonNullable<typeof originalReview>','direction,expected');assert.ok(review&&page);assert.match(app,/Next originals/);assert.match(app,/Previous originals/);
 const ids=Array.from({length:103},(_,i)=>i.toString(16).padStart(32,'0')),session={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let shown:any=null,claims=0,writes=0;
 const c:any={queueAction:false,AbortController,queueCheckAbort:{current:null},originalReviewCursor:{current:null},currentOriginalReview:{current:null},setQueueCheckBusy:()=>{},setOriginalReview:(v:any)=>{shown=v;c.currentOriginalReview.current=v},base:session.base,token:session.token,currentSession:{current:session},api:{originalIdentity:async()=>({endpoint:session.base,account:'PUBLIC_OWNER',product:'cloud'})},queuePorts:{claimEntry:async()=>{claims++}},setError:()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('/')?{exists:true,isDirectory:true}:{exists:true,isDirectory:false,size:200},readDirectoryAsync:async()=>ids.map(id=>id+'.json'),readAsStringAsync:async(p:string)=>JSON.stringify({schemaVersion:2,id:ids.find(id=>p.includes(id)),name:'PUBLIC',identity:{endpoint:session.base,account:'PUBLIC_OWNER',product:'cloud'}})},runOfflineUpload:async(_r:any,_a:any,p:any)=>{assert.equal(p.claimEntry,undefined);writes++;return {outcome:'UNKNOWN'}}};vm.createContext(c);c.reviewOriginalUploads=vm.runInContext('('+review+')',c);const move=vm.runInContext('('+page+')',c);await c.reviewOriginalUploads();const first=shown;assert.equal(first.items.length,50);assert.equal(first.more,true);await move(1,first);const second=shown;assert.equal(second.items[0].id,ids[50]);assert.equal(second.items.length,50);await move(1,second);const third=shown;assert.equal(third.items.length,3);assert.equal(third.items[2].id,ids[102]);assert.equal(third.more,false);await move(-1,third);assert.equal(shown.items[0].id,ids[50]);const old=shown;session.epoch++;await move(1,old);assert.equal(shown,old);assert.equal(claims,0);assert.equal(writes,33);
});
test('original review paging rejects a changed account and invalidates stale page actions',async()=>{
 const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),review=app.split('\n').find(x=>x.startsWith('async function reviewOriginalUploads()')),page=app.split('\n').find(x=>x.startsWith('function pageOriginalUploads('))?.replace('direction:number,expected:NonNullable<typeof originalReview>','direction,expected');assert.ok(review&&page);const id='a'.repeat(32),session={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1},old={epoch:1,account:'PUBLIC_OWNER',cursor:'',previous:[],next:id+'.json',items:[],more:true};let shown:any=old,reads=0,notice='';const c:any={queueAction:false,AbortController,queueCheckAbort:{current:null},originalReviewCursor:{current:null},currentOriginalReview:{current:old},setQueueCheckBusy:()=>{},setOriginalReview:(v:any)=>{shown=v;c.currentOriginalReview.current=v},base:session.base,token:session.token,currentSession:{current:session},api:{originalIdentity:async()=>({endpoint:session.base,account:'OTHER',product:'cloud'})},queuePorts:{},setError:(x:string)=>notice=x,FileSystem:{getInfoAsync:async()=>{reads++}}};vm.createContext(c);c.reviewOriginalUploads=vm.runInContext('('+review+')',c);const move=vm.runInContext('('+page+')',c);await move(1,old);assert.equal(shown,null);assert.equal(reads,0);assert.match(notice,/UNKNOWN/);await move(1,old);assert.equal(c.originalReviewCursor.current,null);assert.equal(reads,0);
});
test('offline local original review pages without network, claim, or current-authorization assertion',async()=>{
 const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),review=app.split('\n').find(x=>x.startsWith('async function reviewOriginalUploads()')),page=app.split('\n').find(x=>x.startsWith('function pageOriginalUploads('))?.replace('direction:number,expected:NonNullable<typeof originalReview>','direction,expected'),cached=app.split('\n').find(x=>x.startsWith('async function cachedQueueIdentity()'));assert.ok(review&&page&&cached);assert.match(app,/Review saved originals offline/);assert.match(app,/Current authorization is not checked/);
 const ids=Array.from({length:51},(_,i)=>i.toString(16).padStart(32,'0')),session={base:'https://cloud.invalid/api/v1',token:'PUBLIC_TOKEN',epoch:1};let shown:any=null,network=0,claims=0;const identity={endpoint:session.base,account:'PUBLIC_OWNER',product:'cloud'},saved=JSON.stringify({tokenHash:'a'.repeat(64),identity});
 const c:any={queueAction:false,AbortController,queueCheckAbort:{current:null},originalReviewCursor:{current:{after:'',account:'',previous:[],mode:'local'}},currentOriginalReview:{current:null},setQueueCheckBusy:()=>{},setOriginalReview:(v:any)=>{shown=v;c.currentOriginalReview.current=v},base:session.base,token:session.token,currentSession:{current:session},api:{originalIdentity:async()=>{network++;throw Error('network forbidden')}},SecureStore:{getItemAsync:async()=>saved},digestStringAsync:async()=> 'a'.repeat(64),CryptoDigestAlgorithm:{SHA256:'sha256'},canonicalCloudEndpoint:(x:string)=>x,queuePorts:{claimEntry:async()=>{claims++}},setError:()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('/')?{exists:true,isDirectory:true}:{exists:true,isDirectory:false,size:200},readDirectoryAsync:async()=>ids.map(id=>id+'.json'),readAsStringAsync:async(p:string)=>JSON.stringify({schemaVersion:2,id:ids.find(id=>p.includes(id)),name:'PUBLIC',identity})},runOfflineUpload:async()=>{network++;throw Error('network forbidden')}};vm.createContext(c);c.cachedQueueIdentity=vm.runInContext('('+cached+')',c);c.reviewOriginalUploads=vm.runInContext('('+review+')',c);const move=vm.runInContext('('+page+')',c);await c.reviewOriginalUploads();assert.equal(shown.mode,'local');assert.equal(shown.items.length,50);assert.ok(shown.items.every((x:any)=>x.status==='UNKNOWN'&&!x.objectId));await move(1,shown);assert.equal(shown.items.length,1);assert.equal(shown.items[0].id,ids[50]);assert.equal(network,0);assert.equal(claims,0);
});
test('offline review rejects stale cache and discards a changed cache or session',async()=>{
 const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),review=app.split('\n').find(x=>x.startsWith('async function reviewOriginalUploads()')),cached=app.split('\n').find(x=>x.startsWith('async function cachedQueueIdentity()'));assert.ok(review&&cached);const id='a'.repeat(32);
 for(const mode of ['token','endpoint','account-changed','session-changed','malformed']){const session={base:'https://cloud.invalid/api/v1',token:'PUBLIC_TOKEN',epoch:1},identity={endpoint:session.base,account:'PUBLIC_OWNER',product:'cloud'};let shown:any='stale',reads=0,caches=0,network=0;const c:any={queueAction:false,AbortController,queueCheckAbort:{current:null},originalReviewCursor:{current:{after:'',account:'',previous:[],mode:'local'}},currentOriginalReview:{current:null},setQueueCheckBusy:()=>{},setOriginalReview:(v:any)=>shown=v,base:session.base,token:session.token,currentSession:{current:session},api:{originalIdentity:async()=>{network++;throw Error('forbidden')}},SecureStore:{getItemAsync:async()=>{caches++;if(mode==='malformed')return '{';return JSON.stringify({tokenHash:mode==='token'?'b'.repeat(64):'a'.repeat(64),identity:{...identity,endpoint:mode==='endpoint'?'https://else.invalid/api/v1':identity.endpoint,account:mode==='account-changed'&&caches>1?'OTHER':identity.account}})}},digestStringAsync:async()=>'a'.repeat(64),CryptoDigestAlgorithm:{SHA256:'sha256'},canonicalCloudEndpoint:(x:string)=>x,queuePorts:{},setError:()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('/')?{exists:true,isDirectory:true}:{exists:true,isDirectory:false,size:200},readDirectoryAsync:async()=>[id+'.json'],readAsStringAsync:async()=>{reads++;if(mode==='session-changed')session.epoch++;return JSON.stringify({schemaVersion:2,id,name:'PUBLIC',identity})}},runOfflineUpload:async()=>{network++;throw Error('forbidden')}};vm.createContext(c);c.cachedQueueIdentity=vm.runInContext('('+cached+')',c);await vm.runInContext('('+review+')()',c);assert.equal(shown,null,mode);assert.equal(network,0);if(['token','endpoint','malformed'].includes(mode))assert.equal(reads,0)}
});
test('offline original text UI checks the marker and never sends or shows another session',async()=>{
 const {readLocalOriginalText}=await import('./local-original-preview.ts');const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),line=app.split('\n').find(x=>x.startsWith('async function previewLocalOriginal('));assert.ok(line);assert.match(app,/Saved local original · outcome UNKNOWN/);const source=line.replace('id:string,expected:NonNullable<typeof originalReview>','id,expected').replace('recordId:string','recordId');
 for(const mode of ['valid','session','marker']){const session={base:'https://cloud.invalid/api/v1',token:'PUBLIC_TOKEN',epoch:1},identity={endpoint:session.base,account:'PUBLIC_OWNER',product:'cloud'},bytes=Buffer.from('PUBLIC saved 中文'),id='a'.repeat(32),record={schemaVersion:2,id,identity,name:'public.txt',mime:'text/plain',content:bytes.toString('base64'),bytes:String(bytes.length),sha512:createHash('sha512').update(bytes).digest('hex'),queuedAt:'2026-01-01T00:00:00Z'},marker=JSON.stringify({schemaVersion:1,id,identity,bytes:record.bytes,sha512:record.sha512,name:record.name,mime:record.mime}),review={epoch:1,account:identity.account,mode:'local',items:[{id}]};let text:any=null,reads=0,network=0,error='';const c:any={AbortController,base:session.base,token:session.token,currentSession:{current:session},currentOriginalReview:{current:review},localOriginalAbort:{current:null},setLocalOriginalText:(v:any)=>text=v,setLocalOriginalError:(v:string)=>error=v,setLocalOriginalBusy:()=>{},cachedQueueIdentity:async()=>identity,FileSystem:{documentDirectory:'file:///PUBLIC/',getInfoAsync:async()=>({})},ExpoFile:class{},FileMode:{ReadOnly:'r'},readPickedFile:async()=>{reads++;if(mode==='session')session.epoch++;return Buffer.from(JSON.stringify(record)).toString('base64')},decodeBase64,decodeURIComponent,readLocalOriginalText,queuePorts:{readMarker:async()=>mode==='marker'?'bad':marker,binding:async(s:string)=>{const b=Buffer.from(s,'base64');return {bytes:String(b.length),sha512:createHash('sha512').update(b).digest('hex')}},claimEntry:()=>{network++}}};vm.createContext(c);await vm.runInContext('('+source+')',c)(id,review);assert.equal(network,0);if(mode==='valid'){assert.equal(text?.text,'PUBLIC saved 中文');assert.equal(reads,2)}else{assert.equal(text,null);if(mode==='marker')assert.match(error,/UNKNOWN/)} }
});
test('selected original can be rechecked alone without a claim or resend',async()=>{
 const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),line=app.split('\n').find(x=>x.startsWith('async function recheckOriginalUpload('))?.replace('id:string,expected:NonNullable<typeof originalReview>','id,expected');assert.ok(line);assert.match(app,/Check this original/);const id='a'.repeat(32),other='b'.repeat(32),session={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1},identity={endpoint:session.base,account:'PUBLIC_OWNER',product:'cloud'},page={epoch:1,account:identity.account,mode:'online',cursor:'',previous:[],next:'',more:false,items:[{id,name:'PUBLIC',status:'UNKNOWN',objectId:''},{id:other,name:'SECOND',status:'UNKNOWN',objectId:''}]};let shown:any=page,reads=0,claims=0;const c:any={queueAction:false,AbortController,queueCheckAbort:{current:null},currentOriginalReview:{current:page},setQueueCheckBusy:()=>{},setOriginalReview:(v:any)=>{shown=v;c.currentOriginalReview.current=v},base:session.base,token:session.token,currentSession:{current:session},api:{originalIdentity:async()=>identity},queuePorts:{claimEntry:()=>{claims++}},setError:()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async()=>({exists:true,isDirectory:false,size:200}),readAsStringAsync:async()=>{reads++;return JSON.stringify({schemaVersion:2,id,identity,name:'PUBLIC'})}},runOfflineUpload:async(r:any,_api:any,p:any)=>{assert.equal(r.id,id);assert.equal(p.claimEntry,undefined);return {outcome:'UNKNOWN',originalObservation:'COMMITTED',originalObjectId:'PUBLIC_OBJECT'}}};vm.createContext(c);await vm.runInContext('('+line+')',c)(id,page);assert.equal(reads,1);assert.equal(claims,0);assert.equal(shown.items[0].status,'OBSERVED_COMMITTED');assert.equal(shown.items[1].status,'UNKNOWN');
});
test('single original recheck preserves UNKNOWN on missing result, changed account, cancellation and stale page',async()=>{
 const line=readFileSync(new URL('../App.tsx',import.meta.url),'utf8').split('\n').find(x=>x.startsWith('async function recheckOriginalUpload('))?.replace('id:string,expected:NonNullable<typeof originalReview>','id,expected');assert.ok(line);const id='a'.repeat(32);
 for(const mode of ['not-found','account','cancel','session','stale']){const session={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1},identity={endpoint:session.base,account:'PUBLIC_OWNER',product:'cloud'},page={epoch:1,account:identity.account,mode:'online',items:[{id,name:'PUBLIC',status:'OBSERVED_COMMITTED',objectId:'OLD'}]};let shown:any=page,identities=0,claims=0,notice='';const c:any={queueAction:false,AbortController,queueCheckAbort:{current:null},currentOriginalReview:{current:mode==='stale'?{...page}:page},setQueueCheckBusy:()=>{},setOriginalReview:(v:any)=>{shown=v;c.currentOriginalReview.current=v},base:session.base,token:session.token,currentSession:{current:session},api:{originalIdentity:async()=>{identities++;return {...identity,account:mode==='account'&&identities===2?'OTHER':identity.account}}},queuePorts:{claimEntry:()=>{claims++}},setError:(v:string)=>notice=v,FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async()=>({exists:true,isDirectory:false,size:200}),readAsStringAsync:async()=>JSON.stringify({schemaVersion:2,id,identity,name:'PUBLIC'})},runOfflineUpload:async()=>{if(mode==='cancel')c.queueCheckAbort.current.abort();if(mode==='session')session.epoch++;throw Error('original unavailable')}};vm.createContext(c);await vm.runInContext('('+line+')',c)(id,page);assert.equal(claims,0,mode);if(mode==='stale'){assert.equal(identities,0);assert.equal(shown,page)}else if(mode==='account'){assert.equal(shown,null);assert.match(notice,/UNKNOWN/)}else{assert.equal(shown.items[0].status,'UNKNOWN');assert.equal(shown.items[0].objectId,'')}}
});
test('historical original opens a freshly authorized current file even outside the loaded list',async()=>{
 const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),line=app.split('\n').find(x=>x.startsWith('async function openCurrentOriginalUpload('))?.replace('objectID:string,expected:NonNullable<typeof originalReview>','objectID,expected');assert.ok(line);assert.match(app,/Open current file/);const id='PUBLIC_OBJECT',session={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1},page={epoch:1,account:'PUBLIC_OWNER',mode:'online',items:[{id:'a'.repeat(32),status:'OBSERVED_COMMITTED',objectId:id}]},file={id,kind:'file',name:'PUBLIC',version:2};
 for(const mode of ['valid','session','selection','denied','unknown']){let opened:any=null,accesses=0,reads=0,errors=0;const opening={current:3},selected={current:undefined as any},c:any={AbortController,base:session.base,token:session.token,currentSession:{current:session},currentOriginalReview:{current:page},originalOpenAbort:{current:null},setOriginalOpenError:(v:string)=>{if(v)errors++},setOriginalOpenBusy:()=>{},selectionEpoch:opening,currentSelection:selected,loadRequest:{current:5},api:{},readCurrentOriginalObject:async()=>{reads++;if(mode==='session')session.epoch++;if(mode==='selection')opening.current++;if(mode==='denied')throw Error('denied');return file},downloadAbort:{current:null},accessAbort:{current:null},linkObservationAbort:{current:null},versionAbort:{current:null},accessReceiptAbort:{current:null},versionRequest:{current:0},accessRequest:{current:0},accessReceiptRequest:{current:0},setAccessBusy:()=>{},setObservationBusy:()=>{},setObservationNote:()=>{},setVersionBusy:()=>{},setVersionError:()=>{},setDownloadError:()=>{},setAccessReceiptBusy:()=>{},setVersionList:()=>{},setAccessData:()=>{},setSelected:(o:any)=>opened=o,setAIResult:()=>{},access:async()=>{accesses++}};if(mode==='unknown')page.items[0]!.status='UNKNOWN';vm.createContext(c);await vm.runInContext('('+line+')',c)(id,page);if(mode==='valid'){assert.equal(opened,file);assert.equal(accesses,1);assert.equal(reads,1)}else{assert.equal(opened,null);assert.equal(accesses,0);if(mode==='unknown')assert.equal(reads,0);if(mode==='denied')assert.equal(errors,1)}session.epoch=1;page.items[0]!.status='OBSERVED_COMMITTED'}
});
test('page labels entries beyond the ten automatic observations UNKNOWN and unchecked',async()=>{
 const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8'),line=app.split('\n').find(x=>x.startsWith('async function reviewOriginalUploads()'));assert.ok(line);assert.match(app,/UNKNOWN · not checked yet/);const ids=Array.from({length:12},(_,i)=>i.toString(16).padStart(32,'0')),session={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let shown:any=null,calls=0;const c={queueAction:false,AbortController,queueCheckAbort:{current:null},originalReviewCursor:{current:null},currentOriginalReview:{current:null},setQueueCheckBusy:()=>{},setOriginalReview:(x:any)=>shown=x,base:session.base,token:session.token,currentSession:{current:session},api:{originalIdentity:async()=>({endpoint:session.base,account:'PUBLIC_OWNER',product:'cloud'})},queuePorts:{},setError:()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('/')?{exists:true,isDirectory:true}:{exists:true,isDirectory:false,size:200},readDirectoryAsync:async()=>ids.map(id=>id+'.json'),readAsStringAsync:async(p:string)=>JSON.stringify({schemaVersion:2,id:ids.find(id=>p.includes(id)),name:'PUBLIC',identity:{endpoint:session.base,account:'PUBLIC_OWNER',product:'cloud'}})},runOfflineUpload:async()=>{calls++;return {outcome:'UNKNOWN'}}};vm.createContext(c);await vm.runInContext('('+line+')()',c);assert.equal(calls,10);assert.equal(shown.items.length,12);assert.equal(shown.items[9].checked,true);assert.equal(shown.items[10].checked,false);assert.equal(shown.items[10].status,'UNKNOWN');
});
test('Sync processes bounded batches and resumes later originals without retrying earlier UNKNOWN',async()=>{
 const line=readFileSync(new URL('../App.tsx',import.meta.url),'utf8').split('\n').find(x=>x.startsWith('async function sync()'));assert.ok(line);const source=line.replace('const record:OfflineUpload=','const record='),ids=Array.from({length:23},(_,i)=>i.toString(16).padStart(32,'0')),refs={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let calls:string[]=[],alerts:string[]=[],claims=0,shown:any=null;const c:any={queueAction:false,AbortController,queueCheckAbort:{current:null},queueScanCursor:{current:null},setQueueCheckBusy:()=>{},setQueueObservations:(v:any)=>shown=v,base:refs.base,token:refs.token,currentSession:{current:refs},api:{},queuePorts:{claimEntry:async()=>{claims++}},queueObservationMessage,Alert:{alert:(_:string,v:string)=>alerts.push(v)},setError:()=>{},setOffline:()=>{},load:async()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('cloud-pending.json')?{exists:false}:{exists:true,isDirectory:true},readDirectoryAsync:async()=>ids.map(id=>id+'.json'),readAsStringAsync:async(p:string)=>JSON.stringify({id:ids.find(id=>p.includes(id)),name:'PUBLIC'})},runOfflineUpload:async(r:any)=>{calls.push(r.id);return {outcome:'UNKNOWN',originalObservation:'COMMITTED',originalObjectId:'PUBLIC_OBJECT'}}};vm.createContext(c);const run=vm.runInContext('('+source+')',c);await run();assert.equal(calls.length,10);assert.match(alerts.at(-1)!,/next group/i);await run();assert.equal(calls.length,20);assert.equal(shown.items.length,20);await run();assert.equal(calls.length,23);assert.equal(new Set(calls).size,23);assert.equal(shown.items.length,23);assert.equal(claims,0);
});
test('a failed earlier Sync batch disables later claims until the scan ends',async()=>{
 const line=readFileSync(new URL('../App.tsx',import.meta.url),'utf8').split('\n').find(x=>x.startsWith('async function sync()'));assert.ok(line);const ids=Array.from({length:12},(_,i)=>i.toString(16).padStart(32,'0')),refs={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let calls=0,claims=0;const c:any={queueAction:false,AbortController,queueCheckAbort:{current:null},queueScanCursor:{current:null},setQueueCheckBusy:()=>{},setQueueObservations:()=>{},base:refs.base,token:refs.token,currentSession:{current:refs},api:{},queuePorts:{claimEntry:async()=>{claims++}},queueObservationMessage,Alert:{alert:()=>{}},setError:()=>{},setOffline:()=>{},load:async()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('cloud-pending.json')?{exists:false}:{exists:true,isDirectory:true},readDirectoryAsync:async()=>ids.map(id=>id+'.json'),readAsStringAsync:async(p:string)=>JSON.stringify({id:ids.find(id=>p.includes(id)),name:'PUBLIC'})},runOfflineUpload:async(_r:any,_api:any,ports:any)=>{calls++;if(calls===1)throw Error('UNKNOWN');assert.equal(ports.claimEntry,undefined);return {outcome:'UNKNOWN'}}};vm.createContext(c);const run=vm.runInContext('('+line.replace('const record:OfflineUpload=','const record=')+')',c);await run();await run();assert.equal(calls,12);assert.equal(claims,0);assert.equal(c.queueScanCursor.current,null);
});
test('Sync cursor is discarded on session replacement and when the directory disappears',async()=>{
 const line=readFileSync(new URL('../App.tsx',import.meta.url),'utf8').split('\n').find(x=>x.startsWith('async function sync()'));assert.ok(line);const ids=Array.from({length:11},(_,i)=>i.toString(16).padStart(32,'0')),first={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let calls:string[]=[],present=true;const c:any={queueAction:false,AbortController,queueCheckAbort:{current:null},queueScanCursor:{current:null},setQueueCheckBusy:()=>{},setQueueObservations:()=>{},base:first.base,token:first.token,currentSession:{current:first},api:{},queuePorts:{},queueObservationMessage,Alert:{alert:()=>{}},setError:()=>{},setOffline:()=>{},load:async()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('cloud-pending.json')?{exists:false}:{exists:present,isDirectory:true},readDirectoryAsync:async()=>ids.map(id=>id+'.json'),readAsStringAsync:async(p:string)=>JSON.stringify({id:ids.find(id=>p.includes(id)),name:'PUBLIC'})},runOfflineUpload:async(r:any)=>{calls.push(r.id);return {outcome:'UNKNOWN'}}};vm.createContext(c);const run=vm.runInContext('('+line.replace('const record:OfflineUpload=','const record=')+')',c);await run();assert.equal(calls.length,10);c.currentSession.current={...first,epoch:2};await run();assert.equal(calls.length,20);assert.equal(calls[10],ids[0]);present=false;await run();assert.equal(c.queueScanCursor.current,null);
});
test('late Sync storage error cannot mark a replacement account offline',async()=>{
 const line=readFileSync(new URL('../App.tsx',import.meta.url),'utf8').split('\n').find(x=>x.startsWith('async function sync()'));assert.ok(line);const refs={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let errors=0,offline=0;const c:any={queueAction:false,AbortController,queueCheckAbort:{current:null},queueScanCursor:{current:null},setQueueCheckBusy:()=>{},setQueueObservations:()=>{},base:refs.base,token:refs.token,currentSession:{current:refs},api:{},queuePorts:{},queueObservationMessage,Alert:{alert:()=>{}},setError:()=>errors++,setOffline:()=>offline++,load:async()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>p.endsWith('cloud-pending.json')?{exists:false}:{exists:true,isDirectory:true},readDirectoryAsync:async()=>{refs.token='OTHER';refs.epoch++;throw Error('old storage failure')}}};vm.createContext(c);await vm.runInContext('('+line.replace('const record:OfflineUpload=','const record=')+')()',c);assert.equal(errors,0);assert.equal(offline,0);
});
test('a between-batch storage failure keeps later claims disabled for this scan',async()=>{
 const line=readFileSync(new URL('../App.tsx',import.meta.url),'utf8').split('\n').find(x=>x.startsWith('async function sync()'));assert.ok(line);const ids=Array.from({length:11},(_,i)=>i.toString(16).padStart(32,'0')),refs={base:'PUBLIC_BASE',token:'PUBLIC_TOKEN',epoch:1};let fail=false,calls=0,lastClaim:any="NOT_OBSERVED";const c:any={queueAction:false,AbortController,queueCheckAbort:{current:null},queueScanCursor:{current:null},setQueueCheckBusy:()=>{},setQueueObservations:()=>{},base:refs.base,token:refs.token,currentSession:{current:refs},api:{},queuePorts:{claimEntry:async()=>{}},queueObservationMessage,Alert:{alert:()=>{}},setError:()=>{},setOffline:()=>{},load:async()=>{},FileSystem:{documentDirectory:'/PUBLIC/',getInfoAsync:async(p:string)=>{if(p.endsWith('cloud-pending.json'))return {exists:false};if(fail)throw Error('disk unavailable');return {exists:true,isDirectory:true}},readDirectoryAsync:async()=>ids.map(id=>id+'.json'),readAsStringAsync:async(p:string)=>JSON.stringify({id:ids.find(id=>p.includes(id)),name:'PUBLIC'})},runOfflineUpload:async(_r:any,_api:any,p:any)=>{calls++;if(calls===11)lastClaim=p.claimEntry;return {outcome:'UNKNOWN'}}};vm.createContext(c);const run=vm.runInContext('('+line.replace('const record:OfflineUpload=','const record=')+')',c);await run();fail=true;await run();fail=false;await run();assert.equal(calls,11);assert.equal(lastClaim,undefined);
});
