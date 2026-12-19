// Pinned inclusion in a separately reviewed Final-only bootstrap build.
// One registered digest and one original method. Never proxy Device traffic.
export function bindFirstFinalDATA(raw,digest,endpointSPKI){
  const {version,endpoint,registryDigest,spki,finalDigest,issuedAtMs,expiresAtMs}=JSON.parse(raw);
  const pin=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)&&!/^(0)+$/.test(v);
  check(version==='YNX-WALLET-FINAL-FIRST/v1'&&role==='final'&&
    raw===canonicalJSON({version,endpoint,registryDigest,spki,finalDigest,issuedAtMs,expiresAtMs})&&
    createHash('sha256').update(raw).digest('hex')===digest&&pin(finalDigest)&&pin(spki)&&spki===endpointSPKI&&
    endpoint==='https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current'&&
    registryDigest==='3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68'&&
    Number.isSafeInteger(issuedAtMs)&&issuedAtMs>0&&Number.isSafeInteger(expiresAtMs)&&
    expiresAtMs>issuedAtMs&&expiresAtMs-issuedAtMs<=86400000,'CURRENT_FIRST_FINAL_POLICY');
  let retired=false,floor=Date.now();
  const start=floor,mono=performance.now();
  function fresh(){
    const now=Date.now(),elapsed=performance.now()-mono;
    if(retired||now<floor||elapsed<0||now<issuedAtMs||Math.max(now,start+elapsed)>=expiresAtMs){
      retired=true;check(false,'DEVICE_ROUTE_EXPIRED');
    }
    floor=now;
  }
  fresh();
  return Object.freeze({retire(){retired=true;},select(method,url){
    fresh();
    const m=typeof url==='string'&&/^\/v1\/auth-identity\/source-current\?profile=([a-f0-9]{64})&nonce=([A-Za-z0-9_-]{43})$/.exec(url);
    check(method==='GET'&&m&&m[0]===url&&Buffer.from(m[2],'base64url').toString('base64url')===m[2],'DEVICE_ROUTE_INPUT');
    check(m[1]===finalDigest,'DEVICE_ROUTE_UNKNOWN');
    return 'final';
  }});
}
