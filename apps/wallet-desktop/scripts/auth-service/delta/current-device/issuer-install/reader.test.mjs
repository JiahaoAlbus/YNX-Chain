// Does not initialize or release any service. No credentials or issuance.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {registerHooks} from 'node:module';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {destination,roleInfo,inventory,journalIdentity,noGrant,checkedFile,digest,nodePin} from './reader.mjs';
import {plan,parentState} from './layout.mjs';

const [root,pin]=process.argv.slice(2);
assert.equal(process.argv.length,4);
assert.equal(digest(checkedFile(process.execPath)),nodePin);
assert.ok(process.execArgv.includes('--no-addons'));
assert.equal(fs.realpathSync.native(root),root);
assert.deepEqual(inventory(root),{files:10440,sha256:pin});
test('fresh copy resolves the real SDK, issuer reader and policy entirely inside the reviewed image',async()=>{
  const imports=new Set();
  const hooks=registerHooks({resolve(specifier,context,next){
    const r=next(specifier,context);
    if(!r.url.startsWith('node:')){
      const path=fileURLToPath(r.url);
      assert.ok(path.startsWith(root+'/'));
      imports.add(path.slice(root.length+1));
    }
    return r;
  }});
  try{
    const load=rel=>import(pathToFileURL(join(root,rel)));
    const stage=await load('auth-service/commissioning/stage.mjs');
    const reader=await load('auth-service/delta/current-device/read-issuer.mjs');
    const ctx=await stage.verifiedWalletReview(join(root,'stage'));
    await ctx.load('native/original-auth-identity-source-v2-verifier.mjs');
    await ctx.load('src/pq-wallet-policy.js');
    assert.deepEqual(await reader.verifyRetainedDATA(ctx,null,null,{state:'UNKNOWN'},0),{state:'UNKNOWN',...noGrant});
    for(const p of ['auth-service/retention/read.mjs','auth-service/delta/current-device/issuer-input.mjs',
      'stage/packages/wallet-auth/src/pq-wallet-policy.js','stage/packages/wallet-auth/native/original-auth-identity-source-v2-verifier.mjs'])
      assert.ok(imports.has(p));
    assert.ok(![...imports].some(path=>path.endsWith('.node')));
  }finally{hooks.deregister();}
});
test('two matching issuer parents only, change of original parent or service identity never resumes',()=>{
  const l=plan(pin);
  assert.equal(l.mayInitialize,false);
  assert.equal(l.reader.folder,destination(pin));
  assert.deepEqual(l.roles.map(r=>r.uid),[481,484]);
  for(const uid of [0,482,483,485,501,'481'])assert.throws(()=>roleInfo(uid),{code:'READER_UID'});
  for(const role of l.roles){
    const s={isDirectory:()=>true,uid:BigInt(role.uid),gid:BigInt(role.gid),mode:0o40700n,
      dev:42n,ino:9n,birthtimeNs:3n,ctimeNs:2n};
    const expected=journalIdentity(role,s);
    assert.equal(expected,journalIdentity(role,{...s,ctimeNs:20n}));
    for(const delta of [{uid:0n},{gid:0n},{mode:0o40750n},{isDirectory:()=>false}])
      assert.throws(()=>journalIdentity(role,{...s,...delta}),{code:'READER_JOURNAL_PARENT'});
    for(const delta of [{dev:1n},{ino:10n},{birthtimeNs:4n}])
      assert.notEqual(expected,journalIdentity(role,{...s,...delta}));
  }
});
test('normal unprivileged user cannot use staged reader even with valid image digest',()=>{
  assert.ok(![0,481,484].includes(process.getuid()));
  const p=spawnSync(process.execPath,['--no-addons','--no-global-search-paths','--disable-sigusr1',
    join(root,'reader.mjs'),'inspect',pin],{env:{HOME:'/var/empty',PATH:'/usr/bin:/bin'},encoding:'utf8'});
  assert.equal(p.status,2);
  assert.equal(p.stdout,'');
  assert.deepEqual(JSON.parse(p.stderr),{state:'UNKNOWN',code:'READER_UID',...noGrant});
});
test('offline review rejects a changed digest before any SDK import',()=>{
  const wrong=pin[0]==='1'?'2':'1';
  const p=spawnSync(process.execPath,['--no-addons','--no-global-search-paths','--disable-sigusr1',
    join(import.meta.dirname,'prepare.mjs'),'audit',root,wrong+pin.slice(1)],{env:{HOME:'/var/empty',PATH:'/usr/bin:/bin'},encoding:'utf8'});
  assert.equal(p.status,2);
  assert.equal(p.stdout,'');
  assert.deepEqual(JSON.parse(p.stderr),{state:'UNKNOWN',code:'READER_GRAPH',...noGrant});
});

test('first-install absence or partial state is never a retry permission',()=>{
  assert.equal(parentState(false,false),'NO_VISIBLE_RECORD_HISTORY_UNKNOWN');
  assert.equal(parentState(false,true),'EXISTING_OR_INCOMPLETE_UNKNOWN');
  assert.equal(parentState(true,false),'EXISTING_OR_INCOMPLETE_UNKNOWN');
  assert.equal(parentState(true,true),'PRESERVE_EXISTING');
});
