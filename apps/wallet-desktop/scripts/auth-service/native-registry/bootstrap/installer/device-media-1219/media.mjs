// Portable, inert Device-only supplement. Do not import code from either
// medium. This is NOT an installer, executable broker or approval mechanism.
import fs from 'node:fs';
import {join,resolve,dirname,relative} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

export const pins=Object.freeze({
  // The Final medium is independently produced. This pin covers the
  // inventory only; each leaf and the complete release are checked too.
  supplement:'85f56d91929a505df610c55dea344ac89bcea945083c92b85db33b3af7d84a11',
  media:'060c94dbf24f6b5f0ddbeae812aced3f5fc42de9b917a332eb5938b225f8fd8b',
  release:'4e306d5c916befdfddadb715b82fccd00dcd41e00eca6e52a5772e3ef94a7892',
  node:'af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd',
  host:'99607afdd199b522e62e449ea80a99970e8d40690a05295b1976500ffe62e729',
  exporter:'8c5fae6a21a22d2643de26d17fd804f40619f71af8ced396baf2451861c54909',
  root:'8f063b983096201269dc346e5e91536b061aa33e615482505d7343405b07ebc0',
  profile:'d62cbcfb035b397e27de06d91c737d5fd6bcc431d2f040edbce7ec9c8e76bae5',
  current:'f04180fc79b3b2ab52495647a2290063eaa310f382a689ad89ea58204e709106',
  source:'a5336c17f51039311c4601c28afd95c1f6e1b371bdb000acdefa525d252ea2e0',
  device:'ed7c601f3b5674219f1ef1b466e5d01523764baa2ab3a75a31a7b1768b4b0844',
  deviceTree:'951846398e8eab002f1fe40c93b07f620824a3b56c1852a8e27b3f554dbe82e7',
  deviceHost:'b871d5fdaee141410b203f79f48a0eb7139cebd4940d318fbe5356c979f175e2',
  profileC:'9746898fbcbf72fbd131029ca3c826593da4daed3bd46fa0389dfdb2520cad27',
  currentC:'55938410eec7847edd4b8a25239bb73e6ec8472accd64cdaa034fb362e827026',
  original:'22af80674d567928939eefe3eb93d9c0ca9c544d8fa17b227c84f1087b69cdaf',
  planner:'c6db33fac03ea1219600dc96b0c6af928e63ed11253c34935972b298639f5492'
});
const denied=Object.freeze({installed:false,issued:false,operatorApproved:false,
  activated:false,permissionToLaunch:false,signingVerified:false,retryAllowed:false});
