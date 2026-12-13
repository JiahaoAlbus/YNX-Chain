// Offline comparison of public deposit receipts only. Never query live
// configuration or attempt to sign or register an identity.
import fs from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {check,file,sha} from '../../../commissioning/stage.mjs';
import {validateRequest} from './first-review.mjs';

const roles=['root','profile','current'];
const hex=(s,n=64)=>typeof s==='string'&&s.length===n&&/^[a-f0-9]+$/.test(s)&&!/^0+$/.test(s);
function canonical(v){
  if(typeof v==='boolean'||typeof v==='string'||v===null||Number.isSafeInteger(v))return JSON.stringify(v);
  if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
  check(v&&Object.getPrototypeOf(v)===Object.prototype&&!Object.hasOwn(v,'__proto__'),'ROLE_COLLECT_SCHEMA');
  return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
}
function exact(x,keys){
  check(x&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===keys.length&&
    keys.every(k=>Object.hasOwn(x,k)),'ROLE_COLLECT_FIELDS');
}
export function distinct(participants){
  exact(participants,[...roles,'subject']);
  for(const role of [...roles,'subject']){
    const p=participants[role];
    exact(p,['owner','pkA','pkB']);
    check(typeof p.owner==='string'&&p.owner.startsWith('0x')&&hex(p.owner.slice(2),40)&&
      hex(p.pkA,5184)&&hex(p.pkB,128),'ROLE_COLLECT_PUBLIC');
  }
  for(const key of ['owner','pkA','pkB'])
    check(new Set(Object.values(participants).map(p=>p[key])).size===4,'ROLE_COLLECT_DISTINCT');
}
function compare(plan,request,review,records){
  const layout=validateRequest(request,Date.now());
  exact(review,['version','jointReviewSHA256','requestSHA256','subjectSHA256','layout','roleDecisions',
    'approvedByTool','cryptographicRoleSignatureVerified','issued','admitted']);
  check(review.version===1&&review.requestSHA256===plan.requestSHA256&&review.jointReviewSHA256===request.jointReviewSHA256&&
    review.subjectSHA256===sha(canonical(request.subject))&&review.approvedByTool===false&&
    review.cryptographicRoleSignatureVerified===false&&review.issued===false&&review.admitted===false&&
    canonical(layout)===canonical(review.layout),'ROLE_COLLECT_REQUEST');
  exact(review.roleDecisions,roles);
  const participants={subject:request.subject};
  for(const role of roles){
    const d=review.roleDecisions[role],entry=records[role];
    exact(d,['adminOriginalSHA256','planSHA256','draftSHA256']);
    exact(entry,['version','role','participant','firstReviewSHA256','proposalSHA256','planSHA256',
      'operationSHA256','issued','admitted','registered','proofOfPossession']);
    check(Object.values(d).every(value=>hex(value))&&entry.version===1&&entry.role===role&&
      entry.firstReviewSHA256===d.adminOriginalSHA256&&entry.proposalSHA256===plan.proposals[role]&&
      entry.planSHA256===d.planSHA256&&entry.operationSHA256===sha(request.roles[role].operation)&&
      entry.issued===false&&entry.admitted===false&&entry.registered===false&&entry.proofOfPossession===false&&
      entry.participant?.owner===request.roles[role].owner,'ROLE_COLLECT_ORIGINAL');
    participants[role]=entry.participant;
  }
  distinct(participants);
  return participants;
}
export function pins(plan){
  exact(plan,['version','requestSHA256','compareSHA256','proposals','exports']);
  exact(plan.proposals,roles);exact(plan.exports,roles);
  const all=[plan.requestSHA256,plan.compareSHA256,...Object.values(plan.proposals),...Object.values(plan.exports)];
  check(plan.version===1&&all.every(h=>hex(h))&&new Set(all).size===all.length,'ROLE_COLLECT_PINS');
}
function run(dir,expected,out){
  check(process.argv.length===5&&process.execArgv.includes('--no-addons')&&process.getuid()>0&&
    hex(expected)&&out===resolve(out)&&!out.startsWith(dir+'/'),'ROLE_COLLECT_USAGE');
  for(const p of [dir,dirname(out)]){
    const s=fs.lstatSync(p);
    check(p===fs.realpathSync(p)&&s.uid===process.getuid()&&s.isDirectory()&&(s.mode&0o7777)===0o700,'ROLE_COLLECT_FOLDER');
  }
  const reads=[];
  function read(name,pin){
    const path=join(dir,name+'.json'),s=fs.lstatSync(path);
    check(s.isFile()&&s.size<=32768&&s.uid===process.getuid()&&(s.mode&0o7777)===0o600,'ROLE_COLLECT_INPUT');
    const raw=file(path);
    check(sha(raw)===pin,'ROLE_COLLECT_PIN');
    const obj=JSON.parse(raw);
    check(Buffer.from(canonical(obj)).equals(raw),'ROLE_COLLECT_CANONICAL');
    reads.push(()=>check(sha(file(path))===pin,'ROLE_COLLECT_CHANGED'));
    return obj;
  }
  const plan=read('PINS',expected);
  pins(plan);
  const request=read('REQUEST',plan.requestSHA256),review=read('COMPARE',plan.compareSHA256);
  const entries=Object.fromEntries(roles.map(role=>[role,read(role,plan.exports[role])]));
  const parts=compare(plan,request,review,entries);
  const bytes=canonical(parts);
  for(const verify of reads)verify();
  validateRequest(request,Date.now());
  fs.writeFileSync(out,bytes,{mode:0o600,flag:'wx'});
  console.log(JSON.stringify({rolesSHA256:sha(bytes),registered:false,issued:false,authorized:false,proofOfPossession:false}));
}
if(import.meta.main)try{run(...process.argv.slice(2));}catch(e){
  console.error(JSON.stringify({code:/^ROLE_COLLECT_[A-Z_]+$/.test(e.code)?e.code:'ROLE_COLLECT_REFUSED',authorized:false}));
  process.exitCode=1;
}
