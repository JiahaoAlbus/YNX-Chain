import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createWorkspaceStore } from '../../workspace-manager/src/store.mjs';
import { createTerminalService } from '../src/service.mjs';

test('local terminal cannot claim cleanup while a detached descendant may survive', { timeout: 15000 }, async t => {
  if (process.platform !== 'darwin') { t.skip('This regression requires the original macOS sandbox'); return; }
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-local-descendant-')), store = createWorkspaceStore({ filename: join(root, 'workspace.sqlite') });
  store.put('owner-a', 'project', { expectedRevision: 0, idempotencyKey: 'local-descendant-seed', payload: { name: 'Fixture', files: {}, folders: [], open: [], active: '' } });
  const service = createTerminalService({ root: join(root, 'sessions'), workspaceStore: store, ownerForRequest: () => 'owner-a', sandbox: { kind: 'macos-sandbox-exec', ready: true } });
  const server = createServer((request, response) => { void service.handler(request, response); }); server.on('upgrade', service.handleUpgrade);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [], socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  const until = async check => { for (let i = 0; i < 500; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('local terminal fixture timed out'); };
  let fixturePid;
  try {
    await until(() => frames.some(value => value.type === 'ready'));
    socket.send(JSON.stringify({ type: 'input', inputId: 1, data: "trap '' HUP; /bin/sleep 12 & echo FIXTURE_CHILD:$!\n" }));
    await until(() => { const text = frames.filter(value => value.type === 'output').map(value => value.data).join(''); const match = text.match(/FIXTURE_CHILD:(\d+)/); if (match) fixturePid = Number(match[1]); return Boolean(fixturePid); });
    const id = frames.find(value => value.type === 'ready').sessionId;
    const response = await fetch(`http://${address}/runtime/terminals/${id}`, { method: 'DELETE' });
    assert.equal(response.status, 503);
    const failure = await response.json();
    assert.equal(failure.code, 'terminal_descendant_unconfirmed');
    assert.match(failure.error, /original workspace is retained/i);
    await until(() => frames.some(value => value.type === 'workspace-sync-conflict'));
    const conflict = frames.find(value => value.type === 'workspace-sync-conflict');
    assert.equal(conflict.code, 'terminal_descendant_unconfirmed');
    assert.match(conflict.message, /could not be collected.*original workspace is retained/i);
    assert.equal(frames.some(value => value.type === 'workspace-synced' || value.type === 'exit'), false);
    assert.doesNotThrow(() => process.kill(fixturePid, 0));
    assert.equal(store.get('owner-a', 'project').revision, 1);
    assert.equal(store.nativeJournalDatabase().prepare('SELECT COUNT(*) AS n FROM terminal_stop_receipts WHERE session_id=?').get(id).n, 0);
    const recoveryFiles = await readdir(join(root, 'sessions', '.recovery'));
    assert.equal(recoveryFiles.length, 1);
    const recovery = JSON.parse(await readFile(join(root, 'sessions', '.recovery', recoveryFiles[0]), 'utf8'));
    assert.equal(recovery.sessionId, id);
    assert.equal(recovery.payload, null);
    assert.match(recovery.workspaceDirectory, /^terminal-/);
    assert.ok((await readdir(join(root, 'sessions'))).includes(recovery.workspaceDirectory));
    const secondService = createTerminalService({ root: join(root, 'sessions'), workspaceStore: store, ownerForRequest: () => 'owner-a', sandbox: { kind: 'macos-sandbox-exec', ready: true } });
    const secondServer = createServer(); secondServer.on('upgrade', secondService.handleUpgrade);
    await new Promise(resolve => secondServer.listen(0, '127.0.0.1', resolve));
    const secondAddress = `127.0.0.1:${secondServer.address().port}`, secondFrames = [], secondSocket = new WebSocket(`ws://${secondAddress}/runtime/terminals?projectId=project`, 'ynx-code-terminal-v1', { headers: { origin: `http://${secondAddress}` } });
    secondSocket.on('message', raw => secondFrames.push(JSON.parse(String(raw)))); secondSocket.on('error', () => {});
    try {
      assert.throws(() => secondService.assertProjectQuiescent('owner-a', 'project'), { code: 'terminal_recovery_required' });
      await until(() => secondFrames.some(value => value.type === 'error'));
      assert.equal(secondFrames.find(value => value.type === 'error').code, 'terminal_recovery_required');
      assert.equal(secondFrames.some(value => value.type === 'ready'), false);
    } finally { secondSocket.terminate(); await secondService.close(); secondServer.closeAllConnections(); await new Promise(resolve => secondServer.close(resolve)); }
  } finally {
    if (fixturePid) { try { process.kill(fixturePid, 'SIGKILL'); } catch {} }
    socket.terminate(); await service.close().catch(() => {}); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); store.close(); await rm(root, { recursive: true, force: true });
  }
});
