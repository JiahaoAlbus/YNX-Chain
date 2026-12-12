import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('failed lookup of an entered object keeps its original request UNKNOWN',async()=>{
 const source=await readFile(new URL('./cloud.mjs',import.meta.url),'utf8');
 const match=source.match(/async function lookupEnteredObject\(requestID, client\) \{[\s\S]*?\n\}/);
 assert.ok(match);
 const lookup=Function(`return (${match[0]})`)();
 for(const status of [401,404,503]){
  const cause=Object.assign(Error('PUBLIC unavailable'),{status});
  await assert.rejects(lookup('PUBLIC_request_12345',{lookupOriginal:async()=>{throw cause;}}),error=>error.outcome==='UNKNOWN'&&error.requestID==='PUBLIC_request_12345'&&error.cause===cause&&error.status===status);
 }
});
