// Process-local memory only: no enrollment, cross-process lock or authority.
// Resolve existing ancestors so aliases share a key even for a new profile.
import path from 'node:path';
import {realpathSync} from 'node:fs';
export function privateFileObservationKey(file){
 if(typeof file!=='string'||!path.isAbsolute(file))throw Error('INVALID_PRIVATE_FILE_PATH');
 const full=path.resolve(file),missing=[];let probe=path.dirname(full);
 for(;;){
  try{return path.join(realpathSync.native(probe),...missing.reverse(),path.basename(full));}
  catch(error){if(error?.code!=='ENOENT')throw error;const parent=path.dirname(probe);if(parent===probe)throw error;missing.push(path.basename(probe));probe=parent;}
 }
}

// Process-only evidence and in-flight count, not a mutex, durable enrollment,
// or a cross-process lock. All aliases resolved to the same key share it.
const privateFileObservations=new Map();
export function privateFileObservation(file){
 const key=privateFileObservationKey(file);let state=privateFileObservations.get(key);
 if(!state){state={observed:false,writers:0};privateFileObservations.set(key,state);}
 return Object.freeze({
  required:()=>state.observed||state.writers>0,
  observe:()=>{state.observed=true;},
  beginWrite:()=>{
   state.writers++;let ended=false;
   return uncertain=>{if(ended)throw Error('PRIVATE_FILE_OBSERVATION_ALREADY_ENDED');ended=true;if(uncertain)state.observed=true;state.writers--;};
  },
 });
}
