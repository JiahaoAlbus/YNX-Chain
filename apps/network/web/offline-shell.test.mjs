import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createHash, webcrypto} from 'node:crypto';
const directory=new URL('./',import.meta.url),origin='http://127.0.0.1:54321';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixtureVersion(files){
 const records=Object.keys(files).sort().map(path=>({path,bytes:files[path].length,sha256:sha(files[path])}));
 const manifest={version:sha(JSON.stringify(records)),assets:records.filter(f=>f.path!=='sw.js').map(f=>({...f,path:f.path==='index.html'?'/':'/'+f.path}))};
 return {source:files['sw.js'].toString().replace('null /* YNX_EMBEDDED_BUNDLE */',JSON.stringify(manifest)),files};
}
let versions;
if(process.env.YNX_NETWORK_OFFLINE_FIXTURE){
 const raw=JSON.parse(fs.readFileSync(process.env.YNX_NETWORK_OFFLINE_FIXTURE,'utf8'));
 versions=raw.versions.map(v=>({source:v.source,files:Object.fromEntries(Object.entries(v.files).map(([k,b64])=>[k,Buffer.from(b64,'base64')]))}));
}else{
 // Standalone JS protocol controls. The original Go CI also supplies the REAL
 // generated Assets/HTTP bytes to this same lifecycle test; this is not a browser.
 const names=['index.html','app.js','style.css','manifest.webmanifest','sw.js','icon.svg','i18n.js','overview.js','governance.js','shell.js','native-bridge.js','brand.png','app-icon.png',...fs.readdirSync(new URL('icons/',directory)).filter(n=>n.endsWith('.svg')||['LICENSE.txt','SOURCE.json'].includes(n)).map(n=>'icons/'+n)];
 const files=Object.fromEntries(names.map(n=>[n,fs.readFileSync(new URL(n,directory))]));
 versions=[fixtureVersion(files),fixtureVersion({...files,'app.js':Buffer.concat([files['app.js'],Buffer.from('\n// PUBLIC controlled second bundle\n')])})];
}
const [v1,v2]=versions;
const html=v1.files['index.html'].toString(),scripts=[...html.matchAll(/<script\s+defer\s+src="([^"]+)"/g)].map(m=>m[1]);
function environment(){
 const stores=new Map();let network=v1,offline=false,puts=0,failPut=0,networkCalls=0;
 const key=request=>typeof request==='string'?new URL(request,origin).href:request.url;
 const caches={open:async name=>{if(!stores.has(name))stores.set(name,new Map());const map=stores.get(name);return {put:async(request,response)=>{if(failPut&&++puts===failPut)throw Error('PUBLIC cache write quota failure');map.set(key(request),response.clone());},match:async request=>map.get(key(request))?.clone()};},keys:async()=>[...stores.keys()],delete:async name=>stores.delete(name)};
 const fetch=async request=>{networkCalls++;assert.equal(request.cache,'no-store');assert.equal(request.redirect,'error');if(offline)throw Error('PUBLIC controlled offline route');const url=new URL(request.url);assert.equal(url.origin,origin);const bytes=network.files[url.pathname==='/'?'index.html':url.pathname.slice(1)];return new Response(bytes??'missing',{status:bytes?200:404});};
 const worker=version=>{const handlers=new Map();vm.runInNewContext(version.source,{URL,Request,Uint8Array,crypto:webcrypto,self:{location:{origin},addEventListener:(name,fn)=>handlers.set(name,fn),skipWaiting:()=>{throw Error('unexpected hot activation');},clients:{claim:()=>{throw Error('unexpected client claim');}}},caches,fetch});return {async event(name){let promise;handlers.get(name)({waitUntil:p=>promise=p});assert.ok(promise);await promise;},fetch(path,method='GET'){let response;handlers.get('fetch')({request:new Request(new URL(path,origin),{method}),respondWith:p=>response=p});return response;}};};
 return {stores,worker,setNetwork(v){network=v;},setOffline(v){offline=v;},failPutAt(n){failPut=n;puts=0;},get networkCalls(){return networkCalls;}};
}
async function body(promise){assert.ok(promise,'fixed shell request must be intercepted');return Buffer.from(await (await promise).arrayBuffer());}

test('cold offline shell resolves every script required by the actual HTML without caching helper APIs',async()=>{
 const env=environment(),worker=env.worker(v1);await worker.event('install');await worker.event('activate');env.setOffline(true);assert.ok(scripts.length>=6);assert.equal((await body(worker.fetch('/'))).toString(),html);
 for(const file of scripts)assert.deepEqual(await body(worker.fetch(file)),v1.files[file.slice(1)],file);
 for(const [method,url]of [['POST','/api/governance-proposals'],['GET','/api/status'],['GET','https://rpc.ynxweb4.com/status'],['GET','/app.js?version=caller'],['GET','/?private=pairing'],['GET','/not-a-shell-file']])assert.equal(worker.fetch(url,method),undefined,url);
 for(const entries of env.stores.values())assert.equal([...entries.keys()].some(k=>k.includes('/api/')||k.includes('?')),false);
});

test('new install manifest uses the requested default white launch surface',()=>{const manifest=JSON.parse(v1.files['manifest.webmanifest']);assert.equal(manifest.background_color,'#ffffff');assert.equal(manifest.theme_color,'#ffffff');assert.match(html,/name="theme-color" content="#ffffff"/);});

test('two actual worker bundles install separately and retain original UI until ordinary activation',async()=>{
 assert.notEqual(v1.source,v2.source);const env=environment(),old=env.worker(v1);await old.event('install');await old.event('activate');const oldCache=[...env.stores.keys()][0];
 env.stores.set('PUBLIC-unrelated-cache',new Map());env.setNetwork(v2);const next=env.worker(v2);await next.event('install');assert.ok(env.stores.has(oldCache));
 assert.deepEqual(await body(old.fetch('/app.js')),v1.files['app.js'],'live old worker must not mix newer network JS');
 await next.event('activate');assert.equal(env.stores.has(oldCache),false);assert.ok(env.stores.has('PUBLIC-unrelated-cache'));env.setOffline(true);assert.deepEqual(await body(next.fetch('/app.js')),v2.files['app.js']);
});

test('partial installation and changed-server bytes reject candidate without damaging active cache',async()=>{
 const env=environment(),old=env.worker(v1);await old.event('install');await old.event('activate');const oldName=[...env.stores.keys()][0];
 env.setNetwork({...v2,files:{...v2.files,'app.js':Buffer.from('PUBLIC mismatched runtime')}});await assert.rejects(env.worker(v2).event('install'),/version changed/);assert.deepEqual([...env.stores.keys()],[oldName]);
 env.setNetwork(v2);env.failPutAt(3);await assert.rejects(env.worker(v2).event('install'),/cache write quota/);assert.deepEqual([...env.stores.keys()],[oldName]);assert.deepEqual(await body(old.fetch('/app.js')),v1.files['app.js']);
});

test('current cache ownership forbids fallback to old/foreign cache or a newer network shell',async()=>{
 const env=environment();env.setNetwork(v2);const next=env.worker(v2);await next.event('install');await next.event('activate');const own=[...env.stores.keys()][0];
 env.stores.set('ynx-network-shell-PUBLIC-stale',new Map([[origin+'/app.js',new Response('PUBLIC stale runtime')]]));env.stores.get(own).delete(origin+'/app.js');const calls=env.networkCalls;
 await assert.rejects(next.fetch('/app.js'),/current embedded shell unavailable/);assert.equal(env.networkCalls,calls,'missing current entry must not network-refill a mixed version');
});
