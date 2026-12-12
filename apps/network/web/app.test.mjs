import './receipt-history-bindings.test.mjs';
import './homepage-refresh.test.mjs';
import './shell.test.mjs';
import './i18n.test.mjs';
import './overview.test.mjs';
import './governance.test.mjs';
import './governance-ui.test.mjs';
import './offline-shell.test.mjs';
import './resource-history-ui.test.mjs';
import './resource-capabilities-ui.test.mjs';
import './node-setup-ui.test.mjs';
import './checkpoint-status.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {environment,settle,A,B,R1,R2,view,record,htmlIDs} from './test-support.mjs';

const historical=receipt=>({historical:true,authority:false,receipt});
const list=receipts=>({classification:'historical-local-projection',authority:false,receipts});
const native={native:{version:'fixture',id:'native-self',code:'OK',peer:{uid:501,pid:123,credentialSource:'fixture-Xucred',nativeIPCVerified:true,browserIdentityVerified:false},result:{status:{service:'fixture-native'}}},browserIdentityVerified:false,note:'Self-client only.'};

test('RPC transaction details bind the response and source to the selected transaction',async()=>{
 const source='https://rpc.ynxweb4.com/txs/'+A,raw=JSON.stringify({hash:A,blockNumber:2181010,blockHash:'b'.repeat(64),timestamp:'2026-11-01T12:00:00Z',from:'0x'+'1'.repeat(40),to:'0x'+'2'.repeat(40),type:'transfer',amount:9007199254740992,fee:0});
 const snapshot=record(A,'RPC_ONLY',{reportText:raw,reportedBy:source,reportCollection:{status:'reported',source,observedAt:'2026-11-01T12:00:00Z'}});
 const e=environment();await settle();const job=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(snapshot);await job;
 assert.equal(e.node('rpc-transaction-detail').hidden,false);assert.equal(e.node('rpc-tx-height').textContent,'2181010');assert.equal(e.node('rpc-tx-block').textContent,'b'.repeat(64));assert.equal(e.node('rpc-tx-from').textContent,'0x'+'1'.repeat(40));
 assert.equal(e.node('rpc-tx-type').textContent,'transfer');assert.equal(e.node('rpc-tx-amount').textContent,'9007199254740992');assert.equal(e.node('rpc-tx-fee').textContent,'0');
 assert.equal(e.node('rpc-tx-source').textContent,source);assert.match(e.node('rpc-transaction-detail-note').textContent,/尚非独立证明/);assert.equal(e.node('level-tag').textContent,'RPC_ONLY');assert.equal(e.node('raw-report').textContent,raw);
 e.node('tx-id').value=B;e.emit('tx-id','input');assert.equal(e.node('rpc-transaction-detail').hidden,true);assert.equal(e.node('rpc-tx-from').textContent,'');
});
test('RPC amount fields use exact top-level integer bytes and reject ambiguous values',async()=>{
 const source='https://rpc.ynxweb4.com/txs/'+A;
 for(const [raw,amount,fee] of [
  [`{"hash":"${A}","logs":[{"amount":7}],"amount":9007199254740993,"fee":1.0000000000000001}`,'9007199254740993','—'],
  [`{"hash":"${A}","amount":1,"\\u0061mount":2,"fee":-0}`,'—','—'],
  [`{"hash":"${A}","amount":1e3,"fee":"0001"}`,'—','—'],
  [` \n {"hash":"${A}","memo":"escaped \\\" quote","amount":13,"fee":0} `,'13','0'],
 ]){
  const e=environment();await settle();const job=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(A,'RPC_ONLY',{reportText:raw,reportedBy:source,reportCollection:{status:'reported',source}}));await job;
  assert.equal(e.node('rpc-tx-amount').textContent,amount);assert.equal(e.node('rpc-tx-fee').textContent,fee);assert.equal(e.node('raw-report').textContent,raw);
 }
});
test('RPC amount fields accept exact bounded strings and retain the original report',async()=>{
 const source='https://rpc.ynxweb4.com/txs/'+A,raw=JSON.stringify({hash:A,amount:'9223372036854775807',fee:'9223372036854775808',type:'<not-a-type>'});
 const e=environment();await settle();const job=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(A,'RPC_ONLY',{reportText:raw,reportedBy:source,reportCollection:{status:'reported',source}}));await job;
 assert.equal(e.node('rpc-tx-amount').textContent,'9223372036854775807');assert.equal(e.node('rpc-tx-fee').textContent,'—');assert.equal(e.node('rpc-tx-type').textContent,'—');assert.equal(e.node('raw-report').textContent,raw);
});
test('RPC transaction details reject mismatched source or hash and hide unsafe fields',async()=>{
 const source='https://rpc.ynxweb4.com/txs/'+A;
 for(const mode of ['different-hash','different-source','different-route','unsafe-fields']){
  const e=environment();await settle();const body={hash:A,blockNumber:9007199254740992,blockHash:'not-a-hash',timestamp:'2026-02-30T00:00:00Z',from:'<script>',to:'0x'+'2'.repeat(40)};
  if(mode==='different-hash')body.hash=B;
  const snapshot=record(A,'RPC_ONLY',{reportText:JSON.stringify(body),reportedBy:mode==='different-source'?'https://other.example/txs/'+A:source,reportCollection:{status:'reported',source:mode==='different-route'?'https://rpc.ynxweb4.com/blocks/'+A:source}});
  if(mode==='different-route')snapshot.reportedBy=snapshot.reportCollection.source;
  const job=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(snapshot);await job;
  assert.equal(e.node('rpc-transaction-detail').hidden,mode!=='unsafe-fields',mode);
  if(mode==='unsafe-fields'){assert.equal(e.node('rpc-tx-height').textContent,'9007199254740992');for(const id of ['rpc-tx-block','rpc-tx-time','rpc-tx-from'])assert.equal(e.node(id).textContent,'—',id);assert.equal(e.node('rpc-tx-to').textContent,body.to);}
 }
});
test('RPC transaction height preserves the original integer and rejects ambiguous values',async()=>{
 const source='https://rpc.ynxweb4.com/txs/'+A;
 for(const [value,expected] of [['18446744073709551615','18446744073709551615'],['18446744073709551616','—'],['1.0000000000000001','—'],['1e3','—'],['-0','—'],['1,"\\u0062lockNumber":2','—']]){
  const raw=`{"hash":"${A}","logs":[{"blockNumber":3}],"blockNumber":${value}}`,e=environment();await settle();
  const job=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(A,'RPC_ONLY',{reportText:raw,reportedBy:source,reportCollection:{status:'reported',source}}));await job;
  assert.equal(e.node('rpc-tx-height').textContent,expected,value);assert.equal(e.node('raw-report').textContent,raw);
 }
});
test('RPC transaction details reject duplicate identity and withhold duplicate fields',async()=>{
 const source='https://rpc.ynxweb4.com/txs/'+A,hash='b'.repeat(64),address='0x'+'1'.repeat(40);
 for(const [fragment,hidden,field] of [
  [`"hash":"${B}","\\u0068ash":"${A}"`,true,null],
  [`"hash":" ${A} "`,true,null],
  [`"hash":"${A}","blockHash":"${hash}","\\u0062lockHash":"${hash}"`,false,'rpc-tx-block'],
  [`"hash":"${A}","from":"${address}","from":"${address}"`,false,'rpc-tx-from'],
  [`"hash":"${A}","timestamp":"2026-11-01T12:00:00Z","timestamp":"2026-11-01T12:00:00Z"`,false,'rpc-tx-time'],
 ]){
  const raw='{'+fragment+'}',e=environment();await settle();const job=e.emit('lookup-form','submit');
  e.take('/api/client-receipt').resolve(record(A,'RPC_ONLY',{reportText:raw,reportedBy:source,reportCollection:{status:'reported',source}}));await job;
  assert.equal(e.node('rpc-transaction-detail').hidden,hidden,fragment);if(field)assert.equal(e.node(field).textContent,'—');assert.equal(e.node('raw-report').textContent,raw);
 }
});
test('historical RPC transaction detail stays a saved source report and is cleared on reset',async()=>{
 const source='https://rpc.ynxweb4.com/txs/'+A,raw=JSON.stringify({hash:A,blockNumber:'18446744073709551616',blockHash:'a'.repeat(64)});
 const snapshot=record(A,'RPC_ONLY',{reportText:raw,reportedBy:source,reportCollection:{status:'reported',source}}),e=environment();await settle();
 e.node('receipt-id').value=R1;const job=e.emit('history-form','submit');e.take('/api/receipt').resolve(historical(snapshot));await job;
 assert.equal(e.node('rpc-transaction-detail').hidden,false);assert.equal(e.node('rpc-tx-height').textContent,'—');assert.match(e.node('rpc-transaction-detail-note').textContent,/历史记录中/);assert.equal(e.rows.some(row=>row.classList.contains('reached')),false);
 e.pageshow();assert.equal(e.node('rpc-transaction-detail').hidden,true);assert.equal(e.node('rpc-tx-block').textContent,'');
});

