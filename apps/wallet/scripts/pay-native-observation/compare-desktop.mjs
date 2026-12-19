// Explicit read-only differential against the frozen owner-supplied source.
// No Main/Root/ProductSource construction, network, token or service process.
import {readFileSync,realpathSync} from 'node:fs';
import {resolve,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {createPayNativeOrderObserver} from './observation.mjs';
import {original,intent,bill,receipt,reconciliation,paymentHash,refundHash} from './fixtures.mjs';
const [directory]=process.argv.slice(2);
assert.ok(directory&&process.argv.length===3&&isAbsolute(directory),'Pass the exact frozen Desktop native-pay-client directory');
const root=realpathSync(directory),pins=JSON.parse(readFileSync(new URL('./SOURCE_PINS.json',import.meta.url),'utf8')).sourcePins;
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
function samePins(){for(const [name,pin]of Object.entries(pins))assert.equal(hash(resolve(root,name)),pin.sha256,'Original source changed: '+name);}
samePins();
const order=await import(pathToFileURL(resolve(root,'invoice-product-intent.mjs')).href);
const archive=await import(pathToFileURL(resolve(root,'archive-receipt.mjs')).href);
const j=JSON.stringify,clone=v=>JSON.parse(j(v)),binding=order.nativeInvoiceOrderBindingDATA(intent(),original());
const mobile=createPayNativeOrderObserver(j(original()),j(intent()),()=>{});
assert.equal(mobile.describe().intentId,binding.intentId);
assert.equal(mobile.describe().invoiceId,binding.terms.invoiceId);
assert.equal(mobile.describe().termsHash,binding.signingMessageHash);
order.assertNativeInvoiceOrderBillDATA(bill(),binding,true);
assert.deepEqual(mobile.bill(j(bill()),paymentHash).originalOperation,order.nativeInvoiceOrderOperationDATA(bill(),binding,paymentHash));
const reference={productId:original().productId,sourceOrder:original().sourceOrder,merchant:original().merchant,invoiceId:binding.terms.invoiceId};
for(const [refund,expected]of [[false,paymentHash],[true,refundHash]]){
 assert.deepEqual(mobile.receipt(j(receipt(refund)),expected).archiveReceipt,archive.nativeArchiveReceiptData(receipt(refund),original(),{...reference,nativeHash:expected}));
}
assert.deepEqual(mobile.reconciliation(j(reconciliation())).reconciliation,archive.nativeArchiveReconciliationData(reconciliation(),original(),reference));
for(const mutate of [v=>v.netPaidAtoms='71',v=>v.pendingOriginals.push(paymentHash),v=>v.receipts.reverse(),v=>v.receipts.push(receipt(true)),v=>v.nativeGrant=true]){
 const data=reconciliation();mutate(data);assert.throws(()=>archive.nativeArchiveReconciliationData(clone(data),original(),reference));assert.throws(()=>mobile.reconciliation(j(data)));
}
// Same additional checks as the actual business consumer, not merely its
// low-level schema function: session, terms hash and fixed expected payer.
for(const mutate of [v=>v.sessionId='foreign-session',v=>v.termsHash='9'.repeat(64),v=>v.payer='0x'+'8'.repeat(40)]){
 const data=receipt(true);mutate(data);assert.throws(()=>mobile.receipt(j(data),refundHash));
}
samePins();
console.log('PASS exact frozen Desktop order/bill/native-vs-ABCI/receipt/refund/Net reconciliation DATA parity and refusal deltas');
console.log('DATA only; Native Source/worker/holder admission, SDK proof, transport, signing and device acceptance not supplied or executed.');
