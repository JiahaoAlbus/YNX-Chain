import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import jsQR from 'jsqr';
import {ynxAddressFromEVM} from '@ynx-chain/wallet-auth';
import {createYNXEVMCompatibilityReceiveCode,resolveReceivingAddress,createReceiveCode} from '../src/receive-code.mjs';
import {createReceiveCodeUI,drawYNXEVMCompatibilityReceiveCode} from '../src/receive-code-ui.mjs';
import {createReceiveShareUI} from '../src/receive-share-ui.mjs';
import {createReceiveReadQueue} from '../src/receive-read-queue.mjs';
import {PasswordWalletVault} from '../src/password-wallet-vault.mjs';
import {createPasswordVault,closePasswordVaultSession} from '../src/password-vault-crypto.mjs';
import {createAddressResolverUI} from '../src/receive-address-resolver-ui.mjs';
import {mountDesktopReceiveDesign} from '../src/desktop-receive-design.mjs';
const canonical='0x'+'12'.repeat(20),account=ynxAddressFromEVM(canonical),selected=()=>({initialized:true,account:canonical,ynxAccount:account});
function pixels(){let data;const canvas={getContext(){data=new Uint8ClampedArray(this.width*this.height*4);return {fillStyle:'',fillRect(x,y,w,h){const c=this.fillStyle==='#002FA7'?[0,47,167,255]:[255,255,255,255];for(let r=y;r<y+h;r++)for(let col=x;col<x+w;col++)data.set(c,(r*canvas.width+col)*4);}};}};return {canvas,get data(){return data;}};}
class Element{
 constructor(tag,document){this.tagName=tag.toUpperCase();this.ownerDocument=document;this.children=[];this.dataset={};this.listeners={};this.attributes={};this.value='';this.textContent='';this.hidden=false;this.classList={add(){},remove(){},toggle(){}};}
 append(...nodes){for(const n of nodes){if(n.parentNode)n.parentNode.children=n.parentNode.children.filter(c=>c!==n);n.parentNode=this;this.children.push(n);}}
 before(...nodes){const p=this.parentNode;if(!p)return;for(const n of nodes){n.parentNode=p;p.children.splice(p.children.indexOf(this),0,n);}}
 after(...nodes){const p=this.parentNode;if(!p)return;for(const n of [...nodes].reverse()){n.parentNode=p;p.children.splice(p.children.indexOf(this)+1,0,n);}}
 setAttribute(k,v){this.attributes[k]=v;}addEventListener(k,fn){this.listeners[k]=fn;}emit(k){return this.listeners[k]?.();}closest(selector){let n=this;while(n){if(selector==='#receive-sheet'&&n.id==='receive-sheet')return n;n=n.parentNode;}return null;}
}
function dom(){const document={documentElement:{lang:'zh-Hans'},defaultView:{},createElement(tag){return new Element(tag,document);},getElementById(id){const find=n=>n.id===id?n:n.children.map(find).find(Boolean);return find(document.body);}};document.body=new Element('body',document);return document;}
function panel(){const doc=dom(),root=doc.createElement('dialog');root.id='receive-sheet';doc.body.append(root);for(const [tag,id]of [['canvas','receive-qr'],['p','receive-qr-status'],['input','receive-address'],['button','copy-receiving-link'],['button','copy-address'],['button','download-receiving-png'],['details','receive-compatibility'],['input','receive-evm-address']]){const n=doc.createElement(tag);n.id=id;root.append(n);}const p=pixels();Object.assign(doc.getElementById('receive-qr'),p.canvas);return {doc,root,canvas:doc.getElementById('receive-qr')};}
test('retry keeps the selected EVM compatibility receiving format',async()=>{
 const f=panel(),context={open:true,account,canonicalAccount:canonical,keyRevision:1};let evmCalls=0,nativeCalls=0;
 const code=await createYNXEVMCompatibilityReceiveCode(account,async()=>selected());
 f.doc.defaultView.ynxWallet={receiveCompatibilityCode:async()=>++evmCalls===1?{ok:false}:{ok:true,value:code}};
 const ui=createReceiveCodeUI({canvas:f.canvas,status:f.doc.getElementById('receive-qr-status'),getContext:()=>context,requestCode:async()=>{nativeCalls++;return{ok:true,value:await createReceiveCode(account,async()=>selected())};}});
 await ui.refreshCompatibility(account);assert.equal(f.root.dataset.receiveFormat,'evm');assert.equal(f.root.dataset.receiveState,'unavailable');
 const find=(node,cls)=>node.className===cls?node:node.children.map(child=>find(child,cls)).find(Boolean);await find(f.root,'receive-retry').emit('click');
 assert.equal(evmCalls,2);assert.equal(nativeCalls,0);assert.equal(f.root.dataset.receiveFormat,'evm');assert.equal(f.root.dataset.receiveState,'ready');assert.equal(f.doc.getElementById('receive-address').value,canonical);
});
test('actual compatibility producer decodes to exact canonical account, canonical blue/white and quiet zone >=4 modules',async()=>{
 const code=await createYNXEVMCompatibilityReceiveCode(account,async()=>selected()),p=pixels();drawYNXEVMCompatibilityReceiveCode(p.canvas,code,account,canonical);assert.equal(jsQR(p.data,p.canvas.width,p.canvas.height)?.data,canonical);
 const colors=new Set();for(let i=0;i<p.data.length;i+=4)colors.add([...p.data.slice(i,i+4)].join(','));assert.deepEqual(colors,new Set(['255,255,255,255','0,47,167,255']));
 const quiet=24;for(let y=0;y<p.canvas.height;y++)for(let x=0;x<p.canvas.width;x++)if(x<quiet||y<quiet||x>=p.canvas.width-quiet||y>=p.canvas.height-quiet)assert.deepEqual([...p.data.slice((y*p.canvas.width+x)*4,(y*p.canvas.width+x)*4+4)],[255,255,255,255]);
});
test('codec resolver round trips current selected native and EVM identities; no cross-chain or binding grant',async()=>{
 const f=await resolveReceivingAddress({address:account,direction:'ynx-to-evm',networkId:'ynx_6423-1'},async()=>selected());assert.equal(f.target,canonical);assert.equal(f.method,'same-account-encoding');const b=await resolveReceivingAddress({address:canonical,direction:'evm-to-ynx',networkId:'ynx_6423-1'},async()=>selected());assert.equal(b.target,account);assert.equal('verified' in f,false);
});
test('invalid checksum, unknown corresponding account, unsupported chain and late account changes refuse',async()=>{
 await assert.rejects(resolveReceivingAddress({address:account.slice(0,-1)+'q',direction:'ynx-to-evm',networkId:'ynx_6423-1'},async()=>selected()),{code:'RECEIVE_RESOLVER_INVALID'});
 await assert.rejects(resolveReceivingAddress({address:ynxAddressFromEVM('0x'+'34'.repeat(20)),direction:'ynx-to-evm',networkId:'ynx_6423-1'},async()=>selected()),{code:'RECEIVE_RESOLVER_UNCONFIRMED'});
 await assert.rejects(resolveReceivingAddress({address:account,direction:'ynx-to-evm',networkId:'a'.repeat(64)},async()=>selected()),{code:'RECEIVE_RESOLVER_UNSUPPORTED'});
 let reads=0;await assert.rejects(createYNXEVMCompatibilityReceiveCode(account,async()=>++reads===1?selected():{...selected(),account:'other'}));
});
test('production DOM ids present loading then ready; clear immediately removes address/code/actions',async()=>{
 const f=panel(),context={open:true,account,canonicalAccount:canonical,keyRevision:1};let release;const response=new Promise(r=>{release=r;});const ui=createReceiveCodeUI({canvas:f.canvas,status:f.doc.getElementById('receive-qr-status'),exportButton:f.doc.getElementById('download-receiving-png'),getContext:()=>context,requestCode:()=>response});const pending=ui.refresh(account);assert.equal(f.root.dataset.receiveState,'loading');assert.equal(f.doc.getElementById('copy-address').disabled,true);assert.equal(f.doc.getElementById('receive-address').value,'');release({ok:true,value:await createReceiveCode(account,async()=>selected())});await pending;assert.equal(f.root.dataset.receiveState,'ready');assert.equal(f.doc.getElementById('receive-address').value,account);ui.clear();assert.equal(f.canvas.hidden,true);assert.equal(f.doc.getElementById('copy-address').disabled,true);assert.equal(f.doc.getElementById('receive-address').value,'');
});
test('missing compatibility IPC never displays a speculative EVM QR and native format remains retryable',async()=>{
 const f=panel(),context={open:true,account,canonicalAccount:canonical,keyRevision:1},status=f.doc.getElementById('receive-qr-status');const ui=createReceiveCodeUI({canvas:f.canvas,status,getContext:()=>context,requestCode:async()=>({ok:true,value:await createReceiveCode(account,async()=>selected())})});await ui.refresh(account);await ui.refreshCompatibility(account);assert.equal(f.root.dataset.receiveFormat,'evm');assert.equal(f.root.dataset.receiveState,'unavailable');assert.equal(f.canvas.hidden,true);assert.equal(f.doc.getElementById('copy-address').disabled,true);await ui.refresh(account);assert.equal(f.root.dataset.receiveFormat,'ynx');assert.equal(f.root.dataset.receiveState,'ready');
});
test('explicit compatibility displays genuine producer output only; key revision drift cannot paint',async()=>{
 const f=panel(),context={open:true,account,canonicalAccount:canonical,keyRevision:1};f.doc.defaultView.ynxWallet={receiveCompatibilityCode:async()=>({ok:true,value:await createYNXEVMCompatibilityReceiveCode(account,async()=>selected())})};const ui=createReceiveCodeUI({canvas:f.canvas,status:f.doc.getElementById('receive-qr-status'),getContext:()=>context,requestCode:async()=>{const value=await createReceiveCode(account,async()=>selected());context.keyRevision++;return {ok:true,value};}});await ui.refreshCompatibility(account);assert.equal(f.doc.getElementById('receive-address').value,canonical);await ui.refresh(account);assert.equal(f.canvas.hidden,true);assert.equal(f.doc.getElementById('copy-address').disabled,true);
});
test('loading/error presentation cannot enter copy IPC; format switch retires queued clipboard output',async()=>{
 let presentation={ready:false,format:'ynx'},requests=0,writes=0,release;const ui=createReceiveShareUI({getPresentation:()=>presentation,getContext:()=>({open:true,account,keyRevision:1}),requestCode:async()=>{requests++;return new Promise(r=>{release=r;});},writeClipboard:async()=>{writes++;},report(){}});await ui.copyAddress();assert.equal(requests,0);presentation={ready:true,format:'ynx'};const p=ui.copyAddress();presentation={ready:true,format:'evm'};release({ok:true,value:await createReceiveCode(account,async()=>selected())});await p;assert.equal(writes,0);
});
test('Resolver UI uses normal API, rechecks before copying and discards late output on context change',async()=>{
 const doc=dom(),root=doc.createElement('section');doc.body.append(root);let context={open:true,account:canonical,nativeAccount:account,keyRevision:1,networkId:'ynx_6423-1'},queries=0;const copies=[];const ui=createAddressResolverUI({root,getContext:()=>context,api:{resolveReceivingAddress:async input=>{queries++;return {ok:true,value:await resolveReceivingAddress(input,async()=>selected())};}},writeClipboard:async value=>copies.push(value)});ui.input.value=account;ui.input.emit('input');await ui.resolve();assert.equal(root.dataset.resolverState,'ready');await ui.copyTarget();assert.equal(queries,2);assert.deepEqual(copies,[canonical]);let release;const pending=createAddressResolverUI({root:doc.createElement('section'),getContext:()=>context,api:{resolveReceivingAddress:()=>new Promise(r=>{release=r;})},writeClipboard:async value=>copies.push(value)});pending.input.value=account;pending.input.emit('input');const request=pending.resolve();context={...context,keyRevision:2};release({ok:true,value:{source:account,target:canonical,direction:'ynx-to-evm',networkId:'ynx_6423-1',canonicalOwner:canonical,method:'same-account-encoding'}});await request;await pending.copyTarget();assert.equal(copies.length,1);
});
test('Resolver waits for the original physical lookup before starting a later edited request',async()=>{
 const doc=dom(),root=doc.createElement('section'),pending=[];
 const context={open:true,account:canonical,nativeAccount:account,keyRevision:1,networkId:'ynx_6423-1'};
 const ui=createAddressResolverUI({root,getContext:()=>context,api:{resolveReceivingAddress:input=>new Promise(resolve=>pending.push({input,resolve}))}});
 ui.input.value=account;ui.input.emit('input');const first=ui.resolve();
 ui.input.value=canonical;ui.input.emit('input');const second=ui.resolve();
 assert.equal(pending.length,1,'editing must not create another physical lookup while the first is in flight');
 pending[0].resolve({ok:true,value:await resolveReceivingAddress(pending[0].input,async()=>selected())});await first;
 await new Promise(resolve=>setImmediate(resolve));assert.equal(pending.length,2);
 pending[1].resolve({ok:true,value:await resolveReceivingAddress(pending[1].input,async()=>selected())});await second;
 assert.equal(root.dataset.resolverState,'ready');
 const result=root.children.find(n=>n.tagName==='DL');assert.equal(result.children[1].children[1].textContent,account);
});
test('Resolver supersedes an edited waiter and resumes only after the original lookup fails',async()=>{
 const doc=dom(),root=doc.createElement('section'),pending=[];
 const context={open:true,account:canonical,nativeAccount:account,keyRevision:1,networkId:'ynx_6423-1'};
 const ui=createAddressResolverUI({root,getContext:()=>context,api:{resolveReceivingAddress:input=>new Promise((resolve,reject)=>pending.push({input,resolve,reject}))}});
 ui.input.value=account;ui.input.emit('input');const first=ui.resolve();
 ui.input.value=canonical;ui.input.emit('input');const second=ui.resolve();
 ui.input.value=account;ui.input.emit('input');const latest=ui.resolve();
 assert.equal(pending.length,1);pending[0].reject(Error('unavailable'));await Promise.all([first,second]);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(pending.length,2);
 pending[1].resolve({ok:true,value:await resolveReceivingAddress(pending[1].input,async()=>selected())});await latest;
 assert.equal(root.dataset.resolverState,'ready');
 assert.equal(root.children.find(n=>n.tagName==='DL').children[1].children[1].textContent,canonical);
});
test('Resolver timeout retains the physical read and permits a fresh lookup only after it settles',async()=>{
 const doc=dom();doc.documentElement.lang='en';const root=doc.createElement('section'),pending=[],timers=[];
 const context={open:true,account:canonical,nativeAccount:account,keyRevision:1,networkId:'ynx_6423-1'};
 const ui=createAddressResolverUI({root,getContext:()=>context,api:{resolveReceivingAddress:input=>new Promise(resolve=>pending.push({input,resolve}))},schedule:fn=>{const timer={fn};timers.push(timer);return timer;},cancel:()=>{}});
 ui.input.value=account;ui.input.emit('input');const first=ui.resolve();timers[0].fn();await first;
 assert.match(root.children.find(n=>n.id==='receive-resolver-status').textContent,/may still be running/);
 const second=ui.resolve();assert.equal(pending.length,1);timers[1].fn();await second;assert.equal(pending.length,1);
 pending[0].resolve({ok:true,value:await resolveReceivingAddress(pending[0].input,async()=>selected())});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(root.dataset.resolverState,'unconfirmed');
 const fresh=ui.resolve();assert.equal(pending.length,2);pending[1].resolve({ok:true,value:await resolveReceivingAddress(pending[1].input,async()=>selected())});await fresh;
 assert.equal(root.dataset.resolverState,'ready');
});
test('Resolver never reports copied when the current clipboard write was skipped',async()=>{
 const doc=dom();doc.documentElement.lang='en';const root=doc.createElement('section');let calls=0;
 const ui=createAddressResolverUI({root,getContext:()=>({open:true,account:canonical,nativeAccount:account,keyRevision:1,networkId:'ynx_6423-1'}),api:{resolveReceivingAddress:async input=>({ok:true,value:await resolveReceivingAddress(input,async()=>selected())})},writeClipboard:async()=>{calls++;return false;}});
 ui.input.value=account;ui.input.emit('input');await ui.resolve();await ui.copyTarget();assert.equal(calls,1);
 assert.match(root.children.find(n=>n.id==='receive-resolver-status').textContent,/Clipboard unavailable/);
});
test('Resolver refuses a same-shaped reply bound to another account',async()=>{
 const doc=dom(),root=doc.createElement('section'),other='0x'+'34'.repeat(20),copies=[];
 const ui=createAddressResolverUI({root,getContext:()=>({open:true,account:canonical,nativeAccount:account,keyRevision:1,networkId:'ynx_6423-1'}),api:{resolveReceivingAddress:async input=>({ok:true,value:{source:input.address,target:other,direction:input.direction,networkId:'ynx_6423-1',canonicalOwner:other,method:'same-account-encoding'}})},writeClipboard:async v=>copies.push(v)});
 ui.input.value=account;ui.input.emit('input');await ui.resolve();assert.equal(root.dataset.resolverState,'unconfirmed');assert.equal(root.children.find(n=>n.tagName==='DL').children[1].children[1].textContent,'—');await ui.copyTarget();assert.deepEqual(copies,[]);
});
test('Resolver requires the returned EVM target to equal the selected original owner',async()=>{
 const doc=dom(),root=doc.createElement('section'),other='0x'+'34'.repeat(20);const ui=createAddressResolverUI({root,getContext:()=>({open:true,account:canonical,nativeAccount:account,keyRevision:1,networkId:'ynx_6423-1'}),api:{resolveReceivingAddress:async input=>({ok:true,value:{source:input.address,target:other,direction:input.direction,networkId:'ynx_6423-1',canonicalOwner:canonical,method:'same-account-encoding'}})}});
 ui.input.value=account;ui.input.emit('input');await ui.resolve();assert.equal(root.dataset.resolverState,'unconfirmed');assert.equal(root.children.find(n=>n.tagName==='DL').children[1].children[1].textContent,'—');
});
test('Resolver refuses a foreign native target for the selected EVM account',async()=>{
 const doc=dom(),root=doc.createElement('section'),other=ynxAddressFromEVM('0x'+'34'.repeat(20));const ui=createAddressResolverUI({root,getContext:()=>({open:true,account:canonical,nativeAccount:account,keyRevision:1,networkId:'ynx_6423-1'}),api:{resolveReceivingAddress:async input=>({ok:true,value:{source:input.address,target:other,direction:input.direction,networkId:'ynx_6423-1',canonicalOwner:canonical,method:'same-account-encoding'}})}});
 ui.input.value=canonical;ui.input.emit('input');await ui.resolve();assert.equal(root.dataset.resolverState,'unconfirmed');assert.equal(root.children.find(n=>n.tagName==='DL').children[1].children[1].textContent,'—');
});
test('Resolver preserves the selected original account in EVM to YNX conversion',async()=>{
 const doc=dom(),root=doc.createElement('section'),copies=[];const ui=createAddressResolverUI({root,getContext:()=>({open:true,account:canonical,nativeAccount:account,keyRevision:1,networkId:'ynx_6423-1'}),api:{resolveReceivingAddress:async input=>({ok:true,value:await resolveReceivingAddress(input,async()=>selected())})},writeClipboard:async value=>copies.push(value)});
 ui.input.value=canonical;ui.input.emit('input');await ui.resolve();assert.equal(root.dataset.resolverState,'ready');await ui.copyTarget();assert.deepEqual(copies,[account]);
});
test('Resolver UI missing real callee keeps unknown target unavailable instead of accepting examples',async()=>{
 const doc=dom(),root=doc.createElement('section'),ui=createAddressResolverUI({root,api:{},getContext:()=>({open:true,account:canonical,nativeAccount:account,keyRevision:1,networkId:'ynx_6423-1'})});ui.input.value=account;ui.input.emit('input');await ui.resolve();assert.equal(root.dataset.resolverState,'unconfirmed');const result=root.children.find(n=>n.tagName==='DL');assert.equal(result.children[1].children[1].textContent,'—');
});
test('Resolver distinct invalid and unsupported responses never enable a speculative target',async()=>{
 for(const [code,expected]of [['RECEIVE_RESOLVER_INVALID','invalid'],['RECEIVE_RESOLVER_UNSUPPORTED','unsupported']]){const doc=dom(),root=doc.createElement('section'),ui=createAddressResolverUI({root,api:{resolveReceivingAddress:async()=>({ok:false,error:{code}})},getContext:()=>({open:true,account:canonical,nativeAccount:account,keyRevision:1,networkId:'ynx_6423-1'})});ui.input.value=account;ui.input.emit('input');await ui.resolve();assert.equal(root.dataset.resolverState,expected);assert.equal(root.children.find(n=>n.tagName==='DL').children[1].children[1].textContent,'—');}
});
test('compatibility receiving QR refuses an EVM address from another selected account',async()=>{
 const f=panel(),other='0x'+'34'.repeat(20),otherNative=ynxAddressFromEVM(other),foreign=await createYNXEVMCompatibilityReceiveCode(otherNative,async()=>({initialized:true,account:other,ynxAccount:otherNative}));
 f.doc.defaultView.ynxWallet={receiveCompatibilityCode:async()=>({ok:true,value:{...foreign,nativeAccount:account}})};
 const ui=createReceiveCodeUI({canvas:f.canvas,status:f.doc.getElementById('receive-qr-status'),getContext:()=>({open:true,account,canonicalAccount:canonical,keyRevision:1}),requestCode:async()=>({ok:true,value:await createReceiveCode(account,async()=>selected())})});
 await ui.refreshCompatibility(account);assert.equal(f.root.dataset.receiveState,'unavailable');assert.equal(f.canvas.hidden,true);assert.equal(f.doc.getElementById('copy-address').disabled,true);
});
test('late compatibility QR cannot publish after the selected EVM account changes',async()=>{
 const f=panel(),context={open:true,account,canonicalAccount:canonical,keyRevision:1};let release;f.doc.defaultView.ynxWallet={receiveCompatibilityCode:()=>new Promise(resolve=>release=resolve)};
 const ui=createReceiveCodeUI({canvas:f.canvas,status:f.doc.getElementById('receive-qr-status'),getContext:()=>context,requestCode:async()=>assert.fail()});const pending=ui.refreshCompatibility(account);
 const value=await createYNXEVMCompatibilityReceiveCode(account,async()=>selected());context.canonicalAccount='0x'+'34'.repeat(20);release({ok:true,value});await pending;
 assert.equal(f.canvas.hidden,true);assert.equal(f.doc.getElementById('copy-address').disabled,true);
});
test('compatibility receiving copy refuses an EVM address from another selected account',async()=>{
 const previous=globalThis.window,writes=[];globalThis.window={ynxWallet:{receiveCompatibilityCode:async()=>({ok:true,value:{nativeAccount:account,account:'0x'+'34'.repeat(20),format:'evm',chainId:'ynx_6423-1',asset:'YNXT',payload:'0x'+'34'.repeat(20)}})}};
 try{const ui=createReceiveShareUI({getPresentation:()=>({ready:true,format:'evm'}),getContext:()=>({open:true,account,canonicalAccount:canonical,keyRevision:1}),requestCode:()=>assert.fail(),writeClipboard:async v=>writes.push(v),report(){}});await ui.copyAddress();assert.deepEqual(writes,[]);}finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});
