import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,lstat,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createServer,connect} from 'node:net';
import {createOriginalIDEHeldRead} from '../services/codeoss-service/src/original-held-session-read.mjs';
import {createOriginalProjectReader} from '../services/codeoss-service/src/original-project-reader.mjs';
import {createProjectServicesHost} from './project-services-host.mjs';
import channel from '../runtime/ynx-workbench/lib/project-services-channel.js';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
async function fixture(t,{cloudCaller=null}={}){
 const root=await mkdtemp(join(tmpdir(),'ynx-project-services-')),workspace=join(root,'workspace'),profile=join(root,'profile');await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});
 t.after(()=>rm(root,{recursive:true,force:true}));const context={id:randomUUID(),workspace,profile},inode=(await lstat(workspace)).ino;
 const calls={acquire:0,close:0,current:0,projects:0,selections:[],proof:0},state={account:'PUBLIC_ACCOUNT',revision:1,gate:null,refuse:false};
 const held=createOriginalIDEHeldRead({originalSDK:{async acquireOriginalIDEHeldSessionRead(){calls.acquire++;return {failed:false,errorPresent:false,cleanupOnly:false,error:null,owner:Object.freeze({async assertCurrent(){calls.current++;if(state.gate){const g=state.gate;state.gate=null;g.enter.resolve();await g.release.promise;}if(state.refuse)throw Object.assign(Error('PUBLIC refused'),{code:'PUBLIC_ROOT_NOT_SUPPLIED'});},createBusinessProof(){calls.proof++;throw Error('project metadata does not mint proofs');},retire(){},status(){return {};},async close(){calls.close++;}})};}}});
 const record=()=>({principal:{account:state.account,deviceId:'PUBLIC_DEVICE',sessionRef:'PUBLIC_SESSION',currentRef:'PUBLIC_CURRENT',accountGeneration:1,sessionGeneration:1},project:{projectId:'PUBLIC_CANONICAL',ownerAccount:state.account,currentReference:'PUBLIC_PROJECT_CURRENT',projectRevision:state.revision,catalogRevision:1,read:true,publish:false,runtime:true}});
 const sdk={acquireOriginalIDEWorkspaceProjectSelection(...args){calls.selections.push(args);return {};},readOriginalIDEWorkspaceProjectSelection(){return {projectId:'PUBLIC_CANONICAL',publisherId:null,projectRevision:state.revision,catalogRevision:1};},closeOriginalIDEWorkspaceProjectSelection(){},acquireOriginalIDEProjectAuthority(){return {};},readOriginalIDECurrentProject(){calls.projects++;return record();},readOriginalIDECurrentServiceRegistration(){return {...record(),service:{registrationId:'PUBLIC_SERVICE'}};},readOriginalIDECurrentPublisher(){throw Error('not requested');},closeOriginalIDEProjectAuthority(){}};
 const host=createProjectServicesHost(context,{heldRead:held,projectReader:createOriginalProjectReader({originalSDK:sdk}),cloudCaller,async assertPathCurrent(){assert.equal((await lstat(workspace)).ino,inode);}});
 t.after(()=>host.close().catch(()=>{}));return {host,context,calls,state};
}
test('normal project host is lazy, uses exact OS selection through original reader, and closes one held owner',async t=>{
 const h=await fixture(t);assert.equal(h.calls.acquire,0);const result=await h.host.read('project');assert.equal(result.selection.projectId,'PUBLIC_CANONICAL');
 assert.deepEqual(h.calls.selections[0],[h.context.workspace,h.context.profile,h.context.id]);assert.equal(h.calls.acquire,1);assert.equal(h.calls.proof,0);assert.equal(result.project.project.publish,false);
 await h.host.close();assert.equal(h.calls.close,1);assert.equal(h.host.status().heldRead.closed,true);
});
test('missing Root refuses only protected project action and never produces a proof',async t=>{
 const h=await fixture(t);h.state.refuse=true;await assert.rejects(h.host.read('project'),{code:'PUBLIC_ROOT_NOT_SUPPLIED'});assert.equal(h.calls.proof,0);assert.equal(h.calls.projects,0);await h.host.close();
});
test('cancel during original current discards late result while another project remains usable',async t=>{
 const a=await fixture(t),b=await fixture(t),enter=deferred(),release=deferred();a.state.gate={enter,release};const abort=new AbortController(),pending=a.host.read('project',{},abort.signal);await enter.promise;abort.abort();release.resolve();await assert.rejects(pending,{name:'AbortError'});assert.equal((await b.host.read('project')).selection.projectId,'PUBLIC_CANONICAL');assert.equal(b.host.status().retired,false);
});
test('a changed original project during Cloud observation rejects late data and keeps exact request',async t=>{
 let entered=deferred(),release=deferred(),seen;
 const h=await fixture(t,{cloudCaller:{async observe(ctx,input){seen={ctx,input};entered.resolve();await release.promise;return {PUBLIC:'read only'};}}});
 const input={requestId:'req_PUBLIC_original_operation',view:'logs'},pending=h.host.read('cloud-observation',input);await entered.promise;input.requestId='CHANGED';h.state.revision=2;release.resolve();await assert.rejects(pending,{code:'IDE_PROJECT_IDENTITY_CHANGED'});assert.equal(seen.input.requestId,'req_PUBLIC_original_operation');assert.equal(seen.ctx.originalWorkspace.localProjectID,h.context.id);
});
test('V4 held read never becomes Cloud V5 or a guessed endpoint',async t=>{
 const h=await fixture(t);await assert.rejects(h.host.read('cloud-observation',{requestId:'req_PUBLIC_original_operation',view:'logs'}),{code:'IDE_CLOUD_ORIGINAL_V5_READ_SOURCE_NOT_SUPPLIED'});assert.equal(h.calls.proof,0);assert.equal(h.host.status().NativeAdmission,false);
});
test('project exit retires before late acquisition and waits for actual child cleanup',async t=>{
 const h=await fixture(t),enter=deferred(),release=deferred();h.state.gate={enter,release};const pending=h.host.read('project');await enter.promise;const closed=h.host.close();assert.equal(h.calls.close,0);release.resolve();await assert.rejects(pending);assert.equal((await closed).complete,true);assert.equal(h.calls.close,1);assert.throws(()=>h.host.read('project'),{code:'IDE_PROJECT_SERVICES_RETIRED'});
});
async function pipe(t,host){
 const server=createServer(),accepted=deferred();server.on('connection',socket=>accepted.resolve(socket));await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const socket=connect(server.address().port,'127.0.0.1');await new Promise(r=>socket.once('connect',r));const remote=await accepted.promise,served=channel.serve(remote,host),client=channel.client(socket);
 t.after(async()=>{client.close();await served.close().catch(()=>{});socket.destroy();remote.destroy();await new Promise(r=>server.close(r));});return {client,served};
}
test('actual inherited-pipe protocol carries original current result and explicit errors',async t=>{
 const h=await fixture(t),p=await pipe(t,h.host);assert.equal((await p.client.request('project',{})).selection.projectId,'PUBLIC_CANONICAL');
 await assert.rejects(p.client.request('cloud-observation',{requestId:'req_PUBLIC_original_operation',view:'logs'}),{code:'IDE_CLOUD_ORIGINAL_V5_READ_SOURCE_NOT_SUPPLIED'});
});
test('pipe cancellation rejects late reply without retiring another request',async t=>{
 const h=await fixture(t),p=await pipe(t,h.host),enter=deferred(),release=deferred();h.state.gate={enter,release};const abort=new AbortController(),pending=p.client.request('project',{},abort.signal);await enter.promise;abort.abort();release.resolve();await assert.rejects(pending,{code:'IDE_PROJECT_REQUEST_CANCELLED'});assert.equal((await p.client.request('project',{})).selection.projectId,'PUBLIC_CANONICAL');
});
test('normal Resource server, frontend command, fd8 and parent close are wired in producer source',async()=>{
 const base=new URL('../',import.meta.url),read=path=>readFile(new URL(path,base),'utf8');
 const [launcher,entry,backend,frontend,packager]=await Promise.all(['desktop/local-workbench.mjs','desktop/code-server.mjs','runtime/ynx-workbench/lib/backend-module.js','runtime/ynx-workbench/lib/frontend-module.js','scripts/package-local-macos.sh'].map(read));
 assert.match(launcher,/createProjectServicesHost\(context/);assert.match(launcher,/projectServicesChannel\.serve\(child\.stdio\[8\]/);assert.match(launcher,/await projectPipe.close\(\);\s*walletAdmission\?\.close/);
 assert.match(entry,/await workbench.finishProjectServicesCleanup\(\);\s*retireWallet\(\)/);assert.match(backend,/\/services\/ynx-project-services/);assert.match(backend,/delete env.YNX_PROJECT_SERVICES_PIPE/);assert.match(frontend,/ynx.project.current/);assert.match(frontend,/rpc.read\(id, 'project'/);assert.match(packager,/cp desktop\/project-services-host.mjs/);
});
