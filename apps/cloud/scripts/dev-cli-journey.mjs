// Local-only PUBLIC development journey; never a production Wallet admission.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {createServer} from 'node:net';
import * as http from 'node:http';
import {open,readFile,writeFile,mkdtemp,chmod} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const [binaryArg,rootArg,packagedCLI]=process.argv.slice(2);if(!binaryArg||!rootArg)throw Error('usage: dev-cli-journey.mjs ABS_BINARY EXISTING_ISOLATED_ROOT [PACKAGED_CLI]');
const binary=resolve(binaryArg),root=await mkdtemp(join(resolve(rootArg),'PUBLIC-cloud-journey-'));await chmod(root,0o700);
const sourceRoot=fileURLToPath(new URL('../../../',import.meta.url)),cliPath=fileURLToPath(new URL('../client/cloud.mjs',import.meta.url)),smokePath=fileURLToPath(new URL('./canonical-smoke.mjs',import.meta.url));
const smoke=await readFile(smokePath,'utf8'),start=smoke.indexOf('const canonical='),end=smoke.indexOf('\nconst cloudToken=');if(start<0||end<0)throw Error('Original PUBLIC smoke identity unavailable');
const socket=createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');const port=socket.address().port;await new Promise(r=>socket.close(r));const base=`http://127.0.0.1:${port}/api/v1`,runFile=promisify(execFile),log=await open(join(root,'server.log'),'a',0o600);let child;
const launch=async()=>{child=spawn(binary,['-addr',`127.0.0.1:${port}`,'-data',join(root,'state'),'-dev-wallet','-cloud-ui',join(sourceRoot,'apps/cloud/web')],{cwd:sourceRoot,env:{PATH:'/usr/bin:/bin',TMPDIR:root},stdio:['ignore',log.fd,log.fd]});for(let i=0;i<150;i++){if(child.exitCode!==null)throw Error(`PUBLIC service exited before ready: ${child.exitCode}`);try{const r=await fetch(`http://127.0.0.1:${port}/health/live`);if(r.ok)return}catch{}await new Promise(r=>setTimeout(r,100))}throw Error('PUBLIC service did not become ready')};
const stop=async()=>{if(!child||child.exitCode!==null)return;const exited=once(child,'exit');child.kill('SIGTERM');let timeout;try{await Promise.race([exited,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error(`PUBLIC service did not drain PID ${child.pid}`)),10000)})]);child=null}finally{clearTimeout(timeout)}};
let token,proxy;
const call=async(path)=>{const response=await fetch(base+path,{headers:{Authorization:`Bearer ${token}`},cache:'no-store',redirect:'error'});if(!response.ok)throw Error(`PUBLIC read HTTP ${response.status}`);return response.json()};
const runAt=async(endpoint,...args)=>{const {stdout,stderr}=await runFile(packagedCLI?resolve(packagedCLI):process.execPath,packagedCLI?args:[cliPath,...args],{env:{PATH:'/usr/bin:/bin',TMPDIR:root,YNX_CLOUD_API:endpoint,YNX_CLOUD_TOKEN:token,YNX_CLOUD_LOCAL_HTTP:'1'},timeout:30000,maxBuffer:1024*1024});if(stderr.includes(token)||stdout.includes(token))throw Error('PUBLIC session token appeared in CLI output');return JSON.parse(stdout)};
const run=(...args)=>runAt(base,...args);
try{
 await launch();
 const webBase=new URL('/cloud/api/v1',base).href;
 const authenticate=Function('crypto','api',smoke.slice(start,end)+'\nreturn authenticate;')(crypto,webBase);token=await authenticate('cloud',undefined,['audit.read','files.read','files.write']);
 const session=await run('session-status');assert.equal(session.outcome,'ACTIVE');assert.equal(session.session.product,'cloud');assert.ok(session.session.scopes.includes('files.write'));
 const folder=await run('folder-original','PUBLIC project',join(root,'folder-receipt.json'));assert.equal(folder.outcome,'COMMITTED');
 const bytes=Buffer.from('PUBLIC isolated CLI service journey\n'),source=join(root,'source.txt'),receipt=join(root,'upload-receipt.json'),output=join(root,'download.txt'),downloadReceipt=join(root,'download-receipt.json');await writeFile(source,bytes,{mode:0o600});
 const uploaded=await run('upload',source,receipt,folder.objectId),id=uploaded.objectID;assert.ok(id);const saved=JSON.parse(await readFile(receipt,'utf8'));assert.equal(saved.state,'COMMITTED');assert.ok(!JSON.stringify(saved).includes(token));
 const webDownload=await fetch(webBase+'/objects/'+encodeURIComponent(id)+'/content',{headers:{Authorization:`Bearer ${token}`},redirect:'error',cache:'no-store'});
 assert.equal(webDownload.status,200);assert.deepEqual(Buffer.from(await webDownload.arrayBuffer()),bytes);
 const list=await run('list',folder.objectId);assert.ok(list.items.some(item=>item.id===id));assert.equal((await run('get',id)).id,id);const op=await run('operation',saved.requestID);assert.equal(op.outcome,'COMMITTED');assert.equal(op.objectId,id);
 const download=await run('download-original',id,output,downloadReceipt);assert.equal(download.outcome,'VERIFIED');assert.deepEqual(await readFile(output),bytes);assert.equal((await run('versions',id)).length,1);
 const audit=await call('/audit');assert.ok(audit.some(event=>event.action==='object.create'&&event.objectId===id));const before=await readFile(join(root,'server.log'),'utf8');const count=s=>s.split('\n').filter(line=>line.includes('"method":"POST"')&&line.includes('"route":"/api/v1/objects"')).length;
 await stop();await launch();assert.equal((await run('session-status')).session.product,'cloud');const recovered=await run('upload',source,receipt,folder.objectId);assert.equal(recovered.outcome,'COMMITTED');assert.equal(recovered.objectId,id);assert.equal((await run('operation',saved.requestID)).objectId,id);assert.equal((await run('download-original',id,output,downloadReceipt)).outcome,'VERIFIED');assert.deepEqual(await readFile(output),bytes);
 const afterAudit=await call('/audit');assert.equal(afterAudit.filter(event=>event.action==='object.create'&&event.objectId===id).length,1);const after=await readFile(join(root,'server.log'),'utf8');assert.equal(count(after),count(before));
 // The proxy is only a fault injector: the actual service receives and commits
 // the original POST, then its complete successful response is discarded.
 let armed=true,dropped=0,proxyPosts=0,upstreamStatus;
 proxy=http.createServer((req,res)=>{
  const target=req.method==='POST'&&req.url==='/api/v1/objects';if(target)proxyPosts++;
  const upstream=http.request({hostname:'127.0.0.1',port,path:req.url,method:req.method,headers:req.headers,agent:false},reply=>{
   if(target&&armed){armed=false;upstreamStatus=reply.statusCode;reply.resume();reply.once('end',()=>{dropped++;res.destroy()});return}
   res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);
  });
  upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end()});req.pipe(upstream);
 });
 proxy.listen(0,'127.0.0.1');await once(proxy,'listening');const proxyBase=`http://127.0.0.1:${proxy.address().port}/api/v1`;
 const lostSource=join(root,'lost-response.txt'),lostReceipt=join(root,'lost-response-receipt.json'),lostBytes=Buffer.from('PUBLIC lost response\n');await writeFile(lostSource,lostBytes,{mode:0o600});
 let lostFailure;try{await runAt(proxyBase,'upload',lostSource,lostReceipt,folder.objectId)}catch(error){lostFailure=error}
 assert.ok(lostFailure,'CLI must fail after its successful response is lost');assert.equal(upstreamStatus,201);assert.equal(dropped,1);assert.equal(proxyPosts,1);
 const lostSaved=JSON.parse(await readFile(lostReceipt,'utf8'));assert.equal(lostSaved.state,'SUBMITTED');assert.ok(lostSaved.requestID);
 const preCold=await runAt(proxyBase,'operation',lostSaved.requestID);assert.equal(preCold.outcome,'COMMITTED');assert.ok(preCold.objectId);
 assert.equal((await call('/audit')).filter(event=>event.action==='object.create'&&event.objectId===preCold.objectId).length,1);
 await stop();await launch();const lostRecovered=await runAt(proxyBase,'upload',lostSource,lostReceipt,folder.objectId);assert.equal(lostRecovered.outcome,'COMMITTED');assert.equal(lostRecovered.objectId,preCold.objectId);assert.equal(proxyPosts,1);
 const recoveredSaved=JSON.parse(await readFile(lostReceipt,'utf8'));assert.equal(recoveredSaved.state,'COMMITTED');assert.equal(recoveredSaved.requestID,lostSaved.requestID);assert.equal(recoveredSaved.objectID,preCold.objectId);
 const lostDownload=join(root,'lost-response-download.txt');assert.equal((await runAt(proxyBase,'download-original',preCold.objectId,lostDownload,join(root,'lost-download-receipt.json'))).outcome,'VERIFIED');assert.deepEqual(await readFile(lostDownload),lostBytes);assert.equal(proxyPosts,1);
 assert.equal((await call('/audit')).filter(event=>event.action==='object.create'&&event.objectId===preCold.objectId).length,1);
 console.log(JSON.stringify({outcome:'PASS',boundary:'isolated PUBLIC dev-wallet; no real admission',root,originalRecovered:true,verifiedBytes:bytes.length,createPostsBefore:count(before),createPostsAfter:count(after),auditEvents:afterAudit.length,lostResponse:{upstreamStatus,dropped,createPosts:proxyPosts,originalRecoveredAfterCold:true}}));
}finally{if(proxy)await new Promise((resolve,reject)=>proxy.close(error=>error?reject(error):resolve()));await stop();await log.close()}
