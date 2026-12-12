import test from "node:test";
import assert from "node:assert/strict";
import {decodeOwnerLifecycle} from "./ownerLifecycle";
const base={closeStatus:"NOT_OPENED", nativeBoundary:"REQUIRED", owner:null};
test("cleanup observation distinguishes pending and unknown without changing native status",()=>{for(const attachmentCleanup of ["NONE","PENDING","RETURNED","UNKNOWN"]) {const result=decodeOwnerLifecycle({...base,attachmentCleanup}); assert.equal(result.attachmentCleanup,attachmentCleanup);assert.equal(result.closeStatus,"NOT_OPENED");}});
test("legacy is unknown, malformed and accessor reject",()=>{assert.equal(decodeOwnerLifecycle(base).attachmentCleanup,"UNKNOWN");assert.throws(()=>decodeOwnerLifecycle({...base,attachmentCleanup:"CLOSED"})); let touched=false;assert.throws(()=>decodeOwnerLifecycle({...base,get attachmentCleanup(){touched=true;return "NONE";}}));assert.equal(touched,false);});
