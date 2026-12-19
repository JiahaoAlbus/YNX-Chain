// Build the ordinary macOS Wallet device-v4 issuer input. Never run the
// issuer, open a key, write an approval, select a different product or treat
// these public comparisons as current authority.
import {join} from 'node:path';
import {sha,check} from '../../commissioning/stage.mjs';
import {checkWindow} from '../../commissioning/source.mjs';
import {DEVICE,FINAL,reviewDATA} from './scope.mjs';

const top='/Library/Application Support/YNX Wallet QA';
const hash=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)&&!/^0+$/.test(v);
const dec=s=>typeof s==='string'&&/^[1-9][0-9]{0,19}$/.test(s)&&BigInt(s)<=18446744073709551615n;
const all=['root','profile','current','subject'];
const uid=Object.freeze({root:481,profile:484,current:485});
const cat=(role)=>join(top,role==='root'?'ServiceCustody':'DeviceCustody',role);
const noGrant={dataOnly:true,admitted:false,signed:false,deviceRegistered:false,transactionAuthorized:false};

export async function requestDATA(c,input,now){
  check(['enrollment','profile','current'].includes(input.mode),'DEVICE_ISSUE_OPERATION');
  const review=await reviewDATA(c,input,now);
  const {parsePQAccountAuthorization,inspectPQAuthorizationView}=await c.load('src/pq-wallet-policy.js');
  const {originalSignatureContract}=await c.load('native/original-auth-identity-source-verifier.mjs');
  const n=JSON.parse(input.rootRaw).networkId;
  check(originalSignatureContract(input.policy).purpose===DEVICE,'DEVICE_ISSUE_SCOPE');
  const views={};
  for(const name of all){
    const value=JSON.parse(input.registrations[name]);
    check(value.owner!=='0x'+'0'.repeat(40),'DEVICE_ISSUE_NULL_OWNER');
    const view=parsePQAccountAuthorization(value,{owner:value.owner,chainId:n,nativeChainId:'6423'});
    const {activeRecord:r}=inspectPQAuthorizationView(view);
    check(r&&r.revision===view.activeRevision,'DEVICE_ISSUE_REVISION');
    views[name]={owner:view.owner,keyVersion:r.revision,networkId:n,executionHeight:view.executionHeight,pkA:r.pkA,pkB:r.pkB};
  }
  for(const k of ['owner','pkA','pkB'])
    check(new Set(all.map(name=>views[name][k])).size===4,'DEVICE_ISSUE_ROLE_REUSE');
  const role=input.mode==='enrollment'?'root':input.mode;
  const {pkA,pkB,...binding}=views[role];
  if(role!=='current'){
    const statement=review.review;
    check(statement.role===input.mode&&statement.owner===binding.owner&&
      statement.keyVersion===binding.keyVersion&&statement.networkId===binding.networkId&&
      statement.bodySHA256===sha(review.bodyRaw)&&statement.messageSHA256===sha(review.bytes),
      'DEVICE_ISSUE_STATEMENT');
  }
  return {role,binding,participant:{owner:binding.owner,pkA,pkB},subjectOwner:views.subject.owner,
    review,proposalPath:join(cat(role),'sealed','proposal.json'),...noGrant};
}

// A printed proposal alone cannot open a key. On the actual service, the
// broker and sealed-release re-check key file identities, AAD, independent
// approval and both public keys against the committed ledger.
export function inspectProposalDATA(c,requested,d,proposal,now){
  const {role,review,binding,participant}=requested;
  const first=role==='root',id=uid[role];
  c.exact(d,['version','action','approved','plan','proposalSHA256','notBeforeMs','expiresAtMs','emptyDirectoryCTimeNs',
    ...(first?['targetPurpose','enrollmentBodySHA256']:[])]);
  checkWindow(d,now,86400000);
  check(d.version===(first?2:1)&&d.action==='use-sealed-pair'&&d.approved===true&&
    d.emptyDirectoryCTimeNs===null&&id!==undefined,'DEVICE_ISSUE_USE_REQUIRED');
  if(first)check(d.targetPurpose===DEVICE&&d.enrollmentBodySHA256===review.review.bodySHA256,'DEVICE_ISSUE_ROOT_TARGET');
  const p=d.plan;
  c.exact(p,['schema','networkId','purpose','role','owner','keyVersion','operation','directory']);
  c.exact(p.directory,['path','uid','gid','mode','device','inode']);
  const dir=join(cat(role),'sealed');
  check(p.schema==='ynx-wallet-role/v1'&&p.networkId===binding.networkId&&
    p.purpose===(first?FINAL:DEVICE)&&p.role===role&&p.owner===binding.owner&&
    p.keyVersion===binding.keyVersion&&hash(p.operation)&&p.directory.path===dir&&
    p.directory.mode===0o700&&p.directory.uid===id&&p.directory.gid===id&&
    dec(p.directory.device)&&dec(p.directory.inode),'DEVICE_ISSUE_ROLE');
  c.exact(proposal,['participant','refs','planSHA256']);
  check(hash(d.proposalSHA256)&&sha(c.canonical(proposal))===d.proposalSHA256&&
    proposal.planSHA256===sha(c.canonical(p))&&c.canonical(proposal.participant)===c.canonical(participant),
    'DEVICE_ISSUE_PROPOSAL');
  const refs=proposal.refs;
  c.exact(refs,['A','B']);
  for(const k of ['A','B']){
    const ref=refs[k];
    c.exact(ref,['path','device','inode','uid','gid','mode','bytes','sha256']);
    check(ref.path===join(dir,k+'.sealed')&&ref.uid===id&&ref.gid===id&&ref.mode==='0600'&&
      ref.bytes===(k==='A'?82:178)&&ref.device===p.directory.device&&dec(ref.inode)&&
      hash(ref.sha256),'DEVICE_ISSUE_REFERENCE');
  }
  check(refs.A.sha256!==refs.B.sha256&&new Set([p.directory.inode,refs.A.inode,refs.B.inode]).size===3,
    'DEVICE_ISSUE_SEPARATION');
  return refs;
}

