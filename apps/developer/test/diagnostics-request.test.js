import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { requestCurrentDiagnostics, sameDiagnosticText } from '../frontend/src/editor/diagnostics-request.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('late diagnostics cannot replace a newer editor snapshot', async () => {
  const first = deferred(), second = deferred(), seen = [];let current = 1;
  const cancel = requestCurrentDiagnostics(() => first.promise, () => current === 1, value => seen.push(value));
  await tick();current = 2;cancel();
  requestCurrentDiagnostics(() => second.promise, () => current === 2, value => seen.push(value));
  await tick();second.resolve(['new']);await tick();first.resolve(['old']);await tick();
  assert.deepEqual(seen, [['new']]);
});

test('failed or invalidated diagnostic requests do not publish an empty result', async () => {
  const failure = deferred(), changed = deferred(), seen = [];let current = true;
  requestCurrentDiagnostics(() => failure.promise, () => true, value => seen.push(value));
  requestCurrentDiagnostics(() => changed.promise, () => current, value => seen.push(value));
  await tick();current = false;failure.reject(Error('original diagnostics unavailable'));changed.resolve([]);await tick();
  assert.deepEqual(seen, []);
});

test('equivalent line endings preserve the original diagnostic coordinates', () => {
  assert.equal(sameDiagnosticText('a\nb\nc', 'a\r\nb\rc'), true);
  assert.equal(sameDiagnosticText('a\nb', 'a\nc'), false);
});

test('the editor uses the request gate with the original model and version', async () => {
  const source = await readFile(new URL('../frontend/src/editor/CodeEditor.tsx', import.meta.url), 'utf8');
  assert.match(source, /requestCurrentDiagnostics\(/);
  assert.match(source, /monaco\.editor\.getModel\(uri\) === model/);
  assert.match(source, /model\.getVersionId\(\) === version/);
  assert.match(source, /cancelRequest\?\.\(\)/);
  // Monaco may finish loading after the initial debounce has already fired.
  // Mounting must schedule the effect again for that newly available model.
  assert.match(source, /setEditorMount\(\(previous\) => previous \+ 1\)/);
  assert.match(source, /\[activePath, files, language, projectId, runtimeId, editorMount\]/);
});

test('the diff editor binds its modified model to the diagnostic file identity', async () => {
  const source = await readFile(new URL('../frontend/src/editor/CodeEditor.tsx', import.meta.url), 'utf8');
  const diffEditor = source.slice(source.indexOf('<DiffEditor'), source.indexOf('</DiffEditor>') === -1 ? source.indexOf('/>', source.indexOf('<DiffEditor')) : source.indexOf('</DiffEditor>'));
  assert.match(diffEditor, /modifiedModelPath=\{`file:\/\/\/\$\{activePath\}`\}/);
  assert.match(diffEditor, /setEditorMount\(\(previous\) => previous \+ 1\)/);
});
