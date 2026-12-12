import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {projectTransactionResolution,projectPendingTransactions} from "../src/transaction-resolution-display.mjs";
import {TransactionSubmissions} from "../src/transaction-submissions.mjs";
import {originalRetention} from '../src/transaction-intent-store.mjs';
import {parseFeeModel} from "../src/rpc-capabilities.mjs";
import {DURABILITY_MODEL} from "../src/transaction-durability.mjs";
import {CANONICAL_RPC_URL} from "../src/rpc.mjs";

const literal=JSON.parse(await readFile(new URL("./fixtures/transaction-durability/ethereum-block-marker.json",import.meta.url),"utf8"));
const receipt=literal.recoveredReceipt,account=receipt.from,hash=receipt.transactionHash;
const context={account,hash};
test('normal pending view accepts original first-cause presence flags including thrown null',()=>{
 const row={hash,account,status:'signed_unpersisted',canRetryExact:false,to:receipt.to,amount:'2.0',localRetention:originalRetention({originalCause:null,originalCausePresent:true,storageCause:null,storageCausePresent:false})};
 const view=projectPendingTransactions({ok:true,value:[row]},account);assert.equal(view[0].localRetention.originalCausePresent,true);assert.equal(view[0].localRetention.storageCausePresent,false);
 assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,localRetention:{...row.localRetention,originalCausePresent:'true'}}]},account));
});
test("r4 unknown signing DTO never implies available raw bytes or retry permission",()=>{
 const row={hash:null,account,status:'signing_unknown',canRetryExact:false,to:null,amount:null,signingUnknown:true};assert.equal(projectPendingTransactions({ok:true,value:[row]},account)[0].signingUnknown,true);
 assert.equal(projectPendingTransactions({ok:true,value:[{...row,unverifiedResultInMemory:true}]},account)[0].unverifiedResultInMemory,true);
 assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,unverifiedResultInMemory:false}]},account));
 const signingOperation={kind:'pq-revocation',operationId:'PUBLIC-original'};assert.deepEqual(projectPendingTransactions({ok:true,value:[{...row,signingOperation}]},account)[0].signingOperation,signingOperation);
 assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,signingOperation:{...signingOperation,kind:'native'}}]},account));
 assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,signingOperation:{...signingOperation,operationId:'bad id'}}]},account));
 for(const extra of [{raw:'0xsigned'},{canRetryExact:true},{hash},{signingUnknown:'true'}])assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,...extra}]},account));
});
const model=parseFeeModel({version:"ynx-ethereum-native-v1",enabled:true,chainId:"0x1917",transactionType:"0x0",feeYNXT:"1",feeWei:"0xde0b6b3a7640000",gas:"0x61a8",gasPrice:"0x246139ca8000",decimals:18,amountQuantumWei:"0xde0b6b3a7640000",scope:"whole-YNXT plain native transfers",fullEVM:false,eip1559:false,durability:DURABILITY_MODEL});
const completed=()=>({hash,account,status:"confirmed",confirmed:true,successful:true,actualFee:"1.0",blockNumber:"0x1",confirmationScope:"local-snapshot",consensusFinality:false,canRetryExact:false});
test("display projection detaches verified primitive facts from mutable response",()=>{const value=completed(),view=projectTransactionResolution({ok:true,value},context);value.actualFee="999.0";assert.equal(view.actualFee,"1.0");assert.equal(Object.isFrozen(view),true);});
for(const field of ["ok","value","confirmed","hash","actualFee"])test(`display does not invoke ${field} accessor`,()=>{let reads=0;const response={ok:true,value:completed()},target=["ok","value"].includes(field)?response:response.value;Object.defineProperty(target,field,{enumerable:true,get(){reads++;return field==="ok"?true:"1.0"}});assert.throws(()=>projectTransactionResolution(response,context));assert.equal(reads,0);});
test("a retry submission is not a completed receipt and cannot appear on check path",()=>{const response={ok:true,value:{hash,account,status:"submitted",confirmed:false,retriedExactBytes:true}};assert.throws(()=>projectTransactionResolution(response,context));const view=projectTransactionResolution(response,{...context,retry:true});assert.equal(view.confirmed,false);assert.equal(view.status,"submitted");assert.equal(Object.hasOwn(view,"actualFee"),false);});
test('local rejection readback is bound to original account and hash without finality or retry',()=>{
 const value={hash,account,status:'local-rejection-saved',confirmed:false,consensusFinality:false,canRetryExact:false};assert.deepEqual(projectTransactionResolution({ok:true,value},context),value);
 for(const change of [{account:'0x'+'4'.repeat(40)},{hash:'0x'+'5'.repeat(64)},{confirmed:true},{consensusFinality:true},{canRetryExact:true},{raw:'PUBLIC private original'}])assert.throws(()=>projectTransactionResolution({ok:true,value:{...value,...change}},context));
 assert.throws(()=>projectTransactionResolution({ok:true,value},{...context,retry:true}));
});
test("original failed terminal DTO retains failure and explicit local scope",()=>{const value={...completed(),successful:false,status:"failed"};assert.equal(projectTransactionResolution({ok:true,value},context).successful,false);});
test("literal failure envelope stays an error, truthy success and inherited success are rejected",()=>{assert.equal(projectTransactionResolution({ok:false,error:{code:"ACCOUNT_CHANGED",message:"Select original account"}},context),null);assert.throws(()=>projectTransactionResolution({ok:1,value:completed()},context));assert.throws(()=>projectTransactionResolution(Object.assign(Object.create({ok:true}),{value:completed()}),context));});

