import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createDebugService } from '../src/service.mjs';

test('compiler diagnostics preserve UTF-8 split across separate pipe chunks', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-debug-unicode-'));
  const program = `const b=Buffer.from('错误：项目路径');process.stderr.write(b.subarray(0,1));setTimeout(()=>{process.stderr.write(b.subarray(1,2));setTimeout(()=>{process.stderr.write(b.subarray(2));process.exitCode=1},20)},20)`;
  const debug = createDebugService({ root: join(root, 'sessions'), compilerPath: process.execPath, adapterPath: process.execPath, sandbox: { kind: 'fixture', ready: true }, ownerForRequest: () => 'owner-a', workspaceStore: { get: () => ({ files: { 'main.c': 'int main(void){return 0;}' } }) }, createLaunch: ({ workspace }) => ({ command: process.execPath, args: ['-e', program], cwd: workspace, env: process.env }) });
  const server = createServer(); server.on('upgrade', debug.handleUpgrade); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [], socket = new WebSocket(`ws://${address}/runtime/debug?projectId=project&activePath=main.c`, 'ynx-code-dap-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  try {
    await new Promise(resolve => socket.once('close', resolve));
    const error = frames.find(frame => frame.type === 'error');
    assert.equal(error?.code, 'debug_build_failed'); assert.match(error.message, /错误：项目路径/); assert.doesNotMatch(error.message, /�/);
  } finally { socket.terminate(); await debug.close().catch(() => {}); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }); }
});
