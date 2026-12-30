// Internal framing only. The caller must retain the authenticated peer.
import {createHash} from 'node:crypto';
import {finished} from 'node:stream/promises';

const fail=()=>{throw Error('Unconfirmed E11 reservation')};
export function captureSelection(selection){
 const {requestId:id,requestIdSHA256:req,reviewSHA256:review}=selection;
 if(typeof id!=='string'||!id.isWellFormed()||Buffer.byteLength(id)>256||
    !id||id.trim()!==id||/[\x00-\x20\x7f]/.test(id)||
    req!==createHash('sha256').update(id).digest('hex')||
    typeof review!=='string'||!/^[a-f0-9]{64}$/.test(review)||/^0+$/.test(review))fail();
 return Object.freeze({requestId:id,requestIdSHA256:req,reviewSHA256:review});
}

export async function exchange(socket,selection,check,signal){
 const {requestIdSHA256:req,reviewSHA256:review}=selection;
 const frame=Buffer.concat([Buffer.from('E11READ2'),Buffer.from(req,'hex'),Buffer.from(review,'hex')]);
 const abort=()=>socket.destroy();
 signal.throwIfAborted();
 signal.addEventListener('abort',abort,{once:true});
 const ended=finished(socket,{readable:true,writable:false,cleanup:true});
 ended.catch(()=>{});
 try{
  await check();
  signal.throwIfAborted();
  socket.write(frame);
  let line=Buffer.alloc(0),result,ack=false;
  for await(const chunk of socket.iterator({destroyOnReturn:false})){
   signal.throwIfAborted();
   if(result){
    if(ack||chunk.length!==1||chunk[0]!==6)fail();
    ack=true;
    continue;
   }
   if(!Buffer.isBuffer(chunk)||line.length+chunk.length>4096)fail();
   line=Buffer.concat([line,chunk]);
   if(!line.includes(10))continue;
   const {recovery}=JSON.parse(line.toString('utf8'));
   if(!['unknown','unavailable','reservedUnknown','registrationObserved'].includes(recovery))fail();
   result=Object.freeze({...selection,recovery});
   const canonical=JSON.stringify(result).replace(/[<>&\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
   if(!line.equals(Buffer.from(canonical+'\n')))fail();
   await check();
   signal.throwIfAborted();
   if(socket.readableLength||socket.readableEnded)fail();
   socket.write(Buffer.from([6]));
  }
  await ended;
  signal.throwIfAborted();
  if(!ack)fail();
  return result;
 }finally{
  signal.removeEventListener('abort',abort);
  socket.destroy();
 }
}
