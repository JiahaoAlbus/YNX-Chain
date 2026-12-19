// Public byte transport for macOS Wallet's first Final custodians. The three
// daemons and launch digests are inert here. Never open the live custody tree.
import fs from 'node:fs';
import {join,dirname,resolve,basename} from 'node:path';
import {protectedVolumes,pins as devicePins} from '../device-media-1219/media.mjs';
import {pins,review} from '../first-operator/plan.mjs';
import {check,file,sha} from '../../../../commissioning/stage.mjs';

export const planPin='b9b6dba421fa8d85240d921dd1e857d9a78ba9c6694e628a33591857a52c8ce3';
export const hosts=Object.freeze({
 root:'8f063b983096201269dc346e5e91536b061aa33e615482505d7343405b07ebc0',
 profile:'d62cbcfb035b397e27de06d91c737d5fd6bcc431d2f040edbce7ec9c8e76bae5',
 current:'f04180fc79b3b2ab52495647a2290063eaa310f382a689ad89ea58204e709106'
});
export const inputs=Object.freeze({'node':pins.node,'host.mjs':pins.host,'export-original.mjs':pins.exporter,
 ...Object.fromEntries(Object.entries(hosts).map(([role,digest])=>['custodian-'+role,digest]))});
export const manifest=JSON.stringify({
 format:'YNX-WALLET-FIRST-MEDIA/1',planSHA256:planPin,scope:'macos-arm64-isolated-test-Final',
 archives:{runtime:pins.runtimeArchive,custody:pins.custodyArchive},files:inputs,
 release:{count:10433,sha256:pins.release},activated:false,admitted:false,issued:false,authorized:false
});
const names=(p,expected)=>check(JSON.stringify(fs.readdirSync(p).sort())===JSON.stringify([...expected].sort()),'MEDIA_ENTRIES');
function identity(s){return [s.dev,s.ino,s.ctimeNs,s.mtimeNs,s.nlink,s.uid,s.gid,s.mode,s.size].join('/');}
const stat=p=>fs.lstatSync(p,{bigint:true});
export function checkedDirectory(path,output=false){
 const t=stat(path);
 check(resolve(path)===path&&fs.realpathSync.native(path)===path&&t.isDirectory()&&
  !path.startsWith('/Library/')&&!path.startsWith('/Applications/')&&
  t.uid===BigInt(process.getuid())&&(!output||(t.mode&0o7777n)===0o700n),'MEDIA_DIRECTORY');
 return t;
}
function clone(src,dst){
 fs.copyFileSync(src,dst,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
 fs.chmodSync(dst,0o400);
}
export function transferGraph(from,to=null,expected={count:10433,sha256:pins.release}){
 const entries=[];
 function visit(sub){
  const dir=join(from,sub),s=checkedDirectory(dir);
  if(to)fs.mkdirSync(join(to,sub),{mode:0o700});
  else check((s.mode&0o7777n)===0o700n,'MEDIA_RELEASE_ACCESS');
  const keys=fs.readdirSync(dir).sort();
  check(keys.length>0,'MEDIA_EMPTY_BRANCH');
  for(const k of keys){
   const rel=join(sub,k),src=join(from,rel),b=stat(src);
   if(b.isDirectory()){visit(rel);continue;}
   check(b.isFile()&&b.nlink===1n&&b.uid===s.uid&&(to||(b.mode&0o7777n)===0o400n),'MEDIA_LEAF');
   const bytes=file(src);
   entries.push([rel,bytes.length,sha(bytes)]);
   if(to)clone(src,join(to,rel));
   check(identity(b)===identity(stat(src)),'MEDIA_SOURCE_CHANGED');
  }
  check(identity(s)===identity(stat(dir)),'MEDIA_SOURCE_CHANGED');
 }
 visit('');
 check(entries.length===expected.count&&sha(JSON.stringify(entries))===expected.sha256,'MEDIA_RELEASE');
 return entries.length;
}
function local(){
 check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()>0&&process.getuid()===process.geteuid()&&
   process.getgid()===process.getegid()&&process.umask()===0o077&&
   process.execArgv.join(' ')==='--no-addons --no-global-search-paths --disable-sigusr1'&&
   sha(file(process.execPath))===pins.node,'MEDIA_REVIEW_NODE');
}
export function verify(root){
 local();
 check(sha(manifest)===devicePins.media,'MEDIA_CATALOG_CHANGED');
 protectedVolumes([root]);
 const before=checkedDirectory(root,true),base=join(root,'base');
 const baseBefore=checkedDirectory(base,true);
 names(root,['base','MEDIA.json']);
 names(base,[...Object.keys(inputs),'release']);
 const control=join(root,'MEDIA.json');
 function leaf(p){
  const s=stat(p);
  check(s.uid===before.uid&&s.nlink===1n&&(s.mode&0o7777n)===0o400n,'MEDIA_READ_ONLY');
  return file(p);
 }
 check(leaf(control).equals(Buffer.from(manifest)),'MEDIA_MANIFEST');
 for(const [name,digest] of Object.entries(inputs))check(sha(leaf(join(base,name)))===digest,'MEDIA_PROGRAM');
 const files=transferGraph(join(base,'release'));
 check(leaf(control).equals(Buffer.from(manifest))&&identity(before)===identity(stat(root))&&
       identity(baseBefore)===identity(stat(base)),'MEDIA_CHANGED');
 return {mediaSHA256:sha(manifest),programs:Object.keys(inputs).length,files,
   installed:false,admitted:false,authorized:false,serviceStarted:false};
}
export function assemble(joint,custody,runtime,out){
 local();
 protectedVolumes([joint,custody,runtime,dirname(out)]);
 const plan=review(joint,custody,runtime);
 check(sha(JSON.stringify(plan))===planPin,'MEDIA_PLAN');
 checkedDirectory(dirname(out),true);
 check(basename(out)!==''&&resolve(out)===out&&[joint,custody,runtime].every(root=>!out.startsWith(root+'/')),'MEDIA_OUTPUT');
 fs.mkdirSync(out,{mode:0o700});
 const base=join(out,'base');
 fs.mkdirSync(base,{mode:0o700});
 const brokers=join(custody,'check/expanded/Payload');
 for(const [name,digest] of Object.entries(inputs)){
  const source=name==='node'?join(runtime,'package/expanded/Payload/node.arm64'):
    name==='export-original.mjs'?join(import.meta.dirname,'..',name):join(brokers,name);
  check(sha(file(source))===digest,'MEDIA_SOURCE_PROGRAM');
  clone(source,join(base,name));
  check(sha(file(join(base,name)))===digest,'MEDIA_COPY');
 }
 transferGraph(join(joint,'release'),join(base,'release'));
 transferGraph(join(base,'release'));
 fs.writeFileSync(join(out,'MEDIA.json'),manifest,{flag:'wx',mode:0o400,flush:true});
 return verify(out);
}
if(import.meta.main)try{
 const [verb,...args]=process.argv.slice(2);
 check(verb==='build'?args.length===4:verb==='verify'&&args.length===1,'MEDIA_USAGE');
 console.log(JSON.stringify(verb==='build'?assemble(...args):verify(args[0])));
}catch(e){console.error(JSON.stringify({code:e.code||'MEDIA_READ_FAILED',installed:false,authorized:false}));process.exitCode=1;}
