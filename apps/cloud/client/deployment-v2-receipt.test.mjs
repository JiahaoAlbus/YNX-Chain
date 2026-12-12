import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {mkdtemp,readFile,mkdir,chmod,stat,symlink,unlink,rm,writeFile,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {YNXCloudClient} from '../sdk/index.js';
import {CloudDeploymentClient} from './deployment-client.mjs';
import {CloudDeploymentV2Client} from './deployment-v2-client.mjs';
import {openOriginalCloudDeploymentCommandSession} from './deployment-command-session.mjs';
import {submitDeploymentReceipt,reconcileDeploymentReceipt,recoverDeploymentReceipt,runDeploymentCommand} from './deployment-workflow.mjs';

test('original recovery refuses a replaced receipt before requesting proof for either deployment',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'cloud-receipt-recovery-selection-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'original.json'), endpoint='https://public.invalid/api/v1';
 const requests=[];
 const original=new YNXCloudClient({endpoint,product:'cloud',getDeploymentRequestHeaders:async request=>{
  requests.push(request.operationRequestId);
  throw Error('PUBLIC unexpected proof request');
 }});
 const client=new CloudDeploymentV2Client(original);
 const fixture=JSON.parse(await readFile(new URL('./node_modules/@ynx-chain/open-protocol/test/fixtures/deployment-v2-manifest.json',import.meta.url),'utf8'));
 const select=requestId=>client.prepare(fixture.manifest,Buffer.from(fixture.actualHex,'hex'),{requestId,expectedSlotRevision:'0'}).selection;
 const selected=select('req_public_recovery_original'), other=select('req_public_recovery_other');
 const bytes=selection=>JSON.stringify({schema:'cloud-original-deployment-receipt/2',endpoint,selection,state:'UNKNOWN'})+'\n';
 await writeFile(file,bytes(selected),{mode:0o600});
 await writeFile(file+'.next',bytes(other),{mode:0o600});
 const originalLstat=fs.promises.lstat;
 let replaced=false;
 fs.promises.lstat=async (...args)=>{
  const result=await originalLstat(...args);
  if(args[0]===file&&!replaced){replaced=true;await rename(file+'.next',file);}
  return result;
 };
 syncBuiltinESMExports();
 let failure;
 try{await recoverDeploymentReceipt(client,selected,file);}
 catch(error){failure=error;}
 finally{fs.promises.lstat=originalLstat;syncBuiltinESMExports();}
 assert.equal(replaced,true);
 assert.deepEqual(requests,[]);
 assert.equal(failure?.operationRequestId,selected.requestId);
 assert.equal(await readFile(file,'utf8'),bytes(other));
});

test('cancellation during receipt staging preserves the original journal',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'cloud-v2-receipt-cancel-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const endpoint='https://public.invalid/api/v1';
 const fixture=JSON.parse(await readFile(new URL('./node_modules/@ynx-chain/open-protocol/test/fixtures/deployment-v2-manifest.json',import.meta.url),'utf8'));
 for(const state of ['running','completed']){
  const file=join(dir,state+'.json'), controller=new AbortController();
  const reason=Error('PUBLIC cancelled during durable staging');
  let response;
  const original=new YNXCloudClient({endpoint,product:'cloud',getDeploymentRequestHeaders:async()=>({'X-Public-Fixture':'PUBLIC_PROTOCOL_ONLY'}),fetch:async()=>Response.json(response)});
  const client=new CloudDeploymentV2Client(original);
  const selection=client.prepare(fixture.manifest,Buffer.from(fixture.actualHex,'hex'),{requestId:'req_public_receipt_cancel_'+state,expectedSlotRevision:'0'}).selection;
  response={requestId:selection.requestId,manifestVersion:'2',manifestV2:selection.manifest,manifestBinding:selection.manifestBinding,contentBinding:selection.contentBinding,expectedSlotRevision:'0',slotRevision:'1',state,deploymentId:'PUBLIC_INSTANCE',resourceId:'PUBLIC_RESOURCE',catalogProjectId:'PUBLIC_CATALOG',runtimeUrl:'https://public.invalid/original',...(state==='completed'?{exitCode:0}:{})};
  const saved=JSON.stringify({schema:'cloud-original-deployment-receipt/2',endpoint,selection,state:'UNKNOWN'})+'\n';
  await writeFile(file,saved,{mode:0o600});
  const openOriginal=fs.promises.open;
  fs.promises.open=async (...args)=>{
   const handle=await openOriginal(...args);
   if(typeof args[0]==='string'&&args[0].startsWith(file+'.')&&(args[1]&fs.constants.O_EXCL))controller.abort(reason);
   return handle;
  };
  syncBuiltinESMExports();
  try{await assert.rejects(reconcileDeploymentReceipt(client,file,{originalRequestContext:Object.freeze({signal:controller.signal})}),error=>error===reason);}
  finally{fs.promises.open=openOriginal;syncBuiltinESMExports();}
  assert.equal(await readFile(file,'utf8'),saved);
  await assert.rejects(stat(file+'.terminal'),{code:'ENOENT'});
 }
});

