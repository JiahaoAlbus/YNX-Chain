import {mountDesktopReceiveDesign,receiveDesignCopy} from './desktop-receive-design.mjs';
import {createReceiveReadQueue} from './receive-read-queue.mjs';
/** Render a local module matrix without changing the document's image/script CSP. */
import {setWalletCopy} from "./wallet-locale.mjs";
// IPC produces public data fields. Snapshot them before touching the canvas;
// neither sparse arrays nor accessor properties are a complete module matrix.
export function ownValue(object, key) {
  if (!object || typeof object !== "object") throw new Error("Invalid receiving code");
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor || !Object.hasOwn(descriptor, "value")) throw new Error("Invalid receiving code");
  return descriptor.value;
}
export function drawReceiveCode(canvas, code, expectedAccount) {
  const size = ownValue(code, "size"), source = ownValue(code, "modules");
  if (typeof expectedAccount !== "string" || !expectedAccount || ownValue(code, "account") !== expectedAccount ||
      ownValue(code, "chainId") !== "ynx_6423-1" || ownValue(code, "asset") !== "YNXT" ||
      ownValue(code, "uri") !== `ynx:${expectedAccount}?chainId=ynx_6423-1&asset=YNXT` ||
      !Number.isInteger(size) || size < 21 || size > 177 || (size - 21) % 4 !== 0 ||
      !Array.isArray(source) || source.length !== size ** 2) {
    throw new Error("Invalid receiving code");
  }
  paintReceiveModules(canvas,size,source);
}
export function paintReceiveModules(canvas,size,source){
  if(!Number.isInteger(size)||size<21||size>177||(size-21)%4!==0||!Array.isArray(source)||source.length!==size**2)throw Error('Invalid receiving code');
  const modules = new Uint8Array(size ** 2);
  for (let index = 0; index < modules.length; index++) {
    const value = ownValue(source, String(index));
    if (value !== 0 && value !== 1) throw new Error("Invalid receiving code");
    modules[index] = value;
  }
  const quiet = 4, scale = 6, side = (size + quiet * 2) * scale;
  canvas.width = canvas.height = side;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Receiving code cannot be displayed");
  context.fillStyle = "#FFFFFF"; context.fillRect(0, 0, side, side);
  context.fillStyle = "#002FA7";
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (modules[y * size + x]) context.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
  }
}

export function drawYNXEVMCompatibilityReceiveCode(canvas,code,expectedAccount,expectedCanonical){
 const account=ownValue(code,'account');
 if(ownValue(code,'format')!=='evm'||ownValue(code,'nativeAccount')!==expectedAccount||ownValue(code,'chainId')!=='ynx_6423-1'||ownValue(code,'asset')!=='YNXT'||!/^0x[a-f0-9]{40}$/.test(expectedCanonical??'')||account!==expectedCanonical||ownValue(code,'payload')!==account)throw Error('Invalid compatibility receiving code');
 paintReceiveModules(canvas,ownValue(code,'size'),ownValue(code,'modules'));
}
export function createReceiveCodeUI({canvas,status,requestCode,draw=drawReceiveCode,exportButton,getContext,savePNG,schedule=setTimeout,cancel=clearTimeout,readQueue=null}){
 let revision=0,rendered=null,lastAccount=null,lastFormat='ynx';const bounded=readQueue??createReceiveReadQueue({schedule,cancel}),owner={};
 const design=mountDesktopReceiveDesign({canvas,onRetry:()=>load(lastAccount,lastFormat),onNative:()=>refresh(lastAccount),onCompatibility:()=>refreshCompatibility(lastAccount)});
 function clear(){revision++;rendered=null;lastAccount=null;lastFormat='ynx';if(exportButton)exportButton.disabled=true;canvas.hidden=true;canvas.width=canvas.height=1;status.textContent='';design.format('ynx');design.state('unavailable');}
 async function load(account,format){
  clear();lastAccount=account;lastFormat=format;if(!account)return;const current=revision,initial={...getContext?.()};
  const live=()=>current===revision&&(!getContext||getContext()?.open===true&&getContext()?.account===account&&getContext()?.canonicalAccount===initial?.canonicalAccount&&getContext()?.keyRevision===initial?.keyRevision);
  design.format(format);design.state('loading');setWalletCopy(status,'Preparing your receiving code…');
  try{
   if(!live())return;
   const request=format==='ynx'?requestCode:canvas.ownerDocument?.defaultView?.ynxWallet?.receiveCompatibilityCode;
   if(typeof request!=='function')throw Error('RECEIVE_COMPATIBILITY_NOT_SUPPLIED');
   const result=await bounded(request,account,{owner,live,onWait:()=>{if(live()){design.state('waiting');setWalletCopy(status,'An earlier receiving request may still be running. Wait for it to finish before trying again. / 之前的收款请求可能仍在进行，请等待完成后再试。');}},onResume:()=>{if(live()){design.state('loading');setWalletCopy(status,'Preparing your receiving code…');}}});if(!live())return;
   if(ownValue(result,'ok')!==true)throw Error('Receiving account unavailable');const value=ownValue(result,'value');
   if(format==='ynx')draw(canvas,value,account);else drawYNXEVMCompatibilityReceiveCode(canvas,value,account,initial.canonicalAccount);
   if(!live()){canvas.hidden=true;return;}
   canvas.hidden=false;const context=getContext?.();rendered={revision:current,account,canonicalAccount:context?.canonicalAccount,keyRevision:context?.keyRevision,format};
   design.state('ready',format==='ynx'?account:ownValue(value,'account'));
   if(exportButton)exportButton.disabled=!(context?.open===true&&context.account===account&&typeof savePNG==='function');
   setWalletCopy(status,format==='ynx'?'Scan with a Wallet that supports YNX Testnet.':receiveDesignCopy(canvas.ownerDocument,'compatibilityReady'));
  }catch(error){
   if(!live())return;canvas.hidden=true;canvas.width=canvas.height=1;const waiting=['RECEIVE_READ_BUSY','RECEIVE_READ_TIMEOUT'].includes(error?.code);design.state(waiting?'waiting':'unavailable');
   setWalletCopy(status,waiting?'An earlier receiving request may still be running. Wait for it to finish before trying again. / 之前的收款请求可能仍在进行，请等待完成后再试。':format==='ynx'?'The receiving code is unavailable. Reopen Receive to try again.':receiveDesignCopy(canvas.ownerDocument,'compatibilityUnavailable'));
  }
 }
 function refresh(account){return load(account,'ynx');}
 function refreshCompatibility(account){return load(account,'evm');}
 function exportPNG(){
  const before=rendered;
  const live=()=>{const context=getContext?.();return before&&rendered===before&&before.revision===revision&&!canvas.hidden&&context?.open===true&&context.account===before.account&&context.canonicalAccount===before.canonicalAccount&&context.keyRevision===before.keyRevision;};
  if(!live()||typeof savePNG!=='function')return;
  try{const dataURL=canvas.toDataURL('image/png');if(!live())return;if(typeof dataURL!=='string'||dataURL.length>8*1024*1024||!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataURL)||!/^ynx1[a-z0-9]+$/.test(before.account))throw Error('Invalid receiving PNG');
   savePNG(dataURL,'YNX-Testnet-'+(before.format==='evm'?'EVM-':'')+'receive-'+before.account+'.png');if(live())setWalletCopy(status,'Receiving PNG download started. It contains only your public receiving information.');
  }catch{if(live())setWalletCopy(status,'Receiving PNG download could not start. Reopen Receive and try again.');}
 }
 return {clear,refresh,exportPNG,refreshCompatibility};
}
