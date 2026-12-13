import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createSignedNativeTransfer,walletIdentity,ynxAddressFromEVM} from "@ynx-chain/wallet-auth";
import type {SecureStorageAdapter} from "../storage/walletRepository";
import {NativeTransferOutbox,NATIVE_OUTBOX_PREFIX} from "../chain/nativeTransferOutbox";
import {NativeChainClient} from "../chain/nativeTransfer";
import {NATIVE_DURABILITY_MODEL,createNativeDurabilityEvidence} from "../chain/nativeDurability";
import {WalletPayInvoiceClient,parseWalletPayInvoice} from "../chain/walletPayInvoice";
import {WalletPayFlow} from "./walletPayFlow";
import {buildWalletPayReview} from "./walletPayReview";

const seed="01".repeat(32),account=walletIdentity(seed).account,to=ynxAddressFromEVM("0x"+"2".repeat(40));
const invoice=parseWalletPayInvoice({id:"invoice-001",intentId:"intent-001",merchant:"Original merchant",payoutAddress:to,amount:25,currency:"YNXT",status:"issued",createdAt:"2026-10-02T12:00:00Z",dueAt:"2026-10-03T12:00:00Z"},"invoice-001");
const signed=createSignedNativeTransfer({accountSecret:seed,to,amount:25,nonce:2});
const guard=()=>{},at=()=>Date.parse("2026-10-02T13:00:00Z");
class Memory implements SecureStorageAdapter {
  values=new Map<string,string>();
  async getItem(key:string){return this.values.get(key)??null}
  async setItem(key:string,value:string){this.values.set(key,value)}
  async deleteItem(key:string){this.values.delete(key)}
}
function setup(storage=new Memory(),fresh=invoice){
  let broadcasts=0;
  const chain=new NativeChainClient("https://rpc-testnet.ynxweb4.com",async(url,options)=>{
    if(url.endsWith("/evm")){const {id,method}=JSON.parse(String(options?.body));return new Response(JSON.stringify({jsonrpc:"2.0",id,result:method==="eth_chainId"?"0x1917":NATIVE_DURABILITY_MODEL}))}
    broadcasts++;throw new Error("lost acknowledgement");
  });
  const outbox=new NativeTransferOutbox(storage),pay=new WalletPayInvoiceClient("https://api.ynxweb4.com",async()=>new Response(JSON.stringify(fresh)));
  return {storage,chain,outbox,pay,flow:new WalletPayFlow(storage,outbox,pay,at),broadcasts:()=>broadcasts};
}
test("Pay prepares under the original native outbox; lost ACK preserves exact invoice/hash across restart",async()=>{
  const f=setup();let signs=0;
  const result=await f.flow.payReviewed(invoice,account,f.chain,guard,async()=>{signs++;return signed});
  assert.equal(result.phase,"unknown");assert.equal(result.hash,signed.hash);assert.equal(f.broadcasts(),1);
  const restarted=new WalletPayFlow(f.storage,new NativeTransferOutbox(f.storage),f.pay,at),binding=await restarted.read(account);
  assert.equal(binding?.hash,signed.hash);assert.equal(binding?.invoice.id,invoice.id);
  await assert.rejects(()=>restarted.payReviewed(invoice,account,f.chain,guard,async()=>{signs++;return signed}),/PAY_ORIGINAL_PAYMENT_REQUIRES_REVIEW/);
  assert.equal(signs,1);assert.equal(f.broadcasts(),1);
  let settlements=0;await assert.rejects(()=>restarted.settleOriginal(account,guard,async()=>{settlements++;return {status:"paid"}}),/PAY_TRANSFER_NOT_DURABLE/);assert.equal(settlements,0);
});
test("changed invoice and misbound signing output never send a transfer",async()=>{
  const changed=setup(new Memory(),parseWalletPayInvoice({...invoice,amount:26},invoice.id));let signs=0;
  await assert.rejects(()=>changed.flow.payReviewed(invoice,account,changed.chain,guard,async()=>{signs++;return signed}),/PAY_INVOICE_CHANGED_REVIEW_AGAIN/);
  assert.equal(signs,0);assert.equal(changed.broadcasts(),0);
  const f=setup(),wrong=createSignedNativeTransfer({accountSecret:seed,to,amount:26,nonce:2});
  await assert.rejects(()=>f.flow.payReviewed(invoice,account,f.chain,guard,async()=>wrong),/PAY_SIGNED_TRANSFER_REVIEW_MISMATCH/);
  assert.equal(f.broadcasts(),0);assert.equal(await f.flow.read(account),null);
});
test("lock while authorizing/signing prevents journal publication and dispatch",async()=>{
  const f=setup();let current=true;
  await assert.rejects(()=>f.flow.payReviewed(invoice,account,f.chain,()=>{if(!current)throw new Error("locked")},async()=>{current=false;return signed}),/locked/);
  assert.equal(f.broadcasts(),0);assert.equal(await f.flow.read(account),null);
});
test("Pay binding storage readback failure prevents broadcast and cannot erase native history",async()=>{
  const storage=new Memory(),set=storage.setItem.bind(storage);
  storage.setItem=async(key,value)=>{if(key.startsWith("ynx.wallet.pay-binding"))return;await set(key,value)};
  const f=setup(storage);
  await assert.rejects(()=>f.flow.payReviewed(invoice,account,f.chain,guard,async()=>signed),/PAY_BINDING_STORAGE_UNAVAILABLE/);
  assert.equal(f.broadcasts(),0);
  assert.equal(await f.flow.read(account),null);
  const reopened=new NativeTransferOutbox(storage);
  const kept=await reopened.readOriginal(account,signed.hash);
  assert.equal(kept?.hash,signed.hash);
  assert.equal(kept?.attempts,0);
  assert.equal((await reopened.preparationReview(account,signed.hash,guard)).bindingFailed,true);
  let signs=0;
  await assert.rejects(()=>reopened.sendNew(account,f.chain,guard,async()=>{signs++;return signed}));
  assert.equal(signs,0);assert.equal(f.broadcasts(),0);
});
async function durableFixture(f:ReturnType<typeof setup>,reviewed=invoice,prepared=signed){
  const invoice=reviewed,signed=prepared;
  await f.flow.payReviewed(invoice,account,f.chain,guard,async()=>signed);
  const original=(await f.outbox.read(account))!,blockHash="0x"+"a".repeat(64);
  // Local protocol fixture passed through the production proof validator;
  // not a live-chain receipt or a mocked 'accepted' flag without evidence.
  const receipt={transactionHash:signed.hash,from:signed.transaction.from,to:signed.transaction.to,status:"0x1",contractAddress:null,
    transactionIndex:"0x0",blockNumber:"0x2",blockHash,
    ynxNativeTransaction:{type:"transfer",amountYNXT:String(invoice.amount),feeYNXT:"1",nonce:"0x"+Number(signed.transaction.nonce).toString(16)},
    ynxDurability:{version:NATIVE_DURABILITY_MODEL.version,scope:"local-snapshot",status:"durable",transactionHash:signed.hash,
      blockNumber:"0x2",blockHash,checkpointBlockNumber:"0x2",checkpointBlockHash:blockHash,snapshotIntegrity:"0x"+"b".repeat(64)}};
  const evidence=createNativeDurabilityEvidence(f.chain.origin,NATIVE_DURABILITY_MODEL,receipt,signed.transaction,signed.hash);
  await f.storage.setItem(NATIVE_OUTBOX_PREFIX+account,JSON.stringify({...original,phase:"accepted",durabilityEvidence:evidence}));
}
const settlement={id:"settlement-001",intentId:invoice.intentId,invoiceId:invoice.id,merchant:invoice.merchant,payoutAddress:invoice.payoutAddress,
  payer:account,amount:25,currency:"YNXT",transactionHash:signed.hash,blockNumber:3,status:"paid",auditHash:"c".repeat(64),createdAt:"2026-10-02T13:01:00Z"};
