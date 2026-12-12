import{createBrowserProductSessionClient,type ProductSessionGatewayFetchAdapter}from'../../src/index.js';
import type{PQClientAccountPolicyPorts,OriginalProductSessionAccountContextSource}from'../../src/product-session-pq-approval.js';
declare const gateway:ProductSessionGatewayFetchAdapter;declare const ports:PQClientAccountPolicyPorts;declare const source:OriginalProductSessionAccountContextSource;
const base={registry:{},productId:'social',scopes:['social.profile'],purpose:'type-only PUBLIC ports',gateway};
void createBrowserProductSessionClient(base);
// @ts-expect-error caller-supplied ports cannot establish a trusted browser Source
void createBrowserProductSessionClient({...base,accountPolicy:ports});
// @ts-expect-error browser accountPolicy configuration is fail-closed
void createBrowserProductSessionClient({...base,accountPolicy:true});
// @ts-expect-error browser accountPolicy configuration is fail-closed
void createBrowserProductSessionClient({...base,accountPolicy:source});
// @ts-expect-error a DTO cannot bypass the rejected browser accountPolicy port
void createBrowserProductSessionClient({...base,accountPolicy:{acquire:source.acquire,verifyCompletion:()=>({verification:{}})}});
// @ts-expect-error no public provider setter
void createBrowserProductSessionClient({...base,accountPolicy:ports,provider:()=>true});
// @ts-expect-error browser accountPolicy configuration is fail-closed
void createBrowserProductSessionClient({...base,accountPolicy:{acquire:0,verifyCompletion:ports.verifyCompletion}});

import type{RetainedProductSessionReferenceReadLoan}from'../../src/product-session-reference-read-loan-private.js';declare const loan:RetainedProductSessionReferenceReadLoan;
// @ts-expect-error a transport observation is not Root authorization
const grant:true=loan.RootAdmission;
// @ts-expect-error no target/provider setter exists on the readonly loan
loan.install({target:{}});
