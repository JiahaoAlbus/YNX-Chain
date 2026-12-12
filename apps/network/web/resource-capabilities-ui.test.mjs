// Resource capability controller fixtures, not kernel identity or task execution.
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {runInNewContext} from 'node:vm';import {environment,settle} from './test-support.mjs';
const caps={read:true,meter:true,stop:false,review:false,cancelReview:false,productionDispatch:false};
const response=payload=>({version:'YNX-NETWORK-LOCAL-IPC/v1',id:'resource-read-fixture',code:'OK',peer:{uid:501,nativeIPCVerified:true,browserIdentityVerified:false},result:{payload}});
const status=(extra={})=>({code:'OK',productionEnabled:false,capabilities:{...caps},meter:{class:'CONTROLLED_SANDBOX',state:'disabled',activeWorkers:0,verifiedJobs:0,verifiedBytes:0,rewards:'NOT_AUTHORIZED'},...extra});
function setup(handler=()=>status()){const calls=[],native={available:true,ready:false,request:async(operation,payload)=>{calls.push({operation,payload});return response(await handler(operation,payload));}},env=environment({native});return {...env,calls,native,connect:async()=>{await settle();native.ready=true;}};}
async function refresh(s){await s.emit('resource-capabilities-refresh','click');await settle();}
function closed(s){for(const id of ['native-node-install','native-node-start','native-part-prepare','native-part-submit','native-resource-review','native-resource-stop'])assert.equal(s.node(id).disabled,true,id);}

test('resource capabilities UI distinguishes ordinary browser from an unready native connection',async()=>{
 const plain=environment();await settle();assert.equal(plain.node('resource-capabilities-code').textContent,'NATIVE_REQUIRED');assert.match(plain.node('resource-capabilities-local').textContent,/原生 App/);assert.equal(plain.node('resource-capabilities-refresh').disabled,true);closed(plain);
 const s=setup();await settle();s.window.NetworkOperations.rerenderLocale();assert.equal(s.node('resource-capabilities-code').textContent,'NATIVE_NOT_READY');assert.match(s.node('resource-capabilities-local').textContent,/尚未就绪/);await refresh(s);assert.equal(s.calls.length,0);closed(s);
});

test('resource capabilities UI reads only resource_status and keeps computation, public service and rewards closed',async()=>{
 const s=setup();await s.connect();await refresh(s);assert.deepEqual(s.calls.map(v=>v.operation),['resource_status']);assert.deepEqual(JSON.parse(JSON.stringify(s.calls[0].payload)),{});assert.match(s.node('resource-capabilities-local').textContent,/可查看设备状态与记录/);assert.match(s.node('resource-capabilities-compute').textContent,/暂未开放计算任务/);assert.match(s.node('resource-capabilities-public').textContent,/暂未开放.*设备授权/);assert.match(s.node('resource-capabilities-rewards').textContent,/尚未授权.*不产生收益/);assert.equal(s.node('resource-capabilities-code').textContent,'OK');assert.equal(s.node('resource-capabilities-material').disabled,false);closed(s);
});

test('resource capabilities describe only the observed containment mode and never enable production',async()=>{
 for(const [containment,want] of [
  [{platform:'darwin',mode:'PARTIAL_FIXED_WORKER_SAMPLED_CPU',productionReady:false},'此设备的系统级资源隔离尚未就绪，计算任务未开放。'],
  [{platform:'linux',mode:'LINUX_CGROUP_V2_REQUIRES_VERIFIED_DELEGATE_AND_BWRAP',productionReady:false},'需要核验资源隔离和任务授权，计算任务未开放。'],
  [{platform:'darwin',mode:'PARTIAL_FIXED_WORKER_SAMPLED_CPU',productionReady:true},'此设备暂未开放计算任务。'],
  [{platform:'linux',mode:'PARTIAL_FIXED_WORKER_SAMPLED_CPU',productionReady:false},'此设备暂未开放计算任务。'],
  [null,'此设备暂未开放计算任务。']
 ]){
  const s=setup(()=>status({containment}));await s.connect();await refresh(s);
  assert.equal(s.node('resource-capabilities-compute').textContent,want);closed(s);
  assert.deepEqual(s.calls.map(c=>c.operation),['resource_status']);
 }
 const unavailable=setup(()=>status({code:'UNAVAILABLE',containment:{platform:'darwin',mode:'PARTIAL_FIXED_WORKER_SAMPLED_CPU',productionReady:false},capabilities:{...caps,read:false,meter:false}}));
 await unavailable.connect();await refresh(unavailable);assert.equal(unavailable.node('resource-capabilities-compute').textContent,'此设备暂未开放计算任务。');closed(unavailable);
});

