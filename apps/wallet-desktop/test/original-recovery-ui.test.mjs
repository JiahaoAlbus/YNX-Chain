import test from 'node:test';
import assert from 'node:assert/strict';
import {createOriginalRecoveryUI} from '../src/original-recovery-ui.mjs';
import {CctpHistory} from '../src/features/cross-chain/cctp-history.mjs';
import {CctpReadonlyRecovery} from '../src/features/cross-chain/cctp-readonly-recovery.mjs';
import {ROUTE} from '../src/features/cross-chain/cctp-wire.mjs';
import {validateNetwork} from '../src/multichain-config.mjs';
import * as fs from 'node:fs/promises';import path from 'node:path';import {tmpdir} from 'node:os';
class Element {constructor(tag){this.tag=tag;this.children=[];this.hidden=false;this.textContent='';this.listeners={};this.disabled=false;}append(...nodes){this.children.push(...nodes)}replaceChildren(...nodes){this.children=nodes}setAttribute(){}addEventListener(name,fn){this.listeners[name]=fn}click(){if(!this.disabled)this.listeners.click?.()}}
const document={createElement:tag=>new Element(tag)},account='0x'+'11'.repeat(20),recipient='0x'+'22'.repeat(20),id='11111111-1111-4111-8111-111111111111',operationId='22222222-2222-4222-8222-222222222222',hash='0x'+'33'.repeat(32);
const gate=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve}};
const flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve()};
function fixture(options={}){
 const root=new Element('section'),context={account,revision:1,view:1,locked:false,authenticating:false},calls=[],events={history:null,observe:null};
 const original={id,state:'burn-pending',account,recipient,routeId:'original',amountUnits:'1000000',quoteId:id,operations:[{id:operationId,step:'burn',state:'unknown',hash}],nonce:null,sourceTxHash:null,destination:null,storageUncertain:null};
 const history=()=>({ok:true,value:{account,records:[structuredClone(original)],scope:'stored-history',absenceIsProof:false,writes:false,canRetry:false}});
 const observed=()=>({ok:true,value:{id,operationId,step:'burn',transactionHash:hash,storageUncertain:null,observation:{state:'proof-observed',sourceTxHash:hash,nonce:'0x'+'44'.repeat(32)},scope:'rpc-observation',writes:false,canRetry:false,independentFinality:false}});
 const api={crossChainHistory:()=>{calls.push(['history']);return events.history?.promise??Promise.resolve(history())},crossChainObserve:input=>{calls.push(['observe',input]);return events.observe?.promise??Promise.resolve(observed())}};
 const ui=createOriginalRecoveryUI({document,root,api,getContext:()=>({...context}),...options});const nodes=()=>{const out=[];const walk=n=>{out.push(n);n.children.forEach(walk)};walk(root);return out};return {root,context,calls,events,ui,nodes,history,observed,original};
}
test('existing original history is exposed with only one explicit read-only observation',async()=>{
 const f=fixture();await f.ui.refresh();assert.equal(f.root.hidden,false);assert.deepEqual(f.calls,[['history']]);const buttons=f.nodes().filter(n=>n.tag==='button');assert.equal(buttons.length,2);buttons[1].click();await flush();assert.deepEqual(f.calls,[['history'],['observe',{id,operationId}]]);const text=f.nodes().map(n=>n.textContent).join('\n');assert.match(text,/proof-observed/);assert.match(text,/not independent finality/);assert.doesNotMatch(text,/resend original transaction/i);
});
test('stale account or locked view cannot publish an old original or observation',async()=>{
 const f=fixture(),pending=gate();f.events.history=pending;const load=f.ui.refresh();f.context.view++;f.context.account=recipient;pending.resolve(f.history());await load;assert.equal(f.root.hidden,true);
 f.context.account=account;f.context.view++;f.events.history=null;await f.ui.refresh();const query=gate();f.events.observe=query;f.nodes().find(n=>n.tag==='button'&&n.textContent.startsWith('Check original')).click();f.context.locked=true;f.ui.invalidate();query.resolve(f.observed());await flush();assert.equal(f.root.hidden,true);assert.equal(f.root.children.length,0);
});
test('identity mismatch and failed history remain unavailable without new effects',async()=>{
 const f=fixture();f.original.account=recipient;await f.ui.refresh();assert.equal(f.root.hidden,false);assert.match(f.nodes().map(n=>n.textContent).join('\n'),/absence is not proof/);assert.deepEqual(f.calls,[['history']]);assert.equal(f.nodes().filter(n=>n.tag==='button').length,1);
});
test('a changed original observation cannot be shown as the selected record',async()=>{
 const f=fixture();await f.ui.refresh();f.events.observe=gate();f.nodes().find(n=>n.tag==='button'&&n.textContent.startsWith('Check original')).click();const result=f.observed();result.value.transactionHash='0x'+'99'.repeat(32);f.events.observe.resolve(result);await flush();assert.match(f.nodes().map(n=>n.textContent).join('\n'),/Original observation unavailable/);
});
test('missing original hash is passed as original identifiers only; unsigned review gets no query',async()=>{
 const f=fixture();f.original.operations[0].hash=null;f.original.operations.push({id:'33333333-3333-4333-8333-333333333333',step:'mint',state:'review',hash:null});await f.ui.refresh();const buttons=f.nodes().filter(n=>n.tag==='button');assert.equal(buttons.length,2);buttons[1].click();await flush();assert.deepEqual(f.calls.at(-1),['observe',{id,operationId}]);
});
test('empty local history does not claim that no original operation existed',async()=>{
 const f=fixture();f.events.history=gate();const load=f.ui.refresh(),result=f.history();result.value.records=[];f.events.history.resolve(result);await load;
 assert.equal(f.root.hidden,false);assert.match(f.nodes().map(n=>n.textContent).join('\n'),/does not prove no earlier operation/);assert.deepEqual(f.calls,[['history']]);
});
test('duplicate observation clicks share a single physical request',async()=>{
 const f=fixture();await f.ui.refresh();f.events.observe=gate();const button=f.nodes().find(n=>n.tag==='button'&&n.textContent.startsWith('Check original'));button.click();button.click();await flush();assert.equal(f.calls.filter(x=>x[0]==='observe').length,1);f.events.observe.resolve(f.observed());await flush();
});
test('same-context refresh shares an active original history read',async()=>{
 const f=fixture(),pending=gate();f.events.history=pending;const first=f.ui.refresh(),second=f.ui.refresh();await flush();
 assert.equal(f.calls.filter(x=>x[0]==='history').length,1);pending.resolve(f.history());await Promise.all([first,second]);
 assert.match(f.nodes().map(n=>n.textContent).join('\n'),new RegExp(id));
});
test('an unsettled timed-out history read cannot consume both accounts slots',async()=>{
 const timers=[],f=fixture({schedule:fn=>(timers.push(fn),fn),cancel:()=>{}}),first=gate(),other=gate();
 f.events.history=first;const initial=f.ui.refresh();timers.at(-1)();await initial;
 f.events.history=other;const retry=f.ui.refresh();await flush();if(f.calls.length>1)timers.at(-1)();await retry;
 assert.equal(f.calls.filter(x=>x[0]==='history').length,1);
 f.context.account=recipient;f.context.revision++;const next=f.ui.refresh();assert.equal(f.calls.filter(x=>x[0]==='history').length,2);
 const otherResult=f.history();otherResult.value.account=recipient;otherResult.value.records=[];other.resolve(otherResult);await next;
 first.resolve(f.history());await flush();const content=f.nodes().map(n=>n.textContent).join('\n');assert.doesNotMatch(content,new RegExp(id));assert.match(content,/does not prove no earlier operation/);
});
test('same-account view invalidation waits for the old physical read then refreshes once',async()=>{
 const f=fixture(),first=gate(),next=gate();f.events.history=first;const pending=f.ui.refresh();
 f.context.view++;f.ui.invalidate();f.events.history=next;await f.ui.refresh();assert.equal(f.calls.filter(x=>x[0]==='history').length,1);
 first.resolve(f.history());await pending;await flush();assert.equal(f.calls.filter(x=>x[0]==='history').length,2);
 next.resolve(f.history());await flush();assert.match(f.nodes().map(n=>n.textContent).join('\n'),new RegExp(id));
});
test('a queued refresh is discarded if the account changes before the old read settles',async()=>{
 const f=fixture(),first=gate();f.events.history=first;const pending=f.ui.refresh();
 f.context.view++;f.ui.invalidate();await f.ui.refresh();f.context.account=recipient;f.context.revision++;f.ui.invalidate();
 first.resolve(f.history());await pending;await flush();assert.equal(f.calls.filter(x=>x[0]==='history').length,1);assert.equal(f.root.hidden,true);
});
test('a late original response after timeout cannot replace the recovery notice',async()=>{
 const timers=[];const f=fixture({schedule:fn=>{timers.push(fn);return fn},cancel:()=>{}});await f.ui.refresh();f.events.observe=gate();const button=f.nodes().find(n=>n.tag==='button'&&n.textContent.startsWith('Check original'));button.click();timers.at(-1)();await flush();
 const notice=()=>f.nodes().map(n=>n.textContent).join('\n');assert.match(notice(),/Original observation unavailable/);f.events.observe.resolve(f.observed());await flush();assert.match(notice(),/Original observation unavailable/);assert.doesNotMatch(notice(),/proof-observed/);assert.equal(f.calls.filter(x=>x[0]==='observe').length,1);
});
test('unsettled history reads remain physically bounded after deadlines',async()=>{
 const timers=[];const f=fixture({schedule:fn=>{timers.push(fn);return fn},cancel:()=>{}}),first=gate(),second=gate();
 f.events.history=first;const a=f.ui.refresh();timers.at(-1)();await a;
 f.context.account=recipient;f.context.revision++;
 f.events.history=second;const b=f.ui.refresh();timers.at(-1)();await b;
 f.context.account=account;f.context.revision++;
 await f.ui.refresh();assert.equal(f.calls.filter(x=>x[0]==='history').length,2);assert.match(f.nodes().map(n=>n.textContent).join('\n'),/could not be verified/);
 f.events.history=null;first.resolve(f.history());await flush();assert.equal(f.calls.filter(x=>x[0]==='history').length,3);assert.match(f.nodes().map(n=>n.textContent).join('\n'),/Historical transfer recovery/);second.resolve(f.history());
});
test('PUBLIC original file to read-only history UI and one original RPC observation without writes',async t=>{
 if(!['darwin','linux'].includes(process.platform)){t.skip('Safe original file read is unsupported on this platform');return;}
 const dir=await fs.mkdtemp(path.join(tmpdir(),'ynx-original-ui-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const filePath=path.join(dir,'original.json');
 const networks=[ROUTE.source,ROUTE.destination].map((chain,index)=>validateNetwork({name:chain.name,chainId:String(chain.chainId),rpcUrl:`https://rpc-${index}.example.org/`,symbol:'ETH',decimals:18,genesis:`0x${String(index+1).repeat(64)}`}));
 const context={account,revision:1,epoch:0,locked:false},binding={routeId:ROUTE.id,account,recipient,amountUnits:'1000000',maxFeeUnits:'100',maxSourceGasFeeWei:'1',maxDestinationGasFeeWei:'1',sourceNetwork:networks[0],destinationNetwork:networks[1],context,configRevision:1,expiresAt:1800000120000,quoteId:'33333333-3333-4333-8333-333333333333'};
 const record={id,revision:0,binding,state:'approval-pending',operations:[{id:operationId,step:'approve',state:'unknown',hash}],proof:null,destination:null,firstError:null,createdAt:1800000000000,updatedAt:1800000000000};
 const original=JSON.stringify({version:1,records:[record]});await fs.writeFile(filePath,original,{mode:0o600});let receipts=0,network=0;
 const wallet={context:async()=>context,assert:async value=>assert.deepEqual(value,context)},reader={network:async()=>{network++},receipt:async(_network,seenHash,seenAccount)=>{receipts++;assert.equal(seenHash,hash);assert.equal(seenAccount,account);return {blockHash:'0x'+'44'.repeat(32),blockNumber:'0x1',status:'0x1'}}};
 let failHistory=false;const recovery=new CctpReadonlyRecovery({store:new CctpHistory({filePath}),wallet,reader}),api={crossChainHistory:async()=>failHistory?{ok:false}:({ok:true,value:await recovery.history()}),crossChainObserve:async input=>({ok:true,value:await recovery.observe(input)})};
 const root=new Element('section'),ui=createOriginalRecoveryUI({document,root,api,getContext:()=>({account,revision:1,view:1,locked:false,authenticating:false})});await ui.refresh();
 const nodes=()=>{const out=[];const walk=n=>{out.push(n);n.children.forEach(walk)};walk(root);return out};const button=nodes().find(n=>n.tag==='button'&&n.textContent.startsWith('Check original'));assert.ok(button);button.click();
 for(let i=0;i<100&&receipts===0;i++)await new Promise(resolve=>setImmediate(resolve));for(let i=0;i<100&&!nodes().some(n=>n.textContent.includes('receipt-observed'));i++)await new Promise(resolve=>setImmediate(resolve));
 assert.equal(network,1);assert.equal(receipts,1);assert.match(nodes().map(n=>n.textContent).join('\n'),/receipt-observed/);failHistory=true;await ui.refresh();const retained=nodes().map(n=>n.textContent).join('\n');assert.match(retained,new RegExp(id));assert.match(retained,/not a fresh observation/);assert.doesNotMatch(retained,/receipt-observed/);assert.equal(nodes().filter(n=>n.tag==='button'&&n.textContent.startsWith('Check original')).length,0);assert.equal(receipts,1);assert.equal(await fs.readFile(filePath,'utf8'),original);
});
test('PUBLIC refresh failure retains only same-context original history as an explicitly stale snapshot',async()=>{
 const f=fixture();await f.ui.refresh();const oldButton=f.nodes().find(n=>n.tag==='button'&&n.textContent.startsWith('Check original'));f.events.history=gate();const pending=f.ui.refresh();f.events.history.resolve({ok:false});await pending;oldButton.click();await flush();const content=f.nodes().map(n=>n.textContent).join('\n');assert.match(content,new RegExp(id));assert.match(content,/previously verified.*not a fresh observation/i);assert.equal(f.nodes().filter(n=>n.tag==='button'&&n.textContent.startsWith('Check original')).length,0);assert.equal(f.calls.filter(c=>c[0]==='observe').length,0);f.events.history=null;await f.ui.refresh();assert.equal(f.nodes().filter(n=>n.tag==='button'&&n.textContent.startsWith('Check original')).length,1);
});
test('PUBLIC failed refresh after account or view change cannot display the previous original',async()=>{
 for(const change of [{account:recipient,revision:2},{view:2}]){const f=fixture();await f.ui.refresh();Object.assign(f.context,change);f.events.history=gate();const pending=f.ui.refresh();f.events.history.resolve({ok:false});await pending;const content=f.nodes().map(n=>n.textContent).join('\n');assert.doesNotMatch(content,new RegExp(id));assert.match(content,/could not be verified/);}
});

test('PUBLIC timeout preserves original snapshot and ignores late history until explicit fresh read',async()=>{
 const timers=[];const f=fixture({schedule:fn=>(timers.push(fn),fn),cancel:()=>{}});await f.ui.refresh();f.events.history=gate();const pending=f.ui.refresh();timers.at(-1)();await pending;f.events.history.resolve({ok:true,value:{...f.history().value,records:[]}});await flush();const content=f.nodes().map(n=>n.textContent).join('\n');assert.match(content,new RegExp(id));assert.match(content,/not a fresh observation/);assert.equal(f.nodes().filter(n=>n.tag==='button'&&n.textContent.startsWith('Check original')).length,0);f.events.history=null;await f.ui.refresh();assert.equal(f.nodes().filter(n=>n.tag==='button'&&n.textContent.startsWith('Check original')).length,1);
});
test('PUBLIC a lock while retained history refresh is pending clears the snapshot on settlement',async()=>{
 const f=fixture();await f.ui.refresh();f.events.history=gate();const pending=f.ui.refresh();f.context.locked=true;f.events.history.resolve({ok:false});await pending;assert.equal(f.root.hidden,true);assert.equal(f.root.children.length,0);
});

test('Yank shows one language for the stored-history section without hiding the original reference or allowing a retry',async()=>{
 const doc={...document,documentElement:{lang:'zh-CN'}};
 const f=fixture({document:doc});
 await f.ui.refresh();
 const text=()=>f.nodes().map(n=>n.textContent).join('\n');
 assert.match(text(),/历史转账/);
 assert.match(text(),/结果未知/);
 assert.match(text(),/不要重发/);
 assert.doesNotMatch(text(),/Historical transfer|Check original|burn-pending|hash unavailable/);
 assert.ok(text().includes(operationId));
 assert.ok(text().includes(hash));
 assert.deepEqual(f.nodes().filter(n=>n.tag==='button').map(n=>n.textContent),['刷新记录','核对原交易']);
 f.nodes().find(n=>n.textContent==='核对原交易').click();await flush();
 assert.match(text(),/不代表最终确认/);
 assert.deepEqual(f.calls,[['history'],['observe',{id,operationId}]]);
 f.events.history=gate();const pending=f.ui.refresh();f.events.history.resolve({ok:false});await pending;
 assert.match(text(),/刷新未完成/);
 assert.equal(f.nodes().filter(n=>n.tag==='button').length,1);
 assert.doesNotMatch(text(),/已观察到证明/);
});
test('empty local archives and read errors stay distinct in Chinese and use the desktop locale on refresh',async()=>{
 const doc={...document,documentElement:{lang:'zh-Hans'}},f=fixture({document:doc});
 const empty=async()=>{f.events.history=gate();const pending=f.ui.refresh();f.events.history.resolve({ok:true,value:{...f.history().value,records:[]}});await pending;};
 const text=()=>f.nodes().map(n=>n.textContent).join('\n');
 await empty();assert.match(text(),/本机未找到.*不能据此判断/);
 assert.doesNotMatch(text(),/Stored history only|核对原交易|未能读取/);
 f.events.history=gate();const pending=f.ui.refresh();f.events.history.resolve({ok:false});await pending;
 assert.match(text(),/未能读取/);assert.doesNotMatch(text(),/本机未找到/);
 doc.documentElement.lang='en';await empty();assert.match(text(),/does not prove no earlier operation/);assert.doesNotMatch(text(),/[\u3400-\u9fff]/u);
});
