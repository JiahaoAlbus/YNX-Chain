import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { access, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createDebugService } from '../src/service.mjs';

for (const kind of ['c', 'cpp', 'invalid']) test(`real macOS ${kind} debug service uses the restricted toolchain`, { timeout: 30000 }, async t => {
  if (process.platform !== 'darwin') { t.skip('Requires the Apple toolchain'); return; }
  const adapter = '/Library/Developer/CommandLineTools/usr/bin/lldb-dap';
  try { await access(adapter); await access('/Library/Developer/CommandLineTools/usr/bin/clang'); } catch { t.skip('Apple Command Line Tools are unavailable'); return; }
  const root = await mkdtemp(join(tmpdir(), 'ynx 调试 工作区 ')), source = kind === 'cpp' ? 'main 调试.cpp' : 'main 调试.c';
  const content = kind === 'cpp' ? '#include <iostream>\nint main(){std::cout << 1;}\n' : kind === 'invalid' ? 'this is not valid C\n' : '#include <stdio.h>\nint main(void){puts("ok");}\n';
  const debug = createDebugService({ root: join(root, 'sessions'), journalFilename: join(root, 'journal.sqlite'), adapterPath: adapter, sandbox: { kind: 'macos-sandbox-exec', ready: true }, ownerForRequest: () => 'owner-a', workspaceStore: { get: () => ({ files: { [source]: content } }) } });
  const server = createServer(); server.on('upgrade', debug.handleUpgrade); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [], socket = new WebSocket(`ws://${address}/runtime/debug?projectId=project&activePath=${encodeURIComponent(source)}`, 'ynx-code-dap-v1', { headers: { origin: `http://${address}` } });
  let rejected;
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  socket.on('unexpected-response', (_request, response) => { rejected = response.statusCode; response.resume(); });
  const until = async check => { for (let i = 0; i < 2000; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error(`debug fixture timed out: ${JSON.stringify(frames)}`); };
  try {
    await until(() => rejected || frames.some(frame => frame.type === 'ready' || frame.type === 'error'));
    assert.equal(rejected, undefined, `debug handshake rejected: ${rejected}`);
    if (kind === 'invalid') {
      assert.equal(frames.find(frame => frame.type === 'error')?.code, 'debug_build_failed');
      assert.equal(frames.some(frame => frame.type === 'ready'), false);
      assert.equal(debug.status().recoveryRequired, 1);
      assert.equal((await readdir(join(root, 'sessions'))).length, 1);
      return;
    }
    assert.ok(frames.some(frame => frame.type === 'ready'), JSON.stringify(frames));
    const workspaces = await readdir(join(root, 'sessions')); assert.equal(workspaces.length, 1);
    const build = join(root, 'sessions', workspaces[0], '.ynx-build');
    assert.ok((await stat(join(build, 'debug-object.o'))).isFile());
    assert.ok((await stat(join(build, 'debug-program'))).isFile());
    socket.send(JSON.stringify({ type: 'dap', message: { seq: 1, type: 'request', command: 'initialize', arguments: { clientID: 'ynx-code', adapterID: 'lldb', linesStartAt1: true, columnsStartAt1: true, pathFormat: 'path' } } }));
    await until(() => frames.some(frame => frame.type === 'dap' && frame.message?.type === 'response' && frame.message.request_seq === 1) || frames.some(frame => frame.type === 'error'));
    assert.equal(frames.find(frame => frame.type === 'dap' && frame.message?.request_seq === 1)?.message?.success, true, JSON.stringify(frames));
    socket.send(JSON.stringify({ type: 'stop' }));
    await until(() => frames.some(frame => frame.type === 'exit' || frame.type === 'error'));
    assert.ok(frames.some(frame => frame.type === 'exit'), JSON.stringify(frames));
  } finally { socket.terminate(); await debug.close().catch(() => {}); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }); }
});
