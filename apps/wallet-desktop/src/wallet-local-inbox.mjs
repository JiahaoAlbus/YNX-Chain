import {join} from 'node:path';
import {currentDeviceLab} from './packaged-device-lab.mjs';
import {lstatSync,realpathSync} from 'node:fs';
import {intakePeer,localIntakeEndpoint} from './wallet-client-ledger.mjs';
const unavailable=()=>Object.assign(Error('WALLET_CLIENT_INTAKE_UNAVAILABLE'),{code:'WALLET_CLIENT_INTAKE_UNAVAILABLE'});

// Only the unprivileged local account build imports this controller.
// A normal, registered service socket is never started or closed here.
export function localWalletInbox({app,utilityProcess,profilePath}){
 if(process.platform!=='darwin'||process.getuid()===0||app.getPath('userData')!==profilePath)throw unavailable();
 const lab=app.isPackaged?currentDeviceLab(app):null;
 if(app.isPackaged ? !lab||lab.profile!==profilePath :
     process.env.YNX_WALLET_LOCAL_ACCOUNT_QA!=='1'||profilePath!==process.env.YNX_WALLET_PROFILE_PATH)
     throw unavailable();
 const desktop=lab?join(process.resourcesPath,'apps/wallet-desktop'):app.getAppPath();
 const file=join(desktop,'scripts/auth-service/client-intake/isolated-inbox.cjs');
 const path=localIntakeEndpoint(profilePath);
 let current=null,shut=false;
 function owns(){
   if(current?.phase!=='listening')return false;
   try{
     intakePeer(path,true);
     const s=lstatSync(path,{bigint:true}),p=current.peer;
     return s.dev===p.dev&&s.ino===p.ino&&s.birthtimeNs===p.birthtimeNs;
   }catch{return false;}
 }
 async function close(){
   const held=current;
   if(!held)return;
   if(held.phase!=='closing'){
     held.phase='closing';
     clearInterval(held.heartbeat);
     clearTimeout(held.deadline);
     held.fail(unavailable());
     try{held.child.postMessage('close');}catch{}
   }
   // Keep ownership until the real exit event. A timeout is never permission
   // to start another child or unlink a socket.
   let timer;
   try{
     const code=await Promise.race([held.done,new Promise((_,reject)=>{
       timer=setTimeout(()=>reject(unavailable()),8000);
     })]);
     if(code!==0)throw unavailable();
   }finally{clearTimeout(timer);}
 }
 async function open(guard){
   guard.assert();
   if(shut||current||lstatSync(path,{throwIfNoEntry:false})||realpathSync.native(file)!==file||!lstatSync(file).isFile())
     throw unavailable();
   const child=utilityProcess.fork(file,[profilePath],{serviceName:'YNX Wallet — local public inbox',
     cwd:desktop,stdio:'ignore',execArgv:[],
     env:{YNX_WALLET_LOCAL_ACCOUNT_QA:'1',LANG:'C',TZ:'UTC',PATH:'/usr/bin:/bin'}});
   let ready,fail,ended;
   const opening=new Promise((resolve,reject)=>{ready=resolve;fail=reject;});
   const done=new Promise(resolve=>{ended=resolve;});
   const held=current={child,fail,done,phase:'starting'};
   const stop=()=>{if(current===held)void close().catch(()=>{});};
   child.once('exit',code=>{
     clearTimeout(held.deadline);clearInterval(held.heartbeat);
     if(current===held)current=null;
     fail(unavailable());ended(code);
   });
   child.once('error',stop);
   child.on('message',msg=>{
     if(held!==current||held.phase!=='starting'||msg!=='isolated-inbox-ready'){stop();return;}
     try{
       guard.assert();intakePeer(path,true);
       held.peer=lstatSync(path,{bigint:true});
       clearTimeout(held.deadline);held.phase='listening';ready();
     }catch{stop();}
   });
   held.deadline=setTimeout(stop,9000);
   held.heartbeat=setInterval(()=>{
     try{child.postMessage('alive');}catch{stop();}
   },4000);
   try{
     await opening;
     guard.assert();if(!owns())throw unavailable();
   }catch(e){stop();throw e;}
 }
 return Object.freeze({owns,open,close,shutdown(){shut=true;return close();}});
}
