// UI protocol fixtures only: no kernel identity, Source admission, work execution,
// human consent, reward, public contribution or installed-client claim is made.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {environment,settle} from './test-support.mjs';
const resourceCaps={read:true,meter:true,stop:true,review:false,cancelReview:false,productionDispatch:false};
const flags={historical:true,authority:false,productionEnabled:false,rewards:'NOT_AUTHORIZED'};
const id='fixture.local-job:001';
const binding=(bytes='12')=>({bytes,sha3_512:'a'.repeat(128),sha512:'b'.repeat(128)});
const summary=(extra={})=>({id,kind:'public_block_histogram',state:'historical',class:'CONTROLLED_SANDBOX',inputBytes:'12',bytesRead:'12',wallMicros:'9007199254740993',receiptId:'sandbox:'+id,verifiedAt:'2026-11-02T01:02:03.123456789Z',createdAt:null,updatedAt:null,failureRecorded:false,failureCode:extra.failureRecorded===true?'UNKNOWN':null,...extra});
function detail(extra={}){const row=summary(extra),result={job:row.id,manifest:binding(),input:binding(),output:binding('1024')};return {...row,work:{job:row.id,kind:row.kind,issuer:'fixture-issuer',input:binding(),limits:{cpuMilli:'1',memoryBytes:'10000000',storageBytes:'0',egressBytes:'0',durationMillis:'5000'},expiresAt:'2026-11-02T01:00:00Z'},manifest:binding(),result,receipt:row.receiptId?{id:row.receiptId,job:row.id,class:row.class,result,verifiedBytes:'12',verifiedAt:row.verifiedAt}:null};}
const response=payload=>({version:'YNX-NETWORK-LOCAL-IPC/v1',id:'fixture',code:'OK',peer:{uid:501,nativeIPCVerified:true,browserIdentityVerified:false},result:{payload}});
const list=(entries=[],extra={})=>response({code:'OK',entries,...flags,capabilities:{...resourceCaps},...extra});
const get=(entry=detail(),extra={})=>response({code:'OK',entry,...flags,capabilities:{...resourceCaps},...extra});
function setup(handler=()=>undefined){const calls=[];const native={available:true,ready:false,request:async(operation,payload)=>{calls.push({operation,payload});const value=await handler(operation,payload);if(value!==undefined)return value;if(operation==='node_status')return response({code:'NOT_SUPPLIED',node:null,productionGrant:false,capabilities:{install:false,start:false,stop:false,restart:false,visibleConsent:false,read:true,logs:false}});if(operation==='resource_status')return response({code:'OK',productionEnabled:false,capabilities:{...resourceCaps},meter:{class:'CONTROLLED_SANDBOX',state:'disabled',activeWorkers:0,verifiedJobs:0,rewards:'NOT_AUTHORIZED'}});if(operation==='participation_list')return response({code:'NOT_SUPPLIED',entries:[],authority:false,walletApproval:false,capabilities:{prepare:false,read:false,review:false,cancel:false,reconcile:false,submit:false,revoke:false,list:false}});if(operation==='resource_list')return list([summary()]);if(operation==='resource_get')return get();throw Object.assign(Error(operation),{code:'FIXTURE_OPERATION_NOT_CONFIGURED',outcome:'NOT_SENT'});}};const env=environment({native});return {...env,calls,native,load:async()=>{await settle();native.ready=true;await env.window.NetworkOperations.refresh();await settle();}};}
async function read(s){await s.emit('resource-history-refresh','click');await settle();}
async function select(s,index=0){await s.node('resource-history-records').children[index].emit('click');await settle();}
const json=v=>JSON.parse(JSON.stringify(v));

test('resource history UI ordinary browser stays NATIVE_REQUIRED and history is not an execution capability',async()=>{
 const s=environment();await settle();assert.equal(s.node('resource-history-refresh').disabled,true);await s.emit('resource-history-refresh','click');assert.equal(s.node('native-resource-history-operation-code').textContent,'NATIVE_REQUIRED');assert.equal(s.node('resource-history-detail').hidden,true);assert.equal(s.node('native-resource-review').disabled,true);assert.equal(s.node('native-resource-stop').disabled,true);
});

