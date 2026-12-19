// The profile service owns this journal. No application-side database
// participates in deciding whether a sign attempt has already been claimed.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {join,dirname} from 'node:path';
import {openSync,fstatSync,lstatSync,realpathSync,fsyncSync,constants as F,closeSync} from 'node:fs';
export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export const check=(ok,code='PQ_SERVICE_LEDGER_INVALID')=>{
  if(!ok)throw Object.assign(Error(code),{code});
};
const positive=v=>typeof v==='string'&&/^[1-9][0-9]{0,19}$/.test(v);
const digest=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)&&!/^0+$/.test(v);
const validID=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(v);
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.birthtimeNs===b.birthtimeNs&&
  a.uid===b.uid&&a.gid===b.gid&&a.mode===b.mode;
const format='YNX-WALLET-PQ-PROFILE-DB/v2';
const schema=[
 'CREATE TABLE profile(realm TEXT PRIMARY KEY, version TEXT NOT NULL, uid TEXT NOT NULL, role_uid TEXT NOT NULL, initial_registration TEXT NOT NULL) STRICT',
 'CREATE TABLE observations(registration TEXT PRIMARY KEY, sequence INTEGER NOT NULL, floor INTEGER NOT NULL, head TEXT NOT NULL, timeFloor INTEGER NOT NULL, executionHeight TEXT NOT NULL, current_digest TEXT NOT NULL) STRICT',
 'CREATE TABLE reviews(operation TEXT PRIMARY KEY, realm TEXT NOT NULL, peer TEXT NOT NULL, registration TEXT NOT NULL, account TEXT NOT NULL, digest TEXT NOT NULL UNIQUE, original BLOB NOT NULL, selected_at INTEGER NOT NULL, valid_until INTEGER NOT NULL) STRICT',
 'CREATE TABLE claims(operation TEXT PRIMARY KEY REFERENCES reviews(operation), registration TEXT NOT NULL, digest TEXT NOT NULL UNIQUE, challenge TEXT NOT NULL UNIQUE, claimed_at INTEGER NOT NULL) STRICT'
];
function checkSchema(db){
 const original=db.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid").all();
 check(original.length===schema.length&&original.every((r,i)=>r.sql===schema[i]));
 check(db.prepare('PRAGMA quick_check').get().quick_check==='ok'&&!db.prepare('PRAGMA foreign_key_check').get());
}
function namespace(fields){
 const {uid,serviceUid,registrationDigest,realmId}=fields;
 check(positive(uid)&&positive(serviceUid)&&uid!==serviceUid&&serviceUid===String(process.getuid())&&
    digest(registrationDigest)&&digest(realmId));
 const original=fields.initialRegistration??registrationDigest;
 check(digest(original));
 return [realmId,format,uid,serviceUid,original];
}
function location(directory){
 const parent=lstatSync(directory,{bigint:true});
 check(realpathSync.native(directory)===directory&&parent.isDirectory()&&parent.uid===BigInt(process.getuid())&&
   (parent.mode&0o7777n)===0o700n&&parent.uid!==0n);
 return {file:join(directory,'original.sqlite'),parent};
}
function handle(file,create){
 // Check identity before SQLite is permitted to touch an existing file.
 // Do not silently create an empty journal on a cold launch.
 const db=new DatabaseSync(file,{enableForeignKeyConstraints:true,allowExtension:false,timeout:0,
   enableDoubleQuotedStringLiterals:false});
 try{
   db.exec('PRAGMA trusted_schema=OFF;PRAGMA temp_store=MEMORY;PRAGMA foreign_keys=ON;PRAGMA fullfsync=ON;PRAGMA synchronous=FULL');
   if(create)db.exec('PRAGMA journal_mode=DELETE');
   check(db.prepare('PRAGMA journal_mode').get().journal_mode==='delete'&&
      db.prepare('PRAGMA fullfsync').get().fullfsync===1&&db.prepare('PRAGMA synchronous').get().synchronous===2);
   return db;
 }catch(e){try{db.close();}catch{}throw e;}
}
function descriptor(path,dbStat){
 const fd=openSync(path,F.O_RDONLY|F.O_NOFOLLOW|F.O_NONBLOCK);
 try{
  const stat=fstatSync(fd,{bigint:true});
  check(stat.uid===BigInt(process.getuid())&&stat.nlink===1n&&stat.isFile()&&stat.size>=4096n&&
    (stat.mode&0o7777n)===0o600n&&stat.dev.toString()===dbStat.device&&stat.ino.toString()===dbStat.inode&&
    stat.birthtimeNs.toString()===dbStat.birthtimeNs&&same(stat,lstatSync(path,{bigint:true})));
  return {fd,stat};
 }catch(e){try{closeSync(fd);}catch{}throw e;}
}
// Offline explicit first use only. No automatic repair, reuse, reset or
// empty-DB inference. A failed first use keeps the new file for inspection.
export function provisionJournal(directory,fields){
 const {file,parent}=location(directory),values=namespace(fields);
 check(values.at(-1)===fields.registrationDigest);
 const fd=openSync(file,F.O_CREAT|F.O_EXCL|F.O_WRONLY|F.O_NOFOLLOW,0o600);
 let db;
 try{
  const before=fstatSync(fd,{bigint:true});
  check(before.isFile()&&before.nlink===1n&&same(before,lstatSync(file,{bigint:true})));
  db=handle(file,true);
  db.exec('BEGIN EXCLUSIVE');
  for(const stmt of schema)db.exec(stmt);
  db.prepare('INSERT INTO profile VALUES(?,?,?,?,?)').run(...values);
  db.exec('COMMIT');checkSchema(db);db.close();db=null;
  fsyncSync(fd);
  const dirfd=openSync(directory,F.O_DIRECTORY|F.O_NOFOLLOW|F.O_RDONLY);
  try{check(same(parent,fstatSync(dirfd,{bigint:true})));fsyncSync(dirfd);}finally{closeSync(dirfd);}
  check(same(before,lstatSync(file,{bigint:true})));
  return Object.freeze({device:String(before.dev),inode:String(before.ino),birthtimeNs:String(before.birthtimeNs)});
 }finally{try{db?.close();}finally{closeSync(fd);}}
}
// Read the initial identity after a lost provisioning response. This never
// runs CREATE, journal rollback or a second provisioning attempt. The
// independently recorded inode remains mandatory for all signing traffic.
// A cold read without a prior file pin is a candidate for operator review,
// never evidence that the file is the original or has not been rolled back.
export function inspectJournalIdentityDATA(directory,fields){
 const {file,parent}=location(directory),values=namespace(fields);
 const raw=lstatSync(file,{bigint:true});
 const database=fields.database??{device:String(raw.dev),inode:String(raw.ino),birthtimeNs:String(raw.birthtimeNs)};
 const {fd,stat}=descriptor(file,database);
 let db;
 const still=()=>{
   const now=fstatSync(fd,{bigint:true});
   check(same(parent,lstatSync(directory,{bigint:true}))&&same(now,stat)&&
     same(stat,lstatSync(file,{bigint:true}))&&now.nlink===1n&&now.ctimeNs===stat.ctimeNs&&
     now.mtimeNs===stat.mtimeNs&&now.size===stat.size,'PQ_SERVICE_LEDGER_CHANGED');
 };
 try{
   still();
   db=new DatabaseSync(file,{readOnly:true,allowExtension:false});
   db.exec('PRAGMA query_only=ON;PRAGMA trusted_schema=OFF;PRAGMA foreign_keys=ON;BEGIN');
   check(db.prepare('PRAGMA query_only').get().query_only===1);
   checkSchema(db);
   const rows=db.prepare('SELECT * FROM profile').all();
   check(rows.length===1&&JSON.stringify(Object.values(rows[0]))===JSON.stringify(values));
   const used=['observations','reviews','claims'].some(n=>!!db.prepare('SELECT 1 FROM '+n+' LIMIT 1').get());
   db.exec('ROLLBACK');
   db.close();db=null;
   still();
   return Object.freeze({database:Object.freeze({...database}),used,
     previousPinChecked:fields.database!==undefined&&fields.database!==null,authorized:false});
 }finally{try{db?.close();}finally{closeSync(fd);}}
}
export function openJournal(directory,fields){
 const {file,parent}=location(directory),{registrationDigest:reg,realmId:realm,database}=fields;
 const values=namespace(fields);
 check(positive(database.device)&&positive(database.inode)&&positive(database.birthtimeNs));
 const {fd,stat}=descriptor(file,database);
 let db,closed=false,unknown=false;
 function live(){
  check(!closed&&!unknown&&same(parent,lstatSync(dirname(file),{bigint:true}))&&
    same(stat,fstatSync(fd,{bigint:true}))&&same(stat,lstatSync(file,{bigint:true}))&&
    fstatSync(fd,{bigint:true}).nlink===1n,'PQ_SERVICE_LEDGER_CHANGED');
 }
 function close(){
  check(!closed);closed=true;
  try{db?.close();}finally{closeSync(fd);}
 }
 try{
  live();db=handle(file,false);live();checkSchema(db);
  const profiles=db.prepare('SELECT * FROM profile').all();
  check(profiles.length===1&&JSON.stringify(Object.values(profiles[0]))===JSON.stringify(values));
  live();
 }catch(e){try{close();}catch{}throw e;}
 const transaction=fn=>{
   live();
   db.exec('BEGIN IMMEDIATE');
   try{
     live();const result=fn();live();
     db.exec('COMMIT');live();
     return result;
   }catch(e){
     // Even if COMMIT threw after taking effect, a fresh operation is never
     // authorized by this error. Reopen and look up the old identifier only.
     unknown=true;try{if(db.isTransaction)db.exec('ROLLBACK');}catch{}
     throw e;
   }
 };
 // Final image and short-lived device read profiles have independent
 // source heads. Reusing a sequence across roles is not permitted.
 function stream(kind){
   check(kind==='installed'||kind==='device');
   return kind==='installed'?reg:sha('YNX-DEVICE-READ/'+reg);
 }
 const previous=(kind='installed')=>{
   live();
   const row=db.prepare('SELECT sequence,floor,head,timeFloor,executionHeight FROM observations WHERE registration=?').get(stream(kind));
   return row?{...row}:{sequence:0,floor:0,head:'',timeFloor:0,executionHeight:'0'};
 };
 const observe=(old,copy,currentDigest,kind='installed')=>transaction(()=>{
   const p=previous(kind);
   const {sequence,floor,head,timeFloor,executionHeight}=copy;
   check(digest(currentDigest)&&digest(head)&&[sequence,floor,timeFloor].every(Number.isSafeInteger)&&
    sequence>=floor&&sequence>=p.sequence&&floor>=p.floor&&timeFloor>=p.timeFloor&&
    positive(executionHeight)&&BigInt(executionHeight)>=BigInt(p.executionHeight)&&
    (sequence!==p.sequence||p.head===''||head===p.head)&&
    Object.keys(p).every(k=>p[k]===old[k]),'PQ_SERVICE_CURRENT_ROLLBACK');
   db.prepare('INSERT OR REPLACE INTO observations VALUES(?,?,?,?,?,?,?)')
     .run(stream(kind),sequence,floor,head,timeFloor,executionHeight,currentDigest);
 });
 function lookup(op){
   live();check(validID(op));
   const row=db.prepare('SELECT * FROM reviews WHERE operation=?').get(op);
   if(!row)return null;
   const claim=db.prepare('SELECT * FROM claims WHERE operation=?').get(op);
   const bytes=Buffer.from(row.original);
   check(bytes.length>0&&bytes.length<=8388608&&sha(bytes)===row.digest&&
     row.realm===realm&&digest(row.registration)&&(!claim||
       (claim.digest===row.digest&&claim.registration===row.registration&&claim.claimed_at>=row.selected_at&&
        claim.claimed_at<row.valid_until&&digest(claim.challenge))));
   return {digest:row.digest,bytes,account:row.account,peer:row.peer,registration:row.registration,
     at:row.selected_at,expires:row.valid_until,claimed:!!claim};
 }
 const publish=(op,peer,account,bytes,at,expires)=>transaction(()=>{
   check(validID(op)&&digest(peer)&&/^0x[0-9a-f]{40}$/.test(account)&&
     Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=8388608&&Number.isSafeInteger(at)&&
     Number.isSafeInteger(expires)&&expires>at&&expires-at<=30000);
   check(!lookup(op),'PQ_SERVICE_ORIGINAL_ONLY');
   db.prepare('INSERT INTO reviews VALUES(?,?,?,?,?,?,?,?,?)')
     .run(op,realm,peer,reg,account,sha(bytes),bytes,at,expires);
   check(lookup(op).bytes.equals(bytes));
 });
 const claim=(op,peer,expected,challenge,at)=>transaction(()=>{
   const selected=lookup(op);
   check(selected&&!selected.claimed&&selected.registration===reg&&digest(challenge)&&Number.isSafeInteger(at)&&
     selected.digest===expected&&selected.peer===peer&&at>=selected.at&&at<selected.expires,
     'PQ_SERVICE_ORIGINAL_ONLY');
   db.prepare('INSERT INTO claims VALUES(?,?,?,?,?)').run(op,reg,expected,challenge,at);
   check(lookup(op).claimed);
 });
 return Object.freeze({previous,observe,publish,claim,lookup,live,close});
}
