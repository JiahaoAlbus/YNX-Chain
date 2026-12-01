import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import test from 'node:test';
import WebSocket from 'ws';
import { createDebugService } from '../src/service.mjs';

for (const check of ['signal', 'unicode']) test(`natural adapter exit preserves ${check === 'signal' ? 'the exited process identity' : 'split UTF-8 diagnostics'}`, { timeout: 10000 }, async () => {
  let kills = 0;
  const program = `const b=Buffer.from('适配器诊断');process.stderr.write(b.subarray(0,1));setTimeout(()=>{process.stderr.write(b.subarray(1,2));setTimeout(()=>{process.stderr.write(b.subarray(2));process.exit(0)},20)},20)`;
  const debug = createDebugService({ ownerForRequest: () => 'owner-a', workspaceStore: { get: () => ({ files: { 'main.py': 'print(1)' } }) }, containerDebugBroker: { async openContainerDebugProcess() {
    const child = spawn(process.execPath, ['-e', program], { stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    const kill = child.kill.bind(child); child.kill = (...args) => { kills++; return kill(...args); };
    return { child, program: '/workspace/main.py', visibleRoot: '/workspace', sandbox: { kind: 'fixture' }, adapterId: 'fixture', cleanup: async () => {} };
  } } });
  const server = createServer(); server.on('upgrade', debug.handleUpgrade); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [], socket = new WebSocket(`ws://${address}/runtime/debug?projectId=project&activePath=main.py&runtimeId=0123456789abcdef01234567`, 'ynx-code-dap-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  const until = async check => { for (let i = 0; i < 400; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('adapter fixture timed out'); };
  try {
    await until(() => frames.some(frame => frame.type === 'exit'));
    if (check === 'signal') assert.equal(kills, 0);
    else assert.equal(frames.filter(frame => frame.type === 'adapter-stderr').map(frame => frame.data).join(''), '适配器诊断');
  } finally { socket.terminate(); await debug.close().catch(() => {}); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('stop after adapter exit waits for inherited streams without signaling its old PID', { timeout: 10000 }, async () => {
  let kills = 0, observeExit;
  const parentExited = new Promise(resolve => { observeExit = resolve; });
  const program = `const c=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},500)'],{stdio:['ignore','inherit','ignore']});c.unref();setTimeout(()=>process.exit(0),50);`;
  const debug = createDebugService({ ownerForRequest: () => 'owner-a', workspaceStore: { get: () => ({ files: { 'main.py': 'print(1)' } }) }, containerDebugBroker: { async openContainerDebugProcess() {
    const child = spawn(process.execPath, ['-e', program], { stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    child.once('exit', observeExit); const kill = child.kill.bind(child); child.kill = (...args) => { kills++; return kill(...args); };
    return { child, program: '/workspace/main.py', visibleRoot: '/workspace', sandbox: { kind: 'fixture' }, adapterId: 'fixture', cleanup: async () => {} };
  } } });
  const server = createServer(); server.on('upgrade', debug.handleUpgrade); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [], socket = new WebSocket(`ws://${address}/runtime/debug?projectId=project&activePath=main.py&runtimeId=0123456789abcdef01234567`, 'ynx-code-dap-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  const until = async check => { for (let i = 0; i < 400; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('adapter fixture timed out'); };
  try {
    await until(() => frames.some(frame => frame.type === 'ready')); await parentExited;
    socket.send(JSON.stringify({ type: 'stop' })); await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(kills, 0); assert.equal(frames.some(frame => frame.type === 'exit'), false);
    await until(() => frames.some(frame => frame.type === 'exit')); assert.equal(kills, 0);
  } finally { socket.terminate(); await debug.close().catch(() => {}); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