test('readable resource history status keeps unavailability explicit and its exact code in folded diagnostics',async()=>{
 const s=setup(op=>op==='resource_list'?list([],{code:'NOT_SUPPLIED'}):undefined);await s.load();await read(s);
 assert.equal(s.node('resource-history-code').textContent,'当前接口未提供');assert.equal(s.node('native-resource-history-operation-code').textContent,'NOT_SUPPLIED');
 assert.equal(s.node('resource-history-original').textContent,'—');assert.equal(s.node('resource-history-detail').hidden,true);assert.equal(s.node('native-part-submit').disabled,true);
});

test('resource history UI reads original IDs and exact counters with null times and no effects',async()=>{
 const s=setup();await s.load();await read(s);assert.equal(s.node('resource-history-records').children.length,1);assert.match(s.node('resource-history-records').children[0].textContent,/fixture.local-job:001/);await select(s);
 assert.deepEqual(json(s.calls.find(c=>c.operation==='resource_get').payload),{id});assert.equal(s.node('resource-history-detail').hidden,false);assert.equal(s.node('resource-history-detail').open,true);assert.equal(s.node('resource-history-created').textContent,'—');assert.equal(s.node('resource-history-updated').textContent,'—');assert.equal(s.node('resource-history-wall').textContent,'9007199254740993');assert.match(s.node('resource-history-class').textContent,/受控隔离/);const original=JSON.parse(s.node('resource-history-original').textContent);assert.deepEqual({historical:original.historical,authority:original.authority,productionEnabled:original.productionEnabled,rewards:original.rewards},flags);assert.equal(original.receipt.id,'sandbox:'+id);assert.equal(s.calls.some(c=>!['node_status','resource_status','participation_list','resource_list','resource_get'].includes(c.operation)),false);
});
test('resource history rejects impossible dates instead of normalizing them into a different day',async()=>{
 for(const verifiedAt of ['2026-02-30T01:02:03Z','2025-02-29T01:02:03Z','2026-11-02T01:02:03+24:00']){
  const s=setup(op=>op==='resource_list'?list([summary({verifiedAt})]):undefined);await s.load();await read(s);
  assert.equal(s.node('resource-history-records').children.length,0);
  assert.equal(s.node('native-resource-history-operation-code').textContent,'NATIVE_RESPONSE_INVALID');
 }
 const valid=setup(op=>op==='resource_list'?list([summary({verifiedAt:'2024-02-29T01:02:03.123456789+08:00'})]):undefined);
 await valid.load();await read(valid);assert.equal(valid.node('resource-history-records').children.length,1);
 const invalidDetail=detail();invalidDetail.work.expiresAt='2026-02-30T01:00:00Z';
 const original=setup(op=>op==='resource_get'?get(invalidDetail):undefined);await original.load();await read(original);await select(original);
 assert.equal(original.node('resource-history-detail').hidden,true);
 assert.equal(original.node('native-resource-history-operation-code').textContent,'NATIVE_RESPONSE_INVALID');
});

test('resource history UI preserves UNKNOWN, stopped and interrupted without claiming public service',async()=>{
 const rows=[summary({state:'unknown',class:'ORIGINAL_SOURCE_LOCAL_RECHECK_NOT_SERVICE',failureRecorded:true}),summary({id:'fixture-stopped',state:'stopped',receiptId:null,verifiedAt:null}),summary({id:'fixture-interrupted',state:'interrupted',receiptId:null,verifiedAt:null})];
 const s=setup(op=>op==='resource_list'?list(rows):op==='resource_get'?get(detail({...rows[0]})):undefined);await s.load();await read(s);assert.match(s.node('resource-history-records').textContent,/结果未确定/);assert.match(s.node('resource-history-records').textContent,/已停止/);assert.match(s.node('resource-history-records').textContent,/已中断/);await select(s);assert.match(s.node('resource-history-state').textContent,/结果未确定/);assert.match(s.node('resource-history-class').textContent,/本地重检/);assert.match(s.node('resource-history-failure').textContent,/失败或中断/);assert.equal(JSON.parse(s.node('resource-history-original').textContent).productionEnabled,false);
});
test('resource history detects a changed original record and requires a fresh list',async()=>{
 let changed=false;
 const s=setup(op=>op==='resource_list'?list([summary(changed?{state:'unknown',failureRecorded:true}: {})]):op==='resource_get'?get(detail({state:'unknown',failureRecorded:true})):undefined);
 await s.load();await read(s);await select(s);
 assert.equal(s.node('resource-history-detail').hidden,true);
 assert.equal(s.node('native-resource-history-operation-code').textContent,'STALE');
 assert.match(s.node('resource-history-empty').textContent,/记录已变化/);
 assert.equal(s.node('resource-history-records').children.length,0);
 assert.equal(s.calls.filter(call=>call.operation==='resource_get').length,1);
 changed=true;await read(s);await select(s);
 assert.equal(s.node('resource-history-detail').hidden,false);
 assert.match(s.node('resource-history-state').textContent,/结果未确定/);
 assert.equal(s.calls.filter(call=>call.operation==='resource_get').length,2);
});
test('a replaced resource history row cannot read through the new snapshot',async()=>{
 const s=setup();await s.load();await read(s);const previous=s.node('resource-history-records').children[0];
 await read(s);const before=s.calls.filter(call=>call.operation==='resource_get').length;
 await previous.emit('click');assert.equal(s.calls.filter(call=>call.operation==='resource_get').length,before);
 await select(s);assert.equal(s.calls.filter(call=>call.operation==='resource_get').length,before+1);
 assert.equal(s.node('resource-history-detail').hidden,false);
});

