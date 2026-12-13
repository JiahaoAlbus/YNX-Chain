import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createPublicKey} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {initialize,ledger} from './ledger.mjs';
import {context,validatePlan,bindPlan,request,status,checkOriginal} from './original.mjs';
import {checkHandle} from './device.mjs';
import {sha} from '../../commissioning/stage.mjs';

const stage=process.env.SERVICE6;
const ctx=await context(stage);
const {canonical}=ctx;
const dir=mkdtempSync(join(process.env.ISSUER_PRIVATE_QA,'issuer-'));
const path=join(dir,'journal.db'),rootPath=join(dir,'public-root.json');
const cli=(...args)=>spawnSync(process.execPath,['--no-addons',join(import.meta.dirname,'issuer.mjs'),stage,...args],
  {encoding:'utf8'});
const id='public-only',issuedAt=Date.now()+300000;
const pub=Buffer.from('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a','hex');
const publicKey=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),pub]),
  format:'der',type:'spki'}).export({format:'pem',type:'spki'});
const root={version:1,purpose:ctx.enrollment.ORIGINAL_WALLET_SERVICE_ROLE_PURPOSE,rootId:'rfc8032-public',
  rootKeyId:'vector',publicKey};
writeFileSync(rootPath,canonical(root),{flag:'wx',mode:0o600});
const rootDigest=sha(canonical(root));
const review={version:'ynx-wallet-service-role-enrollment-review/v1',purpose:root.purpose,
  service:'wallet-product-session-v2',productId:'developer',platform:'macos',gatewayOrigin:'https://wallet-auth.ynxweb4.com',
  registryDigest:ctx.inputs.registryDigest,targetConsumerManifestDigest:sha('public'),gatewayManifestDigest:sha('unit'),
  rootId:root.rootId,rootKeyId:root.rootKeyId,
  holderPublicKey:Buffer.from('3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c','hex').toString('base64url'),
  operationId:id,nonce:Buffer.alloc(32,5).toString('base64url'),issuedAt,expiresAt:issuedAt+30000};
const reviewDigest=sha(canonical(review));
const selection={version:1,sdkDigest:ctx.inputs.stamp.digest,rootDigest,operationId:id,reviewDigest,
  holderPublicKey:review.holderPublicKey,targetConsumerManifestDigest:review.targetConsumerManifestDigest,
  gatewayManifestDigest:review.gatewayManifestDigest,keyId:'public-test',decision:'revoked',roleExpiresAt:issuedAt+40000};
const readback={version:1,holderPublicKey:review.holderPublicKey,operations:[{state:'pending',review}],history:[],
  rootAnchor:{rootId:root.rootId,rootKeyId:root.rootKeyId,publicKey:pub.toString('base64url'),purpose:root.purpose}};
const admin={version:1,purpose:'ynx-wallet-publisher-device/v1',ledger:initialize(path),selection};
const guard=()=>{};
const db=ledger(path);
bindPlan(ctx,db,admin,root,review,guard);
const planned=db.read(id);
db.close();