test("normal recovery reads retained truth across restart without signing or settling",async()=>{
  const f=setup();assert.equal(await f.flow.recovery(account,guard),null);
  await f.flow.payReviewed(invoice,account,f.chain,guard,async()=>signed);
  const restarted=new WalletPayFlow(f.storage,new NativeTransferOutbox(f.storage),f.pay,at);
  const before=new Map(f.storage.values);
  const unknown=await restarted.recovery(account,guard);
  assert.equal(unknown?.hash,signed.hash);assert.equal(unknown?.state,"transfer_unconfirmed");
  assert.deepEqual(unknown?.actions,["check"]);assert.deepEqual(f.storage.values,before);
  assert.equal(await restarted.recovery(walletIdentity("03".repeat(32)).account,guard),null);
  const original=(await f.outbox.read(account))!;
  await f.storage.deleteItem(NATIVE_OUTBOX_PREFIX+account);
  assert.equal((await restarted.recovery(account,guard))?.state,"original_unavailable");
  assert.deepEqual((await restarted.recovery(account,guard))?.actions,[]);
  await assert.rejects(()=>f.outbox.read(account),{code:"NATIVE_SIGNING_RESULT_UNKNOWN"});
  assert.equal((await restarted.recovery(account,guard))?.hash,signed.hash);
  await f.storage.setItem(NATIVE_OUTBOX_PREFIX+account,JSON.stringify(original));
  assert.equal(f.broadcasts(),1);
});
test("a retained zero-recipient original remains readable after restart without reopening payment",async()=>{
  const zero=ynxAddressFromEVM("0x"+"0".repeat(40));
  const originalInvoice=parseWalletPayInvoice({...invoice,payoutAddress:zero},invoice.id);
  const original=createSignedNativeTransfer({accountSecret:seed,to:zero,amount:25,nonce:2});
  const storage=new Memory(),origin="https://rpc-testnet.ynxweb4.com",createdAt="2026-10-02T13:00:00.000Z";
  const idempotencyKey="wallet-pay-"+createHash("sha256").update(JSON.stringify([account,originalInvoice.id,original.hash])).digest("hex");
  await storage.setItem("ynx.wallet.pay-binding.v1."+account,JSON.stringify({version:1,account,invoice:originalInvoice,origin,hash:original.hash,phase:"prepared",idempotencyKey,settlement:null}));
  await storage.setItem(NATIVE_OUTBOX_PREFIX+account,JSON.stringify({version:1,account,origin,...original,phase:"unknown",attempts:1,createdAt,updatedAt:createdAt,replayed:null,durabilityEvidence:null}));
  const before=new Map(storage.values),f=setup(storage,originalInvoice);
  const view=await f.flow.recovery(account,guard);
  assert.equal(view?.hash,original.hash);assert.equal(view?.invoice.payoutAddress,zero);
  assert.equal(view?.state,"transfer_unconfirmed");assert.deepEqual(view?.actions,["check"]);
  assert.deepEqual(storage.values,before);assert.equal(f.broadcasts(),0);
  assert.deepEqual(buildWalletPayReview(account,originalInvoice,null,null,at()).actions,[]);
});
test("normal recovery exposes finish only after bound native and settlement proof",async()=>{
  const f=setup();await durableFixture(f);
  assert.equal((await f.flow.recovery(account,guard))?.state,"settlement_pending");
  assert.deepEqual((await f.flow.recovery(account,guard))?.actions,["settle"]);
  await f.flow.settleOriginal(account,guard,async()=>settlement);
  assert.deepEqual((await f.flow.recovery(account,guard))?.actions,["done"]);
  await assert.rejects(()=>f.flow.acknowledgeSettled(account,"0x"+"d".repeat(64),guard),/PAY_SETTLED_REVIEW_REQUIRED/);
  const before=new Map(f.storage.values),get=f.storage.getItem.bind(f.storage);let active=true;
  f.storage.getItem=async key=>{const value=await get(key);if(key.startsWith(NATIVE_OUTBOX_PREFIX))active=false;return value};
  await assert.rejects(()=>f.flow.recovery(account,()=>{if(!active)throw new Error("account changed")}),/account changed/);
  assert.deepEqual(f.storage.values,before);f.storage.getItem=get;
  await f.flow.acknowledgeSettled(account,signed.hash,guard);
  assert.equal(await f.flow.recovery(account,guard),null);
  assert.equal((await f.flow.history(account,guard)).receipts.length,1);
});
test("bound durable settlement is archived before permitting the next payment and survives restart",async()=>{
  const f=setup();await durableFixture(f);
  await f.flow.settleOriginal(account,guard,async()=>settlement);
  const receipt=await f.flow.acknowledgeSettled(account,signed.hash,guard);
  assert.equal(receipt.binding.settlement?.blockNumber,3,"settlement height need not equal payment height");
  assert.equal(await f.flow.read(account),null);assert.equal((await f.outbox.read(account))?.phase,"done");
  const restarted=new WalletPayFlow(f.storage,new NativeTransferOutbox(f.storage),f.pay,at);
  assert.equal((await restarted.receipt(account,signed.hash))?.binding.invoice.id,invoice.id);
  let signs=0;
  await assert.rejects(()=>restarted.payReviewed(invoice,account,f.chain,guard,async()=>{signs++;return signed}),/PAY_INVOICE_ALREADY_PAID/);
  assert.equal(signs,0);assert.equal(f.broadcasts(),1);
  const next=parseWalletPayInvoice({...invoice,id:"invoice-002",intentId:"intent-002"},"invoice-002");
  const nextPay=new WalletPayInvoiceClient("https://api.ynxweb4.com",async()=>new Response(JSON.stringify(next)));
  const nextFlow=new WalletPayFlow(f.storage,f.outbox,nextPay,at);
  await nextFlow.payReviewed(next,account,f.chain,guard,async()=>{signs++;return createSignedNativeTransfer({accountSecret:seed,to,amount:25,nonce:3})});
  assert.equal(signs,1);assert.equal(f.broadcasts(),2);
  assert.equal((await restarted.receipt(account,signed.hash))?.binding.settlement?.id,settlement.id);
});
test("lost settlement acknowledgement retains original idempotency key and cannot release payment",async()=>{
  const f=setup();await durableFixture(f);const keys:string[]=[];
  await assert.rejects(()=>f.flow.settleOriginal(account,guard,async b=>{keys.push(b.idempotencyKey);throw new Error("private transport response")}),/PAY_SETTLEMENT_RESULT_UNKNOWN/);
  assert.equal((await f.flow.read(account))?.phase,"settlement_unknown");
  await assert.rejects(()=>f.flow.acknowledgeSettled(account,signed.hash,guard),/PAY_SETTLED_REVIEW_REQUIRED/);
  await assert.rejects(f.flow.settleOriginal(account,guard,async b=>{keys.push(b.idempotencyKey);return settlement}),/PAY_SETTLEMENT_RESULT_UNKNOWN/);
  assert.equal(keys.length,1);assert.equal((await f.flow.read(account))?.idempotencyKey,keys[0]);assert.equal(f.broadcasts(),1);
});
test("legacy unknown settlement blocks resubmission after restart and retains the original",async()=>{
  const f=setup();await durableFixture(f);let submits=0;
  await assert.rejects(f.flow.settleOriginal(account,guard,async()=>{submits++;throw Error("controlled lost response")}),/PAY_SETTLEMENT_RESULT_UNKNOWN/);
  const before=JSON.stringify(await f.flow.read(account));
  const cold=new WalletPayFlow(f.storage,new NativeTransferOutbox(f.storage),new WalletPayInvoiceClient(),at);
  assert.deepEqual((await cold.recovery(account,guard))?.actions,[]);
  await assert.rejects(cold.settleOriginal(account,guard,async()=>{submits++;return settlement}),/PAY_SETTLEMENT_RESULT_UNKNOWN/);
  assert.equal(submits,1);assert.equal(JSON.stringify(await cold.read(account)),before);assert.equal(f.broadcasts(),1);
});
test("archive readback failure leaves bound settlement and native outbox unreleased",async()=>{
  const f=setup();await durableFixture(f);await f.flow.settleOriginal(account,guard,async()=>settlement);
  const set=f.storage.setItem.bind(f.storage);
  f.storage.setItem=async(k,v)=>{if(k.startsWith("ynx.wallet.pay-receipt"))return;await set(k,v)};
  await assert.rejects(()=>f.flow.acknowledgeSettled(account,signed.hash,guard),/PAY_RECEIPT_STORAGE_UNAVAILABLE/);
  assert.equal((await f.flow.read(account))?.phase,"settled");assert.equal((await f.outbox.read(account))?.phase,"accepted");
});
test("crash after native acknowledgement is recoverable without overwriting archived receipt",async()=>{
  const f=setup();await durableFixture(f);await f.flow.settleOriginal(account,guard,async()=>settlement);
  const remove=f.storage.deleteItem.bind(f.storage);
  f.storage.deleteItem=async()=>{throw new Error("crash")};
  await assert.rejects(()=>f.flow.acknowledgeSettled(account,signed.hash,guard),/PAY_BINDING_STORAGE_UNAVAILABLE/);
  assert.equal((await f.outbox.read(account))?.phase,"done");
  const key="ynx.wallet.pay-receipt.v1."+account+"."+signed.hash,before=await f.storage.getItem(key);
  f.storage.deleteItem=remove;
  await f.flow.acknowledgeSettled(account,signed.hash,guard);
  assert.equal(await f.storage.getItem(key),before);assert.equal(await f.flow.read(account),null);
  const tampered=JSON.parse(before!);tampered.transfer.durabilityEvidence.receipt.ynxNativeTransaction.amountYNXT="26";
  await f.storage.setItem(key,JSON.stringify(tampered));
  await assert.rejects(()=>f.flow.receipt(account,signed.hash),/PAY_RECEIPT_STORAGE_UNAVAILABLE/);
});
test("failure of the paid-invoice marker cannot release either original payment journal",async()=>{
  const f=setup();await durableFixture(f);await f.flow.settleOriginal(account,guard,async()=>settlement);
  const set=f.storage.setItem.bind(f.storage);
  f.storage.setItem=async(k,v)=>{if(k.startsWith("ynx.wallet.pay-invoice-paid"))return;await set(k,v)};
  await assert.rejects(()=>f.flow.acknowledgeSettled(account,signed.hash,guard),/PAY_RECEIPT_STORAGE_UNAVAILABLE/);
  assert.equal((await f.flow.read(account))?.phase,"settled");assert.equal((await f.outbox.read(account))?.phase,"accepted");
  f.storage.setItem=set;await f.flow.acknowledgeSettled(account,signed.hash,guard);
  assert.equal(await f.flow.read(account),null);
});
test("a second invoice cannot reuse a native hash archived for the first invoice",async()=>{
  const f=setup();await durableFixture(f);await f.flow.settleOriginal(account,guard,async()=>settlement);
  await f.flow.acknowledgeSettled(account,signed.hash,guard);
  const next=parseWalletPayInvoice({...invoice,id:"invoice-002",intentId:"intent-002"},"invoice-002");
  const pay=new WalletPayInvoiceClient("https://api.ynxweb4.com",async()=>new Response(JSON.stringify(next)));
  const flow=new WalletPayFlow(f.storage,f.outbox,pay,at);
  await assert.rejects(()=>flow.payReviewed(next,account,f.chain,guard,async()=>signed),/PAY_SIGNED_TRANSFER_ALREADY_USED/);
  assert.equal(await flow.read(account),null);assert.equal((await f.outbox.read(account))?.phase,"done");assert.equal(f.broadcasts(),1);
});
test("payment review actions follow retained original proof and settlement, never a paid flag",async()=>{
  const f=setup();
  assert.deepEqual(buildWalletPayReview(account,invoice,null,null,at()).actions,["pay"]);
  assert.deepEqual(buildWalletPayReview(account,{...invoice,status:"paid"},null,null,at()).actions,[]);
  await durableFixture(f);const binding=(await f.flow.read(account))!,transfer=(await f.outbox.read(account))!;
  const confirmed=buildWalletPayReview(account,invoice,binding,transfer,at());
  assert.equal(confirmed.state,"settlement_pending");assert.deepEqual(confirmed.actions,["settle"]);
  const fabricated=buildWalletPayReview(account,invoice,{...binding,phase:"settled",settlement:({...settlement} as any)}, {...transfer,durabilityEvidence:null},at());
  assert.equal(fabricated.state,"transfer_unconfirmed");assert.deepEqual(fabricated.actions,["check"]);
  const missing=buildWalletPayReview(account,invoice,binding,null,at());
  assert.equal(missing.state,"original_unavailable");assert.deepEqual(missing.actions,[]);
  assert.deepEqual(buildWalletPayReview(account,invoice,null,{...transfer,phase:"done",durabilityEvidence:null},at()).actions,[]);
  await f.flow.settleOriginal(account,guard,async()=>settlement);
  const paid=buildWalletPayReview(account,invoice,(await f.flow.read(account))!,transfer,at());
  assert.equal(paid.state,"settled");assert.deepEqual(paid.actions,["done"]);
  assert.throws(()=>buildWalletPayReview(to,invoice,binding,transfer,at()),/PAY_REVIEW_ACCOUNT_OR_INVOICE_MISMATCH/);
  assert.throws(()=>buildWalletPayReview(account,{...invoice,amount:26},binding,transfer,at()),/PAY_REVIEW_ACCOUNT_OR_INVOICE_MISMATCH/);
});
test("account-bound paged history is published before release and survives head write interruption",async()=>{
  const f=setup();await durableFixture(f);await f.flow.settleOriginal(account,guard,async()=>settlement);
  const set=f.storage.setItem.bind(f.storage);
  f.storage.setItem=async(k,v)=>{if(k.startsWith("ynx.wallet.pay-history-head"))return;await set(k,v)};
  await assert.rejects(()=>f.flow.acknowledgeSettled(account,signed.hash,guard),/PAY_RECEIPT_STORAGE_UNAVAILABLE/);
  assert.equal((await f.outbox.read(account))?.phase,"accepted");assert.equal((await f.flow.read(account))?.phase,"settled");
  f.storage.setItem=set;await f.flow.acknowledgeSettled(account,signed.hash,guard);
  const page=await f.flow.history(account,guard,null,1);
  assert.equal(page.receipts.length,1);assert.equal(page.receipts[0]?.binding.invoice.id,invoice.id);assert.equal(page.nextCursor,null);
  assert.deepEqual((await f.flow.history(to,guard)).receipts,[]);
  await assert.rejects(()=>f.flow.history(account,guard,null,51),/PAY_INVALID_HISTORY_PAGE/);
  let current=false;await assert.rejects(()=>f.flow.history(account,()=>{if(!current)throw new Error("cancelled")}),/cancelled/);
  const nodeKey="ynx.wallet.pay-history-node.v1."+account+"."+signed.hash;
  const node=JSON.parse((await f.storage.getItem(nodeKey))!);node.previous=signed.hash;await f.storage.setItem(nodeKey,JSON.stringify(node));
  await assert.rejects(()=>f.flow.history(account,guard),/PAY_RECEIPT_STORAGE_UNAVAILABLE/);
});

