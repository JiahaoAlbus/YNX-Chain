import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdirSync,mkdtempSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {installDevNativeComponent} from '../scripts/install-dev-native-component.mjs';
import {realpathSync} from 'node:fs';

test('missing, changed and aliased image do not populate the package',t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'wallet-input-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const source=join(root,'input'),target=join(root,'output');
  mkdirSync(source);mkdirSync(target);
  const install=()=>installDevNativeComponent(source,target);
  assert.throws(install,{code:'ENOENT'});
  const image=join(source,'original-auth-identity.node');
  writeFileSync(image,'incorrect image');
  assert.throws(install,/Native component mismatch/);
  rmSync(image);
  symlinkSync(target,image);
  assert.throws(install,/Invalid Native component/);
  assert.deepEqual(readdirSync(target),[]);
});
