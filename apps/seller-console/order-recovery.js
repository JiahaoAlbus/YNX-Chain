// The journal stores only a digest, so the operator must select and re-enter
// the original action before the existing read-only recovery can match it.
export function pendingOrderRecoveryActions(pending,permissions){
 if(!pending)return [];
 const actions=[];
 if(permissions?.fulfillment)actions.push(['shipped','Check original shipment'],['delivered','Check original delivery']);
 if(permissions?.returns)actions.push(['return_approved','Check original return approval'],['return_rejected','Check original return rejection']);
 if(permissions?.refunds)actions.push(['refund_rejected','Check original refund rejection']);
 return actions;
}
