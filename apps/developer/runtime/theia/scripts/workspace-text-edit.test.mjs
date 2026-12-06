import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ModelService } from '../node_modules/@theia/monaco-editor-core/esm/vs/editor/common/services/modelService.js';
import { UndoRedoSource } from '../node_modules/@theia/monaco-editor-core/esm/vs/platform/undoRedo/common/undoRedo.js';
import { setUnexpectedErrorHandler, errorHandler } from '../node_modules/@theia/monaco-editor-core/esm/vs/base/common/errors.js';
import { TextModel } from '../node_modules/@theia/monaco-editor-core/esm/vs/editor/common/model/textModel.js';
import { Range } from '../node_modules/@theia/monaco-editor-core/esm/vs/editor/common/core/range.js';
import { parseReplaceString } from '../node_modules/@theia/monaco-editor-core/esm/vs/editor/contrib/find/browser/replacePattern.js';
import { URI } from '../node_modules/@theia/monaco-editor-core/esm/vs/base/common/uri.js';
import { Event } from '../node_modules/@theia/monaco-editor-core/esm/vs/base/common/event.js';
import { EDITOR_MODEL_DEFAULTS } from '../node_modules/@theia/monaco-editor-core/esm/vs/editor/common/core/misc/textModelDefaults.js';
import { SingleModelEditStackElement, MultiModelEditStackElement } from '../node_modules/@theia/monaco-editor-core/esm/vs/editor/common/model/editStack.js';
import { UndoRedoService } from '../node_modules/@theia/monaco-editor-core/esm/vs/platform/undoRedo/common/undoRedoService.js';
const require = createRequire(import.meta.url), { applyTextTransaction, assertSupported, readClosedDocument, relocateResources } = require('../../ynx-workbench/lib/workspace-text-edit-adapter.js');
require('reflect-metadata');
const { EncodingService } = require('../node_modules/@theia/core/lib/common/encoding-service.js');
const { BinaryBufferReadableStream } = require('../node_modules/@theia/core/lib/common/buffer.js');
const { consumeStream } = require('../node_modules/@theia/core/lib/common/stream.js');
function fixture(t, texts = ['twice\r\n中文🧩', 'twice\nsecond line', 'twice', 'twice']) {
 const warnings = [], undoRedo = new UndoRedoService({ prompt(){throw Error('No split/confirmation dialog is allowed');} }, {warn:message=>warnings.push(message),error:message=>warnings.push(message)}), models = new Map(), disk = new Map();
 const tokenization = () => ({dispose(){},onDidChangeLanguage:Event.None,onDidChangeFontTokens:Event.None,_hasListeners:()=>false,handleDidChangeContent(){},handleDidChangeLanguage(){},handleLanguageConfigurationServiceChange(){},getLanguageId:()=> 'plaintext'});
 const modelService=new ModelService({onDidChangeConfiguration:Event.None,getValue:key=>key==='files.restoreUndoStack'?true:key==='editor'?{...EDITOR_MODEL_DEFAULTS,trimAutoWhitespace:false,detectIndentation:false}:undefined},{getEOL:()=> '\n'},undoRedo,{createInstance:(ctor,...args)=>new ctor(...args,undoRedo,{requestRichLanguageFeatures(){}},{onDidChange:Event.None},{createInstance:()=>tokenization()})});
 function create(uri,text) {const model=modelService.createModel(text,'plaintext',uri);models.set(uri.toString(),model);return model;}
 for(let i=0;i<texts.length;i++){const uri=URI.parse(`file:///owned/${i}.sol`);disk.set(uri.toString(),texts[i]);create(uri,texts[i]);}
 const service={async createModelReference(uri){let model=models.get(uri.toString());if(!model){model=create(uri,disk.get(uri.toString()));}return{object:{textEditorModel:model},dispose(){}};}};
 const workspace={textModelService:service,transformSnippetStringToInsertText:edit=>edit.textEdit};
 const dependencies={URI,Range,SingleModelEditStackElement,MultiModelEditStackElement,undoRedo,minimalEdits:async(_,edits)=>edits,selections:()=>[],warn:message=>warnings.push(message),readClosed:async uri=>disk.get(uri.toString())};
 t.after(()=>{for(const model of models.values())model.dispose();});
 const resources=Array.from(models.values()).map(model=>model.uri);
 const edits=()=>resources.map(uri=>({resource:uri,versionId:models.get(uri.toString()).getVersionId(),textEdit:{range:new Range(1,1,1,6),text:'doubleValue'}}));
 const values=()=>resources.map(uri=>models.get(uri.toString()).getValue());
 const save=()=>{for(const model of models.values())disk.set(model.uri.toString(),model.getValue());};
 function close(uri){const model=models.get(uri.toString());save();modelService.destroyModel(uri);models.delete(uri.toString());}
 return {modelService,workspace,dependencies,models,undoRedo,warnings,resources,edits,values,save,close,disk};
}
test('a workspace switch during preparation does not edit the original models',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();let release,entered;
 const unbind=bindWorkspaceBoundary({onWorkspaceChanged:changed.event});t.after(()=>{unbind();changed.dispose();});
 const pending=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),original=h.dependencies.minimalEdits;
 h.dependencies.minimalEdits=async(...args)=>{entered();await pending;return original(...args);};
 h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();
 const operation=applyTextTransaction(h.workspace,h.edits(),h.dependencies);await started;changed.fire();changed.fire();release();
 await assert.rejects(operation,/workspace changed/i);assert.deepEqual(h.values(),['twice one','twice two']);
});
test('a workspace switch during commit rolls back every original model and history',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();
 const unbind=bindWorkspaceBoundary({onWorkspaceChanged:changed.event});t.after(()=>{unbind();changed.dispose();});h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();
 const model=h.models.get(h.resources[0].toString()),apply=model.applyEdits;let calls=0;
 h.dependencies.rollbackEdits=(target,edits)=>TextModel.prototype.applyEdits.call(target,edits);
 model.applyEdits=function(...args){const result=apply.apply(this,args);if(++calls===1)changed.fire();return result;};
 try{await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),/workspace changed/i);}
 finally{model.applyEdits=apply;}
 assert.deepEqual(h.values(),['twice one','twice two']);for(const resource of h.resources)assert.equal(h.undoRedo.getElements(resource).past.length,0);
});
test('a workspace switch while installing history rolls back the whole edit',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();
 const unbind=bindWorkspaceBoundary({onWorkspaceChanged:changed.event});t.after(()=>{unbind();changed.dispose();});h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();
 const push=h.undoRedo.pushElement;h.undoRedo.pushElement=function(...args){const result=push.apply(this,args);changed.fire();return result;};
 h.dependencies.rollbackEdits=(target,edits)=>TextModel.prototype.applyEdits.call(target,edits);
 await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),/workspace changed/i);
 assert.deepEqual(h.values(),['twice one','twice two']);for(const resource of h.resources)assert.equal(h.undoRedo.getElements(resource).past.length,0);
});
test('workspace switching while undo acquires models preserves the original edit and history',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();
 const unbind=bindWorkspaceBoundary({onWorkspaceChanged:changed.event});t.after(()=>{unbind();changed.dispose();});
 h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();h.dependencies.captureWorkspaceCurrent=captureWorkspaceBoundary;
 await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const original=h.values(),history=h.resources.map(uri=>h.undoRedo.getElements(uri));
 let release,entered;const pending=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),get=h.workspace.textModelService.createModelReference;
 h.workspace.textModelService.createModelReference=async uri=>{entered();await pending;return get(uri);};
 const operation=h.undoRedo.undo(h.resources[0]);await started;changed.fire();changed.fire();release();await operation;
 assert.deepEqual(h.values(),original);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);assert.match(h.warnings.at(-1),/workspace changed/i);
});
test('undo requires the original project after a workspace switch and permits verified return',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary,captureWorkspaceIdentity}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();
 let root='file:///owned';const service={onWorkspaceChanged:changed.event,tryGetRoots:()=>[{resource:{toString:()=>root}}],get workspace(){return {resource:{toString:()=>root}};}};
 let projectId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';const context={getContext:async()=>({mode:'local',platform:'darwin',workspace:'/owned',projectId,workspaceUri:'file:///owned'})};
 const unbind=bindWorkspaceBoundary(service,context);t.after(()=>{unbind();changed.dispose();});h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();h.dependencies.captureWorkspaceCurrent=captureWorkspaceBoundary;h.dependencies.resolveWorkspaceIdentity=captureWorkspaceIdentity;
 await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const edited=h.values(),history=h.resources.map(uri=>h.undoRedo.getElements(uri));
 root='file:///another';changed.fire();await h.undoRedo.undo(h.resources[0]);
 assert.deepEqual(h.values(),edited);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);assert.match(h.warnings.at(-1),/workspace changed/i);
 root='file:///owned';projectId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';changed.fire();await h.undoRedo.undo(h.resources[0]);
 assert.deepEqual(h.values(),edited);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);assert.match(h.warnings.at(-1),/workspace changed/i);
 projectId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['twice one','twice two']);
});
test('an unavailable project identity does not authorize a workspace edit',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary,captureWorkspaceIdentity}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();
 const service={onWorkspaceChanged:changed.event,tryGetRoots:()=>[{resource:{toString:()=>'file:///owned'}}],workspace:{resource:{toString:()=>'file:///owned'}}};
 const unbind=bindWorkspaceBoundary(service,{getContext:async()=>undefined});t.after(()=>{unbind();changed.dispose();});
 h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();h.dependencies.captureWorkspaceCurrent=captureWorkspaceBoundary;h.dependencies.resolveWorkspaceIdentity=captureWorkspaceIdentity;
 await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),/identity is unavailable/i);assert.deepEqual(h.values(),['twice one','twice two']);
});
test('a hosted workspace switch cannot be inferred safe merely from the same path',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary,captureWorkspaceIdentity}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();
 const service={onWorkspaceChanged:changed.event,tryGetRoots:()=>[{resource:{toString:()=>'file:///owned'}}],workspace:{resource:{toString:()=>'file:///owned'}}};
 const unbind=bindWorkspaceBoundary(service,{getContext:async()=>({mode:'hosted',instanceId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'})});t.after(()=>{unbind();changed.dispose();});
 h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();h.dependencies.captureWorkspaceCurrent=captureWorkspaceBoundary;h.dependencies.resolveWorkspaceIdentity=captureWorkspaceIdentity;
 await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const edited=h.values();changed.fire();changed.fire();await h.undoRedo.undo(h.resources[0]);
 assert.deepEqual(h.values(),edited);assert.match(h.warnings.at(-1),/workspace changed/i);
});
for (const [originalMode, nextMode] of [['hosted','core'],['core','hosted']]) test(`undo preserves edits when workspace mode changes from ${originalMode} to ${nextMode}`,async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary,captureWorkspaceIdentity}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();
 const service={onWorkspaceChanged:changed.event,tryGetRoots:()=>[{resource:{toString:()=>'file:///owned'}}],workspace:{resource:{toString:()=>'file:///owned'}}};
 let mode=originalMode;const unbind=bindWorkspaceBoundary(service,{getContext:async()=>({mode,instanceId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'})});t.after(()=>{unbind();changed.dispose();});
 h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();h.dependencies.captureWorkspaceCurrent=captureWorkspaceBoundary;h.dependencies.resolveWorkspaceIdentity=captureWorkspaceIdentity;
 await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const edited=h.values(),history=h.resources.map(uri=>h.undoRedo.getElements(uri));
 mode=nextMode;await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),edited);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);assert.match(h.warnings.at(-1),/workspace changed/i);
 mode=originalMode;await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['twice one','twice two']);
});
test('hosted workspace history rejects a replacement backend and an old backend without identity',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary,captureWorkspaceIdentity}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),{createLocalProjectApi}=require('../../ynx-workbench/lib/local-project-context'),changed=new Emitter();
 const service={onWorkspaceChanged:changed.event,tryGetRoots:()=>[{resource:{toString:()=>'file:///owned'}}],workspace:{resource:{toString:()=>'file:///owned'}}};
 const makeApi=()=>createLocalProjectApi({get(){}},class TerminalProcess{},{YNX_WORKSPACE_MODE:'hosted'},'darwin');let current=makeApi();const original=current;
 const unbind=bindWorkspaceBoundary(service,{getContext:()=>current.getContext()});t.after(()=>{unbind();changed.dispose();});h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();h.dependencies.captureWorkspaceCurrent=captureWorkspaceBoundary;h.dependencies.resolveWorkspaceIdentity=captureWorkspaceIdentity;
 await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const edited=h.values(),history=h.resources.map(uri=>h.undoRedo.getElements(uri));
 current=makeApi();await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),edited);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);assert.match(h.warnings.at(-1),/workspace changed/i);
 current={getContext:()=>({mode:'hosted'})};await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),edited);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);assert.match(h.warnings.at(-1),/identity is unavailable/i);
 current=original;await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['twice one','twice two']);
});
test('an old hosted backend cannot authorize a new cross-file transaction without identity',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary,captureWorkspaceIdentity}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();
 const service={onWorkspaceChanged:changed.event,tryGetRoots:()=>[{resource:{toString:()=>'file:///owned'}}],workspace:{resource:{toString:()=>'file:///owned'}}};
 const unbind=bindWorkspaceBoundary(service,{getContext:async()=>({mode:'hosted'})});t.after(()=>{unbind();changed.dispose();});h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();h.dependencies.captureWorkspaceCurrent=captureWorkspaceBoundary;h.dependencies.resolveWorkspaceIdentity=captureWorkspaceIdentity;
 await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),/identity is unavailable/i);assert.deepEqual(h.values(),['twice one','twice two']);for(const uri of h.resources)assert.equal(h.undoRedo.getElements(uri).past.length,0);
});
test('Theia RPC carries backend identity into workspace history across backend replacement',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary,captureWorkspaceIdentity}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),{createLocalProjectApi}=require('../../ynx-workbench/lib/local-project-context'),changed=new Emitter();
 const {BasicChannel}=require('@theia/core/lib/common/message-rpc/channel'),{Uint8ArrayWriteBuffer,Uint8ArrayReadBuffer}=require('@theia/core/lib/common/message-rpc/uint8-array-message-buffer'),{RpcProxyFactory,RpcConnectionHandler}=require('@theia/core/lib/common/messaging/proxy-factory');
 const connect=()=>{let client,server;const channel=peer=>new BasicChannel(()=>{const buffer=new Uint8ArrayWriteBuffer();buffer.onCommit(bytes=>queueMicrotask(()=>peer().onMessageEmitter.fire(()=>new Uint8ArrayReadBuffer(bytes))));return buffer;});client=channel(()=>server);server=channel(()=>client);const api=createLocalProjectApi({get(){}},class TerminalProcess{},{YNX_WORKSPACE_MODE:'hosted'},'darwin');new RpcConnectionHandler('/services/ynx-local-workbench-context',()=>api).onConnection(server);const factory=new RpcProxyFactory();factory.listen(client);t.after(()=>{client.close();server.close();});return factory.createProxy();};
 let proxy=connect();const original=proxy,first=await original.getContext(),second=await original.getContext();assert.equal(first.instanceId,second.instanceId);
 const service={onWorkspaceChanged:changed.event,tryGetRoots:()=>[{resource:{toString:()=>'file:///owned'}}],workspace:{resource:{toString:()=>'file:///owned'}}};const unbind=bindWorkspaceBoundary(service,{getContext:()=>proxy.getContext()});t.after(()=>{unbind();changed.dispose();});
 h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();h.dependencies.captureWorkspaceCurrent=captureWorkspaceBoundary;h.dependencies.resolveWorkspaceIdentity=captureWorkspaceIdentity;
 await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const edited=h.values(),history=h.resources.map(uri=>h.undoRedo.getElements(uri));proxy=connect();assert.notEqual((await proxy.getContext()).instanceId,first.instanceId);
 await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),edited);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);assert.match(h.warnings.at(-1),/workspace changed/i);
 proxy=original;await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['twice one','twice two']);
});
for (const phase of ['edit preparation','undo acquisition']) test(`a backend replacement during ${phase} preserves all edits and history`,async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary,captureWorkspaceIdentity}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();
 const service={onWorkspaceChanged:changed.event,tryGetRoots:()=>[{resource:{toString:()=>'file:///owned'}}],workspace:{resource:{toString:()=>'file:///owned'}}};let instanceId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 const unbind=bindWorkspaceBoundary(service,{getContext:async()=>({mode:'hosted',instanceId})});t.after(()=>{unbind();changed.dispose();});h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();h.dependencies.captureWorkspaceCurrent=captureWorkspaceBoundary;h.dependencies.resolveWorkspaceIdentity=captureWorkspaceIdentity;
 if(phase==='edit preparation'){
  const minimal=h.dependencies.minimalEdits;h.dependencies.minimalEdits=async(...args)=>{instanceId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';return minimal(...args);};
  await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),/workspace changed/i);assert.deepEqual(h.values(),['twice one','twice two']);for(const uri of h.resources)assert.equal(h.undoRedo.getElements(uri).past.length,0);
 }else{
  await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const edited=h.values(),history=h.resources.map(uri=>h.undoRedo.getElements(uri)),get=h.workspace.textModelService.createModelReference;
  h.workspace.textModelService.createModelReference=async uri=>{const ref=await get(uri);instanceId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';return ref;};
  await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),edited);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);assert.match(h.warnings.at(-1),/workspace changed/i);
 }
});
test('a late original project reply cannot authorize undo across a workspace switch',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary,captureWorkspaceIdentity}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();
 const original={mode:'local',platform:'darwin',workspace:'/owned',projectId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',workspaceUri:'file:///owned'};
 const service={onWorkspaceChanged:changed.event,tryGetRoots:()=>[{resource:{toString:()=>'file:///owned'}}],workspace:{resource:{toString:()=>'file:///owned'}}};
 const context={getContext:async()=>original},unbind=bindWorkspaceBoundary(service,context);t.after(()=>{unbind();changed.dispose();});
 h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();h.dependencies.captureWorkspaceCurrent=captureWorkspaceBoundary;h.dependencies.resolveWorkspaceIdentity=captureWorkspaceIdentity;
 await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const edited=h.values(),history=h.resources.map(uri=>h.undoRedo.getElements(uri));let release,entered;
 const ready=new Promise(resolve=>entered=resolve);context.getContext=()=>{entered();return new Promise(resolve=>release=resolve);};
 const operation=h.undoRedo.undo(h.resources[0]);await ready;changed.fire();changed.fire();release(original);await operation;
 assert.deepEqual(h.values(),edited);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);assert.match(h.warnings.at(-1),/workspace changed/i);
 context.getContext=async()=>original;await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['twice one','twice two']);
});
test('workspace switching while redo acquires models preserves history and allows a later retry',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();
 const unbind=bindWorkspaceBoundary({onWorkspaceChanged:changed.event});t.after(()=>{unbind();changed.dispose();});
 h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();h.dependencies.captureWorkspaceCurrent=captureWorkspaceBoundary;
 await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const edited=h.values();await h.undoRedo.undo(h.resources[0]);
 const original=h.values(),history=h.resources.map(uri=>h.undoRedo.getElements(uri));let release,entered;
 const pending=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),get=h.workspace.textModelService.createModelReference;
 h.workspace.textModelService.createModelReference=async uri=>{entered();await pending;return get(uri);};
 const operation=h.undoRedo.redo(h.resources[0]);await started;changed.fire();changed.fire();release();await operation;
 assert.deepEqual(h.values(),original);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);assert.match(h.warnings.at(-1),/workspace changed/i);
 h.workspace.textModelService.createModelReference=get;await h.undoRedo.redo(h.resources[0]);assert.deepEqual(h.values(),edited);
});
test('workspace switching during native undo preparation preserves models and history',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();
 const unbind=bindWorkspaceBoundary({onWorkspaceChanged:changed.event});t.after(()=>{unbind();changed.dispose();});
 h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();h.dependencies.captureWorkspaceCurrent=captureWorkspaceBoundary;
 await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const original=h.values(),history=h.resources.map(uri=>h.undoRedo.getElements(uri));
 let release,entered;const pending=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),prepare=h.undoRedo._invokeWorkspacePrepare;
 h.undoRedo._invokeWorkspacePrepare=async function(...args){entered();await pending;return prepare.apply(this,args);};
 const operation=h.undoRedo.undo(h.resources[0]);await started;changed.fire();release();await operation;
 assert.deepEqual(h.values(),original);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);assert.match(h.warnings.at(-1),/workspace changed/i);
});
test('workspace switching while hydrating undo releases all original model references',async t=>{
 const h=fixture(t,['twice one','twice two']),{Emitter}=require('@theia/core/lib/common/event'),{bindWorkspaceBoundary,captureWorkspaceBoundary}=require('../../ynx-workbench/lib/workspace-text-edit-adapter.js'),changed=new Emitter();
 const unbind=bindWorkspaceBoundary({onWorkspaceChanged:changed.event});t.after(()=>{unbind();changed.dispose();});
 h.dependencies.assertWorkspaceCurrent=captureWorkspaceBoundary();h.dependencies.captureWorkspaceCurrent=captureWorkspaceBoundary;
 await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const original=h.values();let release,entered,calls=0,disposed=0;
 const pending=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),get=h.workspace.textModelService.createModelReference;
 h.workspace.textModelService.createModelReference=async uri=>{const ref=await get(uri),wrapped={object:ref.object,dispose(){disposed++;ref.dispose();}};if(++calls===2){entered();await pending;}return wrapped;};
 const operation=h.undoRedo.undo(h.resources[0]);await started;changed.fire();release();await operation;
 assert.deepEqual(h.values(),original);assert.equal(calls,2);assert.equal(disposed,2);assert.match(h.warnings.at(-1),/workspace changed/i);
});
test('real Monaco revalidates regex context and zero-width matches at their original ranges',t=>{
 const {matchesCurrentSearch}=require('../../ynx-workbench/lib/search-replace-transaction'),h=fixture(t,['ab','cb','old','new','cat ','catapult','   ']);
 const document=index=>({textEditorModel:h.models.get(h.resources[index].toString())});
 const range=(start,end)=>({startLineNumber:1,startColumn:start,endLineNumber:1,endColumn:end});
 assert.equal(matchesCurrentSearch(document(0),range(2,3),'(?<=a)b',{useRegExp:true},''),true);
 assert.equal(matchesCurrentSearch(document(1),range(2,3),'(?<=a)b',{useRegExp:true},''),false);
 assert.equal(matchesCurrentSearch(document(2),range(1,1),'(?=old)',{useRegExp:true},''),true);
 assert.equal(matchesCurrentSearch(document(3),range(1,1),'(?=old)',{useRegExp:true},''),false);
 assert.equal(matchesCurrentSearch(document(4),range(1,4),'cat',{matchWholeWord:true},' '),true);
 assert.equal(matchesCurrentSearch(document(5),range(1,4),'cat',{matchWholeWord:true},' '),false);
 assert.equal(matchesCurrentSearch(document(6),range(1,4),'\\s+',{useRegExp:true},''),true);
});
test('regex replacement uses Monaco capture, escape and context rules on the current model',t=>{
 const {buildRegexReplacement}=require('../../ynx-workbench/lib/search-replace-transaction'),h=fixture(t,['a foo42','b foo42']);
 const doc=index=>({textEditorModel:h.models.get(h.resources[index].toString())}),range=new Range(1,3,1,8),options={useRegExp:true};
 assert.equal(buildRegexReplacement(doc(0),range,'(?<=a )(foo)(\\d+)',options,'$2-\\u$1-$$-$&',parseReplaceString,''),'42-Foo-$-foo42');
 assert.throws(()=>buildRegexReplacement(doc(1),range,'(?<=a )(foo)(\\d+)',options,'$1',parseReplaceString,''),/match changed/i);
 assert.throws(()=>buildRegexReplacement(doc(0),new Range(1,3,1,7),'(?<=a )(foo)(\\d+)',options,'$1',parseReplaceString,''),/match changed/i);
});
test('open-editor search records actual regex match lengths and multiline ranges from real Monaco',async t=>{
 await import('./python-terminal-test-fixture.mjs');require('reflect-metadata');
 const {SearchInWorkspaceResultTreeWidget}=require('@theia/search-in-workspace/lib/browser/search-in-workspace-result-tree-widget');
 const {findEditorMatches}=require('../../ynx-workbench/lib/search-replace-transaction'),h=fixture(t,['aa bbb\nnext']),model=h.models.get(h.resources[0].toString());
 const document={textEditorModel:model,getLineContent:line=>model.getLineContent(line),findMatches:options=>model.findMatches(options.searchString,false,options.isRegex,options.matchCase,null,true).map(match=>({matches:match.matches,range:{start:{line:match.range.startLineNumber,character:match.range.startColumn},end:{line:match.range.endLineNumber,character:match.range.endColumn}}}))};
 const widget={editor:{document}},options={useRegExp:true,matchCase:true};
 const original=SearchInWorkspaceResultTreeWidget.prototype.findMatches.call({},'b+',widget,options);assert.equal(original[0].length,2);
 const variable=findEditorMatches(document,'b+',options);assert.equal(variable[0].length,3);assert.equal(variable[0].lineText,'aa bbb');
 const zero=findEditorMatches(document,'(?=bbb)',options);assert.equal(zero[0].length,0);assert.equal(zero[0].character,4);
 const multiline=findEditorMatches(document,'bbb\nnext',options);assert.equal(multiline[0].length,8);assert.equal(multiline[0].lineText,'aa bbb\nnext');
});
test('open-editor regex captures drive the real replacement and undo path with variable match lengths',async t=>{
 const {findEditorMatches,replaceBatch,matchesCurrentSearch,buildRegexReplacement}=require('../../ynx-workbench/lib/search-replace-transaction'),h=fixture(t,['b bb','bbb bbbb']),errors=[];
 const documents=new Map(h.resources.map(uri=>{const model=h.models.get(uri.toString());return[uri.toString(),{textEditorModel:model,dirty:false,getLineContent:line=>model.getLineContent(line),findMatches:options=>model.findMatches(options.searchString,false,options.isRegex,options.matchCase,null,true).map(match=>({range:{start:{line:match.range.startLineNumber,character:match.range.startColumn},end:{line:match.range.endLineNumber,character:match.range.endColumn}}}))}];}));
 const options={useRegExp:true,matchCase:true},root={folderUri:'project',children:[]};
 for(const uri of h.resources){const file={parent:root,children:[]};for(const match of findEditorMatches(documents.get(uri.toString()),'(b+)',options)){const row={...match,fileUri:uri.toString(),parent:file};file.children.push(row);}root.children.push(file);}
 const widget={resultTree:new Map([[root.folderUri,root]]),searchTerm:'(b+)',searchOptions:options,_replaceTerm:'[$1]',confirmReplaceAll:async()=>true,findEndCharacterPosition:row=>({line:row.line-1,character:row.character-1+row.length}),ynxSearchWorkspace:{textModelService:{async createModelReference(uri){return{object:documents.get(uri.toString()),dispose(){}};}},async applyBulkEdit(edits){await applyTextTransaction(h.workspace,edits,h.dependencies);return{isApplied:true};},async saveAll(){}},ynxSearchMessages:{error:message=>errors.push(message)},removeNode(){}};
 const dependencies={isFile:node=>Array.isArray(node.children),isLine:node=>!!node.fileUri,uri:value=>URI.parse(value),range:(row,end)=>new Range(row.line,row.character,end.line+1,end.character+1),edit:(target,text,version)=>({resource:URI.parse(target.resource),textEdit:{range:target.range,text},versionId:version}),findCurrentMatch:(document,range,query,opts)=>matchesCurrentSearch(document,range,query,opts,''),expandReplacement:(document,range,query,opts,replacement)=>buildRegexReplacement(document,range,query,opts,replacement,parseReplaceString,'')};
 await replaceBatch(widget,undefined,dependencies);assert.deepEqual(errors,[]);assert.deepEqual(h.values(),['[b] [bb]','[bbb] [bbbb]']);await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['b bb','bbb bbbb']);
});
test('search replacement preview uses the same literal and regex matches as the actual Monaco document',async t=>{
 const {createReplacementPreview,findEditorMatches,matchesCurrentSearch,buildRegexReplacement}=require('../../ynx-workbench/lib/search-replace-transaction'),h=fixture(t,['a.b axb bbb bb']),uri=h.resources[0],model=h.models.get(uri.toString());
 const document={textEditorModel:model,getLineContent:line=>model.getLineContent(line),findMatches:options=>model.findMatches(options.searchString,false,options.isRegex,options.matchCase,null,true).map(match=>({range:{start:{line:match.range.startLineNumber,character:match.range.startColumn},end:{line:match.range.endLineNumber,character:match.range.endColumn}}}))};
 const root={folderUri:'project',children:[]},file={fileUri:uri.toString(),parent:root,children:[]};root.children.push(file);
 const widget={resultTree:new Map([[root.folderUri,root]]),searchOptions:{useRegExp:false,matchCase:true},searchTerm:'a.b',_replaceTerm:'X',findEndCharacterPosition:row=>({line:row.line-1,character:row.character-1+row.length}),ynxSearchWorkspace:{textModelService:{async createModelReference(){return{object:document,dispose(){}};}}}};
 const dependencies={isFile:node=>node===file,isLine:node=>!!node.line,uri:value=>URI.parse(value),range:(row,end)=>new Range(row.line,row.character,end.line+1,end.character+1),findCurrentMatch:(doc,range,query,opts)=>matchesCurrentSearch(doc,range,query,opts,''),expandReplacement:(doc,range,query,opts,replacement)=>buildRegexReplacement(doc,range,query,opts,replacement,parseReplaceString,''),asPreview:(_resource,text)=>text};
 const populate=()=>{file.children=findEditorMatches(document,widget.searchTerm,widget.searchOptions).map(match=>({...match,fileUri:file.fileUri,parent:file}));};
 populate();assert.equal(await createReplacementPreview(widget,file,dependencies),'X axb bbb bb');assert.deepEqual(h.values(),['a.b axb bbb bb']);
 widget.searchTerm='(b+)';widget.searchOptions={useRegExp:true,matchCase:true};widget._replaceTerm='[$1]';populate();assert.equal(await createReplacementPreview(widget,file,dependencies),'a.[b] ax[b] [bbb] [bb]');assert.deepEqual(h.values(),['a.b axb bbb bb']);
});
test('replacement preview preserves the actual Monaco CRLF insertion behavior',async t=>{
 const {createReplacementPreview,replaceBatch}=require('../../ynx-workbench/lib/search-replace-transaction'),h=fixture(t,['one\r\ntwo']),uri=h.resources[0],model=h.models.get(uri.toString()),document={textEditorModel:model,dirty:false};
 const row={fileUri:uri.toString(),line:1,character:1,length:3,lineText:'one'},root={folderUri:'project',children:[]},file={fileUri:uri.toString(),parent:root,children:[row]};row.parent=file;root.children.push(file);const errors=[];
 const widget={resultTree:new Map([[root.folderUri,root]]),searchTerm:'one',searchOptions:{useRegExp:false,matchCase:true},_replaceTerm:'x\ny',confirmReplaceAll:async()=>true,findEndCharacterPosition:()=>({line:0,character:3}),ynxSearchWorkspace:{textModelService:{async createModelReference(){return{object:document,dispose(){}};}},async applyBulkEdit(edits){await applyTextTransaction(h.workspace,edits,h.dependencies);return{isApplied:true};},async saveAll(){}},ynxSearchMessages:{error:message=>errors.push(message)},removeNode(){}};
 const dependencies={isFile:node=>node===file,isLine:node=>node===row,uri:value=>URI.parse(value),range:(match,end)=>new Range(match.line,match.character,end.line+1,end.character+1),edit:(target,text,version)=>({resource:URI.parse(target.resource),textEdit:{range:target.range,text},versionId:version}),asPreview:(_resource,text)=>text};
 const preview=await createReplacementPreview(widget,file,dependencies);await replaceBatch(widget,undefined,dependencies);assert.deepEqual(errors,[]);assert.equal(preview,h.values()[0]);assert.equal(preview,'x\r\ny\r\ntwo');
});
test('multi-file replacement refuses stale regex context in real Monaco models',async t=>{
 const {replaceBatch,matchesCurrentSearch}=require('../../ynx-workbench/lib/search-replace-transaction'),h=fixture(t,['ab','cb']);let applies=0;const errors=[];
 const rows=h.resources.map(uri=>({fileUri:uri.toString(),line:1,character:2,length:1,lineText:'ab'}));
 const workspace={textModelService:{async createModelReference(uri){return {object:{textEditorModel:h.models.get(uri.toString()),dirty:false},dispose(){}};}},async applyBulkEdit(){applies++;return {isApplied:true};},async saveAll(){assert.fail('stale search must not save');}};
 const root={folderUri:'project',children:[]};for(const row of rows){const file={parent:root,children:[row]};row.parent=file;root.children.push(file);}
 const widget={resultTree:new Map([[root.folderUri,root]]),searchTerm:'(?<=a)b',searchOptions:{useRegExp:true},_replaceTerm:'X',confirmReplaceAll:async()=>true,findEndCharacterPosition:()=>({line:0,character:2}),ynxSearchWorkspace:workspace,ynxSearchMessages:{error:message=>errors.push(message)}};
 const dependencies={isFile:()=>false,isLine:row=>!!row.fileUri,uri:value=>URI.parse(value),range:()=>new Range(1,2,1,3),edit:()=>({}),findCurrentMatch:(document,range,query,options)=>matchesCurrentSearch(document,range,query,options,'')};
 await replaceBatch(widget,undefined,dependencies);assert.equal(applies,0);assert.match(errors[0],/match changed/i);assert.deepEqual(h.values(),['ab','cb']);
});
test('multi-file replacement handles trimmed multiline previews and mixed line endings in real models',async t=>{
 const {replaceBatch,matchesCurrentSearch,resolveMultilineMatch}=require('../../ynx-workbench/lib/search-replace-transaction'),h=fixture(t,['prefix A\r\nB\r\nsuffix','prefix A\nB\nsuffix']),errors=[];
 const rows=h.resources.map((uri,index)=>({fileUri:uri.toString(),line:1,character:8,length:index===0?6:4,lineText:index===0?'prefix A\r\nB':'prefix A\nB'}));
 const documents=new Map(h.resources.map(uri=>[uri.toString(),{textEditorModel:h.models.get(uri.toString()),dirty:false}]));
 const workspace={textModelService:{async createModelReference(uri){return {object:documents.get(uri.toString()),dispose(){}};}},async applyBulkEdit(edits){await applyTextTransaction(h.workspace,edits,h.dependencies);return {isApplied:true};},async saveAll(){}};
 const root={folderUri:'project',children:[]};for(const row of rows){const file={parent:root,children:[row]};row.parent=file;root.children.push(file);}
 const widget={resultTree:new Map([[root.folderUri,root]]),searchTerm:'A\nB\n',searchOptions:{useRegExp:false,multiline:true},_replaceTerm:'X',confirmReplaceAll:async()=>true,findEndCharacterPosition:row=>({line:1,character:row.length-2}),ynxSearchWorkspace:workspace,ynxSearchMessages:{error:message=>errors.push(message)},removeNode(){}};
 const dependencies={isFile:()=>false,isLine:row=>!!row.fileUri,uri:value=>URI.parse(value),range:(row,end)=>new Range(row.line,row.character,end.line+1,end.character+1),edit:(target,text,version)=>({resource:URI.parse(target.resource),textEdit:{range:target.range,text},versionId:version}),findCurrentMatch:(document,range,query,options)=>matchesCurrentSearch(document,range,query,options,''),resolveMultilineMatch:(document,row,query,options)=>resolveMultilineMatch(document,row,query,options,'')};
 await replaceBatch(widget,undefined,dependencies);assert.deepEqual(errors,[]);assert.deepEqual(h.values(),['prefix Xsuffix','prefix Xsuffix']);
 await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['prefix A\r\nB\r\nsuffix','prefix A\nB\nsuffix']);
});
test('multiline match resolution refuses changed previews, positions, lengths and regex context',t=>{
 const {resolveMultilineMatch}=require('../../ynx-workbench/lib/search-replace-transaction'),h=fixture(t,['before A\nB\nafter','before C\nB\nafter','before A\nB\tafter','before A\nBcafter']);
 const document=index=>({textEditorModel:h.models.get(h.resources[index].toString())});
 const row={line:1,character:8,length:4,lineText:'before A\nB'},options={multiline:true,useRegExp:false};
 const resolve=(doc,match=row,query='A\nB\n',opts=options)=>resolveMultilineMatch(doc,match,query,opts,'');
 assert.deepEqual(resolve(document(0)),new Range(1,8,3,1));
 assert.equal(resolve(document(1)),undefined);
 assert.equal(resolve(document(0),{...row,lineText:'before Z\nB'}),undefined);
 assert.equal(resolve(document(0),{...row,length:3}),undefined);
 assert.equal(resolve(document(0),{...row,character:7}),undefined);
 assert.deepEqual(resolve(document(0),row,'(?<=before )A\nB\n',{multiline:true,useRegExp:true}),new Range(1,8,3,1));
 assert.equal(resolve(document(0),row,'(?<=other )A\nB\n',{multiline:true,useRegExp:true}),undefined);
 assert.equal(resolve(document(2),row,'(?<=before )A\nB(?:\n|\t)',{multiline:true,useRegExp:true}),undefined);
 assert.equal(resolve(document(3),row,'(?<=before )A\nBc',{multiline:true,useRegExp:true}),undefined);
 assert.deepEqual(resolve(document(3),row,'(?<=before )A\nBc',{multiline:true,useRegExp:true,matchCase:true}),new Range(1,8,2,3));
});
test('replace all handles a single real Monaco file with a trimmed multiline preview',async t=>{
 const {replaceBatch,resolveMultilineMatch}=require('../../ynx-workbench/lib/search-replace-transaction'),h=fixture(t,['prefix A\nB\nsuffix']),uri=h.resources[0],errors=[];
 const row={fileUri:uri.toString(),line:1,character:8,length:4,lineText:'prefix A\nB'},root={folderUri:'project',children:[]},file={parent:root,children:[row]};row.parent=file;root.children.push(file);
 const document={textEditorModel:h.models.get(uri.toString()),dirty:false};
 const widget={resultTree:new Map([[root.folderUri,root]]),searchTerm:'A\nB\n',searchOptions:{useRegExp:false,multiline:true},_replaceTerm:'X',confirmReplaceAll:async()=>true,ynxSearchWorkspace:{textModelService:{async createModelReference(){return {object:document,dispose(){}};}},async applyBulkEdit(edits){await applyTextTransaction(h.workspace,edits,h.dependencies);return {isApplied:true};},async saveAll(){}},ynxSearchMessages:{error:message=>errors.push(message)},removeNode(){}};
 const dependencies={isFile:()=>false,isLine:node=>!!node.fileUri,uri:value=>URI.parse(value),edit:(target,text,version)=>({resource:URI.parse(target.resource),textEdit:{range:target.range,text},versionId:version}),resolveMultilineMatch:(doc,match,query,options)=>resolveMultilineMatch(doc,match,query,options,'')};
 await replaceBatch(widget,undefined,dependencies);assert.deepEqual(errors,[]);assert.deepEqual(h.values(),['prefix Xsuffix']);await h.undoRedo.undo(uri);assert.deepEqual(h.values(),['prefix A\nB\nsuffix']);
});
test('file action replaces a trimmed multiline match in the opened real Monaco model',async t=>{
 const {replaceBatch,resolveMultilineMatch}=require('../../ynx-workbench/lib/search-replace-transaction'),h=fixture(t,['prefix A\nB\nsuffix']),uri=h.resources[0],errors=[];
 const row={fileUri:uri.toString(),line:1,character:8,length:4,lineText:'prefix A\nB'},root={folderUri:'project',children:[]},file={parent:root,children:[row]};row.parent=file;root.children.push(file);
 const document={textEditorModel:h.models.get(uri.toString()),dirty:false};let opened;
 const widget={resultTree:new Map([[root.folderUri,root]]),searchTerm:'A\nB\n',searchOptions:{useRegExp:false,multiline:true},_replaceTerm:'X',async doOpen(value){opened=value;return{editor:{document}};},ynxSearchWorkspace:{textModelService:{async createModelReference(){return{object:document,dispose(){}};}},async applyBulkEdit(edits){await applyTextTransaction(h.workspace,edits,h.dependencies);return{isApplied:true};},async saveAll(){}},ynxSearchMessages:{error:message=>errors.push(message)},removeNode(){}};
 const dependencies={isFile:node=>node===file,isLine:node=>node===row,uri:value=>URI.parse(value),edit:(target,text,version)=>({resource:URI.parse(target.resource),textEdit:{range:target.range,text},versionId:version}),resolveMultilineMatch:(doc,match,query,options)=>resolveMultilineMatch(doc,match,query,options,'')};
 await replaceBatch(widget,file,dependencies);assert.equal(opened,row);assert.deepEqual(errors,[]);assert.deepEqual(h.values(),['prefix Xsuffix']);await h.undoRedo.undo(uri);assert.deepEqual(h.values(),['prefix A\nB\nsuffix']);
});
test('single result replacement recomputes later matches in the real edited Monaco model',async t=>{
 const {replaceBatch}=require('../../ynx-workbench/lib/search-replace-transaction'),h=fixture(t,['old old']),uri=h.resources[0],model=h.models.get(uri.toString()),errors=[];
 const row={fileUri:uri.toString(),line:1,character:1,length:3,lineText:'old old'},root={folderUri:'project',children:[]},file={parent:root,children:[row]};row.parent=file;root.children.push(file);
 const document={textEditorModel:model,dirty:false},editor={editor:{document}};let matches;
 const widget={resultTree:new Map([[root.folderUri,root]]),searchTerm:'old',searchOptions:{useRegExp:false,matchCase:true},_replaceTerm:'longer',async doOpen(){return editor;},searchActiveEditor(active,query){assert.equal(active,editor);matches=model.findMatches(query,false,false,true,null,false).map(match=>match.range.startColumn);},findEndCharacterPosition:()=>({line:0,character:3}),ynxSearchWorkspace:{textModelService:{async createModelReference(){return{object:document,dispose(){}};}},async applyBulkEdit(edits){await applyTextTransaction(h.workspace,edits,h.dependencies);return{isApplied:true};},async saveAll(){}},ynxSearchMessages:{error:message=>errors.push(message)}};
 const dependencies={isFile:node=>node===file,isLine:node=>node===row,uri:value=>URI.parse(value),range:(match,end)=>new Range(match.line,match.character,end.line+1,end.character+1),edit:(target,text,version)=>({resource:URI.parse(target.resource),textEdit:{range:target.range,text},versionId:version})};
 await replaceBatch(widget,row,dependencies);assert.deepEqual(errors,[]);assert.deepEqual(h.values(),['longer old']);assert.deepEqual(matches,[8]);await h.undoRedo.undo(uri);assert.deepEqual(h.values(),['old old']);
});
test('multi-selected results in real Monaco files replace and undo as one workspace operation',async t=>{
 const {replaceBatch}=require('../../ynx-workbench/lib/search-replace-transaction'),h=fixture(t,['old old','old old']),errors=[];
 const documents=new Map(h.resources.map(uri=>[uri.toString(),{textEditorModel:h.models.get(uri.toString()),dirty:false}])),root={folderUri:'project',children:[]},rows=[];
 for(const uri of h.resources){const file={parent:root,children:[]},row={fileUri:uri.toString(),line:1,character:1,length:3,lineText:'old old',parent:file};file.children.push(row);root.children.push(file);rows.push(row);}
 let refresh=0;const widget={resultTree:new Map([[root.folderUri,root]]),searchTerm:'old',searchOptions:{useRegExp:false},_replaceTerm:'new',confirmReplaceAll:async()=>true,findEndCharacterPosition:()=>({line:0,character:3}),search:async()=>refresh++,ynxSearchWorkspace:{textModelService:{async createModelReference(uri){return{object:documents.get(uri.toString()),dispose(){}};}},async applyBulkEdit(edits){await applyTextTransaction(h.workspace,edits,h.dependencies);return{isApplied:true};},async saveAll(){}},ynxSearchMessages:{error:message=>errors.push(message)}};
 const dependencies={isFile:node=>Array.isArray(node.children),isLine:node=>!!node.fileUri,uri:value=>URI.parse(value),range:(row,end)=>new Range(row.line,row.character,end.line+1,end.character+1),edit:(target,text,version)=>({resource:URI.parse(target.resource),textEdit:{range:target.range,text},versionId:version})};
 await replaceBatch(widget,rows,dependencies);assert.deepEqual(errors,[]);assert.equal(refresh,1);assert.deepEqual(h.values(),['new old','new old']);await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['old old','old old']);
});
test('real retained Monaco models and workspace undo stacks restore every text edit, EOL and UTF-16 span from any caller',async t=>{
 const h=fixture(t),before=h.values();const changes=h.edits();changes[0].textEdit.eol=0;
 assert.deepEqual(await applyTextTransaction(h.workspace,changes,h.dependencies),{totalEdits:4,totalFiles:4});
 const after=h.values();assert.match(after[0],/doubleValue\n中文🧩/);h.save();
 assert.equal(new Set(h.resources.map(uri=>h.undoRedo.getElements(uri).past.at(-1))).size,1);
 await h.models.get(h.resources[0].toString()).undo();assert.deepEqual(h.values(),before);h.save();
 await h.models.get(h.resources[3].toString()).redo();assert.deepEqual(h.values(),after);h.save();
 await h.models.get(h.resources[2].toString()).undo();assert.deepEqual(h.values(),before);assert.deepEqual(h.warnings,[]);
});
test('failed event fencing releases all previously opened Monaco model notifications',async t=>{
 const h=fixture(t),first=h.models.get(h.resources[0].toString()),second=h.models.get(h.resources[1].toString()),before=h.values(),failure=Error('decoration fence unavailable'),events=[];
 first.onDidChangeContent(()=>events.push('first'));second.onDidChangeContent(()=>events.push('second'));const original=second._onDidChangeDecorations.beginDeferredEmit;
 try{second._onDidChangeDecorations.beginDeferredEmit=()=>{throw failure;};await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),error=>error===failure);assert.deepEqual(h.values(),before);assert.ok(h.resources.every(uri=>h.undoRedo.getElements(uri).past.length===0));}
 finally{second._onDidChangeDecorations.beginDeferredEmit=original;}
 first.applyEdits([{range:new Range(1,1,1,1),text:'a'}]);second.applyEdits([{range:new Range(1,1,1,1),text:'b'}]);assert.deepEqual(events,['first','second']);
});
test('history snapshot failure releases every model notification before later editing',async t=>{
 const h=fixture(t,['twice','twice']),first=h.models.get(h.resources[0].toString()),second=h.models.get(h.resources[1].toString()),before=h.values(),failure=Error('history snapshot unavailable'),events=[];
 const begin=first._eventEmitter.beginDeferredEmit,key=h.undoRedo.getUriComparisonKey;let fenced=false;first.onDidChangeContent(()=>events.push('first'));second.onDidChangeContent(()=>events.push('second'));
 try{first._eventEmitter.beginDeferredEmit=function(){const value=begin.call(this);fenced=true;return value;};h.undoRedo.getUriComparisonKey=function(...args){if(fenced)throw failure;return key.apply(this,args);};await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),error=>error===failure);assert.deepEqual(h.values(),before);}
 finally{first._eventEmitter.beginDeferredEmit=begin;h.undoRedo.getUriComparisonKey=key;}
 first.applyEdits([{range:new Range(1,1,1,1),text:'a'}]);second.applyEdits([{range:new Range(1,1,1,1),text:'b'}]);assert.deepEqual(events,['first','second']);assert.ok(h.resources.every(uri=>h.undoRedo.getElements(uri).past.length===0));
});
test('event fencing preserves setup and release failures while releasing other models',async t=>{
 const h=fixture(t),first=h.models.get(h.resources[0].toString()),second=h.models.get(h.resources[1].toString()),before=h.values(),setup=Error('fence setup failed'),release=Error('fence release failed'),events=[];
 first.onDidChangeContent(()=>events.push('first'));second.onDidChangeContent(()=>events.push('second'));const firstEnd=first._eventEmitter.endDeferredEmit,secondBegin=second._onDidChangeDecorations.beginDeferredEmit;
 try{first._eventEmitter.endDeferredEmit=function(){firstEnd.call(this);throw release;};second._onDidChangeDecorations.beginDeferredEmit=()=>{throw setup;};await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),error=>error instanceof AggregateError && error.cause===setup && error.errors[0]===setup && error.errors[1]===release);assert.deepEqual(h.values(),before);}
 finally{first._eventEmitter.endDeferredEmit=firstEnd;second._onDidChangeDecorations.beginDeferredEmit=secondBegin;}
 first.applyEdits([{range:new Range(1,1,1,1),text:'a'}]);second.applyEdits([{range:new Range(1,1,1,1),text:'b'}]);assert.deepEqual(events,['first','second']);
});
test('a failed undo event fence preserves all workspace history and leaves notifications usable',async t=>{
 const h=fixture(t,['twice','twice']),previous=errorHandler.getUnexpectedErrorHandler();setUnexpectedErrorHandler(()=>{});t.after(()=>setUnexpectedErrorHandler(previous));await applyTextTransaction(h.workspace,h.edits(),h.dependencies);
 const first=h.models.get(h.resources[0].toString()),second=h.models.get(h.resources[1].toString()),values=h.values(),histories=h.resources.map(uri=>h.undoRedo.getElements(uri)),failure=Error('undo fence unavailable'),original=second._onDidChangeDecorations.beginDeferredEmit,events=[];
 first.onDidChangeContent(()=>events.push('first'));second.onDidChangeContent(()=>events.push('second'));
 try{second._onDidChangeDecorations.beginDeferredEmit=()=>{throw failure;};await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),values);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),histories);}
 finally{second._onDidChangeDecorations.beginDeferredEmit=original;}
 first.applyEdits([{range:new Range(1,1,1,1),text:'a'}]);second.applyEdits([{range:new Range(1,1,1,1),text:'b'}]);assert.deepEqual(events,['first','second']);
});
test('undo setup and release failures preserve history and block a later retry',async t=>{
 const h=fixture(t,['twice','twice']),previous=errorHandler.getUnexpectedErrorHandler();setUnexpectedErrorHandler(()=>{});t.after(()=>setUnexpectedErrorHandler(previous));await applyTextTransaction(h.workspace,h.edits(),h.dependencies);
 const first=h.models.get(h.resources[0].toString()),second=h.models.get(h.resources[1].toString()),values=h.values(),histories=h.resources.map(uri=>h.undoRedo.getElements(uri)),end=first._eventEmitter.endDeferredEmit,begin=second._onDidChangeDecorations.beginDeferredEmit;let failed=false;
 try{first._eventEmitter.endDeferredEmit=function(...args){const result=end.apply(this,args);failed=true;throw Error('rollback event release unknown');};second._onDidChangeDecorations.beginDeferredEmit=()=>{throw Error('undo setup unavailable');};await h.undoRedo.undo(h.resources[0]);}
 finally{first._eventEmitter.endDeferredEmit=end;second._onDidChangeDecorations.beginDeferredEmit=begin;}
 assert.equal(failed,true);assert.deepEqual(h.values(),values);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),histories);
 await h.undoRedo.undo(h.resources[1]);assert.deepEqual(h.values(),values);assert.match(String(h.warnings.at(-1)),/release.*unconfirmed/i);
});
test('redo setup and release failures preserve history and block a later retry',async t=>{
 const h=fixture(t,['twice','twice']),previous=errorHandler.getUnexpectedErrorHandler();setUnexpectedErrorHandler(()=>{});t.after(()=>setUnexpectedErrorHandler(previous));await applyTextTransaction(h.workspace,h.edits(),h.dependencies);await h.undoRedo.undo(h.resources[0]);
 const first=h.models.get(h.resources[0].toString()),second=h.models.get(h.resources[1].toString()),values=h.values(),histories=h.resources.map(uri=>h.undoRedo.getElements(uri)),end=first._eventEmitter.endDeferredEmit,begin=second._onDidChangeDecorations.beginDeferredEmit;let failed=false;
 try{first._eventEmitter.endDeferredEmit=function(...args){const result=end.apply(this,args);failed=true;throw Error('rollback event release unknown');};second._onDidChangeDecorations.beginDeferredEmit=()=>{throw Error('redo setup unavailable');};await h.undoRedo.redo(h.resources[0]);}
 finally{first._eventEmitter.endDeferredEmit=end;second._onDidChangeDecorations.beginDeferredEmit=begin;}
 assert.equal(failed,true);assert.deepEqual(h.values(),values);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),histories);
 await h.undoRedo.redo(h.resources[1]);assert.deepEqual(h.values(),values);assert.match(String(h.warnings.at(-1)),/release.*unconfirmed/i);
});
test('a failed redo event fence preserves the whole redo and can be retried',async t=>{
 const h=fixture(t,['twice','twice']),previous=errorHandler.getUnexpectedErrorHandler();setUnexpectedErrorHandler(()=>{});t.after(()=>setUnexpectedErrorHandler(previous));await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const after=h.values();await h.undoRedo.undo(h.resources[0]);
 const before=h.values(),histories=h.resources.map(uri=>h.undoRedo.getElements(uri)),second=h.models.get(h.resources[1].toString()),original=second._onDidChangeDecorations.beginDeferredEmit;
 try{second._onDidChangeDecorations.beginDeferredEmit=()=>{throw Error('redo fence unavailable');};await h.undoRedo.redo(h.resources[0]);assert.deepEqual(h.values(),before);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),histories);}
 finally{second._onDidChangeDecorations.beginDeferredEmit=original;}
 await h.undoRedo.redo(h.resources[1]);assert.deepEqual(h.values(),after);
});
test('an unconfirmed model event release preserves the applied edit and blocks replay',async t=>{
 const h=fixture(t,['twice','twice']),model=h.models.get(h.resources[0].toString()),emitter=model._eventEmitter,end=emitter.endDeferredEmit;let failed=false;
 try{emitter.endDeferredEmit=function(...args){const outer=this._deferredCnt===1,result=end.apply(this,args);if(outer&&!failed){failed=true;throw Error('model event release unknown');}return result;};assert.deepEqual(await applyTextTransaction(h.workspace,h.edits(),h.dependencies),{totalEdits:2,totalFiles:2});}
 finally{emitter.endDeferredEmit=end;}
 assert.equal(failed,true);assert.deepEqual(h.values(),['doubleValue','doubleValue']);assert.match(String(h.warnings.at(-1)),/applied.*event release.*unconfirmed/i);
 await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['doubleValue','doubleValue']);assert.match(String(h.warnings.at(-1)),/release.*unconfirmed/i);
});
test('an unconfirmed undo event release blocks redo of the workspace transaction',async t=>{
 const h=fixture(t,['twice','twice']);await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const model=h.models.get(h.resources[1].toString()),emitter=model._eventEmitter,end=emitter.endDeferredEmit;let failed=false;
 try{emitter.endDeferredEmit=function(...args){const outer=this._deferredCnt===1,result=end.apply(this,args);if(outer&&!failed){failed=true;throw Error('undo event release unknown');}return result;};await h.undoRedo.undo(h.resources[0]);}
 finally{emitter.endDeferredEmit=end;}
 assert.equal(failed,true);assert.deepEqual(h.values(),['twice','twice']);assert.match(String(h.warnings.at(-1)),/undo.*event release.*unconfirmed/i);await h.undoRedo.redo(h.resources[1]);assert.deepEqual(h.values(),['twice','twice']);
});
test('a history snapshot failure retains an unconfirmed model event release',async t=>{
 const h=fixture(t,['twice','twice']),model=h.models.get(h.resources[0].toString()),emitter=model._eventEmitter,begin=emitter.beginDeferredEmit,end=emitter.endDeferredEmit,key=h.undoRedo.getUriComparisonKey,setup=Error('snapshot unavailable'),release=Error('model release unknown');let fenced=false;
 try{emitter.beginDeferredEmit=function(){const result=begin.call(this);fenced=true;return result;};emitter.endDeferredEmit=function(...args){const result=end.apply(this,args);throw release;};h.undoRedo.getUriComparisonKey=function(...args){if(fenced)throw setup;return key.apply(this,args);};await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),error=>error instanceof AggregateError&&error.cause===setup&&error.errors.includes(release));}
 finally{emitter.beginDeferredEmit=begin;emitter.endDeferredEmit=end;h.undoRedo.getUriComparisonKey=key;}
 assert.deepEqual(h.values(),['twice','twice']);
});
test('a failed reference release drains other models and blocks replay while its outcome is unknown',async t=>{
 const h=fixture(t,['twice','twice']);await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const after=h.values(),service=h.workspace.textModelService,create=service.createModelReference,released=[];let count=0;
 try{service.createModelReference=async uri=>{const ref=await create(uri),dispose=ref.dispose,index=count++;ref.dispose=()=>{released.push(index);dispose();if(index===0)throw Error('reference release failed');};return ref;};await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['twice','twice']);assert.deepEqual(released,[0,1]);assert.match(String(h.warnings.at(-1)),/reference release failed/);}
 finally{service.createModelReference=create;}
 await h.undoRedo.redo(h.resources[1]);assert.deepEqual(h.values(),['twice','twice']);assert.notDeepEqual(h.values(),after);assert.match(String(h.warnings.at(-1)),/release.*unconfirmed/i);
});
test('failed model acquisition retains both its cause and an unconfirmed prior release',async t=>{
 const h=fixture(t,['twice','twice']);await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const before=h.values(),histories=h.resources.map(uri=>h.undoRedo.getElements(uri)),service=h.workspace.textModelService,create=service.createModelReference;let count=0,releases=0;
 try{service.createModelReference=async uri=>{if(++count===2)throw Error('second model unavailable');const ref=await create(uri),dispose=ref.dispose;ref.dispose=()=>{releases++;dispose();throw Error('first release unknown');};return ref;};await h.undoRedo.undo(h.resources[0]);assert.equal(releases,1);assert.deepEqual(h.values(),before);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),histories);assert.match(String(h.warnings.at(-1)),/preparation and reference release failed/i);}
 finally{service.createModelReference=create;}
 await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),before);assert.match(String(h.warnings.at(-1)),/release.*unconfirmed/i);
});
test('an applied workspace edit drains failed references and never reports the edit as unapplied',async t=>{
 const h=fixture(t,['twice','twice']),service=h.workspace.textModelService,create=service.createModelReference,released=[];let count=0;
 try{service.createModelReference=async uri=>{const ref=await create(uri),dispose=ref.dispose,index=count++;ref.dispose=()=>{released.push(index);dispose();if(index===0)throw Error('release unknown');};return ref;};const result=await applyTextTransaction(h.workspace,h.edits(),h.dependencies);assert.deepEqual(result,{totalEdits:2,totalFiles:2});assert.deepEqual(h.values(),['doubleValue','doubleValue']);assert.deepEqual(released,[0,1]);assert.match(String(h.warnings.at(-1)),/applied.*release.*unconfirmed/i);}
 finally{service.createModelReference=create;}
 await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['doubleValue','doubleValue']);assert.match(String(h.warnings.at(-1)),/release.*unconfirmed/i);
});
test('a failed release notification cannot turn an applied edit into a false failure',async t=>{
 const h=fixture(t,['twice','twice']),service=h.workspace.textModelService,create=service.createModelReference,released=[];let count=0;h.dependencies.warn=()=>{throw Error('notification unavailable');};
 try{service.createModelReference=async uri=>{const ref=await create(uri),dispose=ref.dispose,index=count++;ref.dispose=()=>{released.push(index);dispose();if(index===0)throw Error('release unknown');};return ref;};assert.deepEqual(await applyTextTransaction(h.workspace,h.edits(),h.dependencies),{totalEdits:2,totalFiles:2});assert.deepEqual(released,[0,1]);}
 finally{service.createModelReference=create;}
 await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['doubleValue','doubleValue']);
});
test('failed preparation preserves its cause while draining all acquired references',async t=>{
 const h=fixture(t,['twice','twice']),service=h.workspace.textModelService,create=service.createModelReference,original=Error('second model unavailable'),release=Error('release unknown');let calls=0,releases=0;
 try{service.createModelReference=async uri=>{if(++calls===2)throw original;const ref=await create(uri),dispose=ref.dispose;ref.dispose=()=>{releases++;dispose();throw release;};return ref;};await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),error=>error instanceof AggregateError&&error.cause===original&&error.errors.includes(release));assert.equal(releases,1);assert.deepEqual(h.values(),['twice','twice']);}
 finally{service.createModelReference=create;}
});
test('a failed edit and failed rollback retain both original errors',async t=>{
 const h=fixture(t,['twice','twice']),second=h.models.get(h.resources[1].toString()),apply=second.applyEdits,original=Error('second edit failed'),rollback=Error('rollback failed');
 try{second.applyEdits=()=>{throw original;};h.dependencies.rollbackEdits=()=>{throw rollback;};await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),error=>error instanceof AggregateError&&error.cause===original&&error.errors[0]===original&&error.errors[1]===rollback);assert.deepEqual(h.values(),['doubleValue','twice']);}
 finally{second.applyEdits=apply;}
});
test('a reentrant edit prevents restoring an obsolete workspace history snapshot',async t=>{
 const h=fixture(t,['twice','twice']),previous=errorHandler.getUnexpectedErrorHandler();setUnexpectedErrorHandler(()=>{});t.after(()=>setUnexpectedErrorHandler(previous));await applyTextTransaction(h.workspace,h.edits(),h.dependencies);
 const first=h.models.get(h.resources[0].toString()),second=h.models.get(h.resources[1].toString()),original=second._onDidChangeDecorations.beginDeferredEmit;
 try{second._onDidChangeDecorations.beginDeferredEmit=()=>{first.applyEdits([{range:new Range(1,1,1,1),text:'new '}]);throw Error('fence failed after another edit');};await h.undoRedo.undo(h.resources[0]);assert.equal(first.getValue(),'new doubleValue');assert.equal(second.getValue(),'doubleValue');assert.ok(h.resources.every(uri=>h.undoRedo.getElements(uri).past.length===0));assert.equal(h.warnings.some(value=>typeof value==='string'&&value.includes('No files or undo history were changed.')),false);}
 finally{second._onDidChangeDecorations.beginDeferredEmit=original;}
});
test('later typing in another caller blocks whole-workspace undo without splitting or dropping any history',async t=>{
 const h=fixture(t);await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const after=h.values(),caller=h.models.get(h.resources[1].toString());
 caller.pushStackElement();caller.pushEditOperations([],[{range:new Range(1,12,1,12),text:' user'}],()=>[]);caller.pushStackElement();
 const histories=h.resources.map(uri=>h.undoRedo.getElements(uri));const changed=h.values();
 await h.models.get(h.resources[0].toString()).undo();assert.deepEqual(h.values(),changed);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),histories);assert.match(h.warnings[0],/later edits/);
 await caller.undo();assert.deepEqual(h.values(),after);await h.models.get(h.resources[0].toString()).undo();assert.equal(h.values().every(value=>value.startsWith('twice')),true);
});
test('closed caller models are restored before atomic undo/redo and external changed bytes refuse without losing history',async t=>{
 const h=fixture(t);await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const after=h.values();h.close(h.resources[1]);
 await h.models.get(h.resources[0].toString()).undo();assert.equal(h.values().every(value=>value.startsWith('twice')),true);
 await h.models.get(h.resources[0].toString()).redo();assert.deepEqual(h.values(),after);
 h.close(h.resources[2]);h.disk.set(h.resources[2].toString(),'external user replacement');const history=h.undoRedo.getElements(h.resources[0]);
 await h.models.get(h.resources[0].toString()).undo();assert.equal(h.models.get(h.resources[0].toString()).getValue(),after[0]);assert.equal(h.disk.get(h.resources[2].toString()),'external user replacement');assert.equal(h.models.has(h.resources[2].toString()),false);assert.deepEqual(h.undoRedo.getElements(h.resources[0]),history);assert.match(h.warnings.at(-1),/changed|unavailable/);
});
test('an unavailable edit calculation cannot partially apply a multi-file transaction',async t=>{
 const h=fixture(t,['twice','twice']),before=h.values(),edits=h.edits();let calls=0;
 h.dependencies.minimalEdits=async(_uri,values)=>++calls===2?undefined:values;
 await assert.rejects(applyTextTransaction(h.workspace,edits,h.dependencies),/edit calculation.*unavailable/i);
 assert.deepEqual(h.values(),before);assert.equal(calls,2);assert.ok(h.resources.every(uri=>!h.undoRedo.getElements(uri).past.length));
});
test('line ending conversion counts inserted newlines before any workspace edit',async t=>{
 for(const newline of ['\n','\r']) {
  const h=fixture(t,['twice','twice']),before=h.values(),edits=h.edits();
  edits[0].textEdit={range:new Range(1,1,1,1),text:newline.repeat(4*1024*1024),eol:1};
  await assert.rejects(applyTextTransaction(h.workspace,edits,h.dependencies),/results exceed/);
  assert.deepEqual(h.values(),before);assert.ok(h.resources.every(uri=>!h.undoRedo.getElements(uri).past.length));
 }
});
test('version changes during async preparation and unsupported mixed workspace operations never mutate buffers or history',async t=>{
 const h=fixture(t),edits=h.edits(),before=h.values();let first=true;h.dependencies.minimalEdits=async(_,values)=>{if(first){first=false;h.models.get(h.resources[0].toString()).applyEdits([{range:new Range(1,1,1,1),text:'user '}]);}return values;};
 await assert.rejects(applyTextTransaction(h.workspace,edits,h.dependencies),/changed during preparation/);assert.equal(h.values()[0],'user '+before[0]);assert.deepEqual(h.values().slice(1),before.slice(1));assert.equal(h.resources.every(uri=>!h.undoRedo.getElements(uri).past.length),true);
 class ResourceTextEdit{};const text=Object.assign(new ResourceTextEdit(),{resource:h.resources[0],textEdit:{text:'x'}});
 assert.throws(()=>assertSupported([text,{oldResource:h.resources[1],newResource:URI.parse('file:///owned/new.sol')}],ResourceTextEdit),/not available yet/);
});
test('string and UndoRedoSource routes hydrate real ModelService closed-model undo history',async t=>{
 const h=fixture(t);h.dependencies.undoRedoSource=new UndoRedoSource();await applyTextTransaction(h.workspace,h.edits(),h.dependencies);h.close(h.resources[1]);
 await h.undoRedo.undo(h.dependencies.undoRedoSource);assert.equal(h.values().every(value=>value.startsWith('twice')),true);
 await h.undoRedo.redo(h.dependencies.undoRedoSource);assert.equal(h.values().every(value=>value.startsWith('doubleValue')),true);
 const other=fixture(t);await applyTextTransaction(other.workspace,other.edits(),other.dependencies);other.close(other.resources[2]);await other.undoRedo.undo(other.resources[0].toString());assert.equal(other.values().every(value=>value.startsWith('twice')),true);
});
test('cross-file listeners see a complete commit, undo and redo; their typing remains a separate native stack element',async t=>{
 for(const direction of ['commit','undo','redo']) {
  const h=fixture(t,['twice','twice']);if(direction!=='commit')await applyTextTransaction(h.workspace,h.edits(),h.dependencies);if(direction==='redo')await h.undoRedo.undo(h.resources[0]);
  const first=h.models.get(h.resources[0].toString()),second=h.models.get(h.resources[1].toString());let seen,once=true;
  first.onDidChangeContent(()=>{if(!once)return;once=false;seen=second.getValue();second.pushStackElement();second.pushEditOperations([],[{range:new Range(1,1,1,1),text:'user '}],()=>[]);second.pushStackElement();});
  if(direction==='commit')await applyTextTransaction(h.workspace,h.edits(),h.dependencies);else await h.undoRedo[direction](h.resources[0]);
  const expected=direction==='undo'?'twice':'doubleValue';assert.equal(seen,expected);assert.deepEqual(h.values(),[expected,'user '+expected]);
  await second.undo();assert.deepEqual(h.values(),[expected,expected]);
 }
});
test('a throwing listener cannot leave half of the workspace edit applied and still reports the listener error',async t=>{
 const h=fixture(t,['twice','twice']),errors=[],previous=errorHandler.getUnexpectedErrorHandler();setUnexpectedErrorHandler(error=>errors.push(error));t.after(()=>setUnexpectedErrorHandler(previous));
 h.models.get(h.resources[0].toString()).onDidChangeContent(()=>{throw Error('listener failure');});await applyTextTransaction(h.workspace,h.edits(),h.dependencies);
 assert.deepEqual(h.values(),['doubleValue','doubleValue']);assert.match(errors[0].message,/listener failure/);await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['twice','twice']);
});
test('unexpected native apply or stack failure rolls back all bytes and keeps previous past/future elements',async t=>{
 const h=fixture(t,['twice','twice']);await applyTextTransaction(h.workspace,h.edits(),h.dependencies);await h.undoRedo.undo(h.resources[0]);const before=h.values(),history=h.resources.map(uri=>h.undoRedo.getElements(uri));
 const second=h.models.get(h.resources[1].toString()),apply=second.applyEdits.bind(second);let fail=true;second.applyEdits=(...args)=>{if(fail){fail=false;throw Error('injected apply failure');}return apply(...args);};
 await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),/injected apply/);assert.deepEqual(h.values(),before);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);
 const push=h.undoRedo.pushElement.bind(h.undoRedo);h.undoRedo.pushElement=(...args)=>{push(...args);throw Error('injected stack failure');};
 await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),/injected stack/);h.undoRedo.pushElement=push;assert.deepEqual(h.values(),before);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);
 await h.undoRedo.redo(h.resources[0]);assert.deepEqual(h.values(),['doubleValue','doubleValue']);
});
test('generic workspace text edits support more than 128 resources and reject independent resource/text bounds without mutation',async t=>{
 const h=fixture(t,Array.from({length:130},()=> 'twice'));assert.equal((await applyTextTransaction(h.workspace,h.edits(),h.dependencies)).totalFiles,130);await h.undoRedo.undo(h.resources[129].toString());assert.equal(h.values().every(value=>value==='twice'),true);
 const negative=fixture(t,['twice','twice']),before=negative.values(),excessive=Array.from({length:2049},(_,index)=>({resource:URI.parse(`file:///extra/${index}.ts`),textEdit:{range:new Range(1,1,1,1),text:'x'}}));
 await assert.rejects(applyTextTransaction(negative.workspace,excessive,negative.dependencies),/2048 resources/);assert.deepEqual(negative.values(),before);assert.equal(negative.resources.every(uri=>!negative.undoRedo.getElements(uri).past.length),true);
 const large=fixture(t,['twice'+'x'.repeat(8*1024*1024),'twice']);await assert.rejects(applyTextTransaction(large.workspace,large.edits(),large.dependencies),/16 MiB/);assert.equal(large.resources.every(uri=>!large.undoRedo.getElements(uri).past.length),true);
});
test('prior typing closes only on successful commit; new typing after undo retires the entire workspace redo branch',async t=>{
 const h=fixture(t,['twice','twice']),first=h.models.get(h.resources[0].toString());
 first.pushEditOperations([],[{range:new Range(1,6,1,6),text:' old'}],()=>[]);
 const prior=h.undoRedo.getElements(h.resources[0]).past.at(-1),openData=prior._data;
 const push=h.undoRedo.pushElement.bind(h.undoRedo);h.undoRedo.pushElement=(...args)=>{push(...args);throw Error('boundary stack failure');};
 await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),/boundary stack failure/);
 h.undoRedo.pushElement=push;assert.equal(prior._data,openData);assert.equal(prior.canAppend(first),true);assert.deepEqual(h.values(),['twice old','twice']);
 await applyTextTransaction(h.workspace,h.edits(),h.dependencies);assert.equal(prior.canAppend(first),false);
 await first.undo();assert.deepEqual(h.values(),['twice old','twice']);
 first.pushEditOperations([],[{range:new Range(1,10,1,10),text:' new'}],()=>[]);first.pushStackElement();
 assert.deepEqual(h.values(),['twice old new','twice']);assert.equal(h.resources.every(uri=>h.undoRedo.getElements(uri).future.length===0),true);
 await first.undo();assert.deepEqual(h.values(),['twice old','twice']);
 await first.undo();assert.deepEqual(h.values(),['twice','twice']);assert.deepEqual(h.warnings,[]);
});
test('closed UTF-8 BOM and UTF-16LE callers use retained text decoding before real ModelService hydration',async t=>{
 for(const encoding of ['utf8bom','utf16le']) {
  const h=fixture(t,['twice','twice\n中文🧩']),codec=new EncodingService(),bytes=new Map();
  const reference=h.workspace.textModelService.createModelReference;
  h.workspace.textModelService.createModelReference=async uri=>{const ref=await reference(uri);ref.object.getEncoding=()=>encoding;return ref;};
  const fileService={async read(uri,options){assert.equal(options.encoding,encoding);assert.equal(options.acceptTextOnly,true);const decoded=await codec.decodeStream(BinaryBufferReadableStream.fromBuffer(bytes.get(uri.toString())),{overwriteEncoding:()=>options.encoding});return{value:await consumeStream(decoded.stream,chunks=>chunks.join(''))};}};
  h.dependencies.readClosed=(uri,selected)=>readClosedDocument(fileService,uri,selected);
  await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const after=h.values();h.close(h.resources[1]);
  bytes.set(h.resources[1].toString(),codec.encode(after[1],{encoding,hasBOM:true}));
  await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['twice','twice\n中文🧩']);
  await h.undoRedo.redo(h.resources[0]);assert.deepEqual(h.values(),after);h.close(h.resources[1]);
  bytes.set(h.resources[1].toString(),codec.encode('external replacement',{encoding,hasBOM:true}));const history=h.resources.map(uri=>h.undoRedo.getElements(uri));
  await h.undoRedo.undo(h.resources[0]);assert.equal(h.models.has(h.resources[1].toString()),false);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);assert.match(h.warnings.at(-1),/changed|unavailable/);
 }
});
test('failed workspace push restores the exact initial undo snapshot, including null, across real ModelService close/reopen',async t=>{
 for(const priorTyping of [false,true]) {
  const h=fixture(t,['twice','twice']),first=h.models.get(h.resources[0].toString());
  if(priorTyping)first.pushEditOperations([],[{range:new Range(1,6,1,6),text:' old'}],()=>[]);
  const snapshots=h.resources.map(uri=>h.models.get(uri.toString()).getInitialUndoRedoSnapshot()),before=h.values(),history=h.resources.map(uri=>h.undoRedo.getElements(uri));
  assert.equal(snapshots[0]===null,!priorTyping);assert.equal(snapshots[1],null);
  const push=h.undoRedo.pushElement.bind(h.undoRedo);h.undoRedo.pushElement=(...args)=>{push(...args);throw Error('snapshot stack failure');};
  await assert.rejects(applyTextTransaction(h.workspace,h.edits(),h.dependencies),/snapshot stack failure/);h.undoRedo.pushElement=push;
  for(let index=0;index<h.resources.length;index++)assert.equal(h.models.get(h.resources[index].toString()).getInitialUndoRedoSnapshot(),snapshots[index]);
  assert.deepEqual(h.values(),before);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);
  for(const uri of h.resources)h.close(uri);
  for(const uri of h.resources)await h.workspace.textModelService.createModelReference(uri);
  assert.deepEqual(h.values(),before);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);
  for(let index=0;index<h.resources.length;index++)assert.equal(h.models.get(h.resources[index].toString()).getInitialUndoRedoSnapshot(),snapshots[index]);
  if(priorTyping){await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['twice','twice']);await h.undoRedo.redo(h.resources[0]);assert.deepEqual(h.values(),before);}
  await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const after=h.values();
  await h.undoRedo.undo(h.resources[1]);assert.deepEqual(h.values(),before);await h.undoRedo.redo(h.resources[0]);assert.deepEqual(h.values(),after);assert.deepEqual(h.warnings,[]);
 }
});

