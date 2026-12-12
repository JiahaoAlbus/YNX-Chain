import QRCode from "qrcode";
import { evmAddressFromYNX } from "@ynx-chain/wallet-auth";

const fail = () => { throw Object.assign(new Error("The receiving account could not be verified. Reopen Receive from your selected account."), { code: "RECEIVE_ACCOUNT_UNAVAILABLE" }); };

/** Encode only the selected public identity. No key access, RPC or image service. */
export async function createReceiveCode(expectedAccount, readAccountStatus) {
  const status = await readAccountStatus();
  try {
    if (!status?.initialized || typeof expectedAccount !== "string" || expectedAccount !== status.ynxAccount ||
        evmAddressFromYNX(expectedAccount) !== status.account) fail();
  } catch { fail(); }
  const uri = `ynx:${expectedAccount}?chainId=ynx_6423-1&asset=YNXT`;
  const { modules } = QRCode.create(uri, { errorCorrectionLevel: "M" });
  const current = await readAccountStatus();
  if (!current?.initialized || current.ynxAccount !== expectedAccount || current.account !== status.account) fail();
  return { account: expectedAccount, chainId: "ynx_6423-1", asset: "YNXT", uri, size: modules.size, modules: Array.from(modules.data) };
}

/** Explicit same selected account's supported 20-byte compatibility encoding.
 * The existing checksum codec and two selected-status reads are the binding;
 * no prefix substitution, lookup service, key or network permission is used. */
export async function createYNXEVMCompatibilityReceiveCode(expectedAccount,readAccountStatus){
 const initial=await readAccountStatus();
 if(!initial?.initialized||initial.ynxAccount!==expectedAccount)fail();
 const account=evmAddressFromYNX(expectedAccount);if(account!==initial.account)fail();
 const {modules}=QRCode.create(account,{errorCorrectionLevel:'M'});
 const after=await readAccountStatus();if(!after?.initialized||after.account!==account||after.ynxAccount!==expectedAccount)fail();
 return Object.freeze({format:'evm',nativeAccount:expectedAccount,account,chainId:'ynx_6423-1',asset:'YNXT',payload:account,size:modules.size,modules:Array.from(modules.data)});
}

export async function resolveReceivingAddress(input,readAccountStatus){
 const keys=['address','direction','networkId'];
 if(!input||Reflect.ownKeys(input).length!==keys.length||keys.some(k=>!Object.hasOwn(Object.getOwnPropertyDescriptor(input,k)??{},'value')))throw Object.assign(Error('Invalid address format'),{code:'RECEIVE_RESOLVER_INVALID'});
 const {address,direction,networkId}=input;
 if(networkId!=='ynx_6423-1'||!['ynx-to-evm','evm-to-ynx'].includes(direction)||typeof address!=='string')throw Object.assign(Error('Unsupported address conversion'),{code:'RECEIVE_RESOLVER_UNSUPPORTED'});
 const {ynxAddressFromEVM}=await import('@ynx-chain/wallet-auth');let canonicalOwner,target;
 try{if(direction==='ynx-to-evm'){canonicalOwner=evmAddressFromYNX(address);target=canonicalOwner;if(ynxAddressFromEVM(target)!==address)throw Error();}else{target=ynxAddressFromEVM(address);canonicalOwner=evmAddressFromYNX(target);if(canonicalOwner!==address)throw Error();}}
 catch{throw Object.assign(Error('Invalid address format or checksum'),{code:'RECEIVE_RESOLVER_INVALID'});}
 const initial=await readAccountStatus();
 if(!initial?.initialized||initial.account!==canonicalOwner||evmAddressFromYNX(initial.ynxAccount)!==canonicalOwner)throw Object.assign(Error('The corresponding account binding cannot be confirmed'),{code:'RECEIVE_RESOLVER_UNCONFIRMED'});
 const after=await readAccountStatus();if(!after?.initialized||after.account!==initial.account||after.ynxAccount!==initial.ynxAccount)fail();
 return Object.freeze({source:address,target,direction,networkId,canonicalOwner,method:'same-account-encoding'});
}
