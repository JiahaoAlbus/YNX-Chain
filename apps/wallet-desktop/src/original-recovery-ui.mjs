// Existing stored-route inspection only. This UI has no prepare, sign, send,
// retry, cancel, journal mutation or network-configuration capability.
const ID=/^[0-9a-f-]{36}$/;
const ACCOUNT=/^0x[0-9a-f]{40}$/;
const HASH=/^0x[0-9a-f]{64}$/;
const STATES=new Set(['ready','approval-pending','burn-ready','burn-pending','attestation-pending','mint-ready','mint-pending','completed','failed','cancelled']);
const OP_STATES=new Set(['review','dispatching','unknown','submitted','included','reverted','cancelled']);
const STEPS=new Set(['approve','burn','mint']);
const OBSERVATIONS=new Set(['pending','receipt-observed','proof-observed','included','finalized','reverted']);
const ZH_HISTORY=Object.freeze({
 ready:'待处理','approval-pending':'等待批准','burn-ready':'待销毁','burn-pending':'销毁待确认',
 'attestation-pending':'等待证明','mint-ready':'待铸造','mint-pending':'铸造待确认',
 completed:'历史记录显示已完成',failed:'历史记录显示失败',cancelled:'已取消',
 approve:'批准',burn:'销毁',mint:'铸造',review:'待审阅',dispatching:'正在发送',unknown:'结果未知',
 submitted:'已提交',included:'已收录',reverted:'已回退',pending:'待确认','receipt-observed':'已观察到回执',
 'proof-observed':'已观察到证明',finalized:'节点报告已确认'
});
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
 // Only leaf labels participate in the normal desktop language switch.
 // Repainting their text never fetches, duplicates or authorizes an operation.
 function setLabel(node,en,zh){
  if(node.dataset){node.dataset.desktopEn=en;node.dataset.desktopZh=zh;}
  node.textContent=document.documentElement?.lang?.startsWith('zh')?zh:en;
  return node;
 }
 function label(tag,en,zh){return setLabel(element(tag),en,zh);}
 function heading(){
  const title=label('h2','Historical transfer recovery','历史转账');
  const button=label('button','Refresh saved originals','刷新记录');
  button.type='button';button.disabled=busy;button.addEventListener('click',()=>void refresh());
  const bar=element('div');bar.className='archive-heading';bar.append(title,button);
  return bar;
 }
 function showError(en,zh){
  root.hidden=false;
  root.replaceChildren(heading(),label('p',en,zh));
 }
 function paint(context){
  root.replaceChildren(heading());root.hidden=false;
  if(records.length===0){
   root.append(label('p','No original history was found on this device. This does not prove no earlier operation.','本机未找到旧记录，不能据此判断是否发过交易。'));
   return;
  }
  root.append(label('p','Stored history only. Check the original operation. Do not resend. A node report is not independent finality.','仅供核对已保存的记录。节点报告不代表最终确认，请不要重发。'));
  if(stale)root.append(label('p','Previously verified saved history. Refresh failed. This is not a fresh observation.','刷新未完成，下方保留上次核对的记录。'));
  for(const record of records){
   const row=element('div');row.className='archive-record';
   row.append(
    label('p',`Original ${record.id} · ${record.state} · ${record.amount} USDC base units`,`记录 ${record.id} · ${ZH_HISTORY[record.state]} · ${record.amount} USDC 最小单位`),
    label('p',`Account ${record.account} · Recipient ${record.recipient}`,`账户 ${record.account} · 收款方 ${record.recipient}`));
   if(record.storageUncertain)row.append(label('p','Original storage status is uncertain.','原记录是否已保存仍不确定。'));
   for(const op of record.operations){
    const line=element('div');line.className='archive-operation';
    line.append(label('p',`${op.step} · ${op.state} · ${op.id}`,`${ZH_HISTORY[op.step]} · ${ZH_HISTORY[op.state]} · 原操作 ${op.id}`),
     op.hash?element('p',op.hash):label('p','Transaction hash unavailable','暂无交易哈希'));
    if(!stale&&!['review','cancelled'].includes(op.state)){
     const button=label('button','Check original','核对原交易'),feedback=element('p');
     button.type='button';feedback.setAttribute('role','status');button.disabled=busy;
     button.addEventListener('click',()=>void observe(context,record,op,button,feedback));
     line.append(button,feedback);
    }
    row.append(line);
   }
   root.append(row);
  }
 }
 async function observe(context,record,operation,button,feedback){
  if(stale||busy||!current(context)||!records.includes(record))return;const selected=++epoch;busy=true;button.disabled=true;setLabel(feedback,'Checking the original transaction…','正在核对原交易…');
  try{const result=projectObservation(await bounded(context.account,()=>api.crossChainObserve({id:record.id,operationId:operation.id})),record,operation);if(epoch!==selected||!current(context)||!records.includes(record))return;setLabel(feedback,`Configured-node observation: ${result.state} · ${result.hash}. No independent finality or retry permission.`,`节点报告：${ZH_HISTORY[result.state]} · ${result.hash}。这不代表最终确认，请不要重发。`);}
  catch{if(epoch===selected&&current(context)&&records.includes(record))setLabel(feedback,'Original observation unavailable. Preserve this record. Do not resend.','暂时无法核对原交易，请保留记录，不要重发。');}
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
   if(keep)paint(context);else showError('Historical records could not be verified yet. Waiting for an earlier read to finish.','上次查询尚未结束，请稍候。');
   return;
  }
  const owner={context};refreshOwner=owner;busy=true;
  try{const result=await bounded(context.account,()=>api.crossChainHistory()),next=projectHistory(result,context.account);if(epoch!==selected)return;if(!current(context)){reset();return}records=next;shownContext=context;stale=false;busy=false;paint(context)}
  catch{if(epoch!==selected)return;if(!current(context)){reset();return}busy=false;if(keep)paint(context);else showError('Historical records could not be verified. Their absence is not proof of no prior operation.','未能读取历史记录，不能据此判断是否发过交易。请稍后刷新。')}
  finally{if(refreshOwner===owner)refreshOwner=null}
 }
 return Object.freeze({refresh,invalidate:reset,dispose(){disposed=true;reset()}});
}
