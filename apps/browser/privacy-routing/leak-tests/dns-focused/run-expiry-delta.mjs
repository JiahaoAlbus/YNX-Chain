import assert from 'node:assert/strict';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const execute=promisify(execFile),hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const [buildPath,parent]=process.argv.slice(2);
if(!buildPath||!parent)throw Error('Usage: node run-expiry-delta.mjs /absolute/build-receipt.json /absolute/output-parent');
const build=JSON.parse(await readFile(buildPath,'utf8'));
assert.equal(build.exitCode,0);assert.equal(hash(await readFile(build.binary)),build.binarySHA256);
const runID='c-expiry-'+randomBytes(6).toString('hex'),directory=join(parent,runID);await mkdir(directory,{mode:0o700});
const receipt={schema:'P05_ABSOLUTE_EXPIRY_DELTA_V1',runID,buildPath,buildReceiptSHA256:hash(await readFile(buildPath)),fixtureSHA256:build.binarySHA256,cases:[],scope:'Only new expiry candidates, controlled futures and owned loopback TLS-stall/connection tests. Not real Nym/WebKit/NE; no previous23/14 rerun.',actualVendorRun:false,actualNEEnforcement:'NOT_RUN',productionRouteAdmission:false};
const sockets=new Set(),connections=[];
let mode='stall';
const server=net.createServer(socket=>{sockets.add(socket);const item={acceptedAt:Date.now(),bytes:0,closed:false};connections.push(item);socket.on('data',bytes=>{item.bytes+=bytes.length;});socket.on('error',()=>{});socket.once('close',()=>{item.closed=true;sockets.delete(socket);});if(mode==='marker')socket.end('P05-expiry-live\n');});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
const endpoint='127.0.0.1:'+server.address().port;
try{
  for(const action of ['expired-entry','pending-first-peer','before-deadline-secondary','held-http-013','held-http-011']){
    mode=action==='before-deadline-secondary'?'marker':'stall';
    const before=connections.length,path=join(directory,action+'.json');await writeFile(path,JSON.stringify({action,endpoint}),{mode:0o600,flag:'wx'});
    const started=Date.now();const {stdout,stderr}=await execute(build.binary,[path],{env:{PATH:'/usr/bin:/bin'},timeout:7000,maxBuffer:131072});assert.equal(stderr,'');const result=JSON.parse(stdout);const observed=connections.slice(before);assert.equal(result.resolverCalls,0);
    if(action==='expired-entry'){assert.equal(result.attempts,0);assert.equal(observed.length,0);}
    else if(action==='pending-first-peer'){assert.equal(result.attempts,1);assert.equal(result.secondFactoryInvoked,false);assert.equal(observed.length,0);}
    else if(action==='before-deadline-secondary'){assert.equal(result.attempts,2);assert.equal(result.secondConnected,true);assert.equal(observed.length,1);}
    else{assert.equal(observed.length,1);assert.equal(result.lateRetryFactories,0);assert.ok(result.requestBudgetMs<=200);assert.ok(result.startedUnixMs<result.expiresAt*1000);assert.ok(result.finishedUnixMs<=result.expiresAt*1000+250,'own deadline completion delayed');assert.ok(observed[0].bytes>0,'actual own TLS ClientHello expected');}
    receipt.cases.push({action,result,connections:observed,elapsedMilliseconds:Date.now()-started});
    await writeFile(join(directory,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600});
  }
  receipt.controlledExpiryDelta=true;
}catch(error){receipt.firstFailure=String(error.stack??error);throw error;}
finally{for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));receipt.ownedListenersClosed=true;receipt.childrenObservedExited=true;await writeFile(join(directory,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600});}
process.stdout.write(JSON.stringify({receipt:join(directory,'receipt.json'),cases:receipt.cases.length,controlledExpiryDelta:true,actualNEEnforcement:'NOT_RUN'})+'\n');
