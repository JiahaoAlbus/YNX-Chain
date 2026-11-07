import test from'node:test';import assert from'node:assert/strict';import{assertNativeSBOMSourceShape,addMatchedNodeSBOMComponent}from'./generate-code-sbom.mjs';
import{CONTROL_MATCHED_VARIANT,matchedNodePackageSourceRoles}from'./c6-control-matched-input.mjs';
const current='a'.repeat(40),base='b'.repeat(40),sdk='c'.repeat(40),compiled='d'.repeat(40);
const native=()=>({schema:'YNX_IDE_NORMAL_COCOA_LINK_DISTRIBUTION/v1',sourceCommit:base,SDKSourceCommit:sdk,objects:58});
const plan=()=>({schema:'YNX_IDE_CURRENT_PRODUCT_QA_LINK_PLAN/v1',compiledSource:{commit:compiled},commands:Array.from({length:58},()=>({}))});
const roles=()=>({applicationSourceCommit:current,assembledSourceCommit:base,compiledNativeSourceCommit:compiled,SDKResourceSourceCommit:sdk,originalNativeReceiptsPreserved:true});
const matched=()=>({schema:'YNX_IDE_CONTROL_MATCHED_WHOLE_NORMAL_PRODUCT/v1',SDKResourceOnlySuccessor:true,NativeBuildOrRelinkRequested:false,roles:{CocoaCPPBase:'3c9ead1f8a5920fb2428553dfed4e6943f882968',CocoaCompiledSDK:'98956ed2bbac8bb5c86de83c4f1df24314e19bf0'},matchedNode:{sourceRoles:{CPPBase:'3c9ead1f8a5920fb2428553dfed4e6943f882968',SwiftBase:'c6af5521c96433f44b5fa91597fb30415a47c1d6',originalFiniteNAPIProducer:'86d0d24c052843516c6cf79e2fe2ee859d43358a',projectControlSource:'4a807cdc6e09c25467f06cc912a655a294ccc975',NodeOriginalSourceUnchanged:true,NodeCompileClosureChanged:true},record:{relative:'apps/wallet-desktop/native/NORMAL_WALLET_PROJECT_CONTROL_MATCHING_RECORD.json',bytes:46291,sha256:'cb77be5f4f015a722254f5e9869a35e985fe0e8c238e0ca1efed906e7ff48c32'},image:{bytes:15917120,sha256:'6e180505fe4c7c646bfa427162e607a10385ca8865d3f8b7e37f5ccc0aa2771d'}}});
test('matched composite Node SBOM preserves its own producer and Cocoa SDK roles',()=>{
 const rows=[],r={sourceVariant:CONTROL_MATCHED_VARIANT,...matchedNodePackageSourceRoles(matched())};addMatchedNodeSBOMComponent(rows,r);
 assert.equal(rows.length,1);assert.equal(rows[0].hashes[0].content,r.matchedNodeImage.sha256);
 assert.ok(rows[0].properties.some(x=>x.name==='ynx:originalFiniteNAPIProducer'&&x.value==='86d0d24c052843516c6cf79e2fe2ee859d43358a'));
 assert.ok(rows[0].properties.some(x=>x.name==='ynx:inheritedCocoaCompiledSDK'&&x.value==='98956ed2bbac8bb5c86de83c4f1df24314e19bf0'));
 const old=[];addMatchedNodeSBOMComponent(old,{sourceVariant:'SDK49-IDE-C6-SCOPE-PHASE-SOURCE-ARCHIVE-RUNTIME/v1'});assert.deepEqual(old,[]);
});
test('old record families, mismatched image pairs and recast compiled source roles refuse',()=>{
 for(const change of [c=>{c.matchedNode.record.relative='native-link/c6-original-record.json';},c=>{c.matchedNode.record.sha256='e'.repeat(64);},c=>{c.matchedNode.image.sha256='4'.repeat(64);},c=>{c.matchedNode.sourceRoles.originalFiniteNAPIProducer=c.roles.CocoaCPPBase;},c=>{c.roles.CocoaCompiledSDK=c.matchedNode.sourceRoles.projectControlSource;},c=>{c.NativeBuildOrRelinkRequested=true;}]){const c=matched();change(c);assert.throws(()=>matchedNodePackageSourceRoles(c),/separate matched Node/);}
 const r={sourceVariant:CONTROL_MATCHED_VARIANT,...matchedNodePackageSourceRoles(matched())};r.matchedNodeImage.sha256='0'.repeat(64);assert.throws(()=>addMatchedNodeSBOMComponent([],r));
});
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
