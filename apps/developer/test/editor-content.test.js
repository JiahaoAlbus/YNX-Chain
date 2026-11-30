import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { applyEditorContent, savedWorkspaceIsCurrent } from '../frontend/src/editor/editor-content.ts';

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

test('main and split editor callbacks use the same file update and dirty tracking', async () => {
  const source = await readFile(new URL('../frontend/src/app/Workbench.tsx', import.meta.url), 'utf8');
  assert.match(source, /applyEditorContent\(current, project\.id, path, content\)/);
  assert.match(source, /new Set\(current\)\.add\(path\)/);
  assert.match(source, /updateFile\(project\.active, value\)/);
  assert.match(source, /if \(second\) updateFile\(second, value\)/);
  assert.match(source, /const clearSavedDirty = \(\) => setDirty\(new Set\(\)\)/);
  assert.match(source, /if \(workspaceProjectRef\.current !== project\.id\) return \{ saved: false, localSaved: true, remoteSaved: true \}/);
});
