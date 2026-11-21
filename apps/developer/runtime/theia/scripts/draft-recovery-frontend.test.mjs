import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
const require=createRequire(import.meta.url);
const module={exports:{}};
vm.runInNewContext(readFileSync(new URL('../../ynx-workbench/lib/draft-recovery.js',import.meta.url),'utf8'),{module,require,setTimeout,clearTimeout,Date});
const {DraftRecoveryContribution}=module.exports;
test('unavailable empty backup archive warns the user without opening or deleting drafts',async()=>{
 const warnings=[],actions=[];
 const contribution=new DraftRecoveryContribution({open:async()=>actions.push('open')},{list:async()=>({status:'unavailable',entries:[],warning:'Draft backups need review. Existing backups have been kept.'}),remove:async()=>actions.push('remove')},{warn:message=>warnings.push(message)},{});
 await contribution.restore();assert.equal(warnings.length,1);assert.match(warnings[0],/backups need review/);assert.deepEqual(actions,[]);
});
test('a falsy baseline failure is reported and never used to write a replacement draft',async()=>{
 let changed,dirtyChanged,writes=0;const warnings=[];
 const document={dirty:true,version:1,getText:()=> 'unsaved',onContentChanged(fn){changed=fn;return{dispose(){}};},onDirtyChanged(fn){dirtyChanged=fn;return{dispose(){}};}};
 const widget={editor:{document},getResourceUri:()=>({toString:()=> 'file:///project/a.py'}),onDispose(){}};
 const service={getBaseline:()=>Promise.reject(undefined),async upsert(){writes++;}};
 const contribution=new DraftRecoveryContribution({all:[widget]},service,{warn:message=>warnings.push(message)},{});
 contribution.track(widget);await new Promise(resolve=>setTimeout(resolve,230));await contribution.serial;
 assert.equal(writes,0);assert.equal(warnings.length,1);assert.match(warnings[0],/Save your changes/);
 assert.equal(typeof changed,'function');assert.equal(typeof dirtyChanged,'function');
});
test('backend reports unavailable draft archive even if its original failure has no message',async()=>{
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store');
 for(const failure of [undefined,null,false,0,Error('archive damaged')]){
  const store=new DraftRecoveryStore({});store.load=()=>Promise.reject(failure);
  const result=await store.list();assert.equal(result.status,'unavailable');assert.equal(result.entries.length,0);assert.ok(result.warning);if(failure instanceof Error)assert.match(result.warning,/archive damaged/);
 }
});
test('a failed notification cannot block subsequent draft operations',async()=>{
 let attempts=0;const contribution=new DraftRecoveryContribution({}, {}, {warn(){return Promise.reject(Error('toast unavailable'));}}, {});
 await contribution.enqueue('file:///one',async()=>{throw Error('first failure');});
 await contribution.enqueue('file:///two',async()=>{attempts++;});assert.equal(attempts,1);
});
test('real damaged backup with no valid entries displays its warning and preserves original bytes',async t=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-draft-warning-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'workspace'),profile=join(root,'profile'),archive=join(profile,'ynx-draft-recovery-v1');
 await mkdir(workspace);await mkdir(profile);await mkdir(archive);const file=join(archive,'a.json'),original='{damaged';await writeFile(file,original);
 const {DraftRecoveryStore}=require('../../ynx-workbench/lib/draft-store'),store=new DraftRecoveryStore({workspace,profile}),warnings=[];
 const contribution=new DraftRecoveryContribution({open:()=>assert.fail('no draft should open')},store,{warn:message=>warnings.push(message)},{});
 await contribution.restore();assert.equal(warnings.length,1);assert.match(warnings[0],/backups need review/);assert.equal(await readFile(file,'utf8'),original);
});
