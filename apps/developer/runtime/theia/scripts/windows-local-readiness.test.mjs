import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { WindowsLocalReadiness } = require('../../ynx-workbench/lib/windows-local-readiness');
test('Windows readiness waits for the original project and accessible draft recovery',async()=>{
 const target={chrome:{webview:{}}};let release;const ready=new Promise(resolve=>release=resolve);
 const binding={mode:'local',platform:'win32',workspace:'C:\\project'};
 const contribution=new WindowsLocalReadiness({getContext:async()=>binding},{list:async()=>({status:'ready',entries:[]})},{reachedState:()=>ready},target);
 await contribution.onStart();let finished=false;const check=target.__ynxWindowsWorkbenchReady().then(value=>{finished=true;return value;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(finished,false);release();assert.equal(await check,true);
 contribution.onStop();assert.equal(target.__ynxWindowsWorkbenchReady,undefined);
});
test('missing draft recovery fails readiness without creating a fallback',async()=>{
 const target={chrome:{webview:{}}};const contribution=new WindowsLocalReadiness({getContext:async()=>({mode:'local',platform:'win32',workspace:'C:\\project'})},
  {list:async()=>({status:'unavailable',entries:[]})},{reachedState:async()=>{}},target);
 await contribution.onStart();await assert.rejects(target.__ynxWindowsWorkbenchReady(),/draft recovery/);contribution.onStop();
});
test('hosted content never receives a local readiness hook',async()=>{
 const target={chrome:{webview:{}}};const contribution=new WindowsLocalReadiness({getContext:async()=>({mode:'hosted'})},{},{},target);
 await contribution.onStart();assert.equal(target.__ynxWindowsWorkbenchReady,undefined);
});
test('Windows readiness waits for the original draft restoration to complete',async()=>{
 const target={chrome:{webview:{}}};let release;const restoring=new Promise(resolve=>release=resolve);
 const binding={mode:'local',platform:'win32',workspace:'C:\\project'};
 const contribution=new WindowsLocalReadiness({getContext:async()=>binding},{list:async()=>({status:'ready',entries:[]})},{reachedState:async()=>{}},target,{whenRestored:()=>restoring});
 await contribution.onStart();let done=false;const check=target.__ynxWindowsWorkbenchReady().then(value=>{done=true;return value;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(done,false);release();assert.equal(await check,true);contribution.onStop();
});
