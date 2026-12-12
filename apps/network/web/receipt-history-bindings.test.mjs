// PUBLIC TEST DTOs through the actual client controller. Historical labels are
// not independent proof, current trust, Native identity or Wallet authority.
import test from 'node:test';
import assert from 'node:assert/strict';
import {environment,settle,A,B,R1,R2,record} from './test-support.mjs';

const history=receipts=>({classification:'historical-local-projection',authority:false,receipts});
const original=receipt=>({historical:true,authority:false,receipt});
const summary=(r=record(),optional=true)=>({receiptId:r.receiptId,txId:r.txId,observedAt:r.observedAt,reportedLevel:r.view.level,...(optional?{source:r.view.source,reason:r.view.reason,detail:r.view.detail}:{})});
async function ready(){const e=environment();await settle();await settle();e.manual('/api/receipts');return e}
async function list(e,rows){const job=e.emit('history-refresh','click');e.take('/api/receipts').resolve(history(rows));await job}
function cleared(e){assert.equal(e.node('evidence-meta').hidden,true);assert.equal(e.node('raw-panel').hidden,true);assert.equal(e.node('raw-report').textContent,'');assert.equal(e.rows.some(r=>r.classList.contains('reached')),false);assert.equal(e.uiEvents.some(v=>v.channel==='receipt'&&v.value?.historical===true),false)}

test('history refresh respects the page chosen while the request is in flight',async()=>{
 const e=await ready(),rows=Array.from({length:42},(_,i)=>summary(record('0x'+(i+1).toString(16).padStart(64,'0'),'RPC_ONLY',{receiptId:(i+1).toString(16).padStart(64,'0')})));
 await list(e,rows);e.emit('history-next','click');assert.match(e.node('history-page').textContent,/2\/3/);
 const refresh=e.emit('history-refresh','click'),response=e.take('/api/receipts');e.emit('history-next','click');assert.match(e.node('history-page').textContent,/3\/3/);
 response.resolve(history(rows));await refresh;
 assert.match(e.node('history-page').textContent,/3\/3/);
 assert.equal(e.node('receipt-list').children.length,2);assert.match(e.node('receipt-list').children[0].textContent,new RegExp(rows[40].txId));
 const shrink=e.emit('history-refresh','click');e.take('/api/receipts').resolve(history(rows.slice(0,21)));await shrink;
 assert.match(e.node('history-page').textContent,/2\/2/);assert.equal(e.node('receipt-list').children.length,1);
 const filterRefresh=e.emit('history-refresh','click'),pending=e.take('/api/receipts');e.client.setHistoryFilter('verified');
 pending.resolve(history(rows));await filterRefresh;assert.equal(e.node('receipt-list').children.length,0);assert.equal(e.node('history-page').textContent,'');
});

test('retired receipt rows cannot start reads after list replacement or filter changes',async()=>{
 const e=await ready(),r=record();await list(e,[summary(r)]);const old=e.node('receipt-list').children[0];
 await list(e,[summary(r)]);const replaced=e.node('receipt-list').children[0];
 old.emit('click');assert.equal(e.requests.some(request=>request.path==='/api/receipt'),false);
 e.client.setHistoryFilter('verified');replaced.emit('click');
 assert.equal(e.requests.some(request=>request.path==='/api/receipt'),false);
 const current=e.node('receipt-list').children[0],open=current.emit('click');
 e.take('/api/receipt').resolve(original(r));await open;
 assert.equal(e.node('level-tag').textContent,'历史记录 · INCLUSION_VERIFIED');
});
test('receipt rows from a revoked pairing cannot read under a later pairing',async()=>{
 const e=await ready(),r=record();await list(e,[summary(r)]);const old=e.node('receipt-list').children[0];
 const revoke=e.emit('revoke','click');e.take('/api/revoke').resolve({revoked:true});await revoke;
 e.node('pair-code').value='new-code';const pair=e.emit('pair-form','submit');
 e.take('/api/pair/challenge').resolve({challenge:'new-challenge'});await settle();
 e.take('/api/pair').resolve({ticket:'new-ticket'});await settle();
 e.take('/api/receipts').resolve(history([summary(r)]));await pair;
 old.emit('click');assert.equal(e.requests.some(request=>request.path==='/api/receipt'),false);
 const open=e.node('receipt-list').children[0].emit('click'),request=e.take('/api/receipt');
 assert.equal(request.options.headers.Authorization,'Bearer new-ticket');request.resolve(original(r));await open;
 assert.equal(e.node('level-tag').textContent,'历史记录 · INCLUSION_VERIFIED');
});
test('history timeout does not claim an earlier list exists when none was loaded',async()=>{
 const e=await ready();const job=e.emit('history-refresh','click');e.take('/api/receipts');
 const timer=[...e.timers.values()].filter(t=>t.ms===40000).at(-1);assert.ok(timer);timer.fn();await job;
 assert.equal(e.node('receipt-list').children.length,0);
 assert.match(e.node('history-state').textContent,/超时/);
 assert.doesNotMatch(e.node('history-state').textContent,/继续显示/);
});
test('receipt rows from the previous page cannot initiate reads after navigation',async()=>{
 const e=await ready(),rows=Array.from({length:21},(_,i)=>summary(record(A,'INCLUSION_VERIFIED',{receiptId:(i+1).toString(16).padStart(64,'0')})));
 await list(e,rows);const old=e.node('receipt-list').children[0];e.emit('history-next','click');
 assert.equal(e.node('receipt-list').children.length,1);old.emit('click');
 assert.equal(e.requests.some(request=>request.path==='/api/receipt'),false);
 const open=e.node('receipt-list').children[0].emit('click'),request=e.take('/api/receipt');
 assert.equal(JSON.parse(request.options.body).id,rows[20].receiptId);
 request.resolve(original(record(A,'INCLUSION_VERIFIED',{receiptId:rows[20].receiptId})));await open;
 assert.equal(e.node('level-tag').textContent,'历史记录 · INCLUSION_VERIFIED');
});

