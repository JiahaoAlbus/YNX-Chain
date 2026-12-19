import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {runInNewContext} from "node:vm";
import {renderPermissionError} from "../src/permission-error-ui.mjs";
import {initWalletLocale,setWalletCopy,WALLET_LOCALES,WALLET_COPY} from "../src/wallet-locale.mjs";
import {BALANCE_COPY} from "../src/wallet-locale-balance.mjs";
import {PERMISSION_STORE_NOTICE} from "../src/wallet-locale-permissions.mjs";
const source=await readFile(process.env.YNX_BALANCE_SOURCE??new URL("../src/renderer.js",import.meta.url),"utf8");
const html=await readFile(new URL("../src/index.html",import.meta.url),"utf8");
const account="0x"+"1".repeat(40),other="0x"+"2".repeat(40);
const good=(selected=account,formatted="25")=>({ok:true,value:{account:selected,formatted,unit:formatted.includes(".")?"wei":"whole-YNXT",checkedAt:"2026-10-03T00:00:00Z",transferEnabled:false}});
test('sealed Wallet observation is opted into for each account, never a spendable amount',async()=>{
  const h=harness(),c=h.context;
  c.window.ynxWallet.localAccountQA=true;
  c.window.ynxWallet.localLedger=true;
  c.document.documentElement={lang:"zh-Hans"};
  c.keyState={locked:false,authenticating:false};
  await c.refreshAssets();
  assert.equal(h.requests.length,0);
  assert.match(h.get('#balance-status').textContent,/点刷新/);
  const result={ok:true,value:{kind:'isolated-ledger',account,transferEnabled:false,observation:{
    owner:account,stateHeight:'41',balance:'1000',nonce:'0',accountAbsent:false,accountAuthorized:false,
    independentFinality:false,sourceAdmission:false}}};
  const read=c.requestBalanceFromHome(); h.requests[0].resolve(result); await read;
  assert.match(h.get('#balance-status').textContent,/1000 YNXT · nonce 0/);
  for(const k of ['#balance-value','#asset-balance'])assert.equal(h.get(k).textContent,'—');
  const old=c.requestBalanceFromHome();
  c.clearAssetBalance();c.activeAccount='0x'+'3'.repeat(40);
  h.requests[1].resolve(result);await old;
  await c.refreshAssets();
  assert.equal(h.requests.length,2);
  assert.doesNotMatch(h.get('#balance-status').textContent,/1000/);
  c.keyState.locked=true;
  await c.requestBalanceFromHome();assert.equal(h.requests.length,2);
  c.keyState.locked=false;c.activeAccount=account;c.clearAssetBalance();c.document.documentElement.lang='en';
  await c.refreshAssets();assert.equal(h.requests.length,2);
  const absent=c.requestBalanceFromHome();
  h.requests[2].resolve({ok:true,value:{...result.value,observation:{...result.value.observation,accountAbsent:true,balance:null,nonce:null}}});
  await absent;
  assert.match(h.get('#balance-status').textContent,/Account absent/);
  assert.doesNotMatch(h.get('#balance-status').textContent,/YNXT/);
});
function harness(){
  const ids=new Set([...html.matchAll(/id="([^"]+)"/g)].map(m=>m[1])),nodes=new Map(),requests=[];
  const get=selector=>{assert.ok(ids.has(selector.slice(1)),selector);if(!nodes.has(selector))nodes.set(selector,{textContent:["#balance-value","#asset-balance"].includes(selector)?"—":"",value:"",hidden:false,disabled:false,open:false,close(){this.open=false},replaceChildren(){},addEventListener(){}});return nodes.get(selector)};
  const context={document:{querySelector:get},window:{ynxWallet:{balance:()=>new Promise((resolve,reject)=>requests.push({resolve,reject}))}},setInterval(){},setTimeout,clearTimeout,activeAccount:account,accountViewRevision:0,balanceRevision:0,accountState:{account,initialized:true},keyState:{locked:true},
    multichainUI:{render(){}},cctpUI:{invalidate(){},render(){}},originalRecoveryUI:null,desktopUI:{render(){}},aiTaskReviewObserver:{invalidate(){}},transferReviewSummaryUI:null,nativePayProductUI:null,desktopHistoryUI:null,deviceRegistrationUI:null,ideIdentityUI:null,projectControlUI:null,presentApproval(){},renderDeviceCreationStatus(){},refreshDeviceCreationStatus:async()=>{},reconcileAccountView(){},renderPermissionError,errorText:result=>result.error.message,invoiceUI:{clear(){}},invoiceQR:{invalidate(){}},contractUI:{clear(){}},receiveShareUI:{invalidate(){}},receiveCodeUI:{clear(){},refresh(){}},transactionHistoryUI:{clear(){},refresh(){}},invalidateWalletConnectSessions(){},invalidatePaymentInput(){},passwordUI:{render(){}},renderKeyDetail(){},refreshTransactions(){},clearTransactionResolution(){},setView(){},nativeAccountLabel:value=>value,
    accountTitle:get("#account-title"),accountDetail:get("#account-detail"),accountShort:get("#account-short"),signingShort:get("#signing-short"),createAccount:get("#create-account"),addAccount:get("#add-account"),accountList:get("#account-list"),transferReview:null};
  const start=source.indexOf("function clearAssetBalance("),refreshStart=source.indexOf("async function refreshAssets()"),end=source.indexOf('document.querySelector("#refresh-balance")',refreshStart);
  const renderStart=source.indexOf("function renderAccount(payload)"),renderEnd=source.indexOf('createAccount.addEventListener("click"',renderStart);
  assert.ok(refreshStart>=0&&end>refreshStart&&renderStart>=0&&renderEnd>renderStart);
  const copyHelper=source.match(/^function copyUI\([^\n]+/m)?.[0];assert.ok(copyHelper);
  const invoiceClear=source.match(/^function clearInvoiceInput\([^\n]+/m)?.[0];assert.ok(invoiceClear);
  const errorHelper=source.match(/^function showAccountError\([^\n]+/m)?.[0];assert.ok(errorHelper);
  runInNewContext(copyHelper+"\n"+invoiceClear+"\n"+errorHelper+"\n"+source.slice(start>=0?start:refreshStart,end)+"\n"+source.slice(renderStart,renderEnd),context);
  return {context,get,requests};
}
test("actual failed account status clears stale balances and localizes the permission refusal without changing diagnostics",()=>{
  const h=harness(),doc={documentElement:{},querySelector:()=>null,querySelectorAll:()=>[]};
  h.get("#account-detail").ownerDocument=doc;const locale=initWalletLocale({document:doc});
  h.context.renderAccount({ok:false,error:{code:"PERMISSION_STORE_INVALID",message:PERMISSION_STORE_NOTICE}});
  for(const language of WALLET_LOCALES){locale.select(language);assert.equal(h.get("#account-detail").textContent,WALLET_COPY[language][PERMISSION_STORE_NOTICE]);}
  assert.equal(h.context.activeAccount,null);assert.equal(h.get("#balance-value").textContent,"—");assert.equal(h.requests.length,0);
  h.context.renderAccount({ok:false,error:{code:"REMOTE_ERROR",message:"Original <diagnostic>"}});locale.select("zh-Hans");
  assert.equal(h.get("#account-detail").textContent,"REMOTE_ERROR: Original <diagnostic>");
});
for(const response of ["failure","throw","success"]){test(`actual renderer drops late ${response} after failed account status`,async()=>{
  const h=harness(),pending=h.context.refreshAssets();h.get("#balance-value").textContent="old balance";
  h.context.renderAccount({ok:false,error:{code:"ACCOUNT_UNAVAILABLE",message:"Try again"}});
  assert.equal(h.get("#balance-value").textContent,"—");assert.equal(h.get("#asset-balance").textContent,"—");
  if(response==="throw")h.requests[0].reject(Error("offline"));else h.requests[0].resolve(response==="success"?good():{ok:false,error:{message:"stale account error"}});
  await pending;assert.equal(h.get("#balance-status").textContent,"");assert.equal(h.get("#balance-value").textContent,"—");
});}
test("actual renderer makes no balance IPC request without an active account",async()=>{const h=harness();h.context.activeAccount=null;const pending=h.context.refreshAssets();h.requests[0]?.resolve(good());await pending;assert.equal(h.requests.length,0);assert.equal(h.get("#balance-status").textContent,"");});
test('same unlocked account status preserves verified balance with its timestamp during refresh failure',async()=>{
 const h=harness();h.context.keyState.locked=false;const first=h.context.refreshAssets();h.requests[0].resolve(good(account,'25.5'));await first;const timestamp=new Date('2026-10-03T00:00:00Z').toLocaleTimeString();
 h.context.renderAccount({ok:true,value:{initialized:true,account,ynxAccount:account,accounts:[]}});assert.equal(h.get('#balance-value').textContent,'25.5');assert.match(h.get('#balance-status').textContent,/Update pending/);assert.ok(h.get('#balance-status').textContent.includes(timestamp));assert.equal(h.requests.length,2);
 h.requests[1].reject(Error('public offline'));await new Promise(resolve=>setImmediate(resolve));assert.equal(h.get('#balance-value').textContent,'25.5');assert.match(h.get('#balance-status').textContent,/Update pending/);assert.ok(h.get('#balance-status').textContent.includes(timestamp));
});
test('locked same-account status still clears a previously verified balance',async()=>{
 const h=harness();h.context.keyState.locked=false;const first=h.context.refreshAssets();h.requests[0].resolve(good());await first;h.context.keyState.locked=true;h.context.renderAccount({ok:true,value:{initialized:true,account,ynxAccount:account,accounts:[]}});assert.equal(h.get('#balance-value').textContent,'—');h.requests[1].resolve(good());await new Promise(resolve=>setImmediate(resolve));
});
test('same-account status fences the old in-flight response before publishing a newer refresh',async()=>{
 const h=harness();h.context.keyState.locked=false;const first=h.context.refreshAssets();h.requests[0].resolve(good(account,'25'));await first;const old=h.context.refreshAssets();h.context.renderAccount({ok:true,value:{initialized:true,account,ynxAccount:account,accounts:[]}});
 assert.equal(h.requests.length,2);h.requests[1].resolve(good(account,'99'));await old;assert.equal(h.get('#balance-value').textContent,'25');assert.match(h.get('#balance-status').textContent,/Update pending/);assert.equal(h.requests.length,3);
 h.requests[2].resolve(good(account,'26'));await new Promise(resolve=>setImmediate(resolve));assert.equal(h.get('#balance-value').textContent,'26');assert.doesNotMatch(h.get('#balance-status').textContent,/Update pending/);
});
test('switching accounts after a retained snapshot immediately clears it and ignores its late response',async()=>{
 const h=harness();h.context.keyState.locked=false;const first=h.context.refreshAssets();h.requests[0].resolve(good(account,'25'));await first;h.context.renderAccount({ok:true,value:{initialized:true,account,ynxAccount:account,accounts:[]}});
 h.context.renderAccount({ok:true,value:{initialized:true,account:other,ynxAccount:other,accounts:[]}});assert.equal(h.get('#balance-value').textContent,'—');assert.doesNotMatch(h.get('#balance-status').textContent,/Last updated/);
 h.requests[1].resolve(good(account,'99'));await new Promise(resolve=>setImmediate(resolve));assert.equal(h.get('#balance-value').textContent,'—');h.requests[2].resolve(good(other,'7'));await new Promise(resolve=>setImmediate(resolve));assert.equal(h.get('#balance-value').textContent,'7');
});
test("empty account event cancels previous request and removes old amounts",async()=>{const h=harness(),pending=h.context.refreshAssets();h.context.renderAccount({ok:true,value:{initialized:false,passwordConfigured:false}});h.requests[0].resolve(good());await pending;assert.equal(h.get("#balance-value").textContent,"—");assert.equal(h.get("#balance-status").textContent,"");});
test("coalesced refresh recovers from an earlier failure and shows the fresh balance",async()=>{const h=harness(),old=h.context.refreshAssets(),latest=h.context.refreshAssets();assert.equal(h.requests.length,1);h.requests[0].reject(Error("old outage"));await Promise.all([old,latest]);assert.equal(h.requests.length,2);h.requests[1].resolve(good(account,"70"));await new Promise(resolve=>setImmediate(resolve));assert.equal(h.get("#balance-value").textContent,"70");assert.match(h.get("#balance-status").textContent,/Legacy whole-YNXT/);});
test("account changes during request suppress both returned and thrown errors",async()=>{for(const thrown of [false,true]){const h=harness(),pending=h.context.refreshAssets();h.context.activeAccount=other;const status=h.get("#balance-status").textContent;if(thrown)h.requests[0].reject(Error("offline"));else h.requests[0].resolve({ok:false,error:{message:"wrong account"}});await pending;assert.equal(h.get("#balance-status").textContent,status);}});
test("mismatched account success is never published",async()=>{const h=harness(),pending=h.context.refreshAssets();h.requests[0].resolve(good(other));await pending;assert.equal(h.get("#balance-value").textContent,"—");});
test("returning to the same account cannot revive its previous request",async()=>{
  const h=harness(),old=h.context.refreshAssets();h.context.renderAccount({ok:true,value:{initialized:false}});
  h.context.renderAccount({ok:true,value:{initialized:true,account,ynxAccount:"qa-public-account"}});
  assert.equal(h.requests.length,1);h.requests[0].resolve(good(account,"10"));await old;assert.equal(h.get("#balance-value").textContent,"—");
  assert.equal(h.requests.length,2);h.requests[1].resolve(good(account,"90"));await new Promise(resolve=>setImmediate(resolve));assert.equal(h.get("#balance-value").textContent,"90");
});
test("current request failures remain visible and a new refresh recovers",async()=>{
  for(const thrown of [false,true]){const h=harness(),pending=h.context.refreshAssets();if(thrown)h.requests[0].reject(Error("offline"));else h.requests[0].resolve({ok:false,error:{message:"Network unavailable"}});
    await pending;assert.match(h.get("#balance-status").textContent,/Balance unavailable/);
    const retry=h.context.refreshAssets();h.requests[1].resolve(good());await retry;assert.equal(h.get("#balance-value").textContent,"25");}
});
for(const delta of [{account:other},{formatted:"not a balance"},{formatted:"-1"},{formatted:"1e9"},{formatted:"1.1234567890123456789"},{formatted:"9".repeat(81)},{formatted:null},{checkedAt:"invalid time"},{checkedAt:null},{transferEnabled:"false"},{unit:"unknown"},{unit:null},{unit:undefined},{unit:"whole-YNXT",formatted:"2.5"},{unit:"whole-YNXT",transferEnabled:true}])test(`invalid current balance projection ends loading without publishing amounts: ${JSON.stringify(delta)}`,async()=>{
  const h=harness(),pending=h.context.refreshAssets();h.requests[0].resolve({ok:true,value:{...good().value,...delta}});await pending;
  assert.equal(h.get("#balance-value").textContent,"—");assert.equal(h.get("#asset-balance").textContent,"—");assert.match(h.get("#balance-status").textContent,/Balance unavailable/);
  const retry=h.context.refreshAssets();h.requests[1].resolve(good());await retry;assert.equal(h.get("#balance-value").textContent,"25");
});
test("actual balance states localize across all twelve languages without translating displayed amounts",async()=>{
  const h=harness(),doc={documentElement:{},querySelector:()=>null,querySelectorAll:()=>[]},status=h.get("#balance-status");
  status.ownerDocument=doc;h.context.setWalletCopy=setWalletCopy;const locale=initWalletLocale({document:doc});
  const pending=h.context.refreshAssets();
  for(const language of WALLET_LOCALES){locale.select(language);assert.equal(status.textContent,BALANCE_COPY[language]["Checking YNX Testnet…"])}
  locale.select("en");h.requests[0].resolve({ok:true,value:{...good().value,formatted:"bad"}});await pending;
  for(const language of WALLET_LOCALES){locale.select(language);assert.equal(status.textContent,BALANCE_COPY[language]["Balance unavailable. Try refreshing."])}
  const retry=h.context.refreshAssets();h.requests[1].resolve(good(account,"25.5"));await retry;
  for(const language of WALLET_LOCALES){locale.select(language);assert.equal(status.textContent,BALANCE_COPY[language]["YNX Testnet · Updated {time}. Ethereum transfers are currently unavailable."].replace("{time}",new Date("2026-10-03T00:00:00Z").toLocaleTimeString()));assert.equal(h.get("#balance-value").textContent,"25.5")}
  const enabled=h.context.refreshAssets(),checkedAt="2026-10-03T00:00:00.000Z";h.requests[2].resolve({ok:true,value:{...good(account,"0.000000000000000001").value,checkedAt,transferEnabled:true}});await enabled;
  for(const language of WALLET_LOCALES){locale.select(language);assert.equal(status.textContent,BALANCE_COPY[language]["YNX Testnet · Updated {time}"].replace("{time}",new Date(checkedAt).toLocaleTimeString()));assert.equal(h.get("#balance-value").textContent,"0.000000000000000001")}
  for(const language of WALLET_LOCALES)for(const [key,value]of Object.entries(BALANCE_COPY[language]))assert.deepEqual(value.match(/\{\w+\}/g)??[],key.match(/\{\w+\}/g)??[]);
});
test('actual wei balance with unavailable transfer capability is not labelled legacy whole units',async()=>{
 const {NativeWalletService}=await import('../src/native-wallet-service.mjs'),{parseFeeModel}=await import('../src/rpc-capabilities.mjs');
 const capabilities=parseFeeModel({version:'ynx-ethereum-native-v1',enabled:true,chainId:'0x1917',transactionType:'0x0',feeYNXT:'1',feeWei:'0xde0b6b3a7640000',gas:'0x61a8',gasPrice:'0x246139ca8000',decimals:18,amountQuantumWei:'0xde0b6b3a7640000',scope:'whole-YNXT plain native transfers',fullEVM:false,eip1559:false});
 const service=new NativeWalletService({vault:{status:async()=>({initialized:true,account})},network:{balanceSnapshot:async()=>({raw:'0x161e30a6fc0c80000',unit:capabilities.unit,formatted:'25.5',capabilities})}});
 const value=await service.balance();assert.equal(value.unit,'wei');assert.equal(value.transferEnabled,false);
 const h=harness(),pending=h.context.refreshAssets();h.requests[0].resolve({ok:true,value});await pending;
 assert.equal(h.get('#balance-value').textContent,'25.5');assert.doesNotMatch(h.get('#balance-status').textContent,/Legacy whole/);assert.match(h.get('#balance-status').textContent,/Ethereum transfers.*unavailable/);
});
test('actual legacy whole-unit balance remains explicitly marked without guessing wei',async()=>{
 const {NativeWalletService}=await import('../src/native-wallet-service.mjs'),{parseFeeModel}=await import('../src/rpc-capabilities.mjs');
 const capabilities=parseFeeModel({version:'ynx-ethereum-native-v1',enabled:false,chainId:'0x1917',transactionType:'0x0',feeYNXT:'1',feeWei:'0xde0b6b3a7640000',gas:'0x61a8',gasPrice:'0x246139ca8000',decimals:18,amountQuantumWei:'0xde0b6b3a7640000',scope:'whole-YNXT plain native transfers',fullEVM:false,eip1559:false});
 const service=new NativeWalletService({vault:{status:async()=>({initialized:true,account})},network:{balanceSnapshot:async()=>({raw:'0x19',unit:capabilities.unit,formatted:'25',capabilities})}});
 const value=await service.balance();assert.equal(value.unit,'whole-YNXT');assert.equal(value.transferEnabled,false);const h=harness(),pending=h.context.refreshAssets();h.requests[0].resolve({ok:true,value});await pending;assert.equal(h.get('#balance-value').textContent,'25');assert.match(h.get('#balance-status').textContent,/Legacy whole/);
});
