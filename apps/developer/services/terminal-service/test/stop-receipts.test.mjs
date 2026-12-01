import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import WebSocket from 'ws';
import { createWorkspaceStore } from '../../workspace-manager/src/store.mjs';
import { createTerminalService } from '../src/service.mjs';
import { createTerminalStopReceipts } from '../src/stop-receipts.mjs';

test('terminal stop receipts preserve exact identity and never overwrite conflicts', () => {
  const db = new DatabaseSync(':memory:'), receipts = createTerminalStopReceipts(db);
  const session = '00000000-0000-4000-8000-000000000001', seal = '10000000-0000-4000-8000-000000000001';
  try {
    assert.equal(receipts.find('owner', session), undefined);
    receipts.record('owner', 'project', session, 2, seal); receipts.record('owner', 'project', session, 2, seal);
    assert.equal(receipts.find('other', session), undefined);
    assert.throws(() => receipts.record('owner', 'project', session, 3, seal), /conflicts/);
    assert.deepEqual(receipts.find('owner', session), { owner: 'owner', project: 'project', session, revision: 2, seal });
  } finally { db.close(); }
});

test('a real terminal stop receipt survives service and store restart', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-durable-stop-')), filename = join(root, 'workspace.sqlite');
  let store = createWorkspaceStore({ filename }), service, server, socket;
  const ownerForRequest = request => request.headers['x-test-owner'] || 'owner-a';
  const start = async () => {
    service = createTerminalService({ root: join(root, 'sessions'), workspaceStore: store, ownerForRequest,
      containerTerminalBroker: { async openTerminal() { return { launch: { command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], cwd: root, env: process.env, sandbox: { kind: 'fixture' } }, assertStopped: async () => {}, collect: async () => ({ files: {}, folders: [] }), release: async () => {} }; } } });
    server = createServer((request, response) => { void service.handler(request, response); }); server.on('upgrade', service.handleUpgrade);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); return `127.0.0.1:${server.address().port}`;
  };
  const close = async () => { socket?.terminate(); socket = undefined; await service.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); };
  const until = async check => { for (let i = 0; i < 300; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('terminal receipt timed out'); };
  try {
    store.put('owner-a', 'project', { expectedRevision: 0, idempotencyKey: 'initial-terminal-receipt', payload: { name: 'Fixture', files: {}, folders: [], open: [], active: '' } });
    let address = await start(), frames = [];
    socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
    socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
    await until(() => frames.some(value => value.type === 'ready'));
    const id = frames.find(value => value.type === 'ready').sessionId;
    socket.send(JSON.stringify({ type: 'seal-input' })); await until(() => frames.some(value => value.type === 'input-sealed'));
    const seal = frames.find(value => value.type === 'input-sealed').inputSeal;
    let response = await fetch(`http://${address}/runtime/terminals/${id}`, { method: 'DELETE' }); assert.equal(response.status, 200); assert.equal((await response.json()).inputSeal, seal);
    await close(); store.close(); store = createWorkspaceStore({ filename }); address = await start();
    response = await fetch(`http://${address}/runtime/terminals/${id}`, { method: 'DELETE' });
    assert.deepEqual(await response.json(), { protocolVersion: 'ynx-code-terminal-v1', stopped: id, workspaceRevision: 2, durable: true, inputSeal: seal });
    response = await fetch(`http://${address}/runtime/terminals/${id}`, { method: 'DELETE', headers: { 'x-test-owner': 'owner-b' } }); assert.equal(response.status, 404);
    response = await fetch(`http://${address}/runtime/terminals/00000000-0000-4000-8000-000000000001`, { method: 'DELETE' }); assert.equal(response.status, 404);
    store.nativeJournalDatabase().prepare('UPDATE terminal_stop_receipts SET revision=0 WHERE session_id=?').run(id);
    response = await fetch(`http://${address}/runtime/terminals/${id}`, { method: 'DELETE' }); assert.equal(response.status, 503); assert.equal((await response.json()).code, 'terminal_stop_receipt_invalid');
    assert.equal(store.nativeJournalDatabase().prepare('SELECT revision FROM terminal_stop_receipts WHERE session_id=?').get(id).revision, 0);
  } finally { if (service) await close().catch(() => {}); store.close(); await rm(root, { recursive: true, force: true }); }
});