test("multiple completed invoices retain independent receipts across history pages and restart",async()=>{
  const storage=new Memory(),first=setup(storage);await durableFixture(first);
  await first.flow.settleOriginal(account,guard,async()=>settlement);await first.flow.acknowledgeSettled(account,signed.hash,guard);
  const next=parseWalletPayInvoice({...invoice,id:"invoice-002",intentId:"intent-002",amount:26},"invoice-002");
  const nextSigned=createSignedNativeTransfer({accountSecret:seed,to,amount:26,nonce:3}),second=setup(storage,next);
  await durableFixture(second,next,nextSigned);
  await second.flow.settleOriginal(account,guard,async()=>({...settlement,id:"settlement-002",invoiceId:next.id,intentId:next.intentId,amount:26,transactionHash:nextSigned.hash}));
  await second.flow.acknowledgeSettled(account,nextSigned.hash,guard);
  const restarted=new WalletPayFlow(storage,new NativeTransferOutbox(storage),second.pay,at);
  const page1=await restarted.history(account,guard,null,1);
  assert.equal(page1.receipts[0]?.binding.invoice.id,next.id);assert.equal(page1.nextCursor,signed.hash);
  const page2=await restarted.history(account,guard,page1.nextCursor,1);
  assert.equal(page2.receipts[0]?.binding.invoice.id,invoice.id);assert.equal(page2.nextCursor,null);
  assert.equal((await restarted.history(account,guard)).receipts.length,2);
  assert.equal((await restarted.receipt(account,signed.hash))?.transfer.hash,signed.hash);
  assert.equal((await restarted.receipt(account,nextSigned.hash))?.transfer.hash,nextSigned.hash);
  await assert.rejects(()=>restarted.payReviewed(next,account,second.chain,guard,async()=>nextSigned),/PAY_INVOICE_ALREADY_PAID/);
});

