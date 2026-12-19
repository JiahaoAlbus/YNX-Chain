import {recoveryChoices} from "./src/i18n/recoveryChoices";
import {recoveryScope} from "./src/i18n/recoveryScope";
import {canOfferInstallationRequest,explainDeviceCheck,explainInstallation} from "./src/i18n/approvalReadiness";
import {applicationId as walletApplicationId,nativeApplicationVersion,nativeBuildVersion} from "expo-application";
import { createContext, useContext, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { NativeModules, AccessibilityInfo, ActivityIndicator, Alert, AppState, Image, Keyboard, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { getRandomBytesAsync } from "expo-crypto";
import { allowScreenCaptureAsync, preventScreenCaptureAsync } from "expo-screen-capture";
import { StatusBar } from "expo-status-bar";
import {labReviewCopy} from "./src/i18n/labReviewCopy";
import {EntryArtwork} from "./src/ui/WalletArtwork";
import {ActionTouch, PageIn, ReduceMotion} from "./src/ui/WalletMotion";
import { Wallet, UserRound, LayoutGrid, ArrowUpRight, Check, ChevronDown, Copy, Fingerprint, History, KeyRound, Languages, Lock, Plus, QrCode, ShieldCheck, Sparkles, Trash2, X,
  ChevronRight, RefreshCw, Image as PhotoIcon, ReceiptText, ListChecks, ScanLine, Download, Link2, PenLine, Settings2, FileClock, Info, ArrowDownToLine } from "lucide-react-native";
import QRCodeView from "react-native-qrcode-svg";
import {pickReceivingCode,receivePNGAvailable,saveReceivePNG} from "./modules/ynx-receive-png";
import {LocalCodeSelection,reviewLocalDraft,type LocalCode} from "./src/state/localDraft";
import {LabObservations,LabReadWindow} from "./src/chain/isolatedAccount";
import {admitIsolatedLab,phoneLabNotice} from "./src/chain/isolatedLabAdmission";
import {ISOLATED_PREVIEW_MS,IsolatedTransferPreview,type IsolatedDraft,type IsolatedPreviewState} from "./src/state/isolatedTransferPreview";
import {labCopy,labFreshness} from "./src/i18n/ledgerLabCopy";
import {draftCopy} from "./src/i18n/localDraftCopy";
import {isolatedLabCopy} from "./src/i18n/isolatedLabCopy";
import {readPQNativeHostStatus,querySelectedOriginal,reviewSelectedTransfer,selectedTransferNetwork,type SignedTransferView,type OriginalObservation} from "./native/selected-original-host/runtime";
import {exportReceivePNG} from "./src/state/receivePNG";
import {receivePNGCopy} from "./src/i18n/receivePNGCopy";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import {
  evmAddressFromYNX, walletIdentity, ynxAddressFromEVM,
} from "@ynx-chain/wallet-auth";
import { GatewaySecurityReviewProvider, SecurityReviewController, type ReviewSnapshot } from "./src/ai/securityReview";
import { NativeChainClient, loadNativeChainState, isNativeReadCancelled, nativeChainClientForStoredOrigin, type NativeChainState } from "./src/chain/nativeTransfer";
import { walletDashboardCopy } from "./src/i18n/dashboardCopy";
import { walletAppFlowCopy } from "./src/i18n/appFlowCopy";
import { networkRecoveryCopy } from "./src/i18n/networkRecoveryCopy";
import { nativePreparationPresentation } from "./src/state/nativePreparationPresentation";
import { NativeTransferOutbox, type NativePreparationReview, type NativeTransferOutboxEntry, type NativeTransferHistoryRecord } from "./src/chain/nativeTransferOutbox";
import { WalletPayInvoiceClient, type WalletPayInvoice } from "./src/chain/walletPayInvoice";
import { WalletScanner } from "./src/state/WalletScanner";
import { WalletScanSession } from "./src/state/walletScanSession";
import type { WalletScanResult } from "./src/state/walletScan";
import { WalletConnectButton, walletConnectRuntime, localWalletConnectPermissions } from "./src/walletConnect/WalletConnectModal";
import type { LocalReviewOutcome } from "./src/walletConnect/pendingReviewRecovery";
import type { LocalGrant } from "./src/walletConnect/securityStore";
import {localDAppCopy,localDAppPermissionView} from "./src/state/localDAppPermissionView";
import {originalQueryNotice,originalQueryNoticeCopy,accountAuditCopy,accountAuditActionCopy,type OriginalQueryNotice} from "./src/state/accountRecordPresentation";
import {readSavedNativeTransferDetails,savedNativeTransferCopy,savedNativeTransferPhase,type SavedNativeTransferDetails} from "./src/state/savedNativeTransferDetails";
import { walletConnectPermissionLabel } from "./src/walletConnect/permissionPresentation";
import { walletConnectAddressOnlyCopy } from "./src/walletConnect/addressOnlyPresentation";
import { offerWalletConnectDeepLink } from "./src/walletConnect/inbox";
import { WalletPayFlow, type WalletPayReceipt } from "./src/state/walletPayFlow";
import { readWalletPayLocalRecords } from "./src/state/walletPayLocalRecovery";
import { walletPayLocalRecoveryCopy } from "./src/state/walletPayLocalRecoveryCopy";
import type { WalletPayReview } from "./src/state/walletPayReview";
import { ModalActionGate } from "./src/state/modalActionGate";
import { WalletSignedPayFlow, type SignedPayRecovery } from "./src/state/walletSignedPayFlow";
import type { WalletSignedPayIntegration } from "./src/state/walletSignedPayIntegration";
import type { WalletSignedPayReceipt } from "./src/state/walletSignedPaySettlement";
import { verifyWalletPayQuote } from "./src/chain/walletPayQuote";
import { assertSignedPaySessionBinding, assertSignedPayExpectedPayer, type WalletPayAuthorityLease } from "./src/security/prepareSignedPayTransfer";
import { canonicalJSON, parseProductSession, type ProductSessionV2 } from "@ynx-chain/wallet-auth";
import { createPaymentURI, PaymentRequestError } from "./src/chain/paymentRequest";
import { PaymentRecipientInput, type PaymentRecipientInputAttempt } from "./src/state/paymentRecipientInput";
import { FaucetFlow, faucetStatusCopy, productionFaucetConfiguration, type FaucetAction } from "./src/state/faucetFlow";
import { faucetRecoveryCopy } from "./src/i18n/faucetRecoveryCopy";
import { EvmSimulationClient, type EvmSimulationResult } from "./src/chain/evmSimulation";
import { NativeContractClient, NativeContractError, bftNativeReadMethods, type NativeContractArtifact, type NativeContractRead, type BFTNativeContract, type BFTNativeContractRead } from "./src/chain/nativeContract";
import { buildWalletControlView, type CapitalReview } from "./src/control/controlSurface";
import { controlCopy } from "./src/control/controlCopy";
import { formatDateTime, formatYNXT, isRTL, loadLocale, localizeError, localizeProductSessionError, saveLocale, SUPPORTED_LOCALES, translate, walletAccessibilitySummary, walletCopy, walletDetailError, type WalletLocale } from "./src/i18n/i18n";
import { AuthorizationAuditStore, type AuthorizationAuditRecord } from "./src/protocol/authorizationAudit";
import { ProductSessionController, type ProductSessionReview, type MobileProductSessionRequest } from "./src/protocol/productSessionController";
import { ApplicationActionController, type ApplicationActionReview } from "./src/protocol/applicationActionController";
import { CardApplicationApprovalController, type CardApplicationApprovalReview } from "./src/protocol/cardApplicationApprovalController";
import { FinanceOrderApprovalController, type FinanceOrderApprovalReview } from "./src/protocol/financeOrderApprovalController";
import { scopeExplanation } from "./src/i18n/scopeCopy";
import { finiteServiceReview } from "./src/i18n/finiteServiceCopy";
import { authorizationCopy } from "./src/i18n/authorizationCopy";
import { applicationActionCopy } from "./src/i18n/applicationActionCopy";
import { cardApprovalCopy, cardApprovalLimitYNXT } from "./src/i18n/cardApprovalCopy";
import { financeOrderApprovalCopy } from "./src/i18n/financeOrderApprovalCopy";
import { WalletSessionInventoryClient, WalletSessionRevocationUnknown, type SessionInventoryItem, type WalletSessionInventory } from "./src/protocol/sessionInventory";
import { BiometricProtectionRequired, prepareProtectedWallet, readProtectionStatus, type BiometricProtectionStatus } from "./src/security/biometricProtection";
import { createMobileMnemonic, type MnemonicAccountMaterial, type MnemonicWordCount } from "./src/security/mnemonicAccount";
import { MnemonicAccountModal } from "./src/state/MnemonicAccountModal";
import { setupCopy } from "./src/i18n/setupCopy";
import { assertStrongBiometrics, authorizeLocalKeyUse, openAndroidBiometricSettings } from "./src/security/localAuthorization";
import {setPromptLocale} from "./src/security/localPrompt";
import { createProductSessionKeyAccess } from "./src/security/productSessionKeyAccess";
import { prepareNativeTransfer } from "./src/security/prepareNativeTransfer";
import { PendingRemovalRetryController } from "./src/security/pendingRemovalRetry";
import { pendingRemovalCopy } from "./src/i18n/pendingRemovalCopy";
import { CorruptWalletResetController } from "./src/security/corruptWalletReset";
import { RECOVERY_DISPLAY_MS, WalletOperationLifecycle, type WalletOperationLease } from "./src/security/operationLifecycle";
import { copyPublicValueWithExpiry } from "./src/security/clipboardPrivacy";
import { initialLockState, reduceLockState } from "./src/state/lockState";
import { needsOfflineKeyRecovery, reviewRecoveryKey } from "./src/state/recoveryReview";
import { assertSecureStorageAvailable, platformSecureStorage, platformStorageHealth } from "./src/storage/secureStorage";
import { type WalletAccount, type WalletManifest, type WalletRecoveryMaterial, WalletRepository } from "./src/storage/walletRepository";
import { COLORS, HIGH_CONTRAST_LIGHT } from "./src/theme";
import { UI_SIZES, appearanceCopy, loadUISize, saveUISize, textSizeScale, type UISize } from "./src/theme/appearance";

let ACTIVE_COLORS=COLORS;
let styles=createStyles();
let MODAL_ANIMATION:"none"|"slide"="slide";
let ACCESSIBILITY_SUMMARY="System contrast · standard motion · Klein blue and white appearance";

// Substitute the product name only in static UI strings. Never rewrite an
// account label, network, receipt, request, or any other user-supplied value.
function yankTitle(copy:string){return copy.replaceAll("YNX Wallet","Yank").replace(/\bWallet\b/g,"Yank")}

const WalletOperationsContext=createContext<WalletOperationLifecycle|null>(null);
const WalletLocaleContext=createContext<WalletLocale>("en");
const WalletRecoveryContext=createContext<()=>void>(()=>{});
const WalletSignedPayIntegrationContext=createContext<WalletSignedPayIntegration|null>(null);
const EMPTY_WALLET_ACCOUNTS:readonly WalletAccount[]=[];
const protectionCopyKeys = {
  "hardware-unavailable":["unsupportedTitle","unsupportedBody"],
  "enrollment-required":["enrollTitle","enrollBody"],
  "strong-enrollment-required":["weakTitle","weakBody"],
  "temporarily-unavailable":["unavailableTitle","unavailableBody"],
  checking:["checkingTitle","checkingBody"],
  ready:["readyTitle","readyBody"],
} as const satisfies Record<BiometricProtectionStatus,readonly [string,string]>;
type SetupBinding=Readonly<{generation:number;account:string|null;deadline:number}>;
type PendingAccountBackup=Readonly<{kind:"mnemonic";material:MnemonicAccountMaterial;label:string;binding:SetupBinding}>|Readonly<{kind:"private-key";secretHex:string;label:string}>;
function assertSetupBinding(operations:WalletOperationLifecycle,binding:SetupBinding|null):asserts binding is SetupBinding{if(!binding)throw new Error("Wallet setup is no longer current");operations.assert(binding.generation,binding.account,false,binding.deadline);}

function useWalletOperations(){const value=useContext(WalletOperationsContext);if(!value)throw new Error("Wallet operation lifecycle is unavailable");return value}
function useOperationScope(visible=true,account?:string){const operations=useWalletOperations(),scope=useMemo(()=>operations.scope(),[operations]);useEffect(()=>operations.subscribe(()=>scope.cancel()),[operations,scope]);useEffect(()=>{if(!visible)scope.cancel();return()=>scope.cancel()},[scope,visible,account]);return scope}
function useModalActionGate(account:string){const gate=useMemo(()=>new ModalActionGate(),[account]);useEffect(()=>{gate.open();return()=>gate.close()},[gate]);return gate}
const repository=new WalletRepository(platformSecureStorage);
const nativeOutbox=new NativeTransferOutbox(platformSecureStorage);
const walletPayFlow=new WalletPayFlow(platformSecureStorage,nativeOutbox,new WalletPayInvoiceClient());
const walletSignedPayFlow=new WalletSignedPayFlow(platformSecureStorage,nativeOutbox,walletPayFlow);
const authorizationAudit=new AuthorizationAuditStore(platformSecureStorage);
function chainClient(){const runtime=(globalThis as any).__YNX_WALLET_CHAIN_RUNTIME__ as {baseURL?:string;evmRpcURL?:string}|undefined;return new NativeChainClient(runtime?.baseURL)}
function storedChainClient(origin:string){const runtime=(globalThis as any).__YNX_WALLET_CHAIN_RUNTIME__ as {baseURL?:string;evmRpcURL?:string}|undefined;return nativeChainClientForStoredOrigin(origin,runtime?.baseURL)}
function evmSimulationClient(){const runtime=(globalThis as any).__YNX_WALLET_CHAIN_RUNTIME__ as {baseURL?:string;evmRpcURL?:string}|undefined;return new EvmSimulationClient(runtime?.evmRpcURL??runtime?.baseURL)}
function walletSessionInventoryClient(){return new WalletSessionInventoryClient({fetch:(input,init)=>fetch(input,init),randomBytes:getRandomBytesAsync,authorize:authorizeLocalKeyUse,accountSecret:(account,assertCurrent)=>repository.accountSecret(account,assertCurrent,{allowLegacyMigration:true})})}

export default function App(){return <WalletRoot payIntegration={null}/>}
/** Protected issuer composition only. Native/Expo launch props, QR and globals
 * cannot inject policy or service functions. A supplies this factory's input
 * only after its real registered canonical adapter is ready. */
export function createProtectedPayWalletApp(integration:WalletSignedPayIntegration){
  const captured=Object.freeze({...integration});
  return function ProtectedPayWalletApp(){return <WalletRoot payIntegration={captured}/>};
}
function WalletRoot({payIntegration}:{payIntegration:WalletSignedPayIntegration|null}){
  return <WalletSignedPayIntegrationContext.Provider value={payIntegration}><SafeAreaProvider><WalletApp/></SafeAreaProvider></WalletSignedPayIntegrationContext.Provider>;
}

const accountSavedNotice=Symbol("account-saved");
const setupInterrupted=Symbol("setup-interrupted");
const observerQA=walletApplicationId==="com.ynxweb4.wallet.observer";
// Custody commissioning must never fall back to the legacy sending or
// approval routes. The actual enrollment and local original picker stay live.
// A lab update with a mismatched JS bundle must still stay out of the
// sending routes. Only the matched build can request a ledger observation.
const custodyLab=Platform.OS==="android"&&walletApplicationId==="com.ynxweb4.wallet"&&
  nativeApplicationVersion?.endsWith("-testnet-preview-custody-lab")===true;
const deviceLab=Platform.OS==="android"&&walletApplicationId==="com.ynxweb4.wallet"&&
  (nativeApplicationVersion?.endsWith("-testnet-preview-device-lab")===true||NativeModules.YNXIsolatedLedger?.buildType==="deviceLab");
const isolatedLab=custodyLab||deviceLab;
const readIsolatedLabMode=()=>admitIsolatedLab({platform:Platform.OS,applicationId:walletApplicationId,
  versionName:nativeApplicationVersion,versionCode:nativeBuildVersion,
  buildType:NativeModules.YNXIsolatedLedger?.buildType,transport:NativeModules.YNXIsolatedLedger?.transport});
const custodyPreview=Platform.OS==="android"&&walletApplicationId==="com.ynxweb4.wallet"&&
  (isolatedLab||nativeApplicationVersion==null||nativeApplicationVersion.endsWith("-testnet-preview-custody"));
const registeredNetwork=()=>custodyPreview&&!isolatedLab&&nativeApplicationVersion!=null?selectedTransferNetwork():null;
const offlineQA=observerQA||custodyPreview||walletApplicationId==="com.ynxweb4.wallet.offline";
function WalletApp(){
  const [reducedMotion,setReducedMotion]=useState(true);
  const [highContrast,setHighContrast]=useState(false);
  ACTIVE_COLORS=highContrast?HIGH_CONTRAST_LIGHT:COLORS;
  const [uiSize,setUISize]=useState<UISize>("standard");
  const [appearanceBusy,setAppearanceBusy]=useState(false);
  const appearanceWrite=useRef(false),appearanceRevision=useRef(0);
  const {fontScale}=useWindowDimensions();
  styles=createStyles(textSizeScale(uiSize),fontScale);
  useEffect(()=>{let current=true;const revision=appearanceRevision.current;void loadUISize(platformSecureStorage).then(size=>{if(current&&revision===appearanceRevision.current&&!platformStorageHealth.requiresRestart)setUISize(size)}).catch(()=>{});return()=>{current=false}},[]);
  const selectUISize=async(next:UISize)=>{if(appearanceWrite.current||platformStorageHealth.requiresRestart)return;appearanceWrite.current=true;appearanceRevision.current++;setAppearanceBusy(true);try{await saveUISize(platformSecureStorage,next);if(!platformStorageHealth.requiresRestart)setUISize(next)}catch(caught){if(!platformStorageHealth.requiresRestart)setError(localizeError(locale,caught))}finally{appearanceWrite.current=false;setAppearanceBusy(false)}};
  MODAL_ANIMATION=reducedMotion?"none":"slide";
  ACCESSIBILITY_SUMMARY=`${highContrast?"High":"System"} contrast · ${reducedMotion?"reduced":"standard"} motion · Klein blue and white appearance`;
  const [manifest,setManifest]=useState<WalletManifest|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState<string|null>(null);
  const [storageRestartRequired,setStorageRestartRequired]=useState(()=>platformStorageHealth.requiresRestart);
  const setupOpen=useRef(false);
  const [notice,setNotice]=useState<string|typeof accountSavedNotice|typeof setupInterrupted|null>(null);
  const [lockState,dispatchLock]=useReducer(reduceLockState,undefined,initialLockState);
  const [setup,setSetup]=useState<"closed"|"create"|"import"|"recover">("closed");
  const [pendingRecovery,setPendingRecovery]=useState<PendingAccountBackup|null>(null);
  const [setupBinding,setSetupBinding]=useState<SetupBinding|null>(null);
  const setupStarting=useRef(false),setupAttempt=useRef(0);
  const [authorization,setAuthorization]=useState<ProductSessionReview|null>(null);
  const [applicationAction,setApplicationAction]=useState<ApplicationActionReview|null>(null);
  const [cardApproval,setCardApproval]=useState<CardApplicationApprovalReview|null>(null);
  const [financeOrderApproval,setFinanceOrderApproval]=useState<FinanceOrderApprovalReview|null>(null);
  const [authorizationError,setAuthorizationError]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [locale,setLocale]=useState<WalletLocale>("en");
  useEffect(()=>{setPromptLocale(locale)},[locale]);
  const [settings,setSettings]=useState(false);
  const [protectionIntent,setProtectionIntent]=useState<{mode:"create"|"import"|"recover";wordCount?:MnemonicWordCount;reason:BiometricProtectionStatus;error?:string}|null>(null);
  const [privacyAttempt,setPrivacyAttempt]=useState(0);
  const [privacyState,setPrivacyState]=useState<{ready:boolean;error:string|null}>({ready:false,error:null});
  const selected=useMemo(()=>manifest?.accounts.find((item)=>item.account===manifest.selectedAccountId)??null,[manifest]);
  const selectedRef=useRef<WalletAccount|null>(null);selectedRef.current=selected;
  const manifestRef=useRef(manifest);manifestRef.current=manifest;
  const operations=useMemo(()=>new WalletOperationLifecycle(),[]),rootScope=useMemo(()=>operations.scope(),[operations]);
  const corruptReset=useMemo(()=>new CorruptWalletResetController(repository,operations,()=>authorizeLocalKeyUse("wallet-reset")),[operations]);
  const pendingRemovalRetry=useMemo(()=>new PendingRemovalRetryController<WalletManifest>(rootScope,repository,()=>authorizeLocalKeyUse("pending-removal-retry")),[rootScope]);
  useEffect(()=>{const unsubscribe=operations.subscribe(()=>pendingRemovalRetry.cancel());return()=>{unsubscribe();pendingRemovalRetry.cancel()}},[operations,pendingRemovalRetry]);
  const loadRevision=useRef(0);
  useEffect(()=>operations.subscribe(()=>rootScope.cancel()),[operations,rootScope]);
  useEffect(()=>operations.subscribe(()=>{setupAttempt.current++;setupStarting.current=false;setPendingRecovery(null);setSetupBinding(null);setSetup("closed");setBusy(false)}),[operations]);
  useEffect(()=>{const unsubscribe=operations.subscribe(()=>corruptReset.cancel());return()=>{unsubscribe();corruptReset.cancel()}},[operations,corruptReset]);
  setupOpen.current=setup!=="closed"&&Boolean(setupBinding||pendingRecovery);
  const readyRef=useRef(false);readyRef.current=!loading&&manifest!==null&&!storageRestartRequired&&!platformStorageHealth.requiresRestart&&AppState.currentState==="active";
  const queuedLink=useRef<string|null>(null),initialLinkRead=useRef(false);
  const linkIntake=useRef(false),linkRevision=useRef(0);
  const productSessions=useMemo(()=>new ProductSessionController({platform:Platform.OS==="ios"?"ios":"android",storage:platformSecureStorage,selectedAccount:()=>selectedRef.current,withAccountSecret:createProductSessionKeyAccess({operations,repository,checkBiometrics:assertStrongBiometrics,authorizeLegacyMigration:()=>authorizeLocalKeyUse("wallet-authorization")}),openURL:(url)=>Linking.openURL(url),audit:(review,action,at)=>authorizationAudit.appendProductSession(review,{action,account:review.account.account,at:at.toISOString()})}),[operations]);
  const applicationActions=useMemo(()=>new ApplicationActionController({platform:Platform.OS==="ios"?"ios":"android",storage:platformSecureStorage,selectedAccount:()=>selectedRef.current,withAccountSecret:createProductSessionKeyAccess({operations,repository,checkBiometrics:assertStrongBiometrics,authorizeLegacyMigration:()=>authorizeLocalKeyUse("wallet-authorization")}),openURL:(url)=>Linking.openURL(url)}),[operations]);
  const cardApprovals=useMemo(()=>new CardApplicationApprovalController({platform:Platform.OS==="ios"?"ios":"android",storage:platformSecureStorage,selectedAccount:()=>selectedRef.current,withAccountSecret:createProductSessionKeyAccess({operations,repository,checkBiometrics:assertStrongBiometrics,authorizeLegacyMigration:()=>authorizeLocalKeyUse("wallet-authorization")}),openURL:(url)=>Linking.openURL(url)}),[operations]);
  const financeOrderApprovals=useMemo(()=>new FinanceOrderApprovalController({storage:platformSecureStorage,selectedAccount:()=>selectedRef.current,withAccountSecret:createProductSessionKeyAccess({operations,repository,checkBiometrics:assertStrongBiometrics,authorizeLegacyMigration:()=>authorizeLocalKeyUse("wallet-authorization")}),currentTime:(assertCurrent)=>walletSessionInventoryClient().currentTime(assertCurrent),openURL:(url)=>Linking.openURL(url)}),[operations]);
  const cancelAuthorization=useCallback(()=>{++linkRevision.current;linkIntake.current=false;productSessions.cancel();applicationActions.cancel();cardApprovals.cancel();financeOrderApprovals.cancel();setAuthorization(null);setApplicationAction(null);setCardApproval(null);setFinanceOrderApproval(null)},[productSessions,applicationActions,cardApprovals,financeOrderApprovals]);
  // The system picker can lock Wallet. Only a public recipient can outlive
  // the Dashboard. Never carry approval, an amount or an action across lock.
  const codeReader=useMemo(()=>new LocalCodeSelection(),[]);
  const codeTicket=useRef<object|null>(null);
  const [code,setCode]=useState<LocalCode|"failed"|"reading"|null>(null);
  const clearCode=useCallback(()=>{codeReader.cancel();codeTicket.current=null;setCode(null)},[codeReader]);
  useEffect(()=>()=>{codeTicket.current=null;codeReader.cancel()},[codeReader]);
  const pickCode=async()=>{
    if(!offlineQA||!selected||!operations.isUnlocked()||!readyRef.current||codeTicket.current)return;
    const account=selected.account,ticket={};
    const current=()=>codeTicket.current===ticket&&selectedRef.current?.account===account&&!platformStorageHealth.requiresRestart;
    codeTicket.current=ticket;setCode("reading");
    try{const result=await codeReader.select(account,pickReceivingCode);if(current())setCode(result)}
    catch{if(current())setCode("failed")}
    finally{if(codeTicket.current===ticket)codeTicket.current=null}
  };
  const takeCode=(selection:LocalCode)=>{
    if(!readyRef.current||!operations.isUnlocked()||codeTicket.current||
        selectedRef.current?.account!==selection.account||platformStorageHealth.requiresRestart)return null;
    const to=codeReader.take(selectedRef.current.account,selection);
    if(to!==null)clearCode();
    return to;
  };
  const lock=()=>{clearCode();if(selected)walletConnectRuntime.pauseForLock(evmAddressFromYNX(selected.account));operations.lock();rootScope.cancel();cancelAuthorization();setupAttempt.current++;setupStarting.current=false;setPendingRecovery(null);setSetupBinding(null);setSetup("closed");setBusy(false);dispatchLock({type:"lock",reason:"user"})};
  useEffect(()=>{if(offlineQA||!selected||!lockState.locked||storageRestartRequired||platformStorageHealth.requiresRestart)return;walletConnectRuntime.pauseForLock(evmAddressFromYNX(selected.account));void walletConnectRuntime.restore().catch(()=>{});},[selected?.account,lockState.locked,storageRestartRequired]);
  const updateManifest=useCallback((next:WalletManifest,preserveUnchangedReload=false)=>{if(!preserveUnchangedReload||JSON.stringify(next)!==JSON.stringify(manifestRef.current)){clearCode();void walletConnectRuntime.rejectPendingForLock().catch(()=>{})}operations.invalidate();operations.setAccount(next.selectedAccountId);selectedRef.current=next.accounts.find(item=>item.account===next.selectedAccountId)??null;cancelAuthorization();setManifest(next)},[operations,cancelAuthorization,clearCode]);

  useEffect(()=>platformStorageHealth.subscribe(()=>{
    // Cancel scopes immediately, before React renders the restart page. Keep
    // the durable account/outbox records; an interrupted send can be unknown.
    ++loadRevision.current;readyRef.current=false;queuedLink.current=null;
    void walletConnectRuntime.rejectPendingForLock().catch(()=>{});operations.lock();rootScope.cancel();corruptReset.cancel();cancelAuthorization();
    setupAttempt.current++;setupStarting.current=false;setPendingRecovery(null);setSetupBinding(null);setSetup("closed");setSettings(false);setBusy(false);
    setNotice(null);setLoading(false);setStorageRestartRequired(true);
    dispatchLock({type:"lock",reason:"user"});
  }),[operations,rootScope,corruptReset,cancelAuthorization]);

  const load=useCallback(async()=>{
    if(platformStorageHealth.requiresRestart)return false;
    const revision=++loadRevision.current,generation=operations.capture();readyRef.current=false;setLoading(true);setError(null);
    try{await assertSecureStorageAvailable();if(revision!==loadRevision.current||generation!==operations.capture())return false;const [result,savedLocale]=await Promise.all([repository.load(),loadLocale(platformSecureStorage)]);if(revision!==loadRevision.current||generation!==operations.capture()||platformStorageHealth.requiresRestart)return false;setLocale(savedLocale);updateManifest(result.manifest,JSON.stringify(result.manifest)===JSON.stringify(manifestRef.current));return true;}
    catch(caught){if(revision===loadRevision.current&&generation===operations.capture())setError(localizeError(locale,caught));}
    finally{if(revision===loadRevision.current)setLoading(false)}
    return false;
  },[locale,updateManifest,operations]);

  const loadHandler=useRef(load);loadHandler.current=load;
  const handleLink=useCallback((url:string)=>{
    if(platformStorageHealth.requiresRestart)return;
    if(!readyRef.current||AppState.currentState!=="active"){queuedLink.current=url;return}
    if(linkIntake.current||productSessions.current||applicationActions.current||cardApprovals.current||financeOrderApprovals.current){setAuthorizationError(localizeError(locale,new Error("Finish or reject the current Wallet request before opening another")));return}
    let actionRoute=false,cardRoute=false,financeRoute=false,walletConnectRoute=false;
    try{const target=new URL(url);actionRoute=target.protocol==="ynxwallet:"&&target.hostname==="application-action";cardRoute=target.protocol==="ynxwallet:"&&target.hostname==="card-application-approval";financeRoute=target.protocol==="ynxwallet:"&&target.hostname==="finance-order-approval";walletConnectRoute=target.protocol==="ynxwallet:"&&target.hostname==="wc"}catch{}
    if(walletConnectRoute){offerWalletConnectDeepLink(url);return}
    const revision=++linkRevision.current;linkIntake.current=true;
    const pending=financeRoute?financeOrderApprovals.receive(url).then(review=>{if(revision===linkRevision.current&&financeOrderApprovals.current?.id===review.id){setFinanceOrderApproval(review);setAuthorizationError(null)}}):cardRoute?cardApprovals.receive(url).then(review=>{if(revision===linkRevision.current&&cardApprovals.current?.id===review.id){setCardApproval(review);setAuthorizationError(null)}}):actionRoute?applicationActions.receive(url).then(review=>{if(revision===linkRevision.current&&applicationActions.current?.id===review.id){setApplicationAction(review);setAuthorizationError(null)}}):productSessions.receive(url).then(review=>{if(revision===linkRevision.current&&productSessions.current?.id===review.id){setAuthorization(review);setAuthorizationError(null)}});
    void pending.catch(caught=>{if(revision===linkRevision.current)setAuthorizationError(localizeError(locale,caught))}).finally(()=>{if(revision===linkRevision.current)linkIntake.current=false});
  },[locale,productSessions,applicationActions,cardApprovals,financeOrderApprovals]);

  useEffect(()=>{void load()},[load]);
  useEffect(()=>{if(offlineQA)return;if(!initialLinkRead.current){initialLinkRead.current=true;void Linking.getInitialURL().then((url)=>{if(url)handleLink(url)})}const sub=Linking.addEventListener("url",({url})=>handleLink(url));return()=>sub.remove()},[handleLink]);
  useEffect(()=>{if(!storageRestartRequired&&!loading&&manifest&&queuedLink.current){const url=queuedLink.current;queuedLink.current=null;handleLink(url)}},[storageRestartRequired,loading,manifest,handleLink]);
  useEffect(()=>{
    operations.setAppState(AppState.currentState);
    let reloadOnActive=AppState.currentState==="background";
    const sub=AppState.addEventListener("change",(next)=>{
      operations.setAppState(next);
      if(next==="background"){
        if(setupOpen.current)setNotice(setupInterrupted);
        if(selectedRef.current)walletConnectRuntime.pauseForLock(evmAddressFromYNX(selectedRef.current.account));
        reloadOnActive=true;rootScope.cancel();dispatchLock({type:"lock",reason:"background"});cancelAuthorization();
        setupAttempt.current++;setupStarting.current=false;setPendingRecovery(null);setSetupBinding(null);setSetup("closed");setBusy(false);
      }else if(next==="active"&&reloadOnActive){
        reloadOnActive=false;
        setProtectionIntent(intent=>intent?{...intent,reason:"checking",error:undefined}:null);
        void loadHandler.current();
        // Offline QA has no INTERNET permission. Starting the relay here crashes
        // the process in Android's DNS lookup before JS can handle a rejection.
        if(!offlineQA)void walletConnectRuntime.restore().catch(()=>{});
      }
    });
    return()=>{if(selectedRef.current)walletConnectRuntime.pauseForLock(evmAddressFromYNX(selectedRef.current.account));operations.lock();rootScope.cancel();sub.remove()};
  },[cancelAuthorization,operations,rootScope]);

  // Recheck only availability after foreground storage reload. Never recreate a
  // cancelled setup lease or generate recovery material on a Settings return.
  useEffect(()=>{
    if(protectionIntent?.reason!=="checking"||loading||!manifest||storageRestartRequired||AppState.currentState!=="active")return;
    let current=true;
    void readProtectionStatus(assertStrongBiometrics).then(reason=>{
      if(current&&AppState.currentState==="active")setProtectionIntent(intent=>intent===protectionIntent?{...intent,reason}:intent);
    });
    return()=>{current=false};
  },[protectionIntent,loading,manifest,storageRestartRequired]);
  useEffect(()=>{if(!pendingRecovery)return;const ticket=setupAttempt.current;const timer=setTimeout(()=>{if(ticket!==setupAttempt.current)return;rootScope.cancel();operations.invalidate();setupAttempt.current++;setupStarting.current=false;setPendingRecovery(null);setSetupBinding(null);setSetup("closed");setBusy(false);setNotice(setupInterrupted)},RECOVERY_DISPLAY_MS);return()=>clearTimeout(timer)},[pendingRecovery,operations,rootScope]);
  useEffect(()=>{void AccessibilityInfo.isReduceMotionEnabled().then(setReducedMotion);void AccessibilityInfo.isHighTextContrastEnabled().then(setHighContrast);const sub=AccessibilityInfo.addEventListener("reduceMotionChanged",setReducedMotion);return()=>sub.remove()},[]);
  useEffect(()=>{let active=true;setPrivacyState({ready:false,error:null});void preventScreenCaptureAsync("wallet-runtime").then(()=>{if(active)setPrivacyState({ready:true,error:null})}).catch((caught)=>{if(active){operations.lock();dispatchLock({type:"lock",reason:"user"});setPrivacyState({ready:false,error:`Wallet privacy protection failed: ${message(caught)}`})}});return()=>{active=false;void allowScreenCaptureAsync("wallet-runtime")}},[privacyAttempt,operations]);

  const unlock=async()=>{
    if(!selected)return;let lease:WalletOperationLease|undefined;setBusy(true);setError(null);
    try{lease=rootScope.begin({account:selected.account,requireUnlocked:false});await lease.step(()=>authorizeLocalKeyUse("unlock"));operations.unlock(lease);dispatchLock({type:"unlock",account:selected.account});setNotice(current=>current===accountSavedNotice?null:current);}
    catch(caught){if(!lease||lease.ownsScope())setError(localizeError(locale,caught))}finally{if(!lease||lease.ownsScope())setBusy(false);lease?.finish()}
  };
  const beginSetup=async(mode:"create"|"import"|"recover",wordCount?:MnemonicWordCount)=>{
    if(busy||setupStarting.current||AppState.currentState!=="active")return;
    setNotice(previous=>previous===setupInterrupted?null:previous);
    if(mode==="create"&&!wordCount){setupAttempt.current++;setPendingRecovery(null);setSetupBinding(null);setSetup("create");return;}
    const ticket=++setupAttempt.current;setupStarting.current=true;
    let lease:WalletOperationLease|undefined;setBusy(true);setError(null);
    try{
      const binding:SetupBinding={generation:operations.capture(),account:operations.selectedAccount(),deadline:operations.time()+RECOVERY_DISPLAY_MS};
      lease=rootScope.begin({requireUnlocked:false,ttlMs:RECOVERY_DISPLAY_MS});
      if(mode==="create"){
        const material=await createMobileMnemonic(wordCount!,count=>prepareProtectedWallet(()=>assertStrongBiometrics(lease!.assert),()=>getRandomBytesAsync(count),lease!.assert,value=>value.fill(0)),lease.assert);
        lease.assert();assertSetupBinding(operations,binding);if(ticket!==setupAttempt.current)throw Error("Closed Wallet setup");
        setPendingRecovery({kind:"mnemonic",material,label:"Account "+((manifest?.accounts.length??0)+1),binding});
      }else await lease.step(()=>assertStrongBiometrics(lease!.assert));
      lease.assert();assertSetupBinding(operations,binding);if(ticket!==setupAttempt.current)throw Error("Closed Wallet setup");
      setSetupBinding(binding);setProtectionIntent(null);setSetup(mode);
    }catch(caught){if(ticket===setupAttempt.current&&(!lease||lease.ownsScope())){
      setPendingRecovery(null);setSetupBinding(null);setSetup("closed");
      if(caught instanceof BiometricProtectionRequired)setProtectionIntent({mode,wordCount,reason:caught.reason});
      else setError(localizeError(locale,caught));
    }}finally{if(ticket===setupAttempt.current){setupStarting.current=false;setBusy(false)}lease?.finish()}
  };
  const create=()=>beginSetup("create");
  const openProtectionSettings=async()=>{
    if(!protectionIntent||busy||AppState.currentState!=="active")return;
    const intent=protectionIntent;
    try{
      if(Platform.OS==="android")await openAndroidBiometricSettings();
      else await Linking.openSettings();
    }catch{setProtectionIntent(current=>current===intent?{...current,error:setupCopy(locale,"settingsUnavailable")}:current)}
  };
  const protectionCopy=protectionCopyKeys[protectionIntent?.reason??"checking"];
  const canEnroll=protectionIntent?.reason==="enrollment-required"||protectionIntent?.reason==="strong-enrollment-required";
  const saved=(next:WalletManifest)=>{setError(null);updateManifest(next);operations.lock();setSetup("closed");setupAttempt.current++;setupStarting.current=false;setPendingRecovery(null);setSetupBinding(null);setBusy(false);dispatchLock({type:"lock",reason:"user"});setNotice(accountSavedNotice)};
  const restoreLegacy=async()=>{let lease:WalletOperationLease|undefined;setBusy(true);setError(null);try{lease=rootScope.begin({requireUnlocked:false});await lease.step(()=>authorizeLocalKeyUse("account-import"));const result=await lease.step(()=>repository.migrateLegacyIdentity(lease!.assert));if(result.migrated)saved(result.manifest);else setNotice("No previous Wallet identity is stored on this device.")}catch(caught){if(!lease||lease.ownsScope())await recoverAfterMutation(localizeError(locale,caught))}finally{if(!lease||lease.ownsScope())setBusy(false);lease?.finish()}};
  const recoverAfterMutation=async(text:string)=>{lock();if(await load()&&!platformStorageHealth.requiresRestart)setError(text)};
  const select=async(account:string)=>{clearCode();operations.invalidate();rootScope.cancel();cancelAuthorization();let lease:WalletOperationLease|undefined;try{lease=rootScope.begin();const next=await lease.step(()=>repository.selectAccount(account));updateManifest(next);dispatchLock({type:"switch",account})}catch(caught){if(!lease||lease.ownsScope())setError(localizeError(locale,caught))}finally{lease?.finish()}};
  const reviewPendingRemovals=()=>{
    if(busy||appearanceBusy||corruptReset.active()||pendingRemovalRetry.active()||!readyRef.current)return;
    let preparedReview:ReturnType<typeof pendingRemovalRetry.prepare>|undefined,confirming=false;
    try{
      const review=pendingRemovalRetry.prepare();preparedReview=review;
      const copy=pendingRemovalCopy(locale);setBusy(true);setError(null);
      const cancel=()=>{if(pendingRemovalRetry.ownsReview(review))setBusy(false);pendingRemovalRetry.finish(review)};
      const confirm=async()=>{
        if(confirming)return;
        if(!pendingRemovalRetry.isCurrent(review)){cancel();return}
        confirming=true;
        try{const next=await pendingRemovalRetry.confirm(review);if(!pendingRemovalRetry.isCurrent(review))return;pendingRemovalRetry.finish(review);setBusy(false);setSettings(false);updateManifest(next,true);setNotice(copy.finished)}
        catch(caught){if(pendingRemovalRetry.isCurrent(review))setError(localizeError(locale,caught))}
        finally{cancel()}
      };
      Alert.alert(copy.title,copy.body,[{text:translate(locale,"close"),style:"cancel",onPress:cancel},{text:copy.confirm,onPress:()=>void confirm()}],{cancelable:false});
    }catch(caught){
      if(!preparedReview)setError(localizeError(locale,caught));
      else if(!confirming&&pendingRemovalRetry.ownsReview(preparedReview)){
        pendingRemovalRetry.finish(preparedReview);setBusy(false);setError(localizeError(locale,caught));
      }
    }
  };
  const reviewReset=async()=>{
    if(busy||corruptReset.active())return;const generation=operations.capture();setBusy(true);
    try{
      const review=await corruptReset.prepare();
      if(!corruptReset.isCurrent(review))return;
      const cancel=()=>{if(corruptReset.owns(review)){corruptReset.cancel(review);setBusy(false)}};
      const confirm=async()=>{
        if(!corruptReset.isCurrent(review)){if(corruptReset.owns(review)){cancel();void load()}return}
        try{await corruptReset.confirm(review)}catch(caught){if(corruptReset.owns(review))setNotice(localizeError(locale,caught))}
        finally{if(corruptReset.owns(review)){corruptReset.cancel(review);setBusy(false);void load()}}
      };
      Alert.alert("Reset local Wallet?","This deletes the unreadable Wallet you just reviewed. Continue only if every account has an offline recovery key. System authentication is required.",[{text:"Cancel",style:"cancel",onPress:cancel},{text:"Reset",style:"destructive",onPress:()=>void confirm()}],{cancelable:false});
    }catch(caught){if(generation===operations.capture()){setBusy(false);setError(localizeError(locale,caught))}}
  };

  if(!privacyState.ready)return privacyState.error?<Screen><Text style={styles.title}>Yank privacy protection is required</Text><Text style={styles.error}>{privacyState.error}</Text><Button label="Retry screenshot protection" onPress={()=>setPrivacyAttempt((value)=>value+1)}/></Screen>:<Screen><ActivityIndicator color={ACTIVE_COLORS.blue}/><Text style={styles.muted}>Protecting Yank screens</Text></Screen>;
  if(storageRestartRequired)return <SafeAreaView style={[styles.safe,isRTL(locale)&&styles.rtl]}><StatusBar style="dark"/><ScrollView contentContainerStyle={{flexGrow:1,paddingHorizontal:28,paddingVertical:32,alignItems:"center",justifyContent:"center"}}><View style={styles.heroIcon}><Lock color={ACTIVE_COLORS.blue} size={34}/></View><Text style={styles.title}>{yankTitle(walletCopy(locale,"Close and reopen Wallet"))}</Text><Text accessibilityRole="alert" style={styles.centerText}>{yankTitle(walletCopy(locale,Platform.OS==="android"?"Wallet could not confirm a secure storage write. Open system app settings, force stop Wallet, then reopen it to check the saved account state.":"Wallet could not confirm a secure storage write. Fully close the app from recent apps, then reopen it to check the saved account state."))}</Text><Text style={styles.footnote}>{walletCopy(locale,"Do not clear app data or reinstall. Keep your offline recovery key. The last change may not have been saved.")}</Text>{Platform.OS==="android"?<Button label={walletCopy(locale,"Open system app settings")} onPress={()=>void Linking.openSettings().catch(()=>Alert.alert(walletCopy(locale,"Open system app settings"),yankTitle(walletCopy(locale,"Open Settings, choose Apps, then YNX Wallet and Force stop. Reopen Wallet afterward."))))}/>:null}</ScrollView></SafeAreaView>;
  if(loading)return <Screen><ActivityIndicator color={ACTIVE_COLORS.blue}/><Text style={styles.muted}>Verifying secure Yank storage</Text></Screen>;
  if(error&&manifest===null)return <Screen><Text style={styles.title}>Yank storage needs attention</Text><Text style={styles.error}>{error}</Text><Button label="Retry secure storage" disabled={busy} onPress={()=>void load()}/><DangerButton label="Reset unreadable local wallet" disabled={busy} onPress={()=>void reviewReset()}/></Screen>;

  return <ReduceMotion.Provider value={reducedMotion}><WalletOperationsContext.Provider value={operations}><WalletLocaleContext.Provider value={locale}><WalletRecoveryContext.Provider value={()=>{lock();setError(null);void beginSetup("recover")}}><SafeAreaView edges={["top","left","right"]} style={[styles.safe,isRTL(locale)&&styles.rtl]}>
    <StatusBar style="dark"/>
    <View style={styles.header}>
      <Image source={require("../../assets/brand/ynx-logo.png")} style={styles.brandLogo} resizeMode="contain" accessibilityLabel="YNX"/>
      <View style={styles.headerBrand}>
        <Text style={styles.brand}>Yank</Text>
        <Text style={styles.network}>{walletDashboardCopy(locale,"testnet")}</Text>
      </View>
      <View style={styles.headerActions}>
        <ActionTouch accessibilityRole="button" accessibilityLabel={translate(locale,"settingsTitle")} onPress={()=>setSettings(true)} style={styles.iconButton} hitSlop={2}><Languages size={21} color={ACTIVE_COLORS.ink}/></ActionTouch>
        {selected&&!lockState.locked?<ActionTouch accessibilityRole="button" accessibilityLabel={yankTitle(translate(locale,"lockWallet"))}
          onPress={lock} style={styles.iconButton} hitSlop={2}><Lock size={20} color={ACTIVE_COLORS.ink}/></ActionTouch>:null}
      </View>
    </View>
    {offlineQA?<View style={styles.testBanner}>
      <Info color={ACTIVE_COLORS.warning} size={16}/>
      <Text accessibilityRole="alert" style={styles.offlineBanner}>{isolatedLab?(walletDashboardCopy(locale,deviceLab?"phoneStatus":"labStatus")):custodyPreview&&registeredNetwork()?(locale.startsWith("zh")?"登记网络 · 转账须逐笔核对与批准":"Registered network · Review each transfer on device"):custodyPreview?(locale.startsWith("zh")?"设备登记测试版 · 可查本机原交易，付款未启用":"Device setup · Local transaction lookup only. Payments disabled."):observerQA?labCopy(locale,"banner"):walletDashboardCopy(locale,"offlineWarning")}</Text>
    </View>:null}
    {error&&manifest?<><Text style={styles.error}>{error}</Text><RecoveryRequiredNotice error={error}/></>:null}
    {notice?<Pressable accessibilityLabel="Dismiss Yank notice" onPress={()=>setNotice(null)} style={styles.notice}><Text style={styles.noticeText}>{notice===accountSavedNotice?walletDashboardCopy(locale,"accountSaved"):notice===setupInterrupted?setupCopy(locale,"interrupted"):notice}</Text><X size={16} color={ACTIVE_COLORS.blue}/></Pressable>:null}
    {authorizationError?<View style={styles.bannerError}><Text style={styles.error}>{authorizationError}</Text><Pressable accessibilityLabel="Dismiss invalid authorization" onPress={()=>setAuthorizationError(null)}><X size={17} color={ACTIVE_COLORS.danger}/></Pressable></View>:null}
    <RecoveryRequiredNotice error={authorizationError}/>
    {!manifest?.accounts.length?<EmptyWallet locale={locale} create={()=>void create()} importAccount={()=>void beginSetup("import")} recover={()=>void beginSetup("recover")} restoreLegacy={()=>void restoreLegacy()} busy={busy}/>:lockState.locked?<Locked locale={locale} account={selected!} busy={busy} unlock={()=>void unlock()} recovery={()=>void beginSetup("recover")}/>:<Dashboard localCode={code} takeCode={takeCode} pickCode={()=>void pickCode()} clearCode={clearCode} openSettings={()=>setSettings(true)} key={selected!.account} locale={locale} manifest={manifest} selected={selected!} select={(account)=>void select(account)} add={()=>void beginSetup("import")} create={()=>void create()} lock={lock} onManifest={updateManifest} onMutationError={(text)=>void recoverAfterMutation(text)}/>}
    <Modal visible={protectionIntent!==null} transparent animationType={MODAL_ANIMATION} onRequestClose={()=>{rootScope.cancel();setProtectionIntent(null);setBusy(false)}}><Sheet title={setupCopy(locale,"protectTitle")} close={()=>{rootScope.cancel();setProtectionIntent(null);setBusy(false)}}>
      <InfoCard title={setupCopy(locale,protectionCopy[0])} body={setupCopy(locale,protectionCopy[1])}/>
      <Text style={styles.sheetText}>{setupCopy(locale,"preserved")}</Text>
      {protectionIntent?.error?<Text accessibilityRole="alert" style={styles.error}>{protectionIntent.error}</Text>:null}
      {canEnroll?<SecondaryButton label={setupCopy(locale,"settings")} disabled={busy} onPress={()=>void openProtectionSettings()}/>:null}
      <Button label={setupCopy(locale,"continue")} disabled={busy||protectionIntent?.reason==="checking"} onPress={()=>{if(protectionIntent)void beginSetup(protectionIntent.mode,protectionIntent.wordCount)}}/>
      <SecondaryButton label={translate(locale,"close")} disabled={busy} onPress={()=>{rootScope.cancel();setProtectionIntent(null)}}/>
    </Sheet></Modal>
    <SetupModal mode={setup} setupRevision={setupAttempt.current} isSetupCurrent={revision=>revision===setupAttempt.current} binding={setupBinding} createMnemonic={count=>void beginSetup("create",count)} accounts={manifest?.accounts??EMPTY_WALLET_ACCOUNTS} pending={pendingRecovery} onExpired={()=>setNotice(setupInterrupted)} close={()=>{setSetup("closed");setupAttempt.current++;setupStarting.current=false;setPendingRecovery(null);setSetupBinding(null);setBusy(false)}} saved={saved} busy={busy} setBusy={setBusy} setError={(value)=>{if(value)void recoverAfterMutation(value)}}/>
    {authorization&&manifest&&selected?<AuthorizationModal locale={locale} key={authorization.id} review={authorization} controller={productSessions} close={cancelAuthorization} onReturned={()=>setAuthorization(null)}/>:null}
    {applicationAction&&manifest&&selected?<ApplicationActionModal locale={locale} key={applicationAction.id} review={applicationAction} controller={applicationActions} close={cancelAuthorization} onReturned={()=>setApplicationAction(null)}/>:null}
    {cardApproval&&manifest&&selected?<CardApprovalModal locale={locale} key={cardApproval.id} review={cardApproval} controller={cardApprovals} close={cancelAuthorization} onReturned={()=>setCardApproval(null)}/>:null}
    {financeOrderApproval&&manifest&&selected?<FinanceOrderApprovalModal locale={locale} key={financeOrderApproval.id} review={financeOrderApproval} controller={financeOrderApprovals} close={cancelAuthorization} onReturned={()=>setFinanceOrderApproval(null)}/>:null}
    <LocaleSettings removalBusy={busy||appearanceBusy} reviewRemovals={reviewPendingRemovals} visible={settings} locale={locale} uiSize={uiSize} appearanceBusy={appearanceBusy} selectSize={next=>void selectUISize(next)} close={()=>{if(pendingRemovalRetry.active()){pendingRemovalRetry.cancel();setBusy(false)}setSettings(false)}} select={(next)=>void saveLocale(platformSecureStorage,next).then(()=>{if(!platformStorageHealth.requiresRestart)setLocale(next)}).catch(caught=>{if(!platformStorageHealth.requiresRestart)setError(localizeError(locale,caught))})}/>
  </SafeAreaView></WalletRecoveryContext.Provider></WalletLocaleContext.Provider></WalletOperationsContext.Provider></ReduceMotion.Provider>;
}

function DeviceApprovalCheck({locale,firstLaunch=false,locked=false,busy=false,account,operations}:
    {locale:WalletLocale;firstLaunch?:boolean;locked?:boolean;busy?:boolean;account?:string;operations?:WalletOperationLifecycle}){
  const generation=operations?.capture();
  const view=useMemo(()=>({live:true,pending:false}),[locale,firstLaunch,locked,busy,account,generation,operations]);
  const latest=useRef(view);latest.current=view;
  const [checking,setChecking]=useState<typeof view|null>(null);
  const revision=useRef(0);
  useEffect(()=>{
    view.live=true;
    // A notification shade can obscure Android without backgrounding it.
    // Invalidate only in-flight reads, not our own foreground alert buttons.
    const blur=AppState.addEventListener("blur",()=>{if(view.pending)revision.current++});
    const sub=AppState.addEventListener("change",state=>{
      if(state!=="active")revision.current++;
    });
    return ()=>{view.live=false;revision.current++;sub.remove();blur.remove()};
  },[view]);
  const setup=isolatedLab?NativeModules.YNXApprovalInspection:NativeModules.YNXApprovalSetup;
  if(!custodyPreview||typeof setup?.inspectDevice!=="function")return null;
  const zh=locale.startsWith("zh");
  const live=()=>!busy&&view.live&&latest.current===view&&AppState.currentState==="active"&&
    (!operations||(operations.isActive()&&operations.capture()===generation&&
      (firstLaunch?operations.selectedAccount()===null:
        !!account&&operations.isUnlocked()&&operations.selectedAccount()===account)));
  const accountEntry=!isolatedLab&&!firstLaunch&&!locked&&!!operations&&!!account&&setup.available===true&&typeof setup.open==="function";
  async function openScreen(){
    if(!operations||!live()||view.pending||locked||isolatedLab||setup.available!==true||
      (firstLaunch?typeof setup.openRequest!=="function":!accountEntry))return;
    // Consume this review once, including the interval between startActivity
    // resolving and Wallet backgrounding. The native promise is not a receipt.
    const ticket=++revision.current;
    view.pending=true;
    setChecking(view);
    try{
      if(firstLaunch)await setup.openRequest();
      else await setup.open();
    }catch{
      view.pending=false;
      if(view.live&&latest.current===view)setChecking(null);
      if(live()&&ticket===revision.current)Alert.alert(
        zh?"未能确认设备登记页已打开":"Could not confirm that device setup opened",
        zh?"申请状态未知。请保留应用数据，向原签发方核对已有申请，勿重复申请。":
          "Request status unknown. Keep Wallet data and check any original request with its issuer. Do not reapply."
      );
    }
  }
  async function inspect(){
    if(!live()||view.pending)return;
    const ticket=++revision.current;
    const current=()=>live()&&ticket===revision.current;
    view.pending=true;
    setChecking(view);
    let facts:unknown;
    try{facts=await setup.inspectDevice()}catch{facts=null}
    view.pending=false;
    if(view.live&&latest.current===view)setChecking(null);
    if(!current())return;
    const details=locked?null:explainInstallation(facts,zh);
    const offer=!locked&&!isolatedLab&&firstLaunch&&!!operations&&setup.available===true&&typeof setup.openRequest==="function"&&canOfferInstallationRequest(facts);
    const context=locked?"locked":isolatedLab?"lab":firstLaunch?"firstLaunch":"account";
    Alert.alert(zh?"交易审批条件":"Transfer approval requirements",explainDeviceCheck(facts,zh,context,offer||accountEntry),
      details?[
        ...(offer?[{text:zh?"设备请求":"Device request",onPress:()=>{
          if(current())void openScreen();
        }}]:[]),
        {text:zh?"核对安装信息":"Check installation",onPress:()=>{
          if(current())
            Alert.alert(zh?"设备登记前核对":"Before device enrollment",details);
        }},
        {text:zh?"关闭":"Close",style:"cancel"}
      ]:undefined);
  }
  const check=<SecondaryButton label={zh?"检查设备能否批准交易":"Check device for transfers"} disabled={busy||checking===view} onPress={()=>void inspect()}/>;
  if(!accountEntry)return check;
  return <>{check}<SecondaryButton label={zh?"准备设备审批证明":"Prepare device approval proof"}
    disabled={busy||checking===view} onPress={()=>void openScreen()}/></>;
}

function EmptyWallet({locale,create,importAccount,recover,restoreLegacy,busy}:{locale:WalletLocale;create:()=>void;importAccount:()=>void;recover:()=>void;restoreLegacy:()=>void;busy:boolean}){
  const operations=useWalletOperations();
  return <Screen>
    <PageIn style={styles.entryContent}>
      <EntryArtwork><KeyRound color={ACTIVE_COLORS.ink} size={36} strokeWidth={1.8}/></EntryArtwork>
      <Text accessibilityRole="header" style={styles.entryTitle}>{translate(locale,"ownAccount")}</Text>
      <Text style={styles.centerText}>{yankTitle(translate(locale,"privacy"))}</Text>
      {isolatedLab?<Text style={styles.entryReminder}>{walletDashboardCopy(locale,"testKeys")}</Text>:null}
      <Button label={translate(locale,"createWallet")} icon={<Plus color={ACTIVE_COLORS.white} size={21}/>} onPress={create}/>
      <SecondaryButton label={translate(locale,"importWallet")} onPress={importAccount}/>
      <SecondaryButton label={translate(locale,"recoverReplacement")} onPress={recover} kind="link"/>
      <DeviceApprovalCheck locale={locale} firstLaunch busy={busy} operations={operations}/>
      <Disclosure label={walletDashboardCopy(locale,"options")}>
        <Text style={styles.infoTitle}>{translate(locale,"beforeBegin")}</Text>
        <Text style={styles.infoBody}>{yankTitle(setupCopy(locale,"previousFailure"))}</Text>
        <SecondaryButton label={setupCopy(locale,"restorePrevious")} disabled={busy} onPress={restoreLegacy}/>
      </Disclosure>
    </PageIn>
  </Screen>
}

function Locked({locale,account,busy,unlock,recovery}:{locale:WalletLocale;account:WalletAccount;busy:boolean;unlock:()=>void;recovery:()=>void}){
  return <Screen>
    <PageIn style={styles.entryContent}>
      <EntryArtwork><Lock color={ACTIVE_COLORS.ink} size={36} strokeWidth={1.9}/></EntryArtwork>
      <Text style={styles.eyebrow}>{translate(locale,"walletLocked")}</Text>
      <Text accessibilityRole="header" style={styles.entryTitle}>{account.label}</Text>
      <Text style={styles.lockAddress}>{short(account.account)}</Text>
      <Button label={busy?translate(locale,"checkingBiometrics"):translate(locale,"unlock")} disabled={busy} onPress={unlock}
        icon={busy?<ActivityIndicator color={ACTIVE_COLORS.white} size="small"/>:<Fingerprint color={ACTIVE_COLORS.white} size={22}/>}/>
      <SecondaryButton label={translate(locale,"lostDeviceRecovery")} kind="link" onPress={recovery}/>
      <Text style={styles.recoveryHint}>{translate(locale,"recovery")}</Text>
      <DeviceApprovalCheck locale={locale} locked busy={busy}/>
    </PageIn>
  </Screen>
}

function Dashboard({localCode,takeCode,pickCode,clearCode,openSettings,locale,manifest,selected,select,add,create,lock,onManifest,onMutationError}:{localCode:LocalCode|"failed"|"reading"|null;takeCode:(selection:LocalCode)=>string|null;pickCode:()=>void;clearCode:()=>void;openSettings:()=>void;locale:WalletLocale;manifest:WalletManifest;selected:WalletAccount;select:(v:string)=>void;add:()=>void;create:()=>void;lock:()=>void;onManifest:(v:WalletManifest)=>void;onMutationError:(text:string)=>void}){
  const [section,setSection]=useState<"assets"|"records"|"apps"|"account">("assets");
  const [draft,setDraft]=useState<string|null>(null);
  const selectedCode=localCode&&typeof localCode==="object"&&localCode.account===selected.account?localCode:null;
  const dashboardScroll=useRef<ScrollView>(null);
  const sections=[
    {id:"assets",label:walletDashboardCopy(locale,"assets"),icon:Wallet},
    {id:"records",label:walletDashboardCopy(locale,"records"),icon:History},
    {id:"apps",label:walletDashboardCopy(locale,"apps"),icon:LayoutGrid},
    {id:"account",label:translate(locale,"account"),icon:UserRound},
  ] as const;
  const operations=useWalletOperations(),scanSession=useMemo(()=>new WalletScanSession(operations),[operations]);
  const publicCopyScope=useOperationScope(true,selected.account),publicCopyBusy=useRef(false),publicCopyNotice=useRef(0);
  const [copyError,setCopyError]=useState<string|null>(null);
  const walletConnectKeyAccess=useMemo(()=>createProductSessionKeyAccess({operations,repository,checkBiometrics:assertStrongBiometrics,authorizeLegacyMigration:()=>authorizeLocalKeyUse("wallet-authorization")}),[operations]);
  const [scanning,setScanning]=useState(false),[scanRecipient,setScanRecipient]=useState(""),[invoiceID,setInvoiceID]=useState<string|null>(null);
  const closeScan=()=>{scanSession.cancel();setScanning(false)};
  const openScan=()=>{scanSession.open(selected.account);setScanning(true)};
  useEffect(()=>operations.subscribe(()=>{scanSession.cancel();setScanning(false);setScanRecipient("");setInvoiceID(null);publicCopyBusy.current=false;publicCopyNotice.current++;setCopied(false);setCopyError(null)}),[operations,scanSession]);
  useEffect(()=>()=>{publicCopyNotice.current++},[]);
  const acceptScan=(result:WalletScanResult)=>{if(!scanSession.accept(result,value=>{setScanning(false);if(value.kind==="payment"){setScanRecipient(value.payment.recipient);setSend(true)}else if(value.kind==="invoice")setInvoiceID(value.invoiceID);else offerWalletConnectDeepLink(`ynxwallet://wc?uri=${encodeURIComponent(value.uri)}`)}))closeScan()};
  const [faucet,setFaucet]=useState(false);
  const [contracts,setContracts]=useState(false);
  const [payHistory,setPayHistory]=useState(false);
  const [nativeHistory,setNativeHistory]=useState(false);
  const [accountsOpen,setAccountsOpen]=useState(false),[copied,setCopied]=useState(false),[qr,setQR]=useState(false),[send,setSend]=useState(false),[evm,setEvm]=useState(false),[center,setCenter]=useState(false),[controls,setControls]=useState(false),[remove,setRemove]=useState(false),[rename,setRename]=useState(false),[recovery,setRecovery]=useState(false),[auditOpen,setAuditOpen]=useState(false),[records,setRecords]=useState<readonly AuthorizationAuditRecord[]>([]),[auditError,setAuditError]=useState<string|null>(null);
  const [chainState,setChainState]=useState<NativeChainState>({phase:"loading",activityPhase:"loading",activity:[]});
  const chainRefreshGeneration=useRef(0),chainMounted=useRef(false);
  const chainReadAbort=useRef<AbortController|null>(null);
  const refreshChain=useCallback(async()=>{
    if(!chainMounted.current||AppState.currentState!=="active")return;
    chainReadAbort.current?.abort();
    const controller=new AbortController();chainReadAbort.current=controller;
    const generation=++chainRefreshGeneration.current;
    setChainState({phase:"loading",activityPhase:"loading",activity:[]});
    try{const next=await loadNativeChainState(chainClient(),selected.account,controller.signal);if(chainMounted.current&&!controller.signal.aborted&&generation===chainRefreshGeneration.current)setChainState(next)}
    catch(caught){if(!isNativeReadCancelled(caught)&&chainMounted.current&&!controller.signal.aborted&&generation===chainRefreshGeneration.current)setChainState({phase:"failed",error:message(caught),activityPhase:"failed",activityError:message(caught),activity:[]})}
    finally{if(chainReadAbort.current===controller)chainReadAbort.current=null}
  },[selected.account]);
  useEffect(()=>{
    if(offlineQA)return;
    chainMounted.current=true;void refreshChain();
    const sub=AppState.addEventListener("change",state=>{if(state!=="active"){chainRefreshGeneration.current++;chainReadAbort.current?.abort()}else void refreshChain()});
    return()=>{chainMounted.current=false;chainRefreshGeneration.current++;chainReadAbort.current?.abort();sub.remove()};
  },[refreshChain]);
  const copy=async()=>{if(publicCopyBusy.current)return;publicCopyBusy.current=true;setCopyError(null);let lease:WalletOperationLease|undefined;try{lease=publicCopyScope.begin({account:selected.account});await lease.step(()=>copyPublicValueWithExpiry(Clipboard,selected.account,{guard:lease!.assert}));lease.assert();const revision=++publicCopyNotice.current;setCopied(true);setTimeout(()=>{if(publicCopyNotice.current===revision)setCopied(false)},1500)}catch{if(!lease||lease.isCurrent())setCopyError(walletDashboardCopy(locale,"clipboardUnavailable"))}finally{if(!lease||lease.ownsScope())publicCopyBusy.current=false;lease?.finish()}};
  const openAudit=async()=>{setAuditError(null);try{setRecords(await authorizationAudit.load());setAuditOpen(true)}catch(caught){setAuditError(localizeError(locale,caught));setAuditOpen(true)}};
  const choose=(next:typeof section)=>{
    setAccountsOpen(false);
    setSection(next);
    dashboardScroll.current?.scrollTo({y:0,animated:false});
  };
  const registeredDraft=section==="assets"&&offlineQA&&custodyPreview&&!selectedCode?registeredNetwork():null;
  return <View style={styles.workspace}>
    <ScrollView ref={dashboardScroll} contentContainerStyle={styles.dashboard} keyboardShouldPersistTaps="handled">
      {section!=="assets"?<Text accessibilityRole="header" style={styles.dashboardTitle}>{sections.find(item=>item.id===section)!.label}</Text>:null}
      <ActionTouch accessibilityRole="button" accessibilityLabel={walletCopy(locale,"Switch Wallet account")} accessibilityState={{expanded:accountsOpen}}
        onPress={()=>setAccountsOpen(!accountsOpen)} style={styles.accountPicker} accessibilityValue={{text:selected.label+" · "+short(selected.account)}}>
        <View style={styles.accountIdentity}>
          <Text style={styles.accountLabel}>{selected.label}</Text>
          <ChevronDown color={ACTIVE_COLORS.muted} size={18} style={accountsOpen?styles.chevronOpen:undefined}/>
        </View>
        <Text style={styles.address}>{short(selected.account)}</Text>
      </ActionTouch>
      {accountsOpen?<PageIn style={styles.accountMenu}>
        {manifest.accounts.map(item=><ActionTouch accessibilityRole="radio" accessibilityState={{checked:item.account===selected.account}}
          accessibilityLabel={`${translate(locale,"account")} ${item.label}`} accessibilityValue={{text:short(item.account)}} key={item.account}
          onPress={()=>{select(item.account);setAccountsOpen(false)}} style={styles.accountRow}>
          <View style={styles.accountName}>
            <Text style={styles.accountLabel}>{item.label}</Text>
            <Text style={styles.smallAddress}>{short(item.account)}</Text>
          </View>
          {item.account===selected.account?<Check color={ACTIVE_COLORS.blue}/>:null}
        </ActionTouch>)}
        <ActionTouch accessibilityRole="button" accessibilityLabel={translate(locale,"createAnother")} onPress={create} style={styles.accountRow}><Plus size={21} color={ACTIVE_COLORS.blue}/><Text style={styles.link}>{translate(locale,"createAnother")}</Text></ActionTouch>
        <ActionTouch accessibilityRole="button" accessibilityLabel={translate(locale,"importAnother")} onPress={add} style={styles.accountRow}><KeyRound size={21} color={ACTIVE_COLORS.blue}/><Text style={styles.link}>{translate(locale,"importAnother")}</Text></ActionTouch>
      </PageIn>:null}
      <PageIn page={section}>
      {section==="assets"?<>
        <View style={styles.balanceBlock}>
          {observerQA||isolatedLab?<LedgerObservation key={selected.account} account={selected.account} locale={locale}/>:offlineQA?<View>
            <Text style={styles.balanceLabel}>{walletDashboardCopy(locale,"balance")}</Text>
            <View style={styles.balanceLine}><Text style={styles.balance}>—</Text><Text style={styles.assetUnit}>YNXT</Text></View>
            <Text style={styles.balanceMeta}>{walletDashboardCopy(locale,"offlineBalance")}</Text>
          </View>:<>
            <Text style={styles.balanceLabel}>{walletCopy(locale,"Native asset · authoritative testnet")}</Text><Text style={styles.balance}>{chainState.account?formatYNXT(locale,chainState.account.balance):"— YNXT"}</Text><Text style={styles.balanceMeta}>{chainState.phase==="loading"?walletCopy(locale,"Loading balance and nonce…"):chainState.phase==="unrecorded"?`${walletCopy(locale,"This address has no on-chain account record yet. Receive testnet YNXT to get started. Balance and nonce are not available yet.")} ${walletCopy(locale,"Sending becomes available after balance and nonce are confirmed.")}`:chainState.phase==="failed"?`${walletCopy(locale,"Balance unavailable")}: ${networkRecoveryCopy(locale,chainState.error??"")}`:`${walletCopy(locale,"Nonce {nonce}",{nonce:chainState.account?chainState.account.nonce:"—"})} · ${chainState.activityPhase==="ready"?walletCopy(locale,"{count} matching transactions in the latest 25 chain transactions",{count:chainState.activity.length}):walletCopy(locale,"Activity · unavailable")}`}</Text>
            <SecondaryButton kind="balance" label={walletCopy(locale,"Refresh balance and activity")} disabled={chainState.phase==="loading"||chainState.activityPhase==="loading"} onPress={()=>void refreshChain()}/>
          </>}
        </View>
        {!selected.backupConfirmed?<Text accessibilityRole="alert" style={styles.error}>{walletCopy(locale,"Backup is not confirmed. Do not receive assets until the recovery key is stored offline.")}</Text>:null}
        {offlineQA?<>
          <View style={styles.mainActions}>
            <View style={styles.actionCell}>
              <Button inline label={walletDashboardCopy(locale,"receive")} icon={<QrCode color={ACTIVE_COLORS.white} size={21}/>} onPress={()=>setQR(true)}/>
            </View>
            {!selectedCode?<View style={styles.actionCell}>
              <SecondaryButton kind="paired" hint={isolatedLab?isolatedLabCopy(locale,"help"):undefined} icon={<ArrowUpRight color={ACTIVE_COLORS.ink} size={22}/>} label={registeredDraft?translate(locale,"send"):isolatedLab?isolatedLabCopy(locale,"review"):draftCopy(locale,"draft")} disabled={localCode==="reading"} onPress={()=>setDraft("")}/>
            </View>:null}
          </View>
          {selectedCode?<SelectedRecipient code={selectedCode} locale={locale} clear={clearCode} review={()=>{
            const to=takeCode(selectedCode);
            if(to!==null)setDraft(to);
          }}/>:null}
          {!registeredDraft&&!isolatedLab?<Text style={styles.actionHint}>{draftCopy(locale,"help")}</Text>:null}
        </>:<View style={styles.quickRow}>
          <Quick icon={<QrCode color={ACTIVE_COLORS.ink}/>} label={walletDashboardCopy(locale,"receive")} onPress={()=>setQR(true)}/>
          <Quick icon={<ArrowUpRight color={ACTIVE_COLORS.ink}/>} label={translate(locale,"send")} onPress={()=>setSend(true)}/>
          <Quick icon={<History color={ACTIVE_COLORS.ink}/>} label={translate(locale,"activity")} onPress={()=>setCenter(true)}/>
        </View>}
        <Text accessibilityRole="header" style={styles.groupTitle}>{walletDashboardCopy(locale,"toolbox")}</Text>
        {offlineQA?selectedCode?null:<>
          <SecondaryButton kind="row" icon={<PhotoIcon color={ACTIVE_COLORS.ink} size={20}/>} label={draftCopy(locale,"image")} disabled={localCode==="reading"} onPress={pickCode}/>
          {localCode==="failed"?<Text accessibilityRole="alert" style={styles.error}>{draftCopy(locale,"invalidQR")}</Text>:null}
        </>:<>
          <SecondaryButton kind="row" icon={<ScanLine color={ACTIVE_COLORS.ink} size={20}/>} label={walletDashboardCopy(locale,"scan")} onPress={openScan}/>
          <SecondaryButton kind="row" icon={<ArrowDownToLine color={ACTIVE_COLORS.ink} size={20}/>} label={walletCopy(locale,"Test YNXT")} onPress={()=>setFaucet(true)}/>
        </>}
        <SecondaryButton kind="row" icon={copied?<Check color={ACTIVE_COLORS.success} size={20}/>:<Copy color={ACTIVE_COLORS.ink} size={20}/>}
          label={copied?walletDashboardCopy(locale,"addressCopied"):walletDashboardCopy(locale,"copyAddress")} hint={walletCopy(locale,copied?"Native ynx1 address copied":"Copy native ynx1 address")} onPress={()=>void copy()}/>
        {copyError?<Text accessibilityRole="alert" style={styles.error}>{copyError}</Text>:null}
      </>:null}

      {section==="records"?<>
        {custodyPreview?<OriginalLookup key={selected.account} locale={locale} account={selected.account}/>:null}
        {offlineQA?<View>
          <Text accessibilityRole="header" style={styles.groupTitle}>{walletDashboardCopy(locale,"localRecords")}</Text>
          <Text style={styles.infoBody}>{walletDashboardCopy(locale,"localOnly")}</Text>
        </View>:<>
          <SecondaryButton kind="row" icon={<History color={ACTIVE_COLORS.ink} size={20}/>} label={translate(locale,"activity")} onPress={()=>setCenter(true)}/>
          <SecondaryButton kind="row" icon={<FileClock color={ACTIVE_COLORS.ink} size={20}/>} label={walletCopy(locale,"Review stored transfer")} onPress={()=>setSend(true)}/>
        </>}
        <SecondaryButton kind="row" icon={<ListChecks color={ACTIVE_COLORS.ink} size={20}/>} label={walletDashboardCopy(locale,"confirmedHistory")} onPress={()=>setNativeHistory(true)}/>
        <SecondaryButton kind="row" icon={<ReceiptText color={ACTIVE_COLORS.ink} size={20}/>} label={walletDashboardCopy(locale,"payReceipts")} onPress={()=>setPayHistory(true)}/>
        <SecondaryButton kind="row" icon={<ShieldCheck color={ACTIVE_COLORS.ink} size={20}/>} label={translate(locale,"audit")} onPress={()=>void openAudit()}/>
      </>:null}

      {/* Preserve the live WalletConnect subscription and review modal across tab changes. */}
      {!offlineQA?<WalletConnectButton showButton={section==="apps"} locale={locale} account={selected} withAccountSecret={walletConnectKeyAccess}/>:null}
      {!offlineQA&&section==="apps"?<>
        <SecondaryButton label={walletCopy(locale,"Connected Apps, Sessions and Devices")} onPress={()=>setCenter(true)}/>
        <SecondaryButton label={walletDashboardCopy(locale,"contracts")} onPress={()=>setContracts(true)}/>
        <FaucetButton secondary label={walletCopy(locale,"0x EVM compatibility and contract simulation")} onPress={()=>setEvm(true)}/>
        <SecondaryButton label={controlCopy(locale,"open")} onPress={()=>setControls(true)}/>
      </>:null}

      {section==="account"?<>
        <InfoCard title={translate(locale,"accountSafety")} body={selected.backupConfirmed?recoveryScope(locale).account:walletCopy(locale,"Backup is not confirmed. Do not receive assets until the recovery key is stored offline.")}/>
        <Text style={styles.infoBody}>{recoveryScope(locale).separate}</Text>
        <Text accessibilityRole="header" style={styles.groupTitle}>{walletDashboardCopy(locale,"manage")}</Text>
        <SecondaryButton kind="row" icon={<PenLine color={ACTIVE_COLORS.ink} size={20}/>} label={walletCopy(locale,"Rename account")} onPress={()=>setRename(true)}/>
        <SecondaryButton kind="row" icon={<KeyRound color={ACTIVE_COLORS.ink} size={20}/>} label={recoveryScope(locale).view} onPress={()=>setRecovery(true)}/>
        <SecondaryButton kind="row" icon={<Plus color={ACTIVE_COLORS.ink} size={20}/>} label={translate(locale,"createAnother")} onPress={create}/>
        <SecondaryButton kind="row" icon={<ArrowDownToLine color={ACTIVE_COLORS.ink} size={20}/>} label={translate(locale,"importAnother")} onPress={add}/>
        <Text accessibilityRole="header" style={styles.groupTitle}>{walletDashboardCopy(locale,"preferences")}</Text>
        <SecondaryButton kind="row" icon={<Settings2 color={ACTIVE_COLORS.ink} size={20}/>} label={translate(locale,"settingsTitle")} onPress={openSettings}/>
        <SecondaryButton kind="row" icon={<Lock color={ACTIVE_COLORS.ink} size={20}/>} label={translate(locale,"lockWallet")} onPress={lock}/>
        <Text accessibilityRole="header" style={styles.groupTitle}>{walletDashboardCopy(locale,"device")}</Text>
        <NativeCustodyStatus locale={locale}/><DeviceApprovalCheck locale={locale} account={selected.account} operations={operations}/>
        {custodyPreview?isolatedLab?<LocalDAppRecords key={selected.account} account={selected.account} locale={locale}/>:<LocalPermissions key={selected.account} account={selected.account} locale={locale}/>:null}
        {(!offlineQA||custodyPreview)?<LocalReviewHistory key={selected.account+"-requests"} account={selected.account} locale={locale}/>:null}
        <DangerButton label={translate(locale,"removeAccountFromDevice")} onPress={()=>setRemove(true)}/>
      </>:null}
      </PageIn>
    </ScrollView>
    <SafeAreaView edges={["bottom"]} style={styles.tabs}>
      {sections.map(({id,label,icon:Icon})=>{
        if(offlineQA&&id==="apps")return null;
        const active=id===section;
        return <ActionTouch key={id} testID={`wallet-tab-${id}`} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{selected:active}}
          onPress={()=>choose(id)} style={styles.tab}>
          <View style={styles.tabGlyph}>
            <Icon size={22} strokeWidth={active?2.3:1.9} color={active?ACTIVE_COLORS.blue:ACTIVE_COLORS.muted}/>
          </View>
          <Text style={[styles.tabText,active&&styles.activeTabText]}>{label}</Text>
        </ActionTouch>;
      })}
    </SafeAreaView>
    {offlineQA&&draft!==null?<OfflineDraftModal key={selected.account} account={selected} initialRecipient={draft} close={()=>setDraft(null)}/>:null}
    {qr?<NativeReceiveModal key={selected.account} account={selected} close={()=>setQR(false)}/>:null}
    {!offlineQA?<>
      <SendModal visible={send} account={selected} scannedRecipient={scanRecipient} close={()=>{setSend(false);setScanRecipient("")}} onSent={()=>void refreshChain()}/>
      {scanning?<WalletScanner locale={locale} textScale={styles.sheetText.fontSize/14} accept={acceptScan} close={closeScan}/>:null}
      {invoiceID?<WalletInvoiceReferenceModal account={selected} invoiceID={invoiceID} close={()=>setInvoiceID(null)}/>:null}
      {faucet?<FaucetModal account={selected} close={()=>{setFaucet(false);void refreshChain()}}/>:null}
      <EvmCompatibilityModal visible={evm} account={selected} close={()=>setEvm(false)}/>
      <NativeContractModal visible={contracts} account={selected} close={()=>setContracts(false)}/>
      <WalletCenter visible={center} account={selected} chainState={chainState} close={()=>setCenter(false)} openAudit={()=>void openAudit()} retry={()=>void refreshChain()}/>
      <WalletControlCenter visible={controls} locale={locale} close={()=>setControls(false)}/>
    </>:null}
    {payHistory?<WalletPayHistoryModal key={selected.account} account={selected} close={()=>setPayHistory(false)}/>:null}
    {nativeHistory?<NativeTransferHistoryModal key={selected.account} account={selected} close={()=>setNativeHistory(false)}/>:null}
    <RecoveryExportModal visible={recovery} account={selected} close={()=>setRecovery(false)}/>
    <AccountAuditPanel visible={auditOpen} locale={locale} offline={offlineQA} records={records} error={auditError} close={()=>setAuditOpen(false)}/>
    <DeleteModal visible={remove} account={selected} close={()=>setRemove(false)} deleted={(next)=>{setRemove(false);onManifest(next)}} failed={onMutationError}/>
    <RenameModal visible={rename} account={selected} close={()=>setRename(false)} renamed={(next)=>{setRename(false);onManifest(next)}}/>
  </View>
}

function SetupModal({mode,onExpired,setupRevision,isSetupCurrent,binding,createMnemonic,accounts,pending,close,saved,busy,setBusy,setError}:{mode:"closed"|"create"|"import"|"recover";onExpired:()=>void;setupRevision:number;isSetupCurrent:(revision:number)=>boolean;binding:SetupBinding|null;createMnemonic:(count:MnemonicWordCount)=>void;accounts:readonly WalletAccount[];pending:PendingAccountBackup|null;close:()=>void;saved:(v:WalletManifest)=>void;busy:boolean;setBusy:(v:boolean)=>void;setError:(v:string|null)=>void}){
  const locale=useContext(WalletLocaleContext),requestRecovery=useContext(WalletRecoveryContext),operations=useWalletOperations(),scope=useOperationScope(mode!=="closed");
  const choice=recoveryChoices(locale);
  // Root's existing synchronous setupAttempt retires old callbacks even before
  // React commits the close/reopen. A per-open gate owns only this UI action.
  const session=useMemo(()=>({revision:setupRevision,open:mode!=="closed",gate:new ModalActionGate(),busy:false}),[setupRevision,mode==="closed"]);
  const renderedSession=useRef(session);
  if(renderedSession.current!==session){renderedSession.current.open=false;renderedSession.current.gate.close();scope.cancel();renderedSession.current=session;}
  const ownsSession=()=>renderedSession.current===session&&session.open&&isSetupCurrent(session.revision);
  const [confirmation,setConfirmation]=useState(""),[secret,setSecret]=useState(""),[label,setLabel]=useState(()=>walletCopy(locale,"Imported account"));
  const [inputKind,setInputKind]=useState<"choose"|"mnemonic"|"review"|"private-key">("choose"),[reviewed,setReviewed]=useState<MnemonicAccountMaterial|null>(null);
  const [restoring,setRestoring]=useState<WalletAccount|null>(null),[setupError,setSetupError]=useState<string|null>(null);
  const capturedPhrase=useRef(false),materialSession=useRef(session);
  const hasMaterial=materialSession.current===session;
  const effectiveInputKind=hasMaterial?inputKind:"choose";
  const review=useMemo(()=>reviewRecoveryKey(hasMaterial?(inputKind==="review"&&reviewed?reviewed.secretHex:secret):"",accounts),[hasMaterial,inputKind,reviewed,secret,accounts]);
  const existing=review.kind==="existing"?review.account:hasMaterial?restoring:null;
  const clear=()=>{if(renderedSession.current!==session)return;const ownedAction=session.busy;scope.cancel();session.gate.close();session.busy=false;capturedPhrase.current=false;materialSession.current=session;setSecret("");setReviewed(null);setConfirmation("");setRestoring(null);setSetupError(null);if(ownedAction&&isSetupCurrent(session.revision))setBusy(false)};
  const dismiss=()=>{if(!ownsSession())return;clear();session.open=false;close()};
  useEffect(()=>{if(renderedSession.current!==session)return;clear();if(ownsSession())session.gate.open();setInputKind("choose");setLabel(walletCopy(locale,"Imported account"))},[mode,scope,locale,accounts,session]);
  useEffect(()=>operations.subscribe(()=>{if(renderedSession.current!==session)return;clear();setInputKind("choose")}),[operations,scope,session]);
  useEffect(()=>()=>{session.open=false;session.gate.close()},[session]);
  const current=()=>{if(!ownsSession())throw Error("Closed Wallet setup");assertSetupBinding(operations,mode==="create"&&pending?.kind==="mnemonic"?pending.binding:binding)};
  const acquire=()=>{if(!ownsSession())return null;const action=session.gate.acquire();if(!action)return null;session.busy=true;setBusy(true);setSetupError(null);return action};
  const actionCurrent=(action:ReturnType<ModalActionGate["acquire"]>)=>Boolean(action?.isCurrent()&&ownsSession());
  const finishAction=(action:NonNullable<ReturnType<ModalActionGate["acquire"]>>,lease?:WalletOperationLease)=>{if(actionCurrent(action)&&(!lease||lease.ownsScope())){session.busy=false;setBusy(false)}action.finish();lease?.finish()};
  const chooseFormat=(kind:"choose"|"mnemonic"|"private-key")=>{if(!ownsSession()||session.busy)return;setSecret("");setReviewed(null);setInputKind(kind)};
  const changeSecret=(value:string)=>{if(ownsSession()&&!session.busy)setSecret(value)};
  const leaseForSetup=()=>{current();const captured=mode==="create"&&pending?.kind==="mnemonic"?pending.binding:binding!;return scope.begin({account:captured.account,requireUnlocked:false,ttlMs:Math.max(0,captured.deadline-operations.time())})};
  useEffect(()=>{
    const captured=mode==="create"&&pending?.kind==="mnemonic"?pending.binding:binding;
    if(mode==="closed"||!captured)return;
    // Keep the original preflight deadline through entry and review. Opening a
    // new view or an async biometric completion never starts another window.
    const timer=setTimeout(()=>{
      if(!ownsSession())return;
      dismiss();onExpired();
    },Math.max(0,captured.deadline-operations.time()));
    return()=>clearTimeout(timer);
  },[mode,binding,pending,operations,scope]);
  const persistMnemonic=async(material:MnemonicAccountMaterial,formCurrent:()=>void=()=>{})=>{
    const action=acquire();if(!action)return;let lease:WalletOperationLease|undefined;
    try{
      formCurrent();current();lease=leaseForSetup();const guard=()=>{lease!.assert();current();formCurrent()};
      const match=reviewRecoveryKey(material.secretHex,accounts);if(match.kind==="existing"&&mode!=="recover")throw Error("Use explicit account recovery for this existing account");
      await lease.step(()=>mode==="create"?assertStrongBiometrics(guard):authorizeLocalKeyUse("account-import"));guard();
      const next=match.kind==="existing"?await repository.restoreAccountMnemonic(match.account.account,material.phrase,guard):await repository.addMnemonicAccount({entropyHex:material.entropyHex,label:mode==="create"&&pending?pending.label:label.trim(),createdAt:new Date().toISOString(),backupConfirmed:true},guard);
      guard();saved(next);
    }catch(caught){if(actionCurrent(action)&&(!lease||lease.ownsScope()))setError(caught instanceof BiometricProtectionRequired?setupCopy(locale,"changed"):message(caught))}
    finally{finishAction(action,lease)}
  };
  const persistCreate=async()=>{if(busy||!pending||pending.kind!=="private-key"||confirmation!=="BACKED UP")return;const action=acquire();if(!action)return;let lease:WalletOperationLease|undefined;try{lease=leaseForSetup();const guard=()=>{lease!.assert();current()};await lease.step(()=>assertStrongBiometrics(guard));guard();const next=await lease.step(()=>repository.addAccount({secretHex:pending.secretHex,label:pending.label,createdAt:new Date().toISOString(),backupConfirmed:true},guard));guard();saved(next)}catch(caught){if(actionCurrent(action)&&(!lease||lease.ownsScope()))setError(message(caught))}finally{finishAction(action,lease)}};
  const persistImport=async()=>{if(busy||review.kind!=="new")return;const action=acquire();if(!action)return;let lease:WalletOperationLease|undefined;const accountLabel=label.trim();try{lease=leaseForSetup();const guard=()=>{lease!.assert();current()};const material=lease.holdSecret(secret.trim().toLowerCase());setSecret("");await lease.step(()=>authorizeLocalKeyUse("account-import"));guard();const next=await lease.step(()=>repository.addAccount({secretHex:material.read(),label:accountLabel,createdAt:new Date().toISOString(),backupConfirmed:true},guard));material.clear();guard();saved(next)}catch(caught){if(actionCurrent(action)&&(!lease||lease.ownsScope()))setError(message(caught))}finally{if(actionCurrent(action)&&(!lease||lease.ownsScope()))setSecret("");finishAction(action,lease)}};
  const persistRestore=async()=>{if(busy||mode!=="recover"||review.kind!=="existing")return;const action=acquire();if(!action)return;const target=review.account;let lease:WalletOperationLease|undefined;setRestoring(target);try{lease=leaseForSetup();const guard=()=>{lease!.assert();current()};const material=lease.holdSecret(secret.trim().toLowerCase());setSecret("");await lease.step(()=>authorizeLocalKeyUse("account-import"));guard();const next=await lease.step(()=>repository.restoreAccountSecret(target.account,material.read(),guard));material.clear();guard();saved(next)}catch(caught){if(actionCurrent(action)&&(!lease||lease.ownsScope()))setError(message(caught))}finally{if(actionCurrent(action)&&(!lease||lease.ownsScope())){setSecret("");setRestoring(null)}finishAction(action,lease)}};
  if(mode==="create"&&pending?.kind==="mnemonic")return <MnemonicAccountModal key={setupRevision} visible mode="backup" locale={locale} accountBinding={pending.binding.account??"new-account"} operationRevision={pending.binding.generation} assertCurrent={current} backup={pending.material} onImport={async()=>{throw Error("Wrong backup mode")}} onConfirmBackup={persistMnemonic} onClose={dismiss}/>;
  if((mode==="import"||mode==="recover")&&effectiveInputKind==="mnemonic")return <MnemonicAccountModal key={setupRevision} visible mode="import" locale={locale} accountBinding={binding?.account??"new-account"} operationRevision={binding?.generation??-1} assertCurrent={current} onImport={async(material,check)=>{check();current();capturedPhrase.current=true;setReviewed(material)}} onConfirmBackup={async()=>{throw Error("Wrong import mode")}} onClose={()=>{if(!ownsSession())return;if(capturedPhrase.current){capturedPhrase.current=false;setInputKind("review")}else dismiss()}}/>;
  return <Modal visible={mode!=="closed"} transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}>
    {mode==="create"&&!pending?<Sheet title={choice.title} close={dismiss}><Text style={styles.sheetText}>{choice.explain}</Text>{([12,24]as const).map(count=><Button key={count} label={count===12?choice.twelve:choice.twentyFour} disabled={busy} onPress={()=>{if(ownsSession()&&!session.busy)createMnemonic(count)}}/>)}</Sheet>:
    mode==="create"&&pending?.kind==="private-key"?<RecoverySheet error={hasMaterial?setupError:null} pending={pending} confirmation={hasMaterial?confirmation:""} setConfirmation={value=>{if(ownsSession()&&!session.busy)setConfirmation(value)}} busy={busy} save={()=>void persistCreate()} close={dismiss}/>:
    <Sheet title={walletCopy(locale,mode==="recover"?"Recover Wallet":"Import account")} close={dismiss}>
      <Text style={styles.sheetText}>{choice.scope}</Text>
      {Platform.OS==="android"&&effectiveInputKind==="choose"?<Text style={styles.sheetText}>{setupCopy(locale,"importWindow")}</Text>:null}
      {effectiveInputKind==="choose"?<><Button label={choice.mnemonic} disabled={busy} onPress={()=>chooseFormat("mnemonic")}/><SecondaryButton label={choice.legacy} disabled={busy} onPress={()=>chooseFormat("private-key")}/></>:
      <>{existing?<><ReviewRow label={translate(locale,"account")} value={`${existing.label}\n${existing.account}`}/><InfoCard title={walletCopy(locale,"This account is already stored in Wallet")} body={walletCopy(locale,mode==="recover"?"Confirm below to restore key protection for this exact existing account. Its label, account list and app sessions will not be replaced.":"Ordinary import cannot replace this account's protected key. Open account recovery and enter the offline key again to review an explicit restoration.")}/></>:<Field label={walletCopy(locale,"Account label")} value={label} onChangeText={value=>{if(ownsSession()&&!session.busy)setLabel(value)}}/>}
      {effectiveInputKind==="private-key"?<Field label={walletCopy(locale,"Recovery key")} value={hasMaterial?secret:""} onChangeText={changeSecret} secure multiline/>:hasMaterial&&reviewed?<ReviewRow label={choice.reviewed} value={reviewed.account}/>:null}
      {mode==="recover"&&existing?<Button label={walletCopy(locale,"Restore key protection for this existing account")} disabled={busy||review.kind!=="existing"} onPress={()=>void(inputKind==="review"&&reviewed?persistMnemonic(reviewed):persistRestore())}/>:existing?<SecondaryButton label={walletCopy(locale,"Open account recovery")} disabled={busy} onPress={()=>{if(!ownsSession()||session.busy)return;dismiss();requestRecovery()}}/>:<Button label={walletCopy(locale,mode==="recover"?"Recover into secure storage":"Import into secure storage")} disabled={busy||review.kind!=="new"} onPress={()=>void(inputKind==="review"&&reviewed?persistMnemonic(reviewed):persistImport())}/>}
      <SecondaryButton label={choice.change} disabled={busy} onPress={()=>chooseFormat("choose")}/></>}
      {hasMaterial&&setupError?<Text style={styles.error}>{setupError}</Text>:null}
    </Sheet>}
  </Modal>;
}

