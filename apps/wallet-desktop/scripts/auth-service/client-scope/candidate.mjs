// Operator-side DATA only. No installer, signer, registration or authorization.
import {execFileSync} from 'node:child_process';
import {lstatSync, mkdirSync, realpathSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {check, file, sha, verifiedStage} from '../commissioning/stage.mjs';

const leaf = 'product-session-registry.json';
const parentSHA = '9e5ad95a3b9761c539c4c8e72c21850cd75fcc60d9faa2c5017b90efe1148ee5';
const callback = 'ynxwallet://wallet-auth/callback';
const appId = 'com.ynxweb4.wallet.macos';
const proposal = Object.freeze({
  productId: 'wallet', clientId: 'ynx-wallet-macos-v1', displayName: 'YNX Wallet',
  applicationId: appId, webOrigin: 'https://wallet.ynxweb4.com',
  nativeCallback: callback, platforms: Object.freeze(['macos']),
  legacyCallbacks: Object.freeze([callback]), scopes: Object.freeze(['account:read']),
  evmCompatible: false, sessionDurationSeconds: 180,
});
const flags = Object.freeze({
  dataOnly: true, approved: false, installed: false, callbackDeliveryVerified: false,
  sourceAdmission: false, nativeAdmission: false, sessionCreated: false,
});

function expectFailure(action, code) {
  try { action(); } catch (cause) { if (cause.code === code) return; throw cause; }
  check(false, 'CLIENT_SCOPE_UNEXPECTED_BINDING');
}

export async function candidate(context) {
  const {sdk, inputs, canonical, load} = context;
  const {parseProductSessionRegistry, productPlatformBinding, PRODUCT_SESSION_PLATFORMS} =
    await load('src/product-session-registry.js');
  const {canonicalReturnTarget} = await load('src/product-session-router.js');
  const before = file(join(sdk, leaf));
  check(inputs.registryFileDigest === parentSHA && sha(before) === parentSHA, 'CLIENT_SCOPE_PREIMAGE');
  const document = JSON.parse(before);
  const base = parseProductSessionRegistry(document);
  check(sha(canonical(base)) === inputs.registryDigest, 'CLIENT_SCOPE_BASE_DIGEST');
  expectFailure(() => productPlatformBinding(base, 'wallet', 'macos'), 'UNKNOWN_PRODUCT');
  const developer = productPlatformBinding(base, 'developer', 'macos');
  check(developer.applicationId === 'com.ynxweb4.developer.testnetpreview' &&
    developer.clientId === 'ynx-developer-v1', 'CLIENT_SCOPE_SERVICE_CHANGED');

  // Keep the router destination and all previous products byte-for-byte as data.
  const bytes = Buffer.from(JSON.stringify({...document, products: [...document.products, proposal]}, null, 2) + '\n');
  const registry = parseProductSessionRegistry(JSON.parse(bytes));
  check(canonical({...registry, products: registry.products.slice(0, -1)}) === canonical(base) &&
    canonical(registry.products.at(-1)) === canonical(proposal), 'CLIENT_SCOPE_EXISTING_PRODUCTS');
  const binding = productPlatformBinding(registry, 'wallet', 'macos');
  const target = canonicalReturnTarget(registry, 'wallet', 'macos');
  check(binding.clientId === proposal.clientId && binding.chainId === 'ynx_6423-1' &&
    target.applicationId === appId && target.bundleId === appId && target.packageId === null &&
    target.origin === 'app://macos/' + appId && target.callback === callback &&
    binding.walletAuthorizeCallback === 'ynxwallet://authorize' &&
    canonical(productPlatformBinding(registry, 'developer', 'macos')) === canonical(developer),
    'CLIENT_SCOPE_MACOS_BINDING');
  for (const platform of PRODUCT_SESSION_PLATFORMS) {
    if (platform !== 'macos') expectFailure(() => productPlatformBinding(registry, 'wallet', platform), 'INVALID_PLATFORM');
  }
  return {bytes, report: {
    status: 'UNREVIEWED_CLIENT_REGISTRY_CANDIDATE', ...flags,
    sdkDigest: inputs.stamp.digest, parentSHA256: parentSHA, parentRegistryDigest: inputs.registryDigest,
    candidateSHA256: sha(bytes), candidateRegistryDigest: sha(canonical(registry)),
    binding, parentWalletBinding: 'UNKNOWN_PRODUCT',
  }};
}

export function generate(context, output, bytes) {
  const parent = dirname(output), stat = lstatSync(parent);
  check(process.getuid() !== 0 && resolve(output) === output && output !== '/' &&
    realpathSync(parent) === parent && stat.isDirectory() && stat.uid === process.getuid() &&
    (stat.mode & 0o7777) === 0o700 && !output.startsWith(dirname(dirname(context.sdk)) + '/') &&
    !/\.app(?:\/|$)/i.test(output), 'CLIENT_SCOPE_PRIVATE_OUTPUT');
  mkdirSync(output, {mode: 0o700});
  writeFileSync(join(output, leaf), bytes, {flag: 'wx', mode: 0o600, flush: true});
}

export function verify(directory, bytes) {
  const path = join(directory, leaf);
  check(resolve(directory) === directory && lstatSync(path).size === bytes.length &&
    file(path).equals(bytes), 'CLIENT_SCOPE_CANDIDATE_CHANGED');
}

// Optional comparison of public bundle metadata only. Never execute app code.
export function inspectApp(app, bytes) {
  check(resolve(app) === app && realpathSync(app) === app && app.endsWith('.app'), 'CLIENT_SCOPE_APP');
  const info = join(app, 'Contents/Info.plist');
  check(lstatSync(info).size <= 1024 * 1024, 'CLIENT_SCOPE_PLIST_SIZE');
  const plist = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'],
    {input: file(info), timeout: 5000}));
  check(plist.CFBundleIdentifier === appId, 'CLIENT_SCOPE_BUNDLE_MISMATCH');
  const schemes = plist.CFBundleURLTypes?.flatMap(v => v.CFBundleURLSchemes ?? []);
  check(Array.isArray(schemes) && schemes.filter(s => s === 'ynxwallet').length === 1,
    'CLIENT_SCOPE_SCHEME_MISMATCH');
  verify(join(app, 'Contents/Resources/packages/wallet-auth'), bytes);
}

if (import.meta.main) {
  try {
    const [mode, root, directory, app] = process.argv.slice(2);
    check(['generate', 'verify'].includes(mode) &&
      (process.argv.length === 5 || (mode === 'verify' && process.argv.length === 6 && app)),
      'CLIENT_SCOPE_USAGE');
    const context = await verifiedStage(root);
    const {bytes, report} = await candidate(context);
    if (mode === 'generate') generate(context, directory, bytes);
    verify(directory, bytes);
    if (app) inspectApp(app, bytes);
    console.log(JSON.stringify({...report, bundleMetadataMatched: Boolean(app)}));
  } catch (error) {
    const code = /^(CLIENT_SCOPE_|SERVICE6_)[A-Z0-9_]+$/.test(error.code) ? error.code : 'CLIENT_SCOPE_UNAVAILABLE';
    console.error(JSON.stringify({code, ...flags})); process.exitCode = 1;
  }
}
