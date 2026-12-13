// Offline V4 pair-service release worksheet. Neither this tool nor the caller
// can select an active runtime. It never loads the role key or an SDK addon.
import {join,dirname,resolve} from 'node:path';
import {lstatSync,mkdirSync,writeFileSync,realpathSync} from 'node:fs';
import {verifiedWalletReview,inventory,file,sha,check} from '../../commissioning/stage.mjs';
import {reviewed} from './prepare.mjs';

const service='src/product-pair-session-v4-source.js';
const reader='src/root-current-v3/root-read-current-owner-v3.mjs';
const roles=['root','profile','current','subject'];
const app='com.ynxweb4.wallet.macos';
const network='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const purpose='product-session-device-registered-finalization-source-v4';
const fixed=Object.freeze({installed:false,authorized:false,identityIssued:false,
  RootAdmission:false,SourceAdmission:false,finiteCheckpointCompiled:false});
const id=value=>typeof value==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(value);
const pin=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);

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

export function checkRequest(ctx,row){
  // Legacy role receipts explicitly name a different product. The original
  // authorization for this purpose comes from signed enrollment and profile.
  check(row?.purpose!=='wallet-product-session-v2-admission-publisher/v1'&&
    row?.service!=='wallet-product-session-v2'&&row?.productId!=='developer','WALLET_PAIR_ROLE_MISMATCH');
  ctx.exact(row,['version','sdkDigest','gatewayDigest','rootPlan','manifest','storage','subjects']);
  check(row.version===1&&row.sdkDigest===ctx.inputs.stamp.digest&&row.gatewayDigest===reviewed,
    'WALLET_PAIR_GRAPH');
  check(Array.isArray(row.subjects)&&row.subjects.length>0&&row.subjects.length<=4096,'WALLET_PAIR_SUBJECTS');
  ctx.exact(row.storage,['path','namespace']);
  const {path,namespace}=row.storage;
  check(typeof path==='string'&&resolve(path)===path&&path!=='/'&&!/[\x00-\x1f]/.test(path)&&id(namespace),
    'WALLET_PAIR_STORAGE');
  for(const item of row.subjects){
    ctx.exact(item,['policy','root','enrollment','profile','registrations','registrationWindow']);
    check(item.policy?.productId==='wallet'&&item.policy.applicationId===app&&
      item.policy.signatureContract?.purpose===purpose,'WALLET_PAIR_ROLE_MISMATCH');
    ctx.exact(item.registrations,roles);
    ctx.exact(item.registrationWindow,['notBeforeMs','expiresAtMs']);
  }
}

// Called only with a verified signed profile and separately held manifest.
// A global device ID never comes from a device proposal or a public key hash.
export function matchDevice(records,device,seen,binding){
  const index=records.findIndex(d=>d.canonicalOwner===device.canonicalOwner&&d.deviceId===device.deviceId);
  check(index!==-1&&!seen.has(index),'WALLET_PAIR_MAP');
  const source=records[index];
  check(['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback']
    .every(k=>device[k]===binding[k])&&device.networkId===network&&device.revokedAt===null&&
    ['generation','pkA','pkB'].every(k=>device[k]===source[k])&&
    id(source.globalDeviceId)&&source.globalDeviceId.length>=8,'WALLET_PAIR_MAP_BINDING');
  seen.add(index);
}

