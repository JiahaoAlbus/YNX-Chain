// Source only. No import from the application or release artifacts.
import path from 'node:path';
import {MultiConfigStore} from './multichain-config.mjs';
import {MultiJournal} from './multichain-journal.mjs';
import {MultichainService} from './multichain-service.mjs';
import {CctpReader} from './features/cross-chain/cctp-reader.mjs';
import {CctpReadonlyRecovery} from './features/cross-chain/cctp-readonly-recovery.mjs';
export async function installLegacyMaintenance({userData,walletAuthority,keyAccess,passwordVault,mainWindow,handleWalletIPC,safeIPC,sensitiveIPC}){
  const nativeOnly=false;
  let multichain;
  const cctpFile=path.join(userData,'cross-chain-cctp-v1.json');let cctpStore,cctpAdapter,cctpModules;
  {
    const [{CctpEVMAdapter},{CctpStore,CctpFlow,installCctpIPC}]=await Promise.all([import('./features/cross-chain/cctp-action.mjs'),import('./features/cross-chain/cctp-flow.mjs')]);
    cctpStore=new CctpStore({filePath:cctpFile});cctpAdapter=new CctpEVMAdapter();cctpModules={CctpFlow,installCctpIPC};
  }
  const multiJournal=new MultiJournal({filePath:path.join(userData,'multichain-transactions-v1.json')});
  multichain=new MultichainService({config:new MultiConfigStore({filePath:path.join(userData,'multichain-config-v1.json')}),journal:multiJournal,adapter:cctpAdapter,getContext:async()=>({account:(await walletAuthority.accountStatus()).account,...keyAccess.status()}),withSecret:nativeOnly?undefined:action=>passwordVault.withSecret(action),pendingRouteNetwork:id=>cctpStore.pendingNetwork(id),withRouteNetworkMutation:(id,action)=>cctpStore.withNetworkMutation(id,action),onInvalidate:()=>mainWindow?.webContents.send('wallet:cross-chain-context-changed'),allowCctp:!nativeOnly});
  const cctpRead=new CctpReadonlyRecovery({store:cctpStore,wallet:{context:()=>multichain.context(),assert:context=>multichain.assert(context)},reader:new CctpReader({evm:cctpAdapter}),journal:multiJournal});
  handleWalletIPC('wallet:cross-chain-original-history',()=>safeIPC(()=>cctpRead.history()));
  handleWalletIPC('wallet:cross-chain-original-observe',(_event,input)=>safeIPC(()=>cctpRead.observe(input)));
  if(cctpModules){const {CctpFlow,installCctpIPC}=cctpModules;
    const cctpWallet=Object.freeze({context:options=>multichain.context(options),snapshot:()=>multichain.snapshot(),assert:(context,revision)=>multichain.assert(context,revision),prepareCctpStep:input=>multichain.prepareCctpStep(input),send:(id,guard)=>multichain.sendCctpStep(id,guard),cancel:id=>multichain.cancel(id),checkCctpStep:input=>multichain.checkCctpStep(input)});
    const cctpFlow=new CctpFlow({wallet:cctpWallet,reader:new CctpReader({evm:cctpAdapter}),store:cctpStore});
    installCctpIPC({handle:handleWalletIPC,safe:safeIPC,sensitive:sensitiveIPC,flow:cctpFlow,getGuard:()=>keyAccess.current()});
  }
  return multichain;
}

// Historical, source-only QR dispatch for maintenance tools and their tests.
import {createReceiveCode,createBitcoinReceiveCode,createEVMReceiveCode} from './receive-code.mjs';
import {parsePaymentRecipient,decodePaymentRecipientQR,decodeFamilyRecipientQR,decodeEVMRecipientQR} from './payment-recipient.mjs';
export function installMaintenanceQR({handleWalletIPC,safeIPC,sensitiveIPC,nativeImage,walletAuthority,multichain,keyAccess,familyAccounts,familyRead,familyRecovery}){
handleWalletIPC("wallet:receive-code", (_event, expectedAccount) => typeof expectedAccount==='string'
  ? safeIPC(() => createReceiveCode(expectedAccount, () => walletAuthority.accountStatus()))
  : sensitiveIPC(() => {if(Object.getOwnPropertyDescriptor(expectedAccount??{},'family')?.value==='evm'){if(!multichain)throw new Error('Wallet is starting.');return createEVMReceiveCode(expectedAccount,{readSnapshot:()=>multichain.snapshot(),getContext:()=>({...keyAccess.status(),networkEpoch:multichain.epoch})});}if(!familyAccounts||!familyRead)throw new Error('Wallet is starting.');return createBitcoinReceiveCode(expectedAccount,{readAccount:value=>familyAccounts.account(value),readNetworks:()=>familyRead.snapshot(),getContext:()=>familyRead.getContext()});}));
handleWalletIPC("wallet:payment-recipient", (_event, input) => safeIPC(() => parsePaymentRecipient(input)));
handleWalletIPC("wallet:payment-qr", (_event, input) => safeIPC(() => {
  if (!(input?.bytes instanceof ArrayBuffer) || input.bytes.byteLength > 10 * 1024 * 1024) throw new Error("Invalid QR image");
  const image={ bytes: Buffer.from(input.bytes), mimeType: input.mimeType, createImage: bytes => nativeImage.createFromBuffer(bytes) };
  if(input.target==='bitcoin'||input.target==='tron'){
    if(!familyRead||!familyRecovery)throw Error('Wallet is starting.');
    return familyRead.gate.run(()=>decodeFamilyRecipientQR(image,{expected:{family:input.target,account:input.account,revision:input.revision,network:input.network,configRevision:input.configRevision},readNetworks:()=>familyRead.snapshot(),getContext:()=>familyRead.getContext(),getSecurity:()=>keyAccess.status(),readRecords:()=>familyRecovery.list({family:input.target,network:input.network})}));
  }
  if(input.target==='evm'){if(!multichain)throw Error('Wallet is starting.');return decodeEVMRecipientQR(image,{expected:{account:input.account,revision:input.revision,networkId:input.networkId,configRevision:input.configRevision},readSnapshot:()=>multichain.snapshot(),getContext:()=>({...keyAccess.status(),networkEpoch:multichain.epoch})})}
  return decodePaymentRecipientQR(image);
}));
}
