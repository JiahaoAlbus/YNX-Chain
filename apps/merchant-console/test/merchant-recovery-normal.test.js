import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {createMutationRecovery} from '../src/mutation-recovery.js';
import {createRequestContext,merchantFailureMessage} from '../src/request-context.js';
import {merchantRefundRecoveryLabel,merchantRefundRecoveryNotice,merchantRefundEvidence,merchantCaseStatus,recoverMerchantRefund} from '../src/invoice-presentation.js';

globalThis.YNX_PAY_API_URL='https://commerce-qa.invalid';
const {PayAPI}=await import('../src/api.js?original-recovery-normal');
const subject={account:'ynx1'+'q'.repeat(38),merchantId:'mrc_original'};
const body={description:'Original invoice',amount:8,expiresInMinutes:30};

test('merchant recovery over local HTTP checks the same original after authorization',async()=>{
 const refund={id:'refund-original',merchantId:subject.merchantId,invoiceId:'invoice-original',payer:'payer-original',amount:3,status:'unknown'};
 const invoice={id:refund.invoiceId,merchantId:subject.merchantId,centralInvoiceId:'central-original',amount:8,fee:0,asset:'YNXT',network:'ynx_6423-1',version:1,createdAt:'2026-10-03T12:00:00Z',expiresAt:'2026-10-03T13:00:00Z'};
 const state={merchants:{one:{id:subject.merchantId,status:'active'}},merchantMembers:{one:{...subject,role:'owner',status:'active'}},invoices:{one:invoice},refunds:{one:refund}};
 let posts=0;const server=createServer((req,res)=>{res.setHeader('content-type','application/json');if(req.url==='/v1/merchant/state'){res.end(JSON.stringify(state));return}if(req.url==='/v1/merchant/refunds/refund-original/refresh'){posts++;res.end(JSON.stringify({...refund,status:'submitted'}));return}res.writeHead(404);res.end('{}')});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const before=globalThis.fetch,origin=`http://127.0.0.1:${server.address().port}`;globalThis.fetch=(url,options)=>before(origin+new URL(url).pathname,options);
 try{
  const current=createRequestContext(()=>subject.account+'|'+subject.merchantId),api=new PayAPI('controlled-session',current,async(url,options)=>{if(url.endsWith('/refresh'))state.merchantMembers.one.status='revoked';return options});
  await assert.rejects(recoverMerchantRefund(api,current.capture(),subject,refund.id));assert.equal(posts,0);
  state.merchantMembers.one.status='active';const rebound=new PayAPI('controlled-session',current,async(url,options)=>{if(url.endsWith('/refresh'))state.invoices.one.centralInvoiceId='central-other';return options});
  await assert.rejects(recoverMerchantRefund(rebound,current.capture(),subject,refund.id));assert.equal(posts,0);
  state.invoices.one.centralInvoiceId='central-original';const admitted=new PayAPI('controlled-session',current,async(_,options)=>options);
  const result=await recoverMerchantRefund(admitted,current.capture(),subject,refund.id);assert.equal(result.status,'submitted');assert.equal(posts,1);
 }finally{globalThis.fetch=before;await new Promise(resolve=>server.close(resolve))}
});

test('local HTTP refund mismatch becomes recovery guidance without a second request',async()=>{
 let requests=0;const server=createServer((req,res)=>{requests++;res.writeHead(409,{'content-type':'application/json'});res.end(JSON.stringify({code:'MERCHANT_REFUND_ORIGINAL_CHANGED',error:'MERCHANT_REFUND_ORIGINAL_CHANGED'}))});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const before=globalThis.fetch,origin=`http://127.0.0.1:${server.address().port}`;
 globalThis.fetch=(url,options)=>before(origin+new URL(url).pathname,options);
 try{const api=new PayAPI('controlled-session',undefined,async(_,options)=>options);await assert.rejects(api.refreshRefund('original'),error=>error.status===409&&/Keep the original record/.test(merchantFailureMessage(error)));assert.equal(requests,1)}
 finally{globalThis.fetch=before;await new Promise(resolve=>server.close(resolve))}
});

