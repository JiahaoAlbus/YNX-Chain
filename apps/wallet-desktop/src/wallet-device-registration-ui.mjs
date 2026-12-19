import {mountWalletV4Management} from './wallet-v4-management-ui.mjs';
function accountApprovalText(signed) {
 if(signed === true) return '原账户批准已保存，日志中没有配对提交记录。 / Original account approval saved. No pairing submission is recorded.';
 if(signed === false) return '原账户批准结果未知，日志中没有配对提交记录。 / Original account approval outcome is unknown. No pairing submission is recorded.';
 return null;
}

// Renderer display and zero-input IPC only. Approval stays in the existing
// normal confirmation queue; this panel never approves, signs or submits.
export function bindDeviceRegistrationUI({root,api,readContext,readCreation}){
 const prepare=root.querySelector('#app-device-register'),cancel=root.querySelector('#app-device-register-cancel'),detail=root.querySelector('#app-device-register-status');
 const localSave=root.querySelector('#app-device-local-save'),localSaveDetail=root.querySelector('#app-device-local-save-status');
 let state={phase:'idle'},busy=false,error=null,generation=0,historyRows=[],historySelection=null;
 let localSaveResult=null;
 const history=root.querySelector('#app-device-registration-history'),outcomes=new Map();
 const snapshot=()=>{const value=readContext();return Object.freeze({account:value.account,revision:value.revision});};
 const sameSnapshot=before=>{const now=readContext();return now.account===before.account&&now.revision===before.revision;};
 const same=before=>{const now=readContext();return !now.locked&&now.account===before.account&&now.revision===before.revision;};
 const rememberError=(selection,message)=>{error={selection,message};};
 // A request can reach Main's encrypted journal before a pairing record
 // exists. Keep those references out of all approval and completion routes.
 function renderReference(row){
  const text=(zh,en)=>root.documentElement?.lang?.startsWith('zh')?zh:en;
  const item=root.createElement('article'),result=root.createElement('p');
  result.setAttribute?.('role','status');
  const unavailable=text('本机申请记录未能完整核对。请保留原记录，稍后再查，不要重复申请。',
    'Local requests could not be fully checked. Keep the originals and check again without reapplying.');
  const selected=historySelection,here=()=>historySelection===selected&&same(selected)&&item.isConnected!==false;
  if(row.localReferenceUnavailable){
    const retry=root.createElement('button');
    result.textContent=unavailable;retry.type='button';
    retry.textContent=text('重新读取本机记录','Read local history again');
    retry.addEventListener('click',async()=>{
      if(retry.disabled||busy||!here())return;
      retry.disabled=true;await refresh();
    });
    item.append(result,retry);history.append(item);return;
  }
  const title=root.createElement('p'),lookup=root.createElement('button');
  title.textContent=text('钱包身份申请 · ','Wallet identity request · ')+new Date(row.createdAt).toLocaleString();
  item.append(title);
  for(const [label,value] of [[text('原申请编号','Request ID'),row.applicationOperationId],
      [text('原请求摘要','Request digest'),row.requestDigest]]){
    const name=root.createElement('span'),id=root.createElement('p');
    name.textContent=label;id.textContent=value;id.dir='ltr';if(id.style)id.style.overflowWrap='anywhere';
    item.append(name,id);
  }
  const message=phase=>phase==='stopped'?
    text('本机已停用，服务端撤销尚未确认。','Stopped on this Mac. Server revocation is unconfirmed.'):
    text('本机保留了原申请，登记和授权结果未知。只能核对记录，请勿重复申请。',
      'The original request is on this Mac. Enrollment and access are unknown. Check the record without reapplying.');
  result.textContent=message(row.phase);
  lookup.type='button';lookup.textContent=text('核对本机原申请','Check original request on this Mac');
  lookup.disabled=typeof api.manageOriginalSession!=='function';
  lookup.addEventListener('click',async()=>{
   if(lookup.disabled||busy||!here())return;
   lookup.disabled=true;result.textContent=text('正在核对原申请…','Checking the original request…');
   try{
    const answer=await api.manageOriginalSession('reference',row.requestDigest);
    if(!here())return;
    const v=answer?.value;
    if(answer?.ok!==true||v?.account!==selected.account||v.localReferenceOnly!==true||
      v.productId!=='wallet'||v.queryOnly!==true||v.outcomeUnknown!==true||
      ['requestDigest','applicationOperationId','createdAt','expiresAt'].some(k=>v[k]!==row[k])||
      ['registered','newSession','transactionAuthorized','retryAuthorized','remoteRevocationConfirmed'].some(k=>v[k]!==false)||
      !['unknown','stopped'].includes(v.phase))throw Error('Unbound original request');
    result.textContent=message(v.phase);
   }catch{if(here())result.textContent=unavailable;}
   finally{if(here())lookup.disabled=false;}
  });
  item.append(result,lookup);history.append(item);
 }
 function renderHistory(){
  if(!history)return;history.replaceChildren();if(!historySelection||!same(historySelection))return;
  for(const row of historyRows){
   if(row.localReferenceOnly||row.localReferenceUnavailable){renderReference(row);continue;}
   const item=root.createElement('article'),title=root.createElement('p'),button=root.createElement('button'),result=root.createElement('p');
   title.textContent=`${row.productId} · ${row.createdAt}`;button.type='button';button.textContent='查看原记录（只读） / View original record';
   const cacheKey=historySelection.account+':'+historySelection.revision+':'+row.requestDigest;result.textContent=outcomes.get(cacheKey)??(row.pairEntered===false?accountApprovalText(row.signed):null)??(row.pairEntered?'原请求已进入，未获得再次发送权限。 / Original request entered; resending is not authorized.':'原设备操作记录已保留；这里只能查询。 / Original device operation retained; query only.');
   button.addEventListener('click',async()=>{
    if(button.disabled)return;const selected=snapshot();button.disabled=true;
    try{const response=row.recordVersion===3?await api.deviceCompletionOutcome(row.requestDigest):await api.deviceRegistrationOutcome(row.requestDigest);if(!same(selected))return;
     const value=response?.value,text=!response?.ok||!value?'原记录暂不可读，不会重新签名或发送。 / Original record unavailable; no signing or resending.':value.status==='response-retained'?'原响应已保存，尚未据此确认登记或连接成功。 / Original response retained; registration or connection is not established by this record.':(value.status==='not-entered'?accountApprovalText(value.signed):null)??'原操作仍待核对，只能查询，不会自动重试。 / Original operation requires reconciliation; query only, no automatic retry.';
     outcomes.set(cacheKey,text);result.textContent=text;
    }catch{if(same(selected)){const text='原记录暂不可读，不会重新签名或发送。 / Original record unavailable; no signing or resending.';outcomes.set(cacheKey,text);result.textContent=text;}}
    finally{button.disabled=false;}
   });item.append(title,button,result);
   if(row.originalResponseRetained===true&&row.recordVersion!==3&&row.completionOriginalPresent!==true&&typeof api.prepareDeviceCompletion==='function'){
    const completion=root.createElement('button');completion.type='button';completion.textContent='独立核对原挑战 / Review original challenge separately';completion.disabled=busy||state.phase==='review';
    completion.addEventListener('click',async()=>{
     if(completion.disabled||busy)return;const selected=snapshot();busy=true;error=null;render();
     try{const response=await api.prepareDeviceCompletion(row.requestDigest);if(!same(selected))return;if(!response?.ok)rememberError(selected,'原挑战暂不可用，原记录保留，不会自动提交。 / Original challenge unavailable; record retained, no automatic submission.');}
     catch{if(same(selected))rememberError(selected,'原挑战确认未准备完成，原记录保留。 / Original challenge review is incomplete; original record retained.');}
     finally{busy=false;await refresh();render();}
    });item.append(completion);
   }
   if(row.productId==='wallet'&&row.recordVersion===3&&row.completionResponseRetained===true&&
      typeof api.manageOriginalSession==='function'){
     const panel=root.createElement('div'),note=root.createElement('p');item.append(panel);
     let running=false;
     const selected=historySelection;
     const here=()=>historySelection===selected&&same(selected)&&panel.isConnected!==false;
     function draw(phase,message){
       panel.replaceChildren();note.textContent=message;panel.append(note);
       function control(action,text){
         const b=root.createElement('button');b.type='button';b.textContent=text;
         b.addEventListener('click',async()=>{
           if(running||busy||!here())return;
           if(action==='confirm-stop'){
             draw('confirm-stop','只停止本钱包使用这次授权。服务端是否撤销需另行确认，历史记录将保留。');return;
           }
           running=true;b.disabled=true;
           try{
             const answer=await api.manageOriginalSession(action,row.requestDigest);
             if(!here())return;
             const v=answer?.value;
             if(answer?.ok!==true||v.account!==selected.account||v.requestDigest!==row.requestDigest||
               v.transactionAuthorized!==false||v.retryAuthorized!==false||v.remoteRevocationConfirmed!==false)
               throw Error('Unbound device response');
             const text={
               review:'本机尚未关联。请核对原申请，关联本身不会批准交易。',
               finalizing:'上次本机关联结果未知。请保留原记录，不要重复提交。',
               bound:'已保留本机关联。可查询当前账户读取权限。',
               stopped:'本机已停止使用这次授权。服务端撤销尚未确认。',
               observed:'查询时账户读取权限有效。此结果不代表可以签名或付款。'
             }[v.phase];
             if(!text||(action==='stop'&&v.phase!=='stopped')||
               (v.phase==='observed'&&(action!=='current'||!Number.isFinite(Date.parse(v.expiresAt))||Date.parse(v.expiresAt)<=Date.now())))
               throw Error('Unconfirmed authorization');
             draw(v.phase,text);
           }catch{if(here())draw('inspect',action==='stop'?'停止结果待核对。请检查本机记录，远端权限未确认。':'暂时无法确认权限。原申请已保留，请稍后查询。');}
           finally{running=false;}
         });
         panel.append(b);
       }
       if(phase==='confirm-stop'){control('stop','确认仅停用本机权限');control('status','返回');return;}
       if(phase==='inspect'){control('status','检查本机授权记录');return;}
       if(phase==='review')control('finish','关联这个设备');
       if(phase==='finalizing')control('current','核对原关联结果');
       if(['bound','observed'].includes(phase))control('current','查询当前权限');
       if(phase!=='stopped')control('confirm-stop','停用本机权限');
     }
     draw('inspect','设备关联和交易批准分别确认。');
     mountWalletV4Management({root,api,item,row,selected,here,isBusy:()=>busy||running});
   }
   history.append(item);
  }
 }
 function render(next){
  if(next)state=next;const context=readContext(),creation=readCreation(),foreign=Boolean(state.account&&state.account!==context.account),currentError=error&&same(error.selection)?error.message:null;
  prepare.disabled=busy||context.locked||!context.account||foreign||state.phase==='review'||creation.phase!=='awaiting-original-registration'||creation.retired===true||state.queryOnly===true||state.cleanupUnresolved===true;
  cancel.hidden=state.phase!=='review'||foreign;cancel.disabled=busy||context.locked;
  if(localSave){localSave.hidden=state.localSaveAvailable!==true||state.localSaveRequired!==true;localSave.disabled=busy;}
  if(localSaveDetail)localSaveDetail.textContent=localSaveResult&&sameSnapshot(localSaveResult.selection)?localSaveResult.message:'';
  detail.textContent=foreign?'请切回原账户查看设备登记记录。 / Select the original account to view its device record.':context.locked?'解锁后可查看原设备请求；已持有的本地原件可直接保存。 / Unlock to view the original request; held originals can be saved locally.':currentError??(state.cleanupUnresolved?'原记录已保留，清理尚未确认，请勿重复登记。 / Original retained; cleanup remains unconfirmed.':state.phase==='awaiting-original-native-completion'?'原挑战响应已保存，设备登记与连接仍待独立核验。 / Original challenge response retained; device registration and connection still require independent verification.':state.phase==='awaiting-original-challenge'?'账户批准和原请求已保存，等待原应用完成挑战；尚未连接。 / Approval and original request retained; waiting for the app challenge, not connected yet.':state.queryOnly?'原操作结果待核对，只能查询，不会自动重新签名或发送。 / Original outcome requires reconciliation; query only, no automatic signing or resending.':state.phase==='review'?'请在独立确认窗口核对账户批准和本次登记请求。 / Review the account approval and registration in the separate confirmation.':state.phase==='cancelled-before-account'?'已取消本次账户确认。 / Account confirmation cancelled.':'创建设备密钥后，可单独核对此应用的账户批准与登记。 / After device creation, review account approval and registration separately.');
  renderHistory();
 }
 async function refresh(){
  const selected=snapshot(),revision=++generation;
  try{const result=await api.deviceRegistrationStatus();if(revision!==generation||!sameSnapshot(selected))return;if(result?.ok)render(result.value);
   if(readContext().locked)return;
   if(history&&typeof api.deviceRegistrationHistory==='function'){
    const rows=await api.deviceRegistrationHistory();
    if(revision!==generation||!same(selected))return;
    if(!rows?.ok||!Array.isArray(rows.value))throw Error('History unavailable');
    historyRows=rows.value;historySelection=selected;
   }
  }catch{
   // Never leave a prior review or an apparent empty result after a failed read.
   if(history&&selected.account&&revision===generation&&same(selected)&&typeof api.deviceRegistrationHistory==='function'){
    historyRows=[{localReferenceUnavailable:true}];historySelection=selected;
   }
  }finally{render();}
 }
 prepare.addEventListener('click',async()=>{
  if(prepare.disabled||busy)return;const selected=snapshot();busy=true;error=null;render();
  try{const result=await api.prepareDeviceRegistration();if(!same(selected))return;if(!result?.ok)rememberError(selected,'暂时无法核对原设备登记请求，请从原应用发起连接。 / Original registration request unavailable; start from the app.');}
  catch{if(same(selected))rememberError(selected,'登记请求未准备完成，未获得账户批准。 / Registration review is incomplete; account approval was not granted.');}
  finally{busy=false;await refresh();render();}
 });
 cancel.addEventListener('click',async()=>{
  if(cancel.disabled||cancel.hidden||busy)return;const selected=snapshot();busy=true;error=null;render();
  try{const result=await api.cancelDeviceRegistration();if(!same(selected))return;if(result?.ok)render(result.value);else rememberError(selected,'取消结果待核对，原记录仍保留。 / Cancellation requires reconciliation; original records retained.');}
  catch{if(same(selected))rememberError(selected,'取消结果待核对，原记录仍保留。 / Cancellation requires reconciliation; original records retained.');}
  finally{busy=false;await refresh();render();}
 });
 localSave?.addEventListener('click',async()=>{
  if(localSave.disabled||localSave.hidden||busy)return;const selected=snapshot(),digest=state.requestDigest;busy=true;render();
  try{const result=await api.saveDeviceCompletionOriginal(digest);if(!sameSnapshot(selected))return;localSaveResult={selection:selected,message:result?.ok===true&&result.value?.stored===true&&result.value?.queryOnly===true&&result.value?.canRetry===false?'原件已保存，原操作仍只读。 / Original saved; the operation remains read-only.':'本地保存未确认，原件仍被保留。 / Local save unconfirmed; original retained.'};}
  catch{if(sameSnapshot(selected))localSaveResult={selection:selected,message:'本地保存未确认，原件仍被保留。 / Local save unconfirmed; original retained.'};}
  finally{busy=false;await refresh();render();}
 });
 render();return Object.freeze({render,refresh});
}
