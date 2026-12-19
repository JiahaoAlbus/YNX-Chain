// The installation owner chooses this row. Only an already-verified issuer
// registration can name it. There is no lookup by caller path, owner address,
// query string or "latest" record.
import {join} from 'node:path';
import {immutable} from './protection.mjs';
import {check} from '../../commissioning/stage.mjs';
import {root} from '../installer-1219/graph.mjs';
import {pin} from '../transfer-current-1219/data.mjs';
import {protectedOriginal} from '../transfer-current-1219/reader.mjs';

export const directory=join(root,'Client Current');
export const format='YNX-WALLET-CURRENT-ORIGINAL/1';
const max=4096,refs=['operationId','applicationReference','reviewReference','planSHA256'];

export function locations(digest){
  check(pin(digest),'WALLET_LINK_REGISTRATION');
  return {index:join(directory,digest+'.json'),transfer:join(directory,digest+'.data')};
}

// These bytes are a selector, not an approval. Validation of both original
// references, actual packet and owner-bound session is still mandatory.
export function decode(bytes,registrationDigest,files){
  const {transfer}=locations(registrationDigest);
  check(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=max,'WALLET_LINK_SIZE');
  const row=JSON.parse(bytes.toString('utf8'));
  files.exact(row,['format','registrationDigest','selection']);
  check(Buffer.from(files.canonical(row)).equals(bytes)&&row.format===format&&
    row.registrationDigest===registrationDigest,'WALLET_LINK_ROW');
  const s=row.selection;
  files.exact(s,[...refs,'transfer']);
  files.exact(s.transfer,['path','device','inode','uid','gid','mode','bytes','sha256']);
  check(refs.every(k=>pin(s[k]))&&s.applicationReference!==s.reviewReference&&
    s.transfer.path===transfer&&s.transfer.uid===0&&s.transfer.gid===0&&s.transfer.mode===0o444&&
    typeof s.transfer.device==='string'&&/^[1-9][0-9]*$/.test(s.transfer.device)&&
    typeof s.transfer.inode==='string'&&/^[1-9][0-9]*$/.test(s.transfer.inode)&&
    Number.isSafeInteger(s.transfer.bytes)&&s.transfer.bytes>0&&s.transfer.bytes<=65536&&
    pin(s.transfer.sha256),'WALLET_LINK_SELECTION');
  Object.freeze(s.transfer);
  return Object.freeze(s);
}

export function holdSelected(registrationDigest,files,reader){
  const {index,transfer:transferPath}=locations(registrationDigest);
  const guarded=()=>{immutable(index);immutable(transferPath);protectedOriginal(index,max)};
  // Both locations are deployment-owned. Do not use a path or hash from an
  // unprivileged request. The index descriptor only guards against replacement
  // while reading; it conveys no identity and is never used as a transfer pin.
  guarded();
  const record=files.holdFile(files.ref(index),{publicOriginal:true,max});
  let transfer,closed=false;
  const current=()=>{
    check(!closed,'WALLET_LINK_CLOSED');
    guarded();
    record.current();
    transfer.current();
  };
  function close(){
    if(closed)return;
    closed=true;
    const failures=[];
    try{transfer?.close()}catch(e){failures.push(e)}
    try{record.close()}catch(e){failures.push(e)}
    if(failures.length)throw new AggregateError(failures,'WALLET_LINK_CLOSE');
  }
  try{
    transfer=reader.hold(decode(record.bytes,registrationDigest,files));
    current();
    return Object.freeze({current,close,linkDATA(requestDigest,sessionBinding){
      current();
      return transfer.linkDATA(requestDigest,sessionBinding);
    }});
  }catch(error){
    try{close()}catch(cleanup){throw new AggregateError([error,cleanup],'WALLET_LINK_OPEN',{cause:error})}
    throw error;
  }
}
