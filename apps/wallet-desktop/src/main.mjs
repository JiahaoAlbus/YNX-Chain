import {readInterruptedTransfer} from './wallet-pq-original-read.mjs';
import {publisherItem} from './publisher-host.mjs';
import {checkLocalTransferDraft} from './local-transfer-draft.mjs';
import { isolatedLedger } from './isolated-ledger.mjs';
import { packagedDeviceLab } from './packaged-device-lab.mjs';
import {projectWalletPolicyFailure} from './original-policy-supplier/transaction-diagnostic.mjs';
import {createMainStandalonePayNavigationSteps} from './main-standalone-pay-navigation.mjs';
import {recordWalletTransactionPolicyFailure} from './transaction-policy-failure-record.mjs';
import {createWalletCleanupDiagnostics} from './wallet-cleanup-diagnostics.mjs';
import {createWalletIDEIdentityPeerOwner} from './wallet-ide-identity-peer-owner.mjs';
import {createDesktopAgentDelegationController} from './desktop-agent-delegation-controller.mjs';
import {createDesktopAgentDelegationsService,installDesktopAgentDelegationsIPC} from './desktop-agent-delegations-ipc.mjs';
import {createOriginalDeviceCreationController} from './original-device-create-controller.mjs';
import {createOriginalDeviceQueryController} from './original-device-query-controller.mjs';
import {createOriginalDeviceFinalizationController} from './original-device-finalization-controller.mjs';
import {createOriginalDeviceRegistrationController} from './original-device-registration-controller.mjs';
import {createPQTypedActionNodeReader} from './features/pq-transaction/typed-action-query-node.mjs';
import {normalizeWalletPQTransferInput} from './wallet-pq-transfer-input.mjs';
import {inspectRetainedPQOriginal} from './wallet-pq-local-original.mjs';
import {PQ_CONNECTION_METHODS,captureWalletPQConnection} from './wallet-pq-connection-contract.mjs';
import { DesktopKeyLifecycle } from "./key-lifecycle.mjs";
import {createOriginalWalletProjectControl} from './wallet-project-control.mjs';
import {recordRPCMetadataFailure} from './rpc-metadata-failure-record.mjs';
import {createPackagedPQFinalityVerifier,createPackagedPQHostProducer,createPackagedPQHostSelector} from './wallet-pq-verifier-assets.mjs';
import {originalPQVerifierReceipt} from './wallet-pq-runtime-component.mjs';
import {createOriginalPQHostCatalogReceiver} from './wallet-pq-host-catalog-registration.mjs';
import {createOriginalPQHostSource} from './wallet-pq-original-source.mjs';
import {createPQHostSelectionCapture} from './wallet-pq-host-selection-capture.mjs';
import {createProductWalletReturnPublisher} from '@ynx-chain/wallet-auth/product-wallet-connection';
import {createOriginalAdmissionController} from './original-admission-controller.mjs';
import {openOriginalAdmissionSupply,closeOriginalAdmissionSupply,readOriginalAdmissionSummary,originalAdmissionSelectionUnresolved} from './original-admission-supply.mjs';
import {validateMnemonicImport} from './mnemonic-account.mjs';
import {validatePrivateKeyImport} from './wallet-import-private-key.mjs';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, powerMonitor, safeStorage, screen, session, shell } from "electron";
import {configureWalletRuntimeBranding} from "./wallet-runtime-branding.mjs";
import { createHash, randomUUID } from "node:crypto";
import {AsyncLocalStorage} from 'node:async_hooks';
import {createRecipientCameraPermission} from "./recipient-camera-permission.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import {readPackagedWalletBuildInfo} from './wallet-build-info.mjs';
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {installReceivingPNGDownloadOptions} from './receiving-png-download-options.mjs';
import { CANONICAL_RPC_URL, probeYNXTestnetRPC } from "./rpc.mjs";
import { YNX_TESTNET_CHAIN_QUANTITY, WALLET_AUTH_PROTOCOL_SOURCE } from "./wallet-auth-contract.mjs";
import { DesktopAuthorizationController, parseWalletConnectActivation } from "./callback-policy.mjs";
import { PasswordWalletVault } from "./password-wallet-vault.mjs";
import {createPQKeyPreparationEntry} from './wallet-pq-key-entry.mjs';
import {readPQPublicProposal} from './wallet-pq-public-proposal.mjs';
import {createPQBackupActions} from './pq-backup-actions.mjs';
import {localPairActions} from './pq-local-recovery.mjs';
import {PQBackupFile} from './pq-backup-file.mjs';
import {createRegisteredPQRestore} from './wallet-pq-registered-restore.mjs';
import {acquireOriginalWalletRegisteredBinding,isOriginalWalletRegisteredBinding} from './original-policy-supplier/registered-binding-resource.mjs';
import * as pqKeySDK from '@ynx-chain/wallet-auth/pq-wallet-key-backup';
import * as pqBackupSDK from '@ynx-chain/wallet-auth/pq-wallet-backup';
import * as pqContractSDK from '@ynx-chain/wallet-auth/pq-wallet-contract';
import {acquireOriginalWalletTransactionPolicy,isOriginalWalletTransactionPolicy} from './original-policy-supplier/transaction-resource.mjs';
import {acquireOriginalAccountPolicy,isOriginalAccountPolicyResource} from './original-policy-supplier/session-resource.mjs';
import {CANONICAL_NETWORK_ID as PQ_CANONICAL_NETWORK_ID} from './original-policy-supplier/operator-query.mjs';
import {initializeOriginalAuthIdentityStartup,captureOriginalProductSourceFactories} from './original-auth-identity-startup.mjs';
import {originalAuthIdentityStartupUnresolved} from '../../../packages/wallet-auth/src/original-auth-identity-private-joint-registration.js';
import { assertWalletIPC } from "./wallet-ipc-policy.mjs";
import { DesktopWalletAuthority,isOriginalPQTransactionReviewBorrow } from "./desktop-wallet-authority.mjs";
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {walletClientSession} from './wallet-client-session.mjs';
import {createWalletV4Management} from './wallet-v4-management.mjs';
import {reviewDeviceKey,reviewDeviceProof} from './wallet-confirmation-key.mjs';
import {walletClientIntake} from './wallet-client-intake.mjs';
import {runtimeReadiness} from './wallet-runtime-readiness.mjs';
import {isWalletClientReturn,consumeWalletClientReturn} from './wallet-client-return.mjs';
import {installLocalRecordReaders} from './wallet-local-records.mjs';
import { FilePermissionStore } from "./desktop-permission-store.mjs";
import { CanonicalTransactionSender } from "./canonical-transaction-sender.mjs";
import { FileTransactionIntentStore } from "./transaction-intent-store.mjs";
import { CanonicalAccountNetwork, NativeWalletService } from "./native-wallet-service.mjs";
import {captureOriginalWalletTransactionApprovalIPC,retireUnusedOriginalWalletTransactionApproval,acquireOriginalWalletTransactionPermission,isOriginalWalletTransactionPermission} from './original-policy-supplier/transaction-permission.mjs';
import {captureOriginalWalletMigrationBroadcastApprovalIPC,retireUnusedOriginalWalletMigrationBroadcastApproval,acquireOriginalWalletMigrationBroadcastPermission,isOriginalWalletMigrationBroadcastPermission} from './original-policy-supplier/migration-broadcast-permission.mjs';
import {captureOriginalWalletAccountInitialApprovalIPC,retireUnusedOriginalWalletAccountInitialApproval,acquireOriginalWalletAccountInitialPermission,isOriginalWalletAccountInitialPermission} from './original-policy-supplier/account-initial-permission.mjs';
import {createPQAccountInitialBroadcast} from './wallet-pq-account-initial-broadcast.mjs';
import {acquireOriginalWalletAccountInitialSource,isOriginalWalletAccountInitialSource} from './original-policy-supplier/account-initial-source.mjs';
import {createPQTransactionSubmission} from './features/pq-transaction/submission.mjs';
import {readPQSubmissionOriginal} from './features/pq-transaction/typed-action-submission-binding.mjs';
import {createOriginalWalletPayContextBridge} from './original-policy-supplier/pay-native-context.mjs';
import {createOriginalWalletProductContextBridge} from './original-policy-supplier/product-native-context.mjs';
import {PQFinalityEvidence} from './wallet-pq-finality-evidence.mjs';
import {createPQFinalityCollection} from './wallet-pq-finality-collection.mjs';
import {createPQTypedActionFinalityNodeReader} from './features/pq-transaction/typed-action-finality-node.mjs';
import {createPQFinalityVerification} from './wallet-pq-finality-verification.mjs';
import {createPQFinalityHistoryProtection} from './wallet-pq-finality-history-protection.mjs';
import {pqFinalityRecordGeneration} from './wallet-pq-finality-record.mjs';
import {createPQTransactionNodeTransport} from './features/pq-transaction/node-transport.mjs';
import {CctpHistory} from './features/cross-chain/cctp-history.mjs';
import {CctpReadonlyRecovery} from './features/cross-chain/cctp-readonly-recovery.mjs';
import {CctpReadonlyJournal} from './features/cross-chain/cctp-readonly-journal.mjs';
import {CctpReader} from './features/cross-chain/cctp-reader.mjs';
import { WalletConnectTransport } from "./walletconnect-transport.mjs";
import { loadPublicWalletConnectConfig } from "./walletconnect-public-config.mjs";
import { WalletConnectRequestInbox } from "./walletconnect-request-inbox.mjs";
import { decodeWalletConnectQR } from "./walletconnect-qr-decoder.mjs";
import { createReceiveCode, createYNXEVMCompatibilityReceiveCode, resolveReceivingAddress } from "./native-receive-code.mjs";
import { NativeContractClient } from "./native-contract.mjs";
import { createNativeContractService } from "./native-contract-service.mjs";
import { WalletPayInvoiceClient } from "./wallet-pay-invoice-reference.mjs";
import { createInvoiceReferenceService } from "./wallet-invoice-reference-service.mjs";
import { decodeInvoiceReferenceQR } from "./wallet-invoice-reference-qr.mjs";
import {createDesktopPayService,installDesktopPayIPC} from "./wallet-pay-service.mjs";
import {createWalletNativePayProductStartup} from './wallet-native-pay-product-startup.mjs';
import {createWalletNativePayProduct,installWalletNativePayProductIPC} from './wallet-native-pay-product.mjs';
import {originalMainNamespaceStartup,refreshWalletImage} from './wallet-main-runtime.mjs';
import {DesktopNativePayChain} from "./native-pay-chain.mjs";
import { parsePaymentRecipient, decodePaymentRecipientQR } from "./native-payment-recipient.mjs";
import { canonicalizeWindowsYNXWalletProtocolUrl, extractYNXWalletProtocolUrl, parsePayInvoiceActivation } from "./protocol-activation.mjs";

// AppImage launchers may add --no-sandbox on hosts without user namespaces.
// Electron documents that this disables OS sandboxing even with sandbox:true.
// Stop before profile selection, key lifecycle, IPC or any Wallet window exists.
if (app.commandLine.hasSwitch("no-sandbox")) {
  console.error("YNX_WALLET_SANDBOX_REQUIRED: YNX Wallet cannot run with --no-sandbox. Use the native installer on a system with sandbox support.");
  app.exit(78);
  throw new Error("YNX_WALLET_SANDBOX_REQUIRED");
}
app.enableSandbox();

const directory = path.dirname(fileURLToPath(import.meta.url));
function handleWalletIPC(channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => {
    try { assertWalletIPC(event, mainWindow?.webContents, pathToFileURL(path.join(directory, "index.html")).href); }
    catch (error) { return safeIPC(() => { throw error; }); }
    if (localAccountQA && !accountChannels.has(channel)) {
      return {ok:false, error:{code:"LOCAL_ACCOUNT_QA",message:"Local account test only. Network operations and approvals are disabled."}};
    }
    return handler(event, ...args);
  });
}
const deviceLab = packagedDeviceLab(app,directory);
const localAccountQA = deviceLab!==null || (!app.isPackaged && process.env.YNX_WALLET_LOCAL_ACCOUNT_QA === "1");
const isolatedObservation = deviceLab?.observation ?? process.env.YNX_WALLET_LOCAL_LEDGER;
const observeLocal = localAccountQA && isolatedObservation
  ? isolatedLedger(isolatedObservation) : null;
