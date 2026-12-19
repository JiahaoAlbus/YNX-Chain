// Public comparisons only. These functions never select an authorized source.
import {check,decimal,digest,sha} from '../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/inputs.mjs';
import {verifyApprovalAssets} from '../check-custody-runtime-apk.mjs';

export const issuerName='ynx-approval-issuer-p256.v2';
const knownDebug='d4e562610ecb4e304fa00ee07e7adae7da862ce108bda7bdfe933c28831f154e'; // Builds 68/69
export function target(build,signer){
  decimal(build,2100000000n);
  check(BigInt(build)>71n,'ENROLLMENT_BUILD');
  check(digest(signer)!==knownDebug,'DEBUG_SIGNER');
}

// Exactly the first public line reviewed by ReleaseHandoffKt asset. No
// applicant, device key, request, token or private credential is input here.
export function compareLine(bytes,build,signer){
  target(build,signer);
  const fields=bytes.toString('latin1').split(' ');
  check(fields.length===7&&fields[0]==='YNX2-RELEASE'&&
    ['2','3'].includes(fields[1])&&fields[6].endsWith('\n'),'RELEASE_LINE');
  const [,floor,version,certificate,issuer,reviewer,last]=fields;
  const deployment=digest(last.slice(0,-1));
  check(version===build&&certificate===signer,'RELEASE_TARGET');
  check(digest(issuer)!==digest(reviewer),'ROLE_COLLISION');
  return {build,signer,minimum:Number(floor),issuer,reviewer,deployment,releaseSHA256:sha(bytes)};
}

export function compareAsset(bytes,review){
  const asset=verifyApprovalAssets('release',['assets/'+issuerName],
    new Map([[issuerName,bytes]]),()=>bytes);
  check(asset.mode==='v2'&&asset.minimum===review.minimum&&asset.spkiSha256===review.issuer&&
    asset.sha256===digest(review.issuerAssetSHA256),'ISSUER_MISMATCH');
}

// An observed certificate, a non-debuggable manifest or a command-line
// fingerprint alone cannot authorize a release signer.
export function compareSignerReport(output,expected){
  const names=[...output.matchAll(/^Signer #\d+ certificate DN: (.+)$/gm)];
  check(names.length===1&&names[0][1].trim().length>0,'SIGNER_SUBJECT');
  check(!/android\s*debug/i.test(names[0][1]),'DEBUG_SIGNER');
  const hashes=[...output.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})$/gm)];
  check(hashes.length===1&&hashes[0][1]===digest(expected),'SIGNER_MISMATCH');
}

export function zeroRows(auth,build){
  check(auth.variant==='release'&&auth.build===build&&auth.scope==='uncommissioned'&&
    auth.reviewedRows===0&&auth.deviceRegistration===false&&auth.authenticatedDispatch===false&&
    auth.releaseQualified===false,'ENROLLMENT_ZERO_ROWS_REQUIRED');
}

export function compareCandidate(summary,review){
  const {build,signer,minimum,issuer,issuerAssetSHA256}=review;
  check(summary.package==='com.ynxweb4.wallet'&&summary.variant==='release','ORDINARY_RELEASE_REQUIRED');
  target(build,signer);
  check(summary.build===build&&summary.versionName==='1.0.'+build+'-testnet-preview-custody','VERSION_MISMATCH');
  check(summary.signer===signer,'SIGNER_MISMATCH');
  zeroRows(summary.auth,build);
  const {enrollment}=summary;
  check(enrollment.mode==='v2'&&enrollment.minimum===minimum&&enrollment.sha256===digest(issuerAssetSHA256)&&
    enrollment.spkiSha256===digest(issuer),'PACKAGED_ISSUER');
}

export function inWindow(from,until,start,now,elapsed){
  decimal(from,9999999999n);decimal(until,9999999999n);
  check(start>=Number(from)*1000&&now>=start&&elapsed>=0&&
    Math.max(now,start+elapsed)<Number(until)*1000,'DEPLOYMENT_WINDOW');
}

// This domain and the exact per-invocation link ID distinguish a staging
// comparison from a transaction receipt or another build of the same APK.
export function receiptDigest(record){
  check(record.format==='YNX-ANDROID-ENROLLMENT-COMPARISON/v1'&&
    /^[0-9a-f]{24}$/.test(record.linkID),'ENROLLMENT_RECORD');
  compareCandidate(record,record.review);
  check(record.link&&record.loads,'LINK_EVIDENCE_REQUIRED');
  for(const hash of [record.apkSHA256,record.custodySHA256,record.coreSHA256,record.link.mapSHA256,
    record.link.reproductionSHA256,record.link.commandSHA256,record.loads.unstrippedSHA256,
    record.loads.loadSHA256,record.auth.archiveSHA256,record.auth.receiptSHA256])digest(hash);
  return sha(Buffer.from(JSON.stringify(record)+'\n'));
}
