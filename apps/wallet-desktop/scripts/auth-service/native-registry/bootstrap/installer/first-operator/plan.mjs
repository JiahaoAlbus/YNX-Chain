// Prepare inert public material only. No shell, generated directory identities,
// system writes, launcher commands, service activation or endorsement.
import {join,dirname,resolve} from 'node:path';
import fs from 'node:fs';
import {file,check,inventory,sha} from '../../../../commissioning/stage.mjs';
import {principals} from '../preflight.mjs';
import {scan,service} from './audit.mjs';

export const pins=Object.freeze({
  release:'4e306d5c916befdfddadb715b82fccd00dcd41e00eca6e52a5772e3ef94a7892',
  joint:'160fccf5eb14cd1a16060375c620ceda0371ec9e8e9f4128ee81013df7fb674b',
  host:'99607afdd199b522e62e449ea80a99970e8d40690a05295b1976500ffe62e729',
  exporter:'8c5fae6a21a22d2643de26d17fd804f40619f71af8ced396baf2451861c54909',
  node:'af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd',
  probe:'6dcdd4c99cadad86887f7ce61539170bc5bc59beea896e94b52c96c61215d3fe',
  runtimeArchive:'9ceeefb8532fc5c4a1efd9c0564aadc4c6e9abb2763329d80486854e50ffeeed',
  custodyArchive:'daecf8e90d23bc978bd243bd708f01e365b7245f52c0dfd22a854dbe479371d6',
  custodyReview:'f865f3781400b1743b5b213f0305b5e671b1e79c8509854d9fd6b75072dd4c71',
  firstReview:'dc5f726bceffd11ce7545bcd108412659df0e79b3e6ca36195cff7390c6c0404',
  preflight:'56cae4295a109720ca66385f07a3a3e42b54aa1a044fd1b3c952cfe13bdb3cdd'
});
export const pin=(path,digest)=>{
  const b=file(path);
  check(sha(b)===digest,'OPERATOR_ARTIFACT_PIN');
  return b;
};
export function review(joint,custody,runtime){
  check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()>0&&
    process.execArgv.includes('--no-addons')&&[joint,custody,runtime].every(dir=>fs.realpathSync(dir)===dir),
    'OPERATOR_SCOPE');
  check(process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4'&&
    process.execArgv.includes('--no-global-search-paths')&&process.execArgv.includes('--disable-sigusr1')&&
    sha(file(process.execPath))===pins.node,'OPERATOR_REVIEW_RUNTIME');
  const sdk=JSON.parse(pin(join(joint,'UNADMITTED.json'),pins.joint));
  const tree=inventory(join(joint,'release'));
  check(tree.digest===pins.release&&tree.digest===sdk.releaseDigest&&sdk.authorized===false&&
    sdk.admitted===false&&sdk.issued===false&&sdk.installed===false,'OPERATOR_GRAPH');
  const sources=[
    [join(custody,'Wallet-Role-Custody-12d9920c15df.pkg'),pins.custodyArchive],
    [join(runtime,'package/Node26-QA-af2ae32b3a2d58e9.pkg'),pins.runtimeArchive]
  ];
  for(const [path,digest] of sources)pin(path,digest);
  const brokers=join(custody,'check/expanded/Payload'),bin=join(runtime,'package/expanded/Payload');
  const desc=JSON.parse(pin(join(brokers,'REVIEW.json'),pins.custodyReview));
  const probe=JSON.parse(pin(join(bin,'REVIEW.json'),pins.probe));
  check(desc.treePin===tree.digest&&JSON.stringify(desc.principals)===JSON.stringify(principals)&&
    probe.executableSHA256===pins.node&&probe.observation.external===0&&probe.runtimeSelected===false,
    'OPERATOR_PROGRAMS');
  pin(join(bin,'node.arm64'),pins.node);
  pin(join(brokers,'host.mjs'),pins.host);
  for(const [name,digest] of [['export-original',pins.exporter],['first-review',pins.firstReview],['preflight',pins.preflight]])
    pin(join(import.meta.dirname,'..',name+'.mjs'),digest);
  const roles=principals.map(p=>{
    const digest=desc.hosts[p.role].binarySHA256;
    pin(join(brokers,'custodian-'+p.role),digest);
    const base=join(service,p.role);
    const launch=[digest,pins.node,pins.host];
    const item=(name,mode,sha256)=>({target:join(base,name),uid:0,gid:0,mode,sha256});
    return {...p,base,home:'/var/empty',shell:'/usr/bin/false',interactiveLogin:false,
      userGeneratedUID:null,groupGeneratedUID:null,
      files:[item('mac-keychain','0500',digest),item('node','0555',pins.node),item('host.mjs','0444',pins.host),
        item('launch.sha256','0400',sha(launch.join('\n')+'\n')),item('export-original.mjs','0444',pins.exporter)],
      launchLines:launch,sealed:{target:join(base,'sealed'),mode:'0700',uid:p.uid,gid:p.gid},
      release:{target:join(base,'release'),uid:0,gid:0,tree},
      firstApprovalRequired:true,systemKeychainTouched:false,installed:false};
  });
  return {schema:1,archivePins:{custody:pins.custodyArchive,runtime:pins.runtimeArchive},
    joint:pins.joint,service,roles,verifiedOS:'27.2',sdk:sdk.stamp,clientIdentifierMatches:sdk.clientObservation.identifierMatch,
    activated:false,readyForService:false,issued:false,approved:false};
}
export function writeNew(path,raw){
  const dir=dirname(path),s=fs.lstatSync(dir);
  check(s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o7777)===0o700&&
    resolve(path)===path&&fs.realpathSync(dir)===dir&&!dir.startsWith('/Library/'),'OPERATOR_OUTPUT');
  fs.writeFileSync(path,raw,{flag:'wx',mode:0o600});
}
if(import.meta.main)try{
  const [joint,custody,runtime,output]=process.argv.slice(2);
  check(process.argv.length===6&&[joint,custody,runtime].every(dir=>!output.startsWith(dir+'/')),'OPERATOR_PLAN_USAGE');
  const plan=review(joint,custody,runtime);
  const result=JSON.stringify({plan,observed:scan()});
  writeNew(output,result);
  console.log(JSON.stringify({planSHA256:sha(JSON.stringify(plan)),reviewSHA256:sha(result),firstUseAllowed:false}));
}catch(e){console.error(JSON.stringify({code:e.code||'OPERATOR_PLAN_REFUSED',activated:false}));process.exitCode=1;}
