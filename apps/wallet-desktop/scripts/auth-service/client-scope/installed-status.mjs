// Only for the pinned, unconfigured service6 build. Observe the real
// factories and the local QA bundle separately. No bundle code is loaded.
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {lstatSync,realpathSync} from 'node:fs';
import {verifiedStage,file,sha,check} from '../commissioning/stage.mjs';
import {parseSelection} from '../client-record/install.mjs';
import {verifyInstalledDevNative} from '../../install-dev-native-component.mjs';
import {verifyInstalledAuthClosure} from '../../install-wallet-auth-closure.mjs';

function presence(path,kind){
  try{
    const row=lstatSync(path);
    return row[kind]()&&row.uid===0&&realpathSync(path)===path?'present-unverified':'unexpected';
  }catch(error){return error.code==='ENOENT'?'absent':'unknown';}
}
export async function installedStatus(stage,app){
  check(process.getuid()>0&&process.platform==='darwin'&&realpathSync(app)===app,'HOST_CONTEXT');
  const ctx=await verifiedStage(stage);
  const {parseProductSessionRegistry,productPlatformBinding}=await ctx.load('src/product-session-registry.js');
  const service=await ctx.load('src/original-auth-identity-source-current.js');
  const launcher=await ctx.load('scripts/original-device-v4-server-current-launcher.mjs');
  const bundle=join(app,'Contents/Resources');
  const sdk=join(bundle,'packages/wallet-auth'),desktop=join(bundle,'apps/wallet-desktop');
  function selected(){
    const leaf=join(app,'Contents/Info.plist');
    const pl=key=>execFileSync('/usr/bin/plutil',['-extract',key,'raw',leaf],{encoding:'utf8'}).trim();
    const bundleId=pl('CFBundleIdentifier'),build=pl('CFBundleVersion');
    check(bundleId==='com.ynxweb4.wallet.accountqa'&&/^\d+$/.test(build),'QA_APPLICATION');
    const native=verifyInstalledDevNative(join(desktop,'native'));
    const bytes=file(join(sdk,'product-session-registry.json'));
    const registry=parseProductSessionRegistry(JSON.parse(bytes));
    let product='metadata-only';
    try{productPlatformBinding(registry,'wallet','macos');}catch(e){
      check(e.code==='UNKNOWN_PRODUCT','QA_REGISTRY');product=e.code;
    }
    let image='selection-present-unverified';
    try{parseSelection(file(join(sdk,'src/original-auth-runtime-image-source-v1.js')),ctx);}
    catch(e){check(e.code==='AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED','QA_IMAGE');image=e.code;}
    return {bundleId,build,mainSHA256:sha(file(join(desktop,'src/main.mjs'))),sdk:verifyInstalledAuthClosure(sdk),
      native,registrySHA256:sha(bytes),product,image};
  }
  const before=selected();
  // verifiedStage refuses any later or enabled graph. A live deployment must
  // have its own lifecycle owner, never open its keys from diagnostics.
  const issuer=await service.loadOriginalAuthSourceIssuanceService();
  const current=await service.loadOriginalAuthSourceCurrentService();
  check(issuer===null&&current===null,'UNEXPECTED_SERVICE_SELECTION');
  const ref=await launcher.openOriginalDeviceV4ServerCurrentBeforeHost();
  try{
    const status=launcher.originalDeviceV4ServerCurrentStartupStatus(ref);
    check(!status.configured&&status.failure?.code==='PAIR_V4_SOURCE_NOT_CONFIGURED'&&
      !launcher.originalDeviceV4ServerCurrentHostOptions(ref).deviceCurrent,'UNEXPECTED_V4_SELECTION');
  }finally{await launcher.closeOriginalDeviceV4ServerCurrentAfterHost(ref);}
  const final=launcher.originalDeviceV4ServerCurrentStartupStatus(ref);
  check(final.closed&&!final.cleanupFailurePresent&&!final.unknown,'SERVICE_CLOSE_UNKNOWN');
  check(ctx.canonical(before)===ctx.canonical(selected()),'CLIENT_CHANGED');
  return {application:before,service:{sdk:ctx.inputs.stamp,issuerSelected:issuer!==null,currentSelected:current!==null,
    deviceReader:final.failure.code,closed:final.closed},
    local:{publisherHost:presence('/Library/Application Support/YNX Wallet QA/Publisher/host.json','isFile'),
      publisherDevice:presence('/private/var/run/ynx-wallet-publisher/ed25519.sock','isSocket'),
      androidOperator:presence('/opt/ynx/android-approval/v2','isDirectory')},
    admitted:false,transactionAuthorized:false};
}
if(import.meta.main){
  try{
    check(process.argv.length===4,'STATUS_USAGE');
    console.log(JSON.stringify(await installedStatus(...process.argv.slice(2)),null,2));
  }catch(e){
    console.error(JSON.stringify({code:/^[A-Z][A-Z0-9_]{1,80}$/.test(e?.code)?e.code:'STATUS_UNAVAILABLE',admitted:false}));
    process.exitCode=1;
  }
}
