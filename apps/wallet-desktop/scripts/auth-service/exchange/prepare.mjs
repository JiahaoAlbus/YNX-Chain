// No issuer selection or decision is constructed here. Only a human-named
// first operation is accepted. An existing directory is never superseded.
import {randomBytes} from 'node:crypto';
import {writeFileSync,mkdirSync,lstatSync,realpathSync,openSync,closeSync,fsyncSync,constants} from 'node:fs';
import {dirname,join,isAbsolute} from 'node:path';
import {scheduledReview,digestOf} from '../../../src/publisher-window.mjs';
import {verifiedStage,check,sha,file} from '../commissioning/stage.mjs';

export function preflight(ctx,input,stamp,publicState,now){
  const {exact,inputs}=ctx;
  exact(stamp,['account','vaultId','snapshotDigest','readbackSHA256']);
  exact(input,['version','root','operationId','issuedAt','expiresAt','gatewayManifestDigest',
    'targetConsumerManifestDigest','roleExpiresAt','publisher','issuer','group','keyId']);
  exact(publicState,['version','holderPublicKey','rootAnchor','history','operations']);
  const {account,vaultId,readbackSHA256,snapshotDigest}=stamp;
  check(publicState.version===1&&publicState.rootAnchor===null&&Array.isArray(publicState.operations)&&
    publicState.operations.length===0&&Array.isArray(publicState.history)&&publicState.history.length===0&&
    readbackSHA256===digestOf(publicState)&&/^[a-f0-9]{64}$/.test(snapshotDigest)&&
    /^[a-f0-9]{32}$/.test(vaultId),'PREFLIGHT_ORIGINAL_ONLY');
  const {version,root,operationId,issuedAt,expiresAt,roleExpiresAt,gatewayManifestDigest,
    targetConsumerManifestDigest,publisher,issuer,group,keyId}=input;
  check(version===1&&[publisher,issuer,group].every(x=>Number.isSafeInteger(x)&&x>0)&&publisher!==issuer&&
    Number.isSafeInteger(roleExpiresAt)&&roleExpiresAt>expiresAt&&roleExpiresAt-issuedAt<=86400000&&
    typeof keyId==='string'&&/^[a-zA-Z0-9._:-]{1,128}$/.test(keyId)&&issuedAt>now,'PREFLIGHT_WINDOW');
  const plan={version:2,account,vaultId,root,operationId,holderPublicKey:publicState.holderPublicKey,
    registryDigest:inputs.registryDigest,gatewayManifestDigest,targetConsumerManifestDigest,issuedAt,expiresAt,
    nonce:randomBytes(32).toString('base64url')};
  const review=scheduledReview(plan);
  const exchange={version:1,reviewDigest:digestOf(review),operatorDigest:digestOf(plan),
    publisher,issuer,group,keyId,roleExpiresAt};
  const unsigned={version:1,sdkDigest:inputs.stamp.digest,rootDigest:digestOf(root),
    operationId,reviewDigest:exchange.reviewDigest,holderPublicKey:plan.holderPublicKey,
    targetConsumerManifestDigest,gatewayManifestDigest,keyId,roleExpiresAt};
  return {plan,review,exchange,unsigned};
}
export function saveNew(path,bytes){
  const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
  try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
  const dir=openSync(dirname(path),constants.O_DIRECTORY|constants.O_RDONLY|constants.O_NOFOLLOW);
  try{fsyncSync(dir);}finally{closeSync(dir);}
}
async function run([stage,proposal,pin,dir,selectionPin,out,...extra]){
  check(!extra.length&&process.getuid()>0&&[proposal,dir,out].every(isAbsolute),'PREFLIGHT_USAGE');
  const parent=dirname(out),stat=lstatSync(parent);
  check(stat.uid===process.getuid()&&(stat.mode&0o7777)===0o700&&realpathSync(parent)===parent,'PREFLIGHT_PARENT');
  const ctx=await verifiedStage(stage);
  function parse(path,digest){
    const data=file(path);
    check(data.length<16384&&sha(data)===digest,'PREFLIGHT_PIN');
    const value=JSON.parse(data.toString());
    check(Buffer.from(ctx.canonical(value)).equals(data),'PREFLIGHT_CANONICAL');
    return value;
  }
  const input=parse(proposal,pin),selection=parse(join(dir,'selection.json'),selectionPin);
  const readback=parse(join(dir,'readback.json'),selection.readbackSHA256);
  const {plan,review,exchange,unsigned}=preflight(ctx,input,selection,readback,Date.now());
  check(out===join(parent,sha(plan.operationId)),'PREFLIGHT_ORIGINAL_DIRECTORY');
  mkdirSync(out,{mode:0o700});
  const files={};
  for(const [name,value] of Object.entries({'first-enrollment.json':plan,'exchange.json':exchange,
    'review.json':review,'selection.unsigned':unsigned,'root.json':input.root})){
    saveNew(join(out,name),ctx.canonical(value));files[name]=digestOf(value);
  }
  check(Date.now()<plan.issuedAt,'PREFLIGHT_EXPIRED');
  const receipt={operationId:plan.operationId,files,snapshotDigest:selection.snapshotDigest,
    selectionPin,pin,reviewDigest:exchange.reviewDigest,approved:false,admitted:false};
  saveNew(join(out,'REVIEW-INDEX.json'),ctx.canonical(receipt));
  console.log(JSON.stringify(receipt));
}
if(import.meta.main)run(process.argv.slice(2)).catch(e=>{
  console.error(JSON.stringify({error:e.code||'PREPARATION_REFUSED',admitted:false}));process.exitCode=1;
});
