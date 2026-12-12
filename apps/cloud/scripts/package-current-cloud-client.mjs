// Bounded copy/archive of an already installed normal candidate. No build,
// credentials, account, Source commissioning or public deployment is selected.
import {readFile,writeFile,mkdir,realpath,cp,readdir,lstat,readlink} from 'node:fs/promises';
import {join,dirname,relative,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

if(process.argv.length!==5)throw Error('NORMAL_COMPOSITION ORIGINAL_NODE FRESH_OUTPUT required');
const [input,node]=await Promise.all(process.argv.slice(2,4).map(p=>realpath(p)));
const requested=process.argv[4];if(!isAbsolute(requested))throw Error('Absolute fresh output required');
const out=join(await realpath(dirname(requested)),requested.split('/').at(-1));
const inside=(a,b)=>{const r=relative(a,b);return r===''||r!=='..'&&!r.startsWith('../')&&!isAbsolute(r);};
if(inside(input,out)||inside(out,input))throw Error('Output overlaps normal composition');
const sha=b=>createHash('sha256').update(b).digest('hex');
const receiptBytes=await readFile(join(input,'CLOUD_CURRENT_SDK_COMPOSITION.json')),receipt=JSON.parse(receiptBytes);
const oldPackage=['b6b5183fc986afc4b8de59b24c671c40d08a2157376ebcac007d690dd6ddf83d','8be01173ed3e576c594372f92e5e58714bd0082df96820c85702b1b751b07131','b71c91758c1bea691ef13cd7e8d83bf178e429e7b476af721442edf889a9ac53'].includes(receipt.actualSDK.sha256);
const tlsWprPackage=receipt.actualSDK.sha256==='c93d151e15aa08b41a9bc144de89003248674af62a1e7f1c1a05f254160c7485'&&receipt.sourceCommit==='0184d14539df29ae71d834e85b194f53d8e0b975'&&receipt.supplierHandoff.bytes===3605&&receipt.supplierHandoff.sha256==='91629fa954f7dc3165ae3c80c1f459aac644c0f8bd391b0ce9151933d36699b1';
const browser462Package=receipt.actualSDK.bytes===9561938&&receipt.actualSDK.sha256==='c14ea672d3a9820d381b8b6050e37ac1d53b1b1128c49459965ea3cbab0d622e'&&receipt.sourceCommit==='03cf65963980eecd1c009e652fd3ca4169be58ac'&&receipt.supplierHandoff.bytes===9572&&receipt.supplierHandoff.sha256==='f675a0efc4208303e69214a52f86335dbef4e5053f0674a240cfed9c15db047e'&&receipt.hostedArtifactDownloaded===true;
if(receipt.npm.exit!==0||!receipt.npm.omitDev||!receipt.npm.ignoreScripts||receipt.npm.borrowedNodeModules||!oldPackage&&!tlsWprPackage&&!browser462Package)throw Error('Matching complete production composition required');
for(const p of receipt.sourcePins){const b=await readFile(join(input,p.relative));if(b.length!==p.bytes||sha(b)!==p.sha256)throw Error('Normal source changed: '+p.relative);}
for(const name of ['cloud.mjs','object-client.mjs','session-file.mjs','link-workflow.mjs','deployment-command-session.mjs'])if(!receipt.sourcePins.some(p=>p.relative==='apps/cloud/client/'+name))throw Error('Incomplete original client composition');
if((await readFile(join(input,'apps/cloud/client/cloud.mjs'),'utf8')).includes("from './download-original.mjs'")&&!receipt.sourcePins.some(p=>p.relative==='apps/cloud/client/download-original.mjs'))throw Error('Missing original download workflow from client composition');
for(const name of ['file-session-v2-client.mjs','file-session-v2-server.mjs','file-session-v2-server-entry.mjs'])if(!receipt.sourcePins.some(p=>p.relative==='apps/cloud/client/'+name))throw Error('Missing original file Product Session v2 code');
for(const name of ['deployment-client.mjs','deployment-v2-client.mjs'])if((await readFile(join(input,'apps/cloud/client',name),'utf8')).includes("from './deployment-usage-data.mjs'")&&!receipt.sourcePins.some(p=>p.relative==='apps/cloud/client/deployment-usage-data.mjs'))throw Error('Missing original usage DATA validator from client composition');
const nodeBytes=await readFile(node);
if(nodeBytes.length!==120582384||sha(nodeBytes)!=='0f12fe7fbbaf1731081371967148b3de6e4bc585cabe23489599045e56954aea')throw Error('Pinned original Node24 differs');
await mkdir(out,{mode:0o700});const candidate=join(out,'client');await mkdir(candidate,{mode:0o700});
for(const item of ['apps','node_modules','vendor','package.json','package-lock.json','CLOUD_CURRENT_SDK_COMPOSITION.json'])await cp(join(input,item),join(candidate,item),{recursive:true,dereference:false,verbatimSymlinks:true,...(item==='apps'?{filter:p=>!p.endsWith('.test.mjs')&&!p.endsWith('.fixture.mjs')}:{})});
await mkdir(join(candidate,'runtime'));await writeFile(join(candidate,'runtime/node'),nodeBytes,{mode:0o755});
await mkdir(join(candidate,'bin'));
await writeFile(join(candidate,'bin/ynx-cloud'),'#!/bin/sh\nexec "$(dirname "$0")/../runtime/node" "$(dirname "$0")/../apps/cloud/client/cloud.mjs" "$@"\n',{mode:0o755});
const files=[];
async function scan(dir){
 for(const name of (await readdir(dir)).sort()){
  const path=join(dir,name),stat=await lstat(path),rel=relative(candidate,path);
  if(stat.isDirectory())await scan(path);
  else if(stat.isSymbolicLink()){
   const target=await readlink(path),actual=await realpath(path);
   if(!inside(candidate,actual))throw Error('Candidate link leaves package: '+rel);
   files.push({relative:rel,symlink:target});
  }else if(stat.isFile()){
   const b=await readFile(path);files.push({relative:rel,bytes:b.length,sha256:sha(b),mode:stat.mode&0o777});
  }else throw Error('Unsupported candidate file: '+rel);
 }
}
await scan(candidate);
await writeFile(join(out,'FILES.json'),JSON.stringify(files,null,2)+'\n');
const manifest={schema:'ynx-cloud-complete-node-candidate/1',composition:{bytes:receiptBytes.length,sha256:sha(receiptBytes)},runtime:{version:'v24.19.0',platform:'darwin-arm64',bytes:nodeBytes.length,sha256:sha(nodeBytes)},files:files.length,CLI:'client/bin/ynx-cloud',deploymentReadEntry:'client/apps/cloud/client/deployment-command-session.mjs',commissioningEntry:'client/node_modules/@ynx-chain/wallet-auth/scripts/runtime-image-commissioning/commission.mjs',RootAdmission:false,SourceAdmission:false,NativeAdmission:false,installed:false,officialRelease:false,deployed:false};
await writeFile(join(out,'CANDIDATE.json'),JSON.stringify(manifest,null,2)+'\n');
const archive=join(out,'ynx-cloud-node24-darwin-arm64-candidate.tar.gz');
const tar=spawnSync('/usr/bin/tar',['-czf',archive,'client','FILES.json','CANDIDATE.json'],{cwd:out,encoding:'utf8',timeout:300000,maxBuffer:1024*1024,env:{PATH:'/usr/bin:/bin',COPYFILE_DISABLE:'1'}});
await writeFile(join(out,'ARCHIVE.stderr'),tar.stderr??'');
if(tar.status!==0)throw Error('Candidate archive failed; preserve partial output');
const bytes=await readFile(archive);await writeFile(join(out,'ARCHIVE.json'),JSON.stringify({path:archive,bytes:bytes.length,sha256:sha(bytes)},null,2)+'\n');
console.log(JSON.stringify({out,files:files.length,archiveBytes:bytes.length,RootAdmission:false,deployed:false}));
