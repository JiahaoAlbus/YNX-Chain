import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
const html=await readFile(new URL('../web/index.html',import.meta.url),'utf8');
const quota=source.match(/^async function loadQuota\(.*$/m);
assert.ok(quota,'original loadQuota exists');

function harness(api){
 const elements=new Map(),state={token:'PUBLIC',account:'PUBLIC'},context={token:'PUBLIC',account:'PUBLIC'};
 const $=key=>{if(!elements.has(key))elements.set(key,{textContent:'',value:0});return elements.get(key)};
 const load=Function('api','$','bytes','workspaceContext','workspaceCurrent',`return (${quota[0]})`)(api,$,n=>`${n} B`,()=>context,()=>true);
 return {load,elements,state};
}

test('quota displays product usage and shared limit separately',async()=>{
 assert.match(html,/Cloud usage/i);assert.match(html,/account limit shared across products/i);
 assert.doesNotMatch(html,/<progress[^>]*id="quota-bar"/i);
 const h=harness(async()=>({usedBytes:5,limitBytes:10}));await h.load();
 assert.equal(h.elements.get('#quota-used').textContent,'5 B');
 assert.equal(h.elements.get('#quota-limit').textContent,'10 B');
 assert.doesNotMatch(h.elements.get('#quota-status').textContent,/5 B.*(remaining|available)/i);
});

test('unknown clears a previous definite quota and preserves outcome',async()=>{
 let phase=0;const h=harness(async()=>{if(!phase++)return {usedBytes:5,limitBytes:10};const e=Error('PUBLIC unknown');e.status=503;e.body={outcome:'UNKNOWN'};throw e});
 await h.load();await assert.rejects(h.load(),/PUBLIC unknown/);
 assert.equal(h.elements.get('#quota-used').textContent,'—');
 assert.equal(h.elements.get('#quota-limit').textContent,'—');
 assert.match(h.elements.get('#quota-status').textContent,/UNKNOWN/);
});

test('denied or malformed quota is never rendered as usage',async()=>{
 for(const answer of [{usedBytes:'5',limitBytes:10},{usedBytes:5,limitBytes:0},{usedBytes:5,limitBytes:10,outcome:'UNKNOWN'}]){
  const h=harness(async()=>answer);await assert.rejects(h.load(),/Quota unavailable/);
  assert.equal(h.elements.get('#quota-used').textContent,'—');
  assert.equal(h.elements.get('#quota-limit').textContent,'—');
  assert.equal(h.elements.get('#quota-status').textContent,'Quota unavailable.');
 }
 const denied=Error('PUBLIC denied');denied.status=403;
 const h=harness(async()=>{throw denied});await assert.rejects(h.load(),/PUBLIC denied/);
 assert.equal(h.elements.get('#quota-used').textContent,'—');
 assert.equal(h.elements.get('#quota-status').textContent,'Quota unavailable.');
});
