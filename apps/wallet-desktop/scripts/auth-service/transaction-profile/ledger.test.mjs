import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,realpathSync,rmSync,linkSync,renameSync,copyFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {openJournal,provisionJournal,sha} from './ledger.mjs';
const supported={skip:process.platform!=='darwin'||!process.getuid()};
const bytes=Buffer.from('PUBLIC only, no approval');
const peer=sha('process'),op='preserved-operation',owner='0x'+'2'.repeat(40),challenge=sha('challenge');
function space(t){
 const dir=mkdtempSync(join(realpathSync(tmpdir()),'wallet-profile-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const inputs={uid:String(process.getuid()+1),serviceUid:String(process.getuid()),
   registrationDigest:sha('release'),realmId:sha('record')};
 assert.throws(()=>openJournal(dir,{...inputs,database:{device:'99',inode:'1',birthtimeNs:'1'}}));
 assert.equal(existsSync(join(dir,'original.sqlite')),false);
 const database=provisionJournal(dir,inputs);
 assert.throws(()=>provisionJournal(dir,inputs));
 const selection={...inputs,database};
 return {dir,selection,open:()=>openJournal(dir,selection)};
}
test('publisher history survives process exit on either side of the one-shot reservation',supported,t=>{
 const {open,dir,selection}=space(t);
 const child=source=>{
   const body=`import {openJournal,sha} from ${JSON.stringify(new URL('./ledger.mjs',import.meta.url))};
     const db=openJournal(${JSON.stringify(dir)},${JSON.stringify(selection)});
     const bytes=Buffer.from('PUBLIC only, no approval'),op='preserved-operation',owner='0x'+'2'.repeat(40);
     ${source}; process.kill(process.pid,'SIGKILL');`;
   const p=spawnSync(process.execPath,['--no-addons','--input-type=module','-e',body],{encoding:'utf8',timeout:10000});
   assert.equal(p.signal,'SIGKILL',p.stderr);
 };
 child("db.publish(op,sha('process'),owner,bytes,100,130)");
 let db=open();
 assert.equal(db.lookup(op).claimed,false);assert.deepEqual(db.lookup(op).bytes,bytes);
 assert.throws(()=>db.publish(op,peer,owner,bytes,100,130));db.close();
 for(const args of [[op,peer,sha('other'),challenge,120],[op,sha('other'),sha(bytes),challenge,120],
      [op,peer,sha(bytes),challenge,99],[op,peer,sha(bytes),challenge,130]]){
   db=open();assert.throws(()=>db.claim(...args));db.close();
 }
 child("db.claim(op,sha('process'),sha(bytes),sha('challenge'),120)");
 db=open();assert.equal(db.lookup(op).claimed,true);
 assert.throws(()=>db.claim(op,peer,sha(bytes),sha('other'),121));db.close();
 db=open();assert.equal(db.lookup(op).claimed,true);assert.deepEqual(db.lookup(op).bytes,bytes);db.close();
});
test('the profile is not transferable to a replacement file, realm, registration or user',supported,t=>{
 const {open,dir,selection}=space(t),path=join(dir,'original.sqlite');
 for(const change of [{registrationDigest:sha('wrong')},{realmId:sha('changed')},{uid:'99'}])
   assert.throws(()=>openJournal(dir,{...selection,...change}));
 const db=open();renameSync(path,path+'.original');copyFileSync(path+'.original',path);
 assert.throws(db.live);db.close();assert.throws(open);
 const second=space(t);linkSync(join(second.dir,'original.sqlite'),join(second.dir,'alias'));
 assert.throws(second.open);
});
test('a cold current guard cannot accept an older signed head, lower height or wall time',supported,t=>{
 const {open}=space(t);
 const view={sequence:2,floor:1,timeFloor:5,executionHeight:'9007199254740996',head:sha('head')};
 let db=open();db.observe(db.previous(),view,sha('current'));db.close();
 for(const ch of [{sequence:1},{head:sha('other')},{executionHeight:'9007199254740995'},{timeFloor:4},{floor:0}]){
   db=open();assert.deepEqual(db.previous(),view);
   assert.throws(()=>db.observe(view,{...view,...ch},sha('other')));
   db.close();
 }
 db=open();assert.deepEqual(db.previous(),view);db.close();
});
