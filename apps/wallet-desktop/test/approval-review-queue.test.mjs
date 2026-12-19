import assert from "node:assert/strict";
import { test } from "node:test";
import { ApprovalReviewQueue } from "../src/approval-review-queue.mjs";
import { WalletConnectRequestInbox } from "../src/walletconnect-request-inbox.mjs";
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {WALLET_COPY,WALLET_LOCALES} from '../src/wallet-locale.mjs';

test('the transfer expiry notice has a hidden live region and complete localized copy',()=>{
 const html=readFileSync(new URL('../src/index.html',import.meta.url),'utf8'),key='Transfer review expired. Prepare a new review to continue.';assert.match(html,/<p id="local-transfer-expiry" role="status"[^>]*hidden><\/p>/);
 for(const language of WALLET_LOCALES){assert.ok(WALLET_COPY[language][key]);if(language!=='en')assert.notEqual(WALLET_COPY[language][key],key);}
});

function mountedExpiry(){
 const source=readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8'),nodes=new Map();let now=1000,tick,interval;
 const get=id=>{if(!nodes.has(id)){const item={open:false,hidden:false,textContent:'',dataset:{},showModal(){this.open=true},close(){this.open=false},querySelector(){return get('count')},querySelectorAll(){return []}};nodes.set(id,item)}return nodes.get(id)};
 const doc={querySelector:id=>id==='dialog[open]'?[get('authorization'),get('#walletconnect-proposal'),get('#provider-request')].find(n=>n.open)??null:get(id),getElementById:get};get('#local-transfer-expiry').hidden=true;
 const calls=[],pending=[];const context={document:doc,authorization:get('authorization'),desktopUI:null,transferReviewSummaryUI:null,nativePayProductUI:null,deviceRegistrationUI:{refresh(){}},refreshTransactions(){},refreshDeviceCreationStatus(){},walletConnectDetail:{textContent:''},copyUI:(node,key)=>{node.textContent=key},activeAccount:'public-account',accountViewRevision:1,accountSecurityIntent:1,keyState:{locked:false,account:'public-account',revision:1},readableProviderReview:()=>'',setInterval:(fn,ms)=>{tick=fn;interval=ms},Date:class extends Date{static now(){return now}},window:{ynxWallet:{providerAction:(id,action)=>{calls.push({id,action});return new Promise(resolve=>pending.push(resolve))}}}};
 const queue=new ApprovalReviewQueue({now:()=>now,onChange:()=>queueMicrotask(()=>context.presentApproval())});context.approvalQueue=queue;
 const start=source.indexOf('function presentApproval()'),end=source.indexOf('\nfunction scopeLabel(',start),actionStart=source.indexOf('async function providerAction(action)'),actionEnd=source.indexOf('document.querySelector("#reject-provider")',actionStart),timerStart=source.indexOf('function clearLocalTransferExpiry()'),timerEnd=source.indexOf('window.ynxWallet.onAuthorizationRequest',timerStart);assert.ok(start>=0&&end>start&&actionStart>=0&&actionEnd>actionStart&&timerStart>=0&&timerEnd>timerStart);runInNewContext(source.slice(start,end)+'\n'+source.slice(actionStart,actionEnd)+'\n'+source.slice(timerStart,timerEnd),context);assert.equal(interval,1000);
 const request=(id,expires=1500)=>({id,origin:'ynx-wallet:local-pq',method:'ynx_signPQNativeTransfer',review:{title:'PUBLIC local review',account:'public-account',expiresAt:new Date(expires).toISOString()}});
 return {queue,get,request,context,calls,pending,expire(){now=1500;tick()},flush:()=>new Promise(resolve=>queueMicrotask(resolve))};
}
test('actual renderer sweep closes an expired local transfer approval without another user action',async()=>{
 const h=mountedExpiry();h.queue.enqueue('provider',h.request('original'));await h.flush();assert.equal(h.get('#provider-request').open,true);h.expire();await h.flush();assert.equal(h.queue.count,0);assert.equal(h.get('#provider-request').open,false);assert.equal(h.get('#provider-request').hidden,true);
 assert.equal(h.get('#local-transfer-expiry').hidden,false);assert.match(h.get('#local-transfer-expiry').textContent,/review expired/i);assert.equal(h.calls.length,0);
});
test('actual renderer sweep retains a different queued provider after the local review expires',async()=>{
 const h=mountedExpiry();h.queue.enqueue('provider',h.request('original'));h.queue.enqueue('provider',{id:'other',origin:'public-app',method:'public-review',review:{title:'PUBLIC other'}});await h.flush();h.expire();await h.flush();assert.equal(h.queue.current.review.id,'other');assert.equal(h.queue.count,1);assert.equal(h.get('#provider-request').open,true);assert.equal(h.get('#provider-title').textContent,'PUBLIC other');
 assert.equal(h.get('#local-transfer-expiry').hidden,true);
});
test('an in-flight local review stays owned until its late callback settles',async()=>{
 const h=mountedExpiry();h.queue.enqueue('provider',h.request('original'));h.queue.enqueue('provider',{id:'other',origin:'public-app',method:'public-review',review:{title:'PUBLIC other'}});await h.flush();const action=h.context.providerAction('approve'),owner=h.queue.current;await h.flush();h.expire();await h.flush();assert.equal(h.queue.current,owner);assert.equal(h.queue.busy,true);assert.equal(h.queue.begin('provider:other'),null);assert.equal(h.get('#provider-request').open,true);assert.deepEqual(h.calls,[{id:'original',action:'approve'}]);h.pending[0]({ok:true,value:{status:'success'}});await action;await h.flush();assert.equal(h.context.walletConnectDetail.textContent,'');assert.equal(h.queue.current.review.id,'other');assert.equal(h.get('#provider-title').textContent,'PUBLIC other');assert.equal(h.calls.length,1);
});
test('a new approval clears the expired transfer notice instead of hiding the new request',async()=>{
 const h=mountedExpiry();h.queue.enqueue('provider',h.request('original'));await h.flush();h.expire();await h.flush();assert.equal(h.get('#local-transfer-expiry').hidden,false);h.queue.enqueue('provider',{id:'other',origin:'public-app',method:'public-review',review:{title:'PUBLIC other'}});await h.flush();assert.equal(h.get('#local-transfer-expiry').hidden,true);assert.equal(h.get('#provider-title').textContent,'PUBLIC other');
});
for(const condition of ['cancelled','different-account','locked'])test(`no natural-expiry notice for ${condition}`,async()=>{
 const h=mountedExpiry();h.queue.enqueue('provider',h.request('original'));await h.flush();if(condition==='cancelled')h.queue.remove('provider','original');if(condition==='different-account'){h.context.activeAccount='new-account';h.context.keyState.account='new-account'}if(condition==='locked')h.context.keyState.locked=true;h.expire();await h.flush();assert.equal(h.get('#local-transfer-expiry').hidden,true);assert.equal(h.calls.length,0);
});
test('local PQ transfer uses its original nested deadline and rejects missing or expired review',()=>{
 let now=1000;const q=new ApprovalReviewQueue({now:()=>now});const original=(id,expiresAt)=>({id,origin:'ynx-wallet:local-pq',method:'ynx_signPQNativeTransfer',review:{expiresAt}});
 assert.equal(q.enqueue('provider',original('expired',new Date(500).toISOString())),false);assert.equal(q.enqueue('provider',original('missing',undefined)),false);assert.equal(q.enqueue('provider',original('bad','invalid')),false);
 const valid=original('valid',new Date(1500).toISOString());valid.expiresAt=new Date(9999).toISOString();assert.equal(q.enqueue('provider',valid),true);assert.equal(q.current.expiresAt,1500);now=1500;assert.equal(q.begin('provider:valid'),null);assert.equal(q.count,0);
 assert.equal(q.enqueue('provider',{id:'other',origin:'app',method:'ynx_signPQNativeTransfer'}),true);
});