// Test-only native relocation: the production hook does not perform this work.
function migrateNative(h,oldUri,newUri){
 const oldKey=oldUri.toString(),newKey=newUri.toString(),oldModel=h.models.get(oldKey),snapshot=oldModel.getInitialUndoRedoSnapshot();
 const replacement=h.modelService.createModel(oldModel.getValue(undefined,true),'plaintext',newUri);
 replacement._overwriteVersionId(oldModel.getVersionId());replacement._overwriteAlternativeVersionId(oldModel.getAlternativeVersionId());
 if(snapshot){const moved=Object.create(Object.getPrototypeOf(snapshot));Object.assign(moved,snapshot,{resource:newUri});replacement._overwriteInitialUndoRedoSnapshot(moved);}
 const stack=h.undoRedo._editStacks.get(oldKey),seen=new Set();
 if(stack){h.undoRedo._editStacks.delete(oldKey);h.undoRedo._editStacks.set(newKey,stack);stack.strResource=newKey;stack.resourceLabel=newUri.fsPath;}
 for(const current of h.undoRedo._editStacks.values())for(const wrapper of [...current._past,...current._future]){
  if(seen.has(wrapper))continue;seen.add(wrapper);
  wrapper.strResources=wrapper.strResources.map(key=>key===oldKey?newKey:key);wrapper.resourceLabels=wrapper.resourceLabels.map((label,index)=>wrapper.strResources[index]===newKey?newUri.fsPath:label);
  if(wrapper.strResource===oldKey){wrapper.strResource=newKey;wrapper.resourceLabel=newUri.fsPath;}
  const actual=wrapper.actual;
  if(actual instanceof SingleModelEditStackElement){if(actual.model===oldModel||actual.model.toString()===oldKey)actual.setModel(replacement);}
  else if(actual instanceof MultiModelEditStackElement){const child=actual._editStackElementsMap.get(oldKey);if(child){actual._editStackElementsMap.delete(oldKey);actual._editStackElementsMap.set(newKey,child);child.setModel(replacement);}}
  for(const flag of [wrapper.removedResources,wrapper.invalidatedResources])if(flag?.elements.has(oldKey)){const entry=flag.elements.get(oldKey);flag.elements.delete(oldKey);entry.resourceLabel=newUri.fsPath;flag.elements.set(newKey,entry);}
 }
 h.models.set(newKey,replacement);h.models.delete(oldKey);h.modelService.destroyModel(oldUri);
 const index=h.resources.findIndex(uri=>uri.toString()===oldKey);h.resources[index]=newUri;h.disk.set(newKey,h.disk.get(oldKey));h.disk.delete(oldKey);return replacement;
}
test('explicit relocation preserves old typing, owned workspace history, closed restore, inverse migration and unrelated history',async t=>{
 const h=fixture(t,['twice','twice','unrelated']),oldUri=h.resources[0],first=h.models.get(oldUri.toString()),unrelated=h.models.get(h.resources[2].toString());
 first.pushEditOperations([],[{range:new Range(1,6,1,6),text:' old'}],()=>[]);unrelated.pushEditOperations([],[{range:new Range(1,10,1,10),text:' user'}],()=>[]);const unrelatedHistory=h.undoRedo.getElements(unrelated.uri);
 await applyTextTransaction(h.workspace,h.edits().slice(0,2),h.dependencies);const after=h.values(),element=h.undoRedo.getElements(oldUri).past.at(-1),newUri=URI.parse('file:///owned/renamed.sol'),replacement=migrateNative(h,oldUri,newUri);
 const relocation=relocateResources(h.undoRedo,[{oldResource:oldUri,newResource:newUri,model:replacement}]);assert.equal(relocation.recordsChanged,1);assert.equal(h.disk.get(newUri.toString()),'twice');
 await replacement.undo();assert.deepEqual(h.values(),['twice old','twice','unrelated user']);await replacement.undo();assert.deepEqual(h.values(),['twice','twice','unrelated user']);await replacement.redo();await replacement.redo();assert.deepEqual(h.values(),after);
 h.close(newUri);h.close(h.resources[1]);await h.undoRedo.undo(newUri);assert.deepEqual(h.values(),['twice old','twice','unrelated user']);await h.undoRedo.redo(newUri);assert.deepEqual(h.values(),after);
 // Closing/reopening changed the bound model, so the original immediate
 // rollback token is stale. A later inverse migration is a fresh operation.
 assert.throws(()=>relocation.rollback(),/changed before rollback/);
 const restored=migrateNative(h,newUri,oldUri);relocateResources(h.undoRedo,[{oldResource:newUri,newResource:oldUri,model:restored}]);await restored.undo();assert.deepEqual(h.values(),['twice old','twice','unrelated user']);await restored.redo();assert.deepEqual(h.values(),after);
 assert.deepEqual(h.undoRedo.getElements(unrelated.uri),unrelatedHistory);assert.deepEqual(h.warnings,[]);
});
test('directory leaf relocation updates past and future owned records, including closed models',async t=>{
 const h=fixture(t,['twice','twice']);await applyTextTransaction(h.workspace,h.edits(),h.dependencies);await h.undoRedo.undo(h.resources[0]);const old=h.resources.slice(),mappings=[];
 for(let index=0;index<old.length;index++){const next=URI.parse(`file:///owned/moved/${index}.sol`);migrateNative(h,old[index],next);h.close(next);mappings.push({oldResource:old[index],newResource:next});}
 const moved=relocateResources(h.undoRedo,mappings);assert.equal(moved.recordsChanged,2);await h.undoRedo.redo(h.resources[1]);assert.deepEqual(h.values(),['doubleValue','doubleValue']);await h.undoRedo.undo(h.resources[0]);assert.deepEqual(h.values(),['twice','twice']);assert.deepEqual(h.warnings,[]);
});
test('relocation validates the entire batch before changing records and refuses busy, collisions and mismatched model identities',async t=>{
 const h=fixture(t,['twice','twice']);await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const element=h.undoRedo.getElements(h.resources[0]).past.at(-1),transaction=element[Symbol.for('ynx.workspace-text-transaction.v1')],old=h.resources[0],next=URI.parse('file:///owned/moved.sol'),model=migrateNative(h,old,next),before=transaction.records.map(row=>({resource:row.resource,model:row.model})),mapping={oldResource:old,newResource:next,model};
 for(const invalid of [[mapping,{oldResource:h.resources[1],newResource:next}], [{...mapping,model:h.models.get(h.resources[1].toString())}], [{...mapping,model:{uri:next,isDisposed:()=>false}}], [{oldResource:old,newResource:next}], [{oldResource:old,newResource:h.resources[1],model:h.models.get(h.resources[1].toString())}]]){assert.throws(()=>relocateResources(h.undoRedo,invalid),/duplicate|match|collid|rekeyed/);assert.deepEqual(transaction.records.map(row=>({resource:row.resource,model:row.model})),before);}
 transaction.busy=true;assert.throws(()=>relocateResources(h.undoRedo,[mapping]),/busy/);transaction.busy=false;assert.deepEqual(transaction.records.map(row=>({resource:row.resource,model:row.model})),before);
 const key=h.undoRedo.getUriComparisonKey.bind(h.undoRedo);h.undoRedo.getUriComparisonKey=uri=>uri.toString()===next.toString()?old.toString():key(uri);assert.throws(()=>relocateResources(h.undoRedo,[mapping]),/alias/);h.undoRedo.getUriComparisonKey=key;assert.deepEqual(transaction.records.map(row=>({resource:row.resource,model:row.model})),before);
 const move=relocateResources(h.undoRedo,[mapping]);transaction.busy=true;assert.throws(()=>move.rollback(),/busy/);transaction.busy=false;assert.equal(transaction.records[0].resource,next);move.rollback();assert.deepEqual(transaction.records.map(row=>({resource:row.resource,model:row.model})),before);
});
test('relocated transactions still refuse later user typing and recover only after that native typing is undone',async t=>{
 const h=fixture(t,['twice','twice']);await applyTextTransaction(h.workspace,h.edits(),h.dependencies);const old=h.resources[0],next=URI.parse('file:///owned/moved.sol'),model=migrateNative(h,old,next);relocateResources(h.undoRedo,[{oldResource:old,newResource:next,model}]);
 model.pushStackElement();model.pushEditOperations([],[{range:new Range(1,12,1,12),text:' user'}],()=>[]);model.pushStackElement();const before=h.values(),history=h.resources.map(uri=>h.undoRedo.getElements(uri));await h.undoRedo.undo(h.resources[1]);assert.deepEqual(h.values(),before);assert.deepEqual(h.resources.map(uri=>h.undoRedo.getElements(uri)),history);assert.match(h.warnings.at(-1),/later edits/);await model.undo();await h.undoRedo.undo(h.resources[1]);assert.deepEqual(h.values(),['twice','twice']);
});
test('relocation updates every marked past and future element sharing a source URI',async t=>{
 const h=fixture(t,['twice','twice']);await applyTextTransaction(h.workspace,h.edits(),h.dependencies);
 const second=h.resources.map(uri=>({resource:uri,textEdit:{range:new Range(1,1,1,12),text:'tripleValue'}}));await applyTextTransaction(h.workspace,second,h.dependencies);await h.undoRedo.undo(h.resources[0]);
 const old=h.resources[0],next=URI.parse('file:///owned/shared-history.sol'),model=migrateNative(h,old,next),result=relocateResources(h.undoRedo,[{oldResource:old,newResource:next,model}]);assert.equal(result.recordsChanged,2);assert.equal(result.elementsChanged,2);
 await model.redo();assert.deepEqual(h.values(),['tripleValue','tripleValue']);await model.undo();assert.deepEqual(h.values(),['doubleValue','doubleValue']);await model.undo();assert.deepEqual(h.values(),['twice','twice']);await model.redo();await model.redo();assert.deepEqual(h.values(),['tripleValue','tripleValue']);assert.deepEqual(h.warnings,[]);
});