test('reconciliation export reports unknown original instead of returning a CSV blob',async()=>{
 let requests=0;const server=createServer((req,res)=>{requests++;assert.equal(req.url,'/v1/merchant/reconciliation.csv');res.writeHead(409,{'content-type':'application/json'});res.end(JSON.stringify({code:'MERCHANT_REFUND_OUTCOME_UNCONFIRMED',error:'MERCHANT_REFUND_OUTCOME_UNCONFIRMED'}))});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const before=globalThis.fetch,origin=`http://127.0.0.1:${server.address().port}`;globalThis.fetch=(url,options)=>before(origin+new URL(url).pathname,options);
 try{const api=new PayAPI('controlled-session',undefined,async(_,options)=>options);await assert.rejects(api.export(),error=>error.status===409&&/Check the original refund/.test(merchantFailureMessage(error)));assert.equal(requests,1)}
 finally{globalThis.fetch=before;await new Promise(resolve=>server.close(resolve))}
});

test('merchant can check the same unknown refund without submitting another refund',async()=>{
 assert.equal(merchantRefundRecoveryLabel('refund','unknown'),'Check original status');
 assert.equal(merchantRefundRecoveryLabel('refund','submitted'),'Check chain evidence');
 assert.equal(merchantRefundRecoveryLabel('refund','requested'),null);assert.equal(merchantRefundRecoveryLabel('dispute','unknown'),null);
 const current=createRequestContext(()=>subject.account+'|'+subject.merchantId),api=new PayAPI('controlled-session',current,async(_,options)=>options);
 const before=globalThis.fetch;let calls=0;
 globalThis.fetch=async(url,options)=>{calls++;assert.ok(url.endsWith('/v1/merchant/refunds/refund-original/refresh'));assert.equal(options.method,'POST');assert.deepEqual(JSON.parse(options.body),{});return new Response(JSON.stringify({id:'refund-original',status:'unknown'}));};
 try{const result=await api.refreshRefund('refund-original');assert.equal(result.id,'refund-original');assert.equal(result.status,'unknown');assert.match(merchantRefundRecoveryNotice(result,'refund-original'),/still unknown/);assert.equal(calls,1);}finally{globalThis.fetch=before;}
 assert.match(merchantRefundRecoveryNotice({id:'refund-original',status:'submitted'},'refund-original'),/Check chain evidence/);
 const evidence={id:'central-original',requestId:'refund-original',invoiceId:'central-invoice',intentId:'original-intent',chainId:'ynx_6423-1',payer:'payer-original',amount:30,merchantAccount:'merchant-original',asset:'YNXT',status:'refunded',finality:'committed',confidence:'authoritative',source:'authoritative-central-pay-api',blockNumber:101,transactionHash:'0x'+'a'.repeat(64),receiptId:'receipt-original'};
 const original={id:'refund-original',invoiceId:'invoice-original',merchantId:subject.merchantId,status:'refunded',centralRefundId:evidence.id,payer:evidence.payer,amount:30,approvedBy:evidence.merchantAccount,refundTransactionHash:evidence.transactionHash,evidence};
 const invoice={id:original.invoiceId,merchantId:subject.merchantId,centralInvoiceId:evidence.invoiceId,intentId:evidence.intentId,amount:100,fee:0,asset:'YNXT',network:'ynx_6423-1',version:1,createdAt:'2026-10-03T12:00:00Z',expiresAt:'2026-10-03T13:00:00Z'};
 assert.match(merchantRefundRecoveryNotice(original,'refund-original'),/authoritative evidence/);
 assert.equal(merchantRefundEvidence(original,[invoice]),evidence);
 assert.equal(merchantCaseStatus('refund',original,[invoice]),'refunded');
 assert.equal(merchantCaseStatus('refund',original,[]),'Evidence requires review');
 assert.equal(merchantCaseStatus('refund',original,[{...invoice,intentId:'other'}]),'Evidence requires review');
 assert.equal(merchantCaseStatus('refund',{...original,status:'unknown'},[invoice]),'unknown');
 assert.equal(merchantCaseStatus('dispute',original,[]),'refunded');
 for(const changed of [[],[{...invoice,intentId:'other'}],[{...invoice,centralInvoiceId:'other'}],[invoice,invoice]])assert.equal(merchantRefundEvidence(original,changed),null);
 assert.equal(merchantRefundEvidence({...original,status:'unknown'}),null);
 assert.equal(merchantRefundEvidence({...original,status:'submitted'}),null);
 assert.equal(merchantRefundEvidence({...original,evidence:{...evidence,requestId:'other'}}),null);
 for(const bad of [undefined,{...evidence,requestId:'other'},{...evidence,finality:'pending'},{...evidence,blockNumber:0},{...evidence,transactionHash:'invalid'},{...evidence,amount:31},{...evidence,payer:'other'},{...evidence,merchantAccount:'other'},{...evidence,id:'other'},{...evidence,asset:'other'}])assert.throws(()=>merchantRefundRecoveryNotice({...original,evidence:bad},'refund-original'),{code:'MERCHANT_REFUND_ORIGINAL_CHANGED'});
 assert.throws(()=>merchantRefundRecoveryNotice({id:'different',status:'refunded'},'refund-original'),{code:'MERCHANT_REFUND_ORIGINAL_CHANGED'});
 assert.throws(()=>merchantRefundRecoveryNotice({id:'refund-original',status:'other'},'refund-original'),{code:'MERCHANT_REFUND_ORIGINAL_CHANGED'});
});

