import {test} from 'node:test';
import assert from 'node:assert/strict';
import {settlementsForStore} from '../settlement-scope.js';

const evidence=(id,amount)=>({InvoiceID:id,IntentID:`intent-${id}`,Merchant:'merchant',PayoutAddress:'payout',TransactionHash:`hash-${id}`,Status:'confirmed',Payer:'buyer',Currency:'YNXT',AuditHash:`audit-${id}`,AmountYNXT:amount,BlockHeight:20,ConfirmedAt:'2026-01-01T00:00:00Z'});
test('settlements follow the selected store and the same original order evidence',()=>{
 const a=evidence('invoice-a',7),b=evidence('invoice-b',9);
 const orders=[{StoreID:'store-a',InvoiceID:a.InvoiceID,Settlement:a},{StoreID:'store-b',InvoiceID:b.InvoiceID,Settlement:b}];
 assert.deepEqual(settlementsForStore('store-a',orders,[b,{...a},a]),[a]);
 assert.deepEqual(settlementsForStore('store-b',orders,[a,b]),[b]);
 assert.deepEqual(settlementsForStore('store-a',orders,[{...a,TransactionHash:'different'},{...a,AmountYNXT:8}]),[]);
 assert.deepEqual(settlementsForStore('store-a',[{...orders[0],InvoiceID:'another'}],[a]),[]);
 assert.throws(()=>settlementsForStore('store-a',orders,null));
});
