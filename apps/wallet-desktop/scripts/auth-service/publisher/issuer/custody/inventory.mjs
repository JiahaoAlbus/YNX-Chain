// Offline measurements only. Never installs reviewed pins or an authority.
import {join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync} from 'node:fs';

export function inventory(native,node){
  const hash=b=>createHash('sha256').update(b).digest('hex');
  function file(path){
    if(!lstatSync(path).isFile())throw Error('REGULAR_FILE_REQUIRED');
    return hash(readFileSync(path));
  }
  const dir=dirname(import.meta.dirname);
  const files=['custody/sealed.mjs','custody/state.mjs','device.mjs','ledger.mjs','original.mjs','transport.mjs',
    '../protocol.mjs','../../commissioning/stage.mjs'];
  const list=files.map(rel=>[rel,file(join(dir,rel))]);
  return {launch:[native,node,join(import.meta.dirname,'host.mjs')].map(file),
    closure:hash(JSON.stringify(list)),files:list,approved:false,installed:false};
}
if(import.meta.main){
  if(process.argv.length!==4)throw Error('Expected mac-keychain and Node executable paths');
  console.log(JSON.stringify(inventory(...process.argv.slice(2)),null,2));
}
