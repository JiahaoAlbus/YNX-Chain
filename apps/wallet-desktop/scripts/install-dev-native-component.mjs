// Development-only inventory. An exact file match conveys no admission or identity.
import {createHash} from 'node:crypto';
import {lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

const pins=JSON.parse(readFileSync(new URL('./account-qa-native-v3.json',import.meta.url)));
const image='original-auth-identity.node';
function verify(directory){
  const root=realpathSync(directory);
  const result=new Map();
  for(const [file,digest] of Object.entries(pins)){
    if(file!==image&&!/^original-auth-runtime-libs\/[A-Za-z0-9][-A-Za-z0-9._]+$/.test(file))throw Error('Unexpected Native file');
    const where=join(root,file);
    const stat=lstatSync(where);
    if(realpathSync(where)!==where||!stat.isFile()||stat.size<1||stat.size>16777216)throw Error('Invalid Native component '+file);
    const bytes=readFileSync(where);
    if(createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('Native component mismatch '+file);
    result.set(file,bytes);
  }
  if(!result.has(image)||result.size!==9)throw Error('Incomplete dev Native inputs');
  return result;
}
export function verifyInstalledDevNative(directory){
  return {files:verify(directory).size,image:pins[image],admitted:false};
}
export function installDevNativeComponent(source,target){
  const contents=verify(source);
  if(realpathSync(target)!==resolve(target))throw Error('Native destination alias');
  mkdirSync(join(target,'original-auth-runtime-libs'));
  for(const [name,data] of contents)writeFileSync(join(target,name),data,{flag:'wx',mode:name.endsWith('.txt')||name.endsWith('.md')?0o644:0o755});
  return verifyInstalledDevNative(target);
}
