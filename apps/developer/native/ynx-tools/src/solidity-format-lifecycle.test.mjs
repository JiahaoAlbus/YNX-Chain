import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { EventEmitter } from 'node:events';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const filename = require.resolve('./solidity-format.cjs');

test('cancelling a real core project capture releases a pending editor search without launching the formatter', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ynx-format-capture-')));
  let rejectSearch, cancel, entered, provider, starts = 0;
  const searching = new Promise(resolve => { entered = resolve; });
  const search = new Promise((_resolve, reject) => { rejectSearch = reject; });
  try {
    const file = join(root, 'Example.sol'); await writeFile(file, 'contract Example {}\n');
    const uri = fsPath => ({ scheme: 'file', fsPath, toString: () => `file://${fsPath}` });
    const document = { uri: uri(file) }, folder = { uri: uri(root) };
    const original = new Module(filename); original.filename = filename;
    original.paths = Module._nodeModulePaths(require('node:path').dirname(filename));
    original.require = name => {
      if (name === 'node:fs') return { existsSync: () => true };
      if (name === 'node:child_process') return { spawn() { starts++; throw Error('unexpected formatter launch'); } };
      if (name.endsWith('node_modules/vscode-jsonrpc/node')) return {};
      return require(name);
    };
    original._compile(readFileSync(filename, 'utf8'), filename);
    const vscode = {
      workspace: { isTrusted: true, workspaceFolders: [folder], findFiles() { entered(); return search; } },
      languages: { registerDocumentFormattingEditProvider(_selector, value) { provider = value; return { dispose() {} }; } },
    };
    const environment = { YNX_WORKSPACE_MODE: 'core', YNX_CORE_WORKSPACE: root, YNX_CORE_SESSION_ID: '12345678-1234-1234-1234-123456789abc' };
    original.exports.createSolidityFormatting(vscode, { extensionPath: '/fixture', subscriptions: [] }, environment);
    const token = { isCancellationRequested: false, onCancellationRequested(callback) { cancel = callback; return { dispose() {} }; } };
    const result = provider.provideDocumentFormattingEdits(document, {}, token);
    await searching;
    token.isCancellationRequested = true; cancel();
    assert.equal(await result, undefined);
    assert.equal(starts, 0);
    rejectSearch(Error('late editor search failure'));
    await new Promise(resolve => setImmediate(resolve));
  } finally { await rm(root, { recursive: true, force: true }); }
});

for (const action of ['cancel', 'dispose']) test(`formatter ${action} interrupts a pending source capture`, async () => {
  let provider, entered, cancel, release, starts = 0;
  const captureEntered = new Promise(resolve => { entered = resolve; });
  const slowSource = new Promise(resolve => { release = resolve; });
  const original = new Module(filename);
  original.filename = filename;
  original.paths = Module._nodeModulePaths(require('node:path').dirname(filename));
  original.require = name => {
    if (name === 'node:fs') return { existsSync: () => true };
    if (name === 'node:child_process') return { spawn() { starts++; throw Error('unexpected formatter launch'); } };
    if (name === './solidity-project.cjs') return { captureSolidityProject: async (_vscode, _environment, _document, options) => {
      entered(); return require('./capture-cancellation.cjs').waitForSignal(() => slowSource, options?.signal);
    } };
    if (name.endsWith('node_modules/vscode-jsonrpc/node')) return {};
    return require(name);
  };
  original._compile(readFileSync(filename, 'utf8'), filename);
  const context = { extensionPath: '/fixture', subscriptions: [] };
  const vscode = { workspace: { isTrusted: true }, languages: { registerDocumentFormattingEditProvider(_selector, value) { provider = value; return { dispose() {} }; } } };
  original.exports.createSolidityFormatting(vscode, context, { YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: '/project' });
  const token = { isCancellationRequested: false, onCancellationRequested(callback) { cancel = callback; return { dispose() {} }; } };
  const result = provider.provideDocumentFormattingEdits({}, {}, token);
  await captureEntered;
  if (action === 'cancel') { token.isCancellationRequested = true; cancel?.(); } else context.subscriptions[0].dispose();
  try {
    const timed = await Promise.race([result, new Promise(resolve => setTimeout(() => resolve('capture still pending'), 80))]);
    assert.equal(timed, undefined);
    assert.equal(starts, 0);
  } finally { release({ verify: async () => {} }); await result.catch(() => {}); }
});

