import assert from "node:assert/strict";
import test from "node:test";
import {evmAddressFromYNX} from "@ynx-chain/wallet-auth";
import {createMobileMnemonic,importMobileMnemonic,mobileMnemonicFromEntropy,MNEMONIC_ACCOUNT_PATH} from "./mnemonicAccount";

test("public BIP39 fixture matches the desktop derivation and native identity",()=>{
  const value=mobileMnemonicFromEntropy("00".repeat(16));
  assert.equal(value.path,MNEMONIC_ACCOUNT_PATH);assert.equal(value.wordCount,12);
  assert.equal(evmAddressFromYNX(value.account),"0x9858effd232b4033e47d90003d41ec34ecaeda94");
  assert.deepEqual(importMobileMnemonic({phrase:"  "+value.phrase.replaceAll(" ","\n")+"  "}),value);
});
test("all standard English phrase lengths restore the same public identity",()=>{
  for(const length of [16,20,24,28,32]){
    const original=mobileMnemonicFromEntropy("00".repeat(length));
    const restored=importMobileMnemonic({phrase:original.phrase});
    assert.equal(restored.account,original.account);assert.equal(restored.accountPublicKey,original.accountPublicKey);
  }
});
test("invalid phrases and unsupported passphrases never become recovery material",()=>{
  const phrase=mobileMnemonicFromEntropy("00".repeat(16)).phrase;
  for(const value of [null,"secret",phrase.replace(/about$/,"abandon"),"x".repeat(513),"\ud800"]){
    assert.throws(()=>importMobileMnemonic({phrase:value as string}),error=>error instanceof Error&&!error.message.includes(String(value)));
  }
  assert.throws(()=>importMobileMnemonic({phrase,passphrase:"extra"}),/passphrase/i);
});
test("generation accepts only the supplied byte count and wipes the supplied buffer",async()=>{
  for(const count of [12,24] as const){
    let supplied:Uint8Array|undefined;
    const result=await createMobileMnemonic(count,async length=>{supplied=new Uint8Array(length).fill(1);return supplied});
    assert.equal(result.wordCount,count);assert.ok(supplied?.every(byte=>byte===0));
  }
  const short=new Uint8Array(15).fill(3);
  await assert.rejects(()=>createMobileMnemonic(12,async()=>short));assert.ok(short.every(byte=>byte===0));
});
test("cancellation after entropy retrieval clears bytes and does not return material",async()=>{
  let current=true;const bytes=new Uint8Array(16).fill(7);
  await assert.rejects(()=>createMobileMnemonic(12,async()=>{current=false;return bytes},()=>{if(!current)throw Error("cancelled")}),/cancelled/);
  assert.ok(bytes.every(byte=>byte===0));
});
test("cancelled derivation clears entropy and unsupported word counts never call randomness",async()=>{
  let guards=0,calls=0;const bytes=new Uint8Array(16).fill(8);
  await assert.rejects(()=>createMobileMnemonic(12,async()=>{calls++;return bytes},()=>{if(++guards===4)throw Error("cancelled")}),/cancelled/);
  assert.equal(calls,1);assert.ok(bytes.every(byte=>byte===0));
  await assert.rejects(()=>createMobileMnemonic(15 as 12,async()=>{calls++;return new Uint8Array(20)}),/BIP39/);
  assert.equal(calls,1);
});
