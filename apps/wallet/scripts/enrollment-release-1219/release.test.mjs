import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {read,sha} from '../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/inputs.mjs';
import {verifyAuthArchive} from '../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/verify.mjs';
import {measurePackage} from '../android-approval/signed-package-1219/package.mjs';
import {compareLine,compareAsset,compareCandidate,compareSignerReport,inWindow,
  target,zeroRows,receiptDigest} from './review.mjs';
import {linkInputs} from '../android-approval/signed-package-1219/release.mjs';
import {compareImages} from '../android-approval/signed-package-1219/image.mjs';
import {compareLink} from '../android-approval/signed-package-1219/link.mjs';
import {enrollmentRelease} from './release.mjs';

// Public format controls only, using the published point from
// original/release/test/CheckRelease.kt. No role, token, signing or enrollment.
const point='3059301306072a8648ce3d020106082a8648ce3d03010703420004'+
 '6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'+
 '4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5';
const bytes=Buffer.from('YNX2-ISSUER 3 '+point+'\n');
const pin=sha(Buffer.from(point,'hex'));
const build='100',signer='9a'.repeat(32),reviewer='22'.repeat(32);
const line='YNX2-RELEASE 3 '+build+' '+signer+' '+pin+' '+reviewer+' '+'1a'.repeat(32)+'\n';
const compare=s=>compareLine(Buffer.from(s),build,signer);
const review={...compare(line),issuerAssetSHA256:sha(bytes)};
const auth={variant:'release',scope:'uncommissioned',reviewedRows:0,deviceRegistration:false,
  authenticatedDispatch:false,releaseQualified:false,build};
const row={package:'com.ynxweb4.wallet',variant:'release',build,versionName:'1.0.100-testnet-preview-custody',
  signer,enrollment:{mode:'v2',minimum:3,sha256:sha(bytes),spkiSha256:pin},auth};

test('original public release input has one canonical issuer, distinct reviewer, build and signer',()=>{
  compareAsset(bytes,review);
  for(const bad of [line.trimEnd(),line+'\n',line.replace(' 3 ',' 1 '),line.replace('100 ','0100 '),
    line.replace(reviewer,pin),line.replace(signer,reviewer),line.replace('YNX2','YNX1')])
    assert.throws(()=>compare(bad));
  for(const bad of [Buffer.concat([bytes,Buffer.of(10)]),Buffer.from('YNX2-ISSUER 2 '+point+'\n'),
    Buffer.from('YNX2-ISSUER 3 '+point.slice(0,-2)+'00\n')])assert.throws(()=>compareAsset(bad,review));
  assert.throws(()=>compareAsset(bytes,{...review,issuer:reviewer}),/ISSUER_MISMATCH/);
  assert.throws(()=>compareAsset(bytes,{...review,issuerAssetSHA256:reviewer}),/ISSUER_MISMATCH/);
});
test('no old build, unknown signer, Android Debug subject or second signer',()=>{
  for(const value of ['0','69','70','71','72','73','74','75','76','77','78','79','072','074','076','078','080','2100000001'])assert.throws(()=>target(value,signer));
  target('80',signer);target('2100000000',signer);
  assert.throws(()=>target('80','0'.repeat(64)));
  const report='Signer #1 certificate DN: CN=PUBLIC\nSigner #1 certificate SHA-256 digest: '+signer+'\n';
  compareSignerReport(report,signer);
  assert.throws(()=>compareSignerReport(report.replace('PUBLIC','Android Debug'),signer),/DEBUG_SIGNER/);
  assert.throws(()=>compareSignerReport(report+report,signer),/SIGNER_SUBJECT/);
  assert.throws(()=>compareSignerReport(report,reviewer),/SIGNER_MISMATCH/);
});
test('deployment window is half-open and cannot be extended by clock reversal',()=>{
  inWindow('1','2',1000,1999,999);
  for(const times of [[999,1100,101],[1100,1050,1],[1000,2000,1],[1000,1400,1000]])
    assert.throws(()=>inWindow('1','2',...times),/DEPLOYMENT_WINDOW/);
});
test('no lab, fallback variant, approval rows, issuer substitution, downgrade or hardware claim',()=>{
  compareCandidate(row,review);
  for(const bad of [{variant:'deviceLab'},{variant:'custodyLab'},{variant:'debug'},{package:'other'},
     {build:'101'},{versionName:'1.0.60-testnet-preview-custody'},{signer:reviewer}])
    assert.throws(()=>compareCandidate({...row,...bad},review));
  for(const bad of [{scope:'reviewed-build-input-only'},{reviewedRows:1},{deviceRegistration:true},
     {releaseQualified:true},{authenticatedDispatch:true},{build:'101'},{variant:'debug'}])
    assert.throws(()=>compareCandidate({...row,auth:{...auth,...bad}},review),/ZERO_ROWS/);
  for(const bad of [{mode:'legacy'},{mode:'unconfigured'},{minimum:2},{spkiSha256:reviewer},{sha256:pin}])
    assert.throws(()=>compareCandidate({...row,enrollment:{...row.enrollment,...bad}},review),/PACKAGED_ISSUER/);
});
test('receipt binds the original link ID, image and input comparisons; transaction receipts never qualify',()=>{
  const record={format:'YNX-ANDROID-ENROLLMENT-COMPARISON/v1',...row,review,linkID:'a'.repeat(24),
    auth:{...auth,archiveSHA256:pin,receiptSHA256:pin},apkSHA256:pin,coreSHA256:pin,custodySHA256:pin,
    link:{mapSHA256:pin,reproductionSHA256:pin,commandSHA256:pin},loads:{unstrippedSHA256:pin,loadSHA256:pin}};
  const original=receiptDigest(record);
  for(const name of ['loads','link'])assert.throws(()=>receiptDigest({...record,[name]:null}),/LINK_EVIDENCE/);
  assert.throws(()=>receiptDigest({...record,format:'YNX-ANDROID-PACKAGE-COMPARISON/v1'}),/ENROLLMENT_RECORD/);
  for(const diff of [{linkID:'b'.repeat(24)},{apkSHA256:reviewer},{link:{...record.link,mapSHA256:reviewer}},
     {loads:{...record.loads,loadSHA256:reviewer}},{review:{...review,deployment:reviewer}}])
    assert.notEqual(receiptDigest({...record,...diff}),original);
});
test('command-line cannot select an authority, submit its own digest or qualify a lab build',()=>{
  assert.throws(()=>enrollmentRelease(['preflight','/a','/b',build,signer,'/pins']),/ARGUMENTS/);
  assert.throws(()=>enrollmentRelease(['verify','/apk','/a','/b','/ndk','/sdk',build,'/link',signer,pin]),/ARGUMENTS/);
  for(const code of ['68','74','75','76','77','78','79'])
    assert.throws(()=>enrollmentRelease(['preflight','/a','/b',code,signer]),/ENROLLMENT_BUILD/);
  assert.throws(()=>enrollmentRelease(['preflight','/a','/b',build,signer]),/NO_INDEPENDENT_ENROLLMENT_RELEASE/);
});

