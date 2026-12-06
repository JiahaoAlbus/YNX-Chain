import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { composedTreeDigest } from '../../../services/codeoss-service/src/composed-runtime.mjs';

const require = createRequire(new URL('../package.json', import.meta.url));
const tick = () => new Promise(resolve => setImmediate(resolve));
// The real pinned discovery subprocess is reached through a controlled
// provider handler and Theia RPC, not an installed IDE extension host.
test('real Python discovery remains owned until its cancelled original request replies', { timeout: 30000 }, async t => {
  const input = process.env.YNX_TEST_PYTHON_PROVIDER, python = process.env.YNX_TEST_PYTHON_INTERPRETER;
  if (!input || !python) return t.skip('Set the pinned Python provider and interpreter inputs.');
  const provider = await realpath(input); assert.equal(provider, resolve(input));
  assert.equal(await composedTreeDigest(provider), '183f26880d4cfc406a2efe35623a25ccced2386c4c358d754df5a3959fe3d8e6');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ynx-python-discovery-cancel-'))), project = join(root, 'project'), scripts = join(provider, 'python_files');
  await mkdir(project); await writeFile(join(project, 'test_sample.py'), 'import os, time, unittest\nopen(os.path.join(os.path.dirname(__file__), "started"), "w").close()\ntime.sleep(2)\nclass Sample(unittest.TestCase):\n def test_pass(self): self.assertEqual(2+2,4)\n');
  const { TestingExtImpl } = require('@theia/plugin-ext/lib/plugin/tests'), { RPCProtocolImpl } = require('@theia/plugin-ext/lib/common/rpc-protocol'), { MAIN_RPC_CONTEXT, PLUGIN_RPC_CONTEXT } = require('@theia/plugin-ext/lib/common/plugin-api-rpc');
  const { BasicChannel } = require('@theia/core/lib/common/message-rpc/channel'), { Uint8ArrayReadBuffer, Uint8ArrayWriteBuffer } = require('@theia/core/lib/common/message-rpc/uint8-array-message-buffer');
  const { CancellationTokenSource } = require('@theia/core/shared/vscode-languageserver-protocol'), lifecycle = require('../ynx-workbench/lib/test-refresh-lifecycle');
  const source = readFileSync(require.resolve('@theia/test/lib/browser/test-service'), 'utf8'), begin = source.indexOf('let DefaultTestService = class DefaultTestService'), end = source.indexOf('exports.DefaultTestService = DefaultTestService;', begin) + 'exports.DefaultTestService = DefaultTestService;'.length;
  class Emitter { constructor() { this.listeners = []; this.event = cb => { this.listeners.push(cb); return { dispose: () => { this.listeners = this.listeners.filter(value => value !== cb); } }; }; } fire(value) { for (const listener of [...this.listeners]) listener(value); } }
  const context = { exports: {}, common_1: { Emitter } }; vm.runInNewContext(source.slice(begin, end), context); const Service = context.exports.DefaultTestService; lifecycle.installOn(Service.prototype, CancellationTokenSource);
  let left, right; const channel = receiver => new BasicChannel(() => { const writer = new Uint8ArrayWriteBuffer(); writer.onCommit(bytes => receiver().onMessageEmitter.fire(() => new Uint8ArrayReadBuffer(bytes))); return writer; });
  left = channel(() => right); right = channel(() => left); const mainRpc = new RPCProtocolImpl(left), extRpc = new RPCProtocolImpl(right);
  mainRpc.set(PLUGIN_RPC_CONTEXT.TESTING_MAIN, new Proxy({}, { get: () => () => {} })); const host = new TestingExtImpl(extRpc, { registerArgumentProcessor() {} }); extRpc.set(MAIN_RPC_CONTEXT.TESTING_EXT, host);
  const controller = host.createTestController('python', 'Python'), children = new Set(), receipts = []; let calls = 0, cancelled = false, latest, passed = false;
  t.after(async () => { for (const child of children) child.kill('SIGTERM'); await Promise.allSettled([...children].map(child => child.closed)); controller.dispose(); mainRpc.dispose(); extRpc.dispose(); left.close(); right.close(); lifecycle.setNotification(); if (passed) await rm(root, { recursive: true, force: true }); else t.diagnostic(`Original test fixture retained at ${root}`); });
  controller.refreshHandler = token => {
    const index = ++calls; token.onCancellationRequested(() => { cancelled = true; });
    const output = join(root, `discovery-${index}`), env = { ...process.env, PYTHONPATH: scripts, PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', TMPDIR: root, TEST_RUN_PIPE: output };
    for (const key of ['MANAGE_PY_PATH', 'PROJECT_ROOT_PATH', 'COVERAGE_ENABLED', 'RUN_TEST_IDS_PIPE']) delete env[key];
    const child = spawn(python, [join(scripts, 'unittestadapter/discovery.py'), '--udiscovery', '-s', project, '-p', 'test_*.py'], { cwd: project, env, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = ''; child.stderr.on('data', data => { stderr += data; }); children.add(child);
    child.closed = new Promise((done, reject) => { child.once('error', reject); child.once('close', (code, signal) => { children.delete(child); if (code !== 0) reject(Error(`Python discovery exited ${code}/${signal}: ${stderr}`)); else done(); }); });
    latest = child.closed.then(async () => { const wire = await readFile(output, 'utf8'), split = wire.indexOf('\r\n\r\n'); assert.notEqual(split, -1); const body = wire.slice(split + 4); assert.equal(Buffer.byteLength(body), Number(/^content-length:\s*(\d+)/i.exec(wire)?.[1])); const result = JSON.parse(body).params; assert.equal(result.status, 'success'); receipts.push(result); });
    return latest;
  };
  const proxy = mainRpc.getProxy(MAIN_RPC_CONTEXT.TESTING_EXT), service = new Service(), notices = []; lifecycle.setNotification(errors => notices.push(errors));
  const mainSource = readFileSync(require.resolve('@theia/plugin-ext/lib/main/browser/test-main'), 'utf8'), start = mainSource.indexOf('    refreshTests(token) {'), stop = mainSource.indexOf('    applyDelta(', start), { refreshTests } = vm.runInNewContext(`({${mainSource.slice(start, stop).trim()}})`);
  service.controllers.set('python', { id: 'python', proxy, refreshTests }); service.refresh();
  for (let n = 0; n < 500; n++) { try { await access(join(project, 'started')); break; } catch { await new Promise(resolve => setTimeout(resolve, 10)); } }
  await access(join(project, 'started')); assert.equal(calls, 1); const original = latest; service.cancelRefresh();
  for (let n = 0; n < 100 && !cancelled; n++) await tick(); assert.equal(cancelled, true);
  service.refresh(); await tick(); assert.equal(calls, 1); assert.ok(notices.some(errors => errors.some(error => error.code === 'TEST_DISCOVERY_ORIGINAL_UNCONFIRMED')));
  await original; for (let n = 0; n < 20; n++) await tick(); service.refresh(); for (let n = 0; n < 100 && calls < 2; n++) await tick(); assert.equal(calls, 2); await latest;
  assert.equal(receipts.length, 2); for (const receipt of receipts) { const found = []; const collect = node => { if (node.runID) found.push(node.runID); for (const child of node.children || []) collect(child); }; collect(receipt.tests); assert.deepEqual(found, ['test_sample.Sample.test_pass']); }
  assert.equal(await composedTreeDigest(provider), '183f26880d4cfc406a2efe35623a25ccced2386c4c358d754df5a3959fe3d8e6'); passed = true;
});
