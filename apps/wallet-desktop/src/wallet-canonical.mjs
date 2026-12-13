// Reuse the canonical function of the same resolved SDK without loading
// unrelated public application adapters into the isolated profile runtime.
// Native approval peers load this ESM graph synchronously with createRequire.
// A top-level await would make those same peers unreachable after startup.
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {canonicalJSON}=require(fileURLToPath(new URL('./canonical.js',import.meta.resolve('@ynx-chain/wallet-auth'))));
export {canonicalJSON};
