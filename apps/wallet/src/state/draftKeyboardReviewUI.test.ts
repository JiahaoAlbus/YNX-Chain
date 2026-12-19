import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {ynxAddressFromEVM} from '@ynx-chain/wallet-auth';
import {reviewLocalDraft} from './localDraft';
import {draftCopy} from '../i18n/localDraftCopy';
import {isolatedLabCopy} from '../i18n/isolatedLabCopy';
import {walletAppFlowCopy} from '../i18n/appFlowCopy';
import {translate} from '../i18n/i18n';
const source=readFileSync(new URL('../../App.tsx',import.meta.url),'utf8');
const body=source.slice(source.indexOf('function OfflineDraftModal('),source.indexOf('function NativeReceiveModal('));
const code=ts.transpileModule(body,{fileName:'App.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText;
const from=ynxAddressFromEVM('0x'+'11'.repeat(20)),to=ynxAddressFromEVM('0x'+'22'.repeat(20));
function fixture(){
  const slots:any[]=[];let cursor=0,dismissed=0;
  const components=Object.fromEntries([...body.matchAll(/<([A-Z]\w*)[ />]/g)].map(([,name])=>[name,name]));
  const context={...components,useContext:()=> 'en',WalletLocaleContext:{},registeredNetwork:()=>null,offlineQA:true,isolatedLab:true,
    useState:(initial:unknown)=>{const n=cursor++;if(!slots[n])slots[n]={value:typeof initial==='function'?(initial as Function)():initial};return[slots[n].value,(value:unknown)=>{slots[n].value=value}]},
    Keyboard:{dismiss:()=>{dismissed++}},reviewLocalDraft,draftCopy,isolatedLabCopy,walletAppFlowCopy,translate,styles:{},MODAL_ANIMATION:'none',
    React:{createElement:(type:unknown,props:unknown,...children:unknown[])=>({type,props,children})}};
  const fn=new Function(...Object.keys(context),code+'\nreturn OfflineDraftModal;')(...Object.values(context));
  const render=()=>{cursor=0;return fn({account:{account:from,label:'Public test account'},initialRecipient:to,close:()=>{}})};
  const nodes=(tree:any):any[]=>!tree||typeof tree!=='object'?[]:[tree,...(tree.children??[]).flat(Infinity).flatMap(nodes)];
  const field=(tree:any)=>{const amount=nodes(tree).find(n=>n.type==='Field'&&n.props.label==='Amount (whole YNXT)');assert.ok(amount);return amount.props};
  const check=(tree:any)=>{const button=nodes(tree).find(n=>n.type==='Button'&&n.props.label==='Check draft');assert.ok(button);button.props.onPress()};
  return{render,field,check,get dismissed(){return dismissed}};
}
test('actual successful draft review dismisses the keyboard once and reveals exact total with no signing or balance read',()=>{
  const f=fixture();f.field(f.render()).onChangeText('5');f.check(f.render());const tree=f.render();
  assert.equal(f.dismissed,1);assert.match(JSON.stringify(tree),/5 \/ 1 \/ 6 YNXT/);assert.match(JSON.stringify(tree),/IsolatedDraftObservation/);
  assert.doesNotMatch(body,/reviewSelectedTransfer\(|\.sign\(|fetch\(/);
});
test('actual invalid review keeps the draft input editable and never dismisses the keyboard',()=>{
  const f=fixture();for(const value of ['0','1.5','not an amount']){f.field(f.render()).onChangeText(value);f.check(f.render());assert.equal(f.field(f.render()).value,value);assert.equal(f.dismissed,0)}
  assert.match(JSON.stringify(f.render()),/Check the other account/);
});
test('editing after successful review retires its total; invalid follow-up does not dismiss or clear user input',()=>{
  const f=fixture();f.field(f.render()).onChangeText('5');f.check(f.render());assert.equal(f.dismissed,1);
  f.field(f.render()).onChangeText('1.5');assert.doesNotMatch(JSON.stringify(f.render()),/5 \/ 1 \/ 6 YNXT/);f.check(f.render());assert.equal(f.dismissed,1);assert.equal(f.field(f.render()).value,'1.5');
});
