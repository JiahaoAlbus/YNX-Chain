// Loaded only inside the independently installed core admission adapter.
import {createRequire} from 'node:module';
import {Socket} from 'node:net';
import {captureSelection,exchange} from './wire.mjs';
const observe=createRequire(import.meta.url)('./e11-peer.node');
const unavailable=()=>{throw Error('Installer observation unavailable')};

export function createReservationInspector(acquireOriginalReadLease){
 if(typeof acquireOriginalReadLease!=='function')unavailable();
 const used=new WeakSet();
 return async function inspectSignerReservation(admission,selection,{signal}){
  const original=captureSelection(selection);
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(5000)]);
  deadline.throwIfAborted();
  const lease=await acquireOriginalReadLease(admission,original,{signal:deadline});
  if(!lease||used.has(lease))unavailable();
  used.add(lease);
  let socket,result;
  const failures=[];
  try{
   socket=lease.socket;
   const {auditSHA256,cdhash}=lease.installer;
   if(!(socket instanceof Socket)||socket.destroyed||socket.connecting||socket.readableFlowing===true||
      socket.readableEncoding||socket.bytesRead||socket.bytesWritten||
      typeof auditSHA256!=='string'||!/^[a-f0-9]{64}$/.test(auditSHA256)||/^0+$/.test(auditSHA256)||
      typeof cdhash!=='string'||!/^[a-f0-9]{40}$/.test(cdhash)||/^0+$/.test(cdhash))unavailable();
   const expected=Buffer.from('00000000'+cdhash+auditSHA256,'hex');
   const handle=socket._handle,fd=handle?.fd;
   const current=async()=>{
    deadline.throwIfAborted();
    if(await lease.assertCurrent({signal:deadline})!==true)unavailable();
    deadline.throwIfAborted();
   };
   result=await exchange(socket,original,async()=>{
    await current();
    if(socket.destroyed||!Number.isInteger(fd)||fd<0||socket._handle!==handle||handle.fd!==fd||
       !observe(fd).equals(expected))unavailable();
   },deadline);
   await current();
  }catch(error){failures.push(error)}
  try{socket?.destroy()}catch(error){failures.push(error)}
  try{await lease.release()}catch(error){failures.push(error)}
  if(failures.length===1)throw failures[0];
  if(failures.length)throw new AggregateError(failures,'E11 inspection and cleanup failed');
  deadline.throwIfAborted();
  return result;
 };
}
