import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createTerminalService } from '../src/service.mjs';

async function until(check) {
  for (let n = 0; n < 300; n++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw Error('Terminal response timed out');
}
test('invalid JSON values leave the original terminal usable', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-message-'));
  const terminal = createTerminalService({ root, ownerForRequest: () => 'owner-a',
    workspaceStore: { get: () => ({ revision: 1, name: 'Fixture', files: {}, folders: [], open: [], active: '' }), put: () => ({ revision: 2 }) },
    containerTerminalBroker: { async openTerminal() { return {
      launch: { command: process.execPath, args: ['-e', 'process.stdin.on("data", d => process.stdout.write("INPUT:" + d));setTimeout(()=>process.exit(0),3000)'], cwd: root, env: process.env, sandbox: { kind: 'fixture' } },
      assertStopped: async () => {}, collect: async () => ({ files: {}, folders: [] }), release: async () => {},
    }; } } });
  const server = createServer(); server.on('upgrade', terminal.handleUpgrade);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, messages = [];
  const socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => messages.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  try {
    await until(() => messages.some(message => message.type === 'ready'));
    for (const [index, frame] of ['null', '[]', '42'].entries()) {
      socket.send(frame);
      await until(() => messages.filter(message => message.code === 'invalid_terminal_message').length === index + 1);
    }
    socket.send(JSON.stringify({ type: 'input', data: 'DO-NOT-SEND\n', inputId: 0 }));
    await until(() => messages.filter(message => message.code === 'invalid_terminal_message').length === 4);
    assert.equal(terminal.status().active, 1);
    socket.send(JSON.stringify({ type: 'input', data: 'STILL-WORKS\n', inputId: 7 }));
    await until(() => messages.some(message => message.type === 'input-accepted' && message.inputId === 7));
    await until(() => messages.some(message => message.type === 'output' && message.data.includes('INPUT:STILL-WORKS')));
    assert.equal(messages.some(message => message.type === 'output' && message.data.includes('DO-NOT-SEND')), false);
    socket.send(JSON.stringify({ type: 'close' }));
    await until(() => messages.some(message => message.type === 'exit'));
    assert.ok(messages.some(message => message.type === 'workspace-synced'));
  } finally {
    socket.terminate(); await terminal.close().catch(() => {});
    await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});
