// Unprivileged comparison only. No credentials, network, service control,
// daemon journal, SDK admission, installer invocation or write endpoint.
import {lstatSync,realpathSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {check,file,sha} from '../../commissioning/stage.mjs';
import {registrations} from '../../delta/current-device/scope.mjs';
import {service,normalized} from '../installer-1219/graph.mjs';
import {loadTransferCodecs,prepareCurrentTransferReader} from '../transfer-current-1219/reader.mjs';
import {limits,pin} from '../transfer-current-1219/data.mjs';
import {immutable} from '../attach-current-1219/protection.mjs';
import {verifyOutput} from '../attach-current-1219/build.mjs';
import {directory,format,locations,decode,holdSelected} from '../attach-current-1219/selection.mjs';
import ops from './install.cjs';

const delivery=resolve(import.meta.dirname,'../../../../../../../build-dec19/current-attachment-01');
const gateway=join(delivery,'host-01/release'),review=join(delivery,'review-01');
const receiving=join(service,'reader');
const guardedFiles='packages/wallet-auth/scripts/runtime-image-commissioning/protected-inputs.mjs';
const guardedDigest='2e7e8c1f2312a9443de94444c536451a6d5ef42da8c30606eb03c8a2631e64af';
const roles=['root','profile','current','subject'];
const sources=['serviceReviewedSource','readerReviewedSource'];
const casPaths=['src/product-pair-session-v4-source.js','src/root-current-v3/root-read-current-owner-v3.mjs'];
const same=(a,b)=>ops.canonical(a)===ops.canonical(b);
function verifyFiles(){
  check(process.getuid()>0&&process.getuid()===process.geteuid()&&
    process.getgid()===process.getegid()&&process.execArgv.includes('--no-addons')&&
    process.execArgv.includes('--no-global-search-paths')&&sha(file(process.execPath))===ops.binary,
    'CURRENT_REVIEW_HOST');
  for(const p of [delivery,review,gateway]){
    const s=lstatSync(p);
    check(realpathSync.native(p)===p&&s.isDirectory()&&[0,process.getuid()].includes(s.uid)&&
      !(s.mode&0o022),'CURRENT_REVIEW_LAYOUT');
  }
  for(const [name,pin] of Object.entries(ops.tools)){
    const p=join(review,name),st=lstatSync(p);
    check(st.isFile()&&st.nlink===1&&[0,process.getuid()].includes(st.uid)&&
      !(st.mode&0o022)&&realpathSync.native(p)===p&&sha(file(p))===pin,'CURRENT_PAIR_TOOL');
  }
}
export async function fixedReview(){
  verifyFiles();
  const {sdk,release}=verifyOutput(gateway);
  check(sdk.sha256===ops.gateway&&release.sha256===ops.release&&
    sha(file(join(gateway,guardedFiles)))===guardedDigest,'CURRENT_REVIEW_IMAGE');
  const mod=await import(pathToFileURL(join(review,'pair-release.mjs')));
  verifyFiles();
  return mod;
}
function verifyReader(){
  immutable(service);
  const {map}=normalized(service,true,true);
  for(const [rel,[kind]] of map)if(kind!=='l')immutable(join(service,rel));
  check(sha(file(join(receiving,guardedFiles)))===guardedDigest,'CURRENT_READER_FILES');
}
export function comparisonResult(result,p,original){
  const {item,profile}=original;
  check(result.status==='MATCHED_TWO_PROTECTED_SOURCES_ONLY'&&result.version===1&&
    result.installed===false&&result.authorized===false&&result.identityIssued===false&&
    result.RootAdmission===false&&result.SourceAdmission===false&&result.finiteCheckpointCompiled===false&&
    result.stamp.count===10433&&result.stamp.digest===ops.gateway&&result.requestPin===p.pair&&
    pin(result.stablePlanSHA256)&&result.cas.length===2&&
    sources.every((name,i)=>result.cas[i].path===casPaths[i]&&result.cas[i].after===p[name]&&
      pin(result.cas[i].before)&&result.cas[i].before!==p[name]),'CURRENT_PAIR_REVIEW');
  const matching=result.profiles.filter(v=>v.registrationDigest===p.registration);
  check(matching.length===1&&matching[0].instanceId===profile.instanceId&&
    matching[0].profileSHA256===item.profile.sha256&&matching[0].enrollmentSHA256===item.enrollment.sha256,
    'CURRENT_PAIR_PROFILE');
}
function selectionContract(digest){
  check(ops.directory===directory&&ops.fmt===format&&same(ops.locations(digest),locations(digest)),
    'CURRENT_LOCATIONS');
}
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

async function verifyPair(reviewAPI,files,lease,p,result){
  const work=ops.staged(p);
  const approved=Object.fromEntries(sources.map(name=>{
    const ref=files.ref(join(work,name+'.data'));
    check(ref.sha256===p[name],'CURRENT_APPROVED_SOURCE');
    return [name,ref];
  }));
  lease.current();
  // The fixed module's approved branch only compares. Never call its candidate
  // producer, include a user-provided output path or load the reviewed bytes.
  const receipt=await reviewAPI.reviewPair({stage:receiving,gateway,requestPath:join(work,'pair.json'),
    requestPin:p.pair,output:'--verify',approved:Object.freeze(approved)});
  comparisonResult(receipt,p,result.original);
  lease.current();
}
async function inspectPair(lease,handles,files,p,inputs,result){
  const paths=ops.destinations(p.registration),observed=ops.state(paths);
  if(observed!=='both-present')return {...limits,state:'UNKNOWN',queryOnly:true,observed};
  const marker=lstatSync(paths.attempt);
  check(marker.isFile()&&marker.nlink===1&&marker.uid===0&&marker.gid===0&&
    (marker.mode&0o7777)===0o600&&marker.size>0&&marker.size<=512,'CURRENT_ATTEMPT');
  ops.noACL(paths.attempt);
  const bytes=lease.hold(paths.index,4096),row=decode(bytes,p.registration,files);
  const {transfer,...actual}=row;
  check(same(actual,result.intake.selection)&&transfer.sha256===p.transfer&&
    lease.hold(paths.transfer,65536).equals(inputs.bytes['transfer.data']),'CURRENT_STORED_ORIGINAL');
  const reader=await prepareCurrentTransferReader(receiving);
  const held=holdSelected(p.registration,files,reader);
  handles.push(held);
  held.current();
  return {...limits,state:'stored-originals-match',queryOnly:true,transferSHA256:p.transfer,indexSHA256:sha(bytes)};
}
export async function run(args){
  const [mode,...raw]=args;
  if(mode==='locate'){
    const p=ops.pins(raw);
    selectionContract(p.registration);
    return Buffer.from(ops.canonical({...limits,staging:ops.staged(p),...locations(p.registration)}));
  }
  const inspecting=mode==='inspect';
  check((inspecting||mode==='review')&&process.platform==='darwin'&&process.arch==='arm64'&&
    process.execPath===ops.node&&process.umask()===0o077&&process.getuid()>0&&
    process.execArgv.join(' ')==='--no-addons --no-global-search-paths --disable-sigusr1'&&
    ops.cleanEnvironment(process.env,process.getuid()),'CURRENT_REVIEW_USAGE');
  const expected=inspecting?raw.shift():undefined;
  check(!inspecting||pin(expected),'CURRENT_REVIEW_DIGEST');
  const p=ops.pins(raw);
  selectionContract(p.registration);
  verifyReader();
  const api=await fixedReview(),runtime=await loadTransferCodecs(receiving);
  const lease=ops.retained(),handles=[lease];
  let output,first;
  try{
    const inputs=ops.readInputs(lease,p),result=ops.compare(inputs,p);
    const descriptor=Buffer.from(ops.canonical(result.descriptor));
    if(inspecting){
      // After expiry, compare historical bytes only. Never create a fresh
      // source, prove a current session or infer that an operation did not occur.
      const receipt=lease.hold(ops.receiptPath(p),8192);
      check(sha(receipt)===expected&&receipt.equals(descriptor),'CURRENT_REVIEW_DIGEST');
      output=Buffer.from(ops.canonical(await inspectPair(lease,handles,runtime.files,p,inputs,result)));
    }else{
      const now=ops.guardTime(result.original.start,result.original.end);
      now();
      check(ops.state(ops.destinations(p.registration))==='neither-observed','CURRENT_INSPECT_ONLY');
      await reviewOriginals(runtime,lease,handles,inputs,p,result);
      await verifyPair(api,runtime.files,lease,p,result);
      check(ops.state(ops.destinations(p.registration))==='neither-observed','CURRENT_INSPECT_ONLY');
      verifyFiles();
      verifyOutput(gateway);
      now();
      output=descriptor;
    }
    for(const h of handles)h.current();
  }catch(error){first=error;}
  for(const h of handles.reverse())try{h.close();}catch(error){first??=error;}
  if(first)throw first;
  return output;
}
if(import.meta.main){
  try{
    const output=await run(process.argv.slice(2));
    process.stdout.write(output);
    if(JSON.parse(output).state==='UNKNOWN')process.exitCode=2;
  }catch(error){
    const code=/^[A-Z0-9_]{2,80}$/.test(error?.code)?error.code:'CURRENT_TRANSFER_UNRESOLVED';
    console.error(JSON.stringify({...limits,state:'UNKNOWN',code}));
    process.exitCode=2;
  }
}
