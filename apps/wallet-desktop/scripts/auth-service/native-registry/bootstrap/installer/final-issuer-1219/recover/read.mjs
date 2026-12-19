// Final issuer, historical DATA only. No key store, signer, current selection
// or new journal. The existing Device reader serves a different purpose.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {check,sha,verifiedWalletReview} from '../../../../../commissioning/stage.mjs';
import {checkWindow} from '../../../../../commissioning/source.mjs';
import {openReader,readExisting} from '../../../../../retention/read.mjs';
import {registrations} from '../../../../../delta/current-device/scope.mjs';
import {inventory,runtime,journalIdentity,noGrant} from '../../../../../delta/current-device/issuer-install/reader.mjs';
import {heldPublic,originals,original,purpose} from '../final.mjs';
import {roleFor,valid,network,final} from '../../isolated-operator/original.mjs';
import {noACL,protectedDirectory} from '../../first-operator/audit.mjs';

const day=86400000;
const unknown=()=>({state:'UNKNOWN',signatureVerified:false,...noGrant});
const roles=['root','profile','current','subject'];
const same=(c,x,y)=>c.canonical(x)===c.canonical(y);

// The original first-use decision was historical even at issuance. Only
// intersect the four live decisions and the body. The SDK additionally checks
// the parent enrollment window, including containment of any profile window.
export function historicalPoint(decision,registration,use,approval,body,now){
  const issued=x=>({notBeforeMs:x.issuedAtMs,expiresAtMs:x.expiresAtMs});
  const windows=[decision,registration,use,issued(approval),issued(body)];
  const at=Math.max(...windows.map(v=>v.notBeforeMs));
  check(Number.isSafeInteger(now)&&Number.isSafeInteger(at)&&at>0&&at<=now,'FINAL_READ_TIME');
  windows.forEach((window,i)=>checkWindow(window,at,i===1?30000:day));
  return at;
}

export function checkOperation(role,action,bodyRaw,marker){
  check((role==='root'&&action.role==='enrollment'&&action.enrollment===null)||
    (role==='profile'&&action.role==='profile'&&valid(action.enrollment?.sha256)),'FINAL_READ_ROLE');
  const ids=original(action.role,bodyRaw,action.approval.sha256);
  check(valid(marker)&&ids.marker===marker&&ids.journalPath===action.journalPath&&
    ids.bodySHA256===action.body.sha256,'FINAL_READ_OPERATION');
  return ids;
}

export function checkApproval(c,approval,role,binding,bodyRaw,message){
  check(['enrollment','profile'].includes(role)&&Number.isSafeInteger(approval?.issuedAtMs)&&
    Number.isSafeInteger(approval?.expiresAtMs),'FINAL_READ_APPROVAL');
  const expected={version:'YNX-ORIGINAL-SOURCE-ISSUANCE-APPROVAL/v1',role,
    purpose:role==='enrollment'?'AUTH-SOURCE-ENROLLMENT':'AUTH-SOURCE-PROFILE',
    networkId:binding.networkId,owner:binding.owner,keyVersion:binding.keyVersion,
    bodySHA256:sha(bodyRaw),messageSHA256:sha(message),decision:'approved',
    issuedAtMs:approval.issuedAtMs,expiresAtMs:approval.expiresAtMs};
  check(same(c,approval,expected),'FINAL_READ_APPROVAL');
}

export function checkEnvelope(c,selection,retained){
  const {role,marker,binding,bodyRaw}=selection;
  check(retained.state==='RETAINED_DATA'&&retained.marker===marker&&
    typeof retained.original==='string'&&retained.originalSHA256===sha(retained.original),'FINAL_READ_ORIGINAL');
  const envelope=JSON.parse(retained.original);
  check(c.canonical(envelope)===retained.original&&envelope.role===role&&
    envelope.body===Buffer.from(bodyRaw,'utf8').toString('base64url')&&
    ['owner','networkId','keyVersion','executionHeight'].every(k=>envelope[k]===binding[k]),
    'FINAL_READ_BINDING');
}

