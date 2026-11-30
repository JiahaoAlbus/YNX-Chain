import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, realpath, stat, symlink, link, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import storeModule from '../../ynx-workbench/lib/draft-store.js';
const { DraftRecoveryStore, MAX_DRAFT } = storeModule;
const hash = value => createHash('sha256').update(value).digest('hex');
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ynx-draft-store-')));
  const workspace = join(root, 'workspace'), profile = join(root, 'profile'), other = join(root, 'other');
  for (const path of [workspace, profile, other]) await mkdir(path, { mode: 0o700 });
  const path = join(workspace, '用户合约.js'), uri = pathToFileURL(path).toString(), original = 'export const balance = 42;\n';
  await writeFile(path, original, { mode: 0o600 });
  const store = new DraftRecoveryStore({ workspace, profile, processLease:async(_directory,task)=>task() });
  const baseHash = (await store.getBaseline(uri, original)).hash;
  return { root, workspace, profile, other, path, uri, original, baseHash, store, archive: join(profile, 'ynx-draft-recovery-v1') };
}
test('a real external local folder recovers only under its exact persistent profile binding', async () => {
  const f = await fixture(), profile = join(f.other, 'local-profile'); await mkdir(profile, { mode: 0o700 });
  const projectId = 'cccccccc-cccc-cccc-cccc-cccccccccccc', file = join(profile, 'ynx-local-project.json');
  await writeFile(file, JSON.stringify({schemaVersion:1,projectId,workspace:f.workspace,profile}), {mode:0o600});
  const store = new DraftRecoveryStore({workspace:f.workspace,profile,localProjectId:projectId});
  await store.upsert({uri:f.uri,baseHash:f.baseHash,text:'local unsaved draft'});
  const reopened = new DraftRecoveryStore({workspace:f.workspace,profile,localProjectId:projectId});
  assert.equal((await reopened.list()).entries[0].text,'local unsaved draft');
  assert.equal(await readFile(f.path,'utf8'),f.original);
  await writeFile(file,JSON.stringify({schemaVersion:1,projectId,workspace:f.other,profile}));
  await assert.rejects(store.upsert({uri:f.uri,baseHash:f.baseHash,text:'wrong binding'}),{code:'RECOVERY_SCOPE'});
  await assert.rejects(new DraftRecoveryStore({workspace:f.workspace,profile,localProjectId:projectId}).scope(),{code:'RECOVERY_UNBOUND'});
});
test('damaged UTF-8 in the original project binding blocks draft access without replacing backups',async()=>{
 const f=await fixture(),projectId='cccccccc-cccc-cccc-cccc-cccccccccccc',binding=join(f.profile,'ynx-local-project.json');
 try{
  await writeFile(binding,JSON.stringify({schemaVersion:1,projectId,workspace:f.workspace,profile:f.profile}),{mode:0o600});
  const store=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,localProjectId:projectId,processLease:async(_dir,task)=>task()});
  await store.upsert({uri:f.uri,baseHash:f.baseHash,text:'original 草稿'});const archive=join(f.archive,'a.json'),before=await readFile(archive),original=await readFile(binding);
  const damaged=Buffer.concat([original.subarray(0,original.length-1),Buffer.from(',"note":"'),Buffer.from([0xff]),Buffer.from('"}')]);await writeFile(binding,damaged);
  await assert.rejects(store.scope(),{code:'RECOVERY_SCOPE'});await assert.rejects(new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,localProjectId:projectId}).scope(),{code:'RECOVERY_UNBOUND'});
  assert.deepEqual(await readFile(binding),damaged);assert.deepEqual(await readFile(archive),before);await writeFile(binding,original);assert.equal((await store.list()).entries[0].text,'original 草稿');
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('draft recovery refuses a replaced project binding even when its bytes match',async()=>{
 const f=await fixture(),projectId='cccccccc-cccc-cccc-cccc-cccccccccccc',binding=join(f.profile,'ynx-local-project.json'),retained=binding+'-original',io=createRequire(import.meta.url)('node:fs/promises'),open=io.open;let raced=false;
 try{
  await writeFile(binding,JSON.stringify({schemaVersion:1,projectId,workspace:f.workspace,profile:f.profile}),{mode:0o600});
  const store=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,localProjectId:projectId,processLease:async(_dir,task)=>task()});await store.upsert({uri:f.uri,baseHash:f.baseHash,text:'original draft'});
  const original=await readFile(binding),archive=join(f.archive,'a.json'),before=await readFile(archive);
  io.open=async(file,...args)=>{if(file===binding&&!raced){raced=true;await rename(binding,retained);await writeFile(binding,original,{mode:0o600});}return open(file,...args);};
  await assert.rejects(store.scope(),{code:'RECOVERY_SCOPE'});assert.equal(raced,true);assert.deepEqual(await readFile(retained),original);assert.deepEqual(await readFile(binding),original);assert.deepEqual(await readFile(archive),before);
 }finally{io.open=open;await rm(f.root,{recursive:true,force:true});}
});
test('draft recovery rejects a project binding replaced after the original file was opened',async()=>{
 const f=await fixture(),projectId='cccccccc-cccc-cccc-cccc-cccccccccccc',binding=join(f.profile,'ynx-local-project.json'),retained=binding+'-original',io=createRequire(import.meta.url)('node:fs/promises'),open=io.open;let raced=false;
 try{
  await writeFile(binding,JSON.stringify({schemaVersion:1,projectId,workspace:f.workspace,profile:f.profile}),{mode:0o600});
  const store=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,localProjectId:projectId,processLease:async(_dir,task)=>task()});await store.upsert({uri:f.uri,baseHash:f.baseHash,text:'original draft'});
  const original=await readFile(binding),archive=join(f.archive,'a.json'),before=await readFile(archive);
  io.open=async(file,...args)=>{const handle=await open(file,...args);if(file===binding&&!raced){raced=true;await rename(binding,retained);await writeFile(binding,original,{mode:0o600});}return handle;};
  await assert.rejects(store.scope(),{code:'RECOVERY_SCOPE'});assert.equal(raced,true);assert.deepEqual(await readFile(retained),original);assert.deepEqual(await readFile(binding),original);assert.deepEqual(await readFile(archive),before);
 }finally{io.open=open;await rm(f.root,{recursive:true,force:true});}
});
test('draft recovery refuses a project binding replaced immediately after its descriptor read',async()=>{
 const f=await fixture(),projectId='cccccccc-cccc-cccc-cccc-cccccccccccc',binding=join(f.profile,'ynx-local-project.json'),retained=binding+'-original';let raced=false;
 try{
  await writeFile(binding,JSON.stringify({schemaVersion:1,projectId,workspace:f.workspace,profile:f.profile}),{mode:0o600});
  const store=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,localProjectId:projectId,processLease:async(_dir,task)=>task()});await store.upsert({uri:f.uri,baseHash:f.baseHash,text:'original draft'});
  const original=await readFile(binding),archive=join(f.archive,'a.json'),before=await readFile(archive),read=store.readArchive.bind(store);
  store.readArchive=async(file,...args)=>{const value=await read(file,...args);if(file===binding&&!raced){raced=true;await rename(binding,retained);await writeFile(binding,original,{mode:0o600});}return value;};
  await assert.rejects(store.scope(),{code:'RECOVERY_SCOPE'});assert.equal(raced,true);assert.deepEqual(await readFile(retained),original);assert.deepEqual(await readFile(binding),original);assert.deepEqual(await readFile(archive),before);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('a fresh backend process respects the original project binding before restoring drafts',async()=>{
 const f=await fixture(),projectId='cccccccc-cccc-cccc-cccc-cccccccccccc',binding=join(f.profile,'ynx-local-project.json');
 try{
  await writeFile(binding,JSON.stringify({schemaVersion:1,projectId,workspace:f.workspace,profile:f.profile}),{mode:0o600});
  const store=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,localProjectId:projectId,processLease:async(_dir,task)=>task()});await store.upsert({uri:f.uri,baseHash:f.baseHash,text:'original 草稿'});
  const archive=join(f.archive,'a.json'),before=await readFile(archive),original=await readFile(binding),script="const {DraftRecoveryStore}=require(process.argv[1]);const input=JSON.parse(process.argv[2]);new DraftRecoveryStore(input).list().then(result=>process.stdout.write(JSON.stringify(result)),error=>{console.error(error);process.exitCode=1});";
  const storePath=createRequire(import.meta.url).resolve('../../ynx-workbench/lib/draft-store'),reopen=()=>JSON.parse(execFileSync(process.execPath,['-e',script,storePath,JSON.stringify({workspace:f.workspace,profile:f.profile,localProjectId:projectId})],{encoding:'utf8',timeout:5000}));
  assert.equal(reopen().entries[0].text,'original 草稿');const damaged=Buffer.concat([original.subarray(0,original.length-1),Buffer.from(',"note":"'),Buffer.from([0xff]),Buffer.from('"}')]);await writeFile(binding,damaged);
  const blocked=reopen();assert.equal(blocked.status,'unavailable');assert.deepEqual(blocked.entries,[]);assert.deepEqual(await readFile(archive),before);assert.deepEqual(await readFile(binding),damaged);
  await writeFile(binding,original);assert.equal(reopen().entries[0].text,'original 草稿');assert.deepEqual(await readFile(archive),before);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('new store instance recovers latest fsynced draft without touching saved Unicode file', async () => {
  const f = await fixture();
  await f.store.upsert({ uri: f.uri, baseHash: f.baseHash, text: 'draft one' });
  await f.store.upsert({ uri: f.uri, baseHash: f.baseHash, text: 'draft two 用户' });
  const reopened = new DraftRecoveryStore({ workspace: f.workspace, profile: f.profile });
  assert.equal((await reopened.list()).entries[0].text, 'draft two 用户');
  assert.equal(await readFile(f.path, 'utf8'), f.original);
  assert.equal((await stat(join(f.archive, 'a.json'))).mode & 0o777, 0o600);
  assert.equal((await stat(join(f.archive, 'b.json'))).mode & 0o777, 0o600);
});
test('transient local archive read failures do not present an older draft as recovered',async()=>{
 const f=await fixture();await f.store.upsert({uri:f.uri,baseHash:f.baseHash,text:'older'});await f.store.upsert({uri:f.uri,baseHash:f.baseHash,text:'latest'});
 const io=createRequire(import.meta.url)('node:fs/promises'),target=join(f.archive,'b.json'),oldOpen=io.open,before=await readFile(target);let failures=0;
 try{io.open=async(file,...args)=>{if(file===target&&failures++===0)throw Object.assign(Error('temporary archive I/O failure'),{code:'EIO'});return oldOpen(file,...args);};
  const result=await f.store.list();assert.equal(result.status,'unavailable');assert.deepEqual(result.entries,[]);
  const restored=await f.store.list();assert.equal(restored.status,'ready');assert.equal(restored.entries[0].text,'latest');
 }finally{io.open=oldOpen;}
 assert.deepEqual(await readFile(target),before);assert.equal(await readFile(f.path,'utf8'),f.original);
});
test('draft relocation commits original removal and recovered copy together without replacing conflicts',async()=>{
 const f=await fixture(),lease=async(_directory,task)=>task(),store=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,processLease:lease}),expected={uri:f.uri,baseHash:f.baseHash,text:'original draft'},copy={uri:'untitled:Recovered-original',baseHash:null,text:expected.text};await store.upsert(expected);
 await assert.rejects(new DraftRecoveryStore({workspace:f.workspace,profile:f.profile}).relocate(f.uri,expected,copy,1),{code:'RECOVERY_UNAVAILABLE'});assert.deepEqual((await f.store.list()).entries,[expected]);
 await assert.rejects(store.relocate(f.uri,{...expected,baseHash:'f'.repeat(64)},copy,1),{code:'RECOVERY_STALE'});assert.deepEqual((await store.list()).entries,[expected]);
 await store.upsert(expected);await assert.rejects(store.relocate(f.uri,expected,copy,1),{code:'RECOVERY_STALE'});assert.deepEqual((await store.list()).entries,[expected]);
 const receipt=await store.relocate(f.uri,expected,copy,2);assert.equal(receipt.status,'saved');const reopened=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,processLease:lease});assert.deepEqual((await reopened.list()).entries,[copy]);assert.equal(await readFile(f.path,'utf8'),f.original);
 await assert.rejects(reopened.relocate(f.uri,expected,copy,2),{code:'RECOVERY_STALE'});assert.deepEqual((await reopened.list()).entries,[copy]);
});
test('draft recovery refuses an archive swapped for a foreign link after inspection',async()=>{
 const f=await fixture();await f.store.upsert({uri:f.uri,baseHash:f.baseHash,text:'original draft'});
 const io=createRequire(import.meta.url)('node:fs/promises'),target=join(f.archive,'a.json'),retained=target+'-original',foreign=join(f.other,'foreign.json'),before=await readFile(target,'utf8'),envelope=JSON.parse(before);
 envelope.data.entries[0].text='foreign draft';envelope.sha256=hash(JSON.stringify(envelope.data));await writeFile(foreign,JSON.stringify(envelope));
 const oldStat=io.stat,oldOpen=io.open;let raced=false;const swap=async file=>{if(file===target&&!raced){raced=true;await io.rename(target,retained);await symlink(foreign,target);}};
 try{io.stat=async(file,...args)=>{const result=await oldStat(file,...args);await swap(file);return result;};io.open=async(file,...args)=>{await swap(file);return oldOpen(file,...args);};const recovered=await new DraftRecoveryStore({workspace:f.workspace,profile:f.profile}).list();assert.equal(raced,true);assert.equal(recovered.status,'unavailable');assert.deepEqual(recovered.entries,[]);}
 finally{io.stat=oldStat;io.open=oldOpen;}
 assert.equal(await readFile(retained,'utf8'),before);assert.match(await readFile(foreign,'utf8'),/foreign draft/);
});
test('draft recovery refuses an identical archive at a different inode',async()=>{
 const f=await fixture();await f.store.upsert({uri:f.uri,baseHash:f.baseHash,text:'original draft'});const io=createRequire(import.meta.url)('node:fs/promises'),target=join(f.archive,'a.json'),retained=target+'-original',before=await readFile(target),oldOpen=io.open;let raced=false;
 try{io.open=async(file,...args)=>{if(file===target&&!raced){raced=true;await io.rename(target,retained);await writeFile(target,before,{mode:0o600});}return oldOpen(file,...args);};const result=await new DraftRecoveryStore({workspace:f.workspace,profile:f.profile}).list();assert.equal(raced,true);assert.equal(result.status,'unavailable');assert.deepEqual(result.entries,[]);}
 finally{io.open=oldOpen;}
 assert.deepEqual(await readFile(retained),before);assert.deepEqual(await readFile(target),before);
});
test('draft recovery does not present a snapshot replaced after its final descriptor check',async()=>{
 const f=await fixture(),io=createRequire(import.meta.url)('node:fs/promises'),target=join(f.archive,'b.json'),retained=target+'-original',open=io.open;let raced=false;
 try{
  await f.store.upsert({uri:f.uri,baseHash:f.baseHash,text:'older draft'});await f.store.upsert({uri:f.uri,baseHash:f.baseHash,text:'newer draft'});const before=await readFile(target);
  io.open=async(file,...args)=>{const handle=await open(file,...args);if(file===target){const stat=handle.stat.bind(handle);let checks=0;handle.stat=async()=>{const value=await stat();if(++checks===2){raced=true;await rename(target,retained);await writeFile(target,before,{mode:0o600});}return value;};}return handle;};
  const result=await new DraftRecoveryStore({workspace:f.workspace,profile:f.profile}).list();assert.equal(raced,true);assert.equal(result.status,'unavailable');assert.deepEqual(result.entries,[]);assert.deepEqual(await readFile(retained),before);assert.deepEqual(await readFile(target),before);
 }finally{io.open=open;await rm(f.root,{recursive:true,force:true});}
});
test('draft recovery bounds archive reads and retains an archive growing during the read',async()=>{
 const f=await fixture();await f.store.upsert({uri:f.uri,baseHash:f.baseHash,text:'original draft'});
 const io=createRequire(import.meta.url)('node:fs/promises'),target=join(f.archive,'a.json'),before=await readFile(target),oldOpen=io.open;let raced=false;
 try{io.open=async(file,...args)=>{const handle=await oldOpen(file,...args);if(file===target){handle.readFile=async()=>{throw Error('unbounded archive read');};const read=handle.read.bind(handle);handle.read=async(...values)=>{const result=await read(...values);if(!raced){raced=true;await io.appendFile(target,'growth');}return result;};}return handle;};const result=await new DraftRecoveryStore({workspace:f.workspace,profile:f.profile}).list();assert.equal(raced,true);assert.equal(result.status,'unavailable');assert.deepEqual(result.entries,[]);}
 finally{io.open=oldOpen;}
 assert.deepEqual(await readFile(target),Buffer.concat([before,Buffer.from('growth')]));assert.equal(await readFile(f.path,'utf8'),f.original);
});
test('a short baseline read is not accepted as the original saved file',async()=>{
 const f=await fixture(),io=createRequire(import.meta.url)('node:fs/promises'),oldOpen=io.open;let reads=0;
 try{io.open=async(file,...args)=>{const handle=await oldOpen(file,...args);if(file===f.path){const read=handle.read.bind(handle);handle.read=async(...values)=>++reads===1?read(values[0],values[1],1,values[3]):{bytesRead:0,buffer:values[0]};}return handle;};await assert.rejects(f.store.getBaseline(f.uri,f.original),{code:'RECOVERY_SCOPE'});assert.equal(reads,2);}
 finally{io.open=oldOpen;}
 assert.equal(await readFile(f.path,'utf8'),f.original);
});
test('a baseline can be read in several partial reads',async()=>{
 const f=await fixture(),io=createRequire(import.meta.url)('node:fs/promises'),oldOpen=io.open;let reads=0;
 try{io.open=async(file,...args)=>{const handle=await oldOpen(file,...args);if(file===f.path){const read=handle.read.bind(handle);handle.read=async(buffer,offset,length,position)=>{reads++;return read(buffer,offset,Math.min(length,3),position);};}return handle;};assert.equal((await f.store.getBaseline(f.uri,f.original)).hash,f.baseHash);assert.ok(reads>2);}
 finally{io.open=oldOpen;}
});
test('draft recovery retains a snapshot that disappears after directory listing',async()=>{
 const f=await fixture();await f.store.upsert({uri:f.uri,baseHash:f.baseHash,text:'original draft'});const io=createRequire(import.meta.url)('node:fs/promises'),target=join(f.archive,'a.json'),retained=target+'-original',before=await readFile(target),oldLstat=io.lstat;let raced=false;
 try{io.lstat=async(file,...args)=>{if(file===target&&!raced){raced=true;await io.rename(target,retained);}return oldLstat(file,...args);};const result=await new DraftRecoveryStore({workspace:f.workspace,profile:f.profile}).list();assert.equal(raced,true);assert.equal(result.status,'unavailable');assert.deepEqual(result.entries,[]);}
 finally{io.lstat=oldLstat;}
 assert.deepEqual(await readFile(retained),before);
});
test('a vanished latest snapshot permits only read-only recovery of the older draft',async()=>{
 const f=await fixture();await f.store.upsert({uri:f.uri,baseHash:f.baseHash,text:'older'});await f.store.upsert({uri:f.uri,baseHash:f.baseHash,text:'latest'});const io=createRequire(import.meta.url)('node:fs/promises'),target=join(f.archive,'b.json'),retained=target+'-original',before=await readFile(target),oldLstat=io.lstat;let raced=false;
 try{io.lstat=async(file,...args)=>{if(file===target&&!raced){raced=true;await io.rename(target,retained);}return oldLstat(file,...args);};const result=await new DraftRecoveryStore({workspace:f.workspace,profile:f.profile}).list();assert.equal(raced,true);assert.equal(result.status,'read-only');assert.equal(result.entries[0].text,'older');}
 finally{io.lstat=oldLstat;}
 assert.deepEqual(await readFile(retained),before);
});
test('foreign profile, escaping/symlink target and oversized text fail without collateral writes', async () => {
  const f = await fixture(), foreign = join(f.other, 'foreign.js'); await writeFile(foreign, 'foreign saved');
  await symlink(f.other, join(f.workspace, 'alias'));
  for (const uri of [pathToFileURL(foreign).toString(), pathToFileURL(join(f.workspace, 'alias/foreign.js')).toString(), pathToFileURL(join(f.profile, 'private.json')).toString()])
    await assert.rejects(f.store.upsert({ uri, baseHash: null, text: 'forged' }), { code: 'RECOVERY_SCOPE' });
  await assert.rejects(f.store.upsert({ uri: f.uri, baseHash: f.baseHash, text: 'x'.repeat(MAX_DRAFT + 1) }), { code: 'RECOVERY_LIMIT' });
  assert.equal(await readFile(foreign, 'utf8'), 'foreign saved');
  assert.deepEqual((await f.store.list()).entries, []);
  assert.equal((await new DraftRecoveryStore({ workspace: f.workspace, profile: f.workspace }).list()).status, 'unavailable');
});
test('draft baseline rejects a FIFO without waiting for a writer',{skip:process.platform==='win32'?'FIFO is not available on Windows':false,timeout:3000},async()=>{
 const f=await fixture(),fifo=join(f.workspace,'pipe.js'),io=createRequire(import.meta.url)('node:fs/promises'),originalRead=io.readFile;execFileSync('/usr/bin/mkfifo',[fifo]);
 try{io.readFile=async(file,...args)=>{if(file===fifo)throw Error('unexpected blocking FIFO read');return originalRead(file,...args);};await assert.rejects(f.store.getBaseline(pathToFileURL(fifo).toString(),''),/regular|changed/i);}
 finally{io.readFile=originalRead;}
});
test('draft baseline rejects a FIFO substituted after the initial file check',{skip:process.platform==='win32'?'FIFO is not available on Windows':false,timeout:3000},async()=>{
 const f=await fixture(),io=createRequire(import.meta.url)('node:fs/promises'),originalOpen=io.open,originalRead=io.readFile,retained=f.path+'-retained';let raced=false;
 const swap=async file=>{if(file===f.path&&!raced){raced=true;await io.rename(f.path,retained);execFileSync('/usr/bin/mkfifo',[f.path]);}};
 try{io.open=async(file,...args)=>{await swap(file);return originalOpen(file,...args);};io.readFile=async(file,...args)=>{await swap(file);if(file===f.path)throw Error('unexpected blocking FIFO read');return originalRead(file,...args);};await assert.rejects(f.store.getBaseline(f.uri,f.original),/regular|changed/i);assert.equal(raced,true);}
 finally{io.open=originalOpen;io.readFile=originalRead;}
 assert.equal(await readFile(retained,'utf8'),f.original);
});
test('draft baseline rejects an in-place change during descriptor reading',async()=>{
 const f=await fixture(),io=createRequire(import.meta.url)('node:fs/promises'),originalOpen=io.open;let raced=false;
 try{io.open=async(file,...args)=>{const handle=await originalOpen(file,...args);if(file===f.path&&!raced){const read=handle.read.bind(handle);handle.read=async(...values)=>{const result=await read(...values);if(!raced){raced=true;await writeFile(f.path,'changed while reading');}return result;};}return handle;};await assert.rejects(f.store.getBaseline(f.uri,f.original),/changed/);assert.equal(raced,true);}
 finally{io.open=originalOpen;}
 assert.equal(await readFile(f.path,'utf8'),'changed while reading');
});
test('draft baseline refuses an identical file replacement after its final descriptor check',async()=>{
 const f=await fixture(),io=createRequire(import.meta.url)('node:fs/promises'),open=io.open,retained=f.path+'-original';let raced=false;
 try{
  io.open=async(file,...args)=>{const handle=await open(file,...args);if(file===f.path){const stat=handle.stat.bind(handle);let checks=0;handle.stat=async()=>{const value=await stat();if(++checks===2){raced=true;await rename(f.path,retained);await writeFile(f.path,f.original,{mode:0o600});}return value;};}return handle;};
  await assert.rejects(f.store.getBaseline(f.uri,f.original),{code:'RECOVERY_SCOPE'});assert.equal(raced,true);assert.equal(await readFile(retained,'utf8'),f.original);assert.equal(await readFile(f.path,'utf8'),f.original);
 }finally{io.open=open;await rm(f.root,{recursive:true,force:true});}
});
test('draft baseline does not bind a file that vanishes after its final descriptor check',async()=>{
 const f=await fixture(),io=createRequire(import.meta.url)('node:fs/promises'),open=io.open,retained=f.path+'-original';let raced=false;
 try{
  io.open=async(file,...args)=>{const handle=await open(file,...args);if(file===f.path){const stat=handle.stat.bind(handle);let checks=0;handle.stat=async()=>{const value=await stat();if(++checks===2){raced=true;await rename(f.path,retained);}return value;};}return handle;};
  await assert.rejects(f.store.getBaseline(f.uri,f.original),{code:'RECOVERY_SCOPE'});assert.equal(raced,true);assert.equal(await readFile(retained,'utf8'),f.original);
 }finally{io.open=open;await rm(f.root,{recursive:true,force:true});}
});
test('draft baseline refuses an outside directory substituted after its final descriptor check',async()=>{
 const f=await fixture(),io=createRequire(import.meta.url)('node:fs/promises'),open=io.open,folder=join(f.workspace,'source'),retained=join(f.workspace,'source-original'),file=join(folder,'main.js'),outside=join(f.other,'main.js');let raced=false;
 try{
  await mkdir(folder);await writeFile(file,f.original,{mode:0o600});await link(file,outside);const uri=pathToFileURL(file).toString();
  io.open=async(path,...args)=>{const handle=await open(path,...args);if(path===file){const stat=handle.stat.bind(handle);let checks=0;handle.stat=async()=>{const value=await stat();if(++checks===2){raced=true;await rename(folder,retained);await symlink(f.other,folder);}return value;};}return handle;};
  await assert.rejects(f.store.getBaseline(uri,f.original),{code:'RECOVERY_SCOPE'});assert.equal(raced,true);assert.equal(await readFile(join(retained,'main.js'),'utf8'),f.original);assert.equal(await readFile(outside,'utf8'),f.original);
 }finally{io.open=open;await rm(f.root,{recursive:true,force:true});}
});
test('draft baseline does not treat a file that vanished after path admission as deleted',async()=>{
 const f=await fixture(),io=createRequire(import.meta.url)('node:fs/promises'),oldStat=io.stat,retained=f.path+'-retained';let raced=false;
 try{io.stat=async(file,...args)=>{if(file===f.path&&!raced){raced=true;await io.rename(f.path,retained);}return oldStat(file,...args);};await assert.rejects(f.store.getBaseline(f.uri,f.original),/changed/);assert.equal(raced,true);}
 finally{io.stat=oldStat;}
 assert.equal(await readFile(retained,'utf8'),f.original);
});
test('draft baseline refuses a file created after an absent path was admitted',async()=>{
 const f=await fixture(),io=createRequire(import.meta.url)('node:fs/promises'),oldStat=io.stat,retained=f.path+'-retained';await io.rename(f.path,retained);let raced=false;
 try{io.stat=async(file,...args)=>{if(file===f.path&&!raced){raced=true;await writeFile(f.path,'new file');}return oldStat(file,...args);};await assert.rejects(f.store.getBaseline(f.uri,'new file'),/changed/);assert.equal(raced,true);}
 finally{io.stat=oldStat;}
 assert.equal(await readFile(retained,'utf8'),f.original);assert.equal(await readFile(f.path,'utf8'),'new file');
});
test('an actually absent draft baseline remains a supported empty result',async()=>{
 const f=await fixture(),missing=pathToFileURL(join(f.workspace,'missing.js')).toString();assert.deepEqual(await f.store.getBaseline(missing,''),{hash:null,exists:false});
});
test('draft baseline refuses a file that appears after the missing-file check',async()=>{
 const f=await fixture(),io=createRequire(import.meta.url)('node:fs/promises'),stat=io.stat,file=join(f.workspace,'appeared.js'),uri=pathToFileURL(file).toString();let raced=false;
 try{
  io.stat=async(path,...args)=>{try{return await stat(path,...args);}catch(error){if(path===file&&error.code==='ENOENT'&&!raced){raced=true;await writeFile(file,'newly present',{mode:0o600});}throw error;}};
  await assert.rejects(f.store.getBaseline(uri,''),{code:'RECOVERY_SCOPE'});assert.equal(raced,true);assert.equal(await readFile(file,'utf8'),'newly present');
 }finally{io.stat=stat;await rm(f.root,{recursive:true,force:true});}
});
test('own settings and untitled documents are scoped backups, other profile contents are rejected', async () => {
  const f = await fixture(), path = join(f.profile, 'settings.json'), text = '{"editor.fontSize":17}'; await writeFile(path, text);
  const uri = pathToFileURL(path).toString(), baseHash = (await f.store.getBaseline(uri, text)).hash;
  await f.store.upsert({ uri, baseHash, text: '{"editor.fontSize":18}' });
  await f.store.upsert({ uri: 'untitled:Untitled-1', baseHash: null, text: 'unsaved contract' });
  assert.equal((await f.store.list()).entries.length, 2);
  assert.equal(await readFile(path, 'utf8'), text);
});
test('own shortcut drafts survive reopening and a shortcut symlink cannot back up another project', async () => {
  const f = await fixture(), path = join(f.profile, 'keybindings.json'), text = '[]';
  await writeFile(path, text);
  const uri = pathToFileURL(path).toString(), baseHash = (await f.store.getBaseline(uri, text)).hash;
  await f.store.upsert({ uri, baseHash, text: '[{"key":"f6","command":"workbench.action.debug.selectandstart"}]' });
  const reopened = new DraftRecoveryStore({ workspace: f.workspace, profile: f.profile });
  assert.equal((await reopened.list()).entries[0].uri, uri);
  assert.equal(await readFile(path, 'utf8'), text);
  const foreign = join(f.other, 'foreign.json'); await writeFile(foreign, 'foreign shortcut data');
  const linked = await fixture(); await symlink(foreign, join(linked.profile, 'keybindings.json'));
  await assert.rejects(linked.store.upsert({ uri: pathToFileURL(join(linked.profile, 'keybindings.json')).toString(), baseHash: null, text: 'forged' }), { code: 'RECOVERY_SCOPE' });
  assert.equal(await readFile(foreign, 'utf8'), 'foreign shortcut data');
});
test('corrupt latest slot restores older data read-only and preserves damaged bytes', async () => {
  const f = await fixture(); await f.store.upsert({ uri: f.uri, baseHash: f.baseHash, text: 'older checkpoint' }); await f.store.upsert({ uri: f.uri, baseHash: f.baseHash, text: 'latest checkpoint' });
  const path = join(f.archive, 'b.json'), damaged = '{partial'; await writeFile(path, damaged);
  const reopened = new DraftRecoveryStore({ workspace: f.workspace, profile: f.profile });
  const recovered = await reopened.list(); assert.equal(recovered.status, 'read-only'); assert.equal(recovered.entries[0].text, 'older checkpoint');
  await assert.rejects(reopened.upsert({ uri: f.uri, baseHash: f.baseHash, text: 'replacement' }), { code: 'RECOVERY_DAMAGED' });
  assert.equal(await readFile(path, 'utf8'), damaged);
});
test('invalid UTF-8 in a draft archive remains damaged and cannot be overwritten',async()=>{
 const f=await fixture();try{
  await f.store.upsert({uri:f.uri,baseHash:f.baseHash,text:'older 草稿'});await f.store.upsert({uri:f.uri,baseHash:f.baseHash,text:'newer 草稿'});
  const file=join(f.archive,'b.json'),original=await readFile(file),damaged=Buffer.concat([original.subarray(0,original.length-1),Buffer.from(',"note":"'),Buffer.from([0xff]),Buffer.from('"}')]);await writeFile(file,damaged);
  const reopened=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile}),state=await reopened.list();assert.equal(state.status,'read-only');assert.equal(state.entries[0].text,'older 草稿');
  await assert.rejects(reopened.upsert({uri:f.uri,baseHash:f.baseHash,text:'replacement'}),{code:'RECOVERY_DAMAGED'});assert.deepEqual(await readFile(file),damaged);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('conflicting valid snapshots with the same generation remain read-only and retain both originals', async () => {
  const f = await fixture(); await f.store.upsert({ uri: f.uri, baseHash: f.baseHash, text: 'first original' });
  const first = join(f.archive, 'a.json'), second = join(f.archive, 'b.json'), firstBytes = await readFile(first, 'utf8');
  const envelope = JSON.parse(firstBytes); envelope.data.entries[0].text = 'different original'; envelope.sha256 = hash(JSON.stringify(envelope.data));
  const secondBytes = JSON.stringify(envelope); await writeFile(second, secondBytes);
  const reopened = new DraftRecoveryStore({ workspace: f.workspace, profile: f.profile });
  assert.equal((await reopened.list()).status, 'read-only');
  await assert.rejects(reopened.upsert({ uri: f.uri, baseHash: f.baseHash, text: 'overwrite' }), { code: 'RECOVERY_DAMAGED' });
  await assert.rejects(reopened.remove(f.uri), { code: 'RECOVERY_DAMAGED' });
  assert.equal(await readFile(first, 'utf8'), firstBytes); assert.equal(await readFile(second, 'utf8'), secondBytes);
  assert.equal(await readFile(f.path, 'utf8'), f.original);
});
test('completed interrupted atomic snapshot is recoverable but retained for review', async () => {
  const f = await fixture(); await f.store.upsert({ uri: f.uri, baseHash: f.baseHash, text: 'committed' });
  const data = { schema: 1, workspaceHash: hash(f.workspace), generation: 2, entries: [{ uri: f.uri, baseHash: f.baseHash, text: 'complete pending checkpoint' }] };
  const bytes = JSON.stringify({ data, sha256: hash(JSON.stringify(data)) }), path = join(f.archive, '.pending-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'); await writeFile(path, bytes);
  const result = await f.store.list(); assert.equal(result.status, 'read-only'); assert.equal(result.entries[0].text, 'complete pending checkpoint');
  await assert.rejects(f.store.remove(f.uri), { code: 'RECOVERY_DAMAGED' }); assert.equal(await readFile(path, 'utf8'), bytes);
});
test('serialized concurrent drafts survive reopening; explicit clean removal stays removed', async () => {
  const f = await fixture();
  await Promise.all(Array.from({ length: 8 }, (_, index) => f.store.upsert({ uri: `untitled:Draft-${index}`, baseHash: null, text: String(index) })));
  assert.equal((await f.store.list()).entries.length, 8);
  const current=await f.store.list();await f.store.remove('untitled:Draft-3',{entry:current.entries.find(entry=>entry.uri==='untitled:Draft-3'),generation:current.generation});
  const reopened = new DraftRecoveryStore({ workspace: f.workspace, profile: f.profile });
  assert.equal((await reopened.list()).entries.length, 7); assert.ok(!(await reopened.list()).entries.some(entry => entry.uri === 'untitled:Draft-3'));
});
test('a stale window cannot delete a newer snapshot, even with identical text',async()=>{
 const f=await fixture(),other=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,processLease:async(_directory,task)=>task()}),entry={uri:f.uri,text:'unsaved',baseHash:f.baseHash};
 const first=await f.store.upsert(entry);await other.upsert(entry);
 await assert.rejects(f.store.remove(f.uri,{entry,generation:first.generation}),{code:'RECOVERY_STALE'});
 assert.deepEqual((await other.list()).entries,[entry]);assert.equal(await readFile(f.path,'utf8'),f.original);
 const current=await other.list();await other.remove(f.uri,{entry,generation:current.generation});assert.deepEqual((await f.store.list()).entries,[]);
});
test('a store without cross-process exclusion cannot retire an existing snapshot',async()=>{
 const f=await fixture(),unlocked=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile}),entry={uri:f.uri,text:'draft',baseHash:f.baseHash};const receipt=await f.store.upsert(entry);
 await assert.rejects(unlocked.remove(f.uri,{entry,generation:receipt.generation}),{code:'RECOVERY_UNAVAILABLE'});assert.deepEqual((await f.store.list()).entries,[entry]);
});
test('two store instances for one project serialize original draft updates', async () => {
  const f = await fixture(), other = new DraftRecoveryStore({ workspace: f.workspace, profile: f.profile });
  let release, entered, secondEntered = false;
  const held = new Promise(resolve => release = resolve), started = new Promise(resolve => entered = resolve);
  const firstPersist = f.store.persist.bind(f.store), secondPersist = other.persist.bind(other);
  f.store.persist = async (...args) => { entered(); await held; return firstPersist(...args); };
  other.persist = async (...args) => { secondEntered = true; return secondPersist(...args); };
  const first = f.store.upsert({ uri: 'untitled:first', baseHash: null, text: 'first' });
  await started;
  const second = other.upsert({ uri: 'untitled:second', baseHash: null, text: 'second' });
  await new Promise(resolve => setTimeout(resolve, 50));
  const overlapped = secondEntered; release(); await Promise.all([first, second]);
  assert.equal(overlapped, false, 'another instance entered persistence before the original completed');
  assert.deepEqual((await new DraftRecoveryStore({ workspace: f.workspace, profile: f.profile }).list()).entries.map(row => row.text).sort(), ['first', 'second']);
});
test('a blocked draft update does not serialize a different project profile', async () => {
  const first = await fixture(), second = await fixture(); let release, entered;
  const held = new Promise(resolve => release = resolve), started = new Promise(resolve => entered = resolve);
  const persist = first.store.persist.bind(first.store);
  first.store.persist = async (...args) => { entered(); await held; return persist(...args); };
  const original = first.store.upsert({ uri: 'untitled:first', baseHash: null, text: 'first' });
  await started;
  let timer;
  try {
    await Promise.race([
      second.store.upsert({ uri: 'untitled:second', baseHash: null, text: 'second' }),
      // A full prebuild runs many fsync-heavy fixtures in parallel. Keep a
      // bounded deadlock check without assuming the disk completes in 1 s.
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('independent profile was blocked')), 10000); }),
    ]);
  } finally { clearTimeout(timer); release(); await original; }
  assert.equal((await second.store.list()).entries[0].text, 'second');
});
test('an uncertain original checkpoint blocks a second instance from changing the same profile', async () => {
  const f = await fixture(), other = new DraftRecoveryStore({ workspace: f.workspace, profile: f.profile });
  const failure = Error('original checkpoint acknowledgement lost'), persist = f.store.persist.bind(f.store);
  f.store.persist = async (...args) => { await persist(...args); throw failure; };
  await assert.rejects(f.store.upsert({ uri: 'untitled:original', baseHash: null, text: 'retained' }), error => error === failure);
  await assert.rejects(other.remove('untitled:original'), error => error === failure);
  await assert.rejects(other.upsert({ uri: 'untitled:new', baseHash: null, text: 'new' }), error => error === failure);
  assert.deepEqual((await other.list()).entries.map(row => row.text), ['retained']);
});
test('a lost lease release after a committed checkpoint remains unknown to all store instances',async()=>{
 const f=await fixture(),failure=Error('original lock release outcome unknown');
 const store=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,processLease:async(_directory,task)=>{await task();throw failure;}});
 const other=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile});
 await assert.rejects(store.upsert({uri:'untitled:original',baseHash:null,text:'retained'}),error=>error===failure);
 await assert.rejects(other.remove('untitled:original'),error=>error===failure);
 assert.deepEqual((await other.list()).entries.map(entry=>entry.text),['retained']);
});
test('a confirmed prewrite capacity limit permits the user to reduce drafts', async () => {
  const f = await fixture(); await f.store.upsert({ uri: 'untitled:original', baseHash: null, text: 'saved draft' });
  const persist = f.store.persist.bind(f.store); let rejectLimit = true;
  f.store.persist = async (...args) => {
    if (rejectLimit) { rejectLimit = false; throw Object.assign(Error('automatic draft backup is full'), { code: 'RECOVERY_LIMIT' }); }
    return persist(...args);
  };
  await assert.rejects(f.store.upsert({ uri: 'untitled:new', baseHash: null, text: 'new' }), { code: 'RECOVERY_LIMIT' });
  const current=await f.store.list();await f.store.remove('untitled:original',{entry:current.entries[0],generation:current.generation});
  assert.deepEqual((await f.store.list()).entries, []);
});

