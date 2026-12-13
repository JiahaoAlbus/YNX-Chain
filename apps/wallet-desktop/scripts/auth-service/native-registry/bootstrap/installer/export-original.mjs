// Run under one *existing* dedicated role after its administrator has an
// independently captured first-approval digest and proposal digest. This
// program has no broker IPC, keychain access, private key import or signer.
import fs from 'node:fs';
import {dirname,join} from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const roles=['root','profile','current'];
const sha=b=>createHash('sha256').update(b).digest('hex');
const validPin=p=>typeof p==='string'&&/^[0-9a-f]{64}$/.test(p)&&!/^0+$/.test(p);
const check=(test,code)=>{if(!test)throw Object.assign(Error(code),{code});};
const graph='4e306d5c916befdfddadb715b82fccd00dcd41e00eca6e52a5772e3ef94a7892';
function fixed(path,modes){
  check(fs.realpathSync(path)===path,'ROLE_EXPORT_ALIAS');
  for(let p=dirname(path);;p=dirname(p)){
    const s=fs.lstatSync(p);
    check(s.isDirectory()&&s.uid===0&&!(s.mode&0o022),'ROLE_EXPORT_ANCESTOR');
    if(p==='/')break;
  }
  const s=fs.lstatSync(path);
  check(s.isFile()&&s.nlink===1&&s.uid===0&&modes.includes(s.mode&0o7777),'ROLE_EXPORT_PATH');
  return s;
}
function tree(dir){
  const list=[];
  const walk=rel=>{
    const path=join(dir,rel),s=fs.lstatSync(path);
    if(s.isDirectory()){
      check(s.uid===0&&!(s.mode&0o022),'ROLE_EXPORT_PARENT');
      for(const n of fs.readdirSync(path).sort())walk(join(rel,n));
    }else{
      fixed(path,[0o444,0o555]);
      const raw=fs.readFileSync(path);
      list.push([rel,raw.length,sha(raw)]);
    }
  };
  walk('');check(sha(JSON.stringify(list))===graph,'ROLE_EXPORT_RELEASE');
}
export function scope(role,duty,report){
  check(roles.includes(role)&&validPin(duty)&&validPin(report)&&duty!==report,'ROLE_EXPORT_SCOPE');
  const uid=481+roles.indexOf(role);
  const base='/Library/Application Support/YNX Wallet QA/ServiceCustody/'+role;
  return {uid,base};
}
async function run(){
  const [role,duty,report]=process.argv.slice(2);
  const {uid,base}=scope(role,duty,report);
  check(process.argv.length===5&&process.platform==='darwin'&&process.arch==='arm64'&&
    process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4'&&
    process.execArgv.join('|')==='--no-addons|--no-global-search-paths|--disable-sigusr1'&&
    process.getuid()===uid&&process.geteuid()===uid&&process.getgid()===uid&&process.getegid()===uid&&
    process.getgroups().every(g=>g===uid)&&!process.stdout.isTTY,'ROLE_EXPORT_PRINCIPAL');
  check(process.execPath===join(base,'node')&&process.cwd()===base&&
    pathToFileURL(join(base,'export-original.mjs')).href===import.meta.url,'ROLE_EXPORT_LOCATION');
  fixed(process.execPath,[0o555]);fixed(process.argv[1],[0o444]);
  const marker=join(base,'FIRST-USE');
  const first=fixed(marker,[0o400]);
  check(first.size===1,'ROLE_EXPORT_MARKER');
  const release=join(base,'release');
  tree(release);
  const load=name=>import(pathToFileURL(join(release,'packages/wallet-auth',name)));
  const {exact,canonical,holdFile,ref}=await load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const {inspectOriginal}=await load('src/sealed-material.mjs');
  const admin=join(base,'first-approval.json');
  fixed(admin,[0o444]);
  const h=holdFile(ref(admin),{publicOriginal:true,max:16384});
  try{
    const raw=h.bytes,d=JSON.parse(raw);
    check(sha(raw)===duty&&Buffer.from(canonical(d)).equals(raw),'ROLE_EXPORT_DECISION');
    exact(d,['version','plan','action','approved','notBeforeMs','expiresAtMs','proposalSHA256','emptyDirectoryCTimeNs']);
    const plan=d.plan;
    check(d.version===1&&d.action==='seal-first-pair'&&d.approved===true&&d.proposalSHA256===null&&
      /^[1-9][0-9]{0,20}$/.test(d.emptyDirectoryCTimeNs)&&typeof d.emptyDirectoryCTimeNs==='string'&&
      plan.role===role&&plan.directory.path===join(base,'sealed')&&plan.directory.gid===uid,
      'ROLE_EXPORT_FIRST_SCOPE');
    const begin=Date.now();
    check(Number.isSafeInteger(d.notBeforeMs)&&Number.isSafeInteger(d.expiresAtMs)&&
      d.notBeforeMs<=begin&&begin<d.expiresAtMs&&d.expiresAtMs-d.notBeforeMs<=86400000,'ROLE_EXPORT_WINDOW');
    // Inspect the original commitment and both sealed refs, never decrypt.
    const original=inspectOriginal(plan);
    check(sha(canonical(original))===report,'ROLE_EXPORT_REPORT');
    const end=fixed(marker,[0o400]);
    check(end.size===1&&end.ino===first.ino&&end.dev===first.dev&&end.ctimeMs===first.ctimeMs,
      'ROLE_EXPORT_MARKER_CHANGED');
    check(canonical(inspectOriginal(plan))===canonical(original),'ROLE_EXPORT_CHANGED');
    h.current();
    const now=Date.now();
    check(now>=begin&&now<d.expiresAtMs,'ROLE_EXPORT_EXPIRED');
    const data={version:1,role,participant:original.participant,firstReviewSHA256:duty,
      proposalSHA256:report,planSHA256:original.planSHA256,operationSHA256:sha(plan.operation),
      issued:false,admitted:false,registered:false,proofOfPossession:false};
    process.stdout.write(canonical(data));
  }finally{h.close();}
}
if(import.meta.main)try{await run();}catch(e){
  console.error(JSON.stringify({code:/^ROLE_EXPORT_[A-Z_]+$/.test(e.code)?e.code:'ROLE_EXPORT_REFUSED',issued:false}));
  process.exitCode=1;
}
