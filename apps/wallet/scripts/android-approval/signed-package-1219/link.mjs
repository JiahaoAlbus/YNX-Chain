import {constants,closeSync,fstatSync,lstatSync,openSync,readSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {check,read,sha} from '../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/inputs.mjs';
import {members} from '../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/archive.mjs';

const archive='libynx_auth_mobile.a',core='libynx_artifact_release.so',image='libynx_pq_custody.so';
const decode=b=>new TextDecoder('utf8',{fatal:true}).decode(b);
function text(bytes){
  const zero=bytes.indexOf(0);
  return decode(zero===-1?bytes:bytes.subarray(0,zero));
}
function octal(bytes){
  const value=text(bytes).trim();
  check(/^[0-7]{1,12}$/.test(value),'TAR_INTEGER');
  return parseInt(value,8);
}
function paxPath(data){
  const space=data.indexOf(32);
  check(space>0&&text(data.subarray(0,space))===String(data.length)&&data.at(-1)===10&&
    text(data.subarray(space+1,space+6))==='path=','TAR_EXTENSION');
  return decode(data.subarray(space+6,-1));
}

// Stream the original LLD reproduction. No extraction or execution of any
// captured input, including response.txt. Reject ambiguous tar names or types.
export function inspectReproduction(path,archiveSHA256,coreSHA256){
  check(isAbsolute(path),'TAR_PATH');
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const before=fstatSync(fd,{bigint:true});
    check(before.isFile()&&before.size>0n&&before.size<=2n**31n&&before.size%512n===0n,'TAR_SIZE');
    const count=Number(before.size);
    const hash=createHash('sha256');
    const buf=Buffer.alloc(1024*1024);
    let pos=0;
    function take(size){
      check(size>=0&&size<=buf.length&&pos+size<=count,'TAR_BOUNDS');
      let at=0;
      while(at<size){
        const n=readSync(fd,buf,at,size-at,pos+at);
        check(n>0,'TAR_TRUNCATED');at+=n;
      }
      const data=buf.subarray(0,size);
      hash.update(data);pos+=size;
      return data;
    }
    const picked=new Map(),seen=new Set();
    let extended=null,zeroes=0;
    while(pos<count){
      const hdr=take(512);
      if(!hdr.some(Boolean)){zeroes++;continue;}
      check(zeroes===0&&seen.size<32768,'TAR_EXTRA');
      let sum=0;
      for(let i=0;i<512;++i)sum+=i>=148&&i<156?32:hdr[i];
      check(sum===octal(hdr.subarray(148,156))&&text(hdr.subarray(257,263)).trimEnd()==='ustar','TAR_HEADER');
      const size=octal(hdr.subarray(124,136));
      const type=hdr[156];
      if(type===120){
        check(!extended&&size<=8192,'TAR_EXTENSION');
        extended=paxPath(take(size));
      }else{
        check(type===0||type===48,'TAR_TYPE');
        const prefix=text(hdr.subarray(345,500));
        const name=extended??((prefix?prefix+'/':'')+text(hdr.subarray(0,100)));
        extended=null;
        const parts=name.split('/');
        check(parts[0]==='custody'&&!parts.some(s=>!s||s==='.'||s==='..')&&
          !/[\0-\x1f\\]/.test(name)&&!seen.has(name),'TAR_NAME');
        seen.add(name);
        const leaf=parts.at(-1);
        const required=[archive,core,'response.txt'].includes(leaf);
        if(required){
          check(!picked.has(leaf)&&size>0&&size<=128*1024*1024,'LINK_INPUT_COUNT');
          if(leaf==='response.txt')check(name==='custody/response.txt'&&size<=buf.length,'LINK_COMMAND');
          const digest=createHash('sha256');
          let command;
          for(let left=size;left;){
            const chunk=take(Math.min(left,buf.length));
            if(leaf==='response.txt')command=decode(chunk);
            digest.update(chunk);left-=chunk.length;
          }
          picked.set(leaf,{name:parts.slice(1).join('/'),digest:digest.digest('hex'),command});
        }else for(let left=size;left;)left-=take(Math.min(left,buf.length)).length;
      }
      check(!take((512-size%512)%512).some(Boolean),'TAR_PADDING');
    }
    check(!extended&&zeroes>=2&&picked.size===3,'REPRODUCTION_INCOMPLETE');
    const after=fstatSync(fd,{bigint:true}),named=lstatSync(path,{bigint:true});
    check(['dev','ino','size','mtimeNs','ctimeNs'].every(k=>before[k]===after[k]&&after[k]===named[k]),'TAR_CHANGED');
    const a=picked.get(archive),c=picked.get(core),cmd=picked.get('response.txt');
    check(a.digest===archiveSHA256&&c.digest===coreSHA256,'LINKED_INPUT_DIGEST');
    check([a.name,c.name].every(n=>cmd.command.includes(n))&&cmd.command.includes(image),'LINK_COMMAND');
    return {archiveName:a.name,reproductionSHA256:hash.digest('hex'),commandSHA256:cmd.digest};
  }finally{closeSync(fd);}
}

// The map can omit unused members under section GC. Require live code from
// selection, the original reviewed table and capture. Report omissions.
export function inspectMap(text,archiveName,objects,unstripped){
  const used=new Set(),ranges=[];
  const ph=Number(unstripped.readBigUInt64LE(32)),n=unstripped.readUInt16LE(56);
  for(let i=0;i<n;++i){
    const p=ph+i*56;
    if(unstripped.readUInt32LE(p)===1&&(unstripped.readUInt32LE(p+4)&1)){
      const begin=unstripped.readBigUInt64LE(p+16);
      ranges.push([begin,begin+unstripped.readBigUInt64LE(p+32)]);
    }
  }
  check(/^\s*VMA\s+LMA\s+Size\s+Align\s+Out\s+In\s+Symbol/.test(text),'LLD_MAP');
  for(const line of text.split('\n')){
    if(!line.includes(archive+'('))continue;
    const m=/^\s*([0-9a-f]+)\s+[0-9a-f]+\s+([0-9a-f]+)\s+\d+\s+(.+)\(([^()]+\.o)\):\((.+)\)\s*$/.exec(line);
    check(m&&m[3].replace(/^\//,'')===archiveName&&objects.includes(m[4]),'MAP_SOURCE');
    if(!/^\.text(?:\.|$)/.test(m[5]))continue;
    const address=BigInt('0x'+m[1]),length=BigInt('0x'+m[2]);
    if(!length)continue;
    check(ranges.some(([a,b])=>address>=a&&address+length<=b),'MAP_LOAD_RANGE');
    used.add(m[4]);
  }
  for(const name of ['MobileQualifiedOriginal.o','MobileRegisteredCapture.o','AndroidSelectedOriginal.o']){
    check(used.has(name),'NO_LIVE_AUTH_MEMBER');
  }
  return {live:objects.filter(n=>used.has(n)),noLiveText:objects.filter(n=>!used.has(n))};
}
export function compareLink({map,tar,archive},summary,unstripped){
  const archived=read(archive,32*1024*1024);
  check(sha(archived)===summary.auth.archiveSHA256,'ARCHIVE_CHANGED');
  const {archiveName,...digests}=inspectReproduction(tar,summary.auth.archiveSHA256,summary.coreSHA256);
  const raw=read(map,96*1024*1024);
  const observed=inspectMap(decode(raw),archiveName,Object.keys(members(archived)),unstripped);
  return {...digests,mapSHA256:sha(raw),...observed};
}
