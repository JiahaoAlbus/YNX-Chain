// Run after npm ci --ignore-scripts --prefix internal/explorer.
const fs=require('fs'), vm=require('vm'), assert=require('assert');
const {parseHTML}=require('linkedom');
const file=require('path').join(__dirname,'web.go');
const src=fs.readFileSync(file,'utf8'); const html=src.match(/const indexHTML = `([\s\S]*?)`\s*$/)[1];
const {window}=parseHTML(html); const {document}=window; const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}};
let queue=[]; const fetch=async path=>{let item=queue.shift(); if(!item) throw Error('unexpected '+path); assert.match(path,item.path); return item.response instanceof Promise ? item.response : item.response};
const ok=data=>({ok:true,json:async()=>data}); const bad=code=>({ok:false,status:['invalid_cursor','legacy_cursor_expired'].includes(code)?400:503,json:async()=>({code})});
const meta={cursorVersion:2,snapshotHeight:'100',snapshotBlockHash:'aaa'};
const activity=(hash,cursor='more',m=meta)=>({...m,transactions:[{hash,type:'transfer',amount:1}],fundsFlow:{inboundYnxt:1,outboundYnxt:0},nextCursor:cursor});
const acct=(name,a)=>({account:{address:name},addressFormats:{ynxAddress:name},activity:a});
const store=new Map(); const loc={pathname:'/'}; const ctx={document,window,fetch,localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},location:loc,history:{pushState(){}},navigator:{clipboard:{writeText:async()=>{}}},URL,Intl,Date,console,setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){}};
Object.assign(window,{setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},location:loc});
queue=[{path:/summary/,response:ok({network:{name:'test'}})},{path:/blocks\/latest/,response:ok({blocks:[]})},{path:/api\/txs/,response:ok({transactions:[]})},{path:/validators/,response:ok({})},{path:/analytics/,response:ok({})},{path:/accounts\?/,response:ok({accounts:[]})}];
vm.createContext(ctx); vm.runInContext(script+'\n;globalThis.testAPI={search,showDrawer,closeDrawer,renderAccounts};',ctx);
const tick=()=>new Promise(r=>setImmediate(r));
(async()=>{await tick(); const api=ctx.testAPI;
async function open(name,a){queue.push({path:/api\/search/,response:ok({path:'/api/accounts/'+name,type:'account'})},{path:new RegExp('/api/accounts/'+name),response:ok(acct(name,a))});await api.search(name,false);}
function click(){const btn=document.querySelector('[data-activity-cursor]');assert(btn,'expected cursor');return document.getElementById('detailContent').onclick({target:btn});}
await open('alice',activity('A1')); queue.push({path:/alice\/activity/,response:ok(activity('A2',''))}); await click(); assert.match(document.getElementById('detailContent').textContent,/A1/); assert.match(document.getElementById('detailContent').textContent,/A2/);
const accountV4={cursorVersion:4,snapshotHeight:'1',snapshotBlockHash:'block-1',snapshotContentRoot:'a'.repeat(64)};
await open('alice',activity('V4-FIRST','more',accountV4));queue.push({path:/alice\/activity/,response:ok(activity('V4-OLDER','',accountV4))});await click();assert.match(document.getElementById('detailContent').textContent,/V4-FIRST/);assert.match(document.getElementById('detailContent').textContent,/V4-OLDER/);
const accountV3={cursorVersion:3,snapshotHeight:'1',snapshotBlockHash:'block-1'};
await open('alice',activity('V3-FIRST','more',accountV3)); queue.push({path:/alice\/activity/,response:ok(activity('V3-OLDER','more2',accountV3))}); await click(); assert.match(document.getElementById('detailContent').textContent,/V3-FIRST/); assert.match(document.getElementById('detailContent').textContent,/V3-OLDER/);
queue.push({path:/alice\/activity/,response:bad('invalid_cursor')}); await click(); assert.match(document.getElementById('detailContent').textContent,/V3-OLDER/); assert.ok(document.querySelector('[data-restart-account]'));
const scanFirst={...activity('unused','scan-1',accountV4),transactions:[],scanIncomplete:true,fundsFlow:{inboundYnxtExact:'0',outboundYnxtExact:'0'}};
await open('alice',scanFirst); assert.match(document.getElementById('detailContent').textContent,/scan.*continue/i);
const scanEmpty={...scanFirst,nextCursor:'scan-2'};
queue.push({path:/alice\/activity/,response:ok(scanEmpty)}); await click(); assert.match(document.getElementById('detailContent').textContent,/scan.*continue/i); assert.equal(document.querySelector('[data-activity-cursor]').dataset.activityCursor,'scan-2');
queue.push({path:/alice\/activity/,response:bad('snapshot_warming')}); await click(); assert.equal(document.querySelector('[data-activity-cursor]').dataset.activityCursor,'scan-2');
queue.push({path:/alice\/activity/,response:ok({...activity('V4-FOUND','',accountV4),scanIncomplete:false})}); await click(); assert.match(document.getElementById('detailContent').textContent,/V4-FOUND/); assert.equal(document.querySelector('[data-activity-cursor]'),null);
await open('alice',scanFirst); queue.push({path:/alice\/activity/,response:ok({...scanEmpty,snapshotContentRoot:'b'.repeat(64)})}); await click(); assert.equal(document.querySelector('[data-activity-cursor]'),null); assert.match(document.getElementById('toast').textContent,/start again/);
for(const changed of [{snapshotHeight:'2'},{snapshotBlockHash:'fork'},{snapshotContentRoot:'b'.repeat(64)},{snapshotContentRoot:undefined},{cursorVersion:99}]){await open('alice',activity('V4-FIRST','more',accountV4));queue.push({path:/alice\/activity/,response:ok(activity('V4-MIXED','',{...accountV4,...changed}))});await click();assert.match(document.getElementById('detailContent').textContent,/V4-FIRST/);assert.doesNotMatch(document.getElementById('detailContent').textContent,/V4-MIXED/);assert.equal(document.querySelector('[data-activity-cursor]'),null);assert.match(document.getElementById('toast').textContent,/start again/);}
for(const code of ['snapshot_warming','snapshot_capacity_exhausted','snapshot_canceled']){await open('alice',activity('V4-FIRST','more',accountV4));queue.push({path:/alice\/activity/,response:bad(code)});await click();assert.ok(document.querySelector('[data-activity-cursor]'));queue.push({path:/alice\/activity/,response:ok(activity('V4-OLDER','',accountV4))});await click();assert.match(document.getElementById('detailContent').textContent,/V4-OLDER/);}
await open('alice',activity('V4-FIRST','more',{...accountV4,snapshotContentRoot:undefined}));assert.ok(document.querySelector('.result-error'));
for(const code of ['invalid_cursor','legacy_cursor_expired']){await open('alice',activity('V4-FIRST','more',accountV4));queue.push({path:/alice\/activity/,response:bad(code)});await click();assert.match(document.getElementById('detailContent').textContent,/V4-FIRST/);assert.equal(document.querySelector('[data-activity-cursor]'),null);assert.match(document.getElementById('toast').textContent,/start again/);}
await open('alice',activity('A1')); let d=deferred(); queue.push({path:/alice\/activity/,response:d.promise});let pending=click(); await open('bob',activity('B1')); d.resolve(ok(activity('A2',''))); await pending; assert.match(document.getElementById('detailContent').textContent,/B1/); assert.doesNotMatch(document.getElementById('detailContent').textContent,/A2/);
await open('alice',activity('A1')); d=deferred(); queue.push({path:/alice\/activity/,response:d.promise}); pending=click(); const waiting=deferred(); queue.push({path:/api\/search/,response:waiting.promise}); const switching=api.search('bob',false); d.resolve(ok(activity('A2',''))); await pending; assert.doesNotMatch(document.getElementById('detailContent').textContent,/A2/); queue.push({path:/api\/accounts\/bob/,response:ok(acct('bob',activity('B1')))}); waiting.resolve(ok({path:'/api/accounts/bob',type:'account'})); await switching; assert.match(document.getElementById('detailContent').textContent,/B1/);
await open('alice',activity('A1'));queue.push({path:/alice\/activity/,response:ok(activity('OLD','',{...meta,snapshotBlockHash:'different'}))});await click();assert.doesNotMatch(document.getElementById('detailContent').textContent,/OLD/);assert.match(document.getElementById('toast').textContent,/start again/);assert.equal(document.querySelector('[data-activity-cursor]'),null);
for(const code of ['invalid_cursor','legacy_cursor_expired']){await open('alice',activity('A1'));queue.push({path:/alice\/activity/,response:bad(code)});await click();assert.match(document.getElementById('toast').textContent,/start again/);assert.equal(document.querySelector('[data-activity-cursor]'),null);}
await open('alice',activity('L1','more',{}));queue.push({path:/alice\/activity/,response:ok(activity('L2','',{}))});await click();assert.match(document.getElementById('detailContent').textContent,/L1/);assert.match(document.getElementById('detailContent').textContent,/L2/);
const amountFailures=[];
for (const [name, initial, incoming, expected] of [
  ['large-decimal-strings','9007199254740993','5','9,007,199,254,740,998 YNXT'],
  ['safe-numbers',10,5,'15 YNXT'],
  ['sum-crosses-safe-range',9007199254740991,1,'9,007,199,254,740,992 YNXT'],
]) {
  const first=activity('A1'); first.fundsFlow.inboundYnxt=initial;
  await open('alice',first);
  const second=activity('A2',''); second.fundsFlow.inboundYnxt=incoming;
  queue.push({path:/alice\/activity/,response:ok(second)}); await click();
  try { assert.equal(document.querySelector('.flow-line strong').textContent, expected, name); } catch(error) { amountFailures.push(error); }
}
const unsafe=activity('A1'); unsafe.fundsFlow.inboundYnxt=JSON.parse('9007199254740993');
await open('alice',unsafe);
try { assert.doesNotMatch(document.querySelector('.flow-line strong').textContent,/9,007,199,254,740,992/, 'unsafe JSON number must not appear exact'); assert.match(document.querySelector('.flow-line strong').textContent,/unavailable/i); } catch(error) { amountFailures.push(error); }
if (amountFailures.length) throw new AggregateError(amountFailures,'amount precision');
const exactCases=[
  {name:'exact fields',old:JSON.parse('9007199254740993'),oldExact:'9007199254740993',next:5,nextExact:'5',expected:'9,007,199,254,740,998 YNXT'},
  {name:'negative amounts',old:-10,oldExact:'-10',next:-5,nextExact:'-5',expected:'-15 YNXT'},
  {name:'int64 cross-page sum',old:JSON.parse('9223372036854775807'),oldExact:'9223372036854775807',next:1,nextExact:'1',expected:'9,223,372,036,854,775,808 YNXT'},
  {name:'invalid exact does not fall back',old:1,oldExact:'2',next:1,nextExact:'1',expected:'Explorer data is temporarily unavailable. YNXT'},
  {name:'conflicting legacy string does not fall back',old:'4',oldExact:'5',next:1,nextExact:'1',expected:'Explorer data is temporarily unavailable. YNXT'},
  {name:'fractional legacy cannot validate integer',old:1.5,oldExact:'1',next:1,nextExact:'1',expected:'Explorer data is temporarily unavailable. YNXT'},
];
for(const item of exactCases){const first=activity('A1'); first.fundsFlow.inboundYnxt=item.old; first.fundsFlow.inboundYnxtExact=item.oldExact; await open('alice',first); const next=activity('A2',''); next.fundsFlow.inboundYnxt=item.next; next.fundsFlow.inboundYnxtExact=item.nextExact; queue.push({path:/alice\/activity/,response:ok(next)}); await click(); assert.equal(document.querySelector('.flow-line strong').textContent,item.expected,item.name);}
const rounded=JSON.parse('9007199254740993');
api.showDrawer('transaction','tx',{hash:'tx',amount:rounded,amountExact:'9007199254740993',fee:rounded,feeExact:'9007199254740993',gas:{feeYnxt:rounded}});
assert.match(document.getElementById('detailContent').textContent,/9,007,199,254,740,993 YNXT/);
assert.doesNotMatch(document.getElementById('detailContent').textContent,/9,007,199,254,740,992 YNXT/);
api.showDrawer('transaction','old-tx',{hash:'old-tx',amount:0,gas:{feeYnxt:5}});
assert.match(document.getElementById('detailContent').textContent,/5 YNXT/);
api.showDrawer('account','alice',{account:{address:'alice',balance:rounded,balanceExact:'9007199254740993',staked:rounded,stakedExact:'9007199254740993'},activity:activity('A1')});
assert.match(document.getElementById('detailContent').textContent,/9,007,199,254,740,993 YNXT/);
api.showDrawer('account','alice',{account:{address:'alice',balance:rounded,staked:rounded},activity:activity('A1')});
assert.doesNotMatch(document.getElementById('detailContent').textContent,/9,007,199,254,740,992 YNXT/);
assert.match(document.getElementById('detailContent').textContent,/unavailable/i);
api.renderAccounts({accounts:[{address:'alice',balance:rounded,balanceExact:'9007199254740993',staked:rounded,stakedExact:'9007199254740993'}]});
assert.match(document.getElementById('accountsBody').textContent,/9,007,199,254,740,993 YNXT/);
const invalidFailures=[];
for (const [name, next] of [
  ['missing rows',{...activity('ignored',''),transactions:null,fundsFlow:{inboundYnxt:100,outboundYnxt:0}}],
  ['cursor does not advance',{...activity('NEW','more'),fundsFlow:{inboundYnxt:100,outboundYnxt:0}}],
  ['empty rows with cursor',{...activity('ignored','other'),transactions:[],fundsFlow:{inboundYnxt:100,outboundYnxt:0}}],
  ['non-string cursor',{...activity('NEW',''),nextCursor:{bad:true},fundsFlow:{inboundYnxt:100,outboundYnxt:0}}],
]) {
  await open('alice',activity('A1'));
  const originalFlow=[...document.querySelectorAll('.flow-line strong')].map(el=>el.textContent);
  queue.push({path:/alice\/activity/,response:ok(next)});await click();
  try { const text=document.getElementById('detailContent').textContent;assert.doesNotMatch(text,/NEW/,name+' must not append data');assert.deepEqual([...document.querySelectorAll('.flow-line strong')].map(el=>el.textContent),originalFlow,name+' must preserve flow');assert.match(document.getElementById('toast').textContent,/start again/);assert.equal(document.querySelector('[data-activity-cursor]'),null); } catch(error) {invalidFailures.push(error);}
}
if(invalidFailures.length) throw new AggregateError(invalidFailures,'invalid activity pages');
await open('alice',activity('A1'));queue.push({path:/alice\/activity/,response:bad('unavailable')});await click();
assert.match(document.getElementById('detailContent').textContent,/A1/);assert.equal(document.querySelector('[data-activity-cursor]').disabled,false);
queue.push({path:/alice\/activity/,response:ok(activity('A2',''))});await click();assert.match(document.getElementById('detailContent').textContent,/A2/);
const duplicateFailures=[];
for (const [name, transactions] of [['cross-page',[{hash:'NEW',type:'transfer',amount:2},{hash:'A1',type:'transfer',amount:1}]], ['within-page',[{hash:'DUP',type:'transfer',amount:2},{hash:'DUP',type:'transfer',amount:2}]]]) {
  await open('alice',activity('A1'));
  const originalFlow=[...document.querySelectorAll('.flow-line strong')].map(el=>el.textContent);
  queue.push({path:/alice\/activity/,response:ok({...activity('ignored',''),transactions,fundsFlow:{inboundYnxt:100,outboundYnxt:0}})});
  await click();
  try {
    const text=document.getElementById('detailContent').textContent;
    assert.equal((text.match(/A1/g)||[]).length,1,name+' must not duplicate existing data');
    assert.doesNotMatch(text,/DUP|NEW/,name+' must not apply any ambiguous page rows');
    assert.deepEqual([...document.querySelectorAll('.flow-line strong')].map(el=>el.textContent),originalFlow,name+' must preserve original funds flow');
    assert.match(document.getElementById('toast').textContent,/start again/);
    assert.equal(document.querySelector('[data-activity-cursor]'),null);
  } catch(error) { duplicateFailures.push(error); }
}
if (duplicateFailures.length) throw new AggregateError(duplicateFailures,'ambiguous account pages');
await open('alice',activity('A1')); d=deferred();queue.push({path:/alice\/activity/,response:d.promise});pending=click();api.closeDrawer();d.resolve(ok(activity('A2','')));await pending;assert.equal(document.getElementById('detailBackdrop').getAttribute('aria-hidden'),'true','closed drawer must remain closed');
console.log('DOM user flows PASS');})().catch(e=>{console.error(e);process.exitCode=1});
