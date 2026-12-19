import test from 'node:test';
import assert from 'node:assert/strict';
import {createPayNativeOrderObserver} from './observation.mjs';
import {original,intent,bill,receipt,reconciliation,merchant,payer,intentId,paymentHash,refundHash,nativeTerms,abciTerms} from './fixtures.mjs';
const json=JSON.stringify,observer=guard=>createPayNativeOrderObserver(json(original()),json(intent()),guard??(()=>{}));
const refused=fn=>assert.throws(fn,{code:'NATIVE_PAY_MOBILE_DATA_UNAVAILABLE'});
function noGrant(value){assert.equal(value.dataOnly,true);assert.equal(value.queryOnly,true);for(const k of ['canRetry','SourceAdmission','nativeGrant','paymentAuthorized','clientIndependentFinality','consensusFinality'])assert.equal(value[k],false,k);}
test('same-order intent/invoice GET and original archive getters only; no inferred ID or POST',()=>{
 const read=observer();const d=read.describe();noGrant(d);assert.equal(d.originalOperation,intentId);assert.equal(d.termsNativeHash,nativeTerms);assert.equal(d.termsAbciHash,abciTerms);
 assert.equal(read.readPlan('intent').requestPath,'/v5/pay/invoice-intents/'+intentId);
 assert.deepEqual(Object.keys(read.readPlan('invoice')).filter(k=>/body|url|token|authorization/i.test(k)),[]);assert.equal(read.readPlan('invoice').method,'GET');
 assert.equal(read.readPlan('archive-receipt',paymentHash).reference.nativeHash,paymentHash);
 assert.equal(read.readPlan('archive-reconciliation').callee,'readOriginalArchiveReconciliation');
 for(const kind of ['create-intent','lookup-intent','reconcile','refund','sign','submit','approve','broadcast','https://foreign.test'])refused(()=>read.readPlan(kind));
 refused(()=>read.readPlan('invoice',paymentHash));refused(()=>read.readPlan('archive-receipt'));refused(()=>read.readPlan('archive-receipt','0xBAD'));
});
test('bill atoms, same native operation and fees remain exact; opaque Member/envelope never projected',()=>{
 const read=observer(),out=read.bill(json(bill()),paymentHash);noGrant(out);assert.equal(out.bill.netPaidAtoms,'70');assert.equal(out.bill.refundFeeAtoms,'1');assert.equal(out.originalOperation.nativeHash,paymentHash);assert.equal(out.originalOperation.abciHash,'0x'+'c'.repeat(64));
 assert.ok(!json(out).includes('OPAQUE'));refused(()=>read.bill(json(bill()),'0x'+'c'.repeat(64)));
 for(const mutate of [v=>v.sourceOrder='other-order',v=>v.genesis='c'.repeat(64),v=>v.nativeChainId='6424',v=>v.sessionId='other-session',v=>v.principalAtoms='101',v=>v.termsHash='c'.repeat(64),v=>v.termsNativeHash=abciTerms,v=>v.netPaidAtoms='71',v=>v.refundFeeAtoms=1]){const v=bill();mutate(v);refused(()=>read.bill(json(v)));}
});
test('refund detail is per operation, net is the historical snapshot, and known totals bind the same order',()=>{
 const read=observer(),out=read.receipt(json(receipt(true)),refundHash);noGrant(out);assert.equal(out.archiveReceipt.principalAtoms,'30');assert.equal(out.archiveReceipt.netPaidAtoms,'70');assert.equal(out.archiveReceipt.refundId,'refund-original');assert.equal(out.archiveReceipt.recipient,payer);
 const r=read.reconciliation(json(reconciliation()));noGrant(r);assert.equal(r.reconciliation.receipts.length,2);assert.equal(r.reconciliation.refundedAtoms,'30');
 const pending=reconciliation();pending.pendingOriginals=['0x'+'9'.repeat(64)];pending.completeKnownOriginals=false;assert.equal(read.reconciliation(json(pending)).reconciliation.completeKnownOriginals,false);
 for(const mutate of [v=>v.sourceOrder='other-order',v=>v.invoiceId='other-invoice',v=>v.merchant=payer,v=>v.sessionId='other-session',v=>v.termsHash='c'.repeat(64),v=>v.nativeHash=paymentHash,v=>v.payer=merchant,v=>v.recipient=merchant,v=>v.refundedAtoms='101',v=>v.netPaidAtoms='71',v=>v.nativeGrant=true,v=>v.executionIndex='4294967296',v=>delete v.executionEvent]){const v=receipt(true);mutate(v);refused(()=>read.receipt(json(v),refundHash));}
});
test('inconsistent/refunded/duplicate/pending totals do not become a paid receipt',()=>{
 const read=observer();for(const mutate of [v=>v.netPaidAtoms='71',v=>v.receipts.reverse(),v=>v.receipts.push(receipt(true)),v=>v.pendingOriginals.push(paymentHash),v=>v.pendingOriginals.push('0x'+'9'.repeat(64)),v=>v.receipts[1].sessionId='other-session',v=>v.receipts[1].termsHash='c'.repeat(64)]){const v=reconciliation();mutate(v);refused(()=>read.reconciliation(json(v)));}
 const failed=receipt(true);failed.status='confirmed_failed';for(const k of ['principalAtoms','paidAtoms','refundedAtoms','netPaidAtoms'])failed[k]='0';for(const k of ['payer','recipient','refundId','eventClaim'])delete failed[k];assert.equal(read.receipt(json(failed),refundHash).archiveReceipt.status,'confirmed_failed');
});
test('old compact receipts omit missing execution details without inventing zero or a payer',()=>{
 const compact=receipt(true);for(const k of ['executionIndex','executionMember','executionEvent','assetId','unitVersion','refundId','payer','recipient'])delete compact[k];const out=observer().receipt(json(compact),refundHash).archiveReceipt;assert.equal(out.executionIndex,undefined);assert.equal(out.refundId,undefined);assert.equal(out.payer,undefined);
});
test('retired view, boolean/async fence, unknown state and old V2 session never grant authority',()=>{
 let active=true;const guard=()=>{if(!active)throw Error('view retired')};const read=observer(guard);active=false;for(const fn of [()=>read.describe(),()=>read.readPlan('intent'),()=>read.bill(json(bill())),()=>read.receipt(json(receipt()),paymentHash),()=>read.reconciliation(json(reconciliation()))])assert.throws(fn,/view retired/);
 refused(()=>observer(()=>true));refused(()=>observer(async()=>{}));refused(()=>createPayNativeOrderObserver(json({version:'2',sessionBinding:'old'}),json(intent()),()=>{}));
 const pending=intent();pending.state='PREPARED';pending.phase='unknown';pending.termsNativeHash='';pending.termsAbciHash='';const incomplete=createPayNativeOrderObserver(json(original()),json(pending),()=>{});assert.equal(incomplete.readPlan('intent').method,'GET');refused(()=>incomplete.receipt(json(receipt()),paymentHash));
});
test('plain JSON boundary rejects objects/proxies without traps, duplicate escaped keys and oversized/untrusted content',()=>{
 let traps=0;const proxy=new Proxy({},{get(){traps++;throw Error('trap')},getPrototypeOf(){traps++;throw Error('trap')},ownKeys(){traps++;throw Error('trap')}});
 refused(()=>createPayNativeOrderObserver(proxy,json(intent()),()=>{}));const read=observer();refused(()=>read.bill(proxy));refused(()=>read.bill(json(bill()),proxy));assert.equal(traps,0);
 refused(()=>read.bill('{"merchant":"a","merch\\u0061nt":"b"}'));refused(()=>read.bill('{"secret-should-not-leak": '));refused(()=>read.bill(' '.repeat(4*1024*1024+1)));
 for(const value of [null,{},[],json(receipt()),json({method:'GET',requestPath:'/v5/pay/invoices/x/y',status:200,body:'not a receipt'})])refused(()=>read.bill(value));
});

