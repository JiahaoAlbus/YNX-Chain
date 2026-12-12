// PUBLIC TEST protocol inputs through the original controller, projector and
// shell. No live RPC, Native peer, approval, node effect or installed App claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=name=>readFileSync(new URL('./'+name,import.meta.url),'utf8');
const html=source('index.html');
const H=n=>n.toString(16).padStart(64,'0');
const sourceURL='https://public-test.invalid';
const startTime=Date.parse('2026-11-08T01:00:00Z');
function report(height=12,at=startTime,{partial=false}={}){
 const observedAt=new Date(at).toISOString(),rows=[0,1,2,3].map(i=>({status:'reported',source:sourceURL+'/blocks/'+(height-i),observedAt,data:{height:height-i,hash:H(height-i),parentHash:H(height-i-1),time:new Date(at-i*3000).toISOString(),validator:'PUBLIC_TEST_VALIDATOR',transactions:i===0?[{hash:H(1000+height)}]:[]}}));
 return {classification:'RPC_ONLY',source:sourceURL,receivedAt:observedAt,expiresAt:new Date(at+120000).toISOString(),reports:{status:{status:'reported',source:sourceURL+'/status',observedAt,data:{height,latestBlockHash:H(height),...(partial?{}:{validatorCount:4,readyValidatorCount:4})}},latestBlock:partial?{status:'unavailable',source:sourceURL+'/blocks/'+height,observedAt,code:'RPC_HTTP_ERROR'}:rows[0],recentBlocks:partial?{status:'unavailable',source:sourceURL,observedAt,code:'RPC_HTTP_ERROR'}:{status:'reported',source:sourceURL,observedAt,data:{version:'YNX-NETWORK-RPC-BLOCK-WINDOW/v1',headHeight:String(height),blocks:rows}},validators:partial?{status:'unavailable',source:sourceURL+'/validators',observedAt,code:'RPC_HTTP_ERROR'}:{status:'reported',source:sourceURL+'/validators',observedAt,data:{validators:[0,1,2,3].map(i=>({address:'PUBLIC_TEST_VALIDATOR_'+i,votingPower:'1'}))}}}};
}
function client(options={}){
 let now=startTime,nextTimer=0;const elements=new Map(),events=[],requests=[],windowHandlers=new Map(),documentHandlers=new Map(),intervals=[],timers=new Map(),storage=new Map([['ynxNetworkTicket','PUBLIC_TEST_TICKET']]);
 class Element{
  constructor(id=''){this.id=id;this.dataset={};this.style={};this.value='';this.hidden=false;this.disabled=false;this.open=false;this.content='';this.children=[];this.listeners=new Map();this.attrs=new Map();const classes=new Set();this.classList={toggle:(k,on)=>{if(on)classes.add(k);else classes.delete(k)},add:k=>classes.add(k),remove:(...keys)=>keys.forEach(k=>classes.delete(k)),contains:k=>classes.has(k)};this.parentElement={classList:this.classList};}
  get textContent(){return this.content+this.children.map(c=>c.textContent).join('')}
  set textContent(v){this.content=String(v);this.children=[]}
  replaceChildren(...children){this.content='';this.children=[...children]}
  append(...children){this.children.push(...children)}
  appendChild(child){this.append(child);return child}
  setAttribute(k,v){this.attrs.set(k,String(v))}
  getAttribute(k){return this.attrs.get(k)??null}
  removeAttribute(k){this.attrs.delete(k)}
  addEventListener(k,fn){const callbacks=this.listeners.get(k)||[];callbacks.push(fn);this.listeners.set(k,callbacks)}
  dispatchEvent(event){let result;for(const fn of this.listeners.get(event.type)||[])result=fn({...event,target:this,preventDefault(){}});return result}
  emit(type){return this.dispatchEvent({type})}
  click(){if(!this.disabled)return this.emit('click')}
  querySelector(){return new Element()}
  closest(){return null}
  focus(){document.activeElement=this}
  contains(child){return this===child||this.children.some(item=>item.contains?.(child))}
  scrollIntoView(){}
 }
 for(const [,id]of html.matchAll(/\bid="([^"]+)"/g))elements.set(id,new Element(id));
 const $=id=>elements.get(id),levels=Array.from({length:4},()=>new Element()),topbar=new Element(),meta=new Element();
 const document={readyState:'complete',visibilityState:'visible',documentElement:{dataset:{}},getElementById:$,createElement:()=>new Element(),querySelector:s=>s==='.topbar'?topbar:s.startsWith('meta')?meta:new Element(),querySelectorAll:s=>s==='.levels li'?levels:[],addEventListener:(k,fn)=>documentHandlers.set(k,fn)};
 class Clock extends Date{constructor(...args){super(...(args.length?args:[now]))}static now(){return now}}
 const window={document,localStorage:{getItem(){},setItem(){}},matchMedia:()=>({matches:false,addEventListener(){}}),addEventListener:(k,fn)=>windowHandlers.set(k,fn),scrollTo(){},setInterval:(fn,ms)=>{intervals.push({fn,ms});return intervals.length}};
 const response=(body,status=200)=>({ok:status>=200&&status<300,status,json:async()=>body});
 const fetch=(path,options)=>new Promise(resolve=>requests.push({path,options,resolve:(body,status=200)=>resolve(response(body,status)),raw:resolve}));
 const context={window,document,fetch,navigator:options.navigator||{},location:{hash:'#overview',origin:'http://127.0.0.1:1234'},history:{replaceState(){}},localStorage:window.localStorage,sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)},Date:Clock,Intl,BigInt:Object.hasOwn(options,'bigInt')?options.bigInt:BigInt,URL,Blob,Event,AbortController,TextEncoder,structuredClone,console,setTimeout:(fn,ms)=>{const id=++nextTimer;timers.set(id,{fn,ms});return id},clearTimeout:id=>timers.delete(id)};
 runInNewContext(source('i18n.js')+'\n'+source('overview.js')+'\n'+source('shell.js')+'\n'+source('app.js'),context,{filename:'actual-homepage-scripts.js'});
 const actual=window.NetworkUI.receive;window.NetworkUI=Object.freeze({...window.NetworkUI,receive(channel,value){events.push({channel,value});return actual(channel,value)}});
 const take=path=>{const i=requests.findIndex(r=>r.path===path);assert.notEqual(i,-1,'pending '+path);return requests.splice(i,1)[0]};
 return {$,window,events,requests,timers,intervals,take,storage,advance:ms=>{now+=ms},tick:()=>intervals.forEach(t=>t.fn()),pageshow:()=>windowHandlers.get('pageshow')?.({persisted:true}),latestReport:()=>{const event=events.filter(e=>['node','reset'].includes(e.channel)).at(-1);return event?.channel==='node'?event.value:undefined},phase:()=>events.filter(e=>e.channel==='networkState').at(-1)?.value,async connect(){take('/api/status').resolve({paired:true,callerOsIdentityVerified:false,rpc:sourceURL});await settle();take('/api/native-status').resolve({native:null,browserIdentityVerified:false});take('/api/receipts').resolve({classification:'historical-local-projection',authority:false,receipts:[]});return take('/api/node-report')}};
}
async function settle(){for(let i=0;i<24;i++)await Promise.resolve()}
async function connected(){const c=client(),first=await c.connect(),value=report();first.resolve(value);await settle();return {c,value}}
test('mobile network status reflects refresh failure, expiry and recovery without claiming a fresh source',async()=>{
 const {c,value}=await connected(),mobile=c.$('mobile-source-state');
 assert.equal(mobile.textContent,'固定 RPC 来源 · 尚非独立验证');assert.equal(mobile.classList.contains('has-report'),true);
 c.advance(15000);c.tick();assert.match(mobile.textContent,/正在刷新/);assert.equal(mobile.classList.contains('has-report'),false);
 c.take('/api/node-report').resolve({error:'RPC_UNAVAILABLE'},502);await settle();assert.match(mobile.textContent,/刷新未完成/);assert.equal(mobile.classList.contains('has-report'),false);assert.strictEqual(c.latestReport(),value);
 c.advance(31000);c.tick();assert.match(mobile.textContent,/过期/);assert.equal(mobile.classList.contains('has-report'),false);
 c.take('/api/node-report').resolve(report(13,startTime+46000));await settle();assert.equal(mobile.textContent,'固定 RPC 来源 · 尚非独立验证');assert.equal(mobile.classList.contains('has-report'),true);
 for(const locale of c.window.NetworkI18n.locales){c.window.NetworkI18n.setLocale(locale);assert.equal(mobile.textContent,c.window.NetworkI18n.t('固定 RPC 来源 · 尚非独立验证'),locale);}
});
test('clipboard completion respects newer transaction edits with the actual shell and client handlers',async()=>{
 let resolve;const c=client({navigator:{clipboard:{readText:()=>new Promise(done=>{resolve=done;})}}}),first=await c.connect();first.resolve(report());await settle();
 c.window.NetworkUI.navigate('verify');const pending=c.$('paste-tx').emit('click');c.$('tx-id').value='0x'+H(12);c.$('tx-id').dispatchEvent(new Event('input'));
 resolve('0x'+H(13));await pending;assert.equal(c.$('tx-id').value,'0x'+H(12));assert.equal(c.$('evidence-meta').hidden,true);assert.equal(c.requests.some(request=>request.path==='/api/client-receipt'),false);
});

