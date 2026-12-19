import {execFileSync} from 'node:child_process';
import {lstatSync,mkdtempSync,readdirSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute,join,resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {check,read,digest,sha} from '../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/inputs.mjs';
import {verifyAuthArchive} from '../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/verify.mjs';
import {measurePackage} from '../android-approval/signed-package-1219/package.mjs';
import {compareImages} from '../android-approval/signed-package-1219/image.mjs';
import {compareLink} from '../android-approval/signed-package-1219/link.mjs';
import {linkInputs} from '../android-approval/signed-package-1219/release.mjs';
import {target,compareLine,compareAsset,compareCandidate,compareSignerReport,inWindow,issuerName,zeroRows,receiptDigest} from './review.mjs';

// Only the independent release owner can review and pin the public handoff
// for this build. No Gradle property, environment or applicant may select it.
// This decision is separate from the nonempty transaction release table.
const approvedEnrollment = null;
const assets=fileURLToPath(new URL('../../android/app/src/release/assets/',import.meta.url));
const claims={scope:'enrollment-only',installed:false,deviceRegistration:false,
  authenticatedDispatch:false,releaseQualified:false};

function reviewTarget(archive,core,build,signer){
  target(build,signer);
  check(isAbsolute(archive)&&isAbsolute(core),'ABSOLUTE_PATHS');
  check(approvedEnrollment,'NO_INDEPENDENT_ENROLLMENT_RELEASE');
  const {path,releaseSHA256,issuerAssetSHA256,from,until}=approvedEnrollment;
  const start=Date.now(),tick=performance.now();
  function load(){
    const line=read(path,512,true);
    check(sha(line)===digest(releaseSHA256),'RELEASE_PIN');
    const review={...compareLine(line,build,signer),issuerAssetSHA256,from,until};
    const asset=join(assets,issuerName);
    check(!lstatSync(join(assets,'ynx-approval-challenge.v1'),{throwIfNoEntry:false}),'LEGACY_ASSET');
    check(realpathSync(asset)===asset,'ISSUER_PATH');
    compareAsset(read(asset,256),review);
    const auth=verifyAuthArchive({variant:'release',archive,core,build});
    zeroRows(auth,build);
    inWindow(from,until,start,Date.now(),performance.now()-tick);
    return {review,auth};
  }
  const initial=load();
  return {...initial,recheck(){
    check(JSON.stringify(initial)===JSON.stringify(load()),'ENROLLMENT_INPUT_CHANGED');
  },original(){
    const value=read(path+'.package-'+build+'.sha256',65,true);
    check(value.length===65&&value[64]===10,'ORIGINAL_RECEIPT');
    return digest(value.subarray(0,64).toString('latin1'));
  }};
}

function onePackage(dir){
  check(isAbsolute(dir)&&realpathSync(dir)===dir,'RELEASE_LOCATION');
  const apks=readdirSync(dir).filter(name=>name.endsWith('.apk'));
  check(apks.length===1,'ONE_RELEASE_APK');
  return join(dir,apks[0]);
}

// The existing package reader already verifies the pinned apksigner, the
// v2/v3 signature and unique signer digest. Also reject a debug DN even when
// a locally regenerated debug cert differs from the known lab fingerprint.
function checkSubject(work,tools,signer){
  const jar=join(tools,'lib/apksigner.jar');
  check(sha(read(jar,32*1024*1024))==='3716d9311e55d2b0918a2fd9d54ba9e406c5f6abeea700b287f11259bc163dec','APKSIGNER_PIN');
  const java=process.env.JAVA_HOME?join(process.env.JAVA_HOME,'bin/java'):'java';
  const report=execFileSync(java,['-Xmx320m','-XX:+UseSerialGC','-XX:ActiveProcessorCount=1',
    '-Djava.io.tmpdir='+work,'-jar',jar,'verify','--print-certs',join(work,'wallet.apk')],
    {encoding:'utf8',cwd:work,stdio:['ignore','pipe','pipe'],env:{PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:work}});
  compareSignerReport(report,signer);
}

export function enrollmentRelease(args){
  const [mode,...params]=args;
  if(mode==='preflight'){
    check(params.length===4,'ARGUMENTS');
    const source=reviewTarget(...params);
    source.recheck();
    return {mode,...claims,review:source.review,auth:source.auth,signedPackageCompared:false};
  }
  check((mode==='inspect'||mode==='verify')&&params.length===8,'ARGUMENTS');
  const [dir,archive,core,ndk,tools,build,link,signer]=params;
  check([ndk,tools,link].every(isAbsolute),'ABSOLUTE_PATHS');
  const source=reviewTarget(archive,core,build,signer);
  const expected=mode==='verify'?source.original():null;
  const apk=onePackage(dir);
  const [map,tar,unstripped]=linkInputs(link);
  const work=mkdtempSync(join(tmpdir(),'ynx-enrollment-'));
  try{
    const {summary,image}=measurePackage({apk,archive,core,ndk,tools,build},work);
    compareCandidate(summary,source.review);
    check(JSON.stringify(summary.auth)===JSON.stringify(source.auth),'AUTH_INPUT_CHANGED');
    checkSubject(work,tools,signer);
    const before=read(unstripped,128*1024*1024);
    const loads=compareImages(before,image);
    const evidence=compareLink({map,tar,archive},summary,before);
    const record={format:'YNX-ANDROID-ENROLLMENT-COMPARISON/v1',...summary,review:source.review,
      linkID:link.split('/').at(-1),loads,link:evidence};
    const receiptSHA256=receiptDigest(record);
    check(sha(read(unstripped,128*1024*1024))===loads.unstrippedSHA256&&linkInputs(link)[2]===unstripped,'LINK_CHANGED');
    check(onePackage(dir)===apk&&sha(read(apk,256*1024*1024))===summary.apkSHA256&&
      sha(read(join(work,'wallet.apk'),256*1024*1024))===summary.apkSHA256,'APK_CHANGED');
    if(mode==='verify')check(expected===receiptSHA256&&source.original()===expected,'ENROLLMENT_RECEIPT_MISMATCH');
    source.recheck();
    return {mode,...claims,record,receiptSHA256,independentDigestCompared:mode==='verify',sameInvocationProven:false};
  }finally{rmSync(work,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{console.log(JSON.stringify(enrollmentRelease(process.argv.slice(2))))}
  catch(error){
    console.error('BLOCKED='+(/^[A-Z_0-9]+$/.test(error.message)?error.message:'ENROLLMENT_RELEASE_FAILED')+
      ' NO_REGISTRATION NO_DISPATCH');
    process.exitCode=1;
  }
}
