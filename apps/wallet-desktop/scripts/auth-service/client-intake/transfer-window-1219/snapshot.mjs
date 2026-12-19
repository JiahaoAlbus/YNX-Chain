// Only code trees enter this list. In particular, never enumerate the service
// state, the registration inbox or the directory containing an intake graph.
import {lstatSync,readdirSync,readlinkSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {check} from '../../commissioning/stage.mjs';

const alias='apps/wallet-desktop/node_modules/@ynx-chain/wallet-auth';
const id=s=>[s.dev,s.ino,s.mode,s.uid,s.gid,s.nlink,s.size,s.birthtimeNs,s.mtimeNs,s.ctimeNs].join('/');
const stat=p=>lstatSync(p,{bigint:true});
export function retainCode(trees,leaves=[]){
  const paths=[],roots=[...trees,...leaves];
  function add(p,root,relative){
    const s=stat(p);
    check(paths.length<30000,'CURRENT_CODE_LIMIT');
    const record={p,id:id(s)};
    paths.push(record);
    if(s.isDirectory()){
      check(root,'CURRENT_CODE_DIRECTORY');
      const names=readdirSync(p).sort();
      record.names=JSON.stringify(names);
      for(const n of names){
        check(!['records','receive.sock'].includes(n)&&n.isWellFormed(),'CURRENT_CODE_TREE');
        add(join(p,n),root,join(relative,n));
      }
    }else if(s.isSymbolicLink()){
      check(root&&relative===alias&&readlinkSync(p)==='../../../../packages/wallet-auth'&&
        realpathSync.native(p)===join(root,'packages/wallet-auth'),'CURRENT_CODE_ALIAS');
      record.sdk=join(root,'packages/wallet-auth');
    }else check(s.isFile()&&s.nlink===1n,'CURRENT_CODE_FILE');
  }
  for(const p of roots){
    check(resolve(p)===p&&realpathSync.native(p)===p,'CURRENT_CODE_PATH');
    add(p,trees.includes(p)?p:null,'');
  }
  let closed=false,first;
  function current(){
    check(!closed,'CURRENT_CODE_CLOSED');
    if(first)throw first;
    try{
      for(const p of roots)check(realpathSync.native(p)===p,'CURRENT_CODE_PATH');
      for(const item of paths){
        check(id(stat(item.p))===item.id,'CURRENT_CODE_CHANGED');
        if(item.names)check(JSON.stringify(readdirSync(item.p).sort())===item.names,'CURRENT_CODE_CONTENTS');
        if(item.sdk)check(realpathSync.native(item.p)===item.sdk,'CURRENT_CODE_LINK');
      }
    }catch(e){first=e;throw e;}
  }
  function close(){closed=true;paths.length=0;}
  return Object.freeze({current,close,count:paths.length});
}
