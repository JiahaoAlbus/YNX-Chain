import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fork } from 'node:child_process';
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

test('separate processes racing terminal and save admission have only one winner', { timeout: 10000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ynx-terminal-race-'));
  const filename = join(dir, 'workspace.sqlite');
  const initial = createWorkspaceStore({ filename });
  initial.put('owner', 'project', { expectedRevision: 0, idempotencyKey: 'seed-workspace', payload });
  initial.close();
  const workers = [];
  const source = `const {createWorkspaceStore}=await import(process.env.YNX_TEST_STORE_URL);
    const store=createWorkspaceStore({filename:process.env.YNX_TEST_DB}); process.send({ready:true});
    process.once('message', message => { try {
      if(message.kind==='terminal') store.claimTerminalWriter('owner','project',message.options);
      else store.prepareSaveIntent('owner','project',{expectedRevision:1,idempotencyKey:'editor-save-01',workspace:message.payload});
      process.send({ok:true}); } catch(error) { process.send({code:error.code}); } finally { store.close(); process.disconnect(); } });`;
  const script = join(dir, 'worker.mjs');
  try {
    await writeFile(script, source);
    const starts = ['terminal', 'save'].map(() => new Promise((resolve, reject) => {
      const worker = fork(script, [], { env: { ...process.env, YNX_TEST_STORE_URL: new URL('../src/store.mjs', import.meta.url).href, YNX_TEST_DB: filename }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      workers.push(worker); worker.once('error', reject); worker.once('exit', code => reject(Error(`Admission worker exited before ready: ${code}`))); worker.once('message', () => resolve(worker));
    }));
    await Promise.all(starts);
    const results = workers.map(worker => new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); worker.once('exit', code => reject(Error(`Admission worker exited before result: ${code}`))); }));
    workers[0].send({ kind: 'terminal', options, payload }); workers[1].send({ kind: 'save', options, payload });
    const outcomes = await Promise.all(results);
    assert.equal(outcomes.filter(result => result.ok).length, 1);
    assert.ok(['terminal_writer_unknown', 'workspace_save_pending'].includes(outcomes.find(result => result.code)?.code), JSON.stringify(outcomes));
  } finally {
    for (const worker of workers) if (worker.connected) worker.disconnect();
    await Promise.all(workers.map(worker => worker.exitCode === null && worker.signalCode === null ? new Promise(resolve => worker.once('exit', resolve)) : undefined));
    await rm(dir, { recursive: true, force: true });
  }
});
