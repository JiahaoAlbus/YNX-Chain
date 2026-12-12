import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,rm,stat,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

test('grant requires the original server protocol and an actual expiry before creating a receipt',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'PUBLIC-grant-'));t.after(()=>rm(dir,{recursive:true,force:true}));let puts=0;
 const server=createServer((req,res)=>{if(req.method!=='GET')puts++;res.writeHead(200,{'content-type':'application/json','X-Cloud-Object-Protocols':'access-once-v1'}).end(JSON.stringify({schemaVersion:1,account:'PUBLIC_ACCOUNT',product:'cloud',scopes:['permissions.manage'],issuedAt:'2025-01-01T00:00:00Z',expiresAt:'2099-01-01T00:00:00Z'}));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve))});
 const cli=fileURLToPath(new URL('./cloud.mjs',import.meta.url)),path=join(dir,'receipt.json'),base=`http://127.0.0.1:${server.address().port}/api/v1`;
 const run=expiry=>new Promise(resolve=>execFile(process.execPath,[cli,'grant-original','PUBLIC_OBJECT','PUBLIC_TARGET','editor',expiry,path],{env:{PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,YNX_CLOUD_API:base,YNX_CLOUD_TOKEN:'PUBLIC_TOKEN',YNX_CLOUD_LOCAL_HTTP:'1'}},(error,stdout,stderr)=>resolve({error,stdout,stderr})));
 const noProtocol=await run('none');assert.ok(noProtocol.error);assert.match(noProtocol.stderr,/protocol unavailable/);
 const badDate=await run('2026-02-30T00:00:00Z');assert.ok(badDate.error);assert.match(badDate.stderr,/actual calendar time/);
 assert.equal(puts,0);await assert.rejects(stat(path),{code:'ENOENT'});
});

test('grant-observe reads only the original receipt without target or mutation',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'PUBLIC-grant-observe-'));t.after(()=>rm(dir,{recursive:true,force:true}));let writes=0,mode='committed',sessions=0;
 const selection={action:'grant-create',objectId:'PUBLIC_OBJECT',expectedRevision:'',targetSHA256:'a'.repeat(64),role:'editor',expiresAt:'2099-01-01T00:00:00Z'},grantId='grant_0123456789abcdef01234567';
 const server=createServer((req,res)=>{if(req.method!=='GET')writes++;res.setHeader('content-type','application/json');if(req.url==='/api/v1/session'){sessions++;res.end(JSON.stringify({schemaVersion:1,account:'PUBLIC_ACCOUNT',product:'cloud',scopes:mode==='scope-change'&&sessions>1?['files.write']:['permissions.manage'],issuedAt:'2025-01-01T00:00:00Z',expiresAt:'2099-01-01T00:00:00Z'}));return}if(mode==='missing'){res.writeHead(404).end('{}');return}res.end(JSON.stringify({outcome:'COMMITTED',objectId:'PUBLIC_OBJECT',selection:mode==='different'?{...selection,role:'viewer'}:selection,grantId}));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve))});
 const cli=fileURLToPath(new URL('./cloud.mjs',import.meta.url)),path=join(dir,'receipt.json'),endpoint=`http://127.0.0.1:${server.address().port}/api/v1`;
 const receipt={schemaVersion:1,kind:'object-grant-mutation',endpoint,account:'PUBLIC_ACCOUNT',product:'cloud',selection,requestID:'PUBLIC_original_grant_001',state:'UNKNOWN'};await writeFile(path,JSON.stringify(receipt),{mode:0o600});const original=await readFile(path);
 const run=()=>new Promise(resolve=>execFile(process.execPath,[cli,'grant-observe',path],{env:{PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,YNX_CLOUD_API:endpoint,YNX_CLOUD_TOKEN:'PUBLIC_TOKEN',YNX_CLOUD_LOCAL_HTTP:'1'}},(error,stdout,stderr)=>resolve({error,stdout,stderr})));
 const result=await run();assert.equal(result.error,null,result.stderr);assert.equal(JSON.parse(result.stdout).grantId,grantId);assert.equal(JSON.parse(result.stdout).currentAccess,'NOT_ASSERTED');
 for(const value of ['missing','different','scope-change']){mode=value;sessions=0;const response=await run();assert.ok(response.error);assert.equal(JSON.parse(response.stderr).outcome,'UNKNOWN')}
 assert.equal(writes,0);assert.deepEqual(await readFile(path),original);
});
