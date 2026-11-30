import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkspaceStore } from '../src/store.mjs';

const workspace = { name: 'A', files: { 'src/a.ts': 'original' }, folders: ['src'], open: ['src/a.ts'], active: 'src/a.ts' };
const intent = { expectedRevision: 0, idempotencyKey: 'original-save-001', workspace };
const originalHash = createHash('sha256').update(`0:${JSON.stringify(workspace)}`).digest('hex');

test('pending original survives reopen and cannot be replaced before its exact receipt', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ynx-save-intent-')), filename = join(dir, 'workspace.sqlite');
  let store = createWorkspaceStore({ filename });
  try {
    assert.equal(store.prepareSaveIntent('owner-a', 'project-a', intent).state, 'pending');
    assert.equal(store.prepareSaveIntent('owner-a', 'project-a', intent).state, 'pending');
    assert.throws(() => store.prepareSaveIntent('owner-a', 'project-a', { ...intent, workspace: { ...workspace, name: 'changed' } }), { code: 'idempotency_conflict' });
    assert.throws(() => store.prepareSaveIntent('owner-a', 'project-a', { ...intent, idempotencyKey: 'different-save-002' }), { code: 'workspace_save_pending' });
    assert.throws(() => store.assertWritable('owner-a', 'project-a'), { code: 'workspace_save_pending' });
    assert.doesNotThrow(() => store.assertWritable('owner-b', 'project-a'));
    assert.throws(() => store.put('owner-a', 'project-a', { expectedRevision: 0, idempotencyKey: 'different-save-002', payload: workspace }), { code: 'workspace_save_pending' });
    assert.throws(() => store.saveFile('owner-a', 'project-a', { expectedRevision: 0, idempotencyKey: 'different-save-002', path: 'src/a.ts', contents: 'new' }), { code: 'workspace_save_pending' });
    assert.throws(() => store.restore('owner-a', 'project-a', { expectedRevision: 0, sourceRevision: 1, idempotencyKey: 'different-save-002', approvalId: '00000000-0000-4000-8000-000000000000' }), { code: 'workspace_save_pending' });
    assert.throws(() => store.claimWriter('owner-a', 'project-a', { expectedRevision: 0, writerToken: 'a'.repeat(64), sessionId: '00000000-0000-4000-8000-000000000000' }), { code: 'workspace_save_pending' });
    assert.equal(store.pendingSaveIntent('owner-b', 'project-a'), null);
    assert.throws(() => store.confirmSaveIntent('owner-a', 'project-a', intent.idempotencyKey, originalHash), { code: 'workspace_save_unknown' });
    store.close(); store = createWorkspaceStore({ filename });
    assert.deepEqual(store.pendingSaveIntent('owner-a', 'project-a').workspace, workspace);
    store.put('owner-a', 'project-a', { expectedRevision: 0, idempotencyKey: intent.idempotencyKey, payload: workspace });
    assert.throws(() => store.confirmSaveIntent('owner-a', 'project-a', intent.idempotencyKey, '0'.repeat(64)), { code: 'workspace_save_unknown' });
    assert.equal(store.pendingSaveIntent('owner-a', 'project-a').idempotencyKey, intent.idempotencyKey);
    const confirmed = store.confirmSaveIntent('owner-a', 'project-a', intent.idempotencyKey, originalHash);
    assert.equal(confirmed.idempotencyKey, intent.idempotencyKey); assert.equal(confirmed.revision, 1); assert.equal(confirmed.state, 'applied');
    assert.equal(confirmed.requestHash, store.mutationReceipt('owner-a', 'project-a', intent.idempotencyKey).requestHash);
    assert.equal(store.pendingSaveIntent('owner-a', 'project-a'), null);
    assert.doesNotThrow(() => store.assertWritable('owner-a', 'project-a'));
    assert.equal(store.prepareSaveIntent('owner-a', 'project-a', { ...intent, expectedRevision: 1, idempotencyKey: 'next-save-0002' }).state, 'pending');
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});

test('same-key different content cannot replace or retire the pending record', () => {
  const store = createWorkspaceStore({ filename: ':memory:' });
  try {
    store.prepareSaveIntent('owner-a', 'project-a', intent);
    assert.throws(() => store.put('owner-a', 'project-a', { expectedRevision: 0, idempotencyKey: intent.idempotencyKey, payload: { ...workspace, name: 'different' } }), { code: 'workspace_save_pending' });
    assert.throws(() => store.confirmSaveIntent('owner-a', 'project-a', intent.idempotencyKey, originalHash), { code: 'workspace_save_unknown' });
    assert.deepEqual(store.pendingSaveIntent('owner-a', 'project-a').workspace, workspace);
  } finally { store.close(); }
});

