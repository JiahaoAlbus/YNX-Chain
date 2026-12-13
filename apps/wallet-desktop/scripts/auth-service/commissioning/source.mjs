// Offline authoring against reviewed originals. Never opens a role key.
import {isAbsolute,normalize} from 'node:path';
import {check,sha,walletReviewDigest} from './stage.mjs';
const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const roles=['root','profile','current','subject'];
const path=p=>typeof p==='string'&&isAbsolute(p)&&normalize(p)===p&&p!=='/'&&!p.includes('\0');
function custody(refs,exact){
  exact(refs,['A','B']);
  for(const ref of Object.values(refs)){
    exact(ref,['path','device','inode','uid','gid','mode','bytes','sha256']);
    check(path(ref.path)&&[ref.device,ref.inode].every(v=>typeof v==='string'&&/^[0-9]+$/.test(v))&&
      [ref.uid,ref.gid,ref.bytes].every(Number.isSafeInteger)&&ref.uid>0&&ref.gid>=0&&ref.mode==='0600'&&
      ref.bytes>0&&ref.bytes<=4096&&digest(ref.sha256),'KEY_REFERENCE');
  }
  check(refs.A.path!==refs.B.path&&refs.A.sha256!==refs.B.sha256&&refs.A.uid===refs.B.uid,'KEY_PAIR');
}
export function checkWindow(window,now,ms){
  const {notBeforeMs,expiresAtMs}=window;
  check(Number.isSafeInteger(notBeforeMs)&&Number.isSafeInteger(expiresAtMs)&&notBeforeMs>=0&&
    notBeforeMs<=now&&now<expiresAtMs&&expiresAtMs-notBeforeMs<=ms,'SOURCE_SELECTION_WINDOW');
}
export async function prepareSource(context,request,mode){
  const {read,load,exact,canonical,finalChecks}=context;
  const {parsePQAccountAuthorization}=await load('src/pq-wallet-policy.js');
  const api=await load('native/original-auth-identity-source-v2-verifier.mjs');
  const {ORIGINAL_AUTH_RUNTIME_IMAGE_BINDING_V1_PURPOSES:allowed}=await load('native/original-auth-runtime-image-binding-v1.mjs');
  exact(request,['node','root','policy','registrations','registrationWindow','action']);
  const {node,policy,registrations,registrationWindow,action}=request;
  exact(node,['origin','spki','nativeChainId']);
  const url=new URL(node.origin);
  check(url.protocol==='https:'&&node.origin===url.origin&&digest(node.spki)&&
    typeof node.nativeChainId==='string'&&/^[1-9][0-9]*$/.test(node.nativeChainId),'SOURCE_NODE');
  check(allowed.includes(policy.signatureContract.purpose),'SOURCE_SCOPE');
  const wallet=context.inputs?.stamp?.digest===walletReviewDigest;
  if(wallet)check(policy.signatureContract.purpose==='product-session-device-registered-finalization-source-v4'&&
    policy.productId==='wallet'&&policy.applicationId==='com.ynxweb4.wallet.macos'&&
    node.nativeChainId==='6423'&&policy.endpoint==='https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current',
    'WALLET_ISSUE_SCOPE');
  const checkWallet=e=>check(e.registryDigest===context.inputs.registryDigest&&e.applicationId===policy.applicationId&&
    e.productId==='wallet'&&e.platform==='macos','WALLET_ISSUE_REGISTRY');
  const rootRaw=read(request.root,16384),root=JSON.parse(rootRaw);
  check(sha(rootRaw)===policy.rootDigest,'SOURCE_ROOT');
  if(wallet)check(root.networkId==='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f','WALLET_ISSUE_NETWORK');
  exact(registrations,roles);
  exact(registrationWindow,['notBeforeMs','expiresAtMs']);
  const views={};
  for(const role of roles){
    const original=JSON.parse(read(registrations[role],393216));
    views[role]=parsePQAccountAuthorization(original,{chainId:root.networkId,nativeChainId:node.nativeChainId,owner:original.owner});
  }
  check(new Set(roles.map(r=>views[r].executionHeight)).size===1,'SOURCE_ROLE_HEIGHT');
  const start=Date.now();
  checkWindow(registrationWindow,start,30000);
  finalChecks.push(()=>{
    const end=Date.now();
    check(end>=start,'SOURCE_CLOCK');
    checkWindow(registrationWindow,end,30000);
  });
  if(mode==='issuer-request'||mode==='issuer'){
    const selected=mode==='issuer';
    exact(action,['role','enrollment','body',...(selected?['approval','roleKeys','journalPath']:[])]);
    const {role}=action;
    check(role==='enrollment'||role==='profile','ISSUE_ROLE');
    const enrollmentRaw=role==='profile'?read(action.enrollment,393216):null;
    if(role==='enrollment')check(action.enrollment===null,'ISSUE_ENROLLMENT');
    const bodyRaw=read(action.body,65536);
    if(role==='profile')check(JSON.parse(bodyRaw)?.selection?.runtimeImageBindingV1,'ISSUE_PROFILE_IMAGE');
    const verifyAt=at=>{
      const data=api.inspectOriginalProductDeviceV4IssuanceBodyDATA(role,rootRaw,enrollmentRaw,bodyRaw,policy,views,at);
      check(data.dataOnly===true&&data.authorized===false,'ISSUE_DATA');
      if(wallet)checkWallet(role==='enrollment'?JSON.parse(bodyRaw):
        api.verifyOriginalAuthSourceEnrollmentV2(rootRaw,enrollmentRaw,policy,views,at).enrollment);
    };
    verifyAt(start);
    finalChecks.push(()=>verifyAt(Date.now()));
    const snapshot=role==='enrollment'?views.root:views.profile;
    const binding={networkId:root.networkId,owner:snapshot.owner,keyVersion:snapshot.activeRevision,executionHeight:snapshot.executionHeight};
    const message=api.encodeOriginalAuthSourceStatementV2(role,policy.signatureContract[role+'Frame'],binding,bodyRaw);
    const review={version:'YNX-ORIGINAL-SOURCE-ISSUANCE-APPROVAL/v1',role,
      purpose:role==='enrollment'?'AUTH-SOURCE-ENROLLMENT':'AUTH-SOURCE-PROFILE',
      owner:binding.owner,networkId:binding.networkId,keyVersion:binding.keyVersion,bodySHA256:sha(bodyRaw),messageSHA256:sha(message)};
    // The independent decision and lifetime must never be supplied by this tool.
    if(!selected)return {review,message};
    context.assertAdministrativePath(action.approval.path);
    const approval=JSON.parse(read(action.approval,393216));
    exact(approval,[...Object.keys(review),'decision','issuedAtMs','expiresAtMs']);
    check(Object.keys(review).every(k=>approval[k]===review[k])&&approval.decision==='approved','ISSUE_APPROVAL');
    const current=()=>checkWindow({notBeforeMs:approval.issuedAtMs,expiresAtMs:approval.expiresAtMs},Date.now(),86400000);
    current();finalChecks.push(current);
    custody(action.roleKeys,exact);
    check(path(action.journalPath),'ISSUE_JOURNAL');
    const {path:approvalPath,device,inode,gid,mode:permissions,bytes,sha256}=action.approval;
    const plan={role,rootRaw,enrollmentRaw,bodyRaw,policy,binding,approvalDigest:sha256,journalPath:action.journalPath};
    return {review,issuer:{plan,subjectOwner:views.subject.owner,roleKeys:action.roleKeys,node,
      approval:{path:approvalPath,device,inode,gid,mode:permissions,bytes,sha256}}};
  }
  exact(action,['enrollment','profiles','currentKeys']);
  check(Array.isArray(action.profiles)&&action.profiles.length>=1&&action.profiles.length<=32&&
    new Set(action.profiles.map(p=>p.sha256)).size===action.profiles.length,'CURRENT_PROFILES');
  const enrollmentRaw=read(action.enrollment,393216),profiles=action.profiles.map(p=>read(p,393216));
  const verify=at=>profiles.map(raw=>{
    const data=api.verifyOriginalAuthSourceProfileV2(rootRaw,enrollmentRaw,raw,policy,views,at);
    check(data.dataOnly&&data.nativeAdmission===false&&data.profile.selection.runtimeImageBindingV1,'CURRENT_PROFILE');
    if(wallet)checkWallet(data.enrollment);
    return data;
  });
  const data=verify(start);
  finalChecks.push(()=>verify(Date.now()));
  custody(action.currentKeys,exact);
  const sourceId=data[0].enrollment.sourceId;
  const current={version:2,sourceId,node,policy,rootPath:request.root.path,enrollmentPath:action.enrollment.path,
    profiles:action.profiles.map(({path,sha256})=>({path,sha256})),currentKeys:action.currentKeys};
  const review={sourceId,profiles:data.map(({profile},i)=>{
    const field=allowed[0]===profile.purpose?'productSessionDeviceV4RegisteredFinalization':'productSessionHTTPProofV5';
    return {profileDigest:sha(profiles[i]),minimumSequence:profile.minimumSequence,minimumFloor:profile.minimumFloor,
      head:sha(canonical(profile.selection[field])),expiresAtMs:profile.expiresAtMs};
  })};
  return {current,review};
}
