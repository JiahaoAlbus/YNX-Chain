import {createPQBackupUI} from '../src/pq-backup-ui.mjs';
import {createRegisteredPQRestoreUI} from '../src/wallet-pq-restore-ui.mjs';
import {createPQKeyPreparationUI} from '../src/wallet-pq-key-ui.mjs';
import vm from 'node:vm';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {createApprovedDesktopUI,projectDesktopPublicState} from '../src/approved-desktop-ui.mjs';
import {initWalletTheme,parseWalletTheme,WALLET_THEME_KEY} from '../src/wallet-appearance.mjs';
const html=fs.readFileSync(new URL('../src/index.html',import.meta.url),'utf8');
const camel=s=>s.replace(/-([a-z])/g,(_,c)=>c.toUpperCase());
class Element{
 constructor(tag,doc){this.tagName=tag.toUpperCase();this.ownerDocument=doc;this.children=[];this.dataset={};this.attributes={};this.handlers={};this.className='';this.textContent='';this.value='';this.disabled=false;this.hidden=false;this.classList={add:(...names)=>{this.className=[...new Set([...this.className.split(' '),...names])].join(' ');},remove:name=>{this.className=this.className.split(' ').filter(v=>v!==name).join(' ');},toggle:(name,on)=>on?this.classList.add(name):this.classList.remove(name)};}
 append(...nodes){for(const n of nodes){if(n.parentElement)n.parentElement.children=n.parentElement.children.filter(c=>c!==n);n.parentElement=this;this.children.push(n);}}
 replaceChildren(...nodes){this.children=[];this.append(...nodes);}setAttribute(k,v){this.attributes[k]=String(v);if(k==='id')this.id=v;if(k==='class')this.className=v;if(k==='value')this.value=v;if(k.startsWith('data-'))this.dataset[camel(k.slice(5))]=v;}
 getAttribute(k){return this.attributes[k]??null;}removeAttribute(k){delete this.attributes[k];}
 addEventListener(type,fn){(this.handlers[type]??=[]).push(fn);}async emit(type){for(const fn of this.handlers[type]??[])await fn({target:this});}click(){if(!this.disabled)return this.emit('click');}scrollIntoView(){}
}
function mounted(){
 const doc={createElement(tag){return new Element(tag,doc);},getElementById(id){return walk(doc.documentElement).find(n=>n.id===id)??null;},querySelector(selector){return doc.querySelectorAll(selector)[0]??null;},querySelectorAll(selector){return walk(doc.documentElement).filter(n=>match(n,selector));}};
 function walk(n){return n?[n,...n.children.flatMap(walk)]:[];}
 function match(n,s){if(s.startsWith('#'))return n.id===s.slice(1);if(s.startsWith('.'))return n.className.split(' ').includes(s.slice(1));const a=s.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);if(a){const value=a[1].startsWith('data-')?n.dataset[camel(a[1].slice(5))]:n.attributes[a[1]];return value!==undefined&&(a[2]===undefined||value===a[2]);}const input=s.match(/^input\[name="([^"]+)"\]$/);if(input)return n.tagName==='INPUT'&&n.attributes.name===input[1];return n.tagName===s.toUpperCase();}
 const stack=[],voids=new Set(['meta','link','input','img','br','hr','source']);
 for(const m of html.matchAll(/<\/?([a-z][a-z0-9-]*)([^>]*)>/gi)){const tag=m[1].toLowerCase();if(m[0].startsWith('</')){const index=stack.map(n=>n.tagName.toLowerCase()).lastIndexOf(tag);if(index>=0)stack.length=index;continue;}const n=doc.createElement(tag);for(const a of m[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g))n.setAttribute(a[1],a[2]??'');if(tag==='html'){doc.documentElement=n;n.lang=n.attributes.lang??'en';}if(tag==='body')doc.body=n;if(stack.length)stack.at(-1).append(n);if(!voids.has(tag))stack.push(n);}
 return doc;
}
const canonical='0x'+'12'.repeat(20),native='ynx1zgfpyysjzgfpyysjzgfpyysjzgfpyysjte2j78';
const key={account:canonical,revision:1,locked:false,authenticating:false,unlockAvailable:true};
const account={initialized:true,account:canonical,ynxAccount:native,passwordConfigured:true};
function fixture(api={},writeClipboard=async()=>{}){const document=mounted(),calls=[];const ui=createApprovedDesktopUI({document,api,navigate:name=>calls.push(['view',name]),unlock:()=>calls.push(['unlock']),openImport:()=>calls.push(['import']),openCrossChain:()=>calls.push(['cross']),openNetworks:()=>calls.push(['network']),reviewPending:()=>calls.push(['review']),writeClipboard});return {document,ui,calls,id:name=>document.getElementById(name)};}
test('full production HTML preserves every existing control ID exactly once and all normal view routes',()=>{
 // Source archives lack ad0ac764. Pin the installed YNX-only predecessor
 // (d40e8df0, identical to Build 3) and retain every one of its control IDs.
 const before=JSON.parse(fs.readFileSync(new URL('./fixtures/desktop-build3-controls.json',import.meta.url),'utf8'));
 const ids=s=>[...s.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]),all=ids(html);assert.equal(all.length,new Set(all).size);for(const id of before.ids)assert(all.includes(id),id);
 const renderer=fs.readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8');for(const name of ['overview','history','connections','security','agents','permissions','accounts','resolver','settings']){assert(html.includes('data-view="'+name+'"'));assert(renderer.includes('"'+name+'"'));}
 assert(!/node:|wallet-auth/.test(fs.readFileSync(new URL('../src/approved-desktop-ui.mjs',import.meta.url),'utf8')));
});
test('mainstream missing optional preload methods boots full actual DOM, disables unsupported policy and never pretends active',()=>{
 const f=fixture({});f.ui.render(account,key);assert.equal(f.document.body.dataset.walletStage,'workspace');assert.equal(f.id('desktop-read-pq-policy').disabled,true);assert.equal(f.id('desktop-open-crosschain'),null);assert.equal(f.id('desktop-pq-a').textContent,'Not checked');assert.equal(f.id('desktop-agent-review').disabled,true);
 assert.equal(f.id('transaction-history').parentElement.id,'desktop-history-slot');for(const [route,target] of [['permissions','desktop-permission-slot'],['connections','desktop-connection-sessions-slot'],['permissions','desktop-permission-slot']]){
  f.ui.viewChanged(route);
  for(const id of ['walletconnect-sessions','walletconnect-detail'])assert.equal(f.id(id).parentElement.id,target);
 }
});
test('welcome and locked views use real account/security state; user unlock delegates original form only',async()=>{
 const f=fixture();f.ui.render({initialized:false,passwordConfigured:false},{locked:true,revision:0});assert.equal(f.document.body.dataset.walletStage,'welcome');await f.id('desktop-start-ynx').click();assert.deepEqual(f.calls,[['view','accounts'],['unlock']]);f.ui.render(account,key);f.ui.render(account,{...key,locked:true,revision:2});assert.equal(f.document.body.dataset.walletStage,'locked');await f.id('desktop-unlock').click();assert.equal(f.calls.at(-1)[0],'unlock');
});
test('shell public projection never reads credential/private input values or invents balances or USD',()=>{
 const f=fixture(),privateAccount={...account};Object.defineProperty(privateAccount,'privateKey',{get(){assert.fail('private key read');}});for(const n of f.document.querySelectorAll('input'))if(n.attributes.type==='password')Object.defineProperty(n,'value',{get(){assert.fail('secret input read');}});
 const value=projectDesktopPublicState(privateAccount,key);assert.equal('balance' in value,false);assert.equal('privateKey' in value,false);f.ui.render(privateAccount,key);assert(!html.includes('$128,406'));assert(!html.includes('2025-08-14'));assert(!html.includes('canyon'));
});
test('real readonly policy response updates both algorithm labels, but wrong owner/lock cannot publish active state',async()=>{
 let release;const f=fixture({pqAccountAuthorization:()=>new Promise(r=>{release=r;})});f.ui.render(account,key);const pending=f.id('desktop-read-pq-policy').click();f.ui.render(account,{...key,locked:true,revision:2});release({ok:true,value:{account:canonical,readOnly:true,signingAuthorized:false,authorizationStatus:'active'}});await pending;assert.equal(f.id('desktop-pq-a').textContent,'Not checked');
 const good=fixture({pqAccountAuthorization:async()=>({ok:true,value:{account:canonical,readOnly:true,signingAuthorized:false,authorizationStatus:'active'}})});good.ui.render(account,key);await good.id('desktop-read-pq-policy').click();assert.equal(good.id('desktop-pq-a').textContent,'Active on chain');assert.match(good.id('desktop-pq-policy').textContent,/local key custody/);
});
test('pending Agent request routes only to original protected review, never creates delegation or automatic approval',async()=>{
 const f=fixture();f.ui.render(account,key);f.ui.updatePending({count:1,ai:true});assert.equal(f.id('desktop-agent-review').disabled,false);await f.id('desktop-agent-review').click();assert.deepEqual(f.calls,[['review']]);f.ui.render(account,{...key,locked:true});assert.equal(f.id('desktop-agent-review').disabled,true);
});
test('theme schemas, independent dark palette and silently failed persistence remain honest',async()=>{
 for(const raw of [null,'{}','{"version":1,"theme":"invert"}','{"version":1,"theme":"dark","credential":"x"}'])assert.equal(parseWalletTheme(raw),'light');
 const doc=mounted(),data=new Map(),storage={getItem:k=>data.get(k),setItem(k,v){assert.equal(k,WALLET_THEME_KEY);data.set(k,v);}};const controller=initWalletTheme({document:doc,getStorage:()=>storage,matchMedia:()=>({matches:false})});const radios=doc.querySelectorAll('input[name="wallet-theme"]');radios[1].checked=true;await radios[1].emit('change');assert.equal(doc.documentElement.dataset.theme,'dark');assert.equal(controller.theme(),'dark');assert.match(doc.getElementById('appearance-status').textContent,/saved/);
 const css=fs.readFileSync(new URL('../src/approved-wallet-tokens.css',import.meta.url),'utf8');assert.match(css,/--ynx-bg: #101114/);assert.match(css,/--ynx-qr-ink: #002fa7; --ynx-qr-bg: #ffffff/);assert(!/invert\(/.test(css));
});
test('actual renderer setView executes every new route with real DOM ids and never passes an undefined localization key',()=>{
 const renderer=fs.readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8'),start=renderer.indexOf('function setView(name) {'),end=renderer.indexOf('\nfor (const button',start),document=mounted(),query=document.querySelectorAll.bind(document);document.querySelectorAll=selector=>selector==='nav [data-view]'?query('[data-view]'):query(selector);
 const scope={document,activeAccount:canonical,refreshWalletConnectConnectionView(){return Promise.resolve();},transactionHistoryUI:{refresh(){return Promise.resolve();},refreshCoalesced(){return Promise.resolve();}},copyUI(node,key){assert.equal(typeof key,'string');node.textContent=key;},desktopUI:{viewChanged(){}},window:{scrollTo(){}}};vm.runInNewContext(renderer.slice(start,end)+'\nglobalThis.runView=setView;',scope);
 for(const name of ['overview','history','connections','security','agents','permissions','accounts','resolver','settings']){scope.runView(name);const visible=query('[data-panel]').filter(n=>!n.hidden);assert(visible.length>0,name);assert(visible.every(n=>n.dataset.panel===name),name);}
});
test('actual PQ backup, registered restore and key-preparation UI mount safely with old preload methods absent',()=>{
 const document=mounted();for(const factory of [createPQBackupUI,createRegisteredPQRestoreUI,createPQKeyPreparationUI]){const control=factory({document,api:{},getKeyState:()=>key});assert.doesNotThrow(()=>control.render());}
 for(const id of ['pq-independent-backup','pq-registered-restore','pq-key-preparation']){const panel=document.getElementById(id);assert(panel);const buttons=panel.children.filter(n=>n.tagName==='BUTTON');assert(buttons.length>=2);assert.equal(buttons[0].disabled,true);assert.equal(buttons[1].disabled,true);}
});

test('language change relabels the same observed network without another probe or new authority',t=>{
 const prior=globalThis.MutationObserver;let changed;
 globalThis.MutationObserver=class{constructor(callback){changed=callback;}observe(){}disconnect(){}};
 t.after(()=>{if(prior===undefined)delete globalThis.MutationObserver;else globalThis.MutationObserver=prior;});
 const f=fixture();f.ui.updateNetwork({available:true,chainId:'0x1917'});assert.equal(f.id('desktop-network-chip').textContent,'YNX Testnet');
 f.document.documentElement.lang='zh-CN';changed();assert.equal(f.id('desktop-network-chip').textContent,'YNX 测试网');assert.equal(f.id('desktop-network-chip').dataset.networkState,'available');
 f.ui.updateNetwork({available:false,chainId:'0x1917'});f.document.documentElement.lang='en';changed();assert.equal(f.id('desktop-network-chip').dataset.networkState,'unavailable');assert.equal(f.calls.length,0);
});
test('late account refresh preserves a selected history/settings page but redirects unavailable assets',()=>{
 const source=fs.readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8'),from=source.indexOf('function reconcileAccountView('),to=source.indexOf('\nfunction setView(',from);assert(from>=0&&to>from);
 for(const [selected,initialized,previous,expected]of [['history',false,null,[]],['settings',false,null,[]],['history',true,null,[]],['overview',false,canonical,['accounts']],['accounts',true,null,['overview']]]){
  const calls=[],document={querySelector:selector=>({hidden:!selector.includes('"'+selected+'"')})};
  const run=Function('document','setView',source.slice(from,to)+';return reconcileAccountView;')(document,name=>calls.push(name));run({initialized},previous);assert.deepEqual(calls,expected,selected);
 }
});
test('DApp and permissions routes keep the same actual session controls and original outcome visible in the active view',()=>{
 const f=fixture(),sessions=f.id('walletconnect-sessions'),detail=f.id('walletconnect-detail');
 let clicks=0;const button=f.document.createElement('button');button.addEventListener('click',()=>clicks++);sessions.append(button);detail.textContent='Original disconnect acknowledgement UNKNOWN';
 for(const route of ['connections','permissions','connections']){f.ui.viewChanged(route);const target=route==='connections'?'desktop-connection-sessions-slot':'desktop-permission-slot';assert.equal(sessions.parentElement.id,target);assert.equal(detail.parentElement.id,target);assert.equal(f.id('walletconnect-sessions'),sessions);assert.equal(detail.textContent,'Original disconnect acknowledgement UNKNOWN');}
 button.click();assert.equal(clicks,1);assert.equal(f.document.querySelectorAll('[id="walletconnect-sessions"]').length,1);
});
test('resolver clears the previous target when native identity changes under the same account revision',async()=>{
 const f=fixture({resolveReceivingAddress:async input=>({ok:true,value:{source:input.address,target:canonical,direction:input.direction,networkId:'ynx_6423-1',canonicalOwner:canonical,method:'same-account-encoding'}})});
 f.ui.render(account,key);f.ui.viewChanged('resolver');const input=f.id('receive-resolver-input'),target=f.document.querySelector('.resolver-result').children[1].children[1],actions=f.document.querySelector('.resolver-actions');
 input.value=native;await input.emit('input');await actions.children[0].click();assert.equal(target.textContent,canonical);
 f.ui.render({...account,ynxAccount:'ynx1'+'x'.repeat(38)},key);assert.equal(target.textContent,'—');assert.equal(actions.children[1].disabled,true);
});
test('resolver can be queried again after an in-flight lookup is invalidated',async()=>{
 let finish,calls=0;const response={ok:true,value:{source:native,target:canonical,direction:'ynx-to-evm',networkId:'ynx_6423-1',canonicalOwner:canonical,method:'same-account-encoding'}};
 const f=fixture({resolveReceivingAddress:()=>++calls===1?new Promise(resolve=>{finish=resolve;}):Promise.resolve(response)});
 f.ui.render(account,key);f.ui.viewChanged('resolver');const input=f.id('receive-resolver-input'),actions=f.document.querySelector('.resolver-actions');
 input.value=native;await input.emit('input');const pending=actions.children[0].click();assert.equal(actions.children[0].disabled,true);
 f.ui.invalidate();assert.equal(actions.children[0].disabled,false);
 finish(response);await pending;
 assert.equal(f.document.querySelector('.resolver-result').children[1].children[1].textContent,'—');assert.equal(actions.children[1].disabled,true);
 await actions.children[0].click();assert.equal(calls,2);assert.equal(f.document.querySelector('.resolver-result').children[1].children[1].textContent,canonical);
});
test('resolver holds one physical clipboard copy until it finishes',async()=>{
 let release,entered;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});let writes=0;
 const api={resolveReceivingAddress:async input=>({ok:true,value:{source:input.address,target:canonical,direction:input.direction,networkId:'ynx_6423-1',canonicalOwner:canonical,method:'same-account-encoding'}})};
 const f=fixture(api,async()=>{writes++;entered();await gate;return true;});f.ui.render(account,key);f.ui.viewChanged('resolver');
 const input=f.id('receive-resolver-input'),buttons=f.document.querySelector('.resolver-actions').children;input.value=native;await input.emit('input');await buttons[0].click();
 const pending=buttons[1].click();await started;assert.equal(buttons[1].disabled,true);await buttons[1].click();assert.equal(writes,1);
 f.ui.invalidate();await buttons[0].click();assert.equal(buttons[1].disabled,true,'a new view cannot bypass the original physical copy');
 release();await pending;assert.equal(buttons[1].disabled,false);
});
test('resolver page title uses normal locale enrollment and language changes preserve PUBLIC input/result without requery',async()=>{
 const {initWalletLocale}=await import('../src/wallet-locale.mjs');let queries=0;const f=fixture({resolveReceivingAddress(){queries++;throw Error('language change must not query');}}),locale=initWalletLocale({document:f.document,systemLanguages:['en']});
 f.ui.viewChanged('resolver');const title=f.id('page-title'),input=f.id('receive-resolver-input'),target=f.document.querySelector('.resolver-result').children[1].children[1];
 // PUBLIC view state only; no actual address binding or lookup is asserted.
 input.value='ynx1-PUBLIC-original-input';target.textContent='PUBLIC retained target';assert.equal(title.textContent,'Address Resolver');
 for(const [language,label]of [['zh-Hans','地址格式转换'],['zh-Hant','地址格式轉換'],['en','Address Resolver']]){locale.select(language);assert.equal(title.textContent,label);assert.equal(input.value,'ynx1-PUBLIC-original-input');assert.equal(target.textContent,'PUBLIC retained target');}
 assert.equal(queries,0);
});

test('Yank keeps a single current rail destination for nested routes without approving or reading',()=>{
 const f=fixture(),nav=f.document.querySelector('nav');
 const links=nav.children.map(row=>row.children[0]);
 const original=f.document.querySelectorAll.bind(f.document);
 f.document.querySelectorAll=s=>s==='nav [data-view]'?links:original(s);
 for(const [route,expected] of [['accounts','accounts'],['permissions','connections'],['resolver','settings'],['history','history'],['overview','overview']]){
  f.ui.viewChanged(route);
  assert.deepEqual(links.filter(link=>link.getAttribute('aria-current')==='page').map(link=>link.dataset.view),[expected]);
  assert.deepEqual(links.filter(link=>link.className.split(' ').includes('active')).map(link=>link.dataset.view),[expected]);
 }
 assert.deepEqual(f.calls,[]);
});

test('device QA keeps local status and payment history distinct from live payments on relabel and lock',()=>{
 const f=fixture({localAccountQA:true}),doc=f.document;
 doc.body.dataset.localAccountQa='true';doc.body.dataset.localLedger='true';
 doc.documentElement.lang='zh-Hans';f.ui.render(account,key);f.ui.updateNetwork({available:true,chainId:'0x1917'});
 assert.equal(f.id('desktop-network-chip').dataset.networkState,'local');
 assert.match(f.id('desktop-network-chip').textContent,/本地测试/);
 assert.equal(f.id('selected-account-address').textContent,native);
 f.ui.showHistoryRecord({account:canonical,amount:'7',successful:true,to:canonical,hash:'test',actualFee:'1',blockNumber:'4'});
 assert.ok(f.id('desktop-history-detail').children.length>0);
 f.ui.render(account,{...key,locked:true,revision:2});
 assert.equal(doc.body.dataset.walletStage,'locked');
 assert.equal(f.id('desktop-history-detail').children.length,0);
 assert.deepEqual(f.calls,[]);
});

const layout=fs.readFileSync(new URL('../src/desktop-approved-layout.css',import.meta.url),'utf8').replace(/\/\*[\s\S]*?\*\//g,'');
test('Yank 21 keeps the account icon on the padded side and the full address readable in RTL',()=>{
 const f=fixture({localAccountQA:true}),root=f.document.documentElement;
 root.lang='ar';root.dir='rtl';f.ui.render(account,key);
 const accountButton=f.id('toolbar-account'),container=accountButton.parentElement;
 assert.equal(container.children[1].tagName,'SVG');
 assert.equal(accountButton.getAttribute('dir'),'ltr');
 assert.equal(container.getAttribute('dir'),accountButton.getAttribute('dir'));
 assert.equal(f.id('selected-account-address').textContent,native);
 assert.match(layout,/#selected-account-address\s*\{[^}]*max-width:\s*100%[^}]*overflow-wrap:\s*anywhere/);
 assert.deepEqual(f.calls,[]);
});
test('Yank 21 isolates signed amounts without reversing the currency or clipping the activity link focus ring',()=>{
 const values=['.desktop-overview-activity-row>strong','.desktop-history-item>strong','.desktop-history-amount'];
 for(const selector of values) {
  const candidates=[...layout.matchAll(/([^{}]+)\{([^{}]+)\}/g)].filter(([,list])=>list.split(',').map(part=>part.trim()).includes(selector));
  assert.ok(candidates.some(([,,rule])=>/direction:\s*ltr/.test(rule)&&/unicode-bidi:\s*isolate/.test(rule)&&/overflow-wrap:\s*anywhere/.test(rule)),selector);
 }
 assert.match(layout,/\.desktop-approved \.balance\s*\{[^}]*direction:\s*ltr/);
 const link=layout.match(/\.desktop-overview-recent>\.text-button\s*\{([^}]*)\}/)?.[1];
 assert.match(link,/margin:\s*0;/);
 assert.doesNotMatch(link,/margin-inline.*-/);
 assert.match(layout,/@container holdings \(min-width:31rem\)[^}]*min-inline-size:max-content;\s*white-space:nowrap/);
 const shift=0;
 const gutter=Number(layout.match(/@media\(max-width:740px\)\s*\{\s*:root\s*\{\s*--ynx-gutter:(\d+)px/)?.[1]);
 const ring=layout.match(/:focus-visible\s*\{\s*outline:(\d+)px[^;]*;\s*outline-offset:(\d+)px/);
 assert.ok(shift+Number(ring[1])+Number(ring[2])<=gutter,'Keep the full focus outline inside either narrow edge');
});
test('Yank 23 keeps refresh unobscured with legible text in both light and dark themes',()=>{
 const doc=mounted();
 // The old artwork and all instances of the duplicated network badge are gone.
 assert.equal(!!doc.querySelector('.balance-engraving'),false);
 assert.equal(!!doc.querySelector('.testnet-badge'),false);
 assert.ok(doc.getElementById('desktop-network-chip'));
 assert.ok(doc.querySelector('.balance-line'));
 assert.doesNotMatch(layout,/repeating-radial-gradient|balance-engraving/);
 const rules=[...layout.matchAll(/#refresh-balance(?::hover:enabled|:disabled)?\s*\{([^}]*)\}/g)];
 assert.equal(rules.length,3);
 const themes=[...layout.matchAll(/:root(?:\[data-theme='dark'\])?\s*\{([^}]*?--ynx-action:[^}]*)\}/g)];
 assert.equal(themes.length,2);
 const luminance=hex=>{
  assert.match(hex,/^#(?:[\da-f]{6}|[\da-f]{3})$/i);
  const full=hex.length===4?hex.slice(1).split('').map(v=>v+v).join(''):hex.slice(1);
  return [.2126,.7152,.0722].reduce((sum,w,i)=>{
   const n=parseInt(full.slice(i*2,i*2+2),16)/255;
   return sum+w*(n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
  },0);
 };
 for(const [,theme] of themes){
  const colors=new Map([['--ynx-bg','#ffffff'],...Array.from(theme.matchAll(/(--ynx-[a-z-]+)\s*:\s*(#[a-f0-9]+)\s*;/g),([,k,v])=>[k,v])]);
  const contrast=(ink,surface)=>{
   const values=[ink,surface].map(key=>luminance(colors.get(key)));
   assert.ok((Math.max(...values)+.05)/(Math.min(...values)+.05)>=4.5,ink+' on '+surface);
  };
  contrast('--ynx-on-action','--ynx-action');
  contrast('--ynx-on-action','--ynx-action-hover');
  for(const [,rule] of rules){
   const [ink,fill]=['color','background'].map(key=>rule.split(';').map(s=>s.trim()).find(s=>s.startsWith(key+':'))?.match(/var\((--ynx-[a-z-]+)\)/)?.[1]);
   assert.ok(ink&&fill);
   contrast(ink,fill);
  }
 }
});
test('Yank 21 follows the current reduced motion setting when scrolling to a panel',async()=>{
 const seen=[];
 for(const reduce of [false,true]) {
  const document=mounted(),api={},state={locked:true,revision:0};
  document.defaultView={matchMedia:query=>({matches:reduce&&query==='(prefers-reduced-motion: reduce)'})};
  createRegisteredPQRestoreUI({document,api,getKeyState:()=>state}).render();
  const ui=createApprovedDesktopUI({document,api,navigate:route=>assert.equal(route,'security')});
  ui.render({initialized:false,passwordConfigured:false},state);
  document.getElementById('pq-registered-restore').scrollIntoView=opts=>seen.push(opts.behavior);
  await document.getElementById('desktop-restore-ynx').click();
 }
 assert.deepEqual(seen,['smooth','auto']);
 assert.match(layout,/@media\(prefers-reduced-motion:reduce\)[\s\S]*animation:none!important;\s*transition:none!important;\s*scroll-behavior:auto!important/);
});
