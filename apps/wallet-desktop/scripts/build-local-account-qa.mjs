// macOS development launcher. Keep the Electron distribution unmodified.
// No publisher identity, provider, release receipt, notarization or update.
import {execFileSync} from 'node:child_process';
import {cpSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {isNativeOnlyExcludedRuntime} from './release-provenance.mjs';

const source=fileURLToPath(new URL('../',import.meta.url));
const metadata=JSON.parse(readFileSync(path.join(source,'package.json')));
if (process.platform!=='darwin'||process.arch!=='arm64'||!process.argv[2]) throw Error('Expected macOS arm64 and a new output directory');
const destination=path.resolve(process.argv[2]);
mkdirSync(destination,{mode:0o700});
const app=path.join(destination,'YNX Wallet Account QA.app','Contents');
const resources=path.join(app,'Resources');
const runtime=path.join(resources,'apps/wallet-desktop');
const sdk=path.join(resources,'packages/wallet-auth');
const electron=path.join(source,'node_modules/electron');
if (JSON.parse(readFileSync(path.join(electron,'package.json'))).version!==metadata.devDependencies.electron) throw Error('Electron version mismatch');
mkdirSync(path.join(app,'MacOS'),{recursive:true});
for (const [from,to] of [[path.resolve(source,'../../packages/wallet-auth'),sdk],[source,runtime]]) {
  mkdirSync(to,{recursive:true});
  for (const name of ['package.json','package-lock.json','src',...(to===sdk?['central-registry.json','product-session-registry.json','native']:['native/http-v5-normal-build-inputs.json','native/pq-transaction/BUILD_INPUTS.json','native/pq-transaction/PROTOCOL_SOURCE.json','native/pq-transaction/cc7/PROTOCOL_SOURCE.json'])]) {
    cpSync(path.join(from,name),path.join(to,name),{recursive:true,filter:file=>{
      const relative=path.relative(from,file);
      if (/(^|\/)(?:tests|node_modules|\.git|build)(?:\/|$)|\.(?:test\.mjs|patch|md|node|a|dylib|p12|pem)$/i.test(relative)) return false;
      return to===sdk||(!isNativeOnlyExcludedRuntime('apps/wallet-desktop/'+relative)&&relative!=='src/original-policy-supplier/operator-pq-identity.mjs');
    }});
  }
  execFileSync('npm',['ci','--offline','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{cwd:to,stdio:'inherit'});
  // The SDK declares these peer implementations as development inputs, but
  // its production session-proof imports them even before first use.
  if (to===sdk) {
    const lock=JSON.parse(readFileSync(path.join(from,'package-lock.json'))).packages;
    for (const peer of ['@ynx/batch-v01-candidate','@ynx-chain/open-protocol','@noble/post-quantum','@noble/ciphers']) {
      const key='node_modules/'+peer;
      const info=lock[key];
      const folder=path.join(from,key);
      const pkg=JSON.parse(readFileSync(path.join(folder,'package.json')));
      if (!info.integrity?.startsWith('sha512-')||pkg.name!==peer||pkg.version!==info.version) throw Error('Unmatched SDK peer '+peer);
      cpSync(folder,path.join(to,key),{recursive:true,errorOnExist:true,force:false});
    }
  }
  for(const dep of ['bitcoinjs-lib','tiny-secp256k1','ecpair','tronweb'])if(existsSync(path.join(to,'node_modules',dep)))throw Error('Unexpected non-YNX dependency: '+dep);
}
execFileSync('/usr/bin/ditto',[path.join(electron,'dist'),path.join(resources,'engine')]);
writeFileSync(path.join(app,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>YNX Wallet Account QA</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIdentifier</key><string>com.ynxweb4.wallet.accountqa</string>
<key>CFBundleExecutable</key><string>WalletLocal</string>
<key>CFBundleShortVersionString</key><string>${metadata.version}</string>
<key>CFBundleVersion</key><string>1</string>
</dict></plist>`);
writeFileSync(path.join(app,'MacOS','WalletLocal'),`#!/bin/zsh -f
set -eu
umask 077
base="\${0:A:h:h}/Resources"
profile="$HOME/Library/Application Support/YNX Wallet Account QA"
[[ ! -L "$profile" ]] || exit 78
/bin/mkdir -p "$profile"
cd "$base/apps/wallet-desktop"
unset NODE_OPTIONS NODE_PATH ELECTRON_RUN_AS_NODE YNX_WALLET_EVIDENCE_PATH YNX_WALLET_RPC_URL
export YNX_WALLET_LOCAL_ACCOUNT_QA=1 YNX_WALLET_PROFILE_PATH="$profile"
exec "$base/engine/Electron.app/Contents/MacOS/Electron" . '--host-resolver-rules=MAP * ~NOTFOUND'
`,{mode:0o755});
console.log('Unsigned local account QA only',destination);
