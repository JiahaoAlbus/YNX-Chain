import {test} from 'node:test';
import assert from 'node:assert/strict';
import {originalReturnID,reviewedReturnBody} from '../return-review.js';

test('return decision uses the last reviewed original return event',()=>{
 const order={Status:'return_requested',Timeline:[{ID:'return-old',Status:'return_requested'},{ID:'done',Status:'return_rejected'},{ID:'return-new',Status:'return_requested'}]};
 assert.equal(originalReturnID(order),'return-new');
 const body={Action:'return_approved',Explanation:''};
 assert.deepEqual(reviewedReturnBody(body,originalReturnID(order),false,false),{...body,OriginalReturnID:'return-new'});
 assert.deepEqual(body,{Action:'return_approved',Explanation:''});
 assert.throws(()=>originalReturnID({...order,Status:'refunded'}));
 assert.throws(()=>originalReturnID({...order,Timeline:[{ID:'../bad',Status:'return_requested'}]}));
 assert.throws(()=>reviewedReturnBody(body,'',false,false));
});
test('unbound legacy return can only retain its original bytes for explicit recovery',()=>{
 const body={Action:'return_rejected',Explanation:'reason'};
 assert.throws(()=>reviewedReturnBody(body,'return-current',true,false),/Check the original/);
 assert.equal(reviewedReturnBody(body,'return-current',true,true),body);
});
