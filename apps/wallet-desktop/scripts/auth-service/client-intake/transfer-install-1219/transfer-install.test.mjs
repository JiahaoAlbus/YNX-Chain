// PUBLIC DATA, exact pre-existing offline code graphs and isolated real files.
// This suite never calls rootCommand, starts a service or constructs a grant.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import ops from './install.cjs';
import {fixedReview,comparisonResult,run} from './prepare.mjs';
import {applicationRef,ack} from '../activation-1219/lookup.mjs';
import {loadTransferCodecs} from '../transfer-current-1219/reader.mjs';
import {decode,directory,format,locations} from '../attach-current-1219/selection.mjs';
import {file,sha} from '../../commissioning/stage.mjs';

const [root,work]=process.argv.slice(2);
assert.equal(process.argv.length,4);
assert.ok(process.getuid()>0&&process.getuid()===process.geteuid()&&process.umask()===0o077);
assert.equal(fs.realpathSync.native(work),work);
const s=fs.lstatSync(work);
assert.ok(s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o7777)===0o700);
assert.deepEqual(fs.readdirSync(work),[]);
const now=()=>{};
const args=Array.from({length:6},(_,i)=>sha('PUBLIC LABEL '+i));
const p=ops.pins(args);
const {c,files,codec}=await loadTransferCodecs(root);
const load=name=>import(pathToFileURL(join(root,'apps/wallet-desktop/src/wallet-client-'+name+'.mjs')));
const {walletApplication,clientNetwork}=await load('application');
const {reviewPacket}=await load('review');
const {PQ_PROTOCOL_VERSION,PQ_SUITE}=await c.load('src/pq-wallet-contract.js');
const sample=JSON.parse(file(fileURLToPath(new URL('../../../../test/fixtures/pq-account-initial-public.json',import.meta.url))));
assert.equal(sample.realAccount,false);
const {owner,pkA,pkB}=sample.expected;
const binding={chainId:clientNetwork,owner,protocolVersion:PQ_PROTOCOL_VERSION,suite:PQ_SUITE,
  pkA:Buffer.from(pkA,'hex').toString('base64url'),pkB:Buffer.from(pkB,'hex').toString('base64url')};
const row=walletApplication(binding,'wm-'+'4c'.repeat(32),'installed-application');
const {operationId,digest}=row;
const app=applicationRef(operationId,row.original);
const packet=reviewPacket(row,ack(app).toString());
const reference={operationId,digest,packetSHA256:sha(packet)};
const expected={operationId,applicationReference:app.reference,reviewReference:sha(c.canonical(reference)),
  planSHA256:p.plan};
