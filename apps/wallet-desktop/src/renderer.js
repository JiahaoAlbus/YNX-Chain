import {createLegacyRecordsUI} from './legacy-records-ui.mjs';
const localAccountQA=window.ynxWallet.localAccountQA===true;
if(localAccountQA)document.body.dataset.localAccountQa='true';
if(localAccountQA && window.ynxWallet.localLedger===true)document.body.dataset.localLedger='true';
let legacyRecords=null;
import {mountLocalWalletRecordsUI,mountRuntimeReadinessUI} from './local-wallet-records-ui.mjs';
import {mountWalletClientIntake} from './wallet-client-intake-ui.mjs';
let localRecordsUI=null,runtimeReadinessUI=null,clientIntakeUI=null;
import {createWalletConnectDeleteStatusUI} from './walletconnect-delete-status-ui.mjs';
import {nativeAmountDraftIssue} from './native-amount-draft-ui.mjs';
import {createDesktopAgentDelegationsRenderer} from './desktop-agent-delegations-renderer.mjs';
import {createDesktopPQTransferSummary} from './desktop-pq-transfer-summary.mjs';
import {mountNativePayProductUI} from './native-pay-product-ui.mjs';
import {desktopNetworkDisplay} from './desktop-network-display.mjs';
import {createDesktopTransactionHistoryUI} from './desktop-transaction-history-ui.mjs';
import {createOriginalRecoveryUI} from './original-recovery-ui.mjs';
import {createApprovedDesktopUI} from './approved-desktop-ui.mjs';
let desktopUI=null;
let transferReviewSummaryUI=null;
let nativePayProductUI=null;
let desktopHistoryUI=null;
let originalRecoveryUI=null;
let accountStatusObserved=false;
import {bindDeviceFinalizationUI} from './wallet-device-finalization-ui.mjs';
import { ApprovalReviewQueue } from "./approval-review-queue.mjs";
import {createAITaskReviewQueueObserver} from './wallet-ai-task-review-queue.mjs';
import {bindDeviceRegistrationUI} from './wallet-device-registration-ui.mjs';
import { formatApprovalReview } from "./approval-review-display.mjs";
import {appendPQBroadcastActions} from './wallet-pq-broadcast-ui.mjs';
import {appendPQFinalityActions} from './wallet-pq-finality-ui.mjs';
import {mountWalletIDEIdentityPanel} from './wallet-ide-identity-panel.mjs';
import {mountWalletProjectControlPanel} from './wallet-project-control-panel.mjs';
import { createPasswordVaultUI } from "./password-vault-ui.mjs";
import { createReceiveCodeUI } from "./native-receive-code-ui.mjs";
import { createReceiveReadQueue } from "./receive-read-queue.mjs";
import { createPaymentRecipientUI } from "./native-payment-recipient-ui.mjs";
import { createTransactionHistoryUI } from "./transaction-history-ui.mjs";
import { projectTransactionResolution, projectPendingTransactions,projectOriginalSignatureRead,projectPQOriginalObservation,projectPQEthereumNodeObservation } from "./transaction-resolution-display.mjs";
import {createPQTransferReviewUI} from './wallet-pq-transfer-ui.mjs';
const pqTransferReviewUI=createPQTransferReviewUI({api:window.ynxWallet,getKeyState:()=>keyState,getDraftRevision:()=>paymentDraftRevision});
import {createPQTypedActionReviewUI} from './wallet-pq-typed-action-ui.mjs';
const pqTypedActionReviewUI=createPQTypedActionReviewUI({api:window.ynxWallet,getKeyState:()=>keyState});
import {createPQMigrationReviewUI} from './wallet-pq-migration-ui.mjs';
const pqMigrationReviewUI=createPQMigrationReviewUI({api:window.ynxWallet,getKeyState:()=>keyState});
import {createPQRevocationReviewUI} from './wallet-pq-revocation-ui.mjs';
import {appendPQOriginalRecoveryActions} from './wallet-pq-original-recovery-ui.mjs';
import {appendPQProgressActions} from './wallet-pq-progress-ui.mjs';
const pqRevocationReviewUI=createPQRevocationReviewUI({api:window.ynxWallet,getKeyState:()=>keyState});
import {createPQKeyPreparationUI} from './wallet-pq-key-ui.mjs';
import {createPQAccountInitialUI,appendPQAccountInitialReviewAction} from './wallet-pq-account-initial-ui.mjs';
const pqKeyPreparationUI=createPQKeyPreparationUI({api:window.ynxWallet,getKeyState:()=>keyState});
const pqAccountInitialUI=createPQAccountInitialUI({api:window.ynxWallet,getKeyState:()=>keyState});
import {mountLocalPair} from './pq-local-recovery-ui.mjs';
const localPairUI=mountLocalPair({api:window.ynxWallet,getKeyState:()=>keyState});
import {createPQBackupUI} from './pq-backup-ui.mjs';
const pqBackupUI=createPQBackupUI({api:window.ynxWallet,getKeyState:()=>keyState});
import {createRegisteredPQRestoreUI} from './wallet-pq-restore-ui.mjs';
const pqRegisteredRestoreUI=createRegisteredPQRestoreUI({api:window.ynxWallet,getKeyState:()=>keyState});
import {createSessionRecoveryUI} from './wallet-session-recovery-ui.mjs';
const sessionRecoveryUI=createSessionRecoveryUI({api:window.ynxWallet,getKeyState:()=>keyState});
import { createReceiveShareUI } from "./receive-share-ui.mjs";
import { createNativeContractUI } from "./native-contract-ui.mjs";
import { createInvoiceReferenceUI } from "./wallet-invoice-reference-ui.mjs";
import {mountDesktopPayUI} from "./wallet-pay-ui.mjs";
import { setWalletCopy } from "./wallet-locale.mjs";
import { createRecipientScanUI } from "./native-recipient-scan-ui.mjs";
import {createRecipientCameraUI,captureRecipientFrame} from "./native-recipient-camera-ui.mjs";
import {createQRFileInput} from "./qr-file-input.mjs";
import {renderPermissionError} from "./permission-error-ui.mjs";
import {ADDRESS_ONLY_CONNECTION_NOTICE} from './wallet-locale-permissions.mjs';
import {createTransferAttemptUI} from "./transfer-attempt-ui.mjs";
import {renderTransferPreparationError} from './transfer-preparation-error-ui.mjs';
import {createMnemonicUI,createMnemonicImportUI} from './mnemonic-ui.mjs';
let ideIdentityUI;
let projectControlUI;

// Explicit product copy only; never pass an original request/value container.
function copyUI(node,key,values={}){if(typeof setWalletCopy==="function")setWalletCopy(node,key,values);else node.textContent=key.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g,(match,name)=>Object.hasOwn(values,name)?String(values[name]):match)}
function showAccountError(node,error){if(error?.code==="ACCOUNT_STATUS_TIMEOUT")copyUI(node,"Account status read timed out. Try again.");else if(error?.code==="ACCOUNT_STATUS_BUSY")copyUI(node,"Earlier account reads are still running. Try again after they finish.");else if(!renderPermissionError(node,error))node.textContent=`${error.code}: ${error.message}`}

const receiveReadQueue=createReceiveReadQueue();
const receiveCodeUI = createReceiveCodeUI({
  readQueue:receiveReadQueue,
  canvas: document.querySelector("#receive-qr"),
  status: document.querySelector("#receive-qr-status"),
  requestCode: account => window.ynxWallet.receiveCode(account),
  exportButton: document.querySelector("#download-receiving-png"),
  getContext:()=>({open:document.querySelector("#receive-sheet").open,account:accountState?.ynxAccount,canonicalAccount:accountState?.account,keyRevision:keyState.revision}),
  savePNG:(dataURL,fileName)=>{const anchor=document.createElement("a");anchor.href=dataURL;anchor.download=fileName;document.body.append(anchor);try{anchor.click()}finally{anchor.remove()}},
});
document.querySelector("#download-receiving-png")?.addEventListener("click",()=>receiveCodeUI.exportPNG());
const transferAttemptUI=createTransferAttemptUI({node:document.querySelector("#transfer-attempt-status"),getAccount:()=>activeAccount,request:account=>window.ynxWallet.transferAttempts?.(account)});
window.ynxWallet.onTransferAttempt?.(record=>transferAttemptUI.receive(record));
let receivingClipboardWrites=Promise.resolve();
function writeReceivingClipboard(value,isCurrent=()=>true){
  const pending=receivingClipboardWrites.catch(()=>{}).then(async()=>{if(!isCurrent())return false;await navigator.clipboard.writeText(value);return true});
  receivingClipboardWrites=pending;return pending;
}
const receiveShareUI=createReceiveShareUI({
  readQueue:receiveReadQueue,
  getContext:()=>({open:document.querySelector("#receive-sheet").open,account:accountState?.ynxAccount,canonicalAccount:accountState?.account,keyRevision:keyState.revision}),
  requestCode:account=>window.ynxWallet.receiveCode(account),
  writeClipboard:writeReceivingClipboard,
  selectAddress:()=>document.querySelector("#receive-address").select(),
  report:value=>{copyUI(document.querySelector("#receive-status"),value)},
});

let keyState = { locked: true, unlockAvailable: false, authenticating: false };
let originalAdmissionState={phase:'not-supplied',available:false,busy:false,revision:-1,hasReview:false};
let pendingOriginalAdmissionState=null,originalAdmissionRefreshTuple=null;
const admissionSecurityTuple=state=>JSON.stringify([state.account,state.revision,state.locked,state.authenticating,state.unlockExpiresAt]);
function renderOriginalAdmission(payload){
  const state=payload?.ok===true?payload.value:payload;
  if(!state||!Number.isSafeInteger(state.revision)||state.revision<originalAdmissionState.revision)return;
  if(Number.isSafeInteger(state.securityRevision)&&Number.isSafeInteger(keyState.revision)&&(state.securityRevision!==keyState.revision||state.account!==keyState.account)){
    if(state.securityRevision>keyState.revision&&(!pendingOriginalAdmissionState||state.revision>=pendingOriginalAdmissionState.revision))pendingOriginalAdmissionState=state;
    return;
  }
  originalAdmissionState=state;
  const facts=document.querySelector('#original-admission-facts');
  facts.replaceChildren();facts.hidden=!state.review;
  if(state.review)for(const [label,value] of [['Application / 应用',state.review.applicationId],['Service / 服务',state.review.service],['Gateway / 网关',state.review.gatewayOrigin],['Consumer build / 客户端版本',state.review.consumerManifestDigest],['Gateway build / 网关版本',state.review.gatewayManifestDigest],['Registry / 注册表',state.review.registryDigest],['Instance / 实例',state.review.instanceId],['Current reference / 当前引用',state.review.currentReference],['Deadline / 截止时间',new Date(state.review.expiresAtMs).toISOString()]]){
    const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=String(value??'—');facts.append(dt,dd);
  }
  const copy={
    'not-supplied':'原始凭据及受保护通道尚未供给 / Original admission and protected channel not supplied.',
    review:'请审查 Developer 服务入口请求。不授权账户或项目 / Review Developer service entry only.',
    acquiring:'正在核对原发布者 / Checking original custodian…',
    launching:'正在打开本次批准的 Developer 实例 / Opening the approved Developer instance…',
    publishing:'正在保存原接入结果 / Saving original admission result…',
    delivering:'正在等待本次结果回执 / Waiting for this exact delivery acknowledgement…',
    acknowledged:'本次交付已确认；不代表账户或工具已授权 / Delivery acknowledged, not account or tools permission.',
    retired:'本次服务接入已到期或结束；原记录保留 / This service admission expired or ended; records retained.',
    cancelled:'已取消；不会自动发布或重试 / Cancelled; no automatic publication or retry.',
    unknown:'结果未知，请保留原记录；不会重新发布 / Outcome unknown; original records retained, no retry.',
    failed:'连接操作失败；未宣称接通 / Connection operation failed; not connected.',
  };
  const progress={pending:'签名操作已进入，结果未确认 / Signing entered, outcome unconfirmed.',UNKNOWN:'结果未知，禁止自动重试 / Unknown; no automatic retry.',signed:'已签名，尚未交付 / Signed, not delivered.',entered:'已开始交付，尚未确认 / Delivery entered, unconfirmed.',acknowledged:'交付回执已确认 / Delivery acknowledged.'};
  const recovery=state.recovery;
  if(recovery?.state==='read'){
    for(const [rows,limit] of [[recovery.records,32],[recovery.runtimeRecords,64]])if(Array.isArray(rows)&&rows.length<=limit)for(const row of rows){
      const label=row.requestNonce?'服务接入记录 / Admission record':'运行结果记录 / Runtime record';
      const phase=row.deliveryState??row.state;if(!Object.hasOwn(progress,phase))continue;
      const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=progress[phase];facts.append(dt,dd);facts.hidden=false;
    }
  }
  const suffix=recovery?.state==='read'?'':recovery?.state==='locked'?' 状态查询需解锁 / Unlock for protected status readback.':' 受保护的恢复查询尚不可用，不能确定是否有记录 / Protected recovery readback unavailable; record inventory is unknown.';
  const missingSupply={
    AUTH_IDENTITY_IDE_EXTERNAL_ORIGINALS_NOT_PROTECTED:'原生接口已具备，但合法授权原件尚未配置；未签名、未激活 / Native interface present; protected authorization originals are not configured. Nothing signed or activated.',
    AUTH_IDENTITY_ORIGINAL_PROFILE_NOT_SUPPLIED:'尚未提供原授权配置；不会用临时配置代替 / Original authorization profile not supplied; no substitute profile will be used.',
    ADMISSION_SUMMARY_NOT_SUPPLIED:'受保护记录查询不可用；不能判断是否已有操作 / Protected record readback unavailable; existing operation state is unknown.',
    WALLET_SERVICE_ADMISSION_NOT_SUPPLIED:'服务授权来源尚未就绪；不会自动重试 / Original service authorization source unavailable; no automatic retry.',
  };
  const supplyMessage=Object.hasOwn(missingSupply,state.unavailableReason)?missingSupply[state.unavailableReason]:null;
  document.querySelector('#original-admission-status').textContent=(state.phase==='unknown'?copy.unknown:state.preparing?'正在准备本次审查 / Preparing this review…':supplyMessage??copy[state.phase]??copy.failed)+suffix;
  document.querySelector('#original-admission-review').disabled=(state.canPrepareReview===undefined?!state.available:!state.canPrepareReview)||state.busy||state.preparing||state.outcomeUnknown||state.cleanupIncomplete||recovery?.unresolved===true||keyState.locked;
  const approve=document.querySelector('#original-admission-approve');approve.hidden=!state.hasReview;approve.disabled=state.busy||keyState.locked||state.phase!=='review';
  document.querySelector('#original-admission-cancel').hidden=!state.hasReview&&!state.busy;
}
async function originalAdmissionAction(method,arg){
  const selectedSecurity=admissionSecurityTuple(keyState);
  try{const result=await window.ynxWallet[method](arg);if(selectedSecurity!==admissionSecurityTuple(keyState))return;if(result?.ok)renderOriginalAdmission(result);else if(originalAdmissionState.phase!=='unknown'){if(originalAdmissionState.unavailableReason)renderOriginalAdmission(originalAdmissionState);else document.querySelector('#original-admission-status').textContent='操作未完成；不会自动重试 / Operation incomplete; no automatic retry.';}}
  catch{if(selectedSecurity===admissionSecurityTuple(keyState)&&originalAdmissionState.phase!=='unknown')document.querySelector('#original-admission-status').textContent='交付通道不可用 / Delivery channel unavailable.';}
}
function updateOriginalAdmissionSecurity(previous,state){
  const tuple=admissionSecurityTuple(state);
  if(tuple!==admissionSecurityTuple(previous)){
    // Clear old facts synchronously even if the real cleanup remains pending.
    renderOriginalAdmission({revision:originalAdmissionState.revision,securityRevision:state.revision,account:state.account,locked:state.locked,phase:'retired',available:false,hasReview:false,busy:false,canPrepareReview:false,recovery:{state:state.locked?'locked':'not-read',records:null,runtimeRecords:null,unresolved:null}});
  }
  const pending=pendingOriginalAdmissionState;
  if(pending&&pending.securityRevision===state.revision&&pending.account===state.account){pendingOriginalAdmissionState=null;renderOriginalAdmission(pending);}
  else if(pending&&pending.securityRevision<=state.revision)pendingOriginalAdmissionState=null;
  if(tuple!==originalAdmissionRefreshTuple){
    originalAdmissionRefreshTuple=tuple; // Reserve BEFORE requesting a notifying guarded read.
    if(!state.locked&&!state.authenticating&&window.ynxWallet.originalAdmissionStatus)void originalAdmissionAction('originalAdmissionStatus');
  }
}
document.querySelector('#original-admission-review').addEventListener('click',()=>originalAdmissionAction('originalAdmissionReview'));
document.querySelector('#original-admission-approve').addEventListener('click',()=>originalAdmissionAction('originalAdmissionConfirm',originalAdmissionState.review?.id));
document.querySelector('#original-admission-cancel').addEventListener('click',()=>originalAdmissionAction('originalAdmissionCancel'));
window.ynxWallet.onOriginalAdmissionState?.(renderOriginalAdmission);
let activeAccount = null;
let accountState = null, passwordUI;
let accountViewRevision = 0;
let securityViewRevision = 0;
const invoiceSheet=document.querySelector("#invoice-sheet");
const invoiceUI=createInvoiceReferenceUI({
  getContext:()=>({open:invoiceSheet.open,account:accountState?.account,keyRevision:keyState.revision}),
  request:reference=>window.ynxWallet.invoiceReference(reference),
  requestQR:input=>window.ynxWallet.invoiceReferenceQR(input),
  applyReference:id=>{document.querySelector("#invoice-reference").value=id;document.querySelector("#invoice-reference").focus()},
  render:({busy,result,error,notice})=>{
    document.querySelector("#check-invoice").disabled=busy;
    copyUI(document.querySelector("#invoice-status"),notice??(busy?"Checking the invoice reference…":error??(result?"Service response received. This is not a trusted signed invoice or payment receipt.":"")));
    const facts=document.querySelector("#invoice-facts");facts.replaceChildren();
    if(!result)return;
    const invoice=result.invoice;
    for(const [label,value] of [["Invoice",invoice.id],["Selected account",nativeAccountLabel(result.account)],["Reported merchant",invoice.merchant],["Reported recipient",invoice.payoutAddress],["Reported amount",`${invoice.amount} YNXT`],["Expires",invoice.dueAt],["Service status",invoice.status],["Source",result.source]]){
      const dt=document.createElement("dt"),dd=document.createElement("dd");copyUI(dt,label);dd.dir="ltr";dd.textContent=value;facts.append(dt,dd);
    }
  },
});
function clearInvoiceInput(){invoiceQR.invalidate();invoiceUI.clear()}
document.querySelector("#open-invoice").addEventListener("click",()=>{if(localAccountQA||!accountState?.account)return;clearInvoiceInput();invoiceSheet.showModal();document.querySelector("#invoice-reference").focus()});
document.querySelector("#invoice-form").addEventListener("submit",event=>{event.preventDefault();void invoiceUI.check(document.querySelector("#invoice-reference").value)});
document.querySelector("#invoice-reference").addEventListener("input",clearInvoiceInput);
const invoiceQR=createQRFileInput({document,selector:"#invoice-qr",onClick:()=>invoiceUI.captureQRSelection(),onCancel:()=>invoiceUI.clear(),onChange:file=>{
  void invoiceUI.importSelectedQR(async()=>{if(!file||!["image/png","image/jpeg","image/webp"].includes(file.type)||file.size<1||file.size>10*1024*1024)throw new Error("Invalid QR image");const bytes=await file.arrayBuffer();if(bytes.byteLength!==file.size)throw new Error("Changed QR image");return {mimeType:file.type,bytes}});
}});
invoiceSheet.addEventListener("close",clearInvoiceInput);invoiceSheet.addEventListener("cancel",clearInvoiceInput);
const contractSheet = document.querySelector("#contract-sheet");
const contractUI = createNativeContractUI({
  getContext: () => ({open: contractSheet.open, account: accountState?.account ?? null, keyRevision: keyState.revision}),
  request: input => window.ynxWallet.nativeContract(input),
  render: ({busy, result, error}) => {
    document.querySelector("#lookup-contract").disabled = busy;
    document.querySelector("#read-contract").disabled = busy;
    copyUI(document.querySelector("#contract-status"),busy ? "Reading from YNX Testnet…" : error ?? (result ? "Read-only response verified. No transaction was signed or submitted." : ""));
    const facts = document.querySelector("#contract-facts"), methods = document.querySelector("#contract-methods"), output = document.querySelector("#contract-result");
    facts.replaceChildren(); methods.replaceChildren(); output.textContent = ""; output.hidden = true;
    if (!result) return;
    const artifact = result.artifact ?? result.read.artifact;
    const rows = [["Contract", artifact.name], ["Address", artifact.address], ["Runtime", artifact.runtimeMode], ["Source hash", artifact.sourceHash], ["Bytecode hash", artifact.deployedBytecodeHash]];
    if (artifact.auditHash) rows.push(["Record audit hash", artifact.auditHash], ["Last updated height", String(artifact.lastUpdatedHeight)]);
    if (result.read) rows.push(["As of", result.read.asOf], ["Endpoint", result.read.origin], ["Opcode steps", String(result.read.opcodeStepCount ?? "Not applicable")]);
    for (const [label, value] of rows) { const dt = document.createElement("dt"), dd = document.createElement("dd"); copyUI(dt,label);dd.dir="ltr";if(label==="Opcode steps"&&result.read.opcodeStepCount==null)copyUI(dd,"Not applicable");else dd.textContent=value;facts.append(dt, dd); }
    for (const method of result.methods ?? []) {
      const button = document.createElement("button"); button.type = "button";
      if(method.inputCount)copyUI(button,"{signature} — encoded arguments required",{signature:method.signature});else{button.textContent=method.signature;button.dir="ltr";}
      button.addEventListener("click", () => { contractUI.clear(); document.querySelector("#contract-function").value = method.selector; document.querySelector("#contract-function").focus(); });
      methods.append(button);
    }
    if (result.read) { output.hidden = false;copyUI(output,result.read.returnValue==null?"No known ABI decoder; encoded result: {encoded}\n{limitations}":"Result: {value}\nEncoded result: {encoded}\n{limitations}",{value:result.read.returnValue,encoded:result.read.encodedResult,limitations:(result.read.limitations??artifact.limitations??[]).join("\n")}); }
  },
});
function contractInput(action) { return {mode: document.querySelector("#contract-mode").value, address: document.querySelector("#contract-address").value.trim(), action, ...(action === "read" ? {function: document.querySelector("#contract-function").value.trim()} : {})}; }
document.querySelector("#open-contracts").addEventListener("click", () => { contractUI.clear(); contractSheet.showModal(); document.querySelector("#contract-address").focus(); });
document.querySelector("#lookup-contract").addEventListener("click", () => void contractUI.run(contractInput("lookup")));
document.querySelector("#contract-form").addEventListener("submit", event => { event.preventDefault(); void contractUI.run(contractInput("read")); });
for (const id of ["contract-address", "contract-function", "contract-mode"]) {
  document.getElementById(id).addEventListener("input", () => contractUI.clear());
  document.getElementById(id).addEventListener("change", () => contractUI.clear());
}
for (const id of ["contract-address", "contract-mode"]) document.getElementById(id).addEventListener("change", () => { document.querySelector("#contract-function").value = ""; });
contractSheet.addEventListener("close", () => contractUI.clear());
contractSheet.addEventListener("cancel", () => contractUI.clear());
let paymentDraftRevision = 0;
let recipientCameraUI;
const paymentRecipientUI = createPaymentRecipientUI({
  getContext: () => ({ open: document.querySelector("#send-sheet").open, account: accountState?.account, locked: keyState.locked, keyRevision: keyState.revision }),
  parse: input => window.ynxWallet.paymentRecipient(input),
  decode: input => window.ynxWallet.paymentQR(input),
  onStart: () => { if(window.ynxWallet.localAccountQA===true)document.querySelector("#transfer-result").textContent=""; paymentDraftRevision++; recipientCameraUI?.stop(); },
  apply: address => {
    paymentDraftRevision++;
    document.querySelector("#transfer-to").value = address;
    document.querySelector("#transfer-amount").value = "";
    transferReview = null;
    document.querySelector("#transfer-amount").focus();
  },
  report: message => { copyUI(document.querySelector("#recipient-status"),message); },
});
const recipientScanContext=()=>({open:document.querySelector("#send-sheet").open,account:accountState?.account,locked:keyState.locked||keyState.authenticating,keyRevision:keyState.revision,draftRevision:paymentDraftRevision});
const recipientVideo=document.querySelector("#recipient-camera-video"),recipientFrame=document.createElement("canvas");
recipientCameraUI=createRecipientCameraUI({
  getContext:()=>({...recipientScanContext(),focused:document.hasFocus()&&document.visibilityState==="visible"}),
  begin:()=>window.ynxWallet.beginRecipientCamera(),end:id=>window.ynxWallet.endRecipientCamera(id),
  openStream:()=>navigator.mediaDevices.getUserMedia({video:{width:{ideal:720},height:{ideal:720}},audio:false}),
  attach:async stream=>{recipientVideo.srcObject=stream;recipientVideo.hidden=false;await recipientVideo.play();},
  detach:()=>{recipientVideo.pause();recipientVideo.srcObject=null;recipientVideo.hidden=true;recipientFrame.width=recipientFrame.height=1;},
  capture:()=>captureRecipientFrame(recipientVideo,recipientFrame),
  decode:input=>window.ynxWallet.paymentQR(input),apply:address=>paymentRecipientUI.text(address),
  report:value=>copyUI(document.querySelector("#recipient-status"),value),
});
// A new chooser/camera intent retires already-reading images and paste/decoder
// replies, not only the native chooser node or the old camera stream. Preserve
// visible input while advancing the draft fence used by transfer review.
const recipientScanUI=createRecipientScanUI({document,getContext:recipientScanContext,image:file=>paymentRecipientUI.image(file),onChoose:()=>{paymentDraftRevision++;paymentRecipientUI.invalidate();recipientCameraUI.stop();},onInvalidate:()=>recipientCameraUI.stop()});
document.querySelector("#start-recipient-camera").addEventListener("click",()=>{paymentDraftRevision++;paymentRecipientUI.invalidate();recipientScanUI.invalidate();void recipientCameraUI.start();});
document.querySelector("#stop-recipient-camera").addEventListener("click",()=>{recipientCameraUI.stop();copyUI(document.querySelector("#recipient-status"),"Camera stopped.");});
window.addEventListener("blur",()=>recipientCameraUI.stop());
window.addEventListener("pagehide",()=>recipientCameraUI.stop());
document.addEventListener("visibilitychange",()=>{if(document.visibilityState!=="visible")recipientCameraUI.stop();});
function invalidatePaymentInput() { if(window.ynxWallet.localAccountQA===true)document.querySelector('#transfer-result').textContent=''; paymentDraftRevision++; paymentRecipientUI.invalidate(); recipientScanUI.invalidate(); document.querySelector("#prepare-transfer").disabled=keyState.locked||keyState.authenticating; }
// Public metadata was identity-checked by the main-process vault. Protocol keys remain EVM addresses.
const nativeAccountLabel = account => accountState?.accounts?.find(item => item.account === account)?.ynxAccount ?? account;
const network = document.querySelector("#network");
const detail = document.querySelector("#detail");
const chain = document.querySelector("#chain");
const indicator = document.querySelector("#indicator");

