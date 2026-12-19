// macOS development launcher. Preserve upstream archives and signed products.
// Only a new current-device local QA copy receives an ad-hoc resource seal.
import {sealDevelopmentLauncher} from './qa-mac/local-seal.mjs';
import {encodeObservationProfile} from '../src/isolated-loopback-read.mjs';
// No publisher identity, provider, release receipt, notarization or update.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, realpathSync, rmSync, writeFileSync
} from 'node:fs';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {installDevNativeComponent} from './install-dev-native-component.mjs';
import {installWalletCurrentAuthClosure,currentDeviceFiles} from './auth-service/delta/current-device/closure.mjs';
import {installWalletAuthClosure,installWalletClientAuthClosure} from './install-wallet-auth-closure.mjs';
import {assertNativeOnlyPackageProfile,isNativeOnlyExcludedRuntime} from './release-provenance.mjs';

const source=fileURLToPath(new URL('../',import.meta.url));
const sdkSource=path.resolve(source,'../../packages/wallet-auth');
const peers=['@ynx/batch-v01-candidate','@ynx-chain/open-protocol','@noble/post-quantum','@noble/ciphers'];
const electronVersion='42.10.0';
const electronFile='electron-v'+electronVersion+'-darwin-arm64.zip';
// electron@42.10.0/checksums.json. Use an offline distribution, never a developer's dist/.
const electronSha256='89713813621bfcc60fdb8eaba13b6ca42ea859721f65273370228174146f546c';
const sha256=data=>createHash('sha256').update(data).digest('hex');
const json=file=>JSON.parse(readFileSync(file,'utf8'));

function pinnedJson(file,digest){
  const data=readFileSync(file);
  if(sha256(data)!==digest)throw Error('QA input digest mismatch: '+file);
  return JSON.parse(data);
}

function readLocks(runtime,sdk){
  const appLock=pinnedJson(path.join(runtime,'package-lock.json'),'f1cfa2d2d6ca87020d2769f747a771578eb457bb9f4400aa85c6fc437a43cd01');
  const authLock=pinnedJson(path.join(sdk,'package-lock.json'),'247fc1a318365260c735c0351a6d0c21303078af11aad49a868a9f4ff952e2ed');
  const app=json(path.join(runtime,'package.json'));
  const auth=json(path.join(sdk,'package.json'));
  if(app.version!==appLock.version || app.devDependencies.electron!==electronVersion ||
     auth.version!==authLock.version || auth.version!==appLock.packages['../../packages/wallet-auth'].version ||
     app.dependencies[auth.name]!=='file:../../packages/wallet-auth')throw Error('QA version mismatch');
  return authLock.packages;
}

// fs.readdirSync({recursive:true}) can descend into directory symlinks
// before a caller can check them. Visit only ordinary directories.
function *filesIn(root,subdir=''){
  for(const entry of readdirSync(path.join(root,subdir),{withFileTypes:true})){
    const file=path.join(subdir,entry.name);
    if(entry.isDirectory())yield* filesIn(root,file);
    else yield file;
  }
}

// Cover the complete SDK49 five-package manifest, plus the separate v5
// open-protocol peer. Match paths and bytes, including undeclared extras.
export function checkQaSdkBytes(sdk){
  const manifest=pinnedJson(path.join(source,'scripts/wallet-auth-sdk49-runtime-dependencies.json'),
    '501871e35c4a625dcdcf5801d1925646a09518889d06d67065e657a02a5d6535');
  const inventory=new Map(manifest.files.map(row=>[row.path,row]));
  const protocol='@ynx-chain/open-protocol';
  const tree=createHash('sha256');
  for(const [name,version] of Object.entries({[protocol]:'0.0.0-dev.4',...manifest.versions})){
    const base=path.join(sdk,'node_modules',name);
    if(realpathSync(base)!==path.join(realpathSync(sdk),'node_modules',name))
      throw Error('QA package identity mismatch: '+name);
    for(const file of [...filesIn(base)].sort()){
      const filename=path.join(base,file);
      const stat=lstatSync(filename);
      if(!stat.isFile()||stat.nlink!==1)throw Error('QA package requires a regular file: '+file);
      const hash=sha256(readFileSync(filename));
      if(name===protocol){
        tree.update(JSON.stringify([file,hash])+'\n');
      }else{
        const key=name+'/'+file;
        const row=inventory.get(key);
        if(!row||stat.size!==row.bytes||hash!==row.sha256)throw Error('QA package content mismatch: '+key);
        inventory.delete(key);
      }
    }
    const pkg=json(path.join(base,'package.json'));
    if(pkg.name!==name||pkg.version!==version)throw Error('QA package identity mismatch: '+name);
    // Sorted relative path and SHA-256 per file from the lock's sha512-verified tgz.
    if(name===protocol&&tree.digest('hex')!=='da313b5205e8bff70bb781d7e2699338f908d875c0aa736b562c12ae43252888')
      throw Error('QA package content mismatch: '+protocol);
  }
  if(inventory.size)throw Error('Missing QA SDK file: '+inventory.keys().next().value);
}