test('resource history UI follows only the original cursor and clears STALE without automatic replay',async()=>{
 let n=0;const cursor='opaque.public.snapshot:one';const s=setup((op,p)=>op==='resource_list'?++n===1?list([summary()],{nextCursor:cursor}):n===2?list([summary({id:'fixture-second',receiptId:null,verifiedAt:null})]):list([],{code:'STALE'}):undefined);await s.load();await read(s);await s.emit('resource-history-next','click');await settle();assert.deepEqual(json(s.calls.filter(c=>c.operation==='resource_list')[1].payload),{cursor,limit:20});assert.equal(s.node('resource-history-records').children.length,2);assert.equal(s.node('resource-history-next').disabled,true);await read(s);assert.equal(s.node('resource-history-records').children.length,0);assert.equal(s.node('resource-history-detail').hidden,true);assert.match(s.node('resource-history-empty').textContent,/手动刷新/);assert.equal(n,3);
});

test('resource history UI missing, unavailable and NOT_FOUND are distinct from a successful empty journal',async()=>{
 for(const code of ['OK','NOT_SUPPLIED','UNAVAILABLE']){const s=setup(op=>op==='resource_list'?list([],{code}):undefined);await s.load();await read(s);assert.equal(s.node('native-resource-history-operation-code').textContent,code);assert.equal(s.node('resource-history-records').children.length,0);assert.match(s.node('resource-history-empty').textContent,code==='OK'?/尚无任务/:code==='NOT_SUPPLIED'?/未提供/:/不可用/);}
 const s=setup(op=>op==='resource_get'?get(null,{code:'NOT_FOUND'}):undefined);await s.load();await read(s);await select(s);assert.equal(s.node('resource-history-detail').hidden,true);assert.equal(s.node('resource-history-original').textContent,'—');assert.equal(s.node('native-resource-history-operation-code').textContent,'NOT_FOUND');
 assert.equal(s.node('resource-history-records').children.length,1);
 assert.equal(s.node('resource-history-refresh').disabled,false);
});