test('a late original status cannot overwrite a receipt replaced by another deployment',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'cloud-v2-receipt-substitution-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'receipt.json'), endpoint='https://public.invalid/api/v1';
 let respond,entered;
 const response=new Promise(resolve=>{respond=resolve;});
 const seen=new Promise(resolve=>{entered=resolve;});
 const original=new YNXCloudClient({endpoint,product:'cloud',getDeploymentRequestHeaders:async()=>({'X-Public-Fixture':'PUBLIC_PROTOCOL_ONLY'}),fetch:async()=>{entered();return response;}});
 const client=new CloudDeploymentV2Client(original);
 const fixture=JSON.parse(await readFile(new URL('./node_modules/@ynx-chain/open-protocol/test/fixtures/deployment-v2-manifest.json',import.meta.url),'utf8'));
 const select=requestId=>client.prepare(fixture.manifest,Buffer.from(fixture.actualHex,'hex'),{requestId,expectedSlotRevision:'0'}).selection;
 const old=select('req_public_original_selection_1'),replacement=select('req_public_original_selection_2');
 const receipt=selection=>JSON.stringify({schema:'cloud-original-deployment-receipt/2',endpoint,selection,state:'UNKNOWN'})+'\n';
 await writeFile(file,receipt(old),{mode:0o600});
 const pending=reconcileDeploymentReceipt(client,file);
 const settled=pending.then(value=>({value}),error=>({error}));
 await seen;
 const next=receipt(replacement);
 await writeFile(file+'.replacement',next,{mode:0o600});
 await rename(file+'.replacement',file);
 respond(Response.json({requestId:old.requestId,manifestVersion:'2',manifestV2:old.manifest,manifestBinding:old.manifestBinding,contentBinding:old.contentBinding,expectedSlotRevision:'0',slotRevision:'1',state:'completed',exitCode:0,deploymentId:'PUBLIC_INSTANCE',resourceId:'PUBLIC_RESOURCE',catalogProjectId:'PUBLIC_CATALOG',runtimeUrl:'https://public.invalid/original'}));
 const result=await settled;
 assert.equal(await readFile(file,'utf8'),next);
 await assert.rejects(stat(file+'.terminal'),{code:'ENOENT'});
 assert.equal(result.error?.state,'unknown');
 assert.equal(result.error?.operationRequestId,old.requestId);
});

