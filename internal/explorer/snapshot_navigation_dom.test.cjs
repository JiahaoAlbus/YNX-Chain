// Run after npm ci --ignore-scripts --prefix internal/explorer.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {parseHTML} = require('linkedom');
const source = fs.readFileSync(path.join(__dirname, 'web.go'), 'utf8');
const html = source.match(/const indexHTML = `([\s\S]*?)`\s*$/)[1];
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const tick = () => new Promise(resolve => setImmediate(resolve));
const ok = data => ({ok:true, json:async()=>data});
const failure = {ok:false, json:async()=>({code:'unavailable'})};
const account = name => ({account:{address:name,balance:0,staked:0},addressFormats:{ynxAddress:name},activity:{transactions:[{hash:name+'-transaction',type:'transfer',amount:1}],fundsFlow:{inboundYnxt:1,outboundYnxt:0}}});
function deferred(){let resolve;const promise = new Promise(r=>{resolve=r;});return {promise,resolve};}
async function page(){
  const {window}=parseHTML(html), {document}=window;
  const location={pathname:'/',search:'',hash:''};
  const requests=[];
  const responses=new Map();
  const historyCalls=[];
  const replacements=[];
  const clipboard=[];
  const fetch=async url=>{
    requests.push(url);
    if (responses.has(url)) return await responses.get(url);
    return failure;
  };
  Object.assign(window,{setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){},location});
  const context={window,document,location,fetch,history:{pushState(...args){historyCalls.push(args);},replaceState(...args){replacements.push(args);const target=new URL(args[2],'http://example.test');Object.assign(location,{pathname:target.pathname,search:target.search,hash:target.hash});}},navigator:{clipboard:{writeText:async value=>{clipboard.push(value);}}},localStorage:{getItem:()=> 'en',setItem(){}},URL,Intl,Date,console,requestAnimationFrame(){}};
  vm.createContext(context);
  vm.runInContext(script+'\n;globalThis.testAPI={search,closeDrawer,openDeepLink};',context);
  await tick();
  return {document,location,requests,responses,historyCalls,replacements,clipboard,api:context.testAPI};
}
function setAccount(view,name){view.responses.set('/api/search?q='+name,ok({type:'account',path:'/api/accounts/'+name,deepLink:'/address/'+name}));view.responses.set('/api/accounts/'+name,ok(account(name)));}

test('late older search cannot replace a newer account or alter history',async()=>{
  const v=await page(), slow=deferred();
  v.responses.set('/api/search?q=alice',slow.promise);
  const old=v.api.search('alice');
  setAccount(v,'bob');await v.api.search('bob');
  v.responses.set('/api/accounts/alice',ok(account('alice')));
  slow.resolve(ok({type:'account',path:'/api/accounts/alice',deepLink:'/address/alice'}));
  await old;
  assert.match(v.document.getElementById('detailContent').textContent,/bob-transaction/);
  assert.doesNotMatch(v.document.getElementById('detailContent').textContent,/alice-transaction/);
  assert.equal(v.historyCalls.length,1);assert.equal(v.historyCalls[0][2],'/address/bob');
});

test('closing details during the account request does not reopen it',async()=>{
  const v=await page(), slow=deferred();setAccount(v,'alice');v.responses.set('/api/accounts/alice',slow.promise);
  const pending=v.api.search('alice');await tick();v.api.closeDrawer();slow.resolve(ok(account('alice')));await pending;
  assert.equal(v.document.getElementById('detailBackdrop').getAttribute('aria-hidden'),'true');
  assert.equal(v.historyCalls.length,0);
});

test('late failed search does not overwrite newer account',async()=>{
  const v=await page(), slow=deferred();setAccount(v,'alice');v.responses.set('/api/accounts/alice',slow.promise);
  const old=v.api.search('alice');await tick();setAccount(v,'bob');await v.api.search('bob');slow.resolve(failure);await old;
  assert.match(v.document.getElementById('detailContent').textContent,/bob-transaction/);
});

