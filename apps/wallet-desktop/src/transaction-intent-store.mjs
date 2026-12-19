import * as filesystem from "node:fs/promises";
import {normalizePQPayTargetDATA,initialPQPayProgress,enterPQPaySubmission,capturePQPayPacket,PQ_PAY_PROGRESS_RESERVE_BYTES,pqPayQueryRequestDATA,capturePQPayQueryPacket,mergePQPayQueryPacket,PQ_PAY_QUERY_RESERVE_BYTES} from './wallet-pq-pay-progress.mjs';
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import {types as nativeTypes} from 'node:util';
import path from "node:path";
import { PrivateFilePolicy } from "./platform-private-file.mjs";
import {privateFileObservationKey} from "./private-file-observation.mjs";
const observedJournalFiles=new Set();
import {readBoundedTransactionJournal as readBoundedPrivateFile,TRANSACTION_JOURNAL_MAX_BYTES as PRIVATE_FILE_MAX_BYTES} from "./bounded-private-file-read.mjs";
import { Transaction, toQuantity } from "ethers";
import { parseFeeModel, capabilityFingerprint, capabilityError, assertCompatibleIntentCapabilities } from "./rpc-capabilities.mjs";
import { validateDurableReceipt, uint64, UINT64_MAX } from "./transaction-durability.mjs";
import { CANONICAL_RPC_URL, LEGACY_RPC_URL } from "./rpc.mjs";
import {canonicalJSON,evmAddressFromYNX} from "@ynx-chain/wallet-auth";
import {assertDesktopSignedPayStorage,parseDesktopSignedPayRecord} from "./wallet-pay-record.mjs";
import {assertDesktopPayProgress,assertDesktopPayEvidence,parseDesktopPaySettlement} from "./wallet-pay-settlement.mjs";
import {parsePQOriginalRecord,createPQOriginalRecord,PQ_ORIGINAL_RESERVE_BYTES,PQ_ORIGINAL_KINDS} from './wallet-pq-intent-record.mjs';
import {verifyPQRegisteredMemberData} from '@ynx-chain/wallet-auth/pq-registered-member';
import {preparePQTransferTransport,decodePQTransferRequest,encodePQNativeTransfer,pqPublicBindingToRegistrationKeys} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {pqTypedOriginalSummary,createPQTypedOriginalFromMember} from './wallet-pq-typed-original.mjs';
import {takeVerifiedTransferRead} from './wallet-pq-native-custody.mjs';
import {parsePQTransferV2OriginalDATA} from './wallet-pq-v2-original.mjs';
import {parsePQTypedPreparation,assertPQTypedPreparationOriginal} from './wallet-pq-typed-preparation.mjs';
import {createPQEthereumValueOriginalFromMember,parsePQEthereumValuePreparation,assertPQEthereumValuePreparationOriginal,pqEthereumOriginalFacts} from './wallet-pq-ethereum-value-original.mjs';
import {createPQAccountInitialOriginalFromMember} from './wallet-pq-account-initial-original.mjs';
import {parseSessionOriginal,SESSION_ORIGINAL_RESERVE_BYTES,sessionOriginalCause,parseSessionPairRequestDATA,parseSessionPairResponseOriginal,sessionV4ReservedBytes,readSessionCompletionOriginalDATA,parseSessionCompletionIntentDATA,parseSessionCompletionRequestDATA,copySessionCompletionMember} from './wallet-session-original.mjs';
import {parseSessionPublication,sessionPublicationIdentity} from './wallet-session-publication.mjs';
import {initialPQProgress,parsePQProgress,capturePQProgressResult,mergePQProgressResult,pqProgressCause,pqProgressCoreEqual,pqSavedCustodyResult,PQ_PROGRESS_RESPONSE_BYTES} from './wallet-pq-progress.mjs';
import {parsePQFinalityRecord,pqFinalityRecordGeneration,pqFinalityRecordsConflict} from './wallet-pq-finality-record.mjs';
import {parsePQTransferPreviewIntent,assertPQTransferIntentOriginal} from './wallet-pq-transfer-preview.mjs';
import {retainPQTypedHTTPResponse} from './wallet-pq-typed-progress.mjs';
import {readPQVerifiedFinalityTerminal,parsePQFinalityTerminalData,parsePQFinalityHistoryEntry,pqFinalityHistoryCore} from './wallet-pq-finality-terminal.mjs';

const isV4Session=row=>row?.version===2||row?.version===3;
// Reserve both the original response and one readonly recovery observation
// before dispatch. Filling the file with lost responses must not prevent the
// original query needed to recover them. No truncation or UNKNOWN eviction.
const pqCoreResponseReservedBytes=state=>(state.pqProgress??[]).filter(row=>row.version===1&&row.status==='submission-unknown'&&row.result===null).length*(PQ_PROGRESS_RESPONSE_BYTES+4096);
// A recovered V2 signature occupies its original reservation. Its marker
// stays pending to prevent replay. parseState verifies each member against
// the exact marker before a write, so debit only that record's encoded bytes
// and its separator. Other accounts and the unused reservation stay intact.
function pqPreparationReservedBytes(state){
  let total=0;
  for(const row of state.preparations??[]){
    if(!PQ_ORIGINAL_KINDS.includes(row.kind))continue;
    if(row.kind==='pq-typed-action'){total+=row.maxBytes??PRIVATE_FILE_MAX_BYTES;continue;}
    let remaining=PQ_ORIGINAL_RESERVE_BYTES;
    if(row.kind==='pq-transfer'&&row.v2Original&&state.schemaVersion===15){
      const index=state.v2Reads.findIndex(read=>v2Identity(read)===v2Identity(row));
      if(index>=0){
        const used=Buffer.byteLength(JSON.stringify(state.v2Reads[index]))+(index===0?0:1);
        remaining=Math.max(0,remaining-used);
      }
    }
    total+=remaining;
  }
  return total;
}
const pqPayReservedBytes=state=>(state.pqProgress??[]).filter(row=>row.version===2&&row.status==='submission-unknown').reduce((sum,row)=>sum+(row.result===null?PQ_PAY_PROGRESS_RESERVE_BYTES:0)+(row.queryResult==null?PQ_PAY_QUERY_RESERVE_BYTES:0),0);
const HASH = /^0x[0-9a-f]{64}$/, ACCOUNT = /^0x[0-9a-f]{40}$/;
const quantity = value => typeof value === "string" && value.length <= 128 && /^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(value);
const invalid = () => capabilityError("TRANSACTION_JOURNAL_INVALID", "The local transaction journal cannot be verified. New transactions are blocked; preserve the journal and check any known transaction hashes.");
export const ORIGINAL_OWNER_LIMIT=8;
const owners=new WeakMap();
const owner=store=>{let slots=owners.get(store);if(!slots){slots=new Map();owners.set(store,slots)}return slots};
// Snapshot identity only, never an approval or operation capability. Track
// only accounts observed by this store instance, and never transfer it to a
// new store or process.
const ownerRevisions=new WeakMap();
const ownerRevision=(store,account)=>{let versions=ownerRevisions.get(store);if(!versions){versions=new Map();ownerRevisions.set(store,versions)}if(!versions.has(account))versions.set(account,Object.freeze({}));return versions.get(account)};
const advanceOwnerRevision=(store,account)=>{const versions=ownerRevisions.get(store);if(versions?.has(account))versions.set(account,Object.freeze({}));};
// Internal progress is also part of the pending snapshot. Advance its local
// account identity at each synchronous change, including an in-flight result.
const revisionedProgress=(store,account,value)=>new Proxy(value,{set(target,key,next){const ok=Reflect.set(target,key,next);if(ok)advanceOwnerRevision(store,account);return ok;},deleteProperty(target,key){const had=Object.hasOwn(target,key),ok=Reflect.deleteProperty(target,key);if(ok&&had)advanceOwnerRevision(store,account);return ok;}});
const sessionSlots=new WeakMap();
const sessions=store=>{let slots=sessionSlots.get(store);if(!slots){slots=new Map();sessionSlots.set(store,slots);}return slots;};
const freezePublic=value=>{if(value&&typeof value==="object"){for(const child of Object.values(value))freezePublic(child);Object.freeze(value)}return value};
export function originalStorageCause(error){
  const d=error&&typeof error==='object'&&!nativeTypes.isProxy(error)?Object.getOwnPropertyDescriptor(error,'cause'):null;
  return d&&Object.hasOwn(d,'value')?d.value:error;
}
export function publicOriginalCause(error){
  if(!error)return null;
  let name='Error',code=null,message='Operation failed';
  // Original causes are retained separately by reference. Their public view
  // must not invoke accessors, proxy traps or arbitrary value coercion.
  if((typeof error==='object'||typeof error==='function')&&!nativeTypes.isProxy(error))try{
    const prototype=Object.getPrototypeOf(error);
    for(const type of [Error,TypeError,RangeError,ReferenceError,SyntaxError,URIError,EvalError])if(prototype===type.prototype){name=type.name;break;}
    const field=key=>{const d=Object.getOwnPropertyDescriptor(error,key);return d&&Object.hasOwn(d,'value')&&typeof d.value==='string'?d.value:null;};
    name=(field('name')??name).slice(0,128);code=field('code')?.slice(0,128)??null;message=(field('message')??message).slice(0,2048);
  }catch{/* Preserve the raw cause and report only bounded generic DATA. */}
  return Object.freeze({name,code,message});
}
export function originalRetention(slot){return Object.freeze({scope:"operation-memory",durable:false,originalCausePresent:slot.originalCausePresent===true||slot.originalCause!=null,storageCausePresent:slot.storageCausePresent===true||slot.storageCause!=null,originalCause:publicOriginalCause(slot.originalCause),storageCause:publicOriginalCause(slot.storageCause)})}
function validateIntent(record, legacy = false) {
  const keys = legacy ? "account,attempts,capabilities,chainId,hash,nonce,to,value" : "account,attempts,capabilities,chainId,hash,nonce,origin,raw,to,value";
  if (!record || Object.keys(record).sort().join() !== keys || typeof record.account !== "string" || !ACCOUNT.test(record.account) || typeof record.to !== "string" || !ACCOUNT.test(record.to) || record.to === record.account || typeof record.hash !== "string" || !HASH.test(record.hash) || record.chainId !== "0x1917" || !quantity(record.nonce) || !quantity(record.value) || BigInt(record.value) <= 0n || !Number.isSafeInteger(record.attempts) || record.attempts < 1) throw invalid();
  const model = parseFeeModel(record.capabilities), value = BigInt(record.value), quantum = BigInt(model.amountQuantumWei);
  if (!model.enabled || value % quantum !== 0n || value / quantum > 9223372036854775807n || uint64(record.nonce) === UINT64_MAX || capabilityFingerprint(model) !== capabilityFingerprint(record.capabilities)) throw invalid();
  if (!legacy) {
    if (![CANONICAL_RPC_URL,LEGACY_RPC_URL].includes(record.origin) || record.raw !== null && (typeof record.raw !== "string" || record.raw.length > 32_768 || !/^0x(?:[0-9a-f]{2})+$/.test(record.raw))) throw invalid();
    if (record.raw !== null) validateRawIntent(record);
  }
}
export function validateRawIntent(record) {
  try {
    const tx = Transaction.from(record.raw);
    if (!tx.isSigned() || tx.hash !== record.hash || tx.from?.toLowerCase() !== record.account || tx.to?.toLowerCase() !== record.to || tx.chainId !== 6423n || tx.type !== 0 || tx.data !== "0x" || tx.accessList !== null || toQuantity(tx.nonce) !== record.nonce || toQuantity(tx.value) !== record.value || toQuantity(tx.gasPrice) !== record.capabilities.gasPrice || tx.gasLimit < BigInt(record.capabilities.gas) || tx.gasLimit > BigInt(record.capabilities.maxGasLimit)) throw invalid();
    return tx;
  } catch { throw invalid(); }
}
function validateRejection(proof, origin) {
  if (!proof || ![CANONICAL_RPC_URL,LEGACY_RPC_URL].includes(origin) || proof.rpcCode !== -32003 || proof.rpcResponse !== true || proof.rpcHttpSuccess !== true || proof.rpcDefiniteRejection !== true || proof.rpcMethod !== "eth_sendRawTransaction" || proof.rpcOrigin !== origin || !Number.isSafeInteger(proof.rpcRequestId) || proof.outcomeUnknown === true || proof.code !== "RPC_TRANSACTION_REJECTED") throw invalid();
}
export function assertIntentReceipt(intent, receipt, capabilities = intent.capabilities) {
  try { assertCompatibleIntentCapabilities(intent.capabilities, capabilities); return validateDurableReceipt(intent, receipt, capabilities); }
  catch { throw invalid(); }
}
// Schema 15 binds the exact actor query operands to the original permission
// before entering SignOnceV2. Save moves that same binding to signed history in
// one replace. Never infer a V2 review from an older account/operation marker.
function validatedV2Marker(marker) {
  const data=parsePQTransferV2OriginalDATA(marker,marker.v2Original);
  return freezePublic({kind:'pq-transfer',account:data.intent.principal,operationId:data.operationId,intent:data.intent,v2Original:data});
}
function v2Identity(marker){return JSON.stringify([marker.account,marker.operationId])}
// A confirmed original signature after a crash is evidence only. In particular
// do not turn a possibly submitted member into a fresh 'unsubmitted' action.
function verifiedV2Read(marker,record,fromCapture=false){
  if(record?.status!==(fromCapture?'signed-unsubmitted':'signature-recovered-submission-unknown'))throw invalid();
  const row=parsePQOriginalRecord({...record,status:'signed-unsubmitted'});
  if(v2Identity(marker)!==v2Identity(row)||row.kind!=='pq-transfer')throw invalid();
  assertPQTransferIntentOriginal(marker.intent,row);
  const {intent,signingSnapshot}=marker.v2Original;
  const checked=verifyPQRegisteredMemberData(signingSnapshot,Buffer.from(row.wire,'base64url'),{
    chainId:intent.networkId,owner:intent.principal,keyVersion:intent.policyRevision,
    executionHeight:signingSnapshot.executionHeight,purpose:'TX-BATCH',
    message:encodePQNativeTransfer(JSON.parse(marker.v2Original.reviewOriginal).transfer)
  });
  if(checked.signatureVerified!==true||checked.memberCount!==1||checked.memberIndex!==0)throw invalid();
  return Object.freeze({...row,status:'signature-recovered-submission-unknown'});
}
function parseState(data) {
  if(data?.schemaVersion===15){
    if(!Array.isArray(data.preparations)||!Array.isArray(data.v2Transfers))throw invalid();
    const {v2Transfers,v2Reads,...base}=data;
    if(!Array.isArray(v2Reads)||v2Reads.length>data.preparations.length)throw invalid();
    const markers=new Map(),seen=new Set();
    try{
      const preparations=data.preparations.map((marker,index)=>{
        if(!marker||!Object.hasOwn(marker,'v2Original'))return marker;
        const checked=validatedV2Marker(marker);
        markers.set(index,checked);seen.add(v2Identity(checked));
        const {v2Original,...legacy}=checked;return legacy;
      });
      const prior=parseState({...base,schemaVersion:14,preparations});
      const signed=new Map(pqAllOriginals(prior).map(row=>[row.hash,row]));
      if(v2Transfers.length>signed.size)throw invalid();
      const retained=v2Transfers.map(entry=>{
        if(!entry||Object.keys(entry).sort().join()!=='hash,marker')throw invalid();
        const marker=validatedV2Marker(entry.marker),id=v2Identity(marker),row=signed.get(entry.hash);
        if(!row||seen.has(id)||id!==v2Identity(row)||row.kind!=='pq-transfer')throw invalid();
        assertPQTransferIntentOriginal(marker.intent,row);
        seen.add(id);
        return {hash:row.hash,marker};
      });
      const observed=new Set();
      const recovered=v2Reads.map(row=>{
        const id=v2Identity(row),marker=[...markers.values()].find(m=>v2Identity(m)===id);
        if(!marker||observed.has(id)||signed.has(row.hash))throw invalid();
        observed.add(id);
        return verifiedV2Read(marker,row);
      });
      return {...prior,schemaVersion:15,v2Transfers:retained,v2Reads:recovered,
        preparations:prior.preparations.map((marker,index)=>markers.get(index)??marker)};
    }catch{throw invalid()}
  }
  if(data?.schemaVersion===13||data?.schemaVersion===14){
    if(!Array.isArray(data.preparations))throw invalid();
    const operations=data.preparations.map(marker=>{
      if(!marker||!Object.hasOwn(marker,'operationId'))return null;
      const transfer=data.schemaVersion===14&&marker.kind==='pq-transfer';
      if(!transfer&&!['pq-revocation','pq-migration','pq-account-initial'].includes(marker.kind)||Object.keys(marker).sort().join()!==(transfer&&Object.hasOwn(marker,'intent')?'account,intent,kind,operationId':'account,kind,operationId')||typeof marker.operationId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(marker.operationId))throw invalid();
      return marker.operationId;
    });
    const prior=parseState({...data,schemaVersion:12,preparations:data.preparations.map(marker=>{if(!marker||!Object.hasOwn(marker,'operationId'))return marker;const {operationId,...legacy}=marker;return legacy;})});
    if(prior.preparations.some((marker,index)=>marker.kind==='pq-transfer'&&marker.intent&&operations[index]!==null&&marker.intent.id!==operations[index]))throw invalid();
    return {...prior,schemaVersion:data.schemaVersion,preparations:prior.preparations.map((marker,index)=>operations[index]===null?marker:{...marker,operationId:operations[index]})};
  }
  if(data?.schemaVersion===12){
    if(!Array.isArray(data.preparations))throw invalid();
    const preparations=data.preparations.map(marker=>{
      if(!marker||!Object.hasOwn(marker,'intent'))return marker;
      const typed=marker.kind==='pq-typed-action';
      if(!['pq-transfer','pq-ethereum-value','pq-typed-action'].includes(marker.kind)||Object.keys(marker).sort().join()!==(typed?'account,intent,kind,maxBytes':'account,intent,kind'))throw invalid();
      try{return {...marker,intent:typed?parsePQTypedPreparation(marker.intent,marker.account):marker.kind==='pq-transfer'?parsePQTransferPreviewIntent(marker.intent,marker.account):parsePQEthereumValuePreparation(marker.intent,marker.account)}}catch{throw invalid()}
    });
    // Reuse every original schema11 journal/history/UNKNOWN check. Old markers
    // remain old markers; no missing review is synthesized during readback.
    const prior=parseState({...data,schemaVersion:11,preparations:preparations.map(marker=>{if(!marker||!Object.hasOwn(marker,'intent'))return marker;const {intent,...legacy}=marker;return legacy;})});
    return {...prior,schemaVersion:12,preparations};
  }
  if (!data || ![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].includes(data.schemaVersion)) throw invalid();
  const legacy = data.schemaVersion === 1;
  const signed = data.schemaVersion >= 3;
  if (Object.keys(data).sort().join() !== (legacy ? "records,rejections,schemaVersion" : data.schemaVersion===11 ? "payHistory,payProgress,pqFinalityObservations,pqHistory,pqOriginals,pqProgress,preparations,records,rejections,resolutions,schemaVersion,sessionOriginals,sessionPublications,signedPayments" : data.schemaVersion===10 ? "payHistory,payProgress,pqFinalityObservations,pqOriginals,pqProgress,preparations,records,rejections,resolutions,schemaVersion,sessionOriginals,sessionPublications,signedPayments" : data.schemaVersion===9 ? "payHistory,payProgress,pqOriginals,pqProgress,preparations,records,rejections,resolutions,schemaVersion,sessionOriginals,sessionPublications,signedPayments" : data.schemaVersion===8 ? "payHistory,payProgress,pqOriginals,preparations,records,rejections,resolutions,schemaVersion,sessionOriginals,sessionPublications,signedPayments" : data.schemaVersion===7 ? "payHistory,payProgress,pqOriginals,preparations,records,rejections,resolutions,schemaVersion,sessionOriginals,signedPayments" : data.schemaVersion===6 ? "payHistory,payProgress,pqOriginals,preparations,records,rejections,resolutions,schemaVersion,signedPayments" : data.schemaVersion===5 ? "payHistory,payProgress,preparations,records,rejections,resolutions,schemaVersion,signedPayments" : data.schemaVersion===4 ? "payHistory,payProgress,records,rejections,resolutions,schemaVersion,signedPayments" : signed ? "records,rejections,resolutions,schemaVersion,signedPayments" : "records,rejections,resolutions,schemaVersion") || !Array.isArray(data.records) || !Array.isArray(data.rejections) || data.records.length > 1024 || data.rejections.length > 1024 || !legacy && (!Array.isArray(data.resolutions) || data.resolutions.length > 1024)) throw invalid();
  if(data.schemaVersion>=5){
    if(!Array.isArray(data.preparations)||data.preparations.length>ORIGINAL_OWNER_LIMIT||new Set(data.preparations.map(x=>x.account)).size!==data.preparations.length)throw invalid();
    for(const marker of data.preparations){
      const typed=marker?.kind==='pq-typed-action',budget=typed&&Object.hasOwn(marker,'maxBytes');
      if(!marker||Object.keys(marker).sort().join()!==(budget?'account,kind,maxBytes':'account,kind')||!ACCOUNT.test(marker.account??'')||!['native','pay',...(data.schemaVersion>=6?PQ_ORIGINAL_KINDS:[])].includes(marker.kind)||budget&&(!Number.isSafeInteger(marker.maxBytes)||marker.maxBytes<PQ_ORIGINAL_RESERVE_BYTES||marker.maxBytes>PRIVATE_FILE_MAX_BYTES))throw invalid();
    }
  }
  if(signed){
    if(!Array.isArray(data.signedPayments)||data.signedPayments.length>1024)throw invalid();
    try{data.signedPayments.forEach(assertDesktopSignedPayStorage)}catch{throw invalid()}
    if(new Set(data.signedPayments.map(record=>record.account)).size!==data.signedPayments.length||new Set(data.signedPayments.map(record=>record.transfer.hash)).size!==data.signedPayments.length||data.signedPayments.some(record=>data.records.some(entry=>entry.account===evmAddressFromYNX(record.account))))throw invalid();
  }
  if(data.schemaVersion>=4){
    if(!Array.isArray(data.payProgress)||!Array.isArray(data.payHistory)||data.payProgress.length!==data.signedPayments.length||data.payHistory.length>1024)throw invalid();
    try{[...data.payProgress,...data.payHistory].forEach(assertDesktopPayProgress)}catch{throw invalid()}
    if(new Set(data.payProgress.map(entry=>entry.record.transfer.hash)).size!==data.payProgress.length||
      data.payProgress.some(entry=>!data.signedPayments.some(record=>canonicalJSON(record)===canonicalJSON(entry.record)))||
      data.payHistory.some(entry=>!entry.evidence||!entry.settlement)||
      new Set([...data.payProgress,...data.payHistory].map(entry=>entry.record.transfer.hash)).size!==data.payProgress.length+data.payHistory.length||
      new Set([...data.payProgress,...data.payHistory].map(entry=>canonicalJSON([entry.record.account,entry.record.invoice.id]))).size!==data.payProgress.length+data.payHistory.length)throw invalid();
  }
  data.records.forEach(record => validateIntent(record, legacy));
  if(data.schemaVersion>=6){
    if(!Array.isArray(data.pqOriginals)||data.pqOriginals.length>ORIGINAL_OWNER_LIMIT)throw invalid();
    try{data.pqOriginals.forEach(parsePQOriginalRecord);}catch{throw invalid();}
    if(new Set(data.pqOriginals.map(r=>r.account)).size!==data.pqOriginals.length||new Set(data.pqOriginals.map(r=>r.hash)).size!==data.pqOriginals.length||data.pqOriginals.some(r=>data.records.some(x=>x.account===r.account)||data.signedPayments.some(x=>evmAddressFromYNX(x.account)===r.account)||data.preparations.some(x=>x.account===r.account)))throw invalid();
  }
  if(data.schemaVersion>=7){
    if(!Array.isArray(data.sessionOriginals)||data.sessionOriginals.length>ORIGINAL_OWNER_LIMIT)throw invalid();
    try{data.sessionOriginals.forEach(parseSessionOriginal);}catch{throw invalid();}
    if(new Set(data.sessionOriginals.map(row=>row.account+':'+row.requestDigest)).size!==data.sessionOriginals.length)throw invalid();
  }
  if(data.schemaVersion>=8){
    if(!Array.isArray(data.sessionPublications)||data.sessionPublications.length>ORIGINAL_OWNER_LIMIT||new Set(data.sessionPublications.map(row=>row.account+':'+row.requestDigest)).size!==data.sessionPublications.length)throw invalid();
    try{for(const row of data.sessionPublications){const original=data.sessionOriginals.find(r=>r.account===row.account&&r.requestDigest===row.requestDigest);parseSessionPublication(row,original);}}catch{throw invalid();}
  }
  if(data.schemaVersion>=9){
    if(!Array.isArray(data.pqProgress)||data.pqProgress.length>ORIGINAL_OWNER_LIMIT||new Set(data.pqProgress.map(row=>row.account+':'+row.hash)).size!==data.pqProgress.length)throw invalid();
    try{for(const row of data.pqProgress){const original=data.pqOriginals.find(r=>r.account===row.account&&r.hash===row.hash);parsePQProgress(row,original);}}catch{throw invalid();}
  }
  if(data.schemaVersion===11){
    if(!Array.isArray(data.pqHistory)||data.pqHistory.length>64)throw invalid();
    try{data.pqHistory.forEach(parsePQFinalityHistoryEntry);}catch{throw invalid();}
    if(new Set(data.pqHistory.map(x=>x.original.hash)).size!==data.pqHistory.length||data.pqHistory.some(x=>data.pqOriginals.some(o=>o.hash===x.original.hash)))throw invalid();
  }
  if(data.schemaVersion>=10){
    if(!Array.isArray(data.pqFinalityObservations)||data.pqFinalityObservations.length>64)throw invalid();
    try{for(const row of data.pqFinalityObservations)parsePQFinalityRecord(row,data.pqOriginals.find(r=>r.account===row.account&&r.hash===row.hash)??data.pqHistory?.find(h=>h.original.account===row.account&&h.original.hash===row.hash)?.original);if(new Set(data.pqFinalityObservations.map(pqFinalityRecordGeneration)).size!==data.pqFinalityObservations.length||data.pqFinalityObservations.some((r,i)=>data.pqFinalityObservations.slice(0,i).some(p=>pqFinalityRecordsConflict(p,r)))||data.pqHistory?.some(h=>!data.pqFinalityObservations.some(r=>canonicalJSON(r)===canonicalJSON(h.finality.record))))throw invalid();}catch{throw invalid();}
  }
  for (const entry of data.rejections) { if (!entry || Object.keys(entry).sort().join() !== "intent,proof") throw invalid(); validateIntent(entry.intent, legacy); validateRejection(entry.proof, legacy ? entry.proof?.rpcOrigin : entry.intent.origin); if (entry.intent.attempts !== 1) throw invalid(); }
  if (new Set(data.records.map(record => record.hash)).size !== data.records.length || new Set(data.records.map(record => record.account)).size !== data.records.length) throw invalid();
  if (legacy) {
    // V1 has no signed bytes or durable receipt evidence. Keep pending records as
    // unresolved, and never synthesize a signature or a terminal confirmation.
    const upgrade = (record, origin = CANONICAL_RPC_URL) => ({ ...record, origin, raw: null });
    return { schemaVersion: 2, records: data.records.map(record => upgrade(record)), rejections: data.rejections.map(entry => ({ intent: upgrade(entry.intent, entry.proof.rpcOrigin), proof: entry.proof })), resolutions: [] };
  }
  for (const entry of data.resolutions) {
    if (!entry || Object.keys(entry).sort().join() !== "capabilities,intent,receipt") throw invalid();
    validateIntent(entry.intent); const model = parseFeeModel(entry.capabilities);
    if (capabilityFingerprint(model) !== capabilityFingerprint(entry.capabilities)) throw invalid();
    assertIntentReceipt(entry.intent, entry.receipt, model);
  }
  if (new Set(data.resolutions.map(entry => entry.intent.hash)).size !== data.resolutions.length || data.records.some(record => data.resolutions.some(entry => entry.intent.hash === record.hash))) throw invalid();
  return data;
}
const empty = () => ({ schemaVersion: 2, records: [], rejections: [], resolutions: [] });
const payEntry=(record,broadcastAttempted=true)=>({version:1,record,broadcastAttempted,evidence:null,settlementAttempted:false,settlement:null,consensusFinality:false});
// Earlier schemas cannot prove that an outward effect did NOT start. Migration
// conservatively fences a second POST, and never happens on a read alone.
const paySuccessor=state=>state.schemaVersion>=4?state:{...state,schemaVersion:4,signedPayments:state.signedPayments??[],payProgress:(state.signedPayments??[]).map(record=>payEntry(record)),payHistory:[]};
const pqProgressSuccessor=state=>({...paySuccessor(state),schemaVersion:Math.max(9,state.schemaVersion),pqOriginals:state.pqOriginals??[],preparations:state.preparations??[],sessionOriginals:state.sessionOriginals??[],sessionPublications:state.sessionPublications??[],pqProgress:state.pqProgress??[]});
const pqHistoryEntry=(state,account,hash)=>state.pqHistory?.find(h=>h.original.account===account&&h.original.hash===hash);
const pqAllOriginals=state=>[...(state.pqOriginals??[]),...(state.pqHistory??[]).map(h=>h.original)];
const pqHistoryProgress=(h,confirmed)=>Object.freeze({account:h.original.account,hash:h.original.hash,kind:h.original.kind,status:confirmed?h.finality.status:'finality-save-unknown',storageConfirmed:confirmed,metadataConfirmed:confirmed,localResultHeld:!confirmed,firstCause:h.progress?.firstCause??null,storageCause:h.storageCause??h.finality.record.storageCause??h.progress?.storageCause??null,retryAuthorized:false,clearsOriginal:false,consensusFinality:confirmed});
const pqTerminalStorageCause=error=>{const d=error&&typeof error==='object'&&!nativeTypes.isProxy(error)?Object.getOwnPropertyDescriptor(error,'cause'):null;const value=d&&Object.hasOwn(d,'value')?d.value:error;return pqProgressCause(value&&typeof value==='object'&&nativeTypes.isProxy(value)?{}:value);};

