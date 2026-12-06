import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pendingOrderRecoveryActions} from '../order-recovery.js';

test('only a pending original exposes recovery choices within the current role',()=>{
 assert.deepEqual(pendingOrderRecoveryActions(false,{fulfillment:true,returns:true,refunds:true}),[]);
 assert.deepEqual(pendingOrderRecoveryActions(true,{returns:true}).map(([action])=>action),['return_approved','return_rejected']);
 assert.deepEqual(pendingOrderRecoveryActions(true,{fulfillment:true,refunds:true}).map(([action])=>action),['shipped','delivered','refund_rejected']);
 assert.deepEqual(pendingOrderRecoveryActions(true,{}),[]);
});
