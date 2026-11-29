import test from'node:test';import assert from'node:assert/strict';import{createRequestContext,contextChanged,ContextChangedError,clearUnverifiedMerchantRecords,merchantFailureMessage,preserveOriginalMutationFailure}from'../src/request-context.js';
globalThis.YNX_PAY_API_URL='https://commerce-qa.invalid';
const{PayAPI}=await import('../src/api.js?boundary');
// Controlled authorizer verifies transport ordering only, not actual approval.
const authorize=async(url,options)=>options;
test('reconciliation refusal hides stale workspace and keeps original error',async()=>{const before=globalThis.fetch;try{for(const code of ['MERCHANT_TOTALS_UNAVAILABLE','MERCHANT_REFUND_ORIGINAL_CHANGED','MERCHANT_REFUND_OUTCOME_UNCONFIRMED']){globalThis.fetch=async()=>new Response(JSON.stringify({error:code,code}),{status:409});const session={snapshot:{invoice:'old'},analytics:{grossYnxt:100},invoiceReview:{id:'original'}};await assert.rejects(new PayAPI('original-session',undefined,authorize).export(),error=>{assert.equal(clearUnverifiedMerchantRecords(session,error),true);assert.ok(merchantFailureMessage(error));return error.code===code});assert.deepEqual(session,{snapshot:null,analytics:null,invoiceReview:null})}const other={snapshot:{invoice:'old'},analytics:{grossYnxt:100},invoiceReview:null};assert.equal(clearUnverifiedMerchantRecords(other,{code:'NETWORK'}),false);assert.equal(other.analytics.grossYnxt,100)}finally{globalThis.fetch=before}});
test('merchant JSON and reconciliation export reject late records after logout or merchant switch',async()=>{for(const raw of [false,true]){let subject='merchantA/accountA',finish;const context=createRequestContext(()=>subject);const fetchBefore=globalThis.fetch;globalThis.fetch=async()=>new Promise(resolve=>finish=resolve);try{const api=new PayAPI('qa-product-bearer',context,authorize);const pending=raw?api.export():api.state();while(!finish)await new Promise(resolve=>setTimeout(resolve,0));subject='merchantB/accountB';context.invalidate();finish(new Response(raw?'private,reconciliation\n':'{"merchants":{"A":{"id":"merchantA"}}}',{status:200}));await assert.rejects(pending,contextChanged)}finally{globalThis.fetch=fetchBefore}}});
test('merchant mutation forwards the original idempotency key and JSON through the bounded product request',async()=>{const before=globalThis.fetch;const input={amount:5,idempotencyKey:'original-invoice-intent'};let seen;globalThis.fetch=async(url,init)=>{seen={url,init};return new Response('{"id":"invoice-test"}')};try{const result=await new PayAPI('qa-product-bearer',undefined,authorize).invoice(input);assert.equal(result.id,'invoice-test');assert.deepEqual(JSON.parse(seen.init.body),input);assert.equal(seen.init.method,'POST');assert.equal(seen.init.headers.Authorization,'Bearer qa-product-bearer');assert.ok(seen.init.signal instanceof AbortSignal)}finally{globalThis.fetch=before}});

test('historical domain token alone cannot dispatch a private Pay operation',async()=>{const before=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw Error('unexpected fetch')};try{await assert.rejects(()=>new PayAPI('original-retired-domain-token').state(),error=>error.code==='MERCHANT_PRIVATE_SESSION_REQUIRED');assert.equal(calls,0)}finally{globalThis.fetch=before}});

test('durable unknown marker runs only after proof admission and immediately before the exact HTTP dispatch',async()=>{const before=globalThis.fetch;const events=[];globalThis.fetch=async()=>{events.push('fetch');return new Response('{"id":"original"}')};try{await new PayAPI('qa-product-bearer',undefined,async(_,options)=>{events.push('proof');return options}).invoice({idempotencyKey:'original-key'},()=>events.push('unknown'));assert.deepEqual(events,['proof','unknown','fetch']);events.length=0;await assert.rejects(new PayAPI('qa-product-bearer',undefined,async()=>{throw Error('proof rejected')}).invoice({},()=>events.push('unknown')));assert.deepEqual(events,[])}finally{globalThis.fetch=before}});
test('refund refresh checks the original after authorization and does not dispatch on refusal',async()=>{const before=globalThis.fetch,events=[];globalThis.fetch=async()=>{events.push('fetch');return new Response('{"id":"original"}')};try{const api=new PayAPI('qa-product-bearer',undefined,async(_,options)=>{events.push('proof');return options});await assert.rejects(api.refreshRefund('original',()=>{events.push('current');throw Error('original changed')}),/original changed/);assert.deepEqual(events,['proof','current']);events.length=0;await api.refreshRefund('original',()=>events.push('current'));assert.deepEqual(events,['proof','current','fetch'])}finally{globalThis.fetch=before}});
test('original readback uses the implemented lookup endpoint and rejects another merchant receipt',async()=>{const before=globalThis.fetch;const subject={account:'ynx1'+'q'.repeat(38),merchantId:'mrc_original'};let wire;globalThis.fetch=async(url,init)=>{wire={url,init};return new Response(JSON.stringify({...subject,merchantId:'mrc_foreign',method:'POST',path:'/v1/merchant/invoices',idempotencyKey:'original-key',result:{id:'foreign'}}))};try{await assert.rejects(new PayAPI('qa-product-bearer',undefined,authorize).lookupMutation(subject,'POST','/v1/merchant/invoices',{amount:8,idempotencyKey:'original-key'}),error=>error.code==='MERCHANT_CONTEXT_REJECTED');assert.equal(wire.url,'https://commerce-qa.invalid/v1/merchant/mutations/lookup');assert.equal(wire.init.method,'POST');assert.deepEqual(JSON.parse(JSON.parse(wire.init.body).originalBody),{amount:8,idempotencyKey:'original-key'})}finally{globalThis.fetch=before}});

