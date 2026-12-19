// Internal Device Lab only. This stage supplies a real Electron entry, never
// identity, a signed release receipt, a service, or authority to execute.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {realpathSync,lstatSync,mkdirSync,readdirSync,readFileSync,readlinkSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {displayName,iconFile,verifyIcon} from './icon.mjs';
import {assertNativeOnlyPackageProfile,isNativeOnlyExcludedRuntime} from '../../../release-provenance.mjs';

// Use the same reviewed version as the guard that actually runs at startup.
// Never import staged JavaScript to discover a version or infer one from the app.
const guardName='src/packaged-device-lab.mjs';
const expectedGuard='0ab53f33756e0d2f889588f79950b210086fd1fb78a0d1865932d14b71f35bd7';
const guard=readFileSync(new URL('../../../../src/packaged-device-lab.mjs',import.meta.url));
if(createHash('sha256').update(guard).digest('hex')!==expectedGuard)throw Error('DEVICE_LAB_GUARD_SOURCE');
const match=/^export const deviceLabVersion='((\d+\.\d+\.\d+)-testnet\.([1-9]\d{0,5}))';$/m.exec(guard.toString('utf8'));
if(!match)throw Error('DEVICE_LAB_GUARD_VERSION');
export const [,version,shortVersion,buildNumber]=match;
export const productName='YNX Wallet Device Lab',id='com.ynxweb4.wallet.devicelab';
const metadata={name:'ynx-wallet-device-lab',productName,private:true,version,type:'module',main:'main.mjs'};
const status={publisherSignatureVerified:false,admitted:false,authority:false};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const check=(v,code)=>{if(!v)throw Object.assign(Error(code),{code});};
const exists=p=>lstatSync(p,{throwIfNoEntry:false})!==undefined;
const appDir='apps/wallet-desktop',sdkDir='packages/wallet-auth';
function stable(path,directory=false){
 check(typeof path==='string'&&resolve(path)===path&&realpathSync.native(path)===path,'DEVICE_LAB_PHYSICAL_PATH');
 const s=lstatSync(path,{bigint:true});
 check((s.mode&0o7022n)===0n&&(directory?s.isDirectory():s.isFile()&&s.nlink===1n&&s.size>0n&&s.size<=16777216n),
  'DEVICE_LAB_ENTRY_TYPE');
 return [s.dev,s.ino,s.size,s.mode,s.mtimeNs,s.ctimeNs].join(':');
}
function file(path){
 const observed=stable(path),bytes=readFileSync(path);
 check(observed===stable(path),'DEVICE_LAB_INPUT_CHANGED');
 return bytes;
}
function assets(){
 const main=file(join(import.meta.dirname,'bootstrap.mjs'));
 check(sha(main)==='dd54897af4038a6832bf03384b33b1fc1cfc9bf5fe4a1da3055a76fc10cf0c54','DEVICE_LAB_UNREVIEWED_BOOTSTRAP');
 const template=main.toString('utf8'),token='__WALLET_DEVICE_LAB_VERSION__';
 check(template.split(token).length===2,'DEVICE_LAB_VERSION_TEMPLATE');
 return {'package.json':Buffer.from(JSON.stringify(metadata)+'\n'),'main.mjs':Buffer.from(template.replace(token,version))};
}
function inputs(r){
 stable(r,true);
 check(!readdirSync(r).some(x=>/^(?:(?:default_app|app)\.asar(?:\.unpacked)?|app\.code|engine)$/i.test(x)),
  'DEVICE_LAB_OTHER_ENTRY');
 const desktop=join(r,appDir),sdk=join(r,sdkDir);
 const source=join(desktop,'src'),moduleDir=join(desktop,'node_modules/@ynx-chain');
 for(const p of [desktop,source,sdk,moduleDir])stable(p,true);
 const link=join(moduleDir,'wallet-auth');
 check(lstatSync(link).isSymbolicLink()&&readlinkSync(link)==='../../../../packages/wallet-auth'&&
       realpathSync.native(link)===sdk,'DEVICE_LAB_SDK_LINK');
 const manifest=file(join(desktop,'package.json')),m=JSON.parse(manifest);
 const sdkManifest=file(join(sdk,'package.json')),s=JSON.parse(sdkManifest);
 check(m.name==='@ynx-chain/wallet-desktop'&&m.type==='module'&&m.main==='src/main.mjs'&&
       m.devDependencies?.electron==='42.10.0'&&m.dependencies?.['@ynx-chain/wallet-auth']==='file:../../packages/wallet-auth'&&
       s.name==='@ynx-chain/wallet-auth'&&s.type==='module'&&s.exports?.['.']?.import==='./src/index.js',
       'DEVICE_LAB_PACKAGE_GRAPH');
 assertNativeOnlyPackageProfile(m,JSON.parse(file(join(source,'native-only-release-profile.json'))));
 function walk(folder,rel){
  for(const entry of readdirSync(folder,{withFileTypes:true})){
   const path=join(folder,entry.name),name=join(rel,entry.name);
   check((entry.isFile()||entry.isDirectory())&&!isNativeOnlyExcludedRuntime(name),'DEVICE_LAB_OUT_OF_SCOPE');
   check(!/^node_modules$|^package\.json$/i.test(entry.name),'DEVICE_LAB_SOURCE_SHADOW');
   if(entry.isDirectory())walk(path,name);
  }
 }
 walk(source,appDir+'/src');
 check(file(join(desktop,guardName)).equals(guard),'DEVICE_LAB_RUNTIME_VERSION_MISMATCH');
 const appFiles=[guardName,'src/main.mjs','src/preload-native.cjs','src/wallet-main-runtime.mjs','src/wallet-client-session.mjs',
   'src/wallet-client-application.mjs','src/wallet-client-intake.mjs','src/wallet-client-ledger.mjs',
   'src/features/cross-chain/cctp-history.mjs','src/features/cross-chain/cctp-readonly-recovery.mjs',
   'src/features/cross-chain/cctp-readonly-journal.mjs','native/original-auth-identity.node'];
 const sdkFiles=['src/index.js','src/original-auth-identity-fixed-native-image.js','src/original-auth-runtime-image-source-v1.js',
    'product-session-registry.json','native/original-ide-auth-runtime-manifest.json'];
 const sourceDigests=Object.fromEntries([...appFiles.map(x=>join(appDir,x)),...sdkFiles.map(x=>join(sdkDir,x))]
    .map(name=>[name,sha(file(join(r,name)))]));
 return {sourceDigests,appPackage:sha(manifest),sdkPackage:sha(sdkManifest),sdkVersion:s.version};
}
export function verifyEntry(resources){
 const data=inputs(resources),dir=join(resources,'app'),files=assets();
 stable(dir,true);
 check(isDeepStrictEqual(readdirSync(dir).sort(),Object.keys(files).sort()),'DEVICE_LAB_ENTRY_INVENTORY');
 for(const [name,bytes] of Object.entries(files))
  check(file(join(dir,name)).equals(bytes),'DEVICE_LAB_ENTRY_CHANGED');
 return {productName,version,...data,entrySHA256:sha(files['main.mjs']),metadataSHA256:sha(files['package.json']),...status};
}
export function createEntry(resources){
 const data=inputs(resources),files=assets();
 check(process.getuid()>0&&process.getuid()===process.geteuid()&&lstatSync(resources).uid===process.getuid()&&
   !exists(join(resources,'app'))&&!exists(join(dirname(resources),'_CodeSignature')),'DEVICE_LAB_FRESH_STAGE');
 const dir=join(resources,'app');
 mkdirSync(dir,{mode:0o755});
 for(const [name,bytes] of Object.entries(files)){
  writeFileSync(join(dir,name),bytes,{mode:0o644,flag:'wx',flush:true});
 }
 const report=verifyEntry(resources);
 for(const key of Object.keys(data))check(isDeepStrictEqual(data[key],report[key]),'DEVICE_LAB_SOURCE_CHANGED');
 return report;
}
export function verifyBundle(appRoot){
 const contents=join(appRoot,'Contents'),resources=join(contents,'Resources');
 const path=join(contents,'Info.plist'),exe=join(contents,'MacOS',productName);
 stable(appRoot,true);
 const plist=file(path),proc=file(exe);
 check(lstatSync(exe).mode&0o100,'DEVICE_LAB_EXECUTABLE');
 const actual=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-','--','-'],{
  input:plist,cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C',HOME:'/var/empty'},timeout:5000}));
 check(actual.CFBundleIdentifier===id&&actual.CFBundleExecutable===productName&&actual.CFBundleName===productName&&
  actual.CFBundleDisplayName===displayName&&actual.CFBundleIconFile===iconFile&&
  actual.CFBundleShortVersionString===shortVersion&&actual.CFBundleVersion===buildNumber&&
  actual.CFBundlePackageType==='APPL'&&!actual.LSUIElement&&!actual.LSBackgroundOnly,'DEVICE_LAB_IDENTITY');
 const report=verifyEntry(resources);
 const iconSHA256=verifyIcon(file(join(resources,iconFile)),file(join(resources,'apps/wallet-desktop/src/icon.png')));
 check(file(path).equals(plist)&&file(exe).equals(proc),'DEVICE_LAB_BUNDLE_CHANGED');
 return {...report,id,iconSHA256,plistSHA256:sha(plist),executableSHA256:sha(proc)};
}
if(import.meta.main)try{
 const [verb,path]=process.argv.slice(2),commands={create:createEntry,verify:verifyEntry,bundle:verifyBundle};
 check(Object.hasOwn(commands,verb)&&process.argv.length===4,'DEVICE_LAB_ENTRY_ARGUMENTS');
 console.log(JSON.stringify(commands[verb](path)));
}catch(e){
 console.error(JSON.stringify({...status,error:e.code||'DEVICE_LAB_ENTRY_INVALID'}));
 process.exitCode=2;
}
