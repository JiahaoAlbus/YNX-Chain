import test from 'node:test';
import assert from 'node:assert/strict';
import { Duplex, PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createProjectFileClient } = require('../../ynx-workbench/lib/windows-project-file-channel.cjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function fixture(onRequest) {
 const toHost = new PassThrough(), toClient = new PassThrough();
 const stream = Duplex.from({ writable: toHost, readable: toClient }); let buffer = '';
 toHost.setEncoding('utf8'); toHost.on('data', chunk => { buffer += chunk; for (let at; (at = buffer.indexOf('\n')) >= 0;) { const frame = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1); onRequest(frame, toClient); } });
 return { channel: createProjectFileClient(stream), toHost, toClient };
}
test('bounded project channel carries the original read and save once', async () => {
 let content = Buffer.from('old'), saves = 0;
 const { channel } = fixture((frame, output) => {
  if (frame.op === 'stat') return output.write(JSON.stringify({ id: frame.id, ok: true, result: { Directory:true, Size:0, Ctime:1, Mtime:2 } }) + '\n');
  if (frame.op === 'list') return output.write(JSON.stringify({ id: frame.id, ok: true, result: [{Name:'main.cpp',Stat:{Directory:false,Size:3,Ctime:1,Mtime:2}}] }) + '\n');
  if (frame.op === 'read') return output.write(JSON.stringify({ id: frame.id, ok: true, result: { content: content.toString('base64'), sha256: hash(content) } }) + '\n');
  assert.equal(frame.op, 'save'); assert.equal(frame.expected, hash(content)); content = Buffer.from(frame.content, 'base64'); saves++;
  output.write(JSON.stringify({ id: frame.id, ok: true, result: { sha256: hash(content) } }) + '\n');
 });
 assert.equal((await channel.stat('')).directory,true); assert.equal((await channel.list(''))[0].name,'main.cpp');
 const original = await channel.read('src/main.cpp'); assert.equal(original.content.toString(), 'old');
 assert.equal((await channel.save('src/main.cpp', original.sha256, Buffer.from('new'))).sha256, hash(Buffer.from('new')));
 assert.equal(saves, 1); channel.close();
});
test('a lost save reply remains unknown and is never resent', async () => {
 let saves = 0; const { channel, toClient } = fixture(frame => { assert.equal(frame.op, 'save'); saves++; toClient.end(); });
 await assert.rejects(channel.save('src/main.cpp', 'a'.repeat(64), Buffer.from('new')), error => error.sent === true && /lost/.test(error.message));
 assert.equal(saves, 1); await assert.rejects(channel.pending(), /unavailable/); channel.close();
});
test('a project read with a digest for different bytes is rejected',async()=>{
 const {channel}=fixture((frame,output)=>{assert.equal(frame.op,'read');output.write(JSON.stringify({id:frame.id,ok:true,result:{content:Buffer.from('actual').toString('base64'),sha256:'a'.repeat(64)}})+'\n');});
 await assert.rejects(channel.read('src/main.cpp'),/digest/);channel.close();
});
test('project channel restores and flushes presentation state through the original broker', async () => {
 const state = new Map(); const operations = [];
 const { channel } = fixture((frame, output) => {
  operations.push(frame.op); let result;
  if (frame.op === 'ui-get') result = { Found: state.has(frame.key), Value: state.get(frame.key) ?? null };
  else if (frame.op === 'ui-set') { if (frame.remove) state.delete(frame.key); else state.set(frame.key, frame.value); result = { saved: true }; }
  else { assert.equal(frame.op, 'ui-flush'); result = { flushed: true }; }
  output.write(JSON.stringify({ id: frame.id, ok: true, result }) + '\n');
 });
 assert.deepEqual(await channel.uiGet('layout'), { found: false });
 await channel.uiSet('layout', { tabs: ['main.cpp'] }, false); await channel.uiFlush();
 assert.deepEqual(await channel.uiGet('layout'), { found: true, value: { tabs: ['main.cpp'] } });
 assert.deepEqual(operations, ['ui-get', 'ui-set', 'ui-flush', 'ui-get']); channel.close();
});
test('a lost UI write acknowledgement is not repeated', async () => {
 let writes = 0; const { channel, toClient } = fixture(frame => { assert.equal(frame.op, 'ui-set'); writes++; toClient.end(); });
 await assert.rejects(channel.uiSet('layout', { tabs: [] }, false), error => error.sent === true && /lost/.test(error.message));
 assert.equal(writes, 1); await assert.rejects(channel.uiFlush(), /unavailable/); channel.close();
});
test('a lost original draft commit retires the inherited channel without replay',async()=>{
 let commits=0;const {channel,toClient}=fixture(frame=>{assert.equal(frame.op,'draft-commit');commits++;toClient.end();});
 await assert.rejects(channel.draftCommit('a.json','12345678-1234-1234-1234-123456789abc',Buffer.from('{}'),[]),error=>error.sent===true);
 await assert.rejects(channel.draftList(),/unavailable/);assert.equal(commits,1);
});
test('an unresolved draft commit reply also prevents a new write',async()=>{
 let commits=0;const {channel}=fixture((frame,output)=>{assert.equal(frame.op,'draft-commit');commits++;output.write(JSON.stringify({id:frame.id,ok:false,code:'PROJECT_WRITE_UNKNOWN'})+'\n');});
 await assert.rejects(channel.draftCommit('a.json','12345678-1234-1234-1234-123456789abc',Buffer.from('{}'),[]),{code:'PROJECT_WRITE_UNKNOWN'});
 await assert.rejects(channel.draftList(),/unavailable/);assert.equal(commits,1);
});
test('a draft acknowledgement with a different snapshot digest retires the channel',async()=>{
 let commits=0;const {channel}=fixture((frame,output)=>{commits++;output.write(JSON.stringify({id:frame.id,ok:true,result:{saved:true,generation:1,sha256:'a'.repeat(64)}})+'\n');});
 await assert.rejects(channel.draftCommit('a.json','12345678-1234-1234-1234-123456789abc',Buffer.from('{}'),[]),/unresolved/);
 await assert.rejects(channel.draftList(),/unavailable/);assert.equal(commits,1);
});
