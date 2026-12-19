// The independent Auth/Root release process owns these decisions. No CLI,
// environment, certificate, role service or applicant may set either pin.
// A build review covers the exact manifest and generated translation input.
// A subsequent independent archive review covers the actual bytes for packaging.
const reviewedBuild = null;
export const reviewedOutput = null;

import {createHash,createPublicKey} from 'node:crypto';
import {constants,openSync,closeSync,fstatSync,lstatSync,readFileSync,readSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
export const sourcePins = fileURLToPath(new URL('../source-pins.json',import.meta.url));
export const corePin = 'd9c1910bd22dde95bae01dc6e876f8831350027fc0027a050c0c0ed49ac08034';
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function check(value,reason){if(!value)throw new Error(reason);}
export function digest(value){
  check(typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)&&!/^(0){64}$/.test(value),'DIGEST');
  return value;
}
export function decimal(value,max=18446744073709551615n,zero=false){
  check(typeof value==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(value)&&
    (zero||value!=='0')&&BigInt(value)<=max,'DECIMAL');
  return value;
}
const same=(a,b)=>['dev','ino','size','mode','uid','gid','nlink','ctimeNs','mtimeNs'].every(k=>a[k]===b[k]);
export function read(path,limit,protectedInput=false){
  check(typeof path==='string'&&isAbsolute(path)&&(!protectedInput||realpathSync(path)===path),'CANONICAL_PATH');
  if(protectedInput){
    for(let dir=dirname(path);;dir=dirname(dir)){
      const stat=lstatSync(dir);
      check(stat.isDirectory()&&stat.uid===0&&!(stat.mode&0o022),'ROOT_DIRECTORY');
      if(dirname(dir)===dir)break;
    }
  }
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=fstatSync(fd,{bigint:true});
    check(stat.isFile()&&stat.size>0n&&stat.size<=limit,'REGULAR_FILE');
    if(protectedInput)check(stat.uid===0n&&stat.nlink===1n&&(stat.mode&0o7777n)===0o440n,'ROOT_ORIGINAL');
    const bytes=readFileSync(fd);
    check(BigInt(bytes.length)===stat.size&&same(stat,fstatSync(fd,{bigint:true}))&&
      same(stat,lstatSync(path,{bigint:true})),'INPUT_CHANGED');
    return bytes;
  }finally{closeSync(fd);}
}
function fields(obj,keys){
  check(obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).join(' ')===keys&&
    Object.keys(obj).length===keys.split(' ').length,'FIELDS');
}
function text(value,pattern){
  check(typeof value==='string'&&pattern.test(value),'TEXT_FIELD');
}
const locator=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const maxInt=4294967295n;
const maxSafe=9007199254740991n;
function destination(host){
  text(host,/^[a-z0-9.-]{1,253}$/);
  const labels=host.split('.');
  check(host!=='wallet-auth.ynxweb4.com'&&labels.length>1&&/^[a-z]/.test(labels.at(-1))&&
    labels.every(x=>x.length>=1&&x.length<=63&&!x.startsWith('-')&&!x.endsWith('-')),'TRANSACTION_HOST');
}
function directory(values){
  check(Array.isArray(values)&&values.length===3,'DIRECTORY');
  text(values[0],locator);decimal(values[1]);decimal(values[2]);
}
function validateRow(row,plan){
  fields(row,'mode reference source journal slot credentialReference registrationRevision itemID uiTimeoutMS enrollmentDigest spki currentFrames registeredDigests originalRegistrationDigest expectedNonce previousHead previousSequence previousFloor previousTimeFloor previousExecutionHeight transactionGateway');
  check(row.mode===1||row.mode===3,'MODE');
  text(row.reference,/^[!-~]{1,128}$/);
  [row.source,row.journal,row.slot].forEach(directory);
  check(new Set([row.source,row.journal,row.slot].map(d=>d.slice(1).join('/'))).size===3,'DIRECTORY_ALIAS');
  text(row.credentialReference,/^keystore:[!-~]{1,247}$/);
  decimal(row.registrationRevision);digest(row.itemID);
  decimal(row.uiTimeoutMS,120000n);check(Number(row.uiTimeoutMS)>=1000,'PROMPT_TIMEOUT');
  digest(row.enrollmentDigest);digest(row.spki);
  check(Array.isArray(row.currentFrames)&&row.currentFrames.length===3,'SOURCE_FRAMES');
  for(const frame of row.currentFrames)text(frame,/^[ -~]{1,512}$/);
  check(Array.isArray(row.registeredDigests)&&row.registeredDigests.length===4,'SOURCE_REGISTRATIONS');
  row.registeredDigests.forEach(digest);
  check(new Set(row.registeredDigests).size===4,'ROLE_COLLISION');
  if(row.originalRegistrationDigest!==''){
    check(row.mode===3,'HISTORICAL_QUERY_ONLY');digest(row.originalRegistrationDigest);
  }
  text(row.expectedNonce,/^[a-zA-Z0-9_-]{43}$/);
  for(const v of [row.previousSequence,row.previousFloor,row.previousTimeFloor,row.previousExecutionHeight])
    decimal(v,maxSafe,true);
  check(BigInt(row.previousSequence)>=BigInt(row.previousFloor),'SEQUENCE_FLOOR');
  if(row.previousHead!=='')digest(row.previousHead);
  const dest=row.transactionGateway;
  if(dest===null){check(row.mode===3,'TRANSACTION_DESTINATION_REQUIRED');return;}
  fields(dest,'host spki networkID nativeChainID');
  destination(dest.host);digest(dest.spki);
  check(dest.spki!==row.spki&&dest.networkID===plan.networkID&&dest.nativeChainID==='6423','GATEWAY_BINDING');
}
function validate(bytes){
  check(bytes.length<=512*1024,'MANIFEST_SIZE');
  const p=JSON.parse(bytes.toString('utf8'));
  check(Buffer.from(JSON.stringify(p)+'\n').equals(bytes),'CANONICAL_RECORD');
  fields(p,'format variant applicationId platform build signer issuerAssetSHA256 deployment evidenceSHA256 sourcePinsSHA256 coreSHA256 from until uid gid minimumProtection androidApprovalSpkiSHA256 rootDigest registryDigest networkID rows');
  check(p.format==='YNX-ANDROID-REVIEWED-RELEASE/v1'&&p.variant==='release'&&
    p.applicationId==='com.ynxweb4.wallet'&&p.platform==='android','RELEASE_ONLY');
  decimal(p.build,2100000000n);
  for(const name of ['signer','issuerAssetSHA256','deployment','evidenceSHA256','sourcePinsSHA256',
    'coreSHA256','androidApprovalSpkiSHA256','rootDigest','registryDigest','networkID'])digest(p[name]);
  check(p.coreSHA256===corePin&&p.sourcePinsSHA256===sha(read(sourcePins,65536)),'SOURCE_COHORT');
  decimal(p.from,9999999999n);decimal(p.until,9999999999n);check(+p.from<+p.until,'WINDOW');
  decimal(p.uid,maxInt);decimal(p.gid,maxInt);
  check([2,3].includes(p.minimumProtection),'PROTECTION');
  check(Array.isArray(p.rows)&&p.rows.length>0&&p.rows.length<=40,'ROWS');
  const references=new Set(),sources=new Set(),roles=new Map(),counts=[0,0,0,0];
  for(const row of p.rows){
    validateRow(row,p);
    const id=row.source.slice(1).join('/');
    // final-r1 lookup identifies a row by (mode, reference). A query
    // may deliberately name the original transfer reference.
    const selector=row.mode+':'+row.reference;
    check(!references.has(selector)&&!sources.has(id)&&++counts[row.mode]<=20,'AMBIGUOUS_SELECTION');
    references.add(selector);sources.add(id);
    for(const role of ['source','journal','slot']){
      const identity=row[role].slice(1).join('/');
      check(!roles.has(identity)||roles.get(identity)===role,'CROSS_ROLE_DIRECTORY');
      roles.set(identity,role);
    }
  }
  return p;
}

