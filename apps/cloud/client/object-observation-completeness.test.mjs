import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {CloudObjectClient,bindBytes} from './object-client.mjs';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

test('original operation observers reject partial or non-JSON successful responses',async()=>{
 let mode='valid',requests=0;const server=createServer((req,res)=>{requests++;assert.equal(req.method,'GET');const body=JSON.stringify({outcome:'COMMITTED',objectId:'PUBLIC_OBJECT'});res.statusCode=mode==='partial-status'?206:200;res.setHeader('content-type',mode==='wrong-type'?'text/plain':'application/json');if(mode==='partial-status'||mode==='partial-header')res.setHeader('content-range',`bytes 0-${Buffer.byteLength(body)-1}/999`);res.end(body)});server.listen(0,'127.0.0.1');await once(server,'listening');
 try{const client=new CloudObjectClient(`http://127.0.0.1:${server.address().port}/api/v1`,'PUBLIC_TOKEN',{allowLoopbackHTTP:true}),request='PUBLIC_original_request_0001',upload='upload_'+ 'a'.repeat(24),observers=[()=>client.lookupOriginal(request),()=>client.observeOriginalShareRequest(request),()=>client.observeOriginalMultipart(request),()=>client.observeOriginalMultipartPart(request),()=>client.observeMultipartCompletion(upload)];
  for(const observe of observers){mode='valid';assert.equal((await observe()).outcome,'COMMITTED');for(const failure of ['partial-status','partial-header','wrong-type']){mode=failure;await assert.rejects(observe(),error=>error.outcome==='UNKNOWN'&&/original observation.*unavailable/i.test(error.message))}}assert.equal(requests,20);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});

test('actual upload receipt stays submitted after partial recovery and is never resent',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'cloud-public-complete-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'public.txt'),receipt=join(dir,'original.json'),data=Buffer.from('PUBLIC bytes');await writeFile(file,data);let writes=0,requestID='',partial=true;
 const server=createServer(async(req,res)=>{const send=(value,status=200,headers={})=>res.writeHead(status,{'content-type':'application/json',...headers}).end(JSON.stringify(value));if(req.method==='GET'&&req.url==='/api/v1/session')return send({schemaVersion:1,account:'PUBLIC_ACCOUNT',product:'cloud',scopes:['files.write'],issuedAt:'2020-01-01T00:00:00Z',expiresAt:'2099-01-01T00:00:00Z'});if(req.method==='POST'&&req.url==='/api/v1/objects'){writes++;requestID=req.headers['idempotency-key'];for await(const _ of req){}return req.socket.destroy()}if(req.method==='GET'&&req.url===`/api/v1/object-operations/${requestID}`){const view={outcome:'COMMITTED',objectId:'PUBLIC_OBJECT',version:1,kind:'file',binding:bindBytes(data)};return send(view,partial?206:200,partial?{'content-range':'bytes 0-9/999'}:{})}return send({error:'Unexpected route'},500)});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve))});
 const endpoint=`http://127.0.0.1:${server.address().port}/api/v1`,cli=fileURLToPath(new URL('./cloud.mjs',import.meta.url)),run=()=>new Promise(resolve=>execFile(process.execPath,[cli,'upload',file,receipt],{env:{PATH:'/usr/bin:/bin',YNX_CLOUD_API:endpoint,YNX_CLOUD_TOKEN:'PUBLIC_TOKEN',YNX_CLOUD_LOCAL_HTTP:'1'},timeout:25000},(error,stdout,stderr)=>resolve({error,stdout,stderr})));
 const first=await run();assert.ok(first.error);assert.equal(JSON.parse(first.stderr).outcome,'UNKNOWN');const saved=JSON.parse(await readFile(receipt,'utf8'));assert.equal(saved.state,'SUBMITTED');assert.equal(saved.requestID,requestID);
 const second=await run();assert.ok(second.error);assert.equal(JSON.parse(second.stderr).outcome,'UNKNOWN');assert.equal(JSON.parse(await readFile(receipt,'utf8')).state,'SUBMITTED');assert.equal(writes,1);
 partial=false;const third=await run();assert.equal(third.error,null,third.stderr);assert.equal(JSON.parse(third.stdout).objectId,'PUBLIC_OBJECT');assert.equal(JSON.parse(await readFile(receipt,'utf8')).state,'COMMITTED');assert.equal(writes,1);
});
