import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';

export const h=bytes=>createHash('sha256').update(bytes).digest('hex');
export const exact=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
export const baseSDK='12d9920c15df3a4af5c6e8b1c95a5983b63b026844d9e20d1cbfae7781f05807';
export const joint='4e306d5c916befdfddadb715b82fccd00dcd41e00eca6e52a5772e3ef94a7892';
export const node='af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd';
export const final='product-session-device-registered-finalization-source-v4';
export const device='product-session-device-source-v4';
export function bytes(p,expected) {
  const s=fs.lstatSync(p);
  exact(s.isFile()&&s.nlink===1&&fs.realpathSync(p)===p&&resolve(p)===p,'FILE_INVALID');
  const b=fs.readFileSync(p),after=fs.lstatSync(p);
  exact(['dev','ino','size','mode','ctimeMs','uid','nlink'].every(k=>s[k]===after[k])&&
    b.length===s.size&&(!expected||h(b)===expected),'FILE_CHANGED');
  return b;
}
export function stamp(root){
  const files=[];
  function walk(rel){
    const p=join(root,rel),s=fs.lstatSync(p);
    if(s.isDirectory()){
      for(const name of fs.readdirSync(p).sort())walk(join(rel,name));
    }else{
      const b=bytes(p);
      files.push([rel,b.length,h(b)]);
    }
  }
  walk('');
  return {files:files.length,sha256:h(JSON.stringify(files))};
}
export function pinnedParent(root){
  const uid=process.getuid();
  exact(uid!==0&&uid===process.geteuid()&&fs.realpathSync(root)===root,'PRIVATE_PARENT');
  const s=fs.lstatSync(root);
  exact(s.uid===uid&&s.isDirectory()&&(s.mode&0o7777)===0o700,'PRIVATE_PARENT');
}
