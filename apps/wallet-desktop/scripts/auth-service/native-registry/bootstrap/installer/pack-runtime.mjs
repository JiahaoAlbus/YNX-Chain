// Non-executable runtime review layout. Never copy into an active service,
// select a root, change the machine's trust or run commands from the payload.
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {check,file,sha} from '../../../commissioning/stage.mjs';
import {inspectSource,placementEdges} from './inspect-build.mjs';
import {root} from './preflight.mjs';

const licenses={
  'NODE-LICENSE':['node-v26.7.0/LICENSE','5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace'],
  'OPENSSL-LICENSE':['openssl-3.6.4/LICENSE.txt','7d5450cb2d142651b8afa315b5f238efc805dad827d91ba367d8516bc9d49e7a']
};
const keys=['NODE-LICENSE','OPENSSL-LICENSE','REVIEW.json','node.arm64'].sort();
const exact=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
function create(dir){
  const parent=dirname(dir),s=fs.lstatSync(parent);
  check(s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o7777)===0o700&&
    parent===fs.realpathSync(parent)&&dir===resolve(dir)&&!dir.startsWith('/Library/'),'PACKQA_OUTPUT');
  fs.mkdirSync(dir,{mode:0o700});
}
function tool(name,args,cwd,ok=[0]){
  const exe=name==='pkgutil'?'/usr/sbin/pkgutil':'/usr/bin/'+name;
  const p=spawnSync(exe,args,{cwd,encoding:'utf8',timeout:180000,
    env:{PATH:'/usr/bin:/bin:/usr/sbin',HOME:cwd,TMPDIR:cwd,LC_ALL:'C'},maxBuffer:8*1024*1024});
  check(!p.error&&ok.includes(p.status),'PACKQA_'+name.toUpperCase());
  return p.stdout;
}
function write(path,bytes,mode=0o600){
  fs.writeFileSync(path,bytes,{mode,flag:'wx'});
  fs.chmodSync(path,mode);
}
export function verifyFacts(inputs,receipt){
  const {executableSHA256,observation,dependencies,signerIdentityVerified,readyForService,...source}=receipt;
  check(exact(source,inputs)&&/^[a-f0-9]{64}$/.test(executableSHA256)&&
    signerIdentityVerified===false&&readyForService===false&&Array.isArray(dependencies)&&
    exact(observation,{version:'26.7.0',openssl:'3.6.4',abi:'147',arch:'arm64',platform:'darwin',
      headers:0x3060004f,external:0,sql:1}),'PACKQA_PROBE');
}
function checkRuntime(filePath,receipt,cwd){
  const deps=placementEdges(tool('otool',['-arch','arm64','-l',filePath],cwd));
  check(exact(deps,receipt.dependencies)&&tool('lipo',['-archs',filePath],cwd).trim()==='arm64',
    'PACKQA_STATIC_GRAPH');
  tool('codesign',['--verify','--strict',filePath],cwd);
  check(sha(file(filePath))===receipt.executableSHA256,'PACKQA_EXECUTABLE');
}
function facts(dir){
  check(exact(fs.readdirSync(dir).sort(),keys),'PACKQA_FILES');
  return Object.fromEntries(keys.map(k=>{
    const b=file(join(dir,k));return [k,{sha256:sha(b),bytes:b.length}];
  }));
}
export function bom(text,files,readMetadata){
  const names=new Set(),attrs=new Set();
  const rows=text.trim().split('\n');
  for(const line of rows){
    const [path,mode,uid,gid,size]=line.split('\t');
    check(uid==='0'&&gid==='0','PACKQA_OWNER');
    if(path==='.'){check(mode==='40755','PACKQA_DIRECTORY');continue;}
    check(mode==='100444','PACKQA_EXECUTABLE_MODE');
    if(path.startsWith('./._')){
      const name=path.slice(4);
      check(keys.includes(name)&&!attrs.has(name)&&size==='0','PACKQA_PROVENANCE');
      const metadata=readMetadata(path);
      check(metadata.length===163&&sha(metadata.subarray(0,152))==='d0c2002ec02f6f8c9b2a17a6bfbfa67c1461778f5d910f79f8d3370b03d59744','PACKQA_ATTRIBUTE');
      attrs.add(name);continue;
    }
    const name=path.slice(2);
    check(path.startsWith('./')&&keys.includes(name)&&!names.has(name)&&size===String(files[name].bytes),
      'PACKQA_FILE_SIZE');
    names.add(name);
  }
  check(names.size===keys.length&&rows.length===names.size+attrs.size+1,'PACKQA_COUNT');
  return attrs.size;
}
function build(source,out,joint,proofPath,proofSHA256,dest){
  check(process.argv.length===8&&[source,out,joint].every(d=>dest!==d&&!dest.startsWith(d+'/')),'PACKQA_USAGE');
  const inputs=inspectSource(source,out,joint),raw=file(proofPath);
  check(raw.length<16384&&sha(raw)===proofSHA256,'PACKQA_PROBE_PIN');
  const receipt=JSON.parse(raw);
  check(Buffer.from(JSON.stringify(receipt)).equals(raw),'PACKQA_PROBE_ENCODING');
  verifyFacts(inputs,receipt);
  const tag=receipt.executableSHA256.slice(0,16);
  const label='com.ynxweb4.wallet.qa.runtime-review.'+tag;
  const candidate=root+'/RuntimeCandidates/'+tag;
  check(!fs.existsSync(candidate),'PACKQA_COLLISION');
  create(dest);
  const payload=join(dest,'payload'),archive=join(dest,'Node26-QA-'+tag+'.pkg');
  fs.mkdirSync(payload,{mode:0o700});
  for(const [name,[rel,expected]] of Object.entries(licenses)){
    const bytes=file(join(out,rel));
    check(sha(bytes)===expected,'PACKQA_LICENSE');
    write(join(payload,name),bytes,0o444);
  }
  const original=join(out,'node-v26.7.0/out/Release/node');
  write(join(payload,'node.arm64'),file(original),0o444);
  checkRuntime(join(payload,'node.arm64'),receipt,dest);
  write(join(payload,'REVIEW.json'),raw,0o444);
  fs.chmodSync(payload,0o755);
  const before=facts(payload);
  tool('pkgbuild',['--root',payload,'--install-location',candidate,'--identifier',label,
    '--version','26.7.0','--ownership','recommended',archive],dest);
  const pin=sha(file(archive)),expanded=join(dest,'expanded');
  tool('pkgutil',['--expand-full',archive,expanded],dest);
  check(exact(fs.readdirSync(expanded).sort(),['Bom','PackageInfo','Payload']),'PACKQA_EXTRA');
  const meta=file(join(expanded,'PackageInfo')).toString();
  check(meta.includes('identifier="'+label+'"')&&meta.includes('install-location="'+candidate+'"')&&
    meta.includes('version="26.7.0"')&&!/script|relocatable="true"|bundle-version[^>]*id=/i.test(meta),'PACKQA_META');
  const unpacked=join(expanded,'Payload');
  check(exact(facts(unpacked),before)&&exact(facts(payload),before),'PACKQA_EXTRACTION');
  checkRuntime(join(unpacked,'node.arm64'),receipt,dest);
  const rawPkg=join(dest,'raw');
  tool('pkgutil',['--expand',archive,rawPkg],dest);
  const records=bom(tool('lsbom',['-p','fmugs',join(expanded,'Bom')],dest),before,path=>{
    const p=spawnSync('/usr/bin/tar',['-xOf',join(rawPkg,'Payload'),path],{cwd:dest,
      env:{PATH:'/usr/bin:/bin',HOME:dest},maxBuffer:512,timeout:45000});
    check(!p.error&&p.status===0,'PACKQA_TAR');
    return p.stdout;
  });
  check(tool('pkgutil',['--check-signature',archive],dest,[1]).includes('Status: no signature')&&
    sha(file(archive))===pin&&sha(file(original))===receipt.executableSHA256&&
    sha(file(proofPath))===proofSHA256&&exact(inspectSource(source,out,joint),inputs),'PACKQA_RACE');
  const result={archive,sha256:pin,probeSHA256:proofSHA256,label,candidate,files:before,
    systemMetadata:records,packageSigned:false,installed:false,runtimeSelected:false,approved:false};
  write(join(dest,'RESULT.json'),JSON.stringify(result));
  return result;
}
if(import.meta.main)try{
  console.log(JSON.stringify(build(...process.argv.slice(2))));
}catch(e){console.error(JSON.stringify({code:e.code||'PACKQA_FAILED',activated:false}));process.exitCode=1;}
