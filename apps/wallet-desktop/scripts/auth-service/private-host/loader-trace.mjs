// Only record attempts; no replacement bindings or module substitution.
import {registerHooks} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {inventory,check} from '../commissioning/stage.mjs';
const attempts=[];
if(!process.execArgv.includes('--no-addons'))throw Error('No Native load is allowed in this probe');
const root=join(process.argv[2],'packages/wallet-auth');
check(inventory(root).digest==='a0d01ce93d3436210eb0152cb6ffc8709aa104985c35eafbe9ef9477f32c3943','HOST_SDK');
const hooks=registerHooks({resolve(specifier,context,next){
  if(specifier.endsWith('original-auth-identity.node'))attempts.push('identity');
  return next(specifier,context);
}});
const src=join(process.argv[2],'packages/wallet-auth/src/original-wallet-service-private-dispatch.js');
const mod=await import(pathToFileURL(src));
const onImport=attempts.length;
let denial;
try{mod.createOriginalWalletServicePrivateDispatch(null,null,null);}catch(error){denial=error.code;}
hooks.deregister();
console.log(JSON.stringify({onImport,total:attempts.length,denial}));
if(onImport||attempts.length||denial!=='ORIGINAL_PRIVATE_NATIVE_BINDING_NOT_IMPLEMENTED')process.exitCode=1;
