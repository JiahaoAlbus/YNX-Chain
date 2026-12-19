// Public account bytes and civil timestamps only. No HTTP, identity
// commissioning, signers, account storage, permissions or issuer startup.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {realpathSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {file,sha} from '../release/apps/wallet-desktop/scripts/auth-service/commissioning/stage.mjs';
import {applicationRef,ack} from '../release/apps/wallet-desktop/scripts/auth-service/client-intake/activation-1219/lookup.mjs';
import {canonicalJSON as canonical} from '../release/packages/wallet-auth/src/canonical.js';
import {PQ_SUITE,PQ_PROTOCOL_VERSION} from '../release/packages/wallet-auth/src/pq-wallet-contract.js';
import {createProductSessionRequest,productSessionRequestDigest,deriveProductSessionBindingV4Data,
  parseProductSession} from '../release/packages/wallet-auth/src/product-session-v2.js';
import {inspectProductSessionDeviceRegistrationOriginalV4Data as registration} from '../release/packages/wallet-auth/src/product-session-device-registration-v4.js';
import {walletManagementTargetDATA as target} from '../release/packages/wallet-auth/src/wallet-management-target.mjs';
import {originalWalletLookupDATA} from '../release/packages/wallet-auth/src/wallet-revocation-lookup.mjs';
import {prepareOriginalRevocationAudit,prepareRevocationComparisonDATA} from './original.mjs';

const [desktop,reader]=process.argv.slice(2);
assert.equal(process.argv.length,4);
assert.ok(process.execArgv.includes('--no-addons'));
assert.equal(sha(file(process.execPath)),'af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd');
const sample=file(join(desktop,'test/fixtures/pq-account-initial-public.json'));
assert.equal(sha(sample),'cd1d69327126afa5c9c4fafae536100f93d5391e4f624c180b1e22b36d202895');
const fixture=JSON.parse(sample);
assert.equal(fixture.realAccount,false);
const compare=await prepareRevocationComparisonDATA(reader);
const load=name=>import(pathToFileURL(join(reader,'apps/wallet-desktop/src/wallet-client-'+name+'.mjs')));
const {walletApplication,clientNetwork,installedClientRegistry}=await load('application');
const {reviewPacket}=await load('review');
const {owner,pkA,pkB}=fixture.expected;
const deviceId='wm-'+'37'.repeat(32);
const app=walletApplication({chainId:clientNetwork,protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,
  owner,pkA:Buffer.from(pkA,'hex').toString('base64url'),pkB:Buffer.from(pkB,'hex').toString('base64url')},
  deviceId,'installed-application');
const ref=applicationRef(app.operationId,app.original);
const packet=reviewPacket(app,ack(ref).toString());
const reviewReference=sha(canonical({operationId:app.operationId,digest:app.digest,packetSHA256:sha(packet)}));
const {account,...device}=app.body.identity;
const base=Date.parse('2024-04-21T11:00:00.000Z'),clock=base+4000;
const iso=offset=>new Date(base+offset).toISOString();
const registry=installedClientRegistry();
const record={version:'4',...device,registrationId:'01234567-0000-4000-b000-000000000000',
  generation:'2',revision:'4',registeredAt:iso(-100000),expiresAt:iso(600000),revokedAt:null,
  pkA:'45'.repeat(2592),pkB:'76'.repeat(64)};
const registrationOriginal=canonical(record);
const {registrationDigest}=registration(Buffer.from(registrationOriginal));
const request=createProductSessionRequest(registry,{productId:'wallet',platform:'macos',deviceId,
  deviceAlgorithm:PQ_SUITE,deviceRegistrationId:record.registrationId,deviceRegistrationRevision:record.revision,
  deviceRegistrationDigest:registrationDigest,nonce:'N'.repeat(32),state:'S'.repeat(32),
  purpose:'Public correlation controls',scopes:['account:read']},new Date(base));
const requestDigest=productSessionRequestDigest(registry,request,new Date(base));
const {purpose,...fields}=request;
const accountAuthorization={policyVersion:'YNX-ACCOUNT-POLICY/v1',algorithmVersion:'YNX-BATCH/v0.1',
  networkId:clientNetwork,canonicalOwner:owner,revision:'1',registeredAt:'2',activeFrom:'3',pkA,pkB};

function retained(application=app.operationId,keys=accountAuthorization){
  const core={...fields,account,accountAuthorization:keys,requestDigest,approvalDigest:sha('PUBLIC syntax'),
    issuedAt:iso(1000),expiresAt:iso(40000)};
  const sessionBinding=deriveProductSessionBindingV4Data(core);
  const sessionOriginal=canonical(parseProductSession({...core,sessionBinding}));
  const operationId=sha(canonical(['YNX-WALLET-SESSION-REVOCATION-INTENT/v1',clientNetwork,owner,
    requestDigest,application,sha(registrationOriginal),sha(sessionOriginal)]));
  const selection=Object.freeze({operationId,requestOriginal:canonical(request),registrationOriginal,sessionOriginal});
  const note=canonical({version:'YNX-WALLET-LOCAL-REVOCATION-NOTE/v1',operationId,requestDigest,
    bodyDigest:sha(target(selection,clock).revokeOriginal),savedAt:base+2000});
  const link=Object.freeze({applicationReference:ref.reference,reviewReference,packet,requestDigest,sessionBinding});
  return {link,selection,note};
}
const {link,selection,note}=retained();

