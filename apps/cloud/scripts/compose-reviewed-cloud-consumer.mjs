// Source materialization only. Pins are code-owned, never caller-supplied.
// A pinned candidate is not an approval, build, signature, or deployment.
import {constants} from 'node:fs';
import {lstat,realpath,readdir,open,mkdir} from 'node:fs/promises';
import {dirname,basename,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {TextDecoder} from 'node:util';

// BEGIN FIXED PROFILE
const PROFILE=Object.freeze({
  baseManifestFile:'INPUT-MANIFEST.json',
  baseManifestSHA256:'6e89dc9ad6f25c6181a7a5669dbb6e7977ad928c633f4b2d2321bfbdfe2a89bf',
  baseArchiveFile:'linux-source-input.tar.gz',
  baseArchiveSHA256:'96808f35fffb0ae9cce0cd80e0d89a69070efa8e1d09d58e9fba04d956adbed4',
  baseArchiveBytes:2317965,
  baseSchema:'ynx-p04-share-same-source-held-fix-input/1',
  baseCount:477,
  overlayManifestFile:'INPUT-V12-SHA256.txt',
  overlayManifestSHA256:'87d262d2b3691e7b4723d432377ff422c57555e0eff3312b92852ce7db60706d',
  overlayDescriptionFile:'overlay-v12.json',
  overlayDescriptionSHA256:'af26a05cda38f7222b8191e4834404a3fc73c617824a9253de11dc9d9b21467e',
  overlayDirectory:'inputs-v12',
  overlayCount:39,
  overlayRevision:'v12-source-only-validation-candidate',
  previousValidation:{candidate:'V11',status:'GO_RACE_BUILD_FAILED',firstCause:'Cloud compile: originalProjectRuntimeFence undefined',
    evidencePath:'/Volumes/西部数据/YNX-large-work/coordination-v5-20261031/owners/P04/finite-get-consumer-20261114-r1/run-v11-physical.X6dllnzJ/CLOUD.jsonl',
    evidenceSHA256:'1c5ee4c0393341339a853bf9f7a7cf413f20f50d608d64f804d34ca47cbcdb7f',exitCode:1},
  blockReason:''
});
// END FIXED PROFILE

const OUTPUT_MANIFEST='P04-REVIEWED-CLOUD-SOURCE-MANIFEST.json';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const utf8=new TextDecoder('utf-8',{fatal:true});
const fail=message=>{throw new Error(message);};
const within=(parent,child)=>{const r=relative(parent,child);return r===''||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep));};
const overlaps=(a,b)=>within(a,b)||within(b,a);

function safeRelative(value){
  if(typeof value!=='string'||value.length===0||value.length>1024||
     !/^[A-Za-z0-9@._+\/-]+$/.test(value)||isAbsolute(value)||
     value.split('/').some(x=>x===''||x==='.'||x==='..'))fail('Unsafe relative source path');
  return value;
}

function safeAbsolute(value){
  if(typeof value!=='string'||!isAbsolute(value)||resolve(value)!==value||value==='/'||value.includes('\0'))fail('Absolute canonical path required');
  return value;
}

async function physicalPath(path,kind){
  safeAbsolute(path);
  let current='/';
  const parts=path.slice(1).split('/');
  for(let i=0;i<parts.length;i++){
    current=join(current,parts[i]);
    const st=await lstat(current);
    if(st.isSymbolicLink())fail('Symlink path refused: '+current);
    if(i<parts.length-1&&!st.isDirectory())fail('Non-directory path component: '+current);
    if(i===parts.length-1&&kind==='directory'&&!st.isDirectory())fail('Directory required: '+current);
    if(i===parts.length-1&&kind==='file'&&!st.isFile())fail('Regular file required: '+current);
  }
  if(await realpath(path)!==path)fail('Non-canonical physical path: '+path);
}

async function readRegular(path,maxBytes){
  await physicalPath(path,'file');
  const f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const before=await f.stat();
    if(!before.isFile()||before.size>maxBytes)fail('Regular input size/type refused: '+path);
    const bytes=await f.readFile();
    const after=await f.stat();
    await physicalPath(path,'file');
    const named=await lstat(path);
    if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||
       before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs||
       named.dev!==after.dev||named.ino!==after.ino||bytes.length!==after.size)fail('Input changed while reading: '+path);
    return bytes;
  }finally{await f.close();}
}

