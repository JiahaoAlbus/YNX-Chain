// Only Main's account-bound local projections enter here. A saved operation
// identifies the original request, never a receipt or a permission to retry.
const accountId = /^0x[0-9a-f]{40}$/;
const hashId = /^0x[0-9a-f]{64}$/;
const kinds = {
  invoice_terms:['Invoice terms','账单条款'],
  invoice_settle:['Payment','付款'],
  invoice_refund:['Refund','退款']
};
const matches = (value,pattern) => typeof value==='string' && pattern.test(value);
const optional = (value,pattern) => value == null || matches(value,pattern);

const paymentReferences={
  invoiceId:['Invoice','账单编号'],
  refundId:['Refund ID','退款编号'],
  merchant:['Merchant','商户地址'],
  intentId:['Invoice intent','账单意向'],
  operationId:['Operation ID','原操作编号'],
  nativeHash:['Native hash','原生哈希'],
  hash:['ABCI transport hash','ABCI 传输哈希'],
  settlementNativeHash:['Original payment native hash','原付款原生哈希']
};
const referenceKeys=Object.keys(paymentReferences);
function matchingPayments(rows,needle) {
  // Rank the complete original references before paging. Keep every related
  // refund and partial hit in its original order, without changing the rows.
  const exact=[],partial=[];
  for(const row of rows){
    if(referenceKeys.some(key=>row[key]===needle))exact.push(row);
    else if(referenceKeys.some(key=>row[key]?.includes(needle)))partial.push(row);
  }
  return exact.concat(partial);
}

function paymentKey(row) {
  if (!row || typeof row.kind!=='string' || !Object.hasOwn(kinds,row.kind) ||
      !matches(row.operationId,/^[A-Za-z0-9_-]{1,128}$/) || !matches(row.hash,hashId) ||
      !['unknown','signed-unsubmitted'].includes(row.status) ||
      !optional(row.invoiceId,/^[a-z0-9][a-z0-9._:-]{0,63}$/) ||
      !optional(row.intentId,/^npi_[0-9a-f]{48}$/) || !optional(row.merchant,accountId) ||
      !optional(row.amount,/^[1-9][0-9]{0,19}$/) ||
      row.amount != null && (row.kind==='invoice_terms' || BigInt(row.amount)>18446744073709551615n)) return null;
  // Older Main may omit the entire extension. Never infer the native hash
  // from the ABCI transport hash or turn saved packets into confirmations.
  const hasRef=['nativeHash','refundId','settlementNativeHash','submissionPacketSaved','queryPacketSaved']
    .some(k=>Object.hasOwn(row,k));
  if(hasRef){
    if(!matches(row.nativeHash,hashId))return null;
    if(row.kind==='invoice_refund'){
      if(!matches(row.refundId,/^[a-z0-9][a-z0-9._:-]{0,63}$/)||!matches(row.settlementNativeHash,hashId))return null;
    }else if(Object.hasOwn(row,'refundId')||Object.hasOwn(row,'settlementNativeHash'))return null;
    for(const k of ['submissionPacketSaved','queryPacketSaved'])
      if(Object.hasOwn(row,k)&&(row[k]!==true||row.status!=='unknown'))return null;
  }
  return row.hash;
}
function permissionKey(row) {
  if (!row || typeof row.origin !== 'string' || row.origin.length>2048 ||
      typeof row.approvedAt!=='string' || row.approvedAt.length>64 || !Number.isFinite(Date.parse(row.approvedAt))) return null;
  const parsed = new URL(row.origin);
  return parsed.protocol==='https:' && parsed.origin===row.origin ? row.origin : null;
}

