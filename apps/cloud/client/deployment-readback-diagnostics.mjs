// Offline comparison only. The caller supplies the P03 metadata observation.
// Never load an adapter, open the runtime URL or accept an approval here.
import {deploymentReadDependency} from './deployment-workflow.mjs';

const routes=['entry','runtime','status','logs','runtime'];
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const directories=['/private/etc/ynx-developer/adapters','/etc/ynx-developer/adapters'];
const stages=['selection','system','service-directory','adapter-directory','module'];
const statuses=['missing','invalid-selection','unprotected','unreadable','not-configured','placement-checked'];

function adapterObservation(meta){
 const boundary='inspectCoreAdmissionPlacement';
 if(meta?.scope!=='metadata-only'||!directories.includes(meta.directory)||
    !stages.includes(meta.stage)||!statuses.includes(meta.status)||typeof meta.configured!=='boolean')
  return {boundary,status:'unobserved'};
 return {boundary,directory:meta.directory,stage:meta.stage,status:meta.status,configured:meta.configured};
}

export function diagnoseInventoryReadback(report,placement){
 if(report?.scope!=='PUBLIC isolated OCI only'||report.requestId!=='req_public_inventory_v2_001'||
    report.artifactSHA256!=='a05b61ff555c796adb284b69450e8360920418b511e5bb86fded7c1a4b2b18eb'||
    !digest(report.deploymentId)||!digest(report.inputsSHA256)||
    !Array.isArray(report.reads)||report.reads.length!==routes.length)throw Error('Original inventory readback required');
 const reads=routes.map((route,i)=>{
  const row=report.reads[i];
  if(row?.Route!==route||!Number.isInteger(row.Status)||row.Status<100||row.Status>599)
   throw Error('Incomplete original route sequence');
  const dep=deploymentReadDependency(row.Status,row.Code);
  const expected=route==='entry'?'runtime-authority':'finite-get-owner';
  return {route,status:row.Status,dependency:dep?.kind===expected?dep:null};
 });
 return {scope:report.scope,requestId:report.requestId,artifactSHA256:report.artifactSHA256,
  deploymentId:report.deploymentId,inputsSHA256:report.inputsSHA256,
  outcome:'UNKNOWN',reads,localIDE:adapterObservation(placement)};
}
