'use strict';
// Privileged entry: Node builtins only. Do not load SDK, project files,
// worker scripts or code selected by a dossier. See the fixed launcher.
const fs=require('node:fs');
const {join,dirname}=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const base='/Library/Application Support/YNX Wallet QA';
const directory=join(base,'Client Current'),review=join(base,'Client Current Review');
const node=join(base,'Client Intake/node'),program=join(review,'install.cjs');
const binary='af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd';
const graph='bbf7a3679eb30b9492e6d39f81b2c7a0462a9b4bbc94ad5bca966885979cab28';
const registry='5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6';
const sdk='9d50b939c79c448903c2389a700bf16b13020e9ca851d75a2944ca4297dc30a6';
// Current-attachment/01 only. Receipt fields and CLI arguments cannot select a gateway.
const gateway='347662ab729509dcebf74b3c0a0cd05fa46c92169050c85d7aa13c4661e33ba4';
const release='ecbd06a7b890493c2e6a93e6ef74da4da3725ff807f0fb1805bdac0e526aa9bf';
const tools=Object.freeze({
  'stage.mjs':'21ee275dbcc2a66d8514510476c732be54d50e4838899b6f95d07cd015f448c0',
  'pair-release.mjs':'b9fe3a77bf3501dfb7489ac0c9bbdcd10fe29691738c93d67b1066508be9e428'
});
const application='com.ynxweb4.wallet.macos',finalPurpose='product-session-device-registered-finalization-source-v4';
const fmt='YNX-WALLET-CURRENT-ORIGINAL/1';
const custody='YNX-WALLET-INTAKE-CURRENT-DATA/v1';
const limits=Object.freeze({authorized:false,currentObserved:false,registered:false,
  approved:false,transactionAuthorized:false,retryAuthorized:false,maySign:false});
const F=fs.constants;
function check(ok,code){if(!ok)throw Object.assign(Error(code),{code});}
const sha=b=>createHash('sha256').update(b).digest('hex');
const pin=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)&&!/^0+$/.test(x);
function canonical(v){
  if(v===null||typeof v==='boolean'||typeof v==='string'||Number.isSafeInteger(v))return JSON.stringify(v);
  if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
  check(v&&Object.getPrototypeOf(v)===Object.prototype&&!Object.hasOwn(v,'__proto__'),'CURRENT_ENCODING');
  return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
}
function document(raw,stdout=false){
  const parsed=JSON.parse(raw.toString('utf8'));
  const original=stdout?JSON.stringify(parsed):canonical(parsed);
  check(raw.equals(Buffer.from(original))||stdout&&raw.equals(Buffer.from(original+'\n')),'CURRENT_ENCODING');
  return parsed;
}
function decode(value){
  check(typeof value==='string'&&value.length>0,'CURRENT_BASE64');
  const raw=Buffer.from(value,'base64url');
  check(raw.toString('base64url')===value,'CURRENT_BASE64');
  return raw;
}
function pins(args){
  check(args.length===6&&args.every(pin)&&new Set([...args,gateway,release]).size===8,'CURRENT_INDEPENDENT_PINS');
  const [plan,pair,registration,transfer,serviceReviewedSource,readerReviewedSource]=args;
  return Object.freeze({plan,pair,registration,transfer,serviceReviewedSource,readerReviewedSource,gateway,release});
}
function locations(registration){
  check(pin(registration),'CURRENT_REGISTRATION');
  return {index:join(directory,registration+'.json'),transfer:join(directory,registration+'.data')};
}
const staged=p=>join(review,sha(canonical(p)));
const receiptPath=p=>join(staged(p),'review.json');
function destinations(registration){
  const paths=locations(registration);
  return {...paths,attempt:join(review,registration+'.attempt')};
}
function cleanEnvironment(env,uid){
  // Darwin may set this informational numeric encoding in a clean exec.
  const {__CF_USER_TEXT_ENCODING:encoding,...rest}=env;
  return (encoding===undefined||/^0x[0-9a-f]{1,8}:0x[0-9a-f]{1,8}:0x[0-9a-f]{1,8}$/i.test(encoding)&&
    Number(encoding.split(':')[0])===uid)&&
    same(rest,{HOME:'/var/empty',PATH:'/usr/bin:/bin',LC_ALL:'C',TZ:'UTC'});
}
const fixed=Object.freeze({'activation.json':4096,'issuer-check.json':4096,'capture.json':4096,
  'history.json':8192,'transfer.data':65536,'plan.json':65536,'pair.json':1048576,
  'registration.json':16384,'profile.json':393216,'manifest.json':393216,
  'intake-subject.json':393216,'issuer-subject.json':393216,
  'serviceReviewedSource.data':2097152,'readerReviewedSource.data':2097152});
