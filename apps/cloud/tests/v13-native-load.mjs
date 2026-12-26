// Offline macOS integration probe. Run with the V13 Node executable in a
// fresh process. Never calls a native function or opens an authority store.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function read(path, pin) {
  assert.equal(realpathSync(path), path);
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.nlink === 1 && stat.size === pin.bytes, path);
  const bytes = readFileSync(path);
  assert.equal(sha(bytes), pin.sha256, path);
  return bytes;
}
function json(path, digest) {
  const bytes = readFileSync(path);
  assert.equal(sha(bytes), digest);
  return JSON.parse(bytes);
}

const [originals, app, observation, developer] = process.argv.slice(2);
assert(originals && app && observation && developer && process.argv.length === 6);
assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
assert.equal(sha(readFileSync(process.execPath)), '0f12fe7fbbaf1731081371967148b3de6e4bc585cabe23489599045e56954aea');
const source = json(resolve(originals), 'd9a1c185b5d83c3f1a14ca8c8c46e75c8e45b4386b7ce4207f612ad7e735bf8c');
const prefix = 'Contents/Resources/code/apps/developer/';
const packaged = json(resolve(observation), 'b77e4961d183688429a03742adb0cd11dd50cc4de805f52b9188a0a6ee1868a4');
const root = resolve(developer);
assert.equal(realpathSync(root), root);
assert.equal(packaged.originalsSHA256,source.originalsSHA256);
for (const k of ['sourceCommit','prefixSHA256','sourceOverlaySHA256','handoffSHA256'])
  assert.equal(packaged[k],source[k],k);
const inventory = json(join(resolve(originals),'../runtime-v1/COMPLETE_PREFIX_INVENTORY.json'),source.prefixSHA256);
assert.equal(inventory.files.length,packaged.prefixFiles);
assert.equal(inventory.sourceOverlaySHA256,source.sourceOverlaySHA256);
for (const file of inventory.files)
  read(join(root,'vendor/identity-admission',file.path),file);
for (const name of ['apps','apps/wallet-desktop','apps/wallet-desktop/native','apps/wallet-desktop/native/original-auth-runtime-libs'])
  mkdirSync(join(root,name),{mode:0o700});
for(const [i,row] of packaged.files.entries()) {
  const original = source.files[i];
  read(join(source.root, original.path), original);
  assert.equal(row.relativePath,prefix + original.path);
  const bytes = read(join(resolve(app), row.relativePath), row);
  writeFileSync(join(root, original.path), bytes, {flag:'wx',mode:0o600});
}
const paths = new Map();
function verify() {
  for (const [i, original] of source.files.entries()) {
    const file = join(root, original.path);
    const name = original.path.split('/').at(-1);
    const code = /\.(node|dylib)$/.test(name);
    const row = packaged.files[i];
    assert.equal(row.codeSignatureVerified, code);
    if (!code) assert.equal(row.sha256, original.sha256);
    read(file, row);
    if (code) execFileSync('/usr/bin/codesign', ['--verify', '--strict', file]);
    paths.set(name, file);
  }
  assert.equal(paths.size, 11);
}
verify();
const loader = join(root, 'desktop/identity-sdk-loader.mjs');
assert.equal(sha(readFileSync(loader)), '789fedf46c9d1bc4d92bc1e1a18222cdbccde425e3f71247d968fd79c247c45a');
const sdkPins = 'db8f4224c6022cca5f77f7bd745c314f7f46dad0644fa6b04b1df8e2c451fa3a';
json(join(root, 'identity-sdk-pins.json'), sdkPins);
const {loadBundledIdentitySDK} = await import(loader);
for (const [entry, method] of [
  ['original-ide-deployment-v2', 'acquireOriginalIDEDeploymentV2Signer'],
  ['original-ide-held-session-read', 'acquireOriginalIDEHeldSessionRead']
]) {
  const module = await loadBundledIdentitySDK(entry);
  assert.equal(typeof module[method], 'function', method);
}
const api = {
  'original-auth-identity.node': ['acquireOriginalIDEWalletIdentitySource', 'acquireOriginalIDEProtectedPublicationKeyCall'],
  'original-ide-deployment-v2.node': ['acquireOriginalIDEDeploymentV2','copyOriginalIDEDeploymentV2SourceInput',
    'copyOriginalIDEDeploymentV2RegisteredOriginals','assertOriginalIDEDeploymentV2Current',
    'retainOriginalIDEDeploymentV2SourceCurrent','captureOriginalIDEDeploymentV2ReleaseKey',
    'invokeOriginalIDEDeploymentV2E11','copyOriginalIDEDeploymentV2PublicPartial',
    'retireOriginalIDEDeploymentV2','joinOriginalIDEDeploymentV2','closeOriginalIDEDeploymentV2'],
  'original-source-current-dirfd.node': ['openV2','openV2Existing','ready','list','read','write','close']
};
const require = createRequire(import.meta.url);
const images = () => new Set(process.report.getReport().sharedObjects);
const before = images();
for (const [name, keys] of Object.entries(api)) {
  const addon = require(paths.get(name));
  for (const key of keys) assert.equal(typeof Object.getOwnPropertyDescriptor(addon,key)?.value, 'function', key);
}
const after = images();
const loaded = [...Object.keys(api), 'libuv.1.dylib'];
for (const name of loaded) {
  const path = paths.get(name);
  assert(!before.has(path) && after.has(path), name);
}
verify();
const heldCapture = typeof Object.getOwnPropertyDescriptor(
  require(paths.get('original-auth-identity.node')), 'acquireOriginalIDEHeldSessionReadCapture'
)?.value === 'function';
console.log(JSON.stringify({sourceCommit:source.sourceCommit, originalsSHA256:source.originalsSHA256,
  prefixSHA256:source.prefixSHA256, overlay:source.sourceOverlaySHA256, node:process.version, napi:process.versions.napi, packaged:true, sdkPins, sdkFactoryLoaded:true, heldCapture, files:paths.size, loaded,
  releaseApproved:false, signedApproval:false, registered:false, deployed:false}));
if (!heldCapture) process.exitCode = 2;
