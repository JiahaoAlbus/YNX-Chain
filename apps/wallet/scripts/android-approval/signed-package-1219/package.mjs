import {execFileSync} from 'node:child_process';
import {lstatSync,writeFileSync} from 'node:fs';
import {join,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyApprovalAssets,verifyImports} from '../../check-custody-runtime-apk.mjs';
import {check,read,sha,digest} from '../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/inputs.mjs';
import {verifyAuthArchive} from '../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/verify.mjs';
import {inspectArchive} from '../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/archive.mjs';

const runtime='libynx_artifact_release.so',custody='libynx_pq_custody.so';
const asset='ynx-approval-issuer-p256.v2';
const releaseAssets=fileURLToPath(new URL('../../../android/app/src/release/assets/',import.meta.url));
const exec=(file,args,work,maxBuffer=4*1024*1024)=>execFileSync(file,args,{
  maxBuffer,cwd:work,stdio:['ignore','pipe','pipe'],env:{PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:work}});
function signerInfo(file,tools,work){
  const jar=join(tools,'lib/apksigner.jar');
  check(sha(read(jar,32*1024*1024))==='3716d9311e55d2b0918a2fd9d54ba9e406c5f6abeea700b287f11259bc163dec','APKSIGNER_PIN');
  const java=process.env.JAVA_HOME?join(process.env.JAVA_HOME,'bin/java'):'java';
  const output=exec(java,['-Xmx320m','-XX:+UseSerialGC','-XX:ActiveProcessorCount=1','-Djava.io.tmpdir='+work,
    '-jar',jar,'verify','--verbose','--print-certs',file],work).toString();
  check(/^Number of signers: 1$/m.test(output)&&/^Verified using v[23] scheme \(APK Signature Scheme v[23]\): true$/m.test(output),'APK_SIGNATURE');
  const certs=[...output.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})$/gm)];
  check(certs.length===1,'SIGNER_COUNT');
  return digest(certs[0][1]);
}
function packageInfo(file,tools,build,work){
  const info=exec(join(tools,'aapt'),['dump','badging',file],work).toString();
  const pkg=info.match(/^package: name='com\.ynxweb4\.wallet' versionCode='([0-9]+)' versionName='([0-9]+\.[0-9]+\.[0-9]+-testnet-preview-(custody|custody-lab|device-lab))'/m);
  check(pkg&&pkg[1]===build&&!/^application-debuggable$/m.test(info)&&/^native-code: 'arm64-v8a'$/m.test(info),'APK_RELEASE_VARIANT');
  return {variant:({'custody-lab':'custodyLab','device-lab':'deviceLab',custody:'release'})[pkg[3]],build,versionName:pkg[2]};
}
export function measurePackage({apk,archive,core,ndk,tools,build},work){
  // Give all readers the same private byte snapshot, including apksigner.
  const bytes=read(apk,256*1024*1024),apkSHA256=sha(bytes);
  const file=join(work,'wallet.apk');
  writeFileSync(file,bytes,{flag:'wx',mode:0o600});
  const signer=signerInfo(file,tools,work);
  const app=packageInfo(file,tools,build,work);
  const entries=exec('/usr/bin/unzip',['-Z','-1',file],work).toString().trimEnd().split('\n');
  check(new Set(entries).size===entries.length&&entries.every(n=>n&&!/[\0\r]/.test(n)),'APK_DUPLICATE');
  const native=entries.filter(n=>n.endsWith('.so'));
  check(native.every(n=>/^lib\/arm64-v8a\/[A-Za-z0-9_+.@-]+\.so$/.test(n)),'APK_ABI');
  const lab=app.variant!=='release';
  const expected=[runtime,custody,...(lab?['libynx_lab_runtime.so']:[])].sort();
  check(native.map(n=>basename(n)).filter(n=>n.startsWith('libynx')).sort().join('/')===expected.join('/'),'APK_LIBRARY_SET');
  check(entries.some(n=>n.startsWith('assets/isolated-'))===lab,'APK_LAB_ASSETS');
  const extract=(name,limit)=>exec('/usr/bin/unzip',['-p',file,name],work,limit);
  const source=new Map();
  if(!lab)for(const name of [asset,'ynx-approval-challenge.v1']){
    const path=join(releaseAssets,name);
    if(lstatSync(path,{throwIfNoEntry:false}))source.set(name,read(path,256));
  }
  const enrollment=verifyApprovalAssets(app.variant,entries,source,n=>extract(n,256));
  const request={variant:app.variant,archive,core,build};
  if(inspectArchive(archive).meta.reviewedRows!==0){
    check(!lab&&enrollment.mode==='v2','REVIEWED_ISSUER_REQUIRED');
    Object.assign(request,{signer,issuerAsset:join(releaseAssets,asset)});
  }
  const auth=verifyAuthArchive(request);
  const coreSHA256=sha(read(core,128*1024*1024));
  check(sha(extract('lib/arm64-v8a/'+runtime,128*1024*1024))===coreSHA256,'PACKAGED_CORE');
  const image=extract('lib/arm64-v8a/'+custody,64*1024*1024);
  const path=join(work,custody);
  writeFileSync(path,image,{flag:'wx',mode:0o600});
  const host=process.platform==='darwin'?'darwin-x86_64':'linux-x86_64';
  const readelf=join(ndk,'toolchains/llvm/prebuilt',host,'bin/llvm-readelf');
  verifyImports(readelf,path);
  check(sha(read(file,256*1024*1024))===apkSHA256&&sha(read(apk,256*1024*1024))===apkSHA256,'APK_CHANGED');
  return {summary:{package:'com.ynxweb4.wallet',...app,apkSHA256,signer,enrollment,coreSHA256,
    custodySHA256:sha(image),auth},image,request};
}
