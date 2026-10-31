import test from 'node:test';
import assert from 'node:assert/strict';
import {createOriginalProjectReader} from '../src/original-project-reader.mjs';
const record=()=>({principal:{account:'public-account',deviceId:'public-device',sessionRef:'s',currentRef:'c',accountGeneration:'1',sessionGeneration:'1'},project:{projectId:'A',ownerAccount:'public-account',currentReference:'p',projectRevision:'1',catalogRevision:'1',read:true,publish:false,runtime:false}});
function fixture(){
 const owners=[],calls=[];let reading=0;const value=record();
 const sdk={acquireOriginalIDEProjectAuthority(...args){assert.equal(args.length,0);const o={partial:true};owners.push(o);calls.push(['acquire',o]);return o;},
  readOriginalIDECurrentProject(o,id){assert.equal(o,owners.at(-1));assert.equal(id,'A');calls.push(['project',o]);reading++;return value;},
  readOriginalIDECurrentServiceRegistration(o,id){assert.equal(id,'A');calls.push(['service',o]);return {...value,serviceRegistration:{projectId:'A'}};},
  readOriginalIDECurrentPublisher(o,id,pub){assert.equal(id,'A');assert.equal(pub,'publisher-A');calls.push(['publisher',o]);return {...value,publisher:{publisherId:pub,revoked:false,keyRole:'ide-artifact-publisher'},publisherOriginal:Uint8Array.of(1)};},
  closeOriginalIDEProjectAuthority(o){assert.equal(o,owners.at(-1));calls.push(['close',o]);}};
 return {sdk,owners,calls,value};
}
test('same original partial, current project/service/publisher reads and one close; reopen acquires fresh owner and creates no grant',async()=>{
 const h=fixture(),reader=createOriginalProjectReader({originalSDK:h.sdk});const result=await reader.readCurrent('A',{includeService:true,publisherId:'publisher-A'});
 assert.equal(result.project,h.value);assert.equal(result.publisher.publisher.publisherId,'publisher-A');assert.equal(result.project.project.publish,false);assert.deepEqual(Object.keys(result),['project','service','publisher']);
 assert.deepEqual(h.calls.map(x=>x[0]),['acquire','project','service','publisher','project','close']);await reader.readCurrent('A');assert.equal(h.owners.length,2);assert.notEqual(h.owners[0],h.owners[1]);
});
test('read failure including falsy cause closes same partial once without reacquisition',async()=>{
 for(const cause of [false,undefined,Error('IDE_PROJECT_DEDICATED_SOURCE_REQUIRED')]){const h=fixture();h.sdk.readOriginalIDECurrentProject=()=>{throw cause;};let rejected=false;try{await createOriginalProjectReader({originalSDK:h.sdk}).readCurrent('A');}catch(error){rejected=true;assert.equal(error,cause);}assert.equal(rejected,true);assert.equal(h.owners.length,1);assert.equal(h.calls.filter(x=>x[0]==='close').length,1);}
});
test('cleanup failure never returns data and retains both original failures',async()=>{
 const h=fixture(),original=Error('revoked'),cleanup=Error('UNKNOWN cleanup');h.sdk.readOriginalIDECurrentProject=()=>{throw original;};h.sdk.closeOriginalIDEProjectAuthority=()=>{throw cleanup;};await assert.rejects(createOriginalProjectReader({originalSDK:h.sdk}).readCurrent('A'),error=>error instanceof AggregateError&&error.errors[0]===original&&error.errors[1]===cleanup);
 const next=fixture();next.sdk.closeOriginalIDEProjectAuthority=()=>{throw cleanup;};await assert.rejects(createOriginalProjectReader({originalSDK:next.sdk}).readCurrent('A'),error=>error===cleanup);
});
test('changed device/project revision or publisher cannot be returned as restored access',async()=>{
 for(const field of ['device','project','publisher']){const h=fixture();let reads=0;h.sdk.readOriginalIDECurrentProject=()=>{const v=record();if(++reads===2&&field==='device')v.principal.deviceId='other';if(reads===2&&field==='project')v.project.projectRevision='2';return v;};if(field==='publisher')h.sdk.readOriginalIDECurrentPublisher=()=>({...record(),publisher:{publisherId:'other'}});await assert.rejects(createOriginalProjectReader({originalSDK:h.sdk}).readCurrent('A',{publisherId:'publisher-A'}),{code:'project_identity_changed'});assert.equal(h.calls.filter(x=>x[0]==='close').length,1);}
});
test('missing original implementation or Source remains unavailable, never synthesizes an owner',async()=>{
 await assert.rejects(createOriginalProjectReader({originalSDK:{}}).readCurrent('A'),{code:'IDE_PROJECT_IMPLEMENTATION_NOT_SUPPLIED'});const h=fixture();h.sdk.acquireOriginalIDEProjectAuthority=()=>null;await assert.rejects(createOriginalProjectReader({originalSDK:h.sdk}).readCurrent('A'),{code:'IDE_PROJECT_DEDICATED_SOURCE_REQUIRED'});assert.equal(h.calls.length,0);
});
function workspaceFixture(){
 const h=fixture(),selector={original:true},selected={projectId:'A',publisherId:'publisher-A',projectRevision:'1',catalogRevision:'1',expiresMS:100000};
 Object.assign(h.sdk,{
  acquireOriginalIDEWorkspaceProjectSelection(...args){h.calls.push(['select',selector]);assert.deepEqual(args,['/public/workspace','/public/profile','local-id']);return selector;},
  readOriginalIDEWorkspaceProjectSelection(owner){assert.equal(owner,selector);h.calls.push(['selection',owner]);return selected;},
  closeOriginalIDEWorkspaceProjectSelection(owner){assert.equal(owner,selector);h.calls.push(['close-selection',owner]);},
 });return {...h,selector,selected};
}
const workspaceInput=()=>({workspaceCanonicalAbsolutePath:'/public/workspace',profileCanonicalAbsolutePath:'/public/profile',localProjectID:'local-id'});
test('workspace uses original Native mapping rather than local ID and releases both same owners after fresh reads',async()=>{
 const h=workspaceFixture(),input=workspaceInput();const pending=createOriginalProjectReader({loadSDK:async()=>h.sdk}).readWorkspace(input,{includeService:true});input.localProjectID='different-after-request';const result=await pending;
 assert.equal(result.selection.projectId,'A');assert.equal(result.publisher.publisher.publisherId,'publisher-A');assert.equal(h.calls.filter(x=>x[0]==='select').length,1);assert.deepEqual(h.calls.slice(-3).map(x=>x[0]),['close','selection','close-selection']);
 // A second read is a new original selection and project owner, never a cache.
 await createOriginalProjectReader({originalSDK:h.sdk}).readWorkspace(workspaceInput());assert.equal(h.owners.length,2);
});
test('workspace map change or mismatched revisions fails after releasing project and selector',async()=>{
 for(const mismatch of ['mapping','revision']){const h=workspaceFixture();let reads=0;h.sdk.readOriginalIDEWorkspaceProjectSelection=()=>({...h.selected,...(mismatch==='mapping'&&++reads===2?{projectId:'B'}:{}),...(mismatch==='revision'?{catalogRevision:'2'}:{})});await assert.rejects(createOriginalProjectReader({originalSDK:h.sdk}).readWorkspace(workspaceInput()),{code:'project_identity_changed'});assert.equal(h.calls.filter(x=>x[0]==='close').length,1);assert.equal(h.calls.filter(x=>x[0]==='close-selection').length,1);}
});
test('missing publisher stays absent and caller cannot override canonical project identity',async()=>{
 const h=workspaceFixture();h.selected.publisherId=null;const reader=createOriginalProjectReader({originalSDK:h.sdk});const result=await reader.readWorkspace(workspaceInput());assert.equal(Object.hasOwn(result,'publisher'),false);assert.equal(h.calls.some(x=>x[0]==='publisher'),false);
 const count=h.calls.length;await assert.rejects(reader.readWorkspace({...workspaceInput(),projectId:'attacker-project'}),{code:'project_selection'});assert.equal(h.calls.length,count);
});
test('selector read or nested authority failure preserves first cause and closes only acquired original owners',async()=>{
 for(const nested of [false,true]){const h=workspaceFixture(),cause=Error('original Source missing');if(nested)h.sdk.readOriginalIDECurrentProject=()=>{throw cause;};else h.sdk.readOriginalIDEWorkspaceProjectSelection=()=>{throw cause;};await assert.rejects(createOriginalProjectReader({originalSDK:h.sdk}).readWorkspace(workspaceInput()),error=>error===cause);assert.equal(h.calls.filter(x=>x[0]==='close-selection').length,1);assert.equal(h.owners.length,nested?1:0);assert.equal(h.calls.filter(x=>x[0]==='close').length,nested?1:0);}
});
