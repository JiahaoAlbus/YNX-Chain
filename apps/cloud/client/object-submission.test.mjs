import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {bindBytes, bindShareTarget} from './object-client.mjs';

const cli = process.env.YNX_CLOUD_TEST_CLI ?? fileURLToPath(new URL('./cloud.mjs',import.meta.url));
const id = 'PUBLIC_OBJECT';
const requestID = 'PUBLIC_original_object_0001';
const content = Buffer.from('PUBLIC fixture bytes');
const binding = bindBytes(content);
const expectedRevision = '4';
const selection = action => ({action,objectId:id,expectedRevision});
const versions = {kind:'object-version-mutation',resultBinding:binding};
const trash = {kind:'object-trash-mutation',resultBinding:binding,resultVersion:2};
const cases = [
  {name:'upload',method:'POST',path:'/objects',args:(file,journal)=>[file,journal],
    receipt:file=>({schemaVersion:2,name:basename(file),binding,parentId:''}),result:{binding}},
  {name:'put-original',method:'PUT',path:`/objects/${id}/content`,args:(file,journal)=>[id,expectedRevision,file,journal],
    receipt:()=>({...versions,selection:{...selection('put'),contentBinding:binding}})},
  {name:'restore-original',method:'POST',path:`/objects/${id}/versions/1/restore`,args:(_,journal)=>[id,'1',expectedRevision,journal],
    receipt:()=>({...versions,selection:{...selection('restore'),historicalVersion:1}})},
  {name:'access-original',method:'PUT',path:`/objects/${id}/access/PUBLIC_TARGET`,args:(_,journal)=>[id,'PUBLIC_TARGET','deny',expectedRevision,journal],
    receipt:()=>({kind:'object-access-mutation',resultVersion:2,resultBinding:binding,selection:{...selection('access'),targetSHA256:bindShareTarget('PUBLIC_TARGET'),allow:false}})},
  {name:'grant-original',method:'PUT',path:`/objects/${id}/grant-operations/${requestID}`,args:(_,journal)=>[id,'PUBLIC_TARGET','editor','none',journal],
    receipt:()=>({kind:'object-grant-mutation',selection:{action:'grant-create',objectId:id,expectedRevision:'',targetSHA256:bindShareTarget('PUBLIC_TARGET'),role:'editor'}}),result:{grantId:'grant_0123456789abcdef01234567'}},
  {name:'trash-original',method:'POST',path:`/objects/${id}/trash`,args:(_,journal)=>[id,expectedRevision,journal],
    receipt:()=>({...trash,selection:selection('trash')})},
  {name:'restore-trash-original',method:'POST',path:`/objects/${id}/restore`,args:(_,journal)=>[id,expectedRevision,journal],
    receipt:()=>({...trash,selection:selection('restore-trash')})},
];

for (const fixture of cases) {
  test(`${fixture.name} sends one mutation and recovers the original after a lost response`, async t => {
    const dir = await mkdtemp(join(tmpdir(),'cloud-object-submit-'));
    t.after(() => rm(dir,{recursive:true,force:true}));
    const file = join(dir,'bytes.bin'), journal = join(dir,'original.json');
    await writeFile(file,content);
    const fields = fixture.receipt(file);
    let writes = 0, committed = false, release, arrived;
    const hold = new Promise(resolve => { release=resolve; });
    const entered = new Promise(resolve => { arrived=resolve; });
    const server = createServer(async (req,res) => {
      const send = (value,status=200,headers={}) => res.writeHead(status,{'Content-Type':'application/json',...headers}).end(JSON.stringify(value));
      if (req.method==='GET' && req.url==='/api/v1/session') {
        return send({schemaVersion:1,account:'PUBLIC_ACCOUNT',product:'cloud',scopes:['files.write','permissions.manage'],issuedAt:'2026-11-01T00:00:00Z',expiresAt:'2026-12-01T00:00:00Z'},200,{'X-Cloud-Object-Protocols':'trash-once-v1 grant-once-v1'});
      }
      if (req.method===fixture.method && req.url===`/api/v1${fixture.path}`) {
        writes++;
        for await (const _ of req) { /* Drain request before dropping its response. */ }
        if (writes>1) return send({error:'Duplicate mutation'},409);
        arrived(fixture.name==='grant-original'?requestID:req.headers['idempotency-key']);
        await hold;
        committed = true;
        return req.socket.destroy();
      }
      if (req.method==='GET' && req.url===`/api/v1/object-operations/${requestID}`) {
        return committed ? send({outcome:'COMMITTED',objectId:id,version:2,revision:'5',binding,selection:fields.selection,...fixture.result}) : send({},404);
      }
      return send({error:'Unexpected route'},500);
    });
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    t.after(() => { release(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    const endpoint = `http://127.0.0.1:${server.address().port}/api/v1`;
    const receipt = {schemaVersion:1,account:'PUBLIC_ACCOUNT',product:'cloud',endpoint,requestID,state:'PREPARED',...fields};
    await writeFile(journal,JSON.stringify(receipt),{mode:0o600});
    const run = () => new Promise(resolve => execFile(process.execPath,[cli,fixture.name,...fixture.args(file,journal)],{
      env:{PATH:'/usr/bin:/bin',YNX_CLOUD_API:endpoint,YNX_CLOUD_TOKEN:'PUBLIC_session',YNX_CLOUD_LOCAL_HTTP:'1'},timeout:25000,
    },(error,stdout,stderr)=>resolve({error,stdout,stderr})));
    const first = run();
    let timer;
    try {
      assert.equal(await Promise.race([entered,first.then(result=>{throw Error(`CLI exited before mutation: ${result.stderr}`);}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Mutation never arrived')),15000);})]),requestID);
    } finally { clearTimeout(timer); }
    // Model a second process resuming the journal before the state rename.
    await writeFile(journal,JSON.stringify(receipt),{mode:0o600});
    const second = await run();
    assert.equal(writes,1);
    assert.equal(JSON.parse(second.stderr).outcome,'UNKNOWN');
    release();
    assert.equal(JSON.parse((await first).stderr).outcome,'UNKNOWN');
    const result = await run();
    assert.equal(result.error,null,result.stderr);
    assert.equal(JSON.parse(result.stdout).objectId,id);
    assert.equal(JSON.parse(await readFile(journal,'utf8')).state,'COMMITTED');
    assert.equal(writes,1);
  });
}
