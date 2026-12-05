import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { configurePython } = createRequire(import.meta.url)('../../../native/ynx-tools/src/python-setup.cjs');
async function fixture(t) {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'ynx-python-setup-test-')));
  t.after(() => rm(path, { recursive: true, force: true }));
  const folder = { uri: { scheme: 'file', fsPath: path } }, updates = [], commands = [];
  const settings = { unrelated: 'preserved' };
  const api = { ConfigurationTarget: { WorkspaceFolder: 3 },
    workspace: { isTrusted: true, workspaceFolders: [folder], getConfiguration(section, uri) {
      assert.equal(section, 'python'); assert.equal(uri, folder.uri);
      return { async update(key, value, target) { assert.equal(target, 3); settings[key] = value; updates.push(key); } };
    } },
    extensions: { getExtension: id => id === 'ms-python.python' ? {} : undefined },
    window: { showQuickPick: async items => items[0] },
    commands: { executeCommand: async name => commands.push(name) } };
  const env = { YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: path };
  return { api, env, updates, commands, settings };
}
test('project-scoped Jedi setup preserves unrelated settings and opens native interpreter UI', async t => {
  const f = await fixture(t); await configurePython(f.api, f.env);
  assert.deepEqual(f.updates, ['languageServer', 'useEnvironmentsExtension']);
  assert.equal(f.settings.unrelated, 'preserved'); assert.equal(f.settings.languageServer, 'Jedi');
  assert.deepEqual(f.commands, ['python.setInterpreter']);
});
test('cancelled setup performs no writes or interpreter command', async t => {
  const f = await fixture(t); f.api.window.showQuickPick = async () => undefined;
  await configurePython(f.api, f.env); assert.deepEqual(f.updates, []); assert.deepEqual(f.commands, []);
});
test('concurrent Python configuration requests share one picker, settings write, and interpreter command',async t=>{
 const f=await fixture(t);let entered,release,calls=0;const started=new Promise(resolve=>entered=resolve),choice=new Promise(resolve=>release=resolve);
 f.api.window.showQuickPick=items=>{calls++;entered();return choice.then(()=>items[0]);};
 const first=configurePython(f.api,f.env),second=configurePython(f.api,f.env);await started;await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);
 release();await Promise.all([first,second]);assert.deepEqual(f.updates,['languageServer','useEnvironmentsExtension']);assert.deepEqual(f.commands,['python.setInterpreter']);
});
test('a cancelled Python configuration releases the request for a later attempt',async t=>{
 const f=await fixture(t);let calls=0;f.api.window.showQuickPick=async items=>++calls===1?undefined:items[0];
 await configurePython(f.api,f.env);await configurePython(f.api,f.env);assert.equal(calls,2);assert.deepEqual(f.commands,['python.setInterpreter']);
});
test('a failed Python picker releases the request without writing and permits retry',async t=>{
 const f=await fixture(t),failure=Error('picker unavailable');let calls=0;f.api.window.showQuickPick=async items=>{if(++calls===1)throw failure;return items[0];};
 await assert.rejects(configurePython(f.api,f.env),error=>error===failure);assert.deepEqual(f.updates,[]);await configurePython(f.api,f.env);assert.equal(calls,2);assert.deepEqual(f.commands,['python.setInterpreter']);
});
for(const phase of ['setting','interpreter'])test('unconfirmed Python '+phase+' is not blindly replayed',async t=>{
 const f=await fixture(t),failure=Error('original reply lost');let writes=0,pickers=0,commands=0;
 f.api.window.showQuickPick=async items=>{pickers++;return items[0];};
 f.api.workspace.getConfiguration=()=>({async update(){writes++;if(phase==='setting')throw failure;}});
 f.api.commands.executeCommand=async()=>{commands++;if(phase==='interpreter')throw failure;};
 await assert.rejects(configurePython(f.api,f.env),error=>error===failure);const before={writes,pickers,commands};
 await assert.rejects(configurePython(f.api,f.env),error=>/unconfirmed/i.test(error.message)&&error.cause===failure);assert.deepEqual({writes,pickers,commands},before);
});
test('an unconfirmed Python configuration does not block a different project',async t=>{
 const f=await fixture(t),original=f.env.YNX_LOCAL_WORKSPACE,other=await realpath(await mkdtemp(join(tmpdir(),'ynx-python-other-')));t.after(()=>rm(other,{recursive:true,force:true}));
 const failure=Error('original project result unknown');let writes=0;f.api.workspace.getConfiguration=()=>({async update(){if(++writes===1)throw failure;}});
 await assert.rejects(configurePython(f.api,f.env),error=>error===failure);
 f.env.YNX_LOCAL_WORKSPACE=other;f.api.workspace.workspaceFolders[0].uri.fsPath=other;await configurePython(f.api,f.env);assert.deepEqual(f.commands,['python.setInterpreter']);
 f.env.YNX_LOCAL_WORKSPACE=original;f.api.workspace.workspaceFolders[0].uri.fsPath=original;await assert.rejects(configurePython(f.api,f.env),error=>error.cause===failure);assert.equal(writes,3);
});
test('changed workspace, restricted trust and missing Python reject before writing', async t => {
  const f = await fixture(t);
  f.api.workspace.isTrusted = false; await assert.rejects(configurePython(f.api, f.env), /trusted/);
  f.api.workspace.isTrusted = true; f.api.extensions.getExtension = () => undefined;
  await assert.rejects(configurePython(f.api, f.env), /Install/);
  f.api.extensions.getExtension = () => ({});
  f.api.window.showQuickPick = async items => { f.env.YNX_LOCAL_WORKSPACE += '-changed'; return items[0]; };
  await assert.rejects(configurePython(f.api, f.env), /trusted/); assert.deepEqual(f.updates, []);
});
test('installed environment extension is preserved', async t => {
  const f = await fixture(t); f.api.extensions.getExtension = () => ({});
  await configurePython(f.api, f.env); assert.deepEqual(f.updates, ['languageServer']);
});