test('homepage refresh preserves keyboard focus only for the same visible block or transaction',async()=>{
 const {c}=await connected(),document=c.window.document;
 let block=c.$('latest-block-rows').children[0].children[5].children[0];block.focus();
 c.window.NetworkUI.receive('networkClock',null);let replacedBlock=c.$('latest-block-rows').children[0].children[5].children[0];
 assert.notEqual(block,replacedBlock);assert.equal(document.activeElement,replacedBlock);
 let tx=c.$('recent-transactions').children[0];tx.focus();c.window.NetworkUI.receive('networkClock',null);
 let replacedTx=c.$('recent-transactions').children[0];assert.notEqual(tx,replacedTx);assert.equal(document.activeElement,replacedTx);
 replacedBlock=c.$('latest-block-rows').children[0].children[5].children[0];replacedBlock.click();
 const detail=c.$('block-detail-tx-list').children[0];assert.ok(detail);detail.focus();c.window.NetworkUI.receive('networkClock',null);
 assert.notEqual(c.$('block-detail-tx-list').children[0],detail);assert.equal(document.activeElement,c.$('block-detail-tx-list').children[0]);
 tx=c.$('recent-transactions').children[0];tx.focus();c.tick();c.take('/api/node-report').resolve(report(13,startTime+15000));await settle();
 assert.notEqual(document.activeElement,c.$('recent-transactions').children[0]);
});
test('block details and return navigation survive an equivalent hash prefix change',async()=>{
 const {c}=await connected();c.$('latest-block-rows').children[0].children[5].children[0].click();
 assert.equal(c.$('block-detail-panel').open,true);assert.equal(c.$('block-detail-hash').textContent,H(12));
 const prefixed=report();prefixed.reports.latestBlock.data.hash='0x'+H(12);c.window.NetworkUI.receive('node',prefixed);
 assert.equal(c.$('block-detail-panel').open,true);assert.equal(c.$('block-detail-hash').textContent,'0x'+H(12));
 c.$('lookup-button').click=()=>{};c.$('block-detail-tx-list').children[0].click();assert.equal(c.$('return-to-block').hidden,false);
 c.window.NetworkUI.receive('node',report());assert.equal(c.$('return-to-block').hidden,false);
 c.$('return-to-block').click();assert.equal(c.$('block-detail-panel').open,true);assert.equal(c.$('block-detail-hash').textContent,H(12));
 c.window.NetworkUI.receive('node',report(20));assert.equal(c.$('block-detail-panel').open,false);assert.equal(c.$('return-to-block').hidden,true);
});
test('homepage explains incomplete and inconsistent returned block windows',async()=>{
 const {c}=await connected(),I=c.window.NetworkI18n;assert.equal(c.$('block-window-warning').hidden,true);
 const partial=report();partial.reports.recentBlocks.data.blocks[3]={status:'unavailable',code:'RPC_UNAVAILABLE'};c.window.NetworkUI.receive('node',partial);
 assert.equal(c.$('block-window-warning').hidden,false);assert.equal(c.$('dash-interval').textContent,'—');assert.equal(c.$('dash-tps').textContent,'—');
 for(const locale of I.locales){I.setLocale(locale);assert.equal(c.$('block-window-warning').textContent,I.t('部分区块未取回，样本可能不连续。'));}
 const inconsistent=report();inconsistent.reports.recentBlocks.data.blocks[0].data.parentHash=H(1);c.window.NetworkUI.receive('node',inconsistent);
 assert.equal(c.$('dash-interval').textContent,'—');assert.equal(c.$('dash-tps').textContent,'—');
 for(const locale of I.locales){I.setLocale(locale);assert.equal(c.$('block-window-warning').textContent,I.t('区块父哈希或时间不连续，样本无法组成连续链。'));}
 c.window.NetworkUI.receive('reset');assert.equal(c.$('block-window-warning').hidden,true);
});

test('retrieved validators remain accessible beyond the overview on desktop and mobile',async()=>{
 const c=client(),first=await c.connect(),value=report();
 value.reports.validators.data.validators=Array.from({length:45},(_,i)=>({address:'VALIDATOR_'+i,moniker:'node-'+i,votingPower:String(i+1)}));
 first.resolve(value);await settle();
 assert.equal(c.$('validator-detail').hidden,false);assert.equal(c.$('validator-detail-rows').children.length,20);
 assert.match(c.$('validator-detail-scope').textContent,/45 \/ 45/);assert.equal(c.$('validator-prev').disabled,true);assert.equal(c.$('validator-next').disabled,false);
 c.$('validator-next').click();assert.match(c.$('validator-detail-rows').textContent,/VALIDATOR_20/);assert.match(c.$('validator-page').textContent,/2\/3/);
 c.$('validator-next').click();assert.equal(c.$('validator-detail-rows').children.length,5);assert.match(c.$('validator-detail-rows').textContent,/VALIDATOR_44/);assert.equal(c.$('validator-next').disabled,true);
 c.tick();const fresh=c.take('/api/node-report'),short=report();fresh.resolve(short);await settle();assert.equal(c.$('validator-next').disabled,true);assert.equal(c.$('validator-detail-rows').children.length,4);assert.match(c.$('validator-page').textContent,/1\/1/);
 c.pageshow();assert.equal(c.$('validator-detail').hidden,true);assert.equal(c.$('validator-detail-rows').children.length,0);
});
test('validator detail reports the bound when a source returns more than the display limit',async()=>{
 const c=client(),first=await c.connect(),value=report();
 value.reports.validators.data.validators=Array.from({length:4097},(_,i)=>({address:'V_'+i,votingPower:'1'}));
 first.resolve(value);await settle();
 const I=c.window.NetworkI18n;
 for(const locale of I.locales){I.setLocale(locale);const scope=c.$('validator-detail-scope').textContent;assert.equal(scope,I.t('来源返回 {total} 项；仅可查看前 {shown} 项。',{total:new Intl.NumberFormat(locale).format(4097),shown:new Intl.NumberFormat(locale).format(4096)}));}
 assert.equal(c.$('validator-detail-rows').children.length,20);
});
test('validator activity is attributed to the RPC and missing or malformed flags stay unknown',async()=>{
 const c=client(),first=await c.connect(),value=report();
 value.reports.validators.data.validators=[true,false,undefined,'true'].map((active,i)=>({address:'V_'+i,votingPower:'1',active}));
 first.resolve(value);await settle();const rows=c.$('validator-detail-rows').children,I=c.window.NetworkI18n;
 for(const locale of I.locales){I.setLocale(locale);const current=c.$('validator-detail-rows').children;
  assert.ok(current[0].textContent.includes(I.t('RPC 标记活跃；不代表在线')));
  assert.ok(current[1].textContent.includes(I.t('RPC 标记未活跃；不代表离线')));
  for(const row of current.slice(2))assert.ok(row.textContent.includes(I.t('RPC 未提供活跃标记')));
 }
 assert.equal(rows.length,4);
});

test('homepage freshness considers original RPC observation times, not just final report receipt',async()=>{
 const {c}=await connected();c.tick();const old=c.take('/api/node-report'),sample=report();
 sample.reports.status.observedAt=new Date(startTime-50000).toISOString();old.resolve(sample);await settle();
 assert.equal(c.$('dash-height').textContent,'12');assert.match(c.$('network-data-status').textContent,/过期/);
 c.tick();const missing=c.take('/api/node-report'),withoutTime=report();delete withoutTime.reports.status.observedAt;missing.resolve(withoutTime);await settle();
 assert.match(c.$('network-data-status').textContent,/无法确认数据新鲜度/);
 c.tick();const future=c.take('/api/node-report'),futureTime=report();futureTime.reports.validators.observedAt=new Date(startTime+6000).toISOString();future.resolve(futureTime);await settle();
 assert.match(c.$('network-data-status').textContent,/时间超前/);
});
test('block freshness and detail use each block read time rather than snapshot completion',async()=>{
 const {c}=await connected(),value=report(),older=new Date(startTime-50000).toISOString();
 value.reports.recentBlocks.data.blocks[2].observedAt=older;c.window.NetworkUI.receive('node',value);
 assert.match(c.$('network-data-status').textContent,/过期/);c.$('latest-block-rows').children[2].children[5].children[0].click();
 const expected=new Intl.DateTimeFormat(c.window.NetworkI18n.locale,{dateStyle:'short',timeStyle:'medium'}).format(new Date(older));
 assert.equal(c.$('block-detail-observed').textContent,expected);assert.equal(c.$('block-detail-source').textContent,sourceURL+'/blocks/10');
 for(const mode of ['missing','invalid']){
  const next=report();if(mode==='missing')delete next.reports.recentBlocks.data.blocks[2].observedAt;else next.reports.recentBlocks.data.blocks[2].observedAt='2026-02-30T00:00:00Z';
  c.window.NetworkUI.receive('node',next);assert.match(c.$('network-data-status').textContent,/时间不可用/,mode);assert.equal(c.$('block-detail-observed').textContent,'—',mode);
 }
});
test('single-block fallback retains the exact RPC block source',async()=>{
 const {c}=await connected(),value=report();delete value.reports.recentBlocks;c.window.NetworkUI.receive('node',value);
 c.$('latest-block-rows').children[0].children[5].children[0].click();
 assert.equal(c.$('block-detail-source').textContent,sourceURL+'/blocks/12');assert.notEqual(c.$('block-detail-observed').textContent,'—');
});
test('a detached legacy transaction row cannot initiate lookup after the same block is reread',async()=>{
 const {c}=await connected(),old=c.$('recent-transactions').children[0];let calls=0;c.$('lookup-button').click=()=>{calls++;};
 c.advance(15000);c.tick();const next=c.take('/api/node-report'),value=report(),observedAt=new Date(startTime+15000).toISOString();
 value.receivedAt=observedAt;for(const key of ['status','latestBlock','validators','recentBlocks'])value.reports[key].observedAt=observedAt;
 for(const block of value.reports.recentBlocks.data.blocks)block.observedAt=observedAt;
 next.resolve(value);await settle();old.click();assert.equal(calls,0);assert.equal(c.$('tx-id').value,'');
 c.$('recent-transactions').children[0].click();assert.equal(calls,1);assert.equal(c.$('tx-id').value,H(1012));
});
test('homepage does not show a different sampled chain when the reported head conflicts',async()=>{
 const c=client(),first=await c.connect(),value=report();
 value.reports.recentBlocks.data.blocks[0].data.hash='f'.repeat(64);
 first.resolve(value);await settle();
 assert.equal(c.$('dash-height').textContent,'12');
 assert.equal(c.$('dash-interval').textContent,'—');assert.equal(c.$('dash-tps').textContent,'—');
 assert.equal(c.$('recent-transactions').children.length,0);
 assert.match(c.$('latest-block-rows').textContent,/未取得可绑定的最新区块/);
});