test('the assembled target codec is exactly the prefix of the frozen desktop management source',()=>{
  const management=file(join(desktop,'src/wallet-v4-management.mjs'));
  const codec=file(realpathSync.native(new URL('../release/packages/wallet-auth/src/wallet-management-target.mjs',import.meta.url)));
  assert.equal(sha(management),'aebc35c0e357da0b83e18a0736f4a0298168114a05bcd871bc5a0b15fe4ab5ba');
  assert.equal(sha(codec),'8875afc3d0fab8cc2191bbfa503bc253340e1809474d59c119037847593abf0a');
  assert.ok(management.subarray(0,codec.length).equals(codec));
});
test('retained application, review and original note agree only as DATA, without an issuer outcome',()=>{
  const result=compare(link,selection,note,clock);
  assert.deepEqual(result,{state:'original-bytes-correlated',outcomeUnknown:true,
    currentObserved:false,authorized:false,managementApproved:false,retryAuthorized:false,
    transactionAuthorized:false,maySign:false,newSession:false,globalRevocation:false,
    historical:true,dataOnly:true,queryOnly:true});
  assert.ok(Object.isFrozen(result));
});
test('a self-consistent note for a different application passes the lower codec but fails the held selection',()=>{
  const other=sha('different public application');
  const changed=retained(other);
  const query=originalWalletLookupDATA(changed.selection,other,changed.note,clock);
  assert.equal(query.operationId,changed.selection.operationId);
  assert.equal(query.authorized,false);
  assert.throws(()=>compare(changed.link,changed.selection,changed.note,clock),{code:'WALLET_V4_AUDIT_NOTE'});
});
test('either account key can change under one owner and request, the intake must still match both',()=>{
  for(const k of ['pkA','pkB']){
    const changed=retained(app.operationId,{...accountAuthorization,[k]:record[k]});
    assert.equal(changed.link.requestDigest,link.requestDigest);
    assert.throws(()=>compare(changed.link,changed.selection,changed.note,clock),{code:'INTAKE_V4_APPLICATION'});
  }
});
test('two checked references, exact bytes, request, session and frozen selection remain mandatory',()=>{
  for(const patch of [{applicationReference:reviewReference},{reviewReference:ref.reference},
      {packet:Buffer.concat([packet,Buffer.from(' ')])},{requestDigest:link.sessionBinding},
      {sessionBinding:link.requestDigest},{operationId:app.operationId}]){
    assert.throws(()=>compare({...link,...patch},selection,note,clock));
  }
  assert.throws(()=>compare(link,{...selection},note,clock),{code:'WALLET_AUDIT_SELECTION'});
  assert.throws(()=>compare(link,Object.freeze({...selection,requestOriginal:selection.requestOriginal+' '}),note,clock));
  let used=0;
  assert.throws(()=>compare({...link,get packet(){used++;return packet;}},selection,note,clock),{code:'WALLET_AUDIT_LINK'});
  assert.equal(used,0);
});
test('a second review of the same application cannot replace the retained packet under the old reference',()=>{
  // Public P-256 base point, no possession or private key involved.
  const point='046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'+
    '4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5';
  const other=reviewPacket(app,ack(ref).toString(),point);
  assert.notEqual(sha(other),sha(packet));
  assert.throws(()=>compare({...link,packet:other},selection,note,clock),{code:'INTAKE_V4_REVIEW'});
});
test('missing, noncanonical, changed, future or expired notes never imply that a revocation succeeded',()=>{
  for(const bad of [undefined,note+' ',...[
    {bodyDigest:sha('other')},{requestDigest:sha('other')},{savedAt:base},{savedAt:clock+1}
  ].map(delta=>canonical({...JSON.parse(note),...delta}))])assert.throws(()=>compare(link,selection,bad,clock));
  assert.throws(()=>compare(link,selection,note,base+40000));
});
test('the assembled SDK rejects an unowned resource before any host, proof, store or read access',async()=>{
  let attempts=0;
  const unwanted=new Proxy({},{get(){attempts++;throw Error('not consulted')}});
  await assert.rejects(prepareOriginalRevocationAudit(unwanted,unwanted,unwanted),{code:'WALLET_V4_OWNER_REQUIRED'});
  await assert.rejects(prepareOriginalRevocationAudit(null,null,null),{code:'WALLET_V4_OWNER_REQUIRED'});
  assert.equal(attempts,0);
});
