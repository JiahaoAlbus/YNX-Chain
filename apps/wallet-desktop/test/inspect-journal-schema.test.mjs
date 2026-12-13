import test from 'node:test';import assert from 'node:assert/strict';import * as fs from 'node:fs/promises';import path from 'node:path';import {tmpdir} from 'node:os';import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {fileURLToPath} from 'node:url';
import {inspectJournalSchema} from '../scripts/inspect-journal-schema.mjs';
const supported=['darwin','linux'].includes(process.platform);
test('PUBLIC existing journal schema is DATA only and read-only',async t=>{
 if(!supported){t.skip('No same-handle nofollow reader on this platform');return}const dir=await fs.mkdtemp(path.join(tmpdir(),'ynx-journal-inspect-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const file=path.join(dir,'journal.json');
 for(const [schemaVersion,versionRange] of [[13,'within-known-numbers'],[14,'within-known-numbers'],[15,'within-known-numbers'],[16,'newer-than-known']]){const text=JSON.stringify({schemaVersion,privateOriginal:'PUBLIC sentinel not for output'});await fs.writeFile(file,text,{mode:0o600});const out=await inspectJournalSchema(file);assert.equal(out.schemaVersion,schemaVersion);assert.equal(out.versionRange,versionRange);for(const k of ['journalValidated','profileAuthenticated','ancestorIdentityFenced','rollbackAuthorized','retryAuthorized','writes'])assert.equal(out[k],false);assert.equal(await fs.readFile(file,'utf8'),text);assert.doesNotMatch(JSON.stringify(out),/sentinel/);}
 const cli=fileURLToPath(new URL('../scripts/inspect-journal-schema.mjs',import.meta.url)),run=await promisify(execFile)(process.execPath,[cli,file]);assert.equal(JSON.parse(run.stdout).schemaVersion,16);assert.equal(run.stderr,'');assert.doesNotMatch(run.stdout,/sentinel/);
});
test('PUBLIC actual Wallet schema14 reservation is read without altering its original',async t=>{
 if(!supported){t.skip('No same-handle nofollow reader on this platform');return}const dir=await fs.mkdtemp(path.join(tmpdir(),'ynx-journal-real-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const file=path.join(dir,'transaction-intents-v1.json');
 const {FileTransactionIntentStore}=await import('../src/transaction-intent-store.mjs'),store=new FileTransactionIntentStore({filePath:file}),account='0x'+'11'.repeat(20);
 await store.reserveOriginal(account,'pq-transfer',{operationId:'PUBLIC-original'});const before=await fs.readFile(file),observed=await inspectJournalSchema(file);
 assert.equal(observed.schemaVersion,14);assert.equal(observed.journalValidated,false);assert.equal(observed.retryAuthorized,false);assert.deepEqual(await fs.readFile(file),before);
 assert.equal((await new FileTransactionIntentStore({filePath:file}).unresolvedPreparation(account)).operationId,'PUBLIC-original');
});
test('PUBLIC schema inspection rejects invalid, missing, oversized, non-file and symlink inputs without creating or changing them',async t=>{
 if(!supported){t.skip('No same-handle nofollow reader on this platform');return}const dir=await fs.mkdtemp(path.join(tmpdir(),'ynx-journal-inspect-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const file=path.join(dir,'journal.json'),link=path.join(dir,'link');
 await assert.rejects(inspectJournalSchema('relative.json'),{code:'JOURNAL_PATH_INVALID'});await assert.rejects(inspectJournalSchema(path.join(dir,'missing')));await assert.rejects(fs.access(path.join(dir,'missing')));await assert.rejects(inspectJournalSchema(dir),{code:'JOURNAL_NOT_REGULAR'});
 for(const contents of ['not JSON','[]','{"schemaVersion":"14"}',Buffer.from([0x7b,0x22,0xff,0x22,0x3a,0x31,0x7d])]){await fs.writeFile(file,contents);const before=await fs.readFile(file);await assert.rejects(inspectJournalSchema(file),{code:'JOURNAL_SCHEMA_UNREADABLE'});assert.deepEqual(await fs.readFile(file),before);}
 await fs.writeFile(file,JSON.stringify({schemaVersion:14}));await fs.symlink(file,link);await assert.rejects(inspectJournalSchema(link));await fs.writeFile(file,Buffer.alloc(8_388_609,0x20));await assert.rejects(inspectJournalSchema(file),{code:'JOURNAL_TOO_LARGE'});assert.equal((await fs.stat(file)).size,8_388_609);
});
test('PUBLIC CLI failure reports a code without original content',async t=>{
 if(!supported){t.skip('No same-handle nofollow reader on this platform');return}const dir=await fs.mkdtemp(path.join(tmpdir(),'ynx-journal-cli-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const file=path.join(dir,'journal.json');await fs.writeFile(file,'PUBLIC private sentinel is not JSON');
 const cli=fileURLToPath(new URL('../scripts/inspect-journal-schema.mjs',import.meta.url));await assert.rejects(promisify(execFile)(process.execPath,[cli,file]),error=>error.code===1&&error.stdout===''&&error.stderr==='JOURNAL_SCHEMA_UNREADABLE\n');
});
