import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdtemp,chmod,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {YNXCloudClient} from '../sdk/index.js';
import {CloudDeploymentClient} from './deployment-client.mjs';
import {CloudDeploymentV2Client} from './deployment-v2-client.mjs';
import {runDeploymentCommand} from './deployment-workflow.mjs';

for(const version of ['legacy','v2'])test(`${version} original stored usage rejects inconsistent chronological records without sampling`,async t=>{
 let operation,record,mode='good';const routes=[];
 const server=createServer((req,res)=>{
  routes.push(req.method+' '+req.url);res.setHeader('Content-Type','application/json');
  if(!req.url.endsWith('/usage/records')){res.end(JSON.stringify(operation));return;}
  const value=structuredClone(record),samples=Object.values(value.samples).sort((a,b)=>a.observedAt.localeCompare(b.observedAt)),first=samples[0],latest=samples[1];
  const key=s=>`${s.period}/${s.sampleSeq}`;
  if(mode==='latest-old')value.latest=first;
  if(mode==='sequence-time'){delete value.samples[key(latest)];latest.sampleSeq='1';value.samples[key(latest)]=latest;value.latest=latest;}
  if(mode==='counter-reset'){latest.cpuNanos='0';latest.cpuMs='0';value.latest=latest;}
  if(mode==='egress-reset'){latest.egressBytes='1';value.latest=latest;}
  res.end(JSON.stringify(value));
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const sdk=new YNXCloudClient({endpoint:`http://127.0.0.1:${server.address().port}/api/v1`,product:'cloud',getDeploymentRequestHeaders:async()=>({'X-Public-Fixture':'NOT_AUTHORITY'})});
 let client,prepared;
 if(version==='v2'){
  const f=JSON.parse(await readFile(new URL('./node_modules/@ynx-chain/open-protocol/test/fixtures/deployment-v2-manifest.json',import.meta.url),'utf8'));client=new CloudDeploymentV2Client(sdk);prepared=client.prepare(f.manifest,Buffer.from(f.actualHex,'hex'),{requestId:'req_usage_integrity_v2_000001',expectedSlotRevision:'0'});
  const s=prepared.selection;operation={requestId:s.requestId,manifestVersion:'2',manifestV2:s.manifest,manifestBinding:s.manifestBinding,contentBinding:s.contentBinding,expectedSlotRevision:'0'};
 }else{
  client=new CloudDeploymentClient(sdk);prepared=client.prepare({requestId:'req_usage_integrity_legacy_0001',manifest:Buffer.from('PUBLIC manifest'),artifact:Buffer.from('PUBLIC artifact'),approval:Buffer.from('PUBLIC approval'),expectedSlotRevision:'0'});
  const s=prepared.selection;operation={requestId:s.requestId,manifestSHA256:s.manifestSHA256,approvalSHA256:s.approvalSHA256,contentBinding:s.contentBinding,expectedSlotRevision:'0'};
 }
 Object.assign(operation,{state:'running',deploymentId:'PUBLIC_INSTANCE',resourceId:'PUBLIC_RESOURCE',catalogProjectId:'PUBLIC_CATALOG',slotRevision:'1',runtimeUrl:'https://public.invalid/app'});
 const base=BigInt(Date.parse('2026-11-07T00:00:00Z'))*1000000n;
 const first={instanceId:operation.deploymentId,period:'2026-11-07',sampleSeq:String(base+1n),cpuNanos:'1000000',cpuMs:'1',memoryBytes:'4096',storedBytes:prepared.selection.contentBinding.bytes,egressBytes:'3',observedAt:'2026-11-07T00:00:00.000000001Z'};
 const latest={...first,sampleSeq:String(base+1000000002n),cpuNanos:'2000000',cpuMs:'2',egressBytes:'5',observedAt:'2026-11-07T00:00:01.000000002Z'};
 record={requestId:operation.requestId,instanceId:operation.deploymentId,billingState:'UNPRICED',samples:{[`${latest.period}/${latest.sampleSeq}`]:latest,[`${first.period}/${first.sampleSeq}`]:first},latest};
 const directory=await mkdtemp(join(tmpdir(),'cloud-usage-read-'));await chmod(directory,0o700);t.after(()=>rm(directory,{recursive:true,force:true}));
 const file=join(directory,'original.json');await writeFile(file,JSON.stringify({schema:`cloud-original-deployment-receipt/${version==='v2'?'2':'1'}`,endpoint:client.endpoint,selection:prepared.selection,state:'UNKNOWN'})+'\n',{mode:0o600});const before=await readFile(file);
 const run=()=>runDeploymentCommand(client,['usage-records',file]);
 assert.equal((await run()).latest.sampleSeq,latest.sampleSeq);
 for(mode of ['latest-old','sequence-time','counter-reset','egress-reset']){await assert.rejects(run(),e=>e.state==='unknown'&&e.operationRequestId===operation.requestId,mode);assert.deepEqual(await readFile(file),before);}
 assert.ok(routes.every(r=>r.startsWith('GET ')));assert.ok(!routes.some(r=>r.endsWith('/usage')));
});
