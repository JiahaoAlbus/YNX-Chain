// Build-owner handoff. No customer data, issuance credentials or loading of
// code from the measured app. Only the independent operator signs a profile.
import {inspectInstalledImage} from './inspect-installed-wallet-image.mjs';
import {OriginalAuthRuntimeImageFilesV1} from '../../../packages/wallet-auth/src/original-auth-runtime-image-files-v1.js';

export function measureInstalledAuthImage(app){
  const {runtimeImageBindingV1:binding,purposes,sdk,component,unprotected}=inspectInstalledImage(app);
  const checks=purposes.map(purpose=>{
    const original=new OriginalAuthRuntimeImageFilesV1(binding,purpose);
    let failure=null;
    try { original.open(); original.rehash(); original.current(); }
    catch(error){if(!/^AUTH_RUNTIME_FILES_[A-Z_]+$/.test(error.code??''))throw error;failure=error.code;}
    finally {original.close();}
    return {purpose,failure,heldFiles:original.statusDATA().held};
  });
  // Never produce an insertable selection for a user-writable location.
  return {version:1,sdk,component,checks,measurements:binding,sourceAdmission:false,
    nativeAdmission:false,profileSigned:false,
    ...(!unprotected.length&&checks.every(c=>!c.failure)?{selectionFields:{runtimeImageBindingV1:binding}}:{})};
}

if(import.meta.main){
  if(process.argv.length!==3)throw Error('Expected installed .app directory');
  const result=measureInstalledAuthImage(process.argv[2]);
  console.log(JSON.stringify(result,null,2));
  if(!result.selectionFields)process.exitCode=2;
}
