// Pure off-host source review. No grants, no execution, no command from input.
import {join,resolve} from 'node:path';
import {bytes,exact,h,device,final,stamp} from '../pins.mjs';
const auth=resolve(import.meta.dirname,'../../../..');
const kernel='src/original-auth-source-current-v2.js';
export const source='src/original-auth-identity-source-current.js';
export const route='src/current-route.mjs';
export const packageDir='packages/wallet-auth';
export const roles=Object.freeze({
  device:Object.freeze({uid:485,purpose:device,storage:'/Library/Application Support/YNX Wallet QA/DeviceCustody/current',
    host:'b871d5fdaee141410b203f79f48a0eb7139cebd4940d318fbe5356c979f175e2',
    graph:'ed7c601f3b5674219f1ef1b466e5d01523764baa2ab3a75a31a7b1768b4b0844'}),
  final:Object.freeze({uid:483,purpose:final,storage:'/Library/Application Support/YNX Wallet QA/ServiceCustody/current',
    host:'9122184c458966da788794b6590503c4794c4ced05ccaa1b8447c5da872a1147',
    graph:'5d65f82e6f17dadd58d2ff36b8ebe41d23ae0865929941c80ec12a6475c988c9'})
});
export function one(raw,from,to){
  const parts=raw.split(from);
  exact(parts.length===2,'CURRENT_LAUNCH_SHAPE');
  return parts.join(to);
}
export function checkBase(root,role){
  exact(Object.hasOwn(roles,role),'CURRENT_LAUNCH_ROLE');
  const version=roles[role],base=join(root,role),release=join(base,'release');
  const receipt=JSON.parse(bytes(join(root,'UNREGISTERED.json'),'a5336c17f51039311c4601c28afd95c1f6e1b371bdb000acdefa525d252ea2e0'));
  const host=bytes(join(base,'host.mjs'),version.host).toString();
  const graph=stamp(release);
  exact(receipt[role].purpose===version.purpose&&receipt[role].release.sha256===version.graph&&
    graph.files===10435&&graph.sha256===version.graph&&!receipt.activated&&!receipt.issued,'CURRENT_LAUNCH_BASE');
  return {role,version,release,host,sdk:join(release,packageDir)};
}
export function routeSource(base,firstFinal){
  const original=bytes(join(base.sdk,route)).toString();
  if(!firstFinal)return original;
  exact(base.role==='final','CURRENT_FIRST_FINAL_ONLY');
  const body=bytes(join(import.meta.dirname,'final-only.mjs')).toString();
  const fixed=one(original,"  const {bindCurrentRoutesDATA}=await import('./wallet-reviewed-live.mjs');",'  const bindCurrentRoutesDATA=bindFirstFinalDATA;');
  return fixed+'\n'+body;
}
export function roleHost(base,mode){
  exact(['transition','serve','lookup'].includes(mode),'CURRENT_LAUNCH_MODE');
  const {host,version}=base;
  const prefix=one(host,'  api.preflightCustody(',`  check(role==='current'&&config.action==='use-sealed-pair'&&config.serviceUid===${version.uid}&&config.serviceGid===${version.uid});
  api.preflightCustody(`);
  if(mode==='serve')return prefix;
  const begin=prefix.indexOf("    if(role==='current'){\n      // No generic gateway");
  const end=prefix.indexOf("  }finally{if(role!=='current')retained.close();}");
  exact(begin>0&&end>begin,'CURRENT_LAUNCH_HOST');
  return prefix.slice(0,begin)+"    await load('scripts/ynx-auth-source-"+mode+".mjs');\n"+
    "  }finally{retained.close();}"+prefix.slice(end+"  }finally{if(role!=='current')retained.close();}".length);
}
function input(base){
  return bytes(join(base.sdk,kernel),'bcdd1f355b984334bb9551edd2f06b84a55495aff283704229daea3da7d59e93').toString();
}
export async function transitionFiles(c,base,pin){
  bytes(join(auth,'commissioning/transition.mjs'),'5c9b1f737b429f1d2669f00dcef8d22dcbf2f78524de3489091a483ac928de47');
  const {renderTransition}=await import('../../../../commissioning/transition.mjs');
  const original=input(base);
  const [k,cmd]=renderTransition(c,(_,rel,edits)=>{
    exact(rel===kernel,'CURRENT_LAUNCH_KERNEL');
    return {rel,text:edits.reduce((s,[a,b])=>one(s,a,b),original)};
  },pin);
  // A current issuer must NEVER sign another transition from a generic call.
  k.text=one(k.text,'async transition(profileDigest,state,reviewed=null){',
    "async transition(profileDigest,state,reviewed=null){\n   if(!reviewed)fail('AUTH_ADMIN_REQUIRED');");
  // Use the SDK's original operation journal and predecessor checks. Preserve
  // errors during drain, including an asynchronous close failure.
  cmd.text=one(cmd.text,'try{action();}', 'try{await action();}');
  cmd.text=one(cmd.text,"process.stdout.write(result+'\\n');",
    "process.stdout.write(result);");
  cmd.text=one(cmd.text,' result=receipt.currentRaw;', ' result=terminal;');
  return {[k.rel]:k.text,[cmd.rel]:cmd.text};
}
export function coldFiles(base,selected,record){
  exact(record&&/^[a-f0-9]{64}$/.test(record.profileDigest)&&/^[a-f0-9]{64}$/.test(record.recordDigest)&&
    !/^0+$/.test(record.recordDigest)&&Number.isSafeInteger(record.sequence)&&record.sequence>=0,'CURRENT_ORIGINAL_REQUIRED');
  // A missing, old, deactivated or uncertain terminal can never activate a
  // daemon. Verify the original signed ledger in the original Native owner.
  let text=one(input(base),'   this.#initialized=true;',`   const committed=this.#rows.get('${record.profileDigest}');
   if(this.#rows.size!==1||!committed||committed.status!=='active'||committed.sequence!==${record.sequence}||
      committed.recordDigest!=='${record.recordDigest}')fail('AUTH_SOURCE_V2_CURRENT_ORIGINAL_REQUIRED');
   this.#initialized=true;`);
  text=one(text,'async transition(profileDigest,state){',
    "async transition(profileDigest,state){fail('AUTH_SOURCE_V2_READ_ONLY_DAEMON');");
  // Only existing read-only Native dirfd. No creation, re-issue or repair.
  selected=one(selected,'entry,(path,digest)=>publicFile(path,digest,393216));',
    'entry,(path,digest)=>publicFile(path,digest,393216),true);');
  return {[kernel]:text,[source]:selected};
}

