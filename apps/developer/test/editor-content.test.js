import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as Y from 'yjs';
import { applyLocalCollaborationFiles, readCollaborationFiles } from '../frontend/src/collaboration/document.ts';
import { createCollaborationUpdateLedger, inspectCollaborationCheckpoint, inspectCollaborationUpdates } from '../frontend/src/collaboration/update-ledger.ts';
import { acknowledgeEditorContent, addStaleSaveIssue, applyEditorContent, collaborationCheckpointMatches, dirtyAfterSavedWorkspace, localSaveIssueKind, mergeCollaborationUpdate, mergePendingEditorContent, retainLocalCheckpoint, savedWorkspaceIsCurrent, settleProjectSave, stageEditorContent, updateCollaborationFiles } from '../frontend/src/editor/editor-content.ts';

test('unconfirmed collaboration updates remain pending and cannot be replayed after failure', () => {
 const ledger = createCollaborationUpdateLedger(2, 6), first = new Uint8Array([1, 2]);
 assert.equal(ledger.stage(first, 'one'), true); first[0] = 9;
 assert.equal(ledger.stage(new Uint8Array([3, 4, 5]), 'two'), true); assert.equal(ledger.pendingBytes(), 5);
 assert.equal(ledger.acknowledge('one'), true); assert.equal(ledger.pendingCount(), 1);
 ledger.pause(); assert.equal(ledger.acknowledge('two'), false); assert.equal(ledger.stage(new Uint8Array([6]), 'three'), false);
 assert.equal(ledger.pendingCount(), 1); assert.equal(ledger.pendingBytes(), 3);
 const bounded = createCollaborationUpdateLedger(1, 2);
 assert.equal(bounded.stage(new Uint8Array([1]), 'one'), true); assert.equal(bounded.stage(new Uint8Array([2]), 'two'), false);
 assert.equal(bounded.isPaused(), true); assert.equal(bounded.pendingCount(), 1);
 const unexpected = createCollaborationUpdateLedger(); assert.equal(unexpected.acknowledge('missing'), false); assert.equal(unexpected.isPaused(), true);
 const mismatched = createCollaborationUpdateLedger(); mismatched.stage(new Uint8Array([1]), 'first'); mismatched.stage(new Uint8Array([2]), 'second');
 assert.equal(mismatched.acknowledge('second'), false); assert.equal(mismatched.pendingCount(), 2); assert.equal(mismatched.isPaused(), true);
 const checkpoint = createCollaborationUpdateLedger();
 assert.equal(checkpoint.beginCheckpoint('first'), true); assert.equal(checkpoint.beginCheckpoint('second'), false);
 checkpoint.pause(); assert.equal(checkpoint.acknowledgeCheckpoint('first'), false); assert.equal(checkpoint.hasCheckpoint(), true);
 const wrongCheckpoint = createCollaborationUpdateLedger(); wrongCheckpoint.beginCheckpoint('one');
 assert.equal(wrongCheckpoint.acknowledgeCheckpoint('other'), false); assert.equal(wrongCheckpoint.isPaused(), true); assert.equal(wrongCheckpoint.hasCheckpoint(), true);
 const normal = createCollaborationUpdateLedger(); normal.stage(new Uint8Array([1]), 'one'); assert.equal(normal.beginCheckpoint('checkpoint'), false);
 normal.acknowledge('one'); assert.equal(normal.beginCheckpoint('checkpoint'), true); assert.equal(normal.acknowledgeCheckpoint('checkpoint'), true); assert.equal(normal.hasCheckpoint(), false);
});

test('receipt inspection requires the original ID and digest and never clears pending updates', async () => {
 const ledger = createCollaborationUpdateLedger(); ledger.stage(new Uint8Array([1]), 'one'); ledger.stage(new Uint8Array([2]), 'two'); ledger.pause();
 const original = ledger.snapshot(); original[0].update[0] = 99; assert.equal(ledger.snapshot()[0].update[0], 1);
 const digest = async bytes => `digest-${bytes[0]}`;
 const result = await inspectCollaborationUpdates(ledger.snapshot(), async id => id === 'one' ? { status: 'confirmed', operationId: id, updateSha256: 'digest-1' } : { status: 'confirmed', operationId: id, updateSha256: 'wrong' }, digest);
 assert.deepEqual(result, [{ id: 'one', status: 'confirmed' }, { id: 'two', status: 'mismatch' }]);
 const unknown = await inspectCollaborationUpdates(ledger.snapshot(), async () => { throw new Error('offline'); }, digest);
 assert.deepEqual(unknown.map(item => item.status), ['unknown', 'unknown']); assert.equal(ledger.pendingCount(), 2); assert.equal(ledger.isPaused(), true);
});

