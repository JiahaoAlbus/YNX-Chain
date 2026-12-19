// Public controls only. No service selection, no launchctl, no key access.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createConnection,createServer} from 'node:net';
import {once} from 'node:events';
import {join} from 'node:path';
import fs from 'node:fs';
import {mkdtempSync,readFileSync} from 'node:fs';
import {descriptor,mapping,command} from './process.mjs';
import {applicationRef,ack,packet,compareReply} from './lookup.mjs';
import {tool} from '../installer-1219/graph.mjs';
import {sha} from '../../commissioning/stage.mjs';
import {originalJournal,readWalletJournalRecord} from '../../../../src/wallet-client-ledger.mjs';

test('actual packaged process text mapping binds to the original Node inode; no inherited service claim',()=>{
 const pid=process.pid,exec=process.execPath;
 const raw=tool('/usr/sbin/lsof',['-nP','-a','-p',String(pid),'-d','txt','-F0Dinf']);
 const id=fs.lstatSync(exec,{bigint:true});
 mapping(raw,pid,exec,id);
 assert.throws(()=>mapping(raw,pid+1,exec,id));
 assert.throws(()=>mapping(raw,pid,exec,{dev:id.dev,ino:id.ino+1n}));
 const current=tool('/bin/ps',['-ww','-p',String(pid),'-o','pid=,ppid=,uid=,gid=,lstart=,command=']);
 assert.throws(()=>command(current,pid,process.getuid(),process.getgid()));
});
test('holder report needs one fd 3 for the exact path under the original runtime account',()=>{
 const uid=process.getuid(),ep='./iv.sock',record='p102\0u'+uid+'\0\nf3\0tunix\0n'+ep+'\0\n';
 assert.equal(descriptor(record,ep,uid),102);
 for(const data of [record+record,record.slice(0,-1),record.replace('f3','f4'),
     record.replace('unix','IPv4'),record.replace('iv.sock','previous.sock')])
  assert.throws(()=>descriptor(data,ep,uid));
 assert.throws(()=>descriptor(record,ep,uid+1));
});
const op='7'.repeat(64),ref=applicationRef(op,JSON.stringify({operationId:op,kind:'PUBLIC-CONTROL'}));
test('only lookup can go out; byte mismatch, partial response or owner change remain unresolved',async()=>{
 const tmp=mkdtempSync('./public-'),path=join(tmp,'check.sock');
 const original=JSON.stringify({operationId:op,kind:'PUBLIC-CONTROL'});
 const dir=join(fs.realpathSync(tmp),'wallet-client-applications-v1');
 const j=originalJournal(dir);
 j.claim('request',op,original);
 j.claim('sent',op,sha(original));
 const snapshot=()=>fs.readdirSync(dir).sort().map(f=>[f,sha(readFileSync(join(dir,f)))]);
 const before=snapshot();
 const requested=JSON.stringify({action:'lookup',digest:ref.digest,operationId:op});
 assert.equal(packet(ref).toString(),requested);
 assert.throws(()=>packet({...ref,digest:'1'.repeat(64)}));
 const reply=ack(ref);
 for(const [answer,failure,change] of [[reply,null,0],[reply.subarray(0,-1),'INTAKE_UNVERIFIED_RECEIPT',0],
   [Buffer.concat([reply,Buffer.from(' ')]),'INTAKE_UNVERIFIED_RECEIPT',0],
   [ack({...ref,operationId:'b'.repeat(64)}),'INTAKE_UNVERIFIED_RECEIPT',0],
   [reply,'INTAKE_CHANGED',1],[reply,'INTAKE_CHANGED',2]]){
  const seen=[],server=createServer({allowHalfOpen:true},s=>{
   const chunks=[];s.on('data',b=>chunks.push(b));s.on('error',()=>{});
   s.once('end',()=>{seen.push(Buffer.concat(chunks).toString());s.end(answer);});
  });
  server.listen(path);await once(server,'listening');
  let n=0;
  try{
   const a=compareReply(createConnection({path,allowHalfOpen:true}),ref,()=>{
    if(++n===change)throw Error('lifecycle changed');
   });
   if(failure)await assert.rejects(a,{code:failure});else assert.equal((await a).responseSHA256,sha(reply));
  }finally{server.close();await once(server,'close');}
  assert.equal(seen.length,1);assert.equal(seen[0],change===1?'':requested);
  assert.deepEqual(snapshot(),before);
  assert.equal(readWalletJournalRecord(dir,'receipt',op),null);
 }
});
test('losing the complete response waits once and never reconnects', {timeout:9000}, async()=>{
 const path=join(mkdtempSync('./loss-'),'check.sock');
 let count=0,question='';
 const clients=[];
 const server=createServer({allowHalfOpen:true},s=>{
  count++;
  clients.push(s);
  s.on('error',()=>{});
  s.on('data',b=>{question+=b.toString();});
 });
 server.listen(path); await once(server,'listening');
 try{
  await assert.rejects(compareReply(createConnection({path,allowHalfOpen:true}),ref,()=>{}),
   {code:'INTAKE_TIMEOUT'});
  assert.equal(count,1);
  assert.equal(question,packet(ref).toString());
 }finally{
  for(const peer of clients)peer.destroy();
  server.close();await once(server,'close');
 }
});
