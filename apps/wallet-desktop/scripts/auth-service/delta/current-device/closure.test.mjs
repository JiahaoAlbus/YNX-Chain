import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dirname,join} from 'node:path';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {currentDeviceFiles,installWalletCurrentAuthClosure,exportWalletCurrentDelta,verifyWalletCurrentAuthClosure} from './closure.mjs';
import {verifyWalletClientAuthClosure} from '../../../install-wallet-auth-closure.mjs';
const auth=process.env.YNX_AUTH6_SDK;
const build10=process.env.YNX_BUILD10_SDK;
const review=join(process.env.YNX_WALLET_REVIEW_STAGE,'packages/wallet-auth');
const dir=mkdtempSync('/private/tmp/ynx-v4-graph-');
const next=join(dir,'next');
const manifest='native/original-ide-auth-runtime-manifest.json';
const original=verifyWalletClientAuthClosure(build10);
const target='443c28b8f7812408b98d2a14ac4cf8a2b96f04d243d51af0d5e9bb44e9cec177';
test('exact Build10 and Auth6 delta only, no registry replacement or admission',()=>{
  assert.equal(original.files,822);
  const result=exportWalletCurrentDelta(auth,review,join(dir,'review'));
  assert.equal(result.from,original.manifestSHA256);
  assert.equal(result.to,target);
  assert.deepEqual(Object.keys(result.delta),currentDeviceFiles);
  assert.equal(result.admitted,false);
  assert.equal(result.installed,false);
  assert.throws(()=>exportWalletCurrentDelta(auth,review,join(dir,'review')),{code:'EEXIST'});
});
test('project the existing product staging and verify all leaves, refusal on absent inputs and reuse',()=>{
  mkdirSync(join(next,'native'),{recursive:true});
  mkdirSync(join(next,'src'));
  assert.throws(()=>installWalletCurrentAuthClosure(auth,next,review),{code:'DEVICE_GRAPH_INCOMPLETE'});
  assert.equal(existsSync(join(next,manifest)),false);
  for(const {path} of JSON.parse(readFileSync(join(build10,manifest))).files){
    if(currentDeviceFiles.includes(path)||path==='product-session-registry.json')continue;
    mkdirSync(dirname(join(next,path)),{recursive:true});
    copyFileSync(join(build10,path),join(next,path));
  }
  const result=installWalletCurrentAuthClosure(auth,next,review);
  assert.deepEqual(result,{files:823,manifestSHA256:target,admitted:false,added:5});
  assert.deepEqual(verifyWalletCurrentAuthClosure(next),{files:823,manifestSHA256:target,admitted:false});
  assert.throws(()=>installWalletCurrentAuthClosure(auth,next,review),{code:'DEVICE_FRESH_STAGING_REQUIRED'});
  // The only file mutated here is our disposable test copy.
  writeFileSync(join(next,currentDeviceFiles[3]),Buffer.alloc(3085));
  assert.throws(()=>verifyWalletCurrentAuthClosure(next),{code:'DEVICE_GRAPH_DIGEST'});
  assert.deepEqual(verifyWalletClientAuthClosure(build10),original);
});
