import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {observeOriginalAccessReceipt} from '../web/access-original-observation.js';

const html=await readFile(new URL('../web/index.html',import.meta.url),'utf8');
const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');

test('Web cannot submit a new access grant without an original holder',()=>{
 assert.match(html,/<button[^>]*id="share-save"[^>]*disabled/i);
 assert.doesNotMatch(source,/\$\('#share-save'\)\.onclick\s*=\s*grant/);
 assert.match(html,/original access receipt/i);
 assert.match(html,/do not represent an editor grant or an expiry/i);
});

test('user-selected original receipt permits only same-operation authenticated GET observation',async()=>{
 let mode='committed',sessionCount=0;const calls=[];
 const selection={action:'access',objectId:'obj_PUBLIC',expectedRevision:'1',targetSHA256:'a'.repeat(64),allow:true};
 const server=createServer((req,res)=>{calls.push([req.method,req.url]);assert.equal(req.headers.authorization,'Bearer PUBLIC_TOKEN');res.setHeader('content-type','application/json');
  if(req.url==='/api/v1/session'){sessionCount++;res.setHeader('X-Cloud-Object-Protocols',mode==='no-protocol'?'':'access-once-v1');res.end(JSON.stringify({schemaVersion:1,account:mode==='account'&&sessionCount>1?'OTHER':'PUBLIC_ACCOUNT',product:'cloud',scopes:['permissions.manage'],issuedAt:'2025-01-01T00:00:00Z',expiresAt:'2099-01-01T00:00:00Z'}));return}
  if(req.url!=='/api/v1/object-operations/PUBLIC_original_request_001'){res.writeHead(404).end('{}');return}
  if(mode==='not-found'){res.writeHead(404).end('{}');return}
  if(mode==='unknown'){res.end(JSON.stringify({outcome:'UNKNOWN'}));return}
  res.end(JSON.stringify({outcome:'COMMITTED',objectId:'obj_PUBLIC',version:1,revision:'2',selection:mode==='wrong-selection'?{...selection,allow:false}:selection}));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();assert.ok(address&&typeof address!=='string');
 const endpoint=`http://127.0.0.1:${address.port}/api/v1`,context={endpoint,token:'PUBLIC_TOKEN',account:'PUBLIC_ACCOUNT',objectID:'obj_PUBLIC'};
 const receipt={schemaVersion:1,kind:'object-access-mutation',endpoint,account:'PUBLIC_ACCOUNT',product:'cloud',selection,resultVersion:1,requestID:'PUBLIC_original_request_001',state:'UNKNOWN'};
 try{
  assert.deepEqual(await observeOriginalAccessReceipt(receipt,context,()=>true),{outcome:'COMMITTED',currentAccess:'NOT_ASSERTED'});
  for(const value of ['unknown','not-found','wrong-selection']){mode=value;assert.deepEqual(await observeOriginalAccessReceipt(receipt,context,()=>true),{outcome:'UNKNOWN',currentAccess:'NOT_ASSERTED'},value)}
  mode='account';sessionCount=0;await assert.rejects(observeOriginalAccessReceipt(receipt,context,()=>true),/UNKNOWN/);
  mode='no-protocol';sessionCount=0;const before=calls.length;await assert.rejects(observeOriginalAccessReceipt(receipt,context,()=>true),/UNKNOWN/);assert.equal(calls.length,before+1);
  const wrong={...receipt,account:'OTHER'};const count=calls.length;await assert.rejects(observeOriginalAccessReceipt(wrong,context,()=>true),/receipt/i);assert.equal(calls.length,count);
  assert.ok(calls.every(([method])=>method==='GET'));assert.ok(calls.every(([,path])=>path==='/api/v1/session'||path==='/api/v1/object-operations/PUBLIC_original_request_001'));
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});

test('grant receipt observes the exact editor and expiry without creating access',async()=>{
 let mode='ok',sessionCount=0;const calls=[],selection={action:'grant-create',objectId:'obj_PUBLIC',expectedRevision:'',targetSHA256:'a'.repeat(64),role:'editor',expiresAt:'2099-01-01T00:00:00Z'},grantId='grant_0123456789abcdef01234567';
 const server=createServer((req,res)=>{calls.push([req.method,req.url]);res.setHeader('content-type','application/json');if(req.url==='/api/v1/session'){sessionCount++;res.setHeader('X-Cloud-Object-Protocols',mode==='old'?'access-once-v1':'grant-once-v1');res.end(JSON.stringify({schemaVersion:1,account:'PUBLIC_ACCOUNT',product:'cloud',scopes:mode==='no-manage'||mode==='lost-manage'&&sessionCount>1?['files.write']:['permissions.manage'],issuedAt:'2025-01-01T00:00:00Z',expiresAt:'2099-01-01T00:00:00Z'}));return}if(mode==='unknown'){res.end(JSON.stringify({outcome:'UNKNOWN'}));return}const {expiresAt,...noExpiry}=selection;res.end(JSON.stringify({outcome:'COMMITTED',objectId:'obj_PUBLIC',grantId:mode==='wrong-id'?'grant_ffffffffffffffffffffffff':grantId,selection:mode==='wrong-role'?{...selection,role:'viewer'}:mode==='wrong-expiry'?{...selection,expiresAt:'2098-01-01T00:00:00Z'}:mode==='no-expiry'?noExpiry:selection}));});
 server.listen(0,'127.0.0.1');await once(server,'listening');const endpoint=`http://127.0.0.1:${server.address().port}/api/v1`,context={endpoint,token:'PUBLIC',account:'PUBLIC_ACCOUNT',objectID:'obj_PUBLIC'},receipt={schemaVersion:1,kind:'object-grant-mutation',endpoint,account:'PUBLIC_ACCOUNT',product:'cloud',selection,requestID:'PUBLIC_grant_original_001',state:'COMMITTED',grantId};
 try{assert.deepEqual(await observeOriginalAccessReceipt(receipt,context,()=>true),{outcome:'COMMITTED',currentAccess:'NOT_ASSERTED',grant:{grantId,role:'editor',expiresAt:'2099-01-01T00:00:00Z',targetSHA256:'a'.repeat(64)}});for(const value of ['unknown','wrong-id','wrong-role','wrong-expiry']){mode=value;assert.deepEqual(await observeOriginalAccessReceipt(receipt,context,()=>true),{outcome:'UNKNOWN',currentAccess:'NOT_ASSERTED'})}mode='no-expiry';const {expiresAt,...noExpiry}=selection;assert.deepEqual(await observeOriginalAccessReceipt({...receipt,selection:noExpiry},context,()=>true),{outcome:'COMMITTED',currentAccess:'NOT_ASSERTED',grant:{grantId,role:'editor',expiresAt:null,targetSHA256:'a'.repeat(64)}});for(const value of ['old','no-manage','lost-manage']){mode=value;sessionCount=0;await assert.rejects(observeOriginalAccessReceipt(receipt,context,()=>true),/UNKNOWN/)}assert.ok(calls.every(([method])=>method==='GET'));}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});

test('grant history is labelled historical and does not imply current permission',async()=>{
 const line=source.match(/^async function checkOriginalAccessReceipt\(\).*$/m)?.[0];assert.ok(line);
 const file={size:2,text:async()=>'{ }'},owner={id:'obj_PUBLIC'},state={current:owner},context={token:'PUBLIC',account:'PUBLIC_ACCOUNT'},dialog={open:true},result={textContent:''},input={files:[file]};
 const $=key=>({'#share-dialog':dialog,'#access-original-receipt':input,'#access-original-result':result})[key];
 const observe=async()=>({outcome:'COMMITTED',currentAccess:'NOT_ASSERTED',grant:{grantId:'grant_0123456789abcdef01234567',role:'editor',expiresAt:'2099-01-01T00:00:00Z',targetSHA256:'a'.repeat(64)}});
 const make=Function('state','workspaceContext','workspaceCurrent','$','URL','location','apiBase','observeOriginalAccessReceipt',`let shareLoadGeneration=1,accessObservationGeneration=0;return (${line})`);
 await make(state,()=>context,()=>true,$,URL,{origin:'https://public.invalid'},'/api/v1',observe)();
 assert.match(result.textContent,/historical/i);assert.match(result.textContent,/editor/);assert.match(result.textContent,/2099-01-01T00:00:00Z/);assert.match(result.textContent,/Current access is not asserted/);
});

test('selection change while opening a receipt sends no observation request',async()=>{
 const line=source.match(/^async function checkOriginalAccessReceipt\(\).*$/m)?.[0];assert.ok(line);
 let release,entered,observations=0;const started=new Promise(resolve=>{entered=resolve}),pending=new Promise(resolve=>{release=resolve});
 const file={size:5,text:async()=>{entered();await pending;return '{}'}},owner={id:'obj_PUBLIC'},state={current:owner},context={token:'PUBLIC_TOKEN',account:'PUBLIC_ACCOUNT'},dialog={open:true},result={textContent:''},input={files:[file]};
 const $=key=>({'#share-dialog':dialog,'#access-original-receipt':input,'#access-original-result':result})[key];
 const make=Function('state','workspaceContext','workspaceCurrent','$','URL','location','apiBase','observeOriginalAccessReceipt',`let shareLoadGeneration=1,accessObservationGeneration=0;return (${line})`);
 const run=make(state,()=>context,()=>true,$,URL,{origin:'https://public.invalid'},'/api/v1',async()=>{observations++;return {outcome:'COMMITTED'}});
 const task=run();await started;state.current={id:'obj_OTHER'};release();await task;assert.equal(observations,0);assert.doesNotMatch(result.textContent,/COMMITTED/);
});

test('a late earlier observation cannot replace the newer UNKNOWN',async()=>{
 const line=source.match(/^async function checkOriginalAccessReceipt\(\).*$/m)?.[0];assert.ok(line);
 let firstResolve,secondResolve,firstEntered,secondEntered,calls=0;
 const firstReady=new Promise(resolve=>{firstEntered=resolve}),secondReady=new Promise(resolve=>{secondEntered=resolve}),first=new Promise(resolve=>{firstResolve=resolve}),second=new Promise(resolve=>{secondResolve=resolve});
 const file={size:2,text:async()=>'{ }'},owner={id:'obj_PUBLIC'},state={current:owner},context={token:'PUBLIC',account:'PUBLIC_ACCOUNT'},dialog={open:true},result={textContent:''},input={files:[file]};
 const $=key=>({'#share-dialog':dialog,'#access-original-receipt':input,'#access-original-result':result})[key];
 const observe=async()=>{if(++calls===1){firstEntered();return first}secondEntered();return second};
 const make=Function('state','workspaceContext','workspaceCurrent','$','URL','location','apiBase','observeOriginalAccessReceipt',`let shareLoadGeneration=1,accessObservationGeneration=0;return (${line})`);
 const run=make(state,()=>context,()=>true,$,URL,{origin:'https://public.invalid'},'/api/v1',observe);
 const a=run();await firstReady;const b=run();await secondReady;secondResolve({outcome:'UNKNOWN'});await b;firstResolve({outcome:'COMMITTED'});await a;
 assert.match(result.textContent,/UNKNOWN/);assert.doesNotMatch(result.textContent,/COMMITTED/);
});
