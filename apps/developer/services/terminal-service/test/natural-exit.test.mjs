import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import WebSocket from 'ws';

test('a naturally exited PTY is not signalled again during workspace synchronization', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-natural-exit-'));
  const wrapper = join(root, 'pty-wrapper.mjs'), require = createRequire(import.meta.url);
  await writeFile(wrapper, `import {createRequire} from 'node:module'; const pty=createRequire(import.meta.url)(${JSON.stringify(require.resolve('node-pty'))}); export function spawn(...args) {const terminal=pty.spawn(...args),kill=terminal.kill.bind(terminal); terminal.kill=(signal)=>{globalThis.__ynxTestKillSignals.push(signal);return kill(signal)};return terminal}`);
  globalThis.__ynxTestKillSignals = [];
  const hook = registerHooks({ resolve(specifier, context, next) { if (specifier === 'node-pty' && context.parentURL?.includes('/terminal-service/src/service.mjs')) return next(pathToFileURL(wrapper).href, context); return next(specifier, context); } });
  let createTerminalService;
  try { ({ createTerminalService } = await import('../src/service.mjs')); } finally { hook.deregister(); }
  const terminal = createTerminalService({ root: join(root, 'scratch'), ownerForRequest: () => 'owner-a',
    workspaceStore: { get: () => ({ revision: 1, name: 'Fixture', files: {}, folders: [], open: [], active: '' }), put: () => ({ revision: 2 }) },
    containerTerminalBroker: { async openTerminal() { return {
      launch: { command: process.execPath, args: ['-e', 'setTimeout(()=>process.exit(0),50)'], cwd: root, env: process.env, sandbox: { kind: 'fixture' } },
      assertStopped: async () => {}, collect: async () => ({ files: {}, folders: [] }), release: async () => {},
    }; } } });
  const server = createServer(); server.on('upgrade', terminal.handleUpgrade); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, messages = [];
  const socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project&runtimeId=0123456789abcdef01234567`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => messages.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  try {
    for (let n = 0; !messages.some(message => message.type === 'exit') && n < 500; n++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(messages.some(message => message.type === 'workspace-synced'));
    assert.ok(messages.some(message => message.type === 'exit'));
    assert.deepEqual(globalThis.__ynxTestKillSignals, []);
  } finally {
    socket.terminate(); await terminal.close().catch(() => {}); await new Promise(resolve => server.close(resolve));
    delete globalThis.__ynxTestKillSignals; await rm(root, { recursive: true, force: true });
  }
});
