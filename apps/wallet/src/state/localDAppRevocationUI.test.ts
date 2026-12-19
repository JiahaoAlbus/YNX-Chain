import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {ynxAddressFromEVM,evmAddressFromYNX} from '@ynx-chain/wallet-auth';
import {WalletOperationLifecycle} from '../security/operationLifecycle';
import {walletConnectPermissionLabel} from '../walletConnect/permissionPresentation';
import {walletConnectAddressOnlyCopy} from '../walletConnect/addressOnlyPresentation';
const file=new URL('../../App.tsx',import.meta.url),currentSource=readFileSync(file,'utf8');
const a=ynxAddressFromEVM('0x'+'11'.repeat(20)),b=ynxAddressFromEVM('0x'+'22'.repeat(20));
const row=Object.freeze({origin:'https://public-fixture.invalid',methods:['eth_accounts'],shortId:'123456abcdef',approvedAt:'2026-01-01T00:00:00.000Z',expiresAt:'2026-12-31T00:00:00.000Z'});
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(source=currentSource){
  const body=source.slice(source.indexOf('function LocalPermissions('),source.indexOf('function OriginalLookup('));
  const code=ts.transpileModule(body,{fileName:'App.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText;
  const life=new WalletOperationLifecycle();life.setAccount(a);const opening=life.scope().begin({requireUnlocked:false});life.unlock(opening);opening.finish();
  const scope=life.scope(),slots:any[]=[],effects:Array<()=>void>=[];let cursor=0,revokes=0,hold=false;
  let finish!:()=>void,fail!:()=>void;
  const props={account:a,locale:'en'};
  const same=(a:unknown[]|undefined,b:unknown[])=>a&&a.length===b.length&&a.every((v,i)=>Object.is(v,b[i]));
  const hooks={
    useState(value:unknown){const n=cursor++;if(!slots[n])slots[n]={value};return[slots[n].value,(v:unknown)=>{slots[n].value=v}]},
    useRef(value:unknown){const n=cursor++;return slots[n]??(slots[n]={current:value})},
    useEffect(fn:()=>unknown,deps:unknown[]){const n=cursor++,s=slots[n];if(!s||!same(s.deps,deps))effects.push(()=>{s?.cleanup?.();slots[n]={deps,cleanup:fn()}})},
  };
  const context={...hooks,useWalletOperations:()=>life,useOperationScope:()=>scope,evmAddressFromYNX,walletConnectPermissionLabel,walletConnectAddressOnlyCopy,
    localWalletConnectPermissions:{read:async(address:string,guard:()=>void)=>{assert.equal(address,evmAddressFromYNX(props.account));guard();return [row]},revoke:async(original:unknown,address:string,guard:()=>void)=>{
      assert.equal(original,row);assert.equal(address,evmAddressFromYNX(a));guard();revokes++;
      if(hold)await new Promise<void>((resolve,reject)=>{finish=resolve;fail=()=>reject(Error('ack unknown'))});guard();
    }},AppState:{currentState:'active'},SecondaryButton:'button',View:'View',Text:'Text',ReviewRow:'row',styles:{},formatDateTime:(_locale:string,v:unknown)=>String(v),
    React:{createElement:(type:unknown,props:unknown,...children:unknown[])=>({type,props,children})}};
  const fn=new Function(...Object.keys(context),code+'\nreturn LocalPermissions;')(...Object.values(context));
  const render=()=>{cursor=0;const tree=fn(props);for(const run of effects.splice(0))run();return tree};
  const nodes=(tree:any):any[]=>!tree||typeof tree!=='object'?[]:[tree,...(tree.children??[]).flat(Infinity).flatMap(nodes)];
  const button=(tree:any,label:string)=>{const button=nodes(tree).find(n=>n.type==='button'&&n.props.label===label);assert.ok(button,label);return button.props};
  const confirmation=async()=>{button(render(),'App permissions on this device').onPress();await flush();button(render(),'Revoke on this device').onPress();return button(render(),'Confirm local revocation')};
  return{props,life,render,button,confirmation,get revokes(){return revokes},hold(){hold=true},finish:()=>finish(),fail:()=>fail(),unmount(){scope.cancel();for(const slot of slots)slot?.cleanup?.()}};
}
test('a retained confirmation is rejected after the original view unmounts',async()=>{
  const f=fixture(),confirm=await f.confirmation();f.unmount();confirm.onPress();await flush();assert.equal(f.revokes,0);
});
test('A-B-A account switching retires the original render confirmation',async()=>{
  const f=fixture(),confirm=await f.confirmation();f.life.setAccount(b);f.life.setAccount(a);confirm.onPress();await flush();assert.equal(f.revokes,0);f.unmount();
});
test('normal foreground original-row confirmation still removes only local permission once and never claims remote disconnect',async()=>{
  const f=fixture(),confirm=await f.confirmation();f.hold();confirm.onPress();confirm.onPress();assert.equal(f.revokes,1);f.finish();await flush();
  const view=JSON.stringify(f.render());assert.match(view,/Local permission removed/);assert.match(view,/does not confirm a remote disconnect/);f.unmount();
});
test('lost revoke ACK remains unknown with no automatic retry; lock during return cannot report success to a new view',async()=>{
  for(const lock of [false,true]){
    const f=fixture(),confirm=await f.confirmation();f.hold();confirm.onPress();if(lock)f.life.lock();
    if(lock)f.finish();else f.fail();await flush();const view=JSON.stringify(f.render());
    assert.equal(f.revokes,1);assert.doesNotMatch(view,/Local permission removed/);if(!lock)assert.match(view,/Revocation unconfirmed/);f.unmount();
  }
});
