import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createDebugService } from '../src/service.mjs';

for (const failure of ['root', 'invalid-path', 'launch-configuration', 'launch-configuration-python']) test(`failed local workspace preparation (${failure}) does not leave an undispatched debug operation`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-debug-prepare-')), blocked = join(root, 'not-a-directory');
  await writeFile(blocked, 'fixture');
  let launches = 0;
  const python = failure.endsWith('-python'), activePath = python ? 'main.py' : 'main.c';
  const debug = createDebugService({ root: failure === 'root' ? blocked : join(root, 'sessions'), journalFilename: join(root, 'journal.sqlite'), compilerPath: process.execPath, adapterPath: process.execPath, pythonPath: process.execPath, pythonRoot: root, sandbox: { kind: 'fixture', ready: true }, ownerForRequest: () => 'owner-a', workspaceStore: { get: () => ({ files: { [activePath]: python ? 'print(1)' : 'int main(void) { return 0; }', ...(failure === 'invalid-path' ? { '../escape': 'not written' } : {}) } }) }, createLaunch: () => { launches++; throw Error('must not launch'); } });
  const server = createServer((request, response) => { if (!debug.handler(request, response)) response.writeHead(404).end(); }); server.on('upgrade', debug.handleUpgrade);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [], socket = new WebSocket(`ws://${address}/runtime/debug?projectId=project&activePath=${activePath}`, 'ynx-code-dap-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  try {
    await new Promise(resolve => socket.once('close', resolve));
    assert.equal(launches, failure.startsWith('launch-configuration') ? 1 : 0); assert.ok(frames.some(frame => frame.type === 'error'));
    const response = await fetch(`http://${address}/runtime/debug/recovery?projectId=project`);
    assert.equal((await response.json()).state, 'not_recorded');
  } finally { socket.terminate(); await debug.close().catch(() => {}); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }); }
});
