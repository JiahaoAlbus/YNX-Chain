import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {htmlIDs,record} from './test-support.mjs';
function shell({throwPost=false,clipboard}={}){
 const elements=new Map(),events=new Map(),sent=[];let locale='zh-Hans',subscription;
 function element(){return {dataset:{},parentElement:{classList:{toggle(){}}},style:{},hidden:false,disabled:false,textContent:'',value:'',children:[],handlers:new Map(),dispatched:[],clicks:0,classList:{toggle(){},add(){}},setAttribute(){},removeAttribute(){},addEventListener(type,fn){this.handlers.set(type,fn)},dispatchEvent(event){this.dispatched.push(event.type);this.handlers.get(event.type)?.(event)},click(){if(!this.disabled){this.clicks++;this.handlers.get('click')?.()}},querySelector(){return element()},replaceChildren(...children){this.children=children},append(...children){this.children.push(...children)},focus(){},scrollIntoView(){}};}
 for(const id of htmlIDs)elements.set(id,element());
 const $=id=>elements.get(id),window={matchMedia:()=>({matches:false,addEventListener(){}}),addEventListener:(type,fn)=>events.set(type,fn),scrollTo(){},NetworkOverview:{project:()=>({})},webkit:{messageHandlers:{networkExport:{postMessage(value){if(throwPost)throw Error('bridge unavailable');sent.push(value)}}}},NetworkI18n:{get locale(){return locale},t:(key,params)=>{const text=String(key).replace(/\{(\w+)\}/g,(_,name)=>String(params?.[name]??'{'+name+'}'));return locale==='zh-Hans'?text:'ar:'+text},subscribe:fn=>{subscription=fn},setLocale:value=>{locale=value;subscription()}}};
 runInNewContext(readFileSync(new URL('./shell.js',import.meta.url),'utf8'),{window,document:{getElementById:$,querySelector:()=>element(),querySelectorAll:()=>[],createElement:()=>element(),documentElement:{dataset:{}}},location:{hash:'#overview',origin:'http://127.0.0.1:1234'},history:{replaceState(){}},localStorage:{getItem(){},setItem(){}},navigator:{clipboard},Intl,Date,Event,BigInt,structuredClone,setTimeout,URL,Blob});
 return {$,window,sent,click:id=>$(id).handlers.get('click')(),event:detail=>events.get('network:export-result')({detail}),pair:()=>window.NetworkUI.receive('status',{paired:true}),receipt:r=>window.NetworkUI.receive('receipt',{record:r})};
}
const buttons=['export-receipt','settings-export','account-export'];
test('transaction proof notices stay on the verification page even when results arrive late',()=>{
 const s=shell();s.window.NetworkUI.navigate('verify');
 s.window.NetworkUI.receive('notice',{key:'当前证明来源不接受此查询方式。请联系来源提供方，或导入匹配的原始证明。',scope:'verify'});
 assert.equal(s.$('shell-notice').hidden,false);
 s.window.NetworkUI.navigate('node');assert.equal(s.$('shell-notice').hidden,true);
 s.window.NetworkUI.receive('notice',{key:'证明来源返回 HTTP 错误。请稍后重新查询。',scope:'verify'});
 assert.equal(s.$('shell-notice').hidden,true);
 s.window.NetworkI18n.setLocale('en');assert.equal(s.$('shell-notice').hidden,true);
 s.window.NetworkUI.navigate('verify');assert.equal(s.$('shell-notice').hidden,false);
 assert.equal(s.$('shell-notice').textContent,s.window.NetworkI18n.t('证明来源返回 HTTP 错误。请稍后重新查询。'));
 s.window.NetworkUI.receive('reset');assert.equal(s.$('shell-notice').hidden,true);
 s.window.NetworkI18n.setLocale('zh-Hans');s.window.NetworkUI.navigate('node');s.window.NetworkUI.navigate('verify');
 assert.equal(s.$('shell-notice').hidden,true);
});
test('late clipboard reads cannot overwrite a newer transaction or a newer paste',async()=>{
 const pending=[];const s=shell({clipboard:{readText:()=>new Promise((resolve,reject)=>pending.push({resolve,reject}))}});s.window.NetworkUI.navigate('verify');
 const old=s.click('paste-tx');s.$('tx-id').value='0x'+'b'.repeat(64);s.$('tx-id').dispatchEvent(new Event('input'));
 pending[0].resolve('0x'+'a'.repeat(64));await old;assert.equal(s.$('tx-id').value,'0x'+'b'.repeat(64));
 const first=s.click('paste-tx'),second=s.click('paste-tx');pending[2].resolve(' 0x'+'c'.repeat(64)+' ');await second;pending[1].resolve('0x'+'a'.repeat(64));await first;
 assert.equal(s.$('tx-id').value,'0x'+'c'.repeat(64));assert.equal(s.$('tx-id').dispatched.filter(type=>type==='input').length,2);
});
test('late clipboard failures or values do not affect a different page or reset session',async()=>{
 const pending=[];const s=shell({clipboard:{readText:()=>new Promise((resolve,reject)=>pending.push({resolve,reject}))}});s.window.NetworkUI.navigate('verify');
 const old=s.click('paste-tx'),before=s.$('shell-notice').textContent;s.window.NetworkUI.navigate('history');s.window.NetworkUI.navigate('verify');pending[0].reject(Error('denied'));await old;
 assert.equal(s.$('shell-notice').textContent,before);assert.equal(s.$('tx-id').value,'');
 const reset=s.click('paste-tx');s.window.NetworkUI.receive('reset');pending[1].resolve('0x'+'a'.repeat(64));await reset;assert.equal(s.$('tx-id').value,'');
});
test('current clipboard results validate the hash and explain a failed read',async()=>{
 const s=shell({clipboard:{readText:async()=>'<not a hash>'}});s.window.NetworkUI.navigate('verify');await s.click('paste-tx');assert.equal(s.$('tx-id').value,'');assert.match(s.$('shell-notice').textContent,/没有完整交易哈希/);
 const denied=shell({clipboard:{readText:async()=>{throw Error('denied')}}});denied.window.NetworkUI.navigate('verify');await denied.click('paste-tx');assert.match(denied.$('shell-notice').textContent,/手动粘贴/);
});
test('opening history reads observations once per entry only after pairing',()=>{
 const s=shell();let reads=0;s.window.NetworkClient={onHistoryOpen(){reads++;}};
 s.window.NetworkUI.navigate('history');assert.equal(reads,0);
 s.pair();assert.equal(reads,1);
 s.window.NetworkUI.navigate('history');assert.equal(reads,1);
 s.window.NetworkUI.navigate('overview');s.window.NetworkUI.navigate('history');assert.equal(reads,2);
 s.window.NetworkUI.receive('reset');s.window.NetworkUI.navigate('overview');s.window.NetworkUI.navigate('history');assert.equal(reads,2);
});
function disabled(s,value){for(const id of buttons)assert.equal(s.$(id).disabled,value,id)}
test('native export stays single and pending across routes, receipt replacement and language switches',()=>{
 const s=shell();s.pair();const original=record();s.receipt(original);disabled(s,false);s.click(buttons[0]);disabled(s,true);assert.equal(s.sent.length,1);assert.match(s.$('shell-notice').textContent,/请选择/);
 s.event({status:'writing',code:'EXPORT_WRITING'});assert.match(s.$('shell-notice').textContent,/正在保存/);s.window.NetworkUI.navigate('history');s.receipt(record(undefined,'RPC_ONLY'));s.window.NetworkI18n.setLocale('ar');disabled(s,true);assert.match(s.$('shell-notice').textContent,/^ar:/);
 for(const id of buttons)s.click(id);assert.equal(s.sent.length,1);assert.equal(s.sent[0].record.receiptId,original.receiptId);
 s.event({status:'failed',code:'EXPORT_BUSY'});disabled(s,true);s.event({status:'saved',code:'EXPORT_SAVED'});disabled(s,false);assert.match(s.$('shell-notice').textContent,/回执已保存/);
});
test('cancel, failed bridge and uncertain durability never claim saved or retry automatically',()=>{
 const s=shell();s.pair();s.receipt(record());s.click(buttons[0]);s.event({status:'cancelled'});disabled(s,false);assert.match(s.$('shell-notice').textContent,/已取消/);
 s.click(buttons[0]);s.event({status:'unknown',code:'EXPORT_DURABILITY_UNKNOWN'});disabled(s,false);assert.match(s.$('shell-notice').textContent,/未确定/);assert.equal(s.sent.length,2);
 const failed=shell({throwPost:true});failed.pair();failed.receipt(record());failed.click(buttons[0]);disabled(failed,false);assert.match(failed.$('shell-notice').textContent,/失败/);
});
test('session reset clears receipt authority while original export completion is still reportable',()=>{
 const s=shell();s.pair();s.receipt(record());s.click(buttons[0]);s.window.NetworkUI.receive('reset');s.event({status:'saved'});disabled(s,true);for(const id of buttons)s.click(id);assert.equal(s.sent.length,1);s.event({status:'cancelled'});assert.match(s.$('shell-notice').textContent,/已保存/);
});

