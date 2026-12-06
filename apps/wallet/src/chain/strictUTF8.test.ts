import assert from "node:assert/strict";
import test from "node:test";
import {StrictUTF8Decoder} from "./strictUTF8";

function decode(bytes:Uint8Array,oneByteAtATime:boolean,max=131072):string {
  const decoder=new StrictUTF8Decoder(max,()=>{throw Error("invalid")},()=>{throw Error("too large")});
  if(oneByteAtATime)for(const byte of bytes)decoder.append(Uint8Array.of(byte));
  else decoder.append(bytes);
  return decoder.finish();
}
test("incremental decoding matches the platform strict UTF-8 decoder",()=>{
  const samples:Uint8Array[]=[new Uint8Array(),Uint8Array.of(0xef,0xbb,0xbf),Uint8Array.of(0xef,0xbb,0xbf,0xef,0xbb,0xbf)];
  for(let byte=0;byte<256;byte++)samples.push(Uint8Array.of(byte));
  for(const point of [0,0x7f,0x80,0x7ff,0x800,0xd7ff,0xe000,0xffff,0x10000,0x10ffff])samples.push(new TextEncoder().encode(String.fromCodePoint(point)));
  // Repeatable bytes include incomplete sequences, illegal continuation bytes,
  // overlong encodings and valid text without relying on generated user data.
  let random=0x718293ab;
  for(let i=0;i<6000;i++){
    random=(Math.imul(random,1664525)+1013904223)>>>0;
    const bytes=new Uint8Array(random%12);
    for(let j=0;j<bytes.length;j++){random=(Math.imul(random,1664525)+1013904223)>>>0;bytes[j]=random>>>24}
    samples.push(bytes);
  }
  const reference=new TextDecoder("utf-8",{fatal:true});
  for(const bytes of samples){
    let expected:string|undefined;
    try{expected=reference.decode(bytes)}catch{}
    for(const split of [false,true]){
      if(expected===undefined)assert.throws(()=>decode(bytes,split),/invalid/);
      else assert.equal(decode(bytes,split),expected);
    }
  }
});
test("decoded text limit counts UTF-16 units and excludes only an initial BOM",()=>{
  const encoder=new TextEncoder();
  for(const split of [false,true]){
    assert.equal(decode(encoder.encode("\ufeffa🧾"),split,3),"a🧾");
    assert.throws(()=>decode(encoder.encode("\ufeffa🧾"),split,2),/too large/);
    assert.equal(decode(encoder.encode("\ufeff\ufeff"),split,1),"\ufeff");
    assert.throws(()=>decode(encoder.encode("\ufeff\ufeff"),split,0),/too large/);
  }
});
test("exact message mode retains the initial BOM and counts it toward the limit",()=>{
  const decoder=new StrictUTF8Decoder(2,()=>{throw Error("invalid")},()=>{throw Error("too large")},true);
  decoder.append(new TextEncoder().encode("\ufeffa"));assert.equal(decoder.finish(),"\ufeffa");
  const limited=new StrictUTF8Decoder(1,()=>{throw Error("invalid")},()=>{throw Error("too large")},true);
  assert.throws(()=>limited.append(new TextEncoder().encode("\ufeffa")),/too large/);
});
