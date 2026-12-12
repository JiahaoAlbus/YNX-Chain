import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

test('folder CLI owns one POST across concurrent processes and recovers the same receipt after a lost ACK', async t => {
  const dir = await mkdtemp(join(tmpdir(),'cloud-folder-cli-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const receiptPath = join(dir,'folder.json');
  let posts = 0, committed = false, releaseResponse, postArrived;
  const entered = new Promise(resolve => { postArrived = resolve; });
  const hold = new Promise(resolve => { releaseResponse = resolve; });
  const server = createServer(async (req,res) => {
    const send = (value, status=200) => res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(value));
    if (req.method==='GET' && req.url==='/api/v1/session') {
      return send({schemaVersion:1,account:'PUBLIC_ACCOUNT',product:'cloud',scopes:['files.write'],issuedAt:'2026-11-01T00:00:00Z',expiresAt:'2026-12-01T00:00:00Z'});
    }
    if (req.method==='POST' && req.url==='/api/v1/objects') {
      posts++;
      for await (const _ of req) { /* Drain the request before simulating a lost response. */ }
      if (posts>1) return send({error:'Duplicate POST'},409);
      postArrived(req.headers['idempotency-key']);
      await hold;
      committed = true;
      return req.socket.destroy();
    }
    if (req.method==='GET' && req.url==='/api/v1/object-operations/PUBLIC_original_folder_0001') {
      return committed ? send({outcome:'COMMITTED',kind:'folder',objectId:'PUBLIC_FOLDER',parentId:'PUBLIC_PARENT'}) : send({},404);
    }
    if (req.method==='GET' && req.url==='/api/v1/objects/PUBLIC_FOLDER') return send({id:'PUBLIC_FOLDER',kind:'folder',parentId:'PUBLIC_PARENT'});
    return send({},500);
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => { releaseResponse(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const endpoint = `http://127.0.0.1:${server.address().port}/api/v1`;
  const receipt = {schemaVersion:1,kind:'folder-create',account:'PUBLIC_ACCOUNT',product:'cloud',endpoint,name:'Notes',parentId:'PUBLIC_PARENT',requestID:'PUBLIC_original_folder_0001',state:'PREPARED'};
  const cli = process.env.YNX_CLOUD_TEST_CLI ?? fileURLToPath(new URL('./cloud.mjs',import.meta.url));
  const run = () => new Promise(resolve => execFile(process.execPath,[cli,'folder-original','Notes',receiptPath,'PUBLIC_PARENT'],{
    env:{PATH:'/usr/bin:/bin',YNX_CLOUD_API:endpoint,YNX_CLOUD_TOKEN:'PUBLIC_session',YNX_CLOUD_LOCAL_HTTP:'1'},timeout:25000,
  }, (error,stdout,stderr) => resolve({error,stdout,stderr})));
  await writeFile(receiptPath,JSON.stringify(receipt),{mode:0o600});
  const first = run();
  let timer;
  try {
    assert.equal(await Promise.race([entered,first.then(result => { throw Error(`CLI exited before folder POST: ${result.stderr}`); }),new Promise((_,reject) => { timer=setTimeout(() => reject(Error('folder POST never arrived')),15000); })]),receipt.requestID);
  } finally { clearTimeout(timer); }
  // Model the durable claim surviving while the journal still says PREPARED.
  // This can occur if a process dies between the two local writes.
  await writeFile(receiptPath,JSON.stringify(receipt),{mode:0o600});
  const fingerprint = createHash('sha256').update(JSON.stringify([endpoint,receipt.account,receipt.product,receipt.name,receipt.parentId])).digest('hex');
  const second = await run();
  assert.equal(posts,1);
  assert.equal(JSON.parse(second.stderr).outcome,'UNKNOWN');
  assert.deepEqual(JSON.parse(await readFile(`${receiptPath}.folder-enter`,'utf8')),{schemaVersion:1,requestID:receipt.requestID,fingerprint});
  releaseResponse();
  assert.equal(JSON.parse((await first).stderr).outcome,'UNKNOWN');
  const recovered = await run();
  assert.equal(recovered.error,null,recovered.stderr);
  assert.equal(JSON.parse(recovered.stdout).objectId,'PUBLIC_FOLDER');
  assert.equal(JSON.parse(await readFile(receiptPath,'utf8')).state,'COMMITTED');
  assert.equal(posts,1);
});