function render(status) {
  desktopUI?.updateNetwork(status);
  const view=desktopNetworkDisplay(status,document.documentElement.lang.startsWith('zh'));
  indicator.className = 'indicator '+(view.known?'ok':'failed');
  network.textContent=view.label;
  chain.textContent=view.id??'—';
  detail.textContent = view.known
    ? "Your wallet is connected. You review every app connection and transaction."
    : "The network is unavailable or unrecognized. Your accounts and backups remain accessible. Try again to refresh balances or send.";
}

document.querySelector("#retry").addEventListener("click", async () => render(await window.ynxWallet.status()));
window.ynxWallet.onStatus(render);
window.ynxWallet.status().then(render);

const authorization = document.querySelector("#authorization");
const authResult = document.querySelector("#auth-result");
const approvalQueue = new ApprovalReviewQueue({ onChange: () => queueMicrotask(presentApproval) });
const aiTaskReviewObserver=createAITaskReviewQueueObserver({readPending:()=>window.ynxWallet.aiTaskReviews(),getContext:()=>keyState,queue:approvalQueue});
setInterval(()=>{void aiTaskReviewObserver.refresh();},2000);
const authorizationChoices = new Map();
let creatingAuthorizationAccount = false;
function clearLocalTransferExpiry(){const notice=document.querySelector('#local-transfer-expiry');if(notice){notice.hidden=true;notice.textContent='';}}
function sweepApprovalQueue(){
  const item=approvalQueue.current,show=!!item&&!approvalQueue.busy&&item.type==='provider'&&item.review?.origin==='ynx-wallet:local-pq'&&item.review?.method==='ynx_signPQNativeTransfer'&&item.review?.review?.account===activeAccount&&keyState.account===activeAccount&&!keyState.locked&&!keyState.authenticating&&document.querySelector('#provider-request').open&&item.expiresAt<=Date.now();
  approvalQueue.sweep();
  if(show&&!approvalQueue.current){const notice=document.querySelector('#local-transfer-expiry');if(notice){copyUI(notice,'Transfer review expired. Prepare a new review to continue.');notice.hidden=false;}}
}
setInterval(sweepApprovalQueue, 1000);
window.ynxWallet.onAuthorizationRequest(review => {
  if (!approvalQueue.refreshAuthorization(review)) approvalQueue.enqueue("authorization", review);
});
window.ynxWallet.onAuthorizationError(result => {
  if (result.requestId && ["ACCOUNT_CHANGED", "SESSION_EXPIRED"].includes(result.code)) approvalQueue.remove("authorization", result.requestId);
  document.querySelector("#connection-result").textContent = authorizationErrorText(result);
});

async function act(action) {
  if (approvalQueue.current?.type !== "authorization") return;
  if (action === "reject" && creatingAuthorizationAccount) { await window.ynxWallet.lock(); return; }
  const item = approvalQueue.begin(approvalQueue.current.key);
  if (!item) { if (action === "reject") await window.ynxWallet.lock(); return; }
  const account = activeAccount, view = accountViewRevision, security = accountSecurityIntent, revision = keyState.revision;
  const current = () => approvalQueue.current === item && approvalQueue.busy && account === activeAccount && view === accountViewRevision && security === accountSecurityIntent && revision === keyState.revision && !keyState.locked && item.expiresAt > Date.now();
  let remove = false;
  try {
    const result = await window.ynxWallet.authorizationAction({ id: item.review.id, account: item.review.account, action });
    if (!current()) return;
    authorization.dataset.resultCode = result.code ?? "UNKNOWN";
    authorization.dataset.callbackEmitted = String(result.callbackEmitted === true);
    authorization.dataset.authorityGranted = String(result.authorityGranted === true);
    authorization.dataset.returnKind = result.returnKind??'unknown';
    authorization.dataset.productSessionCreated = String(result.productSessionCreated === true);
    authorization.dataset.requestId = result.requestId ?? item.review.id;
    if (result.callbackEmitted) {
      remove = true;
      document.querySelector("#connection-result").textContent = action === "approve" ? `Returning to ${item.review.displayName}. The app will verify your sign-in.` : `Connection to ${item.review.displayName} declined.`;
    } else {
      authResult.textContent = authorizationErrorText(result);
      const code = result.underlyingCode ?? result.code;
      if (code === "CANONICAL_CALLBACK_LAUNCH_FAILED" || result.code === "CANONICAL_CALLBACK_LAUNCH_FAILED") authorizationChoices.set(item.key, action);
      remove = ["ACCOUNT_CHANGED", "SESSION_EXPIRED", "NO_PENDING_AUTHORIZATION", "AUTHORIZATION_REVIEW_MISMATCH"].includes(code);
    }
  } catch { if(current())authResult.textContent = "The response was interrupted. Try returning to the app again."; }
  finally { if (approvalQueue.current === item && approvalQueue.busy) { if (remove) authorizationChoices.delete(item.key); approvalQueue.finish(item.key, { remove }); } }
}

function authorizationErrorText(result) {
  if(result?.code==='WALLET_CLIENT_REFERENCE_UNKNOWN')
    return '收到原申请的返回编号。请在安全设置里核对当前权限，返回链接本身不能授权。';
  if(result?.code==='WALLET_CLIENT_REJECTION_REPORTED'&&result.matched===true)
    return '原申请返回了拒绝提示。未授予新权限，可在安全设置里核对原记录。';
  if (result?.code?.startsWith('WALLET_CLIENT_')) return document.documentElement.lang.startsWith('zh')
    ? '无法核对钱包的原请求，授权状态未知。本次返回没有授予权限。'
    : 'Could not verify the original Wallet request. Authorization is unknown. This return granted no permissions.';
  if (result?.callbackOutcomeUnknown) return "The original return link may already have been delivered. Its outcome is unknown; it will not be automatically sent or signed again.";
  if((result?.underlyingCode??result?.code)==='SESSION_REFERENCE_RETURN_REQUIRED'&&result?.sessionOriginal?.signed&&result.sessionOriginal.storageConfirmed&&result.sessionOriginal.cleanupComplete)return "Your original signed result is safely retained. The small-reference return service is required before it can be delivered. Unlocking again will not fix that service dependency; no new signature or return was sent.";
  if(result?.sessionOriginal?.signed)return result.sessionOriginal.storageConfirmed&&result.sessionOriginal.cleanupComplete?"The original signed result is retained. Unlock Wallet to revalidate and recover that same result; do not create another signature.":"The original signing result is retained or its storage/cleanup is unresolved. No new signature will be created. Preserve this Wallet for read-only recovery.";
  const code = result?.underlyingCode ?? result?.code;
  return ({ ACCOUNT_CHANGED: "Your selected account changed. Connect again from the app.", ACCOUNT_NOT_CREATED: "Create or import an account before connecting.", SESSION_EXPIRED: "This request expired. Connect again from the app.", AUTHORIZATION_ACTION_IN_PROGRESS: "Your previous response is still being processed.", AUTHORIZATION_REVIEW_MISMATCH: "This request changed. Review a new connection from the app.", CANONICAL_CALLBACK_LAUNCH_FAILED: "The return link could not be opened. Retry to return to the app.", AUTHORIZATION_REQUEST_IN_PROGRESS: "Another connection is waiting for your review." })[code] ?? "This connection request could not be verified. Open the app and connect again.";
}

function presentApproval() {
  desktopUI?.updatePending({overview:{...approvalQueue.summaryForAccount(keyState.account),revision:keyState.revision},count:approvalQueue.count,ai:approvalQueue.current?.review?.method==='ynx_approveAITaskActionV6'});
  const item = approvalQueue.current;
  if(item)clearLocalTransferExpiry();
  const panels = { authorization, proposal: document.querySelector("#walletconnect-proposal"), provider: document.querySelector("#provider-request") };
  for (const [type, panel] of Object.entries(panels)) if (!item || type !== item.type) { if (panel.open) panel.close(); panel.hidden = true; }
  if (!item || keyState.locked) {transferReviewSummaryUI?.clear();return;}
  if(item.type!=='provider')transferReviewSummaryUI?.clear();
  const { type, review } = item, panel = panels[type];
  const otherDialog = document.querySelector("dialog[open]");
  if (otherDialog && otherDialog !== panel) return;
  const newlyShown = !panel.open;
  panel.hidden = false;
  if (type === "authorization") {
    if (authorization.dataset.reviewId !== String(review.id)) {
      authorization.dataset.reviewId = String(review.id);
      authorization.dataset.resultCode = "AWAITING_APPROVAL";
      authorization.dataset.callbackEmitted = "false";
      authorization.dataset.authorityGranted = "false";
      authorization.dataset.returnKind = 'none';
      authorization.dataset.productSessionCreated = "false";
      authorization.dataset.requestId = String(review.id);
    }
    document.querySelector("#auth-product").textContent = `Connect to ${review.displayName}`;
    document.querySelector("#auth-origin").textContent = review.origin;
    document.querySelector("#auth-account").textContent = review.ynxAccount ?? review.account ?? "Create or import an account first";
    document.querySelector("#auth-purpose").textContent = review.purpose ?? review.request.purpose;
    document.querySelector("#auth-scopes").textContent = review.scopes.map(scopeLabel).join(" · ");
    document.querySelector("#auth-expiry").textContent = review.request.serviceConsent
      ? `Approve before ${review.expiresAt}. Service access until ${review.request.serviceConsent.expiresAt}. Only the listed permissions until this fixed deadline. Logout, revocation or account changes restrict access. No automatic signatures, transfers or deadline extension.`
      : `Valid until ${new Date(review.expiresAt).toLocaleTimeString()}`;
    if (newlyShown) authResult.textContent = "Share this account with the app. Connecting does not send any assets.";
    const choice = authorizationChoices.get(item.key);
    document.querySelector("#auth-create-account").hidden = Boolean(review.account);
    document.querySelector("#auth-create-account").disabled = creatingAuthorizationAccount || approvalQueue.busy;
    document.querySelector("#approve-auth").disabled = creatingAuthorizationAccount || approvalQueue.busy || !review.account || choice === "reject";
    document.querySelector("#reject-auth").disabled = !approvalQueue.busy && !creatingAuthorizationAccount && choice === "approve";
    document.querySelector("#reject-auth").textContent = approvalQueue.busy || creatingAuthorizationAccount ? "Cancel and lock Wallet" : "Reject request";
  } else if (type === "proposal") {
    document.querySelector("#proposal-name").textContent = `Connect to ${review.name}`;
    document.querySelector("#proposal-origin").textContent = review.url ?? "No verified app address was provided.";
    document.querySelector("#proposal-account").textContent = nativeAccountLabel(review.account ?? activeAccount) ?? "Create an account first";
    const proposalMethods=review.methods??review.permissions?.methods;
    if(Array.isArray(proposalMethods)&&proposalMethods.length===0)copyUI(document.querySelector('#proposal-permissions'),ADDRESS_ONLY_CONNECTION_NOTICE);
    else document.querySelector("#proposal-permissions").textContent = (Array.isArray(proposalMethods)?proposalMethods:[]).map(methodLabel).join(" · ") || "Share your account on YNX Testnet";
    for (const button of panel.querySelectorAll("button")) button.disabled = approvalQueue.busy && button.id !== "reject-proposal";
    document.querySelector("#reject-proposal").textContent = approvalQueue.busy ? "Cancel and lock Wallet" : "Reject connection";
    document.querySelector("#approve-proposal").disabled = approvalQueue.busy || !review.account;
  } else {
    document.querySelector("#provider-title").textContent = review.review.title;
    document.querySelector("#provider-origin").textContent = review.origin;
    document.querySelector("#provider-detail").textContent = readableProviderReview(review);
    const compact=transferReviewSummaryUI?.render(review)===true;
    document.getElementById('provider-original-details').open=!compact;
    for (const button of panel.querySelectorAll("button")) button.disabled = approvalQueue.busy && button.id !== "reject-provider";
    document.querySelector("#reject-provider").textContent = approvalQueue.busy ? "Cancel and lock Wallet" : review.method==='ynx_viewPQEthereumValue'?"Close preview / 关闭预览":"Reject request";
    document.querySelector("#approve-provider").hidden=review.method==='ynx_viewPQEthereumValue';
    document.querySelector("#approve-provider").textContent=review.method==='ynx_signPQNativeTransfer'?"Sign and save only / 仅签名并保存":"Approve request";
  }
  panel.querySelector(".queue-count").textContent = approvalQueue.count > 1 ? `${approvalQueue.count - 1} more request${approvalQueue.count > 2 ? "s" : ""} waiting` : "";
  if (newlyShown) panel.showModal();
}
function scopeLabel(scope) { return ({ "creator:account": "View your creator account", "creator:publish": "Publish your videos", "creator:revenue": "View creator revenue", "video:account": "View your account", "video:library": "Manage your library", "video:playback": "Play videos", "account:read": "View your account", "profile:link": "Link your profile" })[scope] ?? scope; }
function methodLabel(method) { return ({ eth_requestAccounts: "Share account", personal_sign: "Request message signatures", eth_signTypedData_v4: "Request structured signatures", eth_sendTransaction: "Request transactions" })[method] ?? method; }
function readableProviderReview(request) { return formatApprovalReview(request.review,document.documentElement.lang,request.method); }

