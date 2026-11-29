import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { WindowsSaveRecovery } = require('../../ynx-workbench/lib/windows-save-recovery');
const binding = { mode: 'local', platform: 'win32', workspace: 'C:\\project' };

test('interrupted save review presents both missing and observed targets without changing either', async () => {
 const rows = [{Path:'missing.cpp',State:'missing'},{Path:'src/main.cpp',State:'original'}], notices=[], calls=[];
 const view = new WindowsSaveRecovery({getContext:async()=>binding}, {list:async()=>{calls.push('list');return rows;}},
  {warn:value=>{notices.push(value);return new Promise(()=>{});},info:value=>{notices.push(value);}});
 let command; view.registerCommands({registerCommand(descriptor,handler){if(descriptor.id==='ynx.windows.reviewInterruptedSaves')command={descriptor,handler};}});
 await view.initialize(); assert.equal(command.handler.isEnabled(),true);assert.equal(calls.length,1);assert.match(notices[0],/backups are retained/);
 const review=command.handler.execute();await new Promise(resolve=>setImmediate(resolve));assert.equal(calls.length,2);
 assert.match(notices[1],/missing.cpp: target missing/);assert.match(notices[1],/main.cpp: original contents observed/);assert.match(notices[1],/do not confirm file identity/);
 view.onStop();assert.equal(command.handler.isEnabled(),false);void review;
});
test('an explicitly selected original backup opens through the durable draft owner',async()=>{
 const row={Id:'a'.repeat(32),Path:'src/main.cpp',OriginalSha256:'b'.repeat(64),State:'missing'},calls=[],notices=[];
 const view=new WindowsSaveRecovery({getContext:async()=>binding}, {list:async()=>[row],backup:async(id,hash)=>{calls.push([id,hash]);return btoa('original text');}},
  {warn:value=>notices.push(value),info:value=>notices.push(value)}, {show:async items=>items[0]}, {createRecoveryCopy:async(text,name)=>{calls.push([text,name]);}});
 await view.initialize();await view.openCopy();assert.deepEqual(calls,[[row.Id,row.OriginalSha256],['original text','main.cpp']]);assert.match(notices.at(-1),/backup remain unchanged/);
});
test('an uncertain recovery-copy write is never automatically repeated',async()=>{
 const row={Id:'a'.repeat(32),Path:'main.cpp',OriginalSha256:'b'.repeat(64),State:'unknown'};let writes=0;const notices=[];
 const view=new WindowsSaveRecovery({getContext:async()=>binding},{list:async()=>[row],backup:async()=>btoa('text')},
  {warn:value=>notices.push(value),info:value=>notices.push(value)},{show:async items=>items[0]}, {createRecoveryCopy:async()=>{writes++;throw Error('receipt lost');}});
 await view.initialize();await view.openCopy();await view.openCopy();assert.equal(writes,1);assert.match(notices.at(-1),/unconfirmed/);
});
test('a confirmed prewrite capacity refusal can be retried by the user',async()=>{
 const row={Id:'a'.repeat(32),Path:'main.cpp',OriginalSha256:'b'.repeat(64),State:'missing'};let writes=0;
 const view=new WindowsSaveRecovery({getContext:async()=>binding},{list:async()=>[row],backup:async()=>btoa('text')},
  {warn(){},info(){}},{show:async items=>items[0]}, {createRecoveryCopy:async()=>{if(++writes===1)throw Object.assign(Error('capacity'),{code:'RECOVERY_LIMIT'});}}, {isRetryableError:error=>error?.code==='RECOVERY_LIMIT'});
 await view.initialize();await view.openCopy();await view.openCopy();assert.equal(writes,2);
});
test('binary backup is retained and never passed to the draft editor',async()=>{
 const row={Id:'a'.repeat(32),Path:'file',OriginalSha256:'b'.repeat(64),State:'missing'};let writes=0;
 const view=new WindowsSaveRecovery({getContext:async()=>binding},{list:async()=>[row],backup:async()=>btoa('\x00')},
  {warn(){},info(){}},{show:async items=>items[0]}, {createRecoveryCopy:async()=>writes++});
 await view.initialize();await view.openCopy();assert.equal(writes,0);
});
test('hosted workspaces never query the local save inventory',async()=>{
 let calls=0;const view=new WindowsSaveRecovery({getContext:async()=>({mode:'hosted'})},{list:async()=>{calls++;return [];}},{warn(){throw Error('unexpected');}});
 await view.initialize();assert.equal(calls,0);assert.equal(view.binding,undefined);
});
test('a project switch during listing never displays another project inventory',async()=>{
 let current=binding,finish;const notices=[];
 const view=new WindowsSaveRecovery({getContext:async()=>current},{list:()=>new Promise(resolve=>finish=resolve)},{warn:value=>notices.push(value)});
 const starting=view.initialize();while(!finish)await new Promise(resolve=>setImmediate(resolve));current={...binding,workspace:'C:\\other'};
 finish([{Path:'private.cpp',State:'missing'}]);await starting;assert.ok(notices.every(value=>!value.includes('private.cpp')));
});