const accountChannels = new Set([
  'app-info','status','security-status','account-status','password-setup','unlock','lock',
  'prepare-mnemonic-account','commit-mnemonic-account','cancel-mnemonic-account',
  'create-account','add-account','import-account','select-account','receive-code',
  'receive-compatibility-code','transaction-history','pending-transactions','transfer-attempts',
  // Local generation uses the same reviewed Vault reservation, never a transaction permission.
  'local-pair-file','pq-keys-status','pq-keys-recover','pq-keys-generate','pq-public-proposal',
  'runtime-readiness','device-application','local-payment-records','local-app-permissions','remove-local-grant','cross-chain-original-history','walletconnect-status','local-transfer-draft','payment-recipient','payment-qr'
].map(name => 'wallet:'+name));
if (observeLocal) accountChannels.add('wallet:balance');
const isolatedProfile = deviceLab?.profile ?? process.env.YNX_WALLET_PROFILE_PATH;
if (localAccountQA && !isolatedProfile) throw Error("QA_ISOLATED_PROFILE_REQUIRED");
if (isolatedProfile && !deviceLab) {
  if (!path.isAbsolute(isolatedProfile)) throw new Error("YNX_WALLET_PROFILE_PATH must be an absolute path");
  app.setPath("userData", isolatedProfile);
}
// Canonical public RPC from Central endpoint matrix d0f89797d13c7667cc187b0c64d5c9e1cb1d8f59.
const configuredRpcUrl = process.env.YNX_WALLET_RPC_URL;
const rpcUrl = configuredRpcUrl || CANONICAL_RPC_URL;
const evidencePath = process.env.YNX_WALLET_EVIDENCE_PATH;
let mainWindow;
let walletWindowTitle=app.isPackaged?"Yank":"Yank · 测试构建 / QA · 源码未验证";
let authorizationController;
let walletClient=null,walletManagement=null,localInbox=null,unclaimedWalletReturn=null;
let protocolReady = false;
let lastCallback = null;
let walletAuthority;
let originalDeviceCreation;
let originalDeviceQuery;
let originalDeviceFinalization;
let originalDeviceRegistration;
let pqTransactionSubmission;
let originalPQPaySupply=null,originalPQPayComposition=null,originalPQPayCompositionCause,originalPQPayBootEntered=false;
let nativePayMainEntry=null,nativePayProduct=null,standalonePayNavigationSteps=null;
async function refreshInstalledImage(){
 if(process.platform!=='darwin'||localAccountQA||isolatedProfile||!app.isPackaged)return;
 const guard=keyAccess.current();guard.assert();
 await refreshWalletImage();guard.assert();
 if(accountChangeInProgress)throw Error('WALLET_CLIENT_CHANGED');
}
let pqFinalityCollection;
let originalIDEIdentityPeer;
const originalIDEIdentityPeerOwner=createWalletIDEIdentityPeerOwner({
 load:()=>import('./wallet-ide-identity-peer.mjs'),
 create:({createWalletIDEIdentityPeer})=>{originalIDEIdentityPeer=createWalletIDEIdentityPeer({vault:walletAuthority.vault,directory:path.join(app.getPath('userData'),'ide-identity-evidence-v1')});return originalIDEIdentityPeer;}
});
async function getOriginalIDEIdentityPeer(){
 if(!walletAuthority?.vault)throw Object.assign(Error('Wallet is starting.'),{code:'WALLET_STARTING'});
 return originalIDEIdentityPeerOwner.get();
}
// Source-owned original A receipt, never Resources self-manifest or IPC DATA.
// Each real Host invocation receives its own single-use process owner.
const createOriginalPQFinalityVerifier=()=>createPackagedPQFinalityVerifier({app,independentReceipt:originalPQVerifierReceipt});
const createOriginalPQHostProducer=()=>createPackagedPQHostProducer({app,independentReceipt:originalPQVerifierReceipt});
const createOriginalPQHostSelector=()=>createPackagedPQHostSelector({app,independentReceipt:originalPQVerifierReceipt});
let originalPQHostCatalogReceiver;
// A protected original SourceOwner, not a receipt or local file, supplies the
// normal ingress. Its consumer derives the exact six fields from the journal,
// receives/persists the original DATA pair, then selects under that same owner.
const pqBroadcastApprovalContext=new AsyncLocalStorage();
const pqPayNativeContext=new AsyncLocalStorage();
const originalPayContextBridge=createOriginalWalletPayContextBridge(()=>pqPayNativeContext.getStore(),{isOriginalNativeOwner:owner=>originalPQPaySupply?.isOriginalPaySource(owner)===true});
const productNativeContext=new AsyncLocalStorage();
let originalProductFactories=null;
const originalProductContextBridge=createOriginalWalletProductContextBridge(()=>productNativeContext.getStore(),{isOriginalNativeOwner:owner=>originalProductFactories?.isOriginalProductSource(owner)===true});
// These fixed Main namespace getters expose only the SAME current request's
// context custody. Root/resource qualification stays in the original Native.
export function captureOriginalWalletProductContextForNative(...args){return originalProductContextBridge.capture(...args);}
export function isOriginalWalletProductContextForNative(peer){return originalProductContextBridge.isPeer(peer);}
export function associateOriginalWalletProductNativeRetirement(peer,owner){return originalProductContextBridge.associate(peer,owner);}
function captureOriginalMainProductFactories(){
 const factories=captureOriginalProductSourceFactories();
 if(originalProductFactories&&originalProductFactories!==factories)throw Error('PRODUCT_MAIN_FACTORY_CHANGED');
 originalProductFactories=factories;
 return Object.freeze({
  isOriginalProductSource:factories.isOriginalProductSource,
  async acquireOriginalProductSource(...args){
   if(args.length)throw Error('PRODUCT_MAIN_CAPTURE_ARGUMENTS_FORBIDDEN');
   const guard=keyAccess.current(),selected=keyAccess.status();guard.assert();
   const readCurrentState=()=>({...keyAccess.status(),networkId:PQ_CANONICAL_NETWORK_ID,focused:mainWindow?.isFocused()===true,changing:accountChangeInProgress});
   const assertCurrent=()=>{
    guard.assert();const now=readCurrentState();
    if(now.account!==guard.account||now.revision!==selected.revision||now.networkId!==PQ_CANONICAL_NETWORK_ID||now.locked||now.authenticating||now.changing||!now.focused||Date.now()>=guard.expiresAtMs)throw Error('PRODUCT_MAIN_CONTEXT_CHANGED');
   };
   const ctx={captureOpen:true,captureSelected:false,account:guard.account,networkId:PQ_CANONICAL_NETWORK_ID,revision:selected.revision,expiresAtMs:guard.expiresAtMs,assertCurrent,readCurrentState,
    async recheck(){assertCurrent();const status=await walletAuthority.vault.status();assertCurrent();if(!status.initialized||status.account!==guard.account)throw Error('PRODUCT_MAIN_SELECTED_ACCOUNT_CHANGED');}
   };
   assertCurrent();
   try{return await productNativeContext.run(ctx,()=>factories.acquireOriginalProductSource());}
   finally{ctx.captureOpen=false;}
  }
 });
}
function invalidateOriginalMainContexts(){
 standalonePayNavigationSteps?.retireAll();
 if(agentDelegationsService)void agentDelegationsService.cancelView().catch(()=>{});
 let failed=false,cause;
 for(const bridge of [originalPayContextBridge,originalProductContextBridge])try{bridge.invalidateAll();}catch(error){if(!failed){failed=true;cause=error;}}
 if(failed)throw cause;
}
// Fixed Main exports for the original SDK/Native getter. No caller-provided
// approval, context, member, target, guard, secret or module path is accepted.
export function captureOriginalWalletPayContextForNative(...args){return originalPayContextBridge.capture(...args);}
export function isOriginalWalletPayContextForNative(peer){return originalPayContextBridge.isPeer(peer);}
export function associateOriginalWalletPayNativeRetirement(peer,owner){return originalPayContextBridge.associate(peer,owner);}
export function copyOriginalWalletPayNativeDeadline(peer){return originalPayContextBridge.copyDeadline(peer);}
let payInvalidationFailurePresent=false,payInvalidationFailure;
function preservePayInvalidationFailure(cause){if(!payInvalidationFailurePresent){payInvalidationFailurePresent=true;payInvalidationFailure=cause;}}
function retirePayContextsForEvent(){try{originalPayContextBridge.invalidateAll();}catch(cause){preservePayInvalidationFailure(cause);}}
async function acquireOriginalMainPaySource(input,store){
  if(!originalPQPaySupply)throw Object.assign(Error('Original Pay Source is not supplied.'),{code:'PQ_PAY_DISPATCH_SOURCE_NOT_SUPPLIED'});
  const parent=pqBroadcastApprovalContext.getStore(),query=input.request===null,guard=keyAccess.current();
  guard.assertEffectCurrent();
  const publicGuard=Object.freeze({account:guard.account,assert:()=>guard.assertEffectCurrent()});
  if(!query&&(!parent||parent.closed||!parent.selected||parent.request!==input.request||!isOriginalWalletTransactionPermission(parent.permission)||!isOriginalPQTransactionReviewBorrow(parent.borrow)))throw Object.assign(Error('Same original approval is required.'),{code:'PAY_NATIVE_CONTEXT_APPROVAL_REQUIRED'});
  const plan=await readPQSubmissionOriginal(store,input.original.hash,{account:guard.account,networkId:PQ_CANONICAL_NETWORK_ID,guard:publicGuard});
  const target=await store.readPQPaySubmissionTarget(guard.account,plan.binding.hash,()=>guard.assertEffectCurrent());
  if(!plan.typed||!target||canonicalJSON(plan.original)!==canonicalJSON(input.original)||canonicalJSON(target)!==canonicalJSON(input.target)||!query&&(parent.hash!==plan.binding.hash||canonicalJSON(parent.payTarget)!==canonicalJSON(target)))throw Object.assign(Error('Original journal binding changed.'),{code:'PAY_NATIVE_CONTEXT_ORIGINAL_REQUIRED'});
  const permissionExpiry=query?guard.expiresAtMs:Date.parse(parent.permission.readOriginal().expiresAt);
  const expiresAtMs=Math.min(guard.expiresAtMs,permissionExpiry);
  if(!Number.isSafeInteger(expiresAtMs)||expiresAtMs<=Date.now())throw Error('PAY_NATIVE_CONTEXT_DEADLINE_NOT_SUPPLIED');
  const ctx={expiresAtMs,reviewId:query?null:parent.borrow.readApprovalIdentity().reviewId,request:query?null:parent.request,permission:query?null:parent.permission,capsule:query?null:parent.capsule,borrow:query?null:parent.borrow,original:plan.original,target,signedMember:plan.typed.local.member,captureOpen:true,captureSelected:false,
    assertCurrent(){if(query)guard.assert();else{if(parent.closed||isOriginalWalletTransactionPermission(parent.permission)!==true)throw Error('PAY_NATIVE_CONTEXT_RETIRED');if(parent.permission.assertCurrent()!==undefined||parent.borrow.assertCurrent()!==undefined)throw Error('PAY_NATIVE_CONTEXT_CURRENT_RESULT');guard.assertEffectCurrent();}},
    async recheck(){this.assertCurrent();if(!query&&await parent.permission.recheck()!==undefined)throw Error('PAY_NATIVE_CONTEXT_PERMISSION_RECHECK_RESULT');const original=await readPQSubmissionOriginal(store,plan.binding.hash,{account:guard.account,networkId:PQ_CANONICAL_NETWORK_ID,guard:publicGuard});const selected=await store.readPQPaySubmissionTarget(guard.account,plan.binding.hash,()=>guard.assertEffectCurrent());if(canonicalJSON(original.original)!==canonicalJSON(plan.original)||canonicalJSON(selected)!==canonicalJSON(target))throw Error('PAY_NATIVE_CONTEXT_ORIGINAL_CHANGED');this.assertCurrent();},
  };
  if(!query)(parent.payContexts??=[]).push(ctx);
  try{return await pqPayNativeContext.run(ctx,()=>originalPQPaySupply.acquireOriginalPaySource(input));}
  catch(cause){const d=cause&&typeof cause==='object'?Object.getOwnPropertyDescriptor(cause,'partial'):null;if(!d||!Object.hasOwn(d,'value')||!d.value)try{await originalPayContextBridge.closeContext(ctx);}catch(cleanup){preservePayInvalidationFailure(cleanup);}throw cause;}
  finally{ctx.captureOpen=false;}
}
async function executeOriginalPQBroadcast({hash,request,capsule,borrow,guard,payTarget=null}){
  const context={hash,request,capsule,borrow,guard,payTarget,selected:false,closed:false};let failed=false,cause,result;
  try{result=await pqBroadcastApprovalContext.run(context,()=>Object.hasOwn(request,'typedAction')||request.purpose==='ACCOUNT-MIGRATION'?pqTransactionSubmission.broadcast(hash,guard,request,payTarget):pqTransactionSubmission.broadcast(hash,guard));}
  catch(error){failed=true;cause=error;}
  finally{
    context.closed=true;
    for(const ctx of context.payContexts??[])try{await originalPayContextBridge.closeContext(ctx);}catch(error){if(!failed){failed=true;cause=error;}}
    // Factory selection is not proof of borrow adoption: it can fail before
    // recognition. Our local borrow owns no foreign resources and its cleanup
    // is idempotent; always retire it after the controller settles. Foreign
    // owner cleanup debt remains retained by the singleton controller.
    for(const action of [()=>request.purpose==='ACCOUNT-MIGRATION'?retireUnusedOriginalWalletMigrationBroadcastApproval(capsule):retireUnusedOriginalWalletTransactionApproval(capsule),()=>borrow.retire(),()=>borrow.join(),()=>borrow.close()])try{await action();}catch(error){if(!failed){failed=true;cause=error;}}
  }
  if(failed)throw cause;return result;
}
let agentDelegationsService=null;
let nativeWallet;
let walletConnect;
let pqKeyPreparation;
let pqBackupActions;
let pqRegisteredRestore;
const keyAccess = new DesktopKeyLifecycle({ focused: () => mainWindow?.isFocused() === true,beforeInvalidate:invalidateOriginalMainContexts });
// Formal protected grant getter/current fence is not supplied by this SDK
// package. No renderer/provider substitute: the normal consumer stays absent.
const agentDelegationsController=createDesktopAgentDelegationController({getContext:()=>keyAccess.status(),management:null});
agentDelegationsService=createDesktopAgentDelegationsService({controller:agentDelegationsController});
installDesktopAgentDelegationsIPC({handleWalletIPC,safeIPC,service:agentDelegationsService});
const originalProjectControl=createOriginalWalletProjectControl();
keyAccess.subscribe(status=>{if(status.locked)pqFinalityCollection?.retire();if(status.locked)originalIDEIdentityPeer?.retire();if(status.locked)originalProjectControl.retire();});
// No lawful SAME-Vault custodian or inherited IDE control stream is provisioned
// in R8/R9. Only the original main owner may replace this fixed source binding
// after Auth/IDE integration. Never accept a renderer/ENV provider or key.
let originalAdmissionSupply = null;
let originalAdmissionVault = null;
let originalAdmissionEntry = null;
const originalAdmission = createOriginalAdmissionController({
  getSupply:()=>originalAdmissionSupply,
  run:operation=>keyAccess.run(operation),
  getContext:()=>({...keyAccess.status(),focused:mainWindow?.isFocused()===true,changing:accountChangeInProgress}),
  id:randomUUID,
  onState:()=>originalAdmissionEntry?.emit(),
});
// Actual normal caller adapter. This owns preparation/selection, not a second
// Vault or a renderer-supplied provider. Controller's effect machinery is kept.
function createOriginalAdmissionEntry({controller,keyAccess,getVault,getWindow,openSupply,closeSupply,readSummary,setSupply,selectionUnresolved,notify,now=Date.now}){
  let epoch=0,viewRevision=0,preparing=false,reading=false,recovery={state:'not-read',records:null,runtimeRecords:null,unresolved:null},selected=null,cleanupDebt=false,firstCause=null,firstCausePresent=false;
  const entered=new Set();let selectionClose=null,shuttingDown=false,shutdownPass=null,unavailableReason=null;
  function publicSupplyFailure(cause){
    // Only fixed public codes, never supplier messages, paths or accessors.
    let descriptor;try{descriptor=cause&&typeof cause==='object'?Object.getOwnPropertyDescriptor(cause,'code'):null;}catch{return null;}
    const code=descriptor&&Object.hasOwn(descriptor,'value')?descriptor.value:null;
    return ['AUTH_IDENTITY_IDE_EXTERNAL_ORIGINALS_NOT_PROTECTED','AUTH_IDENTITY_ORIGINAL_PROFILE_NOT_SUPPLIED','ADMISSION_SUMMARY_NOT_SUPPLIED','WALLET_SERVICE_ADMISSION_NOT_SUPPLIED'].includes(code)?code:null;
  }
  function operation(action){
    if(shuttingDown)return Promise.reject(error('ADMISSION_SHUTDOWN_ENTERED'));
    const pass=Promise.resolve().then(()=>{if(shuttingDown)throw error('ADMISSION_SHUTDOWN_ENTERED');return action();});entered.add(pass);
    void pass.then(()=>entered.delete(pass),()=>entered.delete(pass));return pass;
  }
  const error=code=>Object.assign(new Error(code),{code});
  const context=()=>({...keyAccess.status(),focused:getWindow()?.isFocused()===true,changing:accountChangeInProgress});
  const retain=e=>{if(!firstCausePresent){firstCause=e;firstCausePresent=true;}};
  function unresolved(){const s=controller.status();return s.busy||s.hasReview||s.outcomeUnknown||s.ownerRetained||s.publicationRetained&&!['acknowledged','retired'].includes(s.phase)||s.cleanupIncomplete||cleanupDebt||selectionUnresolved();}
  function status(){const c=context(),s=controller.status();return Object.freeze({...s,unavailableReason,revision:viewRevision,account:c.account,securityRevision:c.revision,locked:c.locked,preparing,recovery,cleanupIncomplete:s.cleanupIncomplete||cleanupDebt||selectionUnresolved(),canPrepareReview:!shuttingDown&&!c.locked&&!c.authenticating&&c.focused&&!c.changing&&!preparing&&!reading&&!unresolved()&&recovery.unresolved!==true});}
  function emit(){viewRevision++;try{notify(status());}catch{}return status();}
  function fence(c,token,guard){guard.assert();const next=context(),at=now();if(!Number.isSafeInteger(at)||!Number.isSafeInteger(c.unlockExpiresAt)||at>=c.unlockExpiresAt||epoch!==token||next.locked||next.authenticating||!next.focused||next.changing||next.account!==c.account||next.revision!==c.revision||next.unlockExpiresAt!==c.unlockExpiresAt)throw error('ADMISSION_PREPARATION_RETIRED');}
  function releaseSelection(){
    if(selectionClose)return selectionClose;
    if(!selected)return Promise.resolve();
    const original=selected;
    selectionClose=Promise.resolve().then(()=>closeSupply(original)).then(()=>{if(selected===original){selected=null;setSupply(null);}selectionClose=null;},e=>{retain(e);cleanupDebt=true;throw error('ADMISSION_CONFIGURATION_CLEANUP_UNKNOWN');});
    void selectionClose.catch(()=>{});return selectionClose;
  }
  async function refresh(){
    const c=context(),operation=controller.status();if(c.locked||c.authenticating||!c.focused||c.changing||preparing||reading||operation.busy||operation.hasReview)return status();
    const token=epoch;reading=true;
    try{await keyAccess.run(async guard=>{fence(c,token,guard);const value=await readSummary(getVault(),guard);fence(c,token,guard);recovery=value;});}
    catch(e){retain(e);if(epoch===token)recovery={state:'unavailable',records:null,runtimeRecords:null,unresolved:null};}
    finally{reading=false;emit();}return status();
  }
  async function review(){
    if(preparing||reading||unresolved())throw error('ADMISSION_OPERATION_UNRESOLVED');
    const c=context(),token=epoch;
    if(c.locked||c.authenticating||!c.focused||c.changing)throw error('WALLET_LOCKED');
    unavailableReason=null;preparing=true;emit();
    try{
      await keyAccess.run(async guard=>{
        fence(c,token,guard);
        const summary=await readSummary(getVault(),guard);fence(c,token,guard);recovery=summary;
        if(summary.state!=='read')throw error('ADMISSION_SUMMARY_NOT_SUPPLIED');
        if(summary.unresolved)throw error('ADMISSION_OPERATION_UNRESOLVED');
        await releaseSelection();fence(c,token,guard);
        const acquired=await openSupply(getVault(),guard);
        selected=acquired; // Retain late returned custody before generation check.
        fence(c,token,guard);
        if(!acquired){setSupply(null);throw error('WALLET_SERVICE_ADMISSION_NOT_SUPPLIED');}
        setSupply(acquired);controller.review();fence(c,token,guard);
      });
    }catch(e){retain(e);unavailableReason=publicSupplyFailure(e);controller.cancel();try{await releaseSelection();}catch{}emit();throw error('ADMISSION_REVIEW_UNAVAILABLE');}
    finally{preparing=false;emit();}
    return status();
  }
  async function releaseIdleSelection(){const s=controller.status();if(!preparing&&!s.busy&&!s.ownerRetained&&!s.cleanupIncomplete)try{await releaseSelection();}catch{}emit();}
  async function cancel(){epoch++;controller.cancel();emit();await releaseIdleSelection();return status();}
  function securityChanged(){epoch++;unavailableReason=null;controller.cancel();recovery={state:'locked',records:null,runtimeRecords:null,unresolved:null};emit();void releaseIdleSelection();}
  async function confirm(id){
    if(preparing||reading||cleanupDebt||selectionUnresolved()||recovery.unresolved===true||recovery.state!=='read')throw error('ADMISSION_OPERATION_UNRESOLVED');
    try{await controller.confirm(id);}finally{await releaseIdleSelection();emit();}
    return status();
  }
  function shutdown(){
    if(shutdownPass)return shutdownPass;
    shuttingDown=true;
    let resolve,reject;shutdownPass=new Promise((yes,no)=>{resolve=yes;reject=no;});
    // Reserve the drain before a cancellation can synchronously reenter it.
    epoch++;controller.cancel();emit();
    void (async()=>{
      try{
        while(entered.size)await Promise.allSettled([...entered]);
        const s=controller.status();
        if(s.busy||s.ownerRetained||s.cleanupIncomplete||cleanupDebt)throw error('ADMISSION_SHUTDOWN_INCOMPLETE');
        await releaseSelection();
        if(controller.status().outcomeUnknown||selectionUnresolved()||cleanupDebt)throw error('ADMISSION_SHUTDOWN_INCOMPLETE');
        resolve(status());
      }catch(e){retain(e);emit();reject(error('ADMISSION_SHUTDOWN_INCOMPLETE'));}
    })();
    void shutdownPass.catch(()=>{});return shutdownPass;
  }
  return Object.freeze({status,refresh:()=>operation(refresh),review:()=>operation(review),confirm:id=>operation(()=>confirm(id)),cancel,securityChanged,emit,shutdown});
}
originalAdmissionEntry=createOriginalAdmissionEntry({controller:originalAdmission,keyAccess,getVault:()=>originalAdmissionVault,getWindow:()=>mainWindow,openSupply:openOriginalAdmissionSupply,closeSupply:closeOriginalAdmissionSupply,readSummary:readOriginalAdmissionSummary,setSupply:value=>{originalAdmissionSupply=value;},selectionUnresolved:()=>originalAdmissionSelectionUnresolved()||originalAuthIdentityStartupUnresolved(originalAdmissionVault),notify:state=>mainWindow?.webContents.send('wallet:original-admission-state',state)});
handleWalletIPC('wallet:original-admission-status',()=>safeIPC(()=>originalAdmissionEntry.refresh()));
handleWalletIPC('wallet:original-admission-review',()=>safeIPC(()=>originalAdmissionEntry.review()));
handleWalletIPC('wallet:original-admission-confirm',(_event,reviewId)=>safeIPC(()=>originalAdmissionEntry.confirm(reviewId)));
handleWalletIPC('wallet:original-admission-cancel',()=>safeIPC(()=>originalAdmissionEntry.cancel()));
const originalCleanupDiagnostics=createWalletCleanupDiagnostics();
function createOriginalAdmissionExitGate({entry,lock,quit,report,diagnostics=null,shutdownWallet=async()=>{},assertCloseSafe=async()=>{}}){
  let pass=null,cleanup=null,allowed=false,quitEntered=false;const closingWindows=new WeakSet();
  const settle=operation=>{try{return Promise.resolve(operation());}catch(cause){return Promise.reject(cause);}};
  const quitOnce=()=>{if(!quitEntered){quitEntered=true;setImmediate(quit);}};
  function request(){
    if(pass)return pass;
    let resolve,reject;pass=new Promise((yes,no)=>{resolve=yes;reject=no;});const current=pass;
    const failed=cause=>{try{report();}catch{}reject(Object.assign(new Error('Original admission cleanup is incomplete'),{code:'ADMISSION_SHUTDOWN_INCOMPLETE'}));};
    // Lock/cancel synchronously in the original close event, after reserving.
    try{
      lock();
      if(!cleanup)cleanup=Promise.allSettled([settle(()=>entry.shutdown()),settle(shutdownWallet)]).then(results=>{
        results.forEach((result,i)=>{if(result.status==='rejected')diagnostics?.record(i===0?'admission-entry':'wallet','drain',result.reason);});
        const failed=results.find(result=>result.status==='rejected');if(failed)throw failed.reason;
      });
      void cleanup.then(()=>Promise.resolve().then(assertCloseSafe).then(()=>{allowed=true;resolve();},cause=>{
        diagnostics?.record('storage-check','assert',cause);
        // Only this read-only storage check can run again after an explicit
        // local save. Original cleanup failures remain sticky and unreplayed.
        if(pass===current)pass=null;
        try{report();}catch{}
        reject(Object.assign(new Error('Keep Wallet open; original result storage is unconfirmed'),{code:'PQ_PROGRESS_CLOSE_UNCONFIRMED'}));
      }),failed);
    }catch(cause){diagnostics?.record('lock','retire',cause);failed(cause);}
    void current.catch(()=>{});return current;
  }
  return Object.freeze({close(event,window){if(allowed)return;event.preventDefault();if(closingWindows.has(window))return;closingWindows.add(window);void request().then(()=>window.destroy(),()=>{closingWindows.delete(window);});},beforeQuit(event){if(allowed)return;event.preventDefault();void request().then(quitOnce,()=>{});},allClosed(){void request().then(quitOnce,()=>{});},request});
}
async function shutdownOriginalPQWallet(){
  // Some Native owners close synchronously. Adopt their thrown failures as
  // settled results so a failed owner cannot skip or orphan another drain.
  const diagnostics=typeof originalCleanupDiagnostics==='undefined'?null:originalCleanupDiagnostics;
  const settle=(owner,operation)=>{let result;try{result=operation();}catch(cause){diagnostics?.record(owner,'drain',cause);return Promise.reject(cause);}return Promise.resolve(result).catch(cause=>{diagnostics?.record(owner,'drain',cause);throw cause;});};
  try{const s=originalMainNamespaceStartup.statusDATA?.();if(s?.startupErrorPresent)diagnostics?.record('namespace','operation',s.startupError);}catch{}
  try{const s=agentDelegationsService.readOperationCause?.();if(s?.present)diagnostics?.record('agent-view','operation',s.cause);}catch{}
  const check=(owner,operation)=>{try{return operation();}catch(cause){diagnostics?.record(owner,'assert',cause);throw cause;}};
  let retireFailed=false,retireCause;try{originalMainNamespaceStartup.retire();}catch(cause){diagnostics?.record('namespace','retire',cause);retireFailed=true;retireCause=cause;}
  try{originalPayContextBridge.invalidateAll();}catch(cause){diagnostics?.record('pay-context','retire',cause);if(!retireFailed){retireFailed=true;retireCause=cause;}}
  try{originalProductContextBridge.invalidateAll();}catch(cause){diagnostics?.record('product-context','retire',cause);if(!retireFailed){retireFailed=true;retireCause=cause;}}
  try{nativePayMainEntry?.cancel();}catch(cause){diagnostics?.record('pay-entry','retire',cause);if(!retireFailed){retireFailed=true;retireCause=cause;}}
  try{pqFinalityCollection?.retire();}catch(cause){diagnostics?.record('finality','retire',cause);if(!retireFailed){retireFailed=true;retireCause=cause;}}
  // The registration client must settle its child/callback custody before the
  // original creation parent closes. Other owners still drain after a failure.
  const registration=await Promise.allSettled([settle('registration',()=>originalDeviceRegistration?.close()),settle('finalization',()=>originalDeviceFinalization?.close())]);
  const others=await Promise.allSettled([...(typeof localInbox!=='undefined'&&localInbox?
    [settle('local-inbox',()=>localInbox.shutdown())]:[]),settle('pq-reviews',()=>walletAuthority?.shutdownPQReviews()),settle('pay-entry',()=>nativePayMainEntry?.shutdown()),settle('device-creation',()=>originalDeviceCreation?.close()),settle('device-query',()=>originalDeviceQuery?.close()),settle('finality',()=>pqFinalityCollection?.join()),settle('ide-peer',()=>originalIDEIdentityPeerOwner.shutdown()),settle('project-control',()=>originalProjectControl.shutdown()),settle('agent-view',()=>agentDelegationsService.close()),settle('standalone-pay',()=>standalonePayNavigationSteps?.close())]);
  const failed=[...registration,...others].find(r=>r.status==='rejected');
  // Child owners must drain before releasing the namespace admission parent.
  if(!failed&&!retireFailed)try{
    check('standalone-pay',()=>standalonePayNavigationSteps?.assertSafeToClose());check('pay-product',()=>nativePayProduct?.assertSafeToClose());check('transaction-receipt',()=>walletAuthority?.transactionSender.submissions.assertSafeToClose());check('agent-view',()=>agentDelegationsService.assertSafeToClose());
    check('product-context',()=>originalProductContextBridge.assertSafeToClose());
    check('transaction-cleanup',()=>{if(pqTransactionSubmission?.hasUnresolvedCleanup())throw Error('PQ_TRANSACTION_CLEANUP_PENDING');});
    check('pay-context',()=>originalPayContextBridge.assertSafeToClose());
    await settle('namespace',()=>originalMainNamespaceStartup.shutdown());
  }catch(cause){if(!retireFailed){retireFailed=true;retireCause=cause;}}
  if(retireFailed)throw retireCause;if(failed)throw failed.reason;
}
const originalAdmissionExit=createOriginalAdmissionExitGate({entry:originalAdmissionEntry,diagnostics:typeof originalCleanupDiagnostics==='undefined'?null:originalCleanupDiagnostics,shutdownWallet:shutdownOriginalPQWallet,assertCloseSafe:()=>{standalonePayNavigationSteps?.assertSafeToClose();agentDelegationsService.assertSafeToClose();nativePayProduct?.assertSafeToClose();originalProductContextBridge.assertSafeToClose();originalMainNamespaceStartup.assertSafeToClose();pqTransactionSubmission?.assertSafeToClose();walletAuthority?.transactionSender.submissions.assertSafeToClose();originalPayContextBridge.assertSafeToClose();pqFinalityCollection?.assertSafeToClose();originalPQHostCatalogReceiver?.assertSafeToClose();originalIDEIdentityPeerOwner.assertSafeToClose();return walletAuthority?.transactionSender.submissions.intentStore.assertPQProgressSafeToClose();},lock:()=>keyAccess.lock('closed'),quit:()=>app.quit(),report:()=>dialog.showErrorBox('Wallet cleanup or storage incomplete','Wallet remains open because original cleanup or result storage is unconfirmed. Unlock and save a held result locally, then close again. No signing or submission is retried. 原操作清理或结果保存未确认，钱包保持打开。请解锁后仅在本地保存已有结果，再关闭；不会重新签名或发送。'+(typeof originalCleanupDiagnostics==='undefined'?'':'\n\nCleanup diagnostics (codes only):\n'+originalCleanupDiagnostics.format()))});
app.on('before-quit',event=>originalAdmissionExit.beforeQuit(event));
const recipientCameraPermission = createRecipientCameraPermission({
  getContext: () => ({...keyAccess.status(), focused: mainWindow?.isFocused() === true, changing: accountChangeInProgress}),
  getContents: () => mainWindow?.webContents,
  expectedURL: pathToFileURL(path.join(directory, "index.html")).href,
  id: randomUUID,
});
handleWalletIPC("wallet:camera-begin", () => safeIPC(() => recipientCameraPermission.begin()));
handleWalletIPC("wallet:camera-end", (_event, id) => safeIPC(() => {recipientCameraPermission.end(id); return null;}));
let lastReviewAccount = null;
let originalAdmissionSecurityStamp = null;
keyAccess.subscribe(state => {
  if(state.locked||state.authenticating||state.account!==lastReviewAccount){
    walletClient?.cancel();
    walletManagement?.cancel();
    if(localInbox)void localInbox.close().catch(()=>{});
  }
  if(walletClient&&unclaimedWalletReturn&&!state.locked&&!state.authenticating){
    const delayed=unclaimedWalletReturn;unclaimedWalletReturn=null;
    if(Date.now()>=delayed.at&&Date.now()-delayed.at<120000)
      setImmediate(()=>{void handleCallback(delayed.raw).catch(()=>{});});
  }
  const admissionStamp=[state.revision,state.locked,state.account,state.authenticating].join(':');
  if(admissionStamp!==originalAdmissionSecurityStamp){originalAdmissionSecurityStamp=admissionStamp;try{nativePayMainEntry?.cancel();}catch(cause){preservePayInvalidationFailure(cause);}originalAdmissionEntry.securityChanged();}
  recipientCameraPermission.invalidate();
  if (state.account !== lastReviewAccount) {
    lastReviewAccount = state.account;
    authorizationController?.cancel();
    for (const entry of walletConnectInbox.pending()) { walletConnectInbox.finish(entry.key); void terminateWalletConnectReview(entry, "ACCOUNT_CHANGED"); }
    walletConnectProposalAccounts.clear();
  }
  if (state.locked && !state.authenticating) {
    walletConnect?.cancelPair(true);
    authorizationController?.suspend(); nativeWallet?.clear();
  }
  mainWindow?.webContents.send("wallet:security-state", state);
  if (!state.locked && !state.authenticating) void drainWalletConnectInbox();
});
const sensitiveIPC = (action, options, displayOptions) => safeIPC(() => keyAccess.run(action, options), displayOptions);
handleWalletIPC('wallet:ide-identity-peer-start',()=>sensitiveIPC(async()=>{const peer=await getOriginalIDEIdentityPeer();return peer.start(keyAccess.current());}));
handleWalletIPC('wallet:ide-identity-peer-decide',(_event,reviewId,decision)=>sensitiveIPC(async()=>{const peer=await getOriginalIDEIdentityPeer();return peer.decide(reviewId,decision,keyAccess.current());}));
handleWalletIPC('wallet:ide-identity-peer-save',()=>sensitiveIPC(async()=>{const peer=await getOriginalIDEIdentityPeer();return peer.save(keyAccess.current());}));
handleWalletIPC('wallet:ide-identity-peer-records',()=>sensitiveIPC(async()=>{const peer=await getOriginalIDEIdentityPeer();return peer.history(keyAccess.current());}));
handleWalletIPC('wallet:ide-identity-peer-status',()=>safeIPC(()=>originalIDEIdentityPeer?.status()??{phase:'idle',dataOnly:true,userApproved:false,handoffAuthorized:false,retryAuthorized:false}));
handleWalletIPC('wallet:ide-identity-peer-retire',()=>safeIPC(()=>{originalIDEIdentityPeer?.retire();return originalIDEIdentityPeer?.status()??{phase:'idle',dataOnly:true};}));
handleWalletIPC('wallet:ide-project-control-start',()=>sensitiveIPC(()=>originalProjectControl.start(()=>keyAccess.current())));
handleWalletIPC('wallet:ide-project-control-decide',(_event,reviewId,decision)=>sensitiveIPC(()=>originalProjectControl.decide(reviewId,decision,()=>keyAccess.current())));
handleWalletIPC('wallet:ide-project-control-observe',()=>sensitiveIPC(()=>originalProjectControl.observeOriginal(()=>keyAccess.current())));
handleWalletIPC('wallet:ide-project-control-proof',(_event,...args)=>sensitiveIPC(()=>{if(args.length)throw Error('CONTROL_ARGUMENTS_INVALID');return originalProjectControl.readOriginalApprovalProof(()=>keyAccess.current());}));
handleWalletIPC('wallet:ide-project-control-save',()=>sensitiveIPC(()=>originalProjectControl.saveOriginalResult(()=>keyAccess.current())));
handleWalletIPC('wallet:ide-project-control-close',()=>safeIPC(()=>originalProjectControl.closeReview()));
handleWalletIPC('wallet:ide-project-control-retire',()=>safeIPC(()=>{originalProjectControl.retire();return originalProjectControl.status();}));
const readNativeContract = createNativeContractService({
  client: new NativeContractClient(CANONICAL_RPC_URL, net.fetch.bind(net)),
  getContext: () => ({...keyAccess.status(), focused: mainWindow?.isFocused() === true, changing: accountChangeInProgress}),
});
const readInvoiceReference=createInvoiceReferenceService({
  client:new WalletPayInvoiceClient("https://api.ynxweb4.com",net.fetch.bind(net)),
  getContext:()=>({...keyAccess.status(),focused:mainWindow?.isFocused()===true,changing:accountChangeInProgress}),
});
const walletConnectRequests = new Map();
const walletConnectInbox = new WalletConnectRequestInbox({ onExpire: terminateWalletConnectReview });
let drainingWalletConnectInbox = false;
const walletConnectProposalAccounts = new Map();
const walletConnectProposalActions = new Set();
let accountChangeInProgress = false;
const desktopPayService=createDesktopPayService({
  getContext:()=>({...keyAccess.status(),focused:mainWindow?.isFocused()===true,changing:accountChangeInProgress}),
  getIdentity:()=>walletAuthority.accountStatus(),
  getRuntime:()=>({vault:walletAuthority.vault,lifecycle:keyAccess,store:walletAuthority.transactionSender.submissions.intentStore,client:new DesktopNativePayChain({fetchImpl:net.fetch.bind(net)})}),
});
installDesktopPayIPC({handleWalletIPC,safeIPC,service:desktopPayService});
nativePayMainEntry=createWalletNativePayProductStartup({captureFactories:captureOriginalMainProductFactories,getGuard:()=>keyAccess.current(),getMain:()=>walletAuthority,getContext:()=>({...keyAccess.status(),focused:mainWindow?.isFocused()===true,changing:accountChangeInProgress})});
nativePayProduct=createWalletNativePayProduct({entry:nativePayMainEntry,getMain:()=>walletAuthority,getGuard:()=>keyAccess.current(),publishReview:request=>{
  if(!mainWindow||mainWindow.isDestroyed())throw Error('Wallet review window is unavailable.');
  mainWindow.webContents.send('wallet:provider-request',request);
}});
installWalletNativePayProductIPC({handleWalletIPC,safeIPC,sensitiveIPC,service:nativePayProduct});
// Main-private only: authenticated Native/Swift caller transport is not supplied.
standalonePayNavigationSteps=createMainStandalonePayNavigationSteps({nativePayProduct,keyAccess});
// Main-process boot composition only. Sole issuer A supplies its admitted real
// policy, quote/current-authority/business and authenticated settlement ports.
// This function is NOT an IPC, renderer, CLI or environment activation path.
export function composeProtectedDesktopPay(integration,pqNative=null,nativeProductSource=null){
  if(nativeProductSource!==null)throw Object.assign(Error('ProductSource uses only the fixed normal Native factory.'),{code:'NATIVE_PAY_PRODUCT_FIXED_FACTORY_REQUIRED'});
  if(integration!==null)desktopPayService.compose(integration);
  if(pqNative===null)return;
  // Original issuer boot composition only. This has no IPC/env/CLI setter;
  // real Source factories and their recognizer stay owned by Native/Auth.
  if(originalPQPayBootEntered||walletAuthority||originalPQPayComposition)throw Object.assign(Error('Pay must be composed once before Wallet startup.'),{code:'PQ_PAY_BOOT_COMPOSITION_REQUIRED'});
  originalPQPayComposition=(async()=>{
    const ds=Object.getOwnPropertyDescriptors(pqNative);
    if(Object.getPrototypeOf(pqNative)!==Object.prototype||Reflect.ownKeys(ds).length!==2||['acquireOriginalPaySource','isOriginalPaySource'].some(k=>!Object.hasOwn(ds[k]??{},'value')||!ds[k].enumerable||typeof ds[k].value!=='function'))throw Object.assign(Error('Original Pay Source factories are required.'),{code:'PQ_PAY_DISPATCH_SOURCE_NOT_SUPPLIED'});
    // Fixed normal SDK export only, never a supplied parser, file path or URL.
    const {inspectPQNativePayResponseDATA}=await import('@ynx-chain/wallet-auth/pq-native-pay-observation');
    if(typeof inspectPQNativePayResponseDATA!=='function')throw Object.assign(Error('Original Pay response parser is required.'),{code:'PQ_PAY_RESPONSE_PARSER_NOT_SUPPLIED'});
    originalPQPaySupply=Object.freeze({acquireOriginalPaySource:ds.acquireOriginalPaySource.value,isOriginalPaySource:ds.isOriginalPaySource.value,inspectPayResponse:inspectPQNativePayResponseDATA});
    return Object.freeze({configured:true,SourceAdmission:false});
  })();
  // Preserve the first actual failure and reject the caller's composition.
  // Wallet startup handles only this optional Pay failure independently.
  void originalPQPayComposition.catch(cause=>{originalPQPayCompositionCause=cause;originalPQPaySupply=null;});
  return originalPQPayComposition;
}
async function composeNormalOriginalDesktopPay(){
  if(originalPQPayComposition)return originalPQPayComposition;
  try{
    // Fixed SDK namespace only. Importing its getter grants no Native Source;
    // each actual request still passes the admitted image and original lease.
    const {acquireOriginalPaySource,isOriginalPaySource}=await import('@ynx-chain/wallet-auth/pq-native-pay-source');
    return await composeProtectedDesktopPay(null,{acquireOriginalPaySource,isOriginalPaySource});
  }catch(cause){
    if(!originalPQPayComposition){originalPQPayCompositionCause=cause;originalPQPaySupply=null;originalPQPayComposition=Promise.reject(cause);void originalPQPayComposition.catch(()=>{});}
    throw cause;
  }
}
const startupProtocolUrls = [];
let protocolRegistration = { platform: process.platform, attempted: false, registered: false };
const initialProtocolUrl = extractYNXWalletProtocolUrl(process.argv);
if (initialProtocolUrl) queueStartupProtocolUrl(initialProtocolUrl);

