// Build only in the caller's freshly extracted, hash-checked Electron tree.
// The existing user Wallet and its protected publisher image are never inputs.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {lstatSync,realpathSync,renameSync,readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {createEntry,verifyBundle,productName,id,shortVersion,buildNumber} from './entry.mjs';
import {displayName,iconFile,packIcon} from './icon.mjs';
import {copyVerifier,auditBase,clientNodePath} from '../compiled-release-1219/graph.mjs';
import {adhocOnly,sealLocalCopy,verifyLocalSeal} from '../../../qa-mac/local-seal.mjs';
import {verifyInstalledDevNative} from '../../../install-dev-native-component.mjs';
import {isolatedLoopbackRead} from '../../../../src/isolated-loopback-read.mjs';

const run=(program,args,input)=>execFileSync('/usr/bin/'+program,args,{env:{PATH:'/usr/bin:/bin',LANG:'C'},
 timeout:120000,cwd:'/',input,stdio:['pipe','pipe','pipe']});
const sha=b=>createHash('sha256').update(b).digest('hex');
const check=(ok,what)=>{if(!ok)throw Error('DEVICE_LAB_'+what);};
const exists=p=>lstatSync(p,{throwIfNoEntry:false})!==undefined;
function move(src,dst){
 check(realpathSync.native(src)===src&&!exists(dst),'FRESH_PATH');
 renameSync(src,dst);
}
function plistFromFile(source,path){
 const obj=JSON.parse(run('plutil',['-convert','json','-o','-',source]));
 check(obj.CFBundleIdentifier==='com.github.Electron'&&obj.CFBundleShortVersionString==='42.10.0'&&
       obj.CFBundleExecutable==='Electron'&&!obj.CFBundleURLTypes,'PLIST_BASE');
 Object.assign(obj,{CFBundleName:productName,CFBundleDisplayName:displayName,CFBundleIconFile:iconFile,CFBundleIdentifier:id,
  CFBundleExecutable:productName,CFBundleShortVersionString:shortVersion,CFBundleVersion:buildNumber,
  NSCameraUsageDescription:'仅在你选择扫码时读取 YNX 收款码。Scan a YNX receive code only when you choose Scan.'});
 for(const k of ['NSAudioCaptureUsageDescription','NSBluetoothAlwaysUsageDescription',
   'NSBluetoothPeripheralUsageDescription','NSMicrophoneUsageDescription'])delete obj[k];
 writeFileSync(path,run('plutil',['-convert','xml1','-o','-','-'],JSON.stringify(obj)),{flag:'wx',mode:0o644});
}
function inside(folder){
 check(realpathSync.native(folder)===folder&&lstatSync(folder).isDirectory()&&
   lstatSync(folder).uid===process.getuid()&&!(lstatSync(folder).mode&0o022),'OWNED_FOLDER');
}
export function buildDeviceLab(destination,staged,observation,node){
 const original=join(staged,'engine/Electron.app'),bundle=join(destination,displayName+'.app');
 check(staged===join(destination,'YNX Wallet Account QA.app/Contents/Resources')&&
   process.getuid()>0&&process.getuid()===process.geteuid()&&
   !destination.startsWith('/Applications/')&&!destination.startsWith('/Library/')&&
   /^YLO1\.[A-Za-z0-9+/=.]+$/.test(observation)&&observation.length<=7400,'INPUT');
 isolatedLoopbackRead(observation);
 for(const d of [destination,staged,original])inside(d);
 adhocOnly(original);
 const fw=join(original,'Contents/Frameworks');
 const nested=['Mantle.framework','ReactiveObjC.framework','Squirrel.framework','Electron Framework.framework',
   'Electron Helper.app','Electron Helper (Renderer).app','Electron Helper (Plugin).app','Electron Helper (GPU).app'];
 check(isDeepStrictEqual(readdirSync(fw).sort(),[...nested].sort()),'FRAMEWORKS');
 for(const name of nested){inside(join(fw,name));adhocOnly(join(fw,name));}
 const c=join(bundle,'Contents'),r=join(c,'Resources');
 move(original,bundle);
 for(const name of ['apps','packages'])move(join(staged,name),join(r,name));
 move(join(r,'default_app.asar'),join(staged,'engine/default_app.asar'));
 if(exists(join(c,'_CodeSignature')))move(join(c,'_CodeSignature'),join(staged,'engine/_CodeSignature'));
 move(join(c,'MacOS/Electron'),join(c,'MacOS',productName));
 const q=join(c,'Info.plist'),orig=join(staged,'engine/original.plist');
 move(q,orig);
 plistFromFile(orig,q);
 move(join(r,'electron.icns'),join(staged,'engine/electron.icns'));
 const iconSHA256=packIcon(join(r,'apps/wallet-desktop/src/icon.png'),join(staged,'engine'),join(r,iconFile));
 const graph=copyVerifier(r,node);
 writeFileSync(join(r,'device-lab.observation'),observation,{flag:'wx',mode:0o444});
 writeFileSync(join(r,'device-lab.sha256'),sha(observation),{flag:'wx',mode:0o444});
 const before=createEntry(r);
 // Seal only the new, locally copied, ad-hoc distribution. No recursive
 // signing of helpers, original native libraries, or the verifier executable.
 for(const p of [...nested.map(n=>join(c,'Frameworks',n)),bundle]){
   adhocOnly(p);
   sealLocalCopy(p);
   adhocOnly(p);
 }
 verifyLocalSeal(bundle);
 verifyLocalSeal(join(r,clientNodePath),false);
 const after=verifyBundle(bundle);
 check(after.iconSHA256===iconSHA256,'ICON_DRIFT');
 for(const k of Object.keys(before))check(isDeepStrictEqual(before[k],after[k]),'ENTRY_DRIFT');
 check(isDeepStrictEqual(graph,auditBase(r,join(r,clientNodePath)))&&
   readFileSync(join(r,'device-lab.observation'),'utf8')===observation,'RESOURCE_DRIFT');
 const native=verifyInstalledDevNative(join(r,'apps/wallet-desktop/native'));
 console.log(JSON.stringify({entry:after,graph,native,observationSHA256:sha(observation),
    publisherSigned:false,admitted:false,transactionEnabled:false}));
 return r;
}
