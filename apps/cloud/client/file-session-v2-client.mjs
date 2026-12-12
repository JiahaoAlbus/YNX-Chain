import {ProductSessionGatewayFetchAdapter,productPlatformBinding} from '@ynx-chain/wallet-auth';
import {createBrowserProductSessionClient} from '@ynx-chain/wallet-auth/product-session-browser';

const owners=new WeakSet();
const scopesFor=(path,method)=>{
 const route=path.split('?')[0];
 if(method==='GET'&&(/^\/(session|quota|objects(?:\/[A-Za-z0-9_-]+(?:\/(content|versions))?)?|object-operations\/[A-Za-z0-9_-]+)$/.test(route)))return ['files.read'];
 if((method==='POST'&&route==='/objects')||(method==='PUT'&&/^\/objects\/[A-Za-z0-9_-]+\/content$/.test(route))||(method==='POST'&&/^\/objects\/[A-Za-z0-9_-]+\/(?:versions\/[1-9][0-9]*\/restore|star|trash|restore)$/.test(route)))return ['files.write'];
 throw Error('Cloud route is not registered for this file session');
};
export const isOriginalCloudFileSessionV2Owner=value=>owners.has(value);

// The original browser factory enforces the real HTTPS origin and protects
// the same non-extractable device/pending request/UNKNOWN/revocation lifetime.
// A standalone CLI cannot claim this registered web identity.
export async function openOriginalCloudFileSessionV2({registry,authorityEndpoint,cloudEndpoint,environment=globalThis,clock=()=>new Date(),accountPolicy}){
 const binding=productPlatformBinding(registry,'cloud','web'),url=new URL(cloudEndpoint);
 if(url.origin!==binding.origin||url.username||url.password||url.search||url.hash||!['/api/v1','/cloud/api/v1'].includes(url.pathname)||cloudEndpoint!==url.href)throw Error('Cloud endpoint differs from the registered product origin');
 if(environment.isSecureContext!==true||environment.location?.origin!==binding.origin)throw Error('Original registered Cloud web caller required');
 const transport=environment.fetch.bind(environment);
 const gateway=new ProductSessionGatewayFetchAdapter({endpoint:authorityEndpoint,fetch:transport,timeoutMs:5000,walletInstalled:()=>false,schemeRegistered:()=>false});
 const original=await createBrowserProductSessionClient({registry,productId:'cloud',scopes:['files.read','files.write'],purpose:'Read and update my explicitly authorized Cloud files.',gateway,environment,clock,...(accountPolicy===undefined?{}:{accountPolicy})});
 let closed=false;const active=new Set();
 const stop=()=>{for(const c of active)c.abort(Error('Original Cloud file wait canceled; reconcile the original operation'));};
 const current=()=>{if(closed)throw Error('Original Cloud file session owner is closed');return original.client.current;};
 const owner=Object.freeze({
  endpoint:cloudEndpoint,
  current,
  begin:()=>{current();stop();return original.client.beginExplicit();},
  finish:url=>{current();stop();return original.client.handleReturn(url);},
  restore:networkAvailable=>{current();stop();return original.client.restore(networkAvailable);},
  retry:()=>{current();stop();return original.client.retryDetected();},
  disconnect:()=>{current();stop();return original.client.disconnect();},
  setNetworkAvailable:value=>{current();if(!value)stop();return original.client.setNetworkAvailable(value);},
  async request(path,{method='GET',headers={},body,signal}={}){
   if(typeof path!=='string'||!path.startsWith('/')||path.startsWith('//')||path.includes('#')||path.includes('..')||/[\r\n\\]/.test(path))throw Error('Original relative Cloud file route required');
   const selectedHeaders=new Headers(headers);for(const name of ['authorization','cookie','origin','x-ynx-product-session-proof-v2'])if(selectedHeaders.has(name))throw Error('Mixed Cloud authentication headers are not allowed');
   const selectedBody=body===undefined?undefined:typeof body==='string'?body:body instanceof Uint8Array?new Uint8Array(body):null;if(selectedBody===null||(typeof selectedBody==='string'?new TextEncoder().encode(selectedBody).length:selectedBody?.byteLength??0)>16777216)throw Error('Final bounded Cloud body bytes required');
   if(method==='GET'&&selectedBody!==undefined)throw Error('File GET requires an empty body');
   if(signal?.aborted)throw signal.reason;
   const selectedScopes=scopesFor(path,method),before=current(),controller=new AbortController();
   const forward=()=>controller.abort(signal.reason);signal?.addEventListener('abort',forward,{once:true});active.add(controller);
   const finish=()=>{active.delete(controller);signal?.removeEventListener('abort',forward);};
   const assertCurrent=()=>{if(controller.signal.aborted)throw controller.signal.reason;if(closed||current()!==before)throw Error('Original Cloud file session changed during request');};
   try{assertCurrent();
   const proof=await original.createIntrospectionProof(selectedScopes);
   // Network loss or lifecycle retirement can abort the owned controller
   // without changing the SDK's current snapshot. Do not enter transport.
   assertCurrent();
   selectedHeaders.set('x-ynx-product-session-proof-v2',proof.proofHeader);
   const response=await transport(cloudEndpoint+path,{method,headers:selectedHeaders,body:selectedBody,signal:controller.signal,credentials:'omit',redirect:'error',cache:'no-store'});
   try{assertCurrent();}catch(error){try{await response.body?.cancel(error);}finally{throw error;}}
   if(!response.body){finish();return response;}
   const reader=response.body.getReader();
   // Aborting fetch is not enough when a transport leaves its body reader
   // pending. Retire the original reader as soon as its owner is stopped.
   const retireReader=()=>{void reader.cancel(controller.signal.reason).catch(()=>{});};
   controller.signal.addEventListener('abort',retireReader,{once:true});
   const finishStream=()=>{controller.signal.removeEventListener('abort',retireReader);finish();};
   const bodyStream=new ReadableStream({
    async pull(out){try{assertCurrent();const next=await reader.read();assertCurrent();if(next.done){finishStream();out.close();}else out.enqueue(next.value);}catch(error){try{await reader.cancel(error);}finally{finishStream();out.error(error);}}},
    async cancel(reason){controller.abort(reason);try{await reader.cancel(reason);}finally{finishStream();}}
   });
   return new Response(bodyStream,{status:response.status,statusText:response.statusText,headers:response.headers});
   }catch(error){controller.abort(error);finish();throw error;}
  },
  close(){if(!closed){closed=true;stop();original.close();}}
 });owners.add(owner);return owner;
}