function FaucetModal({account,close}:{account:WalletAccount;close:()=>void}){
  const locale=useContext(WalletLocaleContext),operations=useWalletOperations();
  const flow=useMemo(()=>new FaucetFlow({account:account.account,operations,storage:platformSecureStorage,
    health:platformStorageHealth,randomBytesAsync:getRandomBytesAsync,configuration:productionFaucetConfiguration()}),[account.account,operations]);
  const [,setRender]=useState(0),[details,setDetails]=useState(false);
  // Replacing a context invalidates the old owner during render, before effects.
  // Usually the Dashboard account key and synchronous operations event do this.
  const renderedFlow=useRef(flow);
  if(renderedFlow.current!==flow){renderedFlow.current.cancel();renderedFlow.current=flow}
  useEffect(()=>{
    const unsubscribe=flow.subscribe(()=>setRender(value=>value+1));
    const detach=flow.attach();
    const appState=AppState.addEventListener("change",next=>{if(next!=="active")flow.cancel();else setRender(value=>value+1)});
    if(AppState.currentState==="active")void flow.load();else flow.cancel();
    return()=>{unsubscribe();appState.remove();detach()};
  },[flow]);
  const state=flow.snapshot(),view=state.view,entry=view?.entry,status=view?faucetStatusCopy(view):null;
  const dismiss=()=>{flow.cancel();close()};
  const act=(action:FaucetAction)=>{void flow.act(action)};
  const textDirection={textAlign:isRTL(locale)?"right" as const:"left" as const,writingDirection:isRTL(locale)?"rtl" as const:"ltr" as const};
  const busyText=state.busy==="review"?"Preparing request…":state.busy==="submit"?"Sending this request…":state.busy==="check"?"Checking block receipt…":state.busy==="complete"?"Saving receipt review…":"Reading saved request…";
  const amount=entry?.amount??flow.amount();
  // These are already parser-validated controller fields. Only render complete
  // public values; neither balances nor an unbound hash can supply receipt data.
  const receipt=view?.evidence?.receipt as Readonly<Record<string,unknown>>|undefined;
  const proof=receipt?.ynxDurability as Readonly<Record<string,unknown>>|undefined;
  return <Modal visible transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}>
    <Sheet title={walletCopy(locale,"Test YNXT")} close={dismiss}>
      <View style={{direction:isRTL(locale)?"rtl":"ltr",gap:14}}>
        <Text style={[styles.sheetText,textDirection]}>{walletCopy(locale,"This is a testnet request. Test YNXT has no monetary value.")}</Text>
        {!state.available?<Text accessibilityRole="alert" style={[styles.sheetText,textDirection]}>{walletCopy(locale,"Test YNXT requests are not available in this version.")}</Text>:null}
        <FaucetDetail label="Recipient account" value={account.account}/>
        <FaucetDetail label="Network" value="YNX Testnet · ynx_6423-1"/>
        <FaucetDetail label="Faucet service" value={state.route==="legacy"?"https://faucet.ynxweb4.com":"https://faucet-testnet.ynxweb4.com"}/>
        {amount!==null?<FaucetDetail label="Requested amount" value={formatYNXT(locale,amount)}/>:<Text style={[styles.muted,textDirection]}>{walletCopy(locale,"Request amount will be shown when this service becomes available.")}</Text>}
        {state.busy?<View accessibilityState={{busy:true}}><ActivityIndicator color={ACTIVE_COLORS.blue}/><Text accessibilityLiveRegion="polite" style={[styles.sheetText,textDirection]}>{walletCopy(locale,busyText)}</Text></View>:null}
        {state.phase==="paused"&&state.error!=="storage"?<Text accessibilityRole="alert" style={[styles.sheetText,textDirection]}>{faucetRecoveryCopy(locale).paused}</Text>:null}
        {state.error?<Text accessibilityRole="alert" style={[styles.error,textDirection]}>{walletCopy(locale,state.error==="unavailable"?"Test YNXT requests are not available in this version.":state.error==="read"||state.error==="storage"?"Saved request unavailable. Sending is paused.":"The request could not be checked. Keep the original request and try again manually.")}</Text>:null}
        {state.phase==="paused"&&state.error!=="storage"||state.phase==="failed"&&state.error==="read"?<FaucetButton secondary label={faucetRecoveryCopy(locale).reload} disabled={!flow.canReload()} onPress={()=>void flow.reload()}/>:null}
        {status?<View style={{gap:6}}><Text accessibilityLiveRegion="polite" style={[styles.infoTitle,textDirection]}>{walletCopy(locale,status.title)}</Text><Text style={[styles.sheetText,textDirection]}>{walletCopy(locale,status.body)}</Text></View>:null}
        {entry?<>
          <FaucetDetail label="Request ID" value={entry.requestId}/>
          <FaucetDetail label="Transaction hash" value={entry.transactionHash}/>
          {entry.acknowledgement?<>
            <FaucetDetail label="Request nonce" value={String(entry.acknowledgement.transaction.nonce)}/>
            <FaucetDetail label="Network fee" value={formatYNXT(locale,entry.acknowledgement.transaction.fee)}/>
            <FaucetButton label={walletCopy(locale,"Check block receipt")} disabled={!flow.allowed("check")} onPress={()=>act("check")}/>
            {view?.verification==="fresh-read"?<FaucetButton label={walletCopy(locale,"Confirm receipt reviewed")} disabled={!flow.allowed("complete")} onPress={()=>act("complete")}/>:null}
          </>:<FaucetButton label={walletCopy(locale,entry.phase==="prepared"&&entry.attempts===0?"Submit this request":"Review and retry original request")} disabled={!flow.allowed("submit")} onPress={()=>act("submit")}/>}
          {receipt&&proof?<>
            <Pressable accessibilityRole="button" accessibilityLabel={walletCopy(locale,"Receipt details")} accessibilityState={{expanded:details}} onPress={()=>setDetails(value=>!value)} style={styles.secondaryButton}><Text style={[styles.secondaryText,{flexShrink:1},textDirection]}>{walletCopy(locale,"Receipt details")}</Text></Pressable>
            {details?<View style={{gap:12}}>
              {view?.verification!=="fresh-read"?<Text style={[styles.sheetText,textDirection]}>{walletCopy(locale,"Saved receipt copy — check again")}</Text>:null}
              <FaucetDetail label="Block number" value={String(receipt.blockNumber)}/>
              <FaucetDetail label="Block hash" value={String(receipt.blockHash)}/>
              <FaucetDetail label="Snapshot block number" value={String(proof.checkpointBlockNumber)}/>
              <FaucetDetail label="Snapshot block hash" value={String(proof.checkpointBlockHash)}/>
              <FaucetDetail label="Snapshot integrity" value={String(proof.snapshotIntegrity)}/>
              <FaucetDetail label="RPC origin" value={String(view?.evidence?.origin)}/>
            </View>:null}
          </>:null}
        </>:<FaucetButton label={walletCopy(locale,"Review test YNXT request")} disabled={!flow.allowed("review")} onPress={()=>act("review")}/>}
        <FaucetButton secondary label={walletCopy(locale,"Close and keep request")} onPress={dismiss}/>
      </View>
    </Sheet>
  </Modal>;
}

