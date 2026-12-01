import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { acknowledgeEditorContent, addStaleSaveIssue, applyEditorContent, collaborationCheckpointMatches, dirtyAfterSavedWorkspace, localSaveIssueKind, mergePendingEditorContent, retainLocalCheckpoint, savedWorkspaceIsCurrent, settleProjectSave, stageEditorContent, updateCollaborationFiles } from '../frontend/src/editor/editor-content.ts';

test('a collaboration update from an old project cannot change the current project', () => {
 const current = { id: 'new', revision: 7, files: { 'main.py': 'new edits' }, folders: [], active: 'main.py', open: ['main.py'] };
 const incoming = { 'other.py': 'old project update' };
 const folders = paths => paths.some(path => path.startsWith('src/')) ? ['src'] : [];
 assert.equal(updateCollaborationFiles(current, 'old', incoming, folders), current);
 const same = updateCollaborationFiles(current, 'new', { 'main.py': 'new edits' }, folders);
 assert.equal(same, current);
 const accepted = updateCollaborationFiles(current, 'new', { 'src/main.py': 'shared update' }, folders);
 assert.equal(accepted.files['src/main.py'], 'shared update'); assert.deepEqual(accepted.folders, ['src']);
 assert.equal(accepted.active, 'src/main.py'); assert.equal(accepted.revision, 8);
});

test('a collaboration checkpoint must match local content before its revision can authorize sync', () => {
 const remote = { name: 'Project', folders: ['b', 'a'], files: { 'a/x': 'same', 'b/y': 'remote' } };
 const same = { name: 'Project', folders: ['a', 'b'], files: { 'b/y': 'remote', 'a/x': 'same' }, active: 'a/x' };
 assert.equal(collaborationCheckpointMatches(same, remote), true);
 assert.equal(collaborationCheckpointMatches({ ...same, files: { ...same.files, 'b/y': 'local' } }, remote), false);
 assert.equal(collaborationCheckpointMatches({ ...same, files: { 'a/x': 'same' } }, remote), false);
 assert.equal(collaborationCheckpointMatches({ ...same, name: 'Other' }, remote), false);
});

test('leaving collaboration adopts only the checkpoint revision and keeps intervening edits', () => {
  const current = { id: 'one', remoteRevision: 3, revision: 8, files: { 'main.py': 'new local edit' }, active: 'main.py' };
  const result = retainLocalCheckpoint(current, 'one', 4);
  assert.equal(result.remoteRevision, 4);
  assert.equal(result.files['main.py'], 'new local edit');
  assert.equal(result.revision, 8);
  assert.equal(retainLocalCheckpoint(current, 'other', 4), current);
  assert.equal(retainLocalCheckpoint(current, 'one', 2), current);
});

test('unconfirmed native saves remain distinct from other local failures', () => {
  assert.equal(localSaveIssueKind({ code: 'native_save_unconfirmed' }), 'local-unconfirmed');
  assert.equal(localSaveIssueKind(new Error('storage unavailable')), 'local');
  assert.equal(localSaveIssueKind(null), 'local');
  const issue = { projectId: 'one', name: 'First', kind: 'local-unconfirmed' };
  assert.deepEqual(addStaleSaveIssue([], issue), [issue]);
});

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

test('a delayed dirty-state update retains edits after a visit or snapshot changes', () => {
  const dirty = new Set(['a.ts']);
  assert.equal(dirtyAfterSavedWorkspace(dirty, false, false, 'one', 'snapshot', 'one', 'snapshot'), dirty);
  assert.equal(dirtyAfterSavedWorkspace(dirty, true, true, 'one', 'snapshot', 'one', 'snapshot'), dirty);
  assert.equal(dirtyAfterSavedWorkspace(dirty, true, false, 'one', 'snapshot', 'one', 'newer'), dirty);
  assert.deepEqual([...dirtyAfterSavedWorkspace(dirty, true, false, 'one', 'snapshot', 'one', 'snapshot')], []);
});

test('an earlier visit cannot update the same project after switching away and back', async () => {
  let current = 'one', visit = 1, resolve, reject; const seen = [];
  const request = () => new Promise((yes, no) => { resolve = yes; reject = no; });
  const capture = visit;
  const completed = settleProjectSave('one', () => current, request, value => seen.push(value), error => seen.push(error), () => visit === capture);
  current = 'two'; visit++; current = 'one'; visit++; resolve({ revision: 5 }); await completed;
  assert.deepEqual(seen, []);
  const second = visit;
  const failed = settleProjectSave('one', () => current, request, value => seen.push(value), error => seen.push(error), () => visit === second);
  current = 'two'; visit++; current = 'one'; visit++; reject(new Error('stale failure')); await failed;
  assert.deepEqual(seen, []);
});

test('a local save failure for an older snapshot does not replace the current status', async () => {
  let key = 'old', reject, issues = []; const seen = [];
  const captured = key;
  const completed = settleProjectSave('one', () => 'one', () => new Promise((_resolve, fail) => { reject = fail; }), () => seen.push('success'), error => seen.push(error), () => key === captured, () => { issues = addStaleSaveIssue(issues, { projectId: 'one', name: 'First', kind: 'local' }); });
  key = 'new'; reject(new Error('old snapshot failed')); await completed;
  assert.deepEqual(seen, []);
  assert.deepEqual(issues, [{ projectId: 'one', name: 'First', kind: 'local' }]);
  assert.equal(addStaleSaveIssue(issues, { projectId: 'one', name: 'First', kind: 'local' }), issues);
  assert.equal(addStaleSaveIssue(issues, { projectId: 'one', name: 'First', kind: 'remote' }).length, 2);
});

test('autosave completion and failure cannot update a different project', async () => {
  let current = 'one', resolve, reject; const seen = [];
  const request = () => new Promise((yes, no) => { resolve = yes; reject = no; });
  const done = settleProjectSave('one', () => current, request, value => seen.push(value), error => seen.push(error));
  current = 'two'; resolve({ revision: 5 }); await done;
  assert.deepEqual(seen, []);
  current = 'one';
  const failed = settleProjectSave('one', () => current, request, value => seen.push(value), error => seen.push(error));
  current = 'two'; reject(new Error('old project failed')); await failed;
  assert.deepEqual(seen, []);
  current = 'one';
  const success = settleProjectSave('one', () => current, request, value => seen.push(value), error => seen.push(error));
  resolve({ revision: 6 }); await success;
  assert.deepEqual(seen, [{ revision: 6 }]);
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
  assert.match(source, /const visit = workspaceVisit;/);
  assert.match(source, /if \(!currentVisit\(\)\) return \{ saved: false, localSaved: false, remoteSaved: false \}/);
  assert.match(source, /const clearSavedDirty = \(\) => setDirty\(current => dirtyAfterSavedWorkspace\(current, currentVisit\(\), hasPendingEdits\(\)/);
  assert.match(source, /if \(!currentVisit\(\)\) return \{ saved: false, localSaved: true, remoteSaved: true \}/);
});
