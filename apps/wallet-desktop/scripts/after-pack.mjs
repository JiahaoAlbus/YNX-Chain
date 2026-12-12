import { execFileSync } from "node:child_process";
import path from "node:path";
import {stageDesktopC6ApprovedHelper} from './desktop-native49-c6-helper.mjs';
import {createRequire} from "node:module";
import {desktopPackageNativeComponent,desktopPackageNativeOptions} from "./desktop-package-native-selection.mjs";
import { writeFile,readFile } from "node:fs/promises";
import { isNativeOnlyExcludedRuntime, desktopReleaseIdentity, relocateDesktopPackage as assembleCanonicalDesktopPackage, desktopAsarHeaderIntegrity } from "./release-provenance.mjs";
import { buildPublicWalletConnectConfig, WALLETCONNECT_PUBLIC_CONFIG_FILE } from "../src/walletconnect-public-config.mjs";
import {installPackagedPQVerifierAssets} from './packaged-proof-verifier.mjs';
import {originalPQVerifierReceipt} from '../src/wallet-pq-runtime-component.mjs';
import {stageOriginalR155HelperBundle} from './r155-native-component.mjs';
import {stageSDK13HelperBundle} from './sdk13-native-component.mjs';
import {preservePortableNestedSignatures} from './portable-runtime-pack.mjs';

export function updatedMacAsarIntegrity(existing, relocated) {
  if(!existing||typeof existing!=="object"||Array.isArray(existing)||existing["Resources/app.asar"]?.algorithm!=="SHA256"||relocated?.algorithm!=="SHA256"||!/^[a-f0-9]{64}$/.test(relocated.hash)) throw new Error("Expected normal Mac ASAR integrity metadata");
  return {...existing,"Resources/app.asar":{algorithm:"SHA256",hash:relocated.hash}};
}

