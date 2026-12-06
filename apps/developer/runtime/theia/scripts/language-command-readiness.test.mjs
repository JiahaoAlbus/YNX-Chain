import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { CommandRegistry } = require('@theia/core/lib/common/command');
const { Emitter } = require('@theia/core/lib/common/event');
const { LanguageCommandReadiness } = require('../../ynx-workbench/lib/language-command-readiness');

function setup() {
  const registry = new CommandRegistry({ getContributions: () => [] });
  const id = 'editor.action.rename';
  registry.registerCommand({ id });
  const changed = new Emitter();
  const workspace = { workspace: { resource: 'file:///project-a' }, onWorkspaceChanged: changed.event };
  const selection = { equalsSelection: other => other === selection };
  const model = { getVersionId: () => 1 };
  const control = { getModel: () => model, getSelection: () => selection };
  const editor = { uri: { scheme: 'file' }, document: { languageId: 'solidity' }, getControl: () => control };
  const editors = { currentEditor: { editor } };
  let release;
  const plugins = { didStart: Promise.resolve(), activateByLanguage: () => new Promise(resolve => { release = resolve; }) };
  const calls = [];
  new LanguageCommandReadiness(editors, plugins, { executeMonacoCommand: (...args) => calls.push(args) }, workspace).registerCommands(registry);
  return { registry, id, workspace, changed, calls, release: () => release() };
}

test('a project switch during activation does not dispatch a stale editor command', async () => {
  const s = setup();
  const pending = s.registry.executeCommand(s.id, 'argument');
  await new Promise(resolve => setImmediate(resolve));
  s.workspace.workspace = { resource: 'file:///project-b' };
  s.changed.fire([]);
  s.workspace.workspace = { resource: 'file:///project-a' };
  s.changed.fire([]);
  s.release();
  await pending;
  assert.deepEqual(s.calls, []);
});

test('unchanged project dispatches the original command after activation', async () => {
  const s = setup();
  const pending = s.registry.executeCommand(s.id, 'argument');
  await new Promise(resolve => setImmediate(resolve));
  s.release();
  await pending;
  assert.deepEqual(s.calls, [[s.id, 'argument']]);
});

test('a new workspace location is detected before its roots change event', async () => {
  const s = setup();
  const pending = s.registry.executeCommand(s.id);
  await new Promise(resolve => setImmediate(resolve));
  s.workspace.workspace = { resource: 'file:///project-b' };
  s.release();
  await pending;
  assert.deepEqual(s.calls, []);
});
