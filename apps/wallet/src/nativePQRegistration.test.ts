import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
const require=createRequire(import.meta.url),plugin=require('../plugins/withYnxPQCustody.js');
const read=(p:string)=>readFileSync(new URL(p,import.meta.url),'utf8');

test('normal Expo plugin registers Android settings/dependency/package and iOS pod mods',()=>{
  const config=plugin({name:'YNX Wallet',slug:'ynx-wallet'});
  for(const name of ['settingsGradle','appBuildGradle','mainApplication'])assert.equal(typeof config.mods.android[name],'function');
  assert.equal(typeof config.mods.ios.podfile,'function');
  assert(JSON.parse(read('../app.json')).expo.plugins.includes('./plugins/withYnxPQCustody'));
});

for(const [name,file] of [
  ['patchSettings','../android/settings.gradle'],
  ['patchDependency','../android/app/build.gradle'],
  ['patchMainApplication','../android/app/src/main/java/com/ynxweb4/wallet/MainApplication.kt'],
  ['patchPodfile','../ios/Podfile'],
] as const)test(`actual checked-in native host preserves idempotent ${name} and refuses changed registration`,()=>{
  const source=read(file),patch=plugin.patches[name];
  assert.equal(patch(source),source);
  const modified=source.replace(/YNX_PQ_NATIVE_([A-Z]+)_END/,'YNX_PQ_NATIVE_$1_UNRECOGNIZED');
  assert.throws(()=>patch(modified),/Unrecognized/);
});

test('ambiguous/missing generated application anchors fail instead of silently omitting registration',()=>{
  assert.throws(()=>plugin.patches.patchMainApplication('package test\nclass MainApplication {}'),/anchor/);
  assert.throws(()=>plugin.patches.patchPodfile('target A do\nend'),/anchor/);
  assert.throws(()=>plugin.patches.patchPodfile('use_expo_modules!\nuse_expo_modules!'),/ambiguous/);
});

test('both normal variants keep the strong module, offline build has separate identity and no internet permission',()=>{
  const gradle=read('../android/app/build.gradle');
  for(const variant of ['debug','release']){
    assert.throws(()=>plugin.patches.patchDependency(gradle.replace(variant+'Implementation project(\':ynx-pq-custody\')','')),/Unrecognized/);
    assert.throws(()=>plugin.patches.patchDependency(gradle.replace(variant+".java.srcDir 'src/withCustody/java'",'')),/Unrecognized/);
  }
  assert.match(read('../android/app/src/withCustody/java/com/ynxweb4/wallet/CustodyPackages.kt'),/packages.add\(com.ynx.wallet.pq.YNXPQCustodyPackage\(\)\)/);
  assert.match(read('../android/app/src/offline/java/com/ynxweb4/wallet/CustodyPackages.kt'),/check\(BuildConfig.APPLICATION_ID == "com.ynxweb4.wallet.offline" && BuildConfig.BUILD_TYPE == "offline"\)/);
  const manifest=read('../android/app/src/offline/AndroidManifest.xml');
  assert.match(manifest,/android.permission.INTERNET" tools:node="remove"/);
  assert.match(manifest,/android:allowBackup="false"/);
  assert.match(manifest,/intent-filter tools:node="removeAll"/);
});

test('the checked-in lab dependency remains exact and never enters a clean registration',()=>{
  const source=read('../android/app/build.gradle'),patch=plugin.patches.patchDependency;
  assert.equal(patch(source),source);
  assert.throws(()=>patch(source.replace("custodyLabImplementation project(':ynx-pq-custody')","custodyLabImplementation project(':unexpected')")),/Unrecognized/);
  assert.doesNotMatch(patch(''),/custodyLabImplementation/);
});
