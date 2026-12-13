// For the dedicated SDK role service only. Contains no key generator for the
// subject account and no signing, approval or registration endpoint.
import {keyGen,destroyKey,exportKeyMaterial,importKeyMaterial,KEY_MATERIAL_FORMAT,VERSION,SUITE} from '@ynx/batch-v01-candidate';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {types} from 'node:util';
import {openSync,writeFileSync,closeSync,fsyncSync,lstatSync,constants,fstatSync,readdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {canonical,canonicalPath,exact,identity,digest,holdFile,fail} from '../scripts/runtime-image-commissioning/protected-inputs.mjs';
import {PRODUCT_DEVICE_V4_REGISTERED_FINALIZATION_PURPOSE as purpose} from '../native/original-product-device-v4-registered-finalization-source-contract.mjs';

const network='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const ok=(condition,code='ROLE_CUSTODY_BINDING')=>{if(!condition)fail(code);};
const hex=(s,len)=>typeof s==='string'&&s.length===len&&/^[0-9a-f]+$/.test(s)&&!/^0+$/.test(s);
const branches=['A','B'];
const schema='ynx-wallet-role/v1';
export function validatePlan(plan) {
  exact(plan,['schema','networkId','purpose','role','owner','keyVersion','operation','directory']);
  const d=plan.directory;
  exact(d,['path','uid','gid','mode','device','inode']);
  ok(plan.schema===schema&&plan.networkId===network&&plan.purpose===purpose&&
    ['root','profile','current'].includes(plan.role)&&typeof plan.owner==='string'&&plan.owner.startsWith('0x')&&
    hex(plan.owner.slice(2),40)&&typeof plan.keyVersion==='string'&&/^[1-9][0-9]{0,19}$/.test(plan.keyVersion)&&
    BigInt(plan.keyVersion)<=0xffffffffffffffffn&&hex(plan.operation,64)&&process.getuid()>0&&
    d.uid===process.getuid()&&d.uid===process.geteuid()&&d.mode===0o700);
  const stat=lstatSync(canonicalPath(d.path));
  ok(stat.isDirectory()&&canonical({...identity(stat),path:d.path})===canonical(d),'ROLE_CUSTODY_DIRECTORY');
  for(let p=dirname(d.path);;p=dirname(p)){
    const s=lstatSync(p);
    ok(s.isDirectory()&&[0,d.uid].includes(s.uid)&&!(s.mode&0o022),'ROLE_CUSTODY_PARENT');
    if(p==='/')break;
  }
}
function assertKey(handle,operation) {
  ok(types.isCryptoKey(handle)&&handle.type==='secret'&&handle.extractable===false&&
    handle.algorithm.name==='AES-GCM'&&handle.algorithm.length===256&&
    handle.usages.length===1&&handle.usages[0]===operation,'ROLE_CUSTODY_KEK');
}
function aad(plan,participant,branch) {
  exact(participant,['owner','pkA','pkB']);
  ok(participant.owner===plan.owner&&hex(participant.pkA,5184)&&hex(participant.pkB,128));
  return Buffer.from(canonical({plan,participant,branch,format:KEY_MATERIAL_FORMAT,suite:SUITE,version:VERSION}));
}
function seal(handle,scope,bytes) {
  const iv=randomBytes(12);
  const c=createCipheriv('aes-256-gcm',handle,iv,{authTagLength:16});
  c.setAAD(scope);
  return Buffer.concat([iv,c.update(bytes),c.final(),c.getAuthTag()]);
}
function unseal(handle,scope,bytes,n) {
  ok(Buffer.isBuffer(bytes)&&bytes.length===n+28,'ROLE_CUSTODY_FORMAT');
  const d=createDecipheriv('aes-256-gcm',handle,bytes.subarray(0,12),{authTagLength:16});
  d.setAAD(scope);
  d.setAuthTag(bytes.subarray(-16));
  const part=d.update(bytes.subarray(12,-16));
  try{
    const tail=d.final();
    try{ok(part.length===n&&tail.length===0,'ROLE_CUSTODY_FORMAT');}
    finally{tail.fill(0);}
    return part;
  }catch{part.fill(0);fail('ROLE_CUSTODY_AUTH');}
}
function syncFile(dir,name,data) {
  const path=join(dir,name);
  const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
  let stat;
  try{
    writeFileSync(fd,data);
    fsyncSync(fd);
    stat=fstatSync(fd);
    ok(stat.isFile()&&stat.nlink===1&&(stat.mode&0o7777)===0o600&&stat.uid===process.getuid()&&stat.size===data.length);
  }finally{closeSync(fd);}
  const parent=openSync(dir,constants.O_DIRECTORY|constants.O_RDONLY|constants.O_NOFOLLOW);
  try{fsyncSync(parent);}finally{closeSync(parent);}
  return {...identity(stat),path,bytes:stat.size,mode:'0600',sha256:digest(data)};
}
const planHash=p=>digest(canonical(p));
function readOriginal(dir,name,limit){
  const path=join(dir,name),stat=lstatSync(path);
  ok(stat.isFile()&&stat.nlink===1&&stat.uid===process.getuid()&&(stat.mode&0o7777)===0o600&&stat.size<=limit);
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd);
    ok(stat.ino===s.ino&&stat.dev===s.dev&&stat.size===s.size&&stat.ctimeMs===s.ctimeMs);
    const raw=Buffer.alloc(limit+1);
    const n=readSync(fd,raw,0,raw.length,0);
    ok(n===stat.size&&fstatSync(fd).ctimeMs===s.ctimeMs&&lstatSync(path).ino===s.ino);
    const obj=JSON.parse(raw.subarray(0,n).toString());
    ok(raw.subarray(0,n).equals(Buffer.from(canonical(obj))));
    return obj;
  }finally{closeSync(fd);}
}
import {readSync} from 'node:fs';
// Never infer a fresh grant from missing state. A caller may inspect a
// previous operation, but may not silently resume generation.
export function inspectOriginal(plan) {
  validatePlan(plan);
  const dir=plan.directory.path;
  const intent=readOriginal(dir,'intent.json',512);
  ok(canonical(intent)===canonical({operation:plan.operation,planSHA256:planHash(plan)}));
  const result=readOriginal(dir,'proposal.json',16384);
  exact(result,['participant','refs','planSHA256']);
  ok(result.planSHA256===intent.planSHA256);
  exact(result.refs,branches);
  for(const branch of branches){
    const ref=result.refs[branch];
    aad(plan,result.participant,branch);
    ok(ref.path===join(dir,branch+'.sealed')&&ref.uid===process.getuid()&&ref.mode==='0600'&&ref.bytes===(branch==='A'?82:178));
    const held=holdFile({...ref,mode:0o600},{max:4096});
    try{held.current();}finally{held.close();}
  }
  validatePlan(plan);
  return result;
}
// Internal primitive under the commissioning approval. Creating a random
// unpublished pair creates no identity and supplies no authority to sign.
export function sealFirstPair(plan,handle) {
  validatePlan(plan);
  assertKey(handle,'encrypt');
  const dir=plan.directory.path;
  ok(readdirSync(dir).length===0,'ROLE_CUSTODY_UNKNOWN_OR_EXISTS');
  const planSHA256=planHash(plan);
  syncFile(dir,'intent.json',Buffer.from(canonical({operation:plan.operation,planSHA256})));
  const k=keyGen({provider:'native'});
  let material,participant,refs={};
  try{
    material=exportKeyMaterial(k.privateKey);
    participant={owner:plan.owner,pkA:material.pkA.toString('hex'),pkB:material.pkB.toString('hex')};
    for(const branch of branches){
      validatePlan(plan);
      refs[branch]=syncFile(dir,branch+'.sealed',seal(handle,aad(plan,participant,branch),material['pkcs8'+branch]));
    }
  }finally{
    material?.pkcs8A.fill(0);material?.pkcs8B.fill(0);
    ok(destroyKey(k.privateKey),'ROLE_CUSTODY_CLOSE_UNKNOWN');
  }
  validatePlan(plan);
  syncFile(dir,'proposal.json',Buffer.from(canonical({planSHA256,participant,refs})));
  const saved=inspectOriginal(plan);
  ok(canonical(saved)===canonical({planSHA256,participant,refs}));
  return saved;
}
export function importPair(plan,handle,participant,a,b){
  validatePlan(plan);
  assertKey(handle,'decrypt');
  let left,right;
  try{
    left=unseal(handle,aad(plan,participant,'A'),a,54);
    right=unseal(handle,aad(plan,participant,'B'),b,150);
    return importKeyMaterial({format:KEY_MATERIAL_FORMAT,algorithmVersion:VERSION,suite:SUITE,
      pkcs8A:left,pkcs8B:right,pkA:Buffer.from(participant.pkA,'hex'),pkB:Buffer.from(participant.pkB,'hex')},
      {provider:'native'});
  }finally{left?.fill(0);right?.fill(0);}
}