function FaucetButton({label,onPress,disabled=false,secondary=false}:{label:string;onPress:()=>void;disabled?:boolean;secondary?:boolean}){
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled} onPress={onPress}
    style={({pressed})=>[secondary?styles.secondaryButton:styles.button,pressed&&styles.pressed,disabled&&styles.disabled]}>
    <Text style={[secondary?styles.secondaryText:styles.buttonText,{flexShrink:1,textAlign:"center"}]}>{label}</Text>
  </Pressable>;
}

function FaucetDetail({label,value}:{label:Parameters<typeof walletCopy>[1];value:string}){
  const locale=useContext(WalletLocaleContext);
  return <View style={{gap:5,width:"100%"}}>
    <Text style={[styles.reviewLabel,{width:"100%",textAlign:isRTL(locale)?"right":"left",writingDirection:isRTL(locale)?"rtl":"ltr"}]}>{walletCopy(locale,label)}</Text>
    <Text selectable style={[styles.reviewValue,{width:"100%",flex:0,textAlign:"left",writingDirection:"ltr"}]}>{value}</Text>
  </View>;
}

const observations=new LabObservations();
type ObservationState="tlsRejected"|"runtime"|"idle"|"expired"|"disconnected"|"invalid"|"timeout"|{
  account:string;generation:number;bridge:unknown;transport:unknown;mode:ReturnType<typeof readIsolatedLabMode>;
  window:LabReadWindow;value:Awaited<ReturnType<LabObservations["read"]>>|null;
};
function AccountAuditPanel({visible,locale,offline,records,error,close}:{visible:boolean;locale:WalletLocale;offline:boolean;records:readonly AuthorizationAuditRecord[];error:string|null;close:()=>void}){
  return <Modal visible={visible} transparent animationType={MODAL_ANIMATION} onRequestClose={close}><Sheet title={translate(locale,"audit")} close={close}><InfoCard title={accountAuditCopy(locale,"title",offline)} body={accountAuditCopy(locale,"body",offline)}/>{error?<Text style={styles.error}>{error}</Text>:null}{records.length===0?<Text style={styles.sheetText}>{accountAuditCopy(locale,"empty",offline)}</Text>:records.slice().reverse().map((record)=><View key={record.hash} style={styles.auditRow}><Text style={styles.infoTitle}>{accountAuditActionCopy(locale,record.action)} · {record.productClientId}</Text><Text style={styles.infoBody}>{formatDateTime(locale,record.at)} · {short(record.account)}{"\n"}{record.scopes.join(", ")}</Text></View>)}</Sheet></Modal>;
}

function LedgerObservation({account,locale}:{account:string;locale:WalletLocale}){
  const operations=useWalletOperations(),scope=useOperationScope(true,account);
  const [state,setState]=useState<ObservationState>("idle");
  const [working,setWorking]=useState(false);
  const bridge=NativeModules.YNXIsolatedLedger,transport=bridge?.transport;
  const mode=readIsolatedLabMode(),generation=operations.capture();
  const admitted=isolatedLab?mode!==null:
    observerQA&&["direct","observer","tlsLab","tlsDevice"].includes(transport);
  const secure=transport==="tlsLab"||transport==="tlsDevice"||transport==="tlsPhoneLab";
  const busy=useRef(false),mounted=useRef(false);
  useEffect(()=>observations.watchDashboardRead(account,setWorking),[account]);
  useEffect(()=>{
    mounted.current=true;
    const clear=()=>{scope.cancel();setState("idle")};
    const unsubscribe=operations.subscribe(clear);
    const sub=AppState.addEventListener("change",next=>{if(next!=="active")clear()});
    return()=>{mounted.current=false;unsubscribe();sub.remove();scope.cancel()};
  },[operations,scope]);
  useEffect(()=>{scope.cancel();setState("idle")},[scope,account,bridge,transport,mode]);
  const current=()=>mounted.current&&admitted&&NativeModules.YNXIsolatedLedger===bridge&&
    bridge?.transport===transport&&readIsolatedLabMode()===mode&&generation===operations.capture()&&
    operations.selectedAccount()===account&&operations.isUnlocked()&&operations.isActive()&&AppState.currentState==="active";
  const row=typeof state==="object"&&state.account===account&&state.generation===generation&&state.bridge===bridge&&
    state.transport===transport&&state.mode===mode&&current()?state:null;
  // Use an absolute local time in the label. A screen reader should not have
  // to process a new accessibility tree every second while the result is valid.
  const sampledAt=Date.now();
  const remaining=row?.window.remaining()??0;
  useEffect(()=>{
    if(!row)return;
    const original=row;
    let live=true,timer:ReturnType<typeof setTimeout>|undefined;
    // Keep the original one-second dual-clock and account checks even while the
    // screen is still. Only invalidation may publish state. No polling or retry.
    const checkExpiry=()=>{
      if(!live)return;
      const left=original.window.remaining();
      if(!left||!current()){
        setState(prev=>prev===original?"expired":prev);
        return;
      }
      timer=setTimeout(checkExpiry,Math.min(1000,Math.ceil(left)));
    };
    checkExpiry();
    return()=>{live=false;if(timer!==undefined)clearTimeout(timer)};
  },[row]);
  const refresh=async()=>{
    if(!current()||busy.current)return;
    let lease:WalletOperationLease;
    try{lease=scope.begin({account,ttlMs:ISOLATED_PREVIEW_MS})}catch{return}
    const finishRead=observations.beginDashboardRead(account);
    if(!finishRead){lease.finish();return}
    busy.current=true;
    const window=new LabReadWindow(ISOLATED_PREVIEW_MS,Date.now,()=>performance.now());
    const request={account,generation,bridge,transport,mode,window};
    const ready=()=>current()&&lease.isCurrent()&&window.remaining()>0;
    setState({...request,value:null});
    try{
      if(!ready())throw Error("LAB_EXPIRED");
      const value=await observations.read(bridge,lease,ready);
      if(ready())setState({...request,value});
      else if(lease.ownsScope()&&mounted.current)setState("expired");
    }catch(error){
      const code=(error as {code?:string})?.code;
      if(lease.ownsScope()&&mounted.current)setState(!ready()?"expired":code==="LAB_TLS"?"tlsRejected":code==="LAB_RUNTIME"?"runtime":code==="LAB_TIMEOUT"?"timeout":code==="LAB_UNAVAILABLE"?"disconnected":"invalid");
    }finally{
      // Revoking the lease or timing out is not physical cancellation.
      lease.finish();busy.current=false;finishRead();
    }
  };
  if(!admitted)return <View>
    <Text style={styles.balanceLabel}>{labCopy(locale,"balance")}</Text>
    <Text style={styles.balance}>—</Text>
    <Text accessibilityRole="alert" style={styles.balanceMeta}>{labCopy(locale,"noEndpoint")}</Text>
  </View>;
  const snapshot=remaining>0?row?.value:null;
  const expired=state==="expired"||(row!==null&&remaining===0);
  const hint=working?(expired?"draining":"loading"):expired?"expired":
    typeof state==="object"||state==="idle"?(secure?"tlsHint":"hint"):state;
  const amount=snapshot?.balance;
  return <>
    <View>
      <Text accessibilityRole="header" style={styles.balanceLabel}>{labCopy(locale,"balance")}</Text>
      <View style={styles.balanceLine}>
        <Text selectable={amount!=null} style={[styles.balance,amount&&amount.length>13?styles.balanceLong:amount&&amount.length>8?styles.balanceMedium:null]}>{amount??"—"}</Text>
        {amount!=null||state==="idle"?<Text style={styles.assetUnit}>YNXT</Text>:null}
      </View>
      {snapshot?<>
        {snapshot.absent?<Text accessibilityLiveRegion="polite" style={styles.balanceMeta}>{labCopy(locale,"absent")}</Text>:null}
        <Text style={styles.balanceFreshness}>{labFreshness(locale,sampledAt+remaining)}</Text>
        <Text style={styles.balanceMeta}>{labCopy(locale,"note")}</Text>
      </>:<Text accessibilityLiveRegion="polite" style={styles.balanceMeta}>{labCopy(locale,state==="idle"&&!working?"idle":hint)}</Text>}
    </View>
    <SecondaryButton kind="balance" label={labCopy(locale,working?"loading":state==="idle"?"refresh":"retry")}
      caption={labCopy(locale,working?"loading":state==="idle"?"check":"reread")}
      disabled={working} onPress={()=>void refresh()}
      details={<>
        <Text selectable style={styles.balanceMeta}>{labCopy(locale,"title")}</Text>
        {deviceLab?<Text style={styles.balanceMeta}>{phoneLabNotice(locale)}</Text>:null}
        {snapshot?<>
          <Text selectable style={styles.balanceMeta}>{labCopy(locale,"height")} {snapshot.height}</Text>
          {!snapshot.absent?<Text selectable style={styles.balanceMeta}>Nonce {snapshot.nonce}</Text>:null}
          {secure?<Text style={styles.balanceMeta}>{labCopy(locale,"tlsVerified")}</Text>:null}
          {transport==="direct"?<Text style={styles.balanceMeta}>{labCopy(locale,"direct")}</Text>:null}
        </>:<Text style={styles.balanceMeta}>{labCopy(locale,secure?"tlsHint":"hint")}</Text>}
      </>}/>
  </>;
}