test('old native operation completion releases activity without calling the current receipt saved',()=>{
 const s=shell();s.pair();s.receipt(record());s.click(buttons[0]);s.event({status:'failed',code:'EXPORT_BUSY'});disabled(s,true);s.event({status:'idle',code:'EXPORT_PRIOR_FINISHED'});disabled(s,false);assert.match(s.$('shell-notice').textContent,/先前导出/);assert.doesNotMatch(s.$('shell-notice').textContent,/回执已保存/);assert.equal(s.sent.length,1);
});

test('actual local module states clear on session reset and never fill absent counters with zero',()=>{
 const s=shell();s.pair();s.window.NetworkOverview.project=()=>({native:{activity:{node:{code:'UNSUPPORTED',capacityComplete:false,usedBytes:null},participation:{code:'REVOKED',entries:'3',unknownEntries:'1'},resource:{code:'DISABLED',state:'stopped',verifiedJobs:'0',verifiedBytes:'0',activeWorkers:'0'}}}});s.window.NetworkUI.receive('native',{});
 assert.match(s.$('participation-state').textContent,/已撤销/);assert.equal(s.$('participation-entry-count').textContent,'3');assert.equal(s.$('participation-unknown-count').textContent,'1');assert.equal(s.$('resource-verified-jobs').textContent,'0');assert.equal(s.$('local-node-bytes').textContent,'—');
 s.window.NetworkOverview.project=()=>({});s.window.NetworkUI.receive('reset');assert.equal(s.$('participation-entry-count').textContent,'—');assert.equal(s.$('resource-verified-jobs').textContent,'—');assert.equal(s.$('resource-code').textContent,'—');assert.equal(s.$('resource-state').textContent,'尚未读取');
});

