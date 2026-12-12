// Offline build observation. Uses the SDK's own schema validator, never executes
// code from the inspected application, never opens an account or loads the addon.
import {createHash} from 'node:crypto';
import {constants,closeSync,fstatSync,lstatSync,openSync,readFileSync,realpathSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {verifyInstalledDevNative} from './install-dev-native-component.mjs';
import {verifyInstalledAuthClosure} from './install-wallet-auth-closure.mjs';
import {inspectOriginalAuthRuntimeImageBindingV1DATA,ORIGINAL_AUTH_RUNTIME_IMAGE_BINDING_V1_PURPOSES}
  from '../../../packages/wallet-auth/native/original-auth-runtime-image-binding-v1.mjs';

function observe(path,limit,parents){
  if(realpathSync(path)!==path)throw Error('Image path alias');
  for(let p=dirname(path);;p=dirname(p)){
    const row=lstatSync(p);
    if(!row.isDirectory()||row.isSymbolicLink())throw Error('Image directory');
    if(row.uid!==0||(row.mode&0o022))parents.add(p);
    if(p==='/')break;
  }
  const fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
  try{
    const st=fstatSync(fd);
    if(!st.isFile()||st.size<1||st.size>limit||st.nlink!==1)throw Error('Image file');
    if(st.uid!==0||(st.mode&0o022))parents.add(path);
    const data=readFileSync(fd);
    for(const after of [lstatSync(path),fstatSync(fd)]){
      if(data.length!==st.size||['dev','ino','uid','gid','mode','nlink','size','mtimeMs','ctimeMs'].some(k=>after[k]!==st[k]))throw Error('Image changed');
    }
    return {path,bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')};
  }finally{closeSync(fd)}
}

export function inspectInstalledImage(app){
  const resources=resolve(app,'Contents/Resources');
  const root=join(resources,'packages/wallet-auth');
  const native=join(resources,'apps/wallet-desktop/native');
  const unprotected=new Set();
  const pin=(rel,max)=>observe(join(root,rel),max,unprotected);
  const measure=()=>{
    const privateFile=pin('src/original-http-binary-v5-client-private.js',16777216);
    return {version:'1',normalPackageRoot:root,
      fixedLoader:pin('src/original-auth-identity-fixed-native-image.js',16384),
      runtimeManifest:pin('native/original-ide-auth-runtime-manifest.json',1048576),
      implementingImage:observe(join(native,'original-auth-identity.node'),16777216,unprotected),
      privateModule:{...privateFile,uri:pathToFileURL(privateFile.path).href}};
  };
  const facts=measure();
  const component=verifyInstalledDevNative(native);
  const sdk=verifyInstalledAuthClosure(root);
  if(JSON.stringify(facts)!==JSON.stringify(measure())||facts.implementingImage.sha256!==component.image||
      facts.runtimeManifest.sha256!==sdk.manifestSHA256)throw Error('Inconsistent application bytes');
  const purposes=ORIGINAL_AUTH_RUNTIME_IMAGE_BINDING_V1_PURPOSES;
  const observed=purposes.map(purpose=>inspectOriginalAuthRuntimeImageBindingV1DATA(facts,purpose));
  return {...observed[0],purposes,unprotected:[...unprotected].sort(),sdk,component};
}
if(import.meta.main){
  if(process.argv.length!==3)throw Error('Expected one installed application directory');
  console.log(JSON.stringify(inspectInstalledImage(process.argv[2]),null,2));
}
