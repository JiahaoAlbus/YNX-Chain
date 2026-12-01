import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createTerminalService } from '../src/service.mjs';
import { createWorkspaceStore } from '../../workspace-manager/src/store.mjs';

for (const globalLimit of [false, true]) test(`a pending terminal startup counts against the ${globalLimit ? 'global' : 'owner'} admission limit`, { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-start-admission-'));
  let release, opens = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const terminal = createTerminalService({ root, maxSessions: globalLimit ? 1 : 16, maxOwnerSessions: globalLimit ? 2 : 1, ownerForRequest: request => request.headers['x-owner'],
    workspaceStore: { get: () => ({ revision: 1, name: 'Fixture', files: {}, folders: [], open: [], active: '' }) },
    containerTerminalBroker: { async openTerminal() { opens++; await gate; throw Error('Fixture startup stopped'); } } });
  const server = createServer(); server.on('upgrade', terminal.handleUpgrade);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, url = `ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`;
  const connect = (owner = 'owner-a') => new WebSocket(url, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}`, 'x-owner': owner } });
  const sockets = [];
  try {
    const first = connect(); sockets.push(first); first.on('error', () => {});
    await new Promise((resolve, reject) => { first.once('open', resolve); first.once('error', reject); });
    for (let n = 0; opens !== 1 && n < 200; n++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(opens, 1);
    assert.throws(() => terminal.assertProjectQuiescent('owner-a', 'project'), { code: 'core_project_busy' });
    assert.doesNotThrow(() => terminal.assertProjectQuiescent('owner-b', 'project'));
    assert.doesNotThrow(() => terminal.assertProjectQuiescent('owner-a', 'other-project'));
    const second = connect(globalLimit ? 'owner-b' : 'owner-a'); sockets.push(second); second.on('error', () => {});
    const result = await new Promise(resolve => { second.once('unexpected-response', (_req, response) => { response.resume(); resolve(response.statusCode); }); second.once('open', () => resolve('opened')); });
    assert.equal(result, 403);
    assert.equal(opens, 1);
    release(); await new Promise(resolve => first.once('close', resolve));
    assert.doesNotThrow(() => terminal.assertProjectQuiescent('owner-a', 'project'));
    const third = connect(); sockets.push(third); third.on('error', () => {});
    await new Promise((resolve, reject) => { third.once('open', resolve); third.once('error', reject); });
    await new Promise(resolve => third.once('close', resolve));
    assert.equal(opens, 2);
  } finally {
    release(); for (const socket of sockets) socket.terminate();
    await terminal.close(); await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});

test('disconnect before remote startup finishes does not launch an unreachable terminal', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-disconnect-start-'));
  const marker = join(root, 'launched'); let proceed, started = 0, released = 0;
  const gate = new Promise(resolve => { proceed = resolve; });
  const terminal = createTerminalService({ root, ownerForRequest: () => 'owner-a',
    workspaceStore: { get: () => ({ revision: 1, name: 'Fixture', files: {}, folders: [], open: [], active: '' }) },
    containerTerminalBroker: { async openTerminal() { started++; await gate; return {
      launch: { command: process.execPath, args: ['-e', 'require("node:fs").writeFileSync(process.argv[1], "started");setInterval(()=>{},1000)', marker], cwd: root, env: process.env, sandbox: { kind: 'fixture' } },
      async release() { released++; },
    }; } } });
  const server = createServer(); server.on('upgrade', terminal.handleUpgrade);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`;
  const socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
  socket.on('error', () => {});
  try {
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    for (let n = 0; started !== 1 && n < 200; n++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(started, 1);
    await new Promise(resolve => { socket.once('close', resolve); socket.close(); });
    proceed();
    for (let n = 0; terminal.status().starting && n < 300; n++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(terminal.status().starting, 0);
    assert.equal(terminal.status().active, 0);
    assert.equal(released, 1);
    await assert.rejects(access(marker), { code: 'ENOENT' });
  } finally {
    proceed(); socket.terminate(); await terminal.close().catch(() => {});
    await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});

test('a save during remote preparation prevents a terminal from starting on the stale snapshot', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-stale-start-'));
  const store = createWorkspaceStore({ filename: join(root, 'workspace.sqlite') });
  const workspace = { name: 'Fixture', files: { 'main.js': 'old' }, folders: [], open: ['main.js'], active: 'main.js' };
  store.put('owner-a', 'project', { expectedRevision: 0, idempotencyKey: 'initial-save-001', payload: workspace });
  let proceed, started = 0, released = 0;
  const gate = new Promise(resolve => { proceed = resolve; });
  const terminal = createTerminalService({ root: join(root, 'scratch'), workspaceStore: store, ownerForRequest: () => 'owner-a',
    containerTerminalBroker: { async openTerminal() { started++; await gate; return {
      launch: { command: process.execPath, args: ['-e', 'setTimeout(()=>process.exit(0),1000)'], cwd: root, env: process.env, sandbox: { kind: 'fixture' } },
      assertStopped: async () => {}, collect: async () => ({ files: workspace.files, folders: [] }), release: async () => { released++; },
    }; } } });
  const server = createServer(); server.on('upgrade', terminal.handleUpgrade);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, messages = [];
  const socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => messages.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  try {
    for (let n = 0; !started && n < 300; n++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(started, 1);
    store.put('owner-a', 'project', { expectedRevision: 1, idempotencyKey: 'newer-save-0001', payload: { ...workspace, files: { 'main.js': 'new' } } });
    proceed();
    for (let n = 0; !messages.some(value => value.type === 'ready' || value.type === 'error') && n < 300; n++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(messages.some(value => value.type === 'ready'), false);
    assert.equal(messages.find(value => value.type === 'error')?.code, 'revision_conflict');
    assert.equal(store.get('owner-a', 'project').files['main.js'], 'new');
    assert.equal(released, 1);
  } finally {
    proceed(); socket.terminate(); await terminal.close().catch(() => {}); await new Promise(resolve => server.close(resolve));
    store.close(); await rm(root, { recursive: true, force: true });
  }
});