document.querySelector("#reject-auth").addEventListener("click", () => act("reject"));
document.querySelector("#approve-auth").addEventListener("click", () => act("approve"));
document.querySelector("#auth-create-account").addEventListener("click", async () => {
  if (creatingAuthorizationAccount || approvalQueue.busy || approvalQueue.current?.type !== "authorization" || approvalQueue.current.review.account) return;
  if(typeof mnemonicUI!=="undefined"&&window.ynxWallet.prepareMnemonicAccount){authorization.close();mnemonicUI.openCreate();return}
  creatingAuthorizationAccount = true;
  const operation=beginAccountOperation(document.querySelector("#auth-create-account"));
  presentApproval();
  try {
    const result = await window.ynxWallet.createAccount();
    if(!accountOperationCurrent(operation))return;
    if (result.ok) renderAccount(result);
    else authResult.textContent = "Your account could not be created. Try again or return to the app.";
  } catch { if(accountOperationCurrent(operation))authResult.textContent = "Your account could not be created. Try again or return to the app."; }
  finally { finishAccountOperation(operation);creatingAuthorizationAccount = false; presentApproval(); }
});

const accountTitle = document.querySelector("#account-title");
const accountDetail = document.querySelector("#account-detail");
const accountShort = document.querySelector("#account-short");
const signingShort = document.querySelector("#signing-short");
const createAccount = document.querySelector("#create-account");
const addAccount = document.querySelector("#add-account");
const accountList = document.querySelector("#account-list");
const mnemonicUI=createMnemonicUI({document,api:window.ynxWallet,getState:()=>keyState,getAccount:()=>activeAccount,onAccount:renderAccount,
  getView:()=>[accountViewRevision,accountOperationIntent].join(':'),onCommitFailure:result=>showAccountError(accountDetail,result.error)});
const mnemonicImportUI=createMnemonicImportUI({document,getState:()=>keyState,getAccount:()=>activeAccount});
const mnemonicBackupButton=document.createElement('button');mnemonicBackupButton.id='show-recovery-phrase';mnemonicBackupButton.type='button';copyUI(mnemonicBackupButton,'Show recovery phrase');
document.querySelector('#backup-section').insertAdjacentElement('beforebegin',mnemonicBackupButton);
mnemonicBackupButton.addEventListener('click',()=>mnemonicUI.openBackup());
function renderAccount(payload) {
  originalRecoveryUI?.invalidate();
  if(typeof clearLocalTransferExpiry==='function')clearLocalTransferExpiry();
  if(typeof legacyRecords!=='undefined')legacyRecords?.invalidate();
  if(typeof localRecordsUI!=='undefined')localRecordsUI?.invalidate();
  accountStatusObserved=true;
  const incomingStatus=payload?.ok===true?payload.value:payload;
  // Preserve the user's selected representation only for the same unlocked
  // owner. The old QR is always discarded and the new one revalidated.
  const receiveSheet=document.querySelector("#receive-sheet");
  const retainReceiveCompatibility=payload?.ok!==false&&incomingStatus?.initialized===true&&Boolean(activeAccount)&&incomingStatus.account===activeAccount&&incomingStatus.ynxAccount===accountState?.ynxAccount&&!keyState.locked&&!keyState.authenticating&&receiveSheet.open&&receiveSheet.dataset.receiveFormat==='evm';
  const retainBalance=payload?.ok!==false&&incomingStatus?.initialized===true&&Boolean(activeAccount)&&incomingStatus.account===activeAccount&&accountState?.account===activeAccount&&!keyState.locked&&!keyState.authenticating;
  if(retainBalance)retainAssetBalanceForRefresh();else clearAssetBalance();
  clearTransactionResolution();
  invalidateWalletConnectSessions();
  accountViewRevision++;
  clearInvoiceInput();
  if(typeof mnemonicUI!=="undefined")mnemonicUI.invalidate();
  if(typeof mnemonicImportUI!=="undefined")mnemonicImportUI.invalidate();
  contractUI.clear();
  invalidatePaymentInput();
  receiveShareUI.invalidate();
  if (payload?.ok === false) {
    accountState = null;
    desktopUI?.render(null,keyState);
    activeAccount = null; transactionHistoryUI.clear();
    if(typeof transferAttemptUI!=="undefined")void transferAttemptUI.refresh();
    receiveCodeUI.clear();
    document.querySelector("#receive-address").value = "";
    document.querySelector("#receive-evm-address").value = "";
    document.querySelector("#copy-address").disabled = true;
    document.querySelector("#copy-receiving-link").disabled = true;
    document.querySelector("#assets").hidden=true;document.querySelector("#backup-section").hidden=true;
    document.querySelector("#toolbar-account").textContent='—';accountShort.textContent='—';signingShort.textContent='—';
    copyUI(accountTitle,'Account temporarily unavailable');accountList.replaceChildren();createAccount.hidden=true;addAccount.hidden=true;
    if(typeof mnemonicBackupButton!=="undefined")mnemonicBackupButton.hidden=true;
    const retry=document.querySelector('#retry-account-status');retry.hidden=false;retry.disabled=false;
    setView('accounts');passwordUI?.render(); renderKeyDetail(); showAccountError(accountDetail,payload.error); return;
  }
  const retryAccountStatus=document.querySelector('#retry-account-status');retryAccountStatus.hidden=true;retryAccountStatus.disabled=false;
  const status = payload?.ok === true ? payload.value : payload;
  if(pendingImportOperation&&!pendingImportOperation.commit&&accountViewRevision===pendingImportOperation.view+1&&keyState.locked&&!keyState.authenticating&&keyState.account===status?.account){
    pendingImportOperation.commit={view:accountViewRevision,security:accountSecurityIntent,revision:keyState.revision,account:status.account};
  }
  accountState = status;
  desktopUI?.render(accountState,keyState);
  presentApproval();
  passwordUI?.render(); renderKeyDetail();
  const previousAccount = activeAccount;
  activeAccount = status?.account ?? null;
  if(typeof localRecordsUI!=='undefined')void localRecordsUI?.sync();
  void originalRecoveryUI?.refresh();
  if(typeof legacyRecords!=='undefined')void legacyRecords?.show();
  if(typeof transferAttemptUI!=="undefined")void transferAttemptUI.refresh();
  if (previousAccount !== activeAccount) {
    document.querySelector("#transfer-to").value = "";
    document.querySelector("#transfer-amount").value = "";
    document.querySelector("#recipient-status").textContent = "";
  }
  if (previousAccount !== activeAccount) document.querySelector("#transaction-resolution-result").textContent = "";
  if (previousAccount !== activeAccount) void transactionHistoryUI.refresh();
  void refreshTransactions();
  document.querySelector("#assets").hidden = !status?.initialized;
  document.querySelector("#backup-section").hidden = !status?.initialized;
  reconcileAccountView(status,previousAccount);
  if(activeAccount)document.querySelector("#toolbar-account").textContent = `${nativeAccountLabel(activeAccount).slice(0, 8)}…${nativeAccountLabel(activeAccount).slice(-6)}`;
  else copyUI(document.querySelector("#toolbar-account"),"My accounts");
  document.querySelector("#receive-address").value = status?.ynxAccount ?? "";
  document.querySelector("#receive-evm-address").value = activeAccount ?? "";
  document.querySelector("#receive-compatibility").open = false;
  document.querySelector("#receive-status").textContent = "";
  document.querySelector("#copy-address").disabled = !status?.ynxAccount;
  document.querySelector("#copy-receiving-link").disabled = !status?.ynxAccount;
  receiveCodeUI.clear();
  if (receiveSheet.open) void (retainReceiveCompatibility?receiveCodeUI.refreshCompatibility(status?.ynxAccount):receiveCodeUI.refresh(status?.ynxAccount));
  transferReview = null;
  document.querySelector("#transfer-review").hidden = true;
  document.querySelector("#transfer-review").close();
  if (status?.initialized) void refreshAssets();
  if (!status?.initialized) {
    copyUI(accountTitle,"No account created");
    copyUI(accountShort,"Not created");
    copyUI(signingShort,"Locked");
    createAccount.hidden = false;
    addAccount.hidden = true;
    accountList.replaceChildren();
    return;
  }
  copyUI(accountTitle,"Your account");
  accountDetail.textContent = status.ynxAccount;
  accountShort.textContent = `${status.ynxAccount.slice(0, 8)}…${status.ynxAccount.slice(-6)}`;
  copyUI(signingShort,keyState.locked ? "Locked" : "Approval required");
  createAccount.hidden = true;
  addAccount.hidden = false;
  accountList.replaceChildren();
  for (const item of status.accounts ?? []) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.account = item.account;
    copyUI(button,item.account === status.account ? item.state === "recovery-required" ? "{account} · active · restore from backup" : "{account} · active" : item.state === "recovery-required" ? "Switch to {account} · restore from backup" : "Switch to {account}",{account:item.ynxAccount});
    button.disabled = keyState.locked || item.account === status.account;
    button.addEventListener("click", async () => {
      if(keyState.locked||keyState.authenticating||item.account===activeAccount||accountSelectionPendingCurrent())return;
      const operation = beginAccountOperation(button,"select");operation.target=item.account;
      pendingAccountSelection=operation;renderAccountSelectionControls();
      try {
        const result = await window.ynxWallet.selectAccount(item.account);
        if(!accountOperationCurrent(operation)&&!selectionFeedbackCurrent(operation,result))return;
        if (!result.ok) showAccountError(accountDetail,result.error);
        else renderAccount(result);
      } catch {if(accountOperationCurrent(operation))copyUI(accountDetail,"Wallet did not finish. Reopen the current Wallet before continuing.");}
      finally {
        const owned=pendingAccountSelection===operation;if(owned)pendingAccountSelection=null;
        finishAccountOperation(operation,item.account===activeAccount);
        if(owned&&operation.view===accountViewRevision&&operation.account===activeAccount)renderAccountSelectionControls();
      }
    });
    accountList.append(button);
  }
}
// Private renderer ownership only: never a key/signing authorization context.
let accountSecurityIntent=0,pendingImportOperation=null,pendingAccountSelection=null,accountOperationIntent=0;
const accountOperationOwners=new WeakMap();
function beginAccountOperation(control,kind="account"){
  const operation={control,view:accountViewRevision,security:accountSecurityIntent,revision:keyState.revision,kind,commit:null,account:activeAccount,intent:++accountOperationIntent};
  accountOperationOwners.set(control,operation);if(kind==="import")pendingImportOperation=operation;return operation;
}
function accountOperationCurrent(operation){return accountOperationOwners.get(operation.control)===operation&&operation.view===accountViewRevision&&operation.security===accountSecurityIntent&&operation.revision===keyState.revision;}
function accountSelectionPendingCurrent(){const operation=pendingAccountSelection;return !!operation&&accountOperationOwners.get(operation.control)===operation&&operation.intent===accountOperationIntent&&operation.view===accountViewRevision&&operation.account===activeAccount;}
function renderAccountSelectionControls(){for(const button of accountList.children)button.disabled=keyState.locked||keyState.authenticating||button.dataset.account===activeAccount||accountSelectionPendingCurrent();}
function selectionFeedbackCurrent(operation,result){
  const checkpoint=result?.selectionView;
  // Admit only this trusted Main receipt's exact own invalidation for ERROR
  // display. Never rebase success, authority, account status or another action.
  return result?.ok===false&&accountSelectionPendingCurrent()&&pendingAccountSelection===operation&&
    operation.account===keyState.account&&!keyState.locked&&!keyState.authenticating&&
    checkpoint?.account===operation.account&&checkpoint.target===operation.target&&
    checkpoint.revision===operation.revision&&checkpoint.retiredRevision===operation.revision+1&&
    keyState.revision===checkpoint.retiredRevision&&accountSecurityIntent===operation.security+1;
}
function importFeedbackCurrent(operation,result){
  const checkpoint=result?.importView;
  // Only the original Main cancellation may retire this exact failed import's
  // public notice. This never revives secrets, success or an operation grant.
  return result?.ok===false&&pendingImportOperation===operation&&
    accountOperationOwners.get(operation.control)===operation&&operation.intent===accountOperationIntent&&
    operation.view===accountViewRevision&&operation.account===activeAccount&&operation.account===keyState.account&&
    !keyState.locked&&!keyState.authenticating&&checkpoint?.kind===operation.format&&
    checkpoint.account===operation.account&&checkpoint.revision===operation.revision&&
    checkpoint.retiredRevision===operation.revision+1&&keyState.revision===checkpoint.retiredRevision&&
    accountSecurityIntent===operation.security+1;
}
function currentImportCommit(operation,result){
  const commit=operation.commit;
  return accountOperationOwners.get(operation.control)===operation&&commit&&result.ok&&result.value.account===commit.account&&activeAccount===commit.account&&keyState.account===commit.account&&keyState.locked&&!keyState.authenticating&&accountViewRevision===commit.view&&accountSecurityIntent===commit.security&&keyState.revision===commit.revision;
}
function finishAccountOperation(operation,selected=false){
  if(accountOperationCurrent(operation))operation.control.disabled=keyState.locked||selected;
  if(accountOperationOwners.get(operation.control)===operation)accountOperationOwners.delete(operation.control);
  if(pendingImportOperation===operation)pendingImportOperation=null;
}
createAccount.addEventListener("click", async () => {
  if(typeof mnemonicUI!=="undefined"&&window.ynxWallet.prepareMnemonicAccount){mnemonicUI.openCreate();return}
  const operation = beginAccountOperation(createAccount);
  createAccount.disabled = true;
  try {
    const result = await window.ynxWallet.createAccount();
    if(!accountOperationCurrent(operation))return;
    if (!result.ok) showAccountError(accountDetail,result.error);
    else renderAccount(result);
  } catch {if(accountOperationCurrent(operation))copyUI(accountDetail,"Wallet did not finish. Reopen the current Wallet before continuing.");}
  finally {finishAccountOperation(operation);}
});
addAccount.addEventListener("click", async () => {
  if(typeof mnemonicUI!=="undefined"&&window.ynxWallet.prepareMnemonicAccount){mnemonicUI.openCreate();return}
  const operation = beginAccountOperation(addAccount);
  addAccount.disabled = true;
  try {
    const result = await window.ynxWallet.addAccount();
    if(!accountOperationCurrent(operation))return;
    if (!result.ok) showAccountError(accountDetail,result.error);
    else renderAccount(result);
  } catch {if(accountOperationCurrent(operation))copyUI(accountDetail,"Wallet did not finish. Reopen the current Wallet before continuing.");}
  finally {finishAccountOperation(operation);}
});
window.ynxWallet.onAccountStatus(renderAccount);
// An IPC timeout does not cancel the underlying request. Keep each physical
// read in the set until it actually settles and cap outstanding reads.
const accountStatusPhysicalReads=new Set(),ACCOUNT_STATUS_WAIT_MS=15000,ACCOUNT_STATUS_MAX_READS=2;
function readAccountStatus(){
 if(accountStatusPhysicalReads.size>=ACCOUNT_STATUS_MAX_READS)return Promise.reject(Object.assign(Error('Earlier account reads are still running. Try again after they finish.'),{code:'ACCOUNT_STATUS_BUSY'}));
 let request;try{request=window.ynxWallet.accountStatus();}catch(error){return Promise.reject(error);}
 const token={},physical=Promise.resolve(request);accountStatusPhysicalReads.add(token);physical.then(()=>accountStatusPhysicalReads.delete(token),()=>accountStatusPhysicalReads.delete(token));
 let timer;const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('Account status read timed out. Try again.'),{code:'ACCOUNT_STATUS_TIMEOUT'})),ACCOUNT_STATUS_WAIT_MS);timer?.unref?.();});
 return Promise.race([physical,deadline]).finally(()=>clearTimeout(timer));
}
function accountStatusFailure(error){return {ok:false,error:{code:['ACCOUNT_STATUS_BUSY','ACCOUNT_STATUS_TIMEOUT'].includes(error?.code)?error.code:'ACCOUNT_STATUS_UNAVAILABLE',message:error?.code==='ACCOUNT_STATUS_BUSY'?'Earlier account reads are still running. Try again after they finish.':error?.code==='ACCOUNT_STATUS_TIMEOUT'?'Account status read timed out. Try again.':'Wallet account status is unavailable. Try again.'}};}
// Read-only retry. A new account or security event retires this response.
let accountStatusRetrySerial=0;
document.querySelector('#retry-account-status').addEventListener('click',async()=>{
 const button=document.querySelector('#retry-account-status');if(button.hidden||button.disabled)return;
 const serial=++accountStatusRetrySerial,view=accountViewRevision,security=accountSecurityIntent,revision=keyState.revision;
 const current=()=>serial===accountStatusRetrySerial&&view===accountViewRevision&&security===accountSecurityIntent&&revision===keyState.revision;
 button.disabled=true;
 try{const result=await readAccountStatus();if(current())renderAccount(result);}
 catch(error){if(current())renderAccount(accountStatusFailure(error));}
 finally{if(serial===accountStatusRetrySerial&&!button.hidden)button.disabled=false;}
});
const initialAccountView = accountViewRevision;
readAccountStatus().then(result => {
  if(initialAccountView === accountViewRevision)renderAccount(result);
}).catch(error => {
  if(initialAccountView === accountViewRevision)renderAccount(accountStatusFailure(error));
});

