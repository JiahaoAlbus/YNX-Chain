// One read of the original application only. Never send the original, create
// a journal/receipt, call a signer, switch mode, or reconnect on ambiguity.
import {createConnection} from 'node:net';
import fs from 'node:fs';
import {performance} from 'node:perf_hooks';
import {basename,join} from 'node:path';
import {check,sha} from '../../commissioning/stage.mjs';
import {protectedIntakeEndpoint,readWalletJournalRecord} from '../../../../src/wallet-client-ledger.mjs';
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function applicationRef(operationId,original){
 check(digest(operationId)&&typeof original==='string'&&Buffer.byteLength(original)<=12288&&
   original.length>0&&original.isWellFormed(),'INTAKE_ORIGINAL_REQUIRED');
 const row=JSON.parse(original);
 check(row.operationId===operationId,'INTAKE_OTHER_APPLICATION');
 const record={digest:sha(original),operationId};
 return Object.freeze({...record,reference:sha(JSON.stringify(record))});
}
export function ack(v){
 return Buffer.from(JSON.stringify({digest:v.digest,operationId:v.operationId,received:true,version:1}));
}
export function localOriginal(dir,id,reference,parse){
 check(fs.realpathSync.native(dir)===dir&&basename(dir)==='wallet-client-applications-v1'&&digest(id)&&
  digest(reference),'INTAKE_RECOVERY_ARGUMENT');
 const read=kind=>readWalletJournalRecord(dir,kind,id);
 const path=join(dir,'request-'+id+'.json');
 const observed=()=>{
  const s=fs.lstatSync(path,{bigint:true});
  return [s.dev,s.ino,s.birthtimeNs,s.ctimeNs].map(String).join('/');
 };
 const before=observed(),raw=read('request');
 const row=parse(raw,'installed-application'),v=applicationRef(id,raw);
 check(before===observed()&&v.reference===reference&&row.operationId===id&&v.digest===row.digest&&
  row.original===raw&&read('sent')===row.digest,'INTAKE_SENT_ORIGINAL_REQUIRED');
 const local=read('receipt');
 check(local===null||local===ack(v).toString(),'INTAKE_RECEIPT_CHANGED');
 return Object.freeze({...v,record:sha(before),hasStoredReceipt:local!==null});
}
export function packet(v){
 check(digest(v.digest)&&digest(v.operationId)&&v.reference===sha(JSON.stringify({digest:v.digest,operationId:v.operationId})),
  'INTAKE_REQUEST_MISMATCH');
 return Buffer.from(JSON.stringify({action:'lookup',digest:v.digest,operationId:v.operationId}));
}
export async function readOnce(v,stable){
 const path=protectedIntakeEndpoint;
 // This private read-only transport serves both the installed check (fixed endpoint)
 // and isolated public protocol controls. No caller-supplied URL, port or action.
 packet(v);
 check(typeof path==='string'&&!path.includes('\0')&&Buffer.byteLength(path)<104,'INTAKE_SOCKET_LENGTH');
 stable();
 return compareReply(createConnection({path,allowHalfOpen:true}),v,stable);
}
export function compareReply(socket,v,stable){
 const request=packet(v),response=ack(v);
 const start=performance.now();
 return new Promise((resolve,reject)=>{
  let received=0,written=false,done=false;
  const finish=code=>{
   if(done)return;
   done=true;clearTimeout(timer);socket.destroy();
   if(code)reject(Object.assign(Error(code),{code}));
   else resolve({elapsedMs:Math.ceil(performance.now()-start),responseSHA256:sha(response)});
  };
  const timer=setTimeout(()=>finish('INTAKE_TIMEOUT'),4500);
  socket.once('error',()=>finish('INTAKE_UNAVAILABLE'));
  socket.once('close',()=>finish('INTAKE_INTERRUPTED'));
  socket.once('connect',()=>{
   if(done)return;
   try{
    stable();
    check(performance.now()-start<4500,'INTAKE_TIMEOUT');
    written=true;
    socket.end(request);
   }catch{finish('INTAKE_CHANGED');}
  });
  socket.on('data',chunk=>{
   if(!written||received+chunk.length>response.length||
    !response.subarray(received,received+chunk.length).equals(chunk))return finish('INTAKE_UNVERIFIED_RECEIPT');
   received+=chunk.length;
  });
  socket.once('end',()=>{
   if(done)return;
   try{
    stable();
    if(performance.now()-start>=4500)return finish('INTAKE_TIMEOUT');
    finish(!written||received!==response.length?'INTAKE_UNVERIFIED_RECEIPT':null);
   }catch{finish('INTAKE_CHANGED');}
  });
 });
}
