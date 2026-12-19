// Public pre-admission materializer. Reads exactly the existing reviewed
// client + gateway + sealed joint trees and never modifies any of them.
import fs from 'node:fs';
import {verifyRelease} from './standalone.mjs';
import {join,dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {exact,bytes,h,pinnedParent,stamp,joint,node,baseSDK} from '../pins.mjs';
const build=import.meta.dirname,auth=resolve(build,'../../../..');
const packageDir='packages/wallet-auth';
const old='7ebf78c9a567c62448c1aea5916ee53f410c2b1d5fe8acb8bf8b7a0f61c63841';
const prefix='src/product-pair-session-v4-';
function once(raw,a,b){
  const parts=raw.split(a);exact(parts.length===2,'WALLET_ORIGINAL_AMBIGUOUS_'+a.slice(0,18));return parts.join(b);
}
const checked=(rel,pin)=>bytes(join(auth,rel),pin).toString();
const service='client-scope/v4-service/';
const project='delta/management-v2/';
const emit=(p,b)=>{fs.mkdirSync(dirname(p),{mode:0o700,recursive:true});fs.writeFileSync(p,b,{mode:0o600,flag:'wx'});};
function edits(sdk,leaves){
  const files={...leaves};
  let target=checked('../../src/wallet-v4-management.mjs','aebc35c0e357da0b83e18a0736f4a0298168114a05bcd871bc5a0b15fe4ab5ba');
  // Carry only the unmodified private parsing and binding functions. No
  // renderer, storage, network or local approval path is imported by Auth.
  target=target.slice(0,target.indexOf('// Pure data inspection.'));
  files['src/wallet-management-target.mjs']=target;
  let consumer=checked(project+'consumer.mjs','83bea3fb9177eed1926231fd4ef763742d37fbfe52a0bdd171ceeb58585e81d2');
  consumer=once(consumer,'../../../../src/wallet-v4-management.mjs','./wallet-management-target.mjs');
  files['src/wallet-revocation-lookup.mjs']=consumer;
  files['src/wallet-revocation.mjs']=bytes(join(build,'revoke.mjs')).toString();
  const codec='src/product-session-pq-v4-codec.js';
  files[codec]=bytes(join(sdk,codec),'0ffbc672c8e43c258749e6501be2c90a00549ae84615ee12400a782d7accf7f3').toString()+`
export function verifyWalletRevocationMemberDATA(wire,a,message){
  verifyMember(wire,a.networkId,a.canonicalOwner,'WALLET-V4-SESSION-REVOKE',message,a.pkA,a.pkB);
}
`;
  let source=files[prefix+'source.js'];
  source=once(source,'route.walletRoute(this,walletResources.get(this),reference,request,response)',
    'route.walletRoute(this,walletResources.get(this),reference,request,response,(raw,proof)=>this.#kernel.revoke(raw,proof))');
  // Only the verified Wallet route can supply the original context. Direct
  // owner.revoke(raw) stays closed. Cancellation remains independently gated.
  source=once(source,"assertRevocationAllowed(){fail('PAIR_V4_MANAGEMENT_PROOF_NOT_SUPPLIED');}",`
      async assertRevocationAllowed(sessionBinding,at,raw,proof){
        if(!sessionBinding||!proof)fail('PAIR_V4_MANAGEMENT_PROOF_NOT_SUPPLIED');
        check(at);
        const {checkWalletConsent}=await import('./wallet-revocation.mjs');
        check(current());
        return checkWalletConsent(e.manifest.sha256,policy.policyRef,sessionBinding,raw,proof,current());
      }`);
  files[prefix+'source.js']=source;
  let issuer=files[prefix+'issuer.js'];
  issuer=once(issuer,' async revoke(raw){',' async revoke(raw,proof){');
  issuer=once(issuer,'await held.assertRevocationAllowed(body.sessionBinding,at);const r=this.#store.reserve({actor,operation:body.operationId,kind:\'REVOKE\',input:raw,at:await current()});',
    `const consent=await held.assertRevocationAllowed(body.sessionBinding,at,raw,proof);
    if(typeof consent!=='function'||!body.sessionBinding)fail('PAIR_V4_MANAGEMENT_PROOF_NOT_SUPPLIED');
    const checkedAt=async()=>{const t=await current();consent(t);return t;};
    const reserveAt=await checkedAt();consent(this.#now());
    const r=this.#store.reserve({actor,operation:body.operationId,kind:'REVOKE',input:raw,at:reserveAt});`);
  issuer=once(issuer,'const original=this.#store.revoke(r.ticket,{registrationId:body.sessionBinding===null?view.record.registrationId:null,sessionBinding:body.sessionBinding,result},await current());',
    `const commitAt=await checkedAt();consent(this.#now());
    const original=this.#store.revoke(r.ticket,{registrationId:null,sessionBinding:body.sessionBinding,result},commitAt);`);
  files[prefix+'issuer.js']=issuer;
  const store=prefix+'store.js';
  // Never turn a second operation on a retired target into another success.
  files[store]=once(files[store],"run(`UPDATE ${table} SET status='REVOKED' WHERE namespace=? AND ${column}=?`,namespace,target);",
    "if(registrationId!==null){run(`UPDATE ${table} SET status='REVOKED' WHERE namespace=? AND ${column}=?`,namespace,target);}else if(run(`UPDATE issuer_v4_sessions SET status='REVOKED' WHERE namespace=? AND session_binding=? AND actor_digest=? AND status='ACTIVE' AND expires_ms>? AND EXISTS(SELECT 1 FROM issuer_v4_pairs p WHERE p.namespace=issuer_v4_sessions.namespace AND p.registration_id=issuer_v4_sessions.registration_id AND p.actor_digest=issuer_v4_sessions.actor_digest AND p.status='ACTIVE' AND p.expires_ms>?)`,namespace,target,actor,at,at).changes!==1)fail('WALLET_V4_REVOKE_INACTIVE');");
  const key='src/wallet-v4-route.mjs';
  let route=bytes(join(sdk,key)).toString();
  route=once(route,'export async function walletRoute(owner,resources,reference,req,res){',`
import {readWalletApprovalHeader} from './wallet-revocation.mjs';
export async function walletRoute(owner,resources,reference,req,res,revokeOriginal){`);
  route=once(route,'const body=await readBody(req,revoke);',`const member=readWalletApprovalHeader(req.rawHeaders,revoke);
    if(revoke&&!member)return send(res,403,{code:'PAIR_V4_MANAGEMENT_PROOF_NOT_SUPPLIED'});
    const body=await readBody(req,revoke);`);
  route=once(route,'const status=await owner.revoke(body);',`const status=await revokeOriginal(body,Object.freeze({member,proofHeader:header,sessionOriginal:row.session,
      assertOriginal(){
        now();
        if(source.readSessionOriginal(held)!==row.session||
          !Buffer.from(source.readRegistrationOriginal(held)).equals(Buffer.from(row.registration)))
          fail('WALLET_V4_CHANGED');
        now();
      }}));`);
  route=once(route,"res.removeListener('close',stop);","res.removeListener('close',stop);\n    stop();");
  files[key]=route;
  return files;
}
// Distinct opt-in worksheet. Only a verified original pair request can
// produce a policy proposal. Three independently held, administrator-owned
// originals must match it. No graph is rewritten or activated here.
function managementWorksheet(text){
  const insert=`
    const leaf='src/wallet-revocation.mjs';
    const policyMarker='const reviewedWalletRevokePolicy=Object.freeze([]);';
    const original=file(join(sdk,leaf)).toString().split(policyMarker);
    check(original.length===2,'WALLET_MANAGEMENT_SELECTOR_CHANGED');
    const manifest=JSON.parse(read(entry.manifest,393216));
    const policy={version:'YNX-WALLET-SESSION-REVOKE/v1',purpose:'WALLET-V4-SESSION-REVOKE',
      manifest:entry.manifest.sha256,network,registry:ctx.inputs.registryDigest,
      applicationId:app,scope:'own-session-only',notBeforeMs:manifest.issuedAtMs,expiresAtMs:manifest.expiresAtMs};
    const proposal=original.join('const reviewedWalletRevokePolicy=Object.freeze('+canonical([policy])+');');
    if(approved){
      ctx.exact(approved,['serviceReviewedSource','readerReviewedSource','managementReviewedSource']);
      check(new Set(Object.values(approved).map(r=>r.path)).size===3,'WALLET_MANAGEMENT_DISTINCT_ORIGINALS');
    }
    const files=[
      ['managementReviewedSource',leaf,proposal],`;
  let raw=once(text,'    const files=[',insert);
  raw=once(raw,'PENDING_TWO_INDEPENDENT_REVIEWS','PENDING_THREE_INDEPENDENT_REVIEWS');
  raw=once(raw,'MATCHED_TWO_PROTECTED_SOURCES_ONLY','MATCHED_THREE_PROTECTED_SOURCES_ONLY');
  raw=once(raw,'output,serviceReview,readerReview]','output,serviceReview,readerReview,managementReview]');
  raw=once(raw,'[4,7,9]','[4,7,10]');
  raw=once(raw,'process.argv.length===9','process.argv.length===10');
  raw=once(raw,'readerReviewedSource:pair(readerReview)','readerReviewedSource:pair(readerReview),managementReviewedSource:pair(managementReview)');
  return once(raw,'stamp,stablePlanSHA256,cas,profiles,requestPin,','stamp,stablePlanSHA256,cas,profiles,requestPin,policy,managementEnabled:false,');
}
function worksheet(digest,count){
  let raw=checked(service+'pair-release.mjs','d44ffadde6d93bb31243f7232ee84e3a97ff2f17059d7ab9aa87c6e9f3249ecd');
  raw=once(raw,"from '../../commissioning/stage.mjs';","from './stage.mjs';");
  raw=once(raw,"import {reviewed} from './prepare.mjs';","const reviewed='"+digest+"';");
  return once(raw,'current.count===10428','current.count==='+count);
}
export async function assemble(stage,oldGateway,release,out){
  exact(process.getuid()>0&&process.execArgv.includes('--no-addons'),'REVIEW_PROCESS');
  bytes(process.execPath,node);
  pinnedParent(dirname(out));
  for(const p of [stage,oldGateway,release])exact(fs.realpathSync(p)===p&&resolve(out)===out&&
    !out.startsWith(p+'/')&&!fs.existsSync(out),'NEW_OUTPUT_REQUIRED');
  const stageBytes=checked('commissioning/stage.mjs','21ee275dbcc2a66d8514510476c732be54d50e4838899b6f95d07cd015f448c0');
  checked(project+'project.mjs','5036a5fb7f39d53e0696611b81a6b05d480332fee266ad218c9bb776e8a0190e');
  checked(project+'issuer-read.inc','50c711d6d1f5591b6dccb9788f8726d94c77b32e4a6c1a945b7b0e7f4185c114');
  checked(project+'store-read.inc','939741a5860d313af3d88af1d90c254a0248ae20453b5e8574ede8b3eca1e18e');
  const gateway=stamp(join(oldGateway,packageDir));
  exact(gateway.files===10428&&gateway.sha256===old&&stamp(release).sha256===joint,'PREDECESSOR_REQUIRED');
  const {projectSDK}=await import(pathToFileURL(join(auth,project,'project.mjs')));
  const {sdk,report,leaves}=await projectSDK(stage,release);
  exact(report.stamp.count===10430&&report.stamp.digest===baseSDK,'JOINT_REQUIRED');
  const files=edits(sdk,leaves),cas=[];
  const target=join(out,'release'),dst=join(target,packageDir);
  fs.mkdirSync(out,{mode:0o700});
  fs.cpSync(release,target,{recursive:true,errorOnExist:true,force:false,
    filter:p=>!Object.hasOwn(files,p.slice(sdk.length+1))||!p.startsWith(sdk+'/')});
  for(const [rel,body] of Object.entries(files)){
    const p=join(sdk,rel);
    emit(join(dst,rel),body);
    cas.push({rel,before:fs.existsSync(p)?h(bytes(p)):null,after:h(body)});
  }
  verifyRelease(target);
  const result=stamp(dst);
  exact(result.files===10433&&stamp(release).sha256===joint,'COMBINED_INPUT_CHANGED');
  emit(join(out,'stage.mjs'),stageBytes);
  emit(join(out,'pair-release.mjs'),worksheet(result.sha256,result.files));
  emit(join(out,'management-release.mjs'),managementWorksheet(worksheet(result.sha256,result.files)));
  emit(join(out,'joint-release.mjs'),worksheet(baseSDK,10430));
  const data={gateway,joint,baseSDK,cas,sdk:result,release:stamp(target),installed:false,
    admitted:false,managementEnabled:false,authorized:false,issued:false};
  emit(join(out,'UNADMITTED.json'),JSON.stringify(data));return data;
}
if(import.meta.main){
  exact(process.argv.length===6,'USAGE');
  console.log(JSON.stringify(await assemble(...process.argv.slice(2))));
}
