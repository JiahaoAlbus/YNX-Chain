import { cp } from 'node:fs/promises';
import { composedTreeDigest } from '../../../services/codeoss-service/src/composed-runtime.mjs';

export async function stageGoExtension(source, destination, copy = cp) {
  const original = await composedTreeDigest(source);
  await copy(source, destination, { recursive: true, errorOnExist: true, force: false });
  if (await composedTreeDigest(destination) !== original || await composedTreeDigest(source) !== original)
    throw Error('Go extension changed during packaging.');
  return original;
}
