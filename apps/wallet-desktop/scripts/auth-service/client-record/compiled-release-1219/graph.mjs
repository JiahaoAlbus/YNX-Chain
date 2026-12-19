// Ordinary macOS Wallet build inputs. This projection never loads a user,
// changes an installed package or accepts a service/device authority as Wallet.
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {check,file,sha} from '../../commissioning/stage.mjs';
import {verifyWalletCurrentAuthClosure} from '../../delta/current-device/closure.mjs';

export const serviceNodeSHA='af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd';
export const clientNodeSHA='1c6dee99e70ad0e55d096c411514537ab04cfdc14adafba68ee8ca8c994eebb6';
export const clientNodePath='apps/wallet-desktop/native/auth-verifier/node';
export const operatorTarget='/Applications/YNX Wallet.app/Contents/Resources';
export const sdkPath='packages/wallet-auth';
export const selection='src/original-auth-runtime-image-source-v1.js';
export const manifest='native/original-ide-auth-runtime-manifest.json';
const header='native/original-auth-identity-native-release.h';
const main='apps/wallet-desktop/src/original-policy-supplier/device-registered-finalization-selection.mjs';
const pins={
 [header]:'6763a78807ddbfd40627f2aa832fcc0c1a2d9e093ab65d56b369ac09991412fd',
 [selection]:'215bb8b1f3a22e30d80144a6dbd2af6c9c996f6c87c0c19e3fb07c3e39cdff17',
 'native/original-product-device-v4-registered-finalization-source.inc.mm':'fd696d6dc683003c2abb32e30dc52b8101bca094dedea17d7bc97191051af5e4',
 'native/original-auth-identity-source-authority.mm':'ee32d4179adb3a3a4687a9f40aabf4e756fe71ceabf5ae33f4f1c087ab77dd2f',
 'native/original-ide-auth-proof-source.inc.mm':'5c4a4ebd3251de6862763a40ea48e48123503b789f0438e06b96a50e5bb95826',
};
const required=['package.json','native/original-auth-identity-source-verifier.mjs',
 'native/original-ide-auth-proof-dispatch.mjs','native/original-auth-identity-v2-contract.mjs',
 'src/auth-identity-verification.js','src/pq-wallet-policy.js','src/pq-wallet-authorization.js',
 'native/original-auth-source-v2-dispatch.mjs','native/original-auth-identity-source-v2-verifier.mjs',
 'product-session-registry.json',selection];
const marker='0162d892142a1c40843aa39d85957044c3ca2e18570980013cc3258a5d56d37d';
export function checkNode(path) {
 const s=fs.lstatSync(path);
 check(s.isFile()&&s.nlink===1&&s.size>0&&(s.mode&0o111)!==0&&(s.mode&0o022)===0,'CLIENT_NODE_PERMISSIONS');
 check(s.size<=134217728,'CLIENT_NODE_EXCEEDS_NATIVE_LIMIT');
 check(s.size===100676952&&sha(file(path))===clientNodeSHA,'CLIENT_NODE_NOT_REPRODUCED');
 return {bytes:s.size,sha256:clientNodeSHA};
}
export function auditBase(resources,node) {
 check(resolve(resources)===resources&&fs.realpathSync.native(resources)===resources,'CLIENT_RESOURCE_BASE');
 const sdk=join(resources,sdkPath);
 const closure=verifyWalletCurrentAuthClosure(sdk);
 const shape=JSON.parse(file(join(sdk,manifest)));
 for(const [name,digest] of Object.entries(pins))check(sha(file(join(sdk,name)))===digest,'CLIENT_AUTH_PREIMAGE');
 const selectionBytes=file(join(resources,main));
 check(selectionBytes.length===5291&&sha(selectionBytes)===marker,'CLIENT_FINALIZATION_MAIN');
 check(shape.version==='YNX-ORIGINAL-AUTH-RUNTIME-CLOSURE/v1'&&shape.files.length===823,'CLIENT_CLOSURE');
 const names=new Map(shape.files.map(r=>[r.path,r]));
 check(required.every(path=>names.has(path))&&names.size===shape.files.length,'CLIENT_REQUIRED_GRAPH');
 const core=file(join(sdk,'native/original-product-device-v4-registered-finalization-source.inc.mm'));
 check(core.includes('bytes!=5291')&&core.includes(marker)&&core.includes('nodeImagePath.c_str()] maximum:134217728 image:YES'),
   'CLIENT_NATIVE_GRAPH');
 const nodePin=checkNode(node);
 return {stage:'WALLET_CLIENT_VERIFIER_INPUT/v1',files:closure.files,unselectedManifest:closure.manifestSHA256,
   nativeSourceHeader:pins[header],verifiedBaseSelector:pins[selection],
   verifier:names.get('native/original-auth-identity-source-verifier.mjs'),
   proof:names.get('native/original-ide-auth-proof-dispatch.mjs'),
   finalModule:{path:main,bytes:5291,sha256:marker},runtime:{path:clientNodePath,...nodePin},
   issued:false,admitted:false,approvalEnabled:false};
}

// Only a fresh build tree may receive this binary. Never change an installed
// tree or write to an existing directory selected by an untrusted package.
export function copyVerifier(resources,node) {
 const before=auditBase(resources,node);
 const dest=join(resources,clientNodePath);
 const parent=join(resources,'apps/wallet-desktop/native');
 check(fs.realpathSync.native(parent)===parent&&fs.lstatSync(parent).uid===process.getuid()&&
   process.getuid()!==0&&!resources.startsWith('/Applications/')&&!resources.startsWith('/Library/'),
   'CLIENT_NEW_STAGE');
 fs.mkdirSync(join(parent,'auth-verifier'),{mode:0o755});
 fs.copyFileSync(node,dest,fs.constants.COPYFILE_EXCL);
 fs.chmodSync(dest,0o555);
 checkNode(node);
 checkNode(dest);
 return before;
}

export function projectManifest(resources,selectedBytes) {
 const raw=file(join(resources,sdkPath,manifest));
 const shape=JSON.parse(raw);
 check(sha(raw)==='443c28b8f7812408b98d2a14ac4cf8a2b96f04d243d51af0d5e9bb44e9cec177'&&
   JSON.stringify(shape)===raw.toString(),'CLIENT_MANIFEST_PREIMAGE');
 const row=shape.files.find(r=>r.path===selection);
 check(Buffer.isBuffer(selectedBytes)&&selectedBytes.length>12295&&selectedBytes.length<=1048576&&
   row.sha256===pins[selection],'CLIENT_EXPECT_SELECTED_SOURCE');
 row.bytes=selectedBytes.length;
 row.sha256=sha(selectedBytes);
 const bytes=Buffer.from(JSON.stringify(shape));
 check(bytes.length<=1048576,'CLIENT_GRAPH_CAP');
 return bytes;
}

if(import.meta.main){
 try{
   check(process.argv.length===4,'CLIENT_USAGE');
   console.log(JSON.stringify(auditBase(...process.argv.slice(2))));
 }catch(error){
   const code=/^(?:CLIENT|SERVICE6|DEVICE)_[A-Z0-9_]+$/.test(error.code)?error.code:'CLIENT_VERIFIER_MISSING';
   console.error(JSON.stringify({code,admitted:false}));process.exitCode=1;
 }
}
