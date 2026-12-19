import {mkdtempSync,mkdirSync,rmSync,lstatSync} from 'node:fs';
import {join,resolve,isAbsolute} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {verifyAuthArchive} from '../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/verify.mjs';
import {check,read,sha,digest} from '../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/inputs.mjs';
import {measurePackage} from './package.mjs';
import {compareImages} from './image.mjs';
import {compareLink} from './link.mjs';

export function compareReceipt(record,expected){
  check(record.variant==='release'&&record.enrollment.mode==='v2','ORDINARY_V2_REQUIRED');
  check(record.auth.scope==='reviewed-build-input-only'&&record.auth.reviewedRows>0,'REVIEWED_ARCHIVE_REQUIRED');
  check(record.link&&record.loads,'LINK_EVIDENCE_REQUIRED');
  check(receiptDigest(record)===digest(expected),'RELEASE_RECEIPT_MISMATCH');
}
function receiptDigest(record){return sha(Buffer.from(JSON.stringify(record)+'\n'));}

export function checkPackage(mode,args){
  let expectedSigner;
  if(args.at(-2)==='--signer'){
    expectedSigner=digest(args.at(-1));
    args=args.slice(0,-2);
  }
  check(['inspect','verify'].includes(mode)&&
    (mode==='inspect'?[6,7,9].includes(args.length):args.length===10),'ARGUMENTS');
  const [apk,archive,core,ndk,tools,build]=args;
  const [map,tar,unstripped]=args.length===7?[null,null,args[6]]:args.slice(6,9);
  const paths=[apk,archive,core,ndk,tools,map,tar,unstripped].filter(v=>v!=null);
  check(paths.every(p=>isAbsolute(p)),'ABSOLUTE_PATHS');
  const top=fileURLToPath(new URL('./build',import.meta.url));
  mkdirSync(top,{recursive:true,mode:0o700});
  check(lstatSync(top).isDirectory(),'WORKSPACE');
  const work=mkdtempSync(join(top,'measure.'));
  try{
    const {summary,image,request}=measurePackage({apk,archive,core,ndk,tools,build},work);
    if(expectedSigner)check(summary.signer===expectedSigner,'SIGNER_MISMATCH');
    const before=unstripped?read(unstripped,128*1024*1024):null;
    const loads=before?compareImages(before,image):null;
    const link=map?compareLink({map,tar,archive},summary,before):null;
    const record={format:'YNX-ANDROID-PACKAGE-COMPARISON/v1',...summary,loads,link};
    check(JSON.stringify(verifyAuthArchive(request))===JSON.stringify(record.auth),'AUTH_INPUT_CHANGED');
    check(sha(read(apk,256*1024*1024))===record.apkSHA256,'PACKAGE_CHANGED');
    if(mode==='verify')compareReceipt(record,args[9]);
    return {record,receiptSHA256:receiptDigest(record),signerCompared:!!expectedSigner,independentDigestCompared:mode==='verify',
      linkObservation:link?'matched-inputs-and-loads':'missing',sameInvocationProven:false,installed:false,
      deviceApprovalVerified:false,releaseQualified:false};
  }finally{rmSync(work,{recursive:true,force:true});}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    console.log(JSON.stringify(checkPackage(process.argv[2],process.argv.slice(3))));
  }catch(e){
    console.error('BLOCKED='+(/^[A-Z0-9_]+$/.test(e.message)?e.message:'PACKAGE_INPUT_OR_SIGNATURE')+
      ' NO_INSTALLATION NO_AUTHORITY');
    process.exitCode=1;
  }
}