test('late deep link result cannot replace a newer search',async()=>{
  const v=await page(), slow=deferred();v.location.pathname='/address/alice';v.responses.set('/api/accounts/alice',slow.promise);
  const old=v.api.openDeepLink();setAccount(v,'bob');await v.api.search('bob');slow.resolve(ok(account('alice')));await old;
  assert.match(v.document.getElementById('detailContent').textContent,/bob-transaction/);
  assert.doesNotMatch(v.document.getElementById('detailContent').textContent,/alice-transaction/);
});

test('navigating back to overview cancels the pending deep link',async()=>{
  const v=await page(), slow=deferred();v.location.pathname='/address/alice';v.responses.set('/api/accounts/alice',slow.promise);
  const old=v.api.openDeepLink();v.location.pathname='/';await v.api.openDeepLink();slow.resolve(ok(account('alice')));await old;
  assert.equal(v.document.getElementById('detailBackdrop').getAttribute('aria-hidden'),'true');
  assert.doesNotMatch(v.document.getElementById('detailContent').textContent,/alice-transaction/);
});

test('current failed deep link displays a result error instead of loading forever',async()=>{
  const v=await page();v.location.pathname='/address/alice';v.responses.set('/api/accounts/alice',failure);
  await v.api.openDeepLink();
  assert.equal(v.document.getElementById('detailBackdrop').getAttribute('aria-hidden'),'false');
  assert.match(v.document.getElementById('detailContent').textContent,/unavailable/i);
});

test('account activity opens its transaction and browser back restores the account',async()=>{
  const v=await page();setAccount(v,'alice');await v.api.search('alice');
  const link=v.document.querySelector('[data-detail-query="alice-transaction"]');
  assert.ok(link,'account activity should expose an actionable transaction');
  // The real generic Search only checks transaction lookups for a 0x-prefixed query.
  v.responses.set('/api/search?q=alice-transaction',failure);
  v.responses.set('/api/txs/alice-transaction',ok({hash:'alice-transaction',type:'transfer',amount:5,fee:1}));
  await v.document.getElementById('detailContent').onclick({target:link});
  assert.match(v.document.getElementById('detailContent').textContent,/5 YNXT/);
  assert.equal(v.historyCalls.at(-1)[2],'/tx/alice-transaction');
  v.location.pathname='/address/alice';await v.api.openDeepLink();
  assert.match(v.document.getElementById('detailContent').textContent,/alice-transaction/);
});

test('account can open an older loaded transaction without changing its original identifier',async()=>{
  const v=await page();setAccount(v,'alice');const first=account('alice');first.activity.nextCursor='cursor-one';
  v.responses.set('/api/accounts/alice',ok(first));await v.api.search('alice');
  v.responses.set('/api/accounts/alice/activity?limit=25&cursor=cursor-one',ok({transactions:[{hash:'older-transaction',type:'transfer',amount:2}],nextCursor:'',fundsFlow:{inboundYnxt:2,outboundYnxt:0}}));
  const more=v.document.querySelector('[data-activity-cursor]');assert.ok(more);
  await v.document.getElementById('detailContent').onclick({target:more});
  assert.ok(v.document.querySelector('[data-detail-query="alice-transaction"]'));
  const older=v.document.querySelector('[data-detail-query="older-transaction"]');assert.ok(older);
  v.responses.set('/api/search?q=older-transaction',failure);
  v.responses.set('/api/txs/older-transaction',ok({hash:'older-transaction',type:'transfer',amount:2,fee:0}));
  await v.document.getElementById('detailContent').onclick({target:older});
  assert.ok(v.requests.includes('/api/txs/older-transaction'));
  assert.ok(!v.requests.includes('/api/search?q=older-transaction'));
  assert.equal(v.historyCalls.at(-1)[2],'/tx/older-transaction');
});

