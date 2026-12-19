// This module is part of the assembled issuer image. A missing intake image
// disables only Wallet CURRENT. Revoke has its own independent proof path.
import {join,resolve} from 'node:path';
import {check} from '../../commissioning/stage.mjs';
import {service,normalized} from '../installer-1219/graph.mjs';
import {prepareIntakeRequestReview} from '../request-current-1219/original.mjs';
import {prepareCurrentTransferReader} from '../transfer-current-1219/reader.mjs';
import {immutable} from './protection.mjs';
import {holdSelected} from './selection.mjs';
import {originalDeviceV4ServerCurrentHostOptions as host} from
  '../../../../../../packages/wallet-auth/scripts/original-device-v4-server-current-launcher.mjs';
import * as files from '../../../../../../packages/wallet-auth/scripts/runtime-image-commissioning/protected-inputs.mjs';

const installed=new WeakMap();
const gateway=resolve(import.meta.dirname,'../../../../../..');
function assertReceiver(){
  immutable(service);
  const {map}=normalized(service,true,true);
  for(const [rel,[kind]] of map){
    // reader() admits exactly the SDK's reviewed internal links. Their actual
    // targets and the directories containing them are also checked here.
    if(kind!=='l')immutable(join(service,rel));
  }
}

export async function retainWalletIntake(reference){
  const provider=host(reference).deviceCurrent;
  check(provider&&!installed.has(reference),'WALLET_LINK_NOT_READY');
  installed.set(reference,null);
  assertReceiver();
  const receiving=join(service,'reader');
  const verifier=await prepareIntakeRequestReview(receiving,gateway);
  const reader=await prepareCurrentTransferReader(receiving);
  assertReceiver();
  check(host(reference).deviceCurrent===provider,'WALLET_LINK_CHANGED');
  installed.set(reference,Object.freeze({provider,verifier,reader}));
}

export function ready(reference){
  const row=installed.get(reference);
  return !!row&&host(reference).deviceCurrent===row.provider;
}

export async function observeOriginal(owner,resources,reference,selection,abortContext,assertFresh){
  const row=installed.get(reference);
  const current=()=>{
    AbortSignal.prototype.throwIfAborted.call(abortContext.signal);
    check(row&&installed.get(reference)===row&&ready(reference),'WALLET_LINK_CHANGED');
    assertFresh();
  };
  current();
  const {registrationDigest,requestDigest,sessionBinding}=selection;
  const held=holdSelected(registrationDigest,files,row.reader);
  let failure;
  try{
    const query=held.linkDATA(requestDigest,sessionBinding);
    current();
    const result=await row.verifier.readCurrentDATA(owner,resources,reference,query,abortContext);
    held.current();
    current();
    check(result.state==='same-request-observed'&&result.currentObserved===true&&
      result.dataOnly===true&&result.queryOnly===true&&result.authorized===false&&
      result.transactionAuthorized===false&&result.maySign===false&&
      result.retryAuthorized===false&&result.newSession===false,'WALLET_LINK_OBSERVATION');
    // The original proof lease can change during the extra DATA lookup.
    check(await row.provider.assertCurrent(selection.lease,abortContext)===undefined,
      'WALLET_LINK_STALE');
    held.current();
    current();
  }catch(e){failure=e;throw e}
  finally{
    try{held.close()}catch(close){
      if(failure)throw new AggregateError([failure,close],'WALLET_LINK_CLEANUP',{cause:failure});
      throw close;
    }
  }
  current();
}
