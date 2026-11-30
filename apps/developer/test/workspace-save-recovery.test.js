import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceSave, resumeWorkspaceSave } from '../frontend/src/runtime/workspaceSave.ts';
import { createWorkspaceStore } from '../services/workspace-manager/src/store.mjs';

const input = { projectId: 'project-A', expectedRevision: 1, idempotencyKey: 'original-save-001', workspace: { name: 'A', files: { 'a.ts': 'before' }, folders: [], open: ['a.ts'], active: 'a.ts' } };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const hash = () => createHash('sha256').update(`${input.expectedRevision}:${JSON.stringify(input.workspace)}`).digest('hex');

test('original whole-workspace save reconciles a lost response with reads only', async () => {
  const calls = []; let record;
  const request = async (url, options) => {
    calls.push([url, options.method || 'GET']);
    if (options.method === 'PUT') { assert.equal(record.attempted, true); throw Error('lost reply'); }
    if (url.includes('view=mutation')) return json({ receipt: { revision: 2, requestHash: hash() } });
    return json({ workspace: { ...input.workspace, revision: 2 } });
  };
  const operation = createWorkspaceSave(input, { request, persist: async value => { record = structuredClone(value); } });
  assert.equal((await operation.submit()).state, 'unknown');
  const recovered = resumeWorkspaceSave(record, { request, persist: async () => { throw Error('must not persist again'); } });
  assert.equal((await recovered.submit()).state, 'saved');
  assert.deepEqual(calls.map(call => call[1]), ['PUT', 'GET', 'GET']);
  assert.ok(calls[1][0].includes(input.idempotencyKey));
});

test('missing receipt stays unknown and never redispatches the write', async () => {
  const calls = []; const request = async (_url, options) => { calls.push(options.method || 'GET'); if (options.method === 'PUT') throw Error('lost'); return json({ error: 'missing' }, 404); };
  const operation = createWorkspaceSave(input, { request, persist: async () => {} });
  assert.equal((await operation.submit()).state, 'unknown');
  assert.equal((await operation.submit()).code, 'save_receipt_unavailable');
  assert.deepEqual(calls, ['PUT', 'GET', 'GET']);
});

test('a mismatched receipt or saved snapshot cannot prove the original operation', async () => {
  const badReceipt = createWorkspaceSave(input, { resumed: true, persist: async () => {}, request: async () => json({ receipt: { revision: 2, requestHash: '0'.repeat(64) } }) });
  assert.equal((await badReceipt.reconcile()).code, 'save_receipt_mismatch');
  const badSnapshot = createWorkspaceSave(input, { resumed: true, persist: async () => {}, request: async url => url.includes('view=mutation')
    ? json({ receipt: { revision: 2, requestHash: hash() } })
    : json({ workspace: { ...input.workspace, files: { 'a.ts': 'other' }, revision: 2 } }) });
  assert.equal((await badSnapshot.reconcile()).code, 'save_snapshot_mismatch');
});

test('failure to persist original operation prevents dispatch', async () => {
  let writes = 0;
  const operation = createWorkspaceSave(input, { persist: async () => { throw Error('journal unavailable'); }, request: async () => { writes++; return json({}); } });
  await assert.rejects(operation.submit(), /journal unavailable/);
  assert.equal(writes, 0);
  assert.equal(operation.status().state, 'prepared');
});

test('reconciliation during the original request shares its result without an early lookup', async () => {
  let release; const wait = new Promise(resolve => { release = resolve; }), calls = [];
  const request = async (_url, options) => { calls.push(options.method || 'GET'); await wait; return json({ workspace: { ...input.workspace, revision: 2 } }); };
  const operation = createWorkspaceSave(input, { request, persist: async () => {} });
  const submitted = operation.submit();
  const reconciliation = operation.reconcile();
  release();
  assert.deepEqual(await reconciliation, await submitted);
  assert.deepEqual(calls, ['PUT']);
  assert.equal(operation.status().state, 'saved');
});

test('real workspace store receipt and revision reconcile the original lost reply', async () => {
  const store = createWorkspaceStore({ filename: ':memory:' }); let record; const calls = [];
  try {
    const request = async (url, options) => {
      calls.push(options.method || 'GET');
      if (options.method === 'PUT') {
        const body = JSON.parse(options.body);
        store.put('owner-a', input.projectId, { expectedRevision: body.expectedRevision, idempotencyKey: body.idempotencyKey, payload: body.workspace });
        throw Error('reply lost after commit');
      }
      if (url.includes('view=mutation')) return json({ receipt: store.mutationReceipt('owner-a', input.projectId, input.idempotencyKey) });
      return json({ workspace: store.snapshot('owner-a', input.projectId, 1) });
    };
    const initial = { ...input, expectedRevision: 0 };
    const operation = createWorkspaceSave(initial, { request, persist: async value => { record = structuredClone(value); } });
    assert.equal((await operation.submit()).state, 'unknown');
    const resumed = resumeWorkspaceSave(record, { request, persist: async () => { throw Error('unexpected write'); } });
    assert.equal((await resumed.submit()).state, 'saved');
    assert.deepEqual(calls, ['PUT', 'GET', 'GET']);
  } finally { store.close(); }
});