test('receipt history rejects malformed observation dates and optional metadata before verified labels enter the list',async()=>{
 const dates=[null,0,1,{},['2026-10-31T10:00:00Z'],'now','2026-02-30T10:00:00Z','2025-02-29T10:00:00Z','2026-10-31T24:00:00Z','2026-10-31T10:00:00+24:00','2026-10-31T10:00:00+08:60','2026-10-31T10:00:00.1234567890Z'];
 for(const observedAt of dates){const e=await ready();await list(e,[{...summary(),observedAt}]);assert.equal(e.node('receipt-list').children.length,0,'invalid observedAt '+JSON.stringify(observedAt));assert.match(e.node('history-state').textContent,/历史读取未完成/);}
 for(const key of ['source','reason','detail'])for(const value of [null,0,{},[]]){const e=await ready();await list(e,[{...summary(),[key]:value}]);assert.equal(e.node('receipt-list').children.length,0,key+' must remain a string');}
});
test('receipt history binds selected summary level time and optional fields to the original record',async()=>{
 const edits=[r=>r.observedAt='2026-10-31T11:00:00Z',r=>r.view.level='STATE_VERIFIED',r=>r.view.source='foreign source',r=>r.view.reason='FOREIGN_REASON',r=>r.view.detail='foreign detail',r=>{r.txId=B;r.view.txId=B}];
 for(const mutate of edits){const e=await ready(),r=record();await list(e,[summary(r)]);const open=e.node('receipt-list').children[0].emit('click'),foreign=structuredClone(r);mutate(foreign);e.take('/api/receipt').resolve(original(foreign));await open;cleared(e);assert.match(e.node('notice').textContent,/历史回执未取得/);}
});
test('receipt history direct-id read validates record and view types before displaying saved proof labels',async()=>{
 const edits=[r=>r.observedAt=null,r=>r.observedAt=0,r=>r.contextPin=17,r=>r.contextPin='x'.repeat(65),r=>r.view.source={},r=>r.view.reason=[],r=>r.view.detail={},r=>r.view.height=12,r=>r.view.abciResultVerified='true',r=>r.view.executionOutcome={},r=>r.reportText=123,r=>r.reportedBy={},r=>r.reportCollection={status:'reported',source:{}},r=>{r.txId=[A];r.view.txId=[A]}];
 for(const mutate of edits){const e=await ready(),r=record(A,'STATE_VERIFIED');mutate(r);e.node('receipt-id').value=R1;const open=e.emit('history-form','submit');e.take('/api/receipt').resolve(original(r));await open;cleared(e);assert.match(e.node('notice').textContent,/历史回执未取得/);}
});
test('receipt history valid legacy STATE metadata and nanosecond offset survive without becoming current proof',async()=>{
 const e=await ready(),r=record(A,'STATE_VERIFIED',{observedAt:'2024-02-29T23:59:59.123456789+08:30',contextPin:'fixture-context-digest',report:{hash:A,amount:9007199254740992},reportText:'{\n"hash":"'+A+'","amount":9007199254740993\n}'});await list(e,[summary(r,false)]);assert.equal(e.node('receipt-list').children.length,1);const open=e.node('receipt-list').children[0].emit('click');e.take('/api/receipt').resolve(original(r));await open;assert.equal(e.node('level-tag').textContent,'历史记录 · STATE_VERIFIED');assert.equal(e.node('raw-report').textContent,r.reportText);assert.equal(e.rows.some(row=>row.classList.contains('reached')),false);const event=e.uiEvents.filter(v=>v.channel==='receipt'&&v.value?.historical).at(-1);assert.equal(event.value.record.observedAt,r.observedAt);assert.equal(event.value.record.contextPin,'fixture-context-digest');assert.match(e.node('funds-result').textContent,/不证明当前/);
 const minimal=await ready(),old=record(A,'STATE_VERIFIED',{view:{txId:A,level:'STATE_VERIFIED'},reportCollection:[],proofCollection:null});minimal.node('receipt-id').value=R1;const manual=minimal.emit('history-form','submit');minimal.take('/api/receipt').resolve(original(old));await manual;assert.equal(minimal.node('level-tag').textContent,'历史记录 · STATE_VERIFIED');assert.equal(minimal.rows.some(row=>row.classList.contains('reached')),false);
});
test('receipt history preserves valid optional empty fields long original detail and exact nanoseconds for binding',async()=>{
 const e=await ready(),r=record(A,'STATE_VERIFIED',{observedAt:'2000-02-29T12:00:00.123456789-03:30',contextPin:''});r.view.source='';r.view.reason='';r.view.detail='原始详情\n'.repeat(600);await list(e,[summary(r)]);assert.equal(e.node('receipt-list').children.length,1);const open=e.node('receipt-list').children[0].emit('click');e.take('/api/receipt').resolve(original(r));await open;assert.equal(e.node('evidence-meta').hidden,false);assert.equal(e.uiEvents.filter(v=>v.channel==='receipt'&&v.value?.historical).at(-1).value.record.view.detail,r.view.detail);
 const tiny=await ready(),base=record(A,'STATE_VERIFIED',{observedAt:'2026-10-31T10:00:00.123456789+00:00'});await list(tiny,[summary(base)]);const changed=structuredClone(base),read=tiny.node('receipt-list').children[0].emit('click');changed.observedAt='2026-10-31T10:00:00.123456780+00:00';assert.equal(Date.parse(changed.observedAt),Date.parse(base.observedAt));tiny.take('/api/receipt').resolve(original(changed));await read;cleared(tiny);
});
test('receipt history list validation is atomic bounded and manual known ids use the same summary binding',async()=>{
 for(const rows of [[summary(),{...summary(record(B,'RPC_ONLY',{receiptId:R2})),source:'界'.repeat(1366)}],[summary(),summary()],[{...summary(),txId:[A]}],Array.from({length:2049},()=>summary())]){const e=await ready();await list(e,rows);assert.equal(e.node('receipt-list').children.length,0);assert.match(e.node('history-state').textContent,/历史读取未完成/);}
 const e=await ready(),r=record();await list(e,[summary(r)]);e.node('receipt-id').value=R1;const read=e.emit('history-form','submit');e.take('/api/receipt').resolve(original({...r,observedAt:'2026-10-31T12:00:00Z'}));await read;cleared(e);
});
test('receipt history failed original replacement clears saved detail and never exports the foreign record',async()=>{
 const e=await ready();e.node('receipt-id').value=R1;const first=e.emit('history-form','submit');e.take('/api/receipt').resolve(original(record(A,'STATE_VERIFIED')));await first;assert.equal(e.node('evidence-meta').hidden,false);e.node('receipt-id').value=R2;const second=e.emit('history-form','submit');assert.equal(e.node('raw-report').textContent,'');e.take('/api/receipt').resolve(original(record(B,'STATE_VERIFIED',{receiptId:R2,observedAt:null})));await second;assert.equal(e.node('evidence-meta').hidden,true);assert.equal(e.node('raw-report').textContent,'');assert.equal(e.uiEvents.filter(v=>v.channel==='receipt').at(-1).value,null);assert.equal(e.uiEvents.some(v=>v.channel==='receipt'&&v.value?.record.receiptId===R2),false);
});
test('receipt history supersession revoke and new helper scope reject late lists and details',async()=>{
 const e=await ready();await list(e,[summary()]);const old=e.node('receipt-list').children[0].emit('click'),late=e.take('/api/receipt');e.node('receipt-id').value=R2;const current=e.emit('history-form','submit');e.take('/api/receipt').resolve(original(record(B,'RPC_ONLY',{receiptId:R2})));await current;late.resolve(original(record()));await old;assert.equal(e.node('meta-receipt').textContent,R2);assert.equal(e.node('meta-tx').textContent,B);
 const pending=e.emit('history-refresh','click'),lateList=e.take('/api/receipts');e.node('receipt-id').value=R1;const detail=e.emit('history-form','submit'),lateDetail=e.take('/api/receipt'),revoke=e.emit('revoke','click');e.take('/api/revoke').resolve({revoked:true});await revoke;lateList.resolve(history([summary()]));lateDetail.resolve(original(record()));await pending;await detail;assert.equal(e.node('receipt-list').children.length,0);assert.equal(e.node('evidence-meta').hidden,true);assert.equal(e.node('raw-report').textContent,'');assert.equal(e.node('lookup-button').disabled,true);
 const fresh=await ready();fresh.node('receipt-id').value=R1;const oldRead=fresh.emit('history-form','submit'),oldReply=fresh.take('/api/receipt');fresh.pageshow();await settle();oldReply.resolve(original(record()));await oldRead;assert.equal(fresh.node('evidence-meta').hidden,true);assert.equal(fresh.uiEvents.filter(v=>v.channel==='receipt'&&v.value?.historical).length,0);
});