function LocalReviewHistory({account,locale}:{account:string;locale:WalletLocale}){
  const operations=useWalletOperations(),scope=useOperationScope(true,account);
  const [rows,setRows]=useState<readonly LocalReviewOutcome[]|null>(null);
  const [status,setStatus]=useState<"idle"|"busy"|"unknown">("idle");
  const [limit,setLimit]=useState(8);
  const pending=useRef(false);
  const label=(en:string,zh:string)=>locale.startsWith("zh")?zh:en;
  useEffect(()=>operations.subscribe(()=>{setRows(null);setStatus("idle");setLimit(8)}),[operations]);
  const read=async()=>{
    if(pending.current||AppState.currentState!=="active"||!operations.isUnlocked())return;
    let lease:WalletOperationLease;
    try{lease=scope.begin({account})}catch{return}
    pending.current=true;setStatus("busy");setRows(null);setLimit(8);
    try{
      const original=await localWalletConnectPermissions.outcomes(evmAddressFromYNX(account),lease.assert);
      lease.assert();setRows(original);setStatus("idle");
    }catch{if(lease.ownsScope())setStatus("unknown")}
    finally{pending.current=false;lease.finish()}
  };
  return <>
    <SecondaryButton label={label("App request history on this device","本机应用请求记录")} disabled={status==="busy"} onPress={()=>void read()}/>
    {status==="unknown"?<Text accessibilityRole="alert" style={styles.error}>{label("Cannot verify local requests. Keep the originals.","无法核对本机请求，请保留原记录。")}</Text>:null}
    {rows?<View style={styles.auditRow}>
      <Text style={styles.infoBody}>{rows.length?
        label("Local decisions only. Delivery, active permissions and transaction results are unverified. Do not repeat payments.","仅显示本机处理记录。未核实对方是否收到、授权是否有效或交易结果，请勿重复付款。"):
        label("No local decision records found for this account. The remote app was not queried.","未找到此账户的本机处理记录，未查询远端。")}</Text>
      {rows.slice(0,limit).map(item=><View key={item.digest} style={styles.auditRow}>
        <Text selectable style={styles.infoTitle}>{item.kind==="proposal"?label("Connection","连接申请"):label("Request","应用请求")} #{item.id}</Text>
        <Text style={styles.footnote}>{formatDateTime(locale,new Date(item.receivedAt))} UTC</Text>
        <Text style={styles.infoBody}>{item.declined?label("Declined on this device","本机已拒绝"):label("Result unknown","结果未知")}</Text>
        <Text selectable style={styles.footnote}>{item.digest}</Text>
      </View>)}
      {rows.length>limit?<SecondaryButton label={label("Earlier records","更早的记录")} onPress={()=>setLimit(value=>value+8)}/>:null}
    </View>:null}
  </>;
}

function LocalDAppRecords({account,locale}:{account:string;locale:WalletLocale}){
  const operations=useWalletOperations(),scope=useOperationScope(true,account);
  const [result,setResult]=useState<{account:string;generation:number;rows:readonly LocalGrant[];readAt:number}|null>(null);
  const [status,setStatus]=useState<"idle"|"reading"|"failed">("idle");
  const pending=useRef(false),mounted=useRef(true),current=useRef(account);current.current=account;
  const viewGeneration=operations.capture();
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;scope.cancel()}},[scope]);
  useEffect(()=>operations.subscribe(()=>{setResult(null);setStatus("idle")}),[operations]);
  useEffect(()=>{setResult(null);setStatus("idle");scope.cancel()},[account,scope]);
  const read=async()=>{
    if(pending.current||!mounted.current||current.current!==account||operations.capture()!==viewGeneration||operations.selectedAccount()!==account||
      !operations.isUnlocked()||!operations.isActive()||AppState.currentState!=="active")return;
    let lease:WalletOperationLease;try{lease=scope.begin({account})}catch{return}
    const generation=viewGeneration;
    pending.current=true;setResult(null);setStatus("reading");
    try{
      const rows=await localWalletConnectPermissions.read(evmAddressFromYNX(account),lease.assert);
      lease.assert();
      if(mounted.current&&current.current===account){setResult({account,generation,rows,readAt:Date.now()});setStatus("idle")}
    }catch{if(mounted.current&&current.current===account&&lease.isCurrent())setStatus("failed")}
    finally{pending.current=false;lease.finish()}
  };
  const visible=result?.account===account&&result.generation===operations.capture()&&operations.selectedAccount()===account&&
    operations.isUnlocked()&&operations.isActive()&&AppState.currentState==="active"?result:null;
  return <>
    <SecondaryButton label={localDAppCopy(locale,status==="reading"?"loading":"title")} disabled={status==="reading"} onPress={()=>void read()}/>
    {status==="failed"?<Text accessibilityRole="alert" style={styles.error}>{localDAppCopy(locale,"failed")}</Text>:null}
    {visible?<View style={styles.auditRow}>
      <ReviewRow label={translate(locale,"account")} value={account}/>
      <Text style={styles.infoBody}>{localDAppCopy(locale,"help")}</Text>
      <Text style={styles.infoBody}>{localDAppCopy(locale,"noRemote")}</Text>
      <Text style={styles.footnote}>{labReviewCopy(locale,"readAt")+" "+formatDateTime(locale,new Date(visible.readAt))}</Text>
      {!visible.rows.length?<Text style={styles.infoBody}>{localDAppCopy(locale,"empty")}</Text>:null}
      {visible.rows.map((row,i)=>{const view=localDAppPermissionView(row,visible.readAt);return <View key={row.shortId+"-"+i} style={styles.auditRow}>
        <Text selectable style={styles.infoTitle}>{row.origin}</Text>
        <Text style={styles.footnote}>{row.shortId+" · YNX Testnet"}</Text>
        <Text style={styles.infoBody}>{localDAppCopy(locale,view.scope==="address-network"?"address":"review")}</Text>
        <Text style={styles.infoBody}>{row.methods.map(method=>walletConnectPermissionLabel(method,locale,true)).join(" · ")}</Text>
        <Text style={styles.footnote}>{localDAppCopy(locale,view.expiry)}</Text>
        <ReviewRow label={labReviewCopy(locale,"savedExpiry")} value={view.expiry==="unknown"?localDAppCopy(locale,"unknown"):formatDateTime(locale,row.expiresAt)}/>
      </View>})}
    </View>:null}
  </>;
}

function LocalPermissions({account,locale}:{account:string;locale:WalletLocale}){
  const operations=useWalletOperations(),scope=useOperationScope(true,account);
  const [rows,setRows]=useState<readonly LocalGrant[]|null>(null);
  const [selected,setSelected]=useState<LocalGrant|null>(null);
  const [status,setStatus]=useState<"idle"|"busy"|"unavailable"|"revoked"|"unknown">("idle");
  const pending=useRef(false),mounted=useRef(true),current=useRef(account),rowsGeneration=useRef<number|null>(null);current.current=account;
  const generation=operations.capture();
  const viewCurrent=()=>mounted.current&&current.current===account&&operations.capture()===generation&&operations.selectedAccount()===account&&
    operations.isUnlocked()&&operations.isActive()&&AppState.currentState==="active";
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;rowsGeneration.current=null;scope.cancel()}},[scope]);
  const custodyCopy=(en:string,zh:string)=>locale.startsWith("zh")?zh:en;
  useEffect(()=>operations.subscribe(()=>{rowsGeneration.current=null;setRows(null);setSelected(null);setStatus("idle")}),[operations]);
  const run=async(row?:LocalGrant)=>{
    if(pending.current||!viewCurrent()||
       (row&&(row!==selected||!rows?.includes(row))))return;
    let lease:WalletOperationLease;
    try{lease=scope.begin({account})}catch{return}
    pending.current=true;setSelected(null);setStatus("busy");
    try{
      const address=evmAddressFromYNX(account);
      if(row){
        await localWalletConnectPermissions.revoke(row,address,lease.assert);lease.assert();if(!viewCurrent())return;
        setRows(null);setStatus("revoked");
      }else{
        const list=await localWalletConnectPermissions.read(address,lease.assert);lease.assert();if(!viewCurrent())return;
        rowsGeneration.current=generation;
        setRows(list);setStatus("idle");
      }
    }catch{if(lease.isCurrent()&&viewCurrent()){setRows(null);setStatus(row?"unknown":"unavailable")}}
    finally{
      if(viewCurrent()&&lease.ownsScope()&&!lease.isCurrent()){setRows(null);setStatus(row?"unknown":"unavailable")}
      pending.current=false;lease.finish();
    }
  };
  const visibleRows=viewCurrent()&&rowsGeneration.current===generation?rows:null;
  return <>
    <SecondaryButton disabled={status==="busy"} label={status==="busy"?custodyCopy("Checking…","正在核对…"):custodyCopy("App permissions on this device","本机应用授权")} onPress={()=>void run()}/>
    {status==="revoked"?<Text accessibilityRole="alert" style={styles.sheetText}>{custodyCopy("Local permission removed. This does not confirm a remote disconnect.","已撤销本机授权。远端连接状态仍需单独核对。")}</Text>:null}
    {status==="unknown"||status==="unavailable"?<Text accessibilityRole="alert" style={styles.error}>{status==="unknown"?
      custodyCopy("Revocation unconfirmed. Check this account again.","撤销结果未知，请重新检查该账户。"):custodyCopy("Unable to read local permissions.","无法读取本机授权。")}</Text>:null}
    {visibleRows?<View style={styles.auditRow}>
      <Text style={styles.infoBody}>{visibleRows.length?custodyCopy("YNX Testnet · WalletConnect permissions for this account. Removing one keeps payment records and does not contact the app.","YNX 测试网 · 当前账户的 WalletConnect 授权。撤销仅在本机生效，保留付款记录，不联系应用。"):
        custodyCopy("No saved permissions found for this account. Remote connections are not checked.","未找到此账户的本机授权。未查询远端连接。")}</Text>
      {visibleRows.map((row,i)=><View key={row.shortId+"-"+i} style={styles.auditRow}>
        <Text selectable style={styles.infoTitle}>{row.origin}</Text>
        <Text style={styles.footnote}>{row.shortId} · {formatDateTime(locale,row.approvedAt)}</Text>
        <Text style={styles.infoBody}>{row.methods.length?row.methods.map(m=>walletConnectPermissionLabel(m,locale,true)).join(" · "):walletConnectAddressOnlyCopy(locale)}</Text>
        <ReviewRow label={custodyCopy("Expiry","到期时间")} value={formatDateTime(locale,row.expiresAt)}/>
        {selected===row?<><SecondaryButton label={custodyCopy("Keep permission","保留授权")} onPress={()=>setSelected(null)}/>
          <SecondaryButton disabled={status==="busy"} label={custodyCopy("Confirm local revocation","确认撤销本机授权")} onPress={()=>void run(row)}/></>:
          <SecondaryButton disabled={status==="busy"} label={custodyCopy("Revoke on this device","撤销本机授权")} onPress={()=>setSelected(row)}/>}
      </View>)}
    </View>:null}
  </>;
}

function OriginalLookup({account,locale}:{account:string;locale:WalletLocale}){
  const operations=useWalletOperations(),scope=useOperationScope(true,account);
  const [state,setState]=useState<"idle"|"reading"|"unavailable"|OriginalObservation>("idle");
  const [notice,setNotice]=useState<OriginalQueryNotice>("unavailable");
  const [previousOnly,setPreviousOnly]=useState<"unavailable"|"conflict"|null>(null);
  const pending=useRef(false),mounted=useRef(true),selected=useRef<OriginalObservation|null>(null),currentAccount=useRef(account);currentAccount.current=account;
  const generation=operations.capture();
  const viewCurrent=()=>mounted.current&&currentAccount.current===account&&operations.capture()===generation&&operations.selectedAccount()===account&&operations.isUnlocked()&&operations.isActive()&&AppState.currentState==="active";
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;selected.current=null;scope.cancel()}},[scope]);
  const custodyCopy=(en:string,zh:string)=>locale.startsWith("zh")?zh:en;
  const readback=useRef<AbortController|null>(null);
  useEffect(()=>{
    const unsubscribe=operations.subscribe(()=>{readback.current?.abort();selected.current=null;setState("idle");setNotice("unavailable");setPreviousOnly(null)});
    return ()=>{unsubscribe();readback.current?.abort()};
  },[operations,account]);
  const lookup=async(prior?:OriginalObservation)=>{
    if(pending.current||!viewCurrent()||(prior&&selected.current!==prior))return;
    let lease:WalletOperationLease;
    try{lease=scope.begin({account})}catch{return}
    const previous=selected.current;
    pending.current=true;setState("reading");if(!prior)selected.current=null;
    const keepPrevious=(value:OriginalObservation,reason:"unavailable"|"conflict")=>{
      const retained={...value,...(value.gateway?{gateway:"unknown" as const}:{})};
      selected.current=retained;setState(retained);setPreviousOnly(reason);
    };
    const abort=prior?new AbortController():null;readback.current=abort;
    const guard=()=>{lease.assert();if(!viewCurrent()||(prior&&selected.current!==prior))throw Error("ORIGINAL_QUERY_VIEW_RETIRED")};
    try{
      const result=await querySelectedOriginal(evmAddressFromYNX(account).toLowerCase(),guard,
        prior&&abort?{prior,signal:abort.signal}:undefined);
      guard();
      // A local picker may return a different approval for the same transaction.
      // Only the native V2 operation digest within this account and network can
      // identify a repeat. Do not let a conflicting reread erase prior evidence.
      if(!prior&&previous?.operationDigest&&previous.networkId===result.networkId&&
          previous.operationDigest===result.operationDigest&&
          (previous.requestDigest!==result.requestDigest||
           (previous.transactionHash!==null&&previous.transactionHash!==result.transactionHash)||
           (previous.submissionEntered&&!result.submissionEntered)||
           (previous.localResponse&&!result.localResponse))){
        keepPrevious(previous,"conflict");return;
      }
      selected.current=result;setState(result);setPreviousOnly(null);
    }catch{
      if(lease.isCurrent()&&viewCurrent()){
        if(prior){const retained={...prior,gateway:"unknown" as const};selected.current=retained;setState(retained)}
        else{
          let facts:unknown;
          const inspection=isolatedLab?NativeModules.YNXApprovalInspection:NativeModules.YNXApprovalSetup;
          if(typeof inspection?.inspectDevice==="function")try{facts=await lease.step(()=>inspection.inspectDevice())}catch{}
          if(lease.isCurrent()&&viewCurrent()){
            setNotice(originalQueryNotice(facts));
            if(previous)keepPrevious(previous,"unavailable");
            else setState("unavailable");
          }
        }
      }
    }finally{
      if(readback.current===abort)readback.current=null;pending.current=false;
      if(viewCurrent()&&lease.ownsScope()&&!lease.isCurrent()){
        if(prior){const retained={...prior,gateway:"unknown" as const};selected.current=retained;setState(retained)}
        else{setNotice("unavailable");if(previous)keepPrevious(previous,"unavailable");else setState("unavailable")}
      }
      lease.finish();
    }
  };
  const visibleState=viewCurrent()?state:"idle";
  return <View style={styles.recordIntro}>
    <Text accessibilityRole="header" style={styles.recordIntroTitle}>{custodyCopy("Original transfer","原交易查询")}</Text>
    <Text style={styles.infoBody}>{custodyCopy("Read the original signature or receipt on this device. This will not send funds or confirm settlement.","从设备选择原交易，查看已保存的签名状态或回执。查询不会发送资金，也不代表链上确认。")}</Text>
    <SecondaryButton kind="paired" disabled={visibleState==="reading"} label={visibleState==="reading"?custodyCopy("Reading…","读取中…"):custodyCopy("Check original transfer","查询原交易")} onPress={()=>void lookup()}/>
    {visibleState==="unavailable"||(previousOnly==="unavailable"&&typeof visibleState==="object")?<Text accessibilityRole="alert" style={styles.sheetText}>{originalQueryNoticeCopy(locale,notice)}</Text>:null}
    {typeof visibleState==="object"?<>
      {previousOnly==="conflict"?<Text accessibilityRole="alert" style={styles.sheetText}>{custodyCopy("The device returned inconsistent records for this operation. Do not sign or pay again.","本机对同一原操作返回的记录不一致，请勿重复签名或付款。")}</Text>:null}
      {previousOnly?<Text style={styles.footnote}>{custodyCopy("This query did not return a verified original. Below is only the previously read original, not this query’s result.","本次未能核实原件。下方仅为上次已读取的原记录，不代表本次查询结果。")}</Text>:null}
      <Text accessibilityRole="alert" style={styles.sheetText}>{visibleState.submissionEntered?
        custodyCopy("Submission started. Settlement unknown. Do not pay again.","已尝试提交，链上结果未知，请勿再次付款。"):
        previousOnly?custodyCopy("Only a previous signature was recovered. Submission is unverified. Do not sign or pay again.","上次仅找回原签名，本次未核实提交状态，请勿重复签名或付款。"):
        custodyCopy("Signature recovered. No submission recorded on this device. Do not sign again.","已找回原签名。本机未记录提交，请勿重复签名。")}</Text>
      <ReviewRow label={custodyCopy("Original network","原网络标识")} value={visibleState.networkId}/>
      {visibleState.operationDigest?<ReviewRow label={custodyCopy("Original operation digest","原操作摘要")} value={visibleState.operationDigest}/>:null}
      <ReviewRow label={custodyCopy("Request digest","原请求摘要")} value={visibleState.requestDigest}/>
      {visibleState.transactionHash?<ReviewRow label={custodyCopy("Transaction hash","交易哈希")} value={visibleState.transactionHash}/>:null}
      {visibleState.submissionEntered&&!visibleState.localResponse?<Text style={styles.footnote}>{custodyCopy("No local response found. Check the original hash on this network. Do not send again.","本机未找到回执，请在原网络按上述哈希核对，不要重新发送。")}</Text>:null}
      {visibleState.submissionEntered&&visibleState.retainedSignature&&visibleState.transactionHash&&visibleState.operationDigest?<>
        <Text style={styles.footnote}>{custodyCopy("Reselect the same transfer. Only its hash goes to the original network gateway.",
          "请再次选择同一笔交易。仅向原网络网关发送交易哈希。")}</Text>
        <SecondaryButton label={custodyCopy("Check hash on original network","用原哈希核对网络")} onPress={()=>void lookup(visibleState)}/>
        {visibleState.gateway?<Text accessibilityRole="alert" style={styles.footnote}>{visibleState.gateway==="matched"?
          custodyCopy("The gateway reports this exact transfer as committed. Independent confirmation is pending. Do not pay again.",
            "网关已记录这笔原交易，仍待独立确认。请勿再次付款。"):
          custodyCopy("Could not verify the same transfer. Keep the original hash and do not pay again.",
            "暂时无法核对同一笔交易。请保留原哈希，不要再次付款。")}</Text>:null}
      </>:null}
      {visibleState.localResponse?<Text style={styles.footnote}>{custodyCopy("Local response found. Check the chain for confirmation.","已找到本地回执，仍须核对链上确认。")}</Text>:null}
    </>:null}
  </View>
}

function NativeCustodyStatus({locale}:{locale:WalletLocale}){
  // Passive process report only. Installing again, preparing an operation,
  // or inferring registration from a running worker would be incorrect.
  const report=useMemo(()=>readPQNativeHostStatus(),[]);
  const network=registeredNetwork();
  const missing=report.bootFailed||report.native.nativeLink!=="native-reported"||report.native.runtime!=="ready";
  return <View style={styles.auditRow}>
    <Text style={styles.infoTitle}>{network?(locale.startsWith("zh")?"交易审批":"Transfer approval"):draftCopy(locale,"unavailable")}</Text>
    <Text style={styles.infoBody}>{draftCopy(locale,missing?"missing":"unverified")}</Text>
  </View>;
}

function RegisteredTransfer({review,network,locale}:{review:ReturnType<typeof reviewLocalDraft>;network:string;locale:WalletLocale}){
  const operations=useWalletOperations(),scope=useOperationScope(true,review.from);
  const running=useRef<AbortController|null>(null);
  const gesture=useRef<null|(()=>void)>(null);
  const [phase,setPhase]=useState<"ready"|"signing"|"signed"|"sending"|"unknown"|"submitted">("ready");
  const [observed,setObserved]=useState<SignedTransferView|null>(null);
  const custodyCopy=(en:string,zh:string)=>locale.startsWith("zh")?zh:en;
  useEffect(()=>{
    const cancel=()=>{gesture.current=null;running.current?.abort()};
    const unsubscribe=operations.subscribe(()=>{cancel();setObserved(null);setPhase("unknown")});
    return ()=>{unsubscribe();cancel()};
  },[operations]);
  const start=async()=>{
    if(running.current||phase!=="ready"||AppState.currentState!=="active"||
        review.chainId!=="ynx_6423-1"||review.fee!==1||review.asset!=="YNXT")return;
    let lease:WalletOperationLease;
    try{lease=scope.begin({account:review.from})}catch{return}
    const controller=new AbortController();
    running.current=controller;setPhase("signing");
    const active=()=>{lease.assert();if(AppState.currentState!=="active")throw Error("WALLET_INACTIVE")};
    const timer=setTimeout(()=>{
      gesture.current=null;controller.abort();
      if(lease.ownsScope())setPhase("unknown");
    },120000);
    try{
      const intent={from:evmAddressFromYNX(review.from).toLowerCase(),to:evmAddressFromYNX(review.to).toLowerCase(),
        amount:review.amount,fee:"1" as const,chainId:"6423" as const,network};
      const result=await reviewSelectedTransfer(intent,active,controller.signal,(signed,request)=>{
        active();setObserved(signed);setPhase("signed");
        gesture.current=()=>{
          gesture.current=null;
          if(!lease.isCurrent()||AppState.currentState!=="active"){controller.abort();setPhase("unknown");return}
          setPhase("sending");request();
        };
      });
      active();setObserved(result);setPhase("submitted");
    }catch{if(lease.ownsScope())setPhase("unknown")}
    finally{gesture.current=null;clearTimeout(timer);lease.finish()}
  };
  return <>
    <ReviewRow label={custodyCopy("Registered network","登记网络标识")} value={network}/>
    {observed?<ReviewRow label={custodyCopy("Original request","原请求摘要")} value={observed.requestDigest}/>:null}
    {observed?.transactionHash?<ReviewRow label={custodyCopy("Transaction hash","交易哈希")} value={observed.transactionHash}/>:null}
    {phase==="ready"?<Button label={custodyCopy("Check and sign on this device","在设备上核对并签名")} onPress={()=>void start()}/>:null}
    {phase==="signed"?<>
      <Text style={styles.sheetText}>{custodyCopy("Original signature saved. The transfer has not been sent. Sending needs separate approval.","已保存原签名，尚未发送。提交需要再次批准。")}</Text>
      <Button label={custodyCopy("Approve submission","批准提交")} onPress={()=>gesture.current?.()}/>
    </>:null}
    {phase==="signing"||phase==="sending"?<Text style={styles.sheetText}>{custodyCopy("Review the system prompt. Confirm only if every field matches.","请核对系统提示。所有字段一致时才确认。")}</Text>:null}
    {phase==="unknown"||phase==="submitted"?<Text accessibilityRole="alert" style={styles.sheetText}>
      {phase==="submitted"?custodyCopy("Submission observed. No final confirmation.","已收到提交响应，尚无最终确认。"):custodyCopy("Could not confirm the result.","未能确认结果。")}
      {custodyCopy(" Check the original transfer under Records. Do not sign or pay again.","请到记录页查询原交易。请勿再次签名或付款。")}
    </Text>:null}
  </>;
}

function SelectedRecipient({code,locale,clear,review}:{code:LocalCode;locale:WalletLocale;clear:()=>void;review:()=>void}){
  return <View style={styles.qrRecipient} testID="wallet-qr-selection">
    <View accessible accessibilityLiveRegion="polite">
      <Text style={styles.fieldLabel}>{draftCopy(locale,"qrRecipient")} · YNXT</Text>
      <Text style={styles.qrAddress}>{code.recipient}</Text>
    </View>
    <Button label={draftCopy(locale,"selected")} onPress={review}/>
    <Pressable accessibilityRole="button" style={styles.qrClear} onPress={clear}>
      <Text style={styles.link}>{draftCopy(locale,"clearRecipient")}</Text>
    </Pressable>
  </View>;
}

function IsolatedDraftObservation({account,draft,locale}:{account:string;draft:IsolatedDraft|null;locale:WalletLocale}){
  const operations=useWalletOperations(),scope=useOperationScope(true,account);
  const controller=useMemo(()=>new IsolatedTransferPreview(observations),[]);
  const [result,setResult]=useState<{draft:IsolatedDraft;account:string;generation:number;bridge:unknown;state:IsolatedPreviewState}|null>(null);
  const [working,setWorking]=useState(false),[expired,setExpired]=useState(false);
  const flight=useRef(false);
  const bridge=NativeModules.YNXIsolatedLedger;
  const mode=readIsolatedLabMode(),admitted=isolatedLab&&mode!==null;
  const current=useRef({account,draft,bridge,admitted});current.current={account,draft,bridge,admitted};
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;scope.cancel()}},[scope]);
  useEffect(()=>operations.subscribe(()=>{setResult(null);setExpired(false)}),[operations]);
  useEffect(()=>{scope.cancel();setResult(null);setExpired(false)},[scope,account,draft,bridge,admitted]);
  useEffect(()=>{
    if(result?.state.kind!=="ready")return;
    const deadline=result.state.value.expiresAt;
    const timer=setTimeout(()=>setExpired(true),Math.max(0,deadline-Date.now()));
    return()=>clearTimeout(timer);
  },[result]);
  const refresh=async()=>{
    if(!draft||!admitted||flight.current)return;
    const original=draft,generation=operations.capture();
    const valid=()=>mounted.current&&current.current.account===account&&current.current.draft===original&&
      current.current.bridge===bridge&&current.current.admitted&&NativeModules.YNXIsolatedLedger===bridge&&readIsolatedLabMode()===mode&&
      operations.capture()===generation&&operations.selectedAccount()===account&&operations.isUnlocked()&&operations.isActive()&&AppState.currentState==="active";
    if(!valid())return;
    flight.current=true;setWorking(true);setExpired(false);
    try{await controller.refresh({bridge,scope,account,draft:original,isCurrent:valid,publish:state=>{if(valid())setResult({draft:original,account,generation,bridge,state})}})}
    finally{flight.current=false;if(mounted.current)setWorking(false)}
  };
  if(!admitted||!draft)return null;
  const state=result?.draft===draft&&result.account===account&&result.generation===operations.capture()&&result.bridge===bridge&&
    operations.selectedAccount()===account&&operations.isUnlocked()&&operations.isActive()&&AppState.currentState==="active"?result.state:null;
  const value=state?.kind==="ready"&&!expired&&Date.now()<state.value.expiresAt?state.value:null;
  return <View style={styles.auditRow}>
    <Text style={styles.sheetText}>{labReviewCopy(locale,"heading")}</Text>
    {mode==="phone"?<Text style={styles.sheetText}>{phoneLabNotice(locale)}</Text>:null}
    <Text style={styles.sheetText}>{labReviewCopy(locale,"source")}</Text>
    {value?<>
      <ReviewRow label={labReviewCopy(locale,"balance")} value={value.balance===null?labReviewCopy(locale,"missing"):value.balance+" YNXT"}/>
      <ReviewRow label={labReviewCopy(locale,"nonce")} value={value.nonce===null?labReviewCopy(locale,"unavailable"):value.nonce+" / "+(value.nextNonce??labReviewCopy(locale,"exhausted"))}/>
      <Text accessibilityRole="alert" style={styles.sheetText}>{value.sufficient===null?labReviewCopy(locale,"unknown"):
        value.sufficient?labReviewCopy(locale,"enough"):
        labReviewCopy(locale,"short")+" "+value.shortfall+" YNXT"}</Text>
      <Text style={styles.sheetText}>{labReviewCopy(locale,"block")+" "+value.height+" · "+new Date(value.observedAt).toLocaleTimeString()+" · "+labReviewCopy(locale,"validity")}</Text>
    </>:state?.kind==="failed"?<Text accessibilityRole="alert" style={styles.error}>{labReviewCopy(locale,"failed")}</Text>:
      state?.kind==="ready"?<Text accessibilityRole="alert" style={styles.sheetText}>{labReviewCopy(locale,"expired")}</Text>:null}
    <SecondaryButton label={working?labReviewCopy(locale,"checking"):labReviewCopy(locale,"check")} disabled={working} onPress={refresh}/>
  </View>;
}

function OfflineDraftModal({account,initialRecipient,close}:{account:WalletAccount;initialRecipient:string;close:()=>void}){
  const locale=useContext(WalletLocaleContext);
  const [network]=useState(registeredNetwork);
  const [recipient,setRecipient]=useState(initialRecipient),[amount,setAmount]=useState("");
  const [review,setReview]=useState<ReturnType<typeof reviewLocalDraft>|null>(null),[invalid,setInvalid]=useState(false);
  const edit=()=>{setReview(null);setInvalid(false)};
  const check=()=>{
    let checked:ReturnType<typeof reviewLocalDraft>;
    try{checked=reviewLocalDraft(account.account,recipient,amount)}catch{setReview(null);setInvalid(true);return}
    setReview(checked);setInvalid(false);Keyboard.dismiss();
  };
  if(!offlineQA)return null;
  return <Modal visible transparent animationType={MODAL_ANIMATION} onRequestClose={close}>
    <Sheet title={network?translate(locale,"send"):isolatedLab?isolatedLabCopy(locale,"review"):draftCopy(locale,"draft")} close={close}>
      <Text style={styles.sheetText}>{network?(locale.startsWith("zh")?"仅签署与已登记请求一致的转账。请核对网络、地址和费用。":"Only a matching registered transfer can be signed. Check network, recipient and fee."):isolatedLab?isolatedLabCopy(locale,"help"):draftCopy(locale,"help")}</Text>
      <ReviewRow label={translate(locale,"account")} value={account.label+"\n"+account.account}/>
      <ReviewRow label={translate(locale,"network")} value="ynx_6423-1 · YNXT"/>
      {!review||!network?<>
      <Field label={walletAppFlowCopy(locale,"Recipient")} value={recipient} onChangeText={value=>{edit();setRecipient(value)}} multiline/>
      <Field label={draftCopy(locale,"amount")} numeric value={amount} onChangeText={value=>{edit();setAmount(value)}}/>
      </>:null}
      {invalid?<Text accessibilityRole="alert" style={styles.error}>{draftCopy(locale,"invalid")}</Text>:null}
      {review?<View style={styles.auditRow}>
        <ReviewRow label={walletAppFlowCopy(locale,"Recipient")} value={review.to}/>
        {([["reviewAmount",review.amount],["estimatedFee",review.fee],["estimatedTotal",review.total]] as const).map(([kind,amount])=>{
          const label=draftCopy(locale,kind),value=amount+" "+review.asset;
          const rtl=isRTL(locale),total=kind==="estimatedTotal";
          return <View key={kind} accessible accessibilityRole="text" accessibilityLanguage={locale}
            accessibilityLabel={label+(rtl?"، ":", ")+value}
            style={[styles.reviewRow,{direction:rtl?"rtl":"ltr",flexWrap:"wrap",alignItems:"baseline",rowGap:3,paddingVertical:8}]}>
            <Text accessible={false} style={[styles.reviewLabel,{width:"auto",maxWidth:"100%",flexShrink:0,textAlign:rtl?"right":"left",fontWeight:total?"600":"400"}]}>{label}</Text>
            <Text accessible={false} selectable style={[styles.reviewValue,{direction:"ltr",writingDirection:"ltr",flexBasis:"auto",flexGrow:1,flexShrink:0,maxWidth:"100%",textAlign:rtl?"left":"right",fontVariant:["tabular-nums"],fontWeight:total?"700":"500"}]}>{value}</Text>
          </View>;
        })}
        {network?<RegisteredTransfer review={review} network={network} locale={locale}/>:null}
      </View>:<Button label={draftCopy(locale,"review")} onPress={check}/>}
      <IsolatedDraftObservation account={account.account} draft={review} locale={locale}/>
      <SecondaryButton label={translate(locale,"close")} onPress={close}/>
    </Sheet>
  </Modal>;
}

