// An actual packaged Electron entry with a distinct profile. This branch can
// only *restrict* the runtime to the isolated channels. No registration or
// transaction permission can be obtained from this file.
import {lstatSync,mkdirSync,readFileSync,realpathSync} from 'node:fs';
import {join,basename} from 'node:path';
import {homedir} from 'node:os';
import {createHash} from 'node:crypto';

const title='YNX Wallet Device Lab';
export const deviceLabVersion='0.6.11-testnet.19';
const fail=()=>{throw Error('DEVICE_LAB_PACKAGE_INVALID');};
function ensure(test){if(!test)fail();}
function controlled(p,directory,max=0){
 const s=lstatSync(p);
 ensure(realpathSync.native(p)===p&&s.uid===process.getuid()&&!(s.mode&0o7022)&&
    (directory?s.isDirectory():s.isFile()&&s.size>0&&s.size<=max&&s.nlink===1));
 return s;
}
const fresh=new WeakMap();
export function currentDeviceLab(app){
 const lab=fresh.get(app);
 return lab&&lab.profile===app.getPath('userData') ? lab : null;
}
export function packagedDeviceLab(app,directory){
 if(process.platform!=='darwin'||!app.isPackaged)return null;
 const root=process.resourcesPath,profile=join(app.getPath('appData'),title);
 if(app.getName()!==title&&basename(process.execPath)!==title&&
    !lstatSync(join(root,'device-lab.observation'),{throwIfNoEntry:false}))return null;
 ensure(process.arch==='arm64'&&process.getuid()>0&&process.getuid()===process.geteuid()&&
    process.getgid()===process.getegid()&&app.getName()===title&&app.getVersion()===deviceLabVersion&&
    app.getAppPath()===join(root,'app')&&directory===join(root,'apps/wallet-desktop/src')&&
    process.execPath===join(root,'../MacOS',title)&&app.getPath('userData')===profile&&
    profile===join(homedir(),'Library/Application Support',title)&&
    !app.commandLine.hasSwitch('user-data-dir')&&!process.defaultApp);
 for(const name of ['YNX_WALLET_LOCAL_ACCOUNT_QA','YNX_WALLET_PROFILE_PATH','YNX_WALLET_LOCAL_LEDGER',
     'YNX_WALLET_RPC_URL','YNX_WALLET_EVIDENCE_PATH','ELECTRON_RUN_AS_NODE','NODE_PATH','NODE_OPTIONS'])
   ensure(!Object.hasOwn(process.env,name));
 // Do not retarget the ordinary Wallet profile or silently repair permissions.
 process.umask(0o077);
 const config=join(root,'device-lab.observation');
 for(const d of [root,directory,app.getAppPath(),app.getPath('appData')])controlled(d,true);
 controlled(config,false,7400);
 const bytes=readFileSync(config),observation=bytes.toString('utf8');
 ensure(/^YLO1\.[A-Za-z0-9+/=.]+$/.test(observation)&&Buffer.from(observation).equals(bytes));
 const expected=join(root,'device-lab.sha256');
 controlled(expected,false,64);
 ensure(readFileSync(expected,'utf8')===createHash('sha256').update(bytes).digest('hex'));
 try{mkdirSync(profile,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
 ensure(!(controlled(profile,true).mode&0o077));
 app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
 app.commandLine.appendSwitch('disable-background-networking');
 app.commandLine.appendSwitch('disable-component-update');
 const lab=Object.freeze({profile,observation});
 fresh.set(app,lab);
 return lab;
}