test('runtime uses only portable JS builtins, without Node, fetch or platform globals',async()=>{
 const {readFileSync}=await import('node:fs');const {runInNewContext}=await import('node:vm');
 const source=readFileSync(new URL('./observation.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(source,/\b(?:import|require)\s*(?:\(|\{|['"])/);
 const realm={};runInNewContext(source.replace('export function createPayNativeOrderObserver','function createPayNativeOrderObserver')+'\nglobalThis.make=createPayNativeOrderObserver;',realm);
 assert.equal(realm.Buffer,undefined);assert.equal(realm.fetch,undefined);assert.equal(realm.require,undefined);
 const view=realm.make(json(original()),json(intent()),()=>{}).reconciliation(json(reconciliation()));
 assert.equal(view.reconciliation.netPaidAtoms,'70');noGrant(view);
});

test('uint64 atoms remain decimal strings beyond Number precision; overflow and alternate formats fail',()=>{
 const max='18446744073709551615',refund='9007199254740993',net=(BigInt(max)-BigInt(refund)).toString();
 const request=original();request.amountAtoms=max;const saved=intent();saved.request=request;saved.terms.amountAtoms=max;
 const read=createPayNativeOrderObserver(json(request),json(saved),()=>{});
 const paid=receipt();paid.principalAtoms=max;paid.paidAtoms=max;paid.netPaidAtoms=max;
 const returned=receipt(true);returned.principalAtoms=refund;returned.paidAtoms=max;returned.refundedAtoms=refund;returned.netPaidAtoms=net;
 assert.equal(read.receipt(json(returned),refundHash).archiveReceipt.principalAtoms,refund);
 const all=reconciliation();all.principalAtoms=max;all.paidAtoms=max;all.refundedAtoms=refund;all.netPaidAtoms=net;all.receipts=[paid,returned];
 assert.equal(read.reconciliation(json(all)).reconciliation.netPaidAtoms,net);
 for(const bad of ['18446744073709551616','-1','0100','1e2','100.0',100]){const altered={...returned,principalAtoms:bad};refused(()=>read.receipt(json(altered),refundHash));}
});
