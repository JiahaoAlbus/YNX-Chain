// Stage unsigned inputs from pre-approved public identities before issuing a
// Wallet enrollment. No path to key loading, private operations or grants.
import {join,dirname,resolve} from 'node:path';
import {lstatSync,realpathSync,mkdirSync,writeFileSync} from 'node:fs';
import {verifiedStage,verifiedWalletReview,walletReviewDigest,check,sha,file} from '../commissioning/stage.mjs';
import {prepareSource} from '../commissioning/source.mjs';
import {captureRegistration} from './live.mjs';

export async function prepareFirstEnrollment(c,request,now){
  const {canonical,exact}=c;
  exact(request,['version','sdkDigest','node','networkId','roles','purpose','signatureContract','rootId','sourceId',
    'applicationId','productId','currentStatePath','spki','issuedAtMs','expiresAtMs']);
  const {version,sdkDigest,node,networkId,roles,purpose,rootId,sourceId,applicationId,productId,currentStatePath,
    spki,issuedAtMs,expiresAtMs}=request;
  const names=['root','profile','current','subject'];
  exact(roles,names);
  const v4=await c.load('native/original-product-device-v4-registered-finalization-source-contract.mjs');
  const v5=await c.load('native/original-product-session-http-v5-source-contract.mjs');
  const operations=purpose===v4.PRODUCT_DEVICE_V4_REGISTERED_FINALIZATION_PURPOSE?
    v4.PRODUCT_DEVICE_V4_REGISTERED_FINALIZATION_OPERATIONS:purpose===v5.PRODUCT_SESSION_HTTP_PROOF_V5_SOURCE_PURPOSE?
    v5.PRODUCT_SESSION_HTTP_PROOF_V5_SOURCE_OPERATIONS:null;
  const {productPlatformBinding}=await c.load('src/product-session-registry.js');
  const client=c.inputs.stamp.digest===walletReviewDigest;
  const product=productPlatformBinding(JSON.parse(file(join(c.sdk,'product-session-registry.json'))),client?'wallet':'developer','macos');
  if(client)check(purpose===v4.PRODUCT_DEVICE_V4_REGISTERED_FINALIZATION_PURPOSE&&
    product.applicationId==='com.ynxweb4.wallet.macos'&&product.callback==='ynxwallet://wallet-auth/callback'&&
    product.clientId==='ynx-wallet-macos-v1'&&canonical(product.scopes)==='["account:read"]','REGISTRY_CLIENT_BINDING');
  const id=v=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
  check(version===1&&sdkDigest===c.inputs.stamp.digest&&operations&&id(rootId)&&id(sourceId)&&
    product.chainId==='ynx_6423-1'&&productId===product.productId&&applicationId===product.applicationId&&typeof applicationId==='string'&&/^[A-Za-z][A-Za-z0-9.-]{2,131}$/.test(applicationId)&&
    typeof currentStatePath==='string'&&resolve(currentStatePath)===currentStatePath&&currentStatePath!=='/'&&
    !/[\x00-\x1f\\]/.test(currentStatePath)&&typeof spki==='string'&&/^[0-9a-f]{64}$/.test(spki)&&
    !/^0+$/.test(spki)&&Number.isSafeInteger(issuedAtMs)&&Number.isSafeInteger(expiresAtMs)&&
    issuedAtMs<=now&&now<expiresAtMs&&expiresAtMs-issuedAtMs<=86400000,'REGISTRY_SCOPE');
  const {signatureContract}=request;
  exact(signatureContract,['purpose','enrollmentFrame','profileFrame','currentFrame']);
  check(signatureContract.purpose===purpose,'REGISTRY_SIGNATURE_SCOPE');
  const capture=await captureRegistration(c,node,networkId,names.map(k=>roles[k]));
  const root=canonical({version:2,algorithmVersion:'YNX-BATCH/v0.1',purpose,rootId,networkId,rootOwner:roles.root.owner});
  const enrollment=canonical({version:2,purpose,rootId,rootOwner:roles.root.owner,sourceId,service:purpose,
    productId,platform:'macos',applicationId,gatewayOrigin:'https://wallet-auth.ynxweb4.com',
    registryDigest:c.inputs.registryDigest,profileOwner:roles.profile.owner,currentOwner:roles.current.owner,
    endpoint:'https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current',spki,currentStatePath,operations,issuedAtMs,expiresAtMs});
  // Only the unsigned body exists at this point. Scope its hash to this
  // offline preflight. Never export that policy or use it to pin a signed
  // enrollment. The released verifier requires the actual envelope digest.
  const policy={signatureContract,applicationId,productId,rootDigest:sha(root),enrollmentDigest:sha(enrollment),
    endpoint:JSON.parse(enrollment).endpoint,spki};
  const finalChecks=[];
  const {message,review}=await prepareSource({...c,finalChecks,read:(bytes,max)=>{
    check(typeof bytes==='string'&&Buffer.byteLength(bytes)<=max,'REGISTRY_INPUT_SIZE');
    return bytes;
  }},{node,root,policy,registrations:capture.policies,
    registrationWindow:{notBeforeMs:capture.observedAtMs,expiresAtMs:capture.observedAtMs+5000},
    action:{role:'enrollment',enrollment:null,body:enrollment}},'issuer-request');
  for(const verify of finalChecks)verify();
  check(review.messageSHA256===sha(message)&&review.bodySHA256===sha(enrollment)&&
    review.owner===roles.root.owner,'REGISTRY_REVIEW');
  // Share only the comparison code. It is not evidence of a successful
  // application or a substitute for the original key-possession proof.
  const {PQ_PROTOCOL_VERSION,PQ_SUITE}=await c.load('src/pq-wallet-contract.js');
  const {owner,pkA,pkB}=roles.subject;
  const subjectFingerprint=sha(canonical({kind:'YNX_WALLET_PQ_PUBLIC_PROPOSAL/v1',
    protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,networkId,nativeChainId:node.nativeChainId,owner,pkA,pkB}));
  return {capture,root,enrollment,message,review,subjectFingerprint};
}
async function run(){
  const client=process.argv[2]==='--wallet-review';
  const [stage,path,pin,out]=process.argv.slice(client?3:2);
  check(process.argv.length===(client?7:6)&&process.getuid()!==0&&resolve(path)===path&&resolve(out)===out&&
    /^[a-f0-9]{64}$/.test(pin),'REGISTRY_USAGE');
  const parent=dirname(out),s=lstatSync(parent);
  check(s.isDirectory()&&parent===realpathSync(parent)&&s.uid===process.getuid()&&
    (s.mode&0o7777)===0o700,'REGISTRY_DESTINATION');
  const c=await (client?verifiedWalletReview:verifiedStage)(stage);
  for(let p=dirname(path);;p=dirname(p)){
    const f=lstatSync(p);
    check(f.isDirectory()&&f.uid===0&&!(f.mode&0o022),'REGISTRY_REVIEW_PARENT');
    if(p==='/')break;
  }
  const {holdFile,ref}=await c.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const file=ref(path);
  check(file.uid===0&&file.sha256===pin,'REGISTRY_PIN');
  const handle=holdFile(file,{publicOriginal:true,max:65536});
  let receipt;
  try{
    const request=JSON.parse(handle.bytes.toString('utf8'));
    check(handle.bytes.equals(Buffer.from(c.canonical(request))),'REGISTRY_REVIEW_CANONICAL');
    const {capture,root,enrollment,message,review,subjectFingerprint}=await prepareFirstEnrollment(c,request,Date.now());
    handle.current();
    const exclusive=Math.min(request.expiresAtMs,capture.observedAtMs+5000);
    const checkTime=()=>check(Date.now()>=capture.observedAtMs&&Date.now()<exclusive,'REGISTRY_EXPIRED');
    checkTime();
    mkdirSync(out,{mode:0o700});
    const files={};
    for(const [name,bytes] of Object.entries({'request.bytes':message,'unsigned-review.json':c.canonical(review),
      'root.candidate':root,'enrollment-body.candidate':enrollment,
      ...Object.fromEntries(Object.entries(capture.policies).map(([k,v])=>[k+'.policy',v]))})){
      writeFileSync(join(out,name),bytes,{flag:'wx',mode:0o600});files[name]=sha(bytes);
    }
    handle.current();checkTime();
    receipt={files,subjectFingerprint,selectionSHA256:pin,
      ...(client?{applicationId:request.applicationId,registryDigest:c.inputs.registryDigest,sdkDigest:c.inputs.stamp.digest}:{}),checkpoint:capture.checkpoint,observedAtMs:capture.observedAtMs,
      validUntilExclusive:exclusive,approved:false,identityIssued:false};
  }finally{handle.close();}
  check(Date.now()<receipt.validUntilExclusive,'REGISTRY_EXPIRED');
  const bytes=c.canonical(receipt);
  writeFileSync(join(out,'REVIEW.json'),bytes,{flag:'wx',mode:0o600});
  console.log(JSON.stringify({reviewSHA256:sha(bytes),identityIssued:false,approved:false}));
}
if(import.meta.main)try{await run()}catch(e){
  console.error(JSON.stringify({error:/^[A-Z0-9_]+$/.test(e.code)?e.code:'REGISTRY_PREPARATION_FAILED',approved:false}));
  process.exitCode=1;
}
