import {test} from 'node:test';
import assert from 'node:assert/strict';
import {originalStoreProducts} from '../catalog-scope.js';

test('seller catalog only accepts query-only data for the selected original store',()=>{
 const product={ID:'p',StoreID:'store-a'}, response={StoreID:'store-a',QueryOnly:true,products:[product]};
 assert.deepEqual(originalStoreProducts('store-a',response),[product]);
 assert.throws(()=>originalStoreProducts('store-b',response));
 assert.throws(()=>originalStoreProducts('store-a',{...response,QueryOnly:false}));
 assert.throws(()=>originalStoreProducts('store-a',{...response,products:[{...product,StoreID:'store-b'}]}));
 assert.throws(()=>originalStoreProducts('store-a',{...response,products:null}));
});
