import {test} from 'node:test';
import assert from 'node:assert/strict';
import {auditForStore} from '../audit-scope.js';

test('selected store sees its associated records and preserves unscoped history separately',()=>{
 const a={ID:'a',StoreID:'store-a'},b={ID:'b',StoreID:'store-b'},unknown={ID:'old',Detail:'store_id=store-a'};
 assert.deepEqual(auditForStore('store-a',[a,b,unknown]),{selected:[a],unscoped:[unknown]});
 assert.deepEqual(auditForStore('store-b',[a,b,unknown]),{selected:[b],unscoped:[unknown]});
 assert.throws(()=>auditForStore('store-a',[{StoreID:{}}]));
 assert.throws(()=>auditForStore('',[]));
});