test('operator cannot substitute a device, review, holder, root, or unpinned ledger',()=>{
  for(const field of ['sdkDigest','reviewDigest','operationId','holderPublicKey','gatewayManifestDigest',
    'rootDigest','targetConsumerManifestDigest']){
    const wrong={...admin,selection:{...selection,[field]:sha('changed')}};
    assert.throws(()=>validatePlan(ctx,wrong,root,review,admin.ledger),{code:'ISSUER_SELECTION'});
  }
  assert.throws(()=>validatePlan(ctx,admin,root,review,{...admin.ledger,inode:'changed'}),{code:'ISSUER_ADMIN_BINDING'});
  assert.throws(()=>checkHandle(null),{code:'ISSUER_CUSTODY_HANDLE'});
  assert.throws(()=>checkHandle({type:'private',extractable:false}),{code:'ISSUER_CUSTODY_HANDLE'});
  const denied=cli('plan',path,rootPath,rootDigest,rootPath,rootPath,reviewDigest);
  assert.equal(denied.status,1);assert.equal(JSON.parse(denied.stderr).error,'ISSUER_ADMIN_PARENT');
});
test('public review checks actual SDK window and refuses UNKNOWN or unapproved role',()=>{
  assert.throws(()=>request(ctx,planned,root,admin,readback,'receipt',Date.now()),{code:'ISSUER_PREBIND_REQUIRED'});
  assert.throws(()=>request(ctx,planned,root,admin,readback,'receipt',review.expiresAt),{code:'PUBLISHER_WINDOW'});
  assert.throws(()=>request(ctx,planned,root,admin,{...readback,operations:[{review,state:'UNKNOWN'}]},
    'receipt',issuedAt),{code:'PUBLISHER_QUERY_ORIGINAL_ONLY'});
  assert.throws(()=>request(ctx,planned,root,admin,readback,'role',issuedAt),{code:'PUBLISHER_STATE'});
  const msg=request(ctx,planned,root,admin,readback,'receipt',issuedAt);
  const body={...review,version:'ynx-wallet-service-role-enrollment-receipt/v1',decision:'revoked',
    reviewDigest,roleExpiresAt:selection.roleExpiresAt};
  assert.deepEqual(msg,Buffer.from(ctx.enrollment.ORIGINAL_WALLET_SERVICE_ROLE_RECEIPT_DOMAIN+canonical(body)));
  const row={...planned,receipt:{requestDigest:sha(msg)}};
  assert.throws(()=>checkOriginal(ctx,row,root,'receipt',{body,signature:''}),{code:'ISSUER_SIGNATURE'});
  assert.throws(()=>checkOriginal(ctx,row,root,'receipt',{body,signature:Buffer.alloc(64).toString('base64url')}),
    {code:'ISSUER_SIGNATURE'});
  assert.throws(()=>checkOriginal(ctx,row,root,'receipt',{body:{...body,nonce:'x'},signature:''}),
    {code:'ISSUER_RECEIPT_BINDING'});
});
test('exit after journal claim then cold CLI lookup, original-only, cannot reacquire or silently reset',()=>{
  // Journal mechanics only. No socket, signer or valid approval.
  const url=pathToFileURL(join(import.meta.dirname,'ledger.mjs')).href;
  const child=spawnSync(process.execPath,['--no-addons','--input-type=module','-e',
    'import {ledger} from '+JSON.stringify(url)+';ledger(process.argv[1]).claim("public-only","receipt","test",()=>{},"original");process.exit(24)',path]);
  assert.equal(child.status,24);
  const before=readFileSync(path);
  const result=cli('lookup',path,id,reviewDigest,rootPath,rootDigest);
  assert.equal(result.status,0,result.stderr);
  const row=JSON.parse(result.stdout);assert.equal(row.state,'UNKNOWN');
  assert.equal(row.receipt,null);assert.equal(row.role,null);assert.equal(row.admitted,false);
  assert.deepEqual(before,readFileSync(path));
  const reopen=ledger(path);
  try{
    assert.throws(()=>reopen.claim(id,'receipt','test',guard,'original'),{code:'ISSUER_LOOKUP_ONLY'});
    assert.throws(()=>reopen.claim(id,'role','test',guard,'original'),{code:'ISSUER_RECEIPT_REQUIRED'});
    assert.throws(()=>reopen.record(id,'receipt','changed',{},guard),{code:'ISSUER_ORIGINAL_CONFLICT'});
    assert.throws(()=>status(ctx,reopen.read(id),root,sha('wrong'),Date.now()),{code:'ISSUER_LOOKUP_BINDING'});
    assert.equal(status(ctx,reopen.read(id),root,reviewDigest,selection.roleExpiresAt).state,'UNKNOWN');
    assert.throws(()=>initialize(path),{code:'EEXIST'});
    assert.throws(()=>ledger(join(dir,'missing.db')),{code:'ENOENT'});
    reopen.withdraw(id,sha('operator-withdrawal'),guard);
    assert.throws(()=>reopen.record(id,'receipt','test',{},guard),{code:'ISSUER_ORIGINAL_CONFLICT'});
    const withdrawn=status(ctx,reopen.read(id),root,reviewDigest,Date.now());
    assert.equal(withdrawn.state,'WITHDRAWN');assert.equal(withdrawn.outstanding,'UNKNOWN');
  }finally{reopen.close();}
});

