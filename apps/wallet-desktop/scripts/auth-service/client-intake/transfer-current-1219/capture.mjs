// Run offline as the existing supervised intake UID. Only the independent
// enrollment plan supplies the operation and the reviewed packet digest.
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {check,sha} from '../../commissioning/stage.mjs';
import {service,pin as manifest} from '../installer-1219/graph.mjs';
import {inspect} from '../installer-1219/inspect.mjs';
import {liveStamp} from '../activation-1219/process.mjs';
import {loadTransferCodecs,protectedOriginal} from './reader.mjs';
import {limits,pin} from './data.mjs';
import {holdPersonal,inspectCandidateDATA,writeCandidateDATA} from './candidate.mjs';

const root=join(service,'reader');
const planLimit=65536;
function planReference(c,raw,planSHA256,reviewReference){
  const plan=JSON.parse(raw.toString('utf8'));
  c.exact(plan,['version','sdkDigest','intakeUid','kind','reference','node','root','registrations','policy',
    'registrationWindow','terms']);
  c.exact(plan.reference,['operationId','digest','packetSHA256']);
  c.exact(plan.node,['origin','spki','nativeChainId']);
  c.exact(plan.policy,['productId','applicationId','rootDigest','endpoint','spki','signatureContract']);
  c.exact(plan.registrationWindow,['notBeforeMs','expiresAtMs']);
  c.exact(plan.registrations,['root','profile','current','subject']);
  c.exact(plan.terms,['sourceId','currentStatePath','issuedAtMs','expiresAtMs']);
  const purpose=plan.kind==='query'?'product-session-device-query-source-v4':
    'product-session-device-provisioning-source-v4';
  // This is a historical byte comparison. Do not interpret the enrollment
  // terms as a live decision or use them to make any new request.
  check(raw.equals(Buffer.from(c.canonical(plan)))&&sha(raw)===planSHA256&&
    plan.version==='YNX-WALLET-INTAKE-ENROLLMENT/v1'&&plan.sdkDigest===c.inputs.stamp.digest&&
    plan.intakeUid===process.getuid()&&['query','provision'].includes(plan.kind)&&
    plan.node.nativeChainId==='6423'&&plan.policy.productId==='wallet'&&
    plan.policy.signatureContract.purpose===purpose&&
    plan.policy.applicationId==='com.ynxweb4.wallet.macos'&&
    plan.policy.endpoint==='https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current'&&
    Object.values(plan.reference).every(pin)&&sha(c.canonical(plan.reference))===reviewReference,
    'TRANSFER_PLAN');
  return plan.reference;
}

export async function run(args){
  const [mode,history,packetPath,planPath,planSHA256,applicationReference,reviewReference,out,prior]=args;
  check((mode==='capture'&&args.length===8||mode==='inspect'&&args.length===9&&pin(prior))&&
    [history,planSHA256,applicationReference,reviewReference].every(pin)&&
    resolve(out)===out&&out!==service&&!out.startsWith(service+'/')&&process.umask()===0o077&&
    process.execPath===join(service,'node')&&process.execArgv.includes('--no-addons')&&
    process.execArgv.includes('--no-global-search-paths'),'TRANSFER_USAGE');
  const deployed=inspect(['reopen',history]);
  check(deployed.manifest===manifest&&deployed.historySHA256===history,'TRANSFER_RECEIVER');
  const job=liveStamp(),runtime=await loadTransferCodecs(root),{c,codec,files}=runtime;
  const {readIntakeOriginal}=await import(pathToFileURL(join(root,
    'apps/wallet-desktop/scripts/auth-service/client-intake/receive.mjs')));
  const held=[],hold=h=>{held.push(h);return h;};
  let result,first;
  try{
    protectedOriginal(planPath,planLimit);
    const plan=hold(files.holdFile(files.ref(planPath),{publicOriginal:true,max:planLimit}));
    const reference=planReference(c,plan.bytes,planSHA256,reviewReference);
    const {operationId,digest,packetSHA256}=reference;
    const expected={operationId,planSHA256,applicationReference,reviewReference};
    const inbox=()=>readIntakeOriginal('service',undefined,operationId);
    const row=inbox();
    check(row?.digest===digest,'TRANSFER_ORIGINAL_UNKNOWN');
    const record=hold(holdPersonal(files,join(service,'records','received-v1',
      'application-'+operationId+'.json'),12288,digest));
    check(record.bytes.equals(Buffer.from(row.original)),'TRANSFER_JOURNAL');
    const packet=hold(holdPersonal(files,packetPath,32768,packetSHA256));
    const bytes=codec.encode(row,packet.bytes,reference,expected);
    const current=()=>{
      protectedOriginal(planPath,planLimit);
      check(inbox()?.original===row.original,'TRANSFER_ORIGINAL_CHANGED');
      for(const handle of held)handle.current();
    };
    const finish=()=>{
      check(c.canonical(inspect(['reopen',history]))===c.canonical(deployed)&&job===liveStamp(),
        'TRANSFER_RECEIVER_CHANGED');
      current();
    };
    current();
    if(mode==='inspect'){
      check(sha(bytes)===prior,'TRANSFER_OTHER_CANDIDATE');
      result=inspectCandidateDATA(runtime,out,prior,expected,finish);
    }else result=writeCandidateDATA(runtime,out,bytes,expected,current,finish);
  }catch(cause){first={cause};}
  for(const handle of held.reverse())try{handle.close();}catch(cause){first??={cause};}
  if(first)throw first.cause;
  return result;
}
if(import.meta.main)try{
  console.log(JSON.stringify(await run(process.argv.slice(2))));
}catch(error){
  const code=/^[A-Z0-9_]{1,90}$/.test(error?.code)?error.code:'TRANSFER_UNAVAILABLE';
  console.error(JSON.stringify({...limits,state:'UNKNOWN',code}));process.exitCode=2;
}
