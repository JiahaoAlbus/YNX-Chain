// Off-host public material review. Supply the release, route and SPKI pins
// independently. No signer, no decision creation and no network activity.
import {join} from 'node:path';
import {lstatSync} from 'node:fs';
import {bytes,h,exact,stamp,node} from '../pins.mjs';
import {verifyLeaf} from './leaf.mjs';

export async function inspect(out,expected,mapPath,mapPin,leafPath,tlsPin){
  for(const pin of [expected,mapPin,tlsPin])exact(/^[a-f0-9]{64}$/.test(pin)&&!/^0+$/.test(pin),'INGRESS_EXTERNAL_PINS');
  bytes(process.execPath,node);
  const release=join(out,'release');
  const matches=()=>{
    const graph=stamp(release);
    exact(graph.files===15&&graph.sha256===expected,'INGRESS_RELEASE');
  };
  matches();
  exact(lstatSync(mapPath).size<=2048,'INGRESS_ROUTE_SIZE');
  const raw=bytes(mapPath,mapPin),text=raw.toString();
  exact(raw.equals(Buffer.from(text)),'INGRESS_ENCODING');
  const {bindCurrentRoutesDATA,bindFirstFinalDATA}=await import(join(release,'src/select.mjs'));
  const map=JSON.parse(text);
  const first=map.version==='YNX-WALLET-FINAL-FIRST/v1';
  const binder=first?bindFirstFinalDATA:bindCurrentRoutesDATA;
  const held=binder(text,mapPin,tlsPin);
  try{
    exact(lstatSync(leafPath).size<=65536,'INGRESS_CERTIFICATE_SIZE');
    const der=bytes(leafPath);
    exact(verifyLeaf(der,tlsPin),'INGRESS_CERTIFICATE');
    matches();
    exact(bytes(mapPath,mapPin).equals(raw)&&bytes(leafPath).equals(der),'INGRESS_INPUT_CHANGED');
    // Recheck expiry with the original selector after all file access.
    const url='/v1/auth-identity/source-current?profile='+map.finalDigest+'&nonce='+Buffer.alloc(32).toString('base64url');
    exact(held.select('GET',url)==='final','INGRESS_FINAL');
    if(!first)exact(held.select('GET',url.replace(map.finalDigest,map.deviceDigest))==='device','INGRESS_DEVICE');
    return {version:'YNX-WALLET-CURRENT-INGRESS-PUBLIC-REVIEW/v1',roles:first?['final']:['final','device'],
      releaseSHA256:expected,routesSHA256:mapPin,endpointSPKI:tlsPin,leafSHA256:h(der),expiresAtMs:map.expiresAtMs,
      chainValidated:false,approved:false,installed:false};
  }finally{held.retire();}
}
if(import.meta.main){
  try{
    exact(process.argv.length===8,'EXPECTED_STAGE_RELEASEPIN_MAP_MAPPIN_LEAFDER_SPKIPIN');
    console.log(JSON.stringify(await inspect(...process.argv.slice(2))));
  }catch(e){
    console.error(/^(INGRESS_|DEVICE_|EXPECTED_|FILE_)[A-Z_]+$/.test(e?.code)?e.code:'INGRESS_INPUT_REQUIRED');
    process.exitCode=1;
  }
}
