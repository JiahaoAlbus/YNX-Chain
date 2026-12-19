// Only fresh account QA output. This local resource seal is deliberately
// distinct from publisher signing, notarization and runtime admission.
import {execFileSync,spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {existsSync,lstatSync,realpathSync} from 'node:fs';
const ensure=ok=>{if(!ok)throw Error('QA_LOCAL_SEAL_INPUT');};
const opt={env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},encoding:'utf8',timeout:120000};
// This lab distribution only uses a local ad-hoc seal. Never contact a
// timestamp server, prompt for a key, or retry a stalled signing subprocess.
const sealOptions={...opt,timeout:12000,killSignal:'SIGKILL',stdio:'pipe'};
function localSeal(args){
 const out=spawnSync('/usr/bin/codesign',args,sealOptions);
 if(out.error?.code==='ETIMEDOUT')throw Error('LOCAL_CODESIGN_STALLED_STOP');
 if(out.error||out.status!==0)throw Error('LOCAL_CODESIGN_FAILED_STOP');
 return out;
}
export const verifyLocalSeal=(file,deep=true)=>localSeal(['--verify','--strict',...(deep?['--deep']:[]),file]);
export const sealLocalCopy=file=>localSeal(['--force','--timestamp=none','--sign','-',file]);
export function adhocOnly(file){
 const out=localSeal(['-dvv',file]);
 ensure(out.status===0&&/^Signature=adhoc$/m.test(out.stderr)&&
     /^TeamIdentifier=not set$/m.test(out.stderr)&&!/^Authority=/m.test(out.stderr));
}
export function sealDevelopmentLauncher(contents,profile){
 const observation=[];
 if(profile!==undefined){
   ensure(typeof profile==='string'&&profile.length<=7400&&/^YLO1\.[A-Za-z0-9+/=.]+$/.test(profile));
   observation.push('-DYNX_QA_TEST_OBSERVATION='+JSON.stringify(profile));
 }
 const bundle=join(contents,'..'),launcher=join(contents,'MacOS/WalletLocal');
 const id=execFileSync('/usr/bin/plutil',['-extract','CFBundleIdentifier','raw','-o','-',join(contents,'Info.plist')],opt).trim();
 ensure(id==='com.ynxweb4.wallet.accountqa'&&process.getuid()>0&&
   bundle.endsWith('/YNX Wallet Account QA.app')&&realpathSync.native(bundle)===bundle&&
   !existsSync(launcher)&&!existsSync(join(contents,'_CodeSignature'))&&lstatSync(contents).uid===process.getuid());
 const engine=join(contents,'Resources/engine/Electron.app'),frameworks=join(engine,'Contents/Frameworks');
 const children=['Mantle.framework','ReactiveObjC.framework','Squirrel.framework','Electron Framework.framework',
    'Electron Helper.app','Electron Helper (Renderer).app','Electron Helper (Plugin).app','Electron Helper (GPU).app'];
 const nested=[...children.map(n=>join(frameworks,n)),engine];
 for(const p of nested){
   ensure(realpathSync.native(p)===p&&lstatSync(p).isDirectory());
   adhocOnly(p);
 }
 // Only seal the local copy of verified, linker-ad-hoc Electron input.
 // Deliberately never touch a publisher-signed image or any Wallet addon.
 execFileSync('/usr/bin/xcrun',['clang','-arch','arm64','-Os','-Wall','-Wextra','-Werror',
   '-mmacosx-version-min=13.0','-fstack-protector-strong',...observation,join(import.meta.dirname,'WalletLocal.c'),'-o',launcher],opt);
 for(const p of [...nested,bundle]){
   sealLocalCopy(p);
   adhocOnly(p);
 }
 for(const p of [engine,bundle])
   verifyLocalSeal(p);
 return Object.freeze({localAdHoc:true,publisherSignature:false,notarized:false,admitted:false});
}
