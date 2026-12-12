// Diagnostic projection only. Never return a Native exception, path, request,
// cause, registration object, profile digest, transport or untrusted message.
import {types} from 'node:util';
import {lstatSync} from 'node:fs';
const allowed=new Set([
  'AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED','AUTH_IMAGE_SOURCE_UNRESOLVED',
  'AUTH_IMAGE_SOURCE_PRELOAD_EXPIRED','AUTH_IMAGE_SOURCE_SIGNED_BINDING',
  'WALLET_MAIN_NATIVE_EXPORTS_NOT_SUPPLIED'
]);
function ownCode(error){
  if(!error||typeof error!=='object'||types.isProxy(error))return null;
  return Object.getOwnPropertyDescriptor(error,'code')?.value;
}
function present(relative){
  try{
    const stat=lstatSync(new URL(relative,import.meta.url));
    return stat.isFile()&&stat.size>0;
  }catch{return false;}
}
export function runtimeReadiness(startup,identity,mode){
  // Never try loading the image to diagnose a failed admission. File presence
  // cannot establish identity; only report the result of the original attempt.
  const imagePresent=present('../native/original-auth-identity.node');
  const manifestPresent=present('../../../packages/wallet-auth/native/original-ide-auth-runtime-manifest.json');
  const state=startup.statusDATA(),identityLoaded=identity?.implementingModuleAvailable===true;
  let firstError=null;
  if(state.startupErrorPresent){
    const code=ownCode(state.startupError);
    if(allowed.has(code))firstError=code;
    else if(code==='MODULE_NOT_FOUND'&&!imagePresent)firstError='WALLET_NATIVE_COMPONENT_MISSING';
    else if(code==='ERR_DLOPEN_FAILED'||code==='MODULE_NOT_FOUND')firstError='WALLET_NATIVE_LOAD_FAILED';
    else firstError='WALLET_IDENTITY_STARTUP_FAILED';
  }else if(!identityLoaded||!state.completionRetained)firstError='WALLET_IDENTITY_STARTUP_FAILED';
  return Object.freeze({mode,firstError,imagePresent,manifestPresent,identityLoaded});
}
