// Recheck a copied offline preparation against the exact out-of-band digests.
// No SDK or Native execution before the complete tree and inventories match.
import {execFileSync} from 'node:child_process';
import {realpathSync,lstatSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {check,inventory,file,sha} from '../commissioning/stage.mjs';
import {inspectBinaries} from './macho.mjs';

check(process.execArgv.includes('--no-addons')&&process.argv.length===7,'EXPECTED_HOST_REVIEW_AND_THREE_DIGESTS');
const [host,review,receiptHash,authHash,relayHash]=process.argv.slice(2);
for(const path of [host,review]){
  const s=lstatSync(path);
  check(s.isDirectory()&&realpathSync(path)===path&&resolve(path)===path&&
    !(s.mode&0o077)&&s.uid===process.getuid(),'PRIVATE_DIRECTORY');
}
const read=(path,expected)=>{
  const raw=file(path);
  check(/^[0-9a-f]{64}$/.test(expected)&&sha(raw)===expected,'HOST_DIGEST');
  return JSON.parse(raw);
};
const native=join(host,'apps/wallet-desktop/native');
const sdk=join(host,'packages/wallet-auth');
function verify(){
  const result=read(join(host,'HOST-PREPARATION.json'),receiptHash);
  check(result.scope==='offline-service6-build7-compatibility-only'&&result.admitted===false&&
    result.credentialIssued===false&&result.approvedDeployment===false,'HOST_SCOPE');
  check(result.packageInventory.digest==='a0d01ce93d3436210eb0152cb6ffc8709aa104985c35eafbe9ef9477f32c3943'&&
    isDeepStrictEqual(inventory(sdk),result.packageInventory),'HOST_SDK');
  const entries=Object.entries(result.nativeFiles);
  check(entries.length===11&&inventory(native).count===entries.length,'HOST_COMPONENT_COUNT');
  for(const [name,digest]of entries){
    const path=join(native,name);
    check(path===native+'/'+name&&sha(file(path))===digest,'HOST_COMPONENT_CHANGED');
  }
  for(const [kind,digest]of [['auth',authHash],['contract-relay',relayHash]]){
    const {files}=read(join(review,'original-ide-'+kind+'-runtime-manifest.json'),digest);
    const count=kind==='auth'?833:9693;
    check(files.length===count&&new Set(files.map(r=>r.path)).size===count,'HOST_MANIFEST');
    for(const entry of files){
      const path=join(sdk,entry.path);
      check(path===sdk+'/'+entry.path,'HOST_MANIFEST_PATH');
      const bytes=file(path);
      check(bytes.length===entry.bytes&&sha(bytes)===entry.sha256,'HOST_MANIFEST_CHANGED');
    }
  }
  return result;
}
const result=verify();
check(isDeepStrictEqual(inspectBinaries(host,result.nativeFiles),result.macho),'HOST_ABI_CHANGED');
const probe=name=>JSON.parse(execFileSync(process.execPath,['--no-addons',join(import.meta.dirname,name),host],
  {cwd:host,encoding:'utf8',timeout:25000,env:{PATH:'/usr/bin:/bin'}}));
check(isDeepStrictEqual(probe('loader-trace.mjs'),result.probe),'HOST_PROBE');
const inactive=probe('probe-inactive.mjs');
verify();
console.log(JSON.stringify({scope:result.scope,receiptHash,authHash,relayHash,inactive,admitted:false}));
