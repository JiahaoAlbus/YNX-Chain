// Explicit isolated controls against a supplied, already verified package and installed desktop.
// Public projection only. No wallet profile, secrets, authority, submit or service.
import {strict as assert} from 'node:assert';
import {realpathSync,lstatSync,mkdtempSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {applicationRef,localOriginal,ack,packet} from './lookup.mjs';
import {file,sha} from '../../commissioning/stage.mjs';
import {reader,slots} from '../installer-1219/graph.mjs';

const [stage,app,qa]=process.argv.slice(2);
assert.equal(process.argv.length,5);
assert.equal(process.umask(),0o077);
assert.ok(process.getuid()>0&&process.getuid()===process.geteuid());
assert.equal(realpathSync.native(qa),qa);
assert.equal(lstatSync(qa).mode&0o7777,0o700);
assert.equal(lstatSync(qa).uid,process.getuid());
assert.equal(sha(file(process.execPath)),slots.node);
reader(stage);
const entry='apps/wallet-desktop/src';
const server=join(stage,entry),client=join(app,'Contents/Resources',entry);
const load=(dir,path)=>import(pathToFileURL(join(dir,path)));
for(const name of ['wallet-client-ledger.mjs','wallet-client-application.mjs'])
 assert.ok(file(join(client,name)).equals(file(join(server,name))));
const {walletApplication,clientNetwork}=await load(client,'wallet-client-application.mjs');
const {parseWalletApplication}=await load(server,'wallet-client-application.mjs');
const {originalJournal}=await load(client,'wallet-client-ledger.mjs');
const sdk='packages/wallet-auth/src';
const {PQ_SUITE,PQ_PROTOCOL_VERSION}=await load(stage,join(sdk,'pq-wallet-contract.js'));
const {canonicalJSON}=await load(stage,join(sdk,'index.js'));
const x=JSON.parse(readFileSync(new URL('../../../../test/fixtures/pq-account-initial-public.json',import.meta.url))).expected;
const publicOnly={protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,chainId:clientNetwork,
 owner:x.owner,pkA:Buffer.from(x.pkA,'hex').toString('base64url'),pkB:Buffer.from(x.pkB,'hex').toString('base64url')};
const make=profile=>walletApplication(publicOnly,'wm-'+'38'.repeat(32),profile);
const fresh=()=>join(mkdtempSync(join(qa,'registration-')),'wallet-client-applications-v1');
const row=make('installed-application'),id=row.operationId;
const proof=applicationRef(id,row.original);
const dir=fresh(),j=originalJournal(dir);
const read=(ref=proof.reference)=>localOriginal(dir,id,ref,parseWalletApplication);
const snapshot=()=>readdirSync(dir).sort().map(f=>[f,sha(file(join(dir,f)))]);
assert.throws(()=>read());
j.claim('request',id,row.original);
assert.throws(()=>read(),{code:'INTAKE_SENT_ORIGINAL_REQUIRED'});
j.claim('sent',id,row.digest);
const before=snapshot();
const value=read();
assert.equal(value.hasStoredReceipt,false);
assert.equal(value.digest,row.digest);
assert.equal(packet(value).toString(),canonicalJSON({action:'lookup',digest:row.digest,operationId:id}));
const confirmation=canonicalJSON({version:1,operationId:id,digest:row.digest,received:true});
assert.equal(ack(value).toString(),confirmation);
assert.throws(()=>read('7'.repeat(64)),{code:'INTAKE_SENT_ORIGINAL_REQUIRED'});
assert.deepEqual(snapshot(),before);
j.claim('receipt',id,confirmation);
const confirmed=snapshot();
assert.equal(read().hasStoredReceipt,true);
assert.deepEqual(snapshot(),confirmed);
const alt=make('isolated-application');
const other=fresh(),j2=originalJournal(other);
j2.claim('request',alt.operationId,alt.original);
j2.claim('sent',alt.operationId,alt.digest);
assert.throws(()=>localOriginal(other,alt.operationId,applicationRef(alt.operationId,alt.original).reference,
 parseWalletApplication),{code:'WALLET_CLIENT_PROFILE'});
const wrong=fresh(),j3=originalJournal(wrong);
j3.claim('request',id,row.original);
j3.claim('sent',id,row.digest);
j3.claim('receipt',id,confirmation+' ');
assert.throws(()=>localOriginal(wrong,id,proof.reference,parseWalletApplication),{code:'INTAKE_RECEIPT_CHANGED'});
console.log(JSON.stringify({applicationSource:sha(file(join(client,'wallet-client-application.mjs'))),
 journalSource:sha(file(join(client,'wallet-client-ledger.mjs'))),exactCanonicalLookup:true,matchingOriginal:true,
 missingSentRefused:true,otherProfileRefused:true,otherReferenceRefused:true,changedReceiptRefused:true,
 loadedInstalledModules:true,publicControlOnly:true,contactedService:false,authority:false}));
