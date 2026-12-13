import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,linkSync,symlinkSync,rmSync,chmodSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {canonicalJSON} from '@ynx-chain/wallet-auth';
import {PQ_PROTOCOL_VERSION,PQ_SUITE} from '@ynx-chain/wallet-auth/pq-wallet-contract';
import {originalJournal} from '../src/wallet-client-ledger.mjs';
import {verifyWalletClientAuthClosure,verifyInstalledAuthClosure} from '../scripts/install-wallet-auth-closure.mjs';
const fixture=JSON.parse(readFileSync(new URL('./fixtures/pq-account-initial-public.json',import.meta.url))).expected;
function fresh(t){
  const d=mkdtempSync(join(realpathSync(tmpdir()),'wallet-inbox-public-'));
  t.after(()=>rmSync(d,{recursive:true,force:true}));return d;
}
test('no replacement for prior, partial, hard/soft aliases, broad modes or unknown record',{skip:process.platform==='win32'||!process.getuid()},t=>{
  const d=fresh(t),dir=join(d,'data'),j=originalJournal(dir),id='1'.repeat(64);
  assert.equal(j.claim('sent',id,'one'),true);assert.equal(j.claim('sent',id,'one'),false);
  assert.throws(()=>j.claim('sent',id,'two'));assert.equal(j.read('sent',id),'one');
  const f=join(dir,'sent-'+id+'.json');chmodSync(f,0o644);assert.throws(()=>j.read('sent',id));
  symlinkSync(f,join(dir,'receipt-'+id+'.json'));assert.throws(()=>j.claim('receipt',id,'one'));
  chmodSync(f,0o600);linkSync(f,join(dir,'mirror'));assert.throws(()=>j.read('sent',id));
  writeFileSync(join(dir,'request-'+id+'.json'),'',{mode:0o600});assert.throws(()=>j.claim('request',id,'one'));
  assert.throws(()=>j.read('sent','../../'));assert.equal(readFileSync(f,'utf8'),'one');
});
const app=process.env.YNX_ISOLATED_WALLET_APP;
test('installed client, independent inbox, cold receipts, interrupted send and account invalidation',{skip:!app},async t=>{
  const sdk=join(app,'Contents/Resources/packages/wallet-auth');
  const runtime=join(app,'Contents/Resources/apps/wallet-desktop');
  const load=file=>import(pathToFileURL(join(runtime,file)));
  assert.equal(verifyWalletClientAuthClosure(sdk).files,822);
  assert.throws(()=>verifyInstalledAuthClosure(sdk),{code:'AUTH_BUILD_DIGEST'});
  const {walletApplication,clientNetwork,parseWalletApplication}=await load('src/wallet-client-application.mjs');
  const {walletClientIntake}=await load('src/wallet-client-intake.mjs');
  const {openIntake}=await load('scripts/auth-service/client-intake/receive.mjs');
  const b={protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,chainId:clientNetwork,owner:fixture.owner,
    pkA:Buffer.from(fixture.pkA,'hex').toString('base64url'),pkB:Buffer.from(fixture.pkB,'hex').toString('base64url')};
  const profilePath=fresh(t),dev='wm-'+'11'.repeat(32),profile='isolated-application';
  const fixed=walletApplication(b,dev,profile),op=fixed.operationId;
  const wrong={...b,owner:'0x'+(b.owner.startsWith('0x22')?'33':'22').repeat(20)};
  assert.notEqual(b.owner,wrong.owner);
  assert.throws(()=>parseWalletApplication(fixed.original,'installed-application'));
  assert.throws(()=>parseWalletApplication(fixed.original+' ',profile));
  assert.throws(()=>parseWalletApplication(fixed.original.replace(b.owner,wrong.owner),profile));
  assert.throws(()=>walletApplication({...b,chainId:'ab'.repeat(32)},dev,profile));
  let selected=b,locked=false;
  function start(){
    return walletClientIntake({profilePath,isolated:true,vault:{
      authorization:{current(){const item=selected;return {account:item.owner,assert(){
        if(locked||item!==selected)throw Error('LOCKED');}};}},
      async readWalletApplicationBinding(){return {deviceId:dev,publicBinding:selected};}
    }});
  }
  const run=start();
  assert.equal((await run('inspect')).available,false);
  await assert.rejects(run('submit',op),{code:'WALLET_CLIENT_INTAKE_UNAVAILABLE'});
  const dir=join(profilePath,'wallet-client-applications-v1');
  assert.deepEqual(readdirSync(dir),[]);
  let server=await openIntake('isolated',profilePath).listen();
  t.after(()=>server?.close());
  const close=async()=>{await new Promise(r=>server.close(r));server=null;};
  const read=await run('inspect');assert.equal(read.operationId,op);
  selected=wrong;await assert.rejects(run('submit',op));
  selected=b;const changing=run('submit',op);locked=true;await assert.rejects(changing);
  locked=false;
  const results=await Promise.allSettled([run('submit',op),start()('submit',op)]);
  assert.equal(results.filter(r=>r.status==='fulfilled'&&r.value.status==='received').length,1);
  const inbox=join(profilePath,'isolated-received-v1');
  assert.equal(readdirSync(inbox).length,1);
  assert.equal(readFileSync(join(inbox,'application-'+op+'.json'),'utf8'),fixed.original);
  await close();
  assert.equal((await start()('inspect')).status,'received');
  await assert.rejects(start()('submit',op),{code:'WALLET_CLIENT_QUERY_ONLY'});
  // Use a separate protected test profile and a client journal stopped at
  // the durable sent marker. No production record is deleted or reset.
  const other=fresh(t),j=originalJournal(join(other,'wallet-client-applications-v1'));
  j.claim('request',op,fixed.original);j.claim('sent',op,fixed.digest);
  const originalIdentity=()=>({deviceId:dev,publicBinding:b});
  const resume=walletClientIntake({profilePath:other,isolated:true,vault:{authorization:{
    current:()=>({account:b.owner,assert(){}})},readWalletApplicationBinding:originalIdentity}});
  const remote=openIntake('isolated',other);server=await remote.listen();
  assert.equal((await resume('inspect')).status,'unknown');
  assert.equal((await resume('lookup',op)).status,'unknown');assert.equal(remote.lookup(op),null);
  await assert.rejects(resume('submit',op),{code:'WALLET_CLIENT_QUERY_ONLY'});
  await close();
  const reopened=openIntake('isolated',profilePath);server=await reopened.listen();
  assert.equal(reopened.lookup(op).digest,fixed.digest);
  const result=await start()('lookup',op);
  assert.equal(result.status,'received');assert.equal(result.authorized,false);assert.equal(result.registered,false);
  assert.equal(canonicalJSON(result).includes(b.pkA),false);
});
