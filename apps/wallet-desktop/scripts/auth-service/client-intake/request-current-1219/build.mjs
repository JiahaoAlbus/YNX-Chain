// Produce a separate, non-admitted Auth service graph. Both the input set
// and the complete output set are fixed. No installation or issuer selection.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {baseSDK,bytes,exact,h,joint,node,pinnedParent,stamp} from '../../native-registry/bootstrap/service-runtime/pins.mjs';
import {linkedRelease,linkedSDK,sdkDir,verifyRelease} from '../../native-registry/bootstrap/service-runtime/link/standalone.mjs';

export const outputSDK='1d31473b1df3eca18e3c0db338c286b371ba65d638a1af4adb078d16e3126391';
export const outputRelease='cec7512cb203283713f08c7b568b7830d2f0ebad6f0854b8b0c82f47a96d2535';
const runtime=resolve(import.meta.dirname,'../../native-registry/bootstrap/service-runtime');
const store='src/product-pair-session-v4-store.js',route='src/wallet-v4-route.mjs';
const input={
  [store]:'6b07efb0cfd6d2091c4e27c33ca0bd4ef2a8de7fb68be41d8907ba0900d7edd8',
  [route]:'0dca0e2f9be0a8ccc6bc4894b4a745447559d44fce93fac21791f1ba0435787c'
};
const read=(name,pin)=>bytes(join(import.meta.dirname,name+'.inc'),pin).toString();
function change(text,from,to){
  const parts=text.split(from);
  exact(parts.length===2,'WALLET_COMPLETION_PARENT_MISMATCH');
  return parts.join(to);
}
function before(text,mark,addition){return change(text,mark,addition+mark);}
export function verifyOutput(root){
  const sdk=stamp(join(root,sdkDir)),release=stamp(root);
  exact(sdk.files===10433&&sdk.sha256===outputSDK&&release.files===10436&&
    release.sha256===outputRelease,'WALLET_COMPLETION_GRAPH');
  return {sdk,release};
}
function delta(sdk){
  let s=bytes(join(sdk,store),input[store]).toString();
  let v=bytes(join(sdk,route),input[route]).toString();
  s=before(s,'  walletSessionLocator(binding,at){',
    read('completion-read','c037966f9b646ceb861156bda728bfb0fb23031484cb206b919e41eef9a9dca0'));
  const currentMethod='  readDeviceCurrent({actor,registrationId,sessionBinding,at}){';
  const sections=s.split(currentMethod);
  exact(sections.length===2,'WALLET_COMPLETION_CURRENT_MISMATCH');
  s=sections[0]+currentMethod+before(sections[1],'   const completion=JSON.parse(completeOperation.input_original);',
    read('operation-check','64b63ff5876007014edf1b9df27252038dd6c3610abe81c40e64f644b88f05d2'));
  v=before(v,'    let nonceConsumed=false,held;',
    read('route-read','259dc9210e3a6e4a7ee24657344da3bd6fc04a825088f15965f653622c0cdc17'));
  v=before(v,'        store.consumeHTTPNonce({actor,','        retainedCompletion=completion();\n');
  v=before(v,'    if(!revoke)return send(res,200,',
    "    if(!retainedCompletion||completion()!==retainedCompletion)fail('WALLET_V4_CHANGED');\n");
  return {[store]:s,[route]:v};
}
function emit(p,data,mode=0o600){fs.writeFileSync(p,data,{mode,flag:'wx'});}
export function assemble(oldRoot,out){
  exact(process.getuid()>0&&process.execArgv.includes('--no-addons'),'WALLET_COMPLETION_REVIEW_PROCESS');
  const binary=bytes(process.execPath,node);
  const licenses={
    'NODE-LICENSE':bytes(join(dirname(process.execPath),'NODE-LICENSE'),'5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace'),
    'OPENSSL-LICENSE':bytes(join(dirname(process.execPath),'OPENSSL-LICENSE'),'7d5450cb2d142651b8afa315b5f238efc805dad827d91ba367d8516bc9d49e7a')
  };
  pinnedParent(dirname(out));
  exact(resolve(oldRoot)===oldRoot&&fs.realpathSync(oldRoot)===oldRoot&&
    resolve(out)===out&&!fs.existsSync(out)&&!out.startsWith(oldRoot+'/')&&
    !out.startsWith(dirname(process.execPath)+'/'),'WALLET_COMPLETION_NEW_OUTPUT');
  verifyRelease(oldRoot);
  const from=join(oldRoot,sdkDir),target=join(out,'release'),to=join(target,sdkDir);
  const files=delta(from);
  fs.mkdirSync(out,{mode:0o700});
  fs.cpSync(oldRoot,target,{recursive:true,force:false,errorOnExist:true,
    mode:fs.constants.COPYFILE_FICLONE,
    filter:p=>!p.startsWith(from+'/')||!Object.hasOwn(files,p.slice(from.length+1))});
  const changes={};
  for(const [key,text] of Object.entries(files)){
    emit(join(to,key),text);
    changes[key]={from:input[key],to:h(bytes(join(to,key)))};
  }
  verifyRelease(oldRoot);
  const {sdk,release}=verifyOutput(target);
  const previous=bytes(join(runtime,'pins.mjs'),'39d0ebded13d9699bd73d216e64659a83b770ac961503e560b78bcfa0cf71f2e').toString();
  const pins=change(change(previous,baseSDK,outputSDK),joint,outputRelease);
  const probe=bytes(join(runtime,'probe.mjs'),'04f99dd6e74069096f22bc46095145e6d129f67e1a3503c83c20f9149b028260').toString();
  emit(join(out,'pins.mjs'),pins);
  emit(join(out,'probe.mjs'),change(probe,'actual.files===10430','actual.files===10433'));
  for(const [key,license] of Object.entries(licenses))emit(join(out,key),license);
  emit(join(out,'node'),binary,0o500);
  bytes(join(out,'node'),node);
  const result={linkedSDK,linkedRelease,sdk,release,changes,node,issued:false,selected:false,
    installed:false,authorized:false,transactionAuthorized:false};
  emit(join(out,'UNADMITTED.json'),JSON.stringify(result));
  return result;
}
if(import.meta.main){
  exact(process.argv.length===4,'USAGE');
  console.log(JSON.stringify(assemble(...process.argv.slice(2))));
}
