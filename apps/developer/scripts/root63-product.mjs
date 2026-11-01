import {readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {join,dirname,resolve,relative} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {verifyPhysicalPin} from './next-product-supplier-input.mjs';
import {ownedUndefinedSymbols} from './native-macos-link-plan.mjs';
import {assertBundledSDKPublicExports} from '../desktop/identity-sdk-loader.mjs';
export const ROOT63_HANDOFF='/Volumes/西部数据/YNX-large-work/wallet-auth-owned-ci-20261026/sdk49-root14-product45-normal-builder-successor-20261101/resource8-successor/package-consumer-successor/HANDOFF.json';
const accepted={path:ROOT63_HANDOFF,bytes:12352,sha256:'5e0d8b088c572f71dd4a17bb419fac52c416f4d8c37a38712a94dce471b12666'};
const sha=b=>createHash('sha256').update(b).digest('hex');
const developer=fileURLToPath(new URL('../',import.meta.url));
async function readPin(row){await verifyPhysicalPin(row);return JSON.parse(await readFile(row.path));}
async function pin(path){const b=await readFile(path),r={path,bytes:b.length,sha256:sha(b)};await verifyPhysicalPin(r);return r;}
export async function root63Input(){
 const h=await readPin(accepted);
 if(h.schema!=='YNX_ROOT63_COMPLETE_PROJECTED_PACKAGE_CONSUMER_HANDOFF/v1'||h.sourceCommit!=='cffe0de5967bdd132a2047f474e392752ba4be1a'||h.AppBuilt!==false||h.RootAdmission!==false||h.SourceAdmission!==false)throw Error('Exact Root63 package contract required');
 for(const key of ['SOURCEFILES','sourceBundle','FUNCTION_RESULT','supplierReadback','contract','nativeStageSuccessor','completePrefix','sourceComposition','projection','runtimeInventory','binding','codePins','actualProjectionReadback','consumer9','normalManifest','normalPlan','normalEntry','copyEntry','postNestedFinalizer','postNestedContract'])await verifyPhysicalPin(h[key]);
 const inventory=JSON.parse(await readFile(h.SOURCEFILES.path));
 for(const row of inventory.files)await verifyPhysicalPin(row);
 const consumer=JSON.parse(await readFile(h.consumer9.path));
 for(const row of consumer.sourceInputs??consumer.files??[])await verifyPhysicalPin(row);
 const projectionReadback=JSON.parse(await readFile(h.actualProjectionReadback.path)),code=JSON.parse(await readFile(h.codePins.path));
 const packagePin=code.files.find(row=>row.path==='package.json');
 if(!packagePin)throw Error('Root63 SDK package pin missing');
 const packagePath=join(projectionReadback.prefix,'package.json');await verifyPhysicalPin({...packagePin,path:packagePath});
 assertBundledSDKPublicExports(JSON.parse(await readFile(packagePath)));
 return h;
}
export function assertRoot63Completion(e,o,h){
 const r=h.sourceRoles,names=['clone-exact-native-source','checkout-exact-native-source','cold63-normal-native','normal-current-P03-main.m','normal-current-P03-ynx-wallet-admission-parent.m','strict-root63-Cocoa-link','helper13-normal'];
 if(e.schema!=='YNX_IDE_ROOT63_COLD_NORMAL_EXECUTION/v1'||e.complete!==true||e.error!==null||e.sourceRoles?.native!==r.NativeCompiler||e.sourceRoles?.publicSDK!==r.SDKPublic||e.sourceRoles?.P03Native!==r.P03MainAndConsumer9||JSON.stringify(e.results?.map(x=>x.name))!==JSON.stringify(names)||e.results.some(x=>x.status!==0||x.signal!==null))throw Error('Root63 complete same-attempt journal required');
 if(o.schema!=='YNX_IDE_ROOT63_COLD_NORMAL_OUTPUTS/v1'||o.nativeSourceCommit!==r.NativeCompiler||o.publicSDKSourceCommit!==r.SDKPublic||o.P03NativeSourceCommit!==r.P03MainAndConsumer9||o.NativeRuntime?.length!==9||o.compiledByThisInvocation!==true||o.originalAuthComponentNotUsedAsBuildOutput!==true)throw Error('Root63 complete matching outputs required');
}
export async function runRoot63(mode){
 if(!['--plan','--execute'].includes(mode))throw Error('Use --plan or --execute');const h=await root63Input();
 // Original pinned normal entry enforces fresh outputs, original cold receipt,
 // exact consumer9, source Git, strict Cocoa, helper and actual output journals.
 return execFileSync(h.normalCLI[0],[h.normalEntry.path,mode],{stdio:'inherit',env:process.env});
}
async function complete(h){
 const e=JSON.parse(await readFile(h.normalOutputContract.execution)),o=JSON.parse(await readFile(h.normalOutputContract.outputs));assertRoot63Completion(e,o,h);
 const contract=await readPin(h.postNestedContract),cold=await readPin(o.coldRecord);
 const verifier=await import(pathToFileURL(h.postNestedFinalizer.path));verifier.inspectColdRecordDATA(cold,contract);
 for(const row of [...o.NativeRuntime,o.CocoaExecutable,o.helper])await verifyPhysicalPin(row);
 return {e,o,cold};
}
export async function adoptRoot63({workRoot,binary,minimumOS,sourceCommit,sourceRoot,execute}){
 const h=await root63Input(),{e,o,cold}=await complete(h),consumer=JSON.parse(await readFile(h.consumer9.path));
 for(const row of consumer.sourceInputs){const marker='apps/developer/desktop/macos/',at=row.path.indexOf(marker);if(at<0)throw Error('Root63 consumer path differs');await verifyPhysicalPin({...row,path:join(sourceRoot,row.path.slice(at))});}
 const undefinedText=execFileSync('/usr/bin/nm',['-u',o.CocoaExecutable.path],{encoding:'utf8'});if(ownedUndefinedSymbols(undefinedText).length)throw Error('Root63 Cocoa owned symbols unresolved');
 const appCommands=e.results.filter(x=>/^normal-current-P03-|^strict-root63-Cocoa-link$/.test(x.name)).map(x=>({tool:x.argv[0],argv:x.argv.slice(1)}));
 const plan={schema:'YNX_IDE_CURRENT_PRODUCT_QA_LINK_PLAN/v1',variant:'ROOT63_RESOURCE8',sourceCommit,compiledSource:{commit:h.sourceRoles.NativeCompiler},SDKSourceCommit:h.sourceRoles.SDKPublic,root63Handoff:accepted,minimumOS,workRoot,binary,commands:[...cold.commands,...appCommands],inputs:cold.sourceInputs.map(row=>({...row,relativePath:relative(cold.sourceRoot,row.path)})),coldRecord:o.coldRecord,sourceRoles:h.sourceRoles,RootAdmission:false,SourceAdmission:false,NativeAdmission:false};
 await mkdir(workRoot,{mode:0o700});await writeFile(join(workRoot,'plan.json'),JSON.stringify(plan,null,2)+'\n',{flag:'wx'});
 if(!execute)return plan;
 if(!binary.endsWith('/Contents/MacOS/YNXDeveloper'))throw Error('Exact normal App binary required');
 const app=binary.slice(0,-'/Contents/MacOS/YNXDeveloper'.length),native=join(app,'Contents/Resources/code/apps/developer/apps/wallet-desktop/native');
 async function clone(row,to){await verifyPhysicalPin(row);await mkdir(dirname(to),{recursive:true});await copyFile(row.path,to,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE);await verifyPhysicalPin({...row,path:to});}
 await clone(o.CocoaExecutable,binary);await clone(o.helper,join(app,'Contents/Resources/code/apps/developer/helper/YNXIdentityReceiver'));
 const names=['original-auth-identity.node',...['libssl.3.dylib','libcrypto.3.dylib','libuv.1.dylib','LIBUV-LICENSE-docs.txt','LIBUV-LICENSE-extra.txt','LIBUV-LICENSE.txt','OPENSSL-AUTHORS.md','OPENSSL-LICENSE.txt'].map(x=>'original-auth-runtime-libs/'+x)];
 const seen=new Set();for(const row of o.NativeRuntime){const rel=relative(dirname(cold.image.path),row.path);if(!names.includes(rel)||seen.has(rel))throw Error('Root63 native output escaped or duplicated');seen.add(rel);await clone(row,join(native,rel));}
 if(seen.size!==9)throw Error('Exact nine native assets required');
 await writeFile(join(workRoot,'undefined.txt'),undefinedText,{flag:'wx'});await writeFile(join(workRoot,'execution.json'),JSON.stringify({sourceCommit,complete:true,ownedUndefined:[],binarySHA256:o.CocoaExecutable.sha256,compiledNativeSource:h.sourceRoles.NativeCompiler,sourceRoles:h.sourceRoles,coldRecord:o.coldRecord,RootAdmission:false,SourceAdmission:false,NativeAdmission:false},null,2)+'\n',{flag:'wx'});
 return {staged:true,binary,sourceCommit};
}
export async function copyRoot63(app){const h=await root63Input();return JSON.parse(execFileSync(h.normalCLI[0],[h.copyEntry.path,app],{encoding:'utf8',env:process.env,maxBuffer:4*1024**2}));}
export async function finalizeRoot63(app){const h=await root63Input(),{o}=await complete(h);execFileSync(h.normalCLI[0],[h.postNestedFinalizer.path,app,o.coldRecord.path,h.postNestedContract.path],{stdio:'inherit',env:process.env});}
export async function root63SourceRoles(app,sourceCommit,sourceTree){
 const h=await root63Input(),{o}=await complete(h),p=JSON.parse(await readFile(join(app,'Contents/Resources/native-link/plan.json')));
 if(p.variant!=='ROOT63_RESOURCE8'||p.root63Handoff?.sha256!==accepted.sha256||p.sourceCommit!==sourceCommit||p.SDKSourceCommit!==h.sourceRoles.SDKPublic||p.coldRecord?.sha256!==o.coldRecord.sha256)throw Error('Root63 packaged source role differs');
 const git=a=>execFileSync('/usr/bin/git',a,{cwd:developer,encoding:'utf8'}).trim();if(git(['rev-parse','HEAD'])!==sourceCommit||git(['rev-parse','HEAD^{tree}'])!==sourceTree||git(['status','--porcelain','--untracked-files=no']))throw Error('Root63 current source differs');
 const binding=join(app,'Contents/Resources/code/apps/developer/identity-sdk-projection-binding.json');await verifyPhysicalPin({...h.binding,path:binding});
 return {schema:'YNX_IDE_CURRENT_PACKAGE_SOURCE_ROLES/v1',applicationSourceCommit:sourceCommit,assembledSourceCommit:sourceCommit,compiledNativeSourceCommit:h.sourceRoles.NativeCompiler,SDKResourceSourceCommit:h.sourceRoles.SDKPublic,consumerVariantSourceCommit:h.sourceRoles.P03MainAndConsumer9,sourceVariant:'SDK49-IDE-ROOT63-SOURCE-ARCHIVE-RUNTIME/v1',originalNativeReceiptsPreserved:true,RootAdmission:false,SourceAdmission:false,NativeAdmission:false};
}