function producer(state=null){
  // Controlled original public intent/receipt fixtures only. No real journal,
  // SDK, network, signer, OS authority or installed runtime is exercised.
  // These display-only fixtures explicitly have no held original. Production
  // still requires its actual localOriginal method; no fallback was added.
  const raw="controlled-original-bytes",intent={hash,account,to:receipt.to,nonce:"0x0",value:"0x1bc16d674ec80000",origin:CANONICAL_RPC_URL,raw,capabilities:model};
  const calls=[],resolutions=[],writes=[];
  const instance=new TransactionSubmissions({verifyChain:async()=>{},capabilities:async()=>model,intentStore:{localOriginal:()=>null,nativeSubmissionEntered:async()=>true,snapshot:async()=>[structuredClone(intent)],resolutions:async()=>[],resolve:async(...args)=>resolutions.push(args),add:async(...args)=>writes.push(args)},provider:{send:async(method,args)=>{calls.push({method,args});if(method==="eth_getTransactionReceipt")return state?null:structuredClone(receipt);if(method==="ynx_getTransactionDurability")return state;if(method==="eth_sendRawTransaction")return hash;throw Error("Unexpected method");}}});
  return{instance,calls,resolutions,writes,raw};
}
test("original receipt producer composes into display without raw bytes or finality claims",async()=>{const h=producer(),outcome=await h.instance.check(hash,account),view=projectTransactionResolution({ok:true,value:outcome},context);assert.equal(view.actualFee,"1.0");assert.equal(view.confirmed,true);assert.equal(view.consensusFinality,false);assert.equal(h.resolutions.length,1);assert.equal(h.writes.length,0);assert.equal(Object.hasOwn(view,"raw"),false);assert.deepEqual(h.calls.map(c=>c.method),["eth_getTransactionReceipt"]);});
for(const status of ["not_found","uncertain","memory_only","pending_durable","durable"])test(`original ${status} without a mined receipt remains unresolved in display`,async()=>{const proof={version:DURABILITY_MODEL.version,scope:"local-snapshot",status,transactionHash:hash};if(["pending_durable","durable"].includes(status)){const original=receipt.ynxDurability;for(const key of ["checkpointBlockNumber","checkpointBlockHash","snapshotIntegrity"])proof[key]=original[key];if(status==="durable")for(const key of ["blockNumber","blockHash"])proof[key]=original[key];}const h=producer(proof),view=projectTransactionResolution({ok:true,value:await h.instance.check(hash,account)},context);assert.equal(view.confirmed,false);assert.equal(view.durabilityStatus,status);assert.equal(h.resolutions.length,0);assert.equal(h.writes.length,0);assert.equal(Object.hasOwn(view,"actualFee"),false);});
test("UNKNOWN original check never broadcasts a second time",async()=>{const h=producer({version:DURABILITY_MODEL.version,scope:"local-snapshot",status:"not_found",transactionHash:hash}),guard={account,assert(){}};await assert.rejects(h.instance.retry(hash,account,guard),e=>e.data?.code==='EXACT_RETRY_UNAVAILABLE');assert.equal(h.calls.some(c=>c.method==="eth_sendRawTransaction"),false);assert.equal(h.writes.length,0);assert.equal(h.resolutions.length,0);});