const walletConnectTitle = document.querySelector("#walletconnect-title");
const walletConnectDetail = document.querySelector("#walletconnect-detail");
const walletConnectDeleteRoot=document.createElement("section");walletConnectDeleteRoot.className="walletconnect-delete-status";walletConnectDeleteRoot.hidden=true;walletConnectDeleteRoot.setAttribute("aria-live","polite");walletConnectDetail.after(walletConnectDeleteRoot);
const walletConnectDeleteUI=createWalletConnectDeleteStatusUI({document,root:walletConnectDeleteRoot,read:()=>window.ynxWallet.walletConnectDeleteStatus()});
if(!localAccountQA){
  window.ynxWallet.onWalletConnectDeleteStatus(()=>void walletConnectDeleteUI.refresh());
  void walletConnectDeleteUI.refresh();
}
const pairButton = document.querySelector("#walletconnect-pair");
const walletConnectURI = document.querySelector("#walletconnect-uri");
let walletConnectQR = document.querySelector("#walletconnect-qr");
const walletConnectQRStatus = document.querySelector("#walletconnect-qr-status");
const sessionsPanel = document.querySelector("#walletconnect-sessions");
let walletConnectSessionsRevision = 0;
const walletConnectDisconnectOwners = new Map();
let walletConnectDisconnectRevision = 0;
let walletConnectInputRevision = 0;
let walletConnectStatusRevision = 0;
function walletConnectViewCurrent() {
  const input = walletConnectInputRevision, account = activeAccount, view = accountViewRevision, security = accountSecurityIntent, revision = keyState.revision;
  return () => input === walletConnectInputRevision && account === activeAccount && view === accountViewRevision && security === accountSecurityIntent && revision === keyState.revision;
}
const pairCancel = document.createElement("button");
pairCancel.id = "walletconnect-cancel-pair"; pairCancel.type = "button";
pairCancel.hidden = true; copyUI(pairCancel,"Cancel"); pairButton.after(pairCancel);
pairCancel.addEventListener("click",async()=>{
  if(pairCancel.disabled)return;
  walletConnectInputRevision++;
  const current = walletConnectViewCurrent();
  pairCancel.disabled = true;
  try { const result=await window.ynxWallet.walletConnectCancelPair(); if(current()&&!result.ok)walletConnectDetail.textContent=errorText(result); }
  catch {if(current())copyUI(walletConnectDetail,"The pairing attempt did not finish. Request a fresh QR code before retrying.");}
  finally { if(current()){const revision=++walletConnectStatusRevision;try{const status=await window.ynxWallet.walletConnectStatus();if(current()&&revision===walletConnectStatusRevision)renderWalletConnect(status);}catch{if(current()&&revision===walletConnectStatusRevision)copyUI(walletConnectDetail,"The pairing attempt did not finish. Request a fresh QR code before retrying.");}if(current()&&revision===walletConnectStatusRevision)pairCancel.disabled=false;} }
});
function renderWalletConnect(payload) {
  const status = payload?.ok === true ? payload.value : payload;
  if(payload?.ok === false || !status || typeof status.configured !== "boolean" || typeof status.started !== "boolean" || typeof status.relayConnected !== "boolean") {
    pairButton.disabled = true;
    copyUI(walletConnectTitle,"WalletConnect status unavailable");
    copyUI(walletConnectDetail,"WalletConnect status could not be confirmed. Reopen Connections to refresh; existing sessions may still be active.");
    return;
  }
  const pairPhase = status?.pair?.phase;
  const pairPending = status?.pairing === true || pairPhase === "submitted";
  pairCancel.hidden = !pairPending;
  const startupFailed = status?.configured && status?.code && status.code !== "WALLETCONNECT_RELAY_CONNECTION_NOT_PROVED";
  // A started SDK is not proof that its Relay connection is available.
  if(startupFailed){
    walletConnectTitle.textContent="WalletConnect unavailable";
    walletConnectDetail.textContent="The connection service is unavailable. Your wallet and accounts remain accessible.";
  }else if(status?.relayConnected){
    walletConnectTitle.textContent="Ready to connect an app";
    walletConnectDetail.textContent=`${status.activeSessionCount} connected app${status.activeSessionCount === 1 ? "" : "s"}. You review every signature and transaction.`;
  }else if(status?.configured){
    if(status.started)walletConnectTitle.textContent="Connecting to WalletConnect…";
    else copyUI(walletConnectTitle,"WalletConnect not started");
    copyUI(walletConnectDetail,"The Relay connection is not yet confirmed. Reopen Connections to check its status; existing sessions may still be active.");
  }else{
    walletConnectTitle.textContent="Cross-device connections are coming";
    walletConnectDetail.textContent="WalletConnect is not enabled in this build. You can still connect directly from supported YNX apps.";
  }
  pairButton.disabled = !status?.started || status?.relayConnected !== true || startupFailed || pairPending;
  if(!startupFailed && pairPhase === "pairing")copyUI(walletConnectDetail,"Connecting… You can cancel this pairing attempt.");
  else if(!startupFailed && pairPhase === "submitted")copyUI(walletConnectDetail,"Pairing request submitted. Waiting for a connection proposal; you can cancel this attempt.");
  else if(!startupFailed && pairPhase === "proposal-received")copyUI(walletConnectDetail,"Connection proposal received. Review before approving.");
  else if(!startupFailed && ["canceled","timed-out","failed"].includes(pairPhase))copyUI(walletConnectDetail,pairPhase === "canceled" ? "Pairing canceled. Request a fresh QR code before retrying." : "The pairing attempt did not finish. Request a fresh QR code before retrying.");
}
function invalidateWalletConnectSessions() {
  const revision = ++walletConnectSessionsRevision;
  sessionsPanel.replaceChildren();
  if(window.ynxWallet?.localAccountQA===true)return;
  const retry = document.createElement("button");
  retry.type = "button"; copyUI(retry,"Try refreshing");
  retry.addEventListener("click",() => {if(revision===walletConnectSessionsRevision)return refreshWalletConnectSessions();});
  sessionsPanel.append(retry);
  invalidateWalletConnectInput();
}
async function refreshWalletConnectSessions() {
  const revision = ++walletConnectSessionsRevision;
  const account = activeAccount, view = accountViewRevision, security = accountSecurityIntent, keyRevision = keyState.revision;
  const contextCurrent = () => account === activeAccount && view === accountViewRevision && security === accountSecurityIntent && keyRevision === keyState.revision;
  const current = () => revision === walletConnectSessionsRevision && contextCurrent();
  let sessions;
  try {
    const response = await window.ynxWallet.walletConnectSessions();
    if (!current()) return;
    if (response?.ok !== true || !Array.isArray(response.value) || response.value.length > 256) throw new Error("Session inventory unavailable");
    sessions = response.value;
    const topics = new Set();
    for (const session of sessions) {
      if (!session || typeof session.topic !== "string" || !/^[A-Za-z0-9_-]{3,256}$/.test(session.topic) || topics.has(session.topic) || typeof session.name !== "string" || session.name.length < 1 || session.name.length > 512 || typeof session.origin !== "string" || !/^https:\/\/[^\s/?#]+$/.test(session.origin) || !Number.isSafeInteger(session.expiry) || session.expiry <= Math.floor(Date.now()/1000)) throw new Error("Session inventory unavailable");
      topics.add(session.topic);
    }
  } catch {
    if (!current()) return;
    sessionsPanel.replaceChildren();
    const notice = document.createElement("p"), retry = document.createElement("button");
    copyUI(notice,"Connected apps could not be read. This is not confirmation that no sessions exist.");
    retry.type = "button"; copyUI(retry,"Try refreshing");
    retry.addEventListener("click",() => {if(current())return refreshWalletConnectSessions();});
    sessionsPanel.append(notice,retry);
    return;
  }
  sessionsPanel.replaceChildren();
  if (!sessions.length) {
    const empty = document.createElement("p");
    copyUI(empty,"No active WalletConnect sessions.");
    sessionsPanel.append(empty);
    return;
  }
  for (const session of sessions) {
    const row = document.createElement("div");row.className="desktop-connected-session-row";
    const label = document.createElement("span");
    label.textContent = `${session.name} · ${session.origin}`;
    const expiry = document.createElement("p"), expiryDate=new Date(session.expiry*1000);expiry.className="desktop-session-expiry";expiry.textContent="Expiry / 到期时间: "+(Number.isFinite(expiryDate.getTime())?expiryDate.toLocaleString(document.documentElement?.lang||undefined):"Unavailable / 暂不可用");
    const disconnect = document.createElement("button");
    disconnect.type = "button";
    copyUI(disconnect,"Disconnect and revoke");
    disconnect.disabled=walletConnectDisconnectOwners.get(session.topic)?.contextCurrent()===true;
    let busy = false;
    disconnect.addEventListener("click", async () => {
      if (!current() || busy) return;
      if(walletConnectDisconnectOwners.get(session.topic)?.contextCurrent())return;
      const actionRevision=++walletConnectDisconnectRevision;
      const operation={contextCurrent};walletConnectDisconnectOwners.set(session.topic,operation);
      const resultCurrent=()=>contextCurrent()&&actionRevision===walletConnectDisconnectRevision&&walletConnectDisconnectOwners.get(session.topic)===operation;
      busy = true;
      disconnect.disabled = true;
      try {
        const result = await window.ynxWallet.walletConnectDisconnect(session.topic);
        if (!resultCurrent()) return;
        const complete = result?.ok === true && result.value?.topic === session.topic && result.value.disconnected === true && result.value.localPermissionRevoked === true;
        copyUI(walletConnectDetail,complete ? "Session disconnected and local account permission revoked." : "Disconnect did not return complete confirmation. Refresh connected apps before deciding whether to retry.");
      } catch {
        if (resultCurrent()) copyUI(walletConnectDetail,"Disconnect did not return complete confirmation. Refresh connected apps before deciding whether to retry.");
      } finally {
        const owned=walletConnectDisconnectOwners.get(session.topic)===operation;
        const refresh = owned&&contextCurrent();
        if(owned)walletConnectDisconnectOwners.delete(session.topic);
        busy = false; disconnect.disabled = false;
        if (refresh) await refreshWalletConnectSessions();
      }
    });
    row.append(label, disconnect, expiry);
    sessionsPanel.append(row);
  }
}
async function refreshWalletConnectConnectionView() {
  if(window.ynxWallet?.localAccountQA===true)return;
  const revision = ++walletConnectStatusRevision, current = walletConnectViewCurrent();
  void refreshWalletConnectSessions();
  try {
    const status = await window.ynxWallet.walletConnectStatus();
    if(current() && revision === walletConnectStatusRevision)renderWalletConnect(status);
  } catch {
    if(current() && revision === walletConnectStatusRevision)renderWalletConnect({ok:false});
  }
}
window.ynxWallet.onWalletConnectStatus(payload=>{walletConnectStatusRevision++;renderWalletConnect(payload);});
window.ynxWallet.onWalletConnectSessionChanged(event => {
  void localRecordsUI?.sync();
  if(localAccountQA)return;
  void walletConnectDeleteUI.refresh();
  invalidateWalletConnectSessions();
  if (event?.type === "account-switched") {
    for (const id of event.cancelledProposalIds ?? []) approvalQueue.remove("proposal", id);
    document.querySelector("#connection-result").textContent = "Your account changed. Connect again from the app to share the new account.";
  }
  void refreshWalletConnectSessions();
});
void refreshWalletConnectConnectionView();
pairButton.addEventListener("click", async () => {
  if(pairButton.disabled)return;
  walletConnectInputRevision++;
  const current = walletConnectViewCurrent();
  const uri = walletConnectURI.value.trim();
  const initialStatusRevision = walletConnectStatusRevision;
  pairButton.disabled = true;
  try {
    const result = await window.ynxWallet.walletConnectPair(uri);
    if(!current())return;
    if (!result.ok && initialStatusRevision===walletConnectStatusRevision) walletConnectDetail.textContent = errorText(result);
    else if(result.ok && initialStatusRevision===walletConnectStatusRevision)copyUI(walletConnectDetail,"Pairing request submitted. Waiting for a connection proposal; you can cancel this attempt.");
  } catch { if(current() && initialStatusRevision===walletConnectStatusRevision)copyUI(walletConnectDetail,"The pairing attempt did not finish. Request a fresh QR code before retrying."); }
  finally {if(current()){const revision=++walletConnectStatusRevision;try{const status=await window.ynxWallet.walletConnectStatus();if(current()&&revision===walletConnectStatusRevision)renderWalletConnect(status);}catch{if(current()&&revision===walletConnectStatusRevision){renderWalletConnect({ok:false});}}}}
});
function invalidateWalletConnectInput() {
  walletConnectInputRevision++;
  walletConnectURI.value = ""; walletConnectQRStatus.textContent = "";
  pairCancel.disabled = false;
  const old = walletConnectQR, replacement = old.cloneNode(false);
  old.value = ""; replacement.value = ""; old.replaceWith(replacement);
  walletConnectQR = replacement; bindWalletConnectQR(replacement);
}
function bindWalletConnectQR(input) {
let chooserCurrent = null, readRevision = 0;
input.addEventListener("click",()=>{chooserCurrent=walletConnectViewCurrent();readRevision++;});
input.addEventListener("change", async () => {
  if(input!==walletConnectQR||chooserCurrent&&!chooserCurrent())return;
  const viewCurrent = chooserCurrent ?? walletConnectViewCurrent(), read = ++readRevision;
  const current = () => input === walletConnectQR && read === readRevision && viewCurrent();
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size < 1 || file.size > 10 * 1024 * 1024) {
    walletConnectQRStatus.textContent = "INVALID_QR_IMAGE: choose a PNG, JPEG or WebP image up to 10 MB.";
    return;
  }
  try {
    const bytes = await file.arrayBuffer();
    if(!current())return;
    const result = await window.ynxWallet.walletConnectDecodeQR({ mimeType: file.type, bytes });
    if(!current())return;
    if (!result.ok) { walletConnectQRStatus.textContent = `${result.error.code}: ${result.error.message}`; return; }
    walletConnectURI.value = result.value.uri;
    walletConnectQRStatus.textContent = "WalletConnect v2 URI decoded locally. Review it, then pair the DApp.";
  } catch {
    if(current())walletConnectQRStatus.textContent = "QR_DECODE_FAILED: no usable WalletConnect QR code was found.";
  }
});
}
bindWalletConnectQR(walletConnectQR);

const proposalPanel = document.querySelector("#walletconnect-proposal");
window.ynxWallet.onWalletConnectProposal(proposal => {
  approvalQueue.enqueue("proposal", proposal);
});
async function proposalAction(action) {
  if (approvalQueue.current?.type !== "proposal") return;
  const item = approvalQueue.begin(approvalQueue.current.key);
  if (!item) { if (action === "reject") await window.ynxWallet.lock(); return; }
  const account = activeAccount, view = accountViewRevision, security = accountSecurityIntent, revision = keyState.revision;
  const current = () => approvalQueue.current === item && approvalQueue.busy && account === activeAccount && view === accountViewRevision && security === accountSecurityIntent && revision === keyState.revision && !keyState.locked && item.expiresAt > Date.now();
  let remove = false;
  try {
    const result = await window.ynxWallet.walletConnectProposalAction(item.review.id, action, item.review.account);
    if (!current()) return;
    walletConnectDetail.textContent = result.ok ? (action === "approve" ? "App connected to the selected account." : "Connection declined.") : errorText(result);
    remove = result.ok || ["PROPOSAL_NOT_FOUND", "PROPOSAL_EXPIRED", "ACCOUNT_CHANGED"].includes(result.error?.code);
    if (result.ok) await refreshWalletConnectSessions();
  } catch { if(current())walletConnectDetail.textContent = "The app did not receive your response. Check the connection and try again."; }
  finally { if(approvalQueue.current === item && approvalQueue.busy)approvalQueue.finish(item.key, { remove }); }
}
document.querySelector("#reject-proposal").addEventListener("click", () => proposalAction("reject"));
document.querySelector("#approve-proposal").addEventListener("click", () => proposalAction("approve"));

let deviceCreationBusy=false,deviceCreationState={phase:'idle',effectEntryInvoked:false},deviceQueryBusy=false,deviceQuerySelection=null,deviceRegistrationUI=null,deviceFinalizationUI=null;
function renderDeviceCreationStatus(state){
 deviceCreationState=state??deviceCreationState;const d=deviceCreationState,latest=d.latestOutcome?.state;
 const text=d.account&&d.account!==keyState.account?'请切回原账户查看这次设备操作。 / Select the original account to inspect this operation.':d.cleanupUnresolved?'操作尚未完全结束，原记录已保留；请勿重复创建。 / Original records retained; cleanup is unconfirmed; do not create again.':latest==='UNKNOWN'||d.phase==='original-outcome-unknown'?'操作结果待核对，原记录已保留，不会自动重试。 / Original outcome retained; verification is required before any new attempt.':latest==='REGISTERED_LOCAL_ASSOCIATION'?'设备登记记录已保存；账户签名和转账仍需单独批准。 / Device registration retained; account signatures and transfers need separate approval.':latest==='PENDING_REGISTRATION'?'设备密钥已准备；应用登记尚未完成，需要单独确认。 / Device keys prepared; app registration still requires separate approval.':d.phase==='review'&&!d.retired?'请核对确认窗口中的应用、账户和设备。 / Review the app, account and device in the confirmation.':d.phase==='cancelled-before-effect'?'已取消，本次未发起创建。 / Cancelled before creation.':d.effectEntryInvoked?'创建请求已进入，结果尚未确认，不会自动重试。 / Creation entered; outcome unconfirmed; no automatic retry.':d.phase==='failed-before-effect'?'尚未取得有效请求，请先从原应用发起设备连接。 / Original device request unavailable; start from the app.':'从原应用发起连接后，在这里核对设备请求。 / Start a connection from the original app to review its device request.';
 document.querySelector('#app-device-status').textContent=text;
 document.querySelector('#app-device-create').disabled=deviceCreationBusy||keyState.locked||!keyState.account||(d.effectEntryInvoked&&latest!=='REGISTERED_LOCAL_ASSOCIATION')||d.cleanupUnresolved===true;
 document.querySelector('#app-device-cancel').hidden=!d.requestId||d.phase==='cancelled-before-effect'||latest==='REGISTERED_LOCAL_ASSOCIATION';document.querySelector('#app-device-cancel').disabled=deviceCreationBusy;
 document.querySelector('#app-device-query').disabled=deviceQueryBusy||keyState.locked||!keyState.account;
 if(deviceQuerySelection&&(keyState.locked||deviceQuerySelection.account!==keyState.account||deviceQuerySelection.revision!==keyState.revision))document.querySelector('#app-device-query-status').textContent='';
 deviceRegistrationUI?.render();deviceFinalizationUI?.render();
}
async function refreshDeviceCreationStatus(){if(!window.ynxWallet.deviceCreateStatus)return;try{const result=await window.ynxWallet.deviceCreateStatus();if(result?.ok)renderDeviceCreationStatus(result.value);}catch{}}
document.querySelector('#app-device-create').addEventListener('click',async()=>{
 if(deviceCreationBusy)return;deviceCreationBusy=true;renderDeviceCreationStatus();try{const result=await window.ynxWallet.prepareDeviceCreate();if(!result?.ok)document.querySelector('#app-device-status').textContent=result?.error?.message??'设备请求不可用。 / Device request unavailable.';}catch{document.querySelector('#app-device-status').textContent='设备请求未完成，请核对原应用。 / Device request incomplete; check the original app.';}finally{deviceCreationBusy=false;void refreshDeviceCreationStatus();}
});
document.querySelector('#app-device-cancel').addEventListener('click',async()=>{if(deviceCreationBusy)return;deviceCreationBusy=true;try{const result=await window.ynxWallet.cancelDeviceCreate();if(result?.ok)renderDeviceCreationStatus(result.value);}finally{deviceCreationBusy=false;void refreshDeviceCreationStatus();}});
document.querySelector('#app-device-query').addEventListener('click',async()=>{
 if(deviceQueryBusy||keyState.locked)return;deviceQueryBusy=true;const selected={account:keyState.account,revision:keyState.revision};deviceQuerySelection=selected;renderDeviceCreationStatus();
 const current=()=>!keyState.locked&&selected.account===keyState.account&&selected.revision===keyState.revision;
 try{
  const result=await window.ynxWallet.queryOriginalDevice();if(!current())return;
  const state=result?.value?.outcome?.state;
  document.querySelector('#app-device-query-status').textContent=!result?.ok?'无法完成设备查询，请核对原应用的连接请求。 / Device query unavailable; check the original app connection request.':result.value.cleanupUnresolved?'查询记录已保留，清理尚未确认。 / Original query retained; cleanup remains unconfirmed.':state==='ABSENT'?'未找到该应用设备的本地记录。 / No local record for this app device.':state==='PENDING_LOCAL_PUBLIC'?'找到待完成的本地设备记录；尚未取得登记授权。 / Pending local device record found; registration is not authorized.':state==='REGISTERED_LOCAL_PUBLIC'?'找到本地设备登记记录；连接与账户批准仍需独立确认。 / Local device registration record found; connection and account approval remain separate.':'原设备结果尚未确定；记录保留，不会自动重新创建或发送。 / Original device outcome is unknown; no automatic creation or submission.';
 }catch{if(current())document.querySelector('#app-device-query-status').textContent='设备查询未完成，未发起创建或交易。 / Device query incomplete; no creation or transaction was started.';}
 finally{deviceQueryBusy=false;renderDeviceCreationStatus();}
});
deviceRegistrationUI=bindDeviceRegistrationUI({root:document,api:window.ynxWallet,readContext:()=>keyState,readCreation:()=>deviceCreationState});
void deviceRegistrationUI.refresh();
deviceFinalizationUI=bindDeviceFinalizationUI({root:document,api:window.ynxWallet,readContext:()=>keyState});
void deviceFinalizationUI.refresh();
void refreshDeviceCreationStatus();
const providerPanel = document.querySelector("#provider-request");
window.ynxWallet.onProviderRequest(request => {
  if(request.method==='ynx_signPQNativeTransfer'&&request.origin==='ynx-wallet:local-pq'){
    const reject=()=>window.ynxWallet.providerAction(request.id,'reject');
    if(!pqTransferReviewUI.offerPQTransfer(request,()=>approvalQueue.enqueue('provider',request),reject))void Promise.resolve().then(reject).catch(()=>{});
    return;
  }
  if(request.method==='ynx_viewPQEthereumValue'&&!pqTransferReviewUI.acceptEthereumPreview()){
    void window.ynxWallet.providerAction(request.id,'reject').catch(()=>{});
    return;
  }
  approvalQueue.enqueue("provider", request);
  if(request.method==='ynx_createProductDevice')void refreshDeviceCreationStatus();
  if(request.method==='ynx_registerProductDeviceV4')void deviceRegistrationUI.refresh();
});
window.ynxWallet.onProviderRequestExpired(event => {
  const shown = approvalQueue.current?.type === "provider" && approvalQueue.current.review.id === event.id;
  approvalQueue.remove("provider", event.id);
  if(shown)walletConnectDetail.textContent = "The app request expired. Request it again from the app.";
});
async function providerAction(action) {
  if (approvalQueue.current?.type !== "provider") return;
  const item = approvalQueue.begin(approvalQueue.current.key);
  if (!item) { if (action === "reject") await window.ynxWallet.lock(); return; }
  const account = activeAccount, view = accountViewRevision, security = accountSecurityIntent, revision = keyState.revision;
  const current = () => approvalQueue.current === item && approvalQueue.busy && account === activeAccount && view === accountViewRevision && security === accountSecurityIntent && revision === keyState.revision && !keyState.locked && item.expiresAt > Date.now();
  try {
    const result = await window.ynxWallet.providerAction(item.review.id, action);
    if(!current())return;
    void nativePayProductUI?.observeOriginalDecision(item.review,action,result);
    walletConnectDetail.textContent = result.ok ? (result.value?.responseDelivered === false ? "Wallet locked before the response could be delivered. Check the app and any submitted transaction before trying again." : result.value?.status === "success" ? "Your response was delivered to the app." : result.value?.message ?? "Request declined.") : errorText(result);
  } catch { if(current())walletConnectDetail.textContent = "The response was interrupted. Check the app before requesting another signature."; }
  finally { if(approvalQueue.current === item && approvalQueue.busy)approvalQueue.finish(item.key); void refreshTransactions();void refreshDeviceCreationStatus();void deviceRegistrationUI.refresh(); }
}
document.querySelector("#reject-provider").addEventListener("click", () => providerAction("reject"));
document.querySelector("#approve-provider").addEventListener("click", () => providerAction("approve"));

let transferReview = null;
let transferInFlight = false;
let balanceRevision = 0;
const errorText = result => result?.error?.outcomeUnknown ? `${result.error.message}${result.error.transactionHash ? ` Transaction hash: ${result.error.transactionHash}.` : ""}` : result?.error?.message ?? "The wallet is unavailable. Try again shortly.";
let transactionRevision = 0;
let transactionActionRevision = 0;
desktopHistoryUI=createDesktopTransactionHistoryUI({document,getContext:()=>({account:activeAccount===keyState.account?activeAccount:null,revision:keyState.revision}),nativeAccountLabel,writeClipboard:writeReceivingClipboard,verifyRecipient:value=>window.ynxWallet.paymentRecipient(value)});
const transactionHistoryUI = createTransactionHistoryUI({
  getAccount: () => activeAccount,
  request: cursor => window.ynxWallet.transactionHistory(cursor),
  render: view => {desktopHistoryUI.render(view);desktopUI?.updateHistory(view,{account:activeAccount,revision:keyState.revision});},
});
const originalRecoveryRoot=document.querySelector('#original-transfer-recovery');
if(originalRecoveryRoot)originalRecoveryUI=createOriginalRecoveryUI({document,root:originalRecoveryRoot,api:window.ynxWallet,getContext:()=>({account:activeAccount===keyState.account?activeAccount:null,revision:keyState.revision,view:accountViewRevision,locked:keyState.locked,authenticating:keyState.authenticating})});
document.querySelector("#refresh-transaction-history").addEventListener("click", () => void transactionHistoryUI.refresh());
document.querySelector("#older-transaction-history").addEventListener("click", () => void transactionHistoryUI.older());
function clearTransactionResolution() {
  ++transactionRevision; ++transactionActionRevision;
  document.querySelector("#refresh-pending-transactions").disabled = true;
  const oldList=document.querySelector("#pending-transactions");oldList.replaceChildren();
  delete oldList.dataset.snapshotAccount;delete oldList.dataset.snapshotRevision;delete oldList.dataset.snapshotLocked;delete oldList.dataset.snapshotAuthenticating;delete oldList.dataset.snapshotTime;delete oldList.dataset.snapshotStale;delete oldList.dataset.readUnavailable;
  document.querySelector("#transaction-resolution").hidden = true;
  document.querySelector("#transaction-resolution-result").textContent = "";
  document.querySelector("#transaction-journal-preservation").hidden = true;
}
// A UI deadline does not cancel the underlying IPC. Keep physical slots until
// settlement so repeated refreshes and account switches cannot pile up reads.
const pendingTransactionReads = new Set();
// A UI deadline does not end an Electron IPC. Count the physical operation
// across row refreshes and original query modes until it settles. Some typed
// queries may retain an observation in the existing journal after timeout.
const pendingPQOriginalReads = new Set();
const pendingNativeOriginalChecks = new Set();
const originalReadUnavailableErrors = new WeakSet();
function originalReadUnavailable(message){const error=Error(message);originalReadUnavailableErrors.add(error);return error;}
function readPQOriginalBounded(action) {
  if(pendingPQOriginalReads.size>=2)return Promise.reject(originalReadUnavailable('Earlier original reads are still running'));
  let value;try{value=action();}catch(error){return Promise.reject(error);}
  const token={},physical=Promise.resolve(value);pendingPQOriginalReads.add(token);
  physical.then(()=>pendingPQOriginalReads.delete(token),()=>pendingPQOriginalReads.delete(token));
  let timer;const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(originalReadUnavailable('Original read timed out')),15000);timer?.unref?.();});
  return Promise.race([physical,deadline]).finally(()=>clearTimeout(timer));
}
function checkNativeOriginalBounded(account,hash,action){
  const key=account+':'+hash;
  if(pendingNativeOriginalChecks.has(key))return Promise.reject(originalReadUnavailable('The original check is still running'));
  return readPQOriginalBounded(()=>{
    const physical=Promise.resolve(action());pendingNativeOriginalChecks.add(key);
    physical.then(()=>pendingNativeOriginalChecks.delete(key),()=>pendingNativeOriginalChecks.delete(key));return physical;
  });
}
function readPendingTransactionsBounded() {
  if (pendingTransactionReads.size >= 2) return Promise.reject(Object.assign(Error('Earlier reads are still running'), { code: 'PENDING_READS_BUSY' }));
  let result; try { result = window.ynxWallet.pendingTransactions(); } catch (error) { return Promise.reject(error); }
  const token = {}, physical = Promise.resolve(result); pendingTransactionReads.add(token);
  physical.then(() => pendingTransactionReads.delete(token), () => pendingTransactionReads.delete(token));
  let timer; const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Pending read timed out')), 15000); timer?.unref?.(); });
  return Promise.race([physical, deadline]).finally(() => clearTimeout(timer));
}
async function refreshTransactions() {
  if (!window.ynxWallet.pendingTransactions) return;
  const revision = ++transactionRevision, account = activeAccount;
  const panel = document.querySelector("#transaction-resolution"), list = document.querySelector("#pending-transactions");
  if (!account) { clearTransactionResolution(); return; }
  const security={revision:keyState.revision,locked:keyState.locked,authenticating:keyState.authenticating};
  const current = () => revision === transactionRevision && account === activeAccount;
  const readCurrent=()=>current()&&security.revision===keyState.revision&&security.locked===keyState.locked&&security.authenticating===keyState.authenticating;
  const sameSnapshot=()=>list.dataset.snapshotAccount===account&&list.dataset.snapshotRevision===String(security.revision)&&list.dataset.snapshotLocked===String(security.locked)&&list.dataset.snapshotAuthenticating===String(security.authenticating)&&Boolean(list.dataset.snapshotTime)&&list.children.length>0;
  const retireButtons=()=>{for(const button of list.querySelectorAll('button'))button.disabled=true;};
  const unavailable=(saturated=false)=>{list.dataset.readUnavailable='true';document.querySelector('#transaction-journal-preservation').hidden=false;panel.hidden=false;if(sameSnapshot()){retireButtons();list.dataset.snapshotStale='true';copyUI(document.querySelector('#transaction-resolution-result'),saturated?'Earlier reads are still running. Last read {time}; previous results are shown without actions. Try refresh after a read finishes. / 之前的读取仍在进行，上次读取 {time}；旧记录的操作已停用，请等读取结束后刷新。':'Transaction records unavailable. Last read {time}; previous results are shown without actions. / 无法读取交易记录，上次读取 {time}；以下为旧快照，操作已停用。',{time:new Date(Number(list.dataset.snapshotTime)).toLocaleTimeString()});}else{list.replaceChildren();copyUI(document.querySelector('#transaction-resolution-result'),saturated?'Earlier reads are still running. Try refresh after a read finishes; original transaction records remain unresolved. / 之前的读取仍在进行，请等读取结束后刷新；原交易记录仍待核对。':'The local transaction journal is unavailable. New transfers remain blocked.');}};
  const refresh = document.querySelector("#refresh-pending-transactions");
  refresh.disabled = true;if(sameSnapshot())retireButtons();
  try {
    let result;try{result=await readPendingTransactionsBounded();}catch(error){if(readCurrent())unavailable(error?.code==='PENDING_READS_BUSY');return;}
    if (!readCurrent()) return;
    const records=projectPendingTransactions(result,account);
    if (!readCurrent()) return;
    if(records===null){unavailable();return;}
    const stale=list.dataset.snapshotStale==='true';list.replaceChildren();
    if(stale||list.dataset.readUnavailable==='true'){document.querySelector('#transaction-resolution-result').textContent='';document.querySelector('#transaction-journal-preservation').hidden=true;delete list.dataset.snapshotStale;delete list.dataset.readUnavailable;}
    panel.hidden = records.length === 0 && !document.querySelector("#transaction-resolution-result").textContent;
    for (const record of records) {
      const row = document.createElement("div"), description = document.createElement("p");
      if(record.signingUnknown){
        description.textContent="签名结果未知；保留原操作，不重新签名或发送。 / Signing outcome unknown. Preserve the original; no replacement signature or send.";
        row.append(description);
        if(record.unverifiedResultInMemory){const notice=document.createElement('p');notice.textContent='未验证的原返回数据仅保存在当前进程内，请保持钱包打开；这不代表签名成功或已保存。 / Unverified original output is held only in this process. Keep Wallet open; this does not establish a successful or saved signature.';row.append(notice);}
        if(record.signingOperation){const facts=document.createElement('p');facts.textContent=`原审批操作 / Original review operation: ${record.signingOperation.operationId}\n类型 / Type: ${record.signingOperation.kind}\n此标识仅用于关联，不证明签名结果。 / This reference identifies the review only; it does not prove the signing outcome.`;facts.style.whiteSpace='pre-wrap';row.append(facts);}
        if(record.signingIntent){
          const intent=record.signingIntent;
          const facts=document.createElement('p');
          facts.textContent=`原操作 / Original operation: ${intent.operationId}\n收款地址 / Recipient: ${intent.recipient}\n金额（原子单位） / Amount (atoms): ${intent.amountAtoms}\n最高费用（原子单位） / Maximum fee (atoms): ${intent.feeAtoms}\nNonce: ${intent.nonce}\nNetwork: ${intent.networkId} · ${intent.nativeChainId}`;
          facts.style.whiteSpace='pre-wrap';row.append(facts);
          const heldNotice='本次运行仍保留着原转账，签名结果未知。请保持钱包开启，稍后刷新记录，不要重复付款。 / Wallet still holds this transfer. The signature is unconfirmed. Keep Wallet open and refresh later. Do not pay again.';
          if(record.originalReadHeld&&!record.unverifiedResultInMemory){
            description.textContent=heldNotice;
          }
          if(record.originalQuery){
            const recovered=hash=>{
              description.textContent='已找到原签名。提交和到账仍未确认，请勿重复付款。';
              const line=document.createElement('p');line.textContent='原交易哈希 '+hash;
              line.style.overflowWrap='anywhere';row.append(line);
            };
            if(record.originalQuery.hash)recovered(record.originalQuery.hash);
            else if(!record.unverifiedResultInMemory&&typeof window.ynxWallet.readOriginalSignature==='function'){
              const read=document.createElement('button');read.type='button';read.textContent='查询原签名';
              read.disabled=security.locked||security.authenticating;
              read.addEventListener('click',async()=>{
                if(!readCurrent()||read.disabled||security.locked||security.authenticating)return;
                read.disabled=true;
                try{
                  const outcome=await checkNativeOriginalBounded(account,'v2:'+intent.operationId,
                    ()=>window.ynxWallet.readOriginalSignature(intent.operationId));
                  if(!readCurrent())return;
                  if(outcome?.ok===false){
                    // Only a local explanation. No returned text, signature or
                    // claim of submission is trusted on the error path.
                    const code=outcome.error?.code;
                    if(code==='PQ_NATIVE_OWNER_STILL_HELD'){
                      description.textContent=heldNotice;read.remove();return;
                    }
                    if(code==='PQ_NATIVE_V2_ORIGINAL_OWNER_NOT_SUPPLIED'){
                      description.textContent='本版本暂不支持查询原签名。请保留原设备和记录，更新钱包后再查。勿重新签名或付款。 / This version cannot look up the original signature. Keep this device and record. Update Wallet and check again without signing or paying again.';
                      read.remove();return;
                    }
                    if(code==='AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED'){
                      description.textContent='本机的钱包组件尚未获准查询原签名。原结果仍未知，请保留记录，勿重复付款。 / This Wallet installation is not approved to read the original signature. Keep the record. The outcome is unknown. Do not pay again.';
                      return;
                    }
                  }
                  const view=projectOriginalSignatureRead(outcome,account,intent);
                  if(view.hash){read.remove();recovered(view.hash);return;}
                  description.textContent=view.observation==='recorded-failure'
                    ?'原签名器记录了失败。请保留原操作，未发起新的转账。'
                    :'尚未取得原签名结果。保留原操作，稍后再查，请勿重复付款。';
                }catch(error){
                  if(readCurrent())description.textContent=originalReadUnavailableErrors.has(error)
                    ?'先前的查询仍未结束。请稍后刷新记录，勿重新签名或付款。 / A read is still pending. Refresh later. Do not sign or pay again.'
                    :'暂时无法查询原签名。请使用已登记的原设备，勿重新签名或付款。';
                }finally{if(readCurrent())read.disabled=false;}
              });
              row.append(read);
            }
          }
        }
        if(record.typedSigningIntent){
          const intent=record.typedSigningIntent,facts=document.createElement('p');
          facts.textContent=`原操作 / Original operation: ${intent.operationId}\n账户 / Account: ${intent.account}\n网络 / Network: ${intent.networkId} · ${intent.nativeChainId}\nNonce: ${intent.nonce}\n原意图摘要 / Intent digest: ${intent.intentDigest}`;
          facts.style.whiteSpace='pre-wrap';row.append(facts);
        }
        list.append(row);continue;
      }
      if(record.kind==='pq-ethereum-value'){
        description.textContent='PQ Ethereum Value 原件 / PQ Ethereum Value original · '+record.hash;row.append(description);
        const notice=document.createElement('p');notice.textContent=record.status==='pq-save-unconfirmed'?'原签名结果已保留，保存尚未确认。保留原操作；不重签、不发送。 / Original signed result retained; storage unconfirmed. Preserve the original; no re-sign or send.':'原签名已保存在本地；节点结果尚未核对。原件保留，不重签或发送。 / Original signature saved locally; node outcome has not been checked. Original retained, no re-sign or send.';
        row.append(notice);
        if(record.ethereumIntent){const intent=record.ethereumIntent,facts=document.createElement('p');facts.textContent=`原操作 / Original operation: ${record.operationId}\n收款地址 / Recipient: ${intent.recipient}\n金额（账本原始整数） / Value (ledger integer): ${intent.value}\n最高费用（账本原始整数） / Maximum fee (ledger integer): ${intent.maximumFee}\nNonce: ${intent.nonce}\nNetwork: ${intent.networkId}`;facts.style.whiteSpace='pre-wrap';row.append(facts);}
        if(record.status==='pq-signed-unsubmitted'){
          const local=document.createElement('button');local.type='button';local.textContent='只读核对本地原件 / Check local original (read only)';local.disabled=keyState.locked||keyState.authenticating||typeof window.ynxWallet.pqTransactionStatus!=='function';let localBusy=false;
          local.addEventListener('click',async()=>{
            if(localBusy||!readCurrent()||keyState.locked||keyState.authenticating||typeof window.ynxWallet.pqTransactionStatus!=='function')return;
            localBusy=true;local.disabled=true;const action=++transactionActionRevision,keyRevision=keyState.revision;
            const live=()=>readCurrent()&&action===transactionActionRevision&&keyRevision===keyState.revision&&!keyState.locked&&!keyState.authenticating;
            try{const response=await readPQOriginalBounded(()=>window.ynxWallet.pqTransactionStatus(record.hash));if(!live())return;const observed=projectPQOriginalObservation(response,{account,hash:record.hash,kind:record.kind});if(!live())return;
              document.querySelector('#transaction-resolution-result').textContent=observed?.outcome==='original-retained-locally'?'已在本地找到同一原件；此项仅核对保留记录，未验签、未查询链上，不代表提交或确认。 / Same original retained locally. Custody check only; no signature verification, chain query, submission or confirmation claim.':'本地原件尚未核实；保留记录，不重签或重发。 / Local original unverified; retained without re-sign or resend.';
            }catch{if(live())document.querySelector('#transaction-resolution-result').textContent='无法核对本地原件；记录保留，不重签或重发。 / Local original could not be checked; retained without re-sign or resend.';}
            finally{localBusy=false;if(readCurrent()&&!keyState.locked&&!keyState.authenticating)local.disabled=false;}
          });row.append(local);
          const query=document.createElement('button');query.type='button';query.textContent='核对节点观察 / Check node observation';query.disabled=keyState.locked||keyState.authenticating||typeof window.ynxWallet.queryPQSubmission!=='function';let busy=false;
          query.addEventListener('click',async()=>{
            if(busy||!readCurrent()||keyState.locked||keyState.authenticating||typeof window.ynxWallet.queryPQSubmission!=='function')return;
            busy=true;query.disabled=true;const action=++transactionActionRevision,keyRevision=keyState.revision;
            const live=()=>readCurrent()&&action===transactionActionRevision&&keyRevision===keyState.revision&&!keyState.locked&&!keyState.authenticating;
            try{const response=await readPQOriginalBounded(()=>window.ynxWallet.queryPQSubmission(record.hash));if(!live())return;const observed=projectPQEthereumNodeObservation(response,{account,hash:record.hash,operationId:record.operationId});if(!live())return;
              document.querySelector('#transaction-resolution-result').textContent=observed?.observation==='unknown'?'节点暂不能确认原交易结果；这不证明未发送。原件保留，不重签或重发。 / Node outcome unknown; not proof that it was never sent. Original retained, no re-sign or resend.':observed?.observation==='committed-on-configured-rpc'?'配置的节点报告原交易已执行；尚未验证独立最终性。原件保留，不重签或重发。 / Configured node reports the original executed; independent finality is not verified. Original retained, no re-sign or resend.':'节点查询不可用；原件保留，不重签或重发。 / Node query unavailable; original retained, no re-sign or resend.';
            }catch{if(live())document.querySelector('#transaction-resolution-result').textContent='无法核对节点观察；原件保留，不重签或重发。 / Node observation could not be checked; original retained, no re-sign or resend.';}
            finally{busy=false;if(readCurrent()&&!keyState.locked&&!keyState.authenticating)query.disabled=false;}
          });row.append(query);
        }
        appendPQOriginalRecoveryActions({row,record,api:window.ynxWallet,getKeyState:()=>keyState,isCurrent:current,onResult:text=>{document.querySelector('#transaction-resolution-result').textContent=text;},onRefresh:()=>{void refreshTransactions();}});list.append(row);continue;
      }
      if(['pq-transfer','pq-migration','pq-revocation','pq-typed-action','pq-account-initial'].includes(record.kind)){
        const kind=record.kind==='pq-account-initial'?'PQ 新账户登记原件（未准入） / PQ initial registration original (not admitted)':record.kind==='pq-transfer'?'PQ 转账 / PQ transfer':record.kind==='pq-migration'?'PQ 账户迁移 / PQ account migration':record.kind==='pq-typed-action'?'PQ 原操作记录 / PQ original action':'PQ 终止授权 / Terminal PQ revocation';
        description.textContent=kind+' · '+record.hash;row.append(description);
        const notice=document.createElement('p');notice.textContent=({'pq-finalized-succeeded':'共识最终确认：交易执行成功；原交易与证据已归档，不授予 Native/Root 权限。 / Consensus-finalized: execution succeeded. Original and evidence archived; no Native/Root grant.','pq-finalized-rejected':'共识最终确认：链上执行拒绝；原交易与证据已归档，不是证明校验失败，也不授予重试。 / Consensus-finalized: rejected on-chain. Original and evidence archived; not a proof-verifier error or retry permission.','pq-finality-save-unknown':'已核验的终态尚未确认保存；保留原交易和同一结果，仅可接续本地保存，不重跑证明、重签或重发。 / Verified terminal result storage unconfirmed. Preserve the same result; local save only, no proof rerun, re-sign or resend.','pq-save-unconfirmed':'签名结果已保留，持久化保存尚未确认。请保持钱包运行；不会重新签名或发送。 / Signed result retained; durable saving is unconfirmed. Keep Wallet running; no replacement signature or send.','pq-signed-unsubmitted':'签名结果已本地保存，尚未提交。不代表链上确认、迁移或撤销成功，不允许直接重试。 / Signed result saved locally, not submitted. Not chain confirmation, migration or revocation success; no direct retry.','pq-submission-unknown':'已进入原提交流程，结果未知。保留同一原件，不视为未提交，不自动重新签名或重发。 / Original submission entered; outcome unknown. Original retained, not reset to unsubmitted; no re-sign or automatic send.','pq-inclusion-observed':'已观察到同一原件入块；不代表独立共识最终性。原件与历史保留，不重发。 / Inclusion of the same original observed, not independent consensus finality. Original and history retained; no resend.','pq-rejection-observed':'观察到原提交被拒绝；原件仍保留，不自动重签或重发。 / Original submission rejection observed; original retained without automatic re-sign or resend.'})[record.status];
        row.append(notice);
        appendPQOriginalRecoveryActions({row,record,api:window.ynxWallet,getKeyState:()=>keyState,isCurrent:current,onResult:text=>{document.querySelector('#transaction-resolution-result').textContent=text;},onRefresh:()=>{void refreshTransactions();}});
        appendPQProgressActions({row,record,api:window.ynxWallet,getKeyState:()=>keyState,isCurrent:current,onResult:text=>{document.querySelector('#transaction-resolution-result').textContent=text;},onRefresh:()=>{void refreshTransactions();},runOriginalRead:action=>readPQOriginalBounded(action)});
        if(typeof appendPQAccountInitialReviewAction!=='undefined')appendPQAccountInitialReviewAction({row,record,api:window.ynxWallet,getKeyState:()=>keyState,isCurrent:current,onResult:text=>{document.querySelector('#transaction-resolution-result').textContent=text;}});
        if(record.kind!=='pq-typed-action'&&typeof appendPQBroadcastActions!=='undefined')appendPQBroadcastActions({row,record,api:window.ynxWallet,getKeyState:()=>keyState,isCurrent:current,onResult:text=>{document.querySelector('#transaction-resolution-result').textContent=text;},onRefresh:()=>{void refreshTransactions();},runOriginalQuery:readPQOriginalBounded});
        if(record.kind==='pq-revocation'&&record.status==='pq-signed-unsubmitted'){
          const unavailable=document.createElement('p');unavailable.textContent='当前可信节点的撤销原件查询格式尚未接通。保留本地原件；不表示已撤销，不重新签名或发送。 / Trusted revocation lookup is not yet supplied. Local original retained; no claim of revocation, no re-sign or send.';row.append(unavailable);
        }
        if(record.status==='pq-signed-unsubmitted'&&record.kind!=='pq-revocation'&&!(record.kind==='pq-typed-action'&&record.resultCaptureUnconfirmed===true)){
          if(record.kind==='pq-typed-action'){const note=document.createElement('p');note.textContent='原状态观察可能保存到本地；不会重新签名或发送。 / An original status observation may be saved locally; no re-sign or send.';row.append(note);}
          const check=document.createElement('button');check.type='button';check.textContent='只读核对原件 / Check original (read only)';check.disabled=keyState.locked||keyState.authenticating;let busy=false;
          check.addEventListener('click',async()=>{
            if(busy||!readCurrent()||keyState.locked||keyState.authenticating)return;busy=true;check.disabled=true;
            const action=++transactionActionRevision,keyRevision=keyState.revision,live=()=>readCurrent()&&action===transactionActionRevision&&keyRevision===keyState.revision&&!keyState.locked&&!keyState.authenticating;
            try{const response=await readPQOriginalBounded(()=>window.ynxWallet.pqTransactionStatus(record.hash));if(!live())return;const observed=projectPQOriginalObservation(response,{account,hash:record.hash,kind:record.kind});
              if(!live())return;document.querySelector('#transaction-resolution-result').textContent=observed?({'original-retained-locally':'已在本地找到同一原件；此项仅核对保留记录，未验签、未查询链上，不代表提交或确认。 / Same original retained locally. Custody check only; no signature verification, chain query, submission or confirmation claim.','typed-commit-observed':'节点报告原交易已执行；独立最终性尚未核验，原件保留。 / Node reports execution; independent finality unverified, original retained.','typed-rejection-observed':'节点报告原交易执行失败；独立证明尚未核验，原件保留，不重签或重发。 / Node reports rejection; independent proof unverified, original retained without re-sign or send.','typed-outcome-unknown':'节点尚不能确认原交易结果；保留 UNKNOWN，不重签或重发。 / Node cannot confirm the original outcome; UNKNOWN retained, no re-sign or send.','original-verified-locally':'本地原操作、双签名及原始快照已核对；未查询链上状态，不代表已提交或最终确认。 / Original action, both signatures and original snapshots verified locally. No chain query, submission or finality claim.','pending-local-durable':'原件已存在于节点本地快照，尚未入块。原件保留，不重试。 / Pending in the local snapshot; original retained, no retry.','local-inclusion-durable':'原件已在节点本地快照中入块，不代表共识最终性；原件保留。 / Local durable inclusion, not consensus finality; original retained.','not-found-observed':'该节点当前未找到原件，不证明未发生；保留 UNKNOWN，不重签或重发。 / Not found at this producer; UNKNOWN retained, no replacement signature or send.','outcome-unknown':'原件结果仍未知；保留原件，不重签或重发。 / Outcome unknown; original retained, no replacement signature or send.'}[observed.outcome]):'可信原件查询未供给或被拒绝；记录保留，不自动重试。 / Trusted lookup unavailable or refused; original retained, no automatic retry.';
            }catch{if(live())document.querySelector('#transaction-resolution-result').textContent='无法核实原件结果；记录保留，不重签或重发。 / Original outcome unverified; retained without re-signing or sending.';}
            finally{busy=false;if(readCurrent()&&!keyState.locked&&!keyState.authenticating)check.disabled=false;}
          });row.append(check);
        }
        if(typeof appendPQFinalityActions!=='undefined')appendPQFinalityActions({row,record,api:window.ynxWallet,getKeyState:()=>keyState,isCurrent:current,onResult:text=>{document.querySelector('#transaction-resolution-result').textContent=text;}});
        list.append(row);continue;
      }
      copyUI(description,"{amount} YNXT to {to} · {hash}",{amount:record.amount,to:record.to,hash:record.hash}); row.append(description);
      if(record.localRetention){
        const warning=document.createElement("p");warning.textContent="Original signed transaction retained only in this running Wallet. Durable saving is unresolved; keep Wallet running. Do not resend or sign a replacement.";row.append(warning);
        for(const cause of [record.localRetention.originalCause,record.localRetention.storageCause])if(cause){const detail=document.createElement("p");detail.textContent=cause.message;row.append(detail)}
        const save=document.createElement("button");save.type="button";save.textContent="Save original locally / 本地保存原签名";save.disabled=keyState.locked;let saveBusy=false;
        save.addEventListener("click",async()=>{
          if(saveBusy||!current()||keyState.locked)return;
          saveBusy=true;save.disabled=true;
          const action=++transactionActionRevision,keyRevision=keyState.revision;
          const live=()=>current()&&action===transactionActionRevision&&keyRevision===keyState.revision&&!keyState.locked;
          try{
            const response=await window.ynxWallet.saveTransactionOriginal(record.hash);if(!live())return;
            const value=response?.value;
            document.querySelector("#transaction-resolution-result").textContent=response?.ok===true&&value?.account===account&&value?.hash===record.hash&&value.savedLocally===true&&value.submitted===false&&value.confirmed===false?"Saved locally. This action did not send a transaction. / 已本地保存，此操作未发送交易。":errorText(response);
          }catch{if(live())document.querySelector("#transaction-resolution-result").textContent="Saving could not be verified. Keep Wallet running and preserve the original. / 无法确认保存成功，请保持钱包运行。"}
          finally{saveBusy=false;if(current())save.disabled=keyState.locked;if(live())void refreshTransactions()}
        });row.append(save);
        list.append(row);continue;
      }
      for (const retry of [false, ...(record.canRetryExact ? [true] : [])]) {
        const button = document.createElement("button"); button.type = "button";
        copyUI(button,retry ? "Retry identical signed transaction" : "Check receipt");
        button.disabled = retry && keyState.locked;
        if (retry) button.dataset.retryTransaction = "true";
        let actionBusy = false;
        button.addEventListener("click", async () => {
          if (actionBusy || !current() || retry && keyState.locked) return;
          actionBusy = true;
          const action = ++transactionActionRevision, keyRevision = keyState.revision;
          const actionCurrent = () => current() && action === transactionActionRevision && keyRevision === keyState.revision;
          button.disabled = true;
          try {
            const response = await (retry ? window.ynxWallet.retryTransaction(record.hash) : checkNativeOriginalBounded(account,record.hash,()=>window.ynxWallet.transactionStatus(record.hash)));
            if (!actionCurrent()) return;
            const outcome=projectTransactionResolution(response,{account,hash:record.hash,retry});
            if (!actionCurrent()) return;
            const resultNode=document.querySelector("#transaction-resolution-result");
            if(outcome===null) resultNode.textContent=errorText(response);
            else if(outcome.confirmed) copyUI(resultNode,outcome.successful ? "Transaction mined successfully in the node's completed local snapshot. Actual fee: {fee} YNXT. Consensus finality is not established by this proof." : "Transaction failed in the node's completed local snapshot. Actual fee: {fee} YNXT. Consensus finality is not established by this proof.",{fee:outcome.actualFee});
            else if(outcome.status==='local-rejection-saved') resultNode.textContent='The original node rejection is saved locally. No transaction was resent; this is not consensus finality. / 原节点拒绝记录已本地保存；未重发交易，也不代表共识最终性。';
            else copyUI(resultNode,outcome.durabilityStatus === "pending_durable" ? "The node saved this transaction, but it has not been mined. This account remains blocked from creating a new transfer." : "A complete durable mined receipt is still unavailable. This account remains blocked from creating a new transfer.");
            if (outcome?.confirmed) void refreshAssets();
          } catch(error) { if (actionCurrent()) {if(!retry&&originalReadUnavailableErrors.has(error))document.querySelector("#transaction-resolution-result").textContent='The original check may still be running and may save a local observation. Keep this original; wait for it to finish before checking again. / 原记录核对可能仍在运行并可能保存本地观察；请保留原件，等待完成后再核对。';else copyUI(document.querySelector("#transaction-resolution-result"),"The transaction outcome could not be checked. Keep its hash and try checking again.");} }
          finally {
            actionBusy = false;
            if (current()) button.disabled = retry && keyState.locked;
            if (actionCurrent()) { void refreshTransactions(); void transactionHistoryUI.refresh(); }
          }
        });
        row.append(button);
      }
      const checkNote=document.createElement('p');checkNote.textContent='Checking may save the same original observation locally; it does not resend the transaction. / 核对可能保存同一原观察记录，不会重发交易。';row.append(checkNote);
      if (!record.canRetryExact) { const note = document.createElement("p"); copyUI(note,"Retry is unavailable for this record. Check the saved hash; do not recreate or resend the transaction. / 此记录不允许直接重试。请核查已保存的交易哈希，不要重新签名或发送。"); row.append(note); }
      list.append(row);
    }
    list.dataset.snapshotAccount=account;list.dataset.snapshotRevision=String(security.revision);list.dataset.snapshotLocked=String(security.locked);list.dataset.snapshotAuthenticating=String(security.authenticating);list.dataset.snapshotTime=String(Date.now());
  } catch { if (readCurrent()) { list.replaceChildren();delete list.dataset.snapshotAccount;delete list.dataset.snapshotTime;delete list.dataset.snapshotStale;list.dataset.readUnavailable='true';document.querySelector('#transaction-journal-preservation').hidden=false;panel.hidden = false; copyUI(document.querySelector("#transaction-resolution-result"),"The local transaction journal is unavailable. New transfers remain blocked."); } }
  finally { if (readCurrent()) refresh.disabled = false; }
}
document.querySelector("#refresh-pending-transactions").addEventListener("click", () => {
  if (!activeAccount || document.querySelector("#refresh-pending-transactions").disabled) return;
  document.querySelector("#transaction-resolution-result").textContent = "";
  return refreshTransactions();
});
function clearAssetBalance() {
  discardObservation();
  ++balanceRevision;
  lastBalanceCheckedAt = null;
  document.querySelector("#balance-value").textContent = "—";
  document.querySelector("#asset-balance").textContent = "—";
  document.querySelector("#balance-status").textContent = "";
}
function retainAssetBalanceForRefresh(){
  if(!lastBalanceCheckedAt){clearAssetBalance();return;}
  ++balanceRevision;
  copyUI(document.querySelector("#balance-status"),"Update pending · Last updated {time}",{time:new Date(lastBalanceCheckedAt).toLocaleTimeString()});
}
// Read-only observations have their own lifetime. The timestamp is taken
// before IPC, so time spent waiting for the vault or a network counts too.
const LOCAL_OBSERVATION_MS=30_000;
let visibleObservation=null;
function discardObservation(){
  if(visibleObservation)clearTimeout(visibleObservation.timer);
  visibleObservation=null;
}
function observationClock(){
  return {wall:Date.now(),elapsed:globalThis.performance?.now?.()??Date.now()};
}
function expireObservation(view=visibleObservation){
  if(!view||view!==visibleObservation)return;
  const status=document.querySelector("#balance-status");
  if(view.account!==activeAccount||view.revision!==balanceRevision||
     keyState.locked||keyState.authenticating||keyState.revision!==view.keyRevision){
    discardObservation();
    status.textContent='';
    return;
  }
  const now=observationClock();
  const wall=now.wall-view.start.wall,elapsed=now.elapsed-view.start.elapsed;
  const remaining=LOCAL_OBSERVATION_MS-Math.max(wall,elapsed);
  if(wall<0||elapsed<0||!(remaining>0)){
    discardObservation();
    status.textContent=document.documentElement.lang.startsWith('zh')?
      '上次查询已过期。请刷新以核对最新余额。':'Last check expired. Refresh to check the balance again.';
    return;
  }
  clearTimeout(view.timer);
  view.timer=setTimeout(()=>expireObservation(view),Math.ceil(remaining));
  view.timer?.unref?.();
}
// A suspended renderer may not run its timers until after resume.
window.addEventListener?.('focus',()=>expireObservation());
document.addEventListener?.('visibilitychange',()=>expireObservation());
let balanceFlight = null, lastBalanceCheckedAt = null;
const balanceFlights = new Map(), balanceUnderlying = new Set();
const BALANCE_WAIT_MS = 75000, BALANCE_MAX_UNDERLYING = 2;
// For the explicit isolated test profile, disclose a public address only for
// the selected account. Other accounts and later unlocks start unqueried.
let localReadRevision=-1;
function checkReceivingAddressBalance(){
  const sheet=document.querySelector('#receive-sheet');
  const address=document.querySelector('#receive-address').value;
  if(!sheet.open||sheet.dataset.receiveState!=='ready'||sheet.dataset.receiveFormat!=='ynx'||
     window.ynxWallet?.localAccountQA!==true||window.ynxWallet.localLedger!==true||
     !activeAccount||!address||accountState?.account!==activeAccount||accountState.ynxAccount!==address||
     keyState.locked||keyState.authenticating||keyState.account!==activeAccount)return;
  // Exactly the same opt-in and queue as the overview. A lookup never
  // attributes a receipt to a sender or changes a pending operation.
  sheet.close();
  document.querySelector('#refresh-balance').focus();
  return requestBalanceFromHome();
}
function requestBalanceFromHome(){
  if(window.ynxWallet?.localAccountQA===true&&window.ynxWallet.localLedger&&!keyState.locked&&!keyState.authenticating&&activeAccount){
    localReadRevision=balanceRevision;
  }
  return refreshAssets();
}
async function refreshAssets() {
  const revision = balanceRevision, account = activeAccount;
  if (!account) { balanceFlight = null; return; }
  if(window.ynxWallet?.localAccountQA===true&&!window.ynxWallet.localLedger){
    clearAssetBalance();
    document.querySelector('#balance-status').textContent=document.documentElement.lang.startsWith('zh')?'离线测试版无法查询余额。可查看地址、导出收款码或核对转账草稿。':'Balance unavailable offline. View your address, save a QR code, or check a draft.';
    return;
  }
  if(window.ynxWallet?.localAccountQA===true&&window.ynxWallet.localLedger&&
     (revision!==localReadRevision||keyState.locked||keyState.authenticating)){
    document.querySelector('#balance-status').textContent=document.documentElement.lang.startsWith('zh')?
      '点刷新，向本机测试链查询此地址。余额仅供核对。':'Refresh to check this address on the local test network. Read only.';
    return;
  }
  // Keep one outstanding read per account, even if the view switches away
  // and back; another account never waits for this account’s request.
  const existing = balanceFlights.get(account);
  if (existing) {
    existing.queued = true;
    if(existing.timedOut){copyUI(document.querySelector("#balance-status"),lastBalanceCheckedAt?"Balance checks are still waiting for earlier requests. Showing the last observed balance from {time}.":"Balance checks are still waiting for earlier requests to finish. Try refreshing after they complete.",lastBalanceCheckedAt?{time:new Date(lastBalanceCheckedAt).toLocaleString()}:{});return existing.promise;}
    balanceFlight = existing; return existing.promise;
  }
  const current = () => revision === balanceRevision && account === activeAccount;
  if (balanceUnderlying.size >= BALANCE_MAX_UNDERLYING) {
    balanceFlight = null;
    copyUI(document.querySelector("#balance-status"),lastBalanceCheckedAt?"Balance checks are still waiting for earlier requests. Showing the last observed balance from {time}.":"Balance checks are still waiting for earlier requests to finish. Try refreshing after they complete.",lastBalanceCheckedAt?{time:new Date(lastBalanceCheckedAt).toLocaleString()}:{});
    return;
  }
  const observed=window.ynxWallet?.localAccountQA===true&&window.ynxWallet.localLedger===true
    ? {account,revision,keyRevision:keyState.revision,start:observationClock(),timer:null} : null;
  discardObservation();
  if (!lastBalanceCheckedAt) copyUI(document.querySelector("#balance-status"),"Checking YNX Testnet…");
  // Normalize a synchronous bridge throw into a rejected promise before
  // assigning the flight. Otherwise finally can clear the slot before the
  // assignment, leaving an already-completed flight stuck forever.
  let request;
  try { request = window.ynxWallet.balance(); } catch (error) { request = Promise.reject(error); }
  const flight = {account, queued:false, timedOut:false, physicalSettled:false, promise:null};
  balanceFlight = flight; balanceFlights.set(account,flight); balanceUnderlying.add(flight);
  const underlying = Promise.resolve(request);
  // A renderer deadline does not cancel IPC. Only actual settlement releases
  // this slot; timed-out reads therefore cannot accumulate without bound.
  const settlePhysical=()=>{flight.physicalSettled=true;balanceUnderlying.delete(flight);if(balanceFlights.get(account)===flight)balanceFlights.delete(account);if(flight.timedOut&&flight.queued&&activeAccount===account){flight.queued=false;void refreshAssets();}};
  underlying.then(settlePhysical,settlePhysical);
  let timer;
  const deadline = new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error("Balance check timed out"),{code:"BALANCE_VIEW_TIMEOUT"})),BALANCE_WAIT_MS);timer?.unref?.();});
  flight.promise = (async () => { try {
    const result = await Promise.race([underlying,deadline]);
    if (!current()) return;
    if (!result.ok) throw new Error("Balance unavailable");
    const value=result.value;
    if (value?.kind === 'isolated-ledger') {
      const row = value.observation;
      if (!observed || value.account !== account || row?.owner !== account || value.transferEnabled !== false ||
          row.accountAuthorized !== false || row.independentFinality !== false || row.sourceAdmission !== false) throw Error('Invalid observation');
      // Never project lab data into the available amount or a send/max value.
      lastBalanceCheckedAt = null;
      document.querySelector("#balance-value").textContent = "—";
      document.querySelector("#asset-balance").textContent = "—";
      visibleObservation=observed;
      expireObservation(observed);
      if(visibleObservation!==observed)return;
      const zh=document.documentElement.lang.startsWith('zh');
      const amount = row.accountAbsent ? (zh?'该高度未收录此账户，余额未知':'Account absent at this height. Balance unknown') : row.balance+' YNXT · nonce '+row.nonce;
      document.querySelector("#balance-status").textContent = (zh?'本机测试链 · 只读':'Local test only · Read only')+' · '+amount+(zh?' · 区块 ':' · Block ')+row.stateHeight+' · '+new Date(observed.start.wall).toLocaleTimeString();
      return;
    }
    if(observed)throw new Error("Expected a read-only observation");
    if(value?.account!==account||typeof value.formatted!=="string"||value.formatted.length>80||!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,18})?$/.test(value.formatted)||typeof value.transferEnabled!=="boolean"||!["wei","whole-YNXT"].includes(value.unit)||value.unit==="whole-YNXT"&&(value.transferEnabled||value.formatted.includes("."))||typeof value.checkedAt!=="string"||!Number.isFinite(Date.parse(value.checkedAt))||![new Date(value.checkedAt).toISOString(),new Date(value.checkedAt).toISOString().replace(/\.000Z$/,"Z")].includes(value.checkedAt))throw new Error("Invalid balance projection");
    document.querySelector("#balance-value").textContent = value.formatted;
    document.querySelector("#asset-balance").textContent = `${value.formatted} YNXT`;
    lastBalanceCheckedAt = value.checkedAt;
    copyUI(document.querySelector("#balance-status"),value.transferEnabled===false?(value.unit==="whole-YNXT"?"Legacy whole-YNXT balance verified. Ethereum transfers are not enabled on this network.":"YNX Testnet · Updated {time}. Ethereum transfers are currently unavailable."):"YNX Testnet · Updated {time}",{time:new Date(value.checkedAt).toLocaleTimeString()});
  } catch (error) { if(error?.code === "BALANCE_VIEW_TIMEOUT")flight.timedOut=true;if (current()) {
    if(error?.code === "BALANCE_VIEW_TIMEOUT") copyUI(document.querySelector("#balance-status"),lastBalanceCheckedAt?"Balance check timed out. Showing the last observed balance from {time}; the earlier request may still be running.":"Balance check timed out. The earlier request may still be running.",lastBalanceCheckedAt?{time:new Date(lastBalanceCheckedAt).toLocaleString()}:{});
    else if (lastBalanceCheckedAt) copyUI(document.querySelector("#balance-status"),"Update pending · Last updated {time}",{time:new Date(lastBalanceCheckedAt).toLocaleTimeString()});
    else copyUI(document.querySelector("#balance-status"),"Balance unavailable. Try refreshing.");
  }} finally {
    clearTimeout(timer);
    if (flight.physicalSettled && balanceFlights.get(account) === flight) balanceFlights.delete(account);
    if (balanceFlight === flight) {
      balanceFlight = null;
      if (flight.queued && (!flight.timedOut || flight.physicalSettled) && activeAccount === account) {flight.queued=false;void refreshAssets();}
    }
  }})();
  return flight.promise;
}
setInterval(() => { if (!balanceFlight && activeAccount && window.ynxWallet?.localAccountQA!==true) void refreshAssets(); }, 3000);
document.querySelector("#refresh-balance").addEventListener("click", requestBalanceFromHome);
document.querySelector("#check-receive-balance").addEventListener("click", checkReceivingAddressBalance);
document.querySelector("#copy-receiving-link").addEventListener("click",()=>void receiveShareUI.copyLink());
document.querySelector("#copy-address").addEventListener("click",()=>void receiveShareUI.copyAddress());
document.querySelector("#import-kind").addEventListener("change", event => {
  // The modal editor owns format changes and clears every secret field.
  if(typeof mnemonicImportUI!=="undefined")return;
  const encrypted = event.target.value === "encrypted-json";
  document.querySelector("#import-value").hidden = encrypted;
  document.querySelector('label[for="import-value"]').hidden = encrypted;
  document.querySelector("#import-file-group").hidden = !encrypted;
  document.querySelector("#import-password-group").hidden = !encrypted;
  document.querySelector("#import-value").value = "";
  document.querySelector("#import-file").value = "";
  document.querySelector("#import-password").value = "";
});
document.querySelector("#import-form").addEventListener("submit", async event => {
  event.preventDefault();
  const editor=typeof mnemonicImportUI!=="undefined"?mnemonicImportUI:null;
  const editorToken=editor?.beginSubmission();if(editor&&!editorToken)return;
  const button = event.target.querySelector('button[type="submit"]'); button.disabled = true;
  const operation=beginAccountOperation(button,"import");
  const output = document.querySelector("#import-result");
  const kind = document.querySelector("#import-kind").value;
  operation.format=kind;
  let value = editor?editor.value():document.querySelector("#import-value").value;
  let password = document.querySelector("#import-password").value;
  const selectedFile=document.querySelector("#import-file").files?.[0];
  document.querySelector("#import-value").value = "";
  document.querySelector("#import-password").value = "";
  editor?.clearSecrets();
  copyUI(output,"Importing and protecting the account…");
  if(editor)copyUI(document.querySelector('#import-editor-result'),"Importing and protecting the account…");
  try {
    if (kind === "encrypted-json") {
      const file = selectedFile;
      if (!file || file.size > 100_000) throw new Error("Choose an encrypted JSON backup smaller than 100 KB.");
      value = await file.text();
    }
    if (keyState.locked || !accountOperationCurrent(operation) || editor&&!editor.accepts(editorToken)) return;
    const result = await window.ynxWallet.importAccount({ kind, value, password });
    if(editor&&!editor.accepts(editorToken))return;
    if(!accountOperationCurrent(operation)){
      // The normal main-process commit publishes its account event before the
      // IPC receipt. Acknowledge that exact current commit without rendering its
      // older status a second time; intervening views/unlocks own their notice.
      if(currentImportCommit(operation,result))copyUI(output,"Account imported. Save a backup and keep it safe.");
      else if(importFeedbackCurrent(operation,result)){
        if(!renderPermissionError(output,result.error))output.textContent=errorText(result);
      }
      return;
    }
    if(result.ok)copyUI(output,"Account imported. Save a backup and keep it safe.");else if(!renderPermissionError(output,result.error))output.textContent=errorText(result);
    if(editor&&!result.ok)document.querySelector('#import-editor-result').textContent=output.textContent;
    if (result.ok) renderAccount(result);
  } catch (error) { if(accountOperationCurrent(operation)&&(!editor||editor.accepts(editorToken))){copyUI(output,"Unable to import the account. Check the backup and try again.");if(editor)copyUI(document.querySelector('#import-editor-result'),"Unable to import the account. Check the backup and try again.");} }
  finally { value = null; password = null; if(accountOperationCurrent(operation))document.querySelector("#import-file").value = "";finishAccountOperation(operation);editor?.finish(editorToken); }
});
document.querySelector("#backup-form").addEventListener("submit", async event => {
  event.preventDefault();
  const passwordField = document.querySelector("#backup-password"), confirmField = document.querySelector("#backup-confirm");
  const output = document.querySelector("#backup-result"), button = document.querySelector("#save-backup");
  const operation=beginAccountOperation(button,"backup"),current=()=>accountOperationCurrent(operation)&&!keyState.locked;
  if (passwordField.value !== confirmField.value) { copyUI(output,"The backup passwords do not match."); finishAccountOperation(operation);return; }
  let password = passwordField.value; passwordField.value = ""; confirmField.value = ""; button.disabled = true;
  copyUI(output,"Encrypting your backup…");
  try { const result = await window.ynxWallet.saveBackup(password); if(!current())return;if(result.ok)copyUI(output,result.value.saved ? "Encrypted backup saved. Keep its password separately." : "Backup was not saved.");else output.textContent=errorText(result); }
  catch { if(current())copyUI(output,"Unable to save the backup."); }
  finally { password = null; finishAccountOperation(operation); }
});
document.querySelector("#transfer-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (keyState.locked || keyState.authenticating) return;
  invalidatePaymentInput();
  const button = document.querySelector("#prepare-transfer"), output = document.querySelector("#transfer-result");
  const operation=beginAccountOperation(button,"transfer");operation.draft=paymentDraftRevision;
  const revision = keyState.revision, account = activeAccount;
  const draftRevision = paymentDraftRevision, to = document.querySelector("#transfer-to").value.trim(), amount = document.querySelector("#transfer-amount").value.trim();
  const draftIsCurrent = () => draftRevision === paymentDraftRevision && document.querySelector("#send-sheet").open && to === document.querySelector("#transfer-to").value.trim() && amount === document.querySelector("#transfer-amount").value.trim();
  const current = () => accountOperationCurrent(operation) && !keyState.locked && !keyState.authenticating && keyState.revision === revision && account === activeAccount && draftIsCurrent();
  button.disabled = true; transferReview = null; document.querySelector("#transfer-review").hidden = true;
  if(window.ynxWallet.localAccountQA===true)output.textContent=document.documentElement.lang.startsWith('zh')?'正在核对收款人和金额…':'Checking recipient and amount…';
  else copyUI(output,"Checking recipient, balance and network fee…");
  try {
    const amountIssue=nativeAmountDraftIssue(amount);
    if(amountIssue){if(current())copyUI(output,amountIssue);return;}
    let recipient = to;
    if (!current()) return;
    if (to.startsWith("ynx:")) {
      // Reuse the normal public parser without replacing the entered draft or
      // borrowing an amount/approval from the receiving link.
      const parsed = await window.ynxWallet.paymentRecipient(to);
      if (!current()) return;
      if (parsed?.ok !== true || parsed.value?.chainId !== "ynx_6423-1" || parsed.value?.asset !== "YNXT" ||
          !/^ynx1[023456789acdefghjklmnpqrstuvwxyz]+$/u.test(parsed.value?.ynxAccount ?? "")) {
        copyUI(output,"Recipient unavailable. Use a YNX Testnet address, receiving link or its QR image.");
        return;
      }
      recipient = parsed.value.ynxAccount;
    }
    if (!current()) return;
    if(window.ynxWallet.localAccountQA===true){
      const draft=await window.ynxWallet.localTransferDraft({to:recipient,amount});
      if(!current())return;
      const zh=document.documentElement.lang.startsWith('zh'),v=draft?.value;
      if(!draft?.ok||!v||v.from!==account||v.network!=='ynx_6423-1'||v.asset!=='YNXT'||v.signed!==false||v.submitted!==false){
        output.textContent=zh?'请核对金额，并使用另一个有效的 YNX 收款地址。':'Check the amount and enter another valid YNX address.';return;
      }
      // One replaceable subtree inside the existing live region. Editing or
      // locking clears it synchronously with the same textContent reset.
      const span=(name,text)=>{
        const node=document.createElement('span');
        node.className='transfer-draft-'+name;
        if(text!==undefined)node.textContent=text;
        return node;
      };
      const preview=span('sheet'),header=span('header');
      header.append(span('state',zh?'转账草稿 · 未签名，未发送':'Draft · Not signed or sent'),
        '\n',span('network','YNX Testnet · 6423'));
      preview.append(header);
      const field=(kind,label,value)=>{
        const row=span('row'),data=span('value'),literal=document.createElement('bdi');
        row.classList.add('transfer-draft-'+kind);
        literal.dir='ltr';literal.textContent=value;
        data.append(literal);
        row.append(span('label',label),' ',data);
        preview.append('\n',row);
      };
      const note=(kind,text)=>preview.append('\n',span(kind,text));
      field('address',zh?'付款人':'From',v.from);
      field('address',zh?'收款人':'To',v.to);
      field('amount',zh?'金额':'Amount',v.amount+' YNXT');
      field('fee',zh?'预计手续费':'Estimated fee',v.fee+' YNXT');
      field('total',zh?'预计合计':'Estimated total',v.total+' YNXT');
      const snapshot=v.comparison;
      if(!snapshot||snapshot.state==='unavailable'){
        note('warning',zh?'未能核对余额，请检查网络。':'Balance not verified. Check your connection.');
      }else{
        note('height',(zh?'本机测试链 · 区块高度 ':'Local test chain · height ')+snapshot.height);
        if(snapshot.state==='absent'){
          note('warning',zh?'此链上还没有该付款账户的记录。':'Sender absent on this chain.');
        }else{
          field('balance',zh?'查询余额':'Observed balance',snapshot.balance+' YNXT · nonce '+snapshot.nonce);
          if(snapshot.state==='insufficient')note('warning',zh?'余额不足以支付金额和手续费。':'Insufficient balance including the fee.');
          else field('remaining',zh?'预计剩余':'Estimated remaining',snapshot.after+' YNXT');
          if(snapshot.registration==='absent')note('registration',zh?'此高度尚无双钥登记记录。':'No dual-key registration at this height.');
          else if(snapshot.registration==='recorded')note('registration',zh?'发现登记记录，仍需验证当前授权。':'Registration recorded. Current authorization unverified.');
          else note('registration',zh?'未能核对同一高度的双钥登记。':'Dual-key registration not verified at this height.');
        }
      }
      note('notice',zh?'仅供核对，此版本不能提交。':'Review only. Submission unavailable in this build.');
      output.replaceChildren(preview);
      // A short window can leave the whole preview below the fold. Reveal
      // only the part that fits beside the original button, never moving
      // focus or scrolling the underlying account page. Disabling the
      // submitter during the read can temporarily return focus to the body.
      const sheet=document.querySelector('#send-sheet');
      if(event.submitter===button&&document.hasFocus()&&[button,sheet,document.body].includes(document.activeElement)){
        const viewport=sheet.getBoundingClientRect(),summary=output.getBoundingClientRect();
        const room=Math.min(button.getBoundingClientRect().top,summary.top)-viewport.top-12;
        const overflow=summary.bottom-viewport.bottom+12;
        if(room>0&&overflow>0)sheet.scrollTop+=Math.min(room,overflow);
      }
      return;
    }
    const result = await window.ynxWallet.prepareTransfer({ to: recipient, amount });
    const value=result?.value,request=value?.request;
    const original=result?.ok===true&&value?.protocol==='YNX-BATCH/v0.1'&&typeof value.requestId==='string'&&value.signed===false&&value.submitted===false&&value.account===account&&request?.id===value.requestId&&request?.method==='ynx_signPQNativeTransfer'&&request?.origin==='ynx-wallet:local-pq'&&request?.review?.account===account?request:null;
    // This handler receives only its own Main-created review. A superseded
    // draft must retire that exact review, never a different entry point.
    const rejectOriginal=()=>{if(original)void Promise.resolve(window.ynxWallet.providerAction(original.id,'reject')).catch(()=>{});};
    if (!current()) {rejectOriginal();return;}
    if (!result.ok) { if(!renderTransferPreparationError(output,result.error))output.textContent = errorText(result); return; }
    if (!original){
      output.textContent='PQ review unavailable. Nothing signed or submitted. / PQ 审查不可用，未签名、未提交。';return;
    }
    if(!approvalQueue.enqueue('provider',original)){rejectOriginal();copyUI(output,'Unable to prepare the transfer. Check the network and try again.');return;}
    // Main queued the original provider review. Never fall back to the old
    // ECC sign-and-send dialog or combine signing with broadcast approval.
    transferReview=null;
    output.textContent='Review the dual-PQ signing request. Broadcast needs a separate approval. / 请核对双 PQ 签名请求；广播需另行批准。';
    document.querySelector("#send-sheet").close();
    presentApproval();
  } catch { if (current()) copyUI(output,"Unable to prepare the transfer. Check the network and try again."); }
  finally { finishAccountOperation(operation); }
});
async function actOnTransfer(action) {
  if (action === "approve" && (keyState.locked || keyState.authenticating)) return;
  if (transferInFlight) { if (action === "reject") await window.ynxWallet.lock(); return; }
  if (!transferReview) return;
  transferInFlight = true;
  const operation=beginAccountOperation(document.querySelector("#confirm-transfer"),"transfer");operation.draft=paymentDraftRevision;
  const revision = keyState.revision;
  const account = activeAccount, draftRevision = paymentDraftRevision;
  const current = () => accountOperationCurrent(operation) && !keyState.locked && revision === keyState.revision && account === activeAccount && draftRevision === paymentDraftRevision;
  const id = transferReview.id; transferReview = null;
  const output = document.querySelector("#transfer-result");
  document.querySelector("#confirm-transfer").disabled = true;
  copyUI(output,action === "approve" ? "Submitting the approved transfer…" : "Cancelling…");
  try {
    const result = await window.ynxWallet.transferAction(id, action);
    // Main retains signed originals/outcomes even after this view is gone.
    // Its old receipt owns neither a new account nor a newly edited Send draft.
    if(!current())return;
    if(result.ok)copyUI(output,result.value.rejected ? "Transfer cancelled. Nothing was signed or sent." : "Submitted: {hash}. Network confirmation is pending.",{hash:result.value.hash});
    else output.textContent = errorText(result);
    if (result.ok && !result.value.rejected) void refreshAssets();
  } catch { if(current())copyUI(output,"The response was interrupted. Check the network before trying another transfer."); }
  finally {
    transferInFlight = false;
    void refreshTransactions();
    if (current()) {
      document.querySelector("#transfer-review").close(); document.querySelector("#transfer-review").hidden = true;
      document.querySelector("#confirm-transfer").disabled = keyState.locked;
      if (!document.querySelector("dialog[open]")) document.querySelector("#send-sheet").showModal();
    }
    finishAccountOperation(operation);
  }
}
document.querySelector("#cancel-transfer").addEventListener("click", () => actOnTransfer("reject"));
document.querySelector("#confirm-transfer").addEventListener("click", () => actOnTransfer("approve"));