function queueStartupProtocolUrl(url) {
  if (startupProtocolUrls.length < 16) startupProtocolUrls.push(url);
}

async function rpcStatus() {
  if (localAccountQA) return {available:false,chainId:null,endpoint:null,errorCode:"LOCAL_ACCOUNT_QA",signingEnabled:false};
  return probeYNXTestnetRPC({ rpcUrl: configuredRpcUrl, expectedChainId: YNX_TESTNET_CHAIN_QUANTITY, fetchImpl: net.fetch.bind(net) });
}

async function recordEvidence(status, window, { launch = false } = {}) {
  if (!evidencePath) return;
  let prior = { launches: 0 };
  try { prior = JSON.parse(await readFile(evidencePath, "utf8")); } catch {}
  const accountRead = walletAuthority ? await safeIPC(() => walletAuthority.accountStatus()) : null;
  const authority = accountRead?.ok ? accountRead.value : { initialized: null, account: null, custody: "unavailable", accountReadFailed: true };
  const evidence = {
    schemaVersion: 1,
    appVersion: app.getVersion(),
    launches: Number(prior.launches || 0) + (launch ? 1 : 0),
    visibleShellReady: true,
    window: {
      title: window.getTitle(),
      visible: window.isVisible(),
      destroyed: window.isDestroyed()
    },
    walletAuthContract: { ...WALLET_AUTH_PROTOCOL_SOURCE, imported: true, expectedChainId: YNX_TESTNET_CHAIN_QUANTITY },
    rpc: status,
    providerAuthority: {
      accountCreated: authority.initialized,
      approvedAccount: authority.account,
      custody: authority.custody,
      externalAccountExposureRequiresOriginApproval: true,
      supportedMethods: ["eth_chainId", "eth_accounts", "eth_requestAccounts", "wallet_getPermissions", "wallet_requestPermissions", "wallet_revokePermissions", "personal_sign", "eth_signTypedData_v4", "eth_sendTransaction",...PQ_CONNECTION_METHODS]
    },
    accountCreated: false,
    balanceClaimed: false,
    transactionCreated: false,
    signingEnabled: authority.initialized === true && !authority.recoveryRequired && !keyAccess.status().locked,
    keySecurity: keyAccess.status(),
    callback: lastCallback ?? prior.callback ?? {
      received: false,
      acceptedForReview: false,
      callbackEmitted: false,
      authorityGranted: false
    },
    protocolRegistration
  };
  await mkdir(path.dirname(evidencePath), { recursive: true });
  await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
}

handleWalletIPC("wallet:status", rpcStatus);
handleWalletIPC("wallet:app-info", () => readPackagedWalletBuildInfo({version:app.getVersion(),isPackaged:app.isPackaged,identityPath:path.join(process.resourcesPath??'', 'ynx-wallet-build-identity.json')}));
handleWalletIPC("wallet:security-status", () => keyAccess.status());
handleWalletIPC("wallet:unlock", (_event, input) => safeIPC(() => {
  if (accountChangeInProgress) throw Object.assign(new Error("Finish the current account action first"), { code: "ACCOUNT_CHANGE_IN_PROGRESS" });
  return keyAccess.unlock(input);
}));
handleWalletIPC("wallet:lock", () => { keyAccess.lock(); return keyAccess.status(); });
handleWalletIPC('wallet:session-publication-records',()=>sensitiveIPC(()=>walletAuthority.canonicalPublicationRecords()));
handleWalletIPC('wallet:session-publication-outcome',(_event,digest)=>sensitiveIPC(()=>walletAuthority.readCanonicalPublicationOutcome(digest)));
handleWalletIPC("wallet:password-setup", (_event, input) => safeIPC(() => custodyChange((guard, beforePublish) => walletAuthority.vault.setup(input, guard, { beforePublish }))));
handleWalletIPC("wallet:recovery-history", () => safeIPC(() => walletAuthority.vault.recoveryHistory()));
handleWalletIPC("wallet:recovery-preview", (_event, input) => safeIPC(() => {
  if (accountChangeInProgress) throw Object.assign(new Error("Finish the current account action first"), { code: "ACCOUNT_CHANGE_IN_PROGRESS" });
  return keyAccess.custody(guard => walletAuthority.vault.prepareRecovery(input, guard));
}));
handleWalletIPC("wallet:recovery-commit", (_event, previewId) => safeIPC(() => custodyChange((guard, beforePublish) => walletAuthority.vault.commitRecovery(previewId, guard, { beforePublish }))));
handleWalletIPC("wallet:authorization-action", async (_event, input) => {
  const action = typeof input === "string" ? input : input?.action;
  try {
    if (accountChangeInProgress) throw Object.assign(new Error("The selected account is changing"), { code: "ACCOUNT_CHANGED" });
    const result = await keyAccess.run(() => authorizationController.act(input));
    lastCallback = { ...(lastCallback ?? {}), action, result, callbackEmitted: result.callbackEmitted, callbackReceivedProved: false, authorityGranted: result.authorityGranted, productSessionCreated: false };
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitle(walletWindowTitle);
      await recordEvidence(await rpcStatus(), mainWindow);
    }
    return result;
  } catch (error) {
    return authorizationFailure(error.authorizationStage ?? error.code ?? "CANONICAL_AUTHORIZATION_SIGN_FAILED", action, error);
  }
});

