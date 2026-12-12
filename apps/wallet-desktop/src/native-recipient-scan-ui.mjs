import {createQRFileInput} from "./qr-file-input.mjs";
/** Desktop image import, not a camera or an authorization flow. The chooser
 * remains bound to the account/draft that opened it before decoding starts. */
export function createRecipientScanUI({document:doc,getContext,image,onChoose=()=>{},onInvalidate=()=>{},bindEntry=true,selectors={entry:'#scan-recipient',panel:'#recipient-scan-panel',file:'#recipient-qr-file'}}) {
  const entry=doc.querySelector(selectors.entry),panel=doc.querySelector(selectors.panel);
  let intent=null;
  const sameOwner=(before,after)=>before.open&&!before.locked&&Boolean(before.account)&&after.open&&!after.locked&&after.account===before.account&&after.keyRevision===before.keyRevision&&after.networkId===before.networkId&&after.configRevision===before.configRevision;
  const chooser=createQRFileInput({document:doc,selector:selectors.file,onClick:()=>{
    const before=getContext();intent=null;
    if(!before.open||before.locked||!before.account)return;
    onChoose();
    const after=getContext();
    // Reselection retires a draft just like opening the panel. Capture only
    // that draft's successor, never a different account/key/network owner.
    if(sameOwner(before,after))intent={...after};
  },onCancel:()=>{intent=null},onChange:file=>{
    const before=intent,after=getContext();intent=null;
    if(!before||!after.open||after.locked||after.account!==before.account||after.keyRevision!==before.keyRevision||after.draftRevision!==before.draftRevision||after.networkId!==before.networkId||after.configRevision!==before.configRevision)return;
    return image(file);
  }});
  function invalidate(){intent=null;chooser.invalidate();panel.hidden=true;onInvalidate()}
  const open=()=>{
    const current=getContext();
    if(!current.open||current.locked||!current.account)return;
    onChoose();
    // onChoose retires the previous draft. Capture its successor, but never
    // borrow an account/key change that happened during that retirement.
    const after=getContext();
    intent=null;chooser.invalidate();panel.hidden=true;
    if(!sameOwner(current,after))return;
    intent={...after};panel.hidden=false;chooser.focus();
  };
  if(bindEntry)entry.addEventListener("click",open);
  return Object.freeze({invalidate,open});
}