const storeUnavailable = {error:'RECEIPTS_UNAVAILABLE'};

function assertHistoryUnavailable(e) {
  assert.equal(e.node('receipt-list').children.length,0);
  assert.match(e.node('history-state').textContent,/历史读取未完成.*RECEIPTS_UNAVAILABLE/);
  assert.equal(e.node('history-refresh').disabled,false);
  assert.equal(e.node('revoke').hidden,false);
  assert.equal(e.storage.get('ynxNetworkTicket'),'ticket');
}

function assertNoReceipt(e) {
  assert.equal(e.node('evidence-meta').hidden,true);
  assert.equal(e.node('raw-panel').hidden,true);
  assert.equal(e.node('raw-report').textContent,'');
  assert.equal(e.uiEvents.filter(event=>event.channel==='receipt').at(-1).value,null);
}

test('receipt history store unavailable clears an open historical detail and its export on list failure',async()=>{
  const e=await ready(),r=record();
  await list(e,[summary(r)]);
  const open=e.node('receipt-list').children[0].emit('click');
  e.take('/api/receipt').resolve(original(r));
  await open;
  assert.equal(e.node('evidence-meta').hidden,false);
  assert.equal(e.uiEvents.filter(event=>event.channel==='receipt').at(-1).value.historical,true);

  const refresh=e.emit('history-refresh','click');
  e.take('/api/receipts').resolve(storeUnavailable,503);
  await refresh;
  assertHistoryUnavailable(e);
  assertNoReceipt(e);
});

