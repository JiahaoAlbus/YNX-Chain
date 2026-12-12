import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// PUBLIC local lifetime control only; these modules are not an Auth issuer.
if (typeof vm.SourceTextModule !== 'function') {
  test('original file wait retirement control runs in an isolated module context', () => {
    const child=spawnSync(process.execPath,['--experimental-vm-modules','--test',fileURLToPath(import.meta.url)],{encoding:'utf8',timeout:30000});
    assert.equal(child.status,0,child.stderr||child.stdout||String(child.error));
  });
} else test('retiring the original file wait during proof cannot enter transport', async () => {
  const source=await readFile(new URL('./file-session-v2-client.mjs',import.meta.url),'utf8');
  let release, entered, sends=0;
  const started=new Promise(resolve=>{entered=resolve;});
  const pending=new Promise(resolve=>{release=resolve;});
  const status=Object.freeze({status:'PUBLIC_CONNECTED_FIXTURE'});
  const original={client:{get current(){return status;},beginExplicit(){},handleReturn(){},restore(){},retryDetected(){},disconnect(){},setNetworkAvailable(){}},
    async createIntrospectionProof(){entered();await pending;return {proofHeader:'PUBLIC_NOT_AUTHORITY'};},close(){}};
  const sdk=new vm.SyntheticModule(['ProductSessionGatewayFetchAdapter','productPlatformBinding'],function(){
    this.setExport('ProductSessionGatewayFetchAdapter',class {});
    this.setExport('productPlatformBinding',()=>({origin:'https://web4.ynxweb4.com'}));
  });
  const browser=new vm.SyntheticModule(['createBrowserProductSessionClient'],function(){this.setExport('createBrowserProductSessionClient',async()=>original);});
  const mod=new vm.SourceTextModule(source,{identifier:new URL('./file-session-v2-client.mjs',import.meta.url).href});
  await mod.link(specifier=>specifier.endsWith('/product-session-browser')?browser:sdk);await mod.evaluate();
  const environment={isSecureContext:true,location:{origin:'https://web4.ynxweb4.com'},
    async fetch(){sends++;return new Response('PUBLIC');}};
  const owner=await mod.namespace.openOriginalCloudFileSessionV2({registry:{},authorityEndpoint:'https://auth.example.test',cloudEndpoint:'https://web4.ynxweb4.com/api/v1',environment});
  const request=owner.request('/session');const rejected=assert.rejects(request,/Original Cloud file wait canceled/);
  await started;owner.setNetworkAvailable(false);release();await rejected;
  assert.equal(sends,0);owner.close();
});

if (typeof vm.SourceTextModule === 'function') test('registered original object state routes use the existing files.write scope', async () => {
  const source=await readFile(new URL('./file-session-v2-client.mjs',import.meta.url),'utf8');
  const selections=[],requests=[],status=Object.freeze({status:'PUBLIC_CONNECTED_FIXTURE'});
  const original={client:{get current(){return status;}},async createIntrospectionProof(scopes){selections.push(scopes);return {proofHeader:'PUBLIC_NOT_AUTHORITY'};},close(){}};
  const sdk=new vm.SyntheticModule(['ProductSessionGatewayFetchAdapter','productPlatformBinding'],function(){
    this.setExport('ProductSessionGatewayFetchAdapter',class {});this.setExport('productPlatformBinding',()=>({origin:'https://web4.ynxweb4.com'}));
  });
  const browser=new vm.SyntheticModule(['createBrowserProductSessionClient'],function(){this.setExport('createBrowserProductSessionClient',async()=>original);});
  const mod=new vm.SourceTextModule(source,{identifier:new URL('./file-session-v2-client.mjs',import.meta.url).href});
  await mod.link(specifier=>specifier.endsWith('/product-session-browser')?browser:sdk);await mod.evaluate();
  const environment={isSecureContext:true,location:{origin:'https://web4.ynxweb4.com'},async fetch(url,options){requests.push([new URL(url).pathname,options.method]);return new Response(null,{status:204});}};
  const owner=await mod.namespace.openOriginalCloudFileSessionV2({registry:{},authorityEndpoint:'https://auth.example.test',cloudEndpoint:'https://web4.ynxweb4.com/api/v1',environment});
  for(const action of ['star','trash','restore'])await owner.request(`/objects/PUBLIC_file/${action}`,{method:'POST',body:'{}'});
  assert.deepEqual(selections,[['files.write'],['files.write'],['files.write']]);
  assert.equal(requests.length,3);
  await assert.rejects(owner.request('/objects/PUBLIC_file/links',{method:'POST',body:'{}'}),/not registered/);
  assert.equal(requests.length,3);owner.close();
});

