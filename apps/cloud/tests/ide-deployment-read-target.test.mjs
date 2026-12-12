import test from 'node:test';
import assert from 'node:assert/strict';
import {YNXCloudClient} from '../sdk/index.js';

// Request selection controls only. Headers and responses are explicitly PUBLIC
// test DATA, not genuine V4 signatures, a qualified Source or network traffic.
const endpoint='https://cloud.public.invalid/api/v1';
const id='req_PUBLIC_TARGET_BIND_000001',path='/ide/deployments/'+id;
const publicHeaders=()=>({'X-Public-Fixture':'NOT_A_PROOF'});
const response=()=>Response.json({requestId:id,state:'unknown'});
function fixture(){
 const sent=[];
 const sdk=new YNXCloudClient({endpoint,product:'cloud',getDeploymentRequestHeaders:async()=>publicHeaders(),fetch:async(url)=>{sent.push(url);return response();}});
 return {sdk,sent};
}

test('deployment read keeps application origin outside its exact target request DATA',async()=>{
 const {sdk,sent}=fixture(),applicationOrigin='app://ynx/ide';
 sdk.getDeploymentRequestHeaders=async request=>{
  assert.deepEqual(Object.keys(request),['method','path','url','operationRequestId']);
  assert.equal(request.url,endpoint+path);assert.equal(request.path,'/api/v1'+path);
  assert.equal(Object.isFrozen(request),true);assert.equal(applicationOrigin,'app://ynx/ide');
  return publicHeaders();
 };
 await sdk.getIDEDeploymentStatus(id);assert.deepEqual(sent,[endpoint+path]);
});

for(const field of ['endpoint','fetch','getDeploymentRequestHeaders'])test(`deployment read refuses ${field} replacement during proof acquisition`,async()=>{
 const {sdk,sent}=fixture();
 sdk.getDeploymentRequestHeaders=async()=>{
  if(field==='endpoint')sdk.endpoint='https://other.public.invalid/api/v1';
  if(field==='fetch')sdk.fetch=async url=>{sent.push(url);return response();};
  if(field==='getDeploymentRequestHeaders')sdk.getDeploymentRequestHeaders=async()=>publicHeaders();
  return publicHeaders();
 };
 await assert.rejects(sdk.getIDEDeploymentStatus(id),/selection changed/);assert.equal(sent.length,0);
});

test('deployment read refuses target replacement after headers are returned',async()=>{
 const {sdk,sent}=fixture(),headers=await sdk.deploymentHeaders('GET',path,id,{});
 sdk.endpoint='https://other.public.invalid/api/v1';
 await assert.rejects(sdk.request(path,{headers,originalAuthorizationHeaders:headers,retry:1}),/selection changed/);
 assert.equal(sent.length,0);
});

test('deployment read headers cannot select another operation or another SDK caller',async()=>{
 const {sdk,sent}=fixture(),headers=await sdk.deploymentHeaders('GET',path,id,{});
 await assert.rejects(sdk.request('/ide/deployments/req_OTHER_TARGET_000001',{headers,originalAuthorizationHeaders:headers,retry:1}),/selection changed/);
 const other=fixture();
 await assert.rejects(other.sdk.request(path,{headers,originalAuthorizationHeaders:headers,retry:1}),/selection changed/);
 assert.equal(sent.length,0);assert.equal(other.sent.length,0);
});

test('deployment read refuses a response after its original client target changed in flight',async()=>{
 const {sdk,sent}=fixture();sdk.fetch=async url=>{sent.push(url);sdk.endpoint='https://other.public.invalid/api/v1';return response();};
 await assert.rejects(sdk.getIDEDeploymentStatus(id),/selection changed/);
 assert.deepEqual(sent,[endpoint+path]);
});

test('deployment read refuses mutation of its returned header snapshot or empty body',async()=>{
 for(const mode of ['header','body']){
  const {sdk,sent}=fixture(),headers=await sdk.deploymentHeaders('GET',path,id,{});
  if(mode==='header')headers.set('X-Public-Fixture','OTHER_PUBLIC_DATA');
  await assert.rejects(sdk.request(path,{headers,originalAuthorizationHeaders:headers,retry:1,...(mode==='body'?{body:'PUBLIC_BODY'}:{})}),/selection changed/);
  assert.equal(sent.length,0);
 }
});

test('deployment read rechecks original selection after response decoding',async()=>{
 const {sdk}=fixture();sdk.fetch=async()=>({ok:true,status:200,headers:new Headers(),async json(){sdk.endpoint='https://other.public.invalid/api/v1';return {requestId:id,state:'unknown'};}});
 await assert.rejects(sdk.getIDEDeploymentStatus(id),/selection changed/);
});

for(const responseMode of ['json','text','bytes','response'])test(`ordinary 204 ${responseMode} response behavior is retained`,async()=>{
 const sdk=new YNXCloudClient({endpoint,product:'cloud',getAccessToken:async()=>'PUBLIC_NOT_AUTHORITY',fetch:async()=>new Response(null,{status:204})});
 const result=await sdk.request('/objects',{response:responseMode});
 if(responseMode==='json')assert.equal(result,null);
 else if(responseMode==='text')assert.equal(result,'');
 else if(responseMode==='bytes')assert.deepEqual(result,new Uint8Array());
 else assert.equal(result.status,204);
});
