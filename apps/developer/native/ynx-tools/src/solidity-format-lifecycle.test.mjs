import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { EventEmitter } from 'node:events';

const require = createRequire(import.meta.url);
const filename = require.resolve('./solidity-format.cjs');

for (const action of ['cancel', 'dispose', 'untrust', 'cancel-on-subscribe']) test(`formatter does not start after ${action} during project capture`, async () => {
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
  original.exports.createSolidityFormatting(vscode, context, {});
  const token = { isCancellationRequested: false, onCancellationRequested(callback) { if (action === 'cancel-on-subscribe') callback(); return { dispose() {} }; } };
  const result = provider.provideDocumentFormattingEdits({}, {}, token);
  await captureEntered;
  if (action === 'cancel') token.isCancellationRequested = true;
  else if (action === 'dispose') context.subscriptions[0].dispose();
  else if (action === 'untrust') vscode.workspace.isTrusted = false;
  release({ verify: async () => {} });
  assert.equal(await result, undefined);
  assert.equal(starts, 0);
});

test('an active formatting request still starts and returns edits', async () => {
  let provider, starts = 0, verified = 0;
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
    if (name === 'node:child_process') return { spawn() { starts++; return child; } };
    if (name === './solidity-project.cjs') return { captureSolidityProject: async () => ({ verify: async () => { verified++; } }) };
    if (name.endsWith('node_modules/vscode-jsonrpc/node')) return { createMessageConnection: () => connection, StreamMessageReader: class {}, StreamMessageWriter: class {} };
    return require(name);
  };
  original._compile(readFileSync(filename, 'utf8'), filename);
  const vscode = { workspace: { isTrusted: true, workspaceFolders: [{ uri: { toString: () => 'file:///project' } }] }, languages: { registerDocumentFormattingEditProvider(_selector, value) { provider = value; return { dispose() {} }; } } };
  original.exports.createSolidityFormatting(vscode, { extensionPath: '/fixture', subscriptions: [] }, { YNX_CORE_WORKSPACE: '/project' });
  const document = { uri: { toString: () => 'file:///project/a.sol' }, version: 1, getText: () => 'contract A {}' };
  assert.deepEqual(await provider.provideDocumentFormattingEdits(document, { tabSize: 2, insertSpaces: true }, {}), []);
  assert.equal(starts, 1);
  assert.equal(verified, 2);
});
