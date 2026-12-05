import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const userSource=await readFile(new URL('../../ynx-workbench/lib/user-keybindings.js',import.meta.url),'utf8');
const workspaceSource=await readFile(new URL('../../ynx-workbench/lib/workspace-keybindings.js',import.meta.url),'utf8');
function load(source,dependencies){const module={exports:{}};vm.runInNewContext(source,{module,require:name=>{if(!(name in dependencies))throw Error('Unexpected dependency '+name);return dependencies[name];},Promise,Error,JSON});return module.exports;}
const common={'@theia/core/lib/browser/keybinding':{KeybindingScope:{USER:1,WORKSPACE:2}},'@theia/core/lib/common/buffer':{BinaryBuffer:{fromString:value=>value}},'@theia/core/lib/common/uri':{default:class{}},'@theia/core/lib/common/keys':{KeySequence:{}},'./keybindings-edit':{readShortcuts:text=>JSON.parse(text),changeShortcuts:()=>''}};
const {UserKeybindingsContribution}=load(userSource,common);
const {WorkspaceKeybindingsContribution}=load(workspaceSource,{...common,'./user-keybindings':{UserKeybindingsContribution}});
function fixture(){
 let root='first',changed,releaseRead,reading,readyResolve,workspaceReady=Promise.resolve(),blockRead=true;const applied=[],watchers=[];
 const resource=name=>({scheme:'file',resolve:path=>({toString:()=>`file:///${name}/${path}`})});
 const workspace={get ready(){return workspaceReady;},get roots(){return Promise.resolve([{resource:resource(root)}]);},onWorkspaceChanged(fn){changed=fn;return{dispose(){changed=undefined;}};}};
 const files={watch(uri){const watcher={uri,disposed:false,dispose(){this.disposed=true;}};watchers.push(watcher);return watcher;},onDidFilesChange(){return{dispose(){}};},exists:async()=>true,async readFile(uri){
  const name=uri.toString().includes('/first/')?'first':'second';if(name==='first' && blockRead)await new Promise(resolve=>{releaseRead=resolve;reading?.();});
  return{value:{toString:()=>JSON.stringify([{key:'ctrl+k',command:name}])}};
 }};
 const registry={onKeybindingsChanged:()=>({dispose(){}}),resolveKeybinding:()=>[{isModifierOnly:()=>false}],setKeymap:(_scope,bindings)=>applied.push(Array.from(bindings,item=>item.command))};
 const contribution=new WorkspaceKeybindingsContribution(files,{}, {all:[]},registry,{warn(){}},workspace);
 return{contribution,applied,watchers,disableReadHold(){blockRead=false;},enableReadHold(){blockRead=true;},waitReading:()=>new Promise(resolve=>{reading=resolve;}),release:()=>releaseRead?.(),switchProject(){root='second';changed?.();},holdReady(){workspaceReady=new Promise(resolve=>{readyResolve=resolve;});},releaseReady(){readyResolve?.();}};
}
test('a late old-project shortcut read cannot apply after project switch',async()=>{
 const f=fixture(),reading=f.waitReading(),starting=f.contribution.onStart();await reading;const atSwitch=f.applied.length;f.switchProject();f.release();await starting;await f.contribution.ready;
 assert.ok(!f.applied.slice(atSwitch).some(bindings=>bindings.includes('first')));assert.deepEqual(f.applied.at(-1),['second']);f.contribution.onStop();
});
test('stopping before workspace readiness cannot install new project watchers',async()=>{
 const f=fixture();f.disableReadHold();f.holdReady();const starting=f.contribution.onStart();f.contribution.onStop();f.releaseReady();await starting;await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.watchers.length,0);assert.deepEqual(f.applied,[]);
});
test('stopping during a shortcut read prevents late application',async()=>{
 const f=fixture(),reading=f.waitReading(),starting=f.contribution.onStart();await reading;const atStop=f.applied.length;f.contribution.onStop();f.release();await starting;
 assert.ok(!f.applied.slice(atStop).some(bindings=>bindings.includes('first')));assert.ok(f.watchers.every(watcher=>watcher.disposed));
});

test('project switch immediately clears old shortcuts even when a reload is pending',async()=>{
 const f=fixture();f.disableReadHold();await f.contribution.onStart();assert.deepEqual(f.applied.at(-1),['first']);
 f.enableReadHold();const reading=f.waitReading(),pending=f.contribution.reload();await reading;f.switchProject();
 assert.deepEqual(f.applied.at(-1),[]);f.release();await pending;await f.contribution.ready;assert.deepEqual(f.applied.at(-1),['second']);f.contribution.onStop();
});