const sha=b=>createHash('sha256').update(b).digest('hex');
const encode=x=>Buffer.from(JSON.stringify(x));
const demand=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const digest=rows=>sha(encode(rows));
const meta=s=>[s.dev,s.ino,s.mode,s.uid,s.gid,s.size,s.nlink,s.birthtimeNs,s.mtimeNs,s.ctimeNs].join(':');
const here=import.meta.dirname;
const marker='DEVICE-MEDIA.json',entry='UNREGISTERED.json',src='packages/wallet-auth/src/';
const programPins={
  node:pins.node,'host.mjs':pins.host,'export-original.mjs':pins.exporter,
  'custodian-root':pins.root,'custodian-profile':pins.profile,'custodian-current':pins.current
};
const readStat=p=>fs.lstatSync(p,{bigint:true});
function exactDirectory(path,privateDir=false){
  const st=readStat(path);
  demand(st.isDirectory()&&st.uid===BigInt(process.getuid())&&!(st.mode&0o7022n)&&
    (!privateDir||!(st.mode&0o077n))&&resolve(path)===path&&fs.realpathSync.native(path)===path,
    'MEDIA_DIRECTORY');
  return st;
}
function input(path,hash,limit=1048576,collect=true){
  const st=readStat(path);
  demand(st.isFile()&&st.nlink===1n&&st.uid===BigInt(process.getuid())&&!(st.mode&0o7022n)&&
    resolve(path)===path&&fs.realpathSync.native(path)===path&&st.size<=BigInt(limit),'MEDIA_FILE');
  const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NONBLOCK|fs.constants.O_NOFOLLOW);
  const same=()=>demand(meta(st)===meta(fs.fstatSync(fd,{bigint:true}))&&
    meta(st)===meta(readStat(path))&&fs.realpathSync.native(path)===path,'MEDIA_CHANGED');
  try{
    same();
    const size=Number(st.size),buf=Buffer.alloc(collect?size+1:Math.min(size+1,65536));
    const h=createHash('sha256');
    let used=0;
    while(used<=size){
      const pos=collect?used:0;
      const n=fs.readSync(fd,buf,pos,Math.min(buf.length-pos,size-used+1),used);
      if(n===0)break;
      h.update(buf.subarray(pos,pos+n));used+=n;
    }
    const value=h.digest('hex');
    same();
    demand(size===used&&(!hash||hash===value),'MEDIA_BYTES');
    return {value,size,bytes:collect?buf.subarray(0,size):undefined};
  }finally{fs.closeSync(fd);}
}
function inventory(root,limit,permitted){
  const rows=[];
  function walk(path){
    demand(!/[\x00-\x1f\x7f\\]/.test(path),'MEDIA_NAME');
    if(readStat(path).isDirectory()){
      const before=privateDir(path);
      const names=fs.readdirSync(path).sort();
      demand(names.length>0,'MEDIA_EMPTY_DIRECTORY');
      for(const name of names)walk(join(path,name));
      demand(meta(readStat(path))===meta(before),'MEDIA_CHANGED');
    }else{
      demand(rows.length<limit&&(!permitted||permitted.has(relative(root,path))),'MEDIA_EXCESS');
      const {value,size}=inert(path,null,134217728,false);
      rows.push([relative(root,path),size,value]);
    }
  }
  walk(root);
  return rows;
}
function names(root,expected){
  demand(JSON.stringify(fs.readdirSync(root).sort())===JSON.stringify([...expected].sort()),'MEDIA_LAYOUT');
}
export function baseInputs(root){
  const before=privateDir(root);
  names(root,['base','MEDIA.json']);
  const folder=join(root,'base');
  const parent=privateDir(folder);
  names(folder,['release',...Object.keys(programPins)]);
  inert(join(root,'MEDIA.json'),pins.media);
  for(const [name,pin] of Object.entries(programPins))inert(join(folder,name),pin,256*1024*1024,false);
  const rows=inventory(join(folder,'release'),10433);
  demand(rows.length===10433&&digest(rows)===pins.release,'MEDIA_FINAL_RELEASE');
  demand(meta(before)===meta(privateDir(root))&&meta(parent)===meta(privateDir(folder)),'MEDIA_CHANGED');
  return rows;
}

function table(receipt){
  demand(Buffer.isBuffer(receipt)&&sha(receipt)===pins.source,'MEDIA_SPLIT_RECEIPT');
  const r=JSON.parse(receipt);
  const {device:d}=r;
  demand(r.joint===pins.release&&[r.issued,r.admitted,r.activated].every(b=>b===false)&&
    d.purpose==='product-session-device-source-v4'&&d.release.sha256===pins.device&&
    d.release.files===10435&&d.launchSHA256===pins.deviceHost&&d.tree.sha256===pins.deviceTree&&
    d.tree.files===10438&&Object.keys(d.overlay).length===6,'MEDIA_PURPOSE');
  const rows=[[entry,pins.source],['original.mjs',pins.original],['device/host.mjs',pins.deviceHost],
    ['device/profile.c',pins.profileC],['device/current.c',pins.currentC]];
  for(const [name,pin] of Object.entries(d.overlay))rows.push(['device/release/'+src+name,pin]);
  return rows;
}
function relativeOrder(a,b){
  // stamp() orders sorted directory entries recursively, not whole paths.
  const first=a[0].split('/'),second=b[0].split('/');
  for(let i=0;i<Math.min(first.length,second.length);i++)
    if(first[i]!==second[i])return first[i]<second[i]?-1:1;
  return first.length-second.length;
}
const rowsOf=items=>[...items].map(([name,b])=>[name,b.length,sha(b)]).sort(relativeOrder);
export function projection(base,items){
  demand(base.length===10433&&digest(base)===pins.release,'MEDIA_FINAL_RELEASE');
  const required=table(items.get(entry));
  demand(items.size===required.length&&required.every(([p,h])=>items.has(p)&&sha(items.get(p))===h),'MEDIA_DELTA');
  const output=new Map(base.map(row=>[row[0],row]));
  let replaced=0;
  for(const [path,n,value] of rowsOf(items)){
    if(!path.startsWith('device/release/'))continue;
    const rel=path.slice('device/release/'.length);
    if(output.has(rel))replaced++;
    output.set(rel,[rel,n,value]);
  }
  const rows=[...output.values()].sort(relativeOrder);
  demand(replaced===4&&rows.length===10435&&digest(rows)===pins.device,'MEDIA_RECONSTRUCTION');
  return rows;
}
function descriptor(items){
  return encode({format:'YNX-WALLET-DEVICE-SOURCE-MEDIA/v1',purpose:'product-session-device-source-v4',
    parent:pins.media,baseRelease:pins.release,sharedNode:pins.node,splitReport:pins.source,
    roles:[{role:'profile',uid:484,gid:484},{role:'current',uid:485,gid:485}],
    release:{files:10435,sha256:pins.device},files:rowsOf(items),
    missing:['reviewed-device-profile-binary','reviewed-device-current-binary','independent-decisions'],
    ...denied});
}