test('resource Source readiness renders, localizes and clears without retaining a grant',()=>{
 const s=shell();s.pair();let source={code:'NOT_ADMITTED',cleanupPending:false};s.window.NetworkOverview.project=()=>({native:{activity:{resource:{code:'DISABLED',state:'disabled',activeWorkers:'0',verifiedJobs:'0',verifiedBytes:'0',source}}}});
 s.window.NetworkUI.receive('native',{});assert.equal(s.$('resource-source-state').textContent,'授权来源未就绪');source={code:'CURRENT',cleanupPending:false};s.window.NetworkUI.receive('native',{});assert.equal(s.$('resource-source-state').textContent,'授权来源可用');
 s.window.NetworkI18n.setLocale('ar');assert.match(s.$('resource-source-state').textContent,/^ar:/);source={code:'RETIRED',cleanupPending:true};s.window.NetworkUI.receive('native',{});assert.match(s.$('resource-source-state').textContent,/正在释放/);
 s.window.NetworkOverview.project=()=>({});s.window.NetworkUI.receive('reset');assert.match(s.$('resource-source-state').textContent,/尚未读取/);assert.equal(s.sent.length,0);
});

test('readable service status shell uses words for activity codes and keeps original helper self-status in details',()=>{
 const s=shell();s.window.NetworkOperations={statusKey:code=>({UNSUPPORTED:'当前版本不支持此操作。',NOT_SUPPLIED:'当前接口未提供',DISABLED:'已关闭'})[code]||'不可用',rerenderLocale(){}};
 const actual={native:{code:'OK',peer:{nativeIPCVerified:true}}};s.window.NetworkOverview.project=()=>({native:{activity:{node:{code:'UNSUPPORTED'},participation:{code:'NOT_SUPPLIED'},resource:{code:'DISABLED',state:'disabled'}}}});
 s.window.NetworkUI.receive('native',actual);
 assert.equal(s.$('local-node-code').textContent,'当前版本不支持此操作。');assert.equal(s.$('participation-code').textContent,'当前接口未提供');assert.equal(s.$('resource-code').textContent,'已关闭');
 assert.equal(s.$('participation-status-original').textContent,JSON.stringify(actual,null,2));assert.equal(s.$('resource-status-original').textContent,JSON.stringify(actual,null,2));
 s.window.NetworkI18n.setLocale('ar');assert.match(s.$('resource-code').textContent,/^ar:/);
});