test('T-P09 client actual HTML bindings exist; protected actions wait for status handshake',async()=>{
 const e=environment({pendingStatus:true});assert.equal(e.node('lookup-button').disabled,true);assert.equal(e.node('native-refresh').disabled,true);assert.equal(e.requests.length,1);
 e.take('/api/status').resolve({paired:true,callerOsIdentityVerified:false,anchorConfigured:false});await settle();
 assert.equal(e.node('lookup-button').disabled,false);assert.equal(e.node('pair-form').hidden,true);assert.equal(htmlIDs.size>30,true);
});
test('stalled pairing status remains unconfirmed and ignores a late success',async()=>{
 const e=environment({pendingStatus:true}),request=e.take('/api/status');
 const timer=[...e.timers.values()].find(t=>t.ms===40000);assert.ok(timer);timer.fn();await settle();
 assert.equal(request.options.signal.aborted,true);
 assert.equal(e.node('lookup-button').disabled,true);
 assert.match(e.node('notice').textContent,/STATUS_READ_TIMEOUT/);
 request.resolve({paired:true,callerOsIdentityVerified:false,anchorConfigured:false});await settle();
 assert.equal(e.node('lookup-button').disabled,true);
 assert.equal(e.node('pair-form').hidden,false);
});
test('a transient helper status timeout can be rechecked without a new pairing',async()=>{
 const e=environment({pendingStatus:true}),original=e.take('/api/status');
 const timer=[...e.timers.values()].find(t=>t.ms===40000);assert.ok(timer);timer.fn();await settle();
 assert.equal(e.storage.get('ynxNetworkTicket'),'ticket');assert.equal(e.node('lookup-button').disabled,true);
 assert.equal(e.node('retry-connection').hidden,false);assert.equal(e.node('retry-connection').disabled,false);
 const retry=e.emit('retry-connection','click'),request=e.take('/api/status');
 assert.equal(request.options.headers.Authorization,'Bearer ticket');
 assert.equal(e.requests.some(item=>item.path==='/api/pair/challenge'),false);
 request.resolve({paired:true,callerOsIdentityVerified:false,anchorConfigured:false});await retry;
 assert.equal(e.node('lookup-button').disabled,false);assert.equal(e.node('retry-connection').hidden,true);
 original.resolve({paired:true,callerOsIdentityVerified:false,anchorConfigured:false});await settle();
 assert.equal(e.node('lookup-button').disabled,false);
});
test('rechecking an expired ticket clears it without attempting a new pairing',async()=>{
 const e=environment({pendingStatus:true}),original=e.take('/api/status');
 original.resolve({error:'PUBLIC_TEST_OFFLINE'},503);await settle();
 const retry=e.emit('retry-connection','click'),request=e.take('/api/status');
 request.resolve({error:'PAIRING_REQUIRED'},401);await retry;
 assert.equal(e.storage.has('ynxNetworkTicket'),false);assert.equal(e.node('retry-connection').hidden,true);
 assert.equal(e.node('lookup-button').disabled,true);assert.equal(e.requests.some(item=>item.path==='/api/pair/challenge'),false);
});
test('pairing status timeout also covers a stalled response body',async()=>{
 let releaseBody,signal;
 const body=new Promise(resolve=>{releaseBody=resolve;});
 const e=environment({fetch:(path,options)=>{assert.equal(path,'/api/status');signal=options.signal;return Promise.resolve({status:200,ok:true,json:()=>body});}});
 await settle();const timer=[...e.timers.values()].find(t=>t.ms===40000);assert.ok(timer);timer.fn();await settle();
 assert.equal(signal.aborted,true);
 assert.equal(e.node('lookup-button').disabled,true);
 assert.match(e.node('notice').textContent,/STATUS_READ_TIMEOUT/);
 releaseBody({paired:true,callerOsIdentityVerified:false,anchorConfigured:false});await settle();
 assert.equal(e.node('lookup-button').disabled,true);
 assert.equal(e.uiEvents.some(event=>event.channel==='status'),false);
});
test('a stalled pairing challenge releases the form and never submits a late challenge',async()=>{
 const e=environment({ticket:false});e.node('pair-code').value='code';
 const job=e.emit('pair-form','submit'),request=e.take('/api/pair/challenge');
 const timer=[...e.timers.values()].find(t=>t.ms===40000);assert.ok(timer);timer.fn();await job;
 assert.equal(request.options.signal.aborted,true);
 assert.equal(e.node('pair-button').disabled,false);
 assert.equal(e.node('lookup-button').disabled,true);
 assert.match(e.node('notice').textContent,/PAIR_CHALLENGE_TIMEOUT/);
 request.resolve({challenge:'late-challenge'});await settle();
 assert.equal(e.requests.some(item=>item.path==='/api/pair'),false);
});
test('a lost pairing response reports an unknown outcome without accepting a late ticket',async()=>{
 const e=environment({ticket:false});e.node('pair-code').value='one-use-code';
 const job=e.emit('pair-form','submit');e.take('/api/pair/challenge').resolve({challenge:'challenge'});await settle();
 const request=e.take('/api/pair'),timer=[...e.timers.values()].filter(t=>t.ms===40000).at(-1);assert.ok(timer);timer.fn();await job;
 assert.equal(request.options.signal.aborted,true);assert.equal(e.node('pair-code').value,'');
 assert.equal(e.storage.has('ynxNetworkTicket'),false);assert.equal(e.node('lookup-button').disabled,true);
 assert.match(e.node('notice').textContent,/结果未确认/);assert.match(e.node('notice').textContent,/重启本机 helper/);
 request.resolve({ticket:'late-ticket'});await settle();
 assert.equal(e.storage.has('ynxNetworkTicket'),false);assert.equal(e.node('lookup-button').disabled,true);
 assert.equal(e.requests.some(item=>item.path==='/api/pair'),false);
});
test('a server error after pairing submission is not reported as a definite rejection',async()=>{
 for(const status of [408,500]){
  const e=environment({ticket:false});e.node('pair-code').value='one-use-code';
  const job=e.emit('pair-form','submit');e.take('/api/pair/challenge').resolve({challenge:'challenge'});await settle();
  e.take('/api/pair').resolve({error:'REQUEST_FAILED'},status);await job;
  assert.match(e.node('notice').textContent,/结果未确认/);
  assert.equal(e.node('pair-code').value,'');assert.equal(e.storage.has('ynxNetworkTicket'),false);
 }
});
test('repeated form submission cannot replace an in-flight one-use pairing attempt',async()=>{
 const e=environment({ticket:false});e.node('pair-code').value='one-use-code';
 const first=e.emit('pair-form','submit'),challenge=e.take('/api/pair/challenge');
 await e.emit('pair-form','submit');assert.equal(challenge.options.signal.aborted,false);
 assert.equal(e.requests.some(item=>item.path==='/api/pair/challenge'),false);
 challenge.resolve({challenge:'challenge'});await settle();const pair=e.take('/api/pair');
 await e.emit('pair-form','submit');assert.equal(pair.options.signal.aborted,false);
 assert.equal(e.requests.some(item=>item.path==='/api/pair'),false);
 pair.resolve({error:'APPROVAL_DENIED'},403);await first;
 assert.equal(e.node('pair-button').disabled,false);assert.equal(e.storage.has('ynxNetworkTicket'),false);
});
test('repeated form submission cannot discard a ticket while its status is being confirmed',async()=>{
 const e=environment({ticket:false,pendingStatus:true});e.node('pair-code').value='one-use-code';
 const first=e.emit('pair-form','submit');e.take('/api/pair/challenge').resolve({challenge:'challenge'});await settle();
 e.take('/api/pair').resolve({ticket:'fresh-ticket'});await settle();const status=e.take('/api/status');
 await e.emit('pair-form','submit');assert.equal(status.options.signal.aborted,false);
 assert.equal(e.storage.get('ynxNetworkTicket'),'fresh-ticket');
 assert.equal(e.requests.some(item=>item.path==='/api/pair/challenge'),false);
 status.resolve({paired:true,callerOsIdentityVerified:false,anchorConfigured:false});await first;
 assert.equal(e.storage.get('ynxNetworkTicket'),'fresh-ticket');assert.equal(e.node('lookup-button').disabled,false);
});
test('stalled revoke clears local ticket and reports an unconfirmed helper result without retry',async()=>{
 const e=environment();await settle();e.manual('/api/revoke');
 const job=e.emit('revoke','click'),request=e.take('/api/revoke');
 assert.equal(e.node('retry-connection').hidden,true);await e.emit('retry-connection','click');
 assert.equal(e.requests.some(item=>item.path==='/api/status'),false);
 e.node('pair-code').value='next-code';await e.emit('pair-form','submit');
 assert.equal(request.options.signal.aborted,false);assert.equal(e.requests.some(item=>item.path==='/api/pair/challenge'),false);
 const timer=[...e.timers.values()].filter(t=>t.ms===40000).at(-1);assert.ok(timer);timer.fn();await job;
 assert.equal(request.options.signal.aborted,true);
 assert.equal(e.storage.has('ynxNetworkTicket'),false);
 assert.equal(e.node('lookup-button').disabled,true);
 assert.match(e.node('pair-state').textContent,/撤销结果未确认/);
 request.resolve({revoked:true});await settle();
 assert.match(e.node('pair-state').textContent,/撤销结果未确认/);
 assert.equal(e.requests.filter(item=>item.path==='/api/revoke').length,0);
});
test('a new pairing cannot supersede an unfinished revoke',async()=>{
 const e=environment();await settle();e.manual('/api/revoke');
 const revoke=e.emit('revoke','click'),original=e.take('/api/revoke');
 e.node('pair-code').value='next-code';const attempt=e.emit('pair-form','submit');
 try {
  assert.equal(original.options.signal.aborted,false);
  assert.equal(e.requests.some(item=>item.path==='/api/pair/challenge'),false);
 } finally {
  for(const request of e.requests.filter(item=>item.path==='/api/pair/challenge'))request.resolve({error:'CHALLENGE_DENIED'},403);
  original.resolve({revoked:true});await Promise.allSettled([attempt,revoke]);
 }
 assert.match(e.node('pair-state').textContent,/配对已撤销/);assert.equal(e.storage.has('ynxNetworkTicket'),false);
});
test('T-P09-02 tx edits and failed replacement never display old verified evidence',async()=>{
 const e=environment();await settle();const first=e.emit('lookup-form','submit');const request=e.take('/api/client-receipt');assert.deepEqual(JSON.parse(request.options.body),{txId:A});request.resolve(record());await first;
 assert.equal(e.node('level-tag').textContent,'INCLUSION_VERIFIED');assert.equal(e.node('meta-tx').textContent,A);
 e.node('tx-id').value=B;e.emit('tx-id','input');assert.equal(e.node('level-tag').textContent,'尚未查询');assert.equal(e.node('evidence-meta').hidden,true);
 const second=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve({error:'RPC_HTTP_ERROR'},502);await second;
 assert.equal(e.node('level-tag').textContent,'尚未查询');assert.equal(e.node('meta-tx').textContent,'');assert.equal(e.node('raw-panel').hidden,true);
});
test('transaction source freshness ages from original observation and never changes proof level',async()=>{
 let now=Date.parse('2026-11-29T00:00:00Z');class Clock extends Date{static now(){return now;}}
 const e=environment({clockDate:Clock});await settle();
 const result=record(A,'INCLUSION_VERIFIED',{reportCollection:{status:'reported',source:'fixture',observedAt:new Date(now-10000).toISOString()},proofCollection:{status:'unavailable',source:'fixture'}});
 const lookup=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(result);await lookup;
 assert.equal(e.node('receipt-source-freshness').hidden,true);
 const timer=[...e.timers.values()].find(value=>value.ms===35000);assert.ok(timer);now+=35000;timer.fn();
 assert.match(e.node('receipt-source-freshness').textContent,/超过 45 秒/);
 assert.equal(e.node('receipt-source-freshness').hidden,false);assert.equal(e.node('level-tag').textContent,'INCLUSION_VERIFIED');
 assert.equal(e.requests.some(request=>request.path==='/api/client-receipt'),false);
 e.node('tx-id').value=B;e.emit('tx-id','input');timer.fn();
 assert.equal(e.node('receipt-source-freshness').hidden,true);assert.equal(e.node('level-tag').textContent,'尚未查询');
});
test('transaction source freshness refuses missing or future observation times',async()=>{
 const now=Date.parse('2026-11-29T00:00:00Z');class Clock extends Date{static now(){return now;}}
 for(const observedAt of [undefined,'2026-02-30T00:00:00Z','2026-11-29T00:00:06Z']){
  const e=environment({clockDate:Clock});await settle();const collection={status:'reported',source:'fixture'};if(observedAt!==undefined)collection.observedAt=observedAt;
  const lookup=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(A,'RPC_ONLY',{reportCollection:collection,proofCollection:{status:'unavailable',source:'fixture'}}));await lookup;
  assert.equal(e.node('receipt-source-freshness').hidden,false);assert.match(e.node('receipt-source-freshness').textContent,/无法确认/);
  assert.equal(e.node('level-tag').textContent,'RPC_ONLY');
 }
});
test('transaction collection labels show only valid original observation times',async()=>{
 const e=environment();await settle();const lookup=e.emit('lookup-form','submit');
 e.take('/api/client-receipt').resolve(record(A,'RPC_ONLY',{
  reportCollection:{status:'reported',source:'https://rpc.example/tx',observedAt:'2026-11-29T00:00:00Z'},
  proofCollection:{status:'unavailable',source:'https://rpc.example/proof',observedAt:'2026-02-30T00:00:00Z'}
 }));await lookup;
 assert.match(e.node('collection-report').textContent,/读取时间/);assert.match(e.node('collection-report').textContent,/rpc\.example\/tx/);
 assert.doesNotMatch(e.node('collection-proof').textContent,/读取时间/);assert.match(e.node('collection-proof').textContent,/rpc\.example\/proof/);
 assert.equal(e.node('level-tag').textContent,'RPC_ONLY');
});
test('revoking a pairing retires its transaction freshness timer',async()=>{
 let now=Date.parse('2026-11-29T00:00:00Z');class Clock extends Date{static now(){return now;}}
 const e=environment({clockDate:Clock});await settle();
 const lookup=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(A,'RPC_ONLY',{reportCollection:{status:'reported',source:'fixture',observedAt:new Date(now).toISOString()},proofCollection:{status:'unavailable',source:'fixture'}}));await lookup;
 const timer=[...e.timers.values()].find(value=>value.ms===45000);assert.ok(timer);
 const revoke=e.emit('revoke','click');e.take('/api/revoke').resolve({revoked:true});await revoke;
 now+=45000;timer.fn();assert.equal(e.node('receipt-source-freshness').hidden,true);
 assert.equal(e.node('lookup-button').disabled,true);assert.equal(e.node('evidence-meta').hidden,true);
});
test('foreground refresh rechecks transaction source freshness after a clock change',async()=>{
 let now=Date.parse('2026-11-29T00:00:00Z');class Clock extends Date{static now(){return now;}}
 const e=environment({clockDate:Clock,intervals:true});await settle();
 const lookup=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(A,'RPC_ONLY',{reportCollection:{status:'reported',source:'fixture',observedAt:new Date(now).toISOString()},proofCollection:{status:'unavailable',source:'fixture'}}));await lookup;
 assert.equal(e.node('receipt-source-freshness').hidden,true);now+=60000;e.tick();await settle();
 assert.match(e.node('receipt-source-freshness').textContent,/超过 45 秒/);
 assert.equal(e.node('level-tag').textContent,'RPC_ONLY');
 assert.equal(e.requests.some(request=>request.path==='/api/client-receipt'),false);
});
test('T-P09-02 late changed tx and older same-tx request cannot replace current evidence',async()=>{
 const e=environment();await settle();const old=e.emit('lookup-form','submit'),late=e.take('/api/client-receipt');e.node('tx-id').value=B;e.emit('tx-id','input');assert.equal(late.options.signal.aborted,true);
 const current=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(B,'RPC_ONLY'));await current;late.resolve(record(A));await old;
 assert.equal(e.node('meta-tx').textContent,B);assert.equal(e.node('level-tag').textContent,'RPC_ONLY');
 const same1=e.emit('lookup-form','submit'),sameOld=e.take('/api/client-receipt');const same2=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(B,'RPC_ONLY'));await same2;sameOld.resolve(record(B));await same1;assert.equal(e.node('level-tag').textContent,'RPC_ONLY');
});
test('T-P09-02 proof import binds tx and failed import clears prior data',async()=>{
 const e=environment();await settle();e.node('proof-file').files=[new File(['{"source":"fixture"}'],'proof.json')];const job=e.emit('proof-file','change');await settle();e.take('/api/verify').resolve(view(B));await job;
 assert.equal(e.node('evidence-meta').hidden,true);assert.match(e.node('notice').textContent,/RECEIPT_TX_MISMATCH/);
 const first=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record());await first;e.node('proof-file').files=[new File(['{bad'],'broken.json')];await e.emit('proof-file','change');assert.equal(e.node('level-tag').textContent,'尚未查询');assert.equal(e.node('raw-report').textContent,'');
});
test('proof import reports storage and transport failures without claiming the proof failed',async()=>{
 for(const [status,code] of [[503,'HISTORY_WRITE_FAILED'],[502,'RPC_UNAVAILABLE']]){
  const e=environment();await settle();e.node('proof-file').files=[new File(['{}'],'original.json')];
  const job=e.emit('proof-file','change');await settle();e.take('/api/verify').resolve({error:code},status);await job;
  assert.equal(e.node('evidence-meta').hidden,true);assert.equal(e.node('level-tag').textContent,'尚未查询');
  assert.doesNotMatch(e.node('notice').textContent,/证明未通过/);
  assert.match(e.node('notice').textContent,status===503?/历史保存未确认/:/未收到结果/);
  assert.equal(e.requests.some(request=>request.path==='/api/verify'),false);
 }
});
test('T-P09-02 proof import sends the original JSON bytes inside the bound transaction envelope',async()=>{
 const e=environment();await settle();
 const original=' \r\n{\n  "height":9007199254740993, "check":1e+05, "note":"区块 😀", "check":2.00\n}\t';
 const file=new File([original],'proof.json'),input=e.node('proof-file');
 input.files=[file];
 const job=e.emit('proof-file','change');await settle();
 const pending=e.take('/api/verify'),{body,headers}=pending.options;
 pending.resolve(view(A,'RPC_ONLY'));await job;
 const envelope=Buffer.concat([Buffer.from('{"txId":"'+A+'","proof":'),Buffer.from(await file.arrayBuffer()),Buffer.from('}')]);
 const sent=Buffer.from(body);
 assert.equal(sent.equals(envelope),true,'original proof was rewritten: '+body);
 assert.deepEqual(Object.keys(JSON.parse(body)),['txId','proof']);
 assert.equal(headers.Authorization,'Bearer ticket');
 assert.equal(headers['Content-Type'],'application/json');
 assert.equal(e.node('level-tag').textContent,'RPC_ONLY');
});
test('T-P09-02 proof import rejects invalid UTF-8, a BOM and trailing payload before making a request',async()=>{
 const inputs=[
  new File([new Uint8Array([0x7b,0x22,0x78,0x22,0x3a,0x22,0xff,0x22,0x7d])],'invalid-utf8.json'),
  new File(['\ufeff{}'],'bom.json'),
  new File(['{},"txId":"'+B+'"'],'extra-field.json'),
  new File(['{} {}'],'two-values.json'),
  new File([' '.repeat(3*1024*1024),'{}'],'oversize.json')
 ];
 for (const file of inputs) {
  const e=environment();await settle();
  e.node('proof-file').files=[file];
  const job=e.emit('proof-file','change');await settle();
  const sent=e.requests.find(request=>request.path==='/api/verify');
  sent?.resolve(view(A,'RPC_ONLY'));await job;
  assert.equal(sent,undefined,file.name+' reached the verifier');
  assert.equal(e.node('evidence-meta').hidden,true);
  assert.match(e.node('notice').textContent,file.name==='oversize.json'?/证明文件超过 3 MiB/:/导入证明未通过/);
 }
});
test('T-P09-02 proof import reading a file cannot start verification after revoke or a transaction edit',async()=>{
 for (const change of ['revoke','tx']) {
  const e=environment();await settle();
  let finishRead;
  const delayedRead=new Promise(resolve=>{finishRead=resolve;});
  const input=e.node('proof-file');
  input.files=[{name:'pending.json',size:2,arrayBuffer:()=>delayedRead,text:()=>delayedRead.then(()=> '{}')}];
  const pending=e.emit('proof-file','change');await settle();
  if (change==='revoke') {
   const revoke=e.emit('revoke','click');e.take('/api/revoke').resolve({revoked:true});await revoke;
  } else {
   e.node('tx-id').value=B;e.emit('tx-id','input');
  }
  finishRead(new TextEncoder().encode('{}').buffer);await pending;
  assert.equal(e.requests.some(request=>request.path==='/api/verify'),false,change);
  assert.equal(e.node('evidence-meta').hidden,true);
 }
});
test('T-P09-03 revoke/expiry abort all in-flight channels and prevent delayed publication',async()=>{
 const e=environment({autoConnected:false});await settle();const node=e.take('/api/node-report'),ipc=e.take('/api/native-status'),history=e.take('/api/receipts');const old=e.emit('lookup-form','submit'),proof=e.take('/api/client-receipt');const revoke=e.emit('revoke','click');
 for(const pending of [node,ipc,history,proof])assert.equal(pending.options.signal.aborted,true);
 e.take('/api/revoke').resolve({revoked:true});await revoke;proof.resolve(record());node.resolve({classification:'RPC_ONLY',source:'late',reports:{}});ipc.resolve(native);history.resolve(list([{receiptId:R1,txId:A,observedAt:'now',reportedLevel:'STATE_VERIFIED'}]));await old;await settle();
 assert.equal(e.node('evidence-meta').hidden,true);assert.equal(e.node('lookup-button').disabled,true);assert.equal(e.node('receipt-list').children.length,0);assert.equal(e.node('native-raw').textContent,'');assert.equal(e.node('node-source').textContent,'');
 const e2=environment();await settle();const job=e2.emit('lookup-form','submit');e2.take('/api/client-receipt').resolve({error:'PAIRING_REQUIRED'},401);await job;assert.equal(e2.node('evidence-meta').hidden,true);assert.equal(e2.node('lookup-button').disabled,true);assert.match(e2.node('pair-state').textContent,/过期/);
});
test('T-P09 full pair->node/proof/native->saved historical receipt->revoke flow',async()=>{
 const e=environment({ticket:false,autoConnected:false});e.node('pair-code').value='one-use-local-code';const paired=e.emit('pair-form','submit');e.take('/api/pair/challenge').resolve({challenge:'one-use-challenge'});await settle();const pair=e.take('/api/pair');assert.deepEqual(JSON.parse(pair.options.body),{challenge:'one-use-challenge',code:'one-use-local-code'});pair.resolve({ticket:'fresh-ticket',expires:'2099-01-01T00:00:00Z'});await settle();
 e.take('/api/node-report').resolve({classification:'RPC_ONLY',source:'https://fixed-rpc.invalid',reports:{status:{status:'reported',source:'https://fixed-rpc.invalid/status',data:{height:12}},latestBlock:{status:'unavailable',source:'rpc/block',code:'STATUS_HEIGHT_NOT_SUPPLIED'},validators:{status:'reported',source:'https://fixed-rpc.invalid/validators',data:{validators:[]}}}});e.take('/api/native-status').resolve(native);e.take('/api/receipts').resolve(list([]));await paired;
 assert.equal(e.node('pair-code').value,'');assert.match(e.node('node-state').textContent,/2\/3/);assert.match(e.node('node-latestBlock-state').textContent,/STATUS_HEIGHT_NOT_SUPPLIED/);assert.match(e.node('native-peer').textContent,/UID 501/);assert.match(e.node('native-note').textContent,/浏览器 OS 身份：未验证/);
 const lookup=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(A,'INCLUSION_VERIFIED',{view:view(A,'INCLUSION_VERIFIED',{abciResultVerified:true,executionOutcome:'partial',abciExecutionCode:'0',selectedMemberResultVerified:true,selectedMemberOutcome:'rejected',fundsVerified:false})}));await settle();e.take('/api/receipts').resolve(list([{receiptId:R1,txId:A,observedAt:'2026-10-31T10:00:00Z',reportedLevel:'INCLUSION_VERIFIED'}]));await lookup;await settle();
 assert.match(e.node('execution-result').textContent,/仅部分批次成员获接纳/);assert.match(e.node('member-result').textContent,/已拒绝/);assert.match(e.node('funds-result').textContent,/尚未验证/);assert.equal(e.node('receipt-list').children.length,1);
 const reopen=e.node('receipt-list').children[0].emit('click');e.take('/api/receipt').resolve(historical(record()));await reopen;assert.match(e.node('level-tag').textContent,/历史记录/);assert.equal(e.rows.some(row=>row.classList.contains('reached')),false);assert.match(e.node('meta-level').textContent,/当前未重新核验/);assert.match(e.node('funds-result').textContent,/不证明当前/);
 const revoke=e.emit('revoke','click');e.take('/api/revoke').resolve({revoked:true});await revoke;assert.equal(e.storage.has('ynxNetworkTicket'),false);assert.equal(e.node('lookup-button').disabled,true);
});
test('T-P09 proof source unavailable stays explicit RPC_ONLY without hidden tx report success',async()=>{
 const e=environment();await settle();const lookup=e.emit('lookup-form','submit');const snapshot=record(A,'RPC_ONLY',{reportCollection:{status:'unavailable',code:'RPC_HTTP_ERROR',source:'rpc/tx'},proofCollection:{status:'unavailable',code:'PROOF_NOT_SUPPLIED',source:'rpc/proof'}});delete snapshot.report;e.take('/api/client-receipt').resolve(snapshot);await lookup;
 assert.equal(e.node('level-tag').textContent,'RPC_ONLY');assert.match(e.node('collection-proof').textContent,/PROOF_NOT_SUPPLIED/);assert.match(e.node('collection-report').textContent,/RPC_HTTP_ERROR/);assert.equal(e.node('raw-panel').hidden,true);assert.equal(e.node('raw-report').textContent,'');assert.match(e.node('execution-result').textContent,/尚未验证/);
});

