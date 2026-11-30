import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkspaceStore } from '../src/store.mjs';

const workspace = { name: 'A', files: { 'src/a.ts': 'original' }, folders: ['src'], open: ['src/a.ts'], active: 'src/a.ts' };
const intent = { expectedRevision: 0, idempotencyKey: 'original-save-001', workspace };

test('pending original survives reopen and cannot be replaced before its exact receipt', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ynx-save-intent-')), filename = join(dir, 'workspace.sqlite');
  let store = createWorkspaceStore({ filename });
  try {
    assert.equal(store.prepareSaveIntent('owner-a', 'project-a', intent).state, 'pending');
    assert.equal(store.prepareSaveIntent('owner-a', 'project-a', intent).state, 'pending');
    assert.throws(() => store.prepareSaveIntent('owner-a', 'project-a', { ...intent, workspace: { ...workspace, name: 'changed' } }), { code: 'idempotency_conflict' });
    assert.throws(() => store.prepareSaveIntent('owner-a', 'project-a', { ...intent, idempotencyKey: 'different-save-002' }), { code: 'workspace_save_pending' });
    assert.equal(store.pendingSaveIntent('owner-b', 'project-a'), null);
    assert.throws(() => store.confirmSaveIntent('owner-a', 'project-a', intent.idempotencyKey), { code: 'workspace_save_unknown' });
    store.close(); store = createWorkspaceStore({ filename });
    assert.deepEqual(store.pendingSaveIntent('owner-a', 'project-a').workspace, workspace);
    store.put('owner-a', 'project-a', { expectedRevision: 0, idempotencyKey: intent.idempotencyKey, payload: workspace });
    assert.deepEqual(store.confirmSaveIntent('owner-a', 'project-a', intent.idempotencyKey), { idempotencyKey: intent.idempotencyKey, revision: 1, state: 'applied' });
    assert.equal(store.pendingSaveIntent('owner-a', 'project-a'), null);
    assert.equal(store.prepareSaveIntent('owner-a', 'project-a', { ...intent, expectedRevision: 1, idempotencyKey: 'next-save-0002' }).state, 'pending');
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});

test('a receipt for different original contents cannot retire the pending record', () => {
  const store = createWorkspaceStore({ filename: ':memory:' });
  try {
    store.prepareSaveIntent('owner-a', 'project-a', intent);
    store.put('owner-a', 'project-a', { expectedRevision: 0, idempotencyKey: intent.idempotencyKey, payload: { ...workspace, name: 'different' } });
    assert.throws(() => store.confirmSaveIntent('owner-a', 'project-a', intent.idempotencyKey), { code: 'workspace_save_unknown' });
    assert.deepEqual(store.pendingSaveIntent('owner-a', 'project-a').workspace, workspace);
  } finally { store.close(); }
});

test('corrupt original revision evidence cannot retire the pending record', () => {
  const store = createWorkspaceStore({ filename: ':memory:' });
  try {
    store.prepareSaveIntent('owner-a', 'project-a', intent);
    store.put('owner-a', 'project-a', { expectedRevision: 0, idempotencyKey: intent.idempotencyKey, payload: workspace });
    store.nativeJournalDatabase().prepare('UPDATE workspace_revisions SET digest=? WHERE owner_id=? AND project_id=? AND revision=1').run('0'.repeat(64), 'owner-a', 'project-a');
    assert.throws(() => store.confirmSaveIntent('owner-a', 'project-a', intent.idempotencyKey), { code: 'workspace_save_unknown' });
    assert.equal(store.pendingSaveIntent('owner-a', 'project-a').idempotencyKey, intent.idempotencyKey);
  } finally { store.close(); }
});
