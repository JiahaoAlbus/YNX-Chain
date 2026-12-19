// Test the original code shape and refusal paths only. No keys, admissions,
// authority records, transition invocations, or production state.
import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {h,node,bytes} from '../pins.mjs';
import {checkBase,routeSource,roleHost,transitionFiles,coldFiles,lookupFiles,source} from './templates.mjs';
import {projection,approvalFence} from './prepare.mjs';
const [root]=process.argv.slice(2);
bytes(process.execPath,node);
function parse(text){
  const r=spawnSync(process.execPath,['--input-type=module','--no-addons','--check'],{
    env:{PATH:'/usr/bin:/bin',HOME:'/var/empty'},input:text,encoding:'utf8',timeout:3000});
  assert.equal(r.status,0,r.stderr);
}
for(const role of ['final','device']){
  const base=checkBase(root,role);
  const path=p=>join(base.sdk,'src',p);
  const {canonicalJSON:canonical}=await import(pathToFileURL(path('canonical.js')));
  test(role+' host binds only pre-existing current, mode and identity before IPC',()=>{
    for(const mode of ['transition','serve','lookup']){
      const text=roleHost(base,mode);
      parse(text);
      assert.ok(text.includes('config.serviceUid==='+base.version.uid));
      assert.ok(text.indexOf('source.requireSealedSourceSelection')<text.indexOf('const key=await recoverWrappingHandle'));
      assert.equal(text.includes("await load('scripts/ynx-auth-source-transition.mjs')"),mode==='transition');
      assert.equal(text.includes("await load('scripts/ynx-auth-source-lookup.mjs')"),mode==='lookup');
      assert.equal(text.includes("await load('scripts/ynx-wallet-gatewayd.mjs')"),mode==='serve');
      assert.ok(text.includes("role==='current'&&config.action==='use-sealed-pair'"));
    }
    assert.throws(()=>roleHost(base,'issue'),{code:'CURRENT_LAUNCH_MODE'});
  });
  test(role+' original sealed kernel supports reviewed one-shot template, cold host rejects absent original',async()=>{
    const leaves=await transitionFiles({canonical},base,null);
    const operator=leaves['scripts/ynx-auth-source-transition.mjs'];
    const kernel=leaves['src/original-auth-source-current-v2.js'];
    for(const text of Object.values(leaves))parse(text);
    const fence=approvalFence({canonical},base,null)['src/sealed-release.mjs'];
    parse(fence);
    assert.ok(fence.includes('activation.current()'));
    assert.ok(operator.includes('const pin=null;'));
    assert.ok(operator.indexOf('io.write(loan,marker')<operator.indexOf('await service.transition('));
    assert.ok(operator.includes('AUTH_ADMIN_PREVIOUS_ATTEMPT_UNKNOWN'));
    assert.ok(operator.includes('result=terminal;')&&!operator.includes('result=receipt.currentRaw;')&&operator.includes('process.stdout.write(result);'));
    assert.ok(kernel.includes('AUTH_ADMIN_PREDECESSOR_CHANGED')&&kernel.includes('AUTH_ADMIN_REQUIRED'));
    const original=bytes(join(base.sdk,source)).toString();
    assert.throws(()=>coldFiles(base,original,null),{code:'CURRENT_ORIGINAL_REQUIRED'});
    const cold=coldFiles(base,original,{profileDigest:h('public-parser-only'),recordDigest:h('no-signed-body'),sequence:1});
    assert.ok(cold[source].includes('admittedSourceServices=Object.freeze([])'));
    assert.ok(cold[source].includes('publicFile(path,digest,393216),true)'));
    assert.ok(cold['src/original-auth-source-current-v2.js'].includes('AUTH_SOURCE_V2_CURRENT_ORIGINAL_REQUIRED'));
    for(const text of Object.values(cold))parse(text);
    const lookup=lookupFiles({canonical},base,original,null);
    for(const text of Object.values(lookup))parse(text);
    const operatorRead=lookup['scripts/ynx-auth-source-lookup.mjs'];
    assert.ok(operatorRead.includes('process.stdout.write(result);'));
    assert.ok(operatorRead.includes('io.openV2Existing(')&&!operatorRead.includes('io.write(')&&!operatorRead.includes('.transition('));
    assert.ok(lookup['src/original-auth-source-current-v2.js'].includes("#signed(body,v,views){fail('AUTH_ADMIN_READBACK_ONLY')"));
    assert.ok(lookup[source].includes('admittedSourceServices=Object.freeze([])'));
    const projected=projection(base.release,Object.fromEntries(Object.entries(leaves).map(
      ([key,text])=>[join('packages/wallet-auth',key),text])));
    assert.equal(projected.files,10436);
  });
  test(role+' pinned profile gate has no fallback to another role',async()=>{
    const dual=routeSource(base,false);parse(dual);
    assert.ok(dual.includes('bindCurrentRoutesDATA'));
    if(role==='device'){
      assert.throws(()=>routeSource(base,true),{code:'CURRENT_FIRST_FINAL_ONLY'});return;
    }
    const first=routeSource(base,true);
    parse(first);
    const raw=bytes(join(import.meta.dirname,'final-only.mjs')).toString();
    assert.ok(first.endsWith(raw));
    // Exercise only the exact route parser, unconnected to any admission.
    const text=first.replaceAll(/from '\.\/([^']+)'/g,(_,name)=>'from '+JSON.stringify(pathToFileURL(join(base.sdk,'src',name)).href));
    const {bindFirstFinalDATA}=await import('data:text/javascript;base64,'+Buffer.from(text).toString('base64'));
    const now=Date.now(),digest=h('PUBLIC-FINAL-ONLY'),spki=h('NO-ENDPOINT');
    const map={version:'YNX-WALLET-FINAL-FIRST/v1',endpoint:'https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current',
      registryDigest:'3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68',
      spki,finalDigest:digest,issuedAtMs:now-100,expiresAtMs:now+5000};
    const open=m=>bindFirstFinalDATA(canonical(m),h(canonical(m)),spki);
    const gate=open(map);
    const path='/v1/auth-identity/source-current?profile='+digest+'&nonce='+'A'.repeat(43);
    assert.equal(gate.select('GET',path),'final');
    for(const arg of [['POST',path],['GET',path+'\n'],['GET',path.replace(digest,h('DEVICE'))]])
      assert.throws(()=>gate.select(...arg));
    assert.throws(()=>open({...map,deviceDigest:h('DEVICE')}));
    gate.retire();assert.throws(()=>gate.select('GET',path));
  });
}
