import { readFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { adaptPythonSaveConfirmation } from './python-save-confirmation.mjs';

const pinnedSource = 'c310f28e15b193fa92c1f1a61343e4ef089f82da68a882c7dfbb92ec837a0531';
const hash = value => createHash('sha256').update(value).digest('hex');
export function validatePythonSaveBundle(original, derived, receipt, expectedSource = pinnedSource) {
  if (typeof original !== 'string' || typeof derived !== 'string' || !receipt || hash(original) !== expectedSource ||
      receipt.upstreamSha256 !== expectedSource || receipt.derivedSha256 !== hash(derived) || adaptPythonSaveConfirmation(original) !== derived)
    throw Error('Python extension save-confirmation input is missing, stale or changed.');
}
export async function verifyPythonSaveInput(root) {
  const paths = [join(root, 'out/client/extension.upstream.js'), join(root, 'out/client/extension.js'), join(root, 'YNX-PYTHON-SAVE-ADAPTATION.json')];
  for (const path of paths) {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Python extension save-confirmation input must be regular.');
  }
  const [original, derived, receipt] = await Promise.all(paths.map(path => readFile(path, 'utf8')));
  validatePythonSaveBundle(original, derived, JSON.parse(receipt));
}
