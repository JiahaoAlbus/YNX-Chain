import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
const require=createRequire(import.meta.url);
async function run(executable,args,env,cwd){return new Promise((resolve,reject)=>{const child=spawn(executable,args,{env,cwd,stdio:'pipe',windowsHide:true});let output='';child.stdout.on('data',v=>output+=v);child.stderr.on('data',v=>output+=v);child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal,output}));});}
test('Windows owner compiles and exercises authenticated original-task recovery',{skip:process.platform!=='win32',timeout:180000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-win-owner-ci-')),project=fileURLToPath(new URL('../../../desktop/windows-tests/task-pipe/TaskPipe.Tests.csproj',import.meta.url)),worker=fileURLToPath(new URL('../../ynx-workbench/lib/cpp-conpty-worker.cjs',import.meta.url)),dotnet=process.env.YNX_DOTNET || 'dotnet';let success=false;
 t.after(async()=>{if(success)await rm(root,{recursive:true,force:true});else t.diagnostic('Original failed build evidence retained at '+root);});
 const env={...process.env,DOTNET_GENERATE_ASPNET_CERTIFICATE:'false',DOTNET_CLI_TELEMETRY_OPTOUT:'1',YNX_CONPTY_TEST_NODE:process.execPath,YNX_CONPTY_TEST_WORKER:worker,YNX_CONPTY_TEST_PTY:require.resolve('node-pty'),YNX_HTTP_BRIDGE_TEST_NODE:process.execPath,YNX_HTTP_BRIDGE_TEST_SOURCE:fileURLToPath(new URL('../../ynx-workbench/lib/windows-http-stream-bridge.cjs',import.meta.url))};
 const build=await run(dotnet,['build',project,'--configuration','Release','-p:BaseOutputPath='+join(root,'bin')+sep,'-p:BaseIntermediateOutputPath='+join(root,'obj')+sep,'-clp:ErrorsOnly'],env,process.cwd());assert.equal(build.code,0,build.output);
 const result=await run(dotnet,[join(root,'bin','Release','net8.0','TaskPipe.Tests.dll')],env,process.cwd());assert.equal(result.code,0,result.output);assert.match(result.output,/Native mux and real Node HTTP backend exchanged an original browser request/);assert.match(result.output,/Windows suspended process has the original project AppContainer token/);assert.match(result.output,/Windows AppContainer inherited the scoped project and task channels/);assert.match(result.output,/Windows isolated worker and its original child share the task AppContainer/);assert.match(result.output,/Unverified task admission remained closed while original recovery stayed available/);assert.match(result.output,/Unverified original task target stayed unknown without a target record/);assert.match(result.output,/Windows interrupted save recovery retained conflicts and restored the original backup/);assert.match(result.output,/Native project broker and Node client exchanged the same original save/);assert.match(result.output,/Native task relay and Node client preserved the same original operation/);assert.match(result.output,/Task relay preserved an uncertain original acknowledgement without retry/);assert.match(result.output,/Authenticated reconnect recovered the same real PTY/);success=true;
});
