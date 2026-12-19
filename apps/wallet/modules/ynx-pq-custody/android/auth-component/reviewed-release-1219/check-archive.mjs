// Optional real, already built uncommissioned split archive. All byte
// perturbations are in memory, never on the release image or original files.
import assert from 'node:assert/strict';
import {compareArchive,members} from './archive.mjs';
import {read,sha} from './inputs.mjs';
import {verifyAuthArchive} from './verify.mjs';
const [archive,core,expected,receipt]=process.argv.slice(2);
assert.equal(process.argv.length,6);
const a=compareArchive(archive,expected,receipt);
assert.equal(a.meta.reviewedRows,0);
assert.throws(()=>compareArchive(archive,receipt,expected),/ARCHIVE_PIN/);
const body=read(archive,32*1024*1024);
assert.deepEqual(members(body),a.meta.objects);
const changed=Buffer.from(body);
changed[changed.length-2]^=1;
assert.notEqual(sha(changed),expected);
assert.notDeepEqual(members(changed),a.meta.objects);
assert.throws(()=>members(body.subarray(0,-1)),/TRUNCATED|PADDING/);
assert.throws(()=>members(Buffer.concat([body,Buffer.from('x')])),/UNEXPECTED_CONTENT/);
assert.throws(()=>members(Buffer.from('!<thin>\n')),/ARCHIVE_MAGIC/);
for(const variant of ['debug','release','custodyLab','deviceLab']){
  const input={archive,core,build:'60',variant};
  const result=verifyAuthArchive(input);
  assert.equal(result.archiveSHA256,expected);
  assert.equal(result.scope,'uncommissioned');
  assert.equal(result.reviewedRows,0);
  assert(!result.releaseQualified&&!result.deviceRegistration&&!result.authenticatedDispatch);
  assert.throws(()=>verifyAuthArchive({...input,signer:receipt,issuerAsset:archive}),/REVIEWED_ARCHIVE_REQUIRED/);
}
assert.throws(()=>verifyAuthArchive({archive,core,build:'60',variant:'legacy'}),/VARIANT/);
assert.throws(()=>verifyAuthArchive({archive,core:archive,build:'60',variant:'release'}),/CORE_RUNTIME/);
console.log('PASS 8 original arm64 objects, pinned receipt, empty rows only, no authority');
