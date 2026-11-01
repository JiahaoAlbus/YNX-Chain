import {loadBundledIdentitySDK} from '../../../desktop/identity-sdk-loader.mjs';
import { fault } from './central-identity.mjs';

const methods = ['acquireOriginalIDEProjectAuthority','readOriginalIDECurrentProject',
 'readOriginalIDECurrentServiceRegistration','readOriginalIDECurrentPublisher','closeOriginalIDEProjectAuthority'];
const principalFields=['account','deviceId','sessionRef','currentRef','accountGeneration','sessionGeneration'];
const projectFields=['projectId','ownerAccount','currentReference','projectRevision','catalogRevision','read','publish','runtime'];
const currentBinding=value=>JSON.stringify([
 ...principalFields.map(key=>value?.principal?.[key]),...projectFields.map(key=>value?.project?.[key]),
]);

// Backend-only composition. The production loader has no user-selected path,
// Source, issuer or Native owner. Tests may supply the original SDK surface at
// construction; HTTP/project bodies never choose it.
export function createOriginalProjectReader({originalSDK,loadSDK=()=>loadBundledIdentitySDK('original-ide-admission')}={}) {
 async function readCurrent(projectId,{publisherId,includeService=false}={}) {
  if(typeof projectId!=='string'||!projectId||Buffer.byteLength(projectId)>256||
   (publisherId!==undefined&&(typeof publisherId!=='string'||!publisherId||Buffer.byteLength(publisherId)>256))||typeof includeService!=='boolean')
   throw fault('An exact original project selection is required.','project_selection',400);
  const sdk=originalSDK??await loadSDK();
  if(methods.some(name=>typeof sdk?.[name]!=='function'))throw fault('Original project authority implementation is unavailable.','IDE_PROJECT_IMPLEMENTATION_NOT_SUPPLIED',503);
  // Retain the exact partial before attempting any current/read operation.
  const owner=sdk.acquireOriginalIDEProjectAuthority();
  if(owner===null||owner===undefined)throw fault('The original IDE project authority Source is unavailable.','IDE_PROJECT_DEDICATED_SOURCE_REQUIRED',503);
  let failed=false,firstCause,result;
  try {
   const project=sdk.readOriginalIDECurrentProject(owner,projectId);
   if(project?.project?.projectId!==projectId)throw fault('Original current project changed.','project_identity_changed',409);
   const service=includeService?sdk.readOriginalIDECurrentServiceRegistration(owner,projectId):undefined;
   const publisher=publisherId===undefined?undefined:sdk.readOriginalIDECurrentPublisher(owner,projectId,publisherId);
   const current=sdk.readOriginalIDECurrentProject(owner,projectId),binding=currentBinding(project);
   if(currentBinding(current)!==binding||(service&&currentBinding(service)!==binding)||(publisher&&currentBinding(publisher)!==binding)||
      (publisher&&publisher.publisher?.publisherId!==publisherId))throw fault('Project, device or publisher changed during the original read.','project_identity_changed',409);
   // These remain original DATA. No login, restored role, grant, signing or
   // deployment authorization is created from the returned booleans.
   result=Object.freeze({project:current,...(service?{service}:{}),...(publisher?{publisher}:{})});
  } catch(error) {failed=true;firstCause=error;}
  try {sdk.closeOriginalIDEProjectAuthority(owner);}
  catch(cleanupError) {
   if(failed)throw new AggregateError([firstCause,cleanupError],'Original project read and cleanup failed.');
   throw cleanupError;
  }
  if(failed)throw firstCause;
  return result;
 }
 async function readWorkspace(selection,{includeService=false}={}) {
  const fields=['workspaceCanonicalAbsolutePath','profileCanonicalAbsolutePath','localProjectID'];
  if(!selection||Object.keys(selection).sort().join(',')!==[...fields].sort().join(',')||fields.some(key=>typeof selection[key]!=='string'||!selection[key])||typeof includeService!=='boolean')
   throw fault('Use the original workspace and profile selection without a project override.','project_selection',400);
  // Capture before the first await; the UI may switch its mutable selection.
  const [workspace,profile,localProjectID]=fields.map(key=>selection[key]);
  const sdk=originalSDK??await loadSDK();
  const required=['acquireOriginalIDEWorkspaceProjectSelection','readOriginalIDEWorkspaceProjectSelection','closeOriginalIDEWorkspaceProjectSelection'];
  if(required.some(name=>typeof sdk?.[name]!=='function'))throw fault('Original workspace selection implementation is unavailable.','IDE_WORKSPACE_PROJECT_IMPLEMENTATION_NOT_SUPPLIED',503);
  const owner=sdk.acquireOriginalIDEWorkspaceProjectSelection(workspace,profile,localProjectID);
  if(owner===null||owner===undefined)throw fault('Original workspace selection is unavailable.','IDE_WORKSPACE_PROJECT_SOURCE_REQUIRED',503);
  let failed=false,firstCause,result;
  try {
   const selected=sdk.readOriginalIDEWorkspaceProjectSelection(owner);
   const binding=JSON.stringify([selected.projectId,selected.publisherId,selected.projectRevision,selected.catalogRevision]);
   const current=await createOriginalProjectReader({originalSDK:sdk}).readCurrent(selected.projectId,{
    includeService,...(selected.publisherId===null?{}:{publisherId:selected.publisherId}),
   });
   const latest=sdk.readOriginalIDEWorkspaceProjectSelection(owner);
   if(binding!==JSON.stringify([latest.projectId,latest.publisherId,latest.projectRevision,latest.catalogRevision])||
     current.project.project.projectRevision!==selected.projectRevision||current.project.project.catalogRevision!==selected.catalogRevision)
    throw fault('Original workspace mapping changed during the project read.','project_identity_changed',409);
   result=Object.freeze({selection:latest,...current});
  } catch(error) {failed=true;firstCause=error;}
  try {sdk.closeOriginalIDEWorkspaceProjectSelection(owner);}
  catch(cleanupError) {
   if(failed)throw new AggregateError([firstCause,cleanupError],'Original workspace read and cleanup failed.');
   throw cleanupError;
  }
  if(failed)throw firstCause;
  return result;
 }
 return Object.freeze({readCurrent,readWorkspace});
}
