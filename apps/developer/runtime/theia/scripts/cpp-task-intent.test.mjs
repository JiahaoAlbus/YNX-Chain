import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir, realpath, rename } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const modulePath = require.resolve('../../../native/ynx-cpp/src/cpp-task-intent.cjs');
const { createCppTaskIntent } = require(modulePath);
async function fixture(t) {
 const base = await realpath(await mkdtemp(join(tmpdir(), 'ynx-cpp-intent-'))), workspace = join(base,'workspace'), profile = join(base,'profile'), projectId = randomUUID();
 await mkdir(workspace,{mode:0o700}); await mkdir(profile,{mode:0o700});
 await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});
 t.after(()=>rm(base,{recursive:true,force:true}));
 return { YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile };
}
async function fixtureTerminalPublication(env,request,inputJournalVersion=4) {
 const root=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','terminals');await mkdir(root,{mode:0o700,recursive:true});
 await writeFile(join(root,request+'.json'),JSON.stringify({version:1,projectId:env.YNX_LOCAL_PROJECT_ID,workspace:env.YNX_LOCAL_WORKSPACE,request,inputJournalVersion,token:'a'.repeat(64)}),{mode:0o600});
}
async function fixtureLegacyInput(env,request,id,version) {
 const root=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1'),inputs=join(root,'terminal-input',request),marker=join(root,'terminal-input-journals',request+'.json');await rm(join(inputs,'events.log'));
 const path=join(inputs,id+'.json'),handle=await import('node:fs/promises').then(fs=>fs.open(path,'wx',0o600));let value={version:1,projectId:env.YNX_LOCAL_PROJECT_ID,workspace:env.YNX_LOCAL_WORKSPACE,request,inputId:id};
 try{if(version===3){const stat=await handle.stat({bigint:true});value={...value,device:String(stat.dev),inode:String(stat.ino)};}await handle.writeFile(JSON.stringify(value)+(version>=2?'\nconfirmed':''));}finally{await handle.close();}
 if(version===1){const confirmations=join(root,'terminal-input-confirmed',request);await mkdir(confirmations,{recursive:true,mode:0o700});await writeFile(join(confirmations,id+'.json'),JSON.stringify(value),{mode:0o600});}
 const entry=JSON.parse(await readFile(marker,'utf8'));entry.inputJournalVersion=version;await writeFile(marker,JSON.stringify(entry));await fixtureTerminalPublication(env,request,version);
}
test('durable intent survives a cold process and blocks a new request until its exact end',async t=>{
 const env=await fixture(t), request=randomUUID(), journal=createCppTaskIntent(env);journal.assertClear();journal.prepare(request);
 const child=spawnSync(process.execPath,['-e',`const j=require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1]));try{j.assertClear();process.exit(2)}catch(e){process.stdout.write(e.message)}` ,JSON.stringify(env)],{encoding:'utf8'});
 assert.equal(child.status,0);assert.match(child.stdout,/unresolved/);assert.equal(journal.finish(randomUUID()),false);assert.throws(()=>journal.assertClear(),/unresolved/);
 journal.recordFailure(request,Error('original lost acknowledgement'));
 assert.equal(journal.finish(request),true);journal.assertClear();
 const directory=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1');
 assert.equal(JSON.parse(await readFile(join(directory,'failures',request+'.json'),'utf8')).message,'original lost acknowledgement');
 assert.equal(JSON.parse(await readFile(join(directory,'history',request+'.json'),'utf8')).outcome,'ended');
 assert.throws(()=>journal.recordFailure(request,Error('different later error')),/differs/);
 assert.throws(()=>journal.prepare(request),/already used/);journal.assertClear();
 journal.prepare(randomUUID());assert.throws(()=>journal.assertClear(),/unresolved/);
});
test('terminal input intent survives a cold process until the original receipt is recorded',async t=>{
 const env=await fixture(t),request=randomUUID(),input=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);journal.terminalInputRecord(request,input,false);
 const verify=`const j=require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1]));try{j.terminalAcknowledged(process.argv[2],'a'.repeat(64));process.exit(2)}catch(e){process.stdout.write(e.message)}`;
 const pending=spawnSync(process.execPath,['-e',verify,JSON.stringify(env),request],{encoding:'utf8'});assert.equal(pending.status,0);assert.match(pending.stdout,/input outcome is unknown/i);
 journal.terminalInputRecord(request,input,true);await fixtureTerminalPublication(env,request);journal.terminalAcknowledged(request,'a'.repeat(64));assert.equal(journal.finish(request),true);
});
test('another process cannot retire a fully confirmed original terminal',async t=>{
 const env=await fixture(t),request=randomUUID(),input=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);journal.terminalInputRecord(request,input,false);journal.terminalInputRecord(request,input,true);await fixtureTerminalPublication(env,request);
 const source=`const j=require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1]));try{j.terminalAcknowledged(process.argv[2],'a'.repeat(64));process.exit(2)}catch(e){process.stdout.write(e.message)}`;
 const other=spawnSync(process.execPath,['-e',source,JSON.stringify(env),request],{encoding:'utf8'});assert.equal(other.status,0);assert.match(other.stdout,/supervisor ownership changed/i);
 journal.terminalAcknowledged(request,'a'.repeat(64));assert.equal(journal.finish(request),true);
});
test('another process cannot infer terminal input status from a complete-looking log',async t=>{
 const env=await fixture(t),request=randomUUID(),input=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);journal.terminalInputRecord(request,input,false);journal.terminalInputRecord(request,input,true);await fixtureTerminalPublication(env,request);
 assert.equal(journal.terminalInputNeedsReview(request),false);const source=`const j=require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1]));process.stdout.write(String(j.terminalInputNeedsReview(process.argv[2])));`;
 const other=spawnSync(process.execPath,['-e',source,JSON.stringify(env),request],{encoding:'utf8'});assert.equal(other.status,0);assert.equal(other.stdout,'true');assert.throws(()=>journal.assertClear(),/unresolved/i);
});
test('a reused supervisor PID without its original process identity cannot retire a terminal',async t=>{
 const env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);await fixtureTerminalPublication(env,request);
 const path=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','active','supervisor','owner.json'),owner=JSON.parse(await readFile(path,'utf8'));assert.equal(owner.pid,process.pid);owner.ownerNonce='0'.repeat(64);await writeFile(path,JSON.stringify(owner));
 assert.throws(()=>journal.terminalAcknowledged(request,'a'.repeat(64)),/supervisor ownership changed/i);await assert.rejects(readFile(join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','terminal-closed',request+'.json')),{code:'ENOENT'});
});
test('a cold process cannot retire a rewritten input log after the original owner dies',async t=>{
 const env=await fixture(t),request=randomUUID(),first=randomUUID(),second=randomUUID(),source=`const j=require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1]));j.prepare(process.argv[2]);j.claimSupervisor(process.argv[2]);j.initializeTerminalInputJournal(process.argv[2]);j.terminalInputRecord(process.argv[2],process.argv[3],false);j.terminalInputRecord(process.argv[2],process.argv[4],false);process.stdout.write('ready\\n');setInterval(()=>{},1000);`;
 const owner=spawn(process.execPath,['-e',source,JSON.stringify(env),request,first,second],{stdio:['ignore','pipe','pipe']}),exited=new Promise(resolve=>owner.once('exit',resolve));
 try{await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('original owner did not publish inputs')),5000);owner.stdout.once('data',()=>{clearTimeout(timer);resolve();});owner.once('error',error=>{clearTimeout(timer);reject(error);});});await fixtureTerminalPublication(env,request);
  const path=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','terminal-input',request,'events.log'),before=await readFile(path,'utf8'),rewritten=`I ${first}\nC ${first}\n`;assert.equal(Buffer.byteLength(before),Buffer.byteLength(rewritten));await writeFile(path,rewritten);owner.kill('SIGKILL');await exited;
  assert.throws(()=>createCppTaskIntent(env).terminalAcknowledged(request,'a'.repeat(64)),/supervisor ownership changed/i);assert.equal(await readFile(path,'utf8'),rewritten);await assert.rejects(readFile(join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','terminal-closed',request+'.json')),{code:'ENOENT'});
 }finally{if(owner.exitCode===null&&owner.signalCode===null){owner.kill('SIGKILL');await exited;}}
});
test('a killed original input owner cannot turn its pending input into retirement',async t=>{
 const env=await fixture(t),request=randomUUID(),input=randomUUID(),source=`const j=require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1]));j.prepare(process.argv[2]);j.claimSupervisor(process.argv[2]);j.initializeTerminalInputJournal(process.argv[2]);j.terminalInputRecord(process.argv[2],process.argv[3],false);process.stdout.write('recorded\\n');setInterval(()=>{},1000);`;
 const owner=spawn(process.execPath,['-e',source,JSON.stringify(env),request,input],{stdio:['ignore','pipe','pipe']}),exited=new Promise(resolve=>owner.once('exit',resolve));
 try{await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('input owner did not publish its intent')),5000);owner.stdout.once('data',data=>{clearTimeout(timer);String(data).includes('recorded')?resolve():reject(Error('unexpected input owner output'));});owner.once('error',error=>{clearTimeout(timer);reject(error);});});owner.kill('SIGKILL');await exited;
  const reopened=createCppTaskIntent(env);assert.throws(()=>reopened.terminalAcknowledged(request,'a'.repeat(64)),/input outcome is unknown/i);assert.throws(()=>reopened.assertClear(),/unresolved/i);
 }finally{if(owner.exitCode===null&&owner.signalCode===null){owner.kill('SIGKILL');await exited;}}
});
test('real PTY input intent survives its owning process being killed before acknowledgement',{skip:process.platform!=='darwin',timeout:15000},async t=>{
 const env=await fixture(t),request=randomUUID(),token=randomBytes(32).toString('hex'),socket=join(env.YNX_LOCAL_PROFILE,'pty.sock'),ownerModule=require.resolve('../../ynx-workbench/lib/cpp-pty-owner.cjs'),ptyModule=require.resolve('node-pty');
 const source=`const j=require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1])),r=process.argv[2],s=process.argv[3],token=process.argv[4];j.prepare(r);j.claimSupervisor(r);const owner=require(${JSON.stringify(ownerModule)}).createPtyOwner({pty:require(${JSON.stringify(ptyModule)}),command:process.execPath,args:['-e',"process.stdin.once('data',()=>setTimeout(()=>process.exit(0),300));setTimeout(()=>process.exit(0),5000).unref();"],cwd:process.env.HOME,env:process.env,request:r,token,socket:s,onListening:()=>j.initializeTerminalInputJournal(r),onStarted:pid=>j.recordSupervisedTarget(r,pid),onExit:value=>j.finish(r,value),onInput:id=>j.terminalInputRecord(r,id,false),onInputObserved:id=>j.terminalInputRecord(r,id,true),onAcknowledge:()=>j.terminalAcknowledged(r,token)});owner.start().then(()=>process.send({ready:true})).catch(e=>{console.error(e);process.exit(1)});`;
 const owner=spawn(process.execPath,['-e',source,JSON.stringify(env),request,socket,token],{stdio:['ignore','ignore','pipe','ipc']}),exited=new Promise(resolve=>owner.once('exit',resolve));let connection;
 try {
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('original PTY owner did not start')),7000);owner.once('message',()=>{clearTimeout(timer);resolve();});owner.once('error',error=>{clearTimeout(timer);reject(error);});owner.once('exit',()=>{clearTimeout(timer);reject(Error('original PTY owner exited before startup'));});});
  connection=createConnection(socket);let buffer='';const accepted=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('original PTY did not accept the input')),5000);connection.setEncoding('utf8');connection.on('error',reject);connection.on('data',chunk=>{buffer+=chunk;for(let at;(at=buffer.indexOf('\n'))>=0;){const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(frame.op==='attached')connection.write(JSON.stringify({op:'input',sequence:1,data:'owned test input\n'})+'\n');if(frame.op==='input-accepted'){clearTimeout(timer);resolve();}}});connection.once('connect',()=>connection.write(JSON.stringify({op:'attach',request,token,cursor:0})+'\n'));});
  await accepted;owner.kill('SIGKILL');await exited;connection.destroy();
  const reopened=createCppTaskIntent(env),root=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1');assert.equal((await readdir(join(root,'terminal-input',request))).length,1);assert.throws(()=>reopened.terminalAcknowledged(request,'a'.repeat(64)),/input outcome is unknown/i);assert.throws(()=>reopened.assertClear(),/unresolved/i);
 }finally{connection?.destroy();if(owner.exitCode===null&&owner.signalCode===null){owner.kill('SIGKILL');await exited;}}
});
for(const missing of ['marker','input directory'])test('missing '+missing+' never proves a terminal input journal empty',async t=>{
 const env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);
 const root=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1'),path=missing==='marker'?join(root,'terminal-input-journals',request+'.json'):join(root,'terminal-input',request);
 await rm(path,{recursive:true});assert.throws(()=>createCppTaskIntent(env).terminalAcknowledged(request,'a'.repeat(64)),/input journal is unavailable/i);assert.throws(()=>createCppTaskIntent(env).assertClear(),/unresolved/i);
});
test('terminal input capacity is checked before a new original input is recorded',async t=>{
 const source=(await readFile(modulePath,'utf8')).replace('const MAX_TERMINAL_INPUT_LOG_BYTES = 32 * 1024 * 1024;','const MAX_TERMINAL_INPUT_LOG_BYTES = 156;');
 assert.match(source,/MAX_TERMINAL_INPUT_LOG_BYTES = 156;/);const injected=new Module(modulePath);injected.filename=modulePath;injected.paths=Module._nodeModulePaths(dirname(modulePath));injected._compile(source,modulePath);
 const env=await fixture(t),request=randomUUID(),ids=[randomUUID(),randomUUID(),randomUUID()],journal=injected.exports.createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);
 for(const id of ids.slice(0,2)){journal.terminalInputRecord(request,id,false);journal.terminalInputRecord(request,id,true);}
 assert.throws(()=>journal.terminalInputRecord(request,ids[0],false),/identity was reused/i);
 assert.throws(()=>journal.terminalInputRecord(request,ids[2],false),/input was not sent/i);
 const root=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','terminal-input',request);assert.deepEqual(await readdir(root),['events.log']);assert.equal(await readFile(join(root,'events.log'),'utf8'),ids.slice(0,2).map(id=>`I ${id}\nC ${id}\n`).join(''));
 await fixtureTerminalPublication(env,request);journal.terminalAcknowledged(request,'a'.repeat(64));assert.equal(journal.finish(request),true);
});
test('terminal input log reserves confirmation space for every pending input',async t=>{
 const source=(await readFile(modulePath,'utf8')).replace('const MAX_TERMINAL_INPUT_LOG_BYTES = 32 * 1024 * 1024;','const MAX_TERMINAL_INPUT_LOG_BYTES = 156;');assert.match(source,/MAX_TERMINAL_INPUT_LOG_BYTES = 156;/);
 const injected=new Module(modulePath);injected.filename=modulePath;injected.paths=Module._nodeModulePaths(dirname(modulePath));injected._compile(source,modulePath);
 const env=await fixture(t),request=randomUUID(),ids=[randomUUID(),randomUUID(),randomUUID()],journal=injected.exports.createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);
 journal.terminalInputRecord(request,ids[0],false);journal.terminalInputRecord(request,ids[1],false);assert.throws(()=>journal.terminalInputRecord(request,ids[2],false),/input was not sent/i);
 journal.terminalInputRecord(request,ids[0],true);journal.terminalInputRecord(request,ids[1],true);await fixtureTerminalPublication(env,request);journal.terminalAcknowledged(request,'a'.repeat(64));assert.equal(journal.finish(request),true);
});
for(const variant of ['valid','invalid boundary','truncated tail'])test('terminal input log '+variant+' across a read boundary',async t=>{
 const env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);await fixtureTerminalPublication(env,request);
 const ids=Array.from({length:513},()=>randomUUID()),lines=ids.flatMap(id=>[`I ${id}\n`,`C ${id}\n`]);if(variant==='invalid boundary')lines[1023]='X '+ids[511]+'\n';let bytes=lines.join('');if(variant==='truncated tail')bytes=bytes.slice(0,-1);
 const path=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','terminal-input',request,'events.log');await writeFile(path,bytes);const reopened=createCppTaskIntent(env);
 if(variant==='valid'){reopened.terminalAcknowledged(request,'a'.repeat(64));assert.equal(journal.finish(request),true);}else{assert.throws(()=>reopened.terminalAcknowledged(request,'a'.repeat(64)),variant==='truncated tail'?/incomplete/i:/invalid/i);assert.equal(await readFile(path,'utf8'),bytes);}
});
test('terminal input log validation handles short reads without losing records',async t=>{
 const native=require('node:fs'),injected=new Module(modulePath);injected.filename=modulePath;injected.paths=Module._nodeModulePaths(dirname(modulePath));const baseRequire=injected.require;
 injected.require=function(name){if(name==='node:fs')return {...native,readSync(fd,buffer,offset,length,position){return native.readSync(fd,buffer,offset,Math.min(length,7),position);}};return baseRequire.call(this,name);};injected._compile(await readFile(modulePath,'utf8'),modulePath);
 const env=await fixture(t),request=randomUUID(),id=randomUUID(),journal=injected.exports.createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);journal.terminalInputRecord(request,id,false);journal.terminalInputRecord(request,id,true);await fixtureTerminalPublication(env,request);
 journal.terminalAcknowledged(request,'a'.repeat(64));assert.equal(journal.finish(request),true);
});
test('a partially written terminal input confirmation remains unknown',async t=>{
 const env=await fixture(t),request=randomUUID(),id=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);journal.terminalInputRecord(request,id,false);
 const path=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','terminal-input',request,'events.log');await writeFile(path,(await readFile(path,'utf8'))+'C '+id.slice(0,8));
 assert.throws(()=>createCppTaskIntent(env).terminalAcknowledged(request,'a'.repeat(64)),/log is incomplete/i);assert.throws(()=>journal.assertClear(),/unresolved/i);
});
test('same-size changes to a live original terminal input log are refused',async t=>{
 const env=await fixture(t),request=randomUUID(),first=randomUUID(),second=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);journal.terminalInputRecord(request,first,false);journal.terminalInputRecord(request,second,false);
 const path=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','terminal-input',request,'events.log'),original=await readFile(path,'utf8');await writeFile(path,`I ${first}\nC ${first}\n`);assert.equal((await readFile(path)).length,Buffer.byteLength(original));
 assert.throws(()=>journal.terminalInputRecord(request,first,true),/log changed/i);assert.throws(()=>journal.terminalAcknowledged(request,'a'.repeat(64)),/log changed/i);assert.equal(await readFile(path,'utf8'),`I ${first}\nC ${first}\n`);
});
for(const forged of ['duplicate confirmation','unmatched confirmation'])test('terminal log rejects '+forged,async t=>{
 const env=await fixture(t),request=randomUUID(),id=randomUUID(),other=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);journal.terminalInputRecord(request,id,false);journal.terminalInputRecord(request,id,true);
 const path=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','terminal-input',request,'events.log'),original=await readFile(path,'utf8');await writeFile(path,original+'C '+(forged==='duplicate confirmation'?id:other)+'\n');
 assert.throws(()=>createCppTaskIntent(env).terminalAcknowledged(request,'a'.repeat(64)),/log is invalid/i);assert.equal(await readFile(path,'utf8'),original+'C '+(forged==='duplicate confirmation'?id:other)+'\n');
});
for(const afterConfirmation of [false,true])test('replaced terminal input record cannot be '+(afterConfirmation?'retired':'confirmed'),async t=>{
 const env=await fixture(t),request=randomUUID(),id=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);journal.terminalInputRecord(request,id,false);if(afterConfirmation)journal.terminalInputRecord(request,id,true);
 const path=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','terminal-input',request,'events.log'),original=join(env.YNX_LOCAL_PROFILE,'original-input'),bytes=await readFile(path);await rename(path,original);await writeFile(path,bytes,{mode:0o600});
 if(!afterConfirmation)assert.throws(()=>journal.terminalInputRecord(request,id,true),/file identity changed/i);
 assert.throws(()=>createCppTaskIntent(env).terminalAcknowledged(request,'a'.repeat(64)),/file identity changed/i);assert.deepEqual(await readFile(path),bytes);assert.deepEqual(await readFile(original),bytes);
});
for(const version of [1,2,3])test('version '+version+' terminal input records remain readable after upgrade',async t=>{
 const env=await fixture(t),request=randomUUID(),id=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);await fixtureLegacyInput(env,request,id,version);
 createCppTaskIntent(env).terminalAcknowledged(request,'a'.repeat(64));assert.equal(journal.finish(request),true);
});
test('a published terminal cannot downgrade its input journal version',async t=>{
 const env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);
 const root=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1'),marker=join(root,'terminal-input-journals',request+'.json'),value=JSON.parse(await readFile(marker,'utf8'));await mkdir(join(root,'terminals'),{mode:0o700});await writeFile(join(root,'terminals',request+'.json'),JSON.stringify({version:1,projectId:env.YNX_LOCAL_PROJECT_ID,workspace:env.YNX_LOCAL_WORKSPACE,request,inputJournalVersion:4}),{mode:0o600});
 value.inputJournalVersion=2;await writeFile(marker,JSON.stringify(value));assert.throws(()=>journal.terminalAcknowledged(request,'a'.repeat(64)),/journal version changed/i);
});
test('missing or invalid original terminal publication cannot authorize retirement',async t=>{
 const env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);journal.initializeTerminalInputJournal(request);
 assert.throws(()=>journal.assertTerminalInputSettled(request,true,'a'.repeat(64)),/publication is unavailable/i);assert.throws(()=>journal.terminalAcknowledged(request,'a'.repeat(64)),/publication is unavailable/i);
 await fixtureTerminalPublication(env,request);assert.throws(()=>journal.terminalAcknowledged(request,'b'.repeat(64)),/publication is unavailable/i);const path=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','terminals',request+'.json'),record=JSON.parse(await readFile(path,'utf8'));record.token='invalid';await writeFile(path,JSON.stringify(record));
 assert.throws(()=>journal.terminalAcknowledged(request,'a'.repeat(64)),/publication is unavailable/i);await assert.rejects(readFile(join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','terminal-closed',request+'.json')),{code:'ENOENT'});assert.equal(JSON.parse(await readFile(path,'utf8')).token,'invalid');
});
test('a partial or damaged record remains blocked and is never inferred complete',async t=>{
 const env=await fixture(t),journal=createCppTaskIntent(env),request=randomUUID();journal.prepare(request);
 const path=join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','active','intent.json');await writeFile(path,'{');
 assert.throws(()=>journal.finish(request));assert.throws(()=>journal.assertClear(),/unresolved/);assert.equal(await readFile(path,'utf8'),'{');
});
test('changed project binding is refused without altering its original intent',async t=>{
 const env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);
 await writeFile(join(env.YNX_LOCAL_PROFILE,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace:env.YNX_LOCAL_WORKSPACE,profile:env.YNX_LOCAL_PROFILE,projectId:randomUUID()}));
 assert.throws(()=>journal.finish(request),/binding changed/);assert.throws(()=>journal.assertClear(),/binding changed/);
});
test('a late original launch error is preserved without touching a newer active task',async t=>{
 const env=await fixture(t),journal=createCppTaskIntent(env),old=randomUUID(),next=randomUUID();journal.prepare(old);journal.finish(old);journal.prepare(next);
 journal.recordFailure(old,Error('late original cause'));
 assert.equal(JSON.parse(await readFile(join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','failures',old+'.json'),'utf8')).message,'late original cause');
 assert.throws(()=>journal.assertClear(),/unresolved/);assert.equal(journal.finish(next),true);
});
test('the core workbench retains its project record across a changed session id',async t=>{
 const local=await fixture(t),request=randomUUID(),core={YNX_CORE_WORKSPACE:local.YNX_LOCAL_WORKSPACE,THEIA_CONFIG_DIR:local.THEIA_CONFIG_DIR,YNX_CORE_SESSION_ID:randomUUID()};
 createCppTaskIntent(core).prepare(request);
 const reopened=createCppTaskIntent({...core,YNX_CORE_SESSION_ID:randomUUID()});assert.throws(()=>reopened.assertClear(),/unresolved/);
 assert.equal(reopened.finish(request),true);reopened.assertClear();
});
test('a live child after its launching host exits leaves the original request blocked',async t=>{
 const env=await fixture(t),request=randomUUID();
 const source=`const {spawn}=require('node:child_process');require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1])).prepare(process.argv[2]);const child=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{detached:true,stdio:'ignore'});child.unref();process.stdout.write(String(child.pid));`;
 const host=spawnSync(process.execPath,['-e',source,JSON.stringify(env),request],{encoding:'utf8'});assert.equal(host.status,0);const pid=Number(host.stdout);assert.ok(Number.isInteger(pid)&&pid>0);
 try { process.kill(pid,0); const reopened=createCppTaskIntent(env);assert.throws(()=>reopened.assertClear(),/unresolved/); }
 finally { try { process.kill(pid,'SIGTERM'); } catch(error) { if(error.code!=='ESRCH') throw error; } }
 // A process signal is not an authoritative task-end receipt.
 assert.throws(()=>createCppTaskIntent(env).assertClear(),/unresolved/);
});
test('a killed synthetic backend cannot turn its still-live original child into a retry',async t=>{
 const env=await fixture(t),request=randomUUID();
 const source=`const {spawn}=require('node:child_process');require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1])).prepare(process.argv[2]);const child=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{detached:true,stdio:'ignore'});child.unref();process.stdout.write(String(child.pid)+'\\n');setTimeout(()=>{},30000);`;
 const backend=spawn(process.execPath,['-e',source,JSON.stringify(env),request],{stdio:['ignore','pipe','pipe']}),exited=new Promise(resolve=>backend.once('exit',resolve));let taskPid;
 try {
  taskPid=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('backend did not create its controlled task')),5000);backend.stdout.once('data',bytes=>{clearTimeout(timer);resolve(Number(bytes.toString().trim()));});backend.once('error',error=>{clearTimeout(timer);reject(error);});});
  assert.ok(Number.isSafeInteger(taskPid)&&taskPid>1);backend.kill('SIGKILL');await exited;process.kill(taskPid,0);
  assert.throws(()=>createCppTaskIntent(env).assertClear(),/unresolved/);
 } finally { if(backend.exitCode===null&&backend.signalCode===null){backend.kill('SIGKILL');await exited;}if(taskPid)try{process.kill(taskPid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;} }
 assert.throws(()=>createCppTaskIntent(env).assertClear(),/unresolved/);
});
test('the backend and extension ship exactly the same intent contract',async()=>{
 const backend=new URL('../../ynx-workbench/lib/cpp-task-intent.cjs',import.meta.url);assert.deepEqual(await readFile(modulePath),await readFile(backend));
});
test('a real backend ProcessTask end resolves the original record even without a plugin host',async t=>{
 require('reflect-metadata');const {TaskServerImpl}=require('@theia/task/lib/node/task-server'),{TaskManager}=require('@theia/task/lib/node/task-manager'),{ProcessTask}=require('@theia/task/lib/node/process/process-task');
 const {install}=require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js'),env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);install(TaskServerImpl.prototype,{env});
 const logger={debug(){},info(){},warn(){},error(){}};const manager=new TaskManager(logger),server=new TaskServerImpl();server.logger=logger;server.taskManager=manager;
 server.clients=[];server.fireTaskExitedEvent({config:{__ynxExecutionRequest:request,_scope:'file:///unrelated'},taskId:900},{});assert.throws(()=>journal.assertClear(),/unresolved/);
 let finish;const ended=new Promise(resolve=>finish=resolve);server.clients=[{onTaskCreated(){},onDidStartTaskProcess(){},onDidEndTaskProcess(){},onTaskExit(){finish();}}];
 server.runnerRegistry={getRunner:()=>({run:async config=>{
  const child=spawn('/usr/bin/false',[],{stdio:['ignore','pipe','pipe']}),listeners=new Set();
  const process={id:73,pid:child.pid,outputStream:child.stdout,onClose:fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};},kill:()=>child.kill()};
  const task=new ProcessTask(manager,logger,{process,config,command:'/usr/bin/false',context:'test',label:'build'});
  child.on('close',(code,signal)=>{for(const fn of [...listeners])fn({code,signal});});return task;
 }})};
 await server.run({type:'process',executionType:'process',label:'build',_scope:pathToFileURL(env.YNX_LOCAL_WORKSPACE).toString(),__ynxExecutionRequest:request},'test');
 await ended;journal.assertClear();assert.equal(manager.tasks.size,0);server.dispose();
});
test('an unreadable original record never suppresses the backend task-end notification',async t=>{
 const {install}=require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js'),env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);
 await writeFile(join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','active','intent.json'),'{');
 let forwarded=0,logged=0;const prototype={fireTaskExitedEvent(){forwarded++;}};install(prototype,{env});
 prototype.fireTaskExitedEvent.call({logger:{error(){logged++;}},taskManager:{getTasks:()=>[]}},{taskId:1,config:{_scope:pathToFileURL(env.YNX_LOCAL_WORKSPACE).toString(),__ynxExecutionRequest:request}},{});
 assert.equal(forwarded,1);assert.equal(logged,1);assert.throws(()=>journal.assertClear(),/unresolved/);
});
for(const kind of ['throw','reject'])for(const supervised of [false,true])test(`a diagnostic ${kind} preserves the original ${supervised?'supervised':'ordinary'} task failure and end notification`,async t=>{
 const {install}=require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js'),env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);
 await writeFile(join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','active','intent.json'),'{');
 const original=Error('original launch failed'),logs=[],prototype={async run(){throw original;},fireTaskExitedEvent(){logs.push('forwarded');}};install(prototype,{env});
 const server=Object.assign(Object.create(prototype),{logger:{error(){logs.push('logged');if(kind==='throw')throw Error('diagnostic failed');return Promise.reject(Error('diagnostic failed'));}},taskManager:{getTasks:()=>[]}});
 const config={_scope:pathToFileURL(env.YNX_LOCAL_WORKSPACE).toString(),__ynxExecutionRequest:request,...(supervised?{__ynxCppSupervision:1}:{})};
 await assert.rejects(server.run(config),error=>error===original);
 server.fireTaskExitedEvent({taskId:1,config:{...config,__ynxCppSupervision:undefined}},{});await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(logs,supervised?['logged','logged','forwarded']:['logged','forwarded']);assert.throws(()=>journal.assertClear(),/unresolved/);
});
test('the backend keeps the original record while a duplicate request is still running',async t=>{
 const {install}=require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js'),env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);
 let running=[{options:{config:{__ynxExecutionRequest:request}}}],forwarded=0;
 const prototype={fireTaskExitedEvent(){forwarded++;}};install(prototype,{env});
 const server={logger:{error(){}},taskManager:{getTasks:()=>running}},event={taskId:1,config:{_scope:pathToFileURL(env.YNX_LOCAL_WORKSPACE).toString(),__ynxExecutionRequest:request}};
 prototype.fireTaskExitedEvent.call(server,event,{});assert.throws(()=>journal.assertClear(),/unresolved/);
 running=[];event.taskId=2;prototype.fireTaskExitedEvent.call(server,event,{});journal.assertClear();assert.equal(forwarded,2);
});
test('a pending duplicate launch cannot be cleared by the first task end',async t=>{
 const {install}=require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js'),env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);
 const pending=[];const prototype={run(){return new Promise(resolve=>pending.push(resolve));},fireTaskExitedEvent(){}};install(prototype,{env});
 const server={logger:{error(){}},taskManager:{getTasks:()=>[]}},config={_scope:pathToFileURL(env.YNX_LOCAL_WORKSPACE).toString(),__ynxExecutionRequest:request};
 const first=prototype.run.call(server,config),second=prototype.run.call(server,config);
 prototype.fireTaskExitedEvent.call(server,{taskId:1,config},{});pending[0]({taskId:1});await first;assert.throws(()=>journal.assertClear(),/unresolved/);
 pending[1]({taskId:2});await second;assert.throws(()=>journal.assertClear(),/unresolved/);
 prototype.fireTaskExitedEvent.call(server,{taskId:1,config},{});assert.throws(()=>journal.assertClear(),/unresolved/);
 prototype.fireTaskExitedEvent.call(server,{taskId:2,config},{});journal.assertClear();
});
test('an uncertain backend launch error cannot be cleared by another matching task end',async t=>{
 const {install}=require('../../ynx-workbench/lib/cpp-task-end-reconciliation.js'),env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);
 const prototype={async run(){throw Error('launch response unknown');},fireTaskExitedEvent(){}};install(prototype,{env});
 const server={logger:{error(){}},taskManager:{getTasks:()=>[]}},config={_scope:pathToFileURL(env.YNX_LOCAL_WORKSPACE).toString(),__ynxExecutionRequest:request};
 await assert.rejects(prototype.run.call(server,config),/launch response unknown/);
 assert.equal(JSON.parse(await readFile(join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','backend-failures',request+'.json'),'utf8')).message,'launch response unknown');
 assert.throws(()=>createCppTaskIntent(env).assertClear(),/First failure: launch response unknown/);
 prototype.fireTaskExitedEvent.call(server,{taskId:9,config},{});assert.throws(()=>journal.assertClear(),/unresolved/);
});
test('a host killed during intent creation leaves a blocking record',async t=>{
 const env=await fixture(t),request=randomUUID();
 const source=`const fs=require('node:fs'),j=require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1]));fs.writeFileSync=()=>process.kill(process.pid,'SIGKILL');j.prepare(process.argv[2]);`;
 const host=spawnSync(process.execPath,['-e',source,JSON.stringify(env),request]);assert.equal(host.signal,'SIGKILL');
 assert.throws(()=>createCppTaskIntent(env).assertClear(),/unresolved/);
});
test('a host killed after durable completion is reconciled without losing the original record',async t=>{
 const env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);
 const source=`const fs=require('node:fs'),j=require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1]));fs.renameSync=()=>process.kill(process.pid,'SIGKILL');j.finish(process.argv[2]);`;
 const host=spawnSync(process.execPath,['-e',source,JSON.stringify(env),request]);assert.equal(host.signal,'SIGKILL');
 createCppTaskIntent(env).assertClear();
 const archived=JSON.parse(await readFile(join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','history',request+'.json'),'utf8'));assert.equal(archived.outcome,'ended');
 assert.equal(JSON.parse(await readFile(join(env.YNX_LOCAL_PROFILE,'ynx-cpp-task-intent-v1','retired',request,'intent.json'),'utf8')).request,request);
});
test('concurrent cold recoverers cannot retire or overwrite a later request',async t=>{
 const env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);
 const crash=`const fs=require('node:fs'),j=require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1]));fs.renameSync=()=>process.kill(process.pid,'SIGKILL');j.finish(process.argv[2]);`;
 assert.equal(spawnSync(process.execPath,['-e',crash,JSON.stringify(env),request]).signal,'SIGKILL');
 const recover=`const j=require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1]));try{j.assertClear()}catch(e){if(!/unresolved/.test(e.message))throw e}`;
 const children=Array.from({length:4},()=>new Promise((resolve,reject)=>{const child=spawn(process.execPath,['-e',recover,JSON.stringify(env)],{stdio:['ignore','ignore','pipe']});let errors='';child.stderr.on('data',chunk=>errors+=chunk);child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error(errors||String(code))));}));
 await Promise.all(children);journal.assertClear();const next=randomUUID();journal.prepare(next);
 assert.equal(journal.finish(request),false);assert.throws(()=>journal.assertClear(),/unresolved/);assert.equal(journal.finish(next),true);
});
test('a live finisher keeps its lock until it exits, then the durable end is recovered',async t=>{
 const env=await fixture(t),request=randomUUID(),journal=createCppTaskIntent(env);journal.prepare(request);
 const source=`const fs=require('node:fs'),j=require(${JSON.stringify(modulePath)}).createCppTaskIntent(JSON.parse(process.argv[1]));fs.renameSync=()=>{process.stdout.write('READY\\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10000);process.exit(2)};j.finish(process.argv[2]);`;
 const child=spawn(process.execPath,['-e',source,JSON.stringify(env),request],{stdio:['ignore','pipe','pipe']});
 const ended=new Promise(resolve=>child.once('exit',resolve));
 try {
  await new Promise((resolve,reject)=>{let timer=setTimeout(()=>reject(Error('finisher did not reach archive')),5000);child.stdout.once('data',()=>{clearTimeout(timer);resolve();});child.once('error',error=>{clearTimeout(timer);reject(error);});});
  assert.throws(()=>journal.assertClear(),/unresolved/);
 } finally { child.kill('SIGKILL');await ended; }
 createCppTaskIntent(env).assertClear();
});
test('the local sandbox policy permits journal persistence with the host Node closure',{skip:process.platform!=='darwin'},async t=>{
 const {localProjectContext,localWorkbenchEnvironment,localWorkbenchSandboxPolicy}=await import('../../../desktop/local-workbench.mjs');
 const base=await realpath(await mkdtemp(join(tmpdir(),'ynx-cpp-sandbox-'))),workspace=join(base,'project');await mkdir(workspace,{mode:0o700});t.after(()=>rm(base,{recursive:true,force:true}));
 const context=await localProjectContext({supportRoot:join(base,'support'),projectDirectory:workspace});
 const fixtureModule=join(workspace,'cpp-task-intent.cjs');await writeFile(fixtureModule,await readFile(modulePath));
 // The test host's Homebrew Node links sibling Homebrew libraries. The real
 // packaged runtime is self-contained under its own admitted runtime root.
 const testRuntime=process.execPath.startsWith('/opt/homebrew/')?'/opt/homebrew':process.execPath.startsWith('/usr/local/Cellar/')?'/usr/local':dirname(dirname(process.execPath));
 const input={node:process.execPath,lockHelper:'/usr/bin/true',runtime:{root:testRuntime},context,plugins:workspace,port:43871};
 const env=localWorkbenchEnvironment(input),policy=localWorkbenchSandboxPolicy(input),request=randomUUID();
 const source=`const j=require(${JSON.stringify(fixtureModule)}).createCppTaskIntent(process.env);j.assertClear();j.prepare(process.argv[1]);j.finish(process.argv[1]);j.assertClear();`;
 const run=spawnSync('/usr/bin/sandbox-exec',['-p',policy,process.execPath,'-e',source,request],{cwd:workspace,env,encoding:'utf8',timeout:10000});
 assert.equal(run.status,0,run.stderr||String(run.error));
 const receipt=JSON.parse(await readFile(join(context.profile,'ynx-cpp-task-intent-v1','history',request+'.json'),'utf8'));assert.equal(receipt.outcome,'ended');
});