test('proof HTTP status is shown only for a genuine unavailable upstream response',async()=>{
 const source='https://rpc.example/txs/original/pq-finality-proof';
 for(const [status,code,upstream,want] of [['unavailable','RPC_HTTP_ERROR',405,true],['unavailable','RPC_HTTP_ERROR',503,true],['reported','RPC_HTTP_ERROR',405,false],['unavailable','RPC_UNAVAILABLE',405,false],['unavailable','RPC_HTTP_ERROR','405',false],['unavailable','RPC_HTTP_ERROR',999,false],['unavailable','RPC_HTTP_ERROR',undefined,false]]){
  const e=environment();await settle();const snapshot=record(A,'RPC_ONLY',{proofCollection:{status,code,source,...(upstream===undefined?{}:{upstreamHttpStatus:upstream})}});
  const job=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(snapshot);await job;
  assert.equal(e.node('level-tag').textContent,'RPC_ONLY');assert.equal(e.node('collection-proof').textContent.includes('HTTP '+upstream),want,String(upstream));assert.match(e.node('collection-proof').textContent,/rpc\.example/);
  e.node('receipt-id').value=R1;const hist=e.emit('history-form','submit');e.take('/api/receipt').resolve(historical(snapshot));await hist;
  assert.equal(e.node('collection-proof').textContent.includes('HTTP '+upstream),want,'historical '+upstream);assert.match(e.node('level-tag').textContent,/RPC_ONLY/);
 }
});

