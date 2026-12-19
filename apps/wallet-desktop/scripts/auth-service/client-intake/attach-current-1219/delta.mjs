import {join,resolve} from 'node:path';
import {bytes,exact} from '../../native-registry/bootstrap/service-runtime/pins.mjs';
import {sdkDir} from '../../native-registry/bootstrap/service-runtime/link/standalone.mjs';
import {sources,sha256} from './inputs.mjs';
const desktop='apps/wallet-desktop',here=import.meta.dirname;
const attachment='../../../apps/wallet-desktop/scripts/auth-service/client-intake/attach-current-1219/attached.mjs';
function read(base,path){return bytes(join(base,path),sha256[path]).toString()}
export function change(text,from,to){
  const pieces=text.split(from);
  exact(pieces.length===2,'WALLET_ATTACHMENT_PARENT_MISMATCH');
  return pieces.join(to);
}
export function delta(parent){
  const sdk=join(parent,sdkDir),route='src/wallet-v4-route.mjs',daemon='scripts/ynx-wallet-gatewayd.mjs';
  const begin='const originalPairSessionV4Startup=originalProductPairSessionV4DaemonStatus(originalPairSessionV4);\n';
  const shebang='#!/usr/bin/env node\n';
  let server=change(read(sdk,daemon),shebang,shebang+"import {retainWalletIntake} from '"+attachment+"';\n");
  server=change(server,begin,begin+read(here,'startup.inc'));
  const proof='    const member=readWalletApprovalHeader(req.rawHeaders,revoke);\n';
  const send='    if(!revoke)return send(res,200,';
  let dispatch="import {observeOriginal,ready as walletIntakeReady} from '"+attachment+"';\n"+read(sdk,route);
  dispatch=change(dispatch,proof,proof+
    "    if(!revoke&&!walletIntakeReady(reference))return send(res,503,{code:'WALLET_V4_CURRENT_UNAVAILABLE'});\n");
  dispatch=change(dispatch,send,read(here,'current.inc')+send);
  const files=new Map([[join(sdkDir,route),dispatch],[join(sdkDir,daemon),server]]);
  for(const rel of sources){
    let source=read(resolve(here,'../../../..'),rel);
    if(rel.endsWith('/request-current-1219/original.mjs')){
      // The caller cannot choose a second root. Pin the exact executable
      // graph through the same outer manifest as the gateway probe. There
      // is deliberately no path for the older inspection-only SDK.
      source=change(source,
        "import {reviewed} from '../../client-scope/v4-service/prepare.mjs';\n"+
        "import {outputSDK,verifyOutput} from './build.mjs';",
        "import {baseSDK as outputSDK,joint,stamp as releaseStamp} from '../../../../../../../pins.mjs';\n"+
        "import {resolve} from 'node:path';");
      source=change(source,
        '  if(linked)verifyOutput(issuer);\n  check((linked||(stamp.count===10428&&stamp.digest===reviewed))&&',
        "  check(linked&&issuer===resolve(import.meta.dirname,'../../../../../..')&&\n"+
        "    releaseStamp(issuer).sha256===joint&&");
    }
    files.set(join(desktop,rel),source);
  }
  return files;
}
