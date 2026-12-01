import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { createWorkspaceStore } from '../src/store.mjs';

const payload = { name: 'A', files: { 'main.js': 'original' }, folders: [], open: ['main.js'], active: 'main.js' };
const sessionId = '12345678-1234-4234-8234-123456789abc';
const writerToken = 'a'.repeat(64);
const options = { sessionId, writerToken, expectedRevision: 1 };

test('terminal admission survives reopen and a snapshot is not exit proof', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ynx-terminal-writer-'));
  const filename = join(dir, 'workspace.sqlite');
  let first = createWorkspaceStore({ filename }), second;
  try {
    first.put('owner', 'project', { expectedRevision: 0, idempotencyKey: 'seed-workspace', payload });
    second = createWorkspaceStore({ filename });
    first.claimTerminalWriter('owner', 'project', options);
    assert.throws(() => second.prepareSaveIntent('owner', 'project', { expectedRevision: 1, idempotencyKey: 'editor-save-01', workspace: payload }), { code: 'terminal_writer_unknown' });
    assert.equal(second.releaseWriter('owner', 'project', writerToken), false);
    assert.throws(() => second.put('owner', 'project', { expectedRevision: 1, idempotencyKey: 'wrong-identity', payload, writerToken }), { code: 'terminal_writer_identity_mismatch' });
    assert.equal(first.put('owner', 'project', { expectedRevision: 1, idempotencyKey: `terminal-${sessionId}`, payload, writerToken }).revision, 2);
    assert.equal(second.releaseWriter('owner', 'project', writerToken), false);
    first.close(); second.close(); second = undefined;
    first = createWorkspaceStore({ filename });
    assert.deepEqual(first.terminalWriter('owner', 'project'), { sessionId, expectedRevision: 1, state: 'unknown' });
    assert.throws(() => first.assertWritable('owner', 'project'), { code: 'terminal_writer_unknown' });
    // A missing lease cannot make an unresolved terminal writable.
    first.nativeJournalDatabase().prepare('DELETE FROM workspace_writers WHERE owner_id=? AND project_id=?').run('owner', 'project');
    assert.throws(() => first.assertWritable('owner', 'project', writerToken), { code: 'terminal_writer_unknown' });
    assert.throws(() => first.claimWriter('owner', 'project', { ...options, expectedRevision: 2 }), { code: 'terminal_writer_unknown' });
  } finally { first.close(); second?.close(); await rm(dir, { recursive: true, force: true }); }
});

test('pending editor save prevents terminal admission on another connection', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ynx-terminal-save-'));
  const filename = join(dir, 'workspace.sqlite');
  const first = createWorkspaceStore({ filename }), second = createWorkspaceStore({ filename });
  try {
    first.put('owner', 'project', { expectedRevision: 0, idempotencyKey: 'seed-workspace', payload });
    first.prepareSaveIntent('owner', 'project', { expectedRevision: 1, idempotencyKey: 'editor-save-01', workspace: payload });
    assert.throws(() => second.claimTerminalWriter('owner', 'project', options), { code: 'workspace_save_pending' });
    assert.equal(second.terminalWriter('owner', 'project'), null);
    assert.equal(first.pendingSaveIntent('owner', 'project').idempotencyKey, 'editor-save-01');
  } finally { first.close(); second.close(); await rm(dir, { recursive: true, force: true }); }
});

test('concurrent terminal and save admission have only one winner', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ynx-terminal-race-'));
  const filename = join(dir, 'workspace.sqlite');
  const initial = createWorkspaceStore({ filename });
  initial.put('owner', 'project', { expectedRevision: 0, idempotencyKey: 'seed-workspace', payload });
  initial.close();
  const gate = new SharedArrayBuffer(4), flag = new Int32Array(gate), workers = [];
  const source = `import {parentPort,workerData} from 'node:worker_threads';
    const {createWorkspaceStore}=await import(workerData.url); const store=createWorkspaceStore({filename:workerData.filename});
    parentPort.postMessage({ready:true}); Atomics.wait(new Int32Array(workerData.gate),0,0);
    try { if(workerData.kind==='terminal') store.claimTerminalWriter('owner','project',workerData.options);
      else store.prepareSaveIntent('owner','project',{expectedRevision:1,idempotencyKey:'editor-save-01',workspace:workerData.payload});
      parentPort.postMessage({ok:true}); } catch(error) { parentPort.postMessage({code:error.code}); } finally { store.close(); }`;
  try {
    const starts = ['terminal', 'save'].map(kind => new Promise((resolve, reject) => {
      const worker = new Worker(source, { eval: true, workerData: { url: new URL('../src/store.mjs', import.meta.url).href, filename, gate, kind, options, payload } });
      workers.push(worker); worker.once('error', reject); worker.once('message', () => resolve(worker));
    }));
    await Promise.all(starts);
    const results = workers.map(worker => new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); }));
    Atomics.store(flag, 0, 1); Atomics.notify(flag, 0, 2);
    const outcomes = await Promise.all(results);
    assert.equal(outcomes.filter(result => result.ok).length, 1);
    assert.ok(['terminal_writer_unknown', 'workspace_save_pending'].includes(outcomes.find(result => result.code)?.code), JSON.stringify(outcomes));
  } finally { Atomics.store(flag, 0, 1); Atomics.notify(flag, 0, 2); await Promise.all(workers.map(worker => worker.terminate())); await rm(dir, { recursive: true, force: true }); }
});
