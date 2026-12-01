import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createLocalReservations } from '../src/local-reservations.mjs';

test('local terminal reservation survives database restart and completion is atomic', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ynx-terminal-reservation-'));
  const filename = join(root, 'journal.sqlite'), session = '00000000-0000-4000-8000-000000000001';
  let first = new DatabaseSync(filename), second;
  try {
    const a = createLocalReservations(first);
    a.reserve('owner', 'project', session, 'terminal-abc123');
    second = new DatabaseSync(filename);
    let b = createLocalReservations(second);
    assert.throws(() => b.reserve('owner', 'project', '10000000-0000-4000-8000-000000000001', 'terminal-def456'), { code: 'terminal_recovery_required' });
    b.assertAvailable('owner', 'other-project');
    first.close(); first = undefined; second.close(); second = new DatabaseSync(filename); b = createLocalReservations(second);
    assert.throws(() => b.assertAvailable('owner', 'project'), { code: 'terminal_recovery_required' });
    assert.throws(() => b.complete('owner', 'project', session, () => { throw Error('receipt failed'); }), /receipt failed/);
    assert.throws(() => b.assertAvailable('owner', 'project'), { code: 'terminal_recovery_required' });
    b.complete('owner', 'project', session, () => {});
    b.assertAvailable('owner', 'project');
  } finally { first?.close(); second?.close(); await rm(root, { recursive: true, force: true }); }
});
