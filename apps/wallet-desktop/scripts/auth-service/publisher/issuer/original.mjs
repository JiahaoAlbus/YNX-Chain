import {createPublicKey,verify} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {dirname} from 'node:path';
import {verifiedStage,check,sha} from '../../commissioning/stage.mjs';
import {preparePublisher,publisherDomain} from '../protocol.mjs';

export async function context(stage){
  const ctx=await verifiedStage(stage);
  ctx.enrollment=await ctx.load('src/original-wallet-service-role-enrollment-state.js');
  ctx.admission=await ctx.load('src/original-wallet-service-admission.js');
  ctx.protected=await ctx.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  ctx.read=(await ctx.load('src/original-operation-protected-startup.js')).readOriginalOperationProtectedSource;
  ctx.parse=raw=>{
    const v=JSON.parse(raw.toString('utf8'),(key,value)=>{check(key!=='__proto__','ISSUER_INPUT');return value;});
    check(Buffer.from(ctx.canonical(v)).equals(raw),'ISSUER_CANONICAL');
    return v;
  };
  return ctx;
}
export function administrative(ctx,path,digest){
  function custody(){
    for(let p=dirname(path);;p=dirname(p)){
      const s=lstatSync(p);
      check(s.isDirectory()&&s.uid===0&&!(s.mode&0o022),'ISSUER_ADMIN_PARENT');
      if(p==='/')break;
    }
    const s=lstatSync(path);
    check(s.isFile()&&s.uid===0&&[0o400,0o444,0o600].includes(s.mode&0o7777)&&s.size>0&&s.size<=8192,'ISSUER_ADMIN');
  }
  custody();
  const ref=ctx.protected.ref(path);
  check(ref.sha256===digest,'ISSUER_ADMIN_DIGEST');
  const h=ctx.protected.holdFile(ref,{publicOriginal:true,max:8192});
  try{
    const value=ctx.parse(h.bytes);
    return {value,current(){custody();h.current();},close(){h.close();}};
  }catch(e){h.close();throw e;}
}
const raw32=v=>typeof v==='string'&&v.length===43&&Buffer.from(v,'base64url').length===32&&Buffer.from(v,'base64url').toString('base64url')===v;
const rawKey=root=>createPublicKey(root.publicKey).export({format:'der',type:'spki'}).subarray(-32).toString('base64url');
const token=v=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(v);
export function validatePlan(ctx,admin,root,review,id){
  const {exact,canonical}=ctx;
  exact(admin,['version','purpose','ledger','selection']);
  check(admin.version===1&&admin.purpose==='ynx-wallet-publisher-device/v1'&&canonical(id)===canonical(admin.ledger),
    'ISSUER_ADMIN_BINDING');
  validateSelection(ctx,admin.selection,root,review);
}
export function validateSelection(ctx,s,root,review){
  const {exact,canonical,enrollment,inputs}=ctx;
  exact(s,['version','sdkDigest','rootDigest','operationId','reviewDigest','holderPublicKey',
    'targetConsumerManifestDigest','gatewayManifestDigest','keyId','decision','roleExpiresAt']);
  enrollment.prepareOriginalWalletServiceRoleEnrollmentReview(review);
  exact(root,['version','rootId','rootKeyId','purpose','publicKey']);
  check(root.version===1&&root.rootId===review.rootId&&root.rootKeyId===review.rootKeyId&&
    root.purpose===review.purpose&&typeof root.publicKey==='string'&&
    root.publicKey.startsWith('-----BEGIN PUBLIC KEY-----')&&!root.publicKey.includes('PRIVATE KEY'),'ISSUER_ROOT');
  const key=createPublicKey(root.publicKey);
  check(key.asymmetricKeyType==='ed25519'&&key.export({type:'spki',format:'pem'})===root.publicKey&&
    rawKey(root)!==review.holderPublicKey,'ISSUER_ROOT_KEY');
  check(s.version===1&&s.sdkDigest===inputs.stamp.digest&&s.rootDigest===sha(canonical(root))&&
    s.reviewDigest===sha(canonical(review))&&s.operationId===review.operationId&&raw32(review.nonce)&&
    s.holderPublicKey===review.holderPublicKey&&token(s.keyId)&&s.gatewayManifestDigest===review.gatewayManifestDigest&&
    s.targetConsumerManifestDigest===review.targetConsumerManifestDigest&&inputs.registryDigest===review.registryDigest&&
    ['approved','revoked'].includes(s.decision)&&Number.isSafeInteger(s.roleExpiresAt)&&
    s.roleExpiresAt>review.issuedAt&&s.roleExpiresAt-review.issuedAt<=86400000,'ISSUER_SELECTION');
}
export function bindPlan(ctx,db,admin,root,review,current){
  validatePlan(ctx,admin,root,review,admin.ledger);
  const plannedAt=Date.now();
  check(plannedAt<review.issuedAt,'ISSUER_PREBIND_REQUIRED');
  current();
  db.plan({review,selection:admin.selection,adminDigest:sha(ctx.canonical(admin)),plannedAt,
    receipt:null,role:null,withdrawn:null});
  current();
  db.confirmPlan(review.operationId,current);
  current();
}
export function checkOriginal(ctx,op,root,phase,original){
  const {canonical,exact}=ctx,s=op.selection,r=op.review;
  check(phase==='receipt'||phase==='role','ISSUER_PHASE');
  const receipt=phase==='receipt';
  const domain=receipt?ctx.enrollment.ORIGINAL_WALLET_SERVICE_ROLE_RECEIPT_DOMAIN:publisherDomain;
  let body;
  if(receipt){
    exact(original,['body','signature']);
    body={...r,version:'ynx-wallet-service-role-enrollment-receipt/v1',decision:s.decision,
      reviewDigest:s.reviewDigest,roleExpiresAt:s.roleExpiresAt};
    check(canonical(original.body)===canonical(body),'ISSUER_RECEIPT_BINDING');
  }else{
    check(s.decision==='approved'&&op.receipt?.original,'ISSUER_RECEIPT_REQUIRED');
    const publicKey=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),
      Buffer.from(r.holderPublicKey,'base64url')]),format:'der',type:'spki'}).export({type:'spki',format:'pem'});
    body={version:1,purpose:r.purpose,rootId:r.rootId,rootKeyId:r.rootKeyId,keyId:s.keyId,publicKey,
      environment:'testnet',service:r.service,productId:r.productId,platform:r.platform,gatewayOrigin:r.gatewayOrigin,
      registryDigest:r.registryDigest,issuedAtMs:r.issuedAt,expiresAtMs:s.roleExpiresAt,registrationNonce:r.nonce};
    check(canonical(original)===canonical({...body,signature:original.signature}),'ISSUER_ROLE_BINDING');
  }
  const message=Buffer.from(domain+canonical(body));
  check(sha(message)===op[phase]?.requestDigest,'ISSUER_MESSAGE');
  const sig=original.signature;
  check(typeof sig==='string'&&sig.length===86&&Buffer.from(sig,'base64url').toString('base64url')===sig&&
    verify(null,message,root.publicKey,Buffer.from(sig,'base64url')),'ISSUER_SIGNATURE');
}
export function status(ctx,op,root,reviewDigest,now){
  const {review,selection:s}=op;
  check(s.reviewDigest===reviewDigest&&s.rootDigest===sha(ctx.canonical(root))&&
    sha(ctx.canonical(review))===reviewDigest,'ISSUER_LOOKUP_BINDING');
  const receipt=op.receipt?.original??null,role=op.role?.original??null;
  if(receipt)checkOriginal(ctx,op,root,'receipt',receipt);
  if(role)checkOriginal(ctx,op,root,'role',role);
  const pending=!op.confirmedAt||(op.receipt&&!receipt)||(op.role&&!role);
  const expired=now>=s.roleExpiresAt||(!receipt&&now>=review.expiresAt)||
    (receipt!==null&&op.receipt.recordedAt>=review.expiresAt&&!role)||
    [op.plannedAt,op.confirmedAt,op.receipt?.recordedAt,op.role?.recordedAt].some(t=>t!==undefined&&now<t);
  const state=op.withdrawn?'WITHDRAWN':pending?'UNKNOWN':receipt&&s.decision==='revoked'?'REVOKED':
    expired?'EXPIRED':role?'ROLE':receipt?'RECEIPT':'PLANNED';
  return {operationId:review.operationId,reviewDigest,state,receipt,role,expired,
    outstanding:pending?'UNKNOWN':null,latestVerified:false,admitted:false};
}
export function request(ctx,op,root,admin,readback,phase,now){
  const s=op.selection;
  check(!op.withdrawn&&op.adminDigest===sha(ctx.canonical(admin))&&
    ctx.canonical(s)===ctx.canonical(admin.selection)&&op.plannedAt<=op.confirmedAt&&
    op.confirmedAt<op.review.issuedAt&&now>=op.review.issuedAt,
    'ISSUER_PREBIND_REQUIRED');
  const {message}=preparePublisher(ctx,readback,root,s,phase+'-request',now);
  if(phase==='role'){
    check(op.receipt?.original&&op.receipt.recordedAt<op.review.expiresAt&&ctx.canonical(op.receipt.original)===ctx.canonical(readback.history[0].receipt),
      'ISSUER_RECEIPT_REQUIRED');
    checkOriginal(ctx,op,root,'receipt',op.receipt.original);
  }
  return message;
}
