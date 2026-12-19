// Explicit public data controls only. No signing, credentials, live issuer,
// authority creation, transaction or access to wallet profile directories.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {sha,file,verifiedWalletReview} from '../../commissioning/stage.mjs';
import {pin,reader} from '../installer-1219/graph.mjs';
import {requestDATA} from './request.mjs';
import {publish} from './run.mjs';

const [stage,app,qa]=process.argv.slice(2);
assert.equal(process.argv.length,5);assert.equal(process.umask(),0o077);
assert.ok(process.getuid()>0&&process.getuid()===process.geteuid());
assert.equal(fs.realpathSync.native(qa),qa);
assert.equal(fs.lstatSync(qa).mode&0o7777,0o700);
assert.equal(fs.lstatSync(qa).uid,process.getuid());
reader(stage);
const c=await verifiedWalletReview(stage),canonical=c.canonical;
const location='apps/wallet-desktop';
const load=abs=>import(pathToFileURL(abs));
const server=join(stage,location),client=join(app,'Contents/Resources',location);
const bridge=await load(join(server,'scripts/auth-service/client-intake/issuer-1219/bridge.mjs'));
assert.equal(sha(file(join(stage,'INTAKE-HOST.json'))),pin);
for(const rel of ['src/wallet-client-application.mjs','src/wallet-client-review.mjs'])
 assert.ok(file(join(client,rel)).equals(file(join(server,rel))));
const {walletApplication,clientNetwork:net}=await load(join(client,'src/wallet-client-application.mjs'));
const {reviewPacket}=await load(join(client,'src/wallet-client-review.mjs'));
const {PQ_PROTOCOL_VERSION,PQ_SUITE}=await c.load('src/pq-wallet-contract.js');
const api=await c.load('native/original-auth-identity-source-v2-verifier.mjs');
const sample=JSON.parse(fs.readFileSync(new URL('../../../../test/fixtures/pq-account-initial-public.json',import.meta.url))).expected;
const publicPair={chainId:net,owner:sample.owner,protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,
 pkA:Buffer.from(sample.pkA,'hex').toString('base64url'),pkB:Buffer.from(sample.pkB,'hex').toString('base64url')};
const when=1735600000000;
function flow(kind,profile='installed-application'){
 const received=walletApplication(publicPair,'wm-'+'79'.repeat(32),profile);
 const {digest,operationId}=received;
 const packet=reviewPacket(received,canonical({version:1,digest,operationId,received:true}));
 const reference={operationId,digest,packetSHA256:sha(packet)};
 const purpose='product-session-device-'+(kind==='provision'?'provisioning':'query')+'-source-v4';
 const algorithmVersion='YNX-BATCH/v0.1';
 const owner=i=>'0x'+(10+i).toString(16).repeat(40);
 const policyData=i=>{
  const id=i===4?sample.owner:owner(i);
  return canonical({enabled:true,algorithmVersion,owner:id,executionHeight:'10',ledgerNonce:'1',
   records:[{algorithmVersion,owner:id,pkA:i===4?sample.pkA:String(i).repeat(5184),
     pkB:i===4?sample.pkB:String(i).repeat(128),revision:'1',registeredAt:'2',activeFrom:'3',ledgerNonce:'1'}],
   policyVersion:'YNX-ACCOUNT-POLICY/v1',networkId:net,enableAt:'1',activeRevision:'1'});
 };
 const root=canonical({version:2,purpose,networkId:net,rootOwner:owner(1),algorithmVersion,rootId:'PUBLIC-DATA'});
 const raw={root,registrations:{root:policyData(1),profile:policyData(2),current:policyData(3),subject:policyData(4)}};
 const ref=x=>({sha256:sha(x)});
 const plan={version:'YNX-WALLET-INTAKE-ENROLLMENT/v1',intakeUid:process.getuid(),sdkDigest:c.inputs.stamp.digest,
  kind,reference,root:ref(root),registrations:Object.fromEntries(Object.entries(raw.registrations).map(([k,v])=>[k,ref(v)])),
  registrationWindow:{notBeforeMs:when,expiresAtMs:when+15000},
  policy:{rootDigest:sha(root),endpoint:'https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current',
   applicationId:'com.ynxweb4.wallet.macos',productId:'wallet',spki:sha('TEST-PUBLIC'),
   signatureContract:{purpose,enrollmentFrame:'PUBLIC-E',profileFrame:'PUBLIC-P',currentFrame:'PUBLIC-C'}},
  terms:{issuedAtMs:when,expiresAtMs:when+30000,currentStatePath:'/public/no-operation',sourceId:'public'},
  node:{origin:'https://observer.invalid',nativeChainId:'6423',spki:sha('TEST-PUBLIC-N')}};
 return {received,packet,plan,raw};
}
const call=({received,packet,plan,raw},at=when,previous=null)=>
 requestDATA(c,bridge,received,packet,plan,raw,at,previous);
