// Run with the frozen Node in the existing offline package. No host startup,
// store opens, HTTP, private materials, pair creation or signing are involved.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {file,sha} from '../../commissioning/stage.mjs';
import {slots} from '../installer-1219/graph.mjs';
import {applicationRef,ack} from '../activation-1219/lookup.mjs';
import {prepareIntakeRequestReview as standaloneReview} from './original.mjs';

const [receiver,gateway]=process.argv.slice(2);
const assembled=process.argv[4]==='--assembled';
assert.equal(process.argv.length,assembled?5:4);
assert.equal(sha(file(process.execPath)),slots.node);
assert.ok(process.execArgv.includes('--no-addons'));
// Exercise the actual built issuer implementation, keeping the same controls.
let prepareIntakeRequestReview=standaloneReview;
if(assembled){
  const {verifyHost}=await import('../attach-current-1219/build.mjs');
  verifyHost(gateway);
  const reviewed=join(gateway,'apps/wallet-desktop/scripts/auth-service/client-intake/request-current-1219/original.mjs');
  ({prepareIntakeRequestReview}=await import(pathToFileURL(reviewed)));
}
const review=await prepareIntakeRequestReview(receiver,gateway);
const load=(root,rel)=>import(pathToFileURL(join(root,rel)));
const api=name=>load(gateway,'packages/wallet-auth/src/'+name+'.js');
const client=name=>load(receiver,'apps/wallet-desktop/src/wallet-client-'+name+'.mjs');
const {walletApplication,clientNetwork,installedClientRegistry}=await client('application');
const {reviewPacket}=await client('review');
const {canonicalJSON:canonical}=await api('canonical');
const {PQ_SUITE,PQ_PROTOCOL_VERSION}=await api('pq-wallet-contract');
const {productPairSessionV4ActorDATA:actor}=await api('product-pair-session-v4-issuer');
const {inspectProductSessionDeviceRegistrationOriginalV4Data:registration}=await api('product-session-device-registration-v4');
const {createProductSessionRequest,productSessionRequestDigest,deriveProductSessionBindingV4Data,
  parseProductSession}=await api('product-session-v2');
const {readWalletRequestCurrentDATA}=await load(gateway,
  'apps/wallet-desktop/scripts/auth-service/client-scope/wallet-current.mjs');
const registry=installedClientRegistry();
const sample=JSON.parse(file(fileURLToPath(new URL('../../../../test/fixtures/pq-account-initial-public.json',import.meta.url))));
assert.equal(sample.realAccount,false);
const {owner,pkA,pkB}=sample.expected;
const publicBinding={chainId:clientNetwork,protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,owner,
  pkA:Buffer.from(pkA,'hex').toString('base64url'),pkB:Buffer.from(pkB,'hex').toString('base64url')};
const deviceId='wm-'+'37'.repeat(32);
const app=walletApplication(publicBinding,deviceId,'installed-application');
const proof=applicationRef(app.operationId,app.original);
const packet=reviewPacket(app,ack(proof).toString());
const reviewReference=bytes=>sha(canonical({operationId:app.operationId,digest:app.digest,packetSHA256:sha(bytes)}));
const {account,...device}=app.body.identity;
const at=new Date('2024-04-21T11:00:00.000Z');
const record={version:'4',...device,registrationId:'01234567-0000-4000-b000-000000000000',
  generation:'2',revision:'4',registeredAt:new Date(+at-100000).toISOString(),
  expiresAt:new Date(+at+600000).toISOString(),revokedAt:null,pkA:'45'.repeat(2592),pkB:'76'.repeat(64)};
const body=canonical(record),{registrationDigest}=registration(Buffer.from(body));
const request=createProductSessionRequest(registry,{productId:'wallet',platform:'macos',deviceId,
  deviceAlgorithm:PQ_SUITE,deviceRegistrationId:record.registrationId,deviceRegistrationRevision:record.revision,
  deviceRegistrationDigest:registrationDigest,nonce:'N'.repeat(32),state:'S'.repeat(32),
  purpose:'Public correlation controls',scopes:['account:read']},at);
const requestDigest=productSessionRequestDigest(registry,request,at);
const {purpose,...sessionFields}=request;
const accountAuthorization={policyVersion:'YNX-ACCOUNT-POLICY/v1',algorithmVersion:'YNX-BATCH/v0.1',
  networkId:clientNetwork,canonicalOwner:owner,revision:'1',registeredAt:'2',activeFrom:'3',pkA,pkB};
