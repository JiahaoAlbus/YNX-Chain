import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {API,ListSnapshotConflict} from "./api.ts";

test("native directory browsing negotiates and preserves the snapshot; conflicts remain specific",async()=>{
  const calls:string[]=[],snapshot="v1_"+"a".repeat(64);let mode="normal";
  const native={get:async(_id:string,url:string,token:string)=>{calls.push(url);assert.equal(token,"PUBLIC_TOKEN");const u=new URL(url);let status=200,headers:Record<string,string>={},value:any;
    if(u.pathname.endsWith("/session")){headers["x-cloud-object-protocols"]="list-snapshot-v1";value={schemaVersion:1,product:"cloud",account:"PUBLIC",scopes:["files.read"],expiresAt:"2099-01-01T00:00:00Z"}}
    else {assert.equal(u.searchParams.get("limit"),"200");if(mode==="conflict"||mode==="other409"){status=409;value={error:mode==="conflict"?"file listing changed; refresh the folder":"other"}}else value={items:[],snapshot};}
    return {status,headers,encoding:"utf8",body:JSON.stringify(value)}},cancel:()=>{}};
  const api=new API("https://cloud.invalid/api/v1","PUBLIC_TOKEN",native);assert.equal((await api.listSession()).snapshot,true);assert.equal((await api.listPage("files","","","",undefined,"begin")).snapshot,snapshot);
  mode="conflict";await assert.rejects(api.listPage("files","","","",undefined,"begin"),ListSnapshotConflict);mode="other409";await assert.rejects(api.listPage("files","","","",undefined,"begin"),e=>e instanceof Error&&!(e instanceof ListSnapshotConflict));assert.equal(calls.length,4);
});

test("native session limits, missing bridge and cancellation fail closed",async()=>{
  const base="https://cloud.invalid/api/v1",token="PUBLIC_TOKEN";await assert.rejects(new API(base,token,null).listSession());
  const oversized={get:async()=>({status:200,headers:{},encoding:"utf8",body:" ".repeat(32769)}),cancel:()=>{}};await assert.rejects(new API(base,token,oversized).listSession());
  const controller=new AbortController();let cancelled=0;const pending=new API(base,token,{get:()=>new Promise(()=>{}),cancel:()=>{cancelled++}}).listPage("files","","","",controller.signal,"begin");controller.abort();await assert.rejects(pending);assert.equal(cancelled,1);
});

test("invalid 200 snapshot is a conflict; invalid unrelated 409 is not",async()=>{
  let status=200;const api=new API("https://cloud.invalid/api/v1","PUBLIC_TOKEN",{get:async()=>({status,headers:{},encoding:"utf8",body:"{"}),cancel:()=>{}});
  await assert.rejects(api.listPage("files","","","",undefined,"begin"),ListSnapshotConflict);status=409;await assert.rejects(api.listPage("files","","","",undefined,"begin"),e=>e instanceof Error&&!(e instanceof ListSnapshotConflict));
});

test("PUBLIC loopback directory browsing uses a bounded bridge stand-in and read-only requests",async()=>{
  const paths:string[]=[],snapshot="v1_"+"c".repeat(64);let changed=false;
  const server=createServer((req,res)=>{paths.push(`${req.method} ${req.url}`);assert.equal(req.headers.authorization,"Bearer PUBLIC_TOKEN");res.setHeader("content-type","application/json");if(req.url==="/api/v1/session"){res.setHeader("x-cloud-object-protocols","list-snapshot-v1");res.end(JSON.stringify({schemaVersion:1,account:"PUBLIC",product:"cloud",scopes:["files.read"],expiresAt:"2099-01-01T00:00:00Z"}));return}if(changed){res.writeHead(409).end(JSON.stringify({error:"file listing changed; refresh the folder"}));return}res.end(JSON.stringify({items:[],snapshot}))});server.listen(0,"127.0.0.1");await once(server,"listening");const address=server.address();assert.ok(address&&typeof address!=="string");
  const native={get:async(_id:string,url:string,token:string)=>{const response=await fetch(url,{headers:{Authorization:`Bearer ${token}`},redirect:"error"});return {status:response.status,headers:Object.fromEntries(response.headers),body:await response.text(),encoding:"utf8"}},cancel:()=>{}};
  try{const api=new API(`http://127.0.0.1:${address.port}/api/v1`,"PUBLIC_TOKEN",native);assert.equal((await api.listSession()).snapshot,true);assert.equal((await api.listPage("files","","","*中",undefined,"begin")).snapshot,snapshot);changed=true;await assert.rejects(api.listPage("files","","","",undefined,"begin"),ListSnapshotConflict);assert.equal(paths.length,3);assert.ok(paths.every(p=>p.startsWith("GET ")))}finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()))}
});
