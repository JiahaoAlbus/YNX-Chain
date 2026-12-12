// Fresh production dependency composition only. Never opens Host/Native,
// requests accounts or grants Source. Uses the complete published SDK archive.
import {readFile,writeFile,mkdir,copyFile,realpath} from 'node:fs/promises';
import {join,dirname,relative,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

if(process.argv.length!==6)throw Error('CLOUD_SOURCE SDK_FINAL_DIR PRODUCTION_LOCK FRESH_OUTPUT required');
const [cloud,supplier,lock]=await Promise.all(process.argv.slice(2,5).map(p=>realpath(p)));
const requested=process.argv[5];if(!isAbsolute(requested))throw Error('Absolute fresh output required');
const out=join(await realpath(dirname(requested)),requested.split('/').at(-1));
const contains=(a,b)=>{const r=relative(a,b);return r===''||r!=='..'&&!r.startsWith('../')&&!isAbsolute(r);};
if([cloud,supplier].some(p=>contains(p,out)||contains(out,p)))throw Error('Output overlaps original source/supplier');
const hash=b=>createHash('sha256').update(b).digest('hex');
async function checked(path,pin){const b=await readFile(path);if(b.length!==pin.bytes||hash(b)!==pin.sha256)throw Error('Fixed dependency differs: '+path);return b;}
const raw=await readFile(join(supplier,'HANDOFF.json')),h=JSON.parse(raw);
const identity=hash(raw);let sdkPin,lockPin;
if(raw.length===1918&&identity==='776f2cdcb0115168158173156a4d642f57579f1c5d5bb2cad0e146008e062615'){
 sdkPin=h.actualSDK;lockPin={bytes:52410,sha256:'65a292e59c914e242e07ca3fc7d65a5225d16553741161bcfec20de30a4d5672'};
 await checked(h.functionResult.path,h.functionResult);await checked(h.readback.path,h.readback);await checked(h.CIStatus.path,h.CIStatus);
}else if(raw.length===3061&&identity==='e1e22983b2cec73b97643dd6068a17b273b23d6c611b81f46d709867b0636fdd'){
 sdkPin=h.tgz;lockPin={bytes:52332,sha256:'8a44f95d67f3f50ffffe6e8c6af611388bd657524f87afe5d684b5a30ed70fa6'};
 for(const p of [h.sourceFiles,h.P03ActualIntake,h.CI.raw,h.wholeReadback])await checked(p.path,p);
}else if(raw.length===1878&&identity==='68bb2ed6295058572fead01bb32f9b2d2599677d6ab046ad51f29940339b5065'){
 sdkPin=h.tgz;lockPin={bytes:52332,sha256:'8e5423f7e188793cb04b4f102be664ea2d73374b3576d9ebf33a9edda1c02b1e'};
 for(const p of [h.zip,h.wholeIndependentReadback])await checked(p.path,p);
}else if(raw.length===12843&&identity==='f0d51691040a7d756ba6bd1f5a726d7c6fbedb06ca04cfb877c795da28b76ae2'){
 const hostedRoot=join(supplier,'parent-publication/ci-branch-alignment-successor');
 const hosted=JSON.parse(await readFile(join(hostedRoot,'HOSTED_WHOLE_READBACK.json')));
 if(hosted.sourceCommit!=='7754a657dab6123b98ab4079dfedfdc8c3e47874'||hosted.CI!==42365123710||hosted.members!==1164||hosted.archiveBytes!==9392779||hosted.archiveSHA256!=='9f4bc4a012672cd0a3095a92673ab03de2ed85cb210037faa81f7fe094b84a76')throw Error('Fixed hosted receiver SDK differs');
 sdkPin={path:join(hostedRoot,'hosted-artifact/canonical-common-source-package/ynx-chain-wallet-auth-1.3.0-pq.3.32-auth.49.tgz'),bytes:9392779,sha256:'9f4bc4a012672cd0a3095a92673ab03de2ed85cb210037faa81f7fe094b84a76'};
 lockPin={bytes:52332,sha256:'f52480ce5f7c44cd4220114d5a094a62b51bf898f99ec9739567c580c1cf155e'};
 for(const p of h.refs)await checked(p.path,p);
 h.sourceCommit=hosted.sourceCommit;
}else if(raw.length===3605&&identity==='91629fa954f7dc3165ae3c80c1f459aac644c0f8bd391b0ce9151933d36699b1'){
 if(h.schema!=='SDK_MATCHED_TLS_WPR_NORMAL_CONSUMPTION_V1'||h.sourceCommit!=='0184d14539df29ae71d834e85b194f53d8e0b975'||h.CI.run!==42379031438||h.CI.conclusion!=='success'||h.packageProvenance!=='LOCAL_NORMAL_ARCHIVE_ALL1233_MEMBERS_MATCH_FINAL_GIT_AND_LOCKED_ORIGINALS')throw Error('Fixed TLS/WPR same-cohort SDK differs');
 for(const p of h.refs)await checked(p.path,p);
 sdkPin=h.refs.find(p=>p.path.endsWith('/ynx-chain-wallet-auth-1.3.0-pq.3.32-auth.49.tgz'));
 if(!sdkPin||sdkPin.bytes!==9446917||sdkPin.sha256!=='c93d151e15aa08b41a9bc144de89003248674af62a1e7f1c1a05f254160c7485')throw Error('Fixed TLS/WPR archive differs');
 lockPin={bytes:52332,sha256:'e656e2e749ea0060df1d398f9bb38f541bee5f68b000e8b7ed94cab4f6a96eed'};
}else if(raw.length===9572&&identity==='f675a0efc4208303e69214a52f86335dbef4e5053f0674a240cfed9c15db047e'){
 if(h.schema!=='YNX_BROWSER_POLICY_REFERENCE_NORMAL_PUBLISHED_HANDOFF_V1'||h.sourceCommit!=='03cf65963980eecd1c009e652fd3ca4169be58ac'||h.tree!=='ad74cab3d9c6669605b5d6e3c802bbc3a11c868d'||h.CI.run!==42443747501||h.CI.job!==128618229925||h.CI.conclusion!=='SUCCESS'||h.packageProof.members!==1304||!h.packageProof.allMatch)throw Error('Fixed published browser SDK cohort differs');
 for(const p of [h.ZIP,...h.references])await checked(p.path,p);
 sdkPin=h.tgz;
 if(sdkPin.bytes!==9561938||sdkPin.sha256!=='c14ea672d3a9820d381b8b6050e37ac1d53b1b1128c49459965ea3cbab0d622e')throw Error('Fixed published browser SDK archive differs');
 const proofPin=h.references.find(p=>p.path.endsWith('/PACKED_READBACK.json'));
 if(!proofPin)throw Error('Original whole package proof not supplied');
 const proof=JSON.parse(await checked(proofPin.path,proofPin));
 if(proof.commit!==h.sourceCommit||proof.run!==h.CI.run||proof.job!==h.CI.job||proof.members!==1304||proof.ordinaryMembers!==938||proof.bundledMembers!==366||!proof.allOrdinaryGitSourceBytesAndExecModesMatch||!proof.allBundleArchiveSHA512BytesModesMatch||proof.sha256!==sdkPin.sha256)throw Error('Fixed published whole package readback differs');
 lockPin={bytes:52332,sha256:'bcc6274a8cf0000dcd76a4be3638a892891c70f6dfc46d50016f3755d590c65f'};
 h.packageProvenance='HOSTED_ACTIONS_NORMAL_ARCHIVE_ALL1304_MEMBERS_MATCH_GIT_AND_LOCKED_ORIGINALS';
 h.hostedArtifact={downloadedAndReadBack:true};
}else throw Error('Fixed normal SDK handoff not recognized');
const sdk=await checked(sdkPin.path,sdkPin);
const protocol=await checked(join(cloud,'apps/cloud/client/vendor/ynx-chain-open-protocol-0.0.0-dev.4.tgz'),{bytes:52065,sha256:'bce32fba92e8d0da88ef3776e7c0b22b69b0241b0790c7b2723c85787bc0f082'});
const lockRaw=await checked(lock,lockPin),profile=JSON.parse(lockRaw);
if(profile.lockfileVersion!==3||Object.values(profile.packages).some(p=>p.dev))throw Error('Production-only lock required');
await mkdir(out,{recursive:false,mode:0o700});
for(const n of ['vendor','evidence','tmp'])await mkdir(join(out,n),{mode:0o700});
await writeFile(join(out,'vendor/wallet-auth-current.tgz'),sdk);await writeFile(join(out,'vendor/open-protocol.tgz'),protocol);
const root=profile.packages[''];
await writeFile(join(out,'package.json'),JSON.stringify({name:root.name,version:root.version,private:true,type:'module',dependencies:root.dependencies},null,2)+'\n');
await writeFile(join(out,'package-lock.json'),lockRaw);
const sourcePins=[];
for(const r of ['apps/cloud/client/file-session-v2-client.mjs','apps/cloud/client/file-session-v2-server.mjs','apps/cloud/client/file-session-v2-server-entry.mjs','apps/cloud/client/cloud.mjs','apps/cloud/client/object-client.mjs','apps/cloud/client/download-original.mjs','apps/cloud/client/session-file.mjs','apps/cloud/client/link-workflow.mjs','apps/cloud/client/deployment-client.mjs','apps/cloud/client/deployment-v2-client.mjs','apps/cloud/client/deployment-v2-launcher.mjs','apps/cloud/client/deployment-command-session.mjs','apps/cloud/client/deployment-workflow.mjs','apps/cloud/client/deployment-observation.mjs','apps/cloud/client/deployment-usage-data.mjs','apps/cloud/client/deployment-v2-bridge.mjs','apps/cloud/client/README.md','apps/cloud/client/deployment-v2-supplier.json','apps/cloud/sdk/index.js','apps/cloud/sdk/index.d.ts','apps/cloud/sdk/package.json']){
 const p=join(out,r);await mkdir(dirname(p),{recursive:true});await copyFile(join(cloud,r),p);
 const bytes=await readFile(p);sourcePins.push({relative:r,bytes:bytes.length,sha256:hash(bytes)});
}
for(const n of ['empty-user.npmrc','empty-global.npmrc'])await writeFile(join(out,n),'');
const cache=process.env.YNX_CLOUD_BUILD_NPM_CACHE?await realpath(process.env.YNX_CLOUD_BUILD_NPM_CACHE):join(out,'npm-cache');
const args=['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund','--offline','--cache',cache,'--userconfig',join(out,'empty-user.npmrc'),'--globalconfig',join(out,'empty-global.npmrc')];
const env={PATH:dirname(process.execPath)+':'+(process.env.PATH??'/usr/bin:/bin'),TMPDIR:join(out,'tmp')};
const run=spawnSync('npm',args,{cwd:out,env,encoding:'utf8',timeout:300000,maxBuffer:4*1024*1024});
await writeFile(join(out,'evidence/npm.stdout'),run.stdout??'');await writeFile(join(out,'evidence/npm.stderr'),run.stderr??'');
const receipt={schema:'ynx-cloud-current-sdk-production-composition/1',cloudSource:cloud,supplierHandoff:{bytes:raw.length,sha256:hash(raw)},actualSDK:sdkPin,packageProvenance:h.packageProvenance??'original supplier archive',hostedArtifactDownloaded:h.hostedArtifact?.downloadedAndReadBack??null,sourceCommit:h.sourceCommit,productionLock:{bytes:lockRaw.length,sha256:hash(lockRaw)},sourcePins,node:{path:process.execPath,version:process.version,ABI:process.versions.modules,openssl:process.versions.openssl},npm:{command:['npm',...args],exit:run.status,error:run.error?.message??null,cache,omitDev:true,ignoreScripts:true,borrowedNodeModules:false},RootAdmission:false,SourceAdmission:false,HostStarted:false,NativeLoaded:false,deployed:false};
await writeFile(join(out,'CLOUD_CURRENT_SDK_COMPOSITION.json'),JSON.stringify(receipt,null,2)+'\n');
if(run.status!==0)throw Error('Normal production dependency install failed; preserve exact fresh output evidence');
process.stdout.write(JSON.stringify({out,source:h.sourceCommit,node:process.version,RootAdmission:false})+'\n');