test('explicit EVM Receive shares only the genuine current compatibility address and no native URI',async()=>{
 const previous=globalThis.window,writes=[];globalThis.window={ynxWallet:{receiveCompatibilityCode:async()=>({ok:true,value:await createYNXEVMCompatibilityReceiveCode(account,async()=>selected())})}};
 try{const ui=createReceiveShareUI({getPresentation:()=>({ready:true,format:'evm'}),getContext:()=>({open:true,account,canonicalAccount:canonical,keyRevision:1}),requestCode:()=>{assert.fail('Native URI must not be shared in EVM format');},writeClipboard:async v=>writes.push(v),report(){}});await ui.copyAddress();await ui.copyLink();assert.deepEqual(writes,[canonical,canonical]);}finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});

test('Resolver language refresh keeps current input, validated target and query count',async()=>{
 const doc=dom();doc.documentElement.lang='en';const root=doc.createElement('section');let queries=0;
 const ui=createAddressResolverUI({root,getContext:()=>({open:true,account:canonical,nativeAccount:account,keyRevision:1,networkId:'ynx_6423-1'}),api:{resolveReceivingAddress:async input=>{queries++;return {ok:true,value:await resolveReceivingAddress(input,async()=>selected())};}}});
 ui.input.value=account;ui.input.emit('input');await ui.resolve();const result=root.children.find(n=>n.tagName==='DL'),status=root.children.find(n=>n.id==='receive-resolver-status'),actions=root.children.find(n=>n.className==='resolver-actions');
 assert.equal(root.children[0].textContent,'Address format conversion');doc.documentElement.lang='zh-Hans';ui.refreshLanguage();
 assert.equal(root.children[0].textContent,'地址格式转换');assert.equal(status.textContent,'地址格式与当前所选账户一致。');assert.equal(result.children[3].children[1].textContent,'同账户可逆编码');assert.equal(actions.children[1].disabled,false);
 assert.equal(ui.input.value,account);assert.equal(result.children[1].children[1].textContent,canonical);assert.equal(queries,1);assert.equal(root.dataset.resolverState,'ready');
 doc.documentElement.lang='en';ui.refreshLanguage();assert.equal(status.textContent,'Address format and selected account match.');assert.equal(result.children[3].children[1].textContent,'Same-account reversible encoding');assert.equal(queries,1);
 ui.input.value='bad';ui.input.emit('input');doc.documentElement.lang='zh-Hans';ui.refreshLanguage();assert.equal(status.textContent,'无法识别地址格式，请检查完整地址。');assert.equal(actions.children[1].disabled,true);assert.equal(result.children[1].children[1].textContent,'—');assert.equal(queries,1);
});
test('timed-out same-account Receive shows waiting and permits retry after physical failure in both languages',async()=>{
 for(const language of ['en','zh-Hans']){
  const f=panel();f.doc.documentElement.lang=language;const status=f.doc.getElementById('receive-qr-status'),context={open:true,account,canonicalAccount:canonical,keyRevision:1},timers=[];let reject,calls=0;
  const valid=await createReceiveCode(account,async()=>selected());const ui=createReceiveCodeUI({canvas:f.canvas,status,exportButton:f.doc.getElementById('download-receiving-png'),getContext:()=>context,requestCode:()=>++calls===1?new Promise((_,fail)=>{reject=fail;}):Promise.resolve({ok:true,value:valid}),schedule:fn=>(timers.push(fn),fn),cancel:()=>{}});
  const first=ui.refresh(account);timers.at(-1)();await first;assert.equal(f.root.dataset.receiveState,'waiting');const find=(node,cls)=>node.className===cls?node:node.children.map(child=>find(child,cls)).find(Boolean);const placeholder=find(f.root,'receive-code-placeholder'),retry=find(f.root,'receive-retry');assert.match(placeholder.children[1].textContent,language==='en'?/still.*running/:/仍在进行/);assert.equal(retry.hidden,false);assert.equal(f.doc.getElementById('copy-address').disabled,true);const waiting=ui.refresh(account);timers.at(-1)();await waiting;assert.equal(calls,1);assert.equal(f.root.dataset.receiveState,'waiting');
  reject(Error('PUBLIC late failure'));await new Promise(r=>setImmediate(r));await ui.refresh(account);assert.equal(calls,2);assert.equal(f.root.dataset.receiveState,'ready');assert.equal(f.canvas.hidden,false);assert.equal(f.doc.getElementById('copy-address').disabled,false);
 }
});
test('format change waits for the earlier physical read and starts a fresh bound compatibility read',async()=>{
 const f=panel(),context={open:true,account,canonicalAccount:canonical,keyRevision:3};let release,nativeCalls=0,evmCalls=0;const old=new Promise(r=>{release=r;});f.doc.defaultView.ynxWallet={receiveCompatibilityCode:async selectedAccount=>{evmCalls++;assert.equal(selectedAccount,account);return{ok:true,value:await createYNXEVMCompatibilityReceiveCode(account,async()=>selected())};}};
 const ui=createReceiveCodeUI({canvas:f.canvas,status:f.doc.getElementById('receive-qr-status'),exportButton:f.doc.getElementById('download-receiving-png'),getContext:()=>context,requestCode:()=>{nativeCalls++;return old;}});const first=ui.refresh(account),second=ui.refreshCompatibility(account);assert.equal(nativeCalls,1);assert.equal(evmCalls,0);assert.equal(f.root.dataset.receiveState,'waiting');release({ok:true,value:await createReceiveCode(account,async()=>selected())});await Promise.all([first,second]);assert.equal(evmCalls,1);assert.equal(f.root.dataset.receiveState,'ready');assert.equal(f.root.dataset.receiveFormat,'evm');assert.equal(f.doc.getElementById('receive-address').value,canonical);
});
test('receiving copy format change waits and copies only a fresh compatibility response',async()=>{
 const previous=globalThis.window,writes=[];let release,format='ynx',nativeCalls=0,evmCalls=0;const old=new Promise(r=>{release=r;});globalThis.window={ynxWallet:{receiveCompatibilityCode:async selectedAccount=>{evmCalls++;assert.equal(selectedAccount,account);return{ok:true,value:await createYNXEVMCompatibilityReceiveCode(account,async()=>selected())};}}};
 try{const ui=createReceiveShareUI({getPresentation:()=>({ready:true,format}),getContext:()=>({open:true,account,canonicalAccount:canonical,keyRevision:1}),requestCode:()=>{nativeCalls++;return old;},writeClipboard:async value=>writes.push(value),report(){}});const first=ui.copyLink();format='evm';const second=ui.copyAddress();assert.equal(nativeCalls,1);assert.equal(evmCalls,0);release({ok:true,value:await createReceiveCode(account,async()=>selected())});await Promise.all([first,second]);assert.equal(evmCalls,1);assert.deepEqual(writes,[canonical]);}finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});
