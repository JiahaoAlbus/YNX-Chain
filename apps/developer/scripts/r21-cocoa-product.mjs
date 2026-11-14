import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { c6Input } from './c6-diagnostic-product.mjs';
import { CONTROL_MATCHED_VARIANT, matchedNodePackageSourceRoles } from './c6-control-matched-input.mjs';
import { verifyPhysicalPin } from './next-product-supplier-input.mjs';

export const R21_VARIANT = 'R21_COCOA_SUCCESSOR_NORMAL_PRODUCT';
export const R21_HANDOFF = Object.freeze({
  path: '/Volumes/西部数据/YNX-large-work/wallet-auth-owned-ci-20261026/sdk49-ide-r21-cocoa-successor-20261113/R21_ACTUAL_PACKAGE_SUPPLIER.json',
  bytes: 2824,
  sha256: '8b30bc494545a7649ba0cc027de6d521705b382cdbb980b929b38d4a5cd11380',
});
export const R22_VARIANT = 'R22_COCOA_SUCCESSOR_NORMAL_PRODUCT';
export const R22_HANDOFF = Object.freeze({
  path: '/Volumes/西部数据/YNX-large-work/wallet-auth-owned-ci-20261026/sdk49-ide-r22-explorer-cocoa-successor-20261114/R22_ACTUAL_PACKAGE_SUPPLIER.json',
  bytes: 4278,
  sha256: '85ecf6b998c15ab705a211eddcddc22c102b73ef86f744bc3d91d4365954beb5',
});
const revisions = {
  [R21_VARIANT]: { id: 'R21', pin: R21_HANDOFF },
  [R22_VARIANT]: { id: 'R22', pin: R22_HANDOFF },
};
export const cocoaVariantForHandoff = path => Object.keys(revisions).find(key => revisions[key].pin.path === path);
const sourceRoot = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '');
const binarySuffix = '/Contents/MacOS/YNXDeveloper';
const developerPath = 'Contents/Resources/code/apps/developer';
const boundaries = Object.freeze({ RootAdmission: false, SourceAdmission: false, NativeAdmission: false });
const readJSON = async path => JSON.parse(await readFile(path));
const writeJSON = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const git = (...args) => execFileSync('/usr/bin/git', ['-C', sourceRoot, ...args], { encoding: 'utf8' }).trim();

async function readPinnedJSON(pin) {
  await verifyPhysicalPin(pin);
  const bytes = await readFile(pin.path);
  if (bytes.length !== pin.bytes || createHash('sha256').update(bytes).digest('hex') !== pin.sha256) {
    throw Error('R21 pinned JSON changed: ' + pin.path);
  }
  return JSON.parse(bytes);
}

async function supplier(variant) {
  const { id, pin } = revisions[variant];
  const handoff = await readPinnedJSON(pin);
  if (handoff.schema !== `YNX_IDE_${id}_COCOA_PACKAGE_SUPPLIER/v1` ||
      handoff.wholeLinkVerified !== true || handoff.originalMatchedResourcesUnchanged !== true ||
      Object.keys(boundaries).some(key => handoff[key] !== false)) {
    throw Error('Exact R21 Cocoa supplier required');
  }
  if (variant === R22_VARIANT &&
      (handoff.core.sourceCommit !== handoff.compiledCocoaApplication ||
       handoff.core.sourceTree !== handoff.compiledCocoaApplicationTree)) {
    throw Error('R22 Cocoa and Core must share the compiled source');
  }
  for (const pin of [handoff.cocoaVerifier, handoff.packageVerifier]) await verifyPhysicalPin(pin);
  const cocoa = await import(pathToFileURL(handoff.cocoaVerifier.path).href);
  const packaging = await import(pathToFileURL(handoff.packageVerifier.path).href);
  return { handoff, pin, id,
    verify: cocoa[`verify${id}CocoaSuccessor`],
    adopt: cocoa[`adopt${id}CocoaSuccessor`],
    verifyAssembly: packaging[`verify${id}Assembly`],
    verifyPostNested: packaging[`verify${id}PostNested`],
    readOuterSignedMain: packaging[`read${id}OuterSignedMain`],
  };
}

function checkCocoa(handoff, verified) {
  if (!isDeepStrictEqual(verified.output, handoff.output) || !isDeepStrictEqual(verified.roles, handoff.roles)) {
    throw Error('R21 Cocoa readback differs from supplier');
  }
}

