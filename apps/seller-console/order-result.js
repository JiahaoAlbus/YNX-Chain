// Accept a mutation result only for the order and store the seller reviewed.
// This identifies the response; it does not claim funds or payment authority.
export function originalSellerOrderResult(value,orderID,storeID){
 if(!value||typeof value!=='object'||Array.isArray(value)||typeof orderID!=='string'||!orderID||typeof storeID!=='string'||!storeID||value.ID!==orderID||value.StoreID!==storeID)throw new Error('Original Seller order result is unconfirmed.');
 return value;
}
