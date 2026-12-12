// Existing stored-route inspection only. This UI has no prepare, sign, send,
// retry, cancel, journal mutation or network-configuration capability.
const ID=/^[0-9a-f-]{36}$/;
const ACCOUNT=/^0x[0-9a-f]{40}$/;
const HASH=/^0x[0-9a-f]{64}$/;
const STATES=new Set(['ready','approval-pending','burn-ready','burn-pending','attestation-pending','mint-ready','mint-pending','completed','failed','cancelled']);
const OP_STATES=new Set(['review','dispatching','unknown','submitted','included','reverted','cancelled']);
const STEPS=new Set(['approve','burn','mint']);
const OBSERVATIONS=new Set(['pending','receipt-observed','proof-observed','included','finalized','reverted']);
function data(value,name){const d=value&&typeof value==='object'&&Object.getOwnPropertyDescriptor(value,name);if(!d||!Object.hasOwn(d,'value'))throw Error('ORIGINAL_HISTORY_INVALID');return d.value;}
function projectHistory(result,account){
 if(data(result,'ok')!==true)throw Error('ORIGINAL_HISTORY_UNAVAILABLE');const value=data(result,'value');
 if(data(value,'account')!==account||data(value,'scope')!=='stored-history'||data(value,'absenceIsProof')!==false||data(value,'writes')!==false||data(value,'canRetry')!==false)throw Error('ORIGINAL_HISTORY_INVALID');
 const records=data(value,'records');if(!Array.isArray(records)||records.length>256)throw Error('ORIGINAL_HISTORY_INVALID');const ids=new Set();
 return records.map(row=>{
  const id=data(row,'id'),owner=data(row,'account'),state=data(row,'state'),amount=data(row,'amountUnits'),recipient=data(row,'recipient'),operations=data(row,'operations'),storage=data(row,'storageUncertain');
  if(!ID.test(id)||ids.has(id)||owner!==account||!STATES.has(state)||typeof amount!=='string'||!/^(?:0|[1-9][0-9]{0,77})$/.test(amount)||!ACCOUNT.test(recipient)||!Array.isArray(operations)||operations.length>32||![null,true].includes(storage))throw Error('ORIGINAL_HISTORY_INVALID');ids.add(id);
  const operationIds=new Set(),ops=operations.map(op=>{const operationId=data(op,'id'),step=data(op,'step'),state=data(op,'state'),hash=data(op,'hash');
   if(!ID.test(operationId)||operationIds.has(operationId)||!STEPS.has(step)||!OP_STATES.has(state)||hash!==null&&!HASH.test(hash))throw Error('ORIGINAL_HISTORY_INVALID');operationIds.add(operationId);return {id:operationId,step,state,hash};});
  return {id,account:owner,state,amount,recipient,storageUncertain:storage,operations:ops};
 });
}
function projectObservation(result,record,operation){
 if(data(result,'ok')!==true)throw Error('ORIGINAL_OBSERVATION_UNAVAILABLE');const value=data(result,'value');
 const hash=data(value,'transactionHash'),observation=data(value,'observation'),state=data(observation,'state');
 if(data(value,'id')!==record.id||data(value,'operationId')!==operation.id||data(value,'step')!==operation.step||!HASH.test(hash)||operation.hash!==null&&hash!==operation.hash||data(value,'scope')!=='rpc-observation'||data(value,'writes')!==false||data(value,'canRetry')!==false||data(value,'independentFinality')!==false||!OBSERVATIONS.has(state))throw Error('ORIGINAL_OBSERVATION_INVALID');
 return {hash,state};
}
export function createOriginalRecoveryUI({document,root,api,getContext,schedule=setTimeout,cancel=clearTimeout}){
 let epoch=0,records=[],busy=false,disposed=false,shownContext=null,stale=false,refreshOwner=null,queuedRefresh=null;const physical=new Set();
 const current=context=>{const c=getContext();return !disposed&&!!c&&c.account===context.account&&c.revision===context.revision&&c.view===context.view&&!c.locked&&!c.authenticating;};
 const usable=()=>{const c=getContext();return c&&ACCOUNT.test(c.account??'')&&!c.locked&&!c.authenticating?{account:c.account,revision:c.revision,view:c.view}:null};
 const element=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
 const bounded=async(account,action)=>{if(physical.size>=2||[...physical].some(item=>item.account===account))throw Error('ORIGINAL_READ_BUSY');const token={account};physical.add(token);let promise;try{promise=Promise.resolve(action())}catch(error){physical.delete(token);throw error}const settled=()=>{physical.delete(token);const pending=queuedRefresh;if(!pending)return;queuedRefresh=null;if(pending.epoch===epoch&&current(pending.context)){busy=false;void refresh()}};promise.then(settled,settled);let timer;const deadline=new Promise((_,reject)=>{timer=schedule(()=>reject(Error('ORIGINAL_READ_TIMEOUT')),15000);timer?.unref?.()});try{return await Promise.race([promise,deadline])}finally{cancel(timer)}};
 function reset(){epoch++;records=[];busy=false;shownContext=null;stale=false;refreshOwner=null;queuedRefresh=null;root.replaceChildren();root.hidden=true;}
 function refreshButton(){const button=element('button','Refresh saved originals / 刷新原记录');button.type='button';button.disabled=busy;button.addEventListener('click',()=>void refresh());return button;}
 function showError(message){root.hidden=false;root.replaceChildren(element('h2','Historical transfer recovery / 历史转账恢复'),element('p',message),refreshButton());}
 function paint(context){
  root.replaceChildren();root.hidden=false;
  root.append(element('h2','Historical transfer recovery / 历史转账恢复'),element('p','Stored history only. Check the same original operation; do not resend. A configured-node observation is not independent finality. / 仅查看已保存的历史；请核对同一原操作，不要重发。节点观察不是独立最终确认。'),refreshButton());
  if(stale)root.append(element('p','Previously verified saved history; refresh did not complete. This is not a fresh observation. / 显示此前核实的已保存历史；刷新未完成，这不是新的观察结果。'));
  if(records.length===0)root.append(element('p','No original history was found on this device. This does not prove no earlier operation. / 此设备未找到原历史记录；这不能证明此前没有操作。'));
  for(const record of records){const row=element('div');row.append(element('p',`Original ${record.id} · ${record.state} · ${record.amount} USDC base units`),element('p',`Account ${record.account} · Recipient ${record.recipient}`));if(record.storageUncertain)row.append(element('p','Original storage status is uncertain. / 原记录保存状态未知。'));
   for(const op of record.operations){const line=element('div');line.append(element('p',`${op.step} · ${op.state} · ${op.hash??'hash unavailable'}`));
    if(!stale&&!['review','cancelled'].includes(op.state)){const button=element('button','Check original / 只读核对原操作'),feedback=element('p');button.type='button';feedback.setAttribute('role','status');button.disabled=busy;button.addEventListener('click',()=>void observe(context,record,op,button,feedback));line.append(button,feedback)}row.append(line)}root.append(row)}
 }
 async function observe(context,record,operation,button,feedback){
  if(stale||busy||!current(context)||!records.includes(record))return;const selected=++epoch;busy=true;button.disabled=true;feedback.textContent='Checking the original transaction… / 正在核对原交易…';
  try{const result=projectObservation(await bounded(context.account,()=>api.crossChainObserve({id:record.id,operationId:operation.id})),record,operation);if(epoch!==selected||!current(context)||!records.includes(record))return;feedback.textContent=`Configured-node observation: ${result.state} · ${result.hash}. No independent finality or retry permission. / 节点观察不代表独立最终确认，也不允许重发。`;}
  catch{if(epoch===selected&&current(context)&&records.includes(record))feedback.textContent='Original observation unavailable. Preserve this record; do not resend. / 原操作暂无法核对；请保留记录，不要重发。';}
  finally{if(epoch===selected&&current(context)){busy=false;button.disabled=false}}
 }
 async function refresh(){
  const context=usable();if(context&&refreshOwner&&current(refreshOwner.context)&&refreshOwner.context.account===context.account&&refreshOwner.context.revision===context.revision&&refreshOwner.context.view===context.view)return;
  if(context&&queuedRefresh&&queuedRefresh.epoch===epoch&&current(queuedRefresh.context)&&queuedRefresh.context.account===context.account&&queuedRefresh.context.revision===context.revision&&queuedRefresh.context.view===context.view)return;
  const keep=!!context&&!!shownContext&&current(shownContext)&&shownContext.account===context.account&&shownContext.revision===context.revision&&shownContext.view===context.view&&records.length>0;
  if(!keep)reset();else {epoch++;stale=true;busy=true;paint(context)}
  if(!context)return;const selected=epoch;
  if(physical.size>=2||[...physical].some(item=>item.account===context.account)){
   queuedRefresh={context,epoch:selected};busy=true;
   if(keep)paint(context);else showError('Historical records could not be verified yet. Waiting for an earlier read to finish. / 尚无法核实历史记录，正在等待先前读取结束。');
   return;
  }
  const owner={context};refreshOwner=owner;busy=true;
  try{const result=await bounded(context.account,()=>api.crossChainHistory()),next=projectHistory(result,context.account);if(epoch!==selected)return;if(!current(context)){reset();return}records=next;shownContext=context;stale=false;busy=false;paint(context)}
  catch{if(epoch!==selected)return;if(!current(context)){reset();return}busy=false;if(keep)paint(context);else showError('Historical records could not be verified. Their absence is not proof of no prior operation. / 无法核实历史记录；缺少记录不代表此前没有操作。')}
  finally{if(refreshOwner===owner)refreshOwner=null}
 }
 return Object.freeze({refresh,invalidate:reset,dispose(){disposed=true;reset()}});
}