function NativeReceiveModal({account,close}:{account:WalletAccount;close:()=>void}){
  const locale=useContext(WalletLocaleContext),scope=useOperationScope(true,account.account),gate=useModalActionGate(account.account);
  const qrRef=useRef<{toDataURL(callback:(value:string)=>void):void}|null>(null),canSavePNG=Platform.OS==="android"&&receivePNGAvailable();
  const [busy,setBusy]=useState(false),[feedback,setFeedback]=useState("");
  const c=(en:string,_zh:string)=>walletAppFlowCopy(locale,en);
  const uri=createPaymentURI(account.account);
  const dismiss=()=>{gate.close();scope.cancel();close()};
  const savePNG=async()=>{const action=gate.acquire();if(!action)return;let lease:WalletOperationLease|undefined;setBusy(true);setFeedback("");try{
    lease=scope.begin({account:account.account});const originalLease=lease;
    const result=await exportReceivePNG(account.account,callback=>{if(!qrRef.current)throw Error("RECEIVE_PNG_NOT_READY");qrRef.current.toDataURL(callback)},saveReceivePNG,()=>{if(!action.isCurrent())throw Error("RECEIVE_PNG_VIEW_CLOSED");originalLease.assert()});
    // A system save picker may lock Wallet; only this immutable public image
    // continues. No key lease is restored and no protected action is resumed.
    if(action.isCurrent())setFeedback(receivePNGCopy(locale,result.status));
  }catch{if(action.isCurrent())setFeedback(receivePNGCopy(locale,"failed"))}finally{if(action.isCurrent())setBusy(false);action.finish();lease?.finish()}};
  const copy=async(link:boolean)=>{const action=gate.acquire();if(!action)return;let lease:WalletOperationLease|undefined;setBusy(true);setFeedback("");try{
    lease=scope.begin({account:account.account});lease.assert();
    await copyPublicValueWithExpiry(Clipboard,link?uri:account.account,{guard:lease.assert});lease.assert();
    setFeedback(c(link?"Receiving link copied for 30 seconds.":"Address copied for 30 seconds.",link?"收款链接已复制，30 秒后自动清除。":"收款地址已复制，30 秒后自动清除。"));
  }catch{if(action.isCurrent()&&(!lease||lease.isCurrent()))setFeedback(c("Clipboard unavailable. Select and copy the address below.","暂时无法使用剪贴板，请选择并复制下方地址。"))}finally{if(action.isCurrent()&&(!lease||lease.ownsScope()))setBusy(false);action.finish();lease?.finish()}};
  return <Modal visible transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title={c("Receive YNXT","接收 YNXT")} close={dismiss}>
    <PageIn style={styles.receiveContent}>
      <Text style={styles.receiveName}>{account.label}</Text>
      <Text style={styles.receiveNetwork}>{walletDashboardCopy(locale,"testnet")} · ynx_6423-1</Text>
      <View style={styles.qr}>
        <QRCodeView value={uri} size={210} quietZone={16} getRef={value=>{qrRef.current=value}} color={ACTIVE_COLORS.qrInk} backgroundColor={ACTIVE_COLORS.white}/>
      </View>
      <Text selectable style={styles.fullAddress}>{account.account}</Text>
      <Text style={styles.receiveHint}>{walletDashboardCopy(locale,"receiptHint")}</Text>
      <Button label={c("Copy receiving address","复制收款地址")} icon={<Copy size={19} color={ACTIVE_COLORS.white}/>} disabled={busy} onPress={()=>void copy(false)}/>
      {feedback?<Text accessibilityRole="alert" style={styles.receiveFeedback}>{feedback}</Text>:null}
      <SecondaryButton kind="row" icon={<Link2 color={ACTIVE_COLORS.ink} size={20}/>} label={c("Copy receiving link","复制收款链接")} disabled={busy} onPress={()=>void copy(true)}/>
      {canSavePNG?<SecondaryButton kind="row" icon={<Download color={ACTIVE_COLORS.ink} size={20}/>} label={receivePNGCopy(locale,busy?"saving":"save")} disabled={busy} onPress={()=>void savePNG()}/>:null}
      <Disclosure label={walletDashboardCopy(locale,"details")}>
        <Text style={styles.infoBody}>{c("This code and link contain only your public receiving address, network and asset. They do not set an amount or authorize payment. A sender must enter an amount and review the transfer.","二维码和链接仅包含公开收款地址、网络及资产，不包含金额或付款授权。付款方仍须填写金额并核对转账。")}</Text>
      </Disclosure>
    </PageIn>
  </Sheet></Modal>;
}

function SendModal({visible,account,scannedRecipient="",close,onSent}:{visible:boolean;account:WalletAccount;scannedRecipient?:string;close:()=>void;onSent:()=>void}){
  const locale=useContext(WalletLocaleContext);
  const scope=useOperationScope(visible,account.account),[to,setTo]=useState(""),[amount,setAmount]=useState(""),[review,setReview]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
  const [stored,setStored]=useState<NativeTransferOutboxEntry|null>(null),[loaded,setLoaded]=useState(false),[reload,setReload]=useState(0);
  const [preparation,setPreparation]=useState<NativePreparationReview|null>(null);
  const prepared=stored?.phase==="prepared"?nativePreparationPresentation({
    account:account.account,hash:stored.hash,localRetention:!!stored.localRetention,review:preparation,
  },locale):null;
  const canSubmitFirst=!!prepared&&!prepared.hideResend&&stored?.attempts===0&&!stored.localRetention;
  const operations=useWalletOperations(),recipientInput=useMemo(()=>new PaymentRecipientInput(operations),[operations]),actionGate=useModalActionGate(account.account);
  const draftRevision=useRef(0),actionContext=useRef(""),actionContextKey=JSON.stringify([visible,account.account,scannedRecipient,reload]);
  // An A→closed→B round trip can have the same key. Retain a distinct object
  // for each open view; editable draft revisions must not own view cleanup.
  const viewOwner=useRef({open:false});
  if(actionContext.current!==actionContextKey){viewOwner.current.open=false;viewOwner.current={open:visible};draftRevision.current++;actionGate.close();if(visible)actionGate.open();actionContext.current=actionContextKey}
  const capturedView=viewOwner.current;
  const ownsView=()=>visible&&viewOwner.current===capturedView&&capturedView.open;
  const reviewedRevision=draftRevision.current;
  const [pasting,setPasting]=useState(false),[recipientAdded,setRecipientAdded]=useState(false);
  const inputContext=useRef("");
  const onSentRef=useRef(onSent);onSentRef.current=onSent;
  const contextKey=JSON.stringify([visible,account.account,review,Boolean(stored),loaded]);
  // Invalidate an old clipboard result during a changed render, before effects.
  if(inputContext.current!==contextKey){recipientInput.cancel();inputContext.current=contextKey}
  const cancelInput=()=>{if(!ownsView())return;recipientInput.cancel();setPasting(false);setRecipientAdded(false)};
  const invalidateDraft=()=>{if(!ownsView())return;draftRevision.current++;actionGate.close();scope.cancel();actionGate.open();setBusy(false)};
  const dismiss=()=>{if(!ownsView())return;cancelInput();capturedView.open=false;actionGate.close();scope.cancel();setBusy(false);close()};
  useEffect(()=>{recipientInput.cancel();scope.cancel();setTo("");setAmount("");setReview(false);setBusy(false);setPasting(false);setRecipientAdded(false);setError(null);setStored(null);setPreparation(null);setLoaded(false);if(!visible)return;let current=true,lease:WalletOperationLease|undefined;
    void (async()=>{try{
      lease=scope.begin({account:account.account});const activeLease=lease;setBusy(true);
      const value=await activeLease.step(()=>nativeOutbox.read(account.account));activeLease.assert();if(!current)return;
      let pending=value?.phase!=="done"?value:null;
      if(pending){
        const recovered=await activeLease.step(()=>nativeOutbox.recover(account.account,storedChainClient(pending!.origin),activeLease.assert));
        activeLease.assert();if(!current)return;pending=recovered?.phase!=="done"?recovered:null;
        if(recovered?.phase==="observed"||recovered?.phase==="accepted")onSentRef.current();
      }
      if(pending?.phase==="prepared"){
        const hash=pending.hash;
        try{
          const state=await activeLease.step(()=>nativeOutbox.preparationReview(account.account,hash,activeLease.assert));
          activeLease.assert();if(!current)return;setPreparation(state);
        }catch(caught){
          activeLease.assert();if(!current)return;setError(message(caught));
        }
      }
      activeLease.assert();if(!current)return;setStored(pending);setLoaded(true);
      if(!pending&&scannedRecipient){activeLease.assert();setTo(scannedRecipient);setRecipientAdded(true)}
    }catch(caught){if(current&&(!lease||lease.isCurrent()))setError(message(caught))}
    finally{if(current&&(!lease||lease.ownsScope()))setBusy(false);lease?.finish()}})();
    return()=>{current=false;recipientInput.cancel();lease?.finish()}
  },[visible,account.account,scope,reload,recipientInput,scannedRecipient,operations]);
  const pasteRecipient=async()=>{
    if(!ownsView()||!loaded||stored||review||busy)return;
    let attempt:PaymentRecipientInputAttempt|undefined;
    try{attempt=recipientInput.begin(account.account);setPasting(true);setError(null);const parsed=await attempt.read(()=>Clipboard.getStringAsync());attempt.assert();if(!ownsView())return;invalidateDraft();setTo(parsed.recipient);setAmount("");setReview(false);setRecipientAdded(true)}
    catch(caught){if(ownsView()&&(!attempt||attempt.isCurrent()))setError(walletCopy(locale,caught instanceof PaymentRequestError?(caught.code==="UNSUPPORTED_PAYMENT_NETWORK"?"This receiving link is for a different network or asset.":"Use a valid native ynx1 address or YNX Testnet receiving link."):"Clipboard could not be read. Paste the native address manually."))}
    finally{if(ownsView()&&(!attempt||attempt.ownsScope()))setPasting(false);attempt?.finish()}
  };
  const changeRecipient=(value:string)=>{if(!ownsView())return;invalidateDraft();cancelInput();setTo(value);setReview(false);setError(null)};
  const changeAmount=(value:string)=>{if(!ownsView())return;invalidateDraft();cancelInput();setAmount(value);setReview(false);setError(null)};
  let valid=false;try{valid=evmAddressFromYNX(to)!==evmAddressFromYNX(account.account)&&/^\d+$/.test(amount)&&Number.isSafeInteger(Number(amount)+1)&&Number(amount)>0}catch{valid=false}
  const act=async(mode:"new"|"retry"|"done"|"check")=>{
    if(!ownsView()||!loaded||busy||actionContext.current!==actionContextKey||draftRevision.current!==reviewedRevision||mode==="new"&&(!review||!valid||stored))return;
    if(mode==="retry"&&!canSubmitFirst)return;
    const action=actionGate.acquire();if(!action)return;
    const currentAction=()=>ownsView()&&action.isCurrent()&&actionContext.current===actionContextKey&&draftRevision.current===reviewedRevision;
    let lease:WalletOperationLease|undefined;setBusy(true);setError(null);const request=Object.freeze({account:account.account,accountPublicKey:account.accountPublicKey,to,amount:Number(amount)});
    try{lease=scope.begin({account:request.account});const activeLease=lease,client=stored&&mode!=="new"?storedChainClient(stored.origin):chainClient();let result:NativeTransferOutboxEntry;
      if(mode==="new"||mode==="done"){
        const payBinding=await activeLease.step(()=>walletPayFlow.hasRetainedPayment(request.account));
        if(payBinding)throw new Error("This account has a retained Pay payment. Complete its invoice review and receipt before starting another transfer.");
      }
      if(mode==="done"){
        if(!stored)throw new Error("Stored transfer is unavailable");
        result=await nativeOutbox.acknowledge(request.account,stored.hash,activeLease.assert);
      }else if(mode==="check"){
        if(!stored)throw new Error("Stored transfer is unavailable");
        result=await nativeOutbox.checkStatus(request.account,stored.hash,client,activeLease.assert);
      }else if(mode==="retry"){
        if(!stored)throw new Error("Stored transfer is unavailable");
        if(await activeLease.step(()=>walletPayFlow.hasSignedRetainedPayment(request.account)))throw new Error("This signed Pay payment requires its original account-session review. Checking the original transaction remains available; no replacement was signed.");
        result=await nativeOutbox.retry(request.account,stored.hash,client,activeLease.assert,()=>authorizeLocalKeyUse("transaction-retry"));
      }else{
        result=await nativeOutbox.sendNew(request.account,client,activeLease.assert,
          ()=>prepareNativeTransfer(request,activeLease,client,repository,()=>authorizeLocalKeyUse("transaction-sign")));
      }
      // The outbox records late network facts even when this screen has closed.
      // A cancelled lease only suppresses UI/callback updates, never that write.
      activeLease.assert();if(!currentAction())return;setStored(result.phase==="done"?null:result);if(result.phase==="observed"||result.phase==="accepted")onSent();if(mode==="done")dismiss();
    }catch(caught){if(currentAction()&&(lease?.isCurrent()||!lease)){setError(message(caught));try{const value=await nativeOutbox.read(request.account);if(currentAction()&&(lease?.isCurrent()||!lease)){setStored(value?.phase==="done"?null:value);setLoaded(true)}}catch{if(currentAction()&&(lease?.isCurrent()||!lease))setLoaded(false)}}}
    finally{const owns=action.finish();if(owns&&(!lease||lease.ownsScope()))setBusy(false);lease?.finish()}
  };
  const problem=error?<><Text style={styles.error}>{needsOfflineKeyRecovery(error)?walletCopy(locale,"Key protection needs recovery"):networkRecoveryCopy(locale,error)}</Text><RecoveryRequiredNotice error={error}/></>:null;
  const title=stored?walletCopy(locale,stored.phase==="accepted"?"Transfer durably confirmed":"Stored transfer needs confirmation"):review?"Send Review":"Send YNXT";
  return <Modal visible={visible} transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title={title} close={dismiss}>{!loaded?<><Text style={styles.sheetText}>{walletCopy(locale,"Checking the stored transfer before allowing a new signature.")}</Text>{problem}<SecondaryButton label={walletCopy(locale,"Reload stored transfer")} disabled={busy} onPress={()=>{if(ownsView())setReload(value=>value+1)}}/></>:stored?<>
    <ReviewRow label={translate(locale,"account")} value={stored.account}/><ReviewRow label="To" value={ynxAddressFromEVM(stored.transaction.to)}/><ReviewRow label="Amount" value={`${stored.transaction.amount} YNXT`}/><ReviewRow label="Network fee" value={`${stored.transaction.fee} YNXT`}/><ReviewRow label="Nonce" value={String(stored.transaction.nonce)}/><ReviewRow label="Transaction" value={stored.hash}/><ReviewRow label="RPC" value={stored.origin}/>
    <Text style={styles.sheetText}>{prepared?.notice??(stored.localRetention?(locale.startsWith("zh")?"原签名结果仅保留在本次运行中，尚未确认保存成功。退出程序可能丢失原文；重启后的未知记录仍会阻止重新签名。请勿重发或另签替代交易。":"The original signed result is retained only in this running Wallet. Durable saving failed. Quitting may lose these bytes; the cold unknown record still blocks replacement signing. Do not resend or sign a replacement."):walletCopy(locale,stored.phase==="accepted"?"This mined transfer is covered by the node’s verified local snapshot checkpoint. This is not a consensus finality claim. Done acknowledges this result before another transfer can be signed.":stored.phase==="observed"||stored.replayed!==null?"The node reported this exact transfer as accepted. Durable confirmation is still unavailable. Keep this original transaction; do not create a replacement.":stored.phase==="prepared"?"The signed transfer was saved before sending. Closing Wallet preserves it. Review and authorize sending these same bytes.":"This transfer may already have reached the node. Its outcome is not durably confirmed. Closing or restarting Wallet preserves the original transaction."))}</Text>
    {stored.localRetention?<View><Text accessibilityRole="alert" style={styles.error}>{locale.startsWith("zh")?"仅本次运行中保留 · 不是节点的内存状态":"Retained in this process only · not node memory state"}</Text>{stored.localRetention.originalCause?<ReviewRow label={locale.startsWith("zh")?"原操作原因":"Original operation cause"} value={stored.localRetention.originalCause.message}/>:null}{stored.localRetention.storageCause?<ReviewRow label={locale.startsWith("zh")?"保存失败原因":"Storage failure cause"} value={stored.localRetention.storageCause.message}/>:null}</View>:null}
    {stored.phase==="pending_durable"?<InfoCard title={walletCopy(locale,"Awaiting a mined block")} body={walletCopy(locale,"The node has saved the pending transfer locally. It has not confirmed mined inclusion. Keep this transaction and check again.")}/>:stored.phase==="memory_only"?<InfoCard title={walletCopy(locale,"Local durability unavailable")} body={walletCopy(locale,"This node only reports memory state. The original transfer remains unconfirmed and stored.")}/>:stored.phase==="not_found"?<InfoCard title={walletCopy(locale,"Transaction not observed by this node")} body={walletCopy(locale,"Not found does not prove rejection or allow a replacement transaction. Keep the original and check again.")}/>:stored.phase==="unsupported"?<InfoCard title={walletCopy(locale,"Durability capability unavailable")} body={walletCopy(locale,"This node does not provide the required versioned durability capability. The original transfer stays unconfirmed.")}/>:null}
    {problem}{stored.localRetention?null:stored.phase==="accepted"?<Button label="Done" disabled={busy} onPress={()=>void act("done")}/>:<><Button label={walletCopy(locale,busy?"Waiting for the original transaction…":"Check transaction status")} disabled={busy} onPress={()=>void act("check")}/>{canSubmitFirst?<SecondaryButton label={locale.startsWith("zh")?"审核并首次提交已保存的交易":"Review and submit saved transaction for the first time"} disabled={busy} onPress={()=>void act("retry")}/>:<Text style={styles.sheetText}>{locale.startsWith("zh")?"仅可按原交易哈希查询，请勿再次付款。":"Check the original transaction hash only. Do not pay again."}</Text>}</>}<SecondaryButton label={stored.localRetention?(locale.startsWith("zh")?"关闭此窗口（不退出 Yank）":"Close this window (keep Yank running)"):walletCopy(locale,"Close and keep transfer")} onPress={dismiss}/>
  </>:review?<><ReviewRow label="From" value={`${account.label}\n${account.account}`}/><ReviewRow label="To" value={to}/><ReviewRow label="Amount" value={`${amount} YNXT`}/><ReviewRow label="Network fee" value="1 YNXT"/><ReviewRow label="Network" value="ynx_6423-1"/><InfoCard title="Final biometric confirmation" body="Wallet will fetch the current authoritative nonce and balance, sign the exact canonical transfer, store and verify its original bytes, and POST it only to the configured YNX RPC origin."/>{problem}<SecondaryButton label="Edit transfer" disabled={busy} onPress={()=>{if(!ownsView())return;invalidateDraft();cancelInput();setReview(false)}}/><Button label={busy?"Signing and broadcasting…":"Sign and broadcast"} disabled={busy||!valid} onPress={()=>void act("new")}/></>:<><Text style={styles.sheetText}>{walletCopy(locale,"Copy a receiving link from a QR code, then paste it here.")}</Text>{problem}<SecondaryButton label={walletCopy(locale,pasting?"Reading clipboard…":"Paste address or receiving link")} disabled={pasting||busy} onPress={()=>void pasteRecipient()}/>{recipientAdded?<InfoCard title="YNX Testnet · YNXT" body={walletCopy(locale,"Recipient added. Enter an amount and review the transfer.")}/>:null}<Field label={walletCopy(locale,"Recipient ynx1 address")} value={to} onChangeText={changeRecipient}/><Field label={walletCopy(locale,"Whole YNXT amount")} value={amount} onChangeText={changeAmount}/><Button label={walletCopy(locale,"Review transfer")} disabled={!valid||pasting||busy} onPress={()=>{if(!ownsView())return;invalidateDraft();cancelInput();setReview(true)}}/></>}</Sheet></Modal>
}