test('proof source 405 explains the method mismatch without changing the original receipt',async()=>{
 const e=environment();await settle();
 const snapshot=record(A,'RPC_ONLY',{view:view(A,'RPC_ONLY',{reason:'RPC_HTTP_ERROR'}),proofCollection:{status:'unavailable',code:'RPC_HTTP_ERROR',upstreamHttpStatus:405,source:'https://rpc.example/proof'}});
 const original=structuredClone(snapshot),job=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(snapshot);await job;
 assert.match(e.node('notice').textContent,/不接受此查询方式/);
 assert.match(e.node('meta-reason').textContent,/不接受此查询方式/);
 assert.match(e.node('collection-proof').textContent,/HTTP 405/);
 assert.match(e.node('collection-proof').textContent,/不接受此查询方式/);
 assert.equal(e.node('level-tag').textContent,'RPC_ONLY');assert.deepEqual(snapshot,original);
 e.node('receipt-id').value=R1;const history=e.emit('history-form','submit');e.take('/api/receipt').resolve(historical(snapshot));await history;
 assert.match(e.node('collection-proof').textContent,/不接受此查询方式/);assert.match(e.node('level-tag').textContent,/RPC_ONLY/);
});

test('a pending proof can be retried while its saved history refresh is stalled',async()=>{
 const e=environment();await settle();e.manual('/api/receipts');
 const pendingRecord=record(A,'RPC_ONLY',{
  view:view(A,'RPC_ONLY',{reason:'NOT_SUPPLIED'}),
  proofCollection:{status:'unavailable',code:'PROOF_PENDING',source:'fixture/proof'},
 });
 const first=e.emit('lookup-form','submit');
 e.take('/api/client-receipt').resolve(pendingRecord);await settle();
 const oldHistory=e.take('/api/receipts');
 assert.equal(e.node('level-tag').textContent,'RPC_ONLY');
 assert.match(e.node('collection-proof').textContent,/PROOF_PENDING/);
 assert.equal(e.node('lookup-button').disabled,false,'history refresh kept the transaction lookup busy');
 assert.equal(e.node('history-open').disabled,false);
 assert.equal(e.node('history-refresh').disabled,true);
 await first;

 const second=e.emit('lookup-form','submit'),retry=e.take('/api/client-receipt');
 assert.deepEqual(JSON.parse(retry.options.body),{txId:A});
 retry.resolve(record(A,'INCLUSION_VERIFIED',{receiptId:R2}));await second;
 const newHistory=e.take('/api/receipts');
 assert.equal(oldHistory.options.signal.aborted,true);
 newHistory.resolve(list([{receiptId:R2,txId:A,observedAt:'2026-10-31T10:00:00Z',reportedLevel:'INCLUSION_VERIFIED'}]));await settle();
 oldHistory.resolve({error:'PAIRING_REQUIRED'},401);await settle();
 assert.equal(e.storage.get('ynxNetworkTicket'),'ticket');
 assert.equal(e.node('level-tag').textContent,'INCLUSION_VERIFIED');
 assert.equal(e.node('meta-receipt').textContent,R2);
 assert.equal(e.node('lookup-button').disabled,false);
 assert.equal(e.node('receipt-list').children.length,1);
});