test('history navigation loads original local observations and selection only prefills verification',async()=>{
 const {c}=await connected();c.window.NetworkUI.navigate('history');const read=c.take('/api/history');
 const tx='0x'+H(73);read.resolve({classification:'historical-local-projection',authority:false,observations:[{txId:tx,height:'12',reportedLevel:'RPC_ONLY',source:'PUBLIC_TEST',contextPin:'',observedAt:'2026-11-08T01:00:00Z',historical:true}]});await settle();
 assert.equal(c.$('observation-list').children.length,1);
 c.$('observation-list').children[0].click();
 assert.equal(c.$('tx-id').value,tx);assert.equal(c.requests.some(request=>request.path==='/api/client-receipt'),false);
 assert.equal(c.$('level-tag').textContent,'尚未查询');
});
test('a lagging RPC index is separately labeled and offers only explicit transaction lookup',async()=>{
 const c=client(),first=await c.connect(),value=report(),endpoint=sourceURL+'/txs?page=1&limit=5',observedAt=new Date(startTime).toISOString(),hash='0x'+H(101);
 for(const block of value.reports.recentBlocks.data.blocks)block.data.transactions=null;
 const blocks=value.reports.recentBlocks.data.blocks.map(block=>({height:String(block.data.height),code:'TRANSACTIONS_NOT_SUPPLIED',source:block.source,observedAt:block.observedAt,bodySHA256:'b'.repeat(64),blockHash:block.data.hash,time:block.data.time,format:'transactions',reportedTransactions:null,listsComplete:false}));
 value.reports.recentTransactions={status:'reported',source:sourceURL,observedAt,data:{version:'YNX-NETWORK-RPC-TRANSACTION-SAMPLE/v1',classification:'RPC_ONLY',authority:false,code:'NOT_SUPPLIED',headHeight:'12',fromHeight:'9',toHeight:'12',requestedBlocks:'4',acceptedBlocks:'4',scannedTransactions:'0',validTransactions:'0',invalidTransactions:'0',duplicateTransactions:'0',maxTransactions:'20',returned:'0',listsComplete:false,truncated:false,transactions:[],blocks}};
 value.reports.transactionIndex={status:'reported',source:sourceURL,observedAt,data:{version:'YNX-NETWORK-RPC-INDEX-SAMPLE/v1',classification:'RPC_ONLY',authority:false,endpoint,observedAt,bodySHA256:'a'.repeat(64),headHeight:'12',returned:'1',limit:'5',transactions:[{hash,height:'8',blockHash:H(8),time:observedAt,source:endpoint,observedAt}]}};
 first.resolve(value);await settle();
 assert.equal(c.$('recent-transactions-heading').textContent,'交易索引记录');
 assert.match(c.$('recent-transactions-state').textContent,/索引.*可能滞后/);
 assert.match(c.$('recent-transactions-range').textContent,/最高报告高度 8.*链头报告高度 12/);
 assert.match(c.$('recent-transactions-footnote').textContent,/未与最近区块逐项绑定/);
 assert.equal(c.$('recent-transactions-source').textContent,endpoint);assert.equal(c.$('dash-tps').textContent,'—');
 assert.equal(c.$('recent-transactions').children.length,1);
 const limited=client({bigInt:undefined}),limitedRead=await limited.connect();limitedRead.resolve(value);await settle();
 assert.equal(limited.$('dash-height').textContent,'12');assert.equal(limited.$('dash-tps').textContent,'—');assert.equal(limited.$('recent-transactions').children.length,0);
 for(const locale of limited.window.NetworkI18n.locales){limited.window.NetworkI18n.setLocale(locale);assert.equal(limited.$('recent-transactions-state').textContent,limited.window.NetworkI18n.t('当前设备无法安全处理精确整数。'));}
 const old=c.$('recent-transactions').children[0];c.advance(1000);c.tick();const refresh=c.take('/api/node-report'),newer=structuredClone(value),newTime=new Date(startTime+1000).toISOString();
 newer.reports.transactionIndex.observedAt=newTime;newer.reports.transactionIndex.data.observedAt=newTime;newer.reports.transactionIndex.data.transactions[0].observedAt=newTime;refresh.resolve(newer);await settle();
 old.click();assert.equal(c.$('tx-id').value,'');
 // A different source body can retain the same row and observation time.
 // Detached controls must still belong to the exact index report displayed.
 const replacedRow=c.$('recent-transactions').children[0],replacement=structuredClone(newer);
 replacement.reports.transactionIndex.data.bodySHA256='d'.repeat(64);c.window.NetworkUI.receive('node',replacement);
 replacedRow.click();assert.equal(c.$('tx-id').value,'');
 // The lightweight DOM does not implement a submit button's default action.
 // Model that browser action here so the actual form handler and request run.
 let lookup;c.$('lookup-button').click=()=>{lookup=c.$('lookup-form').emit('submit');};
 const row=c.$('recent-transactions').children[0];row.click();assert.equal(c.$('tx-id').value,hash);
 const request=c.take('/api/client-receipt');assert.deepEqual(JSON.parse(request.options.body),{txId:hash});assert.equal(request.options.headers.Authorization,'Bearer PUBLIC_TEST_TICKET');
 assert.equal(c.$('level-tag').textContent,'尚未查询');assert.equal(c.requests.some(request=>/participation_submit|\/api\/verify/.test(request.path)),false);
 const detailSource=sourceURL+'/txs/'+hash,detailRaw=JSON.stringify({hash,blockNumber:8,blockHash:H(8),timestamp:observedAt,from:'0x'+'1'.repeat(40),to:'0x'+'2'.repeat(40),amount:7,fee:1});
 request.resolve({receiptId:'1'.repeat(64),txId:hash,observedAt,contextPin:'',view:{txId:hash,level:'RPC_ONLY',source:'',height:'',reason:'NOT_SUPPLIED',detail:''},reportedBy:detailSource,reportText:detailRaw,reportCollection:{status:'reported',source:detailSource,observedAt},proofCollection:{status:'unavailable',code:'PROOF_NOT_SUPPLIED'}});await lookup;await settle();
 assert.equal(c.$('level-tag').textContent,'RPC_ONLY');assert.equal(c.$('rpc-transaction-detail').hidden,false);assert.equal(c.$('rpc-tx-height').textContent,'8');assert.equal(c.$('rpc-tx-amount').textContent,'7');assert.equal(c.$('raw-report').textContent,detailRaw);
 c.window.NetworkUI.navigate('overview');c.tick();const emptyRead=c.take('/api/node-report'),empty=structuredClone(newer);
 empty.reports.transactionIndex.data.returned='0';empty.reports.transactionIndex.data.transactions=[];emptyRead.resolve(empty);await settle();
 assert.equal(c.$('recent-transactions-heading').textContent,'交易索引记录');assert.match(c.$('recent-transactions-state').textContent,/未返回交易/);
 assert.match(c.$('recent-transactions-state').textContent,/不代表全网无交易/);assert.equal(c.$('recent-transactions-source').textContent,endpoint);
 assert.equal(c.$('recent-transactions').children.length,0);c.$('tx-id').value='';row.click();assert.equal(c.$('tx-id').value,'');
 for(const [code,key,http] of [['INDEX_OTHER_TRANSACTIONS','索引返回了当前版本无法展示的其他交易。',undefined],['RPC_HTTP_ERROR','交易索引暂不可用，请稍后刷新。',99],['RPC_HTTP_ERROR','交易索引返回 HTTP {status}；请稍后刷新。',405],['RPC_INVALID_JSON','交易索引报告未通过检查。',405],['INVALID_INDEX_REPORT','交易索引报告未通过检查。',undefined],['FUTURE_INDEX_FAILURE','交易索引暂不可用，请稍后刷新。',undefined],['INDEX_TIMEOUT','交易索引读取超时，请稍后刷新。',undefined]]){
  const failed=structuredClone(newer);failed.reports.transactionIndex={status:'unavailable',source:sourceURL,observedAt:newTime,code,upstreamHttpStatus:http};c.window.NetworkUI.receive('node',failed);
  assert.equal(c.$('recent-index-error').hidden,false,code);assert.equal(c.$('recent-transactions').children.length,0);assert.equal(c.$('dash-tps').textContent,'—');
  const details=JSON.parse(c.$('recent-transactions-original').textContent);assert.equal(details.transactionIndex.code,code);assert.equal(details.transactionIndex.source,sourceURL);assert.equal(details.recentTransactions.data.code,'NOT_SUPPLIED');
  for(const locale of c.window.NetworkI18n.locales){c.window.NetworkI18n.setLocale(locale);assert.equal(c.$('recent-index-error').textContent,c.window.NetworkI18n.t(key,{status:http}),locale);}
 }
 const malformed=structuredClone(newer);malformed.reports.transactionIndex.data=null;c.window.NetworkUI.receive('node',malformed);
 assert.equal(c.$('recent-index-error').hidden,false);assert.equal(c.$('recent-index-error').textContent,c.window.NetworkI18n.t('交易索引报告未通过检查。'));assert.equal(c.$('recent-transactions').children.length,0);
 assert.equal(JSON.parse(c.$('recent-transactions-original').textContent).transactionIndex.data,null);
 const notRequested=structuredClone(newer);notRequested.reports.transactionIndex={status:'unavailable',source:sourceURL,code:'INDEX_NOT_REQUESTED'};c.window.NetworkUI.receive('node',notRequested);
 assert.equal(c.$('recent-index-error').hidden,true);
 c.window.NetworkUI.receive('reset');c.$('tx-id').value='';row.click();assert.equal(c.$('tx-id').value,'');
});

