// Optional build-time DATA intake. The Cocoa/Go product has no Node runtime.
// This never loads a .node, links it into Go, or qualifies the independent C25 role.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';

export const NATIVE_NODE_SOURCE_ROLES = Object.freeze({
  reusedCPPSourceCommit: '3c9ead1f8a5920fb2428553dfed4e6943f882968',
  reusedCPPSourceTree: 'fb0a18f131615e9cb1886ce1479f7b1fc1df879e',
  swiftBuilderCommit: 'c6af5521c96433f44b5fa91597fb30415a47c1d6',
  swiftBuilderTree: '06e98e613f2f677d13bfefc99079bd05e40f8f31',
});
const contractPin = {bytes: 7818, sha256: '3d5a83cca589d28c2437fca92dfbcc593b3a1fb99c39c444e3e201421e980321'};
// Fixed original SDK implementation and its only local DATA dependencies.
// A supplied handoff cannot choose executable JS or redefine expected sources.
const sdkPins = Object.freeze({
  'native49-c6-normal-component.mjs': {bytes: 7459, sha256: 'cf988e401217f627b3dc77adac9d08923570556e8a13a0aa891da4536e69260c'},
  'native49-c6-normal-component.data.json': {bytes: 1129813, sha256: 'd7b58737c31bb4493b7534040d754ea1919990ac9a9283e459be4b3395a526d3'},
  'native49-c6-plan.json': {bytes: 238520, sha256: '22064fcedaeb26e8a4a3247b72293381cee619044a6c29324eb31b368a81a719'},
});
const nativePrefix = 'apps/wallet-desktop/native/';
const names = Object.freeze([
  'NATIVE49_C6_NORMAL_RECORD.json', 'original-auth-identity.node',
  ...['LIBUV-LICENSE-docs.txt', 'LIBUV-LICENSE-extra.txt', 'LIBUV-LICENSE.txt', 'OPENSSL-AUTHORS.md',
    'OPENSSL-LICENSE.txt', 'libcrypto.3.dylib', 'libssl.3.dylib', 'libuv.1.dylib'].map(n => 'original-auth-runtime-libs/' + n),
].map(n => nativePrefix + n));
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const fail = reason => { throw Error('Native Node intake: ' + reason); };
const metadata = ({raw, ...pin}) => pin;

function capture(file, expected) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.normalize(file) !== file || /[\0\r\n]/u.test(file)) fail('absolute canonical file required');
  if (expected && (!Number.isSafeInteger(expected.bytes) || expected.bytes <= 0 || !/^[a-f0-9]{64}$/u.test(expected.sha256))) fail('invalid independent pin');
  let current = path.parse(file).root;
  for (const part of file.slice(current.length).split(path.sep)) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) fail('symlink input');
  }
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.uid !== process.getuid() || before.mode & 0o022 || before.size <= 0 || before.size > 16 << 20) fail('unsafe or oversized file');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd), raw = Buffer.alloc(before.size);
    for (let offset = 0; offset < raw.length;) {
      const count = fs.readSync(fd, raw, offset, raw.length - offset, offset);
      if (count === 0) fail('file truncated during capture');
      offset += count;
    }
    if (fs.readSync(fd, Buffer.alloc(1), 0, 1, raw.length) !== 0) fail('file grew during capture');
    const after = fs.fstatSync(fd), named = fs.lstatSync(file);
    const same = (a, b) => ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs', 'mode', 'uid'].every(k => a[k] === b[k]);
    if (!same(before, opened) || !same(opened, after) || !same(after, named)) fail('file changed during capture');
    const sha256 = hash(raw);
    if (expected && (raw.length !== expected.bytes || sha256 !== expected.sha256)) fail('pin mismatch');
    return {path: file, bytes: raw.length, sha256, mode: before.mode & 0o777, raw};
  } finally { fs.closeSync(fd); }
}

/** Handoff pin is selected by the build owner. Expected sources are a separate
 * fixed qualified contract, never values inferred from a received record.
 * The third argument exists for explicit independent source selection/testing;
 * this finite c6 intake accepts only the qualified tuple above.
 */
