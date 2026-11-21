import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readFile, realpath, statfs, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composedTreeDigest } from '../../../services/codeoss-service/src/composed-runtime.mjs';
import { CONPTY_SOURCE_SHA256, CONPTY_BINDING_SHA256, transformConptyIsolation, transformConptyBuildConfig } from './cpp-conpty-isolation.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const equal = (a, b) => a.toLowerCase() === b.toLowerCase();
async function canonical(value, directory) {
  if (typeof value !== 'string' || !isAbsolute(value) || resolve(value) !== value || !equal(await realpath(value), value)) throw Error('Canonical Windows producer input required.');
  const stat = await lstat(value); if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile())) throw Error('Windows producer input type is invalid.');
}
function peX64(bytes) {
  if (bytes.length < 64 || bytes.readUInt16LE(0) !== 0x5a4d) throw Error('Windows x64 binary required.');
  const offset = bytes.readUInt32LE(0x3c); if (offset < 64 || offset > bytes.length - 6 || bytes.readUInt32LE(offset) !== 0x4550 || bytes.readUInt16LE(offset + 4) !== 0x8664) throw Error('Windows x64 binary required.');
}

// Builds only in a fresh caller-selected output directory. This records source
// and tool inputs, but does not claim a Windows execution or isolation test.
export async function buildWindowsIsolatedConpty({node, python, gypRoot, headers, addonApi, source, inputsReceipt, destination}) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Build the ConPTY candidate on its Windows x64 producer.');
  for (const value of [gypRoot, headers, addonApi, source]) await canonical(value, true);
  for (const value of [node, python, inputsReceipt]) await canonical(value, false);
  if (basename(node).toLowerCase() !== 'node.exe' || basename(python).toLowerCase() !== 'python.exe') throw Error('Exact Windows Node and Python executables are required.');
  if (!isAbsolute(destination) || resolve(destination) !== destination) throw Error('Canonical producer output required.');
  await canonical(dirname(destination), true);
  const receipt = JSON.parse(await readFile(inputsReceipt, 'utf8'));
  const nodeBytes = await readFile(node), pythonBytes = await readFile(python); peX64(nodeBytes); peX64(pythonBytes);
  const [gypHash, headersHash, addonHash, sourceHash] = await Promise.all([gypRoot, headers, addonApi, source].map(composedTreeDigest));
  if (receipt.schema !== 'ynx-windows-conpty-inputs/v1' || receipt.architecture !== 'win32-x64' || !/^v26\./.test(receipt.nodeVersion || '') ||
      receipt.nodeSha256 !== sha(nodeBytes) || receipt.pythonSha256 !== sha(pythonBytes) || receipt.gypTreeSha256 !== gypHash || receipt.headersTreeSha256 !== headersHash || receipt.addonTreeSha256 !== addonHash || receipt.sourceTreeSha256 !== sourceHash) throw Error('Supplied ConPTY producer input receipt does not match.');
  const version = spawnSync(node, ['--version'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (version.status !== 0 || version.stdout.trim() !== receipt.nodeVersion) throw Error('Windows Node version differs from the reviewed input.');
  const original = await readFile(join(source, 'src/win/conpty.cc'), 'utf8');
  if (sha(original) !== CONPTY_SOURCE_SHA256) throw Error('ConPTY native source differs from the reviewed pin.');
  const patched = transformConptyIsolation(original), patchedBinding = transformConptyBuildConfig(await readFile(join(source, 'binding.gyp'), 'utf8'));
  const available = await statfs(dirname(destination)); if (BigInt(available.bavail) * BigInt(available.bsize) < 2n * 1024n * 1024n * 1024n) throw Error('Windows producer requires 2 GiB free space.');
  await mkdir(destination); // Existing or partial output is never overwritten.
  const stage = join(destination, 'source'); await mkdir(stage);
  for (const name of ['src', 'third_party']) await cp(join(source, name), join(stage, name), { recursive: true, errorOnExist: true, force: false });
  for (const name of ['binding.gyp', 'package.json', 'LICENSE']) await cp(join(source, name), join(stage, name), { errorOnExist: true, force: false });
  await mkdir(join(stage, 'node_modules')); await cp(addonApi, join(stage, 'node_modules/node-addon-api'), { recursive: true, errorOnExist: true, force: false });
  await writeFile(join(stage, 'src/win/conpty.cc'), patched);
  await writeFile(join(stage, 'binding.gyp'), patchedBinding);
  const entry = join(gypRoot, 'bin/node-gyp.js'); await canonical(entry, false);
  const originalPath = Object.entries(process.env).find(([name]) => /^path$/i.test(name))?.[1] || '';
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^node_/i.test(name) && !/^npm_config_/i.test(name) && !/^path$/i.test(name) && !/^python$/i.test(name)));
  Object.assign(env, { PATH: dirname(node) + ';' + originalPath, PYTHON: python, npm_config_offline: 'true', npm_config_nodedir: headers, npm_config_update_notifier: 'false', npm_config_audit: 'false' });
  const result = await new Promise((done, fail) => { const child = spawn(node, [entry, 'rebuild', '--nodedir', headers], { cwd: stage, env, stdio: 'inherit', windowsHide: true }); child.once('error', fail); child.once('exit', (code, signal) => done({ code, signal })); });
  if (result.code !== 0 || result.signal) throw Error('Isolated ConPTY build failed; the original output is retained.');
  if (await composedTreeDigest(source) !== sourceHash || await composedTreeDigest(gypRoot) !== gypHash || await composedTreeDigest(headers) !== headersHash || await composedTreeDigest(addonApi) !== addonHash) throw Error('ConPTY producer inputs changed during build.');
  const binary = join(stage, 'build/Release/conpty.node'), output = await readFile(binary); peX64(output);
  const resultReceipt = { schema: 'ynx-windows-isolated-conpty-build/v1', architecture: 'win32-x64', nodeVersion: receipt.nodeVersion,
    originalSourceSha256: CONPTY_SOURCE_SHA256, patchedSourceSha256: sha(patched), originalBindingSha256: CONPTY_BINDING_SHA256, patchedBindingSha256: sha(patchedBinding), binarySha256: sha(output), sourceTreeSha256: sourceHash,
    gypTreeSha256: gypHash, headersTreeSha256: headersHash, addonTreeSha256: addonHash, pythonSha256: sha(pythonBytes), compilerProvenance: 'not-attested', windowsExecutionVerified: false };
  await writeFile(join(destination, 'conpty-build.json'), JSON.stringify(resultReceipt, null, 2) + '\n', { flag: 'wx' }); return resultReceipt;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [node, python, gypRoot, headers, addonApi, source, inputsReceipt, destination] = process.argv.slice(2);
  await buildWindowsIsolatedConpty({ node, python, gypRoot, headers, addonApi, source, inputsReceipt, destination });
}
