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
 await launch();const authenticate=Function('crypto','api',smoke.slice(start,end)+'\nreturn authenticate;')(crypto,base);token=await authenticate('cloud',undefined,['files.read','files.write']);
 let puts=0,restores=0,dropped=0,statuses=[];proxy=http.createServer((req,res)=>{
  const put=req.method==='PUT'&&/\/objects\/[^/]+\/content$/.test(req.url),restore=req.method==='POST'&&/\/objects\/[^/]+\/versions\/\d+\/restore$/.test(req.url);if(put)puts++;if(restore)restores++;
  const upstream=http.request({hostname:'127.0.0.1',port,path:req.url,method:req.method,headers:req.headers,agent:false},reply=>{
   if((put&&puts===1)||(restore&&restores===1)){statuses.push(reply.statusCode);reply.resume();reply.once('end',()=>{dropped++;res.destroy()});return}res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);
  });upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end()});req.pipe(upstream);
 });proxy.listen(0,'127.0.0.1');await once(proxy,'listening');const endpoint=`http://127.0.0.1:${proxy.address().port}/api/v1`;
 const v1=Buffer.from('PUBLIC initial version\n'),v2=Buffer.from('PUBLIC second version\n'),p1=join(root,'v1.txt'),p2=join(root,'v2.txt');await writeFile(p1,v1,{mode:0o600});await writeFile(p2,v2,{mode:0o600});
 const upload=await run(endpoint,'upload',p1,join(root,'upload.json')),id=upload.objectID;assert.equal(upload.outcome,'COMMITTED');assert.equal(upload.revision,'1');
 const putReceipt=join(root,'put.json');let failure;try{await run(endpoint,'put-original',id,'1',p2,putReceipt)}catch(e){failure=e}assert.ok(failure);assert.equal(JSON.parse(failure.stderr).outcome,'UNKNOWN');assert.equal(puts,1);assert.equal(dropped,1);assert.equal(statuses[0],201);
 const putBefore=JSON.parse(await readFile(putReceipt,'utf8'));assert.equal(putBefore.state,'UNKNOWN');
 await stop();await launch();const put=await run(endpoint,'put-original',id,'1',p2,putReceipt);assert.equal(put.outcome,'COMMITTED');assert.equal(put.version,2);assert.equal(put.revision,'2');assert.equal(puts,1);assert.equal((await run(endpoint,'operation',putBefore.requestID)).version,2);
 const historic=join(root,'history-v1.txt');assert.equal((await run(endpoint,'download-original',id,historic,join(root,'history-v1.json'),'1')).outcome,'VERIFIED');assert.deepEqual(await readFile(historic),v1);
 const restoreReceipt=join(root,'restore.json');failure=undefined;try{await run(endpoint,'restore-original',id,'1','2',restoreReceipt)}catch(e){failure=e}assert.ok(failure);assert.equal(JSON.parse(failure.stderr).outcome,'UNKNOWN');assert.equal(restores,1);assert.equal(dropped,2);assert.equal(statuses[1],200);
 const restoreBefore=JSON.parse(await readFile(restoreReceipt,'utf8'));assert.equal(restoreBefore.state,'UNKNOWN');
 await stop();await launch();const restored=await run(endpoint,'restore-original',id,'1','2',restoreReceipt);assert.equal(restored.outcome,'COMMITTED');assert.equal(restored.version,3);assert.equal(restored.revision,'3');assert.equal(restored.selection.historicalVersion,1);assert.equal(restores,1);assert.equal((await run(endpoint,'operation',restoreBefore.requestID)).version,3);
 const list=await run(endpoint,'versions',id);assert.deepEqual(list.map(v=>v.number),[3,2,1]);for(const [version,bytes] of [[1,v1],[2,v2],[3,v1]]){const path=join(root,`verify-v${version}.txt`);assert.equal((await run(endpoint,'download-original',id,path,join(root,`verify-v${version}.json`),String(version))).outcome,'VERIFIED');assert.deepEqual(await readFile(path),bytes)}
 const missing=join(root,'missing.txt');await assert.rejects(run(endpoint,'download',id,missing,'99'));await assert.rejects(stat(missing),{code:'ENOENT'});assert.equal(puts,1);assert.equal(restores,1);
 console.log(JSON.stringify({outcome:'PASS',boundary:'PUBLIC dev-wallet; private CLI receipts only',root,putPosts:puts,restorePosts:restores,dropped,statuses,coldRestarts:2,versions:[3,2,1],verifiedBytes:true,missingRejected:true}));
}finally{if(proxy)await new Promise((resolve,reject)=>proxy.close(error=>error?reject(error):resolve()));await stop();await log.close()}
