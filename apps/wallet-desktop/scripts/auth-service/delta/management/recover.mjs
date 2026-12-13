// Service-only consumer. The original caller owns and releases the issuer.
// Never project a missing or interrupted operation as revoked, or call revoke.
import {assertOriginalProductPairIssuerOwnerV4} from '@ynx-chain/wallet-auth/product-pair-session-v4-source';
import {types} from 'node:util';
import {walletManagementTargetDATA,inspectWalletManagementRecoveryDATA}
  from '../../../../src/wallet-v4-management.mjs';

export async function readOriginalWalletRevocation({owner,selection,assertCurrent,signal}){
  assertOriginalProductPairIssuerOwnerV4(owner);
  const start=Date.now(),mono=performance.now();
  let floor=start;
  function current(){
    const refuse=()=>{throw Object.assign(Error('WALLET_V4_CONTEXT_CHANGED'),{code:'WALLET_V4_CONTEXT_CHANGED'});};
    if(!(signal instanceof AbortSignal)||signal.aborted||typeof assertCurrent!=='function')refuse();
    const check=assertCurrent();
    if(types.isPromise(check))Promise.prototype.catch.call(check,()=>{});
    const now=Date.now(),elapsed=performance.now()-mono;
    if(check!==undefined||signal.aborted||now<floor||elapsed<0||Math.max(now-start,elapsed)>=5000)refuse();
    floor=now;
  }
  current();
  if(!Object.isFrozen(selection))throw Object.assign(Error('WALLET_V4_IMMUTABLE_ORIGINAL_REQUIRED'),
    {code:'WALLET_V4_IMMUTABLE_ORIGINAL_REQUIRED'});
  const request=walletManagementTargetDATA(selection,floor);
  current();
  const response=await owner.recover(request.recoverOriginal);
  current();
  const result=inspectWalletManagementRecoveryDATA(selection,response,floor);
  current();
  if(Math.max(floor,start+performance.now()-mono)>=request.deadlineMs)throw Object.assign(Error('WALLET_V4_EXPIRED'),{code:'WALLET_V4_EXPIRED'});
  return result;
}

// Private paired-service preflight only. This joins the admitted original
// store snapshot and the exact HTTP proof math. No nonce consumption, grant,
// network, reserve, mutation or live-current authority escapes this call.
import {assertOriginalProductSessionDeviceV4ServerCurrentOwner}
  from '@ynx-chain/wallet-auth/product-pair-session-v4-source';
import {inspectProductSessionDeviceRegistrationOriginalV4Data}
  from '@ynx-chain/wallet-auth/product-session-device-registration-v4';
import {inspectWalletManagementHTTPProofDATA} from '../../../../src/wallet-v4-management.mjs';

export async function inspectManagementDeviceOriginDATA({owner,selection,packet,proofHeader,assertCurrent,signal}){
  const source=assertOriginalProductSessionDeviceV4ServerCurrentOwner(owner).deviceCurrent;
  const fail=()=>{throw Object.assign(Error('WALLET_V4_MANAGEMENT_ORIGINAL_CHANGED'),
    {code:'WALLET_V4_MANAGEMENT_ORIGINAL_CHANGED'});};
  if(!selection||!Object.isFrozen(selection)||types.isProxy(selection)||!packet||!Object.isFrozen(packet)||
      types.isProxy(packet)||Object.getPrototypeOf(packet)!==Object.prototype||
      !['operationId','body','unsignedOriginal','messageSHA256'].every(k=>
        typeof Object.getOwnPropertyDescriptor(packet,k)?.value==='string')||
      typeof proofHeader!=='string'||proofHeader.length>196608||
      typeof assertCurrent!=='function'||!(signal instanceof AbortSignal))fail();
  const start=Date.now(),mono=performance.now(),context=Object.freeze({signal});
  let floor=start,end=start+5000;
  function live(){
    if(signal.aborted)fail();
    const ok=assertCurrent();
    if(types.isPromise(ok))Promise.prototype.catch.call(ok,()=>{});
    const now=Date.now(),elapsed=performance.now()-mono;
    if(signal.aborted||ok!==undefined||now<floor||elapsed<0||Math.max(now,start+elapsed)>=end)fail();
    floor=now;
    return now;
  }
  const target=walletManagementTargetDATA(selection,live());
  if(target.operationId!==packet.operationId||target.revokeOriginal!==packet.body)fail();
  const {record}=inspectProductSessionDeviceRegistrationOriginalV4Data(Buffer.from(selection.registrationOriginal));
  const session=JSON.parse(selection.sessionOriginal);
  const expected=Object.freeze({...Object.fromEntries(['networkId','canonicalOwner','productId','clientId',
    'platform','applicationId','bundleId','packageId','origin','callback','deviceId','generation',
    'registrationId','revision'].map(k=>[k,record[k]])),account:session.account,
    sessionBinding:target.sessionBinding,registrationDigest:target.registrationDigest});
  const checked=inspectWalletManagementHTTPProofDATA(selection,packet,proofHeader,live());
  end=Math.min(end,target.deadlineMs,Date.parse(JSON.parse(packet.unsignedOriginal).expiresAt));
  live();
  const held=await source.readCurrent(expected,context);
  function match(){
    live();
    if(source.readSessionOriginal(held)!==selection.sessionOriginal||
       !Buffer.from(source.readRegistrationOriginal(held)).equals(Buffer.from(selection.registrationOriginal)))fail();
    live();
  }
  match();
  if(await source.assertCurrent(held,context)!==undefined)fail();
  match();
  return Object.freeze({...checked,requestDigest:target.requestDigest,registrationDigest:target.registrationDigest,
    managementStatus:'PAIR_V4_MANAGEMENT_PROOF_NOT_SUPPLIED',nonceConsumed:false,
    localRevocation:false,remoteRevocationConfirmed:false});
}
