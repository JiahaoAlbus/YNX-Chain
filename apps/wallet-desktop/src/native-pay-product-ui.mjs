// Renderer presentation only. Every operation goes through the existing trusted
// Main IPC and original review. No Source, approval packet, signer or URL input.
export const NATIVE_PAY_UI_ACTIONS=Object.freeze({
 invoice:['merchant','invoiceId'],intent:['intentId'],'create-intent':['productId','sourceOrder'],'lookup-intent':['productId','sourceOrder'],
 'terms-review':['intentId'],'pay-review':['merchant','invoiceId'],'refund-review':['merchant','invoiceId','refundId','amountAtoms'],
 'order-invoice':['productId','sourceOrder'],'order-terms-review':['productId','sourceOrder'],'order-pay-review':['productId','sourceOrder'],'order-refund-review':['productId','sourceOrder','refundId','amountAtoms'],'order-receipt':['productId','sourceOrder','nativeHash'],'order-reconcile':['productId','sourceOrder'],'order-reconcile-operation':['productId','sourceOrder','nativeHash'],'order-broadcast-review':['productId','sourceOrder','kind','originalHash'],
 recover:['merchant','invoiceId','nativeHash'],'recover-archive':['productId','sourceOrder','merchant','invoiceId','nativeHash'],'reconcile-archive':['productId','sourceOrder','merchant','invoiceId'],
});
const labels={invoice:'Read invoice / 读取账单',intent:'Read original intent / 读取原意向','create-intent':'Create invoice intent / 创建账单意向','lookup-intent':'Find original order intent / 查找原订单意向','terms-review':'Request terms review / 请求条款审核','pay-review':'Request payment review / 请求付款审核','refund-review':'Request refund review / 请求退款审核',recover:'Recover original invoice / 恢复原账单','recover-archive':'Recover original archive / 恢复原订单归档','reconcile-archive':'Reconcile original archive / 核对原订单归档'};
Object.assign(labels,{'order-invoice':'Read original order invoice / 读取原订单账单','order-terms-review':'Review original order terms / 核对原订单条款','order-pay-review':'Review original order payment / 核对原订单付款','order-refund-review':'Review original order refund / 核对原订单退款','order-receipt':'Read original order receipt / 读取原订单回执','order-reconcile':'Reconcile original order / 核对原订单状态','order-reconcile-operation':'Reconcile retained original operation / 核对已保留的原操作','order-broadcast-review':'Review original order broadcast / 核对原订单广播'});
const fieldLabels={kind:'Original action kind (invoice_terms / invoice_settle / invoice_refund) / 原操作类型',originalHash:'Retained original ABCI transport hash / 已保留原 ABCI 传输哈希',merchant:'Merchant ID (0x) / 商户 ID',invoiceId:'Original invoice ID / 原账单 ID',intentId:'Original intent ID / 原意向 ID',productId:'Original product ID / 原产品 ID',sourceOrder:'Original source order / 原订单',nativeHash:'Original native hash (not ABCI hash) / 原生哈希（非 ABCI 哈希）',refundId:'Original refund ID / 原退款 ID',amountAtoms:'Refund amount (integer atoms) / 退款整数原子量'};
export function nativePayUIRequest(action,values){
 const fields=NATIVE_PAY_UI_ACTIONS[action];if(!fields)throw Error('Unsupported Pay action');const result={action};
 for(const field of fields){const value=values[field];if(typeof value!=='string'||!value||value!==value.trim()||value.length>256||/[\u0000-\u001f]/.test(value))throw Error('Enter every original field exactly.');
 if(field==='merchant'&&!/^0x[0-9a-f]{40}$/.test(value)||['nativeHash','originalHash'].includes(field)&&!/^0x[0-9a-f]{64}$/.test(value)||field==='amountAtoms'&&!/^[1-9][0-9]*$/.test(value))throw Error('Invalid original ID, hash or integer amount.');if(field==='kind'&&!['invoice_terms','invoice_settle','invoice_refund'].includes(value))throw Error('Unsupported original action kind.');if(['sourceOrder','invoiceId'].includes(field)&&!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(value)||field==='intentId'&&!/^npi_[0-9a-f]{48}$/.test(value)||field==='productId'&&!['shop.order','cloud.ide-usage'].includes(value)||field==='amountAtoms'&&BigInt(value)>18446744073709551615n)throw Error('Unsupported or invalid original selector.');result[field]=value;}
 return Object.freeze(result);
}
const recoveryNames=new Set(['invoice','intent','lookup-intent','recover','recover-archive','reconcile-archive','order-invoice','order-receipt','order-reconcile']);
// Only exact GETs with all original selectors. An order-only lookup can
// include an intent POST, so never reconstruct one from a lost reply.
const isOriginalRead = action => action==='recover'||action==='recover-archive'||action==='reconcile-archive';
const refFields=['merchant','invoiceId','intentId','productId','sourceOrder','nativeHash','refundId'];
const primitive=v=>typeof v==='string'&&v.length<=512||typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v);
// Keep the display bounded without hiding the requested operation among
// older refunds. Use the real array indices even when the preview has a gap.
function originalPreview(rows,nativeHash){
 if(!Array.isArray(rows))return [];
 const preview=Array.from(rows.slice(0,50).entries());
 if(rows.length>50&&typeof nativeHash==='string'&&/^0x[0-9a-f]{64}$/.test(nativeHash)){
  const selected=rows.findIndex(row=>(typeof row==='string'?row:row?.nativeHash)===nativeHash);
  if(selected>=50)preview[49]=[selected,rows[selected]];
 }
 return preview;
}
const pageSize=10;
function archivePage(rows,page){
 const start=page*pageSize;
 return rows.slice(start,start+pageSize).map((row,i)=>[start+i,row]);
}
// A single refund's principal is the amount of that operation. Its net and
// refund totals are a snapshot at that receipt, not today's order balance.
function receiptCaption(row){
 if(row?.version!=='ynx.pay.native.archive-receipt/v1'||row.dataOnly!==true||row.queryOnly!==true||
    !['invoice_settle','invoice_refund'].includes(row.kind))return '';
 const payment=row.kind==='invoice_settle';
 if(row.status==='confirmed_failed')return payment?'Payment failed / 此笔付款失败':'Refund failed / 此笔退款失败';
 if(row.status!=='confirmed')return '';
 const {principalAtoms,refundedAtoms,netPaidAtoms}=row;
 for(const amount of [principalAtoms,refundedAtoms,netPaidAtoms])
  if(typeof amount!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(amount)||BigInt(amount)>18446744073709551615n)
   throw Error('Original receipt amount unavailable.');
 return (payment?'Payment ':'Refund ')+principalAtoms+' · Refunded to date '+refundedAtoms+' · Net then '+netPaidAtoms+
  ' (atoms) / '+(payment?'本笔付款 ':'本笔退款 ')+principalAtoms+' · 当时累计退款 '+refundedAtoms+' · 当时净支付 '+netPaidAtoms+'（原子量）';
}
// A row selector remains display DATA. Main reacquires and validates the
// original read Source for every click; no receipt can authorize an action.
const receiptReadMs=120000;
const receiptReadFields=['productId','sourceOrder','merchant','invoiceId','nativeHash','abciHash','kind','status','principalAtoms','paidAtoms','refundedAtoms','netPaidAtoms'];
function receiptReadSnapshot(row){return Object.freeze(Object.fromEntries([...receiptReadFields,...(Object.hasOwn(row,'refundId')?['refundId']:[])].map(key=>[key,row[key]])));}
const matchesReceipt=(row,snapshot)=>!!row&&Object.keys(snapshot).every(key=>row[key]===snapshot[key]);
const uniqueSelectors=items=>[...new Map(items.map(item=>[JSON.stringify(item),item])).values()];
export function selectNativePayArchiveReceiptRead(reply,index){
 const value=reply?.value,item=value?.reconciliation,row=item?.receipts?.[index];
 if(reply?.ok!==true||value?.ok!==true||value.canRetry!==false||!Number.isSafeInteger(index)||index<0||!archiveSummary(value)||
    value.approvalRequired!==false||value.walletRequest||item.queryOnly!==true||item.SourceAdmission!==false||item.nativeGrant!==false||
    !row||row.version!=='ynx.pay.native.archive-receipt/v1'||row.dataOnly!==true||row.queryOnly!==true||row.canRetry!==false||
    row.SourceAdmission!==false||row.nativeGrant!==false||row.proofVerification!=='original-independent-core-verifier'||
    !['invoice_settle','invoice_refund'].includes(row.kind)||!['confirmed','confirmed_failed'].includes(row.status)||
    ['productId','sourceOrder','merchant','invoiceId'].some(key=>row[key]!==item[key])||
    item.receipts.filter(other=>other?.nativeHash===row.nativeHash).length!==1)throw Error('Original receipt selection unavailable.');
 for(const key of ['principalAtoms','paidAtoms','refundedAtoms','netPaidAtoms'])if(typeof row[key]!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(row[key])||BigInt(row[key])>18446744073709551615n)throw Error('Original receipt amounts unavailable.');
 if(BigInt(row.refundedAtoms)>BigInt(row.paidAtoms)||BigInt(row.paidAtoms)-BigInt(row.refundedAtoms)!==BigInt(row.netPaidAtoms)||
    (row.status==='confirmed_failed'?['principalAtoms','paidAtoms','refundedAtoms','netPaidAtoms'].some(key=>row[key]!=='0'):
      row.paidAtoms!==item.paidAtoms||BigInt(row.refundedAtoms)>BigInt(item.refundedAtoms)||BigInt(row.netPaidAtoms)<BigInt(item.netPaidAtoms)||
      BigInt(row.principalAtoms)===0n||BigInt(row.principalAtoms)>BigInt(row.paidAtoms)||row.kind==='invoice_refund'&&BigInt(row.principalAtoms)>BigInt(row.refundedAtoms)||
      row.kind==='invoice_settle'&&(row.principalAtoms!==row.paidAtoms||row.refundedAtoms!=='0')))throw Error('Original receipt amounts changed.');
 return nativePayUIRequest('recover-archive',Object.fromEntries(['productId','sourceOrder','merchant','invoiceId','nativeHash'].map(key=>[key,row[key]])));
}
function archiveSummary(value){
 if(!value.ok||!value.reconciliation)return null;
 const item=value.reconciliation;
 if(item.version!=='ynx.pay.native.archive-reconciliation/v1'||value.queryOnly!==true||
    value.approvalRequired!==false||value.walletRequest||item.dataOnly!==true||
    !Array.isArray(item.receipts)||!Array.isArray(item.pendingOriginals)||
    item.receipts.length>1024||item.pendingOriginals.length>1024||
    item.completeKnownOriginals!==(item.pendingOriginals.length===0)||
    (item.pendingOriginals.length>0&&value.outcomeUnknown!==true)||
    ['productId','sourceOrder','merchant','invoiceId'].some(key=>item[key]!==value.reference?.[key]))
   throw Error('Original archive unavailable.');
 const {paidAtoms,refundedAtoms,netPaidAtoms}=item;
 if(![paidAtoms,refundedAtoms,netPaidAtoms].every(v=>typeof v==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(v)&&BigInt(v)<=18446744073709551615n)||
    BigInt(paidAtoms)-BigInt(refundedAtoms)!==BigInt(netPaidAtoms))throw Error('Original archive amounts unavailable.');
 const receipts=item.receipts.length,pending=item.pendingOriginals.length;
 return {pages:Math.max(1,Math.ceil(Math.max(receipts,pending)/pageSize)),
  text:'Known order receipts (atoms) · Paid '+paidAtoms+' · Refunded '+refundedAtoms+' · Net '+netPaidAtoms+
   ' · Receipts '+receipts+' · Pending '+pending+' / 已知订单回执（原子量） · 累计已付 '+paidAtoms+
   ' · 累计退款 '+refundedAtoms+' · 净支付 '+netPaidAtoms+' · 回执 '+receipts+' · 待核 '+pending};
}
export function nativePayUIDisplay(reply,page=0){
 if(reply?.ok!==true){const error=Error('Main request failed. Original result is unconfirmed.');if(typeof reply?.error?.code==='string'&&/^[A-Z0-9_]{1,128}$/.test(reply.error.code))error.code=reply.error.code;throw error;}
 const value=reply.value;if(value?.version!=='ynx.pay.main-result/v1'||typeof value.ok!=='boolean'||value.canRetry!==false)throw Error('Unrecognized original Pay result. Do not retry.');
 for(const section of ['bill','archiveReceipt','reconciliation'])if(value[section])for(const [key,item]of Object.entries(value[section]))if((key.endsWith('Atoms')||['expiresAtHeight','executionHeight','executionIndex','executionMember','executionEvent'].includes(key))&&item!==undefined&&typeof item!=='string')throw Error('Original quantities must remain strings.');
 const facts=[];for(const key of ['phase','reason','code','outcome','queryOnly','recoveryOnly','clientIndependentFinality','approvalRequired','paymentAuthorized','httpStatus','outcomeUnknown'])if(primitive(value[key]))facts.push([key,String(value[key])]);
 for(const section of ['reference','intent','bill'])for(const key of section==='bill'?['merchant','invoiceId','sourceOrder','status','refundStatus','assetId','unitVersion','principalAtoms','paidAtoms','refundedAtoms','netPaidAtoms','termsFeeAtoms','paymentFeeAtoms','refundFeeAtoms','maxFeeAtoms','expiresAtHeight','termsNativeHash','settlementNativeHash']:section==='intent'?['intentId','originalOperation','state','phase','termsNativeHash']:refFields)if(primitive(value[section]?.[key]))facts.push([section+'.'+key,String(value[section][key])]);
 const archive=archiveSummary(value);
 const archiveFields=["version","productId","storeId","sourceOrder","merchant","invoiceId","sessionId","nativeHash","abciHash","kind","status","archiveDigest","termsHash","settlementNativeHash","eventClaim","executionHeight","executionIndex","executionMember","executionEvent","assetId","unitVersion","refundId","payer","recipient","principalAtoms","paidAtoms","refundedAtoms","netPaidAtoms","proofVerification","dataOnly","queryOnly","canRetry","SourceAdmission","nativeGrant","completeKnownOriginals"];
 for(const section of ['archive','archiveReceipt','reconciliation']){const item=value[section];if(!item||typeof item!=='object')continue;for(const key of archiveFields)if(primitive(item[key]))facts.push([section+'.'+key,String(item[key])]);if(Array.isArray(item.receipts))for(const [i,row]of archive&&section==='reconciliation'?archivePage(item.receipts,page):item.receipts.slice(0,50).entries())for(const key of archiveFields)if(primitive(row?.[key]))facts.push([section+'.receipts['+i+'].'+key,String(row[key])]);}
 for(const [i,op]of originalPreview(value.operations,value.reference?.nativeHash))for(const key of ['nativeHash','abciHash','kind','status','failure'])if(primitive(op?.[key]))facts.push(['operations['+i+'].'+key,String(op[key])]);
 for(const [i,hash]of archive?archivePage(value.reconciliation.pendingOriginals,page):originalPreview(value.pendingOriginals,value.reference?.nativeHash))if(typeof hash==='string'&&/^0x[0-9a-f]{64}$/.test(hash))facts.push(['pendingOriginals['+i+']',hash]);
 for(const key of ['id','method','approvalRequired'])if(primitive(value.walletRequest?.[key]))facts.push(['walletRequest.'+key,String(value.walletRequest[key])]);
 for(const key of ['merchant','invoiceId','nativeHash','abciHash','kind','owner','status'])if(primitive(value.reconciledOriginal?.[key]))facts.push(['reconciledOriginal.'+key,String(value.reconciledOriginal[key])]);
 const recoveries=[];
 if(Array.isArray(value.recoveryActions))for(const item of value.recoveryActions.slice(0,8))try{
  if(!recoveryNames.has(item.action))continue;
  const request=nativePayUIRequest(item.action,item);
  if(Object.keys(item).length!==Object.keys(request).length)continue;
  if((isOriginalRead(item.action)||item.action==='lookup-intent')&&
     NATIVE_PAY_UI_ACTIONS[item.action].some(field=>request[field]!==value.reference?.[field]))continue;
  recoveries.push(request);
 }catch{}
 return {failed:value.ok===false,unknown:value.ok===false||value.outcomeUnknown===true,review:value.ok===true&&value.approvalRequired===true&&typeof value.walletRequest?.id==='string',facts,recoveries,...(archive?{archive}:{})};
}
const signingKinds=Object.freeze({
 'terms-review':'invoice_terms','pay-review':'invoice_settle','refund-review':'invoice_refund',
 'order-terms-review':'invoice_terms','order-pay-review':'invoice_settle','order-refund-review':'invoice_refund',
});
function orderReviewBinding(request,value){
 const ref=value.reference,invoice=value.walletRequest?.review,kind=signingKinds[request.action];
 const amount=invoice?.actionPayload?.amount;
 if(!ref||ref.productId!==request.productId||ref.sourceOrder!==request.sourceOrder||
    !/^npi_[0-9a-f]{48}$/.test(ref.intentId??'')||
    (value.intent&&(value.intent.intentId!==ref.intentId||value.intent.originalOperation!==ref.intentId))||
    !/^0x[0-9a-f]{40}$/.test(ref.merchant??'')||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(ref.invoiceId??'')||
    invoice?.kind!==kind||invoice.merchant!==ref.merchant||invoice.invoiceID!==ref.invoiceId||
    !/^[A-Za-z0-9_-]{1,128}$/.test(invoice.operationId??'')||
    typeof amount!=='string'||!/^[1-9][0-9]{0,19}$/.test(amount)||BigInt(amount)>18446744073709551615n||
    (kind==='invoice_refund'&&(ref.refundId!==request.refundId||invoice.refundID!==request.refundId||amount!==request.amountAtoms)))return null;
 return Object.freeze({productId:ref.productId,sourceOrder:ref.sourceOrder,intentId:ref.intentId,
  merchant:ref.merchant,invoiceId:ref.invoiceId,owner:invoice.owner,operationId:invoice.operationId,amount});
}
// Public selector only. SAME Main review association + original durable list
// are checked again; Main alone validates original Member and Pay submitOnce.
export function selectNativePayBroadcastReview(selection,originalReview,reply,pending){
 const fail=code=>{throw Object.assign(Error(code),{code});},hash=v=>typeof v==='string'&&/^0x[0-9a-f]{64}$/.test(v);
 const r=selection?.request,c=selection?.context,kind=signingKinds[r?.action];
 if(!kind||originalReview?.id!==selection.reviewId||originalReview.method!=='ynx_signPQNativeAction'||originalReview.review?.account!==c?.account)fail('NATIVE_PAY_UI_SAME_ORIGINAL_REVIEW_REQUIRED');
 const typed=originalReview.review.typedReview,invoice=originalReview.review.invoice;
 if(typed?.account!==c.account||typed.action?.kind!==kind||typed.action?.owner!==c.account||invoice?.kind!==kind||invoice.owner!==c.account||invoice.operationId!==typed.operationId)fail('NATIVE_PAY_UI_ORIGINAL_REVIEW_BINDING');
 if(r.action.startsWith('order-')){
  const binding=selection.orderBinding;
  if(!binding||binding.productId!==r.productId||binding.sourceOrder!==r.sourceOrder||
     !/^npi_[0-9a-f]{48}$/.test(binding.intentId)||binding.owner!==c.account||
     invoice.merchant!==binding.merchant||invoice.invoiceID!==binding.invoiceId||
     binding.operationId!==typed.operationId||
     invoice.actionPayload?.amount!==binding.amount||typed.action?.payload?.amount!==binding.amount||
     (kind==='invoice_terms'&&binding.merchant!==c.account)||
     (kind==='invoice_refund'&&(invoice.refundID!==r.refundId||binding.amount!==r.amountAtoms)))fail('NATIVE_PAY_UI_ORIGINAL_REVIEW_BINDING');
 }
 else if(kind==='invoice_terms'){if(invoice.merchant!==c.account||!/^npi_[0-9a-f]{48}$/.test(r.intentId??''))fail('NATIVE_PAY_UI_ORIGINAL_REVIEW_BINDING');}
 else if(invoice.merchant!==r.merchant||invoice.invoiceID!==r.invoiceId||kind==='invoice_refund'&&invoice.refundID!==r.refundId)fail('NATIVE_PAY_UI_ORIGINAL_REVIEW_BINDING');
 const result=reply?.value?.result;if(reply?.ok!==true||reply.value.status!=='success'||result?.version!==1||result.account!==c.account||result.savedLocally!==true||result.submitted!==false||result.confirmed!==false||!hash(result.transportHash)||!hash(result.memberHash)||result.transportHash===result.memberHash||result.hash!==result.transportHash||result.operationId!==typed.operationId)fail('NATIVE_PAY_UI_ORIGINAL_SIGN_RESULT_UNCONFIRMED');
 if(pending?.ok!==true||!Array.isArray(pending.value)||pending.value.length>256)fail('NATIVE_PAY_UI_ORIGINAL_SELECTOR_UNAVAILABLE');
 const matches=pending.value.filter(row=>row?.account===c.account&&row.hash===result.transportHash&&row.operationId===result.operationId&&row.kind==='pq-typed-action');
 if(matches.length!==1||matches[0].status!=='pq-signed-unsubmitted'||matches[0].canRetryExact!==false)fail('NATIVE_PAY_UI_ORIGINAL_NOT_UNSUBMITTED');
 if(matches[0].resultStorageConfirmed!==true||matches[0].resultHeldInMemory===true)fail('NATIVE_PAY_UI_ORIGINAL_STORAGE_UNCONFIRMED');
 if(r.action.startsWith('order-'))return nativePayUIRequest('order-broadcast-review',
  {productId:r.productId,sourceOrder:r.sourceOrder,kind,originalHash:result.transportHash});
 return Object.freeze({action:'broadcast-review',kind,merchant:kind==='invoice_terms'?'':r.merchant,invoiceId:kind==='invoice_terms'?'':r.invoiceId,intentId:kind==='invoice_terms'?r.intentId:'',originalHash:result.transportHash});
}

