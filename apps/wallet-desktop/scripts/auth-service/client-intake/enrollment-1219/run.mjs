// Independent operator command. No configuration or network via the participant,
// no SDK writes, no key inputs, no registration, no approval or current selection.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {pathToFileURL} from 'node:url';
import {check,sha,file,verifiedWalletReview} from '../../commissioning/stage.mjs';
import {service,pin} from '../installer-1219/graph.mjs';
import {inspect,identityOf} from '../installer-1219/inspect.mjs';
import {liveStamp} from '../activation-1219/process.mjs';
import {digest,liveWindow,requestDATA} from './request.mjs';

const reader=join(service,'reader');
const receiver=join(reader,'apps/wallet-desktop/scripts/auth-service/client-intake');
const stat=p=>fs.lstatSync(p,{bigint:true});
const dirId=p=>identityOf(stat(p)).join(':');
function protectedItem(path,max,personal=false){
 const s=stat(path),uid=BigInt(process.getuid());
 check(resolve(path)===path&&fs.realpathSync.native(path)===path&&s.isFile()&&s.nlink===1n&&
  s.size>0n&&s.size<=BigInt(max)&&(personal?s.uid===uid&&(s.mode&0o7777n)===0o600n:
   s.uid===0n&&s.gid===0n&&(s.mode&0o7777n)===0o444n),'ENROLL_PROTECTED_FILE');
 for(let p=dirname(path);;p=dirname(p)){
  const x=stat(p);
  check(x.isDirectory()&&(x.uid===0n||personal&&x.uid===uid)&&!(x.mode&0o022n),'ENROLL_PROTECTED_PARENT');
  if(p==='/')break;
 }
}
export function publish(c,result,out,confirm){
 check(result.state==='unsigned-enrollment-request'&&result.authorized===false&&result.maySign===false,
  'ENROLL_REQUEST_ONLY');
 const parent=dirname(out),s=stat(parent),tag=dirId(parent),uid=BigInt(process.getuid());
 check(uid>0n&&resolve(out)===out&&fs.realpathSync.native(parent)===parent&&s.uid===uid&&
   (s.mode&0o7777n)===0o700n&&s.isDirectory()&&out!==service&&!out.startsWith(service+'/'),
    'ENROLL_INDEPENDENT_OUTPUT');
 confirm();
 fs.mkdirSync(out,{mode:0o700});
 const dst=dirId(out),hashes={};
 function unchanged(){
   check(fs.realpathSync.native(out)===out&&dirId(out)===dst&&dirId(parent)===tag,'ENROLL_OUTPUT_REPLACED');
   confirm();
 }
 function write(name,data){
  unchanged();
  const p=join(out,name);
  fs.writeFileSync(p,data,{mode:0o600,flag:'wx',flush:true});
  const fd=fs.openSync(out,fs.constants.O_NOFOLLOW|fs.constants.O_DIRECTORY|fs.constants.O_RDONLY);
  try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  hashes[name]=sha(data);
  check(sha(file(p))===hashes[name],'ENROLL_OUTPUT');
 }
 const {bytes,bodyRaw,review,link,...summary}=result;
 write('request.bytes',bytes);
 write('unsigned-body.json',bodyRaw);
 write('unsigned-review.json',c.canonical(review));
 write('application-link.json',c.canonical(link));
 write('HANDOFF.json',c.canonical({...summary,hashes}));
 check(fs.readdirSync(out).length===Object.keys(hashes).length&&
   Object.keys(hashes).every(name=>sha(file(join(out,name)))===hashes[name]),'ENROLL_HANDOFF_CHANGED');
 unchanged();
 return {...summary,handoffSHA256:hashes['HANDOFF.json']};
}
export async function run(args){
 const [mode,history,packetPath,planPath,planPin,out,lookupPin]=args;
 check((mode==='request'&&args.length===6||mode==='recover'&&args.length===7&&digest(lookupPin))&&
  digest(history)&&digest(planPin)&&process.umask()===0o077,'ENROLL_USAGE');
 const expected=inspect(['reopen',history]);
 check(expected.manifest===pin&&process.execPath===join(service,'node'),'ENROLL_INSTALLED_NODE');
 const stamp=liveStamp();
 const c=await verifiedWalletReview(reader);
 const load=p=>import(pathToFileURL(join(receiver,p)));
 const bridge=await load('issuer-1219/bridge.mjs');
 const {readIntakeOriginal}=await load('receive.mjs');
 const {ref,holdFile}=await c.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
 const handles=[],selected=new Set();
 function hold(tuple,max,personal=false){
  protectedItem(tuple.path,max,personal);
  const h=holdFile(tuple,{publicOriginal:!personal,max});
  handles.push(h);
  check(!selected.has(tuple.path),'ENROLL_REPEATED_REFERENCE');
  selected.add(tuple.path);
  return h.bytes;
 }
 function read(tuple,max){
  const raw=hold(tuple,max),s=c.canonical(JSON.parse(raw));
  check(Buffer.from(s).equals(raw),'ENROLL_ENCODING');
  return s;
 }
 function root(path,pin){
  protectedItem(path,65536);
  const t=ref(path);
  check(t.sha256===pin,'ENROLL_REVIEW_PIN');
  return JSON.parse(read(t,65536));
 }
 try{
  const plan=root(planPath,planPin),op=plan.reference?.operationId;
  check(digest(op),'ENROLL_ORIGINAL');
  const receipt=()=>readIntakeOriginal('service',undefined,op);
  const received=receipt();
  check(received?.operationId===op,'ENROLL_ORIGINAL_UNKNOWN');
  protectedItem(packetPath,32768,true);
  const packet=hold(ref(packetPath),32768,true);
  const raw={root:read(plan.root,16384),registrations:{}};
  for(const name of ['root','profile','current','subject'])
   raw.registrations[name]=read(plan.registrations[name],393216);
  let original=null;
  if(mode==='recover'){
   const target=root(out,lookupPin);
   c.exact(target,['version','planSHA256','linkSHA256','enrollment']);
   check(target.version==='YNX-WALLET-INTAKE-ENROLLMENT-READ/v1'&&target.planSHA256===planPin,
     'ENROLL_OLD_OPERATION');
   original={linkSHA256:target.linkSHA256,enrollmentSHA256:target.enrollment.sha256,
    enrollmentRaw:read(target.enrollment,393216)};
  }
  const started=Date.now(),mono=performance.now();
  const recheck=()=>{
   for(const h of handles)h.current();
   check(receipt()?.original===received.original,'ENROLL_ORIGINAL_CHANGED');
   const now=Date.now();
   check(now>=started&&Math.abs((now-started)-(performance.now()-mono))<1000,'ENROLL_CLOCK');
   if(!original)liveWindow(plan,now);
  };
  const result=await requestDATA(c,bridge,received,packet,plan,raw,started,original);
  recheck();
  check(c.canonical(inspect(['reopen',history]))===c.canonical(expected)&&stamp===liveStamp(),
   'ENROLL_PROCESS_CHANGED');
  recheck();
  if(original)return result;
  const summary=publish(c,result,out,recheck);
  check(liveStamp()===stamp,'ENROLL_PROCESS_CHANGED');
  recheck();
  return summary;
 }finally{
  let failure;
  for(const h of handles.reverse())try{h.close();}catch(e){failure??=e;}
  if(failure)throw failure;
 }
}
if(import.meta.main)try{
 console.log(JSON.stringify(await run(process.argv.slice(2))));
}catch(e){
 console.error(JSON.stringify({state:'UNKNOWN',authorized:false,registered:false,approved:false,
   error:/^[A-Z_0-9]{1,96}$/.test(e?.code)?e.code:'ENROLL_ORIGINAL_UNAVAILABLE'}));
 process.exitCode=2;
}
