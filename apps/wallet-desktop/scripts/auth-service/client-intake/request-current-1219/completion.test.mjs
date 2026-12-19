// Only isolated unsigned SQLite ledgers. These tests never select an issuer,
// device or actor for use and cannot create a session or an approval.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {h,bytes,node,exact,pinnedParent} from '../../native-registry/bootstrap/service-runtime/pins.mjs';
const [root,output,step]=process.argv.slice(2);
bytes(process.execPath,node);
pinnedParent(output);
const verified=step==='after';
if(verified) (await import('./build.mjs')).verifyOutput(root);
else {
  exact(step==='before','TEST_MODE');
  (await import('../../native-registry/bootstrap/service-runtime/link/standalone.mjs')).verifyRelease(root);
}
const sdk=join(root,'packages/wallet-auth/src');
const load=name=>import(pathToFileURL(join(sdk,name)));
const {openProductPairSessionV4Store:open,openProductPairSessionV4CurrentStore:read}=await load('product-pair-session-v4-store.js');
const {canonicalJSON:encode}=await load('canonical.js');
const work=fs.mkdtempSync(join(output,'unsigned-'));
const actor='a'.repeat(64),sessionBinding='b'.repeat(64),requestDigest='c'.repeat(64),registrationId='public';
const operation='2'.repeat(64),pairId='1'.repeat(64);
const registration=encode({registrationId,expiresAt:new Date(7000).toISOString()});
const session=encode({productId:'wallet',platform:'macos',sessionBinding,requestDigest,
  nonce:'public',state:'public-state',deviceRegistrationId:registrationId,expiresAt:new Date(5000).toISOString()});