function reconcileAccountView(status,previousAccount){
  if(!status?.initialized){if(document.querySelector('[data-panel="overview"]')?.hidden===false)setView('accounts');}
  else if(!previousAccount&&document.querySelector('[data-panel="accounts"]')?.hidden===false)setView('overview');
}
function setView(name) {
  if (!["overview","connections","accounts","history","security","agents","permissions","resolver","settings"].includes(name)) return;
  if (name === "overview" && !activeAccount) name = "accounts";
  if (name === "connections"||name === "permissions") void refreshWalletConnectConnectionView();
  if(name==="history")void transactionHistoryUI.refreshCoalesced();
  for (const panel of document.querySelectorAll("[data-panel]")) panel.hidden = panel.dataset.panel !== name;
  for (const button of document.querySelectorAll("nav [data-view]")) {
    const active = button.dataset.view === name;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
  }
  copyUI(document.querySelector("#page-title"),{overview:"Assets",connections:"Connections",accounts:"Accounts & backup",history:"Transactions",security:"Security center",agents:"AI Agent",permissions:"Permissions",resolver:"Address Resolver",settings:"Settings"}[name]);
  desktopUI?.viewChanged(name);
  if(typeof runtimeReadinessUI!=='undefined')void runtimeReadinessUI?.refresh();
  if(typeof localRecordsUI!=='undefined')void localRecordsUI?.sync();
  if(typeof legacyRecords!=='undefined')void legacyRecords?.show();
  window.scrollTo({ top: 0 });
}
for (const button of document.querySelectorAll("[data-view]")) button.addEventListener("click", () => {desktopUI?.enterWorkspace();setView(button.dataset.view);});
for (const button of document.querySelectorAll("[data-close]")) button.addEventListener("click", () => document.getElementById(button.dataset.close).close());
for (const dialog of document.querySelectorAll("dialog")) dialog.addEventListener("close", () => queueMicrotask(presentApproval));
document.querySelector("#open-send").addEventListener("click", () => {
  if (!accountState?.initialized || keyState.authenticating) return;
  if (keyState.locked) {
    if (keyState.unlockAvailable) document.querySelector("#unlock-wallet").click();
    return;
  }
  if(typeof clearLocalTransferExpiry==='function')clearLocalTransferExpiry();
  invalidatePaymentInput();
  document.querySelector("#transfer-result").textContent="";
  document.querySelector("#send-sheet").showModal();
  document.querySelector("#transfer-to").focus();
});
document.querySelector("#send-sheet").addEventListener("close", invalidatePaymentInput);
document.querySelector("#send-sheet").addEventListener("cancel", invalidatePaymentInput);
for (const id of ["transfer-to", "transfer-amount"]) document.getElementById(id).addEventListener("input", () => {
  invalidatePaymentInput();
  document.querySelector("#recipient-status").textContent = "";
});
document.querySelector("#paste-recipient").addEventListener("click", () => void paymentRecipientUI.text(() => navigator.clipboard.readText()));
document.querySelector("#transfer-to").addEventListener("paste", event => {
  const items = Array.from(event.clipboardData?.items ?? []), file = items.find(item => item.kind === "file")?.getAsFile();
  const text = event.clipboardData?.getData("text/plain");
  if (!file && !text) return;
  event.preventDefault();
  if (file) void paymentRecipientUI.image(file); else void paymentRecipientUI.text(text);
});
document.querySelector("#open-receive").addEventListener("click", () => {
  document.querySelector("#receive-sheet").showModal();
  document.querySelector("#copy-address").focus();
  void receiveCodeUI.refresh(accountState?.ynxAccount);
});
document.querySelector("#receive-sheet").addEventListener("close", () => {receiveCodeUI.clear();receiveShareUI.invalidate()});
document.querySelector("#transfer-review").addEventListener("cancel", event => { event.preventDefault(); void actOnTransfer("reject"); });
authorization.addEventListener("cancel", event => { event.preventDefault(); void act("reject"); });
proposalPanel.addEventListener("cancel", event => { event.preventDefault(); void proposalAction("reject"); });
providerPanel.addEventListener("cancel", event => { event.preventDefault(); void providerAction("reject"); });
document.addEventListener("keydown", event => {
  if ((event.metaKey || event.ctrlKey) && ["1", "2", "3"].includes(event.key) && !document.querySelector("dialog[open]")) {
    event.preventDefault(); setView(["overview", "connections", "accounts"][Number(event.key) - 1]);
  }
});

