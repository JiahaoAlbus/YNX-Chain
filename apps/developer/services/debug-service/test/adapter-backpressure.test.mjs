import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import test from 'node:test';
import WebSocket from 'ws';
import { createDebugService } from '../src/service.mjs';

test('a stalled debug adapter rejects excess requests before dispatch', { timeout: 10000 }, async () => {
  const adapter = `let b=Buffer.alloc(0);setTimeout(()=>{process.stdin.on('data',c=>{b=Buffer.concat([b,c]);for(;;){const i=b.indexOf('\\r\\n\\r\\n');if(i<0)return;const n=Number(b.subarray(0,i).toString().match(/Content-Length: (\\d+)/)[1]);if(b.length<i+4+n)return;const q=JSON.parse(b.subarray(i+4,i+4+n));b=b.subarray(i+4+n);const s=JSON.stringify({type:'response',command:q.command,request_seq:q.seq,success:true});process.stdout.write('Content-Length: '+Buffer.byteLength(s)+'\\r\\n\\r\\n'+s)}});process.stdin.resume()},500);setInterval(()=>{},1000);`;
  const debug = createDebugService({ ownerForRequest: () => 'owner-a', workspaceStore: { get: () => ({ files: { 'main.py': 'print(1)' } }) }, containerDebugBroker: { async openContainerDebugProcess() { return { child: spawn(process.execPath, ['-e', adapter], { stdio: ['pipe', 'pipe', 'pipe'] }), program: '/workspace/main.py', visibleRoot: '/workspace', sandbox: { kind: 'fixture' }, adapterId: 'fixture', cleanup: async () => {} }; } } });
  const server = createServer(); server.on('upgrade', debug.handleUpgrade); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [], socket = new WebSocket(`ws://${address}/runtime/debug?projectId=project&activePath=main.py&runtimeId=0123456789abcdef01234567`, 'ynx-code-dap-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  const until = async check => { for (let i = 0; i < 200; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('debug backpressure fixture timed out'); };
  try {
    await until(() => frames.some(frame => frame.type === 'ready'));
    const expression = 'x'.repeat(700000);
    for (let seq = 1; seq <= 8; seq++) socket.send(JSON.stringify({ type: 'dap', message: { type: 'request', seq, command: 'evaluate', arguments: { expression } } }));
    await until(() => frames.some(frame => frame.type === 'dap' && frame.message?.success === false && /not sent/i.test(frame.message?.message || '')));
    const rejected = frames.find(frame => frame.type === 'dap' && frame.message?.success === false).message;
    assert.equal(rejected.command, 'evaluate'); assert.ok(rejected.request_seq >= 1 && rejected.request_seq <= 8);
    assert.equal(debug.status().active, 1);
    await until(() => frames.some(frame => frame.type === 'dap' && frame.message?.request_seq === 1 && frame.message?.success === true));
    socket.send(JSON.stringify({ type: 'dap', message: { type: 'request', seq: 20, command: 'evaluate', arguments: { expression: 'retry' } } }));
    await until(() => frames.some(frame => frame.type === 'dap' && frame.message?.request_seq === 20 && frame.message?.success === true));
    assert.equal(frames.some(frame => frame.type === 'dap' && frame.message?.request_seq === rejected.request_seq && frame.message?.success === true), false);
  } finally { socket.terminate(); await debug.close().catch(() => {}); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
