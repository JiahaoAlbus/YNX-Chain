import assert from 'node:assert/strict';
import { cp, lstat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { composedTreeDigest } from '../../../services/codeoss-service/src/composed-runtime.mjs';
import { transformConptyReady } from './cpp-conpty-ready.mjs';
import { transformUnixWriteError } from './cpp-unix-write-error.mjs';

// Reuse the exact Theia node-pty JS closure and its already-built native
// prebuilds. This does not download, compile, sign or substitute a PTY binary.
export async function stageCppPtyRuntime(runtime, { platform = process.platform, arch = process.arch } = {}) {
  assert.match(platform, /^[a-z0-9]+$/); assert.match(arch, /^[a-z0-9]+$/);
  const root = join(runtime, 'node_modules/node-pty'), source = join(root, 'lib'), target = join(runtime, 'lib/node-pty-js');
  const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(join(runtime, 'package-lock.json'), 'utf8'));
  assert.equal(metadata.name, 'node-pty'); assert.equal(metadata.version, lock.packages?.['node_modules/node-pty']?.version); assert.equal(metadata.license, 'MIT');
  const regular = async path => { const stat = await lstat(path); assert.ok(!stat.isSymbolicLink() && (stat.isFile() || stat.isDirectory())); if (stat.isDirectory()) { const { readdir } = await import('node:fs/promises'); for (const name of await readdir(path)) await regular(join(path, name)); } };
  await regular(source); await cp(source, target, { recursive: true, force: true }); await regular(target);
  assert.equal(await composedTreeDigest(target), await composedTreeDigest(source), 'Staged PTY JS differs from the locked Theia input.');
  if (platform === 'win32') {
    const terminal = join(target, 'windowsTerminal.js'), transformed = transformConptyReady(await readFile(terminal, 'utf8'));
    await writeFile(terminal, transformed);
    assert.equal(await readFile(terminal, 'utf8'), transformed, 'The staged ConPTY readiness fix changed.');
  }
  if (platform === 'darwin') {
    const terminal=join(target,'unixTerminal.js'),transformed=transformUnixWriteError(await readFile(terminal,'utf8'));
    await writeFile(terminal,transformed);
    assert.equal(await readFile(terminal,'utf8'),transformed,'The staged Unix PTY write reporting changed.');
  }
  const names = platform === 'win32' ? ['conpty.node', 'conpty_console_list.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe'] : ['pty.node', 'spawn-helper'];
  for (const name of names) {
    const relative = join(platform + '-' + arch, name), input = join(root, 'prebuilds', relative), output = join(runtime, 'lib/prebuilds', relative);
    for (const path of [input, output]) { const stat = await lstat(path); assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'The original Theia PTY prebuild must exist.'); }
    const digest = async path => createHash('sha256').update(await readFile(path)).digest('hex');
    assert.equal(await digest(output), await digest(input), 'The staged PTY prebuild differs from the locked Theia input.');
  }
  if (platform === 'win32') for (const name of ['worker/conoutSocketWorker.js', 'conpty_console_list_agent.js']) { const stat = await lstat(join(target, name)); assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'The ConPTY worker closure must exist.'); }
}
