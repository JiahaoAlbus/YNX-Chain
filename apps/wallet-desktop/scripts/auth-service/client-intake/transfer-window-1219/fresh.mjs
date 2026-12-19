// One approved-input comparison. Never call this until the operator has
// independently obtained both reviewed source pins and the four DATA pins.
import {join,dirname} from 'node:path';
import {check,file,sha} from '../../commissioning/stage.mjs';
import {immutable} from '../attach-current-1219/protection.mjs';
import {locations,directory,format} from '../attach-current-1219/selection.mjs';
import ops from '../transfer-install-1219/install.cjs';
import {reviewOriginals} from './bound-checks.mjs';
import {claim} from './warm.mjs';

export function registrationClock(subjects,readyAt,observedAt){
  check(Number.isSafeInteger(readyAt)&&readyAt>=0&&Number.isSafeInteger(observedAt)&&observedAt>=readyAt&&
    Array.isArray(subjects)&&subjects.length>0&&subjects.length<=4096,'CURRENT_WINDOW_SUBJECTS');
  let start=readyAt,end=Number.MAX_SAFE_INTEGER;
  for(const {registrationWindow:w} of subjects){
    check(Number.isSafeInteger(w?.notBeforeMs)&&Number.isSafeInteger(w?.expiresAtMs)&&
      w.notBeforeMs>=readyAt&&w.notBeforeMs<=observedAt&&observedAt<w.expiresAtMs&&
      w.expiresAtMs-w.notBeforeMs<=30000,'CURRENT_FRESH_WINDOW');
    start=Math.max(start,w.notBeforeMs);end=Math.min(end,w.expiresAtMs);
  }
  return ops.guardTime(start,end);
}
export function sameExecutionHeight(){
  let height;
  return value=>{
    check(typeof value==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(value)&&BigInt(value)<(1n<<64n)&&
      (height===undefined||height===value),'CURRENT_WINDOW_HEIGHT');
    height=value;
  };
}
function readPair(warm,handles,lease,inputs,p,request){
  const {records:{files,c},pair}=warm;
  const roleRefs=new Set(request.subjects.flatMap(item=>Object.values(item.registrations)));
  const envelopes=new Set(request.subjects.flatMap(item=>[item.profile,item.enrollment]));
  let start=0,end=Number.MAX_SAFE_INTEGER;
  const assertHeight=sameExecutionHeight();
  function hold(ref,max){
    pair.administrative(ref.path);
    immutable(ref.path);
    lease.directory(dirname(ref.path));
    ops.noACL(ref.path);
    const handle=files.holdFile(ref,{publicOriginal:true,max});
    handles.push(handle);
    return handle.bytes;
  }
  function read(ref,max){
    const raw=hold(ref,max);
    const value=JSON.parse(raw,(k,v)=>{check(k!=='__proto__','WALLET_PAIR_OBJECT');return v;});
    const text=c.canonical(value);
    check(raw.equals(Buffer.from(text)),'WALLET_PAIR_CANONICAL');
    // No decision comes from decoding. Intersect these deadlines only to
    // shorten the lifetime after the original SDK has checked each signature.
    const period=envelopes.has(ref)?JSON.parse(Buffer.from(value.body,'base64url')):value;
    if(Object.hasOwn(period,'issuedAtMs')&&Object.hasOwn(period,'expiresAtMs')){
      check(Number.isSafeInteger(period.issuedAtMs)&&Number.isSafeInteger(period.expiresAtMs)&&
        period.issuedAtMs>=0&&period.expiresAtMs>period.issuedAtMs,'CURRENT_SIGNED_DEADLINE');
      start=Math.max(start,period.issuedAtMs);
      end=Math.min(end,period.expiresAtMs);
    }
    envelopes.delete(ref);
    if(roleRefs.has(ref)){
      assertHeight(value.executionHeight);
      roleRefs.delete(ref);
    }
    return text;
  }
  const pin=files.ref(join(ops.staged(p),'pair.json'));
  check(pin.sha256===p.pair&&Buffer.from(read(pin,1048576)).equals(inputs.bytes['pair.json']),'CURRENT_PAIR_PIN');
  return {hold,read,complete(){
    check(roleRefs.size===0&&envelopes.size===0&&start<end&&end<Number.MAX_SAFE_INTEGER,'CURRENT_WINDOW_MISSING_ROLE');
    return ops.guardTime(start,end);
  }};
}

