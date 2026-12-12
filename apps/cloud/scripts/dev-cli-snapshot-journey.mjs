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
 let advertise=true,partial=false,lists=0;proxy=http.createServer((req,res)=>{if(req.method==='GET'&&req.url.startsWith('/api/v1/objects?'))lists++;const upstream=http.request({hostname:'127.0.0.1',port,path:req.url,method:req.method,headers:req.headers,agent:false},reply=>{const headers={...reply.headers};if(!advertise&&req.url==='/api/v1/session')delete headers['x-cloud-object-protocols'];const altered=partial&&req.url.startsWith('/api/v1/objects?');if(altered)headers['content-range']='bytes 0-1/2';res.writeHead(altered?206:reply.statusCode,headers);reply.pipe(res)});upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end()});req.pipe(upstream)});proxy.listen(0,'127.0.0.1');await once(proxy,'listening');const endpoint=`http://127.0.0.1:${proxy.address().port}/api/v1`;
 for(const name of ['a','b']){const path=join(root,name+'.txt');await writeFile(path,'PUBLIC '+name,{mode:0o600});assert.equal((await run(endpoint,'upload',path,join(root,name+'.json'))).outcome,'COMMITTED')}
 const legacy=await run(endpoint,'list','','','1');assert.equal(legacy.items.length,1);assert.ok(legacy.nextCursor);
 advertise=false;const prior=lists;await assert.rejects(run(endpoint,'list','','','1','begin'));assert.equal(lists,prior);
 advertise=true;const first=await run(endpoint,'list','','','1','begin');assert.equal(first.items.length,1);assert.match(first.snapshot,/^v1_[0-9a-f]{64}$/);assert.ok(first.nextCursor);
 partial=true;await assert.rejects(run(endpoint,'list','',first.nextCursor,'1',first.snapshot));partial=false;
 advertise=false;const beforeNext=lists;await assert.rejects(run(endpoint,'list','',first.nextCursor,'1',first.snapshot));assert.equal(lists,beforeNext);advertise=true;
 const second=await run(endpoint,'list','',first.nextCursor,'1',first.snapshot);assert.equal(second.items.length,1);assert.equal(second.snapshot,first.snapshot);assert.notEqual(second.items[0].id,first.items[0].id);
 const third=join(root,'c.txt');await writeFile(third,'PUBLIC c',{mode:0o600});await run(endpoint,'upload',third,join(root,'c.json'));
 let failure;try{await run(endpoint,'list','',first.nextCursor,'1',first.snapshot)}catch(e){failure=e}assert.ok(failure);assert.equal(JSON.parse(failure.stderr).status,409);
 console.log(JSON.stringify({outcome:'PASS',boundary:'PUBLIC dev-wallet; actual CLI/service',root,legacy:true,missingProtocolNoList:true,disappearedProtocolNoList:true,partialResponseRejected:true,snapshotPages:2,changedStatus:409}));
}finally{if(proxy)await new Promise((resolve,reject)=>proxy.close(error=>error?reject(error):resolve()));await stop();await log.close()}
