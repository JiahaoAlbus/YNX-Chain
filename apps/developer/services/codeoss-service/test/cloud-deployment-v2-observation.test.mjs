import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createCloudDeploymentV2Caller} from '../src/cloud-deployment-v2-caller.mjs';

async function fixture(t){
 const root=process.env.YNX_ORIGINAL_CLOUD_ROOT;assert.ok(root,'Matching original Cloud client and published protocol required');
 const {YNXCloudClient}=await import(pathToFileURL(join(root,'sdk/index.js')));
 const {CloudDeploymentV2Client}=await import(pathToFileURL(join(root,'client/deployment-v2-client.mjs')));
 const vector=JSON.parse(await readFile(join(root,'client/node_modules/@ynx-chain/open-protocol/test/fixtures/deployment-v2-manifest.json')));
 const dir=await mkdtemp(join(tmpdir(),'ynx-original-observation-')),file=join(dir,'original.sqlite'),dbs=[];
 t.after(async()=>{for(const d of dbs)try{d.close();}catch{}await rm(dir,{recursive:true,force:true});});
 const id='req_PUBLIC_original_observation_1',calls=[],state={owner:'PUBLIC_test_owner',hold:null,mutate:null,status:200};
 let selection;
 const client=new CloudDeploymentV2Client(new YNXCloudClient({product:'cloud',endpoint:'https://public-fixture.invalid/api/v1',getDeploymentRequestHeaders:async()=>({'x-ynx-product-session-proof-v5':'PUBLIC_NOT_AUTHORITY'}),fetch:async(url,options)=>{
  const path=new URL(url).pathname;calls.push({path,method:options.method??'GET'});assert.equal(options.method??'GET','GET');
  if(state.hold){const h=state.hold;state.hold=null;h.enter();await h.wait;}
  if(state.status!==200)return Response.json({error:'PUBLIC revoked'},{status:state.status});
  if(path.endsWith('/logs'))return Response.json({requestId:id,runtimeLogSource:'original-resource',runtimeLogs:'PUBLIC actual client log',operationLogs:[]});
  if(path.endsWith('/usage/records'))return Response.json({requestId:'CHANGED',samples:{}});
  const op={requestId:id,manifestVersion:'2',manifestV2:structuredClone(selection.manifest),manifestBinding:selection.manifestBinding,contentBinding:selection.contentBinding,expectedSlotRevision:'0',slotRevision:'1',rollbackTarget:'',state:'completed',exitCode:0,deploymentId:'PUBLIC_RUNTIME',resourceId:'PUBLIC_RESOURCE',catalogProjectId:'PUBLIC_PROJECT',runtimeUrl:'https://public-runtime.invalid/app'};
  state.mutate?.(op);return Response.json(op);
 }}));
 const open=()=>{const db=new DatabaseSync(file);dbs.push(db);db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');return {db,caller:createCloudDeploymentV2Caller({db,authorize:async()=>state.owner,client})};};
 const first=open();const prepared=await first.caller.prepare({},{requestId:id,manifest:vector.manifest,artifact:Buffer.from(vector.actualHex,'hex'),expectedSlotRevision:'0'});selection=prepared.selection;
 // PUBLIC controlled persisted UNKNOWN, not an actual signed/submitted effect.
 first.db.prepare("UPDATE codeoss_cloud_operations SET state='unknown'").run();
 return {id,state,calls,client,selection,open,...first,read:()=>first.db.prepare('SELECT * FROM codeoss_cloud_operations').get()};
}
test('cold same-journal original logs use only GET and never promote persisted UNKNOWN',async t=>{
 const h=await fixture(t),before=h.read();h.db.close();const cold=h.open();
 const logs=await cold.caller.observe({},{requestId:h.id,view:'logs'});
 assert.equal(logs.runtimeLogs,'PUBLIC actual client log');assert.equal(h.calls.length,2);
 assert.ok(h.calls.every(c=>c.method==='GET'));assert.equal(h.calls.at(-1).path,`/api/v1/ide/deployments/${h.id}/logs`);
 assert.deepEqual(cold.db.prepare('SELECT * FROM codeoss_cloud_operations').get(),before);
});
test('full project Ref mismatch and malformed recorded usage refuse without journal changes',async t=>{
 const h=await fixture(t),before=h.read();
 h.state.mutate=op=>{op.manifestV2.project.rev='999';};
 await assert.rejects(h.caller.observe({},{requestId:h.id,view:'logs'}));assert.equal(h.calls.length,1);
 h.state.mutate=null;await assert.rejects(h.caller.observe({},{requestId:h.id,view:'usage'}));
 assert.ok(h.calls.at(-1).path.endsWith('/usage/records'));assert.deepEqual(h.read(),before);
});
test('late observation after cancel or owner switch is never returned to caller',async t=>{
 const h=await fixture(t);
 for(const change of ['cancel','owner']){
  let enter,release;const entered=new Promise(r=>enter=r),wait=new Promise(r=>release=r);h.state.hold={enter,wait};
  const controller=new AbortController(),pending=h.caller.observe({},{requestId:h.id,view:'logs'},{signal:controller.signal});
  await entered;if(change==='cancel')controller.abort();else h.state.owner='PUBLIC_other_owner';release();await assert.rejects(pending);
  h.state.owner='PUBLIC_test_owner';assert.equal(h.read().state,'unknown');
 }
 assert.ok(h.calls.every(c=>c.method==='GET'));
});
test('stored artifact changed during read rejects the late original result',async t=>{
 const h=await fixture(t);let enter,release;const entered=new Promise(r=>enter=r),wait=new Promise(r=>release=r);h.state.hold={enter,wait};
 const pending=h.caller.observe({},{requestId:h.id,view:'logs'});await entered;
 h.db.prepare('UPDATE codeoss_cloud_operations SET artifact=?').run(Buffer.from('PUBLIC tamper'));release();
 await assert.rejects(pending,{code:'deployment_integrity'});assert.equal(h.read().state,'unknown');
});
test('invalid invoice/day and unentered or absent original operation cannot enter effect',async t=>{
 const h=await fixture(t),before=h.read();
 await assert.rejects(h.caller.observe({},{requestId:h.id,view:'native-invoice-intent',period:'2026-02-30',productId:'cloud.ide-usage',sourceOrder:'new_order'}));
 await assert.rejects(h.caller.observe({},{requestId:h.id,view:'bill',period:'2026-02-30'}));assert.equal(h.calls.length,0);assert.deepEqual(h.read(),before);
 h.db.prepare("UPDATE codeoss_cloud_operations SET state='awaiting-approval'").run();await assert.rejects(h.caller.observe({},{requestId:h.id,view:'logs'}),{code:'deployment_observation'});
 await assert.rejects(h.caller.observe({},{requestId:'req_PUBLIC_missing_operation',view:'logs'}),{code:'deployment_not_found'});assert.equal(h.calls.length,0);
});
test('original read refusal propagates and never retries submission',async t=>{
 const h=await fixture(t),before=h.read();h.state.status=403;
 await assert.rejects(h.caller.observe({},{requestId:h.id,view:'logs'}));assert.deepEqual(h.read(),before);assert.ok(h.calls.every(c=>c.method==='GET'));
});
test('current original Native transport without Source stays UNKNOWN with zero fetch POST',async t=>{
 const h=await fixture(t);h.db.prepare("UPDATE codeoss_cloud_operations SET state='awaiting-approval'").run();
 const outcome=await h.caller.submit({},{requestId:h.id,approval:Buffer.from('PUBLIC_NOT_AN_APPROVAL')});
 assert.equal(outcome.state,'unknown');assert.equal(outcome.unavailable.status,503);assert.equal(h.calls.length,0);
 const status=h.client.originalNativeTransportStatus();assert.equal(status.acquisitionEntered,true);assert.equal(status.ownerAcquired,false);assert.equal(status.SourceAdmission,false);assert.equal(status.NativeAdmission,false);
 await h.client.closeOriginalNativeTransport();
 assert.equal(h.read().state,'unknown');
});