test('QR refresh and copy use one same-account physical reader without reusing a stale result',async()=>{
 const f=panel(),context={open:true,account,canonicalAccount:canonical,keyRevision:1},writes=[],queue=createReceiveReadQueue(),valid=await createReceiveCode(account,async()=>selected());let release,calls=0;const held=new Promise(r=>{release=r;}),request=()=>++calls===2?held:Promise.resolve({ok:true,value:valid});
 const qr=createReceiveCodeUI({canvas:f.canvas,status:f.doc.getElementById('receive-qr-status'),getContext:()=>context,requestCode:request,readQueue:queue});await qr.refresh(account);
 const share=createReceiveShareUI({getPresentation:()=>({ready:f.root.dataset.receiveState==='ready',format:f.root.dataset.receiveFormat}),getContext:()=>context,requestCode:request,writeClipboard:async value=>writes.push(value),report(){},readQueue:queue});const copy=share.copyLink();const refresh=qr.refresh(account);assert.equal(calls,2,'QR must not enter while copy owns the same physical source');release({ok:true,value:valid});await Promise.all([copy,refresh]);assert.equal(calls,3,'QR performs a new identity read after the original finishes');assert.deepEqual(writes,[],'a copy from the retired view must remain silent');assert.equal(f.root.dataset.receiveState,'ready');
});
test('PUBLIC normal QR and copy share one real serialized vault status reader',async()=>{
 const made=await createPasswordVault({password:'PUBLIC control password',accounts:[{secretHex:'1'.padStart(64,'0')}]});closePasswordVaultSession(made.session);const text=JSON.stringify(made.vault),native=made.vault.accounts[0].ynxAccount,owner=made.vault.activeAccount;let hold=false,entered,release,starts=0,reads=0;const ready=new Promise(r=>{entered=r;}),gate=new Promise(r=>{release=r;});
 const files={async read(){reads++;if(hold){hold=false;entered();await gate;}return{text,digest:'a'.repeat(64)};},async exists(){return false;}};const vault=new PasswordWalletVault({filePath:'/PUBLIC/no-wallet-file',authorization:{},fileStore:files,nativePQCustody:{}}),f=panel(),context={open:true,account:native,canonicalAccount:owner,keyRevision:1},queue=createReceiveReadQueue(),writes=[];const request=async expected=>{starts++;return{ok:true,value:await createReceiveCode(expected,()=>vault.status())};};
 const qr=createReceiveCodeUI({canvas:f.canvas,status:f.doc.getElementById('receive-qr-status'),getContext:()=>context,requestCode:request,readQueue:queue});await qr.refresh(native);assert.equal(starts,1);hold=true;
 const share=createReceiveShareUI({getPresentation:()=>({ready:f.root.dataset.receiveState==='ready',format:f.root.dataset.receiveFormat}),getContext:()=>context,requestCode:request,writeClipboard:async value=>writes.push(value),report(){},readQueue:queue});const copy=share.copyLink();await ready;const refresh=qr.refresh(native);assert.equal(starts,2,'QR must not queue another vault status while same-account copy remains in flight');release();await Promise.all([copy,refresh]);assert.equal(starts,3);assert.equal(reads,6);assert.deepEqual(writes,[]);assert.equal(f.root.dataset.receiveState,'ready');
});
test('normal renderer shares the receive queue across QR and clipboard IPC consumers',async()=>{
 const renderer=await readFile(new URL('../src/renderer.js',import.meta.url),'utf8'),preload=await readFile(new URL('../src/preload.cjs',import.meta.url),'utf8'),main=await readFile(new URL('../src/main.mjs',import.meta.url),'utf8');assert.match(renderer,/const receiveReadQueue=createReceiveReadQueue\(\)/);assert.equal((renderer.match(/readQueue:receiveReadQueue/g)??[]).length,2);assert.match(preload,/receiveCode: account => ipcRenderer\.invoke\("wallet:receive-code", account\)/);assert.match(main,/createReceiveCode\(expectedAccount, \(\) => walletAuthority\.accountStatus\(\)\)/);assert.match(main,/createYNXEVMCompatibilityReceiveCode\(expectedAccount, \(\) => walletAuthority\.accountStatus\(\)\)/);
});