test("an incoming login cannot replace a message the user is reviewing or approving", () => {
  const queue = new ApprovalReviewQueue({ now: () => 1000 });
  queue.enqueue("provider", { id: "message-A", origin: "https://a.example" });
  queue.enqueue("authorization", { id: "login-B", origin: "https://b.example" });
  assert.equal(queue.current.review.id, "message-A");
  const action = queue.begin(queue.current.key);
  queue.enqueue("proposal", { id: 3 });
  assert.equal(action.review.id, "message-A");
  assert.equal(queue.begin("authorization:login-B"), null);
  assert.equal(queue.finish("authorization:login-B"), false);
  queue.finish(action.key);
  assert.equal(queue.current.review.id, "login-B");
});

test("a request expired during signing cannot promote another request until that action settles", () => {
  let now = 1000;
  const queue = new ApprovalReviewQueue({ now: () => now });
  queue.enqueue("provider", { id: "expiring", expiresAt: new Date(1500).toISOString() });
  queue.enqueue("provider", { id: "later" });
  const action = queue.begin(queue.current.key);
  now = 2000;
  queue.sweep();
  assert.equal(queue.current.key, action.key);
  assert.equal(queue.begin("provider:later"), null);
  queue.finish(action.key);
  assert.equal(queue.current.review.id, "later");
});

