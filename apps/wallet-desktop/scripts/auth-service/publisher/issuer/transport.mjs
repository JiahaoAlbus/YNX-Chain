import {connect} from 'node:net';
import {lstatSync} from 'node:fs';
import {dirname} from 'node:path';
import {check} from '../../commissioning/stage.mjs';
export const endpoint='/private/var/run/ynx-wallet-publisher/ed25519.sock';

export function assertOwner(){
  for(let p=dirname(endpoint);;p=dirname(p)){
    const s=lstatSync(p);
    check(s.isDirectory()&&s.uid===0&&!(s.mode&0o022),'ISSUER_DEVICE_PARENT');
    if(p==='/')break;
  }
}
function socketIdentity(){
  assertOwner();
  const s=lstatSync(endpoint,{bigint:true});
  check(s.isSocket()&&s.uid===0n&&(s.mode&0o7777n)===0o660n,'ISSUER_DEVICE_PERMISSIONS');
  return [s.dev,s.ino,s.gid,s.ctimeNs].join(':');
}
// One bounded newline-terminated canonical object per socket in each direction.
export function readFrame(ctx,socket){
  return new Promise((resolve,reject)=>{
    let raw=Buffer.alloc(0),done=false;
    function fail(e){if(!done){done=true;reject(e);}socket.destroy();}
    socket.once('error',fail);
    socket.once('close',()=>fail(Object.assign(Error(),{code:'ISSUER_DEVICE_CLOSED'})));
    socket.on('data',b=>{
      if(done||raw.length+b.length>32768)return fail(Object.assign(Error(),{code:'ISSUER_FRAME'}));
      raw=Buffer.concat([raw,b]);
      if(!raw.includes(10))return;
      try{
        check(raw.indexOf(10)===raw.length-1,'ISSUER_FRAME');
        const result=ctx.parse(raw.subarray(0,-1));done=true;resolve(result);
      }catch(e){fail(e);}
    });
  });
}
export async function exchange(ctx,before){
  const expected=socketIdentity();
  const socket=connect(endpoint);
  const timeout=setTimeout(()=>socket.destroy(Object.assign(Error(),{code:'ISSUER_DEVICE_TIMEOUT'})),5000);
  try{
    await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('error',reject);});
    check(socketIdentity()===expected,'ISSUER_DEVICE_CHANGED');
    const command=before();
    const response=readFrame(ctx,socket);
    socket.write(ctx.canonical(command)+'\n');
    const result=await response;
    check(socketIdentity()===expected,'ISSUER_DEVICE_CHANGED');
    return result;
  }finally{clearTimeout(timeout);socket.destroy();}
}
