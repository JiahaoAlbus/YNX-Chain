// One-shot offline intake-side bridge. No network, grant, key access, or wallet callback.
// Operator inputs are independently pinned. stdout contains only digests and status.
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {lstatSync,realpathSync,mkdirSync,writeFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {check,verifiedWalletReview,file,sha} from '../../commissioning/stage.mjs';

const stage=resolve(dirname(fileURLToPath(import.meta.url)),'../../../../../..');
const id=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)&&!/^0+$/.test(x);
function protectedPath(path,max,isPacket=false){
 check(resolve(path)===path&&realpathSync(path)===path,'INTAKE_PATH');
 const st=lstatSync(path);
 check(st.isFile()&&st.nlink===1&&st.size>0&&st.size<=max&&
  (isPacket?st.uid===process.getuid()&&(st.mode&0o7777)===0o600:
   st.uid===0&&st.gid===0&&(st.mode&0o7777)===0o444),'INTAKE_PERMISSIONS');
 for(let p=dirname(path);;p=dirname(p)){
  const parent=lstatSync(p);
  check(parent.isDirectory()&&(parent.uid===0||isPacket&&parent.uid===process.getuid())&&
    !(parent.mode&0o022),'INTAKE_ANCESTOR');
  if(p==='/')break;
 }
}
function publish(c,out,bundle,verify){
 check(resolve(out)===out&&realpathSync(dirname(out))===dirname(out),'INTAKE_OUTPUT');
 const st=lstatSync(dirname(out));
 check(st.isDirectory()&&st.uid===process.getuid()&&(st.mode&0o7777)===0o700,'INTAKE_OUTPUT');
 verify();
 mkdirSync(out,{mode:0o700});
 const hashes={};
 const write=(name,bytes)=>{
  const dest=join(out,name);
  writeFileSync(dest,bytes,{mode:0o600,flag:'wx',flush:true});
  hashes[name]=sha(bytes);
  check(sha(file(dest))===hashes[name],'INTAKE_OUTPUT_CHANGED');
 };
 if(bundle.message){
  write('request.bytes',bundle.message);
  write('unsigned-review.json',c.canonical(bundle.review));
 }else write('scope.json',c.canonical(bundle.scope));
 verify();
 write('HANDOFF.json',c.canonical({...bundle.summary,hashes}));
 return hashes['HANDOFF.json'];
}
export async function host(args){
 check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()>0&&
  process.getuid()===process.geteuid()&&process.getgid()===process.getegid()&&process.umask()===0o077,
  'INTAKE_HOST_PLATFORM');
 const [mode,pin,...values]=args;
 check(['verify','check','scope','prepare','recover','listen'].includes(mode)&&id(pin),'INTAKE_HOST_USAGE');
 const raw=file(join(stage,'INTAKE-HOST.json'));
 check(sha(raw)===pin,'INTAKE_HOST_PIN');
 const c=await verifiedWalletReview(stage);
 const manifest=JSON.parse(raw),desktop=join(stage,'apps/wallet-desktop');
 const verify=()=>{
  check(c.canonical(c.inputs)===c.canonical(manifest.inputs)&&
    sha(file(join(stage,'INTAKE-HOST.json')))===pin&&
    realpathSync(join(desktop,'node_modules/@ynx-chain/wallet-auth'))===c.sdk&&
    fileURLToPath(import.meta.resolve('@ynx-chain/wallet-auth'))===join(c.sdk,'src/index.js'),
    'INTAKE_HOST_RESOLUTION');
  for(const [name,expected] of Object.entries(manifest.files)){
   const path=join(desktop,name);
   check(path.startsWith(desktop+'/')&&sha(file(path))===expected,'INTAKE_HOST_SOURCE');
  }
 };
 verify();
 const {readIntakeOriginal,openIntake}=await import('../receive.mjs');
 const {limits,originalDATA,scopeDATA,issuerDATA}=await import('./bridge.mjs');
 const {installedClientRegistry}=await import('../../../../src/wallet-client-application.mjs');
 installedClientRegistry();
 if(mode==='verify'){
  check(values.length===0,'INTAKE_HOST_USAGE');
  return {...limits,state:'verified-private-reader',sdk:c.inputs.stamp.digest,manifestSHA256:pin};
 }
 const {protectedIntakeEndpoint}=await import('../../../../src/wallet-client-ledger.mjs');
 const base=dirname(protectedIntakeEndpoint);
 const ready=()=>{
  for(let p=base;;p=dirname(p)){
   const entry=lstatSync(p,{throwIfNoEntry:false});
   check(entry,'INTAKE_SUPERVISOR_NOT_INSTALLED');
   check(entry.isDirectory()&&entry.uid===0&&!(entry.mode&0o022),'INTAKE_PARENT');
   if(p==='/')break;
  }
  for(const name of ['records','records/received-v1']){
   const r=lstatSync(join(base,name),{throwIfNoEntry:false});
   check(r,'INTAKE_HISTORY_UNKNOWN');
   check(r.isDirectory()&&r.uid===process.getuid()&&(r.mode&0o7777)===0o700,'INTAKE_ACCOUNT');
  }
 };
 const late=()=>{
  check(stage===join(base,'reader')&&process.execPath===join(base,'node')&&
   sha(file(process.execPath))==='af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd',
   'INTAKE_RELEASE_LOCATION');
 };
 ready();late();
 if(mode==='listen'){
  check(values.length===0,'INTAKE_HOST_USAGE');
  const server=await openIntake('service').listen();
  process.once('SIGTERM',()=>server.close());
  process.once('SIGINT',()=>server.close());
  return {...limits,state:'intake-listening'};
 }
 const {ref,holdFile}=await c.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
 const handles=[];
 const hold=(pin,max,packet=false)=>{
  protectedPath(pin.path,max,packet);
  const h=holdFile(pin,{publicOriginal:!packet,max});
  handles.push(h);
  return h.bytes;
 };
 const read=(pin,max)=>{
  const bytes=hold(pin,max),original=c.canonical(JSON.parse(bytes));
  check(Buffer.from(original).equals(bytes),'INTAKE_ORIGINAL_ENCODING');
  return original;
 };
 try{
  const [packetPath,path,digest,out]=values;
  check(values.length===(mode==='recover'?3:4),'INTAKE_HOST_USAGE');
  let plan;
  if(mode==='check'){
   plan={reference:{operationId:path,digest,packetSHA256:out}};
  }else{
   check(id(digest),'INTAKE_DECISION_PIN');
   protectedPath(path,1048576);
   const operator=ref(path);
   check(operator.sha256===digest,'INTAKE_DECISION_PIN');
   plan=JSON.parse(read(operator,1048576));
   c.exact(plan,['version','mode','reference','intakeUid',
    ...(mode==='scope'?['kind','terms']:['selection']),...(mode==='recover'?['profile']:[])]);
   check(plan.version==='YNX-WALLET-INTAKE-LINK/v1'&&plan.intakeUid===process.getuid()&&plan.mode===mode,
    'INTAKE_OPERATOR');
  }
  const {reference}=plan;
  check(id(reference.operationId)&&id(reference.digest)&&id(reference.packetSHA256),'INTAKE_REFERENCE');
  const inbox=()=>readIntakeOriginal('service',undefined,reference.operationId);
  const row=inbox();
  check(row,'INTAKE_ORIGINAL_UNAVAILABLE');
  protectedPath(packetPath,32768,true);
  const packet=hold(ref(packetPath),32768,true);
  const intake=originalDATA(c,row,packet,reference);
  const first=Date.now(),clock=performance.now();
  const checkCurrent=()=>{
   verify();ready();
   for(const h of handles)h.current();
   check(inbox()?.original===row.original,'INTAKE_ORIGINAL_CHANGED');
   const now=Date.now();
   check(now>=first&&Math.abs((now-first)-(performance.now()-clock))<1000,'INTAKE_CLOCK');
   return now;
  };
  const summary={...limits,reference:sha(c.canonical(reference)),binding:intake.binding,device:intake.device,
    sdk:c.inputs.stamp.digest,manifestSHA256:pin};
  if(mode==='check'){
   checkCurrent();
   return {...summary,state:'matched-original',queryOnly:true};
  }
  summary.operatorSHA256=digest;
  let bundle,expiry;
  if(mode==='scope'){
   const scope=await scopeDATA(c,intake,plan.kind,plan.terms,first);
   expiry=plan.terms.expiresAtMs;
   bundle={scope,summary:{...summary,state:'unsigned-scope',purpose:scope.purpose,expiry}};
  }else{
   const selected=JSON.parse(read(plan.selection,1048576));
   c.exact(selected,['version','mode','sdkDigest','request']);
   check(selected.version===1&&selected.sdkDigest===c.inputs.stamp.digest&&selected.mode==='issuer-request',
    'INTAKE_ISSUER_SELECTION');
   const profile=mode==='recover'?read(plan.profile,393216):null;
   const result=await issuerDATA(c,read,intake,selected.request,profile,first);
   summary.selectionSHA256=plan.selection.sha256;
   if(mode==='recover'){
    checkCurrent();
    return {...summary,...result};
   }
   const body=JSON.parse(read(selected.request.action.body,65536));
   expiry=Math.min(selected.request.registrationWindow.expiresAtMs,body.expiresAtMs);
   bundle={message:result.message,review:result.review,
    summary:{...summary,state:result.state,purpose:result.purpose,expiry}};
  }
  const valid=()=>check(checkCurrent()<expiry,'INTAKE_WINDOW_EXPIRED');
  const handoffSHA256=publish(c,out,bundle,valid);
  valid();
  return {...bundle.summary,handoffSHA256};
 }finally{
  let error;
  for(const h of handles.reverse())try{h.close();}catch(e){error??=e;}
  if(error)throw error;
 }
}
if(import.meta.main)try{
 console.log(JSON.stringify(await host(process.argv.slice(2))));
}catch(e){
 const error=/^[A-Z0-9_]{2,96}$/.test(e?.code)?e.code:'INTAKE_ORIGINAL_NOT_VERIFIED';
 console.error(JSON.stringify({error,state:'UNKNOWN',current:false,authorized:false,maySign:false}));
 process.exitCode=2;
}
