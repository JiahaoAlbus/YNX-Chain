import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { captureLanguageWorkspace, failRename, renameSelector } from '../frontend/src/editor/language-resource.ts';

globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { href: 'http://localhost/' }, document: {} };
globalThis.document = window.document;
globalThis.HTMLElement = class HTMLElement {};
globalThis.customElements = { define() {}, get() {} };
registerHooks({ load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export {};', shortCircuit: true } : next(url, context); } });
const imp = path => import(new URL(`../node_modules/monaco-editor/esm/vs/${path}`, import.meta.url));
const [{ ModelService }, { UndoRedoService }, { Event }, { EDITOR_MODEL_DEFAULTS }, { URI }] = await Promise.all([
  imp('editor/common/services/modelService.js'), imp('platform/undoRedo/common/undoRedoService.js'),
  imp('base/common/event.js'), imp('editor/common/core/misc/textModelDefaults.js'), imp('base/common/uri.js'),
]);

test('real Monaco model changes invalidate a pending rename snapshot', () => {
  const configuration = { onDidChangeConfiguration: Event.None, getValue: key => key === 'editor' ? { ...EDITOR_MODEL_DEFAULTS, detectIndentation: false } : undefined };
  const undoRedo = new UndoRedoService({ prompt() { throw Error('unexpected prompt'); } }, { warn() {}, error() {} });
  const tokenization = () => ({ dispose() {}, onDidChangeLanguage: Event.None, onDidChangeFontTokens: Event.None, _hasListeners: () => false, handleDidChangeContent() {}, handleDidChangeLanguage() {}, handleLanguageConfigurationServiceChange() {}, getLanguageId: () => 'plaintext' });
  const models = new ModelService(configuration, { getEOL: () => '\n' }, undoRedo, { createInstance: (ctor, ...args) => new ctor(...args, undoRedo, { requestRichLanguageFeatures() {} }, { onDidChange: Event.None }, { createInstance: tokenization }) });
  const model = models.createModel('original', 'plaintext', URI.parse('file:///source.ts'));
  try {
    const files = { 'source.ts': 'original' }, snapshot = captureLanguageWorkspace(files, path => models.getModel(URI.parse(`file:///${path}`)));
    assert.equal(snapshot.current(files), true);
    assert.equal(snapshot.version('source.ts'), model.getVersionId());
    model.setValue('changed');
    assert.equal(snapshot.current(files), false);
    model.setValue('original');
    assert.equal(snapshot.current(files), false, 'restoring text does not restore the original model version');
  } finally { model.dispose(); models.dispose(); }
});

test('a failed rename does not fall back to another Monaco provider', async () => {
  const { rawRename } = await imp('editor/contrib/rename/browser/rename.js');
  const failure = new Error('Project changed; retry rename.'); let fallbackCalls = 0;
  const registry = { ordered: () => [
    { provideRenameEdits: async () => failRename(failure) },
    { provideRenameEdits: async () => { fallbackCalls++; return { edits: [] }; } },
  ] };
  await assert.rejects(rawRename(registry, {}, { lineNumber: 1, column: 1 }, 'next'), error => error === failure);
  assert.equal(fallbackCalls, 0);
});

test('project rename provider stays exclusive when a language provider registers later', async () => {
  const { LanguageFeatureRegistry } = await imp('editor/common/languageFeatureRegistry.js');
  const { rawRename } = await imp('editor/contrib/rename/browser/rename.js');
  for (const language of ['typescript', 'javascript']) {
    const registry = new LanguageFeatureRegistry(), failure = new Error('project unavailable'); let fallbackCalls = 0;
    const project = { provideRenameEdits: async () => failRename(failure) };
    const fallback = { provideRenameEdits: async () => { fallbackCalls++; return { edits: [] }; } };
    registry.register(renameSelector(language), project);
    registry.register(language, fallback);
    const model = { uri: URI.parse('file:///src/main.ts'), getLanguageId: () => language, isTooLargeForSyncing: () => false };
    assert.deepEqual(registry.ordered(model), [project]);
    await assert.rejects(rawRename(registry, model, { lineNumber: 1, column: 1 }, 'newName'), error => error === failure);
    assert.equal(fallbackCalls, 0);
  }
});
