import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {FilePermissionStore} from "../src/desktop-permission-store.mjs";
import {DesktopWalletAuthority,APPROVAL_TTL_MS} from "../src/desktop-wallet-authority.mjs";
import {PermissionEpoch,bindPermissionGuard} from "../src/permission-lease.mjs";
const account="0x"+"11".repeat(20),origin="https://independent-permission.invalid",time="2026-10-04T00:00:00.000Z";
const denied=error=>error?.data?.code==="ACCOUNT_PERMISSION_REVOKED";
async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(tmpdir(),"wallet-permission-epoch-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,"permissions.json"),store=new FilePermissionStore(file);
  await store.grantAccount(origin,account,time);return {file,store};
}
for(const revoke of ["authority","provider","second-instance","all"]) test(`real held permission FD cannot enter key access after ${revoke} revocation`,async t=>{
  const f=await fixture(t),entered=Promise.withResolvers(),release=Promise.withResolvers();let hold=false,paused=false,keyCalls=0;
  const io={...fs,open:async(...args)=>{const h=await fs.open(...args);return {
    stat:()=>h.stat(),writeFile:(...a)=>h.writeFile(...a),sync:()=>h.sync(),close:()=>h.close(),
    read:async o=>{if(hold&&!paused){paused=true;entered.resolve();await release.promise;}return h.read(o);}
  };}};
  const vault={status:async()=>({initialized:true,account}),withSecret:async()=>{keyCalls++;throw Error("KEY_ACCESS_SENTINEL");}};
  const authority=new DesktopWalletAuthority({vault,permissions:new FilePermissionStore(f.file,{io})});
  const review=await authority.request({origin,method:"personal_sign",params:["0x01",account]});
  hold=true;const pending=authority.approve(review.request.id).catch(error=>error);await entered.promise;
  if(revoke==="authority")await authority.revokeOrigin(origin);
  else if(revoke==="provider")await authority.request({origin,method:"wallet_revokePermissions",params:[{eth_accounts:{}}]});
  else if(revoke==="all")await f.store.revokeAll();
  else await f.store.revoke(origin);
  assert.equal(await f.store.hasAccount(origin,account),false);
  release.resolve();assert.ok(denied(await pending));assert.equal(keyCalls,0);
});
test("revoke and explicit regrant cannot resurrect a consumed old review",async t=>{
  const f=await fixture(t);let keyCalls=0;
  const authority=new DesktopWalletAuthority({vault:{status:async()=>({initialized:true,account}),withSecret:async()=>{keyCalls++;}},permissions:f.store});
  const old=await authority.request({origin,method:"personal_sign",params:["0x01",account]});
  await new FilePermissionStore(f.file).revoke(origin);await f.store.grantAccount(origin,account,time);
  await assert.rejects(authority.approve(old.request.id),denied);assert.equal(keyCalls,0);
  assert.equal(await f.store.hasAccount(origin,account),true);
  assert.equal((await authority.request({origin,method:"personal_sign",params:["0x01",account]})).status,"approval-required");
});
test("revocation during the actual vault callback prevents signing even if a vault awaited after entry",async t=>{
  const f=await fixture(t),entered=Promise.withResolvers(),release=Promise.withResolvers();let signCalls=0;
  const vault={status:async()=>({initialized:true,account}),withSecret:async(action,lease)=>{entered.resolve();await release.promise;lease.assert();signCalls++;return action("not-a-key",{account});}};
  const authority=new DesktopWalletAuthority({vault,permissions:f.store});
  const review=await authority.request({origin,method:"personal_sign",params:["0x01",account]});
  const pending=authority.approve(review.request.id).catch(error=>error);await entered.promise;
  await f.store.revoke(origin);release.resolve();assert.ok(denied(await pending));assert.equal(signCalls,0);
});
test("queued old connect approval cannot grant permission after revocation",async t=>{
  const f=await fixture(t),lease=f.store.authorizationLease(origin);
  await f.store.revoke(origin);await assert.rejects(f.store.grantAccount(origin,account,time,lease),denied);
  assert.equal(await f.store.hasAccount(origin,account),false);
});
test("failed revocation invalidates old leases without erasing existing records",async t=>{
  const f=await fixture(t),lease=f.store.authorizationLease(origin),bytes=await fs.readFile(f.file);
  const store=new FilePermissionStore(f.file,{io:{...fs,open:async()=>{throw Error("read failed");}}});
  await assert.rejects(store.revoke(origin));assert.throws(()=>lease.assert(),denied);
  assert.deepEqual(await fs.readFile(f.file),bytes);
});
test("composed guard blocks late signing steps and outward effects, retaining original effect lifecycle",async()=>{
  const epoch=new PermissionEpoch(),permission=epoch.lease(origin),entered=Promise.withResolvers(),release=Promise.withResolvers();let submits=0;
  const original={account,step:async action=>action(),submit:async action=>{submits++;return action();}};
  const guard=bindPermissionGuard(original,permission);
  const pending=guard.step(async()=>{entered.resolve();await release.promise;return "old result";}).catch(error=>error);
  await entered.promise;await epoch.revoke(origin,async()=>{});release.resolve();assert.ok(denied(await pending));
  assert.throws(()=>guard.submit(()=>"never delivered"),denied);assert.equal(submits,0);
});
test("unrelated origin remains usable after revocation and process epochs do not alter serialized schema",async t=>{
  const f=await fixture(t),other="https://other.invalid";
  await f.store.grantAccount(other,account,time);const lease=f.store.authorizationLease(other);
  await f.store.revoke(origin);lease.assert();assert.equal(await f.store.hasAccount(other,account),true);
  assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(f.file,"utf8"))).sort(),["origins","schemaVersion"]);
});
for(const stop of ["transport-expire","cancel-all","review-deadline"])test(`taken review remains cancellable at key callback by ${stop}`,async t=>{
  const f=await fixture(t),entered=Promise.withResolvers(),release=Promise.withResolvers();let now=Date.parse(time),signCalls=0;
  const vault={status:async()=>({initialized:true,account}),withSecret:async(action,lease)=>{entered.resolve();await release.promise;lease.assert();signCalls++;return action("not-a-key",{account});}};
  const authority=new DesktopWalletAuthority({vault,permissions:f.store,clock:()=>new Date(now)});
  const review=await authority.request({origin,method:"personal_sign",params:["0x01",account]});
  const pending=authority.approve(review.request.id).catch(error=>error);await entered.promise;
  if(stop==="transport-expire"){assert.equal(authority.expire(review.request.id),true);assert.equal(authority.expire(review.request.id),false);}
  else if(stop==="cancel-all")authority.cancelAll();else now+=APPROVAL_TTL_MS;
  release.resolve();const result=await pending;assert.equal(result?.data?.code,stop==="review-deadline"?"REQUEST_EXPIRED":"UNKNOWN_OR_EXPIRED_REQUEST");
  assert.equal(signCalls,0);assert.equal(await f.store.hasAccount(origin,account),true);
});
test('failed durable revoke fences fresh authorization and cancels the original review',async t=>{
 const f=await fixture(t),bytes=await fs.readFile(f.file);let writes=0;
 const io={...fs,async open(file,flags,...rest){if(flags==='wx'){writes++;throw Error('PUBLIC revoke write failed');}return fs.open(file,flags,...rest);}};
 const store=new FilePermissionStore(f.file,{io}),authority=new DesktopWalletAuthority({vault:{status:async()=>({initialized:true,account})},permissions:store});
 const old=await authority.request({origin,method:'personal_sign',params:['0x01',account]});await assert.rejects(()=>authority.revokeOrigin(origin));
 assert.throws(()=>f.store.authorizationLease(origin),denied);await assert.rejects(()=>f.store.hasAccount(origin,account),denied);
 assert.equal(authority.pendingRequests().some(x=>x.id===old.request.id),false);assert.deepEqual(await fs.readFile(f.file),bytes);assert.equal(writes,1);
});
test('failed origin revoke preserves first error, refuses retry/regrant, and leaves another origin usable',async t=>{
 const f=await fixture(t),other='https://other-origin.invalid';await f.store.grantAccount(other,account,time);
 let writes=0;const io={...fs,async open(file,flags,...rest){if(flags==='wx'){writes++;throw Error('PUBLIC first write failure');}return fs.open(file,flags,...rest);}};
 const failing=new FilePermissionStore(f.file,{io});let original;try{await failing.revoke(origin);assert.fail('expected rejection');}catch(error){original=error;}
 assert.throws(()=>f.store.authorizationLease(origin),denied);await assert.rejects(()=>f.store.hasAccount(origin,account),denied);
 await assert.rejects(()=>f.store.grantAccount(origin,account,time),denied);await assert.rejects(()=>failing.revoke(origin),error=>error===original);
 assert.equal(await f.store.hasAccount(other,account),true);assert.equal(writes,1);
});
test('failed revoke-all fences all new leases and automatic retry in this process',async t=>{
 const f=await fixture(t),other='https://other-all.invalid';await f.store.grantAccount(other,account,time);
 let writes=0;const io={...fs,async open(file,flags,...rest){if(flags==='wx'){writes++;throw Error('PUBLIC revoke all failure');}return fs.open(file,flags,...rest);}};
 const failing=new FilePermissionStore(f.file,{io});let first;try{await failing.revokeAll();assert.fail('expected rejection');}catch(error){first=error;}
 for(const name of [origin,other,'https://new-origin.invalid'])assert.throws(()=>f.store.authorizationLease(name),denied);
 await assert.rejects(()=>f.store.hasAccount(other,account),denied);await assert.rejects(()=>failing.revokeAll(),error=>error===first);assert.equal(writes,1);
});
test('concurrent failed revokes do not execute another write for the same original',async t=>{
 const f=await fixture(t),entered=Promise.withResolvers(),release=Promise.withResolvers();let writes=0;
 const io={...fs,async open(file,flags,...rest){if(flags==='wx'){writes++;entered.resolve();await release.promise;throw Error('PUBLIC first failure');}return fs.open(file,flags,...rest);}};
 const failing=new FilePermissionStore(f.file,{io}),first=failing.revoke(origin),second=failing.revoke(origin);await entered.promise;release.resolve();
 const outcomes=await Promise.allSettled([first,second]);assert.equal(outcomes[0].status,'rejected');assert.equal(outcomes[1].status,'rejected');assert.equal(outcomes[1].reason,outcomes[0].reason);assert.equal(writes,1);assert.throws(()=>f.store.authorizationLease(origin),denied);
});
test('uncertain origin remains fenced when the ordinary epoch cache reaches its bound',async()=>{
 const epoch=new PermissionEpoch(),cause=Error('PUBLIC original');await assert.rejects(()=>epoch.revoke(origin,async()=>{throw cause}),error=>error===cause);
 for(let i=0;i<2050;i++)epoch.lease(`https://public-${i}.invalid`);
 assert.throws(()=>epoch.lease(origin),denied);await assert.rejects(()=>epoch.revoke(origin,async()=>assert.fail('must not retry')),error=>error===cause);
});
test('failed revoke is process-local only and old durable grant remains unknown after a separate restart',async t=>{
 const f=await fixture(t),io={...fs,async open(file,flags,...rest){if(flags==='wx')throw Error('PUBLIC revoke write failure');return fs.open(file,flags,...rest);}};
 await assert.rejects(()=>new FilePermissionStore(f.file,{io}).revoke(origin));assert.throws(()=>f.store.authorizationLease(origin),denied);
 const moduleURL=new URL('../src/desktop-permission-store.mjs',import.meta.url).href;
 const source=`import {FilePermissionStore} from ${JSON.stringify(moduleURL)};const s=new FilePermissionStore(process.argv[1]);process.exit(await s.hasAccount(process.argv[2],process.argv[3])?0:2)`;
 const child=spawnSync(process.execPath,['--input-type=module','-e',source,f.file,origin,account],{encoding:'utf8'});assert.equal(child.status,0,child.stderr);
});
test('falsy first revoke failure is retained and prevents a second action',async()=>{
 const epoch=new PermissionEpoch();let actions=0,first='not-caught',second='not-caught';
 try{await epoch.revoke(origin,async()=>{actions++;throw false;});}catch(error){first=error;}
 try{await epoch.revoke(origin,async()=>{actions++;});}catch(error){second=error;}
 assert.equal(first,false);assert.equal(second,false);assert.equal(actions,1);assert.throws(()=>epoch.lease(origin),denied);
});
test('synchronous revoke failure still cancels an existing review and retains the first cause',async t=>{
 const f=await fixture(t),failure=Error('PUBLIC synchronous failure'),authority=new DesktopWalletAuthority({vault:{status:async()=>({initialized:true,account})},permissions:f.store});
 const pending=await authority.request({origin,method:'personal_sign',params:['0x01',account]});f.store.revoke=()=>{throw failure;};
 await assert.rejects(()=>authority.revokeOrigin(origin),error=>error===failure);assert.equal(authority.pendingRequests().some(r=>r.id===pending.request.id),false);
});
test('a pending origin-specific revoke does not suspend a different origin',async t=>{
 const f=await fixture(t),other='https://independent-other.invalid';await f.store.grantAccount(other,account,time);
 const entered=Promise.withResolvers(),release=Promise.withResolvers();const io={...fs,async open(file,flags,...rest){if(flags==='wx'){entered.resolve();await release.promise;}return fs.open(file,flags,...rest);}};
 const revoke=new FilePermissionStore(f.file,{io}).revoke(origin);await entered.promise;
 try{assert.throws(()=>f.store.authorizationLease(origin),denied);f.store.authorizationLease(other).assert();assert.equal(await f.store.hasAccount(other,account),true);}finally{release.resolve();await revoke;}
});
test('a pending account-wide revoke blocks all origins until its durable action settles',async t=>{
 const f=await fixture(t),other='https://global-pending-other.invalid';await f.store.grantAccount(other,account,time);
 const entered=Promise.withResolvers(),release=Promise.withResolvers(),io={...fs,async open(file,flags,...rest){if(flags==='wx'){entered.resolve();await release.promise;}return fs.open(file,flags,...rest);}};
 const revoke=new FilePermissionStore(f.file,{io}).revokeAll();await entered.promise;
 try{for(const value of [origin,other,'https://new-pending.invalid'])assert.throws(()=>f.store.authorizationLease(value),denied);}finally{release.resolve();await revoke;}
 assert.equal(await f.store.hasAccount(origin,account),false);assert.equal(await f.store.hasAccount(other,account),false);
});
test('overlapping origin revocations isolate each other, including a failed original',async()=>{
 const epoch=new PermissionEpoch(),a='https://a-pending.invalid',b='https://b-pending.invalid',c='https://c-pending.invalid',releaseA=Promise.withResolvers(),releaseB=Promise.withResolvers(),cause=Error('PUBLIC A failure');
 const first=epoch.revoke(a,async()=>{await releaseA.promise;throw cause;}),second=epoch.revoke(b,async()=>{await releaseB.promise;});
 assert.throws(()=>epoch.lease(a),denied);assert.throws(()=>epoch.lease(b),denied);epoch.lease(c).assert();
 releaseA.resolve();await assert.rejects(first,error=>error===cause);assert.throws(()=>epoch.lease(a),denied);assert.throws(()=>epoch.lease(b),denied);epoch.lease(c).assert();
 releaseB.resolve();await second;epoch.lease(b).assert();epoch.lease(c).assert();assert.throws(()=>epoch.lease(a),denied);
});
test('origin cache capacity cannot evict an in-flight revocation',async()=>{
 const epoch=new PermissionEpoch(),release=Promise.withResolvers(),pending=epoch.revoke(origin,async()=>release.promise);
 for(let i=0;i<2047;i++)epoch.lease(`https://capacity-${i}.invalid`).assert();
 assert.throws(()=>epoch.lease('https://capacity-overflow.invalid'),denied);assert.throws(()=>epoch.lease(origin),denied);
 release.resolve();await pending;epoch.lease('https://capacity-overflow.invalid').assert();
});
test('overlapping global and origin revokes retain the remaining precise fence',async()=>{
 const epoch=new PermissionEpoch(),other='https://overlap-other.invalid',globalGate=Promise.withResolvers(),originGate=Promise.withResolvers();
 const all=epoch.revoke(null,async()=>globalGate.promise),one=epoch.revoke(origin,async()=>originGate.promise);
 assert.throws(()=>epoch.lease(origin),denied);assert.throws(()=>epoch.lease(other),denied);
 globalGate.resolve();await all;assert.throws(()=>epoch.lease(origin),denied);epoch.lease(other).assert();
 originGate.resolve();await one;epoch.lease(origin).assert();epoch.lease(other).assert();
});
test('a failed global revoke remains global while an independent origin revoke settles',async()=>{
 const epoch=new PermissionEpoch(),other='https://failed-global-other.invalid',gate=Promise.withResolvers(),cause=Error('PUBLIC global failure');
 const one=epoch.revoke(origin,async()=>gate.promise);await assert.rejects(()=>epoch.revoke(null,async()=>{throw cause;}),error=>error===cause);
 gate.resolve();await one;for(const value of [origin,other])assert.throws(()=>epoch.lease(value),denied);
});
