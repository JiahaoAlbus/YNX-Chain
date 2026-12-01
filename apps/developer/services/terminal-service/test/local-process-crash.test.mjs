import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import WebSocket from 'ws';
import { createWorkspaceStore } from '../../workspace-manager/src/store.mjs';

test('local terminal changes remain identifiable after the actual backend process crashes', { timeout: 20000 }, async t => {
  if (process.platform !== 'darwin') { t.skip('Requires the macOS sandbox'); return; }
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-process-crash-'));
  let store = createWorkspaceStore({ filename: join(root, 'workspace.sqlite') });
  store.put('owner-a', 'project', { expectedRevision: 0, idempotencyKey: 'crash-seed', payload: { name: 'Fixture', files: {}, folders: [], open: [], active: '' } }); store.close(); store = undefined;
  const fixture = fileURLToPath(new URL('./fixtures/local-crash-backend.mjs', import.meta.url));
  let backend, socket;
  const startBackend = async () => {
    backend = fork(fixture, [root], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const [message] = await once(backend, 'message'); return `127.0.0.1:${message.port}`;
  };
  const stopBackend = async () => { if (backend && backend.exitCode === null && backend.signalCode === null) { const exited = once(backend, 'exit'); backend.kill('SIGKILL'); await exited; } backend = undefined; };
  const until = async check => { for (let i = 0; i < 600; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('crash fixture timed out'); };
  try {
    let address = await startBackend(), frames = [];
    socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
    socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
    await until(() => frames.some(value => value.type === 'ready'));
    const id = frames.find(value => value.type === 'ready').sessionId;
    socket.send(JSON.stringify({ type: 'input', inputId: 1, data: "trap '' HUP; printf crash-change > crash-edit.txt; (sleep 1; printf -- -late >> crash-edit.txt) & printf 'FIXTURE_PID:%s\\n' $$; sleep 2; exit\n" }));
    let shellPid;
    await until(() => { const output = frames.filter(value => value.type === 'output').map(value => value.data).join(''); const match = output.match(/FIXTURE_PID:(\d+)\r?\n/); if (match) shellPid = Number(match[1]); return Boolean(shellPid); });
    await stopBackend(); socket.terminate(); socket = undefined;
    store = createWorkspaceStore({ filename: join(root, 'workspace.sqlite') });
    const row = store.nativeJournalDatabase().prepare('SELECT session_id,workspace_directory FROM terminal_local_reservations WHERE owner_id=? AND project_id=?').get('owner-a', 'project');
    assert.equal(row.session_id, id); assert.match(row.workspace_directory, /^terminal-[A-Za-z0-9]+$/);
    assert.equal(await readFile(join(root, 'sessions', row.workspace_directory, 'crash-edit.txt'), 'utf8'), 'crash-change');
    store.close(); store = undefined;
    address = await startBackend();
    let response = await fetch(`http://${address}/runtime/terminals?projectId=project`), value = await response.json();
    assert.equal(value.terminals.length, 1); assert.equal(value.terminals[0].sessionId, id); assert.equal(value.terminals[0].originalUnavailable, true);
    response = await fetch(`http://${address}/runtime/terminals/${id}`, { method: 'DELETE' });
    assert.equal(response.status, 503); assert.equal((await response.json()).code, 'terminal_original_unavailable');
    frames = [];
    socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
    socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
    await until(() => frames.some(frame => frame.type === 'error'));
    assert.equal(frames.find(frame => frame.type === 'error').code, 'terminal_recovery_required');
    assert.equal(frames.some(frame => frame.type === 'ready'), false);
    const originalFile = join(root, 'sessions', row.workspace_directory, 'crash-edit.txt');
    await until(() => { try { return process.getBuiltinModule('fs').readFileSync(originalFile, 'utf8') === 'crash-change-late'; } catch { return false; } });
    assert.equal(await readFile(originalFile, 'utf8'), 'crash-change-late');
    store = createWorkspaceStore({ filename: join(root, 'workspace.sqlite') });
    assert.equal(store.get('owner-a', 'project').revision, 1);
    assert.equal(store.nativeJournalDatabase().prepare('SELECT count(*) n FROM terminal_stop_receipts WHERE session_id=?').get(id).n, 0);
    store.close(); store = undefined;
    // Wait for the shell created by this fixture to exit before removing its
    // temporary workspace; never signal a process recovered from user data.
    await until(() => { try { process.kill(shellPid, 0); return false; } catch (error) { if (error.code === 'ESRCH') return true; throw error; } });
  } finally { socket?.terminate(); await stopBackend(); store?.close(); await rm(root, { recursive: true, force: true }); }
});