test("original retry finding completed receipt does not rebroadcast",async()=>{const h=producer(),view=projectTransactionResolution({ok:true,value:await h.instance.retry(hash,account,{account,assert(){}})},{...context,retry:true});assert.equal(view.confirmed,true);assert.equal(h.calls.some(c=>c.method==="eth_sendRawTransaction"),false);assert.equal(h.writes.length,0);});
test("original pending producer emits exact detached current-account display",async()=>{const h=producer(),rows=await h.instance.list(account),view=projectPendingTransactions({ok:true,value:rows},account);assert.equal(view.length,1);assert.equal(view[0].amount,"2.0");assert.equal(view[0].status,"uncertain");assert.equal(view[0].canRetryExact,false);assert.equal(Object.hasOwn(view[0],"raw"),false);rows[0].hash="changed";assert.equal(view[0].hash,hash);assert.equal(Object.isFrozen(view),true);assert.equal(Object.isFrozen(view[0]),true);assert.equal(h.calls.length,0);assert.equal(h.writes.length,0);});
test("original legacy journal without signed bytes keeps check-only pending shape",async()=>{const instance=new TransactionSubmissions({intentStore:{localOriginal:()=>null,snapshot:async()=>[{hash,account,to:receipt.to,value:"0x1bc16d674ec80000"}]}});const view=projectPendingTransactions({ok:true,value:await instance.list(account)},account);assert.equal(view[0].canRetryExact,false);assert.equal(view[0].amount,"2.0");});
test("original empty and other-account journal remain empty for selected account",async()=>{const instance=new TransactionSubmissions({intentStore:{localOriginal:()=>null,snapshot:async()=>[{hash,account:"0x"+"4".repeat(40),to:receipt.to,value:"0x1bc16d674ec80000"}]}});assert.deepEqual(projectPendingTransactions({ok:true,value:await instance.list(account)},account),[]);});
test("pending format preserves original whole-YNXT amount upper bound",async()=>{const instance=new TransactionSubmissions({intentStore:{localOriginal:()=>null,snapshot:async()=>[{hash,account,to:receipt.to,value:"0x"+(9223372036854775807n*10n**18n).toString(16)}]}}),rows=await instance.list(account);assert.equal(projectPendingTransactions({ok:true,value:rows},account)[0].amount,"9223372036854775807.0");assert.throws(()=>projectPendingTransactions({ok:true,value:[{...rows[0],amount:"9223372036854775808.0"}]},account));});
for(const status of ["broadcasting","submitted","uncertain","confirmed","failed"])test(`pending original in-memory ${status} label stays compatible`,()=>{const row={hash,account,status,to:receipt.to,amount:"2.0",canRetryExact:false};assert.equal(projectPendingTransactions({ok:true,value:[row]},account)[0].status,status);});
for(const kind of ["sparse","subclass","extra-property","non-array","truthy-ok"])test(`pending container rejects ${kind}`,()=>{let rows=[{hash,account,status:"uncertain",to:receipt.to,amount:"2.0",canRetryExact:false}];if(kind==="sparse")delete rows[0];if(kind==="subclass")rows=new(class extends Array{})(...rows);if(kind==="extra-property")rows.extra=true;if(kind==="non-array")rows={length:1,0:rows[0]};assert.throws(()=>projectPendingTransactions({ok:kind==="truthy-ok"?1:true,value:rows},account));});
test('PUBLIC Ethereum original rejects claims of submission, finality or exact retry',()=>{
 const account='0x'+'1'.repeat(40),hash='0x'+'2'.repeat(64),row={account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-eth',status:'pq-signed-unsubmitted',canRetryExact:false};
 assert.equal(projectPendingTransactions({ok:true,value:[row]},account)[0].kind,'pq-ethereum-value');
 for(const changed of [{status:'pq-submission-unknown'},{status:'pq-inclusion-observed'},{status:'pq-finalized-succeeded'},{canRetryExact:true},{account:'0x'+'3'.repeat(40)}])assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,...changed}]},account));
});
test('native original may coexist only with distinct archived PQ records, never a second active original',()=>{
 const native={hash,account,to:receipt.to,amount:'2.0',status:'uncertain',canRetryExact:false};
 const terminal={account,hash:'0x'+'b'.repeat(64),kind:'pq-transfer',operationId:'PUBLIC',status:'pq-finalized-rejected',canRetryExact:false,resultStorageConfirmed:true,resultHeldInMemory:false,consensusFinality:true,nativeGrant:false};
 for(const rows of [[native,terminal],[terminal,native]])assert.equal(projectPendingTransactions({ok:true,value:rows},account).length,2);
 for(const rows of [[native,{...terminal,hash}],[terminal,{...native,hash:terminal.hash}],[native,{...terminal,status:'pq-signed-unsubmitted',resultStorageConfirmed:false}],[native,{...native,hash:'0x'+'c'.repeat(64)}]])assert.throws(()=>projectPendingTransactions({ok:true,value:rows},account));
});
test('PUBLIC Ethereum node observation rejects authority flags and foreign identity',async()=>{
 const {projectPQEthereumNodeObservation}=await import('../src/transaction-resolution-display.mjs');
 const account='0x'+'1'.repeat(40),hash='0x'+'2'.repeat(64),value={account,hash,kind:'pq-ethereum-value',operationId:'PUBLIC-original',source:'configured-rpc',independentFinality:false,consensusFinality:false,canRetry:false,clearsOriginal:false,observation:'unknown'},binding={account,hash,operationId:value.operationId};
 assert.equal(projectPQEthereumNodeObservation({ok:true,value},binding).observation,'unknown');
 for(const change of [{account:'0x'+'3'.repeat(40)},{hash:'0x'+'4'.repeat(64)},{operationId:'other'},{source:'finality'},{independentFinality:true},{consensusFinality:true},{canRetry:true},{clearsOriginal:true},{observation:'confirmed'}])assert.throws(()=>projectPQEthereumNodeObservation({ok:true,value:{...value,...change}},binding));
});
test('PUBLIC Ethereum original facts refuse malformed, scaled and foreign data',async()=>{
 const {projectPendingTransactions}=await import('../src/transaction-resolution-display.mjs'),account='0x'+'1'.repeat(40),row={account,hash:'0x'+'2'.repeat(64),kind:'pq-ethereum-value',operationId:'PUBLIC-eth',status:'pq-signed-unsubmitted',canRetryExact:false,ethereumIntent:{networkId:'ab'.repeat(32),recipient:'0x'+'3'.repeat(40),value:'9007199254740993',maximumFee:'21000',nonce:'18446744073709551615'}};
 assert.equal(projectPendingTransactions({ok:true,value:[row]},account)[0].ethereumIntent.value,'9007199254740993');
 for(const change of [{value:'1.0'},{value:1},{value:'0'},{maximumFee:'9223372036854775808'},{nonce:'18446744073709551616'},{recipient:'0x123'},{networkId:'X'},{extra:'x'}])assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,ethereumIntent:{...row.ethereumIntent,...change}}]},account));
 assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,kind:'pq-transfer'}]},account));
});
test('migration capture debt is strictly bound and cannot claim saved or retriable status',()=>{
 const row={account,hash,kind:'pq-migration',operationId:'PUBLIC-original',status:'pq-submission-unknown',canRetryExact:false,resultStorageConfirmed:false,resultHeldInMemory:true,resultCaptureUnconfirmed:true};const view=projectPendingTransactions({ok:true,value:[row]},account);assert.equal(view[0].resultCaptureUnconfirmed,true);
 assert.equal(projectPendingTransactions({ok:true,value:[{...row,kind:'pq-account-initial'}]},account)[0].resultCaptureUnconfirmed,true);
 assert.equal(projectPendingTransactions({ok:true,value:[{...row,kind:'pq-typed-action'}]},account)[0].resultCaptureUnconfirmed,true);
 assert.equal(projectPendingTransactions({ok:true,value:[{...row,kind:'pq-transfer'}]},account)[0].resultCaptureUnconfirmed,true);
 assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,kind:'pq-transfer',status:'pq-signed-unsubmitted'}]},account));
 for(const change of [{account:'0x'+'4'.repeat(40)},{kind:'pq-revocation'},{resultCaptureUnconfirmed:false},{resultStorageConfirmed:true},{resultHeldInMemory:false},{canRetryExact:true},{consensusFinality:true}])assert.throws(()=>projectPendingTransactions({ok:true,value:[{...row,...change}]},account));
});
