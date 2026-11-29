import { cp, lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composedTreeDigest } from '../../../services/codeoss-service/src/composed-runtime.mjs';
import { transformConptyReady } from './cpp-conpty-ready.mjs';

const developer=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
export const ownerSourceFiles=Object.freeze(['desktop/windows-task-owner/WindowsTaskOwner.csproj','desktop/windows-task-owner/Program.cs','desktop/windows/WindowsTaskPipe.cs','desktop/windows/WindowsTaskPathPolicy.cs','desktop/windows/WindowsTaskJournal.cs','desktop/windows/WindowsTaskTranscript.cs','desktop/windows/WindowsAppContainer.cs','desktop/windows/WindowsTaskWorker.cs','desktop/windows/WindowsIsolatedTaskWorker.cs','desktop/windows/WindowsTaskSupervisor.cs','desktop/windows/WindowsTaskSupervisorServer.cs']);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
async function regular(path){const stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||!same(await realpath(path),path)||stat.size>128*1024*1024)throw Error('Original Windows owner input is not a canonical regular file.');return stat;}
async function read(path){await regular(path);return readFile(path);}
function pe(bytes){if(bytes.length<64||bytes.readUInt16LE(0)!==0x5a4d)throw Error('Windows x64 executable required.');const offset=bytes.readUInt32LE(0x3c);if(offset<64||offset>bytes.length-6||bytes.readUInt32LE(offset)!==0x4550||bytes.readUInt16LE(offset+4)!==0x8664)throw Error('Windows x64 executable required.');}
export async function windowsTaskOwnerSourceDigest(){const hash=createHash('sha256');for(const name of ownerSourceFiles){const bytes=await read(join(developer,name));hash.update(name+'\n'+sha(bytes)+'\n');}return hash.digest('hex');}
async function inventory(root){const files=[],seen=new Set();let count=0;async function walk(relative=''){for(const name of (await readdir(join(root,relative))).sort()){const part=relative?relative+'/'+name:name,path=join(root,...part.split('/')),stat=await lstat(path);if(++count>4096||stat.isSymbolicLink()||(!stat.isFile()&&!stat.isDirectory()))throw Error('Original owner runtime has an unsupported entry.');if(stat.isDirectory())await walk(part);else{const normalized=part.toLowerCase();if(seen.has(normalized)||stat.size>128*1024*1024)throw Error('Original owner runtime has an ambiguous or oversized file.');seen.add(normalized);files.push({path:part,sha256:sha(await readFile(path)),size:stat.size});}}}await walk();return files;}

// Stages only supplied producer inputs. It never downloads a runtime, signs an
// executable, publishes a package, or replaces an existing destination.
export async function stageWindowsTaskOwner({runtime,ownerExecutable,ownerReceipt,nodeExecutable,nodeReceipt,destination}){
 for(const value of [runtime,ownerExecutable,ownerReceipt,nodeExecutable,nodeReceipt,destination])if(typeof value!=='string'||!isAbsolute(value)||resolve(value)!==value)throw Error('Canonical Windows owner input paths required.');
 const [seal,ownerMeta,nodeMeta,ownerBytes,nodeBytes]=await Promise.all([read(join(runtime,'.ynx-owned-build.json')).then(JSON.parse),read(ownerReceipt).then(JSON.parse),read(nodeReceipt).then(JSON.parse),read(ownerExecutable),read(nodeExecutable)]);
 pe(ownerBytes);pe(nodeBytes);
 if(ownerMeta.schema!=='ynx-windows-task-owner-build/v1'||ownerMeta.architecture!=='win32-x64'||ownerMeta.selfContained!==true||ownerMeta.singleFile!==true||ownerMeta.executableSha256!==sha(ownerBytes)||ownerMeta.sourceSha256!==await windowsTaskOwnerSourceDigest())throw Error('Windows owner build receipt does not bind the current source.');
 if(nodeMeta.schemaVersion!==1||nodeMeta.architecture!=='win32-x64'||!/^v26\./.test(nodeMeta.nodeVersion||'')||nodeMeta.sha256!==sha(nodeBytes))throw Error('Windows Node producer receipt is invalid.');
 if(!seal.workbenchTreeSha256||!seal.compiledTreeSha256||await composedTreeDigest(join(runtime,'../ynx-workbench'))!==seal.workbenchTreeSha256||await composedTreeDigest(join(runtime,'lib'))!==seal.compiledTreeSha256)throw Error('Theia owner runtime seal is stale.');
 const worker=join(runtime,'lib/backend/cpp-conpty-worker.cjs'),pty=join(runtime,'lib/node-pty-js'),native=join(runtime,'lib/prebuilds/win32-x64');await regular(worker);await composedTreeDigest(pty);await composedTreeDigest(native);
 const sourcePty=join(runtime,'node_modules/node-pty');if((await read(join(pty,'windowsTerminal.js'))).toString('utf8')!==transformConptyReady((await read(join(sourcePty,'lib/windowsTerminal.js'))).toString('utf8')))throw Error('Staged ConPTY readiness code differs.');
 for(const name of ['worker/conoutSocketWorker.js','conpty_console_list_agent.js','index.js'])await regular(join(pty,name));
 for(const name of ['conpty.node','conpty_console_list.node','conpty/conpty.dll','conpty/OpenConsole.exe'])if(sha(await read(join(native,name)))!==sha(await read(join(sourcePty,'prebuilds/win32-x64',name))))throw Error('Staged ConPTY native input differs.');
 const parent=dirname(destination);if(!same(await realpath(parent),parent))throw Error('Windows owner output parent is not canonical.');await mkdir(destination,{mode:0o700});
 const target=join(destination,'task-runtime/lib');await mkdir(join(target,'backend'),{recursive:true});await cp(worker,join(target,'backend/cpp-conpty-worker.cjs'),{errorOnExist:true,force:false});await cp(pty,join(target,'node-pty-js'),{recursive:true,errorOnExist:true,force:false});await cp(native,join(target,'prebuilds/win32-x64'),{recursive:true,errorOnExist:true,force:false});
 await writeFile(join(destination,'ynx-cpp-task-host.exe'),ownerBytes,{flag:'wx'});await writeFile(join(destination,'node.exe'),nodeBytes,{flag:'wx'});await writeFile(join(destination,'node-runtime.json'),await read(nodeReceipt),{flag:'wx'});await writeFile(join(destination,'owner-build.json'),await read(ownerReceipt),{flag:'wx'});
 const manifest=Buffer.from(JSON.stringify({schemaVersion:1,files:await inventory(join(destination,'task-runtime'))})+'\n');await writeFile(join(destination,'task-runtime.manifest.json'),manifest,{flag:'wx'});
 const receipt={schemaVersion:1,architecture:'win32-x64',sha256:sha(ownerBytes),nodeSha256:sha(nodeBytes),nodeVersion:nodeMeta.nodeVersion,runtimeManifestSha256:sha(manifest)};await writeFile(join(destination,'task-owner.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});return receipt;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){const [runtime,ownerExecutable,ownerReceipt,nodeExecutable,nodeReceipt,destination]=process.argv.slice(2);await stageWindowsTaskOwner({runtime,ownerExecutable,ownerReceipt,nodeExecutable,nodeReceipt,destination});}
