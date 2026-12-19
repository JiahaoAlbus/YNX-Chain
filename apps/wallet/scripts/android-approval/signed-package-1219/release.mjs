// The APK certificate is read by apksigner. A caller-provided certificate
// expectation can constrain it, never grant a release decision.
import {join,basename,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {lstatSync,realpathSync,readdirSync} from 'node:fs';
import {checkPackage} from './check.mjs';
import {check,read,signedOriginalDigest} from '../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/inputs.mjs';

const records=fileURLToPath(new URL('../../../modules/ynx-pq-custody/android/build/custody-link/',import.meta.url));
export function linkInputs(directory) {
  const id=basename(directory);
  check(/^[0-9a-f]{24}$/.test(id)&&directory===join(records,id)&&realpathSync(directory)===directory,'LINK_LOCATION');
  for(const path of [resolve(records),directory]){
    const s=lstatSync(path);
    check(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077),'LINK_PERMISSIONS');
  }
  check(read(join(directory,'link.id'),25).equals(Buffer.from(id+'\n')),'LINK_ID');
  return ['custody.map','custody.tar','libynx_pq_custody.so'].map(name=>join(directory,name));
}

export function compareRelease(args){
  check(args.length===9,'ARGUMENTS');
  const [mode,apks,archive,core,ndk,tools,build,directory,signer]=args;
  check(['inspect','verify'].includes(mode)&&realpathSync(apks)===apks,'RELEASE_LOCATION');
  const input=readdirSync(apks).filter(s=>s.endsWith('.apk'));
  check(input.length===1,'ONE_RELEASE_APK');
  const argv=[join(apks,input[0]),archive,core,ndk,tools,build,...linkInputs(directory)];
  if(mode==='verify')argv.push(signedOriginalDigest(build,signer));
  const result=checkPackage(mode,[...argv,'--signer',signer]);
  const {record}=result;
  check(record.variant==='release'&&record.enrollment.mode==='v2'&&record.auth.scope==='reviewed-build-input-only'
    &&record.auth.reviewedRows>0&&record.build===build&&record.signer===signer,'EXPECTED_REVIEWED_RELEASE');
  if(mode==='verify') check(result.independentDigestCompared&&signedOriginalDigest(build,signer)===result.receiptSHA256,
    'SIGNED_PACKAGE_REVIEW_CHANGED');
  return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{console.log(JSON.stringify(compareRelease(process.argv.slice(2))))}
  catch(error){console.error('BLOCKED='+(/^[A-Z_0-9]+$/.test(error.message)?error.message:'RELEASE_COMPARISON_FAILED'));process.exitCode=1}
}
