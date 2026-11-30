import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { captureLanguageWorkspace } from '../frontend/src/editor/language-resource.ts';

globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { href: 'http://localhost/' }, document: {} };
globalThis.document = window.document;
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
