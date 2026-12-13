import assert from 'node:assert/strict';
import {test} from 'node:test';
import {verifyTarget,placementEdges} from './inspect-build.mjs';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

test('actual configure output must use isolated static OpenSSL 3.6.4 headers and runtime flags',()=>{
  const out=process.env.NODE_QA_OUT;
  assert.ok(out);
  const config=JSON.parse(readFileSync(join(out,'node-v26.7.0/config.gypi'),'utf8').split('\n').slice(1).join('\n'));
  const dir=join(out,'openssl-3.6.4');
  verifyTarget(config,dir);
  for(const change of [
    c=>c.variables.openssl_version=0x3060003f,
    c=>c.variables.openssl_version=0x3050007f,
    c=>c.variables.node_shared_openssl='false',
    c=>c.variables.node_module_version=148,
    c=>c.target_defaults.include_dirs=['/opt/homebrew/opt/openssl@3/include'],
    c=>c.target_defaults.libraries.push('-lother'),
    c=>c.target_defaults.defines=[],
    c=>c.variables.node_shared_libuv='true'
  ]){
    const altered=structuredClone(config);
    change(altered);
    assert.throws(()=>verifyTarget(altered,dir));
  }
});
test('reject extra library roots, late binding and alternate runtime paths',()=>{
  const original='Load command 0\n cmd LC_LOAD_DYLIB\n name /usr/lib/libSystem.B.dylib (offset 24)\n';
  assert.deepEqual(placementEdges(original),['/usr/lib/libSystem.B.dylib']);
  for(const cmd of ['LC_REEXPORT_DYLIB','LC_LOAD_WEAK_DYLIB','LC_RPATH','LC_DYLD_ENVIRONMENT'])
    assert.throws(()=>placementEdges(original+'Load command 1\n cmd '+cmd+'\n'));
  for(const path of ['@rpath/libnode.147.dylib','/opt/homebrew/lib/libssl.dylib','/usr/lib/../../tmp/ssl.dylib'])
    assert.throws(()=>placementEdges(original+'Load command 1\n cmd LC_LOAD_DYLIB\n name '+path+' (offset 24)\n'));
});
