import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {bytes,exact,node,pinnedParent,stamp} from '../pins.mjs';
import {checkBase} from '../launch/templates.mjs';

const livePin='6ec38692f41c3c1f98dc5096c6d20a0829e6032b8d4213e7377fd413284c7f8f';
const firstPin='4eaae485a0e517391a206a39f127910756b161b8723fe1681b1f5a0117868669';
const here=import.meta.dirname;
function section(source,a,b){
  const start=source.indexOf(a),end=source.indexOf(b,start);
  exact(start>=0&&end>start&&source.lastIndexOf(a)===start,'CURRENT_SELECTOR_SHAPE');
  return source.slice(start,end);
}
function selectors(finalSDK){
  // Preserve the two SDK selectors verbatim. Do not include server-only
  // owner imports or its serve() method (only sealed backends may run it).
  const live=bytes(join(finalSDK,'src/wallet-reviewed-live.mjs'),livePin).toString();
  const first=bytes(join(here,'../launch/final-only.mjs'),firstPin).toString();
  return [
    "import {createHash} from 'node:crypto';",
    "import {readFileSync} from 'node:fs';",
    "import {canonicalJSON} from './canonical.js';",
    "import {productPlatformBinding} from './product-session-registry.js';",
    "const role='final',pkg=import.meta.url;",
    'function check(v,code){if(!v)fail(code);}',
    section(live,'const fail=code','// An operator can check'),
    section(live,'export function routeCurrentDATA','// On each separately'),
    section(live,'export function bindCurrentRoutesDATA','  // Invoke inside each existing'),
    '  return Object.freeze({select,retire(){retired=true;}});\n}',
    first
  ].join('\n');
}
const shared=['product-session-registry.json','src/canonical.js','src/product-session-registry.js',
 'src/gateway-admission.js','src/wallet-reviewed-live.mjs',
 ...['LICENSE','package.json','sha2.js','_md.js','_u64.js','utils.js'].map(name=>'node_modules/@noble/hashes/'+name)];
export function prepare(base,out){
  exact(process.versions.node==='26.7.0','FRONT_RUNTIME');
  bytes(process.execPath,node);
  exact(resolve(out)===out&&!fs.existsSync(out),'FRONT_FRESH_OUTPUT');
  pinnedParent(dirname(out));
  const final=checkBase(base,'final'),device=checkBase(base,'device');
  const files=new Map();
  for(const key of shared){
    const b=bytes(join(final.sdk,key));
    exact(b.equals(bytes(join(device.sdk,key))),'FRONT_DIFFERENT_SDK');
    if(!key.endsWith('wallet-reviewed-live.mjs'))files.set(key,b);
  }
  files.set('package.json',Buffer.from('{"type":"module","private":true}\n'));
  files.set('src/select.mjs',Buffer.from(selectors(final.sdk)));
  for(const file of ['ingress.mjs','transport.mjs','leaf.mjs'])files.set(file,bytes(join(here,file)));
  fs.mkdirSync(out,{mode:0o700});
  const folder=join(out,'release');
  for(const [key,data] of files){
    const file=join(folder,key);
    fs.mkdirSync(dirname(file),{recursive:true,mode:0o700});
    fs.writeFileSync(file,data,{flag:'wx',mode:0o444});
    exact(bytes(file).equals(data),'FRONT_COPY');
  }
  const manifest={version:'YNX-WALLET-INGRESS-PREPARATION/v1',installed:false,issued:false,
    endpoint:'https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current',
    release:stamp(folder),selectorSHA256:livePin,firstSelectorSHA256:firstPin,
    finalGraph:final.version.graph,deviceGraph:device.version.graph,buildNodeSHA256:node};
  fs.writeFileSync(join(out,'UNINSTALLED.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o444});
  return manifest;
}
if(import.meta.main){
  exact(process.argv.length===4,'EXPECTED_SPLIT_ROOT_AND_FRESH_OUTPUT');
  console.log(JSON.stringify(prepare(...process.argv.slice(2))));
}