const resourceCounts={activeWorkers:2,verifiedJobs:8,verifiedBytes:123};
const resourceCaps=(read,stop)=>({read,meter:read,stop,review:false,cancelReview:false,productionDispatch:false});
const resourceResponse=(code,meter,capabilities)=>({version:'YNX-NETWORK-LOCAL-IPC/v1',code:'OK',peer:{nativeIPCVerified:true,browserIdentityVerified:false,uid:501},result:{payload:{code,meter,capabilities,productionEnabled:false}}});
const readableMeter=resourceResponse('OK',{class:'CONTROLLED_SANDBOX',state:'running',rewards:'NOT_AUTHORIZED',...resourceCounts},resourceCaps(true,true));
const unavailableMeter=resourceResponse('UNAVAILABLE',null,resourceCaps(false,true));
const stoppedWithoutMeter=resourceResponse('OK',null,resourceCaps(false,false));
function boundStop(c,code,meter,capabilities,issued=false){const id='PUBLIC_original_stop';if(issued)c.storage.set('ynxNetworkResourceStopOriginal',id);const value=resourceResponse(code,meter,capabilities);Object.assign(value.result.payload,{stopRequestId:id,stopOperation:code==='UNKNOWN'?'PENDING':code,stopRecord:code==='UNKNOWN'?'PENDING':code});return value;}
function resourceSelfStatus(readable){
 const resource={code:readable?'CONTROLLED_SANDBOX':'UNAVAILABLE',productionEnabled:false,rewards:'NOT_AUTHORIZED'};
 if(readable)Object.assign(resource,{state:'running',...Object.fromEntries(Object.entries(resourceCounts).map(([key,value])=>[key,String(value)]))});
 return {browserIdentityVerified:false,native:{version:'YNX-NETWORK-LOCAL-IPC/v1',code:'OK',peer:{nativeIPCVerified:true,browserIdentityVerified:false,uid:501},result:{status:{resourceContribution:readable?'disabled':'unavailable',activity:{version:'YNX-NETWORK-LOCAL-ACTIVITY/v1',authority:false,productionGrant:false,resource}}}}};
}
function startSelfRead(c){const done=c.$('resource-refresh').emit('click');return {done,request:c.take('/api/native-status')};}
async function readResourceSelf(c,readable){const self=startSelfRead(c);self.request.resolve(resourceSelfStatus(readable));await self.done;}
function assertNoResourceCounts(c){for(const id of ['resource-verified-jobs','resource-verified-bytes','resource-active-workers'])assert.equal(c.$(id).textContent,'—',id);}

test('resource meter ownership direct unavailable replaces both prior counts and task state; successful stop is separate from measurement',async()=>{
 const {c}=await connected();let status=readableMeter;const calls=[];
 c.window.NetworkNative={available:true,ready:true,request:async operation=>{calls.push(operation);return operation==='resource_stop'?boundStop(c,'OK',null,resourceCaps(false,false),true):operation==='resource_meter'?unavailableMeter:status;}};
 await readResourceSelf(c,true);
 await c.window.NetworkOperations.refresh('resource');
 assert.equal(c.$('resource-active-workers').textContent,'2');assert.equal(c.$('resource-task-state').textContent,'本机隔离测试中。');

 await c.$('native-resource-meter').emit('click');await settle();
 assertNoResourceCounts(c);assert.equal(c.$('resource-task-state').textContent,'不可用');
 assert.equal(c.$('native-resource-meter').disabled,true);assert.equal(c.$('native-resource-stop').disabled,false);

 await c.$('native-resource-stop').emit('click');await settle();
 assertNoResourceCounts(c);assert.equal(c.$('resource-task-state').textContent,'无运行任务');assert.equal(c.$('resource-state').textContent,'已停止');
 assert.equal(c.$('native-resource-operation-code').textContent,'OK');assert.equal(c.$('native-resource-stop').disabled,true);

 status=unavailableMeter;await c.window.NetworkOperations.refresh('resource');
 assertNoResourceCounts(c);assert.equal(c.$('resource-task-state').textContent,'不可用');
 assert.equal(c.$('native-resource-meter').disabled,true);
 assert.equal(c.$('native-resource-stop').disabled,true); // The original stop fence cannot be replaced by a later unbound status.
 assert.deepEqual(calls,['resource_status','resource_meter','resource_stop','resource_status']);
});

test('resource stop outcome keeps partial cleanup uncertain and reports completed cleanup with its prior failure',async()=>{
 const stoppedMeter={class:'CONTROLLED_SANDBOX',state:'stopped',activeWorkers:0,verifiedJobs:8,verifiedBytes:123,rewards:'NOT_AUTHORIZED'};
 for(const meter of [stoppedMeter,null]){
  const {c}=await connected(),calls=[];
  let stopIssued=false;
  c.window.NetworkNative={available:true,ready:true,request:async operation=>{
   calls.push(operation);
   if(operation==='resource_stop'){stopIssued=true;return boundStop(c,'UNKNOWN',stoppedMeter,resourceCaps(true,false),true);}
   assert.equal(operation,'resource_status');
   return stopIssued?boundStop(c,'RETIRED_WITH_PRIOR_FAILURE',meter,resourceCaps(meter!==null,false)):readableMeter;
  }};
  await c.window.NetworkOperations.refresh('resource');
  const stop=c.$('native-resource-stop');
  stop.click();await settle();
  assert.equal(c.$('resource-state').textContent,'结果未确定。');
  assert.equal(c.$('resource-task-state').textContent,'结果未确定。');
  assert.equal(c.$('native-resource-operation-code').textContent,'UNKNOWN');
  assertNoResourceCounts(c);
  assert.equal(stop.disabled,true);
  assert.equal(calls.filter(operation=>operation==='resource_stop').length,1);

  await c.$('native-resource-read').emit('click');await settle();
  assert.equal(c.$('resource-state').textContent,'已停止');
  assert.equal(c.$('resource-task-state').textContent,'无运行任务');
  assert.equal(c.$('native-resource-operation-code').textContent,'RETIRED_WITH_PRIOR_FAILURE');
  assert.equal(c.$('native-resource-operation').textContent,'已释放本机资源，保留前次错误。');
  assert.equal(c.$('native-resource-code').textContent,'已释放本机资源，保留前次错误。');
  assert.equal(JSON.parse(c.$('native-resource-original').textContent).productionEnabled,false);
  if(meter){
   assert.equal(c.$('resource-active-workers').textContent,'0');
   assert.equal(c.$('resource-verified-jobs').textContent,'8');
   assert.equal(c.$('resource-verified-bytes').textContent,'123 B');
  }else assertNoResourceCounts(c);
  assert.equal(stop.disabled,true);
  assert.equal(c.$('native-resource-meter').disabled,meter===null);
  stop.click();await settle();
  assert.deepEqual(calls,['resource_status','resource_stop','resource_status']);
 }
});

function resourceSourceSelfStatus(code,{cleanupPending=false}={}){
 const value=resourceSelfStatus(true);
 value.native.result.status.activity.resource.source={
  code,nativeLinked:true,current:code==='CURRENT',partialAcquired:false,cleanupPending,
  physicalComplete:code==='RETIRED'&&!cleanupPending,productionEnabled:false
 };
 return value;
}

test('resource Source status follows confirmed stop instead of the old native self-check',async()=>{
 for(const code of ['OK','RETIRED_WITH_PRIOR_FAILURE']){
  const {c}=await connected();
  const previous=startSelfRead(c),currentSource=resourceSourceSelfStatus('CURRENT');
  previous.request.resolve(currentSource);await previous.done;
  assert.equal(c.$('resource-source-state').textContent,'授权来源可用');
  c.window.NetworkNative={available:true,ready:true,request:async op=>
   op==='resource_stop'?boundStop(c,code,null,resourceCaps(false,false),true):readableMeter};
  await c.window.NetworkOperations.refresh('resource');
  c.$('native-resource-stop').click();await settle();
  assert.equal(c.$('resource-state').textContent,'已停止');
  assert.equal(c.$('resource-source-state').textContent,'已停止');
  assert.equal(c.$('native-resource-operation-code').textContent,code);
  assert.equal(JSON.parse(c.$('resource-status-original').textContent).native.result.status.activity.resource.source.code,'CURRENT');
  c.window.NetworkI18n.setLocale('ar');
  assert.equal(c.$('resource-source-state').textContent,c.window.NetworkI18n.t('已停止'));
 }
});

