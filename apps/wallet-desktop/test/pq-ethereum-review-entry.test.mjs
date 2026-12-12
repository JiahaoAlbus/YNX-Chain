import test from 'node:test';
import assert from 'node:assert/strict';
import {DesktopWalletAuthority,MemoryPermissionStore} from '../src/desktop-wallet-authority.mjs';
import {DesktopKeyLifecycle} from '../src/key-lifecycle.mjs';
const account='0x'+'12'.repeat(20),networkId='ab'.repeat(32),input={to:'0x'+'34'.repeat(20),value:'1',gasPrice:'1'};
test('actual Main authority refuses a PUBLIC source for Ethereum preview and drains it',async t=>{
 const lifecycle=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>({account}),method:'PUBLIC-controlled'}});lifecycle.setFocused(true);await lifecycle.unlock();t.after(()=>lifecycle.lock());
 let closes=0,sourceCalls=0,signs=0;const source={assertCurrent(){},readOriginal(){throw Error('must reject before reading')},async recheck(){},retire(){},async join(){},async close(){closes++;}};
 const vault={authorization:lifecycle,status:async()=>({initialized:true,account}),withPQNativeTransaction(){signs++;}};
 const authority=new DesktopWalletAuthority({vault,permissions:new MemoryPermissionStore(),pqNetworkId:networkId,pqPolicySource:async req=>{sourceCalls++;assert.equal(req.operation,'ethereum-value');return source;},pqPolicyRecognized:()=>true});
 await assert.rejects(()=>lifecycle.run(()=>authority.requestPQEthereumValuePreview(input)),e=>e.data?.code==='PQ_ETHEREUM_VALUE_SOURCE_NOT_SUPPLIED');
 assert.equal(sourceCalls,1);assert.equal(closes,1);assert.equal(signs,0);assert.equal(authority.pending.size,0);
});
test('missing Source and caller-supplied nonce are refused before any preview',async t=>{
 const lifecycle=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>({account}),method:'PUBLIC-controlled'}});lifecycle.setFocused(true);await lifecycle.unlock();t.after(()=>lifecycle.lock());
 const authority=new DesktopWalletAuthority({vault:{authorization:lifecycle,status:async()=>({initialized:true,account})},permissions:new MemoryPermissionStore()});
 await assert.rejects(()=>lifecycle.run(()=>authority.requestPQEthereumValuePreview(input)),e=>e.data?.code==='PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED');
 await assert.rejects(()=>lifecycle.run(()=>authority.requestPQEthereumValuePreview({...input,nonce:'0'})),e=>e.data?.code==='PQ_ETHEREUM_VALUE_INPUT_INVALID');
 assert.equal(authority.pending.size,0);
});
test('focus loss while original observation is pending keeps preview closed and drains returned source',async t=>{
 const lifecycle=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>({account}),method:'PUBLIC-controlled'}});lifecycle.setFocused(true);await lifecycle.unlock();t.after(()=>lifecycle.lock());
 let release,started,closed=0;const entered=new Promise(resolve=>started=resolve),gate=new Promise(resolve=>release=resolve);
 const source={assertCurrent(){},readOriginal(){throw Error('not reached')},async recheck(){},retire(){},async join(){},async close(){closed++;}};
 const authority=new DesktopWalletAuthority({vault:{authorization:lifecycle,status:async()=>({initialized:true,account})},permissions:new MemoryPermissionStore(),pqNetworkId:networkId,pqPolicySource:async()=>{started();await gate;return source;},pqPolicyRecognized:()=>true});
 const operation=lifecycle.run(()=>authority.requestPQEthereumValuePreview(input));await entered;lifecycle.setFocused(false);release();
 await assert.rejects(operation);assert.equal(closed,1);assert.equal(authority.pending.size,0);
});
test('concurrent Ethereum previews do not acquire two original sources',async t=>{
 const lifecycle=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>({account}),method:'PUBLIC-controlled'}});lifecycle.setFocused(true);await lifecycle.unlock();t.after(()=>lifecycle.lock());
 let calls=0,closed=0,release,started;const entered=new Promise(resolve=>started=resolve),gate=new Promise(resolve=>release=resolve);
 const source={assertCurrent(){},readOriginal(){throw Error('not reached')},async recheck(){},retire(){},async join(){},async close(){closed++;}};
 const authority=new DesktopWalletAuthority({vault:{authorization:lifecycle,status:async()=>({initialized:true,account})},permissions:new MemoryPermissionStore(),pqNetworkId:networkId,pqPolicySource:async()=>{calls++;started();await gate;return source;},pqPolicyRecognized:()=>true});
 await lifecycle.run(async()=>{const first=authority.requestPQEthereumValuePreview(input);await entered;const second=authority.requestPQEthereumValuePreview(input);await assert.rejects(second,e=>e.data?.code==='PQ_POLICY_RESOURCE_UNRESOLVED');release();await assert.rejects(first,e=>e.data?.code==='PQ_ETHEREUM_VALUE_SOURCE_NOT_SUPPLIED');});
 assert.equal(calls,1);assert.equal(closed,1);assert.equal(authority.pending.size,0);
});
test('PUBLIC expired Ethereum preview is pruned using its original deadline before the next request',async t=>{
 let now=Date.parse('2026-11-21T00:00:00.000Z'),calls=0;
 const lifecycle=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>({account}),method:'PUBLIC-controlled'}});lifecycle.setFocused(true);await lifecycle.unlock();t.after(()=>lifecycle.lock());
 const authority=new DesktopWalletAuthority({vault:{authorization:lifecycle,status:async()=>({initialized:true,account})},permissions:new MemoryPermissionStore(),clock:()=>new Date(now),pqNetworkId:networkId,pqPolicySource:async()=>{calls++;throw Error('PUBLIC source unavailable')},pqPolicyRecognized:()=>true});
 authority.pending.set('PUBLIC-old',{id:'PUBLIC-old',method:'ynx_viewPQEthereumValue',createdAt:new Date(now).toISOString(),review:{expiresAt:new Date(now+1000).toISOString()}});
 now+=1000;await assert.rejects(()=>lifecycle.run(()=>authority.requestPQEthereumValuePreview(input)));assert.equal(authority.pending.has('PUBLIC-old'),false);assert.equal(calls,1);
});