test('receipt history store unavailable aborts the counterpart read and discards its late success',async()=>{
  for (const failureSide of ['list','detail']) {
    const e=await ready(),r=record();
    await list(e,[summary(r)]);
    const open=e.node('receipt-list').children[0].emit('click'),detail=e.take('/api/receipt');
    const refresh=e.emit('history-refresh','click'),listing=e.take('/api/receipts');

    const [failed,late]=failureSide==='list'?[listing,detail]:[detail,listing];
    failed.resolve(storeUnavailable,503);
    await (failureSide==='list'?refresh:open);
    assert.equal(late.options.signal.aborted,true,failureSide);
    assertHistoryUnavailable(e);
    assertNoReceipt(e);

    late.resolve(failureSide==='list'?original(r):history([summary(r)]));
    await Promise.all([open,refresh]);
    assertHistoryUnavailable(e);
    assertNoReceipt(e);
  }
});

test('receipt history store unavailable leaves a current transaction lookup and report independent',async()=>{
  const e=await ready(),r=record(A,'RPC_ONLY');
  await list(e,[summary(r)]);
  const lookup=e.emit('lookup-form','submit'),current=e.take('/api/client-receipt');
  const refresh=e.emit('history-refresh','click');
  e.take('/api/receipts').resolve(storeUnavailable,503);
  await refresh;
  assertHistoryUnavailable(e);
  assert.equal(current.options.signal.aborted,false);

  current.resolve(r);
  await settle();
  const notice=e.node('notice').textContent;
  e.take('/api/receipts').resolve(storeUnavailable,503);
  await lookup;
  await settle();
  assertHistoryUnavailable(e);
  assert.equal(e.node('evidence-meta').hidden,false);
  assert.equal(e.node('level-tag').textContent,'RPC_ONLY');
  assert.equal(e.node('notice').textContent,notice);
  assert.match(e.node('raw-report').textContent,new RegExp(A));
  assert.equal(e.uiEvents.filter(event=>event.channel==='receipt').at(-1).value.historical,false);
});