// A dedicated offline readback. The kernel first loads and verifies the
// signed Native history using the original four-role observations. Do not
// sign a fresh proof or grant even if the exact original is found.
export function lookupFiles(c,base,selected,pin){
  selected=one(selected,'entry,(path,digest)=>publicFile(path,digest,393216));',
    'entry,(path,digest)=>publicFile(path,digest,393216),true);');
  let text=one(input(base),' #signed(body,v,views){',
    " #signed(body,v,views){fail('AUTH_ADMIN_READBACK_ONLY');");
  text=one(text,' async transition(profileDigest,state){',`
 adminOriginalDATA(change){
   this.#alive();
   const {sequence,profileDigest,previousDigest,status,floor,head,sourceId}=change;
   const row=this.#rows.get(profileDigest);
   if(!this.#initialized||this.#entered||!row||this.#rows.size!==1||row.sequence!==sequence||
      row.sourceId!==sourceId||row.status!==status||row.floor!==floor||row.head!==head)
      fail('AUTH_ADMIN_ORIGINAL_UNRESOLVED');
   const key=sha(canonical({profileDigest,sequence}));
   const raw=this.#io.read(this.#loan,key+'.entered'),event=parsed(raw);
   if(sha(raw)!==row.recordDigest||event.previousDigest!==previousDigest||
     this.#io.read(this.#loan,key+'.terminal')!==canonical({version:2,eventDigest:row.recordDigest}))
     fail('AUTH_ADMIN_HISTORY_CHANGED');
   this.#alive();assertRoleCurrent();
   return row.recordDigest;
 }
 async transition(profileDigest,state){fail('AUTH_ADMIN_READBACK_ONLY');`);
  const script=`// Fixed administrative record only. No arguments and no write method.
import {createRequire} from 'node:module';
import {dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {holdFile,canonical} from './runtime-image-commissioning/protected-inputs.mjs';
import {loadOriginalAuthSourceCurrentService,assertOriginalAuthSourceCurrentService} from '../src/original-auth-identity-source-current.js';
import {assertRoleCurrent} from '../src/sealed-release.mjs';
const pin=${c.canonical(pin)};
if(process.argv.length!==2)throw Error('AUTH_ADMIN_SELECTION_FORBIDDEN');
const io=createRequire(import.meta.url)(fileURLToPath(new URL('../../../apps/wallet-desktop/native/original-source-current-dirfd.node',import.meta.url)));
const held=holdFile(pin,{publicOriginal:true,max:8192});
let loan,service,failed=false,result;
try{
 const change=JSON.parse(held.bytes),{sequence,profileDigest,previousDigest,journalPath}=change,marker=pin.sha256;
 loan=io.openV2Existing(dirname(journalPath),basename(journalPath));
 const current=()=>{
   held.current();assertRoleCurrent();
   if(io.ready(loan)!==undefined||canonical(io.list(loan).sort())!==canonical([marker+'.entered',marker+'.terminal'])||
      io.read(loan,marker+'.entered')!==canonical({version:1,marker,sequence,profileDigest,previousDigest}))
      throw Error('AUTH_ADMIN_PREVIOUS_ATTEMPT_UNKNOWN');
 };
 current();
 const obtained=await loadOriginalAuthSourceCurrentService();
 service=obtained?.partial??obtained;
 if(obtained?.partial)throw obtained.error;
 assertOriginalAuthSourceCurrentService(service);
 current();
 const terminal={version:1,marker,sequence,recordDigest:service.adminOriginalDATA(change)};
 if(io.read(loan,marker+'.terminal')!==canonical(terminal))throw Error('AUTH_ADMIN_UNCERTAIN');
 current();result=canonical(terminal);
}catch{failed=true;}
finally{
 for(const action of [()=>service?.retire(),()=>service?.join(),()=>service?.close(),()=>{if(loan)io.close(loan);},()=>held.close()]){
   try{await action();}catch{failed=true;}
 }
}
if(failed)throw Error('AUTH_ADMIN_UNKNOWN');
process.stdout.write(result);`;
  return {[kernel]:text,[source]:selected,'scripts/ynx-auth-source-lookup.mjs':script};
}
