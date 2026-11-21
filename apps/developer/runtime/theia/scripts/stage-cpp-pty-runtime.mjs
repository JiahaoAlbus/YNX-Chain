import assert from 'node:assert/strict';
import { cp, lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { composedTreeDigest } from '../../../services/codeoss-service/src/composed-runtime.mjs';

// Reuse the exact Theia node-pty JS closure and its already-built native
// prebuilds. This does not download, compile, sign or substitute a PTY binary.
export async function stageCppPtyRuntime(runtime) {
  const root = join(runtime, 'node_modules/node-pty'), source = join(root, 'lib'), target = join(runtime, 'lib/node-pty-js');
  const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(join(runtime, 'package-lock.json'), 'utf8'));
  assert.equal(metadata.name, 'node-pty'); assert.equal(metadata.version, lock.packages?.['node_modules/node-pty']?.version); assert.equal(metadata.license, 'MIT');
  const regular = async path => { const stat = await lstat(path); assert.ok(!stat.isSymbolicLink() && (stat.isFile() || stat.isDirectory())); if (stat.isDirectory()) { const { readdir } = await import('node:fs/promises'); for (const name of await readdir(path)) await regular(join(path, name)); } };
  await regular(source); await cp(source, target, { recursive: true, force: true }); await regular(target);
  assert.equal(await composedTreeDigest(target), await composedTreeDigest(source), 'Staged PTY JS differs from the locked Theia input.');
  if (process.platform !== 'win32') for (const name of ['pty.node', 'spawn-helper']) { const path = join(runtime, 'lib/prebuilds', process.platform + '-' + process.arch, name); const stat = await lstat(path); assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'The original Theia PTY prebuild must exist.'); }
}