export function verifyDecisionDATA(c,review,approval,at){
  c.exact(approval,[...Object.keys(review),'decision','issuedAtMs','expiresAtMs']);
  check(Object.keys(review).every(k=>approval[k]===review[k])&&approval.decision==='approved',
    'DEVICE_ISSUE_INDEPENDENT_DECISION');
  checkWindow({notBeforeMs:approval.issuedAtMs,expiresAtMs:approval.expiresAtMs},at,86400000);
}

// The caller is the offline, release-owner-only selection compiler. Decisions
// and paths in read() are held by descriptor for the full transaction. The
// application, renderer, HTTP handlers and service never import this module.
export async function deriveDeviceSelection(c,packet,inputs,read,now){
  const requested=await requestDATA(c,packet,now);
  const {role,binding,subjectOwner,review}=requested;
  const current=role==='current';
  c.exact(inputs,['custody','proposal',...(current?['root','enrollment','profile','route','routeDecision']:['approval','journalPath'])]);
  const proposal=read(inputs.proposal,16384);
  const decision=read(inputs.custody,16384);
  const refs=inspectProposalDATA(c,requested,decision,proposal,now);
  const prefix=cat(role);
  check(inputs.custody.path===join(prefix,'use-approval.json'),'DEVICE_ISSUE_CUSTODY_PATH');
  const {node,rootRaw,policy}=packet;
  if(current){
    for(const k of ['root','enrollment','profile']){
      check(c.canonical(read(inputs[k],k==='root'?16384:393216))===packet[k+'Raw'],
        'DEVICE_ISSUE_CURRENT_ORIGINAL');
    }
    check(inputs.route.path===join(prefix,'routes.json')&&inputs.routeDecision.path===join(prefix,'route-review.json')&&
      c.canonical(read(inputs.route,8192))===c.canonical(review.routes),'DEVICE_ISSUE_ROUTES');
    const decision=read(inputs.routeDecision,8192);
    c.exact(decision,['version','routesSHA256','endpointSPKI','serviceRole','decision']);
    check(decision.version==='YNX-WALLET-ROUTE-DECISION/v1'&&decision.routesSHA256===inputs.route.sha256&&
      decision.endpointSPKI===policy.spki&&decision.serviceRole==='device'&&decision.decision==='approved',
      'DEVICE_ISSUE_CURRENT_DECISION');
    const entry={version:2,sourceId:review.review.sourceId,node,policy,rootPath:inputs.root.path,
      enrollmentPath:inputs.enrollment.path,profiles:[{path:inputs.profile.path,sha256:inputs.profile.sha256}],
      currentKeys:refs};
    return {role,uid:uid[role],prefix,entry,table:'admittedSourceServices',...noGrant};
  }
  const approval=read(inputs.approval,393216);
  verifyDecisionDATA(c,review.review,approval,now);
  const {path,device,inode,gid,mode,bytes,sha256}=inputs.approval;
  const {bodyRaw}=review;
  const marker=sha(c.canonical({role:packet.mode,approvalDigest:sha256,bodySHA256:sha(bodyRaw)}));
  // Only the native terminal name incorporates the approval digest. A
  // replacement decision over the same body must still find the old directory.
  const journalPath=join(prefix,'issuance',sha(bodyRaw));
  check(inputs.journalPath===journalPath,'DEVICE_ISSUE_ORIGINAL_JOURNAL');
  // Enrollment is unsigned here. The real verifier replaces this digest
  // with sha(signedOriginal) prior to verifying the published enrollment.
  const plan={role:packet.mode,rootRaw,enrollmentRaw:packet.enrollmentRaw??null,bodyRaw,
    policy:packet.mode==='enrollment'?{...policy,enrollmentDigest:sha(bodyRaw)}:policy,
    binding,approvalDigest:sha256,journalPath};
  const entry={plan,subjectOwner,roleKeys:refs,node,approval:{path,device,inode,gid,mode,bytes,sha256}};
  return {role,uid:uid[role],prefix,marker,entry,table:'admittedSourceIssuance',...noGrant};
}

