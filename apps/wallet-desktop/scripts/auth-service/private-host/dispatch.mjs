// Applied only to an isolated service6 successor before placing the identity plugin.
// A loaded module is not a lifetime, owner, registration or approval. All of
// those checks stay with the original launcher, native handle and service.
import {check,sha,file} from '../commissioning/stage.mjs';
import {join} from 'node:path';
const source='src/original-wallet-service-private-dispatch.js';
const test='test/original-auth-identity-private-joint-registration.test.mjs';
function replace(text,from,to){
  const parts=text.split(from);
  check(parts.length===2,'HOST_PATCH_PREIMAGE');
  return parts.join(to);
}
export function changes(sdk){
  const before=file(join(sdk,source));
  check(sha(before)==='00b4b3c62c7ee1852a6b60a57324667ddc05c0b0842503e3105b83e1b6b2df2e','HOST_DISPATCH_PREIMAGE');
  const binding='const originalNativeServiceBinding=loadFixedOriginalNativeServiceBinding();';
  const marker=" if(originalNativeServiceBinding===null)fail('ORIGINAL_PRIVATE_NATIVE_BINDING_NOT_IMPLEMENTED');";
  let updated=replace(before.toString(),binding+'\n','');
  updated=replace(updated,marker,' '+binding+'\n'+marker);
  updated=replace(updated,
    "  const native=createRequire(new URL('.',import.meta.url))(fileURLToPath(new URL('../../../apps/wallet-desktop/native/original-auth-identity.node',import.meta.url)));",
    `  // Only the original launcher may initiate loading, after the independent
  // observer lifetime check. Decoding a request never starts a Native load.
  const load=createRequire(new URL('.',import.meta.url));
  const target=fileURLToPath(new URL('../../../apps/wallet-desktop/native/original-auth-identity.node',import.meta.url));
  const existing=load.cache[target];
  if(!existing?.loaded||existing.filename!==target)return null;
  const native=load(target);
  if(load.cache[target]!==existing||existing.exports!==native)return null;`);
  // The original SDK test supplies a lexical path-decoding shim. Preserve its
  // call counts and negative cases; model the cache only after first load.
  const previous=file(join(sdk,test));
  check(sha(previous)==='c59e34dbf66f21a38280525fb1f2680069d361292eb4eeb6d3282e00131332b4','HOST_PATH_TEST_PREIMAGE');
  let next=replace(previous.toString(),'vault={},targets=[];','vault={},targets=[],cache=Object.create(null);');
  next=replace(next,'createRequire:value=>target=>{','createRequire:value=>Object.assign(target=>{');
  next=replace(next,"throw Error('TEST_ONLY_MODULE_REFUSED');return native;}});",
    "throw Error('TEST_ONLY_MODULE_REFUSED');cache[target]??={loaded:true,filename:target,exports:native};return native;},{cache})});");
  next=replace(next,'const f=setup(directory);f.c.initialize(f.vault);','const f=setup(directory);assert.equal(f.c.dispatchBinding(),null);assert.equal(f.targets.length,0);f.c.initialize(f.vault);');
  const pathCase='test/original-wallet-service-private-dispatch.test.mjs';
  const pathRaw=file(join(sdk,pathCase));
  check(sha(pathRaw)==='b7a66df0a6170532d8b6b809de3aa2291532d3f8da511586bbfb362e8d760c45','HOST_LOADER_TEST_PREIMAGE');
  let pathTest=replace(pathRaw.toString(),'base=value.href;return target=>{targets.push(target);','base=value.href;return Object.assign(target=>{targets.push(target);');
  pathTest=replace(pathTest,"throw Error('TEST_ONLY_LOAD_REFUSED');return native;};}});",
    "throw Error('TEST_ONLY_LOAD_REFUSED');return native;},{cache:{[expected]:{loaded:true,filename:expected,exports:native}}});}});");
  return new Map([[source,Buffer.from(updated)],[test,Buffer.from(next)],[pathCase,Buffer.from(pathTest)]]);
}
