import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { WindowsBrokeredDraftStore } = require('../../ynx-workbench/lib/windows-brokered-draft-store.cjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const env = { YNX_WORKSPACE_MODE:'local', YNX_LOCAL_WORKSPACE:'C:\\YNX 项目', YNX_LOCAL_PROFILE:'C:\\private\\profile', THEIA_CONFIG_DIR:'C:\\private\\profile', YNX_LOCAL_PROJECT_ID:'12345678-1234-1234-1234-123456789abc' };
const uri = 'file:///C:/YNX%20%E9%A1%B9%E7%9B%AE/main.cpp';
function fixture() {
 const records=new Map(), files=new Map([[uri,Buffer.from('before\r\n')]]);let commits=0,closed=false;
 const channel={
  async draftList(){return [...records.keys()].sort();},
  async draftManifest(){return [...records.keys()].sort().map(name=>({name,sha256:hash(records.get(name))}));},
  async draftRead(name){if(!records.has(name))throw Error('missing');return Buffer.from(records.get(name));},
  async draftCheck(value){const u=new URL(value);if(u.protocol==='untitled:')return;const p=fileURLToPath(u,{windows:true}),r=win32.relative(env.YNX_LOCAL_WORKSPACE,p);if(!r||r==='..'||r.startsWith('..\\')||win32.isAbsolute(r))throw Error('outside');},
  async draftBaseline(value,text){await this.draftCheck(value);const data=files.get(value);if(!data)return {hash:null,exists:false};const normalize=s=>s.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');return {hash:normalize(data.toString())===normalize(text)?hash(data):null,exists:true};},
  async draftCommit(target,record,bytes,expected){assert.match(record,/^[a-f0-9-]{36}$/);assert.deepEqual(expected.map(row=>row.name).sort(),[...records.keys()].sort());for(const row of expected)assert.equal(row.sha256,hash(records.get(row.name)));records.set(target,Buffer.from(bytes));commits++;return {saved:true,generation:JSON.parse(bytes).data.generation,sha256:hash(bytes)};},
  close(){closed=true;},
 };
 return {channel,records,files,get commits(){return commits;},get closed(){return closed;},store:()=>new WindowsBrokeredDraftStore(channel,env)};
}
test('original snapshot format saves, reopens and rejects a stale baseline without replacing the draft',async()=>{
 const f=fixture(),store=f.store(),baseline=await store.getBaseline(uri,'before\n');assert.equal(baseline.hash,hash(f.files.get(uri)));
 assert.deepEqual(await store.list(),{status:'ready',entries:[],generation:0,warning:undefined});
 await store.upsert({uri,text:'unsaved 一',baseHash:baseline.hash});
 const first=JSON.parse(f.records.get('a.json'));assert.equal(first.data.workspaceHash,hash(env.YNX_LOCAL_WORKSPACE));assert.equal(first.sha256,hash(JSON.stringify(first.data)));
 const reopened=f.store();assert.equal((await reopened.list()).entries[0].text,'unsaved 一');
 await assert.rejects(reopened.upsert({uri,text:'overwrite',baseHash:'a'.repeat(64)}),{code:'RECOVERY_STALE'});assert.equal(f.commits,1);
 await reopened.upsert({uri,text:'later',baseHash:baseline.hash});assert.equal((await f.store().list()).entries[0].text,'later');assert.equal(f.commits,2);
 const current=await f.store().list();await f.store().remove(uri,{entry:current.entries[0],generation:current.generation});assert.deepEqual((await f.store().list()).entries,[]);assert.equal(f.commits,3);
});
test('brokered draft relocation uses one snapshot commit and preserves stale originals',async()=>{
 const f=fixture(),store=f.store(),expected={uri,text:'unsaved',baseHash:hash(f.files.get(uri))},copy={uri:'untitled:Recovered-original',text:'unsaved',baseHash:null};await store.upsert(expected);
 await assert.rejects(store.relocate(uri,{...expected,baseHash:'a'.repeat(64)},copy,1),{code:'RECOVERY_STALE'});assert.equal(f.commits,1);assert.deepEqual((await f.store().list()).entries,[expected]);
 await store.relocate(uri,expected,copy,1);assert.equal(f.commits,2);assert.deepEqual((await f.store().list()).entries,[copy]);assert.equal(f.files.get(uri).toString(),'before\r\n');
});
test('brokered conditional updates preserve another workbench’s newer draft',async()=>{
 const f=fixture(),a=f.store(),b=f.store(),initial={uri,text:'original',baseHash:hash(f.files.get(uri))},receipt=await a.upsertSnapshot(initial,null);
 await assert.rejects(a.upsertSnapshot({...initial,baseHash:'a'.repeat(64)},{entry:initial,generation:receipt.generation}),{code:'RECOVERY_STALE'});
 await b.upsertSnapshot({...initial,text:'newer'},{entry:initial,generation:receipt.generation});
 await assert.rejects(a.upsertSnapshot({...initial,text:'stale'},{entry:initial,generation:receipt.generation}),{code:'RECOVERY_STALE'});
 await assert.rejects(a.upsertSnapshot({...initial,text:'unqualified'},null),{code:'RECOVERY_STALE'});
 assert.equal((await b.list()).entries[0].text,'newer');assert.equal(f.commits,2);
});
test('brokered clean removal rejects a newer snapshot and an unqualified old client',async()=>{
 const f=fixture(),a=f.store(),b=f.store(),entry={uri,text:'draft',baseHash:hash(f.files.get(uri))};const first=await a.upsert(entry);await b.upsert(entry);
 await assert.rejects(a.remove(uri,{entry,generation:first.generation}),{code:'RECOVERY_STALE'});await assert.rejects(a.remove(uri),{code:'RECOVERY_STALE'});assert.equal(f.commits,2);assert.deepEqual((await b.list()).entries,[entry]);
 const current=await b.list();await b.remove(uri,{entry,generation:current.generation});assert.deepEqual((await b.list()).entries,[]);assert.equal(f.commits,3);
});
test('original pending or damaged snapshots are retained and block writes',async()=>{
 const f=fixture(),store=f.store();await store.upsert({uri:'untitled:Untitled-1',text:'first',baseHash:null});
 f.records.set('.pending-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',Buffer.from('interrupted'));const original=Buffer.from(f.records.get('.pending-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'));
 const state=await f.store().list();assert.equal(state.status,'read-only');assert.equal(state.entries[0].text,'first');
 await assert.rejects(f.store().upsert({uri:'untitled:Untitled-1',text:'second',baseHash:null}),{code:'RECOVERY_DAMAGED'});
 assert.deepEqual(f.records.get('.pending-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),original);assert.equal(f.commits,1);
});
test('invalid UTF-8 in a brokered draft snapshot is retained read-only',async()=>{
 const f=fixture(),store=f.store(),entry={uri:'untitled:one',text:'older 草稿',baseHash:null};await store.upsert(entry);await store.upsert({...entry,text:'newer 草稿'});
 const original=f.records.get('b.json'),damaged=Buffer.concat([original.subarray(0,original.length-1),Buffer.from(',"note":"'),Buffer.from([0xff]),Buffer.from('"}')]);f.records.set('b.json',damaged);
 const reopened=f.store(),state=await reopened.list();assert.equal(state.status,'read-only');assert.equal(state.entries[0].text,'older 草稿');
 await assert.rejects(reopened.upsert({...entry,text:'replacement'}),{code:'RECOVERY_DAMAGED'});assert.deepEqual(f.records.get('b.json'),damaged);assert.equal(f.commits,2);
});
test('a transient snapshot read failure does not present an older draft as recovered',async()=>{
 const f=fixture(),store=f.store(),entry={uri:'untitled:one',text:'older',baseHash:null};
 await store.upsert(entry);await store.upsert({...entry,text:'newer'});
 const read=f.channel.draftRead.bind(f.channel);let unavailable=true;
 f.channel.draftRead=async name=>{if(name==='b.json'&&unavailable){unavailable=false;throw Object.assign(Error('broker temporarily unavailable'),{code:'PROJECT_CHANNEL_UNAVAILABLE'});}return read(name);};
 const before=[...f.records].map(([name,bytes])=>[name,Buffer.from(bytes)]);
 const failed=await store.list();assert.equal(failed.status,'unavailable');assert.deepEqual(failed.entries,[]);
 assert.deepEqual([...f.records],before);assert.equal(f.commits,2);
 const recovered=await store.list();assert.equal(recovered.status,'ready');assert.equal(recovered.entries[0].text,'newer');
});
test('a commit after the captured manifest appears on the next recovery',async()=>{
 const f=fixture(),list=f.channel.draftManifest.bind(f.channel);let inserted=false;
 f.channel.draftManifest=async()=>{
  const names=await list();
  if(!inserted){inserted=true;const data={schema:1,workspaceHash:hash(env.YNX_LOCAL_WORKSPACE),generation:1,entries:[{uri:'untitled:one',text:'new draft',baseHash:null}]};f.records.set('a.json',Buffer.from(JSON.stringify({data,sha256:hash(JSON.stringify(data))})));}
  return names;
 };
 const store=f.store(),first=await store.list();assert.equal(first.status,'ready');assert.deepEqual(first.entries,[]);
 const next=await store.list();assert.equal(next.status,'ready');assert.equal(next.entries[0].text,'new draft');
});
test('an existing snapshot replaced while reading is not shown as the newest draft',async()=>{
 const f=fixture(),store=f.store();await store.upsert({uri:'untitled:one',text:'older',baseHash:null});
 const read=f.channel.draftRead.bind(f.channel);let replaced=false;
 f.channel.draftRead=async name=>{
  if(!replaced){replaced=true;const data=JSON.parse(f.records.get(name)).data;data.generation=3;data.entries[0].text='newer';f.records.set(name,Buffer.from(JSON.stringify({data,sha256:hash(JSON.stringify(data))})));}
  return read(name);
 };
 const first=await store.list();assert.equal(first.status,'unavailable');assert.deepEqual(first.entries,[]);
 const next=await store.list();assert.equal(next.status,'ready');assert.equal(next.entries[0].text,'newer');
});
test('a prewrite snapshot race allows a later checkpoint without replaying a write',async()=>{
 const f=fixture(),store=f.store(),entry={uri:'untitled:one',text:'first',baseHash:null};
 const first=await store.upsertSnapshot(entry,null);const read=f.channel.draftRead.bind(f.channel);let raced=true;
 f.channel.draftRead=async name=>{const bytes=await read(name);if(raced){raced=false;return Buffer.from('changed');}return bytes;};
 await assert.rejects(store.upsertSnapshot({...entry,text:'second'},{entry,generation:first.generation}),{code:'RECOVERY_BUSY'});
 assert.equal(f.commits,1);const saved=await store.upsertSnapshot({...entry,text:'second'},{entry,generation:first.generation});
 assert.equal(saved.generation,2);assert.equal(f.commits,2);assert.equal((await store.list()).entries[0].text,'second');
});
test('a busy snapshot manifest is retryable without starting a draft commit',async()=>{
 const f=fixture(),store=f.store(),manifest=f.channel.draftManifest.bind(f.channel);let busy=true;
 f.channel.draftManifest=async()=>{if(busy){busy=false;throw Object.assign(Error('sharing violation'),{code:'PROJECT_DRAFT_BUSY'});}return manifest();};
 const entry={uri:'untitled:one',text:'first',baseHash:null};
 await assert.rejects(store.upsertSnapshot(entry,null),{code:'RECOVERY_BUSY'});assert.equal(f.commits,0);
 assert.equal((await store.upsertSnapshot(entry,null)).generation,1);assert.equal(f.commits,1);
});
test('a broker failure while checking a draft location remains retryable',async()=>{
 const f=fixture(),store=f.store(),entry={uri:'untitled:one',text:'original',baseHash:null};await store.upsert(entry);
 const check=f.channel.draftCheck.bind(f.channel);let unavailable=true;
 f.channel.draftCheck=async (...args)=>{if(unavailable){unavailable=false;throw Object.assign(Error('broker unavailable'),{code:'PROJECT_REQUEST_FAILED'});}return check(...args);};
 assert.equal((await store.list()).status,'unavailable');assert.deepEqual((await store.list()).entries,[entry]);assert.equal(f.commits,1);
});
test('foreign project paths and changed bindings cannot create a draft',async()=>{
 const f=fixture();await assert.rejects(f.store().upsert({uri:'file:///C:/outside/file.cpp',text:'no',baseHash:null}),/outside/);
 const wrong=new WindowsBrokeredDraftStore(f.channel,{...env,THEIA_CONFIG_DIR:'C:\\other'});assert.equal((await wrong.list()).status,'unavailable');assert.equal(f.commits,0);
});
test('conflicting original snapshots with the same generation remain read-only',async()=>{
 const f=fixture();await f.store().upsert({uri:'untitled:one',text:'one',baseHash:null});
 const envelope=JSON.parse(f.records.get('a.json'));envelope.data.entries[0].text='other';envelope.sha256=hash(JSON.stringify(envelope.data));
 f.records.set('b.json',Buffer.from(JSON.stringify(envelope)));const before=Buffer.from(f.records.get('b.json'));
 assert.equal((await f.store().list()).status,'read-only');
 await assert.rejects(f.store().upsert({uri:'untitled:one',text:'new',baseHash:null}),{code:'RECOVERY_DAMAGED'});
 assert.deepEqual(f.records.get('b.json'),before);assert.equal(f.commits,1);
});
test('many editor baselines share the bounded original broker without dropping requests',async()=>{
 const f=fixture();let active=0,maximum=0;const original=f.channel.draftBaseline.bind(f.channel);
 f.channel.draftBaseline=async(...args)=>{active++;maximum=Math.max(maximum,active);await new Promise(resolve=>setImmediate(resolve));try{return await original(...args);}finally{active--;}};
 const store=f.store(),values=await Promise.all(Array.from({length:32},()=>store.getBaseline(uri,'before\n')));
 assert.equal(values.length,32);assert.equal(maximum,1);assert.ok(values.every(value=>value.hash===hash(f.files.get(uri))));
});
test('a mismatched generation acknowledgement is left unknown and the channel is retired',async()=>{
 const f=fixture(),original=f.channel.draftCommit.bind(f.channel);f.channel.draftCommit=async(...args)=>({...await original(...args),generation:99});
 await assert.rejects(f.store().upsert({uri:'untitled:one',text:'retain',baseHash:null}),{code:'RECOVERY_UNKNOWN'});
 assert.equal(f.commits,1);assert.equal(f.closed,true);assert.ok(f.records.has('a.json'));
});