test("a reopened legacy history action cannot check a payment other than the original invoice and hash on screen",async()=>{
  const f=setup();await f.flow.payReviewed(invoice,account,f.chain,guard,async()=>signed);
  const review=(await f.flow.recovery(account,guard))!;
  const before=new Map(f.storage.values);let checks=0;
  f.chain.checkTransferDurability=async(_transaction,hash)=>{
    checks++;assert.equal(hash,signed.hash);return {status:"not_found",evidence:null};
  };
  for(const stale of [{...review,hash:"0x"+"0".repeat(64)},{...review,invoice:{...review.invoice,id:"invoice-002"}}]){
    await assert.rejects(f.flow.checkOriginal(account,f.chain,guard,stale),/REVIEW_MISMATCH/);
  }
  assert.equal(checks,0);assert.deepEqual(f.storage.values,before);
  assert.equal((await f.flow.checkOriginal(account,f.chain,guard,review)).hash,signed.hash);
  assert.equal(checks,1);assert.equal(f.broadcasts(),1);
});

test("cold lookup by invoice, link or hash reads both original receipt copies despite a damaged page index",async()=>{
  const f=setup();await durableFixture(f);
  await f.flow.settleOriginal(account,guard,async()=>settlement);
  await f.flow.acknowledgeSettled(account,signed.hash,guard);
  const cold=new WalletPayFlow(f.storage,new NativeTransferOutbox(f.storage),new WalletPayInvoiceClient(),at);
  await f.storage.setItem("ynx.wallet.pay-history-head.v1."+account,"unavailable");
  await assert.rejects(cold.history(account,guard),/PAY_RECEIPT_STORAGE_UNAVAILABLE/);
  const before=new Map(f.storage.values);
  for(const reference of [invoice.id,"ynxpay://invoice/"+invoice.id,signed.hash]){
    const receipt=await cold.findReceipt(account,reference,guard);
    assert.equal(receipt?.binding.hash,signed.hash);
    assert.equal(receipt?.binding.invoice.id,invoice.id);
    assert.equal(receipt?.binding.settlement?.id,settlement.id);
  }
  assert.equal(await cold.findReceipt(to,invoice.id,guard),null);
  assert.equal(await cold.findReceipt(account,"invoice-missing",guard),null);
  await assert.rejects(cold.findReceipt(account,"https://example.invalid/invoices/"+invoice.id,guard));
  assert.deepEqual(f.storage.values,before);
  assert.equal(f.broadcasts(),1);
  const key="ynx.wallet.pay-invoice-paid.v1."+account+"."+invoice.id;
  const raw=before.get(key)!;
  await f.storage.setItem(key,raw+" ");
  await assert.rejects(cold.findReceipt(account,signed.hash,guard),/PAY_RECEIPT_STORAGE_UNAVAILABLE/);
  await assert.rejects(cold.findReceipt(account,invoice.id,guard),/PAY_RECEIPT_STORAGE_UNAVAILABLE/);
  await f.storage.setItem(key,raw);
  await f.storage.setItem(key+"-other",raw);
  await assert.rejects(cold.findReceipt(account,invoice.id+"-other",guard),/PAY_RECEIPT_STORAGE_UNAVAILABLE/);
  await f.storage.setItem("ynx.wallet.pay-signed-invoice-paid.v2."+account+"."+invoice.id,"unknown");
  await assert.rejects(cold.findReceipt(account,signed.hash,guard),/PAY_RECEIPT_STORAGE_UNAVAILABLE/);
});
test("lost settlement acknowledgement stays unknown after cold recovery and cannot authorize another effect",async()=>{
  const f=setup();await durableFixture(f);
  await assert.rejects(f.flow.settleOriginal(account,guard,async()=>{throw Error()}),/PAY_SETTLEMENT_RESULT_UNKNOWN/);
  const before=new Map(f.storage.values);
  const cold=new WalletPayFlow(f.storage,new NativeTransferOutbox(f.storage),new WalletPayInvoiceClient(),at);
  const result=await cold.recovery(account,guard);
  assert.equal(result?.state,"settlement_unknown");assert.deepEqual(result?.actions,[]);
  assert.equal(result?.hash,signed.hash);assert.deepEqual(f.storage.values,before);
});
