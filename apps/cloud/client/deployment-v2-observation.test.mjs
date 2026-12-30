import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {openOriginalCloudDeploymentCommandSession} from './deployment-command-session.mjs';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {readFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {YNXCloudClient,YNXCloudDeploymentUnknownError} from '../sdk/index.js';
import {CloudDeploymentV2Client} from './deployment-v2-client.mjs';

test('V2 original reads bind full manifest, Catalog mapping and actual units without acquiring Native or writing',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'v2-runtime-logs-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const receiptFile=join(dir,'receipt');
 let changedReceipt;
 const fixture=JSON.parse(await readFile(new URL('./node_modules/@ynx-chain/open-protocol/test/fixtures/deployment-v2-manifest.json',import.meta.url),'utf8'));
 let mode='good',op,record,bill,posts=0,gets=0;
 const reads=[];
 const server=createServer((req,res)=>{
  if(req.method!=='GET'){posts++;res.writeHead(405).end();return;}gets++;
  assert.equal(req.headers['x-public-read'],'PUBLIC_PROTOCOL_ONLY');
  let value=structuredClone(op);
  if(req.url.endsWith('/logs'))value={requestId:op.requestId,deploymentId:op.deploymentId,resourceId:op.resourceId,slotRevision:op.slotRevision,contentBinding:op.contentBinding,operationLogs:[],runtimeLogs:'PUBLIC original readback, not executed app log',runtimeLogSource:'original-resource'};
  else if(req.url.endsWith('/usage')||req.url.endsWith('/usage/records')){
   value=structuredClone(record);
   if(mode==='usage-instance')value.latest.instanceId='OTHER_INSTANCE';
   if(mode==='usage-stored')value.latest.storedBytes='999';
   if(mode==='usage-overflow')value.samples[Object.keys(value.samples)[0]].cpuNanos='18446744073709551616';
  }else if(req.url.includes('/billing/')){
   value=structuredClone(bill);
   if(mode.startsWith('bill-ref-'))value.schedule.projectRef[mode.slice(9)]='OTHER_VALUE';
   if(mode==='bill-catalog')value.schedule.projectId=op.manifestV2.project.id;
   if(mode==='bill-paid')value.state='PAID';
   if(mode==='bill-atoms')value.request.atoms='7';
   if(mode==='bill-window')value.schedule.effectiveUntil='2026-10-28T01:00:00Z';
   if(mode==='bill-asset')value.request.asset={...value.request.asset,unitVersion:'999'};
  }else{
   if(mode==='operation-tenant')value.manifestV2.project.tenant='OTHER_TENANT';
   if(mode==='operation-artifact')value.manifestV2.artifact.objectKey='OTHER_KEY';
  }
  reads.push(req.url.split('/').at(-1));
  if(mode==='refused'){res.writeHead(403).end();return;}
  if(mode==='disconnect-'+reads.length){res.destroy();return;}
  if(mode==='truncated-'+reads.length){
   res.writeHead(200,{'Content-Type':'application/json'}).end('{"requestId":');
   return;
  }
  if(mode==='unavailable'){
   res.writeHead(503,{'Content-Type':'application/json'}).end(JSON.stringify({error:'IDE_DEPLOYMENT_FINITE_GET_SOURCE_UNAVAILABLE'}));
   return;
  }
  if(mode==='status-drift'&&reads.length===2)value.deploymentId='PUBLIC_OTHER_INSTANCE';
  if(mode==='logs-drift'&&reads.length===3)value.slotRevision='2';
  if(mode==='runtime-drift'&&reads.length===4)value.runtimeUrl='https://public-only.invalid/other';
  if(mode==='receipt-drift'&&reads.length===4)writeFileSync(receiptFile,changedReceipt);
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));
 });server.listen(0,'127.0.0.1');await once(server,'listening');
 try{
  const original=new YNXCloudClient({endpoint:`http://127.0.0.1:${server.address().port}/api/v1`,product:'cloud',getDeploymentRequestHeaders:async()=>({'X-Public-Read':'PUBLIC_PROTOCOL_ONLY'})});
  const client=new CloudDeploymentV2Client(original),prepared=client.prepare(fixture.manifest,Buffer.from(fixture.actualHex,'hex'),{requestId:'req_p04_v2_original_readback_000001',expectedSlotRevision:'0'}),s=prepared.selection;
  op={requestId:s.requestId,manifestVersion:'2',manifestV2:structuredClone(s.manifest),manifestBinding:s.manifestBinding,contentBinding:s.contentBinding,expectedSlotRevision:'0',slotRevision:'1',state:'completed',exitCode:0,deploymentId:'PUBLIC_ORIGINAL_INSTANCE',resourceId:'PUBLIC_RESOURCE',catalogProjectId:'PUBLIC_DISTINCT_CATALOG_PROJECTION',runtimeUrl:'https://public-only.invalid/original'};
  const sample={instanceId:op.deploymentId,period:'2026-10-28',sampleSeq:'1793188800000000000',cpuNanos:'1000000',cpuMs:'1',memoryBytes:'4096',storedBytes:s.contentBinding.bytes,egressBytes:'10',observedAt:'2026-10-28T12:00:00Z'};
  record={requestId:s.requestId,instanceId:op.deploymentId,billingState:'PERIOD_BILLS',samples:{[`${sample.period}/${sample.sampleSeq}`]:sample},latest:sample};
  const asset={genesis:'d'.repeat(64),nativeChainId:'71',assetId:'PUBLIC_ASSET',unitVersion:'0'};
  const schedule={manifestVersion:'2',projectRef:s.manifest.project,projectId:op.catalogProjectId,resourceId:op.resourceId,id:'PUBLIC_TARIFF',revision:'1',registrationRef:'PUBLIC_REGISTERED',approvalRef:'PUBLIC_APPROVAL',merchant:'PUBLIC_MERCHANT',recipient:'PUBLIC_RECIPIENT',asset,effectiveFrom:'2026-10-28T00:00:00Z',effectiveUntil:'2026-10-29T00:00:00Z',meterRule:'cumulative-sample-end/UTC-day/ceil-total/v1',cpuNanos:{units:'1000000',atoms:'2'},egressBytes:{units:'10',atoms:'3'},peakStoredBytes:{units:'64',atoms:'1'}};
  bill={state:'PREPARED',settlement:'NOT_VERIFIED',invoiceId:'PUBLIC_ORIGINAL_INVOICE',originalOperation:'PUBLIC_ORIGINAL_OPERATION',request:{requestId:s.requestId,instanceId:op.deploymentId,period:sample.period,billId:'cloud_usage_'+'b'.repeat(64),scheduleId:schedule.id,scheduleRevision:schedule.revision,registrationRef:schedule.registrationRef,approvalRef:schedule.approvalRef,merchant:schedule.merchant,recipient:schedule.recipient,asset,atoms:'6',sampleBinding:s.contentBinding},schedule,aggregate:{period:sample.period,cpuNanos:'1000000',egressBytes:'10',peakStoredBytes:s.contentBinding.bytes,sampleBinding:s.contentBinding}};
  assert.equal((await client.logs(s)).runtimeLogSource,'original-resource');
  reads.length=0;
  const snapshot=await client.inspectRuntime(s);
  assert.deepEqual(reads,['runtime',s.requestId,'logs','runtime']);
  assert.equal(snapshot.operation.runtimeUrl,op.runtimeUrl);
  assert.equal(snapshot.logs.deploymentId,op.deploymentId);
  assert.equal(snapshot.publicReadiness,'NOT_ASSERTED');
  assert.equal(snapshot.SourceAdmission,false);
  assert.ok(!('usage' in snapshot));
  await t.test('runtime-logs reads only the approval-bound receipt, detects mid-flight replacement and preserves UNKNOWN',async()=>{
    const session=openOriginalCloudDeploymentCommandSession(original);
    const invoke=()=>session.run(['runtime-logs',receiptFile]);
    const approvalSHA256='a'.repeat(64);
    const receipt=selection=>JSON.stringify({schema:'cloud-original-deployment-receipt/2',endpoint:client.endpoint,selection,state:'UNKNOWN'})+'\n';
    const saved=receipt({...s,approvalSHA256});
    changedReceipt=receipt({...s,approvalSHA256:'b'.repeat(64)});
    reads.length=0;
    try{
      await writeFile(receiptFile,receipt(s),{mode:0o600});
      await assert.rejects(invoke(),YNXCloudDeploymentUnknownError);
      assert.deepEqual(reads,[]);
      await writeFile(receiptFile,saved);
      await assert.rejects(invoke(),YNXCloudDeploymentUnknownError);
      assert.deepEqual(reads,['runtime']);
      reads.length=0;op.approvalSHA256=approvalSHA256;
      const result=await invoke();
      assert.deepEqual(reads,['runtime',s.requestId,'logs','runtime']);
      assert.deepEqual(result.operation.runtimeUrl,op.runtimeUrl);
      assert.equal(result.operation.approvalSHA256,approvalSHA256);
      assert.equal(result.logs.runtimeLogSource,'original-resource');
      assert.equal(await readFile(receiptFile,'utf8'),saved);
      assert.ok(!('usage' in result));
      mode='unavailable';reads.length=0;
      await assert.rejects(invoke(),e=>e instanceof YNXCloudDeploymentUnknownError&&e.operationRequestId===s.requestId&&
        e.cause?.status===503&&e.cause.message==='IDE_DEPLOYMENT_FINITE_GET_SOURCE_UNAVAILABLE'&&
        e.readDependency?.kind==='finite-get-owner'&&Object.isFrozen(e.readDependency));
      assert.deepEqual(reads,['runtime']);
      assert.equal(await readFile(receiptFile,'utf8'),saved);
      mode='refused';reads.length=0;
      await assert.rejects(invoke(),e=>e.status===403&&!(e instanceof YNXCloudDeploymentUnknownError));
      assert.deepEqual(reads,['runtime']);
      const path=['runtime',s.requestId,'logs','runtime'];
      for(const failure of ['disconnect','truncated'])for(let step=1;step<=4;step++){
        mode=failure+'-'+step;reads.length=0;
        await assert.rejects(invoke(),e=>e instanceof YNXCloudDeploymentUnknownError&&
          e.operationRequestId===s.requestId&&e.state==='unknown'&&e.cause instanceof Error&&
          !e.readDependency,mode);
        assert.deepEqual(reads,path.slice(0,step));
        assert.equal(await readFile(receiptFile,'utf8'),saved);
        assert.equal(posts,0);
      }
      mode='good';reads.length=0;
      const recovered=await invoke();
      assert.equal(recovered.requestId,s.requestId);
      assert.deepEqual(reads,path);
      assert.equal(await readFile(receiptFile,'utf8'),saved);
      mode='receipt-drift';reads.length=0;
      await assert.rejects(invoke(),YNXCloudDeploymentUnknownError);
      assert.deepEqual(reads,['runtime',s.requestId,'logs','runtime']);
      assert.equal(await readFile(receiptFile,'utf8'),changedReceipt);
      assert.equal(posts,0);
    }finally{mode='good';delete op.approvalSHA256;await session.close();}
  });
  for(const [caseName,count] of [['status-drift',2],['logs-drift',3],['runtime-drift',4]]){
    reads.length=0;mode=caseName;
    await assert.rejects(client.inspectRuntime(s),err=>err instanceof YNXCloudDeploymentUnknownError);
    assert.equal(reads.length,count);
  }
  mode='good';reads.length=0;
  const stopped=AbortSignal.abort(new Error('cancelled observation'));
  await assert.rejects(client.inspectRuntime(s,{signal:stopped}),/cancelled observation/);
  assert.equal(reads.length,0);
  assert.equal((await client.usage(s)).instanceId,op.deploymentId);
  assert.equal((await client.usage(s,{observe:false})).latest.cpuMs,'1');
  assert.equal((await client.billOriginal(s,sample.period)).request.atoms,'6');
  const mutable=structuredClone(s),pending=client.lookupOriginal(mutable);mutable.manifest.project.tenant='MUTATED_DURING_READ';assert.equal((await pending).manifestV2.project.tenant,s.manifest.project.tenant);
  for(const next of ['operation-tenant','operation-artifact']){mode=next;await assert.rejects(client.lookupOriginal(s));}
  for(const next of ['usage-instance','usage-stored','usage-overflow']){mode=next;await assert.rejects(client.usage(s));}
  for(const next of ['bill-ref-realm','bill-ref-tenant','bill-ref-kind','bill-ref-id','bill-ref-rev','bill-catalog','bill-paid','bill-atoms','bill-window','bill-asset']){mode=next;await assert.rejects(client.billOriginal(s,sample.period),undefined,next);}
  const before=gets;await assert.rejects(client.billOriginal(s,sample.period,{prepare:true}),/read-only/);assert.equal(gets,before);
  assert.equal(posts,0);assert.equal(client.originalNativeTransportStatus().acquisitionEntered,false);assert.equal(client.originalNativeTransportStatus().SourceAdmission,false);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