test('the active proof history refresh still clears a rejected pairing ticket',async()=>{
 const e=environment();await settle();e.manual('/api/receipts');
 const lookup=e.emit('lookup-form','submit');
 e.take('/api/client-receipt').resolve(record(A,'RPC_ONLY'));await settle();
 const history=e.take('/api/receipts');
 assert.equal(e.node('lookup-button').disabled,false);
 history.resolve({error:'PAIRING_REQUIRED'},401);await lookup;await settle();
 assert.equal(e.storage.has('ynxNetworkTicket'),false);
 assert.equal(e.node('lookup-button').disabled,true);
 assert.equal(e.node('evidence-meta').hidden,true);
 assert.equal(e.uiEvents.filter(event=>event.channel==='receipt').at(-1).value,null);
});
test('T-P09 historical authority/ID/tx mismatches cannot restore a current level',async()=>{
 for(const [kind,body]of [['authority',{historical:true,authority:true,receipt:record()}],['id',historical(record(A,'INCLUSION_VERIFIED',{receiptId:R2}))],['tx',historical(record(A,'INCLUSION_VERIFIED',{view:view(B)}))]]){
  const e=environment();await settle();e.node('receipt-id').value=R1;const open=e.emit('history-form','submit');e.take('/api/receipt').resolve(body);await open;assert.equal(e.node('evidence-meta').hidden,true,kind);assert.equal(e.node('level-tag').textContent,'尚未查询',kind);
 }
});
test('T-P09 helper restart rejects stored ticket; fresh pairing reads original saved receipt',async()=>{
 const storage=new Map([['ynxNetworkTicket','previous-helper-ticket']]);const e=environment({storage,pendingStatus:true,autoConnected:false});assert.equal(e.node('lookup-button').disabled,true);e.take('/api/status').resolve({error:'PAIRING_REQUIRED'},401);await settle();assert.equal(storage.has('ynxNetworkTicket'),false);assert.equal(e.requests.length,0);
 e.node('pair-code').value='current-helper-code';const pair=e.emit('pair-form','submit');e.take('/api/pair/challenge').resolve({challenge:'current'});await settle();e.take('/api/pair').resolve({ticket:'new-helper-ticket'});await settle();e.take('/api/status').resolve({paired:true,callerOsIdentityVerified:false});await settle();e.take('/api/node-report').resolve({classification:'RPC_ONLY',reports:{status:{status:'unavailable'},latestBlock:{status:'unavailable'},validators:{status:'unavailable'}}});e.take('/api/native-status').resolve({native:null,browserIdentityVerified:false,code:'NATIVE_UNAVAILABLE'});e.take('/api/receipts').resolve(list([{receiptId:R1,txId:A,observedAt:'2026-10-31T10:00:00Z',reportedLevel:'INCLUSION_VERIFIED'}]));await pair;
 const saved=e.node('receipt-list').children[0].emit('click');const request=e.take('/api/receipt');assert.equal(request.options.headers.Authorization,'Bearer new-helper-ticket');request.resolve(historical(record()));await saved;assert.match(e.node('level-tag').textContent,/历史/);assert.equal(e.rows.some(r=>r.classList.contains('reached')),false);
});
test('T-P09 superseded historical load, bad proof flags and native browser claims fail closed',async()=>{
 const e=environment();await settle();e.node('receipt-id').value=R1;const history=e.emit('history-form','submit'),late=e.take('/api/receipt');e.node('tx-id').value=B;e.emit('tx-id','input');late.resolve(historical(record()));await history;assert.equal(e.node('tx-id').value,B);assert.equal(e.node('evidence-meta').hidden,true);
 const lookup=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(B,'RPC_ONLY',{view:view(B,'RPC_ONLY',{abciResultVerified:true,executionOutcome:'succeeded'})}));await lookup;assert.equal(e.node('evidence-meta').hidden,true);assert.match(e.node('notice').textContent,/INVALID_PROOF_FLAGS/);
 e.manual('/api/native-status');
 const refresh=e.emit('native-refresh','click');
 e.take('/api/native-status').resolve({...native,browserIdentityVerified:true});
 await refresh;
 assert.equal(e.node('native-state').textContent,'不可用');
 assert.deepEqual(JSON.parse(e.node('native-raw').textContent),{readError:'BROWSER_IDENTITY_NOT_ESTABLISHED'});
 const denied=e.uiEvents.filter(event=>event.channel==='native').at(-1).value;
 assert.equal(denied.native,null);
 assert.equal(denied.browserIdentityVerified,false);
});
test('T-P09 history pagination and stale list refresh preserve receipt IDs without granting authority',async()=>{
 const e=environment();await settle();const rows=Array.from({length:21},(_,i)=>({receiptId:(i+1).toString(16).padStart(64,'0'),txId:A,observedAt:'2026-10-31T10:00:00Z',reportedLevel:'INCLUSION_VERIFIED'}));e.manual('/api/receipts');const one=e.emit('history-refresh','click'),late=e.take('/api/receipts');const two=e.emit('history-refresh','click');e.take('/api/receipts').resolve(list(rows));await two;late.resolve(list([]));await one;
 assert.equal(e.node('receipt-list').children.length,20);assert.match(e.node('history-page').textContent,/1\/2/);await e.emit('history-next','click');assert.equal(e.node('receipt-list').children.length,1);assert.match(e.node('history-page').textContent,/2\/2/);assert.equal(e.node('history-next').disabled,true);assert.equal(e.node('evidence-meta').hidden,true);
});
test('T-P09 local ticket expiry clears protected results and late responses',async()=>{
 const e=environment({ticket:false});e.node('pair-code').value='code';const pair=e.emit('pair-form','submit');e.take('/api/pair/challenge').resolve({challenge:'challenge'});await settle();e.take('/api/pair').resolve({ticket:'timer-ticket',expires:'2099-01-01T00:00:00Z'});await pair;assert.equal(e.timers.size,1);
 const job=e.emit('lookup-form','submit'),late=e.take('/api/client-receipt');e.fireTimers();late.resolve(record());await job;assert.equal(e.node('lookup-button').disabled,true);assert.equal(e.node('evidence-meta').hidden,true);assert.equal(e.storage.has('ynxNetworkTicket'),false);
});

