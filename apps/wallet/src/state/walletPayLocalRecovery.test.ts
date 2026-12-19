import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createSignedNativeTransfer,walletIdentity,ynxAddressFromEVM} from "@ynx-chain/wallet-auth";
import {NativeTransferOutbox} from "../chain/nativeTransferOutbox";
import {WalletPayInvoiceClient,parseWalletPayInvoice} from "../chain/walletPayInvoice";
import {NATIVE_DURABILITY_MODEL,createNativeDurabilityEvidence} from "../chain/nativeDurability";
import type {SecureStorageAdapter} from "../storage/walletRepository";
import {WalletPayFlow} from "./walletPayFlow";
import {readWalletPayLocalRecords} from "./walletPayLocalRecovery";
import {walletPayLocalRecoveryCopy} from "./walletPayLocalRecoveryCopy";
import {SUPPORTED_LOCALES,type WalletLocale} from "../i18n/i18n";

// Isolated public protocol fixture only. No OS holder, live authority, RPC,
// credential or real payment is constructed or used by this read-only test.
const account=walletIdentity("01".repeat(32)).account;
const other=walletIdentity("03".repeat(32)).account;
const invoice=parseWalletPayInvoice({id:"invoice-001",intentId:"intent-001",merchant:"Isolated receipt fixture",
  payoutAddress:ynxAddressFromEVM("0x"+"2".repeat(40)),amount:25,currency:"YNXT",status:"issued",
  createdAt:"2026-10-02T12:00:00Z",dueAt:"2026-10-03T12:00:00Z"},"invoice-001");
