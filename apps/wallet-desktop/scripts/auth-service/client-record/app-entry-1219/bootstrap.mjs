// Device Lab only. Electron selects its own real package and user directory.
// A caller cannot switch this boot to the account QA or a user's ordinary wallet.
import {app} from 'electron';
import {writeSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const product='YNX Wallet Device Lab';
const r=process.resourcesPath;
const expected=join(r,'app');
const variables=['YNX_WALLET_LOCAL_ACCOUNT_QA','YNX_WALLET_PROFILE_PATH','YNX_WALLET_LOCAL_LEDGER',
 'YNX_WALLET_RPC_URL','YNX_WALLET_EVIDENCE_PATH','ELECTRON_RUN_AS_NODE','NODE_PATH','NODE_OPTIONS'];
function refuse(){
 writeSync(2,'WALLET_DEVICE_LAB_ENTRY_UNAVAILABLE\n');
 process.exit(78);
}
try{
 if(process.platform!=='darwin'||process.arch!=='arm64'||!app.isPackaged||process.defaultApp||
    app.getName()!==product||app.getVersion()!=='__WALLET_DEVICE_LAB_VERSION__'||
    app.getPath('userData')!==join(app.getPath('appData'),product)||
    app.getAppPath()!==expected||fileURLToPath(import.meta.url)!==join(expected,'main.mjs')||
    realpathSync.native(expected)!==expected||join(dirname(process.execPath),'../Resources')!==r||
    variables.some(k=>Object.hasOwn(process.env,k))||app.commandLine.hasSwitch('user-data-dir'))refuse();
}catch{refuse();}
// An uncaught ESM import error opens a blocking Electron exception dialog,
// exposing local paths and leaving the caller without a usable exit status.
// Report just an enumerated error class. Nothing here retries or grants access.
try{
 await import('../apps/wallet-desktop/src/main.mjs');
}catch(error){
 const known=['DEVICE_LAB_PACKAGE_INVALID','ISOLATED_OBSERVATION_PROFILE_INVALID',
  'YNX_WALLET_SANDBOX_REQUIRED','YNX_WALLET_BRAND_ICON_UNAVAILABLE','QA_SOURCE_UNAVAILABLE'];
 const category=known.includes(error?.message)?error.message:
   ['ERR_MODULE_NOT_FOUND','ERR_DLOPEN_FAILED','ERR_PACKAGE_PATH_NOT_EXPORTED','ERR_PACKAGE_IMPORT_NOT_DEFINED',
    'ERR_UNKNOWN_FILE_EXTENSION','ENOSPC','ENFILE','EMFILE','EACCES','ENOENT'].includes(error?.code)?
   error.code:'DEVICE_LAB_START_FAILED';
 try{writeSync(2,category+'\n');}catch{}
 process.exit(78);
}
