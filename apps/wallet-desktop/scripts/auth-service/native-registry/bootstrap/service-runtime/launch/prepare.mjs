// Materialize only a new, independently reviewable current-service image.
// Does not install, approve, create a journal or call any Native/key API.
import fs from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {exact,bytes,node,h,pinnedParent,stamp} from '../pins.mjs';
import {checkBase,source,route,packageDir,one,roleHost,routeSource,transitionFiles,coldFiles,lookupFiles} from './templates.mjs';
import {verifiedWalletReview} from '../../../../commissioning/stage.mjs';
import {prepareSource,checkWindow} from '../../../../commissioning/source.mjs';
import {reviewTransition} from '../../../../commissioning/transition.mjs';
import {deriveDeviceSelection} from '../../../../delta/current-device/issuer-input.mjs';
const auth=resolve(import.meta.dirname,'../../../..');
const check=exact;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)&&!/^0+$/.test(x);
const checked=(p,pin)=>bytes(join(auth,p),pin);
const output=(path,b)=>fs.writeFileSync(path,b,{mode:0o400,flag:'wx'});
const noGrant={installed:false,issued:false,started:false,admitted:false,authorized:false};
function trustedSources(){
  checked('commissioning/stage.mjs','21ee275dbcc2a66d8514510476c732be54d50e4838899b6f95d07cd015f448c0');
  checked('commissioning/transition.mjs','5c9b1f737b429f1d2669f00dcef8d22dcbf2f78524de3489091a483ac928de47');
  checked('commissioning/source.mjs','b389608e1989d2361bf7217e08bada98aaa11921e91fb4aed0c71e6fd4158506');
  checked('delta/current-device/scope.mjs','47d5ec92861fc01f6ac0fb1a2343bf8dc9581fea9872138b2e7ca5f46262e944');
  checked('delta/current-device/issuer-input.mjs','fe73e0d69bf50ae7773dd9defb808ebc057517f6765f4016dd099b78900b3b48');
}
function admin(p){
  check(typeof p==='string'&&resolve(p)===p&&fs.realpathSync(p)===p,'CURRENT_ADMIN_PATH');
  const s=fs.lstatSync(p);
  check(s.uid===0&&s.gid===0&&s.isFile()&&s.nlink===1&&(s.mode&0o7777)===0o444,'CURRENT_ADMIN_REQUIRED');
  for(let d=dirname(p);;d=dirname(d)){
    const a=fs.lstatSync(d);check(a.isDirectory()&&a.uid===0&&!(a.mode&0o022),'CURRENT_ADMIN_PARENT');
    if(d==='/')break;
  }
}
function operator(c,api){
  const held=new Map();
  function read(pin,max){
    check(pin&&hash(pin.sha256)&&Number.isSafeInteger(pin.bytes)&&pin.bytes>0&&pin.bytes<=max&&
      pin.uid===0&&pin.gid===0&&pin.mode===0o444,'CURRENT_ADMIN_PIN');
    admin(pin.path);
    const k=c.canonical(pin);
    if(!held.has(k))held.set(k,api.holdFile(pin,{publicOriginal:true,max}));
    const b=held.get(k).bytes;
    const raw=c.canonical(JSON.parse(b.toString(),(key,v)=>{
      check(!['__proto__','constructor','prototype'].includes(key),'CURRENT_ADMIN_OBJECT');return v;
    }));
    check(b.equals(Buffer.from(raw)),'CURRENT_ADMIN_CANONICAL');return raw;
  }
  const start=Date.now(),mono=performance.now();let floor=start;
  function now(){
    for(const handle of held.values())handle.current();
    const raw=Date.now(),elapsed=performance.now()-mono;
    check(raw>=floor&&elapsed>=0,'CURRENT_ADMIN_CLOCK');floor=raw;return Math.max(raw,Math.ceil(start+elapsed));
  }
  return {read,doc:(p,n)=>JSON.parse(read(p,n)),now,close(){
    let first;
    for(const handle of [...held.values()].reverse())try{handle.close();}catch(e){first??={error:e};}
    if(first)throw first.error;
  }};
}
async function derive(c,a,base,d){
  const obj=(pin,cap)=>a.doc(pin,cap);
  if(base.role==='device'){
    const req=obj(d.selection,65536);
    c.exact(req,['version','decision','purpose','serviceDigest','sdkDigest','packet','inputs','notBeforeMs','expiresAtMs']);
    check(req.version==='YNX-WALLET-DEVICE-RELEASE/v1'&&req.decision==='approved'&&req.purpose===base.version.purpose&&
      req.sdkDigest===c.inputs.stamp.digest&&req.serviceDigest===base.version.graph&&
      ['custody','route','routeDecision'].every(key=>c.canonical(req.inputs[key])===c.canonical(d[key])),
      'CURRENT_DEVICE_APPROVAL');
    checkWindow(req,a.now(),86400000);
    const packet=obj(req.packet,4194304);
    check(packet.mode==='current','CURRENT_DEVICE_MODE');
    const result=await deriveDeviceSelection(c,packet,req.inputs,obj,a.now());
    check(result.role==='current'&&result.uid===base.version.uid&&result.table==='admittedSourceServices','CURRENT_DEVICE_ROLE');
    const entry=result.entry;
    const profile=JSON.parse(Buffer.from(JSON.parse(packet.profileRaw).body,'base64url').toString());
    return {entry,review:{sourceId:entry.sourceId,profiles:[{profileDigest:h(packet.profileRaw),
      minimumFloor:profile.minimumFloor,minimumSequence:profile.minimumSequence,expiresAtMs:profile.expiresAtMs,
      head:h(c.canonical(profile.selection.productSessionDeviceV4))}]}};
  }
  const req=obj(d.selection,1048576);
  c.exact(req,['version','sdkDigest','mode','request']);
  check(req.version===1&&req.sdkDigest===c.inputs.stamp.digest&&req.mode==='current','CURRENT_FINAL_APPROVAL');
  const ctx={...c,read:a.read,finalChecks:[],assertAdministrativePath:admin};
  const {current:entry,review}=await prepareSource(ctx,req.request,'current');
  for(const fence of ctx.finalChecks)fence();
  return {entry,review};
}
async function validate(c,a,base,d){
  c.exact(d,['version','decision','purpose','mode','sdkDigest','serviceDigest','selection','route','routeDecision',
    'firstFinal','custody','transition','terminal','notBeforeMs','expiresAtMs']);
  const v=base.version;
  check(d.version==='YNX-WALLET-CURRENT-RELEASE/v1'&&d.decision==='approved'&&
    d.purpose===v.purpose&&d.serviceDigest===v.graph&&d.sdkDigest===c.inputs.stamp.digest&&
    typeof d.firstFinal==='boolean'&&(!d.firstFinal||base.role==='final')&&['transition','serve','lookup'].includes(d.mode),
    'CURRENT_ADMIN_SCOPE');
  checkWindow(d,a.now(),86400000);
  const {entry,review}=await derive(c,a,base,d);
  const p=review.profiles[0];
  check(entry.version===2&&entry.profiles.length===1&&review.profiles.length===1&&entry.sourceId===review.sourceId&&
    entry.profiles[0].sha256===p.profileDigest&&entry.policy.signatureContract.purpose===v.purpose&&
    entry.policy.productId==='wallet'&&entry.policy.applicationId==='com.ynxweb4.wallet.macos'&&
    entry.node.nativeChainId==='6423'&&hash(entry.node.spki)&&hash(entry.policy.spki),'CURRENT_ADMIN_ROLE');
  check(d.custody.path===join(v.storage,'use-approval.json')&&d.route.path===join(v.storage,'routes.json')&&
    d.routeDecision.path===join(v.storage,'route-review.json'),'CURRENT_ADMIN_FILES');
  const release=a.doc(d.custody,16384),plan=release.plan;
  c.exact(release,['version','plan','action','approved','notBeforeMs','expiresAtMs','proposalSHA256','emptyDirectoryCTimeNs']);
  checkWindow(release,a.now(),86400000);
  check(release.version===1&&release.approved===true&&release.action==='use-sealed-pair'&&
    hash(release.proposalSHA256)&&release.emptyDirectoryCTimeNs===null&&plan.purpose===v.purpose&&
    plan.role==='current'&&plan.directory.path===join(v.storage,'sealed')&&plan.directory.uid===v.uid&&
    plan.directory.gid===v.uid&&plan.directory.mode===0o700,'CURRENT_ADMIN_CUSTODY');
  for(const key of ['A','B']){
    const ref=entry.currentKeys[key];
    check(ref.path===join(plan.directory.path,key+'.sealed')&&ref.uid===v.uid&&ref.gid===v.uid&&
      ref.bytes===(key==='A'?82:178)&&ref.mode==='0600'&&ref.device===plan.directory.device,'CURRENT_ADMIN_KEY_REF');
  }
  const routeMap=a.doc(d.route,2048),reviewed=a.doc(d.routeDecision,2048);
  c.exact(routeMap,['version','endpoint','registryDigest','spki','finalDigest','issuedAtMs','expiresAtMs',...(d.firstFinal?[]:['deviceDigest'])]);
  check(routeMap.version===(d.firstFinal?'YNX-WALLET-FINAL-FIRST/v1':'YNX-WALLET-DEVICE-ROUTES/v1')&&
    routeMap.endpoint===entry.policy.endpoint&&routeMap.registryDigest===c.inputs.registryDigest&&
    routeMap.spki===entry.policy.spki&&routeMap[base.role+'Digest']===p.profileDigest&&hash(routeMap.finalDigest)&&
    (d.firstFinal||(hash(routeMap.deviceDigest)&&routeMap.deviceDigest!==routeMap.finalDigest)),'CURRENT_ADMIN_ROUTES');
  checkWindow({notBeforeMs:routeMap.issuedAtMs,expiresAtMs:routeMap.expiresAtMs},a.now(),86400000);
  check(c.canonical(reviewed)===c.canonical({version:'YNX-WALLET-ROUTE-DECISION/v1',routesSHA256:d.route.sha256,
    endpointSPKI:routeMap.spki,serviceRole:base.role,decision:'approved'}),'CURRENT_ROUTE_UNREVIEWED');
  const change=a.doc(d.transition,8192);
  const marker=h(c.canonical({profileDigest:p.profileDigest,sequence:change.sequence}));
  check(change.journalPath===join(v.storage,'transitions',marker),'CURRENT_ADMIN_JOURNAL');
  if(d.mode==='transition'){
    check(d.terminal===null,'CURRENT_ADMIN_PREVIOUS');
    reviewTransition(change,review,a.now());
    return {entry};
  }
  c.exact(change,['version','sourceId','profileDigest','status','sequence','floor','head','previousDigest','issuedAtMs','expiresAtMs','journalPath']);
  check(change.version===1&&change.profileDigest===p.profileDigest&&change.sourceId===entry.sourceId&&
    change.head===p.head&&Number.isSafeInteger(change.sequence)&&change.sequence>=p.minimumSequence&&
    Number.isSafeInteger(change.floor)&&change.floor>=p.minimumFloor&&change.floor<=change.sequence&&
    Number.isSafeInteger(change.issuedAtMs)&&Number.isSafeInteger(change.expiresAtMs)&&
    change.issuedAtMs>=0&&change.issuedAtMs<=a.now()&&change.expiresAtMs>change.issuedAtMs&&
    change.expiresAtMs-change.issuedAtMs<=86400000&&change.expiresAtMs<=p.expiresAtMs&&
    (change.status==='active'?change.previousDigest===''&&change.sequence===p.minimumSequence:
      ['revoked','retired'].includes(change.status)&&hash(change.previousDigest)&&change.sequence>p.minimumSequence),
    'CURRENT_ADMIN_ORIGINAL');
  if(d.mode==='lookup'){
    check(d.terminal===null,'CURRENT_ADMIN_NO_CALLER_RESULT');
    return {entry};
  }
  const terminal=a.doc(d.terminal,8192);
  c.exact(terminal,['version','marker','sequence','recordDigest']);
  // A prior operation is historical only. Its original approval need not
  // still be live. The current service and independent authorization must be.
  check(change.status==='active'&&change.sourceId===entry.sourceId&&change.profileDigest===p.profileDigest&&
    change.sequence===p.minimumSequence&&change.head===p.head&&terminal.version===1&&
    terminal.marker===d.transition.sha256&&terminal.sequence===change.sequence&&hash(terminal.recordDigest),
    'CURRENT_ADMIN_TERMINAL');
  return {entry,record:{profileDigest:p.profileDigest,sequence:terminal.sequence,recordDigest:terminal.recordDigest}};
}
export function approvalFence(c,base,pin){
  const path='src/sealed-release.mjs';
  const raw=bytes(join(base.sdk,path)).toString();
  // Hold the independent deployment decision before the first wrapping
  // request and throughout the original role's custody and service window.
  let text=one(raw,'    let floor=d.notBeforeMs;',`    const activation=holdFile(${c.canonical(pin)},{publicOriginal:true,max:65536});
    let floor=d.notBeforeMs;
    const launchDecision=JSON.parse(activation.bytes);
    const start=Date.now(),mono=performance.now();`);
  text=one(text,'    current();\n    return {plan,',`    try{current();}catch(error){activation.close();throw error;}
    return {plan,`);
  text=one(text,'      held.current();',`      held.current();activation.current();
      const when=Date.now(),duration=performance.now()-mono;
      ok(when>=start&&duration>=0&&when>=launchDecision.notBeforeMs&&
        Math.max(when,start+duration)<launchDecision.expiresAtMs,'ACTIVATION_WITHDRAWN');`);
  text=one(text,'close:()=>held.close(),proposalSHA256:',`close:()=>{try{activation.close();}finally{held.close();}},proposalSHA256:`);
  return {[path]:text};
}
export function projection(src,leaves){
  const rows=[],seen=new Set();
  const visit=rel=>{
    const p=join(src,rel);
    if(!Object.hasOwn(leaves,rel)&&fs.lstatSync(p).isDirectory()){
      const items=fs.readdirSync(p);
      for(const k of Object.keys(leaves))if(dirname(k)===rel&&!items.includes(k.split('/').at(-1)))items.push(k.split('/').at(-1));
      for(const child of items.sort())visit(join(rel,child));
    }else{
      const b=Object.hasOwn(leaves,rel)?Buffer.from(leaves[rel]):bytes(p);
      seen.add(rel);rows.push([rel,b.length,h(b)]);
    }
  };
  visit('');check(Object.keys(leaves).every(k=>seen.has(k)),'CURRENT_LAUNCH_LOCATION');
  return {files:rows.length,sha256:h(JSON.stringify(rows))};
}
async function build(c,a,base,d,pin,out){
  const checks=async()=>validate(c,a,base,d);
  const held=await checks();
  const selected=one(bytes(join(base.sdk,source)).toString(),'const admittedSourceServices=Object.freeze([]);',
    'const admittedSourceServices=Object.freeze(JSON.parse('+JSON.stringify(c.canonical([held.entry]))+'));');
  const files={[source]:selected,[route]:routeSource(base,d.firstFinal),...approvalFence(c,base,pin),
    ...(d.mode==='serve'?coldFiles(base,selected,held.record):
      d.mode==='lookup'?lookupFiles(c,base,selected,d.transition):await transitionFiles(c,base,d.transition))};
  const host=roleHost(base,d.mode);
  const leaves=Object.fromEntries(Object.entries(files).map(([k,b])=>[join(packageDir,k),b]));
  const graph=projection(base.release,leaves);
  const same=async()=>{
    check(c.canonical(held)===c.canonical(await checks()),'CURRENT_LAUNCH_RECHECK');
    a.now();
  };
  await same();
  const uid=base.version.uid;
  const selection=c.canonical({version:1,action:'use-sealed-pair',approval:d.custody,role:'current',
    serviceUid:uid,serviceGid:uid,releaseDigest:graph.sha256});
  fs.mkdirSync(out,{mode:0o700});
  const dst=join(out,'release');
  fs.cpSync(base.release,dst,{recursive:true,force:false,errorOnExist:true,mode:fs.constants.COPYFILE_FICLONE,
    filter:p=>!Object.hasOwn(leaves,p.slice(base.release.length+1))});
  for(const [rel,body] of Object.entries(leaves))output(join(dst,rel),body);
  output(join(out,'host.mjs'),host);
  output(join(out,'selection.json'),selection);
  const actual=stamp(dst);
  check(actual.files===graph.files&&actual.sha256===graph.sha256&&stamp(base.release).sha256===base.version.graph&&
    h(bytes(join(out,'host.mjs')))===h(host)&&h(bytes(join(out,'selection.json')))===h(selection),'CURRENT_LAUNCH_GRAPH_CHANGED');
  await same();
  return {version:1,role:base.role,mode:d.mode,stage:'uninstalled-current-candidate',release:actual,
    hostSHA256:h(host),selectionSHA256:h(selection),approvalSHA256:pin.sha256,operatorSHA256:d.transition.sha256,
    ...noGrant};
}
export async function prepare(stage,sourceRoot,role,path,approved,out){
  check(process.getuid()>0&&process.getuid()===process.geteuid()&&process.execArgv.includes('--no-addons'),'CURRENT_LAUNCH_PROCESS');
  bytes(process.execPath,node);trustedSources();
  pinnedParent(dirname(out));pinnedParent(sourceRoot);
  check(resolve(out)===out&&!fs.existsSync(out)&&![stage,sourceRoot].some(root=>out.startsWith(root+'/')),'CURRENT_LAUNCH_TARGET');
  const base=checkBase(sourceRoot,role);
  const c=await verifiedWalletReview(stage);
  check(path&&hash(approved),'CURRENT_INDEPENDENT_DECISION_REQUIRED');
  admin(path);
  const api=await c.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const pin=api.ref(path);
  check(pin.sha256===approved,'CURRENT_ADMIN_MISMATCH');
  const a=operator(c,api);
  let failure,result;
  try{
    const d=a.doc(pin,65536);
    result=await build(c,a,base,d,pin,out);
  }catch(error){failure={error};}
  try{a.close();}catch(error){failure??={error};}
  if(failure)throw failure.error;
  output(join(out,'UNINSTALLED.json'),c.canonical(result));return result;
}
if(import.meta.main)try{
  const [stage,dir,role,out,path,pin]=process.argv.slice(2);
  check([6,8].includes(process.argv.length),'CURRENT_LAUNCH_USAGE');
  console.log(JSON.stringify(await prepare(stage,dir,role,path,pin,out)));
}catch(e){
  const code=/^[A-Z0-9_]+$/.test(e?.code)?e.code:'CURRENT_LAUNCH_FAILED';
  console.error(JSON.stringify({...noGrant,code}));process.exitCode=1;
}
