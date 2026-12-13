// Build-time only. Re-evaluate every protected original through the same
// commissioning checks. A .candidate or REVIEW.json alone is never an input.
import {dirname,join} from 'node:path';
import {lstatSync} from 'node:fs';
import {check,file,sha} from '../commissioning/stage.mjs';
import {prepareObserver} from '../commissioning/observer.mjs';
import {reviewNative} from './native-review.mjs';
import {prepareSource} from '../commissioning/source.mjs';

export const observerPath='scripts/original-wallet-runtime-observer-native-selection.mjs';
export const currentPath='src/original-auth-identity-source-current.js';
function rootAncestors(path){
  for(let d=dirname(path);;d=dirname(d)){
    const stat=lstatSync(d);
    check(stat.isDirectory()&&stat.uid===0&&!(stat.mode&0o022),'REVIEW_PROTECTED_PARENT');
    if(d==='/')break;
  }
}
export function reviewedMode(selected,digest,exact){
  exact(selected,['version','sdkDigest','mode','request']);
  check(selected.version===1&&selected.sdkDigest===digest,'REVIEW_STAGE');
  check(['observer','gateway'].includes(selected.mode),'REVIEW_OBSERVER_REQUIRED');
  if(selected.mode==='gateway')exact(selected.request,['observer','source']);
  return selected.mode;
}
function change(ctx,hostSDK,path,from,to){
  const previous=file(join(ctx.sdk,path));
  check(previous.equals(file(join(hostSDK,path))),'REVIEW_SOURCE_MISMATCH');
  const parts=previous.toString('utf8').split(from);
  check(parts.length===2,'REVIEW_MARKER');
  return Buffer.from(parts.join(to));
}
export async function withSelection(ctx,hostSDK,original,expected,consumer,nativeReview,digest){
  const {load,exact,canonical,inputs}=ctx;
  const {holdFile,ref}=await load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const held=[],finalChecks=[];
  const started=Date.now();
  const read=(pin,max)=>{
    const h=holdFile(pin,{publicOriginal:true,max});
    held.push(h);
    const raw=h.bytes;
    const value=JSON.parse(raw.toString('utf8'),(key,v)=>{
      check(key!=='__proto__','REVIEW_OBJECT');
      return v;
    });
    const text=canonical(value);
    check(raw.equals(Buffer.from(text)),'REVIEW_CANONICAL');
    return text;
  };
  const recheck=()=>{
    check(Date.now()>=started,'REVIEW_CLOCK');
    for(const fn of finalChecks)fn();
    for(const h of held)h.current();
  };
  try{
    rootAncestors(original);
    const stat=lstatSync(original);
    check(stat.isFile()&&stat.uid===0&&!(stat.mode&0o022)&&stat.size>0&&stat.size<=2**20,'REVIEW_ORIGINAL');
    const pin=ref(original);
    check(pin.sha256===expected,'REVIEW_DIGEST');
    const selected=JSON.parse(read(pin,2**20));
    const mode=reviewedMode(selected,inputs.stamp.digest,exact);
    const context={...ctx,read,finalChecks,assertAdministrativePath:rootAncestors};
    const o=await prepareObserver(context,mode==='gateway'?selected.request.observer:selected.request,'observer');
    let serviceProfile=null;
    if(nativeReview){
      rootAncestors(nativeReview);
      const st=lstatSync(nativeReview);
      check(st.isFile()&&st.uid===0&&!(st.mode&0o022)&&st.size>0&&st.size<=2**20,'DAEMON_REVIEW_ORIGINAL');
      const nativePin=ref(nativeReview);
      check(nativePin.sha256===digest,'DAEMON_REVIEW_DIGEST');
      const body=JSON.parse(read(nativePin,2**20));
      exact(body,['version','observerReviewSHA256','request']);
      check(body.version===1&&body.observerReviewSHA256===expected,'DAEMON_REVIEW_BINDING');
      serviceProfile=await reviewNative(context,mode==='gateway'?selected.request.observer:selected.request,body.request);
    }
    const changes=new Map();
    changes.set(observerPath,change(ctx,hostSDK,observerPath,
      'originalWalletRuntimeObserverSelection=null;',
      'originalWalletRuntimeObserverSelection='+canonical(o.observer)+';'));
    if(mode==='gateway'){
      const s=await prepareSource(context,selected.request.source,'gateway');
      check(s.current&&!s.issuer,'REVIEW_DEVICE_CURRENT');
      changes.set(currentPath,change(ctx,hostSDK,currentPath,
        'const admittedSourceServices=Object.freeze([]);',
        'const admittedSourceServices=Object.freeze('+canonical([s.current])+');'));
    }
    recheck();
    const selection={mode,serviceProfile,original:expected,roleBindingDigest:sha(canonical(o.observer.roleBinding)),
      instanceDigest:o.review.instanceDigest,expiresAtMs:o.review.expiresAtMs};
    return await consumer(changes,selection,recheck);
  }finally{
    let cause;
    for(const h of held.reverse())try{h.close();}catch(e){cause??=e;}
    if(cause)throw cause;
  }
}
