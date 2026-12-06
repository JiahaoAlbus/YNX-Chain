import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { adaptPythonSaveConfirmation } from './python-save-confirmation.mjs';
import { validatePythonSaveBundle } from './python-save-input.mjs';

const original='async saveFileIfDirty(e){const t=this.documentManager.textDocuments.filter(t=>t.uri.path===e.path);if(1===t.length&&(t[0].isDirty||t[0].isUntitled))return this.serviceContainer.get(d.IWorkspaceService).save(t[0].uri)}';
const hash=value=>createHash('sha256').update(value).digest('hex');
function fixture(){const derived=adaptPythonSaveConfirmation(original);return {original,derived,receipt:{upstreamSha256:hash(original),derivedSha256:hash(derived)},pin:hash(original)};}
test('a correctly derived Python bundle is accepted against its original pin',()=>{const f=fixture();assert.doesNotThrow(()=>validatePythonSaveBundle(f.original,f.derived,f.receipt,f.pin));});
test('stale, changed or mismatched Python bundles and receipts are rejected',()=>{
 const f=fixture();
 for(const [a,b,c,d] of [[f.original,f.original,f.receipt,f.pin],[f.original,f.derived+'x',f.receipt,f.pin],[f.original,f.derived,{...f.receipt,derivedSha256:'0'.repeat(64)},f.pin],[f.original+'x',f.derived,f.receipt,f.pin],[f.original,f.derived,f.receipt,'0'.repeat(64)]])
  assert.throws(()=>validatePythonSaveBundle(a,b,c,d));
});
test('normal packaging checks Python before copy and verifies the copied payload',async()=>{
 const source=await readFile(new URL('./package-runtime.mjs',import.meta.url),'utf8');
 assert.match(source,/await verifyPythonSaveInput\(join\(plugins, name\)\)/);assert.match(source,/await verifyPythonSaveInput\(join\(destination, 'plugins', name\)\)/);
});
