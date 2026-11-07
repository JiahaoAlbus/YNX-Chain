import test from'node:test';import assert from'node:assert/strict';import{assertNativeSBOMSourceShape}from'./generate-code-sbom.mjs';
const current='a'.repeat(40),base='b'.repeat(40),sdk='c'.repeat(40),compiled='d'.repeat(40);
const native=()=>({schema:'YNX_IDE_NORMAL_COCOA_LINK_DISTRIBUTION/v1',sourceCommit:base,SDKSourceCommit:sdk,objects:58});
const plan=()=>({schema:'YNX_IDE_CURRENT_PRODUCT_QA_LINK_PLAN/v1',compiledSource:{commit:compiled},commands:Array.from({length:58},()=>({}))});
const roles=()=>({applicationSourceCommit:current,assembledSourceCommit:base,compiledNativeSourceCommit:compiled,SDKResourceSourceCommit:sdk,originalNativeReceiptsPreserved:true});
test('current SBOM uses exact verified original plan and explicit source roles rather than legacy36',()=>{assert.doesNotThrow(()=>assertNativeSBOMSourceShape(native(),current,plan(),roles()));assert.throws(()=>assertNativeSBOMSourceShape(native(),current));});
test('wrong count, unverified roles and substituted compiled source remain refused',()=>{for(const change of [f=>f.n.objects=57,f=>f.r.originalNativeReceiptsPreserved=false,f=>f.p.compiledSource.commit='e'.repeat(40),f=>f.r.SDKResourceSourceCommit='f'.repeat(40)]){const f={n:native(),p:plan(),r:roles()};change(f);assert.throws(()=>assertNativeSBOMSourceShape(f.n,current,f.p,f.r));}assert.doesNotThrow(()=>assertNativeSBOMSourceShape({...native(),sourceCommit:current,objects:36},current));});

function c6(){
 const commands=[{name:'strict-link'},{name:'relative-ssl'},{name:'relative-crypto'}],cocoa={qualifiedObjects:Array.from({length:11},()=>({})),retainedRootObjects:[{},{}],objectCount:13,commands,sourceRoles:{CPP:compiled}};
 return {n:{...native(),sourceCommit:current,sourceVariant:'C6_DIAGNOSTIC_NORMAL_PRODUCT',objects:13,commandCount:3},p:{schema:'YNX_IDE_C6_PRODUCT_PLAN/v1',variant:'C6_DIAGNOSTIC_NORMAL_PRODUCT',sourceCommit:current,SDKSourceCommit:sdk,objectCount:13,commands,CocoaPlan:cocoa},r:{...roles(),assembledSourceCommit:current}};
}
test('C6 SBOM preserves distinct object and executed-command counts with exact verified source roles',()=>{
 const f=c6();assert.doesNotThrow(()=>assertNativeSBOMSourceShape(f.n,current,f.p,f.r));
});
test('C6 SBOM refuses legacy counts, substituted source roles and a changed object or command roster',()=>{
 for(const change of [f=>{f.n.objects=3;},f=>{f.n.commandCount=13;},f=>{f.p.CocoaPlan.qualifiedObjects.pop();},f=>{f.p.CocoaPlan.retainedRootObjects.pop();},f=>{f.p.CocoaPlan={...f.p.CocoaPlan,commands:[]};},f=>{f.p.sourceCommit=base;},f=>{f.r.assembledSourceCommit=base;},f=>{f.r.compiledNativeSourceCommit=sdk;},f=>{f.p.SDKSourceCommit=compiled;},f=>{f.r.originalNativeReceiptsPreserved=false;},f=>{f.p.schema='PUBLIC_UNREVIEWED';},f=>{f.p.variant='PUBLIC_OTHER';}]){
  const f=c6();change(f);assert.throws(()=>assertNativeSBOMSourceShape(f.n,current,f.p,f.r),/C6 native SBOM/);
 }
});

test('resource-only C6 SBOM keeps 13 objects and zero new commands with original compiled SDK custody',()=>{
 const make=()=>{const f=c6();f.p.commands=[];f.n.commandCount=0;f.p.reusedCocoaExecution={path:'/PUBLIC/r11/receipt.json',bytes:1,sha256:'a'.repeat(64)};f.r.compiledCocoaReceipt=structuredClone(f.p.reusedCocoaExecution);f.r.compiledSDKSourceCommit='98956ed2bbac8bb5c86de83c4f1df24314e19bf0';return f;};
 const valid=make();assert.doesNotThrow(()=>assertNativeSBOMSourceShape(valid.n,current,valid.p,valid.r));
 for(const change of [f=>{f.n.commandCount=3;},f=>{f.p.commands.push({name:'strict-link'});},f=>{f.r.compiledSDKSourceCommit=sdk;},f=>{f.r.compiledCocoaReceipt.sha256='b'.repeat(64);},f=>{f.p.CocoaPlan.commands=[];}]){const f=make();change(f);assert.throws(()=>assertNativeSBOMSourceShape(f.n,current,f.p,f.r),/C6 native SBOM/);}
});