test('V2 durable original survives unavailable Native and cold404 without reacquiring or resubmitting',async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloud-v2-receipt-')),file=join(root,'original.json');let ready=false,op,gets=0,posts=0;
 const server=createServer((req,res)=>{if(req.method!=='GET'){posts++;res.writeHead(405).end();return;}gets++;res.setHeader('Content-Type','application/json');if(!ready){res.writeHead(404).end('{"error":"original missing"}');return;}res.end(JSON.stringify(op));});server.listen(0,'127.0.0.1');await once(server,'listening');
 try{
  const fixture=JSON.parse(await readFile(new URL('./node_modules/@ynx-chain/open-protocol/test/fixtures/deployment-v2-manifest.json',import.meta.url),'utf8'));
  const endpoint=`http://127.0.0.1:${server.address().port}/api/v1`;
  const original=()=>new YNXCloudClient({endpoint,product:'cloud',maxRetries:0,getDeploymentRequestHeaders:async()=>({'X-Public-Fixture':'PUBLIC_NOT_AUTHORITY'})});
  const make=()=>new CloudDeploymentV2Client(original());const client=make();
  const prepare=c=>c.prepare(fixture.manifest,Buffer.from(fixture.actualHex,'hex'),{requestId:'req_v2_durable_original_00001',expectedSlotRevision:'0'});
  const prepared=prepare(client),s=prepared.selection;
  client.captureOriginalE11Result(prepared,{phase:'RETURNED',payloadOriginal:client.payloadOriginal(prepared).toString('base64url'),payloadBinding:s.manifestBinding,artifactBinding:s.contentBinding,sourceCurrentOriginal:'PUBLIC_ONLY_SOURCE_BYTES',reservationOriginal:'PUBLIC_ONLY_RESERVATION',memberOriginal:Buffer.from('PUBLIC_NOT_A_SIGNATURE').toString('base64url'),coreStatus:0,cleanupStatus:2,reportedStatus:0,signed:true,sourceGranted:false,nativeAdmission:false,deployed:false});
  await assert.rejects(submitDeploymentReceipt(client,prepared,file),e=>e.status===503&&e.retryAllowed===false);
  const approvalSHA256=createHash('sha256').update('PUBLIC_NOT_A_SIGNATURE').digest('hex');
  const bytes=await readFile(file),saved=JSON.parse(bytes);assert.equal(saved.schema,'cloud-original-deployment-receipt/2');assert.equal(saved.state,'UNKNOWN');assert.deepEqual(saved.selection,{...s,approvalSHA256});assert.equal(bytes.includes('PUBLIC_NOT_A_SIGNATURE'),false);assert.equal(bytes.includes('PUBLIC_ONLY_RESERVATION'),false);
  assert.equal(client.originalNativeTransportStatus().acquisitionEntered,true);
  if(process.env.YNX_CLOUD_EXPECT_NORMAL_SDK==='1')assert.notEqual(client.originalNativeTransportStatus().acquisitionFailureCode,'ERR_MODULE_NOT_FOUND');
  const cold=make();await assert.rejects(submitDeploymentReceipt(cold,prepare(cold),file),e=>e.status===404);assert.deepEqual(await readFile(file),bytes);assert.equal(cold.originalNativeTransportStatus().acquisitionEntered,false);
  const recoveredFile=join(root,'existing-IDE-operation.json');await assert.rejects(recoverDeploymentReceipt(cold,s,recoveredFile),e=>e.status===404);assert.equal(JSON.parse(await readFile(recoveredFile)).state,'UNKNOWN');assert.equal(cold.originalNativeTransportStatus().acquisitionEntered,false);
  const reordered=Object.fromEntries(Object.entries(s).reverse());reordered.manifest=Object.fromEntries(Object.entries(s.manifest).reverse());await assert.rejects(recoverDeploymentReceipt(cold,reordered,recoveredFile),e=>e.status===404);
  const before=gets;await assert.rejects(reconcileDeploymentReceipt(new CloudDeploymentClient(original()),file),/operation version/);assert.equal(gets,before);
  const changed=structuredClone(fixture.manifest);changed.issuerEpoch=String(BigInt(changed.issuerEpoch)+1n);
  await assert.rejects(submitDeploymentReceipt(cold,cold.prepare(changed,Buffer.from(fixture.actualHex,'hex'),{requestId:s.requestId,expectedSlotRevision:'0'}),file),/selection changed/);assert.equal(gets,before);
  ready=true;op={requestId:s.requestId,manifestVersion:'2',manifestV2:s.manifest,manifestBinding:s.manifestBinding,contentBinding:s.contentBinding,expectedSlotRevision:'0',slotRevision:'1',state:'completed',exitCode:0,deploymentId:'PUBLIC_INSTANCE',resourceId:'PUBLIC_RESOURCE',catalogProjectId:'PUBLIC_CATALOG',runtimeUrl:'https://public.invalid/original',logs:[{message:'PUBLIC '.repeat(12000)}]};
  op.approvalSHA256=createHash('sha256').update('OTHER_PUBLIC_MEMBER').digest('hex');
  await assert.rejects(runDeploymentCommand(cold,['reconcile',file]),e=>e.state==='unknown'&&e.operationRequestId===s.requestId);
  await assert.rejects(runDeploymentCommand(cold,['runtime',file]),e=>e.state==='unknown');
  await assert.rejects(runDeploymentCommand(cold,['logs',file]),e=>e.state==='unknown');
  assert.deepEqual(await readFile(file),bytes);
  await assert.rejects(stat(file+'.terminal'),{code:'ENOENT'});
  delete op.approvalSHA256;
  await assert.rejects(submitDeploymentReceipt(cold,prepare(cold),file),e=>e.state==='unknown');
  op.approvalSHA256=approvalSHA256;
  const result=await runDeploymentCommand(cold,['reconcile',file]);assert.equal(result.logs[0].message.length,84000);
  const stored=JSON.parse(await readFile(file));assert.equal(stored.state,'OBSERVED');assert.equal(stored.operation.deploymentId,op.deploymentId);assert.equal(stored.operation.logs,undefined);assert.equal(stored.operation.manifestV2,undefined);assert.ok((await stat(file)).size<32768);
  const secondCold=make();assert.equal((await submitDeploymentReceipt(secondCold,prepare(secondCold),file)).deploymentId,op.deploymentId);assert.equal(secondCold.originalNativeTransportStatus().acquisitionEntered,false);
  assert.equal(posts,0);await client.closeOriginalNativeTransport();
 }finally{await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});

