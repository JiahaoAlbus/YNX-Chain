// No service control verbs. These actions require a separately installed,
// approved, running service. A diagnostic never issues a device identity.
import fs from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {check} from '../../commissioning/stage.mjs';
import {inspect,identityOf} from '../installer-1219/inspect.mjs';
import {normalized,service} from '../installer-1219/graph.mjs';
import {intakePeer,protectedIntakeEndpoint} from '../../../../src/wallet-client-ledger.mjs';
import {liveStamp} from './process.mjs';
import {applicationRef,localOriginal,readOnce} from './lookup.mjs';

const limits={queryOnly:true,serviceChanged:false,applicationWritten:false,approvalGranted:false,
 deviceRegistered:false,authorized:false,transactionAuthorized:false};
const hash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const desktop=join(service,'reader/apps/wallet-desktop');
const origin=name=>import(pathToFileURL(join(desktop,name)));
const dirId=p=>identityOf(fs.lstatSync(p,{bigint:true})).join('/');
const knownEndpoint=()=>intakePeer(protectedIntakeEndpoint,false);
export async function run(args){
 const [mode,release,operation,processStamp,reference,local]=args;
 const counts={watch:2,original:3,lookup:6};
 check(Object.hasOwn(counts,mode)&&args.length===counts[mode]&&hash(release)&&
  (mode==='watch'||hash(operation)),'INTAKE_RESUME_USAGE');
 const client=mode==='lookup',task=[client?'client':'reopen',release];
 const initial=inspect(task);
 if(client)normalized(service,true,true);
 const job=liveStamp(),base=dirId(service);
 function finish(){
  const after=inspect(task);
  check(JSON.stringify(initial)===JSON.stringify(after)&&base===dirId(service)&&job===liveStamp(),
    'INTAKE_DEPLOYMENT_CHANGED');
 }
 const common={...limits,processStamp:job,releaseSHA256:client?release:initial.releaseSHA256};
 if(mode==='watch'){
  finish();
  return {...common,state:'observed-running-process'};
 }
 if(!client){
  const {readIntakeOriginal}=await origin('scripts/auth-service/client-intake/receive.mjs');
  const read=()=>{
   const row=readIntakeOriginal('service',undefined,operation);
   check(row?.original&&row.operationId===operation,'INTAKE_ORIGINAL_MISSING');
   return applicationRef(operation,row.original);
  };
  const a=read();
  finish();
  check(read().reference===a.reference,'INTAKE_REQUEST_CHANGED');
  return {...common,state:'original-server-data-only',reference:a.reference};
 }
 check(hash(processStamp)&&hash(reference)&&job===processStamp,'INTAKE_CONFIRM_RUNNING_SERVICE');
 const {parseWalletApplication}=await origin('src/wallet-client-application.mjs');
 const read=()=>localOriginal(local,operation,reference,parseWalletApplication);
 const stable=knownEndpoint(),application=read();
 const receipt=await readOnce(application,()=>{
  check(stable===knownEndpoint()&&base===dirId(service)&&JSON.stringify(application)===JSON.stringify(read()),
   'INTAKE_DEPLOYMENT_CHANGED');
 });
 finish();
 check(stable===knownEndpoint()&&JSON.stringify(application)===JSON.stringify(read()),'INTAKE_LOCAL_CHANGED');
 return {...common,state:'original-ack-matched',reference,hasStoredReceipt:application.hasStoredReceipt,...receipt};
}
if(import.meta.main)try{
 console.log(JSON.stringify(await run(process.argv.slice(2))));
}catch(e){
 console.error(JSON.stringify({...limits,state:'UNKNOWN',
  error:/^[A-Z0-9_]{1,80}$/.test(e?.code)?e.code:'INTAKE_RECHECK_FAILED'}));
 process.exitCode=2;
}
