// Disposable PUBLIC SDK controls only. This script cannot operate a real issuer.
// Preserve the baseline and build graph. Check the release journal via the
// original Native module in distinct writer and reader processes.
import {cpSync,mkdirSync,writeFileSync,readFileSync,realpathSync,lstatSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join,dirname,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {file,sha,inventory,retainedDigest,verifiedWalletReview,walletReviewDigest} from '../commissioning/stage.mjs';
import {openReader} from './read.mjs';

const wallet=process.argv[2]==='--wallet-review';
const [stage,out]=process.argv.slice(wallet?3:2);
if(wallet)await verifiedWalletReview(stage);
assert.equal(resolve(out),out);assert.equal(realpathSync(dirname(out)),dirname(out));
assert.equal(lstatSync(dirname(out)).mode&0o777,0o700);
const sdk=join(stage,'packages/wallet-auth'),expected=wallet?walletReviewDigest:retainedDigest;
assert.equal(inventory(sdk).digest,expected);
openReader(stage);
mkdirSync(out,{mode:0o700});
const work=join(out,'packages/wallet-auth');
cpSync(sdk,work,{recursive:true,force:false,errorOnExist:true});
assert.equal(inventory(work).digest,expected);
const original=readFileSync(join(sdk,'test-r243-source-issuance.mjs'),'utf8');
assert.equal(sha(original),'618e718c8dae14478818c0b16fc097839e10c0fa42ce14873df60b15194a1cff');
// Keep the mismatched original as a negative control. The catalog requires
// originalHash to be 0x + nativeWireHash. No verifier change.
const corrected=original.replace("originalHash:'01'.repeat(32),nativeWireHash:'02'.repeat(32)",
  "originalHash:'0x'+'02'.repeat(32),nativeWireHash:'02'.repeat(32)");
assert.notEqual(corrected,original);
const fixed=join(work,'public-r243-corrected.mjs');
writeFileSync(fixed,corrected,{flag:'wx',mode:0o600});
function run(args,expectedCode){
  const r=spawnSync(process.execPath,args,{env:{PATH:'/usr/bin:/bin'},cwd:work,timeout:60000,encoding:'utf8'});
  if(r.status!==expectedCode){
    console.error(r.stderr.slice(-500),r.stdout.split('\n').filter(x=>/Error|✖/.test(x)).slice(0,5));
    throw Error('CONTROL_PROCESS_FAILED');
  }
  return r.stdout;
}
const negative=run(['--test','--test-name-pattern=R243 real profile','test-r243-source-issuance.mjs'],1);
assert.match(negative,/AUTH_SOURCE_V2_PQ_CATALOG_SCOPE/);
console.log('Preserved stale catalog input refused');
console.log(run(['--test',fixed,'test-r248-normal-source-issuance.mjs'],0).split('\n').filter(s=>s.includes('ℹ')).join('\n'));
const r248=file(join(sdk,'test-r248-normal-source-issuance.mjs')).toString();
assert.equal(sha(r248),'021f6db330e51c060f37b8cb35dea68b7d46a73dc10aee7d0d936f7be72f15d0');
const source=r248.slice(0,r248.indexOf("test('R248 normal RECEIVE enrollment"));
for(const phase of ['entered','terminal']){
  const leaf='isolated-'+phase;
  const script=join(work,leaf+'.mjs');
  const extension=`
import {openReader as testReader} from ${JSON.stringify(new URL('./read.mjs',import.meta.url).href)};
import {writeFileSync as savePublic} from 'node:fs';
const testNative=testReader(${JSON.stringify(stage)});
const runIssuer=normalIssuer('enrollment');
runIssuer.plan.journalPath=${JSON.stringify(join(out,leaf))};
await runIssuer.open();
await runIssuer.kernel.issueSelected();
throw Error('EXPECTED_TERMINATION');
`;
  const start=source.indexOf(' const io=',source.indexOf('function normalIssuer(role)'));
  const end=source.indexOf(' f.plan=plan',start);
  assert.ok(start>0&&end>start);
  const control=`
 const io={openV2:testNative.openV2,list:testNative.list,read:testNative.read,ready:testNative.ready,close:testNative.close,write(token,name,raw){
   testNative.write(token,name,raw);
   if(name.endsWith('.${phase}')){
     const info={marker:name.slice(0,64),signs:f.signs,sha256:JSON.parse(raw).originalSHA256??null};
     savePublic(${JSON.stringify(join(out,leaf+'.json'))},JSON.stringify(info),{flag:'wx',mode:0o600});
     process.exit(73);
   }
 }};
`;
  writeFileSync(script,source.slice(0,start)+control+source.slice(end)+extension,{flag:'wx',mode:0o600});
  run([script],73);
  const info=JSON.parse(file(join(out,leaf+'.json')));
  assert.equal(info.signs,phase==='terminal'?1:0);
  const dir=join(out,leaf);
  const before=inventory(dir);
  const args=[join(import.meta.dirname,'read.mjs'),stage,dir,info.marker];
  const cold=JSON.parse(run(args,phase==='terminal'?0:2));
  assert.equal(cold.admitted,false);assert.equal(cold.maySign,false);
  if(phase==='terminal'){
    assert.equal(cold.state,'RETAINED_DATA');assert.equal(sha(cold.original),info.sha256);
    assert.equal(cold.marker,info.marker);
  }else assert.equal(cold.state,'UNKNOWN');
  const other=[...args.slice(0,-1),sha(info.marker)];
  assert.equal(JSON.parse(run(other,2)).state,'UNKNOWN');
  assert.deepEqual(inventory(dir),before);
  console.log('PUBLIC crash after',phase,cold.state,'original digest',info.sha256,'different operation refused, journal unchanged');
}
assert.equal(inventory(sdk).digest,expected);
