import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {render,project,checkCandidates} from './report.mjs';
import {verify} from './packet.mjs';
const [dir,pin]=process.argv.slice(2);
assert.equal(process.argv.length,4);
verify(dir,pin);
const result=JSON.parse(fs.readFileSync(join(dir,'OBSERVATION.json')));
const recorded=Date.parse(result.measuredAtUTC);
function data(){
  const rows=result.rows.map(r=>({...r,attempt:'NO_LOCAL_MARKER_RESULT_UNKNOWN',
    state:'UNASSIGNED',observed:'DO-NOT-PRINT'}));
  return {final:rows.slice(0,3),device:rows.slice(3),metadataComplete:false,localOnly:true,
    operatorApproved:true,serviceKey:'DO-NOT-PRINT',selectedRuntime:{sha256:result.pins.reader,
      runtimeMatches:true,protectedPath:false,nonSystemDependencies:0}};
}
test('public fields only, unassigned is not permission or a previous-operation verdict',()=>{
  const r=project(data(),recorded);
  assert.equal(r.next,'SCOPE_REVIEW');
  assert.equal(r.originalResult,'UNKNOWN');
  for(const k of ['mayRetry','mayInstall','mayAuthorize','maySign','mayCreate','permissionToLaunch','keychainAccessed'])
    assert.equal(r[k],false);
  assert.doesNotMatch(JSON.stringify(r)+render(r),/DO-NOT-PRINT|\/Users\/|<script|https?:\/\/|href=|\b[0-9A-F]{8}-[0-9A-F]{4}-/i);
  assert.throws(()=>render({...r,mayRetry:true}));
  assert.throws(()=>checkCandidates({},{}));
});
test('either set of roles with first-use evidence always asks for original recovery',()=>{
  for(const rows of ['final','device']){
    const obs=data();
    obs.final[0].state='CONFLICT';
    assert.equal(project(obs,recorded).next,'DIRECTORY_CONFLICT');
    obs[rows][0].attempt='FIRST_USE_PRESENT_RESULT_UNKNOWN';
    const old=project(obs,recorded);
    assert.equal(old.next,'ORIGINAL_ONLY');
    assert.match(render(old),/先核对原结果/);
    assert.equal(old.mayRetry,false);
  }
});
test('different role identity, directory, dependency or scope refuses projection',()=>{
  for(const tweak of [x=>x.final[0].name='U',x=>x.device[1].uid=481,x=>x.localOnly=false,
    x=>x.selectedRuntime.nonSystemDependencies++,x=>x.device[0].state='INJECTED',x=>x.device[0].attempt='ok']){
    const o=data();tweak(o);assert.throws(()=>project(o,recorded));
  }
});
test('complete directory metadata never proves key custody or approval',()=>{
  const o=data();o.metadataComplete=true;
  for(const row of [...o.device,...o.final])row.state='PRESENT';
  const v=project(o,recorded);
  assert.equal(v.next,'EXISTING_HOST_REVIEW');
  assert.equal(v.protectedKeys,'NOT_CHECKED');assert.equal(v.approval,'NOT_CHECKED');
  assert.equal(v.maySign,false);
});
test('offline read rejects a foreign digest, changed instructions, or an extra file',()=>{
  assert.throws(()=>verify(dir,'0'.repeat(64)));
  const q=fs.mkdtempSync(join(dirname(dir),'negative-'));
  for(const p of fs.readdirSync(dir))fs.copyFileSync(join(dir,p),join(q,p));
  fs.appendFileSync(join(q,'OPERATIONS.txt'),'PUBLIC-INVALID');
  assert.throws(()=>verify(q,pin),{code:'PUBLIC_PACKET_CHANGED'});
  fs.writeFileSync(join(q,'extra.txt'),'PUBLIC');
  assert.throws(()=>verify(q,pin),{code:'PUBLIC_PACKET_EXTRA'});
  assert.equal(verify(dir,pin).authorized,false);
});
