import test from 'node:test';import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';import path from 'node:path';import {tmpdir} from 'node:os';
import {PasswordVaultFile} from '../src/password-vault-file.mjs';
import {FileTransactionIntentStore} from '../src/transaction-intent-store.mjs';
import {PrivateFilePolicy} from '../src/platform-private-file.mjs';
import {createPasswordVault,closePasswordVaultSession} from '../src/password-vault-crypto.mjs';
const guard={assert(){}},account='0x'+'11'.repeat(20),other='0x'+'22'.repeat(20),sentinel='PUBLIC other owner staged file';
async function setup(t){const root=await fs.mkdtemp(path.join(tmpdir(),'ynx-staged-swap-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
function swappedPolicy(t){
 const base=new PrivateFilePolicy();let replacement,moved,originalStaged;
 const policy={available:(...x)=>base.available(...x),directory:(...x)=>base.directory(...x),assertPrivate:(...x)=>base.assertPrivate(...x),replace:(...x)=>base.replace(...x),protect:async temp=>{
  await base.protect(temp);const directory=path.dirname(temp);moved=directory+'-moved';t.after(()=>fs.rm(moved,{recursive:true,force:true}));await fs.rename(directory,moved);await fs.mkdir(directory,{mode:0o700});replacement=temp;originalStaged=path.join(moved,path.basename(temp));await fs.writeFile(replacement,sentinel,{mode:0o600});
 }};
 return {policy,get replacement(){return replacement},get moved(){return moved},get originalStaged(){return originalStaged}};
}
for(const phase of ['publish','preserve'])test(`PUBLIC vault ${phase} directory swap retains other file and old encrypted bytes`,async t=>{
 const root=await setup(t),file=path.join(root,'wallet-vault-v3.json');const generated=await createPasswordVault({password:'PUBLIC independent test password',accounts:[],activeAccount:null});closePasswordVaultSession(generated.session);const old=JSON.stringify(generated.vault)+'\n';await fs.writeFile(file,old,{mode:0o600});
 const initial=new PasswordVaultFile(file),snapshot=await initial.read();let oldHistory;
 if(phase==='preserve'){const history=path.join(root,'wallet-recovery-history');await fs.mkdir(history,{mode:0o700});oldHistory=path.join(history,`${snapshot.digest}.json`);await fs.writeFile(oldHistory,old,{mode:0o600});}
 const control=swappedPolicy(t),vault=new PasswordVaultFile(file,{filePolicy:control.policy});
 if(phase==='publish')await assert.rejects(vault.publish({synthetic:'next'},snapshot.digest,guard,async()=>{}));
 else await assert.rejects(vault.preserve(snapshot,guard));
 assert.equal(await fs.readFile(control.replacement,'utf8'),sentinel);const staged=await fs.stat(control.originalStaged);assert.ok(staged.isFile());if(process.platform!=='win32')assert.equal(staged.mode&0o077,0);
 assert.equal(await fs.readFile(phase==='publish'?path.join(control.moved,path.basename(file)):file,'utf8'),old);
 if(oldHistory)assert.equal(await fs.readFile(path.join(control.moved,path.basename(oldHistory)),'utf8'),old);
});
test('PUBLIC journal directory swap retains other file and original UNKNOWN journal bytes',async t=>{
 const root=await setup(t),file=path.join(root,'journal.json'),initial=new FileTransactionIntentStore({filePath:file});await initial.reserveOriginal(account,'native');const before=await fs.readFile(file);
 const control=swappedPolicy(t),store=new FileTransactionIntentStore({filePath:file,filePolicy:control.policy});await assert.rejects(store.reserveOriginal(other,'native'));
 assert.equal(await fs.readFile(control.replacement,'utf8'),sentinel);const staged=await fs.stat(control.originalStaged);assert.ok(staged.isFile());if(process.platform!=='win32')assert.equal(staged.mode&0o077,0);assert.deepEqual(await fs.readFile(path.join(control.moved,path.basename(file))),before);
 const old=new FileTransactionIntentStore({filePath:path.join(control.moved,path.basename(file))});assert.equal((await old.unresolvedPreparation(account)).kind,'native');await assert.rejects(old.assertNoPreparation(account));
});
test('PUBLIC observed journal disappearance across same-process path aliases preserves UNKNOWN',async t=>{
 if(process.platform==='win32')return t.skip('symlink creation requires separate Windows privileges');
 const root=await setup(t),file=path.join(root,'journal.json'),alias=path.join(root,'alias');await fs.symlink(root,alias,'dir');
 const original=new FileTransactionIntentStore({filePath:file});await original.reserveOriginal(account,'native');const before=await fs.readFile(file),saved=path.join(root,'PUBLIC-original');await fs.rename(file,saved);
 const same=new FileTransactionIntentStore({filePath:path.join(alias,'journal.json')});await assert.rejects(same.unresolvedPreparation(account));await assert.rejects(same.reserveOriginal(other,'native'));
 assert.deepEqual(await fs.readFile(saved),before);assert.equal((await new FileTransactionIntentStore({filePath:saved}).unresolvedPreparation(account)).kind,'native');await assert.rejects(fs.stat(file),{code:'ENOENT'});
});
test('PUBLIC observed vault disappearance across same-process path aliases refuses read and replacement',async t=>{
 if(process.platform==='win32')return t.skip('symlink creation requires separate Windows privileges');
 const root=await setup(t),file=path.join(root,'vault.json'),alias=path.join(root,'alias');await fs.symlink(root,alias,'dir');
 const generated=await createPasswordVault({password:'PUBLIC independent test password',accounts:[],activeAccount:null});closePasswordVaultSession(generated.session);
 const original=new PasswordVaultFile(file);assert.equal(await original.read(),null);await original.publish(generated.vault,null,guard,async()=>{});const before=await fs.readFile(file),saved=path.join(root,'PUBLIC-original');await fs.rename(file,saved);
 const same=new PasswordVaultFile(path.join(alias,'vault.json'));await assert.rejects(same.read());await assert.rejects(same.publish(generated.vault,null,guard,async()=>{}));
 assert.equal((await new PasswordVaultFile(saved).read()).text,before.toString());assert.deepEqual(await fs.readFile(saved),before);await assert.rejects(fs.stat(file),{code:'ENOENT'});
});
test('PUBLIC a staged vault candidate before publication does not claim an original file existed',async t=>{
 const root=await setup(t),file=path.join(root,'vault.json'),vault=new PasswordVaultFile(file);
 await assert.rejects(vault.publish({PUBLIC:'candidate'},null,guard,async()=>{throw Error('PUBLIC before publication')}));assert.equal(await vault.read(),null);
});
test('PUBLIC vault lost publication acknowledgement and later missing file remain UNKNOWN',async t=>{
 const root=await setup(t),file=path.join(root,'vault.json'),base=new PrivateFilePolicy(),policy={available:(...x)=>base.available(...x),directory:(...x)=>base.directory(...x),assertPrivate:(...x)=>base.assertPrivate(...x),protect:(...x)=>base.protect(...x),replace:async(...x)=>{await base.replace(...x);throw Error('PUBLIC lost ACK')}};
 const vault=new PasswordVaultFile(file,{filePolicy:policy});await assert.rejects(vault.publish({PUBLIC:'candidate'},null,guard,async()=>{}));const committed=await fs.readFile(file),saved=path.join(root,'PUBLIC-original');await fs.rename(file,saved);
 await assert.rejects(vault.read());assert.deepEqual(await fs.readFile(saved),committed);
});
test('PUBLIC journal lost publication acknowledgement and later missing file remain UNKNOWN',async t=>{
 const root=await setup(t),file=path.join(root,'journal.json'),base=new PrivateFilePolicy(),policy={available:(...x)=>base.available(...x),directory:(...x)=>base.directory(...x),assertPrivate:(...x)=>base.assertPrivate(...x),protect:(...x)=>base.protect(...x),replace:async(...x)=>{await base.replace(...x);throw Error('PUBLIC lost ACK')}};
 const journal=new FileTransactionIntentStore({filePath:file,filePolicy:policy});await assert.rejects(journal.reserveOriginal(account,'native'));const committed=await fs.readFile(file),saved=path.join(root,'PUBLIC-original');await fs.rename(file,saved);
 await assert.rejects(journal.unresolvedPreparation(account));await assert.rejects(journal.reserveOriginal(other,'native'));assert.deepEqual(await fs.readFile(saved),committed);
});
test('PUBLIC a journal staged before publication does not claim an original existed',async t=>{
 const root=await setup(t),file=path.join(root,'journal.json'),base=new PrivateFilePolicy(),policy={available:(...x)=>base.available(...x),directory:(...x)=>base.directory(...x),assertPrivate:(...x)=>base.assertPrivate(...x),protect:async()=>{throw Error('PUBLIC before publication')},replace:(...x)=>base.replace(...x)};
 const journal=new FileTransactionIntentStore({filePath:file,filePolicy:policy});await assert.rejects(journal.reserveOriginal(account,'native'));assert.equal(await journal.unresolvedPreparation(account),null);
});
