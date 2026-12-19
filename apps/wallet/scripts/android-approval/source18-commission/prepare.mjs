// Unsigned public DATA only. No key, registration writer, trust decision,
// signature envelope or transport. The issuer owns the facts supplied here.
import {performance} from 'node:perf_hooks';
import {check,decimal,digest,sha,openReviewedBuild,compareManifest} from '../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/inputs.mjs';

const purpose='wallet-mobile-qualified-source-v1',applicationId='com.ynxweb4.wallet';
const gatewayOrigin='https://wallet-auth.ynxweb4.com';
const operations=['mobile.transaction','mobile.registered-restore','mobile.original-query'];
const names=['enrollment','profile','current'];
const stable=(object,keys)=>check(object&&typeof object==='object'&&!Array.isArray(object)&&
  Object.keys(object).sort().join(' ')===keys.split(' ').sort().join(' ')&&
  Object.keys(object).length===keys.split(' ').length,'FIELDS');
const text=(s,re)=>check(typeof s==='string'&&re.test(s),'TEXT');
const token=s=>text(s,/^[A-Za-z0-9._:-]{1,128}$/);
const locator=s=>text(s,/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const owner=s=>text(s,/^0x[0-9a-f]{40}$/);
const integer=(v,min=0)=>check(Number.isSafeInteger(v)&&v>=min,'INTEGER');
const floor=v=>Number(decimal(v,9007199254740991n,true));
function canonical(value){
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
 if(typeof value==='number')integer(value);
 else check(typeof value==='string'||typeof value==='boolean','DATA');
 return JSON.stringify(value);
}
function at(interval,cap,now,outer){
 const {issuedAtMs:a,expiresAtMs:z}=interval;
 integer(a);integer(z);
 check(a<=now&&now<z&&z-a<=cap&&(!outer||(outer.issuedAtMs<=a&&z<=outer.expiresAtMs)),'EXPIRED_OR_UNBOUND');
 return {issuedAtMs:a,expiresAtMs:z};
}

// The independent receipt hash travels separately from the native report.
// Compare all three roles, never substitute a directory from a different row.
export function compareDirectories(bytes,expectedSHA256,plan,row){
 check(Buffer.isBuffer(bytes)&&bytes.length<=1024&&sha(bytes)===digest(expectedSHA256),'MEASUREMENT');
 const pinned={uid:decimal(plan.uid,4294967295n),gid:decimal(plan.gid,4294967295n)};
 const seen=new Set();
 for(const key of ['source','journal','slot']){
  const value=row[key];
  check(Array.isArray(value)&&value.length===3,'DIRECTORY');
  const [name,device,inode]=value;
  locator(name);decimal(device);decimal(inode);
  const id=device+'/'+inode;
  check(!seen.has(id),'DIRECTORY_ALIAS');seen.add(id);
  pinned[key]=value;
 }
 check(bytes.equals(Buffer.from(JSON.stringify(pinned)+'\n')),'DIRECTORY_BINDING');
}

// Preserve the original statement digest approved by the independent owner.
// This compares bytes only, not issuer signatures or transaction eligibility.
function matchPrior(raw,expected,body,role,who,network){
 check(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=393216&&sha(raw)===digest(expected),'PRIOR_DIGEST');
 const e=JSON.parse(raw.toString('utf8'));
 stable(e,'version algorithmVersion role networkId owner keyVersion executionHeight body member');
 check(Buffer.from(canonical(e)).equals(raw)&&e.version===2&&e.algorithmVersion==='YNX-BATCH/v0.1'&&
    e.role===role&&e.owner===who&&e.networkId===network&&e.body===Buffer.from(canonical(body)).toString('base64url'),'PRIOR_BINDING');
 decimal(e.keyVersion);decimal(e.executionHeight);
 text(e.member,/^[a-zA-Z0-9_-]+$/);
 const bytes=Buffer.from(e.member,'base64url');
 check(bytes.length>0&&bytes.length<=262144&&bytes.toString('base64url')===e.member,'PRIOR_MEMBER');
}

function draft(role,body,frame,who,networkID){
 const bodyOriginal=Buffer.from(canonical(body));
 check(bodyOriginal.length<=65536,'BODY_LIMIT');
 text(frame,/^[ -~]{1,512}$/);
 return Object.freeze({unsigned:true,role,owner:who,networkID,frame,bodyOriginal,bodySHA256:sha(bodyOriginal)});
}
function profileScope(s,plan,row,subject,now,outer){
 stable(s,'version mode reference originalOperationID context originals issuedAtMs expiresAtMs');
 check(s.version==='1'&&[1,3].includes(s.mode)&&s.mode===row.mode&&s.reference===row.reference,'SELECTOR');
 text(s.reference,/^[!-~]{1,128}$/);
 // Match the narrower Android Original V2 operation ID, not just Source18.
 text(s.originalOperationID,/^[a-zA-Z0-9][A-Za-z0-9_-]{0,127}$/);
 at(s,120000,now,outer);
 const c=s.context;
 stable(c,'networkId account platform applicationId protectedResourceRef nativeChainID vaultRevision registrationDigest keyVersion executionHeight nonce spendingBudgetOriginalDigest');
 check(c.platform==='android'&&c.applicationId===applicationId&&c.networkId===plan.networkID&&
   c.account===subject&&c.nativeChainID==='6423','SOURCE_CONTEXT');
 locator(c.protectedResourceRef);decimal(c.keyVersion);decimal(c.vaultRevision);
 decimal(c.executionHeight,18446744073709551615n,true);digest(c.nonce);digest(c.spendingBudgetOriginalDigest);
 const historical=row.originalRegistrationDigest;
 check((historical===''||s.mode===3)&&c.registrationDigest===digest(historical===''?row.registeredDigests[3]:historical),'SOURCE_REGISTRATION');
 const caps={binding:8192,message:8192,policy:8388608,keyVersion:20,executionHeight:20,review:2097152,encryptedBackup:196608};
 stable(s.originals,Object.keys(caps).join(' '));
 for(const [name,max] of Object.entries(caps)){
  const item=s.originals[name];stable(item,'bytes sha256');
  integer(item.bytes,1);check(item.bytes<=max,'ORIGINAL_LIMIT');digest(item.sha256);
 }
 for(const name of ['keyVersion','executionHeight']){
  check(s.originals[name].bytes===c[name].length&&s.originals[name].sha256===sha(c[name]),'ORIGINAL_CONTEXT');
 }
}

// All facts (including status and rollback history) must come from the
// corresponding service. No positive state is inferred from missing inputs.
export function prepareUnsigned(role,{plan,row,measurement,measurementSHA256,root,sourceId,
  profileOwner,currentOwner,subjectOwner,enrollmentWindow,enrollment,profileInput,
  profile,profileSHA256,currentInput},now=Date.now()){
 check(names.includes(role),'ROLE');
 check(plan.variant==='release'&&plan.applicationId===applicationId&&plan.platform==='android','APPLICATION');
 compareDirectories(measurement,measurementSHA256,plan,row);
 integer(now);check(now>=floor(row.previousTimeFloor),'CLOCK');
 check(Buffer.isBuffer(root)&&root.length<=16384&&sha(root)===digest(plan.rootDigest),'ROOT_DIGEST');
 const r=JSON.parse(root.toString('utf8'));
 stable(r,'version algorithmVersion purpose rootId networkId rootOwner');
 check(Buffer.from(canonical(r)).equals(root)&&r.version===2&&r.algorithmVersion==='YNX-BATCH/v0.1'&&
  r.purpose===purpose&&r.networkId===digest(plan.networkID),'ROOT_BINDING');
 token(r.rootId);token(sourceId);
 const owners=[r.rootOwner,profileOwner,currentOwner,subjectOwner];
 owners.forEach(owner);check(new Set(owners).size===4,'ROLE_COLLISION');
 check(Array.isArray(row.currentFrames)&&row.currentFrames.length===3,'FRAMES');
 const e={version:2,purpose,rootId:r.rootId,rootOwner:r.rootOwner,sourceId,service:purpose,productId:'wallet',
  platform:'android',applicationId,gatewayOrigin,registryDigest:digest(plan.registryDigest),profileOwner,currentOwner,
  endpoint:gatewayOrigin+'/v1/auth-identity/source-current',spki:digest(row.spki),currentStatePath:row.source[0],operations,
  ...at(enrollmentWindow,86400000,now)};
 if(role==='enrollment')return draft(role,e,row.currentFrames[0],r.rootOwner,r.networkId);
 digest(row.enrollmentDigest);
 const checkEnrollment=()=>matchPrior(enrollment,row.enrollmentDigest,e,'enrollment',r.rootOwner,r.networkId);
 const {instanceId,generation,minimumSequence,minimumFloor,scope}=profileInput;
 token(instanceId);integer(generation,1);integer(minimumSequence,1);integer(minimumFloor);
 check(minimumFloor<=minimumSequence,'SEQUENCE');
 const p={version:2,purpose,sourceId,enrollmentDigest:row.enrollmentDigest,instanceId,generation,minimumSequence,minimumFloor,
  subjectOwner,selection:{walletMobileQualifiedV1:scope},...at(profileInput,86400000,now,e)};
 profileScope(scope,plan,row,subjectOwner,now,p);
 if(role==='profile'){checkEnrollment();return draft(role,p,row.currentFrames[1],profileOwner,r.networkId);}
 const {sequence,floor:f,status,nonce,subjectKeyVersion,executionHeight}=currentInput;
 decimal(subjectKeyVersion);decimal(executionHeight);
 check(BigInt(executionHeight)>=BigInt(floor(row.previousExecutionHeight)),'HEIGHT');
 check(status==='active'&&nonce===row.expectedNonce,'NOT_CURRENT');
 text(nonce,/^[A-Za-z0-9_-]{43}$/);
 if(row.originalRegistrationDigest==='')check(subjectKeyVersion===scope.context.keyVersion,'REVISION');
 integer(sequence,1);integer(f);
 const seq=floor(row.previousSequence),oldFloor=floor(row.previousFloor);
 check(sequence>=Math.max(minimumSequence,seq)&&f>=Math.max(minimumFloor,oldFloor)&&f<=sequence&&oldFloor<=seq,'ROLLBACK');
 const head=sha(canonical(scope));
 if(row.previousHead!==''){
  digest(row.previousHead);check(sequence!==seq||head===row.previousHead,'HEAD');
 }
 const c={version:2,purpose,sourceId,enrollmentDigest:row.enrollmentDigest,profileDigest:profileSHA256,instanceId,
  generation,subjectOwner,subjectKeyVersion,sequence,floor:f,head,status,nonce,...at(currentInput,30000,now,scope)};
 checkEnrollment();
 matchPrior(profile,profileSHA256,p,'profile',profileOwner,r.networkId);
 return Object.freeze({...draft(role,c,row.currentFrames[2],currentOwner,r.networkId),executionHeight});
}

// The independent reviewer retains both the operator's complete receipt
// digest and the installation comparison from the native inquiry. Raw
// application identifiers, directory paths and request bytes do not enter.
export function compareInstallation(bytes,expectedReceipt,expectedInstallation,measurement){
 check(Buffer.isBuffer(bytes)&&bytes.length<=1536&&sha(bytes)===digest(expectedReceipt),'INSTALLATION_RECEIPT');
 check(Buffer.isBuffer(measurement)&&measurement.length<=1024,'MEASUREMENT');
 const record=JSON.parse(bytes);
 const requestSHA256=digest(record.requestSHA256),installationSHA256=digest(expectedInstallation);
 const expected=Buffer.from(JSON.stringify({requestSHA256,installationSHA256,measurement:JSON.parse(measurement)})+'\n');
 check(expected.equals(bytes),'INSTALLATION_BINDING');
 return requestSHA256;
}

// This step is after enrollment approval. Do not let a caller substitute
// a review digest or supply a source row not in the actual release.
export function prepareReviewed(role,manifest,mode,reference,material){
 check(role==='profile'||role==='current','ROLE');
 const review=openReviewedBuild();
 const started=Date.now(),tick=performance.now();
 check(Buffer.isBuffer(manifest)&&manifest.length<=524288,'MANIFEST');
 const raw=Buffer.from(manifest);
 const actual=compareManifest(raw,review.comparison.manifestSHA256);
 check(actual.headerSHA256===review.comparison.headerSHA256,'HEADER_PIN');
 const plan=JSON.parse(raw);
 const row=plan.rows.find(r=>r.mode===mode&&r.reference===reference);
 check(row,'SELECTOR');
 const request=compareInstallation(material.boundReceipt,material.boundReceiptSHA256,
   material.installationSHA256,material.measurement);
 review.checkInstallationRequest(request);
 const registered=(bytes,pin)=>{
  check(Buffer.isBuffer(bytes)&&bytes.length<=8388608&&sha(bytes)===digest(pin),'ROLE_PIN');
  const value=JSON.parse(bytes);
  check(Buffer.from(canonical(value)).equals(bytes)&&value.networkId===plan.networkID&&value.enabled===true&&
    value.algorithmVersion==='YNX-BATCH/v0.1','ROLE_NETWORK');
  owner(value.owner);decimal(value.activeRevision);decimal(value.executionHeight);
  return value;
 };
 const records=material.registeredOriginals;
 check(Array.isArray(records)&&records.length===4,'ROLES');
 const [root,profile,current,subject]=row.registeredDigests.map((pin,i)=>registered(records[i],pin));
 const height=subject.executionHeight;
 check(root.executionHeight===height&&profile.executionHeight===height&&current.executionHeight===height&&
    BigInt(height)>=BigInt(row.previousExecutionHeight),'HEIGHT');
 const original=row.originalRegistrationDigest===''?subject:registered(material.originalSubject,row.originalRegistrationDigest);
 const ctx=material.profileInput.scope.context;
 check(original.owner===subject.owner&&BigInt(original.executionHeight)<=BigInt(height)&&
    ctx.account===subject.owner&&ctx.keyVersion===original.activeRevision,'SOURCE_REGISTRATION');
 if(role==='current'){
  check(material.currentInput.subjectKeyVersion===subject.activeRevision&&
    material.currentInput.executionHeight===height,'REVISION');
 }
 const rootBytes=Buffer.from(material.root);
 check(JSON.parse(rootBytes).rootOwner===root.owner,'ROLE_OWNER');
 const proposal={...material,root:rootBytes,plan,row,subjectOwner:subject.owner,profileOwner:profile.owner,currentOwner:current.owner};
 const prepared=prepareUnsigned(role,proposal,started);
 const expires=role==='profile'?material.profileInput.scope.expiresAtMs:material.currentInput.expiresAtMs;
 review.checkInstallationRequest(request);
 const wall=Date.now();
 check(wall>=started&&Math.max(wall,started+performance.now()-tick)<expires,'EXPIRED_OR_UNBOUND');
 return Object.freeze({...prepared,executionHeight:height,keyVersion:(role==='profile'?profile:current).activeRevision});
}
