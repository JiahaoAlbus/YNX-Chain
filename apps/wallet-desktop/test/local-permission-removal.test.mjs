import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FilePermissionStore} from '../src/desktop-permission-store.mjs';
import {installLocalRecordReaders} from '../src/wallet-local-records.mjs';
const account='0x'+'aa'.repeat(20), other='0x'+'bb'.repeat(20), site='https://retired.invalid';
const approved='2026-12-12T12:00:00Z';
async function scenario(t){
  const dir=await fs.mkdtemp(join(tmpdir(),'ynx-remove-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const path=join(dir,'permissions.json'),store=new FilePermissionStore(path),peer=new FilePermissionStore(path);
  const status={account,revision:0},routes={},canceled=[];
  await store.grantAccount(site,account,approved);
  await store.grantAccount('https://other.invalid',other,approved);
  const wallet={accountStatus:()=>({initialized:true,account}),
    localPermissionSelections:async(a,guard)=>(await store.selectedGrants(a,guard)).map(({row,revoke})=>({row,remove:()=>revoke(o=>canceled.push(o))}))};
  installLocalRecordReaders({allowLocalRemoval:true,handle:(name,fn)=>routes[name]=fn,reply:fn=>fn(),
    security:{status:()=>status,assertUnlocked(){}},authority:()=>wallet,changing:()=>false});
  return {store,peer,status,canceled,path,read:async()=>(await routes['wallet:local-app-permissions'](null)).rows[0].removalId,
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
