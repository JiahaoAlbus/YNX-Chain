// Check the original arm64 bytes, BOM ownership and stream contents independently.
// No add-ons are loaded by the dry run. Never unpack an unpinned archive.
import fs from 'node:fs';
import {dirname,basename,join} from 'node:path';
import {createGunzip} from 'node:zlib';
import {createHash} from 'node:crypto';
import {file,sha,check} from '../../commissioning/stage.mjs';
import {candidate,mode,normalized,tool,dry,binaryGraph,pin,absolute} from './graph.mjs';
import {identifier,fresh,save} from './build.mjs';
const attrHeader='d0c2002ec02f6f8c9b2a17a6bfbfa67c1461778f5d910f79f8d3370b03d59744';
const expected=(path,kind)=>({f:0o100000,d:0o40000,l:0o120000}[kind]|mode(path,kind)).toString(8);
export function checkBom(text,graph){
 const seen=new Map();
 for(const row of text.trimEnd().split('\n')){
  const [p,m,u,g,n]=row.split('\t');
  check((p==='.'||p.startsWith('./'))&&u==='0'&&g==='0'&&!seen.has(p),'INTAKE_BOM_OWNER');
  const attr=basename(p).startsWith('._');
  const rel=attr?join(dirname(p),basename(p).slice(2)):p.replace(/^\.\//,'');
  check(graph.has(rel)&&!rel.startsWith('../')&&(!attr||p==='./'+join(dirname(rel),'._'+basename(rel))),
   'INTAKE_BOM_ENTRIES');
  const [kind,target,digest]=graph.get(rel);
  const size=kind==='l'?Buffer.byteLength(target):kind==='f'?target:0;
  check(expected(rel,kind)===m&&(attr?n==='0':kind==='d'?n==='':n===String(size)),'INTAKE_BOM_MODE');
  seen.set(p,{attr,m,digest:kind==='l'?sha(target):digest,size:attr?163:size});
 }
 for(const k of graph.keys())check(seen.has(k==='.'?'.':'./'+k),'INTAKE_BOM_MISSING');
 return seen;
}
async function stream(archive,rows){
 const src=fs.createReadStream(archive),gzip=createGunzip();
 src.on('error',e=>gzip.destroy(e));
 const input=src.pipe(gzip)[Symbol.asyncIterator]();
 let chunk=Buffer.alloc(0);
 async function read(n){
  const out=Buffer.alloc(n);let pos=0;
  while(pos<n){
   if(!chunk.length){
    const b=await input.next();check(!b.done,'INTAKE_ODC_SHORT');chunk=b.value;
   }
   const len=Math.min(chunk.length,n-pos);
   chunk.copy(out,pos,0,len);pos+=len;chunk=chunk.subarray(len);
  }
  return out;
 }
 const todo=new Map(rows);
 try{
  while(true){
   const h=(await read(76)).toString('latin1');
   check(/^070707[0-7]{70}$/.test(h),'INTAKE_ODC_FORMAT');
   const len=parseInt(h.slice(59,65),8),bytes=parseInt(h.slice(65),8);
   check(len>1&&len<1024,'INTAKE_ODC_PATH');
   const name=await read(len);
   check(!name[len-1],'INTAKE_ODC_NUL');
   const k=new TextDecoder('utf-8',{fatal:true}).decode(name.subarray(0,-1));
   if(k==='TRAILER!!!'){check(bytes===0&&todo.size===0,'INTAKE_ODC_TRAILER');break;}
   const row=todo.get(k);
   check(row&&row.size===bytes&&h.slice(24,36)==='000000000000','INTAKE_ODC_IDENTITY');
   if(row.attr){
    const b=await read(bytes);
    check(sha(b.subarray(0,152))===attrHeader,'INTAKE_ODC_PROVENANCE');
   }else{
    check(parseInt(h.slice(18,24),8).toString(8)===row.m,'INTAKE_ODC_MODE');
    const hash=createHash('sha256');
    for(let rest=bytes;rest;){
     const part=await read(Math.min(rest,65536));hash.update(part);rest-=part.length;
    }
    if(row.digest)check(hash.digest('hex')===row.digest,'INTAKE_ODC_DIGEST');
   }
   todo.delete(k);
  }
  let tail=chunk.length;
  check(!chunk.some(x=>x),'INTAKE_ODC_EXTRA');
  for(;;){
   const r=await input.next();if(r.done)break;
   tail+=r.value.length;check(!r.value.some(x=>x),'INTAKE_ODC_EXTRA');
  }
  check(tail<65536,'INTAKE_ODC_PADDING');
 }finally{src.destroy();gzip.destroy();}
}
export async function verify(archive,hash,out){
 fresh(out);
 absolute(archive);
 check(/^[a-f0-9]{64}$/.test(hash)&&sha(file(archive))===hash,'INTAKE_PACKAGE_HASH');
 const checked=join(out,'candidate.pkg');
 fs.copyFileSync(archive,checked,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
 check(sha(file(checked))===hash,'INTAKE_PACKAGE_CHANGED');
 const pkg=(...args)=>tool('/usr/sbin/pkgutil',args,{cwd:out});
 const expanded=join(out,'expanded'),raw=join(out,'raw'),base=join(expanded,'Payload');
 pkg('--expand',checked,raw);
 check(fs.readdirSync(raw).sort().join()===['Bom','PackageInfo','Payload'].join(),'INTAKE_PACKAGE_EXTRA');
 const contents=file(join(raw,'PackageInfo')).toString();
 check(contents.includes('identifier="'+identifier+'"')&&contents.includes('install-location="'+candidate+'"')&&
  contents.includes('postinstall-action="none"')&&contents.includes('version="1.0.0"')&&
  contents.includes('relocatable="false"')&&!/script|<bundle\s/i.test(contents),'INTAKE_PACKAGE_CONTROLS');
 pkg('--expand-full',checked,expanded);
 const graph=normalized(base);
 const table=tool('/usr/bin/lsbom',['-p','fmugs',join(raw,'Bom')],{cwd:out});
 const rows=checkBom(table,graph.map);
 await stream(join(raw,'Payload'),rows);
 const verifyNode=binaryGraph(base),reader=dry(base);
 check(sha(file(archive))===hash&&sha(file(checked))===hash&&
  tool('/usr/sbin/pkgutil',['--check-signature',checked],{cwd:out,expected:1}).includes('Status: no signature'),
  'INTAKE_PACKAGE_SIGNATURE');
 const proof={packageSHA256:hash,manifest:pin,reader,graph:graph.digest,filesAndDirs:graph.map.size,
  metadata:rows.size-graph.map.size,arm64:verifyNode,readableAsOtherByMode:true,
  activation:false,installed:false,signed:false,userChanged:false};
 save(join(out,'VERIFIED.json'),proof);
 return proof;
}
if(import.meta.main){
 check(process.argv.length===5,'INTAKE_VERIFY_USAGE');
 console.log(JSON.stringify(await verify(...process.argv.slice(2))));
}
