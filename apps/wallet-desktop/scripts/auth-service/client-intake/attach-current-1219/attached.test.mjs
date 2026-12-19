// Use the actual assembled ordinary-user gateway; no holder, child, registration,
// keys, custody or injected authority. A syntactic descriptor is only DATA.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {statSync} from 'node:fs';
import {verifyHost} from './build.mjs';
import {bytes,node} from '../../native-registry/bootstrap/service-runtime/pins.mjs';

const [root]=process.argv.slice(2);
assert.equal(process.argv.length,3);
bytes(process.execPath,node);
verifyHost(root);
const loc='apps/wallet-desktop/scripts/auth-service/client-intake/attach-current-1219/';
const get=rel=>import(pathToFileURL(join(root,rel)));
const files=await get('packages/wallet-auth/scripts/runtime-image-commissioning/protected-inputs.mjs');
const {decode,locations,format}=await get(loc+'selection.mjs');
const {immutable}=await get(loc+'protection.mjs');
const {retainWalletIntake,ready,observeOriginal}=await get(loc+'attached.mjs');
const {openOriginalDeviceV4ServerCurrentBeforeHost:open,closeOriginalDeviceV4ServerCurrentAfterHost:close}
  =await get('packages/wallet-auth/scripts/original-device-v4-server-current-launcher.mjs');
const digest='ab'.repeat(32);
function description(){
  const {transfer}=locations(digest);
  return {format,registrationDigest:digest,selection:{applicationReference:'ae'.repeat(32),reviewReference:'bc'.repeat(32),
    operationId:'cd'.repeat(32),planSHA256:'de'.repeat(32),
    transfer:{uid:0,gid:0,path:transfer,mode:0o444,device:'1',inode:'2',bytes:13,sha256:'ef'.repeat(32)}}};
}
const parse=(v,key=digest)=>decode(Buffer.from(files.canonical(v)),key,files);
test('a descriptor is immutable, pinned to one registered device and names no action',()=>{
  const row=description();
  const parsed=parse(row);
  assert.ok(Object.isFrozen(parsed)&&Object.isFrozen(parsed.transfer));
  assert.deepEqual(parsed,row.selection);
  assert.throws(()=>parse(row,'ba'.repeat(32)));
  assert.throws(()=>locations('../'+digest));
  assert.throws(()=>locations('0'.repeat(64)));
  assert.throws(()=>decode(Buffer.from(files.canonical(row)+'\n'),digest,files));
  assert.throws(()=>decode(Buffer.from(JSON.stringify(row)),digest,files));
});
test('refuse a mutable source, unrelated proof reference, request-supplied path, privileges or live IDs',()=>{
  for(const mutate of [
    r=>r.requestDigest=digest,r=>r.selection.source={},r=>r.selection.sessionBinding=digest,
    r=>r.selection.completionOperationId=digest,r=>r.selection.authorized=true,
    r=>r.selection.reviewReference=r.selection.applicationReference,
    r=>r.selection.planSHA256='0'.repeat(64),r=>r.selection.operationId='',
    r=>r.selection.transfer.path=locations('cd'.repeat(32)).transfer,
    r=>r.selection.transfer.path+='/../a',r=>r.selection.transfer.uid=process.getuid(),
    r=>r.selection.transfer.gid=8,r=>r.selection.transfer.mode=0o644,
    r=>r.selection.transfer.bytes=65537,r=>r.selection.transfer.inode='02',
    r=>r.selection.transfer.device=1,r=>r.selection.transfer.sha256=''
  ]){
    const row=description();mutate(row);assert.throws(()=>parse(row));
  }
  assert.equal(statSync(root).uid,process.getuid());
  assert.throws(()=>immutable(root),{code:'WALLET_LINK_OWNER'});
});
test('a failed real device-current acquisition cannot select or query a private lookup',async()=>{
  const ref=await open();
  try{
    assert.equal(ready(ref),false);
    await assert.rejects(retainWalletIntake(ref),{code:'WALLET_LINK_NOT_READY'});
    let calls=0;
    await assert.rejects(observeOriginal(null,null,ref,null,{signal:new AbortController().signal},
      ()=>{calls++}),{code:'WALLET_LINK_CHANGED'});
    assert.equal(calls,0);
    assert.equal(ready({}),false);
    await assert.rejects(retainWalletIntake(Object.freeze({})),{code:'DEVICE_V4_SERVER_CURRENT_STARTUP_REQUIRED'});
  }finally{await close(ref)}
});
test('the only current success path requires original observation after proof and before disclosure',()=>{
  const route=bytes(join(root,'packages/wallet-auth/src/wallet-v4-route.mjs')).toString();
  const before=route.indexOf('if (!nonceConsumed || verified.authorized');
  const after=route.indexOf('await observeOriginal(');
  const success=route.indexOf('if(!revoke)return send(res,200,');
  assert.ok(before>0&&after>before&&success>after);
  assert.equal(route.match(/\bcurrentObserved:true/g)?.length,1);
  assert.match(route.slice(after,success),/assertFresh\(\);/);
  assert.equal(route.match(/await revokeOriginal\(/g)?.length,1);
  assert.ok(route.indexOf('await revokeOriginal(')>success);
});
verifyHost(root);
