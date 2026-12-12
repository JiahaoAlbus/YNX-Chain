import test from 'node:test';
import assert from 'node:assert/strict';
import {CloudObjectClient,bindBytes} from './object-client.mjs';

test('download rejects mismatched metadata and ambiguous history before fetching content',async()=>{
 const previous=globalThis.fetch,bytes=Buffer.from('PUBLIC'),binding=bindBytes(bytes);let mode='wrong-id',content=0;
 globalThis.fetch=async url=>{
  if(url.endsWith('/versions'))return Response.json([{objectId:'PUBLIC_object',number:1,binding},{objectId:'PUBLIC_object',number:1,binding}]);
  if(url.includes('/content?')){content++;return new Response(bytes,{headers:{'x-object-bytes':binding.bytes,'x-content-sha3-512':binding.sha3_512,'x-content-sha512':binding.sha512,'x-object-version':mode==='wrong-id'?'2':'1'}});}
  return Response.json({id:mode==='wrong-id'?'OTHER':'PUBLIC_object',kind:'file',version:2,binding});
 };
 try{
  const client=new CloudObjectClient('https://cloud.example.test/api/v1','PUBLIC_TOKEN');
  await assert.rejects(client.download('PUBLIC_object'),/metadata differs/);
  mode='ambiguous';await assert.rejects(client.download('PUBLIC_object',1),/Unique original historical version required/);
  assert.equal(content,0);
 }finally{globalThis.fetch=previous;}
});
