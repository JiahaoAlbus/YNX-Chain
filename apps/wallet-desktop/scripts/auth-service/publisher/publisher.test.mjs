import test from 'node:test';
import assert from 'node:assert/strict';
import {createPublicKey} from 'node:crypto';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {verifiedStage,sha} from '../commissioning/stage.mjs';
import {preparePublisher,publisherDomain} from './protocol.mjs';

const stage=process.env.SERVICE6;
const ctx=await verifiedStage(stage);
ctx.enrollment=await ctx.load('src/original-wallet-service-role-enrollment-state.js');
ctx.admission=await ctx.load('src/original-wallet-service-admission.js');
const {canonical,inputs}=ctx;
const now=5000;
// RFC 8032 public test vectors only. No issuer, credentials, private keys,
// signatures or authority. The unsigned test input expired in January 1970.
const rootBytes=Buffer.from('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a','hex');
const publicKey=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),rootBytes]),
  type:'spki',format:'der'}).export({type:'spki',format:'pem'});
const purpose=ctx.enrollment.ORIGINAL_WALLET_SERVICE_ROLE_PURPOSE;
const root={rootId:'public-test',rootKeyId:'public-only',purpose,publicKey,version:1};
const holderPublicKey=Buffer.from('3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c','hex').toString('base64url');
const targetConsumerManifestDigest=sha('public-consumer'),gatewayManifestDigest=sha('public-gateway');
const review={version:'ynx-wallet-service-role-enrollment-review/v1',purpose,service:'wallet-product-session-v2',
  productId:'developer',platform:'macos',gatewayOrigin:'https://wallet-auth.ynxweb4.com',
  registryDigest:inputs.registryDigest,targetConsumerManifestDigest,gatewayManifestDigest,
  rootId:root.rootId,rootKeyId:root.rootKeyId,holderPublicKey,operationId:'public-test-expired',
  nonce:Buffer.alloc(32,5).toString('base64url'),issuedAt:1000,expiresAt:6000};
const readback={version:1,holderPublicKey,rootAnchor:{rootId:root.rootId,rootKeyId:root.rootKeyId,purpose,
  publicKey:rootBytes.toString('base64url')},operations:[{review,state:'pending'}],history:[]};
const original={version:1,sdkDigest:inputs.stamp.digest,rootDigest:sha(canonical(root)),operationId:review.operationId,
  reviewDigest:sha(canonical(review)),holderPublicKey,targetConsumerManifestDigest,gatewayManifestDigest,
  keyId:'public-test-key',decision:'revoked',roleExpiresAt:7000};
const run=(rr=readback,s=original,mode='receipt-request',t=now)=>preparePublisher(ctx,rr,root,s,mode,t,null);
test('first public pending review frames exact operator decision and no role',()=>{
  const value=run();
  assert.deepEqual(Object.keys(value),['message']);
  assert.deepEqual(value.message,Buffer.from('YNX_WALLET_SERVICE_ROLE_ENROLLMENT_RECEIPT_V1\n'+canonical({
    ...review,version:'ynx-wallet-service-role-enrollment-receipt/v1',decision:'revoked',
    reviewDigest:original.reviewDigest,roleExpiresAt:7000})));
  assert.notEqual(publisherDomain,ctx.enrollment.ORIGINAL_WALLET_SERVICE_ROLE_RECEIPT_DOMAIN);
  assert.throws(()=>run(readback,original,'role-request'),{code:'PUBLISHER_STATE'});
  assert.throws(()=>run(readback,original,'verify'),{code:'PUBLISHER_STATE'});
});
test('no replacement or reissuance on UNKNOWN, subsequent operations or historical data',()=>{
  const unknown=structuredClone(readback); unknown.operations[0].state='UNKNOWN';
  for(const mode of ['receipt-request','role-request','verify'])
    assert.throws(()=>run(unknown,original,mode),{code:'PUBLISHER_QUERY_ORIGINAL_ONLY'});
  assert.throws(()=>run({...readback,operations:[...readback.operations,...readback.operations]}),{code:'PUBLISHER_FIRST_ONLY'});
  assert.throws(()=>run({...readback,history:[{}]}),{code:'PUBLISHER_STATE'});
  assert.equal(unknown.operations[0].state,'UNKNOWN');
});
test('no decision default, no private field, changed pins, wrong nonce or expired window',()=>{
  const {decision,...without}=original;
  assert.throws(()=>run(readback,without));
  assert.throws(()=>run(readback,{...original,decision:'pending'}),{code:'PUBLISHER_DECISION'});
  assert.throws(()=>run({...readback,holder:null}));
  for(const k of ['operationId','sdkDigest','rootDigest','reviewDigest','holderPublicKey',
    'targetConsumerManifestDigest','gatewayManifestDigest'])
    assert.throws(()=>run(readback,{...original,[k]:sha('different')}),{code:'PUBLISHER_SELECTION'});
  const other=structuredClone(readback);other.operations[0].review.nonce='abc';
  assert.throws(()=>run(other),{code:'PUBLISHER_NONCE'});
  for(const t of [999,6000,Date.now()])assert.throws(()=>run(readback,original,'receipt-request',t),{code:'PUBLISHER_WINDOW'});
});
test('missing signed receipt never yields role, malformed history rejected by actual SDK',()=>{
  const bad=structuredClone(readback);bad.operations[0].state='approved';
  bad.history.push({operationId:review.operationId,observedAt:now,receipt:null});
  assert.throws(()=>run(bad,{...original,decision:'approved'},'role-request'),{code:'SERVICE_ROLE_METADATA_INVALID'});
});
test('CLI refuses a local unreviewed file before output',()=>{
  const dir=dirname(fileURLToPath(import.meta.url)),out=join(dir,'no-output');
  assert.ok(!existsSync(out));
  const result=spawnSync(process.execPath,['--no-addons',join(dir,'prepare.mjs'),stage,'receipt-request',
    out,join(dir,'protocol.mjs'),sha('not-an-operator'),'/invalid','/invalid',sha('no-readback')],{encoding:'utf8'});
  assert.equal(result.status,1);assert.ok(!existsSync(out));
  assert.deepEqual(JSON.parse(result.stderr),{error:'PUBLISHER_OPERATOR_PARENT',admitted:false});
});
