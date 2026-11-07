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
