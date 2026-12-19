import {recoveryScope} from "../i18n/recoveryScope";
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
import {draftCopy} from "../i18n/localDraftCopy";
import {isolatedLabCopy} from "../i18n/isolatedLabCopy";
import {walletDashboardCopy} from "../i18n/dashboardCopy";
import {translate, walletCopy} from "../i18n/i18n";
import {controlCopy} from "../control/controlCopy";

const app=readFileSync(new URL("../../App.tsx",import.meta.url),"utf8");
const dashboard=app.slice(app.indexOf("function Dashboard("),app.indexOf("function SetupModal("));
const compiled=ts.transpileModule(dashboard+"\nreturn Dashboard;",{
  fileName:"App.tsx",compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React},
}).outputText;

// Render the production JSX and exercise only tab/modal choices. No effects,
// authorization, keys, storage, host, network or signing capabilities are supplied.
function renderDashboard(offlineQA:boolean,observerQA=false,custodyPreview=false,custodyLab=false,deviceLab=false,backupConfirmed=true){
  const states:unknown[]=[],nodes:Array<{type:string;props:Record<string,any>}>=[];
  let index=0;
  const components=Object.fromEntries([...dashboard.matchAll(/<([A-Z]\w*)[ />]/g)].map(([,name])=>[name,name]));
  const scope={
    Platform:{OS:"android"},NativeModules:{},registeredNetwork:()=>null,...components,offlineQA,observerQA,custodyPreview,custodyLab,deviceLab,isolatedLab:custodyLab||deviceLab,isolatedLabCopy,draftCopy,translate,walletDashboardCopy,walletCopy,controlCopy,recoveryScope,styles:{},ACTIVE_COLORS:{},MODAL_ANIMATION:"none",
    Wallet:"Wallet",UserRound:"UserRound",LayoutGrid:"LayoutGrid",History:"History",
    React:{Fragment:"Fragment",createElement:(type:string,props:any,...children:any[])=>nodes.push({type,props:{...props,children}})},
    useState:(value:unknown)=>{
      const id=index++;
      if(!(id in states))states[id]=value;
      return [states[id],(next:unknown)=>{states[id]=next}];
    },
    useEffect:()=>{},useMemo:()=>null,useRef:()=>({current:null}),useCallback:(fn:unknown)=>fn,
    useOperationScope:()=>null,useWalletOperations:()=>null,short:(value:string)=>value,
  };
  const run=new Function(...Object.keys(scope),compiled)(...Object.values(scope));
  function render(){
    index=0;nodes.length=0;
    run({selected:{label:"Controlled",account:"local-public-account",backupConfirmed},locale:"en",clearCode:()=>{}});
  }
  function press(value:string){
    const node=nodes.find(({props})=>props.testID===value||props.label===value);
    assert.ok(node,value);node.props.onPress();render();
  }
  render();
  return {nodes,press,has:(name:string)=>nodes.some(node=>node.type===name),
    tabs:()=>nodes.filter(n=>n.props.accessibilityRole==="tab").map(n=>n.props.accessibilityLabel)};
}

test("account backup state never attests to either independent PQ key and viewing is explicit",()=>{
  for(const confirmed of [true,false]){
    const page=renderDashboard(true,false,true,true,false,confirmed),copy=recoveryScope("en");
    const viewer=()=>page.nodes.find(n=>n.type==="RecoveryExportModal")!.props;
    page.press("wallet-tab-account");
    assert.equal(viewer().visible,false);
    assert.ok(page.nodes.some(n=>n.type==="Text"&&n.props.children.includes(copy.separate)));
    const account=page.nodes.find(n=>n.type==="InfoCard"&&n.props.title===translate("en","accountSafety"))!.props;
    if(confirmed)assert.equal(account.body,copy.account);else assert.match(account.body,/Backup is not confirmed/);
    assert.doesNotMatch(account.body,/Offline backup confirmed/);
    page.press(copy.view);assert.equal(viewer().visible,true);
    viewer().close();page.press("wallet-tab-account");assert.equal(viewer().visible,false);
  }
});

test("offline dashboard exposes the local account and its original records without mounting network actions",()=>{
  const page=renderDashboard(true);
  assert.deepEqual(page.tabs(),["Assets","Records","Account"]);
  page.press("Receive");assert.equal(page.has("NativeReceiveModal"),true);
  page.nodes.find(n=>n.type==="NativeReceiveModal")!.props.close();
  for(const section of ["records","account","assets"]){
    page.press("wallet-tab-"+section);
    for(const name of ["SendModal","NativeContractModal","WalletConnectButton","EvmCompatibilityModal","WalletCenter","WalletControlCenter","WalletScanner","FaucetModal"])
      assert.equal(page.has(name),false,name);
    if(section==="records"){
      page.press("Confirmed transfer history");assert.ok(page.has("NativeTransferHistoryModal"));
      page.nodes.find(n=>n.type==="NativeTransferHistoryModal")!.props.close();
      page.press("Pay payment receipts");assert.ok(page.has("WalletPayHistoryModal"));
      page.nodes.find(n=>n.type==="WalletPayHistoryModal")!.props.close();
    }
    if(section==="account")assert.ok(page.nodes.some(n=>n.props.label==="Language and accessibility"));
  }
});
test("connected dashboard keeps the DApp listener, payment scanner and YNX-specific views",()=>{
  const page=renderDashboard(false);
  assert.deepEqual(page.tabs(),["Assets","Records","Apps","Account"]);
  assert.ok(page.nodes.some(n=>n.props.label==="Scan QR code"));
  for(const section of ["records","account","apps","assets"]){
    page.press("wallet-tab-"+section);
    const buttons=page.nodes.filter(n=>n.type==="WalletConnectButton");
    assert.equal(buttons.length,1);assert.equal(buttons[0]!.props.showButton,section==="apps");
    if(section==="records")assert.ok(page.nodes.some(n=>n.props.label==="Review stored transfer"));
    if(section==="apps")assert.ok(page.nodes.some(n=>n.props.label==="Read native contracts"));
  }
  page.press("Send");assert.equal(page.nodes.find(n=>n.type==="SendModal")?.props.visible,true);
});

