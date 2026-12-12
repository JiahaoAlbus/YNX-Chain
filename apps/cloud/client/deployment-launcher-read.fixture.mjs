// PUBLIC admission/native stand-ins; actual Cloud command/receipt path below.
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {mkdtemp,chmod,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {YNXCloudClient} from '../sdk/index.js';
const mode=process.argv[2],calls=[];let checks=0,release,reached;
const held=new Promise(r=>{release=r;}),entered=new Promise(r=>{reached=r;});
const admission={async recheck(){calls.push('recheck');if(++checks===2&&mode==='close-during-read'){reached();await held;}},assertPreLoadCurrent(){calls.push('preload');},retire(){calls.push('retire');},async join(){calls.push('parent-join');},async close(){calls.push('parent-close');}};
const native={async close(){calls.push('child-close');},status(){return {closed:true,physicalSourceClosed:true,cleanupDebt:false};}};
globalThis.__cloudLauncherRead={admission,native};
const modules=new Map([
 ['@ynx-chain/wallet-auth/auth-runtime-image-source','const a=globalThis.__cloudLauncherRead.admission;export async function acquireOriginalAuthRuntimeImageAdmissionV1(){return {owner:a,error:null}};export function assertOriginalAuthRuntimeImageAdmissionOwnerV1(o){if(o!==a)throw Error("wrong owner")}'],
 ['@ynx-chain/wallet-auth/original-http-binary-v5-client','export async function openOriginalHTTPBinaryClientV5(){return globalThis.__cloudLauncherRead.native}'],
]);
const hook=registerHooks({resolve(s,c,n){return modules.has(s)?{url:'cloud-launcher-read:'+s,shortCircuit:true}:n(s,c);},load(u,c,n){return u.startsWith('cloud-launcher-read:')?{format:'module',source:modules.get(u.slice(20)),shortCircuit:true}:n(u,c);}});
let dir;
try{
 const {openOriginalCloudDeploymentV2Launcher}=await import('./deployment-v2-launcher.mjs');
 const controller=new AbortController(),context=Object.freeze({signal:controller.signal});let requests=0,operation;
 const original=new YNXCloudClient({endpoint:'https://public.invalid/api/v1',product:'cloud',getDeploymentRequestHeaders:async(request,actual)=>{assert.equal(actual,context);assert.equal(actual.signal,controller.signal);assert.equal(request.method,'GET');return {'X-Public-Fixture':'NOT_AUTHORITY'};},fetch:async(url,options)=>{requests++;assert.equal(options.signal,controller.signal);if(mode==='close-during-http'){reached();await held;}if(new URL(url).pathname.endsWith('/logs'))return Response.json({requestId:operation.requestId,deploymentId:operation.deploymentId,resourceId:operation.resourceId,slotRevision:operation.slotRevision,contentBinding:operation.contentBinding,operationLogs:[],runtimeLogs:'PUBLIC runtime DATA',runtimeLogSource:'original-resource'});return Response.json(operation);}});
 const result=await openOriginalCloudDeploymentV2Launcher(original);assert.equal(result.error,null);
 const owner=result.owner;
 const fixture=JSON.parse(await readFile(new URL('./node_modules/@ynx-chain/open-protocol/test/fixtures/deployment-v2-manifest.json',import.meta.url),'utf8'));
 const selection=owner.client().prepare(fixture.manifest,Buffer.from(fixture.actualHex,'hex'),{requestId:'req_PUBLIC_LAUNCHER_READ_000001',expectedSlotRevision:'0'}).selection;
 operation={requestId:selection.requestId,manifestVersion:'2',manifestV2:selection.manifest,manifestBinding:selection.manifestBinding,contentBinding:selection.contentBinding,expectedSlotRevision:'0',slotRevision:'1',state:'running',deploymentId:'PUBLIC_INSTANCE',resourceId:'PUBLIC_RESOURCE',catalogProjectId:'PUBLIC_CATALOG',runtimeUrl:'https://public.invalid/app'};
 dir=await mkdtemp(join(tmpdir(),'cloud-launcher-read-'));await chmod(dir,0o700);const file=join(dir,'original.json');await writeFile(file,JSON.stringify({schema:'cloud-original-deployment-receipt/2',endpoint:owner.client().endpoint,selection,state:'UNKNOWN'})+'\n',{mode:0o600});
 const before=await readFile(file),args=['status',file],pending=owner.runOriginalCommand(args,{signal:controller.signal,originalRequestContext:context});args[0]='submit';
 if(mode==='close-during-read'||mode==='close-during-http'){
   const refused=assert.rejects(pending,/retired/);await entered;
   let closed=false;const closing=owner.close().then(()=>{closed=true;});await new Promise(r=>setImmediate(r));
   assert.equal(closed,false);assert.equal(calls.includes('parent-close'),false);assert.equal(owner.statusDATA().pendingReadCommands,1);
   release();await refused;await closing;assert.equal(controller.signal.aborted,false);
   if(mode==='close-during-read'){assert.equal(requests,0);assert.deepEqual(await readFile(file),before);}
   else{assert.equal(requests,1);const saved=JSON.parse(await readFile(file,'utf8'));assert.equal(saved.selection.requestId,selection.requestId);assert.equal(saved.state,'OBSERVED');}
 }else{
   assert.equal((await pending).requestId,selection.requestId);
   const options={signal:controller.signal,originalRequestContext:context};
   assert.equal((await owner.runOriginalCommand(['runtime',file],options)).runtimeUrl,operation.runtimeUrl);
   // logs performs its own original-operation lookup before fetching logs.
   await owner.runOriginalCommand(['logs',file],options);assert.equal(requests,4);
   const n=checks;await assert.rejects(owner.runOriginalCommand(['submit',file]),/read-only/);assert.equal(checks,n);
   await owner.close();
 }
 assert.equal(owner.statusDATA().pendingReadCommands,0);assert.equal(owner.statusDATA().closed,true);
 assert.ok(calls.indexOf('child-close')<calls.indexOf('parent-close'));
 await assert.rejects(owner.runOriginalCommand(['status',file]),/retired/);
 console.log(JSON.stringify({mode,requests,calls,PUBLICStandIns:true,RootAdmission:false,realTLS:false}));
}finally{hook.deregister();delete globalThis.__cloudLauncherRead;if(dir)await rm(dir,{recursive:true,force:true});}
