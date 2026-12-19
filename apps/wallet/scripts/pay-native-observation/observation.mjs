// Portable public DATA observation. No Node, HTTP, filesystem, crypto, session,
// approval or credential port. Actual qualified Native producers are not supplied.
const unavailable=()=>{throw Object.assign(Error('NATIVE_PAY_MOBILE_DATA_UNAVAILABLE'),{code:'NATIVE_PAY_MOBILE_DATA_UNAVAILABLE'});};
function utf8Size(text){
 let n=0;for(let i=0;i<text.length;i++){const c=text.charCodeAt(i);if(c<128)n++;else if(c<2048)n+=2;else if(c>=0xd800&&c<=0xdbff){const d=text.charCodeAt(++i);if(!(d>=0xdc00&&d<=0xdfff))unavailable();n+=4;}else{if(c>=0xdc00&&c<=0xdfff)unavailable();n+=3;}}return n;
}
// JSON text is the only DATA ingress. Do not remove this boundary: Hermes
// has no equivalent of Node util.types.isProxy for arbitrary object input.
function readJSON(text,maxBytes=4*1024*1024){
 if(typeof text!=='string'||text.length>maxBytes||utf8Size(text)>maxBytes)unavailable();
 let at=0,nodes=0;const ws=()=>{while(/[ \t\r\n]/.test(text[at]??'!'))at++;};
 function string(){const start=at++;while(at<text.length){const c=text[at++];if(c==='"')return JSON.parse(text.slice(start,at));if(c==='\\')at++;}unavailable();}
 function value(depth=0){
  if(++nodes>131072||depth>32)unavailable();ws();const c=text[at];
  if(c==='{'){at++;ws();const keys=new Set();if(text[at]==='}'){at++;return;}while(true){ws();if(text[at]!=='"')unavailable();const key=string();if(keys.has(key))unavailable();keys.add(key);ws();if(text[at++]!==':')unavailable();value(depth+1);ws();const end=text[at++];if(end==='}')return;if(end!==',')unavailable();}}
  else if(c==='['){at++;ws();if(text[at]===']'){at++;return;}while(true){value(depth+1);ws();const end=text[at++];if(end===']')return;if(end!==',')unavailable();}}
  else if(c==='"')string();else{const token=/^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.exec(text.slice(at));if(!token)unavailable();at+=token[0].length;}
 }
 value();ws();if(at!==text.length)unavailable();return JSON.parse(text);
}

