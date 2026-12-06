import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {runInNewContext} from "node:vm";
import {NativeContractClient,parseBFTNativeContract,bftNativeReadMethods,parseNativeContractArtifact} from "./nativeContract";

const target="0x"+"1".repeat(40),origin="https://rpc-testnet.ynxweb4.com",guard=()=>{};
const artifact={address:target,name:"Original contract",sourceHash:"a".repeat(64),artifactHash:"b".repeat(64),bytecodeHash:"c".repeat(64),deployedBytecodeHash:"d".repeat(64),
  artifactKind:"source-analyzer-artifact",runtimeMode:"deterministic-devnet-pure-view-runtime",limitations:["Local analyzer literal returns only; no remote public proof"],
  functions:[{name:"readValue",signature:"readValue()",selector:"0x56e5e2f3",stateMutability:"view"}]};
const result={address:target,function:"readValue",signature:"readValue()",selector:"0x56e5e2f3",returnValue:"12",encodedResult:"0x"+"0".repeat(63)+"c",
  artifactKind:artifact.artifactKind,runtimeMode:artifact.runtimeMode,executionStatus:"source_analyzer_literal_return",bytecodeSelectorMatched:false,limitations:artifact.limitations};
// Standard Go encoding/json + SHA-256 generated this synthetic record using the
// original public pinned bytecode. This is not a remote node/state receipt.
const bft=JSON.parse(readFileSync(new URL("./testdata/bft-contract-go-audit-v1.json",import.meta.url),"utf8"));
// Public pinned ERC-20 bytecode with synthetic account/height/audit fields;
// this fixture is not an observation of a deployed contract.
const bftToken=JSON.parse(readFileSync(new URL("./testdata/bft-erc20-public-audit-v1.json",import.meta.url),"utf8"));
function fixture(meta:unknown=artifact,read:unknown=result){
  const calls:{route:string;method:string;body:any}[]=[];
  const client=new NativeContractClient(origin,async(url,init)=>{
    const route=url.slice(origin.length),body=init.body===undefined?null:JSON.parse(String(init.body));calls.push({route,method:init.method!,body});
    assert.equal(init.redirect,"error");assert.equal(init.credentials,"omit");
    return new Response(JSON.stringify(route==="/evm"?{jsonrpc:"2.0",id:body.id,result:"0x1917"}:route==="/ide/call"?read:meta));
  });return {client,calls};
}
test("legacy metadata preserves the original analyzer selector separately from Keccak bytecode metadata",async()=>{
  const analyzer={...artifact,functions:[{...artifact.functions[0],selector:"0x56e5e2f3",selectorSource:"local-deterministic-source-signature"}]};
  assert.equal(parseNativeContractArtifact(analyzer,target).functions[0]!.selector,"0x56e5e2f3");
  const pinned={...analyzer,artifactKind:"pinned-solc-bytecode-artifact",runtimeMode:"hardhat-artifact-local-evm-opcode-staticcall-subset",
    functions:[{...analyzer.functions[0],selector:"0x82da2e57",selectorSource:"hardhat-ethers-keccak-selector-metadata",bytecodeSelectorMatched:true}]};
  assert.equal(parseNativeContractArtifact(pinned,target).functions[0]!.selector,"0x82da2e57");
  for(const meta of [
    {...analyzer,functions:[{...analyzer.functions[0],selector:"0x82da2e57"}]},
    {...analyzer,functions:[{...analyzer.functions[0],selectorSource:"hardhat-ethers-keccak-selector-metadata"}]},
    {...pinned,functions:[{...pinned.functions[0],selector:"0x56e5e2f3"}]},
    {...pinned,functions:[{...pinned.functions[0],selectorSource:"local-deterministic-source-signature"}]},
  ]){
    const f=fixture(meta);await assert.rejects(()=>f.client.read(target,"readValue",guard),/NATIVE_CONTRACT_INVALID_RESPONSE/);
    assert.equal(f.calls.some(call=>call.route==="/ide/call"),false);
  }
});
test("source analyzer metadata and results cannot assert a solc bytecode selector match",async()=>{
  const meta={...artifact,functions:[{...artifact.functions[0],selector:"0x56e5e2f3"}]};
  assert.throws(()=>parseNativeContractArtifact({...meta,functions:[{...meta.functions[0],bytecodeSelectorMatched:true}]},target),/NATIVE_CONTRACT_INVALID_RESPONSE/);
  const f=fixture(meta,{...result,selector:"0x56e5e2f3",bytecodeSelectorMatched:true});
  await assert.rejects(()=>f.client.read(target,"readValue",guard),/NATIVE_CONTRACT_READ_BINDING_MISMATCH/);
});
test("actual original Go analyzer artifacts and uint/bool results are consumed without Ethereum relabelling",async()=>{
  const generated=JSON.parse(readFileSync(new URL("./testdata/source-analyzer-go-v1.json",import.meta.url),"utf8"));
  const meta=parseNativeContractArtifact(generated.artifact,generated.artifact.address);
  assert.deepEqual(meta.functions.map(row=>row.selector),["0xc0a40ef8","0x1350e754"]);
  for(const value of generated.reads){
    const f=fixture(generated.artifact,value),read=await f.client.read(generated.artifact.address,value.selector,guard);
    assert.equal(read.returnValue,value.function==="ping"?"7":"true");assert.equal(read.encodedResult,value.encodedResult);
    assert.equal(read.bytecodeSelectorMatched,false);assert.equal(read.executionEngine,null);assert.equal(read.executionStatus,"source_analyzer_literal_return");
    assert.equal(f.calls.some(call=>call.route==="/ide/deploy"||call.route==="/ide/execute"||call.route.startsWith("/ide/contracts/")),false);
  }
});
test("native pure/view reads use original contract lookup and IDE read-only route, not Ethereum simulation",async()=>{
  const f=fixture(),read=await f.client.read(target,"readValue()",guard);
  assert.equal(read.truthfulStatus,"native-local-pure-view-read-no-sign-no-broadcast");
  assert.equal(read.executionStatus,"source_analyzer_literal_return");assert.equal(read.opcodeStepCount,null);
  assert.deepEqual(f.calls.map(c=>c.route),["/evm","/contracts/"+target,"/ide/call","/contracts/"+target,"/evm"]);
  assert.deepEqual(f.calls[2]!.body,{address:target,function:"readValue()"});
  assert.equal(f.calls.some(c=>c.body?.method==="eth_getCode"||c.body?.method==="eth_estimateGas"||c.route==="/ide/execute"),false);
});
test("write functions, missing ABI arguments and ambiguous functions cannot reach the call route",async()=>{
  for(const functions of [[{...artifact.functions[0],stateMutability:"nonpayable"}],[{...artifact.functions[0],inputs:[{name:"owner",type:"address"}]}],[...artifact.functions,...artifact.functions]]){
    const f=fixture({...artifact,functions});await assert.rejects(()=>f.client.read(target,"readValue",guard));
    assert.equal(f.calls.some(c=>c.route==="/ide/call"),false);
  }
});
test("wrong origin response, chain, address and unsupported runtime fail closed",async()=>{
  for(const patch of [{address:"0x"+"2".repeat(40)},{runtimeMode:"full-evm"},{artifactKind:"future-runtime"},{artifactHash:"not-a-hash"}]){
    const f=fixture({...artifact,...patch});await assert.rejects(()=>f.client.read(target,"readValue",guard));
    assert.equal(f.calls.some(c=>c.route==="/ide/call"),false);
  }
  const other=new NativeContractClient(origin,async(_url,init)=>new Response(JSON.stringify({jsonrpc:"2.0",id:JSON.parse(String(init.body)).id,result:"0x1"})));
  await assert.rejects(()=>other.lookup(target,guard),/NATIVE_CONTRACT_CHAIN_MISMATCH/);
});
test("read response must bind ABI/runtime and cannot smuggle a write result or invented EVM claim",async()=>{
  for(const patch of [{address:"0x"+"2".repeat(40)},{signature:"other()"},{selector:"0x00000000"},{executionStatus:"full_evm_success"},
    {transactionHash:"0x"+"f".repeat(64)},{storageWrites:[]},{executionEngine:"arbitrary-engine"},{encodedResult:"0xABC"}]){
    const f=fixture(artifact,{...result,...patch});await assert.rejects(()=>f.client.read(target,"readValue",guard));
  }
});
test("pinned bytecode subset must retain selector match and bounded interpreter evidence",async()=>{
  const meta={...artifact,functions:artifact.functions.map(row=>({...row,selector:"0x82da2e57",bytecodeSelectorMatched:true})),artifactKind:"pinned-solc-bytecode-artifact",runtimeMode:"hardhat-artifact-local-evm-opcode-staticcall-subset"};
  const read={...result,selector:"0x82da2e57",artifactKind:meta.artifactKind,runtimeMode:meta.runtimeMode,executionStatus:"evm_opcode_interpreter_staticcall_subset",bytecodeSelectorMatched:true,executionEngine:"local-bounded-evm-opcode-interpreter",opcodeStepCount:24};
  assert.equal((await fixture(meta,read).client.read(target,"readValue",guard)).opcodeStepCount,24);
  for(const patch of [{bytecodeSelectorMatched:false},{opcodeStepCount:0},{executionEngine:"remote-evm"}])await assert.rejects(()=>fixture(meta,{...read,...patch}).client.read(target,"readValue",guard));
  const unmatched=fixture({...meta,functions:meta.functions.map(row=>({...row,bytecodeSelectorMatched:false}))},read);
  await assert.rejects(()=>unmatched.client.read(target,"readValue",guard),/NATIVE_CONTRACT_SELECTOR_NOT_MATCHED/);
  assert.equal(unmatched.calls.some(c=>c.route==="/ide/call"),false);
});
test("late cancelled reads and transports ignoring abort cannot publish or wait forever",async()=>{
  let active=true;
  const changed=new NativeContractClient(origin,async(_url,init)=>{active=false;return new Response(JSON.stringify({jsonrpc:"2.0",id:JSON.parse(String(init.body)).id,result:"0x1917"}))});
  await assert.rejects(()=>changed.lookup(target,()=>{if(!active)throw new Error("cancelled")}),/cancelled/);
  let release!:()=>void;const hung=new NativeContractClient(origin,async()=>new Promise(resolve=>{release=()=>resolve(new Response('{}'))}),5);
  await assert.rejects(()=>hung.lookup(target,guard),/NATIVE_CONTRACT_READ_TIMEOUT/);
  release();await new Promise(resolve=>setImmediate(resolve));
});
test("oversized contract streams stop at the response limit without waiting for the rest",async()=>{
  let reads=0,cancelled=false;
  const stream=new ReadableStream<Uint8Array>({
    pull(controller){reads++;if(reads===1)controller.enqueue(new Uint8Array(524289));else return new Promise<void>(()=>{})},
    cancel(){cancelled=true},
  },{highWaterMark:0});
  const client=new NativeContractClient(origin,async()=>new Response(stream),50);
  await assert.rejects(()=>client.lookup(target,guard),/NATIVE_CONTRACT_RESPONSE_TOO_LARGE/);
  assert.equal(reads,1);assert.equal(cancelled,true);
});
test("contract stream preserves split UTF-8 and the original character limit",async()=>{
  const client=new NativeContractClient(origin,async(url,init)=>{
    if(url.endsWith("/contracts/"+target))return new Response(JSON.stringify(artifact));
    const id=JSON.parse(String(init.body)).id;
    const bytes=new TextEncoder().encode(JSON.stringify({jsonrpc:"2.0",id,result:"0x1917",ignored:"界".repeat(50000)}));
    assert.ok(bytes.length>131072);
    let offset=0;return new Response(new ReadableStream<Uint8Array>({pull(controller){
      if(offset===bytes.length){controller.close();return}const end=Math.min(offset+4097,bytes.length);
      controller.enqueue(bytes.subarray(offset,end));offset=end;
    }}));
  });
  assert.equal((await client.lookup(target,guard)).address,target);
});
test("contract streams reject malformed UTF-8 instead of displaying replacement text",async()=>{
  const client=new NativeContractClient(origin,async(url,init)=>{
    if(!url.endsWith("/contracts/"+target))return new Response(JSON.stringify({jsonrpc:"2.0",id:JSON.parse(String(init.body)).id,result:"0x1917"}));
    const bytes=new TextEncoder().encode(JSON.stringify({...artifact,name:"badXname"}));
    const position=Buffer.from(bytes).indexOf(Buffer.from("badXname"))+3;bytes[position]=0xff;
    return new Response(bytes);
  });
  await assert.rejects(()=>client.lookup(target,guard),/NATIVE_CONTRACT_INVALID_RESPONSE/);
});
test("contract reads work with the WalletConnect React Native UTF-8 shim",async()=>{
  const require=createRequire(import.meta.url),sandbox={Uint8Array,Uint16Array,ArrayBuffer,Buffer} as {TextDecoder?:typeof TextDecoder};
  runInNewContext(readFileSync(require.resolve("fast-text-encoding"),"utf8"),sandbox);
  assert.ok(sandbox.TextDecoder);const original=globalThis.TextDecoder;
  try{
    globalThis.TextDecoder=sandbox.TextDecoder;
    const client=new NativeContractClient(origin,async(url,init)=>{
      const value=url.endsWith("/contracts/"+target)?{...artifact,name:"合约 🚀"}:{jsonrpc:"2.0",id:JSON.parse(String(init.body)).id,result:"0x1917"};
      const bytes=new TextEncoder().encode(JSON.stringify(value));let position=0;
      return new Response(new ReadableStream<Uint8Array>({pull(controller){if(position===bytes.length){controller.close();return}controller.enqueue(bytes.subarray(position,++position))}}));
    });
    assert.equal((await client.lookup(target,guard)).name,"合约 🚀");
  }finally{globalThis.TextDecoder=original}
});
test("streamed contract metadata rejects invalid UTF-8 sequences even across chunks",async()=>{
  const sequences=[[0xc0,0x80],[0xe0,0x80,0x80],[0xed,0xa0,0x80],[0xf4,0x90,0x80,0x80],[0xe2,0x28,0xa1],[0xe2,0x82]];
  for(const sequence of sequences){
    const client=new NativeContractClient(origin,async(url,init)=>{
      if(!url.endsWith("/contracts/"+target))return new Response(JSON.stringify({jsonrpc:"2.0",id:JSON.parse(String(init.body)).id,result:"0x1917"}));
      const raw=JSON.stringify({...artifact,name:"BEFOREAFTER"}),split=raw.indexOf("AFTER");
      const bytes=Buffer.concat([Buffer.from(raw.slice(0,split)),Buffer.from(sequence),Buffer.from(raw.slice(split))]);let offset=0;
      return new Response(new ReadableStream<Uint8Array>({pull(controller){if(offset===bytes.length){controller.close();return}controller.enqueue(bytes.subarray(offset,++offset))}}));
    });
    await assert.rejects(()=>client.lookup(target,guard),/NATIVE_CONTRACT_INVALID_RESPONSE/);
  }
});
test("streamed contract reads preserve the exact character limit and initial UTF-8 BOM",async()=>{
  const client=new NativeContractClient(origin,async(url,init)=>{
    if(url.endsWith("/contracts/"+target))return new Response(JSON.stringify(artifact));
    const head=JSON.stringify({jsonrpc:"2.0",id:JSON.parse(String(init.body)).id,result:"0x1917",padding:""});
    const raw=JSON.stringify({jsonrpc:"2.0",id:JSON.parse(String(init.body)).id,result:"0x1917",padding:"a".repeat(131072-head.length)});
    assert.equal(raw.length,131072);
    return new Response(Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from(raw)]));
  });
  assert.equal((await client.lookup(target,guard)).address,target);
});
test("timed-out contract stream requests cancellation without awaiting cleanup",async()=>{
  let cancelled=false,finishCancel!:()=>void;
  const body=new ReadableStream<Uint8Array>({pull(){return new Promise<void>(()=>{})},cancel(){cancelled=true;return new Promise<void>(resolve=>{finishCancel=resolve})}},{highWaterMark:0});
  const client=new NativeContractClient(origin,async()=>new Response(body),10);
  await assert.rejects(()=>client.lookup(target,guard),/NATIVE_CONTRACT_READ_TIMEOUT/);
  assert.equal(cancelled,true);
  finishCancel();await new Promise(resolve=>setImmediate(resolve));
});
test("unfinished contract reads stay bounded across client instances until the transport ends",async()=>{
  let calls=0;const releases:Array<()=>void>=[];
  const transport=async()=>{calls++;return new Promise<Response>(resolve=>releases.push(()=>resolve(new Response('{}'))))};
  try{
    for(let i=0;i<2;i++)await assert.rejects(()=>new NativeContractClient(origin,transport,5).lookup(target,guard),/NATIVE_CONTRACT_READ_TIMEOUT/);
    await assert.rejects(()=>new NativeContractClient(origin,transport,5).lookup(target,guard),/NATIVE_CONTRACT_READ_BUSY/);
    assert.equal(calls,2);
    releases[0]!();await new Promise(resolve=>setImmediate(resolve));
    await assert.rejects(()=>new NativeContractClient(origin,transport,5).lookup(target,guard),/NATIVE_CONTRACT_READ_TIMEOUT/);
    assert.equal(calls,3);
  }finally{for(const release of releases)release();await new Promise(resolve=>setImmediate(resolve))}
});
test("oversized streams retain their slots until cancellation completes",async()=>{
  let calls=0;const releases:Array<()=>void>=[];
  const transport=async()=>{calls++;return new Response(new ReadableStream<Uint8Array>({
    pull(controller){controller.enqueue(new Uint8Array(131073).fill(120))},
    cancel(){return new Promise<void>(resolve=>releases.push(resolve))},
  },{highWaterMark:0}))};
  try{
    for(let i=0;i<2;i++)await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_RESPONSE_TOO_LARGE/);
    await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_READ_BUSY/);assert.equal(calls,2);
    releases[0]!();await new Promise(resolve=>setImmediate(resolve));
    await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_RESPONSE_TOO_LARGE/);assert.equal(calls,3);
  }finally{for(const release of releases)release();await new Promise(resolve=>setImmediate(resolve))}
});
test("unfinished non-streaming mobile bodies retain their slots until they settle",async()=>{
  let calls=0;const releases:Array<()=>void>=[];
  const transport=async()=>{calls++;return {ok:true,redirected:false,url:"",text:()=>new Promise<string>(resolve=>releases.push(()=>resolve('{}')))} as Response};
  try{
    for(let i=0;i<2;i++)await assert.rejects(()=>new NativeContractClient(origin,transport,5).lookup(target,guard),/NATIVE_CONTRACT_READ_TIMEOUT/);
    await assert.rejects(()=>new NativeContractClient(origin,transport,5).lookup(target,guard),/NATIVE_CONTRACT_READ_BUSY/);assert.equal(calls,2);
  }finally{for(const release of releases)release();await new Promise(resolve=>setImmediate(resolve))}
});
test("rejected HTTP responses retain physical slots until their bodies cancel",async()=>{
  let calls=0;const releases:Array<()=>void>=[];
  const transport=async()=>{calls++;return new Response(new ReadableStream<Uint8Array>({
    pull(){return new Promise<void>(()=>{})},cancel(){return new Promise<void>(resolve=>releases.push(resolve))},
  },{highWaterMark:0}),{status:503})};
  try{
    for(let i=0;i<2;i++)await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_READ_UNAVAILABLE/);
    await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_READ_BUSY/);assert.equal(calls,2);
    releases[0]!();await new Promise(resolve=>setImmediate(resolve));
    await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_READ_UNAVAILABLE/);assert.equal(calls,3);
  }finally{for(const release of releases)release();await new Promise(resolve=>setImmediate(resolve))}
});
test("rejected non-streaming mobile responses retain slots until their bodies finish",async()=>{
  let calls=0;const releases:Array<()=>void>=[];
  const transport=async()=>{calls++;return {ok:false,redirected:false,url:"",text:()=>new Promise<string>(resolve=>releases.push(()=>resolve("unavailable")))} as Response};
  try{
    for(let i=0;i<2;i++)await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_READ_UNAVAILABLE/);
    await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_READ_BUSY/);assert.equal(calls,2);
    releases[0]!();await new Promise(resolve=>setImmediate(resolve));
    await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_READ_UNAVAILABLE/);assert.equal(calls,3);
  }finally{for(const release of releases)release();await new Promise(resolve=>setImmediate(resolve))}
});
test("non-streaming mobile transport retains the original response limit",async()=>{
  for(const oversized of [false,true]){
    const client=new NativeContractClient(origin,async(url,init)=>{
      if(url.endsWith("/contracts/"+target))return {ok:true,redirected:false,url:"",text:async()=>JSON.stringify(artifact)} as Response;
      const id=JSON.parse(String(init.body)).id;
      const raw=JSON.stringify({jsonrpc:"2.0",id,result:"0x1917",ignored:oversized?"a".repeat(131073):"ok"});
      return {ok:true,redirected:false,url:"",text:async()=>raw} as Response;
    });
    if(oversized)await assert.rejects(()=>client.lookup(target,guard),/NATIVE_CONTRACT_RESPONSE_TOO_LARGE/);
    else assert.equal((await client.lookup(target,guard)).address,target);
  }
});
test("BFT metadata revalidates original code identity, Go audit encoding and deterministic contract address",()=>{
  assert.equal(parseBFTNativeContract(bft,bft.address).auditHash,bft.auditHash);
  for(const change of [{name:"InventedRuntime"},{sourceHash:"a".repeat(64)},{deployedBytecode:"0x6000"},{deployer:"0x"+"2".repeat(40)},
    {runtimeMode:"full-evm"},{auditHash:"f".repeat(64)},{runtimeStorage:{...bft.runtimeStorage,count:"13"}},{blockHeight:Number.MAX_SAFE_INTEGER+1},{extra:"unsupported"}])
    assert.throws(()=>parseBFTNativeContract({...bft,...change},bft.address));
});
test("BFT uses address/calldata and /ide/contracts; no legacy fallback or state-changing route",async()=>{
  const calls:{route:string;body:any}[]=[];
  const client=new NativeContractClient(origin,async(url,init)=>{
    const route=url.slice(origin.length),body=init.body===undefined?null:JSON.parse(String(init.body));calls.push({route,body});
    const value=route==="/evm"?{jsonrpc:"2.0",id:body.id,result:"0x1917"}:route==="/ide/call"?{address:bft.address,encodedResult:result.encodedResult,opcodeStepCount:24,runtimeMode:bft.runtimeMode}:bft;
    return new Response(JSON.stringify(value));
  });
  const read=await client.readBFT(bft.address,"0x06661abd",guard);
  assert.equal(read.truthfulStatus,"bft-bounded-static-read-no-sign-no-broadcast");assert.equal(read.opcodeStepCount,24);
  assert.equal(read.returnValue,"12");
  assert.deepEqual(bftNativeReadMethods(parseBFTNativeContract(bft,bft.address)).map(method=>method.signature),["count()"]);
  assert.deepEqual(calls.map(c=>c.route),["/evm","/ide/contracts/"+bft.address,"/ide/call","/ide/contracts/"+bft.address,"/evm"]);
  assert.deepEqual(calls[2]!.body,{address:bft.address,calldata:"0x06661abd"});
  await assert.rejects(()=>client.readBFT(bft.address,"count()",guard),/NATIVE_CONTRACT_CALLDATA_REQUIRED/);
});
test("BFT rejects unlisted selectors and wrong argument lengths before read execution",async()=>{
  for(const calldata of ["0xdeadbeef","0x06661abd"+"00".repeat(32)]){
    const f=fixture(bft,{address:bft.address,encodedResult:result.encodedResult,opcodeStepCount:24,runtimeMode:bft.runtimeMode});
    await assert.rejects(f.client.readBFT(bft.address,calldata,guard),/NATIVE_CONTRACT_FUNCTION_UNAVAILABLE/);
    assert.equal(f.calls.some(call=>call.route==="/ide/call"),false);
  }
});
test("BFT does not display a decoded value when its ABI result has trailing words",async()=>{
  const f=fixture(bft,{address:bft.address,encodedResult:result.encodedResult+"00".repeat(32),opcodeStepCount:24,runtimeMode:bft.runtimeMode});
  await assert.rejects(f.client.readBFT(bft.address,"0x06661abd",guard),/NATIVE_CONTRACT_READ_BINDING_MISMATCH/);
});
test("BFT balanceOf accepts canonical account encoding and refuses nonzero address padding",async()=>{
  const valid="0x70a08231"+"0".repeat(24)+"1".repeat(40),invalid="0x70a08231"+"f".repeat(24)+"1".repeat(40);
  const response={address:bftToken.address,encodedResult:result.encodedResult,opcodeStepCount:24,runtimeMode:bftToken.runtimeMode};
  const good=fixture(bftToken,response);assert.equal((await good.client.readBFT(bftToken.address,valid,guard)).returnValue,"12");
  const bad=fixture(bftToken,response);await assert.rejects(bad.client.readBFT(bftToken.address,invalid,guard),/NATIVE_CONTRACT_INVALID_CALLDATA/);
  assert.equal(bad.calls.some(call=>call.route==="/ide/call"),false);
});

