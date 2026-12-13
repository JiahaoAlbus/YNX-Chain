import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {principals,inspectRuntime,preflight} from './preflight.mjs';
import {dependencies,inspectPlacement} from './runtime.mjs';
import {sha,file} from '../../../commissioning/stage.mjs';
import {render} from '../broker.mjs';

test('public role plan has one uid, group and system namespace per non-subject duty',()=>{
  for(const key of ['role','uid','gid','name'])assert.equal(new Set(principals.map(p=>p[key])).size,3);
  for(const {uid,gid,role} of principals){
    const src=render(role,String(uid),String(gid));
    assert.match(src,/if\(!claim_first_use\(\)\)/);
    assert.ok(src.includes('role-'+role+'-aes')&&src.includes('#define ROLE_UID '+uid)&&src.includes('#define ROLE_GID '+gid));
    assert.ok(src.includes('setgroups(1,&group)||setgid(group)||setuid(ROLE_UID)'));
  }
  assert.throws(()=>inspectPlacement('subject'),{code:'ROLE_RUNTIME_REVIEW'});
});
test('wrong or extra dynamic-library loads cannot silently enter the frozen dependency graph',()=>{
  const text='Load command 0\n  cmd LC_LOAD_DYLIB\n  name /usr/lib/libSystem.B.dylib (offset 24)\n';
  assert.deepEqual(dependencies(text,false),{dependencies:['/usr/lib/libSystem.B.dylib'],rpaths:[]});
  for(const path of ['@rpath/libnode.147.dylib','@loader_path/sibling.dylib','/tmp/foreign.dylib','/usr/lib/../../tmp/bad.dylib'])
    assert.throws(()=>dependencies(text.replace('/usr/lib/libSystem.B.dylib',path),false));
  assert.throws(()=>dependencies(text+'Load command 1\n cmd LC_RPATH\n path /tmp (offset 12)\n',false));
  assert.throws(()=>dependencies(text+'Load command 1\n cmd LC_DYLD_ENVIRONMENT\n',false));
});
test('check the frozen local inputs without opening any original role records',()=>{
  const path=join(import.meta.dirname,'runtime-review.json');
  const plan=file(path);
  assert.equal(sha(plan),'1e6ca1f35bc710fb182be84536624838701d16fa2369f8157cd15ae9a90f7f97');
  const report=JSON.parse(plan);
  assert.equal(report.admissionGranted,false);
  assert.equal(report.entries.length,26);
  assert.equal(Object.keys(report.absoluteBindings).length,28);
  assert.equal(report.retainAbsolutePaths.length,24);
  assert(!plan.includes('/Users/'));
  assert.equal(inspectRuntime(process.execPath).verifiedDeployment,false);
  const prior=preflight();
  assert(!prior.installApproved&&!prior.activated);
  assert.ok(prior.blockers.includes('INDEPENDENT_OPERATOR_APPROVAL_REQUIRED'));
});