test('transaction entries escape untrusted labels and retain copy control',async()=>{
  const v=await page();setAccount(v,'alice');const a=account('alice');
  a.activity.transactions=[{hash:'h"<x>',type:'<img src=x>',amount:1}];
  v.responses.set('/api/accounts/alice',ok(a));await v.api.search('alice');
  assert.equal(v.document.querySelector('#detailContent img'),null);
  const link=v.document.querySelector('[data-detail-query]');assert.ok(link);
  assert.equal(link.dataset.detailQuery,'h"<x>');
  const copy=v.document.querySelector('[data-copy="h%22%3Cx%3E"]');assert.ok(copy);
  await v.document.getElementById('detailContent').onclick({target:copy});
  assert.deepEqual(v.clipboard,['h"<x>']);
  assert.equal(v.requests.filter(url=>url.startsWith('/api/search?q=')).length,1);
});

test('known transaction lookup rejects a response for a different hash',async()=>{
  const v=await page();setAccount(v,'alice');await v.api.search('alice');
  const link=v.document.querySelector('[data-detail-query="alice-transaction"]');assert.ok(link);
  v.responses.set('/api/txs/alice-transaction',ok({hash:'different',type:'transfer',amount:999,fee:0}));
  await v.document.getElementById('detailContent').onclick({target:link});
  assert.match(v.document.getElementById('detailContent').textContent,/unavailable/i);
  assert.doesNotMatch(v.document.getElementById('detailContent').textContent,/999/);
  assert.equal(v.historyCalls.length,1);
});

test('late known transaction response cannot replace a newer account',async()=>{
  const v=await page(),slow=deferred();setAccount(v,'alice');await v.api.search('alice');
  const link=v.document.querySelector('[data-detail-query="alice-transaction"]');assert.ok(link);
  v.responses.set('/api/txs/alice-transaction',slow.promise);
  const pending=v.document.getElementById('detailContent').onclick({target:link});
  setAccount(v,'bob');await v.api.search('bob');
  slow.resolve(ok({hash:'alice-transaction',type:'transfer',amount:5,fee:1}));await pending;
  assert.match(v.document.getElementById('detailContent').textContent,/bob-transaction/);
  assert.equal(v.historyCalls.at(-1)[2],'/address/bob');
});

test('known 0x transaction opens by its original hash without generic search',async()=>{
  const v=await page();setAccount(v,'alice');const a=account('alice');const hash='0x'+'ab'.repeat(32);
  a.activity.transactions=[{hash,type:'transfer',amount:5}];v.responses.set('/api/accounts/alice',ok(a));await v.api.search('alice');
  const link=v.document.querySelector('[data-detail-query="'+hash+'"]');assert.ok(link);
  v.responses.set('/api/txs/'+hash,ok({hash,type:'transfer',amount:5,fee:1}));
  await v.document.getElementById('detailContent').onclick({target:link});
  assert.match(v.document.getElementById('detailContent').textContent,/5 YNXT/);
  assert.ok(v.requests.includes('/api/txs/'+hash));assert.ok(!v.requests.includes('/api/search?q='+hash));
  assert.equal(v.historyCalls.at(-1)[2],'/tx/'+hash);
});

test('closing an account deep link clears the URL so reload does not reopen it',async()=>{
  const v=await page();v.location.pathname='/address/alice';setAccount(v,'alice');await v.api.openDeepLink();
  assert.match(v.document.getElementById('detailContent').textContent,/alice-transaction/);
  v.document.getElementById('detailClose').onclick({});
  assert.equal(v.document.getElementById('detailBackdrop').getAttribute('aria-hidden'),'true');
  assert.equal(v.location.pathname,'/');assert.equal(v.replacements.at(-1)[2],'/');
  await v.api.openDeepLink();assert.equal(v.document.getElementById('detailBackdrop').getAttribute('aria-hidden'),'true');
});