function ci(cwd,includeDev=false){
  execFileSync('npm',['ci','--offline',includeDev?'--include=dev':'--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{
    cwd,stdio:'inherit',env:{PATH:process.env.PATH,HOME:homedir(),npm_config_cache:process.env.npm_config_cache||path.join(homedir(),'.npm'),
      npm_config_userconfig:'/dev/null',npm_config_globalconfig:path.join(cwd,'.qa-no-global-npmrc')}
  });
}

function installPeers(sdk,scratch,lock){
  // The SDK declares the PQ implementations as dev/optional peers, but
  // session-proof-v4/v5 import them on startup. Use an independent npm ci
  // so neither the caller's node_modules nor other dev packages get shipped.
  for(const file of ['package.json','package-lock.json'])cpSync(path.join(sdk,file),path.join(scratch,file));
  for(const name of peers){
    const info=lock['node_modules/'+name];
    if(!info.resolved.startsWith('file:'))continue;
    const file=info.resolved.slice(5);
    const archive=path.join(sdkSource,file);
    if(!existsSync(archive))continue; // npm ci can also read by integrity from its local cache.
    const data=readFileSync(archive);
    if('sha512-'+createHash('sha512').update(data).digest('base64')!==info.integrity)
      throw Error('SDK archive mismatch: '+file);
    mkdirSync(path.dirname(path.join(scratch,file)),{recursive:true});
    writeFileSync(path.join(scratch,file),data,{flag:'wx'});
  }
  ci(scratch,true);
  for(const peer of peers){
    const key='node_modules/'+peer;
    cpSync(path.join(scratch,key),path.join(sdk,key),{recursive:true,errorOnExist:true,force:false});
  }
  checkQaSdkBytes(sdk);
}

function electronArchive(){
  const dir=process.env.electron_config_cache||path.join(homedir(),'Library/Caches/electron');
  const cached=readdirSync(dir,{withFileTypes:true}).filter(e=>e.isDirectory())
    .map(e=>path.join(dir,e.name,electronFile)).filter(file=>existsSync(file));
  if(cached.length!==1)throw Error('Specify one cached '+electronFile+' as the second argument');
  return cached[0];
}

export function checkQaLinks(resources){
  const root=realpathSync(resources);
  for(const file of filesIn(root)){
    const link=path.join(root,file);
    if(!lstatSync(link).isSymbolicLink())continue;
    if(path.isAbsolute(readlinkSync(link))||!realpathSync(link).startsWith(root+path.sep))
      throw Error('QA bundle depends on external link: '+link);
  }
}

// Check the files actually copied, including the development bundle that does
// not use electron-builder's afterPack hook.
export function verifyQaScope(runtime){
  for(const file of readdirSync(path.join(runtime,'src'),{recursive:true})){
    if(isNativeOnlyExcludedRuntime('apps/wallet-desktop/src/'+file))throw Error('Out-of-scope runtime file: '+file);
  }
  for(const file of ['preload-native.cjs','native-receive-code-ui.mjs','native-payment-recipient-ui.mjs',
    'native-recipient-camera-ui.mjs','native-recipient-scan-ui.mjs','original-network-fields.mjs',
    'original-journal-validation.mjs','evm-original-read.mjs','legacy-records-ui.mjs','local-transfer-draft.mjs',
    'wallet-client-application.mjs','wallet-client-intake.mjs','wallet-client-intake-ui.mjs','wallet-client-ledger.mjs',
    'isolated-loopback-read.mjs','isolated-ledger.mjs','wallet-client-review.mjs','wallet-confirmation-key.mjs','wallet-confirmation-proof.mjs','wallet-main-runtime.mjs','wallet-client-session.mjs',
    'wallet-v4-management.mjs','wallet-v4-management-ui.mjs','wallet-local-inbox.mjs',
    'pq-local-recovery-ui.mjs','pq-local-recovery.mjs','local-wallet-records-ui.mjs','wallet-local-records.mjs','wallet-runtime-readiness.mjs',
    'features/cross-chain/cctp-history.mjs','features/cross-chain/cctp-readonly-recovery.mjs',
    'features/cross-chain/cctp-readonly-journal.mjs']){
    if(!lstatSync(path.join(runtime,'src',file)).isFile())throw Error('Missing YNX runtime file: '+file);
  }
}

