// First contact. Public fields only. It precedes device creation and cannot
// be used as a credential, current status, signed role or account approval.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {canonicalJSON,productPlatformBinding,parseProductSessionRegistry,ynxAddressFromEVM}
  from '@ynx-chain/wallet-auth';
import {createOriginalDeviceIdentityDATA} from '@ynx-chain/wallet-auth/original-device-create-intent';
import {validatePQPublicBinding} from '@ynx-chain/wallet-auth/pq-wallet-contract';
import {pqPublicBindingToRegistrationKeys} from '@ynx-chain/wallet-auth/pq-wallet-authorization';

export const clientNetwork='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
export const walletRegistryPin='5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6';
const applicationFields=['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback'];
const fail=code=>{throw Object.assign(Error(code),{code,data:{code}});};
export const sha256=b=>createHash('sha256').update(b).digest('hex');
export function installedClientRegistry(){
  const path=new URL('../product-session-registry.json',import.meta.resolve('@ynx-chain/wallet-auth'));
  const bytes=readFileSync(path);
  if(sha256(bytes)!==walletRegistryPin)fail('WALLET_CLIENT_REGISTRY_NOT_INSTALLED');
  return parseProductSessionRegistry(JSON.parse(bytes));
}
function makeBody(projection,deviceId,profile) {
  if(!['isolated-application','installed-application'].includes(profile)||
    !/^wm-[0-9a-f]{64}$/.test(deviceId)||typeof deviceId!=='string')fail('WALLET_CLIENT_DEVICE');
  const binding=validatePQPublicBinding(projection);
  if(binding.chainId!==clientNetwork||!/^0x[0-9a-f]{40}$/.test(binding.owner))fail('WALLET_CLIENT_OWNER');
  const registry=installedClientRegistry(),mac=productPlatformBinding(registry,'wallet','macos');
  const application=Object.fromEntries(applicationFields.map(name=>[name,mac[name]]));
  const identity={networkId:clientNetwork,canonicalOwner:binding.owner,account:ynxAddressFromEVM(binding.owner),
    ...application,deviceId};
  const original=createOriginalDeviceIdentityDATA(identity);
  const keys=pqPublicBindingToRegistrationKeys(binding);
  if(!/[1-9a-f]/.test(keys.pkA)||!/[1-9a-f]/.test(keys.pkB))fail('WALLET_CLIENT_PAIR');
  const publicBindingSHA256=sha256(canonicalJSON({kind:'YNX_WALLET_PQ_PUBLIC_PROPOSAL/v1',
    protocolVersion:binding.protocolVersion,suite:binding.suite,networkId:binding.chainId,
    nativeChainId:'6423',owner:binding.owner,pkA:keys.pkA,pkB:keys.pkB}));
  return Object.freeze({kind:'YNX_WALLET_DEVICE_APPLICATION/v1',profile,
    registrySHA256:walletRegistryPin,chainId:mac.chainId,identity:Object.freeze(identity),
    deviceIdentitySHA256:sha256(original.stableDeviceIdentity),publicBinding:binding,publicBindingSHA256});
}
export function walletApplication(projection,deviceId,profile) {
  const body=makeBody(projection,deviceId,profile);
  // A local operation ID, scoped to this installation and public key pair.
  // Never feed it to the transaction signer, issuer or generation allocator.
  const operationId=sha256(canonicalJSON(body));
  const original=canonicalJSON({body,operationId});
  return Object.freeze({operationId,original,digest:sha256(original),body});
}
export function parseWalletApplication(original,expectedProfile){
  if(typeof original!=='string'||!original.isWellFormed()||Buffer.byteLength(original)>12288)
    fail('WALLET_CLIENT_APPLICATION_SIZE');
  const {body}=JSON.parse(original);
  if(body?.profile!==expectedProfile)fail('WALLET_CLIENT_PROFILE');
  const result=walletApplication(body.publicBinding,body.identity.deviceId,expectedProfile);
  if(result.original!==original)fail('WALLET_CLIENT_APPLICATION_CHANGED');
  return result;
}
