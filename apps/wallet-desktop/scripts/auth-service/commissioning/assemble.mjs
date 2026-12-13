// Offline derivation only. Outputs are never installed and are not activation evidence.
import {mkdirSync,writeFileSync,lstatSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {verifiedStage,verifiedRetainedIssuer,verifiedWalletReview,file,sha,check} from './stage.mjs';
import {prepareObserver} from './observer.mjs';
import {prepareSource} from './source.mjs';
import {reviewTransition,renderTransition} from './transition.mjs';

function replaceOnce(raw,marker,replacement){
  const parts=raw.split(marker);
  check(parts.length===2,'SERVICE6_SELECTOR');
  return parts.join(replacement);
}
function candidate(ctx,rel,changes){
  const before=file(join(ctx.sdk,rel)).toString();
  const text=changes.reduce((s,[from,to])=>replaceOnce(s,from,to),before);
  return {rel,before:sha(before),text};
}
function assertAdministrativePath(path){
  for(let p=dirname(path);;p=dirname(p)){
    const s=lstatSync(p);
    check(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===0&&!(s.mode&0o022),'SERVICE6_APPROVAL_PARENT');
    if(p==='/')break;
  }
}
async function assemble(){
  const retained=process.argv[2]==='--retained-issuer';
  const wallet=process.argv[2]==='--wallet-review';
  const args=process.argv.slice(retained||wallet?3:2);
  const [stage,dest,original,approvedDigest]=args;
  check(args.length===2||args.length===4,'SERVICE6_USAGE');
  const out=resolve(dest),ctx=await (wallet?verifiedWalletReview:retained?verifiedRetainedIssuer:verifiedStage)(stage);
  if(retained||wallet)ctx.inputs.issuanceResultFormat='original-envelope-in-terminal-v2';
  const {load,exact,canonical,inputs}=ctx;
  const {holdFile,ref}=await load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const held=[],finalChecks=[];
  function read(pin,max){
    const h=holdFile(pin,{publicOriginal:true,max});
    held.push(h);
    const bytes=h.bytes;
    const value=JSON.parse(bytes.toString('utf8'),(key,v)=>{
      check(key!=='__proto__','SERVICE6_OBJECT');
      return v;
    });
    const raw=canonical(value);
    check(bytes.equals(Buffer.from(raw)),'SERVICE6_CANONICAL');
    return raw;
  }
  Object.assign(ctx,{read,finalChecks,assertAdministrativePath});
  const files=[];
  let mode='handoff',review,prepare;
  const assemblies=[];
  try{
    if(original){
      assertAdministrativePath(original);
      const st=lstatSync(original);
      check(st.isFile()&&st.uid===0&&st.size>0&&st.size<=2**20&&!(st.mode&0o022),'SERVICE6_RELEASE_ORIGINAL');
      const pin=ref(original);
      check(pin.sha256===approvedDigest,'SERVICE6_RELEASE_DIGEST');
      const selected=JSON.parse(read(pin,2**20));
      exact(selected,['version','sdkDigest','mode','request']);
      check(selected.version===1&&selected.sdkDigest===inputs.stamp.digest,'SERVICE6_VERSION');
      mode=selected.mode;
      // Published service credentials for the developer role are separate.
      // Do not use them to select a Wallet client listener.
      if(wallet)check(['issuer-request','issuer','current','transition'].includes(mode),'WALLET_REVIEW_MODE');
      if(retained)check(['issuer-request','issuer'].includes(mode),'RETAINED_ISSUER_MODE');
      check(['observer-request','observer','issuer-request','issuer','current','gateway','transition'].includes(mode),'SERVICE6_MODE');
      if(mode==='gateway')exact(selected.request,['observer','source']);
      const needObserver=['observer-request','observer','gateway'].includes(mode);
      const needSource=!['observer-request','observer'].includes(mode);
      const o=needObserver?await prepareObserver(ctx,mode==='gateway'?selected.request.observer:selected.request,
        mode==='observer-request'?mode:'observer'):null;
      let sourceRequest=mode==='gateway'?selected.request.source:selected.request;
      if(mode==='transition'){
        exact(selected.request,['source','decision']);
        sourceRequest=selected.request.source;
      }
      const s=needSource?await prepareSource(ctx,sourceRequest,mode):null;
      review={observer:o?.review??null,source:s?.review??null};
      prepare=o?.message??s?.message;
      if(o?.observer){
        assemblies.push(candidate(ctx,'scripts/original-wallet-runtime-observer-native-selection.mjs',[
          ['originalWalletRuntimeObserverSelection=null;', 'originalWalletRuntimeObserverSelection='+canonical(o.observer)+';']
        ]));
      }
      if(s?.issuer||s?.current){
        const table=s.issuer?'admittedSourceIssuance':'admittedSourceServices';
        const row=s.issuer??s.current;
        assemblies.push(candidate(ctx,'src/original-auth-identity-source-current.js',[
          ['const '+table+'=Object.freeze([]);','const '+table+'=Object.freeze('+canonical([row])+');']
        ]));
      }
      if(mode==='transition'){
        const pin=selected.request.decision;
        assertAdministrativePath(pin.path);
        const decision=JSON.parse(read(pin,8192));
        const checkDecision=()=>reviewTransition(decision,s.review,Date.now());
        checkDecision();finalChecks.push(checkDecision);
        assemblies.push(...renderTransition(ctx,candidate,pin));
      }
    }
    const {ORIGINAL_AUTH_RUNTIME_IMAGE_BINDING_V1_PURPOSES:purposes}=await load('native/original-auth-runtime-image-binding-v1.mjs');
    const handoff={version:1,inputs,mode,review:review??null,originalSHA256:approvedDigest??null,
      service:{endpoint:'https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current',purposes,
        registrationRoles:['root','profile','current','subject'],issuanceOperator:'scripts/ynx-auth-source-issue.mjs',
        currentDaemon:'scripts/ynx-wallet-gatewayd.mjs',transitionOperator:'scripts/ynx-auth-source-transition.mjs'},
      observer:{productId:'developer',platform:'macos',service:'wallet-product-session-v2',
        publisherRole:'wallet-product-session-v2-admission-publisher/v1',runtimeInstance:'wallet-product-session-v2-runtime-instance/v1'},
      ...(wallet?{walletClient:{productId:'wallet',platform:'macos',applicationId:'com.ynxweb4.wallet.macos',
        callback:'ynxwallet://wallet-auth/callback',sessionGranted:false,transactionAuthorized:false}}:{}),
      files,admitted:false,installed:false,identityIssued:false,keysOpened:false};
    const finish=()=>{for(const f of finalChecks)f();for(const h of held)h.current();};
    finish();
    mkdirSync(out,{mode:0o700});
    const write=(path,raw)=>writeFileSync(join(out,path),raw,{flag:'wx',mode:0o600});
    if(prepare){
      write('request.bytes',prepare);
      files.push({requestDigest:sha(prepare),bytes:prepare.byteLength});
    }
    for(const {rel,before,text}of assemblies){
      const path=rel+'.candidate';
      mkdirSync(join(out,dirname(path)),{recursive:true,mode:0o700});
      write(path,text);
      files.push({rel,before,after:sha(text),bytes:Buffer.byteLength(text)});
    }
    finish();
    write('REVIEW.json',canonical(handoff));
    console.log(JSON.stringify({mode,sdkDigest:inputs.stamp.digest,reviewDigest:sha(canonical(handoff)),
      files:files.length,admitted:false,installed:false}));
  }finally{
    let first;
    for(const h of held.reverse())try{h.close();}catch(error){first??=error;}
    if(first)throw first;
  }
}
try{await assemble();}catch(e){
  console.error(JSON.stringify({error:/^[A-Z0-9_]+$/.test(e?.code)?e.code:'SERVICE6_REVIEW_FAILED',admitted:false}));
  process.exitCode=1;
}