test('deployment receipts reject shared or symlink parents and pre-entry cancellation without effects',async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloud-receipt-boundary-'));
 try{
  let foreign=0;const sdk=new YNXCloudClient({endpoint:'https://public.invalid/api/v1',product:'cloud',getDeploymentRequestHeaders:async()=>{foreign++;throw Error('must not acquire');}}),client=new CloudDeploymentClient(sdk);
  const prepared=client.prepare({requestId:'req_private_receipt_00001',manifest:Buffer.from('PUBLIC manifest'),artifact:Buffer.from('PUBLIC artifact'),approval:Buffer.from('PUBLIC NOT_SIGNATURE'),expectedSlotRevision:'0'});
  const shared=join(root,'shared');await mkdir(shared);await chmod(shared,0o755);
  await assert.rejects(submitDeploymentReceipt(client,prepared,join(shared,'receipt.json')),/Private original deployment directory/);await assert.rejects(stat(join(shared,'receipt.json')),{code:'ENOENT'});
  const alias=join(root,'alias');await symlink(root,alias);await assert.rejects(submitDeploymentReceipt(client,prepared,join(alias,'receipt.json')),/Private original deployment directory/);
  const cancelled=new AbortController(),reason=Error('PUBLIC caller cancelled');cancelled.abort(reason);const file=join(root,'cancelled.json');await assert.rejects(submitDeploymentReceipt(client,prepared,file,{signal:cancelled.signal}),e=>e===reason);await assert.rejects(stat(file),{code:'ENOENT'});assert.equal(foreign,0);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('V2 late running response cannot replace terminal observation or rearm a surviving terminal record',async t=>{
 const root=await mkdtemp(join(tmpdir(),'cloud-v2-terminal-')),file=join(root,'original.json');let mode='running',op,late,arrived,raceReads=0,posts=0;
 let expiresAt=Infinity;
 const controller=new AbortController(),context=Object.freeze({signal:controller.signal});
 const seen=new Promise(resolve=>{arrived=resolve;});
 const server=createServer((req,res)=>{
  if(req.method!=='GET'){posts++;res.writeHead(405).end();return;}
  res.setHeader('Content-Type','application/json');
  if(mode==='expire-on-logs'&&req.url.endsWith('/logs'))expiresAt=Date.now();
  if(Date.now()>=expiresAt){res.writeHead(403).end(JSON.stringify({error:'PUBLIC session expired'}));return;}
  if(mode==='race'&&++raceReads===1){late=res;arrived();return;}
  const value=mode==='running'?op:{...op,state:mode==='contradiction'?'failed':'completed',exitCode:mode==='contradiction'?1:0};
  if(mode==='replacement')value.deploymentId='PUBLIC_REPLACEMENT';
  if(mode==='changed-catalog')value.catalogProjectId='PUBLIC_OTHER_CATALOG';
  if(mode==='changed-artifact-hash')value.artifactSHA256='b'.repeat(64);
  if(mode==='wrong-artifact')value.contentBinding={...op.contentBinding,sha512:'f'.repeat(128)};
  if(req.url.endsWith('/logs')){
   const {requestId,deploymentId,resourceId,slotRevision,contentBinding}=value;
   res.end(JSON.stringify({requestId,deploymentId,resourceId,slotRevision,contentBinding,operationLogs:[],runtimeLogs:'PUBLIC '+deploymentId,runtimeLogSource:'original-resource'}));return;
  }
  res.end(JSON.stringify(value));
 });server.listen(0,'127.0.0.1');await once(server,'listening');
 try{
  const fixture=JSON.parse(await readFile(new URL('./node_modules/@ynx-chain/open-protocol/test/fixtures/deployment-v2-manifest.json',import.meta.url),'utf8'));
  const original=expectedContext=>new YNXCloudClient({endpoint:`http://127.0.0.1:${server.address().port}/api/v1`,product:'cloud',maxRetries:0,getDeploymentRequestHeaders:async(_request,held)=>{
   assert.equal(held,expectedContext);
   return {'X-Public-Fixture':'PUBLIC_PROTOCOL_ONLY'};
  }});
  const make=()=>new CloudDeploymentV2Client(original());
  const client=make(),prepared=client.prepare(fixture.manifest,Buffer.from(fixture.actualHex,'hex'),{requestId:'req_v2_terminal_original_001',expectedSlotRevision:'0'}),s=prepared.selection;
  op={requestId:s.requestId,manifestVersion:'2',manifestV2:s.manifest,manifestBinding:s.manifestBinding,contentBinding:s.contentBinding,expectedSlotRevision:'0',slotRevision:'1',state:'running',runtimeKind:'bounded-node-job',deploymentId:'PUBLIC_INSTANCE',resourceId:'PUBLIC_RESOURCE',catalogProjectId:'PUBLIC_CATALOG',artifactSHA256:'a'.repeat(64),runtimeUrl:'https://public.invalid/original'};
  await recoverDeploymentReceipt(client,s,file);
  mode='race';const pending=reconcileDeploymentReceipt(client,file);const rejected=assert.rejects(pending,e=>e.state==='unknown');await seen;
  await reconcileDeploymentReceipt(make(),file);late.end(JSON.stringify(op));await rejected;
  assert.equal(JSON.parse(await readFile(file)).operation.state,'completed');const terminal=await readFile(file+'.terminal');
  const options={originalRequestContext:context};
  const reader=openOriginalCloudDeploymentCommandSession(original(context));
  t.after(()=>reader.close());
  await unlink(file);mode='completed';
  assert.equal((await reader.run(['logs',file],options)).runtimeLogs,'PUBLIC PUBLIC_INSTANCE');
  await assert.rejects(stat(file),{code:'ENOENT'});
  const cold=make(),again=cold.prepare(fixture.manifest,Buffer.from(fixture.actualHex,'hex'),{requestId:s.requestId,expectedSlotRevision:'0'});
  assert.equal((await submitDeploymentReceipt(cold,again,file)).state,'completed');assert.equal(cold.originalNativeTransportStatus().acquisitionEntered,false);assert.deepEqual(await readFile(file+'.terminal'),terminal);
  const before=await readFile(file);
  const oldFile=join(root,'old-terminal.json'),oldTerminal=JSON.parse(terminal);
  delete oldTerminal.operation.catalogProjectId;delete oldTerminal.operation.manifestVersion;delete oldTerminal.operation.artifactSHA256;
  await writeFile(oldFile,before,{mode:0o600});await writeFile(oldFile+'.terminal',JSON.stringify(oldTerminal),{mode:0o600});
  assert.equal((await reader.run(['status',oldFile],options)).state,'completed');
  for(const invalid of ['changed-catalog','changed-artifact-hash']){
   mode=invalid;
   await assert.rejects(reader.run(['status',file],options),e=>e.state==='unknown');
   await assert.rejects(reader.run(['runtime',file],options),e=>e.state==='unknown');
   await assert.rejects(reader.run(['logs',file],options),e=>e.state==='unknown');
  }
  mode='expire-on-logs';
  await assert.rejects(reader.run(['logs',file],options),e=>e.status===403);
  await assert.rejects(reader.run(['status',file],options),e=>e.status===403);
  expiresAt=Infinity;
  for(const invalid of ['wrong-artifact','replacement']){
   mode=invalid;
   await assert.rejects(reader.run(['status',file],options),e=>e.state==='unknown');
   await assert.rejects(reader.run(['logs',file],options),e=>e.state==='unknown');
  }
  mode='contradiction';
  await assert.rejects(reconcileDeploymentReceipt(cold,file),e=>e.state==='unknown');
  assert.deepEqual(await readFile(file),before);assert.deepEqual(await readFile(file+'.terminal'),terminal);assert.equal(posts,0);
 }finally{if(late&&!late.writableEnded)late.destroy();await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});
