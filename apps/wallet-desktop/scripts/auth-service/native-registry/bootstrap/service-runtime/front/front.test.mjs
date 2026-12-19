// Isolated DATA tests. No credentials, reviews, enrollment, TLS listener or
// successful authentication. The real entry must refuse this uninstalled copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {join,resolve} from 'node:path';
import {readFileSync} from 'node:fs';
import {setImmediate as tick,setTimeout as wait} from 'node:timers/promises';
import {h,stamp} from '../pins.mjs';
const root=resolve(process.argv[2]),stage=join(root,'release');
assert.deepEqual(stamp(stage),JSON.parse(readFileSync(join(root,'UNINSTALLED.json'))).release);
const {handlesCurrent,acquireCurrentIngress}=await import(join(stage,'ingress.mjs'));
const {bindCurrentRoutesDATA,bindFirstFinalDATA}=await import(join(stage,'src/select.mjs'));
const {canonicalJSON}=await import(join(stage,'src/canonical.js'));
const {relay}=await import(join(stage,'transport.mjs'));
const path='/v1/auth-identity/source-current',at=Date.now();
const f=h('test.final.public'),d=h('test.device.public'),spki=h('not.a.certificate');
const url=digest=>path+'?profile='+digest+'&nonce='+Buffer.alloc(32,123).toString('base64url');
const common={endpoint:'https://wallet-auth.ynxweb4.com'+path,registryDigest:'3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68',
  spki,finalDigest:f,issuedAtMs:at-5000,expiresAtMs:at+60000};
