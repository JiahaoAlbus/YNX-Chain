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
    app.getName()!==product||app.getVersion()!=='0.6.11-testnet.16'||
    app.getPath('userData')!==join(app.getPath('appData'),product)||
    app.getAppPath()!==expected||fileURLToPath(import.meta.url)!==join(expected,'main.mjs')||
    realpathSync.native(expected)!==expected||join(dirname(process.execPath),'../Resources')!==r||
    variables.some(k=>Object.hasOwn(process.env,k))||app.commandLine.hasSwitch('user-data-dir'))refuse();
}catch{refuse();}
await import('../apps/wallet-desktop/src/main.mjs');
