import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('C/C++ source runs with the locked runtime dependency on macOS', { skip: process.platform !== 'darwin' }, async () => {
  const runtime = dirname(dirname(fileURLToPath(import.meta.url)));
  const require = createRequire(join(runtime, 'package.json'));
  assert.equal(require('jsonc-parser/package.json').version, '3.3.1');
  const extension = fileURLToPath(new URL('../../../native/ynx-cpp/', import.meta.url));
  const nodePath = [join(runtime, 'node_modules'), process.env.NODE_PATH].filter(Boolean).join(delimiter);
  const env = { ...process.env, NODE_PATH: nodePath };
  // A child test runner must not inherit the parent's worker protocol.
  delete env.NODE_TEST_CONTEXT;
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', '--test-timeout=30000', 'src/build-tasks.test.mjs', 'src/cpp-run.test.mjs'],
      { cwd: extension, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, output }));
  });
  assert.equal(result.signal, null, result.output);
  assert.equal(result.code, 0, result.output);
  const count = result.output.match(/^# tests (\d+)$/m);
  assert.ok(count && Number(count[1]) >= 50, result.output || 'C/C++ source tests did not run.');
  assert.match(result.output, /^ok \d+ - generated C\+\+ debug never launches after its prepared terminal has ended$/m, 'C/C++ prelaunch terminal regression did not run successfully.');
});