test('T-P09 stale previous-session 401 cannot erase a fresh confirmed ticket',async()=>{
 const e=environment({ticket:'old-ticket',pendingStatus:true});const old=e.take('/api/status');e.node('pair-code').value='new-code';const pair=e.emit('pair-form','submit');assert.equal(old.options.signal.aborted,true);e.take('/api/pair/challenge').resolve({challenge:'new'});await settle();e.take('/api/pair').resolve({ticket:'fresh'});await settle();e.take('/api/status').resolve({paired:true,callerOsIdentityVerified:false});await pair;old.resolve({error:'PAIRING_REQUIRED'},401);await settle();assert.equal(e.storage.get('ynxNetworkTicket'),'fresh');assert.equal(e.node('lookup-button').disabled,false);
});
test('T-P09 no false pair-complete after a protected auto-refresh rejects the new ticket',async()=>{
 const e=environment({ticket:false,autoConnected:false});e.node('pair-code').value='code';const pair=e.emit('pair-form','submit');e.take('/api/pair/challenge').resolve({challenge:'new'});await settle();e.take('/api/pair').resolve({ticket:'soon-expired'});await settle();e.take('/api/node-report').resolve({error:'PAIRING_REQUIRED'},401);e.take('/api/native-status').resolve(native);e.take('/api/receipts').resolve(list([]));await pair;assert.equal(e.storage.has('ynxNetworkTicket'),false);assert.equal(e.node('lookup-button').disabled,true);assert.doesNotMatch(e.node('notice').textContent,/配对完成/);
});
test('T-P09 old historical STATE label is plain metadata while live unsupported state is rejected',async()=>{
 const e=environment();await settle();const lookup=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(A,'STATE_VERIFIED',{view:view(A,'STATE_VERIFIED',{fundsVerified:false})}));await lookup;assert.equal(e.node('evidence-meta').hidden,true);assert.match(e.node('notice').textContent,/STATE_NOT_PROVEN/);
 e.node('receipt-id').value=R1;const reopen=e.emit('history-form','submit');e.take('/api/receipt').resolve(historical(record(A,'STATE_VERIFIED')));await reopen;assert.match(e.node('level-tag').textContent,/历史记录 · STATE_VERIFIED/);assert.equal(e.rows.some(row=>row.classList.contains('reached')),false);assert.match(e.node('funds-result').textContent,/不证明当前/);
});
test('live state level cannot be fabricated using funds flags or unbound scope text',async()=>{
 for(const extra of [{fundsVerified:true},{fundsVerified:true,stateScope:'account'},{fundsVerified:true,stateScope:'transaction-result-only'}]){
  const e=environment();await settle();const lookup=e.emit('lookup-form','submit');
  e.take('/api/client-receipt').resolve(record(A,'STATE_VERIFIED',{view:view(A,'STATE_VERIFIED',extra)}));await lookup;
  assert.equal(e.node('evidence-meta').hidden,true);assert.notEqual(e.node('level-tag').textContent,'STATE_VERIFIED');
  assert.match(e.node('notice').textContent,/STATE_NOT_PROVEN/);assert.equal(e.rows.some(row=>row.classList.contains('reached')),false);
 }
});
test('T-P09 node refresh drops older reports, retains current raw data on network failure and clears invalid responses',async()=>{
 const e=environment();await settle();e.manual('/api/node-report');const first=e.emit('node-refresh','click'),late=e.take('/api/node-report');const second=e.emit('node-refresh','click');e.take('/api/node-report').resolve({classification:'RPC_ONLY',source:'https://new-source.invalid',reports:{status:{status:'reported',source:'https://new-source.invalid/status',data:{height:14}},latestBlock:{status:'unavailable',code:'STATUS_HEIGHT_NOT_SUPPLIED'},validators:{status:'unavailable'}}});await second;late.resolve({classification:'RPC_ONLY',source:'https://old-source.invalid',reports:{status:{status:'reported',data:{height:13}},latestBlock:{status:'unavailable'},validators:{status:'unavailable'}}});await first;assert.equal(e.node('node-source').textContent,'https://new-source.invalid');assert.match(e.node('node-status-raw').textContent,/14/);
 const raw=e.node('node-status-raw').textContent,failed=e.emit('node-refresh','click');e.take('/api/node-report').resolve({error:'RPC_UNAVAILABLE'},502);await failed;assert.equal(e.node('node-status-raw').textContent,raw);assert.equal(e.node('node-source').textContent,'https://new-source.invalid');assert.match(e.node('node-state').textContent,/刷新未完成/);
 const invalid=e.emit('node-refresh','click');e.take('/api/node-report').resolve({classification:'HEADER_VERIFIED',reports:{}});await invalid;assert.equal(e.node('node-status-raw').textContent,'');assert.equal(e.node('node-source').textContent,'');assert.match(e.node('node-state').textContent,/未完成/);
});

test('T-P09 exact reportText survives large numeric lexical bytes in live and original history',async()=>{
 const raw=' { "hash": "'+A+'", "amount":9007199254740993, "nonce":18446744073709551615 }\n';
 const snapshot=record(A,'RPC_ONLY',{reportText:raw,report:{hash:A,amount:9007199254740992}});const e=environment();await settle();const lookup=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(snapshot);await lookup;
 assert.equal(e.node('raw-report').textContent,raw);assert.match(e.node('raw-report').textContent,/9007199254740993/);assert.match(e.node('raw-label').textContent,/原始/);assert.equal(e.node('level-tag').textContent,'RPC_ONLY');
 e.node('receipt-id').value=R1;const open=e.emit('history-form','submit');e.take('/api/receipt').resolve(historical(snapshot));await open;assert.equal(e.node('raw-report').textContent,raw);assert.match(e.node('raw-label').textContent,/历史快照/);assert.equal(e.rows.some(r=>r.classList.contains('reached')),false);
});
test('T-P09 back-forward restored page discards active proof and re-handshakes before data reads',async()=>{
 const e=environment();await settle();const lookup=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record());await lookup;assert.equal(e.node('level-tag').textContent,'INCLUSION_VERIFIED');
 e.pageshow();assert.equal(e.node('evidence-meta').hidden,true);assert.equal(e.node('lookup-button').disabled,true);await settle();assert.equal(e.node('lookup-button').disabled,false);assert.equal(e.node('level-tag').textContent,'尚未查询');assert.equal(e.rows.some(row=>row.classList.contains('reached')),false);
});

test('T-P09 pair background completion never overwrites a newer receipt notice',async(t)=>{
 for(const mode of ['historical','new-lookup'])await t.test(mode,async()=>{
  const e=environment({ticket:false,autoConnected:false});e.node('pair-code').value='one-use-code';
  const pairing=e.emit('pair-form','submit');e.take('/api/pair/challenge').resolve({challenge:'challenge'});await settle();e.take('/api/pair').resolve({ticket:'fresh-ticket'});await settle();
  const slowNode=e.take('/api/node-report');e.take('/api/native-status').resolve(native);e.take('/api/receipts').resolve(list([{receiptId:R1,txId:A,observedAt:'2026-10-31T10:00:00Z',reportedLevel:'RPC_ONLY'}]));await settle();
  assert.equal(e.node('lookup-button').disabled,false);
  let lookup;
  if(mode==='historical'){
   const open=e.node('receipt-list').children[0].emit('click');e.take('/api/receipt').resolve(historical(record(A,'RPC_ONLY')));await open;assert.match(e.node('notice').textContent,/历史/);
  }else{
   lookup=e.emit('lookup-form','submit');assert.match(e.node('notice').textContent,/正在读取/);
  }
  const currentNotice=e.node('notice').textContent;
  slowNode.resolve({classification:'RPC_ONLY',source:'slow-source',reports:{status:{status:'unavailable'},latestBlock:{status:'unavailable'},validators:{status:'unavailable'}}});await pairing;
  assert.equal(e.node('notice').textContent,currentNotice,'old pair completion replaced the current receipt notice');
  if(mode==='historical'){assert.match(e.node('level-tag').textContent,/历史记录/);assert.equal(e.rows.some(row=>row.classList.contains('reached')),false);}
  else{e.take('/api/client-receipt').resolve(record(A,'RPC_ONLY'));await settle();e.take('/api/receipts').resolve(list([]));await lookup;}
 });
});


