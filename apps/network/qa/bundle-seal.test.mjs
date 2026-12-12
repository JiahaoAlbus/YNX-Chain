// PUBLIC CONTROL fixtures and mocked fixed codesign child only. No compiler,
// real signature, installed App, GUI or Root qualification is exercised.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import childProcess from 'node:child_process';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {sealNestedConsent,helperConsentLinkerFlags,captureHelperBinding,sealQABundle,assertHelperPinBindings} from './bundle-seal.mjs';
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
const native='Contents/Helpers/YNX Network Consent.app/Contents/MacOS/ynx-network-native-consent';
const info='Contents/Helpers/YNX Network Consent.app/Contents/Info.plist';
const helper='Contents/Helpers/ynx-network-helper';
const proof='Contents/Helpers/ynx-consensus-proof-verify';
const launcher='Contents/MacOS/ynx-network-qa';
const paths={helperSHA256:helper,proofSHA256:proof,resourceWorkerSHA256:'Contents/Helpers/ynx-network-task-worker',resourceMonitorSHA256:'Contents/Helpers/ynx-network-resource-monitor',nativeConsentSHA256:native,nativeConsentInfoSHA256:info};
function macho(label){
  const out=Buffer.alloc(216);out.writeUInt32LE(0xfeedfacf,0);out.writeUInt32LE(0x0100000c,4);out.writeUInt32LE(1,16);out.writeUInt32LE(152,20);
  const at=32;out.writeUInt32LE(0x19,at);out.writeUInt32LE(152,at+4);out.write('__TEXT',at+8);out.writeUInt32LE(1,at+64);const s=at+72;
  out.write('__text',s);out.write('__TEXT',s+16);out.writeBigUInt64LE(4096n,s+32);out.writeBigUInt64LE(32n,s+40);out.writeUInt32LE(184,s+48);out.writeUInt32LE(0x80000400,s+64);out.write(label,184,32);return out;
}
function fixture(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'.network-qa-build-'))),app=dir+'/YNX Network QA.app';fs.mkdirSync(app,{mode:0o755});
  const write=(name,raw)=>{fs.mkdirSync(path.dirname(app+'/'+name),{recursive:true,mode:0o755});fs.writeFileSync(app+'/'+name,raw,{mode:0o644});};
  for(const p of[launcher,helper,proof,paths.resourceWorkerSHA256,paths.resourceMonitorSHA256,native])write(p,macho('PUBLIC-'+path.basename(p)));
  write(info,'PUBLIC Info plist fixture');write('Contents/Info.plist','PUBLIC outer Info');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return{dir,app,write,preNative:sha(fs.readFileSync(app+'/'+native))};
}
function mockSigner(t,f,{afterOuter,verifyExit=0}={}){
  const calls=[];
  t.mock.method(childProcess,'spawn',(command,args,options)=>{
    assert.equal(command,'/usr/bin/codesign');assert.deepEqual(options,{stdio:['ignore','pipe','pipe']});calls.push([...args]);
    const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{queueMicrotask(()=>child.emit('close',null,'SIGKILL'));return true;};
    queueMicrotask(()=>{
      if(args[0]==='--force'){
        assert.deepEqual(args.slice(0,4),['--force','--sign','-','--timestamp=none']);assert.equal(args.length,5);
        if(args[4]===f.app+'/Contents/Helpers/YNX Network Consent.app'){
          fs.appendFileSync(f.app+'/'+native,'PUBLIC_MOCK_NESTED_SIGNATURE');f.write('Contents/Helpers/YNX Network Consent.app/Contents/_CodeSignature/CodeResources','PUBLIC nested seal');
        }else{assert.equal(args[4],f.app);fs.appendFileSync(f.app+'/'+launcher,'PUBLIC_MOCK_OUTER_SIGNATURE');f.write('Contents/_CodeSignature/CodeResources','PUBLIC outer seal');afterOuter?.();}
        child.emit('close',0,null);
      }else{assert.deepEqual(args,['--verify','--deep','--strict','--verbose=4',f.app]);if(verifyExit)child.stderr.write('PUBLIC strict failure');child.emit('close',verifyExit,null);}
    });return child;
  });return calls;
}
function compilePublicHelper(f,record,flags){
  // Deliberately retain the old digest as unrelated DATA too. Counts cannot
  // become an admission gate or pretend to read a compiled Go variable.
  f.write(helper,Buffer.concat([macho('PUBLIC helper'),Buffer.from(flags+' PUBLIC unrelated '+f.preNative)]));
  return captureHelperBinding(record,f.app+'/'+helper,flags);
}
function config(f,overrides={}){
  const v={version:'YNX-NETWORK-LOCAL-QA/v1',sourceRevision:'a'.repeat(40),buildID:'qa-'+'b'.repeat(16),...Object.fromEntries(Object.entries(paths).map(([key,p])=>[key,sha(fs.readFileSync(f.app+'/'+p))])),publisherSigned:false,notarized:false,...overrides};
  f.write('Contents/Resources/qa-build.json',JSON.stringify(v));return v;
}