async function authorizationFailure(stageCode, action, error) {
  const underlyingCode = safeCode(error);
  let sessionOriginal=null;const review=authorizationController?.pending;
  if(review?.account&&review?.request)try{sessionOriginal=await walletAuthority.canonicalAuthorizationStatus(review.request,review.account);}catch{}
  const outcomeUnknown = error?.data?.outcomeUnknown === true||sessionOriginal?.deliveryAttempted===true;
  const result = { acceptedForReview: Boolean(authorizationController?.pending), action, code: stageCode, underlyingCode, failureClass: safeErrorClass(error), failureCategory: safeFailureCategory(error), sessionOriginal, callbackEmitted: outcomeUnknown ? null : false, callbackOutcomeUnknown: outcomeUnknown, callbackReceivedProved: false, authorityGranted: false, productSessionCreated: false };
  lastCallback = { ...(lastCallback ?? {}), action, result, callbackEmitted: result.callbackEmitted, callbackOutcomeUnknown: outcomeUnknown, callbackReceivedProved: false, authorityGranted: false, productSessionCreated: false };
  if (mainWindow && !mainWindow.isDestroyed()) await recordEvidence(await rpcStatus(), mainWindow);
  return result;
}

handleWalletIPC("wallet:account-status", () => safeIPC(() => walletAuthority.accountStatus()));
handleWalletIPC("wallet:import-account", async (_event, input) => {
  let importView=null;
  const response=await safeIPC(() => {
    if(input?.kind==='recovery-phrase'||input?.kind==='private-key'){
      if(accountChangeInProgress||walletConnectProposalActions.size)throw Object.assign(new Error('Finish the current account action first'),{code:'ACCOUNT_CHANGE_IN_PROGRESS'});
      keyAccess.assertUnlocked();if(input.kind==='recovery-phrase')validateMnemonicImport({phrase:input.value,passphrase:input.passphrase??''});else validatePrivateKeyImport(input);
    }
    return changeActiveAccount(() => walletAuthority.importAccount(input),({before,after})=>{
    // Public error-display checkpoint only. Never return imported key/words.
    if(['private-key','recovery-phrase','encrypted-json'].includes(input?.kind))importView={kind:input.kind,account:before.account,revision:before.revision,retiredRevision:after.revision};
    });
  });
  return importView?{...response,importView}:response;
});
handleWalletIPC("wallet:balance", () => safeIPC(() => observeLocal
  ? observeLocal(keyAccess, () => walletAuthority.accountStatus())
  : nativeWallet.balance()));
handleWalletIPC("wallet:native-contract", (_event, input) => safeIPC(() => readNativeContract(input)));
handleWalletIPC("wallet:invoice-reference",(_event,reference)=>safeIPC(()=>readInvoiceReference(reference)));
handleWalletIPC("wallet:invoice-reference-qr",(_event,input)=>safeIPC(()=>{
  if(!(input?.bytes instanceof ArrayBuffer)||input.bytes.byteLength>10*1024*1024)throw Object.assign(new Error("Choose a supported QR image up to 10 MB."),{code:"INVALID_QR_IMAGE"});
  return decodeInvoiceReferenceQR({bytes:Buffer.from(input.bytes),mimeType:input.mimeType,createImage:bytes=>nativeImage.createFromBuffer(bytes)});
}));
handleWalletIPC("wallet:pending-transactions", () => safeIPC(async () => walletAuthority.transactionSender.submissions.list((await walletAuthority.accountStatus()).account)));
// The custody controller owns its lifecycle.run; do not nest sensitiveIPC.
handleWalletIPC('wallet:pq-keys-status',()=>safeIPC(()=>pqKeyPreparation.status()));
handleWalletIPC('wallet:pq-account-authorization',(_event,...args)=>sensitiveIPC(()=>{
  if(args.length)throw Object.assign(Error('PQ_ACCOUNT_POLICY_ARGUMENTS_FORBIDDEN'),{code:'PQ_ACCOUNT_POLICY_ARGUMENTS_FORBIDDEN'});
  return walletAuthority.readPQAccountAuthorization();
}));
handleWalletIPC('wallet:pq-public-proposal',(_event,...args)=>sensitiveIPC(async()=>{
  if(args.length)throw Object.assign(Error('PQ_PUBLIC_PROPOSAL_ARGUMENTS_FORBIDDEN'),{code:'PQ_PUBLIC_PROPOSAL_ARGUMENTS_FORBIDDEN'});
  return readPQPublicProposal({vault:walletAuthority.vault,networkId:PQ_CANONICAL_NETWORK_ID,guard:keyAccess.current()});
}));
handleWalletIPC('wallet:pq-keys-recover',()=>safeIPC(()=>pqKeyPreparation.recover()));
handleWalletIPC('wallet:pq-keys-generate',()=>safeIPC(()=>pqKeyPreparation.generate()));
handleWalletIPC('wallet:pq-keys-reconcile',()=>safeIPC(()=>pqKeyPreparation.reconcile()));
handleWalletIPC('wallet:pq-keys-cancel',()=>safeIPC(()=>pqKeyPreparation.cancel()));
handleWalletIPC('wallet:pq-backup-export',()=>safeIPC(()=>pqBackupActions.export()));
handleWalletIPC('wallet:pq-backup-verify',()=>safeIPC(()=>pqBackupActions.verify()));
handleWalletIPC('wallet:pq-restore',(_event,input)=>safeIPC(()=>pqRegisteredRestore.restore(input)));
handleWalletIPC('wallet:pq-restore-recover',()=>safeIPC(()=>pqRegisteredRestore.recover()));
handleWalletIPC('wallet:pq-restore-resume',()=>safeIPC(()=>pqRegisteredRestore.resume()));
handleWalletIPC('wallet:pq-transaction-status',(_event,hash)=>sensitiveIPC(async()=>{
  const guard=keyAccess.current(),status=await walletAuthority.accountStatus();guard.assert();
  if(guard.account!==status.account)throw Object.assign(Error('Select the original account.'),{data:{code:'ACCOUNT_CHANGED'}});
  return inspectRetainedPQOriginal(walletAuthority.transactionSender.submissions,hash,status.account,guard);
}));
// Both local Send entries use the existing dual-PQ review and its separate
// original approval. This only prepares a review; it never signs or submits.
async function prepareLocalPQTransferReview(input,{notify=true}={}){
  const guard=keyAccess.current();guard.assert();let response;
  try{
    const selected=normalizeWalletPQTransferInput(input);
    response=await walletAuthority.previewTransfer(selected);guard.assert();
    if(response?.status!=='approval-required'||response.request?.method!=='ynx_signPQNativeTransfer'||typeof response.request.id!=='string'||response.request.review?.account!==guard.account)throw Object.assign(Error('The original PQ transfer review is unavailable.'),{code:'YNX_PQ_REVIEW_REQUIRED'});
    if(!mainWindow||mainWindow.isDestroyed())throw Error('Wallet review window is unavailable.');
    if(notify)mainWindow.webContents.send('wallet:provider-request',response.request);guard.assert();
    return Object.freeze({protocol:'YNX-BATCH/v0.1',account:response.request.review.account,requestId:response.request.id,...(!notify?{request:response.request}:{}),preview:response.preview,signed:false,submitted:false});
  }catch(error){if(typeof response?.request?.id==='string')walletAuthority.expire(response.request.id);throw error;}
}
handleWalletIPC('wallet:pq-transfer-review',(_event,input)=>sensitiveIPC(()=>prepareLocalPQTransferReview(input)));
handleWalletIPC('wallet:pq-ethereum-value-preview',(_event,input)=>sensitiveIPC(async()=>{
 const guard=keyAccess.current();guard.assert();let response;
 try{
  response=await walletAuthority.requestPQEthereumValuePreview(input);guard.assert();
  if(response?.status!=='preview-only'||response.effectReady!==false||response.signed!==false||response.submitted!==false||response.request?.method!=='ynx_viewPQEthereumValue'||response.request.review?.account!==guard.account||typeof response.request.id!=='string')throw Error('Ethereum preview unavailable.');
  if(!mainWindow||mainWindow.isDestroyed())throw Error('Wallet preview window unavailable.');
  mainWindow.webContents.send('wallet:provider-request',response.request);guard.assert();
  return Object.freeze({requestId:response.request.id,readOnly:true,signed:false,submitted:false});
 }catch(error){if(typeof response?.request?.id==='string')walletAuthority.expire(response.request.id);throw error;}
}));
handleWalletIPC('wallet:prepare-device-create',(_event,...args)=>sensitiveIPC(async()=>{
 if(args.length)throw Object.assign(Error('Device creation uses only the original app request.'),{code:'DEVICE_CREATE_ZERO_INPUT'});
 if(!originalDeviceCreation)throw Error('Wallet is starting.');if(accountChangeInProgress)throw Error('The selected account is changing.');let request;
 try{
  await refreshInstalledImage();
  request=await originalDeviceCreation.prepareReview();keyAccess.current().assert();
  if(!mainWindow||mainWindow.isDestroyed())throw Error('Wallet review window is unavailable.');
  mainWindow.webContents.send('wallet:provider-request',request);keyAccess.current().assert();return Object.freeze({requestId:request.id,phase:'review'});
 }catch(cause){if(request)try{await originalDeviceCreation.rejectOriginal(request.id);}catch{}throw Object.assign(Error('暂时无法读取有效的应用设备请求。请从原应用发起连接。 / An original app device request is unavailable. Start from the app.'),{cause,code:'DEVICE_CREATE_ORIGINAL_REQUEST_UNAVAILABLE'});}
}));
handleWalletIPC('wallet:device-create-status',()=>safeIPC(()=>originalDeviceCreation?.readStatusDATA()??{phase:'idle',effectEntryInvoked:false}));
handleWalletIPC('wallet:prepare-device-registration',(_event,...args)=>sensitiveIPC(async()=>{
 if(args.length)throw Object.assign(Error('Use the original prepared device.'),{code:'DEVICE_REGISTRATION_ZERO_INPUT'});
 if(!originalDeviceCreation||!originalDeviceRegistration||accountChangeInProgress)throw Object.assign(Error('The original device selection is unavailable.'),{code:'DEVICE_REGISTRATION_ORIGINAL_SELECTION_REQUIRED'});
 await refreshInstalledImage();
 const state=originalDeviceCreation.readStatusDATA(),selection=originalDeviceCreation.readOriginalRegistrationSelectionDATA(state.requestId);let request;
 try{
  request=await originalDeviceRegistration.prepareReview(selection);keyAccess.current().assert();
  if(request.review.productId==='wallet'){
    if(!walletClient)throw Error('WALLET_CLIENT_REGISTRY_UNAVAILABLE');
    const pending=originalDeviceRegistration.readWalletClientPending(selection,request.id);
    await walletClient.remember(pending);pending.assertCurrent();
  }
  if(!mainWindow||mainWindow.isDestroyed())throw Error('Wallet review window is unavailable.');
  mainWindow.webContents.send('wallet:provider-request',request);keyAccess.current().assert();return Object.freeze({requestId:request.id,phase:'review'});
 }catch(cause){if(request)try{await originalDeviceRegistration.rejectOriginal(request.id);}catch{}throw cause;}
}));
handleWalletIPC('wallet:device-registration-status',()=>safeIPC(()=>originalDeviceRegistration?.readStatusDATA()??{phase:'idle',registered:false,connected:false,newSession:false}));
handleWalletIPC('wallet:prepare-device-completion',(_event,...args)=>sensitiveIPC(async()=>{
 if(args.length!==1||typeof args[0]!=='string'||!/^(?:0x)?[a-f0-9]{64}$/.test(args[0]))throw Object.assign(Error('Use the stored original request.'),{code:'DEVICE_REGISTRATION_ORIGINAL_REQUEST_REQUIRED'});
 if(!originalDeviceRegistration||accountChangeInProgress)throw Object.assign(Error('The original account is unavailable.'),{code:'DEVICE_REGISTRATION_ORIGINAL_SELECTION_REQUIRED'});
 if(typeof originalDeviceRegistration.prepareCompletionReview!=='function')throw Object.assign(Error('The original completion stage is unavailable.'),{code:'DEVICE_COMPLETION_STAGE_NOT_SUPPLIED'});
 let request;try{
  await refreshInstalledImage();
  request=await originalDeviceRegistration.prepareCompletionReview(args[0]);keyAccess.current().assert();
  if(!mainWindow||mainWindow.isDestroyed())throw Error('Wallet review window is unavailable.');
  mainWindow.webContents.send('wallet:provider-request',request);keyAccess.current().assert();return Object.freeze({requestId:request.id,phase:'review'});
 }catch(cause){if(request)try{await originalDeviceRegistration.rejectOriginal(request.id);}catch{}throw cause;}
}));
handleWalletIPC('wallet:manage-original-session',(_event,...args)=>sensitiveIPC(async()=>{
  if(args.length!==2||!walletClient||accountChangeInProgress)throw Error('WALLET_CLIENT_ORIGINAL_REQUIRED');
  if(['revocation-review','revocation-save','revocation-history'].includes(args[0])){
    if(!walletManagement)throw Error('WALLET_CLIENT_ORIGINAL_REQUIRED');
    return walletManagement.manage(...args);
  }
  if(args[0]==='stop')walletManagement?.cancel();
  if(args[0]==='finish'||args[0]==='current')await refreshInstalledImage();
  return walletClient.manage(...args);
}));
handleWalletIPC('wallet:device-registration-history',(_event,...args)=>sensitiveIPC(async()=>{
 if(args.length)throw Object.assign(Error('Read the selected account only.'),{code:'DEVICE_REGISTRATION_ZERO_INPUT'});
 const guard=keyAccess.current();guard.assert();
 const rows=await walletAuthority.transactionSender.submissions.intentStore.sessionRecoverySummaries(guard.account,()=>guard.assert());guard.assert();
 const history=rows.filter(row=>[2,3].includes(row.recordVersion)).map(row=>Object.freeze({requestDigest:row.requestDigest,productId:row.productId,createdAt:row.createdAt,expiresAt:row.expiresAt,signed:row.signed===true,recordVersion:row.recordVersion,originalOperationId:row.originalOperationId,pairEntered:row.pairEntered===true,originalResponseRetained:row.originalResponseRetained===true,...(row.recordVersion===3?{completionOriginalPresent:true,completionEntered:row.completionEntered===true,completionResponseRetained:row.completionResponseRetained===true}:{}),queryOnly:true,registered:false,newSession:false}));
 // A wallet-initiated review is retained before an account approval can
 // create a V4 journal row. Recover its identifier independently, never
 // treating the callback, approval, current permission or stop as implied.
 if(typeof walletClient!=='undefined'&&walletClient){
   const known=new Set(history.map(row=>row.requestDigest));
   let complete=false;
   try{
     const local=await walletClient.localReferences(known);
     guard.assert();
     if(accountChangeInProgress)throw Error('WALLET_CLIENT_CHANGED');
     for(const r of local.rows){
       if(r?.productId!=='wallet'||r.localReferenceOnly!==true||r.queryOnly!==true||
         r.outcomeUnknown!==true||r.registered!==false||r.newSession!==false||
         r.transactionAuthorized!==false||r.retryAuthorized!==false||r.remoteRevocationConfirmed!==false||
         !['unknown','stopped'].includes(r.phase)||
         ![r.requestDigest,r.applicationOperationId].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v))||
         ![r.createdAt,r.expiresAt].every(v=>typeof v==='string'&&new Date(v).toISOString()===v)||
         r.expiresAt<=r.createdAt)throw Error('WALLET_CLIENT_ORIGINAL_MISMATCH');
       if(known.has(r.requestDigest))continue;
       known.add(r.requestDigest);
       history.push(Object.freeze({productId:'wallet',localReferenceOnly:true,
         requestDigest:r.requestDigest,applicationOperationId:r.applicationOperationId,
         createdAt:r.createdAt,expiresAt:r.expiresAt,phase:r.phase,queryOnly:true,outcomeUnknown:true,
         registered:false,newSession:false,transactionAuthorized:false,retryAuthorized:false,remoteRevocationConfirmed:false}));
     }
     complete=local.complete===true;
   }catch{guard.assert();}
   guard.assert();
   if(accountChangeInProgress)throw Error('WALLET_CLIENT_CHANGED');
   if(!complete)history.push(Object.freeze({productId:'wallet',localReferenceUnavailable:true,queryOnly:true,
     outcomeUnknown:true,registered:false,newSession:false,transactionAuthorized:false,retryAuthorized:false,remoteRevocationConfirmed:false}));
 }
 guard.assert();return history;
}));
handleWalletIPC('wallet:device-registration-outcome',(_event,...args)=>sensitiveIPC(async()=>{
 if(args.length!==1||typeof args[0]!=='string'||!/^(?:0x)?[a-f0-9]{64}$/.test(args[0]))throw Object.assign(Error('Read the original request only.'),{code:'DEVICE_REGISTRATION_ORIGINAL_REQUEST_REQUIRED'});
 if(!originalDeviceRegistration)throw Error('Wallet is starting.');return originalDeviceRegistration.readOriginalPairOutcome(args[0]);
}));
handleWalletIPC('wallet:device-completion-outcome',(_event,...args)=>sensitiveIPC(async()=>{
 if(args.length!==1||typeof args[0]!=='string'||!/^(?:0x)?[a-f0-9]{64}$/.test(args[0]))throw Object.assign(Error('Read the original completion only.'),{code:'DEVICE_REGISTRATION_ORIGINAL_REQUEST_REQUIRED'});
 if(!originalDeviceRegistration)throw Error('Wallet is starting.');return originalDeviceRegistration.readOriginalCompletionOutcome(args[0]);
}));
handleWalletIPC('wallet:save-device-completion-original',(_event,...args)=>safeIPC(async()=>{
 // The normal IPC wrapper still verifies the exact Main frame. Storage-only
 // custody must also work after auto-lock; it must not acquire a key lease.
 if(args.length!==1||typeof args[0]!=='string'||!/^(?:0x)?[a-f0-9]{64}$/.test(args[0]))throw Object.assign(Error('Save the held original only.'),{code:'DEVICE_REGISTRATION_ORIGINAL_REQUEST_REQUIRED'});
 if(!originalDeviceRegistration)throw Error('Wallet is starting.');return originalDeviceRegistration.saveOriginalCompletionOutcome(args[0]);
}));
handleWalletIPC('wallet:cancel-device-registration',(_event,...args)=>safeIPC(async()=>{
 if(args.length)throw Object.assign(Error('Use the original review.'),{code:'DEVICE_REGISTRATION_ZERO_INPUT'});
 const state=originalDeviceRegistration?.readStatusDATA();if(!state?.requestId)return state??{phase:'idle'};
 return originalDeviceRegistration.rejectOriginal(state.requestId);
}));
handleWalletIPC('wallet:device-finalization-status',(_event,...args)=>safeIPC(async()=>{
 if(args.length)throw Object.assign(Error('Read the original status only.'),{code:'DEVICE_FINALIZATION_ZERO_INPUT'});
 return originalDeviceFinalization?.readStatusDATA()??{phase:'idle'};
}));
handleWalletIPC('wallet:finalize-original-device',(_event,...args)=>sensitiveIPC(async()=>{
 if(args.length)throw Object.assign(Error('Use the original app request.'),{code:'DEVICE_FINALIZATION_ZERO_INPUT'});
 const review=authorizationController?.pending;
 if(!originalDeviceFinalization||accountChangeInProgress||!review||review.loadingAccount||review.account!==keyAccess.status().account)throw Object.assign(Error('请从原应用发起连接，再完成原设备记录。 / Start from the original app, then finish its device record.'),{code:'DEVICE_FINALIZATION_ORIGINAL_REQUEST_REQUIRED'});
 await refreshInstalledImage();
 if(authorizationController.pending!==review)throw Error('DEVICE_FINALIZATION_ORIGINAL_REQUEST_REQUIRED');
 return originalDeviceFinalization.finalizeOriginal(review.request);
}));
handleWalletIPC('wallet:query-original-device',(_event,...args)=>sensitiveIPC(async()=>{
 if(args.length)throw Object.assign(Error('Use the original app request.'),{code:'DEVICE_QUERY_ZERO_INPUT'});
 const review=authorizationController?.pending;
 if(!originalDeviceQuery||accountChangeInProgress||!review||review.loadingAccount||review.account!==keyAccess.status().account)throw Object.assign(Error('请从原应用重新发起连接，再查询该设备。 / Start the connection from the original app, then check its device.'),{code:'DEVICE_QUERY_ORIGINAL_REQUEST_REQUIRED'});
 await refreshInstalledImage();
 if(authorizationController.pending!==review)throw Error('DEVICE_QUERY_ORIGINAL_REQUEST_REQUIRED');
 return originalDeviceQuery.queryOriginal(review.request);
}));
handleWalletIPC('wallet:cancel-device-create',()=>safeIPC(async()=>{
 const state=originalDeviceCreation?.readStatusDATA();if(!state?.requestId)return state??{phase:'idle'};
 const registration=originalDeviceRegistration?.readStatusDATA();if(registration?.requestId)await originalDeviceRegistration.rejectOriginal(registration.requestId);
 return originalDeviceCreation.rejectOriginal(state.requestId);
}));
async function prepareLocalPQAccountInitialReview(action,input){
  const guard=keyAccess.current();guard.assert();let response;
  try{
    response=await(action==='sign'?walletAuthority.requestPQAccountInitial(input):walletAuthority.requestPQAccountInitialBroadcast(input));guard.assert();
    const method=action==='sign'?'ynx_signPQAccountInitial':'ynx_broadcastPQAccountInitial';
    if(response?.status!=='approval-required'||response.effectReady!==false||response.signed!==false||response.submitted!==false||response.request?.method!==method||response.request.review?.account!==guard.account||typeof response.request.id!=='string')throw Object.assign(Error('The original registration preview is unavailable.'),{code:'PQ_INITIAL_REVIEW_REQUIRED'});
    if(!mainWindow||mainWindow.isDestroyed())throw Error('Wallet review window is unavailable.');
    mainWindow.webContents.send('wallet:provider-request',response.request);guard.assert();
    return Object.freeze({account:guard.account,requestId:response.request.id,action,effectReady:false,signed:false,submitted:false});
  }catch(error){if(typeof response?.request?.id==='string')walletAuthority.expire(response.request.id);throw error;}
}
handleWalletIPC('wallet:pq-account-initial-review',(_event,input)=>sensitiveIPC(()=>prepareLocalPQAccountInitialReview('sign',input)));
handleWalletIPC('wallet:pq-account-initial-broadcast-review',(_event,hash)=>sensitiveIPC(()=>prepareLocalPQAccountInitialReview('broadcast',hash)));
handleWalletIPC('wallet:pq-typed-action-review',(_event,input)=>sensitiveIPC(async()=>{
  const guard=keyAccess.current();guard.assert();let response;
  try{
    response=await walletAuthority.requestPQTypedAction(input);guard.assert();
    if(response?.status!=='approval-required'||response.request?.method!=='ynx_signPQNativeAction'||typeof response.request.id!=='string'||response.request.review?.account!==guard.account)throw Error('The original action review is unavailable.');
    if(!mainWindow||mainWindow.isDestroyed())throw Error('Wallet review window is unavailable.');
    mainWindow.webContents.send('wallet:provider-request',response.request);guard.assert();
    return {requestId:response.request.id,submitted:false};
  }catch(error){if(typeof response?.request?.id==='string')walletAuthority.expire(response.request.id);throw error;}
}));
handleWalletIPC('wallet:pq-broadcast-review',(_event,hash)=>sensitiveIPC(async()=>{
  const guard=keyAccess.current();guard.assert();let response;
  try{
    response=await walletAuthority.requestPQBroadcast(hash);guard.assert();
    if(response?.status!=='approval-required'||!['ynx_broadcastPQNativeTransfer','ynx_broadcastPQMigration','ynx_broadcastPQNativeAction'].includes(response.request?.method)||typeof response.request.id!=='string'||response.request.review?.account!==guard.account)throw Error('The original broadcast review is unavailable.');
    if(!mainWindow||mainWindow.isDestroyed())throw Error('Wallet review window is unavailable.');
    mainWindow.webContents.send('wallet:provider-request',response.request);guard.assert();
    return {requestId:response.request.id,submitted:false};
  }catch(error){if(typeof response?.request?.id==='string')walletAuthority.expire(response.request.id);throw error;}
}));
handleWalletIPC('wallet:pq-submission-query',(_event,hash)=>sensitiveIPC(()=>pqTransactionSubmission.reconcile(hash,keyAccess.current())));
handleWalletIPC('wallet:pq-finality-collect',(_event,hash)=>sensitiveIPC(()=>pqFinalityCollection.collect(hash,keyAccess.current())));
handleWalletIPC('wallet:pq-finality-verify',(_event,hash)=>sensitiveIPC(()=>pqFinalityCollection.verify(hash,keyAccess.current())));
handleWalletIPC('wallet:pq-finality-restore',(_event,hash)=>sensitiveIPC(()=>pqFinalityCollection.restore(hash,keyAccess.current())));
handleWalletIPC('wallet:pq-finality-save',(_event,hash)=>sensitiveIPC(()=>pqFinalityCollection.save(hash,keyAccess.current())));
handleWalletIPC('wallet:pq-finality-verifier-status',()=>safeIPC(()=>createOriginalPQFinalityVerifier().verifyAssets()));
handleWalletIPC('wallet:pq-migration-review',(_event,input)=>sensitiveIPC(async()=>{
  const guard=keyAccess.current();guard.assert();let response;
  try{
    response=await walletAuthority.requestPQMigration(input);guard.assert();
    if(response?.status!=='approval-required'||response.request?.method!=='ynx_signPQMigration'||typeof response.request.id!=='string'||response.request.review?.account!==guard.account)throw Error('The original migration review is unavailable.');
    if(!mainWindow||mainWindow.isDestroyed())throw Error('Wallet review window is unavailable.');
    mainWindow.webContents.send('wallet:provider-request',response.request);guard.assert();
    return {requestId:response.request.id,submitted:false};
  }catch(error){if(typeof response?.request?.id==='string')walletAuthority.expire(response.request.id);throw error;}
}));
handleWalletIPC('wallet:pq-revocation-review',(_event,input)=>sensitiveIPC(async()=>{
  const guard=keyAccess.current();guard.assert();let response;
  try{
    response=await walletAuthority.requestPQRevocation(input);guard.assert();
    if(response?.status!=='approval-required'||response.request?.method!=='ynx_signPQRevocation'||typeof response.request.id!=='string'||response.request.review?.account!==guard.account)throw Error('The original revocation review is unavailable.');
    if(!mainWindow||mainWindow.isDestroyed())throw Error('Wallet review window is unavailable.');
    mainWindow.webContents.send('wallet:provider-request',response.request);guard.assert();
    return {requestId:response.request.id,submitted:false};
  }catch(error){if(typeof response?.request?.id==='string')walletAuthority.expire(response.request.id);throw error;}
}));
handleWalletIPC('wallet:pq-original-signature',(_event,...args)=>sensitiveIPC(async()=>{
  const guard=keyAccess.current();guard.assert();
  if(args.length!==1||accountChangeInProgress||isolatedProfile||!app.isPackaged)
    throw Error('PQ_NATIVE_ORIGINAL_READ_REQUIRED');
  const result=await readInterruptedTransfer({store:walletAuthority.transactionSender.submissions.intentStore,
    vault:walletAuthority.vault,operationId:args[0],networkId:PQ_CANONICAL_NETWORK_ID,guard});
  guard.assert();return result;
}));
handleWalletIPC('wallet:pq-original-save',(_event,hash)=>sensitiveIPC(async()=>{
  const guard=keyAccess.current(),status=await walletAuthority.accountStatus();guard.assert();
  return walletAuthority.transactionSender.submissions.recoverPQOriginal(hash,status.account,guard);
}));
handleWalletIPC('wallet:pq-original-reconcile',(_event,hash)=>sensitiveIPC(async()=>{
  const guard=keyAccess.current(),status=await walletAuthority.accountStatus();guard.assert();
  return walletAuthority.transactionSender.submissions.recoverPQOriginal(hash,status.account,guard,{readOnly:true});
}));
handleWalletIPC('wallet:pq-progress-read',(_event,hash)=>sensitiveIPC(async()=>{
  const guard=keyAccess.current(),status=await walletAuthority.accountStatus();guard.assert();
  if(guard.account!==status.account)throw Object.assign(Error('Select the original account.'),{data:{code:'ACCOUNT_CHANGED'}});
  return walletAuthority.transactionSender.submissions.intentStore.readPQProgress(status.account,hash,()=>guard.assert());
}));
handleWalletIPC('wallet:pq-progress-flush',(_event,hash)=>sensitiveIPC(async()=>{
  const guard=keyAccess.current(),status=await walletAuthority.accountStatus();guard.assert();
  if(guard.account!==status.account)throw Object.assign(Error('Select the original account.'),{data:{code:'ACCOUNT_CHANGED'}});
  return walletAuthority.transactionSender.submissions.intentStore.flushPQProgressResult(status.account,hash,()=>guard.assert());
}));
installLocalRecordReaders({allowLocalRemoval:true,handle:handleWalletIPC,reply:safeIPC,security:keyAccess,
  authority:()=>walletAuthority,changing:()=>accountChangeInProgress,networkId:PQ_CANONICAL_NETWORK_ID});