test('resource Source status keeps an uncertain stop until a newer verified self-check',async()=>{
 for(const outcome of ['UNKNOWN','transport']){
  const {c}=await connected(),calls=[];
  const previous=startSelfRead(c),currentSource=resourceSourceSelfStatus('CURRENT');
  previous.request.resolve(currentSource);await previous.done;
  let finishStop,failStop;
  c.window.NetworkNative={available:true,ready:true,request:async op=>{
   calls.push(op);
   return op==='resource_stop'?new Promise((resolve,reject)=>{finishStop=resolve;failStop=reject;}):readableMeter;
  }};
  await c.window.NetworkOperations.refresh('resource');
  const beforeStop=startSelfRead(c);
  c.$('native-resource-stop').click();await settle();
  assert.equal(c.$('resource-source-state').textContent,'正在释放本机资源');
  beforeStop.request.resolve(currentSource);await beforeStop.done;
  assert.equal(c.$('resource-source-state').textContent,'正在释放本机资源');
  const duringStop=startSelfRead(c);
  if(outcome==='UNKNOWN')finishStop(resourceResponse('UNKNOWN',null,resourceCaps(false,true)));
  else failStop(Object.assign(new Error('fixture stop acknowledgement lost'),{code:'NATIVE_TIMEOUT',outcome:'UNKNOWN'}));
  await settle();
  assert.equal(c.$('resource-source-state').textContent,'结果未确定。');
  duringStop.request.resolve(currentSource);await duringStop.done;
  assert.equal(c.$('resource-source-state').textContent,'结果未确定。');
  assert.equal(c.$('native-resource-stop').disabled,outcome==='transport');

  const newer=startSelfRead(c);
  newer.request.resolve(resourceSourceSelfStatus('RETIRED',{cleanupPending:true}));await newer.done;
  assert.equal(c.$('resource-source-state').textContent,'正在释放本机资源');
  const drained=startSelfRead(c);
  drained.request.resolve(resourceSourceSelfStatus('RETIRED'));await drained.done;
  assert.equal(c.$('resource-source-state').textContent,'已停止');
  const revoke=c.$('revoke').emit('click');
  c.take('/api/revoke').resolve({revoked:true});await revoke;
  assert.equal(c.$('resource-source-state').textContent,'尚未读取');
  assert.deepEqual(calls,['resource_status','resource_stop']);
 }
});

test('resource meter ownership newer unavailable self-status clears old direct counts and a later direct read can recover',async()=>{
 const {c}=await connected();
 c.window.NetworkNative={available:true,ready:true,request:async()=>readableMeter};
 await c.window.NetworkOperations.refresh('resource');
 assert.equal(c.$('resource-verified-jobs').textContent,'8');
 await readResourceSelf(c,false);
 assertNoResourceCounts(c);assert.equal(c.$('resource-state').textContent,'不可用');assert.equal(c.$('resource-task-state').textContent,'不可用');
 assert.equal(c.$('native-resource-original').textContent,'—');assert.equal(c.$('native-resource-meter').disabled,true);assert.equal(c.$('native-resource-stop').disabled,false);
 await c.window.NetworkOperations.refresh('resource');
 assert.equal(c.$('resource-verified-jobs').textContent,'8');assert.equal(c.$('resource-task-state').textContent,'本机隔离测试中。');assert.equal(c.$('native-resource-meter').disabled,false);
});

test('resource meter ownership late reads in either transport cannot replace a newer unavailable observation',async()=>{
 const {c}=await connected();let finishDirect,slow=false;
 c.window.NetworkNative={available:true,ready:true,request:async()=>slow?new Promise(resolve=>{finishDirect=resolve;}):unavailableMeter};
 const oldSelf=startSelfRead(c);
 await c.window.NetworkOperations.refresh('resource');
 oldSelf.request.resolve(resourceSelfStatus(true));await oldSelf.done;
 assertNoResourceCounts(c);assert.equal(c.$('resource-task-state').textContent,'不可用');

 slow=true;const oldDirect=c.window.NetworkOperations.refresh('resource');await settle();
 await readResourceSelf(c,false);
 finishDirect(readableMeter);await oldDirect;
 assertNoResourceCounts(c);assert.equal(c.$('resource-task-state').textContent,'不可用');
 assert.equal(c.$('native-resource-original').textContent,'—');assert.equal(c.$('native-resource-meter').disabled,true);

 const other=await connected(),calls=[];let finishNode;
 other.c.window.NetworkNative={available:true,ready:true,request:async operation=>{
  calls.push(operation);
  if(operation==='node_status')return new Promise(resolve=>{finishNode=resolve;});
  if(operation==='resource_status')return unavailableMeter;
  return resourceResponse('NOT_SUPPLIED',null,{});
 }};
 const bootstrap=other.c.window.NetworkOperations.refresh();await settle();
 await readResourceSelf(other.c,false);
 finishNode(resourceResponse('NOT_SUPPLIED',null,{}));await bootstrap;
 assert.deepEqual(calls,['node_status','resource_status','participation_list']);
});

test('homepage refresh retains the complete prior source report while pending then atomically replaces it',async()=>{
 const {c,value}=await connected(),oldTime=c.$('dash-updated-at').textContent,oldRaw=c.$('node-status-raw').textContent;c.advance(15000);c.tick();const next=c.take('/api/node-report');assert.equal(c.intervals.length,1);assert.equal(c.intervals[0].ms,15000);assert.equal(c.latestReport(),value);assert.equal(c.$('dash-height').textContent,'12');assert.equal(c.$('dash-validators').textContent,'4 / 4');assert.equal(c.$('dash-updated-at').textContent,oldTime);assert.equal(c.$('node-status-raw').textContent,oldRaw);assert.equal(c.$('recent-transactions-source').textContent,sourceURL);assert.equal(c.$('recent-transactions').children.length,1);assert.match(c.$('network-data-status').textContent,/上次报告/);assert.equal(c.$('overview-refresh').disabled,true);
 c.tick();assert.equal(c.requests.filter(r=>r.path==='/api/node-report').length,0);assert.equal(c.$('level-tag').textContent,'尚未查询');const fresh=report(13,startTime+15000);next.resolve(fresh);await settle();assert.equal(c.latestReport(),fresh);assert.equal(c.$('dash-height').textContent,'13');assert.notEqual(c.$('dash-updated-at').textContent,oldTime);assert.equal(c.$('overview-refresh').disabled,false);assert.equal(c.phase(),'ready');assert.equal(c.$('level-tag').textContent,'尚未查询');
});
test('homepage refresh network failure and deadline retain original timestamps but expose stale data',async()=>{
 const {c,value}=await connected(),oldTime=c.$('dash-updated-at').textContent;c.advance(15000);c.tick();c.take('/api/node-report').resolve({error:'RPC_UNAVAILABLE'},502);await settle();assert.equal(c.latestReport(),value);assert.equal(c.$('dash-height').textContent,'12');assert.equal(c.$('dash-updated-at').textContent,oldTime);assert.equal(c.latestReport().expiresAt,value.expiresAt);assert.match(c.$('network-data-status').textContent,/刷新未完成/);
 c.advance(31000);c.tick();const late=c.take('/api/node-report'),timer=[...c.timers.values()].find(t=>t.ms===25000);assert(timer);timer.fn();await settle();assert.equal(late.options.signal.aborted,true);assert.equal(c.latestReport(),value);assert.equal(c.$('dash-updated-at').textContent,oldTime);assert.match(c.$('network-data-status').textContent,/过期/);late.resolve(report(99,startTime+46000));await settle();assert.equal(c.latestReport(),value);assert.equal(c.$('dash-height').textContent,'12');
});
function unavailableRPCReport(at){
 const unavailable=(source,code)=>({status:'unavailable',source,code});
 const unbound=unavailable(sourceURL,'STATUS_HEIGHT_NOT_SUPPLIED');
 return {classification:'RPC_ONLY',source:sourceURL,receivedAt:new Date(at).toISOString(),reports:{
  status:unavailable(sourceURL+'/status','RPC_HTTP_ERROR'),
  validators:unavailable(sourceURL+'/validators','RPC_UNAVAILABLE'),
  latestBlock:unbound,recentBlocks:unbound,recentTransactions:unbound
 }};
}

test('homepage refresh all RPC sources unavailable on first read has no data timestamp and recovers on the next automatic read',async()=>{
 const c=client(),first=await c.connect();
 first.resolve(unavailableRPCReport(startTime));await settle();
 assert.equal(c.$('dash-updated-at').textContent,'—');
 assert.equal(c.$('dash-height').textContent,'—');
 assert.equal(c.$('dash-validators').textContent,'—');
 assert.equal(c.phase(),'failed');
 assert.equal(c.latestReport(),null);
 assert.equal(c.$('network-data-status').textContent,'RPC 暂不可用，请刷新重试。');
 assert.match(c.$('node-status-state').textContent,/RPC_HTTP_ERROR/);
 assert.match(c.$('node-validators-state').textContent,/RPC_UNAVAILABLE/);
 assert.match(c.$('node-latestBlock-state').textContent,/STATUS_HEIGHT_NOT_SUPPLIED/);
 assert.equal(c.$('lookup-button').disabled,false);

 c.advance(15000);c.tick();
 const recovered=report(13,startTime+15000);
 c.take('/api/node-report').resolve(recovered);await settle();
 assert.equal(c.phase(),'ready');
 assert.equal(c.latestReport(),recovered);
 assert.equal(c.$('dash-height').textContent,'13');
 assert.notEqual(c.$('dash-updated-at').textContent,'—');
});