test('PUBLIC order is nested seal -> final flags -> helper -> config -> outer seal -> strict',async t=>{
  const f=fixture(t),calls=mockSigner(t,f),record=await sealNestedConsent(f.app);assert.notEqual(record.nativeConsentSHA256,f.preNative);
  const flags=helperConsentLinkerFlags(record);assert.equal(flags,`-X main.nativeConsentSHA256=${record.nativeConsentSHA256} -X main.nativeConsentInfoSHA256=${record.nativeConsentInfoSHA256}`);
  const binding=compilePublicHelper(f,record,flags);assert.equal(binding.rawDigestObservation.classification,'RAW_BINARY_DATA_ONLY');assert.ok(binding.rawDigestObservation.preSealNativeOccurrences>0);assert.equal(binding.rawDigestObservation.compiledVariableValueVerified,false);
  const c=config(f);assert.equal(c.nativeConsentSHA256,record.nativeConsentSHA256);const result=await sealQABundle(record);
  assert.equal(calls.length,3);assert.equal(result.launcherPins.allSixMatch,true);assert.equal(result.runtime.length,6);assert.equal(result.publisherSigned,false);assert.equal(result.SourceAdmission,false);assert.equal(result.helperBinding.usedLinkerFlags,flags);
  assert.ok(result.runtime.filter(v=>v.path!==launcher).every(v=>v.wholeFileUnchanged));
});
test('known R7/R8 preseal helper flag cannot bind a final nested digest',()=>{
  const old='47c424ac44e7c854aecc0346cc8886942491a16b98c762564426a25dc44c8339',final='dcc973ab58be6e7dc8c04106d6ed5cf5a867b8ad632f1ccc74e78bf5643760ee',infoPin='29a2b0983fe32565ae67f5f4c1b055975a915faf4fefec856b71f5cbb30e009c';
  assert.throws(()=>assertHelperPinBindings(`-X main.nativeConsentSHA256=${old} -X main.nativeConsentInfoSHA256=${infoPin}`,final,infoPin),/FINAL_NATIVE_BINDING/);
  assert.doesNotThrow(()=>assertHelperPinBindings(`-X main.nativeConsentSHA256=${final} -X main.nativeConsentInfoSHA256=${infoPin}`,final,infoPin));
  assert.throws(()=>assertHelperPinBindings(`-X main.nativeConsentSHA256=${final} -X main.nativeConsentSHA256=${old} -X main.nativeConsentInfoSHA256=${infoPin}`,final,infoPin),/FINAL_NATIVE_BINDING/);
});
test('parallel old helper flags or stale config fail before outer signing',async t=>{
  const f=fixture(t),calls=mockSigner(t,f),record=await sealNestedConsent(f.app),flags=helperConsentLinkerFlags(record);
  f.write(helper,macho('PUBLIC old helper'));
  assert.throws(()=>captureHelperBinding(record,f.app+'/'+helper,flags.replace(record.nativeConsentSHA256,f.preNative)),/FINAL_NATIVE_BINDING/);
  await assert.rejects(sealQABundle(record),/FINAL_NATIVE_BINDING/);assert.equal(calls.length,1);
});
test('stale JSON pin cannot bypass the same final helper binding',async t=>{
  const f=fixture(t),calls=mockSigner(t,f),record=await sealNestedConsent(f.app),flags=helperConsentLinkerFlags(record);compilePublicHelper(f,record,flags);config(f,{nativeConsentSHA256:f.preNative});
  await assert.rejects(sealQABundle(record),/LAUNCHER_PIN_MISMATCH/);assert.equal(calls.length,1);
});
test('a native replacement after helper build is refused without re-signing',async t=>{
  const f=fixture(t),calls=mockSigner(t,f),record=await sealNestedConsent(f.app),flags=helperConsentLinkerFlags(record);compilePublicHelper(f,record,flags);config(f);fs.appendFileSync(f.app+'/'+native,'changed');
  await assert.rejects(sealQABundle(record),/FINAL_NATIVE_PIN_CHANGED/);assert.equal(calls.length,1);
});
test('outer seal cannot alter proof bytes even when machine sections remain equal',async t=>{
  const f=fixture(t),calls=mockSigner(t,f,{afterOuter:()=>fs.appendFileSync(f.app+'/'+proof,'changed signature tail')}),record=await sealNestedConsent(f.app),flags=helperConsentLinkerFlags(record);compilePublicHelper(f,record,flags);config(f);
  await assert.rejects(sealQABundle(record),/PROTECTED_HELPER_BYTES_CHANGED/);assert.equal(calls.length,3);
});
test('outer seal rejects changed launcher machine code and retains partial evidence',async t=>{
  const f=fixture(t);mockSigner(t,f,{afterOuter:()=>{const raw=fs.readFileSync(f.app+'/'+launcher);raw[184]^=1;fs.writeFileSync(f.app+'/'+launcher,raw);}});const record=await sealNestedConsent(f.app),flags=helperConsentLinkerFlags(record);compilePublicHelper(f,record,flags);config(f);
  await assert.rejects(sealQABundle(record),e=>e.code==='QA_RUNTIME_SECTIONS_CHANGED'&&e.bundleSealEvidence.partialStagingPreserved===true);
});
test('failed strict verification is not a signature observation or successful seal',async t=>{
  const f=fixture(t),calls=mockSigner(t,f,{verifyExit:1}),record=await sealNestedConsent(f.app),flags=helperConsentLinkerFlags(record);compilePublicHelper(f,record,flags);config(f);
  await assert.rejects(sealQABundle(record),e=>e.code==='QA_CODESIGN_FAILED'&&e.evidence.code===1&&e.evidence.originalCloseObserved===true);
  await assert.rejects(sealQABundle(record),/QA_CODESIGN_FAILED/);assert.equal(calls.length,3);assert.ok(fs.existsSync(f.app+'/Contents/Resources/qa-build.json'));
});
test('only fixed QA adhoc signing is accepted; cancellation and aliases stay negative',async t=>{
  const f=fixture(t),calls=mockSigner(t,f),cancel=new AbortController();cancel.abort();
  await assert.rejects(sealNestedConsent(f.app,{identity:'certificate'}),/FIXED_ADHOC_SIGNER_ONLY/);
  await assert.rejects(sealNestedConsent(f.app,{signal:cancel.signal}),/SEAL_CANCELLED/);
  const real=f.app+'/'+native;fs.renameSync(real,real+'.original');fs.symlinkSync(real+'.original',real);
  await assert.rejects(sealNestedConsent(f.app),/CANONICAL_FILE_REQUIRED/);assert.equal(calls.length,0);
});
test('normal builder directly consumes the one final flags fragment and records module/verification',()=>{
  const build=fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)),'build.mjs'),'utf8');
  const nested=build.indexOf('const consentSeal=await sealNestedConsent(app);'),fragment=build.indexOf('const consentLinkerFlags=helperConsentLinkerFlags(consentSeal);'),compiled=build.indexOf("'-ldflags',helperLinkerFlags"),bound=build.indexOf('captureHelperBinding(consentSeal,helper,helperLinkerFlags);'),outer=build.indexOf('const bundleSeal=await sealQABundle(consentSeal);');
  assert.ok(nested>=0&&nested<fragment&&fragment<compiled&&compiled<bound&&bound<outer);assert.ok(build.includes('${consentLinkerFlags}'));assert.equal(build.includes('-X main.nativeConsentSHA256='),false);
  assert.ok(build.includes("'apps/network/qa/bundle-seal.mjs'"));assert.ok(build.includes('const nativeConsentSHA256=consentSeal.nativeConsentSHA256;'));assert.ok(build.includes('installed:false,bundleSeal,signatureObservations'));
  assert.ok(build.includes('observationOnly:true,verification:false'));
});
