// Build-time only. The original versioned normal profile pins both the full
// source and the exact product projection. No record, key or Native image can
// be selected here. Presence of this closure is never runtime admission.
import {createHash} from 'node:crypto';
import {constants,closeSync,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {SDK49_NORMAL_AUTH,SDK49_NORMAL_PRODUCT_PINS,SDK49_NORMAL_COUNTS} from './sdk49-normal-profile.mjs';
const manifest='original-ide-auth-runtime-manifest.json';
const leaf='native/'+manifest;
const pin=SDK49_NORMAL_PRODUCT_PINS[manifest];
// Distinct development product. A client registration proposal has no role
// authority and may never be reported as the SDK49 release projection.
const clientLeaf='product-session-registry.json';
const clientEntry=Object.freeze({bytes:10912,sha256:'5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6'});
const clientPin=Object.freeze({bytes:118536,sha256:'fbfc333f3b4e53616ea6406c1037a388d85214035200ae99686e0baa9f3450dc'});
const sha=b=>createHash('sha256').update(b).digest('hex');
const stop=code=>{throw Object.assign(Error(code),{code});};
function rootOf(root){
  const dir=path.resolve(root);
  if(!lstatSync(dir).isDirectory()||realpathSync.native(dir)!==dir)stop('AUTH_BUILD_DIRECTORY_ALIAS');
  return dir;
}
function checked(root,name,pin){
  const file=path.join(root,name);
  if(!file.startsWith(root+path.sep)||realpathSync.native(file)!==file)stop('AUTH_BUILD_INPUT_ALIAS');
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size!==pin.bytes)stop('AUTH_BUILD_SIZE');
    const data=readFileSync(fd);
    if(data.length!==pin.bytes||sha(data)!==pin.sha256)stop('AUTH_BUILD_DIGEST');
    return data;
  }finally{closeSync(fd);}
}
export function verifyInstalledAuthClosure(destination){return verify(destination,pin);}
export function verifyWalletClientAuthClosure(destination){return verify(destination,clientPin);}
function verify(destination,expected){
  const root=rootOf(destination);
  const projected=JSON.parse(checked(root,leaf,expected));
  if(projected.files.length!==SDK49_NORMAL_COUNTS.auth)stop('AUTH_BUILD_PRODUCT_COUNT');
  for(const row of projected.files)checked(root,row.path,row);
  return Object.freeze({files:projected.files.length,manifestSHA256:expected.sha256});
}
export function installWalletAuthClosure(sourceRoot,destination){return project(sourceRoot,destination,false);}
// Only for a fresh SDK staging directory. The ordinary launcher and installed
// SDK are never rewritten. A missing input or collision aborts before output.
export function installWalletClientAuthClosure(sourceRoot,destination){return project(sourceRoot,destination,true);}
function project(sourceRoot,destination,client){
  const source=rootOf(sourceRoot),root=rootOf(destination);
  if(source===root)stop('AUTH_BUILD_NEEDS_FRESH_DESTINATION');
  const full=JSON.parse(checked(source,leaf,SDK49_NORMAL_AUTH));
  if(full.files.length!==SDK49_NORMAL_AUTH.files)stop('AUTH_BUILD_INPUT_COUNT');
  // Match the reviewed projection byte-for-byte, not a list of approximated
  // imports. Removing a new test, changing order or omitting a file fails.
  const rows=full.files.filter(row=>!row.path.startsWith('native/tests/')&&
    !row.path.startsWith('native/test-')&&!row.path.endsWith('.test.mjs'));
  let projected=Buffer.from(JSON.stringify({...full,files:rows}));
  if(sha(projected)!==pin.sha256||projected.length!==pin.bytes)stop('AUTH_BUILD_PRODUCT_MISMATCH');
  if(client){
    if(lstatSync(path.join(root,leaf),{throwIfNoEntry:false})||
       lstatSync(path.join(root,clientLeaf),{throwIfNoEntry:false}))stop('AUTH_CLIENT_FRESH_STAGING_REQUIRED');
    const entry=rows.find(r=>r.path===clientLeaf);
    const base=JSON.parse(checked(source,clientLeaf,entry));
    const mac={productId:'wallet',clientId:'ynx-wallet-macos-v1',displayName:'YNX Wallet',
      applicationId:'com.ynxweb4.wallet.macos',webOrigin:'https://wallet.ynxweb4.com',
      nativeCallback:'ynxwallet://wallet-auth/callback',platforms:['macos'],
      legacyCallbacks:['ynxwallet://wallet-auth/callback'],scopes:['account:read'],
      evmCompatible:false,sessionDurationSeconds:180};
    const clientBytes=Buffer.from(JSON.stringify({...base,products:[...base.products,mac]},null,2)+'\n');
    if(clientBytes.length!==clientEntry.bytes||sha(clientBytes)!==clientEntry.sha256)stop('AUTH_CLIENT_REGISTRY_MISMATCH');
    Object.assign(entry,clientEntry);
    projected=Buffer.from(JSON.stringify({...full,files:rows}));
    if(sha(projected)!==clientPin.sha256||projected.length!==clientPin.bytes)stop('AUTH_CLIENT_COHORT_MISMATCH');
    writeFileSync(path.join(root,clientLeaf),clientBytes,{flag:'wx',mode:0o644});
  }
  const native=path.join(root,'native');
  rootOf(native);
  let added=0;
  for(const row of rows){
    const file=path.join(root,row.path);
    if(lstatSync(file,{throwIfNoEntry:false})){
      checked(root,row.path,row);
      continue;
    }
    // Never repair a different package, JS runtime or dependency by copying
    // over it. Only stage the selected missing native-side inputs.
    if(!row.path.startsWith('native/'))stop('AUTH_BUILD_SDK_INCOMPLETE');
    const data=checked(source,row.path,row);
    let dir=native;
    for(const part of row.path.split('/').slice(1,-1)){
      dir=path.join(dir,part);
      if(!lstatSync(dir,{throwIfNoEntry:false}))mkdirSync(dir,{mode:0o755});
      rootOf(dir);
    }
    writeFileSync(file,data,{flag:'wx',mode:0o644});
    added++;
  }
  // Publish the manifest last. A failed copy leaves an incomplete output
  // directory, never a manifest purporting to attest it.
  writeFileSync(path.join(root,leaf),projected,{flag:'wx',mode:0o644});
  return {...(client?verifyWalletClientAuthClosure(root):verifyInstalledAuthClosure(root)),added};
}
