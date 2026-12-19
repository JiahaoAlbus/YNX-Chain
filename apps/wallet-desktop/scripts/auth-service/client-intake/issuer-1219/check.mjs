// Only public QA projections from the unmodified app. No keys, service writes,
// independent releases, device registration, signing, or activation.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {file,sha,verifiedWalletReview} from '../../commissioning/stage.mjs';
const [reader,manifest,app]=process.argv.slice(2);
assert.equal(process.argv.length,5);
const desktop=join(reader,'apps/wallet-desktop');
const installed=join(app,'Contents/Resources/apps/wallet-desktop');
const address=p=>pathToFileURL(p).href;
const link=join(desktop,'scripts/auth-service/client-intake/issuer-1219');
const {host}=await import(address(join(link,'host.mjs')));
assert.equal((await host(['verify',manifest])).state,'verified-private-reader');
await assert.rejects(host(['verify','1'.repeat(64)]),{code:'INTAKE_HOST_PIN'});
const c=await verifiedWalletReview(reader);
for(const name of ['wallet-client-application','wallet-client-review','wallet-client-ledger']){
 const src='src/'+name+'.mjs';
 assert.equal(sha(file(join(installed,src))),sha(file(join(desktop,src))));
}
const {originalDATA,scopeDATA,matchProfile}=await import(address(join(link,'bridge.mjs')));
const {walletApplication,clientNetwork}=await import(address(join(installed,'src/wallet-client-application.mjs')));
const {reviewPacket}=await import(address(join(installed,'src/wallet-client-review.mjs')));
const {PQ_PROTOCOL_VERSION,PQ_SUITE}=await c.load('src/pq-wallet-contract.js');
const sample=JSON.parse(file(fileURLToPath(new URL('../../../../test/fixtures/pq-account-initial-public.json',import.meta.url)))).expected;
const pair={chainId:clientNetwork,protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,owner:sample.owner,
 pkA:Buffer.from(sample.pkA,'hex').toString('base64url'),pkB:Buffer.from(sample.pkB,'hex').toString('base64url')};
function fixture(profile='installed-application',serial='12'){
 const row=walletApplication(pair,'wm-'+serial.repeat(32),profile);
 // Format test only. This in-memory ACK has no authority and is never persisted.
 const {operationId,digest}=row;
 const packet=reviewPacket(row,c.canonical({version:1,operationId,digest,received:true}));
 return {row,packet,reference:{operationId,digest,packetSHA256:sha(packet)}};
}
const {row,packet,reference}=fixture();
const received=originalDATA(c,row,packet,reference);
assert.equal(received.subject.pkA,sample.pkA);
assert.equal(received.subject.pkB,sample.pkB);
assert.equal(received.subject.owner,sample.owner);
assert.equal(received.binding,row.body.publicBindingSHA256);
assert.equal(received.device,row.body.deviceIdentitySHA256);
const isolated=fixture('isolated-application'),other=fixture('installed-application','44');
assert.throws(()=>originalDATA(c,isolated.row,isolated.packet,isolated.reference));
assert.throws(()=>originalDATA(c,row,other.packet,other.reference));
assert.throws(()=>originalDATA(c,other.row,other.packet,reference));
assert.throws(()=>originalDATA(c,row,Buffer.concat([packet,Buffer.from('\n')]),reference));
for(const k of Object.keys(reference)){
 assert.throws(()=>originalDATA(c,row,packet,{...reference,[k]:'6'.repeat(64)}));
}
const issuedAtMs=1735600000000,expiresAtMs=issuedAtMs+30000;
const created={issuedAtMs,expiresAtMs,operationId:'PUBLIC-local-attempt-001',generation:'2',nonce:'7'.repeat(64)};
const read={issuedAtMs:expiresAtMs+10000,expiresAtMs:expiresAtMs+13000};
const create=await scopeDATA(c,received,'provision',created,issuedAtMs);
const lookup=await scopeDATA(c,received,'query',read,read.issuedAtMs);
assert.equal(lookup.authorized,false);assert.equal(create.maySign,false);
const p=create.selection.productSessionDeviceV4Provisioning;
const q=lookup.selection.productSessionDeviceV4Query;
assert.equal(p.nativeIntentDATA.stableDeviceIdentity,q.stableDeviceIdentity);
assert.equal(sha(q.stableDeviceIdentity),received.device);
assert.equal(Object.hasOwn(q,'nativeIntentDATA'),false);
assert.equal(Object.hasOwn(q,'intentOriginal'),false);
assert.equal(JSON.parse(p.intentOriginal).operationId,created.operationId);
await assert.rejects(scopeDATA(c,received,'query',created,issuedAtMs));
await assert.rejects(scopeDATA(c,received,'query',read,issuedAtMs));
await assert.rejects(scopeDATA(c,received,'provision',created,expiresAtMs));
await assert.rejects(scopeDATA(c,received,'provision',{...created,expiresAtMs:expiresAtMs+1},issuedAtMs));
await assert.rejects(scopeDATA(c,received,'provision',{...created,operationId:row.operationId},issuedAtMs));
await assert.rejects(scopeDATA(c,received,'provision',{...created,account:sample.owner},issuedAtMs));
for(const [scope,window] of [[create,created],[lookup,read]]){
 const expectedRequest={registryDigest:c.inputs.registryDigest,productId:'wallet',platform:'macos',applicationId:'com.ynxweb4.wallet.macos'};
 const body={purpose:scope.purpose,subjectOwner:received.subject.owner,selection:{...scope.selection,expectedRequest},
  issuedAtMs:window.issuedAtMs,expiresAtMs:window.expiresAtMs};
 await matchProfile(c,received,body,body.issuedAtMs);
 await assert.rejects(matchProfile(c,received,{...body,purpose:'product-session-device-source-v4'},body.issuedAtMs));
 const changed=originalDATA(c,other.row,other.packet,other.reference);
 await assert.rejects(matchProfile(c,changed,body,body.issuedAtMs));
 for(const key of ['applicationId','platform','productId','registryDigest']){
  const wrong=structuredClone(body);
  wrong.selection.expectedRequest[key]='developer';
  await assert.rejects(matchProfile(c,received,wrong,body.issuedAtMs));
 }
}
const {ORIGINAL_AUTH_RUNTIME_IMAGE_BINDING_V1_PURPOSES:allowed}=await c.load('native/original-auth-runtime-image-binding-v1.mjs');
assert.equal(allowed.includes(create.purpose)||allowed.includes(lookup.purpose),false);
console.log(JSON.stringify({state:'public-application-codecs-only',pair:true,queryPreservesDevice:true,
  independentOperator:false,admitted:false,approved:false,realInbox:false,authorized:false}));
