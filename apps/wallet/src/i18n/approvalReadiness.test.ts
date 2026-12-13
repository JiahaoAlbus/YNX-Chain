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
test("An issuer floor never claims support or approval for this specific transaction",()=>{
  const tee=explainDeviceCheck({...facts,minimum:2,strongBox:"no"},true);
  assert.match(tee,/二级，可用 TEE/);
  assert.match(tee,/可要求三级/);
  assert.match(tee,/StrongBox · 当前不可用/);
  assert.match(explainDeviceCheck({...facts,issuer:"legacy",minimum:3},false),/Level 3 requires Android 12/);
  assert.match(explainDeviceCheck({...facts,api:29,minimum:2},false),/credentials require Android 11/);
  for(const issuer of ["invalid","missing","expired","unsupported"]) {
    const text=explainDeviceCheck({...facts,issuer,minimum:3},true);
    assert.match(text,/登记等级未确定/);
    assert.doesNotMatch(text,/登记最低要求/);
  }
});
