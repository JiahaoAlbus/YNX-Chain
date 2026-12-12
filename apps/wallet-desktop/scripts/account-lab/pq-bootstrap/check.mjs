// Offline public-binding interop only. No user profiles, authorization, signatures or RPCs.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {mkdtempSync,realpathSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createPQWalletKeyHandle,destroyPQWalletKeyHandle,readPQWalletKeyPublic} from '@ynx-chain/wallet-auth/pq-wallet-key-backup';
import {pqPublicBindingToRegistrationKeys} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {inspect} from '../run-prepared.mjs';

assert.equal(process.argv.length,3,'expected local generate-pq path');
const workspace=realpathSync(mkdtempSync(join(tmpdir(),'ynx-bindings-')));
const chainId='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const file=role=>join(workspace,role+'.json');
async function publicPair(role) {
  const owner='0x'+randomBytes(20).toString('hex');
  const h=await createPQWalletKeyHandle({owner,chainId});
  try {
    const pair=pqPublicBindingToRegistrationKeys(readPQWalletKeyPublic(h));
    assert.equal(pair.owner,owner);
    assert.equal(pair.chainId,chainId);
    writeFileSync(file(role),JSON.stringify(pair),{mode:0o600,flag:'wx'});
    return pair;
  } finally {destroyPQWalletKeyHandle(h);}
}
const a=await publicPair('sender'),b=await publicPair('receiver');
const directory=join(workspace,'private');
const result=execFileSync(realpathSync(process.argv[2]),['-output',directory,'-base','41800','-sender',file('sender'),'-receiver',file('receiver')],{cwd:workspace,timeout:20000,encoding:'utf8'});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const config=readFileSync(join(directory,'config.json'));
assert.equal(config.toString(),result);
const rec=inspect(directory,hash(config));
assert.equal(rec.owner,a.owner);
assert.throws(()=>inspect(directory,'0'.repeat(64)));
for(const node of rec.m.nodes) {
  const bytes=readFileSync(join(node.home,'config/genesis.json'));
  const origin=JSON.parse(bytes).pq_initial_accounts;
  assert.equal(hash(bytes),rec.pins.cometGenesisSHA256);
  assert.equal(origin.networkId,chainId);
  assert.equal(origin.accounts.length,2);
  for(const p of [a,b]){
    const found=origin.accounts.find(item=>item.owner===p.owner);
    assert.equal(found.pkA,p.pkA);
    assert.equal(found.pkB,p.pkB);
    assert.equal(!!found.preparedFunding,p===a);
  }
}
console.log(JSON.stringify({workspace,configSHA256:hash(config),homes:4,publicPairs:2,walletApproved:false,submitted:false}));