test('checkpoint inspection distinguishes full, partial, unknown and mismatched receipts', () => {
 assert.deepEqual(inspectCollaborationCheckpoint('one', { operationId: 'one', status: 'confirmed', revision: 2 }), { id: 'one', status: 'confirmed', revision: 2 });
 assert.deepEqual(inspectCollaborationCheckpoint('one', { operationId: 'one', status: 'workspace-confirmed-room-unknown', revision: 2 }), { id: 'one', status: 'workspace-confirmed-room-unknown', revision: 2 });
 assert.equal(inspectCollaborationCheckpoint('one', { operationId: 'other', status: 'confirmed', revision: 2 }).status, 'mismatch');
 assert.equal(inspectCollaborationCheckpoint('one', { operationId: 'one', status: 'confirmed', revision: 0 }).status, 'unknown');
 assert.equal(inspectCollaborationCheckpoint('one', null).status, 'unknown');
});

test('sharing resumes only after every original pending operation is confirmed', () => {
 const ledger = createCollaborationUpdateLedger(); ledger.stage(new Uint8Array([1]), 'first'); ledger.stage(new Uint8Array([2]), 'second'); ledger.pause();
 assert.equal(ledger.resumeVerified([{ id: 'first', status: 'confirmed' }, { id: 'second', status: 'unknown' }]), false);
 assert.equal(ledger.pendingCount(), 2); assert.equal(ledger.isPaused(), true);
 assert.equal(ledger.resumeVerified([{ id: 'second', status: 'confirmed' }, { id: 'first', status: 'confirmed' }]), false);
 assert.equal(ledger.resumeVerified([{ id: 'first', status: 'confirmed' }, { id: 'second', status: 'confirmed' }]), true);
 assert.equal(ledger.pendingCount(), 0); assert.equal(ledger.isPaused(), false);
 const checkpoint = createCollaborationUpdateLedger(); checkpoint.beginCheckpoint('cp'); checkpoint.pause();
 assert.equal(checkpoint.resumeVerified([], { id: 'cp', status: 'workspace-confirmed-room-unknown', revision: 2 }), false);
 assert.equal(checkpoint.resumeVerified([], { id: 'other', status: 'confirmed', revision: 2 }), false);
 assert.equal(checkpoint.resumeVerified([], { id: 'cp', status: 'confirmed', revision: 2 }), true);
 const both = createCollaborationUpdateLedger(); both.beginCheckpoint('cp'); both.stage(new Uint8Array([3]), 'edit'); both.pause();
 assert.equal(both.resumeVerified([{ id: 'edit', status: 'confirmed' }]), false);
 assert.equal(both.resumeVerified([{ id: 'edit', status: 'confirmed' }], { id: 'cp', status: 'confirmed', revision: 2 }), true);
 const protocolFault = createCollaborationUpdateLedger(); protocolFault.stage(new Uint8Array([1]), 'expected'); protocolFault.acknowledge('unexpected');
 assert.equal(protocolFault.resumeVerified([{ id: 'expected', status: 'confirmed' }]), false);
 const noEvidence = createCollaborationUpdateLedger(); noEvidence.pause(); assert.equal(noEvidence.resumeVerified([]), false);
});

test('collaboration reconciliation preserves pending edits and rejects simultaneous changes to the same file', () => {
 const base = { 'a.txt': 'base', 'b.txt': 'base' }, local = { ...base, 'a.txt': 'local' };
 assert.deepEqual(mergeCollaborationUpdate(base, local, { ...base, 'b.txt': 'remote' }), { 'a.txt': 'local', 'b.txt': 'remote' });
 assert.equal(mergeCollaborationUpdate(base, local, { ...base, 'a.txt': 'remote' }), null);
 assert.equal(mergeCollaborationUpdate(null, local, base), null);
 assert.deepEqual(mergeCollaborationUpdate(null, local, local), local);
 assert.equal(mergeCollaborationUpdate(base, { 'b.txt': 'base' }, { ...base, 'a.txt': 'remote' }), null);
});

test('same-file edits merge only when their ranges are independently identifiable', () => {
 const merge = (base, local, remote) => mergeCollaborationUpdate({ x: base }, { x: local }, { x: remote });
 assert.deepEqual(merge('abcdef', 'abXcdef', 'abcdeYf'), { x: 'abXcdeYf' });
 assert.deepEqual(merge('a🙂bc🚀d', 'a🙂Bbc🚀d', 'a🙂bc🚀D'), { x: 'a🙂Bbc🚀D' });
 assert.equal(merge('abcd', 'aXbcd', 'aYbcd'), null);
 assert.equal(merge('abcdef', 'abXef', 'abcYf'), null);
 assert.equal(merge('abcdef', 'abXcdef', 'abZef'), null);
 assert.equal(merge('aaaa', 'aaa', 'Xaaa'), null);
 assert.equal(merge('x'.repeat(200001), 'a' + 'x'.repeat(200001), 'x'.repeat(200001) + 'b'), null);
});

