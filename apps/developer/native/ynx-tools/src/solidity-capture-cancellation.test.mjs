import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const filename = require.resolve('./solidity-project.cjs');

for (const stage of ['first-directory', 'entry-path', 'second-directory', 'source-path', 'verification-path']) {
  test(`source capture stops waiting for ${stage} after cancellation`, async () => {
    let entered, release, directories = 0, paths = 0;
    const waiting = new Promise(resolve => { entered = resolve; });
    const blocked = new Promise(resolve => { release = resolve; });
    const uri = fsPath => ({ scheme: 'file', fsPath, toString: () => `file://${fsPath}` });
    const file = uri('/project/Example.sol'), folder = { uri: uri('/project') };
    const document = { uri: file, version: 1, isClosed: false, getText: () => 'contract Example {}\n' };
    const directory = { realDirectory: '/project', realWorkspace: '/project' };
    const location = { realWorkspace: '/project', realFile: file.fsPath };
    const guards = {
      digest: text => createHash('sha256').update(text).digest('hex'),
      assertWorkspaceDirectory: async () => {
        directories++;
        if (stage === (directories === 1 ? 'first-directory' : 'second-directory')) { entered(); await blocked; }
        return directory;
      },
      assertWorkspacePath: async () => {
        paths++;
        const current = ['entry-path', 'source-path', 'verification-path'][paths - 1];
        if (stage === current) { entered(); await blocked; }
        return location;
      },
    };
    const original = new Module(filename); original.filename = filename;
    original.paths = Module._nodeModulePaths(require('node:path').dirname(filename));
    original.require = name => name === './guards.cjs' ? guards : require(name);
    original._compile(readFileSync(filename, 'utf8'), filename);
    const vscode = { workspace: { workspaceFolders: [folder], textDocuments: [document], findFiles: async () => [file], openTextDocument: async () => document } };
    const environment = { YNX_WORKSPACE_MODE: 'core', YNX_CORE_WORKSPACE: '/project', YNX_CORE_SESSION_ID: '12345678-1234-1234-1234-123456789abc' };
    const controller = new AbortController(), reason = Error('capture cancelled');
    const result = original.exports.captureSolidityProject(vscode, environment, document, { signal: controller.signal }).then(() => 'resolved', error => error);
    await waiting; controller.abort(reason);
    try {
      const outcome = await Promise.race([result, new Promise(resolve => setTimeout(() => resolve('still waiting'), 80))]);
      assert.equal(outcome, reason);
    } finally { release(); await result; }
  });
}

test('a real core project still captures and verifies its current document', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ynx-solidity-capture-')));
  try {
    const file = join(root, 'Example.sol'), text = 'contract Example {}\n';
    await writeFile(file, text);
    const uri = fsPath => ({ scheme: 'file', fsPath, toString: () => `file://${fsPath}` });
    const document = { uri: uri(file), version: 1, isClosed: false, getText: () => text }, folder = { uri: uri(root) };
    const vscode = { workspace: { workspaceFolders: [folder], textDocuments: [document], findFiles: async () => [document.uri], openTextDocument: async () => document } };
    const environment = { YNX_WORKSPACE_MODE: 'core', YNX_CORE_WORKSPACE: root, YNX_CORE_SESSION_ID: '12345678-1234-1234-1234-123456789abc' };
    const { captureSolidityProject } = require('./solidity-project.cjs');
    const result = await captureSolidityProject(vscode, environment, document, { signal: new AbortController().signal });
    assert.equal(result.snapshot.sources['Example.sol'].content, text);
    await result.verify();
    document.version++;
    await assert.rejects(result.verify(), /source changed/i);
  } finally { await rm(root, { recursive: true, force: true }); }
});
