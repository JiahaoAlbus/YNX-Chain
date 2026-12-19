import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {ynxAddressFromEVM} from '@ynx-chain/wallet-auth';
import {reviewLocalDraft} from './localDraft';
import {draftCopy} from '../i18n/localDraftCopy';
import {isolatedLabCopy} from '../i18n/isolatedLabCopy';
import {walletAppFlowCopy} from '../i18n/appFlowCopy';
import {isRTL,SUPPORTED_LOCALES,translate,type WalletLocale} from '../i18n/i18n';
const source=readFileSync(new URL('../../App.tsx',import.meta.url),'utf8');
const body=source.slice(source.indexOf('function OfflineDraftModal('),source.indexOf('function NativeReceiveModal('));
const code=ts.transpileModule(body,{fileName:'App.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText;
const from=ynxAddressFromEVM('0x'+'11'.repeat(20)),to=ynxAddressFromEVM('0x'+'22'.repeat(20));
function fixture(locale:WalletLocale='en'){
  const slots:any[]=[];let cursor=0,dismissed=0;
  const components=Object.fromEntries([...body.matchAll(/<([A-Z]\w*)[ />]/g)].map(([,name])=>[name,name]));
  const context={...components,useContext:()=>locale,isRTL,WalletLocaleContext:{},registeredNetwork:()=>null,offlineQA:true,isolatedLab:true,
    useState:(initial:unknown)=>{const n=cursor++;if(!slots[n])slots[n]={value:typeof initial==='function'?(initial as Function)():initial};return[slots[n].value,(value:unknown)=>{slots[n].value=value}]},
    Keyboard:{dismiss:()=>{dismissed++}},reviewLocalDraft,draftCopy,isolatedLabCopy,walletAppFlowCopy,translate,styles:{},MODAL_ANIMATION:'none',
    React:{createElement:(type:unknown,props:unknown,...children:unknown[])=>({type,props,children})}};
  const fn=new Function(...Object.keys(context),code+'\nreturn OfflineDraftModal;')(...Object.values(context));
  const render=()=>{cursor=0;return fn({account:{account:from,label:'Public test account'},initialRecipient:to,close:()=>{}})};
  const nodes=(tree:any):any[]=>!tree||typeof tree!=='object'?[]:[tree,...(tree.children??[]).flat(Infinity).flatMap(nodes)];
  const field=(tree:any,label=draftCopy(locale,'amount'))=>{const input=nodes(tree).find(n=>n.type==='Field'&&n.props.label===label);assert.ok(input);return input.props};
  const check=(tree:any)=>{const button=nodes(tree).find(n=>n.type==='Button'&&n.props.label===draftCopy(locale,'review'));assert.ok(button);button.props.onPress()};
  const rows=(tree:any)=>nodes(tree).filter(n=>n.type==='View'&&n.props?.accessibilityRole==='text');
  const observation=(tree:any)=>nodes(tree).find(n=>n.type==='IsolatedDraftObservation').props.draft;
  return{render,field,check,rows,observation,get dismissed(){return dismissed}};
}
test('actual successful draft review dismisses the keyboard once and reveals exact total with no signing or balance read',()=>{
  const f=fixture();f.field(f.render()).onChangeText('5');f.check(f.render());const tree=f.render();
  assert.equal(f.dismissed,1);assert.match(JSON.stringify(tree),/IsolatedDraftObservation/);
  assert.deepEqual(f.rows(tree).map(row=>row.children.map((text:any)=>text.children[0])),[
    ['Amount','5 YNXT'],['Estimated network fee','1 YNXT'],['Estimated total','6 YNXT']
  ]);
  assert.equal(f.observation(tree).total,'6');
  assert.doesNotMatch(JSON.stringify(tree),/RegisteredTransfer|5 \/ 1 \/ 6 YNXT/);
  assert.doesNotMatch(body,/reviewSelectedTransfer\(|\.sign\(|fetch\(/);
});
test('actual invalid review keeps the draft input editable and never dismisses the keyboard',()=>{
  const f=fixture();for(const value of ['0','1.5','not an amount','9007199254740991','1000000000000000000']){f.field(f.render()).onChangeText(value);f.check(f.render());assert.equal(f.field(f.render()).value,value);assert.equal(f.dismissed,0);assert.deepEqual(f.rows(f.render()),[])}
  assert.match(JSON.stringify(f.render()),/Check the other account/);
});
test('editing after successful review retires its total; invalid follow-up does not dismiss or clear user input',()=>{
  const f=fixture();f.field(f.render()).onChangeText('5');f.check(f.render());assert.equal(f.dismissed,1);
  f.field(f.render()).onChangeText('1.5');assert.doesNotMatch(JSON.stringify(f.render()),/5 \/ 1 \/ 6 YNXT/);f.check(f.render());assert.equal(f.dismissed,1);assert.equal(f.field(f.render()).value,'1.5');
  assert.deepEqual(f.rows(f.render()),[]);assert.equal(f.observation(f.render()),null);
  f.field(f.render()).onChangeText('8');f.check(f.render());
  assert.deepEqual(f.rows(f.render()).map(row=>row.children[1].children[0]),['8 YNXT','1 YNXT','9 YNXT']);
  f.field(f.render(),'Recipient').onChangeText('');
  assert.deepEqual(f.rows(f.render()),[]);assert.equal(f.observation(f.render()),null);
});
test('maximum valid whole amount, fee and total wrap and read as separate localized amounts in every locale',()=>{
  for(const locale of SUPPORTED_LOCALES){
    const f=fixture(locale);f.field(f.render()).onChangeText('9007199254740990');f.check(f.render());
    const tree=f.render(),rows=f.rows(tree);
    const labels=[draftCopy(locale,'reviewAmount'),draftCopy(locale,'estimatedFee'),draftCopy(locale,'estimatedTotal')];
    if(locale==='zh-Hans')assert.deepEqual(labels,['金额','预估网络费','预计总计']);
    if(locale==='ar')assert.deepEqual(labels,['المبلغ','رسوم الشبكة المقدّرة','الإجمالي المقدّر']);
    assert.equal(new Set(labels).size,3);assert.equal(rows.length,3,locale);
    const values=['9007199254740990 YNXT','1 YNXT','9007199254740991 YNXT'];
    rows.forEach((row,i)=>{
      const [label,value]=row.children;
      assert.deepEqual(label.children,[labels[i]]);assert.deepEqual(value.children,[values[i]]);
      assert.equal(row.props.accessible,true);assert.equal(row.props.accessibilityLanguage,locale);
      assert.equal(row.props.accessibilityLabel,labels[i]+(isRTL(locale)?'، ':', ')+values[i]);
      assert.equal(row.props.style.at(-1).flexWrap,'wrap');
      assert.equal(row.props.style.at(-1).direction,isRTL(locale)?'rtl':'ltr');
      assert.equal(value.props.style.at(-1).direction,'ltr');
      for(const text of [label,value]){
        assert.equal(text.props.numberOfLines,undefined);assert.notEqual(text.props.allowFontScaling,false);
        assert.notEqual(text.props.adjustsFontSizeToFit,true);assert.equal(text.props.maxFontSizeMultiplier,undefined);
      }
    });
    assert.doesNotMatch(JSON.stringify(tree),/RegisteredTransfer/);
  }
});