test('designed client publishes only accepted readonly projections and clears export on tx edits',async()=>{
 const e=environment();await settle();
 const confirmed=e.uiEvents.find(event=>event.channel==='status');assert.equal(confirmed.value.paired,true);
 assert.equal(Object.hasOwn(confirmed.value,'ticket'),false);assert.equal(Object.hasOwn(confirmed.value,'code'),false);
 const lookup=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record());await lookup;
 assert.equal(e.uiEvents.at(-1).channel,'receipt');assert.equal(e.uiEvents.at(-1).value.record.receiptId,R1);
 e.node('tx-id').value=B;e.emit('tx-id','input');assert.equal(e.uiEvents.filter(event=>event.channel==='receipt').at(-1).value,null);
 assert.equal(e.uiEvents.at(-1).channel,'notice');assert.match(e.uiEvents.at(-1).value.key,/交易已更改/);
 const bad=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(A));await bad;
 assert.equal(e.uiEvents.filter(event=>event.channel==='receipt'&&event.value?.record.txId===B).length,0);
});
test('designed history filter stays local and cannot turn old verified labels into current proof',async()=>{
 const e=environment({autoConnected:false});await settle();e.take('/api/node-report').resolve({classification:'RPC_ONLY',reports:{status:{status:'unavailable'},latestBlock:{status:'unavailable'},validators:{status:'unavailable'}}});e.take('/api/native-status').resolve(native);
 e.take('/api/receipts').resolve(list([{receiptId:R1,txId:A,observedAt:'2026-10-31T10:00:00Z',reportedLevel:'RPC_ONLY'},{receiptId:R2,txId:B,observedAt:'2026-10-31T11:00:00Z',reportedLevel:'INCLUSION_VERIFIED'}]));await settle();
 const before=e.requests.length;e.client.setHistoryFilter('verified');assert.equal(e.node('receipt-list').children.length,1);assert.match(e.node('receipt-list').children[0].textContent,/INCLUSION_VERIFIED/);assert.equal(e.requests.length,before);assert.equal(e.rows.some(row=>row.classList.contains('reached')),false);
 e.client.setHistoryFilter('RPC_ONLY');assert.equal(e.node('receipt-list').children.length,1);assert.match(e.node('receipt-list').children[0].textContent,/RPC_ONLY/);
 e.client.setHistoryFilter('all');assert.equal(e.node('receipt-list').children.length,2);
});

test('manual history refresh controls recover after success and source failure',async()=>{
 const e=environment();await settle();e.manual('/api/receipts');
 for(const status of [200,502]){const job=e.emit('history-refresh','click');const busy=e.node('history-refresh').disabled;e.take('/api/receipts').resolve(status===200?list([]):{error:'RPC_HTTP_ERROR'},status);await job;assert.equal(e.node('history-refresh').disabled,false,'completed history read must not leave refresh disabled');assert.equal(busy,true,'pending history read must disable its refresh');}
});
test('manual native refresh controls disable only during the current read',async()=>{
 const e=environment();await settle();e.manual('/api/native-status');const job=e.emit('native-refresh','click');const busy=e.node('native-refresh').disabled;assert.equal(e.node('participation-refresh').disabled,true);assert.equal(e.node('resource-refresh').disabled,true);e.take('/api/native-status').resolve(native);await job;assert.equal(busy,true);assert.equal(e.node('native-refresh').disabled,false);assert.equal(e.node('participation-refresh').disabled,false);assert.equal(e.node('resource-refresh').disabled,false);
});
test('stalled native self-status read expires and cannot publish a late result',async()=>{
 const e=environment();await settle();e.manual('/api/native-status');
 const job=e.emit('native-refresh','click'),request=e.take('/api/native-status');
 assert.equal(e.node('resource-refresh').disabled,true);
 const timer=[...e.timers.values()].filter(t=>t.ms===40000).at(-1);assert.ok(timer);
 timer.fn();await job;
 assert.equal(request.options.signal.aborted,true);
 assert.equal(e.node('native-refresh').disabled,false);
 assert.equal(e.node('participation-refresh').disabled,false);
 assert.equal(e.node('resource-refresh').disabled,false);
 assert.match(e.node('native-raw').textContent,/NATIVE_READ_TIMEOUT/);
 assert.equal(e.uiEvents.filter(event=>event.channel==='native').at(-1).value.code,'NATIVE_UNAVAILABLE');
 request.resolve(native);await settle();
 assert.equal(e.uiEvents.filter(event=>event.channel==='native').at(-1).value.code,'NATIVE_UNAVAILABLE');
});
test('manual node refresh controls disable only during the current read',async()=>{
 const e=environment();await settle();e.manual('/api/node-report');const job=e.emit('node-refresh','click');const busy=e.node('node-refresh').disabled;assert.equal(e.node('overview-refresh').disabled,true);e.take('/api/node-report').resolve({classification:'RPC_ONLY',reports:{status:{status:'unavailable'},latestBlock:{status:'unavailable'},validators:{status:'unavailable'}}});await job;assert.equal(busy,true);assert.equal(e.node('node-refresh').disabled,false);assert.equal(e.node('overview-refresh').disabled,false);
});

test('native read failure publishes unavailable rather than leaving local module displays unread',async()=>{
 const e=environment();await settle();e.manual('/api/native-status');const job=e.emit('resource-refresh','click');assert.equal(e.node('participation-refresh').disabled,true);e.take('/api/native-status').resolve({error:'NATIVE_UNAVAILABLE'},503);await job;const event=e.uiEvents.filter(event=>event.channel==='native').at(-1);assert.equal(event.value.code,'NATIVE_UNAVAILABLE');assert.equal(event.value.native,null);assert.equal(event.value.browserIdentityVerified,false);assert.equal(e.node('resource-refresh').disabled,false);
});

test('foreground refresh is bounded, does not overlap and never re-pairs an expired session',async()=>{
 const e=environment({intervals:true});await settle();await settle();assert.equal(e.intervals.length,1);assert.equal(e.intervals[0].ms,15000);e.manual('/api/node-report');
 e.tick();assert.equal(e.requests.length,1);e.tick();assert.equal(e.requests.length,1);e.take('/api/node-report').resolve({classification:'RPC_ONLY',reports:{status:{status:'unavailable'},latestBlock:{status:'unavailable'},validators:{status:'unavailable'}}});await settle();
 e.visibility('hidden');e.tick();assert.equal(e.requests.length,0);e.visibility('visible');assert.equal(e.requests.length,1);e.take('/api/node-report').resolve({error:'SESSION_EXPIRED'},401);await settle();e.tick();assert.equal(e.requests.length,0);assert.equal(e.storage.has('ynxNetworkTicket'),false);assert.equal(e.uiEvents.filter(x=>x.channel==='networkClock').length>0,true);
});
test('pair denial is visible to the active shell and retains no session',async()=>{
 const e=environment({ticket:false});e.node('pair-code').value='bad-code';const job=e.emit('pair-form','submit');e.take('/api/pair/challenge').resolve({challenge:'c'});await settle();e.take('/api/pair').resolve({error:'APPROVAL_DENIED'},403);await job;const notice=e.uiEvents.filter(x=>x.channel==='notice').at(-1);assert.equal(notice.value.error,true);assert.match(notice.value.params.error,/APPROVAL_DENIED/);assert.equal(e.storage.has('ynxNetworkTicket'),false);
});

// Native operation controller fixtures are included by the existing CI entry.
import "./native-ui.test.mjs";

test('verified receipt displays localized execution and selected member outcomes without funds proof',async()=>{
 const e=environment();await settle();
 for(const [outcome,label,code] of [['succeeded','执行成功','0'],['rejected','执行被拒绝','7'],['partial','仅部分批次成员获接纳','0']]){
  const v=view(A,'INCLUSION_VERIFIED',{abciResultVerified:true,executionOutcome:outcome,abciExecutionCode:code,selectedMemberResultVerified:true,selectedMemberOutcome:outcome==='rejected'?'rejected':'admitted',fundsVerified:false});
  const lookup=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(A,'INCLUSION_VERIFIED',{view:v}));await lookup;
  assert.match(e.node('execution-result').textContent,new RegExp(label+' · code '+code));
  assert.match(e.node('member-result').textContent,outcome==='rejected'?/已拒绝/:/已获接纳/);
  assert.equal(e.node('level-tag').textContent,'INCLUSION_VERIFIED');
  assert.match(e.node('funds-result').textContent,/尚未验证/);
  assert.equal(e.uiEvents.filter(event=>event.channel==='receipt'&&event.value).at(-1).value.record.view.executionOutcome,outcome);
 }
});

test('ordinary proof setup distinguishes browser, macOS controls and transaction-specific context',async()=>{
 const status={paired:true,callerOsIdentityVerified:false,anchorConfigured:false,pqIndependentTrustConfigured:false};
 for(const [native,platform] of [[null,/请在 macOS 的 Network App 中配置/],[{available:true,ready:false},/在本窗口顶部选择/]]){
  const e=environment({status,native});await settle();
  assert.match(e.node('anchor-setup-guide').textContent,platform);
  assert.match(e.node('anchor-setup-guide').textContent,/独立证明材料…/);
  assert.match(e.node('anchor-setup-guide').textContent,/这笔交易.*SHA-256/);
  assert.match(e.node('anchor-summary').textContent,/RPC_ONLY/);
  assert.ok(htmlIDs.has('proof-file-purpose'));
  assert.equal(e.requests.length,0,'setup guidance must not fetch or activate trust');
 }
 const configured=environment({status:{...status,pqIndependentTrustConfigured:true}});await settle();
 assert.match(configured.node('anchor-summary').textContent,/只适用于该上下文指定的交易/);
 const classic=environment({status:{...status,anchorConfigured:true,checkpoint:{source:'operator fixture',height:'12',trustUntil:'2090-01-01T00:00:00Z'}}});await settle();
 assert.match(classic.node('anchor-summary').textContent,/经典 CometBFT 检查点/);
 assert.match(classic.node('anchor-summary').textContent,/与 PQ 上下文分别配置/);
 assert.match(classic.node('anchor-summary').textContent,/operator fixture.*12/);
});

