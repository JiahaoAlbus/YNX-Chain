import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createTerminalService } from '../src/service.mjs';

async function until(check) {
  for (let n = 0; n < 500; n++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw Error('Terminal replay timed out');
}
for (const truncated of [false, true]) test(`reconnected terminal reports ${truncated ? 'truncated' : 'complete'} replay`, { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-replay-limit-'));
  const terminal = createTerminalService({ root, ownerForRequest: () => 'owner-a',
    workspaceStore: { get: () => ({ revision: 1, name: 'Fixture', files: {}, folders: [], open: [], active: '' }), put: () => ({ revision: 2 }) },
    containerTerminalBroker: { async openTerminal() { return {
      launch: { command: process.execPath, args: ['-e', `process.stdout.write("a".repeat(${truncated ? 300000 : 100})+"REPLAY_END");setTimeout(()=>process.exit(0),5000)`], cwd: root, env: process.env, sandbox: { kind: 'fixture' } },
      assertStopped: async () => {}, collect: async () => ({ files: {}, folders: [] }), release: async () => {},
    }; } } });
  const server = createServer(); server.on('upgrade', terminal.handleUpgrade); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, base = `ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`;
  const connect = url => new WebSocket(url, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
  const first = connect(base), messages = []; let resumed;
  first.on('message', raw => messages.push(JSON.parse(String(raw)))); first.on('error', () => {});
  try {
    await until(() => messages.some(message => message.type === 'ready') && messages.filter(message => message.type === 'output').map(message => message.data).join('').includes('REPLAY_END'));
    const id = messages.find(message => message.type === 'ready').sessionId;
    await new Promise(resolve => { first.once('close', resolve); first.close(); });
    const replay = []; resumed = connect(`${base}&sessionId=${id}`);
    resumed.on('message', raw => replay.push(JSON.parse(String(raw)))); resumed.on('error', () => {});
    await until(() => replay.some(message => message.type === 'replay'));
    const frame = replay.find(message => message.type === 'replay');
    assert.equal(frame.truncated, truncated); assert.ok(Buffer.byteLength(frame.data) <= 256 * 1024); assert.match(frame.data, /REPLAY_END/);
    resumed.send(JSON.stringify({ type: 'close' })); await until(() => replay.some(message => message.type === 'exit'));
  } finally {
    first.terminate(); resumed?.terminate(); await terminal.close().catch(() => {});
    await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});
