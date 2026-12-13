// For an independent Wallet release operator. The selected app is data only.
// This program never installs a file in the app, writes the original record,
// loads the selected JS or addon, issues credentials or calls a signer.
import {dirname,join,resolve} from 'node:path';
import {lstatSync,realpathSync,existsSync,openSync,constants as F,fsyncSync,closeSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {verifiedStage,verifiedWalletReview,walletReviewDigest,sha,check,file} from '../commissioning/stage.mjs';

const loader='src/original-auth-runtime-image-source-v1.js';
const emptyHash='215bb8b1f3a22e30d80144a6dbd2af6c9c996f6c87c0c19e3fb07c3e39cdff17';
const marker='const released=Object.freeze(';
const end='),owners=';
const checkedDigest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)&&!/^0+$/.test(x);

export function parseSelection(bytes,ctx){
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const i=text.indexOf(marker),j=text.indexOf(end,i+marker.length);
  check(i>=0&&j>i&&sha(text.slice(0,i+marker.length)+'[]'+text.slice(j))===emptyHash,'CLIENT_SELECTOR_PREIMAGE');
  const literal=text.slice(i+marker.length,j);
  check(literal!=='[]','AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED');
  const rows=JSON.parse(literal);
  check(Array.isArray(rows)&&rows.length===1&&ctx.canonical(rows)===literal,'CLIENT_SELECTOR_CANONICAL');
  const row=rows[0];
  ctx.exact(row,['recordPath','node','policy','sourceId','instanceId']);
  ctx.exact(row.node,['origin','spki','nativeChainId']);
  ctx.exact(row.policy,['rootDigest','enrollmentDigest','endpoint','spki','signatureContract','applicationId','productId']);
  ctx.exact(row.policy.signatureContract,['purpose','enrollmentFrame','profileFrame','currentFrame']);
  for(const id of [row.sourceId,row.instanceId]){
    check(typeof id==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(id),'CLIENT_ID');
  }
  const n=new URL(row.node.origin);
  check(n.origin===row.node.origin&&n.protocol==='https:'&&row.node.nativeChainId==='6423'&&
    checkedDigest(row.node.spki)&&row.policy.endpoint==='https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current'&&
    checkedDigest(row.policy.spki)&&checkedDigest(row.policy.rootDigest)&&checkedDigest(row.policy.enrollmentDigest),'CLIENT_NETWORK');
  check(typeof row.recordPath==='string'&&resolve(row.recordPath)===row.recordPath&&row.recordPath!=='/'&&
    !/[\x00-\x1f\\]/.test(row.recordPath),'CLIENT_RECORD_PATH');
  return row;
}
function protectedParents(path){
  for(let p=dirname(path);;p=dirname(p)){
    const s=lstatSync(p);
    check(s.isDirectory()&&s.uid===0&&!(s.mode&0o022),'CLIENT_UNPROTECTED_DIRECTORY');
    if(p==='/')break;
  }
}
function cleanTarget(path){
  protectedParents(path);
  check(!lstatSync(path,{throwIfNoEntry:false}),'CLIENT_ORIGINAL_ALREADY_PRESENT');
}
export function bindProjection(p,row,image,canonical,now){
  check(p.status==='active'&&p.nativeAdmission===false&&p.dataOnly===true&&p.historical!==true&&
    p.sourceId===row.sourceId&&p.instanceId===row.instanceId&&Number.isSafeInteger(p.expiresAtMs)&&
    Number.isSafeInteger(p.timeFloor)&&p.timeFloor<=now&&now<p.expiresAtMs&&p.runtimeImageBindingV1DATA&&
    canonical(p.runtimeImageBindingV1DATA)===canonical(image),'CLIENT_IMAGE_OR_LEASE');
}
function uniqueWrite(path,data){
  const parent=dirname(path),st=lstatSync(parent);
  check(realpathSync(parent)===parent&&st.isDirectory()&&st.uid===process.getuid()&&(st.mode&0o7777)===0o700,'CLIENT_OUTPUT_DIRECTORY');
  const fd=openSync(path,F.O_CREAT|F.O_WRONLY|F.O_EXCL|F.O_NOFOLLOW,0o600);
  try{writeFileSync(fd,data);fsyncSync(fd);}finally{closeSync(fd);}
  const dir=openSync(parent,F.O_DIRECTORY|F.O_RDONLY|F.O_NOFOLLOW);
  try{fsyncSync(dir);}finally{closeSync(dir);}
}
const ordinaryId='com.ynxweb4.wallet.macos';
const purpose='product-session-device-registered-finalization-source-v4';
// Scope checks only. Signature, lease and live revocation checks stay in
// dispatchOriginalSourceV2. Neither the app nor a CLI flag chooses authority.
export function checkWalletScope(ctx,row,record){
  check(ctx.inputs.stamp.digest===walletReviewDigest&&row.policy.applicationId===ordinaryId&&
    row.policy.productId==='wallet'&&row.policy.signatureContract.purpose===purpose,'CLIENT_WALLET_SCOPE');
  if(!record)return;
  const root=JSON.parse(record.rootRaw),env=JSON.parse(record.enrollmentRaw);
  check(root.networkId==='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f'&&
    root.purpose===purpose&&env.version===2&&env.algorithmVersion==='YNX-BATCH/v0.1'&&
    typeof env.body==='string'&&env.body.length<=87384,'CLIENT_WALLET_NETWORK');
  const bytes=Buffer.from(env.body,'base64url');
  check(bytes.length>0&&bytes.length<=65536&&bytes.toString('base64url')===env.body,'CLIENT_WALLET_BODY');
  const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  check(data.purpose===purpose&&data.sourceId===row.sourceId&&data.applicationId===ordinaryId&&
    data.platform==='macos'&&data.productId==='wallet'&&data.registryDigest===ctx.inputs.registryDigest,
    'CLIENT_WALLET_ENROLLMENT');
}
function walletPackage(ctx,app,sdk){
  const plist=join(app,'Contents/Info.plist'),prior=file(plist);
  const id=execFileSync('/usr/bin/plutil',['-extract','CFBundleIdentifier','raw','-o','-',plist],
    {env:{},encoding:'utf8',timeout:3000,maxBuffer:1024});
  check((id===ordinaryId||id===ordinaryId+'\n')&&prior.equals(file(plist)),'CLIENT_WALLET_APPLICATION');
  check(sha(file(join(sdk,'product-session-registry.json')))===ctx.inputs.registryFileDigest,'CLIENT_WALLET_REGISTRY');
  return sha(prior);
}
async function run(args){
  const wallet=args[0]==='--wallet-review';
  if(wallet)args=args.slice(1);
  check(args.length===2||args.length===5,'CLIENT_USAGE');
  const [stage,app,request,digest,output]=args;
  const c=await (wallet?verifiedWalletReview:verifiedStage)(stage);
  const sdk=join(app,'Contents/Resources/packages/wallet-auth');
  check(resolve(app)===app&&realpathSync(sdk)===sdk,'CLIENT_APP');
  const sourcePath=join(sdk,loader),source=file(sourcePath);
  const appPin=wallet?walletPackage(c,app,sdk):null;
  const row=parseSelection(source,c);
  if(wallet)checkWalletScope(c,row);
  else check(row.policy.productId!=='wallet'&&row.policy.applicationId!==ordinaryId,'CLIENT_REQUIRES_WALLET_REVIEW');
  protectedParents(sourcePath);
  check(process.getuid()!==0,'CLIENT_RUN_AS_USER');
  check(request&&output&&checkedDigest(digest),'CLIENT_APPROVED_REQUEST_REQUIRED');
  const {holdFile,ref}=await c.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const {OriginalAuthRuntimeImageFilesV1}=await c.load('src/original-auth-runtime-image-files-v1.js');
  const {dispatchOriginalSourceV2}=await c.load('native/original-auth-source-v2-dispatch.mjs');
  const {ORIGINAL_AUTH_RUNTIME_IMAGE_BINDING_V1_PURPOSES:purposes}=await c.load('native/original-auth-runtime-image-binding-v1.mjs');
  const held=[];
  const read=(pin,max)=>{
    protectedParents(pin.path);
    const handle=holdFile(pin,{publicOriginal:true,max});
    held.push(handle);
    const raw=handle.bytes;
    check(raw.equals(Buffer.from(c.canonical(JSON.parse(raw.toString())))),'CLIENT_CANONICAL_ORIGINAL');
    return raw.toString();
  };
  let files,material,report,first;
  try{
    protectedParents(request);
    const meta=lstatSync(request);
    check(meta.uid===0&&meta.isFile()&&meta.size>0&&meta.size<=65536,'CLIENT_REQUEST_OWNER');
    const pin=ref(request);
    check(pin.sha256===digest,'CLIENT_REQUEST_PIN');
    const decision=JSON.parse(read(pin,65536));
    c.exact(decision,['version','sdkDigest','selectorSHA256','runtimeImageBindingV1','recordPath','originals']);
    const image=decision.runtimeImageBindingV1;
    check(decision.version===1&&decision.sdkDigest===c.inputs.stamp.digest&&
      decision.selectorSHA256===sha(source)&&image.normalPackageRoot===sdk&&
      decision.recordPath===row.recordPath&&purposes.includes(row.policy.signatureContract.purpose),'CLIENT_RELEASE_PIN');
    cleanTarget(row.recordPath);
    const pins=decision.originals;
    c.exact(pins,['root','enrollment','profile','head']);
    const record={rootRaw:read(pins.root,16384),enrollmentRaw:read(pins.enrollment,393216),
      profileRaw:read(pins.profile,393216),headRaw:read(pins.head,393216)};
    check(sha(record.rootRaw)===row.policy.rootDigest&&sha(record.enrollmentRaw)===row.policy.enrollmentDigest,'CLIENT_IDENTITY_PIN');
    if(wallet)checkWalletScope(c,row,record);
    files=new OriginalAuthRuntimeImageFilesV1(image,row.policy.signatureContract.purpose);
    files.open();
    const current=()=>{
      if(wallet)check(walletPackage(c,app,sdk)===appPin,'CLIENT_WALLET_PACKAGE_CHANGED');
      files.rehash();files.current();
      for(const x of held)x.current();
      check(sha(file(sourcePath))===decision.selectorSHA256,'CLIENT_SELECTOR_CHANGED');
      cleanTarget(row.recordPath);
    };
    current();
    const now=Date.now(),start=performance.now();
    // Real dispatch verifies the historical submission, four role registrations
    // on both sides of a fresh nonce and the independently pinned current service.
    const {projection:p}=await dispatchOriginalSourceV2({operation:'auth-source-v2-native-node/v1',
      node:row.node,policy:row.policy,...record,previous:{sequence:0,floor:0,head:'',timeFloor:0,executionHeight:'0'}});
    current();
    const clock=Date.now();
    check(clock>=now&&clock>=p.timeFloor&&performance.now()>=start,'CLIENT_CLOCK');
    bindProjection(p,row,image,c.canonical,Math.max(clock,now+performance.now()-start));
    material=c.canonical(record);
    check(Buffer.byteLength(material)<=2097152,'CLIENT_RECORD_SIZE');
    report={sha256:sha(material),sequence:p.sequence,executionHeight:p.executionHeight,
      observedAtMs:clock,expiresAtMs:p.expiresAtMs,installed:false,admitted:false};
  }catch(error){first=error;throw error;}finally{
    let closeError;
    try{files?.close()}catch(e){closeError=e}
    for(const h of held.reverse())try{h.close()}catch(e){closeError??=e}
    if(closeError){
      if(first)console.error(JSON.stringify({cleanup:'CLIENT_CLOSE_FAILED'}));
      else throw closeError;
    }
  }
  check(Date.now()>=report.observedAtMs&&Date.now()<report.expiresAtMs,'CLIENT_WRITE_EXPIRED');
  check(resolve(output)===output&&!existsSync(output)&&!output.startsWith(app+'/')&&output!==row.recordPath,'CLIENT_NEW_OUTPUT');
  uniqueWrite(output,material);
  return report;
}
if(import.meta.main){
  try{console.log(JSON.stringify(await run(process.argv.slice(2))));}
  catch(e){
    const code=/^(?:CLIENT_|AUTH_|SERVICE6_|IMAGE_RELEASE_|WALLET_REVIEW_)[A-Z0-9_]+$/.test(e.code)?e.code:'CLIENT_RECORD_UNAVAILABLE';
    console.error(JSON.stringify({code,admitted:false,installed:false}));process.exitCode=1;
  }
}
