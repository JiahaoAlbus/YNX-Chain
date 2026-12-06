'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), { tmpdir } = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const { captureExampleSnapshot } = require('../../ynx-workbench/lib/go-example-snapshot.cjs');

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'ynx-go-example-snapshot-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'example_test.go');
  await fs.writeFile(file, 'package sample\n// func ExampleValue() {}\nfunc ExampleValue() {\n// Output:\n}\n');
  let current = true;
  return { root, file, options: { root, directory: root, name: 'ExampleValue', sameTask: () => current }, retire: () => { current = false; } };
}

test('example source snapshots retain exact text and return only inferred candidates', async t => {
  const f = await fixture(t), snapshot = await captureExampleSnapshot(f.options);
  assert.equal(snapshot.request.files.length, 1); assert.match(snapshot.request.files[0].text, /func ExampleValue/);
  assert.deepEqual(await snapshot.verifyCandidate({ status: 'candidate', path: f.file, line: 3 }), { file: f.file, line: 3, inferred: true });
  await assert.rejects(snapshot.verifyCandidate({ status: 'candidate', path: path.join(f.root, 'other_test.go'), line: 1 }), /unavailable/);
});

for (const change of ['edit', 'replace', 'new-file', 'task']) test(`example snapshot refuses ${change} before location publication`, async t => {
  const f = await fixture(t), snapshot = await captureExampleSnapshot(f.options);
  if (change === 'edit') await fs.writeFile(f.file, 'package sample\nfunc ExampleValue() { println(1) }\n');
  if (change === 'replace') { await fs.rename(f.file, path.join(f.root, 'retained')); await fs.writeFile(f.file, snapshot.request.files[0].text); }
  if (change === 'new-file') await fs.writeFile(path.join(f.root, 'other_test.go'), 'package sample\n');
  if (change === 'task') f.retire();
  await assert.rejects(snapshot.verifyCandidate({ status: 'candidate', path: f.file, line: 3 }), /changed|unavailable/);
});

test('example snapshot refuses a linked test file', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t); await fs.symlink(f.file, path.join(f.root, 'alias_test.go'));
  await assert.rejects(captureExampleSnapshot(f.options), /unavailable/);
});

test('official Go parser consumes the bound source snapshot', { skip: !process.env.YNX_TEST_REAL_GO_ROOT, timeout: 60000 }, async t => {
  const f = await fixture(t), snapshot = await captureExampleSnapshot(f.options), go = path.join(process.env.YNX_TEST_REAL_GO_ROOT, 'bin', process.platform === 'win32' ? 'go.exe' : 'go');
  const version = spawnSync(go, ['version'], { encoding: 'utf8', timeout: 5000 }); if (version.error) throw version.error;
  assert.equal(version.status, 0); assert.match(version.stdout.trim(), /^go version go1\.25\.7 (?:darwin|linux|windows)\/(?:arm64|amd64)$/);
  const helper = path.resolve(__dirname, '../../../native/ynx-go/src/example-location-helper.go');
  const result = spawnSync(go, ['run', helper], { input: JSON.stringify(snapshot.request), encoding: 'utf8', timeout: 55000, env: { ...process.env, GO111MODULE: 'off', GOTOOLCHAIN: 'local', GOPROXY: 'off', GOSUMDB: 'off', GOMAXPROCS: '2' } });
  if (result.error) throw result.error; assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await snapshot.verifyCandidate(JSON.parse(result.stdout)), { file: f.file, line: 3, inferred: true });
});