test('block detail clears when a new loading, failed or changed report loses its binding',()=>{
 const s=shell();s.pair();let model={recentBlocks:[{height:'12',hash:'a'.repeat(64),parentHash:'b'.repeat(64),time:'2026-11-01T10:00:00Z',validator:'v',transactionCount:null}]};s.window.NetworkOverview.project=()=>model;s.window.NetworkUI.receive('node',{});
 s.$('latest-block-rows').children[0].children[5].children[0].handlers.get('click')();assert.equal(s.$('block-detail-panel').open,true);assert.equal(s.$('block-detail-height').textContent,'12');
 model={};s.window.NetworkUI.receive('node',null);assert.equal(s.$('block-detail-panel').open,false);for(const key of ['height','hash','parent','time','validator','transactions'])assert.equal(s.$('block-detail-'+key).textContent,'—');
});

test('owned node log UI keeps literal text, unknown sync and clears on reset',()=>{
 const s=shell();let model={native:{activity:{node:{code:'UNSUPPORTED',diagnostics:{logs:{code:'INCOMPLETE',stdout:{text:'<script>synced=true</script>\n'},stderr:null},recovery:{priorEffectUnknown:true,processOwned:false}}}}}};s.window.NetworkOverview.project=()=>model;s.window.NetworkUI.receive('native',{});assert.equal(s.$('local-node-stdout').textContent,'<script>synced=true</script>\n');assert.equal(s.$('local-node-stderr').textContent,'—');assert.equal(s.$('local-node-sync').textContent,'当前接口未提供');assert.match(s.$('local-node-recovery').textContent,/未确定/);model={};s.window.NetworkUI.receive('reset');assert.equal(s.$('local-node-stdout').textContent,'—');assert.equal(s.$('local-node-sync').textContent,'尚未读取');
});

test('node recovery does not present missing observations as idle',()=>{
 const s=shell();let model={};s.window.NetworkOverview.project=()=>model;
 s.window.NetworkUI.receive('reset');assert.equal(s.$('local-node-recovery').textContent,'尚未读取');
 model={native:{activity:{node:{code:'UNSUPPORTED'}}}};s.window.NetworkUI.receive('native',{});assert.equal(s.$('local-node-recovery').textContent,'不可用');
 model.native.activity.node.diagnostics={recovery:{code:'IDLE',processOwned:false,priorEffectUnknown:false}};s.window.NetworkUI.receive('native',{});assert.equal(s.$('local-node-recovery').textContent,'无运行任务');
 model.native.activity.node.diagnostics.recovery={code:'RECONCILING',processOwned:false,priorEffectUnknown:true};s.window.NetworkUI.receive('native',{});assert.equal(s.$('local-node-recovery').textContent,'结果未确定。');
});