handleWalletIPC("wallet:transaction-history", (_event, cursor) => safeIPC(async () => {
  const captured = keyAccess.status(), account = (await walletAuthority.accountStatus()).account;
  const current = () => { const now = keyAccess.status(); if (now.account !== captured.account || now.account !== account || now.revision !== captured.revision || now.locked !== captured.locked || now.authenticating !== captured.authenticating) throw Object.assign(new Error("The selected account or Wallet state changed. Refresh its transaction history."), { data: { code: "ACCOUNT_CHANGED" } }); };
  current();
  const page = await walletAuthority.transactionSender.submissions.history(account, cursor ?? null);
  current();
  const after = await walletAuthority.accountStatus();
  current();
  if (after.account !== account) throw Object.assign(new Error("The selected account changed. Refresh its transaction history."), { data: { code: "ACCOUNT_CHANGED" } });
  return page;
}));
handleWalletIPC("wallet:transaction-status", (_event, hash) => safeIPC(async () => {
  const captured=keyAccess.status(),status=await walletAuthority.accountStatus();
  const current=()=>{const now=keyAccess.status();if(now.account!==captured.account||now.account!==status.account||now.revision!==captured.revision||now.locked!==captured.locked||now.authenticating!==captured.authenticating)throw Object.assign(Error('The selected account or Wallet state changed.'),{data:{code:'ACCOUNT_CHANGED'}});};
  current();return walletAuthority.transactionSender.submissions.check(hash,status.account,current);
}));
handleWalletIPC("wallet:save-transaction-original", (_event, hash) => sensitiveIPC(async () => {
  const lease=keyAccess.current(),status=await walletAuthority.accountStatus();
  lease.assert();
  return walletAuthority.transactionSender.submissions.saveOriginal(hash,status.account,lease);
}));
handleWalletIPC("wallet:retry-transaction", (_event, hash) => sensitiveIPC(async () => {
  const lease = keyAccess.current(), status = await walletAuthority.accountStatus();
  lease.assert();
  return walletAuthority.transactionSender.submissions.retry(hash, status.account, lease);
}));
if(localAccountQA)handleWalletIPC('wallet:local-transfer-draft',(_event,input)=>
  safeIPC(()=>checkLocalTransferDraft(input,keyAccess,()=>walletAuthority.accountStatus(),observeLocal)));
handleWalletIPC("wallet:prepare-transfer", (_event, input) => sensitiveIPC(() => prepareLocalPQTransferReview(input,{notify:false}), undefined, {localPQPolicyPreparation:true}));
handleWalletIPC("wallet:transfer-action", async (_event, id, action) => {
  // Old local preview IDs must never reactivate the former ECC sign-and-send
  // route. Cancellation remains available; old signed/outbox records stay.
  return sensitiveIPC(()=>{
    if(action==='reject')return nativeWallet.transferAction(id,'reject');
    throw Object.assign(Error('Use a fresh PQ transfer review and separate broadcast approval.'),{code:'YNX_PQ_REVIEW_REQUIRED'});
  });
});
handleWalletIPC("wallet:transfer-attempts", (_event, account) => safeIPC(async () => {
  if(account!==(await walletAuthority.vault.status()).account)throw Object.assign(new Error("Selected account changed"),{code:4100,data:{code:"ACCOUNT_CHANGED"}});
  return nativeWallet.transferAttempts(account);
}));
handleWalletIPC("wallet:save-backup", (_event, password) => sensitiveIPC(async () => {
  const status = await walletAuthority.accountStatus();
  if (!status.initialized) throw new Error("Create or import an account first");
  const encrypted = await walletAuthority.vault.encryptedBackup(password);
  const selected = await keyAccess.withOwnedDialog(() => dialog.showSaveDialog(mainWindow, { title: "Save encrypted Wallet backup", defaultPath: `ynx-wallet-${status.account.slice(2, 10)}.json`, filters: [{ name: "Encrypted JSON wallet", extensions: ["json"] }] }));
  if (selected.canceled || !selected.filePath) return { saved: false };
  await keyAccess.current().step(() => writeFile(selected.filePath, encrypted, { mode: 0o600, flag: "wx" }));
  return { saved: true, account: status.account };
}));
handleWalletIPC("wallet:create-account", () => safeIPC(async () => {
  if (authorizationController.inFlight) throw Object.assign(new Error("Finish the current authorization first"), { code: "AUTHORIZATION_ACTION_IN_PROGRESS" });
  const result = await keyAccess.run(() => walletAuthority.createAccount());
  keyAccess.setAccount(result.account);
  mainWindow?.webContents.send("wallet:account-status-result", result);
  const review = await authorizationController.refreshAccount();
  if (review?.acceptedForReview) mainWindow?.webContents.send("wallet:authorization-request", review);
  else if (review) mainWindow?.webContents.send("wallet:authorization-error", review);
  if (mainWindow && !mainWindow.isDestroyed()) await recordEvidence(await rpcStatus(), mainWindow);
  return result;
}));
handleWalletIPC("wallet:add-account", () => safeIPC(() => changeActiveAccount(() => walletAuthority.addAccountAndSelect())));
handleWalletIPC("wallet:prepare-mnemonic-account", (_event,input) => sensitiveIPC(() => walletAuthority.vault.prepareMnemonicAccount(input)));
handleWalletIPC("wallet:cancel-mnemonic-account", () => safeIPC(() => {walletAuthority.vault.cancelMnemonicAccount();return {cancelled:true}}));
handleWalletIPC("wallet:commit-mnemonic-account", async (_event,input) => {
  let creationView=null;
  const response=await safeIPC(async()=>{
    const commit=walletAuthority.vault.consumeMnemonicCommit(input,true);
    let result;
    try{result=await changeActiveAccount(commit,({before,after})=>{
      // Public error-display binding only; never return confirmation words.
      if(typeof input?.id==='string'&&input.id.length<=128)creationView={id:input.id,account:before.account,revision:before.revision,retiredRevision:after.revision};
    })}finally{commit.dispose()}
    const review=await authorizationController.refreshAccount();
    if(review?.acceptedForReview)mainWindow?.webContents.send("wallet:authorization-request",review);
    return result;
  });
  return creationView?{...response,creationView}:response;
});
handleWalletIPC("wallet:recovery-phrase", (_event,password) => sensitiveIPC(() => walletAuthority.vault.recoveryPhrase(password)));
// Read-only same-account encodings; no permission, key or network provider enters from renderer.
handleWalletIPC("wallet:receive-compatibility-code", (_event, expectedAccount) => safeIPC(() => createYNXEVMCompatibilityReceiveCode(expectedAccount, () => walletAuthority.accountStatus())));
handleWalletIPC("wallet:resolve-receiving-address", (_event, input) => safeIPC(() => resolveReceivingAddress(input, () => walletAuthority.accountStatus())));
handleWalletIPC("wallet:receive-code", (_event, expectedAccount) => typeof expectedAccount==='string'
  ? safeIPC(() => createReceiveCode(expectedAccount, () => walletAuthority.accountStatus()))
  : safeIPC(() => {throw Error('YNX_NATIVE_ADDRESS_REQUIRED');}));
