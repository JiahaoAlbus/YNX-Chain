// Non-authority controls only. The parent's random test wrapping key goes to
// isolated processes through an anonymous pipe. No file, argument, environment
// variable or admin-selected service receives any unwrapped private material.
import assert from 'node:assert/strict';
import {readFileSync,lstatSync,mkdirSync,mkdtempSync,readdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {randomBytes,webcrypto} from 'node:crypto';
import {inventory} from '../../commissioning/stage.mjs';

const [root,mode,dir]=process.argv.slice(2);
const sdk=join(resolve(root),'packages/wallet-auth');
const load=name=>import(pathToFileURL(join(sdk,name)));
const scope=d=>{
  const s=lstatSync(d);
  return {schema:'ynx-wallet-role/v1',role:'profile',networkId:'16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f',
    purpose:'product-session-device-registered-finalization-source-v4',owner:'0x'+'f'.repeat(40),keyVersion:'1',
    operation:'4'.repeat(64),directory:{path:d,uid:s.uid,gid:s.gid,device:String(s.dev),inode:String(s.ino),mode:s.mode&0o7777}};
};
async function child(){
  const material=await load('src/sealed-material.mjs');
  const {sealFirstPair,inspectOriginal,importPair}=material;
  const service=await load('src/sealed-release.mjs');
  const {OriginalSourceCurrentV2KeyFile}=await load('src/original-auth-source-current-v2.js');
  const {destroyKey}=await load('node_modules/@ynx/batch-v01-candidate/src/index.mjs');
  const {ref}=await load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const plan=scope(dir);
  const raw=readFileSync(0);
  const importAES=(b,access,ex=false)=>webcrypto.subtle.importKey('raw',b,{name:'AES-GCM'},ex,[access]);
  const enc=await importAES(raw,'encrypt');
  const dec=await importAES(raw,'decrypt');
  const extractable=await importAES(raw,'encrypt',true);
  raw.fill(0);
  if(mode==='seal'){
    assert.throws(()=>sealFirstPair({...plan,role:'subject'},enc),/ROLE_CUSTODY_BINDING/);
    assert.throws(()=>sealFirstPair(plan,dec),/ROLE_CUSTODY_KEK/);
    assert.throws(()=>sealFirstPair(plan,extractable),/ROLE_CUSTODY_KEK/);
    assert.deepEqual(readdirSync(dir),[]);
    const {participant,refs}=sealFirstPair(plan,enc);
    assert.equal(participant.pkA.length,5184);
    assert.equal(participant.pkB.length,128);
    assert.equal(refs.A.bytes,82);assert.equal(refs.B.bytes,178);
    assert.deepEqual(readdirSync(dir).sort(),['A.sealed','B.sealed','intent.json','proposal.json']);
    assert.throws(()=>service.commissionSealedRole(ref(join(dir,'proposal.json')),enc),/IMAGE_RELEASE_REF/);
    return;
  }
  assert.equal(mode,'cold-read');
  const {participant,refs}=inspectOriginal(plan);
  const a=new OriginalSourceCurrentV2KeyFile(refs.A);
  const b=new OriginalSourceCurrentV2KeyFile(refs.B);
  try{
    a.initialize();b.initialize();
    const cold=importPair(plan,dec,participant,a.raw,b.raw);
    try{
      assert.equal(cold.publicKey.pkA.toString('hex'),participant.pkA);
      assert.equal(cold.publicKey.pkB.toString('hex'),participant.pkB);
    }finally{assert.equal(destroyKey(cold.privateKey),true);}
    const wrong=await importAES(randomBytes(32),'decrypt');
    assert.throws(()=>importPair(plan,wrong,participant,a.raw,b.raw),/ROLE_CUSTODY_AUTH/);
    const corrupt=Buffer.from(b.raw);
    corrupt[23]^=1;
    assert.throws(()=>importPair(plan,dec,participant,a.raw,corrupt),/ROLE_CUSTODY_AUTH/);
    assert.throws(()=>importPair(plan,dec,participant,a.raw,a.raw),/ROLE_CUSTODY_FORMAT/);
    for(const change of [{role:'root'},{role:'current'},{operation:'2'.repeat(64)},{keyVersion:'2'},{owner:'0x'+'c'.repeat(40)}]){
      assert.throws(()=>importPair({...plan,...change},dec,{...participant,owner:change.owner??plan.owner},a.raw,b.raw),/ROLE_CUSTODY_AUTH/);
    }
    assert.throws(()=>importPair(plan,dec,{...participant,pkB:'d'.repeat(128)},a.raw,b.raw),/ROLE_CUSTODY_AUTH/);
    assert.throws(()=>service.bindSealedRole(ref(join(dir,'proposal.json')),dec),/IMAGE_RELEASE_REF/);
    assert.throws(()=>service.assertRoleCurrent(),/ROLE_CUSTODY_NOT_BOUND/);
    assert.throws(()=>service.openSealedRole(),/ROLE_CUSTODY_NOT_BOUND/);
    assert.throws(()=>sealFirstPair(plan,enc),/ROLE_CUSTODY_UNKNOWN_OR_EXISTS/);
  }finally{a.close();b.close();}
  const partial=join(dir,'partial');
  mkdirSync(partial,{mode:0o700});
  writeFileSync(join(partial,'intent.json'),Buffer.from('{}'),{flag:'wx',mode:0o600});
  assert.throws(()=>sealFirstPair(scope(partial),enc),/ROLE_CUSTODY_UNKNOWN_OR_EXISTS/);
  assert.throws(()=>inspectOriginal(scope(partial)),/ROLE_CUSTODY_BINDING/);
  assert.deepEqual(readdirSync(partial),['intent.json']);
  const loader=await load('src/original-auth-identity-source-current.js');
  assert.equal(await loader.loadOriginalAuthSourceIssuanceService(),null);
  assert.equal(await loader.loadOriginalAuthSourceCurrentService(),null);
  for(const role of ['profile','current','root'])
    assert.throws(()=>loader.requireSealedSourceSelection(role,plan.purpose),/AUTH_SEALED_SELECTION_MISSING/);
}
if(mode)await child();
else{
  const stamp=inventory(sdk);
  const report=JSON.parse(readFileSync(join(root,'UNADMITTED.json')));
  assert.equal(report.admitted,false);
  assert.equal(report.issued,false);
  assert.deepEqual(stamp,report.stamp);
  const isolated=mkdtempSync(join(resolve(root),'qa-'));
  const wrapping=randomBytes(32);
  try{
    for(const action of ['seal','cold-read']){
      const r=spawnSync(process.execPath,['--no-addons',fileURLToPath(import.meta.url),resolve(root),action,isolated],
        {input:wrapping,env:{},stdio:['pipe','ignore','inherit'],timeout:30000});
      assert.equal(r.status,0,action+' failed');
    }
  }finally{wrapping.fill(0);}
  assert.deepEqual(inventory(sdk),stamp);
  console.log(JSON.stringify({stamp,generatedEncrypted:true,coldImportBoth:true,matchedPublicKeys:true,
    unapprovedRefRejected:true,approvalIssued:false,authoritySelected:false,chainRegistration:false}));
}
