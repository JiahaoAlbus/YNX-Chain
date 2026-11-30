import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createWorkspaceStore } from '../../workspace-manager/src/store.mjs';
import { createTerminalService } from '../src/service.mjs';

test('terminal admission stops before spawning while an original save is unresolved', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-pending-save-'));
  const store = createWorkspaceStore({ filename: join(root, 'workspace.sqlite') });
  const workspace = { name: 'Fixture', files: { 'a.ts': 'original' }, folders: [], open: ['a.ts'], active: 'a.ts' };
  store.put('owner-a', 'project-a', { expectedRevision: 0, idempotencyKey: 'seed-operation-001', payload: workspace });
  store.prepareSaveIntent('owner-a', 'project-a', { expectedRevision: 1, idempotencyKey: 'original-save-001', workspace });
  const terminal = createTerminalService({ workspaceStore: store, ownerForRequest: () => 'owner-a', root: join(root, 'sessions'), sandbox: { kind: 'fixture', ready: true } });
  const server = createServer((_req, res) => res.writeHead(404).end()); server.on('upgrade', terminal.handleUpgrade);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/runtime/terminals?projectId=project-a`, 'ynx-code-terminal-v1', { headers: { origin: base } });
    const messages = [];
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('terminal admission timed out')), 3000);
      socket.on('message', raw => messages.push(JSON.parse(String(raw))));
      socket.on('error', error => { clearTimeout(timeout); reject(error); });
      socket.on('close', () => { clearTimeout(timeout); resolve(); });
    });
    assert.equal(messages.some(value => value.code === 'workspace_save_pending'), true);
    assert.equal(messages.some(value => value.type === 'ready'), false);
    assert.equal(terminal.status().active, 0);
    assert.equal(store.pendingSaveIntent('owner-a', 'project-a').idempotencyKey, 'original-save-001');
  } finally {
    await terminal.close(); await new Promise(resolve => server.close(resolve)); store.close(); await rm(root, { recursive: true, force: true });
  }
});
