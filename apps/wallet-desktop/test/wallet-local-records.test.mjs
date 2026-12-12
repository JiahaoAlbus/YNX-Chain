import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FilePermissionStore} from '../src/desktop-permission-store.mjs';
import {installLocalRecordReaders} from '../src/wallet-local-records.mjs';
import {runtimeReadiness} from '../src/wallet-runtime-readiness.mjs';
import {createWalletMainNamespaceStartup} from '../src/wallet-main-namespace-startup.mjs';
import {initializeOriginalWalletMainNamespaceV1} from '../../../packages/wallet-auth/src/original-wallet-main-namespace-bootstrap.js';
const account='0x'+'aa'.repeat(20), other='0x'+'bb'.repeat(20), origin='https://example.org';
const approvedAt='2026-12-12T12:00:00Z',guard=()=>{};
test('normal absence reaches Main intact before any native load; close drains the exact failed attempt',async()=>{
 const main=createWalletMainNamespaceStartup({initialize:initializeOriginalWalletMainNamespaceV1});
 await assert.rejects(main.settle(main.start()),{code:'AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED'});
 assert.equal(runtimeReadiness(main,null,'offline').firstError,'AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED');
 await main.shutdown();main.assertSafeToClose();
});
test('diagnostics never dereference accessors or expose arbitrary exception strings',()=>{
 let touches=0;
 for(const cause of [Object.defineProperty({},'code',{get(){touches++;throw Error()}}),
  new Proxy({},{getOwnPropertyDescriptor(){touches++;throw Error()}}),{code:'REDACT',message:'REDACT',path:'REDACT'}]){
   const r=runtimeReadiness({statusDATA:()=>({startupErrorPresent:true,startupError:cause})},null,'standard');
   assert.equal(r.firstError,'WALLET_IDENTITY_STARTUP_FAILED');assert.ok(!JSON.stringify(r).includes('REDACT'));
 }
 assert.equal(touches,0);
});
test('stored account grants are read-only; revoke from a second instance during an open read invalidates stale result',async t=>{
 const dir=await fs.mkdtemp(join(tmpdir(),'permissions-view-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=join(dir,'permissions.json'),store=new FilePermissionStore(file);
 await store.grantAccount(origin,account,approvedAt);
 await store.grantAccount('https://other.example.org',other,approvedAt);
 const before=await fs.readFile(file);
 assert.deepEqual(await store.localAccountGrants(account,guard),[{origin,approvedAt}]);
 assert.deepEqual(await fs.readFile(file),before);
 const racing=new FilePermissionStore(file,{io:{...fs,open:async(...args)=>{
   const fd=await fs.open(...args);
   await store.revoke(origin);return fd;
 }}});
 await assert.rejects(racing.localAccountGrants(account,guard));
 assert.deepEqual(await store.localAccountGrants(account,guard),[]);
 await fs.unlink(file);await assert.rejects(store.localAccountGrants(account,guard));
});
test('no renderer account input, no read through lock or ABA and no write after stale account status',async()=>{
 const routes=new Map();let revision=1,locked=false,reads=0,change=false;
 const read=async(a)=>{assert.equal(a,account);reads++;revision+=2;return []};
 const wallet={accountStatus:async()=>{if(change)revision++;return {initialized:true,account}},
   transactionSender:{submissions:{intentStore:{localPaymentRecords:read}}},permissions:{localAccountGrants:read}};
 installLocalRecordReaders({handle:(name,f)=>routes.set(name,f),reply:fn=>fn(),security:{status:()=>({account,revision,locked}),assertUnlocked(){if(locked)throw Error()}},authority:()=>wallet,changing:()=>false,networkId:'00'.repeat(32)});
 assert.equal(routes.size,2);
 for(const f of routes.values()){
   await assert.rejects(f({},account));locked=true;await assert.rejects(f({}));locked=false;
   change=true;await assert.rejects(f({}));change=false;await assert.rejects(f({}));
 }
 assert.equal(reads,2);
});
