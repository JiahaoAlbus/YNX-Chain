// Real isolated files, SQLite transactions and process exit. No registration,
// credentials, signature, installed profile or authorization is used here.
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,realpathSync,rmSync,writeFileSync,readFileSync,lstatSync,
  renameSync,readdirSync,linkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {openJournal,sha} from './ledger.mjs';
import {measureDirectory,prepareJournalDATA,launchIdentityDATA} from './first-use.mjs';
const supported={skip:process.platform!=='darwin'||!process.getuid()};
const fields={uid:String(process.getuid()+1),serviceUid:String(process.getuid()),
  registrationDigest:sha('public registration'),initialRegistration:sha('public registration'),
  realmId:sha('isolated public test realm')};
function dir(t){
 const d=mkdtempSync(join(realpathSync(tmpdir()),'ynx-first-'));
 t.after(()=>rmSync(d,{recursive:true,force:true}));
 return d;
}
test('init process dies before replying: recover one exact read-only journal as unapproved DATA',supported,t=>{
 const store=dir(t),expected=measureDirectory(store);
 const path=join(store,'original.sqlite');
 const step=action=>prepareJournalDATA(action,store,fields,expected);
 assert.equal(step('inspect').authorized,false);
 assert.throws(()=>step('read-original'));
 assert.deepEqual(readdirSync(store),[]);
 const source=`import {prepareJournalDATA} from ${JSON.stringify(new URL('./first-use.mjs',import.meta.url))};
   prepareJournalDATA('initialize',${JSON.stringify(store)},${JSON.stringify(fields)},${JSON.stringify(expected)});
   process.kill(process.pid,'SIGKILL');`;
 const p=spawnSync(process.execPath,['--no-addons','--input-type=module','-e',source],{timeout:10000,encoding:'utf8'});
 assert.equal(p.signal,'SIGKILL',p.stderr);
 const before=lstatSync(path,{bigint:true}),original=readFileSync(path);
 const recovered=step('read-original');
 assert.equal(recovered.previousPinChecked,false);assert.equal(recovered.authorized,false);
 assert.equal(recovered.state,'history-unpinned');assert.equal(recovered.database.inode,String(before.ino));
 assert.deepEqual(step('read-original'),recovered);
 assert.throws(()=>step('initialize'),{code:'PQ_FIRST_USED_OR_CHANGED'});
 assert.throws(()=>prepareJournalDATA('read-original',store,{...fields,realmId:sha('other')},expected));
 assert.equal(lstatSync(path,{bigint:true}).mtimeNs,before.mtimeNs);
 assert.ok(readFileSync(path).equals(original));assert.deepEqual(readdirSync(store),['original.sqlite']);
 const pinned={...fields,database:recovered.database};
 assert.equal(prepareJournalDATA('verify-existing',store,pinned,expected).previousPinChecked,true);
 const db=openJournal(store,pinned);
 try{db.publish('original-op',sha('peer'),'0x'+'2'.repeat(40),Buffer.from('PUBLIC'),100,110);}finally{db.close();}
 assert.throws(()=>step('read-original'),{code:'PQ_FIRST_NOT_NEW'});
 const known=prepareJournalDATA('verify-existing',store,pinned,expected);
 assert.ok(known.used);assert.equal(known.authorized,false);
 const copy=join(dir(t),'old.sqlite');renameSync(path,copy);writeFileSync(path,readFileSync(copy),{flag:'wx',mode:0o600});
 assert.throws(()=>prepareJournalDATA('verify-existing',store,pinned,expected));
});
test('an empty directory after removal does not silently re-enter initial provisioning',supported,t=>{
 const store=dir(t),expected=measureDirectory(store);
 const initial=prepareJournalDATA('initialize',store,fields,expected);
 assert.equal(initial.state,'created-and-read');
 assert.ok(initial.previousPinChecked);assert.equal(initial.authorized,false);
 const path=join(store,'original.sqlite');
 linkSync(path,join(dir(t),'link'));
 assert.throws(()=>prepareJournalDATA('read-original',store,fields,expected));
 renameSync(path,join(dir(t),'retained'));
 assert.deepEqual(readdirSync(store),[]);
 assert.throws(()=>prepareJournalDATA('initialize',store,fields,expected));
 assert.throws(()=>prepareJournalDATA('read-original',store,fields,expected));
 assert.deepEqual(readdirSync(store),[]);
});
test('no replacement or recovery of interrupted initialization from an invalid file',supported,t=>{
 const store=dir(t),expected=measureDirectory(store);
 assert.throws(()=>prepareJournalDATA('initialize',store,{...fields,serviceUid:'1'},expected));
 const path=join(store,'original.sqlite');writeFileSync(path,Buffer.alloc(4096),{mode:0o600,flag:'wx'});
 assert.throws(()=>prepareJournalDATA('read-original',store,fields,expected));
 assert.throws(()=>prepareJournalDATA('initialize',store,fields,expected));
 assert.ok(readFileSync(path).equals(Buffer.alloc(4096)));
});
test('Darwin launch identity keeps exact second, nanosecond and 64-bit inode values',()=>{
 const raw={device:'42',inode:'10000000000000001',birthtimeNs:'1797130000000000001'};
 assert.deepEqual(launchIdentityDATA(raw),['42','10000000000000001','1797130000','1']);
 for(const invalid of [1,'1e8','0','',null,'18446744073709551616'])
   assert.throws(()=>launchIdentityDATA({...raw,inode:invalid}));
});
