import test from "node:test";
import assert from "node:assert/strict";
import {readBootStorage} from "./storageBoot";
test("a retry returns saved custody only after the pending-revocation check succeeds",async()=>{
 const original={token:"synthetic",deviceId:"device",deviceSecret:"synthetic-secret"};let ready=false,attempt=0;
 const restore=async()=>original;const pending=async()=>{attempt++;if(attempt===1)throw Error("unavailable");return true};
 await assert.rejects(readBootStorage(restore,pending).then(()=>{ready=true}),/unavailable/);assert.equal(ready,false);
 const result=await readBootStorage(restore,pending);assert.equal(result.restored,original);assert.equal(result.revocationPending,true);
});
