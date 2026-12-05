import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, writeFile, rm, link, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const {createTsCurrentFile}=createRequire(import.meta.url)('./ts-current-file.cjs');
async function fixture(run) {
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-ts-save-owner-'))),file=join(root,'main.ts');
 try {
  await writeFile(file,'console.log(1);\n');
  const document={uri:{scheme:'file',fsPath:file},languageId:'typescript',version:1,isDirty:false,isClosed:false,getText:()=> 'console.log(1);\n'},folder={uri:{scheme:'file',fsPath:root}};
  const listeners=()=>({dispose(){}}),subscriptions=[];
  const api={window:{activeTextEditor:{document}},workspace:{isTrusted:true,getWorkspaceFolder:()=>folder,textDocuments:[document]},tasks:{onDidEndTaskProcess:listeners,onDidEndTask:listeners},debug:{onDidStartDebugSession:listeners,onDidTerminateDebugSession:listeners}};
  const runner=createTsCurrentFile(api,{subscriptions},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:root});
  try{await run({root,file,document,api,runner,subscriptions});}finally{for(const item of subscriptions)item.dispose();}
 } finally {await rm(root,{recursive:true,force:true});}
}
test('cancelled TypeScript save is not repeated before the original receipt',()=>fixture(async f=>{
 let reply,saves=0;f.document.save=()=>{saves++;return saves===1?new Promise(resolve=>{reply=resolve;}):Promise.resolve(false);};
 const first=f.runner.start().then(()=>null,error=>error);while(!reply)await new Promise(resolve=>setImmediate(resolve));f.runner.cancel();assert.match((await first).message,/cancelled/i);
 await assert.rejects(f.runner.start(),/save.*unconfirmed/i);assert.equal(saves,1);
 reply(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(await f.runner.start(),false);assert.equal(saves,2);
}));
test('unconfirmed TypeScript save protects a hard-link alias in a replacement runner',()=>fixture(async f=>{
 const alias=join(f.root,'alias.ts');await link(f.file,alias);let reply,saves=0;
 f.document.save=()=>{saves++;return new Promise(resolve=>{reply=resolve;});};const first=f.runner.start().then(()=>null,error=>error);
 while(!reply)await new Promise(resolve=>setImmediate(resolve));f.runner.cancel();assert.match((await first).message,/cancelled/i);
 const other={...f.document,uri:{scheme:'file',fsPath:alias},save:async()=>{saves++;return false;}};f.api.window.activeTextEditor={document:other};f.api.workspace.textDocuments=[other];
 const subscriptions=[],replacement=createTsCurrentFile(f.api,{subscriptions},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:f.root});
 try{await assert.rejects(replacement.start(),/save.*unconfirmed/i);assert.equal(saves,1);reply(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(await replacement.start(),false);assert.equal(saves,2);}
 finally{for(const item of subscriptions)item.dispose();}
}));
test('invalid or rejected save receipts remain unconfirmed', async () => {
 for (const value of [undefined, null, 'saved', 1, new Error('connection lost')]) {
  await fixture(async f => {
   let saves = 0;
   f.document.save = () => { saves++; return value instanceof Error ? Promise.reject(value) : Promise.resolve(value); };
   await assert.rejects(f.runner.start());
   await assert.rejects(f.runner.start(), /save.*unconfirmed/i);
   assert.equal(saves, 1);
  });
 }
});
test('an unconfirmed save does not block a different file',()=>fixture(async f=>{
 let reply;f.document.save=()=>new Promise(resolve=>{reply=resolve;});
 const first=f.runner.start().then(()=>null,error=>error);while(!reply)await new Promise(resolve=>setImmediate(resolve));
 f.runner.cancel();assert.match((await first).message,/cancelled/i);
 const otherPath=join(f.root,'other.ts');await writeFile(otherPath,'export {};\n');
 const other={...f.document,uri:{scheme:'file',fsPath:otherPath},save:async()=>false};
 f.api.window.activeTextEditor={document:other};f.api.workspace.textDocuments=[other];
 assert.equal(await f.runner.start(),false);reply(true);
}));
test('replacement API wrapper sharing the same host cannot repeat an unconfirmed save',()=>fixture(async f=>{
 let reply,saves=0;f.document.save=()=>{saves++;return saves===1?new Promise(resolve=>{reply=resolve;}):Promise.resolve(false);};
 const first=f.runner.start().then(()=>null,error=>error);while(!reply)await new Promise(resolve=>setImmediate(resolve));
 f.runner.cancel();assert.match((await first).message,/cancelled/i);
 const api={...f.api,workspace:{...f.api.workspace}},subscriptions=[];
 const replacement=createTsCurrentFile(api,{subscriptions},{YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:f.root});
 try{await assert.rejects(replacement.start(),/save.*unconfirmed/i);assert.equal(saves,1);}
 finally{reply(true);for(const item of subscriptions)item.dispose();}
}));
test('a directory masquerading as a TypeScript file is never saved',()=>fixture(async f=>{
 const directory=join(f.root,'folder.ts');await mkdir(directory);
 let saves=0;f.document.uri.fsPath=directory;f.document.save=async()=>{saves++;return false;};
 await assert.rejects(f.runner.start(),/regular file/i);assert.equal(saves,0);
}));
test('a stalled save times out without reissuing and accepts its late receipt',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 await fixture(async f=>{
  let reply,saves=0;f.document.save=()=>{saves++;return saves===1?new Promise(resolve=>{reply=resolve;}):Promise.resolve(false);};
  let outcome;const first=f.runner.start().then(()=>outcome='unexpected',error=>outcome=error.message);
  while(!reply)await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(60000);await new Promise(resolve=>setImmediate(resolve));
  if(!outcome)f.runner.cancel();await first;assert.match(outcome,/save.*unconfirmed/i);
  await assert.rejects(f.runner.start(),/save.*unconfirmed/i);assert.equal(saves,1);
  reply(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(await f.runner.start(),false);assert.equal(saves,2);
 });
});
test('a successful save receipt cannot compile disk bytes different from the editor',()=>fixture(async f=>{
 let dispatches=0;f.document.getText=()=> 'console.log("unsaved editor");\n';f.document.save=async()=>true;
 f.api.tasks.executeTask=async()=>{dispatches++;throw Error('unexpected compilation');};
 await assert.rejects(f.runner.start(),/disk file does not match the editor content/i);assert.equal(dispatches,0);
}));
