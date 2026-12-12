import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,chmod,readFile,stat,rm,writeFile,link,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {CloudObjectClient,bindBytes} from './object-client.mjs';
import {downloadOriginal} from './download-original.mjs';

test('pinned download resumes the same historical bytes across reconnect and rejects scope or destination changes',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'cloud-original-download-'));await chmod(dir,0o700);t.after(()=>rm(dir,{recursive:true,force:true}));
 const old=Buffer.from('PUBLIC selected v1\0'),later=Buffer.from('PUBLIC later v2\0');let current=1,account='PUBLIC_A',mode='drop',metadata=0,requests=[];
 const server=createServer((req,res)=>{
  requests.push(req.method+' '+req.url);
  if(req.url==='/api/v1/session'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({schemaVersion:1,account,product:'cloud',scopes:['files.read'],issuedAt:'2026-11-01T00:00:00Z',expiresAt:'2026-12-01T00:00:00Z'}));return;}
  if(req.url==='/api/v1/objects/PUBLIC_OBJECT'){metadata++;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({id:'PUBLIC_OBJECT',kind:'file',version:current,revision:String(current),binding:bindBytes(current===1?old:later)}));return;}
  if(req.url==='/api/v1/objects/PUBLIC_OBJECT/content?version=1'){
   if(mode==='drop'){req.socket.destroy();return;}
   if(mode==='revoked'){res.writeHead(403).end();return;}
   const b=bindBytes(old);res.setHeader('X-Object-Bytes',b.bytes);res.setHeader('X-Content-SHA3-512',b.sha3_512);res.setHeader('X-Content-SHA512',b.sha512);res.setHeader('X-Object-Version','1');res.end(mode==='corrupt'?Buffer.alloc(old.length,88):old);return;
  }
  res.writeHead(500).end('unexpected selection');
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const endpoint=`http://127.0.0.1:${server.address().port}/api/v1`,file=join(dir,'verified.bin'),receipt=join(dir,'download.json');
 const client=()=>new CloudObjectClient(endpoint,'PUBLIC_session',{allowLoopbackHTTP:true});
 const run=(options={})=>downloadOriginal(client(),endpoint,'PUBLIC_OBJECT',file,receipt,options);
 await assert.rejects(downloadOriginal(client(),'https://different.invalid/api/v1','PUBLIC_OBJECT',file,receipt),/endpoint differs/);assert.equal(requests.length,0);
 let failed;await assert.rejects(run(),e=>{failed=e;return e.outcome==='DOWNLOAD_PENDING';});const selected=JSON.parse(await readFile(receipt,'utf8'));assert.equal(failed.requestID,selected.requestID);assert.equal(selected.selection.version,1);assert.equal(JSON.stringify(selected).includes('PUBLIC_session'),false);await assert.rejects(stat(file),{code:'ENOENT'});
 current=2;mode='corrupt';await assert.rejects(run(),/verification/);await assert.rejects(stat(file),{code:'ENOENT'});assert.deepEqual(JSON.parse(await readFile(receipt,'utf8')).selection,selected.selection);
 const count=requests.length;account='PUBLIC_B';await assert.rejects(run(),/another original/);assert.equal(requests.length,count+1);account='PUBLIC_A';
 await assert.rejects(downloadOriginal(client(),endpoint,'PUBLIC_OBJECT',join(dir,'different.bin'),receipt),/another original/);
 await assert.rejects(run({version:2}),/another original/);
 const stage=file+'.'+selected.requestID+'.download';mode='good';await writeFile(stage,'PUBLIC incomplete staging',{mode:0o600});await assert.rejects(run(),/destination differs/);assert.equal(await readFile(stage,'utf8'),'PUBLIC incomplete staging');await assert.rejects(stat(file),{code:'ENOENT'});await unlink(stage);
 await writeFile(stage,old,{mode:0o600});await link(stage,file);assert.equal((await stat(file)).nlink,2);
 mode='good';const result=await run();assert.equal(result.version,1);assert.equal(result.outcome,'VERIFIED');assert.deepEqual(await readFile(file),old);assert.equal(metadata,1);assert.equal((await stat(file)).nlink,1);await assert.rejects(stat(stage),{code:'ENOENT'});
 await unlink(file);await run();assert.deepEqual(await readFile(file),old);
 await run();assert.deepEqual(await readFile(file),old);
 mode='revoked';await assert.rejects(run(),e=>e.status===403);assert.deepEqual(await readFile(file),old);
 mode='good';await writeFile(file,'PUBLIC unrelated destination');await assert.rejects(run(),/destination/);assert.equal(await readFile(file,'utf8'),'PUBLIC unrelated destination');
 assert.ok(requests.every(r=>r.startsWith('GET ')));assert.ok(!requests.some(r=>r.endsWith('version=2')));
});

test('version selection refuses substituted object identity and ambiguous historical bindings',async t=>{
 let mode='identity',content=0;const b=bindBytes(Buffer.from('PUBLIC history'));
 const server=createServer((req,res)=>{
  res.setHeader('Content-Type','application/json');
  if(req.url.endsWith('/versions')){
   const row={objectId:mode==='foreign-history'?'OTHER':'PUBLIC_OBJECT',number:1,binding:b};res.end(JSON.stringify(mode==='duplicates'?[row,row]:[row]));return;
  }
  if(req.url.includes('/content'))content++;
  res.end(JSON.stringify({id:mode==='identity'?'OTHER':'PUBLIC_OBJECT',kind:'file',version:2,binding:b}));
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const client=new CloudObjectClient(`http://127.0.0.1:${server.address().port}/api/v1`,'PUBLIC_session',{allowLoopbackHTTP:true});
 for(mode of ['identity','foreign-history','duplicates'])await assert.rejects(client.selectDownload('PUBLIC_OBJECT',1));
 mode='good';assert.deepEqual(await client.selectDownload('PUBLIC_OBJECT',1),{objectId:'PUBLIC_OBJECT',version:1,binding:b});assert.equal(content,0);
});