test('mobile voting power leaves room for validators beyond the first four',()=>{
 const s=shell();s.pair();const distribution=[20,20,20,20,20].map((share,i)=>({address:'validator'+i,moniker:'validator'+i,shareBps:share*100}));
 s.window.NetworkOverview.project=()=>({validators:{items:distribution,distribution,count:'5'}});s.window.NetworkUI.receive('node',{});
 const [strip,legend]=s.$('validator-mobile').children;assert.equal(strip.children.length,5);assert.deepEqual(strip.children.map(x=>x.style.flexGrow),['2000','2000','2000','2000','2000']);assert.match(legend.children[4].textContent,/其他验证者及舍入差额 20%/);
 s.window.NetworkI18n.setLocale('ar');assert.match(s.$('validator-mobile').children[1].children[4].textContent,/^ar:/);
});

test('owned synchronization shell passes only the gated local node projection to the shared read-only renderer and clears on reset',()=>{
 const s=shell(),draws=[];let model={};s.window.NetworkOperations={showSynchronization:(value,context,empty)=>draws.push({value,context,empty}),rerenderLocale(){},nodeRunStatus:()=> '尚未安装'};s.window.NetworkOverview.project=()=>model;
 const sync={code:'NOT_SUPPLIED',localHeight:null,targetHeight:null,catchingUp:null},localNode={stage:'not_installed',mode:'production',processOwned:false,diagnostics:{synchronization:sync,logs:{stdout:{text:'synced=true'},stderr:null},recovery:{}}};model={native:{activity:{node:localNode}}};s.window.NetworkUI.receive('native',{});assert.strictEqual(draws.at(-1).value,sync);assert.strictEqual(draws.at(-1).context,localNode);assert.equal(s.$('managed-node-state').textContent,'尚未安装');
 model={status:{height:'999',catchingUp:false},synchronization:{code:'ISOLATED_PROCESS_REPORTED',localHeight:'999'}};s.window.NetworkUI.receive('node',{});assert.equal(draws.at(-1).value,undefined);assert.equal(draws.at(-1).context,undefined);model={};s.window.NetworkUI.receive('reset');assert.equal(draws.at(-1).empty,'尚未读取');assert.equal(draws.at(-1).value,undefined);assert.equal(s.sent.length,0);
});

test('shell uses ownership-aware node status and does not report an unowned running process absent',()=>{
 const s=shell();let observed;
 s.window.NetworkOperations={nodeRunStatus:node=>{observed=node;return '结果未确定。';},rerenderLocale(){}};
 const node={stage:'running',mode:'production',processOwned:false,diagnostics:{recovery:{code:'IDLE',processOwned:false,priorEffectUnknown:false}}};
 s.window.NetworkOverview.project=()=>({native:{activity:{node}}});s.window.NetworkUI.receive('native',{});
 assert.strictEqual(observed,node);assert.equal(s.$('managed-node-state').textContent,'结果未确定。');assert.equal(s.$('local-node-recovery').textContent,'结果未确定。');
});

