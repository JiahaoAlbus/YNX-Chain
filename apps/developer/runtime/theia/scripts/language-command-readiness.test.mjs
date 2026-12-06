import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ModelService } from '../node_modules/@theia/monaco-editor-core/esm/vs/editor/common/services/modelService.js';
import { Event } from '../node_modules/@theia/monaco-editor-core/esm/vs/base/common/event.js';
import { URI } from '../node_modules/@theia/monaco-editor-core/esm/vs/base/common/uri.js';
import { EDITOR_MODEL_DEFAULTS } from '../node_modules/@theia/monaco-editor-core/esm/vs/editor/common/core/misc/textModelDefaults.js';
import { UndoRedoService } from '../node_modules/@theia/monaco-editor-core/esm/vs/platform/undoRedo/common/undoRedoService.js';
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
  const editorChanged = new Emitter(), editors = { currentEditor: { editor }, onCurrentEditorChanged: editorChanged.event };
  let release;
  const plugins = { didStart: Promise.resolve(), activateByLanguage: () => new Promise(resolve => { release = resolve; }) };
  const calls = [];
  new LanguageCommandReadiness(editors, plugins, { executeMonacoCommand: (...args) => calls.push(args) }, workspace).registerCommands(registry);
  return { registry, id, workspace, changed, calls, plugins, editors, editorChanged, control, model, release: () => release() };
}

for(const change of ['cursor','content','model'])test(`a ${change} change retires a pending Solidity command`,async()=>{
  const s=setup(),event=new Emitter();if(change==='cursor')s.control.onDidChangeCursorSelection=event.event;else if(change==='content')s.model.onDidChangeContent=event.event;else s.control.onDidChangeModel=event.event;
  const pending=s.registry.executeCommand(s.id);await new Promise(resolve=>setImmediate(resolve));event.fire({});
  let timer;try{await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('stale command remained pending')),100);})]);}finally{clearTimeout(timer);}
  s.release();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(s.calls,[]);event.dispose();
});
test('a temporarily detached editor model does not start a language command',async()=>{
  const s=setup();let activations=0;s.control.getModel=()=>null;s.plugins.activateByLanguage=()=>{activations++;};
  await s.registry.executeCommand(s.id);assert.equal(activations,0);assert.deepEqual(s.calls,[]);
});
test('a real Monaco model edit retires its pending Solidity command',async t=>{
  const undo=new UndoRedoService({prompt(){throw Error('unexpected confirmation');}},{warn(){},error(){}}),tokenization=()=>({dispose(){},onDidChangeLanguage:Event.None,onDidChangeFontTokens:Event.None,_hasListeners:()=>false,handleDidChangeContent(){},handleDidChangeLanguage(){},handleLanguageConfigurationServiceChange(){},getLanguageId:()=> 'plaintext'});
  const models=new ModelService({onDidChangeConfiguration:Event.None,getValue:key=>key==='editor'?{...EDITOR_MODEL_DEFAULTS,trimAutoWhitespace:false,detectIndentation:false}:undefined},{getEOL:()=> '\n'},undo,{createInstance:(ctor,...args)=>new ctor(...args,undo,{requestRichLanguageFeatures(){}},{onDidChange:Event.None},{createInstance:()=>tokenization()})});
  const model=models.createModel('contract Original {}','plaintext',URI.parse('file:///project/Original.sol'));t.after(()=>models.dispose());
  const s=setup();s.control.getModel=()=>model;const pending=s.registry.executeCommand(s.id);await new Promise(resolve=>setImmediate(resolve));model.setValue('contract Changed {}');
  let timer;try{await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('stale command remained pending')),100);})]);}finally{clearTimeout(timer);}
  s.release();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(s.calls,[]);assert.equal(model.getValue(),'contract Changed {}');
});

test('switching away and back cannot dispatch an old language command',async()=>{
  const s=setup(),original=s.editors.currentEditor,pending=s.registry.executeCommand(s.id);await new Promise(resolve=>setImmediate(resolve));
  s.editors.currentEditor={editor:{}};s.editorChanged.fire(s.editors.currentEditor);s.editors.currentEditor=original;s.editorChanged.fire(original);
  let timer;try{await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('stale editor command remained pending')),100);})]);}finally{clearTimeout(timer);}
  s.release();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(s.calls,[]);
});

test('project switch releases a language command while plugin startup is still pending', async () => {
  const s=setup();let activate=0;s.plugins.didStart=new Promise(()=>{});s.plugins.activateByLanguage=()=>{activate++;};
  const pending=s.registry.executeCommand(s.id);await new Promise(resolve=>setImmediate(resolve));s.changed.fire([]);
  let timer;try {await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('stale command remained pending')),100);})]);}finally{clearTimeout(timer);}
  assert.equal(activate,0);assert.deepEqual(s.calls,[]);
});
test('project switch releases a pending activation without dispatching its late result', async () => {
  const s=setup(),pending=s.registry.executeCommand(s.id);await new Promise(resolve=>setImmediate(resolve));
  s.changed.fire([]);let timer;try {await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('stale activation remained pending')),100);})]);}finally{clearTimeout(timer);}
  s.release();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(s.calls,[]);
});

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