export async function buildR21Product({ workRoot, binary, minimumOS, execute, variant = R21_VARIANT }) {
  if (minimumOS !== '15.0' || !binary.endsWith('.app' + binarySuffix)) throw Error('Exact R21 App layout and deployment target required');
  const { handoff, pin, id, verify, adopt, verifyAssembly } = await supplier(variant);
  const sourceCommit = git('rev-parse', 'HEAD');
  const assemblyTree = git('rev-parse', 'HEAD^{tree}');
  verifyAssembly(sourceRoot, sourceCommit, assemblyTree);
  checkCocoa(handoff, verify(handoff.receipt));
  const receipt = await readPinnedJSON(handoff.receipt);
  const archive = receipt.retainedLinkInputs.find(row => row.path.endsWith('/libynx_artifact_release.a'));
  if (!archive || receipt.retainedLinkInputs.length !== 13 || receipt.commands.length !== 4) {
    throw Error('Exact R21 Cocoa command and link roster required');
  }
  const plan = {
    schema: `YNX_IDE_${id}_COCOA_PRODUCT_PLAN/v1`, variant, sourceCommit, assemblyTree,
    SDKSourceCommit: handoff.roles.SDKResource, sourceRoles: handoff.roles, supplierHandoff: pin,
    cocoaExecution: handoff.receipt, objectCount: 13, commands: [], compiledCommands: receipt.commands,
    retainedLinkInputs: receipt.retainedLinkInputs, mainObject: receipt.mainObject,
    inputs: [{ ...archive, relativePath: 'packages/wallet-auth/native/vendor/link/libynx_artifact_release.a' }],
    binary, minimumOS, ...boundaries,
  };
  await mkdir(workRoot, { mode: 0o700 });
  await writeJSON(join(workRoot, 'plan.json'), plan);
  if (!execute) return plan;

  checkCocoa(handoff, adopt(handoff.receipt, binary));
  const { contract, module } = await c6Input();
  const undefinedText = execFileSync('/usr/bin/nm', ['-u', binary], { encoding: 'utf8', maxBuffer: 16 << 20 });
  const ownedUndefined = module.ownedCocoaUndefinedDATA(undefinedText);
  if (ownedUndefined.length || contract.roles.SDKPublic !== handoff.roles.SDKResource) throw Error('R21 matched assets or owned symbols differ');
  await writeFile(join(workRoot, 'undefined.txt'), undefinedText, { flag: 'wx' });
  await module.stageDiagnosticAssets(join(binary.slice(0, -binarySuffix.length), developerPath));
  verifyAssembly(sourceRoot, sourceCommit, assemblyTree);
  await writeJSON(join(workRoot, 'execution.json'), {
    sourceCommit, complete: true, ownedUndefined, binarySHA256: handoff.output.sha256,
    cocoaExecution: handoff.receipt, sourceRoles: handoff.roles, ...boundaries,
  });
  return { staged: true, binary, sourceCommit, sourceRoles: handoff.roles };
}

export async function r21SourceRoles(app, assemblyCommit, assemblyTree, variant = R21_VARIANT) {
  const { handoff, pin, verify, verifyAssembly } = await supplier(variant);
  const assembly = verifyAssembly(sourceRoot, assemblyCommit, assemblyTree);
  checkCocoa(handoff, verify(handoff.receipt));
  const native = join(app, 'Contents/Resources/native-link');
  const plan = await readJSON(join(native, 'plan.json'));
  const execution = await readJSON(join(native, 'execution.json'));
  if (plan.variant !== variant || plan.sourceCommit !== assemblyCommit || plan.assemblyTree !== assemblyTree ||
      execution.sourceCommit !== assemblyCommit || execution.complete !== true || execution.ownedUndefined?.length !== 0 ||
      execution.binarySHA256 !== handoff.output.sha256 || !isDeepStrictEqual(plan.supplierHandoff, pin) ||
      ![plan, execution].every(row => isDeepStrictEqual(row.cocoaExecution, handoff.receipt) &&
        isDeepStrictEqual(row.sourceRoles, handoff.roles))) throw Error('R21 packaged source roles differ');
  const { contract, module } = await c6Input();
  const developer = join(app, developerPath);
  const loader = 'desktop/identity-sdk-loader.mjs';
  if (!(await readFile(join(developer, loader))).equals(await readFile(join(sourceRoot, 'apps/developer', loader)))) {
    throw Error('R21 packaged SDK loader differs from assembly');
  }
  module.verifyDiagnosticAssets(developer);
  return {
    schema: 'YNX_IDE_CURRENT_PACKAGE_SOURCE_ROLES/v1',
    applicationSourceCommit: assemblyCommit, applicationSourceTree: assemblyTree, ...assembly,
    compiledNativeSourceCommit: handoff.roles.compiledCocoaCPP,
    compiledNativeSwiftSourceCommit: contract.roles.NativeSwift,
    SDKResourceSourceCommit: handoff.roles.SDKResource,
    consumerVariantSourceCommit: contract.roles.P03Consumer,
    diagnosticConsumerSourceCommit: contract.roles.P03DiagnosticConsumer,
    compiledSDKSourceCommit: handoff.roles.compiledCocoaSDK,
    compiledCocoaReceipt: handoff.receipt,
    helperCompileSourceCommit: contract.roles.helperCompile,
    sourceVariant: CONTROL_MATCHED_VARIANT, ...matchedNodePackageSourceRoles(contract),
    originalNativeReceiptsPreserved: true, ...boundaries, finite7: false,
  };
}

export async function finalizeR21(app, variant = R21_VARIANT) {
  const { handoff, verifyPostNested } = await supplier(variant);
  return verifyPostNested({
    app, receiptPin: handoff.receipt, sourceRoot,
    assemblyCommit: git('rev-parse', 'HEAD'), assemblyTree: git('rev-parse', 'HEAD^{tree}'),
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, app, before] = process.argv.slice(2);
  if (mode === '--verify-core' && process.argv.length === 5) {
    const { handoff } = await supplier(R22_VARIANT);
    if (app !== handoff.core.path || before !== handoff.core.pin.path) throw Error('Exact R22 Core input required');
    for (const record of [handoff.core.pin, handoff.core.state, handoff.core.terminal, handoff.core.manifest]) {
      await verifyPhysicalPin(record);
    }
    process.exit(0);
  }
  if (mode !== '--post-outer' || !app || !before || process.argv.length !== 5) throw Error('R21 App and pre-outer record required');
  const plan = await readJSON(join(resolve(app), 'Contents/Resources/native-link/plan.json'));
  const { readOuterSignedMain } = await supplier(plan.variant);
  console.log(JSON.stringify(readOuterSignedMain(resolve(app), await readJSON(before))));
}
