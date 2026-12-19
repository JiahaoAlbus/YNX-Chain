// Frozen V4 DATA checks which are private to the original one-shot tools.
// Source fragments are compared byte-for-byte at warmup. No source text is
// evaluated, and the original reviewer supplies checkRequest + matchDevice.
import {join,dirname,resolve} from 'node:path';
import {lstatSync,realpathSync} from 'node:fs';
import {inventory,file,sha,check} from '../../commissioning/stage.mjs';
import {registrations} from '../../delta/current-device/scope.mjs';
import {immutable} from '../attach-current-1219/protection.mjs';
import {pin} from '../transfer-current-1219/data.mjs';
import ops from '../transfer-install-1219/install.cjs';
const same=(a,b)=>ops.canonical(a)===ops.canonical(b);

function checkPlan(c,plan,manifest){
  c.exact(plan,['version','sdkDigest','intakeUid','kind','reference','node','root','registrations',
    'policy','registrationWindow','terms']);
  c.exact(plan.reference,['operationId','digest','packetSHA256']);
  c.exact(plan.node,['origin','spki','nativeChainId']);
  c.exact(plan.policy,['productId','applicationId','rootDigest','endpoint','spki','signatureContract']);
  c.exact(plan.registrationWindow,['notBeforeMs','expiresAtMs']);
  c.exact(plan.registrations,roles);
  c.exact(plan.terms,['sourceId','currentStatePath','issuedAtMs','expiresAtMs']);
  const purpose=plan.kind==='query'?'product-session-device-query-source-v4':
    'product-session-device-provisioning-source-v4';
  const origin=new URL(plan.node.origin);
  check(Number.isSafeInteger(plan.intakeUid)&&plan.intakeUid>0&&plan.sdkDigest===c.inputs.stamp.digest&&
    c.inputs.stamp.digest===ops.sdk&&plan.policy.signatureContract.purpose===purpose&&
    plan.policy.endpoint==='https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current'&&
    plan.policy.rootDigest===plan.root.sha256&&pin(plan.root.sha256)&&pin(plan.policy.spki)&&
    origin.protocol==='https:'&&origin.origin===plan.node.origin&&pin(plan.node.spki)&&
    manifest.nodeBindingSHA256===sha(c.canonical(plan.node)),'CURRENT_PLAN_SCOPE');
}

// Administrative source refs are held through comparison. A staged copy does
// not replace a missing or changed signed original. The exact retained plan
// is historical; no previous enrollment or approval is replayed.
async function reviewOriginals(runtime,lease,handles,inputs,p,result){
  const {c,files,codec}=runtime,{intake,original}=result;
  const {plan,selection}=intake,{request,item,manifest}=original;
  const hold=(ref,max=393216)=>{
    check(typeof ref?.path==='string'&&ref.path===resolve(ref.path)&&!/[\\\x00-\x1f]/.test(ref.path),
      'CURRENT_ORIGINAL_PATH');
    immutable(ref.path);
    lease.directory(dirname(ref.path));
    ops.noACL(ref.path);
    const h=files.holdFile(ref,{max,publicOriginal:true});
    handles.push(h);
    return h.bytes;
  };
  checkPlan(c,plan,manifest);
  codec.decode(inputs.bytes['transfer.data'],selection);
  const read=(ref,max)=>{
    const raw=hold(ref,max);
    check(raw.equals(Buffer.from(c.canonical(JSON.parse(raw.toString())))),'CURRENT_ORIGINAL_ENCODING');
    return raw;
  };
  check(read(request.manifest).equals(inputs.bytes['manifest.json'])&&
    read(item.profile).equals(inputs.bytes['profile.json']),'CURRENT_ISSUER_ORIGINAL');
  const planRoot=JSON.parse(read(plan.root,16384));
  check(planRoot.networkId===manifest.networkId&&planRoot.purpose===plan.policy.signatureContract.purpose,
    'CURRENT_ENROLLMENT_ROOT');
  const {inspectPQAuthorizationView}=await c.load('src/pq-wallet-policy.js');
  async function views(refs,copy){
    const raw=Object.fromEntries(roles.map(k=>[k,read(refs[k]).toString()]));
    check(Buffer.from(raw.subject).equals(inputs.bytes[copy]),'CURRENT_SUBJECT_ORIGINAL');
    const parsed=await registrations(c,raw);
    const selected=roles.map(k=>inspectPQAuthorizationView(parsed[k]).activeRecord);
    for(const k of ['owner','pkA','pkB'])check(new Set(selected.map(r=>r[k])).size===roles.length,
      'CURRENT_ROLE_REUSE');
    return {subject:selected.at(-1),height:parsed.subject.executionHeight};
  }
  const before=await views(plan.registrations,'intake-subject.json');
  const after=await views(item.registrations,'issuer-subject.json');
  check(same(before.subject,after.subject)&&BigInt(after.height)>=BigInt(before.height),
    'CURRENT_ACCOUNT_GENERATION');
  const {inspectProductSessionDeviceRegistrationOriginalV4Data:inspect}=await c.load(
    'src/product-session-device-registration-v4.js');
  const registration=inspect(inputs.bytes['registration.json']);
  check(registration.dataOnly===true&&registration.registered===false&&registration.current===false&&
    registration.nativeAdmission===false&&registration.registrationDigest===p.registration,
    'CURRENT_ORIGINAL_REGISTRATION');
}

