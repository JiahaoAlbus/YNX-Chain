// No real custodian/role, keys, signing, leases or approvals. The public
// RFC 8032 keys are used only as untrusted parser inputs for a revoked plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createPublicKey} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {initialize,ledger} from '../../ledger.mjs';
import {context,bindPlan,request} from '../../original.mjs';
import {readDeviceOriginal} from '../../device.mjs';
import {sha} from '../../../../commissioning/stage.mjs';
import {inspectOriginal,requireWindow} from './original-history.mjs';
const [stage,tmp]=process.argv.slice(2);
assert.ok(process.getuid()>0);
const s=fs.lstatSync(tmp);
assert.ok(s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o7777)===0o700);
const dir=fs.mkdtempSync(join(tmp,'public-only-'));

const local=join(dir,'original-device.db'),op='revoked-public-no-sign';
const ctx=await context(stage),{canonical}=ctx;
const rootBytes=Buffer.from('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a','hex');
const publicKey=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),rootBytes]),
  format:'der',type:'spki'}).export({format:'pem',type:'spki'});
const root={version:1,purpose:ctx.enrollment.ORIGINAL_WALLET_SERVICE_ROLE_PURPOSE,rootId:'rfc8032-public',rootKeyId:'vector',publicKey};
const issuedAt=Date.now()+700;
const plan={version:'ynx-wallet-service-role-enrollment-review/v1',purpose:root.purpose,
  service:'wallet-product-session-v2',productId:'developer',platform:'macos',gatewayOrigin:'https://wallet-auth.ynxweb4.com',
  registryDigest:ctx.inputs.registryDigest,targetConsumerManifestDigest:sha('public'),gatewayManifestDigest:sha('unit'),
  rootId:root.rootId,rootKeyId:root.rootKeyId,
  holderPublicKey:Buffer.from('3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c','hex').toString('base64url'),
  operationId:op,nonce:Buffer.alloc(32,7).toString('base64url'),issuedAt,expiresAt:issuedAt+30000};
const selection={version:1,sdkDigest:ctx.inputs.stamp.digest,rootDigest:sha(canonical(root)),operationId:op,
  reviewDigest:sha(canonical(plan)),holderPublicKey:plan.holderPublicKey,
  targetConsumerManifestDigest:plan.targetConsumerManifestDigest,gatewayManifestDigest:plan.gatewayManifestDigest,
  keyId:'public-test',decision:'revoked',roleExpiresAt:issuedAt+40000};
const policy={version:1,purpose:'ynx-wallet-publisher-device/v1',ledger:initialize(join(dir,'operator.db')),selection};
const device={version:1,purpose:'ynx-wallet-publisher-independent-custody/v1',adminDigest:sha(canonical(policy)),ledger:initialize(local)};
const userScope=()=>assert.equal(process.getuid(),s.uid);
const journal=ledger(local);
try{bindPlan(ctx,journal,policy,root,plan,userScope);}finally{journal.close();}
const inspect=(guard=userScope)=>inspectOriginal(ctx,local,policy,device,root,plan,guard);

