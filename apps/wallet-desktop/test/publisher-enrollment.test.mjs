import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,realpath,stat} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {exportPublicReview} from '../src/publisher-host.mjs';
import {DesktopKeyLifecycle} from '../src/key-lifecycle.mjs';
import {PasswordWalletVault} from '../src/password-wallet-vault.mjs';

const worker=new URL('./publisher-enrollment.test.mjs',import.meta.url);
function open(filePath){
  const life=new DesktopKeyLifecycle();life.setFocused(true);
  const vault=new PasswordWalletVault({filePath,authorization:life});
  life.authorizer=vault.authorizer();
  return {life,vault,call:params=>life.run(()=>vault.originalPublisherEnrollment(params))};
}
if(process.argv[2]==='public-readback'){
  let input='';
  process.stdin.setEncoding('utf8');
  for await(const chunk of process.stdin)input+=chunk;
  const {filePath,account,password}=JSON.parse(input);
  const {life,call}=open(filePath);
  life.setAccount(account);
  try{
    await life.unlock({password});
    process.stdout.write(JSON.stringify(await call({action:'read'})));
  }finally{life.lock();}
}else test('dedicated encrypted Vault keeps the same unregistered publisher key across process exit', async t=>{
  const filePath=join(await mkdtemp(join(tmpdir(),'wallet-publisher-')),'vault.json');
  const {life,vault,call}=open(filePath);
  t.after(()=>life.lock());
  const password=randomBytes(24).toString('base64url');
  await life.custody(guard=>vault.setup({password,confirmation:password},guard));
  await life.unlock({password});
  const {account}=await life.run(()=>vault.createAccount());
  life.setAccount(account);
  await life.unlock({password});
  const original=await call({action:'read'});
  assert.equal(original.readback.holderPublicKey,null);
  const prep={action:'prepare-holder',snapshotDigest:original.snapshotDigest,allowCatalogUpgrade:true};
  await assert.rejects(call({...prep,allowCatalogUpgrade:false}));
  await assert.rejects(call({...prep,holder:{}}));
  assert.deepEqual(await call({action:'read'}),original);
  const result=await call(prep);
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(result.readback.holderPublicKey));
  assert.equal(result.readback.rootAnchor,null);
  assert.match(result.account,/^0x[a-fA-F0-9]{40}$/);
  if(process.platform!=='win32'){
    const root=await realpath(dirname(filePath));
    const dir=exportPublicReview(root,result);
    const exported=await readFile(join(dir,'readback.json'));
    assert.deepEqual(JSON.parse(exported),result.readback);
    assert.deepEqual(JSON.parse(await readFile(join(dir,'selection.json'))),{
      account:result.account,vaultId:result.vaultId,snapshotDigest:result.snapshotDigest,
      readbackSHA256:createHash('sha256').update(exported).digest('hex')});
    assert.equal((await stat(dir)).mode&0o077,0);
    assert.notEqual(exportPublicReview(root,result),dir);
  }
  assert.deepEqual(result.readback.operations,[]);
  assert.ok(!JSON.stringify(result).includes('privateKey'));
  assert.ok(!(await readFile(filePath,'utf8')).includes(result.readback.holderPublicKey));
  await assert.rejects(call(prep));
  await assert.rejects(call({...prep,snapshotDigest:result.snapshotDigest}));
  await assert.rejects(call({action:'begin',snapshotDigest:result.snapshotDigest,operatorDigest:'0'.repeat(64)}));
  assert.deepEqual(await call({action:'read'}),result);
  life.lock();
  await assert.rejects(call({action:'read'}));
  const cold=spawnSync(process.execPath,[fileURLToPath(worker),'public-readback'],{
    timeout:30000,input:JSON.stringify({filePath,account,password}),encoding:'utf8'});
  assert.equal(cold.status,0,cold.stderr);
  assert.deepEqual(JSON.parse(cold.stdout),result);
});