function expectSHA(bytes,pin,what){if(hash(bytes)!==pin)fail(what+' SHA-256 differs');}
function text(bytes,what){try{return utf8.decode(bytes);}catch{fail(what+' is not UTF-8');}}
function parseJSON(bytes,what){try{return JSON.parse(text(bytes,what));}catch{fail(what+' is not valid JSON');}}
function validPin(pin){return typeof pin==='string'&&/^[0-9a-f]{64}$/.test(pin);}

function baseRows(manifest){
  if(manifest?.schema!==PROFILE.baseSchema||manifest.sourceFiles!==PROFILE.baseCount||
     !Array.isArray(manifest.files)||manifest.files.length!==PROFILE.baseCount||
     manifest.sourceArchive?.sha256!==PROFILE.baseArchiveSHA256||
     manifest.sourceArchive?.bytes!==PROFILE.baseArchiveBytes)fail('Base manifest identity or count differs');
  const rows=new Map(),folded=new Set();
  for(const row of manifest.files){
    const name=safeRelative(row?.relative),fold=name.toLowerCase();
    if(rows.has(name)||folded.has(fold)||name===OUTPUT_MANIFEST||!validPin(row.sha256)||
       !Number.isSafeInteger(row.bytes)||row.bytes<0||row.bytes>16*1024*1024||
       !Number.isInteger(row.mode)||row.mode<0||row.mode>0o777)fail('Invalid or duplicate base manifest row');
    rows.set(name,{relative:name,bytes:row.bytes,sha256:row.sha256,mode:row.mode});folded.add(fold);
  }
  return rows;
}

function tarString(header,start,end){
  const field=header.subarray(start,end),nul=field.indexOf(0),part=nul<0?field:field.subarray(0,nul);
  if(nul>=0&&field.subarray(nul).some(b=>b!==0))fail('Invalid tar string padding');
  return text(part,'Tar header');
}
function tarNumber(header,start,end){
  const value=header.subarray(start,end).toString('ascii').replace(/[\0 ]+$/,'').trim();
  if(!/^[0-7]+$/.test(value))fail('Invalid tar number');
  const number=Number.parseInt(value,8);
  if(!Number.isSafeInteger(number))fail('Tar number exceeds limit');
  return number;
}

function verifiedTar(archive,rows){
  let bytes;
  try{bytes=gunzipSync(archive,{maxOutputLength:64*1024*1024});}catch{fail('Invalid or oversized base archive');}
  if(bytes.length%512!==0)fail('Invalid tar block length');
  let offset=0,terminated=false;
  const files=new Map();
  while(offset+512<=bytes.length){
    const header=bytes.subarray(offset,offset+512);
    if(header.every(b=>b===0)){
      if(offset+1024>bytes.length||bytes.subarray(offset).some(b=>b!==0))fail('Invalid tar trailer');
      terminated=true;break;
    }
    let sum=0;for(let i=0;i<512;i++)sum+=i>=148&&i<156?32:header[i];
    if(sum!==tarNumber(header,148,156))fail('Tar header checksum differs');
    const kind=header[156];
    if(kind!==0&&kind!==48)fail('Non-regular tar member refused');
    if(tarString(header,257,263)!=='ustar')fail('Unsupported tar format');
    const leaf=tarString(header,0,100),prefix=tarString(header,345,500);
    const name=safeRelative(prefix?prefix+'/'+leaf:leaf);
    const expected=rows.get(name),size=tarNumber(header,124,136),mode=tarNumber(header,100,108);
    if(!expected||files.has(name)||size!==expected.bytes||mode!==expected.mode)fail('Unexpected, duplicate, or mismatched tar member: '+name);
    const start=offset+512,end=start+size,next=start+Math.ceil(size/512)*512;
    if(end>bytes.length||next>bytes.length)fail('Truncated tar member: '+name);
    const data=bytes.subarray(start,end);
    expectSHA(data,expected.sha256,'Base member '+name);
    files.set(name,{...expected,data});offset=next;
  }
  if(!terminated||files.size!==rows.size)fail('Incomplete tar closure');
  return files;
}

function overlayRows(bytes){
  const raw=text(bytes,'Overlay manifest');
  if(!raw.endsWith('\n')||raw.includes('\r'))fail('Overlay manifest line endings differ');
  const lines=raw.slice(0,-1).split('\n');
  if(lines.length!==PROFILE.overlayCount)fail('Overlay manifest count differs');
  const rows=new Map(),folded=new Set(),prefix=PROFILE.overlayDirectory+'/';
  for(const line of lines){
    const match=/^([0-9a-f]{64})  ([A-Za-z0-9@._+\/-]+)$/.exec(line);
    if(!match||!match[2].startsWith(prefix))fail('Invalid overlay manifest row');
    const name=safeRelative(match[2].slice(prefix.length)),fold=name.toLowerCase();
    if(rows.has(name)||folded.has(fold)||name===OUTPUT_MANIFEST||
       !/^(apps\/cloud\/cmd\/ynx-cloudd\/|internal\/(cloud|developerauthority|securelink)\/)[A-Za-z0-9@._+\/-]+\.go$/.test(name))fail('Unexpected or duplicate overlay target');
    rows.set(name,{relative:name,sha256:match[1]});folded.add(fold);
  }
  return rows;
}