for (const action of ['cancel', 'dispose', 'untrust', 'cancel-on-subscribe', 'switch-project', 'switch-identity']) test(`formatter does not start after ${action} during project capture`, async () => {
  let release, entered, provider, starts = 0;
  const captured = new Promise(resolve => { release = resolve; });
  const captureEntered = new Promise(resolve => { entered = resolve; });
  const original = new Module(filename);
  original.filename = filename;
  original.paths = Module._nodeModulePaths(require('node:path').dirname(filename));
  original.require = name => {
    if (name === 'node:fs') return { existsSync: () => true };
    if (name === 'node:child_process') return { spawn() { starts++; throw Error('formatter started after cancellation'); } };
    if (name === './solidity-project.cjs') return { captureSolidityProject: async () => { entered(); return captured; } };
    if (name.endsWith('node_modules/vscode-jsonrpc/node')) return {};
    return require(name);
  };
  original._compile(readFileSync(filename, 'utf8'), filename);
  const context = { extensionPath: '/fixture', subscriptions: [] };
  const vscode = { workspace: { isTrusted: true }, languages: { registerDocumentFormattingEditProvider(_selector, value) { provider = value; return { dispose() {} }; } } };
  const environment = { YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: '/project', YNX_LOCAL_PROJECT_ID: 'original' };
  original.exports.createSolidityFormatting(vscode, context, environment);
  const token = { isCancellationRequested: false, onCancellationRequested(callback) { if (action === 'cancel-on-subscribe') { callback(); entered(); } return { dispose() {} }; } };
  const result = provider.provideDocumentFormattingEdits({}, {}, token);
  await captureEntered;
  if (action === 'cancel') token.isCancellationRequested = true;
  else if (action === 'dispose') context.subscriptions[0].dispose();
  else if (action === 'untrust') vscode.workspace.isTrusted = false;
  else if (action === 'switch-project') environment.YNX_LOCAL_WORKSPACE = '/other-project';
  else if (action === 'switch-identity') environment.YNX_LOCAL_PROJECT_ID = 'replacement';
  release({ verify: async () => {} });
  if (action.startsWith('switch-')) await assert.rejects(result, /project changed/i);
  else assert.equal(await result, undefined);
  assert.equal(starts, 0);
});

for (const mode of ['local', 'core']) test(`an active ${mode} formatting request uses its project directory and returns edits`, async () => {
  let provider, starts = 0, verified = 0, spawnedCwd;
  const child = new EventEmitter();
  child.pid = 0; child.stdin = {}; child.stdout = {}; child.stderr = new EventEmitter();
  const connection = {
    onRequest() {}, onNotification() {}, onError() {}, listen() {}, dispose() {},
    async sendNotification() {},
    async sendRequest(method) {
      if (method === 'textDocument/formatting') return [];
      if (method === 'shutdown') queueMicrotask(() => child.emit('close', 0));
      return {};
    },
  };
  const original = new Module(filename);
  original.filename = filename;
  original.paths = Module._nodeModulePaths(require('node:path').dirname(filename));
  original.require = name => {
    if (name === 'node:fs') return { existsSync: () => true };
    if (name === 'node:child_process') return { spawn(_command, _args, options) { starts++; spawnedCwd = options.cwd; return child; } };
    if (name === './solidity-project.cjs') return { captureSolidityProject: async () => ({ verify: async () => { verified++; } }) };
    if (name.endsWith('node_modules/vscode-jsonrpc/node')) return { createMessageConnection: () => connection, StreamMessageReader: class {}, StreamMessageWriter: class {} };
    return require(name);
  };
  original._compile(readFileSync(filename, 'utf8'), filename);
  const vscode = { workspace: { isTrusted: true, workspaceFolders: [{ uri: { toString: () => 'file:///project' } }] }, languages: { registerDocumentFormattingEditProvider(_selector, value) { provider = value; return { dispose() {} }; } } };
  const environment = mode === 'local' ? { YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: '/project' } : { YNX_WORKSPACE_MODE: 'core', YNX_CORE_WORKSPACE: '/project' };
  original.exports.createSolidityFormatting(vscode, { extensionPath: '/fixture', subscriptions: [] }, environment);
  const document = { uri: { toString: () => 'file:///project/a.sol' }, version: 1, getText: () => 'contract A {}' };
  assert.deepEqual(await provider.provideDocumentFormattingEdits(document, { tabSize: 2, insertSpaces: true }, {}), []);
  assert.equal(starts, 1);
  assert.equal(spawnedCwd, '/project');
  assert.equal(verified, 2);
});