const signed=createSignedNativeTransfer({accountSecret:"01".repeat(32),to:invoice.payoutAddress,amount:25,nonce:2});
class Memory implements SecureStorageAdapter{
  values=new Map<string,string>();writes=0;reads:string[]=[];
  async getItem(key:string){this.reads.push(key);return this.values.get(key)??null}
  async setItem(key:string,value:string){this.writes++;this.values.set(key,value)}
  async deleteItem(key:string){this.writes++;this.values.delete(key)}
}
function savedReceipt(){
  const origin="https://rpc-testnet.ynxweb4.com",blockHash="0x"+"a".repeat(64);
  const receipt={transactionHash:signed.hash,from:signed.transaction.from,to:signed.transaction.to,status:"0x1",contractAddress:null,
    transactionIndex:"0x0",blockNumber:"0x2",blockHash,
    ynxNativeTransaction:{type:"transfer",amountYNXT:"25",feeYNXT:"1",nonce:"0x2"},
    ynxDurability:{version:NATIVE_DURABILITY_MODEL.version,scope:"local-snapshot",status:"durable",transactionHash:signed.hash,
      blockNumber:"0x2",blockHash,checkpointBlockNumber:"0x2",checkpointBlockHash:blockHash,snapshotIntegrity:"0x"+"b".repeat(64)}};
  const durabilityEvidence=createNativeDurabilityEvidence(origin,NATIVE_DURABILITY_MODEL,receipt,signed.transaction,signed.hash);
  const settlement={id:"settlement-001",intentId:invoice.intentId,invoiceId:invoice.id,merchant:invoice.merchant,payoutAddress:invoice.payoutAddress,
    payer:account,amount:25,currency:"YNXT",transactionHash:signed.hash,blockNumber:3,status:"paid",auditHash:"c".repeat(64),createdAt:"2026-10-02T13:01:00Z"};
  return {binding:{version:1,account,invoice,origin,hash:signed.hash,phase:"settled",settlement,
    idempotencyKey:"wallet-pay-"+createHash("sha256").update(JSON.stringify([account,invoice.id,signed.hash])).digest("hex")},
    transfer:{version:1,account,origin,...signed,phase:"done",attempts:1,createdAt:"2026-10-02T13:00:00.000Z",updatedAt:"2026-10-02T13:00:00.000Z",replayed:null,durabilityEvidence}};
}
function fixture(){
  const storage=new Memory(),receipt=savedReceipt();
  storage.values.set("ynx.wallet.pay-history-head.v1."+account,signed.hash);
  storage.values.set("ynx.wallet.pay-history-node.v1."+account+"."+signed.hash,JSON.stringify({version:1,account,hash:signed.hash,previous:null}));
  storage.values.set("ynx.wallet.pay-receipt.v1."+account+"."+signed.hash,JSON.stringify(receipt));
  let network=0;
  const pay=new WalletPayInvoiceClient("https://api.ynxweb4.com",async()=>{network++;throw Error("network forbidden")});
  const flow=new WalletPayFlow(storage,new NativeTransferOutbox(storage),pay);
  return {storage,flow,receipt,network:()=>network};
}
test("cold real flow still verifies old receipts when the retained binding is torn; no write or network",async()=>{
  const f=fixture();f.storage.values.set("ynx.wallet.pay-binding.v1."+account,"{interrupted original");
  const before=new Map(f.storage.values);
  const result=await readWalletPayLocalRecords(f.flow,account,()=>{});
  assert.equal(result.complete,false);assert.equal(result.recovery.status,"unavailable");
  assert.equal(result.history.status,"verified");
  if(result.history.status==="verified")assert.equal(result.history.value.receipts[0]?.binding.hash,signed.hash);
  assert.deepEqual(f.storage.values,before);assert.equal(f.storage.writes,0);assert.equal(f.network(),0);
  const separate=await readWalletPayLocalRecords(f.flow,other,()=>{});
  assert.equal(separate.history.status,"verified");if(separate.history.status==="verified")assert.deepEqual(separate.history.value.receipts,[]);
});
test("a broken history cannot erase or finish a verified retained same original",async()=>{
  const f=fixture();f.storage.values.set("ynx.wallet.pay-binding.v1."+account,JSON.stringify(f.receipt.binding));
  f.storage.values.set("ynx.wallet.pay-history-head.v1."+account,"invalid");
  const before=new Map(f.storage.values),result=await readWalletPayLocalRecords(f.flow,account,()=>{});
  assert.equal(result.recovery.status,"verified");if(result.recovery.status==="verified")assert.equal(result.recovery.value?.hash,signed.hash);
  assert.equal(result.history.status,"unavailable");assert.equal(result.complete,false);
  assert.deepEqual(f.storage.values,before);assert.equal(f.storage.writes,0);assert.equal(f.network(),0);
});
test("each leg keeps the same guard and cancellation never advances to the next read",async()=>{
  for(const failAt of ["recovery","history"]){
    let current=true,calls=0;const guard=()=>{if(!current)throw Error("owner retired")};
    const flow={recovery:async(_a:string,g:()=>void)=>{assert.equal(g,guard);calls++;if(failAt==="recovery")current=false;return null},
      history:async(_a:string,g:()=>void)=>{assert.equal(g,guard);calls++;current=false;return {receipts:[],nextCursor:null}}};
    await assert.rejects(readWalletPayLocalRecords(flow,account,guard),/owner retired/);
    assert.equal(calls,failAt==="recovery"?1:2);
  }
});
test("a duplicate page is unavailable without mutating already verified receipts",async()=>{
  const f=fixture(),first=await f.flow.history(account,()=>{});
  const result=await readWalletPayLocalRecords(f.flow,account,()=>{},signed.hash,first.receipts);
  assert.equal(result.history.status,"unavailable");assert.equal(result.complete,false);assert.equal(first.receipts.length,1);
  assert.equal(f.storage.writes,0);
});

test("partial-read explanation is bounded and translated for every supported locale without an English fallback",()=>{
  const english=walletPayLocalRecoveryCopy("en"),seen=new Set<string>();
  for(const locale of SUPPORTED_LOCALES){
    const text=walletPayLocalRecoveryCopy(locale);assert.ok(text.length>0&&text.length<=700);
    if(locale!=="en")assert.notEqual(text,english);seen.add(text);
  }
  assert.equal(seen.size,SUPPORTED_LOCALES.length);
  assert.throws(()=>walletPayLocalRecoveryCopy("invalid" as WalletLocale),/PAY_RECOVERY_COPY_UNAVAILABLE/);
});