test('a reopened durable store retains the original receipt for read-only recovery', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ynx-workspace-save-receipt-')), filename = join(dir, 'workspace.sqlite');
  let store = createWorkspaceStore({ filename }), record; const calls = [];
  try {
    const firstRequest = async (_url, options) => {
      calls.push(options.method || 'GET');
      const body = JSON.parse(options.body);
      store.put('owner-a', input.projectId, { expectedRevision: body.expectedRevision, idempotencyKey: body.idempotencyKey, payload: body.workspace });
      throw Error('original reply lost after commit');
    };
    const operation = createWorkspaceSave({ ...input, expectedRevision: 0 }, { request: firstRequest, persist: async value => { record = structuredClone(value); } });
    assert.equal((await operation.submit()).state, 'unknown');
    store.close(); store = createWorkspaceStore({ filename });
    const request = async (url, options) => {
      calls.push(options.method || 'GET');
      if (options.method) throw Error('recovery must not write');
      if (url.includes('view=mutation')) return json({ receipt: store.mutationReceipt('owner-a', input.projectId, input.idempotencyKey) });
      return json({ workspace: store.snapshot('owner-a', input.projectId, 1) });
    };
    const resumed = resumeWorkspaceSave(record, { request, persist: async () => { throw Error('recovery must not persist'); } });
    assert.equal((await resumed.submit()).state, 'saved');
    assert.deepEqual(calls, ['PUT', 'GET', 'GET']);
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});

test('a retained receipt with a pruned original snapshot remains unknown', async () => {
  const store = createWorkspaceStore({ filename: ':memory:' }); let record; const calls = [];
  try {
    const request = async (url, options) => {
      calls.push(options.method || 'GET');
      if (options.method === 'PUT') {
        const body = JSON.parse(options.body);
        store.put('owner-a', input.projectId, { expectedRevision: body.expectedRevision, idempotencyKey: body.idempotencyKey, payload: body.workspace });
        throw Error('original reply lost after commit');
      }
      if (url.includes('view=mutation')) return json({ receipt: store.mutationReceipt('owner-a', input.projectId, input.idempotencyKey) });
      try { return json({ workspace: store.snapshot('owner-a', input.projectId, 1) }); }
      catch (error) { return json({ error: error.message, code: error.code }, error.status || 404); }
    };
    const operation = createWorkspaceSave({ ...input, expectedRevision: 0 }, { request, persist: async value => { record = structuredClone(value); } });
    assert.equal((await operation.submit()).state, 'unknown');
    for (let revision = 1; revision <= 51; revision++) {
      store.put('owner-a', input.projectId, { expectedRevision: revision, idempotencyKey: `later-save-${revision}`, payload: { ...input.workspace, files: { 'a.ts': `later-${revision}` } } });
    }
    const resumed = resumeWorkspaceSave(record, { request, persist: async () => { throw Error('recovery must not persist'); } });
    assert.equal((await resumed.submit()).code, 'save_snapshot_unavailable');
    assert.equal(resumed.status().state, 'unknown');
    assert.deepEqual(calls, ['PUT', 'GET', 'GET']);
    assert.equal(store.get('owner-a', input.projectId).files['a.ts'], 'later-51');
  } finally { store.close(); }
});

test('a lost rejection is recovered from the original durable outcome without replay', async () => {
  const store = createWorkspaceStore({ filename: ':memory:' }); let record; const calls = [];
  try {
    const initial = { ...input, expectedRevision: 0 };
    const request = async (url, options) => {
      calls.push(options.method || 'GET');
      if (options.method === 'PUT') {
        store.nativeJournalDatabase().prepare('INSERT INTO workspaces(owner_id,project_id,revision,payload,updated_at) VALUES(?,?,?,?,?)').run('owner-a', input.projectId, 1, JSON.stringify(input.workspace), new Date().toISOString());
        const body = JSON.parse(options.body);
        assert.throws(() => store.put('owner-a', input.projectId, { expectedRevision: body.expectedRevision, idempotencyKey: body.idempotencyKey, payload: body.workspace }), { code: 'revision_conflict' });
        throw Error('rejection reply lost');
      }
      if (url.includes('view=mutation')) return json({ error: 'missing' }, 404);
      return json({ outcome: store.saveIntentOutcome('owner-a', input.projectId, input.idempotencyKey) });
    };
    const operation = createWorkspaceSave(initial, { request, persist: async value => { record = structuredClone(value); store.prepareSaveIntent('owner-a', input.projectId, value.intent); } });
    assert.equal((await operation.submit()).state, 'unknown');
    const resumed = resumeWorkspaceSave(record, { request, persist: async () => { throw Error('recovery must not persist'); } });
    assert.deepEqual(await resumed.submit(), { state: 'rejected', code: 'revision_conflict' });
    assert.deepEqual(calls, ['PUT', 'GET', 'GET']);
    assert.equal(store.pendingSaveIntent('owner-a', input.projectId).state, 'rejected');
  } finally { store.close(); }
});
