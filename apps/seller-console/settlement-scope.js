// Settlement rows contain no StoreID. Bind them to the selected store through
// the original orders and their exact recorded evidence, not merchant identity.
const fields=['InvoiceID','IntentID','Merchant','PayoutAddress','TransactionHash','Status','Payer','Currency','AuditHash','AmountYNXT','BlockHeight','ConfirmedAt'];
function key(value){
 if(!value||typeof value!=='object'||typeof value.InvoiceID!=='string'||!value.InvoiceID||typeof value.TransactionHash!=='string'||!value.TransactionHash||!Number.isSafeInteger(value.AmountYNXT)||value.AmountYNXT<=0||!Number.isSafeInteger(value.BlockHeight)||value.BlockHeight<=0)return null;
 return JSON.stringify(fields.map(field=>value[field]??null));
}
export function settlementsForStore(storeID,orders,rows){
 if(typeof storeID!=='string'||!storeID||!Array.isArray(orders)||!Array.isArray(rows))throw new Error('Original store settlement records unavailable.');
 const originals=new Set();for(const order of orders){if(order?.StoreID!==storeID||!order.Settlement||order.InvoiceID!==order.Settlement.InvoiceID)continue;const k=key(order.Settlement);if(k)originals.add(k);}
 const seen=new Set();return rows.filter(row=>{const k=key(row);if(!k||!originals.has(k)||seen.has(k))return false;seen.add(k);return true;});
}
