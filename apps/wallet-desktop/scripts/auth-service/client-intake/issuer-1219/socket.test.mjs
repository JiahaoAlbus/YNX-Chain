// Run explicitly on an installed test package. Only public fixture data enter a fresh isolated journal.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,lstatSync,rmdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {file,sha} from '../../commissioning/stage.mjs';
const [stage,pin,app,qa]=process.argv.slice(2);
assert.equal(process.argv.length,6);
assert.equal(lstatSync(qa).mode&0o777,0o700);
const sub='apps/wallet-desktop',receiver=join(stage,sub),client=join(app,'Contents/Resources',sub);
const entry=join(receiver,'scripts/auth-service/client-intake');
const load=path=>import(pathToFileURL(path));
const {host}=await load(join(entry,'issuer-1219/host.mjs'));
assert.equal((await host(['verify',pin])).state,'verified-private-reader');
const {readIntakeOriginal}=await load(join(entry,'receive.mjs'));
const {localIntakeEndpoint}=await load(join(client,'src/wallet-client-ledger.mjs'));
const {walletClientIntake}=await load(join(client,'src/wallet-client-intake.mjs'));
const {clientNetwork}=await load(join(client,'src/wallet-client-application.mjs'));
const {reconcileReview}=await load(join(receiver,'src/wallet-client-review.mjs'));
const {PQ_PROTOCOL_VERSION,PQ_SUITE}=await load(join(stage,'packages/wallet-auth/src/pq-wallet-contract.js'));
const x=JSON.parse(readFileSync(new URL('../../../../test/fixtures/pq-account-initial-public.json',import.meta.url))).expected;
const b={protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,chainId:clientNetwork,owner:x.owner,
 pkA:Buffer.from(x.pkA,'hex').toString('base64url'),pkB:Buffer.from(x.pkB,'hex').toString('base64url')};
const home=mkdtempSync(join(qa,'inbox-')),pkt=join(home,'original.ynxreview');
const clientAt=()=>walletClientIntake({profilePath:home,isolated:true,chooseReviewFile:async()=>pkt,
 vault:{authorization:{current:()=>({account:b.owner,assert(){}})},
  readWalletApplicationBinding:async()=>({deviceId:'wm-'+'39'.repeat(32),publicBinding:b})}});
const socketParent=dirname(localIntakeEndpoint(home));
assert.equal(lstatSync(socketParent,{throwIfNoEntry:false}),undefined);
async function runOnce(job){
 const child=spawn(process.execPath,['--no-addons','--no-global-search-paths','--disable-sigusr1',
  join(entry,'receive.mjs'),'start','isolated',home],{env:{HOME:'/var/empty',PATH:'/usr/bin:/bin'},stdio:['ignore','pipe','pipe']});
 const exit=once(child,'exit');
 const timer=setTimeout(()=>child.kill('SIGTERM'),15000);
 try{
  const first=await Promise.race([once(child.stdout,'data'),exit.then(()=>[])]);
  assert.equal(first[0]?.toString().trim(),JSON.stringify({listening:true,mode:'isolated',authority:false}));
  await job();
 }finally{
  clearTimeout(timer);
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
  assert.equal((await exit)[0],0);
 }
}
const send=clientAt(),op=(await send('inspect')).operationId;
let original;
await runOnce(async()=>{
 const receipt=await send('submit',op);
 assert.equal(receipt.status,'received');assert.equal(receipt.authorized,false);
 original=readIntakeOriginal('isolated',home,op);
 assert.equal(original.operationId,op);
});
const revived=clientAt();
assert.equal((await revived('inspect')).status,'received');
await assert.rejects(revived('submit',op),{code:'WALLET_CLIENT_QUERY_ONLY'});
await runOnce(async()=>{
 const result=await revived('lookup',op);
 assert.equal(result.status,'received');assert.equal(result.authorized,false);
 assert.equal(result.registered,false);
 assert.equal(readIntakeOriginal('isolated',home,op).original,original.original);
});
const saved=await revived('export',op);
const packet=file(pkt),match=reconcileReview(packet,original);
assert.equal(saved.publicFile,sha(packet));
assert.equal(match.profile,'isolated-application');
assert.equal(match.authorized,false);
assert.equal(readdirSync(join(home,'isolated-received-v1')).length,1);
assert.equal(readdirSync(socketParent).length,0);
rmdirSync(socketParent);
console.log(JSON.stringify({received:true,originalRetained:true,readerProcesses:2,replayRefused:true,exported:true,
 installedCode:true,isolated:true,authorized:false,registered:false,identityVerified:false}));
