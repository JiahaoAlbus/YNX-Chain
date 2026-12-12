import {setWalletCopy} from './wallet-locale.mjs';
import {createRecipientCameraUI as ynxCamera,createCameraFrameReader,captureRecipientFrame} from './native-recipient-camera-ui.mjs';
export {captureRecipientFrame};
export function createRecipientCameraUI(options){
  const {target}=options;
  if(!target||target==='ynx')return ynxCamera(options);
  return createCameraFrameReader({...options,resolveAddress(result,c,stop,report){
        if(result?.ok===false&&['FAMILY_CUSTODY_CONFLICT','FAMILY_RECIPIENT_CHANGED','EVM_RECIPIENT_CHANGED'].includes(result.error?.code)){
          stop();report(result.error.code);return;
        }
        const value=result?.ok===true?result.value:null;
        const address=target==='ynx'?value?.chainId==='ynx_6423-1'&&value.asset==='YNXT'&&typeof value.ynxAccount==='string'&&value.ynxAccount
          :target==='evm'?value?.family==='evm'&&value.networkId===c.networkId&&value.configRevision===c.configRevision&&value.networkVerified===false&&/^0x[a-f0-9]{40}$/.test(value.account??'')&&!/^0x0{40}$/.test(value.account)&&value.account
          :['bitcoin','tron'].includes(target)?value?.family===target&&value.network===c.networkId&&value.networkVerified===false&&(target==='bitcoin'?/^(bc1|tb1)[a-z0-9]+$/.test(value.account??''):/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value.account??''))&&value.account:false;
        return address;
  }});
}
/** Existing camera controller/permit/capture wired to one ordinary Send region.
 * Construction never opens a device; only an explicit click may request video. */
export function createRecipientCameraControls({document:doc,parent,api,target,getContext,onStart,decode,apply,report}){
  const make=(tag,key)=>{const n=doc.createElement(tag);if(key)setWalletCopy(n,key);return n};
  const start=make('button','Start camera'),stop=make('button','Stop camera'),video=make('video'),canvas=make('canvas'),hint=make('p','Camera frames stay on this device. Scanning fills only the recipient.');
  start.type=stop.type='button';start.setAttribute('id',target+'-send-camera-start');stop.setAttribute('id',target+'-send-camera-stop');
  video.hidden=true;video.muted=true;video.playsInline=true;video.setAttribute('aria-label',target.toUpperCase()+' QR');parent.append(start,stop,video,hint);
  const view=doc.defaultView,context=()=>({...getContext(),focused:doc.hasFocus?.()===true&&doc.visibilityState==='visible'});
  const message=key=>report(key,{family:target==='bitcoin'?'BTC':target.toUpperCase()});
  const controller=createRecipientCameraUI({target,getContext:context,begin:()=>api.beginRecipientCamera(),end:id=>api.endRecipientCamera(id),
    openStream:()=>view.navigator.mediaDevices.getUserMedia({video:{width:{ideal:720},height:{ideal:720}},audio:false}),
    attach:async stream=>{video.srcObject=stream;video.hidden=false;await video.play()},
    detach:()=>{video.pause();video.srcObject=null;video.hidden=true;canvas.width=canvas.height=1},
    capture:()=>captureRecipientFrame(video,canvas),decode,apply,report:message,
    aimMessage:'Point the camera at a {family} receiving code. Verify the selected network.',
    unavailableMessage:'Camera unavailable. Use a QR image or enter the address.'});
  function update(){const c=context();start.disabled=!c.open||c.locked||!c.focused||!c.account||typeof api.paymentQR!=='function'||typeof api.beginRecipientCamera!=='function'||typeof api.endRecipientCamera!=='function'||typeof view?.navigator?.mediaDevices?.getUserMedia!=='function';stop.disabled=start.disabled;if(start.disabled)controller.stop()}
  start.addEventListener('click',()=>{update();if(start.disabled)return;onStart();return controller.start()});
  stop.addEventListener('click',()=>{controller.stop();message('Camera stopped.')});
  view?.addEventListener?.('blur',controller.stop);view?.addEventListener?.('pagehide',controller.stop);
  doc.addEventListener?.('visibilitychange',()=>{if(doc.visibilityState!=='visible')controller.stop()});
  update();return Object.freeze({stop:controller.stop,update});
}