const data=codec.encode(row,packet,reference,expected);
const marker=Buffer.from('PUBLIC ATTEMPT CONTROL');
const control=Buffer.from('PUBLIC TEST ONLY, NOT AN INDEX');
function isolated(name){
  const dir=join(work,name);
  fs.mkdirSync(dir,{mode:0o700});
  return Object.fromEntries(['transfer','index','attempt'].map(k=>[k,join(dir,k)]));
}
function attempt(paths,verify=now,makeIndex=()=>control){
  return ops.publish(paths,data,verify,makeIndex,marker);
}
function unchanged(paths){
  const before=Object.values(paths).map(path=>fs.existsSync(path)?sha(file(path)):null);
  assert.throws(()=>attempt(paths),{code:'CURRENT_INSPECT_ONLY'});
  assert.deepEqual(Object.values(paths).map(path=>fs.existsSync(path)?sha(file(path)):null),before);
}
test('exact new release graph + exact V4 reviewer reject an old or caller-selected SDK',async()=>{
  const api=await fixedReview();
  assert.equal(typeof api.reviewPair,'function');
  assert.equal(p.gateway,'347662ab729509dcebf74b3c0a0cd05fa46c92169050c85d7aa13c4661e33ba4');
  assert.equal(p.release,'ecbd06a7b890493c2e6a93e6ef74da4da3725ff807f0fb1805bdac0e526aa9bf');
  const request={version:1,sdkDigest:c.inputs.stamp.digest,gatewayDigest:p.gateway,
    rootPlan:null,manifest:null,storage:null,subjects:[]};
  assert.throws(()=>api.checkRequest(c,request),{code:'WALLET_PAIR_SUBJECTS'});
  assert.throws(()=>api.checkRequest(c,{...request,gatewayDigest:c.inputs.stamp.digest}),{code:'WALLET_PAIR_GRAPH'});
  assert.throws(()=>comparisonResult({status:'PENDING_TWO_INDEPENDENT_REVIEWS'},p,{}),{code:'CURRENT_PAIR_REVIEW'});
  assert.throws(()=>ops.pins([...args,p.gateway]),{code:'CURRENT_INDEPENDENT_PINS'});
  assert.throws(()=>ops.pins([...args.slice(0,5),args[1]]),{code:'CURRENT_INDEPENDENT_PINS'});
});
test('activation reference, independent reviewed packet and cold DATA bytes agree',()=>{
  const transfer=ops.document(data);
  const original=ops.applicationDATA(transfer);
  assert.equal(original.applicationReference,app.reference);
  assert.equal(original.reviewReference,expected.reviewReference);
  assert.deepEqual(original.reference,reference);
  assert.deepEqual(original.body.identity,row.body.identity);
  assert.throws(()=>ops.applicationDATA({...transfer,reviewReference:app.reference}),{code:'CURRENT_REFERENCES'});
  assert.throws(()=>ops.applicationDATA({...transfer,applicationReference:expected.reviewReference}),
    {code:'CURRENT_REFERENCES'});
  assert.throws(()=>ops.applicationDATA({...transfer,reference:{...reference,packetSHA256:sha('different')}}),
    {code:'CURRENT_REFERENCES'});
  assert.throws(()=>codec.decode(data,{...expected,planSHA256:sha('different')}));
  assert.throws(()=>ops.document(Buffer.concat([data,Buffer.from('\n')])) ,{code:'CURRENT_ENCODING'});
});
test('staging and fixed locations match the production selection contract without touching it',async()=>{
  const result=JSON.parse(await run(['locate',...args]));
  assert.equal(result.authorized,false);
  assert.equal(result.maySign,false);
  assert.equal(result.staging,ops.staged(p));
  assert.equal(result.transfer,locations(p.registration).transfer);
  assert.equal(result.index,locations(p.registration).index);
  assert.equal(ops.fmt,format);assert.equal(ops.directory,directory);
  assert.notEqual(result.staging,ops.staged(ops.pins([...args.slice(0,5),sha('different reader')])));
  assert.throws(()=>ops.locations('../other'));
  await assert.rejects(run(['review',...args]),{code:'CURRENT_REVIEW_USAGE'});
  await assert.rejects(run(['inspect',...args]),{code:'CURRENT_REVIEW_USAGE'});
});
test('exclusive publication orders attempt, data and index with on-disk readback; ordinary files never admit',()=>{
  const paths=isolated('ordered');
  attempt(paths,now,()=>{
    assert.equal(ops.state(paths),'data-only');
    assert.deepEqual(file(paths.attempt),marker);
    assert.equal(fs.lstatSync(paths.attempt).mode&0o7777,0o600);
    assert.deepEqual(file(paths.transfer),data);
    assert.deepEqual(codec.decode(file(paths.transfer),expected),packet);
    return control;
  });
  assert.equal(ops.state(paths),'both-present');
  assert.equal(fs.lstatSync(paths.index).mode&0o7777,0o444);
  assert.equal(fs.lstatSync(paths.transfer).mode&0o7777,0o444);
  const ref=files.ref(paths.transfer);
  const unprotected=Buffer.from(ops.canonical({format,registrationDigest:p.registration,
    selection:{...expected,transfer:ref}}));
  assert.throws(()=>decode(unprotected,p.registration,files),{code:'WALLET_LINK_SELECTION'});
  assert.throws(()=>ops.indexBytes(p.registration,expected,ref),{code:'CURRENT_INDEX_TARGET'});
  const lease=ops.retained();
  try{assert.throws(()=>lease.hold(paths.transfer,65536),{code:'CURRENT_DIRECTORY'});}
  finally{lease.close();}
  assert.throws(()=>lease.current(),{code:'CURRENT_CLOSED'});
  unchanged(paths);
});
test('attempt-only or data-only interruption preserves the first failure and blocks re-entry',()=>{
  const claim=isolated('claimed');
  const refused=Error('PUBLIC PRE-DATA STOP');
  assert.throws(()=>attempt(claim,()=>{if(fs.existsSync(claim.attempt))throw refused;}),e=>e===refused);
  assert.equal(ops.state(claim),'attempt-only');
  assert.equal(fs.existsSync(claim.transfer),false);
  unchanged(claim);
  const paths=isolated('interrupted');
  const first=Error('PUBLIC SERVICE STOP');
  assert.throws(()=>attempt(paths,now,()=>{throw first;}),e=>e===first);
  assert.equal(ops.state(paths),'data-only');
  assert.deepEqual(file(paths.transfer),data);
  unchanged(paths);
});
test('an index that already exists, races data publication or is a dangling symlink is never overwritten',()=>{
  const paths=isolated('index');
  fs.writeFileSync(paths.index,control,{flag:'wx'});
  assert.equal(ops.state(paths),'index-only');
  unchanged(paths);
  const race=isolated('race');
  assert.throws(()=>attempt(race,now,()=>{
    fs.writeFileSync(race.index,Buffer.from('UNRELATED'),{flag:'wx'});
    return control;
  }),{code:'EEXIST'});
  assert.equal(file(race.index).toString(),'UNRELATED');unchanged(race);
  const dangling=isolated('dangling');
  fs.symlinkSync('missing',dangling.index);
  assert.throws(()=>attempt(dangling),{code:'CURRENT_INSPECT_ONLY'});
  assert.equal(fs.readlinkSync(dangling.index),'missing');
  assert.equal(fs.existsSync(dangling.attempt),false);
});
test('expired, future and unexpected environment inputs cannot enter publication',()=>{
  const time=Date.now();
  assert.throws(ops.guardTime(time-10,time),{code:'CURRENT_WINDOW'});
  assert.throws(ops.guardTime(time+60000,time+90000),{code:'CURRENT_WINDOW'});
  const env={HOME:'/var/empty',PATH:'/usr/bin:/bin',LC_ALL:'C',TZ:'UTC'};
  assert.equal(ops.cleanEnvironment(env,process.getuid()),true);
  assert.equal(ops.cleanEnvironment({...env,NODE_OPTIONS:'unexpected'},process.getuid()),false);
  const result=spawnSync(process.execPath,['--no-addons','--no-global-search-paths','--disable-sigusr1',
    '--input-type=module','-e',`import ops from './install.cjs';
      if(!ops.cleanEnvironment(process.env,process.getuid()))process.exitCode=1;`],
    {env,cwd:import.meta.dirname,timeout:3000});
  assert.equal(result.status,0);
});
test('a second process sees the original attempt and data after an exit in the gap, without publishing',()=>{
  const paths=isolated('cold');
  const args=['--no-addons','--no-global-search-paths','--disable-sigusr1','--input-type=module','-e'];
  const setup=`import ops from './install.cjs';import fs from 'node:fs';
    if(process.getuid()===0||process.umask()!==0o077)process.exit(5);
    const paths=JSON.parse(process.argv[1]);`;
  const spawn=(body,input)=>spawnSync(process.execPath,[...args,setup+body,JSON.stringify(paths)],
    {env:{HOME:'/var/empty',PATH:'/usr/bin:/bin'},cwd:import.meta.dirname,input,timeout:5000});
  const exit=spawn(`
    const original=fs.readFileSync(0);
    ops.publish(paths,original,()=>{},()=>process.exit(86),Buffer.from('PUBLIC ATTEMPT'));
    process.exitCode=7;`,data);
  assert.equal(exit.status,86);
  assert.equal(ops.state(paths),'data-only');
  const read=spawn(`const raw=fs.readFileSync(paths.transfer);
    if(ops.state(paths)!=='data-only'||ops.sha(raw)!==fs.readFileSync(0,'utf8'))process.exit(9);
    const item=ops.applicationDATA(ops.document(raw));
    process.stdout.write(item.operationId);`,sha(data));
  assert.equal(read.status,0);
  assert.equal(read.stdout.toString(),operationId);
  assert.deepEqual(codec.decode(file(paths.transfer),expected),packet);
  unchanged(paths);
});
test('authority flags or missing official history cannot be inferred from public transfer data',()=>{
  const original=ops.document(data);
  const bytes={'transfer.data':data,'plan.json':Buffer.from('{}'),'capture.json':Buffer.from('{}'),
    'activation.json':Buffer.from('{}'),'issuer-check.json':Buffer.from('{}'),'history.json':Buffer.from('{}')};
  assert.equal(ops.applicationDATA(original).operationId,operationId);
  assert.throws(()=>ops.compare({bytes,hashes:{}},p),{code:'CURRENT_ACTIVATION'});
  const policy={enabled:true,owner,networkId:clientNetwork,records:[],activeRevision:'1'};
  assert.throws(()=>ops.subjectDATA(Buffer.from(ops.canonical(policy)),binding),{code:'CURRENT_REVISION'});
  assert.throws(()=>ops.subjectDATA(Buffer.from(ops.canonical({...policy,
    records:[{owner,revision:'1',pkA,pkB:'00'.repeat(64)}]})),binding),{code:'CURRENT_ACCOUNT_KEYS'});
});