function renderKeyDetail() {
  if(typeof mnemonicBackupButton!=="undefined"){mnemonicBackupButton.hidden=!accountState?.initialized;mnemonicBackupButton.disabled=keyState.locked||keyState.authenticating;}
  const detail = document.querySelector("#key-security-detail"), state = keyState;
  // Display follows the same account/key status on both normal status reads and
  // unlock/relock events; no account refresh, key operation or policy change.
  if(accountState&&!accountState.initialized)copyUI(accountDetail,!accountState.passwordConfigured ? "Set a local password to encrypt your Wallet before creating or importing an account." : state.locked!==false ? "Unlock with your local password, then create or import an account." : "Wallet is unlocked. Create or import an account.");
  const lockReason=document.querySelector("#wallet-lock-reason");
  if(lockReason){lockReason.hidden=!state.locked||!Number.isSafeInteger(state.lockedAt);if(!lockReason.hidden)copyUI(lockReason,"Wallet locked: {reason} · {time}",{reason:state.lockReason,time:new Date(state.lockedAt).toLocaleTimeString()});else lockReason.textContent="";}
  const send = document.querySelector("#open-send");
  copyUI(send,state.authenticating ? "Unlocking…" : state.locked ? "Unlock to send" : "Send YNXT");
  if(window.ynxWallet?.localAccountQA===true&&!state.locked&&!state.authenticating)send.textContent=document.documentElement.lang.startsWith('zh')?'核对转账':'Check transfer';
  send.disabled = !accountState?.initialized || state.authenticating || state.locked && !state.unlockAvailable;
  copyUI(detail,!accountState ? "Checking local Wallet protection…" : !accountState.passwordConfigured ? accountState.initialized ? "Existing accounts use OS protection. Set a local password to explicitly migrate all accounts." : "Set a local password to encrypt your Wallet before creating or importing accounts." : accountState.recoveryRequired ? "This account needs its offline backup. Public accounts remain visible; their previous keys are not silently replaced." : state.locked ? "Your local password encrypts this Wallet. Leaving the app, locking the screen or switching accounts cancels pending key operations." : "Review each request before approving. Wallet locks after two minutes or when it loses focus.");
}
function renderKeyState(state) {
  if(Number.isSafeInteger(state?.revision)&&Number.isSafeInteger(keyState.revision)&&state.revision<keyState.revision)return;
  const securityChanged=state.revision!==keyState.revision||state.locked!==keyState.locked||state.account!==keyState.account||state.authenticating!==keyState.authenticating;
  if(securityChanged&&typeof clearLocalTransferExpiry==='function')clearLocalTransferExpiry();
  if(securityChanged){transferReviewSummaryUI?.clear();aiTaskReviewObserver.invalidate();}
  if(securityChanged){accountSecurityIntent++;invalidateWalletConnectSessions();}
  securityViewRevision++;
  const accountChanged = state.account !== keyState.account;
  if (state.revision !== keyState.revision || state.locked !== keyState.locked) clearInvoiceInput();
  if (state.revision !== keyState.revision || state.locked !== keyState.locked) contractUI.clear();
  if (state.revision !== keyState.revision || state.locked !== keyState.locked) invalidatePaymentInput();
  const invalidated = state.locked && (!keyState.locked || state.revision !== keyState.revision);
  const previousKeyState=keyState;
  keyState = state;
  if(securityChanged&&typeof clientIntakeUI!=='undefined')clientIntakeUI?.invalidate();
  if(securityChanged){originalRecoveryUI?.invalidate();if(!state.locked&&!state.authenticating)void originalRecoveryUI?.refresh();}
  // A newly locked generation retires the previous balance snapshot and
  // in-flight results; later public refreshes must obtain a fresh observation.
  if(invalidated)clearAssetBalance();
  if(accountStatusObserved)desktopUI?.render(accountState,keyState);
  if(securityChanged){
    void nativePayProductUI?.invalidate();desktopHistoryUI?.invalidate();
    // Retire pending rows and in-flight reads from the old security session.
    // Re-read only after both account views name the same original account.
    clearTransactionResolution();
    if(activeAccount && activeAccount===state.account)void refreshTransactions();
    if(activeAccount)void transactionHistoryUI.refresh(true);
  }
  if(typeof pqTransferReviewUI!=='undefined')pqTransferReviewUI.render();
  if(typeof pqTypedActionReviewUI!=='undefined'){if(securityChanged)pqTypedActionReviewUI.invalidate();else pqTypedActionReviewUI.render();}
  if(typeof pqMigrationReviewUI!=='undefined')pqMigrationReviewUI.render();
  if(typeof pqRevocationReviewUI!=='undefined'){if(securityChanged)pqRevocationReviewUI.invalidate();else pqRevocationReviewUI.render();}
  if(typeof pqKeyPreparationUI!=='undefined'){if(securityChanged)pqKeyPreparationUI.invalidate();else pqKeyPreparationUI.render();}
  if(typeof pqAccountInitialUI!=='undefined'){if(securityChanged)pqAccountInitialUI.invalidate();else pqAccountInitialUI.render();}
  if(typeof localPairUI!=='undefined'&&localPairUI){if(securityChanged)localPairUI.invalidate();else localPairUI.render();}
  if(typeof pqBackupUI!=='undefined'){if(securityChanged)pqBackupUI.invalidate();else pqBackupUI.render();}
  if(typeof pqRegisteredRestoreUI!=='undefined'){if(securityChanged)pqRegisteredRestoreUI.invalidate();else pqRegisteredRestoreUI.render();}
  if(typeof sessionRecoveryUI!=='undefined')sessionRecoveryUI.render();
  updateOriginalAdmissionSecurity(previousKeyState,state);
  renderDeviceCreationStatus();void refreshDeviceCreationStatus();
  if(securityChanged&&!keyState.locked)void deviceRegistrationUI?.refresh();
  if(securityChanged&&typeof legacyRecords!=='undefined')void legacyRecords?.show();
  if(securityChanged&&typeof localRecordsUI!=='undefined')void localRecordsUI?.sync();
  if(securityChanged)ideIdentityUI?.invalidate();else ideIdentityUI?.render();
  if(securityChanged)projectControlUI?.invalidate();else projectControlUI?.render();
  if(typeof mnemonicUI!=="undefined")mnemonicUI.render();
  const title = document.querySelector("#key-security-title"), detail = document.querySelector("#key-security-detail"), unlock = document.querySelector("#unlock-wallet");
  copyUI(title,state.locked ? "Wallet locked" : "Wallet unlocked");
  renderKeyDetail();
  unlock.hidden = !state.locked;
  unlock.disabled = !state.unlockAvailable || state.authenticating;
  document.querySelector("#lock-wallet").disabled = state.locked && !state.authenticating;
  copyUI(signingShort,state.locked ? "Locked" : "Approval required");
  for (const element of document.querySelectorAll("#create-account,#add-account,#prepare-transfer,#paste-recipient,#confirm-transfer,#account-list button,#import-form input,#import-form select,#import-form button,#backup-form input,#backup-form button")) {const owner=accountOperationOwners.get(element);element.disabled = state.locked || element.dataset.account === activeAccount || !!(element.dataset.account&&accountSelectionPendingCurrent()) || !!(owner&&accountOperationCurrent(owner)&&(owner.kind!=="transfer"||owner.draft===paymentDraftRevision));}
  if(typeof mnemonicImportUI!=="undefined")mnemonicImportUI.render();
  for (const button of document.querySelectorAll("[data-retry-transaction]")) button.disabled = state.locked;
  if (state.locked) {
    if (invalidated) {
      document.querySelector("#unlock-result").textContent = "";
      document.querySelector("#import-result").textContent = "";
      document.querySelector("#backup-result").textContent = "";
      if(accountChanged){approvalQueue.clear();authorizationChoices.clear();}
      else approvalQueue.suspend();
      transferReview = null; passwordUI?.cancel();
      for (const field of document.querySelectorAll('input[type="password"],input[type="file"]')) field.value = "";
      for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
    }
  } else presentApproval();
  passwordUI?.render();
}
passwordUI = createPasswordVaultUI({ api: window.ynxWallet, getKeyState: () => keyState, getAccountStatus: () => accountState, renderAccount, readPublicAccountStatus:readAccountStatus });
window.ynxWallet.onSecurityState?.(renderKeyState);
const initialSecurityView=securityViewRevision;
if (window.ynxWallet.securityStatus) window.ynxWallet.securityStatus().then(state=>{
  if(initialSecurityView===securityViewRevision)renderKeyState(state);
}).catch(()=>{
  if(initialSecurityView===securityViewRevision){renderKeyState(keyState);copyUI(document.querySelector("#key-security-detail"),"Wallet did not finish. Reopen the current Wallet before continuing.");}
});
else renderKeyState(keyState);
document.querySelector("#lock-wallet").addEventListener("click", () => window.ynxWallet.lock());
localRecordsUI=mountLocalWalletRecordsUI({
  document,window,api:window.ynxWallet,
  getContext:()=>({account:activeAccount,revision:keyState.revision,
    locked:keyState.locked||keyState.authenticating||activeAccount!==keyState.account||!accountState?.initialized})
});
runtimeReadinessUI=mountRuntimeReadinessUI({document,api:window.ynxWallet});
if(window.ynxWallet.deviceApplication){
  clientIntakeUI=mountWalletClientIntake({doc:document,api:window.ynxWallet,security:()=>keyState});
  document.getElementById('client-enrollment').hidden=false;
  new MutationObserver(()=>clientIntakeUI.relabel()).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
}
new MutationObserver(()=>{void localRecordsUI.relabel();void runtimeReadinessUI.refresh();}).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
if(localAccountQA){
  const open=document.getElementById('open-native-pay');
  open.dataset.desktopEn='Payment records';open.dataset.desktopZh='付款记录';
  open.textContent=document.documentElement.lang.startsWith('zh')?open.dataset.desktopZh:open.dataset.desktopEn;
  open.setAttribute('aria-haspopup','dialog');
  open.addEventListener('click',()=>void localRecordsUI.openPayments());
}else{
  nativePayProductUI=mountNativePayProductUI({document,window,api:window.ynxWallet,getContext:()=>({account:keyState.account,keyRevision:keyState.revision,locked:keyState.locked||keyState.authenticating,focused:document.hasFocus()}),reviewPending:presentApproval});
  document.getElementById('open-native-pay').addEventListener('click',()=>void nativePayProductUI.open());
  mountDesktopPayUI({document,api:window.ynxWallet,getContext:()=>({account:accountState?.ynxAccount??null,keyRevision:keyState.revision,locked:keyState.locked,authenticating:keyState.authenticating})});
}
const toolRow=document.getElementById('ecosystem-tools');
legacyRecords=createLegacyRecordsUI({
  root:document.getElementById('legacy-records'),api:window.ynxWallet,
  language:()=>document.documentElement.lang||'en',
  context:()=>({account:activeAccount,revision:keyState.revision,
    locked:keyState.locked||keyState.authenticating||activeAccount!==keyState.account,
    visible:document.querySelector('[data-panel="history"]').hidden===false})
});
function refreshLocalLabels(){
  const zh=document.documentElement.lang.startsWith('zh');
  for(const id of ['open-invoice','open-contracts','walletconnect-pair','walletconnect-uri','walletconnect-qr','start-recipient-camera']){
    const node=document.getElementById(id);
    if(node){node.disabled=true;node.title=zh?'此测试版未启用':'Unavailable in this test build';}
  }
  document.querySelector('#prepare-transfer').textContent=zh?'核对转账草稿':'Check transfer draft';
  document.getElementById('send-title').textContent=zh?'核对转账草稿':'Check transfer draft';
  if(!window.ynxWallet.localLedger){
    document.getElementById('refresh-balance').hidden=true;
    if(activeAccount&&!keyState.locked)void refreshAssets();
  }
  const description=document.querySelector('#send-sheet > p:first-of-type');
  if(description)description.textContent=zh?'仅核对收款地址与金额，不会签名或转账。':'Check the address and amount without signing or sending.';
  const hint=document.getElementById('native-amount-hint');
  if(hint)hint.textContent=zh?'输入整数 YNXT，测试规则手续费为 1 YNXT。':'Whole YNXT only. The test fee is 1 YNXT.';
}
if(localAccountQA){
  refreshLocalLabels();
  new MutationObserver(refreshLocalLabels).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
}
const ideIdentityDialog=document.createElement('dialog'),ideIdentityRoot=document.createElement('section'),ideIdentityClose=document.createElement('button'),ideIdentityOpen=document.createElement('button');
ideIdentityDialog.setAttribute('aria-label','IDE 身份请求 / IDE identity request');ideIdentityClose.type='button';ideIdentityClose.textContent='关闭视图 / Close view';ideIdentityOpen.type='button';ideIdentityOpen.textContent='IDE 身份请求 / IDE identity request';
ideIdentityDialog.append(ideIdentityClose,ideIdentityRoot);document.body.append(ideIdentityDialog);toolRow.append(ideIdentityOpen);
ideIdentityUI=mountWalletIDEIdentityPanel({root:ideIdentityRoot,api:window.ynxWallet,getKeyState:()=>keyState});
ideIdentityOpen.addEventListener('click',()=>ideIdentityDialog.showModal());ideIdentityClose.addEventListener('click',()=>ideIdentityDialog.close());
ideIdentityDialog.addEventListener('close',()=>{ideIdentityUI.invalidate();void window.ynxWallet.retireIDEIdentityPeer().catch(()=>{});});
window.addEventListener('blur',()=>ideIdentityUI.invalidate());
const projectControlDialog=document.createElement('dialog'),projectControlRoot=document.createElement('section'),projectControlOpen=document.createElement('button'),projectControlClose=document.createElement('button');
projectControlDialog.setAttribute('aria-label','项目控制请求 / Project control request');projectControlOpen.type='button';projectControlOpen.textContent='项目控制请求 / Project control request';projectControlClose.type='button';projectControlClose.textContent='关闭视图 / Close view';
projectControlDialog.append(projectControlClose,projectControlRoot);document.body.append(projectControlDialog);toolRow.append(projectControlOpen);
projectControlUI=mountWalletProjectControlPanel({root:projectControlRoot,api:window.ynxWallet,getKeyState:()=>keyState});
projectControlOpen.addEventListener('click',()=>projectControlDialog.showModal());projectControlClose.addEventListener('click',()=>projectControlDialog.close());
projectControlDialog.addEventListener('close',()=>{projectControlUI.invalidate();void window.ynxWallet.retireIDEProjectControl().catch(()=>{});});
window.addEventListener('blur',()=>projectControlUI.invalidate());


// Full approved desktop presentation consumes only existing public state and
// delegates all protected actions to their original controls/controllers.
transferReviewSummaryUI=createDesktopPQTransferSummary({root:document.getElementById('provider-transfer-summary'),document,getContext:()=>keyState});
desktopUI=createApprovedDesktopUI({agentManagement:createDesktopAgentDelegationsRenderer(window.ynxWallet),document,api:window.ynxWallet,navigate:setView,unlock:()=>document.querySelector('#unlock-wallet').click(),openImport:()=>document.querySelector('#open-import').click(),reviewPending:presentApproval,writeClipboard:writeReceivingClipboard});
presentApproval();
if(accountStatusObserved)desktopUI.render(accountState,keyState);
