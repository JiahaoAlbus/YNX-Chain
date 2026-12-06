import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { adaptPythonSaveConfirmation } from './python-save-confirmation.mjs';
const { URI } = createRequire(new URL('../package.json', import.meta.url))('vscode-uri');

const original = 'async saveFileIfDirty(e){const t=this.documentManager.textDocuments.filter(t=>t.uri.path===e.path);if(1===t.length&&(t[0].isDirty||t[0].isUntitled))return this.serviceContainer.get(d.IWorkspaceService).save(t[0].uri)}';
const Helper = vm.runInNewContext(`(class { ${adaptPythonSaveConfirmation(original)} })`, { d:{IWorkspaceService:'workspace'} });
function setup(save, docs) {
  const notices=[];
  return { notices, helper:Object.assign(new Helper(), {documentManager:{textDocuments:docs},serviceContainer:{get:()=>({save})},applicationShell:{showErrorMessage:message=>notices.push(message)}}) };
}
test('a dirty Python file with an unconfirmed save is never admitted',async()=>{
  const uri={path:'/workspace/main.py'},doc={uri,isDirty:true,isUntitled:false},f=setup(async()=>undefined,[doc]);
  await assert.rejects(f.helper.saveFileIfDirty(uri),/could not be confirmed saved/);assert.equal(f.notices.length,1);assert.equal(doc.isDirty,true);
});
test('a confirmed clean save preserves the original Python target',async()=>{
  const uri={path:'/workspace/main.py'},doc={uri,isDirty:true,isUntitled:false};let calls=0;
  const f=setup(async value=>{calls++;doc.isDirty=false;return value;},[doc]);assert.equal(await f.helper.saveFileIfDirty(uri),uri);assert.equal(calls,1);assert.deepEqual(f.notices,[]);
});
test('an edited-during-save or ambiguous document remains unadmitted',async()=>{
  const uri={path:'/workspace/main.py'},doc={uri,isDirty:true,isUntitled:false};let calls=0;
  const f=setup(async value=>{calls++;return value;},[doc]);await assert.rejects(f.helper.saveFileIfDirty(uri),/could not be confirmed saved/);
  f.helper.documentManager.textDocuments.push({...doc});await assert.rejects(f.helper.saveFileIfDirty(uri),/could not be confirmed saved/);assert.equal(calls,1);
});
test('a save receipt for another file cannot redirect Python execution',async()=>{
  const uri={path:'/workspace/main.py',toString:()=> 'file:///workspace/main.py'},doc={uri,isDirty:true,isUntitled:false};
  const f=setup(async()=>{doc.isDirty=false;return {toString:()=> 'file:///workspace/other.py'};},[doc]);
  await assert.rejects(f.helper.saveFileIfDirty(uri),/could not be confirmed saved/);
});
test('a dirty document with the same path on another authority is not saved or selected',async()=>{
  const target=URI.parse('file://first/share/main.py'),other=URI.parse('file://second/share/main.py'),doc={uri:other,isDirty:true,isUntitled:false};let calls=0;
  const f=setup(async()=>{calls++;doc.isDirty=false;return other;},[doc]);
  assert.equal(await f.helper.saveFileIfDirty(target),undefined);assert.equal(calls,0);assert.equal(doc.isDirty,true);
});
test('the original save rejection remains visible despite notification failure',async()=>{
  const uri={path:'/workspace/main.py'},failure=Error('original save failed'),f=setup(async()=>{throw failure;},[{uri,isDirty:true,isUntitled:false}]);
  f.helper.applicationShell.showErrorMessage=()=>{throw Error('notification failed');};await assert.rejects(f.helper.saveFileIfDirty(uri),error=>error===failure);
});
test('clean Python files need no additional save and changed upstream code fails closed',async()=>{
  const uri={path:'/workspace/main.py'},f=setup(()=>assert.fail('unexpected save'),[{uri,isDirty:false,isUntitled:false}]);
  assert.equal(await f.helper.saveFileIfDirty(uri),undefined);assert.throws(()=>adaptPythonSaveConfirmation(original+original),/contract changed/);assert.throws(()=>adaptPythonSaveConfirmation('changed'),/contract changed/);
});