function originals(changes={}){
  const core={...sessionFields,account,accountAuthorization,requestDigest,approvalDigest:sha('PUBLIC syntax'),
    issuedAt:new Date(+at+1000).toISOString(),expiresAt:new Date(+at+40000).toISOString(),...changes};
  const sessionBinding=deriveProductSessionBindingV4Data(core);
  const session=parseProductSession({...core,sessionBinding});
  const link={applicationReference:proof.reference,reviewReference:reviewReference(packet),packet,
    requestOriginal:canonical(request),requestDigest,sessionBinding};
  const row={actor:actor(session,record,account),session:canonical(session),registration:body};
  return {row,link};
}
const {row,link}=originals();
const {requestOriginal,...references}=link;
const selector={...references,completionOperationId:sha('PUBLIC-COMPLETE-LOCATOR')};
test('current Wallet public application and review codecs match the frozen reader',()=>{
  for(const name of ['wallet-client-application','wallet-client-ledger','wallet-client-review']){
    const here=fileURLToPath(new URL('../../../../src/'+name+'.mjs',import.meta.url));
    assert.ok(file(here).equals(file(join(receiver,'apps/wallet-desktop/src',name+'.mjs'))));
  }
});
test('two independent intake references match a stored Wallet request, with no live status',()=>{
  const result=review.inspectOriginalDATA(link,row);
  assert.equal(result.state,'original-bytes-correlated');
  assert.ok(Object.isFrozen(result)&&result.queryOnly&&result.dataOnly);
  for(const k of ['registered','identityVerified','receiptAuthenticated','authorized','currentObserved','newSession',
    'nativeAdmission','transactionAuthorized','retryAuthorized','maySign'])assert.equal(result[k],false);
  for(const value of [account,owner,pkA,pkB,app.operationId,link.sessionBinding])assert.ok(!JSON.stringify(result).includes(value));
});
test('matching address, actor, device, request and registration do not identify the original account key pair',()=>{
  for(const key of ['pkA','pkB']){
    const changed=originals({accountAuthorization:{...accountAuthorization,[key]:record[key]}});
    assert.equal(changed.row.actor,row.actor);
    assert.equal(changed.row.registration,row.registration);
    assert.equal(changed.link.requestDigest,link.requestDigest);
    assert.notEqual(changed.link.sessionBinding,link.sessionBinding);
    assert.throws(()=>review.inspectOriginalDATA(changed.link,changed.row),{code:'INTAKE_V4_APPLICATION'});
  }
});
test('a different public confirmation preserves the receipt but changes the issuer review reference',()=>{
  // Public P-256 base point. No proof of possession.
  const point='046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'+
    '4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5';
  const other=reviewPacket(app,ack(proof).toString(),point);
  assert.notEqual(reviewReference(other),link.reviewReference);
  const matched=review.inspectOriginalDATA({...link,packet:other,reviewReference:reviewReference(other)},row);
  assert.equal(matched.identityVerified,false);
  assert.equal(matched.receiptAuthenticated,false);
  assert.throws(()=>review.inspectOriginalDATA({...link,packet:other},row),{code:'INTAKE_V4_REVIEW'});
  assert.throws(()=>review.inspectOriginalDATA({...link,applicationReference:link.reviewReference},row),
    {code:'INTAKE_V4_APPLICATION'});
});
test('exact canonical request, selected session, actor and registration remain bound',()=>{
  const wrong={...request,state:'C'.repeat(32)};
  for(const delta of [{requestOriginal:canonical(wrong),requestDigest:productSessionRequestDigest(registry,wrong,at)},
    {requestOriginal:' '+link.requestOriginal},{requestDigest:app.operationId},{sessionBinding:link.requestDigest},
    {packet:Buffer.concat([packet,Buffer.from('\n')])},{authorized:true}])
    assert.throws(()=>review.inspectOriginalDATA({...link,...delta},row));
  for(const delta of [{registration:canonical({...record,revision:'7'})},{actor:sha('other')},
    {registration:canonical({...record,revokedAt:at.toISOString()})},{session:row.session+' '},
    {session:canonical({...JSON.parse(row.session),state:'R'.repeat(32)})}])
    assert.throws(()=>review.inspectOriginalDATA(link,{...row,...delta}));
  const different=originals({nonce:'B'.repeat(32)});
  assert.throws(()=>review.inspectOriginalDATA(different.link,different.row),{code:'INTAKE_V4_REQUEST'});
  for(const input of [new Proxy(link,{}),{...link,get packet(){throw Error('must not evaluate');}},
    {...link,packet:Buffer.from(new SharedArrayBuffer(20))}])
    assert.throws(()=>review.inspectOriginalDATA(input,row),{code:'INTAKE_V4_INPUT'});
});
test('missing or ambiguous COMPLETE never falls back to a caller request or a different operation',()=>{
  const compare=value=>review.inspectCompletionDATA(selector,row,value);
  for(const saved of [null,{phase:'UNKNOWN',input:requestOriginal,original:null},
    {phase:'ENTERED',input:'',original:row.session},{phase:'COMMITTED',input:'',original:null}])
    assert.throws(()=>compare(saved),{code:'INTAKE_V4_COMPLETION_UNKNOWN'});
  assert.throws(()=>review.inspectCompletionDATA({...selector,requestOriginal},row,null),{code:'INTAKE_V4_INPUT'});
  // An untrusted COMMITTED label or copied result cannot supply missing
  // originals. No approval, device proof or issuer is generated in this test.
  const bad={operationId:selector.completionOperationId,request,registrationOriginal:body,
    approval:null,completion:{challenge:null,deviceMember:''}};
  const saved=patch=>({phase:'COMMITTED',original:row.session,input:canonical({...bad,...patch})});
  for(const candidate of [saved({operationId:app.operationId}),saved({registrationOriginal:body+' '}),
    {...saved({}),original:row.session+' '},saved({})])
    assert.throws(()=>compare(candidate),{code:'INTAKE_V4_COMPLETION_CHANGED'});
  assert.throws(()=>compare({...saved({}),input:' '.repeat(393217)}),{code:'INTAKE_V4_ORIGINAL'});
});
test('existing issuer denies stale bytes, and no unowned resource can ever enter the live store',async()=>{
  const ctx=Object.freeze({signal:new AbortController().signal});
  const expected=canonical({...app.body.identity,sessionBinding:link.sessionBinding,
    registrationId:record.registrationId,generation:record.generation,revision:record.revision,registrationDigest});
  await assert.rejects(readWalletRequestCurrentDATA({},expected,link.requestOriginal,requestDigest,ctx),
    {code:'INVALID_EXPIRY'});
  let touched=false;
  const resources={get store(){touched=true;throw Error('unexpected store access');}};
  await assert.rejects(review.readCurrentDATA({},resources,{},selector,ctx),{code:'WALLET_V4_OWNER_REQUIRED'});
  assert.equal(touched,false);
});
