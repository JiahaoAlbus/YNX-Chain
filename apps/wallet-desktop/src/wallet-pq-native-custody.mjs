import {createRequire} from 'node:module';
import {types} from 'node:util';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {pqRegisteredPublicBinding} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {refreshWalletImage} from './wallet-main-runtime.mjs';
import {loadOriginalAuthIdentityNativeImage} from '../../../packages/wallet-auth/src/original-auth-identity-fixed-native-image.js';
import {takeWalletTransferObservation} from './wallet-v4-current.mjs';
import {pqTransferV2PublicOperandsDATA,inspectPQTransferV2SignDATA,inspectPQTransferV2ReadDATA,parsePQTransferV2OriginalDATA} from './wallet-pq-v2-original.mjs';
import {validatePQPublicBinding,exactPQRecord} from '@ynx-chain/wallet-auth/pq-wallet-contract';
const require=createRequire(import.meta.url);
const names=['originalPQOpen','originalPQCurrent','originalPQRetire','originalPQTransactionOnce','originalPQCopyOutcome','originalPQClose','originalPQReleaseClosed','originalPQCapabilities'];
const failure=(code,status)=>Object.assign(Error(code),{code,...(status===undefined?{}:{nativeStatus:status})});
const buffer=(value,max)=>Buffer.isBuffer(value)&&!(value.buffer instanceof SharedArrayBuffer)&&value.length>0&&value.length<=max;
function fixedNative(){if(process.platform!=='darwin')throw failure('PQ_NATIVE_PLATFORM_NOT_SUPPLIED');return require('../native/original-auth-identity.node');}
// Capability selection is not admission. The private addon must independently
// find a current registered lease for the exact operation. V1 never substitutes.
export function assertPQTransactionV2Available(api){
 const required=['originalPQV2Capabilities','originalPQTransactionOnceV2','originalPQCopyOutcomeV2','originalPQReadOriginalV2'];
 if(!api||required.some(k=>typeof api[k]!=='function')||api.originalPQV2Capabilities()!==2)
   throw failure('PQ_NATIVE_V2_ORIGINAL_OWNER_NOT_SUPPLIED');
}
function checkedOriginal(raw,marker,read){
 exactPQRecord(raw,['nativeStatus','callStatus','outcome','memberBuffer']);
 if(!Number.isInteger(raw.nativeStatus))throw failure('PQ_NATIVE_OUTCOME_INVALID');
 if(raw.nativeStatus!==0)throw failure('PQ_NATIVE_ORIGINAL_UNAVAILABLE',raw.nativeStatus);
 const result=(read?inspectPQTransferV2ReadDATA:inspectPQTransferV2SignDATA)(
   marker,marker.v2Original,raw.callStatus,raw.outcome,raw.memberBuffer);
 const length=result.memberVerified?Number(Buffer.from(raw.outcome).readBigUInt64LE(0)):0;
 return Object.freeze({result,member:Buffer.from(raw.memberBuffer.subarray(0,length))});
}
const originalReads=new WeakMap();
// The store accepts only results obtained via the private, fixed read path.
// Returning the same verified member never grants permission to broadcast it.
export function takeVerifiedTransferRead(marker,ticket){
 const state=originalReads.get(ticket);
 if(!state||state.marker!==canonicalJSON(marker))throw failure('PQ_NATIVE_ORIGINAL_READ_REQUIRED');
 originalReads.delete(ticket);return state;
}
// Sole Main-private fixed addon. An owner ID is custody, never Source or user
// approval. No portable fallback, store, renderer/preload export or async pool.
export function createOriginalNativePQCustody({load=fixedNative}={}){
 let native;const held=new Set();
 function available(initial=false){native??=load();const required=initial?[...names,'originalPQOpenInitial','originalPQInitialOnce']:names,capability=initial?3:1;if(required.some(name=>typeof native?.[name]!=='function')||(native.originalPQCapabilities()&capability)!==capability)throw failure('PQ_NATIVE_MATCHED_BINDING_REQUIRED');return native;}
 function availableV2(){
   // Check the fixed image BEFORE a require, including if the original PQ
   // compatibility API was loaded earlier for a different account operation.
   const pinned=load===fixedNative?loadOriginalAuthIdentityNativeImage():null;
   const api=available();
   if(load===fixedNative&&api!==pinned)throw failure('WALLET_MAIN_NATIVE_IMAGE_CHANGED');
   assertPQTransactionV2Available(api);return api;
 }
 async function renewV2(guard){
   guard.assert();if(load===fixedNative)await refreshWalletImage();
   guard.assert();
 }
 const confirmations=new WeakMap();
 function assertCanPublishV2(){
   if(typeof availableV2().originalPQPublishV2!=='function')throw failure('PQ_NATIVE_V2_PROFILE_NOT_SUPPLIED');
   if(typeof native.originalPQConfirmationSignV1!=='function')throw failure('PQ_CONFIRMATION_NOT_SUPPLIED');
 }
 // Obtain the distinct, user-present confirmation *before* unsealing the
 // transaction keys. A cancelled or late dialog can never publish or sign.
 async function confirmOriginalV2(marker,ticket,guard){
   await renewV2(guard);assertCanPublishV2();
   const {packet,check}=takeWalletTransferObservation(ticket,marker);
   const operation=Buffer.from(marker.operationId,'ascii');
   let signature;
   try{
     if(!operation.length||operation.length>128||!buffer(packet,8388608-144))
       throw failure('PQ_NATIVE_V2_PUBLICATION_INVALID');
     guard.assert();check();
     const pending=native.originalPQConfirmationSignV1(operation,packet);
     if(!types.isPromise(pending))throw failure('PQ_CONFIRMATION_RESULT_REQUIRED');
     signature=await pending;
     check();guard.assert();
     await renewV2(guard);check();assertCanPublishV2();
     if(!buffer(signature,72)||signature.length<8||signature[0]!==0x30||signature[1]!==signature.length-2)
       throw failure('PQ_CONFIRMATION_RESULT_REQUIRED');
     const proposal=JSON.parse(packet.toString('utf8'));
     if(canonicalJSON(proposal.original)!==canonicalJSON(marker.v2Original)||
        !Buffer.from(canonicalJSON(proposal)).equals(packet))throw failure('PQ_CONFIRMATION_CHANGED');
     const delivery=Buffer.from(canonicalJSON({approval:signature.toString('base64url'),proposal}));
     const key=Object.freeze(Object.create(null));
     confirmations.set(key,{marker,check,delivery,operation,guard});
     return key;
   }finally{packet.fill(0);if(buffer(signature,72))signature.fill(0);}
 }
 function publishOriginalV2(marker,ticket,guard){
   const state=confirmations.get(ticket);confirmations.delete(ticket);
   if(!state)throw failure('PQ_CONFIRMATION_REQUIRED');
   const {delivery,operation,check}=state;
   try{
     if(marker!==state.marker||state.guard!==guard||marker.operationId!==operation.toString('ascii')||
        canonicalJSON(JSON.parse(delivery.toString('utf8')).proposal.original)!==canonicalJSON(marker.v2Original))
       throw failure('PQ_CONFIRMATION_CHANGED');
     assertCanPublishV2();guard.assert();check();
     const result=native.originalPQPublishV2(operation,delivery);
     if(result!==0)throw failure('PQ_NATIVE_V2_PUBLICATION_UNRESOLVED',result);
     check();guard.assert();
   }finally{delivery.fill(0);}
 }
 async function readOriginalV2(marker,guard){
   guard.assert();const data=parsePQTransferV2OriginalDATA(marker,marker.v2Original);
   await renewV2(guard);
   const api=availableV2();guard.assert();
   const packet=api.originalPQReadOriginalV2(Buffer.from(data.operationId,'ascii'));
   const {member,result}=checkedOriginal(packet,marker,true);guard.assert();
   const ticket=Object.freeze({...result});
   if(load===fixedNative&&result.memberVerified)
     originalReads.set(ticket,Object.freeze({marker:canonicalJSON(marker),member,result}));
   return ticket;
 }
 function openOwner(wire,credential,expected,initial=null){
  const api=available(initial!==null),binding=validatePQPublicBinding(expected);
  if(!buffer(wire,196608)||typeof credential!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(credential))throw failure('PQ_NATIVE_BACKUP_BINDING_REQUIRED');
  const password=Buffer.from(credential,'ascii');let packet;
  try{packet=initial===null?api.originalPQOpen(wire,password,Buffer.from(JSON.stringify(binding))):api.originalPQOpenInitial(wire,password,Buffer.from(JSON.stringify(binding)),initial.messageOriginal,initial.genesisOriginal,initial.genesisPin,BigInt(initial.nativeChainId),Buffer.from(initial.executionHeight));}finally{password.fill(0);}
  // Retain the original returned ID before inspecting status/currentness.
  const id=Object.getOwnPropertyDescriptor(packet??{},'ownerId')?.value;
  let originalV2=null;
  let selected=false,retired=false,released=false,firstOutcome=null,notified=false,captureFailed=false,captureCause,closeResult=null,closeEntered=false,debt=false;
  const owner={};if(typeof id==='bigint'&&id>0n)held.add(owner);
  const check=code=>{if(code!==0)throw failure('PQ_NATIVE_CUSTODY_FAILED',code);};
  function current(){if(retired||released||closeEntered)throw failure('PQ_NATIVE_RETIRED');check(api.originalPQCurrent(id));}
  // A frozen object does not freeze its Buffer. Never give the capture
  // callback or the reader an alias to the retained original. PQTXCopy's
  // callStatus covers the copy only, not the original transaction call.
  function detached(value,readbackOnly=false){
   return Object.freeze({...value,member:Buffer.from(value.member),...(readbackOnly?{readbackOnly:true}:{})});
  }
  function retain(raw,capture,readbackOnly=false){
   exactPQRecord(raw,['callStatus','copyStatus','primitiveStatus','cleanupStatus','selected','member']);
   if(!Number.isInteger(raw.callStatus)||!Number.isInteger(raw.copyStatus)||!Number.isInteger(raw.primitiveStatus)||![0,1,2,3].includes(raw.cleanupStatus)||typeof raw.selected!=='boolean'||!types.isUint8Array(raw.member)||raw.member.buffer instanceof SharedArrayBuffer||raw.member.byteLength>98304)throw failure('PQ_NATIVE_OUTCOME_INVALID');
   check(raw.copyStatus);
   const value=detached(raw);
   if(firstOutcome&&(firstOutcome.primitiveStatus!==value.primitiveStatus||firstOutcome.cleanupStatus!==value.cleanupStatus||firstOutcome.selected!==value.selected||!firstOutcome.member.equals(value.member)))throw failure('PQ_NATIVE_ORIGINAL_OUTCOME_CHANGED');
   if(value.selected)firstOutcome??=value;
   if(value.selected&&![1,2].includes(value.cleanupStatus))debt=true;
   if(value.member.length&&!notified){const view=detached(value,readbackOnly);notified=true;try{capture(view);}catch(error){captureFailed=true;captureCause=error;debt=true;throw error;}}
   return firstOutcome??value;
  }
  function copy(capture){
   if(released)throw failure('PQ_NATIVE_RETIRED');
   if(originalV2)return retainV2(api.originalPQCopyOutcomeV2(id),capture,true);
   return retain(api.originalPQCopyOutcome(id),capture,true);
  }
  function retire(){if(released||retired)return;retired=true;try{check(api.originalPQRetire(id));}catch(error){debt=true;throw error;}}
  function retainV2(raw,capture,readbackOnly){
   let checked;
   try{checked=checkedOriginal(raw,originalV2,false);}
   catch(cause){
     // Main needs custody of the first bounded native output even if the
     // member does not authenticate this review. A failed observation stays
     // readback-only, never a normally saveable transfer or a second sign.
     // Never let a malformed JS object, shared backing, or oversized span
     // reach the capture callback. Preserve the first validation failure.
     try{
       exactPQRecord(raw,['nativeStatus','callStatus','outcome','memberBuffer']);
       if(raw.nativeStatus===0&&Number.isInteger(raw.callStatus)&&
          buffer(raw.outcome,16)&&raw.outcome.length===16&&
          buffer(raw.memberBuffer,98304)&&raw.memberBuffer.length===98304){
         const n=raw.outcome.readBigUInt64LE(0);
         if(n>0n&&n<=98304n&&!notified){
           const value={callStatus:raw.callStatus,copyStatus:0,primitiveStatus:raw.outcome.readInt32LE(8),
             cleanupStatus:raw.outcome.readUInt32LE(12),selected:true,
             member:Buffer.from(raw.memberBuffer.subarray(0,Number(n)))};
           retain(value,capture,true);
         }
       }
     }catch{debt=true;}
     throw cause;
   }
   const {result,member}=checked;
   if(!result.memberVerified||result.callStatus!==0)throw failure('PQ_NATIVE_SIGN_RESULT_UNCONFIRMED',result.callStatus);
   return retain({callStatus:result.callStatus,copyStatus:0,primitiveStatus:result.originalStatus,
     cleanupStatus:result.originalCleanup,selected:true,member},capture,readbackOnly);
  }
  function transactionV2(request,capture){
   if(availableV2()!==api)throw failure('WALLET_MAIN_NATIVE_IMAGE_CHANGED');
   exactPQRecord(request,['v2Marker','messageOriginal','policyOriginal','nativeChainId','keyVersion','executionHeight']);
   const m=request.v2Marker,data=parsePQTransferV2OriginalDATA(m,m.v2Original);
   const operands=pqTransferV2PublicOperandsDATA(m,data);
   if(!buffer(request.messageOriginal,8192)||!buffer(request.policyOriginal,8388608)||
      !operands.message_original.equals(request.messageOriginal)||!operands.policy_original.equals(request.policyOriginal)||
      request.nativeChainId!==m.intent.nativeChainId||request.keyVersion!==m.intent.policyRevision||
      request.executionHeight!==data.signingSnapshot.executionHeight||
      canonicalJSON(pqRegisteredPublicBinding(data.signingSnapshot))!==canonicalJSON(binding))
     throw failure('PQ_NATIVE_TRANSACTION_BINDING_REQUIRED');
   current();selected=true;
   originalV2=Object.freeze({account:m.account,kind:m.kind,operationId:m.operationId,intent:data.intent,v2Original:data});
   try{return detached(retainV2(api.originalPQTransactionOnceV2(id,operands.operation_id),capture,false));}
   catch(cause){try{copy(capture);}catch{}throw cause;}
  }
  function transaction(request,capture){
   if(initial===null&&request&&!types.isProxy(request)&&
      ['operationId','operation_id','reviewOriginal','review_original','abi_version','version'].some(key=>Object.hasOwn(request,key)))
     assertPQTransactionV2Available();
   if(typeof capture!=='function')throw failure('PQ_NATIVE_ORIGINAL_CAPTURE_REQUIRED');current();if(selected)throw failure('PQ_NATIVE_SIGN_ONCE');
   if(initial===null&&request&&!types.isProxy(request)&&Object.hasOwn(request,'v2Marker'))return transactionV2(request,capture);
   if(initial===null){exactPQRecord(request,['messageOriginal','policyOriginal','nativeChainId','keyVersion','executionHeight']);
   if(!buffer(request.messageOriginal,8192)||!buffer(request.policyOriginal,8388608)||typeof request.nativeChainId!=='string'||! /^[1-9][0-9]{0,19}$/.test(request.nativeChainId)||BigInt(request.nativeChainId)>18446744073709551615n||![request.keyVersion,request.executionHeight].every(v=>typeof v==='string'&&/^[1-9][0-9]{0,19}$/.test(v)&&BigInt(v)<=18446744073709551615n))throw failure('PQ_NATIVE_TRANSACTION_BINDING_REQUIRED');}
   selected=true;let raw,failed=false,cause;
   try{raw=initial===null?api.originalPQTransactionOnce(id,request.messageOriginal,request.policyOriginal,BigInt(request.nativeChainId),Buffer.from(request.keyVersion),Buffer.from(request.executionHeight)):api.originalPQInitialOnce(id);retain(raw,capture);}catch(error){failed=true;cause=error;}
   if(failed){try{copy(capture);}catch{}throw cause;}
   check(raw.callStatus);if(raw.primitiveStatus!==0||raw.cleanupStatus!==2||raw.selected!==true||!raw.member.length)throw failure('PQ_NATIVE_SIGN_RESULT_UNCONFIRMED',raw.primitiveStatus);
   return detached(firstOutcome);
  }
  function close(capture){
   if(closeEntered){if(closeResult?.failed)throw closeResult.cause;return;}
   closeEntered=true;let failed=captureFailed,cause=captureCause,retained=false;
   const attempt=fn=>{try{fn();}catch(error){if(!failed){failed=true;cause=error;}}};
   attempt(()=>{try{copy(capture);retained=true;}catch(error){debt=true;throw error;}});attempt(()=>retire());
   let code;attempt(()=>{code=api.originalPQClose(id);check(code);});
   // Copy after close as well: a Native error cannot hide an existing Member.
   attempt(()=>{try{copy(capture);retained=true;}catch(error){debt=true;throw error;}});
   if(retained&&!debt)attempt(()=>{check(api.originalPQReleaseClosed(id));released=true;held.delete(owner);});
   if(!released)debt=true;
   if(debt&&!failed){failed=true;cause=failure('PQ_NATIVE_CLEANUP_UNRESOLVED');}
   closeResult={failed,cause};if(failed)throw cause;
  }
  Object.assign(owner,{assertCurrent:current,...(initial===null?{transactionOnce:transaction}:{initialOnce:capture=>transaction(null,capture)}),retire,close,cleanupUnresolved:()=>debt||!released,copyOutcome:capture=>detached(copy(capture),true)});Object.freeze(owner);
  if(typeof id!=='bigint'||id<=0n||packet?.status!==0){const error=failure('PQ_NATIVE_OPEN_FAILED',packet?.status);if(typeof id==='bigint'&&id>0n)Object.defineProperty(error,'partial',{value:owner});throw error;}
  return owner;
 }
 function openInitial(wire,credential,expected,request){
  exactPQRecord(request,['messageOriginal','genesisOriginal','genesisPin','nativeChainId','executionHeight']);
  if(!buffer(request.messageOriginal,4096)||!buffer(request.genesisOriginal,67108864)||!buffer(request.genesisPin,32)||request.genesisPin.length!==32||request.nativeChainId!=='6423'||typeof request.executionHeight!=='string'||! /^[1-9][0-9]{0,19}$/.test(request.executionHeight)||BigInt(request.executionHeight)>18446744073709551615n)throw failure('PQ_NATIVE_INITIAL_BINDING_REQUIRED');
  // Freeze exact public operands before opening keys. The Native initial owner
  // accepts no replacement message/Genesis/pin/height at sign-once entry.
  const initial=Object.freeze({...request,messageOriginal:Buffer.from(request.messageOriginal),genesisOriginal:Buffer.from(request.genesisOriginal),genesisPin:Buffer.from(request.genesisPin)});
  return openOwner(wire,credential,expected,initial);
 }
 return Object.freeze({readOriginalV2,assertCanPublishV2,confirmOriginalV2,publishOriginalV2,assertAvailableV2:()=>{availableV2();},assertAvailable:()=>{available();},assertInitialAvailable:()=>{available(true);},open:(wire,credential,expected)=>openOwner(wire,credential,expected),openInitial,cleanupUnresolved:()=>held.size!==0});
}