test('a different protected key cannot consume an original operation, without signing',async()=>{
  const {issuerPublicKey,matchIssuerKey}=await import('./device.mjs');
  const key=await crypto.subtle.generateKey('Ed25519',false,['sign','verify']);
  const spki=await crypto.subtle.exportKey('spki',key.publicKey);
  const expected=createPublicKey({key:Buffer.from(spki),format:'der',type:'spki'}).export({type:'spki',format:'pem'});
  assert.equal(await issuerPublicKey(key.privateKey),expected);
  await assert.rejects(matchIssuerKey(key.privateKey,root),{code:'ISSUER_CUSTODY_KEY_MISMATCH'});
  await assert.rejects(issuerPublicKey(key.publicKey),{code:'ISSUER_CUSTODY_HANDLE'});
});

test('cold device read checks an isolated signed revocation without the key and never retries an unresolved claim',async()=>{
  const {readDeviceOriginal,issuerPublicKey}=await import('./device.mjs');
  const dbPath=join(dir,'custody-readonly.db');
  initialize(dbPath);
  const pair=await crypto.subtle.generateKey('Ed25519',false,['sign','verify']);
  const anchor={...root,publicKey:await issuerPublicKey(pair.privateKey)};
  const policy={...admin,selection:{...selection,rootDigest:sha(canonical(anchor))}};
  const material={...readback,rootAnchor:{...readback.rootAnchor,publicKey:
    Buffer.from(await crypto.subtle.exportKey('raw',pair.publicKey)).toString('base64url')}};
  const live=ledger(dbPath);
  let input,stored;
  try{
    bindPlan(ctx,live,policy,anchor,review,guard);
    const msg=request(ctx,live.read(id),anchor,policy,material,'receipt',issuedAt);
    input={operationId:id,reviewDigest,adminDigest:sha(canonical(policy)),phase:'receipt',
      requestDigest:sha(msg),action:'lookup-original',readback:null};
    live.claim(id,'receipt',input.requestDigest,guard,sha(canonical(material)));
    const missing=readDeviceOriginal(ctx,live,policy,anchor,guard,input);
    assert.equal(missing.original,null);
    const body=ctx.parse(msg.subarray(Buffer.byteLength(ctx.enrollment.ORIGINAL_WALLET_SERVICE_ROLE_RECEIPT_DOMAIN)));
    assert.equal(body.decision,'revoked');
    stored={body,signature:Buffer.from(await crypto.subtle.sign('Ed25519',pair.privateKey,msg)).toString('base64url')};
    live.record(id,'receipt',input.requestDigest,stored,op=>checkOriginal(ctx,op,anchor,'receipt',stored));
  }finally{live.close();}
  const bytes=readFileSync(dbPath);
  const cold=ledger(dbPath,true);
  try{
    const read=(req,check=guard)=>readDeviceOriginal(ctx,cold,policy,anchor,check,req);
    assert.deepEqual(read(input).original,stored);
    for(const field of ['operationId','reviewDigest','requestDigest','adminDigest','phase','action','readback'])
      assert.throws(()=>read({...input,[field]:sha('other')}));
    let checks=0;
    assert.throws(()=>read(input,()=>{if(++checks===3)throw Error('custody changed')}),/custody changed/);
    assert.throws(()=>cold.claim(id,'role',sha('other'),guard,'a'),{code:'ISSUER_LOOKUP_ONLY'});
  }finally{cold.close();}
  assert.deepEqual(bytes,readFileSync(dbPath));
});