// Non-WalletConnect custom URLs reach the existing product session parser.
// Neither a scheme match nor a foreign-chain DApp may create a review.
import {parseProductSessionWalletURL,reviewWalletConnectSessionProposal} from "@ynx-chain/wallet-auth";
import {PRODUCT_SESSION_REGISTRY} from "../protocol/registry";
test("dedicated bridge links and non-YNX DApp proposals cannot enter authorization",()=>{
  const now=new Date("2026-10-01T00:00:00.000Z");
  for(const url of ["ynxwallet://bridge","ynxwallet://cross-chain/start","ynxwallet://cctp/confirm","ynxwallet://authorize?route=cross-chain-route"])
    assert.throws(()=>parseProductSessionWalletURL(PRODUCT_SESSION_REGISTRY,url,now));
  function review(chain:string){
    const proposal={id:1,verifyContext:{verified:{origin:"https://example.com",validation:"VALID",verifyUrl:"https://verify.walletconnect.com/",isScam:false}},
      params:{id:1,expiryTimestamp:now.getTime()/1000+3600,relays:[{protocol:"irn"}],pairingTopic:"d".repeat(64),
        proposer:{publicKey:"c".repeat(64),metadata:{name:"Local",description:"Local",url:"https://example.com/",icons:["https://example.com/icon.png"]}},
        requiredNamespaces:{eip155:{chains:[chain],methods:["eth_accounts"],events:["accountsChanged","chainChanged"]}},optionalNamespaces:{}}};
    return reviewWalletConnectSessionProposal(proposal,{account:"0x"+"a".repeat(40),now});
  }
  assert.ok(review("eip155:6423"));
  for(const chain of ["eip155:1","eip155:42161","eip155:137"])assert.throws(()=>review(chain));
});

test("ADB observer is a separate launch-only application without Internet, signing or transfer entry",()=>{
  const page=renderDashboard(true,true);
  assert.ok(page.has("LedgerObservation"));
  assert.deepEqual(page.tabs(),["Assets","Records","Account"]);
  for(const key of ["SendModal","WalletConnectButton","FaucetModal","WalletScanner"])assert.equal(page.has(key),false);
  assert.equal(renderDashboard(true).has("LedgerObservation"),false);
  assert.equal(renderDashboard(false).has("LedgerObservation"),false);
  const manifest=readFileSync(new URL("../../android/app/src/observer/AndroidManifest.xml",import.meta.url),"utf8");
  assert.match(manifest,/android.permission.INTERNET" tools:node="remove"/);
  assert.match(manifest,/intent-filter tools:node="removeAll"/);
  assert.doesNotMatch(manifest,/android.intent.action.VIEW/);
});

test('custody preview has a separate original picker in Records and no legacy payment or external network controls',()=>{
  const page=renderDashboard(true,false,true);
  assert.equal(page.has("OriginalLookup"),false);
  page.press("wallet-tab-records");
  assert.equal(page.has("OriginalLookup"),true);
  assert.equal(page.nodes.find(n=>n.type==="OriginalLookup")?.props.account,"local-public-account");
  for(const type of ["SendModal","WalletConnectButton","EvmCompatibilityModal","WalletCenter","WalletScanner"])assert.equal(page.has(type),false);
});

test("isolated custody lab mounts HTTPS observation and the original lookup without a legacy send route",()=>{
  const page=renderDashboard(true,false,true,true);
  assert.ok(page.has("LedgerObservation"));
  assert.equal(page.has("SendModal"),false);
  page.press("wallet-tab-records");
  assert.ok(page.has("OriginalLookup"));
});
test("the installed custody account page exposes local request history without starting a relay",()=>{
  const page=renderDashboard(true,false,true);
  page.press("wallet-tab-account");
  assert.ok(page.has("LocalReviewHistory"));
  assert.equal(page.nodes.find(n=>n.type==="LocalReviewHistory")?.props.account,"local-public-account");
  assert.equal(page.has("WalletConnectButton"),false);
});

test('phone lab shows the same check-transfer copy and original records with all approval/send controls absent',()=>{
  const page=renderDashboard(true,false,true,false,true);
  assert.ok(page.has('LedgerObservation'));page.press('Check transfer');assert.ok(page.has('OfflineDraftModal'));
  page.nodes.find(n=>n.type==='OfflineDraftModal')!.props.close();
  page.press('wallet-tab-account');
  for(const name of ['LocalPermissions','SendModal','RegisteredTransfer','WalletConnectButton','WalletScanner'])assert.equal(page.has(name),false,name);
  assert.ok(page.has('DeviceApprovalCheck'));assert.ok(page.has('LocalReviewHistory'));
  page.press('wallet-tab-records');assert.ok(page.has('OriginalLookup'));
});
