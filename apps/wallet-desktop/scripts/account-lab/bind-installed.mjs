// Test scope only. Consume an unlocked wallet's PUBLIC proposal, never a key handle,
// profile directory, registration, account permission or an approval.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {pqPublicBindingToRegistrationKeys} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
import {inspect} from './run-prepared.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');

export function registrationInput(proposal) {
  const {kind,protocolVersion,suite,networkId,nativeChainId,owner,pkA,pkB,publicBindingSHA256,...flags}=proposal;
  assert.deepEqual(flags,{chainRegistrationVerified:false,SourceAdmission:false,signed:false,broadcast:false,privateMaterialIncluded:false});
  assert.equal(kind,'YNX_WALLET_PQ_PUBLIC_PROPOSAL/v1');
  assert.equal(nativeChainId,'6423');
  assert.equal(publicBindingSHA256,sha(canonicalJSON({kind,protocolVersion,suite,networkId,nativeChainId,owner,pkA,pkB})));
  const base64=h=>Buffer.from(h,'hex').toString('base64url');
  const keys=pqPublicBindingToRegistrationKeys({protocolVersion,suite,chainId:networkId,owner,pkA:base64(pkA),pkB:base64(pkB)});
  assert.equal(keys.pkA,pkA);assert.equal(keys.pkB,pkB);
  return keys;
}

export function prepareInstalled(sender,receiver,generator,base){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'ynx-pq-wallet-')));
  const directory=join(dir,'quorum');
  const args=['-base',String(base),'-output',directory];
  for(const [name,proposal] of [['sender',sender],['receiver',receiver]]){
    const file=join(dir,name+'.json');
    writeFileSync(file,JSON.stringify(registrationInput(proposal)),{flag:'wx',mode:0o600});
    args.push('-'+name,file);
  }
  const result=JSON.parse(execFileSync(realpathSync(generator),args,{cwd:dir,env:{PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir},timeout:20000}));
  const hash=sha(readFileSync(join(directory,'config.json')));
  const {pins,owner,port,m}=inspect(directory,hash);
  assert.equal(owner,sender.owner);
  assert.deepEqual(result,{port,...pins});
  assert.equal(pins.nativeGenesisHash,sender.networkId);
  assert.equal(receiver.networkId,sender.networkId);
  for(const node of m.nodes){
    const genesis=readFileSync(join(node.home,'config/genesis.json'),'utf8');
    assert.equal(sha(genesis),pins.cometGenesisSHA256);
    const initial=JSON.parse(genesis).pq_initial_accounts;
    assert.equal(initial.networkId,pins.nativeGenesisHash);
    assert.equal(initial.accounts.length,2);
    for(const p of [sender,receiver]){
      const matching=initial.accounts.filter(a=>a.owner===p.owner);
      assert.equal(matching.length,1);
      assert.ok(matching[0].pkA===p.pkA&&matching[0].pkB===p.pkB);
      assert.equal(!!matching[0].preparedFunding,p===sender);
    }
  }
  return {directory,hash,config:result};
}
