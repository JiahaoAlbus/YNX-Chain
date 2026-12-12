import {nativeAmountDraftIssue} from './native-amount-draft-ui.mjs';
import {setWalletCopy} from './wallet-locale.mjs';
/** Existing send form -> original-main pending approval. No policy, key,
 * signature bytes, automatic confirmation or network capability in renderer. */
export function createPQTransferReviewUI({api,getKeyState,getDraftRevision=()=>null,document:doc=document}){
 // The isolated account client does not ship the corresponding approval
 // or gas-preview IPC. Don't construct either control or attach its listeners.
 if(api?.localAccountQA===true)return Object.freeze({
   render(){},invalidate(){},acceptEthereumPreview:()=>false,offerPQTransfer:()=>false
 });
 const form=doc.querySelector('#transfer-form'),result=doc.querySelector('#transfer-result');
 const button=doc.createElement('button');button.id='review-pq-local';button.type='button';button.disabled=true;button.textContent='审查 PQ 转账（仅签名并本地保存） / Review PQ transfer (sign and save only)';form.append(button);
 const feeLabel=doc.createElement('label');feeLabel.textContent='Ethereum Value gas 单价（整数 YNXT / gas；仅预览） / Gas price (whole YNXT per gas; preview only)';
 const fee=doc.createElement('input');fee.id='ethereum-value-gas-price';fee.type='text';fee.inputMode='numeric';fee.autocomplete='off';feeLabel.append(fee);form.append(feeLabel);
 const view=doc.createElement('button');view.type='button';view.id='preview-pq-ethereum-value';view.disabled=true;view.textContent='只读预览 YNX 测试网 Ethereum Value / Preview YNX Testnet Ethereum Value';form.append(view);
 let busy=false,generation=0,previewIsLive=null,transferIsLive=null,transferQueueRefused=null,transferOffer=null;
 function render(){const state=getKeyState(),unavailable=busy||state.locked||state.authenticating||!state.account;button.disabled=unavailable||typeof api?.preparePQTransfer!=='function';view.disabled=unavailable||typeof api?.previewPQEthereumValue!=='function';}
 for(const selector of ['#transfer-to','#transfer-amount'])doc.querySelector(selector).addEventListener('input',()=>{generation++;});
 button.addEventListener('click',async()=>{
  if(busy)return;const security={...getKeyState()},token=generation,draftRevision=getDraftRevision();
  if(security.locked||security.authenticating||!security.account){result.textContent='请先解锁并选择账户 / Unlock Wallet and select an account first.';return;}
  if(typeof api?.preparePQTransfer!=='function')return;
  const input={to:doc.querySelector('#transfer-to').value.trim(),amount:doc.querySelector('#transfer-amount').value.trim()};
  if(!input.to){result.textContent='请输入收款地址 / Enter a recipient.';return;}
  const amountIssue=nativeAmountDraftIssue(input.amount);
  if(amountIssue){setWalletCopy(result,amountIssue);return;}
  const live=()=>{const current=getKeyState();return token===generation&&getDraftRevision()===draftRevision&&doc.querySelector('#transfer-to').value.trim()===input.to&&doc.querySelector('#transfer-amount').value.trim()===input.amount&&current.account===security.account&&current.revision===security.revision&&!current.locked&&!current.authenticating;};
  let expectedId=null,keepTransfer=false,rejectedOverflow=false,preparationSettled=false,deliver=()=>{};const rejectedIds=new Set(),queueRejections=new Map(),rejectionScheduled=new Set(),earlyEvents=[],earlyIds=new Set(),duplicateIds=new Set();
  const scheduleRejections=()=>{for(const [id,reject]of queueRejections){queueRejections.delete(id);if(rejectionScheduled.has(id))continue;rejectionScheduled.add(id);void Promise.resolve().then(reject).catch(()=>{});}};
  transferIsLive=null;transferQueueRefused=null;transferOffer=null;busy=true;render();
  try{
   let recipient;
   if(/^0x[0-9a-fA-F]{40}$/.test(input.to))recipient=input.to.toLowerCase();
   else {
    if(!input.to.startsWith('ynx1')||typeof api.paymentRecipient!=='function')throw Error('Recipient unavailable');
    const parsed=await api.paymentRecipient(input.to);if(!live())return;
    if(parsed?.ok!==true||parsed.value?.ynxAccount!==input.to||parsed.value?.chainId!=='ynx_6423-1'||parsed.value?.asset!=='YNXT'||!/^0x[0-9a-f]{40}$/.test(parsed.value?.account??''))throw Error('Recipient unavailable');
    recipient=parsed.value.account;
   }
   const refuse=request=>{if(typeof request?.id!=='string')return;if(request.id.length>128||rejectedIds.size>=128)rejectedOverflow=true;else rejectedIds.add(request.id);if(live()&&(!expectedId||expectedId===request.id)){if(expectedId===request.id)transferIsLive=null;result.textContent='无法准备本次审查；不会自动重试。 / Review unavailable; no automatic retry.';}};
   transferQueueRefused=(request,reject)=>{refuse(request);if(typeof request?.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(request.id)||typeof reject!=='function')return false;if(rejectionScheduled.has(request.id))return true;if(rejectionScheduled.size+queueRejections.size>=128&&!queueRejections.has(request.id)){rejectedOverflow=true;return true;}if(!queueRejections.has(request.id))queueRejections.set(request.id,reject);if(preparationSettled)scheduleRejections();return true;};
   transferIsLive=request=>{const accepted=live()&&typeof request?.id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(request.id)&&(!expectedId||request.id===expectedId)&&request?.review?.account===security.account&&request.review.to===recipient&&request.review.amount===input.amount;if(!accepted)refuse(request);return accepted;};
   deliver=({request,enqueue,reject})=>{let accepted=false;if(keepTransfer&&transferIsLive?.(request)===true)try{accepted=enqueue()===true;}catch{}if(!accepted)transferQueueRefused(request,reject);else if(live())result.textContent='审核请求已加入列表，请核对本次转账；尚未提交交易。 / Approval request queued. Review this exact transfer; no transaction is submitted.';};
   transferOffer=(request,enqueue,reject)=>{if(typeof request?.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(request.id)||typeof enqueue!=='function'||typeof reject!=='function')return false;if(!preparationSettled){if(earlyEvents.length>=128){rejectedOverflow=true;transferQueueRefused(request,reject);}else{if(earlyIds.has(request.id))duplicateIds.add(request.id);else earlyIds.add(request.id);earlyEvents.push({request,enqueue,reject});}}else deliver({request,enqueue,reject});return true;};
   const response=await api.preparePQTransfer(input);if(!live())return;
   if(response?.ok===true&&typeof response.value?.requestId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(response.value.requestId)&&response.value.submitted===false&&!rejectedOverflow&&!rejectedIds.has(response.value.requestId)){expectedId=response.value.requestId;keepTransfer=true;}
   const refusal=response?.error?.code??response?.error?.data?.code;
   result.textContent=keepTransfer?'正在等待原审核窗口；尚未提交交易。 / Waiting for the original approval window; no transaction is submitted.':['PQ_AUTHORIZATION_SOURCE_NOT_SUPPLIED','AUTH_WALLET_TRANSACTION_POLICY_NOT_SUPPLIED'].includes(refusal)?'可信交易策略来源尚未供给；未签名、未发送。 / Trusted transaction policy is not supplied; nothing signed or sent.':'无法准备本次审查；不会自动重试。 / Review unavailable; no automatic retry.';
  }catch{if(live())result.textContent='审查通道不可用；不会自动重试。 / Review channel unavailable; no automatic retry.';}
  finally{preparationSettled=true;for(const event of earlyEvents){if(duplicateIds.has(event.request.id))transferQueueRefused(event.request,event.reject);else deliver(event);}scheduleRejections();if(!keepTransfer){transferIsLive=null;transferQueueRefused=null;transferOffer=null;}busy=false;render();}
 });
 fee.addEventListener('input',()=>{generation++;});
 view.addEventListener('click',async()=>{
  if(busy)return;const security={...getKeyState()},token=generation,draftRevision=getDraftRevision();
  if(security.locked||security.authenticating||!security.account){result.textContent='请先解锁并选择账户 / Unlock Wallet and select an account first.';return;}
  if(typeof api?.previewPQEthereumValue!=='function')return;
  const input={to:doc.querySelector('#transfer-to').value.trim(),value:doc.querySelector('#transfer-amount').value.trim(),gasPrice:fee.value.trim()};
  if(!input.to||!/^[1-9][0-9]{0,18}$/.test(input.value)||!/^[1-9][0-9]{0,18}$/.test(input.gasPrice)){result.textContent='请输入有效收款地址、整数 YNXT 金额和整数 YNXT / gas 单价。 / Enter a recipient, whole YNXT amount and whole YNXT per gas.';return;}
  const maximum=9223372036854775807n,feeAmount=21000n*BigInt(input.gasPrice);
  if(feeAmount>maximum||BigInt(input.value)>maximum-feeAmount){result.textContent='金额加手续费（21000 × gas 单价）超过整数上限。 / Amount plus fee (21000 × gas price) exceeds the integer limit.';return;}
  const live=()=>{const current=getKeyState();return token===generation&&getDraftRevision()===draftRevision&&doc.querySelector('#transfer-to').value.trim()===input.to&&doc.querySelector('#transfer-amount').value.trim()===input.value&&fee.value.trim()===input.gasPrice&&current.account===security.account&&current.revision===security.revision&&!current.locked&&!current.authenticating;};
  busy=true;previewIsLive=live;render();
  try{const response=await api.previewPQEthereumValue(input);if(!live())return;result.textContent=response?.ok===true&&response.value?.readOnly===true?'仅供查看，不能批准、签名或发送。 / Read-only; approval, signing and sending are unavailable.':'只读预览暂不可用；未签名或发送。 / Read-only preview unavailable; nothing was signed or sent.';}
  catch{if(live())result.textContent='只读预览暂不可用；未签名或发送。 / Read-only preview unavailable; nothing was signed or sent.';}
  finally{previewIsLive=null;busy=false;render();}
 });
 for(const event of ['close','cancel'])doc.querySelector('#send-sheet')?.addEventListener(event,()=>{generation++;});
 return Object.freeze({render,invalidate(){generation++;},acceptEthereumPreview(){return previewIsLive?.()===true;},offerPQTransfer(request,enqueue,reject){return transferOffer?.(request,enqueue,reject)===true;}});
}
