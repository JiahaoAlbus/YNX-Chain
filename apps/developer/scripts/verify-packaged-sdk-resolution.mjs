import {createRequire} from 'node:module';
import {readFile,realpath,lstat} from 'node:fs/promises';
import {join,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
const callers=[['services/codeoss-service/src/original-held-session-read.mjs','original-ide-held-session-read'],['services/codeoss-service/src/original-project-reader.mjs','original-ide-admission'],['services/codeoss-service/src/original-deployment-v2-signer.mjs','original-ide-deployment-v2-source']];
const failure=()=>Object.assign(Error('The normal product contains a missing, stale or split SDK module graph.'),{code:'YNX_PRODUCT_SDK_RESOLUTION_MISMATCH'});
// Resolve public Node exports without importing any SDK module. The original
// fixed preload/image/Source guards still own all actual runtime admission.
export async function verifyPackagedSDKResolution(root){
 if(resolve(root)!==root||await realpath(root)!==root)throw failure();
 const sdk=join(root,'vendor/identity-admission');if(await realpath(sdk)!==sdk)throw failure();
 const pkg=JSON.parse(await readFile(join(sdk,'package.json')));if(pkg.name!=='@ynx-chain/wallet-auth')throw failure();
 const records=[];
 for(const [caller,subpath] of callers){
  const entry=join(root,caller),s=await lstat(entry);if(!s.isFile()||s.isSymbolicLink())throw failure();
  const exported=pkg.exports?.['./'+subpath];
  if(!exported||Object.keys(exported).some(key=>!['node','types','browser','default'].includes(key))||exported.browser!==null||exported.default!==null||typeof exported.node!=='string'||!/^\.\/src\/[A-Za-z0-9_-]+\.js$/.test(exported.node))throw failure();
  const specifier='@ynx-chain/wallet-auth/'+subpath;
  let actual;try{actual=await realpath(createRequire(entry).resolve(specifier));}catch{throw failure();}
  const expected=await realpath(join(sdk,exported.node));
  if(!actual.startsWith(sdk+sep)||actual!==expected)throw failure();
  records.push({caller,specifier,module:relative(root,actual)});
 }
 return {schema:'YNX_PRODUCT_SDK_RESOLUTION/v1',SDKPhysicalPrefix:relative(root,sdk),records,modulesExecuted:false,RootAdmission:false,SourceAdmission:false,NativeAdmission:false};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(process.argv.length!==3)throw Error('Exact packaged Developer root required');
 console.log(JSON.stringify(await verifyPackagedSDKResolution(process.argv[2])));
}
