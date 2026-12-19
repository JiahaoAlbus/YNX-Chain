// Observe only the code tree. Never walk an intake spool, even on installed checks.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {file,sha,check} from '../../commissioning/stage.mjs';
export const root='/Library/Application Support/YNX Wallet QA';
export const candidate=join(root,'IntakeCandidates','bbf7a3679eb30b94');
export const service=join(root,'Client Intake');
export const daemon='/Library/LaunchDaemons/com.ynxweb4.wallet.qa.intake.plist';
export const pin='bbf7a3679eb30b9492e6d39f81b2c7a0462a9b4bbc94ad5bca966885979cab28';
const readerGraph='fa87b4999127cc2758c6c99f5b1161fd6e67519ce4e9d9907e3ea6b975c6bd88';
export const slots={
 activate:'dc75fa2a6f881d68140169a97e9d86ce4cb31b419332bcfd4559d25ce7b0c0e4',
 node:'af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd',
 'NODE-LICENSE':'5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace',
 'OPENSSL-LICENSE':'7d5450cb2d142651b8afa315b5f238efc805dad827d91ba367d8516bc9d49e7a'
};
const alias='apps/wallet-desktop/node_modules/@ynx-chain/wallet-auth';
const target='../../../../packages/wallet-auth';
const dt='apps/wallet-desktop',entry='scripts/auth-service/client-intake/issuer-1219/host.mjs';
export const goodText=s=>s.length>0&&s.isWellFormed()&&!/[\x00-\x1f\\]/.test(s);
export function tool(bin,args,{cwd='/',expected=0,max=1024*1024*12}={}){
 const p=spawnSync(bin,args,{cwd,maxBuffer:max,timeout:180000,encoding:'utf8',
  env:{PATH:'/usr/bin:/bin:/usr/sbin',LC_ALL:'C',HOME:'/var/empty',...(cwd!=='/'?{TMPDIR:cwd}:{})}});
 check(!p.error&&p.status===expected,'INTAKE_TOOL_'+bin.split('/').at(-1).toUpperCase());
 return p.stdout;
}
export function absolute(path){
 check(resolve(path)===path&&fs.realpathSync.native(path)===path&&goodText(path),'INTAKE_ABSOLUTE');
 return path;
}
export function observe(base) {
 absolute(base);
 const entries=[];
 let unreadable=0,blocked=0,bytes=0;
 function walk(rel){
  const p=join(base,rel),s=fs.lstatSync(p);
  if(s.isDirectory()){
   if(!(s.mode&1))blocked++;
   entries.push([rel,'d']);
   for(const f of fs.readdirSync(p).sort()){
    check(goodText(f)&&!f.startsWith('._')&&!['.DS_Store','records','receive.sock'].includes(f),'INTAKE_EXTRA_DATA');
    walk(join(rel,f));
   }
  }else if(s.isSymbolicLink()){
   check(rel===alias&&fs.readlinkSync(p)===target&&fs.realpathSync.native(p)===join(base,'packages/wallet-auth'),'INTAKE_LINK');
   entries.push([rel,'l',target]);
  }else{
   check(s.isFile()&&s.nlink===1&&s.size<=67108864,'INTAKE_REGULAR');
   if(!(s.mode&4))unreadable++;
   entries.push([rel,'f',s.size,sha(file(p))]);bytes+=s.size;
  }
 }
 walk('');
 return {entries,digest:sha(JSON.stringify(entries)),unreadable,blocked,bytes};
}
export function reader(dir){
 const report=observe(dir);
 check(report.digest===readerGraph&&sha(file(join(dir,'INTAKE-HOST.json')))===pin,'INTAKE_FROZEN_READER');
 return report;
}
export function flat(release,basename,active=false){
 const p=join(release,basename),s=fs.lstatSync(p);
 check(s.isFile()&&s.size>0&&s.size<=135464168&&s.nlink===1&&sha(file(p))===slots[basename],'INTAKE_BINARY_OR_LICENSE');
 if(active)check(s.uid===0&&s.gid===0&&(s.mode&0o7777)===mode(basename,'f'),'INTAKE_STATIC_OWNER');
 return s;
}
export const mode=(path,kind)=>kind==='l'?0o755:kind==='d'?0o755:['node','activate'].includes(path)?0o555:0o444;
export function normalized(base,active=false,ownerCheck=false){
 absolute(base);
 if(!active)check(fs.readdirSync(base).sort().join('\n')===[...Object.keys(slots),'reader'].sort().join('\n'),
 'INTAKE_CANDIDATE_RESIDUE');
 const {entries,digest}=reader(join(base,'reader'));
 const map=new Map([['.',['d']]]);
 for(const [rel,...value] of entries)map.set(join('reader',rel),value);
 for(const n of Object.keys(slots))map.set(n,['f',flat(base,n,ownerCheck).size,slots[n]]);
 for(const [rel,[kind]] of map){
  const p=join(base,rel),s=fs.lstatSync(p);
  if(ownerCheck)check(s.uid===0&&s.gid===0,'INTAKE_STATIC_OWNER');
  check(kind==='l'||(s.mode&0o7777)===mode(rel,kind),'INTAKE_READ_MODE');
 }
 return {digest,map};
}
export function binaryGraph(base){
 const names=['node','activate',...['root','current'].map(k=>join('reader',dt,'native/original-source-'+k+'-dirfd.node'))];
 for(const rel of names){
  const path=join(base,rel);
  check(tool('/usr/bin/lipo',['-archs',path]).trim()==='arm64','INTAKE_ARCH');
  const dylibs=tool('/usr/bin/otool',['-arch','arm64','-L',path]).trim().split('\n').slice(1);
  check(dylibs.length>0&&dylibs.every(v=>/^\s*\/(usr\/lib|System\/Library)\//.test(v)),'INTAKE_LIBRARIES');
  tool('/usr/bin/codesign',['--verify','--strict',path]);
 }
 return names.length;
}
export function dry(base){
 const args=['--no-addons','--no-global-search-paths','--disable-sigusr1',join(base,'reader',dt,entry),'verify',pin];
 const r=JSON.parse(tool(join(base,'node'),args));
 check(r.state==='verified-private-reader'&&r.manifestSHA256===pin&&!r.authorized&&!r.identityVerified,
  'INTAKE_INTERNAL_READER');
 return r.state;
}