function blockFlowModel(){const observedAt=new Date().toISOString();return {source:'https://public-test.invalid',receivedAt:observedAt,recentBlocks:[{height:'12',hash:'a'.repeat(64),parentHash:'b'.repeat(64),time:'2026-11-01T10:00:00Z',source:'https://public-test.invalid/blocks/12',observedAt,validator:'v',transactionCount:'3'},{height:'11',hash:'b'.repeat(64),time:'2026-11-01T09:59:59Z',source:'https://public-test.invalid/blocks/11',observedAt,transactionCount:null}],recentTransactions:[{hash:'0x'+'c'.repeat(64),height:'12',blockHash:'a'.repeat(64),time:'2026-11-01T10:00:00Z'},{hash:'0x'+'d'.repeat(64),height:'11',blockHash:'b'.repeat(64),time:'2026-11-01T09:59:59Z'}]};}
test('missing or invalid report time never claims the data is fresh',()=>{
 const s=shell();s.pair();let model=blockFlowModel();s.window.NetworkOverview.project=()=>model;
 for(const value of [null,'invalid']){model.receivedAt=value;s.window.NetworkUI.receive('node',{});assert.match(s.$('network-data-status').textContent,/无法确认数据新鲜度/);assert.match(s.$('recent-transactions-state').textContent,/无法确认数据新鲜度/);s.$('latest-block-rows').children[0].children[5].children[0].click();assert.match(s.$('block-detail-state').textContent,/无法确认数据新鲜度/);}
 model.receivedAt=new Date().toISOString();s.window.NetworkUI.receive('node',{});assert.match(s.$('network-data-status').textContent,/RPC 数据已更新/);assert.match(s.$('block-detail-state').textContent,/尚非独立证明/);
 s.window.NetworkI18n.setLocale('ar');model.receivedAt=null;s.window.NetworkUI.receive('node',{});assert.match(s.$('network-data-status').textContent,/^ar:/);
});
test('block transaction navigation binds returned hashes and returns to the same report without new effects',()=>{
 const s=shell();s.pair();const model=blockFlowModel();s.window.NetworkOverview.project=()=>model;s.window.NetworkUI.receive('node',{});
 s.$('latest-block-rows').children[0].children[5].children[0].click();
 assert.equal(s.$('block-detail-source').textContent,model.recentBlocks[0].source);assert.notEqual(s.$('block-detail-observed').textContent,'—');
 const links=s.$('block-detail-tx-list').children;assert.equal(links.length,1);links[0].click();
 assert.equal(s.$('screen-title').textContent,'交易查证');assert.equal(s.$('tx-id').value,model.recentTransactions[0].hash);assert.deepEqual(s.$('tx-id').dispatched,['input']);assert.equal(s.$('lookup-button').clicks,1);
 assert.equal(s.$('return-to-block').hidden,false);s.click('return-to-block');assert.equal(s.$('screen-title').textContent,'网络总览');assert.equal(s.$('block-detail-panel').open,true);assert.equal(s.$('block-detail-hash').textContent,model.recentBlocks[0].hash);assert.equal(s.$('lookup-button').clicks,1);assert.equal(s.sent.length,0);
 s.window.NetworkI18n.setLocale('ar');assert.match(s.$('block-detail-tx-note').textContent,/^ar:/);assert.equal(s.$('block-detail-hash').textContent,model.recentBlocks[0].hash);
});
test('block transaction navigation clears missing, changed, expired and disconnected context without inventing empty transactions',()=>{
 const s=shell();s.pair();let model=blockFlowModel();s.window.NetworkOverview.project=()=>model;s.window.NetworkUI.receive('node',{});
 s.$('latest-block-rows').children[1].children[5].children[0].click();assert.match(s.$('block-detail-tx-note').textContent,/仅显示/);s.$('block-detail-tx-list').children[0].click();
 s.$('tx-id').value='0x'+'e'.repeat(64);s.$('tx-id').dispatchEvent(new Event('input'));assert.equal(s.$('return-to-block').hidden,true);
 model={...blockFlowModel(),receivedAt:new Date(Date.now()-60000).toISOString()};s.window.NetworkUI.receive('node',{});s.$('latest-block-rows').children[0].children[5].children[0].click();assert.match(s.$('block-detail-state').textContent,/过期/);
 model={recentBlocks:[{...blockFlowModel().recentBlocks[1],transactionCount:null}]};s.window.NetworkUI.receive('node',{});s.$('latest-block-rows').children[0].children[5].children[0].click();assert.equal(s.$('block-detail-tx-list').children.length,0);assert.match(s.$('block-detail-tx-note').textContent,/未提供/);assert.doesNotMatch(s.$('block-detail-tx-note').textContent,/没有交易/);
 model={};s.window.NetworkUI.receive('node',null);assert.equal(s.$('block-detail-panel').open,false);assert.equal(s.$('block-detail-source').textContent,'—');assert.equal(s.$('block-detail-observed').textContent,'—');assert.equal(s.$('block-detail-tx-list').children.length,0);assert.equal(s.$('return-to-block').hidden,true);
 s.window.NetworkUI.receive('reset');assert.equal(s.$('return-to-block').hidden,true);assert.equal(s.sent.length,0);
});
test('block transaction navigation refuses detached rows after same-height hash replacement and reset',()=>{
 const s=shell();s.pair();let model=blockFlowModel();s.window.NetworkOverview.project=()=>model;s.window.NetworkUI.receive('node',{});s.$('latest-block-rows').children[0].children[5].children[0].click();const old=s.$('block-detail-tx-list').children[0];old.click();assert.equal(s.$('return-to-block').hidden,false);
 model={...model,recentBlocks:[{...model.recentBlocks[0],hash:'e'.repeat(64)}]};s.window.NetworkUI.receive('node',{});assert.equal(s.$('return-to-block').hidden,true);assert.equal(s.$('block-detail-panel').open,false);old.click();assert.equal(s.$('lookup-button').clicks,1);
 model=blockFlowModel();s.window.NetworkUI.receive('node',{});s.window.NetworkUI.receive('reset');old.click();assert.equal(s.$('lookup-button').clicks,1);assert.equal(s.sent.length,0);
});
test('block transaction navigation copy covers twelve locales, literal hashes and Arabic RTL',()=>{
 const document={documentElement:{},readyState:'complete',querySelectorAll:()=>[],addEventListener(){}},window={document,localStorage:{getItem(){},setItem(){}}};runInNewContext(readFileSync(new URL('./i18n.js',import.meta.url),'utf8'),{window});
 const keys=['区块内交易','报告接收时间','返回区块详情','查证交易 {hash}','仅显示本次报告中可用的交易哈希。','此区块暂未提供可查证的交易哈希。'],hash='0x'+'Ab'.repeat(32);
 for(const locale of window.NetworkI18n.locales){window.NetworkI18n.setLocale(locale);assert.equal(document.documentElement.dir,locale==='ar'?'rtl':'ltr');for(const key of keys){const value=window.NetworkI18n.t(key,{hash});assert.equal(typeof value,'string');assert.equal(value.length>0,true);if(!['zh-Hans','zh-Hant','ja'].includes(locale))assert.doesNotMatch(value,/[\u3400-\u9fff]/u);if(key.includes('{hash}')){assert.equal(value.includes(hash),true);assert.equal(value.includes('{hash}'),false);}}}
});

