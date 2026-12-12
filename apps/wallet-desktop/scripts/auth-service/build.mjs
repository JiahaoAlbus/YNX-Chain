// Private Auth administrative targets only. Not an app signer or an admission tool.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {readFileSync,writeFileSync,mkdirSync,realpathSync,lstatSync} from 'node:fs';
import {join,dirname,relative,resolve} from 'node:path';

const sha=raw=>createHash('sha256').update(raw).digest('hex');
const pinned=Object.freeze({
  'native/original-host-dirfd-journal.h':'5c2a2856bdde5906b5833878a44f6fc16227f07d812582335fad99fcce061a14',
  'native/original-source-current-dirfd-node.cpp':'c6e12b306fb49139f1166569be7ec08403304d0ecd90dd968d6dd7de910ae962',
  'native/original-source-root-dirfd-journal.h':'d4a8f017e7f980f227d1bb551bc43ac3566fa19b7c76614f7f1e606d2b836206',
  'native/original-source-root-dirfd-node.cpp':'acd5bbe04265a7876ca2b3718d1436c071cd9dae42b1c45d8a1c17bdfaf88e03',
  'src/original-auth-source-current-v2.js':'d53557706d84fd8722c82cd43bfa816e5d0da465188093223dc5ba2e9473afae',
  'src/original-auth-source-issuance-v2.js':'6a8540ca8fcf216e9d24874647c20a4cb7b8ea9ee4cc35694807826e1e096de5',
  'src/original-auth-identity-source-current.js':'d070a8efd603f7410e20dc6698b77039fab14070b5318accb063c4314171a724',
  'src/original-source-root-owner-v2.js':'c2d0cc665acf1820597ce73aaf5672ac45b0b30f7035f6a4341be1675fb0b1ab',
  'src/root-current-v3/original-sdk.mjs':'5a78b91465e8fd698fe24999d45fc85b7174541d907049a5dd7ad29cd59f3044',
  'scripts/ynx-wallet-gatewayd.mjs':'23b163ae4d9c825f84a2bff474e5f1cb5e15b2f42ab3ca5f9a5a9995dda7757e'
});
assert.equal(process.argv.length,4,'expected reviewed prefix.json and new private staging directory');
assert.equal(process.platform,'darwin');assert.equal(process.arch,'arm64');
assert.equal(process.versions.node,'26.7.0');assert.equal(process.versions.openssl,'3.6.4');
const inventory=JSON.parse(readFileSync(process.argv[2],'utf8'));
assert.equal(inventory.schema,'ynx-complete-normal-sdk-prefix/v1');
assert.equal(inventory.sourceCommit,'84d489866a37f7bb22a2d378ff001e4ac252d33d');
assert.equal(inventory.sourceTree,'37ff6b11bd3902acd72a0f3db225badd4d244d44');
assert.equal(realpathSync(inventory.prefix),inventory.prefix);
const root=resolve(process.argv[3]);
mkdirSync(root,{mode:0o700});
const input=join(root,'packages/wallet-auth'),out=join(root,'apps/wallet-desktop/native');
for (const folder of [join(input,'native'),out]) mkdirSync(folder,{recursive:true,mode:0o700});
const save=(file,data)=>writeFileSync(file,data,{mode:0o600,flag:'wx'});
function check(copy) {
  for(const [name,digest] of Object.entries(pinned)){
    const path=join(inventory.prefix,name);
    assert.equal(realpathSync(path),path);
    assert.ok(lstatSync(path).isFile());
    const raw=readFileSync(path);
    assert.equal(sha(raw),digest,name);
    assert.deepEqual(inventory.files.filter(f=>f.path===name),[{path:name,bytes:raw.length,sha256:digest}]);
    if(copy && name.startsWith('native/'))save(join(input,name),raw);
  }
}
check(true);
const env={PATH:'/usr/bin:/bin',HOME:root,TMPDIR:root,CLANG_MODULE_CACHE_PATH:join(root,'clang-cache')};
const build=(args)=>execFileSync('/usr/bin/xcrun',['clang++',...args],{env,cwd:root,encoding:'utf8',stdio:['ignore','pipe','inherit']});
const include=join(dirname(realpathSync(process.execPath)),'../include/node');
const targets={};
for(const kind of ['current','root']){
  const stem='original-source-'+kind+'-dirfd';
  const file=join(out,stem+'.node');
  const flags=['-std=c++17','-arch','arm64','-bundle','-undefined','dynamic_lookup','-O2','-fvisibility=hidden','-I',include,
    relative(root,join(input,'native',stem+'-node.cpp')),'-o',relative(root,file)];
  build(flags);
  const raw=readFileSync(file);
  const native=createRequire(import.meta.url)(file);
  for(const method of ['open','openV2','openV2Existing','ready','list','read','write','close'])assert.equal(typeof native[method],'function',method);
  targets[kind]={relative:relative(root,file),sha256:sha(raw),bytes:raw.length,flags};
}
check(false);
const receipt={classification:'administrative-journal-staging-only',sourceCommit:inventory.sourceCommit,sourceTree:inventory.sourceTree,pinned,
  node:process.versions.node,openssl:process.versions.openssl,nodeAPI:sha(readFileSync(join(include,'node_api.h'))),compiler:build(['--version']).split('\n')[0],targets,
  admissionGranted:false,identityIssued:false,installed:false};
save(join(root,'administrative-journals.json'),JSON.stringify(receipt,null,2)+'\n');
console.log(JSON.stringify(targets));
