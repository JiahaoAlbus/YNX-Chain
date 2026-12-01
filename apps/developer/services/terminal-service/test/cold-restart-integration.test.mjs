import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import WebSocket from 'ws';
import { createWorkspaceStore } from '../../workspace-manager/src/store.mjs';
import { createRuntimeProfileService } from '../../runtime-profile-service/src/service.mjs';
import { createTerminalService } from '../src/service.mjs';

const childSource = `
import {createServer} from 'node:http';
const {createWorkspaceStore}=await import(process.env.YNX_TEST_WORKSPACE_MODULE);
const {createRuntimeProfileService}=await import(process.env.YNX_TEST_RUNTIME_MODULE);
const {createTerminalService}=await import(process.env.YNX_TEST_TERMINAL_MODULE);
const ownerForRequest=()=> 'owner-a';
const target='process.on("SIGHUP",()=>process.exit(0));process.on("exit",()=>require("node:fs").writeFileSync(process.env.YNX_TEST_TARGET_EXIT,"done"));console.log("TARGET_READY");setTimeout(()=>process.exit(0),2500)';
const lxd={inventory:async()=>({ready:true}),create:async()=>({}),prepareTerminal:async()=>{},terminalLaunch:()=>({command:process.execPath,args:['-e',target],cwd:process.env.YNX_TEST_ROOT,env:process.env,sandbox:{kind:'fixture'}}),assertTerminalStopped:async()=>{},collectTerminal:async()=>({files:{'main.js':'after'},folders:[]})};
const workspace=createWorkspaceStore({filename:process.env.YNX_TEST_WORKSPACE_DB});
workspace.put('owner-a','project',{expectedRevision:0,idempotencyKey:'fixture-seed-0001',payload:{name:'Fixture',files:{'main.js':'before'},folders:[],open:['main.js'],active:'main.js'}});
const runtime=createRuntimeProfileService({filename:process.env.YNX_TEST_RUNTIME_DB,ownerForRequest,lxd});
const terminal=createTerminalService({root:process.env.YNX_TEST_SCRATCH,workspaceStore:workspace,ownerForRequest,containerTerminalBroker:runtime});
const server=createServer(async(req,res)=>{if(await runtime.handler(req,res))return;if(await terminal.handler(req,res))return;res.writeHead(404).end()});server.on('upgrade',terminal.handleUpgrade);
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
const port=server.address().port;
const response=await fetch('http://127.0.0.1:'+port+'/runtime/profiles/lxd/leases',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({protocolVersion:'ynx-code-runtime/v1',approval:'create-container-once',projectId:'project',image:'ubuntu-24.04'})});
if(!response.ok)throw Error('fixture lease setup failed: '+response.status);
const {runtime:lease}=await response.json();process.send({port,runtimeId:lease.runtimeId});
`;

