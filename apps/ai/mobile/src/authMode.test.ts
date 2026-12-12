import test from "node:test";
import assert from "node:assert/strict";
import {requireLocalFixtureMode} from "./authMode";
test("legacy chat login requires fixture mode and an allowed development endpoint",()=>{
 const fixture={localFixtureAuthEnabled:true,integratedCentral:false};
 for(const endpoint of ['http://127.0.0.1:8096','http://localhost:8096','http://[::1]:8096'])assert.doesNotThrow(()=>requireLocalFixtureMode(fixture,endpoint,'ios'));
 assert.doesNotThrow(()=>requireLocalFixtureMode(fixture,'http://10.0.2.2:8096','android'));
 for(const endpoint of ['https://example.com','http://127.0.0.1.example.com','http://user:pass@localhost','http://localhost/?token=x','http://localhost/#x','file:///tmp/x','not a URL','http://10.0.2.2:8096'])assert.throws(()=>requireLocalFixtureMode(fixture,endpoint,'ios'),/CANONICAL_MOBILE_AUTH_NOT_AVAILABLE/);
 for(const meta of [{localFixtureAuthEnabled:false,integratedCentral:true},{localFixtureAuthEnabled:false,integratedCentral:false},{localFixtureAuthEnabled:true,integratedCentral:true},{},null,[],{localFixtureAuthEnabled:"true",integratedCentral:false}])assert.throws(()=>requireLocalFixtureMode(meta,'http://127.0.0.1:8096','ios'),/CANONICAL_MOBILE_AUTH_NOT_AVAILABLE/);
});