test('closing while a newer search is pending clears old detail URL and suppresses the late result',async()=>{
  const v=await page(),slow=deferred();v.location.pathname='/address/alice';setAccount(v,'alice');await v.api.openDeepLink();
  v.responses.set('/api/search?q=bob',slow.promise);const pending=v.api.search('bob');
  v.document.getElementById('detailClose').onclick();assert.equal(v.location.pathname,'/');
  slow.resolve(ok({type:'account',path:'/api/accounts/bob',deepLink:'/address/bob'}));await pending;
  assert.equal(v.document.getElementById('detailBackdrop').getAttribute('aria-hidden'),'true');
  assert.equal(v.historyCalls.length,0);assert.equal(v.requests.includes('/api/accounts/bob'),false);
});

test('overview route changes do not rewrite unrelated URLs',async()=>{
  const v=await page();v.location.pathname='/other';await v.api.openDeepLink();
  assert.equal(v.location.pathname,'/other');assert.equal(v.replacements.length,0);
});

test('closing a transaction backdrop preserves query and fragment while clearing detail path',async()=>{
  const v=await page();v.location.pathname='/tx/0xabc';v.location.search='?theme=dark';v.location.hash='#panel';
  v.responses.set('/api/txs/0xabc',ok({hash:'0xabc',type:'transfer',amount:1,fee:0}));
  await v.api.openDeepLink();
  const backdrop=v.document.getElementById('detailBackdrop');backdrop.onclick({target:backdrop});
  assert.equal(backdrop.getAttribute('aria-hidden'),'true');assert.equal(v.location.pathname,'/');
  assert.equal(v.location.search,'?theme=dark');assert.equal(v.location.hash,'#panel');
  assert.equal(v.replacements.at(-1)[2],'/?theme=dark#panel');
});

test('transaction deep link refuses a successful response for another hash',async()=>{
  const v=await page();v.location.pathname='/tx/0xabc';v.responses.set('/api/txs/0xabc',ok({hash:'0xdef',type:'transfer',amount:999,fee:0}));
  await v.api.openDeepLink();assert.match(v.document.getElementById('detailContent').textContent,/unavailable/i);
  assert.doesNotMatch(v.document.getElementById('detailContent').textContent,/999 YNXT/);
});

test('generic transaction search refuses a successful response for another hash',async()=>{
  const v=await page();v.responses.set('/api/search?q=0xabc',ok({type:'transaction',path:'/api/txs/0xabc',deepLink:'/tx/0xabc'}));
  v.responses.set('/api/txs/0xabc',ok({hash:'0xdef',type:'transfer',amount:999,fee:0}));
  await v.api.search('0xabc');assert.match(v.document.getElementById('detailContent').textContent,/unavailable/i);
  assert.equal(v.historyCalls.length,0);
});

test('failed transaction deep link offers an explicit retry that opens the original transaction',async()=>{
  const v=await page();v.location.pathname='/tx/0xabc';v.responses.set('/api/txs/0xabc',failure);await v.api.openDeepLink();
  const retry=v.document.querySelector('[data-retry-detail]');assert.ok(retry,'retry must be available in the detail error');
  v.responses.set('/api/txs/0xabc',ok({hash:'0xabc',type:'transfer',amount:5,fee:0}));
  await v.document.getElementById('detailContent').onclick({target:retry});
  assert.match(v.document.getElementById('detailContent').textContent,/5 YNXT/);
  assert.equal(v.historyCalls.length,0);
});

test('stale retry control cannot replace a newer account',async()=>{
  const v=await page();v.location.pathname='/tx/0xabc';v.responses.set('/api/txs/0xabc',failure);await v.api.openDeepLink();
  const retry=v.document.querySelector('[data-retry-detail]');assert.ok(retry);
  setAccount(v,'bob');await v.api.search('bob');
  v.responses.set('/api/txs/0xabc',ok({hash:'0xabc',type:'transfer',amount:5,fee:0}));
  await v.document.getElementById('detailContent').onclick({target:retry});
  assert.match(v.document.getElementById('detailContent').textContent,/bob-transaction/);
  assert.equal(v.requests.filter(url=>url==='/api/txs/0xabc').length,1);
});

