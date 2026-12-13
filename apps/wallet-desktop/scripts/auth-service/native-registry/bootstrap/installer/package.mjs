// Unprivileged build of an inert *review* package only. It has no lifecycle
// scripts or privileged action. Live configuration, secrets, runtime, SDK and
// launch records must never enter the payload.
import fs from 'node:fs';
import {dirname,resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {render} from '../broker.mjs';
import {check,file,sha,inventory} from '../../../commissioning/stage.mjs';
import {candidate,principals,label,tag,preflight,inspectRuntime} from './preflight.mjs';
const pkg='Wallet-Role-Custody-'+tag+'.pkg';
const hostBytes=file(join(import.meta.dirname,'../host.mjs'));
const sdkPin='12d9920c15df3a4af5c6e8b1c95a5983b63b026844d9e20d1cbfae7781f05807';
const treePin='4e306d5c916befdfddadb715b82fccd00dcd41e00eca6e52a5772e3ef94a7892';
const frozen='160fccf5eb14cd1a16060375c620ceda0371ec9e8e9f4128ee81013df7fb674b';
const semver='1.0.0';
const p=(bin,args,dir,ok=[0])=>{
  const result=spawnSync(bin,args,{cwd:dir,encoding:'utf8',env:{PATH:'/usr/bin:/bin:/usr/sbin',HOME:dir,TMPDIR:dir,LC_ALL:'C'},
    timeout:45000});
  check(!result.error&&ok.includes(result.status),'ROLE_PACKAGE_'+bin.split('/').at(-1).toUpperCase());
  return result.stdout;
};
const write=(path,b,mode=0o600)=>{
  fs.writeFileSync(path,b,{mode,flag:'wx'});
  fs.chmodSync(path,mode);
};
function reviewed(joint){
  check(process.getuid()>0&&process.platform==='darwin'&&process.arch==='arm64'&&
    process.execArgv.includes('--no-addons')&&joint===fs.realpathSync(joint),'ROLE_PACKAGE_SCOPE');
  const receipt=file(join(joint,'UNADMITTED.json'));
  check(sha(receipt)===frozen&&sha(hostBytes)==='99607afdd199b522e62e449ea80a99970e8d40690a05295b1976500ffe62e729'&&
    sha(file(join(import.meta.dirname,'../broker.mjs')))==='0e7a8991419038305bc3bcd07187225f1fb9d1400d9f22b99c64f7e66fe16f4c','ROLE_PACKAGE_INPUT');
  const report=JSON.parse(receipt);
  check(report.admitted===false&&report.issued===false&&report.stamp.digest===sdkPin&&report.releaseDigest===treePin&&
    inventory(join(joint,'release')).digest===treePin,'ROLE_PACKAGE_REVIEW');
  return report;
}
function privateOut(out){
  const parent=dirname(out),s=fs.lstatSync(parent);
  check(resolve(out)===out&&fs.realpathSync(parent)===parent&&s.uid===process.getuid()&&
    s.isDirectory()&&(s.mode&0o7777)===0o700,'ROLE_PACKAGE_DESTINATION');
  fs.mkdirSync(out,{mode:0o700});
}
function layout(dir){
  const facts={};
  for(const name of fs.readdirSync(dir).sort()){
    const full=join(dir,name),s=fs.lstatSync(full);
    check(s.isFile()&&s.nlink===1,'ROLE_PACKAGE_NONREGULAR');
    const bytes=file(full);
    facts[name]={sha256:sha(bytes),bytes:bytes.length};
  }
  return facts;
}
function manifest(report,hosts){
  return {version:1,candidate,identifier:label,versionString:semver,hosts,
    reviewDigest:frozen,sdkPin,treePin,registryDigest:report.clientObservation.registryDigest,
    adapter:report.adapter,reviewedHostSHA256:sha(hostBytes),principals,
    approved:false,secretsIncluded:false,installed:false,startsServices:false};
}
export function build(joint,out){
  check(!out.startsWith(joint+'/'),'ROLE_PACKAGE_SAME_TREE');
  const report=reviewed(joint);
  const system=preflight();
  check(system.firstReviewPossible,'ROLE_PACKAGE_PRINCIPAL_OR_INSTALL_COLLISION');
  privateOut(out);
  const payload=join(out,'payload');
  fs.mkdirSync(payload,{mode:0o700});
  write(join(out,'PREFLIGHT.json'),JSON.stringify(system));
  const hosts={};
  for(const {role,uid,gid} of principals){
    const src=join(out,role+'.c'),binary=join(payload,'custodian-'+role);
    const c=render(role,String(uid),String(gid));
    write(src,c);
    p('/usr/bin/xcrun',['clang','-arch','arm64','-std=c17','-Wall','-Wextra','-Werror','-O2',
      '-framework','Security','-framework','CoreFoundation',src,'-o',binary],out);
    fs.chmodSync(binary,0o500);
    const info=inspectRuntime(binary);
    check(info.nonSystemDependencies===0&&file(binary).includes(Buffer.from('/ServiceCustody/'+role+'\0')),
      'ROLE_PACKAGE_CUSTODY_LINKS');
    hosts[role]={sourceSHA256:sha(c),binarySHA256:info.sha256};
  }
  write(join(payload,'host.mjs'),hostBytes,0o444);
  write(join(payload,'REVIEW.json'),JSON.stringify(manifest(report,hosts)),0o444);
  fs.chmodSync(payload,0o755);
  const before=layout(payload);
  p('/usr/bin/pkgbuild',['--root',payload,'--install-location',candidate,'--identifier',label,
    '--version',semver,'--ownership','recommended',join(out,pkg)],out);
  check(JSON.stringify(layout(payload))===JSON.stringify(before),'ROLE_PACKAGE_RACE');
  const hash=sha(file(join(out,pkg)));
  const proof=verify(joint,join(out,pkg),hash,join(out,'check'));
  write(join(out,'RESULT.json'),JSON.stringify(proof));
  return proof;
}
export function verify(joint,archive,hash,out){
  check(!out.startsWith(joint+'/'),'ROLE_PACKAGE_SAME_TREE');
  const report=reviewed(joint);
  check(/^[a-f0-9]{64}$/.test(hash)&&sha(file(archive))===hash,'ROLE_PACKAGE_PIN');
  privateOut(out);
  const target=join(out,'expanded');
  p('/usr/sbin/pkgutil',['--expand-full',archive,target],out);
  const files=fs.readdirSync(target).sort();
  check(files.join('|')==='Bom|PackageInfo|Payload','ROLE_PACKAGE_SCRIPT_OR_EXTRA');
  const meta=file(join(target,'PackageInfo')).toString();
  check(meta.includes('identifier="'+label+'"')&&meta.includes('install-location="'+candidate+'"')&&
    meta.includes('version="'+semver+'"')&&!/script|relocatabl[e]?="true"|bundle-version[^>]*id=/i.test(meta),'ROLE_PACKAGE_METADATA');
  const payload=join(target,'Payload');
  const facts=layout(payload);
  const names=['REVIEW.json','host.mjs',...principals.map(p=>'custodian-'+p.role)].sort();
  check(Object.keys(facts).join('|')===names.join('|'),'ROLE_PACKAGE_FILES');
  const raw=join(out,'raw');
  p('/usr/sbin/pkgutil',['--expand',archive,raw],out);
  const signature=p('/usr/sbin/pkgutil',['--check-signature',archive],out,[1]);
  check(signature.includes('Status: no signature'),'ROLE_PACKAGE_SIGNATURE');
  const list=p('/usr/bin/lsbom',['-p','fmugs',join(target,'Bom')],out).trim().split('\n');
  const attrs=new Set();
  const entries=new Set();
  for(const item of list){
    const [path,mode,uid,gid,size]=item.split('\t');
    check(uid==='0'&&gid==='0','ROLE_PACKAGE_OWNER');
    if(path==='.'){check(mode==='40755','ROLE_PACKAGE_DIRECTORY');continue;}
    if(path.startsWith('./._')){
      // pkgbuild emits a separate AppleDouble record per file carrying the
      // system provenance xattr. Preserve it. Allow only this exact header and
      // fixed-length OS metadata, not extra payload data or new file names.
      const name=path.slice(4);
      check(names.includes(name)&&!attrs.has(name)&&size==='0'&&
        mode===(name.startsWith('custodian-')?'100500':'100444'),'ROLE_PACKAGE_ATTR_NAME');
      const result=spawnSync('/usr/bin/tar',['-xOf',join(raw,'Payload'),path],
        {cwd:out,timeout:5000,maxBuffer:512,env:{PATH:'/usr/bin:/bin',HOME:out}});
      check(result.status===0&&result.stdout.length===163&&
        sha(result.stdout.subarray(0,152))==='d0c2002ec02f6f8c9b2a17a6bfbfa67c1461778f5d910f79f8d3370b03d59744',
        'ROLE_PACKAGE_APPLEDOUBLE');
      attrs.add(name);continue;
    }
    const filename=path.replace(/^\.\//,'');
    check(names.includes(filename)&&String(facts[filename].bytes)===size&&mode===(filename.startsWith('custodian-')?'100500':'100444'),
      'ROLE_PACKAGE_OWNERSHIP');
    entries.add(filename);
  }
  check(entries.size===names.length&&list.length===entries.size+attrs.size+1,'ROLE_PACKAGE_BOM');
  const hosts={};
  for(const {role,uid,gid} of principals){
    const bin=join(payload,'custodian-'+role),info=inspectRuntime(bin);
    check(info.nonSystemDependencies===0&&file(bin).includes(Buffer.from('/ServiceCustody/'+role+'\0')),'ROLE_PACKAGE_BINARY');
    hosts[role]={sourceSHA256:sha(render(role,String(uid),String(gid))),binarySHA256:info.sha256};
  }
  check(file(join(payload,'host.mjs')).equals(hostBytes)&&
    file(join(payload,'REVIEW.json')).equals(Buffer.from(JSON.stringify(manifest(report,hosts))))&&
    sha(file(archive))===hash,'ROLE_PACKAGE_CONTENT_CHANGED');
  return {version:semver,archive,sha256:hash,candidate,files:facts,provenanceRecords:attrs.size,systemDependencyClosureOnly:true,
    expectedOwner:'root:wheel',sdkPin,treePin,packageSigned:false,installed:false,activated:false,
    systemKeychainAccess:false,approvalIssued:false};
}
if(import.meta.main)try{
  const [mode,...args]=process.argv.slice(2);
  check((mode==='build'&&args.length===2)||(mode==='verify'&&args.length===4),'ROLE_PACKAGE_USAGE');
  console.log(JSON.stringify((mode==='build'?build:verify)(...args)));
}catch(e){console.error(JSON.stringify({code:e.code||'ROLE_PACKAGE_FAILED',installed:false}));process.exitCode=1;}
