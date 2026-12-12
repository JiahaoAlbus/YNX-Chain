// Owned normal Cloud consumer composition. Supplier and live source trees are
// read-only. This installs the complete fixed package, not an Auth test shim.
import {mkdir,cp,readFile,writeFile,realpath,readdir,access} from 'node:fs/promises';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {composeNormalAuthClosure} from './normal-auth-source-composition.mjs';

if(![5,6,7].includes(process.argv.length))throw Error('CLOUD_SOURCE FIXED_SDK_INTAKE FRESH_OUTPUT [FIXED_FINITE_GET_CLOSURE [FIXED_REQUEST_CONTEXT_SUCCESSOR]] required');
const [cloud,sdk]=await Promise.all(process.argv.slice(2,4).map(p=>realpath(p)));
const requested=resolve(process.argv[4]);
const out=join(await realpath(resolve(requested,'..')),relative(resolve(requested,'..'),requested));
const contains=(parent,child)=>{const p=relative(parent,child);return p===''||p!=='..'&&!p.startsWith('../')&&!isAbsolute(p);};
if([cloud,sdk].some(source=>contains(source,out)||contains(out,source)))throw Error('Fresh output overlaps original source/supplier');
const sha=b=>createHash('sha256').update(b).digest('hex');
const pin=async path=>{const b=await readFile(path);return {path,bytes:b.length,sha256:sha(b)};};
let closure;
try{closure=await readFile(join(sdk,'HANDOFF.json'));}catch(e){if(e.code!=='ENOENT')throw e;}
if(closure&&JSON.parse(closure).kind==='AUTH_CLOUD_IDE_NORMAL_SOURCE_COMPOSITION/v1'){
  const result=await composeNormalAuthClosure({cloud,supplier:sdk,out,handoffRaw:closure,finiteGetSupplier:process.argv[5],finiteGetContextSupplier:process.argv[6]});
  await new Promise(done=>process.stdout.write(JSON.stringify(result)+'\n',done));
  process.exit(0);
}
if(process.argv[5])throw Error('Finite GET requires the fixed original normal Source closure');
const manifestPath=join(sdk,'NORMAL_INSTALL_MANIFEST.json');
const manifestRaw=await readFile(manifestPath);
const fixed={
  '41ed013c770680cc17276271b121cb268e4e5f1f80dbaa0a2e00f083aa196c57':{auth:27,core:15,binary:0,rows:47},
  '33288016e88216610572b474e16d97abb153c58824a2372420bd4679ec8be3b9':{auth:28,core:16,binary:9,rows:61},
}[sha(manifestRaw)];
if(!fixed)throw Error('Fixed normal intake manifest differs');
const manifest=JSON.parse(manifestRaw);
if((manifest.AuthProductionGoLeaves??manifest.Source13ProductionGo)!==fixed.auth||(manifest.CoreProductionLeaves??manifest.CoreProductionGo)!==fixed.core||(manifest.BinaryProductionGo??0)!==fixed.binary||manifest.installRows.length!==fixed.rows)throw Error('Incomplete original Auth/Core package');
const supplierRoot=await realpath(manifest.normalRoot);
const baseline=fixed.binary?await realpath(manifest.P04ReferenceRoot):cloud;
if(!contains(sdk,supplierRoot))throw Error('Normal package is outside fixed intake');
const rows=[];
for(const row of manifest.installRows){
  const target=resolve(supplierRoot,row.target);
  if(!contains(supplierRoot,target))throw Error('Invalid supplier target');
  const actual=await pin(target);
  if(actual.bytes!==row.after.bytes||actual.sha256!==row.after.sha256)throw Error('Prepared supplier bytes differ: '+row.target);
  let before=null;try{before=await pin(join(baseline,row.target));}catch(e){if(e.code!=='ENOENT')throw e;}
  const same=p=>p&&before&&p.bytes===before.bytes&&p.sha256===before.sha256;
  if(!same(row.after)&&!(row.expectedBefore===null&&before===null)&&!same(row.expectedBefore))throw Error('Original consumer CAS drift: '+row.target);
  rows.push({target:row.target,before,after:actual});
}
await mkdir(out,{recursive:false,mode:0o700});
await cp(supplierRoot,out,{recursive:true});
for(const name of ['go-cache','go-module-cache','tmp','bin','evidence'])await mkdir(join(out,name),{recursive:false,mode:0o700});
let moduleCache=join(sdk,'go-module-cache');
try{await access(moduleCache);}catch{moduleCache=join(baseline,'go-module-cache');await access(moduleCache);}
await cp(moduleCache,join(out,'go-module-cache'),{recursive:true});
for(const name of ['internal/cloud','apps/cloud/cmd/ynx-cloudd','apps/cloud/sdk','apps/cloud/client']){
  await mkdir(resolve(join(out,name),'..'),{recursive:true});
  await cp(join(cloud,name),join(out,name),{recursive:true,filter:p=>!p.split('/').includes('node_modules')});
}
// Reuse only the already installed public DATA dependency. No npm/install or
// new native-runtime selection is performed during this Go composition.
const publicDep='node_modules/@ynx-chain/open-protocol';
await mkdir(join(out,'apps/cloud/client/node_modules/@ynx-chain'),{recursive:true});
await cp(join(cloud,'apps/cloud/client',publicDep),join(out,'apps/cloud/client',publicDep),{recursive:true});
await mkdir(join(out,'supplier-provenance'),{recursive:true});
for(const name of ['NORMAL_INSTALL_MANIFEST.json','MODULE_DELTAS.json','GO_NORMAL_COMPOSITION_RESULT.json','INSTALL_NOTES.md'])await cp(join(sdk,name),join(out,'supplier-provenance',name));
for(const row of rows){const installed=await pin(join(out,row.target));if(installed.bytes!==row.after.bytes||installed.sha256!==row.after.sha256)throw Error('Consumer installation mismatch: '+row.target);}
const sourcePins=[];
async function inventory(name){for(const item of (await readdir(join(out,name),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
  const path=join(name,item.name);
  if(item.isDirectory())await inventory(path);
  else if(item.isFile()){const p=await pin(join(out,path));sourcePins.push({relative:path,bytes:p.bytes,sha256:p.sha256});}
  else throw Error('Unexpected nonregular copied source');
}}
for(const name of ['internal','apps/cloud'])await inventory(name);
const receipt={schema:'ynx-cloud-original-auth-v2-normal-composition/v1',cloudSource:cloud,CASBaseline:baseline,supplier:sdk,supplierManifest:await pin(manifestPath),supplierModuleDeltas:await pin(join(sdk,'MODULE_DELTAS.json')),supplierCompile:await pin(join(sdk,'GO_NORMAL_COMPOSITION_RESULT.json')),authGo:fixed.auth,coreGo:fixed.core,binaryGo:fixed.binary,installRows:rows,sourcePins,modules:await Promise.all(['go.mod','go.sum'].map(name=>pin(join(out,name)))),tags:['cloud_auth_v2',...(fixed.binary?['cloud_http_v5']:[])],toolchain:'go1.26.10',cache:{GOCACHE:join(out,'go-cache'),GOMODCACHE:join(out,'go-module-cache'),GOTMPDIR:join(out,'tmp'),TMPDIR:join(out,'tmp')},SQLExecuted:false,RootAdmission:false,SourceAdmission:false,NativeV5Qualified:false,installedProduct:false,deployed:false};
await writeFile(join(out,'CLOUD_AUTH_V2_COMPOSITION.json'),JSON.stringify(receipt,null,2)+'\n');
process.stdout.write(JSON.stringify({out,authGo:fixed.auth,coreGo:fixed.core,binaryGo:fixed.binary,sourceFiles:sourcePins.length,manifestSHA256:sha(manifestRaw)})+'\n');