async function historicalSelection(c,a,d,actor,marker){
  const {base,role}=actor;
  const s=a.doc(d.selection,1048576);
  c.exact(s,['version','sdkDigest','mode','request']);
  check(s.version===1&&s.mode==='issuer'&&s.sdkDigest===c.inputs.stamp.digest,'FINAL_READ_SELECTION');
  c.exact(s.request,['node','root','policy','registrations','registrationWindow','action']);
  const {node,root,policy,registrationWindow,action}=s.request;
  c.exact(node,['origin','spki','nativeChainId']);
  c.exact(action,['role','enrollment','body','approval','roleKeys','journalPath']);
  c.exact(registrationWindow,['notBeforeMs','expiresAtMs']);
  c.exact(s.request.registrations,roles);
  const origin=new URL(node.origin);
  check(origin.protocol==='https:'&&origin.origin===node.origin&&valid(node.spki)&&node.nativeChainId==='6423'&&
    policy.signatureContract.purpose===final&&valid(policy.spki)&&policy.productId==='wallet'&&
    policy.applicationId==='com.ynxweb4.wallet.macos'&&
    policy.endpoint==='https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current','FINAL_READ_SCOPE');
  const bodyRaw=a.read(action.body,65536),body=JSON.parse(bodyRaw);
  const {journalPath}=checkOperation(role,action,bodyRaw,marker);
  const approval=a.doc(action.approval,393216),use=a.doc(d.custody,16384);
  const point=historicalPoint(d,registrationWindow,use,approval,body,a.now());
  purpose(c,d,point);
  const {participants,records}=originals(c,a,d),selected=records[role];
  c.exact(use,['version','plan','action','approved','notBeforeMs','expiresAtMs','proposalSHA256','emptyDirectoryCTimeNs']);
  check(d.custody.path===join(base,'use-approval.json')&&use.version===1&&use.action==='use-sealed-pair'&&
    use.approved===true&&use.emptyDirectoryCTimeNs===null&&same(c,use.plan,selected.plan)&&
    use.proposalSHA256===d.receipts[role].proposal.sha256&&same(c,action.roleKeys,selected.proposal.refs),
    'FINAL_READ_CUSTODY');
  const views=await registrations(c,Object.fromEntries(roles.map(k=>[k,a.read(s.request.registrations[k],393216)])));
  const {inspectPQAuthorizationView}=await c.load('src/pq-wallet-policy.js');
  for(const k of roles){
    const active=inspectPQAuthorizationView(views[k]).activeRecord,p=participants[k];
    check(views[k].owner===p.owner&&active.pkA===p.pkA&&active.pkB===p.pkB&&
      (k==='subject'||active.revision===records[k].plan.keyVersion),'FINAL_READ_REGISTRATION');
  }
  const rootRaw=a.read(root,16384);
  const enrollmentRaw=role==='profile'?a.read(action.enrollment,393216):null;
  check(JSON.parse(rootRaw).networkId===network&&(role==='root'||body.selection?.runtimeImageBindingV1),
    'FINAL_READ_WALLET');
  const api=await c.load('native/original-auth-identity-source-v2-verifier.mjs');
  const data=api.inspectOriginalProductDeviceV4IssuanceBodyDATA(action.role,rootRaw,enrollmentRaw,bodyRaw,policy,views,point);
  check(data.dataOnly===true&&data.authorized===false&&data.nativeAdmission===false&&
    data.bodySHA256===action.body.sha256,'FINAL_READ_BODY');
  const view=views[role];
  const binding={networkId:network,owner:view.owner,keyVersion:view.activeRevision,executionHeight:view.executionHeight};
  const frame=policy.signatureContract[action.role+'Frame'];
  const message=api.encodeOriginalAuthSourceStatementV2(action.role,frame,binding,bodyRaw);
  checkApproval(c,approval,action.role,binding,bodyRaw,message);
  return {api,role:action.role,marker,journalPath,rootRaw,enrollmentRaw,bodyRaw,binding,policy,views,point};
}

function verify(c,s,retained){
  checkEnvelope(c,s,retained);
  const {api,role,rootRaw,enrollmentRaw,policy,views,point}=s;
  const v=role==='enrollment'?
    api.verifyOriginalAuthSourceEnrollmentV2(rootRaw,retained.original,
      {...policy,enrollmentDigest:retained.originalSHA256},views,point):
    api.verifyOriginalAuthSourceProfileV2(rootRaw,enrollmentRaw,retained.original,policy,views,point);
  check(v.dataOnly===true&&v.nativeAdmission===false&&c.canonical(v[role])===s.bodyRaw&&
    v.enrollment.registryDigest===c.inputs.registryDigest&&v.enrollment.applicationId===policy.applicationId&&
    v.enrollment.productId==='wallet'&&v.enrollment.platform==='macos','FINAL_READ_VERIFY');
}

