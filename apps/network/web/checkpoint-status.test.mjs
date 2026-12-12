// Controlled helper status fixtures through the real browser controller.
// A displayed checkpoint has no bearing on original proof verification.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {A, appSource, environment, record, settle} from './test-support.mjs';

const i18n=readFileSync(new URL('./i18n.js',import.meta.url),'utf8');
const deadline='2026-11-14T11:00:00.123456789Z';
const status={paired:true,callerOsIdentityVerified:false,anchorConfigured:true,pqIndependentTrustConfigured:true,
 checkpoint:{source:'Independent operator fixture',height:'9007199254740993',trustUntil:deadline}};
const pq='已配置独立 PQ 上下文。只适用于该上下文指定的交易，仍需核验实际证明。';
const expired='按此设备时间，经典 CometBFT 检查点已到期（{until}）。请更新原检查点，实际核验以本机服务为准。';
const unavailable='无法确认经典 CometBFT 检查点的配置。请在本机服务中重新检查。';
const unknown='独立上下文：尚未确认。RPC 查询不会自行取得独立验证标识。';
const displayed=env=>env.node('anchor-summary').textContent;

async function configured(response=status,options={}){
 const clock={now:Date.parse(deadline)-1000};
 const clockDate=class extends Date{static now(){return clock.now;}};
 const env=environment({status:response,source:i18n+'\n'+appSource,clockDate,...options});
 await settle();await settle();
 return {env,clock,locale:env.window.NetworkI18n};
}

test('proof configuration displays concurrently configured paths and the original high-precision values in twelve locales',async()=>{
 const {env,locale}=await configured();
 for(const lang of locale.locales){
  locale.setLocale(lang);env.client.rerenderLocale();
  const text=displayed(env);
  assert.ok(text.includes(locale.t(pq)),lang);
  assert.ok(text.includes(status.checkpoint.source),lang);
  assert.ok(text.includes(status.checkpoint.height),lang);
  assert.ok(text.includes(deadline),lang);
  assert.ok(text.includes(locale.t('配置材料后仍需核验实际证明。')),lang);
  assert.equal(env.node('level-tag').textContent,locale.t('尚未查询'),lang);
  assert.equal(env.requests.length,0);
 }
});

test('proof configuration expiry only changes the local setup summary and preserves the saved receipt',async()=>{
 const {env,clock,locale}=await configured();
 const saved=record(A,'STATE_VERIFIED');
 env.node('receipt-id').value=saved.receiptId;
 const read=env.emit('history-form','submit');
 env.take('/api/receipt').resolve({historical:true,authority:false,receipt:saved});
 await read;
 assert.match(env.node('level-tag').textContent,/历史记录.*STATE_VERIFIED/);
 const history=env.uiEvents.filter(v=>v.channel==='receipt').at(-1);
 const raw=env.node('raw-report').textContent;
 clock.now+=1000;env.fireTimers();
 assert.ok(displayed(env).includes(status.checkpoint.source),'do not expire before a fractional deadline');
 clock.now++;env.fireTimers();
 for(const lang of locale.locales){
  locale.setLocale(lang);env.client.rerenderLocale();
  const localized=locale.t(expired,{until:deadline});
  assert.ok(displayed(env).includes(localized),lang);
  assert.ok(displayed(env).includes(locale.t(pq)),lang);
  assert.ok(!displayed(env).includes(status.checkpoint.source),lang);
  if(lang!=='zh-Hans')assert.notEqual(localized,expired.replace('{until}',deadline),lang);
  assert.equal(env.uiEvents.filter(v=>v.channel==='receipt').at(-1),history);
  assert.equal(env.node('raw-report').textContent,raw);
  assert.match(env.node('level-tag').textContent,/STATE_VERIFIED/);
  assert.equal(env.rows.some(row=>row.classList.contains('reached')),false);
  assert.equal(env.requests.length,0);
 }
});

test('proof configuration rejects malformed classic data and discards an expired prior session timer',async()=>{
 for(const patch of [null,{}, {source:'Source',height:42,trustUntil:deadline},
  {source:'Source',height:'0',trustUntil:deadline}, {source:'Source',height:'9',trustUntil:'2026-02-30T11:00:00Z'},
  {source:{name:'Source'},height:'9',trustUntil:deadline}]) {
  const {env}=await configured({...status,checkpoint:patch});
  assert.ok(displayed(env).includes(unavailable));
  assert.ok(displayed(env).includes(pq));
  assert.doesNotMatch(displayed(env),/Source|2026-02-30|trusted until/);
 }
 const {env:alreadyExpired,clock}=await configured({...status,pqIndependentTrustConfigured:false,
  checkpoint:{...status.checkpoint,trustUntil:'2026-11-14T10:59:00Z'}});
 assert.ok(Date.parse('2026-11-14T10:59:00Z')<clock.now);
 assert.match(displayed(alreadyExpired),/已到期/);
 assert.doesNotMatch(displayed(alreadyExpired),/Independent operator fixture|已配置独立 PQ/);
 assert.equal(alreadyExpired.timers.size,0);

 let now=Date.parse(deadline)-1000;
 const clockDate=class extends Date{static now(){return now;}};
 const env=environment({pendingStatus:true,clockDate});
 env.take('/api/status').resolve(status);await settle();await settle();
 const originalTimer=[...env.timers.values()].find(timer=>timer.ms===1001);
 assert.ok(originalTimer);
 env.pageshow();
 assert.equal(displayed(env),unknown);
 env.take('/api/status').resolve({...status,anchorConfigured:false,checkpoint:null});await settle();await settle();
 now+=1000;originalTimer.fn();
 assert.equal(displayed(env),pq);
 assert.match(env.node('level-tag').textContent,/尚未查询/);
 assert.equal(env.requests.length,0);
});

test('checkpoint summary tracks forward and backward clock changes on foreground refresh without altering saved proof',async()=>{
 const {env,clock,locale}=await configured(status,{intervals:true});
 const saved=record(A,'STATE_VERIFIED');env.node('receipt-id').value=saved.receiptId;
 const read=env.emit('history-form','submit');env.take('/api/receipt').resolve({historical:true,authority:false,receipt:saved});await read;
 const history=env.uiEvents.filter(v=>v.channel==='receipt').at(-1),raw=env.node('raw-report').textContent;
 clock.now=Date.parse(deadline)+5000;env.visibility('hidden');assert.ok(displayed(env).includes(status.checkpoint.source));
 env.visibility('visible');assert.ok(displayed(env).includes(locale.t(expired,{until:deadline})));assert.equal([...env.timers.values()].some(timer=>timer.ms===1001),false);
 assert.equal(env.uiEvents.filter(v=>v.channel==='receipt').at(-1),history);assert.equal(env.node('raw-report').textContent,raw);assert.equal(env.rows.some(row=>row.classList.contains('reached')),false);
 assert.equal(env.requests.filter(r=>r.path==='/api/client-receipt').length,0);
 clock.now=Date.parse(deadline)-1000;env.tick();assert.ok(displayed(env).includes(status.checkpoint.source));assert.equal([...env.timers.values()].filter(timer=>timer.ms===1001).length,1);
 locale.setLocale('en');env.client.rerenderLocale();assert.ok(displayed(env).includes(status.checkpoint.source));
 env.pageshow();assert.equal(displayed(env),locale.t(unknown));clock.now=Date.parse(deadline)+5000;env.tick();assert.equal(displayed(env),locale.t(unknown));
});