test('corrupt original revision evidence cannot retire the pending record', () => {
  const store = createWorkspaceStore({ filename: ':memory:' });
  try {
    store.prepareSaveIntent('owner-a', 'project-a', intent);
    store.put('owner-a', 'project-a', { expectedRevision: 0, idempotencyKey: intent.idempotencyKey, payload: workspace });
    store.nativeJournalDatabase().prepare('UPDATE workspace_revisions SET digest=? WHERE owner_id=? AND project_id=? AND revision=1').run('0'.repeat(64), 'owner-a', 'project-a');
    assert.throws(() => store.confirmSaveIntent('owner-a', 'project-a', intent.idempotencyKey, originalHash), { code: 'workspace_save_unknown' });
    assert.equal(store.pendingSaveIntent('owner-a', 'project-a').idempotencyKey, intent.idempotencyKey);
  } finally { store.close(); }
});

test('a corrupt pending record is retained and blocks further writes', () => {
  const store = createWorkspaceStore({ filename: ':memory:' });
  try {
    store.prepareSaveIntent('owner-a', 'project-a', intent);
    const db = store.nativeJournalDatabase();
    db.prepare('UPDATE workspace_save_intents SET request_hash=? WHERE owner_id=? AND project_id=?').run('0'.repeat(64), 'owner-a', 'project-a');
    assert.throws(() => store.pendingSaveIntent('owner-a', 'project-a'), { code: 'workspace_save_unknown' });
    assert.throws(() => store.put('owner-a', 'project-a', { expectedRevision: 0, idempotencyKey: 'other-save-0002', payload: workspace }), { code: 'workspace_save_unknown' });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM workspace_save_intents WHERE state=?').get('pending').n, 1);
  } finally { store.close(); }
});

test('revision conflict records a durable rejection and prevents reuse of the original key', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ynx-save-rejection-')), filename = join(dir, 'workspace.sqlite');
  let store = createWorkspaceStore({ filename });
  try {
    store.prepareSaveIntent('owner-a', 'project-a', intent);
    // Model a legacy writer that does not know the pending-intent guard.
    store.nativeJournalDatabase().prepare('INSERT INTO workspaces(owner_id,project_id,revision,payload,updated_at) VALUES(?,?,?,?,?)').run('owner-a', 'project-a', 1, JSON.stringify(workspace), new Date().toISOString());
    assert.throws(() => store.put('owner-a', 'project-a', { expectedRevision: 0, idempotencyKey: intent.idempotencyKey, payload: workspace }), { code: 'revision_conflict' });
    assert.equal(store.pendingSaveIntent('owner-a', 'project-a').state, 'rejected');
    store.close(); store = createWorkspaceStore({ filename });
    const outcome = store.saveIntentOutcome('owner-a', 'project-a', intent.idempotencyKey);
    assert.equal(outcome.state, 'rejected'); assert.equal(outcome.code, 'revision_conflict'); assert.equal(outcome.observedRevision, 1);
    assert.throws(() => store.put('owner-a', 'project-a', { expectedRevision: 0, idempotencyKey: intent.idempotencyKey, payload: workspace }), { code: 'workspace_save_rejected' });
    assert.throws(() => store.prepareSaveIntent('owner-a', 'project-a', { ...intent, expectedRevision: 1, idempotencyKey: 'next-save-0002' }), { code: 'workspace_save_pending' });
    assert.throws(() => store.acknowledgeSaveRejection('owner-a', 'project-a', intent.idempotencyKey, '0'.repeat(64)), { code: 'workspace_save_unknown' });
    assert.equal(store.acknowledgeSaveRejection('owner-a', 'project-a', intent.idempotencyKey, outcome.requestHash).state, 'rejected');
    assert.equal(store.pendingSaveIntent('owner-a', 'project-a'), null);
    assert.equal(store.prepareSaveIntent('owner-a', 'project-a', { ...intent, expectedRevision: 1, idempotencyKey: 'next-save-0002' }).state, 'pending');
    assert.equal(store.saveIntentOutcome('owner-b', 'project-a', intent.idempotencyKey), null);
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});
