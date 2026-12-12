// Static diagnostic only. No addon, build script, SDK or receipt command is loaded.
// Usage: node scripts/check-native-registration-inputs.mjs <full-source-root> [--desktop-overlay]
// The overlay replaces only the three edited Wallet sources. A mismatch is never a new pin.
import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const wallet = 'apps/wallet-desktop/native/';
const sdk = 'packages/wallet-auth/native/';
const node = wallet + 'original-auth-identity-node.mm';
const v5 = wallet + 'original-product-device-v5-source-stage.inc.mm';
const finalization = wallet + 'original-device-registered-finalization-source.inc.mm';
const overlayFiles = new Set([node, v5, finalization]);

function text(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 1048576 || realpathSync(file) !== file) throw Error('Not a regular local build input: ' + file);
  return readFileSync(file, 'utf8');
}
function names(source, pattern, length) {
  const value = source.match(pattern)?.[1];
  if (!value || !/^'[A-Za-z0-9]+'(?:,'[A-Za-z0-9]+')*$/.test(value)) throw Error('Unrecognized export contract');
  const list = value.replaceAll("'", '').split(',');
  if (new Set(list).size !== length || list.length !== length) throw Error('Changed export inventory');
  return list;
}

// Read literal requirements as text. The original readback script would load an image.
function requiredGroups() {
  const script = name => text(join(desktop, 'scripts', name));
  const common = script('original-auth-common-image-readback.cjs');
  const http = names(script('wallet-http-v5-native-component.mjs'), /HTTP_V5_REQUIRED_NAPI_EXPORTS=Object.freeze\(\[([^\]]+)\]/, 14);
  const pq = names(common, /const pq=\[([^\]]+)\]/, 10);
  const namespace = names(common, /const namespace=\[([^\]]+)\]/, 6);
  const pay = names(common, /\.\.\.namespace,\.\.\.pq,([^\]]+)\]/, 2);
  const host = names(script('qa-package-preflight.mjs'), /,host=\[([^\]]+)\]/, 9);
  const groups = [
    [wallet + 'original-pq-transaction-binding.inc.mm', 'RegisterOriginalPQTransaction', pq],
    [sdk + 'pay_native_namespace_bootstrap.cpp', 'RegisterOriginalWalletMainNamespaceV1', namespace],
    [sdk + 'pay_native_stage.cpp', 'RegisterOriginalWalletPaySource', pay],
    [wallet + 'original-pq-host-catalog-source-owner.inc.mm', 'RegisterOriginalPQHostCatalogSource', host],
    [v5, 'RegisterOriginalProductDeviceV5SourceStage', ['acquireOriginalProductSessionHTTPProofV5Source']],
    [finalization, 'RegisterOriginalProductDeviceV4RegisteredFinalizationSourceStage', ['acquireOriginalProductSessionDeviceV4RegisteredFinalizationSource']]
  ];
  const union = new Set(groups.flatMap(([, , required]) => required));
  if (union.size !== 29 || !http.every(n => union.has(n)) || !host.every(n => http.includes(n))) throw Error('Unmapped HTTP or common-image export');
  return groups;
}

function identity(source) {
  return { bytes: Buffer.byteLength(source), sha256: createHash('sha256').update(source).digest('hex') };
}
const count = (s, literal) => s.split(literal).length - 1;
export function inspectRegistrationSources(readSource) {
  const entry = readSource(node);
  const inputs = [{ path: node, ...identity(entry) }];
  const groups = requiredGroups().map(([path, register, required]) => {
    const producer = readSource(path);
    inputs.push({ path, ...identity(producer) });
    const included = !path.startsWith(wallet) || count(entry, '#include "' + path.slice(wallet.length) + '"') === 1;
    const connected = included && count(entry, register + '(env,exports)') === 1 &&
      count(producer, register + '(napi_env') === 1 && producer.includes('napi_define_properties(');
    const missing = required.filter(n => !connected || count(producer, '{"' + n + '",') !== 1);
    return { register, required, missing };
  });
  return { inputs, groups, missing: groups.flatMap(g => g.missing) };
}

export function compareRole({inputs}, rows, commands, key) {
  const missing = [], different = [];
  for (const input of inputs) {
    const pins = rows.filter(r => r[key] === input.path);
    if (pins.length !== 1) missing.push(input.path);
    else if (pins[0].bytes !== input.bytes || pins[0].sha256 !== input.sha256) different.push(input.path);
  }
  const entries = commands.filter(c => c.argv.some(x => x.endsWith('/' + node)));
  const macros = ['YNX_ORIGINAL_PRODUCT_DEVICE_V4_SOURCE_STAGE', 'YNX_ORIGINAL_PRODUCT_DEVICE_V4_REGISTERED_FINALIZATION_STAGE',
    'YNX_ORIGINAL_PRODUCT_DEVICE_V5_SOURCE_STAGE', 'YNX_ORIGINAL_WALLET_NATIVE_PQ_CUSTODY'];
  const missingFlags = macros.filter(name => entries.length !== 1 || !entries[0].argv.some(x => x === '-D' + name || x === '-D' + name + '=1'));
  return { missing, different, missingFlags };
}

export function inspectNativeRegistrationInputs(fullRoot, overlay = false) {
  const root = realpathSync(fullRoot);
  const source = inspectRegistrationSources(path => text(overlay && overlayFiles.has(path)
    ? join(desktop, 'native', path.slice(wallet.length)) : join(root, path)));
  const receipt = JSON.parse(text(join(root, wallet + 'original-auth-identity-build.json')));
  const http = JSON.parse(text(join(desktop, 'native/http-v5-normal-build-inputs.json')));
  return {
    mode: overlay ? 'three-desktop-source-overlay' : 'original-source',
    ...source, historicalBuild: compareRole(source, receipt.inputFiles, receipt.commands, 'relative'),
    httpV5: compareRole(source, http.files, http.commands, 'path'),
    staticEvidenceOnly: true, nativeLoaded: false, buildVerified: false, sourceAdmission: false, rootAdmission: false
  };
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  const [, , root, mode] = process.argv;
  if (!root || process.argv.length > 4 || (mode && mode !== '--desktop-overlay')) throw Error('Expected <full-source-root> [--desktop-overlay]');
  const report = inspectNativeRegistrationInputs(root, mode === '--desktop-overlay');
  console.log(JSON.stringify(report, null, 2));
  const incomplete = role => Object.values(role).some(items => items.length > 0);
  if (report.missing.length || [report.historicalBuild, report.httpV5].every(incomplete)) process.exitCode = 1;
}