// No executable text from the manifest. All string bytes become hex escapes.
// The generated macro exists only for MobileQualifiedOriginal.cpp.
function header(p){
  const str=value=>'"'+Array.from(Buffer.from(value),v=>'\\x'+v.toString(16).padStart(2,'0')).join('')+'"';
  const array=values=>'{'+values.map(str).join(',')+'}';
  const code=p.rows.map(r=>{
    const policy=['[](){ReviewedMobileRelease r{};',
      'r.mode='+r.mode+';r.reference='+str(r.reference)+';',
      'r.publicOriginals.uid=r.directoryUID='+p.uid+'U;r.publicOriginals.gid=r.directoryGID='+p.gid+'U;',
      'r.publicOriginals.device='+r.source[1]+'ULL;r.publicOriginals.inode='+r.source[2]+'ULL;',
      'r.policy.currentLocator='+str(r.source[0])+';',
      'r.journalLocator='+str(r.journal[0])+';r.registeredSlotLocator='+str(r.slot[0])+';',
      'r.journalDevice='+r.journal[1]+'ULL;r.journalInode='+r.journal[2]+'ULL;',
      'r.slotDevice='+r.slot[1]+'ULL;r.slotInode='+r.slot[2]+'ULL;',
      'r.credentialReference='+str(r.credentialReference)+';r.registrationRevision='+r.registrationRevision+'ULL;',
      'r.itemID={'+r.itemID.match(/../g).map(b=>'0x'+b).join(',')+'};',
      'r.minimumProtection='+p.minimumProtection+';r.uiTimeoutMS='+r.uiTimeoutMS+';',
      'r.androidApprovalSpkiSHA256='+str(p.androidApprovalSpkiSHA256)+';',
      'r.policy.endpoint="https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current";',
      'r.policy.gatewayOrigin="https://wallet-auth.ynxweb4.com";',
      'r.policy.frames='+array(r.currentFrames)+';r.policy.registeredDigests='+array(r.registeredDigests)+';'];
    for(const name of ['rootDigest','platform','applicationId','registryDigest'])
      policy.push('r.policy.'+name+'='+str(p[name])+';');
    for(const name of ['enrollmentDigest','spki','originalRegistrationDigest','expectedNonce','previousHead'])
      policy.push('r.policy.'+name+'='+str(r[name])+';');
    for(const name of ['previousSequence','previousFloor','previousTimeFloor','previousExecutionHeight'])
      policy.push('r.policy.'+name+'='+r[name]+'ULL;');
    const d=r.transactionGateway;
    if(d)policy.push('r.transactionGateway='+array([d.host,d.spki,d.networkID,d.nativeChainID])+';');
    return policy.join('')+'return r;}()';
  });
  return Buffer.from('#define YNX_REVIEWED_MOBILE_QUALIFIED_SOURCE_ROWS '+code.join(',')+'\n');
}