function NativeTransferHistoryModal({account,close}:{account:WalletAccount;close:()=>void}){
  const locale=useContext(WalletLocaleContext),scope=useOperationScope(true,account.account);
  const gate=useModalActionGate(account.account);
  const [records,setRecords]=useState<readonly NativeTransferHistoryRecord[]>([]),[cursor,setCursor]=useState<string|null>(null),[loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
  const [local,setLocal]=useState<{hash:string;origin:string;done:boolean}|"unknown"|null>(null);
  const [details,setDetails]=useState<{value:SavedNativeTransferDetails;generation:number}|null>(null),[detailsError,setDetailsError]=useState(false);
  const operations=useWalletOperations(),generation=operations.capture(),mounted=useRef(true),currentLocal=useRef(local);currentLocal.current=local;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
  useEffect(()=>operations.subscribe(()=>{setDetails(null);setDetailsError(false)}),[operations]);
  const c=(en:string,_zh:string)=>walletAppFlowCopy(locale,en);
  const dismiss=()=>{gate.close();scope.cancel();close()};
  const load=async(more:boolean)=>{const action=gate.acquire();if(!action)return;let lease:WalletOperationLease|undefined;setBusy(true);setError(null);setDetails(null);setDetailsError(false);try{
    lease=scope.begin({account:account.account});
    if(offlineQA&&!more){
      try{
        const current=await nativeOutbox.read(account.account);lease.assert();
        if(current&&current.account!==account.account)throw Error("Unexpected local account");
        setLocal(current?{hash:current.hash,origin:current.origin,done:current.phase==="done"}:null);
      }catch{lease.assert();setLocal("unknown")}
    }
    const page=await nativeOutbox.history(account.account,lease.assert,more?cursor:null,10,offlineQA?"read-only":"archive");lease.assert();
    if(more&&page.records.some(item=>records.some(prior=>prior.hash===item.hash)))throw new Error("Repeated history page");
    setRecords(previous=>more?[...previous,...page.records]:page.records);setCursor(page.nextCursor);setLoaded(true);
  }catch{if(action.isCurrent()&&(!lease||lease.isCurrent()))setError(c("Saved transfers could not be verified. Existing records and the original transfer remain protected. Try again; no replacement is permitted.","暂时无法核对转账记录。已有记录和原交易仍受保护。请重试，不可签署替代交易。"))}finally{const owns=action.finish();if(owns&&(!lease||lease.ownsScope()))setBusy(false);lease?.finish()}};
  const readDetails=async(reviewed:Exclude<typeof local,"unknown"|null>)=>{
    const current=()=>mounted.current&&operations.capture()===generation&&operations.selectedAccount()===account.account&&operations.isUnlocked()&&operations.isActive()&&
      AppState.currentState==="active"&&currentLocal.current===reviewed;
    if(!offlineQA||!current())return;
    const action=gate.acquire();if(!action)return;
    let lease:WalletOperationLease|undefined;setBusy(true);setDetails(null);setDetailsError(false);
    try{
      lease=scope.begin({account:account.account});const originalLease=lease;
      const guard=()=>{originalLease.assert();if(!action.isCurrent()||!current())throw Error("SAVED_NATIVE_VIEW_RETIRED")};
      const value=await readSavedNativeTransferDetails(nativeOutbox,{account:account.account,hash:reviewed.hash,origin:reviewed.origin},guard);guard();
      setDetails({value,generation});
    }catch{if(action.isCurrent()&&current()&&(!lease||lease.ownsScope()))setDetailsError(true)}
    finally{if(action.finish()&&(!lease||lease.ownsScope()))setBusy(false);lease?.finish()}
  };
  const visibleDetails=details?.generation===operations.capture()&&details.value.account===account.account&&operations.selectedAccount()===account.account&&
    operations.isUnlocked()&&operations.isActive()&&AppState.currentState==="active"?details.value:null;
  useEffect(()=>{void load(false);return()=>scope.cancel()},[account.account,scope]);
  return <Modal visible transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title={c("Confirmed transfer history","已确认转账记录")} close={dismiss}>
    <ReviewRow label={c("Account","账户")} value={account.account}/><InfoCard title={c("Verified history saved on this device","本设备保存的已核对记录")} body={offlineQA?walletDashboardCopy(locale,"localHistory"):c("These original transfers were acknowledged after a verified local snapshot checkpoint. This is not consensus finality or complete chain history. Incoming transfers and older records never saved by this device are not implied. Unresolved transfers remain in Review stored transfer.","以下原交易经本地快照持久性核验后由你确认。此记录不代表共识最终确认或完整链上历史，也不包含本设备从未保存的收款及更早交易。未确认交易仍保留在原交易核对入口。")}/>
    {local==="unknown"?<Text accessibilityRole="alert" style={styles.error}>{walletDashboardCopy(locale,"unknown")}</Text>
      :local&&(!local.done||!records.some(item=>item.hash===local.hash))?<View style={styles.auditRow}>
        <Text style={styles.infoTitle}>{local.done?c("Verified history saved on this device","本设备保存的已核对记录"):walletDashboardCopy(locale,"unknown")}</Text>
        <ReviewRow label={c("Original transaction","原交易")} value={local.hash}/>
        <ReviewRow label={c("RPC origin","RPC 来源")} value={local.origin}/>
        <SecondaryButton label={savedNativeTransferCopy(locale,"open")} disabled={busy} onPress={()=>void readDetails(local)}/>
      </View>:null}
    {detailsError?<Text accessibilityRole="alert" style={styles.error}>{savedNativeTransferCopy(locale,"failed")}</Text>:null}
    {visibleDetails?<View style={styles.auditRow}>
      <Text style={styles.infoTitle}>{savedNativeTransferCopy(locale,"title")}</Text>
      <Text style={styles.infoBody}>{savedNativeTransferCopy(locale,"note")}</Text>
      <ReviewRow label={c("Account","账户")} value={visibleDetails.account}/>
      <ReviewRow label={c("Original transaction","原交易")} value={visibleDetails.hash}/>
      <ReviewRow label={c("Recipient","收款地址")} value={visibleDetails.to}/>
      <ReviewRow label={c("Amount / fee","金额 / 手续费")} value={visibleDetails.amount+" / "+visibleDetails.fee+" YNXT"}/>
      <ReviewRow label="Nonce" value={visibleDetails.nonce}/>
      <ReviewRow label={c("RPC origin","RPC 来源")} value={visibleDetails.origin}/>
      <ReviewRow label={savedNativeTransferCopy(locale,"status")} value={savedNativeTransferPhase(locale,visibleDetails.localPhase)}/>
      <ReviewRow label={savedNativeTransferCopy(locale,"source")} value={savedNativeTransferCopy(locale,visibleDetails.retention==="process-only"?"process":"stored")}/>
      <ReviewRow label={savedNativeTransferCopy(locale,"created")} value={formatDateTime(locale,visibleDetails.createdAt)}/>
      <ReviewRow label={savedNativeTransferCopy(locale,"updated")} value={formatDateTime(locale,visibleDetails.updatedAt)}/>
      <SecondaryButton label={savedNativeTransferCopy(locale,"hide")} onPress={()=>setDetails(null)}/>
    </View>:null}
    {!loaded&&!error?<Text style={styles.sheetText}>{c("Reading saved transfer records…","正在读取已保存转账记录…")}</Text>:null}{loaded&&records.length===0&&(!local||local==="unknown"||!local.done)?<Text style={styles.sheetText}>{c("No confirmed outgoing transfers saved for this account on this device.","本设备尚无此账户已保存的确认转出记录。")}</Text>:null}
    {records.map(record=><View key={record.hash} style={styles.auditRow}><ReviewRow label={c("Recipient","收款地址")} value={record.to}/><ReviewRow label={c("Amount / fee","金额 / 手续费")} value={`${record.amount} / ${record.fee} YNXT`}/><ReviewRow label={c("Original transaction","原交易")} value={record.hash}/><ReviewRow label={c("Nonce / block","序号 / 区块")} value={`${record.nonce} / ${record.blockNumber}`}/><ReviewRow label={c("RPC origin","RPC 来源")} value={record.origin}/><ReviewRow label={c("Checkpoint checked at","检查点核对时间")} value={formatDateTime(locale,record.verifiedAt)}/></View>)}
    {error?<Text accessibilityRole="alert" style={styles.error}>{error}</Text>:null}<Button label={c(busy?"Reading history…":"Refresh saved transfers",busy?"正在读取记录…":"刷新已保存转账")} disabled={busy} onPress={()=>void load(false)}/>{cursor?<SecondaryButton label={c("Older transfers","更早的转账")} disabled={busy} onPress={()=>void load(true)}/>:null}
  </Sheet></Modal>;
}

function WalletPayHistoryModal({account,close}:{account:WalletAccount;close:()=>void}){
  const locale=useContext(WalletLocaleContext),scope=useOperationScope(true,account.account);
  const integration=useContext(WalletSignedPayIntegrationContext);
  const gate=useModalActionGate(account.account);
  const [receipts,setReceipts]=useState<readonly WalletPayReceipt[]>([]),[cursor,setCursor]=useState<string|null>(null),[loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
  const [recovery,setRecovery]=useState<WalletPayReview|null>(null);
  const [signedHistory,setSignedHistory]=useState(false);
  const [reference,setReference]=useState(""),[found,setFound]=useState<WalletPayReceipt|null>(null);
  const [recordsIncomplete,setRecordsIncomplete]=useState(false);
  const recordsState=useMemo(()=>({complete:false}),[account.account,scope]);
  const c=(en:string,_zh:string)=>walletAppFlowCopy(locale,en);
  const dismiss=()=>{recordsState.complete=false;gate.close();scope.cancel();close()};
  const find=async(input:string)=>{
    const action=gate.acquire();if(!action)return;
    let lease:WalletOperationLease|undefined;
    setFound(null);setError(null);setBusy(true);
    try{
      lease=scope.begin({account:account.account});
      const saved=await walletPayFlow.findReceipt(account.account,input,lease.assert);lease.assert();
      if(!saved)throw Error("PAY_LOCAL_RECEIPT_UNAVAILABLE");
      if(action.isCurrent())setFound(saved);
    }catch{
      if(action.isCurrent()&&(!lease||lease.isCurrent()))setError(c("Saved receipts could not be verified. Original records are kept; this does not permit paying again.","暂时无法核对已保存收据。原记录仍被保留，不代表可以重新付款。"));
    }finally{
      const owns=action.finish();if(owns&&(!lease||lease.ownsScope()))setBusy(false);lease?.finish();
    }
  };
  const load=async(more:boolean)=>{
    const action=gate.acquire();if(!action)return;
    let lease:WalletOperationLease|undefined;setBusy(true);setError(null);setFound(null);setReference("");setRecordsIncomplete(true);recordsState.complete=false;setRecovery(null);
    try{
      lease=scope.begin({account:account.account});
      const guard=()=>{lease!.assert();if(!action.isCurrent())throw Error("PAY_HISTORY_VIEW_CLOSED")};
      const result=await readWalletPayLocalRecords(walletPayFlow,account.account,guard,more?cursor:null,more?receipts:[]);guard();
      setRecovery(result.recovery.status==="verified"?result.recovery.value:null);
      if(result.history.status==="verified"){
        const page=result.history.value;setReceipts(previous=>more?[...previous,...page.receipts]:page.receipts);setCursor(page.nextCursor);setLoaded(true);
      }
      recordsState.complete=result.complete;setRecordsIncomplete(!result.complete);
      if(!result.complete)setError(walletPayLocalRecoveryCopy(locale));
    }catch{if(action.isCurrent()&&(!lease||lease.isCurrent()))setError(c("Saved receipts could not be verified. Original records are kept; this does not permit paying again.","暂时无法核对已保存收据。原记录仍被保留，不代表可以重新付款。"))}
    finally{const owns=action.finish();if(owns&&(!lease||lease.ownsScope()))setBusy(false);lease?.finish()}
  };
  useEffect(()=>{setFound(null);setReference("");setRecovery(null);setReceipts([]);setCursor(null);setLoaded(false);void load(false);return()=>scope.cancel()},[account.account,scope]);
  const recover=async(mode:"check"|"done")=>{if(offlineQA||!recordsState.complete||!recovery?.hash||!recovery.actions.includes(mode))return;const action=gate.acquire();if(!action)return;const reviewedHash=recovery.hash;recordsState.complete=false;setRecordsIncomplete(true);let lease:WalletOperationLease|undefined;setBusy(true);setError(null);setFound(null);setReference("");try{lease=scope.begin({account:account.account});
    if(mode==="check")await walletPayFlow.checkOriginal(account.account,chainClient(),lease.assert,recovery);
    else await walletPayFlow.acknowledgeSettled(account.account,reviewedHash,lease.assert);
    const guard=()=>{lease!.assert();if(!action.isCurrent())throw Error("PAY_HISTORY_VIEW_CLOSED")};guard();
    const result=await readWalletPayLocalRecords(walletPayFlow,account.account,guard);guard();
    setRecovery(result.recovery.status==="verified"?result.recovery.value:null);
    if(result.history.status==="verified"){const page=result.history.value;setReceipts(page.receipts);setCursor(page.nextCursor);setLoaded(true)}
    recordsState.complete=result.complete;setRecordsIncomplete(!result.complete);
    if(!result.complete)setError(walletPayLocalRecoveryCopy(locale));
  }catch{if(action.isCurrent()&&(!lease||lease.isCurrent()))setError(c("Recovery could not be verified. Keep the original payment and try again; no replacement was signed.","恢复结果暂时无法核对。请保留原付款后重试，未签署替代交易。"))}finally{const owns=action.finish();if(owns&&(!lease||lease.ownsScope()))setBusy(false);lease?.finish()}};
  return <Modal visible transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title={c("Pay payment receipts","Pay 付款收据")} close={dismiss}>
    <ReviewRow label={c("Account","账户")} value={account.account}/><InfoCard title={c("Verified records on this device","本设备经核对的记录")} body={c("Every listed receipt binds the original signed transfer, local durability checkpoint and matching invoice settlement. A local checkpoint is not consensus finality. Records on other devices are not implied.","每张收据均绑定原签名交易、本地持久性检查点和相符的发票结算。本地检查点不代表共识最终确认，也不代表其他设备的记录。")}/>
    {recovery?<View style={styles.auditRow}><Text style={styles.infoTitle}>{c("Retained payment recovery","保留付款恢复")}</Text><ReviewRow label={c("Invoice / merchant","发票 / 商家")} value={`${recovery.invoice.id}\n${recovery.invoice.merchant}`}/><ReviewRow label={c("Recipient","收款地址")} value={recovery.invoice.payoutAddress}/><ReviewRow label={c("Amount / fee","金额 / 手续费")} value={`${recovery.invoice.amount} / 1 YNXT`}/><ReviewRow label={c("Original transaction","原交易")} value={recovery.hash!}/>
      {recovery.state==="settlement_unknown"?<Text accessibilityRole="alert" style={styles.error}>{c("Settlement outcome unknown. Keep the original transaction. Do not pay again.","结算结果未知。请保留原交易，勿重复付款。")}</Text>:
      <InfoCard title={c(recovery.state==="settled"?"Settlement verified":recovery.state==="settlement_pending"?"Settlement still required":recovery.state==="original_unavailable"?"Original journal unavailable":"Original transfer unconfirmed",recovery.state==="settled"?"结算已核对":recovery.state==="settlement_pending"?"仍需核对结算":recovery.state==="original_unavailable"?"原交易日志不可用":"原交易尚未确认")} body={offlineQA?walletDashboardCopy(locale,"localOnly"):c(recovery.state==="settled"?"Review this exact invoice and hash before saving its receipt. Archiving releases the retained journal only after the receipt is stored and verified.":recovery.state==="settlement_pending"?"Native durability alone is not invoice settlement. The original payment remains protected; settlement submission awaits the trusted Pay account-session integration.":"Keep this original payment. Checking reads its original hash only; it does not sign, resend, replace or settle a payment.",recovery.state==="settled"?"请核对这张发票和原交易哈希，再保存收据。仅在收据保存并核对后，归档才会释放保留日志。":recovery.state==="settlement_pending"?"原生交易持久性不等于发票结算。原付款仍受保护；结算提交等待可信 Pay 账户会话接入。":"请保留原付款。查询只读取原交易哈希，不签名、重发、替换或结算付款。")}/>}
      {!offlineQA&&!recordsIncomplete&&recovery.actions.includes("check")?<Button label={c("Check original payment","查询原付款")} disabled={busy} onPress={()=>void recover("check")}/>:null}{!offlineQA&&!recordsIncomplete&&recovery.actions.includes("done")?<Button label={c("Save reviewed receipt and finish","保存已核对收据并完成")} disabled={busy} onPress={()=>void recover("done")}/>:null}
    </View>:null}
    <Text style={styles.fieldLabel}>{c("Invoice ID, link or original transaction hash","发票号、发票链接或原交易哈希")}</Text>
    <TextInput accessibilityLabel={c("Invoice ID, link or original transaction hash","发票号、发票链接或原交易哈希")}
      style={styles.input} autoCorrect={false} autoCapitalize="none" editable={!busy} value={reference}
      onChangeText={value=>{setReference(value);setFound(null);setError(null)}}/>
    <SecondaryButton label={c("Find receipt on this device","在本机查找收据")} disabled={busy||!reference} onPress={()=>void find(reference)}/>
    {!reference&&!recovery&&!error&&!recordsIncomplete&&loaded&&receipts.length===0?<Text style={styles.sheetText}>{c("No saved payment receipts for this account on this device.","本设备尚无此账户的已保存付款收据。")}</Text>:null}
    {(found?[found]:reference?[]:receipts).map(receipt=><View key={receipt.binding.hash} style={styles.auditRow}><Text style={styles.infoTitle}>{receipt.binding.invoice.merchant}</Text><ReviewRow label={c("Invoice","发票")} value={receipt.binding.invoice.id}/><ReviewRow label={c("Recipient","收款地址")} value={receipt.binding.invoice.payoutAddress}/><ReviewRow label={c("Amount / fee","金额 / 手续费")} value={`${receipt.binding.invoice.amount} / 1 YNXT`}/><ReviewRow label={c("Original transaction","原交易")} value={receipt.binding.hash}/><ReviewRow label={c("Settlement","结算")} value={receipt.binding.settlement!.id}/><ReviewRow label={c("Time","时间")} value={formatDateTime(locale,receipt.binding.settlement!.createdAt)}/></View>)}
    {error?<Text accessibilityRole="alert" style={styles.error}>{error}</Text>:null}<Button label={c(busy?"Reading receipts…":loaded?"Refresh receipts":"Read saved receipts",busy?"正在读取收据…":loaded?"刷新收据":"读取已保存收据")} disabled={busy} onPress={()=>void load(false)}/>{!reference&&cursor?<SecondaryButton label={c("Older receipts","更早的收据")} disabled={busy} onPress={()=>void load(true)}/>:null}
    {!offlineQA&&integration?<SecondaryButton label={c("Signed Pay receipts and recovery","签名 Pay 收据与恢复")} disabled={busy} onPress={()=>setSignedHistory(true)}/>:null}
    {!offlineQA&&signedHistory&&integration?<WalletSignedPayModal account={account} invoiceID={null} integration={integration} close={()=>setSignedHistory(false)}/>:null}
  </Sheet></Modal>;
}

function WalletInvoiceReferenceModal({account,invoiceID,close}:{account:WalletAccount;invoiceID:string;close:()=>void}){
  const integration=useContext(WalletSignedPayIntegrationContext);
  return integration?<WalletSignedPayModal account={account} invoiceID={invoiceID} integration={integration} close={close}/>:<WalletLegacyInvoiceReferenceModal account={account} invoiceID={invoiceID} close={close}/>;
}
function WalletLegacyInvoiceReferenceModal({account,invoiceID,close}:{account:WalletAccount;invoiceID:string;close:()=>void}){
  const locale=useContext(WalletLocaleContext),scope=useOperationScope(true,account.account);
  const gate=useModalActionGate(account.account);
  const [invoice,setInvoice]=useState<WalletPayInvoice|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
  const c=(en:string,_zh:string)=>walletAppFlowCopy(locale,en);
  const dismiss=()=>{gate.close();scope.cancel();close()};
  const load=async()=>{const action=gate.acquire();if(!action)return;let lease:WalletOperationLease|undefined;setBusy(true);setError(null);setInvoice(null);try{lease=scope.begin({account:account.account});const result=await new WalletPayInvoiceClient().invoice(invoiceID,lease.assert);lease.assert();setInvoice(result)}catch{if(action.isCurrent()&&(!lease||lease.isCurrent()))setError(c("The invoice could not be verified at the configured Pay service. Nothing was signed. Try again or cancel.","无法在指定 Pay 服务核对发票，未签署任何付款。请重试或取消。"))}finally{const owns=action.finish();if(owns&&(!lease||lease.ownsScope()))setBusy(false);lease?.finish()}};
  return <Modal visible transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title={c("Review invoice reference","核对发票编号")} close={dismiss}>
    <ReviewRow label={c("Invoice","发票")} value={invoiceID}/><ReviewRow label={c("Selected account","当前账户")} value={account.account}/>
    <InfoCard title={c("A QR code is not payment authorization","二维码不是付款授权")} body={c("Only the invoice reference was read. QR-provided URLs, amounts and signing keys are not trusted. This view queries the configured Pay service and does not sign or transfer assets.","仅读取发票编号，不信任二维码中的服务地址、金额或签名公钥。此页面仅查询指定 Pay 服务，不签名、不转账。")}/>
    {invoice?<><ReviewRow label={c("Reported merchant","服务返回的商家")} value={invoice.merchant}/><ReviewRow label={c("Reported recipient","服务返回的收款地址")} value={invoice.payoutAddress}/><ReviewRow label={c("Reported amount","服务返回的金额")} value={`${invoice.amount} YNXT`}/><ReviewRow label={c("Expires","到期时间")} value={invoice.dueAt}/><ReviewRow label={c("Service status","服务状态")} value={invoice.status}/><InfoCard title={c("Payment verification is not complete","付款信任核验尚未完成")} body={c("This service projection is not a trusted signed merchant invoice or a payment receipt. Payment remains unavailable until the trusted merchant policy and account-bound Pay session are verified.","服务返回的信息不等于经信任策略核验的商家签名发票，也不是付款收据。商家信任策略及当前账户 Pay 会话核验完成前不可付款。")}/></>:null}
    {error?<Text accessibilityRole="alert" style={styles.error}>{error}</Text>:null}<Button label={c(busy?"Checking invoice…":"Check at Pay service",busy?"正在核对发票…":"在 Pay 服务查询")} disabled={busy} onPress={()=>void load()}/><SecondaryButton label={c("Cancel without payment","取消，不付款")} onPress={dismiss}/>
  </Sheet></Modal>;
}

type SignedPayQuoteReview=Readonly<{verified:ReturnType<typeof verifyWalletPayQuote>;authority:WalletPayAuthorityLease;session:ProductSessionV2}>;
function WalletSignedPayModal({account,invoiceID,integration,close}:{account:WalletAccount;invoiceID:string|null;integration:WalletSignedPayIntegration;close:()=>void}){
  const retentionCopy=(en:string,zh:string)=>locale.startsWith("zh")?zh:en;
  const locale=useContext(WalletLocaleContext),operations=useWalletOperations(),scope=useOperationScope(true,account.account),gate=useModalActionGate(account.account);
  const integrationRef=useRef(integration);integrationRef.current=integration;
  const [quote,setQuote]=useState<SignedPayQuoteReview|null>(null),[recovery,setRecovery]=useState<SignedPayRecovery|null>(null);
  const [historyError,setHistoryError]=useState<string|null>(null);
  const [receipts,setReceipts]=useState<readonly WalletSignedPayReceipt[]>([]),[cursor,setCursor]=useState<string|null>(null),[loaded,setLoaded]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[time,setTime]=useState(Date.now());
  const c=(en:string,_zh:string)=>walletAppFlowCopy(locale,en);
  const dismiss=()=>{gate.close();scope.cancel();close()};
  const current=(lease:WalletOperationLease)=>{lease.assert();if(integrationRef.current!==integration)throw Error("PAY_PROTECTED_INTEGRATION_CHANGED")};
  const refreshSaved=async(lease:WalletOperationLease,more=false)=>{
    const guard=()=>current(lease);guard();
    const retained=await walletSignedPayFlow.recovery(account.account,integration.policy,guard);guard();
    if(retained?.localRetention){setRecovery(retained);setLoaded(true)}
    setHistoryError(null);
    try{
      const page=await walletSignedPayFlow.history(account.account,integration.policy,guard,more?cursor:null,10);guard();
      if(more&&page.receipts.some(item=>receipts.some(prior=>prior.record.transfer.hash===item.record.transfer.hash)))throw Error("Repeated signed receipt page");
      setRecovery(retained);setReceipts(previous=>more?[...previous,...page.receipts]:page.receipts);setCursor(page.nextCursor);setLoaded(true);
    }catch(caught){
      guard();if(!retained?.localRetention)throw caught;
      setHistoryError(message(caught).slice(0,2048));
    }
  };
  const readSaved=async(more=false)=>{
    const action=gate.acquire();if(!action)return;let lease:WalletOperationLease|undefined;setBusy(true);setError(null);
    try{lease=scope.begin({account:account.account});await refreshSaved(lease,more)}
    catch{if(action.isCurrent()&&(!lease||lease.isCurrent()))setError(c("Signed payment records could not be verified. Originals are kept; do not pay again.","暂时无法核对签名付款记录。原记录仍被保留，请勿再次付款。"))}
    finally{const owns=action.finish();if(owns&&(!lease||lease.ownsScope()))setBusy(false);lease?.finish()}
  };
  const loadQuote=async()=>{
    const action=gate.acquire();if(!action)return;let lease:WalletOperationLease|undefined;setBusy(true);setError(null);setQuote(null);
    try{
      if(!invoiceID||!/^inv_[a-f0-9]{20}$/.test(invoiceID))throw Error("PAY_SIGNED_INVALID_INVOICE");
      lease=scope.begin({account:account.account});const guard=()=>current(lease!);guard();
      const retained=await walletSignedPayFlow.recovery(account.account,integration.policy,guard);guard();
      if(retained){setRecovery(retained);return}
      const legacy=await walletPayFlow.read(account.account);guard();if(legacy)throw Error("Review the retained legacy Pay receipt before another payment.");
      const raw=await integration.getQuote(invoiceID,account.account,guard);guard();
      const verified=verifyWalletPayQuote(raw.invoice,raw.intent,integration.policy,guard);
      if(verified.invoice.id!==invoiceID)throw Error("PAY_EXPLICIT_REVIEW_MISMATCH");
      const authority=raw.authority;
      if(!authority||typeof authority.assertCurrent!=="function"||typeof authority.refresh!=="function"||typeof authority.verifyInvoicePayable!=="function")throw Error("PAY_CURRENT_AUTHORITY_REQUIRED");
      const session=parseProductSession(authority.session),snapshot=canonicalJSON(session);
      assertSignedPaySessionBinding(session,verified.intent,account.account);assertSignedPayExpectedPayer(verified.invoice,account.account);
      const quoteGuard=()=>{guard();authority.assertCurrent();const at=Date.now();if(canonicalJSON(parseProductSession(authority.session))!==snapshot||at<Date.parse(session.issuedAt)||at>=Math.min(Date.parse(session.expiresAt),Date.parse(verified.intent.quoteExpiresAt)))throw Error("PAY_CURRENT_AUTHORITY_CHANGED_OR_EXPIRED")};
      quoteGuard();const fresh=await authority.refresh();quoteGuard();if(canonicalJSON(parseProductSession(fresh))!==snapshot)throw Error("PAY_CURRENT_SESSION_CHANGED");
      await authority.verifyInvoicePayable(verified.invoice,verified.intent);quoteGuard();
      setQuote(Object.freeze({verified,authority,session}));setRecovery(null);setTime(Date.now());
    }catch(caught){if(action.isCurrent()&&(!lease||lease.isCurrent()))setError(message(caught))}
    finally{const owns=action.finish();if(owns&&(!lease||lease.ownsScope()))setBusy(false);lease?.finish()}
  };
  const approve=async()=>{
    if(!quote)return;const reviewed=quote,action=gate.acquire();if(!action)return;let lease:WalletOperationLease|undefined;setBusy(true);setError(null);
    try{
      lease=scope.begin({account:account.account});current(lease);reviewed.authority.assertCurrent();
      if(canonicalJSON(parseProductSession(reviewed.authority.session))!==canonicalJSON(reviewed.session))throw Error("PAY_CURRENT_SESSION_CHANGED");
      const chain=chainClient();await walletSignedPayFlow.payReviewed({rawInvoice:reviewed.verified.invoice,rawIntent:reviewed.verified.intent,reviewedIntentDigest:reviewed.verified.intentDigest,
        review:{account:account.account,accountPublicKey:account.accountPublicKey,to:reviewed.verified.intent.payoutAddress,amount:reviewed.verified.intent.amount},policy:integration.policy,authority:reviewed.authority,
        lease,chain,client:chain,repository,authorize:()=>authorizeLocalKeyUse("transaction-sign")});
      current(lease);setQuote(null);await refreshSaved(lease);
    }catch(caught){if(action.isCurrent()&&(!lease||lease.isCurrent())){setQuote(null);setError(message(caught));if(lease)try{await refreshSaved(lease)}catch{}}}
    finally{const owns=action.finish();if(owns&&(!lease||lease.ownsScope()))setBusy(false);lease?.finish()}
  };
  const recover=async(mode:"check"|"read-receipt"|"settle"|"done")=>{
    if(!recovery||!recovery.actions.includes(mode))return;const reviewed=recovery,action=gate.acquire();if(!action)return;let lease:WalletOperationLease|undefined;setBusy(true);setError(null);
    try{
      lease=scope.begin({account:account.account});const guard=()=>current(lease!);guard();
      if(mode==="check")await walletSignedPayFlow.checkOriginal(account.account,integration.policy,storedChainClient(reviewed.record.origin),guard,reviewed.record);
      else if(mode==="done")await walletSignedPayFlow.acknowledgeSettled(account.account,reviewed.record.transfer.hash,integration.policy,guard);
      else{const transport=await integration.getSettlementTransport(reviewed.record,guard);guard();
        if(mode==="settle")await walletSignedPayFlow.settleOriginal(account.account,integration.policy,guard,transport,reviewed.record);
        else await walletSignedPayFlow.readOriginalReceipt(account.account,integration.policy,guard,transport,reviewed.record);
      }
      guard();await refreshSaved(lease);
    }catch(caught){if(action.isCurrent()&&(!lease||lease.isCurrent()))setError(message(caught))}
    finally{const owns=action.finish();if(owns&&(!lease||lease.ownsScope()))setBusy(false);lease?.finish()}
  };
  useEffect(()=>operations.subscribe(()=>{scope.cancel();setQuote(null);setRecovery(null);setHistoryError(null);setReceipts([]);setCursor(null);setLoaded(false)}),[operations,scope]);
  useEffect(()=>{const timer=setInterval(()=>setTime(Date.now()),1000);return()=>clearInterval(timer)},[]);
  useEffect(()=>{scope.cancel();setQuote(null);setRecovery(null);setHistoryError(null);setReceipts([]);setCursor(null);setLoaded(false);void readSaved();return()=>scope.cancel()},[account.account,invoiceID,integration,scope]);
  return <Modal visible transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title={c("Signed Pay · review and recovery","签名 Pay · 核对与恢复")} close={dismiss}>
    <ReviewRow label={c("Selected account","当前账户")} value={account.account}/>
    <InfoCard title={c("Explicit review, then protected approval","先明确核对，再受保护地批准")} body={c("QR codes provide only an invoice reference. Protected merchant policy, current account session and canonical business checks are required. Opening this view never signs, transfers or settles.","二维码仅提供发票编号。必须核对独立商家信任策略、当前账户会话和权威业务状态。打开本页不会签名、转账或结算。")}/>
    {invoiceID?<ReviewRow label={c("Requested invoice","请求的发票")} value={invoiceID}/>:null}
    {quote?<View style={styles.auditRow}><ReviewRow label={c("Merchant","商家")} value={`${quote.verified.invoice.merchantName}\n${quote.verified.invoice.merchantId}`}/><ReviewRow label={c("Invoice","发票")} value={`${quote.verified.invoice.id}\n${quote.verified.invoice.centralInvoiceId}`}/><ReviewRow label={c("Recipient","收款地址")} value={quote.verified.intent.payoutAddress}/><ReviewRow label={c("Amount / fee / total","金额 / 手续费 / 合计")} value={`${quote.verified.intent.amount} / ${quote.verified.intent.fee} / ${quote.verified.intent.total} YNXT`}/><ReviewRow label={c("Quote expires","报价到期")} value={formatDateTime(locale,quote.verified.intent.quoteExpiresAt)}/><ReviewRow label={c("Full approved session expires","完整批准会话到期")} value={formatDateTime(locale,quote.session.expiresAt)}/><ReviewRow label={c("Exact reviewed intent","已核对的精确付款意图")} value={quote.verified.intentDigest}/>
      {quote.verified.invoice.baseAmount!==undefined?<ReviewRow label={c("Base amount / tip","原金额 / 小费")} value={`${quote.verified.invoice.baseAmount} / ${quote.verified.invoice.tipAmount} YNXT`}/>:null}
      {quote.verified.invoice.splitShareId?<ReviewRow label={c("Split payment / share","分账 / 份额")} value={`${quote.verified.invoice.splitPaymentId}\n${quote.verified.invoice.splitShareId}`}/>:null}
      {quote.verified.invoice.serviceBillId?<ReviewRow label={c("Service bill / evidence","服务账单 / 证据")} value={`${quote.verified.invoice.serviceBillId}\n${quote.verified.invoice.serviceEvidenceDigest}`}/>:null}
      <InfoCard title={c("Nothing has been signed or paid","尚未签名或付款")} body={c("Approve only this displayed invoice, recipient and total. System-protected key access follows. Closing preserves any original transaction already recorded; it does not reverse a submission.","仅批准当前显示的发票、收款地址和合计金额，之后才访问系统保护的密钥。关闭会保留已记录的原交易，不会撤销已发生的提交。")}/>
      <Button label={c("Approve this exact payment","批准这笔精确付款")} disabled={busy||time>=Math.min(Date.parse(quote.session.expiresAt),Date.parse(quote.verified.intent.quoteExpiresAt))} onPress={()=>void approve()}/><SecondaryButton label={c("Discard this quote without payment","放弃此报价，不付款")} disabled={busy} onPress={()=>setQuote(null)}/>
    </View>:null}
    {recovery?<View style={styles.auditRow}><Text style={styles.infoTitle}>{c("Original payment recovery","原付款恢复")}</Text><ReviewRow label={c("Original invoice / merchant","原发票 / 商家")} value={`${recovery.record.invoice.id}\n${recovery.record.invoice.merchantName}`}/><ReviewRow label={c("Recipient / amount","收款地址 / 金额")} value={`${recovery.record.invoice.payoutAddress}\n${recovery.record.intent.amount} YNXT`}/><ReviewRow label={c("Original transaction","原交易")} value={recovery.record.transfer.hash}/><InfoCard title={recovery.state==="settled"?c("Matching settlement retained","已保留相符结算"):c("Original outcome needs review","原结果仍需核对")} body={c("Checking observes the original hash only. Settlement actions use its retained intent and result, never another native transaction. An unknown response cannot permit paying again. A verified local checkpoint is not consensus finality.","查询只读取原交易哈希。结算继续使用保留的付款意图和结果，不另建原生交易。未知响应不代表可以再次付款。本地检查点核验不等于共识最终确认。")}/>
      {recovery.localRetention?<View><InfoCard title={retentionCopy("Original result retained in this running Wallet only","原结果仅保留在本次运行中")} body={retentionCopy("The complete signed payment result is readable, but durable saving failed. Quitting may lose it. No resend, replacement signature or settlement is permitted.","完整签名付款结果可读取，但尚未确认保存成功；退出程序可能丢失。禁止重发、另签替代交易或结算。")}/>{recovery.localRetention.originalCause?<ReviewRow label={retentionCopy("Original operation cause","原操作原因")} value={recovery.localRetention.originalCause.message}/>:null}{recovery.localRetention.storageCause?<ReviewRow label={retentionCopy("Storage failure cause","保存失败原因")} value={recovery.localRetention.storageCause.message}/>:null}<ReviewRow label={retentionCopy("Original payment signature","原付款签名")} value={recovery.record.paymentResult.walletSignature}/></View>:null}
      {!recovery.localRetention?recovery.actions.map(mode=><Button key={mode} label={c(mode==="check"?"Check original transaction":mode==="read-receipt"?"Read original settlement receipt":mode==="settle"?"Submit original settlement":"Save reviewed receipt and finish",mode==="check"?"查询原交易":mode==="read-receipt"?"读取原结算收据":mode==="settle"?"提交原付款结算":"保存已核对收据并完成")} disabled={busy||mode==="settle"&&time>=Math.min(Date.parse(recovery.record.intent.quoteExpiresAt),Date.parse(recovery.record.session.expiresAt))} onPress={()=>void recover(mode)}/>):null}
    </View>:null}
    {invoiceID&&!recovery&&!quote?<Button label={c("Read and review signed quote","读取并核对签名报价")} disabled={busy} onPress={()=>void loadQuote()}/>:null}
    {loaded&&!historyError&&!recovery?.localRetention&&receipts.length===0?<Text style={styles.sheetText}>{c("No signed Pay receipts saved for this account on this device.","本设备尚无此账户已保存的签名 Pay 收据。")}</Text>:null}
    {receipts.map(receipt=><View key={receipt.record.transfer.hash} style={styles.auditRow}><Text style={styles.infoTitle}>{receipt.record.invoice.merchantName}</Text><ReviewRow label={c("Invoice","发票")} value={receipt.record.invoice.id}/><ReviewRow label={c("Amount / fee","金额 / 手续费")} value={`${receipt.record.intent.amount} / ${receipt.record.intent.fee} YNXT`}/><ReviewRow label={c("Original transaction","原交易")} value={receipt.record.transfer.hash}/><ReviewRow label={c("Settlement receipt","结算收据")} value={`${receipt.settlement.receiptId}\n${receipt.settlement.auditId}`}/><ReviewRow label={c("Settlement time","结算时间")} value={formatDateTime(locale,receipt.settlement.committedAt)}/><Text style={styles.sheetText}>{c("Local native checkpoint and matching authenticated business receipt; not consensus finality or complete chain history.","本地原生检查点及相符的已认证业务收据；不代表共识最终确认或完整链上历史。")}</Text></View>)}
    {historyError?<View><Text accessibilityRole="alert" style={styles.error}>{retentionCopy("Saved receipt history could not be read. This does not invalidate the retained original result.","已保存收据历史暂时无法读取；这不影响当前保留的原结果。")}</Text><ReviewRow label={retentionCopy("History read error","历史读取错误")} value={historyError}/></View>:null}
    {error?<><Text accessibilityRole="alert" style={styles.error}>{error}</Text><RecoveryRequiredNotice error={error}/></>:null}
    <SecondaryButton label={c("Refresh saved original records","刷新已保存原记录")} disabled={busy} onPress={()=>void readSaved()}/>{cursor?<SecondaryButton label={c("Older signed receipts","更早的签名收据")} disabled={busy} onPress={()=>void readSaved(true)}/>:null}
    <SecondaryButton label={recovery?.localRetention?retentionCopy("Close this window (keep Yank running)","关闭此窗口（不退出 Yank）"):c("Close and keep original records","关闭并保留原记录")} onPress={dismiss}/>
  </Sheet></Modal>;
}

function EvmCompatibilityModal({visible,account,close}:{visible:boolean;account:WalletAccount;close:()=>void}){
  const from=evmAddressFromYNX(account.account),operations=useWalletOperations(),scope=useOperationScope(visible,account.account),copyScope=useOperationScope(visible,account.account);
  const simulationBusy=useRef(false),copyNoticeRevision=useRef(0);
  const[to,setTo]=useState(""),[data,setData]=useState("0x"),[valueWei,setValueWei]=useState("0"),[busy,setBusy]=useState(false),[copied,setCopied]=useState(false),[result,setResult]=useState<EvmSimulationResult|null>(null),[error,setError]=useState<string|null>(null);
  const clearResult=()=>{simulationBusy.current=false;copyNoticeRevision.current++;setBusy(false);setCopied(false);setResult(null);setError(null)};
  useEffect(()=>{scope.cancel();copyScope.cancel();setTo("");setData("0x");setValueWei("0");clearResult()},[visible,account.account,scope,copyScope]);
  useEffect(()=>operations.subscribe(()=>{clearResult()}),[operations]);
  useEffect(()=>()=>{copyNoticeRevision.current++},[]);
  const dismiss=()=>{scope.cancel();copyScope.cancel();clearResult();close()};
  const edit=(setValue:(value:string)=>void,value:string)=>{scope.cancel();simulationBusy.current=false;setBusy(false);setResult(null);setError(null);setValue(value.trim())};
  const valid=/^0x[0-9a-f]{40}$/.test(to)&&to!==from&&/^0x(?:[0-9a-f]{2})*$/.test(data)&&/^(0|[1-9][0-9]{0,77})$/.test(valueWei);
  const copy=async()=>{let lease:WalletOperationLease|undefined;try{lease=copyScope.begin({account:account.account,requireUnlocked:false});await lease.step(()=>copyPublicValueWithExpiry(Clipboard,from,{guard:lease!.assert}));lease.assert();const revision=++copyNoticeRevision.current;setCopied(true);setTimeout(()=>{if(copyNoticeRevision.current===revision)setCopied(false)},1500)}catch(caught){if(lease?.isCurrent())setError(message(caught))}finally{lease?.finish()}};
  const simulate=async()=>{
    if(simulationBusy.current||!visible||!valid)return;simulationBusy.current=true;let lease:WalletOperationLease|undefined;setBusy(true);setError(null);setResult(null);
    const input=Object.freeze({from,to,data,valueWei});
    try{lease=scope.begin({account:account.account,requireUnlocked:false});const current=lease;const next=await current.step(()=>evmSimulationClient().simulate(input,current.assert));current.assert();setResult(next)}
    catch(caught){if(!lease||lease.isCurrent())setError(message(caught))}
    finally{if(!lease||lease.ownsScope()){simulationBusy.current=false;setBusy(false)}lease?.finish()}
  };
  return <Modal visible={visible} transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title="0x EVM compatibility" close={dismiss}><ReviewRow label="Default Wallet identity" value={account.account}/><ReviewRow label="Derived 0x address" value={from}/><SecondaryButton label={copied?"0x address copied for 30 seconds":"Copy 0x address for 30 seconds"} onPress={()=>void copy()}/><InfoCard title="Read-only simulation boundary" body="Wallet verifies chain ID 6423, deployed contract code, eth_call and eth_estimateGas. This view never signs or broadcasts an EVM transaction."/><Field label="Contract address (lowercase 0x)" value={to} onChangeText={value=>edit(setTo,value)}/><Field label="Calldata (lowercase even-length hex)" value={data} onChangeText={value=>edit(setData,value)} multiline/><Field label="Native value in wei" value={valueWei} onChangeText={value=>edit(setValueWei,value)}/>{error?<Text style={styles.error}>{error}</Text>:null}{result?<><Text style={[styles.eyebrow,styles.sectionLabel]}>PRECISE SIMULATION REVIEW</Text><ReviewRow label="Status" value={result.truthfulStatus}/><ReviewRow label="Chain / block" value={`${result.chainId} / ${result.blockNumber}`}/><ReviewRow label="From" value={result.from}/><ReviewRow label="Contract" value={result.to}/><ReviewRow label="Method selector" value={result.methodSelector}/><ReviewRow label="Value" value={`${result.valueWei} wei`}/><ReviewRow label="Gas estimate" value={result.gasEstimate}/><ReviewRow label="Code" value={`${result.contractCodeBytes} bytes\n${result.contractCodeHash}`}/><ReviewRow label="Return data" value={result.returnData}/><ReviewRow label="Source / as of" value={`${result.source}\n${result.asOf}`}/><InfoCard title="Simulation is not execution" body="State, gas, code and return values can change before a separately reviewed transaction is signed. No success, settlement or receipt is claimed here."/></>:null}<Button label={busy?"Verifying RPC and simulating…":"Run read-only contract simulation"} disabled={busy||!valid} onPress={()=>void simulate()}/></Sheet></Modal>
}

function NativeContractModal({visible,account,close}:{visible:boolean;account:WalletAccount;close:()=>void}){
  const locale=useContext(WalletLocaleContext),scope=useOperationScope(visible,account.account);
  const [target,setTarget]=useState(""),[method,setMethod]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
  const [legacy,setLegacy]=useState(false);
  const [artifact,setArtifact]=useState<NativeContractArtifact|BFTNativeContract|null>(null),[result,setResult]=useState<NativeContractRead|BFTNativeContractRead|null>(null);
  const c=(en:string,_zh:string)=>walletAppFlowCopy(locale,en);
  const dismiss=()=>{scope.cancel();close()};
  useEffect(()=>{scope.cancel();setTarget("");setMethod("");setArtifact(null);setResult(null);setError(null);setBusy(false);setLegacy(false)},[visible,account.account,scope]);
  const run=async(read:boolean)=>{
    if(busy)return;let lease:WalletOperationLease|undefined;setBusy(true);setError(null);setResult(null);
    const request=Object.freeze({target,method,legacy});
    try{
      lease=scope.begin({account:account.account});const current=lease,client=new NativeContractClient(chainClient().origin);
      if(read){const next=await(request.legacy?client.read(request.target,request.method,current.assert):client.readBFT(request.target,request.method,current.assert));current.assert();setArtifact(next.artifact);setResult(next)}
      else{const next=await(request.legacy?client.lookup(request.target,current.assert):client.lookupBFT(request.target,current.assert));current.assert();setArtifact(next);setMethod("")}
    }catch(caught){if(!lease||lease.isCurrent())setError(caught instanceof NativeContractError&&caught.code==="NATIVE_CONTRACT_PURE_VIEW_ONLY"?
      c("Only read-only pure/view methods can be used here.","此处仅支持 pure/view 只读方法。"):
      caught instanceof NativeContractError&&caught.code==="NATIVE_CONTRACT_CALLDATA_REQUIRED"?c("This method needs ABI-encoded arguments. Enter its complete calldata before reading.","此方法需要 ABI 编码参数，请输入完整 calldata 后查询。"):
      c("The contract or its read result could not be verified. Check the address and method, then retry. Nothing was signed or sent.","无法核对合约或读取结果。请检查地址和方法后重试，未签署或发送任何交易。"))}
    finally{if(!lease||lease.ownsScope())setBusy(false);lease?.finish()}
  };
  const valid=/^0x[0-9a-f]{40}$/.test(target);
  const functions=artifact?("functions" in artifact?artifact.functions:bftNativeReadMethods(artifact)):[];
  return <Modal visible={visible} transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title={c("Native contract reads","原生合约查询")} close={dismiss}>
    <InfoCard title={c("Read existing contract capabilities","读取现有合约能力")} body={c("Wallet checks the YNX network and original contract metadata. It reads only declared pure/view methods, without keys, transfers or gas estimates. This is not a full Ethereum execution simulator.","Wallet 将核对 YNX 网络和原始合约信息，仅查询声明的 pure/view 方法，不读取密钥、不转账、不估算 gas。这不是完整以太坊执行模拟器。")}/>
    <Field label={c("Contract address (lowercase 0x)","合约地址（小写 0x）")} value={target} onChangeText={value=>{if(busy)return;setTarget(value.trim());setArtifact(null);setResult(null);setMethod("");setError(null)}}/>
    <SecondaryButton label={c(busy?"Checking contract…":"Load contract",busy?"正在核对合约…":"加载合约")} disabled={busy||!valid} onPress={()=>void run(false)}/>
    {artifact?<><ReviewRow label={c("Contract","合约")} value={artifact.name}/><ReviewRow label={c("Runtime","读取模式")} value={"artifactKind" in artifact&&artifact.artifactKind==="source-analyzer-artifact"?c("Local source analyzer · literal returns","本地源码分析器 · 字面值返回"):c("Pinned artifact · bounded bytecode subset","固定编译产物 · 受限字节码子集")}/>
      {functions.filter(row=>["pure","view"].includes(row.stateMutability)).map(row=><SecondaryButton key={row.signature} label={`${row.signature} · ${row.stateMutability}`} disabled={busy||("artifactKind" in artifact&&artifact.artifactKind==="pinned-solc-bytecode-artifact"&&!row.bytecodeSelectorMatched)} onPress={()=>{
        setMethod(legacy?(row.inputCount===0?row.signature:row.selector):row.selector+(row.inputCount===1?evmAddressFromYNX(account.account).slice(2).padStart(64,"0"):""));setResult(null);setError(null)}}/>)}
      {functions.every(row=>!["pure","view"].includes(row.stateMutability))?<Text style={styles.sheetText}>{c("This contract exposes no supported read-only method.","此合约未提供受支持的只读方法。")}</Text>:null}
      <Field label={legacy?c("Method signature or complete ABI calldata","方法签名或完整 ABI calldata"):c("Read-only ABI calldata · account queries use your selected address","只读 ABI calldata · 账户查询默认填写当前地址")} value={method} onChangeText={value=>{if(!busy){setMethod(value.trim());setResult(null);setError(null)}}} multiline/>
      <Button label={c(busy?"Reading…":"Read without signing",busy?"正在读取…":"只读查询，不签名")} disabled={busy||!valid||!method} onPress={()=>void run(true)}/>
      {"limitations" in artifact?artifact.limitations.map((limitation,index)=><Text key={index} style={styles.footnote}>{limitation}</Text>):<Text style={styles.footnote}>{c("Original bounded consensus runtime only; arbitrary bytecode execution and remote consensus proof are not claimed.","仅支持既有的受限共识运行时，不宣称任意字节码执行或远端共识证明。")}</Text>}
    </>:null}
    {error?<Text accessibilityRole="alert" style={styles.error}>{error}</Text>:null}
    {result?<>{result.returnValue!==null?<ReviewRow label={c("Return value","返回值")} value={result.returnValue}/>:null}<ReviewRow label={c("Encoded result","编码结果")} value={result.encodedResult}/><ReviewRow label={c("Execution evidence","执行依据")} value={"executionStatus" in result?result.executionStatus:c("Original bounded static-call interpreter","既有受限只读解释器")}/><ReviewRow label={c("Source / as of","来源 / 查询时间")} value={`${result.origin}\n${result.asOf}`}/><Text style={styles.footnote}>{c("Read-only local result. No transaction receipt or remote consensus proof is claimed.","这是本地只读结果，不代表交易收据或远端共识证明。")}</Text></>:null}
    <SecondaryButton label={legacy?c("Use BFT contract API","使用 BFT 合约接口"):c("Use legacy local contract API","使用原本地合约接口")} disabled={busy} onPress={()=>{scope.cancel();setLegacy(value=>!value);setArtifact(null);setResult(null);setMethod("");setError(null)}}/>
  </Sheet></Modal>;
}

function WalletCenter({visible,account,chainState,close,openAudit,retry}:{visible:boolean;account:WalletAccount;chainState:NativeChainState;close:()=>void;openAudit:()=>void;retry:()=>void}){
  const locale=useContext(WalletLocaleContext);
  const cancelSessions=useRef<()=>void>(()=>{});
  const dismiss=()=>{cancelSessions.current();close()};
  return <Modal visible={visible} transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title={yankTitle(walletCopy(locale,"Wallet Center"))} close={dismiss}><Text style={styles.eyebrow}>{walletCopy(locale,"ASSETS / ACTIVITY")}</Text><InfoCard title={chainState.account?`${chainState.account.balance} YNXT`:chainState.phase==="loading"?walletCopy(locale,"YNXT · loading"):chainState.phase==="unrecorded"?walletCopy(locale,"YNXT · no account record"):walletCopy(locale,"YNXT · unavailable")} body={chainState.phase==="loading"?walletCopy(locale,"Loading balance and nonce…"):chainState.phase==="unrecorded"?walletCopy(locale,"This address has no on-chain account record yet. Receive testnet YNXT to get started. Balance and nonce are not available yet."):chainState.phase==="failed"?networkRecoveryCopy(locale,chainState.error??walletCopy(locale,"Balance unavailable")):walletCopy(locale,"Authoritative nonce {nonce} on ynx_6423-1.",{nonce:chainState.account?.nonce??"—"})}/>{chainState.activityPhase==="loading"?<InfoCard title={walletCopy(locale,"Activity · loading")} body={walletCopy(locale,"Loading recent chain transactions…")}/>:chainState.activityPhase==="failed"?<InfoCard title={walletCopy(locale,"Activity · unavailable")} body={networkRecoveryCopy(locale,chainState.activityError??walletCopy(locale,"Recent transactions could not be loaded."))}/>:chainState.activity.length===0?<InfoCard title={walletCopy(locale,"Activity · empty")} body={walletCopy(locale,"No matching account activity appears in the latest 25 chain transactions.")}/>:chainState.activity.map((item)=><View key={item.hash} style={styles.auditRow}><Text style={styles.infoTitle}>{item.to===evmAddressFromYNX(account.account)?walletCopy(locale,"Received"):walletCopy(locale,"Sent")} · {item.amount} YNXT</Text><Text style={styles.infoBody}>{short(item.hash)} · {walletCopy(locale,"fee {fee} · nonce {nonce}",{fee:item.fee,nonce:item.nonce})}</Text></View>)}<SecondaryButton label={walletCopy(locale,"Refresh balance and activity")} disabled={chainState.phase==="loading"||chainState.activityPhase==="loading"} onPress={retry}/>
    <ConnectedApps visible={visible} account={account} cancelRef={cancelSessions}/>
    <SecondaryButton label={walletCopy(locale,"Open Authorization Audit")} onPress={openAudit}/>
    <Text style={[styles.eyebrow,styles.sectionLabel]}>{walletCopy(locale,"RECOVERY / SECURITY / NETWORK")}</Text>
    <InfoCard title={walletCopy(locale,"Recovery")} body={walletCopy(locale,"Your offline key restores this account. Each app still needs its own sign-in approval. You can review existing app sessions above.")}/>
    <InfoCard title={walletCopy(locale,"Security")} body={walletCopy(locale,"Wallet locks in the background. Viewing app sessions, revoking a session and using a private key each require system biometrics.")}/>
    <InfoCard title={translate(locale,"network")} body={walletCopy(locale,"YNX testnet · ynx_6423-1 · native YNXT · rpc-testnet.ynxweb4.com. EVM chain ID 6423 is available in the compatibility view.")}/>
  </Sheet></Modal>
}

function ConnectedApps({visible,account,cancelRef}:{visible:boolean;account:WalletAccount;cancelRef:{current:()=>void}}){
  const locale=useContext(WalletLocaleContext);
  const operations=useWalletOperations(),scope=useOperationScope(visible,account.account),client=useMemo(()=>walletSessionInventoryClient(),[]);
  const [inventory,setInventory]=useState<{phase:"idle"|"loading"|"ready"|"failed";value?:WalletSessionInventory;error?:string}>({phase:"idle"});
  const [review,setReview]=useState<SessionInventoryItem|null>(null),[busy,setBusy]=useState(false),[revokeError,setRevokeError]=useState<string|null>(null),[unknown,setUnknown]=useState(false),[receipt,setReceipt]=useState<{asOf:string;alreadyRevoked:boolean}|null>(null);
  const busyRef=useRef(false);
  const reset=useCallback(()=>{scope.cancel();busyRef.current=false;setInventory({phase:"idle"});setReview(null);setBusy(false);setRevokeError(null);setUnknown(false);setReceipt(null)},[scope]);
  cancelRef.current=reset;
  useEffect(()=>{reset();return()=>scope.cancel()},[visible,account.account,reset,scope]);
  useEffect(()=>operations.subscribe(reset),[operations,reset]);
  const refresh=async()=>{
    if(!visible||busyRef.current)return;busyRef.current=true;setBusy(true);setInventory({phase:"loading"});setReview(null);setReceipt(null);let lease:WalletOperationLease|undefined;
    try{lease=scope.begin({account:account.account});const value=await client.load(account,lease);lease.assert();setInventory({phase:"ready",value})}
    catch(caught){if(!lease||lease.ownsScope())setInventory({phase:"failed",error:message(caught)})}
    finally{if(!lease||lease.ownsScope()){busyRef.current=false;setBusy(false)}lease?.finish()}
  };
  const revoke=async()=>{
    if(!visible||busyRef.current||!review)return;const target=review;busyRef.current=true;setBusy(true);setRevokeError(null);let lease:WalletOperationLease|undefined;
    try{lease=scope.begin({account:account.account});const result=await client.revoke(account,target.sessionBinding,lease);lease.assert();setReceipt({asOf:result.asOf,alreadyRevoked:result.alreadyRevoked});setUnknown(false);
      // This receipt confirms this target only; other session statuses still need
      // a separately authorized refresh before a new inventory can be claimed.
      setInventory({phase:"idle"});
    }catch(caught){if(!lease||lease.ownsScope()){setUnknown(previous=>previous||caught instanceof WalletSessionRevocationUnknown);setRevokeError(message(caught))}}
    finally{if(!lease||lease.ownsScope()){busyRef.current=false;setBusy(false)}lease?.finish()}
  };
  const openReview=(item:SessionInventoryItem)=>{if(busyRef.current)return;setReview(item);setReceipt(null);setRevokeError(null);setUnknown(false)};
  return <View>
    <Text style={[styles.eyebrow,styles.sectionLabel]}>{walletCopy(locale,"CONNECTED APPS / SESSIONS / DEVICES")}</Text>
    <ReviewRow label={walletCopy(locale,"Wallet account")} value={`${account.label}\n${account.account}`}/>
    {review?<>
      <Text style={styles.infoTitle}>{receipt?walletCopy(locale,"Session revoked"):walletCopy(locale,"Review session revocation")}</Text>
      <ReviewRow label={walletCopy(locale,"App")} value={`${review.displayName}\n${review.productId} · ${review.clientId}`}/>
      <ReviewRow label={translate(locale,"appIdentity")} value={`${review.applicationId}\n${review.platform} · ${review.origin}`}/>
      <ReviewRow label={walletCopy(locale,"Device")} value={`${review.deviceId}\n${review.deviceBinding}`}/>
      <ReviewRow label={walletCopy(locale,"Session")} value={review.sessionBinding}/>
      <ReviewRow label={translate(locale,"permissions")} value={review.scopes.join("\n")}/>
      <ReviewRow label={walletCopy(locale,"Issued / expires")} value={`${review.issuedAt}\n${review.expiresAt}`}/>
      {receipt?<InfoCard title={receipt.alreadyRevoked?walletCopy(locale,"Auth confirmed this session was already revoked"):walletCopy(locale,"Auth confirmed revocation")} body={walletCopy(locale,"Confirmed at {asOf}. This session can no longer authorize app requests. Other sessions keep their own status.",{asOf:receipt.asOf})}/>:<>
        <InfoCard title={walletCopy(locale,"Revoke this app session")} body={walletCopy(locale,"After your biometric confirmation, Wallet will sign a request to revoke only the session shown above. Other app sessions and your assets are unaffected.")}/>
        {unknown?<Text style={styles.sheetText}>{walletCopy(locale,"Revocation is not confirmed. Retry this same session to check the outcome.")}</Text>:null}
        {revokeError?<Text accessibilityRole="alert" style={styles.error}>{walletDetailError(locale,revokeError)}</Text>:null}
        <RecoveryRequiredNotice error={revokeError}/>
        <DangerButton label={busy?walletCopy(locale,"Confirming with Auth…"):unknown?walletCopy(locale,"Retry this session revocation"):walletCopy(locale,"Confirm session revocation")} disabled={busy} onPress={()=>void revoke()}/>
      </>}
      <SecondaryButton label={walletCopy(locale,"Back to Connected Apps")} disabled={busy} onPress={()=>{setReview(null);setRevokeError(null);setUnknown(false);setReceipt(null)}}/>
    </>:<>
      {inventory.phase==="idle"?<InfoCard title={walletCopy(locale,"View your connected apps")} body={walletCopy(locale,"Use your fingerprint or Face ID to let Wallet sign a request for this account's app sessions. This does not grant any app permission to use your assets.")}/>:inventory.phase==="loading"?<InfoCard title={walletCopy(locale,"Connected Apps · loading")} body={walletCopy(locale,"Confirm system biometrics, then wait for Auth to return this account's sessions.")}/>:inventory.phase==="failed"?<InfoCard title={walletCopy(locale,"Connected Apps · unavailable")} body={inventory.error?walletDetailError(locale,inventory.error):walletCopy(locale,"Auth could not confirm your sessions. Try again.")}/>:inventory.value?<>
        <ReviewRow label={walletCopy(locale,"Last checked with Auth")} value={`${inventory.value.asOf}\n${walletCopy(locale,"{count} sessions · {devices} app devices",{count:inventory.value.sessions.length,devices:new Set(inventory.value.sessions.map(item=>item.deviceBinding)).size})}`}/>
        {inventory.value.sessions.length===0?<InfoCard title={walletCopy(locale,"No connected app sessions")} body={walletCopy(locale,"Auth returned no app sessions for this account at the time shown above.")}/>:inventory.value.sessions.map(item=><View key={item.sessionBinding} style={styles.auditRow}>
          <Text style={styles.infoTitle}>{item.displayName} · {item.active?walletCopy(locale,"Active at last check"):walletCopy(locale,"Inactive at last check")}</Text>
          <Text style={styles.infoBody}>{item.origin}{"\n"}{item.platform} · {item.deviceId}{"\n"}{item.scopes.join(", ")}{"\n"}{walletCopy(locale,"Expires {expiresAt}",{expiresAt:item.expiresAt})}{item.inactiveReasons.length?`\n${item.inactiveReasons.map(reason=>sessionReason(locale,reason)).join(" · ")}`:""}</Text>
          <SecondaryButton label={walletCopy(locale,"Review {name} session",{name:item.displayName})} disabled={busy} onPress={()=>openReview(item)}/>
        </View>)}
      </>:null}
      <RecoveryRequiredNotice error={inventory.error}/>
      <SecondaryButton label={busy?walletCopy(locale,"Loading Connected Apps…"):inventory.phase==="failed"?walletCopy(locale,"Retry Connected Apps"):inventory.phase==="ready"?walletCopy(locale,"Refresh Connected Apps"):walletCopy(locale,"Show Connected Apps")} disabled={busy} onPress={()=>void refresh()}/>
    </>}
  </View>
}
function sessionReason(locale:WalletLocale,reason:string){return ({"session-revoked":walletCopy(locale,"Session revoked"),"device-revoked":walletCopy(locale,"Device revoked"),"device-logout":walletCopy(locale,"Device sessions signed out"),"account-revoked":walletCopy(locale,"Account access revoked"),expired:walletCopy(locale,"Expired"),"issued-in-future":walletCopy(locale,"Not yet active")} as Record<string,string>)[reason]??reason}

function WalletControlCenter({visible,locale,close}:{visible:boolean;locale:WalletLocale;close:()=>void}){
  const runtime=(globalThis as any).__YNX_WALLET_CONTROL_RUNTIME__ as {snapshot?:unknown}|undefined;
  const view=useMemo(()=>buildWalletControlView(runtime?.snapshot??null),[runtime?.snapshot,visible]);
  return <Modal visible={visible} transparent animationType={MODAL_ANIMATION} onRequestClose={close}><Sheet title={controlCopy(locale,"title")} close={close}>
    <Text style={styles.eyebrow}>{controlCopy(locale,"smart")}</Text>
    <View accessibilityRole="summary" style={styles.controlStatus}><View style={[styles.statusDot,{backgroundColor:view.smartAccountReady?ACTIVE_COLORS.success:ACTIVE_COLORS.warning}]}/><View style={styles.infoCopy}><Text style={styles.infoTitle}>{view.smartAccountReady?controlCopy(locale,"ready"):controlCopy(locale,"unavailable")}</Text><Text style={styles.infoBody}>{view.phase==="unavailable"?"No verified runtime snapshot is connected.":view.reason}</Text></View></View>
    {view.smartAccount?<><ReviewRow label="Account" value={view.smartAccount.account}/><ReviewRow label="EntryPoint" value={view.smartAccount.entryPoint}/><ReviewRow label="Paymaster" value={view.smartAccount.paymaster}/><ReviewRow label="Bundler" value={view.smartAccount.bundlerOrigin}/><ReviewRow label="Sponsored gas" value={view.sponsorshipReady?"Enabled by verified policy":"Disabled or unverified"}/><ReviewRow label="Evidence" value={`${view.smartAccount.source}\n${view.smartAccount.asOf} · ${view.smartAccount.version}`}/></>:null}
    <Text style={[styles.eyebrow,styles.sectionLabel]}>{controlCopy(locale,"capital")}</Text>
    <Text style={styles.sheetText}>{controlCopy(locale,"nonGuarantee")} {controlCopy(locale,"ai")}</Text>
    {view.capitalReviews.map((review)=><CapitalReviewRow key={review.productType} review={review} locale={locale} stale={view.staleCapitalProducts.includes(review.productType)}/>)}
    {view.missingCapitalProducts.length?<View style={styles.missingList}><Text style={styles.infoTitle}>{controlCopy(locale,"missing")}</Text>{view.missingCapitalProducts.map((type)=><Text key={type} style={styles.infoBody}>— {capitalName(type)}</Text>)}</View>:null}
  </Sheet></Modal>
}

function CapitalReviewRow({review,locale,stale}:{review:CapitalReview;locale:WalletLocale;stale:boolean}){const[open,setOpen]=useState(false);return <View style={styles.nativeList}><Pressable accessibilityRole="button" accessibilityLabel={`${capitalName(review.productType)} capital risk inspector`} accessibilityState={{expanded:open}} onPress={()=>setOpen(!open)} style={styles.nativeListHeader}><View style={styles.infoCopy}><Text style={styles.infoTitle}>{capitalName(review.productType)} · {review.name}</Text><Text style={styles.infoBody}>{review.provider} · {stale?"STALE":"VERIFIED"} · {review.asOf}</Text></View><ChevronDown color={ACTIVE_COLORS.ink}/></Pressable>{open?<View style={styles.riskInspector}><ReviewRow label="Yield source" value={review.yieldSource}/><ReviewRow label="Historical yield" value={review.historicalYieldRange}/><ReviewRow label="Fees" value={review.fees}/><ReviewRow label="Lock / cooldown" value={`${review.lock}\n${review.cooldown}`}/><ReviewRow label="Slashing / drawdown" value={`${review.slashing}\n${review.drawdown}`}/><ReviewRow label="Withdrawal / reserve" value={`${review.withdrawalDelay}\n${review.reserveRatio}`}/><ReviewRow label="Contract" value={review.contract}/><ReviewRow label="Governance" value={review.governance}/><ReviewRow label="Risk" value={review.risk}/><ReviewRow label={controlCopy(locale,"exit")} value={review.immediateExit}/><ReviewRow label={controlCopy(locale,"revoke")} value={review.revoke}/><ReviewRow label="Source" value={`${review.source}\n${review.version}`}/></View>:null}</View>}
function capitalName(value:string){return ({"native-staking":"Native Staking","liquid-staking-candidate":"Liquid Staking Candidate","withdrawal-queue":"Withdrawal Queue","safety-module":"Safety Module","service-security-pool":"Service Security Pool","dex-lp":"LP Position",vault:"Vault","trading-subaccount":"Trading Subaccount","api-wallet":"API Wallet","portfolio-margin":"Portfolio Margin",stablecoin:"Stablecoin","solver-auction":"Solver Auction","protocol-owned-liquidity":"Protocol-owned Liquidity","treasury-multisig":"Treasury Multisig"} as Record<string,string>)[value]??"Unsupported capital product"}

function RecoverySheet({error,pending,confirmation,setConfirmation,busy,save,close}:{error:string|null;pending:{secretHex:string;label:string};confirmation:string;setConfirmation:(v:string)=>void;busy:boolean;save:()=>void;close:()=>void}){
  useEffect(()=>{void preventScreenCaptureAsync("wallet-recovery");return()=>{void allowScreenCaptureAsync("wallet-recovery")}},[]);
  const locale=useContext(WalletLocaleContext);
  return <Sheet title={setupCopy(locale,"backupTitle")} close={close} actions={<Button label={setupCopy(locale,"save")} disabled={busy||confirmation!=="BACKED UP"} onPress={save}/>}><Text style={styles.sheetText}>{setupCopy(locale,"backupBody")}</Text><Text style={styles.sheetText}>{recoveryScope(locale).limit}</Text><Text accessibilityLabel={yankTitle("YNX Wallet recovery key")} style={styles.recoveryKey}>{pending.secretHex}</Text><Field label={setupCopy(locale,"backupConfirm")} value={confirmation} onChangeText={setConfirmation}/>{error?<Text accessibilityRole="alert" style={styles.error}>{error}</Text>:null}</Sheet>
}

function RecoveryExportModal({visible,account,close}:{visible:boolean;account:WalletAccount;close:()=>void}){
  const operations=useWalletOperations(),scope=useOperationScope(visible,account.account),locale=useContext(WalletLocaleContext);
  const [phase,setPhase]=useState<"idle"|"authorizing"|"ready"|"failed">("idle"),[recovery,setRecovery]=useState<WalletRecoveryMaterial|null>(null),[error,setError]=useState<string|null>(null);
  const displayLease=useRef<WalletOperationLease|null>(null);
  // A closed→open round trip may reuse the same account and operation scope.
  // Timers, callbacks and displayed material belong to this opening, not B's refs.
  const viewOwner=useRef<{key:string;open:boolean;dismissed:boolean;lease:WalletOperationLease|null}>({key:"",open:false,dismissed:false,lease:null});
  const viewKey=JSON.stringify([visible,account.account,account.accountPublicKey]);
  if(viewOwner.current.key!==viewKey){viewOwner.current.open=false;viewOwner.current={key:viewKey,open:visible,dismissed:false,lease:null}}
  const view=viewOwner.current,ownsView=()=>visible&&viewOwner.current===view&&view.open;
  const assertView=()=>{if(!ownsView())throw Error("Closed recovery view")};
  const assertDisplay=()=>{assertView();if(!view.lease||displayLease.current!==view.lease)throw Error("Closed recovery view");view.lease.assert()};
  const dismiss=()=>{if(!ownsView())return;view.open=false;view.dismissed=true;view.lease=null;scope.cancel();displayLease.current=null;setRecovery(null);setPhase("idle");close()};
  useEffect(()=>operations.subscribe(()=>{scope.cancel();viewOwner.current.lease=null;displayLease.current=null;setRecovery(null);setPhase("idle")}),[operations,scope]);
  useEffect(()=>{if(viewOwner.current!==view||view.dismissed)return;scope.cancel();displayLease.current=null;setRecovery(null);setError(null);if(!visible){setPhase("idle");return}view.open=true;let lease:WalletOperationLease|undefined;setPhase("authorizing");const timer=setTimeout(dismiss,RECOVERY_DISPLAY_MS);
    void(async()=>{try{assertView();lease=scope.begin({account:account.account,ttlMs:RECOVERY_DISPLAY_MS});displayLease.current=view.lease=lease;await lease.step(()=>preventScreenCaptureAsync("wallet-recovery-export"));assertView();await lease.step(()=>authorizeLocalKeyUse("recovery-view"));assertView();const material=await lease.step(()=>repository.accountRecoveryMaterial(account.account,()=>{assertView();lease!.assert()}));assertDisplay();setRecovery(material);setPhase("ready")}catch(caught){if(ownsView()&&(!lease||lease.ownsScope())){setError(message(caught));setPhase("failed")}}})();
    return()=>{clearTimeout(timer);view.open=false;view.lease=null;if(lease?.ownsScope())scope.cancel();if(displayLease.current===lease)displayLease.current=null;if(viewOwner.current===view){setRecovery(null);setPhase("idle")}void allowScreenCaptureAsync("wallet-recovery-export")}
  },[visible,account.account,account.accountPublicKey,scope]);
  const ready=ownsView()&&phase==="ready"&&view.lease!==null&&displayLease.current===view.lease&&view.lease.isCurrent();
  if(visible&&ready&&recovery?.kind==="mnemonic")return <MnemonicAccountModal visible mode="view" locale={locale}
    accountBinding={account.account+"|"+account.accountPublicKey} operationRevision={operations.capture()}
    assertCurrent={assertDisplay} phrase={recovery.material.phrase} onClose={dismiss}/>;
  const guide=recoveryScope(locale),choice=recoveryChoices(locale);
  return <Modal visible={visible} transparent animationType="none" onRequestClose={dismiss}>
    <Sheet title={ready&&recovery?.kind==="private-key"?choice.legacy:guide.view} close={dismiss}>
      {phase==="authorizing"||phase==="idle"?<>
        <ActivityIndicator color={ACTIVE_COLORS.blue}/>
        <Text accessibilityLiveRegion="polite" style={styles.sheetText}>{guide.authenticate}</Text>
      </>:ready&&recovery?.kind==="private-key"?<>
        <Text style={styles.sheetText}>{guide.readOnly}</Text>
        <Text accessible selectable={false} accessibilityLabel={choice.legacy} style={styles.recoveryKey}>{recovery.secretHex}</Text>
        <Text style={styles.sheetText}>{choice.scope}</Text>
      </>:<>
        <Text accessibilityRole="alert" style={styles.error}>{error??guide.unavailable}</Text>
        <RecoveryRequiredNotice error={error}/>
        <SecondaryButton label={translate(locale,"close")} onPress={dismiss}/>
      </>}
    </Sheet>
  </Modal>
}

function RenameModal({visible,account,close,renamed}:{visible:boolean;account:WalletAccount;close:()=>void;renamed:(manifest:WalletManifest)=>void}){const[label,setLabel]=useState(account.label),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);useEffect(()=>{if(visible){setLabel(account.label);setError(null)}},[visible,account.label]);const save=async()=>{setBusy(true);setError(null);try{renamed(await repository.renameAccount(account.account,label.trim()))}catch(caught){setError(message(caught))}finally{setBusy(false)}};return <Modal visible={visible} transparent animationType={MODAL_ANIMATION} onRequestClose={close}><Sheet title="Rename account" close={close}><Text style={styles.sheetText}>The label is local metadata. It never changes the ynx1 address, public key, chain history or product authorization binding.</Text><Field label="Account label" value={label} onChangeText={setLabel}/>{error?<Text style={styles.error}>{error}</Text>:null}<Button label={busy?"Saving local label…":"Save account label"} disabled={busy||label.trim()===account.label||label.trim().length<1||label.trim().length>40} onPress={()=>void save()}/></Sheet></Modal>}

function DeleteModal({visible,account,close,deleted,failed}:{visible:boolean;account:WalletAccount;close:()=>void;deleted:(v:WalletManifest)=>void;failed:(text:string)=>void}){
  const locale=useContext(WalletLocaleContext);
  const scope=useOperationScope(visible,account.account),[confirm,setConfirm]=useState(""),[busy,setBusy]=useState(false);
  const dismiss=()=>{scope.cancel();setConfirm("");setBusy(false);close()};
  useEffect(()=>{scope.cancel();setConfirm("");setBusy(false)},[scope,visible,account.account]);
  const remove=async()=>{let lease:WalletOperationLease|undefined;setBusy(true);try{lease=scope.begin({account:account.account});await lease.step(()=>authorizeLocalKeyUse("account-delete"));const next=await lease.step(()=>repository.deleteAccount(account.account,lease!.assert));deleted(next)}catch(caught){if(!lease||lease.ownsScope())failed(message(caught))}finally{if(!lease||lease.ownsScope())setBusy(false);lease?.finish()}};
  return <Modal visible={visible} transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title={translate(locale,"removeAccountTitle")} close={dismiss}><Text style={styles.sheetText}>{translate(locale,"removeAccountWarning")}</Text><Field label={translate(locale,"typeAccountLabelToConfirm").replace("{label}",()=>account.label)} value={confirm} onChangeText={setConfirm}/><DangerButton label={translate(locale,"removeLocalAccount")} disabled={busy||confirm!==account.label} onPress={()=>void remove()}/></Sheet></Modal>}

function ApplicationActionModal({locale,review,controller,close,onReturned}:{locale:WalletLocale;review:ApplicationActionReview;controller:ApplicationActionController;close:()=>void;onReturned:()=>void}){
  const {request,account:selected}=review;
  const scope=useOperationScope(true,selected.account);
  const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[returnReady,setReturnReady]=useState(()=>controller.hasReturn(review.id));
  const decide=async(action:"approve"|"reject"|"retryReturn")=>{
    if(busy||controller.current?.id!==review.id)return;
    let lease:WalletOperationLease;try{lease=scope.begin({account:selected.account,requireUnlocked:false})}catch{return}
    setBusy(true);setError(null);
    try{await controller[action](review.id);if(lease.ownsScope())onReturned()}
    catch(caught){if(lease.ownsScope()){setReturnReady(controller.hasReturn(review.id));setError(localizeError(locale,caught))}}
    finally{if(lease.ownsScope())setBusy(false);lease.finish()}
  };
  const dismiss=()=>{if(!busy){if(returnReady)close();else void decide("reject")}};
  const actionLabel=({dex_swap_exact_input:"swapInput",dex_swap_exact_output:"swapOutput",dex_liquidity_add:"addLiquidity",dex_liquidity_remove:"removeLiquidity"} as const)[request.action];
  return <Modal visible transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title={applicationActionCopy(locale,"title")} close={dismiss}>
    <Text style={styles.authorizationLead}>{applicationActionCopy(locale,"signOnly")}</Text>
    <ReviewRow label={translate(locale,"requestingApp")} value={request.productId}/>
    <ReviewRow label={authorizationCopy(locale,"origin")} value={request.origin}/>
    <Text style={styles.scopeExplain}>{applicationActionCopy(locale,"unverifiedOrigin")}</Text>
    <ReviewRow label={applicationActionCopy(locale,"action")} value={applicationActionCopy(locale,actionLabel)+"\n"+request.action}/>
    <ReviewRow label={translate(locale,"network")} value="YNX Testnet · 6423 · 0x1917"/>
    <ReviewRow label={translate(locale,"account")} value={selected.label+"\n"+selected.account}/>
    <ReviewRow label={applicationActionCopy(locale,"fee")} value="1 YNXT"/>
    <ReviewRow label={applicationActionCopy(locale,"nonce")} value={String(request.nonce)}/>
    <Text style={styles.sheetText}>{applicationActionCopy(locale,"units")}</Text>
    {Object.entries(request.payload).map(([name,value])=><ReviewRow key={name} label={name} value={String(value)}/>)}
    <ReviewRow label={translate(locale,"expires")} value={formatDateTime(locale,request.expiresAt)}/>
    <ReviewRow label={authorizationCopy(locale,"callback")} value={request.callback}/>
    {error?<><Text style={styles.error}>{error}</Text><RecoveryRequiredNotice error={error}/><SecondaryButton label={authorizationCopy(locale,"closeRequest")} disabled={busy} onPress={close}/></>:null}
    {returnReady?<Button label={authorizationCopy(locale,"retryReturn")} disabled={busy} onPress={()=>void decide("retryReturn")}/>:<View style={styles.approvalButtons}><SecondaryButton label={translate(locale,"reject")} disabled={busy} onPress={()=>void decide("reject")}/><Button label={applicationActionCopy(locale,"sign")} disabled={busy} onPress={()=>void decide("approve")}/></View>}
  </Sheet></Modal>
}

function CardApprovalModal({locale,review,controller,close,onReturned}:{locale:WalletLocale;review:CardApplicationApprovalReview;controller:CardApplicationApprovalController;close:()=>void;onReturned:()=>void}){
  const {request,account:selected}=review;
  const scope=useOperationScope(true,selected.account);
  const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[returnReady,setReturnReady]=useState(()=>controller.hasReturn(review.id));
  const decide=async(action:"approve"|"reject"|"retryReturn")=>{
    if(busy||controller.current?.id!==review.id)return;
    let lease:WalletOperationLease;try{lease=scope.begin({account:selected.account,requireUnlocked:false})}catch{return}
    setBusy(true);setError(null);
    try{await controller[action](review.id);if(lease.ownsScope())onReturned()}
    catch(caught){if(lease.ownsScope()){setReturnReady(controller.hasReturn(review.id));setError(localizeError(locale,caught))}}
    finally{if(lease.ownsScope())setBusy(false);lease.finish()}
  };
  const dismiss=()=>{if(!busy){if(returnReady)close();else void decide("reject")}};
  return <Modal visible transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title={cardApprovalCopy(locale,"title")} close={dismiss}>
    <Text style={styles.authorizationLead}>{cardApprovalCopy(locale,"sandbox")}</Text>
    <ReviewRow label={translate(locale,"requestingApp")} value="YNX Card"/>
    <ReviewRow label={authorizationCopy(locale,"origin")} value={request.origin}/>
    <Text style={styles.scopeExplain}>{applicationActionCopy(locale,"unverifiedOrigin")}</Text>
    <ReviewRow label={translate(locale,"network")} value="YNX Testnet · 6423 · 0x1917"/>
    <ReviewRow label={translate(locale,"account")} value={selected.label+"\n"+selected.account}/>
    <ReviewRow label={cardApprovalCopy(locale,"application")} value={request.challenge.applicationId}/>
    <ReviewRow label={cardApprovalCopy(locale,"nickname")} value={request.details.nickname}/>
    <ReviewRow label={cardApprovalCopy(locale,"useCase")} value={request.details.useCase}/>
    <ReviewRow label={cardApprovalCopy(locale,"limit")} value={cardApprovalLimitYNXT(request.details.limitWei)+" YNXT\n"+request.details.limitWei+" wei"}/>
    <ReviewRow label={cardApprovalCopy(locale,"risk")} value={cardApprovalCopy(locale,"accepted")}/>
    <ReviewRow label={cardApprovalCopy(locale,"terms")} value={request.details.termsVersion}/>
    <ReviewRow label={translate(locale,"expires")} value={formatDateTime(locale,request.expiresAt)}/>
    <ReviewRow label={authorizationCopy(locale,"callback")} value={request.callback}/>
    {error?<><Text style={styles.error}>{error}</Text><RecoveryRequiredNotice error={error}/><SecondaryButton label={authorizationCopy(locale,"closeRequest")} disabled={busy} onPress={close}/></>:null}
    {returnReady?<Button label={authorizationCopy(locale,"retryReturn")} disabled={busy} onPress={()=>void decide("retryReturn")}/>:<View style={styles.approvalButtons}><SecondaryButton label={translate(locale,"reject")} disabled={busy} onPress={()=>void decide("reject")}/><Button label={cardApprovalCopy(locale,"approve")} disabled={busy} onPress={()=>void decide("approve")}/></View>}
  </Sheet></Modal>
}

function FinanceOrderApprovalModal({locale,review,controller,close,onReturned}:{locale:WalletLocale;review:FinanceOrderApprovalReview;controller:FinanceOrderApprovalController;close:()=>void;onReturned:()=>void}){
  const {request,account:selected}=review,approval=request.unsigned,order=approval.order;
  const scope=useOperationScope(true,selected.account);
  const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[expired,setExpired]=useState(false),[returnReady,setReturnReady]=useState(()=>controller.hasReturn(review.id)),[revocable,setRevocable]=useState(()=>controller.canRevoke(review.id));
  useEffect(()=>{let active=true,timer:ReturnType<typeof setTimeout>|undefined;const refresh=async()=>{try{const value=await controller.isExpired(review.id);if(active)setExpired(value)}catch(caught){if(active)setError(localizeError(locale,caught))}};void refresh();const delay=Math.max(0,Date.parse(approval.expiresAt)-Date.now())+50;timer=setTimeout(()=>void refresh(),Math.min(delay,2_147_483_647));return()=>{active=false;if(timer)clearTimeout(timer)}},[approval.expiresAt,controller,locale,review.id]);
  const decide=async(action:"approve"|"reject"|"retryReturn"|"revokeUnused")=>{
    if(busy||controller.current?.id!==review.id)return;
    let lease:WalletOperationLease;try{lease=scope.begin({account:selected.account,requireUnlocked:false})}catch{return}
    setBusy(true);setError(null);
    try{await controller[action](review.id);if(lease.ownsScope())onReturned()}
    catch(caught){if(lease.ownsScope()){setReturnReady(controller.hasReturn(review.id));setRevocable(controller.canRevoke(review.id));setError(localizeError(locale,caught))}}
    finally{if(lease.ownsScope())setBusy(false);lease.finish()}
  };
  const dismiss=()=>{if(!busy){if(returnReady)close();else void decide("reject")}};
  return <Modal visible transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title={financeOrderApprovalCopy(locale,"title")} close={dismiss}>
    <Text style={styles.authorizationLead}>{financeOrderApprovalCopy(locale,"boundary")}</Text>
    <ReviewRow label={financeOrderApprovalCopy(locale,"environment")} value="YNX Testnet · Broker Sandbox"/>
    <ReviewRow label={financeOrderApprovalCopy(locale,"provider")} value="Alpaca Broker Sandbox"/>
    <ReviewRow label={financeOrderApprovalCopy(locale,"source")} value={approval.origin+"\n"+approval.applicationId}/>
    <ReviewRow label={translate(locale,"account")} value={selected.label+"\n"+selected.account}/>
    <ReviewRow label={financeOrderApprovalCopy(locale,"subject")} value={approval.subjectId}/>
    <ReviewRow label={financeOrderApprovalCopy(locale,"broker")} value={approval.brokerAccountId}/>
    <ReviewRow label={financeOrderApprovalCopy(locale,"order")} value={order.orderId}/>
    <ReviewRow label={financeOrderApprovalCopy(locale,"asset")} value={order.symbol+"\n"+order.assetId}/>
    <ReviewRow label={financeOrderApprovalCopy(locale,"side")} value={order.side.toUpperCase()}/>
    <ReviewRow label={financeOrderApprovalCopy(locale,"quantity")} value={order.qty}/>
    <ReviewRow label={financeOrderApprovalCopy(locale,"price")} value={order.limitPrice+" USD"}/>
    <ReviewRow label={financeOrderApprovalCopy(locale,"limits")} value={order.maxCost+" USD / "+order.maxFee+" USD\n"+order.feeBoundSource}/>
    <ReviewRow label={financeOrderApprovalCopy(locale,"session")} value="DAY · regular hours only"/>
    <ReviewRow label={financeOrderApprovalCopy(locale,"bindings")} value={`Chain: ${approval.chainId}\nAccount key: ${approval.accountPublicKey}\nRequest: ${approval.requestId}\nChallenge: ${approval.challengeId}\nNonce: ${approval.nonce}\nOrder hash: ${approval.orderHash}\nCallback state: ${approval.callbackStateHash}\nApproval digest: ${review.id}`}/>
    <ReviewRow label={translate(locale,"expires")} value={formatDateTime(locale,approval.expiresAt)}/>
    {expired?<Text style={styles.error}>{financeOrderApprovalCopy(locale,"expired")}</Text>:null}
    <Text style={styles.scopeExplain}>{financeOrderApprovalCopy(locale,"revokeBoundary")}</Text>
    {error?<><Text style={styles.error}>{error}</Text><RecoveryRequiredNotice error={error}/><SecondaryButton label={authorizationCopy(locale,"closeRequest")} disabled={busy} onPress={close}/></>:null}
    {expired?<SecondaryButton label={authorizationCopy(locale,"closeRequest")} disabled={busy} onPress={close}/>:returnReady?<View style={styles.approvalButtons}><SecondaryButton label={authorizationCopy(locale,"retryReturn")} disabled={busy} onPress={()=>void decide("retryReturn")}/>{revocable?<Button label={financeOrderApprovalCopy(locale,"revoke")} disabled={busy} onPress={()=>void decide("revokeUnused")}/>:null}</View>:<View style={styles.approvalButtons}><SecondaryButton label={translate(locale,"reject")} disabled={busy} onPress={()=>void decide("reject")}/><Button label={financeOrderApprovalCopy(locale,"approve")} disabled={busy} onPress={()=>void decide("approve")}/></View>}
  </Sheet></Modal>
}

function AuthorizationModal({locale,review,controller,close,onReturned}:{locale:WalletLocale;review:ProductSessionReview;controller:ProductSessionController;close:()=>void;onReturned:()=>void}){
  const {request,account:selected}=review;
  const scope=useOperationScope(true,selected.account);
  const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[ai,setAI]=useState(false),[returnReady,setReturnReady]=useState(false);
  const decide=async(action:"approve"|"reject"|"retryReturn")=>{if(busy||controller.current?.id!==review.id)return;let lease:WalletOperationLease;try{lease=scope.begin({account:selected.account,requireUnlocked:false})}catch{return}setBusy(true);setError(null);try{await controller[action](review.id);if(lease.ownsScope())onReturned()}catch(caught){if(lease.ownsScope()){setReturnReady(controller.hasReturn(review.id));setError(localizeProductSessionError(locale,caught,action,controller.hasReturn(review.id)))}}finally{if(lease.ownsScope())setBusy(false);lease.finish()}};
  const dismiss=()=>{if(!busy){if(returnReady)close();else void decide("reject")}};
  return <Modal visible transparent animationType={MODAL_ANIMATION} onRequestClose={dismiss}><Sheet title={yankTitle(translate(locale,"signInTitle"))} close={dismiss}><Text style={styles.authorizationLead}>{translate(locale,"authorizationLead")}</Text><ReviewRow label={translate(locale,"requestingApp")} value={request.productId}/><ReviewRow label={translate(locale,"appIdentity")} value={request.clientId+"\n"+request.applicationId+"\n"+request.platform}/><ReviewRow label={authorizationCopy(locale,"origin")} value={request.origin}/><ReviewRow label={authorizationCopy(locale,"callback")} value={request.callback}/><ReviewRow label={authorizationCopy(locale,"device")} value={request.deviceId}/><ReviewRow label={translate(locale,"network")} value={request.chainId+"\n"+authorizationCopy(locale,"evm")+": 6423"}/><ReviewRow label={translate(locale,"account")} value={selected.label+"\n"+selected.account}/><ReviewRow label={translate(locale,"permissions")} value={request.scopes.join("\n")}/><ReviewRow label={translate(locale,"purpose")} value={request.purpose}/><ReviewRow label={translate(locale,"expires")} value={formatDateTime(locale,request.expiresAt)}/>{request.serviceConsent?<Text selectable style={styles.sheetText}>{finiteServiceReview(locale,request)}</Text>:null}{request.scopes.map((scope)=><Text key={scope} style={styles.scopeExplain}>{scope}: {scopeExplanation(locale,scope)}</Text>)}<SecondaryButton label={translate(locale,"aiSecurity")} icon={<Sparkles color={ACTIVE_COLORS.blue}/>} disabled={busy||returnReady} onPress={()=>setAI(true)}/>{error?<><Text style={styles.error}>{needsOfflineKeyRecovery(error)?walletCopy(locale,"Key protection needs recovery"):error}</Text><RecoveryRequiredNotice error={error}/><SecondaryButton label={authorizationCopy(locale,"closeRequest")} disabled={busy} onPress={close}/></>:null}{returnReady?<Button label={authorizationCopy(locale,"retryReturn")} disabled={busy} onPress={()=>void decide("retryReturn")}/>:<View style={styles.approvalButtons}><SecondaryButton label={translate(locale,"reject")} disabled={busy} onPress={()=>void decide("reject")}/><Button label={translate(locale,"approve")} disabled={busy} onPress={()=>void decide("approve")}/></View>}<Text style={styles.footnote}>{translate(locale,"privacy")} {translate(locale,"aiCannotApprove")}</Text><AIReviewModal visible={ai} locale={locale} request={request} close={()=>setAI(false)}/></Sheet></Modal>
}

function AIReviewModal({visible,locale,request,close}:{visible:boolean;locale:WalletLocale;request:MobileProductSessionRequest;close:()=>void}){
  const [outputLocale,setOutputLocale]=useState<WalletLocale>(locale);
  const controller=useMemo(()=>new SecurityReviewController({nonce:request.nonce,chainId:request.chainId,requestingProduct:request.productId,productClientId:request.clientId,bundleId:request.applicationId,scopes:request.scopes,purpose:request.purpose,expiresAt:request.expiresAt},()=>new Date(),translate(outputLocale,"languageName")),[request,outputLocale]);const [snapshot,setSnapshot]=useState<ReviewSnapshot>(controller.snapshot());
  useEffect(()=>setSnapshot(controller.snapshot()),[controller]);
  const runtime=(globalThis as any).__YNX_WALLET_AI_RUNTIME__ as {baseURL?:string;productSessionToken?:string}|undefined;
  const provider=useMemo(()=>new GatewaySecurityReviewProvider(runtime?.baseURL??"",runtime?.productSessionToken??""),[runtime?.baseURL,runtime?.productSessionToken]);
  const update=(value:ReviewSnapshot)=>setSnapshot(value);
  const status=async()=>update(await controller.checkProvider(provider));const run=async()=>{const pending=controller.run(provider);update(controller.snapshot());update(await pending)};
  return <Modal visible={visible} transparent animationType={MODAL_ANIMATION} onRequestClose={close}><Sheet title="AI authorization review" close={close}><Text style={styles.sheetText}>Selected request: {request.productId} · {request.nonce}</Text><ReviewRow label={translate(locale,"aiOutputLanguage")} value={translate(outputLocale,"languageName")}/><SecondaryButton label={translate(outputLocale,"languageName")} onPress={()=>setOutputLocale(SUPPORTED_LOCALES[(SUPPORTED_LOCALES.indexOf(outputLocale)+1)%SUPPORTED_LOCALES.length]!)}/><ReviewRow label="Data preview" value={snapshot.estimate.contextClasses.join(", ")}/><ReviewRow label="Provider / model" value={snapshot.provider?`${snapshot.provider.provider??"Unavailable"} / ${snapshot.provider.model??"Unavailable"}`:"Not checked"}/><ReviewRow label="Estimate" value={`${snapshot.estimate.resourceUnits} resource units · max ${snapshot.estimate.maximumMonetaryCostYNXT} YNXT`}/><ReviewRow label="State" value={snapshot.phase}/>{snapshot.output?<Text style={styles.aiOutput}>{snapshot.output}</Text>:null}{snapshot.error?<Text style={styles.error}>{snapshot.error}</Text>:null}{snapshot.phase==="selected"?<Button label="Preview selected request" onPress={()=>update(controller.preview())}/>:snapshot.phase==="preview"?<Button label="Check provider and model" onPress={()=>void status()}/>:snapshot.phase==="permission"&&!snapshot.allowed?<Button label="Allow this bounded AI review" onPress={()=>update(controller.allow())}/>:snapshot.phase==="permission"&&snapshot.allowed?<Button label="Start streaming review" onPress={()=>void run()}/>:snapshot.phase==="streaming"?<DangerButton label="Cancel stream" onPress={()=>controller.cancel()}/>:snapshot.phase==="review"?<><Button label="Apply advisory summary" onPress={()=>update(controller.apply())}/><SecondaryButton label="Reject AI result" onPress={()=>update(controller.reject())}/></>:(["failed","unavailable","cancelled"].includes(snapshot.phase))?<Button label={translate(locale,"retry")} onPress={()=>update(controller.retry())}/>:null}<Text style={styles.footnote}>Audit entries: {snapshot.audits.length}. Only request metadata is eligible. Private keys, recovery material and signing are structurally outside this provider interface.</Text></Sheet></Modal>
}

function LocaleSettings({visible,locale,close,select,uiSize,appearanceBusy,selectSize,removalBusy,reviewRemovals}:{removalBusy:boolean;reviewRemovals:()=>void;visible:boolean;locale:WalletLocale;close:()=>void;select:(locale:WalletLocale)=>void;uiSize:UISize;appearanceBusy:boolean;selectSize:(size:UISize)=>void}){
  const copy=appearanceCopy(locale);
  const summary=walletAccessibilitySummary(locale,ACCESSIBILITY_SUMMARY);
  return <Modal visible={visible} transparent animationType={MODAL_ANIMATION} onRequestClose={close}>
    <Sheet title={translate(locale,"settingsTitle")} close={close}>
      <Text accessibilityRole="header" style={styles.groupTitle}>{copy.title}</Text>
      <Text style={styles.infoBody}>{copy.hint}</Text>
      <View style={styles.sizeOptions}>
        {UI_SIZES.map(size=><ActionTouch key={size} accessibilityRole="radio" accessibilityState={{checked:size===uiSize,disabled:appearanceBusy}}
          accessibilityLabel={copy[size]} disabled={appearanceBusy} onPress={()=>selectSize(size)} style={[styles.sizeOption,size===uiSize&&styles.chosenOption]}>
          <Text style={[styles.sizeOptionLabel,size===uiSize&&styles.chosenText]}>{copy[size]}</Text>
        </ActionTouch>)}
      </View>
      <Disclosure label={walletCopy(locale,"Accessibility state")}>
        <Text style={styles.infoBody}>{summary}. {walletCopy(locale,"Text follows the device font scale.")}</Text>
      </Disclosure>
      <Text accessibilityRole="header" style={styles.groupTitle}>{walletDashboardCopy(locale,"language")}</Text>
      <Text style={styles.infoBody}>{walletCopy(locale,"System language is detected on first launch. A manual choice is stored locally and survives restart.")}</Text>
      {SUPPORTED_LOCALES.map(item=><ActionTouch accessibilityRole="radio" accessibilityState={{checked:item===locale}}
        accessibilityLabel={translate(item,"languageName")} key={item} onPress={()=>select(item)} style={styles.localeRow}>
        <Text style={[styles.optionName,item===locale&&styles.chosenText]}>{translate(item,"languageName")}</Text>
        {item===locale?<Check size={20} color={ACTIVE_COLORS.blue}/>:null}
      </ActionTouch>)}
      <SecondaryButton label={pendingRemovalCopy(locale).title} disabled={removalBusy} onPress={reviewRemovals}/>
    </Sheet>
  </Modal>
}

function RecoveryRequiredNotice({error}:{error:string|null|undefined}){
  const locale=useContext(WalletLocaleContext),recover=useContext(WalletRecoveryContext);
  if(!error||!needsOfflineKeyRecovery(error))return null;
  return <><InfoCard title={walletCopy(locale,"Key protection needs recovery")} body={walletCopy(locale,"Your public account is still stored. Restore its protected key with the matching offline recovery key. App sessions are not restored or revoked by this action.")}/><SecondaryButton label={walletCopy(locale,"Open account recovery")} onPress={recover}/></>;
}

function Screen({children}:{children:React.ReactNode}){return <ScrollView style={{flex:1}} contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">{children}</ScrollView>}
function Sheet({title,close,children,actions}:{title:string;close:()=>void;children:React.ReactNode;actions?:React.ReactNode}){
  const locale=useContext(WalletLocaleContext);
  const scroll=useRef<ScrollView>(null),focused=useRef<number|null>(null);
  const revealFocused=useCallback(()=>{
    if(Keyboard.isVisible()&&focused.current!==null)scroll.current?.scrollResponderScrollNativeHandleToKeyboard(focused.current,16,true);
  },[]);
  useEffect(()=>{
    // Focus can arrive before the keyboard or the resized Modal viewport. Recheck
    // the same focused field on the actual keyboard/layout events, without timers.
    const shown=Keyboard.addListener("keyboardDidShow",revealFocused);
    return()=>{shown.remove();focused.current=null};
  },[revealFocused]);
  return <KeyboardAvoidingView style={[styles.backdrop,isRTL(locale)&&styles.rtl]} behavior={Platform.OS==="ios"?"padding":"height"} onLayout={revealFocused}>
    <SafeAreaView edges={["bottom","left","right"]} style={styles.sheetFrame}>
      <View style={styles.sheetHeader}>
        <Text accessibilityRole="header" style={styles.sheetTitle}>{title}</Text>
        <ActionTouch accessibilityRole="button" accessibilityLabel={`${translate(locale,"close")} ${title}`} onPress={close} hitSlop={2} style={styles.iconButton}><X color={ACTIVE_COLORS.ink} size={20}/></ActionTouch>
      </View>
      <ScrollView ref={scroll} style={styles.sheetViewport} contentContainerStyle={styles.sheet} keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS==="ios"?"interactive":"on-drag"}
        onFocus={event=>{focused.current=event.nativeEvent.target;revealFocused()}} onBlur={event=>{if(focused.current===event.nativeEvent.target)focused.current=null}}>
        {children}
      </ScrollView>
      {actions?<View style={styles.sheetActions}>{actions}</View>:null}
    </SafeAreaView>
  </KeyboardAvoidingView>
}
function Disclosure({label,children}:{label:string;children:React.ReactNode}){
  const [open,setOpen]=useState(false);
  return <View style={styles.disclosure}>
    <ActionTouch accessibilityRole="button" accessibilityLabel={label} accessibilityState={{expanded:open}} onPress={()=>setOpen(value=>!value)} style={styles.disclosureToggle}>
      <Text style={styles.disclosureLabel}>{label}</Text>
      <ChevronDown color={ACTIVE_COLORS.muted} size={18} style={open?styles.chevronOpen:undefined}/>
    </ActionTouch>
    {open?<PageIn style={styles.disclosureBody}>{children}</PageIn>:null}
  </View>
}

type ButtonProps={label:string;onPress:()=>void;disabled?:boolean;icon?:React.ReactNode};
function Button({label,onPress,disabled=false,icon,inline=false}:ButtonProps&{inline?:boolean}){
  return <ActionTouch accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled} onPress={onPress}
    style={[styles.button,inline&&styles.inlineAction]}>
    {icon}<Text style={styles.buttonText}>{label}</Text>
  </ActionTouch>
}