handleWalletIPC("wallet:payment-recipient", (_event, input) => safeIPC(() => parsePaymentRecipient(input)));
handleWalletIPC("wallet:payment-qr", (_event, input) => safeIPC(() => {
  if (!(input?.bytes instanceof ArrayBuffer) || input.bytes.byteLength > 10 * 1024 * 1024) throw new Error("Invalid QR image");
  const image={ bytes: Buffer.from(input.bytes), mimeType: input.mimeType, createImage: bytes => nativeImage.createFromBuffer(bytes) };
  if(input.target!==undefined && input.target!=='ynx')throw Error('YNX_NATIVE_ADDRESS_REQUIRED');
  return decodePaymentRecipientQR(image);
}));
handleWalletIPC("wallet:select-account", async (_event, account) => {
  let selectionView=null;
  const result=await safeIPC(()=>changeActiveAccount(()=>walletAuthority.selectAccount(account),({before,after})=>{
    // Public display ownership only, never a key/session or an authorization.
    if(typeof account==='string'&&account.length<=128)selectionView={account:before.account,target:account,revision:before.revision,retiredRevision:after.revision};
  }));
  return selectionView?{...result,selectionView}:result;
});
handleWalletIPC("wallet:permissions", (_event, origin) => safeIPC(() => walletAuthority.request({ origin, method: "wallet_getPermissions" })));
handleWalletIPC("wallet:walletconnect-status", () => safeIPC(() => walletConnect.status()));
handleWalletIPC("wallet:walletconnect-delete-status", (_event,...args) => safeIPC(() => {if(args.length)throw Error("Unexpected delete status arguments");return walletConnect.sessionDeleteSummaries();}));
handleWalletIPC("wallet:walletconnect-sessions", () => safeIPC(() => walletConnect.sessions()));
handleWalletIPC("wallet:walletconnect-pair", (_event, uri) => safeIPC(() => walletConnect.pair(uri)));
handleWalletIPC("wallet:walletconnect-cancel-pair", () => safeIPC(() => walletConnect.cancelPair()));
handleWalletIPC("wallet:walletconnect-decode-qr", (_event, input) => safeIPC(() => decodeWalletConnectQR({
  bytes: Buffer.from(input?.bytes ?? []),
  mimeType: input?.mimeType,
  createImage: bytes => nativeImage.createFromBuffer(bytes)
})));
const walletConnectDisconnectAttempts=new Map();
handleWalletIPC("wallet:walletconnect-disconnect", (_event, topic) => safeIPC(() => {
  if(walletConnectDisconnectAttempts.has(topic))return walletConnectDisconnectAttempts.get(topic);
  if(walletConnectDisconnectAttempts.size>=1024)throw Object.assign(Error('Disconnect capacity is unresolved.'),{code:'WALLETCONNECT_DISCONNECT_CAPACITY'});
  // Resolve a current original before consuming bounded flight capacity.
  const origin = walletConnect.sessionOrigin(topic);
  const flight=(async()=>{
  let failed=false,firstCause;
  const note=cause=>{if(!failed){failed=true;firstCause=cause;}};
  const settle=action=>{try{return Promise.resolve(action()).then(()=>({ok:true}),cause=>{note(cause);return {ok:false};});}catch(cause){note(cause);return Promise.resolve({ok:false});}};
  try{originalPayContextBridge.invalidateAll();}catch(cause){note(cause);}
  // Retire the original topic and revoke its origin before storage waits.
  const retired=settle(()=>walletConnect.retireSession(topic));
  const revoked=settle(()=>walletAuthority.revokeOrigin(origin));
  const ended=[];
  for(const entry of walletConnectInbox.pending())if(entry.event.topic===topic){
    try{walletConnectInbox.finish(entry.key);ended.push(entry);}catch(cause){note(cause);}
    if(entry.requestId){
      walletConnectRequests.delete(entry.requestId);
      try{walletAuthority.expire(entry.requestId);}catch(cause){note(cause);}
      try{mainWindow?.webContents.send("wallet:provider-request-expired",{id:entry.requestId,code:"WALLETCONNECT_SESSION_DISCONNECTED"});}catch(cause){note(cause);}
    }
  }
  const persisted=ended.length?settle(()=>walletConnectInbox.persist()):Promise.resolve({ok:true});
  const [,,stored]=await Promise.all([retired,revoked,persisted]);
  if(!stored.ok)try{mainWindow?.webContents.send("wallet:walletconnect-status-result",{...walletConnect.status(),code:"WALLETCONNECT_REVIEW_WRITE_UNCONFIRMED"});}catch(cause){note(cause);}
  if(failed)throw firstCause;
  for(const entry of ended){
    try{await walletConnect.respond(entry.event.topic,entry.event.id,{status:"error",code:4100,data:{code:"WALLETCONNECT_SESSION_DISCONNECTED"},message:"Wallet request ended before approval. Check the app and any existing submission before requesting again."});}
    catch(cause){try{mainWindow?.webContents.send("wallet:walletconnect-status-result",{...walletConnect.status(),code:"WALLETCONNECT_RESPONSE_UNCONFIRMED"});}catch{}throw cause;}
  }
  const result = await walletConnect.disconnectSession(topic);
  mainWindow?.webContents.send("wallet:walletconnect-session-changed", { type: "disconnected", topic, origin });
  return { ...result, localPermissionRevoked: true };
  })();walletConnectDisconnectAttempts.set(topic,flight);void flight.catch(()=>{});return flight;
}));
handleWalletIPC("wallet:walletconnect-proposal-action", (_event, id, action, expectedAccount) => sensitiveIPC(async () => {
  const key = String(id);
  if (!["approve", "reject"].includes(action)) throw Object.assign(new Error("Invalid proposal action"), { code: "INVALID_PROPOSAL_ACTION" });
  if (accountChangeInProgress || !walletConnectProposalAccounts.has(key)) throw Object.assign(new Error("The proposal account changed. Connect again from the app."), { code: "ACCOUNT_CHANGED" });
  if (walletConnectProposalActions.has(key)) throw Object.assign(new Error("This proposal is already being processed"), { code: "WALLETCONNECT_PROPOSAL_ACTION_IN_PROGRESS" });
  walletConnectProposalActions.add(key);
  try {
    if (action === "reject") { await walletConnect.rejectSession(id); walletConnectProposalAccounts.delete(key); return { rejected: true }; }
    const account = await walletAuthority.accountStatus();
    if (!account.initialized) throw Object.assign(new Error("Create an account before approving the session"), { code: "ACCOUNT_NOT_CREATED" });
    if (expectedAccount !== walletConnectProposalAccounts.get(key) || expectedAccount !== account.account) throw Object.assign(new Error("The selected account changed. Review a new connection."), { code: "ACCOUNT_CHANGED" });
    const origin = walletConnect.proposalOrigin(id);
    await walletConnect.decideProposal(id,expectedAccount,keyAccess.current().assert);
    await walletAuthority.approveOrigin(origin, expectedAccount);
    try {
      const lease = keyAccess.current();
      const session = await lease.deliver(() => walletConnect.approveSession(id, expectedAccount,lease.assertEffectCurrent));
      walletConnectProposalAccounts.delete(key);
      mainWindow?.webContents.send("wallet:walletconnect-session-changed", { type: "approved", topic: session.topic, origin });
      return { approved: true, topic: session.topic, origin, account: expectedAccount };
    } catch (error) {
      await walletAuthority.revokeOrigin(origin);
      throw error;
    }
  } finally { walletConnectProposalActions.delete(key); }
}));

handleWalletIPC("wallet:provider-action", (event, id, action) => sensitiveIPC(async () => {
  if(originalDeviceRegistration?.isPendingReview(id)){
   if(accountChangeInProgress)throw Error('The selected account is changing.');
   if(!['approve','reject'].includes(action))throw Error('Invalid approval action.');
   const device=action==='approve'?await originalDeviceRegistration.approveOriginal(event,id):await originalDeviceRegistration.rejectOriginal(id);
   return Object.freeze({status:action==='approve'?'registration-result-retained':'cancelled',message:action==='approve'?'原设备操作结果已保留，登记与连接状态仍需独立核对。 / Original device outcome retained; registration and connection require independent verification.':'本次确认已取消。 / Confirmation cancelled.',deviceRegistration:device});
  }
  if(originalDeviceCreation?.isPendingReview(id)){
   if(accountChangeInProgress)throw Error('The selected account is changing.');
   if(!['approve','reject'].includes(action))throw Error('Invalid approval action.');
   const device=action==='approve'?await originalDeviceCreation.approveOriginal(event,id):await originalDeviceCreation.rejectOriginal(id);
   return Object.freeze({status:action==='approve'?'device-registration-required':'cancelled',message:action==='approve'?'设备密钥已准备；应用登记尚未完成，需要单独确认。 / Device keys are prepared; app registration still requires separate approval.':'已取消，本次未创建密钥。 / Cancelled before device creation.',deviceCreation:device});
  }
  const lease = keyAccess.current();
  const transport = walletConnectRequests.get(id);
  if(transport){const entry=walletConnectInbox.get(transport.entryKey);await walletConnectInbox.markDecided(entry,lease.assert);}
  let response,capsule,initialCapsule=false,migrationCapsule=false;
  try {
    if (accountChangeInProgress) throw Object.assign(new Error("The selected account changed"), { code: 4100 });
    const initial=action==='approve'?walletAuthority.isPendingPQAccountInitialReview(id):null;
    if(initial){capsule=captureOriginalWalletAccountInitialApprovalIPC(event,id,initial);initialCapsule=true;}
    else if(action==='approve'&&walletAuthority.isPendingPQTransactionReview(id))capsule=captureOriginalWalletTransactionApprovalIPC(event,id,'sign');
    else if(action==='approve'&&walletAuthority.isPendingPQMigrationBroadcastReview(id)){capsule=captureOriginalWalletMigrationBroadcastApprovalIPC(event,id);migrationCapsule=true;}
    else if(action==='approve'&&walletAuthority.isPendingPQBroadcastReview(id))capsule=captureOriginalWalletTransactionApprovalIPC(event,id,'broadcast');
    if(capsule){await refreshInstalledImage();lease.assert();}
    response = action === "approve" ? await walletAuthority.approve(id,capsule) : rejectProviderRequest(id);
  } catch (error) {
    response = { status: "error", code: Number.isInteger(error?.code) ? error.code : 4001, message: error?.message ?? "Provider request failed", ...(error?.data ? { data: error.data } : {}) };
  }
  finally{if(capsule)(initialCapsule?retireUnusedOriginalWalletAccountInitialApproval:migrationCapsule?retireUnusedOriginalWalletMigrationBroadcastApproval:retireUnusedOriginalWalletTransactionApproval)(capsule);}
  if (transport) {
    try {
      const send = () => { walletConnectInbox.finish(transport.entryKey); return walletConnect.respond(transport.topic, transport.jsonRpcId, response); };
      await lease.deliver(send);
    }
    catch (error) {
      const entry = walletConnectInbox.finish(transport.entryKey);
      const terminalResponseDelivered = entry ? await terminateWalletConnectReview(entry, "WALLET_OPERATION_CANCELLED") : false;
      throw Object.assign(error, { data: { ...error?.data, terminalResponseDelivered } });
    } finally { walletConnectRequests.delete(id); walletAuthority.expire(id); }
  }
  return { ...response, responseDelivered: Boolean(transport) };
}, { assertCurrent: () => {
  const transport = walletConnectRequests.get(id);
  if (!transport) return;
  const entry = walletConnectInbox.get(transport.entryKey);
  walletConnectInbox.assertLive(entry);
  const current = walletConnect.authorizeRequest(entry.event, entry.account);
  if (current.origin !== entry.origin||current.sessionBinding!==entry.sessionBinding) throw Object.assign(new Error("WalletConnect session changed"), { code: 4100 });
} }));

async function handleCallback(rawValue) {
  if (typeof localAccountQA !== 'undefined' && localAccountQA) return;
  if (isWalletClientReturn(rawValue)) {
    const recipient=mainWindow;
    let result;
    if(typeof walletClient!=='undefined'&&walletClient){
      if(keyAccess.status().locked||keyAccess.status().authenticating){
        // Preserve at most one untrusted return until a real foreground unlock.
        // No browser launch, approval, or credential request from a deep link.
        if(Buffer.byteLength(rawValue)<=4096&&!unclaimedWalletReturn)
          unclaimedWalletReturn={raw:rawValue,at:Date.now()};
        return;
      }
      try{result=await keyAccess.run(()=>walletClient.callback(rawValue));}catch{}
    }
    result??=await consumeWalletClientReturn(rawValue);
    if (recipient && recipient===mainWindow && !recipient.isDestroyed())
      recipient.webContents.send('wallet:authorization-error',{...result,acceptedForReview:false,callbackEmitted:false});
    return;
  }
  const payInvoice = parsePayInvoiceActivation(rawValue);
  if (payInvoice) {
    if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); mainWindow.webContents.send('wallet:pay-invoice-link', payInvoice); }
    return;
  }
  if (typeof rawValue === 'string' && /^ynxpay:/i.test(rawValue)) return;
  try {
    const walletConnectActivation = parseWalletConnectActivation(rawValue);
    if (walletConnectActivation) {
      mainWindow?.show(); mainWindow?.focus();
      if (walletConnectActivation.uri) await walletConnect.pair(walletConnectActivation.uri);
      mainWindow?.webContents.send("wallet:walletconnect-status-result", walletConnect.status());
      return;
    }
  } catch (error) {
    mainWindow?.webContents.send("wallet:walletconnect-status-result", { ...walletConnect.status(), code: safeCode(error) });
    return;
  }
  const review = await authorizationController.receive(canonicalizeWindowsYNXWalletProtocolUrl(rawValue));
  // Keep the current consent visible when another app tries to open a request.
  if (review.code === "AUTHORIZATION_REQUEST_IN_PROGRESS") {
    if (authorizationController.pending && !authorizationController.pending.loadingAccount) mainWindow?.webContents.send("wallet:authorization-request", authorizationController.pending);
    mainWindow?.show(); mainWindow?.focus();
    return;
  }
  lastCallback = {
    received: true, acceptedForReview: review.acceptedForReview, code: review.code,
    callbackEmitted: false, authorityGranted: false,
    requestingProduct: review.request?.productId ?? null,
    activation: protocolActivationFingerprint(rawValue)
  };
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.show(); mainWindow.focus(); mainWindow.setTitle(walletWindowTitle);
  if (review.acceptedForReview) mainWindow.webContents.send("wallet:authorization-request", review);
  else mainWindow.webContents.send("wallet:authorization-error", review);
  await recordEvidence(await rpcStatus(), mainWindow);
}

async function changeActiveAccount(change, onInvalidated) {
  if (accountChangeInProgress || walletConnectProposalActions.size) throw Object.assign(new Error("Finish the current account action first"), { code: "ACCOUNT_CHANGE_IN_PROGRESS" });
  keyAccess.assertUnlocked();
  originalPayContextBridge.invalidateAll();
  accountChangeInProgress = true;
  const displayBefore=onInvalidated?keyAccess.status():null;
  keyAccess.cancelOperations();
  const invalidatedAuthorizationId = authorizationController.pending?.id;
  if (authorizationController.cancel()) mainWindow?.webContents.send("wallet:authorization-error", { acceptedForReview: false, code: "ACCOUNT_CHANGED", requestId: invalidatedAuthorizationId, callbackEmitted: false, authorityGranted: false });
  accountChangeInProgress = true;
  try {
    onInvalidated?.({before:displayBefore,after:keyAccess.status()});
    nativeWallet?.clear();
    for (const entry of walletConnectInbox.pending()) { walletConnectInbox.finish(entry.key); await terminateWalletConnectReview(entry, "ACCOUNT_CHANGED"); }
    const proposals = [...walletConnectProposalAccounts.keys()];
    walletConnectProposalAccounts.clear();
    for (const id of proposals) { try { await walletConnect.rejectSession(id); } catch {} }
    for (const [id, transport] of walletConnectRequests) {
      walletAuthority.expire(id);
      mainWindow?.webContents.send("wallet:provider-request-expired", { id, code: "ACCOUNT_CHANGED" });
      try { await walletConnect.respond(transport.topic, transport.jsonRpcId, { status: "error", code: 4100, message: "The selected account changed" }); } catch {}
    }
    walletConnectRequests.clear();
    const sessions = walletConnect?.sessions?.() ?? [];
    const remoteDisconnectFailures = [];
    for (const session of sessions) {
      try { await walletConnect.disconnectSession(session.topic); } catch (error) { remoteDisconnectFailures.push({ topic: session.topic, code: safeCode(error) }); }
    }
    const status = await keyAccess.run(change);
    keyAccess.setAccount(status.account);
    mainWindow?.webContents.send("wallet:account-status-result", status);
    mainWindow?.webContents.send("wallet:walletconnect-session-changed", { type: "account-switched", cancelledProposalIds: proposals, disconnectedSessions: sessions.length - remoteDisconnectFailures.length, remoteDisconnectFailures });
    if (mainWindow && !mainWindow.isDestroyed()) await recordEvidence(await rpcStatus(), mainWindow);
    return { ...status, dappPermissionsRevoked: true, disconnectedSessions: sessions.length - remoteDisconnectFailures.length, remoteDisconnectFailures };
  } finally { accountChangeInProgress = false; }
}

async function custodyChange(change) {
  if (accountChangeInProgress || walletConnectProposalActions.size) throw Object.assign(new Error("Finish the current account action first"), { code: "ACCOUNT_CHANGE_IN_PROGRESS" });
  accountChangeInProgress = true;
  try {
    for (const entry of walletConnectInbox.pending()) { walletConnectInbox.finish(entry.key); await terminateWalletConnectReview(entry, "ACCOUNT_CHANGED"); }
    const status = await keyAccess.custody(async guard => {
      // The repository first validates the exact review, file identity and staged
      // readback. Revoke only that live commit, still before publishing new keys.
      return change(guard, () => guard.step(() => walletAuthority.permissions.revokeAll()));
    });
    keyAccess.setAccount(status.account); keyAccess.lock("account-changed");
    mainWindow?.webContents.send("wallet:account-status-result", status);
    const remoteDisconnectFailures = [];
    for (const session of walletConnect?.sessions?.() ?? []) {
      try { await walletConnect.disconnectSession(session.topic); }
      catch (error) { remoteDisconnectFailures.push({ topic: session.topic, code: safeCode(error) }); }
    }
    mainWindow?.webContents.send("wallet:walletconnect-session-changed", { type: "custody-changed", remoteDisconnectFailures });
    return { ...status, remoteDisconnectFailures };
  } finally { accountChangeInProgress = false; }
}

app.on("open-url", (event, url) => {
  event.preventDefault();
  if (!protocolReady) queueStartupProtocolUrl(url);
  else void handleCallback(url);
});

const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) app.quit();
app.on("second-instance", (_event, argv) => {
  const url = extractYNXWalletProtocolUrl(argv);
  if (url) {
    if (!protocolReady) queueStartupProtocolUrl(url);
    else void handleCallback(url);
    return;
  }
  if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); }
});

