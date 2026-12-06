import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {composedTreeDigest} from '../services/codeoss-service/src/composed-runtime.mjs';
import {verifyOwnedWorkbenchBinding} from './workbench-source-binding.mjs';
import {Script} from 'node:vm';
test('the workbench frontend entry parses before it is packaged',async()=>{
 const source=await readFile(new URL('../runtime/ynx-workbench/lib/frontend-module.js',import.meta.url),'utf8');
 assert.doesNotThrow(()=>new Script(source,{filename:'frontend-module.js'}));
 assert.match(source,/require\('\.\/go-task-terminal-ownership'\)\.registerCommands\(registry/);
});
test('owned workbench CommonJS modules parse before packaging',async()=>{
 const root=new URL('../runtime/ynx-workbench/lib/',import.meta.url),entries=await readdir(root,{withFileTypes:true});
 const files=entries.filter(entry=>entry.isFile() && /\.(?:js|cjs)$/.test(entry.name));assert.ok(files.length>0);
 for(const file of files){const source=await readFile(join(fileURLToPath(root),file.name),'utf8');assert.doesNotThrow(()=>new Script(source,{filename:file.name}),file.name);}
});
test('old or changed core cannot silently omit current project-service source',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ynx-source-binding-'));t.after(()=>rm(dir,{recursive:true,force:true}));await writeFile(join(dir,'project-services-channel.js'),'PUBLIC source 1');
 const digest=await composedTreeDigest(dir);await assert.rejects(verifyOwnedWorkbenchBinding({},dir),{code:'YNX_COMPOSED_WORKBENCH_SOURCE_MISMATCH'});
 assert.equal(await verifyOwnedWorkbenchBinding({workbenchSourceTreeSha256:digest},dir),digest);
 await writeFile(join(dir,'project-services-channel.js'),'PUBLIC source 2');await assert.rejects(verifyOwnedWorkbenchBinding({workbenchSourceTreeSha256:digest},dir),{code:'YNX_COMPOSED_WORKBENCH_SOURCE_MISMATCH'});
});