test('checkpoint expiry and clock rollback show truthful recovery without promoting RPC reports',async()=>{
 for(const [reason,copy] of [['EXPIRED',/独立信任材料已过期/],['TRUST_CLOCK_UNAVAILABLE',/不可用或早于可信检查点/]]){
  const e=environment();await settle();const snapshot=record(A,'RPC_ONLY',{view:view(A,'RPC_ONLY',{reason})});
  const request=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(snapshot);await request;
  assert.equal(e.node('level-tag').textContent,'RPC_ONLY');assert.match(e.node('meta-reason').textContent,copy);assert.doesNotMatch(e.node('meta-reason').textContent,/原 CORE 信任上下文/);
  e.node('receipt-id').value=R1;const hist=e.emit('history-form','submit');e.take('/api/receipt').resolve(historical(snapshot));await hist;
  assert.match(e.node('meta-reason').textContent,copy);assert.match(e.node('level-tag').textContent,/历史记录/);assert.equal(e.rows.some(row=>row.classList.contains('reached')),false);
 }
});

test('superseded proof file read cannot clear a later selection or publish old evidence',async()=>{
 const e=environment();await settle();const input=e.node('proof-file');let inputValue='',finishOld,finishNew;
 Object.defineProperty(input,'value',{get(){return inputValue},set(value){inputValue=value;if(value==='')this.files=[]}});
 const old={name:'first.json',size:2,arrayBuffer:()=>new Promise(r=>{finishOld=r})};
 const next={name:'second.json',size:2,arrayBuffer:()=>new Promise(r=>{finishNew=r})};
 input.files=[old];input.value='first';const first=e.emit('proof-file','change');await settle();
 input.files=[next];input.value='second';const second=e.emit('proof-file','change');await settle();
 finishOld(new TextEncoder().encode('{}').buffer);await first;
 assert.equal(input.value,'second');assert.equal(input.files[0],next);assert.equal(e.requests.some(r=>r.path==='/api/verify'),false);
 finishNew(new TextEncoder().encode('{}').buffer);await settle();const request=e.take('/api/verify');request.resolve(view(A,'RPC_ONLY'));await second;
 assert.equal(input.value,'');assert.equal(e.node('level-tag').textContent,'RPC_ONLY');
});

test('late proof verification reply preserves a newer file selection and does not replace its evidence',async()=>{
 const e=environment();await settle();const input=e.node('proof-file');let inputValue='',finishNew;
 Object.defineProperty(input,'value',{get(){return inputValue},set(value){inputValue=value;if(value==='')this.files=[]}});
 input.files=[new File(['{}'],'first.json')];input.value='first';const first=e.emit('proof-file','change');await settle();const old=e.take('/api/verify');
 const next={name:'second.json',size:2,arrayBuffer:()=>new Promise(r=>{finishNew=r})};input.files=[next];input.value='second';const second=e.emit('proof-file','change');await settle();
 assert.equal(old.options.signal.aborted,true);old.resolve(view(A,'INCLUSION_VERIFIED'));await first;
 assert.equal(input.value,'second');assert.equal(input.files[0],next);assert.equal(e.node('evidence-meta').hidden,true);
 finishNew(new TextEncoder().encode('{}').buffer);await settle();e.take('/api/verify').resolve(view(A,'RPC_ONLY'));await second;
 assert.equal(input.value,'');assert.equal(e.node('level-tag').textContent,'RPC_ONLY');
});

test('proof filename is cleared when the selected transaction changes or pairing ends',async()=>{
 for(const change of ['tx','revoke']){
  const e=environment();await settle();const input=e.node('proof-file');input.files=[new File(['{}'],'first-proof.json')];
  const job=e.emit('proof-file','change');await settle();const request=e.take('/api/verify');request.resolve(view(A,'RPC_ONLY'));await job;
  assert.equal(e.node('proof-file-name').textContent,'first-proof.json');
  if(change==='tx'){e.node('tx-id').value=B;e.emit('tx-id','input');}else{const revoke=e.emit('revoke','click');e.take('/api/revoke').resolve({revoked:true});await revoke;}
  assert.equal(e.node('proof-file-name').textContent,'');assert.equal(e.node('evidence-meta').hidden,true);
 }
});

test('receipt lookup and proof verification bound a stalled response and its body',async()=>{
 for(const route of ['lookup','proof'])for(const stage of ['connection','body']){
  let unblock;const stalled=new Promise(r=>{unblock=r});let originalSignal;
  const fetch=async(path,request)=>{
   if(path==='/api/status')return {ok:true,status:200,json:async()=>({paired:true,callerOsIdentityVerified:false,anchorConfigured:false})};
   if(path==='/api/client-receipt'||path==='/api/verify'){
    originalSignal=request.signal;
    if(stage==='connection')return stalled;
    return {ok:true,status:200,json:()=>stalled};
   }
   if(path==='/api/node-report')return {ok:true,status:200,json:async()=>({classification:'RPC_ONLY',source:'fixture',reports:{status:{status:'unavailable'},latestBlock:{status:'unavailable'},validators:{status:'unavailable'}}})};
   if(path==='/api/native-status')return {ok:true,status:200,json:async()=>({browserIdentityVerified:false})};
   if(path==='/api/receipts')return {ok:true,status:200,json:async()=>({classification:'historical-local-projection',authority:false,receipts:[{receiptId:R1,txId:A,observedAt:'2026-10-31T10:00:00Z',reportedLevel:'RPC_ONLY'}]})};
   throw Error('unexpected '+path);
  };
  const e=environment({fetch});await settle();
  let work;if(route==='lookup')work=e.emit('lookup-form','submit');else{e.node('proof-file').files=[new File(['{}'],'fixture.json')];work=e.emit('proof-file','change');}
  await settle();assert.equal(e.node('receipt-list').children.length,1);const timer=[...e.timers.values()].find(t=>t.ms===40000);assert.ok(timer,route+' '+stage+' missing transport deadline');
  timer.fn();await work;assert.equal(originalSignal.aborted,true);assert.equal(e.node('evidence-meta').hidden,true);assert.match(e.node('notice').textContent,/超时/);assert.equal(e.node('lookup-button').disabled,false);assert.equal(e.node('receipt-list').children.length,1);
  unblock(stage==='connection'?{ok:true,status:200,json:async()=>route==='lookup'?record():view(A,'INCLUSION_VERIFIED')}:route==='lookup'?record():view(A,'INCLUSION_VERIFIED'));await settle();
  assert.equal(e.node('evidence-meta').hidden,true);assert.equal(e.rows.some(row=>row.classList.contains('reached')),false);
 }
});

test('superseding a pending proof read cancels it without claiming timeout or replacing the newer receipt',async()=>{
 const e=environment();await settle();const old=e.emit('lookup-form','submit'),request=e.take('/api/client-receipt');
 e.node('tx-id').value=B;e.emit('tx-id','input');assert.equal(request.options.signal.aborted,true);
 const next=e.emit('lookup-form','submit');e.take('/api/client-receipt').resolve(record(B,'RPC_ONLY'));await next;await old;
 const notice=e.node('notice').textContent;assert.doesNotMatch(notice,/超时/);request.resolve(record(A,'INCLUSION_VERIFIED'));await settle();
 assert.equal(e.node('meta-tx').textContent,B);assert.equal(e.node('level-tag').textContent,'RPC_ONLY');assert.equal(e.node('notice').textContent,notice);
});

test('proof read timeout allows later lookup of an already saved original receipt without retrying',async()=>{
 const e=environment();await settle();e.manual('/api/receipts');
 const lookup=e.emit('lookup-form','submit');const original=e.take('/api/client-receipt');await settle();
 const timer=[...e.timers.values()].find(t=>t.ms===40000);assert.ok(timer);timer.fn();await lookup;
 assert.match(e.node('notice').textContent,/未收到结果.*本机历史/);
 original.resolve(record(A,'RPC_ONLY'));await settle();assert.equal(e.node('evidence-meta').hidden,true);
 const refresh=e.emit('history-refresh','click');e.take('/api/receipts').resolve(list([{receiptId:R1,txId:A,observedAt:'2026-10-31T10:00:00Z',reportedLevel:'RPC_ONLY'}]));await refresh;
 const open=e.node('receipt-list').children[0].emit('click');e.take('/api/receipt').resolve(historical(record(A,'RPC_ONLY')));await open;
 assert.match(e.node('level-tag').textContent,/历史记录.*RPC_ONLY/);assert.equal(e.requests.some(r=>r.path==='/api/client-receipt'),false);
});

test('a stalled local proof file cannot block the UI or later trigger verification',async()=>{
 const e=environment();await settle();let finish;
 e.node('proof-file').files=[{name:'slow.json',size:2,arrayBuffer:()=>new Promise(r=>{finish=r})}];
 const job=e.emit('proof-file','change');await settle();
 const timer=[...e.timers.values()].find(t=>t.ms===30000);assert.ok(timer,'missing file read deadline');
 timer.fn();await job;assert.equal(e.node('evidence-meta').hidden,true);assert.match(e.node('notice').textContent,/读取证明文件超时/);assert.equal(e.node('lookup-button').disabled,false);
 finish(new TextEncoder().encode('{}').buffer);await settle();assert.equal(e.requests.some(r=>r.path==='/api/verify'),false);
});
