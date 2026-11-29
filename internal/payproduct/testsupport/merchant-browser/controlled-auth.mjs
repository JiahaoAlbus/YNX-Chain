// Controlled test-only adapter: never a production Wallet or authority.
globalThis.__YNX_CONTROLLED_ADAPTER__=true;
export const WALLET_INSTALL_OPTIONS={};
export const authorizeMerchantBusiness=async(url,options)=>options;
export async function restoreMerchantSignIn(){return globalThis.__YNX_QA_SESSION__;}
export function cancelWalletSignIn(){}
export async function connectStandardWallet(){throw Error("QA controlled")}
export async function finishWalletSignIn(){throw Error("QA controlled")}
export function hasWalletCallback(){return false}
export async function launchMerchantWalletSignIn(){throw Error("QA controlled")}
export function privateServiceDegraded(){return {}}
