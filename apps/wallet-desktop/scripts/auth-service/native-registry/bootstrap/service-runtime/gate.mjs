// Installed inside the independent current host SDK only. The approved route
// file is supplied by the same root-owned launcher that already verifies
// the complete release. No authority or endpoint comes from HTTP.
import {canonicalJSON} from './canonical.js';
import {assertRoleCurrent} from './sealed-release.mjs';
import {requireCurrentMap} from './original-auth-identity-source-current.js';
import {readFileSync,realpathSync,lstatSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {createHash} from 'node:crypto';

const role='__ROLE__',purpose='__PURPOSE__',base='__BASE__';
const check=(v,code)=>{if(!v)throw Object.assign(Error(code),{code});};
function fixed(name){
  const p=join(base,name);
  check(process.cwd()===base&&realpathSync(p)===p,'CURRENT_HOST_PATH');
  for(let d=base;;d=dirname(d)){
    const s=lstatSync(d);
    check(s.uid===0&&s.isDirectory()&&!(s.mode&0o022),'CURRENT_HOST_OWNER');
    if(d==='/')break;
  }
  const s=lstatSync(p);
  check(s.uid===0&&s.isFile()&&s.nlink===1&&(s.mode&0o7777)===0o444&&s.size>0&&s.size<=2048,'CURRENT_ROUTE_FILE');
  const b=readFileSync(p),a=lstatSync(p);
  check(a.dev===s.dev&&a.ino===s.ino&&a.ctimeMs===s.ctimeMs&&b.length===s.size&&
    b.equals(Buffer.from(b.toString())),'CURRENT_ROUTE_CHANGED');
  return {raw:b.toString(),version:[a.dev,a.ino,a.ctimeMs].join('/'),digest:createHash('sha256').update(b).digest('hex')};
}
let selected,entered=false;
async function configure(){
  check(!entered,'CURRENT_ROUTE_ALREADY_SELECTED');
  entered=true;
  // live.mjs resolves the SDK request owner at top level. Import only after
  // the gateway's static graph has linked, otherwise the SDK resolves itself.
  const {bindCurrentRoutesDATA}=await import('./wallet-reviewed-live.mjs');
  const route=fixed('routes.json'),review=fixed('route-review.json');
  const {version,routesSHA256,endpointSPKI,serviceRole,decision}=JSON.parse(review.raw);
  check(canonicalJSON({version,routesSHA256,endpointSPKI,serviceRole,decision})===review.raw&&
    version==='YNX-WALLET-ROUTE-DECISION/v1'&&decision==='approved'&&serviceRole===role&&
    routesSHA256===route.digest,'CURRENT_ROUTE_REVIEW');
  const selector=bindCurrentRoutesDATA(route.raw,routesSHA256,endpointSPKI);
  const map=JSON.parse(route.raw);
  requireCurrentMap(purpose,map[role+'Digest'],endpointSPKI,map.endpoint);
  return {
    check(method,url){
      try{
        assertRoleCurrent();
        check(selector.select(method,url)===role,'CURRENT_WRONG_ROLE');
        for(const [name,original] of [['routes.json',route],['route-review.json',review]]){
          const current=fixed(name);
          check(current.version===original.version&&current.digest===original.digest,'CURRENT_ROUTE_WITHDRAWN');
        }
        requireCurrentMap(purpose,map[role+'Digest'],endpointSPKI,map.endpoint);
      }catch(err){
        // Bad, unrelated requests must not retire a healthy service.
        if(!['DEVICE_ROUTE_INPUT','DEVICE_ROUTE_UNKNOWN','CURRENT_WRONG_ROLE'].includes(err?.code))selector.retire();
        throw err;
      }
    }
  };
}
export async function prepareCurrentRoute(){
  selected=await configure();
}
export function beforeOriginal(request){
  check(selected,'CURRENT_ROUTE_NOT_INITIALIZED');
  const {method,url}=request;
  selected.check(method,url);
  return ()=>{
    check(request.method===method&&request.url===url,'CURRENT_REQUEST_CHANGED');
    selected.check(method,url);
  };
}