// Reuse only the npm dependency trees when the external offline npm cache
// is unavailable. The source directories, SDK closure, Native and Electron
// are always assembled from their own reviewed inputs.
function restoreLockedDependencies(file,scratch,sdk,runtime){
  const bytes=readFileSync(file);
  if(sha256(bytes)!=='1b94e4cb6fed8f10a8a0a1ffd9ccc883e96cf56b9de251f1af29882a14f9ef90')
    throw Error('Unexpected dependency archive');
  const zip=path.join(scratch,'locked-3.zip');
  writeFileSync(zip,bytes,{flag:'wx'});
  execFileSync('/usr/bin/ditto',['-x','-k',zip,scratch]);
  const root=path.join(scratch,'YNX Wallet Account QA.app/Contents/Resources');
  checkQaLinks(root);
  for(const [rel,out] of [['packages/wallet-auth',sdk],['apps/wallet-desktop',runtime]]){
    for(const leaf of ['package.json','package-lock.json'])
      if(!readFileSync(path.join(root,rel,leaf)).equals(readFileSync(path.join(out,leaf))))
        throw Error('Changed dependency inputs: '+rel+'/'+leaf);
    cpSync(path.join(root,rel,'node_modules'),path.join(out,'node_modules'),
      {recursive:true,verbatimSymlinks:true,errorOnExist:true,force:false});
  }
  checkQaSdkBytes(sdk);
}
export function loopbackProfile([config,digest,leaf,leafDigest,...extra]){
  function original(file,max){
    if(typeof file!=='string'||!path.isAbsolute(file)||realpathSync.native(file)!==file)throw Error('QA_PUBLIC_INPUT_PATH');
    const info=lstatSync(file);
    if(!info.isFile()||info.size>max||info.nlink!==1)throw Error('QA_PUBLIC_INPUT_SIZE');
    return readFileSync(file);
  }
  if(extra.length)throw Error('QA_PUBLIC_INPUT_COUNT');
  return encodeObservationProfile(original(config,1024),digest,original(leaf,4096),leafDigest);
}

