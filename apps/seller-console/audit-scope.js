// Only server-proven original associations enter the selected-store section.
// Historical records with no association remain available as unscoped events.
export function auditForStore(storeID,events){
 if(typeof storeID!=='string'||!storeID||!Array.isArray(events))throw new Error('Original store audit records unavailable.');
 const selected=[],unscoped=[];
 for(const event of events){
  if(!event||typeof event!=='object'||Array.isArray(event))throw new Error('Original audit record invalid.');
  if(event.StoreID===undefined||event.StoreID===null||event.StoreID==='')unscoped.push(event);
  else if(typeof event.StoreID!=='string')throw new Error('Original audit store association invalid.');
  else if(event.StoreID===storeID)selected.push(event);
 }
 return {selected,unscoped};
}