for(const [label,change]of [
 ['trust is revoked',f=>{f.api.workspace.isTrusted=false;}],
 ['workspace instance changes',f=>{f.api.workspace.workspaceFolders=[{uri:{...f.api.workspace.workspaceFolders[0].uri}}];}],
 ['runtime project changes',f=>{f.env.YNX_LOCAL_WORKSPACE+='-retired';}],
 ['project identity changes',f=>{f.env.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000002';}],
 ['hosted context appears',f=>{f.env.YNX_CORE_SESSION_ID='other-session';}],
])test('no stale configuration writes when '+label+' during asynchronous path checks',async t=>{
 const f=await fixture(t);f.env.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000001';let picked=false,scheduled=false,trusted=true;
 Object.defineProperty(f.api.workspace,'isTrusted',{get(){
  if(picked&&!scheduled){scheduled=true;queueMicrotask(()=>change(f));}
  return trusted;
 },set(value){trusted=value;}});
 f.api.window.showQuickPick=async items=>{picked=true;return items[0];};
 await assert.rejects(configurePython(f.api,f.env),/trusted/);
 assert.equal(scheduled,true);assert.deepEqual(f.updates,[]);assert.deepEqual(f.commands,[]);
 assert.equal(f.settings.unrelated,'preserved');
});

test('trust revoked at the validation caller continuation prevents the first write',async t=>{
 const f=await fixture(t);let picked=false,checks=0,trusted=true;
 Object.defineProperty(f.api.workspace,'isTrusted',{get(){
  if(picked&&++checks===2)queueMicrotask(()=>{trusted=false;});
  return trusted;
 }});
 f.api.window.showQuickPick=async items=>{picked=true;return items[0];};
 await assert.rejects(configurePython(f.api,f.env),/trusted/);
 assert.deepEqual(f.updates,[]);assert.deepEqual(f.commands,[]);
});
test('a pending Python setup from another project is not returned as the new project request',async t=>{
 const f=await fixture(t);f.env.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000001';let entered,release;const started=new Promise(resolve=>{entered=resolve;}),choice=new Promise(resolve=>{release=resolve;});
 f.api.window.showQuickPick=()=>{entered();return choice;};const first=configurePython(f.api,f.env);await started;f.env.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000002';
 const second=configurePython(f.api,f.env);const outcome=second.then(()=>undefined,error=>error);
 try{assert.notEqual(second,first);assert.match((await outcome).message,/another project/i);assert.deepEqual(f.updates,[]);assert.deepEqual(f.commands,[]);}finally{release(undefined);await Promise.allSettled([first,second]);}
 f.api.window.showQuickPick=async items=>items[0];await configurePython(f.api,f.env);assert.deepEqual(f.updates,['languageServer','useEnvironmentsExtension']);assert.deepEqual(f.commands,['python.setInterpreter']);
});
test('a changed trust state cannot join a pending Python setup',async t=>{
 const f=await fixture(t);let entered,release;const started=new Promise(resolve=>{entered=resolve;}),choice=new Promise(resolve=>{release=resolve;});f.api.window.showQuickPick=()=>{entered();return choice;};
 const first=configurePython(f.api,f.env);await started;f.api.workspace.isTrusted=false;
 try{await assert.rejects(configurePython(f.api,f.env),/earlier workspace state/i);assert.deepEqual(f.updates,[]);assert.deepEqual(f.commands,[]);}finally{release(undefined);await Promise.allSettled([first]);}
});
test('synchronous reentry during Python setup admission cannot open a second picker',async t=>{
 const f=await fixture(t);let once=false,nested,pickers=0;Object.defineProperty(f.api.workspace,'isTrusted',{configurable:true,get(){if(!once){once=true;nested=configurePython(f.api,f.env);void nested.catch(()=>{});}return true;}});
 f.api.window.showQuickPick=async()=>{pickers++;return undefined;};const first=configurePython(f.api,f.env);await first;await Promise.allSettled([nested]);assert.equal(pickers,1);assert.deepEqual(f.updates,[]);assert.deepEqual(f.commands,[]);
});
test('Python setup is not dispatched if its project changes during synchronous admission',async t=>{
 const f=await fixture(t);f.env.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000001';let changed=false,pickers=0;
 Object.defineProperty(f.api.workspace,'isTrusted',{configurable:true,get(){if(!changed){changed=true;f.env.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000002';}return true;}});f.api.window.showQuickPick=async()=>{pickers++;return undefined;};
 await assert.rejects(configurePython(f.api,f.env),/project.*changed/i);assert.equal(pickers,0);assert.deepEqual(f.updates,[]);assert.deepEqual(f.commands,[]);
});
test('Python setup keeps the admitted project identity when workspace access changes it before dispatch',async t=>{
 const f=await fixture(t),folders=f.api.workspace.workspaceFolders;f.env.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000001';let reads=0,pickers=0;
 Object.defineProperty(f.api.workspace,'workspaceFolders',{configurable:true,get(){if(++reads===4)f.env.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000002';return folders;}});f.api.window.showQuickPick=async()=>{pickers++;return undefined;};
 await assert.rejects(configurePython(f.api,f.env),/trusted local project/i);assert.equal(pickers,0);assert.deepEqual(f.updates,[]);assert.deepEqual(f.commands,[]);
});
test('Python setup does not write settings after the Python extension disappears during selection',async t=>{
 const f=await fixture(t);let installed=true;f.api.extensions.getExtension=id=>id==='ms-python.python'&&installed?{}:undefined;
 f.api.window.showQuickPick=async items=>{installed=false;return items[0];};
 await assert.rejects(configurePython(f.api,f.env),/Install the Python extension/i);assert.deepEqual(f.updates,[]);assert.deepEqual(f.commands,[]);
});
test('Python setup stops after a confirmed setting if the Python extension disappears',async t=>{
 const f=await fixture(t);let installed=true;f.api.extensions.getExtension=id=>id==='ms-python.python'&&installed?{}:undefined;
 f.api.workspace.getConfiguration=()=>({async update(key){f.updates.push(key);installed=false;}});
 await assert.rejects(configurePython(f.api,f.env),/Install the Python extension/i);assert.deepEqual(f.updates,['languageServer']);assert.deepEqual(f.commands,[]);
 installed=true;f.api.workspace.getConfiguration=()=>({async update(key){f.updates.push(key);}});await configurePython(f.api,f.env);assert.deepEqual(f.updates,['languageServer','languageServer','useEnvironmentsExtension']);assert.deepEqual(f.commands,['python.setInterpreter']);
});
test('Python extension discovery cannot move the project before the first setting write',async t=>{
 const f=await fixture(t);f.env.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000001';let calls=0;
 f.api.extensions.getExtension=id=>{if(id==='ms-python.python'){if(++calls===3)f.env.YNX_LOCAL_PROJECT_ID='00000000-0000-4000-8000-000000000002';return{};}return undefined;};
 await assert.rejects(configurePython(f.api,f.env),/trusted local project/i);assert.deepEqual(f.updates,[]);assert.deepEqual(f.commands,[]);
});
test('Python setup does not open the interpreter selector after the extension disappears during a later setting',async t=>{
 const f=await fixture(t);let installed=true;f.api.extensions.getExtension=id=>id==='ms-python.python'&&installed?{}:undefined;
 f.api.workspace.getConfiguration=()=>({async update(key){f.updates.push(key);if(key==='useEnvironmentsExtension')installed=false;}});
 await assert.rejects(configurePython(f.api,f.env),/Install the Python extension/i);assert.deepEqual(f.updates,['languageServer','useEnvironmentsExtension']);assert.deepEqual(f.commands,[]);
});
