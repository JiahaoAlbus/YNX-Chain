// An administrative transition can select the original profile once. It cannot
// turn a previously terminal or uncertain operation into an active profile.
import {check} from './stage.mjs';
import {isAbsolute,normalize} from 'node:path';
export function reviewTransition(v,source,now){
  const keys=['version','sourceId','profileDigest','status','sequence','floor','head','previousDigest','issuedAtMs','expiresAtMs','journalPath'];
  check(v&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))&&v.version===1&&
    typeof v.journalPath==='string'&&isAbsolute(v.journalPath)&&v.journalPath!=='/'&&
    v.journalPath===normalize(v.journalPath)&&!v.journalPath.includes('\0'),'TRANSITION_SCHEMA');
  const p=source.profiles.find(p=>p.profileDigest===v.profileDigest);
  check(p&&v.sourceId===source.sourceId&&v.head===p.head,'TRANSITION_PROFILE');
  check(Number.isSafeInteger(v.issuedAtMs)&&Number.isSafeInteger(v.expiresAtMs)&&v.issuedAtMs>=0&&v.issuedAtMs<=now&&
    now<v.expiresAtMs&&v.expiresAtMs<=p.expiresAtMs&&v.expiresAtMs-v.issuedAtMs<=86400000,'TRANSITION_WINDOW');
  check(Number.isSafeInteger(v.sequence)&&Number.isSafeInteger(v.floor)&&v.floor>=p.minimumFloor&&v.floor<=v.sequence&&
    (v.status==='active'?v.previousDigest===''&&v.sequence===p.minimumSequence:
      ['revoked','retired'].includes(v.status)&&typeof v.previousDigest==='string'&&/^[a-f0-9]{64}$/.test(v.previousDigest)&&
      v.sequence>p.minimumSequence),'TRANSITION_HISTORY');
}
export function renderTransition(ctx,candidate,pin){
  const kernel=candidate(ctx,'src/original-auth-source-current-v2.js',[
    ['async transition(profileDigest,state){','async transition(profileDigest,state,reviewed=null){'],
    ['   const body=this.#body(p,profileDigest,{...state,sequence}',`   // One existing exclusive journal owner, after the last asynchronous read.
   if(reviewed!==null){
     if(reviewed.sequence!==sequence||(old?.recordDigest??'')!==reviewed.previousDigest||
       (state.status==='active'?!!old:old?.status!=='active'))fail('AUTH_ADMIN_PREDECESSOR_CHANGED');
     if(old){
       const previous=sha(canonical({profileDigest,sequence:old.sequence}));
       if(sha(this.#io.read(this.#loan,previous+'.entered'))!==old.recordDigest||
         this.#io.read(this.#loan,previous+'.terminal')!==canonical({version:2,eventDigest:old.recordDigest}))
         fail('AUTH_SOURCE_V2_HISTORY_CHANGED');
     }
     reviewed.current();
   }
   const body=this.#body(p,profileDigest,{...state,sequence}`],
    ['   this.#rows.set(profileDigest,{...projection,issuedAtMs:body.issuedAtMs,recordDigest:sha(raw)});',
     `   this.#rows.set(profileDigest,{...projection,issuedAtMs:body.issuedAtMs,recordDigest:sha(raw)});
   if(reviewed!==null){reviewed.current();return Object.freeze({sequence,recordDigest:sha(raw),currentRaw});}`]
  ]);
  return [kernel,{rel:'scripts/ynx-auth-source-transition.mjs',before:null,text:`// Private selected operation only. No public request, flag or key selection.
import {createRequire} from 'node:module';
import {dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {holdFile,canonical} from './runtime-image-commissioning/protected-inputs.mjs';
import {loadOriginalAuthSourceCurrentService,assertOriginalAuthSourceCurrentService} from '../src/original-auth-identity-source-current.js';
const pin=${ctx.canonical(pin)};
if(process.argv.length!==2)throw Error('AUTH_ADMIN_SELECTION_FORBIDDEN');
const io=createRequire(import.meta.url)(fileURLToPath(new URL('../../../apps/wallet-desktop/native/original-source-current-dirfd.node',import.meta.url)));
const held=holdFile(pin,{publicOriginal:true,max:8192});
let first,failed=false,loan,service,result;
const remember=e=>{if(!failed){first=e;failed=true;}};
try{
 const decision=JSON.parse(held.bytes),{sequence,previousDigest,profileDigest,head,status,floor,journalPath}=decision;
 let last=0;
 function current(){
   held.current();
   const now=Date.now();
   if(now<last||now<decision.issuedAtMs||now>=decision.expiresAtMs)throw Error('AUTH_ADMIN_EXPIRED');
   last=now;
   if(loan&&io.ready(loan)!==undefined)throw Error('AUTH_ADMIN_CUSTODY_CHANGED');
 }
 current();
 loan=io.openV2(dirname(journalPath),basename(journalPath));
 if(io.list(loan).length)throw Error('AUTH_ADMIN_PREVIOUS_ATTEMPT_UNKNOWN');
 const obtained=await loadOriginalAuthSourceCurrentService();
 service=obtained?.partial??obtained;
 if(obtained?.partial)throw obtained.error;
 assertOriginalAuthSourceCurrentService(service);
 current();
 const marker=pin.sha256;
 const entered=canonical({version:1,marker,sequence,profileDigest,previousDigest});
 io.write(loan,marker+'.entered',entered);
 const fence=()=>{
   current();
   if(io.read(loan,marker+'.entered')!==entered)throw Error('AUTH_ADMIN_HISTORY_CHANGED');
 };
 fence();
 const receipt=await service.transition(profileDigest,{head,status,floor},{sequence,previousDigest,current:fence});
 fence();
 const terminal=canonical({version:1,marker,sequence,recordDigest:receipt.recordDigest});
 io.write(loan,marker+'.terminal',terminal);
 if(io.read(loan,marker+'.terminal')!==terminal)throw Error('AUTH_ADMIN_UNCERTAIN');
 fence();
 result=receipt.currentRaw;
}catch(cause){remember(cause);}
finally{
 for(const action of [()=>service?.retire(),()=>service?.join(),()=>service?.close(),()=>{if(loan)io.close(loan);},()=>held.close()]){
   try{action();}catch(cause){remember(cause);}
 }
}
if(failed)throw new Error('AUTH_ADMIN_OUTCOME_UNAVAILABLE',{cause:first});
process.stdout.write(result+'\\n');
`}];
}
