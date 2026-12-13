// Operator-local DATA recovery. No signer, clock change, remote reads or state mutation.
import {createRequire} from 'node:module';
import {dirname,basename,resolve} from 'node:path';
import {check,sha,file} from '../commissioning/stage.mjs';
import {native} from './stage.mjs';

export function openReader(stage){
  const path=native(stage,'current');
  check(resolve(stage)===stage&&sha(file(path))==='80c5c685ee33ded45d625bf84e38fa782c93adc51456e51fd3c82fd108c8ef5e','RETENTION_NATIVE');
  return createRequire(import.meta.url)(path);
}
const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const unknown=()=>({state:'UNKNOWN',admitted:false,maySign:false});
export function readExisting(io,path,marker){
  check(resolve(path)===path&&digest(marker),'RETENTION_SELECTION');
  const token=io.openV2Existing(dirname(path),basename(path));
  try{
    io.ready(token);
    const first=marker+'.entered',last=marker+'.terminal';
    if(JSON.stringify(io.list(token).sort())!==JSON.stringify([first,last]))return unknown();
    const entered=io.read(token,first),terminal=io.read(token,last);
    const {approvalDigest,bodySHA256,role}=JSON.parse(entered);
    const identity={approvalDigest,bodySHA256,role};
    check(digest(approvalDigest)&&digest(bodySHA256)&&['enrollment','profile'].includes(role)&&
      JSON.stringify({...identity,version:1})===entered&&sha(JSON.stringify(identity))===marker,'RETENTION_ENTERED');
    const {original,originalSHA256,version}=JSON.parse(terminal);
    if(version===1)return unknown(); // service6 hash-only, no original
    check(version===2&&typeof original==='string'&&sha(original)===originalSHA256&&
      JSON.stringify({marker,original,originalSHA256,version})===terminal,'RETENTION_TERMINAL');
    const record=JSON.parse(original);
    const {algorithmVersion,body,executionHeight,keyVersion,member,networkId,owner}=record;
    check(record.version===2&&algorithmVersion==='YNX-BATCH/v0.1'&&record.role===role&&
      digest(networkId)&&/^0x[a-f0-9]{40}$/.test(owner)&&/^[1-9][0-9]*$/.test(keyVersion)&&
      /^(0|[1-9][0-9]*)$/.test(executionHeight)&&[member,body].every(s=>typeof s==='string'&&s.length&&
        Buffer.from(s,'base64url').toString('base64url')===s)&&sha(Buffer.from(body,'base64url'))===bodySHA256&&
      original===JSON.stringify({algorithmVersion,body,executionHeight,keyVersion,member,networkId,owner,role,version:2}),
      'RETENTION_RECORD');
    check(io.read(token,first)===entered&&io.read(token,last)===terminal&&
      JSON.stringify(io.list(token).sort())===JSON.stringify([first,last]),'RETENTION_CHANGED');
    io.ready(token);
    return {state:'RETAINED_DATA',marker,originalSHA256,original,admitted:false,maySign:false};
  }finally{check(io.close(token)===undefined,'RETENTION_CLOSE');}
}
if(import.meta.main){
  try{
    check(process.argv.length===5&&process.getuid()>0,'RETENTION_ARGUMENTS');
    const [stage,path,marker]=process.argv.slice(2);
    const result=readExisting(openReader(stage),path,marker);
    console.log(JSON.stringify(result));
    if(result.state==='UNKNOWN')process.exitCode=2;
  }catch{console.error(JSON.stringify(unknown()));process.exitCode=2;}
}