test('original lookup preserves bounded V4 and current refusal codes',async()=>{
 const before=globalThis.fetch,subject={account:'ynx1'+'q'.repeat(38),merchantId:'mrc_original'};
 try{
  for(const [status,code] of [[503,'ORIGINAL_AUTHORITY_REQUIRED'],[503,'AUTHORITY_SNAPSHOT_REQUIRED'],[403,'INVALID_SESSION']]){
   globalThis.fetch=async()=>new Response(JSON.stringify({error:code,code}),{status});
   await assert.rejects(new PayAPI('original-session',undefined,authorize).lookupMutation(subject,'POST','/v1/merchant/invoices',{amount:8,idempotencyKey:'original-key'}),error=>error.status===status&&error.code===code);
  }
 }finally{globalThis.fetch=before}
});

test('merchant refusal messages distinguish missing authority, invalid session and unknown original',()=>{
 assert.match(merchantFailureMessage({code:'MERCHANT_REFUND_ORIGINAL_CHANGED'}),/Keep the original record/);
 assert.match(merchantFailureMessage({code:'MERCHANT_REFUND_ORIGINAL_CHANGED'},'zh-Hans'),/保留原记录/);
 assert.match(merchantFailureMessage({code:'MERCHANT_REFUND_OUTCOME_UNCONFIRMED'}),/Check the original refund/);
 assert.match(merchantFailureMessage({code:'MERCHANT_REFUND_OUTCOME_UNCONFIRMED'},'zh-Hans'),/先查询原退款/);
 assert.match(merchantFailureMessage({code:'ORIGINAL_AUTHORITY_REQUIRED'}),/authorization is unavailable/);
 assert.match(merchantFailureMessage({code:'AUTHORITY_SNAPSHOT_REQUIRED'}),/original request/);
 assert.match(merchantFailureMessage({code:'INVALID_SESSION'}),/current merchant session/);
 assert.match(merchantFailureMessage({code:'MERCHANT_MUTATION_OUTCOME_UNCONFIRMED'}),/outcome is unconfirmed/);
 assert.match(merchantFailureMessage({code:'AUTHORITY_SNAPSHOT_REQUIRED'},'zh-Hans'),/商户授权暂不可用/);
 assert.match(merchantFailureMessage({code:'INVALID_SESSION'},'zh-Hant'),/工作階段無權/);
 assert.equal(merchantFailureMessage({code:'UNREVIEWED_SERVER_CODE'}),null);
});

test('lost dispatch and readback report the original as unconfirmed without masking authority failures',()=>{
 const network=new Error('network failed');
 assert.equal(preserveOriginalMutationFailure(network),network);
 for(const state of [{dispatched:true},{readback:true}]){
  const unresolved=preserveOriginalMutationFailure(network,state);
  assert.equal(unresolved.code,'MERCHANT_MUTATION_UNRESOLVED');
  assert.equal(unresolved.cause,network);
  assert.match(merchantFailureMessage(unresolved,'zh-Hans'),/查询同一请求/);
  const authority=Object.assign(new Error('missing'),{code:'ORIGINAL_AUTHORITY_REQUIRED'});
  assert.equal(preserveOriginalMutationFailure(authority,state),authority);
  const changed=new ContextChangedError();
  assert.equal(preserveOriginalMutationFailure(changed,state),changed);
 }
});

test('noncanonical or oversized response codes are not promoted to local error codes',async()=>{
 const before=globalThis.fetch;
 try{
  for(const code of ['bad value','X'.repeat(129),'<img src=x>']){
   globalThis.fetch=async()=>new Response(JSON.stringify({error:'unavailable',code}),{status:503});
   await assert.rejects(new PayAPI('original-session',undefined,authorize).state(),error=>error.status===503&&error.code===undefined);
  }
 }finally{globalThis.fetch=before}
});
