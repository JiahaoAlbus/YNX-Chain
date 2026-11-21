import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowsTaskOwnerSourceDigest } from './stage-windows-task-owner.mjs';

// Producer-side input builder, not an installer or release. Never cross-label
// a non-Windows build as an executed Windows owner.
export async function buildWindowsTaskOwner({dotnet,sdkReceipt,destination}){
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('Build the original task owner on its Windows x64 producer.');
 for(const value of [dotnet,sdkReceipt,destination])if(typeof value!=='string'||!isAbsolute(value)||resolve(value)!==value)throw Error('Canonical owner build input paths required.');
 const same=(a,b)=>a.toLowerCase()===b.toLowerCase(),sha=bytes=>createHash('sha256').update(bytes).digest('hex');
 if(!same(await realpath(dotnet),dotnet)||!same(await realpath(sdkReceipt),sdkReceipt)||!same(await realpath(dirname(destination)),dirname(destination)))throw Error('Owner build input identity changed.');
 const sdk=JSON.parse(await readFile(sdkReceipt,'utf8'));if(sdk.schema!=='ynx-windows-dotnet-sdk/v1'||sdk.architecture!=='win32-x64'||!/^8\.0\.\d+$/.test(sdk.version||'')||sdk.executableSha256!==sha(await readFile(dotnet)))throw Error('Reviewed Windows .NET SDK input is required.');
 const version=spawnSync(dotnet,['--version'],{encoding:'utf8',timeout:15000,windowsHide:true});if(version.status!==0||version.stdout.trim()!==sdk.version)throw Error('Windows .NET SDK version differs from its reviewed receipt.');
 await mkdir(destination,{mode:0o700});const before=await windowsTaskOwnerSourceDigest(),publish=join(destination,'publish'),intermediate=join(destination,'obj')+ '\\',build=join(destination,'bin')+'\\';
 const project=resolve(dirname(fileURLToPath(import.meta.url)),'../../../desktop/windows-task-owner/WindowsTaskOwner.csproj');
 const args=['publish',project,'--configuration','Release','--runtime','win-x64','--self-contained','true','-p:PublishSingleFile=true','-p:IncludeNativeLibrariesForSelfExtract=true','-p:BaseIntermediateOutputPath='+intermediate,'-p:BaseOutputPath='+build,'--output',publish];
 const result=await new Promise((resolveResult,reject)=>{const child=spawn(dotnet,args,{stdio:'inherit',windowsHide:true});child.once('error',reject);child.once('exit',(code,signal)=>resolveResult({code,signal}));});
 if(result.code!==0||result.signal)throw Error('Windows original owner build failed; its output was retained.');
 if(await windowsTaskOwnerSourceDigest()!==before)throw Error('Windows original owner source changed during its build.');
 const executable=join(publish,'ynx-cpp-task-host.exe'),bytes=await readFile(executable);if(bytes.length<64||bytes.readUInt16LE(0)!==0x5a4d)throw Error('Windows owner executable is invalid.');const pe=bytes.readUInt32LE(0x3c);if(pe<64||pe>bytes.length-6||bytes.readUInt32LE(pe)!==0x4550||bytes.readUInt16LE(pe+4)!==0x8664)throw Error('Windows owner executable is not x64.');
 const receipt={schema:'ynx-windows-task-owner-build/v1',architecture:'win32-x64',selfContained:true,singleFile:true,sourceSha256:before,executableSha256:sha(bytes),sdkVersion:sdk.version,sdkExecutableSha256:sdk.executableSha256};await writeFile(join(destination,'owner-build.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});return receipt;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){const [dotnet,sdkReceipt,destination]=process.argv.slice(2);await buildWindowsTaskOwner({dotnet,sdkReceipt,destination});}
