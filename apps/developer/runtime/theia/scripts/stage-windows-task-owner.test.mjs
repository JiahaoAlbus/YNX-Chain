import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { composedTreeDigest } from '../../../services/codeoss-service/src/composed-runtime.mjs';
import { stageCppPtyRuntime } from './stage-cpp-pty-runtime.mjs';
import { ownerSourceFiles, stageWindowsTaskOwner, windowsTaskOwnerSourceDigest } from './stage-windows-task-owner.mjs';
import { buildWindowsTaskOwner } from './build-windows-task-owner.mjs';
const require=createRequire(import.meta.url),sha=value=>createHash('sha256').update(value).digest('hex');
function fixturePe(){const data=Buffer.alloc(256);data.writeUInt16LE(0x5a4d,0);data.writeUInt32LE(0x80,0x3c);data.writeUInt32LE(0x4550,0x80);data.writeUInt16LE(0x8664,0x84);return data;}
test('owner source digest covers every linked production source',async()=>{
 const developer=fileURLToPath(new URL('../../..',import.meta.url)),project=fileURLToPath(new URL('../../../desktop/windows-task-owner/WindowsTaskOwner.csproj',import.meta.url)),source=await readFile(project,'utf8');
 const linked=[...source.matchAll(/<Compile\s+Include="([^"]+)"/g)].map(match=>relative(developer,resolve(dirname(project),match[1])).split(sep).join('/'));
 assert.match(source,/<EnableDefaultCompileItems>false<\/EnableDefaultCompileItems>/);assert.ok(linked.includes('desktop/windows-task-owner/Program.cs'));
 assert.ok(linked.length>0);for(const name of linked)assert.ok(ownerSourceFiles.includes(name),'Source digest omits '+name);
 assert.ok(ownerSourceFiles.includes('desktop/windows-task-owner/WindowsTaskOwner.csproj'));assert.ok(ownerSourceFiles.includes('desktop/windows-task-owner/Program.cs'));assert.ok(ownerSourceFiles.includes('desktop/windows/WindowsTaskTranscript.cs'));
});
test('a non-Windows host cannot label a task owner as a Windows producer build',{skip:process.platform==='win32'&&process.arch==='x64'},async()=>{await assert.rejects(buildWindowsTaskOwner({}),/Windows x64 producer/);});
test('Windows task owner staging binds exact source, sealed runtime and producer inputs without overwriting',async t=>{
 const base=await realpath(await mkdtemp(join(tmpdir(),'ynx-windows-owner-stage-')));t.after(()=>rm(base,{recursive:true,force:true}));const runtime=join(base,'runtime/theia'),workbench=join(base,'runtime/ynx-workbench'),packageRoot=join(runtime,'node_modules/node-pty'),original=dirname(dirname(require.resolve('node-pty')));
 await mkdir(join(runtime,'lib/backend'),{recursive:true});await mkdir(packageRoot,{recursive:true});await mkdir(workbench,{recursive:true});await writeFile(join(workbench,'owned.js'),'owned');await cp(join(original,'lib'),join(packageRoot,'lib'),{recursive:true});await cp(join(original,'package.json'),join(packageRoot,'package.json'));const metadata=JSON.parse(await readFile(join(original,'package.json'),'utf8'));await writeFile(join(runtime,'package-lock.json'),JSON.stringify({packages:{'node_modules/node-pty':{version:metadata.version}}}));
 for(const name of ['conpty.node','conpty_console_list.node','conpty/conpty.dll','conpty/OpenConsole.exe'])for(const target of [join(packageRoot,'prebuilds/win32-x64',name),join(runtime,'lib/prebuilds/win32-x64',name)]){await mkdir(dirname(target),{recursive:true});await cp(join(original,'prebuilds/win32-x64',name),target);}
 await cp(new URL('../../ynx-workbench/lib/cpp-conpty-worker.cjs',import.meta.url),join(runtime,'lib/backend/cpp-conpty-worker.cjs'));await stageCppPtyRuntime(runtime,{platform:'win32',arch:'x64'});
 await writeFile(join(runtime,'.ynx-owned-build.json'),JSON.stringify({workbenchTreeSha256:await composedTreeDigest(workbench),compiledTreeSha256:await composedTreeDigest(join(runtime,'lib'))}));
 const ownerExecutable=join(base,'owner.exe'),nodeExecutable=join(base,'node.exe'),ownerReceipt=join(base,'owner.json'),nodeReceipt=join(base,'node.json'),destination=join(base,'staged'),binary=fixturePe();await writeFile(ownerExecutable,binary);await writeFile(nodeExecutable,binary);
 await writeFile(ownerReceipt,JSON.stringify({schema:'ynx-windows-task-owner-build/v1',architecture:'win32-x64',selfContained:true,singleFile:true,sourceSha256:await windowsTaskOwnerSourceDigest(),executableSha256:sha(binary)}));await writeFile(nodeReceipt,JSON.stringify({schemaVersion:1,architecture:'win32-x64',nodeVersion:'v26.7.0',sha256:sha(binary)}));
 const input={runtime,ownerExecutable,ownerReceipt,nodeExecutable,nodeReceipt,destination},receipt=await stageWindowsTaskOwner(input),manifest=await readFile(join(destination,'task-runtime.manifest.json'));assert.equal(receipt.runtimeManifestSha256,sha(manifest));assert.ok(JSON.parse(manifest).files.some(file=>file.path==='lib/backend/cpp-conpty-worker.cjs'));await assert.rejects(stageWindowsTaskOwner(input),/EEXIST/);
 await writeFile(ownerReceipt,JSON.stringify({schema:'ynx-windows-task-owner-build/v1',architecture:'win32-x64',selfContained:true,singleFile:true,sourceSha256:'0'.repeat(64),executableSha256:sha(binary)}));await assert.rejects(stageWindowsTaskOwner({...input,destination:join(base,'rejected')}),/current source/);
});