test('receipt history store unavailable requires the exact status and error code',async()=>{
  const e=await ready(),r=record();
  await list(e,[summary(r)]);
  const missing=e.node('receipt-list').children[0].emit('click');
  e.take('/api/receipt').resolve({error:'RECEIPT_NOT_FOUND'},404);
  await missing;
  assert.equal(e.node('receipt-list').children.length,1);
  assertNoReceipt(e);

  const open=e.node('receipt-list').children[0].emit('click');
  e.take('/api/receipt').resolve(original(r));
  await open;
  for (const [status,body] of [[503,{error:'OTHER_FAILURE'}],[502,storeUnavailable]]) {
    const refresh=e.emit('history-refresh','click');
    e.take('/api/receipts').resolve(body,status);
    await refresh;
    assert.equal(e.node('evidence-meta').hidden,false);
    assert.equal(e.node('meta-receipt').textContent,r.receiptId);
  }
});

test('history timeouts preserve the same-session selected page and never display late results',async()=>{
 const e=await ready();const rows=Array.from({length:22},(_,i)=>{const r=record(A,'RPC_ONLY',{receiptId:i.toString(16).padStart(64,'0')});return summary(r)});
 await list(e,rows);e.emit('history-next','click');const previous=e.node('history-page').textContent;assert.match(previous,/2\/2/);
 const refresh=e.emit('history-refresh','click'),late=e.take('/api/receipts');await settle();
 const timer=[...e.timers.values()].find(t=>t.ms===40000);assert.ok(timer,'history request missing deadline');timer.fn();await refresh;
 assert.equal(late.options.signal.aborted,true);assert.equal(e.node('history-page').textContent,previous);assert.match(e.node('history-state').textContent,/超时.*上次/);
 late.resolve(history([]));await settle();assert.equal(e.node('history-page').textContent,previous);assert.equal(e.node('receipt-list').children.length,2);
 const open=e.node('receipt-list').children[0].emit('click'),detail=e.take('/api/receipt');await settle();
 const detailTimer=[...e.timers.values()].find(t=>t.ms===40000);assert.ok(detailTimer);detailTimer.fn();await open;
 assert.equal(detail.options.signal.aborted,true);assert.equal(e.node('evidence-meta').hidden,true);assert.match(e.node('notice').textContent,/超时/);
 detail.resolve(original(record()));await settle();assert.equal(e.node('evidence-meta').hidden,true);assert.equal(e.node('receipt-list').children.length,2);
});

test('history timeout respects current filter and cannot retain an old session after revoke',async()=>{
 const e=await ready(),a=record(A,'RPC_ONLY'),b=record(B,'INCLUSION_VERIFIED',{receiptId:R2});await list(e,[summary(a),summary(b)]);
 e.client.setHistoryFilter('verified');assert.equal(e.node('receipt-list').children.length,1);assert.match(e.node('receipt-list').textContent,/INCLUSION_VERIFIED/);
 const refresh=e.emit('history-refresh','click'),late=e.take('/api/receipts');await settle();const timer=[...e.timers.values()].find(t=>t.ms===40000);assert.ok(timer);timer.fn();await refresh;
 assert.equal(e.node('receipt-list').children.length,1);assert.match(e.node('receipt-list').textContent,/INCLUSION_VERIFIED/);
 const revoke=e.emit('revoke','click');e.take('/api/revoke').resolve({revoked:true});await revoke;assert.equal(e.node('receipt-list').children.length,0);
 late.resolve(history([summary(a),summary(b)]));await settle();assert.equal(e.node('receipt-list').children.length,0);assert.equal(e.node('evidence-meta').hidden,true);
});
