import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {checkPolicy,directoryIdentity,notWithdrawn,select,retainPublic} from './state.mjs';
import {restoreHandle} from './sealed.mjs';
import {inventory} from './inventory.mjs';
const base=mkdtempSync(join(process.env.ISSUER_PRIVATE_QA,'custody-'));
const script=import.meta.dirname;
const control=join(base,'public-only'),launcher=join(base,'mac-keychain');
const hash=b=>createHash('sha256').update(b).digest('hex');
assert.equal(process.platform,'darwin');
assert.notEqual(process.getuid(),0);
function compile(file,...args){
  const result=spawnSync('/usr/bin/xcrun',['clang','-std=c17','-Wall','-Wextra','-Werror',
    '-framework','Security','-framework','CoreFoundation',...args,join(script,'mac-keychain.c'),'-o',file],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
}
compile(launcher);compile(control,'-DPUBLIC_CUSTODY_CONTROL');

test('no direct launch or keychain use from an unprivileged process',()=>{
  const proc=spawnSync(launcher,[],{encoding:'utf8'});
  assert.equal(proc.status,2);assert.equal(proc.stdout,'');assert.match(proc.stderr,/CUSTODY_PROTECTED_INSTALL_REQUIRED/);
  const boot=spawnSync(process.execPath,['--no-addons',join(script,'host.mjs')],{encoding:'utf8'});
  assert.equal(boot.status,1);assert.equal(JSON.parse(boot.stderr).error,'CUSTODY_HOST');
  const report=inventory(launcher,process.execPath);
  assert.equal(report.launch[0],hash(readFileSync(launcher)));
  assert.equal(report.approved,false);
});
test('separate cold processes both verify the same public vector and reject export',()=>{
  for(let n=0;n<2;n++){
    const run=spawnSync(process.execPath,['--no-addons',join(script,'public-check.mjs'),control],
      {encoding:'utf8',timeout:15000,env:{PATH:'/usr/bin:/bin'}});
    assert.equal(run.status,0,run.stderr);
    assert.equal(run.stdout,'RFC8032_PUBLIC_VECTOR_PASS\n');
  }
});
test('lost or corrupted sealed result cannot yield a fallback key',async()=>{
  await assert.rejects(restoreHandle(()=>Buffer.alloc(0)),/CUSTODY_RESPONSE_MISSING/);
  await assert.rejects(restoreHandle(()=>Buffer.alloc(384)),{name:'OperationError'});
});
test('first intent is not reusable, including loss of original key or journal and withdrawal',()=>{
  const dir=join(base,'state');mkdirSync(dir,{mode:0o700});
  const state=directoryIdentity(dir);
  const first={version:1,purpose:'ynx-isolated-publisher-custody/v1',rootId:'expired',rootKeyId:'public',
    state,action:'create',startsAt:1,expiresAt:3,firstDigest:null,
    rootDigest:null,deviceDigest:null,adminDigest:null,planDigest:null};
  const original=Buffer.from(JSON.stringify(first));
  checkPolicy(first,state,2);
  assert.throws(()=>checkPolicy(first,state,3),{code:'CUSTODY_WINDOW'});
  assert.throws(()=>checkPolicy(first,{...state,inode:'different'},2),{code:'CUSTODY_POLICY'});
  assert.equal(select(dir,first,original),'N');
  assert.throws(()=>select(dir,first,original),{code:'CUSTODY_ALREADY_STARTED'});
  const recovery={...first,action:'recover-public',firstDigest:hash(original)};
  checkPolicy(recovery,state,2);assert.equal(select(dir,recovery,null),'R');
  assert.throws(()=>select(dir,{...recovery,action:'resume'},null),{code:'CUSTODY_ROOT_MISSING'});
  const bytes=Buffer.from('public-test-only');
  const pin=retainPublic(dir,bytes);
  assert.throws(()=>retainPublic(dir,Buffer.from('changed')),{code:'CUSTODY_ROOT_CHANGED'});
  const next={...recovery,action:'resume',rootDigest:pin,deviceDigest:hash('a'),planDigest:hash('b'),adminDigest:hash('c')};
  checkPolicy(next,state,2);assert.equal(select(dir,next,null),'R');
  assert.throws(()=>select(dir,{...next,rootDigest:hash('changed')},null),{code:'CUSTODY_ROOT_MISSING'});
  const lost=join(base,'lost');mkdirSync(lost,{mode:0o700});
  assert.throws(()=>select(lost,first,original),{code:'EEXIST'});
  assert.throws(()=>select(lost,recovery,null),{code:'CUSTODY_ORIGINAL_MISSING'});
  writeFileSync(join(dir,'WITHDRAWN'),'public-test',{mode:0o600,flag:'wx'});
  assert.throws(()=>notWithdrawn(dir),{code:'CUSTODY_WITHDRAWN'});
  assert.throws(()=>select(dir,next,null),{code:'CUSTODY_WITHDRAWN'});
});
