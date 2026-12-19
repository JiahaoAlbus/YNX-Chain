import {basename,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {check,decimal,openReviewedBuild,read,reviewedOutput,sha,corePin} from './inputs.mjs';
import {inspectArchive} from './archive.mjs';

// Only already inspected empty Android arm64 split cohorts. Different output
// bytes need an independent reproducibility review, even with the same NDK.
const empty = [
  ['facc39296af3892cda1de23b472f4ef9d456b1025820ff6cda03b32b6dedbb7a',
   'd1d6e37623bbfd7d9cd165ba5d7ee1c27cfe6b3075298cab6cd7ac3e83e414bf'],
];

export function verifyAuthArchive({variant,archive,core,build,signer,issuerAsset}){
  check(['release','deviceLab','custodyLab','debug'].includes(variant),'VARIANT');
  decimal(String(build),2100000000n);
  check(basename(core)==='libynx_artifact_release.so'&&sha(read(core,128*1024*1024))===corePin,'CORE_RUNTIME');
  const {meta,receiptSHA256}=inspectArchive(archive);
  const summary={variant,build:String(build),archiveSHA256:meta.sha256,receiptSHA256,
    reviewedRows:meta.reviewedRows,deviceRegistration:false,authenticatedDispatch:false,releaseQualified:false};
  if(empty.some(([a,r])=>a===meta.sha256&&r===receiptSHA256)){
    check(meta.reviewedRows===0&&!meta.review,'ZERO_ROW_RECEIPT');
    // A caller requiring an approved cohort must not fall back to the
    // uncommissioned archive just because the application is signed.
    check(signer===undefined&&issuerAsset===undefined,'REVIEWED_ARCHIVE_REQUIRED');
    return Object.freeze({...summary,scope:'uncommissioned'});
  }
  check(variant==='release','LAB_OR_DEBUG_REQUIRES_ZERO_ROWS');
  const release=openReviewedBuild();
  release.checkTarget({variant,build,signer,issuerAsset});
  check(reviewedOutput&&meta.sha256===reviewedOutput.archiveSHA256&&
    receiptSHA256===reviewedOutput.receiptSHA256,'UNREVIEWED_ARCHIVE');
  check(meta.reviewedRows===release.comparison.reviewedRows&&
    JSON.stringify(meta.review)===JSON.stringify(release.comparison),'ROW_BINDING');
  release.recheck();
  return Object.freeze({...summary,scope:'reviewed-build-input-only',
    transactionRows:meta.review.transactionRows,queryRows:meta.review.queryRows});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    const args=process.argv.slice(2);
    check(args.length===4||args.length===6,'ARGUMENTS');
    const [variant,archive,core,build,signer,issuerAsset]=args;
    console.log(JSON.stringify(verifyAuthArchive({variant,archive,core,build,signer,issuerAsset})));
  }catch(error){
    console.error('BLOCKED='+(/^[A-Z_]+$/.test(error.message)?error.message:'INVALID_ARCHIVE_INPUT'));
    process.exitCode=1;
  }
}
