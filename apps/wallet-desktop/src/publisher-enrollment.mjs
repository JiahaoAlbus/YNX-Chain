// Dedicated service operator only. No renderer, IPC, network or signing entry.
// The first holder is a public key proposal; it confers no service capability.
import {createHash,createPublicKey,generateKeyPairSync,randomBytes} from 'node:crypto';
import {lstatSync,realpathSync,openSync,fstatSync,readFileSync,constants as F,closeSync} from 'node:fs';
import {dirname} from 'node:path';
import {canonicalJSON,exactFields} from '../../../packages/wallet-auth/src/canonical.js';
import {ORIGINAL_WALLET_SERVICE_ROLE_PURPOSE as purpose,initializeOriginalWalletServiceRoleHolder,
  createOriginalWalletServiceRoleEnrollmentCodec} from '../../../packages/wallet-auth/src/original-wallet-service-role-enrollment-state.js';

import {scheduledReview,digestOf} from './publisher-window.mjs';
const planPath='/Library/Application Support/YNX Wallet QA/Publisher/first-enrollment.json';
const hash=x=>createHash('sha256').update(x).digest('hex');
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)&&!/^0+$/.test(x);
function requireInput(ok){if(!ok)throw Object.assign(Error('Original publisher request unavailable'),{code:'PUBLISHER_ORIGINAL_REQUIRED'});}
const same=(a,b)=>['dev','ino','mode','uid','size','mtimeMs','ctimeMs','nlink'].every(k=>a[k]===b[k]);
function original(pin,path=planPath){
  requireInput(process.platform==='darwin'&&process.getuid()!==0&&(pin===null?path!==planPath:digest(pin)));
  for(let dir=dirname(path);;dir=dirname(dir)){
    const s=lstatSync(dir);
    requireInput(s.isDirectory()&&s.uid===0&&!(s.mode&0o022));
    if(dir==='/')break;
  }
  const s=lstatSync(path);
  requireInput(realpathSync(path)===path&&s.isFile()&&s.nlink===1&&s.uid===0&&
    (s.mode&0o7777)===0o444&&s.size>0&&s.size<=8192);
  const fd=openSync(path,F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK);
  try{
    requireInput(same(s,fstatSync(fd)));
    const bytes=readFileSync(fd);
    requireInput(same(s,fstatSync(fd))&&same(s,lstatSync(path))&&(pin===null||hash(bytes)===pin));
    const record=JSON.parse(bytes.toString());
    requireInput(Buffer.from(canonicalJSON(record)).equals(bytes));
    return record;
  }finally{closeSync(fd);}
}
export function firstHolder(state){
  requireInput(!state.holder&&!state.rootAnchor&&!state.operations.length&&!state.history.length);
  const pair=generateKeyPairSync('ed25519');
  const pkcs8=pair.privateKey.export({type:'pkcs8',format:'der'});
  try{
    return initializeOriginalWalletServiceRoleHolder(state,{
      publicKey:pair.publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64url'),
      privateKeyPKCS8:pkcs8.toString('base64url')});
  }finally{pkcs8.fill(0);}
}

export function firstPublisherOperation(pin,account,vaultId,holderPublicKey,now){
  const plan=original(pin);
  const scheduled=plan.version===2?scheduledReview(plan):null;
  if(!scheduled)exactFields(plan,['version','account','vaultId','holderPublicKey','root','operationId','registryDigest',
    'gatewayManifestDigest','targetConsumerManifestDigest','issuedAt','expiresAt']);
  const {root,operationId,registryDigest,gatewayManifestDigest,targetConsumerManifestDigest,issuedAt,expiresAt}=plan;
  exactFields(root,['version','purpose','rootId','rootKeyId','publicKey']);
  requireInput((plan.version===1||scheduled!==null)&&plan.account===account&&plan.vaultId===vaultId&&plan.holderPublicKey===holderPublicKey&&
    root.version===1&&root.purpose===purpose&&typeof root.publicKey==='string'&&root.publicKey.startsWith('-----BEGIN PUBLIC KEY-----')&&
    !root.publicKey.includes('PRIVATE')&&[registryDigest,gatewayManifestDigest,targetConsumerManifestDigest].every(digest));
  const key=createPublicKey(root.publicKey);
  requireInput(key.asymmetricKeyType==='ed25519'&&root.publicKey===key.export({type:'spki',format:'pem'}));
  const {rootId,rootKeyId}=root;
  const publicKey=key.export({type:'spki',format:'der'}).subarray(-32).toString('base64url');
  requireInput(publicKey!==holderPublicKey);
  const binding={registryDigest,gatewayManifestDigest,targetConsumerManifestDigest};
  const codec=createOriginalWalletServiceRoleEnrollmentCodec({...binding,rootAnchor:{rootId,rootKeyId,purpose,publicKey},now});
  const current=()=>{original(pin);const t=now();requireInput(Number.isSafeInteger(t)&&issuedAt<=t&&t<expiresAt);};
  function begin(state){
    current();
    requireInput(!state.rootAnchor&&!state.operations.length&&!state.history.length);
    return codec.begin(state,scheduled??{version:'ynx-wallet-service-role-enrollment-review/v1',purpose,rootId,rootKeyId,
      service:'wallet-product-session-v2',productId:'developer',platform:'macos',gatewayOrigin:'https://wallet-auth.ynxweb4.com',
      ...binding,operationId,holderPublicKey,issuedAt,expiresAt,nonce:randomBytes(32).toString('base64url')}).state;
  }
  function settle(state,signed){
    current();
    const checked=codec.assertStored(state);
    const op=checked.operations[0];
    requireInput(checked.operations.length===1&&(!scheduled||canonicalJSON(scheduled)===canonicalJSON(op.review))&&op.review.operationId===operationId&&
      op.review.issuedAt===issuedAt&&op.review.expiresAt===expiresAt&&op.review.holderPublicKey===holderPublicKey);
    // The codec verifies the exact original receipt. A caller cannot switch status.
    const mutation=signed?.body?.decision==='revoked'?codec.recordRevoked(checked,operationId,signed):
      codec.recordApproved(checked,operationId,signed);
    return {unknown:op.state==='pending'?codec.recordUnknown(checked,operationId):null,...mutation};
  }
  return Object.freeze({begin,settle,current});
}