test('live language changes preserve ready account and update receive controls',()=>{
 const f=panel();let notify,requests=0;f.doc.defaultView.MutationObserver=class{constructor(fn){notify=fn}observe(){}};f.doc.documentElement.lang='en';
 const ui=mountDesktopReceiveDesign({canvas:f.canvas,onRetry(){requests++},onCompatibility(){requests++},onNative(){requests++}});
 const address='PUBLIC-original';ui.format('evm');ui.state('ready',address);
 const find=(root,cls)=>root.className===cls?root:root.children.map(n=>find(n,cls)).find(Boolean);
 assert.equal(find(f.root,'receive-network-label').textContent,'YNXT · YNX Testnet · EVM');
 f.doc.documentElement.lang='zh-Hans';notify();
 assert.equal(find(f.root,'receive-network-label').textContent,'YNXT · YNX 测试网 · EVM');
 assert.equal(find(f.root,'receive-network-warning').textContent,'仅接收 YNX 测试网资产；发送前请核对网络。');
 assert.equal(f.doc.getElementById('receive-address').value,address);assert.equal(requests,0);assert.equal(f.root.dataset.receiveState,'ready');
 assert.equal(f.doc.getElementById('copy-receiving-link').textContent,'复制 EVM 地址');
 ui.state('waiting');f.doc.documentElement.lang='en';notify();
 assert.equal(find(f.root,'receive-code-placeholder').children[1].textContent,'Earlier receiving request may still be running.');
 assert.equal(f.doc.getElementById('receive-address').value,'');assert.equal(f.doc.getElementById('copy-address').disabled,true);assert.equal(requests,0);
});

test('balance shortcut only appears for a ready native address on the local ledger, and clear removes the old address immediately',()=>{
 const f=panel(),button=f.doc.createElement('button');button.id='check-receive-balance';button.hidden=true;f.root.append(button);
 let calls=0;const unexpected=()=>calls++;
 const presentation=mountDesktopReceiveDesign({canvas:f.canvas,onRetry:unexpected,onCompatibility:unexpected,onNative:unexpected});
 presentation.format('ynx');presentation.state('ready',account);assert.equal(button.hidden,true);
 f.doc.body.dataset.localLedger='true';
 for(const state of ['loading','waiting','unavailable']){
  presentation.state('ready',account);assert.equal(button.hidden,false);assert.equal(button.textContent,'回首页核对余额');
  presentation.state(state);assert.equal(button.hidden,true);assert.equal(f.doc.getElementById('receive-address').value,'');
  assert.equal(f.doc.getElementById('copy-address').disabled,true);
 }
 presentation.format('evm');presentation.state('ready',canonical);assert.equal(button.hidden,true);
 assert.equal(calls,0);
});
