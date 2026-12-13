// This file is the complete pinned launcher. No dynamic imports until the
// independent installer's file tree, exact release pins and Node match.
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {webcrypto,createHash,createPublicKey} from 'node:crypto';

const check=ok=>{if(!ok)throw Error('ROLE_HOST_REFUSED');};
const hash=b=>createHash('sha256').update(b).digest('hex');
function fixed(path){
  check(fs.realpathSync(path)===path);
  for(let p=dirname(path);;p=dirname(p)){
    const d=fs.lstatSync(p);
    check(d.isDirectory()&&d.uid===0&&!(d.mode&0o022));
    if(p==='/')break;
  }
  const s=fs.lstatSync(path);
  check(s.uid===0&&s.isFile()&&s.nlink===1&&[0o444,0o555].includes(s.mode&0o7777));
  const bytes=fs.readFileSync(path);
  check(s.size===bytes.length&&s.ino===fs.lstatSync(path).ino);
  return bytes;
}
function verifiedTree(root){
  const files=[];
  function visit(rel){
    const p=join(root,rel),s=fs.lstatSync(p);
    if(s.isDirectory()){
      check(s.uid===0&&!(s.mode&0o022));
      for(const child of fs.readdirSync(p).sort())visit(join(rel,child));
    }else{
      const bytes=fixed(p);
      files.push([rel,bytes.length,hash(bytes)]);
    }
  }
  visit('');
  return hash(JSON.stringify(files));
}
export async function recoverWrappingHandle(first,exchange){
  const subtle=webcrypto.subtle;
  const transport=await subtle.generateKey({name:'RSA-OAEP',modulusLength:3072,
    hash:'SHA-256',publicExponent:new Uint8Array([1,0,1])},false,['unwrapKey']);
  const der=Buffer.from(await subtle.exportKey('spki',transport.publicKey));
  const publicBytes=createPublicKey({key:der,type:'spki',format:'der'}).export({type:'pkcs1',format:'der'});
  check(publicBytes.length===398);
  const sealed=exchange(publicBytes);
  check(Buffer.isBuffer(sealed)&&sealed.length===384);
  const use=first?'encrypt':'decrypt';
  try{
    const k=await subtle.unwrapKey('raw',sealed,transport.privateKey,'RSA-OAEP','AES-GCM',false,[use]);
    check(!k.extractable&&k.algorithm.length===256&&k.usages.length===1&&k.usages[0]===use);
    return k;
  }finally{sealed.fill(0);}
}
function ipc(first,pub){
  const fd=3;
  try{
    check(fs.fstatSync(fd).isSocket());
    const req=Buffer.concat([Buffer.from(first?'N':'R'),pub]);
    for(let n=0;n<req.length;){
      const w=fs.writeSync(fd,req,n,req.length-n);
      check(w>0);n+=w;
    }
    const sealed=Buffer.alloc(384);
    for(let n=0;n<sealed.length;){
      const r=fs.readSync(fd,sealed,n,sealed.length-n);
      check(r>0);n+=r;
    }
    return sealed;
  }finally{fs.closeSync(fd);}
}
async function run(){
  const base=process.cwd();
  const role=base.split('/').at(-1);
  check(process.platform==='darwin'&&process.arch==='arm64'&&process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4'&&
    process.argv.length===2&&process.getuid()>0&&process.getuid()===process.geteuid()&&['profile','root','current'].includes(role)&&
    base==='/Library/Application Support/YNX Wallet QA/ServiceCustody/'+role&&
    process.execPath===join(base,'node')&&import.meta.url===pathToFileURL(join(base,'host.mjs')).href);
  const raw=fixed(join(base,'selection.json'));
  const config=JSON.parse(raw.toString());
  check(raw.equals(Buffer.from(JSON.stringify(config)))&&
    Object.keys(config).sort().join('|')==='action|approval|releaseDigest|role|serviceGid|serviceUid|version'&&
    config.version===1&&config.role===role&&config.serviceUid===process.getuid()&&config.serviceGid===process.getgid());
  const release=join(base,'release');
  check(verifiedTree(release)===config.releaseDigest);
  const sdk=join(release,'packages/wallet-auth');
  const load=rel=>import(pathToFileURL(join(sdk,rel)));
  const api=await load('src/sealed-release.mjs');
  api.preflightCustody(config.approval,role,config.action);
  const first=config.action==='seal-first-pair';
  if(!first){
    const source=await load('src/original-auth-identity-source-current.js');
    source.requireSealedSourceSelection(role,'product-session-device-registered-finalization-source-v4');
  }
  const key=await recoverWrappingHandle(first,pub=>ipc(first,pub));
  if(first){
    const report=api.commissionSealedRole(config.approval,key);
    process.stdout.write(JSON.stringify({proposalSHA256:report.proposalSHA256,issued:false,admitted:false})+'\n');
    return;
  }
  const retained=api.bindSealedRole(config.approval,key);
  try{
    if(role==='current'){
      // No generic gateway defaults. Require existing operator-owned gateway
      // state, independently deployed with the current-service selectors.
      const state=join(base,'state/gateway.json');
      const dir=fs.lstatSync(dirname(state));
      check(fs.realpathSync(dirname(state))===dirname(state)&&dir.isDirectory()&&dir.uid===process.getuid()&&(dir.mode&0o7777)===0o700);
      for(const p of [state,state+'.product-session-v2']){
        const s=fs.lstatSync(p);
        check(s.isFile()&&s.nlink===1&&s.size>0&&s.uid===process.getuid()&&(s.mode&0o7777)===0o600);
      }
      process.env.YNX_WALLET_GATEWAY_STATE_PATH=state;
      process.once('exit',()=>retained.close());
      await load('scripts/ynx-wallet-gatewayd.mjs');
    }else await load('scripts/ynx-auth-source-issue.mjs');
  }finally{if(role!=='current')retained.close();}
}
if(import.meta.main)try{await run();}catch{
  // Never emit a parser exception containing an input or a key.
  process.stderr.write('ROLE_HOST_REFUSED_OR_UNKNOWN\n');
  process.exitCode=1;
}
