import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {checkLocalTransferDraft} from '../src/local-transfer-draft.mjs';
import {nativeAmountDraftIssue} from '../src/native-amount-draft-ui.mjs';
import {parsePaymentRecipient} from '../src/native-payment-recipient.mjs';

const renderer=readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8');
const from='0x'+'11'.repeat(20),to='ynx1zgfpyysjzgfpyysjzgfpyysjzgfpyysjte2j78';
function part(start,end){
  const a=renderer.indexOf(start),b=renderer.indexOf(end,a+start.length);
  assert.ok(a>=0&&b>a,start);
  return renderer.slice(a,b);
}
const handler=part('document.querySelector("#transfer-form").addEventListener','async function actOnTransfer(');
const listeners=part('document.querySelector("#send-sheet").addEventListener("close"','document.querySelector("#paste-recipient").addEventListener');
const lifecycle=[
  part('function invalidatePaymentInput()', '\n'),
  part('let accountSecurityIntent=', 'function accountSelectionPendingCurrent('),
  part('function finishAccountOperation(', 'createAccount.addEventListener(')
].join('\n');

// PUBLIC DOM and observation data only. Use the production form, recipient
// parser, draft comparison and invalidation. No submit or signer API exists.
class Element {
  constructor(tag='element'){this.tag=tag;this.children=[];this.className='';this.events={};}
  get classList(){return {add:name=>{this.className+=' '+name;}};}
  get textContent(){return this.children.map(child=>typeof child==='string'?child:child.textContent).join('');}
  set textContent(text){this.children=text?[String(text)]:[];}
  set innerHTML(_){throw Error('Unsafe draft markup');}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  addEventListener(type,fn){this.events[type]=fn;}
  emit(type,submitter){return this.events[type]({submitter,preventDefault(){}});}
  find(name){
    if(this.className.split(' ').includes('transfer-draft-'+name))return this;
    for(const node of this.children)if(typeof node!=='string'){const result=node.find(name);if(result)return result;}
  }
}
function fixture({lang='en',amount='5',observation={},registration='absent',read}={}){
  const nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};
  const document={documentElement:{lang},hasFocus:()=>false,querySelector:selector=>get(selector.slice(1)),getElementById:get,
    createElement:tag=>{assert.ok(['span','bdi'].includes(tag));return new Element(tag);}};
  const keyState={locked:false,authenticating:false,revision:1};
  const security={assertUnlocked:()=>assert.equal(keyState.locked,false),status:()=>({account:from,revision:keyState.revision})};
  const observe=async()=>({kind:'isolated-ledger',account:from,transferEnabled:false,registration,
    observation:{owner:from,accountAuthorized:false,sourceAdmission:false,independentFinality:false,
      stateHeight:'18898',balance:'1000',nonce:'0',accountAbsent:false,...observation}});
  const api={localAccountQA:true,paymentRecipient:async uri=>({ok:true,value:parsePaymentRecipient(uri)}),
    localTransferDraft:read??(async input=>({ok:true,value:await checkLocalTransferDraft(structuredClone(input),
      security,async()=>({initialized:true,account:from}),observe)}))};
  const context={document,window:{ynxWallet:api},nativeAmountDraftIssue,keyState,activeAccount:from,
    accountViewRevision:1,paymentDraftRevision:0,transferReview:null,paymentRecipientUI:{invalidate(){}},
    recipientScanUI:{invalidate(){}},copyUI:(n,text)=>{n.textContent=text;}};
  runInNewContext([lifecycle,handler,listeners].join('\n'),context);
  get('send-sheet').open=true;get('transfer-amount').value=amount;
  get('transfer-to').value='ynx:'+to+'?chainId=ynx_6423-1&asset=YNXT';
  return {get,context,output:get('transfer-result'),check:()=>get('transfer-form').emit('submit',get('prepare-transfer'))};
}

test('local preview uses complete address rows, a separate total and the original QA text',async()=>{
  const f=fixture({lang:'zh-Hans'});await f.check();
  const {output}=f;
  assert.equal(output.textContent,['转账草稿 · 未签名，未发送','YNX Testnet · 6423','付款人 '+from,'收款人 '+to,
    '金额 5 YNXT','预计手续费 1 YNXT','预计合计 6 YNXT','本机测试链 · 区块高度 18898',
    '查询余额 1000 YNXT · nonce 0','预计剩余 994 YNXT','此高度尚无双钥登记记录。','仅供核对，此版本不能提交。'].join('\n'));
  assert.equal(output.find('total').find('value').textContent,'6 YNXT');
  assert.equal(f.get('transfer-review').hidden,true);
  for(const field of output.find('sheet').children.filter(node=>node instanceof Element&&node.find('label'))){
    const data=field.find('value').children[0];
    assert.equal(data.tag,'bdi');assert.equal(data.dir,'ltr');
  }
});

