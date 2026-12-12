// Controlled UI DTOs only: these historical observations are not proof or authorization.
import test from 'node:test';
import assert from 'node:assert/strict';
import {environment,settle,A,view} from './test-support.mjs';
const obs={txId:A,height:'12',reportedLevel:'INCLUSION_VERIFIED',source:'independent fixture',contextPin:'a'.repeat(64),observedAt:'2026-11-28T00:00:00Z',historical:true};
const data=observations=>({classification:'historical-local-projection',authority:false,observations});
test('history entry reads saved observations without duplicating an in-flight read',async()=>{
 const e=environment();await settle();const read=e.client.onHistoryOpen(),request=e.take('/api/history');
 assert.equal(e.client.onHistoryOpen(),undefined);assert.equal(e.requests.some(item=>item.path==='/api/history'),false);
 request.resolve(data([obs]));await read;assert.equal(e.node('observation-list').children.length,1);
 const revoke=e.emit('revoke','click');e.take('/api/revoke').resolve({revoked:true});await revoke;
 assert.equal(e.client.onHistoryOpen(),undefined);assert.equal(e.requests.some(item=>item.path==='/api/history'),false);
});
test('original observations list is read only and manual selection does not verify automatically',async()=>{
 const e=environment();await settle();const job=e.emit('observation-refresh','click');const req=e.take('/api/history');req.resolve(data([obs]));await job;
 assert.match(e.node('observation-state').textContent,/1 条/);assert.equal(e.node('observation-list').children.length,1);assert.match(e.node('observation-list').textContent,/INCLUSION_VERIFIED/);
 e.node('observation-list').children[0].emit('click');assert.equal(e.uiEvents.at(-1).channel,'historicalProof');assert.equal(e.uiEvents.at(-1).value,A);
 assert.equal(e.requests.some(r=>r.path==='/api/verify'||r.path==='/api/client-receipt'),false);assert.equal(e.node('evidence-meta').hidden,true);
});
test('observations reject authority, malformed rows, oversize and discard replies after revoke',async()=>{
 for(const body of [{...data([obs]),authority:true},data([{...obs,historical:false}]),data([{...obs,txId:'bad'}]),data(Array(2049).fill(obs))]){
  const e=environment();await settle();const job=e.emit('observation-refresh','click');e.take('/api/history').resolve(body);await job;assert.equal(e.node('observation-list').children.length,0);assert.match(e.node('observation-state').textContent,/不可用/);
 }
 const e=environment();await settle();const job=e.emit('observation-refresh','click'),late=e.take('/api/history');const revoke=e.emit('revoke','click');e.take('/api/revoke').resolve({revoked:true});await revoke;assert.equal(late.options.signal.aborted,true);late.resolve(data([obs]));await job;assert.equal(e.node('observation-list').children.length,0);
});
test('successful proof import refreshes only observation metadata',async()=>{
 const e=environment();await settle();e.node('proof-file').files=[new File(['{}'],'fixture.json')];const job=e.emit('proof-file','change');await settle();e.take('/api/verify').resolve(view(A,'RPC_ONLY'));await job;
 const history=e.take('/api/history');history.resolve(data([obs]));await settle();assert.equal(e.node('observation-list').children.length,1);assert.equal(e.node('level-tag').textContent,'RPC_ONLY');
});

test('refresh retires previous selection and preserves old height as display text',async()=>{
 const e=environment();await settle();let job=e.emit('observation-refresh','click');e.take('/api/history').resolve(data([obs]));await job;
 const old=e.node('observation-list').children[0],count=e.uiEvents.length;job=e.emit('observation-refresh','click');old.emit('click');assert.equal(e.uiEvents.length,count);
 e.take('/api/history').resolve(data([{...obs,height:'legacy'}]));await job;assert.match(e.node('observation-list').textContent,/legacy/);old.emit('click');assert.equal(e.uiEvents.length,count);
});
test('all bounded observations remain reachable with page-bound selections',async()=>{
 const e=environment();await settle();const records=Array.from({length:101},(_,n)=>({...obs,txId:'0x'+n.toString(16).padStart(64,'0')}));const job=e.emit('observation-refresh','click');e.take('/api/history').resolve(data(records));await job;
 assert.equal(e.node('observation-list').children.length,50);assert.match(e.node('observation-page').textContent,/1\/3/);assert.equal(e.node('observation-prev').disabled,true);
 const stale=e.node('observation-list').children[0],events=e.uiEvents.length;e.emit('observation-next','click');stale.emit('click');assert.equal(e.uiEvents.length,events);assert.match(e.node('observation-page').textContent,/2\/3/);assert.equal(e.node('observation-list').children.length,50);
 e.emit('observation-next','click');assert.match(e.node('observation-page').textContent,/3\/3/);assert.equal(e.node('observation-list').children.length,1);assert.equal(e.node('observation-next').disabled,true);e.node('observation-list').children[0].emit('click');assert.equal(e.uiEvents.at(-1).value,records[100].txId);assert.equal(e.requests.some(r=>r.path==='/api/verify'),false);
 e.emit('observation-prev','click');assert.match(e.node('observation-page').textContent,/2\/3/);const revoke=e.emit('revoke','click');e.take('/api/revoke').resolve({revoked:true});await revoke;assert.equal(e.node('observation-list').children.length,0);assert.equal(e.node('observation-page').textContent,'');
});
