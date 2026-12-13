import test from "node:test";
import assert from "node:assert/strict";
import {explainDeviceCheck} from "./approvalReadiness";
const facts={api:36,lock:"yes",strong:"enrolled",strongBox:"yes",confirmation:"yes",issuer:"present"};
test("Device inspection cannot infer enrollment from a supporting phone",()=>{
  assert.match(explainDeviceCheck(facts,false),/Device proof still required/);
  assert.match(explainDeviceCheck(facts,true),/仍须核验设备/);
  assert.match(explainDeviceCheck({...facts,issuer:"expired"},false),/Challenge expired/);
  assert.match(explainDeviceCheck({...facts,issuer:"invalid"},true),/配置无法验证/);
});
test("Independent hardware and issuer failures remain visible before creating an account",()=>{
  const x=explainDeviceCheck({...facts,strong:"setup",confirmation:"no",issuer:"missing"},true);
  assert.match(x,/录入/);assert.match(x,/无法批准交易/);assert.match(x,/缺少签发配置/);
  for(const v of [undefined,null,{api:36,issuer:"unexpected",strong:"unexpected"}]) {
    const s=explainDeviceCheck(v,false);
    assert.match(s,/Unavailable/);assert.doesNotMatch(s,/unexpected|Set up|Issuer key included/);
  }
});
