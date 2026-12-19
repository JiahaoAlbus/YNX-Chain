// Offline, installer-facing review only. Never run an executable or import
// modules from Wallet. No dispatch, network, Keychain, enrollment or writes.
import {execFileSync} from 'node:child_process';
import {lstatSync,realpathSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {runtimeInputs} from './runtime.mjs';
import {check,sha,verifiedWalletReview} from '../../../../scripts/auth-service/commissioning/stage.mjs';
import {parseSelection,checkWalletScope} from '../../../../scripts/auth-service/client-record/install.mjs';
import {V,A,S,N,REG,hex,registration} from '../../../../scripts/auth-service/transaction-profile/wire.mjs';

export const app='/Library/Application Support/YNX Wallet/Application/YNX Wallet.app';
const sdk=join(app,'Contents/Resources/packages/wallet-auth');
const role='product-session-device-registered-finalization-source-v4';
const fixedBase='/Library/Application Support/YNX Wallet/PQ-V2';
const registrySHA256='5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6';
const argumentsFor=d=>[app,d.uid,d.serviceUid,d.traversalGid,d.clientTeam,d.serviceTeam,d.cdHash,d.daemonCD,d.roleDigest,d.runtimeDigest];
const roles=['root','profile','current','subject'];
const decimal=(n,max)=>typeof n==='string'&&/^[1-9][0-9]{0,19}$/.test(n)&&BigInt(n)<=max;
const wire=f=>Buffer.from(JSON.stringify(f)+'\n');
const inactive=Object.freeze({dataOnly:true,registered:false,installed:false,current:false,authorized:false,
  transactionAuthorized:false,SourceAdmission:false,NativeAdmission:false,executed:false});
function readJSON(c,bytes){
  const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  check(Buffer.from(c.canonical(value)).equals(bytes),'PQ_REGISTER_CANONICAL');
  return value;
}
export function validateReview(c,d,uid,now){
  c.exact(d,['version','purpose','uid','serviceUid','traversalGid','clientTeam','serviceTeam',
    'cdHash','daemonCD','roleDigest','runtimeDigest','inspector','request','clientRecord',
    'registrations','registrationWindow','original','profileDigest','installationDigest']);
  c.exact(d.registrations,roles);
  c.exact(d.original,['device','inode','birthtimeNs']);
  c.exact(d.registrationWindow,['notBeforeMs','expiresAtMs']);
  check(d.version===1&&d.purpose==='YNX-WALLET-ISOLATED-PROFILE-REGISTRATION-REVIEW/v1'&&
    [uid,d.serviceUid,d.traversalGid].every(x=>decimal(x,2147483647n))&&d.uid===uid&&uid!==d.serviceUid,
    'PQ_REGISTER_SCOPE');
  check([d.clientTeam,d.serviceTeam].every(x=>typeof x==='string'&&/^[A-Z0-9]{10}$/.test(x))&&
    hex(d.cdHash,40)&&hex(d.daemonCD,40)&&d.cdHash!==d.daemonCD&&
    [d.roleDigest,d.runtimeDigest,d.profileDigest,d.installationDigest].every(x=>hex(x)),'PQ_REGISTER_RELEASE');
  check(Object.values(d.original).every(x=>decimal(x,0xffffffffffffffffn)),'PQ_REGISTER_ORIGINAL');
  const {notBeforeMs:start,expiresAtMs:end}=d.registrationWindow;
  check(Number.isSafeInteger(start)&&start>0&&Number.isSafeInteger(end)&&Number.isSafeInteger(now)&&
     start<=now&&now<end&&end-start<=30000,'PQ_REGISTER_ROLE_WINDOW');
}
export function matchMeasurement(d,line,compare){
  const identity=d.original,ns=BigInt(identity.birthtimeNs);
  const expected=[V,compare?'comparison':'measurement',...argumentsFor(d).slice(1),identity.device,identity.inode,
    String(ns/1000000000n),String(ns%1000000000n),registrySHA256];
  if(compare)expected.push(compare);
  check(Buffer.isBuffer(line)&&wire(expected).equals(line),'PQ_REGISTER_MEASUREMENTS');
}
export function compareOriginals(c,d,request,row,record,read){
  c.exact(request,['version','sdkDigest','selectorSHA256','runtimeImageBindingV1','recordPath','originals']);
  c.exact(request.originals,['root','enrollment','profile','head']);
  c.exact(record,['rootRaw','enrollmentRaw','profileRaw','headRaw']);
  check(request.version===1&&request.sdkDigest===c.inputs.stamp.digest&&
    request.runtimeImageBindingV1.normalPackageRoot===sdk&&request.recordPath===row.recordPath&&
    d.clientRecord.path===row.recordPath,'PQ_REGISTER_CLIENT_REQUEST');
  checkWalletScope(c,row,record);
  for(const field of ['root','enrollment','profile','head']){
    const max=field==='root'?16384:393216;
    const raw=record[field+'Raw'],bytes=read(request.originals[field],max);
    check(typeof raw==='string'&&raw.isWellFormed()&&Buffer.from(raw).equals(bytes),'PQ_REGISTER_ORIGINAL_MISMATCH');
    readJSON(c,bytes);
  }
  const installation=sha(c.canonical(request.runtimeImageBindingV1));
  check(sha(record.rootRaw)===row.policy.rootDigest&&sha(record.enrollmentRaw)===row.policy.enrollmentDigest&&
    sha(record.profileRaw)===d.profileDigest&&installation===d.installationDigest,'PQ_REGISTER_DIGEST');
}
export async function registryFor(c,bytes){
  const {parseProductSessionRegistry,productPlatformBinding}=await c.load('src/product-session-registry.js');
  check(sha(bytes)===registrySHA256&&c.inputs.registryFileDigest===registrySHA256,'PQ_REGISTER_REGISTRY');
  const parsed=parseProductSessionRegistry(JSON.parse(bytes)),p=productPlatformBinding(parsed,'wallet','macos');
  check(sha(c.canonical(parsed))===REG&&p.applicationId===A&&p.bundleId===A&&p.clientId==='ynx-wallet-macos-v1'&&
    p.origin==='app://macos/'+A&&p.chainId==='ynx_6423-1'&&p.callback==='ynxwallet://wallet-auth/callback'&&
    c.canonical(p.scopes)==='["account:read"]','PQ_REGISTER_WALLET');
  return p;
}
// Exported for cross-parser checks. This pure transformation never supplies
// the CLI with measurements or authorization.
export function describeDATA(d,record){
  const line=wire([V,'registration',d.uid,A,d.cdHash,S,d.daemonCD,d.serviceUid,
    sha(record.rootRaw),sha(record.enrollmentRaw),sha(record.profileRaw),d.installationDigest,REG,N,'6423',
    d.original.device,d.original.inode]);
  const r=registration(line);
  return {...inactive,registrationDigest:r.registrationDigest,admissionCandidate:line.toString('utf8'),
    clientTeam:d.clientTeam,serviceTeam:d.serviceTeam,roleDigest:d.roleDigest,runtimeDigest:d.runtimeDigest,
    headDigest:sha(record.headRaw),original:d.original,traversalGid:d.traversalGid};
}

function protectedPath(p){
  check(typeof p==='string'&&resolve(p)===p&&p!=='/'&&realpathSync.native(p)===p,'PQ_REGISTER_PATH');
  for(let path=dirname(p);;path=dirname(path)){
    const s=lstatSync(path);
    check(s.isDirectory()&&!(s.mode&0o022)&&s.uid===0,'PQ_REGISTER_PARENT');
    if(path==='/')break;
  }
}
async function review(stage,path,digest,compare){
  check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()!==0&&process.getuid()===process.geteuid()&&
    process.getgid()===process.getegid()&&hex(digest),'PQ_REGISTER_ARGUMENT');
  const c=await verifiedWalletReview(stage);
  const {holdFile,ref}=await c.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const {OriginalAuthRuntimeImageFilesV1}=await c.load('src/original-auth-runtime-image-files-v1.js');
  const {verifyOriginalAuthSourceTransitionV2}=await c.load('native/original-auth-identity-source-v2-verifier.mjs');
  const {parsePQAccountAuthorization}=await c.load('src/pq-wallet-policy.js');
  const held=[];
  let image,failed=false;
  const hold=(pin,max,tool=false)=>{
    protectedPath(pin.path);
    const handle=holdFile(pin,{publicOriginal:!tool,max});
    held.push(handle);return handle.bytes;
  };
  const publicFile=(target,max)=>{
    protectedPath(target);
    const s=lstatSync(target);
    check(s.isFile()&&s.nlink===1&&s.uid===0&&s.size<=max&&!(s.mode&0o022),'PQ_REGISTER_PUBLIC_FILE');
    return ref(target);
  };
  try{
    const pin=publicFile(path,65536);
    check(pin.sha256===digest,'PQ_REGISTER_REVIEW_PIN');
    const d=readJSON(c,hold(pin,65536)),uid=String(process.getuid());
    const time=Date.now(),start=performance.now();
    const now=()=>{
      const t=Date.now();
      check(t>=time,'PQ_REGISTER_CLOCK');
      const at=Math.max(t,time+Math.floor(performance.now()-start));
      validateReview(c,d,uid,at);
      return at;
    };
    now();
    const request=readJSON(c,hold(d.request,65536));
    const installed=(name,max)=>{
      const entry=publicFile(join(sdk,name),max);
      // Signed package leaves may be 0644. They still need root ownership,
      // protected parents and a held single-link tuple, checked on both sides.
      const h=holdFile(entry,{max});held.push(h);return h.bytes;
    };
    const source=installed('src/original-auth-runtime-image-source-v1.js',65536);
    check(request.selectorSHA256===sha(source),'PQ_REGISTER_SELECTOR');
    const row=parseSelection(source,c);
    const record=readJSON(c,hold(d.clientRecord,2097152));
    compareOriginals(c,d,request,row,record,hold);
    const client=await registryFor(c,installed('product-session-registry.json',65536));
    const views={},owners=new Set();
    for(const key of roles){
      const raw=readJSON(c,hold(d.registrations[key],393216));
      owners.add(raw.owner);
      views[key]=parsePQAccountAuthorization(raw,{chainId:N,nativeChainId:'6423',owner:raw.owner});
    }
    check(owners.size===4&&!owners.has('0x'+'0'.repeat(40)),'PQ_REGISTER_ROLES');
    check(new Set(roles.map(k=>views[k].executionHeight)).size===1,'PQ_REGISTER_HEIGHT');
    const head=JSON.parse(record.headRaw),nonce=JSON.parse(Buffer.from(head.body,'base64url')).nonce;
    const verify=()=>{
      const p=verifyOriginalAuthSourceTransitionV2(record.rootRaw,record.enrollmentRaw,record.profileRaw,record.headRaw,
        row.policy,views,nonce,{sequence:0,floor:0,head:'',timeFloor:0,executionHeight:'0'},now());
      const expected=p.selection.productSessionDeviceV4RegisteredFinalization.expected;
      check(p.historical===true&&p.status==='active'&&p.nativeAdmission===false&&p.dataOnly===true&&
        p.sourceId===row.sourceId&&p.instanceId===row.instanceId&&p.profileDigest===d.profileDigest&&
        c.canonical(p.runtimeImageBindingV1DATA)===c.canonical(request.runtimeImageBindingV1)&&
        ['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback'].every(k=>
          expected[k]===client[k])&&expected.networkId===N&&expected.canonicalOwner===p.subjectOwner,'PQ_REGISTER_SUBJECT');
      return p.executionHeight;
    };
    const height=verify();
    image=new OriginalAuthRuntimeImageFilesV1(request.runtimeImageBindingV1,role);
    image.open();
    const candidate=describeDATA(d,record);
    if(compare)check(candidate.registrationDigest===compare,'PQ_REGISTER_APPROVED_ROW');
    const table=publicFile(join(fixedBase,'runtime.tsv'),1048576);
    check(table.sha256===d.runtimeDigest&&table.gid===0&&table.mode===0o444,'PQ_REGISTER_RUNTIME_DIGEST');
    runtimeInputs(hold(table,1048576));
    const tool=d.inspector;
    check(tool.uid===0&&!(tool.mode&0o022)&&(tool.mode&0o7000)===0&&(tool.mode&0o111)!==0&&
      !tool.path.startsWith(app+'/')&&!tool.path.startsWith(fixedBase+'/'),
      'PQ_REGISTER_TOOL');
    hold(tool,16*1024*1024,true);
    const recheck=()=>{
      image.rehash();image.current();
      for(const item of held)item.current();
      now();
    };
    recheck();
    const args=argumentsFor(d);
    if(compare)args.push(compare);
    let result;
    try{
      result=execFileSync(tool.path,args,{env:{LC_ALL:'C'},cwd:'/',timeout:15000,maxBuffer:4096,stdio:['ignore','pipe','pipe']});
    }catch(error){
      const original=/^PQ_PROFILE_MEASUREMENT_REFUSED \((22[0-9]{2})\)\n$/.exec(error.stderr?.toString());
      check(false,'PQ_REGISTER_NATIVE_'+(original?.[1]??'REFUSED'));
    }
    matchMeasurement(d,result,compare);
    check(verify()===height,'PQ_REGISTER_HEIGHT');
    recheck();
    return {...candidate,admissionCompared:!!compare,reviewSHA256:digest,clientRecordSHA256:d.clientRecord.sha256,
      historicalHeadOnly:true,registrationHeight:height,validBeforeMs:d.registrationWindow.expiresAtMs};
  }catch(e){failed=true;throw e;}
  finally{
    let debt;
    try{image?.close();}catch(e){debt=e;}
    for(const handle of held.reverse())try{handle.close();}catch(e){debt??=e;}
    if(debt&&!failed)throw debt;
    if(debt&&failed)process.stderr.write('PQ_REGISTER_CLOSE_UNCONFIRMED\n');
  }
}
if(import.meta.main){
  try{
    const args=process.argv.slice(2);
    const comparison=args[0]==='--compare-installed';
    check(process.execArgv.join(' ')==='--no-addons'&&
      (comparison?(args.length===5&&hex(args[4])):args.length===3),'PQ_REGISTER_USAGE');
    const output=await review(...(comparison?args.slice(1):args));
    check(Date.now()<output.validBeforeMs,'PQ_REGISTER_ROLE_WINDOW');
    process.stdout.write(JSON.stringify(output)+'\n');
  }catch(e){
    const known=/^(PQ_REGISTER_|CLIENT_|AUTH_|SERVICE6_|IMAGE_RELEASE_|WALLET_REVIEW_)[A-Z0-9_]+$/.test(e?.code);
    const code=known?e.code:e?.code==='ENOENT'?'PQ_REGISTER_REQUIRED_FILE_ABSENT':
      ['EPERM','EACCES'].includes(e?.code)?'PQ_REGISTER_UNREADABLE':'PQ_REGISTER_REFUSED';
    process.stderr.write(JSON.stringify({code,...inactive})+'\n');process.exitCode=1;
  }
}