test("expired, duplicate and out-of-order actions never target the next approval", () => {
  let now = 1000;
  const queue = new ApprovalReviewQueue({ now: () => now });
  assert.equal(queue.enqueue("authorization", { id: "expired", expiresAt: new Date(500).toISOString() }), false);
  queue.enqueue("proposal", { id: 1 });
  queue.enqueue("proposal", { id: 1, origin: "https://replacement.example" });
  queue.enqueue("provider", { id: 1 });
  assert.equal(queue.count, 2);
  assert.equal(queue.current.review.origin, undefined);
  queue.remove("proposal", 1);
  assert.equal(queue.begin("proposal:1"), null);
  assert.equal(queue.current.key, "provider:1");
  now += 300_001;
  assert.equal(queue.begin("provider:1"), null);
  assert.equal(queue.current, null);
});

test("account setup refreshes only the original unsigned request and callback retries retain that review", () => {
  const queue = new ApprovalReviewQueue({ now: () => 1000 });
  const request = { productId: "creator-studio", nonce: "original" };
  queue.enqueue("authorization", { id: "login", account: null, request });
  queue.enqueue("provider", { id: "later" });
  assert.equal(queue.refreshAuthorization({ id: "login", account: "account-A", request: { ...request, nonce: "changed" } }), false);
  assert.equal(queue.refreshAuthorization({ id: "login", account: "account-A", request }), true);
  const approval = queue.begin("authorization:login");
  assert.equal(approval.review.account, "account-A");
  assert.equal(queue.refreshAuthorization({ id: "login", account: "account-B", request }), false);
  queue.finish(approval.key, { remove: false });
  assert.equal(queue.current.key, approval.key);
  assert.equal(queue.current.review.account, "account-A");
  queue.begin(approval.key);
  queue.finish(approval.key);
  assert.equal(queue.current.key, "provider:later");
});
test('PUBLIC Ethereum preview observes its own exact nested deadline',()=>{
 let now=1000;const queue=new ApprovalReviewQueue({now:()=>now});
 assert.equal(queue.enqueue('provider',{id:'preview',method:'ynx_viewPQEthereumValue',review:{expiresAt:new Date(1500).toISOString()}}),true);
 now=1500;queue.sweep();assert.equal(queue.count,0);
});

// Main sends response.request unchanged: browser challenges expose the deadline
// on review, while product-session requests retain it inside review.request.
const loginMethods=['ynx_requestCentralBrowserSignIn','ynx_requestProductSessionV2'];
const iso=ms=>new Date(ms).toISOString();
function login(method,expiresAt,createdAt=iso(1000)){
  const deadline=method===loginMethods[0]?{expiresAt}:{request:{expiresAt}};
  return {id:'login',origin:'https://public.invalid',method,createdAt,
    review:{title:'Sign in',account:'public-account',...deadline}};
}
function mountedProvider(){
  const view=mountedExpiry(),{context}=view;
  const source=readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8');
  const start=source.indexOf('window.ynxWallet.onProviderRequest(request =>');
  const end=source.indexOf('async function providerAction(action)',start);
  assert.ok(start>=0&&end>start);
  context.window.ynxWallet.onProviderRequest=callback=>{view.receive=callback;};
  context.window.ynxWallet.onProviderRequestExpired=callback=>{view.retire=callback;};
  runInNewContext(source.slice(start,end),context);
  return view;
}