test("BFT read responses cannot smuggle writes, exceed the original interpreter bound or outlive their artifact",async()=>{
  const valid={address:bft.address,encodedResult:result.encodedResult,opcodeStepCount:24,runtimeMode:bft.runtimeMode};
  for(const patch of [{transactionHash:"0x"+"f".repeat(64)},{opcodeStepCount:2049},{opcodeStepCount:0},{runtimeMode:"full-evm"},{address:target},{encodedResult:"0xABC"}]){
    const f=fixture(bft,{...valid,...patch});
    await assert.rejects(()=>f.client.readBFT(bft.address,"0x06661abd",guard));
    assert.equal(f.calls.some(call=>call.route==="/ide/execute"||call.route.startsWith("/contracts/")),false);
  }
  let lookups=0;
  const client=new NativeContractClient(origin,async(url,init)=>{
    const route=url.slice(origin.length),body=init.body===undefined?null:JSON.parse(String(init.body));
    const value=route==="/evm"?{jsonrpc:"2.0",id:body.id,result:"0x1917"}:route==="/ide/call"?valid:++lookups===1?bft:{...bft,auditHash:"f".repeat(64)};
    return new Response(JSON.stringify(value));
  });
  await assert.rejects(()=>client.readBFT(bft.address,"0x06661abd",guard));assert.equal(lookups,2);
});
