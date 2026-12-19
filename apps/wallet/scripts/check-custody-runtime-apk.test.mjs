import assert from "node:assert/strict";
import test from "node:test";
import {verifyApprovalAssets} from "./check-custody-runtime-apk.mjs";

test("only the selected public enrollment asset can ship and substitutions fail",()=>{
  const name="ynx-approval-issuer-p256.v2";
  const legacy="ynx-approval-challenge.v1";
  const entries=["assets/"+name];
  // Public RFC 6979 A.2.5 verification vector only. Never bundled.
  const key="3059301306072a8648ce3d020106082a8648ce3d03010703420004"+
    "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6"+
    "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299";
  const bytes=Buffer.from("YNX2-ISSUER 3 "+key+"\n");
  const empty=new Map();
  const assets=new Map([[name,bytes]]);
  const check=(items=entries,expected=assets,body=bytes,variant="release")=>
    verifyApprovalAssets(variant,items,expected,()=>body);
  assert.equal(check().minimum,3);
  assert.deepEqual(check([],empty),{mode:"unconfigured"});
  for(const list of [[],entries.concat(entries),entries.concat("assets/approval-reviewer.v2"),
    ["assets/nested/"+name],entries.concat("assets/"+legacy)])assert.throws(()=>check(list));
  assert.throws(()=>check(entries,empty));
  assert.throws(()=>check(entries,new Map([...assets,[legacy,bytes]])));
  for(const variant of ["custodyLab","deviceLab","debug"])assert.throws(()=>check(entries,assets,bytes,variant));
  assert.throws(()=>check(entries,assets,Buffer.from("YNX2-ISSUER 2 "+key+"\n")));
  for(const invalid of [Buffer.from("YNX2-ISSUER 3 "+key.slice(0,54)+"0".repeat(128)+"\n"),
      Buffer.concat([bytes,Buffer.from("\n")]),bytes.subarray(0,-1)])
    assert.throws(()=>check(entries,new Map([[name,invalid]]),invalid));
});