export function verifyNativeOnlyArchive(asar,archive,developmentPreload){
  const entries=new Set(asar.listPackage(archive).map(name=>name.replace(/^\/+/,'')));
  for(const file of entries){
    if(isNativeOnlyExcludedRuntime('apps/wallet-desktop/'+file)||/(?:^|\/)node_modules\/(?:bitcoinjs-lib|tiny-secp256k1|tronweb|ecpair)\//.test(file))throw Error('NATIVE_ONLY_EXECUTION_FILE_PACKAGED');
  }
  for(const file of ['src/preload.cjs','src/features/cross-chain/cctp-action.mjs','src/features/cross-chain/cctp-flow.mjs','src/features/cross-chain/cctp-ui.mjs'])if(entries.has(file))throw Error('NATIVE_ONLY_EXECUTION_FILE_PACKAGED');
  for(const file of ['src/preload-native.cjs','src/features/cross-chain/cctp-history.mjs','src/features/cross-chain/cctp-original-json.mjs','src/features/cross-chain/cctp-readonly-journal.mjs','src/features/cross-chain/cctp-readonly-recovery.mjs','src/features/cross-chain/cctp-binding.mjs','src/features/cross-chain/cctp-record.mjs','src/features/cross-chain/cctp-wire.mjs','src/features/cross-chain/cctp-reader.mjs','src/private-file-observation.mjs','src/original-network-fields.mjs','src/original-journal-validation.mjs','src/legacy-records-ui.mjs','src/native-payment-recipient.mjs','src/native-receive-code.mjs','src/local-transfer-draft.mjs','src/native-receive-code-ui.mjs','src/native-recipient-camera-ui.mjs','src/native-recipient-scan-ui.mjs','src/native-payment-recipient-ui.mjs','src/evm-original-read.mjs'])if(!entries.has(file))throw Error('NATIVE_ONLY_RECOVERY_FILE_MISSING');
  const begin='  // BEGIN DEVELOPMENT CROSS-CHAIN API\n',end='  // END DEVELOPMENT CROSS-CHAIN API\n',start=developmentPreload.indexOf(begin),finish=developmentPreload.indexOf(end,start);
  if(start<0||finish<start||developmentPreload.indexOf(begin,start+1)!==-1||developmentPreload.indexOf(end,finish+1)!==-1)throw Error('NATIVE_ONLY_PRELOAD_MARKERS_INVALID');
  const expected=developmentPreload.slice(0,start)+developmentPreload.slice(finish+end.length),actual=asar.extractFile(archive,'src/preload-native.cjs').toString('utf8');
  if(actual!==expected||/wallet:(?:family|multichain)-/.test(actual)||/wallet:cross-chain-(?:quote|start|prepare|confirm|cancel|check|routes|preflight)['"]/.test(actual))throw Error('NATIVE_ONLY_PRELOAD_INVALID');
}

export function hardenMacInfoPlist(appOutDir, productFilename, version, minimumSystemVersion="13.0") {
  if(!["13.0","13.5"].includes(minimumSystemVersion))throw Error("Unselected macOS deployment target");
  const plist = path.join(appOutDir, `${productFilename}.app`, "Contents", "Info.plist");
  execFileSync("plutil", ["-replace", "CFBundleIdentifier", "-string", "com.ynxweb4.wallet.macos", plist]);
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("macOS package version is invalid");
  execFileSync("plutil", ["-replace", "CFBundleShortVersionString", "-string", version, plist]);
  execFileSync("plutil", ["-replace", "LSMinimumSystemVersion", "-string", minimumSystemVersion, plist]);
  execFileSync("plutil", [
    "-replace",
    "CFBundleURLTypes",
    "-json",
    JSON.stringify([{
      CFBundleURLName: "com.ynxweb4.wallet.authorization",
      CFBundleURLSchemes: ["ynxwallet"]
    }, {
      CFBundleURLName: "com.ynxweb4.wallet.invoice",
      CFBundleURLSchemes: ["ynxpay"]
    }]),
    plist
  ]);
  execFileSync("plutil", [
    "-replace",
    "NSAppTransportSecurity",
    "-json",
    JSON.stringify({ NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: false }),
    plist
  ]);
}

export default async function afterPack(context) {
  if(context.electronPlatformName==='darwin')preservePortableNestedSignatures(JSON.parse(await readFile(path.join(context.packager.projectDir,'native/original-auth-identity-build.json'),'utf8')),context.packager.platformSpecificBuildOptions);
  const resources = context.electronPlatformName === "darwin"
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources")
    : path.join(context.appOutDir, "resources");
  const asar=createRequire(path.join(context.packager.projectDir,"package.json"))("@electron/asar");
  verifyNativeOnlyArchive(asar,path.join(resources,'app.asar'),await readFile(path.join(context.packager.projectDir,'src/preload.cjs'),'utf8'));
  const packedMetadata=JSON.parse(asar.extractFile(path.join(resources,"app.asar"),"package.json"));
  const identity=desktopReleaseIdentity(context.packager.projectDir,context.packager.appInfo.version,desktopPackageNativeOptions(packedMetadata));
  await writeFile(path.join(resources, "ynx-wallet-build-identity.json"), JSON.stringify(identity, null, 2) + "\n");
  // Source-owned canonical path assembly runs before entrypoint evaluation.
  // Keep every JS byte unchanged, one SDK copy plus its package alias, and the
  // same sole native file moved to code/apps/wallet-desktop/native.
  assembleCanonicalDesktopPackage(resources, context.packager.projectDir);
  await writeFile(path.join(resources, WALLETCONNECT_PUBLIC_CONFIG_FILE), JSON.stringify(buildPublicWalletConnectConfig(), null, 2) + "\n");
  if (context.electronPlatformName !== "darwin") return;
  const sdk=JSON.parse(await readFile(path.resolve(context.packager.projectDir,'../../packages/wallet-auth/package.json'),'utf8'));
  // SDK46's frozen Native100/helper105 arm64 pair uses the same original
  // normal stager and exact Library destinations, never extraFiles/manual copy.
  if(desktopPackageNativeComponent(packedMetadata)!==null){
    if(context.arch!==3)throw Error('C6 helper component is arm64 only');
    stageDesktopC6ApprovedHelper({contents:path.join(context.appOutDir,`${context.packager.appInfo.productFilename}.app`,'Contents'),projectDir:context.packager.projectDir});
  }else if(['1.3.0-pq.3.32-auth.46','1.3.0-pq.3.32-auth.49'].includes(sdk.version)){
    if(context.arch!==3)throw Error('SDK46 paired component is arm64 only');
    stageSDK13HelperBundle({contents:path.join(context.appOutDir,`${context.packager.appInfo.productFilename}.app`,'Contents'),projectDir:context.packager.projectDir});
  }
  if(['1.3.0-pq.3.32-auth.5','1.3.0-pq.3.32-auth.6'].includes(sdk.version)){
    if(context.arch!==3)throw Error('Original R155 paired component is arm64 only');
    stageOriginalR155HelperBundle({contents:path.join(context.appOutDir,`${context.packager.appInfo.productFilename}.app`,'Contents'),projectDir:context.packager.projectDir});
  }
  if(['1.3.0-pq.3.32-auth.13','1.3.0-pq.3.32-auth.14','1.3.0-pq.3.32-auth.18','1.3.0-pq.3.32-auth.19','1.3.0-pq.3.32-auth.20','1.3.0-pq.3.32-auth.26','1.3.0-pq.3.32-auth.28','1.3.0-pq.3.32-auth.31','1.3.0-pq.3.32-auth.32','1.3.0-pq.3.32-auth.33','1.3.0-pq.3.32-auth.34','1.3.0-pq.3.32-auth.35','1.3.0-pq.3.32-auth.36','1.3.0-pq.3.32-auth.37','1.3.0-pq.3.32-auth.38','1.3.0-pq.3.32-auth.39','1.3.0-pq.3.32-auth.40','1.3.0-pq.3.32-auth.41','1.3.0-pq.3.32-auth.42'].includes(sdk.version))stageSDK13HelperBundle({contents:path.join(context.appOutDir,`${context.packager.appInfo.productFilename}.app`,'Contents'),projectDir:context.packager.projectDir});
  // builder-util Arch.arm64 is 3; other platform/architecture builds do not
  // inherit this arm64-only proof executable or falsely report it available.
  if(context.arch===3)await installPackagedPQVerifierAssets(resources,process.env.YNX_WALLET_PROOF_VERIFIER_RESOURCES_STAGE,originalPQVerifierReceipt);
  // electron-builder writes this header hash BEFORE afterPack. Refresh only
  // this archive's entry before signing; never disable the integrity fuse or
  // discard integrity entries for other archives.
  const plist=path.join(context.appOutDir,`${context.packager.appInfo.productFilename}.app`,"Contents","Info.plist");
  const existing=JSON.parse(execFileSync("plutil",["-extract","ElectronAsarIntegrity","json","-o","-",plist],{encoding:"utf8"}));
  const updated=updatedMacAsarIntegrity(existing,desktopAsarHeaderIntegrity(resources,context.packager.projectDir));
  execFileSync("plutil",["-replace","ElectronAsarIntegrity","-json",JSON.stringify(updated),plist]);
  hardenMacInfoPlist(context.appOutDir, context.packager.appInfo.productFilename, context.packager.appInfo.version,desktopPackageNativeComponent(packedMetadata)?desktopPackageNativeComponent(packedMetadata).selection.minimumMacOS:"13.0");
}
