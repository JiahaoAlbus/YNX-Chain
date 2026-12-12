const revoked = () => Object.assign(Error("The DApp account permission was revoked. Review the request again."), {code:4100,data:{code:"ACCOUNT_PERMISSION_REVOKED"}});

// Process-local cancellation, not authenticated storage or cross-process CAS.
export class PermissionEpoch {
  #all = 0; #pendingAll = 0; #origins = new Map();
  #uncertainOrigins = new Map(); #uncertainAll = false; #uncertainAllCause;
  #beforeRevoke=new Set();
  addBeforeRevoke(listener){if(typeof listener!=='function')throw Error('Invalid retirement listener');this.#beforeRevoke.add(listener);return()=>this.#beforeRevoke.delete(listener);}
  #state(origin) {
    if (!this.#origins.has(origin)) {
      // Never evict a pending origin: a new lease for that origin would
      // otherwise bypass its in-flight revocation. Refuse at capacity.
      if (this.#origins.size >= 2048) { if([...this.#origins.values()].some(value=>value.pending))throw revoked();this.#all++; this.#origins.clear(); }
      this.#origins.set(origin, {revision:0,pending:0});
    }
    return this.#origins.get(origin);
  }
  lease(origin) {
    const state = this.#state(origin), revision = state.revision, all = this.#all;
    const assert = () => {if(this.#uncertainAll || this.#uncertainOrigins.has(origin) || this.#all !== all || this.#origins.get(origin) !== state || state.revision !== revision || state.pending || this.#pendingAll) throw revoked();};
    assert(); return Object.freeze({assert});
  }
  async revoke(origin, action) {
    const assertNoUncertain=()=>{if(this.#uncertainAll)throw this.#uncertainAllCause;if(origin===null&&this.#uncertainOrigins.size)throw this.#uncertainOrigins.values().next().value;if(origin!==null&&this.#uncertainOrigins.has(origin))throw this.#uncertainOrigins.get(origin);};
    assertNoUncertain();const state = origin === null ? null : this.#state(origin);
    let failed=false,cause,result;for(const listener of this.#beforeRevoke)try{if(listener(origin)!==undefined)throw Error('Invalid retirement result');}catch(e){if(!failed){failed=true;cause=e;}}
    if(state) {state.revision++;state.pending++;} else {this.#pendingAll++;this.#all++;}
    try {result=await action(assertNoUncertain);}catch(e){if(!failed){failed=true;cause=e;}}
    finally {if(state)state.pending--;else this.#pendingAll--;}
    if(failed){if(origin===null||this.#uncertainOrigins.size>=2048){if(!this.#uncertainAll){this.#uncertainAll=true;this.#uncertainAllCause=cause;}}else if(!this.#uncertainOrigins.has(origin))this.#uncertainOrigins.set(origin,cause);throw cause;}return result;
  }
}

export function bindPermissionGuard(guard, permission) {
  if (!permission) return guard;
  const assert = () => {permission.assert();guard?.assert();};
  const bound = {
    ...guard, assert,
    step: async action => {
      const checked = async () => {permission.assert();const value=await action();permission.assert();return value;};
      if(guard?.step) {permission.assert();return guard.step(checked);}
      assert();return checked();
    },
  };
  for(const effect of ["submit","deliver"]) if(guard?.[effect]) bound[effect] = action => {assert();return guard[effect](() => {permission.assert();return action();});};
  return Object.freeze(bound);
}
