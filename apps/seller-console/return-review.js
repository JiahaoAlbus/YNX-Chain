// Bind the seller's decision to the actual return event displayed for review.
export function originalReturnID(order){
 if(!order||order.Status!=='return_requested'||!Array.isArray(order.Timeline))throw new Error('Refresh and review the original return request.');
 const event=order.Timeline.slice().reverse().find(item=>item?.Status==='return_requested');
 if(!event||typeof event.ID!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(event.ID))throw new Error('Original return reference unavailable.');
 return event.ID;
}

// Legacy requests may be checked with their original bytes, never newly sent
// without a reviewed return reference.
export function reviewedReturnBody(body,returnID,existingUnbound,recoverOnly){
 if(!['return_approved','return_rejected'].includes(body?.Action))return body;
 if(existingUnbound){if(!recoverOnly)throw new Error('Check the original request or discard an unsent change before a new decision.');return body;}
 if(typeof returnID!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(returnID))throw new Error('Refresh and review the original return request.');
 return {...body,OriginalReturnID:returnID};
}
