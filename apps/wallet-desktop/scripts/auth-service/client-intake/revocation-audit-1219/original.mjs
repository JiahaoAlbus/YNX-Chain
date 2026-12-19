// Private service-side consumer. Keep outside release/ and use that image's
// module instances. No RPC, current GET lease, public setter or writer.
import {realpathSync} from 'node:fs';
import {join} from 'node:path';
import {types} from 'node:util';
import {assertOriginalWalletV4Resources as owned} from '../release/packages/wallet-auth/src/product-pair-session-v4-source.js';
import {productPairSessionV4ActorDATA as actor} from '../release/packages/wallet-auth/src/product-pair-session-v4-issuer.js';
import {walletManagementTargetDATA as target} from '../release/packages/wallet-auth/src/wallet-management-target.mjs';
import {originalWalletLookupDATA, auditOriginalWalletRevocation} from '../release/packages/wallet-auth/src/wallet-revocation-lookup.mjs';
import {originalDeviceV4ServerCurrentHostOptions as host} from '../release/packages/wallet-auth/scripts/original-device-v4-server-current-launcher.mjs';
import * as files from '../release/packages/wallet-auth/scripts/runtime-image-commissioning/protected-inputs.mjs';
import {check} from '../release/apps/wallet-desktop/scripts/auth-service/commissioning/stage.mjs';
import {service,normalized} from '../release/apps/wallet-desktop/scripts/auth-service/client-intake/installer-1219/graph.mjs';
import {immutable} from '../release/apps/wallet-desktop/scripts/auth-service/client-intake/attach-current-1219/protection.mjs';
import {ready} from '../release/apps/wallet-desktop/scripts/auth-service/client-intake/attach-current-1219/attached.mjs';
import {holdSelected} from '../release/apps/wallet-desktop/scripts/auth-service/client-intake/attach-current-1219/selection.mjs';
import {prepareIntakeRequestReview} from '../release/apps/wallet-desktop/scripts/auth-service/client-intake/request-current-1219/original.mjs';
import {observeOnce} from '../release/apps/wallet-desktop/scripts/auth-service/client-intake/request-current-1219/observation-window.mjs';
import {prepareCurrentTransferReader} from '../release/apps/wallet-desktop/scripts/auth-service/client-intake/transfer-current-1219/reader.mjs';

const gateway=realpathSync.native(new URL('../release/',import.meta.url));
const linkFields=['applicationReference','reviewReference','packet','requestDigest','sessionBinding'];

// This independent consumer loads its own reader, so it must apply the
// attachment's existing owner and ACL checks on both sides of preparation.
function protectedReader(){
  immutable(service);
  for(const [path,[kind]] of normalized(service,true,true).map){
    if(kind!=='l')immutable(join(service,path));
  }
}

function snapshot(link){
  check(link&&!types.isProxy(link)&&Object.getPrototypeOf(link)===Object.prototype,'WALLET_AUDIT_LINK');
  const fields=Object.getOwnPropertyDescriptors(link);
  check(Reflect.ownKeys(fields).length===linkFields.length&&linkFields.every(k=>
    fields[k]?.enumerable&&Object.hasOwn(fields[k],'value')),'WALLET_AUDIT_LINK');
  const p=fields.packet.value;
  check(!types.isProxy(p)&&Buffer.isBuffer(p)&&!(p.buffer instanceof SharedArrayBuffer)&&
    p.length>0&&p.length<=32768,'WALLET_AUDIT_PACKET');
  return Object.freeze({...link,packet:Buffer.from(p)});
}

// Compare the original request, BOTH account keys, the installed application
// and its exact review. Never take an application operation ID from a caller.
function correlate(verifier,link,selection,noteOriginal,at){
  check(selection&&!types.isProxy(selection)&&Object.isFrozen(selection),'WALLET_AUDIT_SELECTION');
  const selected=target(selection,at);
  const {requestOriginal,sessionOriginal:session,registrationOriginal:registration}=selection;
  const s=JSON.parse(session),r=JSON.parse(registration);
  const checked=verifier.inspectOriginalDATA({...link,requestOriginal},
    {actor:actor(s,r,s.account),session,registration});
  check(checked.state==='original-bytes-correlated'&&checked.currentObserved===false&&
    checked.dataOnly===true&&checked.authorized===false,'WALLET_AUDIT_ORIGINAL');
  // inspectOriginalDATA already reconciled every byte of the packet with
  // the independently derived application and the selected review reference.
  const {operationId}=JSON.parse(JSON.parse(link.packet.toString('utf8')).receipt);
  const query=originalWalletLookupDATA(selection,operationId,noteOriginal,at);
  check(query.sessionBinding===link.sessionBinding&&selected.requestDigest===link.requestDigest&&
    query.operationId!==operationId,'WALLET_AUDIT_BINDING');
  return operationId;
}

