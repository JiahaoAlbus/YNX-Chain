/** Local forms only. IPC sends credentials directly to the trusted main process. */
import {setWalletCopy} from "./wallet-locale.mjs";
import {renderPermissionError} from "./permission-error-ui.mjs";
import {RECOVERY_HISTORY_NOTICE} from "./wallet-locale-password.mjs";
import {RECOVERY_CONNECTION_NOTICE} from "./wallet-locale-recovery.mjs";
import {createRecoveryFileInput} from "./recovery-file-input.mjs";
export function renderRecoveryReview(node,{account,resetPassword,count},doc=node.ownerDocument){
  node.replaceChildren();
  for(const [key,values]of [
    ["Restore {account}.",{account}],
    [resetPassword?"A new local password will be set. {count} other account(s) will remain visible and need their own recovery. The old encrypted Wallet is retained.":"The current password and other protected accounts will be retained.",{count}],
    ["Existing app permissions will be revoked. Pending transactions remain recorded.",{}]
  ]){const span=doc.createElement("span");setWalletCopy(span,key,values);node.append(span,doc.createTextNode(" "))}
}
export function renderRecoveryOutcome(node,remoteCleanupUnconfirmed,doc=node.ownerDocument){
  node.replaceChildren();
  const keys=["Account recovery is saved. Unlock with the current local password. Other accounts and pending transactions remain listed."];
  if(remoteCleanupUnconfirmed)keys.push(RECOVERY_CONNECTION_NOTICE);
  for(const key of keys){const span=doc.createElement("span");setWalletCopy(span,key);node.append(span,doc.createTextNode(" "))}
}
export function createPasswordVaultUI({ api, getKeyState, getAccountStatus, renderAccount, readPublicAccountStatus = () => api.accountStatus(), schedule = setTimeout, cancelTimeout = clearTimeout, document: doc = document }) {
  const $ = selector => doc.querySelector(selector), passwordSheet = $("#password-sheet"), recoverySheet = $("#recovery-sheet");
  let generation = 0, viewIntent = 0, mode = "unlock", previewId = null, reviewedRecovery = null, busy = false, pendingRecoveryFeedback = null;
  const recoveryHistoryReads=new Set(),RECOVERY_HISTORY_WAIT_MS=15000,RECOVERY_HISTORY_MAX_READS=2;
  // Timing out a view does not cancel its IPC. Keep physical reads accounted
  // for until settlement so repeated recovery attempts cannot grow unbounded.
  function readRecoveryHistory(){
    if(recoveryHistoryReads.size>=RECOVERY_HISTORY_MAX_READS)return Promise.reject(Error('Earlier recovery history reads are still running'));
    let request;try{request=api.recoveryHistory();}catch(error){return Promise.reject(error);}
    const token={},physical=Promise.resolve(request);recoveryHistoryReads.add(token);physical.then(()=>recoveryHistoryReads.delete(token),()=>recoveryHistoryReads.delete(token));
    let timer;const deadline=new Promise((_,reject)=>{timer=schedule(()=>reject(Error('Recovery history read timed out')),RECOVERY_HISTORY_WAIT_MS);timer?.unref?.();});
    return Promise.race([physical,deadline]).finally(()=>cancelTimeout(timer));
  }
  // Public status is a view read, not permission to erase a later user draft.
  // Capture only event occurrence; never inspect input/credential contents.
  let publicViewRevision=0, pendingUnlock=null;
  for(const type of ['click','keydown','input','change'])doc.addEventListener?.(type,()=>{publicViewRevision++},true);
  const recoveryFile=createRecoveryFileInput({document:doc,getContext:()=>({open:recoverySheet.open,generation,revision:getKeyState().revision,locked:getKeyState().locked,authenticating:getKeyState().authenticating,busy,account:$("#recovery-account").value,kind:$("#recovery-kind").value,mode:$("#recovery-password-mode").value})});
  const message = result => result?.error?.message ?? "Wallet could not complete this operation. It remains locked.";
  const showError = (node,result) => {if(!renderPermissionError(node,result?.error))node.textContent=message(result)};
  const clear = () => { recoveryFile.invalidate();for (const field of doc.querySelectorAll('#password-sheet input,#recovery-sheet input')) field.value = ""; };
  async function refreshPublicStatus(accept = () => true, acceptError = accept) {
    const before={...getKeyState()},intent=viewIntent,view=publicViewRevision,accountStatus=getAccountStatus();
    const live=()=>{const current=getKeyState();return view===publicViewRevision&&intent===viewIntent&&accountStatus===getAccountStatus()&&before.revision===current.revision&&before.account===current.account&&before.locked===current.locked&&before.authenticating===current.authenticating};
    try { const status = await readPublicAccountStatus(); if (live() && accept(status)) renderAccount(status); }
    catch(error) { if (live() && acceptError()) {const code=['ACCOUNT_STATUS_BUSY','ACCOUNT_STATUS_TIMEOUT'].includes(error?.code)?error.code:'ACCOUNT_STATUS_UNAVAILABLE';renderAccount({ok:false,error:{code,message:'Wallet account status is unavailable. Try again.'}});} }
  }
  function cancel({ explicit = false } = {}) { pendingUnlock=null; if (explicit) viewIntent++; generation++; previewId = null; reviewedRecovery = null; busy = false; clear(); passwordSheet.close(); recoverySheet.close(); }
  const sameRecoverySecurity=(owner,state)=>state?.locked===true&&state.authenticating!==true&&state.revision===owner.revision&&state.account===owner.account;
  function render() {
    const status = getAccountStatus(), state = getKeyState();
    if(reviewedRecovery&&(status!==reviewedRecovery.statusOwner||!sameRecoverySecurity(reviewedRecovery.securityOwner,state))){previewId=null;reviewedRecovery=null;$("#recovery-review").hidden=true;$("#recovery-form").hidden=false;setWalletCopy($("#recovery-result"),"Recovery did not finish. Check the current Wallet before retrying.");}
    // Electron may deliver the invoke reply before the security notification.
    // The reply alone cannot unlock, publish an account or dismiss a newer form.
    if (pendingUnlock && !state.authenticating) {
      const reply = pendingUnlock;
      pendingUnlock = null;
      if (reply.token === generation && reply.intent === viewIntent && passwordSheet.open &&
          !state.locked && state.account === reply.account && state.revision === reply.revision) {
        passwordSheet.close();
        if (reply.view === publicViewRevision && reply.status === status) {
          setWalletCopy($("#unlock-result"),"Wallet unlocked. Review each request before approving.");
          void refreshPublicStatus();
        }
      }
    }
    const owner=pendingRecoveryFeedback;
    if(owner&&owner.intent===viewIntent&&status!==owner.beforeStatus&&status!==owner.publishedStatus){
      // Bind only the first public projection of this exact completed custody.
      // Any subsequent public view owns its notice, even for the same actor.
      if(!owner.dismissed&&owner.publishedStatus===null&&state.locked&&!state.authenticating&&state.account===owner.account&&state.revision===owner.commitRevision&&status?.account===owner.account)owner.publishedStatus=status;
      else owner.dismissed=true;
    }
    $("#recover-wallet").hidden = !(status?.accounts?.length > 0);
    $("#recover-wallet").disabled = state.authenticating;
    $("#unlock-wallet").disabled = !status || !state.unlockAvailable || state.authenticating;
    $("#legacy-copy-notice").hidden = !status?.legacyCleanupPending;
    setWalletCopy($("#legacy-copy-notice"),"Original OS-encrypted Wallet files are retained on this device for recovery. Those old copies are not protected by the new Wallet password.");
    setWalletCopy($("#unlock-wallet"),state.authenticating ? "Unlocking…" : status?.passwordConfigured ? "Unlock with local password" : status?.initialized ? "Set password and migrate accounts" : "Set local Wallet password");
  }
  function toggleRecovery() {
    // Selecting a different account/source/password mode owns a fresh recovery
    // draft, including a read already awaiting local backup bytes.
    generation++;viewIntent++;previewId=null;reviewedRecovery=null;
    const kind = $("#recovery-kind").value, reset = $("#recovery-password-mode").value === "reset";
    $("#recovery-value-group").hidden = ["encrypted-json", "previous-password"].includes(kind);
    $("#recovery-file-group").hidden = kind !== "encrypted-json";
    $("#recovery-history-group").hidden = kind !== "previous-password";
    $("#recovery-backup-password-group").hidden = !["encrypted-json", "previous-password"].includes(kind);
    $("#recovery-current-group").hidden = reset;
    $("#recovery-new-group").hidden = !reset;
    clear();setBusy(false);$("#recovery-form").hidden=false;$("#recovery-review").hidden=true;
  }
  function setBusy(value) {
    busy = value;
    for (const control of doc.querySelectorAll('#password-form input,#password-form button,#recovery-form input,#recovery-form select,#recovery-form button,#commit-recovery')) control.disabled = value;
  }
  $("#unlock-wallet").addEventListener("click", () => {
    if (busy) return;
    pendingUnlock=null; viewIntent++; generation++; clear();
    const status = getAccountStatus(); mode = status?.passwordConfigured ? "unlock" : status?.initialized ? "migrate" : "setup";
    setWalletCopy($("#password-title"),mode === "unlock" ? "Unlock Wallet" : "Protect your Wallet");
    setWalletCopy($("#password-explanation"),mode === "unlock" ? "Enter the local password that encrypts this Wallet. It locks after two minutes, when you leave the app, or when you switch accounts." : "Choose a password of 12 to 256 characters. It encrypts your Wallet on this device. Keep your account backups safe; this password cannot be reset by YNX.");
    $("#local-password").autocomplete = mode === "unlock" ? "current-password" : "new-password";
    $("#local-confirm-group").hidden = mode === "unlock"; $("#local-confirm").required = mode !== "unlock";
    $("#migration-explanation").hidden = mode !== "migrate";
    setWalletCopy($("#submit-password"),mode === "unlock" ? "Unlock Wallet" : mode === "migrate" ? "Encrypt and migrate all accounts" : "Set local password");
    $("#password-result").textContent = ""; $("#unlock-result").textContent = ""; setBusy(false); passwordSheet.showModal(); $("#local-password").focus();
  });
  $("#password-form").addEventListener("submit", async event => {
    event.preventDefault(); if (busy || pendingUnlock) return;
    const token = generation, intent = viewIntent, operation = mode;
    const feedbackOwner=operation==="unlock"?{view:publicViewRevision,status:getAccountStatus(),state:{...getKeyState()}}:null;
    let result=null;
    const ownsFeedback=()=>{
      if(intent!==viewIntent)return false;
      if(!feedbackOwner)return true; // Setup/recovery custody ownership is unchanged.
      const state=getKeyState(),before=feedbackOwner.state;
      if(feedbackOwner.view!==publicViewRevision||feedbackOwner.status!==getAccountStatus()||state.authenticating)return false;
      if(state.account===before.account&&state.revision===before.revision){
        if(state.locked===before.locked)return true;
        return result?.ok===true&&result.value?.account===state.account&&result.value?.revision===state.revision&&result.value?.locked===state.locked;
      }
      // The original failed unlock itself locks once. Admit its own error, not
      // a later manual lock or account/security journey with a similar epoch.
      if(result?.ok===false)return state.account===before.account&&state.revision===before.revision+1&&state.locked&&state.lockReason==="unlock-failed";
      // An original successful unlock may reconcile a changed disk selection.
      // Its returned public state must match exactly; this grants no authority.
      return result?.ok===true&&state.revision===before.revision+1&&!state.locked&&
        result.value?.account===state.account&&result.value?.revision===state.revision&&result.value?.locked===state.locked;
    };
    let password = $("#local-password").value, confirmation = $("#local-confirm").value;
    if (operation !== "unlock" && password !== confirmation) { setWalletCopy($("#password-result"),"The two passwords do not match."); return; }
    clear(); setBusy(true);
    try {
      result = operation === "unlock" ? await api.unlock({ password }) : await api.setupPassword({ password, confirmation, migrateLegacy: operation === "migrate" });
      if (feedbackOwner && result?.ok === true && result.value?.locked === false &&
          token === generation && intent === viewIntent && passwordSheet.open) {
        const state = getKeyState();
        if (state.locked && state.account === feedbackOwner.state.account &&
            state.account === result.value.account && Number.isSafeInteger(state.revision) &&
            state.revision === feedbackOwner.state.revision && state.revision === result.value.revision) {
          pendingUnlock = {token, intent, view:feedbackOwner.view, status:feedbackOwner.status,
                           account:state.account, revision:state.revision};
          return;
        }
      }
      if (!ownsFeedback()) return;
      // A successful state change may itself invalidate the UI generation; no old
      // finally may clear credentials entered in a newly opened dialog.
      if (result.ok) {
        if (token === generation) passwordSheet.close();
        setWalletCopy($("#unlock-result"),operation === "unlock" ? getKeyState().locked ? "The unlock attempt finished, but Wallet is now locked." : "Wallet unlocked. Review each request before approving." : "Password protection is saved. Unlock with your local password to continue.");
      } else { if (token === generation) showError($("#password-result"),result); showError($("#unlock-result"),result); }
    } catch { if (token === generation&&ownsFeedback()) setWalletCopy($("#password-result"),"Wallet did not finish. Reopen the current Wallet before continuing."); }
    finally { password = null; confirmation = null; const refresh=!pendingUnlock&&ownsFeedback(); if (token === generation) setBusy(false); if (refresh) void refreshPublicStatus(); }
  });
  $("#recover-wallet").addEventListener("click", async () => {
    if (busy) return;
    const intent = ++viewIntent, expectedRevision = getKeyState().revision + 1;
    cancel();
    let locked;
    try { locked = await api.lock(); }
    catch { if (intent === viewIntent) $("#unlock-result").textContent = "Wallet could not enter recovery. Try again."; return; }
    // The lock notification may arrive before its IPC acknowledgement. A newer
    // view opened in that interval owns its draft; this old click cannot close it.
    if (intent !== viewIntent || locked?.revision !== expectedRevision || getKeyState().revision !== expectedRevision || !getKeyState().locked) return;
    const token = generation, lockedAccount=locked.account;
    let statusOwner=getAccountStatus();
    const stillRecovery=()=>token===generation&&intent===viewIntent&&getAccountStatus()===statusOwner&&getKeyState().locked===true&&getKeyState().revision===expectedRevision&&getKeyState().account===lockedAccount;
    let response;
    try {response=await readPublicAccountStatus();}
    catch {if(stillRecovery())$("#unlock-result").textContent="Wallet could not enter recovery. Try again.";return;}
    if (!stillRecovery()) return;
    if (response?.ok !== true) { showError($("#unlock-result"),response); return; }
    const status=response.value,accounts=status?.accounts;
    if(!status||typeof status.passwordConfigured!=="boolean"||!Array.isArray(accounts)||accounts.length<1||accounts.length>32||Array.from(accounts).some(item=>!item||typeof item.account!=="string"||!item.account||typeof item.ynxAccount!=="string"||!item.ynxAccount)||new Set(accounts.map(item=>item.account)).size!==accounts.length||!accounts.some(item=>item.account===status.account)){
      $("#unlock-result").textContent="Wallet could not enter recovery. Try again.";return;
    }
    renderAccount(response);
    statusOwner=getAccountStatus();
    $("#recovery-account").replaceChildren();
    for (const item of response.value.accounts) { const option = doc.createElement("option"); option.value = item.account; if(item.state === "recovery-required")setWalletCopy(option,"{account} · recovery required",{account:item.ynxAccount});else option.textContent=item.ynxAccount; option.selected = item.account === response.value.account; $("#recovery-account").append(option); }
    let history;
    try {history=await readRecoveryHistory();}
    catch {history={ok:false};}
    if (!stillRecovery()) return;
    if(history?.ok!==true||!Array.isArray(history.value)||history.value.length>64||Array.from(history.value).some(item=>!item||typeof item.id!=="string"||!/^[0-9a-f]{64}$/.test(item.id)||!Number.isSafeInteger(item.revision)||item.revision<0)||new Set(history.value.map(item=>item.id)).size!==history.value.length)history={ok:false};
    $("#recovery-history").replaceChildren();
    if (history.ok) for (const item of history.value) { const option = doc.createElement("option"); option.value = item.id; setWalletCopy(option,"Saved Wallet revision {revision} · {id}",{revision:item.revision,id:item.id.slice(0,12)}); $("#recovery-history").append(option); }
    $("#recovery-password-mode").value = response.value.passwordConfigured && !response.value.formatError ? "keep" : "reset";
    $("#recovery-form").hidden = false; $("#recovery-review").hidden = true; $("#recovery-result").textContent = "";
    if(!history.ok)setWalletCopy($("#recovery-result"),RECOVERY_HISTORY_NOTICE);
    previewId = null; toggleRecovery(); setBusy(false); recoverySheet.showModal();
  });
  $("#recovery-kind").addEventListener("change", toggleRecovery);
  $("#recovery-password-mode").addEventListener("change", toggleRecovery);
  $("#recovery-account").addEventListener("change", toggleRecovery);
  $("#recovery-history").addEventListener("change", toggleRecovery);
  $("#recovery-form").addEventListener("submit", async event => {
    event.preventDefault(); if (busy) return;
    const token = generation, securityOwner = {...getKeyState()}, revision = securityOwner.revision, statusOwner = getAccountStatus();
    const current=()=>token===generation&&sameRecoverySecurity(securityOwner,getKeyState())&&getAccountStatus()===statusOwner;
    let input = { account: $("#recovery-account").value, kind: $("#recovery-kind").value, value: $("#recovery-value").value, backupPassword: $("#recovery-backup-password").value, currentPassword: $("#recovery-current-password").value, resetPassword: $("#recovery-password-mode").value === "reset", newPassword: $("#recovery-new-password").value, confirmation: $("#recovery-confirm").value };
    const file = recoveryFile.selected(); if (input.kind === "previous-password") input.value = $("#recovery-history").value;
    clear(); setBusy(true);
    try {
      if (input.kind === "encrypted-json") {
        if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > 100_000) throw new Error("Select an encrypted JSON backup smaller than 100 KB.");
        // Bound the read itself, then verify the selected snapshot's actual
        // UTF-8 size before sending any backup/password to custody IPC.
        const bytes = await file.slice(0,100_001).arrayBuffer();
        if(!current())return;
        if(!(bytes instanceof ArrayBuffer)||bytes.byteLength!==file.size)throw new Error("Select an encrypted JSON backup smaller than 100 KB.");
        input.value=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
      }
      if (!current()) return;
      const result = await api.prepareRecovery(input);
      if (!current()) return;
      if (!result?.ok) { showError($("#recovery-result"),result); return; }
      const review=result.value,knownAccounts=new Set(getAccountStatus()?.accounts?.map(item=>item.account)??[]);
      if(!review||typeof review.previewId!=="string"||review.previewId.length<1||review.previewId.length>128||review.account!==input.account||review.resetPassword!==input.resetPassword||!Array.isArray(review.recoveryRequiredAccounts)||review.recoveryRequiredAccounts.length>32||new Set(review.recoveryRequiredAccounts).size!==review.recoveryRequiredAccounts.length||review.recoveryRequiredAccounts.some(account=>account===input.account||!knownAccounts.has(account))||!Number.isSafeInteger(review.expiresAt)||review.expiresAt<=Date.now())throw new Error("Recovery did not finish. Check the current Wallet before retrying.");
      if(review.resetPassword&&review.recoveryRequiredAccounts.length!==knownAccounts.size-1)throw new Error("Recovery did not finish. Check the current Wallet before retrying.");
      reviewedRecovery={account:review.account,statusOwner,securityOwner,accounts:getAccountStatus().accounts.map(item=>({account:item.account,state:item.account===review.account?"protected":review.recoveryRequiredAccounts.includes(item.account)?"recovery-required":item.state}))};
      previewId = review.previewId; $("#recovery-form").hidden = true; $("#recovery-review").hidden = false;
      renderRecoveryReview($("#recovery-summary"),{account:getAccountStatus()?.accounts?.find(item => item.account === result.value.account)?.ynxAccount ?? result.value.account,resetPassword:result.value.resetPassword,count:result.value.recoveryRequiredAccounts.length},doc);
      setWalletCopy($("#recovery-result"),"The backup matches this exact account. Confirm within one minute.");
    } catch (error) { if (current()) {const notice=error.message??"Recovery did not finish.";if(notice==="Recovery did not finish. Check the current Wallet before retrying.")setWalletCopy($("#recovery-result"),notice);else $("#recovery-result").textContent=notice;} }
    finally { input = null; if (token === generation) setBusy(false); }
  });
  $("#commit-recovery").addEventListener("click", async () => {
    if (busy || !previewId || !reviewedRecovery) return;
    if(getAccountStatus()!==reviewedRecovery.statusOwner||!sameRecoverySecurity(reviewedRecovery.securityOwner,getKeyState())){previewId=null;reviewedRecovery=null;$("#recovery-review").hidden=true;$("#recovery-form").hidden=false;setWalletCopy($("#recovery-result"),"Recovery did not finish. Check the current Wallet before retrying.");return;}
    const token = generation, intent = viewIntent, id = previewId, review = reviewedRecovery; previewId = null; reviewedRecovery = null; setBusy(true);
    const before=getKeyState(),revision=before.revision;
    // custodyChange publishes exactly setAccount (if changed) and its final
    // lock before the IPC receipt. Only that own locked owner may acknowledge
    // across generation cancellation; a later unlock/lock/account owns its UI.
    const commitRevision=revision+(before.account===review.account?1:2);
    let acceptedCommit=false;
    const owner={intent,view:publicViewRevision,beforeStatus:getAccountStatus(),publishedStatus:null,dismissed:false,account:review.account,commitRevision};pendingRecoveryFeedback=owner;
    const ownsView=()=>pendingRecoveryFeedback===owner&&!owner.dismissed&&intent===viewIntent&&owner.view===publicViewRevision;
    const current=()=>ownsView()&&token===generation&&revision===getKeyState().revision&&getAccountStatus()===owner.beforeStatus;
    const ownCommit=()=>{const state=getKeyState();return ownsView()&&owner.publishedStatus!==null&&getAccountStatus()===owner.publishedStatus&&state.locked===true&&!state.authenticating&&state.account===review.account&&state.revision===commitRevision};
    const ownsFeedback=()=>current()||acceptedCommit&&ownCommit();
    try {
      const result = await api.commitRecovery(id);
      if (intent !== viewIntent) return;
      if (result.ok) {
        const status=result.value,accounts=status?.accounts;
        if(status?.initialized!==true||status.passwordConfigured!==true||status.account!==review.account||!Array.isArray(accounts)||accounts.length!==review.accounts.length||new Set(accounts.map(item=>item?.account)).size!==accounts.length||review.accounts.some(expected=>!accounts.some(item=>item?.account===expected.account&&item.state===expected.state)))throw new Error("Recovery did not finish. Check the current Wallet before retrying.");
        if(!current()&&!ownCommit())return;
        acceptedCommit=true;
        if (token === generation) recoverySheet.close();
        renderRecoveryOutcome($("#unlock-result"),!Array.isArray(status.remoteDisconnectFailures)||status.remoteDisconnectFailures.length!==0,doc);
      }
      else if(current()){showError($("#recovery-result"),result);showError($("#unlock-result"),result);}
    } catch { if (current()) setWalletCopy($("#recovery-result"),"Recovery did not finish. Check the current Wallet before retrying."); }
    finally { if(ownsFeedback())await refreshPublicStatus(payload=>ownsFeedback()&&payload?.ok===true&&payload.value?.account===review.account,ownsFeedback);if(intent===viewIntent&&token===generation)setBusy(false);if(pendingRecoveryFeedback===owner)pendingRecoveryFeedback=null; }
  });
  for (const button of doc.querySelectorAll("[data-custody-cancel]")) button.addEventListener("click", () => { cancel({ explicit: true }); void api.lock(); });
  for (const sheet of [passwordSheet, recoverySheet]) sheet.addEventListener("cancel", event => { event.preventDefault(); cancel({ explicit: true }); void api.lock(); });
  return Object.freeze({ render, cancel });
}
