// Issuer-only journal. There is no reset, overwrite, retry or implicit init.
import {DatabaseSync} from 'node:sqlite';
import {openSync,fsyncSync,closeSync,constants,lstatSync,realpathSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {check} from '../../commissioning/stage.mjs';

function secureParent(path){
  const dir=dirname(path);
  check(path===resolve(path)&&realpathSync(dir)===dir,'ISSUER_PATH');
  for(let p=dir;;p=dirname(p)){
    const s=lstatSync(p);
    check(s.isDirectory()&&(p===dir?s.uid===process.getuid()&&!(s.mode&0o077):
      [0,process.getuid()].includes(s.uid)&&!(s.mode&0o022)),'ISSUER_DIRECTORY');
    if(p==='/')break;
  }
}
function identity(path){
  secureParent(path);
  const s=lstatSync(path,{bigint:true});
  check(s.isFile()&&s.nlink===1n&&Number(s.uid)===process.getuid()&&(s.mode&0o7777n)===0o600n,'ISSUER_LEDGER');
  return {path,device:String(s.dev),inode:String(s.ino)};
}
export function initialize(path){
  secureParent(path);
  const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_RDWR|constants.O_NOFOLLOW,0o600);
  try{fsyncSync(fd);}finally{closeSync(fd);}
  const id=identity(path),db=new DatabaseSync(path);
  try{
    db.exec('PRAGMA journal_mode=DELETE;PRAGMA synchronous=EXTRA;PRAGMA fullfsync=ON;CREATE TABLE operations(id TEXT PRIMARY KEY, nonce TEXT NOT NULL UNIQUE, document TEXT NOT NULL) STRICT;');
  }finally{db.close();}
  const directory=openSync(dirname(path),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  try{fsyncSync(directory);}finally{closeSync(directory);}
  return id;
}

export function ledger(path,readOnly=false){
  const id=identity(path);
  // An existing identity is required before any open. Never create tables on recovery.
  const db=new DatabaseSync(path,{readOnly,allowExtension:false,timeout:500});
  const current=()=>check(JSON.stringify(identity(path))===JSON.stringify(id),'ISSUER_LEDGER_CHANGED');
  function read(operationId){
    current();
    const row=db.prepare('SELECT document FROM operations WHERE id=?').get(operationId);
    check(row,'ISSUER_ORIGINAL_NOT_FOUND');
    const op=JSON.parse(row.document);
    check(op.review.operationId===operationId,'ISSUER_LEDGER_INVALID');
    return op;
  }
  try{
    db.exec('PRAGMA trusted_schema=OFF;PRAGMA fullfsync=ON;PRAGMA synchronous=EXTRA;');
    check(db.prepare('PRAGMA journal_mode').get().journal_mode==='delete'&&
      db.prepare('PRAGMA synchronous').get().synchronous===3,'ISSUER_DURABILITY');
    current();
  }catch(error){db.close();throw error;}
  function transaction(work){
    check(!readOnly,'ISSUER_LOOKUP_ONLY');
    current();db.exec('BEGIN IMMEDIATE');
    let result;
    try{result=work();current();db.exec('COMMIT');}
    catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
    current();return result;
  }
  function update(operationId,mutate){
    return transaction(()=>{
      const op=read(operationId);
      mutate(op);
      db.prepare('UPDATE operations SET document=? WHERE id=?').run(JSON.stringify(op),operationId);
      return op;
    });
  }
  return {
    id,current,read,close:()=>db.close(),
    plan(data){
      transaction(()=>db.prepare('INSERT INTO operations VALUES (?,?,?)')
        .run(data.review.operationId,data.review.nonce,JSON.stringify(data)));
    },
    confirmPlan(operationId,guard){
      return update(operationId,op=>{
        guard();
        const at=Date.now();
        check(!op.confirmedAt&&!op.withdrawn&&at>=op.plannedAt&&at<op.review.issuedAt,'ISSUER_PREBIND_EXPIRED');
        op.confirmedAt=at;
      });
    },
    claim(operationId,phase,digest,guard,readbackDigest){
      return update(operationId,op=>{
        check(!op.withdrawn&&op.confirmedAt<op.review.issuedAt&&['receipt','role'].includes(phase),'ISSUER_BLOCKED');
        check(!op[phase],'ISSUER_LOOKUP_ONLY');
        if(phase==='role')check(op.receipt?.original&&op.selection.decision==='approved','ISSUER_RECEIPT_REQUIRED');
        guard(op);
        op[phase]={requestDigest:digest,readbackDigest,claimedAt:Date.now(),original:null};
      });
    },
    record(operationId,phase,digest,original,guard){
      return update(operationId,op=>{
        check(!op.withdrawn&&['receipt','role'].includes(phase)&&op[phase]?.requestDigest===digest&&
          !op[phase].original,'ISSUER_ORIGINAL_CONFLICT');
        guard(op);
        op[phase].original=original;op[phase].recordedAt=Date.now();
      });
    },
    withdraw(operationId,noticeDigest,guard){
      return update(operationId,op=>{
        check(!op.withdrawn,'ISSUER_WITHDRAWN');
        guard(op);op.withdrawn={noticeDigest,at:Date.now()};
      });
    }
  };
}
