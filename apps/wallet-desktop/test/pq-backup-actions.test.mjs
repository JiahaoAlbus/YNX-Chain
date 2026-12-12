import test from 'node:test';
import assert from 'node:assert/strict';
import {DesktopKeyLifecycle} from '../src/key-lifecycle.mjs';
const load=()=>import('../src/pq-backup-actions.mjs');
const account='0x'+'1'.repeat(40),networkId='2'.repeat(64);
async function fixture(){
 const {createPQBackupActions}=await load();let exports=0,reads=0,restores=0,retires=0;
 const lifecycle=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>{},inProcess:true},focused:()=>true,schedule:()=>null,unschedule:()=>{}});lifecycle.setAccount(account);await lifecycle.unlock();
 const wire=new Uint8Array([1,2,3]),binding={owner:account,chainId:networkId},handle={},credential='TEST-ONLY-INDEPENDENT-CREDENTIAL';
 const vault={readPQProposalBinding:async id=>{assert.equal(id,networkId);return binding;},withPQBackup:async(id,action)=>{assert.equal(id,networkId);return action({wire:new Uint8Array(wire),credential,binding},lifecycle.current());}};
 const sdk={restorePQWalletKeyHandle:async(bytes,key,expected)=>{assert.deepEqual(bytes,wire);assert.equal(key,credential);assert.equal(expected,binding);restores++;return handle;},readPQWalletKeyPublic:()=>binding,assertPQPublicBindingMatches:(a,b)=>assert.equal(a,b),destroyPQWalletKeyHandle:h=>{assert.equal(h,handle);retires++;return true;}};
 const files={write:async(file,bytes,guard)=>{guard.assert();assert.equal(file,'TEST-normal-dialog-path');assert.deepEqual(bytes,wire);exports++;},read:async()=>{reads++;return new Uint8Array(wire);}};
 const choices={export:async()=> 'TEST-normal-dialog-path',verify:async()=> 'TEST-normal-dialog-path'};
 const actions=createPQBackupActions({lifecycle,vault,sdk,networkId,files,chooseExportFile:()=>choices.export(),chooseVerifyFile:()=>choices.verify()});
 return {actions,lifecycle,sdk,files,choices,counts:()=>({exports,reads,restores,retires}),credential};
}
test('PQ backup normal export verifies exact original and retires imported keys before revealing separate credential',async()=>{
 const f=await fixture(),value=await f.actions.export();assert.equal(value.saved,true);assert.equal(value.verified,true);assert.equal(value.credential,f.credential);assert.equal(value.walletChanged,false);
 assert.deepEqual(f.counts(),{exports:1,reads:1,restores:1,retires:1});assert.equal('wire' in value,false);
});
test('PQ normal verify does not write or sign; cancelled dialog does not read private backup',async()=>{
 const f=await fixture();f.choices.export=async()=>null;assert.equal((await f.actions.export()).saved,false);assert.deepEqual(f.counts(),{exports:0,reads:0,restores:0,retires:0});
 assert.equal((await f.actions.verify()).verified,true);assert.deepEqual(f.counts(),{exports:0,reads:1,restores:1,retires:1});
});
test('PQ export failure or a late lock never reveals credential or automatically writes again',async()=>{
 const f=await fixture();f.files.write=async()=>{f.lifecycle.lock();throw false;};
 await assert.rejects(f.actions.export());assert.equal(f.counts().restores,0);
 assert.equal(f.actions.selectOriginalOutcome(value=>value.firstCause),false);
});
test('PQ key retirement failure prevents successful backup confirmation',async()=>{
 const f=await fixture();f.sdk.destroyPQWalletKeyHandle=()=>false;await assert.rejects(f.actions.export());
 assert.equal(f.counts().exports,1);assert.equal(f.counts().restores,1);
 await assert.rejects(f.actions.verify());assert.equal(f.counts().restores,1);
});
test('PQ late restored handle after lock is retired once and no credential is returned',async()=>{
 const f=await fixture(),restore=f.sdk.restorePQWalletKeyHandle;f.sdk.restorePQWalletKeyHandle=async(...args)=>{const handle=await restore(...args);f.lifecycle.lock();return handle;};
 await assert.rejects(f.actions.export());assert.equal(f.counts().retires,1);assert.equal(f.actions.status().firstCausePresent,true);
});
test('PQ changed backup bytes refuse before any private key restoration',async()=>{
 const f=await fixture();f.files.read=async()=>new Uint8Array([1,2,4]);await assert.rejects(f.actions.verify());assert.equal(f.counts().restores,0);
});
test('PQ exact-file verification refuses lossy UTF-8 equivalence before restoring keys',async t=>{
 const fs=await import('node:fs/promises'),path=await import('node:path'),{tmpdir}=await import('node:os'),{PQBackupFile}=await import('../src/pq-backup-file.mjs'),{createPQBackupActions}=await load();
 const directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-pq-exact-file-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));const file=path.join(directory,'PUBLIC-backup');await fs.writeFile(file,Uint8Array.of(0xff),{mode:0o600});
 const lifecycle=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>{},inProcess:true},focused:()=>true,schedule:()=>null,unschedule:()=>{}});lifecycle.setAccount(account);await lifecycle.unlock();
 const binding={owner:account,chainId:networkId};let restores=0;const vault={readPQProposalBinding:async()=>binding,withPQBackup:async(_id,action)=>action({wire:Uint8Array.of(0xef,0xbf,0xbd),credential:'PUBLIC-only',binding},lifecycle.current())};
 const sdk={assertPQPublicBindingMatches:(a,b)=>assert.equal(a,b),restorePQWalletKeyHandle:async()=>{restores++;return {};}};
 const actions=createPQBackupActions({lifecycle,vault,sdk,networkId,files:new PQBackupFile(),chooseExportFile:async()=>null,chooseVerifyFile:async()=>file});
 await assert.rejects(actions.verify(),{code:'PQ_BACKUP_FILE_UNVERIFIED'});assert.equal(restores,0);assert.deepEqual(new Uint8Array(await fs.readFile(file)),Uint8Array.of(0xff));
});
test('PQ backup exact file still restores real SDK test keys in a fresh process',async t=>{
 const fs=await import('node:fs/promises'),path=await import('node:path'),{tmpdir}=await import('node:os'),{spawnSync}=await import('node:child_process'),{fileURLToPath}=await import('node:url');
 const keySDK=await import('../../../packages/wallet-auth/src/pq-wallet-key-backup.js'),backupSDK=await import('../../../packages/wallet-auth/src/pq-wallet-backup.js'),contractSDK=await import('../../../packages/wallet-auth/src/pq-wallet-contract.js');
 const {PQBackupFile}=await import('../src/pq-backup-file.mjs'),{createPQBackupActions}=await load(),directory=await fs.mkdtemp(path.join(tmpdir(),'ynx-pq-real-backup-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const file=path.join(directory,'PUBLIC-backup'),handle=await keySDK.createPQWalletKeyHandle({chainId:networkId,owner:account}),credential=backupSDK.createPQRecoveryCredential();let wire;
 try{
  const binding=keySDK.readPQWalletKeyPublic(handle);wire=await keySDK.exportPQWalletBackup(handle,credential);
  const lifecycle=new DesktopKeyLifecycle({authorizer:{available:()=>true,authenticate:async()=>{},inProcess:true},focused:()=>true,schedule:()=>null,unschedule:()=>{}});lifecycle.setAccount(account);await lifecycle.unlock();
  const vault={readPQProposalBinding:async()=>binding,withPQBackup:async(_id,action)=>action({wire,credential,binding},lifecycle.current())};
  const actions=createPQBackupActions({lifecycle,vault,sdk:{...keySDK,...contractSDK},networkId,files:new PQBackupFile(),chooseExportFile:async()=>file,chooseVerifyFile:async()=>file});
  const exported=await actions.export();assert.equal(exported.verified,true);assert.equal(exported.walletChanged,false);assert.equal(exported.signed,false);assert.equal(exported.broadcast,false);
  const child=spawnSync(process.execPath,[fileURLToPath(new URL('./pq-portable-backup-worker.mjs',import.meta.url))],{input:JSON.stringify({filePath:file,credential,expectedBinding:binding}),encoding:'utf8',timeout:15000,maxBuffer:16384});
  assert.equal(child.error,undefined);assert.equal(child.status,0);const restored=JSON.parse(child.stdout);assert.notEqual(restored.pid,process.pid);assert.deepEqual(restored.binding,binding);assert.equal(restored.walletAdopted,false);assert.equal(restored.signed,false);assert.equal(restored.broadcast,false);
 }finally{wire?.fill(0);assert.equal(keySDK.destroyPQWalletKeyHandle(handle),true);}
});
test('PQ backup normal main/preload wiring never accepts a renderer path, binding or credential',async()=>{
 const {readFile}=await import('node:fs/promises');
 const main=await readFile(new URL('../src/main.mjs',import.meta.url),'utf8'),preload=await readFile(new URL('../src/preload.cjs',import.meta.url),'utf8');
 for(const action of ['export','verify']){assert.ok(main.includes(`handleWalletIPC('wallet:pq-backup-${action}',()=>safeIPC(`));assert.ok(preload.includes(`()=>ipcRenderer.invoke('wallet:pq-backup-${action}')`));}
 assert.equal(preload.includes('withPQBackup'),false);assert.ok(main.includes('pqBackupActions=createPQBackupActions('));
 assert.equal(preload.includes('selectOriginalOutcome'),false);
});
test('PQ backup credential cannot cross a changed account after the lifecycle has delivered its result',async()=>{
 const f=await fixture(),run=f.lifecycle.run.bind(f.lifecycle);
 f.lifecycle.run=async action=>{const value=await run(action);f.lifecycle.setAccount('0x'+'4'.repeat(40));return value;};
 await assert.rejects(f.actions.export());assert.equal(f.actions.status().lastFileVerified,true);assert.equal(f.counts().retires,1);
});
