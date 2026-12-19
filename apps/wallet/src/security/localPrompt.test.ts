import assert from "node:assert/strict";
import {test} from "node:test";
import {SUPPORTED_LOCALES,type WalletLocale} from "../i18n/i18n";
import {localPrompt,setPromptLocale} from "./localPrompt";
import type {AuthorizationPurpose} from "./localAuthorization";

const purposes:AuthorizationPurpose[]=["unlock","wallet-authorization","transaction-sign","transaction-retry",
  "recovery-view","account-import","account-delete","pending-removal-retry","wallet-reset","wallet-sessions-view","wallet-session-revoke"];

test("each wallet language names the actual action without conflating approval with unlock",()=>{
  try{
    for(const locale of SUPPORTED_LOCALES){
      setPromptLocale(locale);
      const copy=purposes.map(p=>localPrompt(p));
      assert.equal(new Set(copy).size,purposes.length);
      for(const text of [...copy,localPrompt("account-key"),localPrompt("cancel")]){
        assert.ok(text.trim().length>0);
        assert.doesNotMatch(text,/YNX Wallet|[\r\n]/);
      }
      assert.match(localPrompt("unlock"),/Yank/);
      assert.match(localPrompt("transaction-sign"),/YNXT/);
      assert.match(localPrompt("transaction-retry"),/YNXT/);
    }
  }finally{setPromptLocale("en")}
});
test("bad language or unsupported purpose cannot quietly become a different biometric approval",()=>{
  try{
    setPromptLocale("zh-Hans");
    assert.throws(()=>setPromptLocale("constructor" as WalletLocale));
    assert.throws(()=>localPrompt("toString" as AuthorizationPurpose));
    assert.equal(localPrompt("unlock"),"解锁 Yank");
    assert.equal(localPrompt("cancel"),"取消");
    assert.equal(localPrompt("wallet-authorization"),"确认这次登录请求");
    assert.notEqual(localPrompt("account-key"),localPrompt("unlock"));
  }finally{setPromptLocale("en")}
});