test('resource stop readback requires the retained same-session original result',async()=>{
 let next=status({code:'UNKNOWN',stopOperation:'PENDING',stopRecord:'PENDING',stopRequestId:'original_stop',capabilities:{read:false,meter:false,stop:false,review:false,cancelReview:false,productionDispatch:false},meter:null});
 const s=setup(()=>next);s.storage.set('ynxNetworkResourceStopOriginal','original_stop');await s.connect();await refresh(s);
 assert.doesNotMatch(s.node('resource-state').textContent,/已停止/);
 assert.match(s.node('resource-source-state').textContent,/结果未确定/);
 next=status({stopOperation:'OK',stopRecord:'OK',stopRequestId:'original_stop',meter:{class:'CONTROLLED_SANDBOX',state:'stopped',activeWorkers:0,verifiedJobs:0,verifiedBytes:0,rewards:'NOT_AUTHORIZED'}});
 await refresh(s);assert.equal(s.node('resource-state').textContent,'已停止');assert.equal(s.node('resource-source-state').textContent,'已停止');
 next=status({stopOperation:'OK',stopRecord:'OK',stopRequestId:'different_stop',meter:{class:'CONTROLLED_SANDBOX',state:'stopped',activeWorkers:0,verifiedJobs:0,verifiedBytes:0,rewards:'NOT_AUTHORIZED'}});
 await refresh(s);assert.notEqual(s.node('resource-state').textContent,'已停止');assert.match(s.node('resource-source-state').textContent,/结果未确定/);
 s.storage.delete('ynxNetworkResourceStopOriginal');next=status({stopOperation:'OK',stopRecord:'OK',stopRequestId:'original_stop',meter:{class:'CONTROLLED_SANDBOX',state:'stopped',activeWorkers:0,verifiedJobs:0,verifiedBytes:0,rewards:'NOT_AUTHORIZED'}});
 await refresh(s);assert.notEqual(s.node('resource-state').textContent,'已停止');assert.match(s.node('resource-source-state').textContent,/结果未确定/);
 next=status({stopOperation:'UNKNOWN',stopRecord:'NO_SESSION_RECORD',stopRequestId:'',meter:{class:'CONTROLLED_SANDBOX',state:'stopped',activeWorkers:0,verifiedJobs:0,verifiedBytes:0,rewards:'NOT_AUTHORIZED'}});
 await refresh(s);assert.notEqual(s.node('resource-state').textContent,'已停止');assert.match(s.node('resource-source-state').textContent,/结果未确定/);
 assert.deepEqual(s.calls.map(c=>c.operation),['resource_status','resource_status','resource_status','resource_status','resource_status']);
});

test('resource capabilities UI clears prior read capability and raw material while the next read is pending',async()=>{
 let resolve,n=0;const s=setup(()=>++n===1?status():new Promise(r=>resolve=r));await s.connect();await refresh(s);const pending=refresh(s);await settle();assert.match(s.node('resource-capabilities-local').textContent,/正在读取/);assert.equal(s.node('resource-capabilities-material').disabled,true);assert.equal(s.node('native-resource-original').textContent,'—');assert.equal(s.node('resource-capabilities-refresh').disabled,true);for(const id of ['resource-verified-jobs','resource-verified-bytes','resource-active-workers'])assert.equal(s.node(id).textContent,'—');resolve(status({code:'UNAVAILABLE',capabilities:{...caps,read:false,meter:false}}));await pending;assert.match(s.node('resource-capabilities-local').textContent,/暂时无法查看/);assert.equal(s.node('resource-capabilities-code').textContent,'UNAVAILABLE');assert.equal(s.node('resource-state').textContent,'不可用');for(const id of ['resource-verified-jobs','resource-verified-bytes','resource-active-workers'])assert.equal(s.node(id).textContent,'—');closed(s);
});

