// Check an already captured one-role response; do not contact the program
// that produced it. A missing marker or response never authorizes a retry.
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {scan,noACL,service} from './audit.mjs';
import {sha,check,file} from '../../../../commissioning/stage.mjs';
import {principals} from '../preflight.mjs';
import {pin,review,writeNew} from './plan.mjs';
import {matchReview} from './inspect.mjs';

export function parseResponse(raw){
  const h=JSON.parse(raw);
  check(typeof h.proposalSHA256==='string'&&/^[0-9a-f]{64}$/.test(h.proposalSHA256)&&!/^0+$/.test(h.proposalSHA256)&&
    raw.equals(Buffer.from(JSON.stringify({proposalSHA256:h.proposalSHA256,issued:false,admitted:false})+'\n')),
    'OPERATOR_RESPONSE_NOT_ORIGINAL');
  return h.proposalSHA256;
}
function marker(role){
  const path=join(service,role,'FIRST-USE'),s=fs.lstatSync(path);
  check(path===fs.realpathSync(path)&&s.isFile()&&s.uid===0&&s.gid===0&&
    s.nlink===1&&(s.mode&0o7777)===0o400&&s.size===1,'OPERATOR_FIRST_USE_INVALID');
  noACL(path);
  return {device:String(s.dev),inode:String(s.ino),ctimeMs:s.ctimeMs,mtimeMs:s.mtimeMs};
}
function run(joint,custody,runtime,request,reviewPath,reviewPin,role,answer,answerPin,dest){
  check(process.argv.length===12&&principals.some(r=>r.role===role)&&
    [joint,custody,runtime].every(d=>!dest.startsWith(d+'/'))&&
    [reviewPin,answerPin].every(p=>/^[0-9a-f]{64}$/.test(p))&&
    fs.lstatSync(reviewPath).size<=16384&&fs.lstatSync(answer).size<=256,'OPERATOR_STATUS_USAGE');
  const plan=review(joint,custody,runtime);
  const original=JSON.parse(pin(reviewPath,reviewPin));
  matchReview(original,plan);
  const state=scan(original.principals),base=join(service,role);
  check(state.attempted.includes(role),'OPERATOR_MISSING_ATTEMPT');
  const entry=marker(role);
  const before=join(base,'first-approval.json'),sf=fs.lstatSync(before);
  check(sf.uid===0&&sf.gid===0&&(sf.mode&0o7777)===0o444&&sf.size<=16384,'OPERATOR_DECISION');
  noACL(before);
  const approval=JSON.parse(pin(before,original.originalApprovals[role]));
  check(fs.lstatSync(request).size<=16384,'OPERATOR_REQUEST_SIZE');
  const q=JSON.parse(pin(request,original.requestSHA256));
  check(approval.version===1&&approval.approved===true&&approval.action==='seal-first-pair'&&
    approval.plan.role===role&&approval.plan.operation===q.roles[role].operation&&
    approval.plan.owner===q.roles[role].owner&&approval.plan.keyVersion===q.roles[role].keyVersion&&
    approval.plan.networkId===q.networkId&&approval.plan.purpose===q.purpose&&
    approval.plan.directory.path===join(base,'sealed')&&approval.plan.directory.uid===approval.plan.directory.gid&&
    approval.plan.directory.uid===principals.find(p=>p.role===role).uid,'OPERATOR_ATTEMPT_MISMATCH');
  const st=fs.lstatSync(answer);
  check(st.isFile()&&st.uid===process.getuid()&&(st.mode&0o7777)===0o600&&
    (fs.lstatSync(dirname(answer)).mode&0o7777)===0o700,'OPERATOR_STATUS_PATH');
  const proposalSHA256=parseResponse(pin(answer,answerPin));
  const result={role,firstApprovalSHA256:original.originalApprovals[role],operationSHA256:sha(approval.plan.operation),
    proposalSHA256,marker:entry,observed:'REPORTED_PROPOSAL_ONLY',custodyVerified:false,
    signatureVerified:false,admitted:false,authorized:false,retryAllowed:false};
  check(JSON.stringify(entry)===JSON.stringify(marker(role))&&sha(file(answer))===answerPin&&
    sha(file(before))===original.originalApprovals[role]&&sha(file(reviewPath))===reviewPin&&
    sha(file(request))===original.requestSHA256,'OPERATOR_CHANGED');
  const report=JSON.stringify(result);
  writeNew(dest,report);
  console.log(JSON.stringify({reportSHA256:sha(report),issuerActivated:false,retryAllowed:false}));
}
if(import.meta.main)try{run(...process.argv.slice(2));}
catch(e){console.error(JSON.stringify({code:e.code||'OPERATOR_UNVERIFIED',result:'UNKNOWN',retryAllowed:false}));process.exitCode=1;}
