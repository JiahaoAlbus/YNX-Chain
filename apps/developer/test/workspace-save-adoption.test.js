import assert from 'node:assert/strict';
import test from 'node:test';
import { adoptRecoveredWorkspace } from '../frontend/src/runtime/workspaceSaveAdoption.ts';

const intent = { projectId: 'project-a', expectedRevision: 4, idempotencyKey: 'original-save-001', workspace: { name: 'A', files: { 'a.ts': 'saved' }, folders: [], open: ['a.ts'], active: 'a.ts' } };
const result = { state: 'recovered', intent, workspace: { ...intent.workspace, revision: 5 } };

test('adoption persists current local edits before confirming the original save', async () => {
  const current = { id: 'project-a', files: { 'a.ts': 'new local edit' } }, calls = [];
  const adopted = await adoptRecoveredWorkspace(result, () => current, async value => calls.push(['persist', structuredClone(value)]), async value => calls.push(['confirm', value.idempotencyKey]));
  assert.deepEqual(calls.map(value => value[0]), ['persist', 'confirm']);
  assert.equal(calls[0][1].files['a.ts'], 'new local edit');
  assert.equal(adopted.revision, 5);
  assert.equal(JSON.parse(adopted.baseline).files['a.ts'], 'saved');
});

test('edits or project switches during local persistence leave the original unconfirmed', async () => {
  let current = { id: 'project-a', files: { 'a.ts': 'local' } }, release, confirmed = 0;
  const waiting = new Promise(resolve => { release = resolve; });
  const adoption = adoptRecoveredWorkspace(result, () => current, async () => waiting, async () => { confirmed++; });
  current = { id: 'project-a', files: { 'a.ts': 'newer' } }; release();
  await assert.rejects(adoption, /changed while preserving/);
  assert.equal(confirmed, 0);
  current = { id: 'another-project', files: {} };
  await assert.rejects(adoptRecoveredWorkspace(result, () => current, async () => {}, async () => { confirmed++; }), /project changed/i);
  assert.equal(confirmed, 0);
});

test('unknown and malformed results cannot be acknowledged as recovered', async () => {
  await assert.rejects(adoptRecoveredWorkspace({ state: 'unknown' }, () => ({ id: 'project-a' }), async () => {}, async () => {}), /not confirmed/);
  await assert.rejects(adoptRecoveredWorkspace({ ...result, workspace: { ...result.workspace, revision: 9 } }, () => ({ id: 'project-a' }), async () => {}, async () => {}), /not confirmed/);
});

test('failure to preserve local work does not confirm the original record', async () => {
  let confirmed = 0;
  await assert.rejects(adoptRecoveredWorkspace(result, () => ({ id: 'project-a' }), async () => { throw Error('disk unavailable'); }, async () => { confirmed++; }), /disk unavailable/);
  assert.equal(confirmed, 0);
});