const challenge={challenge:'public-challenge',nonce:'public',state:'public-state',requestDigest,expiresAt:new Date(3000).toISOString()};
const row={actor,session,registration};
const select={actor,sessionBinding,registrationId,sessionOriginal:session,registrationOriginal:registration,requestDigest,at:2500};
const namespace='PUBLIC';
function create(change=()=>{}){
  const cfg={path:join(fs.mkdtempSync(join(work,'case-')),'observations.db'),namespace};
  open(cfg).close();
  const db=new DatabaseSync(cfg.path);
  const exec=(q,...args)=>db.prepare(q).run(...args);
  function op(id,kind,body,result,ts){
    exec("INSERT INTO issuer_v4_operations VALUES(?,?,?,?,?,?,'COMMITTED',?,?,?)",
      namespace,id,actor,kind,h(body),body,result,ts-1,ts);
    exec('INSERT INTO issuer_v4_audit VALUES(NULL,?,?,?,?,?,?)',namespace,id,actor,kind,h(result),ts);
  }
  const body=encode({operationId:operation,registrationOriginal:registration,
    approval:{requestDigest},request:{nonce:challenge.nonce,state:challenge.state},completion:{challenge}});
  try{
    exec('UPDATE issuer_v4_meta SET clock_floor_ms=2000');
    exec("INSERT INTO issuer_v4_pairs VALUES(?,?,?,?,?,7000,'ACTIVE')",namespace,registrationId,actor,h(registration),registration);
    exec("INSERT INTO issuer_v4_challenges VALUES(?,?,?,?,?,?,?,?,3000,'CONSUMED')",namespace,challenge.challenge,
      actor,requestDigest,challenge.nonce,challenge.state,registrationId,encode(challenge));
    exec("INSERT INTO issuer_v4_sessions VALUES(?,?,?,?,?,?,5000,'ACTIVE')",namespace,sessionBinding,
      actor,registrationId,challenge.challenge,session);
    op(pairId,'PAIR',encode({operationId:pairId,registrationOriginal:registration}),encode({registrationOriginal:registration,challenge}),400);
    op(operation,'COMPLETE',body,session,900);
    change(exec,op,body);
  }finally{db.close();}
  return cfg;
}
function flip(kind){
  return run=>{
    const replacement=(kind==='PAIR'?'7':'8').repeat(64);
    const prior=kind==='PAIR'?pairId:operation;
    run("INSERT INTO issuer_v4_operations SELECT namespace,?,actor_digest,kind,input_sha256,input_original,phase,result_original,created_ms,terminal_ms FROM issuer_v4_operations WHERE kind=?",replacement,kind);
    run("UPDATE issuer_v4_audit SET operation_id=? WHERE kind=?",replacement,kind);
    run("DELETE FROM issuer_v4_operations WHERE operation_id=?",prior);
  };
}
function history(cfg){
  const db=new DatabaseSync(cfg.path,{readOnly:true});
  try{return ['issuer_v4_operations','issuer_v4_audit','issuer_v4_sessions','issuer_v4_pairs','issuer_v4_http_nonces','issuer_v4_meta']
    .map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());}finally{db.close();}
}
for(const kind of ['PAIR','COMPLETE'])test('the '+kind+' journal ID cannot replace the ID inside the original',()=>{
  const cfg=create(flip(kind)),r=read(cfg);
  try{assert.throws(()=>r.readDeviceCurrent(select),{code:'WALLET_V4_OPERATION_CHANGED'});}
  finally{r.close();}
});
if(verified){
  test('the same original is found on two independent openings, with no nonce, signature or write',()=>{
    const cfg=create(),before=history(cfg);
    for(let i=0;i<2;i++){
      const s=open(cfg,true);
      try{
        assert.deepEqual(s.walletSessionLocator(sessionBinding,select.at),row);
        const result=s.walletCompletionLocator(select);
        const persisted=s.recover({actor,operation:result.completionOperationId});
        assert.deepEqual(result,{completionOperationId:operation,inputSHA256:h(persisted.input),
          pairOperationId:pairId,registrationDigest:h(registration),sessionSHA256:h(session),
          dataOnly:true,authorized:false,retryAuthorized:false});
        assert.ok(Object.isFrozen(result));
        assert.equal(persisted.phase,'COMMITTED');
        assert.equal(persisted.original,session);
      }finally{s.close();}
    }
    assert.deepEqual(history(cfg),before);
  });
  for(const [label,change] of Object.entries({
    'wrong actor':{actor:'d'.repeat(64)},'wrong session':{sessionBinding:actor},
    'changed registration':{registrationOriginal:registration+' '},'changed stored session':{sessionOriginal:session+' '},
    'changed request':{requestDigest:sessionBinding},'wrong registration':{registrationId:'other'},
    'expired session':{at:5000},'clock rollback':{at:1999}
  }))test('reject '+label,()=>{
    const cfg=create(),s=open(cfg,true),before=history(cfg);
    try{assert.throws(()=>s.walletCompletionLocator({...select,...change}),e=>/^PAIR_V4_|^WALLET_V4_/.test(e.code));}
    finally{s.close();}
    assert.deepEqual(history(cfg),before);
  });
  for(const [label,change] of Object.entries({
    'replaced pairing operation':flip('PAIR'),'replaced completion operation':flip('COMPLETE'),
    'unresolved completion':run=>run("UPDATE issuer_v4_operations SET phase='ENTERED',result_original=NULL,terminal_ms=NULL WHERE kind='COMPLETE'"),
    'ambiguous history':(_run,op,body)=>op('3'.repeat(64),'COMPLETE',body,session,1000),
    'missing audit':run=>run("DELETE FROM issuer_v4_audit WHERE kind='COMPLETE'"),
    'wrong challenge':run=>run("UPDATE issuer_v4_challenges SET request_digest=?",actor),
    'retired pair':run=>run("UPDATE issuer_v4_pairs SET status='REVOKED'"),
    'revoked session':run=>run("UPDATE issuer_v4_sessions SET status='REVOKED'")
  }))test('no completion selection after '+label,()=>{
    const cfg=create(change),before=history(cfg),s=open(cfg,true);
    try{assert.throws(()=>s.walletCompletionLocator(select),e=>/^PAIR_V4_|^WALLET_V4_/.test(e.code));}
    finally{s.close();}
    assert.deepEqual(history(cfg),before);
  });
}
