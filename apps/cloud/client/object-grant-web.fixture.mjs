import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {observeOriginalAccessReceipt} from '../web/access-original-observation.js';
let input='';for await(const chunk of process.stdin)input+=chunk;
const {base,token,account,target,objectID,root,stage}=JSON.parse(input),receiptPath=join(root,'grant.json'),cli=fileURLToPath(new URL('./cloud.mjs',import.meta.url));
if(stage==='denied'){
 const before=await readFile(receiptPath),receipt=JSON.parse(before);
 const read=spawnSync(process.execPath,[cli,'grant-observe',receiptPath],{env:{PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,YNX_CLOUD_API:base,YNX_CLOUD_LOCAL_HTTP:'1',YNX_CLOUD_TOKEN:token},encoding:'utf8',timeout:30000});
 assert.equal(read.status,1,read.stderr);assert.equal(JSON.parse(read.stderr).outcome,'UNKNOWN');
 await assert.rejects(observeOriginalAccessReceipt(receipt,{endpoint:base,token,account,objectID},()=>true),/UNKNOWN/);
 assert.deepEqual(await readFile(receiptPath),before);process.stdout.write(JSON.stringify({stage,requestID:receipt.requestID,state:receipt.state}));process.exit(0);
}
if(stage==='cold'){
 const before=await readFile(receiptPath);
 const read=spawnSync(process.execPath,[cli,'grant-observe',receiptPath],{env:{PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,YNX_CLOUD_API:base,YNX_CLOUD_LOCAL_HTTP:'1',YNX_CLOUD_TOKEN:token},encoding:'utf8',timeout:30000});
 assert.equal(read.status,0,read.stderr);const view=JSON.parse(read.stdout);assert.equal(view.outcome,'COMMITTED');assert.equal(view.currentAccess,'NOT_ASSERTED');assert.equal(view.selection.role,'editor');assert.deepEqual(await readFile(receiptPath),before);
}
const result=spawnSync(process.execPath,[cli,'grant-original',objectID,target,'editor','2099-01-01T00:00:00Z',receiptPath],{env:{PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,YNX_CLOUD_API:base,YNX_CLOUD_LOCAL_HTTP:'1',YNX_CLOUD_TOKEN:token},encoding:'utf8',timeout:30000});
assert.equal(result.status,stage==='lost'?1:0,result.stderr);
assert.equal((result.stdout+result.stderr).includes(token),false);
const receipt=JSON.parse(await readFile(receiptPath,'utf8'));
assert.equal((await stat(receiptPath)).mode&0o077,0);
assert.equal(receipt.state,stage==='lost'?'UNKNOWN':'COMMITTED');
assert.equal(JSON.stringify(receipt).includes(target),false);
const observed=await observeOriginalAccessReceipt(receipt,{endpoint:base,token,account,objectID},()=>true);
assert.equal(observed.outcome,'COMMITTED');assert.equal(observed.currentAccess,'NOT_ASSERTED');assert.equal(observed.grant.role,'editor');assert.equal(observed.grant.expiresAt,'2099-01-01T00:00:00Z');assert.match(observed.grant.grantId,/^grant_[0-9a-f]{24}$/);
process.stdout.write(JSON.stringify({stage,requestID:receipt.requestID,grantId:receipt.grantId??null,observed:observed.outcome}));
