// Prepare private compilation inputs for precisely one already registered
// ordinary Wallet. No principal, lookup, key or target is selected by the UI.
// The unapproved preflight has no function that can return a native row.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {check,file,sha,verifiedWalletReview} from '../../commissioning/stage.mjs';
import {pinnedParent} from '../../native-registry/bootstrap/service-runtime/pins.mjs';
import {input} from '../../native-registry/bootstrap/installer/final-issuer-1219/final.mjs';
import {warm,withVerifiedSource} from '../selection-owner-1219/release.mjs';
import {shell,save,denied,host} from '../selection-owner-1219/base.mjs';
import {verifySDK9} from '../sdk-provenance-1219/verify.mjs';
import {checkWalletScope,parseSelection} from '../install.mjs';
import {auditBase,projectManifest,operatorTarget,manifest,sdkPath,selection,clientNodePath} from './graph.mjs';

const recordPath='original-auth-identity/';
const source=join(sdkPath,selection),inventory=join(sdkPath,manifest);
const root=recordPath+'root.original',enroll=recordPath+'enrollment.original';
const receipt='REVIEW-INPUTS.json',native='WalletFinalization.inc';
const actual=(row,bytes)=>bytes.length===row.bytes&&sha(bytes)===row.sha256;
function inspectGraph(c,resources,node) {
  const base=auditBase(resources,node);
  const raw=file(join(resources,inventory));
  check(sha(raw)===base.unselectedManifest,'CLIENT_MANIFEST_CHANGED');
  const {files}=JSON.parse(raw);
  for(const f of files) check(actual(f,file(join(c.sdk,f.path))),'CLIENT_OFFLINE_RUNTIME_MISMATCH');
  check(base.verifier.bytes<=131072&&base.proof.bytes<=16777216,'CLIENT_VERIFIER_CAP');
  return base;
}

// Fixed-width octal encodings avoid C++ token, quote and macro continuation
// ambiguity. The supplied textual policy must round trip through NSString.
function field(value) {
  check(typeof value==='string'&&value.length>0&&!value.includes('\0'),'CLIENT_NATIVE_TEXT');
  const b=Buffer.from(value);
  check(b.toString()===value&&b.length<=4096,'CLIENT_NATIVE_ENCODING');
  return '"'+Array.from(b,x=>'\\'+x.toString(8).padStart(3,'0')).join('')+'"';
}

