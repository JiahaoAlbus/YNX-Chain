// Reproduce the unprojected SDK prefix in an empty, offline test directory.
// No changes to operator plans or the installed Developer application.
import {strict as assert} from 'node:assert';
import {readFileSync, writeFileSync, mkdirSync, realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const [inventory, ide, output] = process.argv.slice(2);
const root = resolve(output);
const checked = (file, expected) => {
  const bytes = readFileSync(file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, file);
  return bytes;
};
const plan = JSON.parse(checked(inventory, 'af71d89fa5efd35095b2aaabe3a08eb8d73beed0152e5a30fdd4eca0eb42efeb'));
assert.equal(plan.sourceCommit,'8edbfc57e2beb91b58360ae781d5c39ef1d56950');
assert.equal(plan.files.length,10048);
assert.equal(plan.sourceOverlaySHA256,'d2ff25b782360a8b3c0bba95c65c2dad8b97181cb88a7faafdb5f7447f63c4a3');
mkdirSync(root,{mode:0o700});
assert.equal(realpathSync(root),root);
mkdirSync(join(root,'desktop'));
mkdirSync(join(root,'scripts'));
for (const [name,pin] of Object.entries({
  'desktop/identity-sdk-loader.mjs':'789fedf46c9d1bc4d92bc1e1a18222cdbccde425e3f71247d968fd79c247c45a',
  'scripts/package-identity-admission-sdk-prefix.mjs':'978cc0ce6dbb2a0a79b59a850a9db7c79e81ac4acea3fbaf011f9fd473a9287e',
  'scripts/normal-native-runtime.mjs':'a299eaa0d19e49f9fa06b0e5f1e9c0f6c3b869b451f36abfc9b5be878acd235a'
})) writeFileSync(join(root,name),checked(join(ide,name),pin),{flag:'wx'});
const {copyPinnedSDKPrefix} = await import(pathToFileURL(join(root,'scripts/package-identity-admission-sdk-prefix.mjs')));
const result = await copyPinnedSDKPrefix({...plan,destination:join(root,'vendor/identity-admission')});
console.log(JSON.stringify({...result, sourceOverlaySHA256:plan.sourceOverlaySHA256}));
const {inspectBundledIdentitySDK} = await import(pathToFileURL(join(root,'desktop/identity-sdk-loader.mjs')));
console.log(JSON.stringify(await inspectBundledIdentitySDK()));