test('repeated retry clicks while the original request is pending do not start another read',async()=>{
  const v=await page(),slow=deferred();v.location.pathname='/tx/0xabc';v.responses.set('/api/txs/0xabc',failure);await v.api.openDeepLink();
  const retry=v.document.querySelector('[data-retry-detail]');assert.ok(retry);v.responses.set('/api/txs/0xabc',slow.promise);
  const pending=v.document.getElementById('detailContent').onclick({target:retry});
  await v.document.getElementById('detailContent').onclick({target:retry});
  assert.equal(v.requests.filter(url=>url==='/api/txs/0xabc').length,2);
  slow.resolve(ok({hash:'0xabc',type:'transfer',amount:5,fee:0}));await pending;
  assert.match(v.document.getElementById('detailContent').textContent,/5 YNXT/);
});

test('invalid account detail does not become an empty successful account',async()=>{
  const v=await page();v.responses.set('/api/search?q=alice',ok({type:'account',path:'/api/accounts/alice',deepLink:'/address/alice'}));
  v.responses.set('/api/accounts/alice',ok({activity:{transactions:[]}}));await v.api.search('alice');
  assert.ok(v.document.querySelector('.result-error'));assert.equal(v.historyCalls.length,0);
});

test('malformed deep link produces a visible error instead of rejecting navigation',async()=>{
  const v=await page();v.location.pathname='/tx/%E0%A4%A';
  await v.api.openDeepLink();assert.ok(v.document.querySelector('.result-error'));
  assert.equal(v.document.getElementById('detailBackdrop').getAttribute('aria-hidden'),'false');
});

test('account deep link rejects a response for another account',async()=>{
  const v=await page();v.location.pathname='/address/alice';v.responses.set('/api/accounts/alice',ok(account('bob')));
  await v.api.openDeepLink();assert.match(v.document.getElementById('detailContent').textContent,/unavailable/i);assert.doesNotMatch(v.document.getElementById('detailContent').textContent,/bob-transaction/);
});

test('account deep link accepts the returned matching YNX alias',async()=>{
  const v=await page(), alias='ynx10e0525sfrf53yh2aljmm3sn9jq5njk7llqhn80', evm='0x7e5f4552091a69125d5dfcb7b8c2659029395bdf';const a=account(evm);a.addressFormats={evmAddress:evm,ynxAddress:alias};
  v.location.pathname='/address/'+alias;v.responses.set('/api/accounts/'+alias,ok(a));await v.api.openDeepLink();
  assert.match(v.document.getElementById('detailContent').textContent,/0x7e5f/);
});

test('an unbound alias does not authorize a different account response',async()=>{
  const v=await page();const a=account('bob');a.addressFormats={evmAddress:'alice',ynxAddress:'ynx1alice'};
  v.location.pathname='/address/ynx1alice';v.responses.set('/api/accounts/ynx1alice',ok(a));await v.api.openDeepLink();
  assert.match(v.document.getElementById('detailContent').textContent,/unavailable/i);assert.doesNotMatch(v.document.getElementById('detailContent').textContent,/bob-transaction/);
});

test('case-sensitive legacy account cannot be replaced by a different-case account',async()=>{
  const v=await page();v.location.pathname='/address/ynx_explorer_bob';v.responses.set('/api/accounts/ynx_explorer_bob',ok(account('YNX_EXPLORER_BOB')));
  await v.api.openDeepLink();assert.ok(v.document.querySelector('.result-error'));
});

test('valid YNX alias cannot be asserted for another valid EVM account',async()=>{
  const v=await page(),alias='ynx10e0525sfrf53yh2aljmm3sn9jq5njk7llqhn80',other='0x0000000000000000000000000000000000000000';
  const a=account(other);a.addressFormats={evmAddress:other,ynxAddress:alias};v.location.pathname='/address/'+alias;v.responses.set('/api/accounts/'+alias,ok(a));
  await v.api.openDeepLink();assert.ok(v.document.querySelector('.result-error'));
});

