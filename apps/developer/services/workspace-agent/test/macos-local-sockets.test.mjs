import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sandboxLaunch } from '../src/sandbox.mjs';

test('macOS sandbox denies local listeners while allowing a private socketpair', { timeout: 10000 }, async t => {
  if (process.platform !== 'darwin') { t.skip('Requires the macOS sandbox'); return; }
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ynx socket fixture ')));
  try {
    await mkdir(join(root, '.tmp'));
    const script = `import socket, sys\na,b=socket.socketpair(); a.close(); b.close(); print('pair:allowed')\nfor family,address,label in [(socket.AF_UNIX,sys.argv[1],'unix'),(socket.AF_INET,('127.0.0.1',0),'tcp')]:\n s=socket.socket(family,socket.SOCK_STREAM)\n try:\n  s.bind(address); print(label+':allowed')\n except OSError as e:\n  print(label+':errno='+str(e.errno))\n finally:\n  s.close()\n`;
    const launch = sandboxLaunch({ sandbox: { kind: 'macos-sandbox-exec' }, workspace: root, command: '/usr/bin/python3', args: ['-c', script, join(root, 'listener.sock')], writeWorkspace: true });
    const result = spawnSync(launch.command, launch.args, { cwd: launch.cwd, env: launch.env, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.match(result.stdout, /pair:allowed/);
    assert.match(result.stdout, /unix:errno=(?:1|13)/);
    assert.match(result.stdout, /tcp:errno=(?:1|13)/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