async function until(check) {
  for (let n = 0; n < 400; n++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw Error('terminal cold-restart fixture timed out');
}

for (const verified of [true, false]) test(`original LXD terminal ${verified ? 'recovers' : 'stays protected without stop proof'} after backend crash`, { timeout: 15000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-cold-restart-'));
  const childFile = join(root, 'backend.mjs'), runtimeDb = join(root, 'runtime.sqlite'), workspaceDb = join(root, 'workspace.sqlite');
  await writeFile(childFile, childSource);
  const child = spawn(process.execPath, [childFile], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...process.env,
    YNX_TEST_ROOT: root, YNX_TEST_TARGET_EXIT: join(root, 'target-exited'), YNX_TEST_SCRATCH: join(root, 'old-scratch'), YNX_TEST_RUNTIME_DB: runtimeDb, YNX_TEST_WORKSPACE_DB: workspaceDb,
    YNX_TEST_WORKSPACE_MODULE: new URL('../../workspace-manager/src/store.mjs', import.meta.url).href,
    YNX_TEST_RUNTIME_MODULE: new URL('../../runtime-profile-service/src/service.mjs', import.meta.url).href,
    YNX_TEST_TERMINAL_MODULE: new URL('../src/service.mjs', import.meta.url).href,
  } });
  let stderr = ''; child.stderr.on('data', value => { stderr += value; });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket, server, runtime, terminal, workspace, targetStarted = false;
  try {
    const info = await new Promise((resolve, reject) => { child.once('message', resolve); child.once('error', reject); child.once('exit', () => reject(Error(`fixture backend exited: ${stderr}`))); });
    const frames = [], address = `127.0.0.1:${info.port}`;
    socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project&runtimeId=${info.runtimeId}`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
    socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
    await until(() => frames.some(value => value.type === 'ready') && frames.some(value => value.type === 'output' && value.data.includes('TARGET_READY')));
    targetStarted = true;
    const sessionId = frames.find(value => value.type === 'ready').sessionId;
    child.kill('SIGKILL'); assert.equal((await exited).signal, 'SIGKILL'); socket.terminate();
    await until(() => existsSync(join(root, 'target-exited')));
    const events = [], lxd = {
      inventory: async () => ({ ready: true }),
      assertTerminalStopped: async context => { events.push(['stop', context.terminalIdentity.sessionId]); if (!verified) throw Error('fixture stop proof unavailable'); },
      collectTerminal: async () => { events.push(['collect']); return { files: { 'main.js': 'after' }, folders: [] }; },
    };
    const ownerForRequest = request => request.headers['x-owner'];
    workspace = createWorkspaceStore({ filename: workspaceDb });
    runtime = createRuntimeProfileService({ filename: runtimeDb, ownerForRequest, lxd });
    terminal = createTerminalService({ root: join(root, 'new-scratch'), workspaceStore: workspace, ownerForRequest, containerTerminalBroker: runtime });
    server = createServer((request, response) => { void terminal.handler(request, response); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const base = `http://127.0.0.1:${server.address().port}`;
    const inventory = await fetch(`${base}/runtime/terminals?projectId=project`, { headers: { 'x-owner': 'owner-a' } });
    const listed = await inventory.json(); assert.equal(listed.terminals.length, 1); assert.equal(listed.terminals[0].sessionId, sessionId);
    const unauthorized = await fetch(`${base}/runtime/terminals/${sessionId}`, { method: 'DELETE', headers: { 'x-owner': 'owner-b' } }); assert.equal(unauthorized.status, 404);
    const stopped = await fetch(`${base}/runtime/terminals/${sessionId}`, { method: 'DELETE', headers: { 'x-owner': 'owner-a' } });
    if (!verified) {
      assert.equal(stopped.status, 503); assert.equal((await stopped.json()).stopped, false);
      assert.equal(workspace.get('owner-a', 'project').files['main.js'], 'before'); assert.equal(workspace.get('owner-a', 'project').revision, 1);
      assert.deepEqual(events, [['stop', sessionId]]); assert.equal(runtime.recoverableTerminals('owner-a')[0].sessionId, sessionId);
      return;
    }
    assert.equal(stopped.status, 200); assert.deepEqual(await stopped.json(), { protocolVersion: 'ynx-code-terminal-v1', stopped: sessionId });
    assert.equal(workspace.get('owner-a', 'project').files['main.js'], 'after'); assert.equal(workspace.get('owner-a', 'project').revision, 2);
    assert.deepEqual(events, [['stop', sessionId], ['collect']]);
    const replay = await fetch(`${base}/runtime/terminals/${sessionId}`, { method: 'DELETE', headers: { 'x-owner': 'owner-a' } }); assert.equal(replay.status, 200);
    assert.deepEqual(events, [['stop', sessionId], ['collect']]);
  } finally {
    socket?.terminate(); if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
    await terminal?.close().catch(() => {}); server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
    runtime?.close(); workspace?.close();
    if (targetStarted) await until(() => existsSync(join(root, 'target-exited')));
    await rm(root, { recursive: true, force: true });
  }
});
