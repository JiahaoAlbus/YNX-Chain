import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initWalletLocale,WALLET_COPY} from '../src/wallet-locale.mjs';
import {createMnemonicUI,createMnemonicImportUI} from '../src/mnemonic-ui.mjs';
import {mnemonicAccountFromEntropy,importMnemonicAccount} from '../src/mnemonic-account.mjs';
import {MNEMONIC_COPY,MNEMONIC_COPY_KEYS} from '../src/wallet-locale-mnemonic.mjs';
test('actual import modal HTML static copy registers on non-English startup and follows locale switches (F1)',()=>{
  const html=readFileSync(new URL('../src/index.html',import.meta.url),'utf8');
  const modal=html.match(/<dialog id="import-sheet"[\s\S]*?<\/dialog>/)?.[0];assert.ok(modal,'actual import modal must exist');
  // Consume the actual attributes, including HTML empty-string semantics.
  // Do not manufacture keys from visible text: that would hide the parent defect.
  const nodes=[...modal.matchAll(/<(button|label|option|p|h2)\b([^>]*)>([^<]*)<\//g)].filter(match=>/\bdata-wallet-copy\b/.test(match[2])).map(([,tag,attributes,text])=>{
    const attrs=new Map([...attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(match=>[match[1],match[2]??'']));
    return {tagName:tag,attributes:attrs,textContent:text,isConnected:true,getAttribute:key=>attrs.get(key)??null};
  });
  const expected=[
    [node=>node.attributes.get('id')==='import-close','Cancel'],
    [node=>node.attributes.get('for')==='import-word-count','Recovery phrase length'],
    [node=>node.tagName==='option'&&node.attributes.get('value')==='12','12 words'],
    [node=>node.tagName==='option'&&node.attributes.get('value')==='24','24 words'],
    [node=>node.tagName==='p'&&node.attributes.get('data-wallet-copy')==='Enter each word in order. Your recovery phrase stays on this device.','Enter each word in order. Your recovery phrase stays on this device.']
  ];
  const document={documentElement:{},querySelector:()=>null,querySelectorAll:selector=>selector==='[data-wallet-copy]'?nodes:[]};
  const controller=initWalletLocale({document,systemLanguages:['zh-CN']});assert.equal(controller.locale(),'zh-Hans');
  function check(locale){for(const [matches,key]of expected){const found=nodes.filter(matches);assert.equal(found.length,1,key);assert.equal(found[0].textContent,WALLET_COPY[locale][key],`${locale}: ${key}`)}}
  check('zh-Hans');for(const locale of ['ar','zh-Hant','en']){controller.select(locale);check(locale)}
  assert.equal(document.documentElement.lang,'en');assert.equal(document.documentElement.dir,'ltr');
});
test('actual recovery HTML labels and folded scope follow all 12 locales without changing derivation or import values',()=>{
  const html=readFileSync(new URL('../src/index.html',import.meta.url),'utf8');
  const keys=['Which account does this phrase restore?','This version restores only the first account from a standard English BIP39 recovery phrase, using this derivation path:','Additional BIP39 passphrases are not supported. Do not omit a passphrase used by your original wallet.','Existing accounts created from random private keys are not automatically converted into recovery-phrase accounts. This does not restore every account or chain.'];
  const nodes=[],options=new Map();
  for(const id of ['import-sheet','recovery-sheet']){
    const dialog=html.match(new RegExp(`<dialog id="${id}"[\\s\\S]*?<\\/dialog>`))?.[0];assert.ok(dialog,id);
    const selectId=id==='import-sheet'?'import-kind':'recovery-kind';
    const select=dialog.match(new RegExp(`<select id="${selectId}">([\\s\\S]*?)<\\/select>`))?.[1];assert.ok(select,selectId);
    assert.match(select,/<option value="private-key">/);assert.match(select,/<option value="encrypted-json">/);
    const option=select.match(/<option\b([^>]*value="recovery-phrase"[^>]*)>([^<]*)<\/option>/);assert.ok(option);
    assert.equal(option[2],'Recovery phrase');
    const makeNode=(tag,attributes,text)=>{const attrs=new Map([...attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(m=>[m[1],m[2]??'']));return {tagName:tag,attributes:attrs,textContent:text,isConnected:true,getAttribute:key=>attrs.get(key)??null}};
    options.set(selectId,makeNode('option',option[1],option[2]));
    const helpId=id==='import-sheet'?'import-recovery-help':'recovery-phrase-help';
    const help=dialog.match(new RegExp(`<details\\b([^>]*id="${helpId}"[^>]*)>([\\s\\S]*?)<\\/details>`));assert.ok(help,helpId);
    assert.doesNotMatch(help[1],/\bopen(?:\s|=|$)/,'guidance starts collapsed');
    assert.match(help[2],/<code dir="ltr">m\/44'\/60'\/0'\/0\/0<\/code>/);
    assert.doesNotMatch(help[2],/<code[^>]*data-wallet-copy/,'fixed path is never translated');
    const copyNodes=[...help[2].matchAll(/<(summary|p)\b([^>]*)>([^<]*)<\//g)].filter(m=>/\bdata-wallet-copy\b/.test(m[2])).map(([,tag,attrs,text])=>makeNode(tag,attrs,text));
    assert.deepEqual(copyNodes.map(n=>n.getAttribute('data-wallet-copy')),keys);
    nodes.push(...copyNodes);
  }
  const document={documentElement:{},querySelector:()=>null,querySelectorAll(selector){
    if(selector==='[data-wallet-copy]')return nodes;
    return selector.split(',').flatMap(part=>{const m=part.match(/^#(import-kind|recovery-kind) option\[value="recovery-phrase"\]$/);return m?[options.get(m[1])]:[]});
  }};
  assert.equal(Object.keys(WALLET_COPY).length,12);
  const check=locale=>{
    assert.equal(document.documentElement.lang,locale);
    assert.equal(document.documentElement.dir,locale==='ar'?'rtl':'ltr');
    for(const option of options.values()){assert.equal(option.getAttribute('value'),'recovery-phrase');assert.equal(option.textContent,WALLET_COPY[locale]['Recovery phrase'])}
    for(const node of nodes){const key=node.getAttribute('data-wallet-copy');assert.ok(Object.hasOwn(WALLET_COPY[locale],key));assert.equal(node.textContent,WALLET_COPY[locale][key]);if(locale!=='en')assert.notEqual(node.textContent,key)}
  };
  for(const startup of Object.keys(WALLET_COPY)){
    const controller=initWalletLocale({document:{...document},systemLanguages:[startup]});
    assert.equal(controller.locale(),startup);check(startup);
    for(const locale of [startup,...Object.keys(WALLET_COPY)]){
      controller.select(locale);
      check(locale);
    }
  }
});
const fixture=mnemonicAccountFromEntropy('00'.repeat(16));
function deferred(){let resolve;return {promise:new Promise(done=>resolve=done),resolve:value=>resolve(value)}}
function harness(){
 const nodes=new Map(),stages=['create','words','confirmation','reveal'].map(name=>({dataset:{mnemonicStage:name},hidden:false}));
 function node(id){if(!nodes.has(id)){const listeners=new Map();nodes.set(id,{id,value:'',textContent:'',hidden:false,disabled:false,open:false,children:[],dataset:{},addEventListener(name,fn){listeners.set(name,fn)},emit(name){return listeners.get(name)?.({preventDefault(){}})},replaceChildren(...children){this.children=children},showModal(){this.open=true},close(){this.open=false;void this.emit('close')}})}return nodes.get(id)}
 const inputs=[0,1,2].map(i=>node('#mnemonic-answer-'+i));
 const doc={querySelector:node,createElement:()=>({textContent:'',dir:''}),querySelectorAll(selector){if(selector==='[data-mnemonic-stage]')return stages;if(selector==='#mnemonic-confirmation input')return inputs;if(selector.startsWith('#mnemonic-sheet'))return [...nodes.values()];return []}};
 const state={locked:false,revision:1};let account=null,cancelled=0,submitted=[];
 const api={cancelMnemonicAccount(){cancelled++;return Promise.resolve()},prepareMnemonicAccount:async()=>({ok:true,value:{...fixture,id:'public-review',indexes:[0,6,11]}}),commitMnemonicAccount:async input=>(submitted.push(structuredClone(input)),{ok:true,value:{account:fixture.account}}),recoveryPhrase:async()=>({ok:true,value:fixture})};
 const ui=createMnemonicUI({document:doc,api,getState:()=>state,getAccount:()=>account,onAccount(){}});node('#mnemonic-word-count').value='12';
 return {node,ui,api,state,inputs,submitted,setAccount:value=>account=value,cancelled:()=>cancelled};
}
test('normal mounted creation removes displayed words before offline confirmation and submits only answers',async()=>{
 const h=harness();h.ui.openCreate();await h.node('#mnemonic-create').emit('submit');assert.equal(h.node('#mnemonic-words').children.length,12);
 h.node('#mnemonic-next').emit('click');assert.equal(h.node('#mnemonic-words').children.length,0);
 [0,6,11].forEach((index,i)=>h.inputs[i].value=fixture.phrase.split(' ')[index]);await h.node('#mnemonic-confirmation').emit('submit');
 assert.deepEqual(h.submitted,[{id:'public-review',words:[...fixture.phrase.split(' ').filter((_,i)=>[0,6,11].includes(i))]}]);
 assert.equal(h.node('#mnemonic-sheet').open,false);assert.ok(h.inputs.every(input=>input.value===''));
});
test('close and newer account suppress late generated phrases or password-verified reveals',async()=>{
 const h=harness(),pending=deferred();h.api.prepareMnemonicAccount=()=>pending.promise;h.ui.openCreate();const result=h.node('#mnemonic-create').emit('submit');h.ui.invalidate();pending.resolve({ok:true,value:{...fixture,id:'retired',indexes:[0,6,11]}});await result;
 assert.equal(h.node('#mnemonic-words').children.length,0);assert.equal(h.node('#mnemonic-sheet').open,false);
 const reveal=deferred();h.api.recoveryPhrase=()=>reveal.promise;h.ui.openBackup();h.node('#mnemonic-password').value='public synthetic password';const read=h.node('#mnemonic-reveal').emit('submit');assert.equal(h.node('#mnemonic-password').value,'');h.setAccount('other');h.ui.render();reveal.resolve({ok:true,value:fixture});await read;
 assert.equal(h.node('#mnemonic-words').children.length,0);assert.equal(h.node('#mnemonic-sheet').open,false);
});
test('lock erases visible phrase and every locale preserves interpolation placeholders',async()=>{
 const h=harness();h.ui.openBackup();await h.node('#mnemonic-reveal').emit('submit');assert.equal(h.node('#mnemonic-words').children.length,12);h.state.locked=true;h.state.revision++;h.ui.render();assert.equal(h.node('#mnemonic-words').children.length,0);
 assert.equal(Object.keys(MNEMONIC_COPY).length,12);for(const row of Object.values(MNEMONIC_COPY))for(const key of MNEMONIC_COPY_KEYS)assert.deepEqual((row[key].match(/\{\w+\}/g)??[]),(key.match(/\{\w+\}/g)??[]));
});

function importHarness(){
 const nodes=new Map();let account=null,overlay=false;
 function element(id=''){const listeners=new Map(),attributes=new Map();return {id,value:'',type:'',hidden:false,disabled:false,open:false,children:[],dataset:{},textContent:'',
  addEventListener(name,fn){const list=listeners.get(name)??[];list.push(fn);listeners.set(name,list)},emit(name,event={}){for(const fn of listeners.get(name)??[])fn({target:this,preventDefault(){},...event})},setAttribute(key,value){attributes.set(key,value)},getAttribute(key){return attributes.get(key)},append(...children){this.children.push(...children)},replaceChildren(...children){this.children=children},focus(){},showModal(){this.open=true},close(){this.open=false;this.emit('close')}};}
 const node=id=>{if(!nodes.has(id))nodes.set(id,element(id));return nodes.get(id)},fields=()=>node('#import-word-grid').children.map(label=>label.children[1]);
 const page=element(),window=element();const doc={defaultView:window,visibilityState:'visible',addEventListener:(...args)=>page.addEventListener(...args),querySelector:id=>id==='dialog[open]'?(overlay||node('#import-sheet').open?node('#import-sheet'):null):node(id),createElement:()=>element(),querySelectorAll:()=>[node('#import-kind'),node('#import-word-count'),node('#import-show-words'),node('#import-submit'),node('#import-value'),node('#import-file'),node('#import-password'),...fields()]};
 const state={locked:false,authenticating:false,revision:1};const ui=createMnemonicImportUI({document:doc,getState:()=>state,getAccount:()=>account});
 return {ui,node,fields,state,open(){node('#open-import').emit('click')},blur:()=>window.emit('blur'),hide(){doc.visibilityState='hidden';page.emit('visibilitychange')},setAccount:value=>account=value,setOverlay:value=>overlay=value};
}
test('import button opens a numbered 12/24 grid, conceals by default and clears on count/format change',()=>{
 const h=importHarness();h.open();assert.equal(h.node('#import-sheet').open,true);assert.equal(h.fields().length,12);assert.equal(h.node('#import-kind').value,'recovery-phrase');
 assert.deepEqual(h.fields().map(input=>input.id),Array.from({length:12},(_,i)=>'import-word-'+(i+1)));assert.ok(h.fields().every(input=>input.type==='password'));
 h.fields()[0].value='abandon';h.node('#import-show-words').emit('click');assert.equal(h.node('#import-show-words').getAttribute('aria-pressed'),'true');assert.ok(h.fields().every(input=>input.type==='text'));
 const old=h.fields();h.node('#import-word-count').value='24';h.node('#import-word-count').emit('change');assert.equal(h.fields().length,24);assert.ok(old.every(input=>input.value===''));assert.ok(h.fields().every(input=>input.value===''&&input.type==='password'));
 h.fields()[0].value='abandon';h.node('#import-kind').value='private-key';h.node('#import-kind').emit('change');assert.equal(h.node('#import-word-group').hidden,true);assert.equal(h.node('#import-value').hidden,false);assert.ok(h.fields().every(input=>input.value===''&&!input.required));
 h.node('#import-value').value='public-not-a-key';h.node('#import-kind').value='encrypted-json';h.node('#import-kind').emit('change');assert.equal(h.node('#import-value').value,'');assert.equal(h.node('#import-file-group').hidden,false);
});
test('PUBLIC explicit full phrase paste fills selected grid without overwriting different words',()=>{
 for(const count of [12,24]){const h=importHarness();h.open();if(count===24){h.node('#import-word-count').value='24';h.node('#import-word-count').emit('change');}
  const inputs=h.fields(),words=Array.from({length:count},(_,i)=>i===count-1?'about':'abandon');let prevented=0;const paste=text=>inputs[0].emit('paste',{clipboardData:{getData:()=>text},preventDefault(){prevented++}});
  inputs[3].value='existing';paste(words.join(' '));assert.equal(prevented,1);assert.equal(inputs[3].value,'existing');assert.equal(inputs[0].value,'');assert.match(h.node('#import-editor-result').textContent,/words.*conflicting fields/i);assert.doesNotMatch(h.node('#import-editor-result').textContent,/abandon|existing/);
  inputs[3].value='';paste(words.join(' \n\t'));assert.equal(prevented,2);assert.deepEqual(inputs.map(x=>x.value),words);assert.equal(h.node('#import-editor-result').textContent,'');assert.ok(inputs.every(x=>x.type==='password'));
  h.state.locked=true;h.ui.render();assert.ok(inputs.every(x=>x.value===''));
 }
});
test('PUBLIC overflowing multiword paste is blocked while a single word keeps native editing',()=>{
 const h=importHarness();h.open();let prevented=0;const input=h.fields()[0],paste=text=>input.emit('paste',{clipboardData:{getData:()=>text},preventDefault(){prevented++}});
 paste(Array(13).fill('abandon').join(' '));assert.equal(prevented,1);assert.ok(h.fields().every(x=>x.value===''));assert.match(h.node('#import-editor-result').textContent,/words/i);assert.doesNotMatch(h.node('#import-editor-result').textContent,/abandon/);paste('abandon');assert.equal(prevented,1);h.node('#import-close').emit('click');assert.ok(h.fields().every(x=>x.value===''));assert.equal(h.node('#import-editor-result').textContent,'');
});
test('PUBLIC partial phrase paste starts at the chosen field and never overwrites conflicts or overflows',()=>{
 for(const count of [12,24]){const h=importHarness();h.open();if(count===24){h.node('#import-word-count').value='24';h.node('#import-word-count').emit('change')};const f=h.fields();let prevented=0;const paste=(i,s)=>f[i].emit('paste',{clipboardData:{getData:()=>s},preventDefault(){prevented++}});
 f[4].value='existing';paste(3,'abandon ability');assert.equal(prevented,1);assert.equal(f[3].value,'');assert.equal(f[4].value,'existing');assert.doesNotMatch(h.node('#import-editor-result').textContent,/existing|abandon|ability/);
 f[4].value='';paste(3,'ABANDON \n ability');assert.equal(f[3].value,'abandon');assert.equal(f[4].value,'ability');assert.equal(h.node('#import-editor-result').textContent,'');
 paste(count-1,'again agent');assert.equal(f[count-1].value,'');assert.match(h.node('#import-editor-result').textContent,/words/i);paste(count-2,'again agent');assert.equal(f[count-2].value,'again');assert.equal(f[count-1].value,'agent');assert.ok(f.every(x=>x.type==='password'));
 h.state.locked=true;h.ui.render();assert.ok(f.every(x=>x.value===''));}
});
test('PUBLIC partial pastes build a valid phrase for the existing import',()=>{
 const h=importHarness();h.open();const words=fixture.phrase.split(' '),f=h.fields();for(const [start,end] of [[0,4],[4,8],[8,12]])f[start].emit('paste',{clipboardData:{getData:()=>words.slice(start,end).join(' ')},preventDefault(){}});
 assert.equal(h.ui.value(),fixture.phrase);assert.equal(importMnemonicAccount({phrase:h.ui.value()}).account,fixture.account);h.node('#import-close').emit('click');assert.ok(f.every(x=>x.value===''));
});
test('PUBLIC lock before paste prevents the browser default and leaves the grid empty',()=>{
 const h=importHarness();h.open();const f=h.fields();h.state.locked=true;let prevented=false;f[0].emit('paste',{clipboardData:{getData:()=>{throw Error('must not read clipboard')}},preventDefault(){prevented=true}});
 assert.equal(prevented,true);assert.ok(f.every(input=>input.value===''));h.ui.render();assert.equal(h.node('#import-sheet').open,false);
});
test('PUBLIC whitespace around one pasted word is normalized without overwriting a conflicting word',()=>{
 const h=importHarness();h.open();const f=h.fields();let prevented=0;const paste=(i,value)=>f[i].emit('paste',{clipboardData:{getData:()=>value},preventDefault(){prevented++}});
 paste(2,'  ABANDON\n');assert.equal(prevented,1);assert.equal(f[2].value,'abandon');assert.equal(f[2].type,'password');
 paste(2,' ability ');assert.equal(prevented,2);assert.equal(f[2].value,'abandon');assert.match(h.node('#import-editor-result').textContent,/conflicting fields/i);assert.doesNotMatch(h.node('#import-editor-result').textContent,/abandon|ability/);
 paste(3,' \n\t ');assert.equal(prevented,3);assert.equal(f[3].value,'');assert.match(h.node('#import-editor-result').textContent,/English words/i);
 paste(4,'ability');assert.equal(prevented,3);assert.equal(f[4].value,'');h.node('#import-close').emit('click');assert.ok(f.every(input=>input.value===''));
});
test('PUBLIC invalid characters in a full paste show a secret-free error and preserve fields',()=>{
 const h=importHarness();h.open();const fields=h.fields();let prevented=false;const words=Array(12).fill('public');words[4]='bad!';fields[0].emit('paste',{clipboardData:{getData:()=>words.join(' ')},preventDefault(){prevented=true}});
 assert.equal(prevented,true);assert.ok(fields.every(input=>input.value===''));assert.match(h.node('#import-editor-result').textContent,/words/i);assert.doesNotMatch(h.node('#import-editor-result').textContent,/public|bad!/i);
 h.state.locked=true;h.ui.render();assert.equal(h.node('#import-editor-result').textContent,'');
});
test('PUBLIC pasted recovery phrase reaches the existing BIP39 import with the same derived account',()=>{
 const h=importHarness();h.open();let prevented=false;h.fields()[0].emit('paste',{clipboardData:{getData:()=>fixture.phrase},preventDefault(){prevented=true;}});
 assert.equal(prevented,true);const token=h.ui.beginSubmission();assert.ok(token);const result=importMnemonicAccount({phrase:h.ui.value()});assert.equal(result.account,fixture.account);h.ui.clearSecrets();h.ui.finish(token,true);assert.ok(h.fields().every(x=>x.value===''));
});
for(const reason of ['cancel','escape','close','lock','revision','account'])test(`import ${reason} clears shown words and reopen starts concealed`,()=>{
 const h=importHarness();h.open();const old=h.fields();old[0].value='abandon';h.node('#import-show-words').emit('click');h.node('#import-password').value='public fixture';
 if(reason==='cancel')h.node('#import-close').emit('click');else if(reason==='escape')h.node('#import-sheet').emit('cancel');else if(reason==='close')h.node('#import-sheet').close();else {if(reason==='lock')h.state.locked=true;if(reason==='revision')h.state.revision++;if(reason==='account')h.setAccount('public-other-account');h.ui.render()}
 assert.equal(h.node('#import-sheet').open,false);assert.ok(old.every(input=>input.value===''&&input.type==='password'));assert.equal(h.node('#import-password').value,'');assert.equal(h.node('#import-show-words').getAttribute('aria-pressed'),'false');
 h.state.locked=false;h.open();assert.equal(h.fields().length,12);assert.ok(h.fields().every(input=>input.type==='password'&&input.value===''));
});
test('import preserves standard 15/18/21 lengths, ordered public-vector payload and single pending request',()=>{
 const h=importHarness();h.open();for(const count of [15,18,21,24,12]){h.node('#import-word-count').value=String(count);h.node('#import-word-count').emit('change');assert.equal(h.fields().length,count)}
 fixture.phrase.split(' ').forEach((word,i)=>h.fields()[i].value=word.toUpperCase());const token=h.ui.beginSubmission();assert.ok(token);assert.equal(h.ui.value(),fixture.phrase);assert.equal(h.ui.beginSubmission(),null);assert.ok(h.fields().every(input=>input.disabled));
 h.ui.clearSecrets();assert.ok(h.fields().every(input=>input.value===''));h.node('#import-close').emit('click');assert.equal(h.ui.accepts(token),false);h.open();assert.equal(h.node('#import-sheet').open,false,'unknown pending import is not replayed or replaced');h.ui.finish(token);h.open();assert.equal(h.node('#import-sheet').open,true);
});
test('own commit invalidation clears input but permits exact renderer acknowledgement; cancel retires it',()=>{
 const h=importHarness();h.open();const token=h.ui.beginSubmission();h.state.locked=true;h.state.revision++;h.ui.render();assert.equal(h.node('#import-sheet').open,false);assert.equal(h.ui.accepts(token),true);h.ui.finish(token);
 h.state.locked=false;h.open();const next=h.ui.beginSubmission();h.node('#import-sheet').emit('cancel');assert.equal(h.ui.accepts(next),false);h.ui.finish(next);assert.equal(h.ui.accepts(token),false);
});
test('locked, authenticating or overlapping dialogs cannot open the secret editor',()=>{
 const h=importHarness();h.state.locked=true;h.open();assert.equal(h.node('#import-sheet').open,false);h.state.locked=false;h.state.authenticating=true;h.open();assert.equal(h.node('#import-sheet').open,false);h.state.authenticating=false;h.setOverlay(true);h.open();assert.equal(h.node('#import-sheet').open,false);
});
for(const event of ['blur','hide'])test(`page ${event} immediately erases displayed words and dismisses a pending result before IPC lock arrives`,()=>{
 const h=importHarness();h.open();h.fields()[0].value='abandon';h.node('#import-show-words').emit('click');const inputs=h.fields(),token=h.ui.beginSubmission();h[event]();assert.equal(h.node('#import-sheet').open,false);assert.ok(inputs.every(input=>input.value===''&&input.type==='password'));assert.equal(h.ui.accepts(token),false);h.ui.finish(token);
});