function SecondaryButton({label,onPress,disabled=false,icon,kind="default",caption,details,hint}:ButtonProps&{
  kind?:"default"|"link"|"row"|"paired"|"balance";caption?:string;details?:React.ReactNode;hint?:string;
}){
  const locale=useContext(WalletLocaleContext);
  const [expanded,setExpanded]=useState(false);
  const props={accessibilityRole:"button" as const,accessibilityLabel:label,accessibilityHint:hint,accessibilityState:{disabled},disabled,onPress};
  if(kind==="balance")return <>
    <View style={styles.balanceTools}>
      <ActionTouch {...props} accessibilityLabel={caption??label} accessibilityHint={caption&&caption!==label?label:undefined}
        accessibilityState={{disabled,busy:disabled}} style={styles.refreshButton}>
        {disabled?<ActivityIndicator size="small" color={ACTIVE_COLORS.blue}/>:<RefreshCw size={17} color={ACTIVE_COLORS.blue}/>}
        <Text style={styles.refreshText}>{caption??label}</Text>
      </ActionTouch>
      {details?<ActionTouch accessibilityRole="button" accessibilityState={{expanded}} accessibilityLabel={walletDashboardCopy(locale,expanded?"hide":"details")}
        onPress={()=>setExpanded(open=>!open)} style={styles.showBalanceDetails}>
        <Text style={styles.detailsText}>{walletDashboardCopy(locale,expanded?"hide":"details")}</Text>
        <ChevronDown size={17} color={ACTIVE_COLORS.muted} style={expanded?styles.chevronOpen:undefined}/>
      </ActionTouch>:null}
    </View>
    {expanded&&details?<PageIn style={styles.balanceDetails}>{details}</PageIn>:null}
  </>;
  if(kind==="row")return <ActionTouch {...props} style={styles.menuItem}>
    {icon?<View style={styles.menuIcon}>{icon}</View>:null}
    <Text style={styles.menuLabel}>{label}</Text>
    <ChevronRight color={ACTIVE_COLORS.muted} size={17} style={isRTL(locale)?styles.chevronOpen:undefined}/>
  </ActionTouch>;
  return <ActionTouch {...props} style={[styles.secondaryButton,kind==="link"&&styles.linkButton,kind==="paired"&&styles.pairedAction]}>
    {icon}<Text style={[styles.secondaryText,kind==="link"&&styles.chosenText]}>{label}</Text>
  </ActionTouch>
}