async function comparePair(warm,handles,lease,inputs,p,original,checks){
  const {pair,sdk,records:{c,files}}=warm;
  const {request,item,profile}=original;
  const {hold,read,complete}=readPair(warm,handles,lease,inputs,p,request);
  // Original pair-release validate: reread every held role snapshot, verify
  // signed Root, enrollment and final profile, bind the exact registration
  // and match every manifest device. Its checks run again before returning.
  const {entry,profiles}=await pair.validate(c,request,read,hold,checks);
  const signedDeadline=complete();
  signedDeadline();
  const selected=profiles.filter(v=>v.registrationDigest===p.registration);
  check(selected.length===1&&selected[0].profileSHA256===item.profile.sha256&&
    selected[0].enrollmentSHA256===item.enrollment.sha256&&selected[0].instanceId===profile.instanceId,
    'CURRENT_WINDOW_REGISTRATION');
  const stablePlanSHA256=sha(c.canonical(entry.rootPlan));
  for(const [name,source,key,table] of [
    ['serviceReviewedSource',pair.service,'admittedServiceEntries',entry],
    ['readerReviewedSource',pair.reader,'trustedRootReadCurrentPlans',stablePlanSHA256]
  ]){
    const path=join(sdk,source),tag=name+'.data';
    const expected=Buffer.from(pair.candidate(path,key,table,c.canonical));
    const ref=files.ref(join(ops.staged(p),tag));
    check(sha(file(path))!==p[name]&&ref.sha256===p[name]&&sha(expected)===p[name]&&
      expected.equals(inputs.bytes[tag])&&hold(ref,2097152).equals(expected),
      'WALLET_PAIR_REVIEWED_SOURCE_MISMATCH');
  }
  // No management or other-role source belongs in this comparison.
  check(checks.length===1+request.subjects.length,'CURRENT_WINDOW_CHECKS');
  return signedDeadline;
}

// A persisted result must never precede the last close or the final deadline
// check. Use a wrapper so even a falsy original throw keeps precedence.
export function finishOriginals(handles,first,verifyTime){
  for(const h of handles.reverse())try{h.close();}catch(cause){first??={cause};}
  if(first)throw first.cause;
  verifyTime();
}

// Only warmed objects held by the one-shot CLI are used to emit the existing
// operator's DATA descriptor. The root installer must still re-open its files.
async function compareHeld(warm,p,readyAt,clock){
  const paths=ops.destinations(p.registration);
  check(ops.directory===directory&&ops.fmt===format&&
    ops.canonical(ops.locations(p.registration))===ops.canonical(locations(p.registration)),'CURRENT_LOCATIONS');
  const lease=ops.retained(),handles=[lease],checks=[];
  let first,output,verifyTime=clock;
  try{
    clock();
    const observedAt=Date.now();
    warm.graph.current();
    const inputs=ops.readInputs(lease,p);
    check(ops.state(paths)==='neither-observed','CURRENT_INSPECT_ONLY');
    const result=ops.compare(inputs,p),{original,descriptor}=result;
    // The intake plan belongs to the historical application. Only the current
    // issuer's independently renewed windows can start after preflight.
    const window=registrationClock(original.request.subjects,readyAt,observedAt);
    const now=ops.guardTime(original.start,original.end);
    verifyTime=()=>{clock();window();now();};
    verifyTime();
    await reviewOriginals(warm.records,lease,handles,inputs,p,result);
    verifyTime();
    const signedDeadline=await comparePair(warm,handles,lease,inputs,p,original,checks);
    verifyTime=()=>{clock();window();now();signedDeadline();};
    verifyTime();
    for(const h of handles)h.current();
    warm.graph.current();
    for(const verify of checks)verify();
    for(const h of handles)h.current();
    check(ops.state(paths)==='neither-observed','CURRENT_INSPECT_ONLY');
    output=Buffer.from(ops.canonical(descriptor));
    verifyTime();
  }catch(cause){first={cause};}
  finishOriginals(handles,first,verifyTime);
  return output;
}
export async function compareOriginals(token,raw){
  const {warm,readyAt,clock}=claim(token);
  try{return await compareHeld(warm,ops.pins(raw),readyAt,clock);}
  finally{warm.graph.close();}
}
