import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require=createRequire(import.meta.url);

test('a liveness listener that cannot start rejects its original operation',{skip:process.platform!=='darwin'},async t=>{
 const root=await mkdtemp('/tmp/yl-');t.after(()=>rm(root,{recursive:true,force:true}));
 const {createBackendLiveness}=require('../../ynx-workbench/lib/cpp-task-liveness.js');
 await assert.rejects(createBackendLiveness({terminalLocation:join},join(root,'missing')),error=>error instanceof Error && error.syscall==='listen' && typeof error.code==='string');
});

test('a listening liveness server error detaches its peer without crashing the backend',{skip:process.platform!=='darwin'},async t=>{
 const root=await mkdtemp('/tmp/yl-');t.after(()=>rm(root,{recursive:true,force:true}));
 const modulePath=fileURLToPath(new URL('../../ynx-workbench/lib/cpp-task-liveness.js',import.meta.url));
 const program=`const net=require('node:net'),path=require('node:path');let server;const original=net.createServer;net.createServer=function(...args){return server=original.apply(this,args)};
 const {createBackendLiveness}=require(process.argv[1]);const root=process.argv[2];
 (async()=>{const lease=await createBackendLiveness({terminalLocation:path.join},root),peer=net.createConnection(lease.socket);peer.on('error',e=>{console.error(e);process.exitCode=8});
 peer.once('connect',()=>peer.write(lease.token+'\\n'));peer.once('data',()=>server.emit('error',Error('injected listener failure')));
 peer.once('close',()=>{lease.close();console.log('original peer detached');});setTimeout(()=>{console.error('peer did not detach');process.exit(9)},2000).unref();
 })().catch(e=>{console.error(e);process.exitCode=10});`;
 const result=spawnSync(process.execPath,['-e',program,modulePath,root],{encoding:'utf8',timeout:4000});
 assert.equal(result.status,0,JSON.stringify({status:result.status,signal:result.signal,stderr:result.stderr,error:result.error?.message}));assert.match(result.stdout,/original peer detached/);
});
