// Run after npm ci --ignore-scripts --prefix internal/explorer.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const {test} = require('node:test'), {parseHTML} = require('linkedom');
const html = fs.readFileSync(path.join(__dirname,'web.go'),'utf8').match(/const indexHTML = `([\s\S]*?)`\s*$/)[1];
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const ok = data => ({ok:true,status:200,json:async()=>data});
const tx = {hash:'ORIGINAL',from:'bob',to:'alice',type:'transfer',amount:7,fee:0};
const summary = {network:{name:'test',chainId:'1'},wallet:{chainIdHex:'0x1'},rpcHeight:0,lastCheckedAt:'2026-01-01T00:00:00Z',ok:true,syncLagBlocks:0};
async function page() {
  const {window} = parseHTML(html), {document} = window, location = {pathname:'/'};
  Object.assign(window,{location,setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){}});
  Object.defineProperty(document.getElementById('txFilter'),'value',{value:'all',writable:true});
  const fetch = async url => {
    if (url === '/api/txs?limit=12') return ok({cursorVersion:1,transactions:[tx],nextCursor:'last'});
    if (url.startsWith('/api/txs?limit=25&cursor=')) return ok({cursorVersion:1,transactions:null});
    if (url.startsWith('/api/search?')) return ok({type:'account',path:'/api/accounts/alice'});
    if (url === '/api/accounts/alice') return ok({account:{address:'alice'},activity:{cursorVersion:1,transactions:[tx],nextCursor:'last',fundsFlow:{inboundYnxt:7,outboundYnxt:0}}});
    if (url.startsWith('/api/accounts/alice/activity?')) return ok({cursorVersion:1,transactions:null,fundsFlow:{inboundYnxt:0,outboundYnxt:0}});
    if (url === '/api/summary') return ok(summary);
    if (url.startsWith('/api/blocks/latest')) return ok({blocks:[]});
    if (url === '/api/accounts?limit=10') return ok({accounts:[]});
    return ok({});
  };
  const context={document,window,fetch,localStorage:{getItem:()=> 'en',setItem(){}},location,history:{pushState(){},replaceState(){}},navigator:{},URL,Intl,Date,console,requestAnimationFrame(){}};
  vm.createContext(context); vm.runInContext(script+'\n;globalThis.testAPI={search,load};',context);
  await context.testAPI.load();
  return {document,api:context.testAPI};
}
test('v1 null transaction tail ends paging and keeps earlier rows',async()=>{
  const {document}=await page();
  assert.match(document.getElementById('txsBody').textContent,/ORIGINAL/);
  const button=document.getElementById('olderTransactions'); assert.equal(button.hidden,false);
  await button.onclick();
  assert.match(document.getElementById('txsBody').textContent,/ORIGINAL/);
  assert.equal(button.hidden,true);
  assert.doesNotMatch(document.getElementById('toast').textContent,/unavailable/i);
});
test('v1 null account tail ends paging and preserves activity and flow',async()=>{
  const {document,api}=await page(); await api.search('alice',false);
  assert.match(document.getElementById('detailContent').textContent,/ORIGINAL/);
  const before=[...document.querySelectorAll('.flow-line strong')].map(el=>el.textContent);
  const button=document.querySelector('[data-activity-cursor]'); assert.ok(button);
  await document.getElementById('detailContent').onclick({target:button});
  assert.match(document.getElementById('detailContent').textContent,/ORIGINAL/);
  assert.equal(Boolean(document.querySelector('[data-activity-cursor]')),false);
  assert.deepEqual([...document.querySelectorAll('.flow-line strong')].map(el=>el.textContent),before);
  assert.doesNotMatch(document.getElementById('toast').textContent,/unavailable/i);
});