test('the largest allowed amount, observed nonce and fee total retain every digit in RTL contexts',async()=>{
  const f=fixture({lang:'ar',amount:'9223372036854775806',registration:'recorded',
    observation:{balance:'9223372036854775807',nonce:'9007199254740993'}});
  await f.check();
  assert.equal(f.output.find('amount').textContent,'Amount 9223372036854775806 YNXT');
  assert.equal(f.output.find('total').textContent,'Estimated total 9223372036854775807 YNXT');
  assert.equal(f.output.find('balance').textContent,'Observed balance 9223372036854775807 YNXT · nonce 9007199254740993');
  assert.equal(f.output.find('remaining').textContent,'Estimated remaining 0 YNXT');
  assert.match(f.output.textContent,/Current authorization unverified/);
  assert.match(f.output.textContent,/Submission unavailable in this build/);
});

test('absent, unavailable and insufficient comparisons remain distinct without an invented remainder',async()=>{
  for(const [observation,expected] of [
    [{accountAbsent:true,balance:null,nonce:null},'Sender absent on this chain.'],
    [{sourceAdmission:true},'Balance not verified. Check your connection.'],
    [{balance:'5'},'Insufficient balance including the fee.']
  ]){
    const f=fixture({observation});await f.check();
    assert.equal(f.output.find('warning').textContent,expected);
    assert.equal(f.output.find('remaining'),undefined);
    assert.match(f.output.textContent,/Not signed or sent/);
  }
});

test('edits, cancellation and close immediately retire all draft nodes and a late result cannot restore them',async()=>{
  for(const [id,event] of [['transfer-to','input'],['transfer-amount','input'],['send-sheet','cancel'],['send-sheet','close']]){
    const f=fixture();await f.check();assert.ok(f.output.find('sheet'));
    f.get(id).emit(event);assert.equal(f.output.children.length,0);
    let release;
    const pending=new Promise(resolve=>{release=resolve;});
    const original=f.context.window.ynxWallet.localTransferDraft;
    f.context.window.ynxWallet.localTransferDraft=async input=>{await pending;return original(input);};
    const task=f.check();await new Promise(resolve=>setImmediate(resolve));
    f.get(id).emit(event);release();await task;
    assert.equal(f.output.textContent,'');assert.equal(f.output.find('sheet'),undefined);
  }
});

test('an ambiguous submitted state cannot become a preview and draft fields are inert text',async()=>{
  const value={from,to,network:'ynx_6423-1',asset:'YNXT',signed:false,submitted:false,amount:'5',fee:'1',total:'6'};
  for(const changed of [{signed:true},{submitted:true},{submitted:undefined},{from:'other-account'}]){
    const f=fixture({read:async()=>({ok:true,value:{...value,...changed}})});await f.check();
    assert.equal(f.output.find('sheet'),undefined);assert.match(f.output.textContent,/another valid/);
  }
  const literal='<span>public text</span>';
  const f=fixture({read:async()=>({ok:true,value:{...value,to:literal}})});await f.check();
  assert.ok(f.output.textContent.includes('To '+literal+'\n'));
  assert.doesNotMatch(handler,/innerHTML|insertAdjacentHTML/);
});

test('short-window reveal stays in the dialog and cannot scroll a focused control or the start of the preview away',async()=>{
  for(const [focus,top,bottom,expected] of [
    ['prepare-transfer',520,960,398],['prepare-transfer',520,900,382],['body',520,602,84],['prepare-transfer',142,760,80],
    ['prepare-transfer',142,470,0],['transfer-amount',520,900,0],['blur',520,900,0]
  ]){
    const f=fixture(),sheet=f.get('send-sheet'),button=f.get('prepare-transfer');
    const doc=f.context.document;
    doc.body=f.get('body');doc.hasFocus=()=>focus!=='blur';doc.activeElement=f.get(focus==='blur'?'prepare-transfer':focus);
    sheet.scrollTop=0;sheet.getBoundingClientRect=()=>({top:50,bottom:530});
    button.getBoundingClientRect=()=>({top:460});
    f.output.getBoundingClientRect=()=>({top,bottom});
    await f.check();
    assert.equal(sheet.scrollTop,expected);assert.equal(doc.activeElement,f.get(focus==='blur'?'prepare-transfer':focus));
    assert.ok(f.output.find('total'));
  }
});