if (singleInstanceLock) app.whenReady().then(async () => {
  if (localAccountQA) {
    session.defaultSession.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*","ws://*/*","wss://*/*"]},
      (_request, done) => done({cancel:true}));
  }
  try{
    const attempt=originalMainNamespaceStartup.start();
    await originalMainNamespaceStartup.settle(attempt);
  }catch{/* exact startup/cleanup causes retained; ordinary Wallet continues */}
  if(originalMainNamespaceStartup.isClosing())return;
  try{nativePayMainEntry.configure();}catch{/* optional ProductSource absence does not stop Wallet */}
  try{await composeNormalOriginalDesktopPay();}catch{/* retained first Pay-only cause; ordinary Wallet continues */}
  originalPQPayBootEntered=true;
  // A missing Pay-only dependency must not prevent the ordinary Wallet from
  // starting, or change existing accounts and original Core UNKNOWN records.
  if(originalPQPayComposition)try{await originalPQPayComposition;}catch{/* first cause retained; only Pay stays unavailable */}
  if (process.platform === "win32" && !isolatedProfile) {
    const accepted = app.setAsDefaultProtocolClient("ynxwallet");
    protocolRegistration = { platform: process.platform, attempted: true, registered: accepted && app.isDefaultProtocolClient("ynxwallet") };
    app.setAsDefaultProtocolClient("ynxpay");
  }
  const userData = app.getPath("userData");
  const accountNetwork = new CanonicalAccountNetwork({ fetchImpl: net.fetch.bind(net) });
  const passwordVault = new PasswordWalletVault({ filePath: path.join(userData, "wallet-vault-v3.json"), legacyFilePaths: [path.join(userData, "wallet-vault-v2.json"), path.join(userData, "wallet-vault-v1.json")], safeStorage, authorization: keyAccess,
    currentTransferDevice(){
      if(!walletClient)throw Object.assign(Error('WALLET_CLIENT_CHECK_CURRENT_FIRST'),{code:'WALLET_CLIENT_CHECK_CURRENT_FIRST'});
      return walletClient;
    }, pqSDK:Object.freeze({...pqKeySDK,...pqBackupSDK,...pqContractSDK}) });
  if(process.platform==='darwin'&&app.isPackaged&&!localAccountQA&&!isolatedProfile){
    try{await refreshWalletImage();}catch{/* fixed SDK below denies an unadmitted image */}
    if(originalMainNamespaceStartup.isClosing())return;
  }
  originalAdmissionVault=passwordVault;
  if(process.platform==='darwin'){
    if(localAccountQA){
      const {localWalletInbox}=await import('./wallet-local-inbox.mjs');
      const {utilityProcess}=await import('electron');
      localInbox=localWalletInbox({app,utilityProcess,profilePath:userData});
    }
    const intake=walletClientIntake({vault:passwordVault,profilePath:userData,isolated:localAccountQA,localInbox,
      chooseReviewFile:operationId=>keyAccess.withOwnedDialog(async()=>{
        const selected=await dialog.showSaveDialog(mainWindow,{
          title:'Save public application / 保存设备申请与收件凭据',
          defaultPath:'ynx-device-'+operationId.slice(0,16)+'.ynxreview',
          filters:[{name:'YNX public device application / 公开审核资料',extensions:['ynxreview']}]});
        return selected.canceled?null:selected.filePath??null;
      }),
      openReviewFile:()=>keyAccess.withOwnedDialog(async()=>{
        const selected=await dialog.showOpenDialog(mainWindow,{
          title:'Compare an existing public review file / 核对已保存的公开审核资料',
          properties:['openFile'],filters:[{name:'YNX public review / 公开审核资料',extensions:['ynxreview']}]});
        return selected.canceled?null:selected.filePaths?.[0]??null;
      }),
      chooseProofFile:operationId=>keyAccess.withOwnedDialog(async()=>{
        const selected=await dialog.showSaveDialog(mainWindow,{
          title:'Save public device proof / 保存本机密钥证明',
          defaultPath:'ynx-possession-'+operationId.slice(0,16)+'.der',
          filters:[{name:'Public device proof / 本机密钥证明',extensions:['der']}]});
        return selected.canceled?null:selected.filePath??null;
      }),
      confirmationProof:localAccountQA||!app.isPackaged||isolatedProfile?null:
        options=>reviewDeviceProof(options,({address,operationId,digest,expires})=>keyAccess.withOwnedDialog(async()=>{
          const zh=app.getLocale().toLowerCase().startsWith('zh');
          const answer=await dialog.showMessageBox(mainWindow,{
            type:'question',defaultId:0,cancelId:0,noLink:true,
            buttons:zh?['取消','继续系统确认']:['Cancel','Continue to system confirmation'],
            message:zh?'证明这台 Mac 持有原确认密钥？':'Prove this Mac holds the original confirmation key?',
            detail:(zh?'仅用于以下设备申请，不会转账或授权登录。继续后只可核对原结果，即使系统确认被取消也无法重试。':
              'Only for this device request. No transfer or sign-in. After proceeding, only the original result can be checked, even if system confirmation is cancelled.')+
              '\n\nYNX Testnet · 6423\n'+address+'\n\n'+(zh?'原申请':'Request')+'\n'+operationId+'\n'+
              (zh?'核对码':'Challenge fingerprint')+'\n'+digest+'\n'+(zh?'有效至 ':'Expires ')+new Date(expires).toLocaleString()});
          return answer.response===1;
        })),
      confirmation:localAccountQA||!app.isPackaged||isolatedProfile?null:
        options=>reviewDeviceKey(options,({address,operationId,digest})=>keyAccess.withOwnedDialog(async()=>{
          const zh=app.getLocale().toLowerCase().startsWith('zh');
          const answer=await dialog.showMessageBox(mainWindow,{
            type:'question',defaultId:0,cancelId:0,noLink:true,
            buttons:zh?['取消','设置本机确认']:['Cancel','Set up device confirmation'],
            message:zh?'在这台 Mac 上设置交易确认？':'Set up transaction confirmation on this Mac?',
            detail:(zh?'将创建此设备专用的确认密钥。不会转账或替换原签名双钥。更换设备后需要重新登记。':
              'This creates a confirmation key for this Mac. No transfer or signing-key replacement. A new device needs its own registration.')+
              '\n\nYNX Testnet · 6423\n'+address+'\n\n'+(zh?'原申请':'Request')+'\n'+operationId+'\n'+(zh?'安装许可摘要':'Installation permit')+'\n'+digest});
          return answer.response===1;
        }))});
    handleWalletIPC('wallet:device-application',(_event,...args)=>sensitiveIPC(async()=>{
      if(args.length!==2||accountChangeInProgress||(!localAccountQA&&(!app.isPackaged||
        app.getAppPath()!==path.join(process.resourcesPath,'app'))))throw Error('WALLET_CLIENT_APPLICATION_UNAVAILABLE');
      return intake(...args);
    }));
  }
  originalDeviceCreation=createOriginalDeviceCreationController({vault:passwordVault,networkId:PQ_CANONICAL_NETWORK_ID});
  originalDeviceQuery=createOriginalDeviceQueryController({vault:passwordVault,networkId:PQ_CANONICAL_NETWORK_ID});
  originalDeviceFinalization=createOriginalDeviceFinalizationController({vault:passwordVault,networkId:PQ_CANONICAL_NETWORK_ID});
  const originalIdentityStartup=initializeOriginalAuthIdentityStartup(passwordVault);
  const readiness=runtimeReadiness(originalMainNamespaceStartup,originalIdentityStartup,
    localAccountQA?(observeLocal?'local-read':'offline'):'standard');
  if(readiness.firstError)console.warn(readiness.firstError);
  handleWalletIPC('wallet:runtime-readiness',()=>safeIPC(()=>readiness));
  keyAccess.authorizer = passwordVault.authorizer();
  pqKeyPreparation = createPQKeyPreparationEntry({lifecycle:keyAccess,vault:passwordVault,sdk:Object.freeze({...pqKeySDK,...pqContractSDK}),networkId:PQ_CANONICAL_NETWORK_ID,id:randomUUID});
  pqBackupActions=createPQBackupActions({lifecycle:keyAccess,vault:passwordVault,sdk:Object.freeze({...pqKeySDK,...pqContractSDK}),networkId:PQ_CANONICAL_NETWORK_ID,files:new PQBackupFile(),
    chooseExportFile:async account=>{const selected=await keyAccess.withOwnedDialog(()=>dialog.showSaveDialog(mainWindow,{title:'Save independent encrypted PQ backup / 保存独立 PQ 加密备份',defaultPath:`ynx-pq-${account.slice(2,10)}.ynxpq`,filters:[{name:'Encrypted PQ backup (credential stored separately)',extensions:['ynxpq']}]}));return selected.canceled?null:selected.filePath??null;},
    chooseVerifyFile:async()=>{const selected=await keyAccess.withOwnedDialog(()=>dialog.showOpenDialog(mainWindow,{title:'Verify original PQ backup / 核对原 PQ 备份',properties:['openFile'],filters:[{name:'Encrypted PQ backup',extensions:['ynxpq']}]}));return selected.canceled?null:selected.filePaths?.[0]??null;},
  });
  if(localAccountQA){
    const pair=localPairActions({lifecycle:keyAccess,vault:passwordVault,network:PQ_CANONICAL_NETWORK_ID,files:new PQBackupFile(),
      choose:(kind,account)=>keyAccess.withOwnedDialog(async()=>{
        const filters=[{name:'YNX encrypted keys',extensions:['ynxpq']}];
        const save=kind==='save';
        const selection=save?
          await dialog.showSaveDialog(mainWindow,{defaultPath:'ynx-'+account.slice(2,10)+'.ynxpq',filters}):
          await dialog.showOpenDialog(mainWindow,{properties:['openFile'],filters});
        return selection.canceled?null:save?selection.filePath:selection.filePaths[0];
      })});
    handleWalletIPC('wallet:local-pair-file',(_event,kind,input)=>safeIPC(()=>pair(kind,input)));
  }
  pqRegisteredRestore=createRegisteredPQRestore({lifecycle:keyAccess,vault:passwordVault,sdk:Object.freeze({...pqKeySDK,...pqBackupSDK,...pqContractSDK}),networkId:PQ_CANONICAL_NETWORK_ID,id:randomUUID,
    acquire:acquireOriginalWalletRegisteredBinding,isOriginal:isOriginalWalletRegisteredBinding,files:new PQBackupFile(),
    chooseFile:async()=>{const selected=await keyAccess.withOwnedDialog(()=>dialog.showOpenDialog(mainWindow,{title:'Restore original registered PQ keys / 恢复已登记的原 PQ 密钥',properties:['openFile'],filters:[{name:'Original encrypted PQ backup',extensions:['ynxpq']}]}));return selected.canceled?null:selected.filePaths?.[0]??null;},
  });
  const originalTransactionIntentStore=new FileTransactionIntentStore({filePath:path.join(userData,'transaction-intents-v1.json'),finalityProtection:createPQFinalityHistoryProtection(safeStorage)});
  const originalPQNodeTransport=createPQTransactionNodeTransport();
  const originalPQFinalityEvidence=new PQFinalityEvidence({directory:path.join(userData,'pq-finality-evidence-v1')});
  originalPQHostCatalogReceiver=createOriginalPQHostCatalogReceiver({directory:path.join(userData,'pq-host-registrations-v1')});
  const originalPQFinalityVerification=createPQFinalityVerification({evidence:originalPQFinalityEvidence,verifierReceipt:originalPQVerifierReceipt,createSource:(original,binding)=>createOriginalPQHostSource({original,binding,receiver:originalPQHostCatalogReceiver}),createSelection:(original,binding,sourceCatalog)=>createPQHostSelectionCapture({original,binding,evidence:originalPQFinalityEvidence,sourceCatalog,selector:createOriginalPQHostSelector()}),createProducer:createOriginalPQHostProducer,createVerifier:createOriginalPQFinalityVerifier,persistObservation:(original,record)=>originalTransactionIntentStore.savePQFinalityObservation(original,record),flushObservation:(original,record,guard)=>originalTransactionIntentStore.flushPQFinalityObservation(original.account,original.hash,pqFinalityRecordGeneration(record),()=>guard.assert()),adoptTerminal:(original,token,guard)=>originalTransactionIntentStore.adoptPQFinalityTerminal(original,token,()=>guard.assert())});
  pqFinalityCollection=createPQFinalityCollection({intentStore:originalTransactionIntentStore,networkId:PQ_CANONICAL_NETWORK_ID,evidence:originalPQFinalityEvidence,transport:originalPQNodeTransport,typedTransport:createPQTypedActionFinalityNodeReader(),verification:originalPQFinalityVerification});
  pqTransactionSubmission=createPQTransactionSubmission({intentStore:originalTransactionIntentStore,networkId:PQ_CANONICAL_NETWORK_ID,transport:originalPQNodeTransport,isOriginalWalletTransactionPermission,isOriginalWalletMigrationBroadcastPermission,onOriginalPayOwnerJoined:owner=>originalPayContextBridge.observedNativeJoin(owner),...(originalPQPaySupply?{...originalPQPaySupply,acquireOriginalPaySource:input=>acquireOriginalMainPaySource(input,originalTransactionIntentStore)}:{}),
    readTypedOriginal:createPQTypedActionNodeReader().readOriginal,
    acquireOriginalWalletTransactionPermission:async request=>{
      const context=pqBroadcastApprovalContext.getStore();
      if(!context||context.closed||context.selected||JSON.stringify(request)!==JSON.stringify(context.request))throw Object.assign(Error('Original broadcast approval is required.'),{code:'PQ_BROADCAST_APPROVAL_REQUIRED'});
      context.guard.assert();context.borrow.assertCurrent();context.selected=true;
      const permission=await acquireOriginalWalletTransactionPermission(request,context.capsule,context.borrow);context.permission=permission;return permission;
    },
    acquireOriginalWalletMigrationBroadcastPermission:request=>{
      const context=pqBroadcastApprovalContext.getStore();
      if(request.purpose!=='ACCOUNT-MIGRATION'||!context||context.closed||context.selected||JSON.stringify(request)!==JSON.stringify(context.request))throw Object.assign(Error('Original independent migration broadcast approval is required.'),{code:'PQ_MIGRATION_BROADCAST_APPROVAL_REQUIRED'});
      context.guard.assert();context.borrow.assertCurrent();context.selected=true;
      return acquireOriginalWalletMigrationBroadcastPermission(request,context.capsule,context.borrow);
    }});
  walletAuthority = new DesktopWalletAuthority({
    // The existing SDK owns the fixed normal HTTPS caller. No renderer URL,
    // fake provider, second Host or private Native-op substitute is accepted.
    sessionReturnClient:createProductWalletReturnPublisher({gatewayTimeoutMs:15000}),
    // Auth's fixed normal factory enforces pinned node/build/genesis. Its
    // undeployed or unhealthy query is a refusal, never a substitute policy.
    pqPolicySource:acquireOriginalWalletTransactionPolicy,
    pqPolicyRecognized:isOriginalWalletTransactionPolicy,
    pqTransactionPermissionSource:acquireOriginalWalletTransactionPermission,
    pqTransactionPermissionRecognized:isOriginalWalletTransactionPermission,
    pqAccountInitialPermissionSource:acquireOriginalWalletAccountInitialPermission,
    pqAccountInitialPermissionRecognized:isOriginalWalletAccountInitialPermission,
    pqAccountInitialBroadcastSource:createPQAccountInitialBroadcast({intentStore:originalTransactionIntentStore,transport:originalPQNodeTransport,isOriginalPermission:isOriginalWalletAccountInitialPermission}),
    pqAccountInitialSource:acquireOriginalWalletAccountInitialSource,
    pqAccountInitialSourceRecognized:isOriginalWalletAccountInitialSource,
    // The real Source factory owns admission: its empty release table refuses
    // until original Root/Protocol rows exist. Never an active-policy fallback.
    pqBroadcastSource:executeOriginalPQBroadcast,
    pqPayBroadcastSource:originalPQPaySupply?executeOriginalPQBroadcast:null,
    onPQReviewInvalidated:id=>{try{originalPayContextBridge.invalidateReview(id);}catch(cause){preservePayInvalidationFailure(cause);}},
    onPQReviewSettled:(id,owner)=>{
      try{
        if(owner!==walletAuthority||pqTransactionSubmission?.hasUnresolvedCleanup())return false;
        originalPayContextBridge.assertSafeToClose();
        nativePayMainEntry?.settleOriginalReview(id,owner);return true;
      }catch(cause){preservePayInvalidationFailure(cause);return false;}
    },
    pqSessionSource:acquireOriginalAccountPolicy,
    pqSessionRecognized:isOriginalAccountPolicyResource,
    pqNetworkId:PQ_CANONICAL_NETWORK_ID,
    vault: passwordVault,
    permissions: new FilePermissionStore(path.join(userData, "wallet-permissions-v1.json"),{beforeRevoke:()=>originalPayContextBridge.invalidateAll()}),
    transactionSender: new CanonicalTransactionSender({ network: accountNetwork, fetchImpl: net.fetch.bind(net), pqReadTypedOriginal:createPQTypedActionNodeReader().readOriginal, intentStore:originalTransactionIntentStore })
  });
  originalDeviceRegistration=createOriginalDeviceRegistrationController({vault:passwordVault,networkId:PQ_CANONICAL_NETWORK_ID,authority:walletAuthority});
  if(process.platform==='darwin'&&app.isPackaged&&!localAccountQA&&!isolatedProfile){
    const checkInstallation=()=>{
      if(!app.isPackaged||app.getAppPath()!==path.join(process.resourcesPath,'app')||
         app.getPath('userData')!==userData||accountChangeInProgress)throw Error('WALLET_CLIENT_CHANGED');
    };
    walletClient=walletClientSession({vault:passwordVault,store:originalTransactionIntentStore,
      finalization:originalDeviceFinalization,profilePath:userData,safe:safeStorage,checkInstallation});
    walletManagement=createWalletV4Management({
      vault:passwordVault,store:originalTransactionIntentStore,profilePath:userData,safe:safeStorage,checkInstallation,
      confirmReview:({address,deviceId,operationId,requestDigest,expiresAt})=>keyAccess.withOwnedDialog(async()=>{
        const guard=keyAccess.current();guard.assert();checkInstallation();
        const window=mainWindow;
        if(!window||window.isDestroyed()||!window.isVisible())return false;
        const {response}=await dialog.showMessageBox(window,{
          type:'question',defaultId:0,cancelId:0,noLink:true,
          buttons:['取消 / Cancel','仅保存到这台 Mac / Save locally'],
          message:'保存撤销意向？ / Save a revocation note?',
          detail:['这只会记录你的选择。不会发送请求、停用设备或撤销权限。',
            'This only saves your choice. It will not send a request, stop the device or revoke access.',
            'YNX Testnet · 6423','账户 / Account  '+address,'设备 / Device  '+deviceId,
            '有效期 / Expires  '+expiresAt,'原申请 / Request  '+requestDigest,'操作 / Operation  '+operationId].join('\n')
        });
        guard.assert();checkInstallation();
        return response===1&&window===mainWindow&&!window.isDestroyed()&&window.isVisible();
      })
    });
  }
  authorizationController = new DesktopAuthorizationController({ authority: walletAuthority, openExternal: url => keyAccess.current().deliver(() => shell.openExternal(url)) });
  nativeWallet = new NativeWalletService({ vault: walletAuthority.vault, sender: walletAuthority.transactionSender, network: accountNetwork, onTransferAttempt: record => { mainWindow?.webContents.send("wallet:transfer-attempt",record); } });
  // Never load the legacy transfer service. Only authenticated reads of
  // already retained operations can ask the original network for an observation.
  const cctpFile=path.join(userData,'cross-chain-cctp-v1.json');
  const originalContext=async()=>{
    keyAccess.assertUnlocked();
    const before=keyAccess.status();
    const {account}=await walletAuthority.accountStatus();
    keyAccess.assertUnlocked();
    const now=keyAccess.status();
    if(!account||before.account!==account||now.account!==account||before.revision!==now.revision)
      throw Error('ORIGINAL_ACCOUNT_CHANGED');
    return {account,revision:now.revision};
  };
  const cctpRead=new CctpReadonlyRecovery({
    store:new CctpHistory({filePath:cctpFile}),
    wallet:{context:originalContext,async assert(original){
      const now=await originalContext();
      if(original.account!==now.account||original.revision!==now.revision)throw Error('ORIGINAL_ACCOUNT_CHANGED');
    }},
    reader:new CctpReader(),
    journal:new CctpReadonlyJournal({filePath:path.join(userData,'multichain-transactions-v1.json')})
  });
  handleWalletIPC('wallet:cross-chain-original-history',()=>safeIPC(()=>cctpRead.history()));
  handleWalletIPC('wallet:cross-chain-original-observe',(_event,input)=>safeIPC(()=>cctpRead.observe(input)));
  let pairConfig, pairConfigurationError = null;
  try { if (!localAccountQA) pairConfig = await loadPublicWalletConnectConfig({ resourcesPath: process.resourcesPath }); }
  catch { pairConfigurationError = "WALLETCONNECT_CONFIG_INVALID"; }
  walletConnect = new WalletConnectTransport({
    projectId: pairConfig?.projectId,
    storagePath: path.join(app.getPath("userData"), "walletconnect", "sdk-store"),
    configurationError: pairConfigurationError,
    metadata: { name: "Yank", description: "YNX Testnet self-custody Wallet", url: "https://wallet.ynxweb4.com", icons: ["https://www.ynxweb4.com/ynx-icon-512.png"], redirect: { native: "ynxwallet://wc" } }
  });
  const operatorItem=app.isPackaged&&!localAccountQA&&process.platform==='darwin'
    ?publisherItem({keyAccess,vault:passwordVault,userData,dialog,getWindow:()=>mainWindow}):null;
  const brand=configureWalletRuntimeBranding({app,Menu,nativeImage,directory,operatorItem});
  const branding=localAccountQA ? {...brand,title:brand.title+(observeLocal?' · 本机隔离链只读 / Test accounts only':' · 离线账户测试，勿用真实密钥 / Test accounts only')} : brand;
  walletWindowTitle=branding.title;
  // Approved desktop design targets 1440 × 900. Keep the initial window
  // inside the real display work area, including smaller laptop screens.
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const window = new BrowserWindow({
    width: Math.min(1440, workArea.width),
    height: Math.min(900, workArea.height),
    minWidth: Math.min(760, workArea.width),
    minHeight: Math.min(560, workArea.height),
    title: branding.title,
    icon: branding.icon,
    backgroundColor: "#ffffff",
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 20, y: 18 } } : {}),
    webPreferences: {
      preload: path.join(directory, "preload-native.cjs"),
      additionalArguments:localAccountQA ? ['--ynx-local-account-qa',...(observeLocal?['--ynx-local-ledger']:[])] : [],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow = window;
  installReceivingPNGDownloadOptions(window,pathToFileURL(path.join(directory,'index.html')).href);
  // Preserve non-capture permissions; video capture requires a current explicit
  // local-window permit. Microphone/display capture are never part of scanning.
  window.webContents.session.setPermissionCheckHandler((contents, permission, _origin, details) =>
    permission === "media" ? recipientCameraPermission.allows(contents, permission, details, true) : true);
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(permission === "media" ? recipientCameraPermission.allows(contents, permission, details) : permission !== "display-capture"));
  window.on("blur", () => {try{keyAccess.setFocused(false);}catch(cause){preservePayInvalidationFailure(cause);}});
  for(const event of ["destroyed","did-start-navigation"])window.webContents.on(event,retirePayContextsForEvent);
  window.on("focus", () => keyAccess.setFocused(true));
  window.on("minimize", () => {try{keyAccess.lock("minimized");}catch(cause){preservePayInvalidationFailure(cause);}});
  window.on("close", event => originalAdmissionExit.close(event,window));
  for (const event of ["suspend", "lock-screen"]) powerMonitor.on(event, () => {try{keyAccess.lock(event);}catch(cause){preservePayInvalidationFailure(cause);}});
  const initialAccount = await safeIPC(() => walletAuthority.accountStatus());
  if (initialAccount.ok) keyAccess.setAccount(initialAccount.value.account);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    if (url !== pathToFileURL(path.join(directory, "index.html")).href) event.preventDefault();
  });
  window.removeMenu();
  await window.loadFile(path.join(directory, "index.html"));
  window.setTitle(branding.title);
  window.webContents.on("page-title-updated",event=>{event.preventDefault();window.setTitle(branding.title)});
  const status = await rpcStatus();
  await recordEvidence(status, window, { launch: true });
  window.webContents.send("wallet:status-result", status);
  window.webContents.send("wallet:account-status-result", await safeIPC(() => walletAuthority.accountStatus()));
  window.webContents.send("wallet:walletconnect-status-result", walletConnect.status());
  if (walletConnect.status().configured) {
    try {
      await walletConnect.start({
        onPairState: status => window.webContents.send("wallet:walletconnect-status-result", status),
        onSessionProposal: async proposal => {
          try { const review=await sanitizeProposal(proposal);await walletConnect.bindProposalAccount(proposal.id,review.account);window.webContents.send("wallet:walletconnect-proposal",review); }
          catch (error) { window.webContents.send("wallet:walletconnect-status-result", { ...walletConnect.status(), code: safeCode(error) }); }
        },
        onSessionRequest: event => void handleWalletConnectRequest(event),
        onSessionDeleteOutcome: outcome => window.webContents.send("wallet:walletconnect-delete-status-changed",outcome),
        onSessionDelete: async event => {
          retirePayContextsForEvent();
          let failed=false,firstCause;
          const note=cause=>{if(!failed){failed=true;firstCause=cause;}};
          // Attach a handler immediately: revocation advances the original
          // permission epoch synchronously, before any inbox storage can wait.
          const settle=action=>{try{return Promise.resolve(action()).then(()=>({ok:true}),cause=>{note(cause);return {ok:false};});}catch(cause){note(cause);return Promise.resolve({ok:false});}};
          const revoked=event.origin?settle(()=>walletAuthority.revokeOrigin(event.origin)):Promise.resolve({ok:true});
          let changed=false;
          for(const entry of walletConnectInbox.pending())if(entry.event.topic===event.topic){
            try{walletConnectInbox.finish(entry.key);changed=true;}catch(cause){note(cause);}
            if(entry.requestId){
              walletConnectRequests.delete(entry.requestId);
              try{walletAuthority.expire(entry.requestId);}catch(cause){note(cause);}
              try{mainWindow?.webContents.send("wallet:provider-request-expired",{id:entry.requestId,code:"WALLETCONNECT_SESSION_DELETED"});}catch(cause){note(cause);}
            }
          }
          // Persist the existing decided originals once; no response is sent
          // for a deleted session and no failure becomes a successful receipt.
          const persisted=changed?settle(()=>walletConnectInbox.persist()):Promise.resolve({ok:true});
          const [,stored]=await Promise.all([revoked,persisted]);
          if(!stored.ok)try{window.webContents.send("wallet:walletconnect-status-result",{...walletConnect.status(),code:"WALLETCONNECT_REVIEW_WRITE_UNCONFIRMED"});}catch(cause){note(cause);}
          if(failed)throw firstCause;
          window.webContents.send("wallet:walletconnect-session-changed", { type: "deleted", topic: event.topic, origin: event.origin, localPermissionRevoked: Boolean(event.origin) });
        },
        onSessionRestore: session => window.webContents.send("wallet:walletconnect-session-changed", { type: "restored", topic: session.topic, origin: session.origin }),
        onRequestExpire: event => expireWalletConnectRequest(event.id, window, event.topic)
      });
      window.webContents.send("wallet:walletconnect-status-result", walletConnect.status());
    } catch (error) {
      window.webContents.send("wallet:walletconnect-status-result", { ...walletConnect.status(), code: safeCode(error) });
    }
  }
  protocolReady = true;
  for (const url of startupProtocolUrls.splice(0, 16)) await handleCallback(url);
});

