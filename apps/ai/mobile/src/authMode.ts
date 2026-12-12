// The existing chat login issues local fixture tokens. A canonical Wallet
// session requires a different original native provider and request proof.
export function requireLocalFixtureMode(meta:unknown,endpoint:string,platform:string){
 if(!meta||typeof meta!=='object'||Array.isArray(meta))throw Error('CANONICAL_MOBILE_AUTH_NOT_AVAILABLE');
 const value=meta as Record<string,unknown>;
 if(value.localFixtureAuthEnabled!==true||value.integratedCentral!==false)throw Error('CANONICAL_MOBILE_AUTH_NOT_AVAILABLE');
 // A server's self-reported fixture flag alone cannot authorize sending a
 // saved token to an arbitrary configured host. 10.0.2.2 is the Android
 // emulator host alias; accepting it does not prove the device is an emulator.
 // React Native's URL polyfill parses IPv6 differently from browser URL, so
 // match the complete authority instead of relying on its hostname getter.
 const match=/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|10\.0\.2\.2)(?::([0-9]{1,5}))?(?:\/[^?#\\\s]*)?$/i.exec(endpoint);
 if(!match||(match[2]!==undefined&&(Number(match[2])<1||Number(match[2])>65535))||
    (match[1]==='10.0.2.2'&&platform!=='android'))
  throw Error('CANONICAL_MOBILE_AUTH_NOT_AVAILABLE');
}