test('resource capabilities UI rejects execution escalation and never treats absent caps or failed transport as readable',async()=>{
 for(const value of [status({productionEnabled:true}),status({capabilities:{...caps,productionDispatch:true}}),status({capabilities:{read:true}}),status({code:'NOT_SUPPLIED'})]){const s=setup(()=>value);await s.connect();await refresh(s);assert.doesNotMatch(s.node('resource-capabilities-local').textContent,/可查看设备状态与记录/);closed(s);}
 const s=setup(()=>Promise.reject(Object.assign(Error('unavailable'),{code:'NATIVE_UNAVAILABLE',outcome:'NOT_SENT'})));await s.connect();await refresh(s);assert.equal(s.node('resource-capabilities-code').textContent,'NATIVE_UNAVAILABLE');assert.match(s.node('resource-capabilities-local').textContent,/暂时无法查看/);assert.equal(s.node('resource-capabilities-material').disabled,true);closed(s);
});

test('resource capabilities UI opens and focuses folded original data without an IPC effect',async()=>{
 const s=setup();await s.connect();await refresh(s);const raw=s.node('native-resource-original').textContent;let focused=0,scrolled=0;s.node('native-resource-original').focus=()=>focused++;s.node('native-resource-original').scrollIntoView=()=>scrolled++;await s.emit('resource-capabilities-material','click');assert.equal(s.node('native-resource-material').open,true);assert.equal(focused,1);assert.equal(scrolled,1);assert.equal(s.calls.length,1);assert.equal(s.node('native-resource-original').textContent,raw);s.window.NetworkOperations.reset();assert.equal(s.node('native-resource-material').open,false);assert.equal(s.node('native-resource-original').textContent,'—');assert.equal(s.node('resource-capabilities-material').disabled,true);
});

test('resource capabilities UI drops a late read after reset and translates all new availability messages in twelve locales',async()=>{
 let resolve;const s=setup(()=>new Promise(r=>resolve=r));await s.connect();const pending=refresh(s);await settle();s.window.NetworkOperations.reset();resolve(status());await pending;assert.doesNotMatch(s.node('resource-capabilities-local').textContent,/可查看设备状态与记录/);assert.equal(s.node('native-resource-original').textContent,'—');closed(s);
 const src=readFileSync(new URL('./i18n.js',import.meta.url),'utf8'),window={document:{documentElement:{},querySelectorAll:()=>[]}};runInNewContext(src,{window});const keys=['查看设备状态与任务记录。','设备功能','刷新设备状态','状态与记录仅供查看，不启动任务。','设备状态与记录','需要 Network 原生 App','原生连接尚未就绪','可查看设备状态与记录','暂时无法查看设备状态。','计算任务','此设备暂未开放计算任务。','此设备的系统级资源隔离尚未就绪，计算任务未开放。','需要核验资源隔离和任务授权，计算任务未开放。','公网存储与分发','暂未开放；需要设备授权与服务接入。','尚未授权，当前不产生收益。','查看详细报告'];for(const locale of window.NetworkI18n.locales){window.NetworkI18n.setLocale(locale);for(const key of keys){const text=window.NetworkI18n.t(key);assert.ok(text);if(!['zh-Hans','zh-Hant','ja'].includes(locale))assert.doesNotMatch(text,/[\u3400-\u9fff]/u,locale+key);}assert.equal(window.document.documentElement.dir,locale==='ar'?'rtl':'ltr');assert.equal(window.NetworkI18n.t('NOT_AUTHORIZED'),'NOT_AUTHORIZED');}
});