const args=process.argv.slice(2);
if(args.length){
  assert.ok([6,8].includes(args.length));
  const [archive,core,ndk,tools,apk68,apk69]=args;
  test('real archive reopens as zero rows only; original transaction gate still denies it',()=>{
    const input={variant:'release',archive,core,build};
    const result=verifyAuthArchive(input);
    zeroRows(result,build);
    assert.throws(()=>verifyAuthArchive({...input,signer,issuerAsset:'/not-supplied'}),/REVIEWED_ARCHIVE_REQUIRED/);
    console.log('ZERO_ROWS '+result.archiveSHA256+' '+result.receiptSHA256);
  });
  for(const [apk,code,expected] of [
    [apk68,'68','f1b085ef3ecd3e279aa4809c911f57f13837c86c92516fc603479b51ca154e89'],
    [apk69,'69','b0ebf1596cd2a8ee13ba8ccd3c2c704417dcc2c6abfdc56ae8aa4ab6eaafda42']
  ])test('real signed lab '+code+' cannot qualify for enrollment or supply a release signer',()=>{
    const work=mkdtempSync(join(tmpdir(),'enrollment-negative-'));
    try{
      const {summary,image}=measurePackage({apk,archive,core,ndk,tools,build:code},work);
      assert.equal(summary.apkSHA256,expected);
      assert.throws(()=>compareCandidate(summary,review),/ORDINARY_RELEASE_REQUIRED/);
      assert.throws(()=>target('80',summary.signer),/DEBUG_SIGNER/);
      if(args.length===8){
        const [map,tar,unstripped]=linkInputs(args[code==='68'?6:7]);
        const original=read(unstripped,128*1024*1024);
        const loads=compareImages(original,image);
        const link=compareLink({map,tar,archive},summary,original);
        assert.ok(link.live.includes('AndroidSelectedOriginal.o'));
        console.log('LAB_LINK_MEASURED '+code+' '+loads.loadSHA256+' '+link.reproductionSHA256);
      }
      console.log('LAB_REJECTED '+summary.variant+' '+summary.apkSHA256);
    }finally{rmSync(work,{recursive:true,force:true});}
  });
}