function candidate(path,key,table,canonical){
  const raw=file(path).toString(),marker='const '+key+'=Object.freeze([]),owners=';
  const parts=raw.split(marker);
  check(parts.length===2,'WALLET_PAIR_SELECTOR_CHANGED');
  return parts.join('const '+key+'=Object.freeze('+canonical([table])+'),owners=');
}
async function graph(ctx,sdk){
  const current=inventory(sdk);
  check(current.count===10428&&current.digest===reviewed,'WALLET_PAIR_GATEWAY_PIN');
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

export async function reviewPair({stage,gateway,requestPath,requestPin,output,approved}){
  check(typeof gateway==='string'&&gateway===resolve(gateway)&&gateway===realpathSync(gateway)&&
    typeof stage==='string'&&stage===resolve(stage)&&stage===realpathSync(stage),'WALLET_PAIR_GRAPH_PATH');
  check(process.getuid()>0&&process.execArgv.includes('--no-addons'),'WALLET_PAIR_NODE');
  const ctx=await verifiedWalletReview(stage);
  const sdk=join(gateway,'packages/wallet-auth');
  const stamp=await graph(ctx,sdk);
  const {load,canonical}=ctx;
  const {holdFile,ref}=await load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const held=[],checks=[];
  function hold(item,max){
    administrative(item.path);
    const h=holdFile(item,{publicOriginal:true,max});held.push(h);return h.bytes;
  }
  function read(item,max){
    const bytes=hold(item,max);
    const raw=canonical(JSON.parse(bytes,(k,v)=>{check(k!=='__proto__','WALLET_PAIR_OBJECT');return v;}));
    check(bytes.equals(Buffer.from(raw)),'WALLET_PAIR_CANONICAL');
    return raw;
  }
  let result,first;
  try{
    check(requestPath&&pin(requestPin),'WALLET_PAIR_INDEPENDENT_INPUT_REQUIRED');
    administrative(requestPath);
    const p=ref(requestPath);
    check(p.sha256===requestPin,'WALLET_PAIR_INPUT_PIN');
    const {entry,profiles}=await validate(ctx,JSON.parse(read(p,1048576)),read,hold,checks);
    const stablePlanSHA256=sha(canonical(entry.rootPlan));
    const files=[
      ['serviceReviewedSource',service,candidate(join(sdk,service),'admittedServiceEntries',entry,canonical)],
      ['readerReviewedSource',reader,candidate(join(sdk,reader),'trustedRootReadCurrentPlans',stablePlanSHA256,canonical)]
    ];
    const cas=[];
    for(const [name,path,text] of files){
      const bytes=Buffer.from(text);
      if(approved)check(hold(approved[name],2097152).equals(bytes),'WALLET_PAIR_REVIEWED_SOURCE_MISMATCH');
      cas.push({path,before:sha(file(join(sdk,path))),after:sha(bytes)});
    }
    await graph(ctx,sdk);
    const current=()=>{for(const h of held)h.current();for(const run of checks)run();};
    current();
    const receipt={...fixed,version:1,stamp,stablePlanSHA256,cas,profiles,requestPin,
      status:approved?'MATCHED_TWO_PROTECTED_SOURCES_ONLY':'PENDING_TWO_INDEPENDENT_REVIEWS'};
    if(!approved){
      const parent=dirname(output),s=lstatSync(parent);
      check(resolve(output)===output&&realpathSync(parent)===parent&&s.isDirectory()&&
        s.uid===process.getuid()&&(s.mode&0o7777)===0o700&&!output.startsWith(resolve(gateway)+'/')&&
        !output.startsWith(resolve(stage)+'/'),'WALLET_PAIR_OUTPUT');
      mkdirSync(output,{mode:0o700});
      const write=(n,raw)=>writeFileSync(join(output,n),raw,{flag:'wx',mode:0o600});
      for(const [name,,text] of files)write(name+'.candidate',text);
      current();write('REVIEW.json',canonical(receipt));current();
    }
    result=receipt;
  }catch(e){first={error:e};}
  finally{for(const h of held.reverse())try{h.close();}catch(e){first??={error:e};}}
  if(first)throw first.error;
  return result;
}

if(import.meta.main){
  try{
    const [stage,gateway,requestPath,requestPin,output,serviceReview,readerReview]=process.argv.slice(2);
    check([4,7,9].includes(process.argv.length),'WALLET_PAIR_USAGE');
    let approved;
    if(process.argv.length===9){
      // Separate source pins come from independent reviews. No command here
      // can insert them into the SDK or replace its release selection.
      const {load}=await verifiedWalletReview(stage);
      const {ref}=await load('scripts/runtime-image-commissioning/protected-inputs.mjs');
      const pair=(spec)=>{
        const i=spec.indexOf('='),sum=spec.slice(0,i),path=spec.slice(i+1);
        check(i===64&&pin(sum),'WALLET_PAIR_REVIEW_PIN');administrative(path);
        const f=ref(path);check(f.sha256===sum,'WALLET_PAIR_REVIEW_PIN');return f;
      };
      check(output==='--verify','WALLET_PAIR_USAGE');
      approved={serviceReviewedSource:pair(serviceReview),readerReviewedSource:pair(readerReview)};
    }
    console.log(JSON.stringify(await reviewPair({stage,gateway,requestPath,requestPin,output,approved})));
  }catch(e){
    const code=typeof e?.code==='string'&&/^[A-Z0-9_]+$/.test(e.code)?e.code:'WALLET_PAIR_REFUSED';
    console.error(JSON.stringify({...fixed,code}));process.exitCode=1;
  }
}
