// A protocol link supplies only an untrusted invoice ID. No request, review,
// authorization or payment starts until the user chooses the existing UI.
export function installPayInvoiceActivationUI({document,api,getContext,canOpen,openReference}){
 if(!document?.body||typeof api?.onPayInvoiceLink!=='function')return Object.freeze({dispose(){}});
 const panel=document.createElement('aside'),message=document.createElement('p'),choose=document.createElement('button'),discard=document.createElement('button');
 panel.id='pending-pay-invoice-link';panel.hidden=true;message.setAttribute?.('role','status');choose.type=discard.type='button';choose.textContent='Open invoice reference / 打开发票引用';discard.textContent='Dismiss / 忽略';panel.append(message,choose,discard);document.body.append(panel);
 let pending=null,disposed=false;
 api.onPayInvoiceLink(value=>{
  if(disposed||typeof value!=='string'||!/^inv_[a-f0-9]{20}$/.test(value))return;
  if(pending&&pending!==value){message.textContent=`Invoice ${pending} is already waiting; the new link was not opened. / 已有发票等待处理，新链接未打开。`;return;}
  pending=value;panel.hidden=false;message.textContent=`Unverified invoice reference ${value}. Opening it does not approve or pay. / 未验证的发票引用；打开不会授权或付款。`;
 });
 choose.addEventListener('click',()=>{
  if(disposed||!pending)return;const state=getContext();
  if(!state?.account||state.locked||state.authenticating){message.textContent='Unlock Wallet and select an account first. / 请先解锁并选择账户。';return;}
  if(!canOpen()){message.textContent='Close the current dialog and preserve or clear the existing invoice draft first. / 请先关闭当前窗口，并保留或清除已有发票草稿。';return;}
  try{if(openReference(pending)!==true)throw Error();}catch{message.textContent='Invoice reference could not be opened; it remains waiting. / 无法打开发票引用，仍保留待处理。';return;}
  pending=null;panel.hidden=true;message.textContent='';
 });
 discard.addEventListener('click',()=>{pending=null;panel.hidden=true;message.textContent='';});
 return Object.freeze({dispose(){disposed=true;pending=null;panel.hidden=true;message.textContent='';}});
}