export class FileTransactionIntentStore {
  #observationKey;
  #mutations = Promise.resolve();
  #sessionPublicationResults = new Map();
  #sessionCompletionSlots = new Map();
  #pqProgressResults = new Map();
  #pqFinalityResults = new Map();
  #pqTerminalResults = new Map();
  #pqClosing = false;
  #transferCustody = new WeakSet();
  constructor({ filePath, io = filesystem, filePolicy = new PrivateFilePolicy({ io }), finalityProtection = null }) { if (!path.isAbsolute(filePath ?? "")) throw new Error("Transaction journal requires an absolute path"); try{this.#observationKey=privateFileObservationKey(filePath)}catch{throw invalid()} this.filePath = filePath; this.io = io; this.filePolicy = filePolicy; this.finalityProtection=finalityProtection; }
  #assertPQTerminalStored(account){for(const slot of this.#pqTerminalResults.values())if(slot.original.account===account&&!slot.stored)throw capabilityError('PQ_FINALITY_TERMINAL_SAVE_UNCONFIRMED','Preserve the verified result; reconcile its original local save before another transaction.');}
  #completionSlot(token){const slot=[...this.#sessionCompletionSlots.values()].find(s=>s.token===token);if(!slot)throw capabilityError('SESSION_COMPLETION_LIVE_OWNER_REQUIRED','Cold completion originals are query-only.');return slot;}
  #completionStorageFailure(slot,error){
    slot.storageConfirmed=false;
    if(!slot.storagePresent){const d=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'cause'):null;slot.storagePresent=true;slot.storageRaw=d&&Object.hasOwn(d,'value')?d.value:error;}
    if(slot.record?.completionSubmission.storageCause===null)slot.record=parseSessionOriginal({...slot.record,completionSubmission:{...slot.record.completionSubmission,storageCause:sessionOriginalCause(slot.storageRaw)}});
  }
  #completionMerged(slot,prior){
    if(!slot.intentAttempted||!slot.record||!prior)throw invalid();
    const {completionSubmission:actual,...base}=prior;
    if(canonicalJSON({...base,version:2})!==slot.pairOriginal||![2,3].includes(prior.version))throw capabilityError('SESSION_COMPLETION_ORIGINAL_CONFLICT','Preserve the original completion and its unchanged pair.');
    const held=slot.record.completionSubmission,c=prior.version===3?actual:{...held,originalBody:null,memberOriginal:null,entered:false,responseOriginal:null,firstCause:null,storageCause:null,cleanupCause:null,cleanupComplete:false};
    for(const k of ['operationId','requestDigest','approvalDigest','challengeOriginal'])if(c?.[k]!==held[k])throw invalid();
    if(c.cleanupComplete&&slot.cleanupComplete!==true)throw invalid();
    if(slot.memberCaptured&&!slot.member)throw invalid();
    if(c.originalBody!==null&&c.originalBody!==slot.entryBody||c.responseOriginal!==null&&(!slot.responseCaptured||c.responseOriginal!==slot.rawResponse))throw invalid();
    const member=slot.member?.toString('base64url')??null;
    if(c.memberOriginal!==null&&c.memberOriginal!==member)throw invalid();
    const body=slot.entryBody??null;
    const cause=(key,present,raw)=>{
      const expected=present?sessionOriginalCause(raw):held[key];
      if(c[key]!==null&&canonicalJSON(c[key])!==canonicalJSON(expected))throw invalid();
      return c[key]??expected;
    };
    return parseSessionOriginal({...prior,version:3,completionSubmission:{...c,originalBody:body,memberOriginal:body===null?member:null,entered:body!==null,
      responseOriginal:slot.responseCaptured?slot.rawResponse:null,firstCause:cause('firstCause',slot.firstPresent,slot.first),
      storageCause:cause('storageCause',slot.storagePresent,slot.storageRaw),cleanupCause:cause('cleanupCause',slot.cleanupPresent,slot.cleanup),cleanupComplete:c.cleanupComplete||slot.cleanupComplete===true}});
  }
  #completionMatches(slot,actual){
    try{return actual?.version===3&&canonicalJSON(this.#completionMerged(slot,actual))===canonicalJSON(actual);}catch{return false;}
  }
  #completionConfirmed(slot,record){
    slot.storageConfirmed=this.#completionMatches(slot,record);if(slot.storageConfirmed)slot.record=record;
  }
  readSessionCompletionStorageDATA(token){
    const slot=this.#completionSlot(token),available=slot.intentAttempted===true&&!!slot.record;
    return Object.freeze({localSaveAvailable:available,localSaveRequired:available&&slot.storageConfirmed!==true,
      storageConfirmed:available&&slot.storageConfirmed===true,queryOnly:true,canRetry:false,registered:false,newSession:false});
  }
  /** Same held token, DATA custody only. Reconcile the original phase even if
   * its first write never replaced the file. This cannot set intentReady or
   * return an HTTP capability, and never reopens Native or a signer. */
  saveSessionCompletionOriginal(token){
    const slot=this.#completionSlot(token);slot.storageOnly=true;
    return this.#mutate(async()=>{try{
      const state=await this.#read(),prior=state.sessionOriginals?.find(r=>r.account===slot.account&&r.requestDigest===slot.digest);
      const record=this.#completionMerged(slot,prior);
      if(canonicalJSON(record)!==canonicalJSON(prior))await this.#write({...state,sessionOriginals:state.sessionOriginals.map(r=>r===prior?record:r)});
      const saved=(await this.#read()).sessionOriginals?.find(r=>r.account===slot.account&&r.requestDigest===slot.digest);
      if(!this.#completionMatches(slot,saved))throw invalid();this.#completionConfirmed(slot,saved);
      slot.memberSaved=slot.memberCaptured===true;slot.responseSaved=slot.responseCaptured===true;
      return Object.freeze({stored:true,queryOnly:true,canRetry:false,registered:false,connected:false,newSession:false});
    }catch(e){this.#completionStorageFailure(slot,e);throw e;}});
  }
  /** Explicit new completion confirmation selects a fresh Native phase. This
   * only reserves DATA custody before proof production. It gives no HTTP entry:
   * that additionally requires the SAME SDK opaque packet's complete body. */
  reserveSessionCompletionIntent(account,digest,intent,guard){
    const key=account+':'+digest;
    if(!ACCOUNT.test(account??'')||typeof digest!=='string'||typeof guard!=='function'||this.#pqClosing||this.#sessionCompletionSlots.has(key)||this.#sessionCompletionSlots.size>=ORIGINAL_OWNER_LIMIT)throw capabilityError('SESSION_COMPLETION_QUERY_ORIGINAL_ONLY','Preserve the original completion; no new proof or submission is permitted.');
    const token=Object.freeze(Object.create(null)),slot={token,account,digest,intent,firstPresent:false,cleanupPresent:false};this.#sessionCompletionSlots.set(key,slot);
    const check=()=>{if(this.#pqClosing)throw capabilityError('SESSION_PAIR_CLOSING','Wallet is closing.');guard();};
    const ready=this.#mutate(async()=>{try{
      check();const state=await this.#read();check();const prior=state.sessionOriginals?.find(r=>r.account===account&&r.requestDigest===digest);
      if(!prior||prior.version!==2||!prior.cleanupComplete||prior.cleanupCause)throw capabilityError('SESSION_COMPLETION_QUERY_ORIGINAL_ONLY','Only the saved original pair with completed cleanup may select a new phase.');
      const d=parseSessionCompletionIntentDATA(intent,prior);
      slot.pairOriginal=canonicalJSON(prior);
      slot.record=parseSessionOriginal({...prior,version:3,completionSubmission:{operationId:d.operationId,requestDigest:d.requestDigest,approvalDigest:d.approvalDigest,challengeOriginal:d.challengeOriginal,
        originalBody:null,memberOriginal:null,entered:false,responseOriginal:null,firstCause:null,storageCause:null,cleanupCause:null,cleanupComplete:false}});
      slot.intentAttempted=true;slot.storageConfirmed=false;check();await this.#write({...state,sessionOriginals:state.sessionOriginals.map(r=>r===prior?slot.record:r)});check();
      const saved=(await this.#read()).sessionOriginals?.find(r=>r.account===account&&r.requestDigest===digest);check();
      if(canonicalJSON(saved?.completionSubmission)!==canonicalJSON(slot.record.completionSubmission))throw invalid();slot.intentReady=true;this.#completionConfirmed(slot,saved);
      return Object.freeze({stored:true,queryOnly:true});
    }catch(e){this.#completionStorageFailure(slot,e);throw e;}});void ready.catch(()=>{});
    return Object.freeze({token,ready});
  }
  captureSessionCompletionMember(token,value){
    const slot=this.#completionSlot(token);if(slot.storageOnly||!slot.intentReady||slot.memberCaptured)throw capabilityError('SESSION_COMPLETION_MEMBER_ALREADY_CAPTURED','Preserve the same original Native member.');
    slot.storageConfirmed=false;slot.memberCaptured=true;slot.rawMember=value;slot.member=copySessionCompletionMember(value);
  }
  saveSessionCompletionMember(token){
    const slot=this.#completionSlot(token);if(!slot.memberCaptured||!slot.member)throw invalid();
    return this.#mutate(async()=>{try{
      const state=await this.#read(),prior=state.sessionOriginals?.find(r=>r.account===slot.account&&r.requestDigest===slot.digest),held=slot.record.completionSubmission,c=prior?.completionSubmission;
      if(prior?.version!==3||!c||c.operationId!==held.operationId||c.challengeOriginal!==held.challengeOriginal||c.originalBody!==null)throw invalid();
      const member=slot.member.toString('base64url');if(c.memberOriginal!==null&&c.memberOriginal!==member)throw invalid();
      const record=parseSessionOriginal({...prior,completionSubmission:{...c,memberOriginal:member,storageCause:c.storageCause??held.storageCause}});
      await this.#write({...state,sessionOriginals:state.sessionOriginals.map(r=>r===prior?record:r)});this.#completionConfirmed(slot,record);slot.memberSaved=true;return Object.freeze({stored:true,queryOnly:true});
    }catch(e){this.#completionStorageFailure(slot,e);throw e;}});
  }
  beginSessionCompletionSubmission(token,requestDATA,guard){
    const slot=this.#completionSlot(token);if(slot.storageOnly||!slot.intentReady||!slot.memberSaved||typeof guard!=='function')throw capabilityError('SESSION_COMPLETION_LIVE_OWNER_REQUIRED','Original Native proof custody and the live completion confirmation are required.');
    const d=parseSessionCompletionRequestDATA(requestDATA,slot.record);
    if(!slot.member.equals(d.memberOriginal))throw invalid();
    const check=()=>{if(this.#pqClosing)throw capabilityError('SESSION_PAIR_CLOSING','Wallet is closing.');guard();};
    return this.#mutate(async()=>{try{
      check();const state=await this.#read();check();const prior=state.sessionOriginals?.find(r=>r.account===slot.account&&r.requestDigest===slot.digest),c=prior?.completionSubmission;
      if(prior?.version!==3||c?.operationId!==d.operationId||c.challengeOriginal!==d.challengeOriginal||prior.approval.original!==slot.record.approval.original)throw invalid();
      if(c.entered){if(c.originalBody!==d.originalBody)throw invalid();return Object.freeze({created:false,queryOnly:true,operationId:d.operationId});}
      if(slot.beginAttempted)throw capabilityError('SESSION_COMPLETION_QUERY_ORIGINAL_ONLY','Original completion entry is unconfirmed; query only.');
      // The complete canonical body retains this EXACT member and approval.
      // Avoid a duplicate member copy in the 1MiB journal; never change bytes.
      const record=parseSessionOriginal({...prior,completionSubmission:{...c,originalBody:d.originalBody,memberOriginal:null,entered:true}});
      check();slot.storageConfirmed=false;slot.beginAttempted=true;slot.entryBody=d.originalBody;slot.record=record;
      await this.#write({...state,sessionOriginals:state.sessionOriginals.map(r=>r===prior?record:r)});check();
      const saved=(await this.#read()).sessionOriginals?.find(r=>r.account===slot.account&&r.requestDigest===slot.digest);check();
      if(saved?.completionSubmission.originalBody!==d.originalBody||!saved.completionSubmission.entered)throw invalid();slot.entryAcknowledged=true;this.#completionConfirmed(slot,saved);
      return Object.freeze({created:true,queryOnly:false,operationId:d.operationId});
    }catch(e){this.#completionStorageFailure(slot,e);throw e;}});
  }
  captureSessionCompletionResponse(token,raw){
    const slot=this.#completionSlot(token);if(!slot.beginAttempted||slot.responseCaptured)throw capabilityError('SESSION_COMPLETION_RESPONSE_ALREADY_CAPTURED','Keep the first original completion response.');
    slot.storageConfirmed=false;slot.responseCaptured=true;slot.rawResponse=raw;
  }
  saveSessionCompletionEntry(token){
    const slot=this.#completionSlot(token);if(!slot.beginAttempted||!slot.entryBody)throw invalid();
    return this.#mutate(async()=>{try{
      const state=await this.#read(),prior=state.sessionOriginals?.find(r=>r.account===slot.account&&r.requestDigest===slot.digest),held=slot.record.completionSubmission,c=prior?.completionSubmission;
      if(prior?.version!==3||c?.operationId!==held.operationId||c.originalBody!==null&&c.originalBody!==slot.entryBody)throw invalid();
      const record=parseSessionOriginal({...prior,completionSubmission:{...c,originalBody:slot.entryBody,memberOriginal:null,entered:true,storageCause:c.storageCause??held.storageCause}});
      await this.#write({...state,sessionOriginals:state.sessionOriginals.map(r=>r===prior?record:r)});this.#completionConfirmed(slot,record);return Object.freeze({stored:true,queryOnly:true,canRetry:false});
    }catch(e){this.#completionStorageFailure(slot,e);throw e;}});
  }
  saveSessionCompletionResponse(token){
    const slot=this.#completionSlot(token);if(!slot.responseCaptured)throw invalid();
    return this.#mutate(async()=>{try{
      const state=await this.#read(),prior=state.sessionOriginals?.find(r=>r.account===slot.account&&r.requestDigest===slot.digest),c=prior?.completionSubmission;
      if(prior?.version!==3||!c?.entered||c.operationId!==slot.record.completionSubmission.operationId||c.originalBody!==slot.entryBody||c.responseOriginal!==null&&c.responseOriginal!==slot.rawResponse)throw invalid();
      const record=parseSessionOriginal({...prior,completionSubmission:{...c,responseOriginal:slot.rawResponse,storageCause:c.storageCause??slot.record.completionSubmission.storageCause}});
      await this.#write({...state,sessionOriginals:state.sessionOriginals.map(r=>r===prior?record:r)});this.#completionConfirmed(slot,record);slot.responseSaved=true;
      return Object.freeze({stored:true,queryOnly:true,registered:false,newSession:false});
    }catch(e){this.#completionStorageFailure(slot,e);throw e;}});
  }
  async recordSessionCompletionFailure(token,{firstPresent=false,first,cleanupPresent=false,cleanup,cleanupComplete=false}={}){
    const slot=this.#completionSlot(token);
    if(firstPresent&&!slot.firstPresent){slot.firstPresent=true;slot.first=first;}
    if(cleanupPresent&&!slot.cleanupPresent){slot.cleanupPresent=true;slot.cleanup=cleanup;}
    slot.cleanupComplete=slot.cleanupComplete===true||cleanupComplete;slot.storageConfirmed=false;
    return this.#mutate(async()=>{try{
      const state=await this.#read(),prior=state.sessionOriginals?.find(r=>r.account===slot.account&&r.requestDigest===slot.digest),c=prior?.completionSubmission,held=slot.record?.completionSubmission;
      if(prior?.version!==3||!c||c.operationId!==held?.operationId)throw invalid();
      const record=parseSessionOriginal({...prior,completionSubmission:{...c,firstCause:c.firstCause??(slot.firstPresent?sessionOriginalCause(slot.first):null),
        storageCause:c.storageCause??held.storageCause,cleanupCause:c.cleanupCause??(slot.cleanupPresent?sessionOriginalCause(slot.cleanup):null),cleanupComplete:c.cleanupComplete||slot.cleanupComplete===true}});
      await this.#write({...state,sessionOriginals:state.sessionOriginals.map(r=>r===prior?record:r)});this.#completionConfirmed(slot,record);
    }catch(e){this.#completionStorageFailure(slot,e);throw e;}});
  }
  async readSessionCompletionSubmission(account,digest,guard){
    const row=await this.readSessionOriginal(account,digest,guard);if(row?.version!==3)return null;
    const c=row.completionSubmission;return Object.freeze({operationId:c.operationId,pairOperationId:row.operationId,requestDigest:row.requestDigest,completionSubmission:c,
      status:c.originalBody===null?'completion-proof-unknown':c.responseOriginal===null?'completion-entry-unknown':'completion-response-retained',queryOnly:true,canRetry:false,registered:false,newSession:false});
  }
  retainedSessionCompletionResults(token){
    const slot=this.#completionSlot(token);return Object.freeze({memberCaptured:slot.memberCaptured===true,memberOriginal:slot.rawMember,
      responseCaptured:slot.responseCaptured===true,responseOriginal:slot.rawResponse,queryOnly:true,registered:false});
  }
  async sessionOriginalStatus(account,digest){
    if(!ACCOUNT.test(account??'')||typeof digest!=='string')throw invalid();
    const slot=sessions(this).get(account+':'+digest);let actual;
    try{actual=(await this.#read()).sessionOriginals?.find(row=>row.account===account&&row.requestDigest===digest);}
    catch{return Object.freeze({status:'storage-unknown',signed:slot?.captured===true,storageConfirmed:false,cleanupComplete:false,deliveryAttempted:null,requestId:slot?.record.requestId??null});}
    if(!actual&&!slot)return null;
    return Object.freeze({status:actual?.approval?'signed-retained':slot?.captured?'signed-save-unknown':'signing-unknown',signed:Boolean(actual?.approval||slot?.captured),storageConfirmed:Boolean(actual?.approval&&(!slot?.record.approval||canonicalJSON(slot.record.approval)===canonicalJSON(actual.approval))),cleanupComplete:actual?.cleanupComplete===true,deliveryAttempted:actual?.deliveryAttempted??false,requestId:actual?.requestId??slot.record.requestId});
  }
  async sessionRecoverySummaries(account,guard){
    if(!ACCOUNT.test(account??'')||typeof guard!=='function')throw invalid();
    guard();const state=await this.#read();guard();
    return Object.freeze((state.sessionOriginals??[]).filter(row=>row.account===account).map(row=>Object.freeze({requestDigest:row.requestDigest,requestId:row.requestId,productId:row.request.productId,createdAt:row.createdAt,expiresAt:row.request.expiresAt,signed:row.approval!==null,deliveryAttempted:row.deliveryAttempted,publicationStatus:state.sessionPublications?.find(p=>p.account===account&&p.requestDigest===row.requestDigest)?.status??'not-published',...(isV4Session(row)?{version:row.version,operationId:row.operationId,queryOnly:true,canRetry:false,pairStatus:row.pairSubmission?row.pairSubmission.responseOriginal===null?'entry-retained':'response-retained':'not-entered',recordVersion:row.version,originalOperationId:row.operationId,pairEntered:row.pairSubmission?.entered===true,originalResponseRetained:row.pairSubmission?.responseOriginal!=null,registered:false,newSession:false,...(row.version===3?{completionOriginalPresent:true,completionEntered:row.completionSubmission.entered,completionResponseRetained:row.completionSubmission.responseOriginal!==null}:{})}:{})})));
  }
  async readSessionOriginal(account,digest,guard){
    if(!ACCOUNT.test(account??'')||typeof digest!=='string'||typeof guard!=='function')throw invalid();guard();
    const state=await this.#read();guard();const actual=state.sessionOriginals?.find(row=>row.account===account&&row.requestDigest===digest),slot=sessions(this).get(account+':'+digest);
    if(slot?.record.approval&&(!actual?.approval||canonicalJSON(slot.record.approval)!==canonicalJSON(actual.approval)))throw capabilityError('SESSION_ORIGINAL_SAVE_UNKNOWN','The signed original remains in custody; readback did not prove its durable save. Do not sign again.');
    if(slot&&!actual)throw capabilityError('SESSION_ORIGINAL_SAVE_UNKNOWN','The original reservation is unresolved. Do not sign again.');
    if(isV4Session(slot?.record)&&actual&&(!isV4Session(actual)||actual.operationId!==slot.record.operationId||actual.registrationOriginal!==slot.record.registrationOriginal||actual.requestId!==slot.record.requestId||
       slot.pairBeginAttempted&&actual.pairSubmission&&actual.pairSubmission.originalBody!==slot.record.pairSubmission?.originalBody))throw capabilityError('SESSION_PAIR_ORIGINAL_CONFLICT','Readback does not match the retained original pair.');
    return actual?parseSessionOriginal(actual):null;
  }
  async reserveSessionOriginal(input,guard){
    const record=parseSessionOriginal(input),key=record.account+':'+record.requestDigest;
    if(isV4Session(record)&&this.#pqClosing)throw capabilityError('SESSION_PAIR_CLOSING','No new V4 signing entry may start while closing.');
    if(record.approval!==null||isV4Session(record)&&record.pairSubmission!==null||record.deliveryAttempted||record.cleanupComplete||record.firstCause!==null||record.storageCause!==null||record.cleanupCause!==null||typeof guard!=='function'||sessions(this).has(key)||sessions(this).size>=ORIGINAL_OWNER_LIMIT)throw invalid();
    const check=()=>{if(isV4Session(record)&&this.#pqClosing)throw capabilityError('SESSION_PAIR_CLOSING','No new V4 signing entry may start while closing.');guard();};
    const token=Object.freeze(Object.create(null)),slot={token,record,captured:false,saveAttempted:false,firstRawPresent:false,cleanupRawPresent:false};sessions(this).set(key,slot);
    await this.#mutate(async()=>{
      check();const state=paySuccessor(await this.#read());check();
      if(state.sessionOriginals?.some(row=>row.account===record.account&&row.requestDigest===record.requestDigest)||(state.sessionOriginals?.length??0)>=ORIGINAL_OWNER_LIMIT||Buffer.byteLength(canonicalJSON(state))+SESSION_ORIGINAL_RESERVE_BYTES*(1+(state.sessionOriginals??[]).filter(row=>!row.approval).length)>PRIVATE_FILE_MAX_BYTES)throw invalid();
      const next={...state,schemaVersion:Math.max(7,state.schemaVersion),pqOriginals:state.pqOriginals??[],preparations:state.preparations??[],sessionOriginals:[...(state.sessionOriginals??[]),record]};
      check();await this.#write(next);check();
    });return token;
  }
  async readSessionPublication(account,digest,guard){
    guard();const state=await this.#read();guard();
    const original=state.sessionOriginals?.find(r=>r.account===account&&r.requestDigest===digest),row=state.sessionPublications?.find(r=>r.account===account&&r.requestDigest===digest);
    return row?parseSessionPublication(row,original):null;
  }
  async beginSessionPublication(account,digest,guard){
    return this.#mutate(async()=>{
      guard();const state=await this.#read();guard();const original=state.sessionOriginals?.find(r=>r.account===account&&r.requestDigest===digest);
      const prior=state.sessionPublications?.find(r=>r.account===account&&r.requestDigest===digest);
      if(prior)return Object.freeze({created:false,publication:parseSessionPublication(prior,original)});
      const publication=parseSessionPublication({version:1,...sessionPublicationIdentity(original),status:'publish-unknown',result:null},original);
      const next={...state,schemaVersion:Math.max(8,state.schemaVersion),sessionPublications:[...(state.sessionPublications??[]),publication]};
      guard();await this.#write(next);guard();return Object.freeze({created:true,publication});
    });
  }
  async saveSessionPublicationResult(account,digest,result){
    const key=account+':'+digest;
    if(!ACCOUNT.test(account??'')||typeof digest!=='string'||!this.#sessionPublicationResults.has(key)&&this.#sessionPublicationResults.size>=ORIGINAL_OWNER_LIMIT)throw invalid();
    // Capture before parsing, queued IO, or any late lifecycle fence. This is
    // main-only custody, never a renderer receipt or permission to publish.
    const retained=this.#sessionPublicationResults.get(key);
    this.#sessionPublicationResults.set(key,retained?{...retained,lateRawResult:result}:{rawResult:result});
    // Storage-only continuation after the one admitted call. A late lock must
    // not discard its returned reference; this cannot sign/publish/deliver.
    return this.#mutate(async()=>{
      const state=await this.#read(),original=state.sessionOriginals?.find(r=>r.account===account&&r.requestDigest===digest),prior=state.sessionPublications?.find(r=>r.account===account&&r.requestDigest===digest);
      if(!prior)throw invalid();
      const next=parseSessionPublication({...prior,status:'reference-ready',result},original);
      if(prior.result){if(canonicalJSON(prior)!==canonicalJSON(next))throw invalid();return prior;}
      await this.#write({...state,sessionPublications:state.sessionPublications.map(row=>row===prior?next:row)});return next;
    });
  }
  retainedSessionPublicationResult(account,digest){return this.#sessionPublicationResults.get(account+':'+digest)??null;}
  async beginSessionDelivery(account,digest,guard){
    if(!ACCOUNT.test(account??'')||typeof digest!=='string'||typeof guard!=='function')throw invalid();
    return this.#mutate(async()=>{
      guard();const state=await this.#read();guard();const prior=state.sessionOriginals?.find(row=>row.account===account&&row.requestDigest===digest);
      if(!prior?.approval||!prior.cleanupComplete||prior.cleanupCause)throw capabilityError('SESSION_ORIGINAL_REQUIRED','The original signed approval and completed cleanup are required.');
      if(prior.deliveryAttempted)throw capabilityError('SESSION_CALLBACK_DELIVERY_UNKNOWN','The original callback may have been delivered. Preserve its original outcome.');
      const next=parseSessionOriginal({...prior,deliveryAttempted:true});guard();
      await this.#write({...state,sessionOriginals:state.sessionOriginals.map(row=>row===prior?next:row)});guard();
    });
  }
  #sessionSlot(token){const slot=[...sessions(this).values()].find(row=>row.token===token);if(!slot)throw invalid();return slot;}
  /** A same-process original signing token is mandatory. Cold readback can
   * observe entered/UNKNOWN but never obtains a new submit capability. */
  beginSessionPairSubmission(token,requestDATA,guard){
    const slot=this.#sessionSlot(token);
    if(this.#pqClosing)throw capabilityError('SESSION_PAIR_CLOSING','No new pair submission may start while closing.');
    if(!isV4Session(slot.record)||!slot.approvalSaved||typeof guard!=='function')throw capabilityError('SESSION_PAIR_ORIGINAL_REQUIRED','The acknowledged original approval and its live owner are required.');
    const data=parseSessionPairRequestDATA(requestDATA,slot.record);
    const check=()=>{if(this.#pqClosing)throw capabilityError('SESSION_PAIR_CLOSING','No new pair submission may start while closing.');guard();};
    return this.#mutate(async()=>{
      check();const state=await this.#read();check();
      const prior=state.sessionOriginals?.find(row=>row.account===slot.record.account&&row.requestDigest===slot.record.requestDigest);
      if(!prior||!isV4Session(prior)||canonicalJSON(prior.approval)!==canonicalJSON(slot.record.approval)||prior.operationId!==data.operationId)throw invalid();
      if(prior.pairSubmission){
        if(prior.pairSubmission.originalBody!==data.originalBody)throw capabilityError('SESSION_PAIR_ORIGINAL_CONFLICT','Preserve the original pair body.');
        return Object.freeze({created:false,queryOnly:true,operationId:data.operationId});
      }
      if(slot.pairBeginAttempted)throw capabilityError('SESSION_PAIR_OUTCOME_UNKNOWN','Original entry is unconfirmed. Query only; never submit again.');
      const record=parseSessionOriginal({...prior,pairSubmission:{operationId:data.operationId,requestDigest:data.requestDigest,originalBody:data.originalBody,entered:true,responseOriginal:null}});
      check();slot.pairBeginAttempted=true;slot.record=record;
      try{
        await this.#write({...state,sessionOriginals:state.sessionOriginals.map(row=>row===prior?record:row)});check();
        const actual=(await this.#read()).sessionOriginals?.find(row=>row.account===record.account&&row.requestDigest===record.requestDigest);check();
        if(!actual?.pairSubmission||canonicalJSON(actual.pairSubmission)!==canonicalJSON(record.pairSubmission))throw invalid();
        slot.pairEntryAcknowledged=true;
        return Object.freeze({created:true,queryOnly:false,operationId:data.operationId});
      }catch(error){this.#sessionStorageFailure(slot,error);throw error;}
    });
  }
  async readSessionPairSubmission(account,digest,guard){
    const row=await this.readSessionOriginal(account,digest,guard);if(!isV4Session(row))return null;
    const slot=sessions(this).get(account+':'+digest),held=slot?.pairBeginAttempted?slot.record.pairSubmission:null;
    const confirmed=Boolean(row.pairSubmission&&(!held||row.pairSubmission.originalBody===held.originalBody));
    return Object.freeze({operationId:row.operationId,requestDigest:row.requestDigest,pairSubmission:row.pairSubmission??held,signed:row.approval!==null,
      status:!confirmed&&held?'entry-save-unknown':row.pairSubmission?.responseOriginal!==null&&row.pairSubmission?'response-retained':confirmed?'entry-retained':'not-entered',
      storageConfirmed:confirmed,queryOnly:true,canRetry:false,registered:false,newSession:false});
  }
  /** Flush only the same held entry after an uncertain local save. Returning
   * from this method NEVER authorizes SDK submit, including in this process. */
  saveSessionPairEntry(token){
    const slot=this.#sessionSlot(token);if(!slot.pairBeginAttempted||!slot.record.pairSubmission)throw invalid();
    return this.#mutate(async()=>{
      try{
        const state=await this.#read(),prior=state.sessionOriginals?.find(row=>row.account===slot.record.account&&row.requestDigest===slot.record.requestDigest);
        if(!prior||!isV4Session(prior)||canonicalJSON(prior.approval)!==canonicalJSON(slot.record.approval)||prior.pairSubmission&&prior.pairSubmission.originalBody!==slot.record.pairSubmission.originalBody)throw invalid();
        const record=parseSessionOriginal({...prior,storageCause:prior.storageCause??slot.record.storageCause,pairSubmission:prior.pairSubmission??slot.record.pairSubmission});
        await this.#write({...state,sessionOriginals:state.sessionOriginals.map(row=>row===prior?record:row)});slot.record=record;
        return Object.freeze({stored:true,queryOnly:true,canRetry:false});
      }catch(error){this.#sessionStorageFailure(slot,error);throw error;}
    });
  }
  #sessionStorageFailure(slot,error){
    if(!slot.pairStorageCausePresent){slot.pairStorageCausePresent=true;slot.pairStorageCause=error;}
    if(slot.record.storageCause===null){const d=error&&typeof error==='object'&&!nativeTypes.isProxy(error)?Object.getOwnPropertyDescriptor(error,'cause'):null;const value=d&&Object.hasOwn(d,'value')?d.value:error;slot.record=parseSessionOriginal({...slot.record,storageCause:sessionOriginalCause(value&&typeof value==='object'&&nativeTypes.isProxy(value)?{}:value)});}
  }
  /** Synchronous custody BEFORE parsing, lifecycle checks or queued storage.
   * Invalid/oversized returned data stays in original memory and fences close;
   * it never creates a replacement entry or a successful registration. */
  captureSessionPairResponse(token,responseOriginal){
    const slot=this.#sessionSlot(token);if(!isV4Session(slot.record)||!slot.pairBeginAttempted)throw invalid();
    if(slot.pairResponseCaptured)throw capabilityError('SESSION_PAIR_RESPONSE_ALREADY_CAPTURED','Keep the first response original.');
    slot.pairResponseCaptured=true;slot.pairRawResponse=responseOriginal;
  }
  retainedSessionPairResponse(token){
    const slot=this.#sessionSlot(token);
    return Object.freeze({captured:slot.pairResponseCaptured===true,original:slot.pairRawResponse,storageConfirmed:slot.pairResponseSaved===true,queryOnly:true,registered:false});
  }
  saveSessionPairResponse(token){
    const slot=this.#sessionSlot(token);
    if(!slot.pairResponseCaptured)throw capabilityError('SESSION_PAIR_RESPONSE_REQUIRED','Capture the returned original first.');
    // Storage-only: caller does not re-enter a current lease, signing or HTTP.
    return this.#mutate(async()=>{
      try{
        const state=await this.#read(),prior=state.sessionOriginals?.find(row=>row.account===slot.record.account&&row.requestDigest===slot.record.requestDigest);
        if(!prior?.pairSubmission||prior.pairSubmission.originalBody!==slot.record.pairSubmission?.originalBody||prior.operationId!==slot.record.operationId)throw invalid();
        const raw=parseSessionPairResponseOriginal(slot.pairRawResponse,prior);
        if(prior.pairSubmission.responseOriginal!==null&&prior.pairSubmission.responseOriginal!==raw)throw invalid();
        const record=parseSessionOriginal({...prior,storageCause:prior.storageCause??slot.record.storageCause,pairSubmission:{...prior.pairSubmission,responseOriginal:raw}});
        await this.#write({...state,sessionOriginals:state.sessionOriginals.map(row=>row===prior?record:row)});
        slot.record=record;slot.pairResponseSaved=true;
        return Object.freeze({stored:true,queryOnly:true,registered:false,operationId:record.operationId});
      }catch(error){this.#sessionStorageFailure(slot,error);throw error;}
    });
  }
  captureSessionOriginal(token,approval){
    const slot=this.#sessionSlot(token);if(slot.captured)throw capabilityError('SESSION_ORIGINAL_ALREADY_CAPTURED','The original signature is retained. Do not sign again.');
    // Synchronous capture BEFORE verification, callback encoding, lock fences,
    // or foreign Vault cleanup can throw and hide the returned signature.
    slot.rawApproval=approval;slot.captured=true;
    slot.record=parseSessionOriginal({...slot.record,approval});
  }
  saveSessionOriginal(token){
    const slot=this.#sessionSlot(token);if(!slot.captured||slot.saveAttempted)throw capabilityError('SESSION_ORIGINAL_READBACK_REQUIRED','Recover this original by readback only; do not repeat saving or signing.');
    slot.saveAttempted=true;
    // Storage-only continuation selected by the pre-sign reservation. It may
    // finish after auto-lock, but cannot acquire keys, sign or send anything.
    return this.#mutate(async()=>{
      try{const state=await this.#read(),prior=state.sessionOriginals?.find(row=>row.account===slot.record.account&&row.requestDigest===slot.record.requestDigest);
        if(!prior||prior.approval!==null||prior.requestId!==slot.record.requestId)throw invalid();
        await this.#write({...state,sessionOriginals:state.sessionOriginals.map(row=>row===prior?slot.record:row)});
        slot.approvalSaved=true;
      }catch(error){if(slot.record.storageCause===null)slot.record=parseSessionOriginal({...slot.record,storageCause:sessionOriginalCause(error)});throw error;}
    });
  }
  async recordSessionFailure(token,{firstPresent=false,first,cleanupPresent=false,cleanup,cleanupComplete=false}={}){
    const slot=this.#sessionSlot(token);
    if(firstPresent&&!slot.firstRawPresent){slot.firstRawPresent=true;slot.firstRaw=first;slot.record=parseSessionOriginal({...slot.record,firstCause:slot.record.firstCause??sessionOriginalCause(first)});}
    if(cleanupPresent&&!slot.cleanupRawPresent){slot.cleanupRawPresent=true;slot.cleanupRaw=cleanup;slot.record=parseSessionOriginal({...slot.record,cleanupCause:slot.record.cleanupCause??sessionOriginalCause(cleanup)});}
    return this.#mutate(async()=>{
      const state=await this.#read(),prior=state.sessionOriginals?.find(row=>row.account===slot.record.account&&row.requestDigest===slot.record.requestDigest);
      if(!prior||canonicalJSON(prior.approval)!==canonicalJSON(slot.record.approval))throw capabilityError('SESSION_ORIGINAL_SAVE_UNKNOWN','Preserve the original; failure metadata could not be reconciled.');
      const next=parseSessionOriginal({...prior,cleanupComplete:prior.cleanupComplete||cleanupComplete,firstCause:prior.firstCause??slot.record.firstCause,storageCause:prior.storageCause??slot.record.storageCause,cleanupCause:prior.cleanupCause??slot.record.cleanupCause});
      await this.#write({...state,sessionOriginals:state.sessionOriginals.map(row=>row===prior?next:row)});
    });
  }
  localOriginal(account){return owner(this).get(account)??null}
  originalOwnerRevision(account){return ownerRevision(this,account)}
  async unresolvedPreparation(account){
    const state=await this.#read(),marker=state.preparations?.find(x=>x.account===account);
    if(!marker)return null;
    const read=marker.v2Original&&state.v2Reads?.find(row=>v2Identity(row)===v2Identity(marker));
    return read?freezePublic({...marker,originalReadHash:read.hash}):freezePublic(marker);
  }
  async assertNoPreparation(account){
    this.#assertPQTerminalStored(account);
    const state=await this.#read();if(owner(this).has(account)||state.preparations?.some(x=>x.account===account)||state.pqOriginals?.some(x=>x.account===account))throw capabilityError("TRANSACTION_SIGNING_RESULT_UNKNOWN","An original signing operation remains unresolved. Do not sign or send a replacement.");
  }
  async reserveOriginal(account,kind,options={}){
    this.#assertPQTerminalStored(account);
    if(!ACCOUNT.test(account??"")||!["native","pay",...PQ_ORIGINAL_KINDS].includes(kind))throw invalid();
    if(!options||Object.keys(options).some(k=>!['reserveBytes','intent','operationId','v2Original'].includes(k))||Object.values(Object.getOwnPropertyDescriptors(options)).some(d=>!Object.hasOwn(d,'value'))||Object.hasOwn(options,'reserveBytes')&&kind!=='pq-typed-action'||Object.hasOwn(options,'intent')&&!['pq-transfer','pq-ethereum-value','pq-typed-action'].includes(kind)||kind==='pq-ethereum-value'&&!Object.hasOwn(options,'intent')||Object.hasOwn(options,'operationId')&&(!['pq-revocation','pq-migration','pq-account-initial','pq-transfer'].includes(kind)||typeof options.operationId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(options.operationId)))throw invalid();
    let intent=null;if(Object.hasOwn(options,'intent'))try{intent=kind==='pq-transfer'?parsePQTransferPreviewIntent(options.intent,account):kind==='pq-typed-action'?parsePQTypedPreparation(options.intent,account):parsePQEthereumValuePreparation(options.intent,account)}catch{throw invalid()}
    const operationId=options.operationId??null;
    if(kind==='pq-transfer'&&intent&&operationId&&intent.id!==operationId)throw invalid();
    let v2=null;
    if(Object.hasOwn(options,'v2Original')){
      if(kind!=='pq-transfer'||!intent||!operationId)throw invalid();
      try{v2=validatedV2Marker({kind,account,intent,operationId,v2Original:options.v2Original});}catch{throw invalid();}
    }
    const reserveBytes=options.reserveBytes??PQ_ORIGINAL_RESERVE_BYTES;
    if(!Number.isSafeInteger(reserveBytes)||reserveBytes<PQ_ORIGINAL_RESERVE_BYTES||reserveBytes>PRIVATE_FILE_MAX_BYTES)throw invalid();
    const slots=owner(this);if(slots.has(account)||slots.size>=ORIGINAL_OWNER_LIMIT)throw capabilityError("TRANSACTION_SIGNING_RESULT_UNKNOWN","Original operation capacity or account conflict; nothing new was signed.");
    const slot={account,kind,native:null,pay:null,pq:null,originalCause:null,storageCause:null,originalCausePresent:false,storageCausePresent:false,...(v2?{v2Original:v2.v2Original}:{}),...(intent?{intent}:{}),...(operationId?{operationId}:{}),...(kind==='pq-migration'?{pqMigrationParts:Object.create(null)}:{})};slots.set(account,slot);advanceOwnerRevision(this,account);
    try{await this.#mutate(async()=>{
      let state=paySuccessor(await this.#read());
      if(intent||operationId)state={...pqProgressSuccessor(state),schemaVersion:Math.max(operationId?(kind==='pq-transfer'?14:13):12,state.schemaVersion),pqFinalityObservations:state.pqFinalityObservations??[],pqHistory:state.pqHistory??[]};
      if(state.preparations?.some(x=>x.account===account)||state.pqOriginals?.some(x=>x.account===account)||state.records.some(x=>x.account===account)||state.signedPayments.some(x=>evmAddressFromYNX(x.account)===account)||(state.preparations?.length??0)>=ORIGINAL_OWNER_LIMIT)throw invalid();
      if(v2){
        if(pqAllOriginals(state).some(row=>v2Identity(row)===v2Identity(v2)))throw invalid();
        state={...state,schemaVersion:15,v2Transfers:state.v2Transfers??[],v2Reads:state.v2Reads??[]};
      }
      const pq=PQ_ORIGINAL_KINDS.includes(kind);
      const outstanding=pqPreparationReservedBytes(state);
      if(pq&&Buffer.byteLength(JSON.stringify(state))+reserveBytes+outstanding+pqCoreResponseReservedBytes(state)+pqPayReservedBytes(state)+(operationId?Buffer.byteLength(JSON.stringify(operationId))+40:0)+(['pq-ethereum-value','pq-typed-action'].includes(kind)&&intent?Buffer.byteLength(JSON.stringify(intent))+256:0)>PRIVATE_FILE_MAX_BYTES)throw invalid();
      await this.#write({...state,schemaVersion:pq?Math.max(6,state.schemaVersion):Math.max(5,state.schemaVersion),...(pq?{pqOriginals:state.pqOriginals??[]}:{}),preparations:[...(state.preparations??[]),v2??{account,kind,...(intent?{intent}:{}),...(operationId?{operationId}:{}),...(kind==='pq-typed-action'?{maxBytes:reserveBytes}:{})}]});
    });return slot}catch(error){if(slots.delete(account))advanceOwnerRevision(this,account);throw error}
  }
  captureOriginal(account,value,kind){
    const slot=owner(this).get(account);if(!slot)throw invalid();
    if(kind==='pq-typed-action'){
      if(slot.kind!==kind||slot.pqRawUnverified)throw invalid();
      // Keep the first producer output before parsing/snapshot math or late
      // lock checks. A malformed result remains UNKNOWN, not a second signer.
      const wire=value&&typeof value==='object'&&!nativeTypes.isProxy(value)?Object.getOwnPropertyDescriptor(value,'wire'):null;
      slot.pqRawUnverified=Object.freeze({value,wire:wire&&Object.hasOwn(wire,'value')&&typeof wire.value==='string'?wire.value:null});
      try{
        const parsed=parsePQOriginalRecord(value);if(parsed.kind!==kind||parsed.account!==account)throw invalid();
        if(slot.intent)assertPQTypedPreparationOriginal(slot.intent,parsed);slot.pq=parsed;return slot;
      }catch(cause){this.originalFailed(account,cause);throw cause}
    }
    const captured=PQ_ORIGINAL_KINDS.includes(kind)?parsePQOriginalRecord(value):freezePublic(JSON.parse(JSON.stringify(value)));
    if(PQ_ORIGINAL_KINDS.includes(kind)){const parsed=parsePQOriginalRecord(captured);if(parsed.kind!==kind||parsed.account!==account||slot.kind!==kind||slot.operationId&&parsed.operationId!==slot.operationId||slot.pq&&canonicalJSON(slot.pq)!==canonicalJSON(parsed))throw invalid();if(slot.intent)(kind==='pq-transfer'?assertPQTransferIntentOriginal:assertPQEthereumValuePreparationOriginal)(slot.intent,parsed);slot.pq=parsed;}
    else if(kind==="pay"){assertDesktopSignedPayStorage(captured);if(evmAddressFromYNX(captured.account)!==account||slot.kind!=="pay")throw invalid();if(slot.pay&&canonicalJSON(slot.pay)!==canonicalJSON(captured))throw invalid();slot.pay=Object.freeze(captured)}
    else{if(kind!=='native'||PQ_ORIGINAL_KINDS.includes(slot.kind))throw invalid();if(slot.native&&canonicalJSON(slot.native)!==canonicalJSON(captured))throw invalid();slot.native=Object.freeze(captured)}
    return slot;
  }
  retainPQMigrationPart(account,part,value){
    const slot=owner(this).get(account),parts=slot?.pqMigrationParts;
    const order=['classicSignature','classicProof','newKeyWholeProof','request'],index=order.indexOf(part);
    if(slot?.kind!=='pq-migration'||!parts||index<0||Object.hasOwn(parts,part)||order.slice(0,index).some(name=>!Object.hasOwn(parts,name)))throw invalid();
    parts[part]=value;
    return value;
  }
  capturePQRevocationRequest(account,request,operationId){
    const slot=owner(this).get(account);
    if(slot?.kind!=='pq-revocation'||Object.hasOwn(slot,'pqRequestUnverified'))throw invalid();
    // Hold the producer's first returned DATA before decoding or validation.
    // This is in-process custody, not a durable signer result or permission.
    slot.pqRequestUnverified=request;
    try{
      const original=createPQOriginalRecord({account,kind:'pq-revocation',operationId,request});
      this.captureOriginal(account,original,'pq-revocation');
      return Object.freeze({transportHash:original.hash});
    }catch(cause){this.originalFailed(account,cause);throw cause}
  }
  capturePQTypedMember(account,member,archive,retainOnly=false){
    const slot=owner(this).get(account);
    if(slot?.kind!=='pq-typed-action'||Object.hasOwn(slot,'pqMemberUnverified'))throw invalid();
    // Adopt before encoder/hash/policy verification or any late lock fence.
    slot.pqMemberUnverified=member;
    try{
      if(!nativeTypes.isUint8Array(member)||nativeTypes.isProxy(member)||member.buffer instanceof SharedArrayBuffer||!member.byteLength||member.byteLength>98304)throw invalid();
      slot.pqMemberData=Buffer.from(member);
      if(retainOnly)return null; // The copied outcome does not attest a successful sign call.
      const original=createPQTypedOriginalFromMember(slot.pqMemberData,archive);
      this.captureOriginal(account,original,'pq-typed-action');
      return Object.freeze({transportHash:original.hash,memberHash:original.typed.memberHash});
    }catch(cause){this.originalFailed(account,cause);throw cause}
  }
  capturePQTransferMember(account,member,{operationId,registeredPublicBinding=null,signingSnapshot=null,retainOnly=false}){
    const slot=owner(this).get(account);
    if(slot?.kind!=='pq-transfer'||Object.hasOwn(slot,'pqMemberUnverified'))throw invalid();
    slot.pqMemberUnverified=member;
    try{
      if(!nativeTypes.isUint8Array(member)||nativeTypes.isProxy(member)||member.buffer instanceof SharedArrayBuffer||member.byteLength>98304)throw invalid();
      slot.pqMemberData=Buffer.from(member);
      if(retainOnly)return null; // Failed Native result, never eligible for a manual save.
      // Capture first, then authenticate the detached bytes. On failure the
      // original stays held and the durable preparation stays UNKNOWN. Never
      // put an unverified transfer in slot.pq, even for a later manual save.
      const intent=slot.intent;
      if(!intent||!signingSnapshot||slot.operationId!==operationId||intent.id!==operationId)throw invalid();
      if(slot.v2Original&&canonicalJSON(signingSnapshot)!==canonicalJSON(slot.v2Original.signingSnapshot))throw invalid();
      const pair=pqPublicBindingToRegistrationKeys(registeredPublicBinding),decoded=decodePQTransferRequest(slot.pqMemberData);
      if(pair.owner!==account||pair.chainId!==intent.networkId||decoded.pkA!==pair.pkA||decoded.pkB!==pair.pkB)
        throw capabilityError('PQ_NATIVE_ORIGINAL_BINDING','Keep the returned original; it does not match the registered signing pair.');
      const message=encodePQNativeTransfer({chainId:intent.networkId,nativeChainId:intent.nativeChainId,from:account,
        to:intent.recipient,amount:intent.amount,fee:intent.fee,nonce:intent.nonce});
      const verified=verifyPQRegisteredMemberData(signingSnapshot,slot.pqMemberData,{
        chainId:intent.networkId,owner:account,keyVersion:intent.policyRevision,
        executionHeight:signingSnapshot.executionHeight,purpose:'TX-BATCH',message
      });
      if(verified.memberCount!==1||verified.memberIndex!==0)throw invalid();
      const original=createPQOriginalRecord({account,kind:'pq-transfer',operationId,request:preparePQTransferTransport(slot.pqMemberData)});
      this.captureOriginal(account,original,'pq-transfer');
      const retained=slot.pq;
      // Only the verified capture hands this operation-local continuation to
      // Main. It is never serialized, given to the renderer or restored.
      return Object.freeze({transportHash:original.hash,
        beginCustody:guard=>this.#beginTransferCustody(slot,retained,guard)});
    }catch(cause){this.originalFailed(account,cause);throw cause;}
  }
  #beginTransferCustody(slot,original,guard){
    const {account,hash,operationId}=original;
    const same=()=>{
      if(owner(this).get(account)!==slot||slot.pq!==original||slot.operationId!==operationId||
          slot.intent?.id!==operationId||slot.kind!=='pq-transfer')throw invalid();
    };
    same();
    if(typeof guard!=='function'||this.#transferCustody.has(slot)||slot.pqSaveAttempted)throw invalid();
    this.#transferCustody.add(slot);
    let saved=false,finished=false;
    const current=()=>{guard();same();};
    // Start the existing serialized private journal write now. Keep the live
    // owner until the Vault and independent permission have both returned.
    const result=this.#savePQOriginal(account,hash,current,slot).then(value=>{saved=true;return value;});
    // Native capture is synchronous. Observe an early rejection immediately
    // even when the caller is still waiting on the Vault's cleanup.
    void result.catch(()=>{});
    return Object.freeze({result,finish:accepted=>{
      if(finished)throw invalid();
      finished=true;
      this.#transferCustody.delete(slot);
      if(accepted){
        same();if(!saved)throw invalid();
        this.originalSaved(account);
      }
    }});
  }
  capturePQEthereumValueMember(account,member,archive){
    const slot=owner(this).get(account);
    if(slot?.kind!=='pq-ethereum-value'||Object.hasOwn(slot,'pqMemberUnverified'))throw invalid();
    // Adopt the original before parsing, verification or a late lock.
    slot.pqMemberUnverified=member;
    try{
      if(!nativeTypes.isUint8Array(member)||nativeTypes.isProxy(member)||member.buffer instanceof SharedArrayBuffer||!member.byteLength||member.byteLength>98304)throw invalid();
      slot.pqMemberData=Buffer.from(member);
      const original=createPQEthereumValueOriginalFromMember(slot.pqMemberData,{...archive,account});
      this.captureOriginal(account,original,'pq-ethereum-value');
      return Object.freeze({memberHash:original.hash});
    }catch(cause){this.originalFailed(account,cause);throw cause;}
  }
  capturePQAccountInitialMember(account,member,archive,retainOnly=false){
    const slot=owner(this).get(account);
    if(slot?.kind!=='pq-account-initial'||Object.hasOwn(slot,'pqMemberUnverified'))throw invalid();
    // Retain the first native PUBLIC output before validation or late lock.
    // No malformed/unknown output permits a second signer or replacement.
    slot.pqMemberUnverified=member;
    try{
      if(!nativeTypes.isUint8Array(member)||nativeTypes.isProxy(member)||member.buffer instanceof SharedArrayBuffer||member.byteLength>98304)throw invalid();
      slot.pqMemberData=Buffer.from(member);
      if(retainOnly)return null; // The copied outcome does not attest a successful sign call.
      const original=createPQAccountInitialOriginalFromMember(slot.pqMemberData,archive);
      this.captureOriginal(account,original,'pq-account-initial');
      return Object.freeze({transportHash:original.hash,abciTransactionHash:original.abciTransactionHash});
    }catch(cause){this.originalFailed(account,cause);throw cause;}
  }
  originalFailed(account,error,{storage=false}={}){
    const slot=owner(this).get(account);if(!slot)return;
    if(storage){if(!slot.storageCausePresent){slot.storageCause=error;slot.storageCausePresent=true;}return;}
    if(slot.originalCausePresent)return;
    // A storage wrapper is not a second operation failure. Presence, not
    // truthiness, preserves even a thrown null/false/undefined first cause.
    let cause;try{const descriptor=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'cause'):null;if(descriptor&&Object.hasOwn(descriptor,'value'))cause=descriptor;}catch{}
    if(slot.storageCausePresent&&(error===slot.storageCause||cause&&cause.value===slot.storageCause))return;
    slot.originalCause=error;slot.originalCausePresent=true;
  }
  originalSaved(account){
    if(this.#transferCustody.has(owner(this).get(account)))throw invalid();
    if(owner(this).delete(account))advanceOwnerRevision(this,account);
  }
  // SAVE is custody only. No producer, RPC or outward-effect capability is
  // consumed here; the renderer cannot provide the original being published.
  async saveOriginal(account,hash,guard,{policy}={}){
    if(typeof guard!=="function"||!ACCOUNT.test(account??"")||!/^0x[0-9a-f]{64}$/.test(hash??""))throw invalid();
    guard();const slot=owner(this).get(account);
    if(PQ_ORIGINAL_KINDS.includes(slot?.kind))return this.#savePQOriginal(account,hash,guard);
    if(!slot)return this.#mutate(async()=>{
      guard();const state=await this.#read();guard();
      if(state.preparations?.some(x=>x.account===account))throw invalid();
      const native=state.records.find(x=>x.account===account&&x.hash===hash),pay=state.signedPayments?.find(x=>evmAddressFromYNX(x.account)===account&&x.transfer.hash===hash);
      const pq=state.pqOriginals?.find(x=>x.account===account&&x.hash===hash);
      if(pq){parsePQOriginalRecord(pq);guard();return pqSavedCustodyResult(account,hash,state.pqProgress?.find(row=>row.account===account&&row.hash===hash));}
      if(!native&&!pay)throw invalid();
      // Legacy reads may retain hash-only intents. They cannot prove custody
      // of a complete signed original, even for an idempotent save request.
      if(native){
        if(typeof native.raw!=="string")throw capabilityError("ORIGINAL_SAVE_UNAVAILABLE","The original signed bytes are unavailable. Preserve the journal and check its hash; do not recreate a signature.");
        validateIntent(native);
      }
      if(pay)parseDesktopSignedPayRecord(canonicalJSON(pay),pay.account,policy,guard);
      guard();return Object.freeze({account,hash,savedLocally:true,submitted:false,confirmed:false});
    });
    if(slot.kind==="native"&&!slot.native||slot.kind==="pay"&&!slot.pay)throw capabilityError("ORIGINAL_SAVE_UNAVAILABLE","No complete held original is available. Preserve the unknown journal; do not recreate a signature.");
    const original=slot.kind==="native"?slot.native:slot.pay;
    if((slot.kind==="native"?original.hash:original.transfer.hash)!==hash)throw invalid();
    const current=()=>{guard();if(owner(this).get(account)!==slot)throw invalid()};
    const storage=async action=>{try{return await action()}catch(error){this.originalFailed(account,originalStorageCause(error),{storage:true});throw error}};
    return this.#mutate(async()=>{
      try{
        current();const state=await storage(()=>this.#read());current();
        const marker=state.preparations?.find(x=>x.account===account);
        if(marker&&marker.kind!==slot.kind)throw invalid();
        if(slot.kind==="native"){
          const intent={account,chainId:original.transaction.chainId,nonce:original.transaction.nonce,hash,to:original.transaction.to,value:original.transaction.value,capabilities:original.capabilities,raw:original.raw,origin:CANONICAL_RPC_URL};
          validateIntent({...intent,attempts:1});
          if((state.signedPayments??[]).some(x=>evmAddressFromYNX(x.account)===account)||state.resolutions.some(x=>x.intent.hash===hash))throw invalid();
          const prior=state.records.find(x=>x.account===account);
          if(prior){const {attempts,...body}=prior;if(canonicalJSON(body)!==canonicalJSON(intent))throw invalid()}
          else{if(!marker)throw invalid();state.records.push({...intent,attempts:1})}
        }else{
          const saved=parseDesktopSignedPayRecord(canonicalJSON(original),original.account,policy,current);
          if(state.records.some(x=>x.account===account)||(state.payHistory??[]).some(x=>x.record.account===saved.account&&x.record.invoice.id===saved.invoice.id))throw invalid();
          const prior=(state.signedPayments??[]).find(x=>x.account===saved.account);
          if(prior){if(canonicalJSON(prior)!==canonicalJSON(saved))throw invalid()}
          else{if(!marker)throw invalid();const next=paySuccessor(state);Object.assign(state,next);state.signedPayments.push(saved);state.payProgress.push(payEntry(saved,true))}
        }
        // Matching durable originals are adopted without increasing attempts or
        // rewriting progress. A matching marker is removed only atomically.
        const needsWrite=!!marker;
        if(needsWrite){state.preparations=state.preparations.filter(x=>x.account!==account);current();await storage(()=>this.#write(state));current()}
        const readback=await storage(()=>this.#read());current();
        if(readback.preparations?.some(x=>x.account===account))throw invalid();
        if(slot.kind==="native"){
          const actual=readback.records.find(x=>x.account===account),{attempts,...body}=actual??{};
          const expected={account,chainId:original.transaction.chainId,nonce:original.transaction.nonce,hash,to:original.transaction.to,value:original.transaction.value,capabilities:original.capabilities,raw:original.raw,origin:CANONICAL_RPC_URL};
          if(!actual||canonicalJSON(body)!==canonicalJSON(expected))throw invalid();
        }else{
          const actual=readback.signedPayments?.find(x=>x.account===original.account);
          if(!actual||canonicalJSON(parseDesktopSignedPayRecord(canonicalJSON(actual),original.account,policy,current))!==canonicalJSON(original))throw invalid();
        }
        current();this.originalSaved(account);
        return Object.freeze({account,hash,savedLocally:true,submitted:false,confirmed:false});
      }catch(error){this.originalFailed(account,error);throw error}
    });
  }
  async #savePQOriginal(account,hash,guard,retaining=null){
    return this.#mutate(async()=>{
      guard();const slot=owner(this).get(account);
      if(!PQ_ORIGINAL_KINDS.includes(slot?.kind)||!slot.pq||slot.pq.hash!==hash)throw invalid();
      if(this.#transferCustody.has(slot)&&retaining!==slot)throw invalid();
      if(slot.pqSaveAttempted)throw capabilityError('PQ_ORIGINAL_RECONCILE_REQUIRED','Read back this same original; do not repeat its save or signature.');
      const current=()=>{guard();if(owner(this).get(account)!==slot)throw invalid();};
      try{
        const state=await this.#read();current();
        if(state.schemaVersion<6||!state.preparations.some(x=>x.account===account&&x.kind===slot.kind)||state.pqOriginals.some(x=>x.account===account))throw invalid();
        const original=parsePQOriginalRecord(slot.pq);
        const marker=state.preparations.find(x=>x.account===account&&x.kind===slot.kind);
        if(slot.kind==='pq-transfer'&&marker.operationId!==slot.operationId)throw invalid();
        if(slot.intent){
          if(!marker.intent||canonicalJSON(marker.intent)!==canonicalJSON(slot.intent))throw invalid();
          (slot.kind==='pq-transfer'?assertPQTransferIntentOriginal:slot.kind==='pq-typed-action'?assertPQTypedPreparationOriginal:assertPQEthereumValuePreparationOriginal)(marker.intent,original);
        }
        if(canonicalJSON(marker.v2Original??null)!==canonicalJSON(slot.v2Original??null))throw invalid();
        const next={...state,pqOriginals:[...state.pqOriginals,original],preparations:state.preparations.filter(x=>x.account!==account),
          ...(marker.v2Original?{v2Transfers:[...state.v2Transfers,{hash,marker}]}:{})};
        const budget=slot.kind==='pq-typed-action'?(marker.maxBytes??PRIVATE_FILE_MAX_BYTES):PQ_ORIGINAL_RESERVE_BYTES;
        const remaining=pqPreparationReservedBytes(next);
        // A successful save must not consume space promised to another original
        // signer. Refuse before the first write and keep this captured result.
        if(Buffer.byteLength(JSON.stringify(original))>budget||Buffer.byteLength(JSON.stringify(next))+remaining>PRIVATE_FILE_MAX_BYTES)throw capabilityError('PQ_ORIGINAL_STORAGE_CAPACITY','Keep the signed original; protected output capacity cannot be verified.');
        current();slot.pqSaveAttempted=true;await this.#write(next,retaining?current:null);current();
        const readback=await this.#read();current();
        if(!readback.pqOriginals?.some(x=>canonicalJSON(x)===canonicalJSON(original))||readback.preparations?.some(x=>x.account===account))throw invalid();
        if(!retaining)this.originalSaved(account);
        return Object.freeze({account,hash,savedLocally:true,submitted:false,confirmed:false});
      }catch(error){this.originalFailed(account,error,{storage:true});throw error;}
    });
  }
  // Main-only lookup. No current grant, no replay, no marker migration.
  async readPQV2Original(account,operationId,guard){
    if(!ACCOUNT.test(account??'')||typeof operationId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(operationId)||typeof guard!=='function')throw invalid();
    guard();const state=await this.#read();guard();
    const matches=m=>m.account===account&&m.operationId===operationId;
    const pending=state.preparations?.find(m=>matches(m)&&m.v2Original);
    const retained=state.v2Transfers?.find(r=>matches(r.marker));
    if(!pending&&!retained)return null;
    const marker=validatedV2Marker(pending??retained.marker);
    const read=state.v2Reads?.find(matches);
    guard();return Object.freeze({marker,hash:retained?.hash??read?.hash??null,queryOnly:true});
  }
  async retainPQV2Read(marker,ticket,guard){
    if(typeof guard!=='function')throw invalid();
    const checked=validatedV2Marker(marker);
    const {result,member}=takeVerifiedTransferRead(checked,ticket);
    const record=verifiedV2Read(checked,createPQOriginalRecord({
      account:checked.account,operationId:checked.operationId,kind:'pq-transfer',request:preparePQTransferTransport(member)
    }),true);
    if(record.hash!==result.transportHash)throw invalid();
    const current=()=>{guard();if(owner(this).has(checked.account))throw invalid();};
    return this.#mutate(async()=>{
      current();const state=await this.#read();current();
      const same=row=>v2Identity(row)===v2Identity(checked);
      const pending=state.preparations?.find(same);
      if(!pending||canonicalJSON(pending)!==canonicalJSON(checked))throw invalid();
      const held=state.v2Reads.find(same);
      if(held&&canonicalJSON(record)!==canonicalJSON(held))throw invalid();
      if(!held){
        try{await this.#write({...state,v2Reads:[...state.v2Reads,record]},current);}
        finally{advanceOwnerRevision(this,checked.account);}
      }
      current();const stored=await this.#read();current();
      if(!stored.v2Reads?.some(row=>canonicalJSON(record)===canonicalJSON(row))||
         !stored.preparations.some(row=>canonicalJSON(row)===canonicalJSON(checked)))throw invalid();
      return record.hash;
    });
  }
  async readPQOriginals(account,guard){
    if(!ACCOUNT.test(account??'')||typeof guard!=='function')throw invalid();guard();const state=await this.#read();guard();
    return pqAllOriginals(state).filter(x=>x.account===account).map(parsePQOriginalRecord);
  }
  // Never expose a signed packet, session, authority or response body. Read
  // original and progress from the same authenticated/validated snapshot.
  async localPaymentRecords(account,networkId,guard,includePublicReferences=false){
    if(!ACCOUNT.test(account??'')||!/^[0-9a-f]{64}$/.test(networkId??'')||typeof guard!=='function'||
       typeof includePublicReferences!=='boolean')throw invalid();
    guard();
    const revision=includePublicReferences?ownerRevision(this,account):null;
    const state=await this.#read();guard();
    if(includePublicReferences&&ownerRevision(this,account)!==revision)throw invalid();
    const rows=[];
    for(const original of pqAllOriginals(state)){
      if(original.account!==account||original.kind!=='pq-typed-action'||original.typed.networkId!==networkId)continue;
      const action=original.typed.review.action;
      if(!['invoice_terms','invoice_settle','invoice_refund'].includes(action.kind))continue;
      if(action.owner!==account||action.nativeChainId!=='6423'||action.chainId!==networkId)throw invalid();
      const {hash,operationId}=original,key=account+':'+hash;
      const history=pqHistoryEntry(state,account,hash);
      const progress=history?history.progress:state.pqProgress?.find(p=>p.account===account&&p.hash===hash);
      const target=progress?.version===2?progress.target:null;
      // An ACK, HTTP response or local archive is not a settled order.
      const uncertain=!!history||this.#pqTerminalResults.has(key)||this.#pqProgressResults.has(key)||
        (progress!=null&&progress.status!=='signed-unsubmitted');
      const {invoiceID:invoiceId,amount}=action.payload;
      const merchant=action.kind==='invoice_settle'?action.payload.merchant:account;
      // These references come from the same verified original, never from a
      // packet. Packet presence is a local storage fact, even for a bad reply.
      const references=includePublicReferences?{
        nativeHash:original.typed.memberHash,
        ...(action.kind==='invoice_refund'?{refundId:action.payload.refundID,
          settlementNativeHash:'0x'+action.payload.settlementHashHex}:{}),
        ...(target&&progress.result!=null?{submissionPacketSaved:true}:{}),
        ...(target&&progress.queryResult!=null?{queryPacketSaved:true}:{})
      }:{};
      rows.push(Object.freeze({operationId,hash,kind:action.kind,invoiceId,merchant,...references,
        ...(target?.intentId?{intentId:target.intentId}:{}),
        ...(action.kind!=='invoice_terms'?{amount:String(amount)}:{}),
        status:uncertain?'unknown':'signed-unsubmitted'}));
    }
    guard();return Object.freeze(rows);
  }
  async readPQConnectionState(account,guard){
    if(!ACCOUNT.test(account??'')||typeof guard!=='function')throw invalid();
    guard();const state=await this.#read();guard();
    const originals=pqAllOriginals(state).filter(x=>x.account===account).map(parsePQOriginalRecord);
    const marker=state.preparations?.find(x=>x.account===account)??null;
    guard();return Object.freeze({originals:Object.freeze(originals),preparation:marker?freezePublic(marker):null});
  }
  async inspectPQTypedOriginal(account,hash,guard){
    if(!ACCOUNT.test(account??'')||!HASH.test(hash??'')||typeof guard!=='function')throw invalid();
    guard();const state=await this.#read();guard();
    const row=pqAllOriginals(state).find(row=>row.account===account&&row.hash===hash&&row.kind==='pq-typed-action');
    if(!row)return null;const summary=pqTypedOriginalSummary(row);guard();return summary;
  }
  async pqSummaries(account){
    if(!ACCOUNT.test(account??''))throw invalid();const state=await this.#read();
    // With no progress or entered submission, the result is the parsed
    // original just read from durable storage. Report that positive custody
    // fact explicitly; held/UNKNOWN progress still uses its separate proof.
    const active=(state.pqOriginals??[]).filter(x=>x.account===account).map(row=>{const pending=this.#pqTerminalResults.get(account+':'+row.hash);if(pending&&!pending.stored)return Object.freeze({hash:row.hash,account,kind:row.kind,operationId:row.operationId,status:'pq-finality-save-unknown',canRetryExact:false,resultStorageConfirmed:false,resultHeldInMemory:true,consensusFinality:false,nativeGrant:false});const original=parsePQOriginalRecord(row),local=this.#pqProgressResults.get(account+':'+row.hash),progress=state.pqProgress?.find(r=>r.account===account&&r.hash===row.hash),best=this.#pqEffectiveProgress(progress,local,original),stored=!!progress&&!local?.typedResponseUncaptured&&!local?.initialResponseUncaptured&&!local?.migrationResponseUncaptured&&!local?.unparsedResult&&!local?.unparsedPayQueryResult&&!local?.queryResponseUncaptured&&!local?.payQueryConflictPacket&&(!best||pqProgressCoreEqual(progress,best)),needsSave=!!best&&(!progress||canonicalJSON(progress)!==canonicalJSON(best)),unparsedHeld=!!local&&(!!local.typedResponseUncaptured||!!local.initialResponseUncaptured||!!local.migrationResponseUncaptured||!!local.unparsedResult||!!local.unparsedPayQueryResult||!!local.queryResponseUncaptured||!!local.payQueryConflictPacket||local.firstTypedResponsePresent&&(!local.firstTypedResponseCopied||local.firstRawPresent)||local.storageRawPresent),readInFlight=!!local&&(local.queryAwaitingResult||local.readsInFlight>0);return Object.freeze({hash:original.hash,account,kind:original.kind,operationId:original.operationId,...(original.kind==='pq-ethereum-value'?{ethereumIntent:pqEthereumOriginalFacts(original)}:{}),status:best?'pq-'+best.status:local?.beginAttempted?'pq-submission-unknown':'pq-signed-unsubmitted',canRetryExact:false,...(best||local?.beginAttempted?{resultStorageConfirmed:stored,resultHeldInMemory:!!local&&(!!local.typedResponseUncaptured||!!local.initialResponseUncaptured||!!local.migrationResponseUncaptured||!!local.unparsedResult||!!local.unparsedPayQueryResult||!!local.queryResponseUncaptured||needsSave&&(!!local.latestResult||!!local.latestPayQueryResult||local.firstRawPresent||local.storageRawPresent))}:{resultStorageConfirmed:!unparsedHeld&&!readInFlight,resultHeldInMemory:unparsedHeld}),...(local?.typedResponseUncaptured||local?.initialResponseUncaptured||local?.migrationResponseUncaptured?{resultCaptureUnconfirmed:true}:{})});});
    return active.concat((state.pqHistory??[]).filter(h=>h.original.account===account).map(h=>{const p=pqHistoryProgress(h,this.#pqTerminalResults.get(account+':'+h.original.hash)?.stored!==false);return Object.freeze({hash:h.original.hash,account,kind:h.original.kind,operationId:h.original.operationId,status:'pq-'+p.status,canRetryExact:false,resultStorageConfirmed:p.storageConfirmed,resultHeldInMemory:p.localResultHeld,consensusFinality:p.consensusFinality,nativeGrant:false});}));
  }
  async reconcilePQOriginal(account,hash,guard){
    if(!ACCOUNT.test(account??'')||!HASH.test(hash??'')||typeof guard!=='function')throw invalid();
    return this.#mutate(async()=>{
      guard();const slot=owner(this).get(account),state=await this.#read();guard();
      const actual=state.pqOriginals?.find(x=>x.account===account&&x.hash===hash);
      if(!actual||state.preparations?.some(x=>x.account===account)||slot&&(!slot.pq||canonicalJSON(slot.pq)!==canonicalJSON(actual)))throw invalid();
      parsePQOriginalRecord(actual);guard();if(slot&&owner(this).get(account)!==slot)throw invalid();
      if(slot)this.originalSaved(account);return pqSavedCustodyResult(account,hash,state.pqProgress?.find(row=>row.account===account&&row.hash===hash));
    });
  }
  #pqProgressSlot(account,hash){
    if(!ACCOUNT.test(account??'')||!HASH.test(hash??''))throw invalid();const key=account+':'+hash;let slot=this.#pqProgressResults.get(key);
    if(!slot){if(this.#pqProgressResults.size>=ORIGINAL_OWNER_LIMIT)throw invalid();slot=revisionedProgress(this,account,{beginAttempted:false,best:null,firstRawPresent:false,storageRawPresent:false});this.#pqProgressResults.set(key,slot);}return slot;
  }
  async #writePQProgress(account,state){try{return await this.#write(state)}finally{advanceOwnerRevision(this,account)}}
  #pqProgressStorageFailure(slot,cause){if(!slot.storageRawPresent){slot.storageRawPresent=true;let descriptor;try{descriptor=cause&&typeof cause==='object'?Object.getOwnPropertyDescriptor(cause,'cause'):null;}catch{}slot.storageRaw=descriptor&&Object.hasOwn(descriptor,'value')?descriptor.value:cause;}if(slot.best&&!slot.best.storageCause)slot.best={...slot.best,storageCause:pqProgressCause(slot.storageRaw)};}
  #pqEffectiveProgress(actual,slot,original){
    let base=slot?.best??actual;
    if(base)try{
      if(actual?.result)base=mergePQProgressResult(base,actual.result,original);
      if(actual?.version===2&&Object.hasOwn(actual,'queryResult')&&!Object.hasOwn(base,'queryResult'))base={...base,queryResult:null};
      if(actual?.queryResult)base=mergePQPayQueryPacket(base,actual.queryResult,original);
    }catch(cause){if(slot&&!slot.firstRawPresent){slot.firstRawPresent=true;slot.firstRaw=cause;}base=actual;}
    return base?{...base,firstCause:actual?.firstCause??base.firstCause??(slot?.firstRawPresent?pqProgressCause(slot.firstRaw):null),storageCause:actual?.storageCause??base.storageCause??(slot?.storageRawPresent?pqProgressCause(slot.storageRaw):null)}:null;
  }
  /** Bind only DATA to a retained member. Existing Core or UNKNOWN progress
   * is never retargeted. This operation grants no broadcast permission. */
  async bindPQPaySubmissionTarget(account,hash,reference,guard){
    if(typeof guard!=='function'||this.#pqClosing)throw invalid();
    this.#assertPQTerminalStored(account);const slot=this.#pqProgressSlot(account,hash);
    return this.#mutate(async()=>{
      guard();if(this.#pqClosing)throw invalid();const state=await this.#read();guard();
      const original=state.pqOriginals?.find(r=>r.account===account&&r.hash===hash&&r.kind==='pq-typed-action');
      if(!original||owner(this).has(account)||state.preparations?.some(r=>r.account===account))throw invalid();
      const target=normalizePQPayTargetDATA(original,reference),prior=state.pqProgress?.find(r=>r.account===account&&r.hash===hash);
      if(prior){
        if(prior.version!==2||canonicalJSON(prior.target)!==canonicalJSON(target))throw capabilityError('PQ_PAY_TARGET_CONFLICT','Keep the existing submission target; never retarget or resend.');
        if(slot.best&&canonicalJSON(slot.best)!==canonicalJSON(prior))throw capabilityError('PQ_ORIGINAL_RECONCILE_REQUIRED','Save retained progress before another review.');
        return Object.freeze({target:parsePQProgress(prior,original).target,status:prior.status,stored:true});
      }
      if(slot.beginAttempted||slot.best)throw capabilityError('PQ_ORIGINAL_RECONCILE_REQUIRED','Reconcile retained progress before binding another target.');
      const progress=initialPQPayProgress(original,target),next=pqProgressSuccessor(state);next.pqProgress.push(progress);
      if(Buffer.byteLength(JSON.stringify(next))+pqPreparationReservedBytes(state)+pqCoreResponseReservedBytes(state)+pqPayReservedBytes(state)+PQ_PAY_PROGRESS_RESERVE_BYTES+PQ_PAY_QUERY_RESERVE_BYTES>PRIVATE_FILE_MAX_BYTES)throw capabilityError('PQ_SUBMISSION_STORAGE_CAPACITY','Keep the original; Pay response and recovery capacity are unavailable.');
      guard();slot.best=progress;
      try{await this.#writePQProgress(account,next);guard();const check=await this.#read();guard();if(!check.pqProgress?.some(r=>canonicalJSON(r)===canonicalJSON(progress)))throw invalid();return Object.freeze({target:progress.target,status:progress.status,stored:true});}
      catch(cause){this.#pqProgressStorageFailure(slot,cause);throw cause;}
    });
  }
  /** Main-only target DATA read; no raw response is exposed to renderer. */
  async readPQPaySubmissionTarget(account,hash,guard){
    if(typeof guard!=='function')throw invalid();guard();const state=await this.#read();guard();
    const original=state.pqOriginals?.find(r=>r.account===account&&r.hash===hash);if(!original)throw invalid();
    const prior=state.pqProgress?.find(r=>r.account===account&&r.hash===hash),slot=this.#pqProgressResults.get(account+':'+hash);
    if(slot?.best?.version===2&&(!prior||canonicalJSON(slot.best)!==canonicalJSON(prior)))throw capabilityError('PQ_ORIGINAL_RECONCILE_REQUIRED','Original Pay progress has not been acknowledged.');
    return prior?.version===2?parsePQProgress(prior,original).target:null;
  }
  /** Durable uncertainty marker BEFORE one separately approved outward call.
   * created=true is storage acknowledgement, never permission to broadcast. */
  async beginPQSubmission(account,hash,guard,payTarget=null){
    this.#assertPQTerminalStored(account);
    if(this.#pqClosing)throw capabilityError('PQ_SUBMISSION_SHUTDOWN_ENTERED','Wallet is closing. No new submission may start.');
    if(typeof guard!=='function')throw invalid();const slot=this.#pqProgressSlot(account,hash);
    const observationConflict=()=>capabilityError('PQ_ORIGINAL_OBSERVATION_IN_PROGRESS','An original observation overlaps submission admission. Preserve the original and reconcile its status.');
    const observationEpoch=slot.observationEpoch;
    const assertNoObservation=()=>{if(slot.readsInFlight>0||slot.observationEpoch!==observationEpoch)throw observationConflict();};
    assertNoObservation();
    if(slot.typedResponseUncaptured)throw capabilityError('PQ_TYPED_RESPONSE_CAPTURE_UNCONFIRMED','Keep the first unverified original response; no new submission can start.');
    return this.#mutate(async()=>{
      if(this.#pqClosing)throw capabilityError('PQ_SUBMISSION_SHUTDOWN_ENTERED','Wallet is closing. No new submission may start.');
      assertNoObservation();
      if(slot.typedResponseUncaptured)throw capabilityError('PQ_TYPED_RESPONSE_CAPTURE_UNCONFIRMED','Keep the first unverified original response; no new submission can start.');
      this.#assertPQTerminalStored(account);
      guard();const state=await this.#read();guard();assertNoObservation();if(slot.typedResponseUncaptured)throw capabilityError('PQ_TYPED_RESPONSE_CAPTURE_UNCONFIRMED','Keep the first unverified original response; no new submission can start.');const original=state.pqOriginals?.find(r=>r.account===account&&r.hash===hash);if(!original)throw invalid();
      if(original.kind==='pq-ethereum-value')throw capabilityError('PQ_ETHEREUM_VALUE_SUBMISSION_NOT_SUPPLIED','Ethereum Value broadcast is not supplied. A configured-node observation does not establish finality; preserve this Member.');
      if(owner(this).has(account)||state.preparations?.some(r=>r.account===account))throw capabilityError('PQ_ORIGINAL_RECONCILE_REQUIRED','Reconcile the original signing/save result before entering submission.');
      const prior=state.pqProgress?.find(r=>r.account===account&&r.hash===hash);
      if(prior?.version===2){
        if(!payTarget||canonicalJSON(prior.target)!==canonicalJSON(payTarget))throw capabilityError('PQ_PAY_TARGET_REQUIRED','A Pay original cannot enter the Core submission path.');
        if(prior.status!=='signed-unsubmitted')return Object.freeze({created:false,status:prior.status});
        if(slot.best&&canonicalJSON(slot.best)!==canonicalJSON(prior))throw capabilityError('PQ_ORIGINAL_RECONCILE_REQUIRED','Persist original progress before entering submission.');
      }else{
        if(payTarget!==null)throw capabilityError('PQ_PAY_TARGET_REQUIRED','A durable original Pay target is required before submission.');
        if(prior)return Object.freeze({created:false,status:prior.status});
      }
      if(slot.beginAttempted)throw capabilityError('PQ_SUBMISSION_RECONCILE_REQUIRED','The original admission write is unconfirmed. Do not start another outward call.');
      const progress=prior?.version===2?enterPQPaySubmission(prior,original):initialPQProgress(original),next=pqProgressSuccessor(state);next.pqProgress=prior?next.pqProgress.map(r=>r===prior?progress:r):[...next.pqProgress,progress];
      // Reserve a bounded full response in the existing private journal before
      // any POST can start; never truncate another original to make it fit.
      if(Buffer.byteLength(JSON.stringify(next))+pqPreparationReservedBytes(state)+pqCoreResponseReservedBytes(state)+pqPayReservedBytes(state)+(prior?.version===2?PQ_PAY_PROGRESS_RESERVE_BYTES+PQ_PAY_QUERY_RESERVE_BYTES:PQ_PROGRESS_RESPONSE_BYTES+4096)>PRIVATE_FILE_MAX_BYTES)throw capabilityError('PQ_SUBMISSION_STORAGE_CAPACITY','Keep the original; there is insufficient private journal capacity for its response and recovery.');
      guard();slot.beginAttempted=true;slot.best=progress;
      let observedDuringWrite=null;
      try{await this.#writePQProgress(account,next);guard();const readback=await this.#read();guard();if(!readback.pqProgress?.some(r=>canonicalJSON(r)===canonicalJSON(progress)))throw invalid();if(slot.typedResponseUncaptured)throw capabilityError('PQ_TYPED_RESPONSE_CAPTURE_UNCONFIRMED','Keep the first unverified original response; no new submission can start.');if(slot.readsInFlight>0||slot.observationEpoch!==observationEpoch){observedDuringWrite=observationConflict();throw observedDuringWrite;}if(this.#pqClosing)throw capabilityError('PQ_SUBMISSION_SHUTDOWN_ENTERED','Wallet is closing. No new submission may start.');slot.awaitingResult=true;return Object.freeze({created:true,status:'submission-unknown'});}
      catch(cause){if(observedDuringWrite!==null&&cause===observedDuringWrite){if(!slot.firstRawPresent){slot.firstRawPresent=true;slot.firstRaw=cause;}}else this.#pqProgressStorageFailure(slot,cause);throw cause;}
    });
  }
  /** Capture before parsing/queued IO/post-response lock checks. Storage only;
   * fixed main supplies these bytes, never a renderer DTO or callback grant. */
  savePQSubmissionResult(account,hash,input){return this.#savePQSubmissionResult(account,hash,input,false);}
  // The fixed Main transport owns these complete, bounded bytes. They are
  // retained in memory only; they are not a parsed result or retry authority.
  retainPQUnverifiedTransferResponse(account,hash,response){
    if(!response||!Number.isInteger(response.status)||!Buffer.isBuffer(response.body)||response.body.length>PQ_PROGRESS_RESPONSE_BYTES)throw invalid();
    const slot=this.#pqProgressSlot(account,hash);if(slot.typedResponseUncaptured)throw capabilityError('PQ_TYPED_RESPONSE_CAPTURE_UNCONFIRMED','Keep the first unverified original response.');slot.unverifiedTransferResponse=response;
    // Reuse the existing unverified-response fence for reads, archival and
    // shutdown; the transfer bytes remain separately identified in Main.
    slot.typedResponseUncaptured=true;
  }
  async #savePQSubmissionResult(account,hash,input,pay){
    const slot=this.#pqProgressSlot(account,hash);let raw;
    if(pay){raw=input;}else if(input&&Object.hasOwn(input,'response')){
      let retained;
      const first=!slot.firstTypedResponsePresent,submission=input.phase==='submission',firstSubmission=submission&&!slot.firstTypedSubmissionResponsePresent;
      if(first){slot.firstTypedResponsePresent=true;slot.firstTypedResponse=input.response;}
      if(firstSubmission){slot.firstTypedSubmissionResponsePresent=true;slot.firstTypedSubmissionResponse=input.response;}
      try{retained=retainPQTypedHTTPResponse(input.response);slot.latestTypedResponse=retained;if(first){slot.firstTypedResponse=retained;slot.firstTypedResponseCopied=true;}if(firstSubmission){slot.firstTypedSubmissionResponse=retained;slot.firstTypedSubmissionResponseCopied=true;}raw=capturePQProgressResult({phase:input.phase,response:retained});slot.initialResponseUncaptured=false;slot.migrationResponseUncaptured=false;}
      catch(cause){if(!slot.initialResponseSelected&&!slot.migrationResponseSelected&&!slot.typedResponseUncaptured){slot.unverifiedTypedResponse=retained??input.response;slot.typedResponseUncaptured=true;}if(!slot.firstRawPresent){slot.firstRawPresent=true;slot.firstRaw=cause;}throw cause;}
    }else raw=capturePQProgressResult(input);
    slot.awaitingResult=false;if(!slot.firstResult)slot.firstResult=raw;slot.latestResult=raw;slot.unparsedResult=raw;
    return this.#mutate(async()=>{
      let state;try{state=await this.#read();}catch(cause){this.#pqProgressStorageFailure(slot,cause);throw cause;}const original=state.pqOriginals?.find(r=>r.account===account&&r.hash===hash),prior=state.pqProgress?.find(r=>r.account===account&&r.hash===hash);if(!original||!prior||pay!==(prior.version===2))throw invalid();
      let next;
      try{let baseline=slot.best??prior;if(prior.result)baseline=mergePQProgressResult(baseline,prior.result,original);next=mergePQProgressResult(baseline,raw,original);}catch(cause){if(pay&&!slot.payConflictPacket)slot.payConflictPacket=raw;if(!['pq-typed-action','pq-account-initial','pq-migration'].includes(original.kind)&&slot.unparsedResult===raw)slot.unparsedResult=null;if(!slot.firstRawPresent){slot.firstRawPresent=true;slot.firstRaw=cause;}throw cause;}if(slot.unparsedResult===raw)slot.unparsedResult=null;
      slot.best=parsePQProgress({...next,firstCause:prior.firstCause??next.firstCause??(slot.firstRawPresent?pqProgressCause(slot.firstRaw):null),storageCause:prior.storageCause??next.storageCause??(slot.storageRawPresent?pqProgressCause(slot.storageRaw):null)},original);
      if(pqProgressCoreEqual(prior,slot.best))return Object.freeze({stored:true,status:prior.status,changed:false});
      try{await this.#writePQProgress(account,{...state,pqProgress:state.pqProgress.map(r=>r===prior?slot.best:r)});return Object.freeze({stored:true,status:slot.best.status,changed:true});}
      catch(cause){this.#pqProgressStorageFailure(slot,cause);throw cause;}
    });
  }
  savePQPaySubmissionPacket(account,hash,response){
    const slot=this.#pqProgressSlot(account,hash);
    if(slot.payResponseUncaptured||slot.payConflictPacket)throw capabilityError('PQ_PAY_RESPONSE_CAPTURE_UNCONFIRMED','Retain the first unresolved Pay packet; a callback cannot replace it.');
    // Custody first, including packets the bounded serializer cannot accept.
    if(!slot.firstPayResponsePresent){slot.firstPayResponsePresent=true;slot.firstPayResponse=response;}
    slot.payResponseUncaptured=true;let captured;
    try{captured=capturePQPayPacket(response);slot.payResponseUncaptured=false;if(!slot.firstPayCaptured){slot.firstPayCaptured=captured;slot.firstPayResponse=captured;}}
    catch(cause){if(!slot.firstRawPresent){slot.firstRawPresent=true;slot.firstRaw=cause;}throw cause;}
    return this.#savePQSubmissionResult(account,hash,captured,true);
  }
  /** Main-only read of the acknowledged original packet. Decode only these
   * stored bytes, never a still-mutable foreign response after awaiting IO. */
  readPQPaySubmissionPacket(account,hash){return this.#readPQPayPacket(account,hash,false);}
  readPQPayQueryPacket(account,hash){return this.#readPQPayPacket(account,hash,true);}
  async #readPQPayPacket(account,hash,query){
    if(!ACCOUNT.test(account??'')||!HASH.test(hash??''))throw invalid();
    const state=await this.#read(),original=state.pqOriginals?.find(r=>r.account===account&&r.hash===hash),row=state.pqProgress?.find(r=>r.account===account&&r.hash===hash);
    if(!original||row?.version!==2)throw invalid();const progress=parsePQProgress(row,original),r=query?progress.queryResult:progress.result;if(!r)throw invalid();
    return Object.freeze({...Object.fromEntries(['method','requestPath','status','contentType','cacheControl'].map(k=>[k,r.undefinedFields.includes(k)?undefined:r[k]])),body:Buffer.from(r.bodyBase64url,'base64url')});
  }
  async beginPQPayQuery(account,hash,guard){
    if(typeof guard!=='function'||this.#pqClosing)throw invalid();const slot=this.#pqProgressSlot(account,hash);
    return this.#mutate(async()=>{
      guard();const state=await this.#read();guard();
      const original=state.pqOriginals?.find(r=>r.account===account&&r.hash===hash),prior=state.pqProgress?.find(r=>r.account===account&&r.hash===hash);
      if(!original||prior?.version!==2)throw invalid();const request=pqPayQueryRequestDATA(prior,original);
      if(slot.queryResponseUncaptured||slot.payQueryConflictPacket||slot.unparsedPayQueryResult||slot.best&&canonicalJSON(slot.best)!==canonicalJSON(prior))throw capabilityError('PQ_ORIGINAL_RECONCILE_REQUIRED','Save the same retained query before reading again.');
      if(prior.queryResult)return Object.freeze({request,stored:true});
      if(!Object.hasOwn(prior,'queryResult')){
        const best=parsePQProgress({...prior,queryResult:null},original),next={...state,pqProgress:state.pqProgress.map(r=>r===prior?best:r)};guard();slot.best=best;
        try{await this.#writePQProgress(account,next);guard();const readback=await this.#read();guard();if(!readback.pqProgress?.some(r=>canonicalJSON(r)===canonicalJSON(best)))throw invalid();}
        catch(cause){this.#pqProgressStorageFailure(slot,cause);throw cause;}
      }
      slot.queryAwaitingResult=true;return Object.freeze({request,stored:false});
    });
  }
  savePQPayQueryPacket(account,hash,response){
    const slot=this.#pqProgressSlot(account,hash);
    if(slot.queryResponseUncaptured||slot.payQueryConflictPacket)throw capabilityError('PQ_PAY_QUERY_CAPTURE_UNCONFIRMED','Retain the first unresolved query; a callback cannot replace it.');
    if(!slot.firstPayQueryResponsePresent){slot.firstPayQueryResponsePresent=true;slot.firstPayQueryResponse=response;}
    slot.queryAwaitingResult=false;slot.queryResponseUncaptured=true;let captured;
    try{captured=capturePQPayQueryPacket(response);slot.queryResponseUncaptured=false;if(!slot.firstPayQueryCaptured){slot.firstPayQueryCaptured=captured;slot.firstPayQueryResponse=captured;}}
    catch(cause){if(!slot.firstRawPresent){slot.firstRawPresent=true;slot.firstRaw=cause;}throw cause;}
    slot.latestPayQueryResult=captured;slot.unparsedPayQueryResult=captured;
    return this.#mutate(async()=>{
      let state;try{state=await this.#read();}catch(cause){this.#pqProgressStorageFailure(slot,cause);throw cause;}
      const original=state.pqOriginals?.find(r=>r.account===account&&r.hash===hash),prior=state.pqProgress?.find(r=>r.account===account&&r.hash===hash);
      if(!original||prior?.version!==2||!Object.hasOwn(prior,'queryResult'))throw invalid();
      let best=this.#pqEffectiveProgress(prior,slot,original);
      try{best=mergePQPayQueryPacket(best,captured,original);}catch(cause){if(!slot.payQueryConflictPacket)slot.payQueryConflictPacket=captured;if(!slot.firstRawPresent){slot.firstRawPresent=true;slot.firstRaw=cause;}throw cause;}
      if(slot.unparsedPayQueryResult===captured)slot.unparsedPayQueryResult=null;slot.best=best;
      if(canonicalJSON(prior)===canonicalJSON(best))return Object.freeze({stored:true,status:best.status,changed:false});
      try{await this.#writePQProgress(account,{...state,pqProgress:state.pqProgress.map(r=>r===prior?best:r)});return Object.freeze({stored:true,status:best.status,changed:true});}
      catch(cause){this.#pqProgressStorageFailure(slot,cause);throw cause;}
    });
  }
  savePQPayQueryFailure(account,hash,cause){const slot=this.#pqProgressSlot(account,hash);slot.queryAwaitingResult=false;return this.savePQSubmissionFailure(account,hash,cause);}
  savePQAccountInitialSubmissionResult(account,hash,response){
    const slot=this.#pqProgressSlot(account,hash);if(slot.initialResponseSelected)throw capabilityError('PQ_INITIAL_RESPONSE_ALREADY_CAPTURED','Keep the first original response; duplicate callback cannot replace it.');slot.initialResponseSelected=true;slot.initialResponseUncaptured=true;
    // Raw PUBLIC response custody precedes UTF8/metadata parsing and late lock.
    // An unparseable response keeps the close barrier; never discard or retry.
    return this.savePQSubmissionResult(account,hash,{phase:'submission',response});
  }
  savePQMigrationSubmissionResult(account,hash,response){
    const slot=this.#pqProgressSlot(account,hash);if(slot.migrationResponseSelected)throw capabilityError('PQ_MIGRATION_RESPONSE_ALREADY_CAPTURED','Keep the first migration response; never replace or resend it.');slot.migrationResponseSelected=true;slot.migrationResponseUncaptured=true;
    return this.savePQSubmissionResult(account,hash,{phase:'submission',response});
  }
  async savePQSubmissionFailure(account,hash,cause){
    const slot=this.#pqProgressSlot(account,hash);slot.awaitingResult=false;if(!slot.firstRawPresent){slot.firstRawPresent=true;slot.firstRaw=cause;}
    return this.#mutate(async()=>{
      let state;try{state=await this.#read();}catch(error){this.#pqProgressStorageFailure(slot,error);throw error;}const original=state.pqOriginals?.find(r=>r.account===account&&r.hash===hash),prior=state.pqProgress?.find(r=>r.account===account&&r.hash===hash);if(!original||!prior)throw invalid();
      let best=slot.best??prior;if(prior.result)best=mergePQProgressResult(best,prior.result,original);slot.best=parsePQProgress({...best,firstCause:prior.firstCause??best.firstCause??pqProgressCause(slot.firstRaw)},original);
      if(canonicalJSON(prior)===canonicalJSON(slot.best))return Object.freeze({stored:true,status:prior.status});
      try{await this.#writePQProgress(account,{...state,pqProgress:state.pqProgress.map(r=>r===prior?slot.best:r)});return Object.freeze({stored:true,status:slot.best.status});}
      catch(error){this.#pqProgressStorageFailure(slot,error);throw error;}
    });
  }
  // Read observation, not broadcast admission. A pre-submission UNKNOWN must
  // not manufacture an outward-operation marker. Known observations are kept
  // in the existing progress journal and cannot regress to later UNKNOWN.
  async savePQTypedReadResult(account,hash,response){
    const slot=this.#pqProgressSlot(account,hash);let raw,retained;
    const first=!slot.firstTypedResponsePresent;if(first){slot.firstTypedResponsePresent=true;slot.firstTypedResponse=response;}
    try{
      retained=retainPQTypedHTTPResponse(response);slot.latestTypedResponse=retained;
      if(first){slot.firstTypedResponse=retained;slot.firstTypedResponseCopied=true;}
      raw=capturePQProgressResult({phase:'read',response:retained});slot.latestResult=raw;slot.unparsedResult=raw;
    }catch(cause){if(!slot.typedResponseUncaptured){slot.unverifiedTypedResponse=retained??response;slot.typedResponseUncaptured=true;}if(!slot.firstRawPresent){slot.firstRawPresent=true;slot.firstRaw=cause;}throw cause;}
    return this.#mutate(async()=>{
      let state;try{state=await this.#read();}catch(cause){this.#pqProgressStorageFailure(slot,cause);throw cause;}
      const original=state.pqOriginals?.find(r=>r.account===account&&r.hash===hash&&r.kind==='pq-typed-action');if(!original)throw invalid();
      const prior=state.pqProgress?.find(r=>r.account===account&&r.hash===hash);let next;
      try{let baseline=slot.best??prior??initialPQProgress(original);if(prior?.result)baseline=mergePQProgressResult(baseline,prior.result,original);next=mergePQProgressResult(baseline,raw,original);}catch(cause){if(!slot.firstRawPresent){slot.firstRawPresent=true;slot.firstRaw=cause;}throw cause;}
      if(slot.unparsedResult===raw)slot.unparsedResult=null;
      if(!prior&&!slot.beginAttempted&&next.status==='submission-unknown'){slot.latestResult=null;return Object.freeze({stored:false,status:'signed-unsubmitted',observationOnly:true});}
      slot.best=parsePQProgress({...next,firstCause:prior?.firstCause??next.firstCause??(slot.firstRawPresent?pqProgressCause(slot.firstRaw):null),storageCause:prior?.storageCause??next.storageCause??(slot.storageRawPresent?pqProgressCause(slot.storageRaw):null)},original);
      if(prior&&pqProgressCoreEqual(prior,slot.best))return Object.freeze({stored:true,status:prior.status,changed:false});
      const successor=pqProgressSuccessor(state);successor.pqProgress=prior?successor.pqProgress.map(r=>r===prior?slot.best:r):[...successor.pqProgress,slot.best];
      const reserved=pqPreparationReservedBytes(state);
      try{if(Buffer.byteLength(JSON.stringify(successor))+reserved>PRIVATE_FILE_MAX_BYTES)throw capabilityError('PQ_SUBMISSION_STORAGE_CAPACITY','Keep the original response; its protected progress cannot fit.');await this.#writePQProgress(account,successor);return Object.freeze({stored:true,status:slot.best.status,changed:true});}
      catch(cause){this.#pqProgressStorageFailure(slot,cause);throw cause;}
    });
  }
  async readPQProgress(account,hash,guard,includeOriginalOperationId=false){
    if(!ACCOUNT.test(account??'')||!HASH.test(hash??'')||typeof guard!=='function'||typeof includeOriginalOperationId!=='boolean')throw invalid();guard();const state=await this.#read();guard();
    // The operation identity must come from the very same original as the
    // progress. The default preserves the existing public projection shape.
    const withOriginal=(progress,original)=>includeOriginalOperationId?Object.freeze({...progress,operationId:original.operationId}):progress;
    const history=pqHistoryEntry(state,account,hash);if(history)return withOriginal(pqHistoryProgress(history,this.#pqTerminalResults.get(account+':'+hash)?.stored!==false),history.original);
    const pendingTerminal=this.#pqTerminalResults.get(account+':'+hash);if(pendingTerminal&&!pendingTerminal.stored)return withOriginal(pqHistoryProgress({original:pendingTerminal.original,finality:pendingTerminal.finality,progress:state.pqProgress?.find(r=>r.account===account&&r.hash===hash)??null},false),pendingTerminal.original);
    const original=state.pqOriginals?.find(r=>r.account===account&&r.hash===hash);if(!original)throw invalid();
    const actual=state.pqProgress?.find(r=>r.account===account&&r.hash===hash),slot=this.#pqProgressResults.get(account+':'+hash),best=this.#pqEffectiveProgress(actual,slot,original);
    return Object.freeze({account,hash,kind:original.kind,...(includeOriginalOperationId?{operationId:original.operationId}:{}),status:best?.status??(slot?.beginAttempted?'submission-unknown':'signed-unsubmitted'),...(best?.version===2?{submissionService:'pay'}:{}),storageConfirmed:!!actual&&!slot?.typedResponseUncaptured&&!slot?.initialResponseUncaptured&&!slot?.migrationResponseUncaptured&&!slot?.payResponseUncaptured&&!slot?.queryResponseUncaptured&&!slot?.payQueryConflictPacket&&!slot?.unparsedPayQueryResult&&!slot?.unparsedResult&&(!best||pqProgressCoreEqual(actual,best)),metadataConfirmed:!!actual&&!slot?.typedResponseUncaptured&&!slot?.initialResponseUncaptured&&!slot?.migrationResponseUncaptured&&!slot?.payResponseUncaptured&&!slot?.queryResponseUncaptured&&!slot?.payQueryConflictPacket&&!slot?.unparsedPayQueryResult&&!slot?.unparsedResult&&(!best||canonicalJSON(actual)===canonicalJSON(best)),localResultHeld:!!slot?.typedResponseUncaptured||!!slot?.latestResult||!!slot?.initialResponseUncaptured||!!slot?.migrationResponseUncaptured||!!slot?.payResponseUncaptured||!!slot?.latestPayQueryResult||!!slot?.queryResponseUncaptured,firstCause:best?.firstCause??(slot?.firstRawPresent?pqProgressCause(slot.firstRaw):null),storageCause:best?.storageCause??(slot?.storageRawPresent?pqProgressCause(slot.storageRaw):null),retryAuthorized:false,clearsOriginal:false,consensusFinality:false});
  }
  async flushPQProgressResult(account,hash,guard){
    if(typeof guard!=='function')throw invalid();const slot=this.#pqProgressSlot(account,hash);
    if(slot.typedResponseUncaptured)throw capabilityError('PQ_TYPED_RESPONSE_CAPTURE_UNCONFIRMED','Keep the first unverified original response; it cannot be reported stored, replaced or resent.');
    if(slot.queryResponseUncaptured||slot.payQueryConflictPacket)throw capabilityError('PQ_PAY_QUERY_CAPTURE_UNCONFIRMED','Keep the original query response and its unresolved conflict.');
    if(slot.payResponseUncaptured)throw capabilityError('PQ_PAY_RESPONSE_CAPTURE_UNCONFIRMED','Keep the first raw Pay packet; do not replace or resend it.');
    if(slot.initialResponseUncaptured)throw capabilityError('PQ_INITIAL_RESPONSE_CAPTURE_UNCONFIRMED','Keep the original initial response; it cannot be reported stored, replaced or resent.');
    if(slot.migrationResponseUncaptured)throw capabilityError('PQ_MIGRATION_RESPONSE_CAPTURE_UNCONFIRMED','Keep the original raw migration response; it cannot be reported stored, replaced or resent.');
    return this.#mutate(async()=>{
      guard();const state=await this.#read();guard();const original=state.pqOriginals?.find(r=>r.account===account&&r.hash===hash),prior=state.pqProgress?.find(r=>r.account===account&&r.hash===hash);if(!original||!prior&&!(original.kind==='pq-typed-action'&&slot.best&&slot.best.status!=='submission-unknown'))throw invalid();
      let best=slot.best??prior;if(slot.unparsedResult){best=mergePQProgressResult(best,slot.unparsedResult,original);slot.unparsedResult=null;}if(prior?.result)best=mergePQProgressResult(best,prior.result,original);
      if(slot.unparsedPayQueryResult){best=mergePQPayQueryPacket(best,slot.unparsedPayQueryResult,original);slot.unparsedPayQueryResult=null;}if(prior?.queryResult)best=mergePQPayQueryPacket(best,prior.queryResult,original);
      best=parsePQProgress({...best,firstCause:prior?.firstCause??best.firstCause??(slot.firstRawPresent?pqProgressCause(slot.firstRaw):null),storageCause:prior?.storageCause??best.storageCause??(slot.storageRawPresent?pqProgressCause(slot.storageRaw):null)},original);slot.best=best;
      if(!prior||canonicalJSON(prior)!==canonicalJSON(best)){guard();try{const next=pqProgressSuccessor(state);next.pqProgress=prior?next.pqProgress.map(r=>r===prior?best:r):[...next.pqProgress,best];if(original.kind==='pq-typed-action'){const reserved=pqPreparationReservedBytes(state);if(Buffer.byteLength(JSON.stringify(next))+reserved>PRIVATE_FILE_MAX_BYTES)throw capabilityError('PQ_SUBMISSION_STORAGE_CAPACITY','Keep the same result; protected progress capacity is unavailable.');}await this.#writePQProgress(account,next);}catch(cause){this.#pqProgressStorageFailure(slot,cause);throw cause;}}
      guard();return Object.freeze({account,hash,status:best.status,stored:true,retryAuthorized:false,clearsOriginal:false,consensusFinality:false});
    });
  }
  selectPQProgressOutcome(account,hash,observer){if(typeof observer!=='function')throw invalid();const slot=this.#pqProgressResults.get(account+':'+hash);return observer(slot?Object.freeze({...slot}):null);}
  assertPQFinalityCaptureReady(account,hash,guard){
    if(!ACCOUNT.test(account??'')||!HASH.test(hash??'')||typeof guard!=='function')throw invalid();guard();
    const slot=this.#pqProgressResults.get(account+':'+hash);
    if(slot?.typedResponseUncaptured||slot?.initialResponseUncaptured||slot?.migrationResponseUncaptured)throw capabilityError('PQ_TYPED_RESPONSE_CAPTURE_UNCONFIRMED','Keep the first unverified original response before verifying its terminal result.');
    guard();
  }
  // An existing readonly query may return after proof verification. Keep its
  // owner until raw response capture/save settles, so terminal archival cannot
  // orphan that late callback. This is not a durable outward-effect marker.
  async withPQReadObservation(account,hash,guard,action){
    if(typeof guard!=='function'||typeof action!=='function'||this.#pqClosing)throw invalid();guard();this.#assertPQTerminalStored(account);const slot=this.#pqProgressSlot(account,hash);if(slot.typedResponseUncaptured)throw capabilityError('PQ_TYPED_RESPONSE_CAPTURE_UNCONFIRMED','Keep the first unverified original response; no new observation can start.');if(slot.awaitingResult)throw capabilityError('PQ_SUBMISSION_RESULT_IN_PROGRESS','The original submission result is still in flight; preserve it before starting an observation.');if(slot.readsInFlight>0)throw capabilityError('PQ_ORIGINAL_OBSERVATION_IN_PROGRESS','The original observation is still running. Preserve it and wait; no replacement observation has started.');slot.observationEpoch=Object.freeze({});slot.readsInFlight=1;
    try{const state=await this.#read();guard();if(pqHistoryEntry(state,account,hash))throw capabilityError('PQ_READ_ALREADY_FINALIZED','The original is already retained in terminal history; do not start a replacement observation.');return await action();}finally{slot.readsInFlight--;}
  }
  /** Private DATA adoption only. No signature/broadcast, original removal or
   * consensus-finality transition. Exact target includes both headers/index. */
  savePQFinalityObservation(original,input){
    const row=parsePQFinalityRecord(input,original),key=pqFinalityRecordGeneration(row);
    const held=this.#pqFinalityResults.get(key);if(held){if(held.stored&&canonicalJSON({...held.row,storageCause:null})===canonicalJSON({...row,storageCause:null}))return this.#persistPQFinalityObservation(key,held);throw capabilityError('PQ_FINALITY_LOCAL_SAVE_REQUIRED','Save or reconcile the same held observation locally; do not run the verifier again.');}
    if(this.#pqFinalityResults.size>=64)throw invalid();const slot={row,stored:false,firstPresent:false,first:undefined};this.#pqFinalityResults.set(key,slot);
    return this.#persistPQFinalityObservation(key,slot);
  }
  #persistPQFinalityObservation(key,slot){
    // A fresh durability observation can fail even for a previously saved row.
    // Reserve the debt before queued IO; a failure must remain flushable.
    slot.stored=false;
    return this.#mutate(async()=>{
      try{
        const state=await this.#read(),original=pqAllOriginals(state).find(r=>r.account===slot.row.account&&r.hash===slot.row.hash);let row=parsePQFinalityRecord(slot.row,original);
        const existing=state.pqFinalityObservations??[],prior=existing.find(r=>pqFinalityRecordGeneration(r)===key);
        if(existing.some(r=>pqFinalityRecordsConflict(r,row)))throw capabilityError('PQ_FINALITY_TARGET_CONFLICT','Preserve both evidence generations; contradictory verified outcomes cannot replace the same target.');
        if(prior){
          const core=r=>canonicalJSON({...r,storageCause:null});if(core(prior)!==core(row))throw capabilityError('PQ_FINALITY_TARGET_CONFLICT','Preserve both evidence generations; a different observation cannot overwrite the same target.');
          row={...row,storageCause:prior.storageCause??row.storageCause};if(canonicalJSON(prior)===canonicalJSON(row)){slot.row=row;slot.stored=true;return Object.freeze({stored:true,changed:false,independentFinality:false,consensusFinality:false,nativeGrant:false,canRetry:false,clearsOriginal:false});}
        }
        if(!prior&&existing.length>=64)throw capabilityError('PQ_FINALITY_STORAGE_CAPACITY','Keep original evidence; the observation journal is full.');
        const next={...pqProgressSuccessor(state),schemaVersion:Math.max(10,state.schemaVersion),pqFinalityObservations:prior?existing.map(r=>r===prior?row:r):[...existing,row]};
        if(Buffer.byteLength(JSON.stringify(next))+1>PRIVATE_FILE_MAX_BYTES)throw capabilityError('PQ_FINALITY_STORAGE_CAPACITY','Keep original evidence; the private journal is full.');
        await this.#write(next);const readback=await this.#read();if(!readback.pqFinalityObservations?.some(r=>canonicalJSON(r)===canonicalJSON(row)))throw invalid();slot.row=row;slot.stored=true;
        return Object.freeze({stored:true,changed:true,independentFinality:false,consensusFinality:false,nativeGrant:false,canRetry:false,clearsOriginal:false});
      }catch(cause){if(!slot.firstPresent){slot.firstPresent=true;slot.first=cause;let value=cause;const d=cause&&typeof cause==='object'&&!nativeTypes.isProxy(cause)?Object.getOwnPropertyDescriptor(cause,'cause'):null;if(d&&Object.hasOwn(d,'value'))value=d.value;slot.row={...slot.row,storageCause:pqProgressCause(value&&typeof value==='object'&&nativeTypes.isProxy(value)?{}:value)};}throw cause;}
    });
  }
  flushPQFinalityObservation(account,hash,generationIdentity,guard){
    if(typeof guard!=='function')throw invalid();guard();const slot=this.#pqFinalityResults.get(generationIdentity);if(!slot||slot.row.account!==account||slot.row.hash!==hash||slot.stored)throw invalid();
    return this.#persistPQFinalityObservation(generationIdentity,slot);
  }
  async readPQFinalityObservations(account,hash,guard){
    if(!ACCOUNT.test(account??'')||!HASH.test(hash??'')||typeof guard!=='function')throw invalid();guard();const state=await this.#read();guard();
    const original=pqAllOriginals(state).find(r=>r.account===account&&r.hash===hash);if(!original)throw invalid();return freezePublic((state.pqFinalityObservations??[]).filter(r=>r.account===account&&r.hash===hash).map(r=>parsePQFinalityRecord(r,original)));
  }
  // This private transition accepts only the original live process token.
  // Raw JSON observations, renderer/RPC fields and saved manifests cannot call
  // it successfully. Original/progress/observations are archived, not deleted.
  adoptPQFinalityTerminal(original,token,guard){
    if(typeof guard!=='function')throw invalid();const finality=readPQVerifiedFinalityTerminal(token,original),key=original.account+':'+original.hash;
    let slot=this.#pqTerminalResults.get(key);
    if(slot&&(slot.token!==token||canonicalJSON(slot.finality)!==canonicalJSON(finality)))throw capabilityError('PQ_FINALITY_TARGET_CONFLICT','Retain the same original terminal result; a different token cannot replace it.');
    if(!slot){for(const [savedKey,saved]of this.#pqTerminalResults)if(saved.stored)this.#pqTerminalResults.delete(savedKey);if(this.#pqTerminalResults.size>=ORIGINAL_OWNER_LIMIT)throw invalid();slot=revisionedProgress(this,original.account,{original:parsePQOriginalRecord(original),token,finality,history:null,stored:false,firstPresent:false,first:undefined});this.#pqTerminalResults.set(key,slot);}
    slot.stored=false;
    return this.#mutate(async()=>{
      try{
        guard();const state=await this.#read();guard();const prior=pqHistoryEntry(state,original.account,original.hash),observed=state.pqFinalityObservations?.find(r=>pqFinalityRecordGeneration(r)===finality.generation),coreRecord=r=>canonicalJSON({...r,storageCause:null});
        if(!observed||coreRecord(observed)!==coreRecord(finality.record))throw invalid();
        const effectiveFinality=parsePQFinalityTerminalData({...finality,record:observed},original);
        if(prior){
          if(canonicalJSON(prior.original)!==canonicalJSON(slot.original)||canonicalJSON(prior.finality)!==canonicalJSON(effectiveFinality))throw invalid();
          slot.history=prior;
          // A post-replace readback failure may already have archived the fact.
          // Preserve that first sealed receipt and append only its first local
          // diagnostic, rather than losing the error or recreating a proof.
          if(prior.storageCause===null&&slot.firstPresent){const core={...pqFinalityHistoryCore(prior),storageCause:pqTerminalStorageCause(slot.first),previousSeal:prior.seal};slot.history=parsePQFinalityHistoryEntry({...core,seal:this.finalityProtection.seal(core)});guard();await this.#writePQProgress(original.account,{...state,pqHistory:state.pqHistory.map(r=>r===prior?slot.history:r)});}
        }else{
          const active=state.pqOriginals?.find(r=>r.account===original.account&&r.hash===original.hash),actualProgress=state.pqProgress?.find(r=>r.account===original.account&&r.hash===original.hash)??null,local=this.#pqProgressResults.get(key);
          const progress=this.#pqEffectiveProgress(actualProgress,local,slot.original)??(local?.firstRawPresent||local?.storageRawPresent?{...initialPQProgress(slot.original),firstCause:local.firstRawPresent?pqProgressCause(local.firstRaw):null,storageCause:local.storageRawPresent?pqProgressCause(local.storageRaw):null}:null);
          if(!active||canonicalJSON(active)!==canonicalJSON(slot.original)||owner(this).has(original.account)||state.preparations?.some(r=>r.account===original.account))throw invalid();
          if(state.pqFinalityObservations.some(r=>r.account===original.account&&r.hash===original.hash&&r.observation.status==='verifier-result-data'&&r.observation.reportedOutcome!==finality.record.observation.reportedOutcome))throw capabilityError('PQ_FINALITY_TARGET_CONFLICT','Different execution occurrences disagree. Preserve every target and original; do not choose a terminal outcome automatically.');
          if(local&&(local.typedResponseUncaptured||local.queryResponseUncaptured||local.payQueryConflictPacket||local.unparsedPayQueryResult||local.queryAwaitingResult||local.payResponseUncaptured||local.migrationResponseUncaptured||local.awaitingResult||local.unparsedResult||local.readsInFlight>0))throw capabilityError('PQ_FINALITY_SUBMISSION_RESULT_UNCONFIRMED','First settle the original submission or readonly response capture; finality must not discard its pending metadata.');
          if((state.pqHistory?.length??0)>=64)throw capabilityError('PQ_FINALITY_STORAGE_CAPACITY','Preserve original history; the terminal archive is full.');
          if(!slot.history||slot.firstPresent&&slot.history.storageCause===null){const core={version:1,original:slot.original,progress,finality:effectiveFinality,storageCause:slot.firstPresent?pqTerminalStorageCause(slot.first):null,previousSeal:null};if(typeof this.finalityProtection?.seal!=='function'||typeof this.finalityProtection?.verify!=='function')throw capabilityError('PQ_FINALITY_HISTORY_PROTECTION_UNAVAILABLE','Original OS-protected terminal storage is unavailable.');slot.history=parsePQFinalityHistoryEntry({...core,seal:this.finalityProtection.seal(core)});}
          else if(canonicalJSON(slot.history.progress)!==canonicalJSON(progress))throw capabilityError('PQ_FINALITY_TARGET_CONFLICT','Pending progress changed; preserve the same terminal archive without replacement.');
          const next={...state,schemaVersion:Math.max(11,state.schemaVersion),pqOriginals:state.pqOriginals.filter(r=>r!==active),pqProgress:(state.pqProgress??[]).filter(r=>r.account!==original.account||r.hash!==original.hash),pqHistory:[...(state.pqHistory??[]),slot.history]};
          const reserved=pqPreparationReservedBytes(state);
          if(Buffer.byteLength(JSON.stringify(next))+reserved+1>PRIVATE_FILE_MAX_BYTES)throw capabilityError('PQ_FINALITY_STORAGE_CAPACITY','Preserve original evidence; terminal history cannot fit.');
          guard();await this.#writePQProgress(original.account,next);
        }
        const readback=await this.#read(),actual=pqHistoryEntry(readback,original.account,original.hash);
        if(!actual||canonicalJSON(actual)!==canonicalJSON(slot.history)||readback.pqOriginals.some(r=>r.hash===original.hash)||readback.pqProgress.some(r=>r.hash===original.hash))throw invalid();
        guard();slot.stored=true;this.#pqProgressResults.delete(key);
        return Object.freeze({stored:true,status:actual.finality.status,originalRetained:true,outboxRetired:true,independentFinality:true,consensusFinality:true,nativeGrant:false,canRetry:false,clearsOriginal:false});
      }catch(cause){if(!slot.firstPresent){slot.firstPresent=true;slot.first=cause;}throw cause;}
    });
  }
  /** Main-only shutdown barrier. Read-only: never signs, submits, flushes or
   * turns an UNKNOWN original into a retry. Late results may still be saved. */
  assertPQProgressSafeToClose(){
    this.#pqClosing=true;
    return this.#mutate(async()=>{
      const state=await this.#read();
      for(const slot of this.#sessionCompletionSlots.values()){
        const actual=state.sessionOriginals?.find(r=>r.account===slot.account&&r.requestDigest===slot.digest);
        if(slot.intentAttempted){
          const matches=this.#completionMatches(slot,actual);slot.storageConfirmed=matches;
          if(matches)this.#completionConfirmed(slot,actual);
          if(!matches||!actual.completionSubmission.cleanupComplete)throw capabilityError('SESSION_COMPLETION_CLOSE_UNCONFIRMED','Preserve original completion intent, proof, body, response and failure metadata; save locally without retrying.');
        }
        if(slot.cleanupPresent&&slot.cleanupComplete!==true)throw capabilityError('SESSION_COMPLETION_CLOSE_UNCONFIRMED','The original completion cleanup debt remains unresolved.');
      }
      for(const slot of sessions(this).values())if(isV4Session(slot.record)){
        const actual=state.sessionOriginals?.find(r=>r.account===slot.record.account&&r.requestDigest===slot.record.requestDigest);
        if(slot.captured&&(!actual?.approval||canonicalJSON(actual.approval)!==canonicalJSON(slot.record.approval))||
           slot.pairBeginAttempted&&(!actual?.pairSubmission||actual.pairSubmission.originalBody!==slot.record.pairSubmission.originalBody)||
           slot.pairResponseCaptured&&(!slot.pairResponseSaved||actual?.pairSubmission?.responseOriginal!==slot.pairRawResponse)||
           slot.pairEntryAcknowledged&&!slot.pairResponseCaptured&&(!slot.firstRawPresent||!actual?.cleanupComplete)||
           slot.cleanupRawPresent&&!actual?.cleanupComplete)throw capabilityError('SESSION_PAIR_CLOSE_UNCONFIRMED','Preserve the original V4 entry, response or cleanup debt. Save locally; never resubmit.');
      }
      for(const slot of owner(this).values())if(PQ_ORIGINAL_KINDS.includes(slot.kind)&&(Object.hasOwn(slot,'pqMemberUnverified')||Object.hasOwn(slot,'pqRequestUnverified')||slot.pqMigrationParts&&Object.keys(slot.pqMigrationParts).length))throw capabilityError(slot.kind==='pq-account-initial'?'PQ_ACCOUNT_INITIAL_CLOSE_UNCONFIRMED':'PQ_NATIVE_MEMBER_CLOSE_UNCONFIRMED','Keep Wallet open; the original public result has not been confirmed saved. No replacement signing is permitted.');
      for(const slot of this.#pqTerminalResults.values())if(!slot.stored||!state.pqHistory?.some(r=>canonicalJSON(r)===canonicalJSON(slot.history)))throw capabilityError('PQ_FINALITY_CLOSE_UNCONFIRMED','Keep Wallet open; a verified terminal result has unconfirmed local storage.');
      for(const slot of this.#pqFinalityResults.values())if(!slot.stored||!state.pqFinalityObservations?.some(r=>canonicalJSON(r)===canonicalJSON(slot.row)))throw capabilityError('PQ_FINALITY_CLOSE_UNCONFIRMED','Keep Wallet open; a finality observation has unconfirmed local storage. Never resubmit or regenerate it.');
      for(const [key,slot] of this.#pqProgressResults){
        if(slot.readsInFlight>0)throw capabilityError('PQ_PROGRESS_CLOSE_UNCONFIRMED','An original readonly response has not finished capture; preserve its owner before closing.');
        const split=key.indexOf(':'),account=key.slice(0,split),hash=key.slice(split+1),original=state.pqOriginals?.find(r=>r.account===account&&r.hash===hash),actual=state.pqProgress?.find(r=>r.account===account&&r.hash===hash);
        if(!slot.best&&!slot.beginAttempted&&!slot.latestResult&&!slot.firstRawPresent&&!slot.storageRawPresent)continue;
        const best=original?this.#pqEffectiveProgress(actual,slot,original):null;
        if(slot.typedResponseUncaptured||slot.queryResponseUncaptured||slot.payQueryConflictPacket||slot.unparsedPayQueryResult||slot.queryAwaitingResult||slot.payConflictPacket||slot.payResponseUncaptured||slot.initialResponseUncaptured||slot.migrationResponseUncaptured||slot.awaitingResult||slot.unparsedResult||!original||!actual||!best||canonicalJSON(actual)!==canonicalJSON(best))throw capabilityError('PQ_PROGRESS_CLOSE_UNCONFIRMED','Keep Wallet open. An original result or its storage record is not yet confirmed; save locally without resubmitting.');
      }
      return Object.freeze({safe:true,retryAuthorized:false,clearsOriginal:false});
    });
  }
  async snapshot() { return (await this.#read()).records; }
  async resolutions() { return (await this.#read()).resolutions; }
  async assertNoSignedPayment(account){
    await this.assertNoPreparation(account);
    const records=(await this.#read()).signedPayments??[];
    if(records.some(record=>evmAddressFromYNX(record.account)===account))throw capabilityError("PAY_SIGNED_ORIGINAL_REQUIRES_REVIEW","A signed Pay original remains retained. Review its original hash and settlement; do not create a replacement transaction.");
  }
  async signedPayment(account,policy,guard){
    guard();const record=((await this.#read()).signedPayments??[]).find(value=>value.account===account);guard();
    return record?parseDesktopSignedPayRecord(canonicalJSON(record),account,policy,guard):null;
  }
  async retainSignedPayment(record,policy,guard,{forBroadcast=false}={}){
    const saved=parseDesktopSignedPayRecord(canonicalJSON(record),record.account,policy,guard);
    return this.#mutate(async()=>{
      guard();const state=await this.#read();guard();
      const prior=(state.signedPayments??[]).find(value=>value.account===saved.account);
      if(prior){if(canonicalJSON(prior)!==canonicalJSON(saved))throw invalid();return parseDesktopSignedPayRecord(canonicalJSON(prior),saved.account,policy,guard)}
      if(state.records.some(value=>value.account===evmAddressFromYNX(saved.account)))throw capabilityError("TRANSACTION_RESOLUTION_REQUIRED","The existing transaction must be resolved before signed Pay.");
      if((state.payHistory??[]).some(entry=>entry.record.account===saved.account&&entry.record.invoice.id===saved.invoice.id))throw capabilityError("PAY_INVOICE_ALREADY_PAID","This invoice already has a retained paid receipt.");
      const next=forBroadcast||state.schemaVersion>=4?paySuccessor(state):{...state,schemaVersion:3,signedPayments:state.signedPayments??[]};
      next.signedPayments=[...next.signedPayments,saved];
      if(next.schemaVersion>=4)next.payProgress=[...next.payProgress,payEntry(saved,!forBroadcast)];
      if(next.preparations)next.preparations=next.preparations.filter(x=>x.account!==evmAddressFromYNX(saved.account));
      await this.#write(next);guard();
      const readback=await this.signedPayment(saved.account,policy,guard);guard();
      if(!readback||canonicalJSON(readback)!==canonicalJSON(saved))throw invalid();return readback;
    });
  }
  async payHistory(account,policy,guard){
    guard();const state=await this.#read();guard();
    return (state.payHistory??[]).filter(entry=>entry.record.account===account).map(entry=>this.#verifiedPayEntry(entry,account,policy,guard));
  }
  async signedPayProgress(account,policy,guard){
    const slot=owner(this).get(evmAddressFromYNX(account));
    if(slot?.pay){guard();const record=parseDesktopSignedPayRecord(canonicalJSON(slot.pay),account,policy,guard);return {...payEntry(record,false),localRetention:originalRetention(slot)}}
    guard();const state=await this.#read();guard();const record=(state.signedPayments??[]).find(value=>value.account===account);
    if(!record)return null;
    return this.#verifiedPayEntry((state.payProgress??[]).find(entry=>entry.record.account===account)??payEntry(record),account,policy,guard);
  }
  #verifiedPayEntry(entry,account,policy,guard){
    const record=parseDesktopSignedPayRecord(canonicalJSON(entry.record),account,policy,guard);assertDesktopPayProgress(entry);guard();return structuredClone({...entry,record});
  }
  async #changePay(account,hash,policy,guard,change){
    return this.#mutate(async()=>{
      guard();const state=paySuccessor(await this.#read());guard();const entry=state.payProgress.find(value=>value.record.account===account&&value.record.transfer.hash===hash);
      if(!entry)throw invalid();this.#verifiedPayEntry(entry,account,policy,guard);change(entry,state);guard();
      await this.#write(state);guard();return structuredClone(entry);
    });
  }
  async claimSignedPayBroadcast(account,hash,policy,guard){
    return this.#changePay(account,hash,policy,guard,entry=>{
      if(entry.broadcastAttempted)throw capabilityError("PAY_ORIGINAL_CHECK_ONLY","Check the original transaction; no repeated payment broadcast is allowed.");
      entry.broadcastAttempted=true;
    });
  }
  async saveSignedPayEvidence(account,hash,evidence,policy,guard){
    return this.#changePay(account,hash,policy,guard,entry=>{
      assertDesktopPayEvidence(entry.record,evidence);
      if(entry.evidence&&canonicalJSON(entry.evidence)!==canonicalJSON(evidence))throw invalid();
      entry.evidence=structuredClone(evidence);
    });
  }
  async claimSignedPaySettlement(account,hash,policy,guard){
    return this.#changePay(account,hash,policy,guard,entry=>{
      if(!entry.evidence||entry.settlementAttempted||entry.settlement)throw capabilityError("PAY_ORIGINAL_RECEIPT_CHECK_ONLY","Read the original settlement receipt; do not submit another result.");
      entry.settlementAttempted=true;
    });
  }
  async saveSignedPaySettlement(account,hash,settlement,policy,guard){
    return this.#changePay(account,hash,policy,guard,entry=>{
      const verified=parseDesktopPaySettlement(settlement,entry.record,entry.evidence);
      if(entry.settlement&&canonicalJSON(entry.settlement)!==canonicalJSON(verified))throw invalid();
      entry.settlement=verified;
    });
  }
  async archiveSignedPay(account,hash,policy,guard){
    return this.#mutate(async()=>{
      guard();const state=paySuccessor(await this.#read());guard();const prior=state.payHistory.find(entry=>entry.record.account===account&&entry.record.transfer.hash===hash);
      if(prior)return this.#verifiedPayEntry(prior,account,policy,guard);
      const entry=state.payProgress.find(entry=>entry.record.account===account&&entry.record.transfer.hash===hash);
      if(!entry||!entry.settlement||!entry.evidence)throw invalid();this.#verifiedPayEntry(entry,account,policy,guard);
      // One existing private-file replacement atomically links history, the paid
      // invoice marker, and release of the active original. No second vault or
      // transient deletion window can lose a verified receipt.
      state.payHistory.push(entry);state.payProgress=state.payProgress.filter(value=>value!==entry);
      state.signedPayments=state.signedPayments.filter(record=>record.transfer.hash!==hash);guard();await this.#write(state);guard();
      const readback=(await this.payHistory(account,policy,guard)).find(value=>value.record.transfer.hash===hash);
      if(!readback||canonicalJSON(readback)!==canonicalJSON(entry))throw invalid();return readback;
    });
  }
  async #read(filePath = this.filePath) {
    let handle, failed = false, stage = "probe", failure;
    try {
      await this.filePolicy.available(filePath);
      stage = "open";
      handle = await this.io.open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      stage = "inspect";
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > PRIVATE_FILE_MAX_BYTES) throw invalid();
      await this.filePolicy.assertPrivate(filePath, stat);
      const state=parseState(JSON.parse(await readBoundedPrivateFile(handle)));
      for(const entry of state.pqHistory??[]){if(typeof this.finalityProtection?.verify!=='function')throw invalid();this.finalityProtection.verify(pqFinalityHistoryCore(entry),entry.seal);if(entry.previousSeal!==null)this.finalityProtection.verify({...pqFinalityHistoryCore(entry),storageCause:null,previousSeal:null},entry.previousSeal);}
      if(filePath===this.filePath)observedJournalFiles.add(this.#observationKey);
      return structuredClone(state);
    } catch (error) { failed = true; const code=error&&typeof error==='object'&&!nativeTypes.isProxy(error)?Object.getOwnPropertyDescriptor(error,'code'):null; if (code&&Object.hasOwn(code,'value')&&code.value === "ENOENT" && stage === "open" && !handle && filePath === this.filePath && !observedJournalFiles.has(this.#observationKey)) return empty(); failure=invalid();Object.defineProperty(failure,'cause',{value:error});throw failure; }
    finally { try { await handle?.close(); } catch (cleanupCause) { if (failure)Object.defineProperty(failure,'cleanupCause',{value:cleanupCause});else if (!failed){const error=invalid();Object.defineProperty(error,'cause',{value:cleanupCause});throw error;} } }
  }
  async add(intent, { retry = false } = {}) {
    this.#assertPQTerminalStored(intent.account);
    validateIntent({ ...intent, attempts: 1 });
    if (intent.raw === null) throw invalid(); // Only the explicit V1 read can yield a no-raw pending entry.
    return this.#mutate(async () => {
      const state = await this.#read(), prior = state.records.find(item => item.account === intent.account);
      if(state.pqOriginals?.some(x=>x.account===intent.account)||state.preparations?.some(x=>x.account===intent.account&&PQ_ORIGINAL_KINDS.includes(x.kind)))throw capabilityError('TRANSACTION_SIGNING_RESULT_UNKNOWN','An original PQ operation is unresolved. Do not send a replacement.');
      if((state.signedPayments??[]).some(record=>evmAddressFromYNX(record.account)===intent.account))throw capabilityError("PAY_SIGNED_ORIGINAL_REQUIRES_REVIEW","The retained signed Pay original must be reviewed before another broadcast.");
      if (prior) {
        const { attempts, ...original } = prior;
        if (!retry || capabilityFingerprint(original) !== capabilityFingerprint(intent)) throw capabilityError("TRANSACTION_RESOLUTION_REQUIRED", "A previous transaction for this account is still unresolved.");
        if (attempts >= Number.MAX_SAFE_INTEGER) throw invalid(); prior.attempts++;
      } else {
        if (retry || state.resolutions.some(entry => entry.intent.hash === intent.hash)) throw invalid();
        state.records.push({ ...intent, attempts: 1 });
      }
      if(state.preparations)state.preparations=state.preparations.filter(x=>x.account!==intent.account);
      await this.#write(state);
    });
  }
  async reject(hash, account, proof) {
    return this.#mutate(async () => {
      const state = await this.#read(), intent = state.records.find(item => item.hash === hash);
      if (!intent || intent.account !== account || intent.attempts !== 1) throw invalid();
      validateRejection(proof, intent.origin);
      state.records = state.records.filter(item => item.hash !== hash); state.rejections.push({ intent, proof }); await this.#write(state);
    });
  }
  // Same-process readback only: a missing or conflicting row never proves
  // that a rejection write did not commit and never authorizes a retry.
  confirmOriginalRejection(intent,proof,current){
    if(typeof current!=='function')throw invalid();
    return this.#mutate(async()=>{
      current();const state=await this.#read();current();
      const rows=state.rejections.filter(row=>row.intent.account===intent.account&&row.intent.hash===intent.hash);
      if(rows.length!==1||state.records.some(row=>row.account===intent.account)||state.preparations?.some(row=>row.account===intent.account)||state.resolutions.some(row=>row.intent.hash===intent.hash))return false;
      const same=canonicalJSON(rows[0].intent)===canonicalJSON({...intent,attempts:1})&&canonicalJSON(rows[0].proof)===canonicalJSON(proof);
      current();return same;
    });
  }
  async resolve(hash, account, receipt, capabilities, current = () => {}) {
    if(typeof current!=="function")throw invalid();
    return this.#mutate(async () => {
      current();const state = await this.#read();current();const record = state.records.find(item => item.hash === hash);
      if (!record || record.account !== account) throw invalid();
      const model = parseFeeModel(capabilities ?? record.capabilities), evidence = assertIntentReceipt(record, receipt, model);current();
      state.records = state.records.filter(item => item.hash !== hash); state.resolutions.push({ intent: record, receipt: evidence, capabilities: model }); await this.#write(state);current();
    });
  }
  #mutate(action) { const result = this.#mutations.then(action); this.#mutations = result.catch(() => {}); return result; }
  async #write(state, beforeReplace = null) {
    const directory = path.dirname(this.filePath), temporary = `${this.filePath}.${randomUUID()}.tmp`;
    let file;
    try {
      parseState(state); const encoded = `${JSON.stringify(state)}\n`;
      if (Buffer.byteLength(encoded)+sessionV4ReservedBytes(state)+pqPreparationReservedBytes(state)+pqCoreResponseReservedBytes(state)+pqPayReservedBytes(state) > PRIVATE_FILE_MAX_BYTES) throw capabilityError('SESSION_ORIGINAL_STORAGE_CAPACITY','Keep every original and its reserved result space. No new effect may start.');
      await this.filePolicy.directory(directory);
      file = await this.io.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      await this.filePolicy.protect(temporary);
      await file.writeFile(encoded, "utf8"); await file.sync(); await file.close(); file = null;
      if (capabilityFingerprint(await this.#read(temporary)) !== capabilityFingerprint(state)) throw invalid();
      beforeReplace?.();
      // Publication may commit even if its acknowledgement is lost.
      observedJournalFiles.add(this.#observationKey);
      await this.filePolicy.replace(temporary, this.filePath);
      if (capabilityFingerprint(await this.#read()) !== capabilityFingerprint(state)) throw invalid();
    } catch (cause) {
      throw Object.assign(capabilityError("TRANSACTION_JOURNAL_WRITE_FAILED", "The transaction journal could not be saved durably. No new broadcast may start; preserve any existing unresolved entry."),{cause});
    } finally {
      try{await file?.close()}catch{}
      // An uncertain pathname may now name a different directory. Keep the
      // private staged original until an owned directory-relative cleanup exists.
    }
  }
}