async function verifyPhysicalTree(root,rows,label){
  const expectedDirs=new Set(['']),found=new Set();
  for(const name of rows.keys()){
    const parts=name.split('/');parts.pop();
    for(let i=1;i<=parts.length;i++)expectedDirs.add(parts.slice(0,i).join('/'));
  }
  async function walk(rel){
    const dir=rel?join(root,rel):root;await physicalPath(dir,'directory');
    for(const entry of await readdir(dir)){
      const name=rel?rel+'/'+entry:entry;safeRelative(name);
      const path=join(root,name),st=await lstat(path);
      if(st.isSymbolicLink())fail('Symlink in '+label+' source: '+name);
      if(st.isDirectory()){
        if(!expectedDirs.has(name))fail('Unexpected '+label+' directory: '+name);
        await walk(name);
      }else if(st.isFile()){
        if(!rows.has(name))fail('Unexpected '+label+' file: '+name);
        found.add(name);
      }else fail('Non-regular '+label+' source: '+name);
    }
  }
  await walk('');
  if(found.size!==rows.size)fail('Incomplete '+label+' source closure');
}

async function requireAbsent(path){
  try{await lstat(path);fail('Output already exists: '+path);}catch(e){if(e.code!=='ENOENT')throw e;}
}

function validateOutputLayout(names){
  const entries=new Map();
  for(const name of [...names,OUTPUT_MANIFEST]){
    const parts=safeRelative(name).split('/');
    for(let i=1;i<=parts.length;i++){
      const path=parts.slice(0,i).join('/'),key=path.toLowerCase(),isFile=i===parts.length;
      const previous=entries.get(key);
      if(previous&&(previous.path!==path||previous.isFile||isFile))fail('Conflicting output path: '+path);
      if(!previous)entries.set(key,{path,isFile});
    }
  }
}

