import {capturePQTransferV2OriginalDATA} from './wallet-pq-v2-original.mjs';
import { randomUUID,createHash } from "node:crypto";
import {types as nativeTypes} from 'node:util';
import { Wallet, TypedDataEncoder, formatEther, getBytes, isAddress, isHexString } from "ethers";
import { createProductSessionReturnURL, parseProductSessionRequest,parseProductSessionWalletURL,evmAddressFromYNX,ynxAddressFromEVM,productSessionRequestDigest,canonicalJSON } from "@ynx-chain/wallet-auth";
import { providerError } from "./desktop-wallet-vault.mjs";
import { PRODUCT_SESSION_REGISTRY, YNX_TESTNET_CHAIN_QUANTITY } from "./wallet-auth-contract.mjs";
import { CENTRAL_BROWSER_METHOD, parseCentralSignIn, signCentralSignIn } from "./central-browser-sign-in.mjs";
import {PermissionEpoch,bindPermissionGuard} from "./permission-lease.mjs";
import {inspectPQWalletActionPolicy,inspectPQAuthorizationView,planPQNativeTransfer,assertPQAuthorizationCurrent,pqRegisteredPublicBinding,planPQAccountMigration,preparePQClassicMigrationAuthorization,preparePQClassicMigrationProof,preparePQReviewedMigrationTransport,planPQAccountRevocation} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {createPQWalletMigrationPossession,signPQWalletProductSessionApproval,signPQWalletProductSessionApprovalV4,signPQWalletAccountRevocation} from '@ynx-chain/wallet-auth/pq-wallet-key-backup';
import {captureProductSessionAccountPolicy,readProductSessionAccountPolicy,pqProductSessionRegisteredPublicBinding} from '@ynx-chain/wallet-auth/product-session-account-policy';
import {preparePQProductSessionApproval,verifyPQProductSessionApproval} from '@ynx-chain/wallet-auth/product-session-pq-approval';
import {preparePQProductSessionApprovalV4,verifyProductSessionApprovalV4Data} from '@ynx-chain/wallet-auth/product-session-pq-v4-codec';
import {readOriginalDeviceRegistrationAccountReview,captureOriginalDeviceRegistrationPolicySnapshot,submitOriginalDeviceRegistrationPair,submitOriginalDeviceRegistrationCompletion,closeOriginalDeviceRegistrationClient,readOriginalDeviceRegistrationCleanupDATA,captureOriginalDeviceRegistrationApproval,retainOriginalDeviceRegistrationFailure,recordOriginalDeviceCompletionFailure} from './original-device-registration-controller.mjs';
import {pqPublicBindingToRegistrationKeys,encodePQNativeTransfer,decodePQTransferRequest,encodePQRegistrationIntent,decodePQAccountInitialRequest} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {readPQTransferOriginal,preparePQMigrationOriginal} from './features/pq-transaction/transfer-binding.mjs';
import {assertPQMigrationRequestPolicy} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {pqMigrationBroadcastPermissionRequest} from './features/pq-transaction/migration-permission-binding.mjs';
import {pqBroadcastPermissionRequest} from './features/pq-transaction/submission.mjs';
import {encodePQNativeAction} from '@ynx-chain/wallet-auth/pq-native-action';
import {preparePQTypedActionReview,enterPQReviewedNativeTypedAction,readPQTypedActionInvoiceReviewData,cancelPQTypedActionReview} from './features/pq-transaction/typed-action-caller.mjs';
import {capturePQContractDeploymentMaterialData} from '@ynx-chain/wallet-auth/pq-contract-deployment-transport';
import {inspectPQGoValidatedContractMaterial} from './features/pq-transaction/contract-deployment-material.mjs';
import {pqTypedSignPermissionRequest,pqTypedBroadcastPermissionRequest} from './wallet-pq-typed-permission.mjs';
import {PRIVATE_FILE_MAX_BYTES} from './bounded-private-file-read.mjs';
import {createPQOriginalRecord} from './wallet-pq-intent-record.mjs';
import {createPQTypedPreparation} from './wallet-pq-typed-preparation.mjs';
import {normalizePQAccountInitialInput,preparePQAccountInitialSignReview,preparePQAccountInitialBroadcastReview,projectPQAccountInitialReview} from './wallet-pq-account-initial-review.mjs';
import {retainPQPolicyResource} from './wallet-pq-policy-owner.mjs';
import {isOriginalWalletEthereumValuePolicy,readOriginalWalletEthereumValuePolicyRequest} from './original-policy-supplier/transaction-resource.mjs';
import {encodePQEthereumValueIntent} from './wallet-pq-ethereum-value-intent.mjs';
import {createPQTransferPreview} from './wallet-pq-transfer-preview.mjs';
import {assertSessionReturnTransport} from './wallet-session-return-boundary.mjs';
import {prepareSessionPublicationReturn,sessionPublicationOutcome} from './wallet-session-publication.mjs';
import {PQ_CONNECTION_METHODS,parsePQConnectionRequest,readWalletPQConnection} from './wallet-pq-connection-contract.mjs';

export const YNX_EIP155_CHAIN = "eip155:6423";
export const YNX_EVM_CHAIN_ID = YNX_TESTNET_CHAIN_QUANTITY;
export const APPROVAL_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_REQUESTS = 64;
const MAX_PENDING_REQUESTS_PER_ORIGIN = 8;
// A copy may carry valid signed bytes and report a successful *copy* after
// losing the original call's acknowledgement. Preserve it without completing
// permission or publishing a signed record. Only direct complete tuples can
// start early custody. Member-only callbacks still require Vault return.
function nativeResultDisposition(outcome){
  if(outcome.readbackOnly===true)return 'retain-only';
  if(outcome.callStatus===0&&outcome.copyStatus===0&&outcome.primitiveStatus===0&&outcome.cleanupStatus===2&&outcome.selected===true)return 'direct';
  return ['callStatus','copyStatus','primitiveStatus','cleanupStatus','selected'].some(k=>Object.hasOwn(outcome,k))?'retain-only':'member-only';
}
const unconfirmedSign=()=>providerError(4100,'PQ_NATIVE_SIGN_RESULT_UNCONFIRMED','Keep the original signer result; do not retry.');
const originalPQTransactionReviewBorrows=new WeakSet();
export const isOriginalPQTransactionReviewBorrow=value=>originalPQTransactionReviewBorrows.has(value);
const originalPQMigrationBroadcastReviewBorrows=new WeakSet();
export const isOriginalPQMigrationBroadcastReviewBorrow=value=>originalPQMigrationBroadcastReviewBorrows.has(value);
const originalPQAccountInitialReviewBorrows=new WeakSet();
export const isOriginalPQAccountInitialReviewBorrow=value=>originalPQAccountInitialReviewBorrows.has(value);
export const APPROVAL_METHODS = Object.freeze([
  "eth_requestAccounts",
  "wallet_requestPermissions",
  "personal_sign",
  "eth_signTypedData_v4",
  "eth_sendTransaction",
  "ynx_requestProductSessionV2",
  ...PQ_CONNECTION_METHODS,
  CENTRAL_BROWSER_METHOD
]);

