// Offline intake for public originals only. No cold-start authorization and
// no acceptance of missing, substituted or combined peer records.
import fs from 'node:fs';
import {join} from 'node:path';
import {parseResponse} from '../first-operator/status.mjs';
import {distinct} from '../collect-original.mjs';
import {validateDevice} from './device.mjs';
import {deny} from './directory.mjs';
import {matchProposal,canonical,parse,sha,exact,check,valid,roleFor} from './original.mjs';
import {bytes} from '../../service-runtime/pins.mjs';

const roles=['root','profile','current'];
const roleNumber={root:481,profile:484,current:485};
export function matchParticipants(first,prior,inputs){
  distinct(prior);exact(inputs,roles);
  const final=first.finalOriginal;
  check(canonical(prior.subject)===canonical(final.subject)&&roles.every(k=>prior[k].owner===final.roles[k].owner),
    'DEVICE_FINAL_MISMATCH');
  for(const role of roles){
    const {plan,proposal}=inputs[role];
    matchProposal(roleNumber[role],plan,proposal);
    const original=role==='root'?final.roles.root:first.roles[role];
    check(['owner','keyVersion','operation'].every(k=>plan[k]===original[k]),'DEVICE_FIRST_OPERATION');
  }
  check(canonical(prior.root)===canonical(inputs.root.proposal.participant),'DEVICE_ROOT_REPLACED');
  const participants={root:prior.root,subject:prior.subject,profile:inputs.profile.proposal.participant,
    current:inputs.current.proposal.participant};
  distinct(participants);
  const all=[...Object.values(prior),participants.profile,participants.current];
  for(const k of ['owner','pkA','pkB'])check(new Set(all.map(p=>p[k])).size===6,'DEVICE_FINAL_ROLE_OVERLAP');
  const records=Object.values(inputs);
  const directoryKeys=records.flatMap(({plan,proposal})=>[plan.directory,...Object.values(proposal.refs)])
    .map(row=>row.device+'/'+row.inode);
  check(new Set(directoryKeys).size===directoryKeys.length,'DEVICE_FILE_OVERLAP');
  const hashes=records.flatMap(({proposal})=>Object.values(proposal.refs)).map(row=>row.sha256);
  check(new Set(hashes).size===hashes.length,'DEVICE_SEALED_OVERLAP');
  return participants;
}
export function matchCold(uid,record,duty,answer,proposal,status){
  exact(record,['approval','answer','proposal','status']);
  for(const field of Object.values(record))check(valid(field),'DEVICE_RECEIPT_PIN');
  check(parseResponse(answer)===record.proposal,'DEVICE_FIRST_REPORT');
  exact(duty,['version','action','approved','plan','proposalSHA256','emptyDirectoryCTimeNs','notBeforeMs','expiresAtMs']);
  check(duty.version===1&&duty.action==='seal-first-pair'&&duty.approved===true&&duty.proposalSHA256===null&&
    typeof duty.emptyDirectoryCTimeNs==='string'&&/^[1-9][0-9]{0,19}$/.test(duty.emptyDirectoryCTimeNs)&&
    Number.isSafeInteger(duty.notBeforeMs)&&duty.notBeforeMs>0&&Number.isSafeInteger(duty.expiresAtMs)&&
    duty.expiresAtMs>duty.notBeforeMs&&duty.expiresAtMs-duty.notBeforeMs<=86400000,'DEVICE_FIRST_APPROVAL');
  check(typeof status.inWindow==='boolean'&&canonical(status)===canonical({uid,role:roleFor(uid).role,
    firstReviewSHA256:record.approval,operationSHA256:sha(duty.plan.operation),proposalSHA256:record.proposal,
    originalMatched:true,inWindow:status.inWindow,issued:false,authorized:false,signingVerified:false,retryAllowed:false}),
    'DEVICE_COLD_REFERENCE');
  matchProposal(uid,duty.plan,proposal);
  return {plan:duty.plan,proposal};
}
function reconcile(dir,pin){
  const st=fs.lstatSync(dir),id=process.getuid();
  check(id>0&&id===process.geteuid()&&st.uid===id&&st.isDirectory()&&(st.mode&0o7777)===0o700&&
    fs.realpathSync.native(dir)===dir&&process.execArgv.includes('--no-addons')&&process.argv.length===4,
    'DEVICE_INBOX');
  const held=[];
  const get=(name,digest,raw=false)=>{
    const path=join(dir,name),s=fs.lstatSync(path);
    check(s.isFile()&&s.size>0&&s.size<=32768&&s.uid===id&&(s.mode&0o7777)===0o600&&valid(digest),
      'DEVICE_INBOX_FILE');
    const data=bytes(path,digest);
    held.push(()=>{const now=fs.lstatSync(path);check(now.ino===s.ino&&now.dev===s.dev&&
      now.ctimeMs===s.ctimeMs&&bytes(path,digest).equals(data),'DEVICE_INBOX_CHANGED');});
    return raw?data:parse(data,digest);
  };
  const pins=get('pins.json',pin);
  exact(pins,['version','request','prior','inputs']);exact(pins.inputs,roles);
  check(pins.version===1,'DEVICE_RECEIPT_VERSION');
  const first=get('request.json',pins.request),prior=get('prior.json',pins.prior);
  // Historical correlation only. An expired decision cannot be used to
  // generate an approval or a fresh service selection.
  validateDevice(first,first.notBeforeMs);
  const records={};
  for(const role of roles){
    const inputs=pins.inputs[role];
    const read=(k,raw=false)=>get(role+'-'+k+(raw?'.raw':'.json'),inputs[k],raw);
    const duty=read('approval');
    const window=role==='root'?first.finalOriginal:first;
    check(window.notBeforeMs===duty.notBeforeMs&&window.expiresAtMs===duty.expiresAtMs,'DEVICE_FIRST_WINDOW');
    records[role]=matchCold(roleNumber[role],inputs,duty,read('answer',true),read('proposal'),read('status'));
  }
  const participants=matchParticipants(first,prior,records);
  for(const fn of held)fn();
  const result=Object.fromEntries(roles.map(role=>[role,pins.inputs[role].proposal]));
  return {...deny,observation:'matched-historical-reports-only',authorized:false,
    registered:false,current:false,proofOfPossession:false,participants,
    participantsSHA256:sha(canonical(participants)),proposals:result};
}
if(import.meta.main)try{console.log(canonical(reconcile(...process.argv.slice(2))));}
catch(e){console.error(JSON.stringify({...deny,result:'UNKNOWN',code:e.code||'DEVICE_COLD_FAILED'}));process.exitCode=1;}