test('recent transaction UI distinguishes sample bounds, partial, loading, failed, expired and disconnected reports',()=>{
 const s=shell();assert.match(s.$('recent-transactions-state').textContent,/连接本机/);assert.equal(s.$('recent-transactions-source').textContent,'—');s.pair();let model={...blockFlowModel(),transactionSample:{code:'PARTIAL',fromHeight:'11',toHeight:'12',requestedBlocks:'2',acceptedBlocks:'2',returned:'2',truncated:true}};s.window.NetworkOverview.project=()=>model;const original={reports:{recentTransactions:{status:'reported',data:{code:'PARTIAL',classification:'RPC_ONLY',authority:false}}}};s.window.NetworkUI.receive('node',original);s.window.NetworkUI.receive('networkState','ready');
 assert.match(s.$('recent-transactions-state').textContent,/部分区块/);assert.equal(s.$('recent-transactions-source').textContent,model.source);assert.match(s.$('recent-transactions-range').textContent,/11–12/);assert.match(s.$('recent-transactions-limit').textContent,/2.*截断/);assert.equal(s.$('recent-transactions-original').textContent,JSON.stringify(original.reports.recentTransactions,null,2));const old=s.$('recent-transactions').children[0];
 s.window.NetworkUI.receive('networkState','loading');assert.match(s.$('recent-transactions-state').textContent,/正在读取/);assert.equal(s.$('recent-transactions').children.length,0);assert.equal(s.$('recent-transactions-source').textContent,'—');old.click();assert.equal(s.$('lookup-button').clicks,0);
 s.window.NetworkUI.receive('networkState','failed');assert.match(s.$('recent-transactions-state').textContent,/RPC 暂不可用/);assert.equal(s.$('recent-transactions-original').textContent,'—');
 model={...model,receivedAt:new Date(Date.now()-60000).toISOString()};s.window.NetworkUI.receive('networkState','ready');assert.match(s.$('recent-transactions-state').textContent,/过期/);assert.equal(s.$('recent-transactions').children.length,2);s.window.NetworkI18n.setLocale('ar');assert.match(s.$('recent-transactions-state').textContent,/^ar:/);
 model={};s.window.NetworkUI.receive('reset');assert.equal(s.$('recent-transactions').children.length,0);assert.equal(s.$('recent-transactions-source').textContent,'—');assert.equal(s.$('recent-transactions-observed').textContent,'—');assert.equal(s.$('recent-transactions-range').textContent,'ar:');assert.equal(s.sent.length,0);
});
test('recent transaction UI stale buttons cannot borrow a replacement block hash at the same height',()=>{
 const s=shell();s.pair();let model=blockFlowModel();s.window.NetworkOverview.project=()=>model;s.window.NetworkUI.receive('node',{});const old=s.$('recent-transactions').children[0];model={...model,recentBlocks:[{...model.recentBlocks[0],hash:'e'.repeat(64)}],recentTransactions:[{...model.recentTransactions[0],blockHash:'e'.repeat(64)}]};s.window.NetworkUI.receive('node',{});old.click();assert.equal(s.$('lookup-button').clicks,0);s.$('recent-transactions').children[0].click();assert.equal(s.$('lookup-button').clicks,1);assert.equal(s.$('tx-id').value,model.recentTransactions[0].hash);s.click('return-to-block');assert.equal(s.$('block-detail-hash').textContent,'e'.repeat(64));assert.equal(s.sent.length,0);
});
test('recent transaction and resource outcome copy is complete in twelve locales with literal parameters',()=>{
 const document={documentElement:{},readyState:'complete',querySelectorAll:()=>[],addEventListener(){}},window={document,localStorage:{getItem(){},setItem(){}}};runInNewContext(readFileSync(new URL('./i18n.js',import.meta.url),'utf8'),{window});const keys=['区块时间','部分区块或交易哈希暂不可用。','本次交易采样报告未通过检查。','采样摘要尚未提供；仅显示已取回的区块内交易哈希。','区块 {from}–{to} · 取回 {blocks}/{requested} · 显示 {count} 个交易哈希','本次仅显示 {count} 个交易哈希，列表已截断。','仅来自最近取回的区块样本，不代表全网交易或全网 TPS。','任务已达到资源限制。','任务超过允许执行时间。','操作系统资源限制不可用。','本地结果未通过核对。'],params={from:'9007199254740993',to:'9007199254740996',blocks:'4',requested:'4',count:'20'};
 for(const locale of window.NetworkI18n.locales){window.NetworkI18n.setLocale(locale);assert.equal(document.documentElement.dir,locale==='ar'?'rtl':'ltr');for(const key of keys){const value=window.NetworkI18n.t(key,params);assert.equal(typeof value,'string');assert.equal(value.length>0,true);if(!['zh-Hans','zh-Hant','ja'].includes(locale))assert.doesNotMatch(value,/[\u3400-\u9fff]/u);for(const name of [...key.matchAll(/\{(\w+)\}/g)].map(m=>m[1]))assert.equal(value.includes(params[name]),true);assert.equal(/\{\w+\}/.test(value),false);}}
});
test('historical selection only fills the transaction for a paired history session',()=>{
 const s=shell(),hash='0x'+'a'.repeat(64);s.window.NetworkUI.navigate('history');s.window.NetworkUI.receive('historicalProof',hash);assert.equal(s.$('tx-id').value,'');
 s.pair();s.window.NetworkUI.receive('historicalProof','bad');assert.equal(s.$('tx-id').value,'');s.window.NetworkUI.receive('historicalProof',hash);assert.equal(s.$('tx-id').value,hash);assert.deepEqual(s.$('tx-id').dispatched,['input']);assert.equal(s.$('lookup-button').clicks,0);
 s.$('tx-id').value='';s.window.NetworkUI.receive('historicalProof',hash);assert.equal(s.$('tx-id').value,'');s.window.NetworkUI.navigate('history');s.window.NetworkUI.receive('reset');s.window.NetworkUI.receive('historicalProof',hash);assert.equal(s.$('tx-id').value,'');
});
