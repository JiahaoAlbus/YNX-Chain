// Real Native journal integration in a new macOS QA directory, never a real registry.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {existsSync,lstatSync,readFileSync,mkdirSync,mkdtempSync,realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
assert.equal(process.argv.length,3,'expected new administrative build directory only');
const root=resolve(process.argv[2]);
const receipt=JSON.parse(readFileSync(join(root,'administrative-journals.json')));
assert.equal(receipt.classification,'administrative-journal-staging-only');
assert.equal(process.versions.node,receipt.node);assert.equal(process.versions.openssl,receipt.openssl);
const base=join(homedir(),'Library/Application Support');
assert.equal(realpathSync(base),base);
const parent=mkdtempSync(join(base,'YNX-Disposable-Auth-IO-'));
assert.equal(lstatSync(parent).mode&0o777,0o700);
const entry='1'.repeat(64)+'.entered',terminal='1'.repeat(64)+'.terminal';
const raw='TEST STORAGE BYTES ONLY',outcome='TEST TERMINAL BYTES ONLY';
console.log(JSON.stringify({privateDirectory:parent}));
for(const kind of ['current','root']){
  const path=join(root,'apps/wallet-desktop/native','original-source-'+kind+'-dirfd.node');
  assert.equal(realpathSync(path),path);assert.equal(digest(readFileSync(path)),receipt.targets[kind].sha256);
  const native=createRequire(import.meta.url)(path);
  const leaf=kind+'-qa',folder=join(parent,leaf);
  function held(open,callback){
    const ref=open();
    try{return callback(ref);}finally{assert.equal(native.close(ref),undefined);}
  }
  function freshNode(command,want=0){
    const child=spawnSync(process.execPath,['--input-type=commonjs','-e',`
      const assert=require('node:assert/strict');
      const [path,parent,leaf,entry,terminal,raw,outcome]=process.argv.slice(1);
      const native=require(path);
      ${command}
    `,path,parent,leaf,entry,terminal,raw,outcome],{timeout:10000,env:{PATH:'/usr/bin:/bin'},encoding:'utf8'});
    assert.equal(child.status,want,child.stderr||child.error?.message);
  }
  held(()=>native.openV2Existing(parent,leaf),ref=>assert.throws(()=>native.ready(ref),{code:'HOST_DIRFD_OPEN_UNKNOWN'}));
  assert.equal(existsSync(folder),false);
  if(kind==='root'){
    held(()=>native.openV2(parent,leaf),ref=>assert.throws(()=>native.ready(ref),{code:'HOST_DIRFD_OPEN_UNKNOWN'}));
    assert.equal(existsSync(folder),false);
    mkdirSync(folder,{mode:0o700});
  }
  freshNode(`
    const writer=native.openV2(parent,leaf);
    native.ready(writer);native.write(writer,entry,raw);
    process.exit(73);
  `,73);
  held(()=>native.openV2Existing(parent,leaf),reader=>{
    native.ready(reader);assert.deepEqual(native.list(reader),[entry]);assert.equal(native.read(reader,entry),raw);
    freshNode(`
      const writer=native.openV2(parent,leaf);
      try{assert.throws(()=>native.ready(writer),{code:'HOST_DIRFD_WRITER_ALREADY_HELD'});}finally{native.close(writer);}
    `);
    assert.throws(()=>native.write(reader,terminal,outcome),{code:'HOST_DIRFD_RECLAIM_READ_ONLY'});
    assert.equal(existsSync(join(folder,terminal)),false);
  });
  held(()=>native.openV2(parent,leaf),writer=>{
    native.ready(writer);
    assert.equal(native.read(writer,entry),raw);
    native.write(writer,terminal,outcome);
    assert.equal(native.read(writer,terminal),outcome);
    assert.throws(()=>native.write(writer,entry,'unrelated test data'),{code:'HOST_DIRFD_OPEN_UNKNOWN'});
  });
  freshNode(`
    const reader=native.openV2Existing(parent,leaf);
    try{
      native.ready(reader);
      assert.deepEqual(native.list(reader).sort(),[entry,terminal]);
      assert.equal(native.read(reader,entry),raw);
      assert.equal(native.read(reader,terminal),outcome);
    }finally{native.close(reader);}
  `);
  console.log(JSON.stringify({kind,processExitAfterEntry:true,retainedEntry:true,conflictingWriterRejected:true,readOnlyRejectsWrites:true,overwriteRejected:true,coldReadBoth:true,issued:false}));
}
