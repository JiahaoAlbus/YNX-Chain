import test from 'node:test';
import assert from 'node:assert/strict';
import {Wallet} from 'ethers';
import {validateNetwork} from '../src/multichain-config.mjs';
import {validateJournal,MultiJournal} from '../src/multichain-journal.mjs';
import {MultichainService} from '../src/multichain-service.mjs';
import {CctpEVMAdapter,describeCctpAction} from '../src/features/cross-chain/cctp-action.mjs';
import {ROUTE} from '../src/features/cross-chain/cctp-wire.mjs';
import {CctpReadonlyJournal} from '../src/features/cross-chain/cctp-readonly-journal.mjs';
const secret='0x'+'0'.repeat(63)+'1',account=new Wallet(secret).address.toLowerCase();
const network=chain=>validateNetwork({name:'PUBLIC fixture',chainId:String(chain),rpcUrl:'https://example.com',symbol:'ETH',decimals:18,genesis:'0x'+'aa'.repeat(32)});
function original(step='burn'){
 const binding={routeId:ROUTE.id,account,recipient:'0x'+'22'.repeat(20),amountUnits:'1000000',maxFeeUnits:'0',maxSourceGasFeeWei:'100000000000000',maxDestinationGasFeeWei:'100000000000000',sourceNetwork:network(11155111),destinationNetwork:network(84532),context:{account,revision:1,epoch:1,locked:false},configRevision:1,expiresAt:100000,quoteId:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'};
 const cctp={version:1,intentId:'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',step,binding,proof:null},a=describeCctpAction(cctp);
 return{id:'cccccccc-cccc-4ccc-cccc-cccccccccccc',network:a.network,account,nonce:'1',asset:a.asset,to:a.to,amount:a.amount,transaction:{chainId:a.network.chainId,nonce:'1',to:a.to,value:'0',data:a.data,gasLimit:'100000',gasPrice:'1000000000',type:0},cctp,state:'prepared',raw:null,hash:null,createdAt:1,updatedAt:1,receipt:null};
}
test('PUBLIC CCTP original lookup finds the same ID across filters without changing the journal',async t=>{
 const {mkdtemp,readFile,rm,writeFile}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),path=await import('node:path');
 const dir=await mkdtemp(path.join(tmpdir(),'PUBLIC-cctp-id-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const filePath=path.join(dir,'journal.json'),record=original(),body=JSON.stringify({version:1,records:[record]});await writeFile(filePath,body);
 for(const journal of [new MultiJournal({filePath}),new CctpReadonlyJournal({filePath})]){
  assert.deepEqual(await journal.list(record.network.id,'0x'+'33'.repeat(20)),[]);
  assert.deepEqual(await journal.findOriginal(record.id),record);
  assert.equal(await journal.findOriginal('aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'),null);
  await assert.rejects(journal.findOriginal('not-an-original-id'));
 }
 assert.equal(await readFile(filePath,'utf8'),body);
});
test('original journal accepts only the exact closed CCTP action, not a disguised token transfer',async()=>{
 for(const step of ['approve','burn']){
  const r=original(step);assert.equal(validateJournal({version:1,records:[r]}).records[0],r);
  const signed=await new CctpEVMAdapter().sign(secret,r),stored={...r,state:'signed',raw:signed.raw,hash:signed.hash};
  validateJournal({version:1,records:[stored]});
  for(const mutate of [v=>delete v.cctp,v=>v.transaction.data='0x1234',v=>v.cctp.binding.amountUnits='2',v=>v.cctp.step='arbitrary',v=>v.transaction.value='1']){
   const bad=structuredClone(stored);mutate(bad);assert.throws(()=>validateJournal({version:1,records:[bad]}));
  }
 }
});
async function serviceFixture(t){
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),path=await import('node:path');
 const dir=await mkdtemp(path.join(tmpdir(),'PUBLIC-cctp-integration-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const marker=original().cctp,config={revision:1,selected:marker.binding.destinationNetwork.id,networks:[marker.binding.sourceNetwork,marker.binding.destinationNetwork]};
 const context={account,revision:1,locked:false},journal=new MultiJournal({filePath:path.join(dir,'journal.json')});let signs=0,posts=0,readNetwork;
 const adapter=new CctpEVMAdapter();
 adapter.verify=async()=>{}; // Explicit PUBLIC transport seam; never use a live RPC in this control.
 adapter.prepareCctp=async(_n,_a,cctp)=>{const r=original();return{amount:r.amount,fee:'100000000000000',transaction:r.transaction};};
 adapter.validateSend=async()=>{};
 adapter.broadcast=async()=>{posts++;throw Error('PUBLIC unknown network result');};
 adapter.reconcile=async(n)=>{readNetwork=n.id;return{state:'unknown',receipt:null};};
 const service=new MultichainService({config:{read:async()=>structuredClone(config)},journal,adapter,getContext:async()=>context,now:()=>1000,id:()=>original().id,withSecret:async fn=>{signs++;return fn(secret,{account},{assert(){}});}});
 marker.binding.context=await service.context();
 const guard={account,assert(){if(context.locked)throw Error('locked');},submit:fn=>fn()};
 return{service,marker,journal,guard,config,context,adapter,effects:()=>({signs,posts,readNetwork})};
}
test('CCTP main service retains original marker before single outward effect; recovery uses original not selected network',async t=>{
 const f=await serviceFixture(t);assert.equal(typeof f.service.prepareCctpStep,'function');
 const {version,...input}=f.marker,review=await f.service.prepareCctpStep(input);
 assert.equal(review.network.id,f.marker.binding.sourceNetwork.id);
 await assert.rejects(()=>f.service.send(review.id,f.guard),{code:'CCTP_ORIGINAL_COORDINATOR_REQUIRED'});
 const result=await f.service.sendCctpStep(review.id,f.guard);assert.equal(result.state,'unknown');
 const record=(await f.journal.list(review.network.id,account))[0];assert.deepEqual(record.cctp,f.marker);assert.ok(record.raw);
 const checked=await f.service.checkCctpStep({id:review.id,network:review.network,account,intentId:f.marker.intentId,step:f.marker.step});assert.equal(checked.state,'unknown');
 assert.deepEqual(f.effects(),{signs:1,posts:1,readNetwork:review.network.id});
 await assert.rejects(()=>f.service.send(review.id,f.guard));
});
test('CCTP original account/config binding cannot be supplied by a changed review',async t=>{
 const f=await serviceFixture(t);assert.equal(typeof f.service.prepareCctpStep,'function');
 f.marker.binding.configRevision=2;
 const {version,...input}=f.marker;
 await assert.rejects(()=>f.service.prepareCctpStep(input));assert.equal(f.effects().signs,0);
});
test('PUBLIC cold lookup refuses another intent or step before journal transition and transport',async t=>{
 const f=await serviceFixture(t),r=original();await f.journal.reserve(r);
 const before=await f.journal.list(r.network.id,account),input={id:r.id,network:r.network,account,intentId:r.cctp.intentId,step:r.cctp.step};
 for(const invalid of [{...input,intentId:'dddddddd-dddd-4ddd-dddd-dddddddddddd'},{...input,step:'mint'}]){await assert.rejects(()=>f.service.checkCctpStep(invalid),{code:'MULTICHAIN_UNKNOWN_INTENT'});assert.deepEqual(await f.journal.list(r.network.id,account),before);assert.deepEqual(f.effects(),{signs:0,posts:0,readNetwork:undefined});}
 const checked=await f.service.checkCctpStep(input);assert.equal(checked.state,'signing-unknown');assert.equal(checked.cctp.intentId,r.cctp.intentId);
});
for(const state of ['included','reverted'])for(const failure of ['throw','null'])test(`PUBLIC CCTP ${state} receipt survives ${failure} original lookup as historical only`,async t=>{
 const f=await serviceFixture(t),{version,...input}=f.marker,review=await f.service.prepareCctpStep(input);await f.service.sendCctpStep(review.id,f.guard);
 const first=(await f.journal.list(review.network.id,account))[0],receipt={hash:first.hash,blockHash:'0x'+'ab'.repeat(32),blockNumber:'123',status:state==='included'?1:0,confirmationScope:'rpc-block-inclusion'},query={id:review.id,network:review.network,account,intentId:f.marker.intentId,step:f.marker.step};
 f.adapter.reconcile=async()=>({state,receipt});assert.equal((await f.service.checkCctpStep(query)).state,state);
 f.adapter.reconcile=async()=>{if(failure==='throw')throw Error('PUBLIC RPC timeout');return{state:'unknown',receipt:null}};
 const current=await f.service.checkCctpStep(query);assert.equal(current.state,'unknown');assert.equal(current.receipt,null);
 const [stored]=await f.journal.list(review.network.id,account);assert.equal(stored.state,'unknown');assert.equal(stored.receipt,null);assert.deepEqual(stored.priorReceiptObservations,[receipt]);assert.equal(stored.hash,first.hash);assert.equal(stored.raw,first.raw);
 const cold=new MultiJournal({filePath:f.journal.file.filePath}),[reopened]=await cold.list(review.network.id,account);assert.deepEqual(reopened.priorReceiptObservations,[receipt]);assert.equal(reopened.state,'unknown');assert.equal(reopened.receipt,null);assert.equal(f.effects().signs,1);assert.equal(f.effects().posts,1);
});
test('PUBLIC CCTP prior receipt observations are deduplicated and never treated as current evidence',async t=>{
 const f=await serviceFixture(t),{version,...input}=f.marker,review=await f.service.prepareCctpStep(input);await f.service.sendCctpStep(review.id,f.guard);const first=(await f.journal.list(review.network.id,account))[0],receipt={hash:first.hash,blockHash:'0x'+'ab'.repeat(32),blockNumber:'123',status:1,confirmationScope:'rpc-block-inclusion'},query={id:review.id,network:review.network,account,intentId:f.marker.intentId,step:f.marker.step};
 for(let i=0;i<2;i++){f.adapter.reconcile=async()=>({state:'included',receipt});assert.equal((await f.service.checkCctpStep(query)).state,'included');f.adapter.reconcile=async()=>({state:'unknown',receipt:null});const result=await f.service.checkCctpStep(query);assert.equal(result.state,'unknown');assert.equal(result.receipt,null);}
 const [record]=await f.journal.list(review.network.id,account);assert.deepEqual(record.priorReceiptObservations,[receipt]);assert.equal(record.receipt,null);assert.equal(record.state,'unknown');assert.equal(f.effects().signs,1);assert.equal(f.effects().posts,1);
});
test('PUBLIC CCTP receipt history limit preserves existing bytes and the current original',async t=>{
 const {readFile}=await import('node:fs/promises'),f=await serviceFixture(t),{version,...input}=f.marker,review=await f.service.prepareCctpStep(input);await f.service.sendCctpStep(review.id,f.guard);const first=(await f.journal.list(review.network.id,account))[0],receipt={hash:first.hash,blockHash:'0x'+'ab'.repeat(32),blockNumber:'123',status:1,confirmationScope:'rpc-block-inclusion'},query={id:review.id,network:review.network,account,intentId:f.marker.intentId,step:f.marker.step};
 f.adapter.reconcile=async()=>({state:'included',receipt});await f.service.checkCctpStep(query);const history=Array.from({length:32},(_,i)=>({...receipt,blockHash:'0x'+(i+1).toString(16).padStart(64,'0'),blockNumber:String(i+1)}));
 await f.journal.file.mutate(value=>{value.records[0].priorReceiptObservations=history;return value});const before=await readFile(f.journal.file.filePath);f.adapter.reconcile=async()=>({state:'unknown',receipt:null});await assert.rejects(f.service.checkCctpStep(query),{code:'MULTICHAIN_RECEIPT_HISTORY_FULL'});assert.deepEqual(await readFile(f.journal.file.filePath),before);
 const [record]=await f.journal.list(review.network.id,account),stored=validateJournal(JSON.parse(before.toString())).records[0];assert.equal(record.state,'unknown');assert.equal(record.receipt,null);assert.equal(record.currentObservationStorage,'unconfirmed');assert.deepEqual(record.retainedReceiptObservation,receipt);assert.equal(stored.state,'included');assert.deepEqual(stored.receipt,receipt);assert.deepEqual(stored.priorReceiptObservations,history);assert.equal(f.effects().signs,1);assert.equal(f.effects().posts,1);
});
test('PUBLIC CCTP lost receipt-history publication acknowledgement retains committed original on restart',async t=>{
 const {readFile}=await import('node:fs/promises'),f=await serviceFixture(t),{version,...input}=f.marker,review=await f.service.prepareCctpStep(input);await f.service.sendCctpStep(review.id,f.guard);const first=(await f.journal.list(review.network.id,account))[0],receipt={hash:first.hash,blockHash:'0x'+'ab'.repeat(32),blockNumber:'123',status:1,confirmationScope:'rpc-block-inclusion'},query={id:review.id,network:review.network,account,intentId:f.marker.intentId,step:f.marker.step};
 f.adapter.reconcile=async()=>({state:'included',receipt});await f.service.checkCctpStep(query);f.adapter.reconcile=async()=>({state:'unknown',receipt:null});const write=f.journal.file.write.bind(f.journal.file),failure=Error('PUBLIC lost journal ACK');let writes=0;
 f.journal.file.write=async value=>{writes++;await write(value);throw failure};await assert.rejects(f.service.checkCctpStep(query),e=>e===failure);const bytes=await readFile(f.journal.file.filePath),cold=new MultiJournal({filePath:f.journal.file.filePath}),[record]=await cold.list(review.network.id,account);
 assert.equal(record.state,'unknown');assert.equal(record.receipt,null);assert.deepEqual(record.priorReceiptObservations,[receipt]);assert.equal(record.hash,first.hash);assert.equal(record.raw,first.raw);assert.equal(writes,1);assert.deepEqual(await readFile(f.journal.file.filePath),bytes);assert.equal(f.effects().signs,1);assert.equal(f.effects().posts,1);
});
test('PUBLIC CCTP stored prior receipt observations reject mismatched or duplicate evidence',async()=>{
 const r=original(),signed=await new CctpEVMAdapter().sign(secret,r),receipt={hash:signed.hash,blockHash:'0x'+'ab'.repeat(32),blockNumber:'123',status:1,confirmationScope:'rpc-block-inclusion'},record={...r,state:'unknown',raw:signed.raw,hash:signed.hash,priorReceiptObservations:[receipt]};validateJournal({version:1,records:[record]});
 for(const invalid of [[{...receipt,hash:'0x'+'dd'.repeat(32)}],[{...receipt,confirmationScope:'finalized'}],[receipt,receipt],[],Array.from({length:33},(_,i)=>({...receipt,blockNumber:String(i)}))])assert.throws(()=>validateJournal({version:1,records:[{...record,priorReceiptObservations:invalid}]}));
 const legacy={...record};delete legacy.priorReceiptObservations;assert.equal(validateJournal({version:1,records:[legacy]}).records[0],legacy);
});
test('PUBLIC CCTP receipt failed unknown-state save holds current observation unknown without changing stored evidence',async t=>{
 const {readFile}=await import('node:fs/promises'),f=await serviceFixture(t),{version,...input}=f.marker,review=await f.service.prepareCctpStep(input);await f.service.sendCctpStep(review.id,f.guard);const first=(await f.journal.list(review.network.id,account))[0],receipt={hash:first.hash,blockHash:'0x'+'ab'.repeat(32),blockNumber:'123',status:1,confirmationScope:'rpc-block-inclusion'},query={id:review.id,network:review.network,account,intentId:f.marker.intentId,step:f.marker.step};
 f.adapter.reconcile=async()=>({state:'included',receipt});await f.service.checkCctpStep(query);const before=await readFile(f.journal.file.filePath),write=f.journal.file.write.bind(f.journal.file),failure=Error('PUBLIC staged write failed');f.journal.file.write=async()=>{throw failure};f.adapter.reconcile=async()=>{throw Error('PUBLIC RPC unavailable')};
 await assert.rejects(f.service.checkCctpStep(query),e=>e===failure);assert.deepEqual(await readFile(f.journal.file.filePath),before);const [held]=await f.journal.list(review.network.id,account);assert.equal(held.state,'unknown');assert.equal(held.receipt,null);assert.equal(held.currentObservationStorage,'unconfirmed');assert.deepEqual(held.retainedReceiptObservation,receipt);assert.equal((await f.journal.blocking(review.network.id,account)).length,1);assert.equal(await f.journal.pendingNetwork(review.network.id),1);
 f.journal.file.write=write;const saved=await f.service.checkCctpStep(query);assert.equal(saved.state,'unknown');assert.equal(saved.receipt,null);assert.equal(Object.hasOwn(saved,'currentObservationStorage'),false);const [record]=await f.journal.list(review.network.id,account);assert.deepEqual(record.priorReceiptObservations,[receipt]);assert.equal(f.effects().signs,1);assert.equal(f.effects().posts,1);
});
test('PUBLIC CCTP receipt unknown is held while original journal write is pending',async t=>{
 const f=await serviceFixture(t),{version,...input}=f.marker,review=await f.service.prepareCctpStep(input);await f.service.sendCctpStep(review.id,f.guard);const first=(await f.journal.list(review.network.id,account))[0],receipt={hash:first.hash,blockHash:'0x'+'ab'.repeat(32),blockNumber:'123',status:1,confirmationScope:'rpc-block-inclusion'},query={id:review.id,network:review.network,account,intentId:f.marker.intentId,step:f.marker.step};
 f.adapter.reconcile=async()=>({state:'included',receipt});await f.service.checkCctpStep(query);f.adapter.reconcile=async()=>({state:'unknown',receipt:null});const entered=Promise.withResolvers(),release=Promise.withResolvers(),write=f.journal.file.write.bind(f.journal.file);f.journal.file.write=async value=>{entered.resolve();await release.promise;return write(value)};
 const operation=f.service.checkCctpStep(query);await entered.promise;try{const [held]=await f.journal.list(review.network.id,account);assert.equal(held.state,'unknown');assert.equal(held.receipt,null);assert.equal(held.currentObservationStorage,'unconfirmed');assert.deepEqual(held.retainedReceiptObservation,receipt);assert.equal((await f.journal.blocking(review.network.id,account)).length,1);}finally{release.resolve();}
 const saved=await operation;assert.equal(saved.state,'unknown');assert.equal(Object.hasOwn(saved,'currentObservationStorage'),false);assert.deepEqual(saved.priorReceiptObservations,[receipt]);assert.equal(f.effects().signs,1);assert.equal(f.effects().posts,1);
});
function PUBLICMintOriginal(){
 const r=original('burn'),b=r.cctp.binding;b.maxFeeUnits='100';const bytes=Buffer.alloc(376),word=(offset,value,size=32)=>Buffer.from(BigInt(value).toString(16).padStart(size*2,'0'),'hex').copy(bytes,offset);
 word(0,1,4);word(4,0,4);word(8,6,4);word(12,'0x'+'dd'.repeat(32));word(44,ROUTE.source.tokenMessenger);word(76,ROUTE.destination.tokenMessenger);word(108,account);word(140,2000,4);word(144,2000,4);word(148,1,4);word(152,ROUTE.source.usdc);word(184,b.recipient);word(216,b.amountUnits);word(248,account);word(280,100);word(312,75);
 r.cctp.step='mint';r.cctp.proof={message:'0x'+bytes.toString('hex'),attestation:'0x'+'12'.repeat(65)};const action=describeCctpAction(r.cctp);Object.assign(r,{network:action.network,asset:action.asset,to:action.to,amount:action.amount});Object.assign(r.transaction,{chainId:action.network.chainId,to:action.to,data:action.data});return r;
}
for(const step of ['approve','burn','mint'])test(`PUBLIC CCTP ${step} reverted original stays blocking without qualified finality`,async t=>{
 const {readFile}=await import('node:fs/promises'),f=await serviceFixture(t),record=step==='mint'?PUBLICMintOriginal():original(step);await f.journal.reserve(record);
 const signed=await new CctpEVMAdapter().sign(secret,record);await f.journal.transition(record.id,{state:'signed',raw:signed.raw,hash:signed.hash,updatedAt:2});const receipt={hash:signed.hash,blockHash:'0x'+'ab'.repeat(32),blockNumber:'123',status:0,confirmationScope:'rpc-block-inclusion'};await f.journal.transition(record.id,{state:'reverted',receipt,updatedAt:3});
 const before=await readFile(f.journal.file.filePath),cold=new MultiJournal({filePath:f.journal.file.filePath}),[saved]=await cold.list(record.network.id,account);assert.equal(saved.state,'reverted');assert.deepEqual(saved.receipt,receipt);assert.equal(saved.hash,signed.hash);assert.equal((await cold.blocking(record.network.id,account)).length,1);assert.equal((await cold.blocking(record.network.id,'0x'+'33'.repeat(20))).length,0);assert.equal(await cold.pendingNetwork(record.network.id),1);assert.equal(await cold.pendingNetwork(step==='mint'?record.cctp.binding.sourceNetwork.id:record.cctp.binding.destinationNetwork.id),0);
 await assert.rejects(cold.reserve({...record,id:'dddddddd-dddd-4ddd-dddd-dddddddddddd'}),{code:'MULTICHAIN_RESOLUTION_REQUIRED'});await assert.rejects(f.service.remove(record.network.id),{code:'MULTICHAIN_RESOLUTION_REQUIRED'});assert.deepEqual(await readFile(f.journal.file.filePath),before);assert.equal(f.effects().signs,0);assert.equal(f.effects().posts,0);
});
test('PUBLIC CCTP untrusted finalized labels cannot release a reverted original',async t=>{
 const {readFile}=await import('node:fs/promises'),f=await serviceFixture(t),record=original('burn');await f.journal.reserve(record);const signed=await new CctpEVMAdapter().sign(secret,record);await f.journal.transition(record.id,{state:'signed',raw:signed.raw,hash:signed.hash,updatedAt:2});const receipt={hash:signed.hash,blockHash:'0x'+'ab'.repeat(32),blockNumber:'123',status:0,confirmationScope:'rpc-block-inclusion'};await f.journal.transition(record.id,{state:'reverted',receipt,updatedAt:3});const before=await readFile(f.journal.file.filePath);
 await assert.rejects(f.journal.transition(record.id,{state:'finalized-reverted',receipt:{...receipt,confirmationScope:'rpc-finalized-block'},updatedAt:4}));
 assert.deepEqual(await readFile(f.journal.file.filePath),before);assert.equal((await f.journal.blocking(record.network.id,account)).length,1);assert.equal(await f.journal.pendingNetwork(record.network.id),1);
});
test('PUBLIC ordinary EVM reverted original keeps prior non-CCTP release behavior',async t=>{
 const {EVMAdapter}=await import('../src/multichain-evm.mjs'),f=await serviceFixture(t),record=original('burn');delete record.cctp;record.asset='native';record.to='0x'+'33'.repeat(20);record.amount='1';Object.assign(record.transaction,{to:record.to,value:'1',data:'0x'});await f.journal.reserve(record);
 const signed=await new EVMAdapter().sign(secret,record);await f.journal.transition(record.id,{state:'signed',raw:signed.raw,hash:signed.hash,updatedAt:2});await f.journal.transition(record.id,{state:'reverted',receipt:{hash:signed.hash,blockHash:'0x'+'ab'.repeat(32),blockNumber:'123',status:0,confirmationScope:'rpc-block-inclusion'},updatedAt:3});
 assert.equal((await f.journal.blocking(record.network.id,account)).length,0);assert.equal(await f.journal.pendingNetwork(record.network.id),0);await f.journal.reserve({...record,id:'dddddddd-dddd-4ddd-dddd-dddddddddddd'});assert.equal(f.effects().signs,0);assert.equal(f.effects().posts,0);
});