test('homepage refresh all RPC sources unavailable after success retains the original snapshot and expires against its original time',async()=>{
 const {c,value}=await connected(),oldTime=c.$('dash-updated-at').textContent;
 c.advance(15000);c.tick();
 c.take('/api/node-report').resolve(unavailableRPCReport(startTime+15000));await settle();
 assert.equal(c.$('dash-height').textContent,'12');
 assert.equal(c.$('dash-validators').textContent,'4 / 4');
 assert.equal(c.$('dash-updated-at').textContent,oldTime);
 assert.equal(c.phase(),'refresh-failed');
 assert.equal(c.latestReport(),value);
 assert.match(c.$('network-data-status').textContent,/刷新未完成/);
 assert.doesNotMatch(c.$('network-data-status').textContent,/过期/);
 assert.match(c.$('node-status-state').textContent,/RPC_HTTP_ERROR/);
 assert.match(c.$('node-latestBlock-state').textContent,/STATUS_HEIGHT_NOT_SUPPLIED/);

 c.advance(31000);c.tick();
 c.take('/api/node-report').resolve(unavailableRPCReport(startTime+46000));await settle();
 assert.equal(c.latestReport(),value);
 assert.equal(c.$('dash-updated-at').textContent,oldTime);
 assert.match(c.$('network-data-status').textContent,/过期/);
 assert.match(c.$('recent-transactions-state').textContent,/过期/);
 assert.equal(c.$('level-tag').textContent,'尚未查询');
 for(const locale of c.window.NetworkI18n.locales){
  const I=c.window.NetworkI18n;I.setLocale(locale);
  const notice=I.t('刷新未完成；继续显示上次报告及原时间。')+' '+I.t('网络报告已过期，请刷新。');
  assert.equal(c.$('network-data-status').textContent,notice,locale);
  assert.equal(c.$('recent-transactions-state').textContent,notice,locale);
  if(!['zh-Hans','zh-Hant','ja'].includes(locale))assert.doesNotMatch(notice,/[\u3400-\u9fff]/u,locale);
  assert.equal(c.window.document.documentElement.dir,locale==='ar'?'rtl':'ltr');
  assert.equal(c.latestReport(),value);
 }
});

test('homepage refresh first load stays empty and a new partial report never borrows old fields',async()=>{
 const c=client(),first=await c.connect();assert.equal(c.$('dash-height').textContent,'—');assert.equal(c.$('dash-validators').textContent,'—');first.resolve(report());await settle();c.advance(15000);c.tick();const partial=report(13,startTime+15000,{partial:true});c.take('/api/node-report').resolve(partial);await settle();assert.equal(c.latestReport(),partial);assert.equal(c.$('dash-height').textContent,'13');assert.equal(c.$('dash-validators').textContent,'—');assert.equal(c.$('latest-block-rows').children[0].children[0].textContent,'本次未取得可绑定的最新区块。');assert.equal(c.$('recent-transactions').children.length,0);assert.equal(c.phase(),'partial');
});

test('homepage refresh auth denial clears the snapshot and private status preserves the original failure',async()=>{
 for(const status of [401,403]){const {c}=await connected();c.tick();const pending=c.take('/api/node-report');pending.resolve({error:status===401?'PAIRING_REQUIRED':'ORIGIN_REQUIRED'},status);await settle();assert.equal(c.latestReport(),undefined);assert.equal(c.$('dash-height').textContent,'—');assert.equal(c.$('recent-transactions-source').textContent,'—');assert.equal(c.$('lookup-button').disabled,true);assert.equal(c.storage.has('ynxNetworkTicket'),false);if(status===401)assert.equal(pending.options.signal.aborted,true);assert.equal(c.$('node-status-raw').textContent,'');}
 const {c}=await connected();c.tick();c.take('/api/node-report').raw({ok:false,status:403,json:async()=>{throw new SyntaxError('PUBLIC_TEST_DENIED_BODY_INVALID')}});await settle();assert.equal(c.$('dash-height').textContent,'—');assert.equal(c.$('lookup-button').disabled,true);assert.equal(c.storage.has('ynxNetworkTicket'),false);
});
test('homepage refresh invalid response and invalid JSON clear the retained report instead of presenting it as fresh',async()=>{
 for(const body of [null,{classification:'HEADER_VERIFIED',reports:{}},{...report(),source:'not-a-url'},{...report(),source:'https://rpc.example/?'},{...report(),source:'http://remote.example'},{...report(),reports:{...report().reports,status:{status:'invalid'}}},'broken-json']){const {c}=await connected();c.tick();const pending=c.take('/api/node-report');if(body==='broken-json')pending.raw({ok:true,status:200,json:async()=>{throw new SyntaxError('PUBLIC_TEST_INVALID_JSON')}});else pending.resolve(body);await settle();assert.equal(c.$('dash-height').textContent,'—');assert.equal(c.$('dash-updated-at').textContent,'—');assert.equal(c.$('node-status-raw').textContent,'');assert.equal(c.$('recent-transactions-source').textContent,'—');assert.equal(c.phase(),'failed');}
});
test('homepage refresh pageshow invalid identity clears the scope and late success cannot restore it',async()=>{
 const {c}=await connected();c.tick();const old=c.take('/api/node-report');c.pageshow();assert.equal(c.$('dash-height').textContent,'—');assert.equal(old.options.signal.aborted,true);c.take('/api/status').resolve({paired:true,callerOsIdentityVerified:true});await settle();old.resolve(report(99));await settle();assert.equal(c.$('dash-height').textContent,'—');assert.equal(c.$('lookup-button').disabled,true);assert.equal(c.$('recent-transactions').children.length,0);
});
test('homepage refresh revoked or expired tickets clear immediately and reject late reports',async()=>{
 const {c}=await connected();c.tick();const old=c.take('/api/node-report'),revoke=c.$('revoke').emit('click');assert.equal(c.$('dash-height').textContent,'—');c.take('/api/revoke').resolve({revoked:true});await revoke;old.resolve(report(99));await settle();assert.equal(c.$('dash-height').textContent,'—');assert.equal(c.$('node-source').textContent,'');
 const expired=client();expired.storage.set('ynxNetworkTicketExpires',new Date(startTime+60000).toISOString());const first=await expired.connect();first.resolve(report());await settle();expired.tick();const pending=expired.take('/api/node-report'),timer=[...expired.timers.values()].find(t=>t.ms===60000);assert(timer);timer.fn();await settle();pending.resolve(report(99));await settle();assert.equal(expired.$('dash-height').textContent,'—');assert.equal(expired.$('lookup-button').disabled,true);assert.equal(expired.storage.has('ynxNetworkTicket'),false);
});
test('homepage refresh old epoch late report or auth denial cannot clear or overwrite the new scope',async()=>{
 for(const lateStatus of [200,401,403]){const {c}=await connected();c.tick();const old=c.take('/api/node-report');c.pageshow();const freshRequest=await c.connect(),fresh=report(20,startTime+15000);freshRequest.resolve(fresh);await settle();old.resolve(lateStatus===200?report(99):{error:'LATE_AUTH_DENIAL'},lateStatus);await settle();assert.equal(c.latestReport(),fresh);assert.equal(c.$('dash-height').textContent,'20');assert.equal(c.$('lookup-button').disabled,false);assert.equal(c.storage.get('ynxNetworkTicket'),'PUBLIC_TEST_TICKET');}
});
test('homepage refresh a newly paired ticket cannot inherit the previous ticket report or late response',async()=>{
 const {c}=await connected();c.tick();const old=c.take('/api/node-report'),revoke=c.$('revoke').emit('click');c.take('/api/revoke').resolve({revoked:true});await revoke;assert.equal(c.$('dash-height').textContent,'—');c.$('pair-code').value='PUBLIC_TEST_NEW_CODE';const pair=c.$('pair-form').emit('submit');c.take('/api/pair/challenge').resolve({challenge:'PUBLIC_TEST_NEW_CHALLENGE'});await settle();c.take('/api/pair').resolve({ticket:'PUBLIC_TEST_NEW_TICKET'});await settle();const freshRequest=await c.connect(),fresh=report(21,startTime+15000);assert.equal(c.$('dash-height').textContent,'—');freshRequest.resolve(fresh);await pair;await settle();old.resolve(report(99));await settle();assert.equal(c.latestReport(),fresh);assert.equal(c.$('dash-height').textContent,'21');assert.equal(c.storage.get('ynxNetworkTicket'),'PUBLIC_TEST_NEW_TICKET');assert.equal(c.$('level-tag').textContent,'尚未查询');
});
test('homepage refresh retained-state copy covers all twelve locales without altering the prior report',async()=>{
 const {c,value}=await connected();c.tick();const pending=c.take('/api/node-report');const before=JSON.stringify(value);for(const locale of c.window.NetworkI18n.locales){c.window.NetworkI18n.setLocale(locale);assert.equal(c.window.document.documentElement.dir,locale==='ar'?'rtl':'ltr');for(const key of ['正在刷新；继续显示上次报告及原时间。','刷新未完成；继续显示上次报告及原时间。']){const translated=c.window.NetworkI18n.t(key);assert.equal(translated.length>0,true);if(!['zh-Hans','zh-Hant','ja'].includes(locale))assert.doesNotMatch(translated,/[\u3400-\u9fff]/u);}assert.equal(JSON.stringify(value),before);assert.equal(c.latestReport(),value);assert.equal(c.$('recent-transactions-source').textContent,sourceURL);}pending.resolve(report(13,startTime+15000));await settle();
});

