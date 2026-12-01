import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import WebSocket from 'ws';

for (const failedHandler of ['onData', 'onExit']) test(`PTY ${failedHandler} initialization failure retains the local workspace and never announces readiness`, { timeout: 15000 }, async t => {
  if (process.platform !== 'darwin') { t.skip('Requires the macOS sandbox'); return; }
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-startup-'));
  const wrapper = join(root, 'pty-wrapper.mjs'), require = createRequire(import.meta.url);
  await writeFile(wrapper, `import {createRequire} from 'node:module'; const pty=createRequire(import.meta.url)(${JSON.stringify(require.resolve('node-pty'))}); export function spawn(...args) {const terminal=pty.spawn(...args); globalThis.__ynxFixtureTerminal=terminal; return new Proxy(terminal,{get(target,key) { if(key===${JSON.stringify(failedHandler)}) return ()=>{throw Error('fixture handler registration failure')}; const value=Reflect.get(target,key,target); return typeof value==='function' ? value.bind(target) : value; }});}`);
  const hook = registerHooks({ resolve(specifier, context, next) { if (specifier === 'node-pty' && context.parentURL?.includes('/terminal-service/src/service.mjs')) return next(pathToFileURL(wrapper).href, context); return next(specifier, context); } });
  let createTerminalService;
  try { ({ createTerminalService } = await import(`../src/service.mjs?fixture=${failedHandler}`)); } finally { hook.deregister(); }
  const service = createTerminalService({ root: join(root, 'sessions'), ownerForRequest: () => 'owner-a', sandbox: { kind: 'macos-sandbox-exec', ready: true }, workspaceStore: { get: () => ({ revision: 1, name: 'Fixture', files: { 'original.txt': 'original' }, folders: [], open: [], active: '' }) } });
  const server = createServer(); server.on('upgrade', service.handleUpgrade); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [], socket = new WebSocket(`ws://${address}/runtime/terminals?projectId=project`, 'ynx-code-terminal-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  try {
    await new Promise((resolve, reject) => { const timeout = setTimeout(() => reject(Error('startup fixture timed out')), 10000); socket.on('close', () => { clearTimeout(timeout); resolve(); }); });
    assert.ok(globalThis.__ynxFixtureTerminal, `PTY not started: ${JSON.stringify(frames)}`);
    assert.equal(frames.some(value => value.type === 'ready'), false);
    assert.equal(frames.find(value => value.type === 'error')?.code, 'interactive_cleanup_failed');
    assert.ok((await readdir(join(root, 'sessions'))).some(name => name.startsWith('terminal-')));
    assert.equal(service.status().recoveryRequired, 1);
    const records = await readdir(join(root, 'sessions', '.recovery'));
    assert.equal(records.length, 1);
    const record = JSON.parse(await readFile(join(root, 'sessions', '.recovery', records[0]), 'utf8'));
    assert.equal(record.reason, failedHandler === 'onExit' ? 'child_exit_timeout' : 'terminal_descendant_unconfirmed');
    assert.equal(record.payload, null);
  } finally {
    try { globalThis.__ynxFixtureTerminal?.kill('SIGKILL'); } catch {}
    delete globalThis.__ynxFixtureTerminal;
    socket.terminate(); await service.close().catch(() => {}); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});
