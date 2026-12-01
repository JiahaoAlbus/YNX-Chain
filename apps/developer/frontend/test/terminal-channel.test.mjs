import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createTerminalChannel } from '../src/terminal/channel.ts';
import { createTerminalService } from '../../services/terminal-service/src/service.mjs';

test('terminal input and dimensions wait for the original session to be admitted', () => {
  const frames = [], socket = { readyState: 1, send: frame => frames.push(JSON.parse(frame)) };
  const channel = createTerminalChannel(socket);
  assert.equal(channel.input('before-ready'), false);
  assert.equal(channel.resize(120, 35), false);
  assert.deepEqual(frames, []);
  channel.admit();
  assert.equal(channel.resize(120, 35), true);
  assert.equal(channel.input('after-ready'), true);
  assert.deepEqual(frames, [{ type: 'resize', cols: 120, rows: 35 }, { type: 'input', data: 'after-ready' }]);
  socket.readyState = 2;
  assert.equal(channel.input('closing'), false);
  socket.readyState = 1;
  channel.detach();
  assert.equal(channel.input('detached'), false);
  assert.equal(frames.length, 2);
});

test('terminal dimensions stay within the service limits', () => {
  const frames = [], socket = { readyState: 1, send: frame => frames.push(JSON.parse(frame)) };
  const channel = createTerminalChannel(socket); channel.admit();
  assert.equal(channel.resize(5, 3), true);
  assert.equal(channel.resize(900, 500), true);
  assert.equal(channel.resize(NaN, 10), false);
  assert.deepEqual(frames, [{ type: 'resize', cols: 20, rows: 5 }, { type: 'resize', cols: 400, rows: 200 }]);
});

test('a delayed real WebSocket terminal receives input only after ready', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-channel-')); let proceed, started = 0;
  const gate = new Promise(resolve => { proceed = resolve; });
  const terminal = createTerminalService({ root, ownerForRequest: () => 'owner-a',
    workspaceStore: { get: () => ({ revision: 1, name: 'Fixture', files: {}, folders: [], open: [], active: '' }), put: () => ({ revision: 2 }) },
    containerTerminalBroker: { async openTerminal() { started++; await gate; return {
      launch: { command: process.execPath, args: ['-e', 'process.stdin.on("data", d => process.stdout.write("INPUT:" + d));setTimeout(()=>process.exit(0),3000)'], cwd: root, env: process.env, sandbox: { kind: 'fixture' } },
      assertStopped: async () => {}, collect: async () => ({ files: {}, folders: [] }), release: async () => {},
    }; } } });
  const server = createServer(); server.on('upgrade', terminal.handleUpgrade); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [];
  const socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  const channel = createTerminalChannel(socket);
  const until = async check => { for (let n = 0; n < 300; n++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('terminal response timed out'); };
  try {
    await until(() => started === 1 && socket.readyState === WebSocket.OPEN);
    assert.equal(channel.input('EARLY\n'), false); assert.equal(channel.resize(120, 35), false);
    proceed(); await until(() => frames.some(frame => frame.type === 'ready'));
    channel.admit(); assert.equal(channel.resize(5, 3), true); assert.equal(channel.resize(900, 500), true); assert.equal(channel.resize(120, 35), true); assert.equal(channel.input('AFTER\n'), true);
    await until(() => frames.some(frame => frame.type === 'output' && frame.data.includes('INPUT:AFTER')));
    assert.equal(frames.some(frame => frame.type === 'output' && frame.data.includes('EARLY')), false);
    assert.equal(frames.some(frame => frame.code === 'invalid_terminal_message'), false);
    socket.send(JSON.stringify({ type: 'close' })); await until(() => frames.some(frame => frame.type === 'exit'));
    assert.ok(frames.some(frame => frame.type === 'workspace-synced'));
  } finally {
    proceed(); channel.detach(); socket.terminate(); await terminal.close().catch(() => {});
    await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});