export async function nativeNodeInput(handoff, pin, sourceRoles = NATIVE_NODE_SOURCE_ROLES) {
  if (!handoff && !pin) return null;
  if (!handoff || !/^[a-f0-9]{64}$/u.test(pin ?? '')) fail('handoff and independent SHA256 required together');
  if (!isDeepStrictEqual(sourceRoles, NATIVE_NODE_SOURCE_ROLES)) fail('independent source tuple mismatch');
  const hpin = capture(handoff);
  if (hpin.sha256 !== pin) fail('handoff pin mismatch');
  const h = JSON.parse(hpin.raw);
  if (h.schema !== 'YNX_NATIVE49_C6_NORMAL_CONSUMER_HANDOFF/v1' ||
      ['RootAdmission', 'SourceAdmission', 'NativeAdmission', 'wholeAppReady'].some(k => h[k] !== false)) fail('Node-only qualified handoff required');
  const directory = path.dirname(handoff);
  const contract = capture(path.join(directory, 'SOURCE_CONTRACT.json'), contractPin);
  if (h.sourceContract?.bytes !== contract.bytes || h.sourceContract?.sha256 !== contract.sha256) fail('source contract mismatch');
  const c = JSON.parse(contract.raw);
  if (c.schema !== 'YNX_NATIVE49_C6_CONSUMER_INPUT/v1' || !isDeepStrictEqual(c.sourceRoles, sourceRoles) || c.wholeAppReady !== false) fail('qualified source contract required');
  const sdk = Object.entries(sdkPins).map(([name, expected]) => capture(path.join(directory, 'source/apps/wallet-desktop/scripts', name), expected));
  const expectedAssets = [{...c.record.source, path: c.record.destination, mode: '644'}, ...c.artifacts];
  if (expectedAssets.length !== names.length || !isDeepStrictEqual(expectedAssets.map(a => a.path).sort(), [...names].sort())) fail('closed component asset set required');
  const assets = expectedAssets.map(a => {
    const file = capture(path.join(directory, 'component-input', a.path), a);
    if (file.mode !== Number.parseInt(a.mode, 8)) fail('component mode mismatch');
    return {name: a.path, ...file};
  });
  // Import immutable, pinned source captures rather than racing a mutable path.
  // This is only the original byte verifier; the Native image stays a Buffer.
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-native-node-intake-'));
  let result;
  try {
    fs.chmodSync(temporary, 0o700);
    for (const file of sdk) fs.writeFileSync(path.join(temporary, path.basename(file.path)), file.raw, {flag: 'wx', mode: 0o400});
    const {native49C6NormalNodeComponent} = await import(pathToFileURL(path.join(temporary, 'native49-c6-normal-component.mjs')).href);
    const byName = new Map(assets.map(a => [a.name, a.raw]));
    result = native49C6NormalNodeComponent.verifyPackage({
      sourceRoles,
      readPackedAsset: name => { if (!byName.has(name)) fail('unknown component asset'); return byName.get(name); },
    });
  } finally {
    for (const name of Object.keys(sdkPins)) {
      const file = path.join(temporary, name);
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(temporary);
  }
  if (result?.nodeArtifactBytesVerified !== true || result.recordBytesVerified !== true ||
      ['RootAdmission', 'SourceAdmission', 'NativeAdmission', 'actualPeer', 'wholeAppReady', 'installed', 'businessVerified', 'NativeLoaded'].some(k => result[k] !== false)) fail('unexpected original verifier result');
  return {
    role: 'YNX-NETWORK-OPTIONAL-NATIVE-NODE-PREPACK/v1', nodeOnly: true,
    applicability: 'UNUSED_BY_COCOA_RUNTIME', unusedByCocoaRuntime: true,
    disposition: 'VERIFIED_INPUT_NOT_PACKAGED', packaged: false, runtimeLoaded: false,
    handoff: metadata(hpin), sourceContract: metadata(contract), sourceRoles: {...sourceRoles},
    verifierMethod: 'native49C6NormalNodeComponent.verifyPackage',
    verifierSourceInputs: sdk.map(metadata),
    componentInputs: assets.map(({name, ...file}) => ({name, ...metadata(file)})),
    verification: result,
    RootAdmission: false, SourceAdmission: false, NativeAdmission: false, wholeAppReady: false,
    independentC25RoleUnchanged: true,
  };
}