app.on("window-all-closed", () => originalAdmissionExit.allClosed());

async function handleWalletConnectRequest(event) {
  const { topic, id } = event ?? {};
  let unconfirmed = null;
  try {
    if (accountChangeInProgress) throw Object.assign(new Error("The selected account is changing"), { code: 4100 });
    const account = keyAccess.status().account;
    const authorized = walletConnect.authorizeRequest(event, account);
    unconfirmed = "WALLETCONNECT_REVIEW_STORAGE_UNAVAILABLE";
    await walletConnectInbox.start(walletConnect.reviewStorage(),walletConnect.pendingRequestKeys());
    unconfirmed = null;
    // A switch can retire the old account's entire inbox while start reads.
    // Do not put its callbacks back after the original retirement has run.
    if (accountChangeInProgress || keyAccess.status().account !== account) return;
    const accepted = walletConnectInbox.accept(event, authorized, account);
    // A duplicate performs no new persistence or reply. A conflicting old
    // review's own termination retains its one original persistence outcome.
    if (accepted.duplicate) return;
    // WalletKit can restore several originals in one turn. Another request's
    // flush or an unlock notification is not this entry's own readback.
    const { entry } = accepted;
    entry.stage = "saving";
    unconfirmed = "WALLETCONNECT_REVIEW_WRITE_UNCONFIRMED";
    await walletConnectInbox.persist();
    unconfirmed = null;
    if (walletConnectInbox.get(entry.key) !== entry || entry.stage !== "saving") return;
    entry.stage = "received";
    await drainWalletConnectInbox();
  } catch (error) {
    // Unknown local storage is not a provider decision. In particular, never
    // send a second response or expose storage errors to a restored requester.
    const code = safeCode(error);
    if (unconfirmed || code === "WALLETCONNECT_REVIEW_STORAGE_CAPACITY") {
      const status = code === "WALLETCONNECT_REVIEW_STORAGE_CAPACITY" || code === "WALLETCONNECT_REVIEW_STORAGE_INVALID" ? code : unconfirmed;
      mainWindow?.webContents.send("wallet:walletconnect-status-result", { ...walletConnect.status(), code: status });
      return;
    }
    await walletConnect.respond(topic, id, { status: "error", code: Number.isInteger(error?.code) ? error.code : 4200, message: error?.message ?? "Provider request failed",data:{code:safeCode(error)} }).catch(() => { mainWindow?.webContents.send("wallet:walletconnect-status-result", { ...walletConnect.status(), code: "WALLETCONNECT_RESPONSE_UNCONFIRMED" }); });
  }
}
async function drainWalletConnectInbox() {
  if (drainingWalletConnectInbox || accountChangeInProgress || keyAccess.status().locked || keyAccess.status().authenticating) return;
  drainingWalletConnectInbox = true;
  // A new readback can complete during any await below. Inspect the bounded
  // live inbox again before releasing this drain, never retrying a busy or
  // cancelled original in the same pass (including reentrant key notices).
  const attempted = new WeakSet();
  try { for (;;) {
    if (accountChangeInProgress || keyAccess.status().locked || keyAccess.status().authenticating) break;
    const entry = walletConnectInbox.pending().find(item => item.stage === "received" && !attempted.has(item));
    if (!entry) break;
    attempted.add(entry);
    try { await keyAccess.run(async lease => {
      walletConnectInbox.assertLive(entry);
      const selected = await walletAuthority.accountStatus();
      lease.assert();
      if (selected.account !== entry.account || accountChangeInProgress) throw Object.assign(new Error("The selected account changed"), { code: 4100 });
      const authorized = walletConnect.authorizeRequest(entry.event, selected.account);
      if (authorized.origin !== entry.origin||authorized.sessionBinding!==entry.sessionBinding) throw Object.assign(new Error("WalletConnect session changed"), { code: 4100 });
      const walletConnectRead=["eth_accounts","eth_chainId","net_version"].includes(authorized.method);
      const readPermission=walletConnectRead?walletAuthority.permissions.authorizationLease(entry.origin):null;
      const assertReadCurrent=()=>{if(!walletConnectRead)return;lease.assert();readPermission.assert();const current=walletConnect.authorizeRequest(entry.event,entry.account);if(current.origin!==entry.origin||current.sessionBinding!==entry.sessionBinding)throw Object.assign(Error('WalletConnect session changed'),{code:4100});};
      const assertReadPermission=async()=>{if(!walletConnectRead)return;assertReadCurrent();if(!await walletAuthority.permissions.hasAccount(entry.origin,entry.account))throw Object.assign(Error('WalletConnect account permission is unavailable'),{code:4100});assertReadCurrent();};
      await assertReadPermission();
      const connection=PQ_CONNECTION_METHODS.includes(authorized.method)?captureWalletPQConnection({origin:authorized.origin,account:selected.account,sessionBinding:authorized.sessionBinding,requestKey:entry.key,assertCurrent:()=>{
        walletConnectInbox.assertLive(entry);
        const current=walletConnect.authorizeRequest(entry.event,entry.account);
        if(accountChangeInProgress||keyAccess.status().account!==entry.account||current.origin!==entry.origin||current.sessionBinding!==entry.sessionBinding)throw Object.assign(Error('WalletConnect session changed'),{code:4100});
      }}):null;
      // A restored login may have only milliseconds left. Its original inbox
      // deadline predates this newly prepared review, even on the same account.
      const login = authorized.method === "ynx_requestCentralBrowserSignIn" || authorized.method === "ynx_requestProductSessionV2";
      const deadline = login ? entry.expiresAt : null;
      if (login) {
        walletConnectInbox.assertLive(entry);
        if (!Number.isSafeInteger(deadline) || !Number.isFinite(new Date(deadline).getTime()))
          throw Object.assign(Error("Original login deadline unavailable"), { code: "WALLETCONNECT_RESTORED_DEADLINE_UNKNOWN" });
      }
      const response = await walletAuthority.request({ origin: authorized.origin, method: authorized.method, params: authorized.params },connection);
      await assertReadPermission();
      if (response.status === "success") { await walletConnectInbox.markDecided(entry,lease.assert);await assertReadPermission();await lease.deliver(() => { assertReadCurrent();walletConnectInbox.finish(entry.key); return walletConnect.respond(authorized.topic, authorized.jsonRpcId, response); }); return; }
      let review = response.request;
      try {
        if (login) {
          if (entry.expiresAt !== deadline || review.method !== authorized.method)
            throw Object.assign(Error("Original login review changed"), { code: "WALLETCONNECT_REQUEST_ID_CONFLICT" });
          // Renderer projection only. Keep the original authority request and
          // its embedded issuer expiry intact; the queue takes the earlier one.
          review = Object.freeze({ ...review, expiresAt: new Date(deadline).toISOString() });
        }
        walletConnectInbox.stage(entry, response.request.id);
      } catch (error) { walletAuthority.expire(response.request.id); throw error; }
      walletConnectRequests.set(response.request.id, { topic: authorized.topic, jsonRpcId: authorized.jsonRpcId, entryKey: entry.key });
      mainWindow?.webContents.send("wallet:provider-request", review);
    }, { assertCurrent: () => walletConnectInbox.assertLive(entry) }); }
    catch (error) {
      if (!walletConnectInbox.get(entry.key) || entry.stage === "review") continue;
      if (["WALLET_LOCKED", "WALLET_OPERATION_BUSY", "WALLET_OPERATION_CANCELLED"].includes(safeCode(error))) continue;
      walletConnectInbox.finish(entry.key); await terminateWalletConnectReview(entry, safeCode(error));
    }
  } } finally { drainingWalletConnectInbox = false; }
}
async function terminateWalletConnectReview(entry, code, respond = true) {
  if (entry.requestId) { walletConnectRequests.delete(entry.requestId); walletAuthority?.expire(entry.requestId); mainWindow?.webContents.send("wallet:provider-request-expired", { id: entry.requestId, code }); }
  try{await walletConnectInbox.persist();}catch{mainWindow?.webContents.send("wallet:walletconnect-status-result",{...walletConnect.status(),code:"WALLETCONNECT_REVIEW_WRITE_UNCONFIRMED"});return false;}
  if (!respond) return false;
  try { await walletConnect.respond(entry.event.topic, entry.event.id, { status: "error", code: 4100,data:{code}, message: "Wallet request ended before approval. Check the app and any existing submission before requesting again." }); return true; }
  catch { mainWindow?.webContents.send("wallet:walletconnect-status-result", { ...walletConnect.status(), code: "WALLETCONNECT_RESPONSE_UNCONFIRMED" }); return false; }
}
function expireWalletConnectRequest(jsonRpcId, window = mainWindow, topic) {
  const matches = walletConnectInbox.pending().filter(entry => entry.event.id === jsonRpcId && (!topic || entry.event.topic === topic));
  if (!topic && matches.length > 1) return Object.freeze({ jsonRpcId: String(jsonRpcId), expiredRequestIds: Object.freeze([]) });
  for (const entry of matches) { walletConnectInbox.finish(entry.key); void terminateWalletConnectReview(entry, "WALLETCONNECT_REQUEST_EXPIRED"); }
  const expired = matches.map(entry => entry.requestId).filter(Boolean);
  return Object.freeze({ jsonRpcId: String(jsonRpcId), expiredRequestIds: Object.freeze(expired) });
}
async function sanitizeProposal(proposal) {
  if (accountChangeInProgress) throw Object.assign(new Error("The selected account is changing"), { code: "ACCOUNT_CHANGED" });
  const metadata = proposal?.params?.proposer?.metadata ?? {};
  const namespace = walletConnect.proposalPermissions(proposal.id);
  const selected = await walletAuthority.accountStatus();
  if (accountChangeInProgress) throw Object.assign(new Error("The selected account is changing"), { code: "ACCOUNT_CHANGED" });
  const permissions = { chains: boundedArray(namespace.chains), methods: boundedArray(namespace.methods), events: boundedArray(namespace.events) };
  walletConnectProposalAccounts.set(String(proposal.id), selected.account);
  return { verification:proposal.verifyContext?.verified?.validation??"UNKNOWN",id: String(proposal.id), account: selected.account, name: boundedText(metadata.name, "Unknown DApp"), url: boundedText(metadata.url, null), expiresAt: new Date(walletConnect.proposalReviewDeadline(proposal.id)).toISOString(), requested: permissions, permissions, methods: permissions.methods };
}
function rejectProviderRequest(id) { walletAuthority.reject(id); }
function protocolActivationFingerprint(value) {
  const text = typeof value === "string" ? value : "";
  let route = { scheme: null, host: null, pathname: null, queryKeys: [], hasHash: false };
  try { const url = new URL(text); route = { scheme: url.protocol, host: url.hostname, pathname: url.pathname, queryKeys: [...url.searchParams.keys()], hasHash: Boolean(url.hash) }; } catch {}
  return Object.freeze({ bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex"), ...route });
}
async function safeIPC(action, displayOptions) {
  try { return { ok: true, value: await action() }; }
  catch (error) {
    // Observe only private metadata failure DATA, before normal IPC projection.
    // Never change the original error/outcome if diagnostics are unavailable.
    try { recordRPCMetadataFailure(error, path.join(app.getPath('userData'), 'wallet-rpc-metadata-failures-v1.jsonl')); } catch {}
    try { recordWalletTransactionPolicyFailure(error, path.join(app.getPath('userData'), 'wallet-transaction-policy-failures-v1.jsonl')); } catch {}
    const storageStage = error?.data?.storageStage;
    // Only the existing preparation route opts in. Require the exact native
    // refusal shape, not merely matching display text or a projected code.
    // RPC responses carry extra provenance data and cannot acquire this tag.
    const localRefusal = displayOptions?.localTransferPreparation === true &&
      error?.data?.code === "INSUFFICIENT_FUNDS" &&
      Object.keys(error.data).length === 1 &&
      !("rpcResponse" in error.data) && !("transactionHash" in error.data) && !("outcomeUnknown" in error.data) &&
      !error.outcomeUnknown && error.transactionHash == null &&
      ((error.code === -32000 && [
        "Insufficient YNXT for this amount. Add Testnet funds before sending.",
        "Insufficient YNXT to cover the amount and network fee"
      ].includes(error.message)) ||
       (error.code === 4900 && error.message === "Insufficient YNXT to cover this transaction and its maximum network fee"));
    const localPolicyRefusal = displayOptions?.localPQPolicyPreparation === true &&
      error?.code === 'AUTH_WALLET_TRANSACTION_POLICY_NOT_SUPPLIED' &&
      error?.message === 'AUTH_WALLET_TRANSACTION_POLICY_NOT_SUPPLIED' &&
      Object.hasOwn(error, 'policySourceObservation') && !error.outcomeUnknown &&
      !error?.data?.outcomeUnknown && error.transactionHash == null && error?.data?.transactionHash == null;
    return { ok: false, error: {
      code: safeCode(error), message: error?.message ?? "Wallet request failed",
      ...(typeof storageStage === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(storageStage) ? { storageStage } : {}),
      ...(error?.data?.outcomeUnknown ? { outcomeUnknown: true, transactionHash: error.data.transactionHash ?? null } : {}),
      ...(localRefusal ? { displayOrigin: "LOCAL_TRANSFER_PREPARATION" } : {}),
      ...(localPolicyRefusal ? { displayOrigin: "LOCAL_PQ_POLICY_PREPARATION", policyFailure: projectWalletPolicyFailure(error.policySourceObservation) } : {})
    } };
  }
}
function safeCode(error) { return error?.data?.code ?? error?.code ?? "WALLET_REQUEST_FAILED"; }
function safeErrorClass(error) { return typeof error?.name === "string" && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name) ? error.name : "Error"; }
function safeFailureCategory(error) {
  const message = typeof error?.message === "string" ? error.message : "";
  if (/decrypt|ciphertext|safeStorage/i.test(message)) return "OS_SECRET_DECRYPT_FAILED";
  if (/expir|issued.*time|time.*window/i.test(message)) return "AUTHORIZATION_TIME_INVALID";
  if (/secret|private key|signing key/i.test(message)) return "WALLET_SECRET_INVALID";
  return "SIGNING_RUNTIME_ERROR";
}
function boundedText(value, fallback) { return typeof value === "string" && value.length <= 512 ? value : fallback; }
function boundedArray(value) { return Array.isArray(value) && value.length <= 64 ? value.filter(item => typeof item === "string" && item.length <= 128) : []; }