export function compareManifest(record,expected){
  check(sha(record)===digest(expected),'MANIFEST_PIN');
  const p=validate(record);
  return {manifestSHA256:expected,headerSHA256:sha(header(p)),build:p.build,
    reviewedRows:p.rows.length,transactionRows:p.rows.filter(row=>row.mode===1).length,
    queryRows:p.rows.filter(row=>row.mode===3).length};
}

// Match archived public inputs only. The unkeyed comparison from EvidenceReview
// cannot stand in for the independent decision or a live Source. Never copy
// these lines, reviewer/operation references or APK details into the C++ table.
export function compareDeviceHandoff(plan,device,lines,receipt,expectedRequest){
  check(device&&digest(device.acceptedEvidenceSHA256)===plan.evidenceSHA256,'ACCEPTED_EVIDENCE');
  const comparison=sha(Buffer.concat([Buffer.from('YNX2-EVIDENCE-COMPARISON/v1\n'),lines]));
  check(comparison===digest(device.comparisonSHA256)&&comparison!==plan.evidenceSHA256,'DEVICE_COMPARISON');
  check(sha(receipt)===digest(device.enrollmentReceiptSHA256)&&
    device.enrollmentReceiptSHA256!==plan.evidenceSHA256,'ENROLLMENT_RECEIPT_PIN');
  const parts=lines.toString('latin1').split('\n');
  check(parts.length===5&&parts[4]==='','EVIDENCE_LINES');
  function line(i,domain,count){
    const [tag,...values]=parts[i].split(' ');
    check(tag===domain&&values.length===count,'EVIDENCE_FIELDS');
    return values;
  }
  const [level,build,signer,issuer,reviewer,deployment]=line(0,'YNX2-RELEASE',6);
  const [, ,request]=line(1,'YNX2-ORIGINAL',3).map(digest);
  if(expectedRequest!==undefined)check(digest(expectedRequest)===request,'DEVICE_REQUEST');
  const evidence=line(2,'YNX2-EVIDENCE',5).map(digest);
  const [approval,floor]=line(3,'YNX2-AUTH-COMPARE',2);
  check(['2','3'].includes(level)&&['1','2','3'].includes(floor)&&
    Math.max(2,Number(floor))===plan.minimumProtection&&Number(level)<=plan.minimumProtection,'DEVICE_FLOOR');
  check(digest(approval)===plan.androidApprovalSpkiSHA256&&digest(deployment)===plan.deployment&&
    new Set([digest(issuer),digest(reviewer),approval]).size===3,'DEVICE_BINDING');
  check(digest(signer)===plan.signer&&BigInt(decimal(build,2100000000n))<BigInt(plan.build),'DEVICE_UPGRADE');

  // This is the exact independently compared record, not the wrapper or a
  // re-issued receipt. Historical builds must not use today's moving lab floor.
  const record=JSON.parse(receipt.toString('utf8'));
  check(Buffer.from(JSON.stringify(record)+'\n').equals(receipt)&&
    record.format==='YNX-ANDROID-ENROLLMENT-COMPARISON/v1'&&record.package===plan.applicationId&&
    record.variant==='release'&&record.versionName==='1.0.'+build+'-testnet-preview-custody'&&
    record.build===build&&record.signer===signer&&record.apkSHA256===evidence[1],'ORIGINAL_APK');
  const {auth,review,enrollment}=record;
  check(auth?.scope==='uncommissioned'&&auth.variant==='release'&&auth.build===build&&
    auth.reviewedRows===0&&auth.deviceRegistration===false&&auth.authenticatedDispatch===false&&
    auth.releaseQualified===false,'ORIGINAL_ZERO_ROWS');
  const minimum=Number(level);
  check(review?.releaseSHA256===sha(Buffer.from(parts[0]+'\n','ascii'))&&review.build===build&&
    review.minimum===minimum&&review.deployment===deployment&&review.signer===signer&&
    review.issuer===issuer&&review.reviewer===reviewer&&review.issuerAssetSHA256===plan.issuerAssetSHA256&&
    enrollment?.mode==='v2'&&enrollment.minimum===minimum&&enrollment.spkiSha256===issuer&&
    enrollment.sha256===plan.issuerAssetSHA256,'ORIGINAL_ISSUER');
  return Object.freeze({issuer,minimum});
}

