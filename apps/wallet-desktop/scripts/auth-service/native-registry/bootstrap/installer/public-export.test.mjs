// Public values only. Do not create administrative decisions or emulate UIDs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {scope} from './export-original.mjs';
import {distinct,pins} from './collect-original.mjs';

const roles=['root','profile','current'];
const repeated=(i,len=64)=>i.toString(16).repeat(len);
const mapping=(n,fn)=>Object.fromEntries(roles.map((key,i)=>[key,fn(n+i)]));
test('the desktop operator cannot export from a role, keychain, or actor',()=>{
  const one=repeated(1),two=repeated(2);
  assert.throws(()=>scope('subject',one,two));
  assert.throws(()=>scope('root',one,one));
  assert.throws(()=>scope('current','',two));
  for(const [i,role] of roles.entries()){
    const u=481+i;
    assert.notEqual(process.getuid(),u);
    assert.equal(scope(role,one,two).uid,u);
    const run=spawnSync(process.execPath,['--no-addons','--no-global-search-paths','--disable-sigusr1',
      join(import.meta.dirname,'export-original.mjs'),role,one,two],
      {encoding:'utf8',timeout:5000,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty'}});
    assert.equal(run.status,1);
    assert.equal(run.stdout,'');
    assert.equal(JSON.parse(run.stderr).code,'ROLE_EXPORT_PRINCIPAL');
  }
});
test('the four public proposals must use independent owners and both key branches',()=>{
  const data=i=>({owner:'0x'+repeated(i,40),pkA:repeated(i,5184),pkB:repeated(i,128)});
  const proposals={...mapping(1,data),subject:data(4)};
  distinct(proposals);
  for(const key of ['owner','pkA','pkB']){
    const p=structuredClone(proposals);
    p.root[key]=p.subject[key];
    assert.throws(()=>distinct(p),/ROLE_COLLECT_DISTINCT/);
  }
  assert.throws(()=>distinct({...proposals,profile:{...proposals.profile,scope:'unknown'}}));
  assert.throws(()=>distinct({...proposals,subject:null}));
  assert.throws(()=>distinct({...proposals,current:{...proposals.current,pkA:repeated(0,5184)}}));
});
test('reject missing original pin, duplicated proposal and unrecognized controls',()=>{
  const data={version:1,requestSHA256:repeated(1),compareSHA256:repeated(2),
    proposals:mapping(3,repeated),exports:mapping(6,repeated)};
  pins(data);
  assert.throws(()=>pins({...data,proposals:{}}));
  assert.throws(()=>pins({...data,compareSHA256:repeated(0)}));
  assert.throws(()=>pins({...data,exports:data.proposals}));
  assert.throws(()=>pins({...data,approval:true}));
});
