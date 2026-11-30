import assert from 'node:assert/strict';
import test from 'node:test';
import { captureLanguageWorkspace, languageRenameTargets, languageResourcePath, requireObservedRenameTargets } from '../frontend/src/editor/language-resource.ts';

test('language resources use the exact workspace-relative identity', () => {
  const files = { 'a.ts': '', 'src/a.ts': '', 'src/项目/main.ts': '' };
  const root = 'file:///tmp/ynx-project';
  assert.equal(languageResourcePath(`${root}/src/a.ts`, root, files), 'src/a.ts');
  assert.equal(languageResourcePath(`${root}/a.ts`, root, files), 'a.ts');
  assert.equal(languageResourcePath(`${root}/src/%E9%A1%B9%E7%9B%AE/main.ts`, root, files), 'src/项目/main.ts');
  assert.equal(languageResourcePath('file:///tmp/ynx-project-other/src/a.ts', root, files), undefined);
  assert.equal(languageResourcePath('file:///tmp/other/src/a.ts', root, files), undefined);
  assert.equal(languageResourcePath(`${root}/src/a.ts`, undefined, files), undefined);
  assert.equal(languageResourcePath(`${root}/src/a.ts#fragment`, root, files), undefined);
});

test('rename snapshot rejects changed project content and open model versions', () => {
  const files = { 'a.ts': 'one\r\ntwo', 'b.ts': 'other' };
  let version = 1, text = 'one\ntwo';
  const model = { getVersionId: () => version, getValue: () => text }, open = new Map([['a.ts', model]]);
  const snapshot = captureLanguageWorkspace(files, path => open.get(path) ?? null);
  assert.equal(snapshot.current({ ...files }), true);
  assert.equal(snapshot.version('a.ts'), 1);
  assert.equal(snapshot.version('b.ts'), undefined);
  assert.equal(snapshot.current({ ...files, 'b.ts': 'changed' }), false);
  assert.equal(snapshot.current({ ...files, 'new.ts': '' }), false);
  version++; assert.equal(snapshot.current(files), false); version--;
  text = 'changed'; assert.equal(snapshot.current(files), false); text = 'one\ntwo';
  open.set('b.ts', { getVersionId: () => 1, getValue: () => 'other' });
  assert.equal(snapshot.current(files), false);
});

test('multi-file rename resolves all targets or rejects the whole result', () => {
  const root = 'file:///tmp/ynx-project', files = { 'a.ts': '', 'src/a.ts': '' };
  const result = { changes: { [`${root}/a.ts`]: [{ newText: 'x' }], [`${root}/src/a.ts`]: [{ newText: 'y' }] } };
  assert.deepEqual(languageRenameTargets(result, root, files).map(item => item.path), ['a.ts', 'src/a.ts']);
  result.changes['file:///tmp/elsewhere/a.ts'] = [{ newText: 'bad' }];
  assert.throws(() => languageRenameTargets(result, root, files), /outside the current project/);
  assert.throws(() => languageRenameTargets({ documentChanges: [{ kind: 'rename', oldUri: `${root}/a.ts` }] }, root, files), /invalid/);
  assert.throws(() => languageRenameTargets({ changes: { [`${root}/a.ts`]: [] } }, undefined, files), /invalid/);
});

test('rename rejects missing or unobserved models before returning any edits', () => {
  const targets = [{ path: 'a.ts' }, { path: 'b.ts' }], versions = { 'a.ts': 1, 'b.ts': 2 };
  assert.doesNotThrow(() => requireObservedRenameTargets(targets, new Set(['a.ts', 'b.ts']), path => versions[path]));
  assert.throws(() => requireObservedRenameTargets(targets, new Set(['a.ts']), path => versions[path]), /visible in the editor/);
  assert.throws(() => requireObservedRenameTargets(targets, new Set(['a.ts', 'b.ts']), path => path === 'a.ts' ? 1 : undefined), /visible in the editor/);
});