test('homepage refresh uses the bound block rather than a successful HTTP collection to decide readiness',async()=>{
 const c=client(),first=await c.connect(),value=report();
 value.reports.latestBlock.data.hash=H(42);
 for(let i=1;i<4;i++){
  const original=value.reports.recentBlocks.data.blocks[i];
  value.reports.recentBlocks.data.blocks[i]={status:'unavailable',source:original.source,observedAt:original.observedAt,code:'RPC_HTTP_ERROR'};
 }
 first.resolve(value);await settle();
 assert.equal(c.phase(),'partial');
 assert.equal(c.$('network-data-status').textContent,'部分 RPC 数据暂不可用。');
 assert.equal(c.$('dash-height').textContent,'12');
 assert.equal(c.$('latest-block-rows').textContent,'本次未取得可绑定的最新区块。');
 assert.match(c.$('node-latestBlock-state').textContent,/BLOCK_HEIGHT_NOT_BOUND/);
 assert.match(c.$('node-latestBlock-raw').textContent,new RegExp(H(42)));
});

test('homepage refresh retains the last usable report when returned JSON cannot be projected',async()=>{
 const {c,value}=await connected(),oldTime=c.$('dash-updated-at').textContent;
 c.advance(15000);c.tick();
 const unusable=unavailableRPCReport(startTime+15000);
 unusable.reports.status={status:'reported',source:sourceURL+'/status',data:[]};
 unusable.reports.validators={status:'reported',source:sourceURL+'/validators',data:{}};
 c.take('/api/node-report').resolve(unusable);await settle();
 assert.equal(c.phase(),'refresh-failed');
 assert.equal(c.latestReport(),value);
 assert.equal(c.$('dash-height').textContent,'12');
 assert.equal(c.$('dash-updated-at').textContent,oldTime);
 assert.match(c.$('node-status-state').textContent,/INVALID_REPORT_DATA/);
 assert.match(c.$('node-validators-state').textContent,/INVALID_REPORT_DATA/);
 assert.match(c.$('node-status-raw').textContent,/\[\]/);
 assert.match(c.$('node-validators-raw').textContent,/\{\}/);
 c.advance(31000);c.tick();c.take('/api/node-report').resolve(unusable);await settle();
 assert.match(c.$('network-data-status').textContent,/过期/);
 assert.equal(c.$('dash-updated-at').textContent,oldTime);
});

test('homepage refresh treats an explicit zero height and an empty validator list as actual reports',async()=>{
 const c=client(),first=await c.connect(),value=unavailableRPCReport(startTime);
 value.reports.status={status:'reported',source:sourceURL+'/status',observedAt:new Date(startTime).toISOString(),data:{height:0}};
 value.reports.validators={status:'reported',source:sourceURL+'/validators',observedAt:new Date(startTime).toISOString(),data:{validators:[]}};
 first.resolve(value);await settle();
 assert.equal(c.phase(),'partial');
 assert.equal(c.latestReport(),value);
 assert.equal(c.$('dash-height').textContent,'0');
 assert.equal(c.$('dash-validators').textContent,'—');
 assert.notEqual(c.$('dash-updated-at').textContent,'—');
 const I=c.window.NetworkI18n;
 for(const locale of I.locales){
  I.setLocale(locale);
  const empty=I.t('验证者')+' · '+new Intl.NumberFormat(locale).format(0);
  assert.equal(c.$('validator-list').textContent,empty,locale);
  assert.equal(c.$('validator-mobile').textContent,empty,locale);
  assert.equal(c.$('network-data-status').textContent,I.t('部分 RPC 数据暂不可用。'),locale);
 }
});

test('homepage refresh keeps a bound block with zero transactions when block time is unreported',async()=>{
 const c=client(),first=await c.connect(),value=report();
 delete value.reports.latestBlock.data.time;
 value.reports.latestBlock.data.transactions=[];
 first.resolve(value);await settle();
 assert.equal(c.phase(),'ready');
 const latestRow=c.$('latest-block-rows').children[0];
 assert.equal(latestRow.children[0].textContent,'12');
 assert.equal(latestRow.children[3].textContent,'0');
 assert.equal(latestRow.children[4].textContent,'—');
 latestRow.children[5].children[0].click();
 assert.equal(c.$('block-detail-panel').open,true);
 assert.equal(c.$('block-detail-hash').textContent,H(12));
 assert.equal(c.$('block-detail-tx-note').textContent,'所取回区块中没有交易。');
});

test('homepage refresh does not turn a latest block without a hash into an actionable row',async()=>{
 const c=client(),first=await c.connect(),value=report();
 delete value.reports.latestBlock.data.hash;
 delete value.reports.status.data.latestBlockHash;
 value.reports.recentBlocks.status='unavailable';
 first.resolve(value);await settle();
 assert.equal(c.phase(),'partial');
 assert.equal(c.$('latest-block-rows').textContent,'本次未取得可绑定的最新区块。');
});

test('homepage shows an actual-shape partial transaction sample in all twelve locales',async()=>{
 const c=client(),request=await c.connect(),value=report();
 const {blocks}=value.reports.recentBlocks.data;
 const txHash=H(1011);
 blocks[0].data.transactions=[{hash:'invalid original entry'}];
 blocks[1].data.transactions=[{hash:txHash}];
 const sampled=blocks.map((row,index)=>({height:String(row.data.height),code:['INVALID_TRANSACTION_LIST','REPORTED','EMPTY','EMPTY'][index],
  source:row.source,observedAt:row.observedAt,bodySHA256:H(index+1),blockHash:row.data.hash,time:row.data.time,format:'transactions',
  reportedTransactions:index<2?'1':'0',listsComplete:index!==0}));
 const tx={hash:txHash,height:'11',blockHash:sampled[1].blockHash,time:sampled[1].time,source:sampled[1].source,observedAt:sampled[1].observedAt};
 const raw={status:'reported',source:sourceURL,observedAt:value.receivedAt,data:{version:'YNX-NETWORK-RPC-TRANSACTION-SAMPLE/v1',
  classification:'RPC_ONLY',authority:false,code:'PARTIAL',headHeight:'12',fromHeight:'9',toHeight:'12',requestedBlocks:'4',acceptedBlocks:'4',
  scannedTransactions:'2',validTransactions:'1',invalidTransactions:'1',duplicateTransactions:'0',maxTransactions:'20',returned:'1',
  listsComplete:false,truncated:false,transactions:[tx],blocks:sampled}};
 value.reports.recentTransactions=raw;
 request.resolve(value);await settle();
 const I=c.window.NetworkI18n;
 for(const locale of I.locales){
  I.setLocale(locale);
  assert.equal(c.window.document.documentElement.dir,locale==='ar'?'rtl':'ltr');
  const copy=I.t('部分区块或交易哈希暂不可用。');
  assert.equal(c.$('recent-transactions-state').textContent,copy,locale);
  if(locale!=='zh-Hans')assert.notEqual(copy,'部分区块或交易哈希暂不可用。',locale);
  const [row]=c.$('recent-transactions').children;
  assert.equal(c.$('recent-transactions').children.length,1,locale);
  assert.match(row.getAttribute('aria-label'),new RegExp(txHash));
  assert.equal(c.$('recent-transactions-source').textContent,sourceURL);
  assert.equal(c.$('dash-tps').textContent,'—');
  assert.deepEqual(JSON.parse(c.$('recent-transactions-original').textContent),raw);
 }
 assert.equal(c.$('latest-block-rows').children[0].children[3].textContent,'—');
 assert.equal(c.$('level-tag').textContent,I.t('尚未查询'));
 assert.equal(c.requests.length,0);
});

test('homepage separates helper pairing, an observed owned node and Wallet connection',async()=>{
 const c=client(),I=c.window.NetworkI18n;
 const assertStates=(helper,node)=>{
  for(const locale of I.locales){
   I.setLocale(locale);
   assert.equal(c.$('dash-connection').textContent,I.t(helper),locale);
   assert.equal(c.$('dash-node-run')?.textContent,I.t(node),locale);
   assert.equal(c.$('dash-wallet')?.textContent,I.t('未连接'),locale);
   assert.equal(c.window.document.documentElement.dir,locale==='ar'?'rtl':'ltr');
  }
  I.setLocale('zh-Hans');
 };
 assertStates('未连接','尚未读取');
 assert.equal(c.$('dash-node-run').parentElement!==null,true);
 const pending=await c.connect();
 pending.resolve(report());await settle();
 assertStates('已连接','尚未读取');

 const observer=(mode,processOwned)=>({browserIdentityVerified:false,native:{
  version:'YNX-NETWORK-LOCAL-IPC/v1',code:'OK',
  peer:{nativeIPCVerified:true,browserIdentityVerified:false,uid:501},
  result:{status:{activity:{version:'YNX-NETWORK-LOCAL-ACTIVITY/v1',authority:false,productionGrant:false,
   node:{code:'UNSUPPORTED',stage:'running',mode,processOwned,capacityComplete:false,usedBytes:null,limitBytes:null,freeBytes:null},
   participation:{code:'CONFIGURED',configured:true,walletPublisherConfigured:true,stopped:false,entries:'0',unknownEntries:'0'}}}}
 }});
 let check=startSelfRead(c);
 check.request.resolve(observer('production',false));await check.done;
 assertStates('已连接','结果未确定。');
 check=startSelfRead(c);
 check.request.resolve(observer('isolated-lifecycle-fixture',true));await check.done;
 assertStates('已连接','隔离节点运行中');

 const revoke=c.$('revoke').emit('click');
 c.take('/api/revoke').resolve({revoked:true});await revoke;
 assertStates('未连接','尚未读取');
});

