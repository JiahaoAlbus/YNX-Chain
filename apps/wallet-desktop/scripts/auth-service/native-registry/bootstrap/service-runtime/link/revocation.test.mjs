// No credential or enrollment fixtures. The only writes in these tests are
// to fresh, unsigned SQLite ledgers that cannot pass the original issuer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import {h,exact,bytes,node,baseSDK,stamp,pinnedParent} from '../pins.mjs';
import {sdkDir,verifyRelease} from './standalone.mjs';
const [out,before]=process.argv.slice(2);
pinnedParent(out);
bytes(process.execPath,node);
const root=join(out,'release');
verifyRelease(root);
exact(stamp(before).sha256===baseSDK,'WRONG_PARENT');
const load=(name,path=join(root,sdkDir))=>import(pathToFileURL(join(path,'src',name)));
const leaf='product-pair-session-v4-store.js';
const {openProductPairSessionV4Store:open,openProductPairSessionV4CurrentStore:reader}=await load(leaf);
const {openProductPairSessionV4Store:previous}=await load(leaf,before);
const rev=await load('wallet-revocation.mjs');
const src=await load('product-pair-session-v4-source.js');
const {auditOriginalWalletRevocation}=await load('wallet-revocation-lookup.mjs');
const work=fs.mkdtempSync(join(out,'PUBLIC-ledgers-'));
const actor='a'.repeat(64),operation='b'.repeat(64),sessionBinding='c'.repeat(64);
const registrationId='PUBLIC-test-only',namespace='PUBLIC',json=JSON.stringify;
const registrationOriginal=json({expiresAt:new Date(5000).toISOString()});
const sessionOriginal=json({expiresAt:new Date(4000).toISOString()});
const challenge={challenge:'PUBLIC-challenge'};
const input=json({operationId:operation,registrationOriginal,sessionBinding});
const expected=json({registrationId,revoked:true,sessionBinding});
const selection={actor,operation,input,expected,registrationId,registrationOriginal,sessionBinding,sessionOriginal,at:3000};
function createStore(open,sessionStatus='ACTIVE',pairStatus='ACTIVE'){
  const cfg={path:join(fs.mkdtempSync(join(work,'case-')),'public.sqlite'),namespace};
  open(cfg).close();
  const db=new DatabaseSync(cfg.path);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  function op(key,kind,body,result,ts){
    run("INSERT INTO issuer_v4_operations VALUES(?,?,?,?,?,?,'COMMITTED',?,?,?)",
      namespace,key,actor,kind,h(body),body,result,ts-1,ts);
    run('INSERT INTO issuer_v4_audit VALUES(NULL,?,?,?,?,?,?)',namespace,key,actor,kind,h(result),ts);
  }
  try{
    run('UPDATE issuer_v4_meta SET clock_floor_ms=2000');
    run('INSERT INTO issuer_v4_pairs VALUES(?,?,?,?,?,5000,?)',namespace,registrationId,actor,
      h(registrationOriginal),registrationOriginal,pairStatus);
    run("INSERT INTO issuer_v4_challenges VALUES(?,?,?,?,?,?,?,?,1000,'CONSUMED')",namespace,
      challenge.challenge,actor,'e'.repeat(64),'nonce','state',registrationId,json(challenge));
    run('INSERT INTO issuer_v4_sessions VALUES(?,?,?,?,?,?,4000,?)',namespace,sessionBinding,
      actor,registrationId,challenge.challenge,sessionOriginal,sessionStatus);
    op('1'.repeat(64),'PAIR',json({registrationOriginal}),json({registrationOriginal,challenge}),100);
    op('2'.repeat(64),'COMPLETE',json({registrationOriginal,completion:{challenge}}),sessionOriginal,500);
  }finally{db.close();}
  return cfg;
}
function dispatch(store,at=2200){
  const {ticket}=store.reserve({actor,operation,kind:'REVOKE',input,at:2100});
  return store.revoke(ticket,{registrationId:null,sessionBinding,result:expected},at);
}
function count(cfg){
  const db=new DatabaseSync(cfg.path,{readOnly:true});
  try{return db.prepare("SELECT count(*) AS n FROM issuer_v4_audit WHERE kind='REVOKE'").get().n;}
  finally{db.close();}
}
test('controlled storage reproduces retired target second success in 12d99 predecessor',()=>{
  const cfg=createStore(previous,'REVOKED'),store=previous(cfg,true);
  try{assert.equal(dispatch(store),expected);}finally{store.close();}
  assert.equal(count(cfg),1);
});
test('retired, expired or inactive target cannot commit; original remains unknown and only recoverable',()=>{
  for(const [session,pair,when] of [['REVOKED','ACTIVE',2200],['ACTIVE','REVOKED',2200],['ACTIVE','ACTIVE',4000]]){
    const cfg=createStore(open,session,pair),store=open(cfg,true);
    try{assert.throws(()=>dispatch(store,when),{code:'WALLET_V4_REVOKE_INACTIVE'});}finally{store.close();}
    const cold=reader(cfg);
    try{
      const observed=cold.readWalletRevocationDATA({...selection,at:when+1});
      assert.deepEqual(observed,{observation:'entered',outcomeUnknown:true,dataOnly:true,evidence:null,
        authorized:false,retryAuthorized:false});
      assert.throws(()=>cold.readWalletRevocationDATA({...selection,input:'{}'}),{code:'WALLET_V4_DIFFERENT_OPERATION'});
    }finally{cold.close();}
    assert.equal(count(cfg),0);
  }
});
test('one active session commit is visible in a new process and never grants approval',()=>{
  const cfg=createStore(open),s=open(cfg,true);
  try{assert.equal(dispatch(s),expected);}finally{s.close();}
  const script=`
    import {openProductPairSessionV4CurrentStore as read} from ${json(pathToFileURL(join(root,sdkDir,'src',leaf)).href)};
    const r=read(${json(cfg)});
    try{
      const {evidence,...status}=r.readWalletRevocationDATA(${json(selection)});
      console.log(JSON.stringify(status));
    }finally{r.close();}
  `;
  const child=spawnSync(process.execPath,['--no-addons','--no-global-search-paths','--disable-sigusr1',
    '--input-type=module','-e',script],{cwd:work,env:{HOME:'/var/empty',PATH:'/usr/bin:/bin'},encoding:'utf8',timeout:10000});
  assert.equal(child.status,0,child.stderr);
  assert.deepEqual(JSON.parse(child.stdout),{observation:'matching-committed-record',outcomeUnknown:false,dataOnly:true,
    authorized:false,retryAuthorized:false});
  const cold=reader(cfg);
  try{
    assert.throws(()=>cold.readDeviceCurrent(selection),{code:'PAIR_V4_CURRENT_INACTIVE'});
    assert.throws(()=>cold.readWalletRevocationDATA({...selection,actor:'d'.repeat(64)}),
      {code:'WALLET_V4_DIFFERENT_OPERATION'});
  }finally{cold.close();}
  assert.equal(count(cfg),1);
});
test('unregistered SDK cannot enroll, approve or become issuer from device proof, note or GET',async()=>{
  await assert.rejects(src.acquireOriginalProductPairSessionV4Issuer(),{code:'PAIR_V4_SOURCE_NOT_CONFIGURED'});
  await assert.rejects(auditOriginalWalletRevocation({owner:{}}),{code:'PAIR_V4_ORIGINAL_SOURCE_REQUIRED'});
  const denied={code:'PAIR_V4_MANAGEMENT_PROOF_NOT_SUPPLIED'},key=rev.approvalHeader;
  assert.equal(rev.readWalletApprovalHeader([],true),undefined);
  assert.throws(()=>rev.readWalletApprovalHeader([key,'YQ'],false),denied);
  assert.throws(()=>rev.readWalletApprovalHeader([key,'YQ',key.toUpperCase(),'YQ'],true),denied);
  for(const text of ['','YQ=','Y!','YQ, YQ','a'.repeat(131073)])
    assert.throws(()=>rev.readWalletApprovalHeader([key,text],true),denied);
  assert.throws(()=>rev.checkWalletConsent(h('PUBLIC'),{},sessionBinding,input,{},2300),denied);
  assert.throws(()=>rev.checkWalletConsent(h('PUBLIC'),{},null,input,{},2300),denied);
  assert.throws(()=>rev.prepareRevocationDATA(selection,'YQ',2300),{code:'WALLET_V4_MANAGEMENT_TARGET'});
});
