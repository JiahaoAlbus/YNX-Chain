// Main process only. Preserve the original SDK envelope byte for byte. The
// separate recovery card authenticates those exact bytes and preparation ID
// against the original *account*, never against a key chosen by the file.
// This does not attest to a registered policy or a live signing permission.
import {createHmac,hkdfSync,timingSafeEqual} from 'node:crypto';
const fail=()=>{throw Object.assign(Error('PQ_LOCAL_RECOVERY_MISMATCH'),{code:'PQ_LOCAL_RECOVERY_MISMATCH'});};
const token=/^[A-Za-z0-9_-]{43}$/;
const domain='YNX/Wallet/LocalPQBackup/original-file/v1';
function tag(secret,account,network,operation,credential,wire) {
  if(!/^[0-9a-f]{64}$/.test(secret)||!/^0x[0-9a-f]{40}$/.test(account)||
    !/^[0-9a-f]{64}$/.test(network)||!/^[A-Za-z0-9_-]{1,128}$/.test(operation)||
    !token.test(credential)||!(wire instanceof Uint8Array)||!wire.length||wire.length>196608)fail();
  const raw=Buffer.from(secret,'hex');
  let key;
  try {
    key=Buffer.from(hkdfSync('sha256',raw,Buffer.from(network,'hex'),domain,32));
    return createHmac('sha256',key).update(JSON.stringify([domain,account,network,operation,credential])).update(wire).digest();
  } finally {raw.fill(0);key?.fill(0);}
}
export function originalCard(secret,account,network,operation,credential,wire){
  const mac=tag(secret,account,network,operation,credential,wire);
  try{return ['YNX1',operation,credential,mac.toString('base64url')].join('.');}
  finally{mac.fill(0);}
}
export function authenticateOriginal(secret,account,network,card,wire){
  if(typeof card!=='string'||card.length>221)fail();
  const fields=card.split('.');
  const [format,operation,credential,proof]=fields;
  if(fields.length!==4||format!=='YNX1'||!token.test(proof))fail();
  const expected=tag(secret,account,network,operation,credential,wire);
  const supplied=Buffer.from(proof,'base64url');
  try {
    if(supplied.toString('base64url')!==proof||supplied.length!==32||!timingSafeEqual(expected,supplied))fail();
    return {operation,credential};
  } finally {expected.fill(0);supplied.fill(0);}
}

export function localPairActions({lifecycle,vault,files,choose,network}) {
  return async function run(kind,request) {
    if(!['save','check','restore'].includes(kind)||!request||typeof request!=='object'||
       Object.keys(request).sort().join(',')!==(kind==='restore'?'account,card,revision':'account,revision'))fail();
    const {account,revision}=request;
    const current=()=>{
      const state=lifecycle.status();
      if(state.account!==account||state.revision!==revision||!account||state.locked||state.authenticating)fail();
    };
    current();
    const result=await lifecycle.run(async guard=>{
      current();
      if(kind==='restore')await vault.assertPQPreparationAvailable();
      else await vault.readPQProposalBinding(network);
      guard.assert();current();
      const file=await choose(kind,account);
      guard.assert();current();
      if(!file)return {cancelled:true};
      return vault.localPairFile({kind,network,account,card:request.card,file,files});
    });
    current();return result;
  };
}