export {reviewOriginals};

export function pinnedPair({checkRequest,matchDevice}){
const reviewed='347662ab729509dcebf74b3c0a0cd05fa46c92169050c85d7aa13c4661e33ba4';

const service='src/product-pair-session-v4-source.js';
const reader='src/root-current-v3/root-read-current-owner-v3.mjs';
const roles=['root','profile','current','subject'];
const app='com.ynxweb4.wallet.macos';
const network='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const purpose='product-session-device-registered-finalization-source-v4';
function administrative(path){
  check(typeof path==='string'&&resolve(path)===path&&realpathSync(path)===path,'WALLET_PAIR_PATH');
  const info=lstatSync(path);
  check(info.isFile()&&info.nlink===1&&info.uid===0&&[0o400,0o444,0o600].includes(info.mode&0o7777)&&
    info.size>0&&info.size<=32*1024*1024,'WALLET_PAIR_ADMINISTRATIVE_ORIGINAL');
  for(let p=dirname(path);;p=dirname(p)){
    const st=lstatSync(p);
    check(st.isDirectory()&&st.uid===0&&!(st.mode&0o022),'WALLET_PAIR_ADMINISTRATIVE_PARENT');
    if(p==='/')break;
  }
}

function candidate(path,key,table,canonical){
  const raw=file(path).toString(),marker='const '+key+'=Object.freeze([]),owners=';
  const parts=raw.split(marker);
  check(parts.length===2,'WALLET_PAIR_SELECTOR_CHANGED');
  return parts.join('const '+key+'=Object.freeze('+canonical([table])+'),owners=');
}
async function graph(ctx,sdk){
  const complete=inventory(join(sdk,'../..'));
  check(complete.count===10447&&complete.digest==='ecbd06a7b890493c2e6a93e6ef74da4da3725ff807f0fb1805bdac0e526aa9bf','WALLET_PAIR_INSTALL_GRAPH');
  const current=inventory(sdk);
  check(current.count===10433&&current.digest===reviewed,'WALLET_PAIR_GATEWAY_PIN');
  const app=join(sdk,'../../apps/wallet-desktop');
  for(const kind of ['root','current']){
    const path=join(app,'native/original-source-'+kind+'-dirfd.node');
    check(sha(file(path))===ctx.inputs.journals[kind],'WALLET_PAIR_GATEWAY_NATIVE');
  }
  check(sha(file(join(app,'scripts/auth-service/client-scope/wallet-current.mjs')))===
    ctx.inputs.walletCurrentReaderSHA256,'WALLET_PAIR_GATEWAY_CURRENT');
  for(const path of [reader,'product-session-registry.json',
    'scripts/pair-current-commissioning/emit-stable-reviewed-source.mjs',
    'native/original-auth-identity-source-v2-verifier.mjs'])
    check(file(join(sdk,path)).equals(file(join(ctx.sdk,path))),'WALLET_PAIR_SHARED_INPUT');
  return current;
}

async function validate(ctx,request,read,hold,checks){
  const {load,exact,canonical}=ctx;
  checkRequest(ctx,request);
  const {inspectRootReadCurrentPlanDATA}=await load(reader);
  const {inspectRootManifestV2}=await load('native/original-source-root-contract-v2.mjs');
  const {parseProductSessionRegistry,productPlatformBinding}=await load('src/product-session-registry.js');
  const {parsePQAccountAuthorization}=await load('src/pq-wallet-policy.js');
  const {verifyOriginalAuthSourceProfileV2}=await load('native/original-auth-identity-source-v2-verifier.mjs');
  const {inspectProductSessionDeviceRegistrationOriginalV4Data}=await load('src/product-session-device-registration-v4.js');
  const registry=parseProductSessionRegistry(JSON.parse(file(join(ctx.sdk,'product-session-registry.json'))));
  const binding=productPlatformBinding(registry,'wallet','macos');
  const plan=inspectRootReadCurrentPlanDATA(JSON.parse(read(request.rootPlan,1048576))).plan;
  const {node,currentAuthority:a,currentResource:r}=plan;
  const rootRaw=read(plan.manifest,16384);
  const manifest=JSON.parse(read(request.manifest,393216));
  hold(a.producerImage,32*1024*1024);
  exact(manifest,['version','purpose','networkId','registryId','productRegistrySHA256','nodeBindingSHA256',
    'issuedAtMs','expiresAtMs','deviceBindings']);
  const {deviceBindings:devices,issuedAtMs:start,expiresAtMs:end}=manifest;
  check(node.nativeChainId==='6423'&&!/^0+$/.test(node.spki)&&manifest.version==='4'&&
    manifest.purpose==='AUTH-PRODUCT-PAIR-SESSION-ISSUER/v4'&&manifest.networkId===network&&
    manifest.productRegistrySHA256===ctx.inputs.registryDigest&&manifest.nodeBindingSHA256===sha(canonical(node))&&
    Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&end>start&&end-start<=86400000&&
    Array.isArray(devices)&&devices.length===request.subjects.length,'WALLET_PAIR_MANIFEST');
  for(const row of devices)exact(row,['canonicalOwner','deviceId','globalDeviceId','generation','pkA','pkB']);
  const opened=Date.now();
  const verifyRoot=()=>{
    const now=Date.now(),root=inspectRootManifestV2(rootRaw,now);
    check(now>=opened&&now>=start&&now<end&&root.networkId===network&&root.registryId===manifest.registryId&&
      r.networkId===network&&r.registryId===root.registryId&&a.domain===root.purpose&&a.rootChain===network&&
      a.writerIdentity.owner===root.rootOwner&&a.writerIdentity.keyVersion===root.rootRevision&&
      a.writerIdentity.pkA===root.pkA&&a.writerIdentity.pkB===root.pkB,'WALLET_PAIR_ROOT_BINDING');
  };
  verifyRoot();checks.push(verifyRoot);
  const seen=new Set(),profiles=[];
  for(const item of request.subjects){
    const policies={};
    for(const role of roles){
      const raw=JSON.parse(read(item.registrations[role],393216));
      policies[role]=parsePQAccountAuthorization(raw,{chainId:network,nativeChainId:'6423',owner:raw.owner});
    }
    const root=read(item.root,16384),enrollment=read(item.enrollment,393216),profile=read(item.profile,393216);
    const verify=()=>{
      const now=Date.now(),{notBeforeMs,expiresAtMs}=item.registrationWindow;
      check(Number.isSafeInteger(notBeforeMs)&&Number.isSafeInteger(expiresAtMs)&&notBeforeMs>=0&&
        now>=opened&&now>=notBeforeMs&&now<expiresAtMs&&expiresAtMs-notBeforeMs<=30000&&
        new Set(roles.map(k=>policies[k].executionHeight)).size===1,'WALLET_PAIR_REGISTRATION_WINDOW');
      const v=verifyOriginalAuthSourceProfileV2(root,enrollment,profile,item.policy,policies,now);
      const e=v.enrollment;
      check(v.dataOnly===true&&v.nativeAdmission===false&&v.root.networkId===network&&
        e.productId==='wallet'&&e.platform==='macos'&&e.applicationId===app&&
        e.registryDigest===ctx.inputs.registryDigest&&v.profile.selection.runtimeImageBindingV1,
        'WALLET_PAIR_PROFILE');
      return v.profile;
    };
    const selected=verify();checks.push(verify);
    const scope=selected.selection.productSessionDeviceV4RegisteredFinalization;
    const {record}=inspectProductSessionDeviceRegistrationOriginalV4Data(Buffer.from(scope.registrationOriginal));
    matchDevice(devices,record,seen,binding);
    profiles.push({enrollmentSHA256:sha(enrollment),profileSHA256:sha(profile),instanceId:selected.instanceId,
      registrationDigest:scope.expected.registrationDigest});
  }
  check(seen.size===devices.length,'WALLET_PAIR_INCOMPLETE_MAP');
  const entry={manifest:request.manifest,registry,node,rootPlan:plan,storage:request.storage};
  return {entry,profiles};
}

return Object.freeze({graph,validate,candidate,administrative,service,reader});
}
