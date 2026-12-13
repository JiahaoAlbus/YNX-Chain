import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {canonicalJSON,ynxAddressFromEVM} from '@ynx-chain/wallet-auth';
import {encodePQNativeTransfer} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {encodeProductSessionProofHeaderV4} from '@ynx-chain/wallet-auth/product-session-proof-v4';
import {createPQTransferPreview} from '../../../src/wallet-pq-transfer-preview.mjs';
import {capturePQTransferV2OriginalDATA} from '../../../src/wallet-pq-v2-original.mjs';
import {deviceNonce,decodePublishedTransferDATA} from '../../../src/wallet-pq-transfer-device-proof.mjs';
import {confirmationMessage} from '../../../scripts/auth-service/transaction-profile/review.mjs';

const program=process.env.YNX_CONFIRMATION_PUBLIC;
const networkId='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const account='0x'+'11'.repeat(20),recipient='0x'+'22'.repeat(20);
const operationId='public-confirm-1',origin='ynx-wallet:local-pq',policyRevision='1';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const reg={uid:'501',registrationDigest:digest('public registration')};
const now=Date.parse('2026-12-12T22:10:06.789Z');
const iso=n=>new Date(now+n).toISOString();
const transfer={chainId:networkId,nativeChainId:'6423',from:account,to:recipient,amount:'9007199254740993',fee:'1',nonce:'2'};
const intent=createPQTransferPreview({id:operationId,origin,method:'ynx_signPQNativeTransfer',params:[],
  createdAt:iso(-5000),review:{title:'Public',account,...transfer,policyRevision,
    expiresAt:iso(50000),warning:'Public test only'}},{account,networkId});
const review={action:'sign',networkId,nativeChainId:'6423',account,operationId,origin,transfer,
  requestDigest:digest(encodePQNativeTransfer(transfer)),policyRevision,issuedAt:iso(-3000),expiresAt:iso(27000)};
const algorithmVersion='YNX-BATCH/v0.1';
const snapshot={owner:account,enabled:true,executionHeight:'21',ledgerNonce:'1',algorithmVersion,policyVersion:'YNX-ACCOUNT-POLICY/v1',
  networkId,enableAt:'1',activeRevision:'1',records:[{owner:account,algorithmVersion,pkA:'00'.repeat(2592),pkB:'00'.repeat(64),
    revision:'1',registeredAt:'2',activeFrom:'3',ledgerNonce:'1'}]};
const policyOriginal=Buffer.from(JSON.stringify({version:snapshot.policyVersion,networkId,enableAt:snapshot.enableAt,records:snapshot.records}));
const original=capturePQTransferV2OriginalDATA({intent,review,policyOriginal,signingSnapshot:snapshot});
const salt=Buffer.alloc(32,21).toString('base64url');
const sessionBinding=digest('public review fixture');
function packet(original,changes={}){
  const proof={version:'4',sessionBinding,productId:'wallet',clientId:'ynx-wallet-macos-v1',
    applicationId:'com.ynxweb4.wallet.macos',bundleId:'com.ynxweb4.wallet.macos',packageId:null,
    origin:'app://macos/com.ynxweb4.wallet.macos',callback:'ynxwallet://wallet-auth/callback',
    account:ynxAddressFromEVM(account),canonicalOwner:account,deviceId:'PUBLIC-ONLY',
    deviceRegistrationId:'11111111-1111-4111-8111-111111111111',
    deviceRegistrationRevision:'1',deviceRegistrationDigest:digest('public syntax only'),
    method:'GET',path:'/v4/product-sessions/current',bodyDigest:digest(''),
    nonce:deviceNonce(original,sessionBinding,salt),issuedAt:iso(-2000),expiresAt:iso(24000),...changes};
  // The member is deliberately not a signature. The control exercises only
  // display binding and must never be used as an admission or user grant.
  return canonicalJSON({version:2,original,salt,proofHeader:encodeProductSessionProofHeaderV4(proof,Buffer.of(1))});
}
const raw=packet(original);
function run(input,op=operationId,at=now){
  const result=spawnSync(program,[op,reg.registrationDigest,String(at)],{input,encoding:'utf8',timeout:5000});
  assert.ifError(result.error);assert.equal(result.signal,null);return result;
}
test('macOS public review matches service bytes and displays exact large amounts',()=>{
  const {marker}=decodePublishedTransferDATA(Buffer.from(raw));
  assert.equal(marker.operationId,operationId);
  const r=run(raw);assert.equal(r.status,0,r.stderr);
  assert.equal(r.stdout.split('\n')[0],confirmationMessage(reg,operationId,Buffer.from(raw)).toString());
  assert.match(r.stdout,/9007199254740993 YNXT/);assert.match(r.stdout,/手续费 1 YNXT/);
  assert.ok(r.stdout.includes(recipient)&&r.stdout.includes(account));
});
test('wrong original, changed transfer, mismatched preview, stale proof and clock refused',()=>{
  const variants=[raw+'\n',packet({...original,operationId:'different'}),
    packet({...original,intent:{...intent,amount:'1'}}),
    packet({...original,intent:{...intent,submitted:true}}),
    packet({...original,signingSnapshot:{...snapshot,ledgerNonce:'4'}}),
    packet({...original,policyOriginal:'{}'}),
    packet({...original,intent:{...intent,recipient:account}}),
    packet({...original,reviewOriginal:canonicalJSON({...review,transfer:{...transfer,fee:'2'}})}),
    packet({...original,reviewOriginal:canonicalJSON({...review,requestDigest:digest('other')})}),
    packet(original,{nonce:'X'.repeat(43)}),packet(original,{path:'/v4/product-sessions/revoke'}),
    packet(original,{canonicalOwner:recipient,account:ynxAddressFromEVM(recipient)}),packet(original,{clientId:'developer'}),
    packet(original,{issuedAt:iso(100)}),packet(original,{expiresAt:iso(-1)})];
  for(const body of variants)assert.equal(run(body).status,1);
  assert.equal(run(raw,'wrong-op').status,1);
  for(const t of [now-2500,now+24000,now+27000])assert.equal(run(raw,operationId,t).status,1);
});
