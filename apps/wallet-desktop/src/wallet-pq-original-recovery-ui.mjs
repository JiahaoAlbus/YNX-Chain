// Main also enforces per-account exclusivity; this is a renderer physical-call
// bound, not proof that a save was cancelled or did not persist. Unconfirmed
// acknowledgements are held only for this renderer's lifetime; cold recovery
// still depends on the original durable record and its owner.
const physicalByAPI=new WeakMap();
/** Explicit recovery of an existing signed result; never signing or transport. */
export function appendPQOriginalRecoveryActions({row,record,api,getKeyState,isCurrent,onResult,onRefresh,document:doc=document,schedule=setTimeout,cancel=clearTimeout}){
 if(record.status!=='pq-save-unconfirmed'||!['pq-transfer','pq-migration','pq-revocation','pq-typed-action','pq-account-initial','pq-ethereum-value'].includes(record.kind))return;
 let busy=false;let shared=physicalByAPI.get(api);if(!shared){shared={physical:new Map(),unconfirmedSaves:new Set()};physicalByAPI.set(api,shared);}const {physical,unconfirmedSaves}=shared,original=JSON.stringify([record.account,record.hash]);
 for(const readOnly of [false,true]){
  const supplied=()=>typeof (readOnly?api?.reconcilePQOriginal:api?.savePQOriginal)==='function';
  const button=doc.createElement('button');button.type='button';{const state=getKeyState();button.disabled=state.locked||state.authenticating||state.account!==record.account||!supplied()||!readOnly&&unconfirmedSaves.has(original);}
  button.textContent=readOnly?'只读核对本地原结果 / Reconcile original locally (read only)':'保存同一原签名 / Save the same signed original';
  button.addEventListener('click',async()=>{
   const security={...getKeyState()};if(busy||security.locked||security.authenticating||security.account!==record.account||!isCurrent()||!supplied())return;
   const live=()=>{const now=getKeyState();return isCurrent()&&!now.locked&&!now.authenticating&&now.account===security.account&&now.revision===security.revision;};
   if(!readOnly&&unconfirmedSaves.has(original)){onResult('保存回执未知，请只读核对原结果；不要重复保存、重签或发送。 / Save acknowledgement unknown. Reconcile the original read-only; do not repeat the save, re-sign or send.');return;}
   if(physical.has(security.account)||physical.size>=2){onResult('原操作仍可能正在执行，请等待结束后再只读核对；不要重复保存、重签或发送。 / Original operation may still be running. Wait for it to finish before read-only reconciliation; do not repeat the save, re-sign or send.');return;}
   busy=true;button.disabled=true;const slot={};physical.set(security.account,slot);let promise;
   try{promise=Promise.resolve(readOnly?api.reconcilePQOriginal(record.hash):api.savePQOriginal(record.hash));}catch(error){promise=Promise.reject(error);}
   promise.then(()=>{if(physical.get(security.account)===slot)physical.delete(security.account);},()=>{if(physical.get(security.account)===slot)physical.delete(security.account);});
   let timer,timedOut=false;const deadline=new Promise((_,reject)=>{timer=schedule(()=>{timedOut=true;if(!readOnly)unconfirmedSaves.add(original);reject(Error('PQ_ORIGINAL_RECOVERY_TIMEOUT'));},15000);timer?.unref?.();});
   try{
    const response=await Promise.race([promise,deadline]);if(!live()){if(!readOnly)unconfirmedSaves.add(original);return;}
    const value=response?.value,confirmed=response?.ok===true&&value?.account===record.account&&value?.hash===record.hash&&value.savedLocally===true&&value.submitted===false&&value.confirmed===false;
    if(!readOnly&&!confirmed)unconfirmedSaves.add(original);
    onResult(confirmed?'同一原签名已确认保存在本地；没有重新签名或发送。 / Same original saved locally; no replacement signature or send.':'本地原结果尚无法确认。请保留原件；保存回执丢失时使用只读核对，不重新签名或发送。 / Local outcome remains unverified. Preserve the original; reconcile a lost acknowledgement without re-signing or sending.');
   }catch{if(!readOnly)unconfirmedSaves.add(original);if(live())onResult(timedOut?'原操作可能仍在执行；等待结束后只读核对，不重复保存、重签或发送。 / Original operation may still be running. Wait before read-only reconciliation; do not repeat the save, re-sign or send.':'无法确认本地原结果；保留原件，不自动重试。 / Original local outcome unverified; retained without automatic retry.');}
   finally{cancel(timer);busy=false;if(isCurrent()){const state=getKeyState();button.disabled=state.locked||state.authenticating||state.account!==record.account||!supplied()||!readOnly&&unconfirmedSaves.has(original);}if(!timedOut&&live())onRefresh();}
  });row.append(button);
 }
}
