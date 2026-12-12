import test from "node:test";
import assert from "node:assert/strict";
import {secureStorageNotice} from "./storageError";
test("native secure-storage failures give a safe actionable notice",()=>{
 const error=Error("FunctionCallException: getValueWithKeyAsync failed → KeyChainException: A required entitlement isn't present. (at ExpoSecureStore/SecureStoreModule.swift:168)");
 assert.match(secureStorageNotice(error,true)||"",/安全存储不可用/);
 assert.doesNotMatch(secureStorageNotice(error,false)||"",/Swift|ExpoSecureStore|:168/);
 assert.equal(secureStorageNotice(Error("unrelated"),false),null);
});
