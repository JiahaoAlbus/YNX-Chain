// Only cloned public code enters this private stage. It never contains an Electron executable.
import {strict as assert} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {lstatSync,realpathSync,readFileSync,mkdirSync,mkdtempSync,renameSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createEntry,verifyEntry,productName,version} from './entry.mjs';
const [installed,temp]=process.argv.slice(2);
assert.equal(process.argv.length,4);
assert.ok(process.getuid()>0&&process.getuid()===process.geteuid());
assert.equal(process.umask(),0o077);
assert.equal(realpathSync.native(temp),temp);
assert.equal(realpathSync.native(installed),installed);
assert.equal(lstatSync(temp).uid,process.getuid());
assert.equal(lstatSync(temp).mode&0o7777,0o700);
const src=join(installed,'Contents/Resources');
const output=mkdtempSync(join(temp,'wallet-entry-only-')),r=join(output,'Resources');
mkdirSync(r);
const dest=join(r,'apps/wallet-desktop');
const sdk=join(r,'packages/wallet-auth');
const alias=join(dest,'node_modules/@ynx-chain/wallet-auth');
const main=join(r,'app/main.mjs');
const f=(file,encoding)=>readFileSync(file,encoding);
for(const operand of ['apps/wallet-desktop/src','apps/wallet-desktop/package.json',
  'packages/wallet-auth/src','packages/wallet-auth/product-session-registry.json',
  'packages/wallet-auth/native/original-ide-auth-runtime-manifest.json',
  'packages/wallet-auth/package.json','apps/wallet-desktop/native/original-auth-identity.node',
  'apps/wallet-desktop/node_modules/@ynx-chain/wallet-auth']){
 const target=join(r,operand);
 mkdirSync(join(target,'..'),{recursive:true});
 execFileSync('/bin/cp',['-cRP',join(src,operand),target],{cwd:'/',env:{PATH:'/usr/bin:/bin'}});
}
const runtime=join(dest,'src/packaged-device-lab.mjs');
const reviewed=f(new URL('../../../../src/packaged-device-lab.mjs',import.meta.url));
const old=join(output,'previous-version.mjs');
renameSync(runtime,old);
const previous=reviewed.toString('utf8').replace(version,'0.6.11-testnet.16');
assert.notEqual(previous,reviewed.toString('utf8'));
writeFileSync(runtime,previous,{flag:'wx'});
assert.throws(()=>createEntry(r),{code:'DEVICE_LAB_RUNTIME_VERSION_MISMATCH'});
assert.equal(lstatSync(join(r,'app'),{throwIfNoEntry:false}),undefined);
renameSync(runtime,join(output,'mismatched-guard.mjs'));
writeFileSync(runtime,reviewed,{flag:'wx'});
const report=createEntry(r);
assert.equal(report.admitted,false);
assert.equal(report.authority,false);
assert.deepEqual(report,verifyEntry(r));
assert.equal(f(main,'utf8'),f(new URL('./bootstrap.mjs',import.meta.url),'utf8').replace('__WALLET_DEVICE_LAB_VERSION__',version));
assert.ok(f(main,'utf8').includes(`app.getVersion()!=='${version}'`));
assert.match(f(main,'utf8'),/await import\('\.\.\/apps\/wallet-desktop\/src\/main\.mjs'\)/);
const metadata=JSON.parse(f(join(r,'app/package.json')));
assert.equal(metadata.version,version);
assert.equal(metadata.productName,productName);
assert.throws(()=>createEntry(r),{code:'DEVICE_LAB_FRESH_STAGE'});
let failures=2;
for(const [rel,code] of [
 ['app.asar','DEVICE_LAB_OTHER_ENTRY'],['default_app.asar','DEVICE_LAB_OTHER_ENTRY'],
 ['app.asar.unpacked','DEVICE_LAB_OTHER_ENTRY'],['app.code','DEVICE_LAB_OTHER_ENTRY'],
 ['engine','DEVICE_LAB_OTHER_ENTRY'],['app/helper.mjs','DEVICE_LAB_ENTRY_INVENTORY'],
 ['apps/wallet-desktop/src/node_modules','DEVICE_LAB_SOURCE_SHADOW'],
 ['apps/wallet-desktop/src/features/cross-chain/cctp-action.mjs','DEVICE_LAB_OUT_OF_SCOPE']]){
 const added=join(r,rel);
 writeFileSync(added,'public-control',{flag:'wx'});
 assert.throws(()=>verifyEntry(r),{code});
 renameSync(added,join(output,'control-'+failures++));
}
renameSync(alias,join(output,'original-link'));
symlinkSync(sdk,alias);
assert.throws(()=>verifyEntry(r),{code:'DEVICE_LAB_SDK_LINK'});
renameSync(alias,join(output,'absolute-link'));
renameSync(join(output,'original-link'),alias);
renameSync(main,join(output,'unchanged-main'));
writeFileSync(main,'// alternate',{flag:'wx'});
assert.throws(()=>verifyEntry(r),{code:'DEVICE_LAB_ENTRY_CHANGED'});
renameSync(main,join(output,'changed-main'));
renameSync(join(output,'unchanged-main'),main);
assert.deepEqual(report,verifyEntry(r));
console.log(JSON.stringify({entrySHA256:report.entrySHA256,metadataSHA256:report.metadataSHA256,
 verified:true,refusals:failures+2,applicationStarted:false,authorized:false}));
