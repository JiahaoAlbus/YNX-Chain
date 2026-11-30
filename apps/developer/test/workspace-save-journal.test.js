import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import test from 'node:test';
import { createWorkspaceRuntime } from '../services/workspace-agent/src/runtime.mjs';
import { createWorkspaceStore } from '../services/workspace-manager/src/store.mjs';
import { createWorkspaceSave, resumeWorkspaceSave } from '../frontend/src/runtime/workspaceSave.ts';
import { adoptRecoveredWorkspace } from '../frontend/src/runtime/workspaceSaveAdoption.ts';

const compiled = await build({ entryPoints: [fileURLToPath(new URL('../frontend/src/runtime/workspaceSaveJournal.ts', import.meta.url))], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022' });
const { createWorkspaceSaveJournal } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
const coordinatorCompiled = await build({ entryPoints: [fileURLToPath(new URL('../frontend/src/runtime/workspaceSaveCoordinator.ts', import.meta.url))], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022' });
const { createWorkspaceSaveCoordinator } = await import(`data:text/javascript;base64,${Buffer.from(coordinatorCompiled.outputFiles[0].text).toString('base64')}`);
const workspace = { name: 'Fixture', files: { 'a.ts': 'original' }, folders: [], open: ['a.ts'], active: 'a.ts' };

test('authenticated journal recovers a lost original PUT through the actual runtime route', async () => {
  const store = createWorkspaceStore({ filename: ':memory:' });
  const runtime = createWorkspaceRuntime({ workspaceStore: store, sessionKey: Buffer.alloc(32, 7), guestAdmission: { admit: () => true, close() {}, revoke() {} } });
  const server = createServer((req, res) => runtime.handler(req, res).then(handled => { if (!handled) res.writeHead(404).end(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`, cookie = (await fetch(`${base}/runtime/health`)).headers.get('set-cookie').split(';')[0], calls = [];
    let losePut = true;
    const request = async (url, init) => {
      calls.push([url, init.method || 'GET']);
      const response = await fetch(base + url, { ...init, headers: { ...init.headers, cookie } });
      if (init.method === 'PUT' && losePut) { losePut = false; await response.text(); throw Error('reply lost'); }
      return response;
    };
    const journal = createWorkspaceSaveJournal(request);
    const operation = createWorkspaceSave({ projectId: 'fixture-project', expectedRevision: 0, idempotencyKey: 'original-save-001', workspace }, { request, persist: journal.persist });
    assert.equal((await operation.submit()).state, 'unknown');
    const record = await journal.load('fixture-project');
    const resumed = resumeWorkspaceSave(record, { request, persist: journal.persist });
    assert.equal((await resumed.submit()).state, 'saved');
    await journal.confirm(resumed.intent);
    assert.equal(await journal.load('fixture-project'), null);
    assert.equal(calls.filter(call => call[1] === 'PUT').length, 1);
    assert.ok(calls.some(call => call[0].includes('view=mutation')));
    assert.ok(calls.some(call => call[0].includes('view=snapshot')));
  } finally { await new Promise(resolve => server.close(resolve)); store.close(); }
});

test('an unverified journal acknowledgement never dispatches the workspace write', async () => {
  let writes = 0;
  const request = async (_url, init) => { if (init.method === 'PUT') writes++; return new Response(JSON.stringify({ protocolVersion: 'ynx-code/v1', intent: { state: 'pending', requestHash: 'bad' } }), { status: 200 }); };
  const journal = createWorkspaceSaveJournal(request);
  const operation = createWorkspaceSave({ projectId: 'fixture-project', expectedRevision: 0, idempotencyKey: 'original-save-001', workspace }, { request, persist: journal.persist });
  await assert.rejects(operation.submit(), /unconfirmed/);
  assert.equal(writes, 0);
});

test('a lost rejection remains discoverable until the original rejection is acknowledged', async () => {
  const store = createWorkspaceStore({ filename: ':memory:' });
  const runtime = createWorkspaceRuntime({ workspaceStore: store, sessionKey: Buffer.alloc(32, 7), guestAdmission: { admit: () => true, close() {}, revoke() {} } });
  const server = createServer((req, res) => runtime.handler(req, res).then(handled => { if (!handled) res.writeHead(404).end(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`, cookie = (await fetch(`${base}/runtime/health`)).headers.get('set-cookie').split(';')[0], calls = [];
    const request = async (url, init) => {
      calls.push([url, init.method || 'GET']);
      if (init.method === 'PUT') {
        const db = store.nativeJournalDatabase(), row = db.prepare('SELECT owner_id,project_id FROM workspace_save_intents WHERE state=?').get('pending');
        db.prepare('INSERT INTO workspaces(owner_id,project_id,revision,payload,updated_at) VALUES(?,?,?,?,?)').run(row.owner_id, row.project_id, 1, JSON.stringify(workspace), new Date().toISOString());
      }
      const response = await fetch(base + url, { ...init, headers: { ...init.headers, cookie } });
      if (init.method === 'PUT') { assert.equal(response.status, 409); await response.text(); throw Error('rejection reply lost'); }
      return response;
    };
    const journal = createWorkspaceSaveJournal(request);
    const operation = createWorkspaceSave({ projectId: 'fixture-project', expectedRevision: 0, idempotencyKey: 'original-save-001', workspace }, { request, persist: journal.persist });
    assert.equal((await operation.submit()).state, 'unknown');
    const record = await journal.load('fixture-project'), resumed = resumeWorkspaceSave(record, { request, persist: journal.persist });
    assert.deepEqual(await resumed.submit(), { state: 'rejected', code: 'revision_conflict' });
    assert.ok(await journal.load('fixture-project'));
    await journal.acknowledgeRejection(resumed.intent);
    assert.equal(await journal.load('fixture-project'), null);
    assert.equal(calls.filter(call => call[1] === 'PUT').length, 1);
  } finally { await new Promise(resolve => server.close(resolve)); store.close(); }
});

test('coordinator recovers the original before allowing a later workspace save', async () => {
  const store = createWorkspaceStore({ filename: ':memory:' });
  const runtime = createWorkspaceRuntime({ workspaceStore: store, sessionKey: Buffer.alloc(32, 7), guestAdmission: { admit: () => true, close() {}, revoke() {} } });
  const server = createServer((req, res) => runtime.handler(req, res).then(handled => { if (!handled) res.writeHead(404).end(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`, cookie = (await fetch(`${base}/runtime/health`)).headers.get('set-cookie').split(';')[0];
    let loseFirst = true, writes = 0;
    const request = async (url, init) => {
      const response = await fetch(base + url, { ...init, headers: { ...init.headers, cookie } });
      if (init.method === 'PUT') { writes++; if (loseFirst) { loseFirst = false; await response.text(); throw Error('reply lost'); } }
      return response;
    };
    const first = createWorkspaceSaveCoordinator('fixture-project', request);
    assert.equal((await first.save(0, workspace)).state, 'unknown');
    const later = { ...workspace, files: { 'a.ts': 'later' } }, restarted = createWorkspaceSaveCoordinator('fixture-project', request);
    const recovered = await restarted.recover();
    assert.equal(recovered.state, 'recovered'); assert.equal(recovered.workspace.files['a.ts'], 'original'); assert.equal(writes, 1);
    assert.equal((await restarted.recover()).state, 'recovered');
    assert.equal(writes, 1);
    await restarted.confirmSaved(recovered.intent);
    const saved = await restarted.save(recovered.workspace.revision, later);
    assert.equal(saved.state, 'saved'); assert.equal(saved.workspace.files['a.ts'], 'later'); assert.equal(writes, 2);
  } finally { await new Promise(resolve => server.close(resolve)); store.close(); }
});

test('recovery with no original record performs no mutation', async () => {
  const calls = [];
  const request = async (_url, init) => { calls.push(init.method || 'GET'); return new Response(JSON.stringify({ protocolVersion: 'ynx-code/v1', pending: null }), { status: 200 }); };
  const coordinator = createWorkspaceSaveCoordinator('fixture-project', request);
  assert.deepEqual(await coordinator.recover(), { state: 'idle' });
  assert.deepEqual(calls, ['GET']);
});

test('a different save cannot share an in-flight save acknowledgement', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const request = async (_url, init) => { if (!init.method) { await gate; return new Response(JSON.stringify({ protocolVersion: 'ynx-code/v1', pending: null }), { status: 200 }); } throw Error('fixture stops after lookup'); };
  const coordinator = createWorkspaceSaveCoordinator('fixture-project', request);
  const first = coordinator.save(0, workspace);
  assert.deepEqual(await coordinator.save(0, { ...workspace, files: { 'a.ts': 'later' } }), { state: 'unknown', code: 'save_in_progress' });
  release(); assert.equal((await first).state, 'unknown');
});

test('real routed recovery keeps the original until current local edits are preserved', async () => {
  const store = createWorkspaceStore({ filename: ':memory:' });
  const runtime = createWorkspaceRuntime({ workspaceStore: store, sessionKey: Buffer.alloc(32, 7), guestAdmission: { admit: () => true, close() {}, revoke() {} } });
  const server = createServer((req, res) => runtime.handler(req, res).then(handled => { if (!handled) res.writeHead(404).end(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`, cookie = (await fetch(`${base}/runtime/health`)).headers.get('set-cookie').split(';')[0];
    let loseFirst = true, writes = 0, release;
    const request = async (url, init) => {
      const response = await fetch(base + url, { ...init, headers: { ...init.headers, cookie } });
      if (init.method === 'PUT') { writes++; if (loseFirst) { loseFirst = false; await response.text(); throw Error('reply lost'); } }
      return response;
    };
    const original = createWorkspaceSaveCoordinator('fixture-project', request);
    assert.equal((await original.save(0, workspace)).state, 'unknown');
    const restarted = createWorkspaceSaveCoordinator('fixture-project', request), recovered = await restarted.recover();
    assert.equal(recovered.state, 'recovered');
    const journal = createWorkspaceSaveJournal(request), local = { id: 'fixture-project', files: { 'a.ts': 'new local edit' } };
    let persisted; const wait = new Promise(resolve => { release = resolve; });
    const adoption = adoptRecoveredWorkspace(recovered, () => local, async value => { await wait; persisted = structuredClone(value); }, restarted.confirmSaved);
    assert.ok(await journal.load('fixture-project'));
    release(); const adopted = await adoption;
    assert.equal(persisted.files['a.ts'], 'new local edit'); assert.equal(adopted.revision, 1);
    assert.equal(await journal.load('fixture-project'), null); assert.equal(writes, 1);
  } finally { await new Promise(resolve => server.close(resolve)); store.close(); }
});
