// In-process, read-only input for the issuer. The receiving service and
// the issuer retain separate identities. This module never opens an issuer.
import {lstatSync,realpathSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {types} from 'node:util';
import {check,file,sha,verifiedWalletReview} from '../../commissioning/stage.mjs';
import {reader,slots} from '../installer-1219/graph.mjs';
import {holdPacketDATA,maxBytes,pin,transferCodec} from './data.mjs';

const tuple=['path','device','inode','uid','gid','mode','bytes','sha256'];
const selected=['operationId','applicationReference','reviewReference','planSHA256'];
function fields(object,keys){
  check(object&&!types.isProxy(object)&&Object.getPrototypeOf(object)===Object.prototype,'TRANSFER_INPUT');
  const values=Object.getOwnPropertyDescriptors(object);
  check(Reflect.ownKeys(values).length===keys.length&&keys.every(k=>
    values[k]?.enumerable&&Object.hasOwn(values[k],'value')),'TRANSFER_INPUT');
  return Object.fromEntries(keys.map(k=>[k,values[k].value]));
}
function selectionData(selection){
  const item=fields(selection,['transfer',...selected]);
  const ref=fields(item.transfer,tuple);
  check(selected.every(k=>pin(item[k]))&&pin(ref.sha256)&&typeof ref.path==='string'&&
    typeof ref.device==='string'&&typeof ref.inode==='string'&&Number.isSafeInteger(ref.bytes)&&
    ref.bytes>0&&ref.bytes<=maxBytes&&ref.uid===0&&ref.gid===0&&ref.mode===0o444,'TRANSFER_SELECTION');
  return {...item,transfer:ref};
}

export function protectedOriginal(path,max){
  check(typeof path==='string'&&path===resolve(path)&&realpathSync.native(path)===path,'TRANSFER_PATH');
  const s=lstatSync(path);
  check(s.isFile()&&s.nlink===1&&s.uid===0&&s.gid===0&&(s.mode&0o7777)===0o444&&
    s.size>0&&s.size<=max,'TRANSFER_PROTECTED_ORIGINAL');
  for(let p=dirname(path);;p=dirname(p)){
    const d=lstatSync(p);
    check(d.isDirectory()&&d.uid===0&&!(d.mode&0o022),'TRANSFER_PROTECTED_DIRECTORY');
    if(p==='/')break;
  }
}

export async function loadTransferCodecs(receivingRoot){
  check(sha(file(process.execPath))===slots.node,'TRANSFER_RUNTIME');
  reader(receivingRoot);
  const c=await verifiedWalletReview(receivingRoot);
  const load=name=>import(pathToFileURL(join(receivingRoot,'apps/wallet-desktop',name)));
  const bridge=await load('scripts/auth-service/client-intake/issuer-1219/bridge.mjs');
  const {parseWalletApplication}=await load('src/wallet-client-application.mjs');
  const files=await c.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  return {c,files,codec:transferCodec(c,bridge,parseWalletApplication)};
}

export async function prepareCurrentTransferReader(receivingRoot){
  const {c,files,codec}=await loadTransferCodecs(receivingRoot);
  // Only the retained startup selection supplies these five inputs. The
  // service must additionally hold its own approved selection through use.
  function hold(selection){
    const item=selectionData(selection),expected=c.canonical(item),original=selection.transfer;
    protectedOriginal(item.transfer.path,maxBytes);
    const h=files.holdFile(item.transfer,{publicOriginal:true,max:maxBytes});
    const {current,close,packetDATA}=holdPacketDATA(h,()=>{
      check(c.canonical(selectionData(selection))===expected&&selection.transfer===original,
        'TRANSFER_SELECTION_CHANGED');
      protectedOriginal(item.transfer.path,maxBytes);
    },codec,item);
    function linkDATA(requestDigest,sessionBinding){
      current();
      check(pin(requestDigest)&&pin(sessionBinding),'TRANSFER_SESSION_REFERENCE');
      // The same issuer must still compare the complete original session,
      // registration, application and request. This is not a current result.
      return Object.freeze({applicationReference:item.applicationReference,reviewReference:item.reviewReference,
        packet:packetDATA(),requestDigest,sessionBinding});
    }
    return Object.freeze({current,linkDATA,close});
  }
  return Object.freeze({hold});
}
