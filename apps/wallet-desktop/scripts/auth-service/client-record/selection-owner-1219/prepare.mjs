import {check} from '../../commissioning/stage.mjs';
import {denied,prepare} from './base.mjs';
if(import.meta.main)try{
  check(process.argv.length===4,'OWNER_PREPARE_USAGE');
  const plan=await prepare(...process.argv.slice(2));
  console.log(JSON.stringify({stage:plan.stage,sdkDigest:plan.sdkDigest,files:plan.files,
    prefixInventorySHA256:plan.prefixInventorySHA256,...denied}));
}catch(e){
  console.error(JSON.stringify({...denied,code:/^[A-Z0-9_]+$/.test(e?.code)?e.code:'OWNER_PREPARE_FAILED'}));
  process.exitCode=1;
}