test('actual uppercase YNX alias remains accepted',async()=>{
  const v=await page(),alias='ynx10e0525sfrf53yh2aljmm3sn9jq5njk7llqhn80',evm='0x7e5f4552091a69125d5dfcb7b8c2659029395bdf';
  const a=account(evm);a.addressFormats={evmAddress:evm,ynxAddress:alias};v.location.pathname='/address/'+alias.toUpperCase();v.responses.set('/api/accounts/'+alias.toUpperCase(),ok(a));
  await v.api.openDeepLink();assert.match(v.document.getElementById('detailContent').textContent,/0x7e5f/);
});

test('all project vectors and uppercase aliases map to the same requested account',async()=>{
  const vectors=[
    ['0x0000000000000000000000000000000000000000','ynx1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqgrm2qr'],
    ['0x7e5f4552091a69125d5dfcb7b8c2659029395bdf','ynx10e0525sfrf53yh2aljmm3sn9jq5njk7llqhn80'],
    ['0xffffffffffffffffffffffffffffffffffffffff','ynx1llllllllllllllllllllllllllllllllyj698f']
  ];
  for(const [evm,alias] of vectors) for(const query of [alias,alias.toUpperCase(),evm,evm.toUpperCase()]) {
    const v=await page(),a=account(evm);a.addressFormats={evmAddress:evm,ynxAddress:alias};
    v.location.pathname='/address/'+query;v.responses.set('/api/accounts/'+query,ok(a));await v.api.openDeepLink();
    assert.equal(v.document.querySelector('.result-error'),null,'should accept '+query);
  }
});

test('mixed-case and bad-checksum aliases cannot be vouched for by the response',async()=>{
  const base='ynx10e0525sfrf53yh2aljmm3sn9jq5njk7llqhn80',evm='0x7e5f4552091a69125d5dfcb7b8c2659029395bdf';
  for(const alias of ['Ynx1'+base.slice(4),base.slice(0,-1)+'q']){
    const v=await page(),a=account(evm);a.addressFormats={evmAddress:evm,ynxAddress:alias};
    v.location.pathname='/address/'+alias;v.responses.set('/api/accounts/'+alias,ok(a));await v.api.openDeepLink();
    assert.ok(v.document.querySelector('.result-error'),'should reject '+alias);
  }
});

test('matching canonical account with mismatching displayed alias is rejected',async()=>{
  const v=await page(),evm='0x0000000000000000000000000000000000000000',wrong='ynx10e0525sfrf53yh2aljmm3sn9jq5njk7llqhn80';
  const a=account(evm);a.addressFormats={evmAddress:evm,ynxAddress:wrong};v.location.pathname='/address/'+evm;v.responses.set('/api/accounts/'+evm,ok(a));
  await v.api.openDeepLink();assert.ok(v.document.querySelector('.result-error'));
});

test('Go-compatible surrounding whitespace and exact legacy case are accepted',async()=>{
  const v=await page(),requested=' ynx_explorer_bob ';v.location.pathname='/address/'+encodeURIComponent(requested);
  v.responses.set('/api/accounts/'+encodeURIComponent(requested),ok(account('ynx_explorer_bob')));await v.api.openDeepLink();
  assert.equal(v.document.querySelector('.result-error'),null);assert.match(v.document.getElementById('detailContent').textContent,/ynx_explorer_bob/);
});

test('an older response without addressFormats still accepts a valid YNX alias',async()=>{
  const v=await page(),alias='ynx10e0525sfrf53yh2aljmm3sn9jq5njk7llqhn80',evm='0x7e5f4552091a69125d5dfcb7b8c2659029395bdf';
  const a=account(evm);delete a.addressFormats;v.location.pathname='/address/'+alias;v.responses.set('/api/accounts/'+alias,ok(a));
  await v.api.openDeepLink();assert.equal(v.document.querySelector('.result-error'),null);
});
