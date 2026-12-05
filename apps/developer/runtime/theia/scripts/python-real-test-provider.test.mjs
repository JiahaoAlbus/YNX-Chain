import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { composedTreeDigest } from '../../../services/codeoss-service/src/composed-runtime.mjs';

// This optional integration consumes an explicitly supplied, pinned provider;
// it does not download an extension or use a fixture as a language provider.
test('pinned Python provider discovers and runs only selected unittest cases', async t => {
  const providerInput = process.env.YNX_TEST_PYTHON_PROVIDER;
  const python = process.env.YNX_TEST_PYTHON_INTERPRETER;
  if (!providerInput || !python) return t.skip('Set YNX_TEST_PYTHON_PROVIDER and YNX_TEST_PYTHON_INTERPRETER to approved inputs.');
  const provider = await realpath(providerInput);
  assert.equal(provider, resolve(providerInput), 'Provider must be a canonical path.');
  const expectedTree = '183f26880d4cfc406a2efe35623a25ccced2386c4c358d754df5a3959fe3d8e6';
  assert.equal(await composedTreeDigest(provider), expectedTree, 'Python extension payload must match the retained 2026.6.0 input.');
  const metadata = JSON.parse(await readFile(join(provider, 'package.json'), 'utf8'));
  assert.equal(`${metadata.publisher}.${metadata.name}@${metadata.version}`, 'ms-python.python@2026.6.0');
  const root = await mkdtemp(join(tmpdir(), 'ynx-real-python-tests-')), project = join(root, 'project');
  await mkdir(project);
  await writeFile(join(project, 'test_sample.py'), 'import unittest\nclass Sample(unittest.TestCase):\n def test_pass(self): self.assertEqual(2+2,4)\n def test_fail(self): self.assertEqual(2+2,5)\n');
  const scripts = join(provider, 'python_files');
  const env = { ...process.env, PYTHONPATH: scripts, PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', TMPDIR: root };
  for (const key of ['MANAGE_PY_PATH', 'PROJECT_ROOT_PATH', 'COVERAGE_ENABLED', 'RUN_TEST_IDS_PIPE']) delete env[key];
  const run = async (script, output, extras = {}) => {
    const result = spawnSync(python, [join(scripts, 'unittestadapter', script), '--udiscovery', '-s', project, '-p', 'test_*.py'], {
      cwd: project, env: { ...env, TEST_RUN_PIPE: join(root, output), ...extras }, encoding: 'utf8', timeout: 15000,
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    const wire = await readFile(join(root, output), 'utf8'), split = wire.indexOf('\r\n\r\n');
    assert.notEqual(split, -1, 'Provider response is framed.');
    const body = wire.slice(split + 4), length = Number(/^content-length:\s*(\d+)/i.exec(wire)?.[1]);
    assert.equal(Buffer.byteLength(body), length); return JSON.parse(body).params;
  };
  const discovery = await run('discovery.py', 'discovery.out');
  assert.equal(discovery.status, 'success');
  const leaves = []; const collect = node => { if (node.runID) leaves.push(node.runID); for (const child of node.children || []) collect(child); }; collect(discovery.tests);
  assert.deepEqual(leaves.sort(), ['test_sample.Sample.test_fail', 'test_sample.Sample.test_pass']);
  for (const [id, status] of [['test_sample.Sample.test_pass', 'success'], ['test_sample.Sample.test_fail', 'failure']]) {
    const selected = join(root, `selected-${status}.txt`); await writeFile(selected, id + '\n');
    const result = await run('execution.py', `execution-${status}.out`, { RUN_TEST_IDS_PIPE: selected });
    assert.equal(result.status, status); assert.deepEqual(Object.keys(result.result), [id]); assert.equal(result.result[id].outcome, status);
  }
  assert.equal(await composedTreeDigest(provider), expectedTree, 'The provider must remain unchanged.');
  t.diagnostic(`Provider receipts retained at ${root}`);
});
