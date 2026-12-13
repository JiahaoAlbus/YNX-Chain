import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createPQWalletKeyHandle,destroyPQWalletKeyHandle,readPQWalletKeyPublic,signPQWalletNativeTransfer,signPQWalletNativeAction} from '@ynx-chain/wallet-auth/pq-wallet-key-backup';
import {encodePQNativeAction} from '@ynx-chain/wallet-auth/pq-native-action';
import {parsePQAccountAuthorization} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {encodePQNativeTransfer,pqPublicBindingToRegistrationKeys} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {DesktopWalletAuthority,MemoryPermissionStore} from '../../src/desktop-wallet-authority.mjs';
import {DesktopKeyLifecycle} from '../../src/key-lifecycle.mjs';
import {FileTransactionIntentStore} from '../../src/transaction-intent-store.mjs';
import {captureCometPolicyObservation} from '../../src/original-policy-supplier/comet-projection.mjs';
import {encodeObservedPolicyOriginal} from '../../src/original-policy-supplier/operator-policy-original.mjs';

// Test-only ephemeral SDK math. No real Native, account, approval, network
// or transport. The controlled vault hands back only public Member bytes.
export async function publicTransfer({typed=false,networkId=null}={}){
  const account='0x'+randomBytes(20).toString('hex'),chainId=networkId??randomBytes(32).toString('hex');
  const network={owner:account,chainId},handle=await createPQWalletKeyHandle(network);
  try{
    const {owner,pkA,pkB,algorithmVersion}=pqPublicBindingToRegistrationKeys(readPQWalletKeyPublic(handle));
    const snapshot=parsePQAccountAuthorization({
      owner,algorithmVersion,networkId:chainId,enabled:true,enableAt:'1',activeRevision:'1',ledgerNonce:'1',
      policyVersion:'YNX-ACCOUNT-POLICY/v1',executionHeight:'6',
      records:[{owner,pkA,pkB,algorithmVersion,revision:'1',registeredAt:'2',activeFrom:'3',ledgerNonce:'1'}]
    },{...network,nativeChainId:'6423'});
    const transfer={chainId,nativeChainId:'6423',from:account,to:'0x'+randomBytes(20).toString('hex'),amount:'5',fee:'1',nonce:'2'};
    if(typed){
      const action={chainId,nativeChainId:'6423',owner:account,nonce:'2',fee:'0',kind:'resource_delegation_create',
        payload:{provider:account,beneficiary:transfer.to,amountYNXT:'5',policyHash:'ab'.repeat(32),requestHash:'cd'.repeat(32),idempotencyKey:'isolated-delegate'}};
      return {account,chainId,snapshot,action,wire:signPQWalletNativeAction(handle,action,snapshot)};
    }
    const wire=signPQWalletNativeTransfer(handle,transfer,snapshot).body;
    return {account,chainId,snapshot,transfer,wire};
  }finally{destroyPQWalletKeyHandle(handle);}
}

export async function isolatedReview(t,{account,chainId,snapshot,transfer,action},wire,options={}){
  const directory=options.directory??await mkdtemp(path.join(tmpdir(),'ynx-isolated-member-'));
  if(!options.directory)t.after(()=>rm(directory,{recursive:true,force:true}));
  const filePath=path.join(directory,'journal.json'),store=new FileTransactionIntentStore({filePath});
  const lifecycle=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>({account}),method:'isolated'}});
  lifecycle.setFocused(true);await lifecycle.unlock();t.after(()=>lifecycle.lock());
  const policyBytes=JSON.stringify({version:snapshot.policyVersion,networkId:chainId,enableAt:snapshot.enableAt,records:snapshot.records});
  const observation=captureCometPolicyObservation({kind:'comet-node-observed-app-state/v1',source:'comet-rpc',recordsView:'committed',
    committedHeight:'5',committedAppHash:'a'.repeat(64),independentFinality:false},snapshot);
  const now=Date.now(),view=Object.freeze({version:'YNX-WALLET-TRANSACTION-POLICY/v3',networkId:chainId,nativeChainId:'6423',
    canonicalOwner:account,authorization:snapshot,observation,originalPolicy:encodeObservedPolicyOriginal(policyBytes,snapshot),
    observedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+60000).toISOString()});
  const policy={assertCurrent(){},readOriginal:()=>view,copyOriginalPolicyBytes:()=>Buffer.from(policyBytes),
    async recheck(){},retire(){},async join(){},async close(){}};
  const counts={captures:0,completed:0},capsule=Object.freeze({});
  const vault={authorization:lifecycle,async status(){return {initialized:true,account};},assertPQNativeTransactionAvailable(){},
    async withPQNativeTransaction(binding,request,capture,guard){
      guard.assert();assert.equal(binding.owner,account);assert.deepEqual(request.messageOriginal,Buffer.from(action?encodePQNativeAction(action):encodePQNativeTransfer(transfer)));
      if(options.captureNative)return options.captureNative(binding,request,(...args)=>{counts.captures++;return capture(...args);});
      counts.captures++;
      capture({member:Buffer.from(wire),callStatus:0,copyStatus:0,primitiveStatus:0,cleanupStatus:2,selected:true,...options.outcome});
      if(options.afterCapture)await options.afterCapture();
      guard.assert();
    }};
  let permission;
  const authority=new DesktopWalletAuthority({vault,permissions:new MemoryPermissionStore(),transactionSender:{submissions:{intentStore:store}},
    pqPolicySource:async()=>policy,pqPolicyRecognized:c=>c===policy,pqNetworkId:chainId,
    pqTransactionPermissionSource:async(request,selected,borrow)=>{
      assert.equal(selected,capsule);assert.equal(request.action,'sign');
      permission={readOriginal(){const {request,issuedAt,expiresAt}=borrow.readOriginal();return {...request,issuedAt,expiresAt};},
        assertCurrent:borrow.assertCurrent,recheck:borrow.recheck,enterSign:()=>borrow.enterOriginal('sign'),
        complete(value){options.beforeComplete?.();borrow.completeOriginal(value);counts.completed++;},close:options.close??borrow.close};
      return permission;
    },pqTransactionPermissionRecognized:p=>p===permission});
  const request=()=>lifecycle.run(()=>action
    ?authority.requestPQTypedAction({kind:action.kind,fee:action.fee,payload:action.payload})
    :authority.requestPQTransfer({to:transfer.to,amount:transfer.amount}));
  const pending=await request(),operationId=pending.request.id;
  return {store,filePath,counts,operationId,request,lock:()=>lifecycle.lock(),cold:()=>new FileTransactionIntentStore({filePath}),
    approveWithoutPermission:()=>lifecycle.run(()=>authority.approve(operationId)),
    approve:()=>lifecycle.run(()=>authority.approve(operationId,capsule))};
}