const dual=canonicalJSON({...common,version:'YNX-WALLET-DEVICE-ROUTES/v1',deviceDigest:d});
const first=canonicalJSON({...common,version:'YNX-WALLET-FINAL-FIRST/v1'});
test('independent runtime refuses uninstalled authority and protects normalized aliases',()=>{
  assert.throws(()=>acquireCurrentIngress(),{code:'INGRESS_INSTALLATION_REQUIRED'});
  for(const s of [url(f),path+'bad',path+'/','/v1/auth-identity/%73ource-current','/abc/..'+path,'https://wallet-auth.ynxweb4.com'+path])
    assert.equal(handlesCurrent(s),true);
  for(const s of ['/v2/product-sessions/status','/health','/v1/developer/original-http-principal'])assert.equal(handlesCurrent(s),false);
});
test('original selectors keep first and dual separate and never infer registration',()=>{
  const firstOnly=bindFirstFinalDATA(first,h(first),spki);
  assert.equal(firstOnly.select('GET',url(f)),'final');
  assert.throws(()=>firstOnly.select('GET',url(d)),{code:'DEVICE_ROUTE_UNKNOWN'});
  assert.throws(()=>bindCurrentRoutesDATA(dual,h(first),spki));
  assert.throws(()=>bindCurrentRoutesDATA(dual,h(dual),h('different')));
  const both=bindCurrentRoutesDATA(dual,h(dual),spki);
  for(const s of [url(h('other')),url(f)+'&x=1',url(f).slice(0,-1)+'B'])assert.throws(()=>both.select('GET',s));
  assert.throws(()=>both.select('POST',url(f)));
  both.retire();
  assert.throws(()=>both.select('GET',url(d)),{code:'DEVICE_ROUTE_EXPIRED'});
});
async function listen(port,callback){
  const server=http.createServer(callback);
  server.listen({port,host:'127.0.0.1',exclusive:true});
  await once(server,'listening');
  return server;
}
async function close(server){
  if(!server)return;
  await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
}
test('two fixed local DATA backends, byte invariance and physical drain',{timeout:9000},async t=>{
  let final,device,front,mode='ok',released=0,closed=0,signal,chosen;
  const observed=[],jobs=new Set(),payload=Buffer.from(' { "PUBLIC": "测试", "value" : 17 }\n');
  const handler=role=>(req,res)=>{
    observed.push({role,path:req.url,headers:req.headers});
    req.socket.once('close',()=>{closed++;});
    const status=mode==='backend-error'?503:mode==='redirect'?302:200;
    if(mode==='hold'){signal.resolve();return;}
    const headers={'content-type':'application/json','cache-control':'no-store'};
    if(mode==='redirect')headers.location='/other';
    if(mode==='cache')headers['cache-control']='max-age=1';
    if(mode==='malformed')headers['content-type']='text/plain';
    res.writeHead(status,headers);
    if(mode==='oversize')return res.end(Buffer.alloc(393217));
    if(mode==='withdraw')chosen.retire();
    res.write(payload.subarray(0,16));
    if(mode==='truncate')return setImmediate(()=>res.destroy());
    res.end(payload.subarray(16));
  };
  t.after(async()=>{for(const s of [front,final,device])await close(s);});
  // If either role is occupied, fail before any request. Never touch another host.
  final=await listen(6439,handler('final'));
  device=await listen(6440,handler('device'));
  front=await listen(0,(req,res)=>{
    const check=()=>chosen.select(req.method,req.url);
    relay(jobs,req,res,{release(){released++;}},check(),check);
  });
  function query(digest){
    chosen=bindCurrentRoutesDATA(dual,h(dual),spki);
    const stream=http.get({hostname:'127.0.0.1',port:front.address().port,path:url(digest),agent:false,
      headers:{'x-forwarded-for':'192.0.2.1','x-demo':'unused'}});
    const result=once(stream,'response').then(async([response])=>{
      const data=[];for await (const chunk of response)data.push(chunk);
      return {status:response.statusCode,body:Buffer.concat(data),h:response.headers};
    });
    return {stream,result};
  }
  async function drained(){
    for(let i=0;i<100&&(jobs.size||closed<observed.length);i++)await wait(5);
    assert.equal(jobs.size,0);assert.equal(released,observed.length);assert.equal(closed,observed.length);
  }
  for(const [digest,role] of [[f,'final'],[d,'device']]){
    const {status,body,h}=await query(digest).result;
    assert.equal(status,200);assert.deepEqual(body,payload);assert.equal(h['cache-control'],'no-store');
    const rec=observed.at(-1);
    assert.equal(rec.role,role);assert.equal(rec.path,url(digest));
    assert.equal(rec.headers['x-forwarded-for'],'127.0.0.1');assert.equal(rec.headers['x-demo'],undefined);
    await drained();
  }
  for(const [branch,code] of Object.entries({'backend-error':503,redirect:502,cache:502,malformed:502,oversize:502,truncate:502,withdraw:503})){
    mode=branch;
    const count=observed.length;
    const {status,body,h}=await query(d).result;
    assert.equal(status,code,branch);assert.equal(h.location,undefined);
    assert.equal(body.toString(),'{"error":"AUTH_IDENTITY_SOURCE_CURRENT_UNAVAILABLE"}');
    await drained();
    assert.equal(observed.length,count+1);assert.equal(observed.at(-1).role,'device');
  }
  mode='hold';
  for(const branch of ['abort','retire','timeout']){
    signal=Promise.withResolvers();
    const count=observed.length,{stream,result}=query(f);
    await signal.promise;
    assert.equal(jobs.size,1);
    if(branch==='abort'){
      const rejected=assert.rejects(result);
      stream.destroy();await rejected;
    }else{
      if(branch==='retire')for(const job of jobs)job.abort();
      assert.equal((await result).status,branch==='retire'?503:504);
    }
    await tick();await drained();
    assert.equal(observed.length,count+1);
  }
});
test('public certificate review rejects system public CA as a server leaf and rejects absent material',async t=>{
  const {rootCertificates}=await import('node:tls');
  const {X509Certificate}=await import('node:crypto');
  const {writeFileSync,mkdtempSync}=await import('node:fs');
  const {inspect}=await import('./inspect.mjs');
  const {verifyLeaf}=await import(join(stage,'leaf.mjs'));
  const cert=new X509Certificate(rootCertificates[0]);
  assert.equal(cert.ca,true);
  const key=h(cert.publicKey.export({format:'der',type:'spki'}));
  assert.equal(verifyLeaf(cert.raw,key),false);
  assert.equal(verifyLeaf(Buffer.alloc(8),key),false);
  const dir=mkdtempSync(join(root,'../untrusted-controls-'));
  const file=join(dir,'not-a-leaf.der'),routes=join(dir,'untrusted-routes.txt');
  const spec=canonicalJSON({...common,version:'YNX-WALLET-DEVICE-ROUTES/v1',deviceDigest:d,spki:key});
  writeFileSync(file,cert.raw,{flag:'wx',mode:0o600});
  writeFileSync(routes,spec,{flag:'wx',mode:0o600});
  const pin=stamp(stage).sha256;
  await assert.rejects(inspect(root,key,routes,h(spec),file,key),{code:'INGRESS_RELEASE'});
  await assert.rejects(inspect(root,pin,routes,h(spec),file,key),{code:'INGRESS_CERTIFICATE'});
});
test('deployed owner callback reserves current during refusal without taking other paths',async t=>{
  const {bindCurrentHandler}=await import(join(stage,'ingress.mjs'));
  const hits=[];
  const binding=bindCurrentHandler((req,res)=>{hits.push(req.url);res.end('OTHER');});
  assert.equal(binding.startupFailure,'INGRESS_INSTALLATION_REQUIRED');
  const server=await listen(0,binding.request);
  t.after(async()=>{await close(server);await binding.withdraw();});
  for(const path of [url(f),url(d),'/v1/auth-identity/%73ource-current','/health']){
    const stream=http.get({hostname:'127.0.0.1',port:server.address().port,path,agent:false});
    const [res]=await once(stream,'response');
    const chunks=[];
    for await(const b of res)chunks.push(b);
    assert.equal(res.statusCode,path==='/health'?200:503);
    assert.equal(Buffer.concat(chunks).toString(),path==='/health'?'OTHER':'{"error":"AUTH_IDENTITY_SOURCE_CURRENT_UNAVAILABLE"}');
  }
  assert.deepEqual(hits,['/health']);
});
