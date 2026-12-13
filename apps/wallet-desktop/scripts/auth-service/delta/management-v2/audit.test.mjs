import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join,dirname} from 'node:path';
import {mkdtempSync,rmSync,mkdirSync,readdirSync,symlinkSync,writeFileSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {projectSDK} from './project.mjs';
import {sha,file} from '../../commissioning/stage.mjs';

const {sdk,report,leaves}=await projectSDK(process.env.WALLET_REVIEW_ROOT,process.env.WALLET_SERVICE_ROOT);
const work=mkdtempSync(join(dirname(fileURLToPath(import.meta.url)),'.public-control-'));
after(()=>rmSync(work,{recursive:true}));
mkdirSync(join(work,'src'),{mode:0o700});
// Materialize exactly four review files. All other imports resolve to the
// verified read-only SDK. No startup selector, accepted role or Native loader.
writeFileSync(join(work,'package.json'),'{"type":"module"}');
for(const name of readdirSync(join(sdk,'src'))){
  const key='src/'+name;
  if(Object.hasOwn(leaves,key))writeFileSync(join(work,key),leaves[key]);
  else symlinkSync(join(sdk,key),join(work,key));
}
const load=name=>import(pathToFileURL(join(work,'src/product-pair-session-v4-'+name+'.js')));
const {openProductPairSessionV4Store:open,openProductPairSessionV4CurrentStore:current}=await load('store');
const source=await load('source');
const {ProductPairSessionV4IssuerKernel:Kernel}=await load('issuer');
const json=JSON.stringify;
const actor='a'.repeat(64),operation='b'.repeat(64),sessionBinding='c'.repeat(64);
const registrationId='PUBLIC-test-only',registrationOriginal=json({expiresAt:new Date(5000).toISOString()});
const sessionOriginal=json({expiresAt:new Date(4000).toISOString()});
const challenge={challenge:'PUBLIC-challenge'},challengeOriginal=json(challenge);
const input=json({operationId:operation,registrationOriginal,sessionBinding});
const expected=json({registrationId,revoked:true,sessionBinding});
const selection=Object.freeze({actor,operation,input,expected,registrationId,registrationOriginal,
  sessionBinding,sessionOriginal,at:3000});
const namespace='PUBLIC';
function database(){
  const dir=mkdtempSync(join(work,'ledger-'));
  return {path:join(dir,'test.sqlite'),namespace};
}
const checkUnknown=(r,label)=>assert.deepEqual(r,{observation:label,evidence:null,dataOnly:true,
  outcomeUnknown:true,authorized:false,retryAuthorized:false});

test('projected owner is unconfigured and cannot be replaced by a kernel, proof or GET',async()=>{
  assert.equal(report.edits.length,4);
  for(const {key,to} of report.edits)assert.equal(sha(file(join(work,key))),to);
  assert.equal(report.managementEnabled,false);
  assert.match(leaves['src/product-pair-session-v4-source.js'],
    /assertRevocationAllowed\(\)\{fail\('PAIR_V4_MANAGEMENT_PROOF_NOT_SUPPLIED'\)/);
  assert.throws(()=>source.assertOriginalProductPairIssuerOwnerV4(new Kernel({},null,null)),
    {code:'PAIR_V4_ORIGINAL_SOURCE_REQUIRED'});
  await assert.rejects(source.acquireOriginalProductPairSessionV4Issuer(),{code:'PAIR_V4_SOURCE_NOT_CONFIGURED'});
  await assert.rejects(new Kernel({},null,null).readWalletRevocationDATA('{}'));
});

test('old generic recover accepts a different kind; targeted cold audit refuses',()=>{
  const cfg=database(),store=open(cfg);
  try{
    store.reserve({actor,operation,kind:'CHALLENGE',input,at:1000});
    assert.equal(store.recover({actor,operation}).input,input);
    assert.throws(()=>store.readWalletRevocationDATA(selection),{code:'WALLET_V4_DIFFERENT_OPERATION'});
  }finally{store.close();}
});

test('missing and lost reply stay unknown after cold open, no clock update or new row',()=>{
  const cfg=database(),store=open(cfg);
  try{
    checkUnknown(store.readWalletRevocationDATA(selection),'missing');
    store.reserve({actor,operation,kind:'REVOKE',input,at:1000});
    checkUnknown(store.readWalletRevocationDATA(selection),'entered');
  }finally{store.close();}
  const opened=current(cfg);
  try{
    const read=patch=>opened.readWalletRevocationDATA({...selection,...patch});
    checkUnknown(read({}),'entered');
    for(const patch of [{actor:'d'.repeat(64)},{input:'{}'}])
      assert.throws(()=>read(patch),{code:'WALLET_V4_DIFFERENT_OPERATION'});
    assert.throws(()=>read({at:999}),{code:'PAIR_V4_CLOCK_ROLLBACK'});
  }finally{opened.close();}
  const sql=new DatabaseSync(cfg.path,{readOnly:true});
  try{
    assert.equal(sql.prepare('SELECT count(*) AS n FROM issuer_v4_operations').get().n,1);
    assert.equal(sql.prepare('SELECT clock_floor_ms AS n FROM issuer_v4_meta').get().n,1000);
    assert.equal(sql.prepare('SELECT count(*) AS n FROM issuer_v4_audit').get().n,0);
  }finally{sql.close();}
  assert.throws(()=>opened.readWalletRevocationDATA(selection),{code:'PAIR_V4_CLOSED'});
});

// Public, unsigned **storage** rows only. No private key, source, policy,
// registration credential or issuer decision. They cannot pass the codec.
function recorded(){
  const cfg=database();open(cfg).close();
  const db=new DatabaseSync(cfg.path);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  function op(key,kind,body,result,ts){
    run("INSERT INTO issuer_v4_operations VALUES(?,?,?,?,?,?,'COMMITTED',?,?,?)",
      namespace,key,actor,kind,sha(body),body,result,ts-1,ts);
    run('INSERT INTO issuer_v4_audit VALUES(NULL,?,?,?,?,?,?)',namespace,key,actor,kind,sha(result),ts);
  }
  try{
    run('UPDATE issuer_v4_meta SET clock_floor_ms=2000');
    run("INSERT INTO issuer_v4_pairs VALUES(?,?,?,?,?,5000,'ACTIVE')",namespace,registrationId,actor,
      sha(registrationOriginal),registrationOriginal);
    run("INSERT INTO issuer_v4_challenges VALUES(?,?,?,?,?,?,?,?,1000,'CONSUMED')",namespace,
      challenge.challenge,actor,'e'.repeat(64),'nonce','state',registrationId,challengeOriginal);
    run("INSERT INTO issuer_v4_sessions VALUES(?,?,?,?,?,?,4000,'REVOKED')",namespace,sessionBinding,
      actor,registrationId,challenge.challenge,sessionOriginal);
    op('1'.repeat(64),'PAIR',json({registrationOriginal}),json({registrationOriginal,challenge}),100);
    op('2'.repeat(64),'COMPLETE',json({registrationOriginal,completion:{challenge}}),sessionOriginal,500);
    op(operation,'REVOKE',input,expected,2000);
  }finally{db.close();}
  return cfg;
}

test('committed bytes require the original terminal audit and cannot become active again',async()=>{
  const cfg=recorded(),reader=current(cfg);
  try{
    const result=reader.readWalletRevocationDATA(selection);
    assert.equal(result.observation,'matching-committed-record');
    assert.equal(result.authorized,false);
    assert.equal(result.retryAuthorized,false);
    assert.equal(result.evidence.completeOperation.terminal_ms,500);
    assert.throws(()=>reader.readDeviceCurrent(selection),{code:'PAIR_V4_CURRENT_INACTIVE'});
    const {inspectStoredProductSessionV4IssueOriginalDATA:inspect}=await import(pathToFileURL(join(sdk,'src/product-session-pq-v4-codec.js')));
    const {pairOperation,completeOperation}=result.evidence;
    assert.throws(()=>inspect(JSON.parse(file(join(sdk,'product-session-registry.json'))),{
      pairInputOriginal:pairOperation.input_original,completeInputOriginal:completeOperation.input_original,
      challengeOriginal,sessionOriginal,pairCommittedAtMs:100,completeCommittedAtMs:500}));
  }finally{reader.close();}
});

test('corrupt, foreign and incomplete rows cannot become a successful audit',()=>{
  for(const [sql,reason] of [
    ["DELETE FROM issuer_v4_audit WHERE kind='REVOKE'",'PAIR_V4_CURRENT_AUDIT'],
    ["UPDATE issuer_v4_audit SET result_sha256='x' WHERE kind='COMPLETE'",'PAIR_V4_CURRENT_AUDIT'],
    ["UPDATE issuer_v4_sessions SET status='ACTIVE'",'WALLET_V4_REVOKED_BINDING'],
    ["UPDATE issuer_v4_operations SET phase='UNKNOWN' WHERE kind='REVOKE'",'WALLET_V4_UNRESOLVED_AUDIT'],
    ["UPDATE issuer_v4_operations SET input_sha256=printf('%064d',0) WHERE kind='REVOKE'",'WALLET_V4_DIFFERENT_OPERATION'],
    ["UPDATE issuer_v4_operations SET created_ms=499 WHERE kind='REVOKE'",'WALLET_V4_COMMIT_ORDER']
  ]){
    const cfg=recorded(),sqlDb=new DatabaseSync(cfg.path);
    try{sqlDb.exec(sql);}finally{sqlDb.close();}
    const reader=current(cfg);
    try{assert.throws(()=>reader.readWalletRevocationDATA(selection),{code:reason});}
    finally{reader.close();}
  }
});

test('original journal selection is bound to the same application, operation and exact body, never a grant',async()=>{
  const local=join(work,'consumer'),route='scripts/auth-service/delta/management-v2/consumer.mjs';
  for(const key of [route,'src/wallet-v4-management.mjs']){
    const destination=join(local,key);
    mkdirSync(dirname(destination),{recursive:true});
    writeFileSync(destination,file(fileURLToPath(new URL('../../../../'+key,import.meta.url))));
  }
  mkdirSync(join(local,'node_modules/@ynx-chain'),{recursive:true});
  symlinkSync(sdk,join(local,'node_modules/@ynx-chain/wallet-auth'));
  const {auditOriginalWalletRevocation,originalWalletLookupDATA}=await import(pathToFileURL(join(local,route)));
  let hits=0;
  await assert.rejects(auditOriginalWalletRevocation({owner:{readWalletRevocationDATA(){hits++;}}}),
    {code:'PAIR_V4_ORIGINAL_SOURCE_REQUIRED'});
  assert.equal(hits,0);

  const {canonicalJSON:canonical,deriveProductSessionBindingV4Data,productSessionRequestDigest,
    productPlatformBinding,createProductSessionRequest,ynxAddressFromEVM}=await import(pathToFileURL(join(sdk,'src/index.js')));
  const {PQ_SUITE}=await import(pathToFileURL(join(sdk,'src/pq-wallet-contract.js')));
  const registry=JSON.parse(file(join(sdk,'product-session-registry.json')));
  const binding=productPlatformBinding(registry,'wallet','macos');
  const at=Date.parse('2026-01-31T12:00:00.000Z'),iso=n=>new Date(at+n).toISOString();
  const networkId='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
  const canonicalOwner='0x'+'11'.repeat(20),account=ynxAddressFromEVM(canonicalOwner);
  const fields=Object.fromEntries(['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback']
    .map(k=>[k,binding[k]]));
  const record={...fields,version:'4',registrationId:'11111111-1111-4111-8111-111111111111',networkId,canonicalOwner,
    deviceId:'wm-'+sha('PUBLIC syntax'),generation:'1',revision:'1',pkA:'00'.repeat(2592),pkB:'00'.repeat(64),
    registeredAt:iso(-2000),expiresAt:iso(240000),revokedAt:null};
  const reg=canonical(record);
  const request=createProductSessionRequest(registry,{productId:'wallet',platform:'macos',deviceId:record.deviceId,
    deviceAlgorithm:PQ_SUITE,deviceRegistrationId:record.registrationId,deviceRegistrationRevision:record.revision,
    deviceRegistrationDigest:sha(reg),nonce:'N'.repeat(32),state:'S'.repeat(32),purpose:'PUBLIC syntax',
    scopes:['account:read']},new Date(at-1000));
  const {purpose,...core}=request,requestDigest=productSessionRequestDigest(registry,request,new Date(at));
  const session={...core,account,accountAuthorization:{policyVersion:'YNX-ACCOUNT-POLICY/v1',
    algorithmVersion:'YNX-BATCH/v0.1',networkId,canonicalOwner,revision:'1',registeredAt:'0',activeFrom:'1',
    pkA:'00'.repeat(2592),pkB:'00'.repeat(64)},approvalDigest:sha('PUBLIC unverified'),
    requestDigest,issuedAt:iso(0),expiresAt:iso(180000)};
  const bindingId=deriveProductSessionBindingV4Data(session);
  const original=canonical({...session,sessionBinding:bindingId}),app=sha('PUBLIC application');
  const op=sha(canonical(['YNX-WALLET-SESSION-REVOCATION-INTENT/v1',networkId,canonicalOwner,
    requestDigest,app,sha(reg),sha(original)]));
  const selected=Object.freeze({operationId:op,requestOriginal:canonical(request),registrationOriginal:reg,sessionOriginal:original});
  const body=canonical({operationId:op,request,registrationOriginal:reg,account,sessionBinding:bindingId});
  const note=canonical({version:'YNX-WALLET-LOCAL-REVOCATION-NOTE/v1',operationId:op,requestDigest,
    bodyDigest:sha(body),savedAt:at});
  const result=originalWalletLookupDATA(selected,app,note,at);
  assert.equal(result.packet,canonical({inputOriginal:body,sessionOriginal:original}));
  assert.equal(result.authorized,false);
  assert.throws(()=>originalWalletLookupDATA(selected,sha('other app'),note,at),{code:'WALLET_V4_AUDIT_NOTE'});
  assert.throws(()=>originalWalletLookupDATA(selected,app,note+' ',at),{code:'WALLET_V4_AUDIT_NOTE'});
  assert.throws(()=>originalWalletLookupDATA(selected,app,note,at+241000));
  await assert.rejects(new Kernel(registry,null,null,()=>at).readWalletRevocationDATA(result.packet),
    e=>e.code==='PAIR_V4_OPERATION_UNRESOLVED'&&e.partial===null);
});
