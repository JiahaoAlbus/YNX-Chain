import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {checkQaSdkBytes,checkQaLinks} from '../scripts/build-local-account-qa.mjs';

function fixture(t){
  const dir=mkdtempSync(path.join(tmpdir(),'ynx-qa-public-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('local account QA rejects an SDK peer with the exact version but different code',t=>{
  const sdk=fixture(t);
  const name='@ynx-chain/open-protocol';
  const peer=path.join(sdk,'node_modules',name);
  mkdirSync(path.join(peer,'src'),{recursive:true});
  writeFileSync(path.join(peer,'package.json'),JSON.stringify({name,version:'0.0.0-dev.4'}));
  writeFileSync(path.join(peer,'src/deployment-v2.js'),'throw Error("not a runtime input");');
  assert.throws(()=>checkQaSdkBytes(sdk),/QA package content mismatch: @ynx-chain\/open-protocol/);
});

test('local account QA rejects an otherwise matching SDK peer from outside the package',t=>{
  const sdk=fixture(t);
  const name='@ynx-chain/open-protocol';
  const external=fixture(t);
  writeFileSync(path.join(external,'package.json'),JSON.stringify({name,version:'0.0.0-dev.4'}));
  mkdirSync(path.join(sdk,'node_modules/@ynx-chain'),{recursive:true});
  symlinkSync(external,path.join(sdk,'node_modules',name),'dir');
  assert.throws(()=>checkQaSdkBytes(sdk),/QA package identity mismatch/);
});

test('account QA permits the relocated SDK link and rejects global or broken links',t=>{
  const dir=fixture(t);
  const resources=path.join(dir,'Resources');
  const scope=path.join(resources,'apps/wallet-desktop/node_modules/@ynx-chain');
  const sdk=path.join(resources,'packages/wallet-auth');
  mkdirSync(scope,{recursive:true});
  mkdirSync(sdk,{recursive:true});
  symlinkSync(path.relative(scope,sdk),path.join(scope,'wallet-auth'),'dir');
  assert.doesNotThrow(()=>checkQaLinks(resources));
  const extra=path.join(scope,'extra');
  symlinkSync(path.relative(scope,dir),extra,'dir');
  assert.throws(()=>checkQaLinks(resources),/external link/);
  rmSync(extra);
  symlinkSync(sdk,extra,'dir');
  assert.throws(()=>checkQaLinks(resources),/external link/);
  rmSync(extra);
  symlinkSync('missing',extra,'dir');
  assert.throws(()=>checkQaLinks(resources),{code:'ENOENT'});
});