test('resource history UI owner unavailable clears the full snapshot until a successful explicit device read',async()=>{
 for(const lostOn of ['resource_get','resource_list']){
  const unavailableCaps={read:false,meter:false,stop:false,review:false,cancelReview:false,productionDispatch:false};
  const availableCaps={...resourceCaps,cancelReview:true};
  const meter={class:'CONTROLLED_SANDBOX',state:'disabled',activeWorkers:0,verifiedJobs:0,rewards:'NOT_AUTHORIZED'};
  let ownerLost=false,deviceReadable=true;
  const s=setup(op=>{
   if(op==='resource_status')return response(deviceReadable
    ?{code:'OK',productionEnabled:false,capabilities:availableCaps,meter}
    :{code:'UNAVAILABLE',productionEnabled:false,capabilities:{...availableCaps,read:false,meter:false},meter:null});
   if(op==='resource_list')return ownerLost&&lostOn===op
    ?list([],{code:'UNAVAILABLE',capabilities:unavailableCaps})
    :list([summary()],{nextCursor:'original.local-history-cursor'});
   if(op==='resource_get'&&ownerLost&&lostOn===op)return get(null,{code:'UNAVAILABLE',capabilities:unavailableCaps});
  });
  await s.load();await read(s);await select(s);
  const oldRow=s.node('resource-history-records').children[0];
  assert.equal(s.node('resource-history-detail').hidden,false);
  assert.equal(s.node('resource-history-next').disabled,false);

  ownerLost=true;
  if(lostOn==='resource_get')await select(s);
  else await s.emit('resource-history-next','click');
  assert.equal(s.node('resource-history-records').children.length,0,lostOn);
  assert.equal(s.node('resource-history-detail').hidden,true);
  assert.equal(s.node('resource-history-original').textContent,'—');
  assert.equal(s.node('resource-history-refresh').disabled,true);
  assert.equal(s.node('resource-history-next').disabled,true);
  assert.equal(s.node('native-resource-history-operation-code').textContent,'UNAVAILABLE');
  assert.match(s.node('resource-history-empty').textContent,/本机历史读取不可用/);
  assert.equal(s.node('native-resource-stop').disabled,false);
  assert.equal(s.node('native-resource-cancel').disabled,false);

  const calls=s.calls.length;
  await oldRow.emit('click');await read(s);await s.emit('resource-history-next','click');
  assert.equal(s.calls.length,calls);
  deviceReadable=false;await s.emit('native-resource-read','click');
  assert.equal(s.node('resource-history-refresh').disabled,true);
  assert.match(s.node('resource-history-empty').textContent,/本机历史读取不可用/);

  deviceReadable=true;ownerLost=false;await s.emit('native-resource-read','click');
  assert.equal(s.node('resource-history-refresh').disabled,false);
  assert.equal(s.node('resource-history-next').disabled,true);
  assert.equal(s.node('resource-history-records').children.length,0);
  await read(s);
  assert.equal(s.node('resource-history-records').children.length,1);
  assert.deepEqual(json(s.calls.filter(call=>call.operation==='resource_list').at(-1).payload),{limit:20});
  assert.equal(s.calls.some(call=>['resource_stop','resource_review_cancel'].includes(call.operation)),false);
 }
});

test('resource history UI rejects escalated authority, unsafe counters, duplicate IDs, unknown keys and private material',async()=>{
 const cases=[()=>list([summary()],{authority:true}),()=>list([summary()],{productionEnabled:true}),()=>list([summary()],{historical:false}),()=>list([summary()],{rewards:'EARNED'}),()=>list([summary({inputBytes:12})]),()=>list([summary({bytesRead:'18446744073709551616'})]),()=>list([summary({wallMicros:'01'})]),()=>list([summary(),summary()]),()=>list([summary({SourceKey:'must-not-render'})]),()=>list([summary()],{capabilities:{...resourceCaps,productionDispatch:true}}),()=>list([summary({createdAt:'2026-11-02T01:00:00Z'})])];
 for(const make of cases){const s=setup(op=>op==='resource_list'?make():undefined);await s.load();await read(s);assert.equal(s.node('native-resource-history-operation-code').textContent,'NATIVE_RESPONSE_INVALID');assert.equal(s.node('resource-history-records').children.length,0);assert.equal(s.node('resource-history-detail').hidden,true);assert.doesNotMatch(s.node('resource-history-original').textContent,/must-not-render/);}
 for(const changed of [d=>({...d,id:'wrong-job'}),d=>({...d,Original:{opaqueProof:'private'}}),d=>({...d,work:{...d.work,job:'other'}}),d=>({...d,receipt:{...d.receipt,job:'other'}}),d=>({...d,result:{...d.result,output:{...d.result.output,bytes:1024}}})]){const s=setup(op=>op==='resource_get'?get(changed(detail())):undefined);await s.load();await read(s);await select(s);assert.equal(s.node('resource-history-detail').hidden,true);assert.equal(s.node('resource-history-original').textContent,'—');assert.equal(s.node('native-resource-history-operation-code').textContent,'NATIVE_RESPONSE_INVALID');}
});

