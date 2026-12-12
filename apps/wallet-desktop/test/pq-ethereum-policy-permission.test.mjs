import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {encodePQEthereumValueIntent} from '../src/wallet-pq-ethereum-value-intent.mjs';
import {bindTransactionPermissionRequest} from '../src/original-policy-supplier/transaction-permission-kernel.mjs';
import {TransactionPolicyResourceKernel,isOriginalWalletEthereumValuePolicy,readOriginalWalletEthereumValuePolicyRequest} from '../src/original-policy-supplier/transaction-resource.mjs';
import {CANONICAL_NETWORK_ID} from '../src/original-policy-supplier/operator-query.mjs';
const account='0x'+'12'.repeat(20),networkId=CANONICAL_NETWORK_ID;
const review={to:'0x'+'34'.repeat(20),txType:0,value:'8',gasLimit:'21000',gasPrice:'1',maxPriorityFeePerGas:'0',maxFeePerGas:'0',data:'',accessList:''};
const intent={networkId,nativeChainId:'6423',owner:account,ledgerNonce:'0'};
const digest=createHash('sha256').update(encodePQEthereumValueIntent(intent,review)).digest('hex');
const request={action:'sign',purpose:'TX-BATCH',memberCount:1,memberIndex:0,networkId,nativeChainId:'6423',account,operationId:'PUBLIC-ethereum-review',origin:'ynx-wallet:local-pq',ethereumValue:review,ledgerNonce:'0',requestDigest:digest,policyRevision:'1',pair:{pkA:'a'.repeat(5184),pkB:'b'.repeat(128)},reviewExecutionHeight:'6',executionHeight:'6',expiresAt:'2026-11-21T00:00:00.000Z'};
test('Ethereum permission binds original canonical value request and rejects altered reviewed fields',()=>{
 const parsed=bindTransactionPermissionRequest(request);assert.equal(parsed.requestDigest,digest);
 for(const change of [{ledgerNonce:'1'},{ethereumValue:{...review,value:'9'}},{ethereumValue:{...review,gasPrice:'2'}},{account:'0x'+'56'.repeat(20)},{networkId:'bb'.repeat(32)},{action:'broadcast'},{memberCount:2},{pair:{...request.pair,pkA:'c'.repeat(5184)}}]){
  if(change.pair){assert.notDeepEqual(bindTransactionPermissionRequest({...request,...change}).pair,parsed.pair);continue;}
  assert.throws(()=>bindTransactionPermissionRequest({...request,...change}));
 }
 assert.throws(()=>bindTransactionPermissionRequest({...request,transfer:{}}));
});
test('PUBLIC operation kernel is not a production Ethereum branded source',()=>{
 const source={async readOriginal(){throw Error('PUBLIC')},async recheck(){},retire(){},async join(){},async close(){}};
 const value=new TransactionPolicyResourceKernel({networkId,nativeChainId:'6423',owner:account,operation:'ethereum-value',at:new Date().toISOString()},source);
 assert.equal(isOriginalWalletEthereumValuePolicy(value),false);assert.equal(isOriginalWalletEthereumValuePolicy({}),false);
 assert.throws(()=>readOriginalWalletEthereumValuePolicyRequest(value),{code:'AUTH_ETHEREUM_VALUE_POLICY_NOT_SUPPLIED'});
});
test('PUBLIC kernel accepts only the same original review and refuses sign entry without matching ABI',async()=>{
 const {TransactionPermissionKernel}=await import('../src/original-policy-supplier/transaction-permission-kernel.mjs');
 const at=Date.parse(request.expiresAt)-10000;let entered=0;
 const peer={async readOriginal(){return{request,issuedAt:new Date(at).toISOString(),expiresAt:request.expiresAt};},assertCurrent(){},async recheck(){},enterOriginal(){entered++;},completeOriginal(){},assertCompletedCurrent(){},retire(){},async join(){},async close(){}};
 const permission=new TransactionPermissionKernel(request,peer,()=>at);await permission.initialize();
 assert.throws(()=>permission.enterSign(),{code:'AUTH_ETHEREUM_VALUE_SIGNER_NOT_SUPPLIED'});assert.equal(entered,0);await permission.close();
 const changed={...request,ethereumValue:{...review,value:'9'}};
 const changedPeer={...peer,async readOriginal(){return{request:changed,issuedAt:new Date(at).toISOString(),expiresAt:request.expiresAt};}};
 const rejected=new TransactionPermissionKernel(request,changedPeer,()=>at);await assert.rejects(()=>rejected.initialize());assert.equal(entered,0);await rejected.close();
 const changedPair={...request,pair:{...request.pair,pkA:'c'.repeat(5184)}};
 const pairPeer={...peer,async readOriginal(){return{request:changedPair,issuedAt:new Date(at).toISOString(),expiresAt:request.expiresAt};}};
 const rejectedPair=new TransactionPermissionKernel(request,pairPeer,()=>at);await assert.rejects(()=>rejectedPair.initialize(),{code:'AUTH_TX_PERMISSION_ORIGINAL_CHANGED'});assert.equal(entered,0);await rejectedPair.close();
});