function privateDir(path){
  const s=exactDirectory(path,true);
  demand((s.mode&0o7777n)===0o700n&&!/^\/(Library|Applications|System)(\/|$)/.test(path),'MEDIA_PRIVATE');
  return s;
}
function inert(path,...args){
  const before=readStat(path);
  demand((before.mode&0o7777n)===0o400n,'MEDIA_READ_ONLY');
  const value=input(path,...args);
  demand(meta(before)===meta(readStat(path)),'MEDIA_CHANGED');
  return value;
}
// Darwin arm64 __DARWIN_STRUCT_STATFS64 in sys/mount.h. statvfs does not
// retain MNT_IGNORE_OWNERSHIP, so mode and UID alone cannot distinguish
// removable media mounted with 'noowners' from a private local directory.
export function protectedVolumes(paths){
  const program=`import ctypes,os,sys
lib = ctypes.CDLL(None)
for p in sys.argv[1:]:
    info=ctypes.create_string_buffer(8192)
    if lib.statfs(os.fsencode(p),info)!=0: sys.exit(1)
    flags=int.from_bytes(info[64:68],'little')
    if info[72:77]!=b'apfs\\x00' or not flags&0x1000 or flags&0x00200000: sys.exit(2)
`;
  const child=spawnSync('/usr/bin/python3',['-I','-S','-B','-c',program,...paths],
    {timeout:10000,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty'}});
  demand(!child.error&&child.status===0,'MEDIA_OWNED_LOCAL_VOLUME_REQUIRED');
}
function local(){
  demand(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()>0&&
    process.getuid()===process.geteuid()&&process.getgid()===process.getegid()&&process.umask()===0o077&&
    process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4'&&
    process.execArgv.join(' ')==='--no-addons --no-global-search-paths --disable-sigusr1','MEDIA_RUNTIME');
  input(process.execPath,pins.node,256*1024*1024,false);
}
function destination(out,inputs){
  demand(out===resolve(out)&&/^[-_.a-zA-Z0-9]+$/.test(relative(dirname(out),out))&&
    inputs.every(p=>out!==p&&!out.startsWith(p+'/')),'MEDIA_DESTINATION');
  privateDir(dirname(out));
  fs.mkdirSync(out,{mode:0o700});
  privateDir(out);
}
function save(root,path,bytes){
  const file=join(root,path);
  fs.mkdirSync(dirname(file),{mode:0o700,recursive:true});
  privateDir(dirname(file));
  fs.writeFileSync(file,bytes,{mode:0o400,flag:'wx',flush:true});
  inert(file,sha(bytes));
}
async function fromSplit(split){
  const start=privateDir(split);
  // Project sources are trusted only by explicit review. The planner
  // verifies the existing broker templates against the exact split input.
  input(join(here,'../isolated-operator/device.mjs'),pins.planner);
  const {sourcePlan}=await import('../isolated-operator/device.mjs');
  const planned=await sourcePlan(split);
  demand(planned.source===pins.source&&planned.exporterSHA256===pins.original&&
    planned.release===pins.device&&planned.node===pins.node&&planned.host===pins.deviceHost&&
    planned.brokerSourceSHA256.profile===pins.profileC&&planned.brokerSourceSHA256.current===pins.currentC,
    'MEDIA_SOURCE_PLAN');
  const description=input(join(split,entry),pins.source).bytes;
  const items=new Map();
  for(const [rel,h] of table(description)){
    const file=rel==='original.mjs'?join(here,'../isolated-operator/original.mjs'):join(split,rel);
    items.set(rel,input(file,h).bytes);
  }
  demand(meta(start)===meta(privateDir(split)),'MEDIA_CHANGED');
  return items;
}
export function delta(root,expanded=false,base=null){
  const before=privateDir(root);
  const description=inert(join(root,entry),pins.source).bytes;
  const items=new Map(table(description).map(([rel,h])=>[rel,inert(join(root,rel),h).bytes]));
  const manifest=descriptor(items);
  demand(sha(manifest)===pins.supplement&&inert(join(root,marker),pins.supplement).bytes.equals(manifest),'MEDIA_DESCRIPTOR');
  if(expanded){
    names(root,['device','original.mjs',marker,entry]);
    const allowed=new Set(projection(base,items).map(([p])=>'release/'+p));
    for(const name of ['host.mjs','profile.c','current.c'])allowed.add(name);
    const tree=inventory(join(root,'device'),10438,allowed);
    demand(tree.length===10438&&digest(tree)===pins.deviceTree,'MEDIA_DEVICE_TREE');
  }else{
    const actual=inventory(root,12,new Set([...items.keys(),marker]));
    const expected=rowsOf(new Map([...items,[marker,manifest]]));
    demand(digest(actual)===digest(expected),'MEDIA_DELTA_LAYOUT');
  }
  demand(meta(before)===meta(privateDir(root)),'MEDIA_CHANGED');
  return items;
}
function result(items,expanded){
  return {mediaSHA256:sha(descriptor(items)),release:pins.device,deltaFiles:items.size,
    deltaBytes:[...items.values()].reduce((sum,b)=>sum+b.length,0),releaseFiles:10435,
    expanded,deviceBrokerBinaries:0,admitted:false,authorized:false,...denied};
}

// libuv's COPYFILE_FICLONE can silently fall back to a byte copy on Darwin.
// Call only the OS file-clone primitive, per preverified ordinary leaf, with
// exclusive destinations. Do not execute programs from either medium.
function restoreBase(root,dst,base,items){
  const from=join(root,'base/release');
  demand(privateDir(from).dev===privateDir(dst).dev,'MEDIA_SAME_VOLUME_REQUIRED');
  const paths=base.map(([name])=>name).filter(name=>!items.has('device/release/'+name));
  demand(paths.length===10429,'MEDIA_BASE_COUNT');
  const program=`import os, sys, ctypes, json, stat
clone = ctypes.CDLL(None, use_errno=True).clonefile
clone.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
clone.restype = ctypes.c_int
source, target = sys.argv[1:]
os.umask(0o077)
for rel in json.load(sys.stdin):
    src, dst = os.path.join(source, rel), os.path.join(target, rel)
    s = os.lstat(src)
    if not (stat.S_ISREG(s.st_mode) and stat.S_IMODE(s.st_mode)==0o400 and s.st_nlink==1 and
            s.st_uid==os.getuid() and src==os.path.realpath(src)): sys.exit(2)
    os.makedirs(os.path.dirname(dst), mode=0o700, exist_ok=True)
    if os.path.realpath(dst)!=dst or clone(os.fsencode(src), os.fsencode(dst), 0)!=0: sys.exit(3)
    t = os.lstat(dst)
    if not (stat.S_ISREG(t.st_mode) and t.st_nlink==1 and s.st_ino!=t.st_ino and t.st_uid==s.st_uid): sys.exit(4)
`;
  const proc=spawnSync('/usr/bin/python3',['-I','-B','-S','-c',program,from,join(dst,'device/release')],
    {input:encode(paths),timeout:180000,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',LC_ALL:'C'}});
  demand(!proc.error&&proc.status===0,'MEDIA_EXCLUSIVE_CLONE_FAILED');
}
export async function run([action,root,inputDir,out,...more]){
  demand(!more.length&&typeof root==='string'&&typeof inputDir==='string'&&
    (out===undefined?['verify','readback']:['build','restore']).includes(action),'MEDIA_USAGE');
  local();
  protectedVolumes([root,inputDir,...(out?[dirname(out)]:[])]);
  const base=baseInputs(root);
  const items=action==='build'?await fromSplit(inputDir):delta(inputDir,action==='readback',base);
  projection(base,items);
  demand(sha(descriptor(items))===pins.supplement,'MEDIA_DESCRIPTOR');
  if(!out)return result(items,action==='readback');
  destination(out,[root,inputDir,here]);
  const expanded=action==='restore';
  if(expanded)restoreBase(root,out,base,items);
  for(const [path,bytes] of items)save(out,path,bytes);
  // Recheck both inputs and the reconstructed graph before accepting an
  // output. Never continue a partially populated directory after failure.
  const after=action==='build'?await fromSplit(inputDir):delta(inputDir);
  demand(descriptor(after).equals(descriptor(items)),'MEDIA_SOURCE_CHANGED');
  projection(baseInputs(root),items);
  save(out,marker,descriptor(items));
  return result(delta(out,expanded,base),expanded);
}
if(import.meta.main)try{
  console.log(JSON.stringify(await run(process.argv.slice(2))));
}catch(e){
  const code=/^MEDIA_[A-Z_]+$/.test(e?.code)?e.code:'MEDIA_NOT_VERIFIED';
  console.error(JSON.stringify({code,...denied}));process.exitCode=1;
}
