/* Independent client shell. UI preferences never carry service authority. */
(() => {
 'use strict';
 const $ = id => document.getElementById(id), I = window.NetworkI18n;
 const t = (key,params) => I ? I.t(key,params) : key;
 const routes = Object.freeze({overview:'网络总览',verify:'交易查证',history:'核验历史',node:'我的节点',participation:'质押与治理',contribution:'资源贡献',settings:'设置',account:'我的'});
 let activeRoute='overview', status=null, nodes=null, native=null, exported=null, theme='light', lastNotice=null, exportBusy=false, networkPhase='idle', selectedBlockHash=null, returnContext=null, validatorPage=0, pasteGeneration=0;
 const media=window.matchMedia('(prefers-color-scheme: dark)');
 function put(id,key,params){const el=$(id);if(!el)return;el.removeAttribute('data-i18n');el.textContent=t(key,params);}
 function raw(id,value){const el=$(id);if(!el)return;el.removeAttribute('data-i18n');el.textContent=value===null||value===undefined?'—':String(value);}
 function serviceStatus(id,code){const key=window.NetworkOperations?.statusKey?.(code)||Object.assign(Object.create(null),{OK:'本机响应已收到。',UNSUPPORTED:'当前版本不支持此操作。',NOT_SUPPLIED:'当前接口未提供',UNAVAILABLE:'不可用',REVOKED:'已撤销本机参与会话。',CONFIGURED:'已装配，仍需 Wallet 批准。',DISABLED:'已关闭',CONTROLLED_SANDBOX:'本机隔离测试中。',UNKNOWN:'结果未确定。'})[code]||(code?'状态未识别，请查看原始报告。':'—');put(id,key);}
 function renderNotice(){const el=$('shell-notice');if(!lastNotice){el.hidden=true;return;}el.hidden=!!lastNotice.scope&&lastNotice.scope!==activeRoute;el.textContent=t(lastNotice.key,lastNotice.params);el.classList.toggle('error',lastNotice.error);}
 function say(key,error=false,params,scope){lastNotice={key,error,params,scope};renderNotice();}
 function short(value,n=6){if(!value)return '—';const s=String(value);return s.length>n*2+3?s.slice(0,n)+'…'+s.slice(-n):s;}
 function formatInteger(value){if(typeof value!=='string'||!/^\d+$/.test(value))return '—';try{return new Intl.NumberFormat(I.locale).format(BigInt(value));}catch{return value;}}
 function time(value){if(!value)return '—';const d=new Date(value);return Number.isFinite(d.getTime())?new Intl.DateTimeFormat(I.locale,{dateStyle:'short',timeStyle:'medium'}).format(d):'—';}
 function blockRows(model){
  const rows=model.recentBlocks||[],latest=model.latestBlock;
  if(!latest?.hash||rows.some(row=>row.height===latest.height))return rows;
  return [latest,...rows].slice(0,4);
 }
 const sameTx=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase().replace(/^0x/,'')===b.toLowerCase().replace(/^0x/,'');
 const observationID=(hash,height,blockHash)=>JSON.stringify([String(hash||'').toLowerCase().replace(/^0x/,''),height,String(blockHash||'').toLowerCase().replace(/^0x/,'')]);
 function focusedObservation(list){
  const active=document.activeElement;if(activeRoute!=='overview'||!active)return null;
  for(const row of list.children)if(row===active||row.contains?.(active))return row.dataset.observationId||null;
  return null;
 }
 function reportFreshness(model){
  const at=typeof model.receivedAt==='string'?Date.parse(model.receivedAt):NaN;if(!Number.isFinite(at))return 'unknown';
  const times=[at];
  for(const report of Object.values(model.reports||{}))if(report?.status==='reported'){
   const observed=typeof report.observedAt==='string'?Date.parse(report.observedAt):NaN;
   if(!Number.isFinite(observed))return 'unknown';times.push(observed);
  }
  for(const block of model.recentBlocks||[]){const observed=typeof block.observedAt==='string'?Date.parse(block.observedAt):NaN;if(!Number.isFinite(observed))return 'unknown';times.push(observed);}
  const now=Date.now();if(times.some(time=>time>now+5000))return 'future';
  return times.some(time=>now-time>45000)?'stale':'fresh';
 }
 function freshnessKey(model){const freshness=reportFreshness(model);return freshness==='unknown'?'网络报告时间不可用，无法确认数据新鲜度。':freshness==='future'?'网络报告时间超前，请检查设备时钟。':freshness==='stale'?'网络报告已过期，请刷新。':null;}
 function refreshNotice(model){const freshness=freshnessKey(model);return t(networkPhase==='refreshing'?'正在刷新；继续显示上次报告及原时间。':'刷新未完成；继续显示上次报告及原时间。')+(freshness?' '+t(freshness):'');}
 function drawBlockDetail(model){
  const b=selectedBlockHash?blockRows(model).find(row=>sameTx(row.hash,selectedBlockHash)):null,list=$('block-detail-tx-list'),focused=focusedObservation(list);let restore=null;list.replaceChildren();
  if(!b){selectedBlockHash=null;$('block-detail-panel').open=false;for(const id of ['height','hash','parent','time','validator','transactions','source','observed'])raw('block-detail-'+id,null);raw('block-detail-state','');raw('block-detail-tx-note','');}
  else{
   for(const [id,value]of [['height',b.height],['hash',b.hash],['parent',b.parentHash],['time',b.time],['validator',b.validator],['transactions',b.transactionCount],['source',b.source||null],['observed',b.observedAt?time(b.observedAt):null]])raw('block-detail-'+id,value);
   put('block-detail-state',freshnessKey(model)||'RPC 来源报告，尚非独立证明。');
   const txs=(model.recentTransactions||[]).filter(tx=>tx.height===b.height&&sameTx(tx.blockHash,b.hash));
   for(const tx of txs){const button=document.createElement('button');button.type='button';button.className='text-button block-transaction';button.dataset.observationId=observationID(tx.hash,tx.height,tx.blockHash);button.textContent=tx.hash;button.setAttribute('dir','ltr');button.setAttribute('aria-label',t('查证交易 {hash}',{hash:tx.hash}));button.addEventListener('click',()=>lookupTransaction(tx,b.hash));list.append(button);if(focused===button.dataset.observationId)restore=button;}
   put('block-detail-tx-note',txs.length?'仅显示本次报告中可用的交易哈希。':b.transactionCount==='0'?'所取回区块中没有交易。':'此区块暂未提供可查证的交易哈希。');
  }
  if(returnContext&&!blockRows(model).some(row=>sameTx(row.hash,returnContext.blockHash)))returnContext=null;
  $('return-to-block').hidden=!returnContext;
  restore?.focus({preventScroll:true});
 }
 function openBlock(hash){
  const model=window.NetworkOverview.project(nodes,native);if(status?.paired!==true||!blockRows(model).some(row=>sameTx(row.hash,hash)))return false;
  selectedBlockHash=hash;drawBlockDetail(model);$('block-detail-panel').open=true;$('block-detail-panel').scrollIntoView?.({block:'nearest'});return true;
 }
 function lookupTransaction(tx,blockHash){
  const model=window.NetworkOverview.project(nodes,native),binding=blockRows(model).find(b=>sameTx(b.hash,blockHash)&&b.height===tx.height);if(status?.paired!==true||['loading','failed'].includes(networkPhase)||!binding||!(model.recentTransactions||[]).some(row=>row.height===tx.height&&sameTx(row.blockHash,blockHash)&&sameTx(row.hash,tx.hash)&&row.time===tx.time&&row.source===tx.source&&row.observedAt===tx.observedAt))return;
  returnContext={blockHash:binding.hash,txHash:tx.hash};$('return-to-block').hidden=false;navigate('verify',true);$('tx-id').value=tx.hash;$('tx-id').dispatchEvent(new Event('input',{bubbles:true}));$('lookup-button').click();
 }
 function lookupIndexedTransaction(tx,originalIndex){
  const model=window.NetworkOverview.project(nodes,native),index=model.transactionIndex;
  if(status?.paired!==true||['loading','failed'].includes(networkPhase)||model.recentTransactions?.length||!index||
     !originalIndex||index.endpoint!==originalIndex.endpoint||index.observedAt!==originalIndex.observedAt||index.bodySHA256!==originalIndex.bodySHA256||index.headHeight!==originalIndex.headHeight||
     !index.transactions.some(row=>sameTx(row.hash,tx.hash)&&row.height===tx.height&&sameTx(row.blockHash,tx.blockHash)&&row.time===tx.time&&row.source===tx.source&&row.observedAt===tx.observedAt))return;
  returnContext=null;$('return-to-block').hidden=true;navigate('verify',true);$('tx-id').value=tx.hash;$('tx-id').dispatchEvent(new Event('input',{bubbles:true}));$('lookup-button').click();
 }
 function openParticipationProof(hash){
  if(activeRoute!=='participation'||status?.paired!==true||typeof hash!=='string'||!/^0x[a-f0-9]{64}$/.test(hash))return;
  returnContext=null;$('return-to-block').hidden=true;
  navigate('verify',true);
  const input=$('tx-id');input.value=hash;input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();
 }
 function openHistoricalProof(hash){
  if(activeRoute!=='history'||status?.paired!==true||typeof hash!=='string'||!/^0x[a-f0-9]{64}$/.test(hash))return;
  returnContext=null;$('return-to-block').hidden=true;navigate('verify',true);
  const input=$('tx-id');input.value=hash;input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();
 }
 function drawRecentTransactions(model,paired,freshness){
  const visible=paired&&networkPhase!=='loading'&&networkPhase!=='failed',sample=model.transactionSample,index=model.transactionIndex;
  const indexVisible=visible&&!(model.recentTransactions?.length)&&!!index,useIndex=indexVisible&&index.transactions.length>0;
  const indexCode=model.reports?.transactionIndex?.code,indexError=visible&&sample?.code==='NOT_SUPPLIED'&&!index&&model.reports?.transactionIndex?.status==='unavailable'&&indexCode&&!['INDEX_NOT_REQUESTED','REPORT_NOT_SUPPLIED','RPC_REPORT_NOT_SUPPLIED'].includes(indexCode);
  const indexHTTP=model.reports?.transactionIndex?.upstreamHttpStatus;
  $('recent-index-error').hidden=!indexError;put('recent-index-error',indexCode==='INDEX_TIMEOUT'?'交易索引读取超时，请稍后刷新。':indexCode==='INDEX_OTHER_TRANSACTIONS'?'索引返回了当前版本无法展示的其他交易。':indexCode==='RPC_HTTP_ERROR'&&indexHTTP?'交易索引返回 HTTP {status}；请稍后刷新。':['INVALID_INDEX_REPORT','INVALID_REPORT_DATA','RPC_INVALID_JSON'].includes(indexCode)?'交易索引报告未通过检查。':'交易索引暂不可用，请稍后刷新。',{status:indexHTTP});
  put('recent-transactions-heading',indexVisible?'交易索引记录':'最近交易');
  const messages={REPORTED:'RPC 来源报告，尚非独立证明。',EMPTY:'所取回区块中没有交易。',PARTIAL:'部分区块或交易哈希暂不可用。',UNAVAILABLE:'RPC 暂不可用，请刷新重试。',NOT_SUPPLIED:'当前接口未提供',INVALID_REPORT:'本次交易采样报告未通过检查。'};
  put('recent-transactions-state',!paired?'连接本机后读取 Testnet 数据':networkPhase==='loading'?'正在读取测试网数据…':networkPhase==='failed'?'RPC 暂不可用，请刷新重试。':nodes&&freshness?freshness:model.reports?.recentTransactions?.code==='BIGINT_UNAVAILABLE'?'当前设备无法安全处理精确整数。':indexVisible?(useIndex?'RPC 索引返回的记录可能滞后；不代表当前状态或独立证明。':'RPC 索引本次未返回交易；不代表全网无交易。'):sample?messages[sample.code]||'本次交易采样报告未通过检查。':model.recentTransactions?.length?'采样摘要尚未提供；仅显示已取回的区块内交易哈希。':'当前 RPC 未提供可展示的交易列表。');
  if(visible&&nodes&&['refreshing','refresh-failed'].includes(networkPhase))raw('recent-transactions-state',refreshNotice(model));
  raw('recent-transactions-source',visible?(indexVisible?index.endpoint:model.source):null);raw('recent-transactions-observed',visible?(indexVisible?time(index.observedAt):model.receivedAt?time(model.receivedAt):null):null);
  put('recent-transactions-range',indexVisible?(useIndex?'索引返回 {count} 条 · 最高报告高度 {height} · 链头报告高度 {head}':''):visible&&sample&&sample.requestedBlocks!=='0'?'区块 {from}–{to} · 取回 {blocks}/{requested} · 显示 {count} 个交易哈希':'',useIndex?{count:formatInteger(String(index.transactions.length)),height:formatInteger(index.transactions[0].height),head:formatInteger(index.headHeight)}:sample?{from:formatInteger(sample.fromHeight),to:formatInteger(sample.toHeight),blocks:formatInteger(sample.acceptedBlocks),requested:formatInteger(sample.requestedBlocks),count:formatInteger(sample.returned)}:undefined);
  put('recent-transactions-limit',!useIndex&&visible&&sample?.truncated?'本次仅显示 {count} 个交易哈希，列表已截断。':'',{count:sample?formatInteger(sample.returned):'—'});
  put('recent-transactions-footnote',indexVisible?'索引记录仅供查证，未与最近区块逐项绑定。':'仅来自最近取回的区块样本，不代表全网交易或全网 TPS。');
  raw('recent-transactions-original',visible?(indexVisible?JSON.stringify(nodes.reports.transactionIndex,null,2):indexError?JSON.stringify({recentTransactions:nodes?.reports?.recentTransactions??null,transactionIndex:nodes?.reports?.transactionIndex??null},null,2):nodes?.reports?.recentTransactions?JSON.stringify(nodes.reports.recentTransactions,null,2):null):null);
  const list=$('recent-transactions'),focused=focusedObservation(list);let restore=null;list.replaceChildren();
  if(visible)for(const tx of useIndex?index.transactions:model.recentTransactions||[]){
   const row=document.createElement('button');row.type='button';row.className='recent-transaction-row';row.dataset.observationId=observationID(tx.hash,tx.height,tx.blockHash);row.setAttribute('aria-label',t('查证交易 {hash}',{hash:tx.hash})+' · '+t('高度')+' '+formatInteger(tx.height)+' · '+t('区块时间')+' '+time(tx.time));row.title=[tx.hash,tx.source,tx.observedAt].filter(Boolean).join('\n');
   for(const [name,value]of [['hash',short(tx.hash,12)],['height',formatInteger(tx.height)],['time',time(tx.time)],['action',t('交易查证')]]){const cell=document.createElement('span');cell.className='recent-transaction-'+name;cell.textContent=value;if(name!=='action')cell.setAttribute('dir','ltr');row.append(cell);}
   row.addEventListener('click',()=>useIndex?lookupIndexedTransaction(tx,index):lookupTransaction(tx,tx.blockHash));list.append(row);if(focused===row.dataset.observationId)restore=row;
  }
  restore?.focus({preventScroll:true});
 }
 function drawValidatorDetails(validators,paired){
  const panel=$('validator-detail'),rows=$('validator-detail-rows'),items=paired&&validators?validators.items:[];
  panel.hidden=!paired||!validators;rows.replaceChildren();
  if(panel.hidden){validatorPage=0;panel.open=false;return;}
  const pages=Math.max(1,Math.ceil(items.length/20));validatorPage=Math.min(validatorPage,pages-1);
  const shown=formatInteger(String(items.length)),total=formatInteger(validators.count);
  put('validator-detail-scope',validators.truncated?'来源返回 {total} 项；仅可查看前 {shown} 项。':'仅显示本次取回的 {shown} / {total} 项。',{shown,total});
  put('validator-page','第 {page}/{pages} 页',{page:formatInteger(String(validatorPage+1)),pages:formatInteger(String(pages))});
  $('validator-prev').disabled=validatorPage===0;$('validator-next').disabled=validatorPage+1>=pages;
  for(const item of items.slice(validatorPage*20,(validatorPage+1)*20)){
   const row=document.createElement('div');row.className='validator-item';
   const name=document.createElement('strong');name.textContent=item.moniker||item.address||'—';
   const address=document.createElement('div');address.className='validator-address';address.setAttribute('dir','ltr');address.textContent=item.address||'—';
   const power=document.createElement('div');power.className='muted';power.textContent=t('报告投票权')+' · '+(item.votingPower===null?'—':formatInteger(item.votingPower));
   const state=document.createElement('div');state.className='muted';state.textContent=t(item.active===true?'RPC 标记活跃；不代表在线':item.active===false?'RPC 标记未活跃；不代表离线':'RPC 未提供活跃标记');
   row.append(name,address,power,state);rows.append(row);
  }
 }
 function navigate(route,focus=false){if(!Object.hasOwn(routes,route))route='overview';const previous=activeRoute;if(previous!==route)pasteGeneration++;activeRoute=route;renderNotice();for(const screen of document.querySelectorAll('[data-screen]'))screen.hidden=screen.dataset.screen!==route;for(const el of document.querySelectorAll('[data-route]')){const own=el.dataset.route;const mobileAccount=own==='account'&&['account','settings','history','participation'].includes(route);const selected=own===route||el.closest('.bottom-nav')&&mobileAccount;el.classList.toggle('active',!!selected);if(selected)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');}document.querySelector('.topbar').dataset.route=route;put('screen-title',routes[route]);if(location.hash!=='#'+route)history.replaceState(null,'','#'+route);if(focus)$('screen-content').focus({preventScroll:true});window.scrollTo({top:0,behavior:'auto'});if(route==='history'&&previous!==route&&status?.paired===true)window.NetworkClient?.onHistoryOpen?.();}
 function effectiveTheme(){return theme==='system'?(media.matches?'dark':'light'):theme;}
 function applyTheme(){document.documentElement.dataset.theme=effectiveTheme();$('theme-select').value=theme;const icon=$('theme-toggle').querySelector('.icon');icon.className='icon '+(effectiveTheme()==='dark'?'i-sun':'i-moon');document.querySelector('meta[name="theme-color"]').content=effectiveTheme()==='dark'?'#0c131e':'#ffffff';}
 function persistNativePreferences(){window.webkit?.messageHandlers?.networkPreferences?.postMessage({version:'YNX-NETWORK-UI-PREFERENCES/v1',locale:I.locale,theme});}
 function setTheme(value){if(!['light','dark','system'].includes(value))return;theme=value;try{localStorage.setItem('ynxNetworkTheme',theme);}catch{}applyTheme();persistNativePreferences();}
 try{const saved=localStorage.getItem('ynxNetworkTheme');if(['light','dark','system'].includes(saved))theme=saved;}catch{}
 applyTheme();media.addEventListener?.('change',()=>{if(theme==='system')applyTheme();});
 $('theme-toggle').addEventListener('click',()=>setTheme(effectiveTheme()==='light'?'dark':'light'));
 $('theme-select').addEventListener('change',event=>setTheme(event.target.value));
 $('language-select').value=I.locale;
 $('language-select').addEventListener('change',event=>I.setLocale(event.target.value));
 $('choose-language').addEventListener('click',()=>{$('language-select').focus();$('language-select').showPicker?.();});
 document.querySelectorAll('[data-route]').forEach(el=>el.addEventListener('click',()=>{navigate(el.dataset.route,true);if(el.dataset.settingsTarget)$(el.dataset.settingsTarget)?.scrollIntoView({block:'start'});}));
 window.addEventListener('hashchange',()=>navigate(location.hash.slice(1)));
 $('connect-local').addEventListener('click',()=>{navigate('settings',true);$('connection-card').scrollIntoView({block:'center'});if(!status)$('pair-code').focus();});
 $('network-info').addEventListener('click',()=>{navigate('settings',true);});
 $('overview-refresh').addEventListener('click',()=>$('node-refresh').click());
 $('validator-prev').addEventListener('click',()=>{if(validatorPage>0){validatorPage--;render();}});
 $('validator-next').addEventListener('click',()=>{const validators=window.NetworkOverview.project(nodes,native).validators;if(status?.paired===true&&validators&&(validatorPage+1)*20<validators.items.length){validatorPage++;render();}});
 $('overview-block-details').addEventListener('click',()=>{document.querySelector('.overview-bottom').classList.add('show-reports');$('node-report-details').open=true;$('node-report-details').scrollIntoView({block:'start'});});
 $('show-raw').addEventListener('click',()=>{if($('raw-panel').hidden){say('本次尚无原始报告。');return;}$('raw-panel').open=true;$('raw-panel').scrollIntoView({block:'start'});});
 $('return-to-block').addEventListener('click',()=>{if(!returnContext)return;const hash=returnContext.blockHash;navigate('overview',true);if(!openBlock(hash)){returnContext=null;$('return-to-block').hidden=true;}});
 $('tx-id').addEventListener('input',()=>{pasteGeneration++;if(returnContext&&!sameTx($('tx-id').value.trim(),returnContext.txHash)){returnContext=null;$('return-to-block').hidden=true;}});
 $('paste-tx').addEventListener('click',async()=>{const generation=++pasteGeneration,route=activeRoute,original=$('tx-id').value,current=()=>generation===pasteGeneration&&activeRoute===route&&$('tx-id').value===original;
  try{if(!navigator.clipboard?.readText)throw Error('UNAVAILABLE');const raw=await navigator.clipboard.readText();if(!current())return;const value=typeof raw==='string'&&raw.length<=4096?raw.trim():'';if(!/^(0x)?[a-fA-F0-9]{64}$/.test(value)){say('剪贴板中没有完整交易哈希。',true);return;}$('tx-id').value=value;$('tx-id').dispatchEvent(new Event('input',{bubbles:true}));}catch{if(!current())return;say('请在交易哈希输入框中手动粘贴。');$('tx-id').focus();}});
 for(const button of document.querySelectorAll('[data-history-filter]'))button.addEventListener('click',()=>{const value=button.dataset.historyFilter;document.querySelectorAll('[data-history-filter]').forEach(el=>el.classList.toggle('selected',el===button));window.NetworkClient?.setHistoryFilter(value);});
 function exportReceipt(){if(!exported||exportBusy||status?.paired!==true)return;const record=structuredClone(exported);if(window.webkit?.messageHandlers?.networkExport){exportBusy=true;say('请选择保存位置或取消；当前导出尚未完成。');render();try{window.webkit.messageHandlers.networkExport.postMessage({version:'YNX-NETWORK-RECEIPT-EXPORT/v1',record});}catch{exportBusy=false;say('回执导出失败，原记录保留。',true);render();}return;}const blob=new Blob([JSON.stringify({version:'YNX-NETWORK-LOCAL-RECEIPT-EXPORT/v1',historical:true,authority:false,receipt:record},null,2)+'\n'],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='ynx-network-receipt-'+record.receiptId+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);say('已请求下载回执；导出记录不授予当前权限。');}
 for(const id of ['export-receipt','settings-export','account-export'])$(id).addEventListener('click',exportReceipt);
 window.addEventListener('network:export-result',event=>{const result=event.detail;if(!exportBusy)return;
  if(result?.status==='writing'){say('正在保存回执，请等待；当前导出尚未完成。');return;}
  if(result?.code==='EXPORT_BUSY')return;
  if(!['saved','cancelled','failed','unknown','idle'].includes(result?.status))return;
  exportBusy=false;
  if(result.status==='saved')say('回执已保存；导出记录不授予当前权限。');
  else if(result.status==='cancelled')say('已取消导出，原记录保留。');
  else if(result.status==='unknown')say('文件已写入，但持久化结果未确定；请核对原文件，勿重复导出。',true);
  else if(result.status==='idle')say('先前导出已结束；请核对原文件与记录。');
  else say('回执导出失败，原记录保留。',true);render();
 });
 function render(){
  const paired=status?.paired===true;
  put('connect-label',paired?'本机已连接':'连接本机');put('side-status',paired?'本机已连接':'本机未连接');$('side-dot').classList.toggle('good',paired);put('dash-connection',paired?'已连接':'未连接');$('dash-connection').classList.toggle('good-text',paired);
  raw('settings-origin',location.origin);raw('settings-rpc',status?.rpc||null);raw('settings-version',status?.version?'YNX Network · '+status.version:'YNX Network · Local QA');put('settings-proof',status?.pqIndependentTrustConfigured===true||status?.anchorConfigured===true?'已配置，逐笔核验':'尚未配置');
  const label=$('language-select').selectedOptions?.[0]?.textContent||I.locale;raw('settings-language-label',label);
  const model=window.NetworkOverview.project(nodes,native);
  const freshness=freshnessKey(model);
  put('network-data-status',!paired?'连接本机后读取 Testnet 数据':networkPhase==='loading'?'正在读取测试网数据…':networkPhase==='failed'?'RPC 暂不可用，请刷新重试。':nodes&&freshness?freshness:networkPhase==='partial'?'部分 RPC 数据暂不可用。':nodes?'RPC 数据已更新；每 15 秒刷新。':'尚未读取');
  if(paired&&nodes&&['refreshing','refresh-failed'].includes(networkPhase))raw('network-data-status',refreshNotice(model));
  const metric=model.metrics;
  const windowWarning=paired&&nodes&&!['loading','failed'].includes(networkPhase)?model.blockWindowContinuity:null;
  $('block-window-warning').hidden=!['PARTIAL','INCONSISTENT'].includes(windowWarning);
  put('block-window-warning',windowWarning==='INCONSISTENT'?'区块父哈希或时间不连续，样本无法组成连续链。':'部分区块未取回，样本可能不连续。');
  raw('dash-interval',metric?.averageBlockSeconds>0?new Intl.NumberFormat(I.locale,{maximumFractionDigits:3}).format(metric.averageBlockSeconds)+' s':null);
  put('dash-interval-note',metric?.intervals>0?'按最近 {count} 个区块间隔计算':'尚无连续区块样本',{count:metric?.intervals});
  raw('dash-updated-at',model.receivedAt?time(model.receivedAt):null);
  raw('dash-latency',model.statusLatencyMicros!==null&&model.statusLatencyMicros!==undefined?new Intl.NumberFormat(I.locale,{maximumFractionDigits:1}).format(Number(model.statusLatencyMicros)/1000)+' ms':null);
  raw('dash-tps',metric?.rpcSampleTPS!==null&&metric?.rpcSampleTPS!==undefined?new Intl.NumberFormat(I.locale,{maximumFractionDigits:3}).format(metric.rpcSampleTPS):null);
  raw('dash-height',model.status?.height?formatInteger(model.status.height):null);
  raw('dash-validators',model.status?.readyValidatorCount!==null&&model.status?.readyValidatorCount!==undefined&&model.status?.validatorCount!==null?formatInteger(model.status.readyValidatorCount)+' / '+formatInteger(model.status.validatorCount):null);
  raw('dash-pending',model.status?.pendingTxCount===null?null:formatInteger(model.status?.pendingTxCount));
  raw('dash-source',model.source||status?.rpc||null);put('dash-sync',model.status?.catchingUp===false?'来源报告已同步':model.status?.catchingUp===true?'来源报告同步中':'尚未读取');
  put('side-height',model.status?.height?'RPC 报告高度 {height}':'连接后读取真实网络报告',{height:formatInteger(model.status?.height)});
  const mobileFresh=paired&&!!model.status&&!freshness&&networkPhase==='ready';
  if(paired&&nodes&&['refreshing','refresh-failed'].includes(networkPhase))raw('mobile-source-state',refreshNotice(model));
  else put('mobile-source-state',!paired?'连接本机后读取 Testnet 数据':networkPhase==='loading'?'正在读取测试网数据…':networkPhase==='failed'?'RPC 暂不可用，请刷新重试。':nodes&&freshness?freshness:networkPhase==='partial'?'部分 RPC 数据暂不可用。':mobileFresh?'固定 RPC 来源 · 尚非独立验证':'尚未读取');
  $('mobile-source-state').parentElement.classList.toggle('has-report',mobileFresh);
  const activity=model.native?.activity;
  const localNode=activity?.node, localParticipation=activity?.participation, localResource=activity?.resource;
  put('dash-node-run',window.NetworkOperations?.nodeRunStatus?.(localNode)??'尚未读取');
  // Configuring a Wallet publisher does not connect a Wallet account.
  put('dash-wallet','未连接');
  const localLabels={NOT_SUPPLIED:'未配置',UNAVAILABLE:'不可用',UNSUPPORTED:'当前版本不支持此操作。',REVOKED:'已撤销本机参与会话。',CONFIGURED:'已装配，仍需 Wallet 批准。',DISABLED:'已关闭',CONTROLLED_SANDBOX:'本机隔离测试中。',UNKNOWN:'结果未确定。'};
  const localLabel=value=>localLabels[value?.code]||(native?'不可用':'尚未读取');
  put('managed-node-state',localNode&&window.NetworkOperations?.nodeRunStatus?window.NetworkOperations.nodeRunStatus(localNode):localNode?localLabel(localNode):model.native?.nodeControl==='unavailable'?'正式节点控制尚未开放':native?'不可用':'尚未读取');
  serviceStatus('local-node-code',localNode?.code);raw('local-node-bytes',localNode?.capacityComplete===true&&localNode?.usedBytes!==null?formatInteger(localNode.usedBytes)+' B':null);
  const diagnostic=localNode?.diagnostics;
  raw('local-node-logs-state',diagnostic?.logs?.code);raw('local-node-stdout',diagnostic?.logs?.stdout?.text);raw('local-node-stderr',diagnostic?.logs?.stderr?.text);
  if(window.NetworkOperations?.showSynchronization)window.NetworkOperations.showSynchronization(diagnostic?.synchronization,localNode,native?'同步观测不可用':'尚未读取');
  else put('local-node-sync',diagnostic?'当前接口未提供':'尚未读取');
  const recovery=diagnostic?.recovery;
  put('local-node-recovery',localNode?.stage==='running'&&localNode?.processOwned!==true?'结果未确定。':!recovery?(native?'不可用':'尚未读取'):recovery.priorEffectUnknown?'结果未确定。':recovery.processOwned?'本软件持有当前运行进程':recovery.code==='IDLE'?'无运行任务':'不可用');
  put('participation-state',localLabel(localParticipation));serviceStatus('participation-code',localParticipation?.code);raw('participation-entry-count',localParticipation?.entries===null||localParticipation?.entries===undefined?null:formatInteger(localParticipation.entries));raw('participation-unknown-count',localParticipation?.unknownEntries===null||localParticipation?.unknownEntries===undefined?null:formatInteger(localParticipation.unknownEntries));
  for(const id of ['participation-status-original','resource-status-original'])raw(id,native?JSON.stringify(native,null,2):null);
  // The latest direct request owns current meter fields until a new self-read.
  // Other self-diagnostics remain independent of this display choice.
  if(!window.NetworkOperations?.hasDirectResourceObservation?.()){
   const unavailable=localResource?.code==='UNAVAILABLE';
   put('resource-state',localResource?localLabel(localResource):model.native?.resourceContribution==='disabled'?'已关闭':native?'不可用':'尚未读取');serviceStatus('resource-code',localResource?.code);
   put('resource-task-state',!localResource?localLabel(null):unavailable?'不可用':localResource.code==='UNKNOWN'?'结果未确定。':localResource.state==='running'?'本机隔离测试中。':localResource.state==='disabled'||localResource.state==='stopped'?'无运行任务':'不可用');
   raw('resource-verified-jobs',unavailable||localResource?.verifiedJobs==null?null:formatInteger(localResource.verifiedJobs));raw('resource-verified-bytes',unavailable||localResource?.verifiedBytes==null?null:formatInteger(localResource.verifiedBytes)+' B');raw('resource-active-workers',unavailable||localResource?.activeWorkers==null?null:formatInteger(localResource.activeWorkers));
  }
  const resourceSource=localResource?.source;
  if(!window.NetworkOperations?.hasResourceSourceStopStatus?.())
   put('resource-source-state',!resourceSource?'尚未读取':resourceSource.cleanupPending?'正在释放本机资源':resourceSource.code==='CURRENT'?'授权来源可用':resourceSource.code==='RETIRED'?'已停止':'授权来源未就绪');

  const body=$('latest-block-rows'),focusedBlock=focusedObservation(body);let restoreBlock=null;body.replaceChildren();
  const blocks=blockRows(model);drawBlockDetail(model);
  for(const b of blocks){const row=document.createElement('tr');row.dataset.observationId=observationID(b.hash,b.height,b.hash);for(const value of [formatInteger(b.height),short(b.hash),short(b.validator),formatInteger(b.transactionCount),time(b.time)]){const cell=document.createElement('td');cell.textContent=value;row.append(cell);}const open=document.createElement('button');open.type='button';open.className='text-button';open.textContent=t('区块详情');open.addEventListener('click',()=>openBlock(b.hash));const cell=document.createElement('td');cell.append(open);row.append(cell);body.append(row);if(focusedBlock===row.dataset.observationId)restoreBlock=open;}
  if(!blocks.length){const row=document.createElement('tr');row.className='empty-table-row';const cell=document.createElement('td');cell.colSpan=6;cell.textContent=t(paired?'本次未取得可绑定的最新区块。':'连接本机后显示实际最新区块');row.append(cell);body.append(row);}
  restoreBlock?.focus({preventScroll:true});
  drawRecentTransactions(model,paired,freshness);
  const list=$('validator-list');list.replaceChildren();const validators=model.validators;
  const validatorItems=validators?.items.filter(item=>item.address)||[];
  const emptyValidators=validators?.count==='0'?t('验证者')+' · '+formatInteger('0'):null;
  if(validatorItems.length){for(const item of validatorItems.slice(0,4)){const row=document.createElement('div');row.className='validator-item';const caption=document.createElement('div');caption.className='validator-caption';const name=document.createElement('strong');name.textContent=item.moniker||short(item.address);const share=document.createElement('small');const part=validators.distribution?.find(d=>d.address===item.address);share.textContent=part?new Intl.NumberFormat(I.locale,{maximumFractionDigits:2}).format(part.shareBps/100)+'%':'—';caption.append(name,share);const address=document.createElement('span');address.className='validator-address';address.textContent=item.address||'—';row.append(caption,address);if(part){const bar=document.createElement('progress');bar.max=10000;bar.value=part.shareBps;bar.setAttribute('aria-label',t('报告投票权占比'));row.append(bar);}list.append(row);}}else{const empty=document.createElement('p');empty.className='empty-state';empty.textContent=emptyValidators??t(paired?'本次未取得验证者报告。':'尚未读取验证者');list.append(empty);}
  drawValidatorDetails(validators,paired);
  const mobile=$('validator-mobile');mobile.replaceChildren();
  if(validators?.distribution?.length){const strip=document.createElement('div');strip.className='distribution-strip';strip.setAttribute('aria-hidden','true');const legend=document.createElement('div');legend.className='distribution-legend';const shown=validators.distribution.slice(0,4);for(const part of shown){const segment=document.createElement('span');segment.style.flexGrow=String(part.shareBps);strip.append(segment);const name=document.createElement('span');name.textContent=(part.moniker||short(part.address,4))+' '+new Intl.NumberFormat(I.locale,{maximumFractionDigits:2}).format(part.shareBps/100)+'%';legend.append(name);}if(validators.distribution.length>shown.length){const remaining=Math.max(0,10000-shown.reduce((sum,part)=>sum+part.shareBps,0));const segment=document.createElement('span');segment.className='distribution-remainder';segment.style.flexGrow=String(remaining);strip.append(segment);const name=document.createElement('span');name.textContent=t('其他验证者及舍入差额 {percent}',{percent:new Intl.NumberFormat(I.locale,{maximumFractionDigits:2}).format(remaining/100)+'%'});legend.append(name);}mobile.append(strip,legend);}else{const empty=document.createElement('p');empty.className='muted';empty.textContent=emptyValidators??t(paired?'本次未取得验证者报告。':'尚未读取验证者');mobile.append(empty);}
  for(const id of ['export-receipt','settings-export','account-export'])$(id).disabled=!paired||!exported||exportBusy;
  window.NetworkOperations?.rerenderLocale();
 }
 window.NetworkUI=Object.freeze({receive(channel,value){if(channel==='status'){status=value;if(activeRoute==='history'&&status?.paired===true)window.NetworkClient?.onHistoryOpen?.();}else if(channel==='node')nodes=value;else if(channel==='networkState')networkPhase=value;else if(channel==='participationProof')openParticipationProof(value);else if(channel==='historicalProof')openHistoricalProof(value);else if(channel==='notice')say(value.key,value.error,value.params,value.scope);else if(channel==='native')native=value;else if(channel==='receipt'){exported=value?.record||null;if(value?.historical)navigate('verify',true);}else if(channel==='reset'){pasteGeneration++;status=null;nodes=null;native=null;exported=null;networkPhase='idle';if(lastNotice?.scope==='verify'){lastNotice=null;renderNotice();}}render();},navigate});
 I.subscribe(()=>{$('language-select').value=I.locale;put('screen-title',routes[activeRoute]);render();renderNotice();persistNativePreferences();window.NetworkClient?.rerenderLocale();});
 navigate(Object.hasOwn(routes,location.hash.slice(1))?location.hash.slice(1):'overview');render();
})();