// Pin the same existing role directory across both cold reads. No path or UID
// from the caller chooses a journal. No operation may be retried on failure.
function actorContext(){
  const uid=process.getuid();
  check((uid===481||uid===482)&&process.geteuid()===uid&&process.getgid()===uid&&
    process.getegid()===uid&&process.getgroups().every(g=>g===uid),'FINAL_READ_ACTOR');
  const actor=roleFor(uid);
  check(process.execPath===join(actor.base,'node'),'FINAL_READ_NODE');
  return actor;
}
function parentIdentity({base,uid}){
  protectedDirectory(base);
  const journalParent=join(base,'issuance');
  check(fs.realpathSync.native(journalParent)===journalParent,'FINAL_READ_PARENT');
  noACL(journalParent);
  return journalIdentity({uid,gid:uid,journalParent},fs.lstatSync(journalParent,{bigint:true}));
}

// The review SDK imports JS and the retention reader loads a native module.
// Inspect the installation before either import. Reuse the existing reader's
// root-owned inventory rules, then require the exact SDK and journal digests.
function protectedStage(stage){
  for(let p=stage;;p=dirname(p)){
    protectedDirectory(p);
    if(p==='/')break;
  }
  for(const name of ['packages','apps'])protectedDirectory(join(stage,name));
  const sdk=inventory(join(stage,'packages/wallet-auth'),true);
  check(sdk.files===10427,'FINAL_READ_STAGE');
  const app=join(stage,'apps/wallet-desktop');
  protectedDirectory(app);
  inventory(join(app,'native'),true);
}

export async function readFinalIssuer(stage,decision,decisionPin,marker){
  check(valid(marker)&&valid(decisionPin)&&resolve(stage)===stage&&resolve(decision)===decision,'FINAL_READ_ARGUMENTS');
  const actor=actorContext();
  runtime(true);
  protectedStage(stage);
  const c=await verifiedWalletReview(stage);
  const api=await c.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const a=heldPublic(c,api);
  let result,failure,failed=false;
  try{
    a.administrative(decision);
    const pin=api.ref(decision);
    check(pin.sha256===decisionPin,'FINAL_READ_DECISION');
    const d=a.doc(pin,65536);
    check(purpose(c,d,d.notBeforeMs).uid===actor.uid,'FINAL_READ_ACTOR');
    const s=await historicalSelection(c,a,d,actor,marker);
    const parent=parentIdentity(actor);
    a.now();
    const io=openReader(stage),first=readExisting(io,s.journalPath,marker);
    result=unknown();
    if(first.state!=='UNKNOWN'){
      verify(c,s,first);
      const last=readExisting(io,s.journalPath,marker);
      check(last.state==='RETAINED_DATA'&&last.marker===marker&&last.original===first.original&&
        last.originalSHA256===first.originalSHA256,'FINAL_READ_CHANGED');
      result={state:'HISTORICAL_SIGNATURE_VERIFIED',role:s.role,marker,originalSHA256:first.originalSHA256,
        signatureVerified:true,...noGrant};
    }
    check(actorContext().uid===actor.uid&&parentIdentity(actor)===parent,'FINAL_READ_CHANGED');
    a.now();
  }catch(error){failure=error;failed=true;}
  try{a.close();}catch(error){if(!failed)throw error;}
  if(failed)throw failure;
  return result;
}

if(import.meta.main)try{
  check(process.argv.length===6,'FINAL_READ_ARGUMENTS');
  const summary=await readFinalIssuer(...process.argv.slice(2));
  console.log(JSON.stringify(summary));
  if(summary.state==='UNKNOWN')process.exitCode=2;
}catch(error){
  const code=/^[A-Z][A-Z0-9_]+$/.test(error?.code)?error.code:'FINAL_READ_FAILED';
  console.error(JSON.stringify({...unknown(),code}));
  process.exitCode=2;
}