// Private JSON-decoded objects only; never expose these object-taking helpers.
const orderDATA=(()=>{
const fail=()=>{throw Object.assign(Error('NATIVE_PAY_ORIGINAL_PRODUCT_INTENT_INVALID'),{code:'NATIVE_PAY_ORIGINAL_PRODUCT_INTENT_INVALID'});};
const fields=['productId','sourceOrder','merchant','recipient','genesis','nativeChainId','assetId','unitVersion','amountAtoms','domainData'];
const uint=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(value)&&BigInt(value)<=18446744073709551615n;
const positiveUint=value=>value!=='0'&&uint(value);
function descriptors(value,domain=false){
 if(!value||Object.getPrototypeOf(value)!==Object.prototype&&!(domain&&Object.getPrototypeOf(value)===null))fail();
 const d=Object.getOwnPropertyDescriptors(value);
 if(Reflect.ownKeys(d).some(k=>typeof k!=='string'||!Object.hasOwn(d[k],'value')||!d[k].enumerable))fail();
 return d;
}
// A detached bounded copy of original product DATA, never a Source brand or
// approval. Reading this object cannot execute getters/toJSON/proxy traps.
function nativeInvoiceProductIntentData(value){
 const d=descriptors(value),keys=Object.keys(d);
 if(fields.some(k=>!Object.hasOwn(d,k))||keys.some(k=>!fields.includes(k)&&k!=='storeId'))fail();
 const out={};for(const k of keys)if(k!=='domainData'){if(typeof d[k].value!=='string')fail();out[k]=d[k].value;}
 const id=v=>/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(v??'');
 if(!id(out.productId)||!id(out.sourceOrder)||out.storeId!==undefined&&!id(out.storeId)||
  !/^0x[0-9a-f]{40}$/.test(out.merchant)||!/^0x[0-9a-f]{40}$/.test(out.recipient)||
  !/^[0-9a-f]{64}$/.test(out.genesis)||!positiveUint(out.nativeChainId)||!positiveUint(out.amountAtoms)||out.assetId!=='YNXT'||out.unitVersion!=='1')fail();
 let nodes=0;const seen=new Set();
 function copy(v,depth=0){
  if(++nodes>4096||depth>16)fail();
  if(v===null||typeof v==='string'||typeof v==='boolean')return v;
  if(typeof v==='number'){if(!Number.isFinite(v))fail();return v;}
  if(!v||typeof v!=='object'||seen.has(v))fail();
  seen.add(v);let result;
  if(Array.isArray(v)){
   const d=Object.getOwnPropertyDescriptors(v),n=d.length.value;
   if(Reflect.ownKeys(d).length!==n+1)fail();result=[];
   for(let i=0;i<n;i++){const p=d[String(i)];if(!p||!Object.hasOwn(p,'value')||!p.enumerable)fail();result.push(copy(p.value,depth+1));}
  }else{const d=descriptors(v,true);result=Object.create(null);for(const k of Object.keys(d))result[k]=copy(d[k].value,depth+1);}
  seen.delete(v);return Object.freeze(result);
 }
 descriptors(d.domainData.value,true);out.domainData=copy(d.domainData.value);
 if(utf8Size(JSON.stringify(out.domainData))>64*1024)fail();
 // Fixed top-level order also keeps original create and lookup bodies equal.
 return Object.freeze(Object.fromEntries(['productId','storeId',...fields.slice(1)].filter(k=>out[k]!==undefined).map(k=>[k,out[k]])));
}

function assertNativeInvoiceIntentView(value,original){
 const request=nativeInvoiceProductIntentData(original),saved=nativeInvoiceProductIntentData(value?.request);
 if(JSON.stringify(saved)!==JSON.stringify(request)||!/^npi_[0-9a-f]{48}$/.test(value?.intentId??'')||value.originalOperation!==value.intentId||
  value.merchant!==request.merchant||!['PREPARED','ISSUED'].includes(value.state)||typeof value.phase!=='string'||!value.phase||value.phase.length>96||
  value.terms?.recipient!==request.recipient||value.terms.amountAtoms!==request.amountAtoms||value.terms.assetId!==request.assetId||value.terms.unitVersion!==request.unitVersion)fail();
 return value;
}

// Detached selector DATA for one original order continuation. This does not
// grant Source, choose terms, or verify a receipt. The original service and
// Main still own those decisions; every later read is checked against this
// exact captured request, not a renderer-supplied merchant/invoice pair.
function nativeInvoiceOrderBindingDATA(value,original){
 const request=nativeInvoiceProductIntentData(original),d=descriptors(value),get=k=>d[k]?.value;
 const saved=nativeInvoiceProductIntentData(get('request'));
 const td=descriptors(get('terms')),keys=['invoiceId','sessionId','recipient','payer','assetId','unitVersion','feeRule','keyEpoch','revision','amountAtoms','maxFeeAtoms','expiresAtHeight'];
 if(Reflect.ownKeys(td).length!==keys.length||keys.some(k=>typeof td[k]?.value!=='string'))fail();
 const terms=Object.freeze(Object.fromEntries(keys.map(k=>[k,td[k].value]))),id=v=>/^[a-z0-9][a-z0-9._:-]{0,63}$/.test(v),hash=v=>typeof v==='string'&&/^0x[0-9a-f]{64}$/.test(v);
 const termsNativeHash=get('termsNativeHash')??'',termsAbciHash=get('termsAbciHash')??'';
 if(JSON.stringify(saved)!==JSON.stringify(request)||request.productId!=='shop.order'||!request.storeId||
  !/^npi_[0-9a-f]{48}$/.test(get('intentId')??'')||get('originalOperation')!==get('intentId')||get('merchant')!==request.merchant||
  !['PREPARED','ISSUED'].includes(get('state'))||typeof get('phase')!=='string'||!/^[a-z_]{1,96}$/.test(get('phase'))||
  typeof get('signingMessageHash')!=='string'||!/^[0-9a-f]{64}$/.test(get('signingMessageHash'))||
  !id(terms.invoiceId)||!id(terms.sessionId)||terms.recipient!==request.recipient||
  terms.payer!==''&&!/^0x[0-9a-f]{40}$/.test(terms.payer)||terms.assetId!==request.assetId||terms.unitVersion!==request.unitVersion||terms.amountAtoms!==request.amountAtoms||
  terms.feeRule!=='native-transfer-fee-one/v1'||terms.maxFeeAtoms!=='1'||!['keyEpoch','revision','expiresAtHeight'].every(k=>positiveUint(terms[k]))||
  !(termsNativeHash===''&&termsAbciHash===''||hash(termsNativeHash)&&hash(termsAbciHash))||
  get('state')==='ISSUED'&&!hash(termsNativeHash))fail();
 return Object.freeze({original:request,intentId:get('intentId'),originalOperation:get('originalOperation'),merchant:request.merchant,
  state:get('state'),phase:get('phase'),signingMessageHash:get('signingMessageHash'),termsNativeHash,termsAbciHash,terms});
}
function assertNativeInvoiceOrderIntentDATA(value,expected){
 const observed=nativeInvoiceOrderBindingDATA(value,expected.original);
 if(['intentId','merchant','state','phase','signingMessageHash','termsNativeHash','termsAbciHash'].some(k=>observed[k]!==expected[k])||JSON.stringify(observed.terms)!==JSON.stringify(expected.terms))
  throw Object.assign(Error('NATIVE_PAY_ORIGINAL_ORDER_BINDING'),{code:'NATIVE_PAY_ORIGINAL_ORDER_BINDING'});
 return value;
}
function assertNativeInvoiceOrderBillDATA(value,expected,allowPendingTerms=false){
 const d=descriptors(value),original=expected.original,terms=expected.terms;
 const selected={merchant:original.merchant,invoiceId:terms.invoiceId,sessionId:terms.sessionId,sourceOrder:original.sourceOrder,
  genesis:original.genesis,nativeChainId:original.nativeChainId,assetId:original.assetId,unitVersion:original.unitVersion,
  principalAtoms:original.amountAtoms,feeRule:terms.feeRule,maxFeeAtoms:terms.maxFeeAtoms,expiresAtHeight:terms.expiresAtHeight,termsNativeHash:expected.termsNativeHash,termsHash:expected.signingMessageHash};
 const pending=allowPendingTerms&&expected.state==='PREPARED'&&/^0x[0-9a-f]{64}$/.test(expected.termsNativeHash);
 const invalid=()=>Object.assign(Error('NATIVE_PAY_ORIGINAL_ORDER_BINDING'),{code:'NATIVE_PAY_ORIGINAL_ORDER_BINDING'});
 if(expected.state!=='ISSUED'&&!pending||Object.entries(selected).some(([key,v])=>d[key]?.value!==v))throw invalid();
 const paid=d.paidAtoms?.value,refunded=d.refundedAtoms?.value,net=d.netPaidAtoms?.value;
 if(!uint(paid)||!uint(refunded)||!uint(net)||BigInt(refunded)>BigInt(paid)||BigInt(net)!==BigInt(paid)-BigInt(refunded))throw invalid();
 const committed=d.status?.value==='committed_paid';
 const knownRefundStatus=refunded==='0'?'none':refunded===paid?'refunded':'partial_refund';
 if(paid!==(committed?original.amountAtoms:'0')||pending&&committed||
  d.refundStatus?.value!=='unknown'&&d.refundStatus?.value!==knownRefundStatus)throw invalid();
 return value;
}
// The retained original operation, never an ABCI hash retargeted as a native
// hash. No Member is decoded/replaced and no approval is constructed here.
function nativeInvoiceOrderOperationDATA(value,expected,nativeHash){
 assertNativeInvoiceOrderBillDATA(value,expected,true);
 const d=descriptors(value),operations=descriptors(d.operations?.value),saved=operations[nativeHash]?.value;
 if(!saved)throw Object.assign(Error('NATIVE_PAY_ORIGINAL_HASH_REQUIRED'),{code:'NATIVE_PAY_ORIGINAL_HASH_REQUIRED'});
 const op=descriptors(saved),keys=['merchant','invoiceId','nativeHash','abciHash','kind','owner','status'];
 const out=Object.fromEntries(keys.map(k=>[k,op[k]?.value]));
 if(out.nativeHash!==nativeHash||out.merchant!==expected.merchant||out.invoiceId!==expected.terms.invoiceId||
  !/^0x[0-9a-f]{64}$/.test(out.abciHash??'')||!['invoice_terms','invoice_settle','invoice_refund'].includes(out.kind)||
  !['unknown','submitted','confirmed','confirmed_failed'].includes(out.status)||!/^0x[0-9a-f]{40}$/.test(out.owner??'')||
  out.kind==='invoice_terms'&&(nativeHash!==expected.termsNativeHash||out.owner!==expected.merchant||out.abciHash!==expected.termsAbciHash)||
  out.kind==='invoice_refund'&&out.owner!==expected.merchant||
  out.kind==='invoice_settle'&&(out.owner===expected.merchant||expected.terms.payer!==''&&out.owner!==expected.terms.payer)||
  out.kind!=='invoice_terms'&&expected.state!=='ISSUED')
  throw Object.assign(Error('NATIVE_PAY_ORIGINAL_OPERATION_CHANGED'),{code:'NATIVE_PAY_ORIGINAL_OPERATION_CHANGED'});
 return Object.freeze(out);
}
function assertNativeInvoiceOriginalOperationDATA(value,original){
 const d=descriptors(value);
 if(['merchant','invoiceId','nativeHash','abciHash','kind','owner'].some(k=>d[k]?.value!==original[k])||
  !['unknown','submitted','confirmed','confirmed_failed'].includes(d.status?.value)||
  ['confirmed','confirmed_failed'].includes(original.status)&&d.status?.value!==original.status)
  throw Object.assign(Error('NATIVE_PAY_ORIGINAL_OPERATION_CHANGED'),{code:'NATIVE_PAY_ORIGINAL_OPERATION_CHANGED'});
 return value;
}

return Object.freeze({nativeInvoiceProductIntentData,nativeInvoiceOrderBindingDATA,assertNativeInvoiceOrderBillDATA,nativeInvoiceOrderOperationDATA});
})();

