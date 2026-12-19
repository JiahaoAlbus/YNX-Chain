import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {compareReceipt} from './check.mjs';
import {compareImages} from './image.mjs';
import {compareRelease,linkInputs} from './release.mjs';
import {signedOriginalDigest} from '../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/inputs.mjs';

test('release accepts no ad-hoc path, extra APK or owner-supplied digest',()=>{
  assert.throws(()=>linkInputs('/tmp/'+'1'.repeat(24)),/LINK_LOCATION/);
  assert.throws(()=>linkInputs('/tmp/not-a-record'),/LINK_LOCATION/);
  assert.throws(()=>signedOriginalDigest('67','1'.repeat(64)),/NO_INDEPENDENT_AUTH_ROOT_RELEASE/);
  assert.throws(()=>compareRelease(['verify','local','x','y','n','t','67','in','s','digest']),/ARGUMENTS/);
  const scratch=mkdtempSync(fileURLToPath(new URL('./build-candidates-',import.meta.url)));
  try{
    const args=['inspect',scratch,'x','y','n','t','67','in','s'];
    assert.throws(()=>compareRelease(args),/ONE_RELEASE_APK/);
    for(const f of ['a.apk','b.apk'])writeFileSync(join(scratch,f),'');
    assert.throws(()=>compareRelease(args),/ONE_RELEASE_APK/);
  }finally{rmSync(scratch,{recursive:true,force:true})}
});
import {inspectMap,inspectReproduction} from './link.mjs';
import {sha} from '../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/inputs.mjs';

// Byte parser controls only. No archive, executable, signed record or identity.
function layout(){
  const b=Buffer.alloc(256);
  Buffer.from('7f454c46020101','hex').copy(b);
  b.writeUInt16LE(3,16);b.writeUInt16LE(183,18);
  b.writeBigUInt64LE(64n,32);b.writeUInt16LE(64,52);
  b.writeUInt16LE(56,54);b.writeUInt16LE(1,56);
  b.writeUInt32LE(1,64);b.writeUInt32LE(5,68);
  b.writeBigUInt64LE(192n,96);b.writeBigUInt64LE(192n,104);
  return b;
}
test('strip comparison preserves executable bytes and program headers',()=>{
  const original=layout(), stripped=Buffer.from(original);
  for(const offset of [40,60,62,226])stripped[offset]=1;
  assert.equal(compareImages(original,stripped).unstrippedSHA256,sha(original));
  for(const offset of [0,16,32,52,64,68,96,120,191]){
    const change=Buffer.from(stripped);change[offset]^=1;
    assert.throws(()=>compareImages(original,change));
  }
  assert.throws(()=>compareImages(original,stripped.subarray(0,191)));
});
const a='dir with spaces/libynx_auth_mobile.a',core='bin/libynx_artifact_release.so';
const names=['MobileQualifiedOriginal.o','MobileRegisteredCapture.o','AndroidSelectedOriginal.o','MobileRegisteredSlot.o'];
test('map checks archive path and executable range, permits genuine dead stripping',()=>{
  const head=' VMA LMA Size Align Out In Symbol\n';
  const text=head+names.slice(0,3).map(n=>' 80 80 10 4    /'+a+'('+n+'):(.text)\n').join('');
  const run=t=>inspectMap(t,a,names,layout());
  assert.deepEqual(run(text),{live:names.slice(0,3),noLiveText:names.slice(3)});
  for(const changed of [head,text.replace('80 80','ff 80'),text.replace(a,'other/'+a),text.replace('(.text)','(.debug_info)'),text.replace(names[0],'foreign.o')])
    assert.throws(()=>run(changed));
});
function entry(name,string,type='0'){
  const b=Buffer.from(string);
  const h=Buffer.alloc(512);
  h.write(name);h.write(b.length.toString(8).padStart(11,'0'),124);
  h.fill(32,148,156);h.write(type,156);h.write('ustar',257);
  h.write(h.reduce((x,y)=>x+y,0).toString(8).padStart(6,'0')+'\0 ',148);
  return Buffer.concat([h,b,Buffer.alloc((512-b.length%512)%512)]);
}
test('streaming input hashes, malformed archive and ambiguous extractions',()=>{
  const top=fileURLToPath(new URL('./build',import.meta.url));
  mkdirSync(top,{recursive:true,mode:0o700});
  const work=mkdtempSync(join(top,'test.'));
  const path=join(work,'custody.tar');
  const cmd=entry('custody/response.txt','-o libynx_pq_custody.so "'+a+'" '+core);
  const auth=entry('custody/'+a,'first label');
  const runtime=entry('custody/'+core,'second label');
  const end=Buffer.alloc(1024);
  const raw=Buffer.concat([cmd,auth,runtime,end]);
  function run(data){
    writeFileSync(path,data,{mode:0o600});
    return inspectReproduction(path,sha('first label'),sha('second label'));
  }
  try{
    assert.equal(run(raw).reproductionSHA256,sha(raw));
    const broken=Buffer.from(raw);broken[4]^=1;
    for(const bad of [broken,raw.subarray(0,-1),Buffer.concat([cmd,auth,end]),
      Buffer.concat([cmd,auth,runtime,auth,end]),Buffer.concat([cmd,entry('custody/'+a,'other'),runtime,end]),
      Buffer.concat([cmd,auth,runtime,entry('custody/../path','x'),end]),
      Buffer.concat([cmd,auth,runtime,entry('custody/link','x','2'),end])])
      assert.throws(()=>run(bad));
  }finally{rmSync(work,{recursive:true,force:true});}
});
test('QA package, absent issuer and empty cohorts can never count as approved',()=>{
  for(const variant of ['custodyLab','deviceLab','release']){
    const data={variant,enrollment:{mode:'unconfigured'},auth:{scope:'uncommissioned',reviewedRows:0}};
    assert.throws(()=>compareReceipt(data,sha(JSON.stringify(data)+'\n')),/ORDINARY_V2_REQUIRED/);
    if(variant==='release'){
      data.enrollment.mode='v2';
      assert.throws(()=>compareReceipt(data,sha(JSON.stringify(data)+'\n')),/REVIEWED_ARCHIVE_REQUIRED/);
    }
  }
});