function reviewedDevice(plan,expectedRequest){
  const {path,device}=reviewedBuild;
  check(device,'NO_REVIEWED_DEVICE_HANDOFF');
  return compareDeviceHandoff(plan,device,read(path+'.device-pins',2048,true),
    read(path+'.enrollment-record',65536,true),expectedRequest);
}

// Only a separately reviewed toolchain may consume a protected row file.
// An NDK version string alone cannot authenticate caller-supplied executables.
function checkCompiler(bin){
  check(realpathSync(bin)===reviewedBuild.llvmBin&&bin===reviewedBuild.llvmBin,'LLVM_ROOT');
  for(const name of ['aarch64-linux-android24-clang++','clang++','llvm-ar','llvm-nm']){
    const path=realpathSync(join(bin,name));
    check(dirname(path)===bin,'LLVM_TOOL');
    const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const prior=fstatSync(fd,{bigint:true});
      check(prior.isFile()&&prior.size>0n&&prior.size<=512n*1024n*1024n,'LLVM_FILE');
      const hash=createHash('sha256');
      const buf=Buffer.alloc(1024*1024);
      let count=0;
      while(count<Number(prior.size)){
        const n=readSync(fd,buf,0,Math.min(buf.length,Number(prior.size)-count),null);
        check(n>0,'LLVM_CHANGED');
        hash.update(buf.subarray(0,n));count+=n;
      }
      check(hash.digest('hex')===digest(reviewedBuild.toolsSHA256[name])&&
        same(prior,fstatSync(fd,{bigint:true}))&&same(prior,lstatSync(path,{bigint:true})),'LLVM_CHANGED');
    }finally{closeSync(fd);}
  }
}