const frozen=path=>fs.lstatSync(path,{bigint:true});
const dirStamp=s=>[s.dev,s.ino,s.birthtimeNs,s.uid,s.gid,s.mode].join('/');
const stamp=s=>[dirStamp(s),s.ctimeNs,s.mtimeNs,s.size,s.nlink].join('/');
function noACL(path){
  const result=execFileSync('/bin/ls',['-ldne',path],{encoding:'utf8',cwd:'/',
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:3000,maxBuffer:65536}).trimEnd();
  check(result&&!result.includes('\n')&&!result.split(' ')[0].includes('+'),'CURRENT_ACL');
}
function protectedDir(path,privateGroup=false){
  check(fs.realpathSync.native(path)===path,'CURRENT_ALIAS');
  const s=frozen(path);
  check(s.isDirectory()&&s.uid===0n&&!(s.mode&0o7022n),'CURRENT_DIRECTORY');
  if(privateGroup)check(s.gid>0n&&[0o710n,0o750n].includes(s.mode&0o7777n),'CURRENT_RESTRICTED_GROUP');
  noACL(path);
  return dirStamp(s);
}
function retained(){
  const files=[],dirs=new Map();
  let closed=false,closeError;
  function directory(path,restricted=false){
    check(!closed,'CURRENT_CLOSED');
    for(let p=path;;p=dirname(p)){
      const old=dirs.get(p),required=old?.required||p===path&&restricted;
      if(!old||old.required!==required){
        const id=protectedDir(p,required);
        check(!old||id===old.id,'CURRENT_DIRECTORY_CHANGED');
        dirs.set(p,{id,required});
      }
      if(p==='/')break;
    }
    return dirs.get(path).id;
  }
  function hold(path,max,mode=0o444,hashOnly=false){
    check(!closed,'CURRENT_CLOSED');
    directory(dirname(path));
    const st=frozen(path);
    check(st.isFile()&&st.nlink===1n&&st.uid===0n&&st.gid===0n&&(st.mode&0o7777n)===BigInt(mode)&&
      st.size>0n&&st.size<=BigInt(max)&&fs.realpathSync.native(path)===path,'CURRENT_FILE');
    noACL(path);
    const fd=fs.openSync(path,F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK);
    const id=stamp(st);
    files.push({path,fd,id});
    check(stamp(fs.fstatSync(fd,{bigint:true}))===id,'CURRENT_FILE_CHANGED');
    const limit=Number(st.size)+1;
    const raw=Buffer.alloc(hashOnly?Math.min(limit,262144):limit);
    const digest=hashOnly&&createHash('sha256');
    let size=0;
    while(size<limit){
      const offset=hashOnly?0:size;
      const n=fs.readSync(fd,raw,offset,Math.min(raw.length-offset,limit-size),size);
      if(n===0)break;
      if(hashOnly)digest.update(raw.subarray(0,n));
      size+=n;
    }
    check(size===Number(st.size)&&stamp(fs.fstatSync(fd,{bigint:true}))===id&&
      stamp(frozen(path))===id,'CURRENT_FILE_CHANGED');
    return hashOnly?digest.digest('hex'):raw.subarray(0,size);
  }
  function current(){
    check(!closed,'CURRENT_CLOSED');
    for(const [path,{id}] of dirs)check(dirStamp(frozen(path))===id&&fs.realpathSync.native(path)===path,
      'CURRENT_DIRECTORY_CHANGED');
    for(const {path,fd,id} of files)check(stamp(fs.fstatSync(fd,{bigint:true}))===id&&stamp(frozen(path))===id,
      'CURRENT_FILE_CHANGED');
  }
  function close(){
    if(closeError)throw closeError;
    if(closed)return;
    closed=true;
    let first;
    for(const {fd} of files.reverse())try{fs.closeSync(fd);}catch(cause){first??=cause;}
    if(first){closeError=first;throw first;}
  }
  return {hold,directory,current,close};
}
function readInputs(lease,p){
  const work=staged(p);
  lease.directory(review,true);
  const destination=lease.directory(directory,true);
  const originals=lease.directory(work,true);
  const bytes={},hashes={};
  for(const [name,max] of Object.entries(fixed)){
    const raw=lease.hold(join(work,name),max);
    bytes[name]=raw;hashes[name]=sha(raw);
  }
  for(const [key,name] of Object.entries({plan:'plan.json',pair:'pair.json',registration:'registration.json',
    transfer:'transfer.data',serviceReviewedSource:'serviceReviewedSource.data',
    readerReviewedSource:'readerReviewedSource.data'}))check(hashes[name]===p[key],'CURRENT_INPUT_PIN');
  return {bytes,hashes,destination,originals};
}
const network='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const same=(a,b)=>canonical(a)===canonical(b);
function applicationDATA(transfer){
  const original=decode(transfer.original),packet=decode(transfer.packet);
  const {body,operationId}=document(original),reviewPacket=document(packet);
  const digest=sha(original),reference={operationId,digest,packetSHA256:sha(packet)};
  const applicationReference=sha(canonical({digest,operationId})),reviewReference=sha(canonical(reference));
  check(sha(canonical(body))===operationId&&body.kind==='YNX_WALLET_DEVICE_APPLICATION/v1'&&
    body.profile==='installed-application'&&body.registrySHA256===registry&&body.chainId==='ynx_6423-1'&&
    body.identity.productId==='wallet'&&body.identity.platform==='macos'&&body.identity.networkId===network&&
    body.identity.applicationId===application&&body.identity.clientId==='ynx-wallet-macos-v1'&&
    reviewPacket.original===original.toString()&&reviewPacket.profile===body.profile&&
    reviewPacket.kind==='YNX_TESTNET_DEVICE_REVIEW/v1'&&
    reviewPacket.receipt===canonical({operationId,digest,received:true,version:1}),'CURRENT_APPLICATION');
  check(same(transfer.reference,reference)&&transfer.applicationReference===applicationReference&&
    transfer.reviewReference===reviewReference&&applicationReference!==reviewReference,'CURRENT_REFERENCES');
  return {body,operationId,reference,applicationReference,reviewReference};
}
function intakeDATA({bytes,hashes},p){
  const activation=document(bytes['activation.json'],true),issuer=document(bytes['issuer-check.json'],true);
  const capture=document(bytes['capture.json'],true),history=document(bytes['history.json'],true);
  const plan=document(bytes['plan.json']),transfer=document(bytes['transfer.data']);
  const {body,operationId,reference,applicationReference,reviewReference}=applicationDATA(transfer);
  check(history.phase==='reopen'&&history.manifest===graph&&history.reader==='verified-private-reader'&&
    history.observed.shared===true&&history.observed.existing===true&&history.observed.plist===true&&
    history.arm64===4&&
    history.activatedByCheck===false&&history.authorized===false&&history.approved===false&&
    history.maySign===false&&history.installedByCheck===false&&history.journalContentsRead===false&&
    history.graph==='fa87b4999127cc2758c6c99f5b1161fd6e67519ce4e9d9907e3ea6b975c6bd88'&&
    pin(history.identity)&&pin(history.historySHA256)&&pin(history.releaseSHA256)&&
    Array.isArray(history.missing)&&history.missing.length===0&&activation.releaseSHA256===history.releaseSHA256&&
    pin(activation.processStamp)&&activation.queryOnly===true&&activation.authorized===false&&
    activation.serviceChanged===false&&activation.transactionAuthorized===false&&
    activation.state==='original-server-data-only'&&activation.applicationWritten===false&&
    activation.deviceRegistered===false&&activation.approvalGranted===false&&
    activation.reference===applicationReference,'CURRENT_ACTIVATION');
  check(issuer.manifestSHA256===graph&&issuer.state==='matched-original'&&issuer.queryOnly===true&&
    issuer.reference===reviewReference&&issuer.binding===body.publicBindingSHA256&&
    issuer.device===body.deviceIdentitySHA256&&issuer.sdk===sdk&&issuer.authorized===false&&
    issuer.identityVerified===false&&issuer.registered===false&&issuer.current===false&&issuer.maySign===false&&
    issuer.approved===false&&issuer.dataOnly===true&&issuer.NativeAdmission===false&&
    issuer.SourceAdmission===false&&issuer.transactionAuthorized===false,'CURRENT_REVIEW');
  check(plan.version==='YNX-WALLET-INTAKE-ENROLLMENT/v1'&&plan.sdkDigest===sdk&&
    ['query','provision'].includes(plan.kind)&&plan.node.nativeChainId==='6423'&&
    plan.policy.applicationId===application&&plan.policy.productId==='wallet'&&
    plan.registrations.subject.sha256===hashes['intake-subject.json']&&same(plan.reference,reference)&&
    p.plan===hashes['plan.json']&&transfer.planSHA256===p.plan&&transfer.version===custody,'CURRENT_PLAN');
  check(same(capture,{...limits,dataOnly:true,identityVerified:false,version:custody,
    transferSHA256:p.transfer,queryOnly:false,installed:false})&&p.transfer===hashes['transfer.data'],
    'CURRENT_CAPTURE');
  return {plan,body,selection:{operationId,applicationReference,reviewReference,planSHA256:p.plan}};
}
function one(list,match,code){
  check(Array.isArray(list)&&list.length>0&&list.length<=4096,code);
  const found=list.filter(match);check(found.length===1,code);
  return found[0];
}
function subjectDATA(raw,binding){
  const policy=document(raw);
  check(policy.enabled===true&&policy.owner===binding.owner&&policy.networkId===network,'CURRENT_SUBJECT');
  const key=one(policy.records,r=>r.revision===policy.activeRevision,'CURRENT_REVISION');
  check(key.owner===binding.owner&&['pkA','pkB'].every(k=>key[k]===decode(binding[k]).toString('hex')),
    'CURRENT_ACCOUNT_KEYS');
}
function registrationDATA({bytes,hashes},p,body){
  const registration=document(bytes['registration.json']),manifest=document(bytes['manifest.json']);
  const request=document(bytes['pair.json']),profile=document(decode(document(bytes['profile.json']).body));
  const item=one(request.subjects,v=>v.profile.sha256===hashes['profile.json'],'CURRENT_PAIR_SUBJECT');
  const scope=profile.selection.productSessionDeviceV4RegisteredFinalization;
  const {identity,publicBinding}=body;
  check(request.version===1&&request.sdkDigest===sdk&&request.gatewayDigest===p.gateway&&
    request.manifest.sha256===hashes['manifest.json']&&request.subjects.length===manifest.deviceBindings.length&&
    item.policy.productId==='wallet'&&item.policy.applicationId===application&&
    item.policy.signatureContract.purpose===finalPurpose&&item.registrations.subject.sha256===hashes['issuer-subject.json']&&
    profile.purpose===finalPurpose&&profile.subjectOwner===identity.canonicalOwner&&
    manifest.version==='4'&&manifest.networkId===network&&manifest.purpose==='AUTH-PRODUCT-PAIR-SESSION-ISSUER/v4'&&
    manifest.productRegistrySHA256==='3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68',
    'CURRENT_SERVICE');
  check(registration.version==='4'&&registration.revokedAt===null&&scope.version==='4'&&
    scope.registrationOriginal===bytes['registration.json'].toString()&&scope.expected.registrationDigest===p.registration&&
    p.registration===hashes['registration.json']&&scope.expected.account===identity.account&&
    ['networkId','canonicalOwner','productId','clientId','platform','applicationId','bundleId','packageId',
      'origin','callback','deviceId'].every(k=>registration[k]===identity[k]&&scope.expected[k]===identity[k])&&
    ['registrationId','revision','generation'].every(k=>registration[k]===scope.expected[k]),'CURRENT_REGISTRATION');
  const device=one(manifest.deviceBindings,x=>x.canonicalOwner===identity.canonicalOwner&&
    x.deviceId===identity.deviceId,'CURRENT_DEVICE_MAP');
  check(['generation','pkA','pkB'].every(k=>device[k]===registration[k])&&
    typeof device.globalDeviceId==='string'&&device.globalDeviceId.length>=8,'CURRENT_DEVICE_KEYS');
  check(publicBinding.owner===identity.canonicalOwner&&publicBinding.chainId===network,'CURRENT_SUBJECT');
  subjectDATA(bytes['intake-subject.json'],publicBinding);
  subjectDATA(bytes['issuer-subject.json'],publicBinding);
  const {notBeforeMs,expiresAtMs}=item.registrationWindow;
  const start=Math.max(notBeforeMs,profile.issuedAtMs,manifest.issuedAtMs,Date.parse(registration.registeredAt));
  const end=Math.min(expiresAtMs,profile.expiresAtMs,manifest.expiresAtMs,Date.parse(registration.expiresAt));
  check([start,end,notBeforeMs,expiresAtMs].every(Number.isSafeInteger)&&start>=0&&start<end&&
    notBeforeMs>=0&&expiresAtMs-notBeforeMs<=30000,'CURRENT_WINDOW');
  return {request,registration,manifest,item,profile,start,end};
}
function compare(inputs,p){
  const intake=intakeDATA(inputs,p);
  const original=registrationDATA(inputs,p,intake.body);
  const descriptor={version:'YNX-WALLET-CURRENT-COMPARISON/1',pins:p,hashes:inputs.hashes,
    runtime:{tools,binary,sdk,graph},
    destination:inputs.destination,originals:inputs.originals,selection:intake.selection,
    notBeforeMs:original.start,expiresAtMs:original.end,installed:false,dataOnly:true,...limits};
  return {intake,original,descriptor};
}
const exists=path=>!!fs.lstatSync(path,{throwIfNoEntry:false});
function state(paths){
  const a=exists(paths.transfer),b=exists(paths.index);
  return a&&b?'both-present':a?'data-only':b?'index-only':
    exists(paths.attempt)?'attempt-only':'neither-observed';
}
function indexBytes(registrationDigest,selection,transfer){
  check(pin(registrationDigest)&&transfer.path===locations(registrationDigest).transfer&&
    transfer.uid===0&&transfer.gid===0&&transfer.mode===0o444,'CURRENT_INDEX_TARGET');
  return Buffer.from(canonical({format:fmt,registrationDigest,selection:{...selection,transfer}}));
}
function tuple(path,raw){
  const st=frozen(path);
  check(st.isFile()&&st.nlink===1n&&st.uid===0n&&st.gid===0n&&(st.mode&0o7777n)===0o444n&&
    st.size===BigInt(raw.length)&&st.dev>0n&&st.ino>0n&&[st.dev,st.ino].every(n=>BigInt(Number(n))===n),
    'CURRENT_TARGET_TUPLE');
  return {path,device:String(st.dev),inode:String(st.ino),uid:0,gid:0,mode:0o444,bytes:raw.length,sha256:sha(raw)};
}
function writeOnce(path,bytes,verify,mode=0o444){
  verify();
  const fd=fs.openSync(path,F.O_RDWR|F.O_CREAT|F.O_EXCL|F.O_NOFOLLOW,0o600);
  let first;
  try{
    // Keep the entry inaccessible to the service until all bytes are durable.
    if(process.getuid()===0)fs.fchownSync(fd,0,0);
    fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);
    const st=fs.fstatSync(fd,{bigint:true}),read=Buffer.alloc(bytes.length);
    check(st.isFile()&&st.nlink===1n&&st.uid===BigInt(process.getuid())&&(st.mode&0o7777n)===0o600n&&
      (process.getuid()!==0||st.gid===0n)&&st.size===BigInt(bytes.length)&&
      fs.readSync(fd,read,0,read.length,0)===read.length&&read.equals(bytes),'CURRENT_WRITE');
    noACL(path);
    verify();
    check(stamp(st)===stamp(frozen(path))&&stamp(st)===stamp(fs.fstatSync(fd,{bigint:true})),
      'CURRENT_OUTPUT_CHANGED');
    fs.fchmodSync(fd,mode);fs.fsyncSync(fd);
    const final=fs.fstatSync(fd,{bigint:true});
    check(final.ino===st.ino&&final.dev===st.dev&&final.nlink===1n&&final.size===st.size&&
      (final.mode&0o7777n)===BigInt(mode)&&final.uid===st.uid&&final.gid===st.gid&&
      stamp(final)===stamp(frozen(path)),'CURRENT_OUTPUT_CHANGED');
  }catch(cause){first=cause;}
  try{fs.closeSync(fd);}catch(cause){first??=cause;}
  if(first)throw first;
  const d=fs.openSync(dirname(path),F.O_RDONLY|F.O_DIRECTORY|F.O_NOFOLLOW);
  try{fs.fsyncSync(d);}finally{fs.closeSync(d);}
  verify();
}
function publish(paths,bytes,verify,heldIndex,attemptBytes){
  check(state(paths)==='neither-observed','CURRENT_INSPECT_ONLY');
  // The attempt is independent of the incoming dossier. Retain it after a
  // crash, even if no data or index became visible. No implicit continuation.
  check(Buffer.isBuffer(attemptBytes)&&attemptBytes.length>0&&attemptBytes.length<=512,'CURRENT_ATTEMPT');
  writeOnce(paths.attempt,attemptBytes,verify,0o600);
  writeOnce(paths.transfer,bytes,verify);
  // Never enter here on inspection or resume an interrupted installation.
  const row=heldIndex();
  check(row.length>0&&row.length<=4096,'CURRENT_INDEX_SIZE');
  writeOnce(paths.index,row,verify);
}
function checkLaunch(operator){
  check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()===0&&process.geteuid()===0&&
    process.getgid()===0&&process.getegid()===0&&process.cwd()==='/'&&process.umask()===0o077&&
    process.execPath===node&&process.argv[1]===program&&__filename===program&&
    process.execArgv.join(' ')==='--no-addons --no-global-search-paths --disable-sigusr1'&&
    cleanEnvironment(process.env,0)&&pin(operator),
    'CURRENT_LAUNCH');
}
function guardTime(start,end){
  let floor=Date.now();
  const wall=floor,tick=performance.now();
  return ()=>{
    const now=Date.now(),elapsed=performance.now()-tick;
    check(Number.isSafeInteger(now)&&now>=floor&&now>=start&&now<end&&
      elapsed>=0&&wall+elapsed<end&&Math.abs(now-wall-elapsed)<1000,'CURRENT_WINDOW');
    floor=now;
  };
}
function rootCommand(args,lease){
  const [mode,operator,reviewPin,...source]=args;
  checkLaunch(operator);
  check(['install','inspect'].includes(mode)&&pin(reviewPin),'CURRENT_COMMAND');
  const p=pins(source),paths=destinations(p.registration);
  check(sha(lease.hold(program,65536))===operator&&lease.hold(node,150000000,0o555,true)===binary,
    'CURRENT_EXECUTABLE');
  lease.directory(review,true);lease.directory(directory,true);
  const observed=state(paths);
  if(mode==='inspect'&&observed!=='both-present')return {...limits,state:'UNKNOWN',observed,queryOnly:true};
  if(mode==='install')check(observed==='neither-observed','CURRENT_INSPECT_ONLY');
  const inputs=readInputs(lease,p);
  const {intake,descriptor}=compare(inputs,p);
  // This digest must have been retained independently after the original
  // signed profile and all protected registration sources were reviewed.
  const report=lease.hold(receiptPath(p),8192);
  check(sha(report)===reviewPin&&report.equals(Buffer.from(canonical(descriptor))),'CURRENT_REVIEW_PIN');
  const now=guardTime(descriptor.notBeforeMs,descriptor.expiresAtMs);
  const verify=()=>{
    lease.current();
    check(protectedDir(directory,true)===inputs.destination,'CURRENT_TARGET_CHANGED');
    if(mode==='install')now();
  };
  function heldIndex(){
    const original=lease.hold(paths.transfer,65536);
    check(original.equals(inputs.bytes['transfer.data']),'CURRENT_TRANSFER_MISMATCH');
    const expected=indexBytes(p.registration,intake.selection,tuple(paths.transfer,original));
    verify();
    return expected;
  }
  let expected;
  const attempt=Buffer.from(canonical({version:1,operator,reviewPin,dataOnly:true}));
  if(mode==='install')publish(paths,inputs.bytes['transfer.data'],verify,()=>expected=heldIndex(),attempt);
  else expected=heldIndex();
  check(lease.hold(paths.attempt,512,0o600).equals(attempt),'CURRENT_ATTEMPT_CHANGED');
  const actual=lease.hold(paths.index,4096);
  check(actual.equals(expected),'CURRENT_INDEX_MISMATCH');
  verify();
  return {...limits,state:'file-pair-matched',queryOnly:mode==='inspect',dataOnly:true,
    transferSHA256:p.transfer,indexSHA256:sha(actual)};
}
if(require.main===module){
  const lease=retained();
  let result,first;
  try{result=rootCommand(process.argv.slice(2),lease);}catch(cause){first=cause;}
  try{lease.close();}catch(cause){first??=cause;}
  if(first){
    const code=/^[A-Z0-9_]{2,80}$/.test(first.code)?first.code:'CURRENT_UNRESOLVED';
    console.error(JSON.stringify({...limits,state:'UNKNOWN',code}));process.exitCode=2;
  }else{
    console.log(JSON.stringify(result));
    if(result.state==='UNKNOWN')process.exitCode=2;
  }
}else{
  // No alternate entry to root installation. Offline review uses the exact
  // same byte comparisons and publication controls under its own UID.
  check(process.getuid()>0&&process.geteuid()===process.getuid(),'CURRENT_REVIEW_USER');
  module.exports=Object.freeze({directory,program,node,binary,gateway,release,sdk,fmt,pins,locations,staged,canonical,
    tools,cleanEnvironment,receiptPath,destinations,noACL,applicationDATA,
    document,sha,check,guardTime,retained,readInputs,compare,intakeDATA,subjectDATA,indexBytes,state,publish});
}