async function outputDirectory(out,name){
  const parts=name.split('/');parts.pop();let dir=out;
  for(const part of parts){
    dir=join(dir,part);
    try{await mkdir(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
    await physicalPath(dir,'directory');
    if(!within(out,dir))fail('Output escaped its root');
  }
  return dir;
}

async function writeExclusive(path,data,mode){
  const f=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,mode);
  try{await f.writeFile(data);await f.chmod(mode);}finally{await f.close();}
}

async function compose(base,overlay,out){
  // The configured block is not controlled by arguments, environment, or files.
  if(PROFILE.blockReason)fail(PROFILE.blockReason);
  for(const name of [PROFILE.baseManifestFile,PROFILE.baseArchiveFile,PROFILE.overlayManifestFile,PROFILE.overlayDescriptionFile,PROFILE.overlayDirectory]){
    if(safeRelative(name).includes('/'))fail('Pinned profile source name must be a basename');
  }
  for(const path of [base,overlay,out])safeAbsolute(path);
  await physicalPath(base,'directory');await physicalPath(overlay,'directory');
  await physicalPath(dirname(out),'directory');
  if(overlaps(base,overlay)||overlaps(base,out)||overlaps(overlay,out))fail('Input/output roots overlap');
  await requireAbsent(out);
  const manifestPath=join(base,PROFILE.baseManifestFile),archivePath=join(base,PROFILE.baseArchiveFile);
  const overlayManifestPath=join(overlay,PROFILE.overlayManifestFile),overlayDescriptionPath=join(overlay,PROFILE.overlayDescriptionFile),overlayRoot=join(overlay,PROFILE.overlayDirectory);
  const manifestBytes=await readRegular(manifestPath,4*1024*1024);
  expectSHA(manifestBytes,PROFILE.baseManifestSHA256,'Base manifest');
  const manifest=parseJSON(manifestBytes,'Base manifest'),rows=baseRows(manifest);
  const archive=await readRegular(archivePath,16*1024*1024);
  if(archive.length!==PROFILE.baseArchiveBytes)fail('Base archive size differs');
  expectSHA(archive,PROFILE.baseArchiveSHA256,'Base archive');
  const files=verifiedTar(archive,rows);
  const overlayBytes=await readRegular(overlayManifestPath,1024*1024);
  expectSHA(overlayBytes,PROFILE.overlayManifestSHA256,'Overlay manifest');
  // Retain the supplier overlay's identity as provenance only. Its absolute
  // paths never select inputs or targets for this composition.
  const overlayDescription=await readRegular(overlayDescriptionPath,4*1024*1024);
  expectSHA(overlayDescription,PROFILE.overlayDescriptionSHA256,'Overlay description');
  const changes=overlayRows(overlayBytes);
  await verifyPhysicalTree(overlayRoot,changes,'overlay');
  const existingFolded=new Map([...files.keys()].map(name=>[name.toLowerCase(),name]));
  const sourceChanges=[];
  for(const [name,row] of changes){
    const collision=existingFolded.get(name.toLowerCase());
    if(collision&&collision!==name)fail('Case-colliding overlay target: '+name);
    const source=join(overlayRoot,name),data=await readRegular(source,16*1024*1024);
    expectSHA(data,row.sha256,'Overlay source '+name);
    const old=files.get(name),mode=old?.mode??0o600;
    files.set(name,{relative:name,bytes:data.length,sha256:hash(data),mode,data});
    existingFolded.set(name.toLowerCase(),name);
    sourceChanges.push({relative:name,kind:old?'MOD':'ADD',source,bytes:data.length,sha256:hash(data),beforeSHA256:old?.sha256??null});
  }
  validateOutputLayout(files.keys());
  // All input bytes have been checked and retained before the first write.
  await physicalPath(dirname(out),'directory');await requireAbsent(out);
  await mkdir(out,{mode:0o700});await physicalPath(out,'directory');
  const outputRows=[];
  for(const [name,row] of [...files].sort(([a],[b])=>a<b?-1:a>b?1:0)){
    const dir=await outputDirectory(out,name),target=join(dir,basename(name));
    await writeExclusive(target,row.data,row.mode);
    outputRows.push({relative:name,bytes:row.bytes,sha256:row.sha256,mode:row.mode});
  }
  // Inspect the final tree, then physically reread each completed file. The
  // manifest is written only after this independent check succeeds.
  await verifyPhysicalTree(out,new Map(outputRows.map(row=>[row.relative,row])),'output');
  for(const row of outputRows){
    const path=join(out,row.relative),readback=await readRegular(path,16*1024*1024),st=await lstat(path);
    if(readback.length!==row.bytes||hash(readback)!==row.sha256||(st.mode&0o777)!==row.mode)fail('Output readback differs: '+row.relative);
  }
  const receipt={schema:'ynx-p04-reviewed-cloud-consumer-source/1',
    base:{manifestPath,manifestSHA256:hash(manifestBytes),originalManifest:manifest,archivePath,archiveSHA256:hash(archive),archiveBytes:archive.length,verifiedMembers:rows.size},
    overlay:{revision:PROFILE.overlayRevision,manifestPath:overlayManifestPath,manifestSHA256:hash(overlayBytes),descriptionPath:overlayDescriptionPath,descriptionSHA256:hash(overlayDescription),sourceRoot:overlayRoot,files:sourceChanges},
    output:{path:out,files:outputRows},previousValidation:PROFILE.previousValidation??null,sourceOnly:true,goTested:false,approved:false,build:false,deployed:false,signed:false,release:false,
    admission:{registeredSDKActor:'NOT_SUPPLIED',rootARow:'NOT_SUPPLIED'},
    note:'Pinned source candidate only; no real authority, release, build, signing, installation or deployment is implied.'};
  const receiptBytes=Buffer.from(JSON.stringify(receipt,null,2)+'\n');
  const receiptPath=join(out,OUTPUT_MANIFEST);
  await writeExclusive(receiptPath,receiptBytes,0o600);
  const receiptReadback=await readRegular(receiptPath,8*1024*1024);
  if(!receiptReadback.equals(receiptBytes))fail('Output manifest readback differs');
  return {output:out,manifest:receiptPath,manifestSHA256:hash(receiptBytes),files:outputRows.length,approved:false,build:false,deployed:false};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    if(process.argv.length!==5)fail('Usage: compose-reviewed-cloud-consumer.mjs BASE_BUNDLE_DIR OVERLAY_BUNDLE_DIR FRESH_OUTPUT');
    const result=await compose(process.argv[2],process.argv[3],process.argv[4]);
    process.stdout.write(JSON.stringify(result)+'\n');
  }catch(e){process.stderr.write('Cloud source composition refused: '+e.message+'\n');process.exitCode=1;}
}
