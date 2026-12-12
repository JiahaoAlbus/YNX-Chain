import test from 'node:test';
import assert from 'node:assert/strict';
import {CloudObjectClient,CloudHTTPError,CloudUnknownOutcome} from './object-client.mjs';

test('a denied original lookup after accepted upload remains UNKNOWN',async()=>{
 const previous=globalThis.fetch;let posts=0,lookups=0;
 globalThis.fetch=async (url,init)=>{
  if(init.method==='POST'){posts++;return Response.json({id:'PUBLIC_OBJECT'},{status:201});}
  lookups++;return Response.json({error:'session expired'},{status:401});
 };
 try{
  const client=new CloudObjectClient('https://cloud.example.test/api/v1','PUBLIC_TOKEN');
  await assert.rejects(client.create('PUBLIC_request_12345',{name:'PUBLIC',bytes:new Uint8Array([1])}),error=>error instanceof CloudUnknownOutcome&&error.requestID==='PUBLIC_request_12345');
  assert.equal(posts,1);assert.equal(lookups,1);
 }finally{globalThis.fetch=previous;}
});

test('a rejected upload before acceptance retains the server error',async()=>{
 const previous=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;return Response.json({error:'denied'},{status:403});};
 try{
  const client=new CloudObjectClient('https://cloud.example.test/api/v1','PUBLIC_TOKEN');
  await assert.rejects(client.create('PUBLIC_request_12345',{name:'PUBLIC',bytes:new Uint8Array([1])}),error=>error instanceof CloudHTTPError&&error.status===403);
  assert.equal(calls,1);
 }finally{globalThis.fetch=previous;}
});
