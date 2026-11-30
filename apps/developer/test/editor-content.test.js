import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { acknowledgeEditorContent, applyEditorContent, mergePendingEditorContent, savedWorkspaceIsCurrent, stageEditorContent } from '../frontend/src/editor/editor-content.ts';

test('queued edits update their original file even after the active tab changes', () => {
  const project = { id: 'one', active: 'b.ts', revision: 4, files: { 'a.ts': 'a', 'b.ts': 'b' } };
  const changed = applyEditorContent(project, 'one', 'a.ts', 'edited');
  assert.deepEqual(changed.files, { 'a.ts': 'edited', 'b.ts': 'b' });
  assert.equal(changed.revision, 5);
  assert.equal(applyEditorContent(changed, 'one', 'a.ts', 'a').files['a.ts'], 'a');
  assert.equal(applyEditorContent(changed, 'other', 'a.ts', 'unsafe'), changed);
  assert.equal(applyEditorContent(changed, 'one', 'missing.ts', 'unsafe'), changed);
});

test('a save acknowledgement applies only to the same project and snapshot', () => {
  assert.equal(savedWorkspaceIsCurrent('one', 'snapshot', 'one', 'snapshot'), true);
  assert.equal(savedWorkspaceIsCurrent('one', 'snapshot', 'two', 'snapshot'), false);
  assert.equal(savedWorkspaceIsCurrent('one', 'snapshot', 'one', 'edited'), false);
});

test('a close snapshot includes uncommitted editor events without carrying them across projects', () => {
  const original = { id: 'one', revision: 1, files: { 'a.ts': 'old', 'b.ts': 'old' } };
  const pending = { projectId: 'one', files: new Map() };
  stageEditorContent(pending, 'one', 'a.ts', 'first');
  stageEditorContent(pending, 'one', 'a.ts', 'latest');
  stageEditorContent(pending, 'one', 'b.ts', 'split');
  const flushed = mergePendingEditorContent(original, pending);
  assert.deepEqual(flushed.files, { 'a.ts': 'latest', 'b.ts': 'split' });
  assert.equal(original.files['a.ts'], 'old');
  assert.equal(mergePendingEditorContent({ ...original, id: 'two' }, pending).files['a.ts'], 'old');
  acknowledgeEditorContent({ ...original, files: { ...original.files, 'a.ts': 'latest' } }, pending);
  assert.deepEqual([...pending.files], [['b.ts', 'split']]);
  acknowledgeEditorContent({ ...original, id: 'two' }, pending);
  assert.equal(pending.files.size, 0);
});

test('main and split editor callbacks use the same file update and dirty tracking', async () => {
  const source = await readFile(new URL('../frontend/src/app/Workbench.tsx', import.meta.url), 'utf8');
  assert.match(source, /applyEditorContent\(current, project\.id, path, content\)/);
  assert.match(source, /new Set\(current\)\.add\(path\)/);
  assert.match(source, /updateFile\(project\.active, value\)/);
  assert.match(source, /if \(second\) updateFile\(second, value\)/);
  assert.match(source, /const clearSavedDirty = \(\) => setDirty\(new Set\(\)\)/);
  assert.match(source, /if \(workspaceProjectRef\.current !== project\.id\) return \{ saved: false, localSaved: true, remoteSaved: true \}/);
});