export class DesktopWalletAuthority {
  #reviewLeases = new WeakMap();
  #activeReviews = new Map();
  #pqReviews = new WeakMap();
  #pqPolicySource; #pqPolicyRecognized; #pqNetworkId; #pqOwners=new Set();
  #pqSessionSource; #pqSessionRecognized;
  #sessionReturnClient;
  #pqAcquiring=false;
  #pqInFlight=new Set(); #pqShuttingDown=false; #pqShutdownPass=null;
  #pqTxSource; #pqTxRecognized; #pqTxOwners=new Set();
  #pqBroadcastSource;
  #pqPayBroadcastSource;
  #onPQReviewInvalidated; #onPQReviewSettled; #pqReviewByOwner=new WeakMap(); #pqReviewNotified=new WeakSet();
  #pqInitialReviews=new WeakMap(); #pqInitialAcquiring=false;
  #pqInitialSource; #pqInitialSourceRecognized; #pqInitialPermission; #pqInitialPermissionRecognized; #pqInitialOwners=new Set();
  #pqInitialBroadcast;
  constructor({ vault, permissions, transactionSender, requestId = randomUUID, clock = () => new Date(), pqPolicySource = null, pqPolicyRecognized = null, pqNetworkId = null, pqSessionSource = null, pqSessionRecognized = null, sessionReturnClient = null, pqTransactionPermissionSource=null, pqTransactionPermissionRecognized=null, pqBroadcastSource=null,pqPayBroadcastSource=null,onPQReviewInvalidated=()=>{},onPQReviewSettled=()=>{},pqAccountInitialSource=null,pqAccountInitialSourceRecognized=null,pqAccountInitialPermissionSource=null,pqAccountInitialPermissionRecognized=null,pqAccountInitialBroadcastSource=null }) {
    if(typeof onPQReviewInvalidated!=='function')throw Error('Invalid review retirement hook');this.#onPQReviewInvalidated=onPQReviewInvalidated;
    if(typeof onPQReviewSettled!=='function')throw Error('Invalid review settlement hook');this.#onPQReviewSettled=onPQReviewSettled;
    this.vault = vault;
    this.permissions = permissions;
    this.transactionSender = transactionSender;
    this.requestId = requestId;
    this.clock = clock;
    this.pending = new Map();
    // Fixed original-main supply only. No renderer DTO, parsed execution view,
    // session committed checkpoint or optional peer can manufacture this source.
    if(pqPolicySource!==null&&typeof pqPolicySource!=='function')throw Error('PQ_POLICY_SOURCE_INVALID');
    if(pqNetworkId!==null&&(typeof pqNetworkId!=='string'||! /^[0-9a-f]{64}$/.test(pqNetworkId)))throw Error('PQ_POLICY_NETWORK_INVALID');
    if(pqPolicyRecognized!==null&&typeof pqPolicyRecognized!=='function')throw Error('PQ_POLICY_PREDICATE_INVALID');
    this.#pqPolicySource=pqPolicySource;this.#pqPolicyRecognized=pqPolicyRecognized;this.#pqNetworkId=pqNetworkId;
    if(pqSessionSource!==null&&typeof pqSessionSource!=='function'||pqSessionRecognized!==null&&typeof pqSessionRecognized!=='function')throw Error('PQ_SESSION_SOURCE_INVALID');
    this.#pqSessionSource=pqSessionSource;this.#pqSessionRecognized=pqSessionRecognized;
    this.#sessionReturnClient=sessionReturnClient;
    if(pqTransactionPermissionSource!==null&&typeof pqTransactionPermissionSource!=='function'||pqTransactionPermissionRecognized!==null&&typeof pqTransactionPermissionRecognized!=='function')throw Error('PQ_TRANSACTION_PERMISSION_SOURCE_INVALID');
    this.#pqTxSource=pqTransactionPermissionSource;this.#pqTxRecognized=pqTransactionPermissionRecognized;
    if(pqBroadcastSource!==null&&typeof pqBroadcastSource!=='function')throw Error('PQ_BROADCAST_SOURCE_INVALID');this.#pqBroadcastSource=pqBroadcastSource;
    if(pqPayBroadcastSource!==null&&typeof pqPayBroadcastSource!=='function')throw Error('PQ_PAY_BROADCAST_SOURCE_INVALID');this.#pqPayBroadcastSource=pqPayBroadcastSource;
    if([pqAccountInitialSource,pqAccountInitialSourceRecognized,pqAccountInitialPermissionSource,pqAccountInitialPermissionRecognized].some(v=>v!==null&&typeof v!=='function'))throw Error('PQ_INITIAL_SOURCE_INVALID');
    this.#pqInitialSource=pqAccountInitialSource;this.#pqInitialSourceRecognized=pqAccountInitialSourceRecognized;this.#pqInitialPermission=pqAccountInitialPermissionSource;this.#pqInitialPermissionRecognized=pqAccountInitialPermissionRecognized;
    if(pqAccountInitialBroadcastSource!==null&&typeof pqAccountInitialBroadcastSource!=='function')throw Error('PQ_INITIAL_BROADCAST_SOURCE_INVALID');this.#pqInitialBroadcast=pqAccountInitialBroadcastSource;
  }
  #setPQReview(pending,review){this.#pqReviews.set(pending,review);if(review.owner)this.#pqReviewByOwner.set(review.owner,pending);}
  #notifyPQReviewSettled(owner){
    const pending=this.#pqReviewByOwner.get(owner);if(!pending||this.#pqReviewNotified.has(owner)||this.pending.has(pending.id)||this.#activeReviews.has(pending.id))return;
    const state=owner.status();if(state.closed!==true||state.cleanupDebt||this.#pqTxOwners.size||this.vault.pqCleanupUnresolved?.()===true)return;
    if(this.#onPQReviewSettled(pending.id,this)!==false)this.#pqReviewNotified.add(owner);
  }
  #closePQ(owner,...causes){
    if(causes.length)owner.retire(causes[0]);
    const pass=owner.close();void pass.then(()=>{if(!owner.status().cleanupDebt)this.#pqOwners.delete(owner);this.#notifyPQReviewSettled(owner);},()=>{}).catch(()=>{});return pass;
  }

  #trackPQ(action){
    if(this.#pqShuttingDown)return Promise.reject(providerError(4100,'PQ_SHUTDOWN_ENTERED','Wallet is closing.'));
    const pass=Promise.resolve().then(()=>{if(this.#pqShuttingDown)throw providerError(4100,'PQ_SHUTDOWN_ENTERED','Wallet is closing.');return action();});this.#pqInFlight.add(pass);
    void pass.then(()=>this.#pqInFlight.delete(pass),()=>this.#pqInFlight.delete(pass));return pass;
  }
  requestPQTransfer(input){return this.#trackPQ(()=>this.#preparePQTransfer(input));}
  previewTransfer(input){return this.requestPQTransfer(input);}
  requestPQEthereumValuePreview(input){return this.#trackPQ(()=>this.#preparePQEthereumValuePreview(input));}
  readPQAccountAuthorization(){return this.#trackPQ(()=>this.#readPQAccountAuthorization());}
  async #readPQAccountAuthorization(){
    if(!this.#pqPolicySource||!this.#pqPolicyRecognized)throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Original account authorization Source is unavailable.');
    if(this.#pqAcquiring||this.#pqOwners.size)throw providerError(4100,'PQ_POLICY_RESOURCE_UNRESOLVED','Finish the current original policy operation first.');
    const guard=this.vault.authorization.current(),status=await this.vault.status();guard.assert();
    if(!status.initialized||status.account!==guard.account)throw providerError(4100,'ACCOUNT_CHANGED','Select the original account.');
    if(this.#pqAcquiring||this.#pqOwners.size)throw providerError(4100,'PQ_POLICY_RESOURCE_UNRESOLVED','Finish the current original policy operation first.');
    let resource,owner,result,failed=false,cause;
    try{
      this.#pqAcquiring=true;
      try{resource=await this.#pqPolicySource({networkId:this.#pqNetworkId,nativeChainId:'6423',owner:status.account,operation:'transfer',at:this.clock().toISOString()});}
      catch(error){const d=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'partial'):null;if(d&&Object.hasOwn(d,'value'))resource=d.value;throw error;}
      finally{this.#pqAcquiring=false;}
      if(resource===null||resource===undefined)throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Original account authorization Source is unavailable.');
      owner=retainPQPolicyResource(resource,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);guard.assert();
      if(this.#pqPolicyRecognized(resource)!==true)throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Original account authorization Source is not recognized.');
      const {snapshot}=owner.read();const {snapshot:current}=await owner.recheck();guard.assert();assertPQAuthorizationCurrent(snapshot,current);
      const original=resource.readOriginal(),view=inspectPQAuthorizationView(current);guard.assert();owner.assert();
      result=deepFreeze({account:status.account,ynxAccount:ynxAddressFromEVM(status.account),networkId:this.#pqNetworkId,
        authorizationStatus:view.authorizationStatus,pqSigningEnabled:view.pqSigningEnabled,ledgerNonce:current.ledgerNonce,
        committedHeight:original.observation?.committedHeight??null,executionHeight:current.executionHeight,policyRevision:current.activeRevision??null,
        policy:JSON.parse(JSON.stringify(current)),observedAt:original.observedAt,expiresAt:original.expiresAt,
        readOnly:true,signingAuthorized:false,consensusFinality:false,SourceAdmission:false});
    }catch(error){failed=true;cause=error;}
    finally{
      if(resource!==null&&resource!==undefined&&!owner){owner=retainPQPolicyResource(resource,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);}
      if(owner)try{await this.#closePQ(owner,...(failed?[cause]:[]));}catch(error){if(!failed){failed=true;cause=error;}}
    }
    if(failed)throw cause;guard.assert();return result;
  }
  requestPQTypedAction(input){return this.#trackPQ(()=>this.#preparePQTypedAction(input));}
  requestPQMigration(input){return this.#trackPQ(()=>this.#preparePQTransfer(input,'migration'));}
  requestPQRevocation(input){return this.#trackPQ(()=>this.#preparePQTransfer(input,'revocation'));}
  requestPQBroadcast(hash){return this.#trackPQ(()=>this.#preparePQBroadcast(hash));}
  requestPQPayBroadcast(reference){
    try{
      if(!reference||nativeTypes.isProxy(reference)||Object.getPrototypeOf(reference)!==Object.prototype)throw Error();
      const ds=Object.getOwnPropertyDescriptors(reference),kind=ds.kind?.value,keys=kind==='invoice_terms'?['hash','kind','intentId']:['hash','kind','merchant','invoiceId'];
      if(!['invoice_terms','invoice_settle','invoice_refund'].includes(kind)||Reflect.ownKeys(ds).length!==keys.length||Reflect.ownKeys(ds).some(k=>!keys.includes(k)||!Object.hasOwn(ds[k],'value')||!ds[k].enumerable))throw Error();
      const captured=Object.freeze(Object.fromEntries(keys.map(k=>[k,ds[k].value])));
      return this.#trackPQ(()=>this.#preparePQBroadcast(captured.hash,null,captured));
    }catch{return Promise.reject(providerError(-32602,'PQ_PAY_REFERENCE_INVALID','Supply only the original invoice reference.'));}
  }
  requestPQAccountInitial(input){return this.#trackPQ(()=>this.#preparePQAccountInitial(input));}
  requestPQAccountInitialBroadcast(hash){return this.#trackPQ(()=>this.#preparePQAccountInitial(null,hash));}
  async #preparePQAccountInitial(input,hash=null){
    if(hash===null)input=normalizePQAccountInitialInput(input);
    if(this.#pqInitialAcquiring||this.#pqInitialOwners.size||this.#pqAcquiring||this.#pqOwners.size||this.#pqTxOwners.size||[...this.pending.values(),...this.#activeReviews.values()].some(p=>this.#pqInitialReviews.has(p)))throw providerError(4100,'PQ_INITIAL_REVIEW_IN_PROGRESS','Finish the original registration preview first.');
    const guard=this.vault.authorization.current(),permission=this.permissions.authorizationLease('ynx-wallet:local-pq');guard.assert();permission.assert();
    if(!this.#pqNetworkId)throw providerError(4100,'PQ_INITIAL_NETWORK_REQUIRED','The selected original network is required.');
    this.#pqInitialAcquiring=true;
    try{
      const status=await this.vault.status();guard.assert();permission.assert();
      if(!status.initialized||status.account!==guard.account)throw providerError(4100,'ACCOUNT_CHANGED','Select the original account.');
      const id=this.requestId(),createdAt=this.clock().toISOString(),expiresAt=new Date(Date.parse(createdAt)+30000).toISOString(),c={account:status.account,networkId:this.#pqNetworkId,operationId:id,createdAt,expiresAt};
      let record;
      if(hash===null){
        if(typeof this.vault.readPQProposalBinding!=='function')throw providerError(4100,'PASSWORD_VAULT_PQ_ORIGINAL_REQUIRED','The protected original public pair is required.');
        const binding=await this.vault.readPQProposalBinding(this.#pqNetworkId);guard.assert();permission.assert();
        record=preparePQAccountInitialSignReview(binding,input,c);
      }else{
        if(typeof hash!=='string'||!/^0x[0-9a-f]{64}$/.test(hash))throw providerError(-32602,'PQ_INITIAL_ORIGINAL_REQUIRED','Select the exact retained registration.');
        const store=this.transactionSender?.submissions?.intentStore;
        if(typeof store?.readPQOriginals!=='function'||typeof store?.readPQProgress!=='function')throw providerError(4100,'PQ_INITIAL_ORIGINAL_REQUIRED','The original protected journal is required.');
        const rows=await store.readPQOriginals(status.account,()=>guard.assert());guard.assert();permission.assert();
        const original=rows.find(r=>r.account===status.account&&r.hash===hash&&r.kind==='pq-account-initial');
        if(!original)throw providerError(4100,'PQ_INITIAL_ORIGINAL_REQUIRED','The exact initial account Member is required.');
        const progress=await store.readPQProgress(status.account,hash,()=>guard.assert());guard.assert();permission.assert();
        if(progress.account!==status.account||progress.hash!==hash||progress.kind!=='pq-account-initial'||progress.status!=='signed-unsubmitted')throw providerError(4100,'PQ_TRANSACTION_ALREADY_ENTERED','Preserve and query the original; do not submit again.');
        record=preparePQAccountInitialBroadcastReview(original,c);
      }
      guard.assert();permission.assert();if(this.#pqShuttingDown)throw providerError(4100,'PQ_SHUTDOWN_ENTERED','Wallet is closing.');
      this.#pruneExpired();if(this.pending.size>=MAX_PENDING_REQUESTS)throw providerError(4200,'PENDING_REQUEST_LIMIT','Finish existing reviews.');
      const method=hash===null?'ynx_signPQAccountInitial':'ynx_broadcastPQAccountInitial',pending=deepFreeze({id,origin:'ynx-wallet:local-pq',method,params:[],createdAt,review:projectPQAccountInitialReview(record)});
      const revision=this.vault.authorization.status().revision;let cancelled=false;
      const lease=Object.freeze({assert:()=>{permission.assert();const now=this.vault.authorization.status();if(cancelled||now.locked||now.account!==status.account||now.revision!==revision||this.#pqShuttingDown||this.clock().getTime()>=Date.parse(expiresAt))throw providerError(4100,'REQUEST_EXPIRED','This registration preview expired.');}});
      lease.assert();this.#pqInitialReviews.set(pending,record);this.#reviewLeases.set(pending,{lease,permission,cancel:()=>{if(cancelled)return false;cancelled=true;return true;}});this.pending.set(id,pending);
      return Object.freeze({status:'approval-required',effectReady:false,signed:false,submitted:false,request:pending});
    }finally{this.#pqInitialAcquiring=false;}
  }
  #pqRequestPermission(connection){
    const data=connection?readWalletPQConnection(connection):null;
    const permission=this.permissions.authorizationLease(data?.origin??'ynx-wallet:local-pq');
    return {data,permission:Object.freeze({assert:()=>{permission.assert();if(connection)readWalletPQConnection(connection);}})};
  }
  async #preparePQBroadcast(hash,connection=null,payReference=null){
    if(payReference&&!this.#pqPayBroadcastSource)throw providerError(4100,'PQ_PAY_BROADCAST_SOURCE_NOT_SUPPLIED','The original protected Pay dispatch Source is required.');
    if((payReference?!this.#pqPayBroadcastSource:!this.#pqBroadcastSource)||!this.#pqPolicySource||!this.#pqPolicyRecognized||this.#pqOwners.size||this.#pqTxOwners.size||this.#pqAcquiring)throw providerError(4100,'PQ_BROADCAST_NOT_READY','Original broadcast and current policy are required.');
    const guard=this.vault.authorization.current(),{data:connected,permission}=this.#pqRequestPermission(connection),store=this.transactionSender?.submissions?.intentStore;
    const status=await this.vault.status();guard.assert();permission.assert();
    if(connected&&connected.account!==status.account)throw providerError(4100,'PQ_CONNECTION_BINDING','The selected account changed.');
    const stored=await store.readPQOriginals(status.account,()=>guard.assert()),typed=stored.find(row=>row.hash===hash&&row.kind==='pq-typed-action');guard.assert();permission.assert();
    if(connected&&(!typed||typed.typed.initiator?.origin!==connected.origin))throw providerError(4100,'PQ_CONNECTION_ORIGINAL_REQUIRED','Only this origin’s retained contract original may be reviewed.');
    if(typed){
      const existingTarget=await store.readPQPaySubmissionTarget(status.account,hash,()=>guard.assert());guard.assert();permission.assert();
      if(!payReference&&existingTarget)throw providerError(4100,'PQ_PAY_TARGET_REQUIRED','Review this original through its Pay destination.');
      let payTarget=null;
      if(payReference){const bound=await store.bindPQPaySubmissionTarget(status.account,hash,payReference,()=>{guard.assert();permission.assert();});payTarget=bound.target;}
      return this.#preparePQTypedBroadcast(typed,{guard,permission,status,store,connected,payTarget});
    }
    if(payReference)throw providerError(4100,'PQ_PAY_ORIGINAL_REQUIRED','The exact saved invoice member is required.');
    const migration=stored.find(row=>row.hash===hash&&row.kind==='pq-migration');
    if(migration)return this.#preparePQMigrationBroadcast(migration,{guard,permission,status,store});
    const original=await readPQTransferOriginal(store,hash,{account:status.account,networkId:this.#pqNetworkId,guard});
    if((await store.readPQProgress(status.account,hash,()=>guard.assert())).status!=='signed-unsubmitted')throw providerError(4100,'PQ_TRANSACTION_ALREADY_ENTERED','Only query this original; do not send again.');
    let resource;this.#pqAcquiring=true;
    try{resource=await this.#pqPolicySource({networkId:this.#pqNetworkId,nativeChainId:'6423',owner:status.account,operation:'transfer',at:this.clock().toISOString()});}
    catch(error){const d=error&&Object.getOwnPropertyDescriptor(error,'partial');if(d&&Object.hasOwn(d,'value')&&d.value){const owner=retainPQPolicyResource(d.value,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);try{await this.#closePQ(owner,error);}catch{}}throw error;}
    finally{this.#pqAcquiring=false;}
    const owner=retainPQPolicyResource(resource,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);
    try{
      guard.assert();permission.assert();if(this.#pqPolicyRecognized(resource)!==true)throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Original current policy is required.');
      const {snapshot,expiresAt}=owner.read(),decoded=decodePQTransferRequest(Buffer.from(original.original.wire,'base64url')),plan=planPQNativeTransfer(snapshot,decoded.transfer),pair=pqPublicBindingToRegistrationKeys(pqRegisteredPublicBinding(snapshot));
      if(decoded.pkA!==pair.pkA||decoded.pkB!==pair.pkB)throw providerError(4100,'PQ_TRANSACTION_KEY_CHANGED','The saved member does not match the current complete key pair.');
      this.#pruneExpired();if(this.pending.size>=MAX_PENDING_REQUESTS)throw providerError(4200,'PENDING_REQUEST_LIMIT','Finish current reviews first.');
      const id=this.requestId(),createdAt=this.clock().toISOString(),deadline=new Date(Math.min(Date.parse(expiresAt),Date.parse(createdAt)+30000)).toISOString(),request=pqBroadcastPermissionRequest(original.binding);
      const pending=deepFreeze({id,origin:'ynx-wallet:local-pq',method:'ynx_broadcastPQNativeTransfer',params:[],createdAt,review:{title:'Broadcast saved PQ transfer / 提交已保存的 PQ 转账',account:status.account,...plan.transfer,hash,operationId:original.binding.operationId,expiresAt:deadline,warning:'This is a separate one-time broadcast approval. No new signature. UNKNOWN is retained and never resent automatically. 提交许可独立于签名；结果未知时只查询原件。'}});
      let cancelled=false;const revision=this.vault.authorization.status().revision;
      const lease=Object.freeze({assert:()=>{permission.assert();owner.assert();if(cancelled||this.vault.authorization.status().revision!==revision||this.clock().getTime()>=Date.parse(deadline))throw providerError(4100,'REQUEST_EXPIRED','Review this original broadcast again.');}});
      lease.assert();this.#setPQReview(pending,{snapshot,plan,owner,broadcast:request});this.#reviewLeases.set(pending,{lease,permission,cancel:()=>{if(cancelled)return false;cancelled=true;void this.#closePQ(owner,providerError(4001,'USER_REJECTED_REQUEST','Broadcast cancelled.')).catch(()=>{});return true;}});this.pending.set(id,pending);
      return Object.freeze({status:'approval-required',request:pending});
    }catch(error){try{await this.#closePQ(owner,error);}catch{}throw error;}
  }
  async #preparePQMigrationBroadcast(saved,{guard,permission,status,store}){
    if(!this.#pqTxSource||!this.#pqTxRecognized||this.#pqShuttingDown)throw providerError(4100,'PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED','Original independent migration broadcast permission is required.');
    if(store.localOriginal(status.account)||await store.unresolvedPreparation(status.account))throw providerError(4100,'PQ_ORIGINAL_RECONCILE_REQUIRED','Reconcile the same signed original before another review.');
    guard.assert();permission.assert();
    const original=preparePQMigrationOriginal(saved,{account:status.account,networkId:this.#pqNetworkId});
    if((await store.readPQProgress(status.account,saved.hash,()=>guard.assert())).status!=='signed-unsubmitted')throw providerError(4100,'PQ_TRANSACTION_ALREADY_ENTERED','Only query the original migration; do not send again.');
    let resource;this.#pqAcquiring=true;
    try{resource=await this.#pqPolicySource({networkId:this.#pqNetworkId,nativeChainId:'6423',owner:status.account,operation:'migration',at:this.clock().toISOString()});}
    catch(error){const d=error&&Object.getOwnPropertyDescriptor(error,'partial');if(d&&Object.hasOwn(d,'value')&&d.value){const owner=retainPQPolicyResource(d.value,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);try{await this.#closePQ(owner,error);}catch{}}throw error;}
    finally{this.#pqAcquiring=false;}
    const owner=retainPQPolicyResource(resource,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);
    try{
      guard.assert();permission.assert();if(this.#pqPolicyRecognized(resource)!==true)throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Original current migration policy is required.');
      const {snapshot,expiresAt}=owner.read(),plan=assertPQMigrationRequestPolicy(snapshot,Buffer.from(saved.wire,'base64url')),at=this.clock().getTime(),deadline=new Date(Math.min(Date.parse(expiresAt),at+30000)).toISOString(),id=this.requestId();
      const request=pqMigrationBroadcastPermissionRequest(original,{operationId:id,policyRevision:plan.policy.policyRevision,reviewExecutionHeight:plan.policy.executionHeight,executionHeight:plan.policy.executionHeight,expiresAt:deadline});
      this.#pruneExpired();if(this.pending.size>=MAX_PENDING_REQUESTS)throw providerError(4200,'PENDING_REQUEST_LIMIT','Finish current reviews first.');
      const pending=deepFreeze({id,origin:'ynx-wallet:local-pq',method:'ynx_broadcastPQMigration',params:[],createdAt:new Date(at).toISOString(),review:{title:'Broadcast saved account migration / 提交已保存的账户迁移',account:status.account,operationId:id,originalOperationId:saved.operationId,hash:saved.hash,abciTransactionHash:request.abciTransactionHash,migrationIntent:request.migrationIntent,currentAuthorization:request.currentAuthorization,policyRevision:request.policyRevision,reviewExecutionHeight:request.reviewExecutionHeight,executionHeight:request.executionHeight,fee:'1',expiresAt:deadline,warning:'Independent one-time broadcast approval. Keep the existing signed E6 unchanged. UNKNOWN is queried without a replacement signature or resend. 独立提交批准；原件不变，UNKNOWN只查询、不重签或重发。'}});
      let cancelled=false;const revision=this.vault.authorization.status().revision,lease=Object.freeze({assert:()=>{permission.assert();owner.assert();if(cancelled||this.#pqShuttingDown||this.vault.authorization.status().revision!==revision||this.clock().getTime()>=Date.parse(deadline))throw providerError(4100,'REQUEST_EXPIRED','Review the same original migration broadcast again.');}});
      lease.assert();this.#setPQReview(pending,{snapshot,plan,owner,broadcast:request,migrationOriginal:original.original});this.#reviewLeases.set(pending,{lease,permission,cancel:()=>{if(cancelled)return false;cancelled=true;void this.#closePQ(owner,providerError(4001,'USER_REJECTED_REQUEST','Migration broadcast cancelled.')).catch(()=>{});return true;}});this.pending.set(id,pending);
      return Object.freeze({status:'approval-required',request:pending});
    }catch(error){try{await this.#closePQ(owner,error);}catch{}throw error;}
  }
  async #preparePQTypedBroadcast(original,{guard,permission,status,store,connected=null,payTarget=null}){
    if(!this.#pqTxSource||!this.#pqTxRecognized||this.#pqShuttingDown)throw providerError(4100,'PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED','Original independent broadcast permission is required.');
    if(store.localOriginal(status.account)||await store.unresolvedPreparation(status.account))throw providerError(4100,'PQ_ORIGINAL_RECONCILE_REQUIRED','Reconcile the same signed original before another review.');
    guard.assert();permission.assert();
    if((await store.readPQProgress(status.account,original.hash,()=>guard.assert())).status!=='signed-unsubmitted')throw providerError(4100,'PQ_TRANSACTION_ALREADY_ENTERED','Only query the original; do not send again.');
    let resource;this.#pqAcquiring=true;
    try{resource=await this.#pqPolicySource({networkId:this.#pqNetworkId,nativeChainId:'6423',owner:status.account,operation:'typed-action',at:this.clock().toISOString()});}
    catch(error){const d=error&&Object.getOwnPropertyDescriptor(error,'partial');if(d&&Object.hasOwn(d,'value')&&d.value){const owner=retainPQPolicyResource(d.value,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);try{await this.#closePQ(owner,error);}catch{}}throw error;}
    finally{this.#pqAcquiring=false;}
    const owner=retainPQPolicyResource(resource,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);
    try{
      guard.assert();permission.assert();if(this.#pqPolicyRecognized(resource)!==true)throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Original current typed policy is required.');
      const {snapshot,expiresAt}=owner.read(),at=this.clock().getTime(),deadline=new Date(Math.min(Date.parse(expiresAt),at+30000)).toISOString(),request=pqTypedBroadcastPermissionRequest(original,snapshot,{at,expiresAt:deadline});
      this.#pruneExpired();if(this.pending.size>=MAX_PENDING_REQUESTS)throw providerError(4200,'PENDING_REQUEST_LIMIT','Finish current reviews first.');
      const pending=deepFreeze({id:this.requestId(),origin:connected?.origin??'ynx-wallet:local-pq',method:'ynx_broadcastPQNativeAction',params:[],createdAt:new Date(at).toISOString(),review:{title:payTarget?'Submit retained invoice to Pay / 向 Pay 提交已保存账单':'Broadcast the retained original PQ action / 提交已保存的原 PQ 操作',...(payTarget?{payTarget}:{}),account:status.account,...(connected?{initiatorOrigin:connected.origin}:{}),typedAction:request.typedAction,operationId:request.operationId,hash:request.transportHash,memberHash:request.memberHash,requestDigest:request.requestDigest,pair:request.pair,policyRevision:request.policyRevision,reviewExecutionHeight:request.reviewExecutionHeight,executionHeight:request.executionHeight,expiresAt:deadline,warning:'Separate one-time broadcast approval only. No replacement signature. UNKNOWN is retained and never automatically resent. 独立提交批准；不重新签名、不自动重发。'}});
      let cancelled=false;const revision=this.vault.authorization.status().revision,lease=Object.freeze({assert:()=>{permission.assert();owner.assert();if(cancelled||this.#pqShuttingDown||this.vault.authorization.status().revision!==revision||this.clock().getTime()>=Date.parse(deadline))throw providerError(4100,'REQUEST_EXPIRED','Review the same original broadcast again.');}});
      lease.assert();this.#setPQReview(pending,{snapshot,owner,broadcast:request,typedOriginal:original,payTarget});this.#reviewLeases.set(pending,{lease,permission,cancel:()=>{if(cancelled)return false;cancelled=true;void this.#closePQ(owner,providerError(4001,'USER_REJECTED_REQUEST','Typed broadcast cancelled.')).catch(()=>{});return true;}});this.pending.set(pending.id,pending);
      return Object.freeze({status:'approval-required',request:pending});
    }catch(error){try{await this.#closePQ(owner,error);}catch{}throw error;}
  }
  async #preparePQTypedAction(input,connection=null){
    if(!input||Object.getPrototypeOf(input)!==Object.prototype||!['fee,kind,payload','deployment,fee,kind,payload','fee,invoiceOriginals,kind,payload'].includes(Reflect.ownKeys(input).sort().join())||Object.values(Object.getOwnPropertyDescriptors(input)).some(d=>!Object.hasOwn(d,'value')))throw providerError(-32602,'PQ_TYPED_ACTION_INPUT_INVALID','Supply only kind, fee, payload and the required original materials. Account, network and nonce come from original policy.');
    if(Object.hasOwn(input,'invoiceOriginals')&&!['invoice_terms','invoice_settle','invoice_refund'].includes(input.kind))throw providerError(-32602,'PQ_TYPED_ACTION_INPUT_INVALID','Invoice originals are only accepted for an invoice action.');
    if(['stake_delegate','stake_unbond','stake_withdraw'].includes(input.kind))throw providerError(4100,'PQ_TYPED_CLASSIC_ORIGINALS_NOT_SUPPLIED','The original protected staking witness source is required before signing.');
    let deployment,deploymentReview;
    if(input.kind==='contract_deploy'){
      if(!Object.hasOwn(input,'deployment'))throw providerError(4100,'PQ_TYPED_DEPLOYMENT_MATERIAL_NOT_SUPPLIED','The original canonical deployment source and compiler materials are required before signing.');
      const captured=capturePQContractDeploymentMaterialData(input.deployment);
      deployment={source:captured.source,material:captured.material};
      const m=deployment.material,pin=bytes=>({bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
      deploymentReview=Object.freeze({source:pin(Buffer.from(deployment.source)),artifactFile:pin(m.artifactFile),buildInfoFile:pin(m.buildInfoFile),compilerMaterialValidationRequired:true});
    }else if(Object.hasOwn(input,'deployment'))throw providerError(-32602,'PQ_TYPED_ACTION_INPUT_INVALID','Compiler materials are only accepted for contract deployment.');
    const guard=this.vault.authorization.current(),{data:connected,permission}=this.#pqRequestPermission(connection);guard.assert();permission.assert();
    if(!this.#pqPolicySource||!this.#pqPolicyRecognized||!this.#pqNetworkId)throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Original current typed action policy is unavailable.');
    this.#pruneExpired();if(this.#pqOwners.size||this.#pqTxOwners.size||this.#pqAcquiring)throw providerError(4100,'PQ_POLICY_RESOURCE_UNRESOLVED','Preserve and finish the original review first.');
    const status=await this.vault.status();guard.assert();permission.assert();if(!status.initialized||status.account!==guard.account||connected&&connected.account!==status.account)throw providerError(4100,'ACCOUNT_CHANGED','Review the original selected account.');
    const journal=this.transactionSender?.submissions?.intentStore;if(typeof journal?.assertNoPreparation!=='function')throw providerError(4100,'PQ_ORIGINAL_JOURNAL_REQUIRED','The protected original journal is required before a new review.');
    await journal.assertNoPreparation(status.account);guard.assert();permission.assert();
    if(this.#pqOwners.size||this.#pqTxOwners.size||this.#pqAcquiring)throw providerError(4100,'PQ_POLICY_RESOURCE_UNRESOLVED','Preserve and finish the original review first.');
    let resource;this.#pqAcquiring=true;
    try{resource=await this.#pqPolicySource({networkId:this.#pqNetworkId,nativeChainId:'6423',owner:status.account,operation:'typed-action',at:this.clock().toISOString()});}
    catch(error){const d=error&&Object.getOwnPropertyDescriptor(error,'partial');if(d&&Object.hasOwn(d,'value')&&d.value){const owner=retainPQPolicyResource(d.value,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);try{await this.#closePQ(owner,error);}catch{}}throw error;}
    finally{this.#pqAcquiring=false;}
    const owner=retainPQPolicyResource(resource,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);
    try{
      guard.assert();permission.assert();if(this.#pqShuttingDown||this.#pqPolicyRecognized(resource)!==true)throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Original typed policy is not recognized.');
      const {snapshot,expiresAt}=owner.read(),policy=inspectPQWalletActionPolicy(snapshot,'pq-native-action'),at=this.clock().getTime(),id=this.requestId();
      const typedReview=preparePQTypedActionReview(snapshot,{chainId:this.#pqNetworkId,nativeChainId:'6423',owner:status.account,nonce:policy.nextNonce,fee:input.fee,kind:input.kind,payload:input.payload},{operationId:id,account:status.account,networkId:this.#pqNetworkId,createdAt:new Date(at).toISOString(),expiresAt:new Date(Math.min(Date.parse(expiresAt),at+120000)).toISOString()},input.invoiceOriginals??null);
      const invoiceReview=readPQTypedActionInvoiceReviewData(typedReview);
      const archive={review:typedReview,reviewSnapshot:JSON.parse(JSON.stringify(snapshot)),signingSnapshot:JSON.parse(JSON.stringify(snapshot)),...(deployment?{deployment}: {}),...(connected?{initiator:{origin:connected.origin,sessionBindingHash:connected.sessionBindingHash,requestKeyHash:connected.requestKeyHash}}:{})};
      // N1 Member includes both full signatures/public pair; fixed codec
      // overhead is conservatively reserved before custody or key entry.
      const memberBound=encodePQNativeAction(typedReview.action).length+65536;
      const reserveBytes=Math.max(350000,Buffer.byteLength(JSON.stringify(archive))+Math.ceil((memberBound*2+512)/3)*4+8192);
      if(!Number.isSafeInteger(reserveBytes)||reserveBytes>PRIVATE_FILE_MAX_BYTES-65536)throw providerError(4100,'PQ_TYPED_ORIGINAL_CAPACITY','There is insufficient protected journal capacity for this exact operation. Nothing was signed.');
      if(deployment)inspectPQGoValidatedContractMaterial(typedReview.action,deployment);
      // A marker may have appeared while the original policy was acquired.
      // This check is only a review gate; the later durable reserve remains
      // the authority for entering the single-use signer.
      await journal.assertNoPreparation(status.account);guard.assert();permission.assert();owner.assert();
      this.#pruneExpired();if(this.pending.size>=MAX_PENDING_REQUESTS||connected&&[...this.pending.values()].filter(p=>p.origin===connected.origin).length>=MAX_PENDING_REQUESTS_PER_ORIGIN)throw providerError(4200,'PENDING_REQUEST_LIMIT','Finish pending reviews first.');
      const pending=deepFreeze({id,origin:connected?.origin??'ynx-wallet:local-pq',method:'ynx_signPQNativeAction',params:[],createdAt:typedReview.createdAt,review:{title:'Sign PQ action locally',account:status.account,...(connected?{initiatorOrigin:connected.origin}:{}),typedReview,...(invoiceReview?{invoice:invoiceReview}:{}),...(deploymentReview?{deployment:deploymentReview}:{}),expiresAt:typedReview.expiresAt,warning:'Sign and retain this exact typed action only. Broadcast requires a separate original approval. Compiler material must still pass original Go authentication. No submission, contract execution or finality is claimed.'}});
      // The preparation operation's key guard ends when preparation returns.
      // Bind the persistent review to its security revision instead; approval
      // obtains its own current key guard, as do existing transfer reviews.
      let cancelled=false;const revision=this.vault.authorization.status().revision,lease=Object.freeze({assert:()=>{permission.assert();owner.assert();if(cancelled||this.#pqShuttingDown||this.vault.authorization.status().revision!==revision||this.clock().getTime()>=Date.parse(pending.review.expiresAt))throw providerError(4100,'REQUEST_EXPIRED','Review this original action again.');}});
      lease.assert();this.#setPQReview(pending,{snapshot,owner,typedReview,archive,reserveBytes});this.#reviewLeases.set(pending,{lease,permission,cancel:()=>{if(cancelled)return false;cancelled=true;cancelPQTypedActionReview(typedReview);void this.#closePQ(owner,providerError(4001,'USER_REJECTED_REQUEST','Typed action cancelled.')).catch(()=>{});return true;}});this.pending.set(id,pending);
      return Object.freeze({status:'approval-required',request:pending});
    }catch(error){try{await this.#closePQ(owner,error);}catch{}throw error;}
  }
  async #preparePQEthereumValuePreview(input){
    if(!input||nativeTypes.isProxy(input)||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).sort().join()!=='gasPrice,to,value'||Object.values(Object.getOwnPropertyDescriptors(input)).some(d=>!Object.hasOwn(d,'value')||!d.enumerable))throw providerError(-32602,'PQ_ETHEREUM_VALUE_INPUT_INVALID','Enter the recipient, integer value and integer gas price.');
    const review=Object.freeze({to:normalizeAccount(input.to),txType:0,value:input.value,gasLimit:'21000',gasPrice:input.gasPrice,maxPriorityFeePerGas:'0',maxFeePerGas:'0',data:'',accessList:''});
    const guard=this.vault.authorization.current(),permission=this.permissions.authorizationLease('ynx-wallet:local-pq');guard.assert();permission.assert();
    if(!this.#pqPolicySource||!this.#pqPolicyRecognized||!this.#pqNetworkId)throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Original account observation unavailable.');
    this.#pruneExpired();if(this.#pqOwners.size||this.#pqTxOwners.size||this.#pqAcquiring)throw providerError(4100,'PQ_POLICY_RESOURCE_UNRESOLVED','Finish the existing review first.');
    const status=await this.vault.status();guard.assert();permission.assert();if(!status.initialized||status.account!==guard.account)throw providerError(4100,'ACCOUNT_CHANGED','Select the original account.');
    if(this.#pqOwners.size||this.#pqTxOwners.size||this.#pqAcquiring)throw providerError(4100,'PQ_POLICY_RESOURCE_UNRESOLVED','Finish the existing review first.');
    let resource,owner;this.#pqAcquiring=true;
    try{resource=await this.#pqPolicySource({networkId:this.#pqNetworkId,nativeChainId:'6423',owner:status.account,operation:'ethereum-value',at:this.clock().toISOString()});}
    catch(error){const d=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'partial'):null;if(d&&Object.hasOwn(d,'value')&&d.value){owner=retainPQPolicyResource(d.value,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);try{await this.#closePQ(owner,error);}catch{}}throw error;}
    finally{this.#pqAcquiring=false;}
    owner=retainPQPolicyResource(resource,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);
    try{
      guard.assert();permission.assert();
      if(this.#pqPolicyRecognized(resource)!==true||!isOriginalWalletEthereumValuePolicy(resource))throw providerError(4100,'PQ_ETHEREUM_VALUE_SOURCE_NOT_SUPPLIED','Original Ethereum observation unavailable.');
      const selected=readOriginalWalletEthereumValuePolicyRequest(resource);
      if(selected.operation!=='ethereum-value'||selected.owner!==status.account||selected.networkId!==this.#pqNetworkId||selected.nativeChainId!=='6423')throw providerError(4100,'PQ_ETHEREUM_VALUE_SOURCE_NOT_SUPPLIED','Original observation identity changed.');
      const {snapshot,expiresAt}=owner.read(),view=inspectPQAuthorizationView(snapshot);
      if(!snapshot.enabled||!view.pqSigningEnabled||!view.activeRecord||view.authorizationStatus==='revoked')throw providerError(4100,'PQ_ETHEREUM_VALUE_POLICY_UNAVAILABLE','Current account policy is unavailable.');
      const message=encodePQEthereumValueIntent({...snapshot,nativeChainId:'6423'},review);
      const fresh=await owner.recheck();guard.assert();permission.assert();assertPQAuthorizationCurrent(snapshot,fresh.snapshot);
      if(snapshot.executionHeight!==fresh.snapshot.executionHeight)throw providerError(4100,'PQ_ETHEREUM_VALUE_REVIEW_CHANGED','Review the current account again.');
      this.#pruneExpired();if(this.pending.size>=MAX_PENDING_REQUESTS)throw providerError(4200,'PENDING_REQUEST_LIMIT','Finish existing reviews.');
      const createdAt=this.clock().toISOString(),expiry=new Date(Math.min(Date.parse(expiresAt),Date.parse(createdAt)+120000)).toISOString();
      const pending=deepFreeze({id:this.requestId(),origin:'ynx-wallet:local-pq',method:'ynx_viewPQEthereumValue',params:[],createdAt,review:{title:'YNX Testnet Ethereum Value — read-only preview / YNX 测试网只读预览',account:status.account,networkId:this.#pqNetworkId,nativeChainId:'6423',...review,maximumFee:(BigInt(review.gasLimit)*BigInt(review.gasPrice)).toString(),maximumTotal:(BigInt(review.value)+BigInt(review.gasLimit)*BigInt(review.gasPrice)).toString(),ledgerNonce:snapshot.ledgerNonce,executionHeight:snapshot.executionHeight,policyRevision:snapshot.activeRevision,requestDigest:createHash('sha256').update(message).digest('hex'),expiresAt:expiry,warning:'Read-only observation; chain state is not independently verified. Signing, approval and sending are unavailable. / 只读观察，链状态尚未独立验证；不可批准、签名或发送。'}});
      let cancelled=false;const revision=this.vault.authorization.status().revision;
      const lease=Object.freeze({assert:()=>{permission.assert();owner.assert();const current=this.vault.authorization.status();if(cancelled||current.locked||current.account!==status.account||current.revision!==revision||this.#pqShuttingDown||this.clock().getTime()>=Date.parse(expiry))throw providerError(4100,'REQUEST_EXPIRED','This preview expired.');}});
      lease.assert();this.#setPQReview(pending,{snapshot,owner,review});this.#reviewLeases.set(pending,{lease,permission,cancel:()=>{if(cancelled)return false;cancelled=true;void this.#closePQ(owner,providerError(4001,'USER_REJECTED_REQUEST','Preview closed.')).catch(()=>{});return true;}});this.pending.set(pending.id,pending);
      return Object.freeze({status:'preview-only',effectReady:false,signed:false,submitted:false,request:pending});
    }catch(error){try{await this.#closePQ(owner,error);}catch{}throw error;}
  }
  async #preparePQTransfer(input,operation='transfer'){
    if(this.#pqTxOwners.size)throw providerError(4100,'PQ_TRANSACTION_PERMISSION_CLEANUP_UNKNOWN','Finish the original permission cleanup first.');
    const migration=operation==='migration',revocation=operation==='revocation';
    if(!input||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).sort().join()!==(migration?'activateAt':revocation?'':'amount,to')||Object.values(Object.getOwnPropertyDescriptors(input)).some(d=>!Object.hasOwn(d,'value')))throw providerError(-32602,'PQ_TRANSFER_INPUT_INVALID','Supply only the fields for this exact review.');
    const to=migration||revocation?null:normalizeAccount(typeof input.to==='string'&&input.to.startsWith('ynx1')?evmAddressFromYNX(input.to):input.to);
    if(!revocation&&(migration?typeof input.activateAt!=='string'||! /^[1-9][0-9]{0,19}$/.test(input.activateAt):typeof input.amount!=='string'||! /^[1-9][0-9]{0,18}$/.test(input.amount)))throw providerError(-32602,'PQ_TRANSFER_INPUT_INVALID','Use canonical integer values.');
    const guard=this.vault.authorization.current(),permission=this.permissions.authorizationLease('ynx-wallet:local-pq');guard.assert();permission.assert();
    if(!this.#pqPolicySource||!this.#pqPolicyRecognized||!this.#pqNetworkId)throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Trusted current transaction policy is not supplied. Nothing was signed or sent.');
    this.#pruneExpired();if(this.#pqOwners.size||this.#pqAcquiring)throw providerError(4100,'PQ_POLICY_RESOURCE_UNRESOLVED','Finish the original policy review and cleanup first.');
    const status=await this.vault.status();guard.assert();permission.assert();if(!status.initialized||status.account!==guard.account)throw providerError(4100,'ACCOUNT_CHANGED','Review the original selected account.');
    if(this.#pqOwners.size||this.#pqAcquiring)throw providerError(4100,'PQ_POLICY_RESOURCE_UNRESOLVED','Finish the original policy review and cleanup first.');
    if(!migration&&!revocation){
      const store=this.transactionSender?.submissions?.intentStore;
      if(typeof store?.localOriginal!=='function'||typeof store?.unresolvedPreparation!=='function')throw providerError(4100,'PQ_ORIGINAL_JOURNAL_REQUIRED','The original transaction journal is required before a new transfer review.');
      const held=store.localOriginal(status.account),unresolved=await store.unresolvedPreparation(status.account);guard.assert();permission.assert();
      if(held||unresolved||store.localOriginal(status.account))throw providerError(4100,'PQ_ORIGINAL_RECONCILE_REQUIRED','Preserve and recover the original transaction before reviewing a new transfer.');
      if(this.#pqOwners.size||this.#pqAcquiring||this.#pqTxOwners.size)throw providerError(4100,'PQ_POLICY_RESOURCE_UNRESOLVED','Finish the original policy review and cleanup first.');
    }
    let resource;this.#pqAcquiring=true;
    try{resource=await this.#pqPolicySource({networkId:this.#pqNetworkId,nativeChainId:'6423',owner:status.account,operation,at:this.clock().toISOString()});}
    catch(error){
      // Auth's failed initialization throws an original partial, even though
      // it is NOT branded successful supply. Capture before any live check.
      let partial;try{const descriptor=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'partial'):null;if(descriptor&&Object.hasOwn(descriptor,'value'))partial=descriptor.value;}catch{}
      if(partial){const owner=retainPQPolicyResource(partial,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);try{await this.#closePQ(owner,error);}catch{}}
      throw error;
    }finally{this.#pqAcquiring=false;}
    // Capture a returned original before ANY post-await lifecycle check.
    const owner=retainPQPolicyResource(resource,{networkId:this.#pqNetworkId,account:status.account,now:this.clock});this.#pqOwners.add(owner);
    try{
    guard.assert();permission.assert();if(this.#pqPolicyRecognized(resource)!==true)throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Original transaction policy is not recognized.');const {snapshot,expiresAt}=owner.read();
    const policy=inspectPQWalletActionPolicy(snapshot,migration?'pq-account-migration':revocation?'pq-account-revocation':'pq-native-transfer');if(policy.owner!==status.account)throw providerError(4100,'ACCOUNT_CHANGED','The policy belongs to another account.');
    // The current one-pair Vault cannot safely overwrite an active pair for
    // rotation. Refuse explicitly rather than using a classic fallback.
    if(migration&&policy.mode!=='legacy')throw providerError(4100,'PQ_ROTATION_PROPOSAL_SLOT_REQUIRED','An independent protected proposed-pair slot is required for active PQ rotation.');
    const proposal=migration?await this.vault.readPQProposalBinding(this.#pqNetworkId):null;guard.assert();permission.assert();owner.assert();
    const plan=migration?planPQAccountMigration(snapshot,{...pqPublicBindingToRegistrationKeys(proposal),priorRevision:policy.policyRevision,newRevision:(BigInt(policy.policyRevision)+1n).toString(),ledgerNonce:policy.nextNonce,activateAt:input.activateAt}):revocation?planPQAccountRevocation(snapshot,{chainId:policy.chainId,owner:status.account,algorithmVersion:policy.activeRecord.algorithmVersion,pkA:policy.activeRecord.pkA,pkB:policy.activeRecord.pkB,authorizingRevision:policy.policyRevision,throughRevision:snapshot.records.at(-1).revision,ledgerNonce:policy.nextNonce,executeAt:policy.executionHeight,revokeAt:(BigInt(policy.executionHeight)+1n).toString()}):planPQNativeTransfer(snapshot,{chainId:policy.chainId,nativeChainId:policy.nativeChainId,from:status.account,to,amount:input.amount,fee:'1',nonce:policy.nextNonce});
    this.#pruneExpired();if(this.pending.size>=MAX_PENDING_REQUESTS)throw providerError(4200,'PENDING_REQUEST_LIMIT','Finish or cancel pending reviews first.');
    const pending=deepFreeze({id:this.requestId(),origin:'ynx-wallet:local-pq',method:migration?'ynx_signPQMigration':revocation?'ynx_signPQRevocation':'ynx_signPQNativeTransfer',params:[],createdAt:this.clock().toISOString(),review:{title:migration?'Sign initial PQ migration locally':revocation?'Sign terminal PQ account revocation locally':'Sign PQ transfer locally',account:status.account,...(migration?{activationHeight:plan.intent.activateAt,newRevision:plan.intent.newRevision,nonce:plan.intent.ledgerNonce,fee:'1',newPublicKeys:proposal}:revocation?{authorizingRevision:plan.intent.authorizingRevision,throughRevision:plan.intent.throughRevision,executionHeight:plan.intent.executeAt,revokeAt:plan.intent.revokeAt,nonce:plan.intent.ledgerNonce}:plan.transfer),policyRevision:plan.policy.policyRevision,expiresAt,warning:revocation?'Terminal revocation covers the current pair and all registered pending revisions. Sign and save only; nothing is submitted. If separately submitted and committed, revocation takes effect at the displayed next height. It does not reset funds, erase keys or grant broadcast permission.':'Sign and save this exact operation locally only. This does not submit, activate a migration, grant future signing permission or prove chain confirmation.'}});
    let cancelled=false;const lease=Object.freeze({assert:()=>{permission.assert();guard.assert();if(cancelled||this.clock().getTime()-Date.parse(pending.createdAt)>=APPROVAL_TTL_MS)throw providerError(4100,'REQUEST_EXPIRED','Review this transfer again.');}});
    // The first lifecycle lease ends after preparation. Approval uses its own
    // current original lease, bound to the same security generation below.
    const securityRevision=this.vault.authorization.status().revision;
    const approvalPermission=Object.freeze({assert:()=>{permission.assert();owner.assert();if(cancelled||this.vault.authorization.status().revision!==securityRevision||this.clock().getTime()-Date.parse(pending.createdAt)>=APPROVAL_TTL_MS)throw providerError(4100,'REQUEST_EXPIRED','Review this transfer again.');}});
    lease.assert();
    const preview=migration||revocation?null:createPQTransferPreview(pending,{account:status.account,networkId:this.#pqNetworkId});
    this.#setPQReview(pending,{snapshot,plan,owner,proposal,preview});this.#reviewLeases.set(pending,{lease:approvalPermission,permission,cancel:()=>{if(cancelled)return false;cancelled=true;void this.#closePQ(owner,providerError(4001,'USER_REJECTED_REQUEST','Review cancelled.')).catch(()=>{});return true;}});this.pending.set(pending.id,pending);
    return Object.freeze({status:'approval-required',request:pending,...(preview?{preview}:{})});
    }catch(error){try{await this.#closePQ(owner,error);}catch{}throw error;}
  }

  cancelAll() {for(const pending of [...this.pending.values(),...this.#activeReviews.values()]){this.#onPQReviewInvalidated(pending.id);this.#reviewLeases.get(pending)?.cancel();}this.pending.clear();}
  async accountStatus() { return this.vault.status(); }
  async createAccount() { return this.vault.createAccount(); }
  async importAccount(input) { this.cancelAll(); await this.permissions.revokeAll(); return this.vault.importAccount(input); }
  async addAccountAndSelect() { this.cancelAll(); await this.permissions.revokeAll(); return this.vault.addAccountAndSelect(); }
  async selectAccount(account) { this.cancelAll(); await this.permissions.revokeAll(); return this.vault.selectAccount(account); }
  #assertCanonicalIssuerSupplied(request){
    if(request?.version!=='4')return;
    // SDK49 can decode/preview the device-v4 request, but no real Native device
    // issuer/consent-v4 port has been supplied to this consumer. Do not borrow
    // the old account-v3 Source, reserve a journal slot or enter a signer first.
    parseProductSessionRequest(PRODUCT_SESSION_REGISTRY,request,this.clock());
    throw providerError(4100,'PQ_DEVICE_ISSUER_NOT_SUPPLIED','The original dual-PQ device issuer is not available. Preview or cancel this request; no signing or journal reservation occurred.');
  }
  async approveCanonicalAuthorization(request, issuedAt, expectedAccount, permission, requestId=null) {
    if (!/^0x[0-9a-f]{40}$/.test(expectedAccount ?? "")) throw providerError(4100, "ACCOUNT_REVIEW_REQUIRED", "Review the selected account before approving");
    this.#assertCanonicalIssuerSupplied(request);
    // YNX first-party account authentication uses the current dual-PQ policy
    // and original V3 producer only. Missing supply is not a classic grant.
    if(!this.#pqSessionSource)throw providerError(4100,'ACCOUNT_POLICY_SOURCE_NOT_SUPPLIED','Current PQ account policy is required; no classic fallback is available.');
    return this.#trackPQ(()=>this.#approveCurrentSession(request,expectedAccount,permission,{requestId}));
  }
  approveOriginalDeviceRegistration(originalPort,permission){
    const original=readOriginalDeviceRegistrationAccountReview(originalPort);
    if(!this.#pqSessionSource||!permission||typeof permission.assert!=='function')throw providerError(4100,'ACCOUNT_POLICY_SOURCE_NOT_SUPPLIED','Independent current account policy and approval are required.');
    return this.#trackPQ(()=>this.#approveCurrentSession(original.request,original.account,permission,{requestId:original.requestId,registration:originalPort}));
  }
  reconcileCanonicalAuthorization(request,account,permission){
    this.#assertCanonicalIssuerSupplied(request);
    if(!this.#pqSessionSource)throw providerError(4100,'ACCOUNT_POLICY_SOURCE_NOT_SUPPLIED','Fresh committed policy is required for recovery.');
    return this.#trackPQ(()=>this.#approveCurrentSession(request,account,permission,{readOnly:true}));
  }
  async canonicalAuthorizationStatus(request,account){
    // Read-only display metadata remains available after auto-lock. Never
    // return an approval, proof, callback or verification capability here.
    const store=this.transactionSender?.submissions?.intentStore;if(typeof store?.sessionOriginalStatus!=='function')return null;
    const digest=productSessionRequestDigest(PRODUCT_SESSION_REGISTRY,request,new Date(request.issuedAt));
    return store.sessionOriginalStatus(account,digest);
  }
  async canonicalPublicationRecords(){
    const guard=this.vault.authorization.current();guard.assert();
    return this.transactionSender.submissions.intentStore.sessionRecoverySummaries(guard.account,()=>guard.assert());
  }
  readCanonicalPublicationOutcome(digest){return this.#trackPQ(async()=>{
    if(typeof digest!=='string'||digest.length>128)throw providerError(-32602,'SESSION_ORIGINAL_REQUIRED','Select an original retained request.');
    const guard=this.vault.authorization.current();guard.assert();const account=guard.account,store=this.transactionSender.submissions.intentStore;
    if(typeof this.#sessionReturnClient?.publicationOutcome!=='function')throw providerError(4100,'SESSION_REFERENCE_RETURN_REQUIRED','The original fixed publisher is required for outcome reads.');
    const original=await store.readSessionOriginal(account,digest,()=>guard.assert());guard.assert();
    const publication=await store.readSessionPublication(account,digest,()=>guard.assert());guard.assert();
    if(!original?.approval||!publication)throw providerError(4100,'SESSION_PUBLICATION_REQUIRED','No original publication marker is available. Nothing will be published.');
    const outcome=await this.#sessionReturnClient.publicationOutcome({requestId:'req_'+randomUUID().replaceAll('-',''),publicationRequestId:publication.publicationRequestId,request:original.request,approval:original.approval});
    const result=sessionPublicationOutcome(outcome,original);
    // Same storage-only custody rule as publication: retain an actual result
    // even on a late lock, without generating any callback or authority.
    if(result)await store.saveSessionPublicationResult(account,digest,result);
    guard.assert();return Object.freeze({requestId:original.requestId,state:outcome.state,expiresAt:result?.expiresAt??null,expired:Date.parse(original.request.expiresAt)<=this.clock().getTime(),retryAuthorized:false,callbackEmitted:false,productSessionCreated:false});
  });}
  async beginCanonicalAuthorizationDelivery(request,account){
    if(!this.#pqSessionSource)throw providerError(4100,'SESSION_ORIGINAL_REQUIRED','Original pending custody is required.');
    const guard=this.vault.authorization.current();guard.assert();if(guard.account!==account)throw providerError(4100,'ACCOUNT_CHANGED','Select the original account.');
    const digest=productSessionRequestDigest(PRODUCT_SESSION_REGISTRY,request,this.clock());
    return this.transactionSender.submissions.intentStore.beginSessionDelivery(account,digest,()=>guard.assert());
  }
  async #approveCurrentSession(request,account,permission,{requestId=null,readOnly=false,registration=null}={}){
    const guard=bindPermissionGuard(this.vault.authorization.current(),permission);guard.assert();
    let effectEntered=false;
    const assertView=()=>{permission?.assert();if(effectEntered)guard.assertEffectCurrent();else guard.assert();};
    const registrationReview=registration?readOriginalDeviceRegistrationAccountReview(registration):null;
    const completion=registrationReview?.kind==='completion',approvalOnly=registrationReview?.kind==='account-approval-only';
    if(registrationReview&&(request.version!=='4'||typeof guard.submit!=='function'||typeof guard.assertEffectCurrent!=='function'))throw providerError(4100,'DEVICE_REGISTRATION_EFFECT_GUARD_REQUIRED','Original V4 approval requires the same effect guard.');
    if(guard.account!==account)throw providerError(4100,'ACCOUNT_CHANGED','Review the selected original account.');
    if(!this.#pqNetworkId||!this.#pqSessionRecognized)throw providerError(4100,'ACCOUNT_POLICY_SOURCE_NOT_SUPPLIED','The fixed committed policy source is required.');
    if(this.#pqOwners.size||this.#pqAcquiring)throw providerError(4100,'PQ_POLICY_RESOURCE_UNRESOLVED','Finish the original policy cleanup first.');
    const store=this.transactionSender?.submissions?.intentStore;
    if(['readSessionOriginal','reserveSessionOriginal','captureSessionOriginal','saveSessionOriginal','recordSessionFailure'].some(name=>typeof store?.[name]!=='function'))throw providerError(4100,'SESSION_ORIGINAL_STORE_REQUIRED','The original protected journal is required before signing.');
    const digest=productSessionRequestDigest(PRODUCT_SESSION_REGISTRY,request,this.clock()),saved=await store.readSessionOriginal(account,digest,()=>guard.assert());guard.assert();
    if(registration&&saved&&!completion)throw providerError(4100,'SESSION_PAIR_QUERY_ORIGINAL_ONLY','A saved V4 original is query-only; no fresh signature or pair submission is permitted.');
    if(completion&&(!saved||saved.version!==2||saved.approval?.original!==registrationReview.approvalOriginal||saved.registrationOriginal!==registrationReview.registrationOriginal||saved.requestDigest!==registrationReview.requestDigest))throw providerError(4100,'SESSION_COMPLETION_QUERY_ORIGINAL_ONLY','A prior completion or changed original is query-only.');
    if(saved&&!saved.approval)throw providerError(4100,'SESSION_APPROVAL_RESULT_UNKNOWN','The original signature outcome is unknown. No new signature is permitted.');
    if(saved?.deliveryAttempted)throw providerError(4100,'SESSION_CALLBACK_DELIVERY_UNKNOWN','The original callback may already have been delivered. No automatic repeat is permitted.');
    if(saved&&(saved.cleanupCause||!saved.cleanupComplete))throw providerError(4100,'SESSION_ORIGINAL_CLEANUP_UNKNOWN','Read the original outcome; its cleanup remains unresolved.');
    if(readOnly&&!saved)throw providerError(4100,'SESSION_ORIGINAL_REQUIRED','No original signed result is available for read-only recovery.');
    const originalRequestId=saved?.requestId??requestId??this.requestId();
    let resource,owner,failed=false,cause,result,token,savePass,cleanupFailed=false,cleanupCause;
    const capture=approval=>{if(registration)savePass=captureOriginalDeviceRegistrationApproval(registration,{store,token,approval});else{store.captureSessionOriginal(token,approval);savePass=store.saveSessionOriginal(token);}void savePass.catch(()=>{});};
    try{
      if(this.#pqOwners.size||this.#pqAcquiring)throw providerError(4100,'PQ_POLICY_RESOURCE_UNRESOLVED','Finish the original policy cleanup first.');
      this.#pqAcquiring=true;
      try{resource=await this.#pqSessionSource({networkId:this.#pqNetworkId,owner:account,operation:'approval',at:this.clock().toISOString()});}
      catch(error){const d=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'partial'):null;if(d&&Object.hasOwn(d,'value')&&d.value){owner=retainPQPolicyResource(d.value,{networkId:this.#pqNetworkId,account,now:this.clock});this.#pqOwners.add(owner);}throw error;}
      finally{this.#pqAcquiring=false;}
      // Capture before qualification/lifecycle checks. This wrapper owns only
      // cleanup here; the distinct SDK session parser owns committed policy.
      owner=retainPQPolicyResource(resource,{networkId:this.#pqNetworkId,account,now:this.clock});this.#pqOwners.add(owner);guard.assert();
      if(this.#pqSessionRecognized(resource)!==true)throw providerError(4100,'ACCOUNT_POLICY_SOURCE_NOT_SUPPLIED','The original committed source is not recognized.');
      const originalAccount=ynxAddressFromEVM(account),observation=captureProductSessionAccountPolicy(resource,{networkId:this.#pqNetworkId,account:originalAccount},this.clock());
      if(await resource.recheck()!==undefined)throw providerError(4100,'ACCOUNT_POLICY_CURRENT_REFUSED','Current source recheck failed.');guard.assert();owner.assert();
      const at=this.clock(),policy=readProductSessionAccountPolicy(observation,originalAccount,at);
      if(policy.algorithmVersion!=='YNX-BATCH/v0.1')throw providerError(4100,'ACCOUNT_PQ_POLICY_REQUIRED','Register the original dual-PQ account before approving a YNX product session.');
      // SDK's exact-nine-field parsed view preserves canonical resource bytes.
      // Keep only public DATA and the SAME live observation's current fence;
      // never serialize policyRef, a C pointer or a new authority descriptor.
      if(registration)captureOriginalDeviceRegistrationPolicySnapshot(registration,{policyOriginal:canonicalJSON(policy),assertCurrent:()=>{
        assertView();owner.assert();readProductSessionAccountPolicy(observation,originalAccount,this.clock());
      }});
      if(saved){
        if(completion){
          // Reverify the same saved approval against this fresh account policy.
          // Completion never enters withPQKeys or signs the account again.
          verifyProductSessionApprovalV4Data(PRODUCT_SESSION_REGISTRY,request,JSON.parse(saved.approval.original),observation,Buffer.from(saved.registrationOriginal),this.clock());
          result=Object.freeze({approvalOriginal:saved.approval.original,recovered:true});
        }else{
        const verified=verifyPQProductSessionApproval(PRODUCT_SESSION_REGISTRY,request,saved.approval,observation,this.clock());
        result=Object.freeze({approval:verified.approval,callbackUrl:createProductSessionReturnURL(PRODUCT_SESSION_REGISTRY,request,{result:'approved',approval:verified.approval},this.clock(),verified.verifiedApproval),originalRequestId:saved.requestId,recovered:true});
        }
      }else{
      token=await store.reserveSessionOriginal({version:registration?2:1,account,requestId:originalRequestId,requestDigest:digest,request,createdAt:at.toISOString(),approval:null,deliveryAttempted:false,cleanupComplete:false,firstCause:null,storageCause:null,cleanupCause:null,...(registration?{operationId:registrationReview.operationId,registrationOriginal:registrationReview.registrationOriginal,pairSubmission:null}:{})},()=>guard.assert());guard.assert();
        const binding=pqProductSessionRegisteredPublicBinding(observation,originalAccount,at),plan=registration?
          preparePQProductSessionApprovalV4(PRODUCT_SESSION_REGISTRY,request,{account:originalAccount,expiresAt:request.expiresAt},observation,Buffer.from(registrationReview.registrationOriginal),at):
          preparePQProductSessionApproval(PRODUCT_SESSION_REGISTRY,request,{account:originalAccount,expiresAt:request.expiresAt,...(request.serviceConsent?{approvedServiceConsent:request.serviceConsent}:{})},observation,at);
        result=await this.vault.withPQKeys(binding,handle=>{
          guard.assert();readProductSessionAccountPolicy(observation,originalAccount,this.clock());
          if(registration){
            const approval=signPQWalletProductSessionApprovalV4(handle,plan,this.clock());capture(approval);
            verifyProductSessionApprovalV4Data(PRODUCT_SESSION_REGISTRY,request,approval,observation,Buffer.from(registrationReview.registrationOriginal),this.clock());
            return Object.freeze({approvalOriginal:canonicalJSON(approval)});
          }
          const approval=signPQWalletProductSessionApproval(handle,plan,this.clock());capture(approval);
          const verified=verifyPQProductSessionApproval(PRODUCT_SESSION_REGISTRY,request,approval,observation,this.clock());
          return Object.freeze({approval:verified.approval,callbackUrl:createProductSessionReturnURL(PRODUCT_SESSION_REGISTRY,request,{result:'approved',approval:verified.approval},this.clock(),verified.verifiedApproval)});
        },permission);
      if(savePass)await savePass;
      }
      assertView();if(await resource.recheck()!==undefined)throw providerError(4100,'ACCOUNT_POLICY_CURRENT_REFUSED','Current source recheck failed.');assertView();readProductSessionAccountPolicy(observation,originalAccount,this.clock());
      if(registration&&!approvalOnly){
        const current=()=>{assertView();owner.assert();readProductSessionAccountPolicy(observation,originalAccount,this.clock());};
        result=await (completion?submitOriginalDeviceRegistrationCompletion:submitOriginalDeviceRegistrationPair)(registration,{store,token,approvalOriginal:result.approvalOriginal,policyRef:observation,assertCurrent:current,
          submit:action=>{current();effectEntered=true;return guard.submit(action);}});
        current();
      }
    }catch(error){failed=true;cause=error;if(registration)retainOriginalDeviceRegistrationFailure(registration,error);}
    finally{
      // A storage-only original continuation must settle even after lock or
      // Vault post-fence failure; it never reacquires or retains private keys.
      if(savePass)try{await savePass;}catch(error){if(!failed){failed=true;cause=error;if(registration)retainOriginalDeviceRegistrationFailure(registration,error);}}
      if(registration)try{await closeOriginalDeviceRegistrationClient(registration);}catch(error){cleanupFailed=true;cleanupCause=error;if(!failed){failed=true;cause=error;}}
      if(owner)try{await this.#closePQ(owner,...(failed?[cause]:[]));}catch(error){if(!cleanupFailed)cleanupCause=error;cleanupFailed=true;if(!failed){failed=true;cause=error;}}
      const deviceCleanup=registration?readOriginalDeviceRegistrationCleanupDATA(registration):null;
      if(token)try{await store.recordSessionFailure(token,{firstPresent:failed,first:cause,cleanupPresent:cleanupFailed,cleanup:cleanupCause,cleanupComplete:owner?.status().closed===true&&!owner.status().cleanupDebt&&(!deviceCleanup||deviceCleanup.closed&&!deviceCleanup.cleanupPresent)});}catch(error){if(!failed){failed=true;cause=error;}}
      if(completion)try{await recordOriginalDeviceCompletionFailure(registration,{firstPresent:failed,first:cause,cleanupPresent:cleanupFailed,cleanup:cleanupCause,cleanupComplete:owner?.status().closed===true&&!owner.status().cleanupDebt&&deviceCleanup?.closed===true&&!deviceCleanup.cleanupPresent});}catch(error){if(!failed){failed=true;cause=error;}}
    }
    if(failed)throw cause;
    try{assertView();productSessionRequestDigest(PRODUCT_SESSION_REGISTRY,request,this.clock());}
    catch(error){if(token)try{await store.recordSessionFailure(token,{firstPresent:true,first:error,cleanupComplete:true});}catch{}if(completion)try{await recordOriginalDeviceCompletionFailure(registration,{firstPresent:true,first:error,cleanupComplete:true});}catch{}throw error;}
    if(registration)return Object.freeze({...result,retained:true,originalRequestId,...(approvalOnly?{phase:'account-approval-retained',operationId:registrationReview.operationId,requestDigest:registrationReview.requestDigest,pairSubmitted:false,connected:false,SourceAdmission:false,NativeAdmission:false}:{}),registered:false,newSession:false});
    if(result.approval.version==='3'&&this.#sessionReturnClient){
      const original=await store.readSessionOriginal(account,digest,()=>guard.assert());guard.assert();
      try{result=Object.freeze({...result,callbackUrl:await prepareSessionPublicationReturn({store,client:this.#sessionReturnClient,original,guard:()=>guard.assert(),clock:this.clock})});}
      catch(error){
        // The signed original is already durable and its Source is closed.
        // Keep the first publication/return failure through the existing
        // diagnostic writer, without signing, publishing or replacing it.
        if(token)try{await store.recordSessionFailure(token,{firstPresent:true,first:error,cleanupComplete:true});}
        catch(metadataError){try{if(error&&typeof error==='object'&&Object.isExtensible(error))Object.defineProperty(error,'sessionOriginalMetadataError',{value:metadataError});}catch{}}
        throw error;
      }
    }
    return Object.freeze({...result,retained:true,originalRequestId});
  }
  async approveOrigin(originInput, expectedAccount = null) {
    const origin = exactHttpsOrigin(originInput);
    const permission=this.permissions.authorizationLease(origin);
    const guard = bindPermissionGuard(this.vault.authorization?.current(),permission);
    const status = await this.vault.status();
    guard?.assert();
    if (!status.initialized) throw providerError(4100, "ACCOUNT_NOT_CREATED", "Create a Wallet account before connecting a DApp");
    if (expectedAccount !== null) assertReviewedAccount(status.account, expectedAccount);
    const existing = await this.permissions.hasAccount(origin, status.account);
    guard?.assert();
    try { await this.permissions.grantAccount(origin, status.account, this.clock().toISOString(),guard); guard?.assert(); }
    catch (error) { if (!existing) await this.#undoGrant(origin,permission); throw error; }
    return Object.freeze({ origin, account: status.account });
  }
  async localPermissionSelections(account,current){
    const entries=await this.permissions.selectedGrants(account,current);
    current();
    return entries.map(({row,revoke})=>({row,remove:()=>revoke(origin=>this.#clearOriginPending(origin))}));
  }

  async revokeOrigin(originInput) { const origin=exactHttpsOrigin(originInput);let pass;try{pass=this.permissions.revoke(origin);}catch(error){try{this.#clearOriginPending(origin);}catch{}throw error;}let cleanupError,cleanupFailed=false;try{this.#clearOriginPending(origin);}catch(error){cleanupFailed=true;cleanupError=error;}await pass;if(cleanupFailed)throw cleanupError;return Object.freeze({origin,revoked:true}); }

  async #requestConnectedPQ(input,connection){
    const connected=readWalletPQConnection(connection),request=parsePQConnectionRequest(input.method,input.params);
    if(connected.origin!==input.origin||connected.account!==request.account)throw providerError(4100,'PQ_CONNECTION_BINDING','The authenticated connection and requested account must match.');
    const {permission}=this.#pqRequestPermission(connection),guard=bindPermissionGuard(this.vault.authorization.current(),permission),status=await this.vault.status();guard.assert();
    if(!status.initialized||status.account!==request.account||!(await this.permissions.hasAccount(connected.origin,status.account)))throw providerError(4100,'ACCOUNT_PERMISSION_REQUIRED','Approve this connected origin for the selected account first.');
    guard.assert();
    const store=this.transactionSender?.submissions?.intentStore;
    if(typeof store?.readPQConnectionState!=='function')throw providerError(4100,'PQ_CONNECTION_ORIGINAL_REQUIRED','The protected original journal is required.');
    // Original and preparation must be read in the same journal generation:
    // a successful save atomically replaces one with the other.
    const {originals,preparation}=await store.readPQConnectionState(status.account,()=>guard.assert());guard.assert();
    if(input.method==='ynx_preparePQContractAction'){
      // Original transport request IDs are already durable/replay-fenced in
      // the inbox. Retained outcomes also fence the same ID after response loss.
      if(originals.some(row=>row.typed?.initiator?.requestKeyHash===connected.requestKeyHash)||preparation)throw providerError(4100,'PQ_CONNECTION_ORIGINAL_RECONCILE_REQUIRED','Read the original operation; do not create a replacement signature.');
      guard.assert();return this.#preparePQTypedAction(request.action,connection);
    }
    const saved=originals.find(row=>row.kind==='pq-typed-action'&&(request.originalRequestKeyHash?row.typed.initiator?.requestKeyHash===request.originalRequestKeyHash:row.operationId===request.operationId)&&row.typed.initiator?.origin===connected.origin&&['contract_deploy','contract_execute'].includes(row.typed.review.action.kind));
    if(!saved){
      // A pre-sign marker is only correlation DATA: it cannot prove that a
      // signature exists or authorize a read, retry, or broadcast effect.
      if(input.method==='ynx_getPQContractOriginal'){
        const intent=preparation?.kind==='pq-typed-action'?preparation.intent:null,initiator=intent?.initiator;
        if(initiator?.origin===connected.origin&&(request.originalRequestKeyHash?initiator.requestKeyHash===request.originalRequestKeyHash:intent.operationId===request.operationId))
          return success(Object.freeze({version:1,operationId:intent.operationId,account:status.account,origin:connected.origin,status:'signing-result-unknown',observation:null,queryOnly:true,canRetry:false,consensusFinality:false}));
      }
      throw providerError(4100,'PQ_CONNECTION_ORIGINAL_REQUIRED','Select this origin’s original contract operation.');
    }
    if(input.method==='ynx_preparePQContractBroadcast')return this.#preparePQBroadcast(saved.hash,connection);
    let observation=null,progress=await store.readPQProgress(status.account,saved.hash,()=>guard.assert());guard.assert();
    // A protected, already verified terminal record is the original local
    // outcome. Refresh must not depend on a new RPC read or replace it.
    if(request.refresh&&progress.consensusFinality!==true){
      if(typeof this.transactionSender.submissions.checkPQ!=='function')throw providerError(4100,'PQ_READ_SOURCE_UNAVAILABLE','The original read channel is unavailable; keep the original.');
      const read=await this.transactionSender.submissions.checkPQ(saved.hash,status.account,guard);guard.assert();
      observation={outcome:read.outcome,status:read.status};
      progress=await store.readPQProgress(status.account,saved.hash,()=>guard.assert());guard.assert();
    }
    return success(Object.freeze({version:1,operationId:saved.operationId,account:status.account,origin:connected.origin,kind:saved.typed.review.action.kind,transportHash:saved.hash,memberHash:saved.typed.memberHash,status:progress.status,observation,queryOnly:true,canRetry:false,consensusFinality:progress.consensusFinality===true}));
  }
  async request(input,connection=null) {
    const origin = exactHttpsOrigin(input?.origin);
    const method = methodName(input?.method);
    const params = Array.isArray(input?.params) ? input.params : [];
    if(PQ_CONNECTION_METHODS.includes(method))return this.#trackPQ(()=>this.#requestConnectedPQ({origin,method,params},connection));
    // Revocation itself must remain available while an older read is pending.
    if(method === "wallet_revokePermissions") {validatePermissionRequest(params);await this.revokeOrigin(origin);return success(null);}
    const permission=this.permissions.authorizationLease(origin);
    const status = await this.vault.status();
    permission.assert();
    if (method === "eth_chainId") return success(YNX_EVM_CHAIN_ID);
    if (method === "net_version") return success("6423");
    if (method === "eth_accounts") {const accounts=await this.#approvedAccounts(origin,status);permission.assert();return success(accounts);}
    if (method === "wallet_getPermissions") {const records=await this.permissions.list(origin);permission.assert();return success(records);}
    if (!APPROVAL_METHODS.includes(method)) throw providerError(4200, "UNSUPPORTED_PROVIDER_METHOD", `Unsupported Provider method: ${method}`);
    if (!status.initialized) throw providerError(4100, "ACCOUNT_NOT_CREATED", "Create a Wallet account before connecting a DApp");
    if (["personal_sign", "eth_signTypedData_v4", "eth_sendTransaction", "ynx_requestProductSessionV2"].includes(method) && !(await this.permissions.hasAccount(origin, status.account))) {
      throw providerError(4100, "ACCOUNT_PERMISSION_REQUIRED", "The DApp has not been approved for this account");
    }
    permission.assert();
    let normalized;
    if(method === CENTRAL_BROWSER_METHOD) {
      const challenge = parseCentralSignIn(params, origin, this.clock().getTime());
      normalized = {params:[challenge],review:{title:"Sign in",account:status.account,origin,initiator:challenge.initiator,clients:challenge.clients,purpose:challenge.purpose,expiresAt:challenge.expiresAt,warning:"Approve identity sign-in to these exact official apps in this browser. No automatic signing, transfers or sensitive product permissions."}};
    } else if(method === "ynx_requestProductSessionV2") {
      if(params.length !== 1 || typeof params[0] !== "string" || params[0].length > 32768) invalidParams("Product Session requires one exact official Wallet route");
      const request = parseProductSessionWalletURL(PRODUCT_SESSION_REGISTRY, params[0], this.clock());
      if(request.origin !== origin) throw providerError(4100,"PRODUCT_SESSION_ORIGIN_MISMATCH","The sign-in origin does not match this connected app");
      normalized = {params:[params[0]],review:{title:"Sign in",account:status.account,chainId:YNX_EVM_CHAIN_ID,request,warning:request.scopes.includes("quant:paper:workspace") ? "Simulated Paper workspace only: view your snapshot and history, save backtest strategies and submit simulated orders. No real money, live trading, schedules or Testnet transactions." : "Review the exact product, origin, scopes and expiry. This approval does not grant automatic transfers or future signatures."}};
    } else normalized = normalizeApproval(method, params, status.account);
    if (method === "eth_sendTransaction") {
      if (typeof this.transactionSender?.prepare !== "function") throw providerError(4200, "TRANSACTION_TRANSPORT_UNAVAILABLE", "Canonical transaction preparation is unavailable");
      const snapshot = await this.transactionSender.prepare(status.account, normalized.params[0]);
      permission.assert();
      const current = await this.vault.status();
      permission.assert();
      assertReviewedAccount(current.account, status.account);
      if (!(await this.permissions.hasAccount(origin, status.account))) throw providerError(4100, "ACCOUNT_PERMISSION_REVOKED", "The DApp account permission was revoked while preparing the transaction");
      permission.assert();
      const maximumFee = BigInt(snapshot.gasLimit) * BigInt(snapshot.gasPrice ?? snapshot.maxFeePerGas);
      normalized.params = [snapshot];
      const fees = this.transactionSender.reviewDetails?.(snapshot);
      normalized.review = { title: "Send transaction", account: status.account, ...snapshot, amount: formatEther(snapshot.value), ...fees, maximumFee: formatEther(maximumFee), total: formatEther(BigInt(snapshot.value) + maximumFee), symbol: "YNXT", warning: fees?.fullEVM === false ? "This network currently supports whole-YNXT plain transfers only. It does not execute general Ethereum contracts." : "This exact transaction will be signed and broadcast. Contract calls may transfer assets or grant permissions beyond the displayed native amount." };
    }
    this.#pruneExpired();
    if (this.pending.size >= MAX_PENDING_REQUESTS || [...this.pending.values()].filter(item => item.origin === origin).length >= MAX_PENDING_REQUESTS_PER_ORIGIN) {
      throw providerError(4200, "PENDING_REQUEST_LIMIT", "Too many Wallet requests are awaiting review");
    }
    this.vault.authorization?.current().assert();
    permission.assert();
    const id = this.requestId();
    const pending = deepFreeze({ id, origin, method, params: normalized.params, review: normalized.review, createdAt: this.clock().toISOString() });
    this.pending.set(id, pending);
    let cancelled=false;
    const lease=Object.freeze({assert:()=>{permission.assert();if(cancelled)throw providerError(4100,"UNKNOWN_OR_EXPIRED_REQUEST","Provider review was cancelled. Review the request again.");if(this.clock().getTime()-Date.parse(pending.createdAt)>=APPROVAL_TTL_MS)throw providerError(4100,"REQUEST_EXPIRED","Provider request expired before approval");}});
    this.#reviewLeases.set(pending,{lease,permission,cancel:()=>{if(cancelled)return false;cancelled=true;return true;}});
    return Object.freeze({ status: "approval-required", request: pending });
  }

  isPendingPQTransactionReview(id){const p=this.pending.get(id);return p?.method==='ynx_signPQAccountInitial'?this.#pqInitialReviews.has(p):['ynx_signPQNativeTransfer','ynx_signPQNativeAction'].includes(p?.method)&&this.#pqReviews.has(p);}
  isPendingPQBroadcastReview(id){const p=this.pending.get(id);return p?.method==='ynx_broadcastPQAccountInitial'?this.#pqInitialReviews.has(p):['ynx_broadcastPQNativeTransfer','ynx_broadcastPQNativeAction','ynx_broadcastPQMigration'].includes(p?.method)&&this.#pqReviews.has(p);}
  isPendingPQMigrationBroadcastReview(id){const p=this.pending.get(id);return p?.method==='ynx_broadcastPQMigration'&&this.#pqReviews.has(p);}
  isPendingPQAccountInitialReview(id){const p=this.pending.get(id);return this.#pqInitialReviews.has(p)?(p.method==='ynx_signPQAccountInitial'?'sign':'broadcast'):null;}
  approve(id,capsule){const pending=this.pending.get(id);return this.#pqReviews.has(pending)||this.#pqInitialReviews.has(pending)?this.#trackPQ(()=>this.#approve(id,capsule)):this.#approve(id,capsule);}
  async #approve(id,capsule) {
    const pending = this.#take(id);
    this.#activeReviews.set(id,pending);
    let result,failed=false,cause;
    try {result=await this.#approvePending(pending,capsule);}catch(error){failed=true;cause=error;}
    finally {
      const original=this.#pqReviews.get(pending)?.owner;
      if(original)try{await this.#closePQ(original,...(failed?[cause]:[]));}catch(error){if(!failed){failed=true;cause=error;}}
      if(this.#activeReviews.get(id)===pending)this.#activeReviews.delete(id);
      if(original)this.#notifyPQReviewSettled(original);
    }
    if(failed)throw cause;return result;
  }
  shutdownPQReviews(){
    if(this.#pqShutdownPass)return this.#pqShutdownPass;
    let resolve,reject;this.#pqShutdownPass=new Promise((yes,no)=>{resolve=yes;reject=no;});
    this.#pqShuttingDown=true;this.cancelAll();
    void(async()=>{
      try{
        while(this.#pqInFlight.size)await Promise.allSettled([...this.#pqInFlight]);
        await Promise.allSettled([...this.#pqOwners].map(owner=>this.#closePQ(owner)));
        await Promise.allSettled([...this.#pqTxOwners].map(owner=>this.#closePQTransactionPermission(owner)));
        await Promise.allSettled([...this.#pqInitialOwners].map(owner=>this.#closePQInitialSource(owner)));
        if(this.#pqInitialOwners.size||this.#pqTxOwners.size||[...this.#pqOwners].some(owner=>owner.status().cleanupDebt||!owner.status().closed)||this.vault.pqCleanupUnresolved?.()===true)throw providerError(4100,'PQ_POLICY_CLEANUP_UNKNOWN','Keep Wallet open; original policy cleanup is unresolved.');
        resolve();
      }catch(error){reject(error);}
    })();void this.#pqShutdownPass.catch(()=>{});return this.#pqShutdownPass;
  }
  #borrowPQTransactionReview(pending,reviewed,guard,request){
    let retired=false,entered=false,completed=null,producedHash=request.action==='broadcast'?request.transportHash:null;
    const typed=Object.hasOwn(request,'typedAction'),migration=request.purpose==='ACCOUNT-MIGRATION';let producedMemberHash=typed&&request.action==='broadcast'?request.memberHash:null;
    const issuedAt=this.clock().toISOString(),expiresAt=new Date(Math.min(Date.parse(pending.review.expiresAt),Date.parse(issuedAt)+30000)).toISOString();
    const packet=Object.freeze({request,issuedAt,expiresAt,...(migration?{source:Object.freeze({original:reviewed.migrationOriginal,snapshot:reviewed.snapshot})}:{})});
    const current=()=>{
      if(retired||this.#activeReviews.get(pending.id)!==pending||this.#pqReviews.get(pending)!==reviewed||this.clock().getTime()>=Date.parse(expiresAt))throw providerError(4100,'PQ_TRANSACTION_REVIEW_RETIRED','The original transaction review is no longer current.');
      if(request.action==='broadcast'&&entered)guard.assertEffectCurrent();else guard.assert();this.#reviewLeases.get(pending).lease.assert();reviewed.owner.assert();
    };
    const borrow=Object.freeze({
      readApprovalIdentity:()=>{current();return Object.freeze(migration?{kind:'pq-migration',action:'broadcast',operationId:request.operationId,originalOperationId:reviewed.migrationOriginal.operationId,reviewId:pending.id}:{reviewId:pending.id,operationId:request.operationId,action:request.action});},
      readOriginal:()=>{current();return packet;},
      assertCurrent:()=>{current();},
      recheck:async()=>{current();const {snapshot}=await reviewed.owner.recheck();current();assertPQAuthorizationCurrent(reviewed.snapshot,snapshot);if(migration)assertPQMigrationRequestPolicy(snapshot,Buffer.from(reviewed.migrationOriginal.wire,'base64url'));current();},
      enterOriginal:action=>{current();if(action!==request.action||entered)throw providerError(4100,'PQ_TRANSACTION_SIGN_ONCE','Original permission is single-use.');entered=true;},
      completeOriginal:result=>{if(!entered||completed||!producedHash||result?.transportHash!==producedHash||typed&&(!producedMemberHash||result?.memberHash!==producedMemberHash)||migration&&result?.abciTransactionHash!==request.abciTransactionHash||!['returned',...(request.action==='broadcast'?['unknown']:[])].includes(result?.outcome))throw providerError(4100,'PQ_TRANSACTION_RESULT_BINDING','Keep the original result.');completed=result;current();},
      assertCompletedCurrent:result=>{if(result!==completed||result?.transportHash!==producedHash||typed&&result?.memberHash!==producedMemberHash||migration&&result?.abciTransactionHash!==request.abciTransactionHash)throw providerError(4100,'PQ_TRANSACTION_RESULT_BINDING','Keep the original signing result.');current();},
      retire:()=>{retired=true;},join:async()=>{},close:async()=>{retired=true;}
    });
    (migration?originalPQMigrationBroadcastReviewBorrows:originalPQTransactionReviewBorrows).add(borrow);
    return {borrow,captureProduced:(hash,memberHash)=>{if(!entered||producedHash||typed&&(!/^0x[0-9a-f]{64}$/.test(hash??'')||!/^0x[0-9a-f]{64}$/.test(memberHash??'')))throw providerError(4100,'PQ_TRANSACTION_SIGN_ONCE','Keep the original signing result.');producedHash=hash;if(typed)producedMemberHash=memberHash;}};
  }
  async #closePQTransactionPermission(owner){
    await owner.close();this.#pqTxOwners.delete(owner);
  }
  async #closePQInitialSource(owner){await owner.close();this.#pqInitialOwners.delete(owner);}
  #borrowPQAccountInitialReview(pending,guard,source,request){
    let retired=false,entered=false,completed=null,produced=request.action==='broadcast'?{transportHash:request.transportHash,abciTransactionHash:request.abciTransactionHash}:null;
    const issuedAt=this.clock().toISOString(),expiresAt=new Date(Math.min(Date.parse(request.expiresAt),Date.parse(issuedAt)+30000)).toISOString();
    const current=()=>{
      if(retired||this.#activeReviews.get(pending.id)!==pending||this.#pqInitialReviews.get(pending)!==request||this.clock().getTime()>=Date.parse(expiresAt))throw providerError(4100,'PQ_INITIAL_REVIEW_RETIRED','The original registration review is not current.');
      if(entered&&request.action==='broadcast')guard.assertEffectCurrent();else guard.assert();this.#reviewLeases.get(pending).lease.assert();if(source.assertCurrent()!==undefined)throw providerError(4100,'PQ_INITIAL_SOURCE_NOT_CURRENT','Original initial Source currentness was not confirmed.');
    };
    const borrow=Object.freeze({
      readApprovalIdentity:()=>{current();return{kind:'pq-account-initial',reviewId:pending.id,operationId:request.operationId,action:request.action};},
      readOriginal:()=>{current();const original=source.readOriginal();current();return{request,issuedAt,expiresAt,source:original};},
      assertCurrent:current,
      recheck:async()=>{current();if(await source.recheck()!==undefined)throw providerError(4100,'PQ_INITIAL_SOURCE_NOT_CURRENT','Original initial Source changed.');current();},
      enterOriginal:action=>{current();if(entered||action!==request.action)throw providerError(4100,'PQ_INITIAL_SIGN_ONCE','Original initial approval is single-use.');entered=true;},
      completeOriginal:result=>{if(!entered||completed||!produced||result.transportHash!==produced.transportHash||result.abciTransactionHash!==produced.abciTransactionHash)throw providerError(4100,'PQ_INITIAL_RESULT_BINDING','Keep the original registration result.');completed=result;current();},
      assertCompletedCurrent:result=>{if(result!==completed)throw providerError(4100,'PQ_INITIAL_RESULT_BINDING','Keep the original registration result.');current();},
      retire:()=>{retired=true;},join:async()=>{},close:async()=>{retired=true;}
    });originalPQAccountInitialReviewBorrows.add(borrow);
    return{borrow,captureProduced:value=>{if(!entered||produced)throw providerError(4100,'PQ_INITIAL_SIGN_ONCE','Keep the original registration result.');produced=value;}};
  }
  async #approvePending(pending,capsule) {
    const permission=this.#reviewLeases.get(pending)?.lease;
    const guard = bindPermissionGuard(this.vault.authorization?.current(),permission);
    guard.assert();
    const status = await this.vault.status();
    guard?.assert();
    if (!status.initialized) throw providerError(4100, "ACCOUNT_NOT_CREATED", "Wallet account is unavailable");
    if (pending.review.account !== status.account) throw providerError(4100, "ACCOUNT_CHANGED", "The selected account changed. Review the request again.");
    if (["personal_sign", "eth_signTypedData_v4", "eth_sendTransaction", "ynx_requestProductSessionV2"].includes(pending.method) && !(await this.permissions.hasAccount(pending.origin, status.account))) {
      throw providerError(4100, "ACCOUNT_PERMISSION_REVOKED", "The DApp account permission was revoked before approval");
    }
    guard.assert();
    switch (pending.method) {
      case 'ynx_viewPQEthereumValue': throw providerError(4100,'PQ_ETHEREUM_VALUE_SIGNER_NOT_SUPPLIED','This is a read-only preview; no approval, signature or submission is available.');
      case 'ynx_signPQAccountInitial':
      case 'ynx_broadcastPQAccountInitial': {
        const request=this.#pqInitialReviews.get(pending);
        if(!request||!capsule)throw providerError(4100,'PQ_INITIAL_INDEPENDENT_APPROVAL_REQUIRED','A separate original registration approval is required.');
        if(!this.#pqInitialSource||!this.#pqInitialSourceRecognized||!this.#pqInitialPermission||!this.#pqInitialPermissionRecognized)throw providerError(4100,'PQ_INITIAL_NATIVE_PERMISSION_NOT_SUPPLIED','Original Genesis issuer, independent pin, same-height unused owner Source and independent registration permission are required.');
        if(request.action==='broadcast'&&!this.#pqInitialBroadcast)throw providerError(4100,'PQ_INITIAL_BROADCAST_CONTROLLER_NOT_SUPPLIED','Keep the original registration; no transfer permission or automatic POST fallback.');
        const store=this.transactionSender?.submissions?.intentStore;
        if(!store||request.action==='sign'&&(typeof store.capturePQAccountInitialMember!=='function'||typeof this.vault.withPQNativeAccountInitial!=='function'||typeof this.vault.assertPQNativeInitialAvailable!=='function'))throw providerError(4100,'PQ_INITIAL_NATIVE_PERMISSION_NOT_SUPPLIED','Original Native initial custody and protected journal are required.');
        let source,auth,borrowed,hash,unconfirmed=false,failed=false;
        try{
          let retained=null;
          if(request.action==='broadcast'){
            const rows=await store.readPQOriginals(status.account,()=>guard.assert());guard.assert();retained=rows.find(r=>r.kind==='pq-account-initial'&&r.hash===request.transportHash);
            const progress=await store.readPQProgress(status.account,request.transportHash,()=>guard.assert());guard.assert();
            if(!retained||progress.status!=='signed-unsubmitted')throw providerError(4100,'PQ_TRANSACTION_ALREADY_ENTERED','Keep and query the same original; never resubmit.');
          }
          try{source=await this.#pqInitialSource(request,retained?Buffer.from(retained.wire,'base64url'):null);}catch(error){const d=error&&Object.getOwnPropertyDescriptor(error,'partial');if(d&&Object.hasOwn(d,'value')&&d.value){source=d.value;this.#pqInitialOwners.add(source);}throw error;}
          this.#pqInitialOwners.add(source);guard.assert();if(this.#pqInitialSourceRecognized(source)!==true)throw providerError(4100,'PQ_INITIAL_SOURCE_NOT_SUPPLIED','A genuine independently admitted initial Source is required.');
          borrowed=this.#borrowPQAccountInitialReview(pending,guard,source,request);
          try{auth=await this.#pqInitialPermission(request,capsule,borrowed.borrow);}catch(error){const d=error&&Object.getOwnPropertyDescriptor(error,'partial');if(d&&Object.hasOwn(d,'value')&&d.value){auth=d.value;this.#pqTxOwners.add(auth);}throw error;}
          this.#pqTxOwners.add(auth);guard.assert();if(this.#pqInitialPermissionRecognized(auth)!==true||await auth.recheck()!==undefined||auth.assertCurrent()!==undefined)throw providerError(4100,'PQ_INITIAL_INDEPENDENT_APPROVAL_REQUIRED','Original initial permission is not current.');
          if(request.action==='broadcast')return success(await this.#pqInitialBroadcast({request,original:retained,permission:auth,guard}));
          this.vault.assertPQNativeInitialAvailable();
          const original=auth.readOriginal(),genesis=Buffer.from(auth.copyOriginalGenesisBytes()),binding=await this.vault.readPQProposalBinding(request.networkId);guard.assert();
          const keys=pqPublicBindingToRegistrationKeys(binding);if(keys.pkA!==request.intent.pkA||keys.pkB!==request.intent.pkB||binding.owner!==status.account)throw providerError(4100,'PQ_INITIAL_ORIGINAL_BINDING','The protected original pair changed.');
          const expected={chainId:request.networkId,owner:status.account,pkA:keys.pkA,pkB:keys.pkB,executionHeight:original.source.executionHeight};
          await store.reserveOriginal(status.account,'pq-account-initial',{operationId:request.operationId});guard.assert();if(auth.enterSign()!==undefined)throw providerError(4100,'PQ_INITIAL_INDEPENDENT_APPROVAL_REQUIRED','Original initial sign entry was not confirmed.');
          await this.vault.withPQNativeAccountInitial(binding,{messageOriginal:Buffer.from(encodePQRegistrationIntent(request.intent)),genesisOriginal:genesis,genesisPin:Buffer.from(original.source.genesisSHA256,'hex'),nativeChainId:request.nativeChainId,executionHeight:expected.executionHeight},outcome=>{
            unconfirmed=nativeResultDisposition(outcome)==='retain-only';
            const captured=store.capturePQAccountInitialMember(status.account,outcome.member,{operationId:request.operationId,expected},unconfirmed);
            if(unconfirmed)return;
            hash=captured.transportHash;
            const decoded=decodePQAccountInitialRequest(outcome.member,expected);if(!Buffer.from(decoded.intentBytes).equals(Buffer.from(encodePQRegistrationIntent(request.intent))))throw providerError(4100,'PQ_INITIAL_ORIGINAL_BINDING','Keep the original registration Member.');
            borrowed.captureProduced(captured);if(auth.complete({outcome:'returned',...captured})!==undefined)throw providerError(4100,'PQ_INITIAL_RESULT_BINDING','Keep the original initial result.');
          },Object.freeze({assert:()=>{permission.assert();guard.assert();if(auth.assertCurrent()!==undefined)throw providerError(4100,'PQ_INITIAL_INDEPENDENT_APPROVAL_REQUIRED','Original initial permission expired.');}}));
          if(unconfirmed)throw unconfirmedSign();
          const current=()=>{guard.assert();auth.assertCurrent();};current();const saved=await store.saveOriginal(status.account,hash,current);current();return success(saved);
        }catch(error){failed=true;store.originalFailed(status.account,error);throw error;}
        finally{
          let closeFailed=false,closeCause;
          for(const action of [()=>auth?this.#closePQTransactionPermission(auth):borrowed?.borrow.close(),()=>source?this.#closePQInitialSource(source):undefined])try{await action();}catch(error){if(!closeFailed){closeFailed=true;closeCause=error;}}
          if(!failed&&closeFailed)throw closeCause;
        }
      }
      case 'ynx_signPQNativeAction': {
        const reviewed=this.#pqReviews.get(pending),store=this.transactionSender?.submissions?.intentStore;
        if(!reviewed?.typedReview||!store||typeof store.capturePQTypedMember!=='function'||!this.#pqTxSource||!this.#pqTxRecognized||!capsule)throw providerError(4100,'PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED','A separate original typed approval is required; no fallback signer is available.');
        if(typeof this.vault.withPQNativeTransaction!=='function'||typeof this.vault.assertPQNativeTransactionAvailable!=='function')throw providerError(4100,'PQ_NATIVE_MATCHED_BINDING_REQUIRED','Original Native typed transaction custody is required.');
        this.vault.assertPQNativeTransactionAvailable();
        const {snapshot:refreshed}=await reviewed.owner.recheck();guard.assert();assertPQAuthorizationCurrent(reviewed.snapshot,refreshed);
        const nativePolicy=reviewed.owner.copyOriginalPolicyBytes();guard.assert();
        const request=pqTypedSignPermissionRequest(reviewed.typedReview,refreshed,this.clock().getTime());
        const archive={...reviewed.archive,signingSnapshot:JSON.parse(JSON.stringify(refreshed))};
        let auth,borrowed,hash,memberHash,unconfirmed=false,failed=false;
        try{
          borrowed=this.#borrowPQTransactionReview(pending,reviewed,guard,request);
          try{auth=await this.#pqTxSource(request,capsule,borrowed.borrow);}
          catch(error){const d=error&&Object.getOwnPropertyDescriptor(error,'partial');if(d&&Object.hasOwn(d,'value')&&d.value){auth=d.value;this.#pqTxOwners.add(auth);}throw error;}
          this.#pqTxOwners.add(auth);guard.assert();
          if(this.#pqTxRecognized(auth)!==true)throw providerError(4100,'PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED','Typed transaction permission is not recognized.');
          if(await auth.recheck()!==undefined||auth.assertCurrent()!==undefined)throw providerError(4100,'PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED','Typed permission current check failed.');guard.assert();
          await store.reserveOriginal(status.account,'pq-typed-action',{reserveBytes:reviewed.reserveBytes,intent:createPQTypedPreparation(reviewed.typedReview,status.account,reviewed.archive.initiator)});guard.assert();
          guard.assert();if(auth.assertCurrent()!==undefined||auth.enterSign()!==undefined)throw providerError(4100,'PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED','Typed sign entry must be exact.');
          const operands=enterPQReviewedNativeTypedAction(reviewed.typedReview,refreshed,{account:status.account,networkId:this.#pqNetworkId},this.clock().getTime());
          await this.vault.withPQNativeTransaction(pqRegisteredPublicBinding(refreshed),{...operands,policyOriginal:nativePolicy},outcome=>{
            // Original Main adopts the Member before encoding/hash/math,
            // completion callbacks or a late focus/currentness check.
            unconfirmed=nativeResultDisposition(outcome)==='retain-only';
            const captured=store.capturePQTypedMember(status.account,outcome.member,archive,unconfirmed);
            if(unconfirmed)return;
            hash=captured.transportHash;memberHash=captured.memberHash;
            borrowed.captureProduced(hash,captured.memberHash);if(auth.complete({outcome:'returned',transportHash:hash,memberHash:captured.memberHash})!==undefined)throw providerError(4100,'PQ_TRANSACTION_RESULT_BINDING','Keep the original typed result.');guard.assert();
          },Object.freeze({assert:()=>{permission.assert();guard.assert();auth.assertCurrent();}}));
          if(unconfirmed)throw unconfirmedSign();
          const current=()=>{guard.assert();auth.assertCurrent();};current();
          const saved=await store.saveOriginal(status.account,hash,current);current();return success({...saved,version:1,operationId:request.operationId,transportHash:hash,memberHash});
        }catch(error){failed=true;store.originalFailed(status.account,error);throw error;}
        finally{if(auth)try{await this.#closePQTransactionPermission(auth);}catch(error){if(!failed)throw error;}else borrowed?.borrow.retire();}
      }
      case 'ynx_broadcastPQNativeTransfer':
      case 'ynx_broadcastPQMigration':
      case 'ynx_broadcastPQNativeAction': {
        const reviewed=this.#pqReviews.get(pending);
        if(!capsule||!reviewed?.broadcast||!(reviewed.payTarget?this.#pqPayBroadcastSource:this.#pqBroadcastSource))throw providerError(4100,'PQ_BROADCAST_NOT_READY','A separate current broadcast approval is required.');
        const borrowed=this.#borrowPQTransactionReview(pending,reviewed,guard,reviewed.broadcast);
        const submit=reviewed.payTarget?this.#pqPayBroadcastSource:this.#pqBroadcastSource;
        return success(await submit({hash:reviewed.broadcast.transportHash,request:reviewed.broadcast,capsule,borrow:borrowed.borrow,guard,...(reviewed.payTarget?{payTarget:reviewed.payTarget}:{})}));
      }
      case 'ynx_signPQRevocation': {
        const reviewed=this.#pqReviews.get(pending),store=this.transactionSender?.submissions?.intentStore;
        if(!reviewed||!store||typeof this.vault.withPQKeys!=='function')throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Original policy, Vault and journal are required.');
        const {snapshot:refreshed}=await reviewed.owner.recheck();guard.assert();assertPQAuthorizationCurrent(reviewed.snapshot,refreshed);
        const plan=planPQAccountRevocation(refreshed,reviewed.plan.intent);guard.assert();await store.reserveOriginal(status.account,'pq-revocation',{operationId:pending.id});
        let hash;
        try{
          guard.assert();await this.vault.withPQKeys(pqRegisteredPublicBinding(refreshed),handle=>{
            guard.assert();const signed=signPQWalletAccountRevocation(handle,plan.intent,refreshed);
            const original=store.capturePQRevocationRequest(status.account,signed,pending.id);
            hash=original.transportHash;guard.assert();
          },permission);
          guard.assert();const saved=await store.saveOriginal(status.account,hash,()=>guard.assert());guard.assert();return success(saved);
        }catch(error){store.originalFailed(status.account,error);throw error;}
      }
      case 'ynx_signPQMigration': {
        const reviewed=this.#pqReviews.get(pending),store=this.transactionSender?.submissions?.intentStore;
        if(!reviewed||!store||typeof this.vault.withPQKeys!=='function')throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Original policy, Vault and journal are required.');
        const {snapshot:refreshed}=await reviewed.owner.recheck();guard.assert();assertPQAuthorizationCurrent(reviewed.snapshot,refreshed);
        const plan=planPQAccountMigration(refreshed,reviewed.plan.intent),authorization=preparePQClassicMigrationAuthorization(refreshed,plan.intent);
        guard.assert();await store.reserveOriginal(status.account,'pq-migration',{operationId:pending.id});let hash;
        try{
          guard.assert();const classic=await this.vault.withSecret((secret,identity)=>{
            guard.assert();assertReviewedAccount(identity.account,status.account);const signer=walletForSecret(secret),signature=signer.signingKey.sign(authorization.digest);
            store.retainPQMigrationPart(status.account,'classicSignature',signature);
            return store.retainPQMigrationPart(status.account,'classicProof',preparePQClassicMigrationProof(refreshed,plan.intent,{publicKey:signer.signingKey.compressedPublicKey,r:signature.r,s:signature.s}));
          },permission);
          guard.assert();await this.vault.withPQKeys(reviewed.proposal,handle=>{
            guard.assert();const newKeyWholeProof=createPQWalletMigrationPossession(handle,plan.intent);
            store.retainPQMigrationPart(status.account,'newKeyWholeProof',newKeyWholeProof);
            const {request}=preparePQReviewedMigrationTransport(refreshed,{intent:plan.intent,...classic,currentPQMember:new Uint8Array(0),newKeyWholeProof});
            store.retainPQMigrationPart(status.account,'request',request);
            const original=createPQOriginalRecord({account:status.account,kind:'pq-migration',operationId:pending.id,request});
            store.captureOriginal(status.account,original,'pq-migration');hash=original.hash;guard.assert();
          },permission);
          guard.assert();const saved=await store.saveOriginal(status.account,hash,()=>guard.assert());guard.assert();return success(saved);
        }catch(error){store.originalFailed(status.account,error);throw error;}
      }
      case 'ynx_signPQNativeTransfer': {
        const reviewed=this.#pqReviews.get(pending),store=this.transactionSender?.submissions?.intentStore;
        if(!reviewed||!store)throw providerError(4100,'PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','Original policy and journal are required.');
        if(!this.#pqTxSource||!this.#pqTxRecognized||!capsule)throw providerError(4100,'PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED','A separate original transaction approval is required; no fallback signer is available.');
        if(typeof store.capturePQTransferMember!=='function'||typeof this.vault.withPQNativeTransaction!=='function'||typeof this.vault.assertPQNativeTransactionAvailable!=='function')throw providerError(4100,'PQ_NATIVE_MATCHED_BINDING_REQUIRED','Original Native transaction custody and journal are required; no portable signer fallback is available.');
        this.vault.assertPQNativeTransactionAvailable(2);
        const {snapshot:refreshed}=await reviewed.owner.recheck();guard.assert();assertPQAuthorizationCurrent(reviewed.snapshot,refreshed);
        const plan=planPQNativeTransfer(refreshed,reviewed.plan.transfer);guard.assert();
        const nativePolicy=reviewed.owner.copyOriginalPolicyBytes();guard.assert();
        const request=deepFreeze({action:'sign',networkId:this.#pqNetworkId,nativeChainId:'6423',account:status.account,operationId:pending.id,origin:'ynx-wallet:local-pq',transfer:{...plan.transfer},requestDigest:createHash('sha256').update(encodePQNativeTransfer(plan.transfer)).digest('hex'),policyRevision:pending.review.policyRevision,expiresAt:pending.review.expiresAt});
        let auth,borrowed,hash,custody,unconfirmed=false,failed=false;
        const current=()=>{
          guard.assert();permission.assert();
          if(failed||auth.assertCurrent()!==undefined)throw providerError(4100,'PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED','Original Native permission is not current.');
        };
        try{
          borrowed=this.#borrowPQTransactionReview(pending,reviewed,guard,request);
          try{auth=await this.#pqTxSource(request,capsule,borrowed.borrow);}
          catch(error){const d=error&&Object.getOwnPropertyDescriptor(error,'partial');if(d&&Object.hasOwn(d,'value')&&d.value){auth=d.value;this.#pqTxOwners.add(auth);}throw error;}
          this.#pqTxOwners.add(auth);guard.assert();
          if(this.#pqTxRecognized(auth)!==true)throw providerError(4100,'PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED','Original transaction permission is not recognized.');
          if(await auth.recheck()!==undefined||auth.assertCurrent()!==undefined)throw providerError(4100,'PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED','Original Native transaction permission must remain current.');guard.assert();
          const v2Original=capturePQTransferV2OriginalDATA({intent:reviewed.preview,review:auth.readOriginal(),
            policyOriginal:nativePolicy,signingSnapshot:refreshed});
          const v2Marker=Object.freeze({account:status.account,kind:'pq-transfer',intent:reviewed.preview,operationId:pending.id,v2Original});
          current();
          await store.reserveOriginal(status.account,'pq-transfer',{intent:reviewed.preview,operationId:pending.id,v2Original});
          guard.assert();if(auth.assertCurrent()!==undefined||auth.enterSign()!==undefined)throw providerError(4100,'PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED','Original Native sign entry must be exact.');
          await this.vault.withPQNativeTransaction(pqRegisteredPublicBinding(refreshed),{v2Marker,messageOriginal:Buffer.from(encodePQNativeTransfer(plan.transfer)),policyOriginal:nativePolicy,nativeChainId:plan.transfer.nativeChainId,keyVersion:refreshed.activeRevision,executionHeight:refreshed.executionHeight},outcome=>{
            const disposition=nativeResultDisposition(outcome);
            unconfirmed=disposition==='retain-only';
            const captured=store.capturePQTransferMember(status.account,outcome.member,{
              operationId:pending.id,registeredPublicBinding:pqRegisteredPublicBinding(refreshed),signingSnapshot:refreshed,retainOnly:unconfirmed
            });
            if(unconfirmed)return; // Let the Native owner report its original failure.
            hash=captured.transportHash;
            guard.assert();if(auth.assertCurrent()!==undefined)throw providerError(4100,'PQ_TRANSACTION_PERMISSION_NOT_SUPPLIED','Original Native permission is not current.');
            const decoded=decodePQTransferRequest(outcome.member),pair=pqPublicBindingToRegistrationKeys(pqRegisteredPublicBinding(refreshed));
            if(JSON.stringify(decoded.transfer)!==JSON.stringify(plan.transfer)||decoded.pkA!==pair.pkA||decoded.pkB!==pair.pkB)throw providerError(4100,'PQ_NATIVE_ORIGINAL_BINDING','Keep the returned original; its exact reviewed transfer did not match.');
            borrowed.captureProduced(hash);if(auth.complete({outcome:'returned',transportHash:hash})!==undefined)throw providerError(4100,'PQ_TRANSACTION_RESULT_BINDING','Keep the original Native result.');
            current();
            if(disposition==='direct')custody=captured.beginCustody(()=>{
              current();
              if(this.vault.pqCleanupUnresolved?.()===true)throw providerError(4100,'PQ_KEY_CLEANUP_UNRESOLVED','Keep the original and finish Native cleanup first.');
            });
          },Object.freeze({assert:current}));
          if(unconfirmed)throw unconfirmedSign();
          current();const saved=await (custody?custody.result:store.saveOriginal(status.account,hash,current));current();return success(saved);
        }catch(error){
          failed=true;store.originalFailed(status.account,error);
          if(custody)await custody.result.catch(()=>{});
          throw error;
        }finally{
          try{
            if(auth)await this.#closePQTransactionPermission(auth);else borrowed?.borrow.retire();
            if(custody&&!failed){guard.assert();permission.assert();}
          }catch(error){
            if(!failed){failed=true;store.originalFailed(status.account,error);throw error;}
          }finally{custody?.finish(!failed);}
        }
      }
      case CENTRAL_BROWSER_METHOD:
        return this.vault.withSecret((secret, identity) => {
          guard.assert();
          assertReviewedAccount(identity.account, pending.review.account);
          return success(signCentralSignIn(pending.params[0], pending.origin, secret, this.clock().getTime()));
        },permission);
      case "ynx_requestProductSessionV2": {
        const request = parseProductSessionWalletURL(PRODUCT_SESSION_REGISTRY,pending.params[0],this.clock());
        if(request.origin !== pending.origin) throw providerError(4100,"PRODUCT_SESSION_ORIGIN_MISMATCH","The sign-in origin does not match this connected app");
        const result = await this.approveCanonicalAuthorization(request,this.clock().toISOString(),pending.review.account,permission,pending.id);
        guard.assert();
        assertSessionReturnTransport(result.callbackUrl);
        if(result.retained)await this.beginCanonicalAuthorizationDelivery(request,pending.review.account);
        guard.assert();
        return success({version:2,returnUrl:result.callbackUrl});
      }
      case "eth_requestAccounts":
      case "wallet_requestPermissions":
        { const existing = await this.permissions.hasAccount(pending.origin, status.account);
          guard?.assert();
          try { await this.permissions.grantAccount(pending.origin, status.account, this.clock().toISOString(),guard); guard?.assert(); }
          catch (error) { if (!existing) await this.#undoGrant(pending.origin,this.#reviewLeases.get(pending).permission); throw error; }
        }
        return success(pending.method === "eth_requestAccounts" ? [status.account] : [{ parentCapability: "eth_accounts" }]);
      case "personal_sign":
        return this.vault.withSecret(async (secret, identity) => {
          guard.assert();
          assertReviewedAccount(identity.account, pending.review.account);
          const signature=await walletForSecret(secret).signMessage(getBytes(pending.params[0]));guard.assert();return success(signature);
        },permission);
      case "eth_signTypedData_v4":
        return this.vault.withSecret(async (secret, identity) => {
          guard.assert();
          assertReviewedAccount(identity.account, pending.review.account);
          const typed = JSON.parse(pending.params[1]);
          const types = { ...typed.types };
          delete types.EIP712Domain;
          const signature=await walletForSecret(secret).signTypedData(typed.domain, types, typed.message);guard.assert();return success(signature);
        },permission);
      case "eth_sendTransaction":
        if (!this.transactionSender) throw providerError(4200, "TRANSACTION_TRANSPORT_UNAVAILABLE", "Canonical transaction transport is unavailable");
        return this.vault.withSecret(async (secret, identity, keyGuard) => {
          guard.assert();
          assertReviewedAccount(identity.account, pending.review.account);
          return success(await this.transactionSender.send(walletForSecret(secret), pending.params[0], bindPermissionGuard(keyGuard,permission)));
        },permission);
      default:
        throw providerError(4200, "UNSUPPORTED_PROVIDER_METHOD", "Provider method is not implemented");
    }
  }

  reject(id) {
    const pending=this.#take(id);this.#onPQReviewInvalidated(pending.id);this.#reviewLeases.get(pending)?.cancel();
    throw providerError(4001, "USER_REJECTED_REQUEST", "User rejected the request");
  }

  expire(id) {
    if(typeof id!=="string")return false;
    const pending=this.pending.get(id)??this.#activeReviews.get(id);if(!pending)return false;
    this.#onPQReviewInvalidated(pending.id);const cancelled=this.#reviewLeases.get(pending)?.cancel()??false;return this.pending.delete(id)||cancelled;
  }

  pendingRequests() { return Object.freeze([...this.pending.values()]); }

  async #approvedAccounts(origin, status) {
    return status.initialized && await this.permissions.hasAccount(origin, status.account) ? [status.account] : [];
  }

  #take(id) {
    if (typeof id !== "string" || !this.pending.has(id)) throw providerError(4100, "UNKNOWN_OR_EXPIRED_REQUEST", "Provider request is unknown or already resolved");
    const value = this.pending.get(id);
    this.pending.delete(id);
    if (this.clock().getTime() - Date.parse(value.createdAt) > APPROVAL_TTL_MS) {this.#reviewLeases.get(value)?.cancel();throw providerError(4100, "REQUEST_EXPIRED", "Provider request expired before approval");}
    return value;
  }

  async #undoGrant(origin,permission) {try{permission.assert();}catch{return;}await this.permissions.revoke(origin);}
  #clearOriginPending(origin) { for (const [id, request] of this.pending) if (request.origin === origin) this.expire(id);for(const request of this.#activeReviews.values())if(request.origin===origin){this.#onPQReviewInvalidated(request.id);this.#reviewLeases.get(request)?.cancel();} }
  #pruneExpired() { const now = this.clock().getTime(); for (const [id, request] of this.pending) if (now - Date.parse(request.createdAt) > APPROVAL_TTL_MS || request.method==='ynx_viewPQEthereumValue' && now >= Date.parse(request.review?.expiresAt)) this.expire(id); }
}

export class MemoryPermissionStore {
  constructor() { this.records = new Map();this.epoch=new PermissionEpoch(); }
  authorizationLease(origin){return this.epoch.lease(origin);}
  async grantAccount(origin, account, approvedAt,guard) {const lease=this.authorizationLease(origin);lease.assert();guard?.assert();this.records.set(origin, Object.freeze({ parentCapability: "eth_accounts", accounts: [account], approvedAt })); }
  async revoke(origin) {return this.epoch.revoke(origin,()=>this.records.delete(origin));}
  async revokeAll() {return this.epoch.revoke(null,()=>this.records.clear());}
  async hasAccount(origin, account) {const lease=this.authorizationLease(origin),found=this.records.get(origin)?.accounts.includes(account) ?? false;lease.assert();return found;}
  async list(origin) {const lease=this.authorizationLease(origin),record=this.records.get(origin);lease.assert();return record?[record]:[];}
}

function normalizeApproval(method, params, activeAccount) {
  if (method === "eth_requestAccounts") return { params: [], review: { title: "Connect account", account: activeAccount, permissions: ["eth_accounts"] } };
  if (method === "wallet_requestPermissions") {
    validatePermissionRequest(params);
    return { params, review: { title: "Grant account permission", account: activeAccount, permissions: ["eth_accounts"] } };
  }
  if (method === "personal_sign") {
    if (params.length !== 2 || !isHexString(params[0], true) || normalizeAccount(params[1]) !== activeAccount) invalidParams("personal_sign requires hex data and the active approved account");
    return { params: [params[0], activeAccount], review: { title: "Sign message", account: activeAccount, message: params[0], warning: "This signature may authorize an external action." } };
  }
  if (method === "eth_signTypedData_v4") {
    if (params.length !== 2 || normalizeAccount(params[0]) !== activeAccount || typeof params[1] !== "string") invalidParams("eth_signTypedData_v4 requires the active approved account and JSON typed data");
    let typed;
    try { typed = JSON.parse(params[1]); } catch { invalidParams("Typed data is not valid JSON"); }
    if (!typed?.domain || !typed?.types || !typed?.primaryType || !typed?.message) invalidParams("Typed data is incomplete");
    if (typed.domain.chainId !== undefined && Number(typed.domain.chainId) !== 6423) invalidParams("Typed data targets a different chain");
    try {
      const types = { ...typed.types }; delete types.EIP712Domain;
      if (TypedDataEncoder.from(types).primaryType !== typed.primaryType) invalidParams("Typed data primaryType does not match the signed type");
      TypedDataEncoder.hash(typed.domain, types, typed.message);
      const actualDomainType = TypedDataEncoder.getPayload(typed.domain, types, typed.message).types.EIP712Domain;
      if (typed.types.EIP712Domain !== undefined && (!Array.isArray(typed.types.EIP712Domain) || typed.types.EIP712Domain.length !== actualDomainType.length || actualDomainType.some((field, index) => typed.types.EIP712Domain[index]?.name !== field.name || typed.types.EIP712Domain[index]?.type !== field.type))) invalidParams("Typed data domain types differ from the signed domain");
      typed.types.EIP712Domain = actualDomainType;
    } catch { invalidParams("Typed data cannot be signed exactly as displayed"); }
    return { params: [activeAccount, JSON.stringify(typed)], review: { title: "Sign typed data", account: activeAccount, domain: typed.domain, types: typed.types, primaryType: typed.primaryType, message: typed.message, warning: "This signature may authorize transfers, spending permissions, or other external actions. Review every domain, type and message field." } };
  }
  if (method === "eth_sendTransaction") {
    if (params.length !== 1 || typeof params[0] !== "object" || params[0] === null) invalidParams("eth_sendTransaction requires one transaction object");
    const tx = { ...params[0], from: normalizeAccount(params[0].from) };
    if (tx.from !== activeAccount || (tx.to !== undefined && tx.to !== null && !isAddress(tx.to))) invalidParams("Transaction account or destination is invalid");
    if (tx.chainId !== undefined && Number(tx.chainId) !== 6423) invalidParams("Transaction targets a different chain");
    for (const field of ["value", "data", "gas", "gasLimit", "gasPrice", "maxFeePerGas", "maxPriorityFeePerGas", "nonce"]) if (tx[field] !== undefined && !isHexString(tx[field])) invalidParams(`Transaction ${field} must be hexadecimal`);
    return { params: [tx], review: { title: "Send transaction", account: activeAccount, to: tx.to ?? null, value: tx.value ?? "0x0", data: tx.data ?? "0x", chainId: YNX_EVM_CHAIN_ID } };
  }
  invalidParams("Provider request cannot be reviewed");
}

function validatePermissionRequest(params) {
  const request = params[0];
  if (params.length !== 1 || typeof request !== "object" || request === null || Array.isArray(request) || Object.keys(request).join(",") !== "eth_accounts" || typeof request.eth_accounts !== "object" || request.eth_accounts === null || Object.keys(request.eth_accounts).length !== 0) {
    invalidParams("Only the exact eth_accounts permission is supported");
  }
}
function exactHttpsOrigin(value) { try { const url = new URL(value); if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error(); return url.origin; } catch { throw providerError(4100, "INVALID_DAPP_ORIGIN", "DApp origin must be an exact HTTPS origin"); } }
function methodName(value) { if (typeof value !== "string" || !/^[a-z][A-Za-z0-9_]{1,63}$/.test(value)) invalidParams("Provider method is invalid"); return value; }
function normalizeAccount(value) { if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) invalidParams("Provider account is invalid"); return value.toLowerCase(); }
function invalidParams(message) { throw providerError(-32602, "INVALID_PROVIDER_PARAMS", message); }
function success(result) { return Object.freeze({ status: "success", result }); }
function walletForSecret(secret) { return new Wallet(secret.startsWith("0x") ? secret : `0x${secret}`); }
function assertReviewedAccount(actual, expected) { if (actual !== expected) throw providerError(4100, "ACCOUNT_CHANGED", "The selected account changed. Review the request again."); }
function deepFreeze(value) { for (const child of Object.values(value)) if (child && typeof child === "object") deepFreeze(child); return Object.freeze(value); }
