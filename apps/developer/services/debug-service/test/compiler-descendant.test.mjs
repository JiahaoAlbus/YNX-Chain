import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createDebugService } from '../src/service.mjs';

test('failed local debug compiler cannot erase a workspace while its descendant is still writing', { timeout: 12000 }, async t => {
  if (process.platform !== 'darwin') { t.skip('Requires the macOS process behavior'); return; }
  const root = await mkdtemp(join(tmpdir(), 'ynx-debug-compiler-descendant-')), compiler = join(root, 'compiler');
  const finished = join(root, 'fixture-finished');
  await writeFile(compiler, `#!/bin/sh\n/bin/sh -c 'sleep 1; printf retained > "$1/compiler-late.txt"; printf done > "$2"' sh "$PWD" "$FIXTURE_DONE" </dev/null >/dev/null 2>&1 &\nprintf 'FIXTURE_CHILD:%s\\n' "$!" >&2\nexit 1\n`); await chmod(compiler, 0o755);
  const debug = createDebugService({ root: join(root, 'sessions'), journalFilename: join(root, 'journal.sqlite'), compilerPath: compiler, adapterPath: process.execPath, sandbox: { kind: 'macos-sandbox-exec', ready: true }, ownerForRequest: () => 'owner-a', workspaceStore: { get: () => ({ files: { 'main.c': 'int main(void){return 0;}' } }) }, createLaunch: ({ workspace, command, args }) => ({ command, args, cwd: workspace, env: { ...process.env, FIXTURE_DONE: finished } }) });
  const server = createServer((request, response) => { if (!debug.handler(request, response)) response.writeHead(404).end(); }); server.on('upgrade', debug.handleUpgrade);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = `127.0.0.1:${server.address().port}`, frames = [], socket = new WebSocket(`ws://${address}/runtime/debug?projectId=project&activePath=main.c`, 'ynx-code-dap-v1', { headers: { origin: `http://${address}` } });
  socket.on('message', raw => frames.push(JSON.parse(String(raw)))); socket.on('error', () => {});
  const until = async check => { for (let i = 0; i < 600; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('compiler fixture timed out'); };
  let fixturePid;
  try {
    await new Promise(resolve => socket.once('close', resolve));
    const error = frames.find(frame => frame.type === 'error'), match = error?.message?.match(/FIXTURE_CHILD:(\d+)/);
    assert.ok(match, JSON.stringify(frames)); fixturePid = Number(match[1]);
    const dirs = await readdir(join(root, 'sessions')); assert.equal(dirs.length, 1);
    const output = join(root, 'sessions', dirs[0], 'compiler-late.txt');
    await until(async () => { try { return await readFile(output, 'utf8') === 'retained'; } catch { return false; } });
    const response = await fetch(`http://${address}/runtime/debug/recovery?projectId=project`);
    assert.equal((await response.json()).state, 'unconfirmed');
  } finally {
    if (fixturePid) await until(async () => { try { return await readFile(finished, 'utf8') === 'done'; } catch { return false; } });
    socket.terminate(); await debug.close().catch(() => {}); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});
