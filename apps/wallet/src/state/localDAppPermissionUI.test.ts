import {labReviewCopy} from "../i18n/labReviewCopy";
import {recoveryScope} from "../i18n/recoveryScope";
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {ynxAddressFromEVM} from '@ynx-chain/wallet-auth';
import {WalletOperationLifecycle} from '../security/operationLifecycle';
import {evmAddressFromYNX} from '@ynx-chain/wallet-auth';
import {localDAppCopy,localDAppPermissionView} from './localDAppPermissionView';
import {walletConnectPermissionLabel} from '../walletConnect/permissionPresentation';
const source=readFileSync(new URL('../../App.tsx',import.meta.url),'utf8');
const body=source.slice(source.indexOf('function LocalDAppRecords('),source.indexOf('function LocalPermissions('));
const code=ts.transpileModule(body,{fileName:'App.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText;
const a=ynxAddressFromEVM('0x'+'11'.repeat(20)),b=ynxAddressFromEVM('0x'+'22'.repeat(20));
const row={origin:'https://first.invalid',methods:['eth_accounts'],shortId:'abcdef012345',approvedAt:'2026-01-01T00:00:00.000Z',expiresAt:'2026-12-01T00:00:00.000Z'};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
  const life=new WalletOperationLifecycle();life.setAccount(a);const open=life.scope().begin({requireUnlocked:false});life.unlock(open);open.finish();
  const scope=life.scope(),slots:any[]=[],effects:Array<()=>void>=[];let cursor=0,calls=0;
  let complete!:(rows:unknown)=>void,reject!:(e:Error)=>void;
  const props={account:a,locale:'en'};
  const same=(a:unknown[]|undefined,b:unknown[])=>a&&a.length===b.length&&a.every((v,i)=>Object.is(v,b[i]));
  const hooks={
    useState(value:unknown){const n=cursor++;if(!slots[n])slots[n]={value};return[slots[n].value,(v:unknown)=>{slots[n].value=v}]},
    useRef(value:unknown){const n=cursor++;return slots[n]??(slots[n]={current:value})},
    useEffect(fn:()=>unknown,deps:unknown[]){const n=cursor++,s=slots[n];if(!s||!same(s.deps,deps))effects.push(()=>{s?.cleanup?.();slots[n]={deps,cleanup:fn()}})},
  };
  const context={...hooks,labReviewCopy,useWalletOperations:()=>life,useOperationScope:()=>scope,evmAddressFromYNX,localDAppCopy,localDAppPermissionView,walletConnectPermissionLabel,
    localWalletConnectPermissions:{read:(account:string,guard:()=>void)=>{assert.equal(account,evmAddressFromYNX(props.account));guard();calls++;return new Promise((a,b)=>{complete=a;reject=b}).then(v=>{guard();return v})}},
    AppState:{currentState:'active'},SecondaryButton:'button',View:'View',Text:'Text',ReviewRow:'row',styles:{},translate:()=> 'Account',
    formatDateTime:(_locale:string,value:string|Date)=>new Date(value).toISOString(),React:{createElement:(type:unknown,props:unknown,...children:unknown[])=>({type,props,children})}};
  const fn=new Function(...Object.keys(context),code+'\nreturn LocalDAppRecords;')(...Object.values(context));
  const render=()=>{cursor=0;const tree=fn(props);for(const effect of effects.splice(0))effect();return tree};
  const nodes=(tree:any):any[]=>!tree||typeof tree!=='object'?[]:[tree,...(tree.children??[]).flat(Infinity).flatMap(nodes)];
  const press=(tree:any)=>{const button=nodes(tree).find(n=>n.type==='button');assert.ok(button);button.props.onPress()};
  return{props,life,scope,render,press,nodes,complete:(rows=[row])=>complete(rows),reject:()=>reject(Error('read failed')),get calls(){return calls},unmount(){for(const slot of slots)slot?.cleanup?.()}};
}
test('actual local record action is lazy and single-flight, displays saved scope, account, expiry and unknown remote status',async()=>{
  const f=fixture(),tree=f.render();assert.equal(f.calls,0);f.press(tree);f.press(tree);assert.equal(f.calls,1);
  f.complete();await flush();const view=JSON.stringify(f.render());
  assert.match(view,/first.invalid/);assert.match(view,/Public address and network only/);assert.match(view,/Expired when read/);
  assert.ok(view.includes(a));assert.match(view,/Remote status was not checked/);assert.match(view,/cannot connect, approve or revoke/);
  assert.equal(f.nodes(f.render()).filter(n=>n.type==='button').length,1);f.unmount();
});
test('failed refresh clears the old record without inventing empty permissions or contacting the remote',async()=>{
  const f=fixture();f.press(f.render());f.complete();await flush();assert.match(JSON.stringify(f.render()),/first.invalid/);
  f.press(f.render());assert.doesNotMatch(JSON.stringify(f.render()),/first.invalid/);f.reject();await flush();
  const failed=JSON.stringify(f.render());assert.match(failed,/Could not read/);assert.doesNotMatch(failed,/No saved permissions|first.invalid/);f.unmount();
});
test('switch/lock/A-B-A/close retire the original read; stale data and stale callbacks cannot act on another owner',async()=>{
  for(const action of ['switch','lock','ABA','close']){
    const f=fixture(),old=f.render();f.press(old);
    if(action==='switch'){f.life.setAccount(b);f.props.account=b;f.render()}
    else if(action==='lock'){f.life.lock();f.render()}else if(action==='ABA'){f.life.setAccount(b);f.life.setAccount(a);f.render()}else f.unmount();
    f.press(old);assert.equal(f.calls,1);f.complete();await flush();
    if(action!=='close')assert.doesNotMatch(JSON.stringify(f.render()),/first.invalid/);f.unmount();
  }
});
test('already visible records disappear on the first new-account or locked render, before effect cleanup',async()=>{
  const f=fixture();f.press(f.render());f.complete();await flush();assert.match(JSON.stringify(f.render()),/first.invalid/);
  f.life.setAccount(b);f.props.account=b;assert.doesNotMatch(JSON.stringify(f.render()),/first.invalid/);f.unmount();
});
test('a genuine empty local result is marked local only, and no network/approve/revoke entry is reachable',async()=>{
  const f=fixture();f.press(f.render());f.complete([]);await flush();const view=JSON.stringify(f.render());
  assert.match(view,/No saved permissions/);assert.match(view,/does not confirm remote revocation/);
  assert.doesNotMatch(body,/\.revoke\(|walletConnectRuntime|fetch\(|signOnce|approveSession|disconnect\(/);
  assert.match(source,/isolatedLab\?<LocalDAppRecords/);assert.match(source,/!offlineQA\?<WalletConnectButton/);f.unmount();
});

test('real account navigation now mounts local-only records in a lab, keeping normal permissions and remote controls separate',async()=>{
  const {draftCopy}=await import('../i18n/localDraftCopy');
  const {isolatedLabCopy}=await import('../i18n/isolatedLabCopy');
  const {walletDashboardCopy}=await import('../i18n/dashboardCopy');
  const {translate,walletCopy}=await import('../i18n/i18n');
  const {controlCopy}=await import('../control/controlCopy');
  const dashboard=source.slice(source.indexOf('function Dashboard('),source.indexOf('function SetupModal('));
  const code=ts.transpileModule(dashboard+'\nreturn Dashboard;',{fileName:'App.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText;
  for(const lab of [true,false]){
    const nodes:any[]=[],states:unknown[]=[];let cursor=0;
    const components=Object.fromEntries([...dashboard.matchAll(/<([A-Z]\w*)[ />]/g)].map(([,name])=>[name,name]));
    const ctx={...components,Platform:{OS:'android'},NativeModules:{},registeredNetwork:()=>null,offlineQA:true,observerQA:false,custodyPreview:true,isolatedLab:lab,custodyLab:lab,deviceLab:lab,
      draftCopy,isolatedLabCopy,translate,walletDashboardCopy,walletCopy,controlCopy,recoveryScope,styles:{},ACTIVE_COLORS:{},MODAL_ANIMATION:'none',
      Wallet:'Wallet',UserRound:'UserRound',LayoutGrid:'LayoutGrid',History:'History',
      React:{createElement:(type:unknown,props:any)=>nodes.push({type,props:props??{}})},
      useState:(value:unknown)=>{const id=cursor++;if(!(id in states))states[id]=value;return[states[id],(next:unknown)=>{states[id]=next}]},
      useEffect:()=>{},useMemo:()=>null,useRef:()=>({current:null}),useCallback:(fn:unknown)=>fn,useOperationScope:()=>null,useWalletOperations:()=>null,short:(v:string)=>v};
    const fn=new Function(...Object.keys(ctx),code)(...Object.values(ctx));
    const render=()=>{cursor=0;nodes.length=0;fn({selected:{account:a,label:'Public fixture',backupConfirmed:true},locale:'en'})};
    render();nodes.find(n=>n.props.testID==='wallet-tab-account')!.props.onPress();render();
    const local=nodes.find(n=>n.type===(lab?'LocalDAppRecords':'LocalPermissions'));assert.ok(local);assert.equal(local.props.account,a);
    assert.equal(nodes.some(n=>n.type===(lab?'LocalPermissions':'LocalDAppRecords')),false);
    for(const name of ['SendModal','WalletConnectButton','WalletScanner'])assert.equal(nodes.some(n=>n.type===name),false,name);
  }
});

test('a completed old read callback cannot start another read after A-B-A; a newly rendered action can',async()=>{
  const f=fixture(),old=f.render();f.press(old);f.complete();await flush();f.render();
  f.life.setAccount(b);f.life.setAccount(a);f.render();f.press(old);assert.equal(f.calls,1);
  f.press(f.render());assert.equal(f.calls,2);f.complete([]);await flush();assert.match(JSON.stringify(f.render()),/No saved permissions/);f.unmount();
});
