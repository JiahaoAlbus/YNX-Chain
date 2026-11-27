import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const require=createRequire(import.meta.url);
const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store');
const sha=value=>createHash('sha256').update(value).digest('hex');

test('original 862ce0 and current project launchers exclude mixed-version writers and retain drafts after orderly exit', {skip:process.platform!=='darwin'}, async()=>{
 const root=await realpath(await mkdtemp('/private/tmp/ynx-upgrade-interop-')),workspace=join(root,'workspace'),profile=join(root,'profile');
 await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});
 const legacyStore=fileURLToPath(new URL('./fixtures/legacy-862ce0/draft-store.cjs',import.meta.url));
 const legacyLock=fileURLToPath(new URL('./fixtures/legacy-862ce0/local-workbench-lock.c',import.meta.url));
 assert.equal(sha(await readFile(legacyStore)),'18e1552dd197ff1612d8d4be67aea3586b43aebb4952ad6c6d90cd44671fcd04');
 assert.equal(sha(await readFile(legacyLock)),'c4d0ecf6f42e840bbb1e680d7940b9fea2f3437305f55a64e699cf297edeb511');
 const currentLock=fileURLToPath(new URL('../../../desktop/macos/local-workbench-lock.c',import.meta.url));
 const draftHelper=fileURLToPath(new URL('../../ynx-workbench/native/process-tree.c',import.meta.url));
 const oldBin=join(root,'old-lock'),newBin=join(root,'new-lock'),draftBin=join(root,'draft-helper');
 for(const [source,output] of [[legacyLock,oldBin],[currentLock,newBin],[draftHelper,draftBin]]){
  const result=spawnSync('/Library/Developer/CommandLineTools/usr/bin/clang',['-std=c17','-Wall','-Wextra','-Werror','-isysroot','/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk',source,'-o',output],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);
 }
 const node=await realpath(process.execPath),currentStore=fileURLToPath(new URL('../../ynx-workbench/lib/draft-store.js',import.meta.url)),lease=fileURLToPath(new URL('../../ynx-workbench/lib/draft-process-lease.js',import.meta.url));
 const oldCode=`const {DraftRecoveryStore}=require(process.argv[1]);const [workspace,profile]=process.argv.slice(2);new DraftRecoveryStore({workspace,profile}).upsert({uri:'untitled:old',text:'old draft',baseHash:null}).then(()=>{process.send('saved');process.once('message',()=>process.disconnect())},e=>{console.error(e);process.exit(1)});`;
 const old=spawn(oldBin,[profile,node,'-e',oldCode,legacyStore,workspace,profile],{stdio:['ignore','ignore','pipe','ipc']});
 let stderr='';old.stderr.on('data',chunk=>stderr+=chunk);const oldExit=new Promise(resolve=>old.once('exit',resolve));
 try{
  const saved=await Promise.race([new Promise((resolve,reject)=>{old.once('message',resolve);old.once('error',reject);}),oldExit.then(code=>{throw Error('Legacy backend exited: '+code+' '+stderr);})]);assert.equal(saved,'saved');
  const refused=spawnSync(newBin,[profile,node,'-e','process.exit(0)'],{encoding:'utf8'});assert.equal(refused.status,73);assert.match(refused.stderr,/already open/);
  old.send('close');assert.equal(await oldExit,0);
  const newCode=`const {DraftRecoveryStore}=require(process.argv[1]),{withDraftProcessLease}=require(process.argv[2]);const [workspace,profile,helper]=process.argv.slice(3);new DraftRecoveryStore({workspace,profile,processLease:(d,t)=>withDraftProcessLease(d,t,helper)}).upsert({uri:'untitled:new',text:'new draft',baseHash:null}).then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});`;
  const next=spawnSync(newBin,[profile,node,'-e',newCode,currentStore,lease,workspace,profile,draftBin],{encoding:'utf8'});assert.equal(next.status,0,next.stderr);
  const state=await new DraftRecoveryStore({workspace,profile}).list();assert.equal(state.status,'ready');assert.deepEqual(state.entries.map(entry=>entry.text).sort(),['new draft','old draft']);
  const crashCode=`const fs=require('node:fs/promises'),open=fs.open;fs.open=async(...args)=>{const f=await open(...args);if(String(args[0]).includes('/.pending-')){const sync=f.sync.bind(f);f.sync=async()=>{await sync();process.send('pending');await new Promise(()=>{});}}return f;};const {DraftRecoveryStore}=require(process.argv[1]),[workspace,profile]=process.argv.slice(2);new DraftRecoveryStore({workspace,profile}).upsert({uri:'untitled:interrupted',text:'interrupted old draft',baseHash:null}).catch(e=>{console.error(e);process.exit(1)});`;
  const interrupted=spawn(oldBin,[profile,node,'-e',crashCode,legacyStore,workspace,profile],{stdio:['ignore','ignore','pipe','ipc']});
  const interruptedExit=new Promise(resolve=>interrupted.once('exit',resolve));
  try{const signal=await Promise.race([new Promise((resolve,reject)=>{interrupted.once('message',resolve);interrupted.once('error',reject);}),interruptedExit.then(code=>{throw Error('Legacy interrupted before checkpoint: '+code);})]);assert.equal(signal,'pending');interrupted.kill('SIGKILL');await interruptedExit;}
  finally{if(interrupted.exitCode===null&&interrupted.signalCode===null){interrupted.kill('SIGKILL');await interruptedExit;}}
  const dir=join(profile,'ynx-draft-recovery-v1'),pending=(await readdir(dir)).filter(name=>name.startsWith('.pending-'));assert.equal(pending.length,1);
  const pendingPath=join(dir,pending[0]),original=await readFile(pendingPath);
  const rejected=spawnSync(newBin,[profile,node,'-e',newCode,currentStore,lease,workspace,profile,draftBin],{encoding:'utf8'});assert.equal(rejected.status,1);assert.match(rejected.stderr,/Damaged backups/);
  assert.deepEqual(await readFile(pendingPath),original);const after=await new DraftRecoveryStore({workspace,profile}).list();assert.equal(after.status,'read-only');assert.ok(after.entries.some(entry=>entry.text==='interrupted old draft'));
 }finally{if(old.exitCode===null&&old.signalCode===null){old.kill('SIGKILL');await oldExit;}}
});