// Offline comparison of PUBLIC input only. This view can never be promoted
// to an issuer read. No request, operation ID or lookup packet escapes.
export async function prepareRevocationComparisonDATA(receivingRoot){
  const verifier=await prepareIntakeRequestReview(receivingRoot,gateway);
  return Object.freeze(function compare(link,selection,noteOriginal,at){
    correlate(verifier,snapshot(link),selection,noteOriginal,at);
    return Object.freeze({state:'original-bytes-correlated',outcomeUnknown:true,
      currentObserved:false,authorized:false,managementApproved:false,retryAuthorized:false,
      transactionAuthorized:false,maySign:false,newSession:false,globalRevocation:false,
      historical:true,dataOnly:true,queryOnly:true});
  });
}

// Only the original host may retain this closure. The caller keeps its
// original private note/ledger selection held and synchronously checks it
// in assertFresh. Errors (including close failures) leave the outcome unknown.
export async function prepareOriginalRevocationAudit(owner,resources,reference){
  owned(owner,resources);
  check(ready(reference),'WALLET_AUDIT_INTAKE');
  const provider=host(reference).deviceCurrent;
  function current(){
    owned(owner,resources);
    check(provider&&ready(reference)&&host(reference).deviceCurrent===provider,'WALLET_AUDIT_CHANGED');
  }
  const receivingRoot=join(service,'reader');
  protectedReader();
  const verifier=await prepareIntakeRequestReview(receivingRoot,gateway);
  current();
  const reader=await prepareCurrentTransferReader(receivingRoot);
  protectedReader();
  current();

  return Object.freeze(async function readOriginal(selection,noteOriginal,signal,assertFresh){
    current();
    check(signal instanceof AbortSignal&&!types.isProxy(signal)&&typeof assertFresh==='function'&&
      selection&&!types.isProxy(selection)&&Object.isFrozen(selection),'WALLET_AUDIT_CONTEXT');
    function fresh(){
      AbortSignal.prototype.throwIfAborted.call(signal);
      current();
      const value=assertFresh();
      if(types.isPromise(value))Promise.prototype.catch.call(value,()=>{});
      check(value===undefined,'WALLET_AUDIT_CONTEXT');
      AbortSignal.prototype.throwIfAborted.call(signal);
      current();
    }
    fresh();
    const {registrationDigest,sessionBinding,requestDigest,deadlineMs}=target(selection,Date.now());
    // Do not use walletSessionLocator: a revoked session is no longer ACTIVE.
    // Keep the original slot AND file holds until the physical read settles.
    const result=await observeOnce(owner,sessionBinding,signal,fresh,async ({live,limit,abortContext})=>{
      limit(deadlineMs);
      const held=holdSelected(registrationDigest,files,reader);
      let failure;
      try{
        const link=snapshot(held.linkDATA(requestDigest,sessionBinding));
        const applicationOperationId=correlate(verifier,link,selection,noteOriginal,live());
        const assertCurrent=()=>{live();held.current();live();};
        const observation=await auditOriginalWalletRevocation({
          owner,selection,applicationOperationId,noteOriginal,signal:abortContext.signal,assertCurrent
        });
        assertCurrent();
        const after=held.linkDATA(requestDigest,sessionBinding);
        check(linkFields.every(k=>k==='packet'?link.packet.equals(after.packet):link[k]===after[k]),
          'WALLET_AUDIT_SELECTION_CHANGED');
        return observation;
      }catch(error){failure={error};throw error}
      finally{
        try{held.close()}catch(close){
          if(failure)throw new AggregateError([failure.error,close],'WALLET_AUDIT_CLEANUP',{cause:failure.error});
          throw close;
        }
      }
    });
    fresh();
    check(Date.now()<deadlineMs,'WALLET_AUDIT_EXPIRED');
    return result;
  });
}