export function mountLocalWalletRecordsUI({document:doc,window:win,api,getContext}) {
  const byId=id=>doc.getElementById(id);
  const t=(en,zh)=>doc.documentElement.lang.startsWith('zh')?zh:en;
  const make=(tag,text)=>{const n=doc.createElement(tag);n.textContent=text;return n;};
  const sheet=byId('local-payments-sheet');
  const connections=doc.querySelector('[data-panel="connections"]');
  const search=byId('local-payments-search'),filter=byId('local-payments-filter');

  function paymentRow(row) {
    const item=doc.createElement('details'),summary=make('summary',t(...kinds[row.kind])+' · '+(row.invoiceId??row.operationId));
    if(row.refundId)summary.append(make('span',t('Refund ID · ','退款编号 · ')+row.refundId));
    summary.append(make('span',row.status==='unknown'
      ? t('Result unknown · do not repeat','结果未知 · 请勿重复操作')
      : t('Signature saved · submission not confirmed','已保存签名 · 未确认提交')));
    const needle=search.value.trim();
    if(needle){
      const fields=referenceKeys.filter(key=>row[key]===needle).map(key=>t(...paymentReferences[key]));
      summary.append(make('span',fields.length
        ? t('Exact match · ','完全匹配 · ')+fields.join(' · ')
        : t('Partial match','部分匹配')));
    }
    const facts=doc.createElement('dl');
    const fact=(name,value)=>{
      if(value==null)return;
      const data=make('dd',value);data.dir='ltr';
      facts.append(make('dt',name),data);
    };
    fact(t(...paymentReferences.invoiceId),row.invoiceId);
    fact(t('Original amount (YNXT atoms)','原操作金额（YNXT 原子量）'),row.amount);
    for(const key of ['merchant','intentId','operationId','nativeHash','hash','settlementNativeHash'])
      fact(t(...paymentReferences[key]),row[key]);
    if(row.submissionPacketSaved||row.queryPacketSaved){
      const saved=[];
      if(row.submissionPacketSaved)saved.push(t('Submission response saved locally','本机已保存提交响应'));
      if(row.queryPacketSaved)saved.push(t('Query response saved locally','本机已保存查询响应'));
      saved.push(t('Outcome unknown. These responses do not confirm payment or refund.',
        '结果未知。保存响应不代表付款或退款到账。'));
      fact(t('Local progress','本机进度'),saved.join(' · '));
    }
    item.append(summary,facts);
    return item;
  }
  // Main consumes the entire selection on one confirmed local removal.
  // A new list for that account must wait for the original reply. Never
  // retain a removal ticket for a second call or apply its result as a grant.
  const removingAccess=new Map();
  let permissionView=0;
  async function removeOnce(account,removalId){
    try{
      const reply=await api.removeLocalGrant(removalId);
      return reply?.ok===true&&reply.value?.account===account&&reply.value?.removalId===removalId&&
        reply.value?.removedLocally===true;
    }catch{return false;}
  }
  function permissionRow(row,live) {
    const item=doc.createElement('div'),origin=make('strong',row.origin);
    item.className='local-origin';origin.dir='ltr';
    const date=new Date(row.approvedAt);
    const time=make('time',t('Approved ','授权时间 ')+date.toLocaleString(doc.documentElement.lang));
    time.dateTime=date.toISOString();
    item.append(origin,time);
    if(typeof api.removeLocalGrant==='function'&&typeof row.removalId==='string'){
      const remove=make('button',t('Remove address access','撤销地址访问'));
      remove.className='local-remove';remove.type='button';
      const confirm=make('button',t('Confirm removal','确认撤销'));
      const cancel=make('button',t('Cancel','取消'));
      confirm.type=cancel.type='button';confirm.className='local-confirm';cancel.className='local-cancel';
      const note=make('p','');note.setAttribute('role','status');
      let busy=false;
      const toggle=review=>{remove.hidden=review;confirm.hidden=cancel.hidden=!review;
        note.textContent=review?t('Remove access on this device? Remote sessions are separate.','仅撤销本机地址访问。远端会话需另外断开。'):'';};
      toggle(false);
      remove.onclick=()=>{if(live()&&!busy)toggle(true);};
      cancel.onclick=()=>{if(live()&&!busy)toggle(false);};
      confirm.onclick=async()=>{
        if(busy||confirm.hidden||!live())return;
        const {account,revision}=getContext();
        if(removingAccess.has(account))return;
        busy=true;confirm.disabled=cancel.disabled=true;
        const result=removeOnce(account,row.removalId);
        removingAccess.set(account,{view:permissionView,revision,result});
        result.then(()=>removingAccess.delete(account));
        // Immediately retire every old button, including open confirmations
        // on other rows. Only a fresh read can show the current selection.
        await permissions.refresh();
      };
      item.append(remove,note,confirm,cancel);
    }
    return item;
  }

  function listing({prefix,visible,read,key,render,empty,failed,searchable=false}) {
    const button=byId(prefix+'-refresh'),more=byId(prefix+'-more');
    const list=byId(prefix+'-list'),status=byId(prefix+'-status');
    let generation=0,scope=null,rows=[],shown=0;
    const visibleKeys=new Map();
    let expanded=null;
    function current(ticket){
      const now=getContext();
      return generation===ticket && !!scope && visible() && !now.locked && now.account===scope.account &&
        now.revision===scope.revision && doc.visibilityState!=='hidden' && doc.hasFocus();
    }
    function clear(){
      generation++;scope=null;rows=[];shown=0;visibleKeys.clear();expanded=null;
      list.replaceChildren();status.textContent='';more.hidden=true;button.disabled=true;
      if(searchable){filter.hidden=true;search.value='';}
    }
    function showPage(reset,limit=20){
      if(!current(generation)){clear();return;}
      const needle=searchable?search.value.trim():'';
      const matches=needle?matchingPayments(rows,needle):rows;
      if(reset){list.replaceChildren();shown=0;visibleKeys.clear();}
      const end=Math.min(matches.length,shown+limit);
      const ticket=generation;
      for(;shown<end;shown++){
        const row=matches[shown],item=render(row,()=>current(ticket));
        if(searchable){
          const identity=row.hash+'|'+row.operationId;
          visibleKeys.set(identity,item);
          if(expanded?.has(identity))item.open=true;
        }
        list.append(item);
      }
      more.hidden=shown>=matches.length;
      status.textContent=!rows.length?empty():!matches.length?t('No matching local record.','未查到匹配的本机记录。'):
        t('Showing '+shown+' of '+matches.length,'已显示 '+shown+' 条，共 '+matches.length+' 条');
    }
    async function refresh(){
      // Keep the user's selection only for a refresh of this unlocked sheet.
      // No references survive close, blur, account changes or failed reads.
      const keep=searchable&&current(generation)&&!filter.hidden;
      const saved=keep?{needle:search.value,shown,account:scope.account,revision:scope.revision,
        open:new Set([...visibleKeys].filter(([,node])=>node.open).map(([id])=>id))}:null;
      clear();
      if(!visible())return;
      const before=getContext();
      if(before.locked || !matches(before.account,accountId)){
        status.textContent=t('Select an account and unlock Wallet first.','请先选择账户并解锁钱包。');
        return;
      }
      scope={account:before.account,revision:before.revision};
      const ticket=generation;
      if(!current(ticket))return;
      try{
        const removal=prefix==='local-app-permissions'&&removingAccess.get(before.account);
        if(removal){
          // A fresh view of the same address (including A → B → A) waits
          // for the old write but reads its own list instead of using its reply.
          const originalView=removal.view===permissionView&&removal.revision===before.revision;
          status.textContent=originalView?t('Removing address access on this device…','正在撤销本机地址访问权限…')
            :t('Checking saved address access…','正在核对本机地址访问权限…');
          const confirmed=await removal.result;
          if(!current(ticket))return;
          if(originalView&&!confirmed){
            status.textContent=t('Removal unconfirmed. Refresh to check saved access.','撤销结果未确认，请刷新核对本机权限。');
            return;
          }
        }
        status.textContent=t('Reading local records…','正在读取本机记录…');
        const reply=await read();
        if(!current(ticket))return;
        const page=reply?.value;
        if(reply?.ok!==true || page?.account!==before.account || !Array.isArray(page.rows))throw Error();
        const ids=new Set();
        for(const row of page.rows){
          const id=key(row);
          if(!id || ids.has(id))throw Error();
          ids.add(id);
        }
        rows=page.rows;
        if(searchable){
          search.placeholder=t('Invoice, refund, merchant, operation ID or hash','账单、退款编号、商户、操作编号或哈希');
          filter.hidden=!rows.length;
          if(rows.length&&saved?.account===scope.account&&saved.revision===scope.revision){
            search.value=saved.needle;
            expanded=saved.open;
          }
        }
        showPage(true,expanded?Math.max(20,saved.shown):20);
      }catch{
        if(!current(ticket))return;
        rows=[];list.replaceChildren();more.hidden=true;visibleKeys.clear();expanded=null;
        if(searchable){filter.hidden=true;search.value='';}
        status.textContent=failed();
      }finally{
        if(current(ticket))button.disabled=false;
      }
    }
    button.addEventListener('click',()=>{if(!button.disabled)return refresh();});
    more.addEventListener('click',()=>{if(!more.hidden)showPage(false);});
    if(searchable)search.addEventListener('input',()=>{if(!filter.hidden){expanded=null;showPage(true);}});
    return {clear,refresh};
  }

  const payments=listing({
    prefix:'local-payments',visible:()=>sheet.open,read:()=>api.localPaymentRecords(),
    key:paymentKey,render:paymentRow,searchable:true,
    empty:()=>t('No original payment records found here for this account.','本机未找到此账户的原付款记录。'),
    failed:()=>t('Payment records could not be read. The result remains unknown.','无法读取付款记录，结果仍未知。')
  });
  const permissions=listing({
    prefix:'local-app-permissions',visible:()=>!connections.hidden,read:()=>api.localAppPermissions(),
    key:permissionKey,render:permissionRow,
    empty:()=>t('No saved address permissions found here for this account.','本机未找到此账户的地址授权记录。'),
    failed:()=>t('Saved address permissions could not be verified. Access is unknown.','无法核实本机地址授权，权限状态未知。')
  });
  function openPayments(){
    if(sheet.open)return;
    sheet.showModal();
    return payments.refresh();
  }
  function invalidate(){
    permissionView++;
    payments.clear();permissions.clear();
    if(sheet.open)sheet.close();
  }
  function sync(){
    invalidate();
    if(!connections.hidden)return permissions.refresh();
  }
  function relabel(){
    if(sheet.open)return payments.refresh();
    if(!connections.hidden)return permissions.refresh();
  }
  byId('open-payment-records').addEventListener('click',openPayments);
  sheet.addEventListener('close',()=>{if(!sheet.open)payments.clear();});
  win.addEventListener('blur',invalidate);
  win.addEventListener('focus',()=>{if(!connections.hidden)void permissions.refresh();});
  doc.addEventListener('visibilitychange',()=>{if(doc.visibilityState==='hidden')invalidate();else if(!connections.hidden)void permissions.refresh();});
  return {openPayments,invalidate,sync,relabel};
}

