// Check the assembled, signed test APK before installing it. No private lab
// data, Android device or running network is needed for these checks.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {directBinding,emulatorTLS} from "./prepare-direct-ledger.mjs";

const [path,config,digest,tools,previous,leafSha256]=process.argv.slice(2);
assert.ok(path && config && digest && tools,"Expected APK, config, independent SHA, Android build-tools and optionally the original 37 APK");
const apk=resolve(path), secure=!!leafSha256;
const bytes=readFileSync(config);
const binding=directBinding(bytes,digest);
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const extract=name=>execFileSync("unzip",["-p",apk,name],{maxBuffer:12*1024*1024});
const tool=(name,...args)=>execFileSync(join(tools,name),args,{encoding:"utf8"});
const cert=file=>tool("apksigner","verify","--print-certs",file).match(/^Signer #1 certificate SHA-256 digest: ([0-9a-f]{64})$/m)?.[1];
const signer=cert(apk);
assert.ok(signer);
if(previous){
  assert.match(tool("aapt","dump","badging",previous),secure?/^package: name='com.ynxweb4.wallet.observer' versionCode='38'/:/^package: name='com.ynxweb4.wallet.observer' versionCode='37'/);
  assert.equal(cert(previous),signer,"Update certificate mismatch");
}
tool("zipalign","-c","-P","16","4",apk);
const files=tool("aapt","list",apk).split("\n");
assert.deepEqual(files.filter(x=>/^lib\/[^/]+\/libynx/.test(x)).sort(),[
  "lib/arm64-v8a/libynx_artifact_release.so","lib/arm64-v8a/libynx_lab_runtime.so"
]);
const runtime=sha(extract("lib/arm64-v8a/libynx_artifact_release.so"));
assert.equal(runtime,binding.split("\n")[2]);
assert.equal(extract("assets/isolated-ledger.txt").toString(),binding);
const info=tool("aapt","dump","badging",apk);
if(secure){
  const spki=emulatorTLS(extract("assets/isolated-leaf.der"),leafSha256);
  assert.equal(extract("assets/isolated-leaf.sha256").toString(),spki);
  assert.ok(!files.some(f=>/\.(key|pem|pkcs8|p12)$/.test(f)));
}else assert.ok(!files.some(f=>f.startsWith("assets/isolated-leaf.")));
assert.match(info,secure?/^package: name='com.ynxweb4.wallet.observer' versionCode='39' versionName='1.0.33-testnet-preview-secure'/:/^package: name='com.ynxweb4.wallet.observer' versionCode='38' versionName='1.0.32-testnet-preview-direct'/);
assert.match(info,/native-code: 'arm64-v8a'$/m);
assert.match(info,/uses-permission: name='android.permission.INTERNET'/);
assert.doesNotMatch(info,/application-debuggable/);
const manifest=tool("aapt","dump","xmltree",apk,"AndroidManifest.xml");
const app=manifest.slice(manifest.indexOf("E: application "));
if(secure)assert.match(app,/android:usesCleartextTraffic\([^)]+\)=\(type 0x12\)0x0/);
assert.match(app,/android:allowBackup\([^)]+\)=\(type 0x12\)0x0/);
assert.match(app,/com.ynxweb4.wallet.ObserverLauncher/);
assert.doesNotMatch(app,/android.intent.action.VIEW|android.intent.category.BROWSABLE|android:scheme/);
console.log(JSON.stringify({apkSha256:sha(readFileSync(apk)),versionCode:secure?39:38,leafSha256,signer,runtime,configSha256:digest,upgradeCertificateChecked:!!previous,zipAlignmentKiB:16,installed:false,authorityVerified:false}));