const partID = 'a'.repeat(32);
const partBinding = {bytes:'412',sha3_512:'b'.repeat(128),sha512:'c'.repeat(128)};
const abciHash = '0x' + 'd'.repeat(64);
const nativeHash = '0x' + 'e'.repeat(64);
const partCapabilities = {prepare:true,read:true,review:true,cancel:true,reconcile:true,submit:false,revoke:true,list:true};
const partResponse = (entry, extra={}) => ({
 version:'YNX-NETWORK-LOCAL-IPC/v1',code:'OK',peer:{uid:501,nativeIPCVerified:true,browserIdentityVerified:false},
 result:{payload:{code:'OK',walletApproval:false,authority:false,capabilities:partCapabilities,
  ...(entry===undefined?{entries:[]}:{entry}),...extra}},
});
function partObservation(status='committed') {
 return {
  id:partID,state:status==='committed'?'RPC_REPORTED_COMMITTED':'RPC_REPORTED_REJECTED',
  intent:{actionKind:'stake_delegate',request:{requestId:'original-local-id',action:'delegate'}},
  binding:{...partBinding},createdAt:'2026-11-08T00:58:00Z',updatedAt:'2026-11-08T01:00:00Z',
  publishAttemptedAt:'2026-11-08T00:59:00Z',
  walletResult:{operationId:partID,intent:{...partBinding},state:'submitted',nativeHash},
  observation:{status,source:'comet-rpc',independentFinality:false,executionHeight:'16',abciHash,nativeHash,
   wireBinding:{...partBinding},effectsBinding:{...partBinding}},
 };
}
async function participationProofClient() {
 const {c}=await connected();
 const calls=[];
 let getResult=()=>partResponse(partObservation());
 c.window.NetworkNative={available:true,ready:true,async request(op,payload){
  calls.push({op,payload});
  if(op==='participation_list')return partResponse();
  if(op==='participation_get'||op==='participation_reconcile')return getResult();
  throw Error('unexpected Native request '+op);
 }};
 await c.window.NetworkOperations.refresh('part');
 c.window.NetworkUI.navigate('participation');
 return {c,calls,setResult:fn=>{getResult=fn},async get(){
  c.$('native-part-id').value=partID;
  c.$('native-part-get-form').emit('submit');
  await settle();
 }};
}

test('selected original participation result opens proof with the reported ABCI hash only',async()=>{
 const p=await participationProofClient(),{c}=p;
 await p.get();
 const open=c.$('native-part-open-proof');
 assert.ok(open,'participation details have a manual proof entry');
 assert.equal(open.hidden,false);
 assert.equal(open.disabled,false);
 const requestCount=c.requests.length,nativeCount=p.calls.length;
 open.click();
 assert.equal(c.$('screen-title').textContent,'交易查证');
 assert.equal(c.$('tx-id').value,abciHash);
 assert.notEqual(c.$('tx-id').value,nativeHash);
 assert.equal(c.$('level-tag').textContent,'尚未查询');
 assert.equal(c.$('evidence-meta').hidden,true);
 assert.equal(c.$('return-to-block').hidden,true);
 assert.equal(c.requests.length,requestCount,'navigation sends no proof HTTP request');
 assert.equal(p.calls.length,nativeCount,'navigation sends no Native request');
 assert.equal(c.$('native-part-entry-id').textContent,partID);
});

test('participation proof entry accepts an original rejected execution report without claiming proof',async()=>{
 const p=await participationProofClient(),{c}=p;
 p.setResult(()=>partResponse(partObservation('rejected')));
 await p.get();
 const open=c.$('native-part-open-proof');
 assert.equal(open.disabled,false);
 assert.match(c.$('native-part-entry-state').textContent,/尚未独立验证/);
 open.click();
 assert.equal(c.$('tx-id').value,abciHash);
 assert.equal(c.$('level-tag').textContent,'尚未查询');
 assert.equal(c.requests.filter(r=>r.path==='/api/client-receipt'||r.path==='/api/verify').length,0);
});

test('participation proof entry refuses missing or conflicting original evidence',async t=>{
 const cases=[
  ['UNKNOWN', e=>{e.state='UNKNOWN'}],
  ['mismatched original id', e=>{e.id='b'.repeat(32)}],
  ['mismatched Wallet id', e=>{e.walletResult.operationId='b'.repeat(32)}],
  ['mismatched Wallet intent', e=>{e.walletResult.intent.sha512='x'.repeat(128)}],
  ['mismatched native hash', e=>{e.observation.nativeHash=abciHash}],
  ['missing ABCI hash', e=>{delete e.observation.abciHash}],
  ['invalid ABCI hash', e=>{e.observation.abciHash='0xnot-a-hash'}],
  ['noncanonical height', e=>{e.observation.executionHeight='0016'}],
  ['unknown source', e=>{e.observation.source='wallet'}],
  ['conflicting reported result', e=>{e.observation.status='rejected'}],
  ['unexpected finality flag', e=>{e.observation.independentFinality=true}],
  ['mismatched typed action', e=>{e.intent.actionKind='stake_unbond'}],
  ['non-OK response', ()=>{}, {code:'UNAVAILABLE'}],
  ['authority-bearing response', ()=>{}, {authority:true}],
 ];
 for(const [label,alter,extra] of cases)await t.test(label,async()=>{
  const p=await participationProofClient(),{c}=p,entry=partObservation();
  alter(entry);p.setResult(()=>partResponse(entry,extra));
  await p.get();
  const open=c.$('native-part-open-proof'),before=c.$('tx-id').value;
  assert.equal(open.hidden,true);
  assert.equal(open.disabled,true);
  open.emit('click');
  assert.equal(c.$('tx-id').value,before);
  assert.equal(c.$('screen-title').textContent,'质押与治理');
  if(label==='UNKNOWN')assert.match(c.$('native-part-entry-state').textContent,/结果未确定/);
 });
});

test('participation proof entry refuses a rewritten selected original on reconcile',async()=>{
 const p=await participationProofClient(),{c}=p;
 const original=partObservation();
 original.state='UNKNOWN';
 delete original.observation;
 p.setResult(()=>partResponse(original));
 await p.get();
 assert.equal(c.$('native-part-open-proof').hidden,true);
 const changed=partObservation();
 changed.binding.sha512='f'.repeat(128);
 changed.walletResult.intent.sha512=changed.binding.sha512;
 p.setResult(()=>partResponse(changed));
 c.$('native-part-reconcile').emit('click');
 await settle();
 assert.equal(p.calls.filter(r=>r.op==='participation_reconcile').length,1);
 assert.equal(p.calls.filter(r=>r.op==='participation_submit').length,0);
 assert.equal(c.$('native-part-open-proof').hidden,true);
 // Freshly selecting the retained same UNKNOWN and receiving its genuine
 // bound outcome can offer proof navigation without another publish.
 p.setResult(()=>partResponse(original));
 await p.get();
 p.setResult(()=>partResponse(partObservation()));
 c.$('native-part-reconcile').emit('click');
 await settle();
 assert.equal(c.$('native-part-open-proof').disabled,false);
 assert.equal(p.calls.filter(r=>r.op==='participation_reconcile').length,2);
 assert.equal(p.calls.filter(r=>r.op==='participation_submit').length,0);
});

test('participation proof entry rejects late readback and expired or revoked sessions',async t=>{
 await t.test('late readback after editing selected id',async()=>{
  const p=await participationProofClient(),{c}=p;
  let deliver;
  p.setResult(()=>new Promise(resolve=>{deliver=resolve}));
  await p.get();
  c.$('native-part-id').value='f'.repeat(32);
  c.$('native-part-id').emit('input');
  c.$('native-part-id').value=partID;
  c.$('native-part-id').emit('input');
  deliver(partResponse(partObservation()));
  await settle();
  const open=c.$('native-part-open-proof');
  assert.equal(open.hidden,true);
  open.emit('click');
  assert.equal(c.$('screen-title').textContent,'质押与治理');
 });
 await t.test('expired ticket before expiry timer fires',async()=>{
  const p=await participationProofClient(),{c}=p;
  await p.get();
  const open=c.$('native-part-open-proof');
  assert.equal(open.disabled,false);
  c.storage.set('ynxNetworkTicketExpires',new Date(startTime+1000).toISOString());
  c.advance(1500);
  const before=c.$('tx-id').value;
  open.emit('click');
  assert.equal(c.$('tx-id').value,before);
  assert.equal(c.$('screen-title').textContent,'质押与治理');
 });
 await t.test('late original reply after revocation',async()=>{
  const p=await participationProofClient(),{c}=p;
  let deliver;
  p.setResult(()=>new Promise(resolve=>{deliver=resolve}));
  await p.get();
  const revoke=c.$('revoke').emit('click');
  c.take('/api/revoke').resolve({revoked:true});
  await revoke;
  deliver(partResponse(partObservation()));
  await settle();
  assert.equal(c.$('native-part-open-proof').hidden,true);
  c.$('native-part-open-proof').emit('click');
  assert.equal(c.$('screen-title').textContent,'质押与治理');
 });
 await t.test('replaced Native bridge',async()=>{
  const p=await participationProofClient(),{c}=p;
  await p.get();
  assert.equal(c.$('native-part-open-proof').disabled,false);
  c.window.NetworkNative={...c.window.NetworkNative};
  c.$('native-part-open-proof').emit('click');
  assert.equal(c.$('screen-title').textContent,'质押与治理');
 });
});