test('resource history UI clears selected detail on refresh, transport failure and a different selection',async()=>{
 let fail=false;const s=setup(op=>op==='resource_get'&&fail?Promise.reject(Object.assign(Error('closed'),{code:'NATIVE_UNAVAILABLE',outcome:'NOT_SENT'})):undefined);await s.load();await read(s);await select(s);assert.equal(s.node('resource-history-detail').hidden,false);await read(s);assert.equal(s.node('resource-history-detail').hidden,true);assert.equal(s.node('resource-history-original').textContent,'—');fail=true;await select(s);assert.equal(s.node('resource-history-detail').hidden,true);assert.equal(s.node('native-resource-history-operation-code').textContent,'NATIVE_UNAVAILABLE');assert.equal(s.calls.filter(c=>c.operation==='resource_get').length,2);
});

test('resource history UI discards late detail after navigation, revoke or native generation reset',async()=>{
 for(const action of ['navigation','reset','revoke']){let resolve;const s=setup(op=>op==='resource_get'?new Promise(r=>resolve=r):undefined);await s.load();await read(s);const pending=select(s);await settle();assert.equal(typeof resolve,'function');if(action==='navigation')s.window.NetworkOperations.clearResourceHistory(false);else if(action==='reset')s.window.NetworkOperations.reset();else{s.emit('revoke','click');await settle();s.take('/api/revoke').resolve({revoked:true});await settle();}assert.equal(s.node('resource-history-detail').hidden,true);resolve(get());await pending;await settle();assert.equal(s.node('resource-history-detail').hidden,true);assert.equal(s.node('resource-history-original').textContent,'—');assert.equal(s.calls.filter(c=>c.operation==='resource_get').length,1);}
});

test('resource history UI all twelve locales translate the new messages while original IDs and hashes stay unchanged',async()=>{
 const source=readFileSync(new URL('./i18n.js',import.meta.url),'utf8');const window={document:{documentElement:{},querySelectorAll:()=>[]}};runInNewContext(source,{window});const I=window.NetworkI18n;const keys=['本机任务历史','读取任务历史','仅显示本机原任务记录；不恢复授权，不计为公网贡献或奖励。','记录已变化，请手动刷新列表。','原任务与本地回执','原来源本地重检','受控隔离测试','上次运行已中断'];for(const locale of I.locales){I.setLocale(locale);for(const key of keys){const result=I.t(key);assert.ok(result.length>0);if(!['zh-Hans','zh-Hant','ja'].includes(locale))assert.doesNotMatch(result,/[\u3400-\u9fff]/u,locale+': '+key);}assert.equal(I.t(id),id);assert.equal(I.t('a'.repeat(128)),'a'.repeat(128));assert.equal(window.document.documentElement.dir,locale==='ar'?'rtl':'ltr');}
});

test('resource history UI preserves an original RFC3339 offset instead of rejecting a valid historical Work',async()=>{
 const d=detail();d.work.expiresAt='2026-11-02T01:00:00.123456789+08:00';const s=setup(op=>op==='resource_get'?get(d):undefined);await s.load();await read(s);await select(s);assert.equal(s.node('resource-history-detail').hidden,false);assert.equal(JSON.parse(s.node('resource-history-original').textContent).work.expiresAt,d.work.expiresAt);assert.equal(s.calls.filter(c=>c.operation==='resource_get').length,1);
});

