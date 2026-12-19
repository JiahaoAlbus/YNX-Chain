import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FilePermissionStore} from '../src/desktop-permission-store.mjs';
import {installLocalRecordReaders} from '../src/wallet-local-records.mjs';
const account='0x'+'aa'.repeat(20), other='0x'+'bb'.repeat(20), site='https://retired.invalid';
const approved='2026-12-12T12:00:00Z';
async function scenario(t,io=fs){
  const dir=await fs.mkdtemp(join(tmpdir(),'ynx-remove-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const path=join(dir,'permissions.json'),store=new FilePermissionStore(path,{io}),peer=new FilePermissionStore(path);
  const status={account,revision:0},routes={},canceled=[];
  await store.grantAccount(site,account,approved);
  await store.grantAccount('https://other.invalid',other,approved);
  const wallet={accountStatus:()=>({initialized:true,account}),
    localPermissionSelections:async(a,guard)=>(await store.selectedGrants(a,guard)).map(({row,revoke})=>({row,remove:()=>revoke(o=>canceled.push(o))}))};
  installLocalRecordReaders({allowLocalRemoval:true,handle:(name,fn)=>routes[name]=fn,reply:fn=>fn(),
    security:{status:()=>status,assertUnlocked(){}},authority:()=>wallet,changing:()=>false});
  return {store,peer,status,canceled,path,wallet,read:async()=>(await routes['wallet:local-app-permissions'](null)).rows[0].removalId,
    remove:(...args)=>routes['wallet:remove-local-grant'](null,...args)};
}
test('one current saved address removal revokes the existing lease, persists and keeps the other site',async t=>{
  const {store,path,read,remove,canceled}=await scenario(t),lease=store.authorizationLease(site);
  const id=await read();
  await assert.rejects(remove(site));
  await assert.rejects(remove(id,other));
  assert.equal((await remove(id)).removedLocally,true);
  assert.throws(()=>lease.assert()); assert.deepEqual(canceled,[site]);
  await assert.rejects(remove(id));
  const cold=new FilePermissionStore(path);
  assert.equal(await cold.hasAccount(site,account),false);
  assert.equal(await cold.hasAccount('https://other.invalid',other),true);
});
test('superseded selection, account change, lock and identical regrant all preserve the newer grant',async t=>{
  const {status,read,remove,peer,canceled}=await scenario(t);
  const stale=await read(),previous=await read();
  await assert.rejects(remove(stale));
  status.revision++;await assert.rejects(remove(previous));
  const locked=await read();status.locked=true;await assert.rejects(remove(locked));status.locked=false;
  const initial=await read();await peer.grantAccount(site,account,approved);
  await assert.rejects(remove(initial));
  assert.deepEqual(canceled,[]);assert.equal(await peer.hasAccount(site,account),true);
});

test('a failed account read retires the previous local removal ticket without deleting either site',async t=>{
  const {wallet,read,remove,path,canceled}=await scenario(t),before=await fs.readFile(path);
  const id=await read(),accountStatus=wallet.accountStatus;
  wallet.accountStatus=async()=>{throw Error('PUBLIC_STATUS_UNAVAILABLE');};
  await assert.rejects(read(),/PUBLIC_STATUS_UNAVAILABLE/);
  wallet.accountStatus=accountStatus;
  await assert.rejects(remove(id),/STALE_PERMISSION/);
  assert.deepEqual(await fs.readFile(path),before);assert.deepEqual(canceled,[]);
  const next=await read();assert.notEqual(next,id);
  assert.equal((await remove(next)).removedLocally,true);assert.deepEqual(canceled,[site]);
});

test('a later failed account read supersedes a still pending local site selection',async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  // Vault status reads are ordered. The site file read after the first
  // status is asynchronous and can still be outstanding at the next one.
  let hold=false;
  const io={...fs,async open(...args){
    const handle=await fs.open(...args);
    if(hold){hold=false;started.resolve();await release.promise;}
    return handle;
  }};
  const {wallet,read,path,canceled}=await scenario(t,io),before=await fs.readFile(path);
  hold=true;
  const first=read();await started.promise;
  wallet.accountStatus=async()=>{throw Error('PUBLIC_STATUS_UNAVAILABLE');};
  await assert.rejects(read(),/PUBLIC_STATUS_UNAVAILABLE/);
  release.resolve();await assert.rejects(first,/STALE_LIST/);
  assert.deepEqual(await fs.readFile(path),before);assert.deepEqual(canceled,[]);
});

test('the latest list retires the old ticket while account status is still pending',async t=>{
  const {wallet,read,remove,canceled}=await scenario(t),status=wallet.accountStatus;
  const old=await read(),delayed=Promise.withResolvers();
  wallet.accountStatus=()=>delayed.promise;
  const refresh=read();
  await assert.rejects(remove(old),/STALE_PERMISSION/);
  assert.deepEqual(canceled,[]);
  delayed.resolve(status());
  const current=await refresh;
  assert.equal((await remove(current)).removedLocally,true);assert.deepEqual(canceled,[site]);
});

test('controlled out-of-order account replies cannot replace a newer local site list',async t=>{
  const {wallet,read,remove,path,canceled}=await scenario(t),status=wallet.accountStatus;
  const delayed=Promise.withResolvers();
  wallet.accountStatus=()=>delayed.promise;
  const first=read();wallet.accountStatus=status;
  const latest=await read();delayed.resolve(status());
  await assert.rejects(first,/STALE_LIST/);
  assert.equal((await remove(latest)).removedLocally,true);
  assert.deepEqual(canceled,[site]);assert.equal(await new FilePermissionStore(path).hasAccount('https://other.invalid',other),true);
});

test('a delayed list for A cannot consume the new A ticket after switching to B and back',async t=>{
  const {wallet,status,read,remove,canceled}=await scenario(t),select=wallet.localPermissionSelections;
  wallet.accountStatus=()=>({initialized:true,account:status.account});
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  wallet.localPermissionSelections=async(...args)=>{
    const entries=await select(...args);started.resolve();await release.promise;return entries;
  };
  const first=read();await started.promise;
  wallet.localPermissionSelections=select;
  status.account=other;status.revision++;const b=await read();
  status.account=account;status.revision++;const a=await read();
  release.resolve();await assert.rejects(first);
  await assert.rejects(remove(b),/STALE_PERMISSION/);
  assert.equal((await remove(a)).removedLocally,true);
  assert.deepEqual(canceled,[site]);await assert.rejects(remove(a),/STALE_PERMISSION/);
});

test('a failed refresh during an accepted removal cannot cancel or replay the original local write',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  let hold=false,attempts=0;
  const io={...fs,async open(file,flags,...args){
    if(hold&&flags==='wx'){attempts++;entered.resolve();await release.promise;}
    return fs.open(file,flags,...args);
  }};
  const {wallet,read,remove,canceled,path}=await scenario(t,io),id=await read();
  hold=true;
  const original=remove(id);await entered.promise;
  wallet.accountStatus=async()=>{throw Error('PUBLIC_STATUS_UNAVAILABLE');};
  await assert.rejects(read(),/PUBLIC_STATUS_UNAVAILABLE/);
  await assert.rejects(remove(id),/STALE_PERMISSION/);
  release.resolve();
  assert.deepEqual(await original,{account,removalId:id,removedLocally:true});
  assert.equal(attempts,1);assert.deepEqual(canceled,[site]);
  const cold=new FilePermissionStore(path);
  assert.equal(await cold.hasAccount(site,account),false);
  assert.equal(await cold.hasAccount('https://other.invalid',other),true);
});
