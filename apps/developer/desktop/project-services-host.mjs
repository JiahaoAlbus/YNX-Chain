import {createOriginalIDEHeldRead} from '../services/codeoss-service/src/original-held-session-read.mjs';
import {createOriginalProjectReader} from '../services/codeoss-service/src/original-project-reader.mjs';
import contractProtocol from '../runtime/ynx-workbench/lib/contract-request-protocol.js';
const fail=code=>Object.assign(new Error(code),{code});
const binding=value=>JSON.stringify([value.selection,value.project]);
// Private Resource/server composition. Context comes from localProjectContext,
// not an RPC body. A local UUID/path never supplies canonical project authority.
export function createProjectServicesHost(context,{assertPathCurrent,heldRead=createOriginalIDEHeldRead(),projectReader=createOriginalProjectReader(),cloudCaller=null,contracts=null}={}){
 if(typeof assertPathCurrent!=='function'||!context?.id||!context.workspace||!context.profile)throw fail('IDE_PROJECT_CONTEXT_REQUIRED');
 const selected=Object.freeze({workspaceCanonicalAbsolutePath:context.workspace,profileCanonicalAbsolutePath:context.profile,localProjectID:context.id});
 let retired=false,closing,contractClose,firstPresent=false,firstCause;const active=new Set();
 const fence=signal=>{signal?.throwIfAborted();if(retired)throw fail('IDE_PROJECT_SERVICES_RETIRED');};
 async function current(signal){
  fence(signal);await assertPathCurrent();fence(signal);
  await heldRead.assertCurrent();fence(signal);
  const project=await projectReader.readWorkspace(selected,{includeService:true});
  fence(signal);await assertPathCurrent();await heldRead.assertCurrent();fence(signal);
  return project;
 }
 function read(action,input={},signal){
  fence(signal);
  if(!['project','cloud-observation','contract'].includes(action)||!input||Object.getPrototypeOf(input)!==Object.prototype||action==='project'&&Object.keys(input).length)throw fail('IDE_PROJECT_SERVICE_REQUEST_INVALID');
  if(action==='contract'&&(Object.keys(input).sort().join()!=='action,body'||!contractProtocol.valid(input.action,input.body)))throw fail('IDE_PROJECT_SERVICE_REQUEST_INVALID');
  const captured=structuredClone(input);
  const controller=new AbortController(),abort=()=>controller.abort(signal?.reason);
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  const row={controller,promise:null};
  row.promise=Promise.resolve().then(async()=>{
   if(action==='contract'){
    // Independent original contract guard, not the Product Session/Cloud parent.
    // Local context and path are fixed by the owning launch, never by the RPC.
    fence(controller.signal);await assertPathCurrent();fence(controller.signal);
    if(!contracts||typeof contracts.call!=='function')throw fail('IDE_CONTRACT_SERVICE_UNAVAILABLE');
    const result=await contracts.call(captured.action,captured.body,controller.signal);
    fence(controller.signal);await assertPathCurrent();fence(controller.signal);return result;
   }
   const before=await current(controller.signal),identity=binding(before);let result;
   if(action==='project')result=before;
   else {
    // Wallet V4 held reads are not Cloud V5 deployment authority. Only the
    // already composed original same-journal V2 caller may do this query.
    if(!cloudCaller||typeof cloudCaller.observe!=='function')throw fail('IDE_CLOUD_ORIGINAL_V5_READ_SOURCE_NOT_SUPPLIED');
    result=await cloudCaller.observe(Object.freeze({originalWorkspace:selected,originalProject:before}),captured,{signal:controller.signal});
   }
   const after=await current(controller.signal);if(binding(after)!==identity)throw fail('IDE_PROJECT_IDENTITY_CHANGED');
   fence(controller.signal);return result;
  }).catch(error=>{if(!firstPresent){firstPresent=true;firstCause=error;}throw error;}).finally(()=>{signal?.removeEventListener('abort',abort);active.delete(row);});
  active.add(row);return row.promise;
 }
 function retire(){if(retired)return;retired=true;for(const row of active)row.controller.abort(fail('IDE_PROJECT_SERVICES_RETIRED'));heldRead.retire();if(contracts){try{contractClose=Promise.resolve(contracts.close());}catch(error){contractClose=Promise.reject(error);}contractClose.catch(()=>{});}}
 function close(){retire();return closing??=(async()=>{await Promise.allSettled([...active].map(row=>row.promise));const results=await Promise.allSettled([heldRead.close(),contractClose]);const failed=results.filter(row=>row.status==='rejected');if(failed.length===1)throw failed[0].reason;if(failed.length)throw new AggregateError(failed.map(row=>row.reason),'Original project service cleanup remains uncertain.');return Object.freeze({complete:true});})();}
 return Object.freeze({read,retire,close,status:()=>Object.freeze({retired,active:active.size,firstCausePresent:firstPresent,heldRead:heldRead.status(),RootAdmission:false,SourceAdmission:false,NativeAdmission:false})});
}