function DangerButton({label,onPress,disabled=false}:{label:string;onPress:()=>void;disabled?:boolean}){
  return <ActionTouch accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled} onPress={onPress} style={styles.dangerButton}>
    <Trash2 color={ACTIVE_COLORS.danger} size={18}/><Text style={styles.dangerText}>{label}</Text>
  </ActionTouch>
}
function Quick({icon,label,onPress,disabled=false}:ButtonProps){
  return <ActionTouch accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled} onPress={onPress} style={styles.quick}>
    <View style={styles.quickIcon}>{icon}</View><Text style={styles.quickText}>{label}</Text>
  </ActionTouch>
}
function Field({label,value,onChangeText,secure=false,multiline=false,numeric=false}:{label:string;value:string;onChangeText:(v:string)=>void;secure?:boolean;multiline?:boolean;numeric?:boolean}){
  const effectiveMultiline=multiline&&!secure;
  const [focused,setFocused]=useState(false);
  return <View style={styles.field}>
    <Text style={[styles.fieldLabel,focused&&styles.chosenText]}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} secureTextEntry={secure} multiline={effectiveMultiline}
      keyboardType={numeric?"number-pad":"default"} autoCapitalize="none" autoCorrect={false}
      onFocus={()=>setFocused(true)} onBlur={()=>setFocused(false)}
      style={[styles.input,effectiveMultiline&&styles.multiline,focused&&styles.focusedInput]}/>
  </View>
}
function InfoCard({title,body}:{title:string;body:string}){return <View style={styles.info}><ShieldCheck color={ACTIVE_COLORS.ink}/><View style={styles.infoCopy}><Text style={styles.infoTitle}>{title}</Text><Text style={styles.infoBody}>{body}</Text></View></View>}
function ReviewRow({label,value}:{label:string;value:string}){return <View style={styles.reviewRow}><Text style={styles.reviewLabel}>{label}</Text><Text selectable style={styles.reviewValue}>{value}</Text></View>}
function short(value:string){return `${value.slice(0,11)}…${value.slice(-8)}`}
function message(value:unknown){return value instanceof Error?value.message:String(value)}

function createStyles(scale=1,systemFontScale=1){
  const secondary=ACTIVE_COLORS.muted,outline=ACTIVE_COLORS.ink==="#000000"?1:0;
  const mono=Platform.select({ios:"Menlo",android:"monospace"});
  const base=StyleSheet.create({
  safe:{flex:1,backgroundColor:ACTIVE_COLORS.white},
  rtl:{direction:"rtl"},
  workspace:{flex:1},
  screen:{flexGrow:1,paddingHorizontal:22,paddingVertical:28,alignItems:"center",justifyContent:"center"},
  header:{width:"100%",maxWidth:620,alignSelf:"center",minHeight:64,paddingVertical:8,paddingHorizontal:22,flexDirection:"row",alignItems:"center",gap:10},
  brandLogo:{flexShrink:0,width:41.8,height:22},
  headerBrand:{flex:1,minWidth:0,flexDirection:"row",flexWrap:"wrap",alignItems:"baseline",columnGap:12,rowGap:2},
  headerActions:{flexShrink:0,flexDirection:"row",gap:8},
  brand:{color:ACTIVE_COLORS.ink,fontSize:21,fontWeight:"700",letterSpacing:-0.65,flexShrink:1},
  network:{color:secondary,fontSize:13,fontWeight:"500",flexShrink:1},
  iconButton:{flexShrink:0,width:44,height:44,alignItems:"center",justifyContent:"center"},
  testBanner:{width:"100%",maxWidth:620,alignSelf:"center",flexDirection:"row",alignItems:"center",gap:8,paddingHorizontal:22,paddingVertical:9,backgroundColor:ACTIVE_COLORS.surface},
  offlineBanner:{flex:1,fontSize:14,lineHeight:20,color:ACTIVE_COLORS.warning,fontWeight:"500"},
  notice:{paddingHorizontal:22,paddingVertical:10,minHeight:48,backgroundColor:ACTIVE_COLORS.surface,flexDirection:"row",alignItems:"center",gap:12},
  noticeText:{flex:1,color:ACTIVE_COLORS.ink,fontSize:15,lineHeight:22},
  bannerError:{marginHorizontal:18,marginTop:12,padding:13,borderRadius:12,alignItems:"center",backgroundColor:"#FEF3F2",flexDirection:"row",gap:10},
  heroIcon:{minHeight:48,alignItems:"center",justifyContent:"center",marginBottom:16},
  entryContent:{width:"100%",maxWidth:420,alignItems:"center"},
  entryTitle:{fontSize:30,letterSpacing:-0.65,fontWeight:"600",color:ACTIVE_COLORS.ink,textAlign:"center",marginTop:5},
  entryReminder:{color:ACTIVE_COLORS.warning,fontSize:14,lineHeight:21,marginTop:12,textAlign:"center"},
  eyebrow:{color:secondary,fontSize:15,fontWeight:"500",textAlign:"center"},
  title:{color:ACTIVE_COLORS.ink,fontSize:22,fontWeight:"700",letterSpacing:-.4,marginTop:8,textAlign:"center"},
  lockAddress:{fontFamily:mono,fontSize:14,writingDirection:"ltr",color:secondary,marginTop:8,marginBottom:26,textAlign:"center"},
  centerText:{color:secondary,fontSize:16,lineHeight:24,textAlign:"center",maxWidth:410,marginTop:10},
  muted:{color:ACTIVE_COLORS.muted,marginTop:12,fontSize:15},
  recoveryHint:{fontSize:14,lineHeight:21,color:secondary,textAlign:"center",maxWidth:320,marginTop:4},
  footnote:{color:secondary,fontSize:13,lineHeight:20,textAlign:"center",marginTop:14},

  dashboard:{width:"100%",maxWidth:620,alignSelf:"center",paddingHorizontal:22,paddingTop:6,paddingBottom:32},
  dashboardTitle:{fontSize:28,fontWeight:"600",letterSpacing:-0.55,color:ACTIVE_COLORS.ink,marginTop:16,marginBottom:2},
  sectionLabel:{marginTop:24},
  groupTitle:{fontSize:15,fontWeight:"600",color:secondary,marginTop:30,marginBottom:4},
  accountPicker:{minHeight:66,paddingVertical:14,flexDirection:"row",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",columnGap:12,rowGap:5,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:ACTIVE_COLORS.line},
  accountIdentity:{maxWidth:"100%",flexDirection:"row",alignItems:"center",gap:6,flexShrink:1},
  accountName:{flex:1,minWidth:0},
  accountLabel:{color:ACTIVE_COLORS.ink,fontSize:17,fontWeight:"600",flexShrink:1},
  address:{color:secondary,fontSize:14,fontFamily:mono,writingDirection:"ltr",flexShrink:1},
  smallAddress:{color:secondary,fontSize:13,fontFamily:mono,writingDirection:"ltr",marginTop:4},
  accountMenu:{backgroundColor:ACTIVE_COLORS.surface,paddingHorizontal:14,marginBottom:6},
  accountRow:{minHeight:58,paddingVertical:10,flexDirection:"row",alignItems:"center",gap:12,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:ACTIVE_COLORS.line},
  chevronOpen:{transform:[{rotate:"180deg"}]},
  link:{color:ACTIVE_COLORS.ink,fontWeight:"500",fontSize:16,flexShrink:1},

  balanceBlock:{backgroundColor:ACTIVE_COLORS.white,paddingTop:26},
  balanceLine:{flexDirection:"row",flexWrap:"wrap",alignItems:"baseline",columnGap:9,marginTop:6,minWidth:0},
  balanceLabel:{color:secondary,fontWeight:"500",fontSize:15},
  balance:{color:ACTIVE_COLORS.ink,fontSize:46,fontWeight:"600",letterSpacing:-1.2,fontVariant:["tabular-nums"],writingDirection:"ltr",maxWidth:"100%",flexShrink:1},
  balanceMedium:{fontSize:31,letterSpacing:-0.65},
  balanceLong:{fontSize:22,letterSpacing:-0.25},
  assetUnit:{fontSize:17,color:secondary,fontWeight:"500",writingDirection:"ltr",flexShrink:0},
  balanceMeta:{color:secondary,fontSize:14,lineHeight:21,marginTop:6},
  balanceFreshness:{color:secondary,fontSize:14,lineHeight:21,fontWeight:"500",fontVariant:["tabular-nums"],marginTop:7},
  balanceTools:{flexDirection:"row",alignItems:"center",flexWrap:"wrap",justifyContent:"space-between",columnGap:14,rowGap:8,marginTop:6},
  refreshButton:{minHeight:48,flexShrink:1,paddingVertical:10,flexDirection:"row",alignItems:"center",justifyContent:"center",gap:7},
  refreshText:{color:ACTIVE_COLORS.blue,fontWeight:"600",fontSize:15,flexShrink:1},
  showBalanceDetails:{minHeight:48,flexDirection:"row",alignItems:"center",justifyContent:"center",gap:5,flexShrink:1},
  detailsText:{color:secondary,fontSize:15,fontWeight:"500",flexShrink:1},
  balanceDetails:{borderTopWidth:StyleSheet.hairlineWidth,borderTopColor:ACTIVE_COLORS.line,paddingTop:4,paddingBottom:6},
  mainActions:{flexDirection:"row",alignItems:"stretch",flexWrap:"wrap",gap:12,marginTop:16},
  actionCell:{flexGrow:1,flexShrink:1,flexBasis:Math.round(136*Math.max(1,scale*systemFontScale)),minWidth:0,maxWidth:"100%"},
  actionHint:{marginTop:12,color:secondary,fontSize:14,lineHeight:20},
  menuItem:{width:"100%",flexDirection:"row",alignItems:"center",gap:13,minHeight:60,paddingVertical:13,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:ACTIVE_COLORS.line},
  menuIcon:{width:22,height:24,alignItems:"center",justifyContent:"center"},
  menuLabel:{color:ACTIVE_COLORS.ink,fontSize:16,lineHeight:23,fontWeight:"400",flex:1},
  recordIntro:{paddingTop:20,paddingBottom:6},
  recordIntroTitle:{fontSize:18,color:ACTIVE_COLORS.ink,fontWeight:"600",marginBottom:3},
  tabs:{flexDirection:"row",alignItems:"stretch",backgroundColor:ACTIVE_COLORS.surface,borderTopWidth:StyleSheet.hairlineWidth,borderColor:ACTIVE_COLORS.line,paddingHorizontal:8,paddingTop:4,gap:4},
  tab:{flex:1,minWidth:0,minHeight:60,alignItems:"center",justifyContent:"center",paddingVertical:6,paddingHorizontal:2,marginBottom:3,gap:4},
  tabGlyph:{minHeight:25,maxWidth:"100%",alignItems:"center",justifyContent:"center"},
  tabText:{textAlign:"center",fontSize:13,fontWeight:"500",color:secondary},
  activeTabText:{color:ACTIVE_COLORS.blue,fontWeight:"600"},
  quickRow:{flexDirection:"row",justifyContent:"space-around",marginTop:20,gap:8},
  quick:{alignItems:"center",flex:1,minWidth:0,paddingHorizontal:3},
  quickIcon:{width:48,height:48,alignItems:"center",justifyContent:"center"},
  quickText:{color:ACTIVE_COLORS.ink,fontSize:15,fontWeight:"500",marginTop:4,textAlign:"center",flexShrink:1},

  button:{width:"100%",maxWidth:420,minHeight:50,borderRadius:12,backgroundColor:ACTIVE_COLORS.ink,alignItems:"center",justifyContent:"center",flexDirection:"row",gap:9,paddingHorizontal:18,paddingVertical:15,marginTop:18,alignSelf:"center"},
  inlineAction:{flexGrow:1,minHeight:54,paddingHorizontal:10,marginTop:0,maxWidth:"100%"},
  buttonText:{color:ACTIVE_COLORS.white,fontSize:16,fontWeight:"600",flexShrink:1,textAlign:"center"},
  secondaryButton:{width:"100%",maxWidth:420,minHeight:50,borderRadius:12,borderWidth:outline,borderColor:ACTIVE_COLORS.line,backgroundColor:ACTIVE_COLORS.surface,alignItems:"center",justifyContent:"center",flexDirection:"row",gap:9,paddingHorizontal:16,paddingVertical:13,marginTop:12,alignSelf:"center"},
  secondaryText:{color:ACTIVE_COLORS.ink,fontSize:16,fontWeight:"600",flexShrink:1,textAlign:"center"},
  pairedAction:{flexGrow:1,minHeight:54,marginTop:0,paddingHorizontal:10,maxWidth:"100%"},
  linkButton:{marginTop:8,borderWidth:0,backgroundColor:"transparent"},
  dangerButton:{width:"100%",minHeight:50,borderRadius:15,borderWidth:1,borderColor:"#FECDCA",alignItems:"center",justifyContent:"center",flexDirection:"row",gap:9,paddingHorizontal:16,paddingVertical:13,marginTop:22},
  dangerText:{color:ACTIVE_COLORS.danger,fontWeight:"600",fontSize:15,flexShrink:1,textAlign:"center"},
  pressed:{opacity:.72},
  disabled:{opacity:.55},
  info:{width:"100%",maxWidth:580,marginTop:16,paddingVertical:12,flexDirection:"row",gap:12},
  infoCopy:{flex:1,minWidth:0},
  infoTitle:{color:ACTIVE_COLORS.ink,fontWeight:"600",fontSize:16},
  infoBody:{color:secondary,fontSize:15,lineHeight:22,marginTop:5},
  error:{color:ACTIVE_COLORS.danger,fontSize:14,lineHeight:21,marginTop:12,flexShrink:1},
  disclosure:{width:"100%",marginTop:8},
  disclosureToggle:{minHeight:48,flexDirection:"row",gap:8,alignItems:"center",justifyContent:"space-between",paddingVertical:9},
  disclosureLabel:{color:secondary,fontSize:15,fontWeight:"500",flexShrink:1},
  disclosureBody:{paddingBottom:12},
  backdrop:{flex:1,justifyContent:"flex-end",backgroundColor:"rgba(20,21,20,.4)"},
  sheetFrame:{height:"92%",width:"100%",maxWidth:620,alignSelf:"center",backgroundColor:ACTIVE_COLORS.white,borderTopLeftRadius:20,borderTopRightRadius:20,overflow:"hidden"},
  sheetViewport:{flex:1,minHeight:0,backgroundColor:ACTIVE_COLORS.white},
  sheet:{paddingHorizontal:22,paddingBottom:28},
  sheetHeader:{flexShrink:0,flexDirection:"row",alignItems:"center",minHeight:64,paddingHorizontal:22,paddingTop:13,paddingBottom:10,gap:12,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:ACTIVE_COLORS.line},
  sheetActions:{flexShrink:0,paddingHorizontal:20,paddingBottom:16,borderTopWidth:StyleSheet.hairlineWidth,borderTopColor:ACTIVE_COLORS.line,alignItems:"center"},
  sheetTitle:{color:ACTIVE_COLORS.ink,fontSize:21,fontWeight:"600",flex:1},
  sheetText:{color:secondary,fontSize:14,lineHeight:21,marginTop:14},
  localeRow:{minHeight:54,flexDirection:"row",alignItems:"center",gap:12,paddingVertical:10,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:ACTIVE_COLORS.line},
  sizeOptions:{marginTop:14,flexDirection:"row",flexWrap:"wrap",gap:8},
  sizeOption:{minHeight:48,flexBasis:78,flexGrow:1,paddingVertical:10,paddingHorizontal:8,alignItems:"center",justifyContent:"center",borderRadius:10,backgroundColor:ACTIVE_COLORS.surface,borderWidth:outline,borderColor:ACTIVE_COLORS.line},
  sizeOptionLabel:{fontSize:15,color:secondary,fontWeight:"500",textAlign:"center",flexShrink:1},
  optionName:{fontSize:16,fontWeight:"500",flex:1,color:ACTIVE_COLORS.ink},
  chosenOption:{backgroundColor:ACTIVE_COLORS.white,borderWidth:1,borderColor:ACTIVE_COLORS.blue},
  chosenText:{color:ACTIVE_COLORS.blue,fontWeight:"700"},
  auditRow:{paddingVertical:15,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:ACTIVE_COLORS.line},
  field:{marginTop:18},
  fieldLabel:{color:secondary,fontSize:14,fontWeight:"600",marginBottom:8},
  input:{minHeight:52,paddingVertical:12,borderWidth:1,borderColor:ACTIVE_COLORS.muted,borderRadius:10,paddingHorizontal:14,color:ACTIVE_COLORS.ink,fontSize:16},
  focusedInput:{borderColor:ACTIVE_COLORS.blue,backgroundColor:ACTIVE_COLORS.white},
  multiline:{minHeight:86,textAlignVertical:"top",paddingTop:14},
  recoveryKey:{fontFamily:mono,fontSize:14,lineHeight:22,color:ACTIVE_COLORS.ink,backgroundColor:ACTIVE_COLORS.surface,padding:16,borderRadius:14,marginTop:18},
  qrRecipient:{width:"100%",marginTop:14,paddingHorizontal:14,paddingTop:14,borderRadius:12,backgroundColor:ACTIVE_COLORS.surface},
  qrAddress:{color:ACTIVE_COLORS.ink,fontSize:14,lineHeight:21,writingDirection:"ltr",textAlign:"left",fontFamily:mono},
  qrClear:{alignItems:"center",justifyContent:"center",minHeight:48,paddingVertical:8},
  receiveContent:{width:"100%",maxWidth:420,alignSelf:"center"},
  receiveName:{textAlign:"center",fontSize:21,color:ACTIVE_COLORS.ink,fontWeight:"600",marginTop:22},
  receiveNetwork:{textAlign:"center",fontSize:14,color:secondary,marginTop:5,writingDirection:"ltr"},
  receiveHint:{color:secondary,fontSize:14,lineHeight:21,textAlign:"center",marginTop:10},
  receiveFeedback:{fontSize:14,lineHeight:21,textAlign:"center",color:ACTIVE_COLORS.blue,marginTop:12},
  qr:{alignSelf:"center",alignItems:"center",justifyContent:"center",marginVertical:15,backgroundColor:ACTIVE_COLORS.white},
  fullAddress:{fontSize:15,lineHeight:23,fontFamily:mono,writingDirection:"ltr",paddingHorizontal:10,color:ACTIVE_COLORS.ink,textAlign:"center"},
  authorizationLead:{color:secondary,fontSize:14,lineHeight:21,marginVertical:12},
  reviewRow:{paddingVertical:12,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:ACTIVE_COLORS.line,flexDirection:"row",gap:12},
  reviewLabel:{color:secondary,fontSize:14,maxWidth:"40%",flexShrink:1,width:100},
  reviewValue:{color:ACTIVE_COLORS.ink,fontSize:15,lineHeight:22,flex:1,textAlign:"right"},
  scopeExplain:{color:secondary,fontSize:13,lineHeight:19,marginTop:8},
  approvalButtons:{width:"100%"},
  aiOutput:{color:ACTIVE_COLORS.ink,fontSize:14,lineHeight:21,backgroundColor:ACTIVE_COLORS.surface,padding:14,borderRadius:12,marginTop:14},
  controlStatus:{marginTop:14,paddingVertical:14,flexDirection:"row",alignItems:"flex-start",gap:12,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:ACTIVE_COLORS.line},
  statusDot:{width:10,height:10,borderRadius:5,marginTop:4},
  nativeList:{borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:ACTIVE_COLORS.line},
  nativeListHeader:{minHeight:64,paddingVertical:12,flexDirection:"row",alignItems:"center",gap:10},
  riskInspector:{paddingBottom:12},
  missingList:{paddingVertical:16},
  });
  return StyleSheet.create(Object.fromEntries(Object.entries(base).map(([name,rule])=>[name,{
    ...rule,
    ...("fontSize" in rule?{fontSize:rule.fontSize*scale}:{}),
    ...("lineHeight" in rule?{lineHeight:rule.lineHeight*scale}:{}),
  }]))) as typeof base;
}
