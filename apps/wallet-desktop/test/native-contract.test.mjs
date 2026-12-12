import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NativeContractClient, parseBFTNativeContract, bftNativeReadMethods, parseNativeContractArtifact } from "../src/native-contract.mjs";
const target = "0x" + "1".repeat(40), origin = "https://rpc-testnet.ynxweb4.com", guard = () => { };
const artifact = { address: target, name: "Original contract", sourceHash: "a".repeat(64), artifactHash: "b".repeat(64), bytecodeHash: "c".repeat(64), deployedBytecodeHash: "d".repeat(64),
    artifactKind: "source-analyzer-artifact", runtimeMode: "deterministic-devnet-pure-view-runtime", limitations: ["Local analyzer literal returns only; no remote public proof"],
    functions: [{ name: "readValue", signature: "readValue()", selector: "0x56e5e2f3", stateMutability: "view" }] };
const result = { address: target, function: "readValue", signature: "readValue()", selector: "0x56e5e2f3", returnValue: "12", encodedResult: "0x" + "0".repeat(63) + "c",
    artifactKind: artifact.artifactKind, runtimeMode: artifact.runtimeMode, executionStatus: "source_analyzer_literal_return", bytecodeSelectorMatched: false, limitations: artifact.limitations };
// Standard Go encoding/json + SHA-256 generated this synthetic record using the
// original public pinned bytecode. This is not a remote node/state receipt.
const bft = JSON.parse(readFileSync(new URL("../../wallet/src/chain/testdata/bft-contract-go-audit-v1.json", import.meta.url), "utf8"));
// Public pinned bytecode with synthetic account/height/audit fields, not a
// deployed contract observation.
const bftToken = JSON.parse(readFileSync(new URL("./fixtures/bft-erc20-public-audit-v1.json", import.meta.url), "utf8"));
function fixture(meta = artifact, read = result) {
    const calls = [];
    const client = new NativeContractClient(origin, async (url, init) => {
        const route = url.slice(origin.length), body = init.body === undefined ? null : JSON.parse(String(init.body));
        calls.push({ route, method: init.method, body });
        assert.equal(init.redirect, "error");
        assert.equal(init.credentials, "omit");
        return new Response(JSON.stringify(route === "/evm" ? { jsonrpc: "2.0", id: body.id, result: "0x1917" } : route === "/ide/call" ? read : meta));
    });
    return { client, calls };
}
test("legacy metadata preserves the original analyzer selector separately from Keccak bytecode metadata", async () => {
    const analyzer={...artifact,functions:[{...artifact.functions[0],selector:"0x56e5e2f3",selectorSource:"local-deterministic-source-signature"}]};
    assert.equal(parseNativeContractArtifact(analyzer,target).functions[0].selector,"0x56e5e2f3");
    const pinned={...analyzer,artifactKind:"pinned-solc-bytecode-artifact",runtimeMode:"hardhat-artifact-local-evm-opcode-staticcall-subset",
      functions:[{...analyzer.functions[0],selector:"0x82da2e57",selectorSource:"hardhat-ethers-keccak-selector-metadata",bytecodeSelectorMatched:true}]};
    assert.equal(parseNativeContractArtifact(pinned,target).functions[0].selector,"0x82da2e57");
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
test("source analyzer metadata and results cannot assert a solc bytecode selector match", async () => {
    const meta={...artifact,functions:[{...artifact.functions[0],selector:"0x56e5e2f3"}]};
    assert.throws(()=>parseNativeContractArtifact({...meta,functions:[{...meta.functions[0],bytecodeSelectorMatched:true}]},target),/NATIVE_CONTRACT_INVALID_RESPONSE/);
    const f=fixture(meta,{...result,selector:"0x56e5e2f3",bytecodeSelectorMatched:true});
    await assert.rejects(()=>f.client.read(target,"readValue",guard),/NATIVE_CONTRACT_READ_BINDING_MISMATCH/);
});
test("actual original Go analyzer artifacts and uint/bool results are consumed without Ethereum relabelling", async () => {
    const generated=JSON.parse(readFileSync(new URL("../../wallet/src/chain/testdata/source-analyzer-go-v1.json",import.meta.url),"utf8"));
    const meta=parseNativeContractArtifact(generated.artifact,generated.artifact.address);
    assert.deepEqual(meta.functions.map(row=>row.selector),["0xc0a40ef8","0x1350e754"]);
    for(const value of generated.reads){
      const f=fixture(generated.artifact,value),read=await f.client.read(generated.artifact.address,value.selector,guard);
      assert.equal(read.returnValue,value.function==="ping"?"7":"true");assert.equal(read.encodedResult,value.encodedResult);
      assert.equal(read.bytecodeSelectorMatched,false);assert.equal(read.executionEngine,null);assert.equal(read.executionStatus,"source_analyzer_literal_return");
      assert.equal(f.calls.some(call=>call.route==="/ide/deploy"||call.route==="/ide/execute"||call.route.startsWith("/ide/contracts/")),false);
    }
});
test("native pure/view reads use original contract lookup and IDE read-only route, not Ethereum simulation", async () => {
    const f = fixture(), read = await f.client.read(target, "readValue()", guard);
    assert.equal(read.truthfulStatus, "native-local-pure-view-read-no-sign-no-broadcast");
    assert.equal(read.executionStatus, "source_analyzer_literal_return");
    assert.equal(read.opcodeStepCount, null);
    assert.deepEqual(f.calls.map(c => c.route), ["/evm", "/contracts/" + target, "/ide/call", "/contracts/" + target, "/evm"]);
    assert.deepEqual(f.calls[2].body, { address: target, function: "readValue()" });
    assert.equal(f.calls.some(c => c.body?.method === "eth_getCode" || c.body?.method === "eth_estimateGas" || c.route === "/ide/execute"), false);
});
test("write functions, missing ABI arguments and ambiguous functions cannot reach the call route", async () => {
    for (const functions of [[{ ...artifact.functions[0], stateMutability: "nonpayable" }], [{ ...artifact.functions[0], inputs: [{ name: "owner", type: "address" }] }], [...artifact.functions, ...artifact.functions]]) {
        const f = fixture({ ...artifact, functions });
        await assert.rejects(() => f.client.read(target, "readValue", guard));
        assert.equal(f.calls.some(c => c.route === "/ide/call"), false);
    }
});
test("wrong origin response, chain, address and unsupported runtime fail closed", async () => {
    for (const patch of [{ address: "0x" + "2".repeat(40) }, { runtimeMode: "full-evm" }, { artifactKind: "future-runtime" }, { artifactHash: "not-a-hash" }]) {
        const f = fixture({ ...artifact, ...patch });
        await assert.rejects(() => f.client.read(target, "readValue", guard));
        assert.equal(f.calls.some(c => c.route === "/ide/call"), false);
    }
    const other = new NativeContractClient(origin, async (_url, init) => new Response(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(String(init.body)).id, result: "0x1" })));
    await assert.rejects(() => other.lookup(target, guard), /NATIVE_CONTRACT_CHAIN_MISMATCH/);
});
test("read response must bind ABI/runtime and cannot smuggle a write result or invented EVM claim", async () => {
    for (const patch of [{ address: "0x" + "2".repeat(40) }, { signature: "other()" }, { selector: "0x00000000" }, { executionStatus: "full_evm_success" },
        { transactionHash: "0x" + "f".repeat(64) }, { storageWrites: [] }, { executionEngine: "arbitrary-engine" }, { encodedResult: "0xABC" }]) {
        const f = fixture(artifact, { ...result, ...patch });
        await assert.rejects(() => f.client.read(target, "readValue", guard));
    }
});
test("pinned bytecode subset must retain selector match and bounded interpreter evidence", async () => {
    const meta = { ...artifact, functions: artifact.functions.map(row => ({ ...row, selector: "0x82da2e57", bytecodeSelectorMatched: true })), artifactKind: "pinned-solc-bytecode-artifact", runtimeMode: "hardhat-artifact-local-evm-opcode-staticcall-subset" };
    const read = { ...result, selector: "0x82da2e57", artifactKind: meta.artifactKind, runtimeMode: meta.runtimeMode, executionStatus: "evm_opcode_interpreter_staticcall_subset", bytecodeSelectorMatched: true, executionEngine: "local-bounded-evm-opcode-interpreter", opcodeStepCount: 24 };
    assert.equal((await fixture(meta, read).client.read(target, "readValue", guard)).opcodeStepCount, 24);
    assert.equal((await fixture(meta, { ...read, opcodeStepCount: 2048 }).client.read(target, "readValue", guard)).opcodeStepCount, 2048);
    for (const patch of [{ bytecodeSelectorMatched: false }, { opcodeStepCount: 0 }, { opcodeStepCount: 2049 }, { opcodeStepCount: Number.MAX_SAFE_INTEGER }, { executionEngine: "remote-evm" }])
        await assert.rejects(() => fixture(meta, { ...read, ...patch }).client.read(target, "readValue", guard));
    const unmatched = fixture({ ...meta, functions: meta.functions.map(row => ({ ...row, bytecodeSelectorMatched: false })) }, read);
    await assert.rejects(() => unmatched.client.read(target, "readValue", guard), /NATIVE_CONTRACT_SELECTOR_NOT_MATCHED/);
    assert.equal(unmatched.calls.some(c => c.route === "/ide/call"), false);
});
test("late cancelled reads and transports ignoring abort cannot publish or wait forever", async () => {
    let active = true;
    const changed = new NativeContractClient(origin, async (_url, init) => { active = false; return new Response(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(String(init.body)).id, result: "0x1917" })); });
    await assert.rejects(() => changed.lookup(target, () => { if (!active)
        throw new Error("cancelled"); }), /cancelled/);
    let release;const hung = new NativeContractClient(origin, async () => new Promise(resolve => { release=()=>resolve(new Response('{}')); }), 5);
    await assert.rejects(() => hung.lookup(target, guard), /NATIVE_CONTRACT_READ_TIMEOUT/);
    release();await new Promise(resolve=>setImmediate(resolve));
});
test('unfinished contract transport reads remain bounded across desktop clients',async()=>{
    const releases=[];let calls=0;
    const transport=async()=>{calls++;return new Promise(resolve=>releases.push(()=>resolve(new Response('{}'))));};
    for(let i=0;i<2;i++)await assert.rejects(()=>new NativeContractClient(origin,transport,5).lookup(target,guard),/NATIVE_CONTRACT_READ_TIMEOUT/);
    await assert.rejects(()=>new NativeContractClient(origin,transport,5).lookup(target,guard),/NATIVE_CONTRACT_READ_BUSY/);assert.equal(calls,2);
    releases[0]();await new Promise(resolve=>setImmediate(resolve));
    await assert.rejects(()=>new NativeContractClient(origin,transport,5).lookup(target,guard),/NATIVE_CONTRACT_READ_TIMEOUT/);assert.equal(calls,3);
    for(const release of releases.slice(1))release();await new Promise(resolve=>setImmediate(resolve));
});
test('an unfinished response body retains the physical contract read slot',async()=>{
    const releases=[];let calls=0;
    const transport=async()=>{calls++;return {ok:true,redirected:false,url:'',body:{getReader:()=>({read:()=>new Promise(resolve=>releases.push(()=>resolve({done:true}))),cancel:()=>Promise.resolve(),releaseLock(){}})}};};
    for(let i=0;i<2;i++)await assert.rejects(()=>new NativeContractClient(origin,transport,5).lookup(target,guard),/NATIVE_CONTRACT_READ_TIMEOUT/);
    await assert.rejects(()=>new NativeContractClient(origin,transport,5).lookup(target,guard),/NATIVE_CONTRACT_READ_BUSY/);assert.equal(calls,2);
    for(const release of releases)release();await new Promise(resolve=>setImmediate(resolve));
    const fresh=new NativeContractClient(origin,async(_url,init)=>new Response(JSON.stringify({jsonrpc:'2.0',id:JSON.parse(String(init.body)).id,result:'0x1'})),5);
    await assert.rejects(()=>fresh.lookup(target,guard),/NATIVE_CONTRACT_CHAIN_MISMATCH/);
});
test('failed contract transports release their physical slots',async()=>{
    let calls=0;const client=new NativeContractClient(origin,async()=>{calls++;throw Error('controlled failure');},5);
    for(let i=0;i<3;i++)await assert.rejects(()=>client.lookup(target,guard),/NATIVE_CONTRACT_READ_UNAVAILABLE/);
    assert.equal(calls,3);
});
test('oversized contract responses are rejected during streaming without waiting for the body to end',async()=>{
    let cancelled=false,finishCancel;const cancellation=new Promise(resolve=>{finishCancel=resolve});
    const stream=new ReadableStream({start(controller){controller.enqueue(new Uint8Array(131073).fill(120));},cancel(){cancelled=true;return cancellation;}});
    const client=new NativeContractClient(origin,async()=>new Response(stream),30);
    await assert.rejects(()=>client.lookup(target,guard),/NATIVE_CONTRACT_RESPONSE_TOO_LARGE/);
    await new Promise(resolve=>setImmediate(resolve));assert.equal(cancelled,true);finishCancel();await new Promise(resolve=>setImmediate(resolve));
});
test('unfinished stream cancellations retain physical slots after the oversized error',async()=>{
    const releases=[];let calls=0;
    const transport=async()=>{calls++;let first=true;return{ok:true,redirected:false,url:'',body:{getReader:()=>({read:async()=>first?(first=false,{done:false,value:new Uint8Array(131073).fill(120)}):{done:true},cancel:()=>new Promise(resolve=>releases.push(resolve)),releaseLock(){}})}};};
    for(let i=0;i<2;i++)await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_RESPONSE_TOO_LARGE/);
    await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_READ_BUSY/);assert.equal(calls,2);
    releases[0]();await new Promise(resolve=>setImmediate(resolve));
    await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_RESPONSE_TOO_LARGE/);assert.equal(calls,3);
    for(const release of releases.slice(1))release();await new Promise(resolve=>setImmediate(resolve));
});
test('bounded contract streaming accepts valid multibyte text within the previous character limit',async()=>{
    const client=new NativeContractClient(origin,async(_url,init)=>new Response(JSON.stringify({jsonrpc:'2.0',id:JSON.parse(String(init.body)).id,result:'0x1',padding:'😀'.repeat(50000)})),50);
    await assert.rejects(()=>client.lookup(target,guard),/NATIVE_CONTRACT_CHAIN_MISMATCH/);
});
test('bounded contract streaming rejects malformed UTF-8 without interpreting replacement text',async()=>{
    const client=new NativeContractClient(origin,async()=>new Response(new Uint8Array([0x7b,0x22,0xff,0x22,0x7d])),50);
    await assert.rejects(()=>client.lookup(target,guard),/NATIVE_CONTRACT_INVALID_RESPONSE/);
});
test('a failing contract response stream remains a read-unavailable error',async()=>{
    const stream=new ReadableStream({pull(controller){controller.error(Error('controlled failure'));}});
    await assert.rejects(()=>new NativeContractClient(origin,async()=>new Response(stream),50).lookup(target,guard),/NATIVE_CONTRACT_READ_UNAVAILABLE/);
});
test("BFT metadata revalidates original code identity, Go audit encoding and deterministic contract address", () => {
    assert.equal(parseBFTNativeContract(bft, bft.address).auditHash, bft.auditHash);
    for (const change of [{ name: "InventedRuntime" }, { sourceHash: "a".repeat(64) }, { deployedBytecode: "0x6000" }, { deployer: "0x" + "2".repeat(40) },
        { runtimeMode: "full-evm" }, { auditHash: "f".repeat(64) }, { runtimeStorage: { ...bft.runtimeStorage, count: "13" } }, { blockHeight: Number.MAX_SAFE_INTEGER + 1 }, { extra: "unsupported" }])
        assert.throws(() => parseBFTNativeContract({ ...bft, ...change }, bft.address));
});
test("BFT uses address/calldata and /ide/contracts; no legacy fallback or state-changing route", async () => {
    const calls = [];
    const client = new NativeContractClient(origin, async (url, init) => {
        const route = url.slice(origin.length), body = init.body === undefined ? null : JSON.parse(String(init.body));
        calls.push({ route, body });
        const value = route === "/evm" ? { jsonrpc: "2.0", id: body.id, result: "0x1917" } : route === "/ide/call" ? { address: bft.address, encodedResult: result.encodedResult, opcodeStepCount: 24, runtimeMode: bft.runtimeMode } : bft;
        return new Response(JSON.stringify(value));
    });
    const read = await client.readBFT(bft.address, "0x06661abd", guard);
    assert.equal(read.truthfulStatus, "bft-bounded-static-read-no-sign-no-broadcast");
    assert.equal(read.opcodeStepCount, 24);
    assert.equal(read.returnValue, "12");
    assert.deepEqual(bftNativeReadMethods(parseBFTNativeContract(bft, bft.address)).map(method => method.signature), ["count()"]);
    assert.deepEqual(calls.map(c => c.route), ["/evm", "/ide/contracts/" + bft.address, "/ide/call", "/ide/contracts/" + bft.address, "/evm"]);
    assert.deepEqual(calls[2].body, { address: bft.address, calldata: "0x06661abd" });
    await assert.rejects(() => client.readBFT(bft.address, "count()", guard), /NATIVE_CONTRACT_CALLDATA_REQUIRED/);
});
test("BFT rejects unlisted selectors and wrong argument lengths before read execution", async () => {
    for (const calldata of ["0xdeadbeef", "0x06661abd" + "00".repeat(32)]) {
        const f = fixture(bft, { address: bft.address, encodedResult: result.encodedResult, opcodeStepCount: 24, runtimeMode: bft.runtimeMode });
        await assert.rejects(f.client.readBFT(bft.address, calldata, guard), /NATIVE_CONTRACT_FUNCTION_UNAVAILABLE/);
        assert.equal(f.calls.some(call => call.route === "/ide/call"), false);
    }
});
test("BFT does not display a decoded value when its ABI result has trailing words", async () => {
    const f = fixture(bft, { address: bft.address, encodedResult: result.encodedResult + "00".repeat(32), opcodeStepCount: 24, runtimeMode: bft.runtimeMode });
    await assert.rejects(f.client.readBFT(bft.address, "0x06661abd", guard), /NATIVE_CONTRACT_READ_BINDING_MISMATCH/);
});
test("BFT balanceOf accepts canonical account encoding and refuses nonzero address padding", async () => {
    const valid = "0x70a08231" + "0".repeat(24) + "1".repeat(40), invalid = "0x70a08231" + "f".repeat(24) + "1".repeat(40);
    const response = { address: bftToken.address, encodedResult: result.encodedResult, opcodeStepCount: 24, runtimeMode: bftToken.runtimeMode };
    const good = fixture(bftToken, response); assert.equal((await good.client.readBFT(bftToken.address, valid, guard)).returnValue, "12");
    const bad = fixture(bftToken, response); await assert.rejects(bad.client.readBFT(bftToken.address, invalid, guard), /NATIVE_CONTRACT_INVALID_CALLDATA/);
    assert.equal(bad.calls.some(call => call.route === "/ide/call"), false);
});
test("BFT read responses cannot smuggle writes, exceed the original interpreter bound or outlive their artifact", async () => {
    const valid = { address: bft.address, encodedResult: result.encodedResult, opcodeStepCount: 24, runtimeMode: bft.runtimeMode };
    for (const patch of [{ transactionHash: "0x" + "f".repeat(64) }, { opcodeStepCount: 2049 }, { opcodeStepCount: 0 }, { runtimeMode: "full-evm" }, { address: target }, { encodedResult: "0xABC" }]) {
        const f = fixture(bft, { ...valid, ...patch });
        await assert.rejects(() => f.client.readBFT(bft.address, "0x06661abd", guard));
        assert.equal(f.calls.some(call => call.route === "/ide/execute" || call.route.startsWith("/contracts/")), false);
    }
    let lookups = 0;
    const client = new NativeContractClient(origin, async (url, init) => {
        const route = url.slice(origin.length), body = init.body === undefined ? null : JSON.parse(String(init.body));
        const value = route === "/evm" ? { jsonrpc: "2.0", id: body.id, result: "0x1917" } : route === "/ide/call" ? valid : ++lookups === 1 ? bft : { ...bft, auditHash: "f".repeat(64) };
        return new Response(JSON.stringify(value));
    });
    await assert.rejects(() => client.readBFT(bft.address, "0x06661abd", guard));
    assert.equal(lookups, 2);
});
test('rejected HTTP responses retain slots until their bodies cancel',async()=>{
    let calls=0;const releases=[];
    const transport=async()=>{calls++;return new Response(new ReadableStream({
        pull(){return new Promise(()=>{});},cancel(){return new Promise(resolve=>releases.push(resolve));},
    },{highWaterMark:0}),{status:503});};
    try{
        for(let i=0;i<2;i++)await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_READ_UNAVAILABLE/);
        await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_READ_BUSY/);assert.equal(calls,2);
        releases[0]();await new Promise(resolve=>setImmediate(resolve));
        await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_READ_UNAVAILABLE/);assert.equal(calls,3);
    }finally{for(const release of releases)release();await new Promise(resolve=>setImmediate(resolve));}
});
test('failed stream cancellation does not claim a physical slot is free',async()=>{
    let calls=0;const transport=async()=>{calls++;return{ok:true,redirected:false,url:'',body:{getReader:()=>({read:async()=>({done:false,value:new Uint8Array(131073).fill(120)}),cancel:()=>Promise.reject(Error('controlled cancellation failure')),releaseLock(){}})}};};
    for(let i=0;i<2;i++)await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_RESPONSE_TOO_LARGE/);
    await new Promise(resolve=>setImmediate(resolve));await assert.rejects(()=>new NativeContractClient(origin,transport,50).lookup(target,guard),/NATIVE_CONTRACT_READ_BUSY/);assert.equal(calls,2);
});
