import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import ts from "typescript";
import {SUPPORTED_LOCALES,translate} from "../i18n/i18n";
import {walletDashboardCopy} from "../i18n/dashboardCopy";
import {isolatedLabCopy} from "../i18n/isolatedLabCopy";
import {labReviewCopy} from "../i18n/labReviewCopy";
import {labCopy,labFreshness} from "../i18n/ledgerLabCopy";

const app=readFileSync(new URL("../../App.tsx",import.meta.url),"utf8");
const compile=(source:string)=>ts.transpileModule(source,{fileName:"App.tsx",compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React,
}}).outputText;
const react={Fragment:"fragment",createElement:(type:string,props:any,...children:any[])=>({type,props:props??{},children})};

test("dashboard, transfer estimates and QR notices have explicit copy for all 12 locales",()=>{
  for(const locale of SUPPORTED_LOCALES){
    const messages=[
      ...(["testnet","labStatus","phoneStatus","testKeys","balance","copyAddress","addressCopied","toolbox","localRecords","manage","preferences","device","options","language","details","receiptHint","receive","hide"] as const)
        .map(key=>walletDashboardCopy(locale,key)),
      ...(["review","help"] as const).map(key=>isolatedLabCopy(locale,key)),
      ...(["readAt","savedExpiry","heading","source","balance","missing","nonce","unavailable","exhausted","unknown","enough","short","block","validity","failed","expired","checking","check"] as const)
        .map(key=>labReviewCopy(locale,key)),
      ...(["balance","idle","check","reread"] as const).map(key=>labCopy(locale,key)),
    ];
    for(const value of messages){assert.ok(value.length>0,locale);assert.equal(value,value.trim())}
    assert.match(labCopy(locale,"idle"),/30/);
    const instant=1_800_000_029_701;
    const clock=new Intl.DateTimeFormat(locale,{hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).format(instant);
    const displayed=labFreshness(locale,instant);
    assert.ok(displayed.includes(clock));assert.doesNotMatch(displayed,/\{time\}/);
    if(locale==="ar")assert.ok(displayed.includes("\u2066"+clock+"\u2069"));
    assert.notEqual(walletDashboardCopy(locale,"receive"),isolatedLabCopy(locale,"review"));
    assert.notEqual(walletDashboardCopy(locale,"copyAddress"),walletDashboardCopy(locale,"addressCopied"));
  }
  assert.match(walletDashboardCopy("zh-Hans","receiptHint"),/是否到账/);
  assert.match(walletDashboardCopy("zh-Hans","labStatus"),/暂不支持签名和转账/);
  assert.match(walletDashboardCopy("zh-Hans","phoneStatus"),/仅限指定局域网.*不能签名或付款/);
  assert.match(app,/<Text style=\{styles.brand\}>Yank<\/Text>/);
});

test("locked wallets retain language settings and a single unlock and backup path",()=>{
  const locale="zh-Hans";
  const actions:string[]=[];
  const scope={React:react,styles:{},ACTIVE_COLORS:{},ActionTouch:"touch",Languages:"languages",Lock:"lock",View:"view",
    Screen:"screen",PageIn:"page",EntryArtwork:"art",Text:"text",Button:"button",ActivityIndicator:"spinner",
    Fingerprint:"fingerprint",SecondaryButton:"secondary",DeviceApprovalCheck:"deviceCheck",locale,translate,yankTitle:(s:string)=>s,short:()=>"public label",
    setSettings:(visible:boolean)=>{if(visible)actions.push("settings")},lock:()=>actions.push("lock")};
  const start=app.indexOf("<View style={styles.headerActions}>");
  const header=app.slice(start,app.indexOf("</View>",start)+7);
  const lockPage=app.slice(app.indexOf("function Locked("),app.indexOf("function Dashboard("));
  const {controls,Locked}=new Function(...Object.keys(scope),compile(
    "function controls(selected,lockState){return ("+header+")}"+lockPage
  )+"\nreturn {controls,Locked};")(...Object.values(scope));
  const top=(locked:boolean,selected=true)=>controls(selected?{}:null,{locked}).children.filter(Boolean);
  const buttons=top(true);
  assert.equal(buttons.length,1);
  assert.equal(buttons[0].props.accessibilityLabel,translate(locale,"settingsTitle"));
  assert.equal(top(false,false).length,1);
  const unlocked=top(false);assert.equal(unlocked.length,2);
  assert.equal(unlocked[1].props.accessibilityLabel,translate(locale,"lockWallet"));
  const fields=(busy:boolean)=>Locked({locale,account:{label:"Local",account:"example"},busy,
    unlock:()=>actions.push("unlock"),recovery:()=>actions.push("recover")}).children[0].children;
  const page=fields(false),pending=fields(true);
  assert.equal(page[4].props.disabled,false);assert.equal(pending[4].props.disabled,true);
  assert.equal(page[4].props.label,translate(locale,"unlock"));
  assert.equal(page[5].props.label,"用备份恢复账户");
  assert.match(page[6].children[0],/离线备份.*不会自动登录其他应用/);
  assert.equal(page[7].type,"deviceCheck");
  assert.deepEqual(page[7].props,{locale,locked:true,busy:false});
  assert.deepEqual(pending[7].props,{locale,locked:true,busy:true});
  assert.deepEqual(actions,[]);
  buttons[0].props.onPress();page[4].props.onPress();page[5].props.onPress();unlocked[1].props.onPress();
  assert.deepEqual(actions,["settings","unlock","recover","lock"]);
});

test("balance disclosure reads only the current child and never initiates or repeats a lookup",()=>{
  const source=app.slice(app.indexOf("function SecondaryButton("),app.indexOf("function DangerButton("));
  let expanded=false,reads=0;
  const scope={React:react,styles:{},ACTIVE_COLORS:{},WalletLocaleContext:{},useContext:()=>"zh-Hans",walletDashboardCopy,
    useState:()=>[expanded,(fn:(v:boolean)=>boolean)=>{expanded=fn(expanded)}],ActionTouch:"touch",PageIn:"details",
    View:"view",Text:"text",ChevronDown:"chevron",RefreshCw:"refresh",ActivityIndicator:"spinner"};
  const render=new Function(...Object.keys(scope),compile(source)+"\nreturn SecondaryButton;")(...Object.values(scope));
  const page=(details:string,disabled=false)=>render({label:"Read balance",caption:"Read",kind:"balance",details,disabled,onPress:()=>reads++});
  const first=page("original-height");
  assert.doesNotMatch(JSON.stringify(first),/original-height/);
  const [refresh,more]=first.children[0].children;
  assert.equal(refresh.props.accessibilityLabel,"Read");
  assert.equal(refresh.props.accessibilityHint,"Read balance");
  assert.equal(refresh.props.disabled,false);assert.equal(more.props.accessibilityState.expanded,false);
  more.props.onPress();
  assert.match(JSON.stringify(page("original-height")),/original-height/);
  const pending=page("expired",true);
  assert.doesNotMatch(JSON.stringify(pending),/original-height/);
  assert.equal(pending.children[0].children[0].props.disabled,true);
  assert.equal(pending.children[0].children[1].props.accessibilityState.expanded,true);
  pending.children[0].children[1].props.onPress();
  assert.equal(reads,0);
  const closed=page("fresh-height");
  assert.doesNotMatch(JSON.stringify(closed),/fresh-height/);
  closed.children[0].children[0].props.onPress();assert.equal(reads,1);
});

// Execute the actual interaction callbacks against a deterministic animation
// driver. This is not a frame-rate, touch-hardware or screen-reader test.
function motion(reduce:boolean){
  const animations:any[]=[],cleanup:Array<()=>void>=[];
  const hook=(fn:()=>void|(()=>void))=>{const release=fn();if(release)cleanup.push(release)};
  class Value{
    constructor(public value:number){}
    setValue(v:number){this.value=v}
    interpolate(settings:unknown){return settings}
    stopAnimation(){}
  }
  const native={Animated:{Value,View:"view",createAnimatedComponent:()=>"touch",
    timing:(_value:Value,options:any)=>{
      const animation={options,started:false,stopped:false,start(...args:unknown[]){assert.equal(args.length,0);this.started=true},stop(){this.stopped=true}};
      animations.push(animation);return animation;
    }},Easing:{out:()=>null},Pressable:"pressable"};
  const runtime={createContext:()=>null,useContext:()=>reduce,useLayoutEffect:hook,useEffect:hook,useRef:(current:unknown)=>({current})};
  const exposed:any={};
  const js=compile(readFileSync(new URL("./WalletMotion.tsx",import.meta.url),"utf8"));
  new Function("exports","require","React",js)(exposed,(name:string)=>name==="react"?runtime:native,react);
  return {animations,unmount:()=>cleanup.reverse().forEach(fn=>fn()),...exposed} as {
    animations:Array<{options:{useNativeDriver:boolean;isInteraction:boolean;duration:number};started:boolean;stopped:boolean}>;
    unmount:()=>void;ActionTouch:(v:any)=>any;PageIn:(v:any)=>any;
  };
}

for(const reduced of [false,true])test("press and page motion preserve dispatch and immediate replacement, reduced motion "+reduced,()=>{
  const ui=motion(reduced);let clicks=0;
  const button=ui.ActionTouch({onPress:()=>clicks++,children:"receive"});
  button.props.onPressIn();button.props.onPressOut();assert.equal(clicks,0);
  button.props.onPress();assert.equal(clicks,1);
  const page=ui.PageIn({page:"records",children:"current only"});
  assert.deepEqual(page.children,["current only"]);
  assert.equal(ui.animations.length,reduced?0:3);
  for(const item of ui.animations){
    assert.ok(item.started);assert.equal(item.options.useNativeDriver,true);
    assert.equal(item.options.isInteraction,false);assert.ok(item.options.duration<=160);
  }
  ui.unmount();assert.equal(clicks,1);
  if(!reduced)assert.ok(ui.animations.at(-1)?.stopped);
});
