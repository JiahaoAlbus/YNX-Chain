import {readReceivePresentation,receiveDesignCopy} from './desktop-receive-design.mjs';
import {createReceiveReadQueue} from './receive-read-queue.mjs';
/** Public receiving data only. The original IPC rechecks selected identity.
 * All Wallet Receive writes share one ordered queue: an OS write already in
 * flight cannot be cancelled, but must finish before the next Wallet copy.
 * This is not atomic compare-and-swap against other apps' clipboard writes. */
export function createReceiveShareUI({getContext,requestCode,writeClipboard,report,selectAddress=()=>{},getPresentation=readReceivePresentation,schedule=setTimeout,cancel=clearTimeout,readQueue=null}) {
  let revision=0, writes=Promise.resolve();const readBounded=readQueue??createReceiveReadQueue({schedule,cancel}),physicalWrites=new Set(),owner={};
  function invalidate(){revision++}
  async function copy(kind){
    const before={...getContext()},presentation={...getPresentation()},current=++revision;
    const live=()=>{const after=getContext();const view=getPresentation();return presentation.ready&&view.ready&&presentation.format===view.format&&current===revision&&before.open&&after.open&&Boolean(before.account)&&before.account===after.account&&before.canonicalAccount===after.canonicalAccount&&before.keyRevision===after.keyRevision};
    if(!live())return;
    let writeAttempted=false;
    report(kind==="link"?"Preparing your receiving link…":"Checking your receiving address…");
    try{
      const compatibility=presentation.format==='evm',request=compatibility?globalThis.window?.ynxWallet?.receiveCompatibilityCode:requestCode;
      if(typeof request!=='function')throw Error('RECEIVE_COMPATIBILITY_NOT_SUPPLIED');
      const result=await readBounded(request,before.account,{owner,live,onWait:()=>{if(live())report('An earlier receiving request may still be running. Wait for it to finish before copying again. / 之前的收款请求可能仍在进行，请等待完成后再复制。');}});if(!live())return;
      const code=result?.value,nativeURI=`ynx:${before.account}?chainId=ynx_6423-1&asset=YNXT`;
      const uri=compatibility?code?.payload:nativeURI,address=compatibility?code?.account:before.account;
      if(compatibility?(result?.ok!==true||code?.nativeAccount!==before.account||code?.format!=='evm'||code?.chainId!=='ynx_6423-1'||code?.asset!=='YNXT'||!/^0x[a-f0-9]{40}$/.test(before.canonicalAccount??'')||address!==before.canonicalAccount||uri!==address):(result?.ok!==true||code?.account!==before.account||code?.chainId!=="ynx_6423-1"||code?.asset!=="YNXT"||code?.uri!==uri))throw new Error("Invalid receiving link");
      if(physicalWrites.size>=2)throw Object.assign(Error('Clipboard is still running'),{code:'RECEIVE_CLIPBOARD_BUSY'});
      const token={};physicalWrites.add(token);let allowWrite=true;
      const pending=writes.catch(()=>{}).then(async()=>{
        if(!allowWrite||!live())return false;
        writeAttempted=true;
        const written=await writeClipboard(kind==="link"?uri:address,()=>allowWrite&&live());if(written===false)throw new Error("Clipboard write was not performed");return true;
      });
      writes=pending;
      pending.then(()=>physicalWrites.delete(token),()=>physicalWrites.delete(token));
      let timer;const deadline=new Promise((_,reject)=>{timer=schedule(()=>reject(Object.assign(Error('Clipboard is still running'),{code:'RECEIVE_CLIPBOARD_TIMEOUT'})),15000);timer?.unref?.()});
      let copied;try{copied=await Promise.race([pending,deadline])}finally{allowWrite=false;cancel(timer)}
      if(copied&&live())report(compatibility?receiveDesignCopy(globalThis.document,'compatibilityCopied'):kind==="link"?"Receiving link copied. The sender must enter an amount and review the transfer.":"YNX address copied. The sender must review the transfer.");
    }catch(error){if(live()){
      if(['RECEIVE_READ_BUSY','RECEIVE_READ_TIMEOUT'].includes(error?.code))report('An earlier receiving request may still be running. Wait for it to finish before copying again. / 之前的收款请求可能仍在进行，请等待完成后再复制。');
      else if(['RECEIVE_CLIPBOARD_BUSY','RECEIVE_CLIPBOARD_TIMEOUT'].includes(error?.code))report('Clipboard operation is still running. Wait for it to finish before copying again. / 剪贴板操作仍在进行，请等待完成后再复制。');
      else if((kind==="address"||presentation.format==="evm")&&writeAttempted){selectAddress();report("Clipboard unavailable. Select and copy the address above.")}
      else report("Receiving data unavailable. Reopen Receive and try copying again.");
    }}
  }
  return {invalidate,copyLink:()=>copy("link"),copyAddress:()=>copy("address")};
}