export function mountNativePayProductUI({document:doc,window:win,api,getContext,reviewPending}){
 const root=doc.createElement('dialog');root.id='native-pay-product-sheet';root.setAttribute('aria-labelledby','native-pay-product-title');
 const make=(tag,text)=>{const n=doc.createElement(tag);if(text)n.textContent=text;return n;};
 const title=make('h2','YNX Pay · 原生账单与原件'),intro=make('p','Use original merchant, invoice and order identifiers. Requests for terms, payment and refund only open Main review. Signing and broadcasting require their own original approvals. / 使用原商户、账单与订单标识；条款、付款、退款仅请求主进程审核，签名与广播另行批准。');title.id='native-pay-product-title';
 const status=make('p');status.setAttribute('role','status');const form=make('form'),select=make('select');select.setAttribute('aria-label','Pay operation / Pay 操作');
 for(const [action,text]of Object.entries(labels)){const option=make('option',text);option.value=action;select.append(option);}select.value='invoice';
 const fields=make('div'),submit=make('button','Read invoice / 读取账单');submit.type='submit';const facts=make('dl');facts.className='network-facts';const recoveries=make('div'),review=make('button','Open original Main review / 查看主进程原审核');review.type='button';review.hidden=true;
 const history=make('div');history.setAttribute('aria-live','polite');
 const cancel=make('button','Cancel held review / 取消待审核请求');cancel.type='button';const close=make('button','Close / 关闭');close.type='button';form.append(select,fields,submit);root.append(title,intro,status,form,history,facts,recoveries,review,cancel,close);doc.body.append(root);
 let epoch=0,opened=false,busy=false,ready=false,held=false,unknown=false,debt=false,touched=false,cancelFlight=null,signSelection=null,flight=null;const inputs=new Map(),unknownAccounts=new Map();
 let historyPage=null,recoveryPage=null,hashInputSequence=0;
 // Compare only with facts already shown for the same original. The check
 // lives as long as the retained selector, never in IPC or durable storage.
 const receiptSelections=new WeakMap();
 function clearRecoveries(){recoveryPage=null;recoveries.replaceChildren();}
 function clearFacts(){historyPage=null;history.replaceChildren();facts.replaceChildren();}
 function showFacts(reply,view,before,token,page=0,receivedAt=Date.now()){
  clearFacts();
  if(view.archive){
   const {text,pages}=view.archive;
   history.append(make('p',text));
   const active={before,rows:new Map()};historyPage=active;
   if(pages>1){
    const step=(label,n)=>{
     const button=make('button',label);button.type='button';button.disabled=n<0||n>=pages;
     button.addEventListener('click',()=>{
      if(historyPage!==active||button.disabled||busy||debt||held||!ready||!live(before,token))return;
      showFacts(reply,nativePayUIDisplay(reply,n),before,token,n,receivedAt);
     });
     return button;
    };
    history.append(step('Previous / 上一页',page-1),make('span',' '+(page+1)+' / '+pages+' '),step('Next / 下一页',page+1));
   }
   const rows=archivePage(reply.value.reconciliation.receipts,page);
   if(rows.length){
    const details=make('details');
    details.append(make('summary','Receipt amounts on this page / 本页逐笔金额'));
    for(const [index,row] of rows){
     const caption=receiptCaption(row);
     if(caption)details.append(make('p','['+index+'] '+caption));
     let request,snapshot;
     try{request=selectNativePayArchiveReceiptRead(reply,index);snapshot=receiptReadSnapshot(row);}catch{continue;}
     active.rows.set(request.nativeHash,snapshot);
     const original=make('p',request.nativeHash);original.dir='ltr';
     const button=make('button',row.kind==='invoice_refund'?'Read original refund receipt / 查看原退款回执':'Read original payment receipt / 查看原付款回执');button.type='button';
     button.addEventListener('click',()=>{
      if(historyPage!==active||button.disabled||busy||debt||held||!ready||!live(before,token))return;
      const now=Date.now();
      if(now<receivedAt||now-receivedAt>=receiptReadMs){button.disabled=true;status.textContent='Receipt selection expired. Read the original archive again. / 选择已过期，请重新读取原订单归档。';return;}
      try{
       const current=selectNativePayArchiveReceiptRead(reply,index);
       if(JSON.stringify(current)!==JSON.stringify(request)||!matchesReceipt(reply.value.reconciliation.receipts[index],snapshot))throw Error();
      }catch{button.disabled=true;status.textContent='Original receipt changed. Read the original archive again. / 原回执信息已变化，请重新读取归档。';return;}
      button.disabled=true;void run(request,true,snapshot);
     });
     details.append(original,button);
    }
    history.append(details);
   }
  }else if(!view.failed&&reply.value.queryOnly===true){
   const caption=receiptCaption(reply.value.archiveReceipt);
   if(caption)history.append(make('p',caption));
  }
  for(const [key,value]of view.facts){
   const dt=make('dt',key),dd=make('dd',value);dd.dir='ltr';facts.append(dt,dd);
  }
  facts.scrollTop=0;
 }
 const retainUnknown=(account,items=[])=>{if(!unknownAccounts.has(account)||items.length)unknownAccounts.set(account,items);};
 const context=()=>getContext(),live=(before,token)=>{const after=context();return opened&&epoch===token&&typeof before.account==='string'&&/^0x[0-9a-f]{40}$/.test(before.account)&&before.account===after.account&&before.keyRevision===after.keyRevision&&!after.locked&&after.focused!==false;};
 // Readiness is read-only: locked/empty contexts may explain refusal, but cannot enable an operation.
 const readinessCurrent=(before,token)=>{const after=context();return opened&&epoch===token&&before.account===after.account&&before.keyRevision===after.keyRevision&&before.locked===after.locked&&before.focused===after.focused;};
 function paint(){submit.disabled=!ready||busy||held||unknown||debt;select.disabled=busy||held||unknown||debt;for(const input of inputs.values())input.disabled=select.disabled;cancel.disabled=!!cancelFlight;close.disabled=!!cancelFlight;}
 function fieldForm(){fields.replaceChildren();inputs.clear();for(const name of NATIVE_PAY_UI_ACTIONS[select.value]){const label=make('label',fieldLabels[name]),input=make('input');input.id='native-pay-'+name;input.maxLength=256;input.autocomplete='off';input.spellcheck=false;input.required=true;label.setAttribute('for',input.id);fields.append(label,input);inputs.set(name,input);}if(select.value==='order-reconcile-operation')fields.append(make('p','Use the retained original native hash. Reconciliation does not create or resend a Member. A lost reply permits only original queries, never an automatic repeat. / 仅使用已保留的原生哈希；对账不创建或重发 Member。回执丢失后仅查询原件，不自动重复对账。'));submit.textContent=labels[select.value];paint();}
 function showRecoveries(items,before,token){
  clearRecoveries();const page={before,items};recoveryPage=page;
  for(const item of items){
   if(isOriginalRead(item.action)){
    const reference=make('p',NATIVE_PAY_UI_ACTIONS[item.action].map(key=>fieldLabels[key]+' · '+item[key]).join(' · '));
    reference.dir='ltr';recoveries.append(reference);
   }
   const button=make('button',labels[item.action]);button.type='button';
   button.addEventListener('click',()=>{if(recoveryPage===page&&live(before,token))void run(item,true);});
   recoveries.append(button);
   if(item.action==='reconcile-archive'){
    let original;try{original=nativePayUIRequest('reconcile-archive',item);}catch{continue;}
    const form=make('form'),id='native-pay-known-hash-'+(++hashInputSequence),label=make('label','Existing original native hash (not ABCI hash) / 已有原生哈希（非 ABCI 哈希）');
    const input=make('input');input.id=id;input.maxLength=66;input.autocomplete='off';input.spellcheck=false;input.required=true;label.setAttribute('for',id);
    const read=make('button','Read receipt for this original hash / 用此原生哈希读取回执');read.type='submit';
    const note=make('p','Use only a hash you already hold for this same order. Only the original receipt is read; UNKNOWN is unchanged. / 仅填写你已持有的同一订单原生哈希。只读原回执，不改变未知状态。');
    const error=make('p');error.setAttribute('role','status');form.setAttribute('aria-label','Read a known original receipt / 读取已知原回执');
    let revision=0,consumed=false;const enteredAt=Date.now();
    input.addEventListener('input',()=>{revision++;if(!consumed&&recoveryPage===page)error.textContent='';});
    form.addEventListener('submit',event=>{
     event.preventDefault();
     if(consumed||recoveryPage!==page||busy||debt||held||!ready||!live(before,token))return;
     const now=Date.now();
     if(now<enteredAt||now-enteredAt>=receiptReadMs){read.disabled=true;error.textContent='Hash entry expired. Read the original archive again above. / 输入页已过期，请使用上方入口重新核对原归档。';return;}
     let request;const nativeHash=input.value,selectedRevision=revision;
     try{request=nativePayUIRequest('recover-archive',{...original,nativeHash});}catch{error.textContent='Enter the exact original native hash: 0x and 64 lowercase hexadecimal characters. / 请填写原生哈希：0x 加 64 位小写十六进制字符。';return;}
     consumed=true;input.disabled=true;read.disabled=true;
     // The input is a public selector only. Main must validate this exact hash
     // against the same original product/order/invoice under a fresh Source.
     const binding=Object.freeze({current:()=>revision===selectedRevision&&input.value===nativeHash});
     void run(request,true,null,binding);
    });
    form.append(note,label,input,read,error);recoveries.append(form);
   }
  }
 }
 select.addEventListener('change',fieldForm);fieldForm();
 async function invalidate(reason='Pay context changed. Original results are retained. / Pay 上下文已变更，原结果保留。'){
  if(busy&&flight){retainUnknown(flight.account,flight.retainedReads??flight.reads);unknown=true;}epoch++;ready=false;busy=false;held=false;signSelection=null;review.hidden=true;clearFacts();clearRecoveries();for(const input of inputs.values())input.value='';status.textContent=reason;
  if(cancelFlight)return cancelFlight;
  if(!touched){paint();return true;}
  if(typeof api.nativePayCancel!=='function'){debt=true;status.textContent='Cancel unavailable; cleanup is unconfirmed. / 无取消接口，清理未确认。';paint();return false;}
  cancelFlight=(async()=>{try{const reply=await api.nativePayCancel();if(reply?.ok!==true||reply.value?.cancelled!==true||reply.value?.originalRetained!==true)throw Error();debt=false;touched=false;return true;}catch{debt=true;status.textContent='Cancellation failed or is unconfirmed. Keep original records; do not retry the operation. / 取消失败或未确认，请保留原记录，勿重试业务。';return false;}finally{cancelFlight=null;paint();}})();paint();return cancelFlight;
 }
 async function run(request,recovery=false,receiptSelection=null,hashEntry=null){
  if(busy||debt||!ready||held||(!recovery&&unknown))return;
  const before=context(),token=epoch;
  if(!live(before,token))return;
  // This is an immutable renderer selector, not a receipt, Source or journal.
  // Main must obtain the current account's Source again for each explicit click.
  let reads=isOriginalRead(request.action)?[request]:[],retainedReads=null,interrupted=null;
  const selectedRows=new Map();
  if(request.action==='recover-archive'||request.action==='reconcile-archive'){
   // Keep the existing order lookup when opening one receipt, even if the
   // aggregate was complete. Reuse only a previously offered selector for
   // this exact invoice; never derive one from a receipt or a hash.
   const prior=unknownAccounts.get(before.account)??[];
   const sameOrder=item=>NATIVE_PAY_UI_ACTIONS['reconcile-archive'].every(key=>item?.[key]===request[key]);
   const samePageAccount=page=>page?.before.account===before.account&&page.before.keyRevision===before.keyRevision;
   const visible=samePageAccount(recoveryPage)?recoveryPage.items:[];
   for(const item of [...prior,...visible]){
    const selection=receiptSelections.get(item);
    if(selection?.account===before.account&&sameOrder(item))selectedRows.set(item.nativeHash,selection);
   }
   if(request.action==='recover-archive'){
    const displayed=samePageAccount(historyPage)?historyPage.rows.get(request.nativeHash):null;
    const original=selectedRows.get(request.nativeHash)?.snapshot??(sameOrder(displayed)?displayed:null);
    if(original&&receiptSelection&&!matchesReceipt(receiptSelection,original)){
     status.textContent='Original receipt changed. Read the original archive again. / 原回执信息已变化，请重新读取归档。';return;
    }
    receiptSelection=original??receiptSelection;
   }
   const aggregate=(recovery||receiptSelection)&&request.action==='recover-archive'&&visible.find(item=>
    item.action==='reconcile-archive'&&sameOrder(item));
   // A subsequent explicit GET may itself be interrupted. Preserve all
   // unresolved references for this account without storing successful
   // navigation as another pending operation.
   retainedReads=uniqueSelectors([...prior,...(aggregate?[aggregate]:[]),...reads]);
   reads=retainedReads.filter(item=>isOriginalRead(item.action));
   // Keep the last detail while returning to the order. Only a lost,
   // interrupted or contradictory lookup needs this extra reference.
   interrupted=request.action==='reconcile-archive'&&selectedRows.size
    ?uniqueSelectors([...retainedReads,...Array.from(selectedRows.values(),row=>row.request)]):retainedReads;
   if(interrupted.length>8){status.textContent='Keep the existing recovery references. Read an original recovery below first. / 请保留已有恢复标识，先使用下方原件查询。';return;}
   if(receiptSelection)receiptSelections.set(request,{account:before.account,request,snapshot:receiptSelection});
  }
  const owner={account:before.account,reads:interrupted?.filter(item=>isOriginalRead(item.action))??reads,retainedReads:interrupted};
  flight=owner;busy=true;touched=true;clearFacts();clearRecoveries();review.hidden=true;paint();status.textContent='Reading original Pay result… / 正在读取原 Pay 结果…';
  try{const reply=await api.nativePayInvoke(request);if(!live(before,token))return;
   if(hashEntry&&!hashEntry.current()){
    unknown=true;retainUnknown(before.account,owner.retainedReads??owner.reads);
    showRecoveries(owner.reads,before,token);status.textContent='Hash input changed. The original reply was not displayed. Use only the retained original queries. / 哈希输入已变化，本次回复未显示；请仅使用保留的原件查询。';return;
   }
   if((hashEntry||receiptSelection)&&reply?.ok===true&&reply.value?.ok===true){
    const value=reply.value,row=value.archiveReceipt;
    if(value.queryOnly!==true||value.approvalRequired!==false||value.walletRequest||!row||
       ['productId','sourceOrder','merchant','invoiceId','nativeHash'].some(key=>value.reference?.[key]!==request[key]||row[key]!==request[key]))throw Error('Original hash receipt response changed.');
    if(receiptSelection&&!matchesReceipt(row,receiptSelection))throw Error('Original receipt response changed.');
   }
   if(request.action==='reconcile-archive'&&selectedRows.size&&reply?.ok===true&&reply.value?.ok===true){
    const archive=reply.value.reconciliation;
    if(!archiveSummary(reply.value)||NATIVE_PAY_UI_ACTIONS['reconcile-archive'].some(key=>archive[key]!==request[key]))throw Error('Original archive changed.');
    for(const row of archive.receipts){
     const selected=selectedRows.get(row.nativeHash);
     if(selected&&!matchesReceipt(row,selected.snapshot))throw Error('Original archive receipt changed.');
    }
   }
   const view=nativePayUIDisplay(reply);unknown=unknown||view.unknown;held=view.review;signSelection=view.review&&reply.value.walletRequest.method==='ynx_signPQNativeAction'&&Object.hasOwn(signingKinds,request.action)?{reviewId:reply.value.walletRequest.id,request,context:before,token,consumed:false,orderBinding:request.action.startsWith('order-')?orderReviewBinding(request,reply.value):null}:null;showFacts(reply,view,before,token);clearRecoveries();review.hidden=!view.review;
   status.textContent=(view.failed||view.unknown)?'Pay failed or outcome UNKNOWN. No automatic retry; use only original recovery below. / Pay 失败或结果未知，不自动重试；仅用下列原件恢复。':view.review?'Original Main review requested; nothing is approved by this screen. / 已请求主进程原审核，本页面未批准任何操作。':'Original Pay query completed. This is not payment or consensus finality. / 原 Pay 查询已返回，不代表付款或共识最终性。';
   const options=reads.length?(view.failed?owner.reads:reads):view.recoveries;
   if(view.unknown)retainUnknown(before.account,(view.failed?interrupted:retainedReads)??options);
   if(unknown&&!view.unknown)status.textContent+=' Original outcome remains UNKNOWN. / 原结果仍未知。';
   showRecoveries(options,before,token);
  }catch(error){
   if(live(before,token)){
    clearFacts();unknown=true;retainUnknown(before.account,owner.retainedReads??owner.reads);
    showRecoveries(owner.retainedReads?owner.reads:unknownAccounts.get(before.account),before,token);
    status.textContent=(error.code?error.code+' · ':'')+'Original result is unconfirmed. Preserve references; no automatic retry or new signature. / 原结果未确认，请保留标识；不自动重试或重新签名。';
   }
  }
  finally{if(flight===owner)flight=null;if(live(before,token)){busy=false;paint();}}
 }
 form.addEventListener('submit',event=>{event.preventDefault();try{const request=nativePayUIRequest(select.value,Object.fromEntries([...inputs].map(([k,v])=>[k,v.value])));void run(request);}catch(error){status.textContent=error.message;}});
 review.addEventListener('click',()=>{if(held&&!debt&&!context().locked){root.close();reviewPending?.();}});
 cancel.addEventListener('click',()=>void invalidate('Cancel requested. Original results remain retained. / 已请求取消，原结果仍保留。'));
 async function closeSheet(){if(await invalidate('Closing original Pay review… / 正在关闭原 Pay 审核…')){opened=false;root.close();}}
 close.addEventListener('click',()=>void closeSheet());root.addEventListener('cancel',event=>{event.preventDefault();void closeSheet();});
 win?.addEventListener('blur',()=>{if(opened)void invalidate();});win?.addEventListener('pagehide',()=>{if(opened)void invalidate();});
 doc.addEventListener?.('visibilitychange',()=>{if(opened&&doc.visibilityState==='hidden')void invalidate();});
 return Object.freeze({async open(){if(opened){if(!root.open)root.showModal();return;}opened=true;epoch++;root.showModal();ready=false;held=false;unknown=unknownAccounts.has(context()?.account);status.textContent='Checking Pay readiness… / 正在检查 Pay 就绪状态…';paint();
   if(debt){status.textContent='Prior cancellation remains unconfirmed. Use Cancel; no new request. / 之前取消未确认，请先取消，不发新请求。';return;}
   if(['nativePayStatus','nativePayInvoke','nativePayCancel'].some(k=>typeof api[k]!=='function')){status.textContent='Native Pay normal entry is unavailable in this build. / 本版本没有原生 Pay 正常入口。';return;}
   const before=context(),token=epoch;try{const reply=await api.nativePayStatus();if(!readinessCurrent(before,token))return;if(reply?.ok!==true||reply.value?.normalMainEntry!==true||reply.value?.paymentAuthorized!==false)throw Error();ready=reply.value.canRequest===true&&live(before,token);status.textContent=ready?(unknown?'Original outcome remains UNKNOWN. Use only the retained original recovery; no automatic retry. / 原结果仍未知，仅核对已保留原件，不自动重试。':'Enter the original identifiers. A Source is acquired for each request. / 请输入原始标识，每次请求独立获取原 Source。'):typeof before.account!=='string'||!/^0x[0-9a-f]{40}$/.test(before.account)?'Create or import an account, then unlock Wallet before requesting Pay. / 请先创建或导入账户并解锁钱包，再请求 Pay。':before.locked||before.focused===false?'Unlock and focus Wallet before requesting Pay. / 请先解锁并保持钱包前台。':'Pay is not ready for a request. No operation was sent. / Pay 暂未就绪，未发送任何业务请求。';if(ready&&unknown)showRecoveries(unknownAccounts.get(before.account)??[],before,token);paint();}catch{if(readinessCurrent(before,token))status.textContent='Pay readiness unconfirmed. / Pay 就绪状态未确认。';}},async observeOriginalDecision(originalReview,action,reply){
   const selected=signSelection;if(!selected||selected.consumed||originalReview?.id!==selected.reviewId||!live(selected.context,selected.token))return false;selected.consumed=true;
   if(action!=='approve'){held=false;review.hidden=true;status.textContent='Original signing review declined. No broadcast requested. / 原签名审核已拒绝，未请求广播。';paint();return false;}
   try{
    if(typeof api.pendingTransactions!=='function')throw Object.assign(Error(),{code:'NATIVE_PAY_UI_ORIGINAL_SELECTOR_UNAVAILABLE'});
    const pending=await api.pendingTransactions();if(!live(selected.context,selected.token))return false;
    const request=selectNativePayBroadcastReview(selected,originalReview,reply,pending);held=false;review.hidden=true;clearRecoveries();
    const original=make('p',request.kind+' · ABCI '+request.originalHash);original.dir='ltr';const button=make('button','Request separate original broadcast review / 请求独立原广播审核');button.type='button';
    button.addEventListener('click',()=>{if(live(selected.context,selected.token)){button.disabled=true;void run(request);}});recoveries.append(original,button);
    status.textContent='Original signed result is retained and unsubmitted. This only requests a separate Main broadcast review; nothing is sent automatically. / 原签名结果已保留且未提交；下一步仅请求独立主进程广播审核，不自动发送。';paint();
    if(!root.open&&!doc.querySelector?.('dialog[open]'))root.showModal();return true;
   }catch(error){if(live(selected.context,selected.token)){held=true;unknown=true;retainUnknown(selected.context.account);review.hidden=true;status.textContent=(error.code??'NATIVE_PAY_UI_ORIGINAL_SELECTOR_UNCONFIRMED')+' · Original retained; no broadcast candidate can be confirmed. / 原件保留，无法确认可提交原件。';paint();}return false;}
  },invalidate:()=>opened?invalidate():Promise.resolve(true),close:closeSheet,element:root});
}