// The status is diagnostic only. Neither present files nor a successful load
// say anything about issuer registration or a user's approval.
const runtimeFailures={
  AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED:['The trusted identity component has not been admitted for this build.','当前版本缺少受信身份组件的准入凭据。'],
  AUTH_IMAGE_SOURCE_UNRESOLVED:['The identity component source could not be verified.','无法核实身份组件的来源。'],
  AUTH_IMAGE_SOURCE_PRELOAD_EXPIRED:['The component verification window expired.','组件预加载验证已过期。'],
  AUTH_IMAGE_SOURCE_SIGNED_BINDING:['The component signature binding could not be confirmed.','无法核实组件与签名的绑定。'],
  WALLET_MAIN_NATIVE_EXPORTS_NOT_SUPPLIED:['The required signing interface is missing.','缺少所需的签名接口。'],
  WALLET_NATIVE_COMPONENT_MISSING:['The required wallet component is missing.','缺少必要的钱包组件。'],
  WALLET_NATIVE_LOAD_FAILED:['The local wallet component failed to load.','本机钱包组件未能加载。'],
  WALLET_IDENTITY_STARTUP_FAILED:['The identity component did not start.','身份组件未能启动。']
};
const runtimeModes={
  offline:['Offline','离线'],
  'local-read':['Read-only local test network','本地测试网络 · 只读'],
  standard:['Standard','标准模式']
};
export function mountRuntimeReadinessUI({document:doc,api}) {
  const root=doc.getElementById('runtime-readiness');
  const status=doc.getElementById('runtime-readiness-status');
  const impact=doc.getElementById('runtime-readiness-impact');
  const facts=doc.getElementById('runtime-readiness-facts');
  const settings=doc.querySelector('[data-panel="settings"]');
  const t=(en,zh)=>doc.documentElement.lang.startsWith('zh')?zh:en;
  let generation=0;
  function fact(label,value){
    const term=doc.createElement('dt'),detail=doc.createElement('dd');
    term.textContent=label;detail.textContent=value;
    facts.append(term,detail);
  }
  async function refresh(){
    const ticket=++generation;
    status.textContent='';impact.textContent='';facts.replaceChildren();
    if(!root.open||settings.hidden)return;
    const current=()=>ticket===generation&&root.open&&!settings.hidden;
    status.textContent=t('Checking local components…','正在检查本机组件…');
    try{
      const reply=await api.runtimeReadiness(),state=reply?.value;
      if(!current())return;
      if(reply?.ok!==true||!state||typeof state.mode!=='string'||!Object.hasOwn(runtimeModes,state.mode)||
         [state.imagePresent,state.manifestPresent,state.identityLoaded].some(v=>typeof v!=='boolean')||
         state.firstError!==null&&(typeof state.firstError!=='string'||!Object.hasOwn(runtimeFailures,state.firstError)))throw Error();
      const reason=state.firstError?runtimeFailures[state.firstError]:null;
      status.textContent=reason?t('Not ready. ','未就绪。')+t(...reason):
        t('No startup error reported. No authorization has been verified here.','未报告启动错误。此处未验证任何授权。');
      impact.textContent=api.localAccountQA===true||state.mode!=='standard'
        ?t('View test addresses and saved records, or check a draft. App approvals, signing and payments are off.','可查看测试地址与本机记录、核对转账草稿。本版未开放应用授权、签名和付款。')
        :reason||!state.identityLoaded
          ?t('Actions that require this identity cannot proceed. Keep original records and do not repeat payments.','需要此身份的操作无法继续。请保留原记录，不要重复付款。')
          :t('Each protected action requires separate verification and approval.','每笔受保护操作仍需单独核验和批准。');
      const present=flag=>flag?t('Found','已找到'):t('Not found','未找到');
      fact(t('Mode','运行模式'),t(...runtimeModes[state.mode]));
      fact(t('Local component','本机组件'),present(state.imagePresent));
      fact(t('Manifest','组件清单'),present(state.manifestPresent));
      fact(t('Identity','身份组件'),state.identityLoaded?t('Loaded','已加载'):t('Not loaded','未加载'));
      if(reason)fact(t('Diagnostic code','诊断代码'),state.firstError);
    }catch{
      if(!current())return;
      status.textContent=t('Component status unavailable. No authorization can be inferred.','无法核对组件状态，授权情况未知。');
      impact.textContent='';facts.replaceChildren();
    }
  }
  root.addEventListener('toggle',refresh);
  return {refresh};
}