test('the same backend reads original drafts after a temporarily missing profile returns',async()=>{
 const f=await fixture(),offline=f.profile+'-offline';try{
  await f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'retained original'},null);const before=await readFile(join(f.archive,'a.json'));await rename(f.profile,offline);
  const retry=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,processLease:async(_directory,task)=>task()});assert.equal((await retry.list()).status,'unavailable');await rename(offline,f.profile);
  const result=await retry.list();assert.equal(result.status,'ready');assert.equal(result.entries[0].text,'retained original');assert.deepEqual(await readFile(join(f.archive,'a.json')),before);assert.equal(await readFile(f.path,'utf8'),f.original);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('profile recovery rechecks project binding before returning original drafts',async()=>{
 const f=await fixture(),offline=f.profile+'-offline',projectId='cccccccc-cccc-cccc-cccc-cccccccccccc',binding=join(f.profile,'ynx-local-project.json');try{
  await f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'retained original'},null);const valid={schemaVersion:1,projectId,workspace:f.workspace,profile:f.profile};await writeFile(binding,JSON.stringify(valid));await rename(f.profile,offline);
  const retry=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,localProjectId:projectId,processLease:async(_directory,task)=>task()});assert.equal((await retry.list()).status,'unavailable');await writeFile(join(offline,'ynx-local-project.json'),JSON.stringify({...valid,workspace:f.other}));await rename(offline,f.profile);
  assert.equal((await retry.list()).status,'unavailable');await writeFile(binding,JSON.stringify(valid));const result=await retry.list();assert.equal(result.status,'ready');assert.equal(result.entries[0].text,'retained original');
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('a live draft store does not adopt a replacement workspace at the same path',async()=>{
 const f=await fixture(),original=f.workspace+'-original';try{
  await f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'original unsaved draft'},null);await rename(f.workspace,original);await mkdir(f.workspace,{mode:0o700});await writeFile(f.path,f.original);
  const replacement=await f.store.list();assert.equal(replacement.status,'unavailable');
  await assert.rejects(f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'replacement draft'},null),{code:'RECOVERY_SCOPE'});
  await rm(f.workspace,{recursive:true});await rename(original,f.workspace);const restored=await f.store.list();assert.equal(restored.status,'ready');assert.equal(restored.entries[0].text,'original unsaved draft');
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('a fresh archive remains bound to its original workspace across a backend restart',async()=>{
 const f=await fixture(),original=f.workspace+'-original';try{
  await f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'original unsaved draft'},null);await rename(f.workspace,original);await mkdir(f.workspace,{mode:0o700});await writeFile(f.path,f.original);
  const restarted=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,processLease:async(_directory,task)=>task()});assert.equal((await restarted.list()).status,'unavailable');
  await assert.rejects(restarted.upsertSnapshot({uri:'untitled:other',baseHash:null,text:'replacement draft'},null),{code:'RECOVERY_SCOPE'});
  await rm(f.workspace,{recursive:true});await rename(original,f.workspace);const recovered=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile});const result=await recovered.list();assert.equal(result.status,'ready');assert.equal(result.entries[0].text,'original unsaved draft');
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('a substituted workspace identity marker cannot rebind an existing fresh archive',async()=>{
 const f=await fixture(),original=f.workspace+'-original',marker=join(f.archive,'workspace-identity.json');try{
  await f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'original unsaved draft'},null);const markerBefore=await readFile(marker),archiveBefore=await readFile(join(f.archive,'a.json'));
  await rename(f.workspace,original);await mkdir(f.workspace,{mode:0o700});await writeFile(f.path,f.original);const replacement=await stat(f.workspace,{bigint:true});
  await writeFile(marker,JSON.stringify({schema:1,device:String(replacement.dev),inode:String(replacement.ino)}));const store=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile});
  assert.equal((await store.list()).status,'unavailable');assert.deepEqual(await readFile(join(f.archive,'a.json')),archiveBefore);assert.equal(await readFile(f.path,'utf8'),f.original);
  await rm(f.workspace,{recursive:true});await rename(original,f.workspace);await writeFile(marker,markerBefore);assert.equal((await new DraftRecoveryStore({workspace:f.workspace,profile:f.profile}).list()).entries[0].text,'original unsaved draft');
 }finally{await rm(f.root,{recursive:true,force:true});}
});
for(const kind of ['changed','replaced with equal contents'])test(`a ${kind} workspace identity marker cannot be silently crossed by an in-flight checkpoint`,async()=>{
 const f=await fixture(),marker=join(f.archive,'workspace-identity.json'),io=createRequire(import.meta.url)('node:fs/promises'),open=io.open;let raced=false;
 try {
  await f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'original draft'},null);const first=await f.store.list();await f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'second draft'},{entry:first.entries[0],generation:first.generation});
  const snapshot=await f.store.list(),archive=join(f.archive,'a.json'),before=await readFile(archive),otherBefore=await readFile(join(f.archive,'b.json')),markerBefore=await readFile(marker);
  io.open=async function(path,...args){const handle=await open.call(this,path,...args);if(typeof path==='string'&&path.includes('/.pending-')&&!raced){raced=true;if(kind==='changed')await writeFile(marker,JSON.stringify({schema:1,device:'0',inode:'0'}));else{const substitute=marker+'-replacement';await writeFile(substitute,markerBefore,{mode:0o600});await rename(substitute,marker);}}return handle;};
  await assert.rejects(f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'new draft'},{entry:snapshot.entries[0],generation:snapshot.generation}),{code:'RECOVERY_SCOPE'});assert.equal(raced,true);assert.deepEqual(await readFile(archive),before);assert.deepEqual(await readFile(join(f.archive,'b.json')),otherBefore);
  await writeFile(marker,markerBefore);const recovered=await new DraftRecoveryStore({workspace:f.workspace,profile:f.profile}).list();assert.equal(recovered.status,'read-only');assert.ok(recovered.entries.some(entry=>entry.text==='new draft'));assert.equal(await readFile(f.path,'utf8'),f.original);
 }finally{io.open=open;await rm(f.root,{recursive:true,force:true});}
});
test('an earlier marker-bound archive remains readable without embedded workspace identity',async()=>{
 const f=await fixture();try{
  await f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'earlier marker-bound draft'},null);const archive=join(f.archive,'a.json'),envelope=JSON.parse(await readFile(archive,'utf8'));
  delete envelope.data.workspaceIdentity;envelope.sha256=hash(JSON.stringify(envelope.data));await writeFile(archive,JSON.stringify(envelope));
  const reopened=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile});const result=await reopened.list();assert.equal(result.status,'ready');assert.equal(result.entries[0].text,'earlier marker-bound draft');
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('a missing fresh-archive workspace binding cannot be treated as a legacy archive',async()=>{
 const f=await fixture();try{
  await f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'original unsaved draft'},null);const marker=join(f.archive,'workspace-identity.json');await rm(marker);
  const restarted=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,processLease:async(_directory,task)=>task()});assert.equal((await restarted.list()).status,'unavailable');
  await assert.rejects(restarted.upsertSnapshot({uri:'untitled:other',baseHash:null,text:'replacement draft'},null),{code:'RECOVERY_SCOPE'});
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('a retained workspace binding without its snapshots cannot be treated as an empty archive',async()=>{
 const f=await fixture(),archive=join(f.archive,'a.json'),retained=join(f.archive,'saved-original');try{
  await f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'original unsaved draft'},null);const before=await readFile(archive),markerBefore=await readFile(join(f.archive,'workspace-identity.json'));await rename(archive,retained);
  const reopened=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,processLease:async(_directory,task)=>task()});assert.equal((await reopened.list()).status,'unavailable');
  await assert.rejects(reopened.upsertSnapshot({uri:'untitled:other',baseHash:null,text:'replacement'},null),{code:'RECOVERY_DAMAGED'});assert.deepEqual(await readFile(retained),before);assert.deepEqual(await readFile(join(f.archive,'workspace-identity.json')),markerBefore);
  await rename(retained,archive);const restored=await reopened.list();assert.equal(restored.status,'ready');assert.equal(restored.entries[0].text,'original unsaved draft');
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('an interrupted first checkpoint with a complete pending snapshot remains recoverable',async()=>{
 const f=await fixture(),io=createRequire(import.meta.url)('node:fs/promises'),originalRename=io.rename,failure=Object.assign(Error('test checkpoint interruption'),{code:'EIO'});let interrupted=false;
 try {
  io.rename=async function(source,...args){if(typeof source==='string'&&source.includes('/.pending-')){interrupted=true;throw failure;}return originalRename.call(this,source,...args);};
  await assert.rejects(f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'interrupted original draft'},null),error=>error===failure);assert.equal(interrupted,true);
  io.rename=originalRename;const reopened=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile});const result=await reopened.list();assert.equal(result.status,'read-only');assert.equal(result.entries[0].text,'interrupted original draft');assert.equal(await readFile(f.path,'utf8'),f.original);
 }finally{io.rename=originalRename;await rm(f.root,{recursive:true,force:true});}
});
test('a capacity failure before the first checkpoint does not write a workspace binding',async()=>{
 const f=await fixture();try{
  const state=await f.store.load();await assert.rejects(f.store.persist(Array.from({length:65},(_,i)=>({uri:`untitled:${i}`,baseHash:null,text:'draft'})),state),{code:'RECOVERY_LIMIT'});
  await assert.rejects(readFile(join(f.archive,'workspace-identity.json')),{code:'ENOENT'});await f.store.upsertSnapshot({uri:'untitled:ok',baseHash:null,text:'retained'},null);assert.equal((await f.store.list()).entries[0].text,'retained');
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('a linked workspace binding is refused without reading or modifying its target',async()=>{
 const f=await fixture(),target=join(f.other,'foreign'),marker=join(f.archive,'workspace-identity.json');try{
  await f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'original unsaved draft'},null);await writeFile(target,'foreign content');await rm(marker);await symlink(target,marker);
  const restarted=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,processLease:async(_directory,task)=>task()});assert.equal((await restarted.list()).status,'unavailable');
  await assert.rejects(restarted.upsertSnapshot({uri:'untitled:other',baseHash:null,text:'replacement'},null),{code:'RECOVERY_SCOPE'});assert.equal(await readFile(target,'utf8'),'foreign content');
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test('an existing legacy draft remains readable without assigning unproved workspace identity',async()=>{
 const f=await fixture();try{
  const data={schema:1,workspaceHash:hash(f.workspace),generation:1,entries:[{uri:f.uri,baseHash:f.baseHash,text:'legacy draft'}]};await writeFile(join(f.archive,'a.json'),JSON.stringify({data,sha256:hash(JSON.stringify(data))}));
  const store=new DraftRecoveryStore({workspace:f.workspace,profile:f.profile,processLease:async(_directory,task)=>task()});assert.equal((await store.list()).entries[0].text,'legacy draft');
  await store.upsertSnapshot({uri:'untitled:other',baseHash:null,text:'new draft'},null);await assert.rejects(readFile(join(f.archive,'workspace-identity.json')),{code:'ENOENT'});
 }finally{await rm(f.root,{recursive:true,force:true});}
});
for(const kind of ['profile','archive'])test(`a live draft store retains its original ${kind} when that directory is replaced`,async()=>{
 const f=await fixture(),target=kind==='profile'?f.profile:f.archive,original=target+'-original';try{
  await f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'original unsaved draft'},null);await rename(target,original);await mkdir(target,{mode:0o700});
  assert.equal((await f.store.list()).status,'unavailable');await assert.rejects(f.store.upsertSnapshot({uri:f.uri,baseHash:f.baseHash,text:'replacement draft'},null),{code:'RECOVERY_SCOPE'});
  await rm(target,{recursive:true});await rename(original,target);const restored=await f.store.list();assert.equal(restored.status,'ready');assert.equal(restored.entries[0].text,'original unsaved draft');
 }finally{await rm(f.root,{recursive:true,force:true});}
});
