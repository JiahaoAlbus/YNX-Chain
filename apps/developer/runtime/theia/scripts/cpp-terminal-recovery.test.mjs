import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
const require=createRequire(import.meta.url),ptyModule=require('node-pty');
const {createCppTaskIntent}=require('../../../native/ynx-cpp/src/cpp-task-intent.cjs');
const {createRecoveredTerminal}=require('../../../native/ynx-cpp/src/cpp-terminal-recovery.cjs');
const {createPtyOwner}=require('../../ynx-workbench/lib/cpp-pty-owner.cjs');
function emitter(){const listeners=new Set();return{event:fn=>{listeners.add(fn);return{dispose(){listeners.delete(fn);}};},fire:value=>{for(const fn of listeners)fn(value);},dispose:()=>listeners.clear()};}
async function waitFor(check){const deadline=Date.now()+10000;for(;;){const value=check();if(value)return value;if(Date.now()>deadline)throw Error('Timed out waiting for recovered terminal');await new Promise(resolve=>setTimeout(resolve,20));}}
test('cold recovery reconnects to the original socket when it appears after the view opens', { timeout: 5000 }, async t => {
 const base=await mkdtemp('/private/tmp/ynxpty-late-'),socket=join(base,'original.sock'),request=randomUUID(),token=randomBytes(32).toString('hex');let text='',connections=0;
 const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(value=>{text+=value;});return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation:()=>socket},{ipc:base,socketName:'original.sock',request,token});
 const server=createServer(client=>{connections++;client.once('data',data=>{const frame=JSON.parse(data.toString().trim());assert.equal(frame.request,request);assert.equal(frame.token,token);assert.equal(frame.cursor,0);client.write(JSON.stringify({op:'attached'})+'\n'+JSON.stringify({op:'output',offset:0,data:Buffer.from('ORIGINAL READY').toString('base64')})+'\n');});});
 t.after(async()=>{view.pty.close();await new Promise(resolve=>server.close(resolve));await rm(base,{recursive:true,force:true});});
 await new Promise((resolve,reject)=>server.listen(socket,resolve).once('error',reject));
 await waitFor(()=>text.includes('ORIGINAL READY'));assert.equal(connections,1);
});
test('closing an unavailable recovery view cancels its pending reconnect', async () => {
 let lookups=0;const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){return{show(){pty.open();}};}}};
 const view=createRecoveredTerminal(vscode,{terminalLocation(){lookups++;throw Error('original unavailable');}},{});
 assert.equal(lookups,1);view.pty.close();await new Promise(resolve=>setTimeout(resolve,350));assert.equal(lookups,1);
});
test('recovered terminal reconnects, accepts input, and retains output until explicit acknowledgement',{skip:process.platform!=='darwin',timeout:30000},async t=>{
 const base=await mkdtemp('/private/tmp/ynxpty-client-'),workspace=join(base,'workspace'),profile=join(base,'profile');await mkdir(workspace,{mode:0o700});await mkdir(profile,{mode:0o700});
 const root=`/private/tmp/yi-${process.getuid()}`;try{await mkdir(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}const ipc=await mkdtemp(join(root,'abcdef12-'));
 t.after(async()=>{await rm(ipc,{recursive:true,force:true});await rm(base,{recursive:true,force:true});});
 const projectId=randomUUID(),request=randomUUID(),token=randomBytes(32).toString('hex'),socketName='cpp-'+randomBytes(8).toString('hex')+'.sock',socket=join(ipc,socketName);
 await writeFile(join(profile,'ynx-local-project.json'),JSON.stringify({schemaVersion:1,workspace,profile,projectId}),{mode:0o600});const env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:workspace,YNX_LOCAL_PROFILE:profile,YNX_LOCAL_PROJECT_ID:projectId,THEIA_CONFIG_DIR:profile},journal=createCppTaskIntent(env);journal.prepare(request);journal.claimSupervisor(request);
 const owner=createPtyOwner({pty:ptyModule,command:process.execPath,args:['-e',`process.stdout.write('READY\\n');process.stdin.on('data',v=>{if(v.toString().includes('go'))process.stdout.write('WORK\\n');if(v.toString().includes('done')){process.stdout.write('FINISHED\\n');process.exit(0)}});`],cwd:workspace,env:process.env,request,token,socket,onListening:()=>journal.publishTerminal(request,{ipc,socketName,token}),onStarted:pid=>journal.recordSupervisedTarget(request,pid),onExit:value=>journal.finish(request,value),onAcknowledge:()=>journal.terminalAcknowledged(request)});
 await owner.start();let output='';const vscode={env:{language:'en'},EventEmitter:function(){return emitter();},window:{createTerminal({pty}){pty.onDidWrite(text=>{output+=text;});return{show(){pty.open({columns:80,rows:24});}};}}};
 try{
  const control=journal.listTerminals()[0],first=createRecoveredTerminal(vscode,journal,control);await waitFor(()=>output.includes('READY'));first.pty.handleInput('go\n');await waitFor(()=>output.includes('WORK'));
  first.pty.close();await waitFor(()=>!owner.attached);assert.equal(journal.listTerminals().length,1);
  output='';const second=createRecoveredTerminal(vscode,journal,control);await waitFor(()=>output.includes('READY')&&output.includes('WORK'));second.pty.handleInput('done\n');await waitFor(()=>second.ended);
  assert.match(output,/FINISHED/);assert.equal(journal.listTerminals().length,1);assert.equal(second.acknowledge(),true);await waitFor(()=>journal.listTerminals().length===0);second.pty.close();journal.assertClear();
 }finally{if(!owner.exited){owner.cancel();await waitFor(()=>owner.exited);}await owner.shutdown();}
});
