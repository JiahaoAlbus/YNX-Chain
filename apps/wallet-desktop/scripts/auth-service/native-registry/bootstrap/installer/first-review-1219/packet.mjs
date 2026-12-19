// Offline public package. Reuse the existing operator and custodian checks.
// No role request, signature, certificate or operator decision is accepted.
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {review} from '../first-operator/plan.mjs';
import {sourcePlan} from '../isolated-operator/device.mjs';
import {audit} from '../isolated-operator/directory.mjs';
import {check,file} from '../../../../commissioning/stage.mjs';
import {project,checkCandidates,render,hash} from './report.mjs';

const content=report=>({
  'START.html':render(report),
  'OPERATIONS.txt':file(join(import.meta.dirname,'OPERATIONS.txt')).toString(),
  'OBSERVATION.json':JSON.stringify(report,null,2)+'\n'
});
const sums=files=>Object.entries(files).map(([k,b])=>hash(b)+'  '+k+'\n').join('');
export function verify(out,pin){
  check(typeof pin==='string'&&/^[a-f0-9]{64}$/.test(pin)&&resolve(out)===out&&
    fs.realpathSync.native(out)===out&&fs.lstatSync(out).isDirectory(),'PUBLIC_PACKET_LOCATION');
  const names=['START.html','OPERATIONS.txt','OBSERVATION.json','SHA256SUMS'];
  check(fs.readdirSync(out).sort().join('|')===names.sort().join('|'),'PUBLIC_PACKET_EXTRA');
  function read(name){
    const path=join(out,name);
    check(fs.lstatSync(path).size<32768,'PUBLIC_PACKET_SIZE');
    return file(path);
  }
  const manifest=read('SHA256SUMS');
  check(hash(manifest)===pin,'PUBLIC_PACKET_PIN');
  const expected=content(JSON.parse(read('OBSERVATION.json').toString()));
  check(Buffer.from(sums(expected)).equals(manifest),'PUBLIC_PACKET_MANIFEST');
  for(const [k,v] of Object.entries(expected))
    check(read(k).equals(Buffer.from(v)),'PUBLIC_PACKET_CHANGED');
  return {manifestSHA256:pin,contentsVerified:true,authorized:false,installed:false,mayRetry:false};
}
export async function pack(qa,out){
  const parent=dirname(out),s=fs.lstatSync(parent);
  check(resolve(out)===out&&fs.realpathSync.native(parent)===parent&&s.uid===process.getuid()&&
    (s.mode&0o7777)===0o700&&s.isDirectory()&&process.getuid()>0&&process.getuid()===process.geteuid()&&
    !out.startsWith('/Library/')&&!out.startsWith('/System/')&&resolve(qa)===qa&&fs.realpathSync.native(qa)===qa&&
    !out.startsWith(qa+'/')&&!fs.lstatSync(out,{throwIfNoEntry:false}),'PUBLIC_PACKET_PRIVATE_ONLY');
  const first=review(join(qa,'joint'),join(qa,'installer_02'),join(qa,'standalone-01'));
  const dev=await sourcePlan(join(qa,'purpose-02'));
  checkCandidates(first,dev);
  const report=project(audit(),Date.now());
  const files=content(report),manifest=sums(files);
  fs.mkdirSync(out,{mode:0o700});
  for(const [key,bytes] of Object.entries({...files,SHA256SUMS:manifest}))
    fs.writeFileSync(join(out,key),bytes,{mode:0o600,flag:'wx'});
  return {next:report.next,...verify(out,hash(manifest))};
}
if(import.meta.main)try{
  const [mode,a,b]=process.argv.slice(2);
  check(process.argv.length===5&&['inspect','verify'].includes(mode)&&
    process.execArgv.join('|')==='--no-addons|--no-global-search-paths|--disable-sigusr1','PUBLIC_PACKET_COMMAND');
  const r=mode==='verify'?verify(a,b):await pack(a,b);
  console.log(JSON.stringify(r));
}catch(e){
  console.error(JSON.stringify({code:/^[A-Z_0-9]+$/.test(e?.code)?e.code:'PUBLIC_PACKET_FAILED',
    authorized:false,mayRetry:false,originalResult:'UNKNOWN'}));
  process.exitCode=2;
}
