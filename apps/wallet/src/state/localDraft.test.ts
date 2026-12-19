import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {ynxAddressFromEVM} from "@ynx-chain/wallet-auth";
import {createPaymentURI} from "../chain/paymentRequest";
import {draftCopy} from "../i18n/localDraftCopy";
import {SUPPORTED_LOCALES} from "../i18n/i18n";
import {LocalCodeSelection,reviewLocalDraft} from "./localDraft";
import {pickReceivingCode} from "../../modules/ynx-receive-png";

const address=(digit:string)=>ynxAddressFromEVM("0x"+digit.repeat(40));
const [sender,recipient]=[address("1"),address("2")] as const;
const uri=createPaymentURI(recipient);
test("offline review carries the original recipient and whole YNXT only, without a signing request",()=>{
  const expected={from:sender,to:recipient,amount:"5",fee:1,total:"6",chainId:"ynx_6423-1",asset:"YNXT",estimateOnly:true};
  for(const target of [recipient,uri]){
    const draft=reviewLocalDraft(sender,target,"5");
    assert.deepEqual(draft,expected);assert.ok(Object.isFrozen(draft));
  }
  assert.equal(reviewLocalDraft(sender,uri,"9007199254740990").total,"9007199254740991");
  for(const input of ["","5.0","0","01","-1","+1","1e3"," 1","4\n","0x30","9007199254740991","9007199254740992"])
    assert.throws(()=>reviewLocalDraft(sender,uri,input));
});
test("only the selected account's canonical peer QR is accepted; no invoice, callback, key, amount or other network",async()=>{
  const session=new LocalCodeSelection();
  for(const raw of [sender,createPaymentURI(sender),address("0"),uri+"#hello",uri+"&amount=1",uri+"&callback=http://localhost",uri.replace("6423","1"),uri.replace("YNXT","ETH"),recipient.toUpperCase(),"wc:abc","ynxpay://invoice/inv_test","0".repeat(64)]){
    await assert.rejects(session.select(sender,async()=>raw),/INVALID_QR_RECIPIENT/);
    assert.throws(()=>reviewLocalDraft(sender,raw,"1"));
  }
  await assert.rejects(session.select(sender,async()=>recipient),/INVALID_QR_RECIPIENT/);
  assert.equal(await session.select(sender,async()=>null),null);
  assert.deepEqual(await session.select(sender,async()=>uri),{account:sender,recipient});
  await assert.rejects(pickReceivingCode(),/RECEIVE_QR_UNAVAILABLE/);
});
test("a stale picker result or failure never replaces a new selection, including A→B→A",async()=>{
  for(const failed of [false,true]){
    const session=new LocalCodeSelection();
    let finish!:()=>void,other!:()=>void;
    const a=session.select(sender,()=>new Promise((resolve,reject)=>{finish=()=>failed?reject(Error("late")):resolve(uri)}));
    await assert.rejects(session.select(sender,async()=>uri));
    session.cancel();
    assert.deepEqual(await session.select(recipient,async()=>createPaymentURI(sender)),{account:recipient,recipient:sender});
    const current=session.select(sender,()=>new Promise(resolve=>{other=()=>resolve(uri)}));
    finish();assert.equal(await a,null);
    await assert.rejects(session.select(sender,async()=>uri));
    other();assert.deepEqual(await current,{account:sender,recipient});
  }
});
test("the picker only reads one bounded local PNG and the draft has no account custody or dispatch action",()=>{
  const native=readFileSync(new URL("../../modules/ynx-receive-png/android/src/main/java/com/ynxweb4/receivepng/PublicReceiptReader.kt",import.meta.url),"utf8");
  for(const required of ["ACTION_OPEN_DOCUMENT","EXTRA_LOCAL_ONLY","openInputStream","24..524288","64..2048","FORMAT_QR_CODE",".single()","reader.close()","rawBytes"])assert.ok(native.includes(required),required);
  assert.doesNotMatch(native,/openOutputStream|takePersistableUriPermission|Clipboard|HttpClient|SecureStore|Log\./);
  const app=readFileSync(new URL("../../App.tsx",import.meta.url),"utf8");
  const draft=app.slice(app.indexOf("function OfflineDraftModal("),app.indexOf("function NativeReceiveModal("));
  assert.ok(draft.includes("reviewLocalDraft("));assert.ok(draft.includes("if(!offlineQA)return null"));
  assert.doesNotMatch(draft,/chainClient|nativeOutbox|fetch\(|authorize|repository|signOnce|sendNew|broadcast|submitSignedOnce/);
  assert.match(draft,/edit\(\);setAmount/);assert.match(draft,/edit\(\);setRecipient/);
});
test("a selected QR can be taken once for this account and no stale handler can consume its replacement",async()=>{
  const owner=new LocalCodeSelection();
  const first=await owner.select(sender,async()=>uri);
  assert.ok(first);
  assert.equal(owner.take(recipient,first),null);
  assert.equal(owner.take(sender,{...first}),null);
  assert.equal(owner.take(sender,first),recipient);
  assert.equal(owner.take(sender,first),null);
  const withdrawn=await owner.select(sender,async()=>uri);
  assert.ok(withdrawn);
  owner.cancel();
  const replacement=await owner.select(sender,async()=>uri);
  assert.ok(replacement);
  assert.equal(owner.take(sender,withdrawn),null);
  assert.equal(owner.take(sender,replacement),recipient);
  const prior=await owner.select(sender,async()=>uri);
  assert.ok(prior);
  const reading=owner.select(sender,async()=>null);
  assert.equal(owner.take(sender,prior),null);
  await reading;
  assert.equal(owner.take(sender,prior),null);
});
test("offline notices and native unavailability have explicit translations",()=>{
  for(const locale of SUPPORTED_LOCALES)
    for(const key of ["draft","image","selected","qrRecipient","clearRecipient","help","amount","review","invalid","invalidQR","unavailable","missing","unverified"] as const)
      assert.ok(draftCopy(locale,key).trim());
});
