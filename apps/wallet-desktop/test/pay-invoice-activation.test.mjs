import {isWalletClientReturn,consumeWalletClientReturn} from '../src/wallet-client-return.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {extractYNXWalletProtocolUrl,parsePayInvoiceActivation} from '../src/protocol-activation.mjs';
import {installPayInvoiceActivationUI} from '../src/pay-invoice-activation-ui.mjs';
import {mountDesktopPayUI} from '../src/wallet-pay-ui.mjs';

const id='inv_'+'a'.repeat(20),link='ynxpay://invoice/'+id;
test('only the exact Pay invoice route enters protocol dispatch',()=>{
 assert.equal(parsePayInvoiceActivation(link),id);assert.equal(extractYNXWalletProtocolUrl(['wallet',link]),link);
 for(const value of [link+'?x=1',link+'#x',link+'/',link+'\n',link+'\u2028',link.toUpperCase(),'ynxpay://user@invoice/'+id,'ynxpay://invoice/'+id+'%00','ynxpay://invoice/other','https://pay.ynxweb4.com/invoice/'+id]){assert.equal(parsePayInvoiceActivation(value),null);assert.equal(extractYNXWalletProtocolUrl(['wallet',value]),null);}
 assert.equal(extractYNXWalletProtocolUrl(['wallet','ynxwallet://authorize?request=x']),'ynxwallet://authorize?request=x');
});
test('incoming invoice requires explicit selection, preserves active drafts and never pays',()=>{
 const events=[],nodes=[],state={account:'PUBLIC-account',locked:false},api={onPayInvoiceLink(fn){this.receive=fn}},doc={body:{append(node){nodes.push(node)}},createElement(){return {children:[],hidden:false,textContent:'',addEventListener(name,fn){this[name]=fn},append(...items){this.children.push(...items)}}}};
 let draft='',open=false;const ui=installPayInvoiceActivationUI({document:doc,api,getContext:()=>state,canOpen:()=>!open&&!draft,openReference:value=>{events.push(value);draft=value;open=true;return true;}});
 assert.equal(nodes[0].hidden,true);api.receive(id);assert.equal(nodes[0].hidden,false);assert.deepEqual(events,[]);
 const [message,choose,discard]=nodes[0].children;assert.match(message.textContent,/unverified/i);
 state.locked=true;choose.click();assert.deepEqual(events,[]);state.locked=false;state.authenticating=true;choose.click();assert.deepEqual(events,[]);state.authenticating=false;draft='existing';choose.click();assert.equal(draft,'existing');assert.deepEqual(events,[]);
 draft='';choose.click();assert.deepEqual(events,[id]);assert.equal(draft,id);assert.equal(nodes[0].hidden,true);
 api.receive(id);api.receive('inv_'+'b'.repeat(20));assert.match(message.textContent,/already waiting/i);discard.click();assert.equal(nodes[0].hidden,true);assert.deepEqual(events,[id]);ui.dispose();api.receive(id);assert.equal(nodes[0].hidden,true);
});
test('actual Main and preload route only the identifier and do not invoke authorization',async()=>{
 const main=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8'),start=main.indexOf('async function handleCallback(rawValue)'),end=main.indexOf('\nasync function changeActiveAccount(',start);assert.ok(start>=0&&end>start);
 const sent=[],listeners=new Map();let auth=0,shown=0,focused=0,exposed;
 const handle=runInNewContext(main.slice(start,end)+';handleCallback;', {isWalletClientReturn,consumeWalletClientReturn,parsePayInvoiceActivation,mainWindow:{isDestroyed:()=>false,show(){shown++},focus(){focused++},webContents:{send:(...args)=>sent.push(args)}},authorizationController:{receive(){auth++;throw Error('MUST_NOT_AUTHORIZE')}},parseWalletConnectActivation(){auth++;throw Error('MUST_NOT_PAIR')}});
 await handle(link);await handle(link+'?x=1');assert.deepEqual(sent,[['wallet:pay-invoice-link',id]]);assert.equal(auth,0);assert.equal(shown,1);assert.equal(focused,1);
 runInNewContext(readFileSync(new URL('../src/preload.cjs',import.meta.url),'utf8'),{require:()=>({contextBridge:{exposeInMainWorld:(_name,value)=>{exposed=value}},ipcRenderer:{on:(name,fn)=>listeners.set(name,fn),invoke(){throw Error('MUST_NOT_INVOKE')}}})});
 const received=[];exposed.onPayInvoiceLink(value=>received.push(value));listeners.get('wallet:pay-invoice-link')({},id);assert.deepEqual(received,[id]);
 const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url)));assert.ok(pkg.build.protocols.some(item=>item.schemes.includes('ynxpay')));assert.ok(pkg.build.protocols.some(item=>item.schemes.includes('ynxwallet')));
 assert.match(main,/app\.on\("open-url"/);assert.match(main,/app\.on\("second-instance"/);assert.match(main,/setAsDefaultProtocolClient\("ynxpay"\)/);
});
test('actual OS activation handlers retain cold links and dispatch warm links',()=>{
 const main=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8'),start=main.indexOf('app.on("open-url"'),end=main.indexOf('\nif (singleInstanceLock) app.whenReady()',start);assert.ok(start>=0&&end>start);
 const handlers=new Map(),queued=[],handled=[];let ready=false,prevented=0;
 const context={app:{on:(name,fn)=>handlers.set(name,fn),requestSingleInstanceLock:()=>true,quit(){throw Error('MUST_NOT_QUIT')}},extractYNXWalletProtocolUrl,queueStartupProtocolUrl:value=>queued.push(value),handleCallback:value=>handled.push(value),mainWindow:null};
 Object.defineProperty(context,'protocolReady',{get:()=>ready});runInNewContext(main.slice(start,end),context);
 handlers.get('open-url')({preventDefault(){prevented++}},link);assert.deepEqual(queued,[link]);assert.deepEqual(handled,[]);assert.equal(prevented,1);
 ready=true;handlers.get('second-instance')({},['wallet',link]);assert.deepEqual(handled,[link]);handlers.get('second-instance')({},['wallet',link+'?x=1']);assert.deepEqual(handled,[link]);
});
test('mounted Wallet Pay opens the same reference only after explicit choice',async()=>{
 const nodes=new Map(),calls=[],state={account:'PUBLIC',keyRevision:1,locked:false,authenticating:false};let receiver;
 const element=()=>({children:[],handlers:{},value:'',textContent:'',open:false,hidden:false,addEventListener(name,fn){this.handlers[name]=fn},append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x},setAttribute(){},focus(){},showModal(){this.open=true},close(){this.open=false},cloneNode(){return element()},replaceWith(){}});
 const body=element(),get=selector=>{if(!nodes.has(selector))nodes.set(selector,element());return nodes.get(selector)},doc={body,createElement:element,querySelector:get,querySelectorAll:()=>get('#protected-pay-sheet').open?[get('#protected-pay-sheet')]:[]};
 const api={onSecurityState(){},onAccountStatus(){},onPayInvoiceLink(fn){receiver=fn},payCancel:async()=>{calls.push('cancel');return {ok:true}},payStatus:async()=>{calls.push('status');return {ok:true,value:{available:false,paymentAuthorized:false}}},payReview(){calls.push('review');},payAction(){calls.push('action');},payRestore(){calls.push('restore');}};
 mountDesktopPayUI({document:doc,api,getContext:()=>state});receiver(id);assert.deepEqual(calls,[]);const panel=body.children[0],choose=panel.children[1],reference=get('#protected-pay-reference');assert.equal(panel.hidden,false);
 reference.value='original-draft';choose.handlers.click();assert.equal(reference.value,'original-draft');assert.deepEqual(calls,[]);reference.value='';choose.handlers.click();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(get('#protected-pay-sheet').open,true);assert.equal(reference.value,id);assert.equal(panel.hidden,true);assert.deepEqual(calls,['cancel','status']);assert.equal(calls.includes('review'),false);assert.equal(calls.includes('action'),false);
});
test('opening a linked invoice retains an existing UNKNOWN and does not request review',async()=>{
 const nodes=new Map(),calls=[],state={account:'PUBLIC',keyRevision:1,locked:false};let receiver;
 const element=()=>({children:[],handlers:{},value:'',textContent:'',open:false,hidden:false,addEventListener(name,fn){this.handlers[name]=fn},append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x},setAttribute(){},focus(){},showModal(){this.open=true},close(){this.open=false},cloneNode(){return element()},replaceWith(){}});
 const body=element(),get=selector=>{if(!nodes.has(selector))nodes.set(selector,element());return nodes.get(selector)},doc={body,createElement:element,querySelector:get,querySelectorAll:()=>get('#protected-pay-sheet').open?[get('#protected-pay-sheet')]:[]};
 const original={account:'PUBLIC',hash:null,signingUnknown:true,status:'transfer_unconfirmed',checkpointVerified:false,settlementVerified:false,settlementAttempted:false,broadcastAttempted:false,consensusFinality:false};
 const api={onSecurityState(){},onAccountStatus(){},onPayInvoiceLink(fn){receiver=fn},payCancel:async()=>({ok:true}),payStatus:async()=>({ok:true,value:{available:true,paymentAuthorized:false}}),payRestore:async()=>{calls.push('restore');return {ok:true,value:{kind:'original',original}}},payReview(){calls.push('review')},payAction(){calls.push('action')}};
 mountDesktopPayUI({document:doc,api,getContext:()=>state});receiver(id);body.children[0].children[1].handlers.click();for(let i=0;i<20&&!calls.includes('restore');i++)await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls,['restore']);assert.equal(get('#protected-pay-reference').value,id);assert.equal(get('#protected-pay-reference').disabled,true);assert.equal(get('#protected-pay-review').disabled,true);assert.match(get('#protected-pay-facts').children[0].textContent,/unknown/i);
});