// Private JSON-decoded objects only; never expose these object-taking helpers.
const archiveDATA=(()=>{
const fail=()=>{throw Object.assign(Error('NATIVE_PAY_ARCHIVE_RECEIPT_BINDING'),{code:'NATIVE_PAY_ARCHIVE_RECEIPT_BINDING'});};
const hash=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const nativeHash=value=>typeof value==='string'&&/^0x[0-9a-f]{64}$/.test(value);
const uint=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(value)&&BigInt(value)<=18446744073709551615n;
const common=['version','productId','storeId','sourceOrder','merchant','invoiceId','genesis','nativeChainId','principalAtoms','paidAtoms','refundedAtoms','netPaidAtoms','proofVerification','dataOnly','queryOnly','canRetry','SourceAdmission','nativeGrant'];
const executionFields=['executionIndex','executionMember','executionEvent','assetId','unitVersion'];
const receiptFields=[...common,'sessionId','nativeHash','abciHash','kind','status','archiveDigest','termsHash','settlementNativeHash','eventClaim','executionHeight',...executionFields,'refundId','payer','recipient'];
const receiptOptional=['storeId','settlementNativeHash','eventClaim',...executionFields,'refundId','payer','recipient'];
function data(value,fields,optional=[]){
 if(!value||Object.getPrototypeOf(value)!==Object.prototype)fail();
 const descriptors=Object.getOwnPropertyDescriptors(value),keys=Reflect.ownKeys(descriptors);
 if(keys.some(k=>typeof k!=='string'||!fields.includes(k)||!descriptors[k].enumerable||!Object.hasOwn(descriptors[k],'value'))||fields.some(k=>!optional.includes(k)&&!Object.hasOwn(descriptors,k)))fail();
 return Object.fromEntries(keys.map(k=>[k,descriptors[k].value]));
}
function bound(value,original,ref){
 for(const key of ['productId','sourceOrder','merchant','genesis','nativeChainId'])if(value[key]!==original[key])fail();
 if(value.storeId!==original.storeId||value.invoiceId!==ref.invoiceId||value.merchant!==ref.merchant||value.dataOnly!==true||value.queryOnly!==true||value.canRetry!==false||value.SourceAdmission!==false||value.nativeGrant!==false||value.proofVerification!=='original-independent-core-verifier')fail();
 for(const key of ['principalAtoms','paidAtoms','refundedAtoms','netPaidAtoms'])if(!uint(value[key]))fail();
 if(BigInt(value.paidAtoms)<BigInt(value.refundedAtoms)||BigInt(value.netPaidAtoms)!==BigInt(value.paidAtoms)-BigInt(value.refundedAtoms))fail();
}
function arrayData(value){
 if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype)fail();
 const d=Object.getOwnPropertyDescriptors(value),size=d.length.value;
 if(size>1024||Reflect.ownKeys(d).length!==size+1)fail();const result=[];
 for(let i=0;i<size;i++){const field=d[String(i)];if(!field?.enumerable||!Object.hasOwn(field,'value'))fail();result.push(field.value);}
 return result;
}
// Schema/binding checks on the original qualified Go reader's compact public
// DATA. No JS signature codec, trust anchor, receipt verifier or grant is added.
function nativeArchiveReceiptData(value,original,ref){
 const out=data(value,receiptFields,receiptOptional);bound(out,original,ref);
 if(out.version!=='ynx.pay.native.archive-receipt/v1'||out.nativeHash!==ref.nativeHash||!nativeHash(out.nativeHash)||!nativeHash(out.abciHash)||!hash(out.archiveDigest)||!hash(out.termsHash)||!['invoice_settle','invoice_refund'].includes(out.kind)||!['confirmed','confirmed_failed'].includes(out.status)||!uint(out.executionHeight)||BigInt(out.executionHeight)===0n||typeof out.sessionId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(out.sessionId))fail();
 if(out.status==='confirmed'){
  if(!hash(out.eventClaim)||out.paidAtoms!==original.amountAtoms)fail();
  if(out.kind==='invoice_settle'&&(out.principalAtoms!==original.amountAtoms||out.refundedAtoms!=='0'))fail();
  if(out.kind==='invoice_refund'&&(!nativeHash(out.settlementNativeHash)||BigInt(out.principalAtoms)>BigInt(out.paidAtoms)))fail();
 }else if(['principalAtoms','paidAtoms','refundedAtoms','netPaidAtoms'].some(k=>out[k]!=='0')||out.eventClaim!==undefined)fail();
 // Older compact read DATA remains displayable. New execution/detail fields
 // form one checked projection; they cannot be partially spliced or inferred.
 if(executionFields.some(k=>Object.hasOwn(out,k))||['refundId','payer','recipient'].some(k=>Object.hasOwn(out,k))){
  if(executionFields.some(k=>!Object.hasOwn(out,k))||out.assetId!==original.assetId||out.unitVersion!==original.unitVersion||['executionIndex','executionMember','executionEvent'].some(k=>!uint(out[k])||BigInt(out[k])>4294967295n)||out.executionEvent!=='0')fail();
  if(out.status==='confirmed'){
   if(!/^0x[0-9a-f]{40}$/.test(out.payer??'')||!/^0x[0-9a-f]{40}$/.test(out.recipient??'')||out.payer===out.merchant)fail();
   if(out.kind==='invoice_settle'&&(out.refundId!==undefined||out.recipient!==original.recipient||out.settlementNativeHash!==out.nativeHash))fail();
   if(out.kind==='invoice_refund'&&(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(out.refundId??'')||out.recipient!==out.payer))fail();
  }else if(['refundId','payer','recipient'].some(k=>Object.hasOwn(out,k)))fail();
 }
 return Object.freeze(out);
}
function nativeArchiveReconciliationData(value,original,ref){
 const out=data(value,[...common,'receipts','pendingOriginals','completeKnownOriginals'],['storeId']);bound(out,original,ref);
 if(out.version!=='ynx.pay.native.archive-reconciliation/v1'||out.principalAtoms!==original.amountAtoms)fail();
 const receipts=arrayData(out.receipts).map(row=>{const safe=data(row,receiptFields,receiptOptional);return nativeArchiveReceiptData(safe,original,{...ref,nativeHash:safe.nativeHash});}),pending=arrayData(out.pendingOriginals);
 const hashes=new Set(receipts.map(row=>row.nativeHash));
 if(hashes.size!==receipts.length||pending.some(value=>!nativeHash(value)||hashes.has(value))||new Set(pending).size!==pending.length||out.completeKnownOriginals!==(pending.length===0))fail();
 let settlement='',paid=0n,refunded=0n;
 for(const receipt of receipts){
  if(receipt.status!=='confirmed')continue;
  if(receipt.kind==='invoice_settle'){
   if(settlement)fail();
   settlement=receipt.nativeHash;paid=BigInt(receipt.principalAtoms);
  }else{
   if(!settlement||receipt.settlementNativeHash!==settlement)fail();
   refunded+=BigInt(receipt.principalAtoms);
   if(refunded>paid||BigInt(receipt.refundedAtoms)!==refunded||BigInt(receipt.netPaidAtoms)!==paid-refunded)fail();
  }
 }
 if(BigInt(out.paidAtoms)!==paid||BigInt(out.refundedAtoms)!==refunded||BigInt(out.netPaidAtoms)!==paid-refunded)fail();
 return Object.freeze({...out,receipts:Object.freeze(receipts),pendingOriginals:Object.freeze(pending)});
}

return Object.freeze({nativeArchiveReceiptData,nativeArchiveReconciliationData});
})();

