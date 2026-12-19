// Setup is not transaction approval. The original launch image, local Apple
// user and account selection must survive both the prompt and the final read.
import {types} from 'node:util';
import {loadOriginalAuthIdentityNativeImage} from '../../../packages/wallet-auth/src/original-auth-identity-fixed-native-image.js';
import {refreshWalletImage} from './wallet-main-runtime.mjs';
import {inspectPublicConfirmation} from './wallet-client-review.mjs';
const fail=code=>{throw Object.assign(Error(code),{code,data:{code}});};
function method(native,key){
  const d=Object.getOwnPropertyDescriptor(native,key);
  if(!d||typeof d.value!=='function'||types.isProxy(d.value))fail('WALLET_CONFIRMATION_IMAGE');
  return (...args)=>{
    const pending=Reflect.apply(d.value,native,args);
    if(!types.isPromise(pending))fail('WALLET_CONFIRMATION_UNKNOWN');
    return pending;
  };
}
function point(bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length!==65||bytes.buffer instanceof SharedArrayBuffer)fail('WALLET_CONFIRMATION_UNKNOWN');
  const hex=bytes.toString('hex');inspectPublicConfirmation(hex);return hex;
}
async function currentImage({guard,stillHere}){
  let selected;
  const recheck=async()=>{
    await stillHere();guard.assert();
    await refreshWalletImage();guard.assert();
    const original=loadOriginalAuthIdentityNativeImage();
    if(!original||types.isProxy(original)||(selected&&selected!==original))fail('WALLET_CONFIRMATION_IMAGE');
    selected=original;
  };
  await recheck();
  return {selected,recheck};
}
function validate(create,operationId,address){
  if(typeof create!=='boolean'||!/^[a-f0-9]{64}$/.test(operationId)||typeof address!=='string'||!address.startsWith('ynx1'))
    fail('WALLET_CONFIRMATION_ORIGINAL');
}
export async function reviewDeviceProof({create,operationId,address,packet,guard,stillHere,inspect,claim},ask){
  validate(create,operationId,address);
  const {selected,recheck}=await currentImage({guard,stillHere});
  const read=method(selected,'originalPQConfirmationProofReadV1');
  let signed;
  if(create){
    const prepare=method(selected,'originalPQConfirmationEnrollmentProbeV1');
    const start=method(selected,'originalPQConfirmationProveV1');
    const challenge=await prepare(Buffer.from(packet));
    const input=inspect(challenge);
    await stillHere();guard.assert();
    if(await ask({operationId,address,digest:input.hash,expires:input.end})!==true)return null;
    await recheck();
    const current=await prepare(Buffer.from(packet));
    guard.assert();
    if(inspect(current).hash!==input.hash||!current.equals(challenge))fail('WALLET_CONFIRMATION_CHANGED');
    await recheck();
    claim(challenge);guard.assert();
    signed=await start(Buffer.from(packet),Buffer.from(input.hash,'ascii'));
    guard.assert();
    if(!Buffer.isBuffer(signed)||signed.buffer instanceof SharedArrayBuffer)fail('WALLET_CONFIRMATION_UNKNOWN');
    await recheck();
  }
  // Do not ask the key to produce a second signature if the acknowledgement
  // was lost. Read and verify the original Keychain result by the same packet.
  const saved=await read(Buffer.from(packet));
  await recheck();
  if(!Buffer.isBuffer(saved)||saved.buffer instanceof SharedArrayBuffer||(signed&&!signed.equals(saved)))
    fail('WALLET_CONFIRMATION_CHANGED');
  return Buffer.from(saved);
}
export async function reviewDeviceKey({create,operationId,address,guard,stillHere,claim},ask){
  validate(create,operationId,address);
  const {selected,recheck}=await currentImage({guard,stillHere});
  const read=method(selected,'originalPQConfirmationPublicV1');
  let created;
  if(create){
    const probe=method(selected,'originalPQConfirmationProbeV1');
    const start=method(selected,'originalPQConfirmationCreateV1');
    const pin=await probe();
    if(!Buffer.isBuffer(pin)||pin.buffer instanceof SharedArrayBuffer||pin.length!==64||
      !/^[a-f0-9]{64}$/.test(pin.toString('utf8')))fail('WALLET_CONFIRMATION_IMAGE');
    await stillHere();guard.assert();
    if(await ask({address,operationId,digest:pin.toString('utf8')})!==true)return null;
    await recheck();
    // Publish a non-repeatable attempt before calling Apple. The Native key
    // owner independently checks the protected permit and its own claim.
    claim();guard.assert();
    created=point(await start(pin));guard.assert();
    await recheck();
  }
  const value=point(await read());guard.assert();
  if(created&&created!==value)fail('WALLET_CONFIRMATION_CHANGED');
  await recheck();
  return value;
}