test('reserved Wallet return never becomes a DApp, Pay or approval request',async()=>{
  const main=readFileSync(new URL('../src/main.mjs',import.meta.url),'utf8'),start=main.indexOf('async function handleCallback(rawValue)'),end=main.indexOf('\nasync function changeActiveAccount(',start);
  const messages=[];
  const context={isWalletClientReturn,consumeWalletClientReturn,localAccountQA:false,
    mainWindow:{isDestroyed:()=>false,webContents:{send:(...args)=>messages.push(args)}}};
  const handle=runInNewContext(main.slice(start,end)+';handleCallback;',context);
  const raw='ynxwallet://wallet-auth/callback?result=reference&reference=PUBLIC_UNVERIFIED';
  await handle(raw);await handle('ynxwallet://wallet-auth/incorrect');
  assert.deepEqual(messages.map(x=>x[1].code),['WALLET_CLIENT_ORIGINAL_REQUIRED','WALLET_CLIENT_RETURN_INVALID']);
  for(const [channel,info] of messages){
    assert.equal(channel,'wallet:authorization-error');
    assert.equal(info.authorityGranted,false);assert.equal(info.transactionAuthorized,false);
    assert.equal(info.outcomeUnknown,true);assert.equal(info.callbackEmitted,false);
    assert.ok(!JSON.stringify(info).includes('PUBLIC_UNVERIFIED'));
  }
  context.localAccountQA=true;await handle(raw);assert.equal(messages.length,2);
});