// Only the same independent release operator may place the signed-package
// comparison next to its protected manifest after an actual review. The host
// application, CI arguments and Gradle properties cannot configure its path.
export function signedOriginalDigest(build, signer) {
  check(reviewedBuild,'NO_INDEPENDENT_AUTH_ROOT_RELEASE');
  const {path,manifestSHA256}=reviewedBuild;
  const raw=read(path,512*1024,true);
  compareManifest(raw,manifestSHA256);
  const row=validate(raw);
  check(row.build===String(build)&&row.signer===digest(signer),'RELEASE_TARGET');
  reviewedDevice(row);
  const holder=path+'.package-'+row.build+'.sha256';
  const expected=read(holder,65,true);
  check(expected.length===65&&expected[64]===10,'SIGNED_PACKAGE_DIGEST');
  return digest(expected.subarray(0,64).toString('latin1'));
}

export function openReviewedBuild(){
  check(reviewedBuild,'NO_INDEPENDENT_AUTH_ROOT_RELEASE');
  const started=Date.now(),tick=performance.now();
  const {path,manifestSHA256,headerSHA256}=reviewedBuild;
  const load=expectedRequest=>{
    const raw=read(path,512*1024,true);
    const comparison=compareManifest(raw,manifestSHA256);
    check(comparison.headerSHA256===digest(headerSHA256),'HEADER_PIN');
    const p=validate(raw);
    const device=reviewedDevice(p,expectedRequest);
    const now=Date.now();
    check(started>=p.from*1000&&now>=started&&Math.max(now,started+performance.now()-tick)<p.until*1000,'RELEASE_EXPIRED');
    return {p,comparison,device};
  };
  const {p,comparison,device}=load();
  return {comparison:Object.freeze(comparison),header:header(p),checkCompiler,recheck(){load();},
    // Re-open the same protected decision. No account, operation, request
    // bytes or device identity leave the owner during a location comparison.
    checkInstallationRequest(hash){load(digest(hash));},
    checkTarget({variant,build,signer,issuerAsset}){
      check(variant==='release'&&String(build)===p.build&&signer===p.signer,'RELEASE_TARGET');
      const asset=read(issuerAsset,256);
      check(sha(asset)===p.issuerAssetSHA256,'ISSUER_ASSET');
      const match=/^YNX2-ISSUER ([23]) (3059301306072a8648ce3d020106082a8648ce3d03010703420004[0-9a-f]{128})\n$/.exec(asset.toString('latin1'));
      check(match&&Number(match[1])<=p.minimumProtection,'ISSUER_LEVEL');
      const der=Buffer.from(match[2],'hex');
      check(Number(match[1])===device.minimum&&sha(der)===device.issuer,'DEVICE_ISSUER');
      const key=createPublicKey({key:der,format:'der',type:'spki'});
      check(key.export({type:'spki',format:'der'}).equals(der)&&sha(der)!==p.androidApprovalSpkiSHA256,'DEVICE_KEY_ROLE');
    }};
}
