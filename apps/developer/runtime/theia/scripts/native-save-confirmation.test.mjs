import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile, mkdtemp, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url),{CommandRegistry}=require('@theia/core/lib/common/command');
const {NativeWorkbenchCommands}=require('../../ynx-workbench/lib/native-workbench-commands');
const {install}=require('../../ynx-workbench/lib/native-save-confirmation');
const request='fbcf6585-a642-40b7-bc06-57d8f7aff876';
async function frameworkClass(){
 const source=await readFile(require.resolve('@theia/core/lib/browser/common-frontend-contribution'),'utf8');
 const method=source.match(/    async save\(options\) \{[^}]*\n    \}/)?.[0];assert.ok(method,'The pinned framework save implementation must be reviewed.');
 return vm.runInNewContext(`(class FrameworkSave { ${method} })`);
}
async function fixture(t,save,{mac=false,isDirty=widget=>!!widget?.dirty}={}){
 const Framework=await frameworkClass();install(Framework.prototype,isDirty);const instance=new Framework(),widget={dirty:true};instance.shell={currentWidget:widget};instance.saveResourceService={save:(current,options)=>save(current,options)};
 const commands=new CommandRegistry({getContributions:()=>[]});commands.registerCommand({id:'core.save'},{execute:()=>instance.save({formatType:1})});
 const messages=[],target=mac?{webkit:{messageHandlers:{ynxLocalWorkbench:{postMessage:value=>messages.push(value)}}}}:{chrome:{webview:{}}},native=new NativeWorkbenchCommands(commands,target,'en',{getContext:async()=>({mode:'local',platform:'win32'})});await native.onStart();t.after(()=>native.onStop());return{target,widget,Framework,instance,messages};
}
test('native save waits for the original file write before confirming',async t=>{
 const directory=await realpath(await mkdtemp(join(tmpdir(),'ynx-save-confirm-')));t.after(()=>rm(directory,{recursive:true,force:true}));const file=join(directory,'existing.txt');await writeFile(file,'before');let release;const gate=new Promise(ok=>release=ok);
 const f=await fixture(t,async widget=>{await gate;await writeFile(file,'after');widget.dirty=false;return{scheme:'file'};});let settled=false;const saving=f.target.__ynxWindowsWorkbenchCommand('core.save',request).then(result=>(settled=true,result));
 await new Promise(ok=>setImmediate(ok));const early=settled;assert.equal(await readFile(file,'utf8'),'before');release();const result=await saving;assert.equal(early,false);assert.equal(result.accepted,true);assert.equal(await readFile(file,'utf8'),'after');
});
test('native save does not confirm an unavailable save result',async t=>{
 const f=await fixture(t,async()=>undefined);const result=await f.target.__ynxWindowsWorkbenchCommand('core.save',request);assert.equal(result.accepted,false);
});
test('native save reports write failure without disclosing its path',async t=>{
 const f=await fixture(t,async()=>{throw Error('/private/project/write failed');});const result=await f.target.__ynxWindowsWorkbenchCommand('core.save',request);assert.equal(result.accepted,false);assert.doesNotMatch(result.error,/\/private\/project/);
});
test('edits remaining after a save are not reported as saved',async t=>{
 const f=await fixture(t,async()=>({scheme:'file'}));const result=await f.target.__ynxWindowsWorkbenchCommand('core.save',request);assert.equal(result.accepted,false);assert.equal(f.widget.dirty,true);
});
test('switching editors while the original save is pending cannot confirm the new editor',async t=>{
 let release;const gate=new Promise(ok=>release=ok),f=await fixture(t,async widget=>{await gate;widget.dirty=false;return{scheme:'file'};});const saving=f.target.__ynxWindowsWorkbenchCommand('core.save',request);await new Promise(ok=>setImmediate(ok));f.instance.shell.currentWidget={dirty:true};release();assert.equal((await saving).accepted,false);
});
test('macOS native save replies only after its original write completes',async t=>{
 let release;const gate=new Promise(ok=>release=ok),f=await fixture(t,async widget=>{await gate;widget.dirty=false;return{scheme:'file'};},{mac:true});f.messages.length=0;
 const saving=f.target.__ynxLocalWorkbenchCommand('core.save',request);await new Promise(ok=>setImmediate(ok));assert.deepEqual(f.messages,[]);release();assert.equal((await saving).accepted,true);assert.equal(f.messages.length,1);assert.equal(f.messages[0].accepted,true);
});
test('the pinned save service, native command and file write share one completion',async t=>{
 const directory=await realpath(await mkdtemp(join(tmpdir(),'ynx-save-service-')));t.after(()=>rm(directory,{recursive:true,force:true}));const file=join(directory,'existing.txt');await writeFile(file,'before');let release;const gate=new Promise(ok=>release=ok);
 const source=await readFile(require.resolve('@theia/core/lib/browser/saveable-service'),'utf8'),start=source.indexOf('    async save(widget, options) {'),end=source.indexOf('    canSaveAs(saveable)',start);assert.ok(start>=0&&end>start);
 const savedUri={scheme:'file'},SaveService=vm.runInNewContext(`(class FrameworkSaveService { ${source.slice(start,end)} })`,{saveable_1:{Saveable:{save:(widget,options)=>widget.saveable.save(options)}},navigatable_types_1:{NavigatableWidget:{getUri:()=>savedUri}}});
 const saveableSource=await readFile(require.resolve('@theia/core/lib/browser/saveable'),'utf8'),a=saveableSource.indexOf('    function isSource(arg) {'),last='    Saveable.isDirty = isDirty;',b=saveableSource.indexOf(last,a)+last.length;assert.ok(a>=0&&b>a);
 const isDirty=vm.runInNewContext(`(()=>{const Saveable={};${saveableSource.slice(a,b)};return Saveable.isDirty;})()`,{common_1:{isObject:value=>value!==null&&typeof value==='object'}});
 const service=new SaveService();service.canSaveNotSaveAs=()=>true;let widget;const f=await fixture(t,(_widget,options)=>service.save(widget,options),{isDirty});widget=f.widget;widget.saveable={dirty:true,onDirtyChanged(){},async save(){await gate;await writeFile(file,'after');widget.saveable.dirty=false;}};
 let settled=false;const saving=f.target.__ynxWindowsWorkbenchCommand('core.save',request).then(value=>(settled=true,value));await new Promise(ok=>setImmediate(ok));assert.equal(settled,false);release();assert.equal((await saving).accepted,true);assert.equal(await readFile(file,'utf8'),'after');
});
test('owned frontend and prebuild include the save confirmation adapter',async()=>{
 const frontend=await readFile(new URL('../../ynx-workbench/lib/frontend-module.js',import.meta.url),'utf8'),pkg=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
 assert.match(frontend,/require\('\.\/native-save-confirmation'\)\.install\(\)/);assert.match(pkg.scripts.prebuild,/scripts\/native-save-confirmation\.test\.mjs/);
});