const flags=Object.freeze({dataOnly:true,queryOnly:true,canRetry:false,SourceAdmission:false,nativeGrant:false,paymentAuthorized:false,clientIndependentFinality:false,consensusFinality:false});
const nativeHash=value=>typeof value==='string'&&/^0x[0-9a-f]{64}$/.test(value);
const uint=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(value)&&BigInt(value)<=18446744073709551615n;
const billFields=['merchant','invoiceId','sessionId','sourceOrder','genesis','nativeChainId','assetId','unitVersion','principalAtoms','paidAtoms','refundedAtoms','netPaidAtoms','feeRule','maxFeeAtoms','expiresAtHeight','termsNativeHash','termsHash','status','refundStatus','settlementNativeHash','termsFeeAtoms','paymentFeeAtoms','refundFeeAtoms'];

/** No production producer is supplied here. Inputs must be serialized public
 * original DATA from its owning native worker, never a V2 session or an HTTP
 * packet re-labelled as a qualified receipt. The fence is VIEW lifetime only;
 * it does not implement the Native Source/current/holder contract. */
export function createPayNativeOrderObserver(originalJSON,intentJSON,viewCurrent){
 if(typeof viewCurrent!=='function')unavailable();
 const fence=()=>{if(viewCurrent()!==undefined)unavailable();};
 function read(action){
  fence();let value;
  try{value=action();}catch{unavailable();}
  fence();return value;
 }
 const binding=read(()=>{
  const original=orderDATA.nativeInvoiceProductIntentData(readJSON(originalJSON,256*1024));
  return orderDATA.nativeInvoiceOrderBindingDATA(readJSON(intentJSON,512*1024),original);
 });
 const reference=Object.freeze({productId:binding.original.productId,sourceOrder:binding.original.sourceOrder,merchant:binding.merchant,invoiceId:binding.terms.invoiceId});
 const wrapped=(field,value)=>Object.freeze({...flags,validation:'schema-and-original-binding-only',reference,[field]:value});
 const exactReceipt=(value,hash)=>{
  const receipt=archiveDATA.nativeArchiveReceiptData(value,binding.original,{...reference,nativeHash:hash});
  if(binding.state!=='ISSUED'||receipt.sessionId!==binding.terms.sessionId||receipt.termsHash!==binding.signingMessageHash||
     receipt.payer!==undefined&&binding.terms.payer!==''&&receipt.payer!==binding.terms.payer)unavailable();
  return receipt;
 };
 return Object.freeze({
  describe:()=>read(()=>Object.freeze({...flags,...reference,intentId:binding.intentId,originalOperation:binding.originalOperation,
   genesis:binding.original.genesis,nativeChainId:binding.original.nativeChainId,assetId:binding.original.assetId,unitVersion:binding.original.unitVersion,
   amountAtoms:binding.original.amountAtoms,sessionId:binding.terms.sessionId,termsHash:binding.signingMessageHash,
   termsNativeHash:binding.termsNativeHash,termsAbciHash:binding.termsAbciHash})),
  readPlan:(kind,hash)=>read(()=>{
   if(kind==='intent'&&hash===undefined)return Object.freeze({...flags,callee:'readInvoiceIntent',arguments:Object.freeze([binding.intentId]),method:'GET',requestPath:'/v5/pay/invoice-intents/'+binding.intentId,reference});
   if(kind==='invoice'&&hash===undefined)return Object.freeze({...flags,callee:'readInvoice',arguments:Object.freeze([binding.merchant,binding.terms.invoiceId]),method:'GET',requestPath:'/v5/pay/invoices/'+binding.merchant+'/'+binding.terms.invoiceId,reference});
   if(kind==='archive-receipt'&&nativeHash(hash))return Object.freeze({...flags,callee:'readOriginalArchiveReceipt',reference:Object.freeze({...reference,nativeHash:hash})});
   if(kind==='archive-reconciliation'&&hash===undefined)return Object.freeze({...flags,callee:'readOriginalArchiveReconciliation',reference});
   unavailable();
  }),
  bill:(json,selectedNativeHash)=>read(()=>{
   if(selectedNativeHash!==undefined&&!nativeHash(selectedNativeHash))unavailable();
   const value=readJSON(json);orderDATA.assertNativeInvoiceOrderBillDATA(value,binding,true);
   if(typeof value.status!=='string'||!(/^[a-z_]{1,96}$/).test(value.status))unavailable();
   const bill=Object.fromEntries(billFields.filter(k=>Object.hasOwn(value,k)).map(k=>[k,value[k]]));
   for(const key of ['termsFeeAtoms','paymentFeeAtoms','refundFeeAtoms'])if(Object.hasOwn(bill,key)&&!uint(bill[key]))unavailable();
   if(Object.hasOwn(bill,'settlementNativeHash')&&bill.settlementNativeHash!==''&&!nativeHash(bill.settlementNativeHash))unavailable();
   const operation=selectedNativeHash===undefined?null:orderDATA.nativeInvoiceOrderOperationDATA(value,binding,selectedNativeHash);
   return Object.freeze({...wrapped('bill',Object.freeze(bill)),originalOperation:operation});
  }),
  receipt:(json,expectedNativeHash)=>read(()=>{
   if(!nativeHash(expectedNativeHash))unavailable();
   return wrapped('archiveReceipt',exactReceipt(readJSON(json,16*1024),expectedNativeHash));
  }),
  reconciliation:json=>read(()=>{
   if(binding.state!=='ISSUED')unavailable();
   const value=archiveDATA.nativeArchiveReconciliationData(readJSON(json),binding.original,reference);
   for(const receipt of value.receipts)exactReceipt(receipt,receipt.nativeHash);
   return wrapped('reconciliation',value);
  }),
 });
}