test('shared files retain prototype-named paths in a real Yjs document', () => {
 const doc = new Y.Doc();
 for (const name of ['__proto__', 'constructor', 'toString']) {
   doc.getMap('paths').set(name, true); doc.getText(`file:${name}`).insert(0, `content:${name}`);
 }
 const files = readCollaborationFiles(doc);
 for (const name of ['__proto__', 'constructor', 'toString']) {
   assert.equal(Object.hasOwn(files, name), true); assert.equal(files[name], `content:${name}`);
 }
 assert.equal(Object.getPrototypeOf(files), Object.prototype);
 assert.equal(JSON.parse(JSON.stringify(files)).__proto__, 'content:__proto__');
 const stale = { id: 'p', revision: 2, files, folders: [], active: 'constructor', open: ['constructor'] };
 const updated = updateCollaborationFiles(stale, 'p', { 'normal.txt': 'new' }, () => []);
 assert.equal(updated.active, 'normal.txt'); assert.deepEqual(updated.open, ['normal.txt']);
 doc.destroy();
});

test('a real Yjs remote update cannot replace an uncommitted local editor event', () => {
 const source = new Y.Doc(), receiver = new Y.Doc();
 source.getText('file:a.txt').insert(0, 'base');
 Y.applyUpdate(receiver, Y.encodeStateAsUpdate(source));
 const pending = { projectId: 'one', files: new Map() };
 const project = { id: 'one', revision: 1, files: { 'a.txt': 'base' } };
 stageEditorContent(pending, 'one', 'a.txt', 'local');
 let remoteUpdate; source.once('update', update => { remoteUpdate = update; });
 source.transact(() => { const text = source.getText('file:a.txt'); text.delete(0, text.length); text.insert(0, 'remote'); });
 const before = { 'a.txt': receiver.getText('file:a.txt').toString() };
 Y.applyUpdate(receiver, remoteUpdate);
 const after = { 'a.txt': receiver.getText('file:a.txt').toString() };
 assert.equal(mergeCollaborationUpdate(before, mergePendingEditorContent(project, pending).files, after), null);
 assert.equal(pending.files.get('a.txt'), 'local');
 assert.equal(after['a.txt'], 'remote');
 source.destroy(); receiver.destroy();
});

test('a Yjs remote change merges with a separate pending editor change in the same file', () => {
 const source = new Y.Doc(), receiver = new Y.Doc();
 source.getText('file:a.txt').insert(0, 'abcdef'); Y.applyUpdate(receiver, Y.encodeStateAsUpdate(source));
 const project = { id: 'one', revision: 1, files: { 'a.txt': 'abcdef' } }, pending = { projectId: 'one', files: new Map() };
 stageEditorContent(pending, 'one', 'a.txt', 'abXcdef');
 let update; source.once('update', value => { update = value; }); source.getText('file:a.txt').insert(5, 'Y');
 const before = { 'a.txt': receiver.getText('file:a.txt').toString() }; Y.applyUpdate(receiver, update);
 const after = { 'a.txt': receiver.getText('file:a.txt').toString() };
 assert.deepEqual(mergeCollaborationUpdate(before, mergePendingEditorContent(project, pending).files, after), { 'a.txt': 'abXcdeYf' });
 source.destroy(); receiver.destroy();
});

test('two Yjs clients retain independent edits without duplicating the whole file', () => {
 const first = new Y.Doc(), second = new Y.Doc();
 first.getMap('paths').set('a.txt', true); first.getText('file:a.txt').insert(0, 'abcdef');
 Y.applyUpdate(second, Y.encodeStateAsUpdate(first));
 let firstUpdate, secondUpdate;
 first.once('update', update => { firstUpdate = update; }); second.once('update', update => { secondUpdate = update; });
 applyLocalCollaborationFiles(first, { 'a.txt': 'abXcdef' });
 applyLocalCollaborationFiles(second, { 'a.txt': 'abcdeYf' });
 Y.applyUpdate(first, secondUpdate); Y.applyUpdate(second, firstUpdate);
 assert.equal(readCollaborationFiles(first)['a.txt'], 'abXcdeYf');
 assert.deepEqual(readCollaborationFiles(first), readCollaborationFiles(second));
 first.destroy(); second.destroy();
});

test('Yjs local edits preserve Unicode boundaries and avoid spurious updates', () => {
 const doc = new Y.Doc(); doc.getMap('paths').set('a.txt', true); doc.getText('file:a.txt').insert(0, 'a🙂b🚀c');
 let updates = 0; doc.on('update', () => updates++);
 applyLocalCollaborationFiles(doc, { 'a.txt': 'a🙂b🚀c' }); assert.equal(updates, 0);
 applyLocalCollaborationFiles(doc, { 'a.txt': 'a😃b🛠c' });
 assert.equal(readCollaborationFiles(doc)['a.txt'], 'a😃b🛠c'); assert.equal(updates, 1);
 applyLocalCollaborationFiles(doc, { 'a.txt': '😃🛠' }); assert.equal(readCollaborationFiles(doc)['a.txt'], '😃🛠');
 doc.destroy();
});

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
