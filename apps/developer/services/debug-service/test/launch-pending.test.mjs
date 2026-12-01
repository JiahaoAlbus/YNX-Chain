import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import test from 'node:test';
import WebSocket from 'ws';
import { createDebugService } from '../src/service.mjs';

for (const responds of [false, true]) test(`debug launch ${responds ? 'initialization suppresses' : 'delay reports'} an unconfirmed notice`, { timeout: 10000 }, async () => {
  const program = responds ? `process.stdin.once('data',()=>{const s=JSON.stringify({type:'event',event:'initialized'});process.stdout.write('Content-Length: '+Buffer.byteLength(s)+'\\r\\n\\r\\n'+s)});setInterval(()=>{},1000);` : 'process.stdin.resume();setInterval(()=>{},1000);';
  const debug = createDebugService({ launchNoticeMs: responds ? 250 : 25, ownerForRequest: () => 'owner-a', workspaceStore: { get: () => ({ files: { 'main.py': 'print(1)' } }) }, containerDebugBroker: { async openContainerDebugProcess() { return { child: spawn(process.execPath, ['-e', program], { stdio: ['pipe', 'pipe', 'pipe'] }), program: '/workspace/main.py', visibleRoot: '/workspace', sandbox: { kind: 'fixture' }, adapterId: 'fixture', cleanup: async () => {} }; } } });
  const server = createServer(); server.on('upgrade', debug.handleUpgrade); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [], socket = new WebSocket(`ws://${address}/runtime/debug?projectId=project&activePath=main.py&runtimeId=0123456789abcdef01234567`, 'ynx-code-dap-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  const until = async check => { for (let i = 0; i < 400; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('debug launch fixture timed out'); };
  try {
    await until(() => frames.some(frame => frame.type === 'ready'));
    const id = frames.find(frame => frame.type === 'ready').sessionId;
    socket.send(JSON.stringify({ type: 'dap', message: { type: 'request', seq: 4, command: 'launch', arguments: {} } }));
    if (responds) { await until(() => frames.some(frame => frame.type === 'dap' && frame.message?.event === 'initialized')); await new Promise(resolve => setTimeout(resolve, 300)); assert.equal(frames.some(frame => frame.type === 'launch-pending'), false); }
    else { await until(() => frames.some(frame => frame.type === 'launch-pending')); assert.equal(frames.find(frame => frame.type === 'launch-pending').sessionId, id); assert.equal(frames.some(frame => frame.type === 'exit' || frame.type === 'error' || (frame.type === 'dap' && frame.message?.command === 'launch')), false); }
    assert.equal(debug.status().active, 1);
    socket.send(JSON.stringify({ type: 'stop' })); await until(() => frames.some(frame => frame.type === 'exit'));
  } finally { socket.terminate(); await debug.close().catch(() => {}); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
