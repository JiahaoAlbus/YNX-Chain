import assert from 'node:assert/strict';
import test from 'node:test';
import { languageResourcePath } from '../frontend/src/editor/language-resource.ts';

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
