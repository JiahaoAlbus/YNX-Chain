import test from 'node:test';
import assert from 'node:assert/strict';
import {diagnoseInventoryReadback as diagnose} from './deployment-readback-diagnostics.mjs';

function report(){
 return {scope:'PUBLIC isolated OCI only',requestId:'req_public_inventory_v2_001',
  artifactSHA256:'a05b61ff555c796adb284b69450e8360920418b511e5bb86fded7c1a4b2b18eb',
  deploymentId:'1'.repeat(64),inputsSHA256:'2'.repeat(64),
  reads:['entry','runtime','status','logs','runtime'].map(Route=>({Route,Status:503,
   Code:Route==='entry'?'IDE_RUNTIME_AUTHORITY_UNAVAILABLE':'IDE_DEPLOYMENT_FINITE_GET_SOURCE_UNAVAILABLE'}))};
}
test('project authority, finite read ownership and local placement are independent',()=>{
 const r=report();
 const meta={scope:'metadata-only',stage:'service-directory',status:'missing',
  configured:false,directory:'/private/etc/ynx-developer/adapters'};
 const observed=diagnose(r,meta);
 assert.deepEqual(observed.reads.map(row=>row.dependency.kind),['runtime-authority',...Array(4).fill('finite-get-owner')]);
 assert.equal(observed.localIDE.stage,'service-directory');
 assert.equal(observed.localIDE.status,'missing');
 assert.deepEqual(diagnose(r).reads,observed.reads);
 assert.equal(diagnose(r).localIDE.status,'unobserved');
 assert.equal(observed.outcome,'UNKNOWN');
});
test('ignore unrelated errors and private metadata, never infer activation',()=>{
 const r=report();
 r.reads[0].Code='private message';
 r.reads[1].Status=404;
 r.reads[2].Code='IDE_RUNTIME_AUTHORITY_UNAVAILABLE';
 const d=diagnose(r,{scope:'metadata-only',directory:'private path'});
 assert.ok(d.reads.slice(0,3).every(row=>row.dependency===null));
 assert.ok(!JSON.stringify(d).includes('private'));
 for(const row of r.reads)row.Status=200;
 assert.equal(diagnose(r).outcome,'UNKNOWN');
});
test('refuse unrelated artifacts and incomplete or reordered observations',()=>{
 assert.throws(()=>diagnose({...report(),artifactSHA256:'0'.repeat(64)}));
 const r=report();r.reads.reverse();assert.throws(()=>diagnose(r));
 r.reads.pop();assert.throws(()=>diagnose(r));
});
test('preserve the original operation and distinguish the first missing protected path component',()=>{
 const r=report();
 for(const [stage,code] of [
  ['service-directory','IDE_CORE_SERVICE_DIRECTORY_MISSING'],
  ['adapter-directory','IDE_CORE_ADAPTER_DIRECTORY_MISSING'],
  ['module','IDE_CORE_ADAPTER_MODULE_MISSING']]){
  const observation=diagnose(r,{scope:'metadata-only',stage,status:'missing',
    directory:'/private/etc/ynx-developer/adapters',configured:stage==='module'});
  assert.equal(observation.localIDE.code,code);
  assert.equal(observation.requestId,r.requestId);
  assert.equal(observation.outcome,'UNKNOWN');
  assert.equal(observation.reads[0].dependency.code,'IDE_RUNTIME_AUTHORITY_UNAVAILABLE');
  for(const row of observation.reads.slice(1))
   assert.equal(row.dependency.code,'IDE_DEPLOYMENT_FINITE_GET_SOURCE_UNAVAILABLE');
 }
 assert.equal(diagnose(r).localIDE.code,'IDE_CORE_PLACEMENT_UNOBSERVED');
});
