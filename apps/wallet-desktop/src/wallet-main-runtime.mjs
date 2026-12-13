// Only the original SDK bootstrap owns the image. In particular a device
// finalizer must not acquire/retire a second copy of this process-wide lease.
import {types} from 'node:util';
import {initializeOriginalWalletMainNamespaceV1} from '@ynx-chain/wallet-auth/original-wallet-main-namespace-bootstrap';
import {assertOriginalAuthRuntimeImageAdmissionOwnerV1,assertOriginalAuthRuntimeImagePreLoadCurrentV1} from '../../../packages/wallet-auth/src/original-auth-runtime-image-source-v1.js';
import {createWalletMainNamespaceStartup} from './wallet-main-namespace-startup.mjs';

export const originalMainNamespaceStartup=createWalletMainNamespaceStartup({initialize:initializeOriginalWalletMainNamespaceV1});
const fail=code=>{throw Object.assign(Error(code),{code});};
function live(){
 const state=originalMainNamespaceStartup.statusDATA();
 if(state.closing||state.drained||state.cleanupErrorPresent)fail('WALLET_MAIN_STARTUP_RETIRED');
 if(state.startupErrorPresent)throw state.startupError;
 if(!state.selected||!state.attemptPresent||!state.completionRetained)fail('WALLET_MAIN_STARTUP_REQUIRED');
}
// Invocation is always in Main. No renderer-selected lease, path or endpoint,
// and no way to authorize a transaction, consume an approval or mint a Root.
export async function refreshWalletImage(...args){
 if(args.length)fail('WALLET_MAIN_IMAGE_ZERO_INPUT');
 live();
 const attempt=originalMainNamespaceStartup.start(); // already selected above
 const original=await originalMainNamespaceStartup.settle(attempt);
 live();
 const held=Object.getOwnPropertyDescriptor(original,'admission')?.value;
 if(!held||types.isProxy(held)||assertOriginalAuthRuntimeImageAdmissionOwnerV1(held)!==held)
   fail('WALLET_MAIN_IMAGE_ORIGINAL_REQUIRED');
 // The SDK limits each successful current check to 5 seconds. Re-enter the
 // same owner after a user dialog. Do not extend a stale lease in memory.
 if(await held.recheck()!==undefined)fail('WALLET_MAIN_IMAGE_CURRENT_REQUIRED');
 live();
 if(assertOriginalAuthRuntimeImageAdmissionOwnerV1(held)!==held||
    assertOriginalAuthRuntimeImagePreLoadCurrentV1()!==undefined)
   fail('WALLET_MAIN_IMAGE_CURRENT_REQUIRED');
 live();
}
