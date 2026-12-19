// Bound the caller's wait without releasing a still-pending issuer read.
// The key is the actual in-process owner and the original session binding.
// No result, identity or grant is cached here.
import {addAbortListener} from 'node:events';
import {performance} from 'node:perf_hooks';
import {check} from '../../commissioning/stage.mjs';

const pending=new WeakMap();
const maxMs=5000;

export async function observeOnce(owner,binding,parent,assertCurrent,read){
  AbortSignal.prototype.throwIfAborted.call(parent);
  const sessions=pending.get(owner)??new Set();
  check(!sessions.has(binding),'INTAKE_V4_OBSERVATION_PENDING');

  const start=Date.now(),tick=performance.now();
  const deadline=new AbortController();
  const signal=AbortSignal.any([parent,deadline.signal]);
  const abortContext=Object.freeze({signal});
  let floor=start,mono=tick,until=start+maxMs,timer;
  const stop=()=>deadline.abort(Object.assign(Error('INTAKE_V4_OBSERVATION'),{code:'INTAKE_V4_OBSERVATION'}));
  function live(){
    signal.throwIfAborted();
    assertCurrent();
    signal.throwIfAborted();
    const wall=Date.now(),sample=performance.now();
    if(!Number.isSafeInteger(wall)||!Number.isFinite(sample)||wall<floor||sample<mono||
      wall>=until||sample-tick>=until-start){
      stop();
      signal.throwIfAborted();
    }
    floor=wall;mono=sample;
    return wall;
  }
  function limit(expires){
    check(Number.isSafeInteger(expires),'INTAKE_V4_OBSERVATION');
    until=Math.min(until,expires);
    live();
    clearTimeout(timer);
    timer=setTimeout(stop,Math.ceil(Math.min(until-floor,until-start-(mono-tick))));
  }
  const cancelled=Promise.withResolvers();
  const listener=addAbortListener(signal,()=>cancelled.reject(signal.reason));
  sessions.add(binding);
  pending.set(owner,sessions);
  const release=()=>{
    sessions.delete(binding);
    if(!sessions.size)pending.delete(owner);
  };
  try{
    const work=(async()=>{
      limit(until);
      return read({live,limit,abortContext});
    })();
    // A timed out or abandoned read may ignore its signal during acquisition.
    // Observe late failures too. Only the original operation settling frees
    // its slot. The underlying SDK remains responsible for lease disposal.
    work.then(release,release);
    const result=await Promise.race([work,cancelled.promise]);
    live();
    return result;
  }finally{
    clearTimeout(timer);
    listener[Symbol.dispose]();
  }
}