test('pre-bound but unclaimed remains PLANNED, wrong original and self-chain scope blocked',()=>{
  const result=inspect();
  assert.equal(result.state,'PLANNED');
  assert.equal(result.receiptClaimed,false);
  assert.equal(result.signingAvailable,false);
  assert.throws(()=>inspectOriginal(ctx,local,policy,{...device,ledger:policy.ledger},root,plan,userScope),{code:'HISTORY_CUSTODY'});
  assert.throws(()=>inspectOriginal(ctx,local,policy,device,root,{...plan,productId:'wallet'},userScope));
  assert.throws(()=>inspectOriginal(ctx,local,policy,device,{...root,rootId:'other'},plan,userScope),{code:'ISSUER_ROOT'});
  assert.throws(()=>inspectOriginal(ctx,local,policy,{...device,ledger:{...device.ledger,inode:'0'}},root,plan,userScope),
    {code:'HISTORY_DEVICE_LEDGER'});
});
test('empty, stale or mismatched history window is not authorization',()=>{
  const now=Date.now(),digest=sha('empty');
  const w={version:1,purpose:'ynx-wallet-publisher-original-lookup-only/v1',operationId:op,
    reviewDigest:selection.reviewDigest,operationDigest:digest,socketGroup:777,startsAt:now-2000,expiresAt:now};
  assert.throws(()=>requireWindow(ctx,w,digest,policy,777,now),{code:'HISTORY_WINDOW'});
  for(const wrong of [{socketGroup:0},{operationDigest:sha('other')},{purpose:'serve'},{operationId:'another'},{reviewDigest:sha('bad')}]){
    assert.throws(()=>requireWindow(ctx,{...w,...wrong},digest,policy,777,now),{code:'HISTORY_SCOPE'});
  }
});
test('cold re-open preserves a lost reply as UNKNOWN without writing a byte',async()=>{
  await wait(Math.max(0,issuedAt-Date.now()+10));
  const material={version:1,holderPublicKey:plan.holderPublicKey,operations:[{state:'pending',review:plan}],history:[],
    rootAnchor:{rootId:root.rootId,rootKeyId:root.rootKeyId,publicKey:rootBytes.toString('base64url'),purpose:root.purpose}};
  const db=ledger(local);
  let requestDigest;
  try{
    requestDigest=sha(request(ctx,db.read(op),root,policy,material,'receipt',Date.now()));
    db.claim(op,'receipt',requestDigest,userScope,sha(canonical(material)));
  }finally{db.close();}
  const before=fs.readFileSync(local);
  const summary=inspect();
  assert.equal(summary.state,'UNKNOWN');assert.equal(summary.outstanding,'UNKNOWN');
  assert.equal(summary.receiptRetained,false);assert.equal(summary.admitted,false);
  let n=0;
  assert.throws(()=>inspect(()=>{if(++n===3)throw Error('WITHDRAWN');}),/WITHDRAWN/);
  const read=ledger(local,true);
  try{
    const input={operationId:op,adminDigest:device.adminDigest,reviewDigest:selection.reviewDigest,
      requestDigest,action:'lookup-original',readback:null,phase:'receipt'};
    assert.equal(readDeviceOriginal(ctx,read,policy,root,userScope,input).original,null);
    assert.throws(()=>readDeviceOriginal(ctx,read,policy,root,userScope,{...input,action:'sign-once'}),{code:'ISSUER_NO_RESUBMISSION'});
    assert.throws(()=>read.claim(op,'receipt',requestDigest,userScope,sha(canonical(material))),{code:'ISSUER_LOOKUP_ONLY'});
  }finally{read.close();}
  const cold=spawnSync(process.execPath,['--no-addons','--no-global-search-paths','--disable-sigusr1',
    '--input-type=module','-',stage,local],{
      cwd:import.meta.dirname,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty'},encoding:'utf8',timeout:30000,
      input:"import {inspectOriginal} from './original-history.mjs';import {context} from '../../original.mjs';"+
        "const c=await context(process.argv[2]);console.log(JSON.stringify(inspectOriginal(c,process.argv[3],..."+
        canonical([policy,device,root,plan])+",()=>{})));"
    });
  assert.equal(cold.status,0,cold.stderr);
  assert.deepEqual(JSON.parse(cold.stdout),summary);
  assert.deepEqual(fs.readFileSync(local),before);
  const live=ledger(local);
  try{live.withdraw(op,sha('test only'),userScope);}finally{live.close();}
  assert.throws(()=>inspect(),{code:'HISTORY_PREBIND'});
});
test('both fixed modes and a forged signing verb refuse in an uninstalled user process',()=>{
  for(const mode of ['--check','--lookup-only','--sign']){
    const run=spawnSync(process.execPath,['--no-addons','--no-global-search-paths','--disable-sigusr1',
      join(import.meta.dirname,'history.mjs'),mode],{encoding:'utf8',timeout:3000,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty'}});
    assert.equal(run.status,1);
    assert.equal(JSON.parse(run.stderr).error,'HISTORY_PROTECTED_INSTALL_REQUIRED');
  }
});