async function build(destination,archive,authInputs,nativeInputs,dependencies,currentSDK,observation,verifier){
  if(verifier&&(!currentSDK||!authInputs||!nativeInputs||!observation||!path.isAbsolute(verifier)))
    throw Error('DEVICE_LAB_REQUIRES_FULL_INPUTS');
  const metadata=json(path.join(source,'package.json'));
  assertNativeOnlyPackageProfile(metadata,json(path.join(source,'src/native-only-release-profile.json')));
  const app=path.join(destination,'YNX Wallet Account QA.app','Contents');
  const resources=path.join(app,'Resources');
  const runtime=path.join(resources,'apps/wallet-desktop');
  const sdk=path.join(resources,'packages/wallet-auth');
  const engine=path.join(resources,'engine');
  mkdirSync(destination,{mode:0o700});
  mkdirSync(path.join(app,'MacOS'),{recursive:true});
  for(const [from,to] of [[sdkSource,sdk],[source,runtime]]){
    mkdirSync(to,{recursive:true});
    const extras=to===sdk?['central-registry.json','product-session-registry.json','native']:
      ['native/http-v5-normal-build-inputs.json','native/pq-transaction/BUILD_INPUTS.json',
       'native/pq-transaction/PROTOCOL_SOURCE.json','native/pq-transaction/cc7/PROTOCOL_SOURCE.json'];
    for(const name of ['package.json','package-lock.json','src',...extras]){
      cpSync(path.join(from,name),path.join(to,name),{recursive:true,filter:file=>{
        const relative=path.relative(from,file);
        if(/(^|\/)(?:tests|node_modules|\.git|build)(?:\/|$)|\.(?:test\.mjs|patch|md|node|a|dylib|p12|pem)$/i.test(relative))return false;
        if(to===sdk&&nativeInputs&&relative==='product-session-registry.json')return false;
        if(to===sdk&&currentSDK&&currentDeviceFiles.includes(relative))return false;
        if(to===sdk&&relative==='native/original-ide-auth-runtime-manifest.json')return false;
        if(to===sdk&&relative.startsWith('native/test-'))return false;
        if(lstatSync(file).isSymbolicLink())throw Error('QA source link: '+relative);
        return to===sdk||(!isNativeOnlyExcludedRuntime('apps/wallet-desktop/'+relative)&&relative!=='src/original-policy-supplier/operator-pq-identity.mjs');
      }});
    }
  }
  // Unprivileged, opt-in, public intake only. No issuer tools, key material,
  // private activation inputs or automatic background service in the app.
  if(nativeInputs){
    for(const name of ['receive.mjs','review.mjs','isolated-inbox.cjs']){
      const rel='scripts/auth-service/client-intake/'+name;
      if(!lstatSync(path.join(source,rel)).isFile())throw Error('Missing public inbox');
      cpSync(path.join(source,rel),path.join(runtime,rel),{errorOnExist:true,force:false});
    }
  }
  verifyQaScope(runtime);
  const lock=readLocks(runtime,sdk);
  const scratch=mkdtempSync(path.join(destination,'.inputs-'));
  try{
    const data=readFileSync(archive);
    if(sha256(data)!==electronSha256)throw Error('Electron archive mismatch');
    const zip=path.join(scratch,electronFile);
    if(dependencies){
      // Release only this build's temporary dependency extraction before
      // expanding Electron. Keep the source archive and all previous builds.
      const locked=mkdtempSync(path.join(scratch,'locked-'));
      try{restoreLockedDependencies(dependencies,locked,sdk,runtime);}
      finally{rmSync(locked,{recursive:true,force:true});}
    }else {
      ci(sdk);
      installPeers(sdk,scratch,lock);
      ci(runtime);
    }
    if(currentSDK)console.log('Verified Wallet device-current development SDK, admission not supplied',installWalletCurrentAuthClosure(authInputs,sdk,currentSDK));
    else if(nativeInputs)console.log('Verified Wallet client development SDK, admission not supplied',installWalletClientAuthClosure(authInputs,sdk));
    else if(authInputs)console.log('Verified normal SDK runtime inputs',installWalletAuthClosure(authInputs,sdk));
    if(nativeInputs)console.log('Verified development component',installDevNativeComponent(nativeInputs,path.join(runtime,'native')));
    for(const root of [runtime,sdk]){
      for(const dep of ['bitcoinjs-lib','tiny-secp256k1','ecpair','tronweb'])
        if(existsSync(path.join(root,'node_modules',dep)))throw Error('Unexpected non-YNX dependency: '+dep);
    }
    if(realpathSync(path.join(runtime,'node_modules/@ynx-chain/wallet-auth'))!==realpathSync(sdk))throw Error('QA SDK link mismatch');
    writeFileSync(zip,data,{flag:'wx'});
    execFileSync('/usr/bin/ditto',['-x','-k',zip,engine]);
  }finally{rmSync(scratch,{recursive:true,force:true});}
  checkQaLinks(resources);
  if(readFileSync(path.join(engine,'version'),'utf8').trim().replace(/^v/,'')!==electronVersion)throw Error('Electron version mismatch');
  execFileSync(process.execPath,['--no-global-search-paths','--input-type=module','--eval',`
    ${currentSDK?"await import('./src/wallet-client-intake.mjs'); await import('./src/wallet-confirmation-key.mjs');":""}
    await import('../../packages/wallet-auth/src/product-session-proof-v4.js');
    await import('../../packages/wallet-auth/src/product-session-proof-v5.js');
    await import('@ynx-chain/wallet-auth/original-wallet-main-namespace-bootstrap');
  `],{cwd:runtime,env:{PATH:'/usr/bin:/bin'},stdio:'inherit'});
  writeFileSync(path.join(app,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>YNX Wallet Account QA</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIdentifier</key><string>com.ynxweb4.wallet.accountqa</string>
<key>CFBundleExecutable</key><string>WalletLocal</string>
<key>CFBundleShortVersionString</key><string>${metadata.version}</string>
<key>CFBundleVersion</key><string>${currentSDK?15:nativeInputs?10:2}</string>
</dict></plist>`);
  if(observation){
    const moduleName='src/isolated-loopback-read.mjs';
    if(!readFileSync(path.join(runtime,moduleName)).equals(readFileSync(path.join(source,moduleName))))
      throw Error('QA_OBSERVATION_BUILD_MISMATCH');
    // Exercise the shipped engine as well as the source runtime. No device
    // material or deployment credentials are passed into this local check.
    console.log('Local observation self-check via packaged Electron. No signing operation.');
    execFileSync(path.join(engine,'Electron.app/Contents/MacOS/Electron'),
      ['--no-addons',path.join(source,'test/isolated-loopback-read.test.mjs'),'--packaged-observation'],{
        cwd:runtime,stdio:'inherit',timeout:30000,
        env:{PATH:'/usr/bin:/bin',LANG:'C',ELECTRON_RUN_AS_NODE:'1'}});
  }
  if(currentSDK){
    if(verifier){
      const {buildDeviceLab}=await import('./auth-service/client-record/app-entry-1219/stage.mjs');
      const output=buildDeviceLab(destination,resources,observation,verifier);
      verifyQaScope(path.join(output,'apps/wallet-desktop'));
      checkQaLinks(output);
      return;
    }
    const facts=sealDevelopmentLauncher(app,observation);
    console.log('Bound public observation',observation?sha256(observation):'offline');
    verifyQaScope(runtime);checkQaLinks(resources);
    console.log('Local account QA resource seal only',facts);
    return;
  }
  writeFileSync(path.join(app,'MacOS','WalletLocal'),`#!/bin/zsh -f
set -eu
umask 077
base="\${0:A:h:h}/Resources"
profile="$HOME/Library/Application Support/YNX Wallet Account QA"
[[ ! -L "$profile" ]] || exit 78
/bin/mkdir -p "$profile"
cd "$base/apps/wallet-desktop"
unset YNX_WALLET_LOCAL_LEDGER NODE_OPTIONS NODE_PATH ELECTRON_RUN_AS_NODE YNX_WALLET_EVIDENCE_PATH YNX_WALLET_RPC_URL
export YNX_WALLET_LOCAL_ACCOUNT_QA=1 YNX_WALLET_PROFILE_PATH="$profile"
exec "$base/engine/Electron.app/Contents/MacOS/Electron" . '--host-resolver-rules=MAP * ~NOTFOUND'
`,{mode:0o755});
  console.log('Unsigned local account QA only',destination);
}

if(import.meta.main){
  if(process.platform!=='darwin'||process.arch!=='arm64'||!process.argv[2])throw Error('Expected macOS arm64 and a new output directory');
  const args=process.argv.slice(3);
  let verifier;
  if(args.at(-2)==='--device-lab-verifier'){
    verifier=args.pop();args.pop();
    if(!verifier)throw Error('DEVICE_LAB_VERIFIER_REQUIRED');
  }
  let observation;
  if(args.at(-5)==='--isolated-observation')observation=loopbackProfile(args.splice(-5).slice(1));
  let dependencies;
  if(args.at(-2)==='--locked-dependencies'){
    dependencies=args.pop();args.pop();
    if(!path.isAbsolute(dependencies))throw Error('Expected absolute verified dependency archive');
  }
  let currentSDK;
  if(args.at(-2)==='--wallet-current-sdk'){
    currentSDK=args.pop();args.pop();
    if(!path.isAbsolute(currentSDK))throw Error('Expected the matching Wallet V4 SDK');
  }
  if(observation&&!currentSDK)throw Error('QA_OBSERVATION_REQUIRES_CURRENT_SDK');
  const archive=args[0]&&!args[0].startsWith('--')?args.shift():electronArchive();
  if(currentSDK&&args.length!==4)throw Error('Wallet current SDK requires a matching base SDK and native inputs');
  if(args.length&&((args.length!==2&&!(args.length===4&&args[2]==='--verified-native'&&path.isAbsolute(args[3])))||args[0]!=='--verified-sdk'||!path.isAbsolute(args[1])))throw Error('Expected --verified-sdk <absolute normal SDK directory> [--verified-native <absolute cohort directory>]');
  // Resolve the existing output parent once, before creating anything.
  // Darwin maps /tmp to /private/tmp. Reject any alias inside the new tree.
  const output=path.resolve(process.argv[2]);
  await build(path.join(realpathSync.native(path.dirname(output)),path.basename(output)),archive,args[1],args[3],dependencies,currentSDK,observation,verifier);
}
