import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkspaceStore } from '../../workspace-manager/src/store.mjs';
import { createLocalReservations } from '../src/local-reservations.mjs';
import { createTerminalService } from '../src/service.mjs';

test('cold local terminal reservation is visible only to its owner and cannot be falsely stopped', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-cold-')), filename = join(root, 'workspace.sqlite'), id = '00000000-0000-4000-8000-000000000001';
  let store = createWorkspaceStore({ filename });
  createLocalReservations(store.nativeJournalDatabase()).reserve('owner-a', 'project', id, 'terminal-abc123');
  store.close(); store = createWorkspaceStore({ filename });
  const service = createTerminalService({ root: join(root, 'sessions'), workspaceStore: store, ownerForRequest: request => request.headers['x-test-owner'] || 'owner-a' });
  const server = createServer((request, response) => { void service.handler(request, response); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let response = await fetch(`${base}/runtime/terminals?projectId=project`), value = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(value.terminals, [{ projectId: 'project', sessionId: id, status: 'recovery', originalUnavailable: true, startedAt: null, lastActivityAt: null, replayBytes: 0, environmentRevision: null }]);
    response = await fetch(`${base}/runtime/terminals?projectId=project`, { headers: { 'x-test-owner': 'owner-b' } });
    assert.deepEqual((await response.json()).terminals, []);
    response = await fetch(`${base}/runtime/terminals/${id}`, { method: 'DELETE' });
    assert.equal(response.status, 503); value = await response.json(); assert.equal(value.code, 'terminal_original_unavailable'); assert.equal(value.stopped, false);
    response = await fetch(`${base}/runtime/terminals/${id}`, { method: 'DELETE', headers: { 'x-test-owner': 'owner-b' } }); assert.equal(response.status, 404);
    assert.equal(store.nativeJournalDatabase().prepare('SELECT count(*) n FROM terminal_local_reservations').get().n, 1);
  } finally { await service.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); store.close(); await rm(root, { recursive: true, force: true }); }
});