if (typeof vm.SourceTextModule === 'function') test('retired in-flight transport cannot return a late response', async () => {
  const source=await readFile(new URL('./file-session-v2-client.mjs',import.meta.url),'utf8');
  let release,entered,cancelled=0;
  const started=new Promise(resolve=>{entered=resolve;}),waiting=new Promise(resolve=>{release=resolve;});
  const status=Object.freeze({status:'PUBLIC_CONNECTED_FIXTURE'});
  const original={client:{get current(){return status;},setNetworkAvailable(){}},async createIntrospectionProof(){return {proofHeader:'PUBLIC_NOT_AUTHORITY'};},close(){}};
  const sdk=new vm.SyntheticModule(['ProductSessionGatewayFetchAdapter','productPlatformBinding'],function(){this.setExport('ProductSessionGatewayFetchAdapter',class {});this.setExport('productPlatformBinding',()=>({origin:'https://web4.ynxweb4.com'}));});
  const browser=new vm.SyntheticModule(['createBrowserProductSessionClient'],function(){this.setExport('createBrowserProductSessionClient',async()=>original);});
  const mod=new vm.SourceTextModule(source,{identifier:new URL('./file-session-v2-client.mjs',import.meta.url).href});await mod.link(specifier=>specifier.endsWith('/product-session-browser')?browser:sdk);await mod.evaluate();
  const environment={isSecureContext:true,location:{origin:'https://web4.ynxweb4.com'},async fetch(){entered();await waiting;return new Response(new ReadableStream({cancel(){cancelled++;}}));}};
  const owner=await mod.namespace.openOriginalCloudFileSessionV2({registry:{},authorityEndpoint:'https://auth.example.test',cloudEndpoint:'https://web4.ynxweb4.com/api/v1',environment});
  const request=owner.request('/session'),rejected=assert.rejects(request,/Original Cloud file wait canceled/);
  await started;owner.setNetworkAvailable(false);release();await rejected;
  assert.equal(cancelled,1);owner.close();
});

if (typeof vm.SourceTextModule === 'function') test('retirement cancels a pending response reader even if transport ignores abort', async () => {
  const source=await readFile(new URL('./file-session-v2-client.mjs',import.meta.url),'utf8');
  let canceled=0, started;
  const reading=new Promise(resolve=>{started=resolve;});
  const status=Object.freeze({status:'PUBLIC_CONNECTED_FIXTURE'});
  const original={client:{get current(){return status;},setNetworkAvailable(){}},async createIntrospectionProof(){return {proofHeader:'PUBLIC_NOT_AUTHORITY'};},close(){}};
  const sdk=new vm.SyntheticModule(['ProductSessionGatewayFetchAdapter','productPlatformBinding'],function(){this.setExport('ProductSessionGatewayFetchAdapter',class {});this.setExport('productPlatformBinding',()=>({origin:'https://web4.ynxweb4.com'}));});
  const browser=new vm.SyntheticModule(['createBrowserProductSessionClient'],function(){this.setExport('createBrowserProductSessionClient',async()=>original);});
  const mod=new vm.SourceTextModule(source,{identifier:new URL('./file-session-v2-client.mjs',import.meta.url).href});await mod.link(specifier=>specifier.endsWith('/product-session-browser')?browser:sdk);await mod.evaluate();
  const environment={isSecureContext:true,location:{origin:'https://web4.ynxweb4.com'},async fetch(){return new Response(new ReadableStream({pull(){started();},cancel(){canceled++;}}));}};
  const owner=await mod.namespace.openOriginalCloudFileSessionV2({registry:{},authorityEndpoint:'https://auth.example.test',cloudEndpoint:'https://web4.ynxweb4.com/api/v1',environment});
  const response=await owner.request('/session'),read=response.body.getReader().read();
  const rejected=assert.rejects(read,/Original Cloud file wait canceled/);
  await reading;owner.setNetworkAvailable(false);await rejected;
  assert.equal(canceled,1);owner.close();
});