const provision=flow('provision'),query=flow('query');
const p=await call(provision),q=await call(query);
assert.deepEqual(JSON.parse(p.bodyRaw).operations,['device.creation-prepare','device.original-query']);
assert.deepEqual(JSON.parse(q.bodyRaw).operations,['device.original-query']);
assert.ok(!p.bytes.equals(q.bytes));
for(const result of [p,q]){
 assert.equal(result.review.role,'enrollment');
 assert.equal(result.review.purpose,'AUTH-SOURCE-ENROLLMENT');
 assert.equal(result.review.messageSHA256,sha(result.bytes));
 assert.equal(result.review.bodySHA256,sha(result.bodyRaw));
 assert.equal(Object.hasOwn(result.review,'decision'),false);
 assert.equal(result.link.subjectOwner,sample.owner);
 assert.equal(result.linkSHA256,sha(canonical(result.link)));
 assert.equal(result.authorized,false);assert.equal(result.maySign,false);assert.equal(result.current,false);
 assert.deepEqual(result.bytes,Buffer.from(api.encodeOriginalAuthSourceStatementV2('enrollment','PUBLIC-E',
  result.link.binding,result.bodyRaw)));
}
const stem=fs.mkdtempSync(join(qa,'public-only-'));
const out=join(stem,'qa-only-unsigned');
const written=publish(c,q,out,()=>{});
assert.equal(written.handoffSHA256,sha(file(join(out,'HANDOFF.json'))));
assert.ok(q.bytes.equals(file(join(out,'request.bytes'))));
assert.equal(canonical(q.link),file(join(out,'application-link.json')).toString());
assert.throws(()=>publish(c,q,out,()=>{}),{code:'EEXIST'});
assert.throws(()=>publish(c,p,join(stem,'pre-failed'),()=>{throw Error('changed');}));
assert.ok(!fs.existsSync(join(stem,'pre-failed')));
let step=0;
assert.throws(()=>publish(c,q,join(stem,'interrupted'),()=>{if(++step===3)throw Error('partial');}));
assert.ok(fs.existsSync(join(stem,'interrupted/request.bytes')));
assert.ok(!fs.existsSync(join(stem,'interrupted/HANDOFF.json')));
const mutate=(f,role,alter)=>{
 const entry=JSON.parse(f.raw.registrations[role]);
 alter(entry);
 f.raw.registrations[role]=canonical(entry);
 f.plan.registrations[role].sha256=sha(f.raw.registrations[role]);
};
const refused=[f=>f.plan.intakeUid++,f=>f.plan.kind='other',f=>f.plan.reference.digest='7'.repeat(64),
 f=>f.plan.policy.productId='developer',f=>f.plan.node.nativeChainId='1',f=>f.plan.policy.endpoint='https://observer.invalid',
 f=>f.plan.policy.enrollmentDigest=sha('user-input'),f=>f.plan.policy.signatureContract.purpose=p.purpose,
 f=>f.plan.registrationWindow.expiresAtMs=when+30001,f=>f.plan.terms.sourceId='bad value',
 f=>f.plan.root.sha256=sha('mismatch'),f=>f.plan.terms.operations=['device.http-proof'],
 f=>f.plan.node.spki='0'.repeat(64),f=>f.plan.policy.applicationId='com.ynxweb4.wallet.devicelab',
 f=>mutate(f,'subject',x=>x.records[0].pkA='6'.repeat(5184)),
 f=>mutate(f,'subject',x=>x.records[0].pkB='5'.repeat(128)),
 f=>mutate(f,'current',x=>x.executionHeight='11'),
 f=>mutate(f,'profile',x=>x.records[0].pkA=sample.pkA),
 f=>mutate(f,'profile',x=>{x.owner=sample.owner;x.records[0].owner=sample.owner;}),
 f=>f.packet=Buffer.concat([f.packet,Buffer.from('\n')])];
for(const alter of refused){
 const f=flow('query');
 alter(f);await assert.rejects(call(f));
}
await assert.rejects(call(flow('query','isolated-application')));
await assert.rejects(call(query,when+16000),{code:'SOURCE_SELECTION_WINDOW'});
// Historical mode reaches the original verifier, never turns a body alone
// into a signed enrollment or returns a fresh request after expiry.
const notSigned=canonical({...q.link.binding,body:Buffer.from(q.bodyRaw).toString('base64url')});
const prev={linkSHA256:q.linkSHA256,enrollmentRaw:notSigned,enrollmentSHA256:sha(notSigned)};
await assert.rejects(call(query,when+99999,prev),{code:'AUTH_SOURCE_V2_SCHEMA'});
await assert.rejects(call(query,when+99999,{...prev,linkSHA256:p.linkSHA256}),{code:'ENROLL_HISTORY_PIN'});
console.log(JSON.stringify({purposeQueries:q.link.operations,purposeCreation:p.link.operations,
 unsignedSDKBytesMatched:true,refused:refused.length+4,partialPreserved:true,noOverwrite:true,
 realService:false,authority:false,registered:false}));