test('normal merchant entry preserves lost original through missing authority and current, then reads the same invoice',async()=>{
 const saved=new Map(),storage={getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key)};
 const recovery=createMutationRecovery({storage,withLock:async(_,work)=>work(),digest:text=>createHash('sha256').update(text).digest('hex'),newKey:()=> 'original-invoice-intent'});
 const current=createRequestContext(()=>subject.account+'|'+subject.merchantId),api=new PayAPI('controlled-session',current,async(_,options)=>options);
 const before=globalThis.fetch;let created=0,readbacks=0,originalWire;
 globalThis.fetch=async(url,options)=>{
  if(url.endsWith('/v1/merchant/invoices')){created++;originalWire=JSON.parse(options.body);throw Error('original response lost');}
  assert.ok(url.endsWith('/v1/merchant/mutations/lookup'));
  const lookup=JSON.parse(options.body);assert.deepEqual(JSON.parse(lookup.originalBody),originalWire);
  readbacks++;
  if(readbacks===1)return new Response(JSON.stringify({error:'ORIGINAL_AUTHORITY_REQUIRED',code:'ORIGINAL_AUTHORITY_REQUIRED'}),{status:503});
  if(readbacks===2)return new Response(JSON.stringify({error:'INVALID_SESSION',code:'INVALID_SESSION'}),{status:403});
  return new Response(JSON.stringify({...subject,method:'POST',path:'/v1/merchant/invoices',idempotencyKey:originalWire.idempotencyKey,result:{id:'invoice-original',merchantId:subject.merchantId}}));
 };
 const execute=()=>recovery.execute(subject,'invoice-form',body,current.capture(),(value,mark)=>api.invoice(value,mark),value=>api.lookupMutation(subject,'POST','/v1/merchant/invoices',value));
 try{
  await assert.rejects(execute(),/original response lost/);
  const original=await recovery.pending(subject,'invoice-form');assert.equal(original.key,'original-invoice-intent');
  await assert.rejects(execute(),error=>error.code==='ORIGINAL_AUTHORITY_REQUIRED'&&/authorization is unavailable/.test(merchantFailureMessage(error)));
  assert.deepEqual(await recovery.pending(subject,'invoice-form'),original);
  await assert.rejects(execute(),error=>error.code==='INVALID_SESSION'&&/current merchant session/.test(merchantFailureMessage(error)));
  assert.deepEqual(await recovery.pending(subject,'invoice-form'),original);
  const result=await execute();assert.equal(result.id,'invoice-original');assert.equal(result.merchantId,subject.merchantId);
  assert.equal(await recovery.pending(subject,'invoice-form'),null);
  assert.equal(created,1);assert.equal(readbacks,3);
 }finally{globalThis.fetch=before}
});
