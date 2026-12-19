import {accessSync,constants,lstatSync,realpathSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {check} from '../../commissioning/stage.mjs';

// Refuse an ACL that grants this service write access even if mode bits look
// harmless. This is an additional guard, never a substitute for owner checks.
export function immutable(path){
  check(process.getuid()>0&&process.getuid()===process.geteuid()&&
    resolve(path)===path&&realpathSync.native(path)===path,'WALLET_LINK_OWNER');
  for(let p=path;;p=dirname(p)){
    const s=lstatSync(p);
    check(s.uid===0&&!(s.mode&0o022)&&(s.isDirectory()||p===path&&s.isFile()),
      'WALLET_LINK_OWNER');
    let denied=false;
    try{accessSync(p,constants.W_OK)}catch(e){
      if(!['EACCES','EROFS','EPERM'].includes(e.code))throw e;
      denied=true;
    }
    check(denied,'WALLET_LINK_WRITABLE');
    if(p==='/')break;
  }
}
