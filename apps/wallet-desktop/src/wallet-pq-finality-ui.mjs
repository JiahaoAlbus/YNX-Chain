// Renderer-only accounting; a deadline does not cancel physical evidence IO.
const evidenceStateByAPI=new WeakMap();
/** Main returns bounded public DATA only. No proof body, context, local path,
 * wire, key, provider or independent trust selection crosses this interface. */
export function appendPQFinalityActions({row,record,api,getKeyState,isCurrent,onResult,document:doc=document,schedule=setTimeout,cancel=clearTimeout}){
 if(!['pq-transfer','pq-migration','pq-typed-action'].includes(record.kind)||!/^0x[0-9a-f]{64}$/.test(record.hash??''))return;
 const terminalText=status=>status==='finalized-succeeded'?'共识最终确认：交易执行成功。原交易与核验证据已保留；不授予 Native/Root 权限，不重签或重发。 / Consensus-finalized: execution succeeded. Original and proof retained; no Native/Root grant, re-sign or resend.':'共识最终确认：交易在链上执行失败。原交易与核验证据已保留；不是证明校验失败，不授予重试权限。 / Consensus-finalized: execution rejected on-chain. Original and proof retained; not a proof-verifier error or retry permission.';
 if(['pq-finalized-succeeded','pq-finalized-rejected'].includes(record.status)&&record.consensusFinality===true){const p=doc.createElement('p');p.textContent=terminalText(record.status.slice(3));row.append(p);return;}
 let shared=evidenceStateByAPI.get(api);if(!shared){shared={physical:new Map(),debts:new Map()};evidenceStateByAPI.set(api,shared);}const key=JSON.stringify([record.account,record.hash,record.operationId]);
 // A replaced row with the same account/hash must not erase the earlier
 // original operation's unresolved evidence or start another collection.
 const sameHashDebt=()=>Array.from(shared.debts.values()).some(debt=>debt.account===record.account&&debt.hash===record.hash);
 const retainDebt=()=>shared.debts.set(key,Object.freeze({account:record.account,hash:record.hash}));
 const originalAvailable=typeof record.operationId==='string'&&record.operationId.length>0;
 let busy=false,held=record.status==='pq-finality-save-unknown'&&record.resultHeldInMemory===true,finished=false;const buttons=[];
 const current=before=>{const s=getKeyState();return isCurrent()&&!s.locked&&!s.authenticating&&s.account===record.account&&s.account===before.account&&s.revision===before.revision;};
 const base=v=>v?.account===record.account&&v?.consensusFinality===false&&v?.independentFinality===false&&v?.canRetry===false&&v?.clearsOriginal===false;
 const notice='仅收集或读取资料，尚未独立验证；原交易保留，没有重签或发送。 / Evidence only, not independently verified. Original retained; no replacement signature or send.';
 const supplied=action=>typeof api?.[({collect:'collectPQFinalityEvidence',restore:'restorePQFinalityEvidence',save:'savePQFinalityEvidence',verify:'verifyPQFinalityEvidence'})[action]]==='function';
 function render(){const s=getKeyState();for(const {button,action}of buttons){button.hidden=action==='save'&&!held;button.disabled=!originalAvailable||!supplied(action)||busy||s.locked||s.authenticating||s.account!==record.account||['collect','verify'].includes(action)&&(sameHashDebt()||finished);}}
 const actions=[['collect','只读收集证明资料（未验证） / Collect proof evidence (unverified)'],['restore','读取本地核验资料 / Read saved proof evidence'],['save','仅保存保留的核验资料 / Save held evidence locally']];
 if(record.resultCaptureUnconfirmed!==true&&['pq-transfer','pq-migration'].includes(record.kind)&&typeof api.verifyPQFinalityEvidence==='function')actions.push(['verify','使用原 Host 校验证明（不发送） / Check proof with original Host (no send)']);
 for(const [action,label]of actions){
  const button=doc.createElement('button');button.type='button';button.textContent=label;buttons.push({button,action});
  button.addEventListener('click',async()=>{
   const before={...getKeyState()};if(!originalAvailable||!supplied(action)||busy||!current(before)||['collect','verify'].includes(action)&&(sameHashDebt()||finished)||action==='save'&&!held)return;
   const waiting='原资料操作可能仍在执行；请等待结束后读取本地资料，不自动重试。 / Original evidence operation may still be running. Wait before reading saved evidence; no automatic retry.';
   if(shared.physical.has(before.account)||shared.physical.size>=2){onResult(waiting);return;}
   if(['collect','verify'].includes(action)&&shared.debts.size>=256){onResult('请先读取保留的原资料，再开始新查询。 / Read retained original evidence before another query.');return;}
   busy=true;if(['collect','verify','save'].includes(action))retainDebt();if(action==='save')held=false;render();const slot={};shared.physical.set(before.account,slot);let physical;
   try{physical=Promise.resolve(action==='collect'?api.collectPQFinalityEvidence(record.hash):action==='verify'?api.verifyPQFinalityEvidence(record.hash):action==='restore'?api.restorePQFinalityEvidence(record.hash):api.savePQFinalityEvidence(record.hash));}catch(error){physical=Promise.reject(error);}
   physical.then(()=>{if(shared.physical.get(before.account)===slot)shared.physical.delete(before.account);},()=>{if(shared.physical.get(before.account)===slot)shared.physical.delete(before.account);});
   let timer,timedOut=false;const deadline=new Promise((_,reject)=>{timer=schedule(()=>{timedOut=true;reject(Error('PQ_EVIDENCE_TIMEOUT'));},15000);timer?.unref?.();});
   try{
    const response=await Promise.race([physical,deadline]);if(!current(before))return;
    const v=response?.value;
    if(response?.ok!==true){onResult(response?.error?.code==='PQ_HOST_SOURCE_NOT_SUPPLIED'?'原 Host 信任材料尚未供给，校验未启用；已取得的资料与原交易保留。没有签名或发送。 / Original Host source not supplied; verification unavailable. Evidence and original retained; no sign or send.':'核验资料操作未确认；请保留记录，先读取本地资料。没有重签或发送。 / Evidence operation unconfirmed. Preserve originals and read local evidence before another query. No re-sign or send.');return;}
    if(action!=='restore'&&(typeof record.operationId!=='string'||!record.operationId||v?.operationId!==record.operationId)){onResult('资料回执未绑定原操作；原记录保留。 / Evidence acknowledgement unbound to the original operation; original retained.');return;}
    if(['verify','save'].includes(action)&&['finalized-succeeded','finalized-rejected'].includes(v?.status)&&v.account===record.account&&v.hash===record.hash&&v.stored===true&&v.consensusFinality===true&&v.independentFinality===true&&v.nativeGrant===false&&v.originalRetained===true&&v.outboxRetired===true&&v.canRetry===false&&v.clearsOriginal===false){held=false;shared.debts.delete(key);finished=true;onResult(terminalText(v.status));return;}
    if(action==='restore'){
     if(!base(v)||v.hash!==record.hash||typeof record.operationId!=='string'||record.operationId.length===0||v.operationId!==record.operationId||!Array.isArray(v.records)||v.records.length>1024||!Number.isSafeInteger(v.unreadable)||v.unreadable<0||typeof v.heldLocally!=='boolean'){onResult('本地资料尚未核实；原交易保留。 / Local evidence unverified; original retained.');return;}
     let errors=0,incomplete=0,unverified=v.unreadable;
     for(const saved of v.records){
      if(!base(saved)||saved.hash!==record.hash||['verifier-error-data','verifier-incomplete'].includes(saved.status)&&saved.nativeGrant!==false){unverified++;continue;}
      if(saved.status==='verifier-error-data')errors++;
      else if(saved.status==='verifier-incomplete')incomplete++;
      else if(!['verifier-result-data','collected','pending','unavailable'].includes(saved.status))unverified++;
     }
     const summary=(errors?` 已保存的校验错误：${errors}。 / Saved verifier errors: ${errors}.`:'')+(incomplete?` 未完成的校验：${incomplete}。 / Incomplete verifier runs: ${incomplete}.`:'')+(unverified?` 未核实的本地记录：${unverified}，请保留。 / Unverified local records: ${unverified}; preserve them.`:'');
     held=v.heldLocally;if(held||incomplete>0||unverified>0)retainDebt();else shared.debts.delete(key);onResult(notice+summary);
    }else if(action==='verify'||action==='save'&&v?.saved===true){
     if(!base(v)||v.hash!==record.hash||action==='verify'&&(v.rawStored!==true||!['verifier-result-data','verifier-error-data'].includes(v.status))){onResult('资料回执未绑定原交易；原记录保留。 / Evidence acknowledgement unbound; original retained.');return;}
     held=false;shared.debts.delete(key);onResult(action==='verify'&&v.status==='verifier-error-data'?'证明校验返回错误，已保留原始结果；这不证明交易失败，未授予重试、重签或发送权限。 / Proof verification returned an error; original evidence retained. This does not establish transaction failure or authorize retry, signing or sending.':notice);
    }else{
     const sameOriginal=record.kind==='pq-typed-action'
      ?v?.kind==='pq-typed-action'&&v.operationId===record.operationId&&v.transportHash===record.hash&&/^0x[0-9a-f]{64}$/.test(v.memberHash??'')&&(v.observedNativeTransactionHash===v.memberHash||v.status==='unavailable'&&v.observedExecutionHeight==='0'&&v.observedNativeTransactionHash==='')
      :v?.nativeTransactionHash===record.hash||v?.status==='unavailable'&&v.executionHeight==='0'&&v.nativeTransactionHash==='';
     if(!base(v)||v.hash!==record.hash||!sameOriginal||v.rawStored!==true||!['collected','pending','unavailable'].includes(v.status)){onResult('资料回执未绑定原交易；原记录保留。 / Evidence acknowledgement unbound; original retained.');return;}
     held=false;shared.debts.delete(key);onResult(notice);
    }
   }catch{if(current(before))onResult(timedOut?waiting:'回执未知；请先读取本地核验资料，不自动重复查询。 / Acknowledgement unknown. Read local evidence first; no automatic repeat query.');}
   finally{cancel(timer);busy=false;if(isCurrent())render();}
  });row.append(button);
 }
 render();
}
