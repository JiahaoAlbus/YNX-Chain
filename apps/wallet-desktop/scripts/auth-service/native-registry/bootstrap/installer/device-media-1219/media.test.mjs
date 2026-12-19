// These comparisons consume the reviewed public medium only. All negative
// cases modify in-memory copies. No binary, credentials or claims are made.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pins,run,baseInputs,delta,projection} from './media.mjs';

const [parent,addendum,expanded]=process.argv.slice(2);
const h=b=>createHash('sha256').update(b).digest('hex');
assert.ok(parent&&addendum,'supply the complete Final medium and Device delta');
const base=baseInputs(parent);
const actual=delta(addendum);
test('exact overlay reconstructs Device release, sharing the inert Final parent with no role substitution',()=>{
  const release=projection(base,actual);
  assert.equal(release.length,10435);
  assert.equal(h(JSON.stringify(release)),pins.device);
  const old=new Map(base.map(([p,,sha])=>[p,sha]));
  assert.equal(release.filter(([p,,sha])=>old.get(p)===sha).length,10429);
  assert.equal(release.filter(([p])=>!old.has(p)).length,2);
  assert.equal(actual.size,11);
  assert.ok(![...actual.keys()].some(name=>/custodian-|mac-keychain|launch\.sha256|selection\.json|FIRST-USE|\.sealed|gateway\.json|\/root\/|node$/.test(name)));
});
test('foreign graph, reordered entries and altered parent leaves cannot produce the reviewed release',()=>{
  const rows=base.map(r=>r.slice());
  [rows[0],rows[1]]=[rows[1],rows[0]];
  assert.throws(()=>projection(rows,actual),/MEDIA_FINAL_RELEASE/);
  rows[1][2]=pins.deviceHost;
  assert.throws(()=>projection(rows.slice(1),actual),/MEDIA_FINAL_RELEASE/);
  assert.throws(()=>projection([...base,base[0]],actual),/MEDIA_FINAL_RELEASE/);
  const changed=base.map(r=>r.slice());
  changed[7][1]++;
  assert.throws(()=>projection(changed,actual),/MEDIA_FINAL_RELEASE/);
});
test('each damaged or absent delta leaf is rejected before restoration',()=>{
  for(const [name,bytes] of actual){
    const edited=new Map(actual),data=Buffer.from(bytes);
    data[data.length-1]^=1;
    edited.set(name,data);
    assert.throws(()=>projection(base,edited),/MEDIA_DELTA|MEDIA_SPLIT_RECEIPT/);
    edited.delete(name);
    assert.throws(()=>projection(base,edited),/MEDIA_DELTA|MEDIA_SPLIT_RECEIPT/);
  }
});
test('no legacy host, swapped role, unreviewed executable or activation material is accepted',()=>{
  const edited=new Map(actual);
  edited.set('device/host.mjs',readFileSync(join(parent,'base/host.mjs')));
  assert.throws(()=>projection(base,edited),/MEDIA_DELTA/);
  const reversed=new Map(actual);
  reversed.set('device/profile.c',actual.get('device/current.c'));
  reversed.set('device/current.c',actual.get('device/profile.c'));
  assert.throws(()=>projection(base,reversed),/MEDIA_DELTA/);
  for(const key of ['custodian-profile','device/mac-keychain','device/selection.json','device/launch.sha256',
    'device/approved.json','device/gateway.json','FIRST-USE','device/root.c','device/../host.mjs']){
    const extra=new Map(actual);extra.set(key,Buffer.of(0));
    assert.throws(()=>projection(base,extra),/MEDIA_DELTA/);
  }
});
test('CLI result never authorizes or installs the programs',async()=>{
  const result=await run(['verify',parent,addendum]);
  assert.equal(result.mediaSHA256,pins.supplement);
  assert.equal(result.deviceBrokerBinaries,0);
  assert.equal(result.expanded,false);
  for(const field of ['authorized','admitted','permissionToLaunch','installed','issued','activated','retryAllowed'])
    assert.equal(result[field],false);
  await assert.rejects(run(['install',parent,addendum]),/MEDIA_USAGE/);
});
if(expanded)test('restored release checked in its own right including both original C sources',()=>{
  const read=delta(expanded,true,base);
  assert.deepEqual(read,actual);
});