function fromHeldDecision(c,resources,base,held) {
  const {rootRaw,enrollmentRaw,reviewedSource,current}=held;
  current();
  const row=parseSelection(reviewedSource,c);
  checkWalletScope(c,row,{rootRaw,enrollmentRaw});
  const p=row.policy;
  const rootBytes=Buffer.from(rootRaw),enrollment=Buffer.from(enrollmentRaw);
  check(rootBytes.length<=16384&&enrollment.length<=393216&&
    sha(rootBytes)===p.rootDigest&&sha(enrollment)===p.enrollmentDigest,'CLIENT_ORIGINALS');
  const projected=projectManifest(resources,reviewedSource);
  const contract=p.signatureContract;
  const attrs={
    sourceId:row.sourceId,rootDigest:p.rootDigest,enrollmentDigest:p.enrollmentDigest,
    verifierImagePath:join(operatorTarget,sdkPath,base.verifier.path),verifierImageDigest:base.verifier.sha256,
    nodeImagePath:join(operatorTarget,clientNodePath),nodeImageDigest:base.runtime.sha256,
    endpoint:p.endpoint,spki:p.spki,purpose:contract.purpose,enrollmentFrame:contract.enrollmentFrame,
    profileFrame:contract.profileFrame,currentFrame:contract.currentFrame,
    proofContract:'YNX-AUTH-IDENTITY-PROOF-DATA/v1',proofDispatchDigest:base.proof.sha256,
    proofRuntimeManifestDigest:sha(projected),nativeNodeOrigin:row.node.origin,
    nativeNodeSPKI:row.node.spki,nativeChainId:row.node.nativeChainId,
    productDeviceV4ApplicationId:p.applicationId,productDeviceV4ProductId:p.productId,
    productDeviceV4RegisteredFinalizationModulePath:join(operatorTarget,base.finalModule.path),
    productDeviceV4RegisteredFinalizationModuleDigest:base.finalModule.sha256
  };
  const assignments=Object.entries(attrs).map(([k,v])=>'v.'+k+'='+field(v)+';').join('');
  const header=Buffer.from('#define YNX_ORIGINAL_NATIVE_SOURCE_RELEASE_ROWS [](){::ynx_auth_private::NativeSourceRelease v;'+
    assignments+'v.productDeviceV4RegisteredFinalizationModuleBytes='+base.finalModule.bytes+'ULL;return v;}()\n');
  check(header.length<=65536,'CLIENT_HEADER_LIMIT');
  current();
  return {files:new Map([[source,Buffer.from(reviewedSource)],[inventory,projected],
    [root,rootBytes],[enroll,enrollment],[native,header]]),identity:{
      sourceId:row.sourceId,instanceId:row.instanceId,applicationId:p.applicationId,
      productId:p.productId,purpose:contract.purpose,recordPath:row.recordPath}};
}
function writePrivate(c,destination,value,info) {
  const parent=dirname(destination);
  pinnedParent(parent);
  fs.mkdirSync(destination,{mode:0o700});
  pinnedParent(destination);
  const entries=[];
  // Keep every output flat and private. REVIEW-INPUTS is written last, never
  // on a failed or late owner return. A partial folder is not consumable.
  for(const [path,data] of value.files){
    const leaf=path===native?native:path.split('/').at(-1);
    save(join(destination,leaf),data);
    check(file(join(destination,leaf)).equals(data),'CLIENT_STAGE_CHANGED');
    entries.push({path,leaf,scope:path===native?'private-compile-only':'resources',
      bytes:data.length,sha256:sha(data)});
  }
  const plan={format:'YNX-WALLET-FINALIZATION-COMPILE-INPUT/v1',...info,target:operatorTarget,
    identity:value.identity,entries,...denied};
  const bytes=Buffer.from(c.canonical(plan));
  save(join(destination,receipt),bytes);
  const fd=fs.openSync(destination,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
  try{fs.fsyncSync(fd);}finally{fs.closeSync(fd)}
  return {stage:plan.format,planSHA256:sha(bytes),...denied};
}
function fresh(path,inputs) {
  check(resolve(path)===path&&![...inputs,'/Applications','/Library','/System'].some(p=>path===p||path.startsWith(p+'/'))
    &&!fs.lstatSync(path,{throwIfNoEntry:false}),'CLIENT_FRESH_OUTPUT');
  pinnedParent(dirname(path));
}

async function main(args){
  check([5,7].includes(args.length),'CLIENT_ROW_USAGE');
  host();
  const [prefix,six,nine,resources,node,owner,destination]=args;
  process.umask(0o077);
  if(owner)fresh(destination,[six,nine,resources,owner]);
  const chain=await verifySDK9(prefix,six,nine);
  const c=await verifiedWalletReview(nine);
  const base=inspectGraph(c,resources,node);
  const provenanceSHA256=sha(c.canonical(chain));
  const before={base,provenanceSHA256,prefixSHA256:chain.sdk9PrefixInventorySHA256};
  if(!owner)return {stage:'PREPARED_NO_RELEASE',...before,...denied};
  const prepared=await warm(nine,owner);
  check(prepared.sdkDigest===chain.sdk9.digest&&sha(file(shell(owner).prefix))===before.prefixSHA256,
    'CLIENT_REVIEW_DISAGREES');
  check(!process.stdin.isTTY,'OWNER_INDEPENDENT_CHANNEL');
  process.stderr.write('CLIENT_WAITING_FOR_REVIEWED_DIGEST_ONLY\n');
  const decision=await input(process.stdin);
  const {result,value}=await withVerifiedSource(prepared,owner,decision,
    held=>fromHeldDecision(c,resources,base,held));
  check(result.decisionSHA256===decision&&result.prefixInventorySHA256===before.prefixSHA256&&
    result.sourceSHA256===sha(value.files.get(source))&&c.canonical(result)===file(join(owner,'OWNER-RETURN.json')).toString(),
    'CLIENT_OWNER_RETURN');
  // This is an offline input, never a cached authorization. Verify all cold
  // inputs again after closure of the short live observation window.
  const checked=await verifySDK9(prefix,six,nine);
  check(sha(c.canonical(checked))===provenanceSHA256&&
    c.canonical(inspectGraph(c,resources,node))===c.canonical(base),'CLIENT_REVIEW_INPUT_CHANGED');
  fresh(destination,[six,nine,resources,owner]);
  return writePrivate(c,destination,value,{...before,ownerReturnSHA256:sha(c.canonical(result)),
    prebuildPlanSHA256:result.prebuildPlanSHA256,decisionSHA256:decision});
}
if(import.meta.main)try{
  console.log(JSON.stringify(await main(process.argv.slice(2))));
}catch(e){
  console.error(JSON.stringify({code:/^[A-Z0-9_]+$/.test(e?.code)?e.code:'CLIENT_ROW_NOT_PREPARED',...denied}));
  process.exitCode=1;
}
