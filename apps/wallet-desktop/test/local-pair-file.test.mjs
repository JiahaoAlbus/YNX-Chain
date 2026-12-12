import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {DesktopKeyLifecycle} from '../src/key-lifecycle.mjs';
import {PasswordWalletVault} from '../src/password-wallet-vault.mjs';
import {createPQKeyPreparationEntry} from '../src/wallet-pq-key-entry.mjs';
import {PQBackupFile} from '../src/pq-backup-file.mjs';
import {localPairActions} from '../src/pq-local-recovery.mjs';
import * as keys from '../../../packages/wallet-auth/src/pq-wallet-key-backup.js';
import * as backup from '../../../packages/wallet-auth/src/pq-wallet-backup.js';
import * as contract from '../../../packages/wallet-auth/src/pq-wallet-contract.js';

const sdk={...keys,...backup,...contract},network='a'.repeat(64);
async function profile(t,secret,dir){
  const password=randomBytes(25).toString('hex')+'Y!3a';
  const lifecycle=new DesktopKeyLifecycle();lifecycle.setFocused(true);
  const filePath=path.join(dir,randomBytes(8).toString('hex')+'.json');
  const vault=new PasswordWalletVault({filePath,authorization:lifecycle,pqSDK:sdk,randomSecret:()=>secret});
  lifecycle.authorizer=vault.authorizer();
  t.after(()=>lifecycle.lock());
  await lifecycle.custody(g=>vault.setup({password,confirmation:password},g));await lifecycle.unlock({password});
  const {account}=await lifecycle.run(()=>vault.createAccount());lifecycle.setAccount(account);await lifecycle.unlock({password});
  const call=(kind,file,card,net=network)=>localPairActions({lifecycle,vault,files:new PQBackupFile(),choose:async()=>file,network:net})(kind,{account,revision:lifecycle.status().revision,...(card?{card}:{})});
  return {call,account,lifecycle,vault,raw:()=>fs.readFile(filePath,'utf8')};
}
test('original encrypted pair crosses fresh password vault, exact file and operation only, never overrides UNKNOWN',async t=>{
  const dir=await fs.mkdtemp(path.join(tmpdir(),'wallet-pair-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const secret=randomBytes(32).toString('hex'),a=await profile(t,secret,dir),b=await profile(t,secret,dir);
  const file=path.join(dir,'backup.ynxpq'),wrong=path.join(dir,'wrong.ynxpq');
  const entry=createPQKeyPreparationEntry({lifecycle:a.lifecycle,vault:a.vault,sdk,networkId:network,id:()=> 'original-test-op'});
  await entry.generate();
  const {card}=await a.call('save',file);
  const bytes=await fs.readFile(file);
  assert.ok(!bytes.includes(card.split('.')[2]));
  await assert.rejects(a.call('save',file));
  assert.ok((await a.call('check',file)).card===card);
  const before=await b.raw();
  const damaged=Buffer.from(bytes);damaged[damaged.length-10]^=1;
  await fs.writeFile(wrong,damaged,{mode:0o600});
  for(const [name,proof,chain] of [[wrong,card],[file,card.replace('original','altered')],[file,card,'b'.repeat(64)],[file,card+'.']]){
    await assert.rejects(b.call('restore',name,proof,chain));assert.ok(before===await b.raw());
  }
  const other=await profile(t,randomBytes(32).toString('hex'),dir);
  await assert.rejects(other.call('restore',file,card));
  const result=await b.call('restore',file,card);
  assert.deepEqual(result,{account:a.account,verified:true,restored:true,registered:false,signed:false,broadcast:false});
  assert.ok((await b.call('check',file)).card===card);
  const saved=await b.raw();
  assert.ok(!saved.includes(card.split('.')[2]));
  assert.equal(JSON.parse(saved).pqKeyRecords[0].operationId,'original-test-op');
  await assert.rejects(b.call('restore',file,card));assert.ok(saved===await b.raw());
  const pending=await profile(t,secret,dir);
  await pending.lifecycle.run(()=>pending.vault.reservePQPreparation({operationId:'earlier',network:{chainId:network},kind:'generate'}));
  const original=await pending.raw();
  await assert.rejects(pending.call('restore',file,card));assert.ok(original===await pending.raw());
});
