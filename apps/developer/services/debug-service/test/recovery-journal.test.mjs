import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDebugRecoveryJournal } from '../src/recovery-journal.mjs';

test('original debug identity survives abrupt process exit and stale completion cannot clear it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'debug-journal-restart-')), file = join(root, 'recovery.sqlite');
  const moduleUrl = new URL('../src/recovery-journal.mjs', import.meta.url).href;
  const program = `import { createDebugRecoveryJournal } from ${JSON.stringify(moduleUrl)}; const journal=createDebugRecoveryJournal(process.argv[1]); journal.begin('owner','project','original'); process.stdout.write('ready\\n'); setInterval(()=>{},1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', program, file], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await rm(root, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('error', reject); child.once('exit', code => reject(Error(`journal child exited early: ${code}`))); });
  const exited = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGKILL'); await exited;
  const journal = createDebugRecoveryJournal(file);
  try {
    assert.equal(journal.pending('owner', 'project'), 'original');
    assert.equal(journal.pending('other', 'project'), undefined);
    assert.throws(() => journal.begin('owner', 'project', 'replacement'));
    assert.throws(() => journal.complete('owner', 'project', 'replacement'), /identity changed/);
    assert.equal(journal.pending('owner', 'project'), 'original');
    journal.complete('owner', 'project', 'original');
    assert.equal(journal.hasReceipt('owner', 'project', 'original'), true);
    assert.equal(journal.hasReceipt('other', 'project', 'original'), false);
    assert.throws(() => journal.begin('owner', 'project', 'original'), /already completed/);
    journal.begin('owner', 'project', 'replacement');
    assert.throws(() => journal.complete('owner', 'project', 'original'), /identity changed/);
    assert.equal(journal.pending('owner', 'project'), 'replacement');
  } finally { journal.close(); }
  const reopened = createDebugRecoveryJournal(file);
  try { assert.equal(reopened.hasReceipt('owner', 'project', 'original'), true); assert.equal(reopened.pending('owner', 'project'), 'replacement'); }
  finally { reopened.close(); }
});
