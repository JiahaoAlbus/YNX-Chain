import {readFile,lstat,realpath,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {dirname,join} from 'node:path';
import {ownedUndefinedSymbols} from './native-macos-link-plan.mjs';
const exec=promisify(execFile),sha=b=>createHash('sha256').update(b).digest('hex');
const fixed='/Volumes/西部数据/YNX-large-work/wallet-auth-owned-ci-20261026/sdk49-ide-cocoa-isolated-qa-successor-20261101/HANDOFF.json';
async function pinned(row){const s=await lstat(row.path);if(!s.isFile()||s.isSymbolicLink()||await realpath(row.path)!==row.path||s.size!==row.bytes)throw Error('Isolated supplier input identity changed');const b=await readFile(row.path);if(sha(b)!==row.sha256)throw Error('Isolated supplier pin changed');return b;}
export function assertIsolatedQAProfile(m,s){
 if(m.kind!=='SDK49_P03_ORDINARY_ISOLATED_COCOA_QA_NOT_R2/v1'||m.R2!==false||m.objectCount!==36||m.sourceCount!==373||m.strictUndefinedError!==true||m.formalBuildOwner!=='Original A only'||s.commit!=='742e00be6058312088afe80e30210dab76d15052'||s.tree!=='d58dbadf683f25f718feef827dbc3ffd627bd02b'||s.files.length!==373||m.qaOutputRoot!=='/Volumes/西部数据/YNX-large-work/coordination-v5-20261031/owners/P03/qa-builds/sdk49-cocoa-isolated-base-qa-20261101')throw Error('This is not the fixed ordinary base QA profile; no product/R2 substitution.');
}
/** Separate explicit normal CLI branch. Never swaps the formal App recipe,
 * binary, SDK8ed prefix or current product source to this historical base. */
export async function runIsolatedCocoaSupplierQA(handoff,mode){
 if(handoff!==fixed||!['--plan','--execute'].includes(mode))throw Error('Use the exact isolated supplier handoff and mode');
 const h=JSON.parse(await pinned({path:fixed,bytes:2796,sha256:'bfe94b55cabc0f988c5c15c370914e06b237e26d4ea534107a3e3d63ec7f2439'}));
 for(const key of ['functionResult','normalQAExecutionData','sourceFiles','sourceBundle','runner','planReadback','R2Gaps'])await pinned(h[key]);
 const m=JSON.parse(await readFile(h.normalQAExecutionData.path)),s=JSON.parse(await readFile(h.sourceFiles.path));assertIsolatedQAProfile(m,s);
 for(const row of s.files)await pinned(row);
 if(mode==='--execute')try{await lstat(m.qaOutputRoot);throw Error('Prior isolated execution exists; reconcile it, never overwrite or replay.');}catch(error){if(error.code!=='ENOENT')throw error;}
 // The supplier independently checks all source/Git/argv pins before running.
 const result=await exec(process.execPath,[h.runner.path,mode],{cwd:dirname(h.runner.path),timeout:900000,maxBuffer:2*1024*1024});
 if(mode==='--execute'){
  const nm=await exec('/usr/bin/nm',['-u',m.binary],{maxBuffer:2*1024*1024}),ownedUndefined=ownedUndefinedSymbols(nm.stdout);
  await writeFile(join(m.qaOutputRoot,'P03_UNDEFINED_READBACK.json'),JSON.stringify({sourceCommit:s.commit,binarySHA256:sha(await readFile(m.binary)),undefinedOutput:nm.stdout,ownedUndefined,formalBuild:false,R2:false,currentProductPackage:false},null,2)+'\n',{flag:'wx',mode:0o600});
  if(ownedUndefined.length)throw Error('Owned symbols remain undefined in isolated base QA');
 }
 return {supplierOutput:result.stdout,formalBuild:false,R2:false,currentProductPackage:false,RootAdmission:false,SourceAdmission:false,NativeAdmission:false};
}
