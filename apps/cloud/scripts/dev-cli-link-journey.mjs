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

const [binaryArg,rootArg]=process.argv.slice(2);if(!binaryArg||!rootArg)throw Error('usage: dev-cli-link-journey.mjs ABS_BINARY ISOLATED_ROOT');
const binary=resolve(binaryArg),root=await mkdtemp(join(resolve(rootArg),'PUBLIC-cloud-link-'));await chmod(root,0o700);
const sourceRoot=fileURLToPath(new URL('../../../',import.meta.url)),cli=fileURLToPath(new URL('../client/cloud.mjs',import.meta.url));
const smoke=await readFile(new URL('./canonical-smoke.mjs',import.meta.url),'utf8'),start=smoke.indexOf('const canonical='),end=smoke.indexOf('\nconst cloudToken=');if(start<0||end<0)throw Error('PUBLIC identity fixture unavailable');
const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const port=s.address().port;await new Promise(r=>s.close(r));const base=`http://127.0.0.1:${port}/api/v1`,log=await open(join(root,'server.log'),'a',0o600),exec=promisify(execFile);let child,proxy,token;
const launch=async()=>{child=spawn(binary,['-addr',`127.0.0.1:${port}`,'-data',join(root,'state'),'-dev-wallet','-cloud-ui',join(sourceRoot,'apps/cloud/web')],{cwd:sourceRoot,env:{PATH:'/usr/bin:/bin',TMPDIR:root},stdio:['ignore',log.fd,log.fd]});for(let i=0;i<150;i++){if(child.exitCode!==null)throw Error('service exited');try{if((await fetch(`http://127.0.0.1:${port}/health/live`)).ok)return}catch{}await new Promise(r=>setTimeout(r,100))}throw Error('service not ready')};
const stop=async()=>{if(!child||child.exitCode!==null)return;const exited=once(child,'exit');child.kill('SIGTERM');let timer;try{await Promise.race([exited,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(`service did not drain PID ${child.pid}`)),10000)})]);child=null}finally{clearTimeout(timer)}};
const run=async(endpoint,...args)=>{const {stdout,stderr}=await exec(process.execPath,[cli,...args],{env:{PATH:'/usr/bin:/bin',TMPDIR:root,YNX_CLOUD_API:endpoint,YNX_CLOUD_TOKEN:token,YNX_CLOUD_LOCAL_HTTP:'1'},timeout:30000,maxBuffer:1024*1024});if(stdout.includes(token)||stderr.includes(token))throw Error('session escaped CLI');return JSON.parse(stdout)};
try{
 await launch();const authenticate=Function('crypto','api',smoke.slice(start,end)+'\nreturn authenticate;')(crypto,base);token=await authenticate('cloud',undefined,['files.read','files.write','permissions.manage']);
 let creates=0,cancels=0,shareReads=0,dropped=0,status;proxy=http.createServer((req,res)=>{
  const original=req.method==='POST'&&/\/objects\/[^/]+\/links\/original\/[^/]+$/.test(req.url),cancel=req.method==='POST'&&/\/links\/original\/[^/]+\/cancel$/.test(req.url);if(original)creates++;if(cancel)cancels++;if(req.method==='GET'&&req.url.startsWith('/api/v1/shares/'))shareReads++;
  const upstream=http.request({hostname:'127.0.0.1',port,path:req.url,method:req.method,headers:req.headers,agent:false},reply=>{
   if(original&&creates===1){status=reply.statusCode;reply.resume();reply.once('end',()=>{dropped++;res.destroy()});return}res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);
  });upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end()});req.pipe(upstream);
 });proxy.listen(0,'127.0.0.1');await once(proxy,'listening');const endpoint=`http://127.0.0.1:${proxy.address().port}/api/v1`;
 const bytes=Buffer.from('PUBLIC isolated share content\n'),source=join(root,'source.txt');await writeFile(source,bytes,{mode:0o600});const upload=await run(endpoint,'upload',source,join(root,'upload-receipt.json'));assert.equal(upload.outcome,'COMMITTED');
 const custody=join(root,'capability.json'),expiry=new Date(Date.now()+600000).toISOString();assert.equal((await run(endpoint,'link-prepare-original',upload.objectID,expiry,custody)).outcome,'PREPARED');
 const prepared=JSON.parse(await readFile(custody,'utf8'));assert.equal((await stat(custody)).mode&0o077,0);let failure;try{await run(endpoint,'link-create-original',upload.objectID,expiry,custody)}catch(e){failure=e}assert.ok(failure);assert.equal(JSON.parse(failure.stderr).outcome,'UNKNOWN');assert.equal(status,200);assert.equal(dropped,1);assert.equal(creates,1);
 const entered=JSON.parse(await readFile(custody,'utf8'));assert.equal(entered.state,'UNKNOWN');assert.equal(entered.requestID,prepared.requestID);assert.equal(entered.token,prepared.token);
 const early=join(root,'early.txt');await assert.rejects(run(endpoint,'link-download',custody,early));await assert.rejects(stat(early),{code:'ENOENT'});
 await stop();await launch();const observed=await run(endpoint,'link-reconcile-original',custody);assert.equal(observed.outcome,'COMMITTED');assert.equal(observed.requestID,prepared.requestID);assert.ok(observed.linkID);assert.equal(creates,1);
 const output=join(root,'shared.txt');assert.equal((await run(endpoint,'link-download',custody,output)).outcome,'VERIFIED');assert.deepEqual(await readFile(output),bytes);
 const recipient=join(root,'recipient-original-capability.json');await writeFile(recipient,await readFile(custody),{mode:0o600});
 const cancelled=await run(endpoint,'link-cancel-original',custody);assert.equal(cancelled.outcome,'REVOKED');assert.equal(cancelled.requestID,prepared.requestID);assert.equal(cancels,1);
 await stop();await launch();const revoked=await run(endpoint,'link-reconcile-original',custody);assert.equal(revoked.outcome,'REVOKED');assert.equal(revoked.requestID,prepared.requestID);assert.equal(revoked.linkID,observed.linkID);assert.equal(creates,1);assert.equal(cancels,1);
 const denied=join(root,'denied.txt');await assert.rejects(run(endpoint,'link-download',custody,denied));await assert.rejects(stat(denied),{code:'ENOENT'});
 const beforeDenied=shareReads;let deniedError;try{await run(endpoint,'link-download',recipient,join(root,'recipient-denied.txt'))}catch(e){deniedError=e}assert.ok(deniedError);assert.ok([403,404].includes(JSON.parse(deniedError.stderr).status));assert.ok(shareReads>beforeDenied);await assert.rejects(stat(join(root,'recipient-denied.txt')),{code:'ENOENT'});
 console.log(JSON.stringify({outcome:'PASS',boundary:'PUBLIC dev-wallet; private CLI custody only',root,createResponseStatus:status,dropped,createPosts:creates,cancelPosts:cancels,coldRestarts:2,originalRecovered:true,revokedAfterCold:true,serverDeniedRecipient:true,verifiedBytes:bytes.length}));
}finally{if(proxy)await new Promise((resolve,reject)=>proxy.close(error=>error?reject(error):resolve()));await stop();await log.close()}