for(const method of loginMethods){
  test(`DApp login expiration through the renderer clears only ${method}, not the queued signature`,async()=>{
    const h=mountedProvider();
    h.receive(login(method,iso(1500)));
    h.receive({id:'message',origin:'https://other.invalid',method:'personal_sign',
      review:{title:'Sign message',account:'public-account'}});
    await h.flush();
    assert.equal(h.get('#provider-title').textContent,'Sign in');
    h.expire();await h.flush();
    assert.equal(h.queue.count,1);
    assert.equal(h.queue.current.key,'provider:message');
    assert.equal(h.get('#provider-title').textContent,'Sign message');
    assert.equal(h.get('#local-transfer-expiry').hidden,true);
    h.retire({id:'login'});await h.flush();
    assert.equal(h.queue.begin('provider:login'),null);
    assert.equal(h.queue.current.key,'provider:message');
    assert.deepEqual(h.calls,[]);
  });
  test(`DApp login ${method} requires the original timestamp and never extends a shorter deadline`,()=>{
    const q=new ApprovalReviewQueue({now:()=>1000});
    for(const value of [undefined,null,1500,'','invalid',iso(1000),'1970-01-01T00:00:02Z','2025-02-30T00:00:00.000Z']){
      const malformed=login(method,value);
      malformed.expiresAt=iso(9000);
      assert.equal(q.enqueue('provider',malformed),false);
    }
    for(const bad of [null,undefined,1000,'invalid',iso(1600)]){
      assert.equal(q.enqueue('provider',{...login(method,iso(1500)),createdAt:bad}),false);
    }
    assert.equal(q.enqueue('provider',{...login(method,iso(1500)),expiresAt:iso(1250)}),true);
    assert.equal(q.current.expiresAt,1250);
    q.clear();
    assert.equal(q.enqueue('provider',{...login(method,iso(1500)),expiresAt:iso(9000)}),true);
    assert.equal(q.current.expiresAt,1500);
    q.clear();
    assert.equal(q.enqueue('provider',{...login(method,iso(1500)),expiresAt:'invalid'}),false);
  });
}

test('DApp login queue delay consumes the local WalletConnect limit from Main creation time',()=>{
  const q=new ApprovalReviewQueue({now:()=>100_000});
  const {ttlMs}=new WalletConnectRequestInbox();
  const request=login(loginMethods[1],iso(290_000),iso(1000));
  assert.equal(q.enqueue('provider',request),true);
  assert.equal(q.current.expiresAt,1000+ttlMs);
  const expired=new ApprovalReviewQueue({now:()=>1000+ttlMs});
  assert.equal(expired.enqueue('provider',request),false);
  // createdAt is local, unlike the issuer's clock. A clock rollback must
  // not produce a fresh window for an already queued login.
  q.clear();
  assert.equal(q.enqueue('provider',login(loginMethods[1],iso(250_000),iso(100_001))),false);
});

test('DApp login retirement on a shorter transport deadline or account change stays terminal',async()=>{
  for(const event of ['transport','switch','lock']){
    const h=mountedProvider();
    h.receive(login(loginMethods[1],iso(1500)));await h.flush();
    if(event==='transport')h.retire({id:'login'});
    if(event==='switch'){h.context.keyState.account='other';h.queue.clear();}
    if(event==='lock'){h.context.keyState.locked=true;h.queue.suspend();}
    h.expire();await h.flush();
    h.context.keyState.locked=false;h.context.keyState.account='public-account';
    h.context.presentApproval();
    assert.equal(h.queue.count,0);
    assert.equal(h.get('#provider-request').open,false);
    assert.deepEqual(h.calls,[]);
  }
});

test('DApp login cancellation stays with the original until its reply, even past expiry',async()=>{
  const h=mountedProvider();
  h.receive(login(loginMethods[0],iso(1500)));
  h.receive({id:'transfer',method:'eth_sendTransaction',origin:'https://other.invalid',
    review:{title:'Send transaction',account:'public-account'}});
  await h.flush();
  const reject=h.context.providerAction('reject');
  h.expire();await h.flush();
  assert.equal(h.queue.current.key,'provider:login');
  assert.equal(h.queue.busy,true);
  assert.equal(h.queue.begin('provider:transfer'),null);
  h.pending[0]({ok:true,value:{message:'Late cancellation'}});await reject;await h.flush();
  assert.equal(h.context.walletConnectDetail.textContent,'');
  assert.equal(h.queue.current.key,'provider:transfer');
  assert.equal(h.get('#provider-title').textContent,'Send transaction');
  assert.deepEqual(h.calls,[{id:'login',action:'reject'}]);
});