// This designation enables local operator tooling only, never a role.
export function selectedOperator(){
  const host=original(null,dirname(planPath)+'/host.json');
  exactFields(host,['version','service','uid','account','fromMs','untilMs']);
  const at=Date.now();
  requireInput(host.version===1&&host.service==='wallet-product-session-v2'&&host.uid===process.getuid()&&
    typeof host.account==='string'&&/^0x[a-fA-F0-9]{40}$/.test(host.account)&&
    Number.isSafeInteger(host.fromMs)&&Number.isSafeInteger(host.untilMs)&&host.fromMs<=at&&at<host.untilMs&&
    host.untilMs-host.fromMs<=86400000);
  return Object.freeze(host);
}

export function selectedCommand(account){
  const command=original(null,dirname(planPath)+'/command.json');
  const {action,operatorDigest,snapshotDigest,receipt}=command;
  requireInput(['begin','receipt'].includes(action)&&digest(operatorDigest)&&digest(snapshotDigest));
  exactFields(command,['action','operatorDigest','snapshotDigest',...(action==='receipt'?['receipt']:[])]);
  const plan=original(operatorDigest);
  requireInput(plan.account===account&&typeof plan.operationId==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(plan.operationId));
  const decision=action==='receipt'?receipt?.body?.decision:'pending';
  requireInput(action==='begin'||decision==='approved'||decision==='revoked');
  // The scheduled operation has a separate start path with a user review
  // before its fixed window and a strictly bound exchange directory.
  if(plan.version===2)requireInput(action==='receipt');
  return {command,operationId:plan.operationId,decision};
}

export function scheduledSelection(account){
  const selection=original(null,dirname(planPath)+'/exchange.json');
  const plan=original(selection.operatorDigest);
  const review=scheduledReview(plan);
  requireInput(plan.account===account&&digestOf(review)===selection.reviewDigest);
  return {selection,plan,review};
}

// Only a NEW scheduled request must still match the pre-reviewed empty Vault.
// A retained operation is read against its own evidence after the Vault changes.
export function verifyScheduledSnapshot(index,{plan,review,selection},before){
  exactFields(index,['operationId','files','snapshotDigest','selectionPin','pin','reviewDigest','approved','admitted']);
  exactFields(index.files,['first-enrollment.json','exchange.json','root.json','review.json','selection.unsigned']);
  const {account,vaultId,snapshotDigest,readback}=before;
  requireInput(index.approved===false&&index.admitted===false&&index.operationId===plan.operationId&&
    digest(index.pin)&&digest(snapshotDigest)&&index.snapshotDigest===snapshotDigest&&
    account===plan.account&&vaultId===plan.vaultId&&readback.holderPublicKey===plan.holderPublicKey&&
    readback.rootAnchor===null&&readback.operations.length===0&&readback.history.length===0&&
    index.selectionPin===digestOf({account,vaultId,snapshotDigest,readbackSHA256:digestOf(readback)})&&
    index.files['first-enrollment.json']===digestOf(plan)&&index.files['exchange.json']===digestOf(selection)&&
    index.files['root.json']===digestOf(plan.root)&&digest(index.files['selection.unsigned'])&&
    index.files['review.json']===digestOf(review)&&index.reviewDigest===selection.reviewDigest&&
    selection.reviewDigest===digestOf(review)&&selection.operatorDigest===digestOf(plan));
  return digestOf(index);
}
export function scheduledSnapshot(source,before){
  return verifyScheduledSnapshot(original(null,dirname(planPath)+'/REVIEW-INDEX.json'),source,before);
}
