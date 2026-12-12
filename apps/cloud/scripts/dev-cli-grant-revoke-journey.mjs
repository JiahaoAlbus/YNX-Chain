// Isolated PUBLIC development-service exercise, not Wallet admission.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {createServer} from 'node:net';
import * as http from 'node:http';
import {open,readFile,writeFile,mkdtemp,chmod,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {observeOriginalAccessReceipt} from '../web/access-original-observation.js';

const [binaryArg,rootArg]=process.argv.slice(2);if(!binaryArg||!rootArg)throw Error('usage: dev-cli-link-journey.mjs ABS_BINARY ISOLATED_ROOT');
const binary=resolve(binaryArg),root=await mkdtemp(join(resolve(rootArg),'PUBLIC-cloud-link-'));await chmod(root,0o700);
const sourceRoot=fileURLToPath(new URL('../../../',import.meta.url)),cli=fileURLToPath(new URL('../client/cloud.mjs',import.meta.url));
const smoke=await readFile(new URL('./canonical-smoke.mjs',import.meta.url),'utf8'),start=smoke.indexOf('const canonical='),end=smoke.indexOf('\nconst cloudToken=');if(start<0||end<0)throw Error('PUBLIC identity fixture unavailable');
const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const port=s.address().port;await new Promise(r=>s.close(r));const base=`http://127.0.0.1:${port}/api/v1`,log=await open(join(root,'server.log'),'a',0o600),exec=promisify(execFile);let child,proxy,token;
const launch=async()=>{child=spawn(binary,['-addr',`127.0.0.1:${port}`,'-data',join(root,'state'),'-dev-wallet','-cloud-ui',join(sourceRoot,'apps/cloud/web')],{cwd:sourceRoot,env:{PATH:'/usr/bin:/bin',TMPDIR:root},stdio:['ignore',log.fd,log.fd]});for(let i=0;i<150;i++){if(child.exitCode!==null)throw Error('service exited');try{if((await fetch(`http://127.0.0.1:${port}/health/live`)).ok)return}catch{}await new Promise(r=>setTimeout(r,100))}throw Error('service not ready')};
const stop=async()=>{if(!child||child.exitCode!==null)return;const exited=once(child,'exit');child.kill('SIGTERM');let timer;try{await Promise.race([exited,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(`service did not drain PID ${child.pid}`)),10000)})]);child=null}finally{clearTimeout(timer)}};
const run=async(endpoint,...args)=>{const {stdout,stderr}=await exec(process.execPath,[cli,...args],{env:{PATH:'/usr/bin:/bin',TMPDIR:root,YNX_CLOUD_API:endpoint,YNX_CLOUD_TOKEN:token,YNX_CLOUD_LOCAL_HTTP:'1'},timeout:30000,maxBuffer:1024*1024});if(stdout.includes(token)||stderr.includes(token))throw Error('session escaped CLI');return JSON.parse(stdout)};
try{
 await launch();const authenticate=Function('crypto','api',smoke.slice(start,end)+'\nreturn authenticate;')(crypto,base);
 const owner=await authenticate('cloud',undefined,['files.read','files.write','permissions.manage']);
 const viewer=await authenticate('cloud','ynx1pppppppppppppppppppppppppppppppp5f3cz',['files.read']);token=owner;
 let puts=0,decisionPuts=0,revokePuts=0,dropped=0,missing=false,listFault='',decisionReadFault='',writeStatus;proxy=http.createServer((req,res)=>{
  const original=req.url.startsWith('/api/v1/share-request-operations/');if(original&&req.method==='GET'&&missing){res.writeHead(404,{'Content-Type':'application/json'}).end('{"error":"PUBLIC observation unavailable"}');return}
  const decision=req.url.startsWith('/api/v1/access-decision-operations/')&&req.method==='PUT',revoke=req.url.startsWith('/api/v1/grant-revoke-operations/')&&req.method==='PUT';
  const drop=(original&&req.method==='PUT'&&++puts===1)||(decision&&++decisionPuts===1)||(revoke&&++revokePuts===1);
  if((listFault==='unavailable'&&req.url.endsWith('/access-requests'))||(decisionReadFault==='unavailable'&&req.method==='GET'&&req.url.startsWith('/api/v1/access-decision-operations/'))){res.writeHead(503,{'Content-Type':'application/json'}).end('{"error":"PUBLIC read unavailable"}');return}
  const upstream=http.request({hostname:'127.0.0.1',port,path:req.url,method:req.method,headers:req.headers,agent:false},reply=>{if(drop){writeStatus=reply.statusCode;reply.resume();reply.once('end',()=>{dropped++;res.destroy()});return}const partial=(listFault==='partial'&&req.url.endsWith('/access-requests'))||(decisionReadFault==='partial'&&req.method==='GET'&&req.url.startsWith('/api/v1/access-decision-operations/')),headers={...reply.headers};if(partial)headers['content-range']='bytes 0-1/2';res.writeHead(partial?206:reply.statusCode,headers);reply.pipe(res)});upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end()});req.pipe(upstream);
 });proxy.listen(0,'127.0.0.1');await once(proxy,'listening');const endpoint=`http://127.0.0.1:${proxy.address().port}/api/v1`;
 const file=join(root,'source.txt');await writeFile(file,'PUBLIC share request content\n',{mode:0o600});const upload=await run(endpoint,'upload',file,join(root,'upload.json'));
 const cap=join(root,'cap.json'),expiry=new Date(Date.now()+600000).toISOString();const link=await run(endpoint,'link-create-original',upload.objectID,expiry,cap);assert.equal(link.outcome,'COMMITTED');
 const capData=JSON.parse(await readFile(cap,'utf8')),receipt=join(root,'request.json');token=viewer;let failure;try{await run(endpoint,'share-request-original',upload.objectID,cap,receipt)}catch(e){failure=e}assert.ok(failure);assert.equal(JSON.parse(failure.stderr).outcome,'UNKNOWN');assert.equal(writeStatus,200);assert.equal(dropped,1);assert.equal(puts,1);
 const raw=await readFile(receipt,'utf8'),saved=JSON.parse(raw);assert.equal(saved.state,'UNKNOWN');assert.ok(!raw.includes(capData.token)&&!raw.includes(owner)&&!raw.includes(viewer));
 missing=true;failure=undefined;try{await run(endpoint,'share-request-observe',receipt)}catch(e){failure=e}assert.equal(JSON.parse(failure.stderr).outcome,'UNKNOWN');assert.equal(puts,1);missing=false;
 await stop();await launch();const observed=await run(endpoint,'share-request-original',upload.objectID,cap,receipt);assert.equal(observed.outcome,'COMMITTED');assert.equal(observed.requestID,saved.requestID);assert.equal(puts,1);
 await assert.rejects(run(endpoint,'access-requests',upload.objectID),e=>JSON.parse(e.stderr).status===403);
 token=owner;const requests=await run(endpoint,'access-requests',upload.objectID);assert.equal(requests.length,1);assert.equal(requests[0].id,observed.accessRequestID);assert.equal(requests[0].objectId,upload.objectID);assert.equal(requests[0].status,'pending');
 listFault='unavailable';await assert.rejects(run(endpoint,'access-requests',upload.objectID),e=>JSON.parse(e.stderr).status===503);listFault='partial';await assert.rejects(run(endpoint,'access-requests',upload.objectID),e=>JSON.parse(e.stderr).outcome==='UNKNOWN');listFault='';
 const decisionFile=join(root,'decision.json');token=viewer;await assert.rejects(run(endpoint,'access-decision-original',upload.objectID,observed.accessRequestID,'approved','CONFIRM',decisionFile));await assert.rejects(stat(decisionFile),{code:'ENOENT'});assert.equal(decisionPuts,0);
 token=owner;await assert.rejects(run(endpoint,'access-decision-original',upload.objectID,observed.accessRequestID,'approved','NO',decisionFile));await assert.rejects(stat(decisionFile),{code:'ENOENT'});
 failure=undefined;try{await run(endpoint,'access-decision-original',upload.objectID,observed.accessRequestID,'approved','CONFIRM',decisionFile)}catch(e){failure=e}assert.ok(failure);assert.equal(JSON.parse(failure.stderr).outcome,'UNKNOWN');assert.equal(decisionPuts,1);
 const decisionSaved=JSON.parse(await readFile(decisionFile,'utf8'));assert.equal(decisionSaved.state,'UNKNOWN');await stop();await launch();
 const decided=await run(endpoint,'access-decision-original',upload.objectID,observed.accessRequestID,'approved','CONFIRM',decisionFile);assert.equal(decided.outcome,'COMMITTED');assert.equal(decided.requestID,decisionSaved.requestID);assert.ok(decided.grantId);assert.equal(decisionPuts,1);
 const webReceipt=JSON.parse(await readFile(decisionFile,'utf8')),webContext={endpoint,token:owner,account:webReceipt.account,objectID:upload.objectID};let current=true;
 const web=()=>observeOriginalAccessReceipt(webReceipt,webContext,()=>current);assert.equal((await web()).decision.grantId,decided.grantId);assert.equal((await web()).currentAccess,'NOT_ASSERTED');
 decisionReadFault='unavailable';assert.equal((await web()).outcome,'UNKNOWN');decisionReadFault='partial';await assert.rejects(web());decisionReadFault='';
 const readOnly=await authenticate('cloud',undefined,['files.read']);await assert.rejects(observeOriginalAccessReceipt(webReceipt,{...webContext,token:readOnly},()=>true));current=false;await assert.rejects(web());current=true;
 assert.equal((await run(endpoint,'access-decision-observe',decisionFile)).grantId,decided.grantId);token=viewer;assert.equal((await run(endpoint,'get',upload.objectID)).id,upload.objectID);
 token=owner;const second=await run(endpoint,'grant-original',upload.objectID,'ynx1pppppppppppppppppppppppppppppppp5f3cz','viewer','none',join(root,'second-grant.json'));assert.equal(second.outcome,'COMMITTED');assert.ok(second.grantId);assert.notEqual(second.grantId,decided.grantId);
 const revokeFile=join(root,'revoke.json');token=viewer;await assert.rejects(run(endpoint,'grant-revoke-original',upload.objectID,decided.grantId,'CONFIRM',revokeFile));await assert.rejects(stat(revokeFile),{code:'ENOENT'});assert.equal(revokePuts,0);
 token=owner;await assert.rejects(run(endpoint,'grant-revoke-original',upload.objectID,decided.grantId,'NO',revokeFile));await assert.rejects(stat(revokeFile),{code:'ENOENT'});
 failure=undefined;try{await run(endpoint,'grant-revoke-original',upload.objectID,decided.grantId,'CONFIRM',revokeFile)}catch(e){failure=e}assert.ok(failure);assert.equal(JSON.parse(failure.stderr).outcome,'UNKNOWN');assert.equal(revokePuts,1);
 const savedRevoke=JSON.parse(await readFile(revokeFile,'utf8'));assert.equal(savedRevoke.state,'UNKNOWN');await stop();await launch();const first=await run(endpoint,'grant-revoke-original',upload.objectID,decided.grantId,'CONFIRM',revokeFile);assert.equal(first.outcome,'COMMITTED');assert.equal(first.requestID,savedRevoke.requestID);assert.equal(revokePuts,1);
 token=viewer;assert.equal((await run(endpoint,'get',upload.objectID)).id,upload.objectID);token=owner;const secondResult=await run(endpoint,'grant-revoke-original',upload.objectID,second.grantId,'CONFIRM',join(root,'second-revoke.json'));assert.equal(secondResult.outcome,'COMMITTED');assert.equal(revokePuts,2);assert.equal((await run(endpoint,'grant-revoke-observe',revokeFile)).requestID,savedRevoke.requestID);
 token=viewer;await assert.rejects(run(endpoint,'get',upload.objectID),e=>[403,404].includes(JSON.parse(e.stderr).status));token=owner;
 assert.equal((await run(endpoint,'link-cancel-original',cap)).outcome,'REVOKED');token=viewer;const after=await run(endpoint,'share-request-observe',receipt);assert.equal(after.requestID,saved.requestID);assert.equal(after.accessRequestID,observed.accessRequestID);assert.equal(puts,1);
 console.log(JSON.stringify({outcome:'PASS',boundary:'PUBLIC dev-wallet; actual service and CLI; Web observer function',root,writeStatus,dropped,requestPuts:puts,decisionPuts,revokePuts,coldRestarts:3,singleGrantIsolation:true,ownerList:true,viewerDenied:true,webReadOnly:true,webScopeAndStaleRejected:true,unavailableAndPartialRejected:true,revokedOriginalStillObservable:true}));
}finally{if(proxy)await new Promise((resolve,reject)=>proxy.close(error=>error?reject(error):resolve()));await stop();await log.close()}