test('resource history UI reads only the closed bounded_compute kind with localized task names and no effects',async()=>{
 const row=summary({kind:'bounded_compute'}),d=detail({kind:'bounded_compute'});const s=setup(op=>op==='resource_list'?list([row]):op==='resource_get'?get(d):undefined);await s.load();await read(s);assert.match(s.node('resource-history-records').textContent,/受限公开计算/);await select(s);assert.equal(s.node('resource-history-detail').hidden,false);assert.equal(s.node('resource-history-kind').textContent,'受限公开计算');const publicRecord=JSON.parse(s.node('resource-history-original').textContent);assert.equal(publicRecord.kind,'bounded_compute');assert.equal(publicRecord.work.kind,'bounded_compute');assert.equal(publicRecord.authority,false);assert.equal(publicRecord.productionEnabled,false);assert.equal(publicRecord.rewards,'NOT_AUTHORIZED');assert.equal(s.calls.some(c=>!['node_status','resource_status','participation_list','resource_list','resource_get'].includes(c.operation)),false);
 for(const kind of ['store','serve','bounded_compute_v2','__proto__']){const bad=setup(op=>op==='resource_list'?list([summary({kind})]):undefined);await bad.load();await read(bad);assert.equal(bad.node('native-resource-history-operation-code').textContent,'NATIVE_RESPONSE_INVALID');assert.equal(bad.node('resource-history-records').children.length,0);}
 const source=readFileSync(new URL('./i18n.js',import.meta.url),'utf8'),window={document:{documentElement:{},querySelectorAll:()=>[]}};runInNewContext(source,{window});const I=window.NetworkI18n;for(const locale of I.locales){I.setLocale(locale);for(const key of ['任务类型','公开字节校验','公开区块字节直方图','受限公开计算']){assert.ok(I.t(key));if(!['zh-Hans','zh-Hant','ja'].includes(locale))assert.doesNotMatch(I.t(key),/[\u3400-\u9fff]/u,locale+key);}assert.equal(I.t('bounded_compute'),'bounded_compute');}
});


test('resource history firstcause UI shows closed reasons while UNKNOWN and read-only authority stay unchanged',async()=>{
 const reasons={LIMIT:'任务已达到资源限制。',CANCELLED:'本机操作已取消。',DEADLINE:'任务超过允许执行时间。',STOPPED:'已停止',DENIED:'本次操作未获批准。',INVALID_REPORT:'本地结果未通过核对。',OS_LIMITS_UNAVAILABLE:'操作系统资源限制不可用。',PROCESS_INTERRUPTED:'上次运行已中断',UNKNOWN:'原记录包含失败或中断信息。'};
 for(const [failureCode,label] of Object.entries(reasons)){
  const row=summary({state:'unknown',class:'ORIGINAL_SOURCE_LOCAL_RECHECK_NOT_SERVICE',failureRecorded:true,failureCode,receiptId:null,verifiedAt:null});
  const s=setup(op=>op==='resource_list'?list([row]):op==='resource_get'?get(detail({...row})):undefined);await s.load();await read(s);await select(s);
  assert.equal(s.node('resource-history-detail').hidden,false,failureCode);assert.equal(s.node('resource-history-failure').textContent,label,failureCode);assert.match(s.node('resource-history-state').textContent,/结果未确定/);
  const original=JSON.parse(s.node('resource-history-original').textContent);assert.equal(original.failureCode,failureCode);assert.equal(original.state,'unknown');assert.equal(original.receipt,null);assert.equal(original.authority,false);assert.equal(original.productionEnabled,false);assert.equal(original.rewards,'NOT_AUTHORIZED');
  assert.equal(s.calls.some(c=>!['node_status','resource_status','participation_list','resource_list','resource_get'].includes(c.operation)),false);assert.equal(s.calls.filter(c=>c.operation==='resource_get').length,1);
 }
});

test('resource history firstcause UI rejects unknown raw reasons and inconsistent or absent failure metadata',async()=>{
 for(const patch of [{failureRecorded:false,failureCode:'LIMIT'},{failureRecorded:true,failureCode:null},{failureRecorded:true,failureCode:'LIMIT: /private/path secret'},{failureRecorded:true,failureCode:'__proto__'},{failureRecorded:true,failureCode:'constructor'},{failureRecorded:true,failureCode:3},{failureCode:undefined}]){
  const row=summary(patch),s=setup(op=>op==='resource_list'?list([row]):undefined);await s.load();await read(s);assert.equal(s.node('native-resource-history-operation-code').textContent,'NATIVE_RESPONSE_INVALID');assert.equal(s.node('resource-history-records').children.length,0);assert.equal(s.node('resource-history-original').textContent,'—');assert.equal(s.calls.some(c=>c.operation==='resource_get'),false);
 }
 const s=setup(op=>op==='resource_list'?list([summary({failureRecorded:true,failureCode:'LIMIT'})]):op==='resource_get'?get(detail({failureRecorded:true,failureCode:'INVALID_REPORT: /private/proof'})):undefined);await s.load();await read(s);await select(s);assert.equal(s.node('native-resource-history-operation-code').textContent,'NATIVE_RESPONSE_INVALID');assert.equal(s.node('resource-history-original').textContent,'—');
});
