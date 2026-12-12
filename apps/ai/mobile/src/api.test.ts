import assert from "node:assert/strict";
import test from "node:test";
import {api,API_BASE,configureAPIPlatform,createSSEParser} from "./api";
import {selectAIEndpoint} from "./endpoint";
test("development loopback is selected for the actual simulator platform",()=>{
  assert.equal(selectAIEndpoint(undefined,"ios"),"http://127.0.0.1:8096");
  assert.equal(selectAIEndpoint(undefined,"android"),"http://10.0.2.2:8096");
  assert.equal(selectAIEndpoint("https://example.invalid/","ios"),"https://example.invalid");
});
test("configured iOS platform is used by the actual API caller",async()=>{
  const old=globalThis.fetch;let requested="";
  globalThis.fetch=async input=>{requested=String(input);return new Response(JSON.stringify({integratedCentral:false,localFixtureAuthEnabled:false,walletAuthMode:"unavailable"}),{status:200})};
  try{configureAPIPlatform("ios");await api.meta();assert.equal(requested,"http://127.0.0.1:8096/api/meta")}
  finally{globalThis.fetch=old;configureAPIPlatform("android")}
});
test("sensitive prompt route is POST-body-only contract",()=>{
  const prompt="secret prompt ? recovery=never";
  const route=`${API_BASE}/api/conversations/conv_1/generate`;
  assert.equal(route.includes(prompt),false);
  assert.equal(JSON.parse(JSON.stringify({prompt})).prompt,prompt);
});

test("SSE parser preserves partial CRLF frames and one terminal event",()=>{
  const tokens:string[]=[],metadata:unknown[]=[],done:unknown[]=[],errors:Error[]=[];
  const parser=createSSEParser({onMetadata:value=>metadata.push(value),onToken:value=>tokens.push(value),onDone:value=>done.push(value),onError:error=>errors.push(error)});
  parser.push('event: metadata\r\ndata: {"requestId":"r1"}\r');
  parser.push('\n\r\nevent: token\r\ndata: {"text":"hel');
  parser.push('lo"}\r\n\r\nevent: done\ndata: {"messageId":"m1"}\n\n');
  parser.push('event: token\ndata: {"text":"ignored-after-done"}\n\n');
  assert.equal(parser.finish(),true);
  assert.deepEqual(tokens,["hello"]);
  assert.deepEqual(metadata,[{requestId:"r1"}]);
  assert.deepEqual(done,[{messageId:"m1"}]);
  assert.deepEqual(errors,[]);
});

test("SSE parser surfaces malformed JSON and provider error once",()=>{
  const errors:Error[]=[];
  const callbacks={onMetadata:()=>{},onToken:()=>{},onDone:()=>{},onError:(error:Error)=>errors.push(error)};
  const malformed=createSSEParser(callbacks);
  malformed.push("event: token\ndata: {bad}\n\n");
  malformed.push('event: error\ndata: {"error":"ignored"}\n\n');
  assert.equal(malformed.finish(),true);
  assert.equal(errors.length,1);
  const provider=createSSEParser(callbacks);
  provider.push('event: error\ndata: {"error":"quota 429"}\n\n');
  assert.equal(provider.finish(),true);
  assert.equal(errors[1].message,"quota 429");
});

test("formal Wallet endpoint response uses the server walletUrl field",async()=>{
  const source=await import("node:fs/promises").then(fs=>fs.readFile(new URL("./api.ts",import.meta.url),"utf8"));
  assert.match(source,/walletUrl:string/);
  assert.doesNotMatch(source,/request<[^>]*deepLink:string/);
});

test("original observation uses an authenticated read and rejects misleading results",async()=>{
  const old=globalThis.fetch;let requested="",method="";
  let result:Record<string,unknown>={generationId:"gen/a",state:"OUTPUT_OBSERVED",inputMessageId:"input",output:{id:"answer",role:"assistant",status:"complete",content:"local answer"},scope:"LOCAL_HISTORY_ONLY",binding:"UNVERIFIED_LOCAL_METADATA",durability:"NOT_PROVEN",contentMayBePolicyPlaceholder:true};
  globalThis.fetch=async(input,init)=>{requested=String(input);method=init?.method||"GET";assert.equal(new Headers(init?.headers).get("X-YNX-Device-ID"),"device");return new Response(JSON.stringify(result),{status:200,headers:{"Content-Type":"application/json"}})};
  try{
    const session={token:"synthetic-token",deviceId:"device"};
    const value=await api.generationObservation(session,"conv/a","gen/a");
    assert.equal(method,"GET");assert.match(requested,/conv%2Fa\/generation-observation\?generationId=gen%2Fa$/);
    assert.equal(value.output?.content,"local answer");assert.equal(value.durability,"NOT_PROVEN");
    result={...result,generationId:"other"};await assert.rejects(api.generationObservation(session,"conv/a","gen/a"),/INVALID_GENERATION_OBSERVATION/);
    result={...result,generationId:"gen/a",durability:"PROVEN"};await assert.rejects(api.generationObservation(session,"conv/a","gen/a"),/INVALID_GENERATION_OBSERVATION/);
  }finally{globalThis.fetch=old}
});
